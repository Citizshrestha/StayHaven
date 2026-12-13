import test from 'node:test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('durable wallet reconciliation', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async db => {
    const { lookupMock, seedQueue } = await import('./helpers/walletLoad.js');
    const { WalletPaymentAttempt: Attempt } = await import('../models/walletPaymentAttempt.schema.js');
    const { PaymentTransaction: Capture } = await import('../models/paymentTransaction.schema.js');
    const { ActivityLog } = await import('../models/activityLog.schema.js');
    const { Order } = await import('../models/order.schema.js');
    const { reconcileGateway, deliverWalletNotification } = await import('../services/walletReconciliation.js');
    const { claimVerification, dueFilter, dueOrder, gateways, walletOps } = await import('../services/walletVerification.js');
    const { reconcilePayment, finalizeVerifiedPayment } = await import('../services/walletPaymentService.js');
    const { handleKhaltiCallback } = await import('../controllers/walletPaymentController.js');
    const { monitorWallet, walletHealth } = await import('../services/walletMonitoring.js');
    const { Role } = await import('../models/role.schema.js');
    const { User } = await import('../models/user.schema.js');
    const { Notification } = await import('../models/notification.schema.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const drain = () => Promise.all(gateways.map(gateway => reconcileGateway(gateway)));
    const due = () => Attempt.updateMany({ status: 'pending' }, { nextCheckAt: new Date(0) });
    const scenario = (name, size, run) => t.test(name, async st => {
      await db.reset();
      const mock = lookupMock(20);
      const original = global.fetch;
      global.fetch = mock.fetch;
      try { await run(await seedQueue(size), mock, st); }
      finally { global.fetch = original; }
    });

    await scenario('100 simultaneous due payments across competing workers, one credit each', 100, async (_, mock) => {
      await Promise.all([drain(), drain()]);
      await due();
      await drain();
      assert.equal(mock.calls.length, 100);
      assert.equal(new Set(mock.calls).size, 100);
      assert.ok(mock.peak() > 1 && mock.peak() <= 4);
      assert.equal(await Capture.countDocuments(), 100);
      assert.equal((await Capture.distinct('paymentAttempt')).length, 100);
      const health = await walletHealth();
      assert.equal(health.pending + health.review, 0);
      assert.equal(health.providers.khalti.requests, 50);
      assert.ok(health.providers.esewa.lastSuccessAt);
    });

    await scenario('1,000 queued rows, oldest due claim and execution plans', 1000, async rows => {
      const old = { status: { $in: ['initiated', 'pending'] }, nextCheckAt: { $lte: new Date() } };
      for (const [filter, order] of [[old, { nextCheckAt: 1 }], [dueFilter('esewa'), dueOrder]]) {
        const plan = await Attempt.find(filter).sort(order).limit(1).explain('executionStats');
        const { totalDocsExamined, totalKeysExamined } = plan.executionStats;
        const stages = JSON.stringify(plan.queryPlanner.winningPlan);
        console.log({ totalDocsExamined, totalKeysExamined, index: stages.match(/"indexName":"([^"]+)"/)?.[1] });
        assert.doesNotMatch(stages, /"stage":"(SORT|COLLSCAN)"/);
        assert.ok(totalDocsExamined <= 2);
      }
      assert.equal((await claimVerification({ gateway: 'esewa' })).providerReference, rows[1].providerReference);
      assert.equal((await claimVerification({ gateway: 'esewa' })).providerReference, rows[3].providerReference);
      const health = await walletHealth();
      assert.equal(health.pending, 1000);
      assert.equal(health.backlog, 998);
      const oldest = await Attempt.find({ status: old.status }).sort({ createdAt: 1 }).select('createdAt -_id')
        .limit(1).explain('executionStats');
      assert.match(JSON.stringify(oldest.queryPlanner.winningPlan), /status_1_createdAt_1/);
      assert.doesNotMatch(JSON.stringify(oldest.queryPlanner.winningPlan), /"stage":"(SORT|COLLSCAN)"/);
    });

    for (const unavailable of gateways) {
      await scenario(unavailable + ' stalled while the other gateway clears all due attempts', 6, async (_, mock) => {
        const healthy = gateways.find(g => g !== unavailable);
        const blocked = Promise.withResolvers();
        global.fetch = (input, init) => String(input).includes(unavailable) ? blocked.promise : mock.fetch(input, init);
        const stalled = reconcileGateway(unavailable);
        try {
          await reconcileGateway(healthy);
          assert.equal(await Attempt.countDocuments({ gateway: healthy, status: 'succeeded' }), 3);
          assert.equal(await Capture.countDocuments(), 3);
        } finally {
          blocked.resolve(new Response('unavailable', { status: 503 }));
          await stalled;
        }
        assert.equal(await Attempt.countDocuments({ status: 'pending' }), 3);
      });
    }

    await scenario('both providers unavailable for 47 hours, then recover after reconnect', 4, async (_, mock) => {
      await Attempt.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 47 * 3600000) } });
      global.fetch = async () => { throw new Error('offline'); };
      await drain();
      const pending = await Attempt.find({ status: 'pending' });
      assert.equal(pending.length, 4);
      assert.ok(pending.every(a => a.nextCheckAt > new Date() && a.checkCount === 1 && !a.verificationClaimId));
      assert.equal((await walletHealth()).providers.esewa.failures, 2);
      await db.reconnect();
      global.fetch = mock.fetch;
      await due();
      await drain();
      assert.equal(await Capture.countDocuments(), 4);
    });

    await scenario('429 Retry-After survives restart and suppresses callbacks and background requests', 1, async ([row]) => {
      let calls = 0;
      global.fetch = async () => {
        calls++;
        return new Response('', { status: 429, headers: { 'Retry-After': '300' } });
      };
      const start = Date.now();
      await drain();
      assert.ok(+(await Attempt.findById(row._id)).nextCheckAt >= start + 300000);
      await db.reconnect();
      await assert.rejects(reconcilePayment(row._id), { busy: true });
      await due();
      await drain();
      assert.equal(calls, 1);
      assert.equal(await Capture.countDocuments(), 0);
      assert.ok((await walletOps.findOne({ _id: 'khalti' })).pauseUntil > new Date());
    });

    await scenario('process exits during fetch and a fresh process settles the abandoned payment', 1, async ([row]) => {
      async function runChild(mode) {
        const child = fork(new URL('./helpers/walletCrashWorker.js', import.meta.url), [mode], {
          windowsHide: true, execArgv: [], env: { ...process.env, WALLET_KHALTI_CONCURRENCY: '1' },
        });
        const [code] = await once(child, 'exit');
        return code;
      }
      assert.equal(await runChild('crash'), 42);
      assert.ok((await Attempt.findById(row._id)).verificationClaimId);
      assert.equal(await Capture.countDocuments(), 0);
      // Advance both expiring leases without sleeping for a minute.
      await due();
      await walletOps.updateOne({ _id: 'khalti' }, { $set: { 'active.0.until': new Date(0) } });
      assert.equal(await runChild('restart'), 0);
      assert.equal(await Capture.countDocuments(), 1);
      assert.equal((await Attempt.findById(row._id)).status, 'succeeded');
    });

    await scenario('expired lease reclaimed, stale result rejected', 1, async ([row], mock) => {
      const dead = await claimVerification({ gateway: 'khalti' });
      await db.reconnect();
      await drain();
      assert.equal(mock.calls.length, 0);
      await due();
      const next = await claimVerification({ gateway: 'khalti' });
      assert.notEqual(dead.verificationClaimId, next.verificationClaimId);
      await assert.rejects(finalizeVerifiedPayment(row._id, {
        status: 'User canceled', pidx: row.providerReference, totalAmount: 251,
      }, dead.verificationClaimId), /claim lost/);
      await due();
      await drain();
      assert.equal(await Capture.countDocuments(), 1);
      assert.equal(mock.calls.length, 1);
    });

    await scenario('bounded concurrency, sliding rate budget and graceful stop', 8, async (_, mock) => {
      const controller = new AbortController();
      const starts = [];
      process.env.WALLET_KHALTI_RPS = '1';
      process.env.WALLET_KHALTI_CONCURRENCY = '1';
      global.fetch = (...args) => {
        starts.push(performance.now());
        if (starts.length === 2) controller.abort();
        return mock.fetch(...args);
      };
      try {
        await reconcileGateway('khalti', controller.signal);
        assert.equal(starts.length, 2);
        assert.ok(starts[1] - starts[0] >= 900);
        assert.equal(mock.peak(), 1);
        assert.equal(await Capture.countDocuments(), 2);
        assert.equal(await Attempt.countDocuments({ status: 'pending' }), 6);
      } finally {
        delete process.env.WALLET_KHALTI_RPS;
        delete process.env.WALLET_KHALTI_CONCURRENCY;
      }
    });

    await scenario('lookup timeout aborts transport and reschedules without releasing the target', 1, async ([row]) => {
      const activeTarget = 'order:' + row.targetId;
      await Attempt.updateOne({ _id: row._id }, { activeTarget });
      let signal;
      global.fetch = (_url, init) => {
        signal = init.signal;
        return new Promise(() => {});
      };
      await reconcileGateway('khalti');
      const after = await Attempt.findById(row._id);
      assert.ok(signal.aborted);
      assert.equal(after.activeTarget, activeTarget);
      assert.equal(after.status, 'pending');
      assert.ok(after.nextCheckAt > new Date());
      assert.equal(after.verificationClaimId, undefined);
      assert.equal(await Capture.countDocuments(), 0);
    });

    await scenario('duplicate callbacks race reconciliation, client fields cannot decide status', 1, async ([row], mock) => {
      const callback = () => handleKhaltiCallback(
        { query: { pidx: row.providerReference, status: 'Expired', amount: 0 } },
        { set() {}, redirect(code) { assert.equal(code, 303); } });
      await Promise.all([drain(), callback(), callback()]);
      await callback();
      assert.equal(mock.calls.length, 1);
      assert.equal(await Capture.countDocuments(), 1);
      assert.equal((await Attempt.findById(row._id)).status, 'succeeded');
    });

    await scenario('retrying a failed notification leaves the original credit intact', 1, async ([row], mock) => {
      await drain();
      const update = Attempt.updateOne;
      Attempt.updateOne = function (filter, changes, ...args) {
        if (changes.$addToSet?.notificationsSent) throw new Error('notification write unavailable');
        return update.call(this, filter, changes, ...args);
      };
      try { assert.equal(await deliverWalletNotification(row._id), false); }
      finally { Attempt.updateOne = update; }
      assert.equal((await Attempt.findById(row._id)).notificationPending, true);
      await drain();
      assert.equal(await deliverWalletNotification(row._id), true);
      assert.equal(await Capture.countDocuments({ paymentAttempt: row._id }), 1);
      assert.equal(mock.calls.length, 1);
    });

    await scenario('database failure rolls back order and credit, retry settles once', 1, async ([row]) => {
      const create = ActivityLog.create;
      ActivityLog.create = async () => { throw new Error('injected rollback'); };
      try { await assert.rejects(reconcilePayment(row._id), /injected rollback/); }
      finally { ActivityLog.create = create; }
      assert.equal(await Capture.countDocuments(), 0);
      assert.equal((await Order.findById(row.targetId)).paymentStatus, 'pending');
      await due();
      await drain();
      assert.equal(await Capture.countDocuments(), 1);
    });

    await scenario('wrong currency or merchant, foreign hotel and missing initiation response never credit', 4, async rows => {
      const foreign = new mongoose.Types.ObjectId();
      await Order.updateOne({ _id: rows[0].targetId }, { hotel: foreign });
      await Attempt.updateOne({ _id: rows[3]._id }, {
        $unset: { providerReference: 1 }, $set: { initiationStartedAt: new Date(), expiresAt: new Date(0) },
      });
      const lookup = global.fetch;
      global.fetch = async (...args) => {
        const body = await (await lookup(...args)).json();
        if (body.pidx === rows[2].providerReference) body.purchase_order_id = 'unrelated';
        if (body.transaction_uuid) body.currency = 'USD';
        return Response.json(body);
      };
      await drain();
      assert.equal(await Attempt.countDocuments({ status: 'review', notificationPending: true }), 2);
      assert.equal(await Attempt.countDocuments({ status: 'pending' }), 2);
      assert.equal(await Capture.countDocuments(), 0);
      assert.equal(await Order.countDocuments({ hotel: foreign, paymentStatus: 'paid' }), 0);
    });

    await scenario('eSewa missing records stay protected and a mismatched merchant enters review', 2, async ([, row]) => {
      const activeTarget = 'order:' + row.targetId;
      await Attempt.updateOne({ _id: row._id }, { activeTarget, expiresAt: new Date(0) });
      const details = { transaction_uuid: row.providerReference, total_amount: 251, product_code: 'EPAYTEST' };
      global.fetch = async () => Response.json({ ...details, status: 'NOT_FOUND' });
      for (let i = 0; i < 2; i++) {
        const checked = await reconcilePayment(row._id);
        assert.equal(checked.status, 'pending');
        assert.equal(checked.activeTarget, activeTarget);
      }
      global.fetch = async () => Response.json({ ...details, status: 'COMPLETE', product_code: 'WRONG', ref_id: 'test' });
      const review = await reconcilePayment(row._id);
      assert.equal(review.status, 'review');
      assert.equal(review.activeTarget, activeTarget);
      assert.equal(review.notificationPending, true);
      assert.equal(await Capture.countDocuments(), 0);
    });

    await scenario('superadmin warning is shared and throttled', 1, async ([row]) => {
      const role = await Role.create({ name: 'superadmin' });
      await User.updateOne({ _id: row.user }, { role: role._id, isActive: true });
      await Attempt.updateOne({ _id: row._id }, { status: 'review' });
      await Promise.all([monitorWallet(), monitorWallet()]);
      await monitorWallet();
      assert.equal(await Notification.countDocuments({ user: row.user, title: 'Check wallet reconciliation' }), 1);
    });
  });
});
