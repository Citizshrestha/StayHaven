import test from 'node:test';
import assert from 'node:assert/strict';
import * as browser from '@sentry/browser';
import { installMonitoring, sanitizeBrowserEvent } from '../src/core/utils/sentry.js';

const origin = 'https://example.invalid';
const checkId = 'f'.repeat(32);
const release = 'a'.repeat(40);
const dsn = 'https://abc@o1.ingest.de.sentry.io/1';

test('frontend reports only bundle locations, never user or request context', () => {
  const secret = 'private-fixture';
  const event = sanitizeBrowserEvent({
    request: { url: origin + '?key=' + secret }, user: { email: secret }, extra: { token: secret },
    breadcrumbs: [{ message: secret }], contexts: { react: { componentStack: secret } },
    exception: { values: [{ type: secret, value: secret, stacktrace: { frames: [
      { filename: origin + '/assets/index-BYEa132d.js', lineno: 1, colno: 20, vars: { guest: secret } },
      { filename: origin + '/assets/index-BYEa132d.js?' + secret, lineno: 1 },
      { filename: 'https://other.invalid/assets/private-fixture-12345678.js', lineno: 1 },
    ] } }] },
  }, origin, release);
  assert.ok(!JSON.stringify(event).includes(secret));
  assert.equal(event.exception.values[0].value, 'Error in /assets/index-BYEa132d.js:1:20');
  assert.equal(event.exception.values[0].stacktrace.frames.length, 1);
  assert.equal(sanitizeBrowserEvent({ message: secret }, origin), null);
});

test('production check and React/browser failures use scrubbed SDK envelopes', async () => {
  const listeners = {};
  const win = { location: { origin, hash: '' }, addEventListener: (name, fn) => { listeners[name] = fn; } };
  assert.equal(installMonitoring(win, {}), undefined);
  const sent = [];
  let loads = 0;
  const load = async () => {
    loads++;
    return {
      init(options) {
        assert.equal(options.defaultIntegrations, false);
        assert.equal(options.transportOptions.fetchOptions.referrerPolicy, 'no-referrer');
        browser.init({ ...options, transport: () => ({
          send: async envelope => { sent.push(envelope); return { statusCode: 200 }; },
          flush: async () => true,
        }) });
      },
      captureException: browser.captureException,
    };
  };
  installMonitoring(win, { dsn, checkId, release }, load);
  assert.equal(loads, 0);
  win.location.hash = '#sentry-check-' + checkId;
  const root = installMonitoring(win, { dsn, checkId, release }, load);
  const error = new TypeError('private-fixture');
  root.onCaughtError(error);
  const errorId = 'ERR-1797611529295-zllqowpki';
  win.Sentry.captureException(error, { tags: { errorId, guest: 'private-fixture' } });
  listeners.error({ error });
  listeners.error({ error: new Error('private-fixture'), filename: 'chrome-extension://test' });
  listeners.unhandledrejection({ reason: new RangeError('private-fixture') });
  await new Promise(resolve => setImmediate(resolve));
  await browser.flush(2000);
  assert.equal(loads, 1);
  assert.equal(sent.length, 3);
  assert.ok(!JSON.stringify(sent).includes('private-fixture'));
  const events = sent.map(e => e[1][0][1]);
  assert.equal(events[0].event_id, checkId);
  assert.equal(events[0].exception.values[0].value, 'StayHaven frontend delivery check');
  assert.ok(events.every(e => e.environment === 'production' && e.release === release));
  assert.equal(events[1].exception.values[0].type, 'TypeError');
  assert.deepEqual(events[1].tags, { errorId });
  await browser.close();
});
