import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Finance page numbers follow how money really moves: guests pay hotels
// directly, hotels pay StayHaven its commission through monthly bills, and
// StayHaven also sells memberships. Walk-ins and bookings a hotel enters
// itself are the hotel's own business. Days are Nepal calendar days.
test('finance page shows platform money, bills owed, membership sales and hotel rates', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { HotelBill } = await import('../models/hotelBill.schema.js');
    const { MembershipPurchase } = await import('../models/membershipPurchase.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { PlatformSettings } = await import('../models/platformSettings.model.js');
    const fin = await import('../controllers/finance.controller.js');
    const { resolveFinanceDateRange, nepalDayKey } = await import('../utils/financeDateRange.js');
    const { commissionPricer } = await import('../services/platformFinance.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, headers: {},
        status(c) { this.statusCode = c; return this; },
        setHeader(k, v) { this.headers[k] = v; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
        send(body) { resolve({ status: this.statusCode, body, headers: this.headers }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, reject)).catch(reject);
    });

    await PlatformSettings.findByIdAndUpdate('singleton', { globalCommissionRate: 10 }, { upsert: true });
    const sa = await User.create({ fullname: 'Platform Admin', username: 'sa-fin', email: 'sa@fin.test', password: 'isolated-tests-only' });
    const company = new mongoose.Types.ObjectId();
    const mkHotel = (name) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: sa._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name.replace(/\W/g, '')}@fin.test` }, images: ['https://fin.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const lakeside = await mkHotel('Lakeside');
    const hilltop = await mkHotel('Hilltop');
    const day = 86400000;
    const now = new Date();
    const booking = (hotel, amount, extra = {}) => ({ hotel: hotel._id, company, room: new mongoose.Types.ObjectId(), guestInfo: { name: 'Guest' },
      checkIn: new Date(now.getTime() + 5 * day), checkOut: new Date(now.getTime() + 6 * day), guests: { adults: 1, children: 0 },
      totalAmount: amount, status: 'Confirmed', paymentStatus: 'paid', bookingSource: 'web', createdAt: new Date(now.getTime() - 2 * day), ...extra });
    // Two website bookings (1,130 each = 1,000 room + 13% VAT), one app booking,
    // and a walk-in and a reception booking that StayHaven earns nothing on.
    await Booking.collection.insertMany([
      booking(lakeside, 1130), booking(lakeside, 1130, { bookingSource: 'mobile' }), booking(hilltop, 2260),
      booking(lakeside, 5000, { bookingSource: 'Walk-in' }), booking(hilltop, 7000, { bookingSource: 'admin' }),
      booking(hilltop, 9999, { status: 'Cancelled' }),
    ]);

    // ── Overview ──
    const overview = (await call(fin.getFinanceOverview, { user: sa, query: { dateRange: '7d' } })).body.data;
    assert.equal(overview.waterfall.bookings, 3, 'only website and app bookings');
    assert.equal(overview.waterfall.grossRevenue, 4520);
    assert.equal(overview.waterfall.platformCommission, 400, '10% of the 4,000 room charges before VAT');
    assert.equal(overview.waterfall.taxes, 52, '13% VAT on the commission');
    assert.equal(overview.waterfall.netHotelPayout, 4068);

    // Bills hotels haven't paid yet: due (one overdue) and one sent for checking. Paid bills don't count.
    const bill = (hotel, status, totalPaisa, dueAt) => HotelBill.collection.insertOne({ hotel: hotel._id, status, totalPaisa, dueAt, periodKey: `2026-${Math.random()}`, number: `SHB-${Math.random()}` });
    await bill(lakeside, 'due', 56500, new Date(now.getTime() - day));
    await bill(hilltop, 'payment_submitted', 22600, new Date(now.getTime() + day));
    await bill(hilltop, 'paid', 99900, new Date(now.getTime() - 10 * day));
    // Membership sales in the period (a refused transfer and an old sale are left out).
    const sale = (pricePaisa, status, paidAt) => MembershipPurchase.collection.insertOne({ user: sa._id, tier: new mongoose.Types.ObjectId(), tierName: 'Gold', pricePaisa, status, method: 'esewa', paidAt });
    await sale(150000, 'active', new Date(now.getTime() - day));
    await sale(50000, 'rejected', new Date(now.getTime() - day));
    await sale(70000, 'active', new Date(now.getTime() - 40 * day));
    const kpis = (await call(fin.getFinanceOverview, { user: sa, query: { dateRange: '7d' } })).body.data.kpis;
    assert.deepEqual(kpis.owedByHotels, { amount: 791, count: 2, overdue: 1, awaitingCheck: 1 });
    assert.deepEqual(kpis.membershipSales, { amount: 1500, count: 1 });

    // ── Ledger and channels ──
    const ledger = (await call(fin.getRevenueByHotel, { user: sa, query: { dateRange: '7d' } })).body.data;
    assert.deepEqual(ledger.map((r) => [r.hotelName, r.bookingCount, r.grossRevenue]).sort(), [['Hilltop', 1, 2260], ['Lakeside', 2, 2260]]);
    const channels = (await call(fin.getRevenueBreakdown, { user: sa, query: { dateRange: '7d', groupBy: 'channel' } })).body.data;
    const byKey = Object.fromEntries(channels.map((c) => [c.key, c]));
    assert.equal(byKey.web.label, 'StayHaven website');
    assert.equal(byKey.web.earnsCommission, true);
    assert.equal(byKey['Walk-in'].earnsCommission, false);
    assert.equal(byKey.admin.label, 'Entered by the hotel');

    // ── Days are Nepal days ──
    const late = new Date(Date.UTC(2026, 10, 20, 20, 0)); // 01:45 on 21 Nov in Kathmandu
    assert.equal(nepalDayKey(late), '2026-11-21');
    const range = resolveFinanceDateRange({ dateRange: '7d' }, new Date('2026-11-29T10:00:00Z'));
    assert.equal(range.dayKeys.length, 7);
    assert.equal(range.dayKeys[0], '2026-11-23');
    assert.equal(range.startDate.toISOString(), '2026-11-22T18:15:00.000Z', 'starts at Nepal midnight');
    const summary = (await call(fin.getRevenueSummary, { user: sa, query: { dateRange: '7d' } })).body.data;
    assert.equal(summary.byDay.length, 7, 'every day is shown, quiet days as zero');
    assert.equal(summary.byDay.reduce((s, d) => s + d.revenue, 0), 4520);

    // ── Payment methods: refunds aren't counted as takings ──
    const txn = (type, status, amount) => ({ hotel: lakeside._id, company, type, status, amount, currency: 'NPR', method: 'khalti', createdAt: new Date(now.getTime() - day) });
    await PaymentTransaction.collection.insertMany([txn('capture', 'captured', 1130), txn('capture', 'failed', 500), txn('refund', 'captured', 300)]);
    const khalti = (await call(fin.getPaymentMethodMix, { user: sa, query: { dateRange: '7d' } })).body.data.find((m) => m.method === 'khalti');
    assert.deepEqual([khalti.count, khalti.amount, khalti.failedAmount, khalti.successRate], [2, 1130, 500, 50]);

    // ── Hotel rates ──
    const create = (body) => call(fin.createCommissionRule, { user: sa, body });
    assert.equal((await create({ scope: 'global', rate: 5 })).status, 400, 'the platform rate lives in System Configuration');
    assert.equal((await create({ hotel: 'nope', rate: 5 })).status, 400);
    assert.equal((await create({ hotel: String(lakeside._id), rate: 150 })).status, 400);
    assert.equal((await create({ hotel: String(new mongoose.Types.ObjectId()), rate: 5 })).status, 404);
    // A new rate starts now: a date in the past is not allowed to reprice old bookings.
    const made = await create({ hotel: String(lakeside._id), rate: 5, validFrom: new Date(now.getTime() - 3 * day).toISOString(), note: 'Launch deal' });
    assert.equal(made.status, 201, made.body.message);
    assert.equal(made.body.data.notes, 'Launch deal');
    assert.ok(new Date(made.body.data.validFrom) >= now, 'starts now, not three days ago');
    assert.equal((await create({ hotel: String(lakeside._id), rate: 8 })).status, 409, 'two rates for the same days are refused');
    const rules = (await call(fin.getCommissionRules, { user: sa })).body;
    assert.equal(rules.platformRate, 10);
    assert.equal(rules.data[0].applies, true);
    const soon = () => new Date(Date.now() + 1000);
    const pricer = await commissionPricer(now);
    assert.equal(pricer.line({ hotel: lakeside._id, totalAmount: 1130, bookingSource: 'web', createdAt: soon() }).rate, 5, 'new bookings pay the hotel rate');
    assert.equal(pricer.line({ hotel: lakeside._id, totalAmount: 1130, bookingSource: 'web', createdAt: new Date(now.getTime() - day) }).rate, 10,
      'bookings made before the rate keep the platform rate');
    // Changing the % of a rate that has started ends it and starts the new % now.
    const edited = await call(fin.updateCommissionRule, { user: sa, params: { id: String(made.body.data._id) }, body: { rate: 7.5 } });
    assert.equal(edited.status, 200, edited.body.message);
    assert.equal(edited.body.data.rate, 7.5);
    assert.notEqual(String(edited.body.data._id), String(made.body.data._id), 'a new rate, the old one is kept');
    assert.match(edited.body.message, /Earlier bookings keep 5%/);
    assert.equal((await call(fin.updateCommissionRule, { user: sa, params: { id: String(made.body.data._id) }, body: { rate: 6 } })).status, 409, 'an ended rate cannot change');
    assert.equal((await call(fin.updateCommissionRule, { user: sa, params: { id: String(edited.body.data._id) }, body: { scope: 'promo' } })).status, 400);
    assert.equal((await call(fin.updateCommissionRule, { user: sa, params: { id: String(edited.body.data._id) }, body: { hotel: String(hilltop._id) } })).status, 400);
    // Ending a rate keeps it for the bookings made under it, and a new rate can follow it.
    const ended = await call(fin.deleteCommissionRule, { user: sa, params: { id: String(edited.body.data._id) } });
    assert.equal(ended.status, 200);
    assert.match(ended.body.message, /ended today/);
    const again = await create({ hotel: String(lakeside._id), rate: 9 });
    assert.equal(again.status, 201, 'after ending a rate, a new one can start');
    const after = await commissionPricer(new Date());
    assert.equal(after.line({ hotel: lakeside._id, totalAmount: 1130, bookingSource: 'web', createdAt: new Date(new Date(edited.body.data.validFrom).getTime() + 1) }).rate, 7.5,
      'a booking made while 7.5% was in force keeps it');
    assert.equal(after.line({ hotel: lakeside._id, totalAmount: 1130, bookingSource: 'web', createdAt: soon() }).rate, 9);
    // A rate that never started is removed outright.
    const later = await create({ hotel: String(hilltop._id), rate: 3, validFrom: new Date(now.getTime() + 5 * day).toISOString() });
    assert.equal(later.status, 201);
    assert.equal((await call(fin.deleteCommissionRule, { user: sa, params: { id: String(later.body.data._id) } })).body.message, 'Rate removed');

    // ── Report and CSV ──
    const report = (await call(fin.getFinancialReport, { user: sa, query: { dateRange: '7d' } })).body.data;
    assert.equal(report.reduce((s, r) => s + r.bookings, 0), 3);
    assert.equal(report.reduce((s, r) => s + r.memberships, 0), 1500);
    const csv = await call(fin.getFinancialReport, { user: sa, query: { dateRange: '7d', format: 'csv' } });
    assert.match(csv.body.split('\n')[0], /^Date \(Nepal\),Bookings through StayHaven,Booking value \(paid to hotels\),StayHaven commission/);
    assert.match(csv.headers['Content-Disposition'], /stayhaven-finance-\d{4}-\d{2}-\d{2}-to-/);
  });
});
