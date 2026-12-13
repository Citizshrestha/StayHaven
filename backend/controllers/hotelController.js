import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { getAccessTokenSecret } from "../utils/tokenUtils.js";
import { isAccessTokenRevoked } from "../utils/tokenRevocation.js";
import { Hotel, DEFAULT_HOUSE_RULES } from "../models/hotel.schema.js";
import { describeRule, ruleForHotel } from "../utils/cancellationPolicy.js";
import { getBookingTaxRate } from '../services/bookingTax.js';
import { Room } from "../models/room.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Review } from "../models/review.model.js";
import { User } from "../models/user.schema.js";
import { Company } from "../models/company.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { notifySuperadmins } from "./notificationController.js";
import { notifyHotelTeam } from "../services/hotelTeamNotice.js";
import { isStorablePhotoUrl } from "../utils/hotelPhotos.js";
import { sendEmail } from "../config/nodemailer.js";
import { createLogger } from "../utils/logger.js";
import { searchRegex, parsePaging } from "../utils/searchQuery.js";
import { activeReservationFilter } from "../services/bookingAvailability.js";
import { escapeHtml } from "../utils/html.js";
import { logAudit } from "../middleware/auditLogger.js";
import { HotelPaymentQr } from "../models/hotelPaymentQr.schema.js";
import { acceptsDirectPayment, bankAccountReady, cleanBankAccount, QR_PROVIDERS, QR_PROVIDER_LABELS } from "../utils/hotelPayments.js";

const logger = createLogger('HotelController');

const optionalObjectIdFields = ['propertyManager'];
const ALLOWED_HOTEL_UPDATE_FIELDS = [
  'name',
  'description',
  'location',
  'category',
  'starRating',
  'priceRange',
  'images',
  'amenities',
  'policies',
  'contact',
  'propertyManager',
  'bankTransferAccount',
  'restaurantBilling',
];

const sanitizeHotelUpdateFields = (fields) => {
  const source = fields && typeof fields === 'object' ? fields : {};
  const sanitized = {};

  for (const key of ALLOWED_HOTEL_UPDATE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      sanitized[key] = source[key];
    }
  }

  optionalObjectIdFields.forEach((field) => {
    if (sanitized[field] === '') {
      delete sanitized[field];
    }
  });

  return sanitized;
};

// @desc    Create a new hotel
// @route   POST /api/hotels
// @access  Private (Hotel Owner)
export const createHotel = asyncHandler(async (req, res) => {
  const {
    name,
    description,
    location,
    category,
    starRating,
    priceRange,
    images,
    amenities,
    policies,
    contact,
  } = req.body;

  // Validate required fields
  if (!name || !description || !location || !category || !starRating || !priceRange || !images || !contact) {
    return res.status(400).json({
      success: false,
      message: "Please provide all required fields",
    });
  }

  // Check if hotel name already exists for this owner
  const existingHotel = await Hotel.findOne({
    name,
    owner: req.user._id
  });

  if (existingHotel) {
    return res.status(400).json({
      success: false,
      message: "You already have a hotel with this name",
    });
  }

  // Get company
  const company = await Company.findOne({ owner: req.user._id });
  if (!company) {
    return res.status(400).json({
      success: false,
      message: "Please create a company profile first",
    });
  }

  // Create hotel
  const hotel = await Hotel.create({
    name,
    description,
    location,
    category,
    starRating,
    priceRange,
    images,
    amenities: amenities || [],
    policies: policies || {},
    contact,
    owner: req.user._id,
    company: company._id,
    status: 'pending', // Requires admin approval
  });

  // Update company stats
  await Company.findByIdAndUpdate(company._id, {
    $inc: { totalProperties: 1 }
  });

  // Platform-level event: superadmins verify new hotels, so push it to them live.
  await notifySuperadmins({
    type: "system",
    title: "New hotel awaiting verification",
    message: `${hotel.name} was submitted by ${req.user.fullname || "an owner"} and needs approval.`,
    priority: "high",
    actionUrl: "/hotelmanagement",
    senderId: req.user._id,
    payload: { hotelId: hotel._id.toString(), hotelName: hotel.name },
  });

  res.status(201).json({
    success: true,
    message: "Hotel created successfully. Pending admin approval.",
    hotel,
  });
});

