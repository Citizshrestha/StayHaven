/**
 * Bring refund requests made the old way into the repaired workflow (A3 / STA-7).
 *
 *   cd backend
 *   node scripts/reconcilePendingRefunds.js            dry run: lists what would change, changes nothing
 *   node scripts/reconcilePendingRefunds.js --apply    saves a backup in backend/backups/, then changes it
 *
 * Before the fix, two shapes could be waiting and the manager queue showed neither:
 *  1. A capture marked "refund-requested" itself (the reception request). It
 *     becomes "captured" again, and a separate pending refund linked to it is
 *     created for its full amount, with the original reason and requester.
 *  2. A "refund" row waiting for approval with no link to its payment (made by
 *     the handler the approve route used to call). It is linked to the capture
 *     its reference names (REFUND-<transactionId>).
 * Either way the amount is reserved on the capture. Anything that doesn't fit
 * (capture missing, or the amount is more than can still be refunded) is
 * listed for a person to decide and left untouched.
 *
 * Each record is changed in its own transaction. Nothing is approved or paid out.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { Refund } from "../models/refund.model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** What would change, and what needs a person. */
export async function planRefundReconciliation() {
  const markedCaptures = await PaymentTransaction.find({ type: "capture", status: "refund-requested" }).lean();
  const unlinkedRefunds = await PaymentTransaction.find({ type: "refund", status: "refund-requested", refundOf: { $exists: false } }).lean();
  const fixes = [];
  const review = [];
  // Never assign a historical payout to a capture by amount alone.
  const unmatched = await PaymentTransaction.find({
    type: "refund", status: "refunded", refundOf: null, booking: { $ne: null }, order: null, diningSession: null,
  }).select("transactionId booking amount").lean();
  for (const row of unmatched) {
    review.push({ id: row._id, transactionId: row.transactionId, booking: row.booking, amount: row.amount,
      why: "returned funds have no capture link; match the original receipt and cancellation before any further return" });
  }
  const unallocated = await Refund.find({ payer: "hotel", status: { $in: ["processed", "requested", "under_review", "approved"] },
    "allocations.0": { $exists: false } }).select("booking amount status").lean();
  for (const row of unallocated) {
    review.push({ id: row._id, booking: row.booking, amount: row.amount,
      why: `${row.status} cancellation without allocations; check booking ${row.booking} and its payment history (Rs ${row.amount})` });
  }
  const reservedSoFar = new Map();
  const room = (capture) => r2(Number(capture.amount) - (Number(capture.refundReserved) || 0) - (reservedSoFar.get(String(capture._id)) || 0));
  const reserve = (capture, amount) => reservedSoFar.set(String(capture._id), (reservedSoFar.get(String(capture._id)) || 0) + amount);

  for (const capture of markedCaptures) {
    const amount = r2(capture.amount);
    if (room(capture) + 0.001 < amount) { review.push({ id: capture._id, transactionId: capture.transactionId, why: "already partly refunded or reserved" }); continue; }
    reserve(capture, amount);
    fixes.push({ kind: "capture-marked", captureId: capture._id, transactionId: capture.transactionId, hotel: capture.hotel, amount, reason: capture.refundReason || "" });
  }
  for (const refund of unlinkedRefunds) {
    const txnId = /^REFUND-(.+)$/.exec(refund.reference || "")?.[1];
    const capture = txnId ? await PaymentTransaction.findOne({ transactionId: txnId, type: "capture" }).lean() : null;
    if (!capture) { review.push({ id: refund._id, transactionId: refund.transactionId, why: "its payment could not be found" }); continue; }
    if (!["captured", "settled", "refund-requested"].includes(capture.status) || room(capture) + 0.001 < r2(refund.amount)) {
      review.push({ id: refund._id, transactionId: refund.transactionId, why: "more than can still be refunded on its payment" });
      continue;
    }
    reserve(capture, r2(refund.amount));
    fixes.push({ kind: "refund-unlinked", refundId: refund._id, captureId: capture._id, transactionId: refund.transactionId, hotel: refund.hotel, amount: r2(refund.amount) });
  }
  return { database: mongoose.connection.name, fixes, review };
}

