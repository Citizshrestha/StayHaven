import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { notificationGroup, notificationTarget, filterNotifications, NOTIFICATION_TABS } from '../src/features/staff/reception/lib/notificationRoutes.js';

const VIEWS = ['dashboard', 'bookings', 'checkinout', 'rooms', 'guests', 'orders', 'restaurantBills', 'billing', 'guestEmails', 'reports', 'staff', 'settings'];

test('a guest service request opens on the dashboard, ready to assign', () => {
  const n = { type: 'guest_request', title: 'Room 2: Towels / toiletries', payload: { requestId: 'abc123', roomNumber: '2' } };
  assert.deepEqual(notificationTarget(n, VIEWS), { view: 'dashboard', requestId: 'abc123' });
  assert.equal(notificationGroup(n), 'request');
  assert.equal(filterNotifications([n], 'request').length, 1, 'shows under Requests');
});

test('every notification lands in a tab and opens the right page', () => {
  const cases = [
    [{ type: 'new_order', payload: {} }, 'request', 'orders'],
    [{ type: 'waiter_call', payload: { view: 'restaurantBills' } }, 'request', 'restaurantBills'],
    [{ type: 'message', payload: {} }, 'request', 'messages'],
    [{ type: 'booking_confirmed', payload: { stage: 'paid' } }, 'booking', 'bookings'],
    [{ type: 'booking_confirmed', payload: { stage: 'awaiting_transfer' } }, 'booking', 'billing'],
    [{ type: 'booking_cancelled', payload: { view: 'bookings' } }, 'booking', 'bookings'],
    [{ type: 'booking_cancelled', payload: { refundId: 'r1' }, actionUrl: '/reception-dashboard#billing' }, 'payment', 'billing'],
    [{ type: 'payment_received', payload: { view: 'billing', verify: true } }, 'payment', 'billing'],
    [{ type: 'system', payload: { paymentAttemptId: 'unconfirmed', view: 'billing' } }, 'payment', 'billing'],
    [{ type: 'payment_received', payload: { view: 'orders' } }, 'payment', 'orders'],
    [{ type: 'payment_failed', payload: {} }, 'payment', 'billing'],
    [{ type: 'system', payload: {} }, 'other', null],
  ];
  for (const [n, group, view] of cases) {
    assert.equal(notificationGroup(n), group, `${n.type} group`);
    assert.equal(notificationTarget(n, VIEWS)?.view ?? null, view, `${n.type} target`);
  }
  // Nothing is hidden: the tabs together cover every notification.
  const all = cases.map(([n]) => n);
  const covered = NOTIFICATION_TABS.filter((t) => t.id !== 'all').reduce((sum, t) => sum + filterNotifications(all, t.id).length, 0);
  assert.equal(covered, all.length);
  // A page that is switched off is never opened.
  assert.equal(notificationTarget({ type: 'payment_received', payload: { view: 'housekeeping' } }, VIEWS)?.view, 'billing');
});

test('the reception header is shown on every page with the page name', async () => {
  const shell = await readFile(new URL('../src/features/staff/reception/pages/ReceptionDashboard.jsx', import.meta.url), 'utf8');
  assert.match(shell, /<ReceptionTopbar[\s\S]*activeView=\{state\.activeView\}/);
  assert.ok(shell.indexOf('<ReceptionTopbar') < shell.indexOf('{renderContent()}'), 'above every page');
  const dash = await readFile(new URL('../src/features/staff/reception/pages/DashboardContent.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(dash, /className="sh-topbar"/, 'no second header on the dashboard');
  assert.match(dash, /assignGuestRequest\(r\._id, staff\?\._id\)/, 'requests can go to a chosen staff member');
});

test('staff sidebars show the hotel logo', async () => {
  for (const file of ['reception/pages/Sidebar.jsx', 'kitchen/pages/Sidebar.jsx', 'waiter/pages/Sidebar.jsx']) {
    const src = await readFile(new URL(`../src/features/staff/${file}`, import.meta.url), 'utf8');
    assert.match(src, /useHotelBrand\(/, file);
  }
});
