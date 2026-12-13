import mongoose from "mongoose";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Invoice } from "../models/invoice.schema.js";
import { Refund } from "../models/refund.model.js";
import { AppError } from "../middleware/errorHandler.js";

// Reception refunds of payments taken at the hotel (A3 / STA-7).
//
//   request  → a separate "refund" row, status refund-requested, linked to the
//              original capture (refundOf). The capture stays as it was; the
//              amount is reserved on it (refundReserved) in the same
//              transaction, so requests can never add up to more than was paid.
//   approve  → refund-approved, still reserved until staff confirm a return.
//   sent     → refunded; only this transition reduces paid balances.
//   reject   → refund-requested → failed; the reservation is released.
// Each decision is a conditional update, so only one ever applies.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const REFUNDABLE = ["captured", "settled"];
const EPSILON = 0.001;

export function cancellationRefundView(record, decision) {
  return {
    id: record?._id,
    amount: record?.amount ?? decision?.amount ?? 0,
    percentage: decision?.percentage,
    policy: decision?.policy,
    status: record?.status ?? (decision?.amount > 0 ? "unavailable" : "none"),
    recorded: Boolean(record),
    payer: record?.payer,
    method: record?.refundMethod,
    reference: record?.refundReference,
    processedAt: record?.processedAt,
  };
}

const opReplay = async (operationKey, check, session = null) => {
  if (!operationKey) return null;
  const done = await PaymentTransaction.findOne({ operationKey }).session(session);
  if (!done) return null;
  check(done);
  return done;
};

/** How much of a capture can still be refunded (not refunded or pending). */
export const refundableOn = (capture) => Math.max(0, r2(Number(capture?.amount) - (Number(capture?.refundReserved) || 0)));

// Never guess which capture funded an older, unlinked return.
async function unlinkedReturn(booking, session) {
  return await PaymentTransaction.exists({
    booking, type: "refund", status: "refunded", refundOf: null, order: null, diningSession: null,
  }).session(session) || await Refund.exists({
    booking, status: "processed", "allocations.0": { $exists: false },
  }).session(session);
}

async function reserveCapture(capture, amount, session) {
  const reserved = await PaymentTransaction.updateOne({
    _id: capture._id, type: "capture", hotel: capture.hotel, company: capture.company,
    status: { $in: REFUNDABLE },
    $expr: { $lte: [{ $add: [{ $ifNull: ["$refundReserved", 0] }, amount] }, { $add: ["$amount", EPSILON] }] },
  }, { $inc: { refundReserved: amount } }, { session });
  if (!reserved.matchedCount) throw new AppError("The refundable balance changed. Refresh and check the original payment.", 409);
}

const stayCaptures = (booking) => ({
  booking: booking._id, hotel: booking.hotel, company: booking.company, currency: booking.currency || "NPR",
  type: "capture", status: { $in: REFUNDABLE }, collectedBy: { $ne: "stayhaven" }, order: null, diningSession: null,
});

// Reserve the full obligation or leave it for review. Never silently reduce
// the guest's entitlement because another refund is still pending.
export async function reserveCancellation(booking, amount, session) {
  if (booking.paymentCollector === "stayhaven" || await unlinkedReturn(booking._id, session)) return [];
  const captures = await PaymentTransaction.find(stayCaptures(booking)).sort({ createdAt: 1, _id: 1 }).session(session);
  let remaining = Math.round(amount * 100);
  const allocations = [];
  for (const capture of captures) {
    const take = Math.min(remaining, Math.round(refundableOn(capture) * 100));
    if (take > 0) allocations.push({ capture: capture._id, amount: take / 100 });
    remaining -= take;
    if (!remaining) break;
  }
  if (remaining) return [];
  for (const part of allocations) {
    await reserveCapture({ _id: part.capture, hotel: booking.hotel, company: booking.company }, part.amount, session);
  }
  return allocations;
}

/**
 * Requests a refund of (part of) a captured payment. `amount` defaults to
 * everything still refundable. With an operationKey, a retry returns the
 * request already made instead of making another.
 */
