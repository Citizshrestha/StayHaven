import React, { useState, useMemo } from "react";
import { Plus, Bell, ArrowRight } from "lucide-react";
import { useNotifications } from "../../../../core/context/useNotifications";
import { useTheme } from "../../../../core/hooks/useTheme";
import OrderFormModal from "./OrderFormModal";
import { formatNotificationContent } from "./notificationFormat";
import { isMessageNotification, isWaiterCallNotification } from "../../../../shared/utils/notificationChatTarget";
import "./RightPanel.css";

const RightPanel = ({ orders = [], onFilterByArea, onViewAllNotifications, onNotificationClick }) => {
  const { isDark } = useTheme();
  const { notifications: contextNotifications, markRead } = useNotifications();
  const [showOrderModal, setShowOrderModal] = useState(false);

  const handleRecentClick = (notification) => {
    if (!notification.isRead) markRead?.(notification.id);
    const isActionable =
      Boolean(notification.orderId) ||
      isMessageNotification(notification) ||
      isWaiterCallNotification(notification);
    if (isActionable && onNotificationClick) {
      onNotificationClick(notification);
      return;
    }
    onViewAllNotifications?.();
  };

  // Calculate assigned areas dynamically from orders - sorted by latest order
  const assignedAreas = useMemo(() => {
    const areaMap = new Map();

    orders.forEach((order) => {
      const areaName = order.table || "Unknown";
      if (!areaMap.has(areaName)) {
        areaMap.set(areaName, { id: areaName, name: areaName, orderCount: 0, latestOrderTime: null });
      }
      const area = areaMap.get(areaName);
      if (order.status !== "delivered" && order.status !== "cancelled") {
        area.orderCount++;
      }
      const orderTime = new Date(order.placedAt);
      if (!area.latestOrderTime || orderTime > area.latestOrderTime) {
        area.latestOrderTime = orderTime;
      }
    });

    return Array.from(areaMap.values())
      .filter((area) => area.orderCount > 0)
      .sort((a, b) => new Date(b.latestOrderTime) - new Date(a.latestOrderTime))
      .slice(0, 5);
  }, [orders]);

  const getTimeAgo = (date) => {
    if (!date) return "Just now";
    const now = new Date();
    const notifDate = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(notifDate.getTime())) return "Just now";
    const diffMs = now - notifDate;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays}d ago`;
    const sameYear = notifDate.getFullYear() === now.getFullYear();
    return notifDate.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      ...(sameYear ? {} : { year: "numeric" }),
    });
  };

  // Top 3 latest notifications with unified green theme and contextual messages
  const notifications = useMemo(() => {
    return [...contextNotifications]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 3)
      .map((notification) => {
        const content = formatNotificationContent(notification);
        return {
          ...notification,
          IconComponent: content.Icon,
          title: content.title,
          description: content.description,
          time: getTimeAgo(notification.createdAt),
        };
      });
  }, [contextNotifications]);

  return (
    <div className={`rp-container ${isDark ? "dark" : ""}`}>
      {/* New Order Button */}
      <button onClick={() => setShowOrderModal(true)} className="rp-new-order-btn">
        <Plus size={18} />
        <span>New Order</span>
      </button>

      {/* Tables, rooms and takeaway areas with orders still open */}
      <div className="rp-section">
        <h2 className="rp-section-title">Active areas</h2>
        <div className="rp-card">
          {assignedAreas.length === 0 ? (
            <p
              className={`text-xs text-center py-3 m-0 ${
                isDark ? "text-slate-400" : "text-slate-500"
              }`}
            >
              No open orders right now
            </p>
          ) : (
            <div className="rp-assigned-list">
              {assignedAreas.map((area) => (
                <div
                  key={area.id}
                  className="rp-assigned-item"
                  onClick={() => onFilterByArea?.(area.name)}
                  role={onFilterByArea ? "button" : undefined}
                  tabIndex={onFilterByArea ? 0 : undefined}
                  onKeyDown={(e) => {
                    if (onFilterByArea && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      onFilterByArea(area.name);
                    }
                  }}
                  style={onFilterByArea ? { cursor: "pointer" } : undefined}
                >
                  <span className="rp-assigned-name">{area.name}</span>
                  <span className="rp-assigned-count">
                    {area.orderCount} open {area.orderCount === 1 ? "order" : "orders"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Notifications Section - Mini Feed (Last 3 Only) */}
      <div className="rp-section">
        <div className="flex items-center justify-between">
          <h2 className="rp-section-title">Recent Notifications</h2>
          <span
            className={`text-xs font-medium ${
              isDark ? "text-slate-400" : "text-slate-500"
            }`}
          >
            Latest 3
          </span>
        </div>

        <div
          className={`rounded-xl p-3.5 border ${
            isDark
              ? "bg-[#151F32] border-slate-700/50 shadow-[0_2px_10px_rgba(0,0,0,0.22)]"
              : "bg-white border-slate-200/90"
          }`}
        >
          {notifications.length === 0 ? (
            <div
              className={`flex flex-col items-center justify-center py-6 px-4 text-center ${
                isDark ? "text-slate-400" : "text-slate-500"
              }`}
            >
              <Bell size={24} className="mb-2 text-[#10B981] opacity-75" />
              <p className="m-0 text-xs font-medium">No notifications yet</p>
            </div>
          ) : (
            <>
              <div
                className={`divide-y ${
                  isDark ? "divide-slate-700/50" : "divide-slate-100"
                }`}
              >
                {notifications.map((notification) => {
                  const IconComponent = notification.IconComponent;
                  const unread = !notification.isRead;
                  return (
                    <div
                      key={notification.id}
                      onClick={() => handleRecentClick(notification)}
                      role={onNotificationClick || onViewAllNotifications ? "button" : undefined}
                      tabIndex={onNotificationClick || onViewAllNotifications ? 0 : undefined}
                      onKeyDown={(e) => {
                        if ((onNotificationClick || onViewAllNotifications) && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          handleRecentClick(notification);
                        }
                      }}
                      className={`flex items-start gap-2.5 py-3 px-2 -mx-2 rounded-lg first:pt-2 last:pb-2 transition-colors ${
                        onNotificationClick || onViewAllNotifications
                          ? (isDark ? "cursor-pointer hover:bg-slate-800/70" : "cursor-pointer hover:bg-slate-50")
                          : ""
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 border ${
                          isDark
                            ? "bg-emerald-500/15 border-emerald-400/25 text-emerald-300"
                            : "bg-emerald-50 border-emerald-200/70 text-[#059669]"
                        }`}
                      >
                        <IconComponent size={15} strokeWidth={2} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <p
                            className={`m-0 text-xs leading-snug break-words ${
                              unread
                                ? isDark
                                  ? "font-bold text-slate-50"
                                  : "font-bold text-slate-900"
                                : isDark
                                  ? "font-semibold text-slate-200"
                                  : "font-semibold text-slate-800"
                            }`}
                          >
                            {notification.title}
                          </p>
                          {unread && (
                            <span className="w-1.5 h-1.5 rounded-full bg-[#34D399] shrink-0 mt-1.5" />
                          )}
                        </div>
                        {notification.description && (
                          <p
                            className={`m-0 mt-0.5 text-[11.5px] leading-relaxed line-clamp-2 break-words ${
                              isDark ? "text-slate-300/85" : "text-slate-600"
                            }`}
                          >
                            {notification.description}
                          </p>
                        )}
                        <p
                          className={`m-0 mt-1 text-[11px] font-medium ${
                            isDark ? "text-slate-400" : "text-slate-400"
                          }`}
                        >
                          {notification.time}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => onViewAllNotifications?.()}
                className={`mt-2.5 pt-2.5 w-full inline-flex items-center justify-center gap-1 text-xs font-semibold border-t transition-colors cursor-pointer ${
                  isDark
                    ? "border-slate-700/60 text-emerald-400 hover:text-emerald-300"
                    : "border-slate-100 text-[#059669] hover:text-[#047857]"
                }`}
              >
                <span>View all notifications</span>
                <ArrowRight size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Order Form Modal */}
      {showOrderModal && (
        <OrderFormModal onClose={() => setShowOrderModal(false)} />
      )}
    </div>
  );
};

export default RightPanel;
