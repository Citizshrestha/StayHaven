/**
 * Role names.
 *
 * `hoteladmin` is the one hotel-admin role. Older accounts were created with
 * the role or companyRole `admin`; they are treated as `hoteladmin`
 * everywhere at runtime, and `npm run migrate:roles` rewrites them in the
 * database for good.
 */
export const LEGACY_ROLE_ALIASES = Object.freeze({ admin: 'hoteladmin' });

export const normalizeRole = (name) => {
  if (!name) return name;
  const key = String(name).toLowerCase();
  return LEGACY_ROLE_ALIASES[key] || key;
};

/** The role that authorizes a user: their Role document first, then companyRole. */
export const effectiveRole = (user) => normalizeRole(user?.role?.name || user?.companyRole) || null;

/**
 * Rewrite legacy role names on a loaded user in memory, so every
 * `req.user.role.name || req.user.companyRole` check sees the canonical name.
 */
export const applyCanonicalRole = (user) => {
  if (!user) return user;
  if (user.role && typeof user.role === 'object' && user.role.name) {
    user.role.name = normalizeRole(user.role.name);
  }
  if (user.companyRole) user.companyRole = normalizeRole(user.companyRole);
  return user;
};
