import mongoose from 'mongoose';

/**
 * TaxInvoice — the legal bill for one stay (VAT Rules 2053, Rule 17): the
 * seller's name, address and PAN, a serial number that runs per hotel and
 * fiscal year, the buyer, every charge of the stay (room and room service),
 * VAT shown on its own, and the payments.
 *
 * Issued once, when the stay checks out, and never edited afterwards: every
 * figure is a copy taken at that moment. A mistake is put right by cancelling
 * the invoice (with a reason; it stays on record and keeps its number) and
 * issuing a new one. Only printing and cancelling change a stored invoice, and
 * invoices can't be deleted.
 */

const partySchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: 200 },
  legalName: { type: String, trim: true, maxlength: 200 },
  address: { type: String, trim: true, maxlength: 300 },
  pan: { type: String, trim: true, maxlength: 9 },
  phone: { type: String, trim: true, maxlength: 40 },
  email: { type: String, trim: true, maxlength: 200 },
}, { _id: false });

const lineSchema = new mongoose.Schema({
  kind: { type: String, enum: ['room', 'roomService', 'restaurant', 'serviceCharge'], required: true },
  description: { type: String, required: true, maxlength: 300 },
  quantity: { type: Number, required: true },
  unit: { type: String, maxlength: 20 },
  rate: { type: Number, required: true },
  // quantity × rate, before discount and VAT.
  amount: { type: Number, required: true },
  vatRate: { type: Number, default: 0 },
}, { _id: false });

const discountSchema = new mongoose.Schema({
  description: { type: String, maxlength: 200 },
  amount: { type: Number, required: true },
}, { _id: false });

const vatSchema = new mongoose.Schema({
  rate: { type: Number, required: true },
  taxable: { type: Number, required: true },
  vat: { type: Number, required: true },
}, { _id: false });

const paymentSchema = new mongoose.Schema({
  method: { type: String, maxlength: 40 },
  amount: { type: Number },
}, { _id: false });

const printSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  byName: { type: String, maxlength: 120 },
}, { _id: false });

const taxInvoiceSchema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required() { return !this.diningSession; } },
  diningSession: { type: mongoose.Schema.Types.ObjectId, ref: 'DiningSession',
    validate() { return !this.booking && this.receiptNumber > 0; } },
  receiptNumber: Number,
  guest: { type: mongoose.Schema.Types.ObjectId, ref: 'Guest' },

  // "2083/84-0001", or "THM-2083/84-0001" with the hotel's prefix.
  number: { type: String, required: true },
  fiscalYear: { type: String, required: true },
  serial: { type: Number, required: true, min: 1 },
  prefix: { type: String, default: '' },
  // "TAX INVOICE" when VAT is charged, otherwise "INVOICE".
  title: { type: String, required: true },

  issuedAt: { type: Date, required: true },
  issuedBs: {
    year: { type: Number, required: true },
    month: { type: Number, required: true },
    day: { type: Number, required: true },
  },
  issuedDateBs: { type: String, required: true }, // "2083-08-29"
  issuedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  issuedByName: { type: String, maxlength: 120 },

  seller: { type: partySchema, required: true },
  buyer: { type: partySchema, required: true },
  stay: {
    bookingRef: String,
    roomNumber: String,
    roomType: String,
    checkIn: Date,
    checkOut: Date,
    nights: Number,
    adults: Number,
    children: Number,
  },

  lines: { type: [lineSchema], default: [] },
  discounts: { type: [discountSchema], default: [] },
  vat: { type: [vatSchema], default: [] },
  totals: {
    gross: { type: Number, required: true },
    discount: { type: Number, required: true },
    taxable: { type: Number, required: true },
    nonTaxable: { type: Number, required: true },
    vat: { type: Number, required: true },
    total: { type: Number, required: true },
    inWords: { type: String, required: true },
  },
  payments: { type: [paymentSchema], default: [] },
  paid: { type: Number, required: true },
  balance: { type: Number, required: true },

  // Where the figures came from, for audit.
  sources: {
    roomInvoices: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Invoice' }],
    diningSessions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DiningSession' }],
  },

  status: { type: String, enum: ['issued', 'cancelled'], default: 'issued' },
  cancelledAt: { type: Date },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cancelledByName: { type: String, maxlength: 120 },
  cancelReason: { type: String, maxlength: 300 },
  // A full reversal references the frozen lines, parties and tax of this invoice.
  creditNote: {
    number: String, fiscalYear: String, issuedDateBs: String, issuedAt: Date,
    year: Number, month: Number,
  },
  creditPrintCount: Number,
  creditPrints: { type: [printSchema], default: undefined },
  // A replacement issued after a cancellation, and the invoice it replaces.
  replaces: { type: mongoose.Schema.Types.ObjectId, ref: 'TaxInvoice' },
  replacesNumber: { type: String },

  // The first print is the original; every later one is "Copy of Original – n".
  printCount: { type: Number, default: 0 },
  prints: { type: [printSchema], default: [] },
}, { timestamps: true });

