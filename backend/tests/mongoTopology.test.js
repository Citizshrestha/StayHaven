import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server';

// A7: the API checks at startup that MongoDB can run transactions. A
// standalone server is refused in production (logged in development); a
// replica set (Atlas, the bundled Docker MongoDB, mongod --replSet) is fine.
const binary = { version: '7.0.24', downloadDir: join(tmpdir(), 'wallet-test-mongodb-binaries') };

test('startup refuses a standalone MongoDB in production and accepts a replica set', { timeout: 300000 }, async () => {
  const { default: connectDB, supportsTransactions } = await import('../config/db.js');
  const env = { NODE_ENV: process.env.NODE_ENV, MONGODB_URI: process.env.MONGODB_URI };
  const standalone = await MongoMemoryServer.create({ binary });
  const replSet = await MongoMemoryReplSet.create({ binary, replSet: { count: 1, storageEngine: 'wiredTiger', ip: '127.0.0.1' } });
  try {
    // Standalone, production: refused, and no connection is left open.
    process.env.NODE_ENV = 'production';
    process.env.MONGODB_URI = standalone.getUri('topology_check');
    assert.equal(await connectDB(), false, 'standalone refused in production');
    assert.equal(mongoose.connection.readyState, 0);

    // Standalone, development: connects, reports no transaction support.
    process.env.NODE_ENV = 'development';
    assert.equal(await connectDB(), true);
    assert.equal(await supportsTransactions(), false);
    await mongoose.disconnect();

    // Replica set, production: accepted.
    process.env.NODE_ENV = 'production';
    process.env.MONGODB_URI = replSet.getUri('topology_check');
    assert.equal(await connectDB(), true);
    assert.equal(await supportsTransactions(), true);
  } finally {
    await mongoose.disconnect();
    await standalone.stop();
    await replSet.stop();
    Object.assign(process.env, env);
    if (env.NODE_ENV === undefined) delete process.env.NODE_ENV;
    if (env.MONGODB_URI === undefined) delete process.env.MONGODB_URI;
  }
});
