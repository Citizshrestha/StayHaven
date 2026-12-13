import mongoose from 'mongoose';
import { Hotel, DEFAULT_HOUSE_RULES } from '../models/hotel.schema.js';
import cloudinary from '../config/cloudinary.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logAudit } from '../middleware/auditLogger.js';
import { isAllowedImageBuffer, uploadToCloudinary } from '../middleware/upload.js';
import { hotelWriteFilter } from './hotelController.js';
import { notifySuperadmins } from './notificationController.js';
import { notifyHotelTeam } from '../services/hotelTeamNotice.js';
import { RULE_LIMITS, describeRule, ruleForHotel } from '../utils/cancellationPolicy.js';
import {
  PHOTO_MAX_BYTES,
  PHOTOS_MAX,
  PHOTOS_PER_UPLOAD,
  isStockPhoto,
  onlyStockPhotos,
  photoForLog,
} from '../utils/hotelPhotos.js';

// What guests see on a hotel's page: photos, description, category, stars,
// prices, amenities, address, policies and contact details.
// Edited by the hotel's owner and hotel admins (Hotel Listing) and by the
// superadmin (Hotel Management).
//
// Changes go live straight away, except that moving an approved hotel (a new
// address, city or country) or changing its category sends it back to
// StayHaven for review. Superadmin edits never do: they are the review.
// When a superadmin edits a hotel, its owner and hotel admins are told.

export const CATEGORIES = ['Hotel', 'Resort', 'Villa', 'Apartment', 'Guest House', 'Hostel'];
const REVIEW_FIELDS = ['location', 'category'];
const PRICE_MAX = 10_000_000;
const AMENITIES_MAX = 30;

const roleOf = (req) => req.user?.role?.name || req.user?.companyRole;
const isSuperadmin = (req) => roleOf(req) === 'superadmin';

const findEditableHotel = (req, select) => {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  const query = Hotel.findOne({ ...hotelWriteFilter(req, roleOf(req), { allowHotelAdmin: true }), deletedAt: null });
  return select ? query.select(select) : query;
};

const findReadableListingHotel = (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  const role = roleOf(req);
  if (role === 'manager') {
    const assigned = (req.user?.assignedProperties || []).map((p) => String(p?._id || p));
    if (!assigned.includes(String(req.params.id))) return null;
    const filter = { _id: req.params.id, deletedAt: null };
    if (req.user?.company) filter.company = req.user.company;
    return Hotel.findOne(filter);
  }
  return findEditableHotel(req);
};

const notFound = (res) => res.status(404).json({ success: false, message: 'Hotel not found or access denied' });

const cloudinaryReady = () => Boolean(
  process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET,
);

export const listingView = (h) => ({
  _id: h._id,
  name: h.name,
  description: h.description || '',
  category: h.category,
  starRating: h.starRating,
  priceRange: { min: h.priceRange?.min ?? null, max: h.priceRange?.max ?? null },
  location: {
    address: h.location?.address || '',
    city: h.location?.city || '',
    country: h.location?.country || '',
  },
  amenities: h.amenities || [],
  policies: {
    checkIn: h.policies?.checkIn || '',
    checkOut: h.policies?.checkOut || '',
    petPolicy: h.policies?.petPolicy || '',
    refund: ruleForHotel(h),
    houseRules: h.policies?.houseRules ?? DEFAULT_HOUSE_RULES,
  },
  contact: {
    phone: h.contact?.phone || '',
    email: h.contact?.email || '',
    website: h.contact?.website || '',
  },
  images: h.images || [],
  usingStockPhoto: onlyStockPhotos(h.images),
  status: h.status,
  isActive: h.isActive !== false,
  limits: { photosMax: PHOTOS_MAX, photosPerUpload: PHOTOS_PER_UPLOAD, photoMaxBytes: PHOTO_MAX_BYTES },
});

