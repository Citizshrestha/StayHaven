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

export const REFRESH_COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
