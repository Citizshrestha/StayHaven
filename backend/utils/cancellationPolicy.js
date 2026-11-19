// How much of the money paid for a stay comes back when a guest cancels.
// One place for the rule: the cancel endpoints use it, and the Terms and FAQ
// pages show these same numbers ({{fullRefundHours}}, {{partRefundPercent}}...),
// so the published policy can't drift from what the system actually refunds.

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
 * @returns {{ percentage: number, amount: number, policy: string }}
 */
export const refundFor = (paid, hoursUntilCheckIn, byHotel = false) => {
  const { fullRefundHours, partRefundHours, partRefundPercent } = CANCELLATION_POLICY;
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
  } else if (hoursUntilCheckIn >= partRefundHours) {
    percentage = partRefundPercent;
    policy = `${partRefundPercent}% refund (cancelled ${partRefundHours}-${fullRefundHours} hours before check-in)`;
  } else {
    policy = `No refund (cancelled less than ${partRefundHours} hours before check-in)`;
  }
  return { percentage, amount: Math.round(money * percentage) / 100, policy };
};

/** Money actually received for a booking, which is what a refund is based on. */
export const paidForBooking = (booking) => {
  if (booking?.paymentStatus === 'paid') return Number(booking.totalAmount) || 0;
  if (booking?.paymentStatus === 'partial') return Math.max(0, Number(booking.paidAmount) || 0);
  return 0;
};