// ---- Text cleaning ---------------------------------------------------------
/* eslint-disable no-control-regex */
const stripTags = (v) => v.replace(/<[^>]*>/g, '').replace(/[<>]/g, '');
const cleanLine = (v) => (typeof v === 'string'
  ? stripTags(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  : null);
const cleanBlock = (v) => (typeof v === 'string'
  ? stripTags(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()
  : null);
/* eslint-enable no-control-regex */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9\s()-]{5,19}$/;
const WEBSITE_RE = /^https?:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i;

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/**
 * Reads the groups present in the request body. Returns { changes, errors }:
 * changes holds the cleaned value of every group sent, errors maps a field
 * path (e.g. "location.city") to a message for the form.
 */
export const readListing = (body, hotel = null) => {
  const changes = {};
  const errors = {};
  const src = isObject(body) ? body : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(src, k);

  if (has('description')) {
    const v = cleanBlock(src.description);
    if (v === null || v.length < 20) errors.description = 'Write at least 20 characters about the hotel';
    else if (v.length > 4000) errors.description = 'Keep the description under 4,000 characters';
    else changes.description = v;
  }

  if (has('category')) {
    if (!CATEGORIES.includes(src.category)) errors.category = 'Choose a property type from the list';
    else changes.category = src.category;
  }

  if (has('starRating')) {
    const n = Number(src.starRating);
    if (!Number.isInteger(n) || n < 1 || n > 5) errors.starRating = 'Choose 1 to 5 stars';
    else changes.starRating = n;
  }

  if (has('priceRange')) {
    const pr = isObject(src.priceRange) ? src.priceRange : {};
    const min = Number(pr.min);
    const maxRaw = pr.max === '' || pr.max === null || pr.max === undefined ? min : Number(pr.max);
    if (!Number.isFinite(min) || min < 1 || min > PRICE_MAX) errors['priceRange.min'] = 'Enter the lowest nightly price, in rupees';
    else if (!Number.isFinite(maxRaw) || maxRaw > PRICE_MAX) errors['priceRange.max'] = 'Enter the highest nightly price, in rupees';
    else if (maxRaw < min) errors['priceRange.max'] = 'The highest price can’t be lower than the lowest';
    else changes.priceRange = { min: Math.round(min * 100) / 100, max: Math.round(maxRaw * 100) / 100 };
  }

  if (has('location')) {
    const loc = isObject(src.location) ? src.location : {};
    const address = cleanLine(loc.address) ?? '';
    const city = cleanLine(loc.city) ?? '';
    const country = cleanLine(loc.country ?? '') ?? '';
    if (address.length < 3 || address.length > 200) errors['location.address'] = 'Enter the street address (3 to 200 characters)';
    if (city.length < 2 || city.length > 80) errors['location.city'] = 'Enter the city';
    if (country.length > 80) errors['location.country'] = 'Keep the country under 80 characters';
    if (!errors['location.address'] && !errors['location.city'] && !errors['location.country']) {
      changes.location = { address, city, country };
    }
  }

  if (has('amenities')) {
    if (!Array.isArray(src.amenities)) {
      errors.amenities = 'Amenities must be a list';
    } else {
      const seen = new Set();
      const list = [];
      for (const item of src.amenities) {
        const v = cleanLine(item);
        if (!v) continue;
        if (v.length > 40) { errors.amenities = 'Keep each amenity under 40 characters'; break; }
        const key = v.toLowerCase();
        if (!seen.has(key)) { seen.add(key); list.push(v); }
      }
      if (!errors.amenities && list.length > AMENITIES_MAX) errors.amenities = `List up to ${AMENITIES_MAX} amenities`;
      if (!errors.amenities) changes.amenities = list;
    }
  }

  if (has('policies')) {
    const p = isObject(src.policies) ? src.policies : {};
    const checkIn = cleanLine(p.checkIn ?? '') ?? '';
    const checkOut = cleanLine(p.checkOut ?? '') ?? '';
    const petPolicy = cleanLine(p.petPolicy ?? '') ?? '';
    const houseRules = cleanBlock(p.houseRules ?? '') ?? '';
    if (!checkIn || checkIn.length > 30) errors['policies.checkIn'] = 'Enter the check-in time, e.g. 2:00 PM';
    if (!checkOut || checkOut.length > 30) errors['policies.checkOut'] = 'Enter the check-out time, e.g. 12:00 PM';
    if (petPolicy.length > 200) errors['policies.petPolicy'] = 'Keep the pet policy under 200 characters';
    if (houseRules.length > 1000) errors['policies.houseRules'] = 'Keep the house rules under 1,000 characters';

    // Refund rule: whole numbers. Left out = keep the hotel's current rule.
    const r = isObject(p.refund) ? p.refund : null;
    let refund = ruleForHotel(hotel);
    if (r) {
      const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
      const full = num(r.fullRefundHours);
      const part = num(r.partRefundHours);
      const pct = num(r.partRefundPercent);
      const { maxHours } = RULE_LIMITS;
      if (!Number.isInteger(full) || full < 0 || full > maxHours) errors['policies.refund.fullRefundHours'] = `Enter whole hours from 0 to ${maxHours}`;
      if (!Number.isInteger(pct) || pct < 0 || pct > 100) errors['policies.refund.partRefundPercent'] = 'Enter a percentage from 0 to 100';
      if (!Number.isInteger(part) || part < 0 || part > maxHours) errors['policies.refund.partRefundHours'] = `Enter whole hours from 0 to ${maxHours}`;
      else if (Number.isInteger(full) && part > full) errors['policies.refund.partRefundHours'] = 'This can’t be more than the full-refund hours';
      refund = { fullRefundHours: full, partRefundHours: part, partRefundPercent: pct };
    }
    if (!Object.keys(errors).some((k) => k.startsWith('policies.'))) {
      changes.policies = { checkIn, checkOut, petPolicy, refund, houseRules };
    }
  }

  if (has('contact')) {
    const c = isObject(src.contact) ? src.contact : {};
    const phone = cleanLine(c.phone ?? '') ?? '';
    const email = (cleanLine(c.email ?? '') ?? '').toLowerCase();
    const website = cleanLine(c.website ?? '') ?? '';
    if (!PHONE_RE.test(phone)) errors['contact.phone'] = 'Enter a phone number guests can call';
    if (email.length > 120 || !EMAIL_RE.test(email)) errors['contact.email'] = 'Enter a valid email address';
    if (website && (website.length > 200 || !WEBSITE_RE.test(website))) errors['contact.website'] = 'Enter a full web address starting with https://';
    if (!Object.keys(errors).some((k) => k.startsWith('contact.'))) {
      changes.contact = { phone, email, website };
    }
  }

  return { changes, errors };
};

const comparable = (hotel, key) => {
  const v = listingView(hotel);
  return JSON.stringify(v[key]);
};

const FIELD_NAMES = {
  description: 'description',
  category: 'property type',
  starRating: 'star rating',
  priceRange: 'prices',
  location: 'address',
  amenities: 'amenities',
  policies: 'policies',
  contact: 'contact details',
};
const listFields = (keys) => {
  const names = keys.map((k) => FIELD_NAMES[k] || k);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};

// @route GET /api/v1/hotels/:id/listing
export const getHotelListing = asyncHandler(async (req, res) => {
  const hotel = await findReadableListingHotel(req)?.lean();
  if (!hotel) return notFound(res);
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: listingView(hotel) });
});

