import { getGuestEmails, updateGuestEmailSettings, sendGuestEmailNow } from "../controllers/guestReminderController.js";
import { Router } from "express";
import { protect, authorize } from "../middleware/authMiddleware.js";
import { enforcePropertyScope } from "../middleware/propertyScope.js";
import { idempotencyGuard } from "../middleware/idempotency.js";
import {
  receptionLimiter,
  receptionWriteLimiter,
  batchLimiter,
  paymentLimiter,
  exportLimiter,
} from "../middleware/rateLimiter.js";
import {
  bookingValidation,
  paymentValidation,
  batchValidation,
  maintenanceValidation,
  queryValidation,
} from "../middleware/validation.js";
import { paymentSanitization, sanitizeAll } from "../middleware/sanitization.js";
import {
  // Dashboard
  getDashboardSummary,
  getLiveRoomStatus,
  getWeeklyOccupancy,
  getRevenueSplit,
  // Arrivals / Departures
  getTodayArrivals,
  getTodayDepartures,
  // Check-in / Check-out
  performCheckIn,
  getCheckInRooms,
  validateCheckIn,
  performCheckOut,
  getStayBalance,
  sendBookingBill,
  recordBookingPayment,
  getStaysDue,
  getGuestCommunicationTemplates,
  sendGuestCommunication,
  // Reservations
  getReservations,
  // Rooms
  getRoomsList,
  updateRoomStatus,
  // Guests
  getGuestsList,
  getGuestInsights,
  getGuestById,
  updateGuestStatus,
  flagGuestBlacklist,
  // Housekeeping
  getHousekeepingTasks,
  updateHousekeepingTask,
  // Guest Requests
  getGuestRequests,
  assignGuestRequest,
  ignoreGuestRequest,
  resolveGuestRequest,
  // Billing
  getInvoices,
  getBillingSummary,
  getBillingMethods,
  getBillingTransactions,
  // Staff
  getStaffList,
  notifyManagerAboutStaff,
  // Reports & Logs
  getReportsOverview,
  getActivityLog,
  // Payment Settlement
  capturePayment,
  refundPayment,
  disputePayment,
  getBookingPayments,
  // Offline Operation Queue
  enqueueOperation,
  syncOperations,
  getPendingOperations,
} from "../controllers/receptionController.js";
import {
  bulkCheckIn,
  bulkCheckOut,
  bulkMarkPayment,
  bulkUpdateStatus,
  bulkUpdateRoomStatus,
  getBulkOperationStatus,
} from "../controllers/batchController.js";
import {
  exportBookingsCSV,
  exportInvoicesCSV,
  exportGuestsCSV,
  exportRevenueCSV,
  generateInvoicePDF,
  generateOccupancyReportPDF,
  getExportOptions,
} from "../controllers/exportController.js";
import {
  createMaintenanceSchedule,
  getMaintenanceSchedules,
  getMaintenanceScheduleById,
  updateMaintenanceSchedule,
  startMaintenance,
  completeMaintenance,
  pauseMaintenance,
  cancelMaintenance,
  getMaintenanceCalendar,
  getRoomMaintenanceHistory,
} from "../controllers/maintenanceController.js";
import {
  getHousekeepingWork,
  startCleaning,
  finishCleaning,
  releaseCleaning,
  noteCleaning,
  getMaintenanceWork,
  releaseBlockedRoom,
  acceptFieldRequest,
  completeFieldRequest,
  reportIssue,
  listFieldRooms,
} from "../controllers/fieldTasksController.js";
import {
  confirmPayment,
  approveRefund,
  recordPaymentRefundPayout,
  getPendingRefunds,
  getPaymentSummary,
} from "../controllers/paymentController.js";
import {
  getPendingBankTransfers,
  getBankTransferProof,
  approveBankTransferPayment,
  rejectBankTransferPayment,
} from "../controllers/bankTransferController.js";
import { csrfProtection } from "../middleware/csrf.js";
import { attachReceptionScope } from "../controllers/receptionScope.js";
import { listHotelRefunds, markRefundReturned } from "../controllers/hotelRefundController.js";
import {
  getRegistration,
  putRegistration,
  putIdPhoto,
  getIdPhoto,
  deleteIdPhoto,
  listRegister,
  exportRegister,
  listVisitors,
  exportVisitors,
  postVisitor,
  postVisitorOut,
} from "../controllers/guestRegistrationController.js";
import { imageUpload } from "../middleware/upload.js";
import { ID_PHOTO_MAX_BYTES } from "../services/guestRegistration.js";
import {
  getStayBill,
  issueTaxInvoice,
  issueReceiptInvoice,
  saveBillTo,
  listTaxInvoices,
  exportSalesBook,
  printTaxInvoice,
  cancelTaxInvoiceHandler,
} from "../controllers/taxInvoiceController.js";

