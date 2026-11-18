import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Guest reviews: only checked-out stays, once per booking, auto-flag rules
// applied, and the hotel's public rating comes from approved reviews only.
test('guest reviews and hotel rating against an owned ephemeral replica set', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async db => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Review } = await import('../models/review.model.js');
    const { PlatformSettings } = await import('../models/platformSettings.model.js');
    const reviews = await import('../controllers/reviewModeration.controller.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, err => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { success: false, message: err.message } });
        else reject(new Error('next() called without error'));
      })).catch(reject);
    });

    let seq = 0;
    async function fixtures() {
      seq += 1;
      const company = new mongoose.Types.ObjectId();
      const owner = await User.create({ fullname: 'Owner', username: `rv-owner${seq}`, email: `rv-owner${seq}@x.test`, password: 'isolated-tests-only' });
      const hotel = await Hotel.create({
        company, owner: owner._id, name: 'Review Hotel', description: 'fixture', category: 'Hotel', starRating: 3,
        location: { city: 'Pokhara', address: 'Lakeside' }, contact: { phone: '9800000000', email: 'h@x.test' },
        images: ['https://tests.invalid/h.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true,
      });
      const room = await Room.create({ hotel: hotel._id, company, roomName: 'Double', roomNumber: '101', type: 'double',
        price: 3000, status: 'available', capacity: { adults: 2, children: 0 }, maxGuests: 2 });
      const guest = await User.create({ fullname: 'Sita Gurung', username: `rv-guest${seq}`, email: `rv-guest${seq}@x.test`, password: 'isolated-tests-only' });
      const other = await User.create({ fullname: 'Other', username: `rv-other${seq}`, email: `rv-other${seq}@x.test`, password: 'isolated-tests-only' });
      const moderator = await User.create({ fullname: 'Mod', username: `rv-mod${seq}`, email: `rv-mod${seq}@x.test`, password: 'isolated-tests-only' });
      const stay = (status, offsetDays) => Booking.create({
        user: guest._id, hotel: hotel._id, company, room: room._id,
        guestInfo: { name: 'Sita Gurung', email: guest.email, phone: '9800000001' },
        checkIn: new Date(Date.now() + (offsetDays - 2) * 864e5), checkOut: new Date(Date.now() + offsetDays * 864e5),
        guests: { adults: 2, children: 0 }, totalAmount: 6000, status,
      });
      return { hotel, guest, other, moderator, checkedOut: await stay('Checked-Out', -1), upcoming: await stay('Confirmed', 10) };
    }
    const scenario = (name, run) => t.test(name, async () => { await db.reset(); await run(await fixtures()); });
    const submit = (f, user, body) => call(reviews.submitGuestReview, { user, body });

    await scenario('a checked-out stay can be reviewed once and waits for moderation', async f => {
      const ok = await submit(f, f.guest, { bookingId: String(f.checkedOut._id), rating: 5, comment: 'Lovely lake view and very helpful staff at the desk.' });
      assert.equal(ok.status, 201, ok.body.message);
      assert.equal(ok.body.data.moderationStatus, 'pending');
      assert.equal(ok.body.data.isVerifiedGuest, true);

      const again = await submit(f, f.guest, { bookingId: String(f.checkedOut._id), rating: 4, comment: 'Trying to review the same stay twice here.' });
      assert.equal(again.status, 409);
      assert.equal(await Review.countDocuments({ booking: f.checkedOut._id }), 1);
    });

    await scenario('upcoming stays, other guests and bad input are rejected', async f => {
      const upcoming = await submit(f, f.guest, { bookingId: String(f.upcoming._id), rating: 5, comment: 'Have not stayed yet but sure it is great.' });
      assert.equal(upcoming.status, 400);
      const notMine = await submit(f, f.other, { bookingId: String(f.checkedOut._id), rating: 5, comment: 'This is someone else booking, not mine.' });
      assert.equal(notMine.status, 404);
      for (const body of [
        { bookingId: 'nope', rating: 5, comment: 'Valid length comment here.' },
        { bookingId: String(f.checkedOut._id), rating: 6, comment: 'Valid length comment here.' },
        { bookingId: String(f.checkedOut._id), rating: 3.5, comment: 'Valid length comment here.' },
        { bookingId: String(f.checkedOut._id), rating: 4, comment: 'short' },
        { bookingId: String(f.checkedOut._id), rating: 4, comment: 'Valid length comment here.', categories: { staff: 9 } },
      ]) {
        const res = await submit(f, f.guest, body);
        assert.equal(res.status, 400, JSON.stringify(body));
      }
      assert.equal(await Review.countDocuments(), 0);
    });

    await scenario('auto-flag rules route suspicious reviews to moderators', async f => {
      await PlatformSettings.create({ _id: 'singleton', autoFlagRules: { profanityEnabled: true, spamEnabled: true, minLength: 20, lowRatingAutoFlag: true } });
      const res = await submit(f, f.guest, { bookingId: String(f.checkedOut._id), rating: 1, comment: 'TOTAL SCAM HOTEL, AVOID!!!!! see www.example.com' });
      assert.equal(res.status, 201);
      assert.equal(res.body.data.moderationStatus, 'flagged');
      const reasons = res.body.data.autoFlagReasons.join(' | ');
      assert.match(reasons, /profanity/);
      assert.match(reasons, /capital letters/);
      assert.match(reasons, /Repeated character/);
      assert.match(reasons, /link/);
      assert.match(reasons, /Low rating/);
    });

    await scenario('the hotel rating is recomputed from approved reviews only', async f => {
      const first = await submit(f, f.guest, { bookingId: String(f.checkedOut._id), rating: 4, comment: 'Clean rooms and a calm garden for breakfast.' });
      assert.equal((await Hotel.findById(f.hotel._id)).reviewCount, 0, 'pending reviews do not count');

      const approve = await call(reviews.moderateReview, { params: { id: String(first.body.data._id) }, body: { action: 'approve' }, user: f.moderator });
      assert.equal(approve.status, 200, approve.body.message);
      let hotel = await Hotel.findById(f.hotel._id);
      assert.equal(hotel.rating, 4);
      assert.equal(hotel.reviewCount, 1);

      const reject = await call(reviews.moderateReview, { params: { id: String(first.body.data._id) }, body: { action: 'reject', reason: 'Test' }, user: f.moderator });
      assert.equal(reject.status, 200);
      hotel = await Hotel.findById(f.hotel._id);
      assert.equal(hotel.rating, 0);
      assert.equal(hotel.reviewCount, 0);
    });

    await scenario('my reviews lists reviews and stays still waiting for one', async f => {
      let mine = await call(reviews.getMyReviews, { user: f.guest });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.data.reviews.length, 0);
      assert.equal(mine.body.data.pendingStays.length, 1);
      await submit(f, f.guest, { bookingId: String(f.checkedOut._id), rating: 5, comment: 'Wonderful stay with mountain views every morning.' });
      mine = await call(reviews.getMyReviews, { user: f.guest });
      assert.equal(mine.body.data.reviews.length, 1);
      assert.equal(mine.body.data.pendingStays.length, 0);
      const [own] = mine.body.data.reviews;
      assert.equal(own.status, 'in_review', 'waiting for moderation');
      for (const internal of ['moderationStatus', 'autoFlagReasons', 'flags', 'moderatedBy', 'sentimentScore', 'appealReason']) {
        assert.equal(own[internal], undefined, `${internal} stays internal`);
      }
      assert.equal(own.hotelReply, null);
    });
  });
});
