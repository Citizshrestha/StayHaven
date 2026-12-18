import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Check-Out's Print Invoice finds the booking's own invoice, Extend Stay knows
// the whole stay's length, and Hotel Management shows the commission StayHaven
// really charges instead of a hardcoded 15%.
test('invoice by booking, stay length, real commission rate', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Commission } = await import('../models/commission.model.js');
    const { getInvoices, getBillingSummary } = await import('../controllers/receptionController.js');
    const { monthStart } = await import('../controllers/receptionScope.js');
    const { getDashboardOverview } = await import('../controllers/guestDashboardController.js');
    const { getAdminHotels } = await import('../controllers/adminController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, ...req }, res, reject)).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-b2', email: 'owner@b2.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotelOf = (name) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: name }, contact: { phone: '9800000000', email: 'h@b2.test' }, images: ['https://b2.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotel = await hotelOf('Batch Two Hotel');
    const other = await hotelOf('Other Hotel');
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'R1', roomNumber: '101', type: 'double', price: 1000 });
    const desk = (await User.create({ fullname: 'Desk', username: 'desk-b2', email: 'd@b2.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id] })).toObject();
    const guest = await User.create({ fullname: 'Sita Gurung', username: 'sita-b2', email: 'sita@b2.test', password: 'isolated-tests-only' });

    const day = 86400000;
    const now = Date.now();
    const book = (offset, nights, extra = {}) => Booking.create({ hotel: hotel._id, company, room: room._id, guestInfo: { name: 'Sita' },
      checkIn: new Date(now + offset * day), checkOut: new Date(now + (offset + nights) * day), guests: { adults: 1, children: 0 },
      totalAmount: 1130 * nights, status: 'Checked-In', ...extra });

    // Print Invoice: only the chosen booking's invoice comes back
    const stay = await book(-1, 6, { user: guest._id });
    const otherStay = await book(-2, 3);
    const invoiceFor = (b, n) => Invoice.create({ hotel: hotel._id, company, booking: b._id, guest: new mongoose.Types.ObjectId(),
      invoiceId: `INV-B2-${n}`, guestName: 'Sita', charges: { total: 100 }, status: 'paid' });
    assert.deepEqual((await call(getBillingSummary, { user: desk })).body.data,
      { totalRevenue: 0, totalInvoices: 0, pending: 0, overdue: 0 });
    await invoiceFor(stay, 1);
    await invoiceFor(otherStay, 2);
    const start = monthStart('Asia/Kathmandu');
    await Invoice.collection.insertMany([
      { hotel: hotel._id, status: 'pending', balance: 55, paid: 5, charges: { total: 60 }, createdAt: new Date(+start - 1) },
      { hotel: hotel._id, status: 'overdue', balance: 90, paid: 10, charges: { total: 100 }, issuedAt: start },
      { hotel: other._id, status: 'pending', balance: 500, paid: 500, charges: { total: 1000 }, issuedAt: start },
    ]);
    assert.deepEqual((await call(getBillingSummary, { user: desk })).body.data,
      { totalRevenue: 15, totalInvoices: 4, pending: 55, overdue: 90 });
    const mine = await call(getInvoices, { user: desk, query: { booking: String(stay._id) } });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.summary, { totalInvoices: 1, totalRevenue: 360, pending: 55,
      overdue: 90, thisMonthRevenue: 300, prevMonthRevenue: 60 });
    assert.deepEqual(mine.body.data.map((i) => i.invoiceId), ['INV-B2-1']);
    const none = await call(getInvoices, { user: desk, query: { booking: String(new mongoose.Types.ObjectId()) } });
    assert.equal(none.body.data.length, 0, 'a booking without an invoice returns none, not every invoice');
    const bad = await call(getInvoices, { user: desk, query: { booking: { $ne: null } } });
    assert.equal(bad.status, 400, 'an operator object is refused, not used as a filter');

    // Extend Stay: the dashboard sends the whole stay, so 6 + 1 shows 7
    const overview = await call(getDashboardOverview, { user: { _id: guest._id } });
    assert.equal(overview.status, 200);
    assert.equal(overview.body.data.activeBooking.durationNights, 6);

    // Hotel Management: a hotel's own rule wins, the rest get the platform rate (10%)
    await Commission.create({ name: 'Special', scope: 'hotel', hotel: other._id, rate: 7, isActive: true });
    const list = await call(getAdminHotels, { user: { _id: new mongoose.Types.ObjectId(), role: { name: 'superadmin' } } });
    assert.equal(list.status, 200);
    const rates = Object.fromEntries(list.body.data.map((h) => [h.name, h.commissionRate]));
    assert.deepEqual(rates, { 'Batch Two Hotel': 10, 'Other Hotel': 7 });

    // Guest bell: a front-desk reply notifies the guest with a link to the chat
    const { Notification } = await import('../models/notification.schema.js');
    const { sendMessage } = await import('../controllers/messagingController.js');
    const reply = await call(sendMessage, { user: desk, body: { channel: 'reception', guestUser: String(guest._id), content: 'Your towels are on the way', hotelId: String(hotel._id) } });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    let note = null;
    for (let i = 0; i < 40 && !note; i++) {
      note = await Notification.findOne({ user: guest._id, type: 'message' }).lean();
      if (!note) await new Promise((r) => setTimeout(r, 50)); // the notification is written after the reply returns
    }
    assert.ok(note, 'the guest got a notification');
    assert.equal(note.actionUrl, '/guest-dashboard/chat');
  });
});
