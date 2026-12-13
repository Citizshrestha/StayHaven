import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The Content-Security-Policy is the main guard for the 24-hour sign-in tokens
// kept in the browser: it stops injected scripts from running at all.
const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const nginx = readFileSync(new URL('../frontend/nginx.conf', import.meta.url), 'utf8');

const parse = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean)
  .map((d) => { const [name, ...values] = d.split(/\s+/); return [name, values]; }));

const vercelCsp = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy')?.value;
const nginxCsps = [...nginx.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)].map((m) => m[1]);

test('Vercel and Docker both send a Content-Security-Policy', () => {
  assert.ok(vercelCsp, 'vercel.json sets the header');
  assert.ok(nginxCsps.length >= 2, 'nginx sets it on the server and on the index.html location');
  assert.equal(new Set(nginxCsps).size, 1, 'nginx uses one policy everywhere');
});

test('scripts are locked down', () => {
  for (const csp of [vercelCsp, nginxCsps[0]]) {
    const p = parse(csp);
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", '*', 'https:', 'data:', "'strict-dynamic'"]) {
      assert.ok(!p['script-src'].includes(bad), `script-src must not allow ${bad}`);
    }
    assert.deepEqual(p['object-src'], ["'none'"]);
    assert.deepEqual(p['frame-ancestors'], ["'none'"]);
    assert.deepEqual(p['base-uri'], ["'self'"]);
    assert.ok(!p['connect-src'].includes('*') && !p['connect-src'].includes('https:'), 'connect-src lists hosts');
  }
});

test('the two policies only differ in where the API lives', () => {
  const v = parse(vercelCsp);
  const n = parse(nginxCsps[0]);
  for (const name of new Set([...Object.keys(v), ...Object.keys(n)])) {
    if (name === 'connect-src') continue;
    assert.deepEqual(v[name], n[name], `${name} matches`);
  }
  // Vercel pins the API in vercel.json. Docker fills in the sources at build time.
  assert.ok(v['connect-src'].some((s) => s.startsWith('https://')) && v['connect-src'].some((s) => s.startsWith('wss://')));
  const apiBase = 'https://stayhaven-pey7.onrender.com';
  assert.ok(v['connect-src'].includes(apiBase), `update vercel.json connect-src if the API moves from ${apiBase}`);
});

test('the Docker build emits exact API and Socket.IO sources in both Nginx policies', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'stayhaven-nginx-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const render = fileURLToPath(new URL('../config/renderNginx.mjs', import.meta.url));
  for (const [api, socket, expected] of [
    ['https://stay.example.test', '', ['https://stay.example.test', 'wss://stay.example.test']],
    ['https://api.example.test:8443/', '', ['https://api.example.test:8443', 'wss://api.example.test:8443']],
    ['https://api.example.test', 'https://live.example.test', ['https://api.example.test', 'https://live.example.test', 'wss://live.example.test']],
  ]) {
    execFileSync(process.execPath, [render], { cwd, env: {
      VITE_API_BASE_URL: api, VITE_API_URL: new URL('/api/v1', api).href, VITE_SOCKET_URL: socket,
    } });
    const output = readFileSync(join(cwd, 'default.conf.template'), 'utf8');
    assert.ok(output.includes('${BACKEND_HOST}:${BACKEND_PORT}'));
    assert.ok(!output.includes('__CONNECT_SOURCES__'));
    const headers = [...output.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)];
    assert.equal(headers.length, 2);
    for (const [, csp] of headers) {
      assert.deepEqual(parse(csp)['connect-src'], ["'self'", ...expected, 'https://accounts.google.com/gsi/']);
    }
  }
});

test('payment and sign-in providers stay allowed', () => {
  const p = parse(vercelCsp);
  assert.ok(p['form-action'].includes('https://epay.esewa.com.np') && p['form-action'].includes('https://rc-epay.esewa.com.np'), 'eSewa checkout form');
  assert.ok(!JSON.stringify(p).includes('stripe.com'), 'no card provider is loaded');
  assert.ok(p['script-src'].includes('https://accounts.google.com/gsi/client'), 'Google sign-in');
});
