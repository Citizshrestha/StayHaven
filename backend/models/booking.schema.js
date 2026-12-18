import { stayNights } from '../utils/stayNights.js';
import mongoose from "mongoose";
import { normalizeRule, ruleForHotel } from "../utils/cancellationPolicy.js";
import { randomUUID } from "node:crypto";

const bookingSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: false,   // optional — walk-in guests may not have a user account
  },
  // Inline guest details for walk-in / anonymous bookings
  guestInfo: {
    name:    { type: String, trim: true },
    phone:   { type: String, trim: true },
    email:   { type: String, trim: true, lowercase: true },
    idType:  { type: String, trim: true },
    idNumber:{ type: String, trim: true },
  },
  // Who the stay's tax invoice is made out to, when it isn't the guest
  // (e.g. a company with a PAN). Set at the desk before check-out.
  billTo: {
    name:    { type: String, trim: true, maxlength: 200 },
    address: { type: String, trim: true, maxlength: 300 },
    pan:     { type: String, trim: true, maxlength: 9 },
  },
  hotel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Hotel",
    required: true,
  },
  company: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Company",
    required: true,
  },
  room: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Room",
    required: true,
  },
  checkIn: {
    type: Date,
    required: true,
  },
  checkOut: {
    type: Date,
    required: true,
  },
  guests: {
    adults: {
      type: Number,
      required: true,
      min: 1,
      max: 10,
    },
    children: {
      type: Number,
      default: 0,
      min: 0,
      max: 8,
    },
  },
  totalAmount: {
    type: Number,
    required: true,
  },
  currency: {
    type: String,
    // StayHaven trades in Nepali rupees only. Older records may still say USD,
    // which was the previous default label; `npm run migrate:currency` fixes them.
    default: 'NPR',
    enum: ['USD', 'EUR', 'GBP', 'INR', 'NPR'],
  },
  status: {
    type: String,
    enum: ['Pending', 'Confirmed', 'Checked-In', 'Checked-Out', 'Cancelled', 'No-Show'],
    default: 'Pending',
  },
  paymentStatus: {
    type: String,
    enum: ['unpaid', 'partial', 'paid', 'refunded'],
    default: 'unpaid',
  },
  paymentReference: { type: String },
  paymentMethod: { type: String },
  // Whose account the guest's online payment went to. Set from now on: 'hotel'
  // (the hotel's own Khalti/eSewa). Unset on older bookings, where online
  // payments went to StayHaven (see platformFinance.isCollectedByStayHaven).
  paymentCollector: { type: String, enum: ['hotel', 'stayhaven'] },
  paidAmount: { type: Number, default: 0 },
  paidAt: { type: Date },
  paymentHoldExpiresAt: { type: Date },
  directHoldKey: { type: String, unique: true, sparse: true },
  directHoldFingerprint: { type: String, select: false },
  directReceiptAt: { type: Date },
  paymentLockVersion: { type: Number, default: 0 },
  priceBreakdown: {
    subtotalPaisa: Number,
    taxPaisa: Number,
    totalPaisa: Number,
    taxRate: Number,
    // Member discount already taken off subtotalPaisa (informational).
    listPricePaisa: Number,
    discountPaisa: Number,
    discountPercent: Number,
  },
  // The hotel's cancellation rule when this booking was made, so a later
  // change to the hotel's rule never changes this guest's refund.
  cancellationRule: {
    type: new mongoose.Schema({
      fullRefundHours: Number,
      partRefundHours: Number,
      partRefundPercent: Number,
    }, { _id: false }),
    default: undefined,
  },
  confirmationCode: {
    type: String,
    unique: true,
    sparse: true,
  },
  specialRequests: {
    type: String,
    maxlength: 500,
  },
  // When the guest actually arrived and left (the guest register needs both
  // times). Set whenever the status changes; see the hooks below.
  checkedInAt: { type: Date },
  checkedOutAt: { type: Date },
  // When the front desk was told this stay is past its check-out date but
  // still owes money (so it was not checked out automatically). Once per stay.
  overdueDueNoticeAt: {
    type: Date,
    default: null,
  },
  cancellationReason: {
    type: String,
    maxlength: 500,
  },
  cancelledAt: {
    type: Date,
  },
  // Preserve the decision even when the amount is zero or the stay is later refunded.
  cancellationRefund: {
    type: new mongoose.Schema({
      amount: { type: Number, required: true, min: 0 },
      percentage: { type: Number, required: true, min: 0, max: 100 },
      policy: { type: String, required: true },
      byHotel: { type: Boolean, required: true },
    }, { _id: false }),
    default: undefined,
  },
  cancelledBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },
  bookingSource: {
    type: String,
    enum: ['web', 'mobile', 'admin', 'api', 'Website', 'Agoda', 'Booking.com', 'Walk-in', 'Expedia'],
    default: 'web',
  },
  bookingId: {
    type: String,
    unique: true,
    sparse: true,
  },
  guest: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Guest",
  },
  durationNights: {
    type: Number,
    default: 1,
  },
  isVip: {
    type: Boolean,
    default: false,
  },
  earlyCheckinRequested: {
    type: Boolean,
    default: false,
  },
  expectedArrivalTime: {
    type: String,
  },
}, { timestamps: true });

