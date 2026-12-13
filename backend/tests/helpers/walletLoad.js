import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';
import { walletFixtures } from './walletFixtures.js';
import { WalletPaymentAttempt as Attempt } from '../../models/walletPaymentAttempt.schema.js';
import { PaymentTransaction } from '../../models/paymentTransaction.schema.js';
import { Order } from '../../models/order.schema.js';

export async function seedQueue(size) {
  const f = await walletFixtures();
  const template = (await f.order()).toObject();
  const orders = Array.from({ length: size }, (_, i) => ({
    ...template, _id: new mongoose.Types.ObjectId(), orderNumber: i + 2000,
  }));
  await Order.collection.insertMany(orders);
  return Attempt.insertMany(orders.map((order, i) => {
    const reference = randomUUID();
    return {
      user: f.user._id, hotel: f.hotel._id, company: f.company, targetType: 'order', targetId: order._id,
      gateway: i % 2 ? 'esewa' : 'khalti', environment: 'sandbox', amountPaisa: 25100,
      merchantReference: reference, providerReference: reference, merchantProductCode: 'EPAYTEST',
      idempotencyKey: randomUUID(), requestHash: 'fixture', status: 'pending',
      nextCheckAt: new Date(i), expiresAt: new Date(Date.now() + 3600000),
    };
  }));
}

export function lookupMock(waitMs) {
  const times = [];
  const calls = [];
  let active = 0;
  let peak = 0;
  const fetch = async (input, init) => {
    const url = new URL(input);
    const khalti = url.pathname.endsWith('/lookup/');
    assert.ok(khalti || url.pathname.endsWith('/transaction/status/'));
    const ref = khalti ? JSON.parse(init.body).pidx : url.searchParams.get('transaction_uuid');
    calls.push(ref);
    const start = performance.now();
    peak = Math.max(peak, ++active);
    await delay(waitMs);
    active--;
    times.push(performance.now() - start);
    return Response.json(khalti
      ? { pidx: ref, transaction_id: ref, total_amount: 25100, status: 'Completed', fee: 0, refunded: false }
      : { transaction_uuid: ref, ref_id: ref, total_amount: 251, status: 'COMPLETE', product_code: 'EPAYTEST' });
  };
  return { fetch, times, calls, peak: () => peak };
}

export async function measureQueue(size, waitMs, runBatch) {
  await seedQueue(size);
  const original = global.fetch;
  const mock = lookupMock(waitMs);
  global.fetch = mock.fetch;
  const start = performance.now();
  let batches = 0;
  try {
    while (await Attempt.exists({ status: 'pending' })) {
      assert.ok(++batches <= size);
      const before = mock.calls.length;
      await runBatch();
      assert.ok(mock.calls.length > before, 'queue stalled');
    }
  } finally { global.fetch = original; }
  const seconds = (performance.now() - start) / 1000;
  const { calls, times } = mock;
  times.sort((a, b) => a - b);
  const credits = await PaymentTransaction.countDocuments();
  const metrics = {
    size, waitMs, seconds, batches, perMinute: size * 60 / seconds, peak: mock.peak(),
    meanMs: times.reduce((a, b) => a + b, 0) / times.length, p95Ms: times[Math.ceil(times.length * .95) - 1],
    failed: await Attempt.countDocuments({ status: 'failed' }),
    unresolved: await Attempt.countDocuments({ status: { $in: ['pending', 'initiated', 'review'] } }),
    credits, duplicates: credits - (await PaymentTransaction.distinct('paymentAttempt')).length,
  };
  console.log(JSON.stringify(metrics));
  assert.equal(calls.length, size);
  assert.equal(new Set(calls).size, size);
  assert.equal(credits, size);
  assert.equal(metrics.duplicates + metrics.unresolved + metrics.failed, 0);
  return metrics;
}
