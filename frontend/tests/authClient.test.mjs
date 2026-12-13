import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const storage = () => {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
};
const jwt = (id) => 'header.' + btoa(JSON.stringify({ id, type: 'access' })) + '.signature';

function harness(post, localStorage = storage(), sessionStorage = storage()) {
  const clients = [];
  const axios = { post, create: (options) => {
    const client = async (config) => ({ config });
    client.options = options;
    client.interceptors = {
      request: { use: (success) => { client.request = success; } },
      response: { use: (_success, failure) => { client.failure = failure; } },
    };
    clients.push(client);
    return client;
  } };
  const auth = { exports: {} };
  const authCode = transformSync(readFileSync(new URL('../src/core/utils/authSession.js', import.meta.url), 'utf8'), { format: 'cjs' });
  vm.runInNewContext(authCode.code, { module: auth, exports: auth.exports, localStorage, sessionStorage, atob });
  const imports = { axios, '../utils/authSession': auth.exports, '../utils/csrf': { setupCsrfInterceptor() {}, fetchCsrfToken: async () => {}, addCsrfHeader: async () => ({ 'X-CSRF-Token': 'csrf' }) }, '../utils/apiConfig': { getApiBaseUrl: () => 'https://api.example' } };
  const module = { exports: {} };
  const { code } = transformSync(readFileSync(new URL('../src/core/api/client.js', import.meta.url), 'utf8'), { format: 'cjs' });
  const window = { location: { pathname: '/guest-dashboard', href: '' } };
  vm.runInNewContext(code, { module, exports: module.exports, require: (name) => imports[name], URL, localStorage, sessionStorage, window });
  const config = (url, headers = {}) => clients[0].request({ url, baseURL: 'https://api.example', headers });
  const fail = (config) => clients[0].failure({ config, response: { status: 401 } });
  const staff = (accessToken) => auth.exports.storeStaffSession({ success: true, accessToken, user: { _id: 's1', role: 'waiter', activeProperty: { _id: 'h1' } } });
  const guest = (accessToken) => auth.exports.storeGuestSession({ accessToken, _id: 'g1', role: 'guest' });
  return { ...module.exports, ...auth.exports, staff, guest, localStorage, sessionStorage, clients, config, fail, window };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('staff tables and explicit hotel authorization stay separate from a simultaneous guest session', () => {
  const h = harness();
  h.guest('guest');
  h.staff('staff');
  assert.equal(h.config('/api/v1/tables').headers.Authorization, 'Bearer staff');
  assert.equal(h.config('/api/v1/rooms').headers.Authorization, 'Bearer staff');
  assert.equal(h.config('/api/v1/stock').headers.Authorization, 'Bearer staff');
  assert.equal(h.config('/api/v1/guest/portal/bookings').headers.Authorization, 'Bearer guest');
  const hotel = h.config('/api/v1/hotels/123', { Authorization: 'Bearer staff' });
  assert.equal(hotel.headers.Authorization, 'Bearer staff');
  assert.equal(hotel._authScope, 'staff');
  h.clearStaffSession();
  assert.equal(h.config('/api/v1/staff/me').headers.Authorization, undefined);
});

test('superadmin CMS writes and admin reads carry the staff token; public content reads stay guest-scoped', () => {
  const h = harness();
  h.guest('guest');
  h.staff('staff');
  const cfg = (url, method) => h.clients[0].request({ url, method, baseURL: 'https://api.example', headers: {} });
  assert.equal(cfg('/api/v1/content/offers/admin', 'get').headers.Authorization, 'Bearer staff');
  assert.equal(cfg('/api/v1/content/offers', 'post').headers.Authorization, 'Bearer staff');
  assert.equal(cfg('/api/v1/content/offers/abc/publish', 'patch').headers.Authorization, 'Bearer staff');
  assert.equal(cfg('/api/v1/content/featured-hotels/approved-hotels', 'get').headers.Authorization, 'Bearer staff');
  assert.equal(cfg('/api/v1/content/offers', 'get').headers.Authorization, 'Bearer guest');
});

test('concurrent staff requests share a rotation while guest refresh has a separate promise', async () => {
  const calls = [], resolvers = [];
  const h = harness((...args) => { calls.push(args); return new Promise((resolve) => resolvers.push(resolve)); });
  h.guest('guest-old');
  h.staff('staff-old');
  const staff = h.config('/api/v1/staff/me');
  const pending = [h.fail(staff), h.fail(h.config('/api/v1/tables')), h.fail(h.config('/api/v1/guest/portal/profile'))];
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][2].headers['X-CSRF-Token'], 'csrf');
  resolvers[0]({ data: { accessToken: jwt('s1') } });
  resolvers[1]({ data: { accessToken: jwt('g1') } });
  const results = await Promise.all(pending);
  assert.equal(results[0].config.headers.Authorization, 'Bearer ' + jwt('s1'));
  assert.equal(results[1].config.headers.Authorization, 'Bearer ' + jwt('s1'));
  assert.equal(results[2].config.headers.Authorization, 'Bearer ' + jwt('g1'));
  assert.equal(h.getGuestAccessToken(), jwt('g1'));
  assert.equal(h.getStaffAccessToken(), jwt('s1'));
  assert.ok(Number(h.localStorage.getItem('staffSessionExpiresAt')) > Date.now() + 23 * 60 * 60 * 1000);
  assert.ok(Number(h.localStorage.getItem('guestSessionExpiresAt')) > Date.now() + 23 * 60 * 60 * 1000);
});

