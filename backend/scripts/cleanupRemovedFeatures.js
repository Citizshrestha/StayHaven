/**
 * Clear out the records left behind by features that were removed on 29 Nov 2026.
 *
 *   cd backend
 *   node scripts/cleanupRemovedFeatures.js            dry run: lists what would go, changes nothing
 *   node scripts/cleanupRemovedFeatures.js --apply    saves a backup in backend/backups/, then removes it
 *
 * Removed:
 *  - payouts (Finance → Payouts is gone; hotels are paid by guests directly);
 *  - refunds StayHaven was to pay back (payer "stayhaven" or not set). Every refund
 *    is now returned by the hotel, so nobody can see or settle these any more.
 *    They belong to old test bookings that went through StayHaven's own
 *    Khalti/Stripe, which hotel billing already leaves out;
 *  - card payment attempts (Stripe is gone);
 *  - newsletter subscribers (the sign-up is gone);
 *  - shift handover records (nothing creates or shows them);
 *  - the unused `cart` field on accounts.
 * Kept: every refund the hotel returns, bookings, payments, invoices and chat
 * history (old call messages still show as "Voice call" or "Missed call").
 *
 * The removals run in one transaction. Afterwards the four emptied collections
 * are dropped, so their indexes go too.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Collections no model uses any more. Everything in them goes. */
export const UNUSED_COLLECTIONS = [
  { collection: "payouts", label: "Payouts" },
  { collection: "cardpaymentattempts", label: "Card payment attempts" },
  { collection: "newslettersubscribers", label: "Newsletter subscribers" },
  { collection: "shifthandovers", label: "Shift handovers" },
];

/** Refunds the hotel does not return: older ones for payments StayHaven took. */
export const STAYHAVEN_REFUNDS = { payer: { $ne: "hotel" } };
const HAS_CART = { cart: { $exists: true } };

const db = () => mongoose.connection.db;
const exists = async (name) => (await db().listCollections({ name }, { nameOnly: true }).toArray()).length > 0;

export const planCleanup = async () => {
  const plan = { database: db().databaseName, deletions: [], refunds: [], usersWithCart: 0 };
  for (const c of UNUSED_COLLECTIONS) {
    const count = (await exists(c.collection)) ? await db().collection(c.collection).countDocuments() : 0;
    plan.deletions.push({ ...c, filter: {}, count, drop: true });
  }

  const refunds = await db().collection("refunds").aggregate([
    { $match: STAYHAVEN_REFUNDS },
    { $lookup: { from: "hotels", localField: "hotel", foreignField: "_id", as: "h" } },
    { $project: { amount: 1, status: 1, requestedAt: 1, createdAt: 1, hotelName: { $ifNull: [{ $first: "$h.name" }, "(hotel removed)"] } } },
    { $sort: { hotelName: 1, createdAt: 1 } },
  ]).toArray();
  plan.refunds = refunds;
  plan.deletions.push({ collection: "refunds", label: "Refunds StayHaven was to pay", filter: STAYHAVEN_REFUNDS, count: refunds.length, drop: false });

  plan.usersWithCart = await db().collection("users").countDocuments(HAS_CART);
  plan.nothingToDo = plan.deletions.every((d) => !d.count) && !plan.usersWithCart;
  return plan;
};

/** Write every document that will be removed, and each cart, to a backup file. */
export const backupCleanup = async (plan, dir) => {
  const out = { createdAt: new Date(), database: plan.database, removed: [], carts: [] };
  for (const d of plan.deletions) {
    if (!d.count) continue;
    out.removed.push({ collection: d.collection, documents: await db().collection(d.collection).find(d.filter).toArray() });
  }
  if (plan.usersWithCart) {
    out.carts = await db().collection("users").find(HAS_CART).project({ _id: 1, email: 1, cart: 1 }).toArray();
  }
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const file = path.join(dir, `removed-features-${stamp}.json`);
  fs.writeFileSync(file, mongoose.mongo.BSON.EJSON.stringify(out, null, 0, { relaxed: false }));
  return file;
};