const router = Router();

// ════════════════════════════════════════════════════════════════════════════
// GLOBAL MIDDLEWARE FOR AUTHENTICATED ROUTES
// ═════════════════════════════════════════════════════════════════════════════

// All reception routes below require authentication
router.use(protect);

// Apply general reception rate limiting (read operations)
router.use(receptionLimiter);

// All reception routes enforce property-level access for non-managers
router.use(enforcePropertyScope());

// Resolve the hotels this user may act on (company hotels for owner/admin,
// assigned hotels for everyone else) and reject foreign ?hotelId values.
router.use(attachReceptionScope);

// protect() also accepts the accessToken cookie, so state-changing reception
// calls must carry the double-submit CSRF token (the shared axios client
// already sends X-CSRF-Token on every POST/PATCH/PUT/DELETE).
router.use(csrfProtection);

// ═════════════════════════════════════════════════════════════════════════════
// DASHBOARD (Read-heavy, general rate limiting sufficient)
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/dashboard/summary",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getDashboardSummary
);

router.get(
  "/dashboard/room-status",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getLiveRoomStatus
);

router.get(
  "/dashboard/occupancy-weekly",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getWeeklyOccupancy
);

router.get(
  "/dashboard/revenue-split",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getRevenueSplit
);

// ═════════════════════════════════════════════════════════════════════════════
// CHECK-IN / CHECK-OUT (Write operations - stricter rate limiting)
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/arrivals/today",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getTodayArrivals
);

router.get(
  "/departures/today",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getTodayDepartures
);

// Rooms this guest can be checked in to (the booked one and every free one).
router.get(
  "/bookings/:bookingId/check-in-rooms",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getCheckInRooms
);

// Check-in with idempotency guard and optimistic locking. The room is
// claimed inside performCheckIn's transaction, by who is checked in to it.
router.post(
  "/bookings/:bookingId/check-in",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  bookingValidation.checkIn,
  validateCheckIn,
  performCheckIn
);

// What a stay still owes (room + room service) before check-out
router.get(
  "/bookings/:bookingId/balance",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getStayBalance
);

// ── Guest register (directive of 12 Nov 2026): photo ID for every guest,
// consent of adults sharing, children's guardians, room visitors ──
const DESK = ["receptionist", "manager", "hoteladmin", "owner"];
router.get("/bookings/:bookingId/registration", authorize(...DESK), getRegistration);
router.put("/bookings/:bookingId/registration", receptionWriteLimiter, authorize(...DESK), putRegistration);
router.put("/stay-guests/:id/id-photo", receptionWriteLimiter, authorize(...DESK), imageUpload("photo", ID_PHOTO_MAX_BYTES), putIdPhoto);
router.get("/stay-guests/:id/id-photo", authorize(...DESK), getIdPhoto);
router.delete("/stay-guests/:id/id-photo", receptionWriteLimiter, authorize(...DESK), deleteIdPhoto);
router.get("/guest-register", authorize(...DESK), listRegister);
router.get("/guest-register/export", exportLimiter, authorize(...DESK), exportRegister);
router.get("/visitors", authorize(...DESK), listVisitors);
router.get("/visitors/export", exportLimiter, authorize(...DESK), exportVisitors);
router.post("/visitors", receptionWriteLimiter, authorize(...DESK), postVisitor);
router.post("/visitors/:id/sign-out", receptionWriteLimiter, authorize(...DESK), postVisitorOut);

// Record a room payment taken at the desk
router.post(
  "/bookings/:bookingId/payments",
  paymentLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  recordBookingPayment
);

// Send the guest their stay's bill (guest app and/or email)
router.post(
  "/bookings/:bookingId/send-bill",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  sendBookingBill
);

// Check-out with idempotency guard
router.post(
  "/bookings/:bookingId/check-out",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  performCheckOut
);

// ═════════════════════════════════════════════════════════════════════════════
// BULK OPERATIONS (Batch limiter + validation)
// ═════════════════════════════════════════════════════════════════════════════

// Bulk check-in
router.post(
  "/batch/check-in",
  batchLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  batchValidation.checkIn,
  bulkCheckIn
);

// Bulk check-out
router.post(
  "/batch/check-out",
  batchLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  batchValidation.checkOut,
  bulkCheckOut
);

