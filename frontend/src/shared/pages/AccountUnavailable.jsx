import { useState } from 'react';
import { Link } from 'react-router-dom';
import { UserX, ShieldOff, Home, Mail } from 'lucide-react';
import { ACCOUNT_NOTICE_KEY } from '../../core/api/client';

// Shown when the server reports the signed-in account was deleted, suspended
// or deactivated (client.js has already signed the person out).
const TITLES = {
  ACCOUNT_DELETED: 'Your account has been deleted',
  ACCOUNT_SUSPENDED: 'Your account has been suspended',
  ACCOUNT_DEACTIVATED: 'Your staff access has been deactivated',
};
const FALLBACK = { code: 'ACCOUNT_SUSPENDED', message: 'This account can no longer be used. Contact StayHaven support for help.' };

const readNotice = () => {
  try {
    const notice = JSON.parse(sessionStorage.getItem(ACCOUNT_NOTICE_KEY));
    return notice?.code && notice?.message ? notice : FALLBACK;
  } catch {
    return FALLBACK;
  }
};

const AccountUnavailable = () => {
  const [notice] = useState(readNotice);
  const Icon = notice.code === 'ACCOUNT_DELETED' ? UserX : ShieldOff;

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-slate-200">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-red-50 text-red-600">
          <Icon size={28} aria-hidden="true" />
        </div>
        <h1 className="text-xl font-semibold text-slate-900">{TITLES[notice.code] || TITLES.ACCOUNT_SUSPENDED}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600" role="alert">{notice.message}</p>
        <p className="mt-2 text-xs text-slate-400">You have been signed out on this device.</p>
        <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Link to="/" className="inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-teal-700">
            <Home size={16} aria-hidden="true" /> Go to homepage
          </Link>
          <Link to="/contactus" className="inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
            <Mail size={16} aria-hidden="true" /> Contact support
          </Link>
        </div>
      </div>
    </main>
  );
};

export default AccountUnavailable;
