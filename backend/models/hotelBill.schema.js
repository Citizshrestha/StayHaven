import mongoose from 'mongoose';

// StayHaven's monthly bill to a hotel. Amounts are integer paisa.
//  - commission: StayHaven's share of the room price of stays it brought in
//    (website bookings) that the guest paid to the hotel directly (its
//    own Khalti/eSewa, bank, QR or desk), on the money the hotel kept
//  - listing fee: optional flat monthly fee, pro-rated for part-months
//  - VAT on both
// One live bill per hotel and month; a voided bill can be replaced.
export const BILL_STATUSES = ['due', 'payment_submitted', 'paid', 'no_charge', 'void'];

const lineSchema = new mongoose.Schema({
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
  reference: { type: String, default: '' },
  guestName: { type: String, default: '' },
  checkIn: Date,
  checkOut: Date,
  paymentMethod: { type: String, default: '' },
  // 'stay': a completed stay. 'late_cancellation': the guest cancelled too late
  // for a full refund, so the hotel kept part (or all) of the money.
  kind: { type: String, enum: ['stay', 'late_cancellation'], default: 'stay' },
  // Money the hotel kept after refunds (paisa); commission is on that share only.
  keptPaisa: { type: Number, min: 0 },
  // Commissionable room price (the kept share of the room price, before VAT).
  roomChargePaisa: { type: Number, required: true, min: 0 },
  ratePercent: { type: Number, required: true, min: 0, max: 100 },
  commissionPaisa: { type: Number, required: true, min: 0 },
}, { _id: false });

const hotelBillSchema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company' },
  hotelName: { type: String, required: true },
  number: { type: String, required: true },
  periodKey: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
  periodStart: { type: Date, required: true },
  periodEnd: { type: Date, required: true },

  lines: { type: [lineSchema], default: [] },
  commissionPaisa: { type: Number, required: true, min: 0 },
  listingFeePaisa: { type: Number, required: true, min: 0 },
  listingFeeMonthlyPaisa: { type: Number, required: true, min: 0 },
  listedDays: { type: Number, required: true, min: 0 },
  daysInMonth: { type: Number, required: true },
  vatRate: { type: Number, required: true },
  vatPaisa: { type: Number, required: true, min: 0 },
  totalPaisa: { type: Number, required: true, min: 0 },

  status: { type: String, enum: BILL_STATUSES, required: true },
  issuedAt: { type: Date, required: true },
  dueAt: { type: Date, required: true },

  email: {
    sentAt: Date,
    attempts: { type: Number, default: 0 },
    lastError: String,
    nextAttemptAt: Date,
    lockedUntil: Date,
  },
  reminders: { beforeDueAt: Date, onDueAt: Date, overdueAt: Date },

  payment: {
    method: { type: String, enum: ['bank-transfer', 'qr', 'cash', 'other'] },
    reference: String,
    note: String,
    submittedAt: Date,
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    confirmedAt: Date,
    confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  rejections: [{
    _id: false,
    at: Date,
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reference: String,
    reason: String,
  }],
  voidedAt: Date,
  voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  voidReason: String,
  replaces: { type: mongoose.Schema.Types.ObjectId, ref: 'HotelBill' },
}, { timestamps: true });

hotelBillSchema.index({ hotel: 1, periodKey: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['due', 'payment_submitted', 'paid', 'no_charge'] } } });
hotelBillSchema.index({ status: 1, dueAt: 1 });
hotelBillSchema.index({ periodKey: 1, status: 1 });
hotelBillSchema.index({ 'email.sentAt': 1, 'email.nextAttemptAt': 1 });
hotelBillSchema.index({ number: 1 });
hotelBillSchema.index({ 'lines.booking': 1 });

export const HotelBill = mongoose.models.HotelBill || mongoose.model('HotelBill', hotelBillSchema);
