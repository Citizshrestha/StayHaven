import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Reception Reports count booked arrivals and departures for the chosen
// period, and the Staff screen shows real work counts instead of placeholders.
test('reception reports honour the period and staff shows real counts', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { HousekeepingTask } = await import('../models/housekeepingTask.schema.js');
    const { getReportsOverview, getStaffList } = await import('../controllers/receptionController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, ...req }, res)).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-rp', email: 'owner@rp.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Report Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@rp.test' }, images: ['https://rp.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'R1', roomNumber: '101', type: 'double', price: 1000 });
    const desk = (await User.create({ fullname: 'Desk Person', username: 'desk-rp', email: 'd@rp.test', password: 'isolated-tests-only',
      companyRole: 'receptionist', company, assignedProperties: [hotel._id] })).toObject();
    const cleaner = await User.create({ fullname: 'Clean Er', username: 'hk-rp', email: 'hk@rp.test', password: 'isolated-tests-only',
      companyRole: 'housekeeping', company, assignedProperties: [hotel._id] });

    const day = 86400000;
    const now = Date.now();
    const book = (status, checkInOffsetDays, nights = 1) => Booking.create({ hotel: hotel._id, company, room: room._id,
      guestInfo: { name: 'Walk In' }, checkIn: new Date(now + checkInOffsetDays * day), checkOut: new Date(now + (checkInOffsetDays + nights) * day),
      guests: { adults: 1, children: 0 }, totalAmount: 1130, status });

    // Today's arrivals: one arrived, one still expected, one no-show, one cancelled (ignored).
    await book('Checked-In', 0);
    await book('Confirmed', 0);
    await book('No-Show', 0);
    await book('Cancelled', 0);
    // Ten days ago: outside "today", inside nothing but older months maybe.
    await book('Checked-Out', -10, 2);

    const today = await call(getReportsOverview, { user: desk, query: { period: 'today' } });
    assert.equal(today.status, 200);
    assert.equal(today.body.data.period.key, 'today');
    assert.deepEqual(
      { expected: today.body.data.checkIns.today, arrived: today.body.data.checkIns.completed, pending: today.body.data.checkIns.pending, noShow: today.body.data.checkIns.noShow },
      { expected: 3, arrived: 1, pending: 1, noShow: 1 },
    );

    const unknown = await call(getReportsOverview, { user: desk, query: { period: 'forever' } });
    assert.equal(unknown.body.data.period.key, 'today', 'unknown periods fall back to today');

    const yesterday = await call(getReportsOverview, { user: desk, query: { period: 'yesterday' } });
    assert.equal(yesterday.body.data.checkIns.today, 0);

    // Staff: one room cleaned this month, a stable id, and no placeholders.
    await HousekeepingTask.create({ hotel: hotel._id, company, room: room._id, roomNumber: '101', assignedTo: cleaner._id, status: 'clean', completedAt: new Date() });
    const staff = await call(getStaffList, { user: desk });
    assert.equal(staff.status, 200);
    const hk = staff.body.data.find((s) => String(s._id) === String(cleaner._id));
    assert.equal(hk.tasksCompleted, 1);
    assert.equal(hk.shiftsThisMonth, undefined, 'shift handovers are not recorded');
    assert.equal(hk.status, 'off-duty', 'not signed in');
    assert.equal(hk.id, `STF-${String(cleaner._id).slice(-6).toUpperCase()}`);
    assert.equal(hk.rating, undefined);
  });
});
