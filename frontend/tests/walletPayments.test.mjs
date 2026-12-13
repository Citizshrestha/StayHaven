import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { componentHarness, find, flush, loadModule, source } from './componentHarness.mjs';
const storage = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key), key: (index) => [...data.keys()][index], get length() { return data.size; } };
};
function load(file, imports, globals = {}, extra = '') {
  return loadModule(file, {
    '../../utils/authSession': { getGuestAccessToken: () => globals.guestAccessToken },
    ...imports,
  }, globals, extra);
}

test('checkout needs a live guest session and preserves the payment key', async () => {
  const calls = [];
  const client = { post: async (...args) => { calls.push(args); return { data: { success: true } }; } };
  const booking = (guestAccessToken) => load('core/api/services/publicBooking.service.js', { '../client': client },
    { guestAccessToken, console: { error() {} } }).createBookingWithPayment({ room: 'room' }, 'retry-key');
  await assert.rejects(booking(null), /Authentication required/);
  assert.equal(calls.length, 0);
  assert.ok((await booking('header.payload.signature')).success);
  assert.equal(calls[0][2]._authScope, 'guest');
  assert.equal(calls[0][2].headers['Idempotency-Key'], 'retry-key');
});

test('checkout UUID survives payload key order, reload and uncertainty; terminal completion rotates it', async () => {
  const sessionStorage = storage();
  const localStorage = storage();
  localStorage.setItem('userId', 'owner');
  const globals = { sessionStorage, localStorage, crypto: webcrypto, TextEncoder };
  const api = () => load('core/api/services/publicBooking.service.js', { '../client': {} }, globals);
  const first = api();
  const key = await first.getCheckoutIdempotencyKey('invoice:1', { amount: 10, paymentMethod: 'esewa' });
  assert.match(key, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i);
  const reloaded = api();
  assert.equal(await reloaded.getCheckoutIdempotencyKey('invoice:1', { paymentMethod: 'esewa', amount: 10 }), key);
  reloaded.rememberPaymentAttempt(key, 'a'.repeat(24));
  reloaded.completePaymentCheckout('b'.repeat(24));
  assert.equal(await reloaded.getCheckoutIdempotencyKey('invoice:1', { amount: 10, paymentMethod: 'esewa' }), key);
  reloaded.completePaymentCheckout('a'.repeat(24));
  assert.notEqual(await reloaded.getCheckoutIdempotencyKey('invoice:1', { amount: 10, paymentMethod: 'esewa' }), key);
  localStorage.setItem('userId', 'other-owner');
  assert.notEqual(await api().getCheckoutIdempotencyKey('invoice:1', { amount: 10, paymentMethod: 'esewa' }), key);
});

test('wallet API reads authenticated endpoints and verifies by POST; guest retries send the same UUID', async () => {
  const calls = [];
  const client = Object.fromEntries(['get', 'post'].map((method) => [method, async (...args) => {
    calls.push([method, ...args]); return { data: { success: true, data: { status: 'pending' } } };
  }]));
  const api = load('core/api/services/publicBooking.service.js', { '../client': client });
  await api.getPaymentGatewayConfig();
  await api.getPaymentAttempt('abc');
  await api.verifyPaymentAttempt('abc');
  await api.getBookingDetails('booking');
  assert.deepEqual(calls.map((call) => call.slice(0, 2)), [
    ['get', '/api/v1/payments/config'], ['get', '/api/v1/payments/abc'],
    ['post', '/api/v1/payments/abc/verify'], ['get', '/api/v1/public/bookings/booking'],
  ]);
  assert.equal(calls[1][2].preservePaymentReturn, true);
  const guest = load('features/guest/dashboard/guestDashboardApi.js', {
    '../../../core/api/client': client, '../../../core/api/services/publicBooking.service': api,
  });
  const key = webcrypto.randomUUID();
  await guest.payOrder('invoice', { paymentMethod: 'khalti' }, key);
  await guest.payOrder('invoice', { paymentMethod: 'khalti' }, key);
  assert.equal(calls.at(-1)[3].headers['Idempotency-Key'], key);
  assert.equal(calls.at(-2)[3].headers['Idempotency-Key'], key);
});

