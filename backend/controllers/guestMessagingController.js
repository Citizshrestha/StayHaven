/**
 * guestMessagingController.js
 *
 * Guest-facing chat. A logged-in guest can message the property through two
 * intent channels:
 *   - "reception"    → front desk (receptionist / manager)
 *   - "room-service" → dining team (waiter / chef), reception copied in
 *
 * Design decisions:
 *  - hotelId is ALWAYS resolved server-side from the guest's active booking.
 *    The client never supplies it — a guest can only ever talk to the hotel
 *    they are actually staying at.
 *  - Each guest-facing message stores `guestUser` (the guest) so staff and the
 *    guest share one scoped thread per channel without a fragile DM handshake.
 *  - Delivery reuses the same socket rooms + notification fan-out as staff
 *    messaging (see messagingController) so receptionists/waiters see guest
 *    messages in their existing MessagingPanel with zero extra wiring.
 */

import mongoose from "mongoose";
import { Message } from "../models/message.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { getIO } from "../config/socket.js";
import { createNotificationInternal } from "./notificationController.js";
import {
  GUEST_CHANNELS,
  getChannelRooms,
  getChannelTargetRoles,
} from "./messagingController.js";
import { User } from "../models/user.schema.js";

const MAX_CONTENT_LENGTH = 2000;

// Guests can always talk to a hotel they have a real connection with. Room
// service chat is only for the stay itself; the front desk is open before
// arrival, during the stay, and for 30 days after checkout or after the
// hotel's last message.
const FOLLOW_UP_DAYS = 30;
const FRONT_DESK = ["reception"];

const hotelNameOf = async (hotelId) => (await Hotel.findById(hotelId).select("name").lean())?.name || null;

/**
 * Which hotel the guest's chat is with, and which channels are open:
 * - mode "stay": checked in, every guest channel
 * - mode "followUp": the hotel messaged them in the past 30 days
 * - mode "upcoming": a confirmed booking still to come
 * - mode "past": checked out in the past 30 days
 * Returns null when the guest has no hotel to talk to (never booked).
 */
const resolveGuestContext = async (userId) => {
  const inHouse = await Booking.findOne({ user: userId, status: "Checked-In" })
    .sort({ checkIn: -1 }).populate("room", "roomNumber").lean();
  if (inHouse) {
    return {
      mode: "stay",
      hotelId: String(inHouse.hotel),
      hotelName: await hotelNameOf(inHouse.hotel),
      roomNumber: inHouse.room?.roomNumber || null,
      channels: GUEST_CHANNELS,
    };
  }

  const since = new Date(Date.now() - FOLLOW_UP_DAYS * 86400000);
  const [fromHotel, upcoming, recentStay] = await Promise.all([
    Message.findOne({ guestUser: userId, sender: { $ne: userId }, channel: { $in: FRONT_DESK }, isDeleted: { $ne: true }, createdAt: { $gte: since } })
      .sort({ createdAt: -1 }).select("hotel").lean(),
    Booking.findOne({ user: userId, status: "Confirmed", checkOut: { $gte: new Date() } }).sort({ checkIn: 1 }).select("hotel").lean(),
    Booking.findOne({ user: userId, status: "Checked-Out", checkOut: { $gte: since } }).sort({ checkOut: -1 }).select("hotel").lean(),
  ]);
  const pick = fromHotel ? ["followUp", fromHotel] : upcoming ? ["upcoming", upcoming] : recentStay ? ["past", recentStay] : null;
  if (!pick) return null;
  const [mode, doc] = pick;
  return {
    mode,
    hotelId: String(doc.hotel),
    hotelName: await hotelNameOf(doc.hotel),
    roomNumber: null,
    channels: FRONT_DESK,
  };
};

const CHANNEL_LABEL = { reception: "Front Desk", "room-service": "Room Service" };

/**
 * GET /api/v1/guest/portal/messages/context
 * Lightweight endpoint so the chat UI knows whether chat is available
 * (active booking) and which hotel/room it is scoped to.
 */
