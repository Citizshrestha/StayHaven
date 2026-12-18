import test from 'node:test';
import assert from 'node:assert/strict';
import { OAuth2Client } from 'google-auth-library';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// The guest login (password and Google) turns staff accounts away with a message
// that says where to sign in. Guests, and the staff login itself, are unaffected.
test('guest login refuses staff accounts and points them to the staff login', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    process.env.JWT_ACCESS_SECRET = 'guest-login-staff-tests-only';
    process.env.JWT_REFRESH_SECRET = 'guest-login-staff-refresh-tests-only';
    process.env.GOOGLE_CLIENT_ID = 'test-client';

    // Google "verifies" a token whose text is the email address.
    const realVerify = OAuth2Client.prototype.verifyIdToken;
    OAuth2Client.prototype.verifyIdToken = async ({ idToken }) => ({
      getPayload: () => ({ email: idToken, email_verified: true, name: 'Test', sub: `sub-${idToken}`, picture: 'https://example.com/p.png' }),
    });

    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const auth = await import('../controllers/authController.js');
    const staff = await import('../controllers/staffController.js');

    const call = (handler, req = {}) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, cookies: {},
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body, cookies: this.cookies }); return this; },
        cookie(name, value) { this.cookies[name] = value; return this; },
      };
      handler({ params: {}, query: {}, body: {}, headers: {}, cookies: {}, method: 'POST', get: () => 'test', ip: '127.0.0.1', ...req }, res, reject);
    });

    const PASSWORD = 'Valid-Pass-123!';
    try {
      await db.reset();
      const roles = {};
      for (const name of ['guest', 'chief', 'superadmin', 'owner']) roles[name] = await Role.create({ name, description: name });
      const make = (username, role, extra = {}) => User.create({
        fullname: `Test ${username}`, username, email: `${username}@stay.test`, password: PASSWORD,
        role: roles[role]._id, accountStatus: 'active', ...extra,
      });
      const guest = await make('guest1', 'guest');
      const chef = await make('chef1', 'chief');
      const boss = await make('boss', 'superadmin');
      const owner = await make('owner1', 'owner');

      await t.test('a guest signs in as before, by password and by Google', async () => {
        const pw = await call(auth.loginUser, { body: { email: guest.email, password: PASSWORD } });
        assert.equal(pw.status, 200);
        assert.equal(pw.body.role, 'guest');
        const g = await call(auth.googleLogin, { body: { credential: guest.email } });
        assert.equal(g.status, 200);
        assert.equal(g.body.role, 'guest');
      });

      await t.test('staff are turned away from the guest password login', async () => {
        for (const who of [chef, boss, owner]) {
          const res = await call(auth.loginUser, { body: { email: who.email, password: PASSWORD } });
          assert.equal(res.status, 403, who.username);
          assert.equal(res.body.code, 'STAFF_ACCOUNT');
          assert.match(res.body.message, /staff account/i);
          assert.match(res.body.message, /staff login page/i);
          assert.equal(res.body.accessToken, undefined, 'no token is issued');
          assert.equal(res.cookies.refreshToken, undefined, 'no session cookie is set');
        }
        const after = await User.findById(chef._id);
        assert.ok(!after.refreshToken, 'no session was started');
      });

      await t.test('a wrong password still reveals nothing about the account', async () => {
        const res = await call(auth.loginUser, { body: { email: chef.email, password: 'Wrong-Pass-123!' } });
        assert.equal(res.status, 401);
        assert.equal(res.body.code, undefined);
      });

      await t.test('staff are turned away from Google sign-in too', async () => {
        for (const who of [chef, owner]) {
          const res = await call(auth.googleLogin, { body: { credential: who.email } });
          assert.equal(res.status, 403, who.username);
          assert.equal(res.body.code, 'STAFF_ACCOUNT');
          assert.equal(res.body.email, who.email, 'the staff login can be pre-filled');
          assert.equal(res.body.accessToken, undefined);
        }
        const after = await User.findById(chef._id);
        assert.notEqual(after.profilePicture, 'https://example.com/p.png', 'the account was not touched');
      });

      await t.test('a suspended staff account hears about the suspension first', async () => {
        await User.updateOne({ _id: chef._id }, { isActive: false });
        const res = await call(auth.loginUser, { body: { email: chef.email, password: PASSWORD } });
        assert.equal(res.status, 403);
        assert.equal(res.body.code, 'ACCOUNT_SUSPENDED');
        await User.updateOne({ _id: chef._id }, { isActive: true });
      });

      await t.test('one source cannot lock a staff account across networks or login routes', async () => {
        const signIn = (ip, password = PASSWORD, handler = staff.staffLogin) =>
          call(handler, { ip, body: { email: boss.email, password } });
        for (let i = 0; i < 6; i++) {
          assert.equal((await signIn('192.0.2.5', 'incorrect', i % 2 ? staff.staffLogin : auth.loginUser)).status, 401);
        }
        assert.equal((await signIn('192.0.2.5')).status, 423);
        assert.equal((await signIn('198.51.100.9')).status, 200);
        assert.equal((await signIn('192.0.2.5')).status, 423);
        assert.equal((await User.findById(boss._id)).isLocked, false);
        const { Notification } = await import('../models/notification.schema.js');
        assert.equal(await Notification.countDocuments({ user: boss._id, type: 'account' }), 1);
        const unlock = user => call(staff.unlockStaffLogin, { user, params: { userId: String(boss._id) } });
        assert.equal((await unlock(chef)).status, 403);
        assert.equal((await unlock(await User.findById(boss._id).populate('role'))).status, 200);
        assert.equal((await signIn('192.0.2.5')).status, 200);
      });

      await t.test('the staff login still works for staff', async () => {
        const res = await call(staff.staffLogin, { body: { email: boss.email, password: PASSWORD } });
        assert.equal(res.status, 200);
        assert.equal(res.body.success, true);
      });
    } finally {
      OAuth2Client.prototype.verifyIdToken = realVerify;
    }
  });
});
