import mongoose from 'mongoose';

// Immutable expected amount and ownership survive redirects and process restarts.
const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Membership payments go to StayHaven itself, so they have no hotel or company.
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required() { return this.targetType !== 'membership'; } },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required() { return this.targetType !== 'membership'; } },
  targetType: { type: String, enum: ['booking', 'order', 'invoice', 'tab', 'membership'], required: true },
  targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
  gateway: { type: String, enum: ['esewa', 'khalti'], required: true },
  environment: { type: String, enum: ['sandbox', 'production'], required: true },
  amountPaisa: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  currency: { type: String, enum: ['NPR'], default: 'NPR' },
  idempotencyKey: { type: String, required: true },
  requestHash: { type: String, required: true },
  merchantReference: { type: String, required: true, unique: true },
  providerReference: String,
  merchantProductCode: String,
  // Whose merchant account takes the money: the hotel's own (hotel payments)
  // or StayHaven's (memberships, and hotel payments made before hotels had
  // their own accounts). gatewayAccount is the hotel's account record.
  collector: { type: String, enum: ['hotel', 'stayhaven'] },
  gatewayAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'HotelGatewayAccount' },
  providerTransactionId: String,
  status: { type: String, enum: ['initiated', 'pending', 'succeeded', 'failed', 'cancelled', 'expired', 'review', 'refunded'], default: 'initiated' },
  // At most one unresolved wallet attempt may exist per target, across gateways.
  activeTarget: String,
  checkout: { type: mongoose.Schema.Types.Mixed, select: false },
  initiationStartedAt: Date,
  expiresAt: { type: Date, required: true },
  verifiedAt: Date,
  nextCheckAt: { type: Date, default: Date.now },
  // While claimed, nextCheckAt is the lease expiry, keeping recovery on the due index.
  verificationClaimId: String,
  lastCheckedAt: Date,
  checkCount: { type: Number, default: 0 },
  reviewReason: String,
  notificationPending: { type: Boolean, default: false },
  // Delivery lease: the worker holding notificationClaimId sends the notices
  // until notificationClaimUntil; if it dies, another takes over after that.
  notificationClaimId: String,
  notificationClaimUntil: Date,
  // Channels already delivered ("<status>:<channel>"), so a retry skips them.
  notificationsSent: { type: [String], default: undefined },
}, { timestamps: true });
schema.index({ user: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ gateway: 1, environment: 1, providerReference: 1 }, { unique: true, partialFilterExpression: { providerReference: { $type: 'string' } } });
schema.index({ gateway: 1, environment: 1, providerTransactionId: 1 }, { unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } } });
schema.index({ activeTarget: 1 }, { unique: true, partialFilterExpression: { activeTarget: { $type: 'string' } } });
schema.index({ status: 1, nextCheckAt: 1 });
schema.index({ gateway: 1, status: 1, nextCheckAt: 1, _id: 1 });
schema.index({ status: 1, createdAt: 1 });
schema.index({ targetId: 1, targetType: 1, status: 1 });
schema.index({ notificationPending: 1, notificationClaimUntil: 1 }, { partialFilterExpression: { notificationPending: true } });
export const WalletPaymentAttempt = mongoose.model('WalletPaymentAttempt', schema);
