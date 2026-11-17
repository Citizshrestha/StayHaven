import { useStaffAuth } from '../../../../core/context/StaffAuthContext';

import { roleOfUser } from '../../../../core/utils/roles';
// Mirrors backend/controllers/hotelAdminAccess.js — UI gates only; the API
// enforces the same rules.
export const HOTEL_ADMIN_ROLES = ['owner', 'hoteladmin', 'manager'];
export const TABLE_DELETE_ROLES = ['owner', 'hoteladmin'];

/** Current staff role name (lower-case) or ''. */
export default function useStaffRole() {
  const { staffUser } = useStaffAuth();
  const role = roleOfUser(staffUser);
  return String(role).toLowerCase();
}
