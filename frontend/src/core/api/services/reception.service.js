import axiosClient from "../client";
import { getActiveHotelId } from "../../utils/authSession";

const BASE = "/api/v1/reception";

const withHotelParam = (params = {}) => {
  const hotelId = getActiveHotelId();
  return hotelId ? { ...params, hotelId } : params;
};

/* ═══ Dashboard ═══ */
export const getDashboardSummary = () => axiosClient.get(`${BASE}/dashboard/summary`, { params: withHotelParam() }).then(r => r.data);
export const getLiveRoomStatus = () => axiosClient.get(`${BASE}/dashboard/room-status`, { params: withHotelParam() }).then(r => r.data);
export const getWeeklyOccupancy = () => axiosClient.get(`${BASE}/dashboard/occupancy-weekly`, { params: withHotelParam() }).then(r => r.data);
export const getRevenueSplit = () => axiosClient.get(`${BASE}/dashboard/revenue-split`, { params: withHotelParam() }).then(r => r.data);

/* ═══ Arrivals / Departures / Check-in / Check-out ═══ */
export const getTodayArrivals = () => axiosClient.get(`${BASE}/arrivals/today`, { params: withHotelParam() }).then(r => r.data);
export const getTodayDepartures = () => axiosClient.get(`${BASE}/departures/today`, { params: withHotelParam() }).then(r => r.data);
// body: { roomId } to check the guest in to another room when the booked one is still taken.
// The booked room (and whether it's ready) plus every room free for the whole stay.
export const getCheckInRooms = (bookingId) => axiosClient.get(`${BASE}/bookings/${bookingId}/check-in-rooms`).then(r => r.data);
export const performCheckIn = (bookingId, body = {}) => axiosClient.post(`${BASE}/bookings/${bookingId}/check-in`, body).then(r => r.data);
// body: { allowOutstanding, reason } when a manager lets the guest leave with money due.
export const performCheckOut = (bookingId, body = {}) => axiosClient.post(`${BASE}/bookings/${bookingId}/check-out`, body).then(r => r.data);
// Records a room payment taken at the desk. `idempotencyKey`: one per payment
// attempt, reused when retrying it, so a retry never records it twice.
export const recordBookingPayment = (bookingId, { amount, method, reference }, { idempotencyKey } = {}) =>
  axiosClient.post(`${BASE}/bookings/${bookingId}/payments`, { amount, method, reference },
    idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : undefined).then(r => r.data);
// Refunds of payments taken at the hotel. A request creates a pending refund
// linked to the payment; a manager approves or rejects it from the queue,
// which comes one page at a time: pass the previous page's nextCursor.
export const requestPaymentRefund = (transactionId, { amount, reason } = {}, { idempotencyKey } = {}) =>
  axiosClient.post(`${BASE}/payments/${encodeURIComponent(transactionId)}/refund`, { amount, reason },
    { params: withHotelParam(), ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}) }).then(r => r.data);
// Every payment and refund on one booking, newest first, with totals.
export const getBookingPayments = (bookingId) =>
  axiosClient.get(`${BASE}/payments/booking/${encodeURIComponent(bookingId)}`, { params: withHotelParam() }).then(r => r.data);
// hotelId: a page that picks its own hotel (hotel admin Billing) passes it; otherwise the active hotel.
const hotelScope = (params, hotelId) => (hotelId ? { ...params, hotelId } : withHotelParam(params));
export const getPendingPaymentRefunds = ({ cursor, limit, hotelId } = {}) =>
  axiosClient.get(`${BASE}/payments/refunds/pending`, { params: hotelScope({ ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) }, hotelId) }).then(r => r.data);
export const decidePaymentRefund = (refundId, action, rejectionReason, { hotelId } = {}) =>
  axiosClient.post(`${BASE}/payments/refunds/approve`, { refundId, action, ...(rejectionReason ? { rejectionReason } : {}) }, { params: hotelScope({}, hotelId) }).then(r => r.data);
export const recordRefundPayout = (refundId, details, { hotelId } = {}) =>
  axiosClient.post(`${BASE}/payments/refunds/${encodeURIComponent(refundId)}/payout`, details, { params: hotelScope({}, hotelId) }).then(r => r.data);
// Stays that still owe money (room and/or room service).
export const getStaysDue = () =>
  axiosClient.get(`${BASE}/billing/stays-due`, { params: withHotelParam() }).then(r => r.data);
