import axios from 'axios';
import { setupCsrfInterceptor, addCsrfHeader } from '../utils/csrf';
import { getApiBaseUrl } from '../utils/apiConfig';

// Timers and every API client share one rotation per identity, never across identities.
// Both staff and guest sessions persist in localStorage for 24 hours under
// strictly separate keys so closing the browser or restarting the device does
// not force a re-login, while staff and guest identities remain isolated.
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const refreshes = new Map();
const session = (scope) => scope === 'staff'
  ? { storage: localStorage, key: 'staffAccessToken', expiresKey: 'staffSessionExpiresAt', endpoint: '/api/v1/staff/refresh-token' }
  : { storage: localStorage, key: 'accessToken', expiresKey: 'guestSessionExpiresAt', endpoint: '/api/v1/auth/refresh' };

const isExpiredWindow = (storage, expiresKey) => {
  const raw = storage.getItem(expiresKey);
  if (!raw) return false;
  const exp = Number(raw);
  return Number.isFinite(exp) && Date.now() >= exp;
};

export const refreshSession = (scope) => {
  if (refreshes.has(scope)) return refreshes.get(scope);
  const { storage, key, expiresKey, endpoint } = session(scope);
  const previousToken = storage.getItem(key);
  const promise = (async () => {
    const { data } = await axios.post(`${getApiBaseUrl()}${endpoint}`, {}, {
      withCredentials: true, timeout: 15000, headers: await addCsrfHeader(),
    });
    if (typeof data.accessToken !== 'string' || !data.accessToken) {
      throw new Error('The session refresh did not return an access token.');
    }
    // A logout or a different login while this request was pending wins.
    if (storage.getItem(key) !== previousToken) {
      throw new Error('The session changed while refreshing.');
    }
    storage.setItem(key, data.accessToken);
    storage.setItem(expiresKey, String(Date.now() + SESSION_TTL_MS));
    return data.accessToken;
  })().finally(() => refreshes.delete(scope));
  refreshes.set(scope, promise);
  return promise;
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
const clearSession = (scope) => {
  if (scope === 'staff') {
    for (const key of ['staffAccessToken', 'staffUser', 'staffUserId', 'staffRole', 'activeProperty', 'staffSessionExpiresAt']) {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    }
    localStorage.removeItem('restaurant_orders');
  } else {
    for (const key of ['accessToken', 'userId', 'role', 'email', 'username', 'fullname', 'profilePicture', 'userRole', 'guestToken', 'guestSessionExpiresAt']) {
      localStorage.removeItem(key);
    }
  }
};

// The server says the account itself is gone or suspended (see backend
// utils/accountStatus.js): sign out everywhere and tell the person why.
const ACCOUNT_BLOCK_CODES = new Set(['ACCOUNT_DELETED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DEACTIVATED']);
export const isAccountBlocked = (error) => ACCOUNT_BLOCK_CODES.has(error?.response?.data?.code);
export const ACCOUNT_NOTICE_KEY = 'accountNotice';
export const signOutWithNotice = (code, message) => {
  clearSession('staff');
  clearSession('guest');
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
    const staffToken = localStorage.getItem('staffAccessToken') || sessionStorage.getItem('staffAccessToken');
    const path = requestPath(config);
    const scope = config._authScope || authScope ||
      (staffPath.test(path) || isStaffContentRequest(config, path) || (staffToken && supplied === `Bearer ${staffToken}`) ? 'staff' : 'guest');
    config._authScope = scope;
    const { storage, key, expiresKey } = session(scope);
    if (isExpiredWindow(storage, expiresKey)) {
      clearSession(scope);
      return config;
    }
    const token = storage.getItem(key) || (scope === 'staff' ? sessionStorage.getItem(key) : null);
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
    const { storage, key } = session(scope);
    const previousToken = storage.getItem(key);
    if (!previousToken && !(scope === 'guest' && localStorage.getItem('userId'))) return Promise.reject(error);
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
      if ([401, 403].includes(refreshError.response?.status) && storage.getItem(key) === previousToken) {
        clearSession(scope);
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