// Bulk payment marking
router.post(
  "/batch/payments",
  batchLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  batchValidation.payment,
  bulkMarkPayment
);

// Bulk status update (mark no-show, cancel, etc.)
router.post(
  "/batch/status-update",
  batchLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  bulkUpdateStatus
);

// Bulk room status update
router.post(
  "/batch/room-status",
  batchLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  batchValidation.roomStatus,
  bulkUpdateRoomStatus
);

// Bulk operation status
router.get(
  "/batch/status",
  authorize("manager", "hoteladmin", "owner"),
  getBulkOperationStatus
);

// ═════════════════════════════════════════════════════════════════════════════
// GUEST COMMUNICATION TEMPLATES
// ═════════════════════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════════════════════
// GUEST EMAILS (automatic stay reminders)
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/guest-emails",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getGuestEmails
);

router.put(
  "/guest-emails/settings",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner"),
  updateGuestEmailSettings
);

router.post(
  "/guest-emails/send",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  sendGuestEmailNow
);

router.get(
  "/communications/templates",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getGuestCommunicationTemplates
);

router.post(
  "/communications/send",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  sanitizeAll(),
  sendGuestCommunication
);

// ═════════════════════════════════════════════════════════════════════════════
// RESERVATIONS (with pagination validation)
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/reservations",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  queryValidation.pagination,
  getReservations
);

// ═════════════════════════════════════════════════════════════════════════════
// ROOMS
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/rooms",
  authorize("receptionist", "manager", "hoteladmin", "owner", "housekeeping"),
  getRoomsList
);

// Housekeeping change rooms through their own task screen (/field/...).
router.patch(
  "/rooms/:id/status",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  updateRoomStatus
);

// ═════════════════════════════════════════════════════════════════════════════
// GUESTS
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/guests",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  queryValidation.pagination,
  getGuestsList
);

router.get(
  "/guests/insights",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getGuestInsights
);

router.get(
  "/guests/:id",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getGuestById
);

router.patch(
  "/guests/:id/status",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  updateGuestStatus
);

router.patch(
  "/guests/:id/blacklist",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner"),
  flagGuestBlacklist
);

// ═════════════════════════════════════════════════════════════════════════════
// HOUSEKEEPING
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/housekeeping",
  authorize("receptionist", "manager", "hoteladmin", "owner", "housekeeping"),
  getHousekeepingTasks
);

// The front desk's board: assign, inspect, reprioritise. Cleaners use /field.
router.patch(
  "/housekeeping/:id",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  updateHousekeepingTask
);

// ═════════════════════════════════════════════════════════════════════════════
// FIELD STAFF (housekeeping and maintenance phone screens)
// ═════════════════════════════════════════════════════════════════════════════

const HOUSEKEEPING_FIELD = ["housekeeping", "manager", "hoteladmin", "owner"];
const MAINTENANCE_FIELD = ["maintenance", "manager", "hoteladmin", "owner"];
const ANY_FIELD = ["housekeeping", "maintenance", "manager", "hoteladmin", "owner"];

router.get("/field/housekeeping", authorize(...HOUSEKEEPING_FIELD), getHousekeepingWork);
router.post("/field/housekeeping/:id/start", receptionWriteLimiter, authorize(...HOUSEKEEPING_FIELD), startCleaning);
router.post("/field/housekeeping/:id/done", receptionWriteLimiter, authorize(...HOUSEKEEPING_FIELD), finishCleaning);
router.post("/field/housekeeping/:id/release", receptionWriteLimiter, authorize(...HOUSEKEEPING_FIELD), releaseCleaning);
router.patch("/field/housekeeping/:id/note", receptionWriteLimiter, authorize(...HOUSEKEEPING_FIELD), noteCleaning);

router.get("/field/maintenance", authorize(...MAINTENANCE_FIELD), getMaintenanceWork);
router.post("/field/rooms/:id/ready", receptionWriteLimiter, authorize(...MAINTENANCE_FIELD), releaseBlockedRoom);

router.post("/field/requests/:id/accept", receptionWriteLimiter, authorize(...ANY_FIELD), acceptFieldRequest);
router.post("/field/requests/:id/done", receptionWriteLimiter, authorize(...ANY_FIELD), completeFieldRequest);

// Anyone at the hotel can report something broken.
router.get("/field/rooms", authorize(...ANY_FIELD, "receptionist"), listFieldRooms);
router.post("/field/issues", receptionWriteLimiter, authorize(...ANY_FIELD, "receptionist"), idempotencyGuard, reportIssue);

// ═════════════════════════════════════════════════════════════════════════════
// GUEST REQUESTS
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/guest-requests",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getGuestRequests
);

