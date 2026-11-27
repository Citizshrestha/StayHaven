import React from 'react';
import {
  BarChart3,
  BedDouble,
  Bell,
  ChevronsLeft,
  ChevronsRight,
  CreditCard,
  LayoutGrid,
  LogOut,
  Package,
  QrCode,
  ShoppingBag,
  Star,
  Users,
  UtensilsCrossed,
  Wallet,
  Receipt,
  Settings,
  Wrench,
  X,
  Images,
} from 'lucide-react';
import ThemeToggle from '../../../../shared/ui/ThemeToggle';
import styles from './Sidebar.module.css';
import { FIELD_STAFF_ENABLED } from '../../../../core/config/features';

/**
 * HotelAdmin Sidebar
 *
 * Navigation driven by section id (activeSection prop). Positioned by the
 * shell wrapper (fixed rail on desktop, off-canvas drawer on mobile).
 *
 * Props:
 *   activeSection      current active section id
 *   onNavigate         (sectionId) => void
 *   onLogout           () => void
 *   staffUser          { fullname, activeProperty: { name } }
 *   hotel              active hotel { name, logo } (from /hotels/managed)
 *   companyName        shown while the company has no hotel yet
 *   roomCount / activeOrders / unreadCount — live badge counts
 *   collapsed          icon-rail mode (tablet)
 *   onToggleCollapse   toggle icon-rail
 *   onMobileClose      close off-canvas drawer (mobile)
 */
const NavItem = ({ id, label, Icon, iconClass, badge, badgeClass, activeSection, onNav, collapsed }) => {
  const active = activeSection === id;
  return (
    <button
      type="button"
      className={`${styles.navItem}${active ? ` ${styles.active}` : ''}`}
      onClick={() => onNav(id)}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? label : undefined}
      aria-label={badge > 0 ? `${label}, ${badge}` : undefined}
    >
      <span className={`${styles.iconWrap} ${styles[iconClass]}`}>
        {React.createElement(Icon, { size: 16, strokeWidth: 2, 'aria-hidden': true })}
      </span>
      <span className={styles.navLabel}>{label}</span>
      {badge !== undefined && badge !== null && badge > 0 && (
        <span className={`${styles.badge} ${styles[badgeClass]}`} aria-hidden="true">{badge}</span>
      )}
    </button>
  );
};

