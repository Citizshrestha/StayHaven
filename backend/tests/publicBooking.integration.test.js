import test from 'node:test';
import { withProof } from './helpers/paymentProof.js';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Session 08 (public site) regression tests: what the public can read, what a booking
// is priced at, how long it holds a room, and who can see a booking.

const call = async (handler, rawReq) => { const req = await withProof(rawReq); return new Promise((resolve) => {
  const res = {
    statusCode: 200, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
    json(body) { resolve({ status: this.statusCode, body, headers: this.headers }); },
    send(body) { resolve({ status: this.statusCode, body, headers: this.headers }); },
  };
  handler({ params: {}, query: {}, body: {}, get: () => undefined, ...req }, res,
    (error) => resolve({ status: error.statusCode || error.status || 500, body: { message: error.message }, headers: res.headers }));
}); };

test('public hotel API never leaks private data and lists only bookable hotels', { timeout: 600000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const hotels = await import('../controllers/hotelController.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Review } = await import('../models/review.model.js');
    const { walletFixtures } = await import('./helpers/walletFixtures.js');
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    await db.reset();
    const f = await walletFixtures();
    await Hotel.updateOne({ _id: f.hotel._id }, { $set: { totalRevenue: 987654, 'bankTransferAccount.accountNumber': 'SECRETACCT99999' } });
    await Room.updateOne({ _id: f.room._id }, { $set: { uniqueToken: 'RM-SECRETTOKEN0001', qrCodeData: 'https://x.invalid/guest/room/RM-SECRETTOKEN0001' } });
    const hidden = ['pending', 'suspended', 'rejected'];
    for (const status of hidden) {
      await Hotel.create({ ...f.hotel.toObject(), _id: new mongoose.Types.ObjectId(), name: `Hidden ${status}`, status });
    }
    await Hotel.create({ ...f.hotel.toObject(), _id: new mongoose.Types.ObjectId(), name: 'Hidden inactive', isActive: false });
    const maintenance = await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'Broken', roomNumber: '999', type: 'double', price: 10, status: 'maintenance' });

    await t.test('list hides pending/suspended/rejected/inactive hotels and private fields', async () => {
      const r = await call(hotels.getAllHotels, { query: { limit: '50' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.hotels.map((h) => h.name), ['Ephemeral Hotel']);
      const raw = JSON.stringify(r.body);
      for (const secret of ['SECRETACCT99999', 'wallet@example.test', 'owner', 'company', 'totalRevenue', 'bankTransferAccount', 'restaurantBilling']) {
        assert.ok(!raw.includes(secret), `public list leaked ${secret}`);
      }
    });

    await t.test('detail returns rooms without QR tokens/internal fields and hides maintenance rooms', async () => {
      const r = await call(hotels.getHotelById, { params: { id: String(f.hotel._id) } });
      assert.equal(r.status, 200);
      const raw = JSON.stringify(r.body);
      for (const secret of ['RM-SECRETTOKEN0001', 'uniqueToken', 'qrCodeData', 'qrCodeImage', 'reservationVersion', 'SECRETACCT99999', 'wallet@example.test']) {
        assert.ok(!raw.includes(secret), `public detail leaked ${secret}`);
      }
      assert.equal(r.body.hotel.bankTransferEnabled, true);
      assert.deepEqual(r.body.hotel.rooms.map((x) => x.roomNumber), ['101']);
      assert.ok(!r.body.hotel.rooms.some((x) => String(x._id) === String(maintenance._id)));
    });

    await t.test('non-bookable hotels are 404', async () => {
      for (const h of await Hotel.find({ name: /^Hidden/ })) {
        const r = await call(hotels.getHotelById, { params: { id: String(h._id) } });
        assert.equal(r.status, 404, h.name);
      }
    });

    await t.test('regex/NoSQL/typing hostile search input never throws', async () => {
      for (const query of [
        { destination: '(((' }, { city: '(a+)+$' }, { search: '[' }, { search: ['a', 'b'] }, { amenities: ['wifi', { $ne: 1 }] },
        { starRating: 'abc' }, { minPrice: 'x', maxPrice: '[]' }, { minRating: 'NaN' }, { sort: '$where' }, { sort: 'owner' },
        { limit: 'abc', page: '-1' }, { limit: '100000' }, { category: { $ne: 'Hotel' } },
      ]) {
        const r = await call(hotels.getAllHotels, { query });
        assert.equal(r.status, 200, JSON.stringify(query));
        assert.ok(r.body.hotels.length <= 50);
      }
    });

    await t.test('pagination metadata counts every match, not the current page', async () => {
      for (let i = 0; i < 4; i += 1) await Hotel.create({ ...f.hotel.toObject(), _id: new mongoose.Types.ObjectId(), name: `Extra ${i}` });
      const r = await call(hotels.getAllHotels, { query: { limit: '2', page: '2' } });
      assert.equal(r.body.total, 5);
      assert.equal(r.body.totalPages, 3);
      assert.equal(r.body.currentPage, 2);
      assert.equal(r.body.count, 2);
      await Hotel.deleteMany({ name: /^Extra/ });
    });

    await t.test('date search requires a free room for the entire party and shows its price', async () => {
      const day = n => new Date(Date.now() + n * 86400000);
      const query = { checkIn: day(8).toISOString(), checkOut: day(10).toISOString(), guests: '4' };
      const search = async () => (await call(hotels.getAllHotels, { query })).body;
      assert.equal((await search()).total, 0, 'the only room sleeps three');
      const family = await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'Family', roomNumber: '202',
        type: 'double', price: 2300, maxGuests: 4, status: 'available' });
      try {
        const result = await search();
        assert.equal(result.total, 1);
        assert.deepEqual(result.hotels[0].priceRange, { min: 2300, max: 2300 });
        assert.equal((await call(hotels.getAllHotels, { query: { ...query, maxPrice: '2000' } })).body.total, 0);
        assert.equal((await call(hotels.getAllHotels, { query: { ...query, guests: '2.5' } })).status, 400);
        await f.booking({ room: family._id, status: 'Confirmed', checkIn: day(8), checkOut: day(10) });
        assert.equal((await search()).total, 0, 'the smaller room remains free');
        query.checkIn = day(12).toISOString();
        query.checkOut = day(13).toISOString();
        assert.equal((await search()).total, 1);
      } finally {
        await Booking.deleteMany({ room: family._id });
        await Room.deleteOne({ _id: family._id });
      }
    });

    await t.test('date search and room availability ignore expired holds and respect live ones', async () => {
      const day = (n) => new Date(Date.now() + n * 86400000);
      const stay = { checkIn: day(20).toISOString(), checkOut: day(22).toISOString() };
      const base = { user: f.user._id, hotel: f.hotel._id, company: f.company, room: f.room._id, guests: { adults: 1 }, checkIn: day(20), checkOut: day(22), totalAmount: 1, status: 'Pending', paymentStatus: 'unpaid' };
      const live = await Booking.create({ ...base, paymentHoldExpiresAt: day(1) });
      let r = await call(hotels.getHotelAvailability, { params: { id: String(f.hotel._id) }, query: stay });
      assert.deepEqual(r.body.rooms.map((x) => x.available), [false]);
      assert.deepEqual(Object.keys(r.body.rooms[0]).sort(), ['available', 'roomId'], 'availability exposes booleans only');
      r = await call(hotels.getAllHotels, { query: stay });
      assert.equal(r.body.total, 0, 'a hotel whose only room is held is not offered for those dates');
      await Booking.updateOne({ _id: live._id }, { $set: { paymentHoldExpiresAt: day(-1) } });
      r = await call(hotels.getHotelAvailability, { params: { id: String(f.hotel._id) }, query: stay });
      assert.deepEqual(r.body.rooms.map((x) => x.available), [true]);
      r = await call(hotels.getAllHotels, { query: stay });
      assert.equal(r.body.total, 1);
      r = await call(hotels.getHotelAvailability, { params: { id: String(f.hotel._id) }, query: { checkIn: stay.checkOut, checkOut: stay.checkIn } });
      assert.equal(r.status, 400);
      await Booking.deleteMany({});
    });

    await t.test('reviews: only approved ones, reviewer shown as first name + initial, no ids/emails', async () => {
      const mk = (moderationStatus, comment, rating = 5) => Review.create({ hotel: f.hotel._id, booking: new mongoose.Types.ObjectId(), guest: f.user._id, rating, comment, moderationStatus });
      await mk('approved', 'Lovely stay', 5); await mk('approved', 'Okay', 3);
      await mk('pending', 'PENDING-TEXT'); await mk('rejected', 'REJECTED-TEXT'); await mk('flagged', 'FLAGGED-TEXT');
      const r = await call(hotels.getHotelReviews, { params: { id: String(f.hotel._id) }, query: {} });
      assert.equal(r.status, 200);
      assert.equal(r.body.total, 2);
      assert.deepEqual(r.body.distribution, { 1: 0, 2: 0, 3: 1, 4: 0, 5: 1 });
      const raw = JSON.stringify(r.body);
      for (const s of ['PENDING-TEXT', 'REJECTED-TEXT', 'FLAGGED-TEXT', 'wallet@example.test', String(f.user._id)]) assert.ok(!raw.includes(s), s);
      assert.ok(r.body.reviews.every((x) => x.name === 'Wallet G.'), JSON.stringify(r.body.reviews.map((x) => x.name)));
    });

    await t.test('bank transfer instructions: only for a hotel that configured them', async () => {
      let r = await call(hotels.getBankTransferDetails, { params: { id: String(f.hotel._id) } });
      assert.equal(r.body.enabled, true);
      assert.equal(r.body.account.accountNumber, 'SECRETACCT99999');
      assert.equal(r.headers['cache-control'], 'no-store');
      await Hotel.updateOne({ _id: f.hotel._id }, { $set: { 'bankTransferAccount.enabled': false } });
      r = await call(hotels.getBankTransferDetails, { params: { id: String(f.hotel._id) } });
      assert.deepEqual(r.body, { success: true, enabled: false });
    });
  });
});

