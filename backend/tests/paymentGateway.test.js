import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  generateEsewaPaymentData, initiateKhaltiPayment, verifyKhaltiPayment,
  verifyEsewaCallback, checkEsewaTransactionStatus, getPaymentGatewayConfig,
  checkKhaltiConnection,
} from '../services/paymentGatewayService.js';

// Offline fixtures only: never load .env or use merchant credentials.
const uuid = '478792a1-218c-4228-ae70-2bca81fe316a';
const secret = '8gBm/:&EnhH.1/q'; // eSewa's published sandbox signing key.
const fields = 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names';
const envNames = ['KHALTI_ENV', 'KHALTI_SECRET_KEY', 'ESEWA_ENV', 'ESEWA_SECRET_KEY',
  'ESEWA_PRODUCT_CODE', 'SERVER_URL', 'CLIENT_URL', 'PAYMENT_SERVER_URL', 'PAYMENT_CLIENT_URL'];
let saved;
const originalFetch = globalThis.fetch;
beforeEach(() => {
  saved = Object.fromEntries(envNames.map(key => [key, process.env[key]]));
  for (const key of envNames) delete process.env[key];
  Object.assign(process.env, {
    KHALTI_ENV: 'sandbox', KHALTI_SECRET_KEY: 'offline-fixture-4a7b8c9d1e2f',
    ESEWA_ENV: 'sandbox', ESEWA_SECRET_KEY: secret, ESEWA_PRODUCT_CODE: 'EPAYTEST',
    SERVER_URL: 'https://merchant.invalid', CLIENT_URL: 'https://shop.invalid',
  });
  globalThis.fetch = async () => { throw new Error('Unexpected network access in offline test'); };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of envNames) {
    if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
});
function respond(data, status = 200, inspect = () => {}) {
  globalThis.fetch = async (url, options) => {
    inspect(url, options);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return { status, json: async () => data };
  };
}
function callback(overrides = {}) {
  const data = { transaction_code: '000AWEO', status: 'COMPLETE', total_amount: '100.25',
    transaction_uuid: uuid, product_code: 'EPAYTEST', signed_field_names: fields, ...overrides };
  data.signature = crypto.createHmac('sha256', secret)
    .update(fields.split(',').map(key => `${key}=${data[key]}`).join(',')).digest('base64');
  return data;
}
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64');
const khalti = overrides => ({ pidx: 'payment123', total_amount: 10025, status: 'Completed',
  transaction_id: 'transaction123', fee: 25, refunded: false, ...overrides });
const esewa = overrides => ({ product_code: process.env.ESEWA_PRODUCT_CODE, transaction_uuid: uuid,
  total_amount: 100.25, status: 'COMPLETE', ref_id: '000AWEO', ...overrides });

test('explicit modes and non-placeholder configuration gate availability', async () => {
  assert.equal(getPaymentGatewayConfig().esewa.enabled, true);
  assert.equal(getPaymentGatewayConfig().khalti.testMode, true);
  for (const mode of ['', 'test', 'live', 'PRODUCTION']) {
    process.env.KHALTI_ENV = mode;
    assert.equal(getPaymentGatewayConfig().khalti.enabled, false);
    await assert.rejects(initiateKhaltiPayment({ amount: 100, orderId: uuid }), /not configured/);
  }
  process.env.KHALTI_ENV = 'sandbox';
  for (const value of ['', 'your_khalti_secret_key_here', 'replace_with_actual_key',
    'live_secret_key', 'xxxxxxxxxxxxxxxxxxxxxxxx', '<merchant-secret-key>']) {
    process.env.KHALTI_SECRET_KEY = value;
    assert.equal(getPaymentGatewayConfig().khalti.enabled, false);
  }
  delete process.env.ESEWA_ENV;
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false);
  assert.throws(() => generateEsewaPaymentData({ amount: 100, orderId: uuid }), /not configured/);
});

