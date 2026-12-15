// Rate limits at a real hotel: every device (front desk, waiters, kitchen,
// housekeeping, guests on the Wi-Fi) reaches the API from one public address.
// In production the booking limit was 10 an hour per address, so the 11th
// booking of the day's busiest hour was refused for the whole hotel, and each
// receptionist could record only 10 payments an hour. These tests pin the fix:
// limits follow the signed-in person, staff get room for a busy desk, guests
// and signed-out traffic keep the strict limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import jwt from 'jsonwebtoken';

process.env.JWT_ACCESS_SECRET ||= 'test-only-access-secret-for-rate-limits-0123456789';
const {
  isStaffUser, personKey, apiKey, deskLimitFor, DESK_LIMITS,
  bookingLimiter, paymentLimiter, receptionWriteLimiter,
} = await import('../middleware/rateLimiter.js');

const HOTEL_IP = '203.0.113.10';
const staff = (id, role = 'receptionist') => ({ _id: id, role: { name: role }, companyRole: role });
const guest = (id) => ({ _id: id, role: { name: 'guest' } });

test('production limits leave a busy desk room and keep guests strict', () => {
  for (const kind of ['booking', 'payment']) {
    for (const role of ['receptionist', 'manager', 'hoteladmin', 'owner']) {
      // A check-out rush is 30-60 bookings or payments an hour per receptionist.
      assert.ok(deskLimitFor(kind, staff('s', role), true) >= 200, `${role} ${kind}`);
    }
    assert.equal(deskLimitFor(kind, guest('g'), true), 10, `guest ${kind}`);
    assert.equal(deskLimitFor(kind, undefined, true), 10, `signed-out ${kind}`);
    assert.ok(deskLimitFor(kind, guest('g'), false) >= 100, `development ${kind}`);
  }
  assert.ok(Object.isFrozen(DESK_LIMITS) && Object.isFrozen(DESK_LIMITS.booking));
});

test('staff are told apart from guests by role or company role', () => {
  for (const role of ['receptionist', 'manager', 'hoteladmin', 'owner', 'waiter', 'chief', 'kitchen',
    'housekeeping', 'maintenance', 'superadmin']) {
    assert.equal(isStaffUser(staff('s', role)), true, role);
  }
  assert.equal(isStaffUser({ _id: 'x', companyRole: 'receptionist' }), true);
  assert.equal(isStaffUser(guest('g')), false);
  assert.equal(isStaffUser({ _id: 'x' }), false);
  assert.equal(isStaffUser(undefined), false);
});

test('limits follow the person; only signed-out traffic is counted per address', () => {
  const a = personKey({ ip: HOTEL_IP, user: staff('a') });
  const b = personKey({ ip: HOTEL_IP, user: staff('b') });
  assert.equal(a, 'user:a');
  assert.notEqual(a, b);
  assert.equal(personKey({ ip: HOTEL_IP }), HOTEL_IP);
  // IPv6 addresses are grouped by subnet, as express-rate-limit does by default.
  assert.equal(personKey({ ip: '2001:db8:1:2::1' }), personKey({ ip: '2001:db8:1:2::ffff' }));
});

test('the general API limit keys on a verified access token only', () => {
  const secret = process.env.JWT_ACCESS_SECRET;
  const access = jwt.sign({ id: 'u1', type: 'access' }, secret, { algorithm: 'HS256', expiresIn: '1h' });
  const req = (headers) => ({ ip: HOTEL_IP, headers });
  assert.equal(apiKey(req({ authorization: `Bearer ${access}` })), 'user:u1');
  assert.equal(apiKey(req({ cookie: `theme=dark; accessToken=${encodeURIComponent(access)}` })), 'user:u1');
  // Anything that doesn't verify as an access token falls back to the address,
  // so inventing tokens can't buy fresh limits.
  const refresh = jwt.sign({ id: 'u1', type: 'refresh' }, secret, { algorithm: 'HS256', expiresIn: '1h' });
  const expired = jwt.sign({ id: 'u1', type: 'access', exp: Math.floor(Date.now() / 1000) - 60 }, secret, { algorithm: 'HS256' });
  const forged = jwt.sign({ id: 'u1', type: 'access' }, 'someone-elses-secret', { algorithm: 'HS256' });
  const unsigned = jwt.sign({ id: 'u1', type: 'access' }, null, { algorithm: 'none' });
  for (const token of [refresh, expired, forged, unsigned, 'not-a-token', '']) {
    assert.equal(apiKey(req({ authorization: `Bearer ${token}` })), HOTEL_IP, token.slice(0, 20));
  }
  assert.equal(apiKey(req({})), HOTEL_IP);
  // A malformed cookie must not break the request.
  assert.equal(apiKey(req({ cookie: 'accessToken=%E0%A4%A' })), HOTEL_IP);
});

// The real middleware, development numbers (in-memory store): two receptionists
// and two guests on the same hotel address.
async function hotelNetwork(t) {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const [id, role] = String(req.headers['x-test-user'] || '').split(':');
    if (id) req.user = role === 'guest' ? guest(id) : staff(id, role);
    next();
  });
  app.post('/booking', bookingLimiter, (req, res) => res.sendStatus(201));
  app.post('/payment', paymentLimiter, (req, res) => res.sendStatus(201));
  app.post('/desk-write', receptionWriteLimiter, (req, res) => res.sendStatus(201));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return async (path, who) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', headers: { 'X-Forwarded-For': HOTEL_IP, 'X-Test-User': who },
    });
    await res.text();
    return res.status;
  };
}

test('two receptionists on one network each keep their own booking and payment limits', async (t) => {
  const send = await hotelNetwork(t);
  const guestLimit = deskLimitFor('booking', guest('g'));
  const staffLimit = deskLimitFor('booking', staff('s'));
  assert.ok(staffLimit > guestLimit + 20);
  // Receptionist A books well past the guest limit; nobody else is affected.
  for (let i = 0; i < guestLimit + 20; i += 1) assert.equal(await send('/booking', 'rec-a:receptionist'), 201, `booking ${i + 1}`);
  assert.equal(await send('/booking', 'rec-b:receptionist'), 201);
  assert.equal(await send('/booking', 'mgr:manager'), 201);
  for (let i = 0; i < guestLimit + 20; i += 1) assert.equal(await send('/payment', 'rec-a:receptionist'), 201, `payment ${i + 1}`);
  // A guest on the same Wi-Fi still has the strict limit, and their own.
  for (let i = 0; i < guestLimit; i += 1) assert.equal(await send('/booking', 'guest-1:guest'), 201);
  assert.equal(await send('/booking', 'guest-1:guest'), 429);
  assert.equal(await send('/booking', 'guest-2:guest'), 201);
  assert.equal(await send('/booking', 'rec-a:receptionist'), 201);
});

test('desk writes are counted per person, not for the whole hotel', async (t) => {
  const send = await hotelNetwork(t);
  // Development allows 100 writes a minute per person: three people on one
  // network make 240 together without a refusal.
  for (let i = 0; i < 80; i += 1) {
    for (const who of ['rec-a:receptionist', 'hk-1:housekeeping', 'tech:maintenance']) {
      assert.equal(await send('/desk-write', who), 201, `${who} write ${i + 1}`);
    }
  }
});
