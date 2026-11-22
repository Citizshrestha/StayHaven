import { Mail, KeyRound, ShieldCheck } from 'lucide-react';

// The guest password reset is two pages (ask for a code, then use it). The email
// travels between them in this tab only, never in localStorage: "userId" there
// belongs to the signed-in guest and the old flow overwrote it.
const KEY = 'sh_password_reset';
export const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const readResetSession = () => {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    return value && typeof value.email === 'string' && EMAIL_OK.test(value.email) ? value : null;
  } catch {
    return null;
  }
};

export const saveResetSession = (email) => {
  try { sessionStorage.setItem(KEY, JSON.stringify({ email, sentAt: Date.now() })); } catch { /* private mode */ }
};

export const clearResetSession = () => {
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
  // Left behind by the old flow.
  try { localStorage.removeItem('resetEmail'); } catch { /* private mode */ }
};

export const RESEND_WAIT_SECONDS = 60;

// The three points beside the form on both password pages.
export const RESET_POINTS = [
  { icon: Mail, title: 'A code by email', desc: 'We send a 6-digit code to the email you sign in with. It works for 15 minutes.' },
  { icon: KeyRound, title: 'A new password', desc: 'Pick one with 8 or more characters, mixing letters, a number and a symbol.' },
  { icon: ShieldCheck, title: 'Back to your stays', desc: 'Your bookings and receipts are all still there when you sign in again.' },
];