// ---------------------------------------------------------------------------
// PUBLIC (unauthenticated) hotel reads.
// These responses go to anyone on the internet, so they use an explicit
// field allow-list by exclusion of everything operational/private: owner and
// company ids + PII, payout bank details, restaurant billing config, revenue
// counters, and room QR tokens (a room QR token grants in-room guest access).
// ---------------------------------------------------------------------------
export const PUBLIC_HOTEL_EXCLUDE = '-owner -company -propertyManager -bankTransferAccount -paymentQrProviders -restaurantBilling -totalRevenue -totalBookings -totalRooms -availableRooms -__v';
const PUBLIC_ROOM_EXCLUDE = '-uniqueToken -qrCodeData -qrCodeImage -QR -isQrActive -reservationVersion -company -lastCleaned -status -__v';
const PUBLIC_SORTS = new Map([
  ['-rating', { rating: -1, _id: 1 }], ['rating', { rating: 1, _id: 1 }],
  ['-createdAt', { createdAt: -1, _id: 1 }], ['createdAt', { createdAt: 1, _id: 1 }],
  ['name', { name: 1, _id: 1 }], ['-name', { name: -1, _id: 1 }],
  ['-starRating', { starRating: -1, _id: 1 }], ['starRating', { starRating: 1, _id: 1 }],
  ['priceRange.min', { 'priceRange.min': 1, _id: 1 }], ['-priceRange.min', { 'priceRange.min': -1, _id: 1 }],
  ['price', { 'priceRange.min': 1, _id: 1 }], ['-price', { 'priceRange.min': -1, _id: 1 }],
]);
const finiteNumber = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const parseStayDates = (checkIn, checkOut) => {
  const start = new Date(checkIn);
  const end = new Date(checkOut);
  if (typeof checkIn !== 'string' || typeof checkOut !== 'string' ||
      Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) return null;
  return { start, end };
};

// IDs of rooms (from `roomIds`) that already have a live reservation overlapping the stay.
// A signed-in guest's own unpaid Khalti / eSewa hold is not counted: they can
// start over, and the new checkout releases it (see releaseOwnWalletHolds).
const bookedRoomIdSet = async (roomIds, start, end, viewerId = null) => {
  if (!roomIds.length) return new Set();
  const filter = {
    room: { $in: roomIds },
    checkIn: { $lt: end },
    checkOut: { $gt: start },
    ...activeReservationFilter(),
  };
  if (viewerId) {
    filter.$nor = [{ user: viewerId, status: 'Pending', paymentStatus: 'unpaid', paymentMethod: { $in: ['khalti', 'esewa'] } }];
  }
  const booked = await Booking.distinct('room', filter);
  return new Set(booked.map(String));
};

// Who is looking, if they sent a valid sign-in. Only used to stop a guest's own
// unpaid checkout hiding a room from them; never for access decisions.
const optionalViewerId = async (req) => {
  const header = req.headers?.authorization;
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : req.cookies?.accessToken;
  const secret = getAccessTokenSecret();
  if (!token || !secret) return null;
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (decoded?.type !== 'access' || !mongoose.isValidObjectId(String(decoded.id))) return null;
    if (await isAccessTokenRevoked(token)) return null;
    return new mongoose.Types.ObjectId(String(decoded.id));
  } catch {
    return null;
  }
};

