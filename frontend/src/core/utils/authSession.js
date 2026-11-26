/**
 * Persistent 24-hour browser session helpers for Staff and Guest portals.
 *
 * Both portals persist in `localStorage` under strictly separate keys so:
 *  - Closing Chrome, opening a new tab, or restarting the device keeps users
 *    signed in for 24 hours (like social apps) without extra login prompts.
 *  - Staff and Guest sessions never collide or overwrite each other.
 *  - Explicit Logout immediately clears the active portal's keys and prevents
 *    auto-revival, while leaving the other portal and user preferences intact.
 */

export const SESSION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

export const STAFF_STORAGE_KEYS = Object.freeze([
  "staffAccessToken",
  "staffUser",
  "staffUserId",
  "staffRole",
  "activeProperty",
  "staffSessionExpiresAt",
]);

export const GUEST_STORAGE_KEYS = Object.freeze([
  "accessToken",
  "userId",
  "email",
  "username",
  "fullname",
  "role",
  "userRole",
  "profilePicture",
  "signupUserId",
  "guestToken",
  "guestSessionExpiresAt",
]);

const safeGet = (storage, key) => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const safeSet = (storage, key, value) => {
  try {
    storage.setItem(key, value);
  } catch {
    // Storage quota or private mode
  }
};

const safeRemove = (storage, key) => {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
};

export const tokenExpiresAt = (token) => {
  if (typeof token !== "string") return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    return Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
};

// One-time seamless migration for tabs that signed in before staff sessions
// moved from sessionStorage to persistent localStorage.
export const migrateLegacyStaffSession = () => {
  if (typeof window === "undefined") return;
  const existing = safeGet(localStorage, "staffAccessToken");
  if (existing) return;
  const legacyToken = safeGet(sessionStorage, "staffAccessToken");
  if (!legacyToken) return;

  for (const key of ["staffAccessToken", "staffUser", "staffUserId", "staffRole", "activeProperty"]) {
    const val = safeGet(sessionStorage, key);
    if (val !== null) {
      safeSet(localStorage, key, val);
      safeRemove(sessionStorage, key);
    }
  }
  const exp = tokenExpiresAt(legacyToken);
  const expiresAt = exp && exp > Date.now()
    ? Math.max(exp, Date.now() + SESSION_DURATION_MS)
    : Date.now() + SESSION_DURATION_MS;
  safeSet(localStorage, "staffSessionExpiresAt", String(expiresAt));
};

const isMarkedExpired = (expiresKey) => {
  const raw = safeGet(localStorage, expiresKey);
  if (!raw) return false;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && Date.now() >= parsed;
};

/* ───────────────────────────────────────────────────────────────────────────
 * Staff session (persistent 24h in localStorage)
 * ─────────────────────────────────────────────────────────────────────────── */

export const touchStaffSessionExpiry = () => {
  safeSet(localStorage, "staffSessionExpiresAt", String(Date.now() + SESSION_DURATION_MS));
};

export const clearStaffSession = () => {
  for (const key of STAFF_STORAGE_KEYS) {
    safeRemove(localStorage, key);
    safeRemove(sessionStorage, key);
  }
  safeRemove(localStorage, "restaurant_orders");
};

export const storeStaffSession = (data) => {
  if (!data?.success || !data.user) return;
  // Clean up any legacy tab-only keys so localStorage is the single source of truth
  for (const key of STAFF_STORAGE_KEYS) safeRemove(sessionStorage, key);

  if (data.accessToken) safeSet(localStorage, "staffAccessToken", data.accessToken);
  if (data.user._id) safeSet(localStorage, "staffUserId", data.user._id);
  safeSet(localStorage, "staffUser", JSON.stringify(data.user));
  if (data.user.role) safeSet(localStorage, "staffRole", data.user.role);
  if (data.user.activeProperty) {
    safeSet(localStorage, "activeProperty", JSON.stringify(data.user.activeProperty));
  } else {
    safeRemove(localStorage, "activeProperty");
  }
  touchStaffSessionExpiry();
};