test('redirects reject script URLs and credentials and use validated HTTPS', () => {
  const destinations = [];
  const api = load('core/api/services/publicBooking.service.js', { '../client': {} }, { window: { location: { assign: (url) => destinations.push(url) } } });
  for (const paymentUrl of ['javascript:alert(1)', 'http://pay.example', 'https://user:secret@pay.example']) {
    assert.throws(() => api.redirectToWalletPayment({ redirectType: 'url', paymentUrl }));
  }
  api.redirectToWalletPayment({ redirectType: 'url', paymentUrl: 'https://pay.example/checkout' });
  assert.deepEqual(destinations, ['https://pay.example/checkout']);
});

test('refund approvals recover from failed loads and keep the cursor after the last decision', async () => {
  const { react, jsx, render } = componentHarness();
  const cursors = [];
  const Queue = load('features/staff/reception/pages/RefundApprovals.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'prop-types': { func: {}, string: {} },
    'react-toastify': { toast: { success() {} } }, '../../../../core/utils/bookingRef': {},
    '../../../../core/api/services/reception.service': {
      getPendingPaymentRefunds: async ({ cursor }) => {
        cursors.push(cursor);
        if ([1, 3].includes(cursors.length)) throw new Error('Offline');
        if (cursor) return { data: [], hasMore: false };
        return { data: [{ _id: 'one', amount: 10, status: 'refund-requested' }], hasMore: true, nextCursor: 'next' };
      },
      decidePaymentRefund: async () => ({ data: { status: 'failed' } }),
    },
  }).default;
  const draw = () => render(() => Queue({ hotelId: 'a' }));
  const button = label => find(draw(), n => n.type === 'button' && n.props.children === label);
  assert.match(JSON.stringify(draw()), /Loading/);
  await flush();
  assert.ok(find(draw(), n => n.props.role === 'alert'));
  button('Retry').onClick();
  await flush();
  button('Reject').onClick();
  find(draw(), n => n.type === 'input').onChange({ target: { value: 'Already returned' } });
  await button('Reject refund').onClick();
  assert.doesNotMatch(JSON.stringify(draw()), /No open payment refunds/);
  button('Show more').onClick();
  await flush();
  button('Retry').onClick();
  await flush();
  assert.deepEqual(cursors, [undefined, undefined, 'next', 'next']);
  assert.match(JSON.stringify(draw()), /No open payment refunds/);
});

test('reception can retry a failed second refund page and navigate back', async () => {
  const { react, jsx, render } = componentHarness();
  const pages = [];
  const Returns = load('features/staff/reception/pages/RefundsToReturn.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    '../../../../core/api/services/reception.service': {
      getRefundsToReturn: async page => {
        pages.push(page);
        if (pages.length === 2) throw new Error('Offline');
        return { page, limit: 50, total: 51, data: [{ id: 'row', guest: { name: 'Guest page ' + page } }] };
      },
    },
  }).default;
  const draw = () => render(Returns);
  const button = label => find(draw(), n => n.type === 'button' && n.props.children === label);
  draw();
  await flush();
  await button('Next').onClick();
  assert.ok(find(draw(), n => n.props.role === 'alert'));
  await button('Retry').onClick();
  assert.match(JSON.stringify(draw()), /Guest page 2/);
  await button('Previous').onClick();
  assert.deepEqual(pages, [1, 2, 2, 1]);
});

test('hotel refund panel requests another page and resets the filter without accepting stale results', async () => {
  const { react, jsx, render } = componentHarness();
  const calls = [];
  let finishOpen;
  const Panel = load('features/staff/hotel-admin/components/RefundsPanel.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'prop-types': { func: {}, string: {}, object: {} },
    'react-toastify': {}, 'lucide-react': {}, './ui': { Pagination: 'pager', Segmented: 'filter' },
    '../services/billingApi': { getHotelRefunds: async ({ hotelId, status, page, limit }) => {
      calls.push([hotelId, status, page]);
      const result = { data: [{ id: 'row', guest: { name: status + page } }], total: 51, limit, page };
      if (page === 2) return new Promise(resolve => { finishOpen = () => resolve(result); });
      return result;
    } },
  }).default;
  const draw = () => render(() => Panel({ hotelId: 'a' }));
  draw();
  await flush();
  find(draw(), n => n.type === 'pager').onPageChange(2);
  draw();
  await flush();
  find(draw(), n => n.type === 'filter').onChange('done');
  draw();
  await flush();
  finishOpen();
  await flush();
  assert.deepEqual(calls, [['a', 'open', 1], ['a', 'open', 2], ['a', 'done', 1]]);
  assert.match(JSON.stringify(draw()), /done1/);
  assert.doesNotMatch(JSON.stringify(draw()), /open2/);
});