router.patch(
  "/guest-requests/:id/assign",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  assignGuestRequest
);

router.patch(
  "/guest-requests/:id/ignore",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  ignoreGuestRequest
);

router.patch(
  "/guest-requests/:id/resolve",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  resolveGuestRequest
);

// ═════════════════════════════════════════════════════════════════════════════
// BILLING / INVOICES
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/billing/invoices",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  queryValidation.pagination,
  getInvoices
);

// Stays that still owe money (room and/or room service)
router.get(
  "/billing/stays-due",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getStaysDue
);

router.get(
  "/billing/summary",
  authorize("manager", "hoteladmin", "owner"),
  getBillingSummary
);

router.get(
  "/billing/methods",
  authorize("manager", "hoteladmin", "owner"),
  getBillingMethods
);

// Refunds the hotel owes guests (it received their money directly).
router.get(
  "/refunds",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  listHotelRefunds
);
router.post(
  "/refunds/:id/returned",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  markRefundReturned
);

router.get(
  "/billing/transactions",
  authorize("manager", "hoteladmin", "owner"),
  queryValidation.pagination,
  getBillingTransactions
);

// ── One bill per stay: guest folio before check-out, tax invoice after ──
router.get(
  "/bookings/:bookingId/bill",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getStayBill
);
router.put(
  "/bookings/:bookingId/bill-to",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  saveBillTo
);
// Issues the tax invoice of a checked-out stay (normally done at check-out).
router.post(
  "/bookings/:bookingId/tax-invoice",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  issueTaxInvoice
);
router.post(
  "/tax-invoices/restaurant",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  issueReceiptInvoice
);
router.get(
  "/tax-invoices",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  listTaxInvoices
);
// The month's sales book for the VAT return (CSV)
router.get(
  "/tax-invoices/sales-book",
  exportLimiter,
  authorize("manager", "hoteladmin", "owner"),
  exportSalesBook
);
// Every print is counted: the first is the original, later ones are copies.
router.post(
  "/tax-invoices/:invoiceId/print",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  printTaxInvoice
);
router.post(
  "/tax-invoices/:invoiceId/cancel",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner"),
  cancelTaxInvoiceHandler
);

// ═════════════════════════════════════════════════════════════════════════════
// MAINTENANCE SCHEDULE (Proactive PM tracking)
// ═════════════════════════════════════════════════════════════════════════════

// Get maintenance schedules with filters
router.get(
  "/maintenance",
  authorize("receptionist", "manager", "hoteladmin", "owner", "maintenance"),
  getMaintenanceSchedules
);

// Get maintenance calendar view
router.get(
  "/maintenance/calendar",
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  getMaintenanceCalendar
);

// Get single maintenance schedule
router.get(
  "/maintenance/:id",
  authorize("receptionist", "manager", "hoteladmin", "owner", "maintenance"),
  getMaintenanceScheduleById
);

// Get room maintenance history
router.get(
  "/maintenance/room/:roomId/history",
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  getRoomMaintenanceHistory
);

// Create new maintenance schedule
router.post(
  "/maintenance",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  idempotencyGuard,
  maintenanceValidation.create,
  createMaintenanceSchedule
);

// Update maintenance schedule
router.patch(
  "/maintenance/:id",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  updateMaintenanceSchedule
);

// Start maintenance work
router.post(
  "/maintenance/:id/start",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  startMaintenance
);

// Put a job on hold (waiting for parts, a contractor...)
router.post(
  "/maintenance/:id/pause",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  pauseMaintenance
);

// Complete maintenance work
router.post(
  "/maintenance/:id/complete",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner", "maintenance"),
  idempotencyGuard,
  completeMaintenance
);

// Cancel maintenance schedule
router.post(
  "/maintenance/:id/cancel",
  receptionWriteLimiter,
  authorize("manager", "hoteladmin", "owner"),
  cancelMaintenance
);

// ═════════════════════════════════════════════════════════════════════════════
// PAYMENT PROCESSING (Payment limiter for financial operations)
// ═════════════════════════════════════════════════════════════════════════════

// Confirm payment and create transaction
router.post(
  "/payments/confirm",
  paymentLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  confirmPayment
);

// Capture payment (manual recording)
router.post(
  "/payments/capture",
  paymentLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  paymentValidation.capture,
  paymentSanitization.capture,
  capturePayment
);

// Get payment summary for booking
router.get(
  "/payments/booking/:bookingId/summary",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getPaymentSummary
);

// Get all transactions for a booking
router.get(
  "/payments/booking/:bookingId",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getBookingPayments
);

