import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { AlertTriangle, CalendarClock, CheckCircle2, Clock, LogOut, Mail, RefreshCw, Send, Settings2, Star, XCircle } from 'lucide-react';
import { useTheme } from '../../../../core/hooks/useTheme';
import { getGuestEmails, updateGuestEmailSettings, sendGuestEmailNow } from '../../../../core/api/services/reception.service';
import './GuestEmailsView.css';

// Reception → Guest emails: the automatic stay emails (before arrival,
// check-out day, after the stay), what was sent or skipped and why, sending
// one by hand, and each hotel's settings.

const KINDS = [
  { value: 'arrival', setting: 'arrival', label: 'Before arrival', icon: CalendarClock, help: 'The day before check-in: dates, check-in time, address and map, what is still to pay, and a reminder to bring ID.' },
  { value: 'checkout', setting: 'checkout', label: 'Check-out day', icon: LogOut, help: 'The morning of check-out: check-out time and what is still to pay, with a link to pay the bill.' },
  { value: 'after_stay', setting: 'afterStay', label: 'After the stay', icon: Star, help: 'The day after check-out: thanks, and a link to review the stay if the guest has an account.' },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.value, k]));
const STATUS = {
  sent: { label: 'Sent', icon: CheckCircle2 },
  pending: { label: 'Waiting to retry', icon: Clock },
  failed: { label: 'Not sent', icon: XCircle },
  skipped: { label: 'Skipped', icon: AlertTriangle },
};
const HOURS = Array.from({ length: 16 }, (_, i) => i + 6);
const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
const errText = (err, fallback) => err?.response?.data?.message || fallback;

