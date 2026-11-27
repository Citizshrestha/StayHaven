import express from "express";
import { writeOperationLimiter, guestOrderLimiter, guestRequestLimiter, roomVerifyDeviceLimiter, roomVerifyRoomLimiter } from "../middleware/rateLimiter.js";
import { sanitizeAll } from "../middleware/sanitization.js";
import {
  getTableByToken,
  getRoomByToken,
  getGuestMenu,
  createGuestOrder,
  getGuestOrderStatus,
  callWaiter,
  requestBill,
  getTableTab,
  getCounterByToken,
  cancelGuestCounterOrder,
  submitGuestCounterFeedback,
  getActiveGuestSession,
} from "../controllers/guestController.js";
import { createRoomRequest, getRoomRequests, verifyRoomStay } from "../controllers/roomRequestController.js";

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

// =====================================================
// PUBLIC ROUTES - No authentication required
// These routes are accessed via QR code scanning
// =====================================================

// Table QR code validation and info
router.get("/table/:token", getTableByToken);

// Running bill for the current party at a table (device must have ordered on it)
router.get("/table/:token/tab", getTableTab);

// Room QR code validation and info
router.get("/room/:token", getRoomByToken);

// Confirm this phone belongs to the guest checked in to the room (stay pass).
// Wrong answers are limited per phone and per room, so the booking's phone or
// email can't be guessed.
router.post("/room/:token/verify", roomVerifyDeviceLimiter, roomVerifyRoomLimiter, verifyRoomStay);

// Room QR service requests (housekeeping, maintenance, concierge, ...) — stay pass required
router.post("/room-request", guestRequestLimiter, createRoomRequest);
router.get("/room/:token/requests", getRoomRequests);

// Get menu for a hotel (accessed after QR scan)
router.get("/menu/:hotelId", getGuestMenu);

// Place an order as guest (via QR scan)
router.post("/order", guestOrderLimiter, createGuestOrder);

// Track order status
router.get("/order/:orderId", getGuestOrderStatus);

// Counter (takeaway) QR, cancelling before staff confirm, and post-pickup rating
router.get("/counter/:token", getCounterByToken);
router.post("/order/:orderId/cancel", writeOperationLimiter, cancelGuestCounterOrder);
router.post("/order/:orderId/feedback", writeOperationLimiter, submitGuestCounterFeedback);

// Restore this phone's active QR order/table visit (no login required; keyed by unguessable guestSessionId)
router.get("/active-session", getActiveGuestSession);

// Call waiter (table QR feature)
router.post("/call-waiter", writeOperationLimiter, callWaiter);

// Request bill (table QR feature)
router.post("/request-bill", writeOperationLimiter, requestBill);

export default router;
