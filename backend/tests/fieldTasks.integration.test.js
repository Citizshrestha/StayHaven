import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Housekeeping and maintenance phone screens: the room board stays in line
// with the rooms, cleaners claim / finish rooms without stepping on each
// other, repairs block and release rooms, and repeating jobs keep repeating.
test('housekeeping and maintenance task screens', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { HousekeepingTask } = await import('../models/housekeepingTask.schema.js');
    const { MaintenanceSchedule } = await import('../models/maintenanceSchedule.schema.js');
    const { GuestRequest } = await import('../models/guestRequest.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    const field = await import('../controllers/fieldTasksController.js');
    const maint = await import('../controllers/maintenanceController.js');
    const reception = await import('../controllers/receptionController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, user, req = {}) => new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, ...req, user }, res)).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-ft', email: 'owner@ft.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Task Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Pokhara', address: 'x' }, contact: { phone: '9800000000', email: 'h@ft.test' }, images: ['https://ft.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const staff = async (name, role) => (await User.create({ fullname: name, username: name.toLowerCase().replace(/\s/g, '-'), email: `${name.replace(/\s/g, '').toLowerCase()}@ft.test`,
      password: 'isolated-tests-only', companyRole: role, company, assignedProperties: [hotel._id] })).toObject();
    const maya = await staff('Maya Gurung', 'housekeeping');
    const gita = await staff('Gita Magar', 'housekeeping');
    const hari = await staff('Hari KC', 'maintenance');
    const mohan = await staff('Mohan Shrestha', 'maintenance');
    const desk = await staff('Desk Person', 'receptionist');
    const manager = await staff('Mina Manager', 'manager');

    const room = (roomNumber, status) => Room.create({ hotel: hotel._id, company, roomName: `R${roomNumber}`, roomNumber, type: 'double', price: 3000, floor: 1, status });
    const r101 = await room('101', 'cleaning');   // guest just left
    const r102 = await room('102', 'occupied');   // guest staying
    const r103 = await room('103', 'available');
    const r104 = await room('104', 'maintenance');
    const day = 86400000;
    const stay = (r, status, inDays, outDays) => Booking.create({ hotel: hotel._id, company, room: r._id, guestInfo: { name: 'Guest' },
      checkIn: new Date(Date.now() + inDays * day), checkOut: new Date(Date.now() + outDays * day), guests: { adults: 1, children: 0 }, totalAmount: 3390, status });
    await stay(r101, 'Checked-Out', -2, 0);
    await stay(r102, 'Checked-In', -1, 2);
    // 101 was cleaned yesterday (an old, closed card) before this guest left.
    await HousekeepingTask.create({ hotel: hotel._id, company, room: r101._id, roomNumber: '101', status: 'clean', completedAt: new Date(Date.now() - day), createdAt: new Date(Date.now() - 2 * day) });

    // ── The board follows the rooms ──
    let work = await call(field.getHousekeepingWork, maya);
    assert.equal(work.status, 200, JSON.stringify(work.body));
    const card101 = work.body.data.available.find((c) => c.roomNumber === '101');
    assert.ok(card101, 'a checked-out room waits for cleaning');
    assert.equal(card101.reason, 'checkout');
    assert.equal(card101.priority, 'high');
    assert.ok(!work.body.data.available.some((c) => c.roomNumber === '103'), 'a clean room is not on the list');
    assert.deepEqual(work.body.data.outOfService.map((r) => r.roomNumber), ['104']);
    assert.equal(await HousekeepingTask.countDocuments({ room: r101._id }), 2, 'the earlier cleaning stays on record');
    assert.equal(await HousekeepingTask.countDocuments({ hotel: hotel._id }), 5, 'every room has a card');
    // Reading again changes nothing.
    await call(field.getHousekeepingWork, maya);
    assert.equal(await HousekeepingTask.countDocuments({ hotel: hotel._id }), 5);

    // ── Claiming and finishing a room ──
    let res = await call(field.startCleaning, maya, { params: { id: card101._id } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    res = await call(field.startCleaning, gita, { params: { id: card101._id } });
    assert.equal(res.status, 409, 'someone else is cleaning it');
    assert.match(res.body.message, /Maya Gurung/);
    res = await call(field.finishCleaning, gita, { params: { id: card101._id } });
    assert.equal(res.status, 409);
    work = await call(field.getHousekeepingWork, maya);
    assert.equal(work.body.data.mine[0].roomNumber, '101');
    assert.equal(work.body.data.mine[0].status, 'in-progress');
    work = await call(field.getHousekeepingWork, gita);
    assert.equal(work.body.data.others.length, 1, "Gita sees Maya's room only as someone else's");

    res = await call(field.finishCleaning, maya, { params: { id: card101._id }, body: { note: 'Lamp bulb missing' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.roomReady, true);
    assert.equal((await Room.findById(r101._id)).status, 'available');
    const cleaned = await HousekeepingTask.findById(card101._id);
    assert.equal(cleaned.status, 'clean');
    assert.equal(String(cleaned.completedBy), String(maya._id));
    assert.equal(cleaned.notes, 'Lamp bulb missing');
    res = await call(field.finishCleaning, maya, { params: { id: card101._id } });
    assert.equal(res.status, 409, 'cannot finish twice');
    work = await call(field.getHousekeepingWork, maya);
    assert.equal(work.body.data.stats.cleanedToday, 1);
    assert.equal(work.body.data.done[0].roomNumber, '101');

    // Staff screen counts the cleaning for Maya.
    const staffList = await call(reception.getStaffList, desk);
    assert.equal(staffList.body.data.find((s) => String(s._id) === String(maya._id)).tasksCompleted, 1);

    // ── Stay-over clean: the front desk reopens 102; the guest stays, the room stays occupied ──
    const board = await call(reception.getHousekeepingTasks, desk);
    const old102 = board.body.data.find((t) => t.roomNumber === '102');
    res = await call(reception.updateHousekeepingTask, desk, { params: { id: String(old102._id) }, body: { status: 'needs-cleaning', assignedTo: String(gita._id) } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.notEqual(String(res.body.data._id), String(old102._id), 'reopening a clean room starts a new card');
    assert.equal(res.body.data.reason, 'stay-over');
    assert.equal(await Notification.countDocuments({ user: gita._id, type: 'task_assigned' }), 1, 'Gita is told');
    res = await call(reception.updateHousekeepingTask, desk, { params: { id: String(old102._id) }, body: { status: 'clean' } });
    assert.equal(res.status, 409, 'an old card cannot be changed');
    work = await call(field.getHousekeepingWork, gita);
    const stayOver = work.body.data.mine.find((c) => c.roomNumber === '102');
    assert.ok(stayOver.isOccupied);
    res = await call(field.releaseCleaning, gita, { params: { id: stayOver._id } });
    assert.equal(res.status, 200);
    assert.equal((await HousekeepingTask.findById(stayOver._id)).assignedTo, null);
    res = await call(field.finishCleaning, maya, { params: { id: stayOver._id } });
    assert.equal(res.status, 200);
    assert.equal(res.body.roomReady, false);
    assert.equal((await Room.findById(r102._id)).status, 'occupied', 'the guest is still in the room');

    // A note on a finished room is refused.
    res = await call(field.noteCleaning, maya, { params: { id: stayOver._id }, body: { note: 'x' } });
    assert.equal(res.status, 409);

    // ── Guest requests go to the right team ──
    const request = (kind, category, description) => GuestRequest.create({ hotel: hotel._id, company, room: r102._id, roomNumber: '102', description, category, kind, status: 'open', urgency: 'medium' });
    const towels = await request('amenities', 'Amenities', 'Two towels please');
    const tap = await request('maintenance', 'Maintenance', 'Tap is dripping');
    const oldPortal = await GuestRequest.create({ hotel: hotel._id, company, room: r102._id, roomNumber: '102', description: 'Extra pillows', category: 'Amenities', status: 'open' });
    work = await call(field.getHousekeepingWork, maya);
    assert.deepEqual(work.body.data.requests.map((r) => r.description).sort(), ['Extra pillows', 'Two towels please']);
    res = await call(field.acceptFieldRequest, hari, { params: { id: String(towels._id) } });
    assert.equal(res.status, 403, 'maintenance cannot take a towels request');
    res = await call(field.acceptFieldRequest, maya, { params: { id: String(towels._id) } });
    assert.equal(res.status, 200);
    res = await call(field.acceptFieldRequest, gita, { params: { id: String(towels._id) } });
    assert.equal(res.status, 409);
    res = await call(field.completeFieldRequest, gita, { params: { id: String(towels._id) } });
    assert.equal(res.status, 409, "Gita can't close Maya's request");
    res = await call(field.completeFieldRequest, maya, { params: { id: String(towels._id) } });
    assert.equal(res.status, 200);
    const done = await GuestRequest.findById(towels._id);
    assert.equal(done.status, 'resolved');
    assert.equal(String(done.resolvedBy), String(maya._id));
    res = await call(field.completeFieldRequest, gita, { params: { id: String(oldPortal._id) } });
    assert.equal(res.status, 200, 'an open request can be closed straight away');
    work = await call(field.getMaintenanceWork, hari);
    assert.deepEqual(work.body.data.requests.map((r) => String(r._id)), [String(tap._id)]);

    // A guest asking for towels in the portal reaches housekeeping's phones.
    const { submitRequest } = await import('../controllers/guestDashboardController.js');
    const guestUser = await User.create({ fullname: 'Sita Guest', username: 'sita-ft', email: 'sita@ft.test', password: 'isolated-tests-only' });
    await Booking.create({ hotel: hotel._id, company, room: r102._id, user: guestUser._id, guestInfo: { name: 'Sita Guest' },
      checkIn: new Date(Date.now() - day), checkOut: new Date(Date.now() + day), guests: { adults: 1, children: 0 }, totalAmount: 3390, status: 'Checked-In' });
    const portal = await new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); return this; } };
      submitRequest({ user: guestUser, body: { hotelId: String(hotel._id), description: 'Need a hair dryer please', category: 'Amenities' }, params: {}, query: {} }, res, reject);
    });
    assert.equal(portal.status, 201, JSON.stringify(portal.body));
    assert.equal((await GuestRequest.findById(portal.body.data._id)).kind, 'amenities');
    assert.equal(await Notification.countDocuments({ type: 'guest_request', user: { $in: [maya._id, gita._id] } }), 2, 'both cleaners are alerted');
    assert.equal(await Notification.countDocuments({ type: 'guest_request', user: { $in: [hari._id, mohan._id] } }), 0, 'maintenance is not');
    work = await call(field.getHousekeepingWork, gita);
    assert.ok(work.body.data.requests.some((r) => r.description === 'Need a hair dryer please'));

    // ── Report a problem ──
    res = await call(field.reportIssue, maya, { body: { roomId: String(r103._id), title: 'Geyser not heating', priority: 'high', blockRoom: true } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'scheduled', 'a problem reported now is not overdue');
    assert.equal(res.body.roomBlocked, true);
    assert.equal((await Room.findById(r103._id)).status, 'maintenance');
    assert.equal(await Notification.countDocuments({ type: 'task_assigned', user: { $in: [hari._id, mohan._id] } }), 2, 'maintenance is told');
    const geyser = res.body.data;
    res = await call(field.reportIssue, gita, { body: { roomId: String(r103._id), title: 'geyser not heating' } });
    assert.equal(res.status, 409, 'the same problem is one job');
    res = await call(field.reportIssue, maya, { body: { roomId: String(r102._id), title: 'Window latch broken', blockRoom: true } });
    assert.equal(res.status, 201);
    assert.equal(res.body.roomBlocked, false);
    assert.equal((await Room.findById(r102._id)).status, 'occupied', 'a room with a guest stays in use');
    res = await call(field.reportIssue, maya, { body: { title: 'Lobby light flickers' } });
    assert.equal(res.status, 400, 'needs a room or a place');
    res = await call(field.reportIssue, maya, { body: { location: 'Lobby', title: 'Lobby light flickers' } });
    assert.equal(res.status, 201);
    work = await call(field.getHousekeepingWork, maya);
    assert.ok(work.body.data.outOfService.some((r) => r.roomNumber === '103'), 'the board shows 103 out of service');

    // ── Maintenance works the job ──
    work = await call(field.getMaintenanceWork, hari);
    assert.equal(work.status, 200, JSON.stringify(work.body));
    assert.ok(work.body.data.available.some((j) => j._id === String(geyser._id) || String(j._id) === String(geyser._id)));
    res = await call(maint.startMaintenance, hari, { params: { id: String(geyser._id) } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    res = await call(maint.startMaintenance, mohan, { params: { id: String(geyser._id) } });
    assert.equal(res.status, 409);
    res = await call(maint.pauseMaintenance, hari, { params: { id: String(geyser._id) }, body: { reason: '' } });
    assert.equal(res.status, 400);
    res = await call(maint.pauseMaintenance, hari, { params: { id: String(geyser._id) }, body: { reason: 'Waiting for parts' } });
    assert.equal(res.status, 200);
    res = await call(field.releaseBlockedRoom, hari, { params: { id: String(r103._id) } });
    assert.equal(res.status, 409, 'the room comes back when its job is done');
    res = await call(maint.completeMaintenance, mohan, { params: { id: String(geyser._id) }, body: { workPerformed: 'x' } });
    assert.equal(res.status, 409, "Mohan can't finish Hari's job");
    res = await call(maint.updateMaintenanceSchedule, hari, { params: { id: String(geyser._id) }, body: { priority: 'low' } });
    assert.equal(res.status, 403, 'staff cannot re-plan a job');
    res = await call(maint.startMaintenance, hari, { params: { id: String(geyser._id) } });
    assert.equal(res.status, 200, 'resume');
    res = await call(maint.completeMaintenance, hari, { params: { id: String(geyser._id) }, body: { workPerformed: 'Replaced the element', actualCost: -5 } });
    assert.equal(res.status, 400);
    res = await call(maint.completeMaintenance, hari, { params: { id: String(geyser._id) }, body: { workPerformed: 'Replaced the element', actualCost: 1800 } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.roomSentToCleaning, true);
    assert.equal((await Room.findById(r103._id)).status, 'cleaning');
    await new Promise((r) => setTimeout(r, 200)); // card sync runs in the background
    work = await call(field.getHousekeepingWork, maya);
    const afterRepair = work.body.data.available.find((c) => c.roomNumber === '103');
    assert.ok(afterRepair, 'after the repair the room needs cleaning');
    assert.equal(afterRepair.reason, 'after-repair');
    res = await call(maint.completeMaintenance, hari, { params: { id: String(geyser._id) }, body: { workPerformed: 'again' } });
    assert.equal(res.status, 409, 'cannot finish twice');

    // A blocked room with no job can be put back by maintenance.
    work = await call(field.getMaintenanceWork, hari);
    assert.deepEqual(work.body.data.outOfService.map((r) => [r.roomNumber, r.hasJob]), [['104', false]]);
    res = await call(field.releaseBlockedRoom, hari, { params: { id: String(r104._id) } });
    assert.equal(res.status, 200);
    assert.equal((await Room.findById(r104._id)).status, 'cleaning');

    // ── Overdue means "its day has passed" ──
    const scope = { user: manager };
    const yesterday = await call(maint.createMaintenanceSchedule, manager, { body: { title: 'AC filter cleaning', scheduledDate: new Date(Date.now() - day).toISOString(), scheduleType: 'one-time' } });
    assert.equal(yesterday.status, 201, JSON.stringify(yesterday.body));
    const later = new Date(); later.setHours(23, 0, 0, 0);
    const tonight = await call(maint.createMaintenanceSchedule, manager, { body: { title: 'Check boiler', scheduledDate: later.toISOString(), scheduleType: 'one-time' } });
    const list = await call(maint.getMaintenanceSchedules, manager, { query: { status: 'active' } });
    assert.equal(list.status, 200);
    const statusOf = (id) => list.body.data.find((j) => String(j._id) === String(id))?.status;
    assert.equal(statusOf(yesterday.body.data._id), 'overdue');
    assert.equal(statusOf(tonight.body.data._id), 'scheduled');
    assert.ok(scope);

    // A manager can give a job to Mohan; he is told.
    res = await call(maint.updateMaintenanceSchedule, manager, { params: { id: String(tonight.body.data._id) }, body: { assignedTo: String(mohan._id) } });
    assert.equal(res.status, 200);
    assert.equal(await Notification.countDocuments({ user: mohan._id, type: 'task_assigned', 'payload.scheduleId': String(tonight.body.data._id) }), 1);
    res = await call(maint.updateMaintenanceSchedule, manager, { params: { id: String(tonight.body.data._id) }, body: { assignedTo: String(new mongoose.Types.ObjectId()) } });
    assert.equal(res.status, 400, 'only staff of this hotel');

    // ── Repeating jobs keep repeating ──
    const monthly = await call(maint.createMaintenanceSchedule, manager, { body: { title: 'Generator service', scheduledDate: new Date().toISOString(), scheduleType: 'monthly', repeat: 'monthly' } });
    assert.equal(monthly.status, 201);
    let current = monthly.body.data._id;
    for (let i = 0; i < 2; i++) {
      res = await call(maint.completeMaintenance, hari, { params: { id: String(current) }, body: { workPerformed: 'Serviced' } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(res.body.next, `occurrence ${i + 2} is planned`);
      current = res.body.next._id;
    }
    assert.equal(await MaintenanceSchedule.countDocuments({ title: 'Generator service' }), 3);
    assert.equal(await MaintenanceSchedule.countDocuments({ title: 'Generator service', status: 'scheduled' }), 1);

    // Cancelling an in-progress job gives the room back.
    const r105 = await room('105', 'available');
    const fan = await call(field.reportIssue, desk, { body: { roomId: String(r105._id), title: 'Ceiling fan noisy' } });
    await call(maint.startMaintenance, hari, { params: { id: String(fan.body.data._id) } });
    assert.equal((await Room.findById(r105._id)).status, 'maintenance', 'an empty room is blocked while it is repaired');
    res = await call(maint.cancelMaintenance, manager, { params: { id: String(fan.body.data._id) }, body: { reason: 'Contractor will do it' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.roomSentToCleaning, true);
    res = await call(maint.cancelMaintenance, manager, { params: { id: String(fan.body.data._id) } });
    assert.equal(res.status, 409);

    // Another hotel's job is invisible.
    const otherHotel = new mongoose.Types.ObjectId();
    const foreign = await MaintenanceSchedule.create({ hotel: otherHotel, company, title: 'Elsewhere', scheduleType: 'one-time', scheduledDate: new Date() });
    res = await call(maint.startMaintenance, hari, { params: { id: String(foreign._id) } });
    assert.equal(res.status, 404);
    res = await call(maint.getMaintenanceScheduleById, hari, { params: { id: 'not-an-id' } });
    assert.equal(res.status, 404);
  });
});

test('field routes: cleaners use their own screen, not the front desk board', async () => {
  const { default: router } = await import('../routes/receptionRoutes.js');
  // The role check is the layer right before the handler (idempotency aside).
  const allowed = (method, path, role) => {
    const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
    assert.ok(layer, `${method} ${path}`);
    const stack = layer.route.stack.filter((s) => s.name !== 'idempotencyGuard');
    const auth = stack[stack.length - 2];
    return new Promise((resolve) => auth.handle({ user: { _id: 'u', role: { name: role } }, headers: {}, body: {}, params: {}, query: {} }, {}, (err) => resolve(!err)));
  };
  assert.equal(await allowed('patch', '/housekeeping/:id', 'housekeeping'), false);
  assert.equal(await allowed('patch', '/rooms/:id/status', 'housekeeping'), false);
  assert.equal(await allowed('get', '/field/housekeeping', 'housekeeping'), true);
  assert.equal(await allowed('get', '/field/housekeeping', 'maintenance'), false);
  assert.equal(await allowed('get', '/field/maintenance', 'maintenance'), true);
  assert.equal(await allowed('post', '/field/issues', 'receptionist'), true);
  assert.equal(await allowed('post', '/maintenance/:id/cancel', 'maintenance'), false);
});
