import mongoose from "mongoose";

// Emails of accounts a superadmin deleted permanently. Nobody can sign up, be
// added as staff or book with these again. One row per email.
const blockedEmailSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    blockedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    // Who the account was, for the record (the account itself is gone).
    fullname: { type: String, default: null },
    role: { type: String, default: null },
  },
  { timestamps: true },
);

export const BlockedEmail = mongoose.models.BlockedEmail || mongoose.model("BlockedEmail", blockedEmailSchema);
