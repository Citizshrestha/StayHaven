import test from 'node:test';
import assert from 'node:assert/strict';
import { registrationProblem, walkInOverride, failedCheckIns } from '../src/features/staff/reception/registration/checkInFeedback.js';

const missing = ['Adult 1 needs a passport'];
const response = canOverride => ({
  status: 409,
  data: { code: 'REGISTRATION_INCOMPLETE', data: { missing, canOverride } },
});

test('walk-in requires explicit server approval and a written reason for an exception', () => {
  assert.equal(registrationProblem(undefined), null);
  assert.equal(registrationProblem({ ...response(true), status: 403 }), null);
  assert.equal(registrationProblem({ status: 409, data: { code: 'ROOM_OCCUPIED' } }), null);
  for (const denied of [false, undefined, 'true']) {
    const problem = registrationProblem(response(denied));
    assert.deepEqual(problem.missing, missing);
    assert.equal(walkInOverride({ ...problem, reason: 'Valid length' }), null);
  }
  const granted = registrationProblem(response(true));
  assert.equal(walkInOverride(granted), null);
  for (const reason of ['', '   ', 'ab     c', 'abcd', 'a'.repeat(301)]) {
    assert.equal(walkInOverride({ ...granted, reason }), null);
  }
  for (const reason of ['12345', 'x'.repeat(300)]) {
    assert.deepEqual(walkInOverride({ ...granted, reason }), { reason });
  }
  assert.deepEqual(walkInOverride({ ...granted, reason: '  Verify\n   later ' }), { reason: 'Verify later' });
});

test('bulk failures match the right arrival by record, independently of order and guest name', () => {
  const arrivals = [
    { recordId: 'a', bookingId: 'BK1', guest: { name: 'Guest' }, room: { number: '203' } },
    { _id: 'b', bookingId: 'BK2', guest: { name: 'Guest' }, room: { number: '208' } },
  ];
  const failed = [
    { bookingId: 'b', reason: 'Register the guests first' },
    { bookingId: 'a', reason: 'Room occupied' },
    { bookingId: 'missing', reason: 'Booking unavailable' },
  ];
  const results = failedCheckIns(failed, arrivals);
  assert.deepEqual(results.map(row => row.label), ['BK2 · Guest · Room 208', 'BK1 · Guest · Room 203', 'Booking unavailable']);
  assert.deepEqual(results.map(row => row.reason), failed.map(row => row.reason));
  assert.equal(results[0].item, arrivals[1]);
  assert.equal(results[2].item, undefined);
  assert.deepEqual(failedCheckIns([], arrivals), []);
});
