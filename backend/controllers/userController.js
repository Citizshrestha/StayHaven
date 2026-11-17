import mongoose from "mongoose";
import { User } from "../models/user.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { PUBLIC_HOTEL_EXCLUDE } from "./hotelController.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const isValidId = (id) => typeof id === "string" && mongoose.isValidObjectId(id);
const parseQuantity = (value, { allowZero = false } = {}) => {
  const num = Number(value);
  if (!Number.isInteger(num)) return null;
  if (allowZero ? num < 0 : num <= 0) return null;
  if (num > 100) return null;
  return num;
};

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

export const getCart = asyncHandler(async (req, res) => {
  res.status(200).json({
    success: true,
    cart: req.user.cart || [],
    message: "Cart Fetched Successfully",
  });
});

export const addToCart = asyncHandler(async (req, res) => {
  const { hotelId, quantity = 1 } = req.body || {};
  if (!isValidId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid hotel ID" });
  }
  const qty = parseQuantity(quantity);
  if (qty === null) {
    return res.status(400).json({ success: false, message: "Quantity must be an integer between 1 and 100" });
  }

  const user = await User.findById(req.user._id);
  const existing = user.cart.find((item) => String(item.hotelId) === String(hotelId));

  if (existing) {
    existing.quantity = Math.min(100, existing.quantity + qty);
  } else {
    user.cart.push({ hotelId, quantity: qty });
  }

  await user.save();

  res.status(200).json({
    success: true,
    cart: user.cart,
    message: "Item added to cart successfully",
  });
});

export const updateCart = asyncHandler(async (req, res) => {
  const { hotelId, quantity } = req.body || {};
  if (!isValidId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid hotel ID" });
  }
  const qty = parseQuantity(quantity, { allowZero: true });
  if (qty === null) {
    return res.status(400).json({ success: false, message: "Quantity must be an integer between 0 and 100" });
  }

  const user = await User.findById(req.user._id);
  const item = user.cart.find((i) => String(i.hotelId) === String(hotelId));

  if (!item) {
    return res.status(404).json({
      success: false,
      message: "Item Not Found in Cart",
    });
  }

  if (qty <= 0) {
    user.cart = user.cart.filter((i) => String(i.hotelId) !== String(hotelId));
  } else {
    item.quantity = qty;
  }

  await user.save();

  res.status(200).json({
    success: true,
    cart: user.cart,
    message: "Cart updated successfully",
  });
});

export const removeFromCart = asyncHandler(async (req, res) => {
  const { hotelId } = req.params;
  if (!isValidId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid hotel ID" });
  }
  const user = await User.findById(req.user._id);

  user.cart = user.cart.filter((item) => String(item.hotelId) !== String(hotelId));
  await user.save();

  res.status(200).json({
    success: true,
    message: "Hotel Removed Successfully",
    cart: user.cart,
  });
});

export const clearCart = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);

  user.cart = [];
  await user.save();

  res.status(200).json({
    success: true,
    message: "Cart Cleared Successfully",
    cart: user.cart || [],
  });
});
