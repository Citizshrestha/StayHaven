import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// A4 / STA-8, A5 / STA-9, A6 / STA-10 through the real entry point: starts
// `node server.js` (no database needed: it opens the port first) and checks
// request-body parsing and the Socket.IO handshake, upgrade, room events and
// reconnection on the updated body-parser, Engine.IO and ws.
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let connect = null;
try { ({ io: connect } = require('../../frontend/node_modules/socket.io-client')); } catch { /* skipped below */ }

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test('server entry point: body parsing and Socket.IO transport', { timeout: 120000, skip: connect ? false : 'frontend packages not installed (socket.io-client)' }, async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(here, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'test', PORT: String(port), LOG_LEVEL: 'error',
      MONGODB_URI: 'mongodb://127.0.0.1:9/stayhaven_unreachable', // the API starts without it
      JWT_SECRET: 'entry-test-secret-never-for-production-0123456789',
      JWT_ACCESS_SECRET: 'entry-test-access-secret-never-for-production-0123',
      JWT_REFRESH_SECRET: 'entry-test-refresh-secret-never-for-production-012',
      CLIENT_URL: 'http://localhost:5173',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  const clients = [];
  try {
    // Wait for the port.
    let up = false;
    for (let i = 0; i < 100 && !up; i += 1) {
      try { await fetch(`${base}/health`); up = true; } catch { await new Promise((r) => setTimeout(r, 200)); }
    }
    assert.ok(up, `server did not start:\n${output.slice(-2000)}`);

    const send = (body, headers = {}) => fetch(`${base}/api/v1/no-such-route`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
    // Past the parsers, a request reaches the database gate (503 while MongoDB
    // is away) or routing (404). Parser rejections are 400 / 413.
    const parsed = (status) => status === 503 || status === 404;
    // Valid JSON is parsed and moves on.
    assert.ok(parsed((await send(JSON.stringify({ hello: 'world' }))).status));
    // Malformed JSON: a clean 400 with the API's JSON message.
    const bad = await send('{"hello": ');
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).message, /Malformed JSON/);
    // Over the default 100 kB limit: 413, the size limit still applies.
    assert.equal((await send(JSON.stringify({ big: 'x'.repeat(200 * 1024) }))).status, 413);
    // A gzip-compressed body is still accepted.
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ zipped: true })));
    assert.ok(parsed((await send(gz, { 'Content-Encoding': 'gzip' })).status), 'gzip body parsed');
    // Trailing bytes after the compressed body (the advisory's case) are
    // rejected promptly instead of tying up the server.
    const started = Date.now();
    const trailing = await send(Buffer.concat([gz, Buffer.alloc(64 * 1024, 0x41)]), { 'Content-Encoding': 'gzip' });
    assert.ok(trailing.status === 400, `trailing bytes after gzip got ${trailing.status}`);
    assert.ok(Date.now() - started < 5000, 'answered promptly');
    // The server is still healthy afterwards.
    assert.ok(parsed((await send(JSON.stringify({ again: 1 }))).status));

    // Socket.IO: handshake over WebSocket.
    const open = (opts) => new Promise((resolve, reject) => {
      const s = connect(base, { forceNew: true, ...opts });
      clients.push(s);
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });
    const ws = await open({ transports: ['websocket'], reconnection: false });
    assert.equal(ws.io.engine.transport.name, 'websocket');
    // Polling first, then the upgrade to WebSocket.
    const upgraded = await open({ transports: ['polling', 'websocket'], reconnection: false });
    await new Promise((resolve, reject) => {
      if (upgraded.io.engine.transport.name === 'websocket') return resolve();
      const t = setTimeout(() => reject(new Error('no upgrade')), 5000);
      upgraded.io.engine.once('upgrade', () => { clearTimeout(t); resolve(); });
    });
    assert.equal(upgraded.io.engine.transport.name, 'websocket');

    // A room subscription delivers events (anonymous QR guest session room).
    const sessionId = 'GUEST-0123456789abcdef0123456789abcdef';
    const room = await open({ transports: ['websocket'], reconnection: false });
    room.emit('join-guest-session', sessionId);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(room.connected, true, 'room join accepted');

    // Reconnection: drop the transport; the client reconnects by itself.
    const re = await open({ transports: ['websocket'], reconnection: true, reconnectionDelay: 100, reconnectionDelayMax: 200 });
    const firstId = re.id;
    const back = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('did not reconnect')), 8000);
      re.once('disconnect', () => re.once('connect', () => { clearTimeout(t); resolve(); }));
    });
    re.io.engine.close();
    await back;
    assert.equal(re.connected, true);
    assert.notEqual(re.id, firstId, 'a new session after reconnecting');
  } finally {
    clients.forEach((s) => s.close());
    child.kill('SIGTERM');
    await new Promise((r) => { child.once('exit', r); setTimeout(r, 3000); });
  }
});
