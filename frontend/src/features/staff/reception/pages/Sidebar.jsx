import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import {
  LayoutDashboard, CalendarRange, LogIn, DoorOpen, Sparkles,
  Users, ClipboardList, Receipt, BarChart3, UserCog, Settings, UtensilsCrossed,
  LogOut, PanelLeftClose, PanelLeft, MessageCircle, Wallet, MailCheck } from 'lucide-react';
import { FIELD_STAFF_ENABLED } from '../../../../core/config/features';
import { useHotelBrand } from '../../../../shared/hooks/useHotelBrand';

const Sidebar = ({ activeView, onViewChange, collapsed, onToggleCollapse }) => {
  const navigate = useNavigate();
  let staffUser = null;
  let logout = async () => { };
  try {
    const auth = useStaffAuth();
    staffUser = auth?.staffUser;
    logout = auth?.logout || logout;
  } catch { /* dev mode */ }

  const signedInHotel = staffUser?.activeProperty || staffUser?.assignedProperties?.[0] || null;
  // Name, city and the logo the hotel admin uploaded.
  const hotel = useHotelBrand(signedInHotel) || signedInHotel;
  const hotelName = hotel?.name || 'StayHaven';
  const hotelSub = hotel?.city ? `${hotel.city} · Front desk` : 'Front desk';
  const [logoFailed, setLogoFailed] = React.useState(false);
  React.useEffect(() => { setLogoFailed(false); }, [hotel?.logo]);
  const showLogo = Boolean(hotel?.logo) && !logoFailed;
  const profilePic = staffUser?.profilePicture || null;

  const sections = [
    {
      label: 'Main',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'bookings', label: 'Reservations', icon: CalendarRange },
        { id: 'checkinout', label: 'Check-In / Out', icon: LogIn },
        { id: 'rooms', label: 'Rooms', icon: DoorOpen },
      ]
    },
    {
      label: 'Operations',
      items: [
        ...(FIELD_STAFF_ENABLED ? [{ id: 'housekeeping', label: 'Housekeeping', icon: Sparkles }] : []),
        { id: 'guests', label: 'Guests', icon: Users },
        { id: 'register', label: 'Register', icon: ClipboardList },
        { id: 'orders', label: 'Orders', icon: UtensilsCrossed },
        { id: 'restaurantBills', label: 'Restaurant Bills', icon: Wallet },
        { id: 'billing', label: 'Billing', icon: Receipt },
        { id: 'guestEmails', label: 'Guest Emails', icon: MailCheck },
        { id: 'messages', label: 'Messages', icon: MessageCircle },
      ]
    },
    {
      label: 'Insights',
      items: [
        { id: 'reports', label: 'Reports', icon: BarChart3 },
        { id: 'staff', label: 'Staff', icon: UserCog },
        { id: 'settings', label: 'Settings', icon: Settings },
      ]
    }
  ];

  const handleLogout = async () => {
    try { await logout(); navigate('/staff/login'); } catch { /* silently ignore */ }
  };

  const userName = staffUser?.fullname || 'Sarah Jenkins';
  const userInitial = userName.charAt(0).toUpperCase();

  return (
    <aside className={`sh-sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sh-sidebar-header">
        {/* The hotel this receptionist works at, not the platform. */}
        <div className={`sh-logo-icon${showLogo ? ' has-logo' : ''}`} aria-hidden="true" title={collapsed ? hotelName : undefined}>
          {showLogo ? <img src={hotel.logo} alt="" onError={() => setLogoFailed(true)} /> : hotelName.charAt(0).toUpperCase()}
        </div>
        <div className="sh-hotel-info">
          <h2 title={hotelName}>{hotelName}</h2>
          <p title={hotelSub}>{hotelSub}</p>
        </div>
      </div>

      <nav className="sh-nav">
        {sections.map((section) => (
          <React.Fragment key={section.label}>
            <div className="sh-nav-section-label">{section.label}</div>
            {section.items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  className={`sh-nav-item ${activeView === item.id ? 'active' : ''}`}
                  onClick={() => onViewChange(item.id)}
                  title={collapsed ? item.label : ''}
                >
                  <Icon size={20} strokeWidth={1.8} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </React.Fragment>
        ))}
      </nav>

      <div className="sh-sidebar-footer">
        <button className="sh-collapse-btn" onClick={onToggleCollapse} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? <PanelLeft size={18} /> : <PanelLeftClose size={18} />}
        </button>
        <div className="sh-user-section">
          <div
            className="sh-user-avatar"
            onClick={() => onViewChange('settings')}
            style={{ cursor: 'pointer' }}
            title="Go to Settings"
          >
            {profilePic ? (
              <img src={profilePic} alt={userName} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
            ) : (
              userInitial
            )}
          </div>
          <div className="sh-user-details">
            <h4>{userName}</h4>
            <p>{staffUser?.role ? staffUser.role.charAt(0).toUpperCase() + staffUser.role.slice(1) : 'Receptionist'}</p>
          </div>
          <button className="sh-user-logout" onClick={handleLogout} title="Logout">
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
};

export default Sidebar;
