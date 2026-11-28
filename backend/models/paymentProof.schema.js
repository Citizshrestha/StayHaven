import mongoose from "mongoose";

// A screenshot a guest attached to a bank-transfer / QR payment. It is stored
// privately on Cloudinary (only signed links work) or, when Cloudinary can't
// take it, here in the database (only hotel staff can fetch it). Used once.
const paymentProofSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    publicId: { type: String },
    data: { type: Buffer, select: false },
    contentType: { type: String },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const PaymentProof = mongoose.models.PaymentProof || mongoose.model("PaymentProof", paymentProofSchema);
