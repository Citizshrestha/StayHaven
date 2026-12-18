import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createClient } from 'redis';
import { startSocketAdapter } from '../config/socketAdapter.js';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

const require = createRequire(import.meta.url);
let connect;
try { ({ io: connect } = require('../../frontend/node_modules/socket.io-client')); } catch { /* skip below */ }

test('only local development may run without Redis', async () => {
  assert.equal(await startSocketAdapter(null, { NODE_ENV: 'test' }), null);
  await assert.rejects(startSocketAdapter(null, { NODE_ENV: 'production', REDIS_URL: 'redis://localhost' }), /authenticated/);
});

test('two servers relay orders, isolate properties and revoke the right session with production ACLs', {
  skip: !process.env.REDIS_TEST_BINARY ? 'Set REDIS_TEST_BINARY to a Redis 7 executable' :
    !connect && 'Install the frontend dependencies for socket.io-client',
  timeout: 120000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stayhaven-socket-'));
  const compose = await readFile(new URL('../../docker-compose.prod.yml', import.meta.url), 'utf8');
  const acl = compose.match(/printf '(user default off.*?)' /)[1].replaceAll('\\n', '\n');
  const secret = randomUUID();
  const digest = createHash('sha256').update(secret).digest('hex');
  await writeFile(join(dir, 'users.acl'), acl.replace('%s', digest) +
    'user limited on #' + digest + ' -@all +ping\n');
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const redis = spawn(process.env.REDIS_TEST_BINARY, ['--bind', '127.0.0.1', '--port', String(port),
    '--aclfile', 'users.acl', '--save', '', '--appendonly', 'no'], { cwd: dir, windowsHide: true });
  const stopRedis = async () => {
    if (redis.exitCode === null && !redis.signalCode && redis.pid) {
      const exited = once(redis, 'exit');
      redis.kill();
      await exited;
    }
  };
  t.after(async () => {
    await stopRedis();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    redis.stdout.on('data', data => { if (/Ready to accept connections/i.test(String(data))) resolve(); });
    redis.once('exit', () => reject(new Error('Disposable Redis failed to start')));
    redis.once('error', reject);
  });
  const url = 'redis://127.0.0.1:' + port;
  const env = user => ({ NODE_ENV: 'production', REDIS_URL: url.replace('//', '//' + user + '@'), REDIS_PASSWORD: secret });
  const probe = createClient({ url, username: 'stayhaven', password: secret });
  probe.on('error', () => {});
  await probe.connect();
  try {
    await assert.rejects(probe.publish('other-app', 'unexpected'), /NOPERM/);
  } finally { probe.destroy(); }

  await withEphemeralWalletDatabase(async () => {
    process.env.JWT_ACCESS_SECRET = randomUUID();
    const first = await import('../config/socket.js?first');
    const second = await import('../config/socket.js?second');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { User } = await import('../models/user.schema.js');
    const company = new mongoose.Types.ObjectId();
    const hotel = new mongoose.Types.ObjectId();
    const other = new mongoose.Types.ObjectId();
    const id = new mongoose.Types.ObjectId();
    await Hotel.collection.insertMany([{ _id: hotel, company }, { _id: other, company }]);
    await User.collection.insertOne({ _id: id, company, companyRole: 'chief', assignedProperties: [hotel], isActive: true });
    const servers = [];
    const clients = [];
    const start = async mod => {
      const server = http.createServer();
      const io = mod.initSocket(server);
      const instance = { io, server };
      servers.push(instance);
      instance.relay = await startSocketAdapter(io, env('stayhaven'));
      assert.equal(instance.relay.ready(), true);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return instance;
    };
    const event = (socket, name) => once(socket, name, { signal: AbortSignal.timeout(5000) });
    const joinKitchen = async instance => {
      const token = jwt.sign({ id: String(id), type: 'access', jti: randomUUID() }, process.env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
      const client = connect('http://127.0.0.1:' + instance.server.address().port, {
        auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false,
      });
      clients.push(client);
      await event(client, 'connect');
      const joined = event(client, 'online-users');
      client.emit('join-role', { hotelId: String(hotel) });
      await joined;
      return { client, token };
    };
    try {
      const denied = first.initSocket(http.createServer());
      await assert.rejects(startSocketAdapter(denied, env('limited')), err =>
        /relay startup failed/.test(err.message) && !err.message.includes(secret));
      await denied.close();
      const a = await start(first);
      const b = await start(second);
      const left = await joinKitchen(a);
      const right = await joinKitchen(b);
      const firstDelivery = event(left.client, 'order');
      const secondDelivery = event(right.client, 'order');
      second.emitToKitchen(other, 'order', 'wrong property');
      second.emitToKitchen(hotel, 'order', 'dinner');
      assert.deepEqual(await firstDelivery, ['dinner']);
      assert.deepEqual(await secondDelivery, ['dinner']);
      const signedOut = event(left.client, 'disconnect');
      await second.endSocketsForToken(left.token);
      await signedOut;
      const stillActive = event(right.client, 'order');
      first.emitToKitchen(hotel, 'order', 'breakfast');
      assert.deepEqual(await stillActive, ['breakfast']);
      await stopRedis();
      for (let i = 0; i < 100 && b.relay.ready(); i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(b.relay.ready(), false);
      const local = event(right.client, 'order');
      second.emitToKitchen(hotel, 'order', 'local');
      assert.deepEqual(await local, ['local']);
      const revoked = event(right.client, 'disconnect');
      await second.endSocketsForUsers([id]);
      await revoked;
    } finally {
      clients.forEach(client => client.disconnect());
      for (const { io, relay } of servers) {
        await io.close();
        relay?.stop();
      }
    }
  });
});
