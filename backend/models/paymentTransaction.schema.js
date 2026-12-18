import crypto from "crypto";
import mongoose from "mongoose";

/**
 * PaymentTransaction — full lifecycle of a payment operation.
 *
 * States:
 *   pending → captured → settled
 *   refund-requested → refund-approved → refunded (confirmed return only)
 *   captured → disputed → resolved
 */
const paymentTransactionSchema = new mongoose.Schema(
  {
    hotel: { type: mongoose.Schema.Types.ObjectId, ref: "Hotel", required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: false },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: "Invoice" },
    guest: { type: mongoose.Schema.Types.ObjectId, ref: "Guest" },
    // Restaurant tab (dine-in / takeaway) this payment settles.
    diningSession: { type: mongoose.Schema.Types.ObjectId, ref: "DiningSession" },

    transactionId: { type: String, unique: true, sparse: true }, // TXN-<uuid> (older rows: TXN-1000xx)
    // The staff member's retry key for one payment (from the Idempotency-Key
    // header, scoped to them and the endpoint). A retry finds this row and
    // gets the original result back instead of recording a second payment.
    operationKey: { type: String, maxlength: 300 },
    type: {
      type: String,
      enum: ["capture", "refund", "adjustment", "dispute"],
      required: true,
    },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "NPR", enum: ["USD", "EUR", "GBP", "INR", "NPR"] },
    method: {
      type: String,
      enum: ["cash", "credit-card", "debit-card", "bank-transfer", "upi", "online", "khalti", "khalti-mock", "esewa", "esewa-mock", "card"],
      default: "cash",
    },
    reference: { type: String, trim: true }, // external ref / receipt number
    // Screenshot the guest attached to a bank-transfer / QR payment (private on Cloudinary).
    proof: { publicId: { type: String }, ref: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentProof" }, uploadedAt: { type: Date } },
    // Whose account received it: the hotel's own, or StayHaven's (memberships
    // and online payments made before hotels connected their own accounts).
    collectedBy: { type: String, enum: ["hotel", "stayhaven"] },
    paymentAttempt: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletPaymentAttempt' },

    status: {
      type: String,
      enum: [
        "pending",       // capture initiated
        "captured",      // payment confirmed
        "settled",       // reconciled / end-of-day
        "refund-requested",
        "refund-approved",
        "refund-failed",
        "refund-uncertain",
        "refund-review",
        "refunded",
        "disputed",
        "resolved",      // dispute resolved
        "failed",
      ],
      default: "pending",
    },

    // Refund / dispute metadata
    // A refund row points at the capture it gives money back from.
    refundOf: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentTransaction" },
    cancellationRefund: { type: mongoose.Schema.Types.ObjectId, ref: "Refund" },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    approvedAt: Date,
    payoutMethod: { type: String, enum: ["cash", "card", "bank-transfer", "khalti", "esewa", "upi"] },
    payoutReference: { type: String, maxlength: 100 },
    payoutOutcome: { type: String, enum: ["sent", "failed", "uncertain"] },
    payoutRecordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    payoutRecordedAt: Date,
    // On a capture: confirmed returns plus all outstanding refund requests.
    refundReserved: { type: Number, default: 0, min: 0 },
    refundReason: { type: String, maxlength: 500 },
    disputeReason: { type: String, maxlength: 500 },
    resolution: { type: String, maxlength: 500 },
    resolvedAt: { type: Date },

    // Audit
    processedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    processedByName: { type: String },
    notes: { type: String, maxlength: 1000 },
  },
  { timestamps: true }
);

// New transaction ids are random (the same TXN-<uuid> form wallet captures
// use), so concurrent inserts, in one company or across companies, never
// propose the same id. Ids already stored are left as they are.
paymentTransactionSchema.pre("save", function () {
  if (!this.transactionId) this.transactionId = `TXN-${crypto.randomUUID()}`;
});

// ═════════════════════════════════════════════════════════════════════════════
// INDEXES FOR PRODUCTION PERFORMANCE
// ═════════════════════════════════════════════════════════════════════════════

// Core lookups
// (transactionId already has a unique index via the field definition above)
paymentTransactionSchema.index({ booking: 1, createdAt: -1 });
paymentTransactionSchema.index({ paymentAttempt: 1 }, { unique: true, partialFilterExpression: { paymentAttempt: { $type: 'objectId' } } });
paymentTransactionSchema.index({ booking: 1, type: 1, status: 1 });
paymentTransactionSchema.index({ diningSession: 1 }, { sparse: true });
paymentTransactionSchema.index({ operationKey: 1 }, { unique: true, partialFilterExpression: { operationKey: { $type: "string" } } });

// Dashboard and reporting queries
paymentTransactionSchema.index({ company: 1, status: 1 });
paymentTransactionSchema.index({ company: 1, createdAt: -1 });
paymentTransactionSchema.index({ company: 1, type: 1, status: 1 });

paymentTransactionSchema.index({ hotel: 1, createdAt: -1 });
paymentTransactionSchema.index({ hotel: 1, status: 1, createdAt: -1 });

// Refund workflow queries
paymentTransactionSchema.index({ status: 1, type: 1 }); // For finding refund requests
paymentTransactionSchema.index({ hotel: 1, status: 1, type: 1 });
paymentTransactionSchema.index({ hotel: 1, type: 1, status: 1, amount: 1 }); // covered lifetime totals
paymentTransactionSchema.index({ hotel: 1, type: 1, status: 1, payoutRecordedAt: 1, createdAt: 1 },
  { partialFilterExpression: { type: "refund" } });
paymentTransactionSchema.index({ hotel: 1, type: 1, status: 1, createdAt: -1, _id: -1 }); // pending refund queue pages
paymentTransactionSchema.index({ refundOf: 1 }, { sparse: true });

// Audit queries
paymentTransactionSchema.index({ processedBy: 1, createdAt: -1 });

// Bank-transfer duplicate-reference protection: the same real bank slip
// number must not be submitted as evidence for two different transactions
// -- neither two pending ones (racing submissions), nor a fresh submission
// reusing a reference that was already approved and paid out (which would
// let one real transfer be claimed against a second booking). Only a
// rejected/failed submission's reference is released for resubmission,
// since that transaction never had real money credited against it. This
// never collides with Khalti/eSewa/card references, which use their own
// provider-id formats and are covered by the transactionId unique index.
paymentTransactionSchema.index(
  { method: 1, reference: 1 },
  {
    unique: true,
    partialFilterExpression: {
      method: "bank-transfer",
      status: { $in: ["pending", "captured"] },
      reference: { $type: "string" },
    },
  }
);

export const PaymentTransaction = mongoose.model("PaymentTransaction", paymentTransactionSchema);
