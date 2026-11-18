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

// Nights x room rate, minus any member discount, plus VAT (rounded to whole
// rupees). The discount comes off the room price before VAT, so tax is charged
// on what the guest actually pays for the room. The rate comes from platform
// settings (services/bookingTax.js) and the result is stored once on the
// booking, so a later rate or membership change never alters an existing booking.
//
// subtotalPaisa is the room charge AFTER the discount, so subtotal + tax = total
// still holds everywhere it is checked (invoices, bank transfers, stay changes).
// listPricePaisa and discountPaisa only record how the discount was reached.
export function bookingQuote(price, nights, taxRate, discountPercent = 0) {
  const rate = Number(taxRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 50) throw new AppError('Booking tax rate is not configured', 500);
  const discount = Number(discountPercent);
  if (!Number.isFinite(discount) || discount < 0 || discount > 50) throw new AppError('Member discount is not valid', 500);
  if (!Number.isInteger(nights) || nights < 1) throw new AppError('A stay must be at least one night', 400);
  const listPricePaisa = toPaisa(price) * nights;
  if (!Number.isSafeInteger(listPricePaisa)) throw new AppError('Invalid booking total', 400);
  const discountPaisa = Math.round(listPricePaisa * discount / 100 / 100) * 100;
  const subtotalPaisa = listPricePaisa - discountPaisa;
  const taxPaisa = Math.round(subtotalPaisa * rate / 100 / 100) * 100;
  const quote = { subtotalPaisa, taxPaisa, totalPaisa: subtotalPaisa + taxPaisa, taxRate: rate };
  // Only quotes that actually carry a discount record how it was reached.
  return discountPaisa > 0 ? { ...quote, listPricePaisa, discountPaisa, discountPercent: discount } : quote;
}
