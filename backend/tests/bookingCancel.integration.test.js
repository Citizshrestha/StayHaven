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

// Refunds follow the money actually paid, the hotel cancelling refunds it all,
// and the front desk's bulk tool can't undo or skip those rules.
test('cancel refunds what was paid and bulk status is guarded', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Refund } = await import('../models/refund.model.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { cancelBooking } = await import('../controllers/bookingController.js');
    const { bulkUpdateStatus } = await import('../controllers/batchController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-rf', email: 'owner@rf.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Refund Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@rf.test' }, images: ['https://rf.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'R1', roomNumber: '101', type: 'double', price: 1000 });
    const guest = await User.create({ fullname: 'Guest', username: 'guest-rf', email: 'g@rf.test', password: 'isolated-tests-only' });
    const desk = (await User.create({ fullname: 'Desk', username: 'desk-rf', email: 'd@rf.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id] })).toObject();
    const day = 86400000;
    const book = (extra, offset = 5) => Booking.create({ user: guest._id, hotel: hotel._id, company, room: room._id,
      checkIn: new Date(Date.now() + offset * day), checkOut: new Date(Date.now() + (offset + 2) * day),
      guests: { adults: 1, children: 0 }, totalAmount: 2260, status: 'Confirmed', ...extra });

    // Front desk must say why.
    const paid = await book({ paymentStatus: 'paid', paidAmount: 2260 }, 0.5);
    const noReason = await call(cancelBooking, { user: desk, params: { id: String(paid._id) }, body: { byHotel: true } });
    assert.equal(noReason.status, 400);
    assert.equal((await Booking.findById(paid._id).lean()).status, 'Confirmed');

    // Hotel cancels a paid stay 12 hours out: still a full refund, recorded once.
    const byHotel = await call(cancelBooking, { user: desk, params: { id: String(paid._id) }, body: { byHotel: true, reason: 'Pipe burst in the room' } });
    assert.equal(byHotel.status, 200);
    assert.equal(byHotel.body.refund.amount, 2260);
    assert.equal(byHotel.body.refund.recorded, true);
    const refunds = await Refund.find({ booking: paid._id }).lean();
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].reason, 'hotel_cancel');
    assert.equal(refunds[0].status, 'requested');
    const cancelled = await Booking.findById(paid._id).lean();
    assert.equal(cancelled.cancellationReason, 'Pipe burst in the room');
    assert.equal(String(cancelled.cancelledBy), String(desk._id));
    assert.equal(await Notification.countDocuments({ user: guest._id, type: 'booking_cancelled' }), 1, 'guest is told');

    // Cancelling it again is refused and makes no second refund.
    const again = await call(cancelBooking, { user: desk, params: { id: String(paid._id) }, body: { reason: 'again' } });
    assert.equal(again.status, 400);
    assert.equal(await Refund.countDocuments({ booking: paid._id }), 1);

    // Guest cancels early with a deposit: refund is the deposit, not the total.
    const partial = await book({ paymentStatus: 'partial', paidAmount: 500 });
    const guestCancel = await call(cancelBooking, { user: guest, params: { id: String(partial._id) }, body: { reason: 'Plans changed' } });
    assert.equal(guestCancel.status, 200);
    assert.equal(guestCancel.body.refund.amount, 500);
    assert.equal((await Refund.findOne({ booking: partial._id }).lean()).reason, 'guest_request');

    // Nothing paid: nothing to refund.
    const unpaid = await book({ paymentStatus: 'unpaid' });
    const free = await call(cancelBooking, { user: guest, params: { id: String(unpaid._id) } });
    assert.equal(free.status, 200);
    assert.equal(free.body.refund.amount, 0);
    assert.equal(await Refund.countDocuments({ booking: unpaid._id }), 0);

    // Bulk tool guards.
    const bulk = (bookingIds, newStatus, reason = 'front desk') => call(bulkUpdateStatus, { user: desk, body: { bookingIds: bookingIds.map(String), newStatus, reason } });
    const pending = await book({ status: 'Pending', paymentStatus: 'unpaid' });
    const future = await book({ paymentStatus: 'unpaid' }, 3);
    const paidFuture = await book({ paymentStatus: 'paid', paidAmount: 2260 });
    const arrivedToday = await book({ paymentStatus: 'unpaid' }, -0.1);

    const r = await bulk([unpaid._id, pending._id, paidFuture._id], 'Cancelled');
    const reasonFor = (res, id) => res.body.results?.failed?.find((f) => String(f.bookingId) === String(id))?.reason
      || res.body.data?.failed?.find((f) => String(f.bookingId) === String(id))?.reason || '';
    assert.match(reasonFor(r, unpaid._id), /already|can't be restored/i, 'cancelled stays cancelled');
    assert.match(reasonFor(r, paidFuture._id), /refund/i, 'paid needs the refund flow');
    assert.equal((await Booking.findById(pending._id).lean()).status, 'Cancelled', 'unpaid pending can be bulk-cancelled');
    assert.equal((await Booking.findById(paidFuture._id).lean()).status, 'Confirmed');

    const restore = await bulk([pending._id], 'Confirmed');
    assert.match(reasonFor(restore, pending._id), /can't be restored/);
    assert.equal((await Booking.findById(pending._id).lean()).status, 'Cancelled');

    const same = await bulk([future._id], 'Confirmed');
    assert.match(reasonFor(same, future._id), /Already Confirmed/);

    const early = await bulk([future._id, arrivedToday._id], 'No-Show');
    assert.match(reasonFor(early, future._id), /hasn't come yet/);
    assert.equal((await Booking.findById(future._id).lean()).status, 'Confirmed');
    assert.equal((await Booking.findById(arrivedToday._id).lean()).status, 'No-Show', 'no-show allowed on the day');
  });
});
