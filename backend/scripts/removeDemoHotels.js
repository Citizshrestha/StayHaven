/**
 * Remove the demo hotels the owner confirmed on 29 Nov 2026, with everything
 * that belongs to them.
 *
 *   cd backend
 *   node scripts/removeDemoHotels.js            dry run: lists what would go, changes nothing
 *   node scripts/removeDemoHotels.js --apply    saves a backup in backend/backups/, then removes it
 *
 * Removed:
 *  - the hotels, and every record of theirs: anything with a `hotel` or `hotelId`
 *    field (rooms, tables, menus, bookings, invoices, payments, orders, reviews,
 *    payouts, refunds, hotel bills, featured slots, hotel commission rates,
 *    messages, staff tasks and so on, found from the models so none is missed);
 *  - transfer screenshots of those payments, and notifications about those
 *    hotels, their bookings, orders or invoices;
 *  - a company once none of its hotels is left, with its owner and staff;
 *  - staff accounts that worked only at the removed hotels.
 * Kept: guest accounts (only their bookings at these hotels go), the superadmin,
 * audit logs, and every other hotel. Kept accounts lose the removed hotels from
 * their saved hotels, cart and staff assignments.
 *
 * Everything runs in one transaction: either all of it is removed or nothing is.
 * The hotels are matched by id AND name, so a different database is never touched.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mongoose from "mongoose";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Confirmed by the owner from the live hotel list (29 Nov 2026). */
export const DEMO_HOTELS = [
  { id: "69f5f81a293088a418907365", name: "The Grand Elysian" },
  { id: "69f5f81a293088a418907366", name: "Himalayan Oasis" },
  { id: "69f5f81a293088a41890736a", name: "Everest Panorama Villa" },
  { id: "69f5f81a293088a418907367", name: "Boudha Boutique Hotel" },
  { id: "6a1ea513119a7a84b50dc968", name: "Hotel Annapurna" },
  { id: "6a1ea513119a7a84b50dc96b", name: "Soaltee Crowne Plaza" },
  { id: "6a1ea513119a7a84b50dc96e", name: "Hotel Yak & Yeti" },
  { id: "6a1ea513119a7a84b50dc971", name: "Temple Tree Resort & Spa" },
  { id: "6a1ea514119a7a84b50dc974", name: "Dwarika's Hotel" },
  { id: "6a1ea514119a7a84b50dc977", name: "Kathmandu Guest House" },
];

const HOTEL_PATHS = ["hotel", "hotelId"];
const KEEP_ROLES = new Set(["superadmin", "guest"]);

const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
const unique = (list) => [...new Map(list.filter(Boolean).map((id) => [String(id), id])).values()];
/** Ids may be stored as ObjectIds or as strings; match both. */
const both = (ids) => [...ids, ...ids.map(String)];
const label = (name) => name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/^./, (c) => c.toUpperCase());

export const loadModels = async () => {
  const dir = path.join(here, "../models");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) {
    await import(pathToFileURL(path.join(dir, file)).href);
  }
  return mongoose.models;
};

/** Models whose documents belong to one hotel, plus any hotel link this script does not handle. */
const hotelLinkedModels = (models) => {
  const scoped = [];
  const unhandled = [];
  const walk = (M, schema, prefix) => schema.eachPath((p, type) => {
    const full = prefix + p;
    const ref = type.options?.ref || type.caster?.options?.ref;
    if (ref === "Hotel") {
      if (!prefix && HOTEL_PATHS.includes(p)) scoped.push({ M, path: p });
      else unhandled.push(`${M.modelName}.${full}`);
    }
    if (type.schema) walk(M, type.schema, `${full}.`);
  });
  for (const M of Object.values(models)) {
    if (M.modelName === "Hotel" || M.modelName === "User") continue;
    walk(M, M.schema, "");
  }
  return { scoped, unhandled };
};

const idsOf = async (M, filter) => (await M.collection.find(filter).project({ _id: 1 }).toArray()).map((d) => d._id);

