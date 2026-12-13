import axios from 'axios';
import { setupCsrfInterceptor, addCsrfHeader, fetchCsrfToken } from '../utils/csrf';
import { getApiBaseUrl } from '../utils/apiConfig';
import {
  acceptRefreshedToken, clearGuestSession, clearStaffSession, discardStoredTokens,
  getGuestAccessToken, getStaffAccessToken, sessionUserId, touchGuestSessionExpiry, touchStaffSessionExpiry,
} from '../utils/authSession';

// Timers and every API client share one rotation per identity, never across identities.
const refreshes = new Map();
const sessions = {
  staff: { getToken: getStaffAccessToken, clear: clearStaffSession, touch: touchStaffSessionExpiry, endpoint: '/api/v1/staff/refresh-token' },
  guest: { getToken: getGuestAccessToken, clear: clearGuestSession, touch: touchGuestSessionExpiry, endpoint: '/api/v1/auth/refresh' },
};
const refreshDenied = (error) => error.code === 'SESSION_MISMATCH' || [401, 403].includes(error.response?.status);

export const refreshSession = (scope) => {
  const { getToken, endpoint } = sessions[scope];
  const previousToken = getToken();
  const id = sessionUserId(scope);
  const valid = () => getToken() === previousToken && id && sessionUserId(scope) === id &&
    Number(localStorage.getItem(scope + 'SessionExpiresAt')) > Date.now();
  if (!valid()) return Promise.reject(new Error('The session changed while refreshing.'));
  if (refreshes.has(scope)) return refreshes.get(scope);
  const rotate = async () => {
    const post = async () => {
      const headers = await addCsrfHeader();
      if (!valid()) throw new Error('The session changed while refreshing.');
      return axios.post(`${getApiBaseUrl()}${endpoint}`, {}, { withCredentials: true, timeout: 15000, headers });
    };
    let response;
    try {
      response = await post();
    } catch (error) {
      // A different tab can renew the shared double-submit cookie.
      if (!error.response?.data?.code?.startsWith('CSRF_TOKEN_')) throw error;
      await fetchCsrfToken();
      response = await post();
    }
    if (!valid()) throw new Error('The session changed while refreshing.');
    acceptRefreshedToken(scope, response.data.accessToken);
    // Renew active sessions as before. A reload alone must not extend the window.
    if (previousToken) sessions[scope].touch();
    return response.data.accessToken;
  };
  // A second tab must present the rotated cookie, not reuse the first one.
  const locks = window.navigator?.locks;
  const promise = (locks ? locks.request('stayhaven-refresh-' + scope, rotate) : rotate())
    .finally(() => refreshes.delete(scope));
  refreshes.set(scope, promise);
  return promise;
};

export const restoreSessions = async () => {
  discardStoredTokens();
  await Promise.all(Object.keys(sessions).map(async (scope) => {
    const { getToken, clear } = sessions[scope];
    const id = sessionUserId(scope);
    if (!id || getToken()) return;
    if (!(Number(localStorage.getItem(scope + 'SessionExpiresAt')) > Date.now())) return clear();
    try {
      await refreshSession(scope);
    } catch (error) {
      if (id !== sessionUserId(scope) || getToken()) return;
      if (refreshDenied(error)) clear();
      else throw error;
    }
  }));
};

const staffPath = /^\/api\/v1\/(?:staff|reception|profile|superadmin|tables|rooms|stock|bookings|company|seed)(?:\/|$)|^\/api\/v1\/(?:users|hotels)\/admin(?:\/|$)/;
// CMS content: public reads stay anonymous; admin reads and every write are superadmin (staff) calls.
const isStaffContentRequest = (config, path) => /^\/api\/v1\/content\//.test(path) &&
  (String(config.method || 'get').toLowerCase() !== 'get' || /\/admin(?:\/|$)|\/approved-hotels$/.test(path));
