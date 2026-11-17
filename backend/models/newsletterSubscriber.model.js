import crypto from "crypto";
import mongoose from "mongoose";

const newsletterSubscriberSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      unique: true,
    },
    status: {
      type: String,
      enum: ["subscribed", "unsubscribed"],
      default: "subscribed",
      index: true,
    },
    // Page the visitor signed up from, e.g. "footer".
    source: { type: String, trim: true, maxlength: 40, default: "footer" },
    subscribedAt: { type: Date, default: Date.now },
    unsubscribedAt: { type: Date },
    // Secret used in one-click unsubscribe links.
    unsubscribeToken: {
      type: String,
      default: () => crypto.randomBytes(24).toString("hex"),
      index: true,
    },
  },
  { timestamps: true }
);

export const NewsletterSubscriber = mongoose.model("NewsletterSubscriber", newsletterSubscriberSchema);
