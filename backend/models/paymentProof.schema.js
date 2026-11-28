import mongoose from "mongoose";

// A screenshot a guest attached to a bank-transfer / QR payment. It is stored
// privately on Cloudinary (only signed links work) and can be used once.
const paymentProofSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    publicId: { type: String, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const PaymentProof = mongoose.models.PaymentProof || mongoose.model("PaymentProof", paymentProofSchema);
