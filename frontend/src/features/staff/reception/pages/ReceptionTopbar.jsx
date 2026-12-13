import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import {
  Search, Bell, Sun, Moon, Plus, UserPlus, Bed, FileText, Clock, DollarSign,
  AlertTriangle, ConciergeBell, CheckCircle, CalendarCheck, CalendarX, Building2,
  MessageCircle, UtensilsCrossed, ClipboardCheck, Receipt,
} from 'lucide-react';
import { useTheme } from '../../../../core/hooks/useTheme';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import { useSocket } from '../../../../core/context/SocketContext';
import * as msgService from '../../../../core/api/services/messaging.service';
import * as receptionApi from '../../../../core/api/services/reception.service';
import { NOTIFICATION_TABS, filterNotifications, isWalletReview, notificationTarget, payloadOf } from '../lib/notificationRoutes';

// Page names, the same as the sidebar.
const VIEW_LABELS = {
  dashboard: 'Dashboard',
  bookings: 'Reservations',
  checkinout: 'Check-In / Out',
  rooms: 'Rooms',
  housekeeping: 'Housekeeping',
  guests: 'Guests',
  orders: 'Orders',
  restaurantBills: 'Restaurant Bills',
  billing: 'Billing',
  guestEmails: 'Guest Emails',
  reports: 'Reports',
  staff: 'Staff',
  settings: 'Settings',
};

/* ── Real-time clock ── */
const LiveClock = () => {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const time = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  const date = now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return (
    <div className="sh-clock">
      <div className="sh-clock-time">{time}</div>
      <div className="sh-clock-date">{date}</div>
    </div>
  );
};

/* ── Occupancy ring ── */
const OccupancyRing = ({ pct }) => {
  const r = 14; const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  return (
    <div className="sh-occ-ring" title={`Occupancy ${pct}%`}>
      <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden="true">
        <circle cx="19" cy="19" r={r} fill="none" stroke="var(--border-primary)" strokeWidth="3" />
        <circle cx="19" cy="19" r={r} fill="none" stroke="#6366f1" strokeWidth="3"
          strokeDasharray={circ} strokeDashoffset={offset}
          strokeLinecap="round" style={{ transition: 'stroke-dashoffset 1s ease' }} />
      </svg>
      <span className="sh-occ-ring-label">{pct}%</span>
    </div>
  );
};

const ICONS = {
  payment_received: { icon: DollarSign, color: '#10b981' },
  payment_failed: { icon: AlertTriangle, color: '#ef4444' },
  payment_review: { icon: AlertTriangle, color: '#d97706' },
  bill_received: { icon: Receipt, color: '#10b981' },
  waiter_call: { icon: ConciergeBell, color: '#6366f1' },
  guest_request: { icon: ConciergeBell, color: '#06b6d4' },
  task_assigned: { icon: ClipboardCheck, color: '#06b6d4' },
  new_order: { icon: UtensilsCrossed, color: '#f59e0b' },
  order_status: { icon: Clock, color: '#f59e0b' },
  order_delivered: { icon: CheckCircle, color: '#10b981' },
  booking_confirmed: { icon: CalendarCheck, color: '#6366f1' },
  booking_cancelled: { icon: CalendarX, color: '#ef4444' },
  booking_reminder: { icon: CalendarCheck, color: '#6366f1' },
  message: { icon: MessageCircle, color: '#8b5cf6' },
  hotel_approved: { icon: Building2, color: '#10b981' },
  system: { icon: CheckCircle, color: '#10b981' },
  default: { icon: Bell, color: '#64748b' },
};

// Live events already shown as their own toast elsewhere on the dashboard.
const TOASTED_ELSEWHERE = ['new_order', 'order_status'];

