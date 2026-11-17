// `hoteladmin` is the one hotel-admin role. Accounts created before it was
// standardised may still report `admin`; treat that as `hoteladmin`.
// Mirrors backend/utils/roles.js.
const LEGACY_ROLE_ALIASES = Object.freeze({ admin: 'hoteladmin' });

export const normalizeRole = (name) => {
  if (!name) return '';
  const key = String(name).toLowerCase();
  return LEGACY_ROLE_ALIASES[key] || key;
};

/** Role of a stored staff user object (role may be a string or a populated Role). */
export const roleOfUser = (user) =>
  normalizeRole(typeof user?.role === 'string' ? user.role : user?.role?.name || user?.companyRole || '');
