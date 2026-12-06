import mongoose from "mongoose";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Invoice } from "../models/invoice.schema.js";
import { AppError } from "../middleware/errorHandler.js";

// Reception refunds of payments taken at the hotel (A3 / STA-7).
//
//   request  → a separate "refund" row, status refund-requested, linked to the
//              original capture (refundOf). The capture stays as it was; the
//              amount is reserved on it (refundReserved) in the same
//              transaction, so requests can never add up to more than was paid.
//   approve  → refund-requested → refunded; the booking and invoice show that
//              much less paid.
//   reject   → refund-requested → failed; the reservation is released.
// Each decision is a conditional update, so only one ever applies.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const REFUNDABLE = ["captured", "settled"];
const EPSILON = 0.001;

const opReplay = async (operationKey, check) => {
  if (!operationKey) return null;
  const done = await PaymentTransaction.findOne({ operationKey });
  if (!done) return null;
  check(done);
  return done;
};

/** How much of a capture can still be refunded (not refunded or pending). */
export const refundableOn = (capture) => Math.max(0, r2(Number(capture?.amount) - (Number(capture?.refundReserved) || 0)));

/**
 * Requests a refund of (part of) a captured payment. `amount` defaults to
 * everything still refundable. With an operationKey, a retry returns the
 * request already made instead of making another.
 */
export async function requestPaymentRefund({ captureId, amount, reason, staff, scope, operationKey = null }) {
  if (!mongoose.isValidObjectId(captureId)) throw new AppError("Payment not found", 404);
  const sameRequest = (done) => {
    if (String(done.refundOf) !== String(captureId)) throw new AppError("This refund request was already made for a different payment. Refresh and try again.", 409);
  };
  const earlier = await opReplay(operationKey, sameRequest);
  if (earlier) return { refund: earlier, replayed: true };

  const capture = await PaymentTransaction.findById(captureId);
  if (!capture || !scope(capture.hotel)) throw new AppError("Payment not found", 404);
  if (capture.type !== "capture" || !REFUNDABLE.includes(capture.status)) {
    throw new AppError(`Only a captured payment can be refunded (this one is ${capture.status}).`, 400);
  }
  const available = refundableOn(capture);
  if (available <= 0) throw new AppError("This payment is already fully refunded or has refunds waiting for approval.", 409);
  const value = amount === undefined || amount === null || amount === "" ? available : r2(amount);
  if (!(value > 0)) throw new AppError("Enter the amount to refund.", 400);
  if (value > available + EPSILON) throw new AppError(`That's more than can still be refunded on this payment (Rs ${available.toFixed(2)}).`, 400);

  let refund;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      // Reserve the amount on the capture only if it still fits.
      const reserved = await PaymentTransaction.findOneAndUpdate(
        {
          _id: capture._id, type: "capture", status: { $in: REFUNDABLE },
          $expr: { $lte: [{ $add: [{ $ifNull: ["$refundReserved", 0] }, value] }, { $add: ["$amount", EPSILON] }] },
        },
        { $inc: { refundReserved: value } },
        { new: true, session },
      );
      if (!reserved) throw new AppError("Another refund on this payment was requested meanwhile. Refresh and try again.", 409);
      [refund] = await PaymentTransaction.create([{
        hotel: capture.hotel, company: capture.company, booking: capture.booking, invoice: capture.invoice,
        order: capture.order, diningSession: capture.diningSession, guest: capture.guest,
        type: "refund", amount: value, currency: capture.currency, method: capture.method, collectedBy: capture.collectedBy,
        reference: `REFUND-${capture.transactionId || capture._id}`, status: "refund-requested",
        refundOf: capture._id, refundReason: String(reason || "").trim().slice(0, 500),
        processedBy: staff?._id, processedByName: staff?.fullname,
        ...(operationKey ? { operationKey } : {}),
      }], { session });
    });
  } catch (err) {
    if (operationKey && err?.code === 11000 && /operationKey/.test(String(err?.message))) {
      const done = await opReplay(operationKey, sameRequest);
      if (done) return { refund: done, replayed: true };
    }
    throw err;
  } finally {
    await session.endSession();
  }
  return { refund, capture };
}

