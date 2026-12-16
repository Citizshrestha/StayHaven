import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { completeAdult } from './helpers/registeredGuests.js';

test('the rules for a complete register', async () => {
  const { parseGuests, registrationStatus } = await import('../services/guestRegistration.js');
  const ok = (list) => registrationStatus(parseGuests(list).guests);

  assert.equal(ok([completeAdult()]).complete, true);
  assert.equal(ok([]).complete, false, 'at least one adult');
  assert.match(ok([completeAdult('Ram', { idNumber: '' })]).missing[0], /photo ID/);
  assert.match(ok([completeAdult('Ram', { phone: '' })]).missing[0], /phone/);

  // Two adults sharing: each signs the consent form.
  const pair = ok([completeAdult('Ram'), completeAdult('Sita')]);
  assert.equal(pair.complete, false);
  assert.equal(pair.missing.length, 2);
  assert.match(pair.missing[0], /consent/);
  assert.equal(ok([completeAdult('Ram', { consentSigned: true }), completeAdult('Sita', { consentSigned: true })]).complete, true);

  // A child: a checked parent or guardian in the room, or a parent's consent by phone.
  const child = (c) => completeAdult('Asha', { kind: 'child', phone: '', child: c });
  assert.match(ok([completeAdult(), child({})]).missing[0], /parent or guardian/);
  assert.equal(ok([completeAdult(), child({ guardianIndex: 0, relationship: 'parent', checkedBy: 'document' })]).complete, true);
  assert.equal(ok([completeAdult(), child({ guardianIndex: 0, relationship: 'parent' })]).complete, false, 'how it was checked is recorded');
  assert.equal(ok([completeAdult(), child({ parentName: 'Hari', parentPhone: '9811111111', parentConsent: true })]).complete, true);
  assert.equal(ok([completeAdult(), child({ parentName: 'Hari', parentPhone: '9811111111' })]).complete, false, 'the parent must agree');

  // Malformed input is refused outright.
  assert.match(parseGuests([{ fullName: 'Ram', idType: 'library-card' }]).error, /ID type/);
  assert.match(parseGuests([{ fullName: 'R' }]).error, /full name/);
  assert.match(parseGuests([completeAdult(), child({ guardianIndex: 5 })]).error, /parent or guardian/);
  assert.match(parseGuests('x').error, /list/);
  assert.match(parseGuests(Array.from({ length: 21 }, () => completeAdult())).error, /more than 20/);
});

