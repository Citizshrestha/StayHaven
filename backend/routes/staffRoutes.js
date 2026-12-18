import express from "express";
import { validateCsrfToken, validateLogoutCsrf } from "../middleware/csrf.js";
import {
  listManagedStaff,
  editManagedStaff,
  changeManagedStaffStatus,
  removeManagedStaff,
} from '../controllers/staffManagementController.js';
import {
  staffLogin,
  unlockStaffLogin,
  verifyStaffMfa,
  staffLogout,
  refreshAccessToken,
  getStaffProfile,
  getStaffHotelBrand,
  registerStaff,
  getPropertyStaff,
  inviteStaff,
  verifyInviteToken,
  completeOnBoarding,
  completeOnBoardingWithGoogle,
  acceptInviteAsExistingUser,
  staffGoogleLogin,
  resendInvite,
  getPendingInvites,
  deleteInvite,
  changePassword,
  forgotPassword,
  resetPassword,
  checkResetToken,
  updateProfilePicture,
  updateStaffProfile,
} from "../controllers/staffController.js";
import {
  createOrder,
  getOrders,
  updateOrderStatus,
  updateOrder,
  getOrderById,
  deleteOrder,
  confirmPayment,
  sendBillToCustomer,
  retryBillSending,
  cancelOrder,
  listTakeawayRequests,
  confirmTakeawayOrder,
  rejectTakeawayOrder,
} from "../controllers/orderController.js";
import {
  createWaiterCall,
  getActiveWaiterCalls,
  acknowledgeWaiterCall,
  resolveWaiterCall,
  getWaiterCallHistory,
} from "../controllers/waitercall.controller.js";
import {
  assignTables,
  getTableAssignments,
  getMyAssignment,
  lookupAssignedWaiter,
  removeAssignment,
  bulkUpdateAssignments,
} from "../controllers/tableAssignment.controller.js";
import {
  getMenuItems,
  getMenuCategories,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
  bulkToggleAvailability,
  reorderMenuItems,
} from "../controllers/menuController.js";
import {
  sendMessage,
  getMessages,
  markMessagesRead,
  getContacts,
  getConversations,
  deleteConversation,
  archiveConversation,
  muteConversation,
  unmuteConversation,
  markConversationUnread,
  editMessage,
  deleteMessage,
  blockUser,
  unblockUser,
  getBlockedUsers,
} from "../controllers/messagingController.js";
import {
  getNotifications,
  markNotificationsRead,
  getUnreadCount,
  createNotification,
} from "../controllers/notificationController.js";
import { protect, authorize, requireStaffRole } from "../middleware/authMiddleware.js";
import { imageUpload } from "../middleware/upload.js";
import { authLimiter, passwordResetLimiter, passwordResetVerifyLimiter, sensitiveOpLimiter, writeOperationLimiter, batchLimiter } from "../middleware/rateLimiter.js";
import { sanitizeAll } from "../middleware/sanitization.js";

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

// PUBLIC ROUTES (No authentication required)
// Rate-limited auth endpoints to prevent brute force attacks
router.post("/login", authLimiter, staffLogin);
router.post("/login/verify", authLimiter, verifyStaffMfa);
router.post("/refresh-token", validateCsrfToken, authLimiter, refreshAccessToken);
router.get("/verify-invite/:token", verifyInviteToken);
router.post("/complete-onboard", authLimiter, completeOnBoarding);
router.post("/complete-onboard/google", authLimiter, completeOnBoardingWithGoogle);
router.post("/accept-invite", authLimiter, acceptInviteAsExistingUser);
router.post("/google-login", authLimiter, staffGoogleLogin);
router.post("/forgot-password", passwordResetLimiter, forgotPassword);
router.post("/reset-password/check", passwordResetVerifyLimiter, checkResetToken);
router.post("/reset-password", passwordResetVerifyLimiter, resetPassword);
// Logout identifies the session itself (an expired access token or the refresh
// cookie is enough) so the server-side refresh token is always revoked.
router.post("/logout", validateLogoutCsrf, staffLogout);


// PROTECTED ROUTES (Requires valid access token from a staff account)
router.use(protect, requireStaffRole);
router.post("/unlock/:userId", authorize("superadmin"), sensitiveOpLimiter, unlockStaffLogin);
router.get("/me", protect, getStaffProfile);
router.get("/hotel-brand", getStaffHotelBrand);
router.put("/change-password", protect, writeOperationLimiter, changePassword);
router.patch("/profile-picture", protect, writeOperationLimiter, imageUpload("profilePicture"), updateProfilePicture);
router.patch("/profile", protect, writeOperationLimiter, updateStaffProfile);

// MENU ROUTES
// Reads: any authenticated staff. Writes: hotel admins (owner/manager/admin) only.
router.get("/menu-items", protect, getMenuItems);
router.get("/menu-categories", protect, getMenuCategories);

