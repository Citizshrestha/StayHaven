import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A2 / STA-6 and A9: desk payments go through the mounted reception routes.
// The ledger, invoice and booking commit together; a retry of the same
// payment (same Idempotency-Key) returns the original, even after a restart
// or from another server; transaction ids never collide.
test('reception payments are atomic, safe to retry, and get unique ids', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    process.env.JWT_ACCESS_SECRET ||= 'capture-test-secret-never-for-production';
    process.env.JWT_REFRESH_SECRET ||= 'capture-test-refresh-secret-never-for-production';
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    await import('../models/guest.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const { resetIdempotencyCache } = await import('../middleware/idempotency.js');
    const { recordDeskPayment } = await import('../services/stayBill.js');
    const receptionRoutes = (await import('../routes/receptionRoutes.js')).default;
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    // A minimal company record: the reception router needs the staff member's company to exist.
    const company = (await Company.collection.insertOne({ name: 'Pay Co', legalName: 'Pay Co Pvt Ltd', type: 'hotel', isActive: true })).insertedId;
    const owner = await User.create({ fullname: 'Owner', username: 'owner-pc', email: 'owner@pc.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Pay Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@pc.test' }, images: ['https://pc.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const desk = await User.create({ fullname: 'Rita Desk', username: 'rita-pc', email: 'rita@pc.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id], isActive: true });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'D', roomNumber: '101', type: 'double', price: 3000, status: 'occupied' });
    const mkBooking = (total = 3000) => Booking.create({ hotel: hotel._id, company, room: room._id, checkIn: new Date(Date.now() - 3600000), checkOut: new Date(Date.now() + 86400000),
      guests: { adults: 1, children: 0 }, totalAmount: total, paidAmount: 0, paymentStatus: 'unpaid', status: 'Checked-In',
      guestInfo: { name: 'Sita Guest', email: 'sita@pc.test', phone: '9800000001' } });

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/v1/reception', receptionRoutes);
    app.use((await import('../middleware/errorHandler.js')).errorHandler); // as server.js does
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1/reception`;
    const tok = jwt.sign({ id: String(desk._id), type: 'access' }, process.env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
    const post = (path, body, key) => fetch(`${base}${path}?hotelId=${hotel._id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, Cookie: 'csrf-token=t0k', 'X-CSRF-Token': 't0k', ...(key ? { 'Idempotency-Key': key } : {}) },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const ledger = (bookingId) => PaymentTransaction.find({ booking: bookingId, type: 'capture' }).lean();

    try {
      // ---- Desk payment (what Take payment uses) ----
      const b1 = await mkBooking();
      const first = await post(`/bookings/${b1._id}/payments`, { amount: 1000, method: 'cash' }, 'desk-key-1');
      assert.equal(first.status, 200, first.body.message);
      assert.equal(first.body.data.roomBalance, 2000);
      const txId = first.body.data.transactionId;
      assert.match(txId, /^TXN-[0-9a-f-]{36}$/, 'A9: random transaction id');

      // Lost response: the desk retries with the same key.
      const again = await post(`/bookings/${b1._id}/payments`, { amount: 1000, method: 'cash' }, 'desk-key-1');
      assert.equal(again.status, 200);
      assert.equal(again.body.data.transactionId, txId);
      // After a restart (in-memory cache gone): the database still recognises it.
      resetIdempotencyCache();
      const afterRestart = await post(`/bookings/${b1._id}/payments`, { amount: 1000, method: 'cash' }, 'desk-key-1');
      assert.equal(afterRestart.status, 200, afterRestart.body.message);
      assert.equal(afterRestart.body.data.replayed, true);
      assert.equal(afterRestart.body.data.transactionId, txId);
      assert.equal((await ledger(b1._id)).length, 1, 'one payment recorded');
      assert.equal((await Invoice.findOne({ booking: b1._id }).lean()).balance, 2000);
      assert.equal((await Booking.findById(b1._id).lean()).paidAmount, 1000);

      // The same key with different details is refused, not replayed.
      resetIdempotencyCache();
      const changed = await post(`/bookings/${b1._id}/payments`, { amount: 500, method: 'cash' }, 'desk-key-1');
      assert.equal(changed.status, 409);
      // A genuinely new payment (new key) of the same amount is recorded.
      const second = await post(`/bookings/${b1._id}/payments`, { amount: 1000, method: 'cash' }, 'desk-key-2');
      assert.equal(second.status, 200);
      assert.equal((await ledger(b1._id)).length, 2);

      // Two servers handling the same retry at once: only one payment.
      const b2 = await mkBooking();
      const scope = () => true;
      const both = await Promise.all([1, 2].map(() => recordDeskPayment({ bookingId: b2._id, scope, amount: 700, method: 'card', staff: desk, operationKey: `${desk._id}:desk-payment:race` })));
      assert.equal(both[0].transaction.transactionId, both[1].transaction.transactionId, 'both get the same payment');
      assert.equal((await ledger(b2._id)).length, 1);
      assert.equal(await Invoice.countDocuments({ booking: b2._id }), 1, 'one bill even when the first two payments race');
      assert.equal((await Invoice.findOne({ booking: b2._id }).lean()).balance, 2300);

      // The booking write fails: nothing is recorded (ledger and invoice roll back), and the retry then succeeds once.
      const b3 = await mkBooking();
      await post(`/bookings/${b3._id}/payments`, { amount: 1, method: 'cash' }, 'warm-invoice').then(() => {}); // creates the invoice
      const before = await Invoice.findOne({ booking: b3._id }).lean();
      const realUpdateOne = Booking.updateOne;
      Booking.updateOne = function failing(filter, ...rest) {
        if (String(filter?._id) === String(b3._id)) throw new Error('simulated booking write failure');
        return realUpdateOne.call(this, filter, ...rest);
      };
      let failed;
      try { failed = await post(`/bookings/${b3._id}/payments`, { amount: 900, method: 'cash' }, 'desk-key-3'); }
      finally { Booking.updateOne = realUpdateOne; }
      assert.equal(failed.status, 500);
      assert.equal((await Invoice.findOne({ booking: b3._id }).lean()).balance, before.balance, 'invoice rolled back');
      assert.equal(await PaymentTransaction.countDocuments({ operationKey: `${desk._id}:desk-payment:desk-key-3` }), 0, 'ledger rolled back');
      assert.equal((await Booking.findById(b3._id).lean()).paidAmount, 1, 'booking unchanged');
      resetIdempotencyCache();
      const retried = await post(`/bookings/${b3._id}/payments`, { amount: 900, method: 'cash' }, 'desk-key-3');
      assert.equal(retried.status, 200, retried.body.message);
      assert.equal(await PaymentTransaction.countDocuments({ operationKey: `${desk._id}:desk-payment:desk-key-3` }), 1);

      // ---- Manual capture endpoint (/payments/capture) ----
      const b4 = await mkBooking(2000);
      const cap = await post('/payments/capture', { bookingId: String(b4._id), amount: 500, method: 'cash' }, 'cap-key-1');
      assert.equal(cap.status, 200, cap.body.message);
      resetIdempotencyCache();
      const capAgain = await post('/payments/capture', { bookingId: String(b4._id), amount: 500, method: 'cash' }, 'cap-key-1');
      assert.equal(capAgain.status, 200);
      assert.equal(capAgain.body.replayed, true);
      assert.equal(capAgain.body.data.transactionId, cap.body.data.transactionId);
      assert.equal((await ledger(b4._id)).length, 1);
      assert.equal((await Booking.findById(b4._id).lean()).paymentStatus, 'partial');

      const realSave = Booking.prototype.save;
      Booking.prototype.save = function failing(...args) {
        if (String(this._id) === String(b4._id)) throw new Error('simulated booking write failure');
        return realSave.apply(this, args);
      };
      let capFailed;
      try { capFailed = await post('/payments/capture', { bookingId: String(b4._id), amount: 300, method: 'cash' }, 'cap-key-2'); }
      finally { Booking.prototype.save = realSave; }
      assert.equal(capFailed.status, 500);
      assert.equal((await ledger(b4._id)).length, 1, 'capture rolled back with the booking write');

      // ---- A9: concurrent inserts within and across companies ----
      const otherCompany = new mongoose.Types.ObjectId();
      const mk = (co) => PaymentTransaction.create({ hotel: hotel._id, company: co, type: 'capture', amount: 1, status: 'captured' });
      const many = await Promise.all([...Array(25)].map(() => mk(company)).concat([...Array(25)].map(() => mk(otherCompany))));
      assert.equal(new Set(many.map((t) => t.transactionId)).size, 50, 'all ids distinct');
      const kept = await PaymentTransaction.create({ hotel: hotel._id, company, type: 'capture', amount: 1, status: 'captured', transactionId: 'TXN-100001' });
      assert.equal(kept.transactionId, 'TXN-100001', 'existing ids are kept');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
