import { effectiveRole } from './roles.js';

const privileged = new Set(['hoteladmin', 'owner', 'superadmin']);
export const requiresStaffMfa = user => privileged.has(effectiveRole(user)) &&
  (process.env.NODE_ENV === 'production' || Boolean(process.env.STAFF_MFA_KEY));
export const needsSecondFactor = (user, claims) => requiresStaffMfa(user) && claims?.mfa !== true;