router.post(
  "/menu-items",
  protect,
  authorize("owner", "manager", "hoteladmin"),
  writeOperationLimiter,
  imageUpload("image"),
  createMenuItem
);
router.put(
  "/menu-items/bulk-toggle",
  protect,
  authorize("owner", "manager", "hoteladmin"),
  writeOperationLimiter,
  bulkToggleAvailability
);
router.put(
  "/menu-items/reorder",
  protect,
  authorize("owner", "manager", "hoteladmin"),
  writeOperationLimiter,
  reorderMenuItems
);
router.put(
  "/menu-items/:itemId",
  protect,
  authorize("owner", "manager", "hoteladmin"),
  writeOperationLimiter,
  imageUpload("image"),
  updateMenuItem
);
router.delete(
  "/menu-items/:itemId",
  protect,
  authorize("owner", "manager", "hoteladmin"),
  writeOperationLimiter,
  deleteMenuItem
);

// ORDER ROUTES
// Create order - waiter, receptionist, chief can create
router.post(
  "/create-order",
  protect,
  authorize("waiter", "receptionist", "chief", "manager"),
  writeOperationLimiter,
  createOrder
);

// Get all orders - any staff can view
router.get("/orders", protect, getOrders);

// Counter takeaway orders waiting to be confirmed (before "/orders/:orderId")
const COUNTER_STAFF = ["receptionist", "waiter", "manager", "owner", "hoteladmin"];
router.get("/orders/takeaway-requests", protect, authorize(...COUNTER_STAFF), listTakeawayRequests);
router.post("/orders/:orderId/takeaway/confirm", protect, authorize(...COUNTER_STAFF), writeOperationLimiter, confirmTakeawayOrder);
router.post("/orders/:orderId/takeaway/reject", protect, authorize(...COUNTER_STAFF), writeOperationLimiter, rejectTakeawayOrder);

// Get single order
router.get("/orders/:orderId", protect, getOrderById);

// Update order status - ONLY waiter, chief, manager can update (NOT receptionist)
// (owner/admin/hoteladmin added: the hotel-admin OrderManagement screen advances
// orders; per-role transitions are enforced in the controller)
router.put(
  "/orders/:orderId/status",
  protect,
  authorize("waiter", "chief", "manager", "owner", "hoteladmin"),
  writeOperationLimiter,
  updateOrderStatus
);

// Cancel order - hotel admins (owner/admin/manager) plus operational staff
// (waiter/chief) who can also advance status can cancel it.
router.post(
  "/orders/:orderId/cancel",
  protect,
  authorize("owner", "hoteladmin", "manager", "waiter", "chief"),
  writeOperationLimiter,
  cancelOrder
);

// Order lines, payment and bills are front-of-house work: the kitchen (chief)
// only advances status (REQ-kitchen-1).
// Update order details - waiter, manager, receptionist can update
router.put(
  "/orders/:orderId",
  protect,
  authorize("waiter", "manager", "receptionist"),
  writeOperationLimiter,
  updateOrder
);

// Confirm payment - waiter, receptionist, manager can confirm
router.post(
  "/orders/:orderId/confirm-payment",
  protect,
  authorize("waiter", "receptionist", "manager"),
  writeOperationLimiter,
  confirmPayment
);

// Send bill to customer - waiter, receptionist, manager can send
router.post(
  "/orders/:orderId/send-bill",
  protect,
  authorize("waiter", "receptionist", "manager"),
  writeOperationLimiter,
  sendBillToCustomer
);

// Retry sending bill if failed
router.post(
  "/orders/:orderId/retry-bill",
  protect,
  authorize("waiter", "receptionist", "manager"),
  writeOperationLimiter,
  retryBillSending
);

// MANAGER/ADMIN/OWNER ONLY ROUTES
router.get('/manage/:propertyId', protect, authorize('manager', 'hoteladmin', 'owner'), listManagedStaff);
router.patch('/manage/:propertyId/:staffId', protect, authorize('manager', 'hoteladmin', 'owner'), writeOperationLimiter, editManagedStaff);
router.patch('/manage/:propertyId/:staffId/status', protect, authorize('manager', 'hoteladmin', 'owner'), writeOperationLimiter, changeManagedStaffStatus);
router.delete('/manage/:propertyId/:staffId', protect, authorize('manager', 'hoteladmin', 'owner'), writeOperationLimiter, removeManagedStaff);
router.post(
  "/register",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  sensitiveOpLimiter,
  registerStaff
);

router.post(
  "/invite",
  protect,
  authorize("manager", "hoteladmin", "owner", "receptionist"),
  sensitiveOpLimiter,
  inviteStaff
);

router.post(
  "/resend-invite/:staffId",
  protect,
  authorize("manager", "hoteladmin", "owner", "receptionist"),
  sensitiveOpLimiter,
  resendInvite
);

