import { useState, useEffect, useRef } from "react";
import {
  RefreshCw,
  List,
  Bell as BellIcon,
  ChefHat,
  CheckCircle,
  Menu,
} from "lucide-react";
import OrderCard from "./order/OrderCard";
import TakeawayRequestsPanel from "../../../../shared/components/dining/TakeawayRequestsPanel";
import { useTheme } from "../../../../core/hooks/useTheme";
import { scrollTabIntoCenter } from "../../../../shared/utils/scrollTabIntoCenter";

const DashboardContent = ({ orders, error, activeFilter, setActiveFilter, onMarkServed, onDeleteOrder, onRefresh, isRefreshing, onUpdateOrder, onMenuToggle, onOpenBill }) => {
  const { isDark } = useTheme();
  const [isMobile, setIsMobile] = useState(false);
  const [isTablet, setIsTablet] = useState(false);
  const filterListRef = useRef(null);

  useEffect(() => {
    const container = filterListRef.current;
    if (!container) return;
    const activeEl = container.querySelector('[aria-pressed="true"]');
    scrollTabIntoCenter(container, activeEl);
  }, [activeFilter]);

  // Handle responsive breakpoints
  useEffect(() => {
    const checkScreenSize = () => {
      setIsMobile(window.innerWidth < 640);
      setIsTablet(window.innerWidth >= 640 && window.innerWidth < 1024);
    };

    checkScreenSize();
    window.addEventListener('resize', checkScreenSize);
    return () => window.removeEventListener('resize', checkScreenSize);
  }, []);

  // Where an order is, as shown on its card ("Table 1", "Room 104", "Takeaway").
  const locationOf = (order) => order.table || (order.orderType === "takeaway"
    ? "Takeaway"
    : order.orderType === "roomService" ? `Room ${order.roomNumber}` : `Table ${order.tableNumber}`);
  const areaFilter = activeFilter.startsWith("area:") ? activeFilter.slice(5) : null;
  const matchesFilter = (order, filter) => {
    if (filter === "all") return true;
    if (filter === "preparing") return order.status === "confirmed" || order.status === "preparing";
    return order.status === filter;
  };
  // What the waiter has to act on comes first: ready to carry out, then new,
  // then cooking; finished and cancelled orders last. Newest first within each.
  const STATUS_ORDER = { ready: 0, new: 1, confirmed: 2, preparing: 2, delivered: 3, cancelled: 4 };
  const filteredOrders = orders
    .filter((order) => (areaFilter ? locationOf(order) === areaFilter : matchesFilter(order, activeFilter)))
    .sort((a, b) => (STATUS_ORDER[a.status] ?? 5) - (STATUS_ORDER[b.status] ?? 5) || new Date(b.placedAt) - new Date(a.placedAt));
  const countFor = (filter) => orders.filter((order) => matchesFilter(order, filter)).length;

  const handleRefresh = () => {
    if (onRefresh) {
      onRefresh();
    }
  };

  const filters = [
    { id: "all", label: "All", icon: List },
    { id: "new", label: "New", icon: BellIcon },
    { id: "preparing", label: "Preparing", icon: ChefHat },
    { id: "ready", label: "Ready for Pickup", icon: CheckCircle },
    { id: "delivered", label: "Completed", icon: CheckCircle },
  ];

  // Responsive Inline Styles
  const containerStyle = {
    paddingBottom: isMobile ? "1rem" : "0",
    backgroundColor: "var(--bg-secondary)",
    fontFamily: "'Nunito', sans-serif",
  };

  const headerContainerStyle = {
    position: "sticky",
    top: 0,
    zIndex: 20,
    backgroundColor: "var(--bg-secondary)",
    padding: isMobile ? "12px 16px 4px" : isTablet ? "24px 32px 20px 32px" : "32px 48px 24px 48px",
  };

  const titleSectionStyle = {
    display: "flex",
    flexDirection: "row",
    alignItems: isMobile ? "center" : "flex-start",
    justifyContent: "space-between",
    gap: isMobile ? "12px" : "0",
    marginBottom: isMobile ? "8px" : "32px",
    flexWrap: isMobile ? "nowrap" : "wrap",
  };

  const titleRowStyle = {
    display: "flex",
    alignItems: "center",
    gap: isMobile ? "12px" : "0",
    marginBottom: isMobile ? "0" : "0",
  };

  const menuButtonStyle = {
    display: "none", // phones use the MobileHeader menu button
    alignItems: "center",
    justifyContent: "center",
    width: "40px",
    height: "40px",
    borderRadius: "12px",
    backgroundColor: "#111827",
    border: "1px solid rgba(255, 255, 255, 0.12)",
    cursor: "pointer",
    transition: "all 0.2s",
    flexShrink: 0,
    boxShadow: "0 8px 18px rgba(0, 0, 0, 0.18)",
  };

  const titleStyle = {
    fontSize: isMobile ? "22px" : isTablet ? "32px" : "38px",
    fontWeight: "800",
    color: isDark ? "#F8FAFC" : "#0F172A",
    marginBottom: isMobile ? "2px" : "6px",
    letterSpacing: "-0.025em",
    lineHeight: "1.1",
  };

  const subtitleStyle = {
    fontSize: isMobile ? "14px" : "16px",
    color: isDark ? "#94A3B8" : "#475569",
    fontWeight: "600",
  };

  const refreshButtonStyle = {
    padding: isMobile ? "10px 16px" : "12px 24px",
    minHeight: "44px",
    backgroundColor: "#059669",
    color: "white",
    borderRadius: "12px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    transition: "background-color 0.2s",
    border: "none",
    cursor: "pointer",
    fontWeight: "700",
    fontSize: "14px",
    boxShadow: "0 4px 6px -1px rgba(16, 185, 129, 0.1), 0 2px 4px -1px rgba(16, 185, 129, 0.06)",
    width: isMobile ? "44px" : "auto",
    flexShrink: 0,
  };

  const filterContainerStyle = {
    display: "flex",
    gap: isMobile ? "8px" : "12px",
    overflowX: "auto",
    paddingBottom: "8px",
    WebkitOverflowScrolling: "touch",
    scrollbarWidth: "none",
    msOverflowStyle: "none",
  };

  const getFilterButtonStyle = (isActive) => ({
    padding: isMobile ? "10px 14px" : "11px 22px",
    minHeight: "44px",
    borderRadius: "12px",
    fontWeight: "700",
    fontSize: "14px",
    display: "flex",
    alignItems: "center",
    gap: isMobile ? "4px" : "8px",
    whiteSpace: "nowrap",
    border: isActive
      ? (isDark ? "1px solid rgba(52, 211, 153, 0.35)" : "1px solid rgba(16, 185, 129, 0.25)")
      : (isDark ? "1px solid rgba(148, 163, 184, 0.16)" : "1px solid #E2E8F0"),
    cursor: "pointer",
    backgroundColor: isActive ? "var(--color-accent-light)" : "var(--card-bg)",
    color: isActive ? (isDark ? "#34D399" : "#047857") : (isDark ? "#CBD5E1" : "#374151"),
    boxShadow: isActive ? "none" : (isDark ? "0 2px 6px rgba(0, 0, 0, 0.22)" : "0 1px 2px rgba(0, 0, 0, 0.05)"),
    flexShrink: 0,
  });

  const ordersGridStyle = {
    padding: isMobile ? "0 16px 16px 16px" : isTablet ? "0 32px 32px 32px" : "0 48px 32px 48px",
  };

  const ordersListStyle = {
    display: "flex",
    flexDirection: "column",
    gap: isMobile ? "16px" : "24px",
  };

  return (
    <div style={containerStyle}>
      {/* Header Section - Sticky */}
      <div style={headerContainerStyle}>
        {/* Title + Refresh Button */}
        <div style={titleSectionStyle}>
          <div style={titleRowStyle}>
            {/* Mobile Menu Button */}
            <button
              type="button"
              aria-label="Open menu"
              onClick={onMenuToggle}
              style={menuButtonStyle}
              onMouseEnter={(e) => {
                if (isMobile) {
                  e.currentTarget.style.backgroundColor = "#000000";
                }
              }}
              onMouseLeave={(e) => {
                if (isMobile) {
                  e.currentTarget.style.backgroundColor = "#111827";
                }
              }}
            >
              <Menu size={20} style={{ color: "#ffffff" }} />
            </button>

            {/* Title */}
            <div style={{ flex: 1 }}>
              <h1 style={titleStyle}>Waiter Dashboard</h1>
              {!isMobile && <p style={subtitleStyle}>Real-time view of orders and area statuses.</p>}
            </div>
          </div>

          {/* Refresh Button */}
          <button
            onClick={handleRefresh}
            style={{
              ...refreshButtonStyle,
              opacity: isRefreshing ? 0.7 : 1,
              cursor: isRefreshing ? 'not-allowed' : 'pointer'
            }}
            disabled={isRefreshing}
            type="button"
            aria-label={isRefreshing ? "Refreshing orders" : "Refresh orders"}
          >
            <RefreshCw size={20} className="waiter-spin" style={{ animation: isRefreshing ? 'spin 1s linear infinite' : 'none' }} />
            {!isMobile && <span>{isRefreshing ? 'Refreshing...' : 'Refresh Orders'}</span>}
          </button>
        </div>

        {/* Filter Tabs */}
        <div ref={filterListRef} style={filterContainerStyle} className="scrollbar-hide">
          {filters.map((filter) => {
            const Icon = filter.icon;
            const isActive = activeFilter === filter.id;

            return (
              <button
                key={filter.id}
                onClick={(e) => {
                  scrollTabIntoCenter(filterListRef.current, e.currentTarget);
                  setActiveFilter(filter.id);
                }}
                aria-pressed={isActive}
                className={`waiter-filter-btn${isActive ? " is-active" : ""}`}
                style={getFilterButtonStyle(isActive)}
              >
                <Icon size={16} />
                <span>{filter.label}</span>
                {filter.id !== "all" && countFor(filter.id) > 0 && (<span style={{ fontSize: 12, fontWeight: 700, opacity: 0.8 }}>{countFor(filter.id)}</span>)}
              </button>
            );
          })}
        </div>
        {areaFilter && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, fontSize: 14, fontWeight: 600, flexWrap: "wrap" }}>
            <span>Showing orders for {areaFilter}</span>
            <button type="button" onClick={() => setActiveFilter("all")} style={{ minHeight: 36, padding: "0 12px", borderRadius: 999, border: "1px solid var(--border-color)", background: "var(--bg-primary)", color: "var(--text-primary)", cursor: "pointer", fontWeight: 600 }}>Show all</button>
          </div>
        )}
      </div>

      {/* Orders Grid */}
      <div style={ordersGridStyle}>
        <TakeawayRequestsPanel onConfirmed={onRefresh} onTakePayment={onOpenBill} />
        <div style={ordersListStyle}>
          {filteredOrders.map((order) => {
            return <OrderCard key={order.id} order={order} onMarkServed={onMarkServed} onDelete={onDeleteOrder} onUpdate={onUpdateOrder} onOpenBill={onOpenBill} />;
          })}
        </div>

        {filteredOrders.length === 0 && error && (
          <div style={{ textAlign: "center", padding: "48px 0" }}>
            <p style={{ color: "#DC2626", fontSize: "18px", fontWeight: "600" }}>
              Couldn't load orders
            </p>
            <p style={{ color: isDark ? "#CBD5E1" : "#6B7280", fontSize: "14px", marginTop: "8px" }}>
              {error === "No active property found"
                ? "Your account isn't linked to a hotel yet. Try logging out and back in, or contact your manager."
                : error}
            </p>
          </div>
        )}

        {filteredOrders.length === 0 && !error && (
          <div style={{ textAlign: "center", padding: "48px 0" }}>
            <p style={{ color: isDark ? "#ffffff" : "#000000", fontSize: "18px", fontWeight: "600" }}>
              {activeFilter === "all" ? "No orders yet" : "No orders match this filter"}
            </p>
            <p style={{ color: isDark ? "#CBD5E1" : "#4B5563", fontSize: "14px", marginTop: "8px" }}>
              {activeFilter === "all" ? "New orders show up here as soon as they are placed. Tap + to take one." : "Try another tab to see the rest."}
            </p>
            {activeFilter !== "all" && (
              <button
                type="button"
                onClick={() => setActiveFilter("all")}
                style={{ marginTop: "16px", minHeight: "44px", padding: "10px 20px", borderRadius: "12px", border: "none", backgroundColor: "#059669", color: "#fff", fontWeight: 700, fontSize: "14px", cursor: "pointer" }}
              >
                Show all orders
              </button>
            )}
          </div>
        )}
      </div>

      {/* CSS Animations */}
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }

        @media (prefers-reduced-motion: reduce) {
          .waiter-spin { animation: none !important; }
        }

        .scrollbar-hide::-webkit-scrollbar {
          display: none;
        }

        .scrollbar-hide {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
      `}</style>
    </div>
  );
};

export default DashboardContent;
