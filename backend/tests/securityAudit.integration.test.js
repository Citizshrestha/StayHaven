import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Security audit, 26 Nov 2026: signing out ends the 24-hour access token, and a
// manager only reaches the hotels they are assigned to.
test('security audit fixes', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const previous = { a: process.env.JWT_ACCESS_SECRET, r: process.env.JWT_REFRESH_SECRET };
    process.env.JWT_ACCESS_SECRET = 'security-audit-tests-only';
    process.env.JWT_REFRESH_SECRET = 'security-audit-refresh-tests-only';

    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { RevokedToken } = await import('../models/revokedToken.schema.js');
    const auth = await import('../controllers/authController.js');
    const staff = await import('../controllers/staffController.js');
    const { protect } = await import('../middleware/authMiddleware.js');
    const { authenticateSocket } = await import('../config/socketSecurity.js');
    const { revokeAccessToken } = await import('../utils/tokenRevocation.js');
    const { generateAccessToken } = await import('../utils/tokenUtils.js');
    const { assertDiningAccess } = await import('../controllers/diningController.js');
    const { resolveHotelId } = await import('../services/waiterScope.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req = {}) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, cookies: {},
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
        cookie(name, value) { this.cookies[name] = value; return this; },
        set() { return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, cookies: {}, method: 'GET', get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.status || 500, body: { message: err.message } });
        else resolve('next');
      })).catch(reject);
    });
    const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

    try {
      await t.test('signing out ends the access token everywhere', async () => {
        await db.reset();
        await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
        const [guestRole, waiterRole] = await Promise.all(['guest', 'waiter'].map((name) => Role.create({ name, description: name })));
        const guest = await User.create({ fullname: 'Sign Out Guest', username: 'signout', email: 'signout@sec.test', password: 'Valid-Pass-123!', role: guestRole._id, accountStatus: 'active' });
        const waiter = await User.create({ fullname: 'Sign Out Waiter', username: 'signoutw', email: 'signoutw@sec.test', password: 'Valid-Pass-123!', role: waiterRole._id, companyRole: 'waiter', accountStatus: 'active' });

        for (const [who, logout] of [[guest, auth.logoutUser], [waiter, staff.staffLogout]]) {
          const token = generateAccessToken(who._id);
          const other = generateAccessToken(who._id); // e.g. another device
          assert.equal(await call(protect, bearer(token)), 'next', 'works before signing out');
          const out = await call(logout, bearer(token));
          assert.equal(out.status, 200);
          const after = await call(protect, bearer(token));
          assert.equal(after.status, 401, `${who.username}: the signed-out token is refused`);
          assert.match(after.body.message, /Session ended/);
          await assert.rejects(authenticateSocket({ handshake: { auth: { token } } }), /Session ended/, 'and by the live connection');
          // A token signed in a different second stays valid; one with the same
          // payload is the same token, so only compare when they differ.
          if (other !== token) assert.equal(await call(protect, bearer(other)), 'next', 'other sessions keep working');
        }

        // Only genuine, unexpired access tokens are recorded.
        const before = await RevokedToken.countDocuments();
        assert.equal(await revokeAccessToken('not-a-token'), false);
        assert.equal(await revokeAccessToken(`${generateAccessToken(guest._id)}x`), false, 'a tampered token is ignored');
        assert.equal(await RevokedToken.countDocuments(), before);
        const stored = await RevokedToken.findOne().lean();
        assert.match(stored.tokenHash, /^[a-f0-9]{64}$/, 'only a hash is kept');
        assert.ok(stored.expiresAt > new Date(), 'kept until the token would have expired');

        // Signing out with no token at all still works.
        assert.equal((await call(auth.logoutUser, {})).status, 200);
      });

      await t.test('managers only reach their assigned hotels', async () => {
        await db.reset();
        const company = new mongoose.Types.ObjectId();
        const owner = new mongoose.Types.ObjectId();
        const base = { description: 'A test hotel for the audit.', category: 'Hotel', starRating: 3, owner, company,
          location: { city: 'Kathmandu', address: 'Thamel' }, contact: { phone: '9800000000', email: 'h@sec.test' },
          images: ['https://sec.invalid/h.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true };
        const mine = await Hotel.create({ ...base, name: 'Assigned Hotel' });
        const sibling = await Hotel.create({ ...base, name: 'Sibling Hotel' });
        const person = (role) => ({ _id: new mongoose.Types.ObjectId(), role: { name: role }, companyRole: role, company, assignedProperties: [mine._id] });
        const manager = person('manager');

        // Restaurant billing (tabs, discounts, voids, refunds)
        assert.equal(String((await assertDiningAccess({ user: manager }, String(mine._id)))._id), String(mine._id));
        await assert.rejects(assertDiningAccess({ user: manager }, String(sibling._id)), (e) => e.status === 403 || e.statusCode === 403);
        // Waiter calls, table assignments, messaging
        assert.equal(await resolveHotelId({ user: manager }, String(mine._id)), String(mine._id));
        await assert.rejects(resolveHotelId({ user: manager }, String(sibling._id)), (e) => e.status === 403);

        // Owners still work across their company; other staff stay assigned-only.
        const companyOwner = { _id: owner, role: { name: 'owner' }, companyRole: 'owner', company, assignedProperties: [] };
        assert.ok(await assertDiningAccess({ user: companyOwner }, String(sibling._id)));
        assert.equal(await resolveHotelId({ user: companyOwner }, String(sibling._id)), String(sibling._id));
        await assert.rejects(assertDiningAccess({ user: person('hoteladmin') }, String(sibling._id)), (e) => e.status === 403 || e.statusCode === 403);
      });
    } finally {
      process.env.JWT_ACCESS_SECRET = previous.a;
      process.env.JWT_REFRESH_SECRET = previous.r;
    }
  });
});