router.get(
  "/pending-invites",
  protect,
  authorize("manager", "hoteladmin", "owner", "receptionist"),
  getPendingInvites
);

router.delete(
  "/invite/:staffId",
  protect,
  authorize("manager", "hoteladmin", "owner", "receptionist"),
  writeOperationLimiter,
  deleteInvite
);

router.get(
  "/property/:propertyId",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  getPropertyStaff
);

router.put(
  "/status/:staffId",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  writeOperationLimiter,
  (req, res, next) => {
    req.params.propertyId = req.body.propertyId;
    next();
  },
  changeManagedStaffStatus
);

router.delete(
  "/orders/:orderId",
  protect,
  authorize("waiter", "manager", "receptionist", "hoteladmin"),
  writeOperationLimiter,
  deleteOrder
);

// ORDER HISTORY route removed

// WAITER CALL ROUTES
// Create a waiter call (from guest room or table)
router.post(
  "/waiter-calls",
  protect,
  writeOperationLimiter,
  createWaiterCall
);

// Get all active waiter calls for a hotel
router.get("/waiter-calls", protect, getActiveWaiterCalls);

// Get waiter call history (today)
router.get("/waiter-calls/history", protect, getWaiterCallHistory);

// Acknowledge a waiter call
router.put(
  "/waiter-calls/:callId/acknowledge",
  protect,
  authorize("waiter", "manager"),
  writeOperationLimiter,
  acknowledgeWaiterCall
);

// Resolve a waiter call
router.put(
  "/waiter-calls/:callId/resolve",
  protect,
  authorize("waiter", "manager"),
  writeOperationLimiter,
  resolveWaiterCall
);

// TABLE ASSIGNMENT ROUTES
// Get current waiter's table assignment
router.get("/table-assignments/my", protect, getMyAssignment);

// Lookup which waiter is assigned to a specific table or room
router.get("/table-assignments/lookup", protect, lookupAssignedWaiter);

// Get all table assignments for a hotel (manager+)
router.get(
  "/table-assignments",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  getTableAssignments
);

// Assign tables to a waiter (manager+)
router.post(
  "/table-assignments",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  writeOperationLimiter,
  assignTables
);

// Remove a table assignment (manager+)
router.delete(
  "/table-assignments/:assignmentId",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  writeOperationLimiter,
  removeAssignment
);

// Bulk update table assignments (manager+)
router.put(
  "/table-assignments/bulk",
  protect,
  authorize("manager", "hoteladmin", "owner"),
  batchLimiter,
  bulkUpdateAssignments
);

// ═══════════════════════════════════════════
// MESSAGING ROUTES
// ═══════════════════════════════════════════

// Send a message
router.post("/messages", protect, writeOperationLimiter, sendMessage);

// Get messages (by channel or direct)
router.get("/messages", protect, getMessages);

// Mark messages as read
router.put("/messages/read", protect, writeOperationLimiter, markMessagesRead);

// Get contacts (staff list for messaging)
router.get("/messages/contacts", protect, getContacts);

// Get recent conversations (latest message per partner)
router.get("/messages/conversations", protect, getConversations);

// Delete conversation (soft delete - archives for this user)
router.delete("/messages/conversations/:partnerId", protect, writeOperationLimiter, deleteConversation);

// Archive conversation
router.post("/messages/conversations/:partnerId/archive", protect, writeOperationLimiter, archiveConversation);

// Mute conversation
router.post("/messages/conversations/:partnerId/mute", protect, writeOperationLimiter, muteConversation);

// Unmute conversation
router.post("/messages/conversations/:partnerId/unmute", protect, writeOperationLimiter, unmuteConversation);

// Mark conversation as unread
router.post("/messages/conversations/:partnerId/mark-unread", protect, writeOperationLimiter, markConversationUnread);

// Edit a message (within 15 minutes)
router.put("/messages/:messageId", protect, writeOperationLimiter, editMessage);

// Delete a message (soft delete)
router.delete("/messages/:messageId", protect, writeOperationLimiter, deleteMessage);

// Block a user
router.post("/messages/block/:userId", protect, writeOperationLimiter, blockUser);

// Unblock a user
router.delete("/messages/block/:userId", protect, writeOperationLimiter, unblockUser);

// Get blocked users list
router.get("/messages/blocked", protect, getBlockedUsers);

// ═══════════════════════════════════════════
// NOTIFICATION ROUTES
// ═══════════════════════════════════════════

// Get notifications for current user
router.get("/notifications", protect, getNotifications);

// Get unread notification count
router.get("/notifications/count", protect, getUnreadCount);

// Mark notifications as read
router.put("/notifications/read", protect, writeOperationLimiter, markNotificationsRead);

// Create a notification (for sending to other staff)
router.post(
  "/notifications",
  protect,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  writeOperationLimiter,
  createNotification
);

export default router;