test('bank checkout works through wallet failure, recovery and method changes', async () => {
  const { react, jsx, render } = componentHarness();
  const choices = load('shared/components/payments/paymentChoices.js', {});
  const direct = load('shared/components/payments/directPaymentData.js', { react, '../../../core/api/client': {}, './paymentChoices': choices });
  let status = 'loading', rejectWallet, resolveWallet, request, receipt;
  const Modal = load('features/public/hotels/components/BookingPaymentModal.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-router-dom': { useNavigate: () => {} },
    'lucide-react': {}, 'react-toastify': { toast: { dismiss() {} } }, 'prop-types': { bool: {}, func: {}, object: {} },
    '../lib/Sheet': 'sheet', '../lib/money': { formatRs: String },
    '../../../../shared/components/payments/DirectPayment': 'panel',
    '../../../../shared/components/payments/paymentChoices': choices,
    '../../../../shared/components/payments/directPaymentData': {
      ...direct, useDirectPayment: () => ({ status, account: {}, qrs: [{ provider: 'esewa' }] }),
    },
    '../../../../core/api/services/publicBooking.service': {
      isAuthenticated: () => true,
      getPaymentGatewayConfig: () => new Promise((resolve, reject) => { resolveWallet = resolve; rejectWallet = reject; }),
      getCheckoutIdempotencyKey: async () => 'key',
      submitBookingReceipt: async (id, details) => { receipt = { id, details }; return { requiresVerification: true }; },
      createBookingWithPayment: async (payload) => {
        request = payload;
        return { data: { booking: { _id: 'hold', status: 'Pending', serverTime: new Date().toISOString(),
          paymentHoldExpiresAt: new Date(Date.now() + 900000).toISOString() } } };
      },
    },
  }, { setTimeout() {}, clearTimeout() {} }).default;
  const draw = () => render(() => Modal({ isOpen: true, bookingData: { hotelId: 'hotel', guestName: 'Guest' } })).props;
  const action = () => draw().footer.props.children[1].props;
  const panel = () => find(draw().children, n => n.type === 'panel');
  const select = (name) => find(draw().children, n => n.props.role === 'radio' && JSON.stringify(n).includes(name)).onClick();

  assert.equal(action().disabled, true);
  status = 'off';
  rejectWallet(new Error('offline'));
  await flush();
  assert.equal(action().disabled, true);
  await action().onClick();
  assert.equal(request, undefined);
  status = 'ready';
  assert.equal(action().disabled, false, 'bank checkout enabled after wallet outage');
  assert.match(JSON.stringify(action()), /Hold room/);
  find(draw().children, n => n.props.children === 'Retry').onClick();
  draw();
  assert.equal(action().disabled, false, 'bank checkout enabled while retrying wallets');
  select('Bank transfer');
  resolveWallet({ data: { esewa: { enabled: true } } });
  await flush();
  draw();
  assert.match(JSON.stringify(action()), /Hold room/, 'late wallet response respects guest selection');
  select('eSewa');
  assert.match(JSON.stringify(action()), /with .*eSewa/);
  select('Bank transfer');
  await action().onClick();
  assert.equal(request.paymentMethod, 'bank-transfer');
  assert.equal(request.holdOnly, true);
  assert.equal(request.guestName, 'Guest');
  const holdStatus = find(draw().children, n => n.props.role === 'status' && JSON.stringify(n).includes('Booking reference'));
  assert.equal(holdStatus.tabIndex, -1);
  let focused = false;
  holdStatus.ref.current = { focus: () => { focused = true; } };
  panel().onOption('account');
  const details = { accountName: 'Test Guest', accountNumber: '123456', bankName: 'Test Bank', transactionId: 'test-reference', proofId: 'proof' };
  panel().onDetails(details);
  panel().onOption('esewa');
  panel().onOption('account');
  assert.deepEqual({ ...panel().details }, details);
  panel().onOption('esewa');
  await action().onClick();
  assert.equal(receipt.id, 'hold');
  assert.deepEqual({ ...receipt.details }, { ...details, bankName: 'eSewa' });
  assert.match(JSON.stringify(draw()), /Payment submitted/);
  assert.equal(focused, true);
  assert.equal(find(draw().children, n => n.props.role === 'status').ref, holdStatus.ref);
});