export async function requestPaymentRefund({ captureId, amount, reason, staff, scope, operationKey = null }) {
  if (!mongoose.isValidObjectId(captureId)) throw new AppError("Payment not found", 404);
  const explicitAmount = amount !== undefined && amount !== null && amount !== "";
  const note = String(reason || "").trim().slice(0, 500);
  const sameRequest = (done) => {
    if (!scope(done.hotel)) throw new AppError("Payment not found", 404);
    if (String(done.refundOf) !== String(captureId)) throw new AppError("This refund request was already made for a different payment. Refresh and try again.", 409);
    if ((explicitAmount && r2(amount) !== done.amount) || note !== (done.refundReason || "")) {
      throw new AppError("This key belongs to a refund request with different details. Retry with the original details.", 409);
    }
  };
  try {
    return await mongoose.connection.transaction(async session => {
      const earlier = await opReplay(operationKey, sameRequest, session);
      if (earlier) return { refund: earlier, replayed: true };
      const capture = await PaymentTransaction.findById(captureId).session(session);
      if (!capture || !scope(capture.hotel)) throw new AppError("Payment not found", 404);
      if (capture.type !== "capture" || !REFUNDABLE.includes(capture.status)) {
        throw new AppError(`Only a captured payment can be refunded (this one is ${capture.status}).`, 400);
      }
      const available = refundableOn(capture);
      if (available <= 0) throw new AppError("This payment is already fully refunded or reserved for other refunds.", 409);
      const value = explicitAmount ? r2(amount) : available;
      if (!(value > 0)) throw new AppError("Enter the amount to refund.", 400);
      if (value > available + EPSILON) throw new AppError(`That's more than can still be refunded on this payment (Rs ${available.toFixed(2)}).`, 400);
      if (capture.booking && !capture.order && !capture.diningSession) {
        const pending = await Refund.exists({ booking: capture.booking, status: { $in: ["requested", "approved", "under_review"] },
          "allocations.0": { $exists: false } }).session(session);
        if (pending || await unlinkedReturn(capture.booking, session)) {
          throw new AppError("Review the unallocated refund for this stay before requesting more money back.", 409);
        }
      }
      await reserveCapture(capture, value, session);
      const [refund] = await PaymentTransaction.create([{
        hotel: capture.hotel, company: capture.company, booking: capture.booking, invoice: capture.invoice,
        order: capture.order, diningSession: capture.diningSession, guest: capture.guest,
        type: "refund", amount: value, currency: capture.currency, method: capture.method, collectedBy: capture.collectedBy,
        reference: `REFUND-${capture.transactionId || capture._id}`, status: "refund-requested",
        refundOf: capture._id, refundReason: note,
        processedBy: staff?._id, processedByName: staff?.fullname,
        ...(operationKey ? { operationKey } : {}),
      }], { session });
      return { refund, capture };
    });
  } catch (err) {
    if (operationKey && err?.code === 11000 && /operationKey/.test(String(err?.message))) {
      const done = await opReplay(operationKey, sameRequest);
      if (done) return { refund: done, replayed: true };
    }
    throw err;
  }
}

const AWAITING_PAYOUT = ["refund-approved", "refund-failed", "refund-uncertain"];
export const OPEN_REFUNDS = ["refund-requested", ...AWAITING_PAYOUT, "refund-review"];

