import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { registerStay } from './helpers/registeredGuests.js';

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
    await import('../models/invoice.schema.js');
    const { validateCheckIn, performCheckIn, getTodayDepartures, getCheckInRooms } = await import('../controllers/receptionController.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { dayRange } = await import('../controllers/receptionScope.js');
    // Due out today (Kathmandu), already past: still in, but not yet released.
    const TODAY = dayRange('Asia/Kathmandu').start;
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
    // Each stay has its guest registered with photo ID, as check-in requires.
    const booking = async (r, extra = {}) => {
      const b = await Booking.create({ hotel: hotel._id, company, room: r._id, checkIn: new Date(Date.now() - H), checkOut: new Date(Date.now() + 23 * H),
        guests: { adults: 2, children: 0 }, totalAmount: 1469, status: 'Confirmed', paymentStatus: 'paid', guestInfo: { name: 'Citiz Shrestha', email: 'c@ci.test' }, ...extra });
      await registerStay(b);
      return b;
    };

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
    await booking(r2, { checkIn: new Date(TODAY.getTime() - 24 * H), checkOut: TODAY, status: 'Checked-In', guestInfo: { name: 'Mina Shrestha' }, confirmationCode: 'SH-MINA' });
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

    // 8. The same guest is still in from an earlier stay (2 days past check-out) and booked again.
    const guestUser = new mongoose.Types.ObjectId();
    const r11 = await room(11, { status: 'occupied' });
    const earlier = await booking(r11, { user: guestUser, checkIn: new Date(TODAY.getTime() - 48 * H), checkOut: TODAY, status: 'Checked-In', confirmationCode: 'SH-EARLIER', guestInfo: { name: 'Citiz Shrestha', email: 'citiz@ci.test' } });
    const again = await booking(r11, { user: guestUser, confirmationCode: 'SH-AGAIN', guestInfo: { name: 'Citiz Shrestha', email: 'citiz@ci.test' } });
    const same = await checkIn(again._id);
    assert.equal(same.status, 409);
    assert.equal(same.body.code, 'ROOM_OCCUPIED');
    assert.equal(same.body.occupant.sameGuest, true);
    assert.equal(same.body.occupant.daysOverdue, 0, 'due out today');
    assert.equal(same.body.occupant.balance.total, 0, 'earlier stay is paid');
    assert.match(same.body.message, /Citiz Shrestha is still checked in to Room 11 from an earlier stay/);
    assert.equal(same.body.room.roomNumber, '11');

    const continued = await checkIn(again._id, { endPreviousStay: String(earlier._id) });
    assert.equal(continued.status, 200, continued.body.message);
    assert.equal(continued.body.endedPreviousStay, 'SH-EARLIER');
    assert.equal((await Booking.findById(earlier._id).lean()).status, 'Checked-Out');
    assert.match((await Booking.findById(earlier._id).lean()).specialRequests, /stayed on in the room/);
    assert.equal((await Booking.findById(again._id).lean()).status, 'Checked-In');
    assert.equal((await Room.findById(r11._id).lean()).status, 'occupied', 'the room is not sent for cleaning');

    // 9. Same guest by email only (no account), earlier stay still owes money: nothing changes.
    const r12 = await room(12, { status: 'occupied' });
    const owing = await booking(r12, { checkIn: new Date(TODAY.getTime() - 24 * H), checkOut: TODAY, status: 'Checked-In', paymentStatus: 'unpaid', paidAmount: 0, totalAmount: 1000, guestInfo: { name: 'Sita', email: 'Sita@CI.test' } });
    const sitaAgain = await booking(r12, { guestInfo: { name: 'Sita', email: 'sita@ci.test' } });
    const owes = await checkIn(sitaAgain._id);
    assert.equal(owes.body.occupant.sameGuest, true, 'matched by email, any case');
    assert.equal(owes.body.occupant.balance.total, 1000);
    const blockedByBill = await checkIn(sitaAgain._id, { endPreviousStay: String(owing._id) });
    assert.equal(blockedByBill.status, 409);
    assert.equal(blockedByBill.body.code, 'ROOM_PREVIOUS_STAY_BALANCE');
    assert.match(blockedByBill.body.message, /still has money due/);
    assert.equal((await Booking.findById(owing._id).lean()).status, 'Checked-In', 'earlier stay untouched');
    assert.equal((await Booking.findById(sitaAgain._id).lean()).status, 'Confirmed', 'new stay untouched');

    // 10. Someone else's stay can't be ended this way.
    const r13 = await room(13, { status: 'occupied' });
    const stranger = await booking(r13, { status: 'Checked-In', guestInfo: { name: 'Stranger', email: 'x@ci.test', phone: '9811111111' } });
    const mine = await booking(r13, { guestInfo: { name: 'Me', email: 'me@ci.test', phone: '9822222222' } });
    const notMine = await checkIn(mine._id, { endPreviousStay: String(stranger._id) });
    assert.equal(notMine.status, 409);
    assert.equal(notMine.body.code, 'ROOM_OCCUPIED');
    assert.equal(notMine.body.occupant.sameGuest, false);
    assert.equal((await Booking.findById(stranger._id).lean()).status, 'Checked-In');
    const direct = await perform(mine._id, { endPreviousStay: String(stranger._id) });
    assert.equal(direct.body.code, 'ROOM_PREVIOUS_STAY_CHANGED', 'refused even without the route guard');
    assert.equal((await Booking.findById(stranger._id).lean()).status, 'Checked-In');

    // 11. Past the check-out date: checked out automatically only if nothing is owed.
    const r14 = await room(14, { status: 'occupied' });
    const gone = await booking(r14, { checkIn: new Date(TODAY.getTime() - 48 * H), checkOut: new Date(TODAY.getTime() - 24 * H), status: 'Checked-In',
      paymentStatus: 'unpaid', paidAmount: 0, totalAmount: 800, guestInfo: { name: 'Overdue Guest' }, confirmationCode: 'SH-OVERDUE' });
    const r15 = await room(15, { status: 'occupied' });       // paid overdue stay, but someone else is in now
    const old15 = await booking(r15, { checkIn: new Date(TODAY.getTime() - 48 * H), checkOut: new Date(TODAY.getTime() - 24 * H), status: 'Checked-In', guestInfo: { name: 'Old' } });
    await booking(r15, { status: 'Checked-In', guestInfo: { name: 'Current' } });
    const r16 = await room(16, { status: 'occupied' });       // paid overdue stay, room free after
    const paid16 = await booking(r16, { checkIn: new Date(TODAY.getTime() - 48 * H), checkOut: new Date(TODAY.getTime() - 24 * H), status: 'Checked-In', guestInfo: { name: 'Paid Guest' } });
    const dep = await new Promise((resolve) => getTodayDepartures({ query: {}, user: desk, params: {} }, respond(resolve)));
    assert.equal(dep.status, 200, dep.body.message);
    // Owes money: kept in, room stays occupied, desk told, still on the departures list as overdue.
    assert.equal((await Booking.findById(gone._id).lean()).status, 'Checked-In');
    assert.equal((await Room.findById(r14._id).lean()).status, 'occupied');
    const held = await Notification.findOne({ 'payload.bookingId': String(gone._id) }).lean();
    assert.match(held.title, /Past check-out, still owes: Overdue Guest/);
    assert.match(held.message, /Rs\s?800 to pay/);
    const listed = dep.body.data.find((d) => String(d._id) === String(gone._id));
    assert.ok(listed && listed.overdue, 'on Check-In / Out as overdue');
    // Paid: checked out, room freed (unless someone else is in it).
    assert.equal((await Booking.findById(paid16._id).lean()).status, 'Checked-Out');
    assert.match((await Booking.findById(paid16._id).lean()).specialRequests, /Auto check-out/);
    assert.equal((await Room.findById(r16._id).lean()).status, 'available');
    assert.equal((await Booking.findById(old15._id).lean()).status, 'Checked-Out');
    assert.equal((await Room.findById(r15._id).lean()).status, 'occupied', "another guest's room stays occupied");
    assert.match((await Notification.findOne({ 'payload.bookingId': String(paid16._id) }).lean()).title, /Checked out automatically: Paid Guest/);
    // Due out today: left for the desk.
    assert.equal((await Booking.findById(owing._id).lean()).status, 'Checked-In');

    // 12. The room list for a check-in: the booked room (and why it can't be used) plus free rooms.
    const list = await new Promise((resolve) => getCheckInRooms({ params: { bookingId: String(b8._id) }, query: {}, user: desk }, respond(resolve)));
    assert.equal(list.status, 200, list.body.message);
    assert.equal(list.body.data.booked.roomNumber, '8');
    assert.equal(list.body.data.booked.ready, false);
    assert.ok(list.body.data.rooms.some((r) => r.roomNumber === '16'), 'a room freed by the release can be chosen');
    assert.ok(!list.body.data.rooms.some((r) => r.roomNumber === '14'), 'a room whose guest still owes is not offered');
    assert.ok(!list.body.data.rooms.some((r) => r.roomNumber === '15'));
    const chosen = await checkIn(b8._id, { roomId: String(r16._id) });
    assert.equal(chosen.status, 200, chosen.body.message);
    assert.equal(chosen.body.movedFrom, '8');

    // 13. Many at once (first run after shipping): one summary notice each way, not one per stay.
    const { releaseOverdueStays } = await import('../services/overdueStays.js');
    const hotel2 = await Hotel.create({ name: 'Busy Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'y' }, contact: { phone: '9800000001', email: 'b@ci.test' }, images: ['https://ci.invalid/b.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    for (let n = 0; n < 8; n += 1) {
      const owes = n < 4;
      const r = await Room.create({ hotel: hotel2._id, company, roomName: `B${n}`, roomNumber: `B${n}`, type: 'double', price: 500, status: 'occupied' });
      await Booking.create({ hotel: hotel2._id, company, room: r._id, checkIn: new Date(TODAY.getTime() - 72 * H), checkOut: new Date(TODAY.getTime() - 48 * H),
        guests: { adults: 1, children: 0 }, totalAmount: 500, paidAmount: owes ? 0 : 500, paymentStatus: owes ? 'unpaid' : 'paid', status: 'Checked-In', guestInfo: { name: `Old ${n}` } });
    }
    const swept = await releaseOverdueStays({ hotelId: hotel2._id });
    assert.deepEqual(swept, { released: 4, held: 4 });
    const h2 = { 'payload.hotelId': String(hotel2._id) };
    assert.equal(await Notification.countDocuments({ ...h2, title: /^(Checked out automatically|Past check-out, still owes):/ }), 0, 'no flood of single notices');
    assert.ok(await Notification.findOne({ ...h2, title: '4 stays checked out automatically' }).lean());
    const owingSummary = await Notification.findOne({ ...h2, title: '4 guests past check-out still owe money' }).lean();
    assert.ok(owingSummary);
    assert.match(owingSummary.message, /Rs\s?2,000 in total/);
    assert.equal(await Room.countDocuments({ hotel: hotel2._id, status: 'available' }), 4);
    assert.equal(await Room.countDocuments({ hotel: hotel2._id, status: 'occupied' }), 4);
    const before = await Notification.countDocuments(h2);
    assert.deepEqual(await releaseOverdueStays({ hotelId: hotel2._id }), { released: 0, held: 4 });
    assert.equal(await Notification.countDocuments(h2), before, 'running again sends nothing new');
  });
});
