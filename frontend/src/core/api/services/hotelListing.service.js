/**
 * What guests see on a hotel's page: details and photos. Edited by the hotel's
 * owner and hotel admins (Hotel Listing) and by the superadmin (Hotel Management).
 */
import { createApiClient } from '../client';
import { getApiUrl } from '../../utils/apiConfig';

const api = createApiClient({ baseURL: getApiUrl(), authScope: 'staff' });
const hotelPath = (hotelId) => `/hotels/${encodeURIComponent(hotelId)}`;

export const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTOS_PER_UPLOAD = 10;
export const PHOTOS_MAX = 20;
export const CATEGORIES = ['Hotel', 'Resort', 'Villa', 'Apartment', 'Guest House', 'Hostel'];
export const COMMON_AMENITIES = ['WiFi', 'Parking', 'Restaurant', 'Bar', 'Pool', 'Gym', 'Spa', 'Room service', 'Airport shuttle', 'Air conditioning', 'Laundry', 'Garden'];

export const getHotelListing = (hotelId) => api.get(`${hotelPath(hotelId)}/listing`).then((r) => r.data?.data);

export const saveHotelListing = (hotelId, changes) => api.put(`${hotelPath(hotelId)}/listing`, changes).then((r) => r.data);

export const uploadHotelPhotos = (hotelId, files, onProgress) => {
  const form = new FormData();
  files.forEach((file) => form.append('photos', file, file.name || 'photo.jpg'));
  return api.post(`${hotelPath(hotelId)}/photos`, form, {
    // The multipart header makes axios drop the JSON default so the browser sets the boundary.
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 180000,
    onUploadProgress: onProgress
      ? (e) => { if (e.total) onProgress(Math.round((e.loaded / e.total) * 100)); }
      : undefined,
  }).then((r) => r.data);
};

/** order: indexes into the current photo list (first = cover); count: how many photos the editor saw. */
export const arrangeHotelPhotos = (hotelId, order, count) => api.put(`${hotelPath(hotelId)}/photos`, { order, count }).then((r) => r.data);

/** Splits picked files into ones the server accepts and a note about the rest. */
export const checkPhotoFiles = (fileList, room) => {
  const files = Array.from(fileList || []);
  const wrongType = files.filter((f) => !PHOTO_TYPES.includes(f.type));
  const tooBig = files.filter((f) => PHOTO_TYPES.includes(f.type) && f.size > PHOTO_MAX_BYTES);
  let ok = files.filter((f) => PHOTO_TYPES.includes(f.type) && f.size <= PHOTO_MAX_BYTES);
  const problems = [];
  if (wrongType.length) problems.push(`${wrongType.length} not a JPEG, PNG or WEBP photo`);
  if (tooBig.length) problems.push(`${tooBig.length} over 5 MB`);
  const limit = Math.min(room, PHOTOS_PER_UPLOAD);
  if (ok.length > limit) {
    problems.push(room <= 0
      ? `a hotel can have up to ${PHOTOS_MAX} photos`
      : `only ${limit} more can be added ${limit < room ? 'at a time' : 'now'}`);
    ok = ok.slice(0, Math.max(0, limit));
  }
  return { files: ok, note: problems.length ? `Skipped: ${problems.join("; ")}.` : "" };
};

// Wording used on superadmin pages (kept here: the icon-font check reads every
// word in those files as a possible icon name).
export const LISTING_COPY = {
  photosLive: 'Photo changes save straight away and guests see them at once. The first photo is the cover.',
  photosLater: 'These photos upload when you create the hotel. The first one is the cover.',
  photosSavedLater: (n) => `Hotel created, but ${n} photo${n === 1 ? '' : 's'} did not upload. Add them from Edit Hotel.`,
};

export const errorText = (err, fallback) => err?.response?.data?.message || err?.message || fallback;
export const fieldErrors = (err) => err?.response?.data?.errors || {};