const when = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  const time = d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`;
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

const KindBadge = ({ kind }) => {
  const k = KIND[kind];
  const Icon = k?.icon || Mail;
  return <span className={`ge-kind ge-kind-${kind}`}><Icon size={14} aria-hidden /> {k?.label || kind}</span>;
};

/** One hotel's three switches and send times. */
const HotelSettings = ({ hotel, canEdit, onSaved }) => {
  const pick = (h) => ({ arrival: { ...h.arrival }, checkout: { ...h.checkout }, afterStay: { ...h.afterStay } });
  const [form, setForm] = useState(() => pick(hotel));
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(pick(hotel));

  const set = (key, field, value) => setForm((f) => ({ ...f, [key]: { ...f[key], [field]: value } }));
  const save = async () => {
    setSaving(true);
    try {
      const res = await updateGuestEmailSettings({ hotelId: hotel.hotelId, ...form });
      toast.success(res.message || 'Saved');
      onSaved();
    } catch (err) {
      toast.error(errText(err, 'The settings could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="ge-card ge-settings" aria-labelledby={`ge-h-${hotel.hotelId}`}>
      <h3 id={`ge-h-${hotel.hotelId}`} className="ge-card-title">{hotel.hotelName}</h3>
      <ul className="ge-setting-list">
        {KINDS.map((k) => {
          const s = form[k.setting];
          const Icon = k.icon;
          return (
            <li key={k.value} className="ge-setting">
              <div className="ge-setting-text">
                <p className="ge-setting-name"><Icon size={16} aria-hidden /> {k.label}</p>
                <p className="ge-muted">{k.help}</p>
              </div>
              <div className="ge-setting-controls">
                <label className="ge-switch">
                  <input type="checkbox" checked={s.enabled} disabled={!canEdit} onChange={(e) => set(k.setting, 'enabled', e.target.checked)} />
                  <span>{s.enabled ? 'On' : 'Off'}</span>
                </label>
                <label className="ge-hour">
                  <span className="ge-sr">Send time for {k.label}</span>
                  <select value={s.hour} disabled={!canEdit || !s.enabled} onChange={(e) => set(k.setting, 'hour', Number(e.target.value))}>
                    {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                  </select>
                </label>
              </div>
            </li>
          );
        })}
      </ul>
      {canEdit ? (
        <div className="ge-settings-actions">
          {dirty && <button type="button" className="ge-btn ge-btn-ghost" onClick={() => setForm(pick(hotel))} disabled={saving}>Undo</button>}
          <button type="button" className="ge-btn ge-btn-primary" onClick={save} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save settings'}</button>
        </div>
      ) : (
        <p className="ge-muted ge-note">Only a manager, hotel admin or owner can change these settings.</p>
      )}
    </section>
  );
};

export default function GuestEmailsView() {
  const { isDark } = useTheme();
  const [tab, setTab] = useState('upcoming');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(1);
  const [sending, setSending] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await getGuestEmails({ status: status || undefined, kind: kind || undefined, page });
      setData(res.data);
    } catch (err) {
      setError(errText(err, 'Guest emails could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [status, kind, page]);

  useEffect(() => { load(); }, [load]);

  const send = async (bookingId, k) => {
    const key = `${bookingId}-${k}`;
    setSending(key);
    try {
      const res = await sendGuestEmailNow(bookingId, k);
      toast.success(res.message || 'Email sent');
    } catch (err) {
      toast.error(errText(err, 'The email could not be sent.'));
    } finally {
      setSending('');
      load();
    }
  };

  const counts = data?.last7 || {};
  const stats = [
    { key: 'sent', label: 'Sent', value: counts.sent || 0 },
    { key: 'skipped', label: 'Skipped', value: counts.skipped || 0 },
    { key: 'failed', label: 'Not sent', value: counts.failed || 0 },
    { key: 'pending', label: 'Waiting to retry', value: counts.pending || 0 },
  ];

  const tabs = [
    { id: 'upcoming', label: 'Coming up', count: data?.upcoming?.length },
    { id: 'history', label: 'Sent and skipped' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <div className={`ge ${isDark ? 'dark' : ''}`}>
      <header className="ge-header">
        <div>
          <h1>Guest emails</h1>
          <p className="ge-muted">Sent automatically before arrival, on check-out day and after the stay. Times are the hotel's local time.</p>
        </div>
        <button type="button" className="ge-btn ge-btn-ghost" onClick={() => { setLoading(true); load(); }} aria-label="Refresh">
          <RefreshCw size={16} aria-hidden /> <span>Refresh</span>
        </button>
      </header>

      {data && !data.emailReady && (
        <div className="ge-banner" role="alert">
          <AlertTriangle size={18} aria-hidden />
          <p>Email is not set up on the server yet, so no guest emails can go out. Ask the administrator to set up the mail server (SMTP).</p>
        </div>
      )}

      <div className="ge-stats" aria-label="Last 7 days">
        {stats.map((s) => (
          <div key={s.key} className={`ge-stat ge-stat-${s.key}`}>
            <span className="ge-stat-value">{s.value}</span>
            <span className="ge-stat-label">{s.label}</span>
          </div>
        ))}
        <p className="ge-stats-note ge-muted">Last 7 days</p>
      </div>

      <div className="ge-tabs" role="tablist" aria-label="Guest emails">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`ge-tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}{t.count != null ? <span className="ge-tab-count">{t.count}</span> : null}
          </button>
        ))}
      </div>

      {loading && !data && <div className="ge-card ge-loading" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="ge-skel" />)}</div>}

      {error && !data && (
        <div className="ge-card ge-center" role="alert">
          <p>{error}</p>
          <button type="button" className="ge-btn ge-btn-primary" onClick={() => { setLoading(true); load(); }}>Try again</button>
        </div>
      )}

      {data && tab === 'upcoming' && (
        data.upcoming.length === 0 ? (
          <div className="ge-card ge-center">
            <Mail size={28} aria-hidden className="ge-accent" />
            <p className="ge-strong">Nothing due in the next two days</p>
            <p className="ge-muted">Emails appear here as arrivals, check-outs and finished stays come up.</p>
          </div>
        ) : (
          <ul className="ge-list">
            {data.upcoming.map((u) => {
              const key = `${u.booking._id}-${u.kind}`;
              const blocked = /No email|turned off/.test(u.warning);
              return (
                <li key={key} className="ge-card ge-row">
                  <div className="ge-row-main">
                    <div className="ge-row-top"><KindBadge kind={u.kind} /><span className="ge-when">{u.overdue ? 'Going out now' : when(u.dueAt)}</span></div>
                    <p className="ge-strong">{u.guestName}</p>
                    <p className="ge-muted ge-break">{u.email || 'No email address'} · {u.booking.ref} · {day(u.booking.checkIn)} to {day(u.booking.checkOut)}{data.settings.length > 1 ? ` · ${u.hotelName}` : ''}</p>
                    {u.warning && <p className="ge-warning"><AlertTriangle size={14} aria-hidden /> {u.warning}</p>}
                  </div>
                  {!blocked && data.emailReady && (
                    <button type="button" className="ge-btn ge-btn-soft" onClick={() => send(u.booking._id, u.kind)} disabled={sending === key}>
                      <Send size={15} aria-hidden /> {sending === key ? 'Sending…' : 'Send now'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}

      {data && tab === 'history' && (
        <>
          <div className="ge-card ge-filters">
            <label>
              <span className="ge-sr">Status</span>
              <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                <option value="">All results</option>
                {Object.entries(STATUS).map(([v, s]) => <option key={v} value={v}>{s.label}</option>)}
              </select>
            </label>
            <label>
              <span className="ge-sr">Email</span>
              <select value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}>
                <option value="">All emails</option>
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>
          </div>
          {data.items.length === 0 ? (
            <div className="ge-card ge-center"><p className="ge-muted">{status || kind ? 'Nothing matches these filters.' : 'No guest emails yet.'}</p></div>
          ) : (
            <ul className="ge-list">
              {data.items.map((r) => {
                const S = STATUS[r.status] || STATUS.skipped;
                const key = `${r.booking?._id}-${r.kind}`;
                const canSend = r.booking && data.emailReady && r.status !== 'pending' && !/No email|turned off|no longer exists/.test(r.reason);
                return (
                  <li key={r._id} className="ge-card ge-row">
                    <div className="ge-row-main">
                      <div className="ge-row-top">
                        <KindBadge kind={r.kind} />
                        <span className={`ge-status ge-status-${r.status}`}><S.icon size={14} aria-hidden /> {S.label}</span>
                      </div>
                      <p className="ge-strong">{r.guestName || 'Guest'}</p>
                      <p className="ge-muted ge-break">{r.email || 'No email address'}{r.booking ? ` · ${r.booking.ref}` : ''}{data.settings.length > 1 && r.hotelName ? ` · ${r.hotelName}` : ''}</p>
                      <p className="ge-muted">
                        {r.status === 'sent' && `Sent ${when(r.sentAt)}${r.sentByName ? ` by ${r.sentByName}` : ''}${r.sendCount > 1 ? ` · sent ${r.sendCount} times` : ''}`}
                        {r.status === 'pending' && `Next try ${when(r.nextAttemptAt)} · ${r.lastError}`}
                        {r.status === 'failed' && `Gave up after ${r.attempts} tries: ${r.lastError}`}
                        {r.status === 'skipped' && r.reason}
                      </p>
                    </div>
                    {canSend && (
                      <button type="button" className="ge-btn ge-btn-ghost" onClick={() => send(r.booking._id, r.kind)} disabled={sending === key}>
                        <Send size={15} aria-hidden /> {sending === key ? 'Sending…' : r.status === 'sent' ? 'Send again' : 'Send now'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {data.pagination.pages > 1 && (
            <nav className="ge-pager" aria-label="Pages">
              <button type="button" className="ge-btn ge-btn-ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">‹</button>
              <span>{page} / {data.pagination.pages}</span>
              <button type="button" className="ge-btn ge-btn-ghost" disabled={page >= data.pagination.pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">›</button>
            </nav>
          )}
        </>
      )}

      {data && tab === 'settings' && (
        <div className="ge-list">
          {data.settings.map((h) => (
            <HotelSettings key={`${h.hotelId}-${JSON.stringify(h)}`} hotel={h} canEdit={data.canEdit} onSaved={load} />
          ))}
          <p className="ge-muted ge-note"><Settings2 size={14} aria-hidden /> Guests can stop these emails with the link at the bottom of each one, or in their account settings. Emails are skipped for bookings made after the send time and for bookings without an email address.</p>
        </div>
      )}
    </div>
  );
}