// @route PUT /api/v1/hotels/:id/listing
export const updateHotelListing = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);

  const { changes, errors } = readListing(req.body, hotel);
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: Object.values(errors)[0], errors });
  }

  const changed = Object.keys(changes).filter((key) => JSON.stringify(changes[key]) !== comparable(hotel, key));
  if (!changed.length) {
    return res.json({ success: true, message: 'No changes to save', data: listingView(hotel), sentForReview: false });
  }

  const before = {};
  const after = {};
  for (const key of changed) {
    before[key] = listingView(hotel)[key];
    after[key] = changes[key];
    if (key === 'location') {
      // Keep the map coordinates; only the written address changes here.
      hotel.set('location.address', changes.location.address);
      hotel.set('location.city', changes.location.city);
      hotel.set('location.country', changes.location.country);
    } else if (key === 'policies') {
      // The old free-text field follows the numbers, so anything still
      // reading it says what the system actually refunds.
      hotel.set('policies', { ...changes.policies, cancellationPolicy: describeRule(changes.policies.refund) });
    } else {
      hotel.set(key, changes[key]);
    }
  }

  const bySuperadmin = isSuperadmin(req);
  const sentForReview = !bySuperadmin
    && hotel.status === 'approved'
    && changed.some((key) => REVIEW_FIELDS.includes(key));
  if (sentForReview) hotel.status = 'pending';

  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user._id, bySuperadmin ? 'superadmin_edit_hotel_listing' : 'hotel_listing_update', 'hotel', hotel._id, before, after, req);

  if (sentForReview) {
    await notifySuperadmins({
      type: 'system',
      title: 'Hotel details changed',
      message: `${hotel.name} changed its ${listFields(changed.filter((k) => REVIEW_FIELDS.includes(k)))} and needs review before guests see it again.`,
      priority: 'high',
      actionUrl: '/hotelmanagement',
      senderId: req.user._id,
      payload: { hotelId: String(hotel._id), hotelName: hotel.name },
    });
  }
  if (bySuperadmin) {
    await notifyHotelTeam(hotel, {
      senderId: req.user._id,
      title: 'StayHaven updated your hotel page',
      message: `StayHaven changed the ${listFields(changed)} of ${hotel.name}.`,
    });
  }

  res.json({
    success: true,
    message: sentForReview
      ? 'Saved. Your hotel is hidden from guests until StayHaven reviews the new address or property type.'
      : 'Changes saved. Guests see them now.',
    data: listingView(hotel),
    sentForReview,
  });
});