const publicAuthPath = /^\/api\/v1\/auth\/(?:login|register|google-login|sendResetPasswordOtp|verifyResetPasswordOtp|resetPassword|sendSignupOtp|verifySignupOtp|refresh|logout)(?:\/|$)|^\/api\/v1\/staff\/(?:login|refresh-token|logout|forgot-password|reset-password|complete-onboard|verify-invite|accept-invite|google-login)(?:\/|$)/;
const requestPath = (config) => {
  const base = `${String(config.baseURL || getApiBaseUrl()).replace(/\/+$/, '')}/`;
  return new URL(String(config.url || '').replace(/^\//, ''), base).pathname;
};

// The server says the account itself is gone or suspended (see backend
// utils/accountStatus.js): sign out everywhere and tell the person why.
const ACCOUNT_BLOCK_CODES = new Set(['ACCOUNT_DELETED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DEACTIVATED']);
export const isAccountBlocked = (error) => ACCOUNT_BLOCK_CODES.has(error?.response?.data?.code);
export const ACCOUNT_NOTICE_KEY = 'accountNotice';
export const signOutWithNotice = (code, message) => {
  clearStaffSession();
  clearGuestSession();
  for (const key of ['username', 'fullname', 'profilePicture', 'userRole']) localStorage.removeItem(key);
  try { sessionStorage.setItem(ACCOUNT_NOTICE_KEY, JSON.stringify({ code, message })); } catch { /* notice page has a default */ }
  if (window.location.pathname !== '/account-unavailable') window.location.assign('/account-unavailable');
};

export const createApiClient = ({ authScope, ...options } = {}) => {
  const client = axios.create({
    baseURL: getApiBaseUrl(), withCredentials: true, timeout: 30000,
    headers: { 'Content-Type': 'application/json' }, ...options,
  });
  setupCsrfInterceptor(client);
  client.interceptors.request.use((config) => {
    const supplied = config.headers.Authorization || config.headers.authorization;
    const staffToken = getStaffAccessToken();
    const path = requestPath(config);
    const scope = config._authScope || authScope ||
      (staffPath.test(path) || isStaffContentRequest(config, path) || (staffToken && supplied === `Bearer ${staffToken}`) ? 'staff' : 'guest');
    config._authScope = scope;
    const token = sessions[scope].getToken();
    config._sessionUser = sessionUserId(scope);
    if (!supplied && token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });
  client.interceptors.response.use((response) => response, async (error) => {
    const original = error.config;
    // Sign-in forms show the reason themselves; everywhere else, leave the app.
    if (isAccountBlocked(error) && !(original && publicAuthPath.test(requestPath(original)))) {
      signOutWithNotice(error.response.data.code, error.response.data.message);
      return Promise.reject(error);
    }
    if (!original || error.response?.status !== 401 || original._retry || publicAuthPath.test(requestPath(original))) {
      return Promise.reject(error);
    }
    const scope = original._authScope || authScope || 'guest';
    const { getToken, clear } = sessions[scope];
    const previousToken = getToken();
    if (!previousToken || original._sessionUser !== sessionUserId(scope)) return Promise.reject(error);
    original._retry = true;
    try {
      // Another request may already have finished rotating this token.
      const sentToken = original.headers.Authorization || original.headers.authorization;
      const token = previousToken && sentToken && sentToken !== `Bearer ${previousToken}`
        ? previousToken : await refreshSession(scope);
      original.headers.Authorization = `Bearer ${token}`;
      return client(original);
    } catch (refreshError) {
      if (isAccountBlocked(refreshError)) {
        signOutWithNotice(refreshError.response.data.code, refreshError.response.data.message);
        return Promise.reject(refreshError);
      }
      // A temporary network/server failure must not destroy a valid login.
      if (refreshDenied(refreshError) && getToken() === previousToken) {
        clear();
        if (!original.preservePaymentReturn && !window.location.pathname.includes('/login')) {
          // Guests sign in on /guest/login, staff on /staff/login.
          window.location.href = scope === 'staff' ? '/staff/login' : '/guest/login';
        }
      }
      return Promise.reject(original.preservePaymentReturn ? error : refreshError);
    }
  });
  return client;
};

export default createApiClient();
