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
test('cancel refunds what was paid and bulk status is guarded', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Refund } = await import('../models/refund.model.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { cancelBooking, requestRefund } = await import('../controllers/bookingController.js');
    const { getUserBookings } = await import('../controllers/guestDashboardController.js');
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

    const read = (b, user = guest) => call(requestRefund, { user, params: { id: b.id }, body: { amount: 99999, byHotel: true } });
    const cancel = b => call(cancelBooking, { user: guest, params: { id: b.id } });
    const capture = b => PaymentTransaction.create({ hotel: hotel._id, company, booking: b._id,
      type: 'capture', method: 'cash', status: 'captured', amount: b.paidAmount });
    const failWrite = st => st.mock.method(Refund, 'create', async () => { throw new Error('Refund write failed'); }, { times: 1 });

    await t.test('a failed obligation write rolls back the cancellation and capture reservation, then retry works', async st => {
      const stay = await book({ paymentStatus: 'paid', paidAmount: 2260 });
      const payment = await capture(stay);
      failWrite(st);
      assert.equal((await cancel(stay)).status, 500);
      const unchanged = await Booking.findById(stay._id);
      assert.equal(unchanged.status, 'Confirmed');
      assert.equal(unchanged.cancellationRefund, undefined);
      assert.equal((await PaymentTransaction.findById(payment._id)).refundReserved, 0);
      assert.equal(await Refund.countDocuments({ booking: stay._id }), 0);
      assert.equal((await read(stay)).status, 400);
      const retry = await cancel(stay);
      assert.equal(retry.status, 200, retry.body.message);
      assert.equal((await read(stay)).body.refund.id.toString(), retry.body.refund.id.toString());
      assert.equal((await PaymentTransaction.findById(payment._id)).refundReserved, 2260);
      assert.equal(await Refund.countDocuments({ booking: stay._id }), 1);
    });

    await t.test('the actual hotel decision survives a later request, even after processing', async () => {
      assert.equal(cancelled.cancellationRefund.byHotel, true);
      assert.equal(cancelled.cancellationRefund.amount, 2260);
      const result = await read(paid);
      assert.equal(result.body.refund.amount, 2260);
      assert.equal(result.body.refund.status, 'requested');
      assert.equal((await read(paid, desk)).status, 403);
      const history = async (user = guest) => (await call(getUserBookings, { user, query: { status: 'Cancelled' } })).body.data;
      const refundFor = async booking => (await history()).find(b => b._id.equals(booking._id)).refund;
      assert.equal((await refundFor(paid)).status, 'requested');
      assert.equal((await refundFor(unpaid)).status, 'none');
      assert.deepEqual(await history(desk), []);
      const processedAt = new Date();
      // A persisted payout must be visible even when no notification was sent.
      await Refund.updateOne({ _id: refunds[0]._id }, {
        status: 'processed', processedAt, refundMethod: 'bank-transfer', refundReference: 'return-123',
      });
      await Booking.updateOne({ _id: paid._id }, { paidAmount: 0, paymentStatus: 'refunded' });
      const again = await read(paid);
      assert.equal(again.body.refund.status, 'processed');
      assert.equal(again.body.refund.amount, 2260);
      assert.equal(again.body.refund.reference, 'return-123');
      const shown = await refundFor(paid);
      assert.equal(shown.status, 'processed');
      assert.equal(shown.amount, 2260);
      assert.equal(shown.reference, 'return-123');
      assert.equal(shown.method, 'bank-transfer');
      assert.equal(shown.processedAt.getTime(), processedAt.getTime());
      assert.equal(await Refund.countDocuments({ booking: paid._id }), 1);
    });

    await t.test('unpaid and late cancellations have no pending refund or note', async () => {
      const late = await book({ paymentStatus: 'paid', paidAmount: 2260, specialRequests: 'Keep this' }, 0.25);
      assert.equal((await cancel(late)).body.refund.amount, 0);
      for (const stay of [unpaid, late]) {
        const response = await read(stay);
        assert.equal(response.status, 200);
        assert.equal(response.body.refund.status, 'none');
        assert.equal(response.body.refund.recorded, false);
        assert.equal(await Refund.countDocuments({ booking: stay._id }), 0);
      }
      assert.equal((await Booking.findById(late._id)).specialRequests, 'Keep this');
    });

    await t.test('legacy recovery uses the cancellation time and serializes simultaneous retries after a failed write', async st => {
      const legacy = await book({ status: 'Cancelled', paymentStatus: 'partial', paidAmount: 600, specialRequests: 'Original',
        cancelledBy: guest._id, cancelledAt: new Date(Date.now() - day) }, 0.5);
      const payment = await capture(legacy);
      const before = await Booking.findById(legacy._id).lean();
      assert.equal((await read(legacy, desk)).status, 403);
      failWrite(st);
      assert.equal((await read(legacy)).status, 500);
      assert.deepEqual(await Booking.findById(legacy._id).lean(), before);
      assert.equal((await PaymentTransaction.findById(payment._id)).refundReserved, 0);
      const results = await Promise.all([read(legacy), read(legacy), read(legacy)]);
      for (const result of results) {
        assert.equal(result.status, 200, result.body.message);
        assert.equal(result.body.refund.amount, 300);
        assert.equal(result.body.refund.status, 'requested');
      }
      assert.equal(new Set(results.map(r => String(r.body.refund.id))).size, 1);
      assert.equal(await Refund.countDocuments({ booking: legacy._id }), 1);
      assert.equal((await Booking.findById(legacy._id)).specialRequests, 'Original');
      assert.equal((await PaymentTransaction.findById(payment._id)).refundReserved, 300);
    });

    await t.test('ambiguous legacy cancellations need review, and a saved amount takes precedence', async () => {
      const stay = await book({ status: 'Cancelled', paymentStatus: 'paid', paidAmount: 2260 }, 0.25);
      assert.equal((await read(stay)).status, 409);
      await stay.updateOne({ cancelledAt: new Date(), cancelledBy: desk._id });
      assert.equal((await read(stay)).status, 409);
      assert.equal(await Refund.countDocuments({ booking: stay._id }), 0);
      await stay.updateOne({ cancellationRefund: { amount: 565, percentage: 25, policy: 'Saved decision', byHotel: false } });
      const result = await read(stay);
      assert.equal(result.body.refund.amount, 565);
      assert.equal((await Refund.findOne({ booking: stay._id })).amount, 565);
    });

    await t.test('desk cancellation records money owed to a guest without a user account', async () => {
      const stay = await book({ user: null, guestInfo: { name: 'Desk guest' }, paymentStatus: 'partial', paidAmount: 500 });
      const result = await call(cancelBooking, { user: desk, params: { id: stay.id }, body: { reason: 'Room unavailable', byHotel: true } });
      assert.equal(result.status, 200, result.body.message);
      assert.equal(result.body.refund.recorded, true);
      assert.equal((await Refund.findOne({ booking: stay._id })).amount, 500);
    });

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
