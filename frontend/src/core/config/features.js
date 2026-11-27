// Housekeeping and maintenance staff accounts, their dashboards, the reception
// Housekeeping page and the hotel admin Maintenance page. Off by default: front
// desk staff handle cleaning and repairs from the Rooms page (Cleaning,
// Maintenance, Mark Clean). Set VITE_ENABLE_FIELD_STAFF=true to bring them back.
export const FIELD_STAFF_ENABLED = import.meta.env?.VITE_ENABLE_FIELD_STAFF === 'true';

export const FIELD_STAFF_ROLES = ['housekeeping', 'maintenance'];

/** Drops housekeeping/maintenance from a role list while they are switched off. */
export const withoutFieldRoles = (roles, key = (r) => r.value) => (
  FIELD_STAFF_ENABLED ? roles : roles.filter((r) => !FIELD_STAFF_ROLES.includes(key(r)))
);
