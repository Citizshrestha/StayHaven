/**
 * Which ways to pay a guest sees. A method the hotel doesn't take is left out
 * altogether (instead of a greyed-out card saying "Not offered"), so a hotel
 * that only has QR codes shows its QR codes straight away.
 *
 * availability: { [methodId]: 'yes' | 'no' | 'loading' | 'error' }, in the
 * order the methods should appear.
 *
 * Returns
 *   ids     the methods to list (ones still loading or failed stay visible)
 *   selected  the requested method if usable, otherwise the first usable one
 *   single  the one method to open directly, when it is the only one and
 *           nothing else is still loading; otherwise null
 *   none    true when everything has loaded and the hotel takes no payment
 */
export function paymentChoices(availability, requested) {
  const entries = Object.entries(availability || {});
  const ids = entries.filter(([, state]) => state !== 'no').map(([id]) => id);
  const settled = entries.every(([, state]) => state === 'yes' || state === 'no');
  const usable = entries.filter(([, state]) => state === 'yes').map(([id]) => id);
  return {
    ids,
    selected: usable.includes(requested) ? requested : usable[0] ?? null,
    single: settled && usable.length === 1 ? usable[0] : null,
    none: settled && usable.length === 0,
  };
}

// What to call paying the hotel directly, from what it has set up.
export function directMethodCopy({ account, qrs } = {}) {
  const hasQr = Array.isArray(qrs) && qrs.length > 0;
  if (hasQr && !account) {
    return { name: 'Scan the hotel’s QR', description: 'Pay from your own app, then enter the transaction ID. The hotel confirms it.' };
  }
  if (account && !hasQr) {
    return { name: 'Bank transfer', description: 'Transfer to the hotel’s account, then enter the reference. The hotel confirms it.' };
  }
  return { name: 'Bank transfer or QR', description: 'Pay the hotel directly; the hotel confirms it within 24-48 hours.' };
}

// The usual mapping from the direct-payment hook's status.
export const directAvailability = (status) => (
  status === 'ready' ? 'yes' : status === 'off' ? 'no' : status === 'error' ? 'error' : 'loading'
);

// A payment screenshot the guest picked: refused here before uploading if the
// server would refuse it anyway.
const PROOF_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const proofProblem = (file) => {
  if (!file) return 'Choose a screenshot';
  if (!PROOF_TYPES.includes(file.type)) return 'Use a JPEG, PNG or WEBP image';
  if (file.size > PROOF_MAX_BYTES) return 'The screenshot must be 5 MB or smaller';
  return null;
};
