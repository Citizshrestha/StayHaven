/**
 * Protected Route for Guest Dashboard
 * Ensures user is authenticated within the 24-hour session window and has 'guest' role
 */

import React, { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

import { normalizeRole } from '../utils/roles';
import { staffHomeRoute } from './staffRoleRoutes';
import { GUEST_STORAGE_KEYS, isGuestSessionValid } from '../utils/authSession';

const ProtectedGuestRoute = ({ children }) => {
  const location = useLocation();
  const [, setSyncTick] = useState(0);

  // Sync guest logout across browser tabs immediately.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key === null || GUEST_STORAGE_KEYS.includes(event.key)) {
        setSyncTick((n) => n + 1);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  if (!isGuestSessionValid()) {
    // Remember the deep link; GuestDashboardLogin only honours /guest-dashboard* (REQ-guest-2).
    return <Navigate to="/guest/login" replace state={{ from: location.pathname + location.search }} />;
  }

  const role = localStorage.getItem('role');

  // Check if user has guest role
  if (role !== 'guest') {
    // Redirect to appropriate dashboard based on role
    if (['receptionist', 'manager', 'hoteladmin', 'owner'].includes(normalizeRole(role))) {
      return <Navigate to="/reception-dashboard" replace />;
    }
    const staffHome = staffHomeRoute(role);
    if (staffHome) return <Navigate to={staffHome} replace />;
    // If not a guest and no matching role, redirect to guest login
    return <Navigate to="/guest/login" replace />;
  }

  return children;
};

export default ProtectedGuestRoute;
