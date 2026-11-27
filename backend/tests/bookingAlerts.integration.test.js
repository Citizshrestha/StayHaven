import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// An online booking shows up in the front desk's notifications, once.
test('new online bookings notify the hotel front desk', { timeout: 300000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { announceNewBooking } = await import('../services/bookingAlerts.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'ba-owner', email: 'owner@ba.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Alert Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Gaidakot', address: 'x' }, contact: { phone: '9800000000', email: 'h@ba.test' }, images: ['https://ba.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const desk = await User.create({ fullname: 'Desk', username: 'ba-desk', email: 'desk@ba.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [hotel._id] });
    const kitchen = await User.create({ fullname: 'Cook', username: 'ba-cook', email: 'cook@ba.test', password: 'isolated-tests-only', companyRole: 'chief', company, assignedProperties: [hotel._id] });
    const otherDesk = await User.create({ fullname: 'Elsewhere', username: 'ba-other', email: 'other@ba.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [new mongoose.Types.ObjectId()] });
    const guest = await User.create({ fullname: 'Citiz Shrestha', username: 'ba-guest', email: 'citiz@ba.test', password: 'isolated-tests-only' });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'Deluxe', roomNumber: '102', type: 'double', price: 1300 });
    const booking = await Booking.create({ user: guest._id, hotel: hotel._id, company, room: room._id, status: 'Confirmed', paymentStatus: 'paid', paymentMethod: 'khalti',
      checkIn: new Date('2026-11-27T09:00:00Z'), checkOut: new Date('2026-11-28T06:00:00Z'), guests: { adults: 1, children: 1 }, totalAmount: 1469, paidAmount: 1469,
      guestInfo: { name: 'Citiz Shrestha', email: 'citiz@ba.test', phone: '9800000001' } });

    const first = await announceNewBooking(booking._id, { stage: 'paid' });
    assert.equal(first.sent, 2, 'receptionist + owner');
    const deskNotes = await Notification.find({ user: desk._id }).lean();
    assert.equal(deskNotes.length, 1);
    assert.equal(deskNotes[0].type, 'booking_confirmed');
    assert.equal(deskNotes[0].title, 'New booking: Citiz Shrestha');
    assert.match(deskNotes[0].message, /Room 102 · 27 Nov – 28 Nov · 1 night · 2 guests\. Paid Rs 1,469 by Khalti\./);
    assert.equal(await Notification.countDocuments({ user: kitchen._id }), 0);
    assert.equal(await Notification.countDocuments({ user: otherDesk._id }), 0);

    // A retried payment step doesn't repeat it.
    const again = await announceNewBooking(booking._id, { stage: 'paid' });
    assert.equal(again.duplicate, true);
    assert.equal(await Notification.countDocuments({ user: desk._id }), 1);

    // A bank-transfer booking asks the desk to verify the transfer.
    const pending = await Booking.create({ user: guest._id, hotel: hotel._id, company, room: room._id, status: 'Pending', paymentStatus: 'unpaid', paymentMethod: 'bank-transfer',
      checkIn: new Date('2026-12-02T09:00:00Z'), checkOut: new Date('2026-12-04T06:00:00Z'), guests: { adults: 2 }, totalAmount: 2938,
      guestInfo: { name: 'Citiz Shrestha', email: 'citiz@ba.test', phone: '9800000001' } });
    await announceNewBooking(pending._id, { stage: 'awaiting_transfer' });
    const verify = await Notification.findOne({ user: desk._id, 'payload.bookingId': String(pending._id) }).lean();
    assert.equal(verify.title, 'New booking to verify: Citiz Shrestha');
    assert.equal(verify.priority, 'high');
    assert.match(verify.message, /2 nights · 2 guests\. Bank transfer of Rs 2,938 to verify in Billing\./);
  });
});

