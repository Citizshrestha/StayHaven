import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

// The maintenance gate must answer guest-facing requests with a 503 while the
// switch is on (it used to throw a ReferenceError that was swallowed, so the
// site silently stayed open).
test('maintenance mode blocks guest-facing requests with a 503', async () => {
  const { PlatformSettings } = await import('../models/platformSettings.model.js');
  const { checkMaintenanceMode } = await import('../middleware/maintenanceMode.js');

  const originalFind = PlatformSettings.findById;
  const state = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });
  PlatformSettings.findById = () => ({ lean: async () => ({ maintenanceMode: true, maintenanceMessage: 'Back at 6 pm' }) });

  const run = (req) => new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); return this; },
    };
    checkMaintenanceMode({ headers: {}, cookies: {}, method: 'GET', ...req }, res, () => resolve({ status: 'next' }));
  });

  try {
    const blocked = await run({ path: '/api/v1/hotels', originalUrl: '/api/v1/hotels' });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.body.maintenanceMode, true);
    assert.equal(blocked.body.message, 'Back at 6 pm');

    const health = await run({ path: '/health', originalUrl: '/health' });
    assert.equal(health.status, 'next', 'health checks stay reachable');
  } finally {
    PlatformSettings.findById = originalFind;
    if (state) Object.defineProperty(mongoose.connection, 'readyState', state);
    else delete mongoose.connection.readyState;
  }
});
