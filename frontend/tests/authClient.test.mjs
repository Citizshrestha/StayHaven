import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const storage = () => {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
};
function harness(post) {
  const localStorage = storage(), sessionStorage = storage(), clients = [];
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
  const imports = { axios, '../utils/csrf': { setupCsrfInterceptor() {}, addCsrfHeader: async () => ({ 'X-CSRF-Token': 'csrf' }) }, '../utils/apiConfig': { getApiBaseUrl: () => 'https://api.example' } };
  const module = { exports: {} };
  const { code } = transformSync(readFileSync(new URL('../src/core/api/client.js', import.meta.url), 'utf8'), { format: 'cjs' });
  const window = { location: { pathname: '/guest-dashboard', href: '' } };
  vm.runInNewContext(code, { module, exports: module.exports, require: (name) => imports[name], URL, localStorage, sessionStorage, window });
  const config = (url, headers = {}) => clients[0].request({ url, baseURL: 'https://api.example', headers });
  const fail = (config) => clients[0].failure({ config, response: { status: 401 } });
  return { ...module.exports, localStorage, sessionStorage, clients, config, fail, window };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('staff tables and explicit hotel authorization stay separate from a simultaneous guest session', () => {
  const h = harness();
  h.localStorage.setItem('accessToken', 'guest');
  h.localStorage.setItem('staffAccessToken', 'staff');
  assert.equal(h.config('/api/v1/tables').headers.Authorization, 'Bearer staff');
  assert.equal(h.config('/api/v1/rooms').headers.Authorization, 'Bearer staff');
  assert.equal(h.config('/api/v1/stock').headers.Authorization, 'Bearer staff');
  assert.equal(h.config('/api/v1/guest/portal/bookings').headers.Authorization, 'Bearer guest');
  const hotel = h.config('/api/v1/hotels/123', { Authorization: 'Bearer staff' });
  assert.equal(hotel.headers.Authorization, 'Bearer staff');
  assert.equal(hotel._authScope, 'staff');
  h.localStorage.removeItem('staffAccessToken');
  assert.equal(h.config('/api/v1/staff/me').headers.Authorization, undefined);
});

test('superadmin CMS writes and admin reads carry the staff token; public content reads stay guest-scoped', () => {
  const h = harness();
  h.localStorage.setItem('accessToken', 'guest');
  h.localStorage.setItem('staffAccessToken', 'staff');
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
  h.localStorage.setItem('accessToken', 'guest-old');
  h.localStorage.setItem('staffAccessToken', 'staff-old');
  const staff = h.config('/api/v1/staff/me');
  const pending = [h.fail(staff), h.fail(h.config('/api/v1/tables')), h.fail(h.config('/api/v1/guest/portal/profile'))];
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][2].headers['X-CSRF-Token'], 'csrf');
  resolvers[0]({ data: { accessToken: 'staff-new' } });
  resolvers[1]({ data: { accessToken: 'guest-new' } });
  const results = await Promise.all(pending);
  assert.equal(results[0].config.headers.Authorization, 'Bearer staff-new');
  assert.equal(results[1].config.headers.Authorization, 'Bearer staff-new');
  assert.equal(results[2].config.headers.Authorization, 'Bearer guest-new');
  assert.equal(h.localStorage.getItem('accessToken'), 'guest-new');
  assert.equal(h.localStorage.getItem('staffAccessToken'), 'staff-new');
  assert.ok(Number(h.localStorage.getItem('staffSessionExpiresAt')) > Date.now() + 23 * 60 * 60 * 1000);
  assert.ok(Number(h.localStorage.getItem('guestSessionExpiresAt')) > Date.now() + 23 * 60 * 60 * 1000);
});

test('refresh does not revive a session after logout', async () => {
  let finish;
  const h = harness(() => new Promise((resolve) => { finish = resolve; }));
  h.localStorage.setItem('staffAccessToken', 'old');
  const pending = h.refreshSession('staff');
  await flush();
  h.localStorage.removeItem('staffAccessToken');
  finish({ data: { accessToken: 'new' } });
  await assert.rejects(pending, /session changed/);
  assert.equal(h.localStorage.getItem('staffAccessToken'), null);
});

test('temporary refresh errors preserve login and malformed errors preserve original failure', async () => {
  const networkError = new Error('offline');
  const h = harness(async () => { throw networkError; });
  h.localStorage.setItem('accessToken', 'guest');
  await assert.rejects(h.fail(h.config('/api/v1/guest/portal/profile')), /offline/);
  assert.equal(h.localStorage.getItem('accessToken'), 'guest');
  assert.equal(h.window.location.href, '');
  await assert.rejects(h.clients[0].failure(networkError), /offline/);
});

test('failed staff refresh clears only staff identity and payment return does not navigate away', async () => {
  const h = harness(async () => { throw { response: { status: 401 } }; });
  h.localStorage.setItem('accessToken', 'guest');
  h.localStorage.setItem('staffAccessToken', 'staff');
  const request = h.config('/api/v1/staff/me');
  request.preservePaymentReturn = true;
  await assert.rejects(h.fail(request));
  assert.equal(h.localStorage.getItem('staffAccessToken'), null);
  assert.equal(h.localStorage.getItem('accessToken'), 'guest');
  assert.equal(h.window.location.href, '');
});

