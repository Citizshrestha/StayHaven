// How much of the money paid for a stay comes back when a guest cancels.
// Each hotel sets its own rule (Hotel Listing → Policies). A booking keeps a
// copy of the rule it was made under (booking.cancellationRule), so a hotel
// changing its rule later never changes what an existing guest gets back.
// CANCELLATION_POLICY is the default for hotels that haven't set one; the
// Terms and FAQ pages show it ({{fullRefundHours}}, {{partRefundPercent}}...).

export const CANCELLATION_POLICY = Object.freeze({
  // Cancelled at least this many hours before check-in: everything back.
  fullRefundHours: 48,
  // Cancelled at least this many hours before check-in: part back.
  partRefundHours: 24,
  partRefundPercent: 50,
});

/**
 * @param {number} paid            money actually received for the stay
 * @param {number} hoursUntilCheckIn
 * @param {boolean} byHotel        the hotel cancelled, so the guest gets it all back
 * @param {object}  rule           the booking's rule (ruleForBooking); default if left out
 * @returns {{ percentage: number, amount: number, policy: string }}
 */
export const refundFor = (paid, hoursUntilCheckIn, byHotel = false, rule = CANCELLATION_POLICY) => {
  const { fullRefundHours, partRefundHours, partRefundPercent } = normalizeRule(rule) || CANCELLATION_POLICY;
  const money = Math.max(0, Number(paid) || 0);
  let percentage = 0;
  let policy;
  if (money <= 0) {
    policy = 'Nothing was paid, so there is nothing to refund';
  } else if (byHotel) {
    percentage = 100;
    policy = 'Full refund (cancelled by the hotel)';
  } else if (hoursUntilCheckIn >= fullRefundHours) {
    percentage = 100;
    policy = `Full refund (cancelled ${fullRefundHours}+ hours before check-in)`;
  } else if (hoursUntilCheckIn >= partRefundHours && partRefundPercent > 0 && partRefundHours < fullRefundHours) {
    percentage = partRefundPercent;
    policy = `${partRefundPercent}% refund (cancelled ${partRefundHours}-${fullRefundHours} hours before check-in)`;
  } else {
    const cutoff = partRefundPercent > 0 && partRefundHours < fullRefundHours ? partRefundHours : fullRefundHours;
    policy = cutoff > 0 ? `No refund (cancelled less than ${cutoff} hours before check-in)` : 'No refund (cancelled after check-in time)';
  }
  return { percentage, amount: Math.round(money * percentage) / 100, policy };
};

/** Money actually received for a booking, which is what a refund is based on. */
export const paidForBooking = (booking) => {
  if (booking?.paymentStatus === 'paid') return Number(booking.totalAmount) || 0;
  if (booking?.paymentStatus === 'partial') return Math.max(0, Number(booking.paidAmount) || 0);
  return 0;
};

export const RULE_LIMITS = Object.freeze({ maxHours: 720 });

/**
 * A usable rule from stored or submitted values, or null when it isn't one:
 * whole hours 0–720, the part-refund window inside the full-refund one,
 * a percentage 0–100.
 */
export const normalizeRule = (rule) => {
  if (!rule || typeof rule !== 'object') return null;
  const blank = (v) => v === '' || v === null || v === undefined;
  if ([rule.fullRefundHours, rule.partRefundHours, rule.partRefundPercent].some(blank)) return null;
  const full = Number(rule.fullRefundHours);
  const part = Number(rule.partRefundHours);
  const pct = Number(rule.partRefundPercent);
  if (![full, part, pct].every(Number.isInteger)) return null;
  if (full < 0 || full > RULE_LIMITS.maxHours || part < 0 || part > full || pct < 0 || pct > 100) return null;
  return { fullRefundHours: full, partRefundHours: part, partRefundPercent: pct };
};

/** The rule a booking is refunded under: its own copy, else its hotel's, else the default. */
export const ruleForBooking = (booking, hotel) =>
  normalizeRule(booking?.cancellationRule)
  || normalizeRule((hotel || booking?.hotel)?.policies?.refund)
  || { ...CANCELLATION_POLICY };

/** The hotel's current rule (for new bookings and its public page). */
export const ruleForHotel = (hotel) => normalizeRule(hotel?.policies?.refund) || { ...CANCELLATION_POLICY };

const hrs = (n) => `${n} hour${n === 1 ? '' : 's'}`;

/** One sentence for guests, e.g. on the confirmation PDF and the hotel's page. */
export const describeRule = (rule) => {
  const { fullRefundHours: full, partRefundHours: part, partRefundPercent: pct } = normalizeRule(rule) || CANCELLATION_POLICY;
  const hasPart = pct > 0 && part < full;
  if (full === 0) return 'Full refund if cancelled any time before check-in.';
  const first = `Full refund if cancelled at least ${hrs(full)} before check-in`;
  if (hasPart && pct === 100) return `${first}.`;
  if (!hasPart) return `${first}; no refund after that.`;
  if (part === 0) return `${first}; ${pct}% refund after that, up to check-in.`;
  return `${first}; ${pct}% refund between ${part} and ${hrs(full)} before; no refund after that.`;
};
