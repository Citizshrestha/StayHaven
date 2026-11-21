import mongoose from 'mongoose';
import { Hotel } from '../models/hotel.schema.js';
import { Company } from '../models/company.schema.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logAudit } from '../middleware/auditLogger.js';
import { isAllowedImageBuffer, uploadToCloudinary } from '../middleware/upload.js';
import { hotelWriteFilter } from './hotelController.js';

// The hotel's name and logo, as shown in the hotel dashboard sidebar.
// Edited by the hotel's owner or hotel admin (Hotel Settings) and by the
// superadmin (Hotel Management).

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const NAME_MIN = 2;
const NAME_MAX = 120;

const roleOf = (req) => req.user?.role?.name || req.user?.companyRole;
const idOf = (v) => (v && typeof v === 'object' ? String(v._id || v) : v ? String(v) : null);

const brandView = (h) => ({
  _id: h._id,
  name: h.name,
  logo: h.logo || '',
  city: h.location?.city || '',
  status: h.status,
});

const findEditableHotel = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  return Hotel.findOne({ ...hotelWriteFilter(req, roleOf(req), { allowHotelAdmin: true }), deletedAt: null })
    .select('name logo location status company');
};

const notFound = (res) => res.status(404).json({ success: false, message: 'Hotel not found or access denied' });

const cloudinaryReady = () => Boolean(
  process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET,
);

// Strip tags, stray angle brackets and control characters; collapse inner whitespace.
// eslint-disable-next-line no-control-regex
const cleanName = (v) => (typeof v === 'string' ? v.replace(/<[^>]*>/g, '').replace(/[<>]/g, '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim() : '');

// @route GET /api/v1/hotels/managed
// The hotels the signed-in hotel team member runs. Owners see every hotel of
// their company; hotel admins and managers see the hotels assigned to them.
export const getManagedHotels = asyncHandler(async (req, res) => {
  const user = req.user;
  const role = roleOf(req);
  const company = idOf(user?.company);
  let filter;
  if (role === 'owner') {
    filter = company ? { $or: [{ company }, { owner: user._id }] } : { owner: user._id };
  } else {
    const assigned = (user?.assignedProperties || []).map(idOf).filter((id) => mongoose.isValidObjectId(id));
    filter = { _id: { $in: assigned }, ...(company ? { company } : {}) };
  }
  const [hotels, companyDoc] = await Promise.all([
    Hotel.find({ ...filter, deletedAt: null }).select('name logo location.city status').sort('createdAt').limit(50).lean(),
    company && mongoose.isValidObjectId(company) ? Company.findById(company).select('name').lean() : null,
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    data: {
      company: companyDoc ? { _id: companyDoc._id, name: companyDoc.name } : null,
      hotels: hotels.map(brandView),
    },
  });
});

// @route PATCH /api/v1/hotels/:id/branding   { name }
export const updateHotelBranding = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const name = cleanName(req.body?.name);
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return res.status(400).json({ success: false, message: `Hotel name must be ${NAME_MIN} to ${NAME_MAX} characters` });
  }
  const before = { name: hotel.name };
  if (name !== hotel.name) {
    hotel.name = name;
    await hotel.save({ validateModifiedOnly: true });
    await logAudit(req.user._id, 'hotel_branding_update', 'hotel', hotel._id, before, { name }, req);
  }
  res.json({ success: true, message: 'Hotel name saved', data: brandView(hotel) });
});

// @route PUT /api/v1/hotels/:id/logo   (multipart: logo)
export const uploadHotelLogo = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const buffer = req.file?.buffer;
  if (!buffer) return res.status(400).json({ success: false, message: 'Choose a logo image to upload' });
  if (!isAllowedImageBuffer(buffer)) {
    return res.status(400).json({ success: false, message: 'The logo must be a PNG, JPEG or WEBP image' });
  }
  if (!cloudinaryReady()) {
    return res.status(503).json({ success: false, message: 'Logo uploads are not set up on the server yet' });
  }
  let result;
  try {
    result = await uploadToCloudinary(buffer, {
      folder: `StayHaven/hotels/${hotel._id}`,
      publicId: 'logo',
      // Keep the logo's shape (no cropping) and cap its size.
      transformation: [
        { width: 512, height: 512, crop: 'limit' },
        { quality: 'auto', fetch_format: 'auto' },
      ],
    });
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ success: false, message: err.message });
    console.error('[HotelLogo] upload failed:', err?.message || err);
    return res.status(502).json({ success: false, message: 'Could not upload the logo. Please try again.' });
  }
  const url = result?.secure_url;
  if (!url) return res.status(502).json({ success: false, message: 'Could not upload the logo. Please try again.' });
  const before = { logo: hotel.logo || '' };
  // Cloudinary's URL carries a version number, so a new logo gets a new URL.
  hotel.logo = url;
  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user._id, 'hotel_logo_update', 'hotel', hotel._id, before, { logo: url }, req);
  res.json({ success: true, message: 'Logo saved', data: brandView(hotel) });
});

// @route DELETE /api/v1/hotels/:id/logo
export const removeHotelLogo = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  if (hotel.logo) {
    const before = { logo: hotel.logo };
    hotel.logo = '';
    await hotel.save({ validateModifiedOnly: true });
    await logAudit(req.user._id, 'hotel_logo_remove', 'hotel', hotel._id, before, { logo: '' }, req);
  }
  res.json({ success: true, message: 'Logo removed', data: brandView(hotel) });
});
