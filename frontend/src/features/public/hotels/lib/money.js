import { DEFAULT_RULE, hasPartRefund, normalizeRule } from '../../../../shared/utils/cancellationRule.js';
// Money + stay maths for the public booking flow.
//
// The server is the source of truth for what a guest is charged
// (backend/utils/paymentMoney.js: nights x room rate, plus VAT rounded to whole rupees). The VAT
// rate comes from the hotel response (`bookingTaxRate`). These helpers only PREVIEW that quote
// while the guest is choosing dates; the booking and payment screens use the amount the server returns.

/** Rs. 1,234 (or Rs. 1,234.50): the one money format used across the site. */
export const formatRs = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 'Rs. 0';
  return `Rs. ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
};

/** Local calendar date as YYYY-MM-DD (toISOString() would give the UTC date, which is "yesterday" early in the day in Nepal). */
export const toLocalISODate = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whole nights between two YYYY-MM-DD strings, or 0 when the range is empty/invalid. */
export const nightsBetween = (checkIn, checkOut) => {
  if (!checkIn || !checkOut) return 0;
  const start = new Date(checkIn);
  const end = new Date(checkOut);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return 0;
  return Math.ceil((end - start) / MS_PER_DAY);
};

/**
 * Mirror of the server's bookingQuote(): same rounding, so the preview equals the charge.
 * `taxRatePercent` is the hotel response's bookingTaxRate. Without it, `taxKnown` is false and
 * the caller shows the room subtotal only. `discountPercent` is the signed-in member's plan
 * discount: it comes off the room price BEFORE VAT, and `subtotal` is the price after it
 * (the same figure the server stores), with `listPrice` and `discount` showing how it was reached.
 */
export const quoteStay = (pricePerNight, nights, taxRatePercent, discountPercent = 0) => {
  const price = Number(pricePerNight);
  const rate = Number(taxRatePercent);
  const taxKnown = taxRatePercent !== null && taxRatePercent !== undefined && Number.isFinite(rate) && rate >= 0;
  const percent = Number(discountPercent);
  const validPercent = Number.isFinite(percent) && percent > 0 && percent <= 50 ? percent : 0;
  if (!Number.isFinite(price) || price <= 0 || nights <= 0) return { nights: 0, listPrice: 0, discount: 0, discountPercent: 0, subtotal: 0, taxes: 0, total: 0, taxRate: taxKnown ? rate : null, taxKnown };
  const listPaisa = Math.round(price * 100) * nights;
  const discountPaisa = Math.round((listPaisa * validPercent) / 100 / 100) * 100;
  const subtotalPaisa = listPaisa - discountPaisa;
  const taxPaisa = taxKnown ? Math.round((subtotalPaisa * rate) / 100 / 100) * 100 : 0;
  return {
    nights, listPrice: listPaisa / 100, discount: discountPaisa / 100, discountPercent: discountPaisa > 0 ? validPercent : 0,
    subtotal: subtotalPaisa / 100, taxes: taxPaisa / 100, total: (subtotalPaisa + taxPaisa) / 100,
    taxRate: taxKnown ? rate : null, taxKnown,
  };
};

/**
 * What cancelling would cost under the hotel's rule (the same tiers the server
 * applies in cancelBooking()). Without a rule, the StayHaven default:
 * 100% back 48h+ before check-in, 50% back 24-48h before, nothing inside 24h.
 */
export const cancellationNote = (checkIn, now = new Date(), rule = DEFAULT_RULE) => {
  const r = normalizeRule(rule) || DEFAULT_RULE;
  const { fullRefundHours: full, partRefundHours: part, partRefundPercent: pct } = r;
  const general = full === 0 ? 'Free cancellation until check-in' : `Free cancellation up to ${full} hours before check-in`;
  if (!checkIn) return general;
  const start = new Date(checkIn);
  if (Number.isNaN(start.getTime())) return general;
  const hours = (start - now) / (60 * 60 * 1000);
  if (hours >= full) {
    const until = new Date(start.getTime() - full * 60 * 60 * 1000);
    return `Free cancellation until ${until.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  if (hasPartRefund(r) && hours >= part) {
    return `${pct}% refund if cancelled now (${part}-${full} hours before check-in)`;
  }
  return `Not refundable inside ${hasPartRefund(r) ? part : full} hours of check-in`;
};
