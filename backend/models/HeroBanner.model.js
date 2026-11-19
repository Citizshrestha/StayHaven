import mongoose from "mongoose";

export const BANNER_PLACEMENTS = ["home", "hotels", "destinations", "offers", "memberships", "about", "contact", "auth", "help"];

const heroBannerSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    subtitle: {
      type: String,
      required: true,
      trim: true,
    },
    // Page headers (placement other than "home") don't need a button.
    ctaText: {
      type: String,
      trim: true,
    },
    ctaLink: {
      type: String,
      default: "/",
      trim: true,
    },
    backgroundImage: {
      type: String,
      trim: true,
    },
    eyebrowText: {
      type: String,
      trim: true,
    },
    // Which public page shows this banner. The home page rotates its banners;
    // every other page uses its first published banner as the page header.
    placement: {
      type: String,
      enum: BANNER_PLACEMENTS,
      default: "home",
      // An empty choice in the editor means the home page.
      set: (v) => (typeof v === "string" && v.trim() ? v.trim() : "home"),
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    displayOrder: {
      type: Number,
      default: 0,
    },
    publishedAt: {
      type: Date,
    },
    status: {
      type: String,
      enum: ["draft", "published"],
      default: "draft",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  { timestamps: true }
);

heroBannerSchema.index({ status: 1, isActive: 1, updatedAt: -1 });

export const HeroBanner = mongoose.model("HeroBanner", heroBannerSchema);
