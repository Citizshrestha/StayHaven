import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { TaxInvoice } from '../models/taxInvoice.schema.js';

// The old partial unique index treats all non-booking sales as one null booking.
// Keep it until both replacement constraints are installed successfully.
export async function upgradeInvoiceIndexes(collection) {
  for (const field of ['booking', 'diningSession']) {
    await collection.createIndex({ [field]: 1 }, {
      name: 'issued_' + field, unique: true,
      partialFilterExpression: { status: 'issued', [field]: { $type: 'objectId' } },
    });
  }
  const old = (await collection.indexes()).find((index) => index.name === 'booking_1');
  if (!old) return;
  if (!old.unique || old.key.booking !== 1 || Object.keys(old.key).length !== 1 ||
      old.partialFilterExpression?.status !== 'issued' || Object.keys(old.partialFilterExpression).length !== 1) {
    throw new Error('Unexpected booking_1 definition. Inspect it before continuing.');
  }
  await collection.dropIndex(old.name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.env.INVOICE_MIGRATION_URI || !process.env.INVOICE_MIGRATION_DB) {
      throw new Error('Supply INVOICE_MIGRATION_URI and INVOICE_MIGRATION_DB for the intended database.');
    }
    await mongoose.connect(process.env.INVOICE_MIGRATION_URI, {
      dbName: process.env.INVOICE_MIGRATION_DB, autoIndex: false, autoCreate: false,
    });
    await upgradeInvoiceIndexes(TaxInvoice.collection);
    console.log('Invoice source indexes ready.');
  } finally {
    await mongoose.disconnect();
  }
}
