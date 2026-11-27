import axiosClient from '../client';

// The server's message plus its HTTP status (err.status), so a page can tell a
// refused request (4xx) from a network failure.
const withStatus = (error) => {
  const data = error?.response?.data;
  if (!data || typeof data !== 'object') return error;
  return Object.assign(new Error(data.message || 'Request failed'), data, { status: error.response.status });
};

// =====================================================
// GUEST PUBLIC API (No Authentication Required)
// These endpoints are accessed after QR code scanning
// =====================================================

export const validateTableToken = async (token) => {
  try {
    const response = await axiosClient.get(`/api/v1/guest/table/${token}`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

// Room QR calls carry the stay pass that proves this phone belongs to the
// guest checked in to the room (see backend services/roomStayPass.js).
const stayHeaders = (stayPass) => (stayPass ? { headers: { 'X-Stay-Pass': stayPass } } : {});

export const validateRoomToken = async (token, stayPass) => {
  try {
    const response = await axiosClient.get(`/api/v1/guest/room/${token}`, stayHeaders(stayPass));
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getGuestMenu = async (hotelId, category = null) => {
  try {
    const url = category
      ? `/api/v1/guest/menu/${hotelId}?category=${category}`
      : `/api/v1/guest/menu/${hotelId}`;
    const response = await axiosClient.get(url);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const createGuestOrder = async (orderData, stayPass) => {
  try {
    const response = await axiosClient.post('/api/v1/guest/order', orderData, stayHeaders(stayPass));
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getGuestOrderStatus = async (orderId, guestSessionId) => {
  try {
    const response = await axiosClient.get(`/api/v1/guest/order/${orderId}`, {
      params: guestSessionId ? { guestSessionId } : undefined,
    });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

/** Restore this phone's currently active counter/table QR visit (zero-login). */
export const getActiveGuestSession = async (guestSessionId, options = {}) => {
  try {
    const response = await axiosClient.get('/api/v1/guest/active-session', {
      params: { guestSessionId },
      timeout: 8000,
      ...options,
    });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

/** Confirm this phone belongs to the guest checked in to the room. */
export const verifyRoomStay = async (token, proof) => {
  try {
    const response = await axiosClient.post(`/api/v1/guest/room/${token}/verify`, { proof });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

/** Raise a room service request (housekeeping, maintenance, concierge, ...) from a room QR. */
export const createRoomRequest = async (data, stayPass) => {
  try {
    const response = await axiosClient.post('/api/v1/guest/room-request', data, stayHeaders(stayPass));
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

/** This stay's recent requests for the room. */
export const getRoomRequests = async (token, stayPass) => {
  try {
    const response = await axiosClient.get(`/api/v1/guest/room/${token}/requests`, stayHeaders(stayPass));
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

/** The current party's running bill at a table (only for devices that ordered on it). */
export const getTableTab = async (token, guestSessionId) => {
  try {
    const response = await axiosClient.get(`/api/v1/guest/table/${token}/tab`, { params: { guestSessionId } });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const callWaiter = async (data) => {
  try {
    const response = await axiosClient.post('/api/v1/guest/call-waiter', data);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const requestBill = async (data) => {
  try {
    const response = await axiosClient.post('/api/v1/guest/request-bill', data);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

// =====================================================
// TABLE MANAGEMENT API (Authentication Required)
// =====================================================

export const createTable = async (tableData) => {
  try {
    const response = await axiosClient.post('/api/v1/tables', tableData);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getTables = async (filters = {}) => {
  try {
    const queryParams = new URLSearchParams(filters).toString();
    const url = queryParams ? `/api/v1/tables?${queryParams}` : '/api/v1/tables';
    const response = await axiosClient.get(url);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getTableById = async (tableId) => {
  try {
    const response = await axiosClient.get(`/api/v1/tables/${tableId}`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const updateTable = async (tableId, tableData) => {
  try {
    const response = await axiosClient.put(`/api/v1/tables/${tableId}`, tableData);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const deleteTable = async (tableId) => {
  try {
    const response = await axiosClient.delete(`/api/v1/tables/${tableId}`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const batchCreateTables = async (data) => {
  try {
    const response = await axiosClient.post('/api/v1/tables/batch', data);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const generateTableQR = async (tableId, regenerate = false) => {
  try {
    const response = await axiosClient.post(`/api/v1/tables/${tableId}/generate-qr`, { regenerate });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const updateTableStatus = async (tableId, status) => {
  try {
    const response = await axiosClient.patch(`/api/v1/tables/${tableId}/status`, { status });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getTableQRDownload = async (tableId) => {
  try {
    const response = await axiosClient.get(`/api/v1/tables/${tableId}/qr-download`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

// =====================================================
// ROOM QR MANAGEMENT API (Authentication Required)
// =====================================================

export const getRooms = async (hotelId, filters = {}) => {
  try {
    const queryParams = new URLSearchParams({ hotelId, ...filters }).toString();
    const response = await axiosClient.get(`/api/v1/rooms?${queryParams}`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const generateRoomQR = async (roomId, regenerate = false) => {
  try {
    const response = await axiosClient.post(`/api/v1/rooms/${roomId}/generate-qr`, { regenerate });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const batchGenerateRoomQR = async (hotelId, regenerate = false) => {
  try {
    const response = await axiosClient.post('/api/v1/rooms/batch-generate-qr', { hotelId, regenerate });
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const toggleRoomQR = async (roomId) => {
  try {
    const response = await axiosClient.patch(`/api/v1/rooms/${roomId}/toggle-qr`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getRoomQRDownload = async (roomId) => {
  try {
    const response = await axiosClient.get(`/api/v1/rooms/${roomId}/qr-download`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export const getAllRoomQRCodes = async (hotelId) => {
  try {
    const response = await axiosClient.get(`/api/v1/rooms/qr-codes/${hotelId}`);
    return response.data;
  } catch (error) {
    throw withStatus(error);
  }
};

export default {
  // Guest APIs
  validateTableToken,
  validateRoomToken,
  getGuestMenu,
  createGuestOrder,
  getGuestOrderStatus,
  callWaiter,
  requestBill,
  // Table APIs
  createTable,
  getTables,
  getTableById,
  updateTable,
  deleteTable,
  batchCreateTables,
  generateTableQR,
  updateTableStatus,
  getTableQRDownload,
  // Room QR APIs
  getRooms,
  generateRoomQR,
  batchGenerateRoomQR,
  toggleRoomQR,
  getRoomQRDownload,
  getAllRoomQRCodes,
};
