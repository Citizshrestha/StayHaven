import { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, UserPlus, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { useTheme } from '../../../../core/hooks/useTheme';
import { getActiveHotelId, getStaffUser } from '../../../../core/utils/authSession';
import {
  getGuestRegister, downloadGuestRegister, getRoomVisitors, downloadRoomVisitors,
  signInRoomVisitor, signOutRoomVisitor, getReservations,
} from '../../../../core/api/services/reception.service';
import useModalA11y from '../../../../shared/hooks/useModalA11y';
import GuestRegistrationModal from './GuestRegistrationModal';
import { ID_TYPES } from './guestRegister';
import { registerDay, registerQuery, visitorHosts } from './registerFilters';
import './GuestRegistration.css';
import './RegisterView.css';

function VisitorDialog({ onClose, onSignedIn }) {
  const dialog = useRef(null);
  const [rooms, setRooms] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useModalA11y(dialog, { isOpen: true, onClose, canClose: !saving });
  useEffect(() => {
    let cancelled = false;
    visitorHosts(getReservations, () => cancelled).then(hosts => {
      if (!cancelled) setRooms(hosts);
    }).catch(() => {
      if (!cancelled) setError('Could not load occupied rooms. Close this window and try again.');
    });
    return () => { cancelled = true; };
  }, []);

  const submit = async event => {
    event.preventDefault();
    if (saving) return;
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    setError('');
    try {
      await signInRoomVisitor(body);
      onSignedIn();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not confirm sign-in. Check the visitor list before trying again.');
      setSaving(false);
    }
  };

  return (
    <div className="gr-overlay">
      <form ref={dialog} className="gr-modal" role="dialog" aria-modal="true" aria-labelledby="visitor-title"
        tabIndex={-1} onSubmit={submit} autoComplete="off">
        <header className="gr-modal-head">
          <h2 id="visitor-title">Sign in a visitor</h2>
          <button type="button" className="gr-icon-btn" aria-label="Close" disabled={saving} onClick={onClose}><X size={20} /></button>
        </header>
        <div className="gr-modal-body">
          {!rooms && !error && <p role="status">Loading occupied rooms…</p>}
          {rooms?.length === 0 && <p>No guests are checked in. A visitor needs a host in an occupied room.</p>}
          {rooms?.length > 0 && (
            <div className="gr-visitor-form">
              <label className="gr-field gr-wide"><span className="gr-label">Room and host</span>
                <select name="bookingId" required defaultValue="">
                  <option value="">Choose an occupied room</option>
                  {rooms.map(host => <option key={host.id} value={host.id}>Room {host.room} · {host.name}</option>)}
                </select>
              </label>
              <label className="gr-field"><span className="gr-label">Visitor’s full name</span>
                <input name="fullName" required minLength={2} maxLength={120} />
              </label>
              <label className="gr-field"><span className="gr-label">Phone number</span>
                <input name="phone" type="tel" required minLength={7} maxLength={20} />
              </label>
              <label className="gr-field"><span className="gr-label">Photo ID type</span>
                <select name="idType" required defaultValue="">
                  <option value="">Choose ID type</option>
                  {ID_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
                </select>
              </label>
              <label className="gr-field"><span className="gr-label">ID number</span>
                <input name="idNumber" required minLength={3} maxLength={40} />
              </label>
              <label className="gr-field"><span className="gr-label">Address (optional)</span>
                <input name="address" maxLength={300} />
              </label>
              <label className="gr-field"><span className="gr-label">Purpose (optional)</span>
                <input name="purpose" maxLength={200} />
              </label>
            </div>
          )}
        </div>
        <footer className="gr-modal-foot">
          {error && <p className="gr-danger" role="alert">{error}</p>}
          <span className="gr-spacer" />
          <button type="button" className="gr-btn gr-btn-ghost" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="gr-btn gr-btn-primary" disabled={saving || !rooms?.length}>{saving ? 'Signing in…' : 'Sign in visitor'}</button>
        </footer>
      </form>
    </div>
  );
}

export default function RegisterView() {
  return <PropertyRegister key={getActiveHotelId()} />;
}

function PropertyRegister() {
  const { isDark } = useTheme();
  const zone = getStaffUser()?.company?.settings?.timezone || 'Asia/Kathmandu';
  const [from, setFrom] = useState(() => registerDay(new Date(), zone));
  const [to, setTo] = useState(from);
  const [visitors, setVisitors] = useState(false);
  const [foreign, setForeign] = useState(false);
  const [inside, setInside] = useState(true);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const [booking, setBooking] = useState(null);
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(null);
  const [exporting, setExporting] = useState(false);
  const refresh = () => setRevision(r => r + 1);
  const query = registerQuery({ visitors, inside, foreign, from, to });
  const key = JSON.stringify([visitors, query, revision]);

  useEffect(() => {
    const [showVisitors, params] = JSON.parse(key);
    if (params.error) return;
    let cancelled = false;
    const fetchRows = showVisitors ? getRoomVisitors : getGuestRegister;
    fetchRows(params).then(({ data }) => {
      if (!cancelled) setResult({ key, rows: showVisitors ? data.visitors : data.entries });
    }).catch(err => {
      if (!cancelled) setResult({ key, error: err.response?.data?.message || 'Could not load this list. Try refreshing.' });
    });
    return () => { cancelled = true; };
  }, [key]);

  const current = key === result?.key ? result : null;
  const rows = current?.rows;
  const error = query.error || current?.error;
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const when = value => value ? fmt.format(new Date(value)) : '—';

  const signOut = async row => {
    if (signingOut || !window.confirm(`Sign out ${row.fullName} from Room ${row.roomNumber}?`)) return;
    setSigningOut(row._id);
    try {
      await signOutRoomVisitor(row._id);
      toast.success('Visitor signed out.');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not confirm sign-out. Check the refreshed list.');
    } finally {
      setSigningOut(null);
      refresh();
    }
  };

  const download = async () => {
    setExporting(true);
    try {
      const blob = await (visitors ? downloadRoomVisitors : downloadGuestRegister)(query);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const kind = visitors ? 'visitors' : foreign ? 'foreign-guests' : 'guest-register';
      link.download = `${kind}-${query.inside ? 'inside' : from + '-to-' + to}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error('Could not download the CSV. Refresh the list and try again.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <section className={`gr-page register-screen${isDark ? ' gr-dark' : ''}`}>
      <header className="gr-page-head">
        <div><h1>Register</h1><p className="gr-muted">Guest stays and room visits · {zone.replace('_', ' ')} time</p></div>
        {visitors && <button className="gr-btn gr-btn-primary" onClick={() => setSigningIn(true)}><UserPlus size={17} aria-hidden />Sign in a visitor</button>}
      </header>

      <div className="gr-tabs" role="group" aria-label="Register lists">
        <button className={`gr-tab${!visitors ? ' active' : ''}`} aria-pressed={!visitors} onClick={() => setVisitors(false)}>Guests staying</button>
        <button className={`gr-tab${visitors ? ' active' : ''}`} aria-pressed={visitors} onClick={() => setVisitors(true)}>Visitors</button>
      </div>

      <div className="gr-card gr-filters">
        {!(visitors && inside) && <>
          <label className="gr-field"><span className="gr-label">From</span><input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
          <label className="gr-field"><span className="gr-label">To</span><input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        </>}
        {visitors
          ? <label className="gr-check"><input type="checkbox" checked={inside} onChange={event => setInside(event.target.checked)} />Inside now only</label>
          : <label className="gr-check"><input type="checkbox" checked={foreign} onChange={event => setForeign(event.target.checked)} />Foreign guests only</label>}
        <button className="gr-btn gr-btn-ghost" onClick={refresh} disabled={!!query.error}><RefreshCw size={16} aria-hidden />Refresh</button>
        <button className="gr-btn gr-btn-soft" disabled={!rows?.length || exporting} onClick={download}><Download size={16} aria-hidden />{exporting ? 'Preparing…' : 'Export CSV'}</button>
      </div>
      {error && <p role="alert" className="gr-danger">{error}</p>}
      {!error && !rows && <p role="status" className="gr-center">Loading register…</p>}
      {rows && <>
        <p role="status" className="gr-muted">
          {rows.length} {visitors ? 'visitor' : 'guest'}{rows.length !== 1 && 's'}
          {visitors && inside ? ' inside now' : ' in this date range'}.
          {visitors && rows.length === 1000 && ' Showing the latest 1,000. Export CSV for all visits.'}
          {rows.length > 0 && ' CSV files contain personal details. Store them securely.'}
        </p>
        {!rows.length && <div className="gr-card gr-empty">
          {visitors && inside ? 'No visitors are signed in. Clear “Inside now only” to see previous visits.' : 'No matching records. Try another date or filter.'}
        </div>}
        <ul className="gr-rows">
          {rows.map(row => (
            <li key={row._id} className="gr-card gr-row">
              <div className="gr-row-main">
                <div className="gr-row-top">
                  <span className="gr-room">Room {row.roomNumber || '—'}</span>
                  <span className="gr-name">{row.fullName}</span>
                  {!visitors && row.kind === 'child' && <span className="gr-tag">Child</span>}
                  {!visitors && row.foreign && <span className={`gr-tag${row.fnmisRecorded ? '' : ' gr-tag-warn'}`}>FNMIS {row.fnmisRecorded ? 'recorded' : 'pending'}</span>}
                  {visitors && !row.outAt && <span className="gr-chip gr-chip-ok">Inside</span>}
                </div>
                {visitors ? <>
                  <p className="gr-meta">Visiting {row.guestName}{row.purpose && ` · ${row.purpose}`}</p>
                  <p className="gr-meta">In {when(row.inAt)}{row.outAt && ` · Out ${when(row.outAt)}`}</p>
                </> : <>
                  <p className="gr-meta">{row.nationality || 'Nationality missing'} · {row.bookingRef}</p>
                  <p className="gr-meta">Arrived {when(row.arrivedAt)} · {row.departedAt ? `Left ${when(row.departedAt)}` : 'In house'}</p>
                </>}
              </div>
              {visitors ? !row.outAt && (
                <button className="gr-btn gr-btn-ghost" aria-label={`Sign out ${row.fullName}`} disabled={!!signingOut} onClick={() => signOut(row)}>
                  {signingOut === row._id ? 'Signing out…' : 'Sign out'}
                </button>
              ) : (
                <button className="gr-btn gr-btn-soft" aria-label={`Open stay for ${row.fullName}`} onClick={() => setBooking(row.booking)}>Open stay</button>
              )}
            </li>
          ))}
        </ul>
      </>}
      {booking && <GuestRegistrationModal bookingId={booking} isOpen onClose={() => setBooking(null)} onSaved={refresh} />}
      {signingIn && <VisitorDialog onClose={() => setSigningIn(false)} onSignedIn={() => {
        setSigningIn(false);
        setInside(true);
        refresh();
        toast.success('Visitor signed in.');
      }} />}
    </section>
  );
}