/** Saves every document the plan touches, as it is now. */
export async function backupRefundReconciliation(plan, dir) {
  const ids = plan.fixes.flatMap((f) => [f.captureId, f.refundId].filter(Boolean));
  const documents = await PaymentTransaction.find({ _id: { $in: ids } }).lean();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `refund-reconciliation-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify({ createdAt: new Date(), database: plan.database, documents }, null, 2));
  return file;
}

/** Applies the plan, one transaction per record. Returns how many were changed. */
export async function applyRefundReconciliation(plan) {
  let changed = 0;
  for (const fix of plan.fixes) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        if (fix.kind === "capture-marked") {
          const capture = await PaymentTransaction.findOneAndUpdate(
            { _id: fix.captureId, type: "capture", status: "refund-requested" },
            { $set: { status: "captured" }, $inc: { refundReserved: fix.amount } },
            { new: true, session },
          );
          if (!capture) return; // already handled
          await PaymentTransaction.create([{
            hotel: capture.hotel, company: capture.company, booking: capture.booking, invoice: capture.invoice, guest: capture.guest,
            type: "refund", amount: fix.amount, currency: capture.currency, method: capture.method, collectedBy: capture.collectedBy,
            reference: `REFUND-${capture.transactionId || capture._id}`, status: "refund-requested", refundOf: capture._id,
            refundReason: capture.refundReason || "", processedBy: capture.processedBy, processedByName: capture.processedByName,
            notes: "Moved into the refund queue by scripts/reconcilePendingRefunds.js",
          }], { session });
        } else {
          const linked = await PaymentTransaction.findOneAndUpdate(
            { _id: fix.refundId, type: "refund", status: "refund-requested", refundOf: { $exists: false } },
            { $set: { refundOf: fix.captureId } },
            { new: true, session },
          );
          if (!linked) return;
          const reserved = await PaymentTransaction.updateOne(
            { _id: fix.captureId, $expr: { $lte: [{ $add: [{ $ifNull: ["$refundReserved", 0] }, fix.amount] }, { $add: ["$amount", 0.001] }] } },
            { $inc: { refundReserved: fix.amount } },
            { session },
          );
          if (!reserved.modifiedCount) throw new Error(`Payment ${fix.captureId} no longer has room for refund ${fix.refundId}`);
        }
        changed += 1;
      });
    } finally {
      await session.endSession();
    }
  }
  return changed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dotenv = (await import("dotenv")).default;
  dotenv.config({ path: path.join(here, "../.env"), quiet: true });
  process.env.LOG_LEVEL ||= "error";
  const apply = process.argv.includes("--apply");
  const { default: connectDB } = await import("../config/db.js");
  if (!(await connectDB())) {
    console.error("\nCould not connect to the database in backend/.env (MONGODB_URI).\n");
    process.exit(1);
  }
  let code = 0;
  try {
    const plan = await planRefundReconciliation();
    console.log(`\nDatabase: ${plan.database}`);
    console.log(`Refund requests to bring into the queue: ${plan.fixes.length}`);
    for (const f of plan.fixes) console.log(`  ${f.kind === "capture-marked" ? "payment marked for refund" : "refund not linked"}  ${f.transactionId}  Rs ${f.amount}`);
    console.log(`Need a person to decide (left unchanged): ${plan.review.length}`);
    for (const r of plan.review) console.log(`  ${r.transactionId || r.id}: ${r.why}`);
    if (!apply) {
      console.log("\nDry run: nothing changed. Run again with --apply to make these changes.\n");
    } else if (plan.fixes.length) {
      const file = await backupRefundReconciliation(plan, path.join(here, "../backups"));
      console.log(`\nBackup saved: ${file}`);
      console.log(`Changed: ${await applyRefundReconciliation(plan)}\n`);
    }
  } catch (err) {
    console.error("\nReconciliation failed:", err?.message);
    code = 1;
  } finally {
    await mongoose.disconnect();
  }
  process.exit(code);
}
