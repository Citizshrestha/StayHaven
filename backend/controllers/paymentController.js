import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { Invoice } from "../models/invoice.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { ActivityLog } from "../models/activityLog.schema.js";
import { emitToHotel } from "../config/socket.js";
import { sendEmail } from "../config/nodemailer.js";
import { getReceptionScope, scopeFilter, inScope } from "./receptionScope.js";
import { decidePaymentRefund, listPendingRefunds, OPEN_REFUNDS, recordRefundPayout } from "../services/paymentRefunds.js";

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const parsePositiveAmount = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > 100000000) return null;
  return Math.round(num * 100) / 100;
};

// Helper: the caller's reception property scope (see receptionScope.js).
// Company comes from the authenticated user only, never from the query.
const getCtx = (req) => {
  const scope = getReceptionScope(req);
  return { hotel: scope.hotel, company: scope.company, userId: scope.userId, userName: scope.userName };
};

// Multi-tenancy helper: the hotel must be inside the caller's reception scope
// (owners/admins: their company's hotels; everyone else: their assignments).
const assertHotelAccess = async (req, hotelId) => {
  if (!hotelId || !inScope(req, hotelId)) {
    throw Object.assign(new Error("Not authorized for this hotel"), { status: 403 });
  }
  const hotel = await Hotel.findById(hotelId).select("company");
  if (!hotel) {
    throw Object.assign(new Error("Hotel not found"), { status: 404 });
  }
  return hotel;
};

// Helper: log activity
const logActivity = async (data) => {
  try {
    const log = await ActivityLog.create(data);
    if (data.hotel) {
      emitToHotel(data.hotel.toString(), "activity-log", log);
    }
    return log;
  } catch {
    /* silently ignore */
  }
};

/**
 * Confirm payment and create transaction record
 */
