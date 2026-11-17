import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSeedTarget, describeMongoUri } from '../seed/safety.js';

// `npm run seed` wipes its target. It must never reach production or a live
// database by accident (developer .env files here point at a live Atlas cluster).
const atlas = 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/hotel-booking-system?retryWrites=true';

test('parses hosts and database names from connection strings', () => {
  assert.deepEqual(describeMongoUri('mongodb://127.0.0.1:27017/stayhaven_dev?replicaSet=rs0'), { srv: false, hosts: ['127.0.0.1'], dbName: 'stayhaven_dev' });
  assert.deepEqual(describeMongoUri(atlas), { srv: true, hosts: ['cluster0.abcde.mongodb.net'], dbName: 'hotel-booking-system' });
  assert.equal(describeMongoUri('postgres://x'), null);
});

test('refuses production, missing URIs and live-looking databases', () => {
  assert.equal(checkSeedTarget({ uri: 'mongodb://localhost/stayhaven_dev', nodeEnv: 'production' }).ok, false);
  assert.equal(checkSeedTarget({ uri: '', nodeEnv: 'development' }).ok, false);
  const live = checkSeedTarget({ uri: atlas, nodeEnv: 'development' });
  assert.equal(live.ok, false);
  assert.match(live.reason, /--wipe=hotel-booking-system/);
  assert.equal(checkSeedTarget({ uri: atlas, nodeEnv: 'development', argv: ['--wipe=other-db'] }).ok, false);
});

test('allows local databases, disposable names and explicit confirmation', () => {
  assert.equal(checkSeedTarget({ uri: 'mongodb://127.0.0.1:27017/anything', nodeEnv: 'development' }).ok, true);
  assert.equal(checkSeedTarget({ uri: 'mongodb+srv://u:p@c.mongodb.net/stayhaven_dev', nodeEnv: 'development' }).ok, true);
  assert.equal(checkSeedTarget({ uri: 'mongodb+srv://u:p@c.mongodb.net/hotel-test', nodeEnv: undefined }).ok, true);
  assert.equal(checkSeedTarget({ uri: 'mongodb+srv://u:p@c.mongodb.net/contest', nodeEnv: 'development' }).ok, false, 'name must contain a whole disposable word');
  assert.equal(checkSeedTarget({ uri: atlas, nodeEnv: 'development', argv: ['--wipe=hotel-booking-system'] }).ok, true);
});