test('production rejects public sandbox credentials and insecure redirect configuration', () => {
  process.env.ESEWA_ENV = 'production';
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false);
  process.env.ESEWA_PRODUCT_CODE = 'MERCHANT123';
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false);
  process.env.ESEWA_SECRET_KEY = 'offline-merchant-signing-4a7b8c';
  assert.equal(getPaymentGatewayConfig().esewa.enabled, true);
  process.env.SERVER_URL = 'http://merchant.invalid';
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false);
  process.env.KHALTI_ENV = 'production';
  process.env.KHALTI_SECRET_KEY = '05bf95cc57244045b8df5fad06748dab';
  assert.equal(getPaymentGatewayConfig().khalti.enabled, false);
});

test('eSewa signs exact persisted UUID and routes failure through the backend', () => {
  const result = generateEsewaPaymentData({ amount: '100.20', taxAmount: '0.05', orderId: uuid });
  assert.deepEqual(Object.keys(result).sort(), ['formData', 'formUrl', 'transactionUuid']);
  assert.equal(result.transactionUuid, uuid);
  assert.equal(result.formData.transaction_uuid, uuid);
  assert.equal(result.formUrl, 'https://rc-epay.esewa.com.np/api/epay/main/v2/form');
  assert.equal(result.formData.failure_url, `https://merchant.invalid/api/v1/webhooks/esewa/failure?reference=${uuid}`);
  assert.equal(result.formData.success_url, 'https://merchant.invalid/api/v1/webhooks/esewa/verify');
  assert.equal(result.formData.total_amount, '100.25');
  assert.equal(result.formData.signature, crypto.createHmac('sha256', secret)
    .update(`total_amount=100.25,transaction_uuid=${uuid},product_code=EPAYTEST`).digest('base64'));
  for (const orderId of [undefined, '', 'order-123', uuid + '-123', {}, uuid.replace('4787', 'zzzz')]) {
    assert.throws(() => generateEsewaPaymentData({ amount: 100, orderId }), /reference/);
  }
});

test('invalid and sub-paisa amounts fail before checkout', async () => {
  for (const amount of [0, -1, NaN, Infinity, true, {}, '', '1e2', ' 100', '1.001', '01', 0.1 + 0.2, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => generateEsewaPaymentData({ amount, orderId: uuid }), /amount/);
    await assert.rejects(initiateKhaltiPayment({ amount, orderId: uuid }), /amount/);
  }
  await assert.rejects(initiateKhaltiPayment({ amount: 9.99, orderId: uuid }), /at least/);
});

for (const mode of ['sandbox', 'production']) {
  test(`${mode} uses official Khalti and eSewa endpoints`, async () => {
    process.env.KHALTI_ENV = mode;
    // A live_secret_key label must not select the environment.
    process.env.KHALTI_SECRET_KEY = 'live_secret_key_offline4a7b8c9d';
    respond({ pidx: 'payment123', payment_url: `https://${mode === 'sandbox' ? 'test-pay' : 'pay'}.khalti.com/?pidx=payment123`,
      expires_at: '2030-01-01T00:00:00Z', expires_in: 1800 }, 200, (url, options) => {
      assert.equal(url, `https://${mode === 'sandbox' ? 'dev.khalti.com' : 'khalti.com'}/api/v2/epayment/initiate/`);
      const body = JSON.parse(options.body);
      assert.equal(body.amount, 10025);
      assert.equal(body.purchase_order_id, uuid);
      assert.equal(body.return_url, 'https://merchant.invalid/api/v1/webhooks/khalti/verify');
      assert.equal(options.headers.Authorization, 'Key ' + process.env.KHALTI_SECRET_KEY);
    });
    const result = await initiateKhaltiPayment({ amount: 100.25, orderId: uuid });
    assert.equal(result.pidx, 'payment123');
    assert.equal(result.expiresIn, 1800);
    assert.equal(result.expiresAt, '2030-01-01T00:00:00Z');
    process.env.ESEWA_ENV = mode;
    if (mode === 'production') Object.assign(process.env, {
      ESEWA_PRODUCT_CODE: 'MERCHANT123', ESEWA_SECRET_KEY: 'offline-merchant-signing-4a7b8c',
    });
    assert.equal(generateEsewaPaymentData({ amount: 100.25, orderId: uuid }).formUrl,
      `https://${mode === 'sandbox' ? 'rc-epay' : 'epay'}.esewa.com.np/api/epay/main/v2/form`);
    respond(esewa(), 200, url => {
      const parsed = new URL(url);
      assert.equal(parsed.origin, `https://${mode === 'sandbox' ? 'rc.esewa.com.np' : 'esewa.com.np'}`);
      assert.equal(parsed.pathname, '/api/epay/transaction/status/');
      assert.equal(parsed.searchParams.get('transaction_uuid'), uuid);
      assert.equal(parsed.searchParams.get('total_amount'), '100.25');
      assert.equal(parsed.searchParams.get('product_code'), process.env.ESEWA_PRODUCT_CODE);
    });
    assert.deepEqual(await checkEsewaTransactionStatus(uuid, 100.25), {
      status: 'COMPLETE', refId: '000AWEO', transactionUuid: uuid,
      productCode: process.env.ESEWA_PRODUCT_CODE, totalAmount: 100.25,
    });
  });
}

