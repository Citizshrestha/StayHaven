// Shared anonymous-guest session identity & persistence for the QR ordering flow.
// Stored in both localStorage and a persistent SameSite=Lax cookie so it survives
// closing browser tabs or swiping the installed PWA away from Android/iOS recents.
import { GUEST_SESSION_EVENT } from '../../../core/utils/guestSessionEvent';

const SESSION_KEY = 'guestSessionId';
const SESSION_COOKIE = 'stayhaven_guest_sid';
const SESSION_COOKIE_MAX_AGE = 12 * 60 * 60; // 12 hours

const ACTIVE_VISIT_KEY = 'stayhaven_active_qr_visit';
const ACTIVE_VISIT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const QR_CART_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const RESUME_PAUSED_KEY = 'stayhaven_qr_resume_paused';

const generateSecureId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Secure random generation is unavailable in this browser context');
};

const readCookie = (name) => {
  if (typeof document === 'undefined') return '';
  const prefix = `${name}=`;
  const parts = String(document.cookie || '').split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try { return decodeURIComponent(trimmed.slice(prefix.length)); } catch { return ''; }
    }
  }
  return '';
};

const writeCookie = (name, value, maxAgeSeconds) => {
  if (typeof document === 'undefined') return;
  try {
    const secure = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${maxAgeSeconds}; Path=/; SameSite=Lax${secure}`;
  } catch {
    // cookie storage unavailable
  }
};

/** Read an existing QR guestSessionId without creating one (used on public pages). */
export const readGuestSessionId = () => {
  let id = '';
  try { id = localStorage.getItem(SESSION_KEY) || ''; } catch { /* ignore */ }
  if (!id) id = readCookie(SESSION_COOKIE);
  if (id && /^GUEST-[A-Za-z0-9_-]{8,90}$/.test(id)) {
    try { localStorage.setItem(SESSION_KEY, id); } catch { /* ignore */ }
    writeCookie(SESSION_COOKIE, id, SESSION_COOKIE_MAX_AGE);
    return id;
  }
  return '';
};

// The QR pages load lazily, after SocketProvider has already looked for an
// identity and found none; without this event a first-time guest saw no live
// order updates until they refreshed.

export const getOrCreateGuestSessionId = () => {
  let hadStored = false;
  try { hadStored = Boolean(localStorage.getItem(SESSION_KEY)); } catch { /* ignore */ }
  let sessionId = readGuestSessionId();
  if (!sessionId) {
    sessionId = `GUEST-${generateSecureId()}`;
  }
  try { localStorage.setItem(SESSION_KEY, sessionId); } catch { /* ignore */ }
  writeCookie(SESSION_COOKIE, sessionId, SESSION_COOKIE_MAX_AGE);
  // Called while a page renders: tell the provider after this render is done.
  if (!hadStored && typeof window !== 'undefined') {
    setTimeout(() => window.dispatchEvent(new Event(GUEST_SESSION_EVENT)), 0);
  }
  return sessionId;
};

// Idempotency keys are per-submission (one per order attempt), unlike the
// session id which is stable for the guest's whole visit.
export const generateIdempotencyKey = () => `idem-${generateSecureId()}`;

// Active QR visit pointer so reopening StayHaven after closing the app/tab brings back the live order.
export const saveActiveQrVisit = (visit) => {
  if (!visit?.route) return;
  try {
    localStorage.setItem(ACTIVE_VISIT_KEY, JSON.stringify({ ...visit, savedAt: Date.now() }));
  } catch {
    // storage unavailable
  }
};

export const readActiveQrVisit = () => {
  try {
    const raw = localStorage.getItem(ACTIVE_VISIT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.route || !parsed?.savedAt || Date.now() - parsed.savedAt > ACTIVE_VISIT_TTL_MS) {
      localStorage.removeItem(ACTIVE_VISIT_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export const clearActiveQrVisit = () => {
  try { localStorage.removeItem(ACTIVE_VISIT_KEY); } catch { /* ignore */ }
};

// Session-scoped flag: if the user deliberately taps "Browse StayHaven", don't bounce
// them back during this tab/app run, while still showing the floating live-order bar.
// Swiping the PWA closed resets sessionStorage, so reopening resumes their active order.
export const pauseQrAutoResume = () => {
  try { sessionStorage.setItem(RESUME_PAUSED_KEY, '1'); } catch { /* ignore */ }
};
export const clearQrAutoResumePause = () => {
  try { sessionStorage.removeItem(RESUME_PAUSED_KEY); } catch { /* ignore */ }
};
export const isQrAutoResumePaused = () => {
  try { return sessionStorage.getItem(RESUME_PAUSED_KEY) === '1'; } catch { return false; }
};

// Persistent QR cart with a 2-hour TTL in localStorage (survives accidental app closes).
export const readQrCart = (key) => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items) && Date.now() - (parsed.savedAt || 0) <= QR_CART_TTL_MS) {
      return parsed.items;
    }
    localStorage.removeItem(key);
    return [];
  } catch {
    return [];
  }
};

export const writeQrCart = (key, items) => {
  try {
    if (!Array.isArray(items) || items.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ items, savedAt: Date.now() }));
  } catch {
    // storage unavailable
  }
};

// The name the guest typed last time on this phone, so they don't type it again.
const NAME_KEY = 'guestName';
export const rememberedGuestName = () => {
  try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; }
};
export const rememberGuestName = (name) => {
  try {
    const clean = String(name || '').trim().slice(0, 60);
    if (clean) localStorage.setItem(NAME_KEY, clean);
  } catch {
    // storage unavailable: nothing to remember
  }
};
