// The production numbers, with the production Redis store: a busy front desk on
// one hotel network. Needs a Redis 7 executable (REDIS_TEST_BINARY), like
// redisRateLimits.test.js; staffRateLimits.test.js covers the same rules
// without Redis.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import express from 'express';

const HOTEL_IP = '203.0.113.10';

test('production: staff on one hotel network keep working, guests stay limited', {
  skip: !process.env.REDIS_TEST_BINARY && 'Set REDIS_TEST_BINARY to a Redis 7 executable',
  timeout: 60000,
}, async (t) => {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const secret = randomUUID();
  const redis = spawn(process.env.REDIS_TEST_BINARY, ['--bind', '127.0.0.1', '--port', String(port),
    '--requirepass', secret, '--save', '', '--appendonly', 'no'], { windowsHide: true });
  t.after(async () => {
    if (redis.exitCode === null && !redis.signalCode) {
      const exited = once(redis, 'exit');
      redis.kill();
      await exited;
    }
  });
  await new Promise((resolve, reject) => {
    redis.stdout.on('data', (data) => { if (/Ready to accept connections/i.test(String(data))) resolve(); });
    redis.once('exit', () => reject(new Error('Disposable Redis failed to start')));
    redis.once('error', reject);
  });

  process.env.NODE_ENV = 'production';
  process.env.REDIS_URL = `redis://:${secret}@127.0.0.1:${port}/0`;
  process.env.JWT_SECRET = randomUUID();
  const mod = await import('../middleware/rateLimiter.js?production-desk');
  await mod.startRateLimits();
  t.after(mod.stopRateLimits);

  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const [id, role] = String(req.headers['x-test-user'] || '').split(':');
    if (id) req.user = { _id: id, role: { name: role }, companyRole: role === 'guest' ? undefined : role };
    next();
  });
  app.post('/booking', mod.bookingLimiter, (req, res) => res.sendStatus(201));
  app.post('/payment', mod.paymentLimiter, (req, res) => res.sendStatus(201));
  app.post('/desk-write', mod.receptionWriteLimiter, (req, res) => res.sendStatus(201));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const send = async (path, who = '') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', headers: { 'X-Forwarded-For': HOTEL_IP, 'X-Test-User': who },
    });
    await res.text();
    return res.status;
  };

  // Before the fix the 11th booking from this network was refused for everyone.
  for (let i = 0; i < 40; i += 1) assert.equal(await send('/booking', 'rec-a:receptionist'), 201, `booking ${i + 1}`);
  assert.equal(await send('/booking', 'rec-b:receptionist'), 201);
  assert.equal(await send('/booking', 'mgr:manager'), 201);
  // Before the fix one receptionist could record 10 payments an hour.
  for (let i = 0; i < 40; i += 1) assert.equal(await send('/payment', 'rec-a:receptionist'), 201, `payment ${i + 1}`);

  // Guests and signed-out visitors on the same network keep 10 an hour, each.
  for (const path of ['/booking', '/payment']) {
    for (let i = 0; i < 10; i += 1) assert.equal(await send(path, 'guest-1:guest'), 201, `${path} guest ${i + 1}`);
    assert.equal(await send(path, 'guest-1:guest'), 429, `${path} guest 11`);
    assert.equal(await send(path, 'guest-2:guest'), 201, `${path} another guest`);
  }
  for (let i = 0; i < 10; i += 1) assert.equal(await send('/booking'), 201, `signed-out ${i + 1}`);
  assert.equal(await send('/booking'), 429);

  // Desk writes: 60 a minute per person, no longer 30 for the whole hotel.
  for (let i = 0; i < 60; i += 1) assert.equal(await send('/desk-write', 'rec-a:receptionist'), 201, `write ${i + 1}`);
  assert.equal(await send('/desk-write', 'rec-a:receptionist'), 429);
  assert.equal(await send('/desk-write', 'hk-1:housekeeping'), 201);
});
