// Stays that are still checked in after their check-out date has passed are
// closed automatically, so the room is free for the next guest.
//
// "Passed" means the check-out day is over in the hotel's time zone: a guest
// due out today is never released early, only from the next day.
//
// A stay that still owes anything is NEVER closed automatically: room
// charges, room-service bills, room-service orders not yet on a bill, or food
// still being prepared. It stays checked in (its room stays occupied) and the
// front desk is told once, so they can take payment and check the guest out.
// If the balance can't be worked out, the stay is left alone too.

import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { Room } from "../models/room.schema.js";
import { Guest } from "../models/guest.schema.js";
import { Company } from "../models/company.schema.js";
import { Order } from "../models/order.schema.js";
import { dayRange } from "../controllers/receptionScope.js";
import { stayBalance } from "./stayCheckout.js";
import { notifyDesk, deskMoney } from "./bookingAlerts.js";
import { emitToHotel, emitToUser } from "../config/socket.js";
import { createLogger } from "../utils/logger.js";
import { issueAfterCheckOut } from "./taxInvoice.js";

const logger = createLogger("OverdueStays");

const DEFAULT_TZ = "Asia/Kathmandu";
// More than this many released at once for one hotel (e.g. the first run after
// this feature ships) gets one summary notice instead of one each.
const SUMMARY_OVER = 3;

const dayLabel = (d, timeZone) => {
  try { return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone }); }
  catch { return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
};

/**
 * What a stay still owes, including room-service orders for its room that
 * aren't on a bill yet. Throws if it can't be worked out (the caller then
 * leaves the stay alone).
 */
export async function stayDues(stay, dbSession = null) {
  const balance = await stayBalance(stay, dbSession);
  const unbilledOrders = stay.room
    ? await Order.countDocuments({
      hotel: stay.hotel,
      room: stay.room,
      orderType: "roomService",
      status: { $ne: "cancelled" },
      paymentStatus: { $ne: "paid" },
      ...(stay.checkIn ? { createdAt: { $gte: new Date(stay.checkIn) } } : {}),
      $or: [{ session: null }, { session: { $exists: false } }],
    }).session(dbSession)
    : 0;
  const owes = balance.total > 0 || balance.kitchenOrders > 0 || unbilledOrders > 0;
  return { ...balance, unbilledOrders, owes };
}

