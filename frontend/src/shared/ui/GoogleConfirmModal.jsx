import { useEffect, useId, useState } from 'react';

const PersonIcon = () => (
  <svg className="h-9 w-9 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
  </svg>
);

/**
 * "Continue with Google?" before creating an account from a Google sign-in.
 * Creating the account needs the same agreement to the Terms and Privacy
 * Policy as the email sign-up form.
 */
const GoogleConfirmModal = ({ open, onClose, onConfirm, name, email, picture, loading = false }) => {
  const [agreed, setAgreed] = useState(false);
  const [photoFailed, setPhotoFailed] = useState(false);
  const titleId = useId();
  const termsId = useId();

  // A fresh box each time it opens.
  useEffect(() => {
    if (open) {
      setAgreed(false);
      setPhotoFailed(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !loading) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 p-3 sm:items-center sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget && !loading) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 text-center shadow-2xl sm:p-8"
      >
        <button
          type="button"
          className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-full text-2xl leading-none text-gray-400 hover:bg-slate-100 hover:text-gray-700"
          onClick={onClose}
          disabled={loading}
          aria-label="Close"
        >
          &times;
        </button>
        <div className="flex flex-col items-center">
          {picture && !photoFailed ? (
            <img
              src={picture}
              alt=""
              referrerPolicy="no-referrer"
              className="mb-4 h-20 w-20 rounded-full border-4 border-teal-400 shadow-md"
              onError={() => setPhotoFailed(true)}
            />
          ) : (
            <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full border-4 border-teal-400 bg-gradient-to-br from-teal-500 to-teal-700 shadow-md">
              <PersonIcon />
            </div>
          )}
          <h2 id={titleId} className="mb-2 text-xl font-bold text-gray-900 sm:text-2xl">Continue with Google?</h2>
          <p className="mb-1 text-gray-600">You are signing up as:</p>
          <div className="mb-4 min-w-0 max-w-full">
            <span className="block break-words text-lg font-semibold text-teal-800">{name}</span>
            <span className="block break-all text-gray-500">{email}</span>
          </div>
          <p className="mb-4 text-sm text-gray-600">StayHaven will use your Google name, email and photo to create your account.</p>

          <label htmlFor={termsId} className="mb-5 flex cursor-pointer items-start gap-3 rounded-xl bg-slate-50 p-3 text-left text-sm text-gray-700">
            <input
              id={termsId}
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-teal-600"
            />
            <span>
              I agree to StayHaven's{' '}
              <a href="/terms" target="_blank" rel="noopener" className="font-medium text-teal-700 underline">Terms of Service</a> and{' '}
              <a href="/privacy" target="_blank" rel="noopener" className="font-medium text-teal-700 underline">Privacy Policy</a>
            </span>
          </label>

          <button
            type="button"
            className="mb-2 min-h-[48px] w-full rounded-xl bg-teal-600 px-6 font-semibold text-white shadow-md transition-colors hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={onConfirm}
            disabled={!agreed || loading}
          >
            {loading ? 'Creating your account…' : 'Yes, create my account'}
          </button>
          {!agreed && <p className="mb-2 text-xs text-gray-500">Tick the box above to continue.</p>}
          <button type="button" className="min-h-[44px] px-4 text-sm text-gray-500 underline hover:text-gray-700" onClick={onClose} disabled={loading}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};

export default GoogleConfirmModal;
