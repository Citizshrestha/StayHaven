import { useState, useMemo } from "react";
import {
  Bell,
  CheckCircle,
  Package,
  ChefHat,
  Phone,
  MessageCircle,
  MapPin,
  CheckCheck,
  ArrowLeft,
  ArrowRight,
  XCircle,
} from "lucide-react";
import useRelativeTime from "../../../../core/hooks/useRelativeTime";

// Strip leading decorative status emojis from legacy/persisted notification strings
export const cleanNotificationText = (text = "") =>
  String(text)
    .replace(/^[\s❌✅🍳🎉👍⏳📝🔔📍💬📞]+/u, "")
    .trim();

export const extractNotificationLocation = (rawNotification = {}) => {
  const payload = rawNotification.payload || {};
  const tableNum =
    rawNotification.table_number ||
    rawNotification.tableNumber ||
    rawNotification.table ||
    payload.tableNumber ||
    payload.table_number;
  const roomNum =
    rawNotification.room_number ||
    rawNotification.roomNumber ||
    rawNotification.room ||
    payload.roomNumber ||
    payload.room_number;
  const orderType = rawNotification.orderType || payload.orderType || rawNotification.type;

  if (orderType === "takeaway") return "Takeaway";
  if (orderType === "roomService" || orderType === "room_service") {
    return roomNum ? `Room ${roomNum}` : "Room Service";
  }
  if (orderType === "dineIn" || orderType === "dine_in") {
    return tableNum ? `Table ${tableNum}` : "Dine-in";
  }
  if (tableNum) return `Table ${tableNum}`;
  if (roomNum) return `Room ${roomNum}`;

  const combinedText = `${rawNotification.title || ""} ${rawNotification.message || ""}`;
  const match = combinedText.match(/\((Room\s+[\w-]+|Table\s+[\w-]+|Takeaway|Room Service|Dine-in)\)/i);
  if (match?.[1]) return match[1];

  return null;
};

