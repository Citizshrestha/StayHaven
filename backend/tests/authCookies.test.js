import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import {
  authCookieBase,
  ACCESS_COOKIE_MAX_AGE,
  SESSION_DURATION_MS,
  setScopedRefreshCookies,
  readScopedRefreshCookie,
  clearScopedRefreshCookies,
} from '../utils/cookies.js';
import { generateAccessToken, resolveAccessTokenExpire } from '../utils/tokenUtils.js';

// Guest and staff refresh cookies must survive the cross-site hop between the
// Vercel frontend and the Render API in production.
test('auth cookies are SameSite=None; Secure in production and Lax locally', () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.deepEqual(authCookieBase(), { httpOnly: true, secure: true, sameSite: 'None' });
    process.env.NODE_ENV = 'development';
    assert.deepEqual(authCookieBase(), { httpOnly: true, secure: false, sameSite: 'Lax' });
  } finally {
    process.env.NODE_ENV = previous;
  }
});

test('no auth controller hard-codes SameSite=Strict any more', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['../controllers/authController.js', '../controllers/staffController.js']) {
    const src = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /sameSite:\s*["']Strict["']/i, file);
  }
});

test('access tokens default to a 24-hour persistent session (upgrading legacy 1h JWT_EXPIRE)', () => {
  const prev = {
    expire: process.env.JWT_EXPIRE,
    sessionExpire: process.env.JWT_SESSION_EXPIRE,
    secret: process.env.JWT_ACCESS_SECRET,
  };
  try {
    process.env.JWT_ACCESS_SECRET = 'cookie-unit-test-access-secret-32-chars!!';
    delete process.env.JWT_SESSION_EXPIRE;
    delete process.env.JWT_EXPIRE;
    assert.equal(resolveAccessTokenExpire(), '24h');
    assert.equal(ACCESS_COOKIE_MAX_AGE, 24 * 60 * 60 * 1000);
    assert.equal(SESSION_DURATION_MS, 24 * 60 * 60 * 1000);

    // Legacy 1h deployment env var automatically upgrades to 24h
    process.env.JWT_EXPIRE = '1h';
    assert.equal(resolveAccessTokenExpire(), '24h');
    const decoded = jwt.verify(generateAccessToken('507f1f77bcf86cd799439011'), process.env.JWT_ACCESS_SECRET);
    assert.equal(decoded.exp - decoded.iat, 24 * 60 * 60);

    // Explicit JWT_SESSION_EXPIRE override still works
    process.env.JWT_SESSION_EXPIRE = '12h';
    assert.equal(resolveAccessTokenExpire(), '12h');
  } finally {
    for (const [k, v] of [['JWT_EXPIRE', prev.expire], ['JWT_SESSION_EXPIRE', prev.sessionExpire], ['JWT_ACCESS_SECRET', prev.secret]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('staff and guest refresh cookies stay isolated when both portals are signed in together', () => {
  const jar = {};
  const res = {
    cookie(name, val, opts) {
      jar[name] = { val, opts };
      return this;
    },
  };
  setScopedRefreshCookies(res, 'staff', 'staff-rt');
  setScopedRefreshCookies(res, 'guest', 'guest-rt');
  const cookies = Object.fromEntries(Object.entries(jar).map(([k, v]) => [k, v.val]));
  assert.equal(readScopedRefreshCookie({ cookies }, 'staff'), 'staff-rt');
  assert.equal(readScopedRefreshCookie({ cookies }, 'guest'), 'guest-rt');

  // Logging out of staff clears staffRefreshToken without wiping guestRefreshToken
  const cleared = {};
  clearScopedRefreshCookies(
    { cookie(name, val, opts) { cleared[name] = { val, opts }; } },
    { cookies },
    'staff'
  );
  assert.equal(cleared.staffRefreshToken?.val, '');
  assert.equal(cleared.guestRefreshToken, undefined);
  assert.equal(cleared.refreshToken, undefined);
});