/** Work out everything that would be removed or changed. Reads only. */
export const planRemoval = async (specs = DEMO_HOTELS, { superadminEmail = process.env.SUPERADMIN_EMAIL } = {}) => {
  const models = await loadModels();
  const { Hotel, User, Role, Company, Booking, Order, Invoice, PaymentTransaction, MembershipPurchase, Notification } = models;

  const wanted = specs.map((s) => ({ ...s, _id: new mongoose.Types.ObjectId(s.id) }));
  const found = await Hotel.collection
    .find({ _id: { $in: wanted.map((w) => w._id) } })
    .project({ name: 1, status: 1, isActive: 1, deletedAt: 1, company: 1, "location.city": 1 })
    .toArray();
  const byId = new Map(found.map((h) => [String(h._id), h]));
  const hotels = [];
  const missing = [];
  const mismatched = [];
  for (const w of wanted) {
    const h = byId.get(w.id);
    if (!h) missing.push(w);
    else if (norm(h.name) !== norm(w.name)) mismatched.push({ ...w, actual: h.name });
    else hotels.push(h);
  }
  const plan = {
    database: mongoose.connection.name,
    hotels, missing, mismatched,
    blocked: mismatched.length
      ? "Some ids belong to hotels with other names, so this may be the wrong database. Nothing will be removed."
      : null,
    deletions: [], userUpdates: [], companyTotals: [],
    removedCompanies: [], keptCompanies: [], removedUsers: [], keptStaff: [], cleanedUserIds: [], guests: [],
    unhandled: [],
  };
  if (!hotels.length) return plan;

  const hotelIds = hotels.map((h) => h._id);
  const H = both(hotelIds);
  const add = (M, filter, count) => { if (count) plan.deletions.push({ model: M.modelName, label: label(M.modelName), collection: M.collection.name, filter, count }); };

  // 1. Everything that belongs to the hotels.
  const { scoped, unhandled } = hotelLinkedModels(models);
  plan.unhandled = unhandled;
  for (const { M, path: p } of scoped) {
    const filter = { [p]: { $in: H } };
    add(M, filter, await M.collection.countDocuments(filter));
  }

  // 2. Transfer screenshots of their payments (unless a membership purchase uses one).
  const proofIds = unique((await PaymentTransaction.collection
    .find({ hotel: { $in: H }, "proof.ref": { $ne: null } }).project({ "proof.ref": 1 }).toArray())
    .map((d) => d.proof?.ref));
  if (proofIds.length && models.PaymentProof) {
    const inUse = new Set((await MembershipPurchase.collection
      .find({ "bank.proof.ref": { $in: proofIds } }).project({ "bank.proof.ref": 1 }).toArray())
      .map((d) => String(d.bank.proof.ref)));
    const ids = proofIds.filter((id) => !inUse.has(String(id)));
    add(models.PaymentProof, { _id: { $in: ids } }, ids.length);
  }

  // 3. Companies: removed once none of their hotels is left.
  const companyIds = unique(hotels.map((h) => h.company));
  const companies = await Company.collection.find({ _id: { $in: companyIds } }).project({ name: 1, owner: 1 }).toArray();
  for (const c of companies) {
    const others = await Hotel.collection
      .find({ company: c._id, _id: { $nin: hotelIds } })
      .project({ name: 1, status: 1, isActive: 1, deletedAt: 1 }).toArray();
    if (others.length) {
      plan.keptCompanies.push({ ...c, others });
      plan.companyTotals.push({ _id: c._id, total: others.filter((o) => !o.deletedAt).length });
    } else {
      plan.removedCompanies.push(c);
    }
  }
  const removedCompanyIds = plan.removedCompanies.map((c) => c._id);
  const RC = both(removedCompanyIds);
  add(Company, { _id: { $in: removedCompanyIds } }, removedCompanyIds.length);

  // 4. Accounts.
  const roleName = new Map((await Role.collection.find({}).project({ name: 1 }).toArray()).map((r) => [String(r._id), r.name]));
  const superEmail = norm(superadminEmail);
  const touched = await User.collection.find({
    $or: [
      { company: { $in: RC } },
      { assignedProperties: { $in: H } },
      { wishlist: { $in: H } },
      { "cart.hotelId": { $in: H } },
      { "staffInvite.property": { $in: H } },
      { "staffInvite.company": { $in: RC } },
    ],
  }).project({ email: 1, fullname: 1, role: 1, companyRole: 1, company: 1, assignedProperties: 1 }).toArray();

  const hotelIdSet = new Set(hotelIds.map(String));
  const removedCompanySet = new Set(removedCompanyIds.map(String));
  const removeIds = [];
  for (const u of touched) {
    const role = roleName.get(String(u.role)) || "";
    const kept = KEEP_ROLES.has(role) || KEEP_ROLES.has(u.companyRole) || (superEmail && norm(u.email) === superEmail);
    const assigned = (u.assignedProperties || []).map(String);
    const onlyRemovedHotels = assigned.length > 0 && assigned.every((id) => hotelIdSet.has(id));
    const companyGone = u.company && removedCompanySet.has(String(u.company));
    if (kept || !(companyGone || (onlyRemovedHotels && u.companyRole !== "owner"))) continue;
    // Someone who also booked or bought a membership elsewhere keeps the account.
    const elsewhere = await Booking.collection.countDocuments({ user: u._id, hotel: { $nin: H } })
      + (MembershipPurchase ? await MembershipPurchase.collection.countDocuments({ user: u._id }) : 0);
    const entry = { _id: u._id, email: u.email, name: u.fullname, role: u.companyRole || role || "staff" };
    if (elsewhere) plan.keptStaff.push({ ...entry, reason: "has bookings or a membership elsewhere" });
    else { plan.removedUsers.push(entry); removeIds.push(u._id); }
  }
  add(User, { _id: { $in: removeIds } }, removeIds.length);
  const removeSet = new Set(removeIds.map(String));
  const cleanIds = touched.map((u) => u._id).filter((id) => !removeSet.has(String(id)));
  plan.cleanedUserIds = cleanIds;
  if (cleanIds.length) {
    plan.userUpdates.push(
      { filter: { _id: { $in: cleanIds } }, update: { $pull: { assignedProperties: { $in: H }, wishlist: { $in: H }, cart: { hotelId: { $in: H } } } } },
      { filter: { _id: { $in: cleanIds }, $or: [{ "staffInvite.property": { $in: H } }, { "staffInvite.company": { $in: RC } }] }, update: { $unset: { staffInvite: "" } } },
      { filter: { _id: { $in: cleanIds }, company: { $in: RC } }, update: { $set: { company: null } } },
    );
  }

  // 5. Notifications about these hotels, their bookings, orders or invoices, or for removed accounts.
  const [bookingIds, orderIds, invoiceIds] = await Promise.all([
    idsOf(Booking, { hotel: { $in: H } }), idsOf(Order, { hotel: { $in: H } }), idsOf(Invoice, { hotel: { $in: H } }),
  ]);
  const notify = [{ "payload.hotelId": { $in: H } }, { "payload.hotel": { $in: H } }];
  if (bookingIds.length) notify.push({ "payload.bookingId": { $in: both(bookingIds) } });
  if (orderIds.length) notify.push({ "payload.orderId": { $in: both(orderIds) } });
  if (invoiceIds.length) notify.push({ "payload.invoiceId": { $in: both(invoiceIds) } });
  if (removeIds.length) notify.push({ user: { $in: removeIds } });
  const notifyFilter = { $or: notify };
  add(Notification, notifyFilter, await Notification.collection.countDocuments(notifyFilter));
  if (removeIds.length && models.Loyalty) {
    const f = { user: { $in: removeIds } };
    add(models.Loyalty, f, await models.Loyalty.collection.countDocuments(f));
  }

  // 6. The hotels themselves.
  add(Hotel, { _id: { $in: hotelIds } }, hotelIds.length);

  // 7. Guests who booked these hotels keep their accounts; list who is left with no bookings.
  const bookers = await Booking.collection.aggregate([
    { $match: { hotel: { $in: H }, user: { $ne: null } } },
    { $group: { _id: "$user", bookings: { $sum: 1 } } },
  ]).toArray();
  for (const b of bookers) {
    if (removeSet.has(String(b._id))) continue;
    const u = await User.collection.findOne({ _id: b._id }, { projection: { email: 1 } });
    if (!u) continue;
    const other = await Booking.collection.countDocuments({ user: b._id, hotel: { $nin: H } });
    plan.guests.push({ email: u.email, bookings: b.bookings, otherBookings: other });
  }
  plan.guests.sort((a, b) => a.otherBookings - b.otherBookings || a.email.localeCompare(b.email));
  return plan;
};

