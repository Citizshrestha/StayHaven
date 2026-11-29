import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// The demo-hotel removal deletes live data, so it is checked end to end here:
// everything that belongs to the hotels goes, accounts are only removed when
// they belonged to nothing else, other hotels and guests are untouched, and a
// database where the ids name other hotels is refused.
test('removing the demo hotels takes everything of theirs and nothing else', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async ({ reset }) => {
    const script = await import('../scripts/removeDemoHotels.js');
    const { DEMO_HOTELS, planRemoval, applyRemoval, loadModels } = script;
    await loadModels();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    const m = mongoose.models;
    const oid = (id) => new mongoose.Types.ObjectId(id);
    const ins = (Model, doc) => Model.collection.insertOne({ createdAt: new Date(), ...doc }).then(() => doc._id);
    const now = new Date();

    const roles = {};
    for (const name of ['superadmin', 'guest', 'owner', 'staff']) roles[name] = await ins(m.Role, { _id: oid(), name });
    const user = (email, role, extra = {}) => ins(m.User, { _id: oid(), email, username: email.replace(/\W/g, ''), fullname: email, role: roles[role], ...extra });

    const sa = await user('sa@remove.test', 'superadmin');
    const companyB = await ins(m.Company, { _id: oid(), name: 'Seed Hospitality Group', totalProperties: 4 });
    const companyC = await ins(m.Company, { _id: oid(), name: 'StayHaven Nepal', owner: sa, totalProperties: 7 });
    const ownerB = await user('owner@seed.test', 'owner', { companyRole: 'owner', company: companyB });
    await m.Company.collection.updateOne({ _id: companyB }, { $set: { owner: ownerB } });

    const ids = Object.fromEntries(DEMO_HOTELS.map((h) => [h.name, oid(h.id)]));
    for (const h of DEMO_HOTELS.slice(0, 4)) await ins(m.Hotel, { _id: ids[h.name], name: h.name, company: companyB, owner: ownerB, status: 'approved', isActive: true, location: { city: 'Kathmandu' } });
    for (const h of DEMO_HOTELS.slice(4)) await ins(m.Hotel, { _id: ids[h.name], name: h.name, company: companyC, owner: sa, status: 'approved', isActive: true, location: { city: 'Kathmandu' } });
    const kept = await ins(m.Hotel, { _id: oid(), name: 'Kathmandu Grand Hotel', company: companyC, owner: sa, status: 'approved', isActive: true });
    const elysian = ids['The Grand Elysian'];
    const soaltee = ids['Soaltee Crowne Plaza'];

    const waiterB = await user('waiter@seed.test', 'staff', { companyRole: 'waiter', company: companyB, assignedProperties: [elysian] });
    const bothHotels = await user('both@c.test', 'staff', { companyRole: 'receptionist', company: companyC, assignedProperties: [soaltee, kept] });
    const onlyDwarika = await user('dwarika@c.test', 'staff', { companyRole: 'waiter', company: companyC, assignedProperties: [ids["Dwarika's Hotel"]] });
    const bookedElsewhere = await user('annapurna@c.test', 'staff', { companyRole: 'chief', company: companyC, assignedProperties: [ids['Hotel Annapurna']] });
    const g1 = await user('g1@guest.test', 'guest', { wishlist: [String(elysian), String(kept)], cart: [{ hotelId: String(soaltee), quantity: 1 }] });
    const g2 = await user('g2@guest.test', 'guest');
    const invited = await user('invited@guest.test', 'guest', { staffInvite: { role: 'waiter', company: companyC, property: soaltee } });

    const room = await ins(m.Room, { _id: oid(), hotel: elysian, company: companyB, roomNumber: '101' });
    const b1 = await ins(m.Booking, { _id: oid(), hotel: elysian, company: companyB, room, user: g1, status: 'Confirmed' });
    const b2 = await ins(m.Booking, { _id: oid(), hotel: soaltee, company: companyC, user: g2, status: 'Checked-Out' });
    const keptBooking = await ins(m.Booking, { _id: oid(), hotel: kept, company: companyC, user: g2, status: 'Confirmed' });
    await ins(m.Booking, { _id: oid(), hotel: kept, company: companyC, user: bookedElsewhere, status: 'Confirmed' });
    const invoice = await ins(m.Invoice, { _id: oid(), hotel: elysian, company: companyB, booking: b1 });
    const proof = await ins(m.PaymentProof, { _id: oid(), user: g1, usedAt: now });
    await ins(m.PaymentTransaction, { _id: oid(), hotel: elysian, company: companyB, booking: b1, proof: { ref: proof } });
    const order = await ins(m.Order, { _id: oid(), hotel: soaltee, items: [] });
    await ins(m.Review, { _id: oid(), hotel: soaltee, booking: b2, rating: 5 });
    await ins(m.Payout, { _id: oid(), hotel: elysian, netPayout: 100, status: 'pending' });
    await ins(m.Refund, { _id: oid(), hotel: soaltee, booking: b2, amount: 50, status: 'requested' });
    await ins(m.HotelBill, { _id: oid(), hotel: soaltee, company: companyC, status: 'due' });
    await ins(m.FeaturedHotel, { _id: oid(), hotelId: soaltee, displayOrder: 0 });
    const keptFeature = await ins(m.FeaturedHotel, { _id: oid(), hotelId: kept, displayOrder: 1 });
    await ins(m.Commission, { _id: oid(), scope: 'hotel', hotel: ids['Hotel Yak & Yeti'], rate: 8, isActive: true });
    await ins(m.Notification, { _id: oid(), user: sa, payload: { hotelId: String(soaltee) } });
    await ins(m.Notification, { _id: oid(), user: g1, payload: { bookingId: String(b1) } });
    await ins(m.Notification, { _id: oid(), user: sa, payload: { orderId: order } });
    await ins(m.Notification, { _id: oid(), user: sa, payload: { invoiceId: String(invoice) } });
    await ins(m.Notification, { _id: oid(), user: waiterB, payload: {} });
    const keptNote = await ins(m.Notification, { _id: oid(), user: g2, payload: { bookingId: String(keptBooking) } });

    // Dry run: reads only.
    const before = await m.Booking.countDocuments();
    const plan = await planRemoval(DEMO_HOTELS, { superadminEmail: 'sa@remove.test' });
    assert.equal(await m.Booking.countDocuments(), before, 'the dry run changes nothing');
    assert.equal(plan.blocked, null);
    assert.equal(plan.hotels.length, 10);
    assert.deepEqual(plan.unhandled, []);
    assert.deepEqual(plan.removedCompanies.map((c) => c.name), ['Seed Hospitality Group']);
    assert.deepEqual(plan.keptCompanies.map((c) => [c.name, c.others.map((o) => o.name)]), [['StayHaven Nepal', ['Kathmandu Grand Hotel']]]);
    assert.deepEqual(plan.removedUsers.map((u) => u.email).sort(), ['dwarika@c.test', 'owner@seed.test', 'waiter@seed.test']);
    assert.deepEqual(plan.keptStaff.map((u) => u.email), ['annapurna@c.test']);
    assert.deepEqual(plan.guests, [
      { email: 'g1@guest.test', bookings: 1, otherBookings: 0 },
      { email: 'g2@guest.test', bookings: 1, otherBookings: 1 },
    ]);

    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-demo-'));
    const result = await applyRemoval(plan, { backupDir });
    assert.deepEqual(result.leftovers, []);

    // Everything of the removed hotels is gone.
    assert.equal(await m.Hotel.countDocuments(), 1);
    for (const Model of [m.Room, m.Invoice, m.PaymentTransaction, m.PaymentProof, m.Order, m.Review, m.Payout, m.Refund, m.HotelBill, m.Commission]) {
      assert.equal(await Model.countDocuments(), 0, `${Model.modelName} left`);
    }
    assert.deepEqual((await m.FeaturedHotel.find().lean()).map((f) => String(f._id)), [String(keptFeature)]);
    assert.deepEqual((await m.Notification.find().lean()).map((n) => String(n._id)), [String(keptNote)]);
    assert.deepEqual((await m.Booking.find().lean()).map((b) => String(b.hotel)), [String(kept), String(kept)]);
    assert.equal(await m.Company.countDocuments({ _id: companyB }), 0);

    // Accounts: removed only when they belonged to nothing else.
    for (const id of [ownerB, waiterB, onlyDwarika]) assert.equal(await m.User.countDocuments({ _id: id }), 0);
    for (const id of [sa, g1, g2, bothHotels, bookedElsewhere, invited]) assert.equal(await m.User.countDocuments({ _id: id }), 1);
    const g1After = await m.User.collection.findOne({ _id: g1 });
    assert.deepEqual(g1After.wishlist, [String(kept)]);
    assert.deepEqual(g1After.cart, []);
    assert.deepEqual((await m.User.collection.findOne({ _id: bothHotels })).assignedProperties.map(String), [String(kept)]);
    assert.deepEqual((await m.User.collection.findOne({ _id: bookedElsewhere })).assignedProperties, []);
    assert.equal((await m.User.collection.findOne({ _id: invited })).staffInvite, undefined);
    assert.equal((await m.Company.collection.findOne({ _id: companyC })).totalProperties, 1);

    // A record of what was done, and a backup that can be read back.
    const audit = await m.AuditLog.collection.findOne({ action: 'remove_demo_hotels' });
    assert.equal(String(audit.admin), String(sa));
    assert.equal(audit.resourceId.length, 10);
    const backup = mongoose.mongo.BSON.EJSON.parse(fs.readFileSync(result.file, 'utf8'));
    const saved = Object.fromEntries(backup.removed.map((r) => [r.collection, r.documents.length]));
    assert.equal(saved.hotels, 10);
    assert.equal(saved.bookings, 2);
    assert.equal(saved.users, 3);
    assert.equal(backup.usersBeforeChange.find((u) => u.email === 'g1@guest.test').wishlist.length, 2);

    // Running it again finds nothing.
    const again = await planRemoval(DEMO_HOTELS);
    assert.equal(again.hotels.length, 0);
    assert.equal(again.missing.length, 10);

    // A database where an id names another hotel is refused.
    await reset();
    await ins(m.Hotel, { _id: elysian, name: 'Somebody Else’s Hotel', status: 'approved' });
    const wrong = await planRemoval(DEMO_HOTELS);
    assert.match(wrong.blocked, /wrong database/);
    await assert.rejects(applyRemoval(wrong), /wrong database/);
    assert.equal(await m.Hotel.countDocuments(), 1);
    fs.rmSync(backupDir, { recursive: true, force: true });
  });
});
