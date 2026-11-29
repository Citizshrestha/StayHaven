import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// The clean-up deletes live data, so it is checked end to end: the leftovers of
// the removed features go, hotel refunds and everything else stay, a backup is
// written, and a second run finds nothing.
test('cleaning up removed features takes only their leftovers', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { planCleanup, applyCleanup } = await import('../scripts/cleanupRemovedFeatures.js');
    const db = mongoose.connection.db;
    const oid = () => new mongoose.Types.ObjectId();
    const now = new Date();

    const superRole = oid();
    await db.collection('roles').insertOne({ _id: superRole, name: 'superadmin' });
    const sa = oid();
    const g1 = oid();
    const g2 = oid();
    await db.collection('users').insertMany([
      { _id: sa, email: 'sa@cleanup.test', role: superRole },
      { _id: g1, email: 'g1@cleanup.test', wishlist: ['x'], cart: [{ hotelId: 'h1', quantity: 2 }] },
      { _id: g2, email: 'g2@cleanup.test', wishlist: [] },
    ]);
    const hotel = oid();
    await db.collection('hotels').insertOne({ _id: hotel, name: 'Kathmandu Grand Hotel' });

    await db.collection('payouts').insertMany([{ hotel, amount: 1000 }, { hotel, amount: 2000 }]);
    await db.collection('payouts').createIndex({ hotel: 1 });
    await db.collection('cardpaymentattempts').insertOne({ sessionId: 'cs_test_1' });
    await db.collection('newslettersubscribers').insertMany([{ email: 'a@n.test' }, { email: 'b@n.test' }]);
    await db.collection('shifthandovers').insertOne({ notes: 'night shift' });

    const base = { booking: oid(), hotel, guest: g1, reason: 'guest_request', createdAt: now, requestedAt: now };
    const hotelRefund = oid();
    await db.collection('refunds').insertMany([
      { ...base, _id: hotelRefund, payer: 'hotel', amount: 500, status: 'requested' },
      { ...base, payer: 'stayhaven', amount: 1200, status: 'requested' },
      { ...base, amount: 800, status: 'processed' },
      { ...base, hotel: oid(), payer: 'stayhaven', amount: 300, status: 'approved' },
    ]);
    const keptBooking = { _id: oid(), hotel, status: 'Confirmed' };
    await db.collection('bookings').insertOne(keptBooking);

    const plan = await planCleanup();
    const counts = Object.fromEntries(plan.deletions.map((d) => [d.collection, d.count]));
    assert.deepEqual(counts, { payouts: 2, cardpaymentattempts: 1, newslettersubscribers: 2, shifthandovers: 1, refunds: 3 });
    assert.equal(plan.usersWithCart, 1);
    assert.equal(plan.nothingToDo, false);
    assert.ok(plan.refunds.some((r) => r.hotelName === '(hotel removed)'), 'a refund whose hotel is gone is still listed');
    // The dry run changed nothing.
    assert.equal(await db.collection('payouts').countDocuments(), 2);

    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));
    const result = await applyCleanup(plan, { backupDir });
    assert.deepEqual(result.leftovers, []);
    assert.equal(result.cartsCleared, 1);
    assert.equal(result.removed['Refunds StayHaven was to pay'], 3);

    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const gone of ['payouts', 'cardpaymentattempts', 'newslettersubscribers', 'shifthandovers']) {
      assert.ok(!names.includes(gone), `${gone} is dropped`);
    }
    const refunds = await db.collection('refunds').find().toArray();
    assert.deepEqual(refunds.map((r) => String(r._id)), [String(hotelRefund)], 'the hotel refund stays');
    const g1After = await db.collection('users').findOne({ _id: g1 });
    assert.equal(g1After.cart, undefined);
    assert.deepEqual(g1After.wishlist, ['x'], 'saved hotels are untouched');
    assert.equal(await db.collection('users').countDocuments(), 3);
    assert.equal(await db.collection('bookings').countDocuments(), 1);
    assert.equal(await db.collection('hotels').countDocuments(), 1);

    const audit = await db.collection('auditlogs').findOne({ action: 'cleanup_removed_features' });
    assert.equal(String(audit.admin), String(sa));
    const backup = mongoose.mongo.BSON.EJSON.parse(fs.readFileSync(result.file, 'utf8'));
    const saved = Object.fromEntries(backup.removed.map((r) => [r.collection, r.documents.length]));
    assert.deepEqual(saved, { payouts: 2, cardpaymentattempts: 1, newslettersubscribers: 2, shifthandovers: 1, refunds: 3 });
    assert.equal(backup.carts[0].cart[0].quantity, 2);

    // Running it again finds nothing and changes nothing.
    const again = await planCleanup();
    assert.equal(again.nothingToDo, true);
    const second = await applyCleanup(again, { backupDir });
    assert.equal(second.file, null);
    assert.deepEqual(second.leftovers, []);
    fs.rmSync(backupDir, { recursive: true, force: true });
  });
});
