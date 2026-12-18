import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { TOTP } from 'otpauth';
import { OAuth2Client } from 'google-auth-library';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('privileged staff verify an authenticator before session issuance', { timeout: 300000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    process.env.JWT_ACCESS_SECRET = randomBytes(32).toString('hex');
    process.env.JWT_REFRESH_SECRET = randomBytes(32).toString('hex');
    process.env.STAFF_MFA_KEY = randomBytes(32).toString('hex');
    process.env.GOOGLE_CLIENT_ID = 'fixture';
    const { transporter } = await import('../config/nodemailer.js');
    const staff = await import('../controllers/staffController.js');
    await import('../models/company.schema.js');
    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { generateAccessToken, generateRefreshToken } = await import('../utils/tokenUtils.js');
    const { protect } = await import('../middleware/authMiddleware.js');
    const { requiresStaffMfa } = await import('../utils/staffMfaPolicy.js');
    const { authenticateSocket } = await import('../config/socketSecurity.js');
    for (const companyRole of ['owner', 'superadmin', 'hoteladmin', 'admin']) assert.ok(requiresStaffMfa({ companyRole }));
    assert.ok(!requiresStaffMfa({ companyRole: 'receptionist' }));
    const role = await Role.create({ name: 'superadmin' });
    const credentials = { email: 'test-admin@example.test', password: 'Testing-only-123!' };
    const user = await User.create({ ...credentials, username: 'mfa-test', fullname: 'Test Admin', role: role._id, accountStatus: 'active' });
    const call = async (fn, body, cookies = {}, headers = {}) => {
      const out = { status: 200, cookies: {} };
      const res = {
        status(n) { out.status = n; return this; },
        cookie(k, v) { out.cookies[k] = v; return this; },
        json(data) { out.data = data; return this; },
      };
      await fn({ body, cookies, headers, ip: '192.0.2.1', method: 'POST' }, res, err => {
        if (err) throw err;
        out.allowed = true;
      });
      return out;
    };
    const login = () => call(staff.staffLogin, credentials);
    const verify = (token, code) => call(staff.verifyStaffMfa, { token, code });
    const access = token => call(protect, {}, {}, { authorization: 'Bearer ' + token });
    const socket = token => authenticateSocket({ handshake: { auth: { token } } });
    const prior = generateAccessToken(user._id);
    const oldRefresh = generateRefreshToken(user._id);
    await User.updateOne({ _id: user._id }, { refreshToken: oldRefresh });
    assert.equal((await access(prior)).status, 401);
    assert.equal((await call(staff.refreshAccessToken, {}, { refreshToken: oldRefresh })).status, 401);
    await assert.rejects(socket(prior), /Two-step/);
    let emailCode;
    const send = transporter.sendMail;
    const google = OAuth2Client.prototype.verifyIdToken;
    transporter.sendMail = async msg => {
      emailCode = msg.text.match(/\d{6}/)[0];
      return { messageId: 'local' };
    };
    OAuth2Client.prototype.verifyIdToken = async () => ({
      getPayload: () => ({ email: user.email, email_verified: true, sub: 'fixture' }),
    });
    try {
      const first = await login();
      assert.equal(first.status, 202);
      assert.equal(first.data.mfa.stage, 'email');
      assert.ok(!first.data.accessToken && !first.data.mfa.secret);
      assert.deepEqual(first.cookies, {});
      const emailToken = first.data.mfa.token;
      assert.equal((await verify(emailToken, 'invalid')).status, 400);
      const setup = await verify(emailToken, emailCode);
      assert.equal((await verify(emailToken, emailCode)).status, 400);
      assert.deepEqual(setup.cookies, {});
      const { secret, qr, token, codes } = setup.data.mfa;
      assert.ok(qr.startsWith('data:image/png'));
      const gen = new TOTP({ secret });
      const code = gen.generate();
      const result = await verify(token, code);
      assert.equal(result.status, 200);
      assert.equal((await access(result.data.accessToken)).allowed, true);
      await socket(result.data.accessToken);
      const refreshed = await call(staff.refreshAccessToken, {}, result.cookies);
      assert.equal((await access(refreshed.data.accessToken)).allowed, true);
      const stored = JSON.stringify(await mongoose.model('StaffFactor').findById(user._id));
      assert.ok(!stored.includes(secret) && !stored.includes(codes[0]));
      const again = await call(staff.staffGoogleLogin, { credential: 'fixture' });
      assert.equal(again.data.mfa.stage, 'verify');
      assert.deepEqual(again.cookies, {});
      assert.equal((await verify(again.data.mfa.token, code)).status, 400);
      const fresh = gen.generate({ timestamp: Date.now() + 30000 });
      const pair = await Promise.all([verify(again.data.mfa.token, fresh), verify(again.data.mfa.token, fresh)]);
      assert.deepEqual(pair.map(x => x.status).sort(), [200, 400]);
      const backup = (await login()).data.mfa.token;
      assert.equal((await verify(backup, codes[0])).status, 200);
      const next = (await login()).data.mfa.token;
      assert.equal((await verify(next, codes[0])).status, 400);
      for (let i = 0; i < 4; i++) await verify(next, 'invalid');
      assert.equal((await verify(next, codes[1])).status, 400);
      const stale = (await login()).data.mfa.token;
      await User.updateOne({ _id: user._id }, { passwordChangedAt: new Date() });
      assert.equal((await verify(stale, codes[1])).status, 400);
    } finally {
      transporter.sendMail = send;
      OAuth2Client.prototype.verifyIdToken = google;
      delete process.env.STAFF_MFA_KEY;
    }
  });
});
