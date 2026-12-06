import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A8: a paid wallet attempt's notices survive a worker dying. The row stays
// pending under an expiring claim; after the lease another worker delivers;
// channels already delivered are not sent again; two workers never both send.
test('wallet notifications recover after a worker dies', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { WalletPaymentAttempt: Attempt } = await import('../models/walletPaymentAttempt.schema.js');
    await import('../models/company.schema.js');
    const { deliverWalletNotification, deliverWalletNotifications, NOTIFICATION_LEASE_MS } = await import('../services/walletReconciliation.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-wn', email: 'owner@wn.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const guest = await User.create({ fullname: 'Guest', username: 'guest-wn', email: 'guest@wn.test', password: 'isolated-tests-only' });
    const hotel = await Hotel.create({ name: 'Lease Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@wn.test' }, images: ['https://wn.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    let n = 0;
    const paidInvoice = async () => {
      n += 1;
      const invoiceId = new mongoose.Types.ObjectId();
      await Invoice.collection.insertOne({ _id: invoiceId, hotel: hotel._id, company, invoiceId: `INV-WN${n}`, guestName: 'Guest' });
      return Attempt.create({ user: guest._id, hotel: hotel._id, company, targetType: 'invoice', targetId: invoiceId, gateway: 'khalti', environment: 'sandbox',
        amountPaisa: 150000, idempotencyKey: `wn-${n}`, requestHash: 'x', merchantReference: `wn-ref-${n}`, expiresAt: new Date(Date.now() + 3600000),
        status: 'succeeded', notificationPending: true });
    };
    const deskNotes = (attempt) => Notification.countDocuments({ type: 'payment_received', 'payload.paymentAttemptId': String(attempt._id) });

    // 1. A worker claimed the notice, then the process died (claim held, nothing sent).
    const a1 = await paidInvoice();
    await Attempt.updateOne({ _id: a1._id }, { $set: { notificationClaimId: 'dead-worker', notificationClaimUntil: new Date(Date.now() + NOTIFICATION_LEASE_MS) } });
    await deliverWalletNotifications();
    let row = await Attempt.findById(a1._id).lean();
    assert.equal(row.notificationPending, true, 'still pending: not lost');
    assert.equal(await deskNotes(a1), 0, 'nobody takes over while the lease is live');
    // The lease runs out: the next run delivers it.
    await Attempt.updateOne({ _id: a1._id }, { $set: { notificationClaimUntil: new Date(Date.now() - 1000) } });
    await deliverWalletNotifications();
    row = await Attempt.findById(a1._id).lean();
    assert.equal(row.notificationPending, false, 'delivered after the lease');
    assert.equal(row.notificationClaimId, undefined);
    assert.ok(await deskNotes(a1) >= 1, 'the desk heard about it');
    assert.deepEqual([...row.notificationsSent].sort(), ['succeeded:desk-payment', 'succeeded:guest-socket', 'succeeded:hotel-socket']);
    // Nothing is sent again.
    const notesAfter = await deskNotes(a1);
    assert.equal(await deliverWalletNotification(a1._id), false);
    assert.equal(await deskNotes(a1), notesAfter);

    // 2. A worker died between sending one notice and recording it: the row
    //    stays pending; the retry skips what was recorded and finishes.
    const a2 = await paidInvoice();
    const realUpdateOne = Attempt.updateOne;
    let failOnce = true;
    Attempt.updateOne = function patched(filter, update, ...rest) {
      if (failOnce && update?.$addToSet?.notificationsSent === 'succeeded:hotel-socket') {
        failOnce = false;
        throw new Error('process died here');
      }
      return realUpdateOne.call(this, filter, update, ...rest);
    };
    let first;
    try { first = await deliverWalletNotification(a2._id); } finally { Attempt.updateOne = realUpdateOne; }
    assert.equal(first, false);
    row = await Attempt.findById(a2._id).lean();
    assert.equal(row.notificationPending, true, 'still pending after the failure');
    assert.deepEqual(row.notificationsSent, ['succeeded:guest-socket'], 'what went out is recorded');
    assert.equal(row.notificationClaimId, undefined, 'claim released for an immediate retry');
    assert.equal(await deskNotes(a2), 0);
    assert.equal(await deliverWalletNotification(a2._id), true);
    row = await Attempt.findById(a2._id).lean();
    assert.equal(row.notificationPending, false);
    assert.deepEqual([...row.notificationsSent].sort(), ['succeeded:desk-payment', 'succeeded:guest-socket', 'succeeded:hotel-socket']);
    const deskOnce = await deskNotes(a2);
    assert.ok(deskOnce >= 1);

    // 3. Two workers at once: only one claims; the desk hears once.
    const a3 = await paidInvoice();
    const results = await Promise.all([deliverWalletNotification(a3._id), deliverWalletNotification(a3._id), deliverWalletNotifications()]);
    assert.equal(results.filter((r) => r === true).length, 1, 'exactly one worker delivered');
    const single = await deskNotes(a3);
    assert.equal(single, deskOnce, 'same number of desk notices as a single delivery');

    // 4. A worker whose lease expired and was taken over can't mark it done.
    const a4 = await paidInvoice();
    await Attempt.updateOne({ _id: a4._id }, { $set: { notificationClaimId: 'slow-worker', notificationClaimUntil: new Date(Date.now() - 1000) } });
    assert.equal(await deliverWalletNotification(a4._id), true, 'the new worker delivers');
    const stale = await Attempt.updateOne({ _id: a4._id, notificationClaimId: 'slow-worker' }, { $set: { notificationPending: true } });
    assert.equal(stale.matchedCount, 0, 'the old claim no longer matches');
  });
});
