import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Public website data: live figures instead of typed-in numbers, per-page
// banners, live destination counts, newsletter sign-up and saved hotels.
test('public site content comes from the database', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async db => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Review } = await import('../models/review.model.js');
    const { HeroBanner } = await import('../models/HeroBanner.model.js');
    const { Destination } = await import('../models/Destination.model.js');
    const { AboutContent } = await import('../models/AboutContent.model.js');
    const { NewsletterSubscriber } = await import('../models/newsletterSubscriber.model.js');
    const stats = await import('../controllers/content/stats.controller.js');
    const { clearPublicStatsCache } = await import('../services/publicStatsService.js');
    const banners = await import('../controllers/content/heroBanner.controller.js');
    const destinations = await import('../controllers/content/destination.controller.js');
    const about = await import('../controllers/content/about.controller.js');
    const newsletter = await import('../controllers/newsletterController.js');
    const users = await import('../controllers/userController.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));

    const call = (handler, req = {}) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        set() { return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, err => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { success: false, message: err.message } });
        else reject(new Error('next() called without error'));
      })).catch(reject);
    });

    let seq = 0;
    const company = new mongoose.Types.ObjectId();
    const makeOwner = () => User.create({ fullname: 'Owner', username: `pc-owner${++seq}`, email: `pc-owner${seq}@x.test`, password: 'isolated-tests-only' });
    const makeHotel = (owner, over = {}) => Hotel.create({
      company, owner: owner._id, name: `Hotel ${++seq}`, description: 'fixture', category: 'Hotel', starRating: 3,
      location: { city: 'Pokhara', address: 'Lakeside' }, contact: { phone: '9800000000', email: `h${seq}@x.test` },
      images: [`/images/hotel-${seq}.jpg`], priceRange: { min: 1000, max: 2000 }, status: 'approved', isActive: true, ...over,
    });
    const scenario = (name, run) => t.test(name, async () => { await db.reset(); clearPublicStatsCache(); await run(); });

    await scenario('stats count only public hotels, real guests and approved reviews', async () => {
      const empty = await call(stats.getStats);
      assert.equal(empty.status, 200);
      assert.equal(empty.body.data.hotels, 0);
      assert.equal(empty.body.data.guests, 0);
      assert.equal(empty.body.data.reviews.average, null, 'no rating is invented when there are no reviews');
      clearPublicStatsCache();

      const owner = await makeOwner();
      const a = await makeHotel(owner, { location: { city: 'Pokhara', address: 'x' }, category: 'Resort', rating: 4.5 });
      await makeHotel(owner, { location: { city: ' pokhara ', address: 'y' }, category: 'Hotel' });
      await makeHotel(owner, { location: { city: 'Kathmandu', address: 'z' }, category: 'Hotel' });
      await makeHotel(owner, { location: { city: 'Lumbini', address: 'w' }, status: 'pending' });
      await makeHotel(owner, { location: { city: 'Chitwan', address: 'v' }, isActive: false });
      const room = await Room.create({ hotel: a._id, company, roomName: 'Double', roomNumber: '101', type: 'double', price: 3000, status: 'available', capacity: { adults: 2, children: 0 }, maxGuests: 2 });
      const stay = (email, status) => Booking.create({
        hotel: a._id, company, room: room._id, guestInfo: { name: 'G', email, phone: '9800000001' },
        checkIn: new Date(Date.now() - 5 * 864e5), checkOut: new Date(Date.now() - 3 * 864e5),
        guests: { adults: 1, children: 0 }, totalAmount: 3000, status,
      });
      const b1 = await stay('Sita@x.test', 'Checked-Out');
      await stay('sita@x.test', 'Checked-Out'); // same person, different case
      await stay('ram@x.test', 'Checked-Out');
      await stay('upcoming@x.test', 'Confirmed');
      const guest = await User.create({ fullname: 'G', username: `pc-g${++seq}`, email: `pc-g${seq}@x.test`, password: 'isolated-tests-only' });
      const review = (rating, moderationStatus) => Review.create({
        hotel: a._id, guest: guest._id, booking: new mongoose.Types.ObjectId(), rating, comment: 'A fixture review comment.', moderationStatus,
      });
      await review(5, 'approved'); await review(4, 'approved'); await review(1, 'rejected');
      void b1;

      const res = await call(stats.getStats);
      const d = res.body.data;
      assert.equal(d.hotels, 3);
      assert.equal(d.cityCount, 2, 'city names are grouped case- and space-insensitively');
      assert.deepEqual(d.cities.map(c => [c.name, c.count]), [['Pokhara', 2], ['Kathmandu', 1]]);
      assert.equal(d.cities[0].image, a.images[0], 'best-rated hotel photo represents the city');
      assert.deepEqual(d.categories.map(c => [c.name, c.count]), [['Hotel', 2], ['Resort', 1]]);
      assert.equal(d.guests, 2, 'distinct guests with completed stays');
      assert.deepEqual(d.reviews, { count: 2, average: 4.5 });
    });

    await scenario('banners are filtered by page; old banners without a page belong to home', async () => {
      const base = { subtitle: 's', backgroundImage: '/images/hotel-1.jpg', status: 'published', isActive: true };
      await HeroBanner.create({ ...base, title: 'Home new', placement: 'home', ctaText: 'Go', ctaLink: '/hotels' });
      await HeroBanner.collection.insertOne({ ...base, title: 'Home legacy', ctaText: 'Go', ctaLink: '/hotels', displayOrder: 1 });
      await HeroBanner.create({ ...base, title: 'About header', placement: 'about' });
      await HeroBanner.create({ ...base, title: 'About draft', placement: 'about', status: 'draft' });
      const blank = await HeroBanner.create({ ...base, title: 'Blank choice', placement: '' });
      assert.equal(blank.placement, 'home', 'an empty choice in the editor means the home page');

      const titles = async (query) => (await call(banners.getPublicContent, { query })).body.data.map(b => b.title).sort();
      assert.deepEqual(await titles({}), ['Blank choice', 'Home legacy', 'Home new']);
      assert.deepEqual(await titles({ placement: 'about' }), ['About header']);
      assert.deepEqual(await titles({ placement: 'nonsense' }), ['Blank choice', 'Home legacy', 'Home new']);
      assert.deepEqual(await titles({ placement: { $ne: 'x' } }), ['Blank choice', 'Home legacy', 'Home new'], 'operator injection is ignored');
    });

    await scenario('destination hotel counts are live, not stored', async () => {
      const owner = await makeOwner();
      await makeHotel(owner, { location: { city: 'Pokhara', address: 'x' } });
      await makeHotel(owner, { location: { city: 'POKHARA', address: 'y' } });
      await makeHotel(owner, { location: { city: 'Pokhara', address: 'z' }, status: 'suspended' });
      await Destination.create({ name: 'Pokhara', province: 'Gandaki', description: 'Lakes', images: [], hotelsCount: 999, status: 'published', isActive: true });
      await Destination.create({ name: 'Mustang', province: 'Gandaki', description: 'Desert', images: [], hotelsCount: 40, status: 'published', isActive: true });
      const res = await call(destinations.getPublicContent);
      const counts = Object.fromEntries(res.body.data.map(d => [d.name, d.hotelsCount]));
      assert.deepEqual(counts, { Pokhara: 2, Mustang: 0 });
    });

    await scenario('a singleton draft is never served publicly', async () => {
      await AboutContent.create({ companyStory: 'Unpublished story', status: 'draft', isActive: true });
      const res = await call(about.getPublicContent);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data, []);
    });

    await scenario('emptying a box in the editor clears the saved text', async () => {
      const doc = await AboutContent.create({ companyStory: 'Old story', mission: 'Keep me', status: 'published', isActive: true });
      const res = await call(about.updateContent, { params: { id: String(doc._id) }, body: { companyStory: '', mission: 'Keep me', status: 'published' }, user: { _id: new mongoose.Types.ObjectId() } });
      assert.equal(res.status, 200);
      const saved = await AboutContent.findById(doc._id).lean();
      assert.equal(saved.companyStory, undefined, 'the emptied field is removed');
      assert.equal(saved.mission, 'Keep me', 'other fields stay');
    });

    await scenario('newsletter sign-up validates, de-duplicates and can be undone', async () => {
      for (const email of ['', 'no-at-sign', 'a@b', 'x'.repeat(250) + '@x.test', { $gt: '' }]) {
        const bad = await call(newsletter.subscribe, { body: { email } });
        assert.equal(bad.status, 400, JSON.stringify(email));
      }
      const first = await call(newsletter.subscribe, { body: { email: '  Pema@Example.COM ', source: 'evil' } });
      assert.equal(first.status, 201);
      const again = await call(newsletter.subscribe, { body: { email: 'pema@example.com' } });
      assert.equal(again.status, 200);
      assert.equal(again.body.message, first.body.message, 'same answer, so the form cannot reveal who is subscribed');
      const subs = await NewsletterSubscriber.find().lean();
      assert.equal(subs.length, 1);
      assert.equal(subs[0].email, 'pema@example.com');
      assert.equal(subs[0].source, 'footer', 'unknown sources fall back to footer');

      assert.equal((await call(newsletter.unsubscribe, { body: { token: 'nope' } })).status, 400);
      assert.equal((await call(newsletter.unsubscribe, { body: { token: 'a'.repeat(48) } })).status, 404);
      const out = await call(newsletter.unsubscribe, { body: { token: subs[0].unsubscribeToken } });
      assert.equal(out.status, 200);
      assert.equal((await NewsletterSubscriber.findById(subs[0]._id)).status, 'unsubscribed');
      const back = await call(newsletter.subscribe, { body: { email: 'pema@example.com' } });
      assert.equal(back.status, 201);
      assert.equal((await NewsletterSubscriber.findById(subs[0]._id)).status, 'subscribed');

      const list = await call(newsletter.listSubscribers, { query: { search: '.*', limit: '500' } });
      assert.equal(list.status, 200);
      assert.equal(list.body.data.length, 0, 'search text is matched literally, not as a pattern');
      assert.equal(list.body.pagination.limit, 100);
      assert.equal(list.body.summary.subscribed, 1);
      assert.equal((await call(newsletter.deleteSubscriber, { params: { id: 'bad' } })).status, 400);
      assert.equal((await call(newsletter.deleteSubscriber, { params: { id: String(subs[0]._id) } })).status, 200);
      assert.equal((await call(newsletter.deleteSubscriber, { params: { id: String(subs[0]._id) } })).status, 404);
    });

    await scenario('saved hotels: only public hotels can be added, and removed ones are reported', async () => {
      const owner = await makeOwner();
      const open = await makeHotel(owner);
      const pending = await makeHotel(owner, { status: 'pending' });
      const later = await makeHotel(owner);
      const guest = await User.create({ fullname: 'G', username: `pc-g${++seq}`, email: `pc-g${seq}@x.test`, password: 'isolated-tests-only' });
      const toggle = async (id) => call(users.toggleWishList, { user: await User.findById(guest._id), params: { hotelId: String(id) } });

      assert.equal((await toggle(open._id)).status, 200);
      assert.equal((await toggle(pending._id)).status, 404, 'a hotel that is not public cannot be saved');
      assert.equal((await toggle(new mongoose.Types.ObjectId())).status, 404);
      assert.equal((await toggle(later._id)).status, 200);

      await Hotel.updateOne({ _id: later._id }, { status: 'suspended' });
      const res = await call(users.getWishListHotels, { user: await User.findById(guest._id) });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.hotels.map(h => String(h._id)), [String(open._id)]);
      assert.equal(res.body.unavailable, 1);
      assert.equal(res.body.hotels[0].bankDetails, undefined, 'private hotel fields are not exposed');

      assert.equal((await toggle(later._id)).status, 200, 'a suspended hotel can still be removed');
      const after = await call(users.getWishListHotels, { user: await User.findById(guest._id) });
      assert.equal(after.body.unavailable, 0);
    });
  });
});
