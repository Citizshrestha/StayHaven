import test from 'node:test';
import assert from 'node:assert/strict';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('desk and cancellation refunds share the same captured funds', { timeout: 180000 }, async t => {
  await withEphemeralWalletDatabase(async db => {
    const { walletFixtures } = await import('./helpers/walletFixtures.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Refund } = await import('../models/refund.model.js');
    const { PaymentTransaction: Txn } = await import('../models/paymentTransaction.schema.js');
    const { requestPaymentRefund, decidePaymentRefund, recordRefundPayout } = await import('../services/paymentRefunds.js');
    const { cancelBooking } = await import('../controllers/bookingController.js');
    const { markRefundReturned } = await import('../controllers/hotelRefundController.js');
    const { getUserBookings } = await import('../controllers/guestDashboardController.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { estimateWebsiteCommission } = await import('../services/hotelBillingService.js');
    const { planRefundReconciliation } = await import('../scripts/reconcilePendingRefunds.js');
    await Promise.all([Txn.init(), Refund.init(), Booking.init(), Invoice.init()]);

    const setup = async (hours = 36) => {
      await db.reset();
      const f = await walletFixtures();
      const stay = await f.booking({ bookingSource: 'web', paymentCollector: 'hotel', checkIn: new Date(Date.now() + hours * 3600000),
        status: 'Confirmed', paymentStatus: 'paid', paidAmount: 2260 });
      const invoice = await f.invoice(stay, { paid: 2260, balance: 0, status: 'paid' });
      const ids = { hotel: stay.hotel, company: stay.company, booking: stay._id, invoice: invoice._id };
      const pay = amount => Txn.create({ ...ids, type: 'capture', amount, method: 'cash', status: 'captured' });
      const staff = { _id: f.stranger._id, companyRole: 'manager', company: f.company, assignedProperties: [stay.hotel] };
      const ctx = { scope: id => String(id) === String(stay.hotel), staff };
      const ask = (capture, amount, operationKey) => requestPaymentRefund({ ...ctx, captureId: capture._id, amount, operationKey });
      const decide = (refund, action) => decidePaymentRefund({ ...ctx, refundId: refund._id, action });
      const payout = refund => recordRefundPayout({ ...ctx, refundId: refund._id, method: 'cash', outcome: 'sent', reference: 'desk-100' });
      const cancel = () => new Promise((resolve, reject) => cancelBooking({ user: f.user, params: { id: stay.id }, body: {} },
        { status() { return this; }, json: resolve }, reject));
      const due = () => Refund.findOne({ booking: stay._id });
      const send = async refund => {
        const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
        await markRefundReturned({ params: { id: refund.id }, user: staff, body: { method: 'cash', reference: 'cancel-1130' } }, res);
        return res.code;
      };
      const paid = async () => [(await Booking.findById(stay._id)).paidAmount, (await Invoice.findById(invoice._id)).paid];
      const reserved = async cap => (await Txn.findById(cap._id)).refundReserved;
      return { f, stay, ids, pay, ask, cancel, decide, payout, due, send, paid, reserved };
    };

    await t.test('a partial cancellation spans two captures and is deducted from commission once', async st => {
      const { f, stay, pay, ask, cancel, due, send, paid, reserved, decide, payout } = await setup();
      const first = await pay(600);
      const last = await pay(1660);
      const { refund } = await ask(first, 100, 'desk-a');
      assert.equal((await cancel()).refund.amount, 1130);
      const pending = await due();
      assert.deepEqual(pending.allocations.map(a => a.amount), [500, 630]);
      assert.equal(await reserved(first), 600);
      assert.equal(await reserved(last), 630);
      await assert.rejects(ask(first, 1), /fully refunded/);
      const estimate = async () => (await estimateWebsiteCommission(f.hotel._id)).unbilled;
      const before = await estimate();
      assert.equal(before.roomAmount, 1000);
      const notice = st.mock.method(Notification, 'create', async () => { throw new Error('Test delivery failure'); }, { times: 1 });
      assert.deepEqual((await Promise.all([send(pending), send(pending)])).sort(), [200, 409]);
      assert.equal(notice.mock.callCount(), 1);
      assert.deepEqual(await paid(), [1130, 1130]);
      assert.deepEqual(await estimate(), before);
      const rows = await Txn.find({ cancellationRefund: pending._id }).sort({ amount: 1 });
      assert.deepEqual(rows.map(r => [String(r.refundOf), r.amount]), [[first.id, 500], [last.id, 630]]);
      await decide(refund, 'approve');
      await payout(refund);
      assert.deepEqual(await paid(), [1030, 1030]);
      const bookings = await new Promise((resolve, reject) => getUserBookings({ user: f.user, query: {} },
        { status() { return this; }, json: resolve }, reject));
      const shown = bookings.data.find(b => b._id.equals(stay._id));
      assert.equal(shown.refund.status, 'processed');
      assert.equal(shown.refund.reference, 'cancel-1130');
      assert.equal(shown.refund.amount, 1130);
      assert.deepEqual(shown.paymentRefunds.map(r => [r.status, r.reference, r.amount]), [['processed', 'desk-100', 100]]);
      assert.equal((await ask(first, 100, 'desk-a')).replayed, true);
      const remaining = await ask(last, 1030);
      await decide(remaining.refund, 'reject');
      assert.equal(await reserved(last), 630);
    });

    await t.test('simultaneous legitimate requests fit, conflicting payout waits for rejection', async () => {
      const { pay, ask, cancel, due, send, paid, reserved, decide } = await setup(90);
      const c = await pay(2260);
      const requests = await Promise.all([ask(c, 100, 'request-a'), ask(c, 200, 'request-b')]);
      assert.equal(await reserved(c), 300);
      await cancel();
      const pending = await due();
      assert.equal(pending.amount, 2260);
      assert.equal(await send(pending), 409);
      assert.deepEqual(await paid(), [2260, 2260]);
      for (const request of requests) await decide(request.refund, 'reject');
      assert.equal(await reserved(c), 0);
      assert.equal(await send(pending), 200);
      assert.equal(await reserved(c), 2260);
      assert.deepEqual(await paid(), [0, 0]);
      await assert.rejects(ask(c, 1), /fully refunded/);
    });

    await t.test('a cancellation and a retried desk request can reserve complementary shares concurrently', async () => {
      const { pay, ask, cancel, due, send, paid, reserved, decide, payout } = await setup();
      const c = await pay(2260);
      const [, a, b] = await Promise.all([cancel(), ask(c, 1130, 'same'), ask(c, 1130, 'same')]);
      assert.equal(a.refund.id, b.refund.id);
      assert.equal([a, b].filter(r => r.replayed).length, 1);
      const pending = await due();
      assert.equal(pending.allocations[0].amount, 1130);
      assert.equal(await reserved(c), 2260);
      await decide(a.refund, 'approve');
      const [code] = await Promise.all([send(pending), payout(a.refund)]);
      assert.equal(code, 200);
      assert.deepEqual(await paid(), [0, 0]);
      assert.equal(await Txn.countDocuments({ refundOf: c._id, status: 'refunded' }), 2);
    });

    await t.test('a dispute rolls back every part of a split return', async () => {
      const { pay, cancel, due, send, paid } = await setup(90);
      await pay(1000);
      const c = await pay(1260);
      await cancel();
      await c.updateOne({ status: 'disputed' });
      const pending = await due();
      assert.equal(await send(pending), 409);
      assert.equal((await due()).status, 'requested');
      assert.equal(await Txn.countDocuments({ type: 'refund' }), 0);
      assert.deepEqual(await paid(), [2260, 2260]);
    });

    await t.test('legacy unlinked returns stay unchanged and appear in the dry run', async () => {
      const { pay, ask, ids, reserved } = await setup();
      const c = await pay(2260);
      const old = await Txn.create({ ...ids, type: 'refund', status: 'refunded', amount: 50, method: 'cash' });
      const snapshot = await Txn.findById(old._id).lean();
      const plan = await planRefundReconciliation();
      assert.ok(plan.review.some(r => String(r.id) === old.id));
      assert.equal(plan.fixes.length, 0);
      await assert.rejects(ask(c, 2260), /unallocated/);
      assert.deepEqual(await Txn.findById(old._id).lean(), snapshot);
      assert.equal(await reserved(c), 0);
    });
  });
});
