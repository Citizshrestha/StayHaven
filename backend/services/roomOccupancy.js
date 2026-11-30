// Who is in a room right now, decided from the bookings themselves.
//
// A room's `status` is a label many screens write (booking, room change,
// offline queue, housekeeping). It can be left saying "occupied" when nobody
// is there, for example after a failed check-in or a room change. Check-in
// must not trust that label: a room is taken only while another booking on
// it is checked in.

import { Booking } from "../models/booking.schema.js";
import { Room } from "../models/room.schema.js";
import { findReservationConflict } from "./bookingAvailability.js";

const NOT_READY = ["cleaning", "maintenance"];

const fail = (message, code, extra = {}) => Object.assign(new Error(message), { status: 409, code, ...extra });

const dayLabel = (d, timeZone) => {
  try {
    return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone });
  } catch {
    return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
};

/** The booking checked in to this room now (other than `exclude`), or null. */
export function findRoomOccupant(roomId, { exclude, session } = {}) {
  if (!roomId) return Promise.resolve(null);
  return Booking.findOne({
    room: roomId,
    status: "Checked-In",
    ...(exclude ? { _id: { $ne: exclude } } : {}),
  })
    .select("_id bookingId confirmationCode guestInfo checkIn checkOut user hotel company room totalAmount paidAmount paymentStatus")
    .session(session || null)
    .lean();
}

const norm = (v) => String(v || "").trim().toLowerCase();
const digits = (v) => String(v || "").replace(/\D/g, "").slice(-10);

/**
 * Whether two bookings are for the same person: the same guest account, or
 * the same email, or the same phone number. Used when a guest who is still
 * checked in has booked another stay in the same room.
 */
export function sameGuest(a, b) {
  if (!a || !b) return false;
  if (a.user && b.user && String(a.user) === String(b.user)) return true;
  const ea = norm(a.guestInfo?.email);
  if (ea && ea === norm(b.guestInfo?.email)) return true;
  const pa = digits(a.guestInfo?.phone);
  return pa.length >= 7 && pa === digits(b.guestInfo?.phone);
}

/** Whole days between a stay's check-out date and now (0 if not past it). */
export function daysOverdue(checkOut, now = new Date()) {
  const t = new Date(checkOut).getTime();
  if (!Number.isFinite(t) || t > now.getTime()) return 0;
  return Math.floor((now.getTime() - t) / 86400000);
}

/**
 * The 409 for "someone is still checked in to this room", with what the desk
 * needs to sort it out. `booking` is the stay being checked in: when the
 * guest in the room is the same person, the message says so, because the
 * fix is to end their earlier stay, not to move anyone.
 */
export function roomOccupiedError(room, occupant, timeZone, booking = null) {
  const name = occupant?.guestInfo?.name || "Another guest";
  const roomLabel = `Room ${room?.roomNumber || ""}`.trim();
  const due = occupant?.checkOut ? dayLabel(occupant.checkOut, timeZone) : null;
  const late = occupant?.checkOut ? daysOverdue(occupant.checkOut) : 0;
  const overdue = occupant?.checkOut && new Date(occupant.checkOut) <= new Date();
  const same = sameGuest(occupant, booking);
  let message;
  if (same) {
    message = `${name} is still checked in to ${roomLabel} from an earlier stay${due ? ` that was due to end ${due}` : ""}. End that stay to check in this one.`;
  } else {
    const when = due ? (overdue ? `, due out ${due} but not checked out yet` : `, due out ${due}`) : "";
    message = `${roomLabel} still has ${name} checked in${when}. Check them out first, or check this guest in to another room.`;
  }
  return fail(message, "ROOM_OCCUPIED", {
    occupant: {
      bookingId: String(occupant?._id || ""),
      ref: occupant?.confirmationCode || occupant?.bookingId || "",
      name,
      checkIn: occupant?.checkIn || null,
      checkOut: occupant?.checkOut || null,
      daysOverdue: late,
      sameGuest: same,
    },
  });
}

export function roomNotReadyError(room) {
  return fail(
    `Room ${room?.roomNumber || ""} is not ready (${room?.status}). Mark it clean, or check this guest in to another room.`.replace("Room  ", "Room "),
    "ROOM_NOT_READY",
  );
}