const Sidebar = ({
  activeSection,
  onNavigate,
  onLogout,
  staffUser,
  hotel = null,
  companyName = '',
  roomCount = 0,
  activeOrders = 0,
  unreadCount = 0,
  collapsed = false,
  onToggleCollapse,
  onMobileClose,
}) => {
  const hotelName =
    hotel?.name || staffUser?.activeProperty?.name || companyName || 'Your hotel';
  const [logoFailed, setLogoFailed] = React.useState(false);
  React.useEffect(() => { setLogoFailed(false); }, [hotel?.logo]);
  const showLogo = Boolean(hotel?.logo) && !logoFailed;
  const adminName = staffUser?.fullname || 'Admin';
  const avatarInitial = adminName.charAt(0).toUpperCase();
  const actorRole = String(staffUser?.role?.name || staffUser?.role || staffUser?.companyRole || '').toLowerCase();
  const canManageHotelFinanceSettings = actorRole === 'owner' || actorRole === 'hoteladmin' || actorRole === 'admin';

  const handleNav = (id) => {
    onNavigate(id);
    onMobileClose?.();
  };

  // Shared props for every nav item (NavItem lives outside render so focus
  // isn't lost when badge counts update).
  const nav = { activeSection, onNav: handleNav, collapsed };

  return (
    <aside
      className={`${styles.sidebar}${collapsed ? ` ${styles.collapsed}` : ''}`}
      aria-label="Hotel admin navigation"
    >
      {/* ── Logo Section ── */}
      <div className={styles.logoSection}>
        <div className={`${styles.logoIcon}${showLogo ? ` ${styles.logoIconImage}` : ''}`} aria-hidden="true" title={collapsed ? hotelName : undefined}>
          {showLogo ? (
            <img src={hotel.logo} alt="" onError={() => setLogoFailed(true)} />
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="white" xmlns="http://www.w3.org/2000/svg">
              <path d="M3 21h18v-2H3v2zm0-4h18v-2H3v2zm2-4h14v-2H5v2zm2-4h10V7H7v2zm2-6v2h6V3H9z" />
            </svg>
          )}
        </div>
        <div className={styles.logoText}>
          <span className={styles.hotelName} title={hotelName}>{hotelName}</span>
          <span className={styles.propertyLabel}>Property Management</span>
        </div>
        <button
          type="button"
          className={styles.mobileClose}
          onClick={onMobileClose}
          aria-label="Close navigation menu"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {/* ── Scrollable Nav Body ── */}
      <nav className={styles.navBody} aria-label="Main navigation">
        {/* Collapse toggle (tablet icon-rail) */}
        <button
          type="button"
          className={styles.collapseBtn}
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronsRight size={16} aria-hidden="true" /> : <ChevronsLeft size={16} aria-hidden="true" />}
        </button>

        <span className={`${styles.sectionLabel} ${styles.sectionLabelFirst}`}>Main</span>
        <NavItem {...nav} id="dashboard" label="Dashboard" Icon={LayoutGrid} iconClass="iconDashboard" />
        <NavItem {...nav} id="rooms" label="Rooms" Icon={BedDouble} iconClass="iconRooms" badge={roomCount} badgeClass="badgeGreen" />
        <NavItem {...nav} id="listing" label="Hotel Listing" Icon={Images} iconClass="iconRooms" />

        <span className={styles.sectionLabel}>Operations</span>
        <NavItem {...nav} id="restaurant" label="Restaurant" Icon={UtensilsCrossed} iconClass="iconRestaurant" />
        <NavItem {...nav} id="tables" label="Table QR Codes" Icon={QrCode} iconClass="iconTableQR" />
        <NavItem {...nav} id="roomqr" label="Room QR Codes" Icon={QrCode} iconClass="iconRoomQR" />
        <NavItem {...nav} id="orders" label="Orders" Icon={ShoppingBag} iconClass="iconOrders" badge={activeOrders} badgeClass="badgeAmber" />
        <NavItem {...nav} id="stock" label="Stock / Inventory" Icon={Package} iconClass="iconStock" />
        {FIELD_STAFF_ENABLED && <NavItem {...nav} id="maintenance" label="Maintenance" Icon={Wrench} iconClass="iconOrders" />}

        <span className={styles.sectionLabel}>People</span>
        <NavItem {...nav} id="staff" label="Staff Management" Icon={Users} iconClass="iconStaff" />

        <span className={styles.sectionLabel}>Finance</span>
        <NavItem {...nav} id="billing" label="Billing & Payments" Icon={CreditCard} iconClass="iconBilling" />
        {canManageHotelFinanceSettings && (
          <NavItem {...nav} id="payments" label="Payment Settings" Icon={Wallet} iconClass="iconBilling" />
        )}
        {canManageHotelFinanceSettings && (
          <NavItem {...nav} id="stayhaven-bills" label="StayHaven Bills" Icon={Receipt} iconClass="iconBilling" />
        )}
        <NavItem {...nav} id="guests" label="Guests" Icon={Star} iconClass="iconLoyalty" />

        <span className={styles.sectionLabel}>Insights</span>
        <NavItem {...nav} id="reports" label="Reports & Analytics" Icon={BarChart3} iconClass="iconReports" />

        <hr className={styles.divider} />

        <NavItem {...nav} id="notifications" label="Notifications" Icon={Bell} iconClass="iconNotifications" badge={unreadCount} badgeClass="badgeRed" />
        <NavItem {...nav} id="settings" label="Hotel Settings" Icon={Settings} iconClass="iconReports" />
      </nav>

      {/* ── Footer — Profile + Theme toggle + Logout ── */}
      <div className={styles.footer}>
        <div className={styles.profileCard}>
          <div className={styles.avatar} aria-hidden="true">{avatarInitial}</div>
          <div className={styles.profileInfo}>
            <span className={styles.profileName}>{adminName}</span>
            <span className={styles.profileRole}>{staffUser?.role?.name || staffUser?.role || 'Hotel team'}</span>
          </div>
        </div>

        {/* Theme toggle stays reachable in the collapsed rail too */}
        <div className={styles.themeRow}>
          {!collapsed && <span className={styles.themeRowLabel}>Theme</span>}
          <ThemeToggle />
        </div>

        <button type="button" className={styles.navItem} onClick={onLogout} style={{ marginTop: '6px' }} title={collapsed ? 'Logout' : undefined}>
          <span className={`${styles.iconWrap} ${styles.iconLogout}`}>
            <LogOut size={16} strokeWidth={2} aria-hidden="true" />
          </span>
          <span className={styles.navLabel}>Logout</span>
        </button>
      </div>
    </aside>
  );
};

export default Sidebar;
