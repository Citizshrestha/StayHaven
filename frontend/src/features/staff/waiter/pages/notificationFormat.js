// Text helpers shared by the waiter and kitchen notification panels.

import { Bell, CheckCircle, Package, ChefHat, Phone, MessageCircle, XCircle } from "lucide-react";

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
