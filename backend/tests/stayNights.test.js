import test from 'node:test';
import assert from 'node:assert/strict';
import { stayNights } from '../utils/stayNights.js';
import { validateStayDates } from '../services/bookingAvailability.js';

test('bill calendar nights across Nepal midnight, including short and same-day stays', () => {
  const start = '2030-01-01T18:14:59.999Z';
  assert.equal(stayNights(start, '2030-01-02T18:15:00Z'), 2);
  assert.equal(stayNights('2030-01-01T18:15:00Z', '2030-01-02T18:14:59Z'), 1);
  assert.equal(stayNights('2032-02-28', '2032-03-01'), 2);
  assert.equal(stayNights(start, start), 0);
  assert.equal(stayNights(start, 'invalid'), 0);
});

test('walk-ins use the hotel arrival date and keep a date-only checkout across DST', () => {
  assert.equal(stayNights('2030-03-10T04:45:00Z', new Date('2030-03-11'), 'America/New_York'), 2);
});

test('a fraction of a second does not push a 365-night stay over the limit', () => {
  const start = new Date(Date.now() + 86400000);
  start.setUTCHours(12, 0, 0, 0);
  const end = nights => new Date(+start + nights * 86400000 + 1);
  assert.doesNotThrow(() => validateStayDates(start, end(365)));
  assert.throws(() => validateStayDates(start, end(366)), /365 nights/);
  assert.throws(() => validateStayDates(start, start), /365 nights/);
});
