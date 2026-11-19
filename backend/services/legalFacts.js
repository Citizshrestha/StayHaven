import { PlatformSettings } from "../models/platformSettings.model.js";
import { FooterContent } from "../models/FooterContent.model.js";
import { getBookingTaxRate } from "./bookingTax.js";
import { getCommissionRate } from "./platformFinance.js";
import { RENEW_WINDOW_DAYS } from "./membershipService.js";
import { CANCELLATION_POLICY } from "../utils/cancellationPolicy.js";

// FAQ answers and the legal pages may contain {{placeholders}} for figures the
// system already knows (VAT, refund windows, contact details). They are filled
// in when the page is read, so the published wording always matches what the
// site actually does, and a superadmin never has to retype a changed rate.

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

// label: shown to the superadmin; fallback: used when the value isn't set yet.
export const FACT_DEFINITIONS = Object.freeze({
  vatRate: { label: "VAT added to room bookings (%)" },
  fullRefundHours: { label: "Full refund if cancelled at least this many hours before check-in" },
  partRefundHours: { label: "Part refund if cancelled at least this many hours before check-in" },
  partRefundPercent: { label: "Part refund (%)" },
  membershipRenewDays: { label: "A membership can be renewed in its last … days" },
  commissionRate: { label: "StayHaven commission on stays it brings in (%)" },
  hotelBillDueDays: { label: "Days a hotel has to pay its monthly StayHaven bill" },
  supportEmail: { label: "Support email (Content → Footer)", fallback: "the email address on our Contact page" },
  supportPhone: { label: "Support phone (Content → Footer)", fallback: "the phone number on our Contact page" },
  companyAddress: { label: "Office address (Content → Footer)", fallback: "the address on our Contact page" },
  supportHours: { label: "Support hours (Content → Footer)", fallback: "our working hours" },
  siteUrl: { label: "Website address", fallback: "this website" },
});

export const FACT_KEYS = Object.keys(FACT_DEFINITIONS);

const TTL_MS = 60 * 1000;
let cached = null;

const trimmed = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");

/** Current values for every placeholder. Missing contact details become a plain fallback. */
export const getLegalFacts = async () => {
  if (cached && cached.expires > Date.now()) return cached.facts;
  const [vatRate, commissionRate, settings, footer] = await Promise.all([
    getBookingTaxRate(),
    getCommissionRate(),
    PlatformSettings.findById("singleton").select("hotelBilling.dueDays").lean(),
    FooterContent.findOne({ isActive: { $ne: false }, status: "published" }).sort({ updatedAt: -1 }).select("contactInfo").lean(),
  ]);
  const contact = footer?.contactInfo || {};
  const dueDefault = PlatformSettings.schema.path("hotelBilling.dueDays")?.defaultValue ?? 15;
  const values = {
    vatRate: String(vatRate),
    fullRefundHours: String(CANCELLATION_POLICY.fullRefundHours),
    partRefundHours: String(CANCELLATION_POLICY.partRefundHours),
    partRefundPercent: String(CANCELLATION_POLICY.partRefundPercent),
    membershipRenewDays: String(RENEW_WINDOW_DAYS),
    commissionRate: String(commissionRate),
    hotelBillDueDays: String(settings?.hotelBilling?.dueDays ?? dueDefault),
    supportEmail: trimmed(contact.email),
    supportPhone: trimmed(contact.phone),
    companyAddress: trimmed(contact.address),
    supportHours: trimmed(contact.hours),
    siteUrl: trimmed(String(process.env.CLIENT_URL || "").split(",")[0]).replace(/\/+$/, ""),
  };
  const facts = {};
  for (const key of FACT_KEYS) {
    facts[key] = values[key] || FACT_DEFINITIONS[key].fallback || "";
  }
  cached = { facts, expires: Date.now() + TTL_MS };
  return facts;
};

export const clearLegalFactsCache = () => {
  cached = null;
};

/** Placeholder names used in a text that the system doesn't know. */
export const unknownPlaceholders = (text) => {
  const found = new Set();
  if (typeof text !== "string") return [];
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    if (!FACT_DEFINITIONS[match[1]]) found.add(match[1]);
  }
  return [...found];
};

/** Replaces known {{placeholders}}; anything else is left exactly as written. */
export const fillPlaceholders = (text, facts) =>
  typeof text === "string"
    ? text.replace(PLACEHOLDER_RE, (whole, key) => (Object.hasOwn(facts, key) ? facts[key] : whole))
    : text;

/** The definitions with current values, for the superadmin editor's help panel. */
export const describeFacts = (facts) =>
  FACT_KEYS.map((key) => ({ key, label: FACT_DEFINITIONS[key].label, value: facts[key] }));