test('guest register, check-in rule, ID photos, visitors and exports', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { ActivityLog } = await import('../models/activityLog.schema.js');
    const { StayGuest, GuestIdPhoto } = await import('../models/stayGuest.schema.js');
    await import('../models/company.schema.js');
    const reg = await import('../controllers/guestRegistrationController.js');
    const reception = await import('../controllers/receptionController.js');
    const batch = await import('../controllers/batchController.js');
    const { purgeExpiredIdPhotos } = await import('../services/guestRegistration.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, user, req = {}) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, headers: {},
        status(c) { this.statusCode = c; return this; },
        set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
        send(body) { resolve({ status: this.statusCode, body, headers: this.headers }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, get: () => 'test', ip: '127.0.0.1', user, ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message, code: err.code } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const owner = await User.create({ fullname: 'Owner', username: 'owner-gr', email: 'owner@gr.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await Hotel.create({ name: 'Register Hotel', description: 'fixture', category: 'Hotel', starRating: 3, owner: owner._id, company,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: 'h@gr.test' }, images: ['https://gr.invalid/h.jpg'],
      priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const staff = async (role, name) => (await User.create({ fullname: name, username: `${name}-gr`, email: `${name}@gr.test`, password: 'isolated-tests-only',
      companyRole: role, company, assignedProperties: [hotel._id] })).toObject();
    const desk = await staff('receptionist', 'desk');
    const manager = await staff('manager', 'manager');
    const outsider = { ...desk, _id: new mongoose.Types.ObjectId(), assignedProperties: [new mongoose.Types.ObjectId()] };

    let n = 200;
    const stay = async (extra = {}) => {
      n += 1;
      const room = await Room.create({ hotel: hotel._id, company, roomName: `R${n}`, roomNumber: String(n), type: 'double', price: 1000, maxGuests: 3 });
      return Booking.create({ hotel: hotel._id, company, room: room._id, checkIn: new Date(Date.now() - 3600000), checkOut: new Date(Date.now() + 86400000),
        guests: { adults: 1, children: 0 }, totalAmount: 1130, status: 'Confirmed', paymentStatus: 'paid', guestInfo: { name: 'Ram Thapa', phone: '9812345678' },
        confirmationCode: `SH-GR${n}`, ...extra });
    };
    const params = (b) => ({ params: { bookingId: String(b._id) } });

    // ── Saving the register ──
    const b1 = await stay();
    const empty = await call(reg.getRegistration, desk, params(b1));
    assert.equal(empty.status, 200);
    assert.equal(empty.body.data.status.complete, false);
    assert.equal(empty.body.data.canOverride, false);
    assert.ok(empty.body.data.idTypes.some((t) => t.value === 'passport'));
    assert.equal((await call(reg.getRegistration, outsider, params(b1))).status, 404, 'another hotel\'s desk sees nothing');

    const family = [
      completeAdult('Ram Thapa'),
      completeAdult('Sita Thapa', { phone: '9800000001' }),
      completeAdult('Asha Thapa', { kind: 'child', phone: '', dateOfBirth: '2018-04-02', child: { guardianIndex: 0, relationship: 'parent', checkedBy: 'document' } }),
    ];
    const half = await call(reg.putRegistration, desk, { ...params(b1), body: { guests: family } });
    assert.equal(half.status, 200, half.body.message);
    assert.equal(half.body.data.status.complete, false, 'two adults have not signed the consent form');
    assert.equal(half.body.data.guests[2].child.guardianIndex, 0, 'the child points at her parent');
    assert.deepEqual((await Booking.findById(b1._id).lean()).guests, { adults: 2, children: 1 }, 'the booking counts follow the register');

    // ── Check-in waits for it ──
    const blocked = await call(reception.performCheckIn, desk, params(b1));
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'REGISTRATION_INCOMPLETE');
    assert.equal(blocked.body.data.canOverride, false);
    assert.equal(blocked.body.data.missing.length, 2);
    assert.equal((await call(reception.performCheckIn, desk, { ...params(b1), body: { registrationOverride: { reason: 'They will sign later' } } })).status, 403,
      'a receptionist cannot override');
    assert.equal((await call(reception.performCheckIn, manager, { ...params(b1), body: { registrationOverride: { reason: 'ok' } } })).status, 400, 'a reason is needed');
    assert.equal((await Booking.findById(b1._id).lean()).status, 'Confirmed');

    const saved = half.body.data.guests;
    const signed = saved.map((g) => ({ ...g, consentSigned: g.kind === 'adult' }));
    const full = await call(reg.putRegistration, desk, { ...params(b1), body: { guests: signed } });
    assert.equal(full.body.data.status.complete, true, full.body.data.status.missing.join('; '));
    assert.deepEqual(full.body.data.guests.map((g) => g._id), saved.map((g) => g._id), 'records sent back keep their ids');
    assert.ok(full.body.data.guests[0].consentSignedAt);
    const checkedIn = await call(reception.performCheckIn, desk, params(b1));
    assert.equal(checkedIn.status, 200, checkedIn.body.message);
    const b1After = await Booking.findById(b1._id).lean();
    assert.equal(b1After.status, 'Checked-In');
    assert.ok(b1After.checkedInAt instanceof Date, 'the arrival time is kept for the register');

    // A manager can check in with details missing, giving a reason, which is logged.
    const b2 = await stay();
    await call(reg.putRegistration, desk, { ...params(b2), body: { guests: [completeAdult('Hari Rai', { idNumber: '' })] } });
    const pushed = await call(reception.performCheckIn, manager, { ...params(b2), body: { registrationOverride: { reason: 'Passport is with the tour guide; copy by 9 pm' } } });
    assert.equal(pushed.status, 200, pushed.body.message);
    const log = await ActivityLog.findOne({ action: 'checkin-without-registration' }).lean();
    assert.match(log.description, /tour guide/);
    assert.doesNotMatch(JSON.stringify(await ActivityLog.find({}).lean()), /27-01-75-12345/, 'no ID numbers in the activity log');

    // ── Bulk check-in skips stays that are not registered ──
    const b3 = await stay();
    const bulk = await call(batch.bulkCheckIn, desk, { body: { bookingIds: [String(b3._id)] } });
    assert.equal(bulk.body.results?.failed?.length ?? bulk.body.data?.failed?.length, 1);
    assert.equal((await Booking.findById(b3._id).lean()).status, 'Confirmed');

    // ── Room limit and ended stays ──
    const tooMany = await call(reg.putRegistration, desk, { ...params(b3), body: { guests: [1, 2, 3, 4].map((i) => completeAdult(`Guest ${i}`)) } });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.message, /takes up to 3/);
    const ended = await stay({ status: 'Checked-Out' });
    assert.equal((await call(reg.putRegistration, desk, { ...params(ended), body: { guests: [completeAdult()] } })).status, 409);
    assert.equal((await call(reg.putRegistration, outsider, { ...params(b3), body: { guests: [completeAdult()] } })).status, 404);

    // ── ID photo: re-encoded without location data, every view logged, private ──
    const ram = full.body.data.guests[0];
    const photo = await sharp({ create: { width: 2400, height: 1500, channels: 3, background: '#d0c0a0' } })
      .withMetadata({ exif: { IFD0: { Make: 'TestCam', Copyright: 'secret-gps' } } }).jpeg().toBuffer();
    const up = await call(reg.putIdPhoto, desk, { params: { id: ram._id }, file: { buffer: photo, mimetype: 'image/jpeg' } });
    assert.equal(up.status, 200, up.body.message);
    const stored = await GuestIdPhoto.findOne({ stayGuest: ram._id }).select('+data').lean();
    const meta = await sharp(Buffer.from(stored.data.buffer || stored.data)).metadata();
    assert.equal(Math.max(meta.width, meta.height), 1600, 'resized');
    assert.equal(meta.exif, undefined, 'camera and location data removed');
    assert.equal((await call(reg.putIdPhoto, desk, { params: { id: ram._id }, file: { buffer: Buffer.from('not an image at all'), mimetype: 'image/jpeg' } })).status, 400);
    const view = await call(reg.getIdPhoto, desk, { params: { id: ram._id } });
    assert.equal(view.status, 200);
    assert.equal(view.headers['content-type'], 'image/jpeg');
    assert.match(view.headers['cache-control'], /no-store/);
    assert.equal(await ActivityLog.countDocuments({ action: 'guest-id-photo-viewed' }), 1);
    assert.equal((await call(reg.getIdPhoto, outsider, { params: { id: ram._id } })).status, 404);
    const listed = await call(reg.getRegistration, desk, params(b1));
    assert.ok(listed.body.data.guests[0].idPhoto?.uploadedAt);
    assert.equal(JSON.stringify(listed.body).includes('"data":{"type":"Buffer"'), false, 'the photo itself is never in the list');

    // Taking a guest off the register removes their photo.
    const sita = full.body.data.guests[1];
    await call(reg.putIdPhoto, desk, { params: { id: sita._id }, file: { buffer: photo, mimetype: 'image/jpeg' } });
    assert.equal(await GuestIdPhoto.countDocuments({ booking: b1._id }), 2);
    const without = full.body.data.guests.filter((g) => g._id !== sita._id).map((g) => ({ ...g, child: g.child ? { ...g.child, guardianIndex: 0 } : null }));
    const shrunk = await call(reg.putRegistration, desk, { ...params(b1), body: { guests: without } });
    assert.equal(shrunk.status, 200, shrunk.body.message);
    assert.equal(await GuestIdPhoto.countDocuments({ booking: b1._id }), 1);
    assert.equal(await StayGuest.countDocuments({ booking: b1._id }), 2);
    assert.equal((await call(reg.deleteIdPhoto, desk, { params: { id: ram._id } })).status, 200);
    assert.equal(await GuestIdPhoto.countDocuments({ booking: b1._id }), 0);

    // Photos of stays that ended past the retention period are deleted.
    const old = await stay({ status: 'Checked-In' });
    const [oldGuest] = await StayGuest.insertMany([{ ...completeAdult('Old Guest'), hotel: hotel._id, company, booking: old._id }]);
    await call(reg.putIdPhoto, desk, { params: { id: String(oldGuest._id) }, file: { buffer: photo, mimetype: 'image/jpeg' } });
    await Booking.updateOne({ _id: old._id }, { $set: { status: 'Checked-Out', checkedOutAt: new Date(Date.now() - 100 * 86400000) } });
    await GuestIdPhoto.collection.updateMany({ booking: old._id }, { $set: { createdAt: new Date(Date.now() - 101 * 86400000) } });
    assert.equal(await purgeExpiredIdPhotos(), 1);
    assert.equal(await GuestIdPhoto.countDocuments({ booking: old._id }), 0);
    assert.equal((await StayGuest.findById(oldGuest._id).lean()).idPhoto, undefined);
    assert.equal(await StayGuest.countDocuments({ _id: oldGuest._id }), 1, 'the register entry itself stays');

    // ── Visitors ──
    const visitor = { fullName: 'Bikash Karki', phone: '9811122233', idType: 'citizenship', idNumber: '11-22-33', purpose: 'Business meeting' };
    assert.equal((await call(reg.postVisitor, desk, { body: { ...visitor, bookingId: String(b3._id) } })).status, 409, 'only to a checked-in room');
    assert.equal((await call(reg.postVisitor, desk, { body: { ...visitor, idNumber: '', bookingId: String(b1._id) } })).status, 400, 'ID is required');
    assert.equal((await call(reg.postVisitor, outsider, { body: { ...visitor, bookingId: String(b1._id) } })).status, 404);
    const inside = await call(reg.postVisitor, desk, { body: { ...visitor, bookingId: String(b1._id) } });
    assert.equal(inside.status, 201, inside.body.message);
    assert.equal(inside.body.data.guestName, 'Ram Thapa');
    assert.equal((await call(reg.listVisitors, desk, { query: { inside: '1' } })).body.data.visitors.length, 1);
    assert.equal((await call(reg.listVisitors, outsider, { query: { inside: '1' } })).body.data.visitors.length, 0);
    assert.equal((await call(reg.postVisitorOut, desk, { params: { id: inside.body.data._id } })).status, 200);
    assert.equal((await call(reg.postVisitorOut, desk, { params: { id: inside.body.data._id } })).status, 409, 'signed out once');
    assert.equal((await call(reg.listVisitors, desk, { query: { inside: '1' } })).body.data.visitors.length, 0);
    const vCsv = await call(reg.exportVisitors, desk, {});
    assert.match(vCsv.body, /Bikash Karki,9811122233,Citizenship/);

    // ── The register, for the police and FNMIS ──
    const b4 = await stay();
    await call(reg.putRegistration, desk, { ...params(b4), body: { guests: [completeAdult('=HYPERLINK("x")', { nationality: 'Indian', idType: 'passport', idNumber: 'Z1234567', visaNumber: '', fnmisRecorded: true })] } });
    assert.equal((await call(reception.performCheckIn, desk, params(b4))).status, 200);
    const list = await call(reg.listRegister, desk, {});
    assert.equal(list.status, 200);
    const names = list.body.data.entries.map((e) => e.fullName);
    assert.ok(names.includes('Ram Thapa') && names.includes('Hari Rai') && names.includes('=HYPERLINK("x")'), names.join(', '));
    assert.equal(names.includes('Guest 1'), false, 'stays not checked in are not on it');
    const foreign = await call(reg.listRegister, desk, { query: { foreign: '1' } });
    assert.deepEqual(foreign.body.data.entries.map((e) => e.nationality), ['Indian']);
    const csv = await call(reg.exportRegister, desk, { query: { foreign: '1' } });
    assert.match(csv.headers['content-disposition'], /foreign-guests-/);
    assert.ok(csv.body.startsWith('﻿Room,Arrived,Left,Full name'));
    assert.match(csv.body, /"'=HYPERLINK\(""x""\)"/, 'spreadsheet formulas are neutralised');
    assert.match(csv.body, /Passport,Z1234567/);
    assert.equal((await call(reg.listRegister, desk, { query: { from: '2026-01-01', to: '2026-12-31' } })).status, 400, 'at most 92 days');
    assert.equal((await call(reg.listRegister, desk, { query: { from: 'yesterday' } })).status, 400);
    assert.equal((await call(reg.listRegister, outsider, {})).body.data.entries.length, 0);
  });
});
