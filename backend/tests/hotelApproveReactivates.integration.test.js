import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Guests only see hotels that are approved AND active. Approving a hotel that
// was switched off turns it back on, so it shows up in the public search again.
test('approving a switched-off hotel puts it back in the public list', { timeout: 300000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { Hotel } = await import('../models/hotel.schema.js');
    const { User } = await import('../models/user.schema.js');
    const { updateHotelStatus, getAllHotels, setHotelVisibility } = await import('../controllers/hotelController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; }, set() { return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, ...req }, res, reject)).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-react', email: 'owner@react.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const make = (name, extra = {}) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Pokhara', address: 'x' }, contact: { phone: '9800000000', email: 'h@react.test' }, images: ['https://react.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', ...extra });
    const names = async (search) => (await call(getAllHotels, { query: { search } })).body.hotels.map((h) => h.name);

    const off = await make('My Test Hotel', { isActive: false });
    const live = await make('Live Hotel', { isActive: true });
    const gone = await make('Removed Hotel', { isActive: false, deletedAt: new Date() });

    assert.deepEqual(await names('Hotel'), ['Live Hotel'], 'a switched-off hotel is not public');

    const res = await call(updateHotelStatus, { params: { id: String(off._id) }, body: { status: 'approved' }, user: { _id: new mongoose.Types.ObjectId() } });
    assert.equal(res.status, 200);
    assert.equal((await Hotel.findById(off._id)).isActive, true);
    assert.deepEqual((await names('My Test')), ['My Test Hotel'], 'now it shows in search');
    assert.equal((await names('Hotel')).length, 2);

    const again = await call(updateHotelStatus, { params: { id: String(live._id) }, body: { status: 'approved' }, user: { _id: new mongoose.Types.ObjectId() } });
    assert.equal(again.status, 200, 'approving an already live hotel is harmless');

    const del = await call(updateHotelStatus, { params: { id: String(gone._id) }, body: { status: 'approved' }, user: { _id: new mongoose.Types.ObjectId() } });
    assert.equal(del.status, 404, 'a deleted hotel cannot be approved back by accident');
    assert.equal((await Hotel.findById(gone._id)).isActive, false);

    // Hide and show from Hotel Management.
    const uid = { _id: new mongoose.Types.ObjectId() };
    const hide = await call(setHotelVisibility, { params: { id: String(off._id) }, body: { isActive: false }, user: uid });
    assert.equal(hide.status, 200);
    assert.deepEqual(await names('My Test'), [], 'hidden hotels leave the public list');
    const show = await call(setHotelVisibility, { params: { id: String(off._id) }, body: { isActive: true }, user: uid });
    assert.equal(show.status, 200);
    assert.deepEqual(await names('My Test'), ['My Test Hotel'], 'and come back when shown');
    assert.equal((await call(setHotelVisibility, { params: { id: String(off._id) }, body: { isActive: 'no' }, user: uid })).status, 400);
    assert.equal((await call(setHotelVisibility, { params: { id: String(gone._id) }, body: { isActive: true }, user: uid })).status, 404, 'deleted hotels stay gone');
    const waiting = await make('Waiting Hotel', { status: 'pending', isActive: true });
    assert.equal((await call(setHotelVisibility, { params: { id: String(waiting._id) }, body: { isActive: false }, user: uid })).status, 409, 'only approved hotels');

    const rej = await call(updateHotelStatus, { params: { id: String(live._id) }, body: { status: 'rejected', reason: 'x' }, user: { _id: new mongoose.Types.ObjectId() } });
    assert.equal(rej.status, 200);
    assert.deepEqual(await names('Live'), [], 'a rejected hotel is not public');
  });
});
