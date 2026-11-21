import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Brevo stands in for api.brevo.com so the setup emails can be read.
const startFakeBrevo = async () => {
  const seen = [];
  let refuse = false;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (refuse) { res.statusCode = 500; return res.end('{}'); }
      seen.push(JSON.parse(raw || '{}'));
      return res.end(JSON.stringify({ messageId: '<m@brevo.test>' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, seen, setRefuse: (v) => { refuse = v; }, url: `http://127.0.0.1:${server.address().port}/v3` };
};

// Superadmin: list deleted accounts, restore one, and add a guest or Hotel Owner.
test('restore deleted users and add users', { timeout: 300000 }, async (t) => {
  const fake = await startFakeBrevo();
  const sent = fake.seen;
  const saved = { ...process.env };
  Object.assign(process.env, { FRONTEND_URL: 'https://stayhaven.test', SENDER_EMAIL: 'StayHaven <no-reply@stayhaven.test>', BREVO_API_KEY: 'good-key', BREVO_API_URL: fake.url });
  t.after(() => {
    fake.server.close();
    for (const k of ['FRONTEND_URL', 'SENDER_EMAIL', 'BREVO_API_KEY', 'BREVO_API_URL']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
  await withEphemeralWalletDatabase(async (db) => {
    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const admin = await import('../controllers/adminController.js');
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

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

    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      const superRole = await Role.create({ name: 'superadmin' });
      await Role.create({ name: 'owner' });
      const guestRole = await Role.create({ name: 'guest' });
      const superadmin = await User.create({ fullname: 'Super', username: 'super', email: 'super@sh.test', password: 'isolated-tests-only', role: superRole._id });
      superadmin.role = superRole;
      const guest = await User.create({ fullname: 'Sycon Stha', username: 'sycon', email: 'sycon@sh.test', password: 'isolated-tests-only', role: guestRole._id });
      await run({ superadmin, guest, guestRole });
    });

    await scenario('a deleted account is listed in the Deleted tab and can be restored', async ({ superadmin, guest }) => {
      const del = await call(admin.deleteUser, { user: superadmin, params: { id: String(guest._id) } });
      assert.equal(del.status, 200);

      const live = await call(admin.getAdminUsers, { user: superadmin, query: {} });
      assert.equal(live.body.users.length, 0, 'not in the normal list');
      const deleted = await call(admin.getAdminUsers, { user: superadmin, query: { deleted: 'true' } });
      assert.equal(deleted.body.users.length, 1);
      assert.equal(deleted.body.users[0].email, 'sycon@sh.test');
      assert.equal(deleted.body.stats.deleted, 1);

      const restore = (id, user = superadmin) => call(admin.restoreUser, { user, params: { id: String(id) } });
      const ok = await restore(guest._id);
      assert.equal(ok.status, 200, ok.body.message);
      const u = await User.findById(guest._id).populate('role', 'name');
      assert.equal(u.isDeleted, false);
      assert.equal(u.isActive, true);
      assert.equal(u.deletedAt, null);
      assert.equal(u.role.name, 'guest', 'same role as before');
      assert.ok(await u.matchPassword('isolated-tests-only'), 'same password as before');

      assert.equal((await restore(guest._id)).status, 404, 'not deleted any more');
      assert.equal((await restore('nope')).status, 400);
      assert.equal((await restore(new mongoose.Types.ObjectId())).status, 404);
      const back = await call(admin.getAdminUsers, { user: superadmin, query: {} });
      assert.equal(back.body.users.length, 1, 'back in the normal list');
    });

    await scenario('only a superadmin can restore or add users', async ({ guest }) => {
      const plain = { _id: new mongoose.Types.ObjectId(), role: { name: 'guest' } };
      assert.equal((await call(admin.restoreUser, { user: plain, params: { id: String(guest._id) } })).status, 403);
      assert.equal((await call(admin.createUser, { user: plain, body: { role: 'guest', fullname: 'X Y', email: 'x@y.test' } })).status, 403);
    });

    await scenario('add a guest: account created, password unknown, setup email sent', async ({ superadmin }) => {
      sent.length = 0;
      const res = await call(admin.createUser, { user: superadmin, body: { role: 'guest', fullname: ' Mina  Rai ', email: ' Mina.Rai@Example.COM ', contact: '+977 9801234567' } });
      assert.equal(res.status, 201, res.body.message);
      assert.equal(res.body.emailSent, true);
      const u = await User.findOne({ email: 'mina.rai@example.com' }).populate('role', 'name');
      assert.ok(u, 'email stored lower-case');
      assert.equal(u.role.name, 'guest');
      assert.equal(u.fullname, 'Mina  Rai');
      assert.equal(u.username, 'mina.rai');
      assert.equal(String(u.createdBy), String(superadmin._id));
      assert.equal(u.isDeleted, false);
      assert.equal(await u.matchPassword(''), false);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].to[0].email, 'mina.rai@example.com');
      assert.match(JSON.stringify(sent[0]), /stayhaven\.test\/forgot-password\?email=mina\.rai%40example\.com/);
      assert.ok(!/"password"|passwordHash|"hash"/i.test(JSON.stringify(res.body)), 'no password field in the response');

      // A second person with the same local part gets a different username.
      const other = await call(admin.createUser, { user: superadmin, body: { role: 'guest', fullname: 'Mina Two', email: 'mina.rai@other.test' } });
      assert.equal(other.status, 201);
      const u2 = await User.findOne({ email: 'mina.rai@other.test' });
      assert.notEqual(u2.username, 'mina.rai');
    });

    await scenario('add a Hotel Owner: company created and linked', async ({ superadmin }) => {
      sent.length = 0;
      const body = { role: 'owner', fullname: 'Ram Thapa', email: 'ram@lakeview.test', businessName: 'Lakeview Hospitality', phone: '+977 9800000011', street: 'Lakeside', city: 'Pokhara', state: 'Gandaki' };
      const res = await call(admin.createUser, { user: superadmin, body });
      assert.equal(res.status, 201, res.body.message);
      const u = await User.findOne({ email: 'ram@lakeview.test' }).populate('role', 'name');
      assert.equal(u.role.name, 'owner');
      assert.equal(u.companyRole, 'owner');
      const company = await Company.findById(u.company).lean();
      assert.equal(company.name, 'Lakeview Hospitality');
      assert.equal(String(company.owner), String(u._id));
      assert.match(JSON.stringify(sent[0]), /stayhaven\.test\/staff\/forgot-password/);

      const dupName = await call(admin.createUser, { user: superadmin, body: { ...body, email: 'other@lakeview.test', businessName: 'lakeview hospitality' } });
      assert.equal(dupName.status, 409);
      assert.equal(await User.countDocuments({ email: 'other@lakeview.test' }), 0, 'no half-made owner');
      assert.equal(await Company.countDocuments(), 1);
    });

    await scenario('bad input and duplicates are refused', async ({ superadmin, guest }) => {
      const make = (body) => call(admin.createUser, { user: superadmin, body });
      const base = { role: 'guest', fullname: 'Good Name', email: 'good@example.com' };
      for (const bad of [{ role: 'superadmin' }, { role: undefined }, { fullname: 'A' }, { fullname: { $ne: '' } }, { email: 'nope' }, { email: '' }, { email: { $ne: '' } }, { contact: 'abc' }, { role: 'owner' }]) {
        assert.equal((await make({ ...base, ...bad })).status, 400, JSON.stringify(bad));
      }
      assert.equal(await User.countDocuments(), 2, 'nothing created by the bad requests');

      const dup = await make({ ...base, email: guest.email });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.code, undefined);

      // An email held by a deleted account points to Restore instead.
      await call(admin.deleteUser, { user: superadmin, params: { id: String(guest._id) } });
      const deleted = await make({ ...base, email: guest.email });
      assert.equal(deleted.status, 409);
      assert.equal(deleted.body.code, 'USER_DELETED');
      assert.equal(String(deleted.body.userId), String(guest._id));
    });

    await scenario('the account is still created when the email cannot be sent', async ({ superadmin }) => {
      fake.setRefuse(true);
      try {
        const res = await call(admin.createUser, { user: superadmin, body: { role: 'guest', fullname: 'No Mail', email: 'nomail@example.com' } });
        assert.equal(res.status, 201);
        assert.equal(res.body.emailSent, false);
        assert.match(res.body.message, /could not be sent/);
        assert.ok(await User.exists({ email: 'nomail@example.com' }));
      } finally {
        fake.setRefuse(false);
      }
    });
  });
});
