import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { apiVersion, SUPPORTED_API_VERSIONS } from '../middleware/apiVersion.js';

const run = (path) => {
  const out = { headers: {}, status: 200, body: null, next: false };
  const res = {
    set(k, v) { out.headers[k] = v; return this; },
    status(c) { out.status = c; return this; },
    json(b) { out.body = b; return this; },
  };
  apiVersion({ path }, res, () => { out.next = true; });
  return out;
};

test('versioned paths pass through with an API-Version header', () => {
  const r = run('/v1/hotels');
  assert.equal(r.next, true);
  assert.equal(r.headers['API-Version'], 'v1');
});

test('unversioned and unknown versions get a 404 that names the supported versions', () => {
  for (const p of ['/content/footer', '/v2/hotels', '/', '/V1/hotels', '/v1x/hotels']) {
    const r = run(p);
    assert.equal(r.next, false, p);
    assert.equal(r.status, 404, p);
    assert.deepEqual(r.body.supportedVersions, SUPPORTED_API_VERSIONS);
  }
});

test('server.js mounts every API router under a supported version', () => {
  const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const mounts = [...src.matchAll(/app\.(?:use|get|post)\(\s*"(\/api\/[^"]*)"/g)].map((m) => m[1]);
  const bad = mounts.filter((m) => m !== '/api/' && m !== '/api' && !/^\/api\/v\d+\//.test(m));
  assert.deepEqual(bad, []);
});