// @desc    Get all hotels (with filters)
// @route   GET /api/hotels
// @access  Public
export const getAllHotels = asyncHandler(async (req, res) => {
  const { city, category, starRating, minRating, maxRating, minPrice, maxPrice, amenities, search,
    sort, destination, checkIn, checkOut } = req.query;
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 12, maxLimit: 50 });

  // Only approved + active hotels are ever public.
  const query = { status: 'approved', isActive: true };

  const cityRegex = searchRegex(destination) || searchRegex(city);
  if (cityRegex) query['location.city'] = cityRegex;

  if (typeof category === 'string' && category.trim()) query.category = category.trim();

  const stars = finiteNumber(starRating);
  if (stars !== null) query.starRating = Math.trunc(stars);

  const ratingFilter = {};
  const minR = finiteNumber(minRating);
  const maxR = finiteNumber(maxRating);
  if (minR !== null) ratingFilter.$gte = minR;
  if (maxR !== null) ratingFilter.$lte = maxR;
  if (Object.keys(ratingFilter).length) query.rating = ratingFilter;

  // Price filtering: match hotels whose price range overlaps the requested range.
  const minP = finiteNumber(minPrice);
  const maxP = finiteNumber(maxPrice);
  if (minP !== null) query['priceRange.max'] = { $gte: minP };
  if (maxP !== null) query['priceRange.min'] = { $lte: maxP };

  const amenityList = (Array.isArray(amenities) ? amenities : typeof amenities === 'string' ? amenities.split(',') : [])
    .filter((a) => typeof a === 'string').map((a) => a.trim()).filter(Boolean).slice(0, 30);
  if (amenityList.length) query.amenities = { $all: amenityList };

  const textRegex = searchRegex(search);
  if (textRegex) {
    query.$or = [
      { name: textRegex }, { description: textRegex }, { 'location.city': textRegex },
      { 'location.country': textRegex }, { 'location.address': textRegex },
    ];
  }

  const sortSpec = PUBLIC_SORTS.get(typeof sort === 'string' ? sort : '-rating') || PUBLIC_SORTS.get('-rating');

  let hotels;
  let total;
  const hasDates = checkIn !== undefined || checkOut !== undefined;
  if (hasDates || req.query.guests !== undefined) {
    const dates = hasDates ? parseStayDates(checkIn, checkOut) : null;
    if (hasDates && !dates) {
      return res.status(400).json({ success: false, message: 'Valid check-in and check-out dates are required' });
    }
    const guests = req.query.guests === undefined ? null : finiteNumber(req.query.guests);
    if (req.query.guests !== undefined && (!Number.isInteger(guests) || guests < 1 || guests > 18)) {
      return res.status(400).json({ success: false, message: 'Enter a valid number of guests.' });
    }
    const candidates = await Hotel.find(query).select(PUBLIC_HOTEL_EXCLUDE).sort(sortSpec).limit(500).lean();
    const rooms = await Room.find({
      hotel: { $in: candidates.map(h => h._id) }, status: { $ne: 'maintenance' },
      ...(guests && { maxGuests: { $gte: guests } }),
    }).select('_id hotel price').lean();
    const booked = dates ? await bookedRoomIdSet(rooms.map(r => r._id), dates.start, dates.end) : new Set();
    const ranges = new Map();
    for (const room of rooms) {
      if (booked.has(String(room._id))) continue;
      const key = String(room.hotel);
      const range = ranges.get(key) ?? { min: room.price, max: room.price };
      range.min = Math.min(range.min, room.price);
      range.max = Math.max(range.max, room.price);
      ranges.set(key, range);
    }
    const available = [];
    for (const hotel of candidates) {
      const priceRange = ranges.get(String(hotel._id));
      if (!priceRange || (maxP !== null && priceRange.min > maxP) || (minP !== null && priceRange.max < minP)) continue;
      available.push({ ...hotel, priceRange });
    }
    const direction = sortSpec['priceRange.min'];
    if (direction) available.sort((a, b) => direction * (a.priceRange.min - b.priceRange.min));
    total = available.length;
    hotels = available.slice(skip, skip + limit);
  } else {
    [hotels, total] = await Promise.all([
      Hotel.find(query).select(PUBLIC_HOTEL_EXCLUDE).sort(sortSpec).skip(skip).limit(limit).lean(),
      Hotel.countDocuments(query),
    ]);
  }

  res.status(200).json({
    success: true,
    count: hotels.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    hotels,
  });
});