test('Khalti lookup normalizes NPR and preserves non-success states', async () => {
  for (const status of ['Completed', 'Pending', 'Initiated', 'Refunded', 'Partially Refunded', 'Expired', 'User canceled']) {
    respond(khalti({ status, refunded: status.includes('Refunded'),
      transaction_id: ['Pending', 'Initiated', 'Expired', 'User canceled'].includes(status) ? null : 'transaction123' }),
    ['Expired', 'User canceled'].includes(status) ? 400 : 200, (url, options) => {
      assert.equal(url, 'https://dev.khalti.com/api/v2/epayment/lookup/');
      assert.deepEqual(JSON.parse(options.body), { pidx: 'payment123' });
    });
    const result = await verifyKhaltiPayment('payment123', { amount: 100.25 });
    assert.equal(result.status, status);
    assert.equal(result.pidx, 'payment123');
    assert.equal(result.totalAmount, 100.25);
    assert.equal(result.fee, 0.25);
    assert.equal(result.refunded, status.includes('Refunded'));
  }
});

test('Khalti rejects mismatches, malformed success and unsafe checkout URLs', async () => {
  for (const patch of [{ pidx: 'other' }, { total_amount: 10024 }, { total_amount: '10025' },
    { status: 'Success' }, { refunded: 'false' }, { refunded: true }, { transaction_id: null }, { fee: -1 }]) {
    respond(khalti(patch));
    await assert.rejects(verifyKhaltiPayment('payment123', { amount: 100.25 }));
  }
  for (const payment_url of ['https://evil.invalid/', 'https://test-pay.khalti.com.evil.invalid/',
    'http://test-pay.khalti.com/', 'https://user:password@test-pay.khalti.com/', 'https://pay.khalti.com/']) {
    respond({ pidx: 'payment123', payment_url, expires_at: '2030-01-01', expires_in: 1800 });
    await assert.rejects(initiateKhaltiPayment({ amount: 100.25, orderId: uuid }), /Invalid gateway response/);
  }
});

