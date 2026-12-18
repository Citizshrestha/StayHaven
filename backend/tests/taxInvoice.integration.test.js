import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { registerStay } from './helpers/registeredGuests.js';

// One bill per stay: the room and its room service on one tax invoice, issued
// at check-out with the next number of the hotel's series for the fiscal
// year, never changed afterwards, printed as original then copies.
test('tax invoices against an owned ephemeral replica set', { timeout: 900000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Company } = await import('../models/company.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { MenuItem } = await import('../models/menuItem.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { DiningSession } = await import('../models/diningSession.schema.js');
    const { TaxInvoice, TaxInvoiceCounter } = await import('../models/taxInvoice.schema.js');
    const reception = await import('../controllers/receptionController.js');
    const bookings = await import('../controllers/bookingController.js');
    const batch = await import('../controllers/batchController.js');
    const bills = await import('../controllers/taxInvoiceController.js');
    const settings = await import('../controllers/hotelPaymentSettingsController.js');
    const orders = await import('../controllers/orderController.js');
    const dining = await import('../services/diningSessionService.js');
    const { issueStayInvoice } = await import('../services/taxInvoice.js');
    const { releaseOverdueStays } = await import('../services/overdueStays.js');
    const { toBs, fiscalYearOf } = await import('../utils/nepaliCalendar.js');
    const { bookingQuote } = await import('../utils/paymentMoney.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, headers: {},
        status(c) { this.statusCode = c; return this; },
        set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
        send(body) { resolve({ status: this.statusCode, body, headers: this.headers }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message, code: err.code } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const FY = fiscalYearOf(toBs(new Date())).label;
    const num = (serial, prefix = '') => `${prefix ? `${prefix}-` : ''}${FY}-${String(serial).padStart(4, '0')}`;
    let seq = 0;

    async function fixtures({ taxId = 'PAN-601234567', hotels = 1 } = {}) {
      seq += 1;
      const ownerId = new mongoose.Types.ObjectId();
      const company = await Company.create({
        name: `Thamel Stays ${seq}`, legalName: 'Thamel Stays Pvt. Ltd.', type: 'hotel', owner: ownerId, ...(taxId ? { taxId } : {}),
        address: { street: 'Chaksibari Marg', city: 'Kathmandu', state: 'Bagmati', country: 'Nepal', postalCode: '44600' },
        contact: { phone: '014000000', email: `office${seq}@thamel.test` },
      });
      const mkUser = (role, name, extra = {}) => User.create({
        fullname: name, username: `${role}-${seq}-${name}`.toLowerCase(), email: `${role}${seq}${name}@x.test`.toLowerCase(),
        password: 'isolated-tests-only', contact: '9800000000', ...extra,
      });
      const owner = await mkUser('owner', 'Owner', { _id: ownerId, companyRole: 'owner', company: company._id });
      const made = [];
      for (let h = 0; h < hotels; h += 1) {
        made.push(await Hotel.create({
          company: company._id, owner: owner._id, name: h === 0 ? 'Thamel Garden Hotel' : `Branch ${h}`, description: 'fixture', category: 'Hotel', starRating: 3,
          location: { city: 'Kathmandu', address: h === 0 ? 'Chaksibari Marg, Thamel' : `Street ${h}` }, contact: { phone: '014111111', email: `h${h}@thamel.test` },
          images: ['https://tests.invalid/h.jpg'], priceRange: { min: 1000, max: 6000 }, status: 'approved', isActive: true,
          restaurantBilling: { taxRate: 13, serviceChargeRate: 10, taxOnServiceCharge: true },
        }));
      }
      const hotel = made[0];
      const allHotels = made.map((x) => x._id);
      const staffOf = (role, name, assigned = allHotels) => mkUser(role, name, { companyRole: role, company: company._id, assignedProperties: assigned, isActive: true });
      const desk = await staffOf('receptionist', 'Rita', [hotel._id]);
      const manager = await staffOf('manager', 'Mona');
      const waiter = await staffOf('waiter', 'Wendy', [hotel._id]);
      const ownerUser = await User.findByIdAndUpdate(owner._id, { assignedProperties: allHotels }, { new: true });
      const momo = await MenuItem.create({ hotel: hotel._id, name: 'Chicken Momo', category: 'Snacks', price: 300 });
      const tea = await MenuItem.create({ hotel: hotel._id, name: 'Masala Tea', category: 'Drinks', price: 100 });
      let roomNo = 100;
      const stay = async ({ hotelDoc = hotel, nights = 2, price = 5500, status = 'Checked-In', checkOut = null, paid = false, name = 'Sita Gurung' } = {}) => {
        roomNo += 1;
        const room = await Room.create({ hotel: hotelDoc._id, company: company._id, roomName: 'Deluxe King', roomNumber: String(roomNo), type: 'deluxe', price, status: 'occupied', maxGuests: 2 });
        const checkIn = new Date(Date.now() - 86400000 * nights);
        const quote = bookingQuote(price, nights, 13);
        return Booking.create({
          hotel: hotelDoc._id, company: company._id, room: room._id, checkIn, checkOut: checkOut || new Date(Date.now() + 3600000),
          guests: { adults: 2, children: 0 }, totalAmount: quote.totalPaisa / 100, priceBreakdown: quote, currency: 'NPR',
          paidAmount: paid ? quote.totalPaisa / 100 : 0, paymentStatus: paid ? 'paid' : 'unpaid',
          guestInfo: { name, phone: '9800000000' }, status,
        });
      };
      return { company, hotel, hotels: made, desk, manager, waiter, owner: ownerUser, momo, tea, stay };
    }

    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
      await run();
    });

    const payRoom = (f, booking, amount, method = 'cash', user = f.desk) => call(reception.recordBookingPayment, { user, params: { bookingId: String(booking._id) }, body: { amount, method } });
    const roomService = async (f, booking, items) => {
      const room = await Room.findById(booking.room).lean();
      const res = await call(orders.createOrder, { user: f.waiter, body: { hotelId: String(f.hotel._id), orderType: 'roomService', roomNumber: room.roomNumber, items } });
      assert.equal(res.status, 201, res.body.message);
      await Order.updateMany({ hotel: f.hotel._id }, { $set: { status: 'delivered' } });
      return DiningSession.findOne({ booking: booking._id, type: 'roomService' }).lean();
    };
    const payTab = (f, tab, method = 'card') => dining.recordPayment({ sessionId: tab._id, hotel: f.hotel, method, idempotencyKey: randomUUID(), user: f.desk });
    const checkOut = (f, booking, body = {}, user = f.desk) => call(reception.performCheckOut, { user, params: { bookingId: String(booking._id) }, body });
    const getBill = (f, booking, user = f.desk) => call(bills.getStayBill, { user, params: { bookingId: String(booking._id) } });

    await scenario('the stay prints as a folio until check-out, then gets one tax invoice for room and room service', async () => {
      const f = await fixtures();
      const booking = await f.stay();
      const tab = await roomService(f, booking, [{ menuItem: String(f.momo._id), quantity: 2 }, { menuItem: String(f.tea._id), quantity: 1 }]);

      // Before check-out: the guest folio, nothing issued.
      const folio = await getBill(f, booking);
      assert.equal(folio.status, 200, folio.body.message);
      assert.equal(folio.body.data.folio.kind, 'folio');
      assert.equal(folio.body.data.taxInvoice, null);
      assert.equal(folio.body.data.canIssue, false);
      assert.deepEqual(folio.body.data.sellerMissing, []);
      // 5,500 × 2 = 11,000 + 13% = 12,430; room service 700 + 70 + 13% of 770 (100.10) = 870.10.
      assert.equal(folio.body.data.folio.totals.total, 13300.1);
      assert.equal(folio.body.data.folio.balance, 13300.1);
      const early = await call(bills.issueTaxInvoice, { user: f.desk, params: { bookingId: String(booking._id) } });
      assert.equal(early.status, 409, 'no tax invoice before check-out');
      assert.match(early.body.message, /issued at check-out/);

      assert.equal((await payRoom(f, booking, 5000, 'cash')).status, 200);
      assert.equal((await payRoom(f, booking, 7430, 'card')).status, 200);
      await payTab(f, tab, 'card');

      const badPan = await checkOut(f, booking, { billTo: { name: 'Himal Treks Pvt. Ltd.', pan: '12345' } });
      assert.equal(badPan.status, 400);
      assert.equal((await Booking.findById(booking._id)).status, 'Checked-In');

      const out = await checkOut(f, booking, { billTo: { name: 'Himal Treks Pvt. Ltd.', address: 'Lakeside, Pokhara', pan: '300 400 500' } });
      assert.equal(out.status, 200, out.body.message);
      assert.equal(out.body.taxInvoice.number, num(1));
      assert.match(out.body.message, new RegExp(`Tax invoice ${num(1).replace('/', '\\/')} issued`));

      const inv = await TaxInvoice.findOne({ booking: booking._id }).lean();
      assert.equal(inv.title, 'TAX INVOICE');
      assert.equal(inv.fiscalYear, FY);
      assert.equal(inv.serial, 1);
      assert.match(inv.issuedDateBs, /^20\d\d-\d\d-\d\d$/);
      assert.deepEqual(inv.seller, { name: 'Thamel Garden Hotel', legalName: 'Thamel Stays Pvt. Ltd.', address: 'Chaksibari Marg, Thamel, Kathmandu', pan: '601234567', phone: '014111111', email: 'h0@thamel.test' });
      assert.deepEqual(inv.buyer, { name: 'Himal Treks Pvt. Ltd.', address: 'Lakeside, Pokhara', pan: '300400500' });
      assert.equal(inv.issuedByName, 'Rita');

      const byKind = (k) => inv.lines.filter((l) => l.kind === k);
      assert.deepEqual(byKind('room').map((l) => [l.quantity, l.rate, l.amount, l.vatRate]), [[2, 5500, 11000, 13]]);
      assert.match(byKind('room')[0].description, /^Accommodation: Deluxe King, Room \d+$/);
      assert.deepEqual(byKind('roomService').map((l) => [l.description, l.quantity, l.rate, l.amount]).sort(),
        [['Room service: Chicken Momo', 2, 300, 600], ['Room service: Masala Tea', 1, 100, 100]]);
      assert.deepEqual(byKind('serviceCharge').map((l) => [l.amount, l.vatRate]), [[70, 13]]);
      assert.deepEqual(inv.vat, [{ rate: 13, taxable: 11770, vat: 1530.1 }]);
      assert.deepEqual({ ...inv.totals, inWords: undefined }, { gross: 11770, discount: 0, taxable: 11770, nonTaxable: 0, vat: 1530.1, total: 13300.1, inWords: undefined });
      assert.equal(inv.totals.inWords, 'Rupees Thirteen Thousand Three Hundred and Ten Paisa Only');
      assert.equal(inv.paid, 13300.1);
      assert.equal(inv.balance, 0);
      assert.deepEqual(inv.payments.map((p) => [p.method, p.amount]).sort(), [['Card', 8300.1], ['Cash', 5000]]);
      assert.equal(String(inv.sources.diningSessions[0]), String(tab._id));

      // The bill now carries the invoice, and can't be issued twice.
      const after = await getBill(f, booking);
      assert.equal(after.body.data.taxInvoice.number, num(1));
      assert.equal(after.body.data.canIssue, false);
      const again = await call(bills.issueTaxInvoice, { user: f.desk, params: { bookingId: String(booking._id) } });
      assert.equal(again.status, 200);
      assert.equal(again.body.data.number, num(1));
      assert.equal(await TaxInvoice.countDocuments(), 1);
      assert.equal((await TaxInvoiceCounter.findOne({ hotel: f.hotel._id }).lean()).seq, 1);

      // Bill-to can't change once issued.
      const late = await call(bills.saveBillTo, { user: f.desk, params: { bookingId: String(booking._id) }, body: { name: 'Someone else' } });
      assert.equal(late.status, 409);
    });

    await scenario('numbers run per hotel without gaps, also when twenty stays check out at once', async () => {
      const f = await fixtures({ hotels: 2 });
      // Hotels sharing the company PAN must use different prefixes.
      const branch = f.hotels[1];
      const set = (hotelDoc, body, user = f.owner) => call(settings.saveTaxDetails, { user, params: { id: String(hotelDoc._id) }, body });
      assert.equal((await set(f.hotel, { legalName: 'Thamel Stays Pvt. Ltd.', pan: '601234567', address: 'Thamel, Kathmandu', prefix: 'THM' })).status, 200);
      const clash = await set(branch, { legalName: 'Thamel Stays Pvt. Ltd.', pan: '601234567', address: 'Lakeside', prefix: 'thm' });
      assert.equal(clash.status, 409);
      assert.match(clash.body.message, /Thamel Garden Hotel uses the same PAN and prefix THM/);
      assert.equal((await set(branch, { legalName: 'Thamel Stays Pvt. Ltd.', pan: '601234567', address: 'Lakeside, Pokhara', prefix: 'PKR' })).status, 200);
      const view = await call(settings.getPaymentSettings, { user: f.owner, params: { id: String(branch._id) } });
      assert.equal(view.body.data.taxInvoice.prefix, 'PKR');
      assert.deepEqual(view.body.data.taxInvoice.missing, []);

      const stays = [];
      for (let i = 0; i < 20; i += 1) stays.push(await f.stay({ paid: true }));
      const results = await Promise.all(stays.map((b) => checkOut(f, b)));
      for (const r of results) assert.equal(r.status, 200, r.body.message);
      const serials = (await TaxInvoice.find({ hotel: f.hotel._id }).lean()).map((i) => i.serial).sort((a, b) => a - b);
      assert.deepEqual(serials, Array.from({ length: 20 }, (_, i) => i + 1), 'twenty invoices, numbered 1 to 20 with no gaps');
      assert.ok(results.every((r) => r.body.taxInvoice?.number?.startsWith(`THM-${FY}-`)));

      // The branch has its own series.
      const there = await f.stay({ hotelDoc: branch, paid: true });
      const out = await checkOut(f, there, {}, f.manager);
      assert.equal(out.status, 200, out.body.message);
      assert.equal(out.body.taxInvoice.number, num(1, 'PKR'));

      // Five desks asking for the same stay's invoice at once get one invoice and use one number.
      const extra = await f.stay({ paid: true });
      await Booking.updateOne({ _id: extra._id }, { status: 'Checked-Out' });
      const same = await Promise.all(Array.from({ length: 5 }, () => call(bills.issueTaxInvoice, { user: f.desk, params: { bookingId: String(extra._id) } })));
      assert.deepEqual(same.map((r) => r.status).sort(), [200, 200, 200, 200, 201]);
      assert.equal(new Set(same.map((r) => r.body.data.number)).size, 1);
      assert.equal(same[0].body.data.number, num(21, 'THM'));
      assert.equal((await TaxInvoiceCounter.findOne({ hotel: f.hotel._id }).lean()).seq, 21, 'no number was skipped');
    });

    await scenario('a second hotel on the same PAN gets its own prefix even before anyone sets one', async () => {
      const f = await fixtures({ hotels: 2 });
      const branch = f.hotels[1];
      const here = await f.stay({ paid: true });
      const there = await f.stay({ hotelDoc: branch, paid: true });
      const a = await checkOut(f, here);
      const b = await checkOut(f, there, {}, f.manager);
      const auto = `H${String(branch._id).toUpperCase().slice(-4)}`;
      assert.equal(a.body.taxInvoice.number, num(1), 'the first hotel keeps plain numbers');
      assert.equal(b.body.taxInvoice.number, num(1, auto), 'the second gets an automatic prefix, so the PAN never repeats a number');
      const view = await call(settings.getPaymentSettings, { user: f.owner, params: { id: String(branch._id) } });
      assert.equal(view.body.data.taxInvoice.effective.prefix, auto);
      assert.equal(view.body.data.taxInvoice.prefix, '');
      // The automatic prefix can't be taken by the other hotel.
      const taken = await call(settings.saveTaxDetails, { user: f.owner, params: { id: String(f.hotel._id) }, body: { legalName: 'Thamel Stays Pvt. Ltd.', pan: '601234567', address: 'Thamel', prefix: auto } });
      assert.equal(taken.status, 409);
    });

    await scenario('the series restarts on 1 Shrawan', async () => {
      const f = await fixtures();
      const a = await f.stay({ paid: true, status: 'Checked-Out' });
      const b = await f.stay({ paid: true, status: 'Checked-Out' });
      const c = await f.stay({ paid: true, status: 'Checked-Out' });
      // 23:59 and 00:00 in Kathmandu at the end of fiscal year 2082/83.
      const last = (await issueStayInvoice(a._id, { now: '2026-07-16T18:14:00Z' })).invoice;
      const first = (await issueStayInvoice(b._id, { now: '2026-07-16T18:15:00Z' })).invoice;
      const second = (await issueStayInvoice(c._id, { now: '2026-07-17T05:00:00Z' })).invoice;
      assert.deepEqual([last.number, last.issuedDateBs], ['2082/83-0001', '2083-03-32']);
      assert.deepEqual([first.number, first.issuedDateBs], ['2083/84-0001', '2083-04-01']);
      assert.equal(second.number, '2083/84-0002');
      assert.equal(last.issuedByName, 'StayHaven (automatic check-out)');
    });

    await scenario('an issued invoice cannot be changed or deleted; prints are original then copies; a manager cancels and the desk reissues', async () => {
      const f = await fixtures();
      const booking = await f.stay({ paid: true });
      const out = await checkOut(f, booking);
      const id = out.body.taxInvoice._id;
      const doc = await TaxInvoice.findById(id);

      await assert.rejects(TaxInvoice.updateOne({ _id: id }, { $set: { 'totals.total': 1 } }), /cannot be changed/);
      await assert.rejects(TaxInvoice.updateOne({ _id: id }, { $set: { status: 'issued', buyer: { name: 'X' } } }), /cannot be changed/);
      await assert.rejects(TaxInvoice.findOneAndUpdate({ _id: id }, [{ $set: { serial: 9 } }], { updatePipeline: true }), /cannot be changed/);
      await assert.rejects(TaxInvoice.deleteOne({ _id: id }), /cannot be deleted/);
      await assert.rejects(TaxInvoice.deleteMany({}), /cannot be deleted/);
      await assert.rejects(doc.deleteOne(), /cannot be deleted/);
      doc.buyer.name = 'Changed';
      await assert.rejects(doc.save(), /cannot be changed/);
      await assert.rejects(TaxInvoice.replaceOne({ _id: id }, { number: 'x' }), /cannot be changed/);
      assert.equal((await TaxInvoice.findById(id).lean()).buyer.name, 'Sita Gurung');

      const print = () => call(bills.printTaxInvoice, { user: f.desk, params: { invoiceId: id } });
      assert.equal((await print()).body.data.copy, 0);
      assert.equal((await print()).body.data.copy, 1);
      const third = await print();
      assert.equal(third.body.data.copy, 2);
      assert.equal(third.body.data.printCount, 3);
      assert.equal((await TaxInvoice.findById(id).lean()).prints.length, 3);

      const cancel = (body, user = f.manager) => call(bills.cancelTaxInvoiceHandler, { user, params: { invoiceId: id }, body });
      assert.equal((await cancel({ reason: 'x' })).status, 400);
      const ok = await cancel({ reason: 'Buyer PAN was missing' });
      assert.equal(ok.status, 200, ok.body.message);
      assert.equal(ok.body.data.status, 'cancelled');
      assert.equal(ok.body.data.creditNote.number, 'CN-' + num(1));
      const printCredit = user => call(bills.printTaxInvoice, { user, params: { invoiceId: id }, body: { creditNote: true } });
      const credit = await printCredit(f.desk);
      assert.equal(credit.body.data.originalNumber, num(1));
      assert.equal(credit.body.data.totals.total, 12430);
      assert.equal(credit.body.data.kind, 'credit-note');
      assert.equal(credit.body.data.copy, 0);
      assert.equal((await printCredit(f.desk)).body.data.copy, 1);
      assert.equal((await TaxInvoice.findById(id)).printCount, 3);
      assert.equal((await printCredit((await fixtures({ taxId: 'PAN-608888888' })).desk)).status, 404);
      await assert.rejects(TaxInvoice.updateOne({ _id: id }, { $set: { 'creditNote.number': 'changed' } }), /cannot be changed/);
      assert.equal((await cancel({ reason: 'Buyer PAN was missing' })).status, 409);

      // Now the desk can correct who it's made out to and issue a new one.
      const billTo = await call(bills.saveBillTo, { user: f.desk, params: { bookingId: String(booking._id) }, body: { name: 'Everest Tours', pan: '609876543', address: 'Durbar Marg' } });
      assert.equal(billTo.status, 200, billTo.body.message);
      const bill = await getBill(f, booking);
      assert.equal(bill.body.data.canIssue, true);
      assert.equal(bill.body.data.cancelled[0].number, num(1));
      const re = await call(bills.issueTaxInvoice, { user: f.desk, params: { bookingId: String(booking._id) } });
      assert.equal(re.status, 201, re.body.message);
      assert.equal(re.body.data.number, num(2));
      assert.equal(re.body.data.replacesNumber, num(1));
      assert.deepEqual(re.body.data.buyer, { name: 'Everest Tours', address: 'Durbar Marg', pan: '609876543' });
      assert.equal(await TaxInvoice.countDocuments({ booking: booking._id }), 2, 'the cancelled one stays on record');

      // The book includes the original, its credit and the replacement.
      const bs = toBs(new Date());
      const list = await call(bills.listTaxInvoices, { user: f.desk, query: {} });
      assert.equal(list.status, 200, list.body.message);
      assert.deepEqual(list.body.data.invoices.map((r) => [r.number, r.status]), [[num(1), 'cancelled'], [num(2), 'issued']]);
      assert.equal(list.body.data.summary.issued, 1);
      assert.equal(list.body.data.summary.total, 12430);
      assert.equal(list.body.data.month.year, bs.year);
      const csv = await call(bills.exportSalesBook, { user: f.manager, query: { bsYear: String(bs.year), bsMonth: String(bs.month) } });
      assert.equal(csv.status, 200);
      const rows = csv.body.replace(/^\uFEFF/, '').trim().split('\r\n');
      assert.equal(rows.length, 4);
      assert.ok(rows[1].includes(num(1) + ',Sita Gurung,,12430.00,0.00,11000.00,1430.00,Issued'));
      assert.ok(rows[3].includes('CN-' + num(1) + ',Sita Gurung,,-12430.00,0.00,-11000.00,-1430.00,Credit note,Reverses ' + num(1)));
      assert.match(rows[2], new RegExp(`${num(2).replace('/', '\\/')},Everest Tours,609876543,12430.00,0.00,11000.00,1430.00,Issued,Replaces ${num(1).replace('/', '\\/')}`));
    });

    await scenario('another hotel cannot see or print the invoice', async () => {
      const a = await fixtures();
      const b = await fixtures({ taxId: 'PAN-602000000' });
      const booking = await a.stay({ paid: true });
      const out = await checkOut(a, booking);
      assert.equal((await getBill(b, booking)).status, 404);
      assert.equal((await call(bills.printTaxInvoice, { user: b.desk, params: { invoiceId: out.body.taxInvoice._id } })).status, 404);
      assert.equal((await call(bills.cancelTaxInvoiceHandler, { user: b.manager, params: { invoiceId: out.body.taxInvoice._id }, body: { reason: 'not mine at all' } })).status, 404);
      const list = await call(bills.listTaxInvoices, { user: b.desk, query: {} });
      assert.equal(list.body.data.invoices.length, 0);
    });

    await scenario('every way out issues the invoice: express, batch, the automatic overnight check-out and stays continued at check-in', async () => {
      const f = await fixtures();
      const express = await f.stay({ paid: true });
      const r1 = await call(bookings.expressCheckOut, { user: f.desk, body: { bookingId: String(express._id), billTo: { name: 'Nepal Tours', pan: '301234567' } } });
      assert.equal(r1.status, 200, r1.body.message);
      assert.equal(r1.body.taxInvoice.number, num(1));
      assert.equal((await TaxInvoice.findOne({ booking: express._id }).lean()).buyer.pan, '301234567');

      const two = [await f.stay({ paid: true }), await f.stay({ paid: true })];
      const r2 = await call(batch.bulkCheckOut, { user: f.desk, body: { bookingIds: two.map((b) => String(b._id)) } });
      assert.equal(r2.status, 200, JSON.stringify(r2.body));
      assert.deepEqual(r2.body.data?.success?.map((s) => s.taxInvoice) ?? r2.body.results?.success?.map((s) => s.taxInvoice), [num(2), num(3)]);

      // A paid stay two days past its check-out date is closed overnight and invoiced.
      const overdue = await f.stay({ paid: true, checkOut: new Date(Date.now() - 2 * 86400000) });
      const released = await releaseOverdueStays({ hotelId: f.hotel._id, summaryOver: 100 });
      assert.equal(released.released, 1);
      const auto = await TaxInvoice.findOne({ booking: overdue._id }).lean();
      assert.equal(auto.number, num(4));
      assert.equal(auto.issuedByName, 'StayHaven (automatic check-out)');

      // The same guest stays on in the room under a new booking: the earlier stay ends and is invoiced.
      const earlier = await f.stay({ paid: true });
      const quote = bookingQuote(5500, 1, 13);
      const next = await Booking.create({
        hotel: f.hotel._id, company: f.company._id, room: earlier.room, checkIn: new Date(), checkOut: new Date(Date.now() + 86400000),
        guests: { adults: 2, children: 0 }, totalAmount: quote.totalPaisa / 100, priceBreakdown: quote, currency: 'NPR',
        guestInfo: { name: 'Sita Gurung', phone: '9800000000' }, status: 'Confirmed',
      });
      await registerStay(next);
      const r3 = await call(reception.performCheckIn, { user: f.desk, params: { bookingId: String(next._id) }, body: { endPreviousStay: String(earlier._id) } });
      assert.equal(r3.status, 200, r3.body.message);
      assert.equal((await Booking.findById(earlier._id).lean()).status, 'Checked-Out');
      assert.equal((await TaxInvoice.findOne({ booking: earlier._id }).lean()).number, num(5));
      assert.equal(await TaxInvoice.countDocuments({ booking: next._id }), 0, 'the new stay is billed when it ends');

      // A check-out queued while the desk was offline, synced later.
      const { OperationQueue } = await import('../models/operationQueue.schema.js');
      const queued = await f.stay({ paid: true });
      await OperationQueue.create({ hotel: f.hotel._id, company: f.company._id, operationId: `OP-${randomUUID()}`, operationType: 'check-out', payload: { bookingId: String(queued._id) }, status: 'queued' });
      const synced = await call(reception.syncOperations, { user: f.desk });
      assert.equal(synced.status, 200, synced.body.message);
      assert.equal((await TaxInvoice.findOne({ booking: queued._id }).lean()).number, num(6));
    });

    await scenario('restaurant invoices use only matching settled receipts and share the hotel series', async () => {
      const f = await fixtures({ hotels: 2 });
      const { upgradeInvoiceIndexes } = await import('../migrations/restaurantInvoiceIndexes.mjs');
      await TaxInvoice.collection.createIndex({ booking: 1 }, { unique: true, partialFilterExpression: { status: 'issued' } });
      await upgradeInvoiceIndexes(TaxInvoice.collection);
      await upgradeInvoiceIndexes(TaxInvoice.collection);
      const issue = (receiptNumber, user = f.desk, extra = {}) => call(bills.issueReceiptInvoice,
        { user, body: { receiptNumber, name: 'Test Buyer', ...extra } });
      const receipt = async (receiptNumber, type, hotel = f.hotel) => {
        const tab = await DiningSession.create({
          hotel: hotel._id, company: f.company._id, type, status: 'closed', isActive: false, receiptNumber,
          charges: { taxRate: 13, serviceChargeRate: 10, taxOnServiceCharge: false },
          discount: { kind: 'amount', value: 20 }, payments: [{ method: 'cash', amount: 221.4 }],
          totals: { subtotal: 200, discount: 20, serviceCharge: 18, tax: 23.4, total: 221.4, paid: 221.4 },
        });
        await Order.collection.insertOne({ hotel: hotel._id, session: tab._id, orderNumber: receiptNumber,
          status: 'delivered', items: [{ name: 'Tea', price: 100, quantity: 2 }] });
        return tab;
      };
      await receipt(1, 'takeaway');
      await receipt(2, 'dineIn');
      await receipt(3, 'roomService');
      await receipt(4, 'dineIn', f.hotels[1]);
      assert.equal((await issue(1, f.manager)).status, 400);
      assert.equal((await issue(1, f.desk, { pan: '12' })).status, 400);
      assert.equal((await issue(3)).status, 404);
      assert.equal((await issue(4)).status, 404);
      const pair = await Promise.all([issue(1), issue(1)]);
      assert.deepEqual(pair.map(r => r.status).sort(), [200, 201], JSON.stringify(pair.map(r => r.body.message)));
      const inv = pair[0].body.data;
      assert.equal(inv._id, pair[1].body.data._id);
      assert.equal(inv.booking, null);
      assert.equal(inv.totals.taxable, 180);
      assert.equal(inv.totals.nonTaxable, 18);
      assert.equal(inv.totals.vat, 23.4);
      assert.equal(inv.totals.total, 221.4);
      assert.equal(inv.receiptNumber, 1);
      assert.equal((await issue(2)).body.data.serial, 2);
      const cancelled = await call(bills.cancelTaxInvoiceHandler, { user: f.manager, params: { invoiceId: inv._id }, body: { reason: 'Buyer correction' } });
      assert.equal(cancelled.status, 200);
      const corrected = await issue(1, f.desk, { name: 'Corrected' });
      assert.equal(corrected.body.data.replacesNumber, inv.number);
      const list = await call(bills.listTaxInvoices, { user: f.desk, query: { search: '#1' } });
      assert.equal(list.body.data.invoices.length, 2);
      assert.equal(list.body.data.invoices.find(i => i._id === inv._id).replaced, true);
      const changed = await receipt(5, 'dineIn');
      await DiningSession.updateOne({ _id: changed._id }, { $set: { 'totals.total': 99 } });
      assert.equal((await issue(5)).status, 409);
    });

    await scenario('with no PAN anywhere the invoice is still issued and the desk is told what is missing', async () => {
      const f = await fixtures({ taxId: null });
      const booking = await f.stay({ paid: true });
      const out = await checkOut(f, booking);
      assert.equal(out.status, 200, out.body.message);
      const inv = await TaxInvoice.findById(out.body.taxInvoice._id).lean();
      assert.equal(inv.seller.pan, '');
      assert.deepEqual((await getBill(f, booking)).body.data.sellerMissing, ['PAN']);
      const view = await call(settings.getPaymentSettings, { user: f.owner, params: { id: String(f.hotel._id) } });
      assert.deepEqual(view.body.data.taxInvoice.missing, ['PAN']);
      const bad = await call(settings.saveTaxDetails, { user: f.owner, params: { id: String(f.hotel._id) }, body: { legalName: 'X Pvt. Ltd.', pan: '1234', address: 'Thamel' } });
      assert.equal(bad.status, 400);
      const desk = await call(settings.saveTaxDetails, { user: f.desk, params: { id: String(f.hotel._id) }, body: { legalName: 'X Pvt. Ltd.', pan: '123456789', address: 'Thamel' } });
      assert.equal(desk.status, 404, 'a receptionist cannot change the tax details');
    });
  });
});
