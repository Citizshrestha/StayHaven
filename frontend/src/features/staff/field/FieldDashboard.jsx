import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
  Sparkles, Wrench, BellRing, CheckCircle2, UserCog, RefreshCw, Bell, Moon, Sun, LogOut, MessageCircle,
  ClipboardList, DoorOpen, Plus,
} from 'lucide-react';
import './FieldDashboard.css';
import { useStaffAuth } from '../../../core/context/StaffAuthContext';
import { useSocket } from '../../../core/context/SocketContext';
import { useNotifications } from '../../../core/context/useNotifications';
import { useTheme } from '../../../core/hooks/useTheme';
import { getActiveProperty } from '../../../core/api/services/staffAccount.service';
import * as fieldApi from '../../../core/api/services/field.service';
import StaffSettings from '../../../shared/components/StaffSettings';
import MessagingPanel from '../../../shared/components/MessagingPanel';
import { Button, Sheet } from './parts';
import { ago, initialsOf } from './format';
import RequestsView from './RequestsView';
import ReportProblemSheet from './ReportProblemSheet';
import { RoomsView, HousekeepingDoneView, DoneSheet, NoteSheet } from './HousekeepingViews';
import { JobsView, OutOfServiceView, MaintenanceDoneView, FinishSheet, PauseSheet } from './MaintenanceViews';

const TEAMS = {
  housekeeping: {
    label: 'Housekeeping',
    icon: Sparkles,
    load: fieldApi.getHousekeepingWork,
    views: [
      { id: 'rooms', label: 'Rooms', icon: Sparkles },
      { id: 'requests', label: 'Requests', icon: BellRing },
      { id: 'done', label: 'Done', icon: CheckCircle2 },
      { id: 'account', label: 'Account', icon: UserCog },
    ],
  },
  maintenance: {
    label: 'Maintenance',
    icon: Wrench,
    load: fieldApi.getMaintenanceWork,
    views: [
      { id: 'jobs', label: 'Jobs', icon: ClipboardList },
      { id: 'rooms', label: 'Rooms', icon: DoorOpen },
      { id: 'requests', label: 'Requests', icon: BellRing },
      { id: 'done', label: 'Done', icon: CheckCircle2 },
      { id: 'account', label: 'Account', icon: UserCog },
    ],
  },
};

// Events that can change what is on the screen.
const LIVE_EVENTS = [
  'housekeeping-update', 'room-update', 'request-update', 'new-guest-request',
  'maintenance-update', 'booking-update', 'notification',
];

const refreshMs = () => {
  try {
    const s = JSON.parse(localStorage.getItem('fieldSettings') || 'null');
    return { off: 0, '30s': 30000, '1m': 60000, '2m': 120000, '5m': 300000 }[s?.autoRefresh] ?? 60000;
  } catch {
    return 60000;
  }
};