test('Khalti omits blank optional customer fields and accepts underscore references', async () => {
  let sentBody;
  respond({
    pidx: 'pidx_test_123',
    payment_url: 'https://test-pay.khalti.com/?pidx=pidx_test_123',
    expires_at: '2030-01-01T00:00:00Z',
    expires_in: 1800,
  }, 200, (_url, options) => {
    sentBody = JSON.parse(options.body);
  });
  const init = await initiateKhaltiPayment({
    amount: 282.5,
    orderId: uuid,
    orderName: 'StayHaven tab',
    customer: { name: 'Cyclone Shrestha', email: 'cyclone@example.test', phone: '' },
  });
  assert.equal(init.pidx, 'pidx_test_123');
  assert.equal(sentBody.amount, 28250);
  assert.deepEqual(sentBody.customer_info, { name: 'Cyclone Shrestha', email: 'cyclone@example.test' });

  respond(khalti({ pidx: 'pidx_test_123', total_amount: 28250, transaction_id: 'txn_khalti_999', fee: 0 }));
  const lookup = await verifyKhaltiPayment('pidx_test_123', { amount: 282.5 });
  assert.equal(lookup.status, 'Completed');
  assert.equal(lookup.totalAmount, 282.5);
  assert.equal(lookup.transactionId, 'txn_khalti_999');

  await assert.rejects(
    initiateKhaltiPayment({ amount: 100, orderId: uuid, customer: { name: 'Bad\nName' } }),
    (err) => err.message === 'Invalid customer' && err.definitive === true,
  );
});

test('signed eSewa callbacks normalize and bind all expected payment details', () => {
  assert.deepEqual(verifyEsewaCallback(encode(callback()), { transactionUuid: uuid, amount: 100.25 }), {
    verified: true, requiresLookup: true, data: { transactionCode: '000AWEO', status: 'COMPLETE',
      totalAmount: 100.25, transactionUuid: uuid, productCode: 'EPAYTEST' },
  });
  for (const expected of [{ transactionUuid: 'other' }, { productCode: 'other' }, { amount: 100 },
    { transactionCode: 'other' }, { amount: 100, totalAmount: 100.25 },
    { transactionUuid: uuid, orderId: 'other' }, null]) {
    assert.equal(verifyEsewaCallback(encode(callback()), expected).verified, false);
  }
});

test('eSewa rejects tampering, incomplete/reordered signed lists and malformed schemas', () => {
  for (const patch of [{ product_code: 'OTHER' }, { status: 'PENDING' }, { total_amount: true },
    { total_amount: '100.251' }, { transaction_uuid: {} }, { transaction_code: '' }, { extra: 'unsigned' },
    { signed_field_names: 'total_amount' }, { signed_field_names: fields.split(',').reverse().join(',') },
    { signed_field_names: fields + ',status' }]) {
    assert.equal(verifyEsewaCallback(encode(callback(patch))).verified, false);
  }
  for (const patch of [{ total_amount: '999.00' }, { signature: 'AAAA' },
    { signature: Buffer.alloc(32).toString('base64') }, { signature: {} }]) {
    assert.equal(verifyEsewaCallback(encode({ ...callback(), ...patch })).verified, false);
  }
  for (const encoded of ['', 'not base64', 'e30=', encode([]), 'A'.repeat(16388)]) {
    assert.equal(verifyEsewaCallback(encoded).verified, false);
  }
  const json = JSON.stringify(callback());
  for (const duplicate of ['"status":"PENDING",', '"st\\u0061tus":"PENDING",']) {
    const encoded = Buffer.from('{' + duplicate + json.slice(1)).toString('base64');
    assert.equal(verifyEsewaCallback(encoded).verified, false);
  }
});

test('eSewa lookup binds UUID, merchant, amount and optional callback reference', async () => {
  for (const patch of [{ transaction_uuid: 'other' }, { product_code: 'other' }, { total_amount: 99 },
    { status: 'SUCCESS' }, { ref_id: null }, { ref_id: 'other' }]) {
    respond(esewa(patch));
    await assert.rejects(checkEsewaTransactionStatus(uuid, 100.25, { refId: '000AWEO' }));
  }
  for (const status of ['PENDING', 'FULL_REFUND', 'PARTIAL_REFUND', 'CANCELED', 'NOT_FOUND', 'AMBIGUOUS']) {
    respond(esewa({ status, ref_id: null }));
    assert.equal((await checkEsewaTransactionStatus(uuid, 100.25)).status, status);
  }
});