test('staff refund retries keep the original key and edited requests get a new one', async () => {
  const { react, jsx, render } = componentHarness();
  const requests = [], toasts = [];
  let serial = 0;
  const BookingPayments = load('features/staff/reception/pages/BookingPayments.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'prop-types': { string: {}, func: {} },
    'lucide-react': {}, 'react-toastify': { toast: { success: message => toasts.push(message) } },
    '../../../../core/api/services/dining.service': { newIdempotencyKey: () => String(++serial) },
    '../../../../core/api/services/reception.service': {
      getBookingPayments: async () => ({ data: [{ _id: 'capture', type: 'capture', status: 'captured', amount: 300 }] }),
      requestPaymentRefund: async (id, payload, { idempotencyKey }) => {
        requests.push({ id, ...payload, idempotencyKey });
        if (requests.length < 3) throw new Error('Connection dropped');
        return { success: true, data: { amount: 95 } };
      },
    },
  }).default;
  const draw = () => render(() => BookingPayments({ bookingId: 'booking' }));
  const button = label => find(draw(), n => n.type === 'button' && [n.props.children].flat().includes(label));
  const input = (type) => find(draw(), n => n.type === 'input' && n.props.type === type);
  draw();
  await flush();
  button('Request refund').onClick();
  input('number').onChange({ target: { value: '100' } });
  input(undefined).onChange({ target: { value: 'Initial reason' } });
  await button('Send for approval').onClick();
  input('number').onChange({ target: { value: '50' } });
  button('Retry original request').onClick();
  await flush();
  assert.deepEqual(requests[1], requests[0]);

  input('number').onChange({ target: { value: '90' } });
  input(undefined).onChange({ target: { value: 'Edited reason' } });
  await button('Send as new request').onClick();
  assert.equal(requests[2].amount, 90);
  assert.equal(requests[2].reason, 'Edited reason');
  assert.notEqual(requests[2].idempotencyKey, requests[0].idempotencyKey);
  assert.match(toasts[0], /95\.00/);
});

test('guest refunds show the persisted status and include receipts only when sent', () => {
  const file = 'features/guest/dashboard/pages/BookingsView.jsx';
  const imports = Object.fromEntries([...source(file).matchAll(/from '([^']+)'/g)].map(([, id]) => [id, {}]));
  const jsx = (type, props) => ({ type, props });
  Object.assign(imports, {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'prop-types': new Proxy({}, { get: (_, key) => key === '__esModule' ? false : {} }),
    '../utils/format': { formatDate: value => String(value) },
    '../components/ui/Money': 'money',
  });
  const { RefundStatus } = load(file, imports, {}, '\nexport { RefundStatus };');
  const render = (status) => JSON.stringify(RefundStatus({ refund: { status, amount: 125, reference: 'refund-receipt' } }));
  assert.match(render('none'), /No cancellation refund due/);
  assert.match(render('requested'), /Refund due.*125/);
  assert.doesNotMatch(render('requested'), /refund-receipt|Refund sent/);
  assert.match(render('processed'), /Refund sent.*125.*refund-receipt/);
  assert.match(render('unavailable'), /Refund status unavailable/);
});

function callbackHarness(query, paymentApi) {
  const { react, jsx, render } = componentHarness();
  const timers = new Map(), navigations = [];
  let timerId = 0, now = 0;
  const navigate = (...args) => navigations.push(args);
  const Component = load('features/public/payment/PaymentCallback.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': { useNavigate: () => navigate, useSearchParams: () => [new URLSearchParams(query)] },
    'lucide-react': {}, '../../../core/api/services/publicBooking.service': paymentApi,
  }, {
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, time: now + delay }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
  }).default;
  const advance = async () => { const next = [...timers.entries()].sort((a, b) => a[1].time - b[1].time)[0]; if (!next) return false; timers.delete(next[0]); now = next[1].time; next[1].fn(); await flush(); return true; };
  return { render: () => render(Component), advance, navigations, timers };
}
const attempt = 'a'.repeat(24);
const apiDefaults = { completePaymentCheckout() {}, verifyPaymentAttempt: async () => ({ success: true }), getBookingDetails: async () => ({ _id: 'b'.repeat(24) }) };

test('legacy success query never produces success or calls a payment API', async () => {
  let reads = 0;
  const h = callbackHarness('status=success', { ...apiDefaults, getPaymentAttempt: async () => { reads++; } });
  h.render(); await flush();
  assert.equal(reads, 0);
  assert.match(JSON.stringify(h.render()), /missing a valid payment reference/);
  assert.equal(h.navigations.length, 0);
});

