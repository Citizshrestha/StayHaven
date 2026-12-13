// Disposable child for the restart test. Only accept our local test replica set.
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

assert.equal(process.env.NODE_ENV, 'test');
assert.match(process.env.MONGODB_URI, /^mongodb:\/\/127\.0\.0\.1:\d+\/wallet_integration_[0-9a-f]+\?/);
await mongoose.connect(process.env.MONGODB_URI);
const { reconcileGateway } = await import('../../services/walletReconciliation.js');
global.fetch = async (url, init) => {
  assert.ok(String(url).endsWith('/epayment/lookup/'));
  if (process.argv[2] === 'crash') process.exit(42);
  const { pidx } = JSON.parse(init.body);
  return Response.json({ pidx, status: 'Completed', transaction_id: pidx, total_amount: 25100, fee: 0, refunded: false });
};
await reconcileGateway('khalti');
await mongoose.disconnect();
