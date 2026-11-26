/**
 * Counter (takeaway) QR ordering.
 *  - Guests (no login): open the counter QR, order, follow or cancel the order.
 *  - Front of house: see orders waiting at the counter, confirm or reject them.
 *  - Hotel admins: create, reprint, replace or pause the counter QR.
 */
import axiosClient from '../client';

// Keep the HTTP status with the server's message, so callers can tell a
// refused order (4xx: start a fresh attempt) from a network failure (retry).
const fail = (error) => {
  const data = error?.response?.data;
  if (!data) throw error;
  throw Object.assign(new Error(data.message || 'Request failed'), { ...data, status: error.response.status });
};

// ---- Guest ----
export const openCounter = (token, guestSessionId) => axiosClient
  .get(`/api/v1/guest/counter/${encodeURIComponent(token)}`, {
    params: guestSessionId ? { guestSessionId } : undefined,
  })
  .then((r) => r.data, fail);

export const cancelCounterOrder = (orderId, guestSessionId) => axiosClient
  .post(`/api/v1/guest/order/${encodeURIComponent(orderId)}/cancel`, { guestSessionId })
  .then((r) => r.data, fail);

export const submitCounterFeedback = (orderId, payload) => axiosClient
  .post(`/api/v1/guest/order/${encodeURIComponent(orderId)}/feedback`, payload)
  .then((r) => r.data, fail);

// ---- Front of house ----
export const getTakeawayRequests = (hotelId) => axiosClient
  .get('/api/v1/staff/orders/takeaway-requests', { params: { hotelId } })
  .then((r) => r.data, fail);

export const confirmTakeaway = (orderId) => axiosClient
  .post(`/api/v1/staff/orders/${encodeURIComponent(orderId)}/takeaway/confirm`)
  .then((r) => r.data, fail);

export const rejectTakeaway = (orderId, reason) => axiosClient
  .post(`/api/v1/staff/orders/${encodeURIComponent(orderId)}/takeaway/reject`, { reason })
  .then((r) => r.data, fail);

// ---- Hotel admin ----
export const getCounterQr = (hotelId) => axiosClient.get('/api/v1/tables/counter-qr', { params: { hotelId } }).then((r) => r.data, fail);
export const createCounterQr = (hotelId, regenerate = false) => axiosClient
  .post('/api/v1/tables/counter-qr', { hotelId, regenerate })
  .then((r) => r.data, fail);
export const setCounterQrActive = (hotelId, isActive) => axiosClient
  .patch('/api/v1/tables/counter-qr', { hotelId, isActive })
  .then((r) => r.data, fail);
