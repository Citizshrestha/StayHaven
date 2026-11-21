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
        ? 'You deleted this account. If this was a mistake, contact StayHaven support.'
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
