import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A guest can cancel a stay that hasn't started; once checked in, the front
// desk checks them out early instead (no cancel, no refund maths).
test('cancel is refused once the guest is checked in', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { cancelBooking } = await import('../controllers/bookingController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(cancelBooking({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-cx', email: 'owner@cx.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Cancel Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@cx.test' }, images: ['https://cx.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'R1', roomNumber: '101', type: 'double', price: 1000 });
    const guest = await User.create({ fullname: 'Guest', username: 'guest-cx', email: 'g@cx.test', password: 'isolated-tests-only' });
    const day = 86400000;
    const book = (status, offset) => Booking.create({ user: guest._id, hotel: hotel._id, company, room: room._id, guest: new mongoose.Types.ObjectId(),
      checkIn: new Date(Date.now() + offset * day), checkOut: new Date(Date.now() + (offset + 2) * day), guests: { adults: 1, children: 0 }, totalAmount: 2260, status });

    const inHouse = await book('Checked-In', -1);
    const refused = await call({ user: guest, params: { id: String(inHouse._id) } });
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /check you out early/);
    assert.equal((await Booking.findById(inHouse._id).lean()).status, 'Checked-In', 'unchanged');

    const upcoming = await book('Confirmed', 5);
    const ok = await call({ user: guest, params: { id: String(upcoming._id) }, body: { reason: 'Plans changed' } });
    assert.equal(ok.status, 200);
    assert.equal((await Booking.findById(upcoming._id).lean()).status, 'Cancelled');
  });
});
