import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// User Management: which hotels each account belongs to, and permanently
// deleting an account from the Deleted tab.
test('user hotels and permanent deletion', { timeout: 300000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const admin = await import('../controllers/adminController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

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

    const superRole = await Role.create({ name: 'superadmin' });
    const guestRole = await Role.create({ name: 'guest' });
    const superadmin = await User.create({ fullname: 'Super', username: 'super', email: 'super@sh.test', password: 'isolated-tests-only', role: superRole._id });
    superadmin.role = superRole;

    const owner = await User.create({ fullname: 'Owner One', username: 'owner1', email: 'owner@sh.test', password: 'isolated-tests-only', companyRole: 'owner' });
    const company = await Company.create({
      name: 'Lake Hotels', legalName: 'Lake Hotels', type: 'hotel', owner: owner._id,
      contact: { phone: '9800000001', email: 'owner@sh.test' },
      address: { street: 'Lakeside', city: 'Pokhara', state: 'Gandaki', postalCode: '33700', country: 'Nepal' },
    });
    await User.updateOne({ _id: owner._id }, { company: company._id });
    const base = { description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company: company._id,
      location: { city: 'Pokhara', address: 'x' }, contact: { phone: '9800000000', email: 'h@sh.test' }, images: ['https://x.invalid/a.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true };
    const lake = await Hotel.create({ ...base, name: 'Lake Inn' });
    const hill = await Hotel.create({ ...base, name: 'Hill Lodge' });
    const waiter = await User.create({ fullname: 'Raj Waiter', username: 'raj', email: 'raj@sh.test', password: 'isolated-tests-only', companyRole: 'waiter', company: company._id, assignedProperties: [hill._id] });
    const guest = await User.create({ fullname: 'Rajesh Guest', username: 'rajesh', email: 'rajesh@sh.test', password: 'isolated-tests-only', role: guestRole._id, contact: '9811111111' });

    // ---- Hotels in the list and in View details ----
    const list = await call(admin.getAdminUsers, { user: superadmin, query: {} });
    assert.equal(list.status, 200);
    const row = (id) => list.body.users.find((u) => String(u._id) === String(id));
    assert.deepEqual(row(waiter._id).hotels.map((h) => h.name), ['Hill Lodge']);
    assert.deepEqual(row(owner._id).hotels.map((h) => h.name).sort(), ['Hill Lodge', 'Lake Inn']);
    assert.deepEqual(row(guest._id).hotels, []);
    assert.equal(row(waiter._id).password, undefined, 'no secrets in the list');

    const details = await call(admin.getUserById, { user: superadmin, params: { id: String(waiter._id) } });
    assert.deepEqual(details.body.data.hotels.map((h) => h.name), ['Hill Lodge']);

    // ---- Permanent deletion ----
    const purge = (id, confirmEmail, mode) => call(admin.permanentlyDeleteUser, { user: superadmin, params: { id: String(id) }, body: { confirmEmail, ...(mode ? { mode } : {}) } });
    assert.equal((await purge(guest._id, 'rajesh@sh.test')).status, 409, 'must be in the Deleted tab first');

    await call(admin.deleteUser, { user: superadmin, params: { id: String(guest._id) } });
    assert.equal((await purge(guest._id, 'wrong@sh.test')).status, 400, 'email must match');
    assert.equal((await purge(guest._id, '')).status, 400);
    assert.equal((await purge(guest._id, 'rajesh@sh.test', 'forever')).status, 400, 'unknown mode is refused');

    const room = await Room.create({ hotel: lake._id, company: company._id, roomName: 'R1', roomNumber: '101', type: 'double', price: 100 });
    const day = 86400000;
    const stay = await Booking.create({ user: guest._id, hotel: lake._id, company: company._id, room: room._id, status: 'Confirmed',
      checkIn: new Date(Date.now() + 2 * day), checkOut: new Date(Date.now() + 4 * day), guests: { adults: 1, children: 0 }, totalAmount: 200 });
    assert.equal((await purge(guest._id, 'rajesh@sh.test')).status, 409, 'upcoming stay blocks it');
    await Booking.updateOne({ _id: stay._id }, { status: 'Checked-Out', checkIn: new Date(Date.now() - 4 * day), checkOut: new Date(Date.now() - 2 * day) });
    await Notification.create({ user: guest._id, type: 'system', title: 'Hi', message: 'Hello' });

    const gone = await purge(guest._id, ' RAJESH@sh.test ');
    assert.equal(gone.status, 200, gone.body.message);
    assert.equal(await User.exists({ _id: guest._id }), null, 'account removed');
    assert.equal(await Notification.countDocuments({ user: guest._id }), 0, 'notifications removed');
    const kept = await Booking.findById(stay._id).lean();
    assert.equal(kept.guestInfo.name, 'Rajesh Guest', 'booking keeps the guest name');
    assert.equal(kept.guestInfo.email, 'rajesh@sh.test');
    assert.match(gone.body.message, /sign up again/);

    // "Delete" frees the email: the same person can rejoin as a guest.
    const rejoined = await User.create({ fullname: 'Rajesh Again', username: 'rajesh2', email: 'rajesh@sh.test', password: 'isolated-tests-only', role: guestRole._id });
    assert.ok(rejoined._id);

    // "Delete permanently" blocks the email from every way of creating an account.
    await call(admin.deleteUser, { user: superadmin, params: { id: String(rejoined._id) } });
    const banned = await purge(rejoined._id, 'rajesh@sh.test', 'block');
    assert.equal(banned.status, 200, banned.body.message);
    assert.equal(banned.body.mode, 'block');
    assert.equal(await User.exists({ _id: rejoined._id }), null);
    await assert.rejects(
      User.create({ fullname: 'Rajesh Third', username: 'rajesh3', email: 'Rajesh@SH.test', password: 'isolated-tests-only', role: guestRole._id }),
      (err) => err.statusCode === 403 && /can't be used/.test(err.message),
    );
    assert.equal(await User.exists({ email: 'rajesh@sh.test' }), null, 'nothing was created');

    // Owners of a hotel company and superadmins are refused.
    await call(admin.deleteUser, { user: superadmin, params: { id: String(owner._id) } });
    assert.equal((await purge(owner._id, 'owner@sh.test')).status, 409);
    assert.ok(await User.exists({ _id: owner._id }));
    await User.updateOne({ _id: superadmin._id }, { isDeleted: true });
    assert.equal((await purge(superadmin._id, 'super@sh.test')).status, 403);
  });
});
