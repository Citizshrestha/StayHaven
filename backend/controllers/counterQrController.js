import { randomBytes } from "crypto";
import { Hotel } from "../models/hotel.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { generateCounterQRCode } from "../utils/qrGenerator.js";
import { logAudit } from "../middleware/auditLogger.js";
import { HOTEL_ADMIN_ROLES, assertHotelAccess, getAssignedHotelIds, isValidId } from "./hotelAdminAccess.js";

// The counter QR lets walk-in customers order takeaway (or eat here without a
// table) from their phone. One per hotel; printing it at the counter or the
// entrance is the hotel's choice. Regenerating it makes the old print stop
// working, turning it off pauses counter ordering.

export const COUNTER_TOKEN = /^CTR-[a-f0-9]{24}$/;
const newToken = () => `CTR-${randomBytes(12).toString("hex")}`;

const resolveHotelId = async (req) => {
  const id = req.query.hotelId || req.body?.hotelId;
  if (id) return isValidId(id) ? String(id) : null;
  const [first] = getAssignedHotelIds(req);
  if (first) return String(first);
  const owned = await Hotel.findOne({ owner: req.user._id, deletedAt: null }).select("_id").lean();
  return owned ? String(owned._id) : null;
};

const view = async (hotel) => {
  const token = hotel.counterQr?.token;
  if (!token) return { exists: false, isActive: false };
  const { qrCodeData, qrCodeImage } = await generateCounterQRCode(token);
  return {
    exists: true,
    isActive: Boolean(hotel.counterQr.isActive),
    createdAt: hotel.counterQr.createdAt,
    url: qrCodeData,
    image: qrCodeImage,
    hotelName: hotel.name,
  };
};

const loadHotel = async (req, res) => {
  const hotelId = await resolveHotelId(req);
  if (!hotelId) {
    res.status(400).json({ success: false, message: "Choose a hotel first" });
    return null;
  }
  await assertHotelAccess(req, hotelId, { roles: HOTEL_ADMIN_ROLES });
  const hotel = await Hotel.findOne({ _id: hotelId, deletedAt: null }).select("+counterQr.token");
  if (!hotel) {
    res.status(404).json({ success: false, message: "Hotel not found" });
    return null;
  }
  return hotel;
};

// @route GET /api/v1/tables/counter-qr?hotelId=
export const getCounterQr = asyncHandler(async (req, res) => {
  const hotel = await loadHotel(req, res);
  if (!hotel) return;
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await view(hotel) });
});

// @route POST /api/v1/tables/counter-qr   { hotelId, regenerate? }
// Creates the counter QR (switched on), or with regenerate: true replaces it
// so the old printed code stops working.
export const createCounterQr = asyncHandler(async (req, res) => {
  const hotel = await loadHotel(req, res);
  if (!hotel) return;
  const regenerate = req.body?.regenerate === true;
  const had = Boolean(hotel.counterQr?.token);
  if (had && !regenerate) {
    return res.json({ success: true, message: "The counter QR already exists", data: await view(hotel) });
  }
  hotel.set("counterQr", { token: newToken(), isActive: true, createdAt: new Date() });
  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user._id, had ? "counter_qr_regenerated" : "counter_qr_created", "hotel", hotel._id, {}, {}, req);
  res.status(had ? 200 : 201).json({
    success: true,
    message: had ? "New counter QR made. The old one no longer works, so replace any printed copies." : "Counter QR created",
    data: await view(hotel),
  });
});

// @route PATCH /api/v1/tables/counter-qr   { hotelId, isActive }
export const setCounterQrActive = asyncHandler(async (req, res) => {
  if (typeof req.body?.isActive !== "boolean") {
    return res.status(400).json({ success: false, message: "Say whether the counter QR is on or off" });
  }
  const hotel = await loadHotel(req, res);
  if (!hotel) return;
  if (!hotel.counterQr?.token) {
    return res.status(409).json({ success: false, message: "Create the counter QR first" });
  }
  if (hotel.counterQr.isActive !== req.body.isActive) {
    hotel.set("counterQr.isActive", req.body.isActive);
    await hotel.save({ validateModifiedOnly: true });
    await logAudit(req.user._id, req.body.isActive ? "counter_qr_on" : "counter_qr_off", "hotel", hotel._id, {}, {}, req);
  }
  res.json({
    success: true,
    message: req.body.isActive ? "Counter ordering is on" : "Counter ordering is paused. Scanning the QR shows a message to order at the counter.",
    data: await view(hotel),
  });
});
