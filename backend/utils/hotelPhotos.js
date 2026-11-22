// Hotel photos shown to guests (hotel page gallery, search cards).

// Placeholder used when a hotel is created without photos: a hotel must have
// at least one. The first real upload replaces it.
export const STOCK_HOTEL_PHOTO = 'https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=1200&q=80';

export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTOS_PER_UPLOAD = 10;
export const PHOTOS_MAX = 20;

export const isStockPhoto = (url) => url === STOCK_HOTEL_PHOTO;

/** True when the hotel only has the placeholder (or nothing at all). */
export const onlyStockPhotos = (images) => !Array.isArray(images) || images.length === 0 || images.every(isStockPhoto);

/** A photo address that is safe to store: an https URL or a site-relative path. */
export const isStorablePhotoUrl = (value) => typeof value === 'string'
  && value.length <= 600
  && (/^https:\/\/[^\s"'<>]+$/i.test(value) || /^\/[^\s"'<>]+$/.test(value));

/** Short form for audit logs: base64 images stored by older versions are cut down. */
export const photoForLog = (url) => (typeof url === 'string' && url.length > 160 ? `${url.slice(0, 60)}… (${url.length} chars)` : url);