const FieldDashboard = ({ team = 'housekeeping' }) => {
  const cfg = TEAMS[team] || TEAMS.housekeeping;
  const navigate = useNavigate();
  const location = useLocation();
  const { staffUser, logout } = useStaffAuth();
  const { subscribe, isConnected } = useSocket();
  const { notifications, unreadCount, markAllRead } = useNotifications();
  const { isDark, toggleTheme } = useTheme();

  const viewIds = useMemo(() => cfg.views.map((v) => v.id), [cfg]);
  const hash = location.hash.slice(1);
  const view = viewIds.includes(hash) ? hash : viewIds[0];
  const go = useCallback((id) => {
    if (id === view) return;
    navigate({ hash: id === viewIds[0] ? '' : id });
    window.scrollTo?.({ top: 0 });
  }, [navigate, view, viewIds]);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [messagingOpen, setMessagingOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [report, setReport] = useState(null); // { room } | {}
  const [doneCard, setDoneCard] = useState(null);
  const [noteCard, setNoteCard] = useState(null);
  const [finishJob, setFinishJob] = useState(null);
  const [pauseJob, setPauseJob] = useState(null);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  const property = getActiveProperty();
  const hotelName = (typeof property === 'object' && property?.name) || staffUser?.assignedProperties?.[0]?.name || '';
  const firstName = String(staffUser?.fullname || '').trim().split(/\s+/)[0] || 'there';

  // ── Loading ────────────────────────────────────────
  const inFlight = useRef(false);
  const load = useCallback(async ({ silent = false } = {}) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (!silent) setRefreshing(true);
    try {
      const res = await cfg.load();
      if (res?.success) {
        setData(res.data);
        setLoadError('');
      } else {
        setLoadError(res?.message || 'Could not load your work.');
      }
    } catch (err) {
      setLoadError(fieldApi.errorText(err, 'Could not load your work.'));
    } finally {
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
      setNow(Date.now());
    }
  }, [cfg]);

  useEffect(() => { load(); }, [load]);

  // Live updates (coalesced), and a catch-up on reconnect / tab focus.
  useEffect(() => {
    if (!subscribe) return undefined;
    let timer = null;
    const soon = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; load({ silent: true }); }, 400);
    };
    const offs = LIVE_EVENTS.map((e) => subscribe(e, soon));
    return () => { offs.forEach((off) => off?.()); if (timer) clearTimeout(timer); };
  }, [subscribe, load]);

  useEffect(() => { if (isConnected) load({ silent: true }); }, [isConnected, load]);

  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') load({ silent: true }); };
    const onOnline = () => { setOnline(true); load({ silent: true }); };
    const onOffline = () => setOnline(false);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    let id = null;
    const setup = () => {
      if (id) clearInterval(id);
      const ms = refreshMs();
      id = ms ? setInterval(() => load({ silent: true }), ms) : null;
    };
    setup();
    window.addEventListener('staff-settings-updated', setup);
    const tick = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('staff-settings-updated', setup);
      if (id) clearInterval(id);
      clearInterval(tick);
    };
  }, [load]);

  // ── Actions ────────────────────────────────────────
  // Runs an action; on success shows its message, on failure the server's
  // reason (someone else took it, it changed...) and reloads either way.
  const act = useCallback(async (id, fn, fallbackOk) => {
    setBusyId(id);
    try {
      const res = await fn();
      if (fallbackOk) toast.success(res?.message || fallbackOk);
      return true;
    } catch (err) {
      toast.error(fieldApi.errorText(err));
      return false;
    } finally {
      setBusyId(null);
      load({ silent: true });
    }
  }, [load]);

  const runSheet = useCallback(async (fn, fallbackOk, close) => {
    setSheetBusy(true);
    try {
      const res = await fn();
      toast.success(res?.message || fallbackOk);
      close();
    } catch (err) {
      toast.error(fieldApi.errorText(err));
      if (err?.response?.status === 409 || err?.response?.status === 404) close();
    } finally {
      setSheetBusy(false);
      load({ silent: true });
    }
  }, [load]);

  const hk = {
    onStart: (c) => act(c._id, () => fieldApi.startCleaning(c._id), `Room ${c.roomNumber} started`),
    onDone: (c) => setDoneCard(c),
    onRelease: (c) => act(c._id, () => fieldApi.releaseCleaning(c._id), `Room ${c.roomNumber} given back`),
    onNote: (c) => setNoteCard(c),
    onReport: (c) => setReport({ room: c.roomId ? { _id: c.roomId, roomNumber: c.roomNumber } : null }),
  };
  const mt = {
    onStart: (j) => act(j._id, () => fieldApi.startJob(j._id), 'Job started'),
    onPause: (j) => setPauseJob(j),
    onFinish: (j) => setFinishJob(j),
    // Ticking a step saves quietly; only a failure is shown.
    onChecklist: (j, list) => act(j._id, () => fieldApi.updateJobChecklist(j._id, list), null),
  };
  const requests = {
    onAccept: (r) => act(r._id, () => fieldApi.acceptRequest(r._id), "It's yours"),
    onDone: (r) => act(r._id, () => fieldApi.finishRequest(r._id), 'Marked done'),
  };

  const handleLogout = async () => {
    try { await logout(); } finally { navigate('/staff/login', { replace: true }); }
  };

  const openAlerts = () => {
    setAlertsOpen(true);
    if (unreadCount > 0) markAllRead();
  };

  // ── Badges ─────────────────────────────────────────
  const badges = useMemo(() => {
    const s = data?.stats || {};
    return {
      rooms: team === 'housekeeping' ? s.mine || 0 : s.outOfService || 0,
      jobs: s.mine || 0,
      requests: s.requests || 0,
    };
  }, [data, team]);

  // ── Views ──────────────────────────────────────────
  const tiles = data && (team === 'housekeeping' ? [
    { n: data.stats.mine, l: 'My rooms', go: 'rooms' },
    { n: data.stats.available, l: 'To take', go: 'rooms' },
    { n: data.stats.cleanedToday, l: 'Cleaned today', go: 'done' },
  ] : [
    { n: data.stats.mine, l: 'My jobs', go: 'jobs' },
    { n: data.stats.available, l: 'To take', go: 'jobs' },
    { n: data.stats.overdue, l: 'Overdue', go: 'jobs', warn: data.stats.overdue > 0 },
  ]);

  const renderView = () => {
    if (view === 'account') {
      return (
        <div className="fd-account">
          <StaffSettings variant="field" onClose={() => go(viewIds[0])} />
          <Button variant="secondary" icon={LogOut} onClick={() => setConfirmLogout(true)}>Log out</Button>
        </div>
      );
    }
    if (loading && !data) {
      return <div className="fd-list" aria-busy="true" aria-label="Loading">{[0, 1, 2].map((i) => <div key={i} className="fd-skel" />)}</div>;
    }
    if (!data) {
      return (
        <div className="fd-error" role="alert">
          <span>{loadError || 'Could not load your work.'}</span>
          <Button variant="secondary" icon={RefreshCw} onClick={() => load()}>Try again</Button>
        </div>
      );
    }
    const showTiles = (team === 'housekeeping' && view === 'rooms') || (team === 'maintenance' && view === 'jobs');
    return (
      <>
        {showTiles && (
          <div className="fd-tiles">
            {tiles.map((t) => (
              <button key={t.l} type="button" className={`fd-tile ${t.warn ? 'warn' : ''}`} onClick={() => go(t.go)}>
                <div className="fd-tile-n">{t.n}</div>
                <div className="fd-tile-l">{t.l}</div>
              </button>
            ))}
          </div>
        )}
        {team === 'housekeeping' && view === 'rooms' && <RoomsView data={data} busyId={busyId} now={now} {...hk} />}
        {team === 'housekeeping' && view === 'done' && <HousekeepingDoneView data={data} />}
        {team === 'maintenance' && view === 'jobs' && <JobsView data={data} busyId={busyId} now={now} {...mt} />}
        {team === 'maintenance' && view === 'rooms' && (
          <OutOfServiceView
            rooms={data.outOfService}
            busyId={busyId}
            onBackInService={(r) => act(r._id, () => fieldApi.roomBackInService(r._id), `Room ${r.roomNumber} sent for cleaning`)}
            onReport={(room) => setReport({ room })}
          />
        )}
        {team === 'maintenance' && view === 'done' && <MaintenanceDoneView data={data} />}
        {view === 'requests' && <RequestsView requests={data.requests} busyId={busyId} now={now} {...requests} />}
      </>
    );
  };

  const TeamIcon = cfg.icon;
  const navItems = cfg.views.map((v) => ({ ...v, badge: badges[v.id] || 0 }));
  const navButton = (v) => {
    const Icon = v.icon;
    return (
      <button key={v.id} type="button" data-view={v.id} className={`fd-nav-btn ${view === v.id ? 'active' : ''}`}
        onClick={() => go(v.id)} aria-current={view === v.id ? 'page' : undefined}
        aria-label={v.badge ? `${v.label}, ${v.badge}` : v.label}>
        <Icon size={22} aria-hidden="true" />
        <span className="fd-nav-label">{v.label}</span>
        {v.badge > 0 && <span className="fd-dot">{v.badge > 99 ? '99+' : v.badge}</span>}
      </button>
    );
  };

  return (
    <div className={`fd fd-team-${team} ${isDark ? 'fd-dark' : ''}`}>
      <div className="fd-shell">
        <aside className="fd-rail" aria-label={`${cfg.label} menu`}>
          <div className="fd-rail-brand"><span className="fd-brand-icon"><TeamIcon size={18} /></span>{cfg.label}</div>
          {navItems.map(navButton)}
          <button type="button" className="fd-nav-btn" onClick={() => setMessagingOpen((o) => !o)}>
            <MessageCircle size={22} aria-hidden="true" /><span className="fd-nav-label">Messages</span>
          </button>
          <div className="fd-rail-spacer" />
          <button type="button" className="fd-nav-btn" onClick={() => setConfirmLogout(true)}>
            <LogOut size={22} aria-hidden="true" /><span className="fd-nav-label">Log out</span>
          </button>
        </aside>

        <div className="fd-main">
          <header className="fd-header">
            <div className="fd-avatar" aria-hidden="true">{initialsOf(staffUser?.fullname)}</div>
            <div className="fd-who">
              <div className="fd-who-name">Hello, {firstName}</div>
              <div className="fd-who-sub">{cfg.label}{hotelName ? ` · ${hotelName}` : ''}</div>
            </div>
            <div className="fd-header-actions">
              <button type="button" className="fd-icon-btn" onClick={() => setReport({ room: null })} aria-label="Report a problem" title="Report a problem">
                <Plus size={20} />
              </button>
              <button type="button" className="fd-icon-btn" onClick={() => setMessagingOpen((o) => !o)} aria-label="Messages" title="Messages">
                <MessageCircle size={20} />
              </button>
              <button type="button" className="fd-icon-btn" onClick={openAlerts} aria-label={unreadCount ? `Alerts, ${unreadCount} new` : 'Alerts'} title="Alerts">
                <Bell size={20} />
                {unreadCount > 0 && <span className="fd-dot">{unreadCount > 99 ? '99+' : unreadCount}</span>}
              </button>
              <button type="button" className="fd-icon-btn" onClick={() => load()} disabled={refreshing} aria-label="Refresh" title="Refresh">
                <RefreshCw size={20} className={refreshing ? 'fd-spin' : ''} />
              </button>
              <button type="button" className="fd-icon-btn fd-wide-only" onClick={toggleTheme} aria-label={isDark ? 'Light mode' : 'Dark mode'} title={isDark ? 'Light mode' : 'Dark mode'}>
                {isDark ? <Sun size={20} /> : <Moon size={20} />}
              </button>
            </div>
          </header>

          {!online && <div className="fd-offline" role="status">You are offline. Changes will fail until you are back online.</div>}
          {online && data && loadError && <div className="fd-offline" role="status">Could not refresh: {loadError}</div>}

          <main className="fd-content">{renderView()}</main>
        </div>
      </div>

      <nav className="fd-nav" aria-label={`${cfg.label} menu`}>{navItems.map(navButton)}</nav>

      <MessagingPanel isOpen={messagingOpen} onToggle={() => setMessagingOpen((o) => !o)} showFab={false} />

      <ReportProblemSheet open={Boolean(report)} presetRoom={report?.room || null} onClose={() => setReport(null)} onReported={() => load({ silent: true })} />

      <DoneSheet key={`done-${doneCard?._id || 'none'}`} card={doneCard} busy={sheetBusy} onClose={() => setDoneCard(null)}
        onConfirm={(c, note) => runSheet(() => fieldApi.finishCleaning(c._id, note), `Room ${c.roomNumber} is clean`, () => setDoneCard(null))} />
      <NoteSheet key={`note-${noteCard?._id || 'none'}`} card={noteCard} busy={sheetBusy} onClose={() => setNoteCard(null)}
        onSave={(c, note) => runSheet(() => fieldApi.saveCleaningNote(c._id, note), 'Note saved', () => setNoteCard(null))} />
      <FinishSheet key={`finish-${finishJob?._id || 'none'}`} job={finishJob} busy={sheetBusy} onClose={() => setFinishJob(null)}
        onConfirm={(j, details) => runSheet(() => fieldApi.completeJob(j._id, details), 'Job finished', () => setFinishJob(null))} />
      <PauseSheet key={`pause-${pauseJob?._id || 'none'}`} job={pauseJob} busy={sheetBusy} onClose={() => setPauseJob(null)}
        onConfirm={(j, reason) => runSheet(() => fieldApi.pauseJob(j._id, reason), 'Job on hold', () => setPauseJob(null))} />

      <Sheet open={alertsOpen} title="Alerts" onClose={() => setAlertsOpen(false)}>
        {notifications.length ? (
          <div>
            {notifications.slice(0, 30).map((n) => (
              <div className="fd-alert" key={n.id}>
                <div className="fd-alert-title">{n.title || n.message}</div>
                {n.title && n.message && <div className="fd-alert-msg">{n.message}</div>}
                <div className="fd-alert-time">{ago(n.createdAt, now)}</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="fd-sheet-text">No alerts yet. New rooms, jobs and guest requests show up here.</p>
        )}
      </Sheet>

      <Sheet open={confirmLogout} title="Log out?" onClose={() => setConfirmLogout(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirmLogout(false)}>Stay</Button>
            <Button variant="danger" icon={LogOut} onClick={handleLogout}>Log out</Button>
          </>
        )}>
        <p className="fd-sheet-text">You will stop getting alerts on this phone until you sign in again.</p>
      </Sheet>
    </div>
  );
};

export default FieldDashboard;