async function applyReturn(refund, session) {
  if (!refund.booking || refund.order || refund.diningSession) return;
  const owner = { hotel: refund.hotel, company: refund.company };
  const booking = await Booking.findOne({ _id: refund.booking, ...owner }).session(session);
  if (!booking) throw new AppError("Booking unavailable. Verify the return with a manager.", 409);
  const invoices = await Invoice.find({
    ...owner, booking: booking._id, ...(refund.invoice ? { _id: refund.invoice } : {}),
  }).limit(2).session(session);
  if ((refund.invoice && !invoices.length) || invoices.length > 1) {
    throw new AppError("Check the invoice linked to this payment before recording the return.", 409);
  }
  const [invoice] = invoices;
  // Older desk captures stored the paid total only on the stay invoice.
  const invoiceOnly = !refund.invoice && !booking.paidAmount && ["paid", "partial"].includes(booking.paymentStatus);
  const priorPaid = invoiceOnly ? invoice?.paid : booking.paidAmount;
  const paidAmount = r2((priorPaid || 0) - refund.amount);
  if (paidAmount < 0 || (invoice && r2(invoice.paid - refund.amount) < 0)) {
    throw new AppError("The refund exceeds the recorded paid balance. Check the ledger before proceeding.", 409);
  }
  booking.paidAmount = paidAmount;
  booking.paymentStatus = paidAmount >= booking.totalAmount ? "paid" : paidAmount > 0 ? "partial" : "refunded";
  await booking.save({ session });

  if (invoice) {
    const closed = ["Cancelled", "No-Show"].includes(booking.status);
    invoice.paid = r2(invoice.paid - refund.amount);
    if (!closed) invoice.balance = r2(invoice.balance + refund.amount);
    invoice.status = closed ? (invoice.paid > 0 ? "partial" : "refunded")
      : invoice.balance <= 0 ? "paid" : invoice.paid > 0 ? "partial" : "pending";
    await invoice.save({ session });
  }
}

export async function postCancellationReturn(refund, staff, session) {
  const booking = await Booking.findOne({ _id: refund.booking, hotel: refund.hotel, status: "Cancelled" }).session(session);
  if (!booking || refund.currency !== booking.currency || !(refund.amount > 0) ||
      booking.paymentCollector === "stayhaven" || await unlinkedReturn(refund.booking, session)) {
    throw new AppError("Review the booking and earlier returns before recording this refund.", 409);
  }
  if (!refund.allocations.length) {
    refund.allocations = await reserveCancellation(booking, refund.amount, session);
  }
  const total = refund.allocations.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
  if (!total || total !== Math.round(refund.amount * 100) ||
      new Set(refund.allocations.map(p => String(p.capture))).size !== refund.allocations.length) {
    throw new AppError("Not enough unreserved payments. Check pending refunds and the original receipts.", 409);
  }
  for (const part of refund.allocations) {
    const capture = await PaymentTransaction.findOneAndUpdate({
      ...stayCaptures(booking), _id: part.capture, refundReserved: { $gte: part.amount - EPSILON },
      $expr: { $lte: ["$refundReserved", { $add: ["$amount", EPSILON] }] },
    }, { $inc: { __v: 1 } }, { session });
    if (!capture) throw new AppError("A reserved payment changed or is disputed. Review it before recording the return.", 409);
    const [row] = await PaymentTransaction.create([{
      hotel: booking.hotel, company: booking.company, booking: booking._id, guest: booking.guest, invoice: capture.invoice,
      type: "refund", amount: part.amount, currency: refund.currency, method: refund.refundMethod, collectedBy: "hotel",
      status: "refunded", refundOf: capture._id, cancellationRefund: refund._id, reference: refund.refundReference,
      processedBy: staff._id, payoutMethod: refund.refundMethod, payoutReference: refund.refundReference,
      payoutOutcome: "sent", payoutRecordedBy: staff._id, payoutRecordedAt: refund.processedAt,
    }], { session });
    await applyReturn(row, session);
  }
}

