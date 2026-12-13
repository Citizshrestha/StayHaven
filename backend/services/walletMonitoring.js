import { WalletPaymentAttempt as Attempt } from '../models/walletPaymentAttempt.schema.js';
import { notifySuperadmins } from '../controllers/notificationController.js';
import { createLogger } from '../utils/logger.js';
import { gateways, setting, unresolved, walletOps } from './walletVerification.js';

const logger = createLogger('WalletMonitoring');
const started = Date.now();
const previous = new Map();

export async function walletHealth() {
  const filter = { status: { $in: unresolved } };
  const [pending, oldest, backlog, review, states] = await Promise.all([
    Attempt.countDocuments(filter),
    Attempt.findOne(filter).sort({ createdAt: 1 }).select('createdAt -_id').lean(),
    Attempt.countDocuments({ ...filter, nextCheckAt: { $lte: new Date() } }),
    Attempt.countDocuments({ status: 'review' }),
    walletOps.find({ _id: { $in: gateways } }).toArray(),
  ]);
  const providers = {};
  for (const gateway of gateways) {
    const state = states.find(row => row._id === gateway) || {};
    const { requests = 0, failures = 0, durationMs = 0, lastSuccessAt = null } = state;
    providers[gateway] = {
      requests, failures, durationMs, meanLatencyMs: requests ? Math.round(durationMs / requests) : null,
      lastLatencyMs: state.lastLatencyMs, lastLookupAt: state.lastLookupAt, pauseUntil: state.pauseUntil,
      lastSuccessAt, stale: Date.now() - (lastSuccessAt || started) > setting('WARN_STALE_SECONDS', 300) * 1000,
    };
  }
  return { pending, backlog, review, oldestSeconds: oldest ? Math.max(0, Math.floor((Date.now() - oldest.createdAt) / 1000)) : 0, providers };
}

export async function monitorWallet() {
  const health = await walletHealth();
  const warnings = [];
  for (const [key, env, threshold] of [
    ['pending', 'PENDING', 500], ['backlog', 'BACKLOG', 100],
    ['oldestSeconds', 'AGE_SECONDS', 3600], ['review', 'REVIEW', 1],
  ]) {
    if (health[key] >= setting('WARN_' + env, threshold)) warnings.push(key + ' ' + health[key]);
  }
  for (const [gateway, state] of Object.entries(health.providers)) {
    const last = previous.get(gateway);
    previous.set(gateway, state);
    if (state.stale) warnings.push(gateway + ' worker overdue');
    if (state.pauseUntil > new Date()) warnings.push(gateway + ' paused');
    if (!last || state.requests <= last.requests) continue;
    const failures = state.failures - last.failures;
    const latency = Math.round((state.durationMs - last.durationMs) / (state.requests - last.requests));
    if (failures >= setting('WARN_FAILURES', 5)) warnings.push(gateway + ' failures ' + failures);
    if (latency >= setting('WARN_LATENCY_MS', 3000)) warnings.push(gateway + ' mean latency ' + latency + ' ms');
  }
  if (!warnings.length) return;
  const id = { _id: 'alert' };
  await walletOps.updateOne(id, { $setOnInsert: { nextAt: new Date(0) } }, { upsert: true });
  const claimed = await walletOps.updateOne({ ...id, nextAt: { $lte: new Date() } },
    { $set: { nextAt: new Date(Date.now() + setting('ALERT_MINUTES', 30, 1440) * 60000) } });
  if (!claimed.matchedCount) return;
  logger.warn('Wallet reconciliation needs attention', { warnings });
  await notifySuperadmins({
    type: 'system', priority: 'high', title: 'Check wallet reconciliation',
    message: warnings.join(', ') + '. Check wallet health and provider status before taking payment action.',
  });
}