// Sends the guest their stay's bill: channels is ['app'], ['email'] or both.
export const sendBookingBill = (bookingId, channels = ['app']) =>
  axiosClient.post(`${BASE}/bookings/${bookingId}/send-bill`, { channels }).then(r => r.data);
export const performBulkCheckIn = (payload) => axiosClient.post(`${BASE}/batch/check-in`, payload).then(r => r.data);

/* ═══ Guest Communication ═══ */
export const getGuestCommunicationTemplates = () =>
  axiosClient.get(`${BASE}/communications/templates`, { params: withHotelParam() }).then(r => r.data);
export const sendGuestCommunication = (payload) =>
  axiosClient.post(`${BASE}/communications/send`, payload).then(r => r.data);

/* ═══ Reservations / Bookings ═══ */
export const getReservations = (params = {}) =>
  axiosClient.get(`${BASE}/reservations`, { params: withHotelParam(params) }).then(r => r.data);

/* ═══ Rooms ═══ */
export const getRoomsList = () => axiosClient.get(`${BASE}/rooms`, { params: withHotelParam() }).then(r => r.data);
export const updateRoomStatus = (roomId, status) =>
  axiosClient.patch(`${BASE}/rooms/${roomId}/status`, { status }).then(r => r.data);

/* ═══ Guests ═══ */
export const getGuestsList = (params = {}) =>
  axiosClient.get(`${BASE}/guests`, { params: withHotelParam(params) }).then(r => r.data);
// Stays, spend and last stay per guest, paged on the server (hotel admin "Guests").
export const getGuestInsights = (params = {}) =>
  axiosClient.get(`${BASE}/guests/insights`, { params: withHotelParam(params) }).then(r => r.data);
export const getGuestById = (guestId) =>
  axiosClient.get(`${BASE}/guests/${guestId}`).then(r => r.data);
// Mark guest as active/inactive (preserves records, never deletes)
export const updateGuestStatus = (guestId, isActive) =>
  axiosClient.patch(`${BASE}/guests/${guestId}/status`, { isActive }).then(r => r.data);
// Blacklist / un-blacklist a guest with an optional reason
export const flagGuestBlacklist = (guestId, blacklisted, reason = "") =>
  axiosClient.patch(`${BASE}/guests/${guestId}/blacklist`, { blacklisted, reason }).then(r => r.data);

/* ═══ Housekeeping ═══ */
export const getHousekeepingTasks = (params = {}) =>
  axiosClient.get(`${BASE}/housekeeping`, { params: withHotelParam(params) }).then(r => r.data);
export const updateHousekeepingTask = (taskId, updates) =>
  axiosClient.patch(`${BASE}/housekeeping/${taskId}`, updates).then(r => r.data);

/* ═══ Guest Requests ═══ */
export const getGuestRequests = () => axiosClient.get(`${BASE}/guest-requests`, { params: withHotelParam() }).then(r => r.data);
// assignedTo: a staff member of this hotel; left out, the request is yours.
export const assignGuestRequest = (requestId, assignedTo) =>
  axiosClient.patch(`${BASE}/guest-requests/${requestId}/assign`, assignedTo ? { assignedTo } : {}).then(r => r.data);
export const ignoreGuestRequest = (requestId) =>
  axiosClient.patch(`${BASE}/guest-requests/${requestId}/ignore`).then(r => r.data);
export const resolveGuestRequest = (requestId) =>
  axiosClient.patch(`${BASE}/guest-requests/${requestId}/resolve`).then(r => r.data);

/* ═══ Billing ═══ */
export const getInvoices = (params = {}) =>
  axiosClient.get(`${BASE}/billing/invoices`, { params: withHotelParam(params) }).then(r => r.data);
export const getInvoicePdf = (invoiceId) =>
  axiosClient.get(`${BASE}/exports/invoices/${invoiceId}/pdf`, { params: withHotelParam(), responseType: 'blob' }).then(r => r.data);

/* ═══ One bill per stay: guest folio before check-out, tax invoice after ═══ */
// { folio, taxInvoice, cancelled, canIssue, billTo, sellerMissing, bookingStatus }
export const getStayBill = (bookingId) =>
  axiosClient.get(`${BASE}/bookings/${bookingId}/bill`, { params: withHotelParam() }).then(r => r.data);
