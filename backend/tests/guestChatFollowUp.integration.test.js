import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Guests can reach the front desk of a hotel they booked: before arrival,
// during the stay and for 30 days after checkout or after the hotel's last
// message. Room service chat is only for the stay itself.
test('guest chat: front desk before, during and after a stay', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Message } = await import('../models/message.schema.js');
    const staffMsg = await import('../controllers/messagingController.js');
    const guestMsg = await import('../controllers/guestMessagingController.js');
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
    const ownerDoc = await User.create({ fullname: 'Owner', username: 'owner-f', email: 'owner@fu.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Follow Hotel', description: 'A hotel for chat tests.', category: 'Hotel', starRating: 3, owner: ownerDoc._id, company,
      location: { city: 'Pokhara', address: 'Lakeside' }, contact: { phone: '9800000000', email: 'h@fu.test' }, images: ['https://fu.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotelId = String(hotel._id);
    const recDoc = await User.create({ fullname: 'Desk', username: 'desk-f', email: 'desk@fu.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [hotel._id] });
    const reception = { _id: recDoc._id, fullname: 'Desk', role: { name: 'receptionist' }, companyRole: 'receptionist', company, assignedProperties: [hotel._id] };
    const guestDoc = await User.create({ fullname: 'Cyclone Guest', username: 'cyc', email: 'cyc@fu.test', password: 'isolated-tests-only' });
    const guest = { _id: guestDoc._id, fullname: 'Cyclone Guest', role: { name: 'guest' } };

    const ctx = async () => (await call(guestMsg.getGuestChatContext, { user: guest })).body.data;
    const guestSend = (channel, content) => call(guestMsg.sendGuestMessage, { user: guest, body: { channel, content } });
    const guestRead = async (channel) => (await call(guestMsg.getGuestMessages, { user: guest, query: { channel } })).body.data.map((m) => m.content);

    // Never booked: nothing to chat with.
    assert.equal((await ctx()).available, false);

    // Upcoming booking: front desk only, to ask before arriving.
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'R1', roomNumber: '201', type: 'double', price: 100 });
    const day = 86400000;
    const stay = await Booking.create({ user: guestDoc._id, hotel: hotel._id, company, room: room._id, status: 'Confirmed',
      checkIn: new Date(Date.now() + day), checkOut: new Date(Date.now() + 3 * day), guests: { adults: 1, children: 0 }, totalAmount: 200 });
    const before = await ctx();
    assert.equal(before.available, true);
    assert.equal(before.mode, 'upcoming');
    assert.equal(before.hotelName, 'Follow Hotel');
    assert.deepEqual(before.channels.map((c) => c.value), ['reception']);
    assert.equal((await guestSend('reception', 'Can I arrive late?')).status, 201);
    assert.equal((await guestSend('room-service', 'tea please')).status, 409, 'room service waits for check-in');

    // Checked in: both channels.
    await Booking.updateOne({ _id: stay._id }, { status: 'Checked-In', checkIn: new Date(Date.now() - day) });
    const inHouse = await ctx();
    assert.equal(inHouse.available, true);
    assert.equal(inHouse.mode, 'stay');
    assert.deepEqual(inHouse.channels.map((c) => c.value), ['reception', 'room-service']);
    assert.equal((await guestSend('room-service', 'tea please')).status, 201);

    // Just checked out: front desk still open for questions about the stay.
    await Booking.updateOne({ _id: stay._id }, { status: 'Checked-Out', checkOut: new Date() });
    const after = await ctx();
    assert.equal(after.mode, 'past');
    assert.deepEqual(after.channels.map((c) => c.value), ['reception']);
    assert.equal((await guestSend('reception', 'I forgot my charger')).status, 201);

    // The front desk messages the past guest from the Guests list.
    const sent = await call(staffMsg.sendMessage, { user: reception, body: { hotelId, channel: 'reception', guestUser: String(guestDoc._id), recipientId: String(guestDoc._id), content: 'You left a charger in room 201' } });
    assert.equal(sent.status, 201, sent.body.message);

    const follow = await ctx();
    assert.equal(follow.available, true);
    assert.equal(follow.mode, 'followUp');
    assert.equal(follow.hotelName, 'Follow Hotel');
    assert.deepEqual(follow.channels.map((c) => c.value), ['reception'], 'front desk only');
    assert.ok((await guestRead('reception')).includes('You left a charger in room 201'));
    assert.deepEqual(await guestRead('room-service'), [], 'the old room service thread stays closed');
    assert.equal((await guestSend('room-service', 'more tea')).status, 409);
    const reply = await guestSend('reception', 'Thanks, I will pick it up tomorrow');
    assert.equal(reply.status, 201, reply.body.message);

    // 30 days after both the stay and the hotel's last message, it closes.
    await Message.collection.updateMany({ hotel: hotel._id }, { $set: { createdAt: new Date(Date.now() - 31 * day) } });
    await Booking.updateOne({ _id: stay._id }, { checkOut: new Date(Date.now() - 31 * day) });
    assert.equal((await ctx()).available, false);
  });
});
