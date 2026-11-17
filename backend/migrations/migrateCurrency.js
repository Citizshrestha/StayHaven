/**
 * Relabel money records as Nepali rupees (NPR).
 *
 *   npm run migrate:currency            # dry run: report what would change
 *   npm run migrate:currency -- --apply # write the changes
 *
 * Every amount in StayHaven has always been in rupees, but bookings and payment
 * transactions used to default to the label "USD", and refunds, payouts and
 * platform settings used the non-standard code "NRS". This only changes the
 * label; no amount is converted. Safe to run more than once.
 * Reads MONGODB_URI from backend/.env.
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { Refund } from "../models/refund.model.js";
import { Payout } from "../models/payout.model.js";
import { PlatformSettings } from "../models/platformSettings.model.js";

dotenv.config({ quiet: true });

const apply = process.argv.includes("--apply");
const log = (...args) => console.log(apply ? "[apply]" : "[dry-run]", ...args);
const notNpr = { $or: [{ currency: { $exists: false } }, { currency: null }, { currency: { $ne: "NPR" } }] };

const run = async () => {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(process.env.MONGODB_URI);
  for (const [name, model] of [["bookings", Booking], ["payment transactions", PaymentTransaction], ["refunds", Refund], ["payouts", Payout], ["platform settings", PlatformSettings]]) {
    const count = await model.countDocuments(notNpr);
    log(`${name}: ${count} record(s) to relabel as NPR`);
    // updateMany skips validators and timestamps on purpose: only the label changes.
    if (apply && count > 0) await model.collection.updateMany(notNpr, { $set: { currency: "NPR" } });
  }
};

run()
  .then(() => mongoose.disconnect())
  .catch(async (err) => {
    console.error(err.message);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
