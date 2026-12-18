import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('reception occupancy counts distinct occupied nights in hotel time, separately from live rooms', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { getReportsOverview } = await import('../controllers/receptionController.js');
    const { dayRange } = await import('../controllers/receptionScope.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));

    const hotel = new mongoose.Types.ObjectId();
    const sibling = new mongoose.Types.ObjectId();
    const user = { assignedProperties: [hotel], companyRole: 'receptionist' };
    const report = async period => {
      let body;
      await getReportsOverview({ user, query: { period } }, {
        status() { return this; },
        json(data) { body = data; },
      });
      assert.equal(body.success, true, body.message);
      return body.data;
    };
    assert.equal((await report('yesterday')).occupancy.previous, null, 'no inventory to compare');
    const rooms = ['occupied', 'available', 'cleaning', 'maintenance', 'occupied'].map((status, i) => ({
      _id: new mongoose.Types.ObjectId(), hotel: i === 4 ? sibling : hotel, roomNumber: String(i), type: 'double', status,
    }));
    await Room.collection.insertMany(rooms);
    const zone = 'Asia/Kathmandu';
    const at = (days, hours = 0) => new Date(+dayRange(zone, days).start + hours * 3600000);
    const stay = (i, data) => ({
      hotel: rooms[i].hotel, room: rooms[i]._id, status: 'Checked-Out', checkIn: at(-1), checkOut: at(0), ...data,
    });
    await Booking.collection.insertMany([
      // Both events occurred on the same UTC date, on different hotel dates.
      stay(0, { checkedInAt: at(-1, 12), checkedOutAt: at(0), checkIn: at(-5), checkOut: at(-4) }),
      stay(0, {}), // duplicate historical row cannot add a night or dilute evidence
      stay(1, {}), // legacy dates are an estimate
      stay(2, { checkedInAt: at(-2), checkedOutAt: at(-1, 12), checkOut: at(2) }),
      stay(3, { checkedInAt: at(-1, 10), checkedOutAt: at(-1, 20) }),
      stay(3, { status: 'Confirmed' }), stay(3, { status: 'No-Show' }), stay(3, { status: 'Cancelled' }),
      stay(4, {}), stay(4, { hotel }), // another hotel, then an invalid room reference
    ]);
    const yesterday = (await report('yesterday')).occupancy;
    assert.equal(yesterday.live, false);
    assert.equal(yesterday.current, 50);
    assert.equal(yesterday.previous, 25);
    assert.equal(yesterday.estimated, 1);
    assert.equal(yesterday.previousEstimated, 0);
    assert.equal(yesterday.occupied, 2);
    assert.equal(yesterday.capacity, 4);
    assert.equal(yesterday.rooms.occupied, 1);
    assert.equal(yesterday.rooms.cleaning, 1);
    const today = (await report('today')).occupancy;
    assert.equal(today.live, true);
    assert.equal(today.current, 25);
    assert.equal(today.previous, yesterday.current);
    assert.equal(today.previousEstimated, yesterday.estimated);

    // A long-running stay counts even when its scheduled departure is overdue.
    await Booking.deleteMany({ hotel });
    await Booking.collection.insertOne(stay(0, { status: 'Checked-In', checkedInAt: at(-90), checkOut: at(-60) }));
    for (const period of ['week', 'month']) {
      const { occupancy, period: dates } = await report(period);
      const nights = Math.round((dates.end - dates.start + 1) / 86400000);
      assert.equal(occupancy.occupied, nights);
      assert.equal(occupancy.capacity, 4 * nights);
      assert.equal(occupancy.current, 25);
      assert.equal(occupancy.previous, 25);
      assert.equal(occupancy.trend, null);
    }
  });
});
