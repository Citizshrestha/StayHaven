import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// StayHaven's monthly bill to hotels: what is billed (and what is not), the
// Rs 1,000 room example, listing fee pro-rating, idempotent generation,
// emails, reminders, the hotel's payment report and superadmin decisions.
const DAY = 86400000;
const NPT = 345 * 60000;
const npt = (y, m, d, h = 12) => new Date(Date.UTC(y, m - 1, d, h) - NPT);

test('monthly StayHaven bills to hotels', { timeout: 600000 }, async (suite) => {
  await withEphemeralWalletDatabase(async () => {
    Object.assign(process.env, { SMTP_HOST: 'smtp.tests.invalid', SMTP_USER: 'bills@tests.invalid', SMTP_PASS: 'x', CLIENT_URL: 'https://app.tests.invalid' });
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { HotelBill } = await import('../models/hotelBill.schema.js');
    const { Commission } = await import('../models/commission.model.js');
    const { PlatformSettings } = await import('../models/platformSettings.model.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const billing = await import('../services/hotelBillingService.js');
    const ctrl = await import('../controllers/hotelBillingController.js');
    const { transporter } = await import('../config/nodemailer.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const mails = [];
    let mailDown = false;
    transporter.sendMail = async (o) => { if (mailDown) throw new Error('SMTP outage'); mails.push(o); return { messageId: 'stub' }; };

    const waitFor = async (check, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 25)); } return true; };
    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const saRole = await Role.create({ name: 'superadmin', permissions: [] }).catch(() => Role.findOne({ name: 'superadmin' }));
    const sa = await User.create({ fullname: 'Platform', username: 'sa-bill', email: 'sa@bill.test', password: 'isolated-tests-only', role: saRole._id });
    await PlatformSettings.create({ _id: 'singleton', globalCommissionRate: 10, membershipBankAccount: { enabled: true, accountName: 'StayHaven Pvt Ltd', bankName: 'Nabil Bank', accountNumber: '0123456789012' } });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-bill', email: 'owner@bill.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const mkHotel = (name, extra = {}) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name.split(' ')[0].toLowerCase()}@front.test` },
      images: ['https://bill.invalid/h.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true, approvedAt: npt(2026, 1, 1), ...extra });
    const thamel = await mkHotel('Thamel <script>alert(1)</script> Inn');
    const pokhara = await mkHotel('Pokhara Lakeside');
    const newbie = await mkHotel('Newbie Lodge', { approvedAt: npt(2026, 10, 16, 0) }); // listed 16–31 Oct
    const free = await mkHotel('Free Lodge', { listingFeePaisa: 0 });
    const pending = await mkHotel('Pending Lodge', { status: 'pending', approvedAt: null });
    const ha = await User.create({ fullname: 'Thamel Admin', username: 'ha-bill', email: 'ha@bill.test', password: 'isolated-tests-only', companyRole: 'hoteladmin', company, assignedProperties: [thamel._id] });
    const guest = await User.create({ fullname: 'Sita', username: 'guest-bill', email: 'g@bill.test', password: 'isolated-tests-only' });
    await Commission.create({ scope: 'hotel', hotel: pokhara._id, rate: 8, priority: 1, isActive: true, createdBy: sa._id });

    const stay = (hotel, checkOut, totalAmount, extra = {}) => Booking.create({ user: guest._id, hotel: hotel._id, company, room: new mongoose.Types.ObjectId(),
      guest: new mongoose.Types.ObjectId(), checkIn: new Date(checkOut.getTime() - 2 * DAY), checkOut, guests: { adults: 1, children: 0 }, totalAmount,
      status: 'Checked-Out', paymentStatus: 'paid', bookingSource: 'web', paymentMethod: 'bank-transfer', guestInfo: { name: 'Sita Gurung' }, ...extra });
    // October 2026 (Nepal time)
    const room1000 = await stay(thamel, npt(2026, 10, 10), 1130, { priceBreakdown: { subtotalPaisa: 100000, taxRate: 13 }, confirmationCode: 'SH-1000' });
    await stay(thamel, npt(2026, 10, 12), 2260); // old booking, no breakdown: Rs 2,000 room
    await stay(thamel, npt(2026, 10, 1, 0), 5650, { paymentMethod: 'cash', priceBreakdown: { subtotalPaisa: 500000, taxRate: 13 } }); // first minutes of Oct NPT
    await stay(thamel, npt(2026, 10, 15), 9999, { bookingSource: 'mobile', paymentMethod: 'cash' });
    await stay(thamel, npt(2026, 10, 14), 9999, { paymentMethod: 'khalti' }); // old test booking paid to StayHaven's own account: not billed
    await stay(thamel, npt(2026, 10, 15), 9999, { bookingSource: 'Walk-in', paymentMethod: 'cash' }); // the hotel's own guest
    await stay(thamel, npt(2026, 10, 16), 9999, { status: 'Cancelled' });
    await stay(thamel, npt(2026, 10, 17), 9999, { paymentStatus: 'refunded' });
    await stay(thamel, npt(2026, 9, 30, 23), 9999); // September
    await stay(thamel, npt(2026, 11, 1, 0), 9999); // November
    await stay(pokhara, npt(2026, 10, 20), 3390, { priceBreakdown: { subtotalPaisa: 300000, taxRate: 13 } });

    // Settings: Rs 3,000 listing fee, 15 days to pay.
    const settings = await call(ctrl.adminSaveSettings, { user: sa, body: { listingFee: 3000, dueDays: 15 } });
    assert.equal(settings.status, 200);
    assert.equal((await call(ctrl.adminSaveSettings, { user: sa, body: { listingFee: -1, dueDays: 15 } })).status, 400);
    assert.equal((await call(ctrl.adminSaveSettings, { user: sa, body: { listingFee: 10.005, dueDays: 15 } })).status, 400);
    assert.equal((await call(ctrl.adminSaveSettings, { user: sa, body: { listingFee: 0, dueDays: 0 } })).status, 400);

    // A month can be billed only after it ends; bad input is a 400.
    await assert.rejects(billing.generateBills('2026-10', { now: npt(2026, 10, 31) }), /after it has ended/);
    await assert.rejects(billing.generateBills('2026-13', { now: npt(2026, 11, 1) }), /valid month/);

    // Generate October twice at once: one bill per hotel.
    const issued = npt(2026, 11, 1, 9);
    const runs = await Promise.all([billing.generateBills('2026-10', { now: issued }), billing.generateBills('2026-10', { now: issued })]);
    assert.equal(runs[0].created + runs[1].created, 4, 'Thamel, Pokhara, Newbie, Free; not the pending hotel');
    assert.equal(await HotelBill.countDocuments({ periodKey: '2026-10' }), 4);
    assert.equal((await billing.generateBills('2026-10', { now: issued })).created, 0);

    const t = await HotelBill.findOne({ hotel: thamel._id }).lean();
    assert.deepEqual(t.lines.map((l) => l.reference.startsWith('SH-1000') ? 'SH-1000' : l.roomChargePaisa).sort(), [200000, 500000, 'SH-1000'].sort());
    const l1000 = t.lines.find((l) => l.reference === 'SH-1000');
    assert.equal(l1000.roomChargePaisa, 100000, 'Rs 1,000 room, not Rs 1,130');
    assert.equal(l1000.commissionPaisa, 10000, '10% = Rs 100');
    assert.equal(t.commissionPaisa, 10000 + 20000 + 50000);
    assert.equal(t.listingFeePaisa, 300000);
    assert.equal(t.vatPaisa, Math.round((80000 + 300000) * 0.13));
    assert.equal(t.totalPaisa, 80000 + 300000 + t.vatPaisa);
    assert.equal(t.status, 'due');
    assert.equal(t.dueAt.getTime(), issued.getTime() + 15 * DAY);
    assert.match(t.number, /^SHB-202610-[0-9A-F]{6}$/);
    assert.ok(!t.lines.some((l) => String(l.booking) === String(room1000._id) && l.commissionPaisa !== 10000));

    const p = await HotelBill.findOne({ hotel: pokhara._id }).lean();
    assert.equal(p.lines[0].ratePercent, 8, "the hotel's own commission rule");
    assert.equal(p.commissionPaisa, 24000);
    const n = await HotelBill.findOne({ hotel: newbie._id }).lean();
    assert.equal(n.listedDays, 16);
    assert.equal(n.listingFeePaisa, Math.round(300000 * 16 / 31), 'pro-rated from approval');
    const f = await HotelBill.findOne({ hotel: free._id }).lean();
    assert.equal(f.status, 'no_charge');
    assert.equal(f.totalPaisa, 0);

    // The Rs 1,000 example on its own: Rs 100 + Rs 13 VAT = Rs 113.
    const one = billing.computeBill({ hotel: { _id: thamel._id, name: 'x', status: 'approved', listingFeePaisa: 0 }, key: '2026-10',
      stays: [{ _id: room1000._id, totalAmount: 1130, bookingSource: 'web', priceBreakdown: { subtotalPaisa: 100000 }, hotel: thamel._id }],
      pricer: { line: () => ({ basePaisa: 100000, rate: 10, commissionPaisa: 10000 }) }, settings: { listingFeePaisa: 0, dueDays: 15 }, now: issued });
    assert.equal(one.totalPaisa, 11300);

    // Emails: owner, hotel admin and the hotel's own address; names are escaped.
    const tBill = await HotelBill.findOne({ hotel: thamel._id });
    assert.equal((await billing.deliverBill(tBill._id)).sent, true);
    assert.equal((await billing.deliverBill(tBill._id)).sent, false, 'sent once');
    const mail = mails.at(-1);
    assert.deepEqual(mail.to.split(', ').sort(), ['ha@bill.test', 'owner@bill.test', 'thamel@front.test']);
    assert.match(mail.subject, /StayHaven bill for October 2026: Rs 4,294.00 due/);
    assert.doesNotMatch(mail.html, /<script>/);
    assert.match(mail.html, /&lt;script&gt;/);
    assert.match(mail.text, /0123456789012/);
    assert.match(mail.text, new RegExp(tBill.number));
    // A failing send is retried later, not lost.
    mailDown = true;
    const pBill = await HotelBill.findOne({ hotel: pokhara._id });
    const failed = await billing.deliverBill(pBill._id, issued);
    assert.equal(failed.sent, false);
    const afterFail = await HotelBill.findById(pBill._id).lean();
    assert.equal(afterFail.email.lastError, 'SMTP outage');
    assert.equal(afterFail.email.nextAttemptAt.getTime(), issued.getTime() + 15 * 60000);
    mailDown = false;
    assert.equal((await call(ctrl.adminResend, { user: sa, params: { id: String(pBill._id) } })).status, 200);
    assert.ok((await HotelBill.findById(pBill._id).lean()).email.sentAt);

    // Hotel side: list, access rules, report a payment.
    const list = await call(ctrl.hotelListBills, { user: ha, params: { id: String(thamel._id) } });
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.summary.owing, 4294);
    assert.equal(list.body.payTo.accountNumber, '0123456789012');
    assert.equal((await call(ctrl.hotelListBills, { user: ha, params: { id: String(pokhara._id) } })).status, 404, 'not assigned');
    assert.equal((await call(ctrl.hotelGetBill, { user: owner, params: { id: String(pokhara._id), billId: String(tBill._id) } })).status, 404, 'bill of another hotel');
    const pay = (body, user = ha) => call(ctrl.hotelSubmitPayment, { user, params: { id: String(thamel._id), billId: String(tBill._id) }, body });
    assert.equal((await pay({ method: 'bank-transfer', reference: '12' })).status, 400);
    assert.equal((await pay({ method: 'crypto', reference: 'NB-778123' })).status, 400);
    assert.equal((await pay({ method: 'bank-transfer', reference: { $gt: '' } })).status, 400);
    const [s1, s2] = await Promise.all([pay({ method: 'bank-transfer', reference: 'NB-778123' }), pay({ method: 'qr', reference: 'NB-778124' })]);
    assert.deepEqual([s1.status, s2.status].sort(), [200, 409], 'reported once');
    assert.ok(await Notification.exists({ user: sa._id, type: 'payment_received' }));

    // Superadmin: payment not found → back to due, hotel told why.
    assert.equal((await call(ctrl.adminReject, { user: sa, params: { id: String(tBill._id) }, body: { reason: 'no' } })).status, 400);
    const rej = await call(ctrl.adminReject, { user: sa, params: { id: String(tBill._id) }, body: { reason: 'No transfer with that reference on 2 Nov' } });
    assert.equal(rej.status, 200);
    assert.equal(rej.body.data.status, 'due');
    assert.equal(rej.body.data.rejections.length, 1);
    assert.ok(await waitFor(() => mails.some((m) => /could not find your payment/.test(m.subject))), 'the hotel is emailed why');
    assert.equal((await pay({ method: 'bank-transfer', reference: 'NB-778999' })).status, 200);
    const ok = await call(ctrl.adminConfirm, { user: sa, params: { id: String(tBill._id) } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.status, 'paid');
    assert.equal((await call(ctrl.adminConfirm, { user: sa, params: { id: String(tBill._id) } })).status, 409);
    assert.equal((await call(ctrl.adminVoid, { user: sa, params: { id: String(tBill._id) }, body: { reason: 'Changed my mind' } })).status, 409, 'paid bills stay');
    assert.equal((await pay({ method: 'bank-transfer', reference: 'NB-000001' })).status, 409);

    // Marking paid straight from "due" needs the bank reference.
    assert.equal((await call(ctrl.adminConfirm, { user: sa, params: { id: String(pBill._id) }, body: {} })).status, 400);
    assert.equal((await call(ctrl.adminConfirm, { user: sa, params: { id: String(pBill._id) }, body: { reference: 'STMT-55', method: 'bank-transfer' } })).status, 200);

    // Recalculate after a late correction: old bill void, new number, new amount.
    await stay(newbie, npt(2026, 10, 25), 1130, { priceBreakdown: { subtotalPaisa: 100000, taxRate: 13 } });
    const nBill = await HotelBill.findOne({ hotel: newbie._id, status: 'due' });
    await suite.test('a failed replacement leaves the original invoice payable', async (st) => {
      st.mock.method(HotelBill, 'create', async () => { throw new Error('replacement write failed'); }, { times: 1 });
      await assert.rejects(billing.recalculateBill(nBill._id, sa, issued), /replacement write failed/);
      const original = await HotelBill.findById(nBill._id).lean();
      assert.equal(original.status, 'due');
      assert.equal(original.voidedAt, undefined);
      assert.equal(original.totalPaisa, nBill.totalPaisa);
      assert.equal(await HotelBill.countDocuments({ hotel: newbie._id }), 1);
    });
    await suite.test('a hotel no longer eligible for a bill retains its existing invoice', async () => {
      const zero = await HotelBill.findOne({ hotel: free._id });
      await Hotel.updateOne({ _id: free._id }, { status: 'pending' });
      await assert.rejects(billing.recalculateBill(zero._id, sa, issued), /No replacement/);
      assert.equal((await HotelBill.findById(zero._id)).status, 'no_charge');
      await Hotel.updateOne({ _id: free._id }, { status: 'approved' });
    });
    const recalc = await call(ctrl.adminRecalculate, { user: sa, params: { id: String(nBill._id) } });
    assert.equal(recalc.status, 200);
    assert.match(recalc.body.data.number, /-2$/);
    assert.equal(recalc.body.data.commission, 100);
    assert.equal((await HotelBill.findById(nBill._id).lean()).status, 'void');
    assert.equal(await HotelBill.countDocuments({ hotel: newbie._id, status: { $ne: 'void' } }), 1);

    // Reminders: 3 days before, on the day, and once overdue (also tells superadmins).
    const live = await HotelBill.findOne({ hotel: newbie._id, status: 'due' });
    assert.ok(live.replaces.equals(nBill._id));
    await billing.deliverBill(live._id);
    const due = live.dueAt.getTime();
    await waitFor(() => mails.some((m) => /Payment received/.test(m.subject)));
    await new Promise((r) => setTimeout(r, 100));
    const before = mails.length;
    assert.equal(await billing.sendReminders(new Date(due - 5 * DAY)), 0);
    assert.equal(await billing.sendReminders(new Date(due - 2 * DAY)), 1);
    assert.equal(await billing.sendReminders(new Date(due - 1 * DAY)), 0, 'once');
    assert.equal(await billing.sendReminders(new Date(due + 3600000)), 1);
    assert.equal(await billing.sendReminders(new Date(due + 2 * DAY)), 1);
    assert.equal(await billing.sendReminders(new Date(due + 9 * DAY)), 0);
    const subjects = mails.slice(before).map((m) => m.subject);
    assert.equal(subjects.length, 3, subjects.join(' | '));
    [/^Reminder:/, /^StayHaven /, /^Overdue:/].forEach((re, i) => assert.match(subjects[i], re));
    assert.ok(await Notification.exists({ user: sa._id, type: 'payment_failed' }));

    // Superadmin list and totals.
    const all = await call(ctrl.adminListBills, { user: sa, query: { status: 'all', period: '2026-10' } });
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 5, 'including the voided one');
    assert.equal((await call(ctrl.adminListBills, { user: sa, query: { status: 'bogus' } })).status, 400);
    assert.equal((await call(ctrl.adminListBills, { user: sa, query: { status: 'all', search: 'pokhara' } })).body.total, 1);
    assert.equal((await call(ctrl.adminGetBill, { user: sa, params: { id: 'nope' } })).status, 404);

    // Per-hotel fee override: set, clear, validate.
    assert.equal((await call(ctrl.adminSetHotelFee, { user: sa, params: { hotelId: String(pokhara._id) }, body: { listingFee: 1500 } })).status, 200);
    assert.equal((await Hotel.findById(pokhara._id).lean()).listingFeePaisa, 150000);
    assert.equal((await call(ctrl.adminSetHotelFee, { user: sa, params: { hotelId: String(pokhara._id) }, body: { listingFee: null } })).status, 200);
    assert.equal((await Hotel.findById(pokhara._id).lean()).listingFeePaisa, null);
    assert.equal((await call(ctrl.adminSetHotelFee, { user: sa, params: { hotelId: String(pokhara._id) }, body: { listingFee: 'abc' } })).status, 400);

    // A paid website reservation accrues immediately, then moves once onto its bill.
    const testHotel = await mkHotel('Website Commission', { listingFeePaisa: 0 });
    const october = npt(2026, 10, 12);
    const hotelSummary = async () => (await call(ctrl.hotelListBills, { user: owner, params: { id: String(testHotel._id) } })).body.summary;
    const adminSummary = async () => (await call(ctrl.adminListBills, { user: sa })).body.summary.unbilled;
    const beforeBooking = await adminSummary();
    const paid = await stay(testHotel, october, 1130, { status: 'Confirmed', paymentMethod: 'khalti', paymentCollector: 'hotel' });
    for (const bookingSource of ['admin', 'Walk-in', 'Website', 'Booking.com', 'mobile', 'api']) {
      await stay(testHotel, october, 1130, { bookingSource });
    }
    await stay(testHotel, october, 1130, { status: 'No-Show' });
    await stay(testHotel, october, 1130, { status: 'Pending' });
    await stay(testHotel, october, 1130, { status: 'Confirmed', paymentStatus: 'unpaid' });
    await stay(testHotel, october, 1130, { paymentCollector: 'stayhaven' });
    const expectedCommission = { amount: 100, roomAmount: 1000, count: 1 };
    assert.deepEqual((await hotelSummary()).unbilled, expectedCommission);
    assert.deepEqual(await adminSummary(), { amount: beforeBooking.amount + 100, roomAmount: beforeBooking.roomAmount + 1000, count: beforeBooking.count + 1 });
    await Booking.updateOne({ _id: paid._id }, { status: 'Checked-In' });
    assert.deepEqual((await hotelSummary()).unbilled, expectedCommission);
    await Booking.updateOne({ _id: paid._id }, { status: 'Checked-Out' });
    assert.deepEqual((await hotelSummary()).unbilled, expectedCommission);
    await billing.generateBills('2026-10', { hotelId: testHotel._id, now: issued });
    const afterInvoice = await hotelSummary();
    assert.deepEqual(afterInvoice.unbilled, { amount: 0, roomAmount: 0, count: 0 });
    assert.equal(afterInvoice.owing, 113);
    assert.deepEqual(await adminSummary(), beforeBooking);

    // The background run: the first run on a database starts billing from the
    // current month; the 1st of the next month bills it automatically.
    await HotelBill.deleteMany({});
    await PlatformSettings.updateOne({ _id: 'singleton' }, { $set: { 'hotelBilling.lastGeneratedPeriod': '' } });
    await billing.hotelBillingTick(npt(2026, 11, 20));
    assert.equal(await HotelBill.countDocuments(), 0, 'no surprise bill for October');
    await billing.hotelBillingTick(npt(2026, 12, 1, 1));
    assert.equal((await PlatformSettings.findById('singleton').lean()).hotelBilling.lastGeneratedPeriod, '2026-11');
    assert.ok(await HotelBill.countDocuments({ periodKey: '2026-11' }) >= 4);
    await billing.hotelBillingTick(npt(2026, 12, 1, 2));
    assert.equal(await HotelBill.countDocuments({ periodKey: '2026-11', 'email.sentAt': null }), 0, 'all emailed');
    await suite.test('catch-up checkpoints complete months and retries partially billed months across a year boundary', async (st) => {
      const resume = npt(2027, 3, 1, 0);
      const checkpoint = async () => (await billing.getBillingSettings()).lastGeneratedPeriod;
      const count = (periodKey) => HotelBill.countDocuments({ periodKey });
      const eligible = await count('2026-11');
      const create = HotelBill.create.bind(HotelBill);
      let january = 0;
      const write = st.mock.method(HotelBill, 'create', async (docs, options) => {
        if (docs[0].periodKey === '2027-01' && ++january === 2) throw new Error('January interrupted');
        return create(docs, options);
      });
      await assert.rejects(billing.hotelBillingTick(resume), /January interrupted/);
      write.mock.restore();
      assert.equal(await checkpoint(), '2026-12');
      assert.equal(await count('2026-12'), eligible);
      assert.equal(await count('2027-01'), 1);
      assert.equal(await count('2027-02'), 0);
      const partial = await HotelBill.findOne({ periodKey: '2027-01' });
      await Promise.all([billing.hotelBillingTick(resume), billing.hotelBillingTick(resume)]);
      await billing.hotelBillingTick(resume);
      assert.equal(await checkpoint(), '2027-02');
      assert.ok(await HotelBill.exists({ _id: partial._id, status: partial.status }));
      for (const key of ['2026-12', '2027-01', '2027-02']) assert.equal(await count(key), eligible);
      assert.equal(await count('2027-03'), 0);
    });
    void pending;
  });
});
