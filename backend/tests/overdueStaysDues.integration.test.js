import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A stay past its check-out date is checked out automatically ONLY when it
// owes nothing. Every kind of money still owed keeps the guest checked in,
// keeps the room occupied, and tells the front desk once.
test('automatic check-out never closes a stay that still owes money', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { Guest } = await import('../models/guest.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    await import('../models/company.schema.js');
    await import('../models/diningSession.schema.js');
    const dining = await import('../services/diningSessionService.js');
    const { releaseOverdueStays, stayDues } = await import('../services/overdueStays.js');
    const { dayRange } = await import('../controllers/receptionScope.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const H = 3600000;
    const TODAY = dayRange('Asia/Kathmandu').start;
    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-od', email: 'owner@od.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Dues Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@od.test' }, images: ['https://od.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    await User.create({ fullname: 'Desk', username: 'desk-od', email: 'd@od.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [hotel._id], isActive: true });

    let n = 0;
    // A paid stay that ended yesterday, still checked in, in its own room.
    const overdueStay = async (name, extra = {}) => {
      n += 1;
      const room = await Room.create({ hotel: hotel._id, company, roomName: `R${n}`, roomNumber: String(100 + n), type: 'double', price: 1000, status: 'occupied' });
      const stay = await Booking.create({ hotel: hotel._id, company, room: room._id,
        checkIn: new Date(TODAY.getTime() - 48 * H), checkOut: new Date(TODAY.getTime() - 24 * H),
        guests: { adults: 1, children: 0 }, totalAmount: 1000, paidAmount: 1000, paymentStatus: 'paid', status: 'Checked-In',
        guestInfo: { name, email: `${name.toLowerCase().replace(/\W/g, '')}@od.test` }, confirmationCode: `SH-${n}`, ...extra });
      return { room, stay };
    };
    const roomOrder = (room, extra = {}) => Order.create({ hotel: hotel._id, room: room._id, roomNumber: room.roomNumber, orderType: 'roomService',
      items: [{ name: 'Momo', quantity: 1, price: 300 }], totalPrice: 300, status: 'delivered', ...extra });

    // Each kind of money still owed.
    const partPaid = await overdueStay('Part Paid', { paidAmount: 400, paymentStatus: 'partial' });
    const unpaid = await overdueStay('Unpaid', { paidAmount: 0, paymentStatus: 'unpaid' });
    const invoiced = await overdueStay('Invoice Due');                                      // booking says paid, invoice doesn't
    const guestDoc = await Guest.create({ hotel: hotel._id, company, firstName: 'Invoice', lastName: 'Due', fullName: 'Invoice Due', email: 'invoicedue@od.test', phone: '9800000001' }).catch(() => null);
    await Invoice.create({ hotel: hotel._id, company, booking: invoiced.stay._id, guest: guestDoc?._id || new mongoose.Types.ObjectId(), total: 1300, paid: 1000, balance: 300, status: 'partial' });
    const unbilled = await overdueStay('Unbilled Order');                                    // order not on any bill yet
    await roomOrder(unbilled.room, { createdAt: new Date(TODAY.getTime() - 30 * H) });
    const onBill = await overdueStay('Room Service Bill');                                   // order on the stay's room bill
    await roomOrder(onBill.room, { createdAt: new Date(TODAY.getTime() - 30 * H) });
    const cooking = await overdueStay('Still Cooking');                                      // food still being prepared
    await roomOrder(cooking.room, { status: 'preparing', createdAt: new Date(TODAY.getTime() - 30 * H) });
    await dining.ensureSessionsForOrphanOrders(hotel._id);                                   // puts the last two on the stay bills
    // The unbilled one must stay unbilled for its case: detach it again.
    await Order.updateMany({ room: unbilled.room._id }, { $unset: { session: 1 } });

    // Nothing owed.
    const settled = await overdueStay('All Paid');
    const prevGuestOrder = await overdueStay('Previous Guest Order');                        // an unpaid order from before this stay
    await roomOrder(prevGuestOrder.room, { createdAt: new Date(TODAY.getTime() - 60 * H) });
    const paidOrders = await overdueStay('Paid Orders');                                     // paid and cancelled orders don't count
    await roomOrder(paidOrders.room, { paymentStatus: 'paid', createdAt: new Date(TODAY.getTime() - 30 * H) });
    await roomOrder(paidOrders.room, { status: 'cancelled', createdAt: new Date(TODAY.getTime() - 30 * H) });
    // Due out today and owing: not overdue yet, left alone, no notice.
    n += 1;
    const todayRoom = await Room.create({ hotel: hotel._id, company, roomName: 'T', roomNumber: 'T1', type: 'double', price: 1000, status: 'occupied' });
    const dueToday = await Booking.create({ hotel: hotel._id, company, room: todayRoom._id, checkIn: new Date(TODAY.getTime() - 24 * H), checkOut: TODAY,
      guests: { adults: 1, children: 0 }, totalAmount: 1000, paidAmount: 0, paymentStatus: 'unpaid', status: 'Checked-In', guestInfo: { name: 'Due Today' } });

    // Sanity: the dues check sees what we set up.
    assert.equal((await stayDues(await Booking.findById(onBill.stay._id).lean())).roomService > 0, true, 'room-service bill counted');
    assert.equal((await stayDues(await Booking.findById(cooking.stay._id).lean())).kitchenOrders, 1, 'cooking order counted');
    assert.equal((await stayDues(await Booking.findById(unbilled.stay._id).lean())).unbilledOrders, 1, 'unbilled order counted');

    const result = await releaseOverdueStays({ hotelId: hotel._id, summaryOver: 100 });
    assert.deepEqual(result, { released: 3, held: 6 });

    const status = async (x) => (await Booking.findById(x.stay._id).lean()).status;
    const roomStatus = async (x) => (await Room.findById(x.room._id).lean()).status;
    const notice = (x) => Notification.findOne({ 'payload.bookingId': String(x.stay._id) }).lean();

    for (const [label, x, why] of [
      ['part paid', partPaid, /Rs\s?600 to pay/],
      ['unpaid', unpaid, /Rs\s?1,000 to pay/],
      ['invoice balance', invoiced, /Rs\s?300 to pay/],
      ['unbilled room-service order', unbilled, /1 room-service order not billed yet/],
      ['room-service bill', onBill, /to pay/],
      ['food still cooking', cooking, /still being prepared/],
    ]) {
      assert.equal(await status(x), 'Checked-In', `${label}: not checked out`);
      assert.equal(await roomStatus(x), 'occupied', `${label}: room stays occupied`);
      const msg = await notice(x);
      assert.ok(msg, `${label}: desk told`);
      assert.match(msg.title, /^Past check-out, still owes: /, label);
      assert.match(msg.message, why, `${label}: ${msg.message}`);
      assert.match(msg.message, /Take payment, then check them out/);
      assert.ok((await Booking.findById(x.stay._id).lean()).overdueDueNoticeAt, `${label}: told once, recorded`);
    }
    for (const [label, x] of [['all paid', settled], ['previous guest order', prevGuestOrder], ['paid/cancelled orders', paidOrders]]) {
      assert.equal(await status(x), 'Checked-Out', `${label}: checked out`);
      assert.equal(await roomStatus(x), 'available', `${label}: room free`);
      assert.match((await notice(x)).title, /^Checked out automatically: /, label);
    }
    assert.equal((await Booking.findById(dueToday._id).lean()).status, 'Checked-In', 'due out today: left for the desk');
    assert.equal(await Notification.countDocuments({ 'payload.bookingId': String(dueToday._id) }), 0, 'due today: no notice');

    // Running again: still held, and no repeat notices.
    const noticesBefore = await Notification.countDocuments({});
    assert.deepEqual(await releaseOverdueStays({ hotelId: hotel._id, summaryOver: 100 }), { released: 0, held: 6 });
    assert.equal(await Notification.countDocuments({}), noticesBefore, 'the desk is told once, not every minute');

    // Once the money is paid, the next run checks them out.
    await Booking.updateOne({ _id: unpaid.stay._id }, { $set: { paidAmount: 1000, paymentStatus: 'paid' } });
    await Invoice.updateOne({ booking: invoiced.stay._id }, { $set: { paid: 1300, balance: 0, status: 'paid' } });
    assert.deepEqual(await releaseOverdueStays({ hotelId: hotel._id, summaryOver: 100 }), { released: 2, held: 4 });
    assert.equal(await status(unpaid), 'Checked-Out');
    assert.equal(await roomStatus(unpaid), 'available');
    assert.equal(await status(invoiced), 'Checked-Out');
    assert.equal(await status(partPaid), 'Checked-In', 'still owing: still in');

    // If what's owed can't be worked out, the stay is left alone.
    const unknown = await overdueStay('Unknown Balance');
    const realFind = Invoice.find;
    Invoice.find = function patched(...args) {
      if (String(args[0]?.booking) === String(unknown.stay._id)) throw new Error('database hiccup');
      return realFind.apply(this, args);
    };
    try {
      await releaseOverdueStays({ hotelId: hotel._id, summaryOver: 100 });
    } finally {
      Invoice.find = realFind;
    }
    assert.equal(await status(unknown), 'Checked-In', 'unknown balance: not checked out');
    assert.equal(await roomStatus(unknown), 'occupied');
  });
});
