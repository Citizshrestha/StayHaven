import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Guests pay hotels directly: each hotel connects its own Khalti / eSewa
// merchant account, payments go into it, StayHaven bills its commission
// monthly, and the hotel returns refunds itself.

const PLATFORM_KHALTI = 'test_wallet_integration_key_never_real';
const HOTEL_KEY_A = 'hotel_alpha_khalti_secret_000000000001';
const HOTEL_KEY_B = 'hotel_alpha_khalti_secret_000000000002';
const HOTEL_ESEWA_SECRET = 'hotel-esewa-secret-01';

// Khalti sandbox stand-in that knows which merchant key owns each payment.
function installKhalti() {
  const original = global.fetch;
  const known = new Set([PLATFORM_KHALTI, HOTEL_KEY_A, HOTEL_KEY_B]);
  const payments = new Map();
  const calls = [];
  // What Khalti says about a payment: 'Completed', 'Pending', or 'down' (500).
  const state = { lookup: 'Completed', esewa: 'COMPLETE' };
  let n = 0;
  const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  global.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const key = String(init.headers?.Authorization || '').replace(/^Key /, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname, key, host: url.hostname });
    if (url.hostname === 'dev.khalti.com') {
      if (!known.has(key)) return reply(401, { detail: 'Invalid token.', status_code: 401 });
      if (url.pathname === '/api/v2/epayment/initiate/') {
        const pidx = `pidx-${++n}`;
        payments.set(pidx, { key, amount: body.amount, tx: `khalti-tx-${n}` });
        return reply(200, { pidx, payment_url: `https://test-pay.khalti.com/?pidx=${pidx}`, expires_at: new Date(Date.now() + 1800000).toISOString(), expires_in: 1800 });
      }
      if (url.pathname === '/api/v2/epayment/lookup/') {
        const p = payments.get(body.pidx);
        // A payment is visible only to the merchant it was made to.
        if (!p || p.key !== key) return reply(404, { error_key: 'validation_error', detail: 'Not found.' });
        if (state.lookup === 'down') return reply(503, { detail: 'Service unavailable' });
        return reply(200, { pidx: body.pidx, status: state.lookup, total_amount: p.amount, transaction_id: p.tx, fee: 0, refunded: false });
      }
    }
    if (url.hostname === 'rc.esewa.com.np') {
      const uuid = url.searchParams.get('transaction_uuid');
      if (state.esewa !== 'COMPLETE') return reply(200, { status: state.esewa, ref_id: null, transaction_uuid: uuid, product_code: url.searchParams.get('product_code'), total_amount: Number(url.searchParams.get('total_amount')) });
      return reply(200, { status: 'COMPLETE', ref_id: `esewa-${uuid}`, transaction_uuid: uuid, product_code: url.searchParams.get('product_code'), total_amount: Number(url.searchParams.get('total_amount')) });
    }
    throw new Error(`Blocked network call ${url.href}`);
  };
  return { calls, state, restore() { global.fetch = original; } };
}

