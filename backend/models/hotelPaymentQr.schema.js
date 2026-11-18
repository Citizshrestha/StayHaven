import mongoose from 'mongoose';
import { QR_PROVIDERS } from '../utils/hotelPayments.js';

// A hotel's own payment QR (eSewa, Khalti, or a bank / Fonepay QR) that guests
// scan to pay the hotel directly. Kept out of the Hotel document so hotel
// lookups stay small; Hotel.paymentQrProviders lists which ones exist.
const hotelPaymentQrSchema = new mongoose.Schema(
  {
    hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
    provider: { type: String, enum: QR_PROVIDERS, required: true },
    image: { type: Buffer, required: true },
    mimeType: { type: String, enum: ['image/png', 'image/jpeg', 'image/webp'], required: true },
    // Shown under the QR so the guest can check they are paying the right person.
    payeeName: { type: String, trim: true, maxlength: 120, required: true },
    payeeId: { type: String, trim: true, maxlength: 64, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

hotelPaymentQrSchema.index({ hotel: 1, provider: 1 }, { unique: true });

export const HotelPaymentQr = mongoose.models.HotelPaymentQr || mongoose.model('HotelPaymentQr', hotelPaymentQrSchema);
