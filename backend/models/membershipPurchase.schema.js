import mongoose from 'mongoose';

// One row per membership bought (or renewed). The member's current plan is the
// purchase whose status is 'active' and whose endsAt is still in the future.
// The price, discount and length are copied from the plan when the purchase is
// made, so editing the plan later never changes what a member already paid for.
const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tier: { type: mongoose.Schema.Types.ObjectId, ref: 'Membership', required: true },
  tierName: { type: String, required: true },
  discountPercent: { type: Number, required: true, min: 0, max: 50 },
  billingCycle: { type: String, enum: ['monthly', 'yearly'], required: true },
  pricePaisa: { type: Number, required: true, min: 100, validate: Number.isSafeInteger },
  currency: { type: String, enum: ['NPR'], default: 'NPR' },
  method: { type: String, enum: ['esewa', 'khalti', 'card', 'bank-transfer'], required: true },
  status: {
    type: String,
    enum: ['pending_payment', 'awaiting_verification', 'active', 'superseded', 'expired', 'rejected', 'failed', 'cancelled', 'review'],
    default: 'pending_payment',
    index: true,
  },
  // Set while a purchase is waiting for money, so one member cannot start two
  // purchases at once.
  openKey: String,
  // Only one active membership per member. A renewal replaces the old row.
  activeKey: String,
  startsAt: Date,
  endsAt: Date,
  renewalOf: { type: mongoose.Schema.Types.ObjectId, ref: 'MembershipPurchase' },
  paymentAttempt: { type: mongoose.Schema.Types.ObjectId },
  paymentReference: String,
  paidAt: Date,
  bank: {
    reference: { type: String, trim: true, maxlength: 80 },
    referenceKey: String,
    submittedAt: Date,
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: Date,
    rejectReason: { type: String, maxlength: 300 },
    // Screenshot of the transfer the member attached (Cloudinary id or a PaymentProof kept in the database).
    proof: {
      publicId: String,
      ref: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentProof' },
      uploadedAt: Date,
    },
  },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cancelledAt: Date,
  cancelReason: { type: String, maxlength: 300 },
  reviewReason: String,
  extendedDays: { type: Number, default: 0 },
  confirmationSentAt: Date,
}, { timestamps: true });

schema.index({ openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } });
schema.index({ activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } });
schema.index({ 'bank.referenceKey': 1 }, { unique: true, partialFilterExpression: { 'bank.referenceKey': { $type: 'string' } } });
schema.index({ status: 1, endsAt: 1 });
schema.index({ user: 1, createdAt: -1 });

export const MembershipPurchase = mongoose.model('MembershipPurchase', schema);
