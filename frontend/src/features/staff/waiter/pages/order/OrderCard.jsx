import { useState, useEffect, useMemo } from "react";
import { X, Clock, MapPin, User, Trash2, MoreVertical, Edit, Copy, AlertTriangle, Printer, Receipt, UtensilsCrossed } from "lucide-react";
import SmartImage from "../../../../../shared/components/SmartImage";
import ItemCarousel from "../../../../../shared/components/ItemCarousel";
import BillPreviewModal from "../../../../../shared/components/BillPreviewModal";
import OrderDetailsModal from "./OrderDetailsModal";
import axiosClient from "../../../../../core/api/client";
import { deleteOrder } from "../../../../../core/api/services/staffAccount.service";
import { toast } from "react-toastify";
import useClickOutside from "../../../../../core/hooks/useClickOutSide";
import useRelativeTime from "../../../../../core/hooks/useRelativeTime";
import EditOrderModal from "./EditOrderModal";
import { useStaffAuth } from "../../../../../core/context/StaffAuthContext";
import { useSocket } from "../../../../../core/context/SocketContext";
import { useTheme } from "../../../../../core/hooks/useTheme";


const OrderCard = ({ order, onMarkServed, onDelete, onUpdate, onOpenBill }) => {
  const { isDark } = useTheme();
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showBillPreview, setShowBillPreview] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [isMobile, setIsMobile] = useState(false);
  const [isTablet, setIsTablet] = useState(false);

  // Get staff auth context for hotel info
  const { staffUser } = useStaffAuth();

  // Socket for real-time updates
  const { subscribe } = useSocket();

  // use custom hook for handling click outside
  const menuRef = useClickOutside(() => setShowMenu(false));
  const placedAtRelativeTime = useRelativeTime(order?.placedAt, true);

  const isHighPriority = (order?.priority || "").toLowerCase() === "high";

  // Prepare hotel info for bill
  const hotelInfo = useMemo(() => {
    const property = staffUser?.activeProperty;
    if (!property) return {};

    // Construct full address from available parts
    let fullAddress = '';
    if (property.address && property.city) {
      fullAddress = `${property.address}, ${property.city}`;
    } else if (property.address) {
      fullAddress = property.address;
    } else if (property.city) {
      fullAddress = property.city;
    }

    return {
      name: property.name || '',
      address: fullAddress,
      phone: property.phone || '',
      email: property.email || '',
      website: property.website || '',
    };
  }, [staffUser?.activeProperty]);

  const getCompletionDate = (o) => {
    const raw = o?.deliveredAt || o?.servedAt || o?.updatedAt;
    if (!raw) return null;
    const d = raw instanceof Date ? raw : new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const formatCompletionTime = (o) => {
    const d = getCompletionDate(o);
    if (!d) return "";

    const now = new Date();
    const diffMs = now - d;
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));

    // More than 48 hours - show exact date and time
    if (diffHours > 48) {
      const day = d.getDate();
      const month = d.toLocaleString('en-US', { month: 'short' });
      const year = d.getFullYear();
      const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `${day} ${month}, ${year} at ${time}`;
    }

    // More than 24 hours - show "Yesterday at [time]"
    if (diffHours > 24) {
      const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `Yesterday at ${time}`;
    }

    // Within 24 hours - show just the time
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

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

  // Subscribe to real-time payment and bill events
  useEffect(() => {
    if (!subscribe || !order?._id) return;

    const unsubscribeBill = subscribe('bill-sent', (data) => {
      if (data.orderId === order._id) {
        // Refresh order data
        if (onUpdate) {
          onUpdate({ ...order, billSent: true, ...data });
        }
      }
    });

    return () => {
      unsubscribeBill();
    };
  }, [subscribe, order?._id, onUpdate, order]);



  if (!order) {
    return null;
  }

  const handleViewDetails = () => {
    setShowDetailsModal(true);
  };

  const handleMarkServed = () => {
    onMarkServed(order.id);
  };


  // Helper to get items display text (supports both old string and new array format)
  const getItemsDisplay = () => {
    if (Array.isArray(order.items)) {
      return order.items.map(item => `${item.quantity}× ${item.name}`).join(", ");
    }
    return order.itemsText || order.items || "";
  };

  // Get total item count
  const getTotalItemCount = () => {
    if (Array.isArray(order.items)) {
      return order.items.reduce((sum, item) => sum + item.quantity, 0);
    }
    return 0;
  };

  const getStatusDuration = (order) => {
    const now = new Date();

    // Helper function to format duration nicely
    const formatDuration = (diffMins, refDate) => {
      if (diffMins < 1) return "Just now";
      if (diffMins < 60) return `${diffMins}m`;
      const hours = Math.floor(diffMins / 60);
      const mins = diffMins % 60;
      if (hours < 24) {
        return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
      }
      const days = Math.floor(hours / 24);
      if (days >= 7 && refDate && !Number.isNaN(refDate.getTime())) {
        const sameYear = refDate.getFullYear() === now.getFullYear();
        return refDate.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          ...(sameYear ? {} : { year: "numeric" }),
        });
      }
      const remHours = hours % 24;
      return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
    };

    // For "preparing" status, show how long it's been preparing
    if (order.status === "preparing" && order.startedPreparingAt) {
      const startTime = new Date(order.startedPreparingAt);
      const diffMins = Math.floor((now - startTime) / 60000);
      const duration = formatDuration(diffMins, startTime);
      if (diffMins >= 60 * 24 * 7) return duration;
      return duration === "Just now" ? `Preparing - Just now` : `Preparing for ${duration}`;
    }

    // For "ready" status, show how long it's been ready
    else if (order.status === "ready" && order.readyAt) {
      const readyTime = new Date(order.readyAt);
      const diffMins = Math.floor((now - readyTime) / 60000);
      const duration = formatDuration(diffMins, readyTime);
      if (diffMins >= 60 * 24 * 7) return duration;
      return duration === "Just now" ? `Ready - Just now` : `Ready for ${duration}`;
    }

    // For "delivered" status, show completion time
    else if (order.status === "delivered") {
      const t = formatCompletionTime(order);
      return t ? `Served on ${t}` : "Completed";
    }

    // For "new" or other status, use relative time
    return placedAtRelativeTime;
  };



  const getStatusStyles = (status) => {
    switch (status) {
      // Status colours follow the shared contract: pending amber, confirmed blue,
      // preparing indigo, ready green, delivered teal, cancelled red. Always with a text label.
      case "new":
        return isDark
          ? { backgroundColor: "rgba(245, 158, 11, 0.16)", color: "#FCD34D", borderColor: "rgba(251, 191, 36, 0.28)", label: "New" }
          : { backgroundColor: "#FEF3C7", color: "#92400E", label: "New" };
      case "confirmed":
        return isDark
          ? { backgroundColor: "rgba(59, 130, 246, 0.16)", color: "#93C5FD", borderColor: "rgba(96, 165, 250, 0.28)", label: "Confirmed" }
          : { backgroundColor: "#DBEAFE", color: "#1D4ED8", label: "Confirmed" };
      case "preparing":
        return isDark
          ? { backgroundColor: "rgba(99, 102, 241, 0.18)", color: "#C7D2FE", borderColor: "rgba(129, 140, 248, 0.3)", label: "Preparing" }
          : { backgroundColor: "#E0E7FF", color: "#4338CA", label: "Preparing" };
      case "ready":
        return isDark
          ? { backgroundColor: "rgba(16, 185, 129, 0.18)", color: "#6EE7B7", borderColor: "rgba(52, 211, 153, 0.3)", label: "Ready for Pickup" }
          : { backgroundColor: "#D1FAE5", color: "#047857", label: "Ready for Pickup" };
      case "delivered":
        return isDark
          ? { backgroundColor: "rgba(20, 184, 166, 0.16)", color: "#5EEAD4", borderColor: "rgba(45, 212, 191, 0.28)", label: "Delivered ✓", isDelivered: true }
          : { backgroundColor: "#CCFBF1", color: "#0F766E", label: "Delivered ✓", isDelivered: true };
      case "cancelled":
        return isDark
          ? { backgroundColor: "rgba(239, 68, 68, 0.16)", color: "#FCA5A5", borderColor: "rgba(248, 113, 113, 0.28)", label: "Cancelled" }
          : { backgroundColor: "#FEE2E2", color: "#B91C1C", label: "Cancelled" };
      default:
        return isDark
          ? { backgroundColor: "rgba(148, 163, 184, 0.14)", color: "#CBD5E1", borderColor: "rgba(148, 163, 184, 0.22)", label: status }
          : { backgroundColor: "#F3F4F6", color: "#4B5563", label: status };
    }
  };

  const statusStyle = getStatusStyles(order.status);

  const cardBg = "var(--card-bg)";
  const cardBorder = isDark ? "var(--card-border)" : "var(--card-border)";
  const cardShadow = isDark ? "0 6px 24px rgba(0,0,0,0.32)" : "var(--shadow-sm)";
  const primaryText = isDark ? "#F8FAFC" : "#111827";
  const secondaryText = isDark ? "#CBD5E1" : "#374151";

  // Responsive Inline Styles
  const cardStyle = {
    backgroundColor: cardBg,
    borderRadius: isMobile ? "16px" : "24px",
    padding: isMobile ? "16px" : "24px",
    display: "flex",
    flexDirection: isMobile ? "column" : "row",
    gap: isMobile ? "16px" : "24px",
    boxShadow: cardShadow,
    border: `1px solid ${cardBorder}`,
  };

  const contentStyle = {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0, // Prevent text overflow
  };

  const headerStyle = {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: isMobile ? "8px" : "12px",
    marginBottom: isMobile ? "12px" : "16px",
  };

  const badgeStyle = {
    padding: isMobile ? "4px 10px" : "4px 12px",
    borderRadius: "8px",
    fontSize: "12px",
    fontWeight: "700",
    backgroundColor: statusStyle.backgroundColor,
    color: statusStyle.color,
    border: statusStyle.borderColor ? `1px solid ${statusStyle.borderColor}` : "none",
  };

  const metaStyle = {
    color: secondaryText,
    fontSize: "14px",
    fontWeight: "600",
  };

  const titleStyle = {
    fontSize: isMobile ? "18px" : isTablet ? "20px" : "24px",
    fontWeight: "800",
    color: primaryText,
    marginBottom: "8px",
    lineHeight: "1.2",
    wordBreak: "break-word",
  };

  const itemsStyle = {
    color: secondaryText,
    fontSize: "14px",
    lineHeight: "1.5",
    marginBottom: isMobile ? "16px" : "24px",
    flex: 1,
    fontWeight: "600",
  };

  const buttonsContainerStyle = {
    marginTop: "auto",
    display: "flex",
    flexDirection: isMobile ? "column" : "row",
    gap: isMobile ? "8px" : "12px",
  };

  const primaryButtonStyle = {
    flex: isMobile ? "none" : 1,
    minHeight: "44px",
    padding: isMobile ? "12px 16px" : "12px 24px",
    backgroundColor: "#047857",
    color: "white",
    borderRadius: "9999px",
    fontWeight: "700",
    fontSize: "14px",
    border: "none",
    cursor: "pointer",
    transition: "background-color 0.2s",
    textAlign: "center",
    width: isMobile ? "100%" : "auto",
  };

  const secondaryButtonStyle = {
    flex: isMobile ? "none" : 1,
    minHeight: "44px",
    padding: isMobile ? "12px 16px" : "12px 24px",
    backgroundColor: "var(--bg-tertiary)",
    color: "var(--text-secondary)",
    borderRadius: "9999px",
    fontWeight: "700",
    fontSize: "14px",
    border: "none",
    cursor: "pointer",
    transition: "background-color 0.2s",
    textAlign: "center",
    width: isMobile ? "100%" : "auto",
  };

  const standaloneButtonStyle = {
    minHeight: "44px",
    padding: isMobile ? "12px 20px" : "12px 28px",
    backgroundColor: "#047857",
    color: "white",
    borderRadius: "12px",
    fontWeight: "700",
    fontSize: "14px",
    border: "none",
    cursor: "pointer",
    transition: "all 0.2s",
    textAlign: "center",
    boxShadow: "0 2px 4px rgba(16, 185, 129, 0.2)",
    width: isMobile ? "100%" : "auto",
  };

  const imageContainerStyle = {
    width: isMobile ? "100%" : isTablet ? "180px" : "240px",
    flexShrink: 0,
    order: isMobile ? 1 : 0, // On phones the order details come first, photos after
  };

  const imageStyle = {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    borderRadius: "16px",
    aspectRatio: "4/3",
  };

  const handleDelete = async () => {
    if (!order) return;

    setIsDeleting(true);
    setDeleteError("");
    try {
      const orderId = order._id || order.id;
      if (!orderId) {
        setDeleteError("Order ID not found");
        setIsDeleting(false);
        return;
      }

      const response = await deleteOrder(orderId);
      if (response.success) {
        setShowDeleteConfirm(false);
        if (onDelete) {
          onDelete(orderId);
          toast.success("Order Deleted Successfully");
        }
      } else {
        setDeleteError(response.message || "Failed to delete order");
      }
    } catch (err) {
      setDeleteError(err.response?.data?.message || "Failed to delete order. Please try again.");
    } finally {
      setIsDeleting(false);
    }
  };

  const openDeleteConfirm = () => {
    setDeleteError("");
    setShowDeleteConfirm(true);
  };

  const handleMenuAction = (action) => {
    setShowMenu(false);
    switch (action) {
      case "delete":
        openDeleteConfirm();
        break;
      case "edit":
        // Backend only allows editing for pending/confirmed orders.
        // Frontend displays pending as "new".
        if (!["new", "confirmed"].includes(order?.status)) {
          toast.error(
            `Cannot edit order with status "${order.status}". Only new/confirmed orders can be edited.`
          );
          return;
        }
        setShowEditModal(true);
        break;
      default:
        break;
    }
  };

  const handleSaveOrder = async (updatedOrder) => {
    if (onUpdate) {
      await onUpdate(updatedOrder);
    }
    setShowEditModal(false);
  };

  // Handle send bill
  const handleSendBill = async (orderId, billData) => {
    const response = await axiosClient.post(`/api/v1/staff/orders/${orderId}/send-bill`, billData);
    // Just return success - the socket event will update the UI.
    // No need to call onUpdate which triggers the edit API.
    return response.data.success ? response.data : undefined;
  };

  return (
    <div
      style={{ ...cardStyle, position: "relative" }}
      data-order-id={order._id}
    >
      {/* Three-dot Menu Button */}
      <div ref={menuRef} style={{ position: "absolute", top: "16px", right: "16px", zIndex: 10 }}>
        <button
          type="button"
          aria-label="Order actions"
          aria-haspopup="menu"
          aria-expanded={showMenu}
          onClick={() => setShowMenu(!showMenu)}
          style={{
            minWidth: "44px",
            minHeight: "44px",
            background: isDark ? "#1E293B" : "var(--card-bg)",
            border: `1px solid ${isDark ? "rgba(148, 163, 184, 0.22)" : "var(--border-color)"}`,
            borderRadius: "8px",
            padding: "8px",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "all 0.2s",
            boxShadow: showMenu ? (isDark ? "0 12px 24px rgba(0,0,0,0.35)" : "var(--shadow-md)") : "none",
          }}
        >
          <MoreVertical size={18} color={isDark ? "#E5E7EB" : "var(--text-tertiary)"} />
        </button>

        {/* Dropdown Menu */}
        {showMenu && (
          <div
            style={{
              position: "absolute",
              top: "100%",
              right: 0,
              marginTop: "4px",
              backgroundColor: isDark ? "#1E293B" : "var(--card-bg)",
              borderRadius: "12px",
              boxShadow: isDark ? "0 18px 32px rgba(0,0,0,0.48)" : "var(--shadow-lg)",
              border: `1px solid ${isDark ? "rgba(148, 163, 184, 0.22)" : "var(--border-color)"}`,
              minWidth: "220px",
              overflow: "hidden",
              zIndex: 100,
            }}
          >
            <button
              onClick={() => handleMenuAction("edit")}
              style={{
                width: "100%",
                padding: "12px 16px",
                display: "flex",
                alignItems: "center",
                gap: "10px",
                border: "none",
                background: "none",
                cursor: "pointer",
                fontSize: "14px",
                fontWeight: "700",
                color: isDark ? "#F9FAFB" : "#111827",
                transition: "background 0.2s",
              }}
              onMouseEnter={(e) => e.target.style.backgroundColor = isDark ? "#1F2937" : "var(--bg-tertiary)"}
              onMouseLeave={(e) => e.target.style.backgroundColor = "transparent"}
            >
              <Edit size={16} color={isDark ? "#E5E7EB" : "#374151"} />
              Edit Order
            </button>
            <div style={{ height: "1px", backgroundColor: "var(--border-color)", margin: "4px 0" }} />
            <button
              onClick={() => handleMenuAction("delete")}
              style={{
                width: "100%",
                padding: "12px 16px",
                display: "flex",
                alignItems: "center",
                gap: "10px",
                border: "none",
                background: "none",
                cursor: "pointer",
                fontSize: "14px",
                fontWeight: "700",
                color: "#DC2626",
                transition: "background 0.2s",
              }}
              onMouseEnter={(e) => e.target.style.backgroundColor = isDark ? "rgba(220,38,38,0.14)" : "#FEE2E2"}
              onMouseLeave={(e) => e.target.style.backgroundColor = "transparent"}
            >
              <Trash2 size={16} color="#DC2626" />
              Delete Order
            </button>
          </div>
        )}
      </div>

      {/* Left Content */}
      <div style={contentStyle}>
        <div style={headerStyle}>
          <span style={badgeStyle}>{statusStyle.label}</span>
          {/* Item count badge */}
          {Array.isArray(order.items) && order.items.length > 1 && (
            <span style={{
              padding: "4px 10px",
              borderRadius: "8px",
              fontSize: "11px",
              fontWeight: "700",
              backgroundColor: isDark ? "#312E81" : "#EDE9FE",
              color: isDark ? "#DDD6FE" : "#7C3AED",
            }}>
              🍽️ {getTotalItemCount()} items
            </span>
          )}
          {isHighPriority ? (
            <span
              style={{
                padding: "4px 12px",
                borderRadius: "8px",
                fontSize: "11px",
                fontWeight: "700",
                backgroundColor: isDark ? "rgba(220,38,38,0.16)" : "#FEE2E2",
                color: isDark ? "#FCA5A5" : "#DC2626",
              }}
            >
              Urgent
            </span>
          ) : null}
          <span style={metaStyle}>
            {order.table} - {getStatusDuration(order)}
          </span>
        </div>

        <h3 style={titleStyle}>Order #{order.orderNumber || order.id?.slice?.(-5)?.toUpperCase() || order.id}</h3>
        {order.customerName && (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "10px",
              marginBottom: "12px",

            }}
          >
            <User size={20} style={{ color: "#0284C7", flexShrink: 0 }} />
            <span
              style={{
                fontSize: "16px",
                fontWeight: "800",
                letterSpacing: "0.01em",
                color: primaryText
              }}
            >
              {order.customerName}
            </span>
          </div>
        )}
        <p style={itemsStyle}>{getItemsDisplay()}</p>

        {/* Show special notes indicator if any items have notes */}
        {Array.isArray(order.items) && order.items.some(item => item.notes) && (
          <div style={{
            marginBottom: "12px",
            padding: "8px 12px",
            backgroundColor: isDark ? "#1F2937" : "#FFFBEB",
            borderRadius: "8px",
            borderLeft: "3px solid #F59E0B",
            maxWidth: "280px",
          }}>
            <div style={{
              fontSize: "12px",
              fontWeight: "700",
              color: isDark ? "#FCD34D" : "#92400E",
              marginBottom: "4px",
              textTransform: "uppercase",
              letterSpacing: "0.5px",
            }}>
              📝 Special Instructions
            </div>
            {order.items.filter(item => item.notes).slice(0, 2).map(item => (
              <div key={item.id} style={{
                fontSize: "11px",
                color: isDark ? "#FEF3C7" : "#78350F",
                marginBottom: "2px",
                lineHeight: "1.3",
              }}>
                <span style={{ fontWeight: "600" }}>{item.name}:</span>{" "}
                <span style={{ color: isDark ? "#FCD34D" : "#92400E" }}>{item.notes.length > 25 ? item.notes.slice(0, 25) + "..." : item.notes}</span>
              </div>
            ))}
            {order.items.filter(item => item.notes).length > 2 && (
              <div style={{ fontSize: "10px", color: isDark ? "#FBBF24" : "#B45309", marginTop: "4px", fontStyle: "italic" }}>
                +{order.items.filter(item => item.notes).length - 2} more in details
              </div>
            )}
          </div>
        )}

        <div style={buttonsContainerStyle}>
          {order.status === "delivered" ? (
            <div style={{ width: "100%" }}>
              <div
                style={{
                  padding: "12px",
                  backgroundColor: isDark ? "rgba(16, 185, 129, 0.12)" : "#D1FAE5",
                  border: isDark ? "1px solid rgba(52, 211, 153, 0.22)" : "none",
                  borderRadius: "12px",
                  textAlign: "center",
                  marginBottom: "12px",
                }}
              >
                <div
                  style={{
                    fontSize: "16px",
                    fontWeight: "700",
                    color: isDark ? "#6EE7B7" : "#059669",
                    marginBottom: "4px",
                  }}
                >
                  ✓ Order Completed
                </div>
                <div style={{ fontSize: "14px", color: isDark ? "#CBD5E1" : "#6B7280" }}>
                  {(() => {
                    const t = formatCompletionTime(order);
                    return t ? `Served on ${t}` : "Completed";
                  })()}
                </div>
              </div>
              {/* Receipt for this order (print or send), and the table / room bill it is on */}
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => setShowBillPreview(true)}
                  style={{
                    flex: 1,
                    minWidth: isMobile ? "100%" : "120px",
                    padding: "10px 16px",
                    minHeight: "44px",
                    backgroundColor: "#047857",
                    color: "white",
                    border: "none",
                    borderRadius: "10px",
                    fontSize: "13px",
                    fontWeight: "700",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                  }}
                >
                  <Printer size={16} />
                  Receipt
                </button>
                {order.session && onOpenBill && (
                  <button
                    type="button"
                    onClick={() => onOpenBill(order.session)}
                    style={{
                    flex: 1,
                    minWidth: isMobile ? "100%" : "120px",
                    padding: "10px 16px",
                    minHeight: "44px",
                    backgroundColor: "#1D4ED8",
                    color: "white",
                    border: "none",
                    borderRadius: "10px",
                    fontSize: "13px",
                    fontWeight: "700",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                  }}
                  >
                    <Receipt size={16} />
                    {order.orderType === "roomService" || /^Room\b/i.test(order.table || "")
                      ? "Room bill"
                      : order.orderType === "takeaway" || /^(Takeaway|Pickup)\b/i.test(order.table || "")
                        ? "Takeaway bill"
                        : "Table bill"}
                  </button>
                )}
              </div>
            </div>
          ) : order.status === "ready" ? (
            <>
              <button onClick={handleViewDetails} style={secondaryButtonStyle}>
                View Details
              </button>
              <button onClick={handleMarkServed} style={primaryButtonStyle}>
                Mark Served
              </button>
            </>
          ) : (
            <div style={{
              display: "flex",
              alignItems: "center",
              gap: "12px",
              flexWrap: "wrap",
            }}>
              <button onClick={handleViewDetails} style={standaloneButtonStyle}>
                View Details
              </button>
              <div style={{
                padding: "10px 16px",
                backgroundColor: isDark
                  ? (order.status === "cancelled" ? "rgba(239, 68, 68, 0.16)" : order.status === "confirmed" ? "rgba(59, 130, 246, 0.16)" : "rgba(245, 158, 11, 0.16)")
                  : (order.status === "cancelled" ? "#FEE2E2" : order.status === "confirmed" ? "#DBEAFE" : "#FEF3C7"),
                border: isDark
                  ? `1px solid ${order.status === "cancelled" ? "rgba(248, 113, 113, 0.28)" : order.status === "confirmed" ? "rgba(96, 165, 250, 0.28)" : "rgba(251, 191, 36, 0.28)"}`
                  : "none",
                borderRadius: "10px",
                fontSize: "14px",
                color: isDark
                  ? (order.status === "cancelled" ? "#FCA5A5" : order.status === "confirmed" ? "#93C5FD" : "#FCD34D")
                  : (order.status === "cancelled" ? "#B91C1C" : order.status === "confirmed" ? "#1D4ED8" : "#92400E"),
                fontWeight: "600",
                display: "flex",
                alignItems: "center",
                gap: "6px",
              }}>
                {order.status === "new" ? (
                  <>
                    <span style={{ fontSize: "16px" }}>⏳</span>
                    <span>Waiting for kitchen</span>
                  </>
                ) : order.status === "cancelled" ? (
                  <>
                    <span style={{ fontSize: "16px" }} aria-hidden="true">✕</span>
                    <span>Order cancelled</span>
                  </>
                ) : order.status === "confirmed" ? (
                  <>
                    <span style={{ fontSize: "16px" }} aria-hidden="true">✓</span>
                    <span>Kitchen accepted</span>
                  </>
                ) : (
                  <>
                    <span style={{ fontSize: "16px" }}>👨‍🍳</span>
                    <span>Being prepared</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>



      {/* Right Image Carousel */}
      <div style={imageContainerStyle}>
        {Array.isArray(order.items) && order.items.length > 0 ? (
          <ItemCarousel
            items={order.items}
            width={isMobile ? "100%" : isTablet ? 180 : 240}
            height={isMobile ? 120 : 180}
          />
        ) : (
          <SmartImage src={order.image} alt="" icon={UtensilsCrossed} style={imageStyle} />
        )}
      </div>

      {/* Order Details Modal */}
      {showDetailsModal && (
        <OrderDetailsModal
          order={order}
          onClose={() => setShowDetailsModal(false)}
          isDarkMode={isDark}
          onMarkReady={() => {
            toast.info("Mark ready functionality");
          }}
          onPrintBill={() => {
            setShowDetailsModal(false);
            setTimeout(() => setShowBillPreview(true), 100);
          }}
          onSendBill={() => {
            setShowDetailsModal(false);
            setTimeout(() => setShowBillPreview(true), 100);
          }}
        />
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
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
            zIndex: 2000,
            backdropFilter: "blur(4px)",
          }}
          onClick={() => setShowDeleteConfirm(false)}
        >
          <div
            style={{
              backgroundColor: "var(--card-bg)",
              border: isDark ? "1px solid var(--card-border)" : "none",
              borderRadius: "24px",
              padding: "32px",
              maxWidth: "400px",
              width: "90%",
              boxShadow: "var(--shadow-lg)",
              animation: "fadeIn 0.2s ease-out",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Warning Icon */}
            <div
              style={{
                width: "64px",
                height: "64px",
                backgroundColor: isDark ? "rgba(239, 68, 68, 0.16)" : "#FEE2E2",
                borderRadius: "50%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                margin: "0 auto 20px",
              }}
            >
              <AlertTriangle size={32} color={isDark ? "#F87171" : "#DC2626"} />
            </div>

            {/* Title */}
            <h3
              style={{
                fontSize: "20px",
                fontWeight: "700",
                color: "var(--text-primary)",
                textAlign: "center",
                marginBottom: "8px",
              }}
            >
              Delete Order
            </h3>

            {/* Description */}
            <p
              style={{
                fontSize: "14px",
                color: "var(--text-tertiary)",
                textAlign: "center",
                marginBottom: "8px",
                lineHeight: "1.5",
              }}
            >
              Are you sure you want to delete this order?
            </p>

            {/* Order Info */}
            <div
              style={{
                backgroundColor: "var(--bg-tertiary)",
                borderRadius: "12px",
                padding: "16px",
                marginBottom: "24px",
              }}
            >
              <div
                style={{
                  fontSize: "15px",
                  fontWeight: "600",
                  color: "var(--text-primary)",
                  marginBottom: "4px",
                }}
              >
                Order #{order?.orderNumber || order?.id?.slice?.(-5)?.toUpperCase() || order?.id || "Unknown"}
              </div>
              <div style={{ fontSize: "13px", color: "var(--text-tertiary)" }}>
                {order?.table || "Unknown table"} • {getItemsDisplay()?.substring(0, 50) || "No items"}
                {(getItemsDisplay()?.length || 0) > 50 ? "..." : ""}
              </div>
            </div>

            {/* Warning Text */}
            <p
              style={{
                fontSize: "12px",
                color: "#DC2626",
                textAlign: "center",
                marginBottom: deleteError ? "12px" : "24px",
                backgroundColor: "#FEF2F2",
                padding: "10px 16px",
                borderRadius: "8px",
                fontWeight: "500",
              }}
            >
              ⚠️ This action cannot be undone
            </p>

            {/* Error Message */}
            {deleteError && (
              <div
                style={{
                  backgroundColor: "#FEE2E2",
                  border: "1px solid #FECACA",
                  borderRadius: "12px",
                  padding: "12px 16px",
                  marginBottom: "24px",
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                }}
              >
                <div
                  style={{
                    width: "32px",
                    height: "32px",
                    backgroundColor: "#DC2626",
                    borderRadius: "50%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <X size={16} color="white" />
                </div>
                <div>
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: "600",
                      color: "#991B1B",
                      marginBottom: "2px",
                    }}
                  >
                    Delete Failed
                  </div>
                  <div style={{ fontSize: "12px", color: "#DC2626" }}>
                    {deleteError}
                  </div>
                </div>
              </div>
            )}

            {/* Buttons */}
            <div style={{ display: "flex", gap: "12px" }}>
              <button
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
                style={{
                  flex: 1,
                  padding: "14px 24px",
                  backgroundColor: "var(--bg-tertiary)",
                  color: "var(--text-secondary)",
                  border: "none",
                  borderRadius: "12px",
                  fontSize: "15px",
                  fontWeight: "600",
                  cursor: "pointer",
                  transition: "all 0.2s",
                }}
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={isDeleting}
                style={{
                  flex: 1,
                  padding: "14px 24px",
                  backgroundColor: "#DC2626",
                  color: "white",
                  border: "none",
                  borderRadius: "12px",
                  fontSize: "15px",
                  fontWeight: "600",
                  cursor: isDeleting ? "not-allowed" : "pointer",
                  transition: "all 0.2s",
                  opacity: isDeleting ? 0.7 : 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                }}
              >
                {isDeleting ? (
                  <>
                    <span
                      style={{
                        width: "16px",
                        height: "16px",
                        border: "2px solid white",
                        borderTopColor: "transparent",
                        borderRadius: "50%",
                        animation: "spin 1s linear infinite",
                      }}
                    />
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 size={16} />
                    Delete
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSS Animations */}
      <style>{`
        @keyframes fadeIn {
          from { opacity: 0; transform: scale(0.95); }
          to { opacity: 1; transform: scale(1); }
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>

      {/* Edit Order Modal */}
      {showEditModal && (
        <EditOrderModal
          order={order}
          onClose={() => setShowEditModal(false)}
          onSave={handleSaveOrder}
        />
      )}

      {/* Bill Preview Modal */}
      {showBillPreview && (
        <BillPreviewModal
          order={order}
          hotel={hotelInfo}
          onClose={() => setShowBillPreview(false)}
          onSendBill={handleSendBill}
          isOpen={showBillPreview}
        />
      )}
    </div>
  );
};

export default OrderCard;

