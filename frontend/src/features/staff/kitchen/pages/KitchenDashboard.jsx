import React, { useEffect, useState, useMemo, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import Sidebar from "./Sidebar";
import KitchenMobileHeader from "./KitchenMobileHeader";
import KitchenMobileNav from "./KitchenMobileNav";
import DashboardContent from "./DashboardContent";
import NotificationPanel from "../../waiter/pages/NotificationPanel";
import StaffSettings from "../../../../shared/components/StaffSettings";
import { useOrderContext } from "../../../../core/context/useOrderContext";
import { useSocket } from "../../../../core/context/SocketContext";
import { useNotifications } from "../../../../core/context/useNotifications";
import { useTheme } from "../../../../core/hooks/useTheme";
import { useStaffAuth } from "../../../../core/context/StaffAuthContext";
import { DASHBOARD_ROLES, staffHomeRoute } from "../../../../core/routes/staffRoleRoutes";
import MessagingPanel from "../../../../shared/components/MessagingPanel";
import { isMessageNotification, resolveMessageChatTarget } from "../../../../shared/utils/notificationChatTarget";
import useNotificationSound from "../../../../core/hooks/useNotificationSound";
import useSettingsAutoRefresh from "../../../../core/hooks/useSettingsAutoRefresh";

import { roleOfUser } from "../../../../core/utils/roles";

const KITCHEN_VIEWS = ["dashboard", "notifications", "settings"];

const KitchenDashboard = () => {
  const navigate = useNavigate();
  const { staffUser } = useStaffAuth();
  const [activeFilter, setActiveFilter] = useState("all");
  // Sections have their own address (#notifications, #settings) so refresh
  // and Back keep the cook where they were.
  const location = useLocation();
  const activeView = KITCHEN_VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "dashboard";
  const setActiveView = useCallback((view) => {
    const next = KITCHEN_VIEWS.includes(view) ? view : "dashboard";
    if (next === (KITCHEN_VIEWS.includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : "dashboard")) return;
    navigate({ hash: next === "dashboard" ? "" : next });
  }, [navigate]);
  const [isMessagingOpen, setIsMessagingOpen] = useState(false);
  const [messagingTarget, setMessagingTarget] = useState(null);

  // Use centralized theme context
  const { isDark: isDarkMode, toggleTheme: toggleDarkMode } = useTheme();

  // Additional security check - only kitchen-authorized roles can access Kitchen Dashboard
  useEffect(() => {
    if (!staffUser) return;
    const roleName = String(
      roleOfUser(staffUser)
    ).toLowerCase();
    if (!DASHBOARD_ROLES.kitchen.includes(roleName)) {
      navigate(staffHomeRoute(roleName) || '/staff/login', { replace: true });
    }
  }, [staffUser, navigate]);

  const { orders, updateOrderStatus, fetchOrders, loading } = useOrderContext();

  // Settings > Display > Auto-refresh: periodic reconciliation fetch on top
  // of the primary socket-driven updates (in case an event is missed).
  useSettingsAutoRefresh("kitchenSettings", fetchOrders);

  // Calculate active order count for header (exclude delivered and cancelled)
  const activeOrderCount = useMemo(() => {
    return orders.filter((o) => o.status !== "delivered" && o.status !== "cancelled").length;
  }, [orders]);

  // Use centralized notification context (Socket + Context API)
  const {
    notifications,
    unreadCount,
    markRead,
    markAllRead
  } = useNotifications();

  // Debug removed (was logging guest names)
  // Socket.io for order refresh (notifications handled by context)
  const { subscribe } = useSocket();
  const { playWithVibration } = useNotificationSound();

  // Request browser notification permission once so we can alert kitchen
  // staff of new orders even when this tab isn't focused.
  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  // Apply kitchen-dark class for legacy CSS support (in addition to dark-theme from ThemeContext)
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add("kitchen-dark");
    } else {
      document.documentElement.classList.remove("kitchen-dark");
    }

    return () => {
      document.documentElement.classList.remove("kitchen-dark");
    };
  }, [isDarkMode]);

  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, []);

  // Subscribe to socket events for order data refresh (coalesced; resync on reconnect/online)
  useEffect(() => {
    if (!subscribe) return;
    let timer = null;
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; fetchOrders({ silent: true }); }, 250);
    };
    const offA = subscribe('order-status-updated', schedule);
    const offB = subscribe('new-order', (data) => {
      schedule();
      playWithVibration('newOrder');
      if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
        const orderNumber = data?.order?.orderNumber;
        new Notification("New order received", {
          body: orderNumber ? `Order #${orderNumber} just came in` : "A new order just came in",
          icon: "/favicon.ico",
          tag: "kitchen-new-order",
        });
      }
    });
    const offC = subscribe('order-updated', schedule);
    const offD = subscribe('order-cancelled', schedule);
    const onOnline = () => schedule();
    window.addEventListener('online', onOnline);
    const onVis = () => { if (document.visibilityState === 'visible') schedule(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { offA(); offB(); offC(); offD(); window.removeEventListener('online', onOnline); document.removeEventListener('visibilitychange', onVis); if (timer) clearTimeout(timer); };
  }, [subscribe, fetchOrders, playWithVibration]);

  const handleViewChange = (view) => {
    setActiveView(view);
  };

  // Handle notification click - navigate to respective chatbox or order card
  const handleNotificationClick = (notification) => {
    if (isMessageNotification(notification)) {
      setMessagingTarget({ ...resolveMessageChatTarget(notification), _reqId: Date.now() });
      setIsMessagingOpen(true);
      return;
    }

    if (notification.orderId) {
      setActiveFilter("all");
      setActiveView("dashboard");

      setTimeout(() => {
        const orderElement = document.querySelector(`[data-order-id="${notification.orderId}"]`);
        if (orderElement) {
          orderElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
          orderElement.style.boxShadow = '0 0 0 3px #3B82F6';
          setTimeout(() => {
            orderElement.style.boxShadow = '';
          }, 2000);
        }
      }, 100);
    }
  };

  // Render main content based on active view
  const renderMainContent = () => {
    switch (activeView) {
      case "notifications":
        return (
          <NotificationPanel
            notifications={notifications}
            onMarkRead={markRead}
            onMarkAllRead={markAllRead}
            onClose={() => setActiveView("dashboard")}
            onNotificationClick={handleNotificationClick}
            isDarkMode={isDarkMode}
            variant="kitchen"
          />
        );
      case "settings":
        return (
          <div style={{
            display: "flex",
            justifyContent: "center",
            alignItems: "flex-start",
            padding: "16px",
            minHeight: "100%",
          }}>
            <StaffSettings
              onClose={() => setActiveView("dashboard")}
              variant="kitchen"
            />
          </div>
        );
      default:
        return (
          <DashboardContent
            orders={orders}
            activeFilter={activeFilter}
            setActiveFilter={setActiveFilter}
            onUpdateOrderStatus={updateOrderStatus}
            onRefresh={fetchOrders}
            isRefreshing={loading}
            isDarkMode={isDarkMode}
          />
        );
    }
  };

  // Dynamic styles based on dark mode
  const containerStyle = {
    height: "100vh",
    backgroundColor: isDarkMode ? "#0F172A" : "#F8F9FB",
    display: "flex",
    overflow: "hidden",
    transition: "background-color 0.3s ease",
  };

  const sidebarStyle = {
    width: "280px",
    backgroundColor: isDarkMode ? "#1E293B" : "var(--bg-primary, white)",
    borderRight: `1px solid ${isDarkMode ? "#334155" : "var(--border-color, #E5E7EB)"}`,
    flexShrink: 0,
    height: "100%",
    overflowY: "auto",
  };

  const mainContentStyle = {
    flex: 1,
    overflowY: "auto",
    minHeight: 0,
    backgroundColor: isDarkMode ? "#0F172A" : "transparent",
  };

  return (
    <div
      style={containerStyle}
      className={`kitchen-dashboard ${isDarkMode ? 'dark' : ''}`}
    >
      {/* Sidebar - Hidden on mobile */}
      <aside
        style={sidebarStyle}
        className="hidden lg:block"
      >
        <Sidebar
          activeView={activeView}
          onViewChange={handleViewChange}
          notificationCount={unreadCount}
          isDarkMode={isDarkMode}
          onMessagingToggle={() => setIsMessagingOpen(prev => !prev)}
          unreadMessageCount={0}
        />
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {/* Mobile Header */}
        <header className="lg:hidden">
          <KitchenMobileHeader
            isDarkMode={isDarkMode}
            onToggleDarkMode={toggleDarkMode}
            activeOrderCount={activeOrderCount}
            onRefresh={fetchOrders}
            isRefreshing={loading}
            activeView={activeView}
            onViewChange={handleViewChange}
            notificationCount={unreadCount}
            onMessagingToggle={() => setIsMessagingOpen(prev => !prev)}
          />
        </header>

        {/* Main Content */}
        <div
          style={mainContentStyle}
          className="flex-1 overflow-y-auto px-2.5 py-3 pb-24 sm:p-4 sm:pb-24 lg:p-8 lg:pb-8"
        >
          {renderMainContent()}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="lg:hidden">
        <KitchenMobileNav
          activeView={activeView}
          onViewChange={handleViewChange}
          notificationCount={unreadCount}
          isDarkMode={isDarkMode}
          onMessagingToggle={() => setIsMessagingOpen(prev => !prev)}
          unreadMessageCount={0}
        />
      </nav>

      {/* Floating Messenger Panel */}
      <MessagingPanel
        isOpen={isMessagingOpen}
        onToggle={() => setIsMessagingOpen(prev => !prev)}
        initialChat={messagingTarget}
        showFab={true}
      />
    </div>
  );
};

export default KitchenDashboard;
