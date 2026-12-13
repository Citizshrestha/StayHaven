import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';

test('all locked MongoDB driver copies include the SRV validation fix', () => {
  const { packages } = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)));
  const drivers = Object.entries(packages).filter(([name]) => name.endsWith('node_modules/mongodb'));
  assert.ok(drivers.length);
  for (const [path, { version }] of drivers) {
    const [major, minor] = version.split('.').map(Number);
    assert.ok(major > 7 || (major === 7 && minor >= 8), path + ' needs the GHSA-qmhq-mh7j-xr7c fix');
  }
});

test('MongoDB HTTPS DNS resolution enforces the seed domain before connecting', async t => {
  const saved = { ...process.env };
  t.after(() => {
    for (const key of ['MONGODB_URI', 'MONGODB_DOH_FALLBACK']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  let targets;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => ({
    ok: true,
    json: async () => ({
      Status: 0,
      Answer: url.searchParams.get('type') === 'SRV'
        ? targets.map(host => ({ type: 33, data: '0 0 27017 ' + host }))
        : [{ type: 16, data: '"authSource=admin"' }],
    }),
  }));
  t.mock.method(mongoose, 'connect', async uri => {
    calls.push(uri);
    throw new Error('Stop at the mocked database boundary');
  });
  const resolve = async (seed, hosts, forced = true) => {
    calls.length = 0;
    targets = hosts;
    process.env.MONGODB_URI = 'mongodb+srv://' + seed + '/bookings?retryWrites=true';
    process.env.MONGODB_DOH_FALLBACK = String(forced);
    await connectDB();
    if (!forced) assert.equal(calls.shift(), process.env.MONGODB_URI);
    return calls;
  };
  const seed = 'cluster.demo.example.test';
  const valid = 'db.demo.example.test';
  assert.deepEqual(await resolve(seed, [valid.toUpperCase() + '.']), [
    'mongodb://' + valid + ':27017/bookings?retryWrites=true&authSource=admin&tls=true',
  ]);
  assert.deepEqual(await resolve(seed, ['db.other.test']), []);
  assert.deepEqual(await resolve(seed, [valid, 'db.other.test'], false), []);
  assert.deepEqual(await resolve(seed, ['db.similardemo.example.test']), []);
  assert.deepEqual(await resolve(seed, ['db..demo.example.test']), []);
  assert.deepEqual(await resolve('example.test', ['example.test']), []);
  assert.equal((await resolve('example.test', ['db.example.test'], false)).length, 1);
});
