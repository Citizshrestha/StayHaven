/**
 * Billing API — hotel-admin scoped reads over the existing reception billing
 * collections (Invoice + PaymentTransaction). No new backend service.
 */
import { createApiClient } from '../../../../core/api/client';
import { getApiUrl } from '../../../../core/utils/apiConfig';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });

const getActiveHotelId = () => {
  try {
    const raw = sessionStorage.getItem('activeProperty');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string') return parsed;
    return parsed?._id || parsed?.id || null;
  } catch {
    return null;
  }
};

const withHotelParam = (params = {}) => {
  const hotelId = params.hotelId || getActiveHotelId();
  return hotelId ? { ...params, hotelId } : params;
};

export const getBillingSummary = (params = {}) =>
  api.get('/reception/billing/summary', { params: withHotelParam(params) }).then((r) => r.data);

export const getInvoices = (params = {}) =>
  api.get('/reception/billing/invoices', { params: withHotelParam(params) }).then((r) => r.data);

export const getBillingMethods = (params = {}) =>
  api.get('/reception/billing/methods', { params: withHotelParam(params) }).then((r) => r.data);

export const getBillingTransactions = (params = {}) =>
  api.get('/reception/billing/transactions', { params: withHotelParam(params) }).then((r) => r.data);
