import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import express from 'express';
import { createClient } from 'redis';
import { readFileSync } from 'node:fs';
import { redisOptions } from '../utils/rateLimitConfig.js';
import { errorHandler } from '../middleware/errorHandler.js';

test('production requires Redis authentication and redacts invalid settings', () => {
  for (const url of [undefined, 'redis://cache:6379', 'http://:hidden@cache', 'redis://:hidden@host:bad']) {
    assert.throws(() => redisOptions({ NODE_ENV: 'production', REDIS_URL: url }),
      error => /REDIS_URL/.test(error.message) && !error.message.includes('hidden'));
  }
  assert.equal(redisOptions({ NODE_ENV: 'test' }), null);
  assert.equal(redisOptions({ NODE_ENV: 'production', REDIS_URL: 'rediss://:fixture%40test@example.test/0' }).password, 'fixture@test');
});

test('authenticated shared counters, restart, proxy identity and failed store', {
  skip: !process.env.REDIS_TEST_BINARY && 'Set REDIS_TEST_BINARY to a Redis 7 executable',
  timeout: 60000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stayhaven-redis-'));
  const compose = readFileSync(new URL('../../docker-compose.prod.yml', import.meta.url), 'utf8');
  const acl = compose.match(/printf '(user default off.*?)' /)[1].replaceAll('\\n', '\n');
  const secret = randomUUID();
  await writeFile(join(dir, 'users.acl'), acl.replace('%s', createHash('sha256').update(secret).digest('hex')));
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const redis = spawn(process.env.REDIS_TEST_BINARY, ['--bind', '127.0.0.1', '--port', String(port),
    '--aclfile', 'users.acl', '--save', '', '--appendonly', 'no'], { cwd: dir, windowsHide: true });
  t.after(async () => {
    if (redis.exitCode === null && !redis.signalCode) {
      const exited = once(redis, 'exit');
      redis.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    redis.stdout.on('data', data => { if (/Ready to accept connections/i.test(String(data))) resolve(); });
    redis.once('exit', () => reject(new Error('Disposable Redis failed to start')));
    redis.once('error', reject);
  });
  const url = 'redis://127.0.0.1:' + port;
  const plain = createClient({ url, socket: { reconnectStrategy: false }, RESP: 2 });
  plain.on('error', () => {});
  t.after(() => { if (plain.isOpen) plain.destroy(); });
  await assert.rejects(async () => { await plain.connect(); await plain.ping(); }, /NOAUTH|Authentication required/);
  const auth = createClient({ url, username: 'stayhaven', password: secret });
  auth.on('error', () => {});
  await auth.connect();
  t.after(() => { if (auth.isOpen) auth.destroy(); });
  await assert.rejects(auth.get('outside'), /NOPERM/);
  await assert.rejects(auth.configGet('port'), /NOPERM/);

  process.env.NODE_ENV = 'production';
  process.env.REDIS_URL = 'redis://stayhaven@127.0.0.1:' + port;
  process.env.REDIS_PASSWORD = randomUUID();
  process.env.JWT_SECRET = randomUUID();
  const first = await import('../middleware/rateLimiter.js?first');
  await assert.rejects(first.startRateLimits(), err => /Redis rate-limit startup failed/.test(err.message) &&
    !err.message.includes(process.env.REDIS_PASSWORD));
  process.env.REDIS_PASSWORD = secret;
  const start = async mod => {
    await mod.startRateLimits();
    t.after(mod.stopRateLimits);
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.post('/login', mod.authLimiter, (req, res) => res.sendStatus(401));
    app.post('/sendSignupOtp', mod.otpLimiter, (req, res) => res.sendStatus(200));
    app.post('/register', mod.signupLimiter, (req, res) => res.sendStatus(200));
    app.post('/forgot-password', mod.passwordResetLimiter, (req, res) => res.sendStatus(200));
    app.post('/verifyResetPasswordOtp', mod.passwordResetVerifyLimiter, (req, res) => res.sendStatus(200));
    app.post('/pay', mod.paymentLimiter, (req, res) => res.sendStatus(200));
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return async (path, ip, email) => {
      const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify({ email }),
      });
      await result.text();
      return result.status;
    };
  };
  const a = await start(first);
  const second = await import('../middleware/rateLimiter.js?second');
  const b = await start(second);
  for (let i = 0; i < 6; i++) {
    assert.equal(await (i % 2 ? a : b)('/login', '192.0.2.' + (i + 1), 'G@example.test'), 401);
  }
  assert.equal(await a('/login', '192.0.2.15', ' g@example.test '), 429);
  assert.equal(await a('/login', '192.0.2.15', 'other@example.test'), 401);
  for (let i = 0; i < 10; i++) {
    assert.equal(await a('/pay', '203.0.113.' + i + ', 2001:db8::' + i), 200);
  }
  for (const [path, cap] of [['/sendSignupOtp', 5], ['/forgot-password', 5], ['/register', 6], ['/verifyResetPasswordOtp', 6]]) {
    for (let i = 0; i < cap; i++) {
      assert.equal(await a(path, '192.0.2.' + i, 'same@example.test'), 200);
    }
    assert.equal(await b(path, '192.0.2.123', 'same@example.test'), 429);
    assert.equal(await b(path, '192.0.2.123', 'different@example.test'), 200);
  }
  first.stopRateLimits();
  const restarted = await start(await import('../middleware/rateLimiter.js?restart'));
  assert.equal(await restarted('/pay', '203.0.113.99, 2001:db8::10'), 429);
  assert.equal(await second.rateLimitsReady(), true);
  second.stopRateLimits();
  assert.equal(await b('/pay', '192.0.2.15'), 503);
  assert.equal(await b('/login', '192.0.2.15', 'new@example.test'), 503);
  assert.ok(!await second.rateLimitsReady());
});
