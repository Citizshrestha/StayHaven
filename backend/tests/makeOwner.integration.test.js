import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Superadmin "Make hotel owner": one step creates the company profile and gives
// the Owner role, so the person can be picked as owner when adding a hotel.
test('make an account a hotel owner', { timeout: 300000 }, async (t) => {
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
    const details = (over = {}) => ({ businessName: 'Sycon Hotels', phone: '+977 9800000001', street: 'Lakeside Road', city: 'Pokhara', state: 'Gandaki', ...over });

    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      const superRole = await Role.create({ name: 'superadmin' });
      await Role.create({ name: 'owner' });
      const guestRole = await Role.create({ name: 'guest' });
      const superadmin = await User.create({ fullname: 'Super', username: 'super', email: 'super@sh.test', password: 'isolated-tests-only', role: superRole._id });
      superadmin.role = superRole;
      const guest = await User.create({ fullname: 'Sycon Stha', username: 'sycon', email: 'sycon@sh.test', password: 'isolated-tests-only', role: guestRole._id });
      const make = (id, body, user = superadmin) => call(admin.makeOwner, { user, params: { id: String(id) }, body });
      await run({ superadmin, guest, superRole, make });
    });

    await scenario('a guest becomes an owner with a company, and old sessions end', async ({ guest, make }) => {
      const res = await make(guest._id, details());
      assert.equal(res.status, 200, res.body.message);
      const u = await User.findById(guest._id).populate('role', 'name');
      assert.equal(u.role.name, 'owner');
      assert.equal(u.companyRole, 'owner');
      const company = await Company.findById(u.company).lean();
      assert.equal(company.name, 'Sycon Hotels');
      assert.equal(String(company.owner), String(guest._id));
      assert.equal(company.contact.email, 'sycon@sh.test');
      assert.equal(company.address.country, 'Nepal', 'defaults to Nepal');
      assert.ok(u.passwordChangedAt, 'sessions revoked');
    });

    await scenario('bad details are refused and nothing is created', async ({ guest, make }) => {
      for (const over of [{ businessName: ' ' }, { phone: 'abc' }, { phone: '12' }, { city: '' }, { street: '' }, { state: '' }, { businessName: { $ne: '' } }]) {
        assert.equal((await make(guest._id, details(over))).status, 400, JSON.stringify(over));
      }
      assert.equal(await Company.countDocuments(), 0);
      assert.equal((await User.findById(guest._id).populate('role', 'name')).role.name, 'guest');
    });

    await scenario('edge cases: already an owner, duplicate name, superadmins, self, unknown, non-superadmin caller', async ({ superadmin, guest, make }) => {
      assert.equal((await make(guest._id, details())).status, 200);
      assert.equal((await make(guest._id, details({ businessName: 'Other' }))).status, 409, 'already in a company');

      const other = await User.create({ fullname: 'Ram', username: 'ram', email: 'ram@sh.test', password: 'isolated-tests-only' });
      assert.equal((await make(other._id, details({ businessName: 'sycon hotels' }))).status, 409, 'duplicate name, any case');
      assert.equal((await make(superadmin._id, details({ businessName: 'Mine' }))).status, 400, 'not your own account');

      const superRole = await Role.findOne({ name: 'superadmin' });
      const super2 = await User.create({ fullname: 'S2', username: 's2', email: 's2@sh.test', password: 'isolated-tests-only', role: superRole._id });
      assert.equal((await make(super2._id, details({ businessName: 'S2 Hotels' }))).status, 400, 'superadmins cannot be owners');
      assert.equal((await make(new mongoose.Types.ObjectId(), details({ businessName: 'Ghost' }))).status, 404);
      assert.equal((await make('nope', details())).status, 400);

      const ownerRole = await Role.findOne({ name: 'owner' });
      const notSuper = { _id: new mongoose.Types.ObjectId(), role: ownerRole };
      assert.equal((await make(other._id, details({ businessName: 'Ram Hotels' }), notSuper)).status, 403);
      assert.equal(await Company.countDocuments(), 1);
    });
  });
});