/** Net captured minus refunded for a booking, inside the session. */
async function netPaid(bookingId, session) {
  const rows = await PaymentTransaction.aggregate([
    { $match: { booking: bookingId, $or: [{ type: "capture", status: { $in: REFUNDABLE } }, { type: "refund", status: "refunded" }] } },
    { $group: { _id: "$type", total: { $sum: "$amount" } } },
  ]).session(session);
  const total = (type) => rows.find((r) => r._id === type)?.total || 0;
  return { captured: r2(total("capture")), refunded: r2(total("refund")) };
}

/**
 * Approves or rejects a pending refund. Only one decision ever applies; a
 * second gets 409. Approval lowers what the booking and invoice show as paid.
 */
export async function decidePaymentRefund({ refundId, action, rejectionReason, staff, scope }) {
  if (!["approve", "reject"].includes(action)) throw new AppError("Choose approve or reject.", 400);
  if (!mongoose.isValidObjectId(refundId)) throw new AppError("Refund not found", 404);
  const found = await PaymentTransaction.findById(refundId).select("hotel type").lean();
  if (!found || found.type !== "refund" || !scope(found.hotel)) throw new AppError("Refund not found", 404);

  let decided;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const approve = action === "approve";
      decided = await PaymentTransaction.findOneAndUpdate(
        { _id: refundId, type: "refund", status: "refund-requested" },
        {
          $set: {
            status: approve ? "refunded" : "failed",
            resolution: approve ? `Approved by ${staff?.fullname || "a manager"}` : `Rejected: ${String(rejectionReason || "No reason given").trim().slice(0, 450)}`,
            resolvedAt: new Date(),
          },
        },
        { new: true, session },
      );
      if (!decided) throw new AppError("This refund was already decided. Refresh to see its status.", 409);
      const amt = r2(decided.amount);

      if (!approve) {
        if (decided.refundOf) {
          await PaymentTransaction.updateOne({ _id: decided.refundOf, refundReserved: { $gte: amt - EPSILON } }, { $inc: { refundReserved: -amt } }, { session });
        }
        return;
      }

      if (decided.booking) {
        const booking = await Booking.findById(decided.booking).session(session);
        const { captured, refunded } = await netPaid(decided.booking, session);
        // An older request not linked to its payment: never refund more than the booking took.
        if (!decided.refundOf && refunded > captured + EPSILON) {
          throw new AppError("This refund is more than the booking's recorded payments. Link it to its payment first.", 409);
        }
        if (booking) {
          const net = r2(captured - refunded);
          const paidAmount = Math.max(0, r2((Number(booking.paidAmount) || 0) - amt));
          await Booking.updateOne({ _id: booking._id }, {
            $set: { paidAmount, paymentStatus: net >= r2(booking.totalAmount) - EPSILON ? "paid" : net > 0 ? "partial" : "refunded" },
          }, { session });
          if (decided.invoice) {
            const invoice = await Invoice.findById(decided.invoice).session(session);
            if (invoice) {
              const paid = Math.max(0, r2((Number(invoice.paid) || 0) - amt));
              const closed = ["Cancelled", "No-Show"].includes(booking.status);
              invoice.paid = paid;
              // A cancelled stay owes nothing more; an active one owes what was handed back.
              if (!closed) invoice.balance = r2((Number(invoice.balance) || 0) + amt);
              invoice.status = closed ? (paid > 0 ? "partial" : "refunded") : (r2(invoice.balance) <= 0 ? "paid" : paid > 0 ? "partial" : "pending");
              await invoice.save({ session, validateBeforeSave: false });
            }
          }
        }
      }
    });
  } finally {
    await session.endSession();
  }
  return { refund: decided };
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
  const query = { ...filter, type: "refund", status: "refund-requested" };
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
    .populate("refundOf", "transactionId amount method createdAt refundReserved")
    .lean();
  const hasMore = rows.length > size;
  const page = hasMore ? rows.slice(0, size) : rows;
  return { data: page, hasMore, nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null, limit: size };
}