test('refresh does not revive a session after logout', async () => {
  let finish;
  const h = harness(() => new Promise((resolve) => { finish = resolve; }));
  h.staff('old');
  const pending = h.refreshSession('staff');
  await flush();
  h.clearStaffSession();
  finish({ data: { accessToken: jwt('s1') } });
  await assert.rejects(pending, /session changed/);
  assert.equal(h.getStaffAccessToken(), null);
});

test('temporary refresh errors preserve login and malformed errors preserve original failure', async () => {
  const networkError = new Error('offline');
  const h = harness(async () => { throw networkError; });
  h.guest('guest');
  await assert.rejects(h.fail(h.config('/api/v1/guest/portal/profile')), /offline/);
  assert.equal(h.getGuestAccessToken(), 'guest');
  assert.equal(h.window.location.href, '');
  await assert.rejects(h.clients[0].failure(networkError), /offline/);
});

test('failed staff refresh clears only staff identity and payment return does not navigate away', async () => {
  const h = harness(async () => { throw { response: { status: 401 } }; });
  h.guest('guest');
  h.staff('staff');
  const request = h.config('/api/v1/staff/me');
  request.preservePaymentReturn = true;
  await assert.rejects(h.fail(request));
  assert.equal(h.getStaffAccessToken(), null);
  assert.equal(h.getGuestAccessToken(), 'guest');
  assert.equal(h.window.location.href, '');
});

test('hotel-admin clients share refresh and use versioned base URLs correctly', async () => {
  const h = harness(async () => ({ data: { accessToken: jwt('s1') } }));
  h.staff('old');
  const admin = h.createApiClient({ authScope: 'staff', baseURL: 'https://api.example/api/v1' });
  const config = admin.request({ baseURL: admin.options.baseURL, url: '/rooms', headers: {} });
  assert.equal(config.headers.Authorization, 'Bearer old');
  const result = await admin.failure({ config, response: { status: 401 } });
  assert.equal(result.config.headers.Authorization, 'Bearer ' + jwt('s1'));
});

test('a guest cancelling their own booking sends the guest token even though /api/v1/bookings is a staff path', () => {
  const h = harness();
  h.guest('guest');
  const call = (extra) => h.clients[0].request({ url: '/api/v1/bookings/abc/cancel', method: 'post', baseURL: 'https://api.example', headers: {}, ...extra });
  assert.equal(call({}).headers.Authorization, undefined, 'unmarked calls to this path are staff calls');
  assert.equal(call({ _authScope: 'guest' }).headers.Authorization, 'Bearer guest');
  h.staff('staff');
  assert.equal(call({ _authScope: 'guest' }).headers.Authorization, 'Bearer guest', 'a staff session does not take over the guest call');
});

