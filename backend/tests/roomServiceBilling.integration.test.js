import test from 'node:test';
import { withProof } from './helpers/paymentProof.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { installWalletGatewayMock } from './helpers/walletGatewayMock.js';

// Room service end to end: every room-service order lands on the stay's room
// bill (service charge + VAT), the guest sees and pays that bill (Khalti,
// eSewa, bank transfer), and check-out refuses to let money walk out.
test('room-service bills against an owned ephemeral replica set', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async db => {
    const gateway = installWalletGatewayMock();
    try {
      const { User } = await import('../models/user.schema.js');
      const { Hotel } = await import('../models/hotel.schema.js');
      const { Room } = await import('../models/room.schema.js');
      const { Booking } = await import('../models/booking.schema.js');
      const { Invoice } = await import('../models/invoice.schema.js');
      const { MenuItem } = await import('../models/menuItem.schema.js');
      const { Order } = await import('../models/order.schema.js');
      const { DiningSession } = await import('../models/diningSession.schema.js');
      const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
      const { ActivityLog } = await import('../models/activityLog.schema.js');
      const { WalletPaymentAttempt: Attempt } = await import('../models/walletPaymentAttempt.schema.js');
      const portal = await import('../controllers/guestDashboardController.js');
      const staff = await import('../controllers/orderController.js');
      const bookings = await import('../controllers/bookingController.js');
      const dining = await import('../services/diningSessionService.js');
      const wallet = await import('../services/walletPaymentService.js');
      const bank = await import('../services/bankTransferService.js');
      await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

      const call = async (handler, rawReq) => { const req = await withProof(rawReq); return new Promise((resolve, reject) => {
        const res = {
          statusCode: 200,
          status(code) { this.statusCode = code; return this; },
          json(body) { resolve({ status: this.statusCode, body }); return this; },
        };
        handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
          if (err) resolve({ status: err.statusCode || err.status || 500, body: { success: false, message: err.message, code: err.code, data: err.data } });
          else reject(new Error('next() called without error'));
        });
      }); };

      let seq = 0;
      async function fixtures() {
        seq += 1;
        const company = new mongoose.Types.ObjectId();
        const mkUser = (role, name, extra = {}) => User.create({
          fullname: name, username: `${role}-${seq}-${name}`.toLowerCase(), email: `${role}${seq}${name}@x.test`.toLowerCase(),
          password: 'isolated-tests-only', contact: '9800000000', ...extra,
        });
        const guestUser = await mkUser('guest', 'Sita');
        const otherGuest = await mkUser('guest', 'Ram');
        const owner = await mkUser('owner', 'Owner', { companyRole: 'owner', company });
        const hotel = await Hotel.create({
          company, owner: owner._id, name: 'Room Bill Hotel', description: 'fixture', category: 'Hotel', starRating: 3,
          location: { city: 'Kathmandu', address: 'Test Street' }, contact: { phone: '9800000000', email: 'h@x.test' },
          images: ['https://tests.invalid/h.jpg'], priceRange: { min: 1000, max: 1000 }, status: 'approved', isActive: true,
          restaurantBilling: { taxRate: 13, serviceChargeRate: 10, taxOnServiceCharge: true },
          bankTransferAccount: { enabled: true, accountName: 'Room Bill Hotel', bankName: 'Test Bank', accountNumber: 'TEST1234' },
        });
        await (await import('./helpers/walletFixtures.js')).connectHotelWallets(hotel);
        const staffOf = (role, name) => mkUser(role, name, { companyRole: role, company, assignedProperties: [hotel._id], isActive: true });
        const waiter = await staffOf('waiter', 'Wendy');
        const receptionist = await staffOf('receptionist', 'Rita');
        const manager = await staffOf('manager', 'Mona');
        const room = await Room.create({ hotel: hotel._id, company, roomName: 'Double', roomNumber: '204', type: 'double', price: 1000, status: 'occupied', maxGuests: 2 });
        const emptyRoom = await Room.create({ hotel: hotel._id, company, roomName: 'Single', roomNumber: '205', type: 'single', price: 800, status: 'available', maxGuests: 1 });
        const momo = await MenuItem.create({ hotel: hotel._id, name: 'Momo', category: 'Snacks', price: 300 });
        const tea = await MenuItem.create({ hotel: hotel._id, name: 'Tea', category: 'Drinks', price: 100 });
        const checkIn = new Date(); checkIn.setDate(checkIn.getDate() - 1);
        const checkOut = new Date(); checkOut.setDate(checkOut.getDate() + 1);
        const stay = await Booking.create({
          user: guestUser._id, hotel: hotel._id, company, room: room._id, checkIn, checkOut,
          guests: { adults: 1, children: 0 }, totalAmount: 1130, paidAmount: 1130, currency: 'NPR',
          guestInfo: { name: 'Sita Gurung', phone: '9800000000', email: guestUser.email },
          status: 'Checked-In', paymentStatus: 'paid',
        });
        return { company, hotel, room, emptyRoom, momo, tea, stay, guestUser, otherGuest, waiter, receptionist, manager };
      }
      const scenario = (name, run) => t.test(name, async () => {
        await db.reset();
        gateway.calls.length = 0;
        gateway.payments.clear();
        await run(await fixtures());
      });
      const portalOrder = (f, items, user = f.guestUser) =>
        call(portal.placeOrder, { user, body: { hotelId: String(f.hotel._id), items } });
      const invoices = (f, user = f.guestUser, query = {}) => call(portal.getUserInvoices, { user, query });
      const expressCheckout = (f, user, body = {}) => call(bookings.expressCheckOut, { user, body: { bookingId: String(f.stay._id), ...body } });

      await scenario('portal and staff room-service orders share one room bill with service charge and VAT', async (f) => {
        const first = await portalOrder(f, [{ menuItem: String(f.momo._id), quantity: 2 }]);
        assert.equal(first.status, 201, first.body.message);
        const second = await call(staff.createOrder, { user: f.waiter, body: {
          hotelId: String(f.hotel._id), orderType: 'roomService', roomNumber: '204', items: [{ menuItem: String(f.tea._id), quantity: 1 }],
        } });
        assert.equal(second.status, 201, second.body.message);
        const tabs = await DiningSession.find({ type: 'roomService' }).lean();
        assert.equal(tabs.length, 1, 'both orders are on one bill');
        assert.equal(String(tabs[0].booking), String(f.stay._id));
        assert.equal(String(tabs[0].guestUser), String(f.guestUser._id));
        const staffOrder = await Order.findById(second.body.order?._id || second.body.data?._id);
        assert.equal(String(staffOrder.customerId), String(f.guestUser._id), 'staff order is charged to the in-house guest');

        const list = await invoices(f);
        assert.equal(list.status, 200);
        const bill = list.body.data.find((row) => row.orderType === 'room-service');
        // 700 food + 70 service charge + 13% VAT on 770 = 100.10 → 870.10
        assert.equal(bill.charges.extras, 700);
        assert.equal(bill.charges.serviceCharge, 70);
        assert.equal(bill.charges.tax, 100.1);
        assert.equal(bill.charges.total, 870.1);
        assert.equal(bill.balance, 870.1);
        assert.equal(bill.items.length, 2);
        assert.equal(list.body.outstandingBalance, 870.1, 'outstanding includes the room bill (room itself is paid)');
        assert.equal((await invoices(f, f.otherGuest)).body.data.length, 0, 'another guest never sees this bill');
      });

      await scenario('room service to an empty room is refused; the order cannot be paid on its own', async (f) => {
        const refused = await call(staff.createOrder, { user: f.waiter, body: {
          hotelId: String(f.hotel._id), orderType: 'roomService', roomNumber: '205', items: [{ menuItem: String(f.tea._id), quantity: 1 }],
        } });
        assert.equal(refused.status, 409);
        assert.equal(await Order.countDocuments(), 0);
        const placed = await portalOrder(f, [{ menuItem: String(f.tea._id), quantity: 1 }]);
        const perOrder = await call(portal.payOrder, { user: f.guestUser, params: { id: String(placed.body.data._id) }, body: { paymentMethod: 'bank', bankTransferDetails: { accountName: 'Sita', accountNumber: '01234567890123', bankName: 'NIC', transactionId: 'SLIP-1' } } });
        assert.equal(perOrder.status, 409);
        assert.equal(perOrder.body.code, 'ON_ROOM_BILL');
        await assert.rejects(
          wallet.initiateWalletTarget({ user: f.guestUser, targetId: String(placed.body.data._id), gateway: 'khalti', idempotencyKey: randomUUID() }),
          /room-service bill/,
        );
      });

      for (const method of ['khalti', 'esewa']) {
        await scenario(`${method}: paying the room bill online records one payment and closes the bill`, async (f) => {
          const placed = await portalOrder(f, [{ menuItem: String(f.momo._id), quantity: 1 }]);
          await Order.updateOne({ _id: placed.body.data._id }, { $set: { status: 'delivered' } });
          const tab = await DiningSession.findOne({ type: 'roomService' });
          await dining.recalculateSession(tab._id);
          const started = await wallet.initiateWalletTarget({ user: f.guestUser, targetId: String(tab._id), gateway: method, idempotencyKey: randomUUID() });
          assert.equal(started.requiresRedirect, true);
          const attempt = await Attempt.findById(started.paymentAttemptId);
          assert.equal(attempt.targetType, 'tab');
          assert.equal(attempt.amountPaisa, 37290, '300 + 10% + 13% VAT = 372.90');
          const verified = method === 'khalti'
            ? { status: 'Completed', pidx: attempt.providerReference, transactionId: `tx-${attempt._id}`, refunded: false, totalAmount: 372.9 }
            : { status: 'COMPLETE', transactionUuid: attempt.providerReference, refId: `ref-${attempt._id}`, productCode: attempt.merchantProductCode, totalAmount: 372.9 };
          const done = await wallet.finalizeVerifiedPayment(attempt._id, verified);
          assert.equal(done.status, 'succeeded', done.reviewReason);
          const again = await wallet.finalizeVerifiedPayment(attempt._id, verified);
          assert.equal(again.status, 'succeeded', 'replay is a no-op');
          const after = await DiningSession.findById(tab._id).lean();
          assert.equal(after.payments.length, 1);
          assert.equal(after.payments[0].method, method);
          assert.equal(after.status, 'closed', 'fully paid with nothing in the kitchen: closed with a receipt');
          assert.ok(after.receiptNumber);
          assert.equal((await Order.findById(placed.body.data._id)).paymentStatus, 'paid');
          const ledger = await PaymentTransaction.find({ diningSession: tab._id }).lean();
          assert.equal(ledger.length, 1);
          assert.equal(ledger[0].amount, 372.9);
          assert.equal(ledger[0].currency, 'NPR');
          assert.equal(String(after.payments[0].transaction), String(ledger[0]._id));
        });
      }

      await scenario('khalti: room-service bill (Rs 282.50) pays and closes when guest profile has no phone number', async (f) => {
        await Hotel.updateOne({ _id: f.hotel._id }, { $set: { 'restaurantBilling.serviceChargeRate': 0, 'restaurantBilling.taxRate': 13 } });
        const burger = await MenuItem.create({ hotel: f.hotel._id, name: 'Crispy Chicken Burger', category: 'Snacks', price: 250 });
        await User.updateOne({ _id: f.guestUser._id }, { $unset: { contact: '' } });
        const guestWithoutPhone = await User.findById(f.guestUser._id);
        assert.equal(guestWithoutPhone.contact, undefined);

        const placed = await portalOrder(f, [{ menuItem: String(burger._id), quantity: 1 }], guestWithoutPhone);
        assert.equal(placed.status, 201, placed.body.message);
        await Order.updateOne({ _id: placed.body.data._id }, { $set: { status: 'delivered' } });
        const tab = await DiningSession.findOne({ type: 'roomService' });
        await dining.recalculateSession(tab._id);

        const started = await wallet.initiateWalletTarget({
          user: guestWithoutPhone,
          targetId: String(tab._id),
          gateway: 'khalti',
          idempotencyKey: randomUUID(),
        });
        assert.equal(started.requiresRedirect, true, 'must redirect to Khalti, not get stuck in initiation_unconfirmed');
        assert.equal(gateway.initiationCalls().length, 1);
        assert.equal(gateway.initiationCalls()[0].body.amount, 28250);
        assert.equal(gateway.initiationCalls()[0].body.customer_info?.phone, undefined);

        const attempt = await Attempt.findById(started.paymentAttemptId);
        assert.ok(attempt.providerReference, 'pidx must be persisted');
        const settled = await wallet.reconcilePayment(attempt._id);
        assert.equal(settled.status, 'succeeded', settled.reviewReason);

        const after = await DiningSession.findById(tab._id).lean();
        assert.equal(after.status, 'closed');
        assert.equal(after.totals.balance, 0);
        assert.equal(after.payments[0].amount, 282.5);
        assert.equal(after.payments[0].method, 'khalti');
        assert.ok(after.receiptNumber);
      });

      await scenario('a bill that shrank after checkout started sends the charge to review, never overpaying', async (f) => {
        const a = await portalOrder(f, [{ menuItem: String(f.momo._id), quantity: 1 }]);
        await portalOrder(f, [{ menuItem: String(f.tea._id), quantity: 1 }]);
        const tab = await DiningSession.findOne({ type: 'roomService' });
        const started = await wallet.initiateWalletTarget({ user: f.guestUser, targetId: String(tab._id), gateway: 'khalti', idempotencyKey: randomUUID() });
        const attempt = await Attempt.findById(started.paymentAttemptId);
        await Order.updateOne({ _id: a.body.data._id }, { $set: { status: 'cancelled' } });
        const done = await wallet.finalizeVerifiedPayment(attempt._id, { status: 'Completed', pidx: attempt.providerReference, transactionId: `tx-${attempt._id}`, refunded: false, totalAmount: attempt.amountPaisa / 100 });
        assert.equal(done.status, 'review');
        assert.equal(done.reviewReason, 'target_balance_changed');
        assert.equal((await DiningSession.findById(tab._id)).payments.length, 0);
        assert.equal((await PaymentTransaction.findOne({ diningSession: tab._id })).status, 'disputed');
      });

      await scenario('bank transfer for a room bill waits for staff, cannot be filed twice, and lands once', async (f) => {
        await portalOrder(f, [{ menuItem: String(f.momo._id), quantity: 2 }]);
        const tab = await DiningSession.findOne({ type: 'roomService' });
        const details = { accountName: 'Sita Gurung', accountNumber: '01234567890123', bankName: 'NIC Asia', transactionId: 'NIC-778899' };
        const submitted = await call(portal.payOrder, { user: f.guestUser, params: { id: String(tab._id) }, body: { paymentMethod: 'bank', bankTransferDetails: details } });
        assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
        assert.equal(submitted.body.requiresVerification, true);
        const twice = await call(portal.payOrder, { user: f.guestUser, params: { id: String(tab._id) }, body: { paymentMethod: 'bank', bankTransferDetails: { ...details, transactionId: 'NIC-2' } } });
        assert.equal(twice.status, 409);
        await assert.rejects(
          wallet.initiateWalletTarget({ user: f.guestUser, targetId: String(tab._id), gateway: 'esewa', idempotencyKey: randomUUID() }),
          /waiting for the hotel to verify/,
          'no wallet payment while a transfer for the same bill is being verified',
        );
        const listed = await invoices(f);
        assert.equal(listed.body.data.find((r) => r.orderType === 'room-service').bankTransferPending, true);
        const pending = await PaymentTransaction.findOne({ diningSession: tab._id, status: 'pending' });
        assert.equal(pending.amount, 745.8, '600 + 60 + 85.80');
        const approved = await bank.approveBankTransfer({ transactionId: String(pending._id), staffUser: f.receptionist, scope: { company: f.company, hotel: f.hotel._id } });
        assert.equal(approved.fulfillment.targetType, 'tab');
        const repeat = await bank.approveBankTransfer({ transactionId: String(pending._id), staffUser: f.receptionist });
        assert.equal(repeat.alreadyProcessed, true);
        const after = await DiningSession.findById(tab._id).lean();
        assert.equal(after.payments.length, 1);
        assert.equal(after.payments[0].method, 'bank');
        assert.equal(after.status, 'open', 'food is still with the kitchen, so the bill stays open (balance 0)');
        assert.equal(after.totals.balance, 0);
      });

      await scenario('check-out is blocked while the stay owes money; only supervisors may override, with a reason', async (f) => {
        await portalOrder(f, [{ menuItem: String(f.tea._id), quantity: 1 }]);
        const cooking = await expressCheckout(f, f.receptionist);
        assert.equal(cooking.status, 409);
        assert.equal(cooking.body.code, 'KITCHEN_ORDERS_OPEN');
        await Order.updateMany({}, { $set: { status: 'delivered' } });
        await Invoice.create({ hotel: f.hotel._id, company: f.company, booking: f.stay._id, guest: new mongoose.Types.ObjectId(), guestName: 'Sita', charges: { room: 1000, extras: 0, taxRate: 13, tax: 130, total: 1130 }, paid: 1000, balance: 130, status: 'partial' });

        const blocked = await expressCheckout(f, f.receptionist);
        assert.equal(blocked.status, 409);
        assert.equal(blocked.body.code, 'OUTSTANDING_BALANCE');
        assert.equal(blocked.body.data.room, 130);
        assert.equal(blocked.body.data.roomService, 124.3, '100 + 10 + 14.30');
        assert.equal(blocked.body.data.total, 254.3);
        assert.equal(blocked.body.data.canOverride, false);

        const notAllowed = await expressCheckout(f, f.receptionist, { allowOutstanding: true, reason: 'Company will pay' });
        assert.equal(notAllowed.status, 403);
        const noReason = await expressCheckout(f, f.manager, { allowOutstanding: true, reason: '' });
        assert.equal(noReason.status, 400);
        assert.equal((await Booking.findById(f.stay._id)).status, 'Checked-In');

        const ok = await expressCheckout(f, f.manager, { allowOutstanding: true, reason: 'Billed to Himal Treks account' });
        assert.equal(ok.status, 200, ok.body.message);
        assert.equal(ok.body.balanceDue, 254.3);
        const stay = await Booking.findById(f.stay._id);
        assert.equal(stay.status, 'Checked-Out');
        assert.equal(stay.paymentStatus, 'paid', 'check-out never changes what was paid');
        assert.equal(await ActivityLog.countDocuments({ action: 'checkout-with-balance' }), 1);
      });

      await scenario('a settled stay checks out normally', async (f) => {
        const ok = await expressCheckout(f, f.receptionist);
        assert.equal(ok.status, 200, ok.body.message);
        assert.equal(ok.body.balanceDue, 0);
      });

      await scenario('older unbilled orders go to the stay that placed them, not the next guest in the room', async (f) => {
        const before = new Date(); before.setDate(before.getDate() - 5);
        const old = await Order.create({ hotel: f.hotel._id, room: f.room._id, roomNumber: '204', orderType: 'roomService', items: [{ name: 'Tea', quantity: 1, price: 100 }], totalPrice: 100, status: 'delivered', customerName: 'Previous guest' });
        await Order.collection.updateOne({ _id: old._id }, { $set: { createdAt: before } });
        const current = await Order.create({ hotel: f.hotel._id, room: f.room._id, roomNumber: '204', orderType: 'roomService', items: [{ name: 'Momo', quantity: 1, price: 300 }], totalPrice: 300, status: 'delivered', customerId: f.guestUser._id });
        await dining.ensureSessionsForOrphanOrders(f.hotel._id);
        const oldTab = await DiningSession.findById((await Order.findById(old._id)).session);
        const stayTab = await DiningSession.findById((await Order.findById(current._id)).session);
        assert.equal(oldTab.booking, undefined, 'previous guest\'s order is on a staff-only room tab');
        assert.equal(String(stayTab.booking), String(f.stay._id));
        assert.notEqual(String(oldTab._id), String(stayTab._id));
      });
    } finally {
      gateway.restore?.();
    }
  });
});
