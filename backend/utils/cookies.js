/**
 * Cookie options for auth cookies (refresh/access tokens).
 *
 * In production the SPA (Vercel) and the API (Render) live on different
 * sites, so the browser only sends these cookies on cross-site XHR when they
 * are `SameSite=None; Secure`. `Strict` (used for guest logins before) meant
 * the refresh cookie was never sent and guests were signed out every time
 * their access token expired. Cross-site writes stay protected by the
 * double-submit CSRF token (middleware/csrf.js) and the CORS allow-list.
 */
export const authCookieBase = () => {
  const isProduction = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "None" : "Lax",
  };
};

export const SESSION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const ACCESS_COOKIE_MAX_AGE = SESSION_DURATION_MS;
export const REFRESH_COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

// Separate refresh cookies for staff vs guest so signing into both portals in
// the same browser never overwrites the other's refresh token. The legacy
// `refreshToken` cookie is still written alongside for backwards compatibility.
export const STAFF_REFRESH_COOKIE = "staffRefreshToken";
export const GUEST_REFRESH_COOKIE = "guestRefreshToken";
export const LEGACY_REFRESH_COOKIE = "refreshToken";

export const setScopedRefreshCookies = (res, scope, refreshToken) => {
  const opts = { ...authCookieBase(), maxAge: REFRESH_COOKIE_MAX_AGE };
  const scopedName = scope === "staff" ? STAFF_REFRESH_COOKIE : GUEST_REFRESH_COOKIE;
  res.cookie(scopedName, refreshToken, opts);
  res.cookie(LEGACY_REFRESH_COOKIE, refreshToken, opts);
};

export const readScopedRefreshCookie = (req, scope) => {
  const scopedName = scope === "staff" ? STAFF_REFRESH_COOKIE : GUEST_REFRESH_COOKIE;
  const cookies = req.cookies || {};
  if (cookies[STAFF_REFRESH_COOKIE] || cookies[GUEST_REFRESH_COOKIE]) return cookies[scopedName] || null;
  return cookies[LEGACY_REFRESH_COOKIE] || null;
};

export const clearScopedRefreshCookies = (res, req, scope) => {
  const expired = { ...authCookieBase(), expires: new Date(0) };
  const scopedName = scope === "staff" ? STAFF_REFRESH_COOKIE : GUEST_REFRESH_COOKIE;
  const otherName = scope === "staff" ? GUEST_REFRESH_COOKIE : STAFF_REFRESH_COOKIE;
  res.cookie(scopedName, "", expired);
  // Only clear the legacy shared cookie when the other portal isn't holding a
  // distinct refresh token in the same browser.
  if (!req?.cookies?.[otherName] || req.cookies?.[LEGACY_REFRESH_COOKIE] === req.cookies?.[scopedName]) {
    res.cookie(LEGACY_REFRESH_COOKIE, "", expired);
  }
};
