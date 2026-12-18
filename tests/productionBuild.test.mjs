import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProductionBuild } from '../config/productionBuild.mjs';
const valid = { VITE_API_BASE_URL: 'https://api.example.com' };
test('allows an HTTPS deployment', () => assert.doesNotThrow(() => validateProductionBuild(valid)));
test('rejects public server secrets even with sandbox overrides', () => {
 assert.throws(() => validateProductionBuild({ ...valid, VITE_PAYMENT_SECRET: 'fixture' }, { allowLocalApi: true }), /server secret/);
 assert.throws(() => validateProductionBuild({ ...valid, VITE_KHALTI_SECRET_KEY: 'fixture' }), /server secret/);
});
test('rejects missing, insecure, local and malformed API origins', () => {
 assert.throws(() => validateProductionBuild({}), /VITE_API_BASE_URL/);
 for (const value of ['http://api.example.com','https://localhost','https://api.example.com/api/v1','https://user:password@api.example.com','https://api.example.com?q=x','nonsense']) {
   assert.throws(() => validateProductionBuild({ VITE_API_BASE_URL: value }), /VITE_API_BASE_URL/);
 }
 assert.doesNotThrow(() => validateProductionBuild({ VITE_API_BASE_URL: 'http://localhost:3000' }, { allowLocalApi: true }));
});

test('CSP sources must be exact hosts and REST paths must stay on the configured API', () => {
 for (const value of ['https://*.example.test', 'https://api.example.test;bad', 'https://$host', 'https://api.example.test\n']) {
   assert.throws(() => validateProductionBuild({ VITE_API_BASE_URL: value }), /VITE_API_BASE_URL/);
   assert.throws(() => validateProductionBuild({ ...valid, VITE_SOCKET_URL: value }), /VITE_SOCKET_URL/);
 }
 assert.throws(() => validateProductionBuild({ ...valid, VITE_API_URL: 'https://other.example.test/api/v1' }), /VITE_API_URL/);
 assert.deepEqual(validateProductionBuild({ VITE_API_BASE_URL: 'http://localhost:8080' }, { allowLocalApi: true }),
   ['http://localhost:8080', 'ws://localhost:8080']);
});

test('vite production builds are validated unless an override is explicitly set', async () => {
 const saved = { ...process.env };
 delete process.env.ALLOW_LOCAL_API_IN_PROD_BUILD;
 delete process.env.LIVE_BUILD;
 delete process.env.VERCEL;
 process.env.VITE_API_BASE_URL = 'http://localhost:3000';
 try {
   const { default: config } = await import('../vite.config.js');
   assert.throws(() => config({ mode: 'production', command: 'build' }), /VITE_API_BASE_URL/);
   process.env.ALLOW_LOCAL_API_IN_PROD_BUILD = 'true';
   assert.doesNotThrow(() => config({ mode: 'production', command: 'build' }));
   delete process.env.ALLOW_LOCAL_API_IN_PROD_BUILD;
   process.env.VERCEL = '1';
   process.env.VITE_API_BASE_URL = 'https://api.example.test';
   process.env.VITE_API_URL = '';
   process.env.VITE_SOCKET_URL = '';
   assert.throws(() => config({ mode: 'production', command: 'build' }), /vercel.json connect-src/);
   process.env.NODE_ENV = 'development';
   process.env.VITE_API_BASE_URL = 'https://stayhaven-pey7.onrender.com';
   assert.doesNotThrow(() => config({ mode: 'production', command: 'build' }));
   assert.equal(process.env.NODE_ENV, 'production');
 } finally {
   for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
   Object.assign(process.env, saved);
 }
});
