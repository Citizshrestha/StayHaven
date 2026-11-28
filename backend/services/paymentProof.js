import crypto from "node:crypto";
import mongoose from "mongoose";
import cloudinary from "../config/cloudinary.js";
import { isAllowedImageBuffer } from "../middleware/upload.js";
import { PaymentProof } from "../models/paymentProof.schema.js";
import { AppError } from "../middleware/errorHandler.js";

// Payment screenshots: a guest who pays by QR or bank transfer attaches a
// screenshot of the receipt. Reception sees it next to the reference check.
// Receipts carry names and account numbers, so they are uploaded as
// "authenticated" Cloudinary images: the plain URL doesn't work, only the
// signed links handed to hotel staff do. If Cloudinary isn't set up or
// refuses the upload, the image is kept in the database instead and staff
// fetch it through the reception API, so a guest can always attach one.

const FOLDER = "StayHaven/payment-proofs";

const cloudinaryReady = () => Boolean(cloudinary.config().api_secret || (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET));

const typeOf = (buffer) => {
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return "image/png";
  return "image/webp";
};

// Cloudinary rejects with a plain object ({ message, http_code }), not an Error.
const reasonOf = (err) => err?.message || err?.error?.message || (typeof err === "string" ? err : JSON.stringify(err));

let uploader = async (buffer, publicId) => {
  if (!cloudinaryReady()) return null;
  try {
    const result = await cloudinary.uploader.upload(`data:${typeOf(buffer)};base64,${buffer.toString("base64")}`, {
      folder: FOLDER, public_id: publicId, type: "authenticated", resource_type: "image", overwrite: false, timeout: 60000,
    });
    return result.public_id;
  } catch (err) {
    console.error(`[payment-proof] Cloudinary upload failed, keeping the screenshot in the database instead: ${reasonOf(err)}`);
    return null;
  }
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
  const proof = await PaymentProof.create(publicId
    ? { user: userId, publicId }
    : { user: userId, data: buffer, contentType: typeOf(buffer) });
  return { id: String(proof._id) };
}

// Attaches a guest's own, unused screenshot to a payment. Every QR / bank
// payment needs one.
export async function claimProof({ proofId, userId, session } = {}) {
  if (proofId === undefined || proofId === null || proofId === "") {
    throw new AppError("Attach a screenshot of your payment so the hotel can check it.", 400);
  }
  if (typeof proofId !== "string" || !mongoose.isValidObjectId(proofId)) {
    throw new AppError("That payment screenshot couldn't be found. Attach it again.", 400);
  }
  const proof = await PaymentProof.findOneAndUpdate(
    { _id: proofId, user: userId, usedAt: null },
    { $set: { usedAt: new Date() } },
    { new: true, session },
  );
  if (!proof) throw new AppError("That payment screenshot couldn't be found. Attach it again.", 400);
  return { ...(proof.publicId ? { publicId: proof.publicId } : {}), ref: proof._id, uploadedAt: proof.createdAt };
}

// A link staff can open, or null when the payment has no Cloudinary copy.
export const proofUrl = (proof) => {
  if (!proof?.publicId) return null;
  try { return signer(proof.publicId); } catch { return null; }
};

// A screenshot kept in the database: { data, contentType } or null.
export async function proofImage(proof) {
  if (!proof?.ref || proof.publicId) return null;
  const doc = await PaymentProof.findById(proof.ref).select("+data contentType").lean();
  if (!doc?.data) return null;
  const data = Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data.buffer || doc.data);
  return { data, contentType: doc.contentType || "image/png" };
}
