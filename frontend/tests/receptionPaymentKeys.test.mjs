import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

// A2 / STA-6: every desk payment carries one Idempotency-Key per payment
// attempt, so the server can return the original on a retry.
test('recordBookingPayment sends the Idempotency-Key header when given one', async () => {
  const code = src('core/api/services/reception.service.js');
  const fn = /export const recordBookingPayment = [\s\S]*?\.then\(r => r\.data\);/.exec(code)?.[0];
  assert.ok(fn, 'recordBookingPayment found');
  const calls = [];
  const axiosClient = { post: async (url, body, config) => { calls.push({ url, body, config }); return { data: { ok: true } }; } };
  const js = transformSync(fn.replace('export const', 'const') + '\nglobalThis.recordBookingPayment = recordBookingPayment;', { loader: 'js' }).code;
  const ctx = { axiosClient, BASE: '/api/v1/reception', globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(js, ctx);
  await ctx.recordBookingPayment('b1', { amount: 100, method: 'cash' }, { idempotencyKey: 'desk-123' });
  await ctx.recordBookingPayment('b1', { amount: 100, method: 'cash' });
  assert.equal(calls[0].url, '/api/v1/reception/bookings/b1/payments');
  assert.equal(calls[0].config.headers['Idempotency-Key'], 'desk-123');
  assert.equal(calls[1].config, undefined, 'no key, no header');
});

test('Take payment keeps one key per attempt and the walk-in payment is keyed to its booking', () => {
  const take = src('features/staff/reception/components/TakePayment.jsx');
  assert.match(take, /const keyRef = useRef\(newIdempotencyKey\('desk'\)\)/);
  assert.match(take, /useEffect\(\(\) => \{ keyRef\.current = newIdempotencyKey\('desk'\); \}, \[amount, method, reference\]\)/, 'new key when the details change');
  assert.match(take, /recordBookingPayment\(bookingId, \{[^}]*\}, \{ idempotencyKey: keyRef\.current \}\)/);
  const walkIn = src('features/staff/reception/pages/ActionModals.jsx');
  assert.match(walkIn, /idempotencyKey: `walkin-pay-\$\{booking\._id\}`/);
});
