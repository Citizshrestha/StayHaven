import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingRef } from '../src/core/utils/bookingRef.js';

test('booking references are short and readable', () => {
  assert.equal(bookingRef('BK-fa384398-41ab-4896-b2ab-581f4240ae40'), 'BK-FA384398');
  assert.equal(bookingRef('#BK-90798604-615D-4C2E-9A1B-0123456789AB'), 'BK-90798604');
  assert.equal(bookingRef('6afc6c729351efb89f2a1cfc'), 'BK-9F2A1CFC');
  assert.equal(bookingRef({ bookingId: 'BK-fa384398-41ab-4896-b2ab-581f4240ae40', _id: 'x' }), 'BK-FA384398');
  assert.equal(bookingRef({ confirmationCode: 'SH-7Q2K9' }), 'SH-7Q2K9');
  assert.equal(bookingRef('#BK-1a2b'), 'BK-1a2b', 'short codes are kept');
  assert.equal(bookingRef(null), '');
});

test('shortRef shortens prefixed uuids and ids', async () => {
  const { shortRef } = await import('../src/core/utils/bookingRef.js');
  assert.equal(shortRef('INV-51c3788b-dc35-415b-96b6-09b22457dd1b'), 'INV-51C3788B');
  assert.equal(shortRef('6afc6c719351efb89f2a1b6a'), '9F2A1B6A');
  assert.equal(shortRef('INV-1001'), 'INV-1001');
  assert.equal(shortRef(''), '');
});
