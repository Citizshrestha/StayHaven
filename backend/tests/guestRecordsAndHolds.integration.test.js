import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { walletFixtures } from './helpers/walletFixtures.js';

// 26 Nov 2026: unpaid checkouts no longer block deleting a room, every paid
// booking has a guest record at its hotel, and a guest's spend counts the
// stay, food bills and refunds the same way the Billing page does.
test('booking holds and guest records', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const { Booking } = await import('../models/booking.schema.js');
    const { Guest } = await import('../models/guest.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { DiningSession } = await import('../models/diningSession.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { WalletPaymentAttempt } = await import('../models/walletPaymentAttempt.schema.js');
    const { roomDeletionBlocker, releaseExpiredHolds } = await import('../services/bookingHolds.js');
    const { ensureBookingGuest, syncHotelGuests, userTotalSpent, refreshGuestTotals } = await import('../services/guestRecords.js');
    const init = () => Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    const minutes = (n) => new Date(Date.now() + n * 60000);
    const attempt = (fx, booking, overrides = {}) => WalletPaymentAttempt.create({
      user: fx.user._id, hotel: fx.hotel._id, company: fx.company, targetType: 'booking', targetId: booking._id,
      gateway: 'khalti', environment: 'sandbox', amountPaisa: 226000, idempotencyKey: `k-${booking._id}`,
      requestHash: 'h', merchantReference: `m-${booking._id}`, expiresAt: minutes(60), status: 'pending',
      providerReference: `pidx-${booking._id}`, ...overrides,
    });

    await t.test('abandoned unpaid checkouts never block deleting a room', async () => {
      await db.reset(); await init();
      const fx = await walletFixtures();
      // Guest picked Khalti and walked away: the hold is over and no money moved.
      const abandoned = await fx.booking({ guest: undefined, paymentMethod: 'khalti', paymentHoldExpiresAt: minutes(-5) });
      await attempt(fx, abandoned, { status: 'initiated', providerReference: undefined });
      assert.equal(await roomDeletionBlocker(fx.room), null);
      const after = await Booking.findById(abandoned._id).lean();
      assert.equal(after.status, 'Cancelled');
      assert.equal(after.cancellationReason, 'Payment not completed in time');
      assert.equal((await WalletPaymentAttempt.findOne({ targetId: abandoned._id })).status, 'expired');

      // History alone (cancelled, checked out, no-show) never blocks either.
      await fx.booking({ status: 'Checked-Out', paymentStatus: 'paid' });
      await fx.booking({ status: 'No-Show' });
      assert.equal(await roomDeletionBlocker(fx.room), null);
    });

    await t.test('a guest who cancels on the wallet page frees the room at once', async () => {
      await db.reset(); await init();
      const fx = await walletFixtures();
      const live = await fx.booking({ paymentMethod: 'khalti', paymentHoldExpiresAt: minutes(40) });
      const row = await attempt(fx, live);
      const blocked = await roomDeletionBlocker(fx.room);
      assert.equal(blocked.reason, 'payment_in_progress');
      assert.match(blocked.message, /A guest is paying for Room 101 right now\. .* about 40 minutes/);
      assert.ok(blocked.holdEndsAt);

      // The gateway reports "User canceled": the reconciler cancels the booking.
      const refreshWallet = async (id) => {
        assert.equal(id, String(row._id));
        await WalletPaymentAttempt.updateOne({ _id: id }, { $set: { status: 'cancelled' }, $unset: { activeTarget: 1 } });
        await Booking.updateOne({ _id: live._id }, { $set: { status: 'Cancelled' } });
      };
      assert.equal(await roomDeletionBlocker(fx.room, { refreshWallet }), null);
    });

    await t.test('real stays and money in flight still block, with a clear reason', async () => {
      await db.reset(); await init();
      const fx = await walletFixtures();
      const upcoming = await fx.booking({ status: 'Confirmed', paymentStatus: 'paid' });
      let blocked = await roomDeletionBlocker(fx.room);
      assert.equal(blocked.reason, 'reserved');
      assert.match(blocked.message, /Room 101 has 1 upcoming booking \(next .*\)\. Cancel or move it/);

      await Booking.updateOne({ _id: upcoming._id }, { $set: { status: 'Checked-In' } });
      blocked = await roomDeletionBlocker(fx.room);
      assert.equal(blocked.reason, 'in_house');

      await Booking.updateOne({ _id: upcoming._id }, { $set: { status: 'Checked-Out' } });
      // A bank transfer the hotel has not checked yet: the hold has run out, but
      // the money may already be in the hotel's account.
      const transfer = await fx.booking({ paymentMethod: 'bank-transfer', paymentHoldExpiresAt: minutes(-120) });
      await PaymentTransaction.create({ hotel: fx.hotel._id, company: fx.company, booking: transfer._id, type: 'capture', amount: 2260, method: 'bank-transfer', status: 'pending' });
      blocked = await roomDeletionBlocker(fx.room);
      assert.equal(blocked.reason, 'payment_verifying');
      assert.equal((await Booking.findById(transfer._id)).status, 'Pending', 'never cancelled while money is being checked');
    });

    await t.test('the background sweep waits out the grace period', async () => {
      await db.reset(); await init();
      const fx = await walletFixtures();
      const recent = await fx.booking({ paymentHoldExpiresAt: minutes(-5) });
      const old = await fx.booking({ paymentHoldExpiresAt: minutes(-30), checkIn: new Date(Date.now() + 60 * 86400000), checkOut: new Date(Date.now() + 61 * 86400000) });
      const paidPart = await fx.booking({ paymentHoldExpiresAt: minutes(-30), paidAmount: 500, paymentStatus: 'unpaid', checkIn: new Date(Date.now() + 70 * 86400000), checkOut: new Date(Date.now() + 71 * 86400000) });
      const frontDesk = await fx.booking({ checkIn: new Date(Date.now() + 80 * 86400000), checkOut: new Date(Date.now() + 81 * 86400000) });
      assert.equal(await releaseExpiredHolds(), 1);
      assert.equal((await Booking.findById(old._id)).status, 'Cancelled');
      assert.equal((await Booking.findById(recent._id)).status, 'Pending', 'late callbacks still have time');
      assert.equal((await Booking.findById(paidPart._id)).status, 'Pending', 'part-paid bookings are left for staff');
      assert.equal((await Booking.findById(frontDesk._id)).status, 'Pending', 'front-desk reservations have no payment window');
    });

    await t.test('paid bookings get one guest record per hotel and real totals', async () => {
      await db.reset(); await init();
      const fx = await walletFixtures();
      // Card and bank-transfer payments used to leave bookings without a guest.
      const first = await fx.booking({ guest: undefined, status: 'Checked-In', paymentStatus: 'paid', paidAmount: 1469 });
      await Invoice.collection.insertOne({ hotel: fx.hotel._id, company: fx.company, booking: first._id, invoiceId: 'INV-T1', charges: { total: 1469 }, paid: 1469, balance: 0, status: 'paid' });
      const second = await fx.booking({ guest: undefined, status: 'Confirmed', paymentStatus: 'paid', paidAmount: 2260, guestInfo: { name: 'Wallet Test Guest', email: 'WALLET@example.test' } });

      const g1 = await ensureBookingGuest(await Booking.findById(first._id));
      const g2 = await ensureBookingGuest(await Booking.findById(second._id));
      assert.equal(String(g1), String(fx.guest._id), 'matched the existing record by email');
      assert.equal(String(g2), String(fx.guest._id), 'repeat guest keeps one record');
      assert.equal(String((await Invoice.findOne({ booking: first._id })).guest), String(fx.guest._id), 'invoice linked too');
      assert.equal(await Guest.countDocuments({ hotel: fx.hotel._id }), 1);

      // Room-service bill: Rs 300 paid, Rs 17.50 refunded.
      const paymentId = new mongoose.Types.ObjectId();
      await DiningSession.create({ hotel: fx.hotel._id, company: fx.company, type: 'roomService', roomNumber: '101', booking: first._id, guestUser: fx.user._id, status: 'closed',
        payments: [{ _id: paymentId, method: 'khalti', amount: 300 }],
        refunds: [{ payment: paymentId, method: 'khalti', amount: 17.5, reason: 'Missing item' }] });
      // A void bill and a refunded invoice add nothing.
      await DiningSession.create({ hotel: fx.hotel._id, company: fx.company, type: 'roomService', roomNumber: '101', booking: second._id, status: 'void', payments: [{ method: 'cash', amount: 999 }] });

      await refreshGuestTotals([fx.guest._id]);
      let g = await Guest.findById(fx.guest._id).lean();
      assert.equal(g.totalStays, 1, 'the current stay counts');
      assert.equal(g.totalSpent, 1469 + 2260 + 282.5);
      assert.equal(await userTotalSpent(fx.user._id), 1469 + 2260 + 282.5, 'profile shows the same money');

      await Invoice.updateOne({ booking: first._id }, { $set: { status: 'refunded' } });
      await refreshGuestTotals([fx.guest._id]);
      g = await Guest.findById(fx.guest._id).lean();
      assert.equal(g.totalSpent, 2260 + 282.5);
    });

    await t.test('the guest list links unlinked bookings and keeps imported numbers', async () => {
      await db.reset(); await init();
      const fx = await walletFixtures();
      const imported = await Guest.create({ hotel: fx.hotel._id, company: fx.company, fullName: 'Imported Guest', email: 'old@example.test', totalStays: 4, totalSpent: 9000 });
      const walkIn = await fx.booking({ guest: undefined, user: undefined, status: 'Checked-Out', paymentStatus: 'paid', paidAmount: 2260, guestInfo: { name: 'Walk In', email: 'walkin@example.test' } });
      const abandoned = await fx.booking({ guest: undefined, status: 'Cancelled' });

      await syncHotelGuests({ hotel: fx.hotel._id });
      const linked = await Booking.findById(walkIn._id).lean();
      assert.ok(linked.guest, 'paid booking now has a guest record');
      const walkGuest = await Guest.findById(linked.guest).lean();
      assert.equal(walkGuest.fullName, 'Walk In');
      assert.equal(walkGuest.totalStays, 1);
      assert.equal(walkGuest.totalSpent, 2260);
      assert.equal((await Booking.findById(abandoned._id)).guest, undefined, 'cancelled checkouts create no guest');
      const kept = await Guest.findById(imported._id).lean();
      assert.equal(kept.totalStays, 4);
      assert.equal(kept.totalSpent, 9000);
    });
  });
});