/** What is still there. Empty when the clean-up is complete. */
export const findLeftovers = async () => {
  const leftovers = [];
  for (const c of UNUSED_COLLECTIONS) {
    if (await exists(c.collection)) {
      const n = await db().collection(c.collection).countDocuments();
      leftovers.push(`${c.label}: ${n ? n : "empty collection still there"}`);
    }
  }
  const refunds = await db().collection("refunds").countDocuments(STAYHAVEN_REFUNDS);
  if (refunds) leftovers.push(`Refunds StayHaven was to pay: ${refunds}`);
  const carts = await db().collection("users").countDocuments(HAS_CART);
  if (carts) leftovers.push(`Accounts with a cart: ${carts}`);
  return leftovers;
};

export const applyCleanup = async (plan, { backupDir } = {}) => {
  if (plan.nothingToDo) return { file: null, removed: {}, cartsCleared: 0, leftovers: await findLeftovers() };
  const file = backupDir ? await backupCleanup(plan, backupDir) : null;
  const superRole = await db().collection("roles").findOne({ name: "superadmin" }, { projection: { _id: 1 } });
  const admin = superRole ? await db().collection("users").findOne({ role: superRole._id }, { projection: { _id: 1, email: 1 } }) : null;

  let removed = {};
  let cartsCleared = 0;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      removed = {};
      for (const d of plan.deletions) {
        if (!d.count) continue;
        const r = await db().collection(d.collection).deleteMany(d.filter, { session });
        removed[d.label] = r.deletedCount;
      }
      const u = await db().collection("users").updateMany(HAS_CART, { $unset: { cart: "" } }, { session });
      cartsCleared = u.modifiedCount;
      if (admin) {
        await db().collection("auditlogs").insertOne({
          admin: admin._id, adminEmail: admin.email, action: "cleanup_removed_features", resource: "system",
          before: { counts: Object.fromEntries(plan.deletions.map((d) => [d.label, d.count])), usersWithCart: plan.usersWithCart },
          after: { removed, cartsCleared, backup: file ? path.basename(file) : null },
          ip: "script", userAgent: "scripts/cleanupRemovedFeatures.js", severity: "warning",
          createdAt: new Date(), updatedAt: new Date(),
        }, { session });
      }
    });
  } finally {
    await session.endSession();
  }

  // Collections can't be dropped inside a transaction; they are empty by now.
  for (const d of plan.deletions) {
    if (d.drop && (await exists(d.collection)) && !(await db().collection(d.collection).countDocuments())) {
      await db().collection(d.collection).drop();
    }
  }
  return { file, removed, cartsCleared, leftovers: await findLeftovers() };
};

const money = (n) => `Rs ${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const printPlan = (plan) => {
  const line = (s = "") => console.log(s);
  line(`\nDatabase: ${plan.database}`);
  if (plan.nothingToDo) { line("\nNothing to clean up."); return; }
  line("\nRecords that will be removed:");
  const width = Math.max(...plan.deletions.map((d) => d.label.length));
  for (const d of plan.deletions) line(`  ${d.label.padEnd(width)}  ${d.count}`);
  if (plan.refunds.length) {
    const total = plan.refunds.reduce((s, r) => s + (r.amount || 0), 0);
    line(`\nRefunds StayHaven was to pay (${money(total)} in all):`);
    for (const r of plan.refunds) line(`  - ${r.hotelName}: ${money(r.amount)}, ${r.status}, ${new Date(r.requestedAt || r.createdAt).toISOString().slice(0, 10)}`);
  }
  line(`\nAccounts whose unused cart field is cleared: ${plan.usersWithCart}`);
};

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
    const plan = await planCleanup();
    printPlan(plan);
    if (plan.nothingToDo) {
      code = 0;
    } else if (!apply) {
      console.log("\nDry run: nothing was changed. To remove all of the above, run:\n  node scripts/cleanupRemovedFeatures.js --apply\n");
    } else {
      const result = await applyCleanup(plan, { backupDir: path.join(here, "../backups") });
      console.log("\nRemoved:");
      for (const [name, n] of Object.entries(result.removed)) console.log(`  ${name}: ${n}`);
      console.log(`  Carts cleared: ${result.cartsCleared}`);
      console.log(`\nBackup: ${result.file}`);
      console.log("It holds subscriber emails and payment details: keep it private, and delete it once you are happy.");
      if (result.leftovers.length) {
        code = 1;
        console.log(`\n⚠ Still there: ${result.leftovers.join(", ")}`);
      } else {
        console.log("\nChecked: none of it is left.");
      }
    }
  } catch (err) {
    code = 1;
    console.error(`\n${err.message}`);
  } finally {
    await mongoose.disconnect();
  }
  process.exit(code);
}
