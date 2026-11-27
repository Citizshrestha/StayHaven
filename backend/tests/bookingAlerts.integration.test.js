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
