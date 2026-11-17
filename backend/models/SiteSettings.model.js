import mongoose from "mongoose";

const trustBadgeSchema = new mongoose.Schema(
  {
    // An emoji, or one of the icon names the site understands
    // (shield, clock, star, check, card, lock, support, map).
    icon: { type: String, trim: true, maxlength: 40 },
    text: { type: String, trim: true, maxlength: 80 },
    order: { type: Number, default: 0 },
  },
  { _id: false }
);

const siteSettingsSchema = new mongoose.Schema(
  {
    trustBadges: {
      type: [trustBadgeSchema],
      default: [],
    },
    // Guest counts and ratings are computed live by GET /content/stats.
    secureBooking: {
      type: Boolean,
      default: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["draft", "published"],
      default: "published",
      index: true,
    },
    publishedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

siteSettingsSchema.index({ isActive: 1, updatedAt: -1 });

export const SiteSettings = mongoose.model("SiteSettings", siteSettingsSchema);