// ---- Photos ----------------------------------------------------------------

export const cloudinaryPublicId = (url, hotelId) => {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== 'https://res.cloudinary.com') return null;
    const prefix = '/' + process.env.CLOUDINARY_CLOUD_NAME + '/image/upload/';
    if (!parsed.pathname.startsWith(prefix)) return null;
    const id = parsed.pathname.slice(prefix.length).replace(/^v\d+\//, '').replace(/\.[a-z0-9]+$/i, '');
    const folder = `StayHaven/hotels/${hotelId}/photos/`;
    return id.startsWith(folder) && /^[\w-]+$/.test(id.slice(folder.length)) ? id : null;
  } catch { return null; }
};

// Removing a photo from the hotel also removes our copy at Cloudinary. A
// failure here doesn't matter to the hotel, so it is only logged.
const destroyPhotos = async (urls, hotelId) => {
  if (!cloudinaryReady()) return;
  const ids = urls.map((u) => cloudinaryPublicId(u, hotelId)).filter(Boolean);
  await Promise.all(ids.map((id) => cloudinary.uploader.destroy(id).catch(() => {
    console.error('[HotelPhotos] Could not delete photo');
  })));
};

// Saves a new photo list only if nobody else changed it meanwhile.
const swapImages = (hotelId, expected, next) => Hotel.findOneAndUpdate(
  { _id: hotelId, images: expected, deletedAt: null },
  { $set: { images: next } },
  { new: true },
);

// @route POST /api/v1/hotels/:id/photos   (multipart: photos, up to 10)
export const uploadHotelPhotos = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);

  const files = Array.isArray(req.files) ? req.files : [];
  if (!files.length) return res.status(400).json({ success: false, message: 'Choose at least one photo to upload' });
  if (files.length > PHOTOS_PER_UPLOAD) {
    return res.status(400).json({ success: false, message: `Upload up to ${PHOTOS_PER_UPLOAD} photos at a time` });
  }
  // A file that isn't really a photo is skipped; the rest still upload.
  const bad = files.filter((f) => !isAllowedImageBuffer(f.buffer));
  const good = files.filter((f) => isAllowedImageBuffer(f.buffer));
  const badNames = bad.map((f) => f.originalname).filter(Boolean).slice(0, 3).join(', ');
  if (!good.length) {
    return res.status(400).json({ success: false, message: `Use JPEG, PNG or WEBP photos${badNames ? `. Not a photo: ${badNames}` : ''}` });
  }

  const current = onlyStockPhotos(hotel.images) ? 0 : hotel.images.length;
  if (current + good.length > PHOTOS_MAX) {
    const room = Math.max(0, PHOTOS_MAX - current);
    return res.status(400).json({
      success: false,
      message: room
        ? `A hotel can have up to ${PHOTOS_MAX} photos. You have ${current}, so you can add ${room} more.`
        : `A hotel can have up to ${PHOTOS_MAX} photos. Remove some before adding new ones.`,
    });
  }
  if (!cloudinaryReady()) {
    return res.status(503).json({ success: false, message: 'Photo uploads are not set up on the server yet' });
  }

  const urls = [];
  let failed = 0;
  for (const file of good) {
    try {
      const result = await uploadToCloudinary(file.buffer, {
        folder: `StayHaven/hotels/${hotel._id}/photos`,
        // Keep the photo's shape; cap the size so pages stay fast.
        transformation: [
          { width: 2000, height: 2000, crop: 'limit' },
          { quality: 'auto', fetch_format: 'auto' },
        ],
      });
      if (result?.secure_url) urls.push(result.secure_url);
      else failed += 1;
    } catch (err) {
      failed += 1;
      console.error('[HotelPhotos] upload failed:', err?.message || err);
    }
  }
  if (!urls.length) {
    return res.status(502).json({ success: false, message: 'Could not upload the photos. Please try again.' });
  }

  // Add to the list as it is now; retry once if it changed during the upload.
  let saved = null;
  let base = [...(hotel.images || [])];
  for (let attempt = 0; attempt < 2 && !saved; attempt += 1) {
    const next = onlyStockPhotos(base) ? urls : [...base, ...urls];
    if (next.length > PHOTOS_MAX) break;
    saved = await swapImages(hotel._id, base, next);
    if (!saved) base = (await Hotel.findById(hotel._id).select('images').lean())?.images || [];
  }
  if (!saved) {
    await destroyPhotos(urls, hotel._id);
    return res.status(409).json({ success: false, message: 'The photos changed while uploading. Reload and try again.' });
  }

  const replacedStock = onlyStockPhotos(base);
  await logAudit(req.user._id, isSuperadmin(req) ? 'superadmin_add_hotel_photos' : 'hotel_photos_add', 'hotel', hotel._id,
    { count: base.length }, { added: urls, replacedPlaceholder: replacedStock }, req);
  if (isSuperadmin(req)) {
    await notifyHotelTeam(saved, {
      senderId: req.user._id,
      title: 'StayHaven updated your hotel photos',
      message: `StayHaven added ${urls.length} photo${urls.length === 1 ? '' : 's'} to ${saved.name}.`,
    });
  }

  const added = `${urls.length} photo${urls.length === 1 ? '' : 's'} added`;
  const notes = [];
  if (failed) notes.push(`${failed} could not be uploaded. Try ${failed === 1 ? 'it' : 'those'} again`);
  if (bad.length) notes.push(`Skipped ${badNames || `${bad.length} file${bad.length === 1 ? '' : 's'}`}: not a JPEG, PNG or WEBP photo`);
  res.status(201).json({
    success: true,
    message: notes.length ? `${added}. ${notes.join('. ')}.` : `${added}. Guests see them now.`,
    data: listingView(saved),
    failed: failed + bad.length,
  });
});

