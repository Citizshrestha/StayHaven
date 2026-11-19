// A short, readable booking reference for screens and receipts.
// "BK-fa384398-41ab-4896-b2ab-581f4240ae40" → "BK-FA384398"; a bare database id
// → "BK-" + its last 8 characters. Anything else (e.g. a confirmation code) is
// shown as it is. Search keeps using the full value.
export function bookingRef(value) {
  const raw = value && typeof value === 'object'
    ? (value.bookingId || value.confirmationCode || value.id || value._id || '')
    : (value || '');
  const s = String(raw).trim().replace(/^#/, '');
  const uuid = /^BK-([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(s);
  if (uuid) return `BK-${uuid[1].toUpperCase()}`;
  if (/^[0-9a-f]{24}$/i.test(s)) return `BK-${s.slice(-8).toUpperCase()}`;
  return s;
}
