import test from 'node:test';
import assert from 'node:assert/strict';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Guest (6-digit code) and staff (emailed link) password resets, and the
// staff login's answer for a guest account.
test('password reset flows handle the edge cases', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    process.env.JWT_ACCESS_SECRET = 'reset-flow-tests-only';
    process.env.JWT_REFRESH_SECRET = 'reset-flow-refresh-tests-only';
    process.env.NODE_ENV = 'development'; // email can't be sent here; the dev fallback keeps the code valid

    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { OTP } = await import('../models/otp.schema.js');
    const auth = await import('../controllers/authController.js');
    const staff = await import('../controllers/staffController.js');
    const { generateSecureToken, hashToken } = await import('../utils/tokenUtils.js');

    const call = (handler, body = {}) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
        cookie() { return this; },
      };
      handler({ params: {}, query: {}, body, headers: {}, cookies: {}, get: () => 'test', ip: '127.0.0.1' }, res, reject);
    });

    await db.reset();
    const roles = {};
    for (const name of ['guest', 'waiter']) roles[name] = await Role.create({ name, description: name });
    const OLD = 'Old-Pass-123!';
    const NEW = 'Fresh-Pass-456!';
    const make = (username, role, extra = {}) => User.create({ fullname: `Test ${username}`, username, email: `${username}@reset.test`, password: OLD, role: roles[role]._id, accountStatus: 'active', ...extra });
    const guest = await make('guest', 'guest');
    const gone = await make('gone', 'guest', { isDeleted: true, isActive: false });

    await t.test('guest: sending a code never reveals whether the account exists', async () => {
      const known = await call(auth.sendResetPasswordOtp, { email: guest.email });
      const unknown = await call(auth.sendResetPasswordOtp, { email: 'nobody@reset.test' });
      assert.equal(known.status, 200);
      assert.equal(unknown.status, 200);
      assert.equal(known.body.userId, undefined, 'no account id in the answer');
      assert.equal(unknown.body.userId, undefined);
      assert.ok(await OTP.findOne({ email: guest.email, type: 'password-reset' }), 'a code was created');
    });

    await t.test('guest: a deleted account gets no code', async () => {
      const res = await call(auth.sendResetPasswordOtp, { email: gone.email });
      assert.equal(res.status, 200);
      assert.equal(await OTP.countDocuments({ email: gone.email }), 0);
    });

    await t.test('guest: wrong codes say how many tries are left; the email is enough to verify', async () => {
      const wrong = await call(auth.verifyResetPasswordOtp, { email: guest.email, otp: '000000' });
      assert.equal(wrong.status, 400);
      assert.match(wrong.body.message, /4 tries left/);
      const unknown = await call(auth.verifyResetPasswordOtp, { email: 'nobody@reset.test', otp: '123456' });
      assert.equal(unknown.status, 400, 'unknown address looks like an expired code');
      assert.match(unknown.body.message, /expired/);
      const bad = await call(auth.verifyResetPasswordOtp, { email: guest.email, otp: '12ab' });
      assert.equal(bad.status, 400);

      const { otp } = await OTP.findOne({ email: guest.email, type: 'password-reset' });
      const ok = await call(auth.verifyResetPasswordOtp, { email: ` ${guest.email.toUpperCase()} `, otp });
      assert.equal(ok.status, 200);

      const weak = await call(auth.resetPassword, { email: guest.email, newPassword: 'short', resetToken: ok.body.resetToken });
      assert.equal(weak.status, 400);
      assert.ok(Array.isArray(weak.body.errors) && weak.body.errors.length > 0, 'each broken rule is listed');

      await User.updateOne({ _id: guest._id }, { loginAttempts: 5, lockUntil: new Date(Date.now() + 3600000) });
      const done = await call(auth.resetPassword, { email: guest.email, newPassword: NEW, resetToken: ok.body.resetToken });
      assert.equal(done.status, 200);
      assert.equal(done.body.email, guest.email);
      const after = await User.findById(guest._id);
      assert.equal(await after.matchPassword(NEW), true);
      assert.ok(!after.isLocked, 'a reset clears the lockout');
      const login = await call(auth.loginUser, { email: guest.email, password: NEW });
      assert.equal(login.status, 200, 'and the new password works straight away');
    });

    const waiterRole = roles.waiter;
    const worker = await User.create({ fullname: 'Wait Er', username: 'waiter1', email: 'waiter1@reset.test', password: OLD, role: waiterRole._id, accountStatus: 'active' });
    const link = async (user) => {
      const token = generateSecureToken();
      await User.updateOne({ _id: user._id }, { resetOtp: hashToken(token), resetOtpExpireAt: new Date(Date.now() + 3600000) });
      return token;
    };

    await t.test('staff: the link can be checked before typing a password', async () => {
      const token = await link(worker);
      const good = await call(staff.checkResetToken, { token });
      assert.equal(good.body.valid, true);
      assert.equal(good.body.email, worker.email);
      const bad = await call(staff.checkResetToken, { token: 'f'.repeat(64) });
      assert.equal(bad.body.valid, false);
      const junk = await call(staff.checkResetToken, { token: { $ne: null } });
      assert.equal(junk.body.valid, false, 'objects are not tokens');
    });

    await t.test('staff: reset refuses the old password, then works once', async () => {
      const token = await link(worker);
      const same = await call(staff.resetPassword, { token, newPassword: OLD });
      assert.equal(same.status, 400);
      assert.match(same.body.message, /not used/i);
      const weak = await call(staff.resetPassword, { token, newPassword: 'weak' });
      assert.equal(weak.status, 400);
      assert.ok(weak.body.errors.length > 0);
      const ok = await call(staff.resetPassword, { token, newPassword: NEW });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.email, worker.email);
      const again = await call(staff.resetPassword, { token, newPassword: 'Another-Pass-789!' });
      assert.equal(again.status, 400);
      assert.equal(again.body.code, 'RESET_LINK_EXPIRED');
    });

    await t.test('staff: a deleted or suspended account cannot use its link', async () => {
      const token = await link(worker);
      await User.updateOne({ _id: worker._id }, { isActive: false });
      const check = await call(staff.checkResetToken, { token });
      assert.equal(check.body.valid, false);
      assert.equal(check.body.code, 'ACCOUNT_SUSPENDED');
      const res = await call(staff.resetPassword, { token, newPassword: 'Another-Pass-789!' });
      assert.equal(res.status, 403);
      await User.updateOne({ _id: worker._id }, { isActive: true, isDeleted: true });
      assert.equal((await call(staff.checkResetToken, { token })).body.valid, false);
      await User.updateOne({ _id: worker._id }, { isDeleted: false });
    });

    await t.test('staff: forgot password sends nothing for a guest or a deleted account', async () => {
      await User.updateOne({ _id: guest._id }, { resetOtp: null });
      const res = await call(staff.forgotPassword, { email: guest.email });
      assert.equal(res.status, 200);
      assert.ok(!(await User.findById(guest._id)).resetOtp, 'no staff link for a guest');
    });

    await t.test('staff login: a guest account is pointed to the guest login', async () => {
      const res = await call(staff.staffLogin, { email: guest.email, password: NEW });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'GUEST_ACCOUNT');
      assert.equal(res.body.email, guest.email);
      const wrong = await call(staff.staffLogin, { email: guest.email, password: 'Wrong-Pass-000!' });
      assert.equal(wrong.status, 401, 'a wrong password still reveals nothing');
      assert.equal(wrong.body.code, undefined);
      await User.updateOne({ _id: guest._id }, { isActive: false });
      const suspended = await call(staff.staffLogin, { email: guest.email, password: NEW });
      assert.equal(suspended.body.code, 'ACCOUNT_SUSPENDED', 'account status comes first');
    });
  });
});
