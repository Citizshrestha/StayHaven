/**
 * Billing API — hotel-admin scoped reads over the existing reception billing
 * collections (Invoice + PaymentTransaction). No new backend service.
 */
import { createApiClient } from '../../../../core/api/client';
import { getApiUrl } from '../../../../core/utils/apiConfig';
import { getActiveHotelId } from '../../../../core/utils/authSession';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });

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

// Refunds the hotel owes guests: the guest paid the hotel, so the hotel sends it back.
export const getHotelRefunds = (params = {}) =>
  api.get('/reception/refunds', { params: withHotelParam(params) }).then((r) => r.data);

export const markHotelRefundReturned = (id, body, params = {}) =>
  api.post(`/reception/refunds/${encodeURIComponent(id)}/returned`, body, { params: withHotelParam(params) }).then((r) => r.data);
