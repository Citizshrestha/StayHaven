/**
 * Housekeeping board: one live card per room.
 *
 * A card is a HousekeepingTask. While a room waits for cleaning (or repair)
 * its newest card is "open" (needs-cleaning, in-progress, maintenance). When
 * the room is cleaned the card is closed (clean / inspected) and kept as a
 * record of who cleaned what and when. The next time the room gets dirty a
 * new card starts, so "rooms cleaned this month" counts every cleaning.
 *
 * The room's own status is the source of truth that other screens change
 * (check-out sets "cleaning", repairs set "maintenance"). syncRoomCards()
 * brings the cards in line with the rooms. It runs before the board is read,
 * so cards never go stale, and after room changes so screens update live.
 */
import mongoose from "mongoose";
import { Room } from "../models/room.schema.js";
import { Booking } from "../models/booking.schema.js";
import { HousekeepingTask } from "../models/housekeepingTask.schema.js";
import { emitToHotel } from "../config/socket.js";
import { dayRange, DEFAULT_TIMEZONE } from "../controllers/receptionScope.js";

export const OPEN_CARD = ["needs-cleaning", "in-progress", "maintenance"];
export const CLOSED_CARD = ["clean", "inspected"];
const CHECKOUT_WINDOW_MS = 24 * 60 * 60 * 1000;

const idStr = (v) => String(v?._id || v || "");

/** Newest card per room, oldest duplicates removed. */
async function latestCards(roomIds) {
  if (!roomIds.length) return new Map();
  const cards = await HousekeepingTask.find({ room: { $in: roomIds } }).sort({ createdAt: -1, _id: -1 }).lean();
  const byRoom = new Map();
  const stale = [];
  for (const card of cards) {
    const key = idStr(card.room);
    if (!byRoom.has(key)) byRoom.set(key, card);
    else if (OPEN_CARD.includes(card.status)) stale.push(card._id); // an older open card is a duplicate
  }
  // Older open cards would show twice; close them quietly (they were never cleaned).
  if (stale.length) await HousekeepingTask.updateMany({ _id: { $in: stale } }, { $set: { status: "clean", notes: "Replaced by a newer card." } });
  return byRoom;
}

/**
 * Bring the cards of some rooms in line with the rooms.
 * @param {object} opts
 * @param {object} [opts.filter]   room filter (e.g. { hotel: id } or { hotel: { $in } })
 * @param {Array}  [opts.roomIds]  or explicit room ids
 * @param {string} [opts.timezone] hotel timezone for "leaving today"
 * @param {string} [opts.reason]   reason to record on a card that becomes dirty
 * @param {boolean} [opts.roomMarkedReady] the room was just set available by staff
 * @param {string} [opts.actorName]
 * @returns {Promise<number>} cards created or changed
 */
