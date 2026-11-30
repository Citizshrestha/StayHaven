// The receptionist's Reservations list: date filters and opening a booking
// from a notification. Runs in Nepal time, where the front desk works.
process.env.TZ = 'Asia/Kathmandu';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { matchesDateFilter, dateFilterRange } from '../src/features/staff/reception/lib/bookingFilters.js';
import { notificationTarget } from '../src/features/staff/reception/lib/notificationRoutes.js';

const VIEWS = ['dashboard', 'bookings', 'billing', 'orders'];
// 09:40 on 30 Nov 2026, Nepal time: the last day of the month.
const NOW = new Date('2026-11-30T03:55:00Z');

test('This month includes a booking that checks in on the last day', () => {
  // Online bookings save check-in as UTC midnight (05:45 in Nepal).
  assert.equal(matchesDateFilter('2026-11-30T00:00:00.000Z', 'this-month', NOW), true);
  assert.equal(matchesDateFilter('2026-11-29T00:00:00.000Z', 'this-month', NOW), true);
  assert.equal(matchesDateFilter('2026-11-01T00:00:00.000Z', 'this-month', NOW), true);
  // A late check-in time on the last day still counts.
  assert.equal(matchesDateFilter(new Date(2026, 10, 30, 23, 59), 'this-month', NOW), true);
  assert.equal(matchesDateFilter('2026-12-01T00:00:00.000Z', 'this-month', NOW), false);
  assert.equal(matchesDateFilter('2026-10-31T00:00:00.000Z', 'this-month', NOW), false);
});

test('Last month covers its whole last day too', () => {
  assert.equal(matchesDateFilter('2026-10-31T00:00:00.000Z', 'last-month', NOW), true);
  assert.equal(matchesDateFilter(new Date(2026, 9, 31, 22, 0), 'last-month', NOW), true);
  assert.equal(matchesDateFilter('2026-11-30T00:00:00.000Z', 'last-month', NOW), false);
});

test('Today and this week use whole days', () => {
  assert.equal(matchesDateFilter('2026-11-30T00:00:00.000Z', 'today', NOW), true);
  assert.equal(matchesDateFilter('2026-12-01T00:00:00.000Z', 'today', NOW), false);
  const [from, to] = dateFilterRange('this-week', NOW);
  assert.equal(to - from, 7 * 86400000);
  assert.equal(from.getDay(), 0, 'weeks start on Sunday');
  assert.equal(matchesDateFilter('2026-12-05T00:00:00.000Z', 'this-week', NOW), true);
});

test('all time and bad dates', () => {
  assert.equal(matchesDateFilter('2020-01-01', 'all', NOW), true);
  assert.equal(matchesDateFilter('not a date', 'this-month', NOW), false);
});

test('a booking notification opens that booking, not just the list', () => {
  const n = { type: 'booking_confirmed', payload: { bookingId: 'b2', bookingRef: 'SH-5075997209752636', stage: 'paid' } };
  assert.deepEqual(notificationTarget(n, VIEWS), { view: 'bookings', bookingId: 'b2', bookingRef: 'SH-5075997209752636' });
  // Also when the notice names the page itself.
  const cancelled = { type: 'booking_cancelled', payload: { view: 'bookings', bookingId: 'b1' } };
  assert.equal(notificationTarget(cancelled, VIEWS).bookingId, 'b1');
  // A bank transfer to verify still goes to Billing.
  const transfer = { type: 'booking_confirmed', payload: { bookingId: 'b3', stage: 'awaiting_transfer' } };
  assert.deepEqual(notificationTarget(transfer, VIEWS), { view: 'billing' });
  // Older notices without a booking still open the list.
  assert.deepEqual(notificationTarget({ type: 'booking_reminder', payload: {} }, VIEWS), { view: 'bookings' });
});

test('the bell, dashboard and list are wired to open the booking', async () => {
  const read = (p) => readFile(new URL(`../src/features/staff/reception/pages/${p}`, import.meta.url), 'utf8');
  const [topbar, dashboard, list] = await Promise.all([read('ReceptionTopbar.jsx'), read('ReceptionDashboard.jsx'), read('BookingsView.jsx')]);
  assert.match(topbar, /onOpenBooking\(\{ id: target\.bookingId/);
  assert.match(dashboard, /<BookingsView focusBooking=\{focusBooking\} onFocusHandled=/);
  assert.match(list, /matchesDateFilter\(booking\.checkIn, dateFilter\)/);
  assert.match(list, /data-booking-key=/);
  assert.doesNotMatch(list, /getMonth\(\) \+ 1, 0\)/, 'no month range that stops at midnight on the last day');
});
