import mongoose from "mongoose";

// Access tokens ended early (by signing out). Only a SHA-256 of the token is
// kept, and MongoDB deletes each entry once the token would have expired anyway.
const revokedTokenSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);

revokedTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RevokedToken = mongoose.models.RevokedToken || mongoose.model("RevokedToken", revokedTokenSchema);
