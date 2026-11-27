/**
 * roomRequestController.js — service requests raised from an anonymous ROOM
 * QR scan (housekeeping, amenities, maintenance, concierge, late checkout).
 *
 * Requests land in the same GuestRequest queue reception already works from
 * (dashboard → assign / ignore / resolve), are announced in real time to the
 * staff who can act on them, and report status back to the phone that raised
 * them via its guest-session socket room.
 *
 * Routes (public, mounted under /api/v1/guest):
 *   POST /room/:token/verify        { proof }  → stay pass
 *   POST /room-request                         (needs the stay pass)
 *   GET  /room/:token/requests                 (needs the stay pass)
 *
 * Only the guest checked in to the room can raise requests: the phone must
 * hold a stay pass (services/roomStayPass.js), which stops working at checkout.
 */

import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { Room } from "../models/room.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { GuestRequest } from "../models/guestRequest.schema.js";
import { User } from "../models/user.schema.js";
import { Role } from "../models/role.schema.js";
import { emitToHotelStaff, emitToGuestSession } from "../config/socket.js";
import { createNotificationInternal } from "./notificationController.js";
import {
  findCheckedInStay,
  issueStayPass,
  proofMatchesStay,
  requireStayPass,
  sendStayPassError,
} from "../services/roomStayPass.js";

export const ROOM_REQUEST_KINDS = {
  housekeeping: { label: "Room cleaning", category: "Amenities", roles: ["receptionist", "housekeeping"] },
  amenities: { label: "Towels / toiletries", category: "Amenities", roles: ["receptionist", "housekeeping"] },
  maintenance: { label: "Something needs fixing", category: "Maintenance", roles: ["receptionist", "maintenance"] },
  concierge: { label: "Front desk / concierge", category: "Other", roles: ["receptionist"] },
  checkout: { label: "Late checkout", category: "Checkout", roles: ["receptionist"] },
};

const SLA_MINUTES = { urgent: 15, medium: 30, low: 60 };
const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;
const SESSION_PATTERN = /^GUEST-[0-9a-fA-F-]{32,50}$/;
const GUEST_HISTORY_MS = 7 * 24 * 60 * 60 * 1000;

const findActiveRoom = async (token, hotelId) => {
  if (typeof token !== "string" || !token.startsWith("RM-") || token.length > 120) return null;
  const filter = { uniqueToken: token, isQrActive: true };
  if (hotelId !== undefined) filter.hotel = hotelId;
  const room = await Room.findOne(filter).select("_id hotel roomNumber").lean();
  if (!room) return null;
  const hotel = await Hotel.findById(room.hotel).select("company status isActive contact").lean();
  if (!hotel || hotel.status !== "approved" || !hotel.isActive) return null;
  return { room, hotel };
};

// @desc    Confirm the phone belongs to the guest checked in to this room
// @route   POST /api/v1/guest/room/:token/verify   { proof }
// @access  Public (strict attempt limit per phone and per room)
export const verifyRoomStay = asyncHandler(async (req, res) => {
  const { proof } = req.body || {};
  if (typeof proof !== "string" || proof.trim().length < 4 || proof.length > 120) {
    return res.status(400).json({ success: false, message: "Enter the phone number, email or booking code on your booking" });
  }
  const found = await findActiveRoom(req.params.token);
  if (!found) return res.status(404).json({ success: false, message: "Room not found or QR code is inactive" });

  const stay = await findCheckedInStay(found.room._id, found.hotel._id);
  if (!stay) {
    return res.status(409).json({
      success: false,
      code: "NO_ACTIVE_STAY",
      message: "Room services open once you have checked in. Please contact the front desk.",
    });
  }
  if (!proofMatchesStay(stay, proof)) {
    return res.status(403).json({
      success: false,
      code: "STAY_PROOF_MISMATCH",
      message: "That doesn't match the booking for this room. Use the phone number, email or booking code you gave at booking.",
    });
  }
  return res.json({ success: true, data: issueStayPass(stay) });
});

const toGuestShape = (r) => ({
  _id: r._id,
  kind: r.kind,
  label: ROOM_REQUEST_KINDS[r.kind]?.label || r.category,
  description: r.description,
  urgency: r.urgency,
  status: r.status,
  createdAt: r.createdAt,
  resolvedAt: r.resolvedAt || null,
});

const findRecipients = async (hotelId, roleNames) => {
  const roles = await Role.find({ name: { $in: roleNames } }).select("_id").lean();
  return User.find({
    assignedProperties: hotelId,
    isActive: { $ne: false },
    $or: [{ companyRole: { $in: roleNames } }, { role: { $in: roles.map((r) => r._id) } }],
  }).select("_id").lean();
};