// @route PUT /api/v1/hotels/:id/photos   { order: [indexes into the current list], count }
// Reorders and removes photos in one step: the first one is the cover photo.
// `count` is how many photos the editor saw, so a list that changed meanwhile
// (another tab, a teammate) is refused instead of removing the wrong photo.
export const arrangeHotelPhotos = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);

  const { order, count } = req.body || {};
  const images = [...(hotel.images || [])];
  if (!Array.isArray(order) || !Number.isInteger(count)) {
    return res.status(400).json({ success: false, message: 'Send the new photo order' });
  }
  if (count !== images.length) {
    return res.status(409).json({ success: false, code: 'PHOTOS_CHANGED', message: 'The photos were changed somewhere else. Reload to see the latest.' });
  }
  const valid = order.every((i) => Number.isInteger(i) && i >= 0 && i < images.length) && new Set(order).size === order.length;
  if (!valid) return res.status(400).json({ success: false, message: 'The photo order is not valid' });
  if (!order.length) {
    return res.status(400).json({ success: false, message: 'A hotel needs at least one photo. Upload another before removing this one.' });
  }

  const next = order.map((i) => images[i]);
  const removed = images.filter((_, i) => !order.includes(i));
  if (JSON.stringify(next) === JSON.stringify(images)) {
    return res.json({ success: true, message: 'No changes to save', data: listingView(hotel) });
  }

  const saved = await swapImages(hotel._id, images, next);
  if (!saved) {
    return res.status(409).json({ success: false, code: 'PHOTOS_CHANGED', message: 'The photos were changed somewhere else. Reload to see the latest.' });
  }
  await destroyPhotos(removed.filter((u) => !isStockPhoto(u)), hotel._id);

  const coverChanged = next[0] !== images[0];
  await logAudit(req.user._id, isSuperadmin(req) ? 'superadmin_arrange_hotel_photos' : 'hotel_photos_arrange', 'hotel', hotel._id,
    { images: images.map(photoForLog) }, { images: next.map(photoForLog), removed: removed.map(photoForLog) }, req);
  if (isSuperadmin(req)) {
    const what = removed.length
      ? `removed ${removed.length} photo${removed.length === 1 ? '' : 's'} from`
      : coverChanged ? 'changed the cover photo of' : 'reordered the photos of';
    await notifyHotelTeam(saved, {
      senderId: req.user._id,
      title: 'StayHaven updated your hotel photos',
      message: `StayHaven ${what} ${saved.name}.`,
    });
  }

  res.json({
    success: true,
    message: removed.length
      ? `${removed.length === 1 ? 'Photo' : `${removed.length} photos`} removed`
      : coverChanged ? 'Cover photo changed' : 'Photo order saved',
    data: listingView(saved),
  });
});
