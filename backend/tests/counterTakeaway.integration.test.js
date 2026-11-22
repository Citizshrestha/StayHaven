import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Counter QR takeaway: walk-ins order from their phone without an account; the
// order waits until a receptionist, waiter or manager confirms it, and only
// then reaches the kitchen and gets a bill. Plus: stale table/room QR images
// are rebuilt with the current site address.
test('counter QR takeaway ordering', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { HotelTable } = await import('../models/hotelTable.schema.js');
    const { MenuItem } = await import('../models/menuItem.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { DiningSession } = await import('../models/diningSession.schema.js');
    const qr = await import('../controllers/guestController.js');
    const counter = await import('../controllers/counterQrController.js');
    const orders = await import('../controllers/orderController.js');
    const hotels = await import('../controllers/hotelController.js');
    const tables = await import('../controllers/hotelTableController.js');
    const { ensureSessionsForOrphanOrders } = await import('../services/diningSessionService.js');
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
    const ownerDoc = await User.create({ fullname: 'Owner', username: 'owner-c', email: 'owner@counter.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Counter Cafe', description: 'A small cafe with a counter.', category: 'Hotel', starRating: 3, owner: ownerDoc._id, company,
      location: { city: 'Kathmandu', address: 'Thamel' }, contact: { phone: '9800000000', email: 'h@counter.test' }, images: ['https://counter.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotelId = String(hotel._id);
    const otherCompany = new mongoose.Types.ObjectId();
    const otherHotel = await Hotel.create({ name: 'Elsewhere', description: 'fixture', category: 'Hotel', starRating: 3, owner: new mongoose.Types.ObjectId(), company: otherCompany,
      location: { city: 'Pokhara', address: 'x' }, contact: { phone: '9800000001', email: 'o@counter.test' }, images: ['https://counter.invalid/o.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const tea = await MenuItem.create({ hotel: hotel._id, name: 'Tea', category: 'Drinks', price: 100, isAvailable: true });

    const staff = (role, extra = {}) => ({ _id: new mongoose.Types.ObjectId(), fullname: `Test ${role}`, role: { name: role }, companyRole: role, company, assignedProperties: [hotel._id], ...extra });
    const owner = { ...staff('owner'), _id: ownerDoc._id };
    const reception = staff('receptionist');
    const waiter = staff('waiter');
    const kitchen = staff('chief');
    const outsider = { ...staff('hoteladmin'), company: otherCompany, assignedProperties: [otherHotel._id] };

    // ---- Counter QR management ----
    const none = await call(counter.getCounterQr, { user: owner, query: { hotelId } });
    assert.equal(none.status, 200, JSON.stringify(none.body));
    assert.equal(none.body.data.exists, false);
    assert.equal((await call(counter.getCounterQr, { user: outsider, query: { hotelId } })).status, 403);
    assert.equal((await call(counter.getCounterQr, { user: reception, query: { hotelId } })).status, 403, 'only hotel admins manage it');

    const made = await call(counter.createCounterQr, { user: owner, body: { hotelId } });
    assert.equal(made.status, 201);
    assert.match(made.body.data.url, /\/guest\/counter\/CTR-[a-f0-9]{24}$/);
    assert.match(made.body.data.image, /^data:image\/png;base64,/);
    const token = made.body.data.url.split('/').pop();

    // The token never leaks through public hotel data.
    const pub = await call(hotels.getHotelById, { params: { id: hotelId } });
    assert.equal(JSON.stringify(pub.body).includes(token), false, 'public hotel page has no counter token');
    const list = await call(hotels.getAllHotels, { query: {} });
    assert.equal(JSON.stringify(list.body).includes(token), false, 'hotel search has no counter token');

    const again = await call(counter.createCounterQr, { user: owner, body: { hotelId } });
    assert.equal(again.body.data.url.split('/').pop(), token, 'creating twice keeps the same QR');

    // ---- Guest opens the counter QR ----
    const open = await call(qr.getCounterByToken, { params: { token } });
    assert.equal(open.status, 200);
    assert.equal(open.body.data.hotel.name, 'Counter Cafe');
    assert.equal(open.body.data.open, true);
    assert.equal(open.body.data.hotel.contact, undefined, 'no email or other contact details beyond the phone');
    assert.equal((await call(qr.getCounterByToken, { params: { token: 'CTR-nope' } })).status, 404);
    assert.equal((await call(qr.getCounterByToken, { params: { token: `CTR-${'0'.repeat(24)}` } })).status, 404);

    // ---- Ordering ----
    let n = 0;
    const order = (body = {}) => call(qr.createGuestOrder, { body: {
      hotelId, orderType: 'takeaway', counterToken: token, customerName: 'Sita', guestSessionId: 'GUEST-phone-1',
      idempotencyKey: `idem-${++n}`, items: [{ menuItem: String(tea._id), quantity: 2 }], ...body,
    } });

    assert.equal((await order({ customerName: '' })).status, 400, 'takeaway needs a name');
    assert.equal((await order({ customerName: 'S' })).status, 400);
    assert.equal((await order({ counterToken: 'CTR-bad' })).status, 400);
    assert.equal((await order({ counterToken: `CTR-${'a'.repeat(24)}` })).status, 400, 'unknown counter token');
    assert.equal((await order({ hotelId: String(otherHotel._id) })).status, 400, 'token of another hotel');
    assert.equal((await order({ pickupMode: 'drone' })).status, 400);
    assert.equal((await order({ customerPhone: 'call me' })).status, 400);

    const placed = await order({ pickupMode: 'eatHere', customerPhone: '+977 9800000000' });
    assert.equal(placed.status, 201, placed.body.message);
    assert.equal(placed.body.order.awaitingCounter, true);
    assert.equal(placed.body.order.pickupMode, 'eatHere');
    const first = await Order.findById(placed.body.order._id).lean();
    assert.equal(first.session, undefined, 'no bill until staff confirm');
    assert.equal(first.totalPrice, 200, 'priced from the menu');

    // Waiting orders are hidden from the kitchen and blocked from cooking.
    const seen = async (user) => (await call(orders.getOrders, { user, query: { hotelId, status: 'pending' } })).body.orders.map((o) => String(o._id));
    assert.equal((await seen(kitchen)).includes(String(first._id)), false, 'kitchen does not see it');
    assert.equal((await seen(waiter)).includes(String(first._id)), false, 'not on the order boards either: it is in the to-confirm panel');
    const early = await call(orders.updateOrderStatus, { user: kitchen, params: { orderId: String(first._id) }, body: { status: 'preparing' } });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'AWAITING_COUNTER');

    // The orphan-bill sweep leaves it alone.
    await ensureSessionsForOrphanOrders(hotelId);
    assert.equal((await Order.findById(first._id).lean()).session, undefined);

    // Requests list for front of house.
    const reqs = await call(orders.listTakeawayRequests, { user: reception, query: { hotelId } });
    assert.equal(reqs.status, 200);
    assert.equal(reqs.body.count, 1);
    assert.equal(reqs.body.orders[0].customerName, 'Sita');
    assert.equal((await call(orders.listTakeawayRequests, { user: outsider, query: { hotelId } })).status, 403);

    // ---- Confirm ----
    const confirm = (user, id) => call(orders.confirmTakeawayOrder, { user, params: { orderId: String(id) } });
    assert.equal((await confirm(outsider, first._id)).status, 404, 'other hotel staff cannot confirm');
    const ok = await confirm(reception, first._id);
    assert.equal(ok.status, 200, ok.body.message);
    const confirmed = await Order.findById(first._id).lean();
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.awaitingCounter, false);
    assert.equal(String(confirmed.counterConfirmedBy), String(reception._id));
    const tab = await DiningSession.findById(confirmed.session).lean();
    assert.equal(tab.type, 'takeaway');
    assert.equal(tab.source, 'qr');
    assert.equal((await confirm(waiter, first._id)).status, 409, 'confirming twice is refused');
    assert.equal((await seen(kitchen)).length, 0, 'kitchen asked for pending only');
    const kitchenAll = (await call(orders.getOrders, { user: kitchen, query: { hotelId, status: 'confirmed' } })).body.orders;
    assert.equal(kitchenAll.length, 1, 'kitchen sees it once confirmed');
    assert.equal((await call(orders.updateOrderStatus, { user: kitchen, params: { orderId: String(first._id) }, body: { status: 'preparing' } })).status, 200);

    // ---- Guest cancel / staff reject ----
    const second = await order();
    const cancel = (id, guestSessionId) => call(qr.cancelGuestCounterOrder, { params: { orderId: String(id) }, body: { guestSessionId } });
    assert.equal((await cancel(second.body.order._id, 'GUEST-someone-else')).status, 404, 'only the phone that ordered');
    assert.equal((await cancel(second.body.order._id, 'GUEST-phone-1')).status, 200);
    assert.equal((await Order.findById(second.body.order._id).lean()).status, 'cancelled');
    assert.equal((await cancel(first._id, 'GUEST-phone-1')).status, 409, 'too late once the kitchen has it');
    assert.equal((await confirm(reception, second.body.order._id)).status, 409);

    const third = await order({ guestSessionId: 'GUEST-phone-2' });
    const reject = await call(orders.rejectTakeawayOrder, { user: waiter, params: { orderId: String(third.body.order._id) }, body: { reason: 'Kitchen closed' } });
    assert.equal(reject.status, 200);
    const rejected = await Order.findById(third.body.order._id).lean();
    assert.equal(rejected.status, 'cancelled');
    assert.equal(rejected.cancellationReason, 'Kitchen closed');
    const status = await call(qr.getGuestOrderStatus, { params: { orderId: String(third.body.order._id) }, query: { guestSessionId: 'GUEST-phone-2' } });
    assert.equal(status.body.order.cancellationReason, 'Kitchen closed', 'the customer sees why');
    assert.equal((await call(qr.getGuestOrderStatus, { params: { orderId: 'x' }, query: { guestSessionId: 'GUEST-phone-2' } })).status, 404);

    // ---- Limits ----
    for (let i = 0; i < 3; i += 1) assert.equal((await order({ guestSessionId: 'GUEST-busy' })).status, 201);
    const fourth = await order({ guestSessionId: 'GUEST-busy' });
    assert.equal(fourth.status, 429, 'one phone can have 3 waiting orders');

    // Paused counter: the page opens, ordering is refused.
    await call(counter.setCounterQrActive, { user: owner, body: { hotelId, isActive: false } });
    assert.equal((await call(qr.getCounterByToken, { params: { token } })).body.data.open, false);
    const paused = await order({ guestSessionId: 'GUEST-late' });
    assert.equal(paused.status, 409);
    assert.equal(paused.body.code, 'COUNTER_PAUSED');
    await call(counter.setCounterQrActive, { user: owner, body: { hotelId, isActive: true } });

    // Regenerating retires the old printed QR.
    const fresh = await call(counter.createCounterQr, { user: owner, body: { hotelId, regenerate: true } });
    const newToken = fresh.body.data.url.split('/').pop();
    assert.notEqual(newToken, token);
    assert.equal((await call(qr.getCounterByToken, { params: { token } })).status, 404);
    assert.equal((await order({ guestSessionId: 'GUEST-new', counterToken: token })).status, 400);
    assert.equal((await order({ guestSessionId: 'GUEST-new', counterToken: newToken })).status, 201);

    // Abandoned requests expire after 3 hours.
    await Order.collection.updateMany({ awaitingCounter: true }, { $set: { createdAt: new Date(Date.now() - 4 * 3600000) } });
    const after = await call(orders.listTakeawayRequests, { user: reception, query: { hotelId } });
    assert.equal(after.body.count, 0);
    assert.equal(await Order.countDocuments({ cancellationReason: /within 3 hours/ }), 4);

    // ---- Dine-in name is optional now ----
    const table = await HotelTable.create({ hotel: hotel._id, company, tableNumber: '3', capacity: 4, isQrActive: true, isActive: true, createdBy: ownerDoc._id });
    const dine = await call(qr.createGuestOrder, { body: { hotelId, orderType: 'dineIn', tableToken: table.uniqueToken, guestSessionId: 'GUEST-table',
      idempotencyKey: 'idem-table', items: [{ menuItem: String(tea._id), quantity: 1 }] } });
    assert.equal(dine.status, 201, JSON.stringify(dine.body));
    assert.equal((await Order.findById(dine.body.order._id).lean()).customerName, 'Guest');
    assert.equal((await Order.findById(dine.body.order._id).lean()).awaitingCounter, false, 'table orders go straight through');

    // ---- Stale table QR images are rebuilt with the current address ----
    await HotelTable.updateOne({ _id: table._id }, { $set: { qrCodeData: `http://localhost:5173/guest/table/${table.uniqueToken}`, qrCodeImage: 'data:image/png;base64,AAAA' } });
    const prev = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'https://stayhaven.example';
    try {
      const listed = await call(tables.getTables, { user: owner, query: { hotelId } });
      assert.equal(listed.status, 200);
      const fixed = await HotelTable.findById(table._id).lean();
      assert.equal(fixed.qrCodeData, `https://stayhaven.example/guest/table/${table.uniqueToken}`);
      assert.notEqual(fixed.qrCodeImage, 'data:image/png;base64,AAAA');
    } finally {
      if (prev === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = prev;
    }
  });
});
