import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A3 / STA-7 and A11, through the mounted reception routes: a refund request
// keeps the payment, appears in the manager queue linked to it, approval and
// rejection go to the right handler, nothing can refund more than was paid,
// and the queue pages are bounded, stable and per hotel.
test('reception refund workflow, end to end', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    process.env.JWT_ACCESS_SECRET ||= 'refund-test-secret-never-for-production';
    process.env.JWT_REFRESH_SECRET ||= 'refund-test-refresh-secret-never-for-production';
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { Company } = await import('../models/company.schema.js');
    await import('../models/guest.schema.js');
    const { resetIdempotencyCache } = await import('../middleware/idempotency.js');
    const recon = await import('../scripts/reconcilePendingRefunds.js');
    const receptionRoutes = (await import('../routes/receptionRoutes.js')).default;
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = (await Company.collection.insertOne({ name: 'Refund Co', legalName: 'Refund Co Pvt Ltd', type: 'hotel', isActive: true })).insertedId;
    const owner = await User.create({ fullname: 'Owner', username: 'owner-rf', email: 'owner@rf.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const mkHotel = (name) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name[0]}@rf.test` }, images: ['https://rf.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotelA = await mkHotel('Alpha');
    const hotelB = await mkHotel('Beta');
    const mkUser = (name, role, hotels) => User.create({ fullname: name, username: `${name.toLowerCase()}-rf`, email: `${name.toLowerCase()}@rf.test`,
      password: 'isolated-tests-only', companyRole: role, company, assignedProperties: hotels, isActive: true });
    const rita = await mkUser('Rita', 'receptionist', [hotelA._id]);
    const mona = await mkUser('Mona', 'manager', [hotelA._id]);
    const bina = await mkUser('Bina', 'manager', [hotelB._id]);
    const room = await Room.create({ hotel: hotelA._id, company, roomName: 'D', roomNumber: '101', type: 'double', price: 2000, status: 'occupied' });
    const mkBooking = (hotel = hotelA, extra = {}) => Booking.create({ hotel: hotel._id, company, room: room._id, checkIn: new Date(Date.now() - 3600000), checkOut: new Date(Date.now() + 86400000),
      guests: { adults: 1, children: 0 }, totalAmount: 2000, paidAmount: 0, paymentStatus: 'unpaid', status: 'Checked-In',
      guestInfo: { name: 'Sita Guest', email: 'sita@rf.test', phone: '9800000001' }, ...extra });

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/v1/reception', receptionRoutes);
    app.use((await import('../middleware/errorHandler.js')).errorHandler); // as server.js does
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1/reception`;
    const token = (u) => jwt.sign({ id: String(u._id), type: 'access' }, process.env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
    const call = (method, user, path, { body, hotel = hotelA, key, query = '' } = {}) => fetch(`${base}${path}?hotelId=${hotel._id}${query}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(user)}`, Cookie: 'csrf-token=t0k', 'X-CSRF-Token': 't0k', ...(key ? { 'Idempotency-Key': key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const pay = async (booking, amount) => {
      const r = await call('POST', rita, `/bookings/${booking._id}/payments`, { body: { amount, method: 'cash' } });
      assert.equal(r.status, 200, r.body.message);
      return PaymentTransaction.findOne({ transactionId: r.body.data.transactionId });
    };
    const request = (capture, body = {}, opts = {}) => call('POST', rita, `/payments/${capture._id}/refund`, { body, ...opts });
    const decide = (user, refundId, action, opts = {}) => call('POST', user, '/payments/refunds/approve', { body: { refundId: String(refundId), action, rejectionReason: 'Not eligible' }, ...opts });
    const queue = (user, opts = {}) => call('GET', user, '/payments/refunds/pending', opts);
    const payout = (id, body = {}, user = mona, hotel = hotelA) => call('POST', user, `/payments/refunds/${id}/payout`, {
      body: { outcome: 'sent', method: 'cash', ...body }, hotel,
    });

    try {
      const booking = await mkBooking();
      const capture = await pay(booking, 2000);

      // Request: the payment stays; a linked pending refund appears in the manager queue.
      const req1 = await request(capture, { amount: 500, reason: 'Late check-in' });
      assert.equal(req1.status, 200, req1.body.message);
      const refund1 = req1.body.data;
      assert.equal(refund1.type, 'refund');
      assert.equal(refund1.status, 'refund-requested');
      assert.equal(String(refund1.refundOf), String(capture._id));
      const capAfter = await PaymentTransaction.findById(capture._id).lean();
      assert.equal(capAfter.status, 'captured', 'the original capture is kept');
      assert.equal(capAfter.refundReserved, 500);
      const q1 = await queue(mona);
      assert.equal(q1.status, 200, q1.body.message);
      const listed = q1.body.data.find((r) => r._id === refund1._id);
      assert.ok(listed, 'manager queue shows the request');
      assert.equal(listed.refundOf.transactionId, capture.transactionId, 'linked to its payment');

      // Retry of the same request (lost response, restart): one request only.
      const k1 = await request(capture, { amount: 100 }, { key: 'rf-key-1' });
      resetIdempotencyCache();
      const k1again = await request(capture, { amount: 100 }, { key: 'rf-key-1' });
      assert.equal(k1again.body.replayed, true);
      assert.equal(k1again.body.data._id, k1.body.data._id);
      const edited = await request(capture, { amount: 105 }, { key: 'rf-key-1' });
      assert.equal(edited.status, 409);
      assert.equal((await request(capture, { amount: 100, reason: 'Edited reason' }, { key: 'rf-key-1' })).status, 409);
      assert.equal((await request(capture, { amount: 100 }, { key: 'x'.repeat(129) })).status, 400);

      // Only managers decide; receptionists can't.
      assert.equal((await decide(rita, refund1._id, 'approve')).status, 403);
      // Never more than is left: 2000 paid, 600 reserved → 1400 left.
      assert.equal((await request(capture, { amount: 1500 })).status, 400);
      // Two requests at once that together exceed what's left: only one is accepted.
      const racing = await Promise.all([request(capture, { amount: 1000 }), request(capture, { amount: 1000 })]);
      // One wins; the other is refused by the pre-check (400) or the reservation (409), depending on timing.
      assert.equal(racing.filter((r) => r.status === 200).length, 1, JSON.stringify(racing.map((r) => r.body.message)));
      assert.ok(racing.some((r) => r.status === 400 || r.status === 409));
      assert.equal((await PaymentTransaction.findById(capture._id).lean()).refundReserved, 1600);

      // Approval authorizes a later payout. It never records money leaving the hotel.
      const balances = async () => [
        await Booking.findById(booking._id).lean(), await Invoice.findOne({ booking: booking._id }).lean(),
      ];
      await PaymentTransaction.collection.updateOne({ _id: new mongoose.Types.ObjectId(refund1._id) },
        { $set: { createdAt: new Date(Date.now() - 40 * 86400000) } });
      const before = await balances();
      assert.equal((await payout(refund1._id)).status, 409);
      const ok = await decide(mona, refund1._id, 'approve');
      assert.equal(ok.status, 200, ok.body.message);
      assert.equal(ok.body.data.status, 'refund-approved');
      assert.equal(ok.body.data.approvedBy, String(mona._id));
      assert.equal((await payout(refund1._id, {}, rita)).status, 403);
      assert.equal((await payout(refund1._id, {}, bina, hotelB)).status, 404);
      assert.equal((await payout(refund1._id, { method: 'bank-transfer' })).status, 400);
      assert.equal((await payout(refund1._id, { method: 'invalid' })).status, 400);
      assert.equal((await payout(refund1._id, { outcome: 'invalid' })).status, 400);
      const state = async () => (await queue(mona)).body.data.find(row => row._id === refund1._id)?.status;
      assert.equal(await state(), 'refund-approved');
      for (const outcome of ['failed', 'uncertain']) {
        const attempt = await payout(refund1._id, { outcome, method: 'bank-transfer' });
        assert.equal(attempt.status, 200, attempt.body.message);
        assert.equal(await state(), 'refund-' + outcome);
        assert.equal((await PaymentTransaction.findById(capture._id)).refundReserved, 1600);
      }
      assert.deepEqual(await balances(), before);
      const revenue = async () => (await call('GET', mona, '/dashboard/revenue-split')).body.data.total;
      assert.equal(await revenue(), 2000, 'approval and unconfirmed attempts do not reduce revenue');
      const sent = { method: 'bank-transfer', reference: ' TEST-RETURN-1 ' };
      const competing = await Promise.all([payout(refund1._id, sent), payout(refund1._id, sent)]);
      assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
      const returned = competing.find(r => r.status === 200).body.data;
      assert.equal(returned.status, 'refunded');
      assert.equal(returned.payoutMethod, sent.method);
      assert.equal(returned.payoutReference, 'TEST-RETURN-1');
      assert.equal(returned.payoutRecordedBy, String(mona._id));
      assert.ok(returned.payoutRecordedAt);
      assert.equal(await state(), undefined);
      resetIdempotencyCache();
      assert.equal((await payout(refund1._id, sent)).status, 409);
      let b = await Booking.findById(booking._id).lean();
      assert.equal(b.paidAmount, 1500);
      assert.equal(b.paymentStatus, 'partial');
      let inv = await Invoice.findOne({ booking: booking._id }).lean();
      assert.equal(inv.paid, 1500);
      assert.equal(inv.balance, 500, 'an active stay owes what was handed back');
      assert.equal(await revenue(), 1500, 'the return is deducted once in the payout month');
      const dashboard = await call('GET', mona, '/dashboard/summary');
      assert.equal(dashboard.body.data.revenue.amount, 1500, 'today includes the return of an older request');
      assert.equal((await decide(mona, refund1._id, 'reject')).status, 409, 'decided once');

      // Approve and reject the same request at once: exactly one applies.
      const racer = racing.find((r) => r.status === 200).body.data;
      const both = await Promise.all([decide(mona, racer._id, 'approve'), decide(mona, racer._id, 'reject')]);
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
      if (both[0].status === 200) assert.equal((await payout(racer._id)).status, 200);

      // Reject releases the reservation.
      const pending100 = k1.body.data;
      assert.equal((await decide(mona, pending100._id, 'reject')).status, 200);
      const reservedNow = (await PaymentTransaction.findById(capture._id).lean()).refundReserved;
      const approvedTotal = (await PaymentTransaction.find({ refundOf: capture._id, status: 'refunded' }).lean()).reduce((s, r) => s + r.amount, 0);
      assert.equal(reservedNow, approvedTotal, 'reserved = approved after rejections');

      // Refund the rest (no amount = everything left), then nothing more is possible.
      const rest = await request(capture, {});
      assert.equal(rest.status, 200, rest.body.message);
      assert.equal(rest.body.data.amount, 2000 - reservedNow);
      assert.equal((await decide(mona, rest.body.data._id, 'approve')).status, 200);
      assert.equal((await payout(rest.body.data._id)).status, 200);
      b = await Booking.findById(booking._id).lean();
      assert.equal(b.paidAmount, 0);
      assert.equal(b.paymentStatus, 'refunded');
      assert.equal((await request(capture, { amount: 1 })).status, 409, 'fully refunded');
      const refundedSum = (await PaymentTransaction.find({ refundOf: capture._id, status: 'refunded' }).lean()).reduce((s, r) => s + r.amount, 0);
      assert.equal(refundedSum, 2000, 'never more than was paid');

      // Ten requests at the same moment against one payment: the reservation alone keeps the total within what was paid.
      const { requestPaymentRefund } = await import('../services/paymentRefunds.js');
      const burstCap = await PaymentTransaction.create({ hotel: hotelA._id, company, type: 'capture', amount: 1000, status: 'captured' });
      const burst = await Promise.allSettled([...Array(10)].map(() => requestPaymentRefund({ captureId: burstCap._id, amount: 300, staff: rita, scope: () => true })));
      assert.equal(burst.filter((r) => r.status === 'fulfilled').length, 3, 'only what fits is accepted');
      assert.equal((await PaymentTransaction.findById(burstCap._id).lean()).refundReserved, 900);
      assert.equal(await PaymentTransaction.countDocuments({ refundOf: burstCap._id }), 3);

      // Hotel isolation: another hotel's manager neither sees nor decides it.
      const other = await mkBooking();
      const otherCap = await pay(other, 800);
      const otherReq = await request(otherCap, { amount: 200 });
      assert.ok(!(await queue(bina, { hotel: hotelB })).body.data.some((r) => r._id === otherReq.body.data._id));
      assert.equal((await decide(bina, otherReq.body.data._id, 'approve', { hotel: hotelB })).status, 404);

      // A11: pages are bounded and stable, with no repeats or gaps, newest first.
      const sameMoment = new Date();
      for (let i = 0; i < 27; i += 1) {
        const c = await PaymentTransaction.create({ hotel: hotelA._id, company, type: 'capture', amount: 100, status: 'captured' });
        await PaymentTransaction.collection.insertOne({ hotel: hotelA._id, company, type: 'refund', status: 'refund-requested', amount: 10, refundOf: c._id,
          createdAt: i < 9 ? sameMoment : new Date(Date.now() - i * 1000), updatedAt: new Date() });
      }
      for (let i = 0; i < 5; i += 1) {
        await PaymentTransaction.collection.insertOne({ hotel: hotelB._id, company, type: 'refund', status: 'refund-requested', amount: 10, createdAt: new Date(), updatedAt: new Date() });
      }
      const expected = await PaymentTransaction.countDocuments({ hotel: hotelA._id, type: 'refund', status: 'refund-requested' });
      const seen = [];
      let cursor = null;
      let pages = 0;
      do {
        const page = await queue(mona, { query: `&limit=10${cursor ? `&cursor=${cursor}` : ''}` });
        assert.equal(page.status, 200, page.body.message);
        assert.ok(page.body.data.length <= 10, 'bounded');
        seen.push(...page.body.data);
        cursor = page.body.nextCursor;
        pages += 1;
      } while (cursor && pages < 20);
      assert.equal(seen.length, expected, 'every request once');
      assert.equal(new Set(seen.map((r) => r._id)).size, expected, 'no repeats');
      assert.ok(seen.every((r) => String(r.hotel) === String(hotelA._id)), 'only this hotel');
      for (let i = 1; i < seen.length; i += 1) {
        const [p, c] = [seen[i - 1], seen[i]];
        assert.ok(new Date(p.createdAt) > new Date(c.createdAt) || (p.createdAt === c.createdAt && p._id > c._id), 'newest first, ties by id');
      }
      assert.equal((await queue(mona, { query: '&limit=500' })).body.limit, 100, 'page size capped');
      assert.equal((await queue(mona, { query: '&cursor=not-a-cursor' })).status, 400);

      // A dispute before either step holds the refund for review without touching paid balances.
      const another = await request(otherCap, { amount: 100 });
      assert.equal((await decide(mona, another.body.data._id, 'approve')).status, 200);
      // A stale invoice must leave the entire payout unposted.
      await Invoice.updateOne({ booking: other._id }, { paid: 0 });
      assert.equal((await payout(another.body.data._id)).status, 409);
      assert.equal((await PaymentTransaction.findById(another.body.data._id)).status, 'refund-approved');
      assert.equal((await Booking.findById(other._id)).paidAmount, 800);
      await Invoice.updateOne({ booking: other._id }, { paid: 800 });
      await PaymentTransaction.updateOne({ _id: otherCap._id }, { status: 'disputed' });
      const afterDispute = await decide(mona, otherReq.body.data._id, 'approve');
      assert.equal(afterDispute.body.data.status, 'refund-review');
      const disputedReturn = await payout(another.body.data._id);
      assert.equal(disputedReturn.body.data.status, 'refund-review');
      assert.equal((await payout(another.body.data._id)).status, 409);
      assert.equal((await Booking.findById(other._id)).paidAmount, 800);
      assert.equal((await Invoice.findOne({ booking: other._id })).paid, 800);
      assert.equal((await PaymentTransaction.findById(otherCap._id)).refundReserved, 300);

      // The older desk confirmation path wrote the paid total to the invoice only.
      const older = await mkBooking();
      const oldCapture = await pay(older, 2000);
      await Booking.updateOne({ _id: older._id }, { paidAmount: 0 });
      await PaymentTransaction.updateOne({ _id: oldCapture._id }, { $unset: { invoice: 1 } });
      const oldRequest = await request(oldCapture, { amount: 500 });
      assert.equal((await decide(mona, oldRequest.body.data._id, 'approve')).status, 200);
      assert.equal((await Booking.findById(older._id)).paidAmount, 0);
      assert.equal((await payout(oldRequest.body.data._id)).status, 200);
      assert.equal((await Booking.findById(older._id)).paidAmount, 1500);
      assert.equal((await Invoice.findOne({ booking: older._id })).paid, 1500);

      // Reconciliation of requests made the old way.
      const legacyBooking = await mkBooking();
      const legacyCap = await PaymentTransaction.create({ hotel: hotelA._id, company, booking: legacyBooking._id, type: 'capture', amount: 900, status: 'refund-requested', refundReason: 'Old style request' });
      const linkTarget = await PaymentTransaction.create({ hotel: hotelA._id, company, booking: legacyBooking._id, type: 'capture', amount: 300, status: 'captured' });
      const unlinked = await PaymentTransaction.create({ hotel: hotelA._id, company, booking: legacyBooking._id, type: 'refund', amount: 200, status: 'refund-requested', reference: `REFUND-${linkTarget.transactionId}` });
      const orphan = await PaymentTransaction.create({ hotel: hotelA._id, company, type: 'refund', amount: 50, status: 'refund-requested', reference: 'REFUND-TXN-does-not-exist' });
      const plan = await recon.planRefundReconciliation();
      assert.equal(plan.fixes.length, 2);
      assert.ok(plan.review.some((r) => String(r.id) === String(orphan._id)), 'unmatched ones are left for a person');
      assert.equal(await recon.applyRefundReconciliation(plan), 2);
      assert.equal((await PaymentTransaction.findById(legacyCap._id).lean()).status, 'captured', 'payment restored');
      assert.equal((await PaymentTransaction.findById(legacyCap._id).lean()).refundReserved, 900);
      const moved = await PaymentTransaction.findOne({ refundOf: legacyCap._id, status: 'refund-requested' }).lean();
      assert.equal(moved.refundReason, 'Old style request');
      assert.equal(String((await PaymentTransaction.findById(unlinked._id).lean()).refundOf), String(linkTarget._id));
      assert.equal((await PaymentTransaction.findById(linkTarget._id).lean()).refundReserved, 200);
      assert.equal((await recon.planRefundReconciliation()).fixes.length, 0, 'running again changes nothing');
      assert.equal((await decide(mona, moved._id, 'approve')).status, 200, 'a reconciled request can be approved');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
