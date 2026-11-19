import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Hotel admin money and guest figures come from real records:
// "Collected this month" = payments received minus refunds, split into rooms
// and food; the Guests page counts real stays and is paged on the server.
test('collected revenue and guest insights use real records', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Guest } = await import('../models/guest.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { getRevenueSplit, getGuestInsights } = await import('../controllers/receptionController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, ...req }, res)).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-ins', email: 'owner@ins.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const mk = (name) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name}@ins.test` }, images: ['https://ins.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotel = await mk('Insight Hotel');
    const other = await mk('Other Hotel');
    const admin = (await User.create({ fullname: 'Admin', username: 'admin-ins', email: 'a@ins.test', password: 'isolated-tests-only',
      companyRole: 'hoteladmin', company, assignedProperties: [hotel._id] })).toObject();

    const tx = (extra) => PaymentTransaction.create({ hotel: hotel._id, company, method: 'cash', ...extra });
    const lastMonth = new Date(Date.now() - 40 * 86400000);
    await tx({ type: 'capture', status: 'captured', amount: 5000, booking: new mongoose.Types.ObjectId() });
    await tx({ type: 'capture', status: 'settled', amount: 1000, invoice: new mongoose.Types.ObjectId() });
    await tx({ type: 'refund', status: 'refunded', amount: 1500, booking: new mongoose.Types.ObjectId() });
    await tx({ type: 'capture', status: 'captured', amount: 800, diningSession: new mongoose.Types.ObjectId() });
    await tx({ type: 'capture', status: 'captured', amount: 200, order: new mongoose.Types.ObjectId() });
    await tx({ type: 'capture', status: 'pending', amount: 9999, booking: new mongoose.Types.ObjectId() }); // not received
    await tx({ type: 'capture', status: 'failed', amount: 9999, booking: new mongoose.Types.ObjectId() }); // failed
    const old = await tx({ type: 'capture', status: 'captured', amount: 7777, booking: new mongoose.Types.ObjectId() });
    await PaymentTransaction.collection.updateOne({ _id: old._id }, { $set: { createdAt: lastMonth } }); // last month
    await PaymentTransaction.create({ hotel: other._id, company, method: 'cash', type: 'capture', status: 'captured', amount: 4242, booking: new mongoose.Types.ObjectId() }); // other hotel

    const split = await call(getRevenueSplit, { user: admin });
    assert.equal(split.status, 200);
    // If today is the 1st just after midnight the 40-day-old row is still last month; this holds any day.
    assert.deepEqual(
      { rooms: split.body.data.rooms, food: split.body.data.food, other: split.body.data.services, total: split.body.data.total },
      { rooms: 4500, food: 1000, other: 0, total: 5500 },
    );

    // Guests: 3 with history, paged, segments counted on the server.
    const g = (fullName, extra) => Guest.create({ hotel: hotel._id, company, fullName, email: `${fullName.split(' ')[0].toLowerCase()}@ins.test`, ...extra });
    await g('Asha Rai', { totalStays: 3, totalSpent: 30000, vipStatus: true });
    await g('Bikash Thapa', { totalStays: 1, totalSpent: 4000, status: 'In-House', currentRoom: '204' });
    await g('Chandra Lama', { totalStays: 0, totalSpent: 0, status: 'Reserved' });
    await Guest.create({ hotel: other._id, company, fullName: 'Not Ours', totalStays: 9, totalSpent: 99999 });

    const all = await call(getGuestInsights, { user: admin, query: { limit: '2' } });
    assert.equal(all.status, 200);
    assert.equal(all.body.pagination.total, 3, 'other hotels are not counted');
    assert.equal(all.body.data.length, 2, 'paged');
    assert.deepEqual(all.body.data.map((x) => x.fullName), ['Asha Rai', 'Bikash Thapa'], 'most spent first');
    assert.deepEqual(
      { total: all.body.stats.total, repeat: all.body.stats.repeat, inHouse: all.body.stats.inHouse, vip: all.body.stats.vip, avg: all.body.stats.averageSpent, rate: all.body.stats.repeatRate },
      { total: 3, repeat: 1, inHouse: 1, vip: 1, avg: 17000, rate: 50 },
    );
    assert.equal(all.body.data[1].currentRoom, '204');
    assert.equal(all.body.data[0].loyaltyPoints, undefined, 'no points');

    const page2 = await call(getGuestInsights, { user: admin, query: { limit: '2', page: '2' } });
    assert.deepEqual(page2.body.data.map((x) => x.fullName), ['Chandra Lama']);

    const repeat = await call(getGuestInsights, { user: admin, query: { segment: 'repeat' } });
    assert.deepEqual(repeat.body.data.map((x) => x.fullName), ['Asha Rai']);
    const found = await call(getGuestInsights, { user: admin, query: { search: 'bikash' } });
    assert.deepEqual(found.body.data.map((x) => x.fullName), ['Bikash Thapa']);
    const odd = await call(getGuestInsights, { user: admin, query: { segment: 'nope', sort: 'nope', page: '-3', limit: '9999' } });
    assert.equal(odd.status, 200, 'bad input falls back to defaults');
    assert.equal(odd.body.pagination.limit, 100);
    assert.equal(odd.body.pagination.page, 1);
  });
});
