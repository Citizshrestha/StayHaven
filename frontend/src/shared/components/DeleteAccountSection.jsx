import { useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import axiosClient, { signOutWithNotice } from '../../core/api/client';

// The site-wide focus outline is teal; here the red border alone shows focus,
// so the field never wears two colours. Inline, because it must beat that rule.
const NO_OUTLINE = { outline: 'none' };

// "Delete my account", shared by every dashboard's settings. `scope` picks the
// session the request is signed with: 'staff' (staff dashboards, superadmin)
// or 'guest' (guest dashboard). Google accounts confirm by typing DELETE only.
const DeleteAccountSection = ({ scope = 'staff', isGoogleUser = false, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (busy) return;
    setOpen(false);
    setPassword('');
    setConfirm('');
    setError('');
  };

  const canSubmit = confirm.trim() === 'DELETE' && (isGoogleUser || password) && !busy;

  const submit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      await axiosClient.delete('/api/v1/auth/account', {
        data: { password, confirm: confirm.trim() },
        _authScope: scope,
      });
      signOutWithNotice('ACCOUNT_DELETED', 'Your StayHaven account has been deleted and you have been signed out. You can sign up again any time.');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not delete your account. Please try again.');
      setBusy(false);
    }
  };

  return (
    <section className={`rounded-xl border border-red-200 bg-red-50/60 p-4 dark:border-red-900/60 dark:bg-red-950/20 ${className}`}>
      <div className="flex items-start gap-3">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-red-700 dark:text-red-300">Delete my account</h3>
          <p className="mt-1 text-xs leading-5 text-red-700/80 dark:text-red-300/80">
            You will be signed out everywhere and this account will be closed. You can sign up again with the same email whenever you like. Your past bookings and records stay with the hotel.
          </p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="mt-3 inline-flex items-center gap-2 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2"
          >
            <Trash2 size={14} aria-hidden="true" /> Delete my account
          </button>
        </div>
      </div>

      {open && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 p-4" onClick={close}>
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-title"
            onSubmit={submit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white p-6 text-left shadow-xl dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h2 id="delete-account-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">Delete your account?</h2>
              <button type="button" onClick={close} aria-label="Close" className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
                <X size={18} />
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">This closes your account and signs you out everywhere. You can sign up again with the same email any time.</p>

            {!isGoogleUser && (
              <label className="mt-4 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Your password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  style={NO_OUTLINE}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-red-500 focus:ring-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
            )}
            <label className="mt-4 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Type <span className="font-mono font-semibold text-red-600">DELETE</span> to confirm
              <input
                type="text"
                autoComplete="off"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                style={NO_OUTLINE}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-red-500 focus:ring-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </label>

            {error && <p role="alert" className="mt-3 text-xs text-red-600 dark:text-red-400">{error}</p>}

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={close} disabled={busy} className="rounded-lg px-4 py-2 text-sm text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800">
                Cancel
              </button>
              <button type="submit" disabled={!canSubmit} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50">
                {busy ? 'Deleting…' : 'Delete account'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};

export default DeleteAccountSection;
