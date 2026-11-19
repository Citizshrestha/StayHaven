import mongoose from "mongoose";

// Email addresses that asked not to get stay reminder emails. Keyed by
// address, so it works for guests without an account (front-desk bookings)
// as well as for signed-in guests (Settings in the guest dashboard).
const emailOptOutSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    stayReminders: { type: Boolean, default: false },
    source: { type: String, enum: ["email-link", "guest-settings"], default: "email-link" },
  },
  { timestamps: true }
);

export const EmailOptOut = mongoose.model("EmailOptOut", emailOptOutSchema);
