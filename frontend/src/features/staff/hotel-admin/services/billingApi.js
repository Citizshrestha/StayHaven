/**
 * Billing API — hotel-admin scoped reads over the existing reception billing
 * collections (Invoice + PaymentTransaction). No new backend service.
 */
import { createApiClient } from '../../../../core/api/client';
import { getApiUrl } from '../../../../core/utils/apiConfig';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });

export const getBillingSummary = (params = {}) =>
  api.get('/reception/billing/summary', { params }).then((r) => r.data);

export const getInvoices = (params = {}) =>
  api.get('/reception/billing/invoices', { params }).then((r) => r.data);

export const getBillingMethods = (params = {}) =>
  api.get('/reception/billing/methods', { params }).then((r) => r.data);

export const getBillingTransactions = (params = {}) =>
  api.get('/reception/billing/transactions', { params }).then((r) => r.data);