test('hotel-admin clients share refresh and use versioned base URLs correctly', async () => {
  const h = harness(async () => ({ data: { accessToken: 'new' } }));
  h.localStorage.setItem('staffAccessToken', 'old');
  const admin = h.createApiClient({ authScope: 'staff', baseURL: 'https://api.example/api/v1' });
  const config = admin.request({ baseURL: admin.options.baseURL, url: '/rooms', headers: {} });
  assert.equal(config.headers.Authorization, 'Bearer old');
  const result = await admin.failure({ config, response: { status: 401 } });
  assert.equal(result.config.headers.Authorization, 'Bearer new');
});

test('a guest cancelling their own booking sends the guest token even though /api/v1/bookings is a staff path', () => {
  const h = harness();
  h.localStorage.setItem('accessToken', 'guest');
  const call = (extra) => h.clients[0].request({ url: '/api/v1/bookings/abc/cancel', method: 'post', baseURL: 'https://api.example', headers: {}, ...extra });
  assert.equal(call({}).headers.Authorization, undefined, 'unmarked calls to this path are staff calls');
  assert.equal(call({ _authScope: 'guest' }).headers.Authorization, 'Bearer guest');
  h.localStorage.setItem('staffAccessToken', 'staff');
  assert.equal(call({ _authScope: 'guest' }).headers.Authorization, 'Bearer guest', 'a staff session does not take over the guest call');
});

test('24-hour persistent sessions survive browser close (empty sessionStorage) and expire cleanly after 24h', () => {
  const h = harness();
  const future = String(Date.now() + 23 * 60 * 60 * 1000);
  h.localStorage.setItem('staffAccessToken', 'staff-24h');
  h.localStorage.setItem('staffSessionExpiresAt', future);
  h.localStorage.setItem('accessToken', 'guest-24h');
  h.localStorage.setItem('guestSessionExpiresAt', future);
  // sessionStorage is empty after closing Chrome / restarting laptop
  assert.equal(h.sessionStorage.getItem('staffAccessToken'), null);
  assert.equal(h.config('/api/v1/staff/me').headers.Authorization, 'Bearer staff-24h');
  assert.equal(h.config('/api/v1/guest/portal/dashboard').headers.Authorization, 'Bearer guest-24h');

  // Once the 24h window passes, the expired staff session is purged without touching guest
  h.localStorage.setItem('staffSessionExpiresAt', String(Date.now() - 1000));
  assert.equal(h.config('/api/v1/staff/me').headers.Authorization, undefined);
  assert.equal(h.localStorage.getItem('staffAccessToken'), null);
  assert.equal(h.localStorage.getItem('accessToken'), 'guest-24h');
});

test('authSession persists staff and guest sessions for 24h, migrates legacy sessionStorage, and isolates logout', () => {
  const local = storage();
  const session = storage();
  const mod = { exports: {} };
  const { code } = transformSync(readFileSync(new URL('../src/core/utils/authSession.js', import.meta.url), 'utf8'), { format: 'cjs' });
  vm.runInNewContext(code, { module: mod, exports: mod.exports, localStorage: local, sessionStorage: session, window: {}, atob });
  const s = mod.exports;

  // Store staff + guest simultaneously
  s.storeStaffSession({
    success: true,
    accessToken: 'staff-jwt',
    user: { _id: 's1', role: 'waiter', fullname: 'Brandy', activeProperty: { _id: 'h1', name: 'Test Hotel' } },
  });
  s.storeGuestSession({
    accessToken: 'guest-jwt',
    _id: 'g1',
    username: 'cyclone',
    email: 'guest@example.com',
    role: 'guest',
  });

  // Survives browser restart (brand-new empty sessionStorage)
  assert.equal(session.getItem('staffAccessToken'), null);
  assert.equal(s.isStaffSessionValid(), true);
  assert.equal(s.isGuestSessionValid(), true);
  assert.equal(s.getActiveHotelId(), 'h1');
  assert.ok(Number(local.getItem('staffSessionExpiresAt')) > Date.now() + 23 * 60 * 60 * 1000);
  assert.ok(Number(local.getItem('guestSessionExpiresAt')) > Date.now() + 23 * 60 * 60 * 1000);

  // Guest logout clears guest keys without touching staff session
  s.clearGuestSession();
  assert.equal(s.isGuestSessionValid(), false);
  assert.equal(s.isStaffSessionValid(), true);

  // Staff logout clears staff keys completely
  s.clearStaffSession();
  assert.equal(s.isStaffSessionValid(), false);
  assert.equal(s.getActiveHotelId(), null);

  // Legacy open-tab sessionStorage seamlessly migrates into persistent localStorage
  session.setItem('staffAccessToken', 'legacy-jwt');
  session.setItem('staffUser', JSON.stringify({ _id: 's2', role: 'receptionist', activeProperty: { _id: 'h2' } }));
  session.setItem('staffRole', 'receptionist');
  session.setItem('activeProperty', JSON.stringify({ _id: 'h2' }));
  assert.equal(s.getStaffAccessToken(), 'legacy-jwt');
  assert.equal(local.getItem('staffAccessToken'), 'legacy-jwt');
  assert.equal(session.getItem('staffAccessToken'), null);
  assert.equal(s.getActiveHotelId(), 'h2');

  // Expired 24h staff session auto-clears
  local.setItem('staffSessionExpiresAt', String(Date.now() - 5000));
  assert.equal(s.isStaffSessionValid(), false);
  assert.equal(local.getItem('staffAccessToken'), null);
});