// A write to the capture serializes both steps with disputes and other refunds.
async function updateRefund({ refundId, staff, scope, action, rejectionReason, payout }) {
  if (!mongoose.isObjectIdOrHexString(refundId)) throw new AppError("Refund not found", 404);
  return mongoose.connection.transaction(async session => {
    const refund = await PaymentTransaction.findOne({ _id: refundId, type: "refund" }).session(session);
    if (!refund || !scope(refund.hotel)) throw new AppError("Refund not found", 404);
    if (payout ? !AWAITING_PAYOUT.includes(refund.status) || !refund.approvedAt : refund.status !== "refund-requested") {
      throw new AppError("The refund is no longer at this step. Refresh and check its status.", 409);
    }
    const reject = action === "reject";
    const legacy = !reject && refund.booking && !refund.order && !refund.diningSession && await unlinkedReturn(refund.booking, session);
    const capture = !legacy && refund.refundOf && await PaymentTransaction.findOneAndUpdate({
      _id: refund.refundOf, type: "capture", status: { $in: REFUNDABLE },
      hotel: refund.hotel, company: refund.company, currency: refund.currency,
      booking: refund.booking || null, invoice: refund.invoice || null,
      order: refund.order || null, diningSession: refund.diningSession || null,
      refundReserved: { $gte: refund.amount - EPSILON },
      $expr: { $lte: ["$refundReserved", { $add: ["$amount", EPSILON] }] },
    }, { $inc: reject ? { refundReserved: -refund.amount } : { __v: 1 } }, { session });
    const now = new Date();
    if (payout) {
      refund.payoutMethod = payout.method;
      refund.payoutReference = payout.reference;
      refund.payoutRecordedBy = staff._id;
      refund.payoutRecordedAt = now;
      refund.payoutOutcome = payout.outcome;
    }
    if (!capture) {
      refund.status = "refund-review";
      refund.resolution = "Check the original payment and reserved amount. Do not send money until reviewed.";
    } else if (reject) {
      refund.status = "failed";
      refund.resolution = "Rejected: " + String(rejectionReason || "No reason given").trim().slice(0, 450);
      refund.resolvedAt = now;
    } else if (!payout) {
      refund.status = "refund-approved";
      refund.approvedBy = staff._id;
      refund.approvedAt = now;
    } else if (payout.outcome === "sent") {
      refund.status = "refunded";
      refund.resolvedAt = now;
      refund.method = payout.method;
      await applyReturn(refund, session);
    } else {
      refund.status = payout.outcome === "failed" ? "refund-failed" : "refund-uncertain";
    }
    await refund.save({ session });
    return { refund };
  });
}

export function decidePaymentRefund({ refundId, action, rejectionReason, staff, scope }) {
  if (!["approve", "reject"].includes(action)) throw new AppError("Choose approve or reject.", 400);
  return updateRefund({ refundId, action, rejectionReason, staff, scope });
}

export function recordRefundPayout({ refundId, outcome, method, reference, staff, scope }) {
  if (!["sent", "failed", "uncertain"].includes(outcome)) throw new AppError("Choose a payout outcome.", 400);
  if (!PaymentTransaction.schema.path("payoutMethod").enumValues.includes(method)) throw new AppError("Choose a return method.", 400);
  const ref = typeof reference === "string" ? reference.trim() : "";
  if (ref.length > 100 || /[<>]/.test(ref) || (outcome === "sent" && method !== "cash" && ref.length < 3)) {
    throw new AppError("Enter the transaction or receipt reference (3–100 characters for a non-cash return).", 400);
  }
  return updateRefund({ refundId, staff, scope, payout: { method, reference: ref, outcome } });
}

const encodeCursor = (row) => Buffer.from(`${new Date(row.createdAt).toISOString()}|${row._id}`).toString("base64url");
const decodeCursor = (cursor) => {
  try {
    const [iso, id] = Buffer.from(String(cursor), "base64url").toString("utf8").split("|");
    const at = new Date(iso);
    if (Number.isNaN(at.getTime()) || !mongoose.isValidObjectId(id)) return null;
    return { at, id: new mongoose.Types.ObjectId(id) };
  } catch {
    return null;
  }
};

/**
 * One page of pending refunds, newest first (ties broken by id, so pages
 * never skip or repeat rows). `filter` carries the hotel scope.
 */
export async function listPendingRefunds({ filter, limit, cursor }) {
  const size = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 25));
  const query = { ...filter, type: "refund", status: { $in: OPEN_REFUNDS } };
  if (cursor) {
    const c = decodeCursor(cursor);
    if (!c) throw new AppError("That page link is no longer valid. Reload the list.", 400);
    query.$and = [...(query.$and || []), { $or: [{ createdAt: { $lt: c.at } }, { createdAt: c.at, _id: { $lt: c.id } }] }];
  }
  const rows = await PaymentTransaction.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(size + 1)
    .populate("booking", "bookingId confirmationCode guestInfo")
    .populate("guest", "fullName email")
    .populate("processedBy", "fullname")
    .populate("refundOf", "transactionId amount method createdAt refundReserved status")
    .lean();
  const hasMore = rows.length > size;
  const page = hasMore ? rows.slice(0, size) : rows;
  return { data: page, hasMore, nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null, limit: size };
}
