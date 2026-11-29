// Platform (superadmin) finance helpers: one commission/tax/payout formula for
// the dashboard, finance pages, payouts and exports, computed in integer paisa
// so totals don't drift (Rs. 3,390.50 stays 339050 paisa end to end).
import { PlatformSettings } from "../models/platformSettings.model.js";
import { Commission } from "../models/commission.model.js";
import { getBookingTaxRate } from "./bookingTax.js";

// VAT charged on the platform's commission.
export const COMMISSION_VAT_RATE = 13;

export const isObjectId = (value) => typeof value === "string" && /^[0-9a-fA-F]{24}$/.test(value);

export const toPaisa = (amount) => {
  const n = Number(amount);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
export const fromPaisa = (paisa) => Math.round(paisa) / 100;

// System Configuration → "Global commission rate" (%). The schema default
// applies when the settings document has never been saved.
export const getCommissionRate = async () => {
  const settings = await PlatformSettings.findById("singleton").select("globalCommissionRate").lean();
  const fallback = PlatformSettings.schema.path("globalCommissionRate").defaultValue;
  const rate = Number(settings?.globalCommissionRate ?? fallback);
  // A value saved before validation existed (e.g. 500) must not zero or
  // multiply commissions; fall back to the schema default instead.
  return Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : fallback;
};

/** Splits a gross amount (paisa) into commission, VAT on commission and hotel net payout. */
export const splitGross = (grossPaisa, ratePercent) => {
  const commission = Math.round((grossPaisa * ratePercent) / 100);
  const taxes = Math.round((commission * COMMISSION_VAT_RATE) / 100);
  return { gross: grossPaisa, commission, taxes, net: grossPaisa - commission - taxes };
};

/** Same split, returned in rupees (2 decimals) for API responses. */
export const splitGrossRupees = (grossPaisa, ratePercent) => {
  const s = splitGross(grossPaisa, ratePercent);
  return { gross: fromPaisa(s.gross), commission: fromPaisa(s.commission), taxes: fromPaisa(s.taxes), net: fromPaisa(s.net) };
};

export const sumPaisa = (items, pick = (x) => x) => items.reduce((sum, item) => sum + toPaisa(pick(item)), 0);

export const parseDate = (value) => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

// ── Booking commission ────────────────────────────────────────────────────
// StayHaven earns commission only on stays it brought in (booked on the
// website or app), and only on the room price: the guest's VAT belongs to the
// hotel, which pays it to the government. Walk-ins, front-desk and OTA
// bookings carry no StayHaven commission.
export const STAYHAVEN_SOURCES = ["web", "mobile"];
// Guests pay hotels directly (the hotel's own Khalti / eSewa, bank, QR or the
// desk). Card payments run through StayHaven's Stripe account, so they are not
// offered for a hotel's bookings, food or bills; memberships may still use them.
// ALLOW_HOTEL_CARD_PAYMENTS=true turns cards back on: StayHaven then collects
// those payments and pays the hotel through Finance → Payouts.
export const HOTEL_CARD_REFUSAL = "Card payments are not available for hotel bookings or bills. Pay with Khalti, eSewa, bank transfer or QR, or at the hotel.";
export const hotelCardPaymentsAllowed = () => process.env.ALLOW_HOTEL_CARD_PAYMENTS === "true";
export const COMMISSION_BOOKING_FIELDS = "hotel totalAmount bookingSource paymentMethod paymentCollector priceBreakdown createdAt";
const ONLINE_METHOD = /^(esewa|khalti|card|stripe|online)/i;

export const isStayHavenBooking = (b) => STAYHAVEN_SOURCES.includes(b?.bookingSource || "web");
// Money StayHaven itself received; everything else went to the hotel. Bookings
// now record who collected (online payments go to the hotel's own account).
// Older bookings don't: their online payments went through StayHaven.
export const isCollectedByStayHaven = (b) => {
  if (!isStayHavenBooking(b)) return false;
  if (b?.paymentCollector) return b.paymentCollector === "stayhaven";
  return ONLINE_METHOD.test(String(b?.paymentMethod || ""));
};

// Room charge before VAT, in paisa. Older bookings without a stored breakdown
// back the VAT out of the total.
export const commissionBasePaisa = (b, fallbackTaxRate = 13) => {
  const stored = Number(b?.priceBreakdown?.subtotalPaisa);
  if (Number.isFinite(stored) && stored >= 0) return Math.round(stored);
  const rate = Number.isFinite(Number(b?.priceBreakdown?.taxRate)) ? Number(b.priceBreakdown.taxRate) : fallbackTaxRate;
  return Math.round((toPaisa(b?.totalAmount) * 100) / (100 + Math.max(0, rate)));
};

// Commission rate per hotel: the hotel's own rate that was in force at the
// given moment (highest priority, then newest wins), else the platform rate
// from System Configuration. That setting is the one platform-wide rate, so
// "global" rules don't override it.
const inForce = (rule, when) => (!rule.validFrom || new Date(rule.validFrom) <= when) && (!rule.validUntil || new Date(rule.validUntil) >= when);

export const getCommissionRates = async (at = new Date()) => {
  const [fallback, rules] = await Promise.all([
    getCommissionRate(),
    Commission.find({ isActive: true, scope: "hotel", hotel: { $ne: null } })
      .select("hotel rate priority validFrom validUntil").sort({ priority: -1, updatedAt: -1 }).lean(),
  ]);
  const byHotel = new Map();
  for (const r of rules) {
    const key = String(r.hotel);
    if (!byHotel.has(key)) byHotel.set(key, []);
    byHotel.get(key).push(r);
  }
  const rateFor = (hotelId, when = at) => {
    const list = byHotel.get(String(hotelId?._id || hotelId));
    const rule = list?.find((r) => inForce(r, new Date(when)));
    return rule ? rule.rate : fallback;
  };
  return { fallback, rateFor };
};

// Loads the rates and VAT fallback once, then prices bookings one by one.
export const commissionPricer = async (at = new Date()) => {
  const [{ fallback, rateFor }, taxRate] = await Promise.all([getCommissionRates(at), getBookingTaxRate()]);
  const line = (b) => {
    const grossPaisa = toPaisa(b.totalAmount);
    if (!isStayHavenBooking(b)) return { grossPaisa, basePaisa: 0, rate: 0, commissionPaisa: 0 };
    const basePaisa = commissionBasePaisa(b, taxRate);
    // The rate in force when the guest booked.
    const rate = rateFor(b.hotel, b.createdAt || at);
    return { grossPaisa, basePaisa, rate, commissionPaisa: Math.round((basePaisa * rate) / 100) };
  };
  const totals = (bookings) => {
    let gross = 0, commission = 0;
    for (const b of bookings) { const l = line(b); gross += l.grossPaisa; commission += l.commissionPaisa; }
    const taxes = Math.round((commission * COMMISSION_VAT_RATE) / 100);
    return { gross, commission, taxes, net: gross - commission - taxes };
  };
  const totalsRupees = (bookings) => {
    const t = totals(bookings);
    return { gross: fromPaisa(t.gross), commission: fromPaisa(t.commission), taxes: fromPaisa(t.taxes), net: fromPaisa(t.net) };
  };
  return { rate: fallback, rateFor, line, totals, totalsRupees };
};

// Spreadsheet formula injection guard for CSV cells.
export const csvCell = (value) => {
  const s = value === null || value === undefined ? "" : String(value);
  const guarded = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
};
