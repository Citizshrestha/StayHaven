// The same rules the server checks (backend utils/passwordValidation.js), shown
// live so nobody learns them from an error after pressing Save.
export const PASSWORD_RULES = [
  { label: 'At least 8 characters', test: (p) => p.length >= 8 && p.length <= 128 },
  { label: 'An uppercase and a lowercase letter', test: (p) => /[A-Z]/.test(p) && /[a-z]/.test(p) },
  { label: 'A number', test: (p) => /[0-9]/.test(p) },
  { label: 'A symbol, like ! @ # or -', test: (p) => /[!@#$%^&*(),.?":{}|<>_\-+=[\]\\/~`]/.test(p) },
];

export const passwordMeetsRules = (p) => PASSWORD_RULES.every((r) => r.test(p));

// Pull the server's reasons out of a failed reset (an `errors` list or one message).
export const serverPasswordError = (error, fallback) => {
  const data = error?.response?.data;
  if (Array.isArray(data?.errors) && data.errors.length) return data.errors.join('. ');
  if (typeof data?.message === 'string') return data.message;
  if (error?.response?.status === 429) return 'Too many attempts. Please wait 15 minutes and try again.';
  if (!error?.response) return 'Cannot reach the server. Check your connection and try again.';
  return fallback;
};
