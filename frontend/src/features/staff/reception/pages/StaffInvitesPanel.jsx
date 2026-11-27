import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { UserPlus, Mail, X, Clock, RotateCcw, Trash2 } from 'lucide-react';
import * as receptionApi from '../../../../core/api/services/reception.service';
import { getActiveHotelId } from '../../../../core/utils/authSession';
import './StaffInvitesPanel.css';
import { FIELD_STAFF_ENABLED, withoutFieldRoles } from '../../../../core/config/features';

// Receptionists invite the floor team. Managers, receptionists and hotel
// admins are invited from the Hotel Admin dashboard.
const ALL_ROLES = [
  { value: 'waiter', label: 'Waiter' },
  { value: 'chief', label: 'Kitchen' },
  { value: 'housekeeping', label: 'Housekeeping' },
  { value: 'maintenance', label: 'Maintenance' },
];
const ROLES = withoutFieldRoles(ALL_ROLES);
// Labels for every role, so invites sent before a role was hidden still read well.
const ROLE_LABEL = Object.fromEntries(ALL_ROLES.map((r) => [r.value, r.label]));
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const activeHotelId = () => getActiveHotelId();

const StaffInvitesPanel = ({ isDark }) => {
  const [invites, setInvites] = useState([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ fullname: '', email: '', role: 'waiter' });
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await receptionApi.getPendingStaffInvites();
      const hotel = activeHotelId();
      setInvites((res?.invites || []).filter((i) => !hotel || (i.assignedProperties || []).some((p) => String(p?._id || p) === String(hotel))));
    } catch {
      setInvites([]);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!open && !cancelTarget) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !sending) { setOpen(false); setCancelTarget(null); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, cancelTarget, sending]);

  const send = async (e) => {
    e.preventDefault();
    const next = {};
    if (form.fullname.trim().length < 2) next.fullname = 'Enter their full name';
    if (!EMAIL_OK.test(form.email.trim())) next.email = 'Enter a valid email address';
    setErrors(next);
    if (Object.keys(next).length) return;
    setSending(true);
    try {
      const res = await receptionApi.inviteStaffMember({ fullname: form.fullname.trim(), email: form.email.trim(), role: form.role });
      if (res.emailDelivered === false) toast.warning(res.message);
      else if (res.staff?.existingAccount) toast.success(`Invitation sent to ${form.email.trim()}. They already have a StayHaven account and accept by signing in with it.`);
      else toast.success(`Invitation sent to ${form.email.trim()}`);
      setOpen(false);
      setForm({ fullname: '', email: '', role: 'waiter' });
      load();
    } catch (err) {
      const message = err.response?.data?.message || 'Could not send the invitation';
      if (err.response?.status === 409) setErrors({ email: message });
      toast.error(message);
    } finally {
      setSending(false);
    }
  };

  const resend = async (invite) => {
    setBusyId(invite._id);
    try {
      const res = await receptionApi.resendStaffInvite(invite._id);
      if (res.emailDelivered === false) toast.warning(res.message);
      else toast.success(`New invitation sent to ${invite.email}`);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not resend the invitation');
    } finally {
      setBusyId(null);
    }
  };

  const cancel = async () => {
    const invite = cancelTarget;
    setBusyId(invite._id);
    try {
      await receptionApi.cancelStaffInvite(invite._id);
      toast.success('Invitation cancelled');
      setCancelTarget(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not cancel the invitation');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={`sip ${isDark ? 'sip--dark' : ''}`} aria-labelledby="sip-title">
      <div className="sip__head">
        <div>
          <h2 id="sip-title" className="sip__title">Staff invitations</h2>
          <p className="sip__sub">{FIELD_STAFF_ENABLED ? 'Invite waiters, kitchen, housekeeping and maintenance staff.' : 'Invite waiters and kitchen staff.'} They get an email to set up their account.</p>
        </div>
        <button type="button" className="sip__primary" onClick={() => { setErrors({}); setOpen(true); }}>
          <UserPlus size={16} aria-hidden="true" /> Invite staff
        </button>
      </div>

      {invites.length > 0 ? (
        <ul className="sip__list">
          {invites.map((invite) => (
            <li key={invite._id} className="sip__item">
              <div className="sip__who">
                <span className="sip__name">{invite.fullname}</span>
                <span className="sip__email">{invite.email}</span>
                <span className="sip__meta">
                  {ROLE_LABEL[invite.role] || invite.role}
                  {invite.existingAccount ? ' · has a StayHaven account' : ''}
                </span>
              </div>
              <span className={`sip__badge ${invite.isExpired ? 'sip__badge--expired' : ''}`}>
                <Clock size={12} aria-hidden="true" /> {invite.isExpired ? 'Expired' : 'Waiting'}
              </span>
              {ROLE_LABEL[invite.role] && (
                <div className="sip__actions">
                  <button type="button" className="sip__ghost" onClick={() => resend(invite)} disabled={busyId === invite._id} aria-label={`Resend invitation to ${invite.fullname}`}>
                    <RotateCcw size={14} aria-hidden="true" /> Resend
                  </button>
                  <button type="button" className="sip__ghost sip__ghost--danger" onClick={() => setCancelTarget(invite)} disabled={busyId === invite._id} aria-label={`Cancel invitation for ${invite.fullname}`}>
                    <Trash2 size={14} aria-hidden="true" /> Cancel
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="sip__empty">No invitations waiting.</p>
      )}

      {open && (
        <div className="sip__overlay" onClick={() => !sending && setOpen(false)}>
          <form className="sip__modal" role="dialog" aria-modal="true" aria-labelledby="sip-modal-title" onClick={(e) => e.stopPropagation()} onSubmit={send} noValidate>
            <button type="button" className="sip__close" onClick={() => setOpen(false)} aria-label="Close"><X size={18} /></button>
            <h2 id="sip-modal-title" className="sip__title">Invite a staff member</h2>
            <p className="sip__sub">They'll get an email with a link that works for 48 hours.</p>

            <label className="sip__label" htmlFor="sip-name">Full name</label>
            <input id="sip-name" className="sip__input" value={form.fullname} maxLength={120} autoComplete="off"
              onChange={(e) => { setForm((f) => ({ ...f, fullname: e.target.value })); setErrors((x) => ({ ...x, fullname: undefined })); }}
              aria-invalid={Boolean(errors.fullname)} aria-describedby={errors.fullname ? 'sip-name-err' : undefined} />
            {errors.fullname && <p id="sip-name-err" className="sip__error">{errors.fullname}</p>}

            <label className="sip__label" htmlFor="sip-email">Email address</label>
            <div className="sip__input-wrap">
              <Mail size={16} aria-hidden="true" />
              <input id="sip-email" type="email" className="sip__input sip__input--icon" value={form.email} maxLength={254} autoComplete="off" inputMode="email" autoCapitalize="none" spellCheck={false}
                onChange={(e) => { setForm((f) => ({ ...f, email: e.target.value })); setErrors((x) => ({ ...x, email: undefined })); }}
                aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'sip-email-err' : undefined} />
            </div>
            {errors.email && <p id="sip-email-err" className="sip__error">{errors.email}</p>}

            <fieldset className="sip__roles">
              <legend className="sip__label">Role</legend>
              {ROLES.map((r) => (
                <button key={r.value} type="button" className={`sip__chip ${form.role === r.value ? 'sip__chip--on' : ''}`} aria-pressed={form.role === r.value}
                  onClick={() => setForm((f) => ({ ...f, role: r.value }))}>
                  {r.label}
                </button>
              ))}
            </fieldset>

            <div className="sip__footer">
              <button type="button" className="sip__ghost" onClick={() => setOpen(false)} disabled={sending}>Cancel</button>
              <button type="submit" className="sip__primary" disabled={sending}>
                <Mail size={16} aria-hidden="true" /> {sending ? 'Sending…' : 'Send invitation'}
              </button>
            </div>
          </form>
        </div>
      )}

      {cancelTarget && (
        <div className="sip__overlay" onClick={() => setCancelTarget(null)}>
          <div className="sip__modal" role="alertdialog" aria-modal="true" aria-labelledby="sip-cancel-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="sip-cancel-title" className="sip__title">Cancel this invitation?</h2>
            <p className="sip__sub">
              {cancelTarget.fullname}'s invitation link will stop working.
              {cancelTarget.existingAccount ? ' Their own StayHaven account is not affected.' : ''}
            </p>
            <div className="sip__footer">
              <button type="button" className="sip__ghost" onClick={() => setCancelTarget(null)}>Keep it</button>
              <button type="button" className="sip__primary sip__primary--danger" onClick={cancel} disabled={busyId === cancelTarget._id}>Cancel invitation</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export default StaffInvitesPanel;
