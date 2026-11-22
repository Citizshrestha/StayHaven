import express from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { writeOperationLimiter } from '../middleware/rateLimiter.js';
import { sanitizeAll } from '../middleware/sanitization.js';
import { addToCart, clearCart, getCart, getWishList, getWishListHotels, removeFromCart, toggleWishList, updateCart } from '../controllers/userController.js';
import { deleteUser, permanentlyDeleteUser, getAdminUsers, getUserById, makeOwner, restoreUser, createUser, resetUserPassword, updateUser, updateUserStatus } from '../controllers/adminController.js';

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

router.use(protect);

// Admin user management routes
router.get("/admin/all", authorize("hoteladmin"), getAdminUsers);
router.get("/admin/:id", authorize("hoteladmin"), getUserById);
router.patch("/admin/:id", authorize("hoteladmin"), writeOperationLimiter, updateUser);
router.put("/admin/:id/status", authorize("hoteladmin"), writeOperationLimiter, updateUserStatus);
router.post("/admin/:id/reset-password", authorize("hoteladmin"), writeOperationLimiter, resetUserPassword);
router.post("/admin/:id/make-owner", authorize("hoteladmin"), writeOperationLimiter, makeOwner);
router.post("/admin/:id/restore", authorize("hoteladmin"), writeOperationLimiter, restoreUser);
router.post("/admin", authorize("hoteladmin"), writeOperationLimiter, createUser);
router.delete("/admin/:id", authorize("hoteladmin"), writeOperationLimiter, deleteUser);
router.delete("/admin/:id/permanent", authorize("superadmin"), writeOperationLimiter, permanentlyDeleteUser);

// wishList Routes
router.get("/wishlist", getWishList);
router.get("/wishlist/hotels", getWishListHotels);
router.post("/wishlist/:hotelId", writeOperationLimiter, toggleWishList);

//cart
router.get("/cart", getCart);
router.post("/cart", writeOperationLimiter, addToCart);
router.patch("/cart/:hotelId", writeOperationLimiter, updateCart);
router.delete("/cart/:hotelId", writeOperationLimiter, removeFromCart);
router.delete("/cart", writeOperationLimiter, clearCart);

export default router;