export const updateStoredStaffUser = (userData) => {
  if (!userData) return;
  safeSet(localStorage, "staffUser", JSON.stringify(userData));
  if (userData._id) safeSet(localStorage, "staffUserId", userData._id);
  if (userData.role) safeSet(localStorage, "staffRole", userData.role);
  if (userData.activeProperty) {
    safeSet(localStorage, "activeProperty", JSON.stringify(userData.activeProperty));
  }
  if (!safeGet(localStorage, "staffSessionExpiresAt")) {
    touchStaffSessionExpiry();
  }
};

export const setActiveProperty = (property) => {
  safeRemove(sessionStorage, "activeProperty");
  if (property) {
    safeSet(localStorage, "activeProperty", JSON.stringify(property));
  } else {
    safeRemove(localStorage, "activeProperty");
  }
};

export const getStaffAccessToken = () => {
  migrateLegacyStaffSession();
  if (isMarkedExpired("staffSessionExpiresAt")) {
    clearStaffSession();
    return null;
  }
  return safeGet(localStorage, "staffAccessToken");
};

export const getStaffUser = () => {
  migrateLegacyStaffSession();
  if (isMarkedExpired("staffSessionExpiresAt")) {
    clearStaffSession();
    return null;
  }
  const raw = safeGet(localStorage, "staffUser");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    clearStaffSession();
    return null;
  }
};

export const getStaffRole = () => {
  migrateLegacyStaffSession();
  if (isMarkedExpired("staffSessionExpiresAt")) {
    clearStaffSession();
    return null;
  }
  return safeGet(localStorage, "staffRole");
};

export const getActiveProperty = () => {
  migrateLegacyStaffSession();
  if (isMarkedExpired("staffSessionExpiresAt")) {
    clearStaffSession();
    return null;
  }
  const raw = safeGet(localStorage, "activeProperty");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const cleaned = raw.replace(/"/g, "").trim();
    return cleaned || null;
  }
};

export const getActiveHotelId = () => {
  const active = getActiveProperty();
  if (typeof active === "string" && active) return active;
  if (active && typeof active === "object" && (active._id || active.id)) {
    return String(active._id || active.id);
  }
  const user = getStaffUser();
  const fromUser = user?.activeProperty || user?.assignedProperties?.[0];
  if (typeof fromUser === "string" && fromUser) return fromUser;
  if (fromUser && typeof fromUser === "object" && (fromUser._id || fromUser.id)) {
    return String(fromUser._id || fromUser.id);
  }
  return null;
};

export const isStaffSessionValid = () => Boolean(getStaffAccessToken() && getStaffUser());

/* ───────────────────────────────────────────────────────────────────────────
 * Guest session (persistent 24h in localStorage)
 * ─────────────────────────────────────────────────────────────────────────── */

export const touchGuestSessionExpiry = () => {
  safeSet(localStorage, "guestSessionExpiresAt", String(Date.now() + SESSION_DURATION_MS));
};

export const clearGuestSession = () => {
  for (const key of GUEST_STORAGE_KEYS) {
    safeRemove(localStorage, key);
  }
};

export const storeGuestSession = (data) => {
  const token = data?.accessToken || data?.tokens?.accessToken;
  if (!token) return;
  const user = data?.user || data;
  const userId = user?._id || user?.id;

  safeSet(localStorage, "accessToken", token);
  if (userId) safeSet(localStorage, "userId", userId);
  if (user?.email) safeSet(localStorage, "email", user.email);
  if (user?.username) safeSet(localStorage, "username", user.username);
  if (user?.fullname) safeSet(localStorage, "fullname", user.fullname);
  safeSet(localStorage, "role", user?.role || data?.role || "guest");
  if (user?.profilePicture) safeSet(localStorage, "profilePicture", user.profilePicture);
  touchGuestSessionExpiry();
};

export const getGuestAccessToken = () => {
  if (isMarkedExpired("guestSessionExpiresAt")) {
    clearGuestSession();
    return null;
  }
  return safeGet(localStorage, "accessToken");
};

export const isGuestSessionValid = () => {
  const token = getGuestAccessToken();
  const userId = safeGet(localStorage, "userId");
  return Boolean(token && userId);
};
