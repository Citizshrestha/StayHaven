import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { completeAdult } from './helpers/registeredGuests.js';

test('an unpaid walk-in shows as due in the guest app; reception can send the bill to the app and the guest can then pay it', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    await import('../models/company.schema.js');
    const { checkInWalkInGuest } = await import('../controllers/bookingController.js');
    const { sendBookingBill, recordBookingPayment, getStaysDue, performCheckOut } = await import('../controllers/receptionController.js');
    const { getUserInvoices } = await import('../controllers/guestDashboardController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-sb', email: 'owner@sb.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Bill Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@sb.test' }, images: ['https://sb.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const desk = (await User.create({ fullname: 'Desk', username: 'desk-sb', email: 'd@sb.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id] })).toObject();
    const guest = (await User.create({ fullname: 'Citiz', username: 'citiz-sb', email: 'citiz@sb.test', password: 'isolated-tests-only' })).toObject();
    const room = (n) => Room.create({ hotel: hotel._id, company, roomName: `R${n}`, roomNumber: String(n), type: 'double', price: 1300 });
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

    const walkIn = await call(checkInWalkInGuest, { user: desk, body: {
      guestName: 'Mina Shrestha', guestPhone: '9845111646', guestEmail: 'citiz@sb.test', roomId: String((await room(5))._id),
      hotelId: String(hotel._id), checkOutDate: tomorrow, paymentMethod: 'cash', guests: [completeAdult('Mina Shrestha')] } });
    assert.equal(walkIn.status, 201, walkIn.body.message);
    const booking = await Booking.findById(walkIn.body.booking._id).lean();
    assert.equal(String(booking.user), String(guest._id), 'the walk-in is linked to the guest account');
    const due = booking.totalAmount;

    // Before any bill: the guest sees the stay as owed, not "all settled".
    let bills = await call(getUserInvoices, { user: guest });
    assert.equal(bills.body.outstandingBalance, due);
    const row = bills.body.data.find((r) => r.orderType === 'stay-due');
    assert.ok(row, 'an unbilled stay row');
    assert.equal(row.balance, due);
    assert.equal(row.payable, false);
    assert.equal(row.roomNumber, '5');

    // Reception sends the bill to the guest app.
    const sent = await call(sendBookingBill, { user: desk, params: { bookingId: String(booking._id) }, body: { channels: ['app'] } });
    assert.equal(sent.status, 200, sent.body.message);
    assert.deepEqual(sent.body.data.sentTo, ['app']);
    const invoices = await Invoice.find({ booking: booking._id }).lean();
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0].status, 'pending');
    assert.equal(invoices[0].balance, due);
    const note = await Notification.findOne({ user: guest._id, type: 'bill_received' }).lean();
    assert.ok(note, 'the guest gets a bill notice');
    assert.match(note.title, /^Your bill from Bill Hotel/);
    assert.match(note.message, /Room 5/);
    assert.equal(note.actionUrl, '/guest-dashboard/billing?status=pending');

    // Now it's a payable invoice instead of an unbilled row; the total is the same.
    bills = await call(getUserInvoices, { user: guest });
    assert.equal(bills.body.outstandingBalance, due);
    assert.equal(bills.body.data.filter((r) => r.orderType === 'stay-due').length, 0);
    const inv = bills.body.data.find((r) => r.orderType === 'booking');
    assert.equal(inv.balance, due);
    assert.notEqual(inv.payable, false);

    // Sending again reuses the invoice.
    assert.equal((await call(sendBookingBill, { user: desk, params: { bookingId: String(booking._id) }, body: { channels: ['app'] } })).status, 200);
    assert.equal(await Invoice.countDocuments({ booking: booking._id }), 1);

    // The walk-in told the guest they're checked in.
    const welcome = await Notification.findOne({ user: guest._id, 'payload.stage': 'guest_checked_in' }).lean();
    assert.ok(welcome, 'check-in notice');
    assert.match(welcome.title, /^Welcome to Bill Hotel/);
    assert.match(welcome.message, /Room 5/);

    // Billing lists the stay as owing.
    let dueList = await call(getStaysDue, { user: desk });
    let dueRow = dueList.body.data.find((r) => r.bookingRef === booking.bookingId);
    assert.equal(dueRow.room, due);
    assert.equal(dueRow.hasAccount, true);

    // Desk payments: never more than owed; part, then the rest.
    const pay = (amount, method = 'cash', extra = {}) => call(recordBookingPayment, { user: desk, params: { bookingId: String(booking._id) }, body: { amount, method, ...extra } });
    assert.equal((await pay(due + 1)).status, 400, 'more than owed');
    assert.equal((await pay(100, 'bitcoin')).status, 400);
    assert.equal((await pay(0)).status, 400);
    // Check-out is blocked while money is due.
    const blocked = await call(performCheckOut, { user: desk, params: { bookingId: String(booking._id) }, body: {} });
    assert.equal(blocked.status, 409);
    const part = await pay(500, 'esewa', { reference: 'ES-1' });
    assert.equal(part.status, 200, part.body.message);
    assert.equal(part.body.data.roomBalance, due - 500);
    assert.equal(part.body.data.fullyPaid, false);
    let b = await Booking.findById(booking._id).lean();
    assert.equal(b.paymentStatus, 'partial');
    assert.equal(b.paidAmount, 500);
    const rest = await pay(due - 500);
    assert.equal(rest.status, 200, rest.body.message);
    assert.equal(rest.body.data.fullyPaid, true);
    b = await Booking.findById(booking._id).lean();
    assert.equal(b.paymentStatus, 'paid');
    const paidInv = await Invoice.findOne({ booking: booking._id }).lean();
    assert.equal(paidInv.status, 'paid');
    assert.equal(paidInv.balance, 0);
    assert.equal((await pay(1)).status, 409, 'nothing left to pay');
    const receipts = await Notification.find({ user: guest._id, type: 'payment_received' }).sort({ createdAt: 1 }).lean();
    assert.equal(receipts.length, 2, 'a notice for each payment');
    assert.match(receipts[0].message, /eSewa/);
    assert.match(receipts[1].message, /fully paid/);
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    assert.equal(await PaymentTransaction.countDocuments({ booking: booking._id, type: 'capture', collectedBy: 'hotel' }), 2);

    // Guest sees nothing due now; Billing's list drops the stay.
    bills = await call(getUserInvoices, { user: guest });
    assert.equal(bills.body.outstandingBalance, 0);
    dueList = await call(getStaysDue, { user: desk });
    assert.equal(dueList.body.data.find((r) => r.bookingRef === booking.bookingId), undefined);

    // Check-out works and tells the guest.
    const out = await call(performCheckOut, { user: desk, params: { bookingId: String(booking._id) }, body: {} });
    assert.equal(out.status, 200, out.body.message);
    const bye = await Notification.findOne({ user: guest._id, 'payload.stage': 'guest_checked_out' }).lean();
    assert.ok(bye, 'check-out notice');
    assert.match(bye.title, /^Thanks for staying at Bill Hotel/);

    // A guest with no account can't get it in the app; a paid stay has nothing to send; another hotel's booking is hidden.
    const noAccount = await call(checkInWalkInGuest, { user: desk, body: {
      guestName: 'Walk Only', guestPhone: '9800000009', roomId: String((await room(6))._id), hotelId: String(hotel._id), checkOutDate: tomorrow, paymentMethod: 'cash', guests: [completeAdult('Walk Only')] } });
    const r1 = await call(sendBookingBill, { user: desk, params: { bookingId: noAccount.body.booking._id }, body: { channels: ['app'] } });
    assert.equal(r1.status, 409);
    assert.match(r1.body.message, /only go by email|no StayHaven account/);
    const r2 = await call(sendBookingBill, { user: desk, params: { bookingId: noAccount.body.booking._id }, body: { channels: ['email'] } });
    assert.equal(r2.status, 409, 'no email on the booking');
    await Booking.updateOne({ _id: noAccount.body.booking._id }, { $set: { paymentStatus: 'paid', paidAmount: 999999 } });
    assert.equal((await call(sendBookingBill, { user: desk, params: { bookingId: noAccount.body.booking._id }, body: { channels: ['app'] } })).status, 409);
    const contested = await room(7);
    const concurrent = await Promise.all(Array.from({ length: 20 }, () => call(checkInWalkInGuest, {
      user: desk, body: { guestName: 'Walk Test', guestPhone: '9800000011', guests: [completeAdult('Walk Test')],
        roomId: String(contested._id), hotelId: String(hotel._id), checkOutDate: tomorrow, paymentMethod: 'cash' },
    })));
    assert.equal(concurrent.filter(r => r.status === 201).length, 1);
    assert.equal(await Booking.countDocuments({ room: contested._id }), 1);
    for (const result of concurrent.filter(r => r.status !== 201)) {
      assert.equal(result.status, 409, result.body.message);
      assert.match(result.body.message, /room/i);
      assert.doesNotMatch(result.body.message, /write conflict|plan execution|Mongo/i);
    }

    const outsider = { ...desk, _id: new mongoose.Types.ObjectId(), assignedProperties: [new mongoose.Types.ObjectId()] };
    assert.equal((await call(sendBookingBill, { user: outsider, params: { bookingId: String(booking._id) }, body: { channels: ['app'] } })).status, 404);
    assert.equal((await call(sendBookingBill, { user: desk, params: { bookingId: String(booking._id) }, body: { channels: ['sms'] } })).status, 400);
  });
});