test('HTTP, malformed JSON and transport errors fail closed without provider details', async () => {
  for (const status of [301, 400, 401, 403, 429, 500]) {
    respond({ ...khalti(), secret: 'sensitive-provider-body' }, status);
    await assert.rejects(verifyKhaltiPayment('payment123'), { message: 'Payment gateway rejected the request' });
    respond(esewa(), status);
    await assert.rejects(checkEsewaTransactionStatus(uuid, 100.25), { message: 'Payment gateway rejected the request' });
  }
  for (const fetch of [async () => { throw new Error('sensitive-request-details'); },
    async () => ({ status: 200, json: async () => { throw new Error('sensitive-response'); } }),
    async () => ({ status: 200, json: async () => [] })]) {
    globalThis.fetch = fetch;
    await assert.rejects(verifyKhaltiPayment('payment123'), { message: 'Payment gateway request failed' });
  }
});

test('deadline aborts stalled fetch and stalled response body without real waiting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const stalledBody of [false, true]) {
    let signal;
    globalThis.fetch = async (_url, options) => {
      signal = options.signal;
      return stalledBody ? { status: 200, json: () => new Promise(() => {}) } : new Promise(() => {});
    };
    const pending = verifyKhaltiPayment('payment123');
    const rejected = assert.rejects(pending, { message: 'Payment gateway request failed' });
    await Promise.resolve();
    t.mock.timers.tick(8000);
    await rejected;
    assert.equal(signal.aborted, true);
  }
});

test('connection checks require documented authenticated not-found response', async () => {
  respond({ detail: 'Not found.', error_key: 'validation_error' }, 404);
  assert.deepEqual(await checkKhaltiConnection(), { connected: true });
  respond({ detail: 'Invalid token.' }, 401);
  assert.equal((await checkKhaltiConnection()).connected, false);
});

test('payment URL overrides take precedence and legacy client lists use their first entry', async () => {
  process.env.CLIENT_URL = ' https://first.invalid/ , https://second.invalid';
  respond({ pidx: 'payment123', payment_url: 'https://test-pay.khalti.com/?pidx=payment123',
    expires_at: '2030-01-01', expires_in: 1800 }, 200, (_url, options) => {
    assert.equal(JSON.parse(options.body).website_url, 'https://first.invalid');
  });
  await initiateKhaltiPayment({ amount: 100, orderId: uuid });
  process.env.PAYMENT_SERVER_URL = 'https://callbacks.invalid/';
  process.env.PAYMENT_CLIENT_URL = 'https://checkout.invalid/';
  respond({ pidx: 'payment123', payment_url: 'https://test-pay.khalti.com/?pidx=payment123',
    expires_at: '2030-01-01', expires_in: 1800 }, 200, (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.website_url, 'https://checkout.invalid');
    assert.equal(body.return_url, 'https://callbacks.invalid/api/v1/webhooks/khalti/verify');
  });
  await initiateKhaltiPayment({ amount: 100, orderId: uuid });
  const { formData } = generateEsewaPaymentData({ amount: 100, orderId: uuid });
  assert.equal(formData.success_url, 'https://callbacks.invalid/api/v1/webhooks/esewa/verify');
  assert.equal(formData.failure_url, `https://callbacks.invalid/api/v1/webhooks/esewa/failure?reference=${uuid}`);
});

test('missing URLs and invalid explicit overrides disable checkout without fallback', () => {
  for (const key of ['PAYMENT_SERVER_URL', 'PAYMENT_CLIENT_URL']) {
    for (const value of ['', 'https://one.invalid,https://two.invalid', 'https://user:pass@site.invalid',
      'https://site.invalid/?redirect=other', 'https://site.invalid/#hash', 'https://site.invalid/with space']) {
      process.env[key] = value;
      assert.equal(getPaymentGatewayConfig().khalti.enabled, false);
      assert.equal(getPaymentGatewayConfig().esewa.enabled, false);
      assert.throws(() => generateEsewaPaymentData({ amount: 100, orderId: uuid }), /redirect configuration/);
    }
    delete process.env[key];
  }
  delete process.env.SERVER_URL;
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false);
  assert.equal(getPaymentGatewayConfig().khalti.enabled, false);
});

