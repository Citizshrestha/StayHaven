import { createApiClient } from '../../../../core/api/client';
import { getApiUrl } from '../../../../core/utils/apiConfig';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });

export const getStockItems = (params = {}) => api.get('/stock', { params }).then((r) => r.data);
export const createStockItem = (data) => api.post('/stock', data).then((r) => r.data);
export const updateStockItem = (itemId, data) => api.put(`/stock/${itemId}`, data).then((r) => r.data);
export const deleteStockItem = (itemId) => api.delete(`/stock/${itemId}`).then((r) => r.data);
export const adjustStockQuantity = (itemId, mode, amount) => api.patch(`/stock/${itemId}/adjust`, { mode, amount }).then((r) => r.data);
