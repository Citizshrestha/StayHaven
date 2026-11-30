import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Check-in decides whether a room is taken by who is checked in to it, not by
// the room's status label, and never leaves a room marked "occupied" when the
// check-in doesn't go through.
test('check-in: stale room label, guest still in the room, moving rooms, races', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    await import('../models/company.schema.js');
    await import('../models/guest.schema.js');
    const { validateCheckIn, performCheckIn } = await import('../controllers/receptionController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-ci', email: 'owner@ci.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Check-in Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@ci.test' }, images: ['https://ci.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const desk = (await User.create({ fullname: 'Desk', username: 'desk-ci', email: 'd@ci.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id] })).toObject();

    const respond = (resolve) => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } });
    const req = (bookingId, body = {}) => ({ params: { bookingId: String(bookingId) }, query: {}, body, user: desk, get: () => 'test', ip: '127.0.0.1' });
    // The route: validateCheckIn, then performCheckIn.
    const checkIn = (bookingId, body) => new Promise((resolve, reject) => {
      const r = req(bookingId, body);
      Promise.resolve(validateCheckIn(r, respond(resolve), () => {
        Promise.resolve(performCheckIn(r, respond(resolve))).catch(reject);
      })).catch(reject);
    });
    // performCheckIn alone, as when two desks press at the same moment.
    const perform = (bookingId, body) => new Promise((resolve, reject) => {
      Promise.resolve(performCheckIn(req(bookingId, body), respond(resolve))).catch(reject);
    });

    const H = 3600000;
    const room = (n, extra = {}) => Room.create({ hotel: hotel._id, company, roomName: `R${n}`, roomNumber: String(n), type: 'double', price: 1000, maxGuests: 3, ...extra });
    const booking = (r, extra = {}) => Booking.create({ hotel: hotel._id, company, room: r._id, checkIn: new Date(Date.now() - H), checkOut: new Date(Date.now() + 23 * H),
      guests: { adults: 2, children: 0 }, totalAmount: 1469, status: 'Confirmed', paymentStatus: 'paid', guestInfo: { name: 'Citiz Shrestha', email: 'c@ci.test' }, ...extra });

    // 1. Room marked "occupied" but nobody is checked in: the label is stale, check-in goes ahead.
    const r1 = await room(1, { status: 'occupied' });
    const cancelled = await booking(r1, { checkIn: new Date(Date.now() - 25 * H), checkOut: new Date(Date.now() - H), status: 'Cancelled' });
    const b1 = await booking(r1);
    const ok1 = await checkIn(b1._id);
    assert.equal(ok1.status, 200, ok1.body.message);
    assert.equal((await Booking.findById(b1._id).lean()).status, 'Checked-In');
    assert.equal((await Room.findById(r1._id).lean()).status, 'occupied');
    assert.equal((await Booking.findById(cancelled._id).lean()).status, 'Cancelled', 'the cancelled stay is untouched');

    // 2. Last night's guest is still checked in to the booked room.
    const r2 = await room(2, { status: 'occupied' });
    await booking(r2, { checkIn: new Date(Date.now() - 25 * H), checkOut: new Date(Date.now() - H), status: 'Checked-In', guestInfo: { name: 'Mina Shrestha' }, confirmationCode: 'SH-MINA' });
    const b2 = await booking(r2);
    const free = await room(3);                                  // free for the whole stay
    const bookedLater = await room(4);                           // someone arrives later in the stay
    await booking(bookedLater, { checkIn: new Date(Date.now() + 5 * H), checkOut: new Date(Date.now() + 48 * H), guestInfo: { name: 'Later' } });
    await room(5, { status: 'cleaning' });                       // not ready
    const inUse = await room(6, { status: 'occupied' });         // someone is in it
    await booking(inUse, { status: 'Checked-In', guestInfo: { name: 'In room 6' } });
    await room(7, { maxGuests: 1 });                             // too small for 2 guests

    const blocked = await checkIn(b2._id);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'ROOM_OCCUPIED');
    assert.match(blocked.body.message, /Room 2 still has Mina Shrestha checked in/);
    assert.match(blocked.body.message, /not checked out yet/);
    assert.equal(blocked.body.occupant.name, 'Mina Shrestha');
    assert.equal(blocked.body.occupant.ref, 'SH-MINA');
    const offered = blocked.body.alternatives.map((r) => r.roomNumber);
    assert.ok(offered.includes('3'), 'a free room is offered');
    for (const n of ['2', '4', '5', '6', '7']) assert.ok(!offered.includes(n), `room ${n} is not offered`);
    assert.equal((await Booking.findById(b2._id).lean()).status, 'Confirmed', 'nothing changed');

    // 3. Moving to a room that's taken later in the stay, or in use, is refused.
    const clash = await checkIn(b2._id, { roomId: String(bookedLater._id) });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.code, 'ROOM_UNAVAILABLE');
    assert.equal((await checkIn(b2._id, { roomId: String(inUse._id) })).body.code, 'ROOM_OCCUPIED');
    assert.equal((await checkIn(b2._id, { roomId: 'not-a-room' })).status, 400);
    const otherHotelRoom = await Room.create({ hotel: new mongoose.Types.ObjectId(), company, roomName: 'X', roomNumber: '99', type: 'double', price: 1 });
    assert.equal((await checkIn(b2._id, { roomId: String(otherHotelRoom._id) })).body.code, 'ROOM_UNAVAILABLE', "another hotel's room can't be used");

    // 4. Checking in to the free room: moved, price kept, noted on the booking.
    const moved = await checkIn(b2._id, { roomId: String(free._id) });
    assert.equal(moved.status, 200, moved.body.message);
    assert.equal(moved.body.movedFrom, '2');
    const b2After = await Booking.findById(b2._id).lean();
    assert.equal(String(b2After.room), String(free._id));
    assert.equal(b2After.status, 'Checked-In');
    assert.equal(b2After.totalAmount, 1469, 'the guest keeps the price they booked');
    assert.match(b2After.specialRequests, /Room 2 to Room 3/);
    assert.equal((await Room.findById(free._id).lean()).status, 'occupied');

    // 5. The booked room isn't clean: said so, with other rooms offered.
    const r8 = await room(8, { status: 'cleaning' });
    const b8 = await booking(r8);
    const dirty = await checkIn(b8._id);
    assert.equal(dirty.body.code, 'ROOM_NOT_READY');
    assert.ok(Array.isArray(dirty.body.alternatives));

    // 6. A check-in that fails leaves the room as it was (the old guard marked it occupied first).
    const r9 = await room(9);
    const b9 = await booking(r9);
    const stale = await perform(b9._id, { __v: 99 });
    assert.equal(stale.status, 409);
    assert.equal((await Room.findById(r9._id).lean()).status, 'available', 'room not left marked occupied');
    assert.equal((await checkIn(b9._id)).status, 200, 'and check-in works afterwards');

    // 7. Two guests put in one room at the same moment: only one gets it.
    const r10 = await room(10);
    const first = await booking(r10, { guestInfo: { name: 'First' } });
    const second = await booking(r10, { guestInfo: { name: 'Second' } });
    const results = await Promise.all([perform(first._id), perform(second._id)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409], JSON.stringify(results.map((r) => r.body.message)));
    assert.equal(await Booking.countDocuments({ room: r10._id, status: 'Checked-In' }), 1);
  });
});
