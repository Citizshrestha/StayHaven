import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Superadmin figures are real: pending actions count unpaid payouts (not every
// paid stay ever), add hotel bills and membership transfers to check, and the
// User Management cards count all accounts, not the page on screen.
test('superadmin pending actions and user counts are real', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Payout } = await import('../models/payout.model.js');
    const { HotelBill } = await import('../models/hotelBill.schema.js');
    const { getPendingActions } = await import('../controllers/superadminController.js');
    const { getAdminUsers } = await import('../controllers/adminController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, ...req }, res, reject)).catch(reject);
    });

    const saRole = await Role.findOneAndUpdate({ name: 'superadmin' }, { name: 'superadmin' }, { upsert: true, new: true });
    const sa = await User.create({ fullname: 'Platform Admin', username: 'sa-num', email: 'sa@num.test', password: 'isolated-tests-only', role: saRole._id });
    const saUser = await User.findById(sa._id).populate('role');
    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-num', email: 'owner@num.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Num Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@num.test' }, images: ['https://num.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });

    // 30 paid, checked-out stays: the old code called these "payouts due".
    const day = 86400000;
    await Booking.insertMany(Array.from({ length: 30 }, (_, i) => ({ hotel: hotel._id, company, room: new mongoose.Types.ObjectId(), guestInfo: { name: `G${i}` },
      checkIn: new Date(Date.now() - 10 * day), checkOut: new Date(Date.now() - 8 * day), guests: { adults: 1, children: 0 }, totalAmount: 1000, status: 'Checked-Out', paymentStatus: 'paid' })));
    // One payout per hotel per period: three different weeks.
    const week = (n) => ({ from: new Date(Date.now() - (n + 1) * 7 * day), to: new Date(Date.now() - n * 7 * day) });
    await Payout.create([{ hotel: hotel._id, period: week(1), status: 'pending' }, { hotel: hotel._id, period: week(2), status: 'scheduled' }, { hotel: hotel._id, period: week(3), status: 'completed' }]);
    const bill = (status, dueAt) => HotelBill.collection.insertOne({ hotel: hotel._id, status, dueAt, periodKey: `2026-${Math.random()}`, number: `SHB-${Math.random()}` });
    await bill('payment_submitted', new Date(Date.now() + day));
    await bill('due', new Date(Date.now() - day));
    await bill('due', new Date(Date.now() + day));

    const actions = await call(getPendingActions, { user: saUser });
    assert.equal(actions.status, 200);
    const byType = Object.fromEntries(actions.body.data.map((a) => [a.type, a]));
    assert.equal(byType.payout.count, 2, 'only payouts not yet paid');
    assert.equal(byType.payout.text, '2 hotel payouts to process');
    assert.equal(byType['hotel-bill'].count, 1);
    assert.equal(byType['hotel-bill'].text, '1 hotel bill payment to check');
    assert.equal(byType['hotel-bill-overdue'].count, 1);
    assert.equal(byType.hotel.text, '0 hotels awaiting verification');
    assert.equal(byType.membership, undefined, 'empty extra actions are hidden');
    assert.ok(actions.body.data.every((a) => a.link), 'each action says where to go');

    // 25 more accounts, 3 suspended, 2 created 40 days ago; page size 10.
    await User.insertMany(Array.from({ length: 25 }, (_, i) => ({ fullname: `User ${i}`, username: `u-num-${i}`, email: `u${i}@num.test`, password: 'x'.repeat(12),
      isActive: i >= 3, createdAt: i < 5 && i >= 3 ? new Date(Date.now() - 40 * day) : new Date(), lastLoginAt: i === 10 ? new Date() : undefined })));
    const list = await call(getAdminUsers, { user: saUser, query: { limit: '10' } });
    assert.equal(list.body.users.length, 10);
    // everyone except the signed-in superadmin: owner + 25
    assert.deepEqual(list.body.stats, { all: 26, active: 23, suspended: 3, new30d: 24, signedIn30d: 1, deleted: 0 });
  });
});
