import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WalletPaymentAttempt as Attempt } from '../models/walletPaymentAttempt.schema.js';
import { MembershipPurchase } from '../models/membershipPurchase.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('WalletVerification');
export const gateways = ['khalti', 'esewa'];
export const unresolved = ['initiated', 'pending'];
export const reviewAfter = 48 * 3600000;
export const unconfirmed = 'verification_unresolved_after_48h';
export const leaseMs = 60000;

export function setting(key, fallback, max = 1000000) {
  const value = Number(process.env['WALLET_' + key]);
  return Number.isSafeInteger(value) && value > 0 && value <= max ? value : fallback;
}

export const concurrency = gateway => setting(gateway.toUpperCase() + '_CONCURRENCY', 2, 10);
export const dueFilter = gateway => ({ gateway, status: { $in: unresolved }, nextCheckAt: { $lte: new Date() } });
export const dueOrder = { nextCheckAt: 1, _id: 1 };

export async function claimVerification({ gateway, id }) {
  const verificationClaimId = randomUUID();
  const filter = id
    ? { _id: id, status: { $in: unresolved }, $or: [{ verificationClaimId: null }, { nextCheckAt: { $lte: new Date() } }] }
    : dueFilter(gateway);
  return Attempt.findOneAndUpdate(filter, {
    $set: { verificationClaimId, nextCheckAt: new Date(Date.now() + leaseMs) },
  }, { sort: dueOrder, returnDocument: 'after' });
}

export function owned(id, claimId) {
  return {
    _id: id, status: { $in: unresolved }, verificationClaimId: claimId ?? null,
    ...(claimId && { nextCheckAt: { $gt: new Date() } }),
  };
}

export function nextCheck(attempt) {
  const ceiling = Math.min(15 * 60000, 120000 * 2 ** Math.min(4, attempt.checkCount || 0));
  return new Date(Math.min(+attempt.createdAt + reviewAfter, Date.now() + ceiling * (.5 + Math.random() / 2)));
}

// Also used in the financial transaction for ambiguous and conflicting lookups.
export async function markReview(attempt, reason, session) {
  attempt.status = 'review';
  attempt.reviewReason = reason;
  attempt.notificationPending = true;
  attempt.nextCheckAt = undefined;
  attempt.verificationClaimId = undefined;
  if (attempt.targetType === 'membership') {
    await MembershipPurchase.updateOne(
      { _id: attempt.targetId, paymentAttempt: attempt._id, status: 'pending_payment' },
      { $set: { status: 'review', reviewReason: reason, paymentReference: attempt.providerReference } },
      { session },
    );
  }
  return attempt.save({ session });
}

export async function reviewClaim(id, claimId, reason) {
  return mongoose.connection.transaction(async session => {
    const attempt = await Attempt.findOne(owned(id, claimId)).session(session);
    if (!attempt) return null;
    return markReview(attempt, reason, session);
  });
}

// Two small documents share lookup budgets across replicas and HTTP callbacks.
// Expire slots on the next admission, even if the previous process died.
export const walletOps = mongoose.connection.collection('walletoperations');

async function reserve(gateway, token) {
  const quota = setting(gateway.toUpperCase() + '_RPS', 10, 100);
  const active = { $filter: { input: { $ifNull: ['$active', []] }, cond: { $gt: ['$$this.until', '$$NOW'] } } };
  const starts = { $filter: { input: { $ifNull: ['$starts', []] }, cond: { $gt: ['$$this', { $subtract: ['$$NOW', 1000] }] } } };
  for (let i = 0; i < 3; i++) {
    const result = await walletOps.updateOne({
      _id: gateway,
      $expr: { $and: [
        { $lt: [{ $size: active }, concurrency(gateway)] },
        { $lt: [{ $size: starts }, quota] },
        { $lte: [{ $ifNull: ['$pauseUntil', new Date(0)] }, '$$NOW'] },
      ] },
    }, [{ $set: {
      active: { $concatArrays: [active, [{ token, until: { $add: ['$$NOW', leaseMs] } }]] },
      starts: { $concatArrays: [starts, ['$$NOW']] },
    } }]);
    if (result.matchedCount) return;
    const state = await walletOps.findOne({ _id: gateway });
    if (!state) {
      await walletOps.updateOne({ _id: gateway }, { $setOnInsert: { starts: [] } }, { upsert: true });
      continue;
    }
    if (state.pauseUntil > new Date()) {
      throw Object.assign(new AppError('Wallet verification deferred', 503), {
        busy: true, retryAfterMs: state.pauseUntil - Date.now(),
      });
    }
    if (i < 2) await delay(Math.min(1005, Math.max(25, 1005 + Number(state.starts?.[0] || 0) - Date.now())));
  }
  throw Object.assign(new AppError('Wallet verification deferred', 503), { busy: true });
}

export async function lookupWithLimit(attempt, lookup) {
  const { gateway, verificationClaimId: token } = attempt;
  await reserve(gateway, token);
  const start = performance.now();
  let failure;
  try {
    return await lookup();
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const ms = Math.round(performance.now() - start);
    const pause = failure?.retryAfterMs;
    await walletOps.updateOne({ _id: gateway }, {
      $pull: { active: { token } },
      $inc: { requests: 1, failures: failure ? 1 : 0, durationMs: ms },
      $set: { lastLatencyMs: ms, lastLookupAt: new Date() },
      ...(pause && { $max: { pauseUntil: new Date(Date.now() + pause) } }),
    }).catch(() => logger.warn('Wallet lookup metrics unavailable', { gateway }));
  }
}
