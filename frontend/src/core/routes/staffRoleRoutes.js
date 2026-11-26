import { normalizeRole, roleOfUser } from '../utils/roles.js';

// Single role → dashboard map. Mirrored verbatim in backend/utils/staffRoleRoutes.js
// (the login redirectPath); frontend/tests/staffRoleRoutes.test.mjs fails if they drift.
export const STAFF_HOME_ROUTES = Object.freeze({
  owner: '/hoteladmin-dashboard',
  hoteladmin: '/hoteladmin-dashboard',
  manager: '/hoteladmin-dashboard',
  receptionist: '/reception-dashboard',
  waiter: '/waiter-dashboard',
  chief: '/kitchen-dashboard',
  housekeeping: '/housekeeping-dashboard',
  maintenance: '/maintenance-dashboard',
  superadmin: '/superadmindashboard',
});

// Who may open each dashboard route (used by App.jsx route guards).
export const DASHBOARD_ROLES = Object.freeze({
  waiter: ['waiter'],
  kitchen: ['chief'],
  reception: ['receptionist', 'manager', 'hoteladmin', 'owner'],
  hotelAdmin: ['owner', 'hoteladmin', 'manager'],
  housekeeping: ['housekeeping'],
  maintenance: ['maintenance'],
  superadmin: ['superadmin'],
});

export const staffHomeRoute = (role) => STAFF_HOME_ROUTES[normalizeRole(role)] || null;

// A signed-in staff user's own dashboard. The stored role may be a string or
// a populated Role object; passing the object to staffHomeRoute missed the map.
export const staffHomeOf = (user) => staffHomeRoute(roleOfUser(user));