export const getGuestChatContext = asyncHandler(async (req, res) => {
  const ctx = await resolveGuestContext(req.user._id);
  return res.status(200).json({
    success: true,
    data: {
      available: !!ctx,
      mode: ctx?.mode || null,
      followUp: ctx ? ctx.mode !== "stay" : false, // front desk only
      hotelId: ctx?.hotelId || null,
      hotelName: ctx?.hotelName || null,
      roomNumber: ctx?.roomNumber || null,
      channels: (ctx?.channels || GUEST_CHANNELS).map((c) => ({ value: c, label: CHANNEL_LABEL[c] || c })),
    },
  });
});

/**
 * GET /api/v1/guest/portal/messages?channel=reception&limit=50&before=<iso>
 * Fetch the guest's own thread for a channel (only their guestUser messages).
 */
export const getGuestMessages = asyncHandler(async (req, res) => {
  const { channel, limit = 50, before } = req.query;

  if (!GUEST_CHANNELS.includes(channel)) {
    return res.status(400).json({ success: false, message: "Invalid channel" });
  }

  const ctx = await resolveGuestContext(req.user._id);
  if (!ctx || !ctx.channels.includes(channel)) {
    // Not checked in (and no follow-up from a hotel) → no thread, but respond
    // 200 with an empty list so the UI can render its locked state cleanly.
    return res.status(200).json({ success: true, count: 0, data: [] });
  }

  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);

  const query = {
    hotel: ctx.hotelId,
    channel,
    guestUser: req.user._id,
    isDeleted: { $ne: true },
  };
  if (before) {
    const beforeDate = new Date(before);
    if (!Number.isNaN(beforeDate.getTime())) query.createdAt = { $lt: beforeDate };
  }

  const messages = await Message.find(query)
    .populate("sender", "fullname companyRole role profilePicture")
    .sort({ createdAt: -1 })
    .limit(safeLimit)
    .lean();

  messages.reverse();

  return res.status(200).json({ success: true, count: messages.length, data: messages });
});

/**
 * POST /api/v1/guest/portal/messages
 * Body: { channel, content }
 * Sends a guest message on an intent channel to the right staff.
 */
export const sendGuestMessage = asyncHandler(async (req, res) => {
  const { channel } = req.body;
  const content = typeof req.body.content === "string" ? req.body.content.trim() : "";

  if (!GUEST_CHANNELS.includes(channel)) {
    return res.status(400).json({ success: false, message: "Invalid channel" });
  }
  if (!content) {
    return res.status(400).json({ success: false, message: "Message content is required" });
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    return res.status(400).json({ success: false, message: `Message must be ${MAX_CONTENT_LENGTH} characters or fewer` });
  }

  const ctx = await resolveGuestContext(req.user._id);
  if (!ctx || !ctx.channels.includes(channel)) {
    return res.status(409).json({
      success: false,
      message: ctx ? "Room service chat opens during your stay. You can message the front desk." : "Book a stay to message a hotel.",
      code: "NO_ACTIVE_BOOKING",
    });
  }

  const message = await Message.create({
    hotel: ctx.hotelId,
    sender: req.user._id,
    recipient: null,
    channel,
    guestUser: req.user._id,
    content,
    messageType: "text",
    roomNumber: ctx.roomNumber,
  });

  await message.populate("sender", "fullname companyRole role profilePicture");

  const payload = {
    _id: message._id,
    hotel: ctx.hotelId,
    sender: {
      _id: message.sender._id,
      fullname: message.sender.fullname,
      role: message.sender.companyRole || message.sender.role?.name || "guest",
      profilePicture: message.sender.profilePicture || null,
    },
    guestUser: req.user._id,
    channel: message.channel,
    content: message.content,
    messageType: message.messageType,
    roomNumber: message.roomNumber,
    createdAt: message.createdAt,
  };

  // Deliver to the staff role rooms for this channel, and echo to the guest's
  // own personal room so their other devices/tabs stay in sync.
  const io = getIO();
  if (io) {
    getChannelRooms(ctx.hotelId, channel).forEach((room) =>
      io.to(room).emit("new-message", payload)
    );
    io.to(`user-${req.user._id}`).emit("new-message", payload);
  }

  // In-app notifications for the target staff (best-effort, non-blocking).
  (async () => {
    try {
      const roles = getChannelTargetRoles(channel);
      if (!roles.length) return;
      const recipients = await User.find({
        assignedProperties: ctx.hotelId,
        companyRole: { $in: roles },
        isActive: true,
      }).select("_id");
      const preview = content.length > 60 ? content.slice(0, 60) + "..." : content;
      const label = CHANNEL_LABEL[channel] || channel;
      await Promise.all(
        recipients.map((r) =>
          createNotificationInternal({
            userId: r._id,
            senderId: req.user._id,
            type: "message",
            title: `${message.sender.fullname} · ${label}`,
            message: preview,
            priority: channel === "room-service" ? "high" : "medium",
            payload: {
              channel,
              messageId: String(message._id),
              guestUser: String(req.user._id),
              senderId: String(req.user._id),
              senderName: message.sender.fullname,
              senderProfilePicture: message.sender.profilePicture || null,
            },
          })
        )
      );
    } catch (err) {
      console.error("[sendGuestMessage] notify failed:", err.message);
    }
  })();

  return res.status(201).json({ success: true, message: "Message sent", data: message });
});