// Who the tax invoice is made out to: { name, address, pan }. Empty name = the guest.
export const saveBillTo = (bookingId, billTo) =>
  axiosClient.put(`${BASE}/bookings/${bookingId}/bill-to`, billTo, { params: withHotelParam() }).then(r => r.data);
// Issues a checked-out stay's tax invoice (normally done by check-out itself).
export const issueTaxInvoice = (bookingId) =>
  axiosClient.post(`${BASE}/bookings/${bookingId}/tax-invoice`, {}, { params: withHotelParam() }).then(r => r.data);
// Counts the print and returns the invoice with `copy` (0 = original).
export const issueRestaurantInvoice = (receiptNumber, buyer, hotelId) =>
  axiosClient.post(`${BASE}/tax-invoices/restaurant`, { ...buyer, receiptNumber },
    { params: hotelId ? { hotelId } : withHotelParam() }).then(r => r.data);

export const printTaxInvoice = (invoiceId, creditNote = false) =>
  axiosClient.post(`${BASE}/tax-invoices/${invoiceId}/print`, { creditNote }, { params: withHotelParam() }).then(r => r.data);
export const cancelTaxInvoice = (invoiceId, reason) =>
  axiosClient.post(`${BASE}/tax-invoices/${invoiceId}/cancel`, { reason }, { params: withHotelParam() }).then(r => r.data);
// params: { bsYear, bsMonth, status, search }
export const listTaxInvoices = (params = {}) =>
  axiosClient.get(`${BASE}/tax-invoices`, { params: withHotelParam(params) }).then(r => r.data);
export const downloadSalesBook = (params = {}) =>
  axiosClient.get(`${BASE}/tax-invoices/sales-book`, { params: withHotelParam(params), responseType: 'blob' }).then(r => r.data);
export const getBillingSummary = () =>
  axiosClient.get(`${BASE}/billing/summary`, { params: withHotelParam() }).then(r => r.data);
export const getPendingBankTransfers = () =>
  axiosClient.get(`${BASE}/payments/bank-transfers/pending`, { params: withHotelParam() }).then(r => r.data);
// The guest's payment screenshot when the server keeps it itself (item.proofPath).
export const getBankTransferProof = (id) =>
  axiosClient.get(`${BASE}/payments/bank-transfers/${id}/proof`, { params: withHotelParam(), responseType: 'blob' }).then(r => r.data);
export const approveBankTransfer = (id, notes) =>
  axiosClient.post(`${BASE}/payments/bank-transfers/${id}/approve`, { notes }, { params: withHotelParam() }).then(r => r.data);
export const rejectBankTransfer = (id, reason) =>
  axiosClient.post(`${BASE}/payments/bank-transfers/${id}/reject`, { reason }, { params: withHotelParam() }).then(r => r.data);
// Refunds the hotel owes guests (the guest paid the hotel, so the hotel sends it back).
export const getRefundsToReturn = (page = 1) =>
  axiosClient.get(`${BASE}/refunds`, { params: withHotelParam({ status: 'open', page }) }).then(r => r.data);
export const markRefundReturned = (id, body) =>
  axiosClient.post(`${BASE}/refunds/${encodeURIComponent(id)}/returned`, body, { params: withHotelParam() }).then(r => r.data);

/* ═══ Staff ═══ */
export const getStaffList = () => axiosClient.get(`${BASE}/staff`, { params: withHotelParam() }).then(r => r.data);
// Staff invitations: receptionists invite waiter, kitchen, housekeeping and
// maintenance staff for their own hotel.
export const inviteStaffMember = ({ fullname, email, role }) =>
  axiosClient.post("/api/v1/staff/invite", { fullname, email, role, propertyId: getActiveHotelId() }).then(r => r.data);
export const getPendingStaffInvites = () => axiosClient.get("/api/v1/staff/pending-invites").then(r => r.data);
export const resendStaffInvite = (staffId) => axiosClient.post(`/api/v1/staff/resend-invite/${encodeURIComponent(staffId)}`).then(r => r.data);
export const cancelStaffInvite = (staffId) => axiosClient.delete(`/api/v1/staff/invite/${encodeURIComponent(staffId)}`).then(r => r.data);
// Report a staff issue to management (receptionist cannot delete/deactivate staff)
export const notifyManagerAboutStaff = (staffId, reason, urgency = "normal") =>
  axiosClient.post(`${BASE}/staff/${staffId}/notify-manager`, { reason, urgency }).then(r => r.data);

