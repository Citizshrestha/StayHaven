import { AppError } from '../middleware/errorHandler.js';

export function toPaisa(value, allowZero = false) {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      !/^\d+(?:\.\d{1,2})?$/.test(String(value))) {
    throw new AppError('Amount must be a finite NPR amount with at most two decimal places', 400);
  }
  const [rupees, fraction = ''] = String(value).split('.');
  const result = Number(rupees) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(result) || result < (allowZero ? 0 : 1)) throw new AppError('Invalid payment amount', 400);
  return result;
}

// Nights x room rate plus VAT (rounded to whole rupees). The rate comes from
// platform settings (services/bookingTax.js) and the result is stored once on
// the booking, so a later rate change never alters an existing booking.
export function bookingQuote(price, nights, taxRate) {
  const rate = Number(taxRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 50) throw new AppError('Booking tax rate is not configured', 500);
  if (!Number.isInteger(nights) || nights < 1) throw new AppError('A stay must be at least one night', 400);
  const subtotalPaisa = toPaisa(price) * nights;
  if (!Number.isSafeInteger(subtotalPaisa)) throw new AppError('Invalid booking total', 400);
  const taxPaisa = Math.round(subtotalPaisa * rate / 100 / 100) * 100;
  return { subtotalPaisa, taxPaisa, totalPaisa: subtotalPaisa + taxPaisa, taxRate: rate };
}
