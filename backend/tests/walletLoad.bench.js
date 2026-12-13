// Run manually with node backend/tests/walletLoad.bench.js on each revision.
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

await withEphemeralWalletDatabase(async () => {
  const { measureQueue } = await import('./helpers/walletLoad.js');
  const { reconcileWalletBatch } = await import('../services/walletReconciliation.js');
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  // Match the original batch of 20 including the same notification and hold sweeps.
  await measureQueue(1000, 100, () => reconcileWalletBatch({ perGateway: 10 }));
});
