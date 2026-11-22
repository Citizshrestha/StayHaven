import { Lock, KeyRound, ShieldCheck } from "lucide-react";

// Shared look for the staff sign-in and password forms (matches the staff login).
export const fieldClass = 'w-full bg-gray-50 text-gray-800 placeholder-gray-400 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:bg-white transition-all duration-200 border border-gray-200 hover:border-gray-300';
export const fieldStyle = (right = 16) => ({ height: '48px', paddingLeft: '48px', paddingRight: `${right}px`, fontSize: '16px' });
export const primaryClass = 'w-full bg-linear-to-r from-teal-500 to-teal-600 hover:from-teal-600 hover:to-teal-700 text-white font-semibold rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none disabled:hover:shadow-lg flex items-center justify-center gap-2';
export const primaryStyle = { height: '48px', fontSize: '15px' };
export const headingStyle = { fontFamily: 'Nunito', fontSize: '28px', marginBottom: '8px' };
export const alertClass = 'rounded-xl border border-red-200 bg-red-50 text-red-700 text-sm font-medium';
export const infoClass = 'rounded-xl border border-teal-200 bg-teal-50 text-teal-800 text-sm font-medium';
export const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Wording for a failed request: the server's own message, else what went wrong.
export const requestError = (error, fallback) => {
  const status = error?.response?.status;
  return error?.response?.data?.message
    || (status === 429 ? 'Too many attempts. Please wait 15 minutes and try again.'
      : !error?.response ? 'Cannot reach the server. Check your connection and try again.' : fallback);
};

// The three points on the staff password pages' panel.
export const RECOVERY_POINTS = [
  { icon: Lock, title: "A one-time link", text: "We email a link to your work address. It works once, for 1 hour." },
  { icon: KeyRound, title: "A new password", text: "8 or more characters, mixing letters, a number and a symbol." },
  { icon: ShieldCheck, title: "Old sessions signed out", text: "Every device still signed in with the old password is signed out." },
];
