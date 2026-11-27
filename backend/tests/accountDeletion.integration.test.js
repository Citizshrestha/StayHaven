import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A deleted or suspended account is told why (not just "session expired" or a
// silent bounce to the login page), and anyone can delete their own account.
test('deleted, suspended and self-deleted accounts', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const previousAccess = process.env.JWT_ACCESS_SECRET;
    const previousRefresh = process.env.JWT_REFRESH_SECRET;
    process.env.JWT_ACCESS_SECRET = 'account-deletion-tests-only';
    process.env.JWT_REFRESH_SECRET = 'account-deletion-refresh-tests-only';

    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const auth = await import('../controllers/authController.js');
    const staff = await import('../controllers/staffController.js');
    const admin = await import('../controllers/adminController.js');
    const { protect } = await import('../middleware/authMiddleware.js');
    const { generateAccessToken, generateRefreshToken } = await import('../utils/tokenUtils.js');

    // Runs a handler or middleware; resolves with the response, or 'next' when it passes the request on.
    const call = (handler, req = {}) => new Promise((resolve) => {
      const res = {
        statusCode: 200, cookies: {},
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body, cookies: this.cookies }); return this; },
        cookie(name, value) { this.cookies[name] = value; return this; },
      };
      handler({ params: {}, query: {}, body: {}, headers: {}, cookies: {}, method: 'GET', get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.status || 500, body: { message: err.message } });
        else resolve('next');
      });
    }).catch((err) => { throw err; });
    const asUser = (user) => ({ headers: { authorization: `Bearer ${generateAccessToken(user._id)}` } });

    const PASSWORD = 'Valid-Pass-123!';
    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      const [guestRole, superRole, ownerRole] = await Promise.all(
        ['guest', 'superadmin', 'owner'].map((name) => Role.create({ name, description: name })),
      );
      const make = (username, extra = {}) => User.create({
        fullname: `Test ${username}`, username, email: `${username}@acct.test`, password: PASSWORD,
        role: guestRole._id, accountStatus: 'active', ...extra,
      });
      const superadmin = await make('boss', { role: superRole._id });
      await run({ make, superadmin, guestRole, superRole, ownerRole });
    });

    try {
      await scenario('deleted by the StayHaven Admin: every path says so', async ({ make, superadmin }) => {
        const guest = await make('guest1');
        const refreshToken = generateRefreshToken(guest._id);
        await User.updateOne({ _id: guest._id }, { refreshToken });
        const oldSession = asUser(guest);

        const del = await call(admin.deleteUser, { params: { id: String(guest._id) }, user: { _id: superadmin._id, role: { name: 'superadmin' } } });
        assert.equal(del.status, 200);

        const me = await call(protect, oldSession);
        assert.equal(me.status, 403, 'old session is refused even though the deletion revoked it');
        assert.equal(me.body.code, 'ACCOUNT_DELETED');
        assert.match(me.body.message, /deleted by the StayHaven Admin/);

        const refreshed = await call(auth.refreshAccessToken, { cookies: { refreshToken } });
        assert.equal(refreshed.status, 403);
        assert.equal(refreshed.body.code, 'ACCOUNT_DELETED');
        const staffRefreshed = await call(staff.refreshAccessToken, { cookies: { refreshToken } });
        assert.equal(staffRefreshed.status, 403);
        assert.equal(staffRefreshed.body.code, 'ACCOUNT_DELETED');

        const login = await call(auth.loginUser, { body: { email: guest.email, password: PASSWORD } });
        assert.equal(login.status, 403);
        assert.equal(login.body.code, 'ACCOUNT_DELETED');
        const wrongPassword = await call(auth.loginUser, { body: { email: guest.email, password: 'Wrong-Pass-123!' } });
        assert.equal(wrongPassword.status, 401, 'without the right password nothing about the account is revealed');
        assert.equal(wrongPassword.body.code, undefined);
      });

      await scenario('suspended by the admin vs deactivated by the hotel', async ({ make }) => {
        const suspended = await make('suspended', { isActive: false });
        const res = await call(protect, asUser(suspended));
        assert.equal(res.body.code, 'ACCOUNT_SUSPENDED');
        assert.match(res.body.message, /suspended by the StayHaven Admin/);

        const removed = await make('removed', { isActive: false, accountStatus: 'deactivated' });
        const res2 = await call(protect, asUser(removed));
        assert.equal(res2.body.code, 'ACCOUNT_DEACTIVATED');
        assert.match(res2.body.message, /hotel's management/);

        const fine = await make('fine');
        assert.equal(await call(protect, asUser(fine)), 'next', 'active accounts pass');
      });

      await scenario('anyone can delete their own account', async ({ make }) => {
        const guest = await make('leaver');
        const req = (body) => ({ ...asUser(guest), user: guest, body, method: 'DELETE' });

        assert.equal((await call(auth.deleteMyAccount, req({ password: PASSWORD }))).status, 400, 'must type DELETE');
        const wrong = await call(auth.deleteMyAccount, req({ password: 'nope', confirm: 'DELETE' }));
        assert.equal(wrong.status, 401);
        assert.equal((await User.findById(guest._id)).isDeleted, false);

        const ok = await call(auth.deleteMyAccount, req({ password: PASSWORD, confirm: 'DELETE' }));
        assert.equal(ok.status, 200);
        assert.equal(ok.cookies.refreshToken, '', 'refresh cookie is cleared');
        const after = await User.findById(guest._id);
        assert.equal(after.isDeleted, true);
        assert.equal(after.isActive, false);
        assert.equal(String(after.deletedBy), String(guest._id));
        assert.equal(after.refreshToken, null);

        const me = await call(protect, asUser(guest));
        assert.equal(me.body.code, 'ACCOUNT_DELETED');
        assert.match(me.body.message, /You deleted this account/);
        assert.equal((await call(auth.deleteMyAccount, req({ password: PASSWORD, confirm: 'DELETE' }))).status, 404);
      });

      await scenario('after deleting their own account the person can sign up again by themselves', async ({ make, superadmin }) => {
        const { Booking } = await import('../models/booking.schema.js');
        const guest = await make('comeback');
        await Booking.create({
          user: guest._id, hotel: new mongoose.Types.ObjectId(), room: new mongoose.Types.ObjectId(),
          checkIn: new Date('2020-01-01'), checkOut: new Date('2020-01-03'), status: 'Checked-Out', totalAmount: 1000,
          company: new mongoose.Types.ObjectId(), guests: { adults: 1 },
        });
        const body = { password: PASSWORD, confirm: 'DELETE' };
        assert.equal((await call(auth.deleteMyAccount, { ...asUser(guest), user: guest, body })).status, 200);

        const old = await User.findById(guest._id);
        assert.equal(old.isDeleted, true);
        assert.equal(old.deletedEmail, 'comeback@acct.test', 'the original email is kept on the record');
        assert.notEqual(old.email, 'comeback@acct.test', 'but no longer held');
        const kept = await Booking.findOne({ user: guest._id });
        assert.equal(kept.guestInfo.email, 'comeback@acct.test', 'past bookings keep the guest contact');

        // Same email, same username: no superadmin needed.
        const signup = await call(auth.registerUser, {
          body: { fullname: 'Test comeback again', username: 'comeback', email: 'comeback@acct.test', password: PASSWORD, acceptTerms: true },
        });
        assert.ok(signup.status < 300, `signup works again (got ${signup.status}: ${signup.body?.message})`);
        const fresh = await User.findOne({ email: 'comeback@acct.test' });
        assert.ok(fresh && String(fresh._id) !== String(guest._id), 'a brand new account, not the old one');
        assert.equal(fresh.isDeleted, false);

        // The StayHaven Admin still sees whose old account it was.
        const list = await call(admin.getAdminUsers, { user: { _id: superadmin._id, role: { name: 'superadmin' } }, query: { deleted: 'true' } });
        const row = list.body.users.find((u) => String(u._id) === String(guest._id));
        assert.equal(row.email, 'comeback@acct.test');
        assert.equal(row.username, 'comeback');

        // The old account can't be restored on top of the new one.
        const restore = await call(admin.restoreUser, { params: { id: String(guest._id) }, user: { _id: superadmin._id, role: { name: 'superadmin' } } });
        assert.equal(restore.status, 409);
        assert.match(restore.body.message, /already signed up again/);
        assert.equal((await User.findById(guest._id)).isDeleted, true);
      });

      await scenario('a self-deleted account is restored with its own email while it is free', async ({ make, superadmin }) => {
        const guest = await make('restoreme');
        await call(auth.deleteMyAccount, { ...asUser(guest), user: guest, body: { password: PASSWORD, confirm: 'DELETE' } });
        const res = await call(admin.restoreUser, { params: { id: String(guest._id) }, user: { _id: superadmin._id, role: { name: 'superadmin' } } });
        assert.equal(res.status, 200);
        const back = await User.findById(guest._id);
        assert.equal(back.isDeleted, false);
        assert.equal(back.email, 'restoreme@acct.test');
        assert.equal(back.username, 'restoreme');
        assert.equal(back.deletedEmail, null);
        assert.equal(await call(protect, asUser(back)), 'next');
      });

      await scenario('a stay in progress or coming up stops self-deletion', async ({ make }) => {
        const { Booking } = await import('../models/booking.schema.js');
        const guest = await make('traveller');
        const soon = new Date(Date.now() + 5 * 24 * 3600 * 1000);
        const later = new Date(Date.now() + 7 * 24 * 3600 * 1000);
        const booking = await Booking.create({
          user: guest._id, hotel: new mongoose.Types.ObjectId(), room: new mongoose.Types.ObjectId(),
          checkIn: soon, checkOut: later, status: 'Confirmed', totalAmount: 5000,
          company: new mongoose.Types.ObjectId(), guests: { adults: 1 },
        });
        const req = { ...asUser(guest), user: guest, body: { password: PASSWORD, confirm: 'DELETE' } };
        const blocked = await call(auth.deleteMyAccount, req);
        assert.equal(blocked.status, 409);
        assert.match(blocked.body.message, /upcoming stay/);
        assert.equal((await User.findById(guest._id)).isDeleted, false);

        // An unpaid checkout whose time ran out does not count.
        await Booking.updateOne({ _id: booking._id }, { status: 'Pending', paymentHoldExpiresAt: new Date(Date.now() - 60000) });
        assert.equal((await call(auth.deleteMyAccount, req)).status, 200);
      });

      await scenario('the admin can delete a deleted guest whose only checkout ran out of time', async ({ make, superadmin }) => {
        const { Booking } = await import('../models/booking.schema.js');
        const guest = await make('stale', { isDeleted: true, isActive: false, deletedAt: new Date() });
        await User.updateOne({ _id: guest._id }, { deletedBy: guest._id });
        const soon = new Date(Date.now() + 5 * 24 * 3600 * 1000);
        const base = { user: guest._id, hotel: new mongoose.Types.ObjectId(), room: new mongoose.Types.ObjectId(), company: new mongoose.Types.ObjectId(), guests: { adults: 1 }, checkIn: soon, checkOut: new Date(soon.getTime() + 2 * 24 * 3600 * 1000), totalAmount: 3000 };
        const live = await Booking.create({ ...base, status: 'Confirmed' });
        const as = { user: { _id: superadmin._id, role: { name: 'superadmin' } }, params: { id: String(guest._id) }, body: { confirmEmail: 'stale@acct.test', mode: 'remove' } };

        const blocked = await call(admin.permanentlyDeleteUser, as);
        assert.equal(blocked.status, 409);
        assert.match(blocked.body.message, new RegExp(live.bookingId), 'names the booking in the way');

        await Booking.updateOne({ _id: live._id }, { status: 'Pending', paymentHoldExpiresAt: new Date(Date.now() - 60000) });
        const ok = await call(admin.permanentlyDeleteUser, as);
        assert.equal(ok.status, 200);
        assert.equal(await User.exists({ _id: guest._id }), null);
      });

      await scenario('accounts the person deleted before this existed are released at startup', async ({ make }) => {
        const { releaseSelfDeletedAccounts } = await import('../services/accountIdentity.js');
        const legacy = await make('legacy', { isDeleted: true, isActive: false, deletedAt: new Date() });
        await User.updateOne({ _id: legacy._id }, { deletedBy: legacy._id });
        const byAdmin = await make('byadmin', { isDeleted: true, isActive: false, deletedAt: new Date(), deletedBy: new mongoose.Types.ObjectId() });

        assert.equal(await releaseSelfDeletedAccounts(), 1);
        assert.equal(await releaseSelfDeletedAccounts(), 0, 'safe to run twice');
        assert.equal((await User.findById(legacy._id)).deletedEmail, 'legacy@acct.test');
        assert.equal((await User.findById(byAdmin._id)).email, 'byadmin@acct.test', 'accounts the admin deleted keep their email');
        assert.equal(await User.exists({ email: 'legacy@acct.test' }), null);
      });

      await scenario('Google accounts confirm with DELETE only', async ({ make }) => {
        const google = await make('googler', { isGoogleUser: true });
        const res = await call(auth.deleteMyAccount, { user: google, body: { confirm: 'DELETE' } });
        assert.equal(res.status, 200);
        assert.equal((await User.findById(google._id)).isDeleted, true);
      });

      await scenario('the last superadmin cannot delete themselves', async ({ make, superadmin, superRole }) => {
        const body = { password: PASSWORD, confirm: 'DELETE' };
        const alone = await call(auth.deleteMyAccount, { user: superadmin, body });
        assert.equal(alone.status, 409);
        assert.equal((await User.findById(superadmin._id)).isDeleted, false);

        await make('boss2', { role: superRole._id });
        assert.equal((await call(auth.deleteMyAccount, { user: superadmin, body })).status, 200);
      });

      await scenario('an owner with live hotels is stopped; without hotels can leave', async ({ make, ownerRole }) => {
        const owner = await make('owner1', { role: ownerRole._id, companyRole: 'owner' });
        const company = await Company.create({
          name: 'Acct Hotels', legalName: 'Acct Hotels', type: 'hotel', owner: owner._id,
          contact: { phone: '9800000001', email: 'owner1@acct.test' },
          address: { street: 'Lakeside', city: 'Pokhara', state: 'Gandaki', postalCode: '33700', country: 'Nepal' },
        });
        const hotel = await Hotel.create({
          company: company._id, owner: owner._id, name: 'Lake Inn', description: 'fixture', category: 'Hotel', starRating: 3,
          location: { city: 'Pokhara', country: 'Nepal', address: 'Lakeside' }, contact: { phone: '9800000000', email: 'h@acct.test' },
          images: ['https://acct-tests.invalid/h.jpg'], priceRange: { min: 1000, max: 1000 },
        });
        const body = { password: PASSWORD, confirm: 'DELETE' };
        const blocked = await call(auth.deleteMyAccount, { user: owner, body });
        assert.equal(blocked.status, 409);
        assert.match(blocked.body.message, /You own 1 hotel/);

        await Hotel.updateOne({ _id: hotel._id }, { deletedAt: new Date() });
        assert.equal((await call(auth.deleteMyAccount, { user: owner, body })).status, 200);
      });

      await scenario('staff login says why the account is refused', async ({ make, ownerRole }) => {
        const company = new mongoose.Types.ObjectId();
        const owner = await make('owner2', { role: ownerRole._id, companyRole: 'owner', company, isDeleted: true, isActive: false, deletedBy: new mongoose.Types.ObjectId() });
        const res = await call(staff.staffLogin, { body: { email: owner.email, password: PASSWORD } });
        assert.equal(res.status, 403);
        assert.equal(res.body.code, 'ACCOUNT_DELETED');
      });
    } finally {
      process.env.JWT_ACCESS_SECRET = previousAccess;
      process.env.JWT_REFRESH_SECRET = previousRefresh;
    }
  });
});