/* ═══ Reports ═══ */
export const getReportsOverview = (params = {}) =>
  axiosClient.get(`${BASE}/reports/overview`, { params: withHotelParam(params) }).then(r => r.data);

/* ═══ Activity Log ═══ */
export const getActivityLog = (limit = 20) =>
  axiosClient.get(`${BASE}/activity`, { params: withHotelParam({ limit }) }).then(r => r.data);

/* ═══ Bulk Operations ═══ */
export const bulkUpdateBookingStatus = (payload) =>
  axiosClient.post(`${BASE}/batch/status-update`, payload).then(r => r.data);
export const bulkUpdateRoomStatus = (payload) =>
  axiosClient.post(`${BASE}/batch/room-status`, payload).then(r => r.data);
export const bulkCheckOut = (payload) =>
  axiosClient.post(`${BASE}/batch/check-out`, payload).then(r => r.data);
export const bulkMarkPayment = (payload) =>
  axiosClient.post(`${BASE}/batch/payments`, payload).then(r => r.data);

/* ═══ Guest emails (automatic stay reminders) ═══ */
export const getGuestEmails = (params = {}) => axiosClient.get(`${BASE}/guest-emails`, { params: withHotelParam(params) }).then(r => r.data);
export const updateGuestEmailSettings = (body) => axiosClient.put(`${BASE}/guest-emails/settings`, body).then(r => r.data);
export const sendGuestEmailNow = (bookingId, kind) => axiosClient.post(`${BASE}/guest-emails/send`, { bookingId, kind }).then(r => r.data);

/* ═══ Guest register (directive of 12 Nov 2026) ═══ */
// { booking, guests, status: { complete, missing, adults, children }, canEdit, canOverride, idTypes, idPhotoRetentionDays }
export const getStayRegistration = (bookingId) =>
  axiosClient.get(`${BASE}/bookings/${bookingId}/registration`, { params: withHotelParam() }).then(r => r.data);
// guests: the whole list; records sent back with their _id are updated, the rest added, missing ones removed.
export const saveStayRegistration = (bookingId, guests) =>
  axiosClient.put(`${BASE}/bookings/${bookingId}/registration`, { guests }, { params: withHotelParam() }).then(r => r.data);
export const uploadGuestIdPhoto = (stayGuestId, file) => {
  const form = new FormData();
  form.append('photo', file);
  return axiosClient.put(`${BASE}/stay-guests/${stayGuestId}/id-photo`, form, { params: withHotelParam() }).then(r => r.data);
};
// Each view is logged on the server.
export const getGuestIdPhoto = (stayGuestId) =>
  axiosClient.get(`${BASE}/stay-guests/${stayGuestId}/id-photo`, { params: withHotelParam(), responseType: 'blob' }).then(r => r.data);
export const deleteGuestIdPhoto = (stayGuestId) =>
  axiosClient.delete(`${BASE}/stay-guests/${stayGuestId}/id-photo`, { params: withHotelParam() }).then(r => r.data);
// params: { from, to } as YYYY-MM-DD in the hotel's time zone (default today), foreign: '1'
export const getGuestRegister = (params = {}) =>
  axiosClient.get(`${BASE}/guest-register`, { params: withHotelParam(params) }).then(r => r.data);
export const downloadGuestRegister = (params = {}) =>
  axiosClient.get(`${BASE}/guest-register/export`, { params: withHotelParam(params), responseType: 'blob' }).then(r => r.data);
// params: { inside: '1' } for those in the building now, or { from, to }
export const getRoomVisitors = (params = {}) =>
  axiosClient.get(`${BASE}/visitors`, { params: withHotelParam(params) }).then(r => r.data);
export const downloadRoomVisitors = (params = {}) =>
  axiosClient.get(`${BASE}/visitors/export`, { params: withHotelParam(params), responseType: 'blob' }).then(r => r.data);
// body: { bookingId, fullName, phone, idType, idNumber, address, purpose }
export const signInRoomVisitor = (body) =>
  axiosClient.post(`${BASE}/visitors`, body, { params: withHotelParam() }).then(r => r.data);
export const signOutRoomVisitor = (visitorId) =>
  axiosClient.post(`${BASE}/visitors/${visitorId}/sign-out`, {}, { params: withHotelParam() }).then(r => r.data);