// Build appropriate, natural, medium-sized notification title & description based on notification type
export const formatNotificationContent = (notification = {}) => {
  const rawTitle = cleanNotificationText(notification.title || "");
  const rawMessage = cleanNotificationText(notification.message || "");
  const status = String(notification.status || notification.type || "").toLowerCase();
  const combinedLower = `${rawTitle} ${rawMessage}`.toLowerCase();
  const location = extractNotificationLocation(notification);

  // Extract order number from fields or text
  const orderNum =
    notification.orderNumber ||
    notification.payload?.orderNumber ||
    `${rawTitle} ${rawMessage}`.match(/Order\s*#(\w+)/i)?.[1] ||
    null;

  // 1. Chat / Channel / Guest Messages
  const isMessage =
    status === "message" ||
    (!notification.orderId &&
      !notification.status &&
      (rawTitle.includes(" in #") || rawTitle.includes("·") || !combinedLower.includes("order")));

  if (isMessage) {
    const title = rawTitle || "New Message";
    let description = rawMessage;

    if (rawTitle.includes(" in #")) {
      const [sender, channel] = rawTitle.split(" in #");
      description =
        rawMessage.length < 60
          ? `"${rawMessage}" — Message from ${sender.trim()} in the #${channel.trim()} channel. Open Messages to view the thread and reply.`
          : `"${rawMessage}" — Sent by ${sender.trim()} in #${channel.trim()}.`;
    } else if (rawTitle.includes("·")) {
      const [sender, area] = rawTitle.split("·").map((s) => s.trim());
      description =
        rawMessage.length < 60
          ? `"${rawMessage}" — Direct message from ${sender} regarding ${area}. Open Messages to respond to the guest.`
          : `"${rawMessage}" — Sent by ${sender} (${area}).`;
    } else if (rawMessage && rawMessage.length < 60) {
      description = `"${rawMessage}" — New message received. Open the Messages panel to view and respond.`;
    }

    return {
      Icon: MessageCircle,
      label: "Message",
      title,
      description,
      location,
    };
  }

  // 2. Cancelled Orders
  if (status === "cancelled" || combinedLower.includes("cancelled") || combinedLower.includes("canceled")) {
    return {
      Icon: XCircle,
      label: "Cancelled",
      title: orderNum ? `Order #${orderNum} was cancelled` : rawTitle || "Order cancelled",
      description: orderNum
        ? `Order #${orderNum}${location ? ` for ${location}` : ""} has been cancelled and removed from the active preparation queue.`
        : `This order${location ? ` for ${location}` : ""} was cancelled and no further preparation or service is required.`,
      location,
    };
  }

  // 3. Ready Orders
  if (status === "ready" || status === "order_ready" || combinedLower.includes("→ ready")) {
    return {
      Icon: CheckCircle,
      label: "Ready",
      title: orderNum ? `Order #${orderNum} is ready for pickup` : rawTitle || "Order ready for pickup",
      description: orderNum
        ? `The kitchen has finished preparing Order #${orderNum}${location ? ` for ${location}` : ""}. It is ready at the counter to be picked up and served.`
        : `The kitchen has completed this order${location ? ` for ${location}` : ""} and it is ready for pickup and guest delivery.`,
      location,
    };
  }

  // 4. Preparing / Cooking Orders
  if (status === "preparing" || status === "cooking" || combinedLower.includes("→ preparing")) {
    return {
      Icon: ChefHat,
      label: "Cooking",
      title: orderNum ? `Order #${orderNum} is being prepared` : rawTitle || "Order in preparation",
      description: orderNum
        ? `The kitchen has started preparing Order #${orderNum}${location ? ` for ${location}` : ""}. You will be notified as soon as it is ready for pickup.`
        : `The kitchen team is currently preparing this order${location ? ` for ${location}` : ""} and will alert you once it is ready.`,
      location,
    };
  }

  // 5. Delivered / Completed Orders
  if (
    status === "delivered" ||
    status === "completed" ||
    status === "order_delivered" ||
    combinedLower.includes("→ delivered")
  ) {
    return {
      Icon: Package,
      label: "Done",
      title: orderNum ? `Order #${orderNum} marked as delivered` : rawTitle || "Order completed",
      description: orderNum
        ? `Order #${orderNum}${location ? ` for ${location}` : ""} has been served to the guest and marked as completed.`
        : `This order${location ? ` for ${location}` : ""} has been successfully delivered to the guest.`,
      location,
    };
  }

  // 6. Waiter / Guest Calls
  if (status === "waiter_call" || status === "call" || combinedLower.includes("priority request")) {
    return {
      Icon: Phone,
      label: "Guest Call",
      title: location ? `Guest assistance requested • ${location}` : rawTitle || "Guest assistance requested",
      description:
        rawMessage && !rawMessage.toLowerCase().includes("→")
          ? `${rawMessage.charAt(0).toUpperCase() + rawMessage.slice(1)}. Please attend to the guest's table or room when available.`
          : `A guest${location ? ` at ${location}` : ""} has requested waiter assistance. Please check on them shortly.`,
      location,
    };
  }

  // 7. New / Confirmed / Pending / General Order Updates
  const isNewOrder = status === "new" || status === "new_order" || status === "pending" || status === "confirmed";
  return {
    Icon: Bell,
    label: isNewOrder ? "New Order" : "Order Update",
    title:
      rawTitle ||
      (orderNum
        ? isNewOrder
          ? `New Order #${orderNum} received`
          : `Order #${orderNum} updated`
        : "Order notification"),
    description:
      rawMessage && !rawMessage.includes("→") && rawMessage !== rawTitle && rawMessage.length >= 25
        ? rawMessage
        : orderNum
          ? `Order #${orderNum}${location ? ` for ${location}` : ""} has been placed and sent to the kitchen queue for preparation.`
          : `Order details${location ? ` for ${location}` : ""} have been updated. Click View Order to check the latest items and status.`,
    location,
  };
};

const NotificationTime = ({ date, isDarkMode }) => {
  const relativeTime = useRelativeTime(date, true);
  return (
    <span
      className={`text-xs font-medium whitespace-nowrap tabular-nums ${
        isDarkMode ? "text-slate-400" : "text-slate-500"
      }`}
    >
      {relativeTime || "Just now"}
    </span>
  );
};

const NotificationPanel = ({
  notifications = [],
  onMarkRead,
  onMarkAllRead,
  onClose,
  onNotificationClick,
  isDarkMode = false,
  variant = "waiter",
}) => {
  const [activeTab, setActiveTab] = useState("all");
  const isKitchen = variant === "kitchen";

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const filteredNotifications = useMemo(() => {
    if (activeTab === "unread") return notifications.filter((n) => !n.isRead);
    if (activeTab === "all") return notifications;
    return notifications.filter((n) => n.status === activeTab);
  }, [activeTab, notifications]);

  const filteredGrouped = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    const groups = { today: [], yesterday: [], older: [] };

    filteredNotifications.forEach((notif) => {
      const notifDate = new Date(notif.createdAt || notif.time);
      const notifDay = new Date(
        notifDate.getFullYear(),
        notifDate.getMonth(),
        notifDate.getDate()
      );

      if (notifDay.getTime() === today.getTime()) groups.today.push(notif);
      else if (notifDay.getTime() === yesterday.getTime()) groups.yesterday.push(notif);
      else groups.older.push(notif);
    });

    return groups;
  }, [filteredNotifications]);

  const tabCounts = useMemo(
    () => ({
      all: notifications.length,
      unread: unreadCount,
      ready: notifications.filter((n) => n.status === "ready").length,
      preparing: notifications.filter((n) => n.status === "preparing").length,
      delivered: notifications.filter((n) => n.status === "delivered").length,
    }),
    [notifications, unreadCount]
  );

  const tabs = [
    { key: "all", label: "All", badge: tabCounts.all },
    { key: "unread", label: "Unread", badge: tabCounts.unread },
    { key: "ready", label: "Ready", badge: tabCounts.ready },
    { key: "preparing", label: "Cooking", badge: tabCounts.preparing },
    { key: "delivered", label: "Done", badge: tabCounts.delivered },
  ];

  const handleNotificationClick = (notification) => {
    if (onMarkRead && !notification.isRead) onMarkRead(notification.id);
    if (onNotificationClick && notification.orderId) {
      onNotificationClick(notification);
    }
  };

  const handleMarkAsRead = (e, notificationId) => {
    e.stopPropagation();
    if (onMarkRead) onMarkRead(notificationId);
  };

  return (
    <div
      className={`w-full min-h-0 font-sans ${
        isKitchen ? "p-0" : "p-4 sm:p-6 xl:px-10 xl:py-8"
      }`}
    >
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <div
          className={`pb-4 mb-5 border-b ${
            isDarkMode ? "border-slate-800" : "border-slate-200"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Back to dashboard"
                  className={`lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border transition-colors shrink-0 ${
                    isDarkMode
                      ? "border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-800"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <ArrowLeft size={18} />
                </button>
              )}
              <div className="min-w-0">
                <h1
                  className={`text-lg sm:text-xl md:text-2xl font-bold tracking-tight truncate ${
                    isDarkMode ? "text-slate-100" : "text-slate-900"
                  }`}
                >
                  Notifications
                </h1>
                <p
                  className={`text-xs sm:text-sm mt-0.5 ${
                    isDarkMode ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  {notifications.length} total • {unreadCount} unread
                </p>
              </div>
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-lg text-xs sm:text-sm font-semibold border transition-colors shrink-0 cursor-pointer ${
                  isDarkMode
                    ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-400 hover:bg-emerald-600 hover:text-white hover:border-emerald-600"
                    : "border-emerald-500/40 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-500 hover:text-white hover:border-emerald-500"
                }`}
              >
                <CheckCheck size={15} className="shrink-0" />
                <span>Mark all read</span>
              </button>
            )}
          </div>

          {/* Filter Tabs — Green theme aligned with Waiter Dashboard */}
          <div
            role="tablist"
            aria-label="Filter notifications"
            className="flex items-center gap-2 mt-4 overflow-x-auto pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:flex-wrap no-scrollbar"
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.key)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 min-h-[38px] rounded-lg text-xs sm:text-sm font-semibold transition-all shrink-0 cursor-pointer border ${
                    isActive
                      ? "bg-[#10B981] hover:bg-[#059669] text-white border-[#10B981] shadow-xs"
                      : isDarkMode
                        ? "bg-slate-900/90 text-slate-300 border-slate-800 hover:border-emerald-500/50 hover:text-emerald-400"
                        : "bg-white text-slate-600 border-slate-200 hover:border-emerald-500/50 hover:text-emerald-700"
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.badge > 0 && (
                    <span
                      className={`px-1.5 py-0.5 text-[11px] font-bold leading-none rounded-md tabular-nums ${
                        isActive
                          ? "bg-white/25 text-white"
                          : isDarkMode
                            ? "bg-emerald-950/70 text-emerald-400"
                            : "bg-emerald-50 text-emerald-700"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Notification List */}
        {filteredNotifications.length === 0 ? (
          <div
            className={`flex flex-col items-center justify-center py-16 sm:py-24 px-4 text-center rounded-2xl border ${
              isDarkMode
                ? "bg-slate-900/40 border-slate-800/80"
                : "bg-white border-slate-200/80"
            }`}
          >
            <div
              className={`w-12 h-12 rounded-xl flex items-center justify-center mb-3 ${
                isDarkMode
                  ? "bg-emerald-950/60 text-emerald-400"
                  : "bg-emerald-50 text-emerald-600"
              }`}
            >
              <Bell size={22} />
            </div>
            <h3
              className={`text-base sm:text-lg font-semibold ${
                isDarkMode ? "text-slate-100" : "text-slate-900"
              }`}
            >
              You&apos;re all caught up
            </h3>
            <p
              className={`text-xs sm:text-sm mt-1 max-w-xs ${
                isDarkMode ? "text-slate-400" : "text-slate-500"
              }`}
            >
              No notifications in this view right now.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {filteredGrouped.today.length > 0 && (
              <Section title="Today" isDarkMode={isDarkMode}>
                <div className="flex flex-col gap-3">
                  {filteredGrouped.today.map((notification) => (
                    <NotificationCard
                      key={notification.id}
                      notification={notification}
                      content={formatNotificationContent(notification)}
                      isDarkMode={isDarkMode}
                      onClick={() => handleNotificationClick(notification)}
                      onMarkRead={(e) => handleMarkAsRead(e, notification.id)}
                    />
                  ))}
                </div>
              </Section>
            )}

            {filteredGrouped.yesterday.length > 0 && (
              <Section title="Yesterday" isDarkMode={isDarkMode}>
                <div className="flex flex-col gap-3">
                  {filteredGrouped.yesterday.map((notification) => (
                    <NotificationCard
                      key={notification.id}
                      notification={notification}
                      content={formatNotificationContent(notification)}
                      isDarkMode={isDarkMode}
                      onClick={() => handleNotificationClick(notification)}
                      onMarkRead={(e) => handleMarkAsRead(e, notification.id)}
                    />
                  ))}
                </div>
              </Section>
            )}

            {filteredGrouped.older.length > 0 && (
              <Section title="Earlier" isDarkMode={isDarkMode}>
                <div className="flex flex-col gap-3">
                  {filteredGrouped.older.map((notification) => (
                    <NotificationCard
                      key={notification.id}
                      notification={notification}
                      content={formatNotificationContent(notification)}
                      isDarkMode={isDarkMode}
                      onClick={() => handleNotificationClick(notification)}
                      onMarkRead={(e) => handleMarkAsRead(e, notification.id)}
                    />
                  ))}
                </div>
              </Section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const Section = ({ title, isDarkMode, children }) => (
  <div>
    <div className="flex items-center gap-3 mb-2.5">
      <span
        className={`text-[11px] font-bold uppercase tracking-wider ${
          isDarkMode ? "text-slate-400" : "text-slate-500"
        }`}
      >
        {title}
      </span>
      <div
        className={`flex-1 h-px ${
          isDarkMode ? "bg-slate-800" : "bg-slate-200"
        }`}
      />
    </div>
    {children}
  </div>
);

const NotificationCard = ({
  notification,
  content,
  isDarkMode = false,
  onClick,
  onMarkRead,
}) => {
  const IconComponent = content.Icon;
  const hasOrder = !!notification.orderId;
  const unread = !notification.isRead;

  return (
    <div
      onClick={hasOrder ? onClick : undefined}
      role={hasOrder ? "button" : undefined}
      tabIndex={hasOrder ? 0 : undefined}
      onKeyDown={(e) => {
        if (hasOrder && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick();
        }
      }}
      className={`group relative rounded-xl p-4 sm:p-4.5 border transition-all ${
        hasOrder ? "cursor-pointer" : "cursor-default"
      } ${
        isDarkMode
          ? unread
            ? "bg-slate-900 border-emerald-500/40 hover:border-emerald-500/70"
            : "bg-slate-900/60 border-slate-800/90 hover:border-slate-700"
          : unread
            ? "bg-emerald-50/25 border-emerald-500/35 shadow-2xs hover:border-emerald-500/60"
            : "bg-white border-slate-200/90 hover:border-emerald-500/40"
      }`}
    >
      <div className="flex items-start gap-3.5 sm:gap-4">
        {/* Uniform Green-Themed Icon Container */}
        <div
          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border ${
            isDarkMode
              ? "bg-emerald-950/50 border-emerald-800/50 text-emerald-400"
              : "bg-emerald-50 border-emerald-200/70 text-[#059669]"
          }`}
        >
          <IconComponent size={19} strokeWidth={2} />
        </div>

        {/* Main Body */}
        <div className="flex-1 min-w-0">
          {/* Top Row: Title + Timestamp */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h4
                className={`m-0 text-sm sm:text-[15px] leading-snug break-words ${
                  unread
                    ? isDarkMode
                      ? "font-bold text-slate-100"
                      : "font-bold text-slate-900"
                    : isDarkMode
                      ? "font-semibold text-slate-200"
                      : "font-semibold text-slate-800"
                }`}
              >
                {content.title}
              </h4>
            </div>

            <div className="flex items-center gap-2 shrink-0 pt-0.5">
              {unread && (
                <span
                  aria-label="Unread"
                  className="w-2 h-2 rounded-full bg-[#10B981] shrink-0"
                />
              )}
              <NotificationTime
                date={notification.createdAt || notification.time}
                isDarkMode={isDarkMode}
              />
            </div>
          </div>

          {/* Medium-Sized Contextual Description */}
          {content.description && (
            <p
              className={`m-0 text-xs sm:text-[13.5px] mt-1.5 leading-relaxed break-words ${
                isDarkMode ? "text-slate-300" : "text-slate-600"
              }`}
            >
              {content.description}
            </p>
          )}

          {/* Footer Row: Metadata Pills + Green Action Buttons */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-semibold border ${
                  isDarkMode
                    ? "bg-emerald-950/40 text-emerald-300 border-emerald-800/50"
                    : "bg-emerald-50/90 text-[#059669] border-emerald-200/70"
                }`}
              >
                {content.label}
              </span>

              {content.location && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-medium ${
                    isDarkMode ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  <MapPin size={12} className="shrink-0 text-[#10B981]" />
                  <span className="truncate">{content.location}</span>
                </span>
              )}
            </div>

            {(hasOrder || unread) && (
              <div className="flex items-center gap-2 ml-auto">
                {unread && (
                  <button
                    type="button"
                    onClick={onMarkRead}
                    className={`px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      isDarkMode
                        ? "border-slate-700 text-slate-300 hover:border-emerald-500 hover:text-emerald-400"
                        : "border-slate-200 text-slate-600 hover:border-[#10B981] hover:text-[#059669] hover:bg-emerald-50/50"
                    }`}
                  >
                    Mark read
                  </button>
                )}

                {hasOrder && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onClick();
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 min-h-[32px] rounded-lg text-xs font-semibold bg-[#10B981] hover:bg-[#059669] text-white shadow-2xs transition-colors cursor-pointer"
                  >
                    <span>View Order</span>
                    <ArrowRight size={13} />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default NotificationPanel;