/** Write every document that will be removed or changed to a backup file. */
export const backupRemoval = async (plan, dir) => {
  const db = mongoose.connection.db;
  const out = { createdAt: new Date(), database: plan.database, hotels: plan.hotels.map((h) => h.name), removed: [], usersBeforeChange: [] };
  for (const d of plan.deletions) {
    out.removed.push({ collection: d.collection, documents: await db.collection(d.collection).find(d.filter).toArray() });
  }
  if (plan.cleanedUserIds.length) {
    out.usersBeforeChange = await db.collection(mongoose.models.User.collection.name).find({ _id: { $in: plan.cleanedUserIds } }).toArray();
  }
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const file = path.join(dir, `removed-demo-hotels-${stamp}.json`);
  fs.writeFileSync(file, mongoose.mongo.BSON.EJSON.stringify(out, null, 0, { relaxed: false }));
  return file;
};

/** Anything still pointing at the removed hotels. Empty when the removal is complete. */
export const findLeftovers = async (plan) => {
  const models = mongoose.models;
  const H = both(plan.hotels.map((h) => h._id));
  const leftovers = [];
  const { scoped } = hotelLinkedModels(models);
  for (const { M, path: p } of scoped) {
    const n = await M.collection.countDocuments({ [p]: { $in: H } });
    if (n) leftovers.push(`${M.modelName}: ${n}`);
  }
  const hotels = await models.Hotel.collection.countDocuments({ _id: { $in: H } });
  if (hotels) leftovers.push(`Hotel: ${hotels}`);
  const users = await models.User.collection.countDocuments({ $or: [{ assignedProperties: { $in: H } }, { wishlist: { $in: H } }, { "cart.hotelId": { $in: H } }, { "staffInvite.property": { $in: H } }] });
  if (users) leftovers.push(`User links: ${users}`);
  return leftovers;
};