test('reload restores both portals from cookie-backed refresh without persisting bearer tokens', async () => {
  const old = harness();
  old.staff('staff-jwt');
  old.guest('guest-jwt');
  assert.equal(old.getActiveHotelId(), 'h1');
  for (const store of [old.localStorage, old.sessionStorage]) {
    for (const key of ['staffAccessToken', 'accessToken', 'refreshToken']) assert.equal(store.getItem(key), null);
  }
  old.localStorage.setItem('accessToken', 'obsolete');
  old.sessionStorage.setItem('staffAccessToken', 'obsolete');
  const calls = [];
  const h = harness(async (url, _, options) => {
    assert.equal(options.withCredentials, true);
    assert.equal(options.headers['X-CSRF-Token'], 'csrf');
    calls.push(url);
    return { data: { accessToken: jwt(url.endsWith('/staff/refresh-token') ? 's1' : 'g1') } };
  }, old.localStorage, old.sessionStorage);
  assert.equal(h.getGuestAccessToken(), null);
  await h.restoreSessions();
  assert.equal(calls.length, 2);
  assert.equal(h.isStaffSessionValid(), true);
  assert.equal(h.isGuestSessionValid(), true);
  assert.equal(h.config('/api/v1/public/bookings/create-with-payment').headers.Authorization, 'Bearer ' + jwt('g1'));
  assert.equal(h.config('/api/v1/staff/me').headers.Authorization, 'Bearer ' + jwt('s1'));
  for (const store of [old.localStorage, old.sessionStorage]) {
    for (const key of ['staffAccessToken', 'accessToken']) assert.equal(store.getItem(key), null);
  }
  h.clearGuestSession();
  assert.equal(old.getGuestAccessToken(), null, 'logout invalidates other tabs');
  assert.equal(h.isStaffSessionValid(), true);
  h.clearStaffSession();
  await h.restoreSessions();
  assert.equal(calls.length, 2, 'cleared cookies cannot revive local logout');
});

test('reload skips expired sessions, handles denied refresh and retries temporary failures', async () => {
  const old = harness();
  old.staff('staff-jwt');
  old.guest('guest-jwt');
  old.localStorage.setItem('staffSessionExpiresAt', String(Date.now() - 1));
  let calls = 0;
  const h = harness(async url => {
    assert.ok(url.endsWith('/auth/refresh'));
    calls++;
    if (calls === 1) throw new Error('offline');
    if (calls === 2) throw { response: { status: 403, data: { code: 'CSRF_TOKEN_INVALID' } } };
    throw { response: { status: 401 } };
  }, old.localStorage);
  await assert.rejects(h.restoreSessions(), /offline/);
  assert.equal(h.localStorage.getItem('staffUserId'), null);
  assert.equal(h.localStorage.getItem('userId'), 'g1');
  await h.restoreSessions();
  assert.equal(calls, 3);
  assert.equal(h.localStorage.getItem('userId'), null);
});

test('a changed identity cannot borrow a token or retry another account’s write', async () => {
  const h = harness(async () => ({ data: { accessToken: jwt('other') } }));
  h.guest('first');
  const request = h.config('/api/v1/public/bookings/create-with-payment');
  await assert.rejects(h.refreshSession('guest'), /does not match/);
  assert.equal(h.getGuestAccessToken(), 'first');
  h.storeGuestSession({ _id: 'other', accessToken: 'second' });
  await assert.rejects(h.fail(request));
  assert.equal(h.getGuestAccessToken(), 'second');
});

test('a mismatched cookie during startup clears only the stale profile', async () => {
  const old = harness();
  old.guest('first');
  old.staff('staff');
  const h = harness(async url => ({ data: { accessToken: jwt(url.endsWith('/auth/refresh') ? 'other' : 's1') } }), old.localStorage);
  await h.restoreSessions();
  assert.equal(h.getGuestAccessToken(), null);
  assert.equal(h.localStorage.getItem('userId'), null);
  assert.equal(h.isStaffSessionValid(), true);
});