// @desc    Get single hotel by ID
// @route   GET /api/hotels/:id
// @access  Public
export const getHotelById = asyncHandler(async (req, res) => {
  const found = await Hotel.findOne({
    _id: req.params.id,
    status: 'approved',
    isActive: true,
  }).lean();

  if (!found) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found",
    });
  }

  // Rooms that are permanently out of service can't be booked, so they aren't listed.
  const rooms = await Room.find({ hotel: found._id, status: { $ne: 'maintenance' } })
    .select(PUBLIC_ROOM_EXCLUDE).sort({ price: 1, roomNumber: 1 }).lean();

  const { owner, company, propertyManager, bankTransferAccount, paymentQrProviders, restaurantBilling, totalRevenue, totalBookings, totalRooms, availableRooms, __v, ...hotel } = found; // eslint-disable-line no-unused-vars
  res.status(200).json({
    success: true,
    hotel: {
      ...hotel,
      // The rule a booking made now is refunded under, written out for guests.
      policies: {
        ...hotel.policies,
        refund: ruleForHotel(hotel),
        refundText: describeRule(ruleForHotel(hotel)),
        houseRules: hotel.policies?.houseRules ?? DEFAULT_HOUSE_RULES,
      },
      // Only whether bank transfer is offered; the account itself needs a signed-in guest (see getBankTransferDetails).
      bankTransferEnabled: acceptsDirectPayment({ bankTransferAccount, paymentQrProviders }),
      // VAT added to the room rate at checkout, so the price preview matches the charge.
      bookingTaxRate: await getBookingTaxRate(),
      rooms,
    },
  });
});

// @desc    Which of a hotel's rooms can be booked for a stay
// @route   GET /api/hotels/:id/availability?checkIn=&checkOut=
// @access  Public (returns booleans only, no booking data)
export const getHotelAvailability = asyncHandler(async (req, res) => {
  const dates = parseStayDates(req.query.checkIn, req.query.checkOut);
  if (!dates) {
    return res.status(400).json({ success: false, message: 'Valid check-in and check-out dates are required' });
  }
  const hotel = await Hotel.findOne({ _id: req.params.id, status: 'approved', isActive: true }).select('_id').lean();
  if (!hotel) return res.status(404).json({ success: false, message: 'Hotel not found' });

  const rooms = await Room.find({ hotel: hotel._id, status: { $ne: 'maintenance' } }).select('_id').lean();
  const booked = await bookedRoomIdSet(rooms.map((r) => r._id), dates.start, dates.end, await optionalViewerId(req));
  res.set('Cache-Control', 'no-store');
  res.status(200).json({
    success: true,
    rooms: rooms.map((r) => ({ roomId: String(r._id), available: !booked.has(String(r._id)) })),
  });
});