/** Remove everything in the plan in one transaction, after writing a backup. */
export const applyRemoval = async (plan, { backupDir } = {}) => {
  if (plan.blocked) throw new Error(plan.blocked);
  if (!plan.hotels.length) return { file: null, removed: {}, leftovers: [] };
  const db = mongoose.connection.db;
  const file = backupDir ? await backupRemoval(plan, backupDir) : null;
  const { User, Company, AuditLog, Role } = mongoose.models;
  const superRole = await Role.collection.findOne({ name: "superadmin" }, { projection: { _id: 1 } });
  const admin = superRole ? await User.collection.findOne({ role: superRole._id }, { projection: { _id: 1, email: 1 } }) : null;

  let removed = {};
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      removed = {};
      for (const d of plan.deletions) {
        const r = await db.collection(d.collection).deleteMany(d.filter, { session });
        removed[d.label] = (removed[d.label] || 0) + r.deletedCount;
      }
      for (const u of plan.userUpdates) await User.collection.updateMany(u.filter, u.update, { session });
      for (const c of plan.companyTotals) await Company.collection.updateOne({ _id: c._id }, { $set: { totalProperties: c.total } }, { session });
      if (admin) {
        await AuditLog.collection.insertOne({
          admin: admin._id, adminEmail: admin.email, action: "remove_demo_hotels", resource: "hotel",
          resourceId: plan.hotels.map((h) => String(h._id)),
          before: { hotels: plan.hotels.map((h) => h.name) }, after: { removed, backup: file ? path.basename(file) : null },
          ip: "script", userAgent: "scripts/removeDemoHotels.js", severity: "warning",
          createdAt: new Date(), updatedAt: new Date(),
        }, { session });
      }
    });
  } finally {
    await session.endSession();
  }
  return { file, removed, leftovers: await findLeftovers(plan) };
};

