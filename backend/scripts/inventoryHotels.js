/**
 * Read-only inventory of every hotel and the data attached to it.
 * Changes nothing. Use it to decide which hotels are demo data before removing any.
 *
 *   cd backend && node scripts/inventoryHotels.js
 *   node scripts/inventoryHotels.js --csv     (also writes hotel-inventory.csv)
 */
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), "../.env"), quiet: true });
process.env.LOG_LEVEL ||= "error";

const { Hotel } = await import("../models/hotel.schema.js");
const { Company } = await import("../models/company.schema.js");
const { User } = await import("../models/user.schema.js");
const { Room } = await import("../models/room.schema.js");
const { Booking } = await import("../models/booking.schema.js");
const { Payout } = await import("../models/payout.model.js");
const { Refund } = await import("../models/refund.model.js");
const { Review } = await import("../models/review.model.js");
const { Order } = await import("../models/order.schema.js");
const { Invoice } = await import("../models/invoice.schema.js");
const { HotelBill } = await import("../models/hotelBill.schema.js");
const { Role } = await import("../models/role.schema.js");

const byHotel = async (Model, extra = {}) => {
  const rows = await Model.aggregate([{ $match: { hotel: { $ne: null }, ...extra } }, { $group: { _id: "$hotel", n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
};

// Same connection as the app (database from MONGODB_URI, Windows certificate and DNS fallbacks).
const { default: connectDB } = await import("../config/db.js");
if (!(await connectDB())) {
  console.error("\nCould not connect to the database in backend/.env (MONGODB_URI).\n");
  process.exit(1);
}
const dbName = mongoose.connection.name;

const [hotels, rooms, bookings, payouts, refunds, reviews, orders, invoices, bills] = await Promise.all([
  Hotel.find({}).select("name location.city status isActive createdAt company owner contact").lean(),
  byHotel(Room), byHotel(Booking), byHotel(Payout), byHotel(Refund), byHotel(Review), byHotel(Order), byHotel(Invoice), byHotel(HotelBill),
]);

const companyIds = [...new Set(hotels.map((h) => String(h.company || "")).filter(Boolean))];
const companies = new Map((await Company.find({ _id: { $in: companyIds } }).select("name owner").lean()).map((c) => [String(c._id), c]));
const owners = new Map((await User.find({ _id: { $in: [...companies.values()].map((c) => c.owner).filter(Boolean) } }).select("email").lean()).map((u) => [String(u._id), u.email]));

const staff = await User.aggregate([
  { $unwind: "$assignedProperties" },
  { $group: { _id: "$assignedProperties", n: { $sum: 1 } } },
]);
const staffBy = new Map(staff.map((r) => [String(r._id), r.n]));

const rows = hotels
  .map((h) => {
    const id = String(h._id);
    const company = companies.get(String(h.company || ""));
    return {
      id,
      name: h.name,
      city: h.location?.city || "",
      status: h.status || "",
      created: h.createdAt ? h.createdAt.toISOString().slice(0, 10) : "",
      company: company?.name || "(none)",
      ownerEmail: company ? owners.get(String(company.owner)) || "" : "",
      rooms: rooms.get(id) || 0,
      bookings: bookings.get(id) || 0,
      invoices: invoices.get(id) || 0,
      orders: orders.get(id) || 0,
      reviews: reviews.get(id) || 0,
      payouts: payouts.get(id) || 0,
      refunds: refunds.get(id) || 0,
      hotelBills: bills.get(id) || 0,
      staff: staffBy.get(id) || 0,
    };
  })
  .sort((a, b) => a.created.localeCompare(b.created) || a.name.localeCompare(b.name));

console.log(`\nDatabase: ${dbName}   Hotels: ${rows.length}\n`);
console.table(rows.map(({ id, ...r }) => r));

const roleDocs = await Role.find({}).select("name").lean();
const roleName = new Map(roleDocs.map((r) => [String(r._id), r.name]));
const users = await User.find({}).select("email role companyRole company createdAt").lean();
const tally = {};
for (const u of users) {
  const r = u.companyRole || roleName.get(String(u.role)) || "unknown";
  tally[r] = (tally[r] || 0) + 1;
}
console.log("Accounts by role:", tally);
console.log(
  "Totals → payouts:", await Payout.countDocuments(), "| refunds:", await Refund.countDocuments(),
  "| bookings:", await Booking.countDocuments(), "| reviews:", await Review.countDocuments(), "\n",
);

if (process.argv.includes("--csv")) {
  const header = Object.keys(rows[0] || { id: "" });
  const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const out = [header.join(","), ...rows.map((r) => header.map((k) => esc(r[k])).join(","))].join("\n");
  fs.writeFileSync("hotel-inventory.csv", out);
  console.log("Wrote hotel-inventory.csv");
}
await mongoose.disconnect();
