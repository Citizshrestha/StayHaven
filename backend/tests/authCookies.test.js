import test from 'node:test';
import assert from 'node:assert/strict';
import { authCookieBase } from '../utils/cookies.js';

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
