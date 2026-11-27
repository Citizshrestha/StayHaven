import mongoose from 'mongoose';

// A hotel's own Khalti or eSewa merchant account. Guests' payments for that
// hotel go straight into it; StayHaven never holds the money.
//
// Records are never deleted: a payment started with an account must still be
// checked against that same account after the hotel changes or removes it.
// Only one account per hotel and gateway is active at a time.
const sealedSchema = new mongoose.Schema({
  v: Number, kid: String, iv: String, tag: String, data: String,
}, { _id: false });

const schema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company' },
  gateway: { type: String, enum: ['khalti', 'esewa'], required: true },
  // The gateway environment the keys belong to (StayHaven's KHALTI_ENV / ESEWA_ENV when connected).
  environment: { type: String, enum: ['sandbox', 'production'], required: true },
  secret: { type: sealedSchema, required: true, select: false },
  // eSewa merchant code (not secret, but must match the secret).
  productCode: { type: String, trim: true, maxlength: 100 },
  // Last 4 characters of the secret, so staff can tell which key is saved.
  secretHint: { type: String, maxlength: 8 },
  status: { type: String, enum: ['active', 'retired'], default: 'active', index: true },
  connectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  connectedAt: { type: Date, default: Date.now },
  retiredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  retiredAt: Date,
  retiredReason: { type: String, enum: ['replaced', 'disconnected'] },
  checkedAt: Date,
}, { timestamps: true });

schema.index({ hotel: 1, gateway: 1 }, { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_account_per_gateway' });

export const HotelGatewayAccount = mongoose.model('HotelGatewayAccount', schema);
