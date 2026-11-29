// A hotel's cancellation rule, as the server applies it
// (backend/utils/cancellationPolicy.js). Each hotel sets its own in
// Hotel Listing → Policies; a booking keeps the rule it was made under.

export const DEFAULT_RULE = Object.freeze({ fullRefundHours: 48, partRefundHours: 24, partRefundPercent: 50 });

/** A usable rule, or null. */
export const normalizeRule = (rule) => {
  if (!rule || typeof rule !== 'object') return null;
  const blank = (v) => v === '' || v === null || v === undefined;
  if ([rule.fullRefundHours, rule.partRefundHours, rule.partRefundPercent].some(blank)) return null;
  const full = Number(rule.fullRefundHours);
  const part = Number(rule.partRefundHours);
  const pct = Number(rule.partRefundPercent);
  if (![full, part, pct].every(Number.isInteger)) return null;
  if (full < 0 || full > 720 || part < 0 || part > full || pct < 0 || pct > 100) return null;
  return { fullRefundHours: full, partRefundHours: part, partRefundPercent: pct };
};

/** True when there is a part-refund window between the two cut-offs. */
export const hasPartRefund = ({ fullRefundHours: full, partRefundHours: part, partRefundPercent: pct }) =>
  pct > 0 && part < full;

const hrs = (n) => `${n} hour${n === 1 ? '' : 's'}`;

/** One sentence for guests (same wording as the server's describeRule). */
export const describeRule = (rule) => {
  const r = normalizeRule(rule) || DEFAULT_RULE;
  const { fullRefundHours: full, partRefundHours: part, partRefundPercent: pct } = r;
  if (full === 0) return 'Full refund if cancelled any time before check-in.';
  const first = `Full refund if cancelled at least ${hrs(full)} before check-in`;
  if (!hasPartRefund(r)) return `${first}; no refund after that.`;
  if (pct === 100) return `${first}.`;
  if (part === 0) return `${first}; ${pct}% refund after that, up to check-in.`;
  return `${first}; ${pct}% refund between ${part} and ${hrs(full)} before; no refund after that.`;
};