const printPlan = (plan) => {
  const line = (s = "") => console.log(s);
  line(`\nDatabase: ${plan.database}`);
  line(`\nHotels to remove (${plan.hotels.length} of ${plan.hotels.length + plan.missing.length + plan.mismatched.length} found):`);
  for (const h of plan.hotels) line(`  - ${h.name} (${h.location?.city || "no city"}), ${h.deletedAt ? "already deleted" : h.status || "no status"}`);
  for (const m of plan.missing) line(`  - ${m.name}: not in this database (already removed?)`);
  for (const m of plan.mismatched) line(`  ! ${m.id} is "${m.actual}" here, not "${m.name}"`);
  if (plan.blocked) { line(`\n✋ ${plan.blocked}`); return; }
  if (!plan.hotels.length) { line("\nNothing to remove."); return; }

  line("\nRecords that will be removed:");
  const width = Math.max(...plan.deletions.map((d) => d.label.length));
  for (const d of plan.deletions) line(`  ${d.label.padEnd(width)}  ${d.count}`);

  if (plan.removedCompanies.length) {
    line("\nCompanies removed (no hotels left):");
    for (const c of plan.removedCompanies) line(`  - ${c.name}`);
  }
  if (plan.keptCompanies.length) {
    line("\nCompanies kept (they still have other hotels):");
    for (const c of plan.keptCompanies) {
      line(`  - ${c.name}: keeps ${c.others.length} hotel${c.others.length === 1 ? "" : "s"}`);
      for (const o of c.others.slice(0, 40)) line(`      ${o.name} (${o.deletedAt ? "deleted" : `${o.status || "no status"}${o.isActive === false ? ", hidden" : ""}`})`);
    }
  }
  if (plan.removedUsers.length) {
    line(`\nAccounts removed (owners and staff of these hotels only): ${plan.removedUsers.length}`);
    for (const u of plan.removedUsers) line(`  - ${u.email} (${u.role})`);
  }
  if (plan.keptStaff.length) {
    line("\nStaff accounts kept:");
    for (const u of plan.keptStaff) line(`  - ${u.email} (${u.role}): ${u.reason}`);
  }
  if (plan.cleanedUserIds.length) line(`\nAccounts kept but cleaned (saved hotels, cart, staff assignments): ${plan.cleanedUserIds.length}`);
  if (plan.guests.length) {
    const none = plan.guests.filter((g) => !g.otherBookings);
    line(`\nGuest accounts kept: ${plan.guests.length} booked these hotels; ${none.length} will have no bookings left:`);
    for (const g of plan.guests) line(`  - ${g.email}: ${g.bookings} booking${g.bookings === 1 ? "" : "s"} removed, ${g.otherBookings} left`);
  }
  if (plan.unhandled.length) line(`\nNote: these hotel links are not cleaned by this script: ${plan.unhandled.join(", ")}`);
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
    const plan = await planRemoval();
    printPlan(plan);
    if (plan.blocked || !plan.hotels.length) {
      code = plan.blocked ? 1 : 0;
    } else if (!apply) {
      console.log("\nDry run: nothing was changed. To remove all of the above, run:\n  node scripts/removeDemoHotels.js --apply\n");
    } else {
      const result = await applyRemoval(plan, { backupDir: path.join(here, "../backups") });
      console.log("\nRemoved:");
      for (const [name, n] of Object.entries(result.removed)) console.log(`  ${name}: ${n}`);
      console.log(`\nBackup: ${result.file}`);
      console.log("It holds guest details and password hashes: keep it private, and delete it once you are happy.");
      if (result.leftovers.length) {
        code = 1;
        console.log(`\n⚠ Still pointing at the removed hotels: ${result.leftovers.join(", ")}`);
      } else {
        console.log("\nChecked: nothing in the database points at the removed hotels any more.");
      }
      console.log("The home page figures refresh within 5 minutes.\n");
    }
  } catch (error) {
    code = 1;
    console.error(`\nStopped: ${error.message}\nNothing was removed: the removal runs as one transaction.\n`);
  } finally {
    await mongoose.disconnect();
  }
  process.exit(code);
}
