import mongoose from "mongoose";
import { User } from "../models/user.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { PUBLIC_HOTEL_EXCLUDE } from "./hotelController.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const isValidId = (id) => typeof id === "string" && mongoose.isValidObjectId(id);

export const getWishList = asyncHandler(async (req, res) => {
  res.status(200).json({
    wishlist: req.user.wishlist || [],
    success: true,
    message: "Wishlist fetched successfully",
  });
});

// GET /user/wishlist/hotels — the saved hotels themselves, in the order saved.
// Hotels that were removed or are no longer public are left out.
export const getWishListHotels = asyncHandler(async (req, res) => {
  const ids = (req.user.wishlist || []).map(String).filter((id) => mongoose.isValidObjectId(id));
  if (!ids.length) {
    return res.status(200).json({ success: true, hotels: [], unavailable: 0 });
  }
  const hotels = await Hotel.find({ _id: { $in: ids }, status: "approved", isActive: true })
    .select(PUBLIC_HOTEL_EXCLUDE)
    .lean();
  const byId = new Map(hotels.map((h) => [String(h._id), h]));
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
  res.status(200).json({ success: true, hotels: ordered, unavailable: ids.length - ordered.length });
});

export const toggleWishList = asyncHandler(async (req, res) => {
  const { hotelId } = req.params;
  if (!isValidId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid hotel ID" });
  }
  const user = await User.findById(req.user._id);
  const exists = user.wishlist.some((id) => String(id) === String(hotelId));
  // Removing always works (the hotel may since have been taken down);
  // adding needs a hotel that is actually public.
  if (!exists) {
    const isPublic = await Hotel.exists({ _id: hotelId, status: "approved", isActive: true });
    if (!isPublic) {
      return res.status(404).json({ success: false, message: "This hotel is not available" });
    }
    if (user.wishlist.length >= 200) {
      return res.status(400).json({ success: false, message: "You can save up to 200 hotels" });
    }
  }

  user.wishlist = exists
    ? user.wishlist.filter((id) => String(id) !== String(hotelId))
    : [...user.wishlist, hotelId];

  await user.save();

  res.status(200).json({
    success: true,
    wishlist: user.wishlist,
    message: exists ? "Removed from wishlist" : "Added to wishlist",
  });
});