/**
 * PUT /api/v1/guest/portal/messages/read
 * Body: { channel }
 * Mark staff→guest messages in a channel as read (for this guest's thread).
 */
export const markGuestMessagesRead = asyncHandler(async (req, res) => {
  const { channel } = req.body;
  if (!GUEST_CHANNELS.includes(channel)) {
    return res.status(400).json({ success: false, message: "Invalid channel" });
  }

  const ctx = await resolveGuestContext(req.user._id);
  if (!ctx) return res.status(200).json({ success: true, modifiedCount: 0 });

  const filter = {
    hotel: ctx.hotelId,
    channel,
    guestUser: req.user._id,
    sender: { $ne: req.user._id }, // only inbound (staff) messages
    isRead: false,
  };

  // Collect ids first so staff clients can flip exactly these to "read".
  const unread = await Message.find(filter).select("_id").lean();
  if (unread.length === 0) {
    return res.status(200).json({ success: true, modifiedCount: 0 });
  }
  const messageIds = unread.map((m) => String(m._id));

  const result = await Message.updateMany(
    { _id: { $in: messageIds } },
    { $set: { isRead: true, readAt: new Date() } }
  );

  // Read receipts (blue ticks) for every staff role room on this channel.
  // Payload shape matches the staff MessagingPanel handler: { messageIds, readBy }.
  const io = getIO();
  if (io) {
    const payload = { messageIds, readBy: String(req.user._id), channel, guestUser: String(req.user._id) };
    getChannelRooms(ctx.hotelId, channel).forEach((room) => io.to(room).emit("messages-read", payload));
  }

  return res.status(200).json({ success: true, modifiedCount: result.modifiedCount });
});

/**
 * GET /api/v1/guest/portal/messages/unread-count
 * Total unread staff→guest messages across guest channels (for nav badge).
 */
export const getGuestUnreadCount = asyncHandler(async (req, res) => {
  const ctx = await resolveGuestContext(req.user._id);
  if (!ctx) return res.status(200).json({ success: true, data: { total: 0, byChannel: {} } });

  const rows = await Message.aggregate([
    {
      $match: {
        hotel: new mongoose.Types.ObjectId(ctx.hotelId),
        guestUser: new mongoose.Types.ObjectId(req.user._id),
        sender: { $ne: new mongoose.Types.ObjectId(req.user._id) },
        isRead: false,
        isDeleted: { $ne: true },
      },
    },
    { $group: { _id: "$channel", count: { $sum: 1 } } },
  ]);

  const byChannel = {};
  let total = 0;
  rows.forEach((r) => {
    byChannel[r._id] = r.count;
    total += r.count;
  });

  return res.status(200).json({ success: true, data: { total, byChannel } });
});
