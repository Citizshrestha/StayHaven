import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Stay reminder emails: each one goes once at the hotel's chosen hour, is
// skipped for good reasons, retries when email is down, can be sent again by
// the front desk, follows each hotel's settings, and stops when the guest says so.
test('guest stay reminder emails', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { SMTP_HOST: 'smtp.tests.invalid', SMTP_USER: 'stay@tests.invalid', SMTP_PASS: 'x', CLIENT_URL: 'https://app.tests.invalid,https://other.invalid' });
    try {
      const { User } = await import('../models/user.schema.js');
      const { Hotel } = await import('../models/hotel.schema.js');
      const { Room } = await import('../models/room.schema.js');
      const { Booking } = await import('../models/booking.schema.js');
      const { Review } = await import('../models/review.model.js');
      const { GuestReminder } = await import('../models/guestReminder.model.js');
      const { ActivityLog } = await import('../models/activityLog.schema.js');
      const svc = await import('../services/guestReminders.js');
      const ctrl = await import('../controllers/guestReminderController.js');
      const { transporter } = await import('../config/nodemailer.js');
      await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

      const mails = [];
      let res;
      let mailDown = false;
      transporter.sendMail = async (o) => { if (mailDown) throw new Error('SMTP outage'); mails.push(o); return { messageId: 'stub' }; };

      const call = (handler, user, req = {}) => new Promise((resolve, reject) => {
        const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
        const next = (err) => (err?.statusCode ? resolve({ status: err.statusCode, body: { message: err.message } }) : reject(err));
        Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, ...req, user }, res, next)).catch(next);
      });

      // Nepal time is UTC+05:45. "Today" in these tests is 20 Nov 2026.
      const npt = (day, hh, mm = 0) => new Date(Date.UTC(2026, 10, day, hh, mm) - (5 * 60 + 45) * 60000);
      const company = new mongoose.Types.ObjectId();
      const owner = await User.create({ fullname: 'Owner', username: 'owner-gr', email: 'owner@gr.test', password: 'isolated-tests-only', companyRole: 'owner', company });
      const hotel = await Hotel.create({ name: 'Lakeside <Inn>', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
        location: { city: 'Pokhara', address: 'Lakeside Road 6' }, contact: { phone: '061-555000', email: 'desk@lakeside.test' }, images: ['https://gr.invalid/h.jpg'],
        priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true, policies: { checkIn: '2:00 PM', checkOut: '12:00 PM' } });
      const staff = async (name, role) => (await User.create({ fullname: name, username: name.toLowerCase().replace(/\s/g, '-'), email: `${name.replace(/\s/g, '').toLowerCase()}@gr.test`,
        password: 'isolated-tests-only', companyRole: role, company, assignedProperties: [hotel._id] })).toObject();
      const desk = await staff('Desk Person', 'receptionist');
      const manager = await staff('Mina Manager', 'manager');
      const guestUser = await User.create({ fullname: 'Sita Gurung', username: 'sita-gr', email: 'sita@guest.test', password: 'isolated-tests-only' });
      const room = await Room.create({ hotel: hotel._id, company, roomName: 'Lake View Double', roomNumber: '201', type: 'double', price: 3000, floor: 2, status: 'available' });
      let n = 0;
      const stay = (fields) => Booking.create({ hotel: hotel._id, company, room: room._id, guests: { adults: 2, children: 0 }, totalAmount: 6780,
        confirmationCode: `SH-GR${++n}`, ...fields });

      // Arrives tomorrow (21 Nov), booked two days ago, has an account.
      const arriving = await stay({ user: guestUser._id, guestInfo: { name: 'Sita Gurung', email: 'sita@guest.test' }, checkIn: npt(21, 0), checkOut: npt(23, 0),
        status: 'Confirmed', paymentStatus: 'paid', paidAmount: 6780, createdAt: npt(18, 9) });
      // Arrives tomorrow but was booked tonight, after the reminder time: skipped.
      const late = await stay({ guestInfo: { name: 'Late Booker', email: 'late@guest.test' }, checkIn: npt(21, 0), checkOut: npt(22, 0), status: 'Confirmed', createdAt: npt(20, 19) });
      // No email at all.
      const noEmail = await stay({ guestInfo: { name: 'Walk In' }, checkIn: npt(21, 0), checkOut: npt(22, 0), status: 'Confirmed', createdAt: npt(17, 9) });
      // Leaves today, owes money.
      const leaving = await stay({ guestInfo: { name: 'Hari Thapa', email: 'hari@guest.test' }, checkIn: npt(18, 0), checkOut: npt(20, 0), status: 'Checked-In',
        paymentStatus: 'partial', paidAmount: 3000, createdAt: npt(10, 9) });
      // Left yesterday, has an account and no review yet.
      const left = await stay({ user: guestUser._id, guestInfo: { name: 'Sita Gurung', email: 'sita@guest.test' }, checkIn: npt(17, 0), checkOut: npt(19, 0),
        status: 'Checked-Out', paymentStatus: 'paid', paidAmount: 6780, createdAt: npt(1, 9) });
      // Left yesterday and already reviewed: thanks, but no review button.
      const reviewed = await stay({ user: guestUser._id, guestInfo: { name: 'Sita Gurung', email: 'sita@guest.test' }, checkIn: npt(16, 0), checkOut: npt(19, 0),
        status: 'Checked-Out', paymentStatus: 'paid', paidAmount: 6780, createdAt: npt(1, 9) });
      await Review.collection.insertOne({ booking: reviewed._id, hotel: hotel._id, user: guestUser._id, rating: 5, comment: 'Lovely', status: 'approved', createdAt: new Date() });

      // ── 6:30 am on the 20th: only the check-out reminder (7 am) is not due yet, nothing goes ──
      await svc.guestReminderTick(npt(20, 6, 30));
      assert.equal(mails.length, 0, 'nothing is due before the hotel hours');

      // ── 7:05 am: check-out day email ──
      await svc.guestReminderTick(npt(20, 7, 5));
      assert.equal(mails.length, 1);
      const out = mails[0];
      assert.equal(out.to, 'hari@guest.test');
      assert.match(out.subject, /Check-out today at Lakeside <Inn>, by 12:00 PM/);
      assert.match(out.text, /Total to pay: Rs 3,780\.00/);
      assert.ok(out.html.includes('Lakeside &lt;Inn&gt;') && !out.html.includes('<Inn>'), 'hotel name is escaped in the HTML');
      assert.equal(out.replyTo, 'desk@lakeside.test');
      assert.match(out.list.unsubscribe.url, /^https:\/\/app\.tests\.invalid\/email-preferences\?token=/, 'first site address, with a stop link');

      // ── 10:05 am: arrival reminder for tomorrow; late booking and no-email are recorded as skipped ──
      await svc.guestReminderTick(npt(20, 10, 5));
      const arrivalMail = mails.find((m) => m.to === 'sita@guest.test' && /See you tomorrow/.test(m.subject));
      assert.ok(arrivalMail, 'arrival reminder sent');
      assert.match(arrivalMail.text, /Check-in: Sat, 21 Nov 2026, from 2:00 PM/);
      assert.match(arrivalMail.text, /identity document/);
      assert.match(arrivalMail.text, /View my booking: https:\/\/app\.tests\.invalid\/guest-dashboard\/bookings/);
      assert.equal((await GuestReminder.findOne({ booking: late._id })).reason, 'Booked after the reminder time');
      assert.equal((await GuestReminder.findOne({ booking: noEmail._id })).reason, 'No email address on the booking');

      // ── 11:05 am: thanks after the stay; review link only where there is no review yet ──
      await svc.guestReminderTick(npt(20, 11, 5));
      const thanks = mails.filter((m) => /Thank you for staying/.test(m.subject));
      assert.equal(thanks.length, 2);
      const thanksLeft = await GuestReminder.findOne({ booking: left._id, kind: 'after_stay' }).lean();
      const thanksReviewed = await GuestReminder.findOne({ booking: reviewed._id, kind: 'after_stay' }).lean();
      assert.equal(thanksLeft.status, 'sent');
      assert.equal(thanksReviewed.status, 'sent');
      assert.equal(thanks.filter((m) => /Rate my stay/.test(m.text)).length, 1, 'a reviewed stay gets no review button');

      // Running again sends nothing twice.
      const before = mails.length;
      await svc.guestReminderTick(npt(20, 11, 30));
      await svc.guestReminderTick(npt(20, 15, 0));
      assert.equal(mails.length, before, 'each reminder goes once');
      assert.equal(await GuestReminder.countDocuments({ booking: arriving._id, kind: 'arrival' }), 1);

      // ── Email down: retried later, then sent ──
      const nextDay = await stay({ guestInfo: { name: 'Mohan KC', email: 'mohan@guest.test' }, checkIn: npt(22, 0), checkOut: npt(24, 0), status: 'Pending', createdAt: npt(15, 9) });
      mailDown = true;
      await svc.guestReminderTick(npt(21, 10, 1));
      let r = await GuestReminder.findOne({ booking: nextDay._id }).lean();
      assert.equal(r.status, 'pending');
      assert.equal(r.attempts, 1);
      assert.equal(r.lastError, 'SMTP outage');
      assert.equal(+r.nextAttemptAt, +npt(21, 10, 16), 'tries again in 15 minutes');
      mailDown = false;
      await svc.guestReminderTick(npt(21, 10, 10));
      assert.equal((await GuestReminder.findOne({ booking: nextDay._id }).lean()).status, 'pending', 'not before the retry time');
      await svc.guestReminderTick(npt(21, 10, 17));
      r = await GuestReminder.findOne({ booking: nextDay._id }).lean();
      assert.equal(r.status, 'sent');
      assert.match(mails.at(-1).text, /payment is still being checked/, 'a pending booking is told its payment is being checked');

      // A booking cancelled after its reminder was queued is not emailed.
      const cancelLater = await stay({ guestInfo: { name: 'Gita', email: 'gita@guest.test' }, checkIn: npt(23, 0), checkOut: npt(24, 0), status: 'Confirmed', createdAt: npt(10, 9) });
      mailDown = true;
      await svc.guestReminderTick(npt(22, 10, 1));
      mailDown = false;
      await Booking.updateOne({ _id: cancelLater._id }, { status: 'Cancelled' });
      await svc.guestReminderTick(npt(22, 10, 20));
      r = await GuestReminder.findOne({ booking: cancelLater._id }).lean();
      assert.equal(r.status, 'skipped');
      assert.equal(r.reason, 'The booking was cancelled');

      // ── Hotel settings: turned off means none; only managers and up can change them ──
      res = await call(ctrl.updateGuestEmailSettings, desk, { body: { hotelId: String(hotel._id) } });
      assert.equal(res.status, 403);
      const settingsBody = { hotelId: String(hotel._id), arrival: { enabled: false, hour: 9 }, checkout: { enabled: true, hour: 8 }, afterStay: { enabled: true, hour: 22 } };
      res = await call(ctrl.updateGuestEmailSettings, manager, { body: settingsBody });
      assert.equal(res.status, 400);
      assert.match(res.body.message, /between 6 am and 9 pm/);
      res = await call(ctrl.updateGuestEmailSettings, manager, { body: { ...settingsBody, afterStay: { enabled: true, hour: 12 } } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(await ActivityLog.exists({ action: 'guest-email-settings-updated' }), 'settings change is logged');
      const offStay = await stay({ guestInfo: { name: 'No Reminder', email: 'none@guest.test' }, checkIn: npt(24, 0), checkOut: npt(25, 0), status: 'Confirmed', createdAt: npt(10, 9) });
      await svc.guestReminderTick(npt(23, 10, 5));
      assert.equal(await GuestReminder.countDocuments({ booking: offStay._id }), 0, 'arrival emails off: none made');

      // ── Reception list ──
      res = await call(ctrl.getGuestEmails, desk, { query: {} });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const data = res.body.data;
      assert.equal(data.emailReady, true);
      assert.equal(data.canEdit, false, 'a receptionist sees the settings but cannot change them');
      assert.equal(data.settings[0].arrival.enabled, false);
      assert.ok(data.items.length >= 8);
      assert.ok(data.items.some((i) => i.status === 'skipped' && i.reason === 'Booked after the reminder time'));
      res = await call(ctrl.getGuestEmails, desk, { query: { status: 'sent', kind: 'checkout' } });
      assert.ok(res.body.data.items.every((i) => i.status === 'sent' && i.kind === 'checkout'));

      // ── Send now from the front desk ──
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(leaving._id), kind: 'arrival' } });
      assert.equal(res.status, 409, 'arrival email is for guests who have not arrived');
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(noEmail._id), kind: 'arrival' } });
      assert.equal(res.status, 409);
      assert.match(res.body.message, /no email address/);
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(offStay._id), kind: 'arrival' } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.sentByName, 'Desk Person');
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(offStay._id), kind: 'arrival' } });
      assert.equal(res.status, 429, 'not twice within a few minutes');
      assert.ok(await ActivityLog.exists({ action: 'guest-email-sent' }));
      const otherHotel = new mongoose.Types.ObjectId();
      const foreign = await Booking.create({ hotel: otherHotel, company, room: room._id, guests: { adults: 1 }, totalAmount: 1, checkIn: npt(25, 0), checkOut: npt(26, 0), status: 'Confirmed', guestInfo: { email: 'x@x.test' } });
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(foreign._id), kind: 'arrival' } });
      assert.equal(res.status, 404, 'another hotel\'s booking is out of reach');

      // ── The guest stops the emails ──
      const token = new URL(out.list.unsubscribe.url).searchParams.get('token');
      res = await call(ctrl.getEmailPreferences, null, { query: { token: `${token}x` } });
      assert.equal(res.status, 400, 'a changed link is refused');
      res = await call(ctrl.getEmailPreferences, null, { query: { token } });
      assert.deepEqual(res.body.data, { email: 'h***@guest.test', stayReminders: true });
      res = await call(ctrl.setEmailPreferences, null, { body: { token, stayReminders: false } });
      assert.equal(res.status, 200);
      const hariAgain = await stay({ guestInfo: { name: 'Hari Thapa', email: 'HARI@guest.test' }, checkIn: npt(26, 0), checkOut: npt(27, 0), status: 'Confirmed', createdAt: npt(10, 9) });
      await Hotel.updateOne({ _id: hotel._id }, { $set: { 'guestReminders.arrival.enabled': true } });
      await svc.guestReminderTick(npt(25, 9, 5));
      r = await GuestReminder.findOne({ booking: hariAgain._id }).lean();
      assert.equal(r.status, 'skipped');
      assert.equal(r.reason, 'The guest turned off stay emails');
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(hariAgain._id), kind: 'arrival' } });
      assert.equal(res.status, 409, 'the front desk can\'t send to someone who opted out');

      // Signed-in guest switch in Settings.
      res = await call(ctrl.getMyEmailPreferences, guestUser.toObject());
      assert.equal(res.body.data.stayReminders, true);
      res = await call(ctrl.setMyEmailPreferences, guestUser.toObject(), { body: { stayReminders: 'no' } });
      assert.equal(res.status, 400);
      res = await call(ctrl.setMyEmailPreferences, guestUser.toObject(), { body: { stayReminders: false } });
      assert.equal(res.status, 200);
      assert.equal(await svc.remindersAllowed('sita@guest.test'), false);

      // Without email set up, sending by hand says so.
      delete process.env.SMTP_HOST;
      const lastOne = await stay({ guestInfo: { name: 'Ram', email: 'ram@guest.test' }, checkIn: npt(27, 0), checkOut: npt(28, 0), status: 'Confirmed', createdAt: npt(10, 9) });
      res = await call(ctrl.sendGuestEmailNow, desk, { body: { bookingId: String(lastOne._id), kind: 'arrival' } });
      assert.equal(res.status, 503);
    } finally {
      for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'CLIENT_URL']) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
