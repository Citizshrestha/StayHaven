import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Guest chat is for checked-in guests. After checkout the guest can't start a
// chat, but when the hotel messages them they can read and answer on the front
// desk thread (and only that one) for 30 days.
test('guest chat: locked until check-in, follow-up after checkout', { timeout: 600000 }, async () => {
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

    // Upcoming booking only: locked.
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'R1', roomNumber: '201', type: 'double', price: 100 });
    const day = 86400000;
    const stay = await Booking.create({ user: guestDoc._id, hotel: hotel._id, company, room: room._id, status: 'Confirmed',
      checkIn: new Date(Date.now() + day), checkOut: new Date(Date.now() + 3 * day), guests: { adults: 1, children: 0 }, totalAmount: 200 });
    assert.equal((await ctx()).available, false, 'not checked in yet');
    assert.equal((await guestSend('reception', 'hello?')).status, 409);

    // Checked in: both channels.
    await Booking.updateOne({ _id: stay._id }, { status: 'Checked-In', checkIn: new Date(Date.now() - day) });
    const inHouse = await ctx();
    assert.equal(inHouse.available, true);
    assert.equal(inHouse.followUp, false);
    assert.deepEqual(inHouse.channels.map((c) => c.value), ['reception', 'room-service']);
    assert.equal((await guestSend('room-service', 'tea please')).status, 201);

    // Checked out, no message from the hotel: locked again.
    await Booking.updateOne({ _id: stay._id }, { status: 'Checked-Out' });
    assert.equal((await ctx()).available, false);
    assert.equal((await guestSend('reception', 'I forgot my charger')).status, 409, "a past guest can't start a chat");

    // The front desk messages the past guest from the Guests list.
    const sent = await call(staffMsg.sendMessage, { user: reception, body: { hotelId, channel: 'reception', guestUser: String(guestDoc._id), recipientId: String(guestDoc._id), content: 'You left a charger in room 201' } });
    assert.equal(sent.status, 201, sent.body.message);

    const follow = await ctx();
    assert.equal(follow.available, true);
    assert.equal(follow.followUp, true);
    assert.equal(follow.hotelName, 'Follow Hotel');
    assert.deepEqual(follow.channels.map((c) => c.value), ['reception'], 'front desk only');
    assert.deepEqual(await guestRead('reception'), ['You left a charger in room 201']);
    assert.deepEqual(await guestRead('room-service'), [], 'the old room service thread stays closed');
    assert.equal((await guestSend('room-service', 'more tea')).status, 409);
    const reply = await guestSend('reception', 'Thanks, I will pick it up tomorrow');
    assert.equal(reply.status, 201, reply.body.message);

    // After 30 days without a new hotel message the thread closes.
    await Message.collection.updateMany({ hotel: hotel._id }, { $set: { createdAt: new Date(Date.now() - 31 * day) } });
    assert.equal((await ctx()).available, false);
  });
});
