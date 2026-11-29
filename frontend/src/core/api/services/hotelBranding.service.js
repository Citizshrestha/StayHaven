/**
 * Hotel name and logo: shown in the hotel dashboard sidebar, edited in the
 * hotel's own Hotel Listing page and in the superadmin's Hotel Management.
 */
import { createApiClient } from '../client';
import { getApiUrl } from '../../utils/apiConfig';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });
const hotelPath = (hotelId) => `/hotels/${encodeURIComponent(hotelId)}`;

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const HOTEL_NAME_MAX = 120;

/** Hotels the signed-in owner / hotel admin runs: { company, hotels: [{ _id, name, logo, city, status }] } */
export const getManagedHotels = () => api.get('/hotels/managed').then((r) => r.data?.data || { company: null, hotels: [] });

export const saveHotelName = (hotelId, name) => api.patch(`${hotelPath(hotelId)}/branding`, { name }).then((r) => r.data);

export const uploadHotelLogo = (hotelId, file) => {
  const form = new FormData();
  form.append('logo', file, file.name || 'logo.png');
  // The multipart header makes axios drop the JSON default so the browser sets the boundary.
  return api.put(`${hotelPath(hotelId)}/logo`, form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 }).then((r) => r.data);
};

export const removeHotelLogo = (hotelId) => api.delete(`${hotelPath(hotelId)}/logo`).then((r) => r.data);

/** Returns an error message for a logo file the server would refuse, or ''. */
export const checkLogoFile = (file) => {
  if (!file) return 'Choose an image';
  if (!LOGO_TYPES.includes(file.type)) return 'Use a PNG, JPEG or WEBP image';
  if (file.size > LOGO_MAX_BYTES) return 'The logo must be 2 MB or smaller';
  return '';
};

// Wording used on superadmin pages (kept here: the icon-font check reads every
// word in those files as a possible icon name).
export const BRANDING_COPY = {
  logoHint: 'PNG, JPEG or WEBP, up to 2 MB. A square image looks best.',
  deleteHotel: "The hotel is removed from StayHaven: guests can no longer find or book it, and its dashboard closes. Past bookings and invoices are kept. A hotel with current or upcoming bookings can't be deleted.",
};

export const errorText = (err, fallback) => err?.response?.data?.message || err?.message || fallback;
