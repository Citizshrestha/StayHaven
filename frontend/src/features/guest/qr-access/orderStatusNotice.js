import { toast } from 'react-toastify';

// What a QR guest (table, room or counter) is told when the kitchen or staff
// move their order on. These guests have no account and no notification bell,
// so a short toast on the screen they ordered from is their notification.
const TEXT = {
  table: {
    confirmed: 'has been accepted',
    preparing: 'is being prepared',
    ready: 'is ready. A waiter is bringing it to your table',
    delivered: 'has been served. Enjoy your meal!',
    cancelled: 'was cancelled. Please ask a waiter if this is unexpected',
  },
  room: {
    confirmed: 'has been accepted',
    preparing: 'is being prepared',
    ready: 'is on its way to your room',
    delivered: 'has been delivered. Enjoy your meal!',
    cancelled: 'was cancelled. Please call the front desk if this is unexpected',
  },
  takeaway: {
    confirmed: 'was confirmed at the counter and sent to the kitchen',
    preparing: 'is being prepared',
    delivered: 'has been collected. Enjoy!',
    cancelled: 'was cancelled. Please ask at the counter',
  },
  eatHere: {
    confirmed: 'was confirmed at the counter and sent to the kitchen',
    preparing: 'is being prepared',
    delivered: 'has been served. Enjoy your meal!',
    cancelled: 'was cancelled. Please ask at the counter',
  },
};

export const orderStatusText = (kind, status) => TEXT[kind]?.[status] || null;

export const showOrderStatusNotice = ({ kind, status, orderNumber }) => {
  const text = orderStatusText(kind, status);
  if (!text) return;
  const label = orderNumber ? `Order #${orderNumber}` : 'Your order';
  const show = status === 'cancelled' ? toast.error : status === 'ready' || status === 'delivered' ? toast.success : toast.info;
  show(`${label} ${text}`, {
    toastId: `qr-order-${orderNumber || 'x'}-${status}`,
    autoClose: status === 'ready' || status === 'cancelled' ? 8000 : 5000,
  });
};
