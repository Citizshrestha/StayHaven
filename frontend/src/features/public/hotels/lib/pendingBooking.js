/**
 * Reads an in-progress booking started before a sign-in redirect, matching
 * only the current hotel. Checks router navigation state (`resumeBooking`,
 * set by `finishSignIn`) first, then falls back to `sessionStorage`.
 */
export const readPendingBooking = (hotelId, resumeBooking = null, storage = globalThis.sessionStorage) => {
  if (!hotelId) return null;
  const targetId = String(hotelId);

  if (resumeBooking && typeof resumeBooking === 'object' && String(resumeBooking.hotelId) === targetId) {
    return resumeBooking;
  }

  try {
    const raw = storage?.getItem?.('pendingBooking');
    if (!raw) return null;
    const pending = JSON.parse(raw);
    if (!pending || String(pending.hotelId) !== targetId) return null;
    return pending;
  } catch {
    return null;
  }
};

export const clearPendingBooking = (storage = globalThis.sessionStorage) => {
  try {
    storage?.removeItem?.('pendingBooking');
  } catch {
    /* ignore storage errors */
  }
};
