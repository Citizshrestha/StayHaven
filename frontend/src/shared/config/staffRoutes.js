// One list of the dashboard pages (staff and in-stay guest screens).
// The public navbar/footer are hidden on these, and maintenance mode never
// blocks them. tests/staffRoutes.test.mjs fails if a protected route in
// App.jsx is missing from here.
export const DASHBOARD_ROUTE_PREFIXES = [
  '/waiter-dashboard',
  '/kitchen-dashboard',
  '/reception-dashboard',
  '/housekeeping-dashboard',
  '/maintenance-dashboard',
  '/superadmindashboard',
  '/usermanagement',
  '/hotelmanagement',
  '/finance',
  '/member-management',
  '/messages',
  '/hotel-billing',
  '/reviews',
  '/system-config',
  '/contentmanagement',
  '/hoteladmin-dashboard',
  '/roommanagement',
  '/restaurantmanagement',
  '/tablemanagement',
  '/roomqrmanagement',
  '/guest/table',
  '/guest/room',
  '/guest/counter',
  '/guest-dashboard',
];

/** True when pathname is one of the prefixes or a sub-path of it (/finance/x, not /financeX). */
export const matchesPrefix = (pathname, prefixes) =>
  prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
