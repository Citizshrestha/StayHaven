import { PlatformSettings } from '../models/platformSettings.model.js';

// The VAT rate added to room bookings, from platform settings (superadmin →
// System configuration). Cached briefly because every quote reads it.
const TTL_MS = 60 * 1000;
let cached = null;

const schemaDefault = () => new PlatformSettings().bookingTaxRate;

export async function getBookingTaxRate() {
  if (cached && cached.expires > Date.now()) return cached.rate;
  const doc = await PlatformSettings.findById('singleton').select('bookingTaxRate').lean();
  const rate = Number.isFinite(doc?.bookingTaxRate) ? doc.bookingTaxRate : schemaDefault();
  cached = { rate, expires: Date.now() + TTL_MS };
  return rate;
}

export function clearBookingTaxRateCache() {
  cached = null;
}