// The actual arrival and departure times, for the guest register.
function stampStatusTime(target, status) {
  const now = new Date();
  if (status === "Checked-In" && !target.checkedInAt) target.checkedInAt = now;
  if (status === "Checked-Out" && !target.checkedOutAt) target.checkedOutAt = now;
}

// Updates that change the status by query (e.g. the overnight check-out) get the same times.
bookingSchema.pre(["findOneAndUpdate", "updateOne", "updateMany"], function () {
  const update = this.getUpdate();
  if (!update || Array.isArray(update)) return;
  const status = update.$set?.status ?? update.status;
  if (status !== "Checked-In" && status !== "Checked-Out") return;
  const field = status === "Checked-In" ? "checkedInAt" : "checkedOutAt";
  if (update.$set?.[field] !== undefined || update[field] !== undefined) return;
  update.$set = { ...(update.$set || {}), [field]: new Date() };
  this.setUpdate(update);
});

// Auto-generate bookingId with collision handling
bookingSchema.pre("save", async function () {
  if (!this.bookingId) {
    // Globally unique across properties, concurrent requests and transaction retries.
    this.bookingId = `#BK-${randomUUID().toUpperCase()}`;
  }
  if (this.isNew && this.hotel && !normalizeRule(this.cancellationRule)) {
    try {
      const hotel = await mongoose.model("Hotel").findById(this.hotel).select("policies.refund").session(this.$session() || null).lean();
      this.cancellationRule = ruleForHotel(hotel);
    } catch {
      this.cancellationRule = ruleForHotel(null);
    }
  }
  if (this.isModified('status')) stampStatusTime(this, this.status);
  if (this.checkIn && this.checkOut && !this.isModified('durationNights') &&
      (this.isNew || this.isModified('checkIn') || this.isModified('checkOut') || !this.durationNights)) {
    this.durationNights = stayNights(this.checkIn, this.checkOut);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// INDEXES FOR PRODUCTION PERFORMANCE
// ═════════════════════════════════════════════════════════════════════════════

// Core lookups
bookingSchema.index({ user: 1, status: 1 }, { sparse: true });
bookingSchema.index({ guest: 1, status: 1 });
bookingSchema.index({ hotel: 1, guest: 1, status: 1 }); // scoped guest page and missing links

// Room availability checks (critical for conflict prevention)
bookingSchema.index({ room: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ room: 1, status: 1, checkIn: 1, checkOut: 1 });

// Dashboard queries - today's check-ins/check-outs
bookingSchema.index({ hotel: 1, status: 1, checkIn: 1 });
bookingSchema.index({ hotel: 1, status: 1, checkOut: 1 });
bookingSchema.index({ hotel: 1, status: 1, updatedAt: -1 });
bookingSchema.index({ hotel: 1, paymentStatus: 1, status: 1 });

// Company-level aggregations
bookingSchema.index({ company: 1, status: 1 });
bookingSchema.index({ company: 1, createdAt: -1 });
bookingSchema.index({ company: 1, checkIn: 1, status: 1 });

// Date-based queries for reports
bookingSchema.index({ createdAt: -1 });
bookingSchema.index({ checkIn: 1, status: 1 });
bookingSchema.index({ checkOut: 1, status: 1 });

// Compound index for reception dashboard (most common query)
bookingSchema.index({ hotel: 1, checkIn: 1, checkOut: 1, status: 1 });

// Text search for guest info
bookingSchema.index({ "guestInfo.name": "text", bookingId: "text" });

export const Booking = mongoose.model("Booking", bookingSchema);

