import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Staff invitations: new people, existing guest accounts (only without a
// current or upcoming stay), password / Google / signed-in acceptance, and
// resend / cancel from the hotel's side.
test('staff invitations', { timeout: 300000 }, async () => {
  process.env.JWT_ACCESS_SECRET ||= 'isolated-access-secret-for-tests-only-0123456789';
  process.env.JWT_REFRESH_SECRET ||= 'isolated-refresh-secret-for-tests-only-0123456789';
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { transporter } = await import('../config/nodemailer.js');
    const { OAuth2Client } = await import('google-auth-library');
    const { generateAccessToken } = await import('../utils/tokenUtils.js');
    const staff = await import('../controllers/staffController.js');
    const management = await import('../controllers/staffManagementController.js');
    const auth = await import('../controllers/authController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    // Google: the "credential" in these tests is the JSON payload itself.
    OAuth2Client.prototype.verifyIdToken = async ({ idToken }) => ({ getPayload: () => JSON.parse(idToken) });
    const google = (email, sub = `g-${email}`) => JSON.stringify({ email, email_verified: true, sub, name: 'G' });

    const sent = [];
    const sendMail = transporter.sendMail;
    transporter.sendMail = async (mail) => { sent.push(mail); return { messageId: 'test' }; };
    const lastToken = () => /token=([a-f0-9]{64})/.exec(sent.at(-1).html)[1];

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        cookie() { return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      handler({ params: {}, query: {}, body: {}, headers: {}, cookies: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() called without error'));
      });
    });

    try {
      const [ownerRole, guestRole, managerRole] = await Promise.all(['owner', 'guest', 'manager'].map((name) => Role.create({ name })));
      const owner = await User.create({ fullname: 'Sycon Stha', username: 'owner', email: 'owner@sh.test', password: 'isolated-tests-only', role: ownerRole._id, companyRole: 'owner', accountStatus: 'active' });
      const company = await Company.create({
        name: 'Test Co', legalName: 'Test Co', type: 'hotel', owner: owner._id,
        contact: { phone: '9800000001', email: 'owner@sh.test' },
        address: { street: 'x', city: 'Kathmandu', state: 'Bagmati', postalCode: '44600', country: 'Nepal' },
      });
      const base = { description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company: company._id,
        location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@sh.test' }, images: ['https://x.invalid/a.jpg'],
        priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true };
      const hotel = await Hotel.create({ ...base, name: 'MY Test Hotel' });
      const otherHotel = await Hotel.create({ ...base, name: 'Second Hotel' });
      await User.updateOne({ _id: owner._id }, { company: company._id, assignedProperties: [hotel._id, otherHotel._id] });
      const actor = await User.findById(owner._id).populate('role').populate('assignedProperties', '_id name').populate('company', '_id name');
      const propertyId = String(hotel._id);
      const invite = (body) => call(staff.inviteStaff, { user: actor, body: { role: 'waiter', propertyId, ...body } });

      // ---- A new person: invite, open the link, set a password, signed in ----
      const fresh = await invite({ fullname: 'Waiter Boi', email: 'Brandy@SH.test' });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
      assert.equal(fresh.body.staff.existingAccount, false);
      const freshToken = lastToken();
      assert.match(sent.at(-1).html, /\/staff\/onboard\?token=/);
      const again = await invite({ fullname: 'Waiter Boi', email: 'brandy@sh.test' });
      assert.equal(again.status, 409);
      assert.equal(again.body.code, 'ALREADY_INVITED');

      const pendingLogin = await call(staff.staffLogin, { body: { email: 'brandy@sh.test', password: 'whatever' } });
      assert.equal(pendingLogin.status, 401, 'random password until they accept');

      const view = await call(staff.verifyInviteToken, { params: { token: freshToken } });
      assert.equal(view.status, 200);
      assert.equal(view.body.invite.kind, 'new');
      assert.equal(view.body.invite.hotel.name, 'MY Test Hotel');
      assert.equal(view.body.invite.role, 'waiter');
      assert.equal(view.body.viewer, null);
      assert.equal((await call(staff.verifyInviteToken, { params: { token: 'f'.repeat(64) } })).body.code, 'INVITE_USED');
      assert.equal((await call(staff.verifyInviteToken, { params: { token: 'nope' } })).body.code, 'INVITE_INVALID');

      const weak = await call(staff.completeOnBoarding, { body: { token: freshToken, password: 'short' } });
      assert.equal(weak.status, 400);
      const done = await call(staff.completeOnBoarding, { body: { token: freshToken, password: 'Strong#Pass-2026', fullname: 'Brandy Waiter' } });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(done.body.accessToken, 'signed straight in');
      assert.equal(done.body.redirectPath, '/waiter-dashboard');
      const brandy = await User.findOne({ email: 'brandy@sh.test' });
      assert.equal(brandy.fullname, 'Brandy Waiter');
      assert.equal(brandy.accountStatus, 'active');
      assert.equal(brandy.isActive, true);
      assert.equal(brandy.inviteToken, null);
      assert.equal((await call(staff.completeOnBoarding, { body: { token: freshToken, password: 'Strong#Pass-2026' } })).body.code, 'INVITE_USED', 'single use');
      assert.equal((await call(staff.staffLogin, { body: { email: 'brandy@sh.test', password: 'Strong#Pass-2026' } })).status, 200);

      // ---- Expired links ----
      await invite({ fullname: 'Late Person', email: 'late@sh.test' });
      const lateToken = lastToken();
      await User.updateOne({ email: 'late@sh.test' }, { inviteTokenExpireAt: new Date(Date.now() - 1000) });
      const expired = await call(staff.verifyInviteToken, { params: { token: lateToken } });
      assert.equal(expired.body.code, 'INVITE_EXPIRED');
      assert.equal(expired.body.expired, true);
      const reinvited = await invite({ fullname: 'Late Person', email: 'late@sh.test' });
      assert.equal(reinvited.status, 200, 'an expired invite can be sent again');

      // ---- New person with Google: must be the invited email ----
      await invite({ fullname: 'Google Cook', email: 'cook@sh.test', role: 'chief' });
      const cookToken = lastToken();
      const wrongGoogle = await call(staff.completeOnBoardingWithGoogle, { body: { token: cookToken, credential: google('someone@else.test') } });
      assert.equal(wrongGoogle.status, 403);
      assert.equal(wrongGoogle.body.code, 'WRONG_GOOGLE_ACCOUNT');
      const viaGoogle = await call(staff.completeOnBoardingWithGoogle, { body: { token: cookToken, credential: google('cook@sh.test') } });
      assert.equal(viaGoogle.status, 200, JSON.stringify(viaGoogle.body));
      assert.equal(viaGoogle.body.redirectPath, '/kitchen-dashboard');
      assert.equal((await User.findOne({ email: 'cook@sh.test' })).isGoogleUser, true);
      const googleBack = await call(staff.staffGoogleLogin, { body: { credential: google('cook@sh.test') } });
      assert.equal(googleBack.status, 200, 'staff sign in with Google later');
      assert.equal((await call(staff.staffGoogleLogin, { body: { credential: google('nobody@sh.test') } })).body.code, 'NO_STAFF_ACCOUNT');

      // ---- Existing guest with an upcoming stay can't be invited ----
      const guest = await User.create({ fullname: 'Citiz Guest', username: 'citiz', email: 'citiz@sh.test', password: 'Guest#Pass-2026', role: guestRole._id });
      const room = await Room.create({ hotel: otherHotel._id, company: company._id, roomName: 'R1', roomNumber: '101', type: 'double', price: 100 });
      const day = 86400000;
      const stay = await Booking.create({ user: guest._id, hotel: otherHotel._id, company: company._id, room: room._id, status: 'Confirmed',
        checkIn: new Date(Date.now() + 2 * day), checkOut: new Date(Date.now() + 4 * day), guests: { adults: 1, children: 0 }, totalAmount: 200 });
      const blocked = await invite({ fullname: 'Citiz', email: 'citiz@sh.test' });
      assert.equal(blocked.status, 409);
      assert.equal(blocked.body.code, 'GUEST_HAS_STAY');
      assert.match(blocked.body.message, /Second Hotel/);

      // ---- After the stay: invite works and the account stays a guest until accepted ----
      await Booking.updateOne({ _id: stay._id }, { status: 'Checked-Out', checkIn: new Date(Date.now() - 4 * day), checkOut: new Date(Date.now() - 2 * day) });
      const guestInvite = await invite({ fullname: 'ignored name', email: 'citiz@sh.test', role: 'receptionist' });
      assert.equal(guestInvite.status, 200, JSON.stringify(guestInvite.body));
      assert.equal(guestInvite.body.staff.existingAccount, true);
      const guestToken = lastToken();
      let citiz = await User.findById(guest._id).populate('role');
      assert.equal(citiz.role.name, 'guest', 'still a guest');
      assert.equal(citiz.fullname, 'Citiz Guest', 'their own name is kept');
      assert.equal((await call(auth.loginUser, { body: { email: 'citiz@sh.test', password: 'Guest#Pass-2026' } })).status, 200, 'guest sign-in still works before accepting');

      // Shown on the hotel's staff list and pending invites
      const listed = await call(management.listManagedStaff, { user: actor, params: { propertyId } });
      const row = listed.body.data.find((m) => String(m._id) === String(guest._id));
      assert.equal(row.accountStatus, 'invited');
      assert.equal(row.role, 'receptionist');
      assert.equal(row.existingAccount, true);
      const pending = await call(staff.getPendingInvites, { user: actor });
      assert.ok(pending.body.invites.some((i) => String(i._id) === String(guest._id) && i.existingAccount));
      assert.equal((await call(management.changeManagedStaffStatus, { user: actor, params: { propertyId, staffId: String(guest._id) }, body: { isActive: true } })).status, 409);
      const roleEdit = await call(management.editManagedStaff, { user: actor, params: { propertyId, staffId: String(guest._id) }, body: { fullname: 'Renamed', role: 'waiter' } });
      assert.equal(roleEdit.status, 200);
      assert.equal((await User.findById(guest._id)).fullname, 'Citiz Guest', 'staff cannot rename a guest account');

      // Another hotel company can't invite them while this invite is pending
      const view2 = await call(staff.verifyInviteToken, { params: { token: guestToken } });
      assert.equal(view2.body.invite.kind, 'guest');
      assert.equal(view2.body.invite.role, 'waiter');
      assert.equal(view2.body.invite.invitedBy, 'Sycon Stha');

      // Signed in on this device as the invitee → one-click accept
      const guestBearer = { authorization: `Bearer ${generateAccessToken(guest._id)}` };
      const brandyBearer = { authorization: `Bearer ${generateAccessToken(brandy._id)}` };
      const asGuest = await call(staff.verifyInviteToken, { params: { token: guestToken }, headers: guestBearer });
      assert.equal(asGuest.body.viewer.isInvitee, true);
      const asOther = await call(staff.verifyInviteToken, { params: { token: guestToken }, headers: brandyBearer });
      assert.equal(asOther.body.viewer.isInvitee, false);
      assert.equal((await call(staff.acceptInviteAsExistingUser, { body: { token: guestToken }, headers: brandyBearer })).body.code, 'WRONG_ACCOUNT');
      assert.equal((await call(staff.acceptInviteAsExistingUser, { body: { token: guestToken, password: 'wrong' } })).status, 401);
      assert.equal((await call(staff.completeOnBoarding, { body: { token: guestToken, password: 'Strong#Pass-2026' } })).body.code, 'EXISTING_ACCOUNT', 'a guest account keeps its own password');

      // A booking made after the invite stops the acceptance
      const late = await Booking.create({ user: guest._id, hotel: otherHotel._id, company: company._id, room: room._id, status: 'Pending',
        checkIn: new Date(Date.now() + 5 * day), checkOut: new Date(Date.now() + 6 * day), guests: { adults: 1, children: 0 }, totalAmount: 100 });
      const stayBlock = await call(staff.acceptInviteAsExistingUser, { body: { token: guestToken }, headers: guestBearer });
      assert.equal(stayBlock.body.code, 'GUEST_HAS_STAY');
      assert.match(stayBlock.body.message, /after you check out/);
      await Booking.updateOne({ _id: late._id }, { status: 'Cancelled' });

      const accepted = await call(staff.acceptInviteAsExistingUser, { body: { token: guestToken }, headers: guestBearer });
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
      assert.equal(accepted.body.redirectPath, '/waiter-dashboard');
      citiz = await User.findById(guest._id).populate('role');
      assert.equal(citiz.role.name, 'waiter');
      assert.equal(citiz.companyRole, 'waiter');
      assert.equal(String(citiz.company), String(company._id));
      assert.deepEqual(citiz.assignedProperties.map(String), [propertyId]);
      assert.equal(citiz.staffInvite, undefined);
      assert.equal(citiz.inviteToken, null);
      assert.equal((await Booking.countDocuments({ user: guest._id })), 2, 'booking history kept');
      assert.equal((await call(staff.staffLogin, { body: { email: 'citiz@sh.test', password: 'Guest#Pass-2026' } })).status, 200, 'same password, staff login');
      assert.equal((await call(auth.loginUser, { body: { email: 'citiz@sh.test', password: 'Guest#Pass-2026' } })).body.code, 'STAFF_ACCOUNT');
      const dup = await invite({ fullname: 'Some Person', email: 'citiz@sh.test' });
      assert.equal(dup.body.code, 'ALREADY_STAFF', JSON.stringify(dup));

      // ---- Guest accepts with their password, and cancel / resend for guest invites ----
      const guest2 = await User.create({ fullname: 'Second Guest', username: 'g2', email: 'g2@sh.test', password: 'Guest#Pass-2026', role: guestRole._id });
      await invite({ fullname: 'Some Person', email: 'g2@sh.test' });
      const firstG2 = lastToken();
      const resent = await call(staff.resendInvite, { user: actor, params: { staffId: String(guest2._id) } });
      assert.equal(resent.status, 200, JSON.stringify(resent.body));
      assert.equal((await call(staff.verifyInviteToken, { params: { token: firstG2 } })).body.code, 'INVITE_USED', 'resend replaces the old link');
      const g2Token = lastToken();
      const cancel = await call(management.removeManagedStaff, { user: actor, params: { propertyId, staffId: String(guest2._id) } });
      assert.equal(cancel.status, 200);
      const g2 = await User.findById(guest2._id).populate('role');
      assert.equal(g2.role.name, 'guest');
      assert.equal(g2.isActive, true, 'cancelling never touches the guest account');
      assert.equal(g2.staffRemovedAt, null);
      assert.equal((await call(staff.verifyInviteToken, { params: { token: g2Token } })).body.code, 'INVITE_USED');
      await invite({ fullname: 'Some Person', email: 'g2@sh.test' });
      const byPassword = await call(staff.acceptInviteAsExistingUser, { body: { token: lastToken(), password: 'Guest#Pass-2026' } });
      assert.equal(byPassword.status, 200, JSON.stringify(byPassword.body));

      // deleteInvite on a guest invite clears it without deleting the account
      const guest3 = await User.create({ fullname: 'Third Guest', username: 'g3', email: 'g3@sh.test', password: 'Guest#Pass-2026', role: guestRole._id });
      await invite({ fullname: 'Some Person', email: 'g3@sh.test' });
      assert.equal((await call(staff.deleteInvite, { user: actor, params: { staffId: String(guest3._id) } })).status, 200);
      assert.ok(await User.findById(guest3._id), 'guest account kept');

      // ---- Removed staff can be invited back; other-company staff and suspended accounts can't ----
      await call(management.removeManagedStaff, { user: actor, params: { propertyId, staffId: String(brandy._id) } });
      const back = await invite({ fullname: 'Brandy Again', email: 'brandy@sh.test' });
      assert.equal(back.status, 200, JSON.stringify(back.body));
      const backDone = await call(staff.completeOnBoarding, { body: { token: lastToken(), password: 'Another#Pass-2026' } });
      assert.equal(backDone.status, 200, JSON.stringify(backDone.body));

      const otherOwner = await User.create({ fullname: 'Other', username: 'oo', email: 'oo@sh.test', password: 'isolated-tests-only', role: managerRole._id, companyRole: 'manager', company: new mongoose.Types.ObjectId(), accountStatus: 'active' });
      assert.equal((await invite({ fullname: 'Some Person', email: otherOwner.email })).body.code, 'STAFF_ELSEWHERE');
      await User.create({ fullname: 'Sus', username: 'sus', email: 'sus@sh.test', password: 'isolated-tests-only', role: guestRole._id, isActive: false });
      assert.equal((await invite({ fullname: 'Some Person', email: 'sus@sh.test' })).body.code, 'ACCOUNT_SUSPENDED');

      // ---- Receptionists invite the floor team for their own hotel ----
      const recRole = await Role.findOne({ name: 'receptionist' }) || await Role.create({ name: 'receptionist' });
      const rec = await User.create({ fullname: 'Rita Reception', username: 'rita', email: 'rita@sh.test', password: 'isolated-tests-only', role: recRole._id, companyRole: 'receptionist', company: company._id, assignedProperties: [hotel._id], accountStatus: 'active' });
      const recActor = await User.findById(rec._id).populate('role').populate('assignedProperties', '_id name').populate('company', '_id name');
      const recInvite = (body) => call(staff.inviteStaff, { user: recActor, body: { propertyId, ...body } });
      for (const role of ['waiter', 'chief', 'housekeeping', 'maintenance']) {
        const r = await recInvite({ fullname: `Floor ${role}`, email: `floor.${role}@sh.test`, role });
        assert.equal(r.status, 200, `${role}: ${JSON.stringify(r.body)}`);
      }
      for (const role of ['manager', 'receptionist']) {
        assert.equal((await recInvite({ fullname: 'Not Allowed', email: `no.${role}@sh.test`, role })).status, 400, `receptionist cannot invite ${role}`);
      }
      assert.equal((await recInvite({ fullname: 'Other Hotel', email: 'other.hotel@sh.test', role: 'waiter', propertyId: String(otherHotel._id) })).status, 403, 'only their own hotel');
      const recPending = await call(staff.getPendingInvites, { user: recActor });
      assert.ok(recPending.body.invites.some((i) => i.email === 'floor.waiter@sh.test'));
      assert.ok(!recPending.body.invites.some((i) => i.role === 'manager' || i.role === 'receptionist'), 'no manager/receptionist invites in their list');
      const floorWaiter = await User.findOne({ email: 'floor.waiter@sh.test' });
      assert.equal((await call(staff.resendInvite, { user: recActor, params: { staffId: String(floorWaiter._id) } })).status, 200);
      assert.equal((await call(staff.deleteInvite, { user: recActor, params: { staffId: String(floorWaiter._id) } })).status, 200);
      await invite({ fullname: 'Manager Invite', email: 'mgr.invite@sh.test', role: 'manager' });
      const mgrInvite = await User.findOne({ email: 'mgr.invite@sh.test' });
      assert.equal((await call(staff.deleteInvite, { user: recActor, params: { staffId: String(mgrInvite._id) } })).status, 403, 'receptionist cannot cancel a manager invite');
      assert.equal((await call(staff.resendInvite, { user: recActor, params: { staffId: String(mgrInvite._id) } })).status, 403);
    } finally {
      transporter.sendMail = sendMail;
    }
  });
});
