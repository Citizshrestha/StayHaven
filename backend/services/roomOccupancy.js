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
    .select("_id bookingId confirmationCode guestInfo checkOut")
    .session(session || null)
    .lean();
}

/** The 409 for "someone else is still in this room", with what the desk needs. */
export function roomOccupiedError(room, occupant, timeZone) {
  const name = occupant?.guestInfo?.name || "Another guest";
  const due = occupant?.checkOut ? dayLabel(occupant.checkOut, timeZone) : null;
  const overdue = occupant?.checkOut && new Date(occupant.checkOut) <= new Date();
  const when = due ? (overdue ? `, due out ${due} but not checked out yet` : `, due out ${due}`) : "";
  return fail(
    `Room ${room?.roomNumber || ""} still has ${name} checked in${when}. Check them out first, or check this guest in to another room.`.replace("Room  ", "Room "),
    "ROOM_OCCUPIED",
    {
      occupant: {
        bookingId: String(occupant?._id || ""),
        ref: occupant?.confirmationCode || occupant?.bookingId || "",
        name,
        checkOut: occupant?.checkOut || null,
      },
    },
  );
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
  if (occupant) throw roomOccupiedError(room, occupant, timeZone);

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
