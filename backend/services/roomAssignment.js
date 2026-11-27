import { Room } from '../models/room.schema.js';
import { findReservationConflict } from './bookingAvailability.js';
import { AppError } from '../middleware/errorHandler.js';

const same = (a, b) => String(a) === String(b);

// Guests no longer pick a room online: the page shows the cheapest room that
// is free for their dates, and the hotel assigns the actual room at check-in.
// So when a guest books, the server picks the room itself instead of trusting
// the one the page sent, which may have been taken a moment ago.
//
//   1. The room the page showed, if it is still free (its price is what the
//      guest saw).
//   2. Otherwise another free room that fits the guests and costs no more,
//      closest in price first.
//   3. Only dearer rooms free: refused with the new price, nothing charged.
//   4. Nothing free: refused.
//
// Each room is locked (reservationVersion) before it is checked, inside the
// caller's transaction, so two bookings can never take the same room.
// `exclude` is a booking that may already sit on a room (a late payment
// being moved) and does not count as a clash.
export async function pickFreeRoom({ hotelId, preferredRoomId, start, end, guestCount, maxPrice, company, exclude, session }) {
  const rooms = await Room.find({ hotel: hotelId, status: { $ne: 'maintenance' } })
    .select('_id price maxGuests company').session(session).lean();
  const preferred = rooms.find((r) => same(r._id, preferredRoomId));
  const limit = Number.isFinite(maxPrice) ? maxPrice : Number(preferred?.price);
  const fits = (r) => (!company || same(r.company, company)) && Number(r.maxGuests || 0) >= guestCount;
  const others = rooms.filter((r) => !same(r._id, preferredRoomId) && fits(r));
  const affordable = others.filter((r) => Number(r.price) <= limit).sort((a, b) => Number(b.price) - Number(a.price));
  const dearer = others.filter((r) => !(Number(r.price) <= limit)).sort((a, b) => Number(a.price) - Number(b.price));
  const order = [...(preferred && fits(preferred) ? [preferred] : []), ...affordable];

  const freeLocked = async (candidate) => {
    const room = await Room.findOneAndUpdate(
      { _id: candidate._id, hotel: hotelId, status: { $ne: 'maintenance' } },
      { $inc: { reservationVersion: 1 } }, { new: true, session },
    );
    if (!room) return null;
    const clash = await findReservationConflict({ room: room._id, checkIn: start, checkOut: end, exclude, session });
    return clash ? null : room;
  };

  for (const candidate of order) {
    const room = await freeLocked(candidate);
    if (room) return room;
  }
  // Tell the guest the new price rather than charging more than they saw.
  for (const candidate of dearer) {
    const room = await freeLocked(candidate);
    if (room) {
      throw Object.assign(new AppError(`Prices changed: the cheapest free room for those dates is now Rs ${Number(room.price).toLocaleString('en-IN')} a night. Nothing was charged.`, 409),
        { code: 'ROOM_PRICE_CHANGED', price: Number(room.price) });
    }
  }
  throw Object.assign(new AppError('No rooms are free for those dates. Nothing was charged. Try other dates.', 409), { code: 'NO_ROOMS_FREE' });
}

// Quick, unlocked look: is any room in the hotel free for these dates?
export async function hotelHasFreeRoom({ hotelId, start, end, guestCount = 1 }) {
  const rooms = await Room.find({ hotel: hotelId, status: { $ne: 'maintenance' }, maxGuests: { $gte: guestCount } }).select('_id').lean();
  for (const room of rooms) {
    if (!(await findReservationConflict({ room: room._id, checkIn: start, checkOut: end }))) return true;
  }
  return false;
}
