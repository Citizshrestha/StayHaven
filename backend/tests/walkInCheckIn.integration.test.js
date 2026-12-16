import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { completeAdult } from './helpers/registeredGuests.js';

test('walk-in check-out date is read in the hotel time zone; today means a same-day stay', async () => {
  const { walkInCheckOut } = await import('../controllers/bookingController.js');
  // 17:09 in Kathmandu on 28 Nov = 11:24 UTC.
  const now = new Date('2026-11-28T11:24:00Z');
  const tonight = walkInCheckOut('2026-11-28', 'Asia/Kathmandu', now);
  assert.equal(tonight.toISOString(), '2026-11-28T18:14:59.000Z', 'ends at 23:59:59 Kathmandu time');
  assert.equal(walkInCheckOut('2026-11-30', 'Asia/Kathmandu', now).toISOString(), '2026-11-30T00:00:00.000Z', 'later dates unchanged');
  assert.throws(() => walkInCheckOut('2026-11-27', 'Asia/Kathmandu', now), /before today/);
  // Just after midnight in Kathmandu it is still the 28th in UTC: the 29th is "today".
  const early = new Date('2026-11-28T18:30:00Z');
  assert.equal(walkInCheckOut('2026-11-29', 'Asia/Kathmandu', early).toISOString(), '2026-11-29T18:14:59.000Z');
  assert.throws(() => walkInCheckOut('2026-11-28', 'Asia/Kathmandu', early), /before today/);
  assert.ok(walkInCheckOut('2026-11-28', 'Not/AZone', now) > now, 'a bad zone falls back to Kathmandu');
});

test('walk-in: guest register required, eSewa/Khalti/bank transfer accepted, same-day stay billed as one night', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    await import('../models/company.schema.js');
    const { checkInWalkInGuest } = await import('../controllers/bookingController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(checkInWalkInGuest({ params: {}, query: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-wi', email: 'owner@wi.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Walk-in Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@wi.test' }, images: ['https://wi.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const desk = (await User.create({ fullname: 'Desk', username: 'desk-wi', email: 'd@wi.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id] })).toObject();
    const room = (n) => Room.create({ hotel: hotel._id, company, roomName: `R${n}`, roomNumber: String(n), type: 'double', price: 1000 });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const body = (r, extra = {}) => ({ guestName: 'Ram Thapa', guestPhone: '9812345678', roomId: String(r._id), hotelId: String(hotel._id), checkOutDate: today, paymentMethod: 'esewa', guests: [completeAdult()], ...extra });

    const r1 = await room(101);
    const sameDay = await call({ user: desk, body: body(r1) });
    assert.equal(sameDay.status, 201, sameDay.body.message);
    const b1 = await Booking.findById(sameDay.body.booking._id).lean();
    assert.equal(b1.status, 'Checked-In');
    assert.equal(b1.guestInfo.idNumber, '27-01-75-12345', 'the lead guest\'s ID from the register');
    const { StayGuest } = await import('../models/stayGuest.schema.js');
    assert.equal(await StayGuest.countDocuments({ booking: b1._id }), 1, 'the guest is on the register');

    // No register, or one missing the photo ID: refused, and the room stays free.
    const rNo = await room(110);
    assert.equal((await call({ user: desk, body: body(rNo, { guests: undefined }) })).status, 400);
    const noId = await call({ user: desk, body: body(rNo, { guests: [completeAdult('Ram Thapa', { idNumber: '' })] }) });
    assert.equal(noId.status, 409, noId.body.message);
    assert.equal((await Room.findById(rNo._id).lean()).status, 'available');
    assert.equal(await Booking.countDocuments({ room: rNo._id }), 0);
    // A receptionist can't override; a manager can, with a reason.
    const tooFew = await call({ user: desk, body: body(rNo, { guests: [completeAdult('Ram Thapa', { idNumber: '' })], registrationOverride: { reason: 'Guest will bring ID in the morning' } }) });
    assert.equal(tooFew.status, 403, tooFew.body.message);
    const manager = { ...desk, _id: new mongoose.Types.ObjectId(), companyRole: 'manager' };
    const overridden = await call({ user: manager, body: body(rNo, { guests: [completeAdult('Ram Thapa', { idNumber: '' })], registrationOverride: { reason: 'Guest will bring ID in the morning' } }) });
    assert.equal(overridden.status, 201, overridden.body.message);
    assert.equal(b1.priceBreakdown.subtotalPaisa, 100000, 'same-day stay is billed as one night');
    assert.ok(b1.checkOut > b1.checkIn);
    assert.match(b1.specialRequests, /Payment: esewa/);

    for (const [n, method] of [[102, 'khalti'], [103, 'bank-transfer'], [104, 'cash']]) {
      const ok = await call({ user: desk, body: body(await room(n), { paymentMethod: method, idType: 'passport', idNumber: 'PA12345' }) });
      assert.equal(ok.status, 201, `${method}: ${ok.body.message}`);
    }
    assert.equal((await call({ user: desk, body: body(await room(105), { paymentMethod: 'bitcoin' }) })).status, 400);
    assert.equal((await call({ user: desk, body: body(await room(106), { idNumber: 'A1' }) })).status, 400, 'a given ID must look like one');
    const yesterday = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    assert.equal((await call({ user: desk, body: body(await room(107), { checkOutDate: yesterday }) })).status, 400);

    // A room someone else arrives in today isn't free for a same-day walk-in.
    const r8 = await room(108);
    await Booking.create({ hotel: hotel._id, company, room: r8._id, guest: new mongoose.Types.ObjectId(), checkIn: new Date(Date.now() - 3600000),
      checkOut: new Date(Date.now() + 2 * 86400000), guests: { adults: 1, children: 0 }, totalAmount: 2000, status: 'Confirmed' });
    assert.equal((await call({ user: desk, body: body(r8) })).status, 409);
  });
});