export const confirmPayment = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const { userId, userName } = getCtx(req);
    const { bookingId, amount, method = "cash", receiptEmail } = req.body;
    const numericAmount = parsePositiveAmount(amount);

    if (!bookingId || typeof bookingId !== "string" || !mongoose.isValidObjectId(bookingId) || !numericAmount) {
      return res.status(400).json({ success: false, message: "Valid bookingId and positive amount are required" });
    }

    // CRITICAL: Validate hotel access BEFORE starting transaction
    const bookingCheck = await Booking.findById(bookingId).select('hotel');
    if (!bookingCheck) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }
    await assertHotelAccess(req, bookingCheck.hotel);

    let paymentResult;

    await session.withTransaction(async () => {
      const booking = await Booking.findById(bookingId).populate("guest").session(session);
      if (!booking) throw new Error("Booking not found");

      // Create payment transaction
      const txnData = {
        hotel: booking.hotel,
        company: booking.company,
        booking: booking._id,
        guest: booking.guest?._id,
        type: "capture",
        amount: numericAmount,
        method,
        reference: `MANUAL-${Date.now()}`,
        status: "captured",
        processedBy: userId,
        processedByName: userName,
      };

      const txn = await PaymentTransaction.create([txnData], { session });

      // Calculate total paid
      const previousPayments = await PaymentTransaction.aggregate([
        {
          $match: {
            booking: booking._id,
            type: "capture",
            status: { $in: ["captured", "settled"] },
          },
        },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]).session(session);

      const totalPaid = previousPayments[0]?.total || 0;

      // Update booking payment status
      booking.paymentStatus = totalPaid >= booking.totalAmount ? "paid" : "partial";
      await booking.save({ session });

      // Create or update invoice
      let invoice = await Invoice.findOne({ booking: booking._id }).session(session);
      if (!invoice) {
        const invoiceQuote = booking.priceBreakdown?.totalPaisa != null ? booking.priceBreakdown : null;
        invoice = await Invoice.create([{
          hotel: booking.hotel,
          company: booking.company,
          booking: booking._id,
          guest: booking.guest?._id,
          bookingRef: booking.bookingId,
          guestName: booking.guest?.fullName || booking.guestInfo?.name,
          room: {
            type: booking.room?.type,
            number: booking.room?.roomNumber,
          },
          checkIn: booking.checkIn,
          checkOut: booking.checkOut,
          nights: booking.durationNights,
          // booking.totalAmount already includes the quoted fee/tax
          // (priceBreakdown); adding 13% on top left paid bookings "partial"
          // (REQ-public-7, same fix as webhookController).
          charges: {
            room: invoiceQuote ? invoiceQuote.subtotalPaisa / 100 : booking.totalAmount,
            extras: 0,
            taxRate: invoiceQuote?.taxRate ?? 0,
            tax: invoiceQuote ? invoiceQuote.taxPaisa / 100 : 0,
            total: booking.totalAmount,
          },
          paid: totalPaid,
          balance: Math.max(0, booking.totalAmount - totalPaid),
          status: totalPaid >= booking.totalAmount ? "paid" : "partial",
        }], { session });
        invoice = invoice[0];
      } else {
        invoice.paid = totalPaid;
        invoice.balance = Math.max(0, invoice.charges.total - totalPaid);
        invoice.status = totalPaid >= invoice.charges.total ? "paid" : "partial";
        if (totalPaid >= invoice.charges.total) {
          invoice.paidAt = new Date();
        }
        await invoice.save({ session });
      }

      paymentResult = { txn: txn[0], booking, invoice, totalPaid };
    });

    // Send receipt email
    if (receiptEmail || paymentResult.booking?.guest?.email) {
      await sendPaymentReceipt({
        to: receiptEmail || paymentResult.booking.guest.email,
        booking: paymentResult.booking,
        txn: paymentResult.txn,
        invoice: paymentResult.invoice,
      });
    }

    // Log activity
    await logActivity({
      hotel: paymentResult.booking.hotel,
      company: paymentResult.booking.company,
      entityType: "payment",
      entityId: paymentResult.txn.transactionId,
      action: "payment-confirmed",
      description: `Payment of <strong>${amount}</strong> confirmed for booking ${paymentResult.booking.bookingId}`,
      icon: "CreditCard",
      color: "#10b981",
      actor: userId,
      actorName: userName,
    });

    emitToHotel(paymentResult.booking.hotel.toString(), "payment-update", {
      type: "confirmed",
      txn: paymentResult.txn,
      booking: paymentResult.booking,
    });

    res.json({
      success: true,
      message: "Payment confirmed",
      data: {
        transaction: paymentResult.txn,
        booking: paymentResult.booking,
        invoice: paymentResult.invoice,
        totalPaid: paymentResult.totalPaid,
        remainingBalance: Math.max(0, paymentResult.invoice.charges.total - paymentResult.totalPaid),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  } finally {
    session.endSession();
  }
};

const refundMessages = {
  "refund-approved": "Refund approved. Awaiting payout.",
  failed: "Refund rejected.",
  "refund-failed": "Return failed. The refund is still due.",
  "refund-uncertain": "Return unconfirmed. Verify with the provider before sending any more money.",
  "refund-review": "Original payment needs review. Check the ledger before taking further action.",
  refunded: "Confirmed return recorded.",
};

const refundHandler = (record) => async (req, res) => {
  try {
    const { userId, userName } = getCtx(req);
    const { refund } = await record(req, { staff: req.user, scope: hotel => inScope(req, hotel) });
    const event = refund.status === "failed" ? "refund-rejected" : refund.status;
    const message = refundMessages[refund.status];
    await logActivity({
      hotel: refund.hotel, company: refund.company, entityType: "payment", entityId: refund.transactionId,
      action: event, description: `Refund of <strong>${refund.amount}</strong>. ${message}`,
      icon: "RotateCcw", actor: userId, actorName: userName,
      metadata: { outcome: refund.payoutOutcome, method: refund.payoutMethod },
    });
    emitToHotel(String(refund.hotel), "payment-update", { type: event, txn: refund });
    res.json({ success: true, message, data: refund });
  } catch (err) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode : Number.isInteger(err.status) ? err.status : 500;
    if (status >= 500) console.error("[payments] refund update failed:", err?.code);
    res.status(status).json({ success: false, message: status >= 500 ? "Check the refund status before taking further action." : err.message });
  }
};

export const approveRefund = refundHandler((req, context) => {
  const { refundId, action, rejectionReason } = req.body || {};
  return decidePaymentRefund({ ...context, refundId, action, rejectionReason });
});

export const recordPaymentRefundPayout = refundHandler((req, context) => {
  const { outcome, method, reference } = req.body || {};
  return recordRefundPayout({ ...context, refundId: req.params.refundId, outcome, method, reference });
});

/**
 * Pending refund requests, one page at a time: ?limit=25&cursor=<nextCursor>.
 * Newest first; only the hotels this user may see.
 */
export const getPendingRefunds = async (req, res) => {
  try {
    const page = await listPendingRefunds({ filter: scopeFilter(req), limit: req.query?.limit, cursor: req.query?.cursor });
    res.json({ success: true, ...page });
  } catch (err) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode : 500;
    res.status(status).json({ success: false, message: status >= 500 ? "Could not load refund requests." : err.message });
  }
};

