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

// The dates and guests last chosen for a hotel, so coming back to it (after an
// unfinished payment, or from another page) does not mean choosing them again.
const stayKey = (hotelId) => `stayChoice:${hotelId}`;

export const readStayChoice = (hotelId, storage = globalThis.sessionStorage) => {
  if (!hotelId) return null;
  try {
    const saved = JSON.parse(storage?.getItem?.(stayKey(hotelId)) || 'null');
    if (!saved || typeof saved.checkIn !== 'string' || typeof saved.checkOut !== 'string') return null;
    return saved;
  } catch {
    return null;
  }
};

export const saveStayChoice = (hotelId, choice, storage = globalThis.sessionStorage) => {
  if (!hotelId) return;
  try {
    storage?.setItem?.(stayKey(hotelId), JSON.stringify(choice));
  } catch {
    /* ignore storage errors */
  }
};
