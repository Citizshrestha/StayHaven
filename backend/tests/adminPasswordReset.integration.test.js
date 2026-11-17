import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Superadmin "Reset password" really emails the user, and says so only when
// the email was handed to the mail server. Nothing secret reaches the admin.
test('superadmin password reset against an owned ephemeral replica set', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    process.env.FRONTEND_URL = 'https://stayhaven.example.test';
    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { transporter } = await import('../config/nodemailer.js');
    const admin = await import('../controllers/adminController.js');
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

    const sent = [];
    let failMail = false;
    const originalSend = transporter.sendMail.bind(transporter);
    transporter.sendMail = async (options) => {
      if (failMail) throw new Error('SMTP unavailable');
      sent.push(options);
      return { messageId: `test-${sent.length}` };
    };

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      handler({ params: {}, query: {}, body: {}, headers: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || 500, body: { message: err.message } });
        else reject(new Error('next() called without error'));
      });
    });

    try {
      const scenario = (name, run) => t.test(name, async () => {
        await db.reset();
        sent.length = 0;
        failMail = false;
        const superRole = await Role.create({ name: 'superadmin' });
        const superadmin = await User.create({ fullname: 'Super', username: 'super', email: 'super@x.test', password: 'isolated-tests-only', role: superRole._id });
        superadmin.role = superRole;
        const guest = await User.create({ fullname: 'Maya Tamang', username: 'maya', email: 'maya@x.test', password: 'isolated-tests-only' });
        const waiter = await User.create({ fullname: 'Wendy', username: 'wendy', email: 'wendy@x.test', password: 'isolated-tests-only', companyRole: 'waiter', company: new mongoose.Types.ObjectId() });
        await run({ superadmin, guest, waiter });
      });

      await scenario('a guest gets a link to the guest reset page; no code is stored or returned', async ({ superadmin, guest }) => {
        const res = await call(admin.resetUserPassword, { user: superadmin, params: { id: String(guest._id) } });
        assert.equal(res.status, 200, res.body.message);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, 'maya@x.test');
        assert.match(sent[0].text, /https:\/\/stayhaven\.example\.test\/forgot-password\?email=maya%40x\.test/);
        assert.equal(JSON.stringify(res.body).includes('otp'), false);
        const stored = await User.findById(guest._id).select('+resetOtp');
        assert.equal(stored.resetOtp ?? '', '', 'no admin-side code is stored for guests');
      });

      await scenario('staff get the one-hour reset link with a hashed token', async ({ superadmin, waiter }) => {
        const res = await call(admin.resetUserPassword, { user: superadmin, params: { id: String(waiter._id) } });
        assert.equal(res.status, 200, res.body.message);
        assert.equal(sent.length, 1);
        const token = sent[0].html.match(/\/staff\/reset-password\/([A-Za-z0-9]+)/)?.[1];
        assert.ok(token, 'the email carries a reset link');
        const stored = await User.findById(waiter._id).select('+resetOtp +resetOtpExpireAt');
        assert.ok(stored.resetOtp && stored.resetOtp !== token, 'only a hash of the token is stored');
        assert.ok(stored.resetOtpExpireAt > new Date());
      });

      await scenario('a failed email is reported as a failure, not as sent', async ({ superadmin, guest }) => {
        failMail = true;
        const res = await call(admin.resetUserPassword, { user: superadmin, params: { id: String(guest._id) } });
        assert.equal(res.status, 502);
        assert.match(res.body.message, /could not be sent/);
      });
    } finally {
      transporter.sendMail = originalSend;
    }
  });
});