test('production disables each public eSewa credential independently and retains explicit testMode', () => {
  process.env.ESEWA_ENV = 'production';
  process.env.ESEWA_SECRET_KEY = 'offline-merchant-signing-4a7b8c';
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false); // EPAYTEST alone
  assert.equal(getPaymentGatewayConfig().esewa.testMode, false);
  process.env.ESEWA_PRODUCT_CODE = 'MERCHANT123';
  process.env.ESEWA_SECRET_KEY = secret;
  assert.equal(getPaymentGatewayConfig().esewa.enabled, false); // public secret alone
  for (const key of ['05bf95cc57244045b8df5fad06748dab', 'live_secret_key_68791341fdd94846a146f0457ff7b455']) {
    process.env.KHALTI_ENV = 'production';
    process.env.KHALTI_SECRET_KEY = key;
    assert.equal(getPaymentGatewayConfig().khalti.enabled, false);
    assert.equal(getPaymentGatewayConfig().khalti.testMode, false);
  }
});

test('eSewa adapter requires merchant product even without expected details', async () => {
  for (const product_code of ['OTHER', undefined, null, 123]) {
    respond(esewa({ product_code }));
    await assert.rejects(checkEsewaTransactionStatus(uuid, 100.25), /Payment details mismatch/);
  }
});

test('only recognized initiation rejections are definitive and redacted', async () => {
  const cases = [
    [400, { error_key: 'validation_error', amount: ['sensitive validation detail'] }],
    [422, { error_key: 'validation_error', return_url: ['sensitive validation detail'] }],
    [401, { detail: 'Invalid token.', status_code: 401 }],
    [403, { detail: 'Authentication credentials were not provided.' }],
  ];
  for (const [status, body] of cases) {
    respond(body, status);
    await assert.rejects(initiateKhaltiPayment({ amount: 100, orderId: uuid }), error => {
      assert.equal(error.message, 'Payment gateway rejected the request');
      assert.equal(error.code, 'GATEWAY_REJECTED');
      assert.equal(error.definitive, true);
      assert.equal(error.cause, undefined);
      assert.equal(JSON.stringify(error).includes('sensitive'), false);
      return true;
    });
    // Identical HTTP errors during lookup must not release the payment attempt.
    await assert.rejects(verifyKhaltiPayment('payment123'), error => {
      assert.equal(error.definitive, undefined);
      assert.equal(error.code, undefined);
      return true;
    });
  }
});

test('unknown initiation outcomes never claim definitive rejection or retry', async t => {
  const ambiguous = error => {
    assert.equal(error.definitive, undefined);
    assert.equal(error.code, undefined);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.message, /sensitive/);
    return true;
  };
  for (const [status, body] of [
    [500, { error_key: 'validation_error', amount: ['sensitive'] }],
    [429, { detail: 'Invalid token.' }], [400, { detail: 'sensitive unknown failure' }],
    [401, { detail: 'sensitive unknown failure' }], [403, { detail: 'sensitive unknown failure' }],
    [422, { error_key: 'validation_error' }], [200, {}],
  ]) {
    let calls = 0;
    respond(body, status, () => { calls++; });
    await assert.rejects(initiateKhaltiPayment({ amount: 100, orderId: uuid }), ambiguous);
    assert.equal(calls, 1);
  }
  for (const fetch of [async () => { throw new Error('sensitive network error'); },
    async () => ({ status: 400, json: async () => { throw new Error('sensitive parse error'); } })]) {
    globalThis.fetch = fetch;
    await assert.rejects(initiateKhaltiPayment({ amount: 100, orderId: uuid }), ambiguous);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = () => new Promise(() => {});
  const pending = assert.rejects(initiateKhaltiPayment({ amount: 100, orderId: uuid }), ambiguous);
  t.mock.timers.tick(8000);
  await pending;
});
