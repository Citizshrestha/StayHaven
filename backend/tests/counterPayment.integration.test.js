import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A counter-QR order is paid at the counter. Whatever the customer pays with,
// the receptionist records the full amount (items + VAT) on the order's bill,
// and the bill, the payment ledger and the order all agree afterwards.
test('counter orders: payment recorded correctly by a receptionist', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { MenuItem } = await import('../models/menuItem.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { DiningSession } = await import('../models/diningSession.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const qr = await import('../controllers/guestController.js');
    const counter = await import('../controllers/counterQrController.js');
    const orders = await import('../controllers/orderController.js');
    const dining = await import('../controllers/diningController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        set() { return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const ownerDoc = await User.create({ fullname: 'Owner', username: 'owner-p', email: 'owner@pay.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Pay Cafe', description: 'A small cafe with a counter.', category: 'Hotel', starRating: 3, owner: ownerDoc._id, company,
      location: { city: 'Kathmandu', address: 'Thamel' }, contact: { phone: '9800000000', email: 'h@pay.test' }, images: ['https://pay.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotelId = String(hotel._id);
    const tea = await MenuItem.create({ hotel: hotel._id, name: 'Tea', category: 'Drinks', price: 100, isAvailable: true });
    const staff = (role) => ({ _id: new mongoose.Types.ObjectId(), fullname: `Test ${role}`, role: { name: role }, companyRole: role, company, assignedProperties: [hotel._id] });
    const owner = { ...staff('owner'), _id: ownerDoc._id };
    const reception = staff('receptionist');
    const kitchen = staff('chief');

    const made = await call(counter.createCounterQr, { user: owner, body: { hotelId } });
    const token = made.body.data.url.split('/').pop();

    let n = 0;
    const place = async (quantity, pickupMode) => {
      const res = await call(qr.createGuestOrder, { body: {
        hotelId, orderType: 'takeaway', counterToken: token, customerName: 'Sita', guestSessionId: `GUEST-pay-${n}`,
        idempotencyKey: `pay-idem-${++n}`, pickupMode, items: [{ menuItem: String(tea._id), quantity }],
      } });
      assert.equal(res.status, 201, res.body.message);
      return res.body.order._id;
    };
    const pay = (sessionId, body, user = reception) =>
      call(dining.postPayment, { params: { id: String(sessionId) }, body: { idempotencyKey: `k-${Math.random()}-${Date.now()}-abcdefgh`, ...body }, user });
    const cook = async (orderId) => {
      for (const status of ['preparing', 'ready']) {
        const r = await call(orders.updateOrderStatus, { user: kitchen, params: { orderId: String(orderId) }, body: { status } });
        assert.equal(r.status, 200, r.body.message);
      }
    };

    // ---- Eat here, paid in cash with change ----
    const a = await place(2, 'eatHere');
    const listed = await call(orders.listTakeawayRequests, { user: reception, query: { hotelId } });
    const shown = listed.body.orders.find((o) => String(o._id) === String(a));
    assert.equal(shown.totalPrice, 200, 'items only');
    assert.deepEqual(shown.payable, { subtotal: 200, serviceCharge: 0, tax: 26, total: 226 }, 'staff are told to collect items + 13% VAT');

    const confirmA = await call(orders.confirmTakeawayOrder, { user: reception, params: { orderId: String(a) } });
    assert.equal(confirmA.status, 200, confirmA.body.message);
    assert.equal(confirmA.body.order.payable.total, 226);
    const tabA = await DiningSession.findById(confirmA.body.sessionId).lean();
    assert.equal(tabA.totals.total, 226, 'the bill matches what staff were told to collect');
    assert.equal(tabA.totals.tax, 26);

    const tooLittle = await pay(tabA._id, { method: 'cash', tendered: 100 });
    assert.equal(tooLittle.status, 400, 'cash tendered must cover the amount');
    const cash = await pay(tabA._id, { method: 'cash', tendered: 300 });
    assert.equal(cash.status, 201, cash.body.message);
    assert.equal(cash.body.data.payment.amount, 226);
    assert.equal(cash.body.data.payment.change, 74);
    assert.equal(cash.body.data.session.status, 'open', 'kitchen has not finished, so the bill stays open');

    await cook(a);
    const closedA = await DiningSession.findById(tabA._id).lean();
    assert.equal(closedA.status, 'closed', 'closes by itself once paid and ready');
    assert.ok(closedA.receiptNumber);
    const orderA = await Order.findById(a).lean();
    assert.equal(orderA.paymentStatus, 'paid');
    assert.equal(orderA.status, 'delivered');
    const ledgerA = await PaymentTransaction.find({ diningSession: tabA._id }).lean();
    assert.equal(ledgerA.length, 1);
    assert.equal(ledgerA[0].amount, 226);
    assert.equal(ledgerA[0].method, 'cash');
    assert.equal(ledgerA[0].status, 'captured');

    // ---- Take away, paid after cooking, split between card and a wallet ----
    const b = await place(3, 'takeaway');
    const confirmB = await call(orders.confirmTakeawayOrder, { user: reception, params: { orderId: String(b) } });
    const tabB = confirmB.body.sessionId;
    assert.equal(confirmB.body.order.payable.total, 339);
    await cook(b);
    assert.equal((await DiningSession.findById(tabB).lean()).status, 'open', 'ready but unpaid stays open');

    assert.equal((await pay(tabB, { method: 'esewa', amount: 100 })).status, 400, 'wallet payments need a reference');
    const card = await pay(tabB, { method: 'card', amount: 200, reference: 'CARD-4242' });
    assert.equal(card.status, 201, card.body.message);
    assert.equal(card.body.data.session.totals.balance, 139);
    assert.equal((await pay(tabB, { method: 'cash', amount: 500 })).status, 400, 'cannot take more than is owed');
    const wallet = await pay(tabB, { method: 'esewa', amount: 139, reference: 'ESW-0001' });
    assert.equal(wallet.status, 201, wallet.body.message);

    const closedB = await DiningSession.findById(tabB).lean();
    assert.equal(closedB.status, 'closed');
    assert.equal(closedB.totals.paid, 339);
    assert.equal(closedB.totals.balance, 0);
    assert.equal((await Order.findById(b).lean()).paymentStatus, 'paid');
    const ledgerB = await PaymentTransaction.find({ diningSession: tabB }).sort({ createdAt: 1 }).lean();
    assert.deepEqual(ledgerB.map((p) => [p.method, p.amount]), [['card', 200], ['esewa', 139]]);
    assert.equal(ledgerB.reduce((s, p) => s + p.amount, 0), 339, 'ledger adds up to the bill');

    // ---- Bank transfer / QR payment needs the reference ----
    const c = await place(1, 'takeaway');
    const tabC = (await call(orders.confirmTakeawayOrder, { user: reception, params: { orderId: String(c) } })).body.sessionId;
    assert.equal((await pay(tabC, { method: 'bank', amount: 113 })).status, 400);
    assert.equal((await pay(tabC, { method: 'bank', amount: 113, reference: 'FONEPAY-77' })).status, 201);
    await cook(c);
    assert.equal((await Order.findById(c).lean()).paymentStatus, 'paid');
  });
});