function duesText(d) {
  const parts = [];
  if (d.total > 0) parts.push(`${deskMoney(d.total)} to pay`);
  if (d.unbilledOrders > 0) parts.push(`${d.unbilledOrders} room-service order${d.unbilledOrders === 1 ? "" : "s"} not billed yet`);
  if (d.kitchenOrders > 0) parts.push(`${d.kitchenOrders} room-service order${d.kitchenOrders === 1 ? "" : "s"} still being prepared`);
  return parts.join(", ");
}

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
export async function releaseOverdueStays({ hotelId = null, now = new Date(), limit = 100, notify = true, summaryOver = SUMMARY_OVER } = {}) {
  const candidates = await Booking.find({
    status: "Checked-In",
    checkOut: { $lt: now },
    ...(hotelId ? { hotel: hotelId } : {}),
  })
    .select("_id hotel company room guest user guestInfo checkIn checkOut bookingId confirmationCode totalAmount paidAmount paymentStatus specialRequests overdueDueNoticeAt")
    .sort({ checkOut: 1 })
    .limit(limit)
    .lean();
  if (!candidates.length) return { released: 0, held: 0 };

  const zones = await timeZones(candidates.map((b) => b.company));
  let released = 0;
  let heldCount = 0;
  const byHotel = new Map(); // hotel id -> [{ stay, tz, due, roomNumber }] released
  const heldByHotel = new Map(); // hotel id -> [{ stay, tz, dues, roomNumber }] kept in, desk not told yet

  for (const stay of candidates) {
    const tz = zones.get(String(stay.company)) || DEFAULT_TZ;
    const { start: todayStart } = dayRange(tz, 0, now);
    if (new Date(stay.checkOut) >= todayStart) continue; // due out today: the desk checks them out

    // Money check and check-out together, in one transaction, so a payment
    // reversed or a bill added at the same moment can't slip through.
    const note = `[Auto check-out] Checked out automatically on ${dayLabel(now, tz)}: the check-out date (${dayLabel(stay.checkOut, tz)}) had passed and nothing was owed.`;
    let closed = null;
    let dues = null;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        closed = null;
        dues = null;
        const fresh = await Booking.findOne({ _id: stay._id, status: "Checked-In" }).session(session).lean();
        if (!fresh) return; // someone else closed it just now
        dues = await stayDues(fresh, session);
        if (dues.owes) return; // never close a stay that owes money
        closed = await Booking.findOneAndUpdate(
          { _id: stay._id, status: "Checked-In" },
          { $set: { status: "Checked-Out", specialRequests: `${fresh.specialRequests || ""}\n${note}`.trim().slice(-500) } },
          { new: true, session },
        ).lean();
      });
    } catch (err) {
      logger.warn("Could not check an overdue stay; left checked in", { bookingId: String(stay._id), reason: err?.message });
      closed = null;
      dues = null;
    } finally {
      await session.endSession();
    }

    if (!closed) {
      if (dues?.owes) {
        heldCount += 1;
        if (notify && !stay.overdueDueNoticeAt) {
          const room = stay.room ? await Room.findById(stay.room).select("roomNumber").lean().catch(() => null) : null;
          const key = String(stay.hotel);
          if (!heldByHotel.has(key)) heldByHotel.set(key, []);
          heldByHotel.get(key).push({ stay, tz, dues, roomNumber: room?.roomNumber || null });
        }
      }
      continue;
    }
    released += 1;
    // The stay's tax invoice (nothing was owed, so it is fully paid).
    await issueAfterCheckOut(stay._id, null);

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
      const room = stay.room ? await Room.findById(stay.room).select("roomNumber").lean().catch(() => null) : null;
      const key = String(stay.hotel);
      if (!byHotel.has(key)) byHotel.set(key, []);
      byHotel.get(key).push({ stay, tz, roomNumber: room?.roomNumber || null });
    }
  }

  // Tell each hotel's front desk: one notice per stay that opens the booking,
  // or a single summary when many were released at once.
  for (const [hotel, items] of byHotel) {
    if (items.length > summaryOver) {
      await notifyDesk(hotel, {
        type: "booking_reminder",
        priority: "medium",
        title: `${items.length} stays checked out automatically`,
        message: `${items.length} guests were past their check-out date with nothing left to pay, so they were checked out and their rooms are free again.`,
        payload: { view: "bookings" },
      });
      continue;
    }
    for (const { stay, tz, roomNumber } of items) {
      const guest = stay.guestInfo?.name || "A guest";
      await notifyDesk(hotel, {
        type: "booking_reminder",
        priority: "medium",
        title: `Checked out automatically: ${guest}`,
        message: `${roomNumber ? `Room ${roomNumber} is free again. ` : ""}${guest} was due out ${dayLabel(stay.checkOut, tz)}, wasn't checked out and had nothing left to pay.`,
        payload: { bookingId: String(stay._id), bookingRef: stay.confirmationCode || stay.bookingId || "", view: "bookings" },
      });
    }
  }

  // Past check-out but still owing: kept in, and the desk is told once.
  for (const [hotel, items] of heldByHotel) {
    if (items.length > summaryOver) {
      const due = items.reduce((sum, it) => sum + (it.dues.total || 0), 0);
      await notifyDesk(hotel, {
        type: "booking_reminder",
        priority: "high",
        title: `${items.length} guests past check-out still owe money`,
        message: `${items.length} guests are past their check-out date but still owe money${due > 0 ? ` (${deskMoney(due)} in total)` : ""}, so they were not checked out and their rooms stay occupied. Take payment, then check them out from Check-In / Out.`,
        payload: { view: "checkinout" },
      });
    } else {
      for (const { stay, tz, dues, roomNumber } of items) {
        const guest = stay.guestInfo?.name || "A guest";
        await notifyDesk(hotel, {
          type: "booking_reminder",
          priority: "high",
          title: `Past check-out, still owes: ${guest}`,
          message: `${guest} was due out ${dayLabel(stay.checkOut, tz)} and still has ${duesText(dues)}, so they were not checked out automatically.${roomNumber ? ` Room ${roomNumber} stays occupied.` : ""} Take payment, then check them out.`,
          payload: { bookingId: String(stay._id), bookingRef: stay.confirmationCode || stay.bookingId || "", view: "bookings" },
        });
      }
    }
    await Booking.updateMany({ _id: { $in: items.map((it) => it.stay._id) } }, { $set: { overdueDueNoticeAt: now } }).catch(() => {});
  }
  if (released) logger.info(`[stays] released ${released} overdue stay(s)${hotelId ? ` for hotel ${hotelId}` : ""}`);
  return { released, held: heldCount };
}
