import mongoose from "mongoose";
import { Review } from "../models/review.model.js";
import { Hotel } from "../models/hotel.schema.js";
import { PlatformSettings } from "../models/platformSettings.model.js";

// Words that trigger the profanity auto-flag rule. Kept short and obvious on
// purpose: auto-flagging only routes a review to a human moderator, it never
// rejects one by itself.
export const PROFANITY_WORDS = [
  "fuck",
  "shit",
  "bitch",
  "bastard",
  "asshole",
  "scam",
  "fraud",
  "horrible",
];

export const DEFAULT_AUTO_FLAG_RULES = Object.freeze({
  profanityEnabled: true,
  spamEnabled: true,
  minLength: 20,
  duplicateCheckEnabled: true,
  lowRatingAutoFlag: false,
});

export const loadAutoFlagRules = async () => {
  const settings = await PlatformSettings.findById("singleton").select("autoFlagRules").lean();
  return { ...DEFAULT_AUTO_FLAG_RULES, ...(settings?.autoFlagRules || {}) };
};

/**
 * Apply the superadmin's auto-flag rules to a review draft.
 * `duplicateOf` is the text of the guest's earlier reviews, used by the
 * duplicate-content rule.
 */
export const runAutoFlag = (review, rules, duplicateOf = []) => {
  const autoFlagReasons = [];
  const comment = String(review.comment || "");
  const lower = comment.toLowerCase();

  if (rules.profanityEnabled && PROFANITY_WORDS.some((word) => lower.includes(word))) {
    autoFlagReasons.push("Contains profanity or inappropriate language");
  }

  if (rules.minLength && comment.trim().length < rules.minLength) {
    autoFlagReasons.push(`Review too short (minimum ${rules.minLength} characters)`);
  }

  if (rules.spamEnabled && comment.length > 0) {
    const letters = comment.replace(/[^a-zA-Z]/g, "");
    const upper = (comment.match(/[A-Z]/g) || []).length;
    if (letters.length >= 10 && upper / letters.length > 0.5) {
      autoFlagReasons.push("Excessive use of capital letters (spam pattern)");
    }
    if (/(.)\1{4,}/.test(comment)) {
      autoFlagReasons.push("Repeated character spam pattern detected");
    }
    if (/https?:\/\/|www\./i.test(comment)) {
      autoFlagReasons.push("Contains a link (spam pattern)");
    }
  }

  if (rules.duplicateCheckEnabled) {
    const normalized = lower.replace(/\s+/g, " ").trim();
    if (normalized && duplicateOf.some((text) => String(text).toLowerCase().replace(/\s+/g, " ").trim() === normalized)) {
      autoFlagReasons.push("Duplicate of an earlier review");
    }
  }

  if (rules.lowRatingAutoFlag && Number(review.rating) <= 2) {
    autoFlagReasons.push("Low rating requires manual review");
  }

  return { shouldFlag: autoFlagReasons.length > 0, autoFlagReasons };
};

/**
 * Recompute a hotel's public rating and review count from its approved
 * reviews. Called after every moderation change, so the stars shown on the
 * public site always come from real, moderated reviews.
 */
export const recomputeHotelRating = async (hotelId) => {
  if (!hotelId || !mongoose.isValidObjectId(hotelId)) return null;
  const [stats] = await Review.aggregate([
    { $match: { hotel: new mongoose.Types.ObjectId(String(hotelId)), moderationStatus: "approved" } },
    { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  const rating = stats ? Math.round(stats.avg * 10) / 10 : 0;
  const reviewCount = stats?.count || 0;
  await Hotel.updateOne({ _id: hotelId }, { $set: { rating, reviewCount } });
  return { rating, reviewCount };
};
