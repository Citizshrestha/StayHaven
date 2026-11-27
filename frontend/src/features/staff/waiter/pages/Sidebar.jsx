import {
  LayoutDashboard,
  UtensilsCrossed,
  Bell,
  Settings,
  LogOut,
  Phone,
  MessageCircle,
  Receipt,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "react-toastify";
import { staffLogout } from "../../../../core/api/services/staffAccount.service";
import { useStaffAuth } from "../../../../core/context/StaffAuthContext";
import StaffSettings from "../../../../shared/components/StaffSettings";
import { useTheme } from "../../../../core/hooks/useTheme";
import HotelBrandMark from "../../../../shared/components/HotelBrandMark";
import { useHotelBrand } from "../../../../shared/hooks/useHotelBrand";

const Sidebar = ({ activeView = "dashboard", onViewChange, notificationCount = 0, waiterCallCount = 0, onMessagingToggle, unreadMessageCount = 0 }) => {
  const navigate = useNavigate();
  const { staffUser, activeProperty, logout, staffRole } = useStaffAuth();
  const [showSettings, setShowSettings] = useState(false);
  // Tracks whether the profile picture URL failed to load (e.g. an expired
  // Google-hosted photo URL, or the ui-avatars.com fallback being blocked)
  // so we can drop to a locally-rendered initials badge instead of leaving
  // a blank circle.
  const [avatarFailed, setAvatarFailed] = useState(false);
  const initials = (staffUser?.fullname || "Staff")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  const { isDark } = useTheme();
  // Name, city and the logo the hotel admin uploaded.
  const hotel = useHotelBrand(activeProperty) || activeProperty;

  // Determine if user is chief/kitchen staff (hide waiter-specific items)
  const isChief = staffRole === 'chief' || staffRole === 'kitchen';


  const handleMenuClick = (menu) => {
    if (onViewChange) {
      onViewChange(menu);
    }
  };

  const handleLogout = async () => {
    try {
      await staffLogout();
      // clear auth context/localStorage
      logout();
      navigate("/staff/login");
    } catch (err) {
      console.error("Logout Failed:", err);
      toast.error("Logout Failed! Please try again");
    }
  }

  const containerStyle = {
    height: "100%",
    backgroundColor: "var(--bg-primary)",
    display: "flex",
    flexDirection: "column",
    borderRight: "1px solid var(--border-color)",
    fontFamily: "'Nunito', sans-serif",
  };

  const profileSectionStyle = {
    padding: "22px 20px 20px 20px",
    marginBottom: "12px",
    borderBottom: "1px solid var(--border-color)",
    display: "flex",
    alignItems: "center",
    gap: "12px",
  };

  const profileImageStyle = {
    width: "44px",
    height: "44px",
    borderRadius: "50%",
    objectFit: "cover",
    flexShrink: 0,
  };

  const navSectionStyle = {
    flex: 1,
    padding: "4px 14px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  };

  const bottomSectionStyle = {
    padding: "16px 14px 20px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    borderTop: "1px solid var(--border-color)",
  };

  const getMenuItemStyle = (isActive) => ({
    width: "100%",
    padding: "11px 16px",
    borderRadius: "12px",
    display: "flex",
    alignItems: "center",
    gap: "14px",
    border: isActive
      ? (isDark ? "1px solid rgba(52, 211, 153, 0.28)" : "1px solid rgba(16, 185, 129, 0.22)")
      : "1px solid transparent",
    outline: "none",
    cursor: "pointer",
    backgroundColor: isActive ? "var(--color-accent-light)" : "transparent",
    color: isActive ? (isDark ? "#34D399" : "#047857") : (isDark ? "#CBD5E1" : "#374151"),
    fontWeight: isActive ? "700" : "500",
  });

  const badgeStyle = {
    marginLeft: "auto",
    minWidth: "22px",
    height: "22px",
    padding: "0 7px",
    backgroundColor: isDark ? "#059669" : "#10B981",
    color: "#FFFFFF",
    borderRadius: "9999px",
    fontSize: "11px",
    fontWeight: "700",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontVariantNumeric: "tabular-nums",
  };

  return (
    <div style={containerStyle}>
      {/* The hotel */}
      {hotel?.name && (
        <div style={{ padding: "18px 20px 14px 20px", display: "flex", alignItems: "center", gap: "12px" }}>
          <HotelBrandMark name={hotel.name} logo={hotel.logo} size={40} radius={10} fallbackBackground={isDark ? "#064E3B" : "#10B981"} />
          <div style={{ minWidth: 0 }}>
            <div title={hotel.name} style={{ fontSize: "16px", fontWeight: 800, color: isDark ? "#F8FAFC" : "#0F172A", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{hotel.name}</div>
            <div style={{ fontSize: "12px", color: isDark ? "#94A3B8" : "#475569" }}>{hotel.city ? `${hotel.city} · Restaurant` : "Restaurant"}</div>
          </div>
        </div>
      )}

      {/* User Profile */}
      <div style={{ ...profileSectionStyle, ...(hotel?.name ? { paddingTop: "8px" } : {}) }}>
        {staffUser?.profilePicture && !avatarFailed ? (
          <img
            src={staffUser.profilePicture}
            alt="User"
            style={profileImageStyle}
            onError={() => setAvatarFailed(true)}
          />
        ) : (
          <div
            style={{
              ...profileImageStyle,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "var(--color-accent-light)",
              border: isDark ? "1px solid rgba(52, 211, 153, 0.3)" : "1px solid rgba(16, 185, 129, 0.2)",
              color: isDark ? "#34D399" : "#047857",
              fontWeight: "700",
              fontSize: "16px",
            }}
            aria-label="User"
            role="img"
          >
            {initials || "S"}
          </div>
        )}
        <div style={{ minWidth: 0 }}>
          <h3 style={{ margin: 0, fontSize: "15px", fontWeight: "700", color: isDark ? "#F8FAFC" : "#0F172A", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {staffUser?.fullname ?? "Staff Member"}
          </h3>
          <p style={{ margin: "1px 0 0 0", fontSize: "13px", color: isDark ? "#94A3B8" : "#475569", textTransform: "capitalize" }}>{staffUser?.role ?? "Waiter"}</p>
        </div>
      </div>

      {/* Navigation Items */}
      <nav style={navSectionStyle}>
        {/* Dashboard Button */}
        <button
          data-view="dashboard"
          className={`waiter-nav-btn${activeView === "dashboard" ? " is-active" : ""}`}
          style={getMenuItemStyle(activeView === "dashboard")}
          onClick={() => handleMenuClick("dashboard")}
        >
          <LayoutDashboard size={19} />
          <span style={{ fontSize: "14px" }}>Dashboard</span>
        </button>

        {/* Assigned Areas Button - Only for waiters, not chiefs */}
        {!isChief && (
          <button
            data-view="assignedTables"
            className={`waiter-nav-btn${activeView === "assignedTables" ? " is-active" : ""}`}
            style={getMenuItemStyle(activeView === "assignedTables")}
            onClick={() => handleMenuClick("assignedTables")}
          >
            <UtensilsCrossed size={19} />
            <span style={{ fontSize: "14px" }}>Assigned Areas</span>
          </button>
        )}

        {/* Table bills / payments - waiters only */}
        {!isChief && (
          <button
            data-view="bills"
            className={`waiter-nav-btn${activeView === "bills" ? " is-active" : ""}`}
            style={getMenuItemStyle(activeView === "bills")}
            onClick={() => handleMenuClick("bills")}
          >
            <Receipt size={19} />
            <span style={{ fontSize: "14px" }}>Bills</span>
          </button>
        )}

        {/* Notifications Button */}
        <button
          data-view="notifications"
          className={`waiter-nav-btn${activeView === "notifications" ? " is-active" : ""}`}
          style={getMenuItemStyle(activeView === "notifications")}
          onClick={() => handleMenuClick("notifications")}
        >
          <Bell size={19} />
          <span style={{ fontSize: "14px" }}>Notifications</span>
          {notificationCount > 0 && (
            <span style={badgeStyle}>{notificationCount > 99 ? '99+' : notificationCount}</span>
          )}
        </button>

        {/* Waiter Calls Button - Only for waiters, not chiefs */}
        {!isChief && (
          <button
            data-view="waiterCalls"
            className={`waiter-nav-btn${activeView === "waiterCalls" ? " is-active" : ""}`}
            style={getMenuItemStyle(activeView === "waiterCalls")}
            onClick={() => handleMenuClick("waiterCalls")}
          >
            <Phone size={19} />
            <span style={{ fontSize: "14px" }}>Guest Calls</span>
            {waiterCallCount > 0 && (
              <span style={badgeStyle}>{waiterCallCount > 99 ? '99+' : waiterCallCount}</span>
            )}
          </button>
        )}

        {/* Messages Button */}
        <button
          data-view="messages"
          className="waiter-nav-btn"
          style={getMenuItemStyle(false)}
          onClick={() => onMessagingToggle && onMessagingToggle()}
        >
          <MessageCircle size={19} />
          <span style={{ fontSize: "14px" }}>Messages</span>
          {unreadMessageCount > 0 && (
            <span style={badgeStyle}>{unreadMessageCount > 99 ? '99+' : unreadMessageCount}</span>
          )}
        </button>

        {/* Order History removed */}
      </nav>

      {/* Bottom Actions */}
      <div style={bottomSectionStyle}>
        <button
          data-view="settings"
          className={`waiter-nav-btn${activeView === "settings" ? " is-active" : ""}`}
          style={getMenuItemStyle(activeView === "settings")}
          onClick={() => setShowSettings(true)}
        >
          <Settings size={19} />
          <span style={{ fontSize: "14px" }}>Settings</span>
        </button>

        <button
          data-view="logout"
          className={`waiter-nav-btn${activeView === "logout" ? " is-active" : ""}`}
          style={getMenuItemStyle(activeView === "logout")}
          onClick={handleLogout}
        >
          <LogOut size={19} />
          <span style={{ fontSize: "14px" }}>Log Out</span>
        </button>
        {/* Settings Modal */}
        {showSettings && (
          <div
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: "rgba(0, 0, 0, 0.5)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 1000,
              padding: "20px",
            }}
            onClick={() => setShowSettings(false)}
          >
            <div onClick={(e) => e.stopPropagation()}>
              <StaffSettings onClose={() => setShowSettings(false)} variant="waiter" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Sidebar;
;
