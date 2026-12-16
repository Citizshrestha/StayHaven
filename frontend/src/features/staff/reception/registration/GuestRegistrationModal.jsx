import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { AlertCircle, CheckCircle2, Loader2, Printer, ShieldCheck, X } from 'lucide-react';
import useModalA11y from '../../../../shared/hooks/useModalA11y';
import { useTheme } from '../../../../core/hooks/useTheme';
import { getStayRegistration, saveStayRegistration } from '../../../../core/api/services/reception.service';
import GuestListEditor from './GuestListEditor';
import { ID_TYPES, blankGuest, fromServer, printConsentForm, registrationStatus, toPayload } from './guestRegister';
import './GuestRegistration.css';

// The guest register for one stay: everyone in the room with their photo ID,
// consent of adults sharing, and children's guardians. Opened from check-in,
// a reservation or the Register screen.

const errText = (err, fallback) => err?.response?.data?.message || fallback;

export default function GuestRegistrationModal({ bookingId, isOpen, onClose, onSaved, saveLabel = 'Save register' }) {
  const { isDark } = useTheme();
  const dialog = useRef(null);
  const [info, setInfo] = useState(null);
  const [guests, setGuests] = useState([]);
  const [initial, setInitial] = useState('[]');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useModalA11y(dialog, { isOpen, onClose, canClose: !saving });

  const load = useCallback(async () => {
    if (!bookingId) return;
    setLoading(true);
    setError('');
    try {
      const { data } = await getStayRegistration(bookingId);
      setInfo(data);
      // An empty register starts with the lead guest from the booking.
      const rows = data.guests.length ? fromServer(data.guests) : [blankGuest('adult', { fullName: data.booking.guestName || '', phone: data.booking.guestPhone || '', email: data.booking.guestEmail || '' })];
      setGuests(rows);
      setInitial(JSON.stringify(toPayload(data.guests.length ? rows : [])));
    } catch (err) {
      setError(errText(err, 'The guest register could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [bookingId]);

  useEffect(() => { if (isOpen) load(); }, [isOpen, load]);

  if (!isOpen) return null;

  const status = registrationStatus(guests);
  const dirty = JSON.stringify(toPayload(guests)) !== initial;
  const canEdit = info?.canEdit !== false;
  const booking = info?.booking || {};

  const save = async () => {
    setSaving(true);
    try {
      const res = await saveStayRegistration(bookingId, toPayload(guests));
      const rows = fromServer(res.data.guests);
      setGuests(rows);
      setInitial(JSON.stringify(toPayload(rows)));
      toast.success(res.message || 'Guest register saved');
      onSaved?.(res.data.status, res.data);
    } catch (err) {
      toast.error(errText(err, 'The guest register could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const printConsent = () => {
    const ok = printConsentForm({ hotel: info?.hotel || {}, booking, guests, idTypes: info?.idTypes || ID_TYPES });
    if (!ok) toast.error('The browser blocked the print window. Allow pop-ups for this site and try again.');
  };

  return (
    <div className={`gr-overlay${isDark ? ' gr-dark' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div ref={dialog} className="gr-modal" role="dialog" aria-modal="true" aria-labelledby="gr-title" tabIndex={-1}>
        <header className="gr-modal-head">
          <div>
            <h2 id="gr-title">Guest register</h2>
            <p className="gr-muted">
              {booking.roomNumber ? `Room ${booking.roomNumber}` : 'Room not assigned'}
              {booking.ref ? ` · ${booking.ref}` : ''}
              {booking.guestName ? ` · ${booking.guestName}` : ''}
            </p>
          </div>
          <button type="button" className="gr-icon-btn" onClick={onClose} disabled={saving} aria-label="Close"><X size={20} aria-hidden /></button>
        </header>

        <div className="gr-modal-body">
          {loading && <div className="gr-center"><Loader2 className="gr-spin" size={22} aria-hidden /> Loading the register…</div>}
          {error && !loading && (
            <div className="gr-center">
              <p>{error}</p>
              <button type="button" className="gr-btn gr-btn-soft" onClick={load}>Try again</button>
            </div>
          )}
          {!loading && !error && info && (
            <>
              <div className={`gr-status ${status.complete ? 'gr-status-ok' : 'gr-status-todo'}`} role="status" aria-live="polite">
                {status.complete ? <CheckCircle2 size={18} aria-hidden /> : <AlertCircle size={18} aria-hidden />}
                <div>
                  <p className="gr-status-title">
                    {status.complete ? 'Everything needed for check-in is here.' : 'Check-in needs a photo ID and contact details for everyone staying.'}
                  </p>
                  {!status.complete && <ul className="gr-missing">{status.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
                </div>
              </div>

              {!canEdit && <p className="gr-note">This stay has ended, so its register can be read but not changed.</p>}

              <GuestListEditor guests={guests} onChange={setGuests} idTypes={info.idTypes || ID_TYPES} disabled={!canEdit || saving} roomLimit={booking.maxGuests || null} />

              <p className="gr-privacy">
                <ShieldCheck size={16} aria-hidden />
                <span>Kept privately for the police and FNMIS. Only this hotel's front desk, managers and owner can see it, and each view of an ID photo is logged. ID photos are deleted {info.idPhotoRetentionDays || 90} days after check-out.</span>
              </p>
            </>
          )}
        </div>

        <footer className="gr-modal-foot">
          {status.adults >= 2 && info && (
            <button type="button" className="gr-btn gr-btn-ghost" onClick={printConsent} disabled={loading}>
              <Printer size={16} aria-hidden /> Print consent form
            </button>
          )}
          <span className="gr-spacer" />
          <button type="button" className="gr-btn gr-btn-ghost" onClick={onClose} disabled={saving}>{dirty ? 'Discard' : 'Close'}</button>
          {canEdit && (
            <button type="button" className="gr-btn gr-btn-primary" onClick={save} disabled={saving || loading || !info || (!dirty && !status.complete)}>
              {saving ? <><Loader2 className="gr-spin" size={16} aria-hidden /> Saving…</> : saveLabel}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
