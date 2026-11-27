import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Menu } from 'lucide-react';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import { setActiveProperty } from '../../../../core/utils/authSession';
import { useNotifications } from '../../../../core/context/useNotifications';
import ThemeToggle from '../../../../shared/ui/ThemeToggle';
import MessagingPanel from '../../../../shared/components/MessagingPanel';
import { isMessageNotification, resolveMessageChatTarget } from '../../../../shared/utils/notificationChatTarget';

import '../styles/hotel-admin-tokens.css';
import '../styles/shell.css';
import Sidebar from '../components/Sidebar';

import DashboardHome from './DashboardHome';
import BillingManagement from './BillingManagement';
import RestaurantManagement from './RestaurantManagement';
import TableManagement from './TableManagement';
import RoomQRManagement from './RoomQRManagement';
import OrderManagement from './OrderManagement';
import StaffManagement from './StaffManagement';
import StockManagement from './StockManagement';
import RoomsManagement from './RoomManagement';
import GuestInsights from './GuestInsights';
import ReportsAnalytics from './ReportsAnalytics';
import NotificationsManagement from './NotificationsManagement';
import PaymentSettings from './PaymentSettings';
import StayHavenBills from './StayHavenBills';
import MaintenanceManagement from './MaintenanceManagement';
import HotelSettings from './HotelSettings';
import HotelListing from './HotelListing';
import { getManagedHotels } from '../../../../core/api/services/hotelBranding.service';
import { FIELD_STAFF_ENABLED } from '../../../../core/config/features';

const SECTION_TITLES = {
  dashboard: 'Dashboard',
  rooms: 'Rooms',
  listing: 'Hotel Listing',
  restaurant: 'Restaurant',
  tables: 'Table QR Codes',
  roomqr: 'Room QR Codes',
  orders: 'Orders',
  stock: 'Stock / Inventory',
  ...(FIELD_STAFF_ENABLED ? { maintenance: 'Maintenance' } : {}),
  staff: 'Staff Management',
  billing: 'Billing & Payments',
  payments: 'Payment Settings',
  'stayhaven-bills': 'StayHaven Bills',
  guests: 'Guests',
  reports: 'Reports & Analytics',
  notifications: 'Notifications',
  settings: 'Hotel Settings',
};

// Owner / hoteladmin only sections (backend enforces authorize('owner', 'hoteladmin')).
const OWNER_ADMIN_SECTIONS = new Set(['payments', 'stayhaven-bills']);

// Old addresses that moved: "Loyalty Points" became "Guests".
const RENAMED = { loyalty: 'guests' };
const sectionFromHash = (hash) => {
  const id = String(hash || '').replace('#', '');
  return RENAMED[id] || id;
};

