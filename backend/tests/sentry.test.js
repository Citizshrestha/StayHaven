import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import express from 'express';
import * as Sentry from '@sentry/node';
import { checkSentryDelivery, initSentry, sanitizeEvent, sentryConfigured, sentryErrorHandler } from '../config/sentry.js';

test('error telemetry contains only safe source metadata', () => {
  const unsafe = 'synthetic-private-value';
  const event = sanitizeEvent({
    request: { url: unsafe, headers: { cookie: unsafe }, data: { guest: { phone: unsafe } } },
    extra: { token: unsafe }, tags: { guest: unsafe }, user: { email: unsafe },
    breadcrumbs: [{ message: unsafe }], contexts: { data: unsafe },
    exception: { values: [{ type: 'TypeError', value: unsafe, stacktrace: { frames: [
      { filename: '/app/services/bill.js', lineno: 22, vars: { password: unsafe }, context_line: unsafe },
      { filename: '/app/node_modules/vendor/utils/' + unsafe + '.js', lineno: 1 },
    ] } }] },
  });
  assert.doesNotMatch(JSON.stringify(event), /synthetic-private-value/);
  assert.deepEqual(event.exception.values[0].stacktrace.frames, [{ filename: 'services/bill.js', lineno: 22, in_app: true }]);
  assert.equal(sanitizeEvent({ message: unsafe }), null);
});

test('loopback SDK delivery, opt-in smoke event and Express errors', async t => {
  const previous = { ...process.env };
  const payloads = [];
  const sink = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    payloads.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(buf) : buf).toString());
    res.end('{}');
  });
  const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const app = express();
  const http = createServer(app);
  t.after(async () => {
    await Sentry.close(2000);
    http.close();
    sink.close();
    process.env = previous;
  });
  await listen(sink);
  delete process.env.SENTRY_DSN;
  delete process.env.SENTRY_CHECK_ID;
  initSentry();
  assert.equal(sentryConfigured(), false);
  process.env.NODE_ENV = 'production';
  process.env.SENTRY_DSN = 'http://abc@127.0.0.1:' + sink.address().port + '/1';
  process.env.RENDER_GIT_COMMIT = 'a'.repeat(40);
  initSentry();
  assert.equal(sentryConfigured(), true);
  checkSentryDelivery();
  process.env.SENTRY_CHECK_ID = 'b'.repeat(32);
  checkSentryDelivery();
  checkSentryDelivery();
  app.get('/:code', (req, res, next) => next(Object.assign(new TypeError('private-fixture'), { status: Number(req.params.code) })));
  app.use(sentryErrorHandler());
  app.use((err, req, res, _next) => res.status(err.status).end());
  await listen(http);
  for (const code of [403, 500]) {
    const result = await fetch('http://127.0.0.1:' + http.address().port + '/' + code + '?q=private-fixture');
    assert.equal(result.status, code);
  }
  Sentry.startSpan({ name: 'private-fixture' }, () => {});
  await Sentry.flush(3000);
  assert.equal(payloads.length, 2);
  assert.doesNotMatch(payloads.join(''), /private-fixture|transaction_info|http.request/);
  const events = payloads.map(raw => JSON.parse(raw.split('\n')[2]));
  const check = events.find(e => e.message === 'StayHaven backend delivery check');
  assert.equal(check.event_id, process.env.SENTRY_CHECK_ID);
  assert.equal(check.environment, 'production');
  assert.equal(check.release, process.env.RENDER_GIT_COMMIT);
  assert.equal(events.find(e => e.exception).exception.values[0].type, 'TypeError');
});