/**
 * Rooms this guest could be checked in to instead: ready now, nobody in
 * them, and free for the rest of the stay. The booked room comes last if
 * at all (it's the one that's blocked). Same type first, then by price.
 */
export async function alternativeRooms(booking, { limit = 20 } = {}) {
  const now = new Date();
  const start = new Date(Math.max(now.getTime(), new Date(booking.checkIn).getTime()));
  const end = new Date(booking.checkOut);
  if (!(end > start)) return [];
  const bookedRoomId = String(booking.room?._id || booking.room || "");
  const booked = bookedRoomId ? await Room.findById(bookedRoomId).select("type roomName").lean() : null;

  const rooms = await Room.find({ hotel: booking.hotel, status: { $nin: NOT_READY }, ...(bookedRoomId ? { _id: { $ne: bookedRoomId } } : {}) })
    .select("_id roomNumber roomName type price maxGuests status")
    .sort({ roomNumber: 1 })
    .lean();
  if (!rooms.length) return [];

  const ids = rooms.map((r) => r._id);
  const [inHouse, clashes] = await Promise.all([
    Booking.distinct("room", { room: { $in: ids }, status: "Checked-In", _id: { $ne: booking._id } }),
    Booking.distinct("room", {
      room: { $in: ids },
      _id: { $ne: booking._id },
      checkIn: { $lt: end },
      checkOut: { $gt: start },
      $or: [
        { status: { $in: ["Confirmed", "Checked-In"] } },
        { status: "Pending", $or: [{ paymentHoldExpiresAt: { $exists: false } }, { paymentHoldExpiresAt: null }, { paymentHoldExpiresAt: { $gt: now } }] },
      ],
    }),
  ]);
  const taken = new Set([...inHouse, ...clashes].map(String));
  const guests = Number(booking.guests?.adults || 1) + Number(booking.guests?.children || 0);
  const sameType = (r) => (booked?.type && r.type === booked.type) || (booked?.roomName && r.roomName === booked.roomName);

  return rooms
    .filter((r) => !taken.has(String(r._id)) && (!r.maxGuests || r.maxGuests >= guests))
    .sort((a, b) => Number(sameType(b)) - Number(sameType(a)) || Number(a.price || 0) - Number(b.price || 0))
    .slice(0, limit)
    .map((r) => ({ _id: String(r._id), roomNumber: r.roomNumber, type: r.type || r.roomName || "", price: r.price ?? null, maxGuests: r.maxGuests ?? null, sameType: Boolean(sameType(r)) }));
}

/**
 * Inside the check-in transaction: makes sure `roomId` can take this guest
 * and marks it occupied. Throws ROOM_OCCUPIED / ROOM_NOT_READY /
 * ROOM_UNAVAILABLE. Bumping reservationVersion makes two check-ins into the
 * same room at once conflict, so only one wins. Returns the room as it was
 * before, so the caller can tell a stale "occupied" label was corrected.
 */
export async function claimRoomForCheckIn({ booking, roomId, session, timeZone }) {
  const room = await Room.findOne({ _id: roomId, hotel: booking.hotel }).session(session || null).lean();
  if (!room) throw fail("That room no longer exists. Choose another room.", "ROOM_UNAVAILABLE");
  if (NOT_READY.includes(room.status)) throw roomNotReadyError(room);

  const occupant = await findRoomOccupant(room._id, { exclude: booking._id, session });
  if (occupant) throw roomOccupiedError(room, occupant, timeZone, booking);

  // A different room must also be free for the rest of this stay.
  if (String(room._id) !== String(booking.room?._id || booking.room)) {
    const start = new Date(Math.max(Date.now(), new Date(booking.checkIn).getTime()));
    const clash = await findReservationConflict({ room: room._id, checkIn: start, checkOut: booking.checkOut, exclude: booking._id, session });
    if (clash) throw fail(`Room ${room.roomNumber} is booked by another guest during this stay. Choose another room.`, "ROOM_UNAVAILABLE");
  }

  await Room.updateOne(
    { _id: room._id },
    { $inc: { reservationVersion: 1 }, $set: { status: "occupied" } },
    { session },
  );
  return room;
}
