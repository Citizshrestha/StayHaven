import mongoose from "mongoose";

const refundSchema = new mongoose.Schema(
  {
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
    },
    hotel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hotel",
      required: true,
    },
    guest: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      // Desk bookings can have guestInfo on the booking without a user account.
      required() { return this.payer !== "hotel"; },
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      default: "NPR",
    },
    reason: {
      type: String,
      enum: [
        "guest_request",
        "hotel_cancel",
        "system_error",
        "duplicate",
        "chargeback",
        "other",
      ],
      required: true,
    },
    reasonDetail: {
      type: String,
      maxlength: 1000,
    },
    status: {
      type: String,
      enum: [
        "requested",
        "under_review",
        "approved",
        "processed",
        "rejected",
        "chargeback",
      ],
      default: "requested",
      index: true,
    },
    requestedAt: {
      type: Date,
      default: Date.now,
    },
    processedAt: {
      type: Date,
    },
    processedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    khaltiRefRef: {
      type: String,
    },
    // Who returns the money: whoever received it. 'hotel' when the guest paid
    // the hotel (its own Khalti/eSewa, bank, QR or desk); 'stayhaven' for older
    // online payments that went through StayHaven. Unset on older refunds = stayhaven.
    payer: { type: String, enum: ["hotel", "stayhaven"] },
    // How the hotel sent it back, and its reference (receipt or transaction id).
    refundMethod: { type: String, enum: ["khalti", "esewa", "bank-transfer", "cash"] },
    refundReference: { type: String, trim: true, maxlength: 100 },
    // The cancellation can span a deposit and one or more later payments.
    allocations: [{
      _id: false,
      capture: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentTransaction", required: true },
      amount: { type: Number, required: true, min: 0.01 },
    }],
    rejectionReason: {
      type: String,
      maxlength: 500,
    },
  },
  { timestamps: true }
);

// Indexes for production performance
refundSchema.index({ booking: 1 });
refundSchema.index({ hotel: 1, status: 1 });
refundSchema.index({ status: 1, requestedAt: -1 });
refundSchema.index({ guest: 1, status: 1 });
refundSchema.index({ createdAt: -1 });

export const Refund = mongoose.model("Refund", refundSchema);
