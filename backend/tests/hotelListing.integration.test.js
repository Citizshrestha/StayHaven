import { mockUploadStream } from './helpers/cloudinaryStream.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// What guests see on a hotel page: who can edit it, what is refused, when an
// edit sends the hotel back for review, and the photo uploader.
test('hotel listing and photos', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const { User } = await import('../models/user.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const listing = await import('../controllers/hotelListingController.js');
    const hotels = await import('../controllers/hotelController.js');
    const { STOCK_HOTEL_PHOTO } = await import('../utils/hotelPhotos.js');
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
    const png = (name = 'room.png') => ({ buffer: PNG, originalname: name });

    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      const ownerUser = await User.create({ fullname: 'Sycon Stha', username: 'sycon', email: 'sycon@sh.test', password: 'isolated-tests-only' });
      const company = await Company.create({
        name: 'Sycon Hotels', legalName: 'Sycon Hotels', type: 'hotel', owner: ownerUser._id,
        contact: { phone: '9800000001', email: 'sycon@sh.test' },
        address: { street: 'Lakeside', city: 'Pokhara', state: 'Gandaki', postalCode: '33700', country: 'Nepal' },
      });
      const outsider = await User.create({ fullname: 'Other Owner', username: 'other-owner', email: 'other@sh.test', password: 'isolated-tests-only' });
      const hotelInfo = (companyId, name, ownerId = ownerUser._id, extra = {}) => ({
        company: companyId, owner: ownerId, name, description: 'A quiet lakeside hotel with mountain views.', category: 'Hotel', starRating: 3,
        location: { city: 'Pokhara', country: 'Nepal', address: 'Lakeside Road 6', coordinates: { latitude: 28.2, longitude: 83.95 } },
        contact: { phone: '9800000000', email: 'h@sh.test' },
        images: ['https://listing-tests.invalid/a.jpg', 'https://listing-tests.invalid/b.jpg'],
        priceRange: { min: 1000, max: 3000 }, status: 'approved', isActive: true, ...extra,
      });
      const lake = await Hotel.create(hotelInfo(company._id, 'Lakeside Inn'));
      const other = await Hotel.create(hotelInfo(new mongoose.Types.ObjectId(), 'Other Company Hotel', outsider._id));
      const adminUser = await User.create({ fullname: 'Hotel Admin', username: 'ha', email: 'ha@sh.test', password: 'isolated-tests-only', assignedProperties: [lake._id], companyRole: 'hoteladmin', company: company._id });
      const person = (role, extra = {}) => ({ _id: new mongoose.Types.ObjectId(), fullname: `Test ${role}`, role: { name: role }, companyRole: role, company: company._id, assignedProperties: [], ...extra });
      const owner = { ...person('owner'), _id: ownerUser._id };
      const admin = { ...person('hoteladmin', { assignedProperties: [lake._id] }), _id: adminUser._id };
      const stranger = person('hoteladmin', { company: other.company, assignedProperties: [other._id] });
      const superadmin = { _id: new mongoose.Types.ObjectId(), role: { name: 'superadmin' } };
      await run({ lake, other, owner, admin, adminUser, stranger, superadmin });
    });

    const save = (user, id, body) => call(listing.updateHotelListing, { user, params: { id: String(id) }, body });

    await scenario('each hotel sets its cancellation rule and house rules; a booking keeps the rule it was made under', async ({ lake, admin }) => {
      const { Booking } = await import('../models/booking.schema.js');
      const { refundFor, ruleForBooking, describeRule } = await import('../utils/cancellationPolicy.js');
      const policies = (extra) => ({ checkIn: '2:00 PM', checkOut: '12:00 PM', petPolicy: '', ...extra });
      const book = () => Booking.create({
        hotel: lake._id, company: lake.company, room: new mongoose.Types.ObjectId(),
        checkIn: new Date(Date.now() + 10 * 86400000), checkOut: new Date(Date.now() + 11 * 86400000),
        totalAmount: 1000, guests: { adults: 1 }, guestInfo: { name: 'Guest', email: 'g@sh.test', phone: '9800000002' },
      });

      // A hotel that never set a rule: the StayHaven default, and the old smoking line as house rules.
      const read = await call(listing.getHotelListing, { user: admin, params: { id: String(lake._id) } });
      assert.deepEqual(read.body.data.policies.refund, { fullRefundHours: 48, partRefundHours: 24, partRefundPercent: 50 });
      assert.match(read.body.data.policies.houseRules, /^Smoking is prohibited/);
      const before = await book();
      assert.deepEqual(before.toObject().cancellationRule, { fullRefundHours: 48, partRefundHours: 24, partRefundPercent: 50 });

      const bad = await save(admin, lake._id, { policies: policies({ refund: { fullRefundHours: '', partRefundHours: 30, partRefundPercent: 150 }, houseRules: 'x'.repeat(1001) }) });
      assert.equal(bad.status, 400);
      for (const f of ['policies.refund.fullRefundHours', 'policies.refund.partRefundPercent', 'policies.houseRules']) assert.ok(bad.body.errors[f], `error for ${f}`);
      const inverted = await save(admin, lake._id, { policies: policies({ refund: { fullRefundHours: 24, partRefundHours: 48, partRefundPercent: 50 } }) });
      assert.ok(inverted.body.errors['policies.refund.partRefundHours']);

      const ok = await save(admin, lake._id, { policies: policies({
        refund: { fullRefundHours: '72', partRefundHours: '24', partRefundPercent: '30' },
        houseRules: 'No smoking in rooms\n\nQuiet hours after 10 PM',
      }) });
      assert.equal(ok.status, 200, ok.body.message);
      const saved = await Hotel.findById(lake._id).lean();
      assert.deepEqual(saved.policies.refund, { fullRefundHours: 72, partRefundHours: 24, partRefundPercent: 30 });
      assert.equal(saved.policies.houseRules, 'No smoking in rooms\n\nQuiet hours after 10 PM');
      assert.equal(saved.policies.cancellationPolicy, describeRule(saved.policies.refund), 'the old text field follows the numbers');
      assert.equal((await save(admin, lake._id, { policies: policies({ refund: { fullRefundHours: 72, partRefundHours: 24, partRefundPercent: 30 }, houseRules: 'No smoking in rooms\n\nQuiet hours after 10 PM' }) })).body.message, 'No changes to save');

      // New bookings take the new rule; the earlier one keeps 48/24/50.
      const after = await book();
      assert.deepEqual(after.toObject().cancellationRule, { fullRefundHours: 72, partRefundHours: 24, partRefundPercent: 30 });
      assert.equal(refundFor(1000, 50, false, ruleForBooking(after)).amount, 300);
      assert.equal(refundFor(1000, 50, false, ruleForBooking(before)).amount, 1000);
      assert.equal(refundFor(1000, 10, false, ruleForBooking(after)).amount, 0);

      // Public page shows the rule and house rules.
      const pub = await call(hotels.getHotelById, { params: { id: String(lake._id) } });
      assert.equal(pub.body.hotel.policies.refundText, 'Full refund if cancelled at least 72 hours before check-in; 30% refund between 24 and 72 hours before; no refund after that.');
      assert.equal(pub.body.hotel.policies.houseRules, 'No smoking in rooms\n\nQuiet hours after 10 PM');

      // No part refund at all.
      await save(admin, lake._id, { policies: policies({ refund: { fullRefundHours: 24, partRefundHours: 24, partRefundPercent: 0 }, houseRules: '' }) });
      const strict = await book();
      assert.equal(refundFor(1000, 12, false, ruleForBooking(strict)).amount, 0);
      assert.equal(describeRule(ruleForBooking(strict)), 'Full refund if cancelled at least 24 hours before check-in; no refund after that.');
      assert.equal((await Hotel.findById(lake._id).lean()).policies.houseRules, '', 'a hotel can clear its house rules');
    });

    await scenario('owners and assigned hotel admins can read and edit; others get 404', async ({ lake, other, owner, admin, stranger, superadmin }) => {
      const read = await call(listing.getHotelListing, { user: admin, params: { id: String(lake._id) } });
      assert.equal(read.status, 200);
      assert.equal(read.body.data.description, 'A quiet lakeside hotel with mountain views.');
      assert.equal(read.body.data.usingStockPhoto, false);
      assert.equal((await call(listing.getHotelListing, { user: stranger, params: { id: String(lake._id) } })).status, 404);
      assert.equal((await call(listing.getHotelListing, { user: owner, params: { id: String(other._id) } })).status, 404);
      assert.equal((await call(listing.getHotelListing, { user: owner, params: { id: 'nope' } })).status, 404);
      assert.equal((await call(listing.getHotelListing, { user: superadmin, params: { id: String(other._id) } })).status, 200);
      assert.equal((await save(stranger, lake._id, { amenities: ['Hijack'] })).status, 404);
    });

    await scenario('details are cleaned, checked and go live without review', async ({ lake, admin }) => {
      const ok = await save(admin, lake._id, {
        description: '  Rooms face the lake.\r\n\r\n\r\n<script>x</script>Breakfast on the terrace.  ',
        starRating: 4,
        priceRange: { min: '1500', max: '' },
        amenities: ['WiFi', ' wifi ', 'Rooftop <b>Bar</b>', ''],
        policies: { checkIn: '1:00 PM', checkOut: '11:00 AM', cancellationPolicy: 'Free until 48 hours before.', petPolicy: 'Small pets welcome' },
        contact: { phone: '+977 61-555555', email: 'Stay@Lakeside.test', website: 'https://lakeside.test' },
      });
      assert.equal(ok.status, 200, ok.body.message);
      assert.equal(ok.body.sentForReview, false);
      const saved = await Hotel.findById(lake._id).lean();
      assert.equal(saved.status, 'approved', 'still live');
      assert.equal(saved.description, 'Rooms face the lake.\n\nxBreakfast on the terrace.');
      assert.deepEqual(saved.priceRange, { min: 1500, max: 1500 });
      assert.deepEqual(saved.amenities, ['WiFi', 'Rooftop Bar']);
      assert.equal(saved.contact.email, 'stay@lakeside.test');
      assert.equal(saved.policies.petPolicy, 'Small pets welcome');

      const bad = await save(admin, lake._id, {
        description: 'short', starRating: 9, category: 'Castle',
        priceRange: { min: 2000, max: 100 }, location: { address: '', city: 'K' },
        contact: { phone: 'call me', email: 'nope', website: 'javascript:alert(1)' },
        amenities: 'WiFi', policies: { checkIn: '', checkOut: 'x'.repeat(31) },
      });
      assert.equal(bad.status, 400);
      for (const field of ['description', 'starRating', 'category', 'priceRange.max', 'location.address', 'location.city',
        'contact.phone', 'contact.email', 'contact.website', 'amenities', 'policies.checkIn', 'policies.checkOut']) {
        assert.ok(bad.body.errors[field], `error for ${field}`);
      }
      assert.equal((await Hotel.findById(lake._id).lean()).starRating, 4, 'nothing saved on a bad request');

      const same = await save(admin, lake._id, { starRating: 4 });
      assert.equal(same.body.message, 'No changes to save');
    });

    await scenario('a hotel admin moving the hotel or changing its type sends it for review', async ({ lake, admin }) => {
      const moved = await save(admin, lake._id, { location: { address: 'Durbar Marg 1', city: 'Kathmandu', country: 'Nepal' } });
      assert.equal(moved.status, 200);
      assert.equal(moved.body.sentForReview, true);
      const saved = await Hotel.findById(lake._id).lean();
      assert.equal(saved.status, 'pending');
      assert.equal(saved.location.city, 'Kathmandu');
      assert.equal(saved.location.coordinates.latitude, 28.2, 'map coordinates kept');

      // Sending the same address again is not a change.
      await Hotel.updateOne({ _id: lake._id }, { status: 'approved' });
      const resent = await save(admin, lake._id, { location: { address: 'Durbar Marg 1', city: 'Kathmandu', country: 'Nepal' } });
      assert.equal(resent.body.sentForReview, false);
      assert.equal((await Hotel.findById(lake._id).lean()).status, 'approved');
    });

    await scenario('superadmin edits stay live and tell the hotel team', async ({ lake, superadmin, adminUser }) => {
      const res = await save(superadmin, lake._id, { category: 'Resort', location: { address: 'New Road 2', city: 'Kathmandu', country: 'Nepal' } });
      assert.equal(res.status, 200);
      assert.equal(res.body.sentForReview, false);
      assert.equal((await Hotel.findById(lake._id).lean()).status, 'approved');
      const notes = await Notification.find({ user: adminUser._id }).lean();
      assert.equal(notes.length, 1);
      assert.match(notes[0].message, /property type and address/);
    });

    await scenario('legacy hotel update: superadmin saves stay live, unchanged fields never trigger review', async ({ lake, owner, superadmin }) => {
      const update = (user, body) => call(hotels.updateHotel, { user, params: { id: String(lake._id) }, body });
      const full = {
        name: 'Lakeside Inn', description: 'A quiet lakeside hotel with mountain views.', category: 'Hotel', starRating: 5,
        location: { address: 'Lakeside Road 6', city: 'Pokhara', country: 'Nepal' }, images: ['https://listing-tests.invalid/a.jpg', 'https://listing-tests.invalid/b.jpg'],
      };
      const ownerSave = await update(owner, full);
      assert.equal(ownerSave.status, 200, ownerSave.body.message);
      assert.equal(ownerSave.body.sentForReview, false, 'only the star rating changed');
      assert.equal((await Hotel.findById(lake._id).lean()).status, 'approved');

      const superSave = await update(superadmin, { ...full, name: 'Lakeside Inn & Spa', category: 'Resort', location: { address: 'Elsewhere 1', city: 'Kathmandu', country: 'Nepal' } });
      assert.equal(superSave.status, 200);
      assert.equal(superSave.body.sentForReview, false);
      const saved = await Hotel.findById(lake._id).lean();
      assert.equal(saved.status, 'approved');
      assert.equal(saved.location.coordinates.longitude, 83.95, 'map coordinates kept');

      const ownerMove = await update(owner, { location: { address: 'Third Place', city: 'Chitwan', country: 'Nepal' } });
      assert.equal(ownerMove.body.sentForReview, true);

      const base64 = await update(superadmin, { images: ['data:image/png;base64,AAAA'] });
      assert.equal(base64.status, 400, 'new photos go through the uploader');
      assert.equal((await update(superadmin, { images: [] })).status, 400);
    });

    await scenario('photo upload: checks files and limits, replaces the placeholder, and appends', async ({ lake, owner, superadmin, adminUser }) => {
      const upload = (user, files) => call(listing.uploadHotelPhotos, { user, params: { id: String(lake._id) }, files });
      const saved = { ...process.env };
      const original = cloudinary.uploader.upload_stream;
      let n = 0;
      try {
        assert.equal((await upload(owner, [])).status, 400, 'no files');
        assert.equal((await upload(owner, [{ buffer: Buffer.from('<svg/>'), originalname: 'x.svg' }])).status, 400, 'not a photo');
        delete process.env.CLOUDINARY_CLOUD_NAME;
        assert.equal((await upload(owner, [png()])).status, 503);
        Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'test', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' });
        cloudinary.uploader.upload_stream = mockUploadStream(async (data, opts) => {
          n += 1;
          assert.equal(opts.folder, `StayHaven/hotels/${lake._id}/photos`);
          return { secure_url: `https://res.cloudinary.com/test/image/upload/v1/StayHaven/hotels/${lake._id}/photos/p${n}.jpg` };
        });

        // Placeholder only: the first upload replaces it.
        await Hotel.updateOne({ _id: lake._id }, { images: [STOCK_HOTEL_PHOTO] });
        const first = await upload(owner, [png(), png()]);
        assert.equal(first.status, 201, first.body.message);
        assert.equal(first.body.data.usingStockPhoto, false);
        assert.equal(first.body.data.images.length, 2);
        assert.ok(!first.body.data.images.includes(STOCK_HOTEL_PHOTO));

        const more = await upload(superadmin, [png()]);
        assert.equal(more.body.data.images.length, 3, 'appended');
        assert.equal((await Notification.countDocuments({ user: adminUser._id })), 1, 'superadmin upload tells the team');

        await Hotel.updateOne({ _id: lake._id }, { images: Array.from({ length: 19 }, (_, i) => `https://listing-tests.invalid/${i}.jpg`) });
        const tooMany = await upload(owner, [png(), png()]);
        assert.equal(tooMany.status, 400);
        assert.match(tooMany.body.message, /add 1 more/);

        // One of two uploads fails: the other is still saved.
        await Hotel.updateOne({ _id: lake._id }, { images: ['https://listing-tests.invalid/a.jpg'] });
        let calls = 0;
        cloudinary.uploader.upload_stream = mockUploadStream(async () => {
          calls += 1;
          if (calls === 2) throw new Error('network down');
          return { secure_url: 'https://res.cloudinary.com/test/image/upload/v1/ok.jpg' };
        });
        const partial = await upload(owner, [png(), png()]);
        assert.equal(partial.status, 201);
        assert.equal(partial.body.failed, 1);
        assert.equal(partial.body.data.images.length, 2);

        cloudinary.uploader.upload_stream = mockUploadStream(async () => { throw new Error('network down'); });
        assert.equal((await upload(owner, [png()])).status, 502);

        // A fake photo in a batch is skipped; the real one is saved.
        cloudinary.uploader.upload_stream = mockUploadStream(async () => ({ secure_url: 'https://res.cloudinary.com/test/image/upload/v1/mixed.jpg' }));
        const mixed = await upload(owner, [png('real.png'), { buffer: Buffer.from('<svg/>'), originalname: 'fake.png' }]);
        assert.equal(mixed.status, 201);
        assert.equal(mixed.body.failed, 1);
        assert.match(mixed.body.message, /Skipped fake\.png/);
      } finally {
        cloudinary.uploader.upload_stream = original;
        for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
          if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
        }
      }
    });

    await scenario('photo arrange: reorder, remove, keep at least one, refuse a stale list', async ({ lake, admin, stranger }) => {
      const arrange = (user, body) => call(listing.arrangeHotelPhotos, { user, params: { id: String(lake._id) }, body });
      await Hotel.updateOne({ _id: lake._id }, { images: ['https://x.invalid/a.jpg', 'https://x.invalid/b.jpg', 'https://x.invalid/c.jpg'] });

      const cover = await arrange(admin, { order: [2, 0, 1], count: 3 });
      assert.equal(cover.status, 200);
      assert.equal(cover.body.message, 'Cover photo changed');
      assert.deepEqual(cover.body.data.images, ['https://x.invalid/c.jpg', 'https://x.invalid/a.jpg', 'https://x.invalid/b.jpg']);

      const removed = await arrange(admin, { order: [0, 2], count: 3 });
      assert.equal(removed.body.message, 'Photo removed');
      assert.deepEqual((await Hotel.findById(lake._id).lean()).images, ['https://x.invalid/c.jpg', 'https://x.invalid/b.jpg']);

      assert.equal((await arrange(admin, { order: [0], count: 3 })).status, 409, 'stale count');
      assert.equal((await arrange(admin, { order: [], count: 2 })).status, 400, 'last photo');
      for (const order of [[0, 0], [5], ['0'], 'x']) {
        assert.equal((await arrange(admin, { order, count: 2 })).status, 400, JSON.stringify(order));
      }
      assert.equal((await arrange(stranger, { order: [1, 0], count: 2 })).status, 404);
      assert.equal((await Hotel.findById(lake._id).lean()).images.length, 2);
    });
  });
});