/**
 * Send payment receipt email
 */
async function sendPaymentReceipt({ to, booking, txn, invoice }) {
  try {
    const safeGuestName = escapeHtml(booking.guest?.fullName || booking.guestInfo?.name || "Guest");
    const safeTxnId = escapeHtml(txn.transactionId);
    const safeBookingId = escapeHtml(booking.bookingId);
    const safeMethod = escapeHtml(txn.method);
    const safeInvoiceId = invoice ? escapeHtml(invoice.invoiceId) : "";

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: #10b981; color: white; padding: 20px; text-align: center; }
          .content { background: #f9fafb; padding: 20px; }
          .detail { margin: 10px 0; }
          .label { font-weight: bold; color: #6b7280; }
          .value { color: #111827; }
          .amount { font-size: 24px; color: #10b981; font-weight: bold; }
          .footer { text-align: center; padding: 20px; color: #6b7280; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>Payment Receipt</h1>
          </div>
          <div class="content">
            <p>Dear ${safeGuestName},</p>
            <p>Thank you for your payment. Here are your transaction details:</p>

            <div class="detail">
              <span class="label">Transaction ID:</span>
              <span class="value">${safeTxnId}</span>
            </div>
            <div class="detail">
              <span class="label">Booking Reference:</span>
              <span class="value">${safeBookingId}</span>
            </div>
            <div class="detail">
              <span class="label">Amount Paid:</span>
              <span class="amount">$${Number(txn.amount || 0).toFixed(2)}</span>
            </div>
            <div class="detail">
              <span class="label">Payment Method:</span>
              <span class="value">${safeMethod}</span>
            </div>
            <div class="detail">
              <span class="label">Date:</span>
              <span class="value">${escapeHtml(new Date(txn.createdAt).toLocaleString())}</span>
            </div>

            ${invoice ? `
            <div class="detail">
              <span class="label">Invoice ID:</span>
              <span class="value">${safeInvoiceId}</span>
            </div>
            <div class="detail">
              <span class="label">Remaining Balance:</span>
              <span class="value">NPR ${Number(invoice.balance || 0).toFixed(2)}</span>
            </div>
            ` : ""}
          </div>
          <div class="footer">
            <p>If you have any questions, please contact our support team.</p>
            <p>Thank you for choosing our hotel!</p>
          </div>
        </div>
      </body>
      </html>
    `;

    await sendEmail({
      from: process.env.SENDER_EMAIL,
      to,
      subject: "Payment Receipt - Thank You!",
      html,
    });
  } catch (err) {
    console.error("Failed to send receipt:", err);
  }
}

/**
 * Get payment summary for a booking
 */
export const getPaymentSummary = async (req, res) => {
  try {
    const { bookingId } = req.params;

    // CRITICAL: Validate hotel access BEFORE fetching payment data
    const bookingCheck = await Booking.findById(bookingId).select('hotel');
    if (!bookingCheck) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }
    await assertHotelAccess(req, bookingCheck.hotel);

    const [booking, transactions, invoice] = await Promise.all([
      Booking.findById(bookingId).populate("guest", "fullName email").lean(),
      PaymentTransaction.find({ booking: bookingId }).sort({ createdAt: -1 }).lean(),
      Invoice.findOne({ booking: bookingId }).lean(),
    ]);

    if (!booking) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    const captures = transactions.filter((t) => t.type === "capture" && ["captured", "settled"].includes(t.status));
    const refunds = transactions.filter((t) => t.type === "refund" && t.status === "refunded");
    const pendingRefunds = transactions.filter((t) => t.type === "refund" && OPEN_REFUNDS.includes(t.status));

    const totalCaptured = captures.reduce((sum, t) => sum + t.amount, 0);
    const totalRefunded = refunds.reduce((sum, t) => sum + t.amount, 0);
    const pendingRefundAmount = pendingRefunds.reduce((sum, t) => sum + t.amount, 0);

    res.json({
      success: true,
      data: {
        booking: {
          _id: booking._id,
          bookingId: booking.bookingId,
          totalAmount: booking.totalAmount,
          paymentStatus: booking.paymentStatus,
        },
        summary: {
          totalCaptured,
          totalRefunded,
          netAmount: totalCaptured - totalRefunded,
          pendingRefundAmount,
          remainingBalance: invoice?.balance ?? Math.max(0, booking.totalAmount - totalCaptured + totalRefunded),
        },
        transactions: {
          captures,
          refunds,
          pendingRefunds,
          disputes: transactions.filter((t) => t.status === "disputed"),
        },
        invoice,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
