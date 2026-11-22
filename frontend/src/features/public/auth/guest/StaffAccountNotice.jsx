import { Link } from 'react-router-dom';
import { BriefcaseBusiness, ArrowRight } from 'lucide-react';

/**
 * Shown on the guest sign-in pages when a staff account tries to sign in there.
 * Says what happened and takes them to the staff sign-in, with their email filled in.
 */
const StaffAccountNotice = ({ message, email }) => {
  const href = email ? `/staff/login?email=${encodeURIComponent(email)}` : '/staff/login';
  return (
    <div
      role="alert"
      className="mb-5 flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-left text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
    >
      <BriefcaseBusiness className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{message}</p>
        {email && <p className="mt-0.5 [overflow-wrap:anywhere] text-sm opacity-80">{email}</p>}
        <Link
          to={href}
          className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-teal-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
        >
          Go to staff login
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
};

export default StaffAccountNotice;