const HoteladminDashboard = () => {
  const navigate = useNavigate();
  const { staffUser, logout, updateUser } = useStaffAuth();
  const actorRole = String(staffUser?.role?.name || staffUser?.role || staffUser?.companyRole || '').toLowerCase();
  const canAccessOwnerAdminSections = !actorRole || actorRole === 'owner' || actorRole === 'hoteladmin' || actorRole === 'admin';
  const { unreadCount } = useNotifications();

  // The hotel(s) this person runs: name + logo for the sidebar. Owners who
  // signed in from the main login have no active hotel stored yet, so the
  // first one found becomes active (other pages read it through useHotelId).
  const [workspace, setWorkspace] = useState({ loaded: false, company: null, hotels: [] });
  const activeId = staffUser?.activeProperty?._id || staffUser?.activeProperty || null;
  useEffect(() => {
    let alive = true;
    getManagedHotels()
      .then((data) => { if (alive) setWorkspace({ loaded: true, company: data.company, hotels: data.hotels || [] }); })
      .catch(() => { if (alive) setWorkspace((w) => ({ ...w, loaded: true })); });
    return () => { alive = false; };
  }, []);
  const activeHotel = workspace.hotels.find((h) => String(h._id) === String(activeId)) || workspace.hotels[0] || null;
  useEffect(() => {
    if (!activeHotel || String(activeHotel._id) === String(activeId)) return;
    const property = { _id: activeHotel._id, name: activeHotel.name };
    updateUser({ activeProperty: property });
    setActiveProperty(property);
  }, [activeHotel, activeId, updateUser]);
  // Hotel Settings saved a new name or logo: show it in the sidebar right away.
  const onHotelChanged = useCallback((changed) => {
    setWorkspace((w) => ({ ...w, hotels: w.hotels.map((h) => (String(h._id) === String(changed._id) ? { ...h, ...changed } : h)) }));
    if (changed.name) updateUser({ activeProperty: { _id: changed._id, name: changed.name } });
  }, [updateUser]);

  const [activeSection, setActiveSection] = useState(() => {
    const hash = typeof window !== 'undefined' ? sectionFromHash(window.location.hash) : '';
    if (!SECTION_TITLES[hash]) return 'dashboard';
    if (!canAccessOwnerAdminSections && OWNER_ADMIN_SECTIONS.has(hash)) return 'dashboard';
    return hash;
  });

  useEffect(() => {
    if (!canAccessOwnerAdminSections && OWNER_ADMIN_SECTIONS.has(activeSection)) {
      setActiveSection('dashboard');
      if (typeof window !== 'undefined') window.history.replaceState(null, '', '#dashboard');
    }
  }, [activeSection, canAccessOwnerAdminSections]);

  // Live counts for sidebar badges (populated by data-backed child pages).
  const [roomCount, setRoomCount] = useState(0);
  const [activeOrders, setActiveOrders] = useState(0);

  // Responsive sidebar state (default to collapsed icon-rail on tablet 768–1023px)
  const [railCollapsed, setRailCollapsed] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px) and (min-width: 768px)').matches
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isMessagingOpen, setIsMessagingOpen] = useState(false);
  const [messagingTarget, setMessagingTarget] = useState(null);

  const handleNavigation = useCallback((sectionId) => {
    setActiveSection(sectionId);
    try {
      if (typeof window !== 'undefined') window.location.hash = `#${sectionId}`;
    } catch {
      /* hash update is best-effort */
    }
  }, []);

  // Sync with hash changes (back/forward, direct links)
  useEffect(() => {
    const onHashChange = () => {
      const raw = window.location.hash.replace('#', '');
      const newHash = sectionFromHash(raw) || 'dashboard';
      if (RENAMED[raw]) window.history.replaceState(null, '', `#${newHash}`);
      if (!SECTION_TITLES[newHash]) {
        // Unknown section: show the dashboard and fix the URL too
        window.history.replaceState(null, '', '#dashboard');
        setActiveSection('dashboard');
        return;
      }
      setActiveSection(newHash);
    };
    // An invalid hash on first load is corrected the same way
    const initial = window.location.hash.replace('#', '');
    if (RENAMED[initial]) window.history.replaceState(null, '', `#${RENAMED[initial]}`);
    else if (initial && !SECTION_TITLES[initial]) window.history.replaceState(null, '', '#dashboard');
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Close the mobile drawer whenever the section changes
  useEffect(() => {
    setMobileOpen(false);
  }, [activeSection]);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } finally {
      navigate('/staff/login', { replace: true });
    }
  }, [logout, navigate]);

  // Stable callback so DashboardHome doesn't re-fetch on every render.
  const onDashboardStats = useRef((stats) => {
    if (typeof stats?.totalRooms === 'number') setRoomCount(stats.totalRooms);
    if (typeof stats?.activeOrders === 'number') setActiveOrders(stats.activeOrders);
  }).current;
  // setState setters are stable: passing them directly avoids an inline
  // callback that made Rooms/Orders re-fetch on every parent render.
  const onRoomCount = setRoomCount;
  const onActiveCount = setActiveOrders;

  // Mobile drawer: Esc closes, focus moves into the drawer and back to the
  // hamburger, and the main column is inert while it is open.
  const hamburgerRef = useRef(null);
  const drawerRef = useRef(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (mobileOpen) {
      wasOpen.current = true;
      const first = drawerRef.current?.querySelector('button, a[href]');
      first?.focus();
      const onKey = (e) => {
        if (e.key === 'Escape') { setMobileOpen(false); return; }
        if (e.key !== 'Tab' || !drawerRef.current) return;
        const nodes = Array.from(drawerRef.current.querySelectorAll('button:not([disabled]), a[href], input, [tabindex]:not([tabindex="-1"])'))
          .filter((n) => n.offsetParent !== null);
        if (!nodes.length) return;
        const firstNode = nodes[0];
        const lastNode = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === firstNode) { e.preventDefault(); lastNode.focus(); }
        else if (!e.shiftKey && document.activeElement === lastNode) { e.preventDefault(); firstNode.focus(); }
      };
      document.addEventListener('keydown', onKey);
      return () => document.removeEventListener('keydown', onKey);
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      hamburgerRef.current?.focus();
    }
    return undefined;
  }, [mobileOpen]);

  // Hide the off-canvas drawer from keyboard/AT while it is closed on phones.
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsPhone(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const drawerHidden = isPhone && !mobileOpen;

  const renderContent = () => {
    switch (activeSection) {
      case 'dashboard':
        return <DashboardHome onNavigate={handleNavigation} onStats={onDashboardStats} />;
      case 'rooms':
        return <RoomsManagement embedded onCount={onRoomCount} />;
      case 'restaurant':
        return <RestaurantManagement embedded onNavigate={handleNavigation} />;
      case 'tables':
        // Its own page here (with title and padding); "embedded" is for the Restaurant tab.
        return <TableManagement />;
      case 'roomqr':
        return <RoomQRManagement embedded />;
      case 'orders':
        return <OrderManagement embedded onActiveCount={onActiveCount} />;
      case 'stock':
        return <StockManagement embedded />;
      case 'maintenance':
        return <MaintenanceManagement />;
      case 'staff':
        return <StaffManagement embedded />;
      case 'billing':
        return <BillingManagement />;
      case 'payments':
        return <div className="ha-page"><PaymentSettings /></div>;
      case 'stayhaven-bills':
        return <div className="ha-page"><StayHavenBills /></div>;
      case 'guests':
        return <GuestInsights />;
      case 'reports':
        return <ReportsAnalytics embedded />;
      case 'notifications':
        return (
          <NotificationsManagement
            embedded
            onNotificationClick={(notification) => {
              if (isMessageNotification(notification)) {
                setMessagingTarget({ ...resolveMessageChatTarget(notification), _reqId: Date.now() });
                setIsMessagingOpen(true);
              } else if (notification.orderId) {
                handleNavigation('orders');
              }
            }}
          />
        );
      case 'listing':
        return <div className="ha-page"><HotelListing key={activeHotel?._id || 'none'} hotel={activeHotel} loaded={workspace.loaded} /></div>;
      case 'settings':
        return <div className="ha-page"><HotelSettings hotel={activeHotel} loaded={workspace.loaded} onChanged={onHotelChanged} /></div>;
      default:
        return <DashboardHome onNavigate={handleNavigation} onStats={onDashboardStats} />;
    }
  };

  return (
    <div className="hotelAdminShell">
      <div className="ha-shell">
        {/* Off-canvas backdrop (mobile) */}
        <div
          className="ha-shell__backdrop"
          data-open={mobileOpen ? 'true' : 'false'}
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />

        {/* Sidebar */}
        <div
          ref={drawerRef}
          id="ha-nav-drawer"
          className="ha-shell__sidebar"
          data-collapsed={railCollapsed ? 'true' : 'false'}
          data-open={mobileOpen ? 'true' : 'false'}
          inert={drawerHidden ? true : undefined}
          aria-hidden={drawerHidden ? 'true' : undefined}
          {...(isPhone && mobileOpen ? { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Navigation' } : {})}
        >
          <Sidebar
            activeSection={activeSection}
            onNavigate={handleNavigation}
            onLogout={handleLogout}
            staffUser={staffUser}
            hotel={activeHotel}
            companyName={workspace.company?.name}
            roomCount={roomCount}
            activeOrders={activeOrders}
            unreadCount={unreadCount}
            collapsed={railCollapsed}
            onToggleCollapse={() => setRailCollapsed((c) => !c)}
            onMobileClose={() => setMobileOpen(false)}
          />
        </div>

        {/* Main column */}
        <div className="ha-shell__main" inert={isPhone && mobileOpen ? true : undefined}>
          {/* Mobile top bar */}
          <div className="ha-topbar">
            <button
              ref={hamburgerRef}
              type="button"
              className="ha-icon-btn ha-icon-btn--bordered"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileOpen}
              aria-controls="ha-nav-drawer"
            >
              <Menu size={20} aria-hidden="true" />
            </button>
            <span className="ha-topbar__title">{SECTION_TITLES[activeSection]}</span>
            <span className="ha-topbar__spacer" />
            <ThemeToggle />
          </div>

          <main className="ha-shell__content">{renderContent()}</main>
        </div>
      </div>
      <MessagingPanel
        isOpen={isMessagingOpen}
        onToggle={() => setIsMessagingOpen((v) => !v)}
        initialChat={messagingTarget}
        showFab={true}
      />
    </div>
  );
};

export default HoteladminDashboard;