test('guests pay hotels directly; StayHaven bills commission; hotels return refunds', { timeout: 600000 }, async (t) => {
  const oldAccess = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = randomUUID();
  t.after(() => {
    if (oldAccess === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = oldAccess;
  });
  await withEphemeralWalletDatabase(async (db) => {
    const khalti = installKhalti();
    try {
      const { walletFixtures } = await import('./helpers/walletFixtures.js');
      const vault = await import('../services/credentialVault.js');
      const accounts = await import('../services/hotelGatewayAccounts.js');
      const service = await import('../services/walletPaymentService.js');
      const settings = await import('../controllers/hotelPaymentSettingsController.js');
      const walletCtl = await import('../controllers/walletPaymentController.js');
      const pub = await import('../controllers/publicBookingController.js');
      const bookings = await import('../controllers/bookingController.js');
      const refunds = await import('../controllers/hotelRefundController.js');
      const scope = await import('../controllers/receptionScope.js');
      const billing = await import('../services/hotelBillingService.js');
      const { isCollectedByStayHaven } = await import('../services/platformFinance.js');
      const { HotelGatewayAccount } = await import('../models/hotelGatewayAccount.schema.js');
      const { WalletPaymentAttempt: Attempt } = await import('../models/walletPaymentAttempt.schema.js');
      const { Booking } = await import('../models/booking.schema.js');
      const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
      const { Refund } = await import('../models/refund.model.js');
      const { Notification } = await import('../models/notification.schema.js');
      const { User } = await import('../models/user.schema.js');
      const { Hotel } = await import('../models/hotel.schema.js');
      const { HotelBill } = await import('../models/hotelBill.schema.js');
      const { PlatformSettings } = await import('../models/platformSettings.model.js');
      await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

      const call = (handler, req) => new Promise((resolve, reject) => {
        const res = {
          statusCode: 200, headers: {},
          set(k, v) { this.headers[k] = v; return this; },
          status(code) { this.statusCode = code; return this; },
          json(body) { resolve({ status: this.statusCode, body }); return this; },
          redirect(code, url) { resolve({ status: code, url }); return this; },
        };
        Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, get: () => undefined, ip: '127.0.0.1', ...req }, res, (err) => {
          if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
          else reject(new Error('next() without error'));
        })).catch(reject);
      });
      const asDesk = async (user, handler, req) => {
        const full = { params: {}, query: {}, body: {}, headers: {}, get: () => undefined, ip: '127.0.0.1', user, ...req };
        let ok = false;
        const early = await new Promise((resolve) => {
          const res = { status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
          scope.attachReceptionScope(full, res, (err) => { if (err) throw err; ok = true; resolve(null); });
        });
        if (!ok) return early;
        return call(handler, full);
      };

      // A fresh world per scenario: one hotel without any online account yet.
      const fresh = async () => {
        await db.reset();
        const f = await walletFixtures();
        await HotelGatewayAccount.deleteMany({});
        const owner = await User.create({ fullname: 'Hotel Owner', username: `own-${randomUUID().slice(0, 6)}`, email: `own-${randomUUID().slice(0, 6)}@x.test`, password: 'isolated-tests-only', companyRole: 'owner', company: f.company });
        await Hotel.updateOne({ _id: f.hotel._id }, { $set: { owner: owner._id } });
        const desk = await User.create({ fullname: 'Desk', username: `desk-${randomUUID().slice(0, 6)}`, email: `desk-${randomUUID().slice(0, 6)}@x.test`, password: 'isolated-tests-only', companyRole: 'receptionist', company: f.company, assignedProperties: [f.hotel._id] });
        return { ...f, owner, desk };
      };
      const connect = (f, gateway, body, user = f.owner) => call(settings.connectOnlineAccount, { user, params: { id: String(f.hotel._id), gateway }, body });

      await t.test('keys are stored encrypted and only a working Khalti key is accepted', async () => {
        const f = await fresh();
        const sealed = vault.sealSecret('abc-secret-123');
        assert.notEqual(sealed.data, 'abc-secret-123');
        assert.equal(vault.openSecret(sealed), 'abc-secret-123');
        const saved = process.env.PAYMENT_CREDENTIALS_KEY;
        process.env.PAYMENT_CREDENTIALS_KEY = crypto.randomBytes(32).toString('hex');
        assert.throws(() => vault.openSecret(sealed), /different storage key/);
        process.env.PAYMENT_CREDENTIALS_KEY = '';
        assert.equal(vault.vaultReady(), false);
        assert.equal((await connect(f, 'khalti', { secretKey: HOTEL_KEY_A })).status, 503, 'no key storage, no connection');
        process.env.PAYMENT_CREDENTIALS_KEY = saved;

        assert.equal((await connect(f, 'khalti', { secretKey: 'hotel_unknown_key_9999999999999' })).status, 400, 'Khalti rejects the key');
        assert.equal((await connect(f, 'khalti', { secretKey: 'short' })).status, 400);
        assert.equal((await connect(f, 'paypal', { secretKey: HOTEL_KEY_A })).status, 400);
        assert.equal((await connect(f, 'esewa', { secretKey: HOTEL_ESEWA_SECRET, productCode: 'bad code!' })).status, 400);
        const desk = await connect(f, 'khalti', { secretKey: HOTEL_KEY_A }, f.desk);
        assert.equal(desk.status, 404, 'front desk staff cannot change where money goes');

        const ok = await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        assert.equal(ok.status, 200);
        assert.equal(ok.body.data.secretHint, '0001');
        assert.equal(ok.body.data.usable, true);
        assert.ok(!JSON.stringify(ok.body).includes(HOTEL_KEY_A), 'the key is never sent back');
        const raw = await mongoose.connection.collection('hotelgatewayaccounts').findOne({});
        assert.ok(!JSON.stringify(raw).includes(HOTEL_KEY_A), 'the key is not stored in plain text');
        const page = await call(settings.getPaymentSettings, { user: f.owner, params: { id: String(f.hotel._id) } });
        assert.equal(page.body.data.online.accounts[0].gateway, 'khalti');
        assert.ok(!JSON.stringify(page.body).includes(HOTEL_KEY_A));

        // Replacing keeps the old record (for payments already started), retired.
        assert.equal((await connect(f, 'khalti', { secretKey: HOTEL_KEY_B })).status, 200);
        assert.equal(await HotelGatewayAccount.countDocuments({ status: 'active' }), 1);
        assert.equal(await HotelGatewayAccount.countDocuments({ status: 'retired', retiredReason: 'replaced' }), 1);
        assert.equal((await call(settings.disconnectOnlineAccount, { user: f.owner, params: { id: String(f.hotel._id), gateway: 'khalti' } })).status, 200);
        assert.equal((await call(settings.disconnectOnlineAccount, { user: f.owner, params: { id: String(f.hotel._id), gateway: 'khalti' } })).status, 404);
      });

      await t.test('a guest pays the hotel\'s own Khalti account, never StayHaven\'s', async () => {
        const f = await fresh();
        // Not connected: the hotel does not offer Khalti and checkout refuses it.
        const cfg0 = await call(walletCtl.walletConfig, { query: { hotel: String(f.hotel._id) } });
        assert.equal(cfg0.body.data.khalti.enabled, false);
        assert.equal(cfg0.body.data.stripe, undefined, 'no card payments');
        await assert.rejects(service.createWalletBooking({ user: f.user, body: { ...f.body, paymentMethod: 'khalti' }, idempotencyKey: randomUUID() }), /does not take Khalti/);
        assert.equal(await Booking.countDocuments(), 0);

        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        const cfg = await call(walletCtl.walletConfig, { query: { hotel: String(f.hotel._id) } });
        assert.equal(cfg.body.data.khalti.enabled, true);
        assert.equal(cfg.body.data.esewa.enabled, false);
        assert.equal(cfg.body.data.paidTo, 'hotel');

        khalti.calls.length = 0;
        const res = await service.createWalletBooking({ user: f.user, body: { ...f.body, paymentMethod: 'khalti' }, idempotencyKey: randomUUID() });
        const attempt = await Attempt.findById(res.paymentAttemptId);
        assert.equal(attempt.collector, 'hotel');
        assert.ok(attempt.gatewayAccount);
        assert.deepEqual(khalti.calls.map((c) => c.key), [HOTEL_KEY_A], 'initiated with the hotel key');

        // The hotel changes its key while the guest is still paying: the payment
        // is still checked against the account it was made to.
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_B });
        const done = await service.reconcilePayment(attempt._id);
        assert.equal(done.status, 'succeeded');
        assert.equal(khalti.calls.at(-1).key, HOTEL_KEY_A);
        assert.ok(!khalti.calls.some((c) => c.key === PLATFORM_KHALTI && c.path.includes('initiate')), 'StayHaven\'s account was never used');
        const booking = await Booking.findById(attempt.targetId).lean();
        assert.equal(booking.paymentCollector, 'hotel');
        assert.equal(booking.status, 'Confirmed');
        assert.equal(isCollectedByStayHaven(booking), false);
        const capture = await PaymentTransaction.findOne({ booking: booking._id, type: 'capture' }).lean();
        assert.equal(capture.collectedBy, 'hotel');
        // The next payment uses the new key.
        khalti.calls.length = 0;
        const later = await service.initiateWalletTarget({ user: f.user, targetId: String((await f.order())._id), gateway: 'khalti', idempotencyKey: randomUUID() });
        assert.equal(later.requiresRedirect, true);
        assert.equal(khalti.calls[0].key, HOTEL_KEY_B);
      });

      await t.test('sandbox keys stop taking payments when StayHaven goes live', async () => {
        const f = await fresh();
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        process.env.KHALTI_ENV = 'production';
        process.env.SERVER_URL = 'https://api.example.test';
        process.env.CLIENT_URL = 'https://app.example.test';
        try {
          const page = await call(settings.getPaymentSettings, { user: f.owner, params: { id: String(f.hotel._id) } });
          const acc = page.body.data.online.accounts[0];
          assert.equal(acc.usable, false);
          assert.equal(acc.needsReconnect, true);
          await assert.rejects(accounts.accountForNewPayment(f.hotel._id, 'khalti'), /does not take Khalti/);
        } finally {
          process.env.KHALTI_ENV = 'sandbox';
          process.env.SERVER_URL = 'http://wallet-tests.invalid';
          process.env.CLIENT_URL = 'http://wallet-tests.invalid';
        }
      });

      await t.test('eSewa callbacks are verified with the hotel\'s own secret', async () => {
        const f = await fresh();
        const ok = await connect(f, 'esewa', { secretKey: HOTEL_ESEWA_SECRET, productCode: 'HOTELCODE1' });
        assert.equal(ok.status, 200);
        const res = await service.createWalletBooking({ user: f.user, body: { ...f.body, paymentMethod: 'esewa' }, idempotencyKey: randomUUID() });
        assert.equal(res.formData.product_code, 'HOTELCODE1', 'money goes to the hotel\'s eSewa merchant');
        const sign = (secret, data) => {
          const fields = 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names';
          const payload = { transaction_code: 'ESW123', status: 'COMPLETE', total_amount: res.formData.total_amount, transaction_uuid: res.formData.transaction_uuid, product_code: 'HOTELCODE1', signed_field_names: fields, ...data };
          payload.signature = crypto.createHmac('sha256', secret).update(fields.split(',').map((k) => `${k}=${payload[k]}`).join(',')).digest('base64');
          return Buffer.from(JSON.stringify(payload)).toString('base64');
        };
        // Signed with StayHaven's secret: not this hotel's account, so not trusted.
        const forged = await call(walletCtl.handleEsewaCallback, { query: { data: sign('wallet-integration-only') } });
        assert.equal(forged.status, 303);
        assert.match(forged.url, /status=invalid/);
        assert.equal((await Attempt.findById(res.paymentAttemptId)).status, 'pending');
        const real = await call(walletCtl.handleEsewaCallback, { query: { data: sign(HOTEL_ESEWA_SECRET) } });
        assert.equal(real.status, 303);
        assert.match(real.url, new RegExp(`attempt=${res.paymentAttemptId}`));
        assert.equal((await Attempt.findById(res.paymentAttemptId)).status, 'succeeded');
      });

      await t.test('cards are not taken: guests pay with Khalti, eSewa or bank transfer', async () => {
        const f = await fresh();
        const r = await call(pub.createBookingWithPayment, { user: f.user, body: { ...f.body, paymentMethod: 'card' } });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /Khalti, eSewa or bank transfer/);
        assert.equal(await Booking.countDocuments(), 0);
      });

      await t.test('a guest who gives up on a Khalti / eSewa checkout can book the same room again', async () => {
        const f = await fresh();
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        const hotels = await import('../controllers/hotelController.js');
        const { generateAccessToken } = await import('../utils/tokenUtils.js');
        const roomFree = async (headers = {}) => {
          const r = await call(hotels.getHotelAvailability, { params: { id: String(f.hotel._id) }, query: { checkIn: f.body.checkIn, checkOut: f.body.checkOut }, headers });
          return r.body.rooms.find((x) => x.roomId === String(f.room._id)).available;
        };
        try {
          // eSewa / Khalti never finished: the payment is still open there.
          khalti.state.lookup = 'Pending';
          const first = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          const firstAttempt = await Attempt.findById(first.paymentAttemptId);
          assert.equal(await roomFree(), false, 'everyone else still sees the room as taken');
          assert.equal(await roomFree({ authorization: `Bearer ${generateAccessToken(String(f.stranger._id))}` }), false);
          assert.equal(await roomFree({ authorization: `Bearer ${generateAccessToken(String(f.user._id))}` }), true, 'the guest who started it can try again');
          assert.equal(await roomFree({ authorization: 'Bearer not-a-token' }), false);
          await assert.rejects(service.createWalletBooking({ user: f.stranger, body: f.body, idempotencyKey: randomUUID() }), /No rooms are free/);

          // Moments later (a second tab, a double click) the hold is left alone.
          await assert.rejects(service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() }), (err) => err.code === 'OWN_CHECKOUT_OPEN');
          await Booking.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 5 * 60000) } });

          // Khalti cannot be reached: the old hold stays, nothing is thrown away.
          khalti.state.lookup = 'down';
          await assert.rejects(service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() }), /still being checked/);
          assert.equal((await Booking.findById(firstAttempt.targetId)).status, 'Pending');

          // Starting over releases the unpaid hold and books again.
          khalti.state.lookup = 'Pending';
          const second = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          assert.notEqual(second.paymentAttemptId, first.paymentAttemptId);
          const old = await Booking.findById(firstAttempt.targetId).lean();
          assert.equal(old.status, 'Cancelled');
          assert.equal(old.cancellationReason, 'Guest started a new checkout');
          assert.equal((await Attempt.findById(firstAttempt._id)).status, 'pending', 'the old payment is still watched');
          assert.equal(await Booking.countDocuments({ status: 'Pending', room: f.room._id }), 1);

          // The guest finishes paying in the OLD tab after all: the money is
          // not lost, it is flagged for review so it can be refunded.
          khalti.state.lookup = 'Completed';
          const late = await service.reconcilePayment(firstAttempt._id);
          assert.equal(late.status, 'review');
          assert.equal(late.reviewReason, 'target_no_longer_payable');

          // An earlier checkout that DID go through is never replaced: the
          // guest is told they already paid instead of paying twice.
          const secondAttempt = await Attempt.findById(second.paymentAttemptId);
          await Booking.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 5 * 60000) } });
          await assert.rejects(service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() }), /already paid/);
          assert.equal((await Booking.findById(secondAttempt.targetId)).status, 'Confirmed');
          assert.equal(await Booking.countDocuments({ status: { $in: ['Pending', 'Confirmed'] }, room: f.room._id }), 1);
        } finally {
          khalti.state.lookup = 'Completed';
        }
      });

      await t.test('the server picks a free room: never double-booked, never dearer than shown', async () => {
        const f = await fresh();
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        const { Room } = await import('../models/room.schema.js');
        const mk = (roomNumber, price, extra = {}) => Room.create({ hotel: f.hotel._id, company: f.company, roomName: `Room ${roomNumber}`, roomNumber, type: 'double', price, status: 'available', capacity: { adults: 2, children: 1 }, maxGuests: 3, ...extra });
        const twin = await mk('102', 1000);
        const cheaper = await mk('103', 900);
        const small = await mk('104', 800, { maxGuests: 1, capacity: { adults: 1, children: 0 } });
        const shut = await mk('105', 700, { status: 'maintenance' });
        const dear = await mk('106', 1500);
        khalti.state.lookup = 'Pending';
        try {
          const book = async (user) => {
            const r = await service.createWalletBooking({ user, body: f.body, idempotencyKey: randomUUID() });
            return Booking.findById((await Attempt.findById(r.paymentAttemptId)).targetId).lean();
          };
          // 1. The room the page showed, while it is free.
          const a = await book(f.user);
          assert.equal(String(a.room), String(f.room._id));
          // 2. It was taken meanwhile: another free room at the same price.
          const b = await book(f.stranger);
          assert.equal(String(b.room), String(twin._id));
          // ...then the cheaper one, charged its own (lower) price. Never the
          // one too small for 2 guests or the one under maintenance.
          const c = await book(f.stranger);
          assert.equal(String(c.room), String(cheaper._id));
          assert.ok(c.totalAmount < a.totalAmount);
          // 3. Only a dearer room left: refused with the new price, nothing booked.
          // (A third guest: the stranger's own holds could be released for them.)
          const third = await User.create({ fullname: 'Third Guest', username: `g3-${randomUUID().slice(0, 6)}`, email: `g3-${randomUUID().slice(0, 6)}@x.test`, password: 'isolated-tests-only' });
          const before = await Booking.countDocuments();
          await assert.rejects(service.createWalletBooking({ user: third, body: f.body, idempotencyKey: randomUUID() }), (err) => err.code === 'ROOM_PRICE_CHANGED' && /Rs 1,500/.test(err.message));
          assert.equal(await Booking.countDocuments(), before);
          // 4. Nothing free: refused.
          await Room.updateOne({ _id: dear._id }, { $set: { status: 'maintenance' } });
          await assert.rejects(service.createWalletBooking({ user: third, body: f.body, idempotencyKey: randomUUID() }), (err) => err.code === 'NO_ROOMS_FREE');
          // Two guests at the same moment never get the same room.
          await Booking.deleteMany({});
          await Room.updateMany({ _id: { $in: [twin._id, cheaper._id] } }, { $set: { status: 'maintenance' } });
          const settled = await Promise.allSettled([book(f.user), book(f.stranger)]);
          const won = settled.filter((r) => r.status === 'fulfilled');
          assert.equal(won.length, 1, 'one room, one booking');
          assert.equal(await Booking.countDocuments({ status: 'Pending' }), 1);
          assert.ok(small && shut);
        } finally {
          khalti.state.lookup = 'Completed';
        }
      });

      await t.test('a late payment moves to another free room instead of being refunded', async () => {
        const f = await fresh();
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        const { Room } = await import('../models/room.schema.js');
        khalti.state.lookup = 'Pending';
        try {
          const r = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          const attempt = await Attempt.findById(r.paymentAttemptId);
          // The hold runs out and someone else takes that room.
          await Booking.updateOne({ _id: attempt.targetId }, { $set: { paymentHoldExpiresAt: new Date(Date.now() - 1000) } });
          await f.booking({ user: f.stranger._id, status: 'Confirmed', paymentStatus: 'paid' });
          const spare = await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'Spare', roomNumber: '201', type: 'double', price: 1000, status: 'available', capacity: { adults: 2, children: 1 }, maxGuests: 3 });
          khalti.state.lookup = 'Completed';
          const done = await service.reconcilePayment(attempt._id);
          assert.equal(done.status, 'succeeded');
          const moved = await Booking.findById(attempt.targetId).lean();
          assert.equal(moved.status, 'Confirmed');
          assert.equal(String(moved.room), String(spare._id));

          // With no room left at all, it still goes to review for a refund.
          khalti.state.lookup = 'Pending';
          await Booking.deleteMany({});
          await Room.deleteOne({ _id: spare._id });
          const r2 = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          const a2 = await Attempt.findById(r2.paymentAttemptId);
          await Booking.updateOne({ _id: a2.targetId }, { $set: { paymentHoldExpiresAt: new Date(Date.now() - 1000) } });
          await f.booking({ user: f.stranger._id, status: 'Confirmed', paymentStatus: 'paid' });
          khalti.state.lookup = 'Completed';
          const flagged = await service.reconcilePayment(a2._id);
          assert.equal(flagged.status, 'review');
          assert.equal(flagged.reviewReason, 'room_unavailable_after_payment');
        } finally {
          khalti.state.lookup = 'Completed';
        }
      });

      await t.test('a guest\'s own unpaid hold is released only when the hotel has no other room', async () => {
        const f = await fresh();
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        const { Room } = await import('../models/room.schema.js');
        const second = await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'Second', roomNumber: '102', type: 'double', price: 1000, status: 'available', capacity: { adults: 2, children: 1 }, maxGuests: 3 });
        khalti.state.lookup = 'Pending';
        try {
          // A group booking paid in two checkouts: the first room is kept.
          const one = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          const two = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          const [b1, b2] = await Promise.all([one, two].map(async (r) => Booking.findById((await Attempt.findById(r.paymentAttemptId)).targetId).lean()));
          assert.equal(b1.status, 'Pending');
          assert.equal(b2.status, 'Pending');
          assert.equal(String(b2.room), String(second._id));
          // Hotel now full: a later try releases this guest's own unpaid holds.
          await Booking.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 5 * 60000) } });
          const three = await service.createWalletBooking({ user: f.user, body: f.body, idempotencyKey: randomUUID() });
          assert.ok(three.paymentAttemptId);
          assert.equal(await Booking.countDocuments({ status: 'Pending' }), 1);
        } finally {
          khalti.state.lookup = 'Completed';
        }
      });

      await t.test('an ambiguous eSewa result blocks a replacement checkout and alerts the desk', async () => {
        const f = await fresh();
        await connect(f, 'esewa', { secretKey: HOTEL_ESEWA_SECRET, productCode: 'HOTELCODE1' });
        const args = { user: f.user, body: { ...f.body, paymentMethod: 'esewa' }, idempotencyKey: randomUUID() };
        const first = await service.createWalletBooking(args);
        khalti.state.esewa = 'AMBIGUOUS';
        try {
          const retry = await service.createWalletBooking(args);
          assert.equal(retry.paymentAttemptId, first.paymentAttemptId);
          assert.equal(retry.requiresRedirect, false);
          assert.equal(retry.status, 'review');
          const attempt = await Attempt.findById(first.paymentAttemptId);
          assert.equal(attempt.activeTarget, 'booking:' + attempt.targetId);
          assert.equal(attempt.notificationPending, true);
          assert.equal(await Attempt.countDocuments(), 1);
          assert.equal(await PaymentTransaction.countDocuments(), 0);
        } finally {
          khalti.state.esewa = 'COMPLETE';
        }
      });

      await t.test('trying eSewa again starts a new checkout (eSewa refuses a form it has seen)', async () => {
        const f = await fresh();
        await connect(f, 'esewa', { secretKey: HOTEL_ESEWA_SECRET, productCode: 'HOTELCODE1' });
        const { Room } = await import('../models/room.schema.js');
        await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'Second', roomNumber: '102', type: 'double', price: 1000, status: 'available', capacity: { adults: 2, children: 1 }, maxGuests: 3 });
        const body = { ...f.body, paymentMethod: 'esewa' };
        const sameKey = randomUUID();
        khalti.state.esewa = 'NOT_FOUND';
        try {
          const first = await service.createWalletBooking({ user: f.user, body, idempotencyKey: sameKey });
          assert.equal(first.redirectType, 'form-post');
          // Same checkout key again (the page reuses it): a NEW eSewa form.
          const again = await service.createWalletBooking({ user: f.user, body, idempotencyKey: sameKey });
          assert.notEqual(again.paymentAttemptId, first.paymentAttemptId);
          assert.notEqual(again.formData.transaction_uuid, first.formData.transaction_uuid, 'eSewa never sees the same transaction twice');
          const old = await Attempt.findById(first.paymentAttemptId);
          const renewed = await Attempt.findById(again.paymentAttemptId);
          assert.equal(String(renewed.targetId), String(old.targetId), 'same booking: same room, same price');
          assert.equal(renewed.amountPaisa, old.amountPaisa);
          assert.equal(await Booking.countDocuments(), 1);
          assert.equal(old.status, 'pending', 'the earlier one is still watched');
          assert.equal(old.activeTarget, undefined);
          // The guest finishes the EARLIER eSewa payment after all: it confirms the booking.
          khalti.state.esewa = 'COMPLETE';
          assert.equal((await service.reconcilePayment(old._id)).status, 'succeeded');
          assert.equal((await Booking.findById(old.targetId)).status, 'Confirmed');
          // Trying once more shows the outcome instead of opening a third payment;
          // the second payment, if made too, is flagged for a refund.
          const shown = await service.createWalletBooking({ user: f.user, body, idempotencyKey: sameKey });
          assert.equal(shown.paymentAttemptId, again.paymentAttemptId);
          assert.equal((await Attempt.findById(again.paymentAttemptId)).status, 'review');
          assert.equal(await Booking.countDocuments(), 1);
        } finally {
          khalti.state.esewa = 'COMPLETE';
        }
      });

      await t.test('commission bill: hotel-collected stays and late cancellations, not StayHaven-collected ones', async () => {
        const f = await fresh();
        await PlatformSettings.updateOne({ _id: 'singleton' }, { $set: { globalCommissionRate: 15 } }, { upsert: true });
        const month = new Date(Date.UTC(2026, 9, 10)); // October 2026
        const base = { user: f.user._id, hotel: f.hotel._id, company: f.company, room: f.room._id, bookingSource: 'web', currency: 'NPR', guestInfo: { name: 'G', email: 'g@x.test', phone: '1' }, guests: { adults: 1 },
          priceBreakdown: { subtotalPaisa: 200000, taxPaisa: 26000, totalPaisa: 226000, taxRate: 13 }, totalAmount: 2260, checkIn: new Date(month.getTime() - 2 * 86400000), checkOut: month };
        const own = await Booking.create({ ...base, status: 'Checked-Out', paymentStatus: 'paid', paymentMethod: 'khalti', paymentCollector: 'hotel', confirmationCode: 'SH-OWN' });
        await Booking.create({ ...base, status: 'Checked-Out', paymentStatus: 'paid', paymentMethod: 'khalti', confirmationCode: 'SH-OLD' }); // before hotels had accounts: StayHaven collected
        const late = await Booking.create({ ...base, status: 'Cancelled', paymentStatus: 'paid', paymentMethod: 'esewa', paymentCollector: 'hotel', cancelledAt: month, confirmationCode: 'SH-LATE' });
        const early = await Booking.create({ ...base, status: 'Cancelled', paymentStatus: 'paid', paymentMethod: 'esewa', paymentCollector: 'hotel', cancelledAt: month, confirmationCode: 'SH-EARLY' });
        await Refund.create({ booking: late._id, hotel: f.hotel._id, guest: f.user._id, amount: 1130, reason: 'guest_request', payer: 'hotel' }); // 50% back
        await Refund.create({ booking: early._id, hotel: f.hotel._id, guest: f.user._id, amount: 2260, reason: 'guest_request', payer: 'hotel' }); // all back
        const deposit = await Booking.create({ ...base, status: 'Cancelled', paymentStatus: 'partial', paidAmount: 565,
          paymentMethod: 'bank-transfer', cancelledAt: month, confirmationCode: 'SH-DEPOSIT' });
        const estimate = await billing.estimateWebsiteCommission(f.hotel._id, month);
        assert.deepEqual(estimate.unbilled, { count: 3, roomAmount: 3500, amount: 525 }, 'full stay, half retained, and a retained quarter deposit');
        await billing.generateBills('2026-10', { now: new Date(Date.UTC(2026, 10, 1, 3)), hotelId: f.hotel._id });
        const bill = await HotelBill.findOne({ hotel: f.hotel._id, periodKey: '2026-10' }).lean();
        const refs = bill.lines.map((l) => l.reference).sort();
        assert.deepEqual(refs, ['SH-DEPOSIT', 'SH-LATE', 'SH-OWN']);
        const stay = bill.lines.find((l) => l.reference === 'SH-OWN');
        assert.equal(stay.kind, 'stay');
        assert.equal(stay.commissionPaisa, 30000, '15% of Rs 2,000 room price');
        const lateLine = bill.lines.find((l) => l.reference === 'SH-LATE');
        assert.equal(lateLine.kind, 'late_cancellation');
        assert.equal(lateLine.keptPaisa, 113000);
        assert.equal(lateLine.roomChargePaisa, 100000);
        assert.equal(lateLine.commissionPaisa, 15000, 'commission only on the half the hotel kept');
        assert.equal(bill.lines.find((l) => String(l.booking) === String(deposit._id)).commissionPaisa, 7500);
        assert.equal(bill.vatPaisa, Math.round((52500 * 13) / 100));
        assert.deepEqual((await billing.estimateWebsiteCommission(f.hotel._id, month)).unbilled, { count: 0, roomAmount: 0, amount: 0 });
        assert.ok(own);
      });

      await t.test('hotel refund pages cover tied dates and keep totals scoped to the full queue', async () => {
        const f = await fresh();
        const date = new Date();
        const row = { booking: new mongoose.Types.ObjectId(), hotel: f.hotel._id, guest: f.user._id,
          reason: 'guest_request', amount: 12.25, payer: 'hotel', requestedAt: date };
        const open = await Refund.insertMany(Array.from({ length: 51 }, () => ({ ...row })));
        const done = await Refund.insertMany(Array.from({ length: 3 }, () => ({ ...row, status: 'processed', processedAt: date })));
        await Refund.create({ ...row, hotel: new mongoose.Types.ObjectId() }, { ...row, payer: 'stayhaven' });
        const list = async query => (await asDesk(f.desk, refunds.listHotelRefunds, { query })).body;
        const first = await list({});
        const second = await list({ page: '2' });
        assert.equal(first.data.length, 50);
        assert.deepEqual(second.data.map(r => r.id), [open[50].id]);
        assert.deepEqual(first.data.map(r => r.id), open.slice(0, 50).map(r => r.id));
        assert.equal(second.page, 2);
        assert.equal(second.total, 51);
        assert.deepEqual(second.summary, { toReturnCount: 51, toReturnAmount: 624.75 });
        const returned = await list({ status: 'done', page: '2', limit: '2' });
        assert.equal(returned.total, 3);
        assert.deepEqual(returned.data.map(r => r.id), [done[0].id]);
        assert.deepEqual(returned.summary, second.summary);
        await Refund.updateOne({ _id: open[50]._id }, { status: 'processed', processedAt: date });
        const back = await list({ page: '2' });
        assert.equal(back.page, 1);
        assert.equal(back.data.length, 50);
      });

      await t.test('the hotel returns refunds for money it received', async () => {
        const f = await fresh();
        await connect(f, 'khalti', { secretKey: HOTEL_KEY_A });
        const res = await service.createWalletBooking({ user: f.user, body: { ...f.body, paymentMethod: 'khalti' }, idempotencyKey: randomUUID() });
        await service.reconcilePayment(res.paymentAttemptId);
        const attempt = await Attempt.findById(res.paymentAttemptId);
        const booking = await Booking.findById(attempt.targetId);
        assert.equal(booking.paymentCollector, 'hotel');

        const cancelled = await call(bookings.cancelBooking, { user: f.user, params: { id: String(booking._id) }, body: { reason: 'Plans changed' } });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.refund.amount, 2260, 'cancelled 30 days ahead: full refund');
        assert.equal(cancelled.body.refund.payer, 'hotel');
        const refund = await Refund.findOne({ booking: booking._id }).lean();
        assert.equal(refund.payer, 'hotel');
        const notices = await Notification.find({ title: /Refund to send/ }).lean();
        assert.deepEqual(notices.map((n) => String(n.user)).sort(), [String(f.owner._id), String(f.desk._id)].sort(), 'front desk and owner are told to send it back');

        const list = await asDesk(f.desk, refunds.listHotelRefunds, {});
        assert.equal(list.status, 200);
        assert.equal(list.body.summary.toReturnCount, 1);
        assert.equal(list.body.data[0].status, 'to_return');
        assert.equal(list.body.data[0].booking.reference, booking.confirmationCode);

        assert.equal((await asDesk(f.desk, refunds.markRefundReturned, { params: { id: String(refund._id) }, body: { method: 'khalti' } })).status, 400, 'reference required');
        assert.equal((await asDesk(f.desk, refunds.markRefundReturned, { params: { id: String(refund._id) }, body: { method: 'paypal', reference: 'X123' } })).status, 400);
        const done = await asDesk(f.desk, refunds.markRefundReturned, { params: { id: String(refund._id) }, body: { method: 'khalti', reference: 'KH-REF-778' } });
        assert.equal(done.status, 200);
        assert.equal(done.body.data.status, 'returned');
        assert.equal((await asDesk(f.desk, refunds.markRefundReturned, { params: { id: String(refund._id) }, body: { method: 'cash' } })).status, 409, 'only once');
        const tx = await PaymentTransaction.findOne({ booking: booking._id, type: 'refund' }).lean();
        assert.equal(tx.amount, 2260);
        assert.equal(tx.collectedBy, 'hotel');
        assert.equal(tx.status, 'refunded');
        assert.equal((await Booking.findById(booking._id)).paymentStatus, 'refunded');
        assert.ok(await Notification.exists({ user: f.user._id, title: 'Your refund has been sent' }));

        // Another company's desk can't see or mark it.
        const otherCompany = new mongoose.Types.ObjectId();
        const stranger = await User.create({ fullname: 'Other Desk', username: `od-${randomUUID().slice(0, 6)}`, email: `od-${randomUUID().slice(0, 6)}@x.test`, password: 'isolated-tests-only', companyRole: 'owner', company: otherCompany });
        const foreignHotel = await Hotel.create({ company: otherCompany, owner: stranger._id, name: 'Other', description: 'x', category: 'Hotel', starRating: 3, location: { city: 'K', address: 'x' }, contact: { phone: '1', email: 'o@x.test' }, images: ['https://x.invalid/a.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
        assert.ok(foreignHotel);
        const theirs = await asDesk(stranger, refunds.listHotelRefunds, { query: { status: 'done' } });
        assert.equal(theirs.body.data.length, 0);
      });
    } finally {
      khalti.restore();
    }
  });
});
