import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('dashboard and guest pages preserve lifetime totals without loading hotel history', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async () => {
    const { getDashboardSummary, getGuestsList } = await import('../controllers/receptionController.js');
    const { dayRange } = await import('../controllers/receptionScope.js');
    const { Booking, Guest, Invoice, DiningSession, PaymentTransaction, Room } = mongoose.models;
    await Promise.all([Booking, Guest, Invoice, DiningSession, PaymentTransaction, Room].map(model => model.init()));
    const id = () => new mongoose.Types.ObjectId();
    const hotel = id(), other = id(), company = id(), guest = id(), booking = id();
    const user = { company, assignedProperties: [hotel] };
    async function call(handler, query = {}) {
      const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
      await handler({ user, query }, res);
      assert.equal(res.code, 200, res.body.message);
      return res.body;
    }
    const day = offset => dayRange('Asia/Kathmandu', offset).start;
    const today = day(0), yesterday = day(-1), past = day(-400);
    const base = { hotel, company, status: 'Checked-Out', checkIn: past, checkOut: past,
      paymentStatus: 'paid', totalAmount: 100, createdAt: past, updatedAt: past };
    const tx = { hotel, company, type: 'capture', status: 'captured', amount: 1, createdAt: past };
    const size = 1000;
    const history = Array.from({ length: size }, () => id());
    await Guest.collection.insertMany([
      ...history.map((_id, i) => ({ _id, hotel, company, guestId: 'old-' + i, fullName: 'Older',
        totalStays: 1, totalSpent: 100, createdAt: past })),
      { _id: guest, hotel, company, guestId: 'current', fullName: 'Current', vipStatus: true, createdAt: today },
      { hotel: other, company, guestId: 'sibling', fullName: 'Sibling', createdAt: today },
    ]);
    await Booking.collection.insertMany([
      ...history.map(historicalGuest => ({ ...base, guest: historicalGuest })),
      { ...base, guest, _id: booking },
      { ...base, guest, status: 'Checked-In', updatedAt: today, checkOut: today },
      { ...base, guest, status: 'Confirmed', checkIn: today, checkOut: day(2), paymentStatus: 'unpaid' },
      { ...base, guest, updatedAt: yesterday, paymentStatus: 'partial', paidAmount: 16 },
      { ...base, guest, status: 'Pending', paymentStatus: 'unpaid', paymentHoldExpiresAt: past },
      { ...base, guest, status: 'Cancelled', paymentStatus: 'unpaid' },
      { ...base, guest, hotel: other, updatedAt: today, totalAmount: 99999 },
    ]);
    await Invoice.collection.insertMany([
      { booking, hotel, paid: 80 }, { booking, hotel: other, paid: 99999 },
    ]);
    await DiningSession.collection.insertMany([
      { booking, hotel, status: 'closed', payments: [{ amount: 10 }], refunds: [{ amount: 3 }] },
      { booking, hotel: other, status: 'closed', payments: [{ amount: 99999 }] },
    ]);
    await PaymentTransaction.collection.insertMany([
      ...history.map(() => ({ ...tx })),
      { ...tx, amount: 25, type: 'refund', status: 'refunded', payoutRecordedAt: today },
      { ...tx, amount: 5, type: 'refund', status: 'refunded', createdAt: yesterday },
      { ...tx, amount: 20, type: 'refund', status: 'refunded' },
      { ...tx, amount: 100, createdAt: today, status: 'settled' },
      { ...tx, amount: 50, createdAt: yesterday },
      { ...tx, amount: 4000, createdAt: today, status: 'pending' },
      { ...tx, amount: 5000, createdAt: today, hotel: other },
    ]);
    await Room.collection.insertOne({ hotel, status: 'occupied' });

    // Measure documents examined by the actual queries, independent of host speed.
    const db = mongoose.connection.db;
    await db.command({ profile: 2 });
    let summary, page;
    try {
      summary = (await call(getDashboardSummary)).data;
      page = await call(getGuestsList, { limit: '1' });
    } finally {
      await db.command({ profile: 0 });
    }
    await t.test('scoped seven-day trends, historical revenue and unpaid stays', () => {
      assert.deepEqual(summary.revenue.sparkline, [0, 0, 0, 0, 0, 45, 75]);
      assert.equal(summary.totalRevenue.amount, size + 100);
      assert.equal(summary.revenue.amount, 75);
      assert.equal(summary.checkIns.value, 1);
      assert.equal(summary.checkIns.total, 2);
      assert.equal(summary.checkOuts.total, 1);
      assert.equal(summary.checkOuts.sparkline[5], 1);
      assert.equal(summary.pendingPayments.value, 2);
      assert.equal(summary.occupancy.value, 100);
    });
    await t.test('page totals include older stays and exclude foreign bookings, invoices and dining bills', () => {
      assert.equal(page.data.length, 1);
      assert.equal(page.stats.total, size + 1);
      assert.equal(page.stats.vip, 1);
      assert.equal(page.data[0].fullName, 'Current');
      assert.equal(page.data[0].totalStays, 3);
      assert.equal(page.data[0].totalSpent, 203);
    });
    await t.test('no query reads every historical booking or payment document', async () => {
      const profiles = await db.collection('system.profile').find({
        ns: { $in: [Booking, PaymentTransaction, Guest].map(model => db.databaseName + '.' + model.collection.name) },
        op: { $in: ['command', 'query', 'getmore'] },
      }).toArray();
      for (const model of [Booking, PaymentTransaction, Guest]) {
        assert.ok(profiles.some(row => row.ns.endsWith('.' + model.collection.name)));
      }
      const examined = profiles.reduce((total, row) => total + (row.docsExamined || 0), 0);
      t.diagnostic('Documents examined across bookings, payments and guests: ' + examined);
      assert.ok(examined < 100, 'Expected indexed, bounded reads across all three collections');
    });
  });
});