export async function syncRoomCards({ filter, roomIds, timezone = DEFAULT_TIMEZONE, reason, roomMarkedReady = false, actorName } = {}) {
  const roomQuery = roomIds ? { _id: { $in: roomIds.filter((id) => mongoose.isValidObjectId(id)) } } : filter;
  if (!roomQuery) return 0;
  const rooms = await Room.find(roomQuery).select("hotel company roomNumber type floor status price").lean();
  if (!rooms.length) return 0;
  const ids = rooms.map((r) => r._id);
  const now = new Date();
  const { start, end } = dayRange(timezone);

  const [cards, inHouse, recentOut] = await Promise.all([
    latestCards(ids),
    Booking.find({ room: { $in: ids }, status: "Checked-In" }).select("room checkOut").lean(),
    Booking.find({ room: { $in: ids }, status: "Checked-Out", updatedAt: { $gte: new Date(now - CHECKOUT_WINDOW_MS) } }).select("room").lean(),
  ]);
  const stayByRoom = new Map(inHouse.map((b) => [idStr(b.room), b]));
  const checkedOut = new Set(recentOut.map((b) => idStr(b.room)));

  const creates = [];
  const updates = [];
  const touchedHotels = new Set();

  for (const room of rooms) {
    const key = idStr(room._id);
    const card = cards.get(key);
    const stay = stayByRoom.get(key);
    const isOccupied = Boolean(stay) || room.status === "occupied";
    const checkoutToday = Boolean(stay && stay.checkOut >= start && stay.checkOut <= end);
    const dirtyReason = reason || (checkedOut.has(key) ? "checkout" : "manual");
    const base = {
      hotel: room.hotel, company: room.company, room: room._id, roomNumber: room.roomNumber,
      roomType: room.type, floor: room.floor, isOccupied, checkoutToday,
      estimatedTime: room.price > 9000 ? 45 : 30,
    };
    const fresh = (status, extra = {}) => creates.push({
      ...base, status, priority: status === "needs-cleaning" && dirtyReason === "checkout" ? "high" : "normal",
      ...(status === "needs-cleaning" ? { reason: dirtyReason, dirtySince: now } : {}),
      lastCleaned: card?.lastCleaned, ...extra,
    });

    if (!card) {
      fresh(room.status === "maintenance" ? "maintenance" : room.status === "cleaning" ? "needs-cleaning" : "clean");
      touchedHotels.add(idStr(room.hotel));
      continue;
    }

    const set = {};
    if (card.isOccupied !== isOccupied) set.isOccupied = isOccupied;
    if (card.checkoutToday !== checkoutToday) set.checkoutToday = checkoutToday;
    if (card.roomNumber !== room.roomNumber) set.roomNumber = room.roomNumber;
    const open = OPEN_CARD.includes(card.status);

    if (room.status === "maintenance") {
      if (card.status !== "maintenance") {
        if (open) Object.assign(set, { status: "maintenance", startedAt: null });
        else { fresh("maintenance"); touchedHotels.add(idStr(room.hotel)); }
      }
    } else if (room.status === "cleaning") {
      if (!open) { fresh("needs-cleaning"); touchedHotels.add(idStr(room.hotel)); }
      else if (card.status === "maintenance") {
        Object.assign(set, { status: "needs-cleaning", reason: reason || "after-repair", dirtySince: now, startedAt: null, assignedTo: null, assignedToName: null });
      } else if (reason === "checkout" && card.reason !== "checkout") {
        Object.assign(set, { reason: "checkout", priority: "high" });
      }
    } else if (card.status === "maintenance") {
      // Taken out of maintenance by hand: staff said it is ready.
      Object.assign(set, { status: "clean", completedAt: now, notes: actorName ? `Marked ready by ${actorName}.` : card.notes });
    } else if (open && roomMarkedReady && ["available", "reserved"].includes(room.status)) {
      Object.assign(set, { status: "clean", completedAt: now, notes: actorName ? `Marked ready by ${actorName}.` : card.notes });
    }

    if (Object.keys(set).length) {
      updates.push({ updateOne: { filter: { _id: card._id }, update: { $set: set } } });
      if (set.status || set.reason || set.isOccupied !== undefined) touchedHotels.add(idStr(room.hotel));
    }
  }

  if (creates.length) await HousekeepingTask.insertMany(creates);
  if (updates.length) await HousekeepingTask.bulkWrite(updates);
  for (const hotel of touchedHotels) {
    try { emitToHotel(hotel, "housekeeping-update", { type: "sync" }); } catch { /* sockets are best-effort */ }
  }
  return creates.length + updates.length;
}

/** Fire-and-forget sync after a room changed somewhere else in the app. */
export const syncRoomCardsSoon = (opts) => {
  syncRoomCards(opts).catch(() => { /* the next board read repairs it */ });
};

/** The newest card of each room in the filter (what the board shows). */
export async function boardCards(filter) {
  return HousekeepingTask.aggregate([
    { $match: filter },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: "$room", card: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$card" } },
  ]);
}

/** Rooms with a guest arriving today (cleaning these first matters most). */
export async function arrivingToday(filter, timezone = DEFAULT_TIMEZONE) {
  const { start, end } = dayRange(timezone);
  const rows = await Booking.find({ ...filter, status: { $in: ["Confirmed", "Pending"] }, checkIn: { $gte: start, $lte: end }, room: { $ne: null } })
    .select("room").lean();
  return new Set(rows.map((b) => idStr(b.room)));
}