// One series per hotel and fiscal year, with no number used twice.
taxInvoiceSchema.index({ hotel: 1, fiscalYear: 1, serial: 1 }, { unique: true });
// Install both before retiring the old booking-only index on existing databases.
for (const field of ['booking', 'diningSession']) {
  taxInvoiceSchema.index({ [field]: 1 }, {
    name: 'issued_' + field, unique: true,
    partialFilterExpression: { status: 'issued', [field]: { $type: 'objectId' } },
  });
}
taxInvoiceSchema.index({ booking: 1, issuedAt: -1 });
taxInvoiceSchema.index({ hotel: 1, issuedAt: -1 });
taxInvoiceSchema.index({ hotel: 1, 'issuedBs.year': 1, 'issuedBs.month': 1, serial: 1 });
taxInvoiceSchema.index({ hotel: 1, 'creditNote.year': 1, 'creditNote.month': 1 });

// ── Issued invoices can't be changed or deleted ──────────────────────────────
// What may change after issue: the print record and the cancellation.
const CHANGEABLE = new Set(['printCount', 'prints', 'status', 'cancelledAt', 'cancelledBy', 'cancelledByName', 'cancelReason', 'updatedAt']);
const LOCKED_MESSAGE = 'An issued tax invoice cannot be changed. Cancel it and issue a new one.';

const touchedPaths = (update) => {
  const paths = [];
  for (const [key, value] of Object.entries(update || {})) {
    if (key.startsWith('$')) {
      if (key === '$setOnInsert') continue;
      for (const path of Object.keys(value || {})) paths.push(path);
    } else {
      paths.push(key);
    }
  }
  return paths.map((p) => p.split('.')[0]);
};

function guardUpdate() {
  const update = this.getUpdate();
  if (Array.isArray(update)) throw new Error(LOCKED_MESSAGE);
  const cancelling = this.getFilter().status === 'issued' && update.$set?.status === 'cancelled'
    && update.$set?.creditNote?.number;
  const allowed = new Set(['printCount', 'prints', 'updatedAt', 'creditPrintCount', 'creditPrints']);
  if (cancelling) {
    for (const key of CHANGEABLE) allowed.add(key);
    allowed.add('creditNote');
  }
  const bad = touchedPaths(update).filter((p) => !allowed.has(p));
  if (bad.length) throw new Error(`${LOCKED_MESSAGE} (${bad.join(', ')})`);
  const status = update?.$set?.status ?? update?.status;
  if (status !== undefined && status !== 'cancelled') throw new Error(LOCKED_MESSAGE);
}

taxInvoiceSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], guardUpdate);
taxInvoiceSchema.pre(['replaceOne', 'findOneAndReplace'], function () { throw new Error(LOCKED_MESSAGE); });
taxInvoiceSchema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete'], { document: false, query: true }, function () {
  throw new Error('Tax invoices are kept for the tax records and cannot be deleted. Cancel the invoice instead.');
});
taxInvoiceSchema.pre('deleteOne', { document: true, query: false }, function () {
  throw new Error('Tax invoices are kept for the tax records and cannot be deleted. Cancel the invoice instead.');
});
taxInvoiceSchema.pre('save', function () {
  if (this.isNew) return;
  const bad = this.modifiedPaths({ includeChildren: false }).map((p) => p.split('.')[0]).filter((p) => !['printCount', 'prints', 'updatedAt'].includes(p));
  if (bad.length) throw new Error(`${LOCKED_MESSAGE} (${[...new Set(bad)].join(', ')})`);
  if (this.isModified('status') && this.status !== 'cancelled') throw new Error(LOCKED_MESSAGE);
});

export const TaxInvoice = mongoose.model('TaxInvoice', taxInvoiceSchema);

// The last serial used, per hotel and fiscal year. Moved forward in the same
// transaction that saves the invoice, so a failed issue leaves no gap.
const taxInvoiceCounterSchema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  fiscalYear: { type: String, required: true },
  seq: { type: Number, default: 0 },
});
taxInvoiceCounterSchema.index({ hotel: 1, fiscalYear: 1 }, { unique: true });

export const TaxInvoiceCounter = mongoose.model('TaxInvoiceCounter', taxInvoiceCounterSchema);
