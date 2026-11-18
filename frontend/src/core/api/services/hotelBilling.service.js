import axiosClient from '../client';

// Superadmin: StayHaven's monthly bills to hotels.
const ADMIN = '/api/v1/superadmin/hotel-bills';
const data = (response) => response.data;

export const listHotelBills = (params = {}) => axiosClient.get(ADMIN, { params }).then(data);
export const getHotelBill = (id) => axiosClient.get(`${ADMIN}/${encodeURIComponent(id)}`).then(data);
export const getHotelBillingSettings = () => axiosClient.get(`${ADMIN}/settings`).then(data);
export const saveHotelBillingSettings = (body) => axiosClient.put(`${ADMIN}/settings`, body).then(data);
export const listHotelListingFees = (params = {}) => axiosClient.get(`${ADMIN}/hotels`, { params }).then(data);
export const setHotelListingFee = (hotelId, listingFee) => axiosClient.put(`${ADMIN}/hotels/${encodeURIComponent(hotelId)}/listing-fee`, { listingFee }).then(data);
export const generateHotelBills = (period) => axiosClient.post(`${ADMIN}/generate`, { period }, { timeout: 120000 }).then(data);
export const confirmHotelBill = (id, body = {}) => axiosClient.post(`${ADMIN}/${encodeURIComponent(id)}/confirm`, body).then(data);
export const rejectHotelBillPayment = (id, reason) => axiosClient.post(`${ADMIN}/${encodeURIComponent(id)}/reject`, { reason }).then(data);
export const voidHotelBill = (id, reason) => axiosClient.post(`${ADMIN}/${encodeURIComponent(id)}/void`, { reason }).then(data);
export const resendHotelBill = (id) => axiosClient.post(`${ADMIN}/${encodeURIComponent(id)}/resend`, {}, { timeout: 60000 }).then(data);
export const recalculateHotelBill = (id) => axiosClient.post(`${ADMIN}/${encodeURIComponent(id)}/recalculate`).then(data);
