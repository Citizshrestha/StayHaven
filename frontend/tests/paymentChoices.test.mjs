import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentChoices, directMethodCopy, directAvailability } from '../src/shared/components/payments/paymentChoices.js';

test('methods the hotel does not take are left out', () => {
  const c = paymentChoices({ esewa: 'no', khalti: 'yes', card: 'no', bank: 'yes' });
  assert.deepEqual(c.ids, ['khalti', 'bank']);
  assert.equal(c.single, null);
  assert.equal(c.none, false);
});

test('a hotel with only QR codes opens them straight away', () => {
  const c = paymentChoices({ esewa: 'no', khalti: 'no', card: 'no', bank: 'yes' });
  assert.deepEqual(c.ids, ['bank']);
  assert.equal(c.single, 'bank');
});

test('nothing opens on its own while something is still loading', () => {
  const c = paymentChoices({ esewa: 'loading', khalti: 'loading', card: 'no', bank: 'yes' });
  assert.equal(c.single, null);
  assert.deepEqual(c.ids, ['esewa', 'khalti', 'bank']);
  assert.equal(c.none, false);
});

test('a failed load stays visible and is never "none"', () => {
  const c = paymentChoices({ esewa: 'no', khalti: 'no', card: 'no', bank: 'error' });
  assert.deepEqual(c.ids, ['bank']);
  assert.equal(c.single, null);
  assert.equal(c.none, false);
});

test('a hotel that takes nothing says so', () => {
  const c = paymentChoices({ esewa: 'no', khalti: 'no', card: 'no', bank: 'no' });
  assert.equal(c.none, true);
  assert.deepEqual(c.ids, []);
});

test('the direct option is named after what the hotel set up', () => {
  assert.equal(directMethodCopy({ account: null, qrs: [{}] }).name, 'Scan the hotel’s QR');
  assert.equal(directMethodCopy({ account: {}, qrs: [] }).name, 'Bank transfer');
  assert.equal(directMethodCopy({ account: {}, qrs: [{}] }).name, 'Bank transfer or QR');
  assert.equal(directAvailability('off'), 'no');
  assert.equal(directAvailability('idle'), 'loading');
});
