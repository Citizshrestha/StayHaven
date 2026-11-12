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

export const getStockItems = (params = {}) => api.get('/stock', { params: withHotelParam(params) }).then((r) => r.data);
export const createStockItem = (data, params = {}) => api.post('/stock', data, { params: withHotelParam(params) }).then((r) => r.data);
export const updateStockItem = (itemId, data, params = {}) => api.put(`/stock/${itemId}`, data, { params: withHotelParam(params) }).then((r) => r.data);
export const deleteStockItem = (itemId, params = {}) => api.delete(`/stock/${itemId}`, { params: withHotelParam(params) }).then((r) => r.data);
export const adjustStockQuantity = (itemId, mode, amount, params = {}) => api.patch(`/stock/${itemId}/adjust`, { mode, amount }, { params: withHotelParam(params) }).then((r) => r.data);
