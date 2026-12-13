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
  assert.equal(c.selected, 'bank');
});

test('a ready bank is selectable while wallet options are still loading', () => {
  const c = paymentChoices({ esewa: 'loading', khalti: 'loading', card: 'no', bank: 'yes' });
  assert.equal(c.single, null);
  assert.equal(c.selected, 'bank');
  assert.deepEqual(c.ids, ['esewa', 'khalti', 'bank']);
  assert.equal(c.none, false);
});

test('selection honors usable choices and falls back if the requested method fails', () => {
  const both = { esewa: 'yes', bank: 'yes' };
  assert.equal(paymentChoices(both).selected, 'esewa');
  assert.equal(paymentChoices(both, 'bank').selected, 'bank');
  assert.equal(paymentChoices({ ...both, esewa: 'error' }, 'esewa').selected, 'bank');
  assert.equal(paymentChoices({ esewa: 'loading', bank: 'loading' }).selected, null);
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
  assert.equal(c.selected, null);
  assert.deepEqual(c.ids, []);
});

test('the direct option is named after what the hotel set up', () => {
  assert.equal(directMethodCopy({ account: null, qrs: [{}] }).name, 'Scan the hotel’s QR');
  assert.equal(directMethodCopy({ account: {}, qrs: [] }).name, 'Bank transfer');
  assert.equal(directMethodCopy({ account: {}, qrs: [{}] }).name, 'Bank transfer or QR');
  assert.equal(directAvailability('off'), 'no');
  assert.equal(directAvailability('idle'), 'loading');
});

test('reception compares the statement reference ignoring case and spaces', async () => {
  const { sameReference } = await import('../src/features/staff/reception/lib/bankReference.js');
  assert.equal(sameReference('wkp9 mccuy36', 'WKP9MCCUY36'), true);
  assert.equal(sameReference('WKP9MCCUY37', 'WKP9MCCUY36'), false);
  assert.equal(sameReference('', ''), false, 'an empty reference never matches');
});

test('bad screenshot files are refused before upload', async () => {
  const { proofProblem } = await import('../src/shared/components/payments/paymentChoices.js');
  assert.equal(proofProblem({ type: 'image/png', size: 1000 }), null);
  assert.match(proofProblem({ type: 'application/pdf', size: 1000 }), /JPEG, PNG or WEBP/);
  assert.match(proofProblem({ type: 'image/jpeg', size: 6 * 1024 * 1024 }), /5 MB/);
});
