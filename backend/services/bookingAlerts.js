/**
 * Tells a hotel's front desk about a booking a guest made online.
 *
 * Called once a booking is paid (wallet, card) or as soon as a bank-transfer
 * booking is submitted (it waits for the front desk to verify the transfer).
 * Each receptionist, hotel admin and manager assigned to the hotel, plus the
 * hotel owner, gets a notification in their bell; a booking is announced at
 * most once per stage, so payment retries never repeat it.
 */

import { stayNights } from '../utils/stayNights.js';
import { Booking } from "../models/booking.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { User } from "../models/user.schema.js";
import { Role } from "../models/role.schema.js";
import { Company } from "../models/company.schema.js";
import { Notification } from "../models/notification.schema.js";
import { createNotificationInternal } from "../controllers/notificationController.js";
import { emitToHotelStaff } from "../config/socket.js";
import { formatPaymentMethod } from "./bookingConfirmationService.js";

const DESK_ROLES = ["receptionist", "hoteladmin", "admin", "manager"];
const DEFAULT_TZ = "Asia/Kathmandu";

const money = (amount) => {
  const n = Math.round((Number(amount) || 0) * 100) / 100;
  return `Rs ${n.toLocaleString("en-IN", Number.isInteger(n) ? undefined : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const dayLabel = (value, tz) => {
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: tz }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: DEFAULT_TZ }).format(new Date(value));
  }
};

const guestCount = (guests = {}) => {
  const adults = Number(guests.adults) || 0;
  const children = Number(guests.children) || 0;
  const total = adults + children;
  return `${total || 1} guest${total === 1 ? "" : "s"}`;
};

/** Front-desk people for a hotel: assigned desk roles plus the owner. */
export const findDeskRecipients = async (hotel) => {
  const roles = await Role.find({ name: { $in: DESK_ROLES } }).select("_id").lean();
  const staff = await User.find({
    assignedProperties: hotel._id,
    isActive: { $ne: false },
    isDeleted: { $ne: true },
    $or: [{ companyRole: { $in: DESK_ROLES } }, { role: { $in: roles.map((r) => r._id) } }],
  }).select("_id").lean();
  const ids = new Set(staff.map((u) => String(u._id)));
  if (hotel.owner) ids.add(String(hotel.owner));
  return [...ids];
};

/**
 * @param {string|object} bookingOrId
 * @param {{ stage?: "paid" | "awaiting_transfer" }} options
 */
export async function announceNewBooking(bookingOrId, { stage = "paid" } = {}) {
  try {
    const bookingId = bookingOrId?._id || bookingOrId;
    const booking = await Booking.findById(bookingId)
      .select("hotel company room user guestInfo checkIn checkOut guests totalAmount paidAmount paymentMethod bookingId confirmationCode durationNights")
      .populate("room", "roomNumber roomName type")
      .populate("user", "fullname email")
      .lean();
    if (!booking) return { sent: 0 };

    // One notice per booking and stage, whatever retried the payment step.
    const already = await Notification.exists({ "payload.bookingId": String(booking._id), "payload.stage": stage, type: "booking_confirmed" });
    if (already) return { sent: 0, duplicate: true };

    const hotel = await Hotel.findById(booking.hotel).select("_id name owner company").lean();
    if (!hotel) return { sent: 0 };
    const company = await Company.findById(hotel.company || booking.company).select("settings.timezone").lean().catch(() => null);
    const tz = company?.settings?.timezone || DEFAULT_TZ;

    const guestName = String(booking.guestInfo?.name || booking.user?.fullname || "A guest").trim();
    const nights = booking.durationNights || stayNights(booking.checkIn, booking.checkOut);
    const roomLabel = booking.room?.roomNumber ? `Room ${booking.room.roomNumber}` : (booking.room?.roomName || "a room");
    const stay = `${dayLabel(booking.checkIn, tz)} – ${dayLabel(booking.checkOut, tz)} · ${nights} night${nights === 1 ? "" : "s"} · ${guestCount(booking.guests)}`;
    const awaiting = stage === "awaiting_transfer";
    const amount = awaiting ? booking.totalAmount : (booking.paidAmount ?? booking.totalAmount);

    const title = (awaiting ? `New booking to verify: ${guestName}` : `New booking: ${guestName}`).slice(0, 100);
    const message = (awaiting
      ? `${roomLabel} · ${stay}. Bank transfer of ${money(amount)} to verify in Billing.`
      : `${roomLabel} · ${stay}. Paid ${money(amount)} by ${formatPaymentMethod(booking.paymentMethod)}.`).slice(0, 500);
    const payload = {
      bookingId: String(booking._id),
      bookingRef: booking.confirmationCode || booking.bookingId || "",
      stage,
      hotelId: String(hotel._id),
    };

    const recipients = await findDeskRecipients(hotel);
    await Promise.all(recipients.map((userId) => createNotificationInternal({
      userId,
      type: "booking_confirmed",
      title,
      message,
      priority: awaiting ? "high" : "medium",
      payload,
    })));
    try {
      emitToHotelStaff(String(hotel._id), "new-booking", { ...payload, title, message });
    } catch {
      /* the stored notifications are what matter */
    }
    if (!awaiting) await notifyGuestBooking(booking._id, { outcome: "confirmed" });
    return { sent: recipients.length };
  } catch {
    // Never let an alert failure undo or delay a booking.
    return { sent: 0, failed: true };
  }
}

/**
 * Tells the hotel's front desk it owes a guest a refund (the guest paid the
 * hotel directly, so the hotel sends it back). Best-effort; never throws.
 */
export async function announceRefundDue(refund, booking) {
  try {
    if (!refund || refund.payer !== "hotel") return;
    const hotel = await Hotel.findById(refund.hotel).select("name owner").lean();
    if (!hotel) return;
    const recipients = await findDeskRecipients(hotel);
    // Receptionists open their own dashboard; owners and admins the hotel admin one.
    const desk = new Set((await User.find({ _id: { $in: recipients }, companyRole: "receptionist" }).select("_id").lean()).map((u) => String(u._id)));
    const guest = booking?.guestInfo?.name || "a guest";
    const ref = booking?.confirmationCode || booking?.bookingId || "";
    await Promise.all(recipients.map((userId) => createNotificationInternal({
      userId,
      type: "booking_cancelled",
      priority: "high",
      title: `${refund.allocations?.length ? "Refund to send" : "Review refund"}: ${money(refund.amount)}`.slice(0, 100),
      message: refund.allocations?.length
        ? `${guest} cancelled${ref ? ` booking ${ref}` : ""}. The guest paid your hotel, so send ${money(refund.amount)} back and mark it as returned in Billing.`.slice(0, 500)
        : `Check the original payments and outstanding refunds for booking ${ref} before sending money.`,
      actionUrl: desk.has(String(userId)) ? "/reception-dashboard#billing" : "/hoteladmin-dashboard#billing",
      payload: { refundId: String(refund._id), bookingId: String(refund.booking) },
    }).catch(() => null)));
  } catch { /* a missed notice must not undo the cancellation */ }
}

/**
 * Tells everyone at a hotel's front desk (receptionists, managers, hotel
 * admins, the owner) about something they need to act on. `payload.view` is
 * the reception page it opens. Best-effort; never throws.
 */
export async function notifyDesk(hotelId, { type, title, message, priority = "medium", payload = {} } = {}) {
  try {
    const hotel = await Hotel.findById(hotelId?._id || hotelId).select("_id owner").lean();
    if (!hotel || !type || !title) return { sent: 0 };
    const recipients = await findDeskRecipients(hotel);
    const data = Object.fromEntries(Object.entries({ ...payload, hotelId: String(hotel._id) })
      .filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, typeof v === "object" ? String(v) : v]));
    await Promise.all(recipients.map((userId) => createNotificationInternal({
      userId, type, priority,
      title: String(title).slice(0, 100),
      message: String(message || title).slice(0, 500),
      payload: data,
    }).catch(() => null)));
    return { sent: recipients.length };
  } catch {
    return { sent: 0, failed: true };
  }
}

export const deskMoney = money;

const GUEST_NOTICES = {
  confirmed: { type: "booking_confirmed", priority: "high" },
  transfer_rejected: { type: "payment_failed", priority: "high" },
  checked_in: { type: "booking_confirmed", priority: "medium" },
  checked_out: { type: "booking_reminder", priority: "medium" },
};

/**
 * Tells the guest who made a booking what happened to it: confirmed (paid
 * online, or the front desk verified their bank transfer), their bank
 * transfer was rejected, or they were checked in / out. Goes to their bell and live to any open guest
 * portal. One notice per booking and outcome. Best-effort; never throws.
 */
export async function notifyGuestBooking(bookingOrId, { outcome = "confirmed", reason } = {}) {
  try {
    const kind = GUEST_NOTICES[outcome];
    if (!kind) return { sent: 0 };
    const booking = await Booking.findById(bookingOrId?._id || bookingOrId)
      .select("hotel company room user guestInfo checkIn checkOut totalAmount paidAmount bookingId confirmationCode durationNights")
      .populate("room", "roomNumber roomName")
      .lean();
    if (!booking) return { sent: 0 };

    let userId = booking.user;
    const email = String(booking.guestInfo?.email || "").trim().toLowerCase();
    if (!userId && email) userId = (await User.findOne({ email }).select("_id").lean())?._id;
    if (!userId) return { sent: 0 }; // guest booked without an account: the email covers it

    const stage = `guest_${outcome}`;
    const bookingKey = String(booking._id);
    if (await Notification.exists({ user: userId, "payload.bookingId": bookingKey, "payload.stage": stage })) {
      return { sent: 0, duplicate: true };
    }

    const hotel = await Hotel.findById(booking.hotel).select("name company").lean();
    const company = await Company.findById(hotel?.company || booking.company).select("settings.timezone").lean().catch(() => null);
    const tz = company?.settings?.timezone || DEFAULT_TZ;
    const hotelName = hotel?.name || "the hotel";
    const ref = booking.confirmationCode || booking.bookingId || "";
    const nights = booking.durationNights || stayNights(booking.checkIn, booking.checkOut);
    const stay = `${dayLabel(booking.checkIn, tz)} – ${dayLabel(booking.checkOut, tz)} · ${nights} night${nights === 1 ? "" : "s"}`;

    const room = booking.room?.roomNumber ? `Room ${booking.room.roomNumber}` : "your room";
    const TEXT = {
      confirmed: [
        `Booking confirmed at ${hotelName}`,
        `${stay}. Payment of ${money(booking.paidAmount || booking.totalAmount)} received.${ref ? ` Booking ${ref}.` : ""}`,
        "/guest-dashboard/bookings",
      ],
      transfer_rejected: [
        `Bank transfer not accepted at ${hotelName}`,
        `The hotel couldn't verify your transfer for ${stay}${ref ? ` (booking ${ref})` : ""}.${reason ? ` Reason: ${String(reason).trim()}.` : ""} Pay again or contact the hotel.`,
        "/guest-dashboard/bookings",
      ],
      checked_in: [
        `Welcome to ${hotelName}`,
        `You're checked in to ${room} until ${dayLabel(booking.checkOut, tz)}. Order food, chat with the front desk or send a request from here.`,
        "/guest-dashboard",
      ],
      checked_out: [
        `Thanks for staying at ${hotelName}`,
        `You've checked out of ${room}. Your bill and receipts are in Billing.`,
        "/guest-dashboard/billing",
      ],
    };
    const [title, message, actionUrl] = TEXT[outcome];

    await createNotificationInternal({
      userId,
      type: kind.type,
      priority: kind.priority,
      title: title.slice(0, 100),
      message: message.slice(0, 500),
      actionUrl,
      payload: { bookingId: bookingKey, bookingRef: ref, stage },
    });
    return { sent: 1 };
  } catch {
    return { sent: 0, failed: true };
  }
}
