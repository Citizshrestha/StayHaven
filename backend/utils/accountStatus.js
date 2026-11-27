import { STAFF_ROLES } from './staffRoleRoutes.js';
import { effectiveRole } from './roles.js';

// Why a signed-in account can no longer be used, as { code, message } for the
// API response — or null when the account is fine. One place, so the login,
// refresh and protect paths all tell the person the same thing.
export const accountBlock = (user) => {
  if (!user) return null;
  if (user.isDeleted) {
    const selfDeleted = user.deletedBy && String(user.deletedBy) === String(user._id);
    return {
      code: 'ACCOUNT_DELETED',
      message: selfDeleted
        ? 'You deleted this account. You can sign up again with the same email whenever you like.'
        : 'Your account has been deleted by the StayHaven Admin. If you think this is a mistake, contact StayHaven support.',
    };
  }
  // Hotel management removes or deactivates its own staff (accountStatus);
  // the StayHaven Admin suspends any account (isActive only).
  if (user.accountStatus === 'deactivated') {
    return {
      code: 'ACCOUNT_DEACTIVATED',
      message: "Your staff access has been deactivated by your hotel's management. Contact your manager to restore it.",
    };
  }
  // A staff invitation that hasn't been accepted yet (guest accounts also carry
  // the "invited" default, so the staff role is what makes this one).
  if (user.isActive === false && user.accountStatus === 'invited' && !user.onboardedAt && STAFF_ROLES.includes(effectiveRole(user))) {
    return {
      code: 'INVITE_PENDING',
      message: 'Your staff invitation has not been accepted yet. Open the invitation email and choose Accept Invitation.',
    };
  }
  if (user.isActive === false) {
    return {
      code: 'ACCOUNT_SUSPENDED',
      message: 'Your account has been suspended by the StayHaven Admin. Contact StayHaven support to restore access.',
    };
  }
  return null;
};

export const sendAccountBlock = (res, block) =>
  res.status(403).json({ success: false, code: block.code, message: block.message });

// Staff sign in on the staff login page, with their own session. The guest
// login refuses them with a message that says where to go instead, using the
// same role check the staff login applies.
export const staffAccountBlock = (user) => {
  const role = effectiveRole(user);
  if (!role || !STAFF_ROLES.includes(role)) return null;
  return {
    code: 'STAFF_ACCOUNT',
    message: 'This is a staff account. Please sign in from the staff login page.',
  };
};