// Request refund
router.post(
  "/payments/:id/refund",
  paymentLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  // The refund transaction owns replay and checks the original details.
  paymentValidation.refund,
  paymentSanitization.refund,
  refundPayment
);

// Approve or reject refund request (manager only)
router.post(
  "/payments/refunds/approve",
  paymentLimiter,
  authorize("manager", "hoteladmin", "owner"),
  idempotencyGuard,
  approveRefund
);

router.post(
  "/payments/refunds/:refundId/payout",
  paymentLimiter,
  authorize("manager", "hoteladmin", "owner"),
  idempotencyGuard,
  recordPaymentRefundPayout
);

// Get pending refund requests
router.get(
  "/payments/refunds/pending",
  authorize("manager", "hoteladmin", "owner"),
  getPendingRefunds
);

// Flag payment as disputed
router.post(
  "/payments/:id/dispute",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  disputePayment
);

// ─── Bank Transfer manual verification workflow ───
// Guests submit a bank slip reference at checkout; nothing is marked paid
// until a staff member here confirms it against the hotel's real bank
// statement. See services/bankTransferService.js for the atomic-claim
// approve/reject logic these three routes call into.

// List bank transfers awaiting manual verification
router.get(
  "/payments/bank-transfers/pending",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getPendingBankTransfers
);

// The guest's payment screenshot, when it is kept in the database
router.get(
  "/payments/bank-transfers/:id/proof",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getBankTransferProof
);

// Approve a verified bank transfer and fulfill its booking/order/invoice
router.post(
  "/payments/bank-transfers/:id/approve",
  paymentLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  approveBankTransferPayment
);

// Reject a bank transfer that could not be matched against the statement
router.post(
  "/payments/bank-transfers/:id/reject",
  paymentLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  idempotencyGuard,
  rejectBankTransferPayment
);

// ═════════════════════════════════════════════════════════════════════════════
// EXPORT / REPORTING (Export limiter for resource-intensive operations)
// ═════════════════════════════════════════════════════════════════════════════

// Get available export options
router.get(
  "/exports/options",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getExportOptions
);

// Export bookings to CSV
router.get(
  "/exports/bookings",
  exportLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  queryValidation.dateRange,
  exportBookingsCSV
);

// Export invoices to CSV
router.get(
  "/exports/invoices",
  exportLimiter,
  authorize("manager", "hoteladmin", "owner"),
  queryValidation.dateRange,
  exportInvoicesCSV
);

// Export guests to CSV
router.get(
  "/exports/guests",
  exportLimiter,
  authorize("manager", "hoteladmin", "owner"),
  exportGuestsCSV
);

// Export revenue report to CSV
router.get(
  "/exports/revenue",
  exportLimiter,
  authorize("manager", "hoteladmin", "owner"),
  queryValidation.dateRange,
  exportRevenueCSV
);

// Generate PDF invoice
router.get(
  "/exports/invoices/:invoiceId/pdf",
  exportLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  generateInvoicePDF
);

// Generate occupancy report PDF
router.get(
  "/exports/occupancy-report",
  exportLimiter,
  authorize("manager", "hoteladmin", "owner"),
  generateOccupancyReportPDF
);

// ═════════════════════════════════════════════════════════════════════════════
// OFFLINE OPERATION QUEUE
// ═════════════════════════════════════════════════════════════════════════════

// Enqueue a deferred operation (used in degraded / offline mode)
router.post(
  "/operations/enqueue",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  enqueueOperation
);

// Sync / process queued operations (call when connectivity is restored)
router.post(
  "/operations/sync",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  syncOperations
);

// List pending/failed operations for audit
router.get(
  "/operations/pending",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getPendingOperations
);

// ═════════════════════════════════════════════════════════════════════════════
// STAFF
// ═════════════════════════════════════════════════════════════════════════════

router.get(
  "/staff",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getStaffList
);

router.post(
  "/staff/:staffId/notify-manager",
  receptionWriteLimiter,
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  notifyManagerAboutStaff
);

// ═════════════════════════════════════════════════════════════════════════════
// REPORTS & ACTIVITY LOG
// ═════════════════════════════════════════════════════════════════════════════

// Receptionists open ReportsView from their own sidebar; the overview holds
// hotel-scoped operational counts only (no revenue), so they may read it.
// hoteladmin = session 02's hotel-admin console role (assignment-scoped).
router.get(
  "/reports/overview",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getReportsOverview
);

router.get(
  "/activity",
  authorize("receptionist", "manager", "hoteladmin", "owner"),
  getActivityLog
);

export default router;
