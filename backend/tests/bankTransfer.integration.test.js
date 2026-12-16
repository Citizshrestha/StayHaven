import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { completeAdult } from './helpers/registeredGuests.js';
import { withProof } from './helpers/paymentProof.js';

// Import application models/service only after installing the isolated
// ephemeral database. Never load dotenv, the application server, DB
// configuration, or seeders — see ephemeralWalletDatabase.js.
test('bank transfer admin approval workflow against an owned ephemeral replica set', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async db => {
    const { walletFixtures } = await import('./helpers/walletFixtures.js');
    const bankTransfer = await import('../services/bankTransferService.js');
    const { PaymentTransaction: Txn } = await import('../models/paymentTransaction.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { ActivityLog: Activity } = await import('../models/activityLog.schema.js');
    const { payOrder } = await import('../controllers/guestDashboardController.js');
    // Await real unique indexes, including the bank-transfer duplicate-reference
    // partial index, before any concurrent-approval tests run.
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));

    const scenario = (name, run) => t.test(name, async st => {
      await db.reset();
      await run(await walletFixtures(), st);
    });

    const staff = { _id: new mongoose.Types.ObjectId(), fullname: 'Front Desk Staff' };

    function pendingBookingTxn(f, booking, overrides = {}) {
      return Txn.create({
        hotel: f.hotel._id, company: f.company, booking: booking._id,
        type: 'capture', amount: booking.totalAmount, currency: 'NPR',
        method: 'bank-transfer', reference: `BANK-${booking._id}`,
        status: 'pending', notes: 'Bank transfer submitted', ...overrides,
      });
    }
    function pendingOrderTxn(f, booking, order, overrides = {}) {
      return Txn.create({
        hotel: f.hotel._id, company: f.company, booking: booking._id, order: order._id,
        type: 'capture', amount: order.totalPrice, currency: 'NPR',
        method: 'bank-transfer', reference: `BANK-ORD-${order._id}`,
        status: 'pending', notes: 'Bank transfer submitted for order', ...overrides,
      });
    }
    function pendingInvoiceTxn(f, invoice, overrides = {}) {
      return Txn.create({
        hotel: f.hotel._id, company: f.company, booking: invoice.booking, invoice: invoice._id,
        type: 'capture', amount: invoice.balance, currency: 'NPR',
        method: 'bank-transfer', reference: `BANK-INV-${invoice._id}`,
        status: 'pending', notes: 'Bank transfer submitted for invoice', ...overrides,
      });
    }

    await scenario('guest submission stays pending until scoped staff approval', async f => {
      const order = await f.order();
      const req = { params: { id: String(order._id) }, user: f.user, body: {
        paymentMethod: 'bank', bankTransferDetails: {
          accountName: 'Test Guest', accountNumber: '12345678', bankName: 'Test Bank', transactionId: 'slip-controller-001',
        },
      } };
      let response;
      const res = { status() { return this; }, json(value) { response = value; return this; } };
      await payOrder(await withProof(req), res, error => { throw error; });
      assert.equal(response.success, true);
      assert.equal(response.requiresVerification, true);
      assert.equal((await Order.findById(order._id)).paymentStatus, 'pending');
      const txn = await Txn.findOne({ order: order._id, method: 'bank-transfer' });
      assert.equal(txn.currency, 'NPR');
      assert.equal(txn.reference, 'SLIP-CONTROLLER-001');
      assert.equal(txn.status, 'pending');
      await assert.rejects(bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff, scope: { company: new mongoose.Types.ObjectId() } }), /not found/);
      assert.equal((await Order.findById(order._id)).paymentStatus, 'pending');
      await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff, scope: { company: f.company, hotel: f.hotel._id } });
      assert.equal((await Order.findById(order._id)).paymentStatus, 'paid');
      assert.equal((await Txn.findById(txn._id)).status, 'captured');
    });

    await scenario('invoice bank submission stays unpaid until staff approval', async f => {
      const booking = await f.booking();
      const invoice = await f.invoice(booking);
      const req = { params: { id: String(invoice._id) }, user: f.user, body: {
        paymentMethod: 'bank', bankTransferDetails: {
          accountName: 'Test Guest', accountNumber: '12345678', bankName: 'Test Bank', transactionId: 'slip-invoice-001',
        },
      } };
      let response;
      const res = { status() { return this; }, json(value) { response = value; return this; } };
      await payOrder(await withProof(req), res, error => { throw error; });
      assert.equal(response.requiresVerification, true);
      assert.equal((await Invoice.findById(invoice._id)).status, 'partial');
      const txn = await Txn.findOne({ invoice: invoice._id, method: 'bank-transfer' });
      assert.equal(txn.status, 'pending');
      await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff, scope: { company: f.company, hotel: f.hotel._id } });
      const settled = await Invoice.findById(invoice._id);
      assert.equal(settled.status, 'paid');
      assert.equal(settled.balance, 0);
    });

    await scenario('a concurrent stay price change rejects the stale invoice payment without consuming its receipt', async (f, st) => {
      const { PaymentProof } = await import('../models/paymentProof.schema.js');
      const booking = await f.booking();
      const invoice = await f.invoice(booking);
      const req = await withProof({ params: { id: String(invoice._id) }, user: f.user, body: {
        paymentMethod: 'bank', bankTransferDetails: {
          accountName: 'Test Guest', accountNumber: '12345678', bankName: 'Test Bank', transactionId: 'slip-stale-invoice',
        },
      } });
      // The edit commits between the initial balance read and the receipt's first write.
      const lock = Invoice.findOneAndUpdate.bind(Invoice);
      st.mock.method(Invoice, 'findOneAndUpdate', async (...args) => {
        await invoice.updateOne({ $inc: { balance: 1130, 'charges.total': 1130, 'charges.room': 1000, 'charges.tax': 130 } });
        return lock(...args);
      }, { times: 1 });
      const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
      await payOrder(req, res, error => { throw error; });
      assert.equal(res.code, 409, res.body.message);
      assert.equal(await Txn.countDocuments({ invoice: invoice._id }), 0);
      assert.equal((await Invoice.findById(invoice._id)).balance, 3130);
      assert.ok(!(await PaymentProof.findById(req.body.bankTransferDetails.proofId)).usedAt);
    });

    await scenario('bank transfer cannot be submitted without a configured receiving account', async f => {
      await Hotel.updateOne({ _id: f.hotel._id }, { $set: { 'bankTransferAccount.enabled': false } });
      const order = await f.order();
      const req = { params: { id: String(order._id) }, user: f.user, body: {
        paymentMethod: 'bank', bankTransferDetails: {
          accountName: 'Test Guest', accountNumber: '12345678', bankName: 'Test Bank', transactionId: 'slip-unconfigured-001',
        },
      } };
      let response;
      const res = { status() { return this; }, json(value) { response = value; return this; } };
      await payOrder(await withProof(req), res, error => { throw error; });
      assert.equal(response.success, false);
      assert.match(response.message, /not configured/);
      assert.equal(await Txn.countDocuments({ order: order._id }), 0);
    });

    await scenario('approving a bank transfer for an arrival today confirms the booking, invoice and reserves the room', async f => {
      const { Room } = await import('../models/room.schema.js');
      const booking = await f.booking({ checkIn: new Date(), checkOut: new Date(Date.now() + 2 * 86400000) });
      const txn = await pendingBookingTxn(f, booking);
      const { transaction, fulfillment } = await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      assert.equal(transaction.status, 'captured');
      assert.equal(transaction.processedByName, 'Front Desk Staff');
      assert.equal(fulfillment.targetType, 'booking');

      const confirmed = await Booking.findById(booking._id);
      assert.equal(confirmed.status, 'Confirmed');
      assert.equal(confirmed.paymentStatus, 'paid');
      assert.equal(confirmed.paymentMethod, 'bank-transfer');
      assert.equal(confirmed.paidAmount, booking.totalAmount);
      assert.equal((await Room.findById(f.room._id)).status, 'reserved');

      const invoice = await Invoice.findOne({ booking: booking._id });
      assert.ok(invoice, 'approval must create an invoice');
      assert.equal(invoice.paid, booking.totalAmount);

      const log = await Activity.findOne({ action: 'bank-transfer-approved' });
      assert.ok(log);
    });

    await scenario('future bank approval leaves the room ready for a walk-in ending at check-in, never for overlapping dates', async f => {
      const { checkInWalkInGuest, getAvailableRooms } = await import('../controllers/bookingController.js');
      const { Room } = await import('../models/room.schema.js');
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });

      const hotelId = String(f.hotel._id);
      const roomId = String(f.room._id);
      const user = { ...staff, company: f.company, companyRole: 'owner' };
      const call = (handler, req) => new Promise(resolve => handler({ user, ...req }, {
        status(code) { this.code = code; return this; },
        json(body) { resolve({ status: this.code, body }); },
      }, error => resolve({ status: error.statusCode || error.status, body: { message: error.message } })));
      const walkIn = checkOutDate => call(checkInWalkInGuest, { body: {
        hotelId, roomId, guestName: 'Walk In', guestPhone: '9800000010', paymentMethod: 'cash', checkOutDate, guests: [completeAdult('Walk In')],
      } });
      const ready = checkOut => call(getAvailableRooms, { params: { hotelId },
        query: { checkIn: new Date().toISOString(), checkOut, ready: '1' } });
      const boundary = booking.checkIn.toISOString();
      const overlap = booking.checkOut.toISOString();
      assert.equal((await ready(overlap)).body.count, 0);
      const denied = await walkIn(overlap);
      assert.equal(denied.status, 409, denied.body.message);
      assert.equal((await Room.findById(roomId)).status, 'available');
      assert.equal(await Booking.countDocuments({ room: roomId }), 1);
      assert.equal((await ready(boundary)).body.count, 1);
      const admitted = await walkIn(boundary);
      assert.equal(admitted.status, 201, admitted.body.message);
      assert.equal((await Room.findById(roomId)).status, 'occupied');
      assert.equal((await Booking.findById(booking._id)).status, 'Confirmed');
    });

    await scenario('a room occupied today still takes a future booking; a taken room moves the booking', async f => {
      const { Room } = await import('../models/room.schema.js');
      // Someone is staying in the room right now (or overstaying): that's not these dates.
      await Room.updateOne({ _id: f.room._id }, { status: 'occupied' });
      const first = await f.booking();
      const txn1 = await pendingBookingTxn(f, first);
      await bankTransfer.approveBankTransfer({ transactionId: txn1._id, staffUser: staff });
      const kept = await Booking.findById(first._id);
      assert.equal(kept.status, 'Confirmed');
      assert.equal(String(kept.room), String(f.room._id));
      assert.equal((await Room.findById(f.room._id)).status, 'occupied', 'today\'s status is left alone');

      // A second booking was given the same room (e.g. before the first was paid).
      // The hotel added a room since: approval moves the booking there.
      const added = await Room.create({ hotel: f.hotel._id, company: f.company, roomName: 'Added', roomNumber: '102', type: 'double', price: 1000, status: 'available', capacity: { adults: 2, children: 1 }, maxGuests: 3 });
      const second = await f.booking({ bookingId: 'BK-SECOND' });
      const txn2 = await pendingBookingTxn(f, second);
      await bankTransfer.approveBankTransfer({ transactionId: txn2._id, staffUser: staff });
      const moved = await Booking.findById(second._id);
      assert.equal(moved.status, 'Confirmed');
      assert.equal(String(moved.room), String(added._id));
      assert.equal((await Room.findById(added._id)).status, 'available');
      assert.equal((await Invoice.findOne({ booking: second._id })).room.number, '102');

      // Nothing free: refused with what to do, and the booking stays payable.
      const third = await f.booking({ bookingId: 'BK-THIRD' });
      const txn3 = await pendingBookingTxn(f, third);
      await assert.rejects(bankTransfer.approveBankTransfer({ transactionId: txn3._id, staffUser: staff }), /No room is free.*reject the transfer/);
      const still = await Booking.findById(third._id);
      assert.equal(still.status, 'Pending');
      assert.equal((await Txn.findById(txn3._id)).status, 'pending');
    });

    await scenario('a payment screenshot is private to the guest until it reaches reception', async f => {
      const proofs = await import('../services/paymentProof.js');
      const uploaded = [];
      proofs.setProofStorage({
        upload: async (buffer, id) => { uploaded.push(id); return `StayHaven/payment-proofs/${id}`; },
        sign: (publicId) => `https://signed.example/${publicId}?s=sig`,
      });
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
      await assert.rejects(proofs.storeProof({ userId: f.user._id, buffer: Buffer.from('not an image at all') }), /JPEG, PNG or WEBP/);
      const { id } = await proofs.storeProof({ userId: f.user._id, buffer: png });
      assert.equal(uploaded.length, 1);

      // Someone else's screenshot can't be attached; a bad id is refused.
      await assert.rejects(proofs.claimProof({ proofId: id, userId: f.stranger._id }), /couldn't be found/);
      await assert.rejects(proofs.claimProof({ proofId: 'nope', userId: f.user._id }), /couldn't be found/);
      await assert.rejects(proofs.claimProof({ userId: f.user._id }), /Attach a screenshot/, 'a screenshot is required');

      const proof = await proofs.claimProof({ proofId: id, userId: f.user._id });
      await assert.rejects(proofs.claimProof({ proofId: id, userId: f.user._id }), /couldn't be found/, 'used once');

      const booking = await f.booking();
      await pendingBookingTxn(f, booking, { proof });
      const other = await f.booking({ bookingId: 'BK-NOPROOF' });
      await pendingBookingTxn(f, other, { reference: 'NOPROOF-REF' });
      const { items } = await bankTransfer.listPendingBankTransfers({ hotel: f.hotel._id, company: f.company });
      const withProof = items.find((i) => String(i.booking._id) === String(booking._id));
      assert.equal(withProof.proofUrl, `https://signed.example/${proof.publicId}?s=sig`);
      assert.equal(withProof.proof, undefined, 'the raw storage id is not sent');
      assert.equal(items.find((i) => String(i.booking._id) === String(other._id)).proofUrl, null);
    });

    await scenario('when Cloudinary refuses a screenshot it is kept in the database and only hotel staff can open it', async f => {
      const proofs = await import('../services/paymentProof.js');
      const { getBankTransferProof } = await import('../controllers/bankTransferController.js');
      proofs.setProofStorage({ upload: async () => null });
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('receipt-bytes')]);
      const { id } = await proofs.storeProof({ userId: f.user._id, buffer: png });
      const proof = await proofs.claimProof({ proofId: id, userId: f.user._id });
      assert.equal(proof.publicId, undefined);
      const booking = await f.booking({ bookingId: 'BK-DBPROOF' });
      const txn = await pendingBookingTxn(f, booking, { proof, reference: 'DBPROOF-REF' });
      const { items } = await bankTransfer.listPendingBankTransfers({ hotel: f.hotel._id, company: f.company });
      const row = items.find((i) => String(i._id) === String(txn._id));
      assert.equal(row.proofUrl, null);
      assert.equal(row.proofPath, `/reception/payments/bank-transfers/${txn._id}/proof`);

      const respond = () => { const r = { headers: {}, statusCode: 200 }; r.set = (h) => { Object.assign(r.headers, h); return r; }; r.status = (c) => { r.statusCode = c; return r; }; r.send = (b) => { r.body = b; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
      const mine = respond();
      await getBankTransferProof({ params: { id: String(txn._id) }, receptionScope: { hotel: f.hotel._id, company: f.company, filter: { hotel: f.hotel._id } }, user: staff }, mine);
      assert.equal(mine.statusCode, 200);
      assert.equal(mine.headers['Content-Type'], 'image/png');
      assert.ok(Buffer.from(mine.body).equals(png));

      const elsewhere = respond();
      await getBankTransferProof({ params: { id: String(txn._id) }, receptionScope: { hotel: new mongoose.Types.ObjectId(), company: f.company, filter: { hotel: new mongoose.Types.ObjectId() } }, user: staff }, elsewhere);
      assert.equal(elsewhere.statusCode, 404, 'another hotel gets nothing');
    });

    await scenario('approving an order bank transfer marks the order paid without touching booking/invoice', async f => {
      const booking = await f.booking();
      const order = await f.order();
      const txn = await pendingOrderTxn(f, booking, order);
      const { fulfillment } = await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      assert.equal(fulfillment.targetType, 'order');

      const paidOrder = await Order.findById(order._id);
      assert.equal(paidOrder.paymentStatus, 'paid');
      assert.equal(paidOrder.paymentMethod, 'bank');
      assert.equal(paidOrder.paidAmount, order.totalPrice);

      // The booking used only to satisfy PaymentTransaction's required
      // fields (see guestDashboardController.js's dummy-booking pattern)
      // must remain completely untouched by an order approval.
      const untouchedBooking = await Booking.findById(booking._id);
      assert.equal(untouchedBooking.status, 'Pending');
      assert.equal(untouchedBooking.paymentStatus, 'unpaid');
    });

    await scenario('approving an invoice bank transfer settles the balance and leaves the booking alone', async f => {
      const booking = await f.booking();
      const invoice = await f.invoice(booking);
      const txn = await pendingInvoiceTxn(f, invoice);
      const { fulfillment } = await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      assert.equal(fulfillment.targetType, 'invoice');

      const settled = await Invoice.findById(invoice._id);
      assert.equal(settled.status, 'paid');
      assert.equal(settled.balance, 0);
      assert.equal(settled.paid, invoice.paid + invoice.balance);

      const untouchedBooking = await Booking.findById(booking._id);
      assert.equal(untouchedBooking.status, 'Pending');
      assert.equal(untouchedBooking.paymentStatus, 'unpaid');
    });

    await scenario('partial invoice balance settles to "partial" rather than "paid" when short', async f => {
      const booking = await f.booking();
      const invoice = await f.invoice(booking, { balance: 2000 });
      const txn = await pendingInvoiceTxn(f, invoice, { amount: 1000 }); // pays less than the full balance
      const { fulfillment } = await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      assert.equal(fulfillment.status, 'partial');
      const settled = await Invoice.findById(invoice._id);
      assert.equal(settled.status, 'partial');
      assert.equal(settled.balance, 1000);
    });

    await scenario('rejecting a bank transfer leaves the booking exactly as payable as before', async f => {
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      const { transaction } = await bankTransfer.rejectBankTransfer({ transactionId: txn._id, staffUser: staff, reason: 'Slip does not match statement' });
      assert.equal(transaction.status, 'failed');
      assert.equal(transaction.refundReason, 'Slip does not match statement');

      const untouched = await Booking.findById(booking._id);
      assert.equal(untouched.status, 'Pending');
      assert.equal(untouched.paymentStatus, 'unpaid');

      const log = await Activity.findOne({ action: 'bank-transfer-rejected' });
      assert.ok(log);
    });

    await scenario('the guest is told in the app when their bank transfer booking is confirmed', async f => {
      const { Notification } = await import('../models/notification.schema.js');
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      const notes = await Notification.find({ user: f.user._id }).lean();
      assert.equal(notes.length, 1);
      assert.equal(notes[0].type, 'booking_confirmed');
      assert.match(notes[0].title, /^Booking confirmed at /);
      assert.equal(notes[0].actionUrl, '/guest-dashboard/bookings');
      assert.equal(notes[0].payload.bookingId, String(booking._id));
    });

    await scenario('the guest is told in the app when their bank transfer is rejected', async f => {
      const { Notification } = await import('../models/notification.schema.js');
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      await bankTransfer.rejectBankTransfer({ transactionId: txn._id, staffUser: staff, reason: 'Amount not received' });
      const notes = await Notification.find({ user: f.user._id }).lean();
      assert.equal(notes.length, 1);
      assert.equal(notes[0].type, 'payment_failed');
      assert.match(notes[0].message, /Reason: Amount not received\./);
    });

    await scenario('rejection requires a reason', async f => {
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      await assert.rejects(
        bankTransfer.rejectBankTransfer({ transactionId: txn._id, staffUser: staff, reason: '' }),
        /reason is required/,
      );
      assert.equal((await Txn.findById(txn._id)).status, 'pending');
    });

    await scenario('concurrent repeated approval fulfills exactly once', async f => {
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      const results = await Promise.all(Array.from({ length: 8 }, () =>
        bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff })));
      const winners = results.filter(r => !r.alreadyProcessed);
      assert.equal(winners.length, 1, 'exactly one of the 8 concurrent approvals must win the atomic claim');
      assert.equal(results.filter(r => r.alreadyProcessed).length, 7);
      assert.equal(await Invoice.countDocuments({ booking: booking._id }), 1);
      assert.equal((await Booking.findById(booking._id)).paymentStatus, 'paid');
    });

    await scenario('approve and reject racing on the same transaction produce exactly one outcome', async f => {
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      const [approveResults, rejectResults] = await Promise.all([
        Promise.all(Array.from({ length: 4 }, () => bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff }))),
        Promise.all(Array.from({ length: 4 }, () => bankTransfer.rejectBankTransfer({ transactionId: txn._id, staffUser: staff, reason: 'racing rejection' }))),
      ]);
      const winners = [...approveResults, ...rejectResults].filter(r => !r.alreadyProcessed);
      assert.equal(winners.length, 1, 'double-approval/rejection protection must yield exactly one winner');
      const final = await Txn.findById(txn._id);
      assert.ok(['captured', 'failed'].includes(final.status));
    });

    await scenario('a second pending bank transfer cannot reuse the same reference', async f => {
      const booking = await f.booking();
      const other = await f.booking();
      await pendingBookingTxn(f, booking, { reference: 'SLIP-DUPLICATE-001' });
      await assert.rejects(
        pendingBookingTxn(f, other, { reference: 'SLIP-DUPLICATE-001' }),
        error => error.code === 11000,
      );
    });

    await scenario('a rejected reference can be resubmitted, but a captured one cannot', async f => {
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking, { reference: 'SLIP-REUSE-001' });
      await bankTransfer.rejectBankTransfer({ transactionId: txn._id, staffUser: staff, reason: 'mismatch' });
      const resubmitted = await f.booking();
      // Must not throw: the first transaction is now "failed", outside the
      // partial index's status filter, so the reference is free again.
      await pendingBookingTxn(f, resubmitted, { reference: 'SLIP-REUSE-001' });
      // These two bookings only establish reference reuse; neither should
      // hold the fixture room while the third booking is approved.
      await Booking.updateMany({ _id: { $in: [booking._id, resubmitted._id] } }, { $set: { status: 'Cancelled' } });

      const approvedBooking = await f.booking();
      const approvedTxn = await pendingBookingTxn(f, approvedBooking, { reference: 'SLIP-REUSE-002' });
      await bankTransfer.approveBankTransfer({ transactionId: approvedTxn._id, staffUser: staff });
      const another = await f.booking();
      await assert.rejects(
        pendingBookingTxn(f, another, { reference: 'SLIP-REUSE-002' }),
        error => error.code === 11000,
        'a captured transaction\'s reference must never be reusable for a fresh pending submission',
      );
    });

    await scenario('approving a cancelled booking is refused rather than resurrecting it', async f => {
      const booking = await f.booking({ status: 'Cancelled', paymentStatus: 'unpaid' });
      const txn = await pendingBookingTxn(f, booking);
      await assert.rejects(
        bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff }),
        /no longer awaiting payment/,
      );
      // The transaction must not be left dangling as "captured" when
      // fulfillment failed inside the same transaction.
      assert.equal((await Txn.findById(txn._id)).status, 'pending');
      assert.equal((await Booking.findById(booking._id)).status, 'Cancelled');
    });

    await scenario('approving an already-captured transaction is a no-op, not a double fulfillment', async f => {
      const booking = await f.booking();
      const txn = await pendingBookingTxn(f, booking);
      await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      const second = await bankTransfer.approveBankTransfer({ transactionId: txn._id, staffUser: staff });
      assert.equal(second.alreadyProcessed, true);
      assert.equal(await Invoice.countDocuments({ booking: booking._id }), 1);
    });

    await scenario('the pending list surfaces oldest submissions first, scoped to the hotel', async f => {
      const other = await f.booking();
      await pendingBookingTxn(f, other, { hotel: new mongoose.Types.ObjectId() });
      const mine1 = await f.booking();
      const mine2 = await f.booking();
      await pendingBookingTxn(f, mine1);
      await pendingBookingTxn(f, mine2);
      const result = await bankTransfer.listPendingBankTransfers({ hotel: f.hotel._id });
      assert.equal(result.total, 2);
      assert.ok(result.items.every(item => String(item.hotel) === String(f.hotel._id)));
    });
  });
});