const formatTime = (date) => {
  const d = new Date(date);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hr ago`;
  return d.toLocaleDateString();
};

const initials = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'S';
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
};

/**
 * The bar at the top of every reception page: where you are, search,
 * clock, occupancy, notifications, theme and your profile.
 */
const ReceptionTopbar = ({ activeView, views = [], onNavigate, onOpenMessageNotification, onOpenRequest, onOpenBooking, onCommand }) => {
  const { isDark, toggleTheme } = useTheme();
  const staffUser = useStaffAuth()?.staffUser || null;
  const { isConnected, subscribe } = useSocket();

  const [notifications, setNotifications] = useState([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('all');
  const [occupancy, setOccupancy] = useState(0);
  const [showPalette, setShowPalette] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const panelRef = useRef(null);
  const isLoggedIn = Boolean(staffUser);

  // Saved notifications, then live ones as they arrive.
  useEffect(() => {
    if (!isLoggedIn) return undefined;
    let alive = true;
    msgService.getNotifications({ limit: 30 })
      .then((res) => { if (alive && res?.success) { setNotifications(res.data || []); setUnread(res.unreadCount || 0); } })
      .catch(() => { /* the bell stays empty; live ones still arrive */ });
    return () => { alive = false; };
  }, [isLoggedIn]);

  // Occupancy for the ring, refreshed every two minutes.
  useEffect(() => {
    let alive = true;
    const load = () => receptionApi.getDashboardSummary()
      .then((res) => { if (alive && res?.success) setOccupancy(Math.round(Number(res.data?.occupancy?.value) || 0)); })
      .catch(() => {});
    load();
    const t = setInterval(load, 120000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const go = useCallback((n) => {
    const target = notificationTarget(n, views);
    if (!target) return;
    if (target.view === 'messages') { onOpenMessageNotification?.(n); return; }
    if (target.requestId) { onOpenRequest?.(target.requestId); return; }
    if (target.bookingId && onOpenBooking) { onOpenBooking({ id: target.bookingId, ref: target.bookingRef }); return; }
    onNavigate?.(target.view);
  }, [views, onNavigate, onOpenMessageNotification, onOpenRequest, onOpenBooking]);

  const markRead = useCallback(async (n) => {
    if (n.isRead || !n._id) return;
    setNotifications((prev) => prev.map((x) => (x._id === n._id ? { ...x, isRead: true } : x)));
    setUnread((c) => Math.max(0, c - 1));
    try {
      await msgService.markNotificationsRead([n._id]);
    } catch {
      setNotifications((prev) => prev.map((x) => (x._id === n._id ? { ...x, isRead: false } : x)));
      setUnread((c) => c + 1);
    }
  }, []);

  useEffect(() => {
    if (!subscribe || !isConnected) return undefined;
    return subscribe('notification', (n) => {
      if (!n) return;
      setNotifications((prev) => (n._id && prev.some((x) => x._id === n._id) ? prev : [n, ...prev]));
      setUnread((c) => c + 1);
      if (TOASTED_ELSEWHERE.includes(n.type)) return;
      const p = payloadOf(n);
      const id = n.type === 'guest_request' && p.requestId ? `guest-request-${p.requestId}` : `notif-${n._id || n.createdAt}`;
      const onClick = () => { markRead({ ...n, isRead: false }); go(n); };
      if (toast.isActive(id)) { toast.update(id, { onClick }); return; }
      toast.info(
        <div style={{ cursor: 'pointer' }}>
          <strong>{n.title}</strong>
          {n.message && <div style={{ fontSize: 13, marginTop: 4, opacity: 0.9 }}>{n.message}</div>}
        </div>,
        { toastId: id, autoClose: n.priority === 'high' ? 10000 : 6000, onClick },
      );
    });
  }, [subscribe, isConnected, go, markRead]);

  const handleClick = async (n) => {
    setOpen(false);
    markRead(n);
    go(n);
  };

  const markAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnread(0);
    if (!isLoggedIn) return;
    try { await msgService.markNotificationsRead(); } catch { /* next load shows the truth */ }
  };

  // Close the panel on an outside click; ⌘K / Ctrl+K opens search; Esc closes.
  useEffect(() => {
    const onDown = (e) => { if (panelRef.current && !panelRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setShowPalette((v) => !v); }
      if (e.key === 'Escape') { setShowPalette(false); setOpen(false); }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, []);

  const list = filterNotifications(notifications, tab);
  const pageLabel = VIEW_LABELS[activeView] || 'Dashboard';
  const paletteItems = [
    { icon: Plus, label: 'New booking', hint: 'Create a reservation', action: () => onCommand?.('newBooking') },
    { icon: UserPlus, label: 'Walk-in guest', hint: 'Quick check-in', action: () => onCommand?.('walkIn') },
    { icon: Search, label: 'Find a guest', hint: 'Search by name or ID', action: () => onNavigate?.('guests') },
    { icon: CalendarCheck, label: 'Reservations', hint: 'All bookings', action: () => onNavigate?.('bookings') },
    { icon: Bed, label: 'Room status', hint: 'Availability and cleaning', action: () => onNavigate?.('rooms') },
    { icon: FileText, label: 'Billing', hint: 'Invoices, transfers to verify, refunds', action: () => onNavigate?.('billing') },
    { icon: UtensilsCrossed, label: 'Orders', hint: 'Food orders', action: () => onNavigate?.('orders') },
  ].filter((item) => {
    const q = paletteQuery.trim().toLowerCase();
    return !q || item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q);
  });
  const runPalette = (item) => { setShowPalette(false); setPaletteQuery(''); item.action(); };

  return (
    <>
      <header className="sh-topbar">
        <div className="sh-topbar-left">
          <nav className="sh-breadcrumb" aria-label="Breadcrumb">
            {activeView === 'dashboard' ? (
              <span className="sh-breadcrumb-item">Home</span>
            ) : (
              <button type="button" className="sh-breadcrumb-item sh-breadcrumb-link" onClick={() => onNavigate?.('dashboard')}>Home</button>
            )}
            <span className="sh-breadcrumb-sep" aria-hidden="true">/</span>
            <span className="sh-breadcrumb-item active" aria-current="page">{pageLabel}</span>
          </nav>
        </div>

        <div className="sh-topbar-center">
          <div className="sh-search-box">
            <Search size={16} />
            <input type="text" aria-label="Search" placeholder="Search guest, booking ID, room…" onClick={() => setShowPalette(true)} onFocus={() => setShowPalette(true)} readOnly />
            <span className="sh-search-kbd">⌘K</span>
          </div>
        </div>

        <div className="sh-topbar-right">
          {/* Phones: the page name and time sit on the left, actions on the right. */}
          <div className="sh-topbar-now">
            <span className="sh-topbar-page">{pageLabel}</span>
            <LiveClock />
          </div>
          <OccupancyRing pct={occupancy} />
          <button type="button" className="sh-topbar-btn sh-topbar-search-btn" aria-label="Search" onClick={() => setShowPalette(true)}><Search size={18} /></button>
          <div ref={panelRef} style={{ position: 'relative' }}>
            <button type="button" className="sh-topbar-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <Bell size={18} />
              {unread > 0 && <span className="sh-notif-badge">{unread > 99 ? '99+' : unread}</span>}
            </button>
            {open && (
              <div className="sh-notif-panel" role="dialog" aria-label="Notifications">
                <div className="sh-notif-header">
                  <h3>Notifications</h3>
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{unread} unread</span>
                </div>
                <div className="sh-notif-tabs" role="tablist">
                  {NOTIFICATION_TABS.map((t) => (
                    <button type="button" role="tab" aria-selected={tab === t.id} key={t.id} className={`sh-notif-tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
                  ))}
                </div>
                <div className="sh-notif-list">
                  {list.length === 0 ? (
                    <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 13 }}>
                      {tab === 'all' ? 'No notifications' : `No ${NOTIFICATION_TABS.find((t) => t.id === tab)?.label.toLowerCase()} notifications`}
                    </div>
                  ) : list.map((n) => {
                    const info = isWalletReview(n) ? ICONS.payment_review : ICONS[n.type] || ICONS.default;
                    const NIcon = info.icon;
                    return (
                      <div
                        key={n._id || `${n.type}-${n.createdAt}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleClick(n)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick(n); } }}
                        aria-label={`${n.isRead ? '' : 'Unread: '}${n.title}. ${n.message || ''}`}
                        className={`sh-notif-item ${!n.isRead ? 'unread' : ''}`}
                        style={{ cursor: 'pointer' }}
                      >
                        <div className="sh-notif-icon" style={{ background: `${info.color}14` }}>
                          <NIcon size={16} style={{ color: info.color }} />
                        </div>
                        <div className="sh-notif-content">
                          <div className="sh-notif-text"><strong>{n.title}</strong>{n.message ? <> — {n.message}</> : null}</div>
                          <div className="sh-notif-time">{formatTime(n.createdAt)}</div>
                        </div>
                        {!n.isRead && <div className="sh-notif-dot" />}
                      </div>
                    );
                  })}
                </div>
                <div className="sh-notif-footer">
                  <button type="button" onClick={markAllRead}>Mark all as read</button>
                </div>
              </div>
            )}
          </div>
          <button type="button" className="sh-topbar-btn" aria-label={isDark ? 'Light mode' : 'Dark mode'} onClick={toggleTheme}>{isDark ? <Sun size={18} /> : <Moon size={18} />}</button>
          {staffUser?.profilePicture ? (
            <button type="button" className="sh-avatar-btn" style={{ padding: 0, overflow: 'hidden' }} aria-label="Your settings" onClick={() => onNavigate?.('settings')}>
              <img src={staffUser.profilePicture} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </button>
          ) : (
            <button type="button" className="sh-avatar-btn" aria-label="Your settings" onClick={() => onNavigate?.('settings')}>{initials(staffUser?.fullname)}</button>
          )}
        </div>
      </header>

      {showPalette && (
        <div className="sh-cmd-overlay" onClick={() => setShowPalette(false)}>
          <div className="sh-cmd-box" role="dialog" aria-label="Search" onClick={(e) => e.stopPropagation()}>
            <input
              className="sh-cmd-input"
              placeholder="Search guests, rooms, bookings…"
              value={paletteQuery}
              onChange={(e) => setPaletteQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && paletteItems[0]) runPalette(paletteItems[0]); }}
              autoFocus
            />
            <div className="sh-cmd-results">
              {paletteItems.length === 0 && <div style={{ padding: 16, fontSize: 13, color: 'var(--text-tertiary)' }}>Nothing matches “{paletteQuery}”.</div>}
              {paletteItems.map((item) => (
                <div
                  className="sh-cmd-item"
                  key={item.label}
                  role="button"
                  tabIndex={0}
                  style={{ cursor: 'pointer' }}
                  onClick={() => runPalette(item)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); runPalette(item); } }}
                >
                  <item.icon size={18} />
                  <div><div style={{ fontWeight: 600 }}>{item.label}</div><div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{item.hint}</div></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default ReceptionTopbar;