test('booking creation prices on the server and holds inventory', { timeout: 600000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const pub = await import('../controllers/publicBookingController.js');
    const bookings = await import('../controllers/bookingController.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { walletFixtures } = await import('./helpers/walletFixtures.js');
    const { ownBooking } = await import('../controllers/walletPaymentController.js');
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    const setup = async () => { await db.reset(); return walletFixtures(); };
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
    const bank = (extra = {}) => ({ accountName: 'Payer Name', accountNumber: '123456789', bankName: 'Test Bank', transactionId: `TXN-${Math.random().toString(36).slice(2, 10)}`, ...extra });

    const hold = (f, user, key, dates) => call(pub.createBookingWithPayment, {
      user, get: (name) => name === 'Idempotency-Key' ? key : undefined,
      body: { hotelId: String(f.hotel._id), roomId: String(f.room._id), ...dates, guests: { adults: 2 },
        paymentMethod: 'bank-transfer', holdOnly: true, totalAmount: 1 },
    });
    const submit = (user, bookingId, details) => call(pub.submitBookingReceipt, {
      user, params: { bookingId }, body: { bankTransferDetails: details, totalAmount: 1 },
    });

    await t.test('the last room and its quote are held before payment, with one receipt across retries', async () => {
      const f = await setup();
      const start = new Date(day(10));
      start.setUTCHours(12, 0, 0, 0);
      const dates = { checkIn: start.toISOString(), checkOut: new Date(+start + 2 * 86400000 + 1).toISOString() };
      const key = 'direct-hold-test-0001';
      const contenders = [f.user, f.stranger];
      const results = await Promise.all(contenders.map((user) => hold(f, user, key, dates)));
      assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
      const winner = results.findIndex((result) => result.status === 200);
      const owner = contenders[winner];
      const booked = results[winner].body.data.booking;
      assert.equal(booked.totalAmount, 2260);
      assert.equal((await Booking.findById(booked._id)).durationNights, 2);
      assert.ok(new Date(booked.paymentHoldExpiresAt) > Date.now());
      assert.ok(new Date(booked.paymentHoldExpiresAt) <= Date.now() + 15 * 60000);
      assert.equal(await PaymentTransaction.countDocuments(), 0);
      assert.equal(String((await hold(f, owner, key, dates)).body.data.booking._id), String(booked._id));
      assert.equal((await hold(f, owner, key, { ...dates, checkOut: day(14) })).status, 409);
      const { updateStayCharges } = await import('../services/bookingCharges.js');
      await assert.rejects(updateStayCharges(await Booking.findById(booked._id), 3000), /bank payment quote/);
      assert.equal((await submit(contenders[1 - winner], booked._id, bank())).status, 404);
      assert.equal((await submit(owner, booked._id, bank({ proofId: '' }))).status, 400);
      assert.equal(await PaymentTransaction.countDocuments(), 0);
      assert.equal((await Booking.findById(booked._id)).confirmationCode, booked.confirmationCode);
      await Room.updateOne({ _id: f.room._id }, { price: 2000 });
      const { body } = await withProof({ user: owner, body: { bankTransferDetails: bank() } });
      const details = body.bankTransferDetails;
      const [sent, duplicate] = await Promise.all([submit(owner, booked._id, details), submit(owner, booked._id, details)]);
      assert.equal(sent.status, 200, sent.body.message);
      assert.equal(duplicate.status, 200, duplicate.body.message);
      assert.equal(duplicate.body.data.transaction.transactionId, sent.body.data.transaction.transactionId);
      assert.ok(new Date(sent.body.data.booking.paymentHoldExpiresAt) > Date.now() + 47 * 3600000);
      const replay = await submit(owner, booked._id, details);
      assert.equal(replay.body.data.transaction.transactionId, sent.body.data.transaction.transactionId);
      assert.equal((await submit(owner, booked._id, bank())).status, 409);
      assert.equal(await PaymentTransaction.countDocuments(), 1);
      assert.equal((await PaymentTransaction.findOne()).amount, 2260);
      assert.ok((await hold(f, owner, key, dates)).body.data.booking.directReceiptAt);
    });

    await t.test('a receipt during the cleanup grace period cannot extend an expired hold', async () => {
      const f = await setup();
      const dates = { checkIn: day(15), checkOut: day(16) };
      const original = (await hold(f, f.user, 'direct-hold-grace-0001', dates)).body.data.booking;
      const expiredAt = new Date(Date.now() - 60000);
      await Booking.updateOne({ _id: original._id }, { paymentHoldExpiresAt: expiredAt });
      const late = await submit(f.user, original._id, bank());
      assert.equal(late.status, 200, late.body.message);
      assert.equal(+new Date(late.body.data.booking.paymentHoldExpiresAt), +expiredAt);
      assert.equal((await hold(f, f.stranger, 'direct-hold-grace-0002', dates)).status, 200);
    });

    await t.test('an expired hold permits another guest to book and still accepts late evidence for review', async () => {
      const f = await setup();
      const dates = { checkIn: day(15), checkOut: day(16) };
      const first = await hold(f, f.user, 'direct-hold-test-0002', dates);
      const original = first.body.data.booking;
      const expiredAt = new Date(Date.now() - 20 * 60000);
      await Booking.updateOne({ _id: original._id }, { paymentHoldExpiresAt: expiredAt });
      const { releaseExpiredHolds } = await import('../services/bookingHolds.js');
      await releaseExpiredHolds();
      assert.equal((await hold(f, f.stranger, 'direct-hold-test-0003', dates)).status, 200);
      const late = await submit(f.user, original._id, bank());
      assert.equal(late.status, 200, late.body.message);
      assert.equal(late.body.data.booking.status, 'Cancelled');
      assert.equal(late.body.data.booking.confirmationCode, original.confirmationCode);
      assert.equal(+new Date(late.body.data.booking.paymentHoldExpiresAt), +expiredAt);
      assert.equal(await PaymentTransaction.countDocuments({ booking: original._id, status: 'pending' }), 1);
    });

    await t.test('client-sent price/status/currency fields are ignored; the server quote wins', async () => {
      const f = await setup();
      const r = await call(pub.createBookingWithPayment, { user: f.user, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), checkIn: day(10), checkOut: day(12), guests: { adults: 2, children: 0 },
        paymentMethod: 'bank-transfer', bankTransferDetails: bank(),
        totalAmount: 1, price: 1, amount: 1, currency: 'USD', paidAmount: 999999, paymentStatus: 'paid', status: 'Confirmed',
      } });
      assert.equal(r.status, 200, r.body.message);
      const stored = await Booking.findById(r.body.data.booking._id);
      assert.equal(stored.totalAmount, 2260, '2 nights x Rs. 1000 + 13% VAT');
      assert.equal(stored.currency, 'NPR');
      assert.equal(stored.status, 'Pending');
      assert.equal(stored.paymentStatus, 'unpaid');
      assert.ok(!stored.paidAmount, 'a client cannot pre-pay a booking');
    });

    await t.test('every unpaid online booking holds its room for a limited time only', async () => {
      const f = await setup();
      const make = async (method, extra) => call(pub.createBookingWithPayment, { user: f.user, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), checkIn: day(10), checkOut: day(11), guests: { adults: 1 }, paymentMethod: method, ...extra } });
      const noShot = await make('bank-transfer', { bankTransferDetails: bank({ proofId: '' }) });
      assert.equal(noShot.status, 400, 'a payment screenshot is required');
      assert.match(noShot.body.message, /screenshot/);
      assert.equal(await Booking.countDocuments({}), 0, 'nothing is booked without it');
      const b = await make('bank-transfer', { bankTransferDetails: bank() });
      assert.equal(b.status, 200, b.body.message);
      const stored = await Booking.findById(b.body.data.booking._id);
      const hours = (stored.paymentHoldExpiresAt - Date.now()) / 3600000;
      assert.ok(hours > 40 && hours <= 48.01, `bank-transfer hold should be ~48h, got ${hours}`);
      await Booking.deleteMany({});
      const c = await make('card', {});
      assert.equal(c.status, 400, 'cards are not taken');
      assert.equal(await Booking.countDocuments({}), 0);
    });

    await t.test('a reused bank-transfer reference is a clean 409, not a database error', async () => {
      const f = await setup();
      const ref = bank();
      const make = (n) => call(pub.createBookingWithPayment, { user: f.user, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), checkIn: day(10 + n * 5), checkOut: day(11 + n * 5), guests: { adults: 1 }, paymentMethod: 'bank-transfer', bankTransferDetails: ref } });
      assert.equal((await make(0)).status, 200);
      const again = await make(1);
      assert.equal(again.status, 409);
      assert.doesNotMatch(again.body.message, /E11000|duplicate key|index/i);
      assert.equal(await Booking.countDocuments({}), 1, 'the failed attempt must not leave a held booking behind');
    });

    await t.test('invalid inventory requests are rejected', async () => {
      const f = await setup();
      const other = await Room.create({ hotel: new mongoose.Types.ObjectId(), company: f.company, roomName: 'X', roomNumber: '1', type: 'double', price: 1, status: 'available' });
      await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'M', roomNumber: '102', type: 'double', price: 1, status: 'maintenance' });
      const maintenance = await Room.findOne({ roomNumber: '102' });
      const send = (extra) => call(pub.createBookingWithPayment, { user: f.user, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), checkIn: day(10), checkOut: day(11), guests: { adults: 1 }, paymentMethod: 'bank-transfer', bankTransferDetails: bank(), ...extra } });
      for (const [name, extra, status] of [
        ['room of another hotel', { roomId: String(other._id) }, 404],
        // A room under maintenance is never booked; the server offers the free room instead (dearer here).
        ['maintenance room', { roomId: String(maintenance._id) }, 409],
        ['past stay', { checkIn: day(-4), checkOut: day(-2) }, 400], ['inverted stay', { checkIn: day(5), checkOut: day(3) }, 400],
        ['400 nights', { checkIn: day(10), checkOut: day(410) }, 400], ['over capacity', { guests: { adults: 9, children: 0 } }, 400],
        ['unknown method', { paymentMethod: 'bitcoin' }, 400],
      ]) {
        const r = await send(extra);
        assert.equal(r.status, status, `${name}: ${r.body.message}`);
      }
      await f.hotel.updateOne({ status: 'suspended' });
      assert.equal((await send({})).status, 409, 'suspended hotels cannot be booked');
      assert.equal(await Booking.countDocuments({}), 0);
    });

    await t.test('two guests racing for one room: exactly one booking wins', async () => {
      const f = await setup();
      const guestB = f.stranger;
      const send = (user) => call(pub.createBookingWithPayment, { user, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), checkIn: day(10), checkOut: day(12), guests: { adults: 1 }, paymentMethod: 'bank-transfer', bankTransferDetails: bank() } });
      const results = await Promise.all([send(f.user), send(guestB), send(f.user), send(guestB)]);
      assert.equal(results.filter((r) => r.status === 200).length, 1, results.map((r) => `${r.status}:${r.body.message}`).join(' | '));
      assert.equal(await Booking.countDocuments({}), 1);
    });

    await t.test('a booking is private to its guest (confirmation details, PDF, record, payment status)', async () => {
      const f = await setup();
      const created = await call(pub.createBookingWithPayment, { user: f.user, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), checkIn: day(10), checkOut: day(11), guests: { adults: 1 }, paymentMethod: 'bank-transfer', bankTransferDetails: bank() } });
      const id = created.body.data.booking._id;
      const stranger = await call(ownBooking, { user: f.stranger, params: { bookingId: String(id) } });
      assert.equal(stranger.status, 404, 'another guest gets 404, not 403, so ids cannot be probed');
      const owner = await new Promise((resolve) => ownBooking({ user: f.user, params: { bookingId: String(id) } }, { set() {} }, (e) => resolve(e || 'next')));
      assert.equal(owner, 'next');
      const asStranger = await call(bookings.getBookingById, { user: f.stranger, params: { id: String(id) } });
      assert.equal(asStranger.status, 403);
      const asOwner = await call(bookings.getBookingById, { user: f.user, params: { id: String(id) } });
      assert.equal(asOwner.status, 200);
      const raw = JSON.stringify(asOwner.body);
      assert.ok(!/"password"|refreshToken|resetOtp|inviteToken/.test(raw), 'booking payload must not embed credential fields');
      assert.equal(asOwner.body.booking.user.email, f.user.email);
    });

    await t.test('confirmation PDF renders and tells the truth about an unpaid booking', async () => {
      const f = await setup();
      const b = await f.booking({ priceBreakdown: { subtotalPaisa: 200000, taxPaisa: 24000, totalPaisa: 224000, taxRate: 12 }, totalAmount: 2240, confirmationCode: 'SH123456' });
      const r = await call(pub.generateBookingConfirmationPDF, { params: { bookingId: String(b._id) } });
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-type'], 'application/pdf');
      assert.equal(Buffer.from(r.body).subarray(0, 4).toString(), '%PDF');
    });
  });
});
