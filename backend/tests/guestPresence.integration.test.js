import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Reception sees a guest as online while the guest has the portal open, for
// the hotels where the guest has a current stay, and offline once they leave.
// Guests never join the hotel's staff room.
// Uses the socket client the frontend already installs; skipped when the
// frontend's packages are not installed (a backend-only checkout).
const require = createRequire(import.meta.url);
let connect = null;
try { ({ io: connect } = require('../../frontend/node_modules/socket.io-client')); } catch { /* skipped below */ }

test('guest presence is visible to the hotel of their stay', { timeout: 600000, skip: connect ? false : 'frontend packages not installed (socket.io-client)' }, async () => {
  await withEphemeralWalletDatabase(async () => {
    process.env.JWT_ACCESS_SECRET = 'presence-test-secret-never-for-production';
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { Role } = await import('../models/role.schema.js');
    const { initSocket } = await import('../config/socket.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-pr', email: 'owner@pr.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const mkHotel = (name) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name[0]}@pr.test` }, images: ['https://pr.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotel = await mkHotel('Stay Hotel');
    const other = await mkHotel('Other Hotel');
    const receptionist = await User.create({ fullname: 'Desk', username: 'desk-pr', email: 'desk@pr.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [hotel._id] });
    const otherDesk = await User.create({ fullname: 'Other Desk', username: 'desk2-pr', email: 'desk2@pr.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [other._id] });
    const guestRole = await Role.findOne({ name: 'guest' }) || await Role.create({ name: 'guest', permissions: [] });
    const guest = await User.create({ fullname: 'Sita Guest', username: 'guest-pr', email: 'g@pr.test', password: 'isolated-tests-only', role: guestRole._id });
    await Booking.create({ user: guest._id, hotel: hotel._id, company, room: new mongoose.Types.ObjectId(), guest: new mongoose.Types.ObjectId(),
      checkIn: new Date(Date.now() - 86400000), checkOut: new Date(Date.now() + 86400000), guests: { adults: 1, children: 0 }, totalAmount: 1130, status: 'Checked-In' });

    const server = http.createServer();
    initSocket(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const token = (u) => jwt.sign({ id: String(u._id), type: 'access' }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' });
    const sockets = [];
    const open = (u) => new Promise((resolve, reject) => {
      const s = connect(url, { auth: { token: token(u) }, transports: ['websocket'], reconnection: false, forceNew: true });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
    const next = (s, event, ms = 4000) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no ${event}`)), ms);
      s.once(event, (d) => { clearTimeout(t); resolve(d); });
    });
    const snapshot = async (s, hotelId) => { const p = next(s, 'online-users'); s.emit('get-online-users', { hotelId }); return (await p).map((u) => u.userId); };

    try {
      const desk = await open(receptionist);
      desk.emit('join-hotel', String(hotel._id));
      desk.emit('join-role', { hotelId: String(hotel._id) });
      await next(desk, 'online-users');
      const deskOther = await open(otherDesk);
      deskOther.emit('join-hotel', String(other._id));
      deskOther.emit('join-role', { hotelId: String(other._id) });
      await next(deskOther, 'online-users');

      // Guest opens the portal: reception of their hotel is told, the other hotel is not.
      let otherHeard = false;
      deskOther.on('user-online', () => { otherHeard = true; });
      const cameOnline = next(desk, 'user-online');
      const g = await open(guest);
      // The portal also asks to join with a hotel id; that must not be refused or grant the staff room.
      g.emit('join-role', { hotelId: String(hotel._id), role: 'guest', userId: String(guest._id) });
      const evt = await cameOnline;
      assert.equal(evt.userId, String(guest._id));
      assert.equal(evt.role, 'guest');
      assert.ok((await snapshot(desk, String(hotel._id))).includes(String(guest._id)), 'snapshot shows the guest');
      assert.ok(!(await snapshot(deskOther, String(other._id))).includes(String(guest._id)), 'not shown to other hotels');
      assert.equal(otherHeard, false);

      // The guest is not in the staff room: hotel broadcasts do not reach them.
      let leaked = false;
      g.on('new-order', () => { leaked = true; });
      const { getIO } = await import('../config/socket.js');
      getIO().to(`hotel-${hotel._id}`).emit('new-order', { secret: true });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(leaked, false, 'guests never receive hotel staff traffic');

      // A second tab, then both closed: offline only after the last one.
      const g2 = await open(guest);
      let early = false;
      desk.once('user-offline', () => { early = true; });
      g.disconnect();
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(early, false, 'still online in the other tab');
      desk.removeAllListeners('user-offline');
      const wentOffline = next(desk, 'user-offline');
      g2.disconnect();
      assert.equal((await wentOffline).userId, String(guest._id));
      assert.ok(!(await snapshot(desk, String(hotel._id))).includes(String(guest._id)));
    } finally {
      sockets.forEach((s) => s.disconnect());
      const { getIO } = await import('../config/socket.js');
      await new Promise((r) => getIO().close(() => r()));
      await new Promise((r) => server.close(() => r()));
    }
  });
});
