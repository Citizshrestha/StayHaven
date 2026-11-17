/**
 * Rename the legacy hotel-admin role `admin` to `hoteladmin`.
 *
 *   npm run migrate:roles            # dry run: report what would change
 *   npm run migrate:roles -- --apply # write the changes
 *
 * What it does:
 *  1. Users with companyRole "admin"            -> companyRole "hoteladmin"
 *  2. Users whose Role document is "admin"      -> Role "hoteladmin"
 *  3. Migrated hotel admins with no assigned hotels get every hotel of their
 *     company assigned (the old `admin` role saw the whole company; the new
 *     role is scoped to assigned hotels).
 *  4. The `admin` Role document is removed once nothing references it.
 *
 * Safe to run more than once. Reads MONGODB_URI from backend/.env.
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import { User } from "../models/user.schema.js";
import { Role } from "../models/role.schema.js";
import { Hotel } from "../models/hotel.schema.js";

dotenv.config({ quiet: true });

const apply = process.argv.includes("--apply");
const log = (...args) => console.log(apply ? "[apply]" : "[dry-run]", ...args);

const run = async () => {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(process.env.MONGODB_URI);

  const legacyRole = await Role.findOne({ name: "admin" });
  let hotelAdminRole = await Role.findOne({ name: "hoteladmin" });
  if (!hotelAdminRole) {
    log("create Role 'hoteladmin'");
    if (apply) hotelAdminRole = await Role.create({ name: "hoteladmin" });
  }

  const legacyFilter = { $or: [{ companyRole: "admin" }, ...(legacyRole ? [{ role: legacyRole._id }] : [])] };
  const users = await User.find(legacyFilter).select("email companyRole role company assignedProperties");
  log(`${users.length} legacy admin account(s)`);

  for (const user of users) {
    const update = { companyRole: "hoteladmin" };
    if (legacyRole && String(user.role) === String(legacyRole._id) && hotelAdminRole) update.role = hotelAdminRole._id;
    if ((!user.assignedProperties || user.assignedProperties.length === 0) && user.company) {
      const hotels = await Hotel.find({ company: user.company }).select("_id name").lean();
      update.assignedProperties = hotels.map((h) => h._id);
      log(`  ${user.email}: assign ${hotels.length} company hotel(s)`);
    }
    log(`  ${user.email}: -> hoteladmin`);
    if (apply) await User.updateOne({ _id: user._id }, { $set: update });
  }

  if (legacyRole) {
    const stillUsed = apply ? await User.countDocuments({ role: legacyRole._id }) : users.filter((u) => String(u.role) === String(legacyRole._id) && !hotelAdminRole).length;
    if (stillUsed === 0) {
      log("remove Role 'admin'");
      if (apply) await Role.deleteOne({ _id: legacyRole._id });
    } else {
      log(`keep Role 'admin' (${stillUsed} user(s) still reference it)`);
    }
  }

  if (!apply) log("No changes written. Re-run with --apply to migrate.");
};

run()
  .catch((error) => {
    console.error("Role migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
