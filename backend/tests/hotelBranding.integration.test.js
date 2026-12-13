import { mockUploadStream } from './helpers/cloudinaryStream.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Hotel name and logo shown in the hotel dashboard sidebar: who can see and
// change them, what is refused, and that uploads go to Cloudinary unchanged.
test('hotel name and logo', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const { User } = await import('../models/user.schema.js');
    const branding = await import('../controllers/hotelBrandingController.js');
    const cloudinary = (await import('../config/cloudinary.js')).default;

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        headers: {},
        set(k, v) { this.headers[k] = v; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      handler({ params: {}, query: {}, body: {}, headers: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.status || 500, body: { message: err.message } });
        else reject(new Error('next() called without error'));
      });
    });

    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      const ownerUser = await User.create({ fullname: 'Sycon Stha', username: 'sycon', email: 'sycon@sh.test', password: 'isolated-tests-only' });
      const company = await Company.create({
        name: 'Sycon Hotels', legalName: 'Sycon Hotels', type: 'hotel', owner: ownerUser._id,
        contact: { phone: '9800000001', email: 'sycon@sh.test' },
        address: { street: 'Lakeside', city: 'Pokhara', state: 'Gandaki', postalCode: '33700', country: 'Nepal' },
      });
      const outsider = await User.create({ fullname: 'Other Owner', username: 'other-owner', email: 'other@sh.test', password: 'isolated-tests-only' });
      const hotelInfo = (companyId, name, ownerId = ownerUser._id) => ({
        company: companyId, owner: ownerId, name, description: 'fixture', category: 'Hotel', starRating: 3,
        location: { city: 'Pokhara', country: 'Nepal', address: name }, contact: { phone: '9800000000', email: 'h@sh.test' },
        images: ['https://branding-tests.invalid/h.jpg'], priceRange: { min: 1000, max: 1000 },
      });
      const lake = await Hotel.create(hotelInfo(company._id, 'Lakeside Inn'));
      const other = await Hotel.create(hotelInfo(new mongoose.Types.ObjectId(), 'Other Company Hotel', outsider._id));
      const person = (role, extra = {}) => ({ _id: new mongoose.Types.ObjectId(), fullname: `Test ${role}`, role: { name: role }, companyRole: role, company: company._id, assignedProperties: [], ...extra });
      const owner = { ...person('owner'), _id: ownerUser._id };
      const admin = person('hoteladmin', { assignedProperties: [lake._id] });
      const stranger = person('hoteladmin', { company: other.company, assignedProperties: [other._id] });
      const superadmin = { _id: new mongoose.Types.ObjectId(), role: { name: 'superadmin' } };
      await run({ lake, other, owner, admin, stranger, superadmin, company });
    });

    await scenario('owners see their company hotels; hotel admins see only assigned ones', async ({ lake, owner, admin, stranger, company }) => {
      const mine = await call(branding.getManagedHotels, { user: owner });
      assert.equal(mine.status, 200);
      assert.deepEqual(mine.body.data.hotels.map((h) => h.name), ['Lakeside Inn']);
      assert.equal(mine.body.data.company.name, company.name);
      const theirs = await call(branding.getManagedHotels, { user: admin });
      assert.deepEqual(theirs.body.data.hotels.map((h) => String(h._id)), [String(lake._id)]);
      const foreign = await call(branding.getManagedHotels, { user: stranger });
      assert.ok(!foreign.body.data.hotels.some((h) => h.name === 'Lakeside Inn'), 'no other company hotels');
    });

    await scenario('a new owner with no hotel yet gets an empty list, not an error', async () => {
      const fresh = { _id: new mongoose.Types.ObjectId(), role: { name: 'owner' }, companyRole: 'owner', company: new mongoose.Types.ObjectId() };
      const res = await call(branding.getManagedHotels, { user: fresh });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data.hotels, []);
    });

    await scenario('rename: cleaned, length-checked, and limited to the right people', async ({ lake, other, owner, admin, stranger, superadmin }) => {
      const rename = (user, id, name) => call(branding.updateHotelBranding, { user, params: { id: String(id) }, body: { name } });
      const ok = await rename(owner, lake._id, '  Lakeside   <b>Inn</b> & Spa ');
      assert.equal(ok.status, 200, ok.body.message);
      assert.equal(ok.body.data.name, 'Lakeside Inn & Spa');
      assert.equal((await rename(admin, lake._id, 'Lakeside Retreat')).status, 200);
      assert.equal((await Hotel.findById(lake._id)).name, 'Lakeside Retreat');
      assert.equal((await rename(superadmin, other._id, 'Renamed By Platform')).status, 200);
      for (const bad of ['', ' a ', 'x'.repeat(121), { $ne: '' }, 42]) {
        assert.equal((await rename(owner, lake._id, bad)).status, 400, JSON.stringify(bad));
      }
      assert.equal((await rename(stranger, lake._id, 'Hijacked')).status, 404);
      assert.equal((await rename(owner, other._id, 'Hijacked')).status, 404);
      assert.equal((await rename(owner, 'not-an-id', 'Hijacked')).status, 404);
      assert.equal((await Hotel.findById(lake._id)).name, 'Lakeside Retreat');
    });

    await scenario('logo upload: checks the file, needs Cloudinary, saves the URL, and can be removed', async ({ lake, owner, stranger, superadmin }) => {
      const upload = (user, file, id = lake._id) => call(branding.uploadHotelLogo, { user, params: { id: String(id) }, file });
      const saved = { ...process.env };
      const original = cloudinary.uploader.upload_stream;
      try {
        assert.equal((await upload(owner, undefined)).status, 400, 'no file');
        assert.equal((await upload(owner, { buffer: Buffer.from('<svg onload=alert(1)>not an image at all') })).status, 400, 'fake image');

        delete process.env.CLOUDINARY_CLOUD_NAME;
        assert.equal((await upload(owner, { buffer: PNG })).status, 503, 'Cloudinary not set up');

        Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'test', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' });
        let seen;
        cloudinary.uploader.upload_stream = mockUploadStream(async (dataUri, opts) => { seen = opts; return { secure_url: 'https://res.cloudinary.com/test/image/upload/v2/StayHaven/hotels/x/logo.png' }; });
        const ok = await upload(owner, { buffer: PNG });
        assert.equal(ok.status, 200, ok.body.message);
        assert.equal(seen.folder, `StayHaven/hotels/${lake._id}`);
        assert.equal(seen.public_id, 'logo');
        assert.equal(seen.transformation[0].crop, 'limit', 'logo is not cropped to a face');
        assert.match((await Hotel.findById(lake._id)).logo, /^https:\/\/res\.cloudinary\.com\//);

        assert.equal((await upload(stranger, { buffer: PNG })).status, 404, 'other company');
        assert.equal((await upload(superadmin, { buffer: PNG })).status, 200, 'superadmin may');

        cloudinary.uploader.upload_stream = mockUploadStream(async () => { throw new Error('network down'); });
        const failed = await upload(owner, { buffer: PNG });
        assert.equal(failed.status, 502);
        assert.ok((await Hotel.findById(lake._id)).logo, 'old logo kept when an upload fails');

        assert.equal((await call(branding.removeHotelLogo, { user: stranger, params: { id: String(lake._id) } })).status, 404);
        const removed = await call(branding.removeHotelLogo, { user: owner, params: { id: String(lake._id) } });
        assert.equal(removed.status, 200);
        assert.equal((await Hotel.findById(lake._id)).logo, '');
      } finally {
        cloudinary.uploader.upload_stream = original;
        for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
          if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
        }
      }
    });

    await scenario('delete: hidden everywhere, refused with upcoming bookings, old hotels still deletable', async ({ lake, other, owner, admin, superadmin }) => {
      const hotels = await import('../controllers/hotelController.js');
      const adminCtl = await import('../controllers/adminController.js');
      const { Booking } = await import('../models/booking.schema.js');
      const del = (user, id) => call(hotels.deleteHotel, { user, params: { id: String(id) } });

      assert.equal((await del(admin, lake._id)).status, 404, 'hotel admins cannot delete');
      assert.equal((await del(owner, other._id)).status, 404, 'other company');
      assert.equal((await del(superadmin, 'nope')).status, 404);

      const day = 86400000;
      const booking = await Booking.create({ user: owner._id, hotel: lake._id, company: lake.company, room: new mongoose.Types.ObjectId(),
        guests: { adults: 1 }, totalAmount: 1000, currency: 'NPR', guestInfo: { name: 'Upcoming' },
        checkIn: new Date(Date.now() + day), checkOut: new Date(Date.now() + 2 * day), status: 'Confirmed' });
      const blocked = await del(superadmin, lake._id);
      assert.equal(blocked.status, 409);
      assert.equal(blocked.body.upcomingBookings, 1);
      await Booking.updateOne({ _id: booking._id }, { status: 'Cancelled' });

      // An older hotel missing details that are required today can still be deleted.
      await Hotel.collection.updateOne({ _id: lake._id }, { $unset: { description: '' } });
      const ok = await del(superadmin, lake._id);
      assert.equal(ok.status, 200, ok.body.message);
      const gone = await Hotel.findById(lake._id).lean();
      assert.ok(gone.deletedAt);
      assert.equal(gone.isActive, false);
      assert.equal((await del(superadmin, lake._id)).status, 404, 'already deleted');

      const list = await call(adminCtl.getAdminHotels, { user: superadmin, query: {} });
      assert.ok(!list.body.hotels.some((h) => String(h._id) === String(lake._id)), 'not listed in Hotel Management');
      const stats = await call(adminCtl.getAdminHotelStats, { user: superadmin });
      assert.equal(stats.body.data.total, 1);
      const managed = await call(branding.getManagedHotels, { user: owner });
      assert.deepEqual(managed.body.data.hotels, [], 'gone from the owner dashboard');
      assert.equal((await call(branding.updateHotelBranding, { user: owner, params: { id: String(lake._id) }, body: { name: 'Back' } })).status, 404);
    });
  });
});
