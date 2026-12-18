import assert from 'node:assert/strict';
import test from 'node:test';
import { registerDay, registerQuery, visitorHosts } from '../src/features/staff/reception/registration/registerFilters.js';

test('default register dates follow Nepal midnight and exports share the same 92-day range', () => {
  assert.equal(registerDay(new Date('2026-12-31T18:14:59Z')), '2026-12-31');
  assert.equal(registerDay(new Date('2026-12-31T18:15:00Z')), '2027-01-01');
  const range = { from: '2026-10-01', to: '2026-12-31' };
  assert.deepEqual(registerQuery({ ...range, foreign: true, inside: true }), { ...range, foreign: '1' });
  assert.deepEqual(registerQuery({ ...range, visitors: true, foreign: true }), range);
  assert.deepEqual(registerQuery({ visitors: true, inside: true, foreign: true }), { inside: '1' });
  assert.match(registerQuery({ ...range, to: '2027-01-01' }).error, /92/);
  assert.ok(registerQuery({ ...range, to: '2026-09-30' }).error);
  assert.ok(registerQuery({ ...range, from: '' }).error);
});

test('visitor hosts include occupied rooms from later pages, ordered by number without duplicates', async () => {
  const stay = (_id, number, status = 'Checked In') => ({ _id, room: { number }, guest: { name: 'Guest' }, status });
  const calls = [];
  const rooms = await visitorHosts(async ({ status, cursor }) => {
    assert.equal(status, 'Checked In');
    calls.push(cursor);
    if (!cursor) return { data: [stay('a', '102'), stay('b', '103', 'Checked Out')], pagination: { nextCursor: 'next' } };
    return { data: [stay('a', '102'), stay('c', ''), stay('d', '9')] };
  }, () => false);
  assert.deepEqual(calls, [undefined, 'next']);
  assert.deepEqual(rooms, [{ id: 'd', name: 'Guest', room: '9' }, { id: 'a', name: 'Guest', room: '102' }]);
});

test('closing visitor sign-in cancels further host lookups', async () => {
  const hosts = await visitorHosts(async () => ({ data: [], pagination: { nextCursor: 'unused' } }), () => true);
  assert.deepEqual(hosts, []);
});