export const announce = async (hotelId, request) => {
  const kind = ROOM_REQUEST_KINDS[request.kind];
  const title = `Room ${request.roomNumber}: ${kind?.label || "Request"}`.slice(0, 100);
  const message = `${request.urgency === "urgent" ? "URGENT · " : ""}${request.description}${request.verifiedStay === false ? " (no checked-in booking found)" : ""}`.slice(0, 500);
  try {
    emitToHotelStaff(String(hotelId), "new-guest-request", { request, message: title });
  } catch {
    /* best-effort */
  }
  try {
    const recipients = await findRecipients(hotelId, kind?.roles || ["receptionist"]);
    await Promise.all(recipients.map((r) => createNotificationInternal({
      userId: r._id,
      type: "guest_request",
      title,
      message,
      priority: request.urgency === "urgent" ? "high" : "medium",
      payload: { requestId: String(request._id), roomNumber: request.roomNumber, kind: request.kind, source: request.source || "room_qr" },
    })));
  } catch {
    /* best-effort */
  }
};

// @desc    Raise a service request from a room QR scan
// @route   POST /api/v1/guest/room-request
// @access  Public (rate limited by IP + room token)
export const createRoomRequest = asyncHandler(async (req, res) => {
  const { roomToken, hotelId, kind, details, urgent, guestName, guestSessionId } = req.body || {};

  if (typeof roomToken !== "string" || !roomToken.startsWith("RM-") || !mongoose.isValidObjectId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid room QR code" });
  }
  if (!ROOM_REQUEST_KINDS[kind]) {
    return res.status(400).json({ success: false, message: "Choose what you need" });
  }
  if (details != null && (typeof details !== "string" || details.length > 300)) {
    return res.status(400).json({ success: false, message: "Details must be under 300 characters" });
  }
  if (guestName != null && (typeof guestName !== "string" || guestName.length > 100)) {
    return res.status(400).json({ success: false, message: "Name is too long" });
  }
  if (guestSessionId != null && (typeof guestSessionId !== "string" || !SESSION_PATTERN.test(guestSessionId))) {
    return res.status(400).json({ success: false, message: "Invalid guest session" });
  }
  if (kind === "maintenance" && !(typeof details === "string" && details.trim().length >= 3)) {
    return res.status(400).json({ success: false, message: "Tell us briefly what needs fixing" });
  }

  const found = await findActiveRoom(roomToken, hotelId);
  if (!found) {
    return res.status(404).json({ success: false, message: "Room not found or QR code is inactive" });
  }
  const { room, hotel } = found;

  // Only the guest checked in to this room can ask for things in it.
  let booking;
  try {
    booking = await requireStayPass(req, { roomId: room._id, hotelId: hotel._id });
  } catch (err) {
    return sendStayPassError(res, err);
  }

  // The same ask from the same room a few minutes ago is still being handled:
  // return it instead of queueing a duplicate (double taps, impatient guests).
  const recent = await GuestRequest.findOne({
    room: room._id,
    booking: booking._id,
    kind,
    status: { $in: ["open", "assigned"] },
    createdAt: { $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
  }).sort({ createdAt: -1 });
  if (recent) {
    return res.status(200).json({ success: true, duplicate: true, message: "We already have this request and are on it", data: toGuestShape(recent) });
  }

  const label = ROOM_REQUEST_KINDS[kind].label;
  const cleanDetails = typeof details === "string" ? details.trim() : "";
  const urgency = urgent === true ? "urgent" : "medium";

  const request = await GuestRequest.create({
    hotel: hotel._id,
    company: hotel.company,
    booking: booking._id,
    room: room._id,
    roomNumber: room.roomNumber,
    guest: booking.guest,
    guestName: booking.guestInfo?.name || (typeof guestName === "string" && guestName.trim()) || undefined,
    description: `${label}${cleanDetails ? ` — ${cleanDetails}` : ""}`.slice(0, 500),
    category: ROOM_REQUEST_KINDS[kind].category,
    kind,
    urgency,
    status: "open",
    source: "room_qr",
    guestSessionId: guestSessionId || undefined,
    verifiedStay: true,
    timeRemainingMinutes: SLA_MINUTES[urgency],
  });

  announce(hotel._id, request.toObject()).catch(() => {});

  return res.status(201).json({ success: true, message: "Request sent to the front desk", data: toGuestShape(request) });
});

// @desc    This stay's recent requests for the room (restores after refresh,
//          and on any phone the guest has confirmed the stay on)
// @route   GET /api/v1/guest/room/:token/requests
// @access  Public — needs the stay pass
export const getRoomRequests = asyncHandler(async (req, res) => {
  const found = await findActiveRoom(req.params.token);
  if (!found) return res.status(404).json({ success: false, message: "Room not found" });
  let booking;
  try {
    booking = await requireStayPass(req, { roomId: found.room._id, hotelId: found.hotel._id });
  } catch (err) {
    return sendStayPassError(res, err);
  }

  const requests = await GuestRequest.find({
    room: found.room._id,
    booking: booking._id,
    createdAt: { $gte: new Date(Date.now() - GUEST_HISTORY_MS) },
  })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  return res.json({ success: true, data: requests.map(toGuestShape) });
});

/** Tells the phone that raised a room-QR request that its status changed. */
export const notifyRequestDevice = (request) => {
  if (!request?.guestSessionId) return;
  try {
    emitToGuestSession(request.guestSessionId, "room-request-update", toGuestShape(request));
  } catch {
    /* best-effort */
  }
};
