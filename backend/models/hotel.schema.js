import mongoose from "mongoose";

// Shown until a hotel writes its own (it can change or clear them).
export const DEFAULT_HOUSE_RULES = "Smoking is prohibited inside guest rooms.\nGuests are responsible for personal belongings and any damage to property.";

const hotelSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  description: {
    type: String,
    required: true,
    trim: true,
  },
  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  company: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Company",
    required: true,
    index: true,
  },
  propertyManager: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },
  location: {
    city: {
      type: String,
      required: true,
      trim: true,
    },
    country: {
      type: String,
      default: "",
      trim: true,
    },
    address: {
      type: String,
      required: true,
      trim: true,
    },
    coordinates: {
      latitude: { type: Number },
      longitude: { type: Number },
    },
  },
  category: {
    type: String,
    enum: ['Hotel', 'Resort', 'Villa', 'Apartment', 'Guest House', 'Hostel'],
    required: true,
  },
  rating: {
    type: Number,
    default: 0,
    min: 0,
    max: 5,
  },
  reviewCount: {
    type: Number,
    default: 0,
  },
  starRating: {
    type: Number,
    enum: [1, 2, 3, 4, 5],
    required: true,
  },
  priceRange: {
    min: {
      type: Number,
      required: true,
    },
    max: {
      type: Number,
      required: true,
    },
  },
  // The hotel's own logo (Cloudinary URL), shown in the hotel dashboard sidebar.
  logo: {
    type: String,
    default: '',
    trim: true,
    maxlength: 500,
  },
  images: {
    type: [String],
    required: true,
    validate: {
      validator: function (v) {
        return v && v.length > 0;
      },
      message: 'At least one image is required'
    }
  },
  amenities: {
    type: [String],
    default: [],
  },
  policies: {
    checkIn: {
      type: String,
      default: "2:00 PM",
    },
    checkOut: {
      type: String,
      default: "12:00 PM",
    },
    cancellationPolicy: {
      type: String,
      default: "Free cancellation up to 24 hours before check-in",
    },
    petPolicy: {
      type: String,
      default: "Pets not allowed",
    },
    // Refund on cancellation (utils/cancellationPolicy.js). Unset = the
    // StayHaven default (48 h full, 24–48 h 50%).
    refund: {
      fullRefundHours: { type: Number, min: 0, max: 720 },
      partRefundHours: { type: Number, min: 0, max: 720 },
      partRefundPercent: { type: Number, min: 0, max: 100 },
    },
    // The hotel's own rules for guests (smoking, quiet hours, visitors...).
    houseRules: {
      type: String,
      maxlength: 1000,
      default: DEFAULT_HOUSE_RULES,
    },
  },
  contact: {
    phone: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: true,
    },
    website: {
      type: String,
    },
  },
  bankTransferAccount: {
    enabled: { type: Boolean, default: false },
    accountName: { type: String, trim: true, maxlength: 120 },
    bankName: { type: String, trim: true, maxlength: 120 },
    accountNumber: { type: String, trim: true, maxlength: 64 },
    branch: { type: String, trim: true, maxlength: 120 },
  },
  // Automatic emails to guests about their stay (Reception → Guest emails).
  // Hour is the hotel's local time (company timezone) the email goes out.
  guestReminders: {
    arrival: {
      enabled: { type: Boolean, default: true },
      hour: { type: Number, default: 10, min: 6, max: 21 },
    },
    checkout: {
      enabled: { type: Boolean, default: true },
      hour: { type: Number, default: 7, min: 6, max: 21 },
    },
    afterStay: {
      enabled: { type: Boolean, default: true },
      hour: { type: Number, default: 11, min: 6, max: 21 },
    },
  },
  // When the superadmin last approved the hotel; the listing fee is pro-rated from here.
  approvedAt: { type: Date },
  // Monthly listing fee for this hotel only, in paisa; null means the platform default.
  listingFeePaisa: { type: Number, default: null, min: 0, max: 100000000 },
  // Which payment QRs the hotel has uploaded (images live in HotelPaymentQr).
  paymentQrProviders: { type: [{ type: String, enum: ['esewa', 'khalti', 'bank'] }], default: [] },
  // Restaurant bill configuration (dine-in + takeaway tabs). Menu prices are
  // tax-exclusive; VAT is applied on top, matching existing invoices.
  restaurantBilling: {
    taxRate: { type: Number, default: 13, min: 0, max: 50 },
    serviceChargeRate: { type: Number, default: 0, min: 0, max: 30 },
    taxOnServiceCharge: { type: Boolean, default: true },
  },
  // Seller details printed on the hotel's tax invoices (Billing settings).
  // Empty fields fall back to the company's legal name and PAN and to the
  // hotel's own address. The prefix starts each invoice number, so hotels
  // that share one PAN can keep their series apart.
  taxInvoice: {
    legalName: { type: String, trim: true, maxlength: 200 },
    pan: { type: String, trim: true, maxlength: 9 },
    address: { type: String, trim: true, maxlength: 300 },
    prefix: { type: String, trim: true, maxlength: 10 },
    updatedAt: { type: Date },
  },
  // Counter QR for takeaway: one per hotel, printed at the counter or entrance.
  // The token is never returned unless a query asks for it ('+counterQr.token').
  counterQr: {
    token: { type: String, select: false },
    isActive: { type: Boolean, default: false },
    createdAt: { type: Date },
  },
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'suspended'],
    default: 'pending',
  },
  // Why the platform last changed `status` (e.g. the rejection reason).
  statusReason: { type: String, maxlength: 500, trim: true },
  statusChangedAt: { type: Date },
  isActive: {
    type: Boolean,
    default: true,
  },
  // Deleted hotels are kept (bookings and invoices point at them) but hidden
  // from Hotel Management, the public site and the hotel dashboards.
  deletedAt: { type: Date, default: null, index: true },
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  featured: {
    type: Boolean,
    default: false,
  },
  totalRooms: {
    type: Number,
    default: 0,
  },
  availableRooms: {
    type: Number,
    default: 0,
  },
  // Statistics
  totalBookings: {
    type: Number,
    default: 0,
  },
  totalRevenue: {
    type: Number,
    default: 0,
  },
}, { timestamps: true });

// Index for search optimization
hotelSchema.index({ name: 'text', description: 'text' });
hotelSchema.index({ 'location.city': 1 });
hotelSchema.index({ category: 1 });
hotelSchema.index({ starRating: 1 });
hotelSchema.index({ rating: -1 });
hotelSchema.index({ owner: 1 });
hotelSchema.index({ 'counterQr.token': 1 }, { unique: true, partialFilterExpression: { 'counterQr.token': { $type: 'string' } } });

export const Hotel = mongoose.model("Hotel", hotelSchema);
