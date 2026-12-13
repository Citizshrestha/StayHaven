/**
 * Only profile data and the session window persist. Access tokens live in
 * this page and are restored from the portal's HttpOnly refresh cookie.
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

const tokenPayload = (token) => {
  if (typeof token !== "string") return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
};

export const tokenExpiresAt = (token) => {
  const exp = tokenPayload(token)?.exp;
  return Number.isFinite(exp) ? exp * 1000 : null;
};

const tokens = new Map();
export const discardStoredTokens = () => {
  for (const key of ["accessToken", "guestToken", "staffAccessToken", "refreshToken"]) {
    safeRemove(localStorage, key);
    safeRemove(sessionStorage, key);
  }
};

export const sessionUserId = (scope) => safeGet(localStorage, scope === "staff" ? "staffUserId" : "userId");
const rememberToken = (scope, token) => tokens.set(scope, { token, id: sessionUserId(scope) });

export const acceptRefreshedToken = (scope, token) => {
  // A cookie changed in another tab must never pair a different account with this profile.
  const payload = tokenPayload(token);
  if (payload?.type !== "access" || !payload.id || payload.id !== sessionUserId(scope)) {
    throw Object.assign(new Error("The refreshed session does not match this account."), { code: "SESSION_MISMATCH" });
  }
  rememberToken(scope, token);
};

const currentToken = (scope) => {
  const entry = tokens.get(scope);
  if (entry && entry.id !== sessionUserId(scope)) tokens.delete(scope);
  return tokens.get(scope)?.token || null;
};

const isMarkedExpired = (expiresKey) => {
  const raw = safeGet(localStorage, expiresKey);
  if (!raw) return false;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && Date.now() >= parsed;
};

/* ───────────────────────────────────────────────────────────────────────────
 * Staff session
 * ─────────────────────────────────────────────────────────────────────────── */

export const touchStaffSessionExpiry = () => {
  safeSet(localStorage, "staffSessionExpiresAt", String(Date.now() + SESSION_DURATION_MS));
};

export const clearStaffSession = () => {
  tokens.delete("staff");
  for (const key of STAFF_STORAGE_KEYS) {
    safeRemove(localStorage, key);
    safeRemove(sessionStorage, key);
  }
  safeRemove(localStorage, "restaurant_orders");
};

export const storeStaffSession = (data) => {
  if (!data?.success || !data.user) return;
  // Never copy a legacy tab's credentials into a new session.
  for (const key of STAFF_STORAGE_KEYS) safeRemove(sessionStorage, key);

  if (data.user._id) safeSet(localStorage, "staffUserId", data.user._id);
  rememberToken("staff", data.accessToken);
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
  if (isMarkedExpired("staffSessionExpiresAt")) {
    clearStaffSession();
    return null;
  }
  return currentToken("staff");
};

export const getStaffUser = () => {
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
  if (isMarkedExpired("staffSessionExpiresAt")) {
    clearStaffSession();
    return null;
  }
  return safeGet(localStorage, "staffRole");
};

export const getActiveProperty = () => {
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
 * Guest session
 * ─────────────────────────────────────────────────────────────────────────── */

export const touchGuestSessionExpiry = () => {
  safeSet(localStorage, "guestSessionExpiresAt", String(Date.now() + SESSION_DURATION_MS));
};

export const clearGuestSession = () => {
  tokens.delete("guest");
  for (const key of GUEST_STORAGE_KEYS) {
    safeRemove(localStorage, key);
    safeRemove(sessionStorage, key);
  }
};

export const storeGuestSession = (data) => {
  const token = data?.accessToken || data?.tokens?.accessToken;
  if (!token) return;
  const user = data?.user || data;
  const userId = user?._id || user?.id;

  if (userId) safeSet(localStorage, "userId", userId);
  rememberToken("guest", token);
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
  return currentToken("guest");
};

export const isGuestSessionValid = () => {
  const token = getGuestAccessToken();
  const userId = safeGet(localStorage, "userId");
  return Boolean(token && userId);
};