test('pending polls are bounded, stay uncertain, and never finish a checkout', async () => {
  let reads = 0, completed = 0;
  const h = callbackHarness(`attempt=${attempt}`, { ...apiDefaults,
    getPaymentAttempt: async () => { reads++; return { status: 'pending', targetType: 'invoice' }; },
    completePaymentCheckout: () => completed++,
  });
  h.render(); await flush();
  for (let i = 0; i < 20 && await h.advance(); i++);
  assert.equal(reads, 12);
  assert.equal(completed, 0);
  assert.equal(h.navigations.length, 0);
  assert.match(JSON.stringify(h.render()), /Payment pending/);
  assert.equal(h.timers.size, 0);
});

test('stored booking success loads owner details before opening confirmation', async () => {
  const h = callbackHarness(`attempt=${attempt}`, { ...apiDefaults, getPaymentAttempt: async () => ({ status: 'succeeded', targetType: 'booking', targetId: 'b'.repeat(24) }) });
  h.render(); await flush(); await h.advance();
  assert.equal(h.navigations[0][0], `/booking-confirmed?booking=${'b'.repeat(24)}`);
  assert.equal(h.navigations[0][1].state.bookingId, 'b'.repeat(24));
});

test('owner/auth errors show a safe sign-in resume and no server error text', async () => {
  const h = callbackHarness(`attempt=${attempt}`, { ...apiDefaults, getPaymentAttempt: async () => { throw { response: { status: 401, data: { message: 'SECRET INTERNAL ERROR' } } }; } });
  h.render(); await flush();
  const tree = h.render();
  assert.match(JSON.stringify(tree), /Sign in to check this payment/);
  assert.doesNotMatch(JSON.stringify(tree), /SECRET/);
  assert.equal(h.timers.size, 0);
});

test('successful payment remains successful when booking details are unavailable', async () => {
  const h = callbackHarness(`attempt=${attempt}`, { ...apiDefaults,
    getPaymentAttempt: async () => ({ status: 'succeeded', targetType: 'booking', targetId: 'b'.repeat(24) }),
    getBookingDetails: async () => { throw new Error('private diagnostics'); },
  });
  h.render(); await flush();
  assert.match(JSON.stringify(h.render()), /Payment successful/);
  assert.equal(h.navigations.length, 0);
});

test('guests pay each hotel directly: checkout asks what that hotel takes online', () => {
  const modal = source('features/public/hotels/components/BookingPaymentModal.jsx');
  assert.match(modal, /getPaymentGatewayConfig\(\{ signal: controller\.signal, params: bookingData\?\.hotelId \? \{ hotel: bookingData\.hotelId \}/);
  assert.doesNotMatch(modal, /stripe|card:/i, 'no card payments');
  assert.match(modal, /allMethods\.filter\(\(m\) => choices\.ids\.includes\(m\.id\)\)/, 'methods the hotel does not take are hidden');
  const bill = source('features/guest/dashboard/pages/BillingView.jsx');
  assert.match(bill, /params: invoiceHotelId \? \{ hotel: invoiceHotelId \}/);
  assert.doesNotMatch(bill, /stripe|card:/i, 'no card payments');

  // The hotel connects its own Khalti / eSewa; the key is never shown back.
  const settings = source('features/staff/hotel-admin/pages/PaymentSettings.jsx');
  assert.match(settings, /function OnlinePaymentsCard/);
  assert.match(settings, /connectOnlinePayments\(hotelId, gateway, body\)/);
  assert.match(settings, /type=\{show \? 'text' : 'password'\}/);
  assert.doesNotMatch(settings, /secretKey\}\s*<\/span>/);
  const api = source('features/staff/hotel-admin/services/paymentSettingsApi.js');
  assert.match(api, /\/online\/\$\{gateway\}/);

  // Hotels return refunds themselves.
  const billing = source('features/staff/hotel-admin/pages/BillingManagement.jsx');
  assert.match(billing, /value: 'refunds', label: 'Refunds'/);
  assert.match(billing, /<RefundsPanel/);
  assert.match(source('features/staff/reception/pages/BillingView.jsx'), /<RefundsToReturn \/>/);
  // Hotels return refunds themselves; StayHaven's Finance page has no refunds or payouts to send.
  assert.doesNotMatch(source('features/staff/superadmin/pages/Finance.jsx'), /getRefunds|FinancePayouts/);
});
