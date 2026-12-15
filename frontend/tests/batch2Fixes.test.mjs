import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { notificationTarget } from '../src/features/guest/dashboard/utils/notificationTarget.js';
import { staffHomeOf } from '../src/core/routes/staffRoleRoutes.js';
import { maintenanceBlocks } from '../src/shared/config/staffRoutes.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, 'src', file), 'utf8');

test('a staff reply in the guest bell opens the chat (#15)', () => {
  assert.equal(notificationTarget({ type: 'message', actionUrl: '/guest-dashboard/chat' }), '/guest-dashboard/chat');
  // Replies sent before the server added actionUrl
  assert.equal(notificationTarget({ type: 'message' }), '/guest-dashboard/chat');
  assert.equal(notificationTarget({ type: 'order_update', actionUrl: '/guest-dashboard/orders' }), '/guest-dashboard/orders');
  assert.equal(notificationTarget({ type: 'order_update' }), null);
  // Server data never navigates outside the portal
  assert.equal(notificationTarget({ type: 'order_update', actionUrl: 'https://evil.example' }), null);
  assert.equal(notificationTarget({ type: 'order_update', actionUrl: '//evil.example' }), null);
});

test('staff sent to the wrong dashboard land on their own, whatever shape the role is stored in (#16)', () => {
  assert.equal(staffHomeOf({ role: 'waiter' }), '/waiter-dashboard');
  assert.equal(staffHomeOf({ role: { name: 'waiter' } }), '/waiter-dashboard');
  assert.equal(staffHomeOf({ role: null, companyRole: 'receptionist' }), '/reception-dashboard');
  assert.equal(staffHomeOf({ role: 'guest' }), null);
});

test('maintenance mode covers saved hotels but never dashboards or sign-in (#17)', () => {
  for (const p of ['/', '/hotels', '/saved-hotels', '/hotels/abc']) assert.equal(maintenanceBlocks(p), true, p);
  for (const p of ['/staff/login', '/waiter-dashboard', '/guest-dashboard/chat', '/guest/login', '/superadmindashboard'])
    assert.equal(maintenanceBlocks(p), false, p);
});

test('batch 2 markup fixes stay fixed (#11, #12, #13, #17)', () => {
  const navbar = read('shared/layout/Navbar.jsx');
  assert.doesNotMatch(navbar, /View cart|ShoppingCart/, '#11 dead cart buttons are gone');

  const modals = read('features/staff/reception/pages/ActionModals.jsx');
  assert.doesNotMatch(modals, /\+1 \(555\)/, '#12 no US phone placeholder');
  assert.doesNotMatch(modals, /\$\$\{/, '#12 no dollar-formatted prices');
  const orders = read('features/staff/reception/pages/ReceptionOrdersView.jsx');
  assert.doesNotMatch(orders, /isPaid\s*=.*delivered/, '#12 delivered is not paid');

  const checkInOut = read('features/staff/reception/pages/CheckInOutView.jsx');
  // Check-out (and its print button) is the shared Express Check-Out window.
  // Before check-out the stay's bill prints as the guest folio.
  assert.match(checkInOut, /ExpressCheckOutModalWrapped/, '#13 check-out uses the shared window');
  assert.match(read('features/staff/reception/pages/ActionModals.jsx'), /onClick=\{\(\) => printBookingInvoice\([\s\S]{0,200}Print folio/, '#13 the print button prints the stay\'s bill');
  assert.doesNotMatch(read('features/staff/reception/pages/HousekeepingView.jsx'), /Save Changes/, '#13 no dead Save Changes');
  const receptionCss = read('features/staff/reception/pages/ReceptionDashboard.css');
  assert.doesNotMatch(receptionCss, /\.sh-user-logout\s*\{\s*display:\s*none/, '#13 logout is never hidden');

  const users = read('features/staff/superadmin/pages/UserManagement.jsx');
  const columns = (users.match(/<th[\s>]/g) || []).length;
  for (const span of users.matchAll(/colSpan="(\d+)"/g)) assert.equal(Number(span[1]), columns, '#17 empty/loading rows span every column');
  assert.doesNotMatch(read('features/staff/superadmin/pages/HotelManagement.jsx'), /commissionRate \|\| 15/, '#17 no hardcoded 15%');
});
