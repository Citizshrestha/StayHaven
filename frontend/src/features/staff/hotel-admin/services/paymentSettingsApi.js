/**
 * Hotel payment settings: the bank account and the hotel's own payment QRs
 * (eSewa, Khalti, bank / Fonepay) that guests use to pay the hotel directly.
 */
import { createApiClient } from '../../../../core/api/client';
import { getApiUrl } from '../../../../core/utils/apiConfig';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });
const base = (hotelId) => `/hotels/${encodeURIComponent(hotelId)}/payment-settings`;

export const getPaymentSettings = (hotelId) => api.get(base(hotelId));
export const saveBankAccount = (hotelId, account) => api.put(`${base(hotelId)}/bank-account`, account);
// What the hotel's tax invoices print as the seller: { legalName, pan, address, prefix }.
export const saveTaxDetails = (hotelId, details) => api.put(`${base(hotelId)}/tax-invoice`, details);
export const savePaymentQr = (hotelId, provider, { file, payeeName, payeeId }) => {
  const form = new FormData();
  if (file) form.append('image', file, file.name || `${provider}-qr.png`);
  form.append('payeeName', payeeName);
  form.append('payeeId', payeeId || '');
  // The multipart header makes axios drop the JSON default so the browser sets the boundary.
  return api.put(`${base(hotelId)}/qr/${provider}`, form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 });
};
export const deletePaymentQr = (hotelId, provider) => api.delete(`${base(hotelId)}/qr/${provider}`);

// The hotel's own Khalti / eSewa merchant account: guests' online payments go straight into it.
export const connectOnlinePayments = (hotelId, gateway, body) => api.put(`${base(hotelId)}/online/${gateway}`, body, { timeout: 30000 });
export const disconnectOnlinePayments = (hotelId, gateway) => api.delete(`${base(hotelId)}/online/${gateway}`);

// StayHaven's monthly bills to this hotel.
export const getStayHavenBills = (hotelId, params = {}) => api.get(`/hotels/${encodeURIComponent(hotelId)}/stayhaven-bills`, { params });
export const getStayHavenBill = (hotelId, billId) => api.get(`/hotels/${encodeURIComponent(hotelId)}/stayhaven-bills/${encodeURIComponent(billId)}`);
export const reportStayHavenPayment = (hotelId, billId, body) => api.post(`/hotels/${encodeURIComponent(hotelId)}/stayhaven-bills/${encodeURIComponent(billId)}/payment`, body);
