import axiosClient from "../client";

// Housekeeping and maintenance phone screens, plus the hotel admin's
// Maintenance page. All calls are scoped to the active hotel.
const BASE = "/api/v1/reception";

const activeHotelId = () => {
  try {
    const raw = sessionStorage.getItem("activeProperty");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed === "string" ? parsed : parsed?._id || null;
  } catch {
    return null;
  }
};
const withHotel = (params = {}) => {
  const hotelId = activeHotelId();
  return hotelId ? { ...params, hotelId } : params;
};
const withHotelBody = (body = {}) => {
  const hotelId = activeHotelId();
  return hotelId ? { ...body, hotelId } : body;
};
const data = (r) => r.data;

/* Housekeeping */
export const getHousekeepingWork = () => axiosClient.get(`${BASE}/field/housekeeping`, { params: withHotel() }).then(data);
export const startCleaning = (id) => axiosClient.post(`${BASE}/field/housekeeping/${id}/start`, withHotelBody()).then(data);
export const finishCleaning = (id, note) => axiosClient.post(`${BASE}/field/housekeeping/${id}/done`, withHotelBody(note ? { note } : {})).then(data);
export const releaseCleaning = (id) => axiosClient.post(`${BASE}/field/housekeeping/${id}/release`, withHotelBody()).then(data);
export const saveCleaningNote = (id, note) => axiosClient.patch(`${BASE}/field/housekeeping/${id}/note`, withHotelBody({ note })).then(data);

/* Maintenance (staff) */
export const getMaintenanceWork = () => axiosClient.get(`${BASE}/field/maintenance`, { params: withHotel() }).then(data);
export const startJob = (id) => axiosClient.post(`${BASE}/maintenance/${id}/start`, withHotelBody()).then(data);
export const pauseJob = (id, reason) => axiosClient.post(`${BASE}/maintenance/${id}/pause`, withHotelBody({ reason })).then(data);
export const completeJob = (id, details) => axiosClient.post(`${BASE}/maintenance/${id}/complete`, withHotelBody(details)).then(data);
export const updateJobChecklist = (id, checklist) => axiosClient.patch(`${BASE}/maintenance/${id}`, withHotelBody({ checklist })).then(data);
export const roomBackInService = (roomId) => axiosClient.post(`${BASE}/field/rooms/${roomId}/ready`, withHotelBody()).then(data);

/* Guest requests */
export const acceptRequest = (id) => axiosClient.post(`${BASE}/field/requests/${id}/accept`, withHotelBody()).then(data);
export const finishRequest = (id) => axiosClient.post(`${BASE}/field/requests/${id}/done`, withHotelBody()).then(data);

/* Report a problem */
export const getFieldRooms = () => axiosClient.get(`${BASE}/field/rooms`, { params: withHotel() }).then(data);
export const reportProblem = (payload) => axiosClient.post(`${BASE}/field/issues`, withHotelBody(payload)).then(data);

/* Maintenance (managers) */
export const listJobs = (params = {}) => axiosClient.get(`${BASE}/maintenance`, { params: withHotel(params) }).then(data);
export const createJob = (payload) => axiosClient.post(`${BASE}/maintenance`, withHotelBody(payload)).then(data);
export const updateJob = (id, payload) => axiosClient.patch(`${BASE}/maintenance/${id}`, withHotelBody(payload)).then(data);
export const cancelJob = (id, reason) => axiosClient.post(`${BASE}/maintenance/${id}/cancel`, withHotelBody({ reason })).then(data);

/** The server's message, or a plain fallback. */
export const errorText = (err, fallback = "Something went wrong. Try again.") => {
  if (!err?.response) return "No connection. Check your internet and try again.";
  return err.response.data?.message || fallback;
};