// @desc    Approved guest reviews for a hotel (hidden/pending/rejected/flagged are never returned)
// @route   GET /api/hotels/:id/reviews
// @access  Public
export const getHotelReviews = asyncHandler(async (req, res) => {
  const hotel = await Hotel.findOne({ _id: req.params.id, status: 'approved', isActive: true }).select('_id').lean();
  if (!hotel) return res.status(404).json({ success: false, message: 'Hotel not found' });
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 5, maxLimit: 20 });
  const filter = { hotel: hotel._id, moderationStatus: 'approved' };

  const [reviews, total, distribution] = await Promise.all([
    Review.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
      .populate('guest', 'fullname').select('rating title comment createdAt guest isVerifiedGuest hotelReply').lean(),
    Review.countDocuments(filter),
    Review.aggregate([{ $match: filter }, { $group: { _id: '$rating', count: { $sum: 1 } } }]),
  ]);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  distribution.forEach((row) => { if (counts[row._id] !== undefined) counts[row._id] = row.count; });

  // Reviewer = first name + last initial only. Never expose email or ids.
  const displayName = (fullname) => {
    const parts = String(fullname || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'Guest';
    return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0]}.`;
  };
  res.status(200).json({
    success: true,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    distribution: counts,
    reviews: reviews.map((r) => ({
      id: String(r._id),
      name: displayName(r.guest?.fullname),
      rating: r.rating,
      title: r.title || '',
      text: r.comment,
      date: r.createdAt,
      verified: !!r.isVerifiedGuest,
      reply: r.hotelReply?.isPublic && r.hotelReply?.text ? r.hotelReply.text : null,
    })),
  });
});

// @desc    Where a guest should send a bank transfer for this hotel
// @route   GET /api/hotels/:id/bank-transfer-details
// @access  Private (signed-in guest completing a booking); never part of the public hotel payload
export const getBankTransferDetails = asyncHandler(async (req, res) => {
  const hotel = await Hotel.findOne({ _id: req.params.id, status: 'approved', isActive: true })
    .select('name bankTransferAccount paymentQrProviders').lean();
  if (!hotel) return res.status(404).json({ success: false, message: 'Hotel not found' });
  res.set('Cache-Control', 'no-store');
  if (!acceptsDirectPayment(hotel)) {
    return res.status(200).json({ success: true, enabled: false });
  }
  const a = hotel.bankTransferAccount || {};
  const qrs = (hotel.paymentQrProviders || []).length
    ? await HotelPaymentQr.find({ hotel: hotel._id }).select('provider image mimeType payeeName payeeId').lean()
    : [];
  res.status(200).json({
    success: true,
    enabled: true,
    hotelName: hotel.name,
    account: bankAccountReady(a)
      ? { accountName: a.accountName, bankName: a.bankName, accountNumber: a.accountNumber, branch: a.branch || '' }
      : null,
    qrs: qrs
      .sort((x, y) => QR_PROVIDERS.indexOf(x.provider) - QR_PROVIDERS.indexOf(y.provider))
      .map((q) => ({
        provider: q.provider,
        label: QR_PROVIDER_LABELS[q.provider],
        payeeName: q.payeeName,
        payeeId: q.payeeId || '',
        image: `data:${q.mimeType};base64,${Buffer.from(q.image.buffer || q.image).toString('base64')}`,
      })),
  });
});

// @desc    Get hotels owned by logged-in user
// @route   GET /api/hotels/my-hotels
// @access  Private (Hotel Owner)
export const getMyHotels = asyncHandler(async (req, res) => {
  const hotels = await Hotel.find({ owner: req.user._id })
    .sort('-createdAt');

  res.status(200).json({
    success: true,
    count: hotels.length,
    hotels,
  });
});

// Which hotel a caller may edit or delete:
//  - superadmin: any hotel
//  - owner: hotels of their company, or hotels they own
//  - hoteladmin: only hotels assigned to them in their company (edit only)
//  - anyone else: only hotels they personally own
export const hotelWriteFilter = (req, userRole, { allowHotelAdmin }) => {
  const id = req.params.id;
  if (userRole === 'superadmin') return { _id: id };
  if (userRole === 'owner' && req.user?.company) {
    return { _id: id, $or: [{ owner: req.user._id }, { company: req.user.company }] };
  }
  if (allowHotelAdmin && userRole === 'hoteladmin' && req.user?.company) {
    const assigned = (req.user.assignedProperties || []).map((p) => String(p?._id || p));
    if (!assigned.includes(String(id))) return { _id: null };
    return { _id: id, company: req.user.company };
  }
  return { _id: id, owner: req.user._id };
};

// @desc    Update hotel
// @route   PUT /api/hotels/:id
// @access  Private (Hotel Owner)
export const updateHotel = asyncHandler(async (req, res) => {
  const userRole = req.user?.role?.name || req.user?.companyRole;
  const isSuperadmin = userRole === 'superadmin';
  const hotelFilter = hotelWriteFilter(req, userRole, { allowHotelAdmin: true });

  const hotel = await Hotel.findOne(hotelFilter);

  if (!hotel) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found or access denied",
    });
  }

  // Update hotel (status changes back to pending if major changes)
  const updatedFields = sanitizeHotelUpdateFields(req.body);

  if (Object.prototype.hasOwnProperty.call(updatedFields, 'bankTransferAccount')) {
    const { account, error } = cleanBankAccount(updatedFields.bankTransferAccount);
    if (error) return res.status(400).json({ success: false, message: error });
    updatedFields.bankTransferAccount = account;
  }

  if (updatedFields.propertyManager) {
    const managerFilter = isSuperadmin
      ? { _id: updatedFields.propertyManager }
      : { _id: updatedFields.propertyManager, company: hotel.company };
    const manager = await User.findOne(managerFilter);
    if (!manager) {
      return res.status(400).json({
        success: false,
        message: "Selected property manager was not found",
      });
    }
  }

  // Photos: keep the ones the hotel already has and accept web addresses.
  // New photo files go through POST /:id/photos (stored at Cloudinary), not
  // as base64 text inside the hotel record.
  if (Object.prototype.hasOwnProperty.call(updatedFields, 'images')) {
    const current = new Set(hotel.images || []);
    const list = Array.isArray(updatedFields.images) ? updatedFields.images : [];
    if (!list.length) {
      return res.status(400).json({ success: false, message: "A hotel needs at least one photo" });
    }
    if (list.some((img) => !current.has(img) && !isStorablePhotoUrl(img))) {
      return res.status(400).json({ success: false, message: "Upload new photos with the photo uploader" });
    }
  }

  // Only fields whose value really changed count (the edit form sends every field).
  const sameValue = (field) => {
    const before = hotel.toObject()[field];
    const after = updatedFields[field];
    if (field === 'location') {
      const pick = (l) => JSON.stringify([String(l?.address || '').trim(), String(l?.city || '').trim(), String(l?.country || '').trim()]);
      return pick(before) === pick(after);
    }
    return JSON.stringify(before ?? null) === JSON.stringify(after ?? null)
      || String(before ?? '').trim() === String(after ?? '').trim();
  };
  const changedFields = Object.keys(updatedFields).filter((field) => !sameValue(field));

  // A hotel that moves (new address, city or country) or changes its property
  // type goes back for review. Superadmin edits never do: they are the review.
  const reviewFields = ['location', 'category'];
  const needsReview = !isSuperadmin
    && hotel.status === 'approved'
    && changedFields.some((field) => reviewFields.includes(field));
  if (needsReview) {
    updatedFields.status = 'pending';
  }

  // Keep the map coordinates when only the written address is sent.
  if (updatedFields.location && typeof updatedFields.location === 'object') {
    const loc = updatedFields.location;
    for (const key of ['address', 'city', 'country']) {
      if (loc[key] !== undefined) updatedFields[`location.${key}`] = loc[key];
    }
    delete updatedFields.location;
  }

  const updatedHotel = await Hotel.findByIdAndUpdate(
    req.params.id,
    { $set: updatedFields },
    { new: true, runValidators: true }
  );

  if (changedFields.length) {
    await logAudit(req.user._id, isSuperadmin ? 'superadmin_edit_hotel' : 'update_hotel', 'hotel', hotel._id,
      { fields: changedFields }, { fields: changedFields, sentForReview: needsReview }, req);
  }
  if (needsReview) {
    await notifySuperadmins({
      type: "system",
      title: "Hotel details changed",
      message: `${updatedHotel.name} changed its address or property type and needs review before guests see it again.`,
      priority: "high",
      actionUrl: "/hotelmanagement",
      senderId: req.user._id,
      payload: { hotelId: updatedHotel._id.toString(), hotelName: updatedHotel.name },
    });
  }
  if (isSuperadmin && changedFields.length) {
    await notifyHotelTeam(updatedHotel, {
      senderId: req.user._id,
      title: "StayHaven updated your hotel page",
      message: `StayHaven made changes to ${updatedHotel.name}. Open Hotel Listing to see them.`,
    });
  }

  res.status(200).json({
    success: true,
    message: needsReview
      ? "Hotel updated. It is hidden from guests until the new address or property type is reviewed."
      : changedFields.length ? "Hotel updated successfully" : "No changes to save",
    hotel: updatedHotel,
    sentForReview: needsReview,
  });
});

// @desc    Delete hotel
// @route   DELETE /api/hotels/:id
// @access  Private (Hotel Owner)
export const deleteHotel = asyncHandler(async (req, res) => {
  const userRole = req.user?.role?.name || req.user?.companyRole;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ success: false, message: "Hotel not found or access denied" });
  }
  const hotelFilter = hotelWriteFilter(req, userRole, { allowHotelAdmin: false });

  const hotel = await Hotel.findOne({ ...hotelFilter, deletedAt: null });

  if (!hotel) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found or access denied",
    });
  }

  // Guests with a current or upcoming stay would be left stranded.
  const upcoming = await Booking.countDocuments({
    hotel: hotel._id,
    checkOut: { $gte: new Date() },
    ...activeReservationFilter(),
  });
  if (upcoming > 0) {
    return res.status(409).json({
      success: false,
      code: "HOTEL_HAS_BOOKINGS",
      upcomingBookings: upcoming,
      message: `${hotel.name} has ${upcoming} current or upcoming booking${upcoming === 1 ? '' : 's'}. Cancel or complete ${upcoming === 1 ? 'it' : 'them'} before deleting the hotel.`,
    });
  }

  // Soft delete: bookings, invoices and payouts still point at the hotel, so it
  // is kept but hidden everywhere. Only the changed fields are validated, so an
  // older hotel with incomplete details can still be deleted.
  const before = { name: hotel.name, isActive: hotel.isActive, status: hotel.status };
  hotel.isActive = false;
  hotel.featured = false;
  hotel.deletedAt = new Date();
  hotel.deletedBy = req.user?._id;
  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user?._id, 'delete_hotel', 'hotel', hotel._id, before, { deletedAt: hotel.deletedAt }, req);

  res.status(200).json({
    success: true,
    message: "Hotel deleted successfully",
  });
});

// @desc    Get hotel statistics (for owner)
// @route   GET /api/hotels/:id/statistics
// @access  Private (Hotel Owner)
export const getHotelStatistics = asyncHandler(async (req, res) => {
  // Query-scoped by owner for security
  const hotel = await Hotel.findOne({
    _id: req.params.id,
    owner: req.user._id
  });

  if (!hotel) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found or access denied",
    });
  }

  // Get rooms count
  const totalRooms = await Room.countDocuments({ hotel: hotel._id });
  const availableRooms = await Room.countDocuments({
    hotel: hotel._id,
    status: 'available'
  });

  res.status(200).json({
    success: true,
    statistics: {
      totalBookings: hotel.totalBookings,
      totalRevenue: hotel.totalRevenue,
      rating: hotel.rating,
      reviewCount: hotel.reviewCount,
      totalRooms,
      availableRooms,
      occupancyRate: totalRooms > 0
        ? ((totalRooms - availableRooms) / totalRooms * 100).toFixed(2)
        : 0,
    },
  });
});

// @desc    Approve/Reject hotel (Admin only)
// @route   PATCH /api/hotels/:id/status
// @access  Private (Admin)
export const updateHotelStatus = asyncHandler(async (req, res) => {
  const { status, reason } = req.body;

  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({
      success: false,
      message: "Invalid status. Must be 'approved' or 'rejected'",
    });
  }

  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    return res.status(400).json({ success: false, message: 'Reason must be text' });
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';

  // Only the owner's contact fields: the full User document carries the
  // password hash and token hashes, and the hotel is returned in the response.
  const hotel = await Hotel.findById(req.params.id).populate('owner', 'fullname email contact');

  // A deleted hotel is gone from every list; approving it would only bring it back by accident.
  if (!hotel || hotel.deletedAt) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found",
    });
  }

  const before = { status: hotel.status, statusReason: hotel.statusReason, isActive: hotel.isActive };
  const statusChanged = before.status !== status;
  hotel.status = status;
  hotel.statusReason = status === 'rejected' ? cleanReason || undefined : undefined;
  if (status === 'approved' && before.status !== 'approved') hotel.approvedAt = new Date();
  // Guests only see hotels that are approved AND active. Approving a hotel that was switched off
  // (it showed as approved but never appeared in search) turns it back on.
  if (status === 'approved') hotel.isActive = true;
  hotel.statusChangedAt = new Date();
  await hotel.save();
  await logAudit(req.user?._id, status === 'approved' ? 'approve_hotel' : 'reject_hotel', 'hotel', hotel._id,
    before, { status: hotel.status, statusReason: hotel.statusReason, isActive: hotel.isActive }, req);

  // Send email notification to hotel owner (every interpolated value is escaped)
  try {
    const owner = hotel.owner || {};
    const ownerEmail = owner.email || owner.contact?.email;
    const ownerName = escapeHtml(owner.fullname || owner.name || 'Hotel Owner');
    const hotelName = escapeHtml(hotel.name);
    const city = escapeHtml(hotel.location?.city || 'N/A');
    const country = escapeHtml(hotel.location?.country || 'N/A');

    // Re-approving a hotel that was only switched off must not send the owner a second "approved" email.
    if (ownerEmail && statusChanged) {
      const statusText = status === 'approved' ? 'Approved' : 'Rejected';
      const subject = `StayHaven - Your Hotel "${hotel.name}" Has Been ${statusText}`;

      let emailBody = '';

      if (status === 'approved') {
        emailBody = `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
            <h2 style="color: #10B981;">🎉 Congratulations, ${ownerName}!</h2>
            <p>Your hotel <strong>"${hotelName}"</strong> has been approved and is now live on StayHaven.</p>
            <p>Guests can now discover and book your property. You can manage your hotel from your dashboard.</p>
            <div style="margin: 20px 0; padding: 15px; background-color: #f3f4f6; border-radius: 8px;">
              <p style="margin: 0;"><strong>Hotel:</strong> ${hotelName}</p>
              <p style="margin: 5px 0 0 0;"><strong>Location:</strong> ${city}, ${country}</p>
            </div>
            <p>Start adding rooms and managing your bookings today!</p>
            <p>Best regards,<br>The StayHaven Team</p>
          </div>
        `;
      } else {
        emailBody = `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
            <h2 style="color: #EF4444;">Hotel Status Update</h2>
            <p>Dear ${ownerName},</p>
            <p>We regret to inform you that your hotel <strong>"${hotelName}"</strong> was not approved for listing on StayHaven.</p>
            ${cleanReason ? `<p><strong>Reason:</strong> ${escapeHtml(cleanReason)}</p>` : ''}
            <p>If you believe this is an error or would like to reapply, please contact our support team.</p>
            <p>Best regards,<br>The StayHaven Team</p>
          </div>
        `;
      }

      await sendEmail({
        from: process.env.SENDER_EMAIL,
        to: ownerEmail,
        subject,
        html: emailBody,
      });

      logger.info(`Hotel status notification sent to ${ownerEmail}`, { hotelId: hotel._id, status });
    }
  } catch (emailError) {
    // Log error but don't fail the request
    logger.error('Failed to send hotel status notification email', {
      error: emailError.message,
      hotelId: hotel._id
    });
  }

  res.status(200).json({
    success: true,
    message: `Hotel ${status} successfully`,
    hotel,
  });
});

// @desc    Hide an approved hotel from guests, or show it again
// @route   PATCH /api/hotels/:id/visibility   body: { isActive: boolean }
// @access  Private (Super Admin)
export const setHotelVisibility = asyncHandler(async (req, res) => {
  const { isActive } = req.body;
  if (typeof isActive !== 'boolean') {
    return res.status(400).json({ success: false, message: 'isActive (true or false) is required' });
  }
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ success: false, message: 'Hotel not found' });
  }
  const hotel = await Hotel.findOne({ _id: req.params.id, deletedAt: null });
  if (!hotel) return res.status(404).json({ success: false, message: 'Hotel not found' });
  // Only an approved hotel can be on the public site; the others are still waiting on, or failed, review.
  if (hotel.status !== 'approved') {
    return res.status(409).json({ success: false, message: 'Only an approved hotel can be shown or hidden. Approve it first.' });
  }
  const before = { isActive: hotel.isActive };
  hotel.isActive = isActive;
  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user?._id, isActive ? 'show_hotel' : 'hide_hotel', 'hotel', hotel._id, before, { isActive }, req);
  res.status(200).json({
    success: true,
    message: isActive ? 'Hotel is visible to guests' : 'Hotel is hidden from guests',
    hotel: { _id: hotel._id, name: hotel.name, isActive: hotel.isActive },
  });
});

// @desc    Toggle featured status (Admin only)
// @route   PATCH /api/hotels/:id/featured
// @access  Private (Admin)
export const toggleFeatured = asyncHandler(async (req, res) => {
  const hotel = await Hotel.findById(req.params.id);

  if (!hotel) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found",
    });
  }

  hotel.featured = !hotel.featured;
  await hotel.save();

  res.status(200).json({
    success: true,
    message: `Hotel ${hotel.featured ? 'featured' : 'unfeatured'} successfully`,
    hotel,
  });
});
