import crypto from "node:crypto";
import mongoose from "mongoose";
import cloudinary from "../config/cloudinary.js";
import { isAllowedImageBuffer } from "../middleware/upload.js";
import { PaymentProof } from "../models/paymentProof.schema.js";
import { AppError } from "../middleware/errorHandler.js";

// Payment screenshots: a guest who pays by QR or bank transfer can attach a
// screenshot of the receipt. Reception sees it next to the reference check.
// Receipts carry names and account numbers, so they are uploaded as
// "authenticated" Cloudinary images: the plain URL doesn't work, only the
// signed links handed to hotel staff do.

const FOLDER = "StayHaven/payment-proofs";

const cloudinaryReady = () => Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

let uploader = async (buffer, publicId) => {
  if (!cloudinaryReady()) throw new AppError("Screenshots can't be uploaded right now. You can still send your payment details without one.", 503);
  const result = await cloudinary.uploader.upload(`data:image/png;base64,${buffer.toString("base64")}`, {
    folder: FOLDER, public_id: publicId, type: "authenticated", resource_type: "image", overwrite: false, timeout: 60000,
  });
  return result.public_id;
};
let signer = (publicId) => cloudinary.url(publicId, { type: "authenticated", sign_url: true, secure: true, resource_type: "image" });

// Tests swap Cloudinary out.
export const setProofStorage = ({ upload, sign } = {}) => {
  if (upload) uploader = upload;
  if (sign) signer = sign;
};

export async function storeProof({ userId, buffer }) {
  if (!isAllowedImageBuffer(buffer)) throw new AppError("The screenshot must be a JPEG, PNG or WEBP image", 400);
  const publicId = await uploader(buffer, crypto.randomUUID());
  const proof = await PaymentProof.create({ user: userId, publicId });
  return { id: String(proof._id) };
}

// Attaches a guest's own, unused screenshot to a payment. No id: no screenshot.
export async function claimProof({ proofId, userId, session } = {}) {
  if (proofId === undefined || proofId === null || proofId === "") return null;
  if (typeof proofId !== "string" || !mongoose.isValidObjectId(proofId)) {
    throw new AppError("That payment screenshot couldn't be found. Attach it again.", 400);
  }
  const proof = await PaymentProof.findOneAndUpdate(
    { _id: proofId, user: userId, usedAt: null },
    { $set: { usedAt: new Date() } },
    { new: true, session },
  );
  if (!proof) throw new AppError("That payment screenshot couldn't be found. Attach it again.", 400);
  return { publicId: proof.publicId, uploadedAt: proof.createdAt };
}

// A link staff can open, or null when the payment has no screenshot.
export const proofUrl = (proof) => {
  if (!proof?.publicId) return null;
  try { return signer(proof.publicId); } catch { return null; }
};
