import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...segments) => fs.readFileSync(path.join(root, ...segments), 'utf8');

test('Kitchen OrderCard uses StayHaven surface theme instead of full yellow background and avoids empty stretch space', () => {
  const orderCard = read('src', 'features', 'staff', 'kitchen', 'pages', 'OrderCard.jsx');
  const dashboardContent = read('src', 'features', 'staff', 'kitchen', 'pages', 'DashboardContent.jsx');
  const takeawayPanelCss = read('src', 'shared', 'components', 'dining', 'TakeawayRequestsPanel.css');

  // Card background stays on the clean StayHaven card surface (not full yellow staleBg)
  assert.match(orderCard, /backgroundColor:\s*cardSurfaceBg/);
  assert.match(orderCard, /const cardSurfaceBg = colors\.card;/);
  assert.doesNotMatch(orderCard, /backgroundColor:\s*staleBg/);

  // Uses a crisp left accent border and compact badges for active / waiting orders
  assert.match(orderCard, /borderLeft:\s*`4px solid \$\{accentColor\}`/);
  assert.match(orderCard, /Waiting 5m\+/);

  // Cards sit in independent columns: no stretching and no gap under a short card
  const masonry = read('src', 'features', 'staff', 'kitchen', 'pages', 'MasonryColumns.jsx');
  assert.match(dashboardContent, /<MasonryColumns/);
  assert.match(masonry, /alignItems:\s*"flex-start"/);
  assert.match(masonry, /i % columns/);

  // TakeawayRequestsPanel matches StayHaven's teal/emerald theme instead of yellow
  assert.match(takeawayPanelCss, /--trp-bg:\s*#f0fdfa;/);
  assert.doesNotMatch(takeawayPanelCss, /--trp-bg:\s*#fff8eb;/);
});

test('GuestCounterView has top-right close icon, honest Rate your order action after Order again, and persisted star feedback modal', () => {
  const counterView = read('src', 'features', 'guest', 'qr-access', 'GuestCounterView.jsx');
  const guestQrCss = read('src', 'features', 'guest', 'qr-access', 'GuestQR.css');

  // Top-right close icon button replaces the bottom text Close button
  assert.match(counterView, /className="guest-track-close-btn"/);
  assert.match(counterView, /aria-label="Close"/);
  assert.doesNotMatch(counterView, /className="guest-secondary-btn"[^>]*>Close<\/button>/);

  // Order again followed by honest Rate your order button (no fake Pay Bill / Payment Confirmed claim)
  const orderAgainIdx = counterView.indexOf('>Order again</button>');
  const rateIdx = counterView.indexOf('Rate your order');
  assert.ok(orderAgainIdx > -1, 'Order again button exists');
  assert.ok(rateIdx > orderAgainIdx, 'Rate your order button appears after Order again');
  assert.doesNotMatch(counterView, />Pay Bill/);
  assert.doesNotMatch(counterView, />Payment Confirmed</);
  assert.match(counterView, /onClick=\{openFeedbackModal\}/);
  assert.match(counterView, /submitCounterFeedback\(/);

  // Interactive 5-star feedback modal persisted to backend
  assert.match(counterView, /role="dialog"/);
  assert.match(counterView, /Give your feedback/);
  assert.match(counterView, /Rate \$\{star\} out of 5 stars/);
  assert.match(counterView, /Thank you for your feedback!/);

  // Styles for close icon positioning and modal exist
  assert.match(guestQrCss, /\.guest-track-close-btn\s*\{[\s\S]*position:\s*absolute;[\s\S]*top:\s*14px;[\s\S]*right:\s*14px;/);
  assert.match(guestQrCss, /\.guest-feedback-modal\s*\{/);
  assert.match(guestQrCss, /\.guest-star-btn\.active\s*\{/);
});

test('Mobile SuperAdmin and HotelAdmin sidebars constrain height to visible viewport so Logout is scrollable', () => {
  const saCss = read('src', 'features', 'staff', 'superadmin', 'pages', 'SuperAdminLayout.css');
  const haCss = read('src', 'features', 'staff', 'hotel-admin', 'styles', 'shell.css');
  const haSidebarCss = read('src', 'features', 'staff', 'hotel-admin', 'components', 'Sidebar.module.css');

  // .sa-sidebar must NOT enforce min-height: 100vh (which breaks 100dvh on mobile browsers)
  const sidebarBlock = saCss.match(/\.sa-sidebar\s*\{[^}]*\}/)?.[0] || '';
  assert.ok(sidebarBlock.length > 0, '.sa-sidebar rule exists');
  assert.doesNotMatch(sidebarBlock, /min-height:\s*100vh/);
  assert.match(sidebarBlock, /bottom:\s*0;/);
  assert.match(sidebarBlock, /overflow:\s*hidden;/);

  // .sa-sidebar-content is the single scrollable flex child with min-height: 0 and safe-area bottom padding
  const contentBlock = saCss.match(/\.sa-sidebar-content\s*\{[^}]*\}/)?.[0] || '';
  assert.match(contentBlock, /min-height:\s*0;/);
  assert.match(contentBlock, /overflow-y:\s*auto;/);
  assert.match(contentBlock, /env\(safe-area-inset-bottom/);

  // Mobile drawer pins top:0; bottom:0; with max-height: 100dvh so Logout is never trapped offscreen
  const mobileOpenBlock = saCss.match(/\.sa-sidebar\.mobile-open\s*\{[^}]*\}/)?.[0] || '';
  assert.match(mobileOpenBlock, /top:\s*0;/);
  assert.match(mobileOpenBlock, /bottom:\s*0;/);
  assert.match(mobileOpenBlock, /max-height:\s*100dvh;/);
  assert.match(mobileOpenBlock, /min-height:\s*0;/);

  // HotelAdmin mobile drawer also uses dvh and scrollable navBody with min-height: 0
  assert.match(haCss, /max-height:\s*100dvh;/);
  assert.match(haSidebarCss, /\.navBody\s*\{[\s\S]*min-height:\s*0;[\s\S]*overflow-y:\s*auto;/);
});

test('TableBills .tb-chip aligns icons horizontally beside button labels', () => {
  const tableBillsCss = read('src', 'shared', 'components', 'dining', 'TableBills.css');
  const chipBlock = tableBillsCss.match(/\.tb-chip\s*\{[^}]*\}/)?.[0] || '';
  assert.match(chipBlock, /display:\s*inline-flex;/);
  assert.match(chipBlock, /align-items:\s*center;/);
  assert.match(chipBlock, /gap:\s*6px;/);
});

test('TakeawayRequestsPanel includes Fake order cancel reason and guest portal handles pre-check-in + QR persistence cleanly', () => {
  const takeawayPanel = read('src', 'shared', 'components', 'dining', 'TakeawayRequestsPanel.jsx');
  assert.match(takeawayPanel, /'Fake order'/);

  const roomService = read('src', 'features', 'guest', 'dashboard', 'pages', 'RoomServiceView.jsx');
  // Before check-in: only the notice, no menu cards or cart.
  assert.match(roomService, /Room service opens once you check in/);
  assert.match(roomService, /\{isPreviewMode \? null : menuLoading/);
  assert.match(roomService, /Opens once you check in/);
  assert.match(roomService, /stay-status-changed/);

  const bookingsView = read('src', 'features', 'guest', 'dashboard', 'pages', 'BookingsView.jsx');
  assert.match(bookingsView, /downloadBookingConfirmationPdf/);
  assert.match(bookingsView, /Confirmation PDF/);

  const appJsx = read('src', 'app', 'App.jsx');
  assert.match(appJsx, /<ActiveQrOrderBar \/>/);

  const manifest = read('public', 'manifest.webmanifest');
  assert.match(manifest, /"client_mode":\s*"navigate-existing"/);

  const waiterCard = read('src', 'features', 'staff', 'waiter', 'pages', 'order', 'OrderCard.jsx');
  assert.match(waiterCard, /"Room bill"/);
  assert.match(waiterCard, /"Takeaway bill"/);
  assert.match(waiterCard, /isDarkMode=\{isDark\}/);
});

test('Waiter dashboard uses Assigned Areas labels and unified dark theme surface hierarchy', () => {
  const sidebar = read('src', 'features', 'staff', 'waiter', 'pages', 'Sidebar.jsx');
  const mobileNav = read('src', 'features', 'staff', 'waiter', 'pages', 'MobileBottomNav.jsx');
  const rightPanel = read('src', 'features', 'staff', 'waiter', 'pages', 'RightPanel.jsx');
  const shellCss = read('src', 'features', 'staff', 'waiter', 'pages', 'WaiterShell.css');
  const assignedAreas = read('src', 'features', 'staff', 'waiter', 'pages', 'AssignedAreas.jsx');
  const takeawayCss = read('src', 'shared', 'components', 'dining', 'TakeawayRequestsPanel.css');
  const tableBillsCss = read('src', 'shared', 'components', 'dining', 'TableBills.css');

  assert.match(sidebar, />Assigned Areas</);
  assert.doesNotMatch(sidebar, />Assigned Tables</);
  assert.match(mobileNav, /label:\s*"Areas"/);
  assert.match(rightPanel, />Active areas</);

  // Unified Waiter dark palette (panels -> recessed canvas -> lifted cards)
  assert.match(shellCss, /\.dark-theme\s+\.waiter-shell\s*\{[\s\S]*--bg-primary:\s*#0F172A;[\s\S]*--bg-secondary:\s*#0B1120;[\s\S]*--card-bg:\s*#151F32;/);

  // AssignedAreas uses dark-mode aware Lucide icons (no hardcoded light pastel icon boxes)
  assert.match(assignedAreas, /BedDouble/);
  assert.match(assignedAreas, /ShoppingBag/);
  assert.match(assignedAreas, /isDark\s*\?\s*'rgba\(16, 185, 129, 0\.15\)'/);

  // Shared dining panels support .dark-theme cleanly
  assert.match(takeawayCss, /\.dark-theme\s+\.trp/);
  assert.match(tableBillsCss, /\.dark-theme\s+\.tb/);
});

test('scrollTabIntoCenter centers overflowing tabs cleanly and all four mobile UI/UX fixes are wired', async () => {
  const { scrollTabIntoCenter } = await import('../src/shared/utils/scrollTabIntoCenter.js');

  // Behavioral test: tab near right edge scrolls smoothly to horizontal center
  let scrolledTo = null;
  const container = {
    scrollLeft: 0,
    scrollWidth: 640,
    clientWidth: 320,
    getBoundingClientRect: () => ({ left: 16, width: 320 }),
    scrollTo: (opts) => { scrolledTo = opts; },
  };
  const rightTab = {
    getBoundingClientRect: () => ({ left: 296, width: 100 }),
  };
  scrollTabIntoCenter(container, rightTab);
  // Tab center = 346, container center = 176 => delta = 170 => clamped inside [0, 320]
  assert.equal(scrolledTo.left, 170);
  assert.equal(scrolledTo.behavior, 'smooth');

  // Clamps cleanly at right boundary without overshooting
  scrolledTo = null;
  const farRightTab = {
    getBoundingClientRect: () => ({ left: 560, width: 100 }),
  };
  scrollTabIntoCenter(container, farRightTab);
  assert.equal(scrolledTo.left, 320);

  // Wired into Hotel Admin FilterTabs, Waiter NotificationPanel, and Waiter DashboardContent
  const filterTabs = read('src', 'features', 'staff', 'hotel-admin', 'components', 'ui', 'FilterTabs.jsx');
  const notifPanel = read('src', 'features', 'staff', 'waiter', 'pages', 'NotificationPanel.jsx');
  const waiterDash = read('src', 'features', 'staff', 'waiter', 'pages', 'DashboardContent.jsx');
  assert.match(filterTabs, /scrollTabIntoCenter/);
  assert.match(notifPanel, /scrollTabIntoCenter/);
  assert.match(waiterDash, /scrollTabIntoCenter/);

  // Hotel Admin mobile shell uses natural document scrolling + bottom FAB clearance (no 100dvh clip)
  const haShellCss = read('src', 'features', 'staff', 'hotel-admin', 'styles', 'shell.css');
  assert.match(haShellCss, /@media\s*\(max-width:\s*767px\)[\s\S]*\.ha-shell\s*\{[\s\S]*height:\s*auto;[\s\S]*overflow:\s*visible;/);
  assert.match(haShellCss, /padding-bottom:\s*calc\(96px\s*\+\s*env\(safe-area-inset-bottom/);

  // Settings Alert Types active chip uses StayHaven green (#10B981) instead of black (#111827)
  const settingsCss = read('src', 'features', 'staff', 'waiter', 'pages', 'settings', 'WaiterSettings.css');
  const activeChipRule = settingsCss.match(/\.ws-chip\.active\s*\{[^}]*\}/)?.[0] || '';
  assert.match(activeChipRule, /background:\s*#10B981;/i);
  assert.doesNotMatch(activeChipRule, /#111827/);
});
