import test from 'node:test';
import assert from 'node:assert/strict';
import { getFrontendUrl } from '../utils/frontendUrl.js';

const KEYS = ['FRONTEND_URL', 'CLIENT_URL', 'NODE_ENV'];

const withEnv = (env, fn) => {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  try {
    fn();
  } finally {
    KEYS.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  }
};

test('FRONTEND_URL wins and loses trailing slashes', () => {
  withEnv({ FRONTEND_URL: 'https://app.example.com/', CLIENT_URL: 'http://localhost:5173' }, () => {
    assert.equal(getFrontendUrl(), 'https://app.example.com');
  });
});

test('production uses the first https origin from CLIENT_URL, skipping localhost', () => {
  withEnv({ NODE_ENV: 'production', CLIENT_URL: 'http://localhost:5173, https://stay-haven-eight.vercel.app ,https://other.app' }, () => {
    assert.equal(getFrontendUrl(), 'https://stay-haven-eight.vercel.app');
  });
});

test('development uses the first CLIENT_URL entry', () => {
  withEnv({ NODE_ENV: 'development', CLIENT_URL: 'http://localhost:5174,https://x.app' }, () => {
    assert.equal(getFrontendUrl(), 'http://localhost:5174');
  });
});

test('falls back to localhost when nothing is set', () => {
  withEnv({}, () => {
    assert.equal(getFrontendUrl(), 'http://localhost:5173');
  });
});
