import mongoose from "mongoose";

// One automatic email to a guest about a stay: the day before arrival, the
// morning of check-out, or the day after leaving (thanks + review link).
// One record per booking and kind, so a reminder is never sent twice, even
// with two servers running.

export const REMINDER_KINDS = ["arrival", "checkout", "after_stay"];
export const REMINDER_STATUSES = ["pending", "sent", "failed", "skipped"];

const guestReminderSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: true },
    hotel: { type: mongoose.Schema.Types.ObjectId, ref: "Hotel", required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "Company" },
    kind: { type: String, enum: REMINDER_KINDS, required: true },
    status: { type: String, enum: REMINDER_STATUSES, default: "pending" },
    email: { type: String, trim: true, lowercase: true, default: "" },
    guestName: { type: String, trim: true, default: "" },
    // When it was meant to go out (hotel time rule), and why it didn't if skipped.
    dueAt: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 200, default: "" },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, maxlength: 200, default: "" },
    sentAt: { type: Date, default: null },
    sendCount: { type: Number, default: 0 },
    // Set when someone at the front desk sent it by hand.
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    sentByName: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

guestReminderSchema.index({ booking: 1, kind: 1 }, { unique: true });
guestReminderSchema.index({ status: 1, nextAttemptAt: 1 });
guestReminderSchema.index({ hotel: 1, createdAt: -1 });
guestReminderSchema.index({ hotel: 1, status: 1, updatedAt: -1 });

export const GuestReminder = mongoose.model("GuestReminder", guestReminderSchema);
