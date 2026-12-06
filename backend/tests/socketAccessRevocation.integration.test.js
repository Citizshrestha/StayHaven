import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A1 / STA-5: a staff socket that is already connected stops receiving hotel
// events as soon as its access ends: signing out (that session only),
// suspension, losing the property, or a change made where no event fires
// (another server instance, a direct database write), caught by the re-check.
const require = createRequire(import.meta.url);
let connect = null;
try { ({ io: connect } = require('../../frontend/node_modules/socket.io-client')); } catch { /* skipped below */ }

test('live staff sockets lose hotel events when access is revoked', { timeout: 600000, skip: connect ? false : 'frontend packages not installed (socket.io-client)' }, async () => {
  await withEphemeralWalletDatabase(async () => {
    process.env.JWT_ACCESS_SECRET ||= 'socket-revocation-test-secret-never-for-production';
    process.env.JWT_REFRESH_SECRET ||= 'socket-revocation-refresh-secret-never-for-production';
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { RevokedToken } = await import('../models/revokedToken.schema.js');
    const { initSocket, emitToHotel, recheckSocketAccess } = await import('../config/socket.js');
    const { tokenHashOf } = await import('../utils/tokenRevocation.js');
    const staffRoutes = (await import('../routes/staffRoutes.js')).default;
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-ar', email: 'owner@ar.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const mkHotel = (name) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name[0]}@ar.test` }, images: ['https://ar.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const hotelA = await mkHotel('Alpha Hotel');
    const hotelB = await mkHotel('Beta Hotel');
    const mkStaff = (name, hotels) => User.create({ fullname: name, username: `${name.toLowerCase()}-ar`, email: `${name.toLowerCase()}@ar.test`,
      password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: hotels, isActive: true });
    const rita = await mkStaff('Rita', [hotelA._id]);
    const sam = await mkStaff('Sam', [hotelA._id]);
    const mona = await mkStaff('Mona', [hotelA._id, hotelB._id]);
    const dina = await mkStaff('Dina', [hotelA._id]);
    const omar = await mkStaff('Omar', [hotelA._id]);

    // The real sign-out route, mounted the way server.js mounts it.
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/v1/staff', staffRoutes);
    const server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;

    let seq = 0;
    // Distinct tokens for the same account (two browser sessions).
    const token = (u) => jwt.sign({ id: String(u._id), type: 'access', iat: Math.floor(Date.now() / 1000) - (seq += 1) }, process.env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
    const sockets = [];
    const open = (tok) => new Promise((resolve, reject) => {
      const s = connect(url, { auth: { token: tok }, transports: ['websocket'], reconnection: false, forceNew: true });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
    const joined = async (tok, hotelId) => {
      const s = await open(tok);
      s.emit('join-hotel', String(hotelId));
      await new Promise((r) => setTimeout(r, 150));
      return s;
    };
    const hears = (s, hotelId, ms = 600) => new Promise((resolve) => {
      const marker = `m-${Math.random()}`;
      const t = setTimeout(() => { s.off('booking-update', on); resolve(false); }, ms);
      const on = (d) => { if (d?.marker === marker) { clearTimeout(t); s.off('booking-update', on); resolve(true); } };
      s.on('booking-update', on);
      emitToHotel(String(hotelId), 'booking-update', { marker });
    });
    const closed = (s, ms = 2000) => new Promise((resolve) => {
      if (!s.connected) return resolve(true);
      const t = setTimeout(() => resolve(false), ms);
      s.once('disconnect', () => { clearTimeout(t); resolve(true); });
    });

    try {
      // 1. Sign-out ends only that session's socket.
      const ritaTok1 = token(rita);
      const ritaTok2 = token(rita);
      const rita1 = await joined(ritaTok1, hotelA._id);
      const rita2 = await joined(ritaTok2, hotelA._id);
      assert.equal(await hears(rita1, hotelA._id), true, 'before sign-out, session 1 hears hotel events');
      const out = await fetch(`${url}/api/v1/staff/logout`, { method: 'POST', headers: { Authorization: `Bearer ${ritaTok1}` } });
      assert.equal(out.status, 200);
      assert.equal(await closed(rita1), true, 'signed-out socket is disconnected');
      assert.equal(await hears(rita1, hotelA._id), false, 'signed-out session hears nothing more');
      assert.equal(await hears(rita2, hotelA._id), true, 'the other session keeps working');
      await assert.rejects(open(ritaTok1), /Not authorized/, 'the signed-out token cannot reconnect');

      // 2. Suspension ends every socket of that account; it can't reconnect.
      const samTok = token(sam);
      const samSock = await joined(samTok, hotelA._id);
      sam.isActive = false;
      sam.accountStatus = 'deactivated';
      await sam.save();
      assert.equal(await closed(samSock), true, 'suspended staff is disconnected');
      assert.equal(await hears(samSock, hotelA._id), false);
      await assert.rejects(open(samTok), /Not authorized/, 'suspended staff cannot reconnect');

      // 3. Losing one property: disconnected, then the reconnect only gets the hotel still assigned.
      const monaTok = token(mona);
      const monaSock = await joined(monaTok, hotelA._id);
      monaSock.emit('join-hotel', String(hotelB._id));
      await new Promise((r) => setTimeout(r, 150));
      await User.updateOne({ _id: mona._id }, { $pull: { assignedProperties: hotelA._id } });
      assert.equal(await closed(monaSock), true, 'removed from a property: disconnected');
      const monaAgain = await joined(monaTok, hotelA._id); // tries the removed hotel
      monaAgain.emit('join-hotel', String(hotelB._id));
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(await hears(monaAgain, hotelA._id), false, 'no events from the removed hotel');
      assert.equal(await hears(monaAgain, hotelB._id), true, 'still hears the hotel she keeps');

      // 4. Changes that fire no event here (another server, a direct database write) are caught by the re-check.
      const dinaTok = token(dina);
      const dinaSock = await joined(dinaTok, hotelA._id);
      await User.collection.updateOne({ _id: dina._id }, { $set: { assignedProperties: [] } }); // bypasses the model hooks
      assert.equal(await hears(dinaSock, hotelA._id), true, 'until the re-check, the stale socket still hears');
      assert.ok(await recheckSocketAccess() >= 1);
      assert.equal(await closed(dinaSock), true, 're-check ends it');

      const omarTok = token(omar);
      const omarSock = await joined(omarTok, hotelA._id);
      await RevokedToken.collection.insertOne({ tokenHash: tokenHashOf(omarTok), expiresAt: new Date(Date.now() + 600000) }); // signed out on another instance
      await recheckSocketAccess();
      assert.equal(await closed(omarSock), true, 'a token revoked elsewhere is ended by the re-check');

      // 5. A valid socket survives the re-check.
      assert.equal(rita2.connected, true);
      await recheckSocketAccess();
      assert.equal(await hears(rita2, hotelA._id), true, 'valid sessions are left alone');
    } finally {
      sockets.forEach((s) => s.close());
      await new Promise((r) => server.close(r));
    }
  });
});
