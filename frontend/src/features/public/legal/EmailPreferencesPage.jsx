import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, BellOff, BellRing, Mail } from 'lucide-react';
import { usePageMeta } from '../hotels/lib/pageMeta';
import { getStayEmailPreferences, setStayEmailPreferences } from '../../../core/api/services/content.service';

/**
 * /email-preferences?token=… — opened from "Stop these stay emails" in a
 * guest reminder. Nothing changes until the guest presses the button, so a
 * mail scanner that opens links can't unsubscribe anyone.
 */
const EmailPreferencesPage = () => {
  usePageMeta({ title: 'Stay emails', description: 'Turn StayHaven stay reminder emails on or off.' });
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState(null); // { email, stayReminders }
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(Boolean(token));
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState('');

  useEffect(() => {
    if (!token) return;
    let live = true;
    getStayEmailPreferences(token)
      .then(({ data }) => { if (live) setState(data.data); })
      .catch((err) => { if (live) setError(err?.response?.data?.message || 'This page did not load. Try again in a moment.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [token]);

  const change = async (stayReminders) => {
    setSaving(true);
    setError('');
    try {
      const { data } = await setStayEmailPreferences(token, stayReminders);
      setState(data.data);
      setDone(data.message);
    } catch (err) {
      setError(err?.response?.data?.message || 'That did not work. Try again in a moment.');
    } finally {
      setSaving(false);
    }
  };

  const on = state?.stayReminders;
  return (
    <div className="min-h-screen bg-slate-50 px-4 pb-16 pt-28 sm:pt-32">
      <div className="mx-auto max-w-lg rounded-2xl bg-white p-6 text-center shadow-sm sm:p-8">
        {!token || (error && !state) ? (
          <>
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-500" aria-hidden />
            <h1 className="mt-3 text-xl font-bold text-gray-900">This link doesn't work</h1>
            <p className="mt-2 text-gray-600" role="alert">{error || 'The link is incomplete. Use the "Stop these stay emails" link from your most recent email.'}</p>
            <Link to="/contactus" className="mt-5 inline-flex min-h-[44px] items-center rounded-xl bg-teal-600 px-5 font-semibold text-white hover:bg-teal-700">Contact us</Link>
          </>
        ) : loading ? (
          <div aria-busy="true" aria-label="Loading" className="space-y-3">
            <div className="mx-auto h-10 w-10 animate-pulse rounded-full bg-slate-200" />
            <div className="mx-auto h-5 w-2/3 animate-pulse rounded bg-slate-200" />
            <div className="mx-auto h-4 w-1/2 animate-pulse rounded bg-slate-200" />
          </div>
        ) : (
          <>
            {on ? <BellRing className="mx-auto h-10 w-10 text-teal-600" aria-hidden /> : <BellOff className="mx-auto h-10 w-10 text-gray-500" aria-hidden />}
            <h1 className="mt-3 text-xl font-bold text-gray-900">Stay emails are {on ? 'on' : 'off'}</h1>
            <p className="mt-2 flex items-center justify-center gap-1.5 break-all text-gray-600"><Mail className="h-4 w-4 shrink-0" aria-hidden /> {state.email}</p>
            <p className="mx-auto mt-4 max-w-sm text-sm text-gray-600">
              These are the emails before you arrive, on your check-out day and after your stay. Booking confirmations, receipts and replies to your messages still come.
            </p>
            {done && <p className="mt-4 rounded-xl bg-teal-50 p-3 text-sm font-semibold text-teal-800" role="status">{done}</p>}
            {error && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{error}</p>}
            <button
              type="button"
              onClick={() => change(!on)}
              disabled={saving}
              className={`mt-6 inline-flex min-h-[48px] w-full items-center justify-center rounded-xl px-5 font-semibold disabled:opacity-60 sm:w-auto ${on ? 'border border-slate-300 bg-white text-gray-800 hover:bg-slate-50' : 'bg-teal-600 text-white hover:bg-teal-700'}`}
            >
              {saving ? 'Saving…' : on ? 'Stop stay emails' : 'Turn stay emails back on'}
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export default EmailPreferencesPage;
