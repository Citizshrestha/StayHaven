import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Users } from 'lucide-react';
import { useTheme } from '../../../../core/hooks/useTheme';
import { getStayRegistration } from '../../../../core/api/services/reception.service';
import GuestRegistrationModal from './GuestRegistrationModal';
import './GuestRegistration.css';

// In the check-in dialog: whether everyone staying is registered with photo ID.
// Check-in waits until they are; a manager may go ahead with a written reason.
// Tells the dialog through onState({ loaded, complete, overrideReason }).

export const OVERRIDE_MIN = 5;

export default function RegistrationCheck({ bookingId, open, onOpenChange, onState, problem = null, allowOverride = true }) {
  const { isDark } = useTheme();
  const [status, setStatus] = useState(null);
  const [canOverride, setCanOverride] = useState(false);
  const [error, setError] = useState('');
  const [overriding, setOverriding] = useState(false);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    if (!bookingId) return;
    setError('');
    try {
      const { data } = await getStayRegistration(bookingId);
      setStatus(data.status);
      setCanOverride(Boolean(data.canOverride));
    } catch (err) {
      setError(err?.response?.data?.message || 'The guest register could not be loaded.');
    }
  }, [bookingId]);

  useEffect(() => { setStatus(null); setOverriding(false); setReason(''); load(); }, [load]);
  // The server refused check-in: show what it said is missing.
  useEffect(() => {
    if (problem?.data?.missing) {
      setStatus((s) => ({ ...(s || {}), complete: false, missing: problem.data.missing }));
      if (problem.data.canOverride != null) setCanOverride(Boolean(problem.data.canOverride));
    }
  }, [problem]);

  useEffect(() => {
    onState?.({ loaded: Boolean(status), complete: Boolean(status?.complete), overrideReason: allowOverride && overriding && reason.trim().length >= OVERRIDE_MIN ? reason.trim() : '' });
  }, [status, overriding, reason, onState, allowOverride]);

  const count = status ? [`${status.adults || 0} adult${status.adults === 1 ? '' : 's'}`, status.children ? `${status.children} child${status.children === 1 ? '' : 'ren'}` : ''].filter(Boolean).join(', ') : '';

  return (
    <div className={`gr-check-in${isDark ? ' gr-dark' : ''}`}>
      <div className="gr-check-in-row">
        <p className="gr-check-in-title">
          {!status && !error ? <Loader2 className="gr-spin" size={16} aria-hidden />
            : status?.complete ? <CheckCircle2 size={16} aria-hidden color="#047857" />
              : <AlertCircle size={16} aria-hidden color="#b45309" />}
          {error || (!status ? 'Checking the guest register…'
            : status.complete ? `Guests registered: ${count}`
              : 'Register everyone staying, with photo ID')}
        </p>
        <button type="button" className="gr-btn gr-btn-soft" onClick={() => onOpenChange(true)} disabled={!bookingId}>
          <Users size={16} aria-hidden /> {status?.adults ? 'Edit register' : 'Register guests'}
        </button>
      </div>
      {status && !status.complete && status.missing?.length > 0 && (
        <ul className="gr-missing" aria-live="polite">{status.missing.slice(0, 4).map((m) => <li key={m}>{m}</li>)}{status.missing.length > 4 && <li>and {status.missing.length - 4} more</li>}</ul>
      )}
      {status && !status.complete && canOverride && allowOverride && (
        <div className="gr-override">
          <label className="gr-check">
            <input type="checkbox" checked={overriding} onChange={(e) => setOverriding(e.target.checked)} />
            <span>Check in without a complete register (manager). This is logged with your name.</span>
          </label>
          {overriding && (
            <label className="gr-field">
              <span className="gr-label">Reason<span className="gr-req" aria-hidden> *</span></span>
              <textarea className="gr-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)}
                placeholder="For example: passport is with the tour leader, copy by 9 pm" />
              <span className="gr-hint">{reason.trim().length < OVERRIDE_MIN ? `At least ${OVERRIDE_MIN} characters.` : `${300 - reason.length} characters left.`}</span>
            </label>
          )}
        </div>
      )}
      <GuestRegistrationModal bookingId={bookingId} isOpen={open} onClose={() => { onOpenChange(false); load(); }}
        onSaved={(s) => { setStatus(s); if (s.complete) onOpenChange(false); }} />
    </div>
  );
}
