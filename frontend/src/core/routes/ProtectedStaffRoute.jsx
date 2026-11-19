import React from "react";
import { Navigate } from "react-router-dom";
import { useStaffAuth } from "../context/StaffAuthContext";
import { staffHomeRoute } from "./staffRoleRoutes";

import { roleOfUser } from "../utils/roles";
const ProtectedStaffRoute = ({ children, allowedRoles = [] }) => {
  const { staffUser, isLoading, isAuthenticated } = useStaffAuth();
  // Every staff account, superadmins included, signs in at /staff/login
  // (/login now forwards to the guest sign-in page).
  const loginPath = '/staff/login';

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" style={{ padding: 24, textAlign: "center" }}>Loading...</div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to={loginPath} replace />;
  }

  // If allowedRoles provided, ensure user's role is included
  const roleName = roleOfUser(staffUser);
  if (allowedRoles.length > 0 && !allowedRoles.includes(roleName) && !allowedRoles.includes(roleName?.toLowerCase?.())) {
    // Send the user to their own dashboard (same map the backend login uses);
    // unknown roles go back to sign-in.
    return <Navigate to={staffHomeRoute(staffUser?.role) || loginPath} replace />;
  }

  return children;
};

export default ProtectedStaffRoute;
