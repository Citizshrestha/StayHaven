import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

process.env.JWT_ACCESS_SECRET ||= process.env.JWT_SECRET || 'order-notify-test-secret';

// Who hears about a food order, for every way of ordering: guest portal room
// service, room QR, table QR, counter takeaway and counter "eat here".
// Guests with an account get saved notices for "received", "being prepared",
// "on its way", "delivered"; the kitchen, waiters and reception get a saved
// "new order" notice whatever the channel.
test('order notifications for every order type', { timeout: 600000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { HotelTable } = await import('../models/hotelTable.schema.js');
    const { MenuItem } = await import('../models/menuItem.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const qr = await import('../controllers/guestController.js');
    const portal = await import('../controllers/guestDashboardController.js');
    const orders = await import('../controllers/orderController.js');
    const counter = await import('../controllers/counterQrController.js');
    const rooms = await import('../controllers/roomRequestController.js');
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
    // Notices are sent fire-and-forget after the response; give them a moment.
    const settle = () => new Promise((r) => setTimeout(r, 150));
    const noticesFor = async (user) => { await settle(); return Notification.find({ user: user._id }).sort({ createdAt: 1 }).lean(); };
    const titles = async (user) => (await noticesFor(user)).map((n) => n.title);

    let seq = 0;
    async function fixtures() {
      seq += 1;
      const company = new mongoose.Types.ObjectId();
      const owner = await User.create({ fullname: 'Owner', username: `owner-n${seq}`, email: `owner${seq}@notify.test`, password: 'isolated-tests-only', companyRole: 'owner', company });
      const hotel = await Hotel.create({ name: 'Notify Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
        location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `h${seq}@notify.test` }, images: ['https://notify.invalid/h.jpg'],
        priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
      const staffOf = (role) => User.create({ fullname: `Test ${role}`, username: `${role}-n${seq}`, email: `${role}${seq}@notify.test`, password: 'isolated-tests-only',
        companyRole: role, company, assignedProperties: [hotel._id], isActive: true });
      const kitchen = await staffOf('chief');
      const waiter = await staffOf('waiter');
      const reception = await staffOf('receptionist');
      const guest = await User.create({ fullname: 'Citiz', username: `guest-n${seq}`, email: `citiz${seq}@notify.test`, password: 'isolated-tests-only', contact: '9800000000' });
      const room = await Room.create({ hotel: hotel._id, company, roomName: 'R5', roomNumber: '5', type: 'double', price: 100, status: 'occupied', isQrActive: true });
      const table = await HotelTable.create({ hotel: hotel._id, company, tableNumber: '1', capacity: 4, isQrActive: true, isActive: true, createdBy: owner._id });
      const thali = await MenuItem.create({ hotel: hotel._id, name: 'Thakali Khana', category: 'Dinner', price: 500, isAvailable: true });
      const day = 86400000;
      const stay = await Booking.create({ user: guest._id, hotel: hotel._id, company, room: room._id, status: 'Checked-In',
        checkIn: new Date(Date.now() - day), checkOut: new Date(Date.now() + day), guests: { adults: 1, children: 0 }, totalAmount: 200,
        guestInfo: { name: 'Citiz', email: guest.email, phone: '9800000000' } });
      return { hotel, hotelId: String(hotel._id), owner, kitchen, waiter, reception, guest, room, table, thali, stay };
    }
    const scenario = (name, run) => t.test(name, async () => { await db.reset(); await run(await fixtures()); });
    const move = (f, user, id, status) => call(orders.updateOrderStatus, { user, params: { orderId: String(id) }, body: { status } });

    await scenario('guest portal room service: guest hears every step, kitchen and floor hear the new order', async (f) => {
      const placed = await call(portal.placeOrder, { user: f.guest, body: { hotelId: f.hotelId, items: [{ menuItem: String(f.thali._id), quantity: 1 }] } });
      assert.equal(placed.status, 201, placed.body.message);
      const id = placed.body.data._id;
      const n = placed.body.data.orderNumber;

      assert.deepEqual(await titles(f.guest), [`Order #${n} received`], 'guest is told the order arrived');
      for (const staff of [f.kitchen, f.waiter, f.reception]) {
        const got = await noticesFor(staff);
        assert.equal(got.length, 1, `${staff.companyRole} gets one new-order notice`);
        assert.equal(got[0].type, 'new_order');
        assert.match(got[0].title, new RegExp(`#${n}`));
      }

      assert.equal((await move(f, f.kitchen, id, 'preparing')).status, 200);
      assert.equal((await move(f, f.kitchen, id, 'ready')).status, 200);
      assert.equal((await move(f, f.waiter, id, 'delivered')).status, 200);
      assert.deepEqual(await titles(f.guest), [
        `Order #${n} received`,
        `Order #${n} is being prepared`,
        `Order #${n} is on its way`,
        `Order #${n} delivered`,
      ]);
    });

    await scenario('room QR order is linked to the stay guest, who gets the same notices', async (f) => {
      const verified = await call(rooms.verifyRoomStay, { params: { token: f.room.uniqueToken }, body: { proof: f.guest.email } });
      assert.equal(verified.status, 200, verified.body.message);
      const pass = verified.body.data.stayPass;
      const placed = await call(qr.createGuestOrder, {
        get: (h) => (String(h).toLowerCase() === 'x-stay-pass' ? pass : undefined),
        body: { hotelId: f.hotelId, roomToken: f.room.uniqueToken, orderType: 'roomService', customerName: 'Citiz', idempotencyKey: 'room-1',
          guestSessionId: 'GUEST-room', items: [{ menuItem: String(f.thali._id), quantity: 1 }] },
      });
      assert.equal(placed.status, 201, placed.body.message);
      const order = await Order.findById(placed.body.order._id).lean();
      assert.equal(String(order.customerId), String(f.guest._id), 'order belongs to the guest of the stay');

      // The guest portal now lists it.
      const mine = await call(portal.getUserOrders, { user: f.guest, query: {} });
      assert.equal(mine.status, 200);
      assert.ok(JSON.stringify(mine.body).includes(String(order._id)));

      assert.equal((await move(f, f.kitchen, order._id, 'preparing')).status, 200);
      assert.deepEqual(await titles(f.guest), [`Order #${order.orderNumber} received`, `Order #${order.orderNumber} is being prepared`]);
      assert.equal((await noticesFor(f.kitchen)).filter((x) => x.type === 'new_order').length, 1, 'kitchen got the new order');
    });

    await scenario('table QR order: kitchen, waiter and reception get the new order', async (f) => {
      const placed = await call(qr.createGuestOrder, { body: { hotelId: f.hotelId, orderType: 'dineIn', tableToken: f.table.uniqueToken,
        guestSessionId: 'GUEST-table', customerName: 'Table guest', idempotencyKey: 'table-1', items: [{ menuItem: String(f.thali._id), quantity: 2 }] } });
      assert.equal(placed.status, 201, placed.body.message);
      for (const staff of [f.kitchen, f.waiter, f.reception]) {
        const got = (await noticesFor(staff)).filter((x) => x.type === 'new_order');
        assert.equal(got.length, 1, `${staff.companyRole} notified`);
        assert.match(got[0].message, /Table 1/);
      }
      const order = await Order.findById(placed.body.order._id).lean();
      assert.equal(order.customerId, undefined, 'anonymous table guest has no account');
      // Kitchen moves it on: waiter and reception hear each step.
      assert.equal((await move(f, f.kitchen, order._id, 'preparing')).status, 200);
      assert.ok((await titles(f.waiter)).includes(`Order #${order.orderNumber} preparing`));
    });

    for (const pickupMode of ['takeaway', 'eatHere']) {
      await scenario(`counter ${pickupMode}: front desk confirms, then the kitchen gets a saved notice`, async (f) => {
        const made = await call(counter.createCounterQr, { user: f.owner, body: { hotelId: f.hotelId } });
        assert.equal(made.status, 201, made.body.message);
        const token = made.body.data.url.split('/').pop();
        const placed = await call(qr.createGuestOrder, { body: { hotelId: f.hotelId, orderType: 'takeaway', counterToken: token, customerName: 'Walk In',
          guestSessionId: `GUEST-${pickupMode}`, pickupMode, idempotencyKey: `ctr-${pickupMode}`, items: [{ menuItem: String(f.thali._id), quantity: 1 }] } });
        assert.equal(placed.status, 201, placed.body.message);
        const id = placed.body.order._id;
        assert.equal((await noticesFor(f.kitchen)).length, 0, 'kitchen waits until the counter confirms');
        assert.equal((await noticesFor(f.reception)).length, 1, 'reception is asked to confirm');

        const ok = await call(orders.confirmTakeawayOrder, { user: f.reception, params: { orderId: String(id) } });
        assert.equal(ok.status, 200, ok.body.message);
        const cook = await noticesFor(f.kitchen);
        assert.equal(cook.length, 1);
        assert.equal(cook[0].type, 'new_order');
        assert.match(cook[0].title, /takeaway order/);
        assert.match(cook[0].message, pickupMode === 'eatHere' ? /eat here/ : /Pickup/);
      });
    }

    await scenario('staff-created orders reach cooks whose role is set on the Role document', async (f) => {
      const { Role } = await import('../models/role.schema.js');
      const role = await Role.findOne({ name: 'chief' }) || await Role.create({ name: 'chief' });
      const cook2 = await User.create({ fullname: 'Role Cook', username: `rolecook-${seq}`, email: `rolecook${seq}@notify.test`, password: 'isolated-tests-only',
        role: role._id, assignedProperties: [f.hotel._id], isActive: true });
      const made = await call(orders.createOrder, { user: f.waiter, body: { hotelId: f.hotelId, orderType: 'dineIn', tableNumber: '1',
        items: [{ menuItem: String(f.thali._id), quantity: 1 }] } });
      assert.equal(made.status, 201, made.body.message);
      assert.equal((await noticesFor(cook2)).filter((x) => x.type === 'new_order').length, 1);
    });
  });
});