// Everything the front desk has to act on reaches its bell, opening the right page.
test('key front-desk tasks are saved as notifications for the hotel desk', { timeout: 300000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const { WalletPaymentAttempt: Attempt } = await import('../models/walletPaymentAttempt.schema.js');
    const { notifyDesk } = await import('../services/bookingAlerts.js');
    const { deliverWalletNotification } = await import('../services/walletReconciliation.js');
    const bookings = await import('../controllers/bookingController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'kd-owner', email: 'owner@kd.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Desk Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Gaidakot', address: 'x' }, contact: { phone: '9800000000', email: 'h@kd.test' }, images: ['https://kd.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const desk = await User.create({ fullname: 'Desk', username: 'kd-desk', email: 'desk@kd.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [hotel._id] });
    const guest = await User.create({ fullname: 'Sweta Shrestha', username: 'kd-guest', email: 'sweta@kd.test', password: 'isolated-tests-only' });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'Deluxe', roomNumber: '2', type: 'double', price: 1300 });
    const deskNote = (filter) => Notification.findOne({ user: desk._id, ...filter }).sort({ createdAt: -1 }).lean();
    const view = (n) => (n?.payload instanceof Map ? n.payload.get('view') : n?.payload?.view);

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, get: () => undefined, ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    // A guest cancels their own booking.
    const future = new Date(Date.now() + 10 * 86400000);
    const booking = await Booking.create({ user: guest._id, hotel: hotel._id, company, room: room._id, status: 'Confirmed', paymentStatus: 'unpaid', paymentMethod: 'bank-transfer',
      checkIn: future, checkOut: new Date(future.getTime() + 2 * 86400000), guests: { adults: 1 }, totalAmount: 2938,
      guestInfo: { name: 'Sweta Shrestha', email: 'sweta@kd.test', phone: '9800000001' } });
    const cancelled = await call(bookings.cancelBooking, { user: guest, params: { id: String(booking._id) }, body: { reason: 'Plans changed' } });
    assert.equal(cancelled.status, 200, cancelled.body?.message);
    const cancelNote = await deskNote({ type: 'booking_cancelled' });
    assert.equal(cancelNote.title, 'Booking cancelled: Sweta Shrestha');
    assert.match(cancelNote.message, /Room 2 · .*No refund due\. Reason: Plans changed/);
    assert.equal(view(cancelNote), 'bookings');
    assert.ok(await Notification.exists({ user: owner._id, type: 'booking_cancelled' }), 'the owner hears too');

    // A guest pays a bill online: the desk sees it in the bell.
    const invoiceId = new mongoose.Types.ObjectId();
    await Invoice.collection.insertOne({ _id: invoiceId, hotel: hotel._id, company, invoiceId: 'INV-KD1', guestName: 'Sweta Shrestha' });
    const paid = await Attempt.create({ user: guest._id, hotel: hotel._id, company, targetType: 'invoice', targetId: invoiceId, gateway: 'khalti', environment: 'sandbox',
      amountPaisa: 150000, idempotencyKey: 'kd-1', requestHash: 'x', merchantReference: 'kd-ref-1', expiresAt: new Date(Date.now() + 3600000), status: 'succeeded', notificationPending: true });
    assert.equal(await deliverWalletNotification(paid._id), true);
    const payNote = await deskNote({ type: 'payment_received' });
    assert.equal(payNote.title, 'Payment received: Rs 1,500');
    assert.match(payNote.message, /Paid by Khalti for invoice INV-KD1 \(Sweta Shrestha\)/);
    assert.equal(view(payNote), 'billing');

    // A payment that no longer matches what is owed asks the desk to check it.
    const odd = await Attempt.create({ user: guest._id, hotel: hotel._id, company, targetType: 'invoice', targetId: invoiceId, gateway: 'esewa', environment: 'sandbox',
      amountPaisa: 50000, idempotencyKey: 'kd-2', requestHash: 'x', merchantReference: 'kd-ref-2', expiresAt: new Date(Date.now() + 3600000), status: 'review', notificationPending: true });
    await deliverWalletNotification(odd._id);
    const reviewNote = await deskNote({ type: 'payment_failed' });
    assert.equal(reviewNote.title, 'Payment needs checking: Rs 500');
    assert.equal(reviewNote.priority, 'high');

    // The helper reaches every desk person of THIS hotel only.
    const other = await User.create({ fullname: 'Other', username: 'kd-other', email: 'other@kd.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [new mongoose.Types.ObjectId()] });
    const sent = await notifyDesk(hotel._id, { type: 'waiter_call', title: 'Table 4 asked for the bill', message: 'Bill requested', payload: { view: 'restaurantBills', tableNumber: '4' } });
    assert.equal(sent.sent, 2);
    assert.equal(await Notification.countDocuments({ user: other._id }), 0);
    assert.equal(view(await deskNote({ type: 'waiter_call' })), 'restaurantBills');
  });
});

// Every staff dashboard can show the hotel's own logo.
test('staff get their hotel name and logo for the sidebar', { timeout: 300000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { getStaffHotelBrand } = await import('../controllers/staffController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'hb-owner', email: 'owner@hb.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const make = (name, extra = {}) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Gaidakot', address: 'x' }, contact: { phone: '9800000000', email: 'h@hb.test' }, images: ['https://hb.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true, ...extra });
    const mine = await make('MY Test Hotel', { logo: 'https://res.cloudinary.com/x/logo.png' });
    const foreign = await Hotel.create({ name: 'Elsewhere', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company: new mongoose.Types.ObjectId(),
      location: { city: 'K', address: 'x' }, contact: { phone: '1', email: 'e@hb.test' }, images: ['https://hb.invalid/e.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true, logo: 'https://res.cloudinary.com/x/other.png' });
    const cook = await User.create({ fullname: 'Cook', username: 'hb-cook', email: 'cook@hb.test', password: 'isolated-tests-only', companyRole: 'chief', company, assignedProperties: [mine._id] });
    const run = (user, query = {}) => new Promise((resolve) => {
      const res = { set() { return this; }, json(body) { resolve(body); } };
      getStaffHotelBrand({ user, query }, res, (err) => resolve({ error: err }));
    });
    const own = await run(cook);
    assert.equal(own.data.name, 'MY Test Hotel');
    assert.equal(own.data.logo, 'https://res.cloudinary.com/x/logo.png');
    assert.equal(own.data.city, 'Gaidakot');
    // Another company's hotel is never revealed.
    const other = await run(cook, { hotel: String(foreign._id) });
    assert.equal(other.data, null);
  });
});
