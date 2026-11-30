// Stays that are still checked in after their check-out date has passed are
// closed automatically, so the room is free for the next guest.
//
// "Passed" means the check-out day is over in the hotel's time zone: a guest
// due out today is never released early, only from the next day. Anything
// the stay still owes stays on the booking (Billing lists checked-out stays
// with money due), and the front desk gets a notice that opens the booking.

import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { Room } from "../models/room.schema.js";
import { Guest } from "../models/guest.schema.js";
import { Company } from "../models/company.schema.js";
import { dayRange } from "../controllers/receptionScope.js";
import { stayBalance } from "./stayCheckout.js";
import { notifyDesk, deskMoney } from "./bookingAlerts.js";
import { emitToHotel, emitToUser } from "../config/socket.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("OverdueStays");

const DEFAULT_TZ = "Asia/Kathmandu";
// More than this many released at once for one hotel (e.g. the first run after
// this feature ships) gets one summary notice instead of one each.
const SUMMARY_OVER = 3;

const dayLabel = (d, timeZone) => {
  try { return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone }); }
  catch { return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
};

async function timeZones(companyIds) {
  const ids = [...new Set(companyIds.filter(Boolean).map(String))].filter((id) => mongoose.isValidObjectId(id));
  if (!ids.length) return new Map();
  const rows = await Company.find({ _id: { $in: ids } }).select("settings.timezone").lean().catch(() => []);
  return new Map(rows.map((c) => [String(c._id), c.settings?.timezone || DEFAULT_TZ]));
}

/**
 * Checks out every stay past its check-out date (optionally for one hotel).
 * Safe to run often and from several places: each stay is closed only once.
 * Returns how many were released.
 */
export async function releaseOverdueStays({ hotelId = null, now = new Date(), limit = 100, notify = true } = {}) {
  const candidates = await Booking.find({
    status: "Checked-In",
    checkOut: { $lt: now },
    ...(hotelId ? { hotel: hotelId } : {}),
  })
    .select("_id hotel company room guest user guestInfo checkIn checkOut bookingId confirmationCode totalAmount paidAmount paymentStatus specialRequests")
    .sort({ checkOut: 1 })
    .limit(limit)
    .lean();
  if (!candidates.length) return { released: 0 };

  const zones = await timeZones(candidates.map((b) => b.company));
  let released = 0;
  const byHotel = new Map(); // hotel id -> [{ stay, tz, balance, roomNumber }]

  for (const stay of candidates) {
    const tz = zones.get(String(stay.company)) || DEFAULT_TZ;
    const { start: todayStart } = dayRange(tz, 0, now);
    if (new Date(stay.checkOut) >= todayStart) continue; // due out today: the desk checks them out

    const note = `[Auto check-out] Checked out automatically on ${dayLabel(now, tz)}: the check-out date (${dayLabel(stay.checkOut, tz)}) had passed.`;
    const closed = await Booking.findOneAndUpdate(
      { _id: stay._id, status: "Checked-In" },
      { $set: { status: "Checked-Out", specialRequests: `${stay.specialRequests || ""}\n${note}`.trim().slice(-500) } },
      { new: true },
    ).lean();
    if (!closed) continue; // someone else closed it just now
    released += 1;

    // Free the room unless another guest is checked in to it.
    if (stay.room) {
      const someoneElse = await Booking.exists({ room: stay.room, status: "Checked-In", _id: { $ne: stay._id } });
      if (!someoneElse) {
        await Room.updateOne({ _id: stay.room, status: { $in: ["occupied", "reserved"] } }, { $set: { status: "available" } }).catch(() => {});
        try { emitToHotel(String(stay.hotel), "room-update", { roomId: stay.room, status: "available" }); } catch { /* best effort */ }
      }
    }
    if (stay.guest) {
      await Guest.updateOne({ _id: stay.guest, currentBooking: stay._id }, { status: "Checked-Out", currentBooking: null, currentRoom: null }).catch(() => {});
    }
    try {
      emitToHotel(String(stay.hotel), "booking-update", { type: "checkout", booking: closed });
      if (stay.user) emitToUser(String(stay.user), "stay-status-changed", { bookingId: String(stay._id), status: "Checked-Out" });
    } catch { /* best effort */ }

    if (notify) {
      const balance = await stayBalance(closed).catch(() => null);
      const room = stay.room ? await Room.findById(stay.room).select("roomNumber").lean().catch(() => null) : null;
      const key = String(stay.hotel);
      if (!byHotel.has(key)) byHotel.set(key, []);
      byHotel.get(key).push({ stay, tz, due: balance?.total > 0 ? balance.total : 0, roomNumber: room?.roomNumber || null });
    }
  }

  // Tell each hotel's front desk: one notice per stay that opens the booking,
  // or a single summary when many were released at once.
  for (const [hotel, items] of byHotel) {
    if (items.length > SUMMARY_OVER) {
      const due = items.reduce((sum, it) => sum + it.due, 0);
      const owing = items.filter((it) => it.due > 0).length;
      await notifyDesk(hotel, {
        type: "booking_reminder",
        priority: owing ? "high" : "medium",
        title: `${items.length} stays checked out automatically`,
        message: `${items.length} guests were past their check-out date and hadn't been checked out, so their rooms are free again.${owing ? ` ${owing} of them still owe ${deskMoney(due)} in total: see Billing.` : ""}`,
        payload: { view: owing ? "billing" : "bookings" },
      });
      continue;
    }
    for (const { stay, tz, due, roomNumber } of items) {
      const guest = stay.guestInfo?.name || "A guest";
      const owes = due > 0 ? ` ${deskMoney(due)} is still due: collect it in Billing.` : "";
      await notifyDesk(hotel, {
        type: "booking_reminder",
        priority: owes ? "high" : "medium",
        title: `Checked out automatically: ${guest}`,
        message: `${roomNumber ? `Room ${roomNumber} is free again. ` : ""}${guest} was due out ${dayLabel(stay.checkOut, tz)} and wasn't checked out.${owes}`,
        payload: { bookingId: String(stay._id), bookingRef: stay.confirmationCode || stay.bookingId || "", view: "bookings" },
      });
    }
  }
  if (released) logger.info(`[stays] released ${released} overdue stay(s)${hotelId ? ` for hotel ${hotelId}` : ""}`);
  return { released };
}
