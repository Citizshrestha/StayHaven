import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Private chats stay private: Broadcast is only Broadcast, and nobody can read,
// post to or mark-as-read what is not theirs.
test('staff messaging: direct messages never leak into channels', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Message } = await import('../models/message.schema.js');
    const msg = await import('../controllers/messagingController.js');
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
    const ownerDoc = await User.create({ fullname: 'Owner', username: 'owner-m', email: 'owner@msg.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Msg Hotel', description: 'A hotel for message tests.', category: 'Hotel', starRating: 3, owner: ownerDoc._id, company,
      location: { city: 'Kathmandu', address: 'Thamel' }, contact: { phone: '9800000000', email: 'h@msg.test' }, images: ['https://msg.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotelId = String(hotel._id);
    const person = async (role, n) => {
      const doc = await User.create({ fullname: `${role} ${n}`, username: `${role}-${n}`, email: `${role}${n}@msg.test`, password: 'isolated-tests-only', companyRole: role, company, assignedProperties: [hotel._id] });
      return { _id: doc._id, fullname: doc.fullname, role: { name: role }, companyRole: role, company, assignedProperties: [hotel._id] };
    };
    const owner = { _id: ownerDoc._id, fullname: 'Owner', role: { name: 'owner' }, companyRole: 'owner', company, assignedProperties: [hotel._id] };
    const waiter = await person('waiter', 1);
    const chef = await person('chief', 1);
    const housekeeper = await person('housekeeping', 1);
    const reception = await person('receptionist', 1);

    const send = (user, body) => call(msg.sendMessage, { user, body: { hotelId, ...body } });
    const read = (user, query) => call(msg.getMessages, { user, query: { hotelId, ...query } });
    const texts = (r) => r.body.data.map((m) => m.content);

    // A private chat and a broadcast
    const dm = await send(waiter, { channel: 'direct', recipientId: String(chef._id), content: 'heya, private' });
    assert.equal(dm.status, 201, dm.body.message);
    const dm2 = await send(chef, { channel: 'direct', recipientId: String(waiter._id), content: 'yo man?' });
    assert.equal(dm2.status, 201);
    assert.equal((await send(owner, { channel: 'all', content: 'Staff meeting at 5' })).status, 201);

    // Broadcast shows only broadcasts — for the owner and everyone else
    for (const who of [owner, waiter, chef, housekeeper]) {
      const b = await read(who, { channel: 'all' });
      assert.equal(b.status, 200);
      assert.deepEqual(texts(b), ['Staff meeting at 5'], `${who.fullname} sees only the broadcast`);
    }
    // The two people see their private chat, and only it
    assert.deepEqual(texts(await read(waiter, { channel: 'direct', recipientId: String(chef._id) })), ['heya, private', 'yo man?']);
    assert.deepEqual(texts(await read(owner, { channel: 'direct', recipientId: String(chef._id) })), [], 'the owner is not part of that chat');

    // No "show everything" shortcuts
    assert.equal((await read(owner, {})).status, 400, 'a channel is required');
    assert.equal((await read(owner, { channel: 'nonsense' })).status, 400);
    assert.equal((await read(owner, { channel: 'direct' })).status, 400, 'direct needs the other person');
    assert.equal((await read(owner, { channel: { $ne: 'all' } })).status, 400, 'operators in the query are refused');

    // Team channels are for their teams
    assert.equal((await send(waiter, { channel: 'receptionist', content: 'hi front desk' })).status, 403);
    assert.equal((await read(housekeeper, { channel: 'waiter' })).status, 403);
    assert.equal((await send(housekeeper, { channel: 'chef', content: 'hello kitchen' })).status, 403);
    assert.equal((await send(chef, { channel: 'waiter', content: 'order up' })).status, 201);
    assert.equal((await send(reception, { channel: 'receptionist', content: 'desk note' })).status, 201);
    assert.equal((await read(owner, { channel: 'receptionist' })).status, 200, 'the owner can read team channels');

    // A private message needs a real, different recipient
    assert.equal((await send(waiter, { channel: 'direct', content: 'to nobody' })).status, 400);
    assert.equal((await send(waiter, { channel: 'direct', recipientId: String(waiter._id), content: 'to me' })).status, 400);
    assert.equal((await send(waiter, { channel: 'direct', recipientId: String(new mongoose.Types.ObjectId()), content: 'to a ghost' })).status, 404);
    assert.equal((await send(waiter, { channel: 'bogus', content: 'x' })).status, 400);

    // Mark-as-read only touches what is yours
    const privateId = String(dm.body.data._id);
    const bystander = await call(msg.markMessagesRead, { user: housekeeper, body: { hotelId, messageIds: [privateId] } });
    assert.equal(bystander.body.modifiedCount, 0, 'someone else cannot mark a private message read');
    const sweep = await call(msg.markMessagesRead, { user: owner, body: { hotelId } });
    assert.equal(sweep.status, 200);
    assert.equal((await Message.findById(privateId).lean()).isRead, false, 'an unscoped sweep leaves other people’s chats alone');
    const mine = await call(msg.markMessagesRead, { user: chef, body: { hotelId, messageIds: [privateId] } });
    assert.equal(mine.body.modifiedCount, 1, 'the recipient can');
    assert.equal((await call(msg.markMessagesRead, { user: housekeeper, body: { hotelId, channel: 'waiter' } })).status, 403);

    // Calls follow the same rules
    assert.equal((await call(msg.initiateCall, { user: waiter, body: { hotelId } })).status, 400, 'a call needs someone to ring');
    assert.equal((await call(msg.initiateCall, { user: housekeeper, body: { hotelId, channel: 'receptionist' } })).status, 403);
  });
});
