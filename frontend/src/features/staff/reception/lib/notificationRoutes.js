// Where each front-desk notification belongs and where clicking it goes.
// Pure functions so they can be tested without rendering the dashboard.

export const NOTIFICATION_TABS = [
  { id: 'all', label: 'All' },
  { id: 'request', label: 'Requests' },
  { id: 'booking', label: 'Bookings' },
  { id: 'payment', label: 'Payments' },
  { id: 'other', label: 'Other' },
];

const REQUEST_TYPES = ['guest_request', 'task_assigned', 'waiter_call', 'waiter_call_resolved', 'new_order', 'order_status', 'order_delivered', 'message'];
const BOOKING_TYPES = ['booking_confirmed', 'booking_cancelled', 'booking_reminder'];
const PAYMENT_TYPES = ['payment_received', 'payment_failed', 'bill_received'];

export const payloadOf = (n) => (n?.payload && typeof n.payload === 'object' && !Array.isArray(n.payload) ? n.payload : {});
export const isWalletReview = (n) => n?.type === 'system' && Boolean(payloadOf(n).paymentAttemptId);

/** Which bell tab a notification is listed under (every notification has one). */
export function notificationGroup(n) {
  const p = payloadOf(n);
  if (n?.type === 'booking_cancelled' && p.refundId) return 'payment';
  if (isWalletReview(n)) return 'payment';
  if (REQUEST_TYPES.includes(n?.type)) return 'request';
  if (BOOKING_TYPES.includes(n?.type)) return 'booking';
  if (PAYMENT_TYPES.includes(n?.type)) return 'payment';
  return 'other';
}

export const filterNotifications = (list, tab) => (
  tab === 'all' ? list : list.filter((n) => notificationGroup(n) === tab)
);

/**
 * Where clicking a notification goes: { view, requestId? } or null to stay.
 * `views` is the list of reception pages that exist right now.
 */
export function notificationTarget(n, views = []) {
  const p = payloadOf(n);
  const ok = (view) => (views.includes(view) ? view : null);
  if (n?.type === 'message') return { view: 'messages' };
  // A guest's service request opens it on the dashboard, ready to assign.
  if ((n?.type === 'guest_request' || n?.type === 'task_assigned') && p.requestId) {
    return { view: 'dashboard', requestId: String(p.requestId) };
  }
  let view = null;
  const fromUrl = /^\/reception-dashboard#([A-Za-z]+)$/.exec(n?.actionUrl || '')?.[1];
  if (typeof p.view === 'string' && ok(p.view)) view = p.view;
  else if (fromUrl && ok(fromUrl)) view = fromUrl;
  else {
    switch (n?.type) {
      case 'new_order':
      case 'order_status':
      case 'order_delivered':
        view = 'orders'; break;
      case 'payment_received':
      case 'payment_failed':
      case 'bill_received':
        view = 'billing'; break;
      case 'booking_cancelled':
        view = p.refundId ? 'billing' : 'bookings'; break;
      case 'booking_confirmed':
        view = p.stage === 'awaiting_transfer' ? 'billing' : 'bookings'; break;
      case 'booking_reminder':
        view = 'bookings'; break;
      case 'waiter_call':
      case 'waiter_call_resolved':
        view = 'restaurantBills'; break;
      default:
        view = null;
    }
  }
  if (!view || !ok(view)) return null;
  // A booking notice opens that booking's card, not just the list.
  if (view === 'bookings' && p.bookingId) {
    return { view, bookingId: String(p.bookingId), bookingRef: p.bookingRef ? String(p.bookingRef) : '' };
  }
  return { view };
}
