/**
 * StayHaven demo seed — one command for a complete, realistic dataset.
 *
 *   cd backend && npm run seed
 *   (or from the repo root: npm run seed)
 *
 * WIPES the target database, then creates hotels across Nepal with rooms,
 * QR tables, menus, staff for every role, guests, bookings in every state,
 * invoices and payments, restaurant tabs and orders, housekeeping and
 * maintenance work, guest requests, reviews, finance records and the public
 * website content. Refuses to run against production or a database that is
 * not clearly disposable (see ./safety.js).
 *
 * Options:
 *   --wipe=<dbName>   confirm wiping a non-local database by repeating its name
 *   --quiet           only print the final summary
 */
import dotenv from "dotenv";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), "../.env"), quiet: true });
process.env.LOG_LEVEL = process.env.SEED_LOG_LEVEL || "error";

const { checkSeedTarget } = await import("./safety.js");
const D = await import("./data.js");

const quiet = process.argv.includes("--quiet");
const say = (...args) => { if (!quiet) console.log(...args); };

const target = checkSeedTarget({
  uri: process.env.MONGODB_URI,
  dbName: process.env.SEED_DB_NAME,
  nodeEnv: process.env.NODE_ENV,
  argv: process.argv.slice(2),
});
if (!target.ok) {
  console.error(`\n✋ Seed refused: ${target.reason}\n`);
  process.exit(1);
}

const mongoose = (await import("mongoose")).default;
const bcrypt = (await import("bcryptjs")).default;
const { Role } = await import("../models/role.schema.js");
const { User } = await import("../models/user.schema.js");
const { Company } = await import("../models/company.schema.js");
const { Hotel } = await import("../models/hotel.schema.js");
const { Room } = await import("../models/room.schema.js");
const { HotelTable } = await import("../models/hotelTable.schema.js");
const { MenuItem } = await import("../models/menuItem.schema.js");
const { Guest } = await import("../models/guest.schema.js");
const { Booking } = await import("../models/booking.schema.js");
const { Invoice } = await import("../models/invoice.schema.js");
const { PaymentTransaction } = await import("../models/paymentTransaction.schema.js");
const { Order } = await import("../models/order.schema.js");
const { DiningSession } = await import("../models/diningSession.schema.js");
const { HousekeepingTask } = await import("../models/housekeepingTask.schema.js");
const { MaintenanceSchedule } = await import("../models/maintenanceSchedule.schema.js");
const { GuestRequest } = await import("../models/guestRequest.schema.js");
const { WaiterCall } = await import("../models/waitercall.schema.js");
const { TableAssignment } = await import("../models/tableAssignment.schema.js");
const { StockItem } = await import("../models/stockItem.schema.js");
const { Review } = await import("../models/review.model.js");
const { Commission } = await import("../models/commission.model.js");
const { Payout } = await import("../models/payout.model.js");
const { Refund } = await import("../models/refund.model.js");
const { PlatformSettings } = await import("../models/platformSettings.model.js");
const { Notification } = await import("../models/notification.schema.js");
const { Message } = await import("../models/message.schema.js");
const { ActivityLog } = await import("../models/activityLog.schema.js");
const { ShiftHandover } = await import("../models/shiftHandover.schema.js");
const { default: Feedback } = await import("../models/feedback.schema.js");
const { HeroBanner } = await import("../models/HeroBanner.model.js");
const { Destination } = await import("../models/Destination.model.js");
const { Offer } = await import("../models/Offer.model.js");
const { Membership } = await import("../models/Membership.model.js");
const { AboutContent } = await import("../models/AboutContent.model.js");
const { FooterContent } = await import("../models/FooterContent.model.js");
const { SiteSettings } = await import("../models/SiteSettings.model.js");
const { FeaturedHotel } = await import("../models/FeaturedHotel.model.js");
const { NewsletterSubscriber } = await import("../models/newsletterSubscriber.model.js");
const { LegalDocument, LegalDocumentVersion } = await import("../models/legalDocument.model.js");
const { FaqItem } = await import("../models/faqItem.model.js");
const { GuestReminder } = await import("../models/guestReminder.model.js");
const { LEGAL_TEMPLATES, FAQ_STARTER } = await import("../templates/legalTemplates.js");
const { generateTableQRCode, generateRoomQRCode } = await import("../utils/qrGenerator.js");
const { bookingQuote } = await import("../utils/paymentMoney.js");
const { getBookingTaxRate } = await import("../services/bookingTax.js");
const { recomputeHotelRating } = await import("../services/reviewService.js");
const dining = await import("../services/diningSessionService.js");

// ─────────────────────────────────────────────────────────────
// Deterministic randomness, dates and money helpers
// ─────────────────────────────────────────────────────────────

let rngState = 20261117;
const rand = () => {
  rngState = (rngState * 1664525 + 1013904223) % 4294967296;
  return rngState / 4294967296;
};
const between = (min, max) => min + Math.floor(rand() * (max - min + 1));
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (p) => rand() < p;

const DAY = 864e5;
const startOfToday = new Date();
startOfToday.setHours(0, 0, 0, 0);
const dayAt = (offset, hour = 12, minute = 0) => {
  const d = new Date(startOfToday.getTime() + offset * DAY);
  d.setHours(hour, minute, 0, 0);
  return d;
};
const minutesAgo = (m) => new Date(Date.now() - m * 60000);
const rupees = (paisa) => Math.round(paisa) / 100;
const ref = (prefix) => `${prefix}${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

/** Write timestamps that Mongoose would otherwise set to "now". */
const backdate = (Model, id, fields) => Model.collection.updateOne({ _id: id }, { $set: fields });

// ─────────────────────────────────────────────────────────────
// Run
// ─────────────────────────────────────────────────────────────

const counts = {};
const tally = (key, n = 1) => { counts[key] = (counts[key] || 0) + n; };
const credentials = [];

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.SEED_DB_NAME || undefined });
  const dbName = mongoose.connection.name;
  say(`\n🌱 Seeding "${dbName}" on ${mongoose.connection.host} …`);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  const passwordHash = await bcrypt.hash(D.DEMO_PASSWORD, 10);

  // Roles
  const roleNames = ["staff", "guest", "owner", "chief", "waiter", "manager", "hoteladmin", "receptionist", "housekeeping", "maintenance", "superadmin"];
  const roles = {};
  for (const name of roleNames) roles[name] = await Role.create({ name, isSystemRole: true });

  let usernameSeq = 0;
  const makeUser = async ({ fullname, email, role, companyRole, company, hotels = [], contact, createdBy, password }) => {
    usernameSeq += 1;
    const user = new User({
      fullname,
      username: `${email.split("@")[0].replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 20)}${usernameSeq}`,
      email,
      password: password ? password : passwordHash,
      role: roles[role]._id,
      companyRole,
      company: company || null,
      assignedProperties: hotels,
      contact,
      isActive: true,
      accountStatus: "active",
      onboardedAt: dayAt(-120),
      createdBy: createdBy || null,
      lastLoginAt: minutesAgo(between(10, 60 * 72)),
    });
    if (!password) user.$locals.passwordAlreadyHashed = true;
    await user.save();
    tally(`users:${role}`);
    return user;
  };

  // Superadmin: use the deployment's configured account when present.
  const superEmail = process.env.SUPERADMIN_EMAIL || "superadmin@stayhaven.test";
  const superPassword = process.env.SUPERADMIN_PASSWORD || null;
  const superadmin = await makeUser({ fullname: "StayHaven Platform Admin", email: superEmail, role: "superadmin", password: superPassword });
  credentials.push(["Superadmin", superEmail, superPassword ? "(SUPERADMIN_PASSWORD from .env)" : D.DEMO_PASSWORD, "/staff/login → /superadmindashboard"]);

  await PlatformSettings.create({ _id: "singleton", globalCommissionRate: 10, updatedBy: superadmin._id });
  await Commission.create([
    { scope: "global", rate: 10, priority: 0, isActive: true, createdBy: superadmin._id, validFrom: dayAt(-365) },
  ]);

  // ── Companies and owners ──
  const companies = {};
  for (const c of D.COMPANIES) {
    const ownerId = new mongoose.Types.ObjectId();
    const company = await Company.create({
      name: c.name, legalName: c.legalName, type: c.type, description: c.description,
      contact: { phone: c.phone, email: c.email },
      address: c.address, taxId: c.taxId,
      owner: ownerId,
      subscriptionTier: c.key === "lumbini" ? "free" : "premium",
      subscriptionStatus: c.key === "lumbini" ? "trial" : "active",
      subscriptionStartDate: dayAt(-300),
      settings: { defaultCurrency: "NPR", timezone: "Asia/Kathmandu" },
      isVerified: c.key !== "lumbini",
      verifiedAt: c.key !== "lumbini" ? dayAt(-290) : undefined,
      status: c.key === "lumbini" ? "pending_review" : "active",
    });
    const owner = await makeUser({ fullname: c.owner.fullname, email: c.owner.email, role: "owner", companyRole: "owner", company: company._id, contact: c.owner.phone });
    await Company.updateOne({ _id: company._id }, { $set: { owner: owner._id } });
    companies[c.key] = { doc: company, owner, def: c };
    credentials.push([`Owner — ${c.name}`, c.owner.email, D.DEMO_PASSWORD, "/hoteladmin-dashboard"]);
  }

  // ── Hotels, rooms, tables, menus, staff ──
  const hotels = {};
  const nameCursor = {};
  const staffName = (role) => {
    const list = D.STAFF_NAMES[role];
    nameCursor[role] = (nameCursor[role] || 0) % list.length;
    return list[nameCursor[role]++];
  };

  for (const h of D.HOTELS) {
    const co = companies[h.company];
    const roomDefs = h.rooms.flatMap(([count, type, roomName, price, bedType, maxGuests, imageSet, floorStart]) =>
      Array.from({ length: count }, () => ({ type, roomName, price, bedType, maxGuests, imageSet, floorStart })));
    const prices = roomDefs.map((r) => r.price);

    const hotel = await Hotel.create({
      name: h.name, description: h.description, owner: co.owner._id, company: co.doc._id,
      location: { city: h.city, country: "Nepal", address: h.address, coordinates: h.coordinates },
      category: h.category, starRating: h.starRating,
      priceRange: { min: Math.min(...prices), max: Math.max(...prices) },
      images: h.images, amenities: h.amenities,
      contact: { phone: h.phone, email: h.email },
      bankTransferAccount: h.bank ? { enabled: true, ...h.bank } : { enabled: false },
      restaurantBilling: { taxRate: 13, serviceChargeRate: h.serviceChargeRate, taxOnServiceCharge: true },
      status: h.status,
      statusChangedAt: h.status === "approved" ? dayAt(-280) : dayAt(-2),
      featured: h.featured,
      isActive: true,
      totalRooms: roomDefs.length,
    });
    await backdate(Hotel, hotel._id, { createdAt: h.status === "approved" ? dayAt(-290) : dayAt(-3) });
    tally("hotels");

    // Rooms, numbered per floor (101, 102, 201 …)
    const perFloor = {};
    const rooms = [];
    for (const r of roomDefs) {
      const floor = r.floorStart;
      perFloor[floor] = (perFloor[floor] || 0) + 1;
      const room = new Room({
        hotel: hotel._id, company: co.doc._id,
        roomName: r.roomName, roomNumber: `${floor}${String(perFloor[floor]).padStart(2, "0")}`,
        type: r.type, price: r.price, floor, maxGuests: r.maxGuests,
        capacity: { adults: Math.min(r.maxGuests, 2), children: r.maxGuests > 2 ? 1 : 0 },
        bedType: r.bedType, status: "available",
        description: `${r.roomName} on floor ${floor}. ${r.bedType} bed, sleeps ${r.maxGuests}.`,
        amenities: ["Free Wi-Fi", "Hot shower", "Kettle", ...(r.price > 8000 ? ["Mini bar", "Bathtub"] : []), ...(r.price > 5000 ? ["Smart TV"] : [])],
        images: D_ROOM_IMAGES(r.imageSet),
        lastCleaned: dayAt(-1, 11),
      });
      await room.save();
      const qr = await generateRoomQRCode(room.uniqueToken, String(hotel._id));
      room.qrCodeData = qr.qrCodeData;
      room.qrCodeImage = qr.qrCodeImage;
      await room.save();
      rooms.push(room);
    }
    tally("rooms", rooms.length);

    // Tables with QR codes
    const tables = [];
    for (const [number, location, capacity] of h.tables) {
      const table = new HotelTable({
        hotel: hotel._id, company: co.doc._id, tableNumber: number,
        tableName: `${location[0].toUpperCase()}${location.slice(1)} ${number}`,
        capacity, location, status: "available", createdBy: co.owner._id,
      });
      await table.save();
      const qr = await generateTableQRCode(table.uniqueToken, String(hotel._id));
      table.qrCodeData = qr.qrCodeData;
      table.qrCodeImage = qr.qrCodeImage;
      await table.save();
      tables.push(table);
    }
    tally("tables", tables.length);

    // Menu
    const menuRows = [...D.MENU_CORE, ...(D.MENU_EXTRAS[h.key] || [])];
    const menu = await MenuItem.insertMany(menuRows.map(([name, category, price, description, isVeg, spiceLevel, preparationTime, image], i) => ({
      hotel: hotel._id, name, category, price, description, isVeg, spiceLevel, preparationTime: Math.min(120, Math.max(5, preparationTime)),
      image: image || undefined,
      // A couple of items sold out today so the "unavailable" state is visible.
      isAvailable: !(h.key === "thamel" && ["Chicken Choila", "Fresh Orange Juice"].includes(name)),
      dietary: isVeg ? ["vegetarian"] : [],
      orderType: category === "Drinks" ? "BOT" : "KOT",
      displayOrder: i,
    })));
    tally("menuItems", menu.length);

    // Staff
    const staff = { hoteladmin: [], manager: [], receptionist: [], waiter: [], chief: [], housekeeping: [], maintenance: [] };
    if (h.staff) {
      const add = async (role, n, label) => {
        for (let i = 0; i < n; i++) {
          const email = `${label}${n > 1 ? i + 1 : ""}.${h.slug}@stayhaven.test`;
          const user = await makeUser({
            fullname: staffName(role), email, role, companyRole: role, company: co.doc._id,
            hotels: [hotel._id], contact: `98${between(40, 69)}${between(100000, 999999)}`, createdBy: co.owner._id,
          });
          staff[role].push(user);
          if (i === 0) credentials.push([`${ROLE_LABEL[role]} — ${h.name}`, email, D.DEMO_PASSWORD, ROLE_HOME[role]]);
        }
      };
      await add("hoteladmin", 1, "admin");
      if (h.staff.manager) await add("manager", 1, "manager");
      await add("receptionist", h.staff.receptionists, "reception");
      await add("waiter", h.staff.waiters, "waiter");
      await add("chief", h.staff.chefs, "kitchen");
      await add("housekeeping", h.staff.housekeeping, "housekeeping");
      await add("maintenance", h.staff.maintenance, "maintenance");
      await Hotel.updateOne({ _id: hotel._id }, { $set: { propertyManager: (staff.manager[0] || staff.hoteladmin[0])._id } });
    }

    hotels[h.key] = { def: h, doc: hotel, company: co.doc, owner: co.owner, rooms, tables, menu, staff };
  }
  // Owners see every hotel in their company.
  for (const co of Object.values(companies)) {
    const ids = Object.values(hotels).filter((x) => String(x.company._id) === String(co.doc._id)).map((x) => x.doc._id);
    await User.updateOne({ _id: co.owner._id }, { $set: { assignedProperties: ids } });
    await Company.updateOne({ _id: co.doc._id }, { $set: { totalProperties: ids.length, "settings.features.multiProperty": ids.length > 1 } });
  }

  // ── Guests ──
  const guestUsers = [];
  for (const [fullname, local, phone, country] of D.GUESTS) {
    const user = await makeUser({ fullname, email: `${local}@example.com`, role: "guest", contact: phone });
    guestUsers.push({ user, fullname, phone, country, email: `${local}@example.com` });
  }
  credentials.push(["Guest (has a stay in progress)", "sita.gurung@example.com", D.DEMO_PASSWORD, "/login → /guest-dashboard"]);
  for (const g of guestUsers) g.key = String(g.user._id);

  // Walk-in and OTA guests: a guest profile at the hotel, no StayHaven account.
  const walkIns = [];
  for (let i = 0; i < 140; i++) {
    const international = i % 4 === 0;
    let fullname, country;
    if (international) [fullname, country] = D.INTERNATIONAL_GUESTS[(i / 4) % D.INTERNATIONAL_GUESTS.length];
    else { fullname = `${pick(D.FIRST_NAMES_NP)} ${pick(D.LAST_NAMES_NP)}`; country = "Nepal"; }
    const local = fullname.toLowerCase().normalize("NFD").replace(/[^a-z ]/g, "").replace(/ /g, ".");
    walkIns.push({ key: `walkin-${i}`, user: null, fullname, country, phone: `98${between(0, 6)}${between(1000000, 9999999)}`, email: chance(0.7) ? `${local}${i}@example.com` : undefined });
  }

  // ── Bookings, guest profiles, invoices, payments ──
  const guestProfiles = new Map(); // `${hotelId}:${userId}` → Guest
  const profileFor = async (hotelCtx, g) => {
    const key = `${hotelCtx.doc._id}:${g.key}`;
    if (guestProfiles.has(key)) return guestProfiles.get(key);
    const profile = await Guest.create({
      hotel: hotelCtx.doc._id, company: hotelCtx.company._id,
      fullName: g.fullname, email: g.email, phone: g.phone, country: g.country,
      idType: g.country === "Nepal" ? "Citizenship" : "Passport",
      idNumber: g.country === "Nepal" ? `${between(10, 75)}-01-${between(10, 99)}-${between(10000, 99999)}` : `P${between(1000000, 9999999)}`,
      status: "Checked-Out",
    });
    guestProfiles.set(key, profile);
    tally("guestProfiles");
    return profile;
  };

  const ONLINE = [["khalti", "Online Payment"], ["esewa", "Online Payment"], ["bank-transfer", "Bank Transfer"], ["cash", "Cash"], ["card", "Credit Card"]];
  const bookingsByHotel = {};
  // Sita Gurung is always in house at Thamel so the guest portal has a live stay.
  const sita = guestUsers[0];

  for (const ctx of Object.values(hotels)) {
    if (ctx.def.status !== "approved") continue;
    const list = [];
    bookingsByHotel[ctx.def.key] = list;
    const receptionist = ctx.staff.receptionist[0];
    let guestIdx = between(0, guestUsers.length - 1);

    for (const [roomIdx, room] of ctx.rooms.entries()) {
      // Each room gets a non-overlapping timeline from ~80 days ago to ~35 days ahead.
      let cursor = -between(70, 85);
      let first = true;
      const isSitaRoom = ctx.def.key === "thamel" && roomIdx === 4;
      let sitaPlaced = false;
      while (cursor < 35) {
        // Gaps between stays keep occupancy around 55-65%.
        cursor += first ? 0 : between(1, 6);
        first = false;
        let nights = between(1, 4);
        let inDay = cursor;
        let outDay = cursor + nights;
        // Sita Gurung is always mid-stay (arrived 3 days ago, leaves in 2) so
        // the guest portal demo has a live booking.
        const sitaStay = isSitaRoom && !sitaPlaced && inDay >= -10;
        if (sitaStay) {
          inDay = Math.max(inDay, -3);
          outDay = 2;
          nights = outDay - inDay;
          sitaPlaced = true;
        }
        cursor = outDay;

        // Leave some rooms empty tonight so availability looks realistic.
        const spansToday = inDay <= 0 && outDay > 0;
        if (!sitaStay && spansToday && chance(0.35)) continue;
        if (!sitaStay && inDay > 0 && chance(0.45)) continue; // future is sparser

        let g;
        if (sitaStay) g = sita;
        else if (chance(0.35)) { guestIdx = (guestIdx + between(1, 5)) % guestUsers.length; g = guestUsers[guestIdx]; }
        else g = pick(walkIns);

        let status;
        if (outDay < 0) status = chance(0.08) ? "Cancelled" : chance(0.04) ? "No-Show" : "Checked-Out";
        else if (outDay === 0) status = chance(0.5) ? "Checked-In" : "Checked-Out"; // due out today
        else if (inDay <= 0) status = "Checked-In";
        else if (inDay === 1 && chance(0.3)) status = "Pending";
        else status = chance(0.12) ? "Pending" : chance(0.06) ? "Cancelled" : "Confirmed";
        // Today's arrivals: some bookings starting today are not checked in yet.
        if (!sitaStay && inDay === 0 && status === "Checked-In" && chance(0.5)) status = "Confirmed";
        if (sitaStay) status = "Checked-In";

        const quote = bookingQuote(room.price, nights, await getBookingTaxRate());
        const total = rupees(quote.totalPaisa);
        const [gatewayMethod, invoiceMethod] = pick(ONLINE);
        const profile = await profileFor(ctx, g);
        const createdAt = dayAt(Math.min(inDay - between(2, 25), -1), between(8, 21), between(0, 59));

        const booking = new Booking({
          user: g.user?._id,
          guestInfo: { name: g.fullname, phone: g.phone, email: g.email, idType: profile.idType, idNumber: profile.idNumber },
          hotel: ctx.doc._id, company: ctx.company._id, room: room._id,
          checkIn: dayAt(inDay, 14), checkOut: dayAt(outDay, 12),
          guests: { adults: Math.min(room.maxGuests, between(1, 2)), children: room.maxGuests > 2 && chance(0.4) ? 1 : 0 },
          totalAmount: total, currency: "NPR", priceBreakdown: quote,
          status, paymentStatus: "unpaid",
          bookingSource: g.user ? pick(["web", "web", "mobile"]) : pick(["Walk-in", "Booking.com", "Agoda", "Expedia", "Website"]),
          guest: profile._id, durationNights: nights,
          isVip: chance(0.08),
          specialRequests: chance(0.25) ? pick(["Late arrival around 10 pm", "Extra pillow please", "Ground floor if possible", "Vegetarian breakfast", "Airport pickup from TIA"]) : undefined,
          expectedArrivalTime: inDay >= 0 ? pick(["13:00", "15:30", "18:00", "21:00"]) : undefined,
          confirmationCode: ref("SH-"),
        });

        // Payment state per status
        let paidPaisa = 0;
        let txnStatus = "captured";
        let method = gatewayMethod;
        if (status === "Checked-Out") paidPaisa = quote.totalPaisa;
        else if (status === "Checked-In") paidPaisa = chance(0.6) ? quote.totalPaisa : Math.round(quote.totalPaisa * 0.3 / 100) * 100;
        else if (status === "Confirmed") paidPaisa = chance(0.75) ? quote.totalPaisa : 0;
        else if (status === "Pending") {
          // Some pending bookings are waiting for a bank transfer to be checked.
          if (chance(0.5) && ctx.def.bank) { method = "bank-transfer"; txnStatus = "pending"; }
        } else if (status === "Cancelled") paidPaisa = chance(0.4) ? quote.totalPaisa : 0;

        if (paidPaisa > 0) {
          booking.paymentStatus = paidPaisa >= quote.totalPaisa ? "paid" : "partial";
          booking.paidAmount = rupees(paidPaisa);
          booking.paidAt = new Date(createdAt.getTime() + 10 * 60000);
          booking.paymentMethod = method;
          booking.paymentReference = ref(method === "khalti" ? "KH" : method === "esewa" ? "ES" : method === "bank-transfer" ? "NB" : "PAY");
        }
        if (status === "Cancelled") {
          booking.cancellationReason = pick(["Change of travel plans", "Flight cancelled", "Booked elsewhere by mistake"]);
          booking.cancelledAt = new Date(createdAt.getTime() + between(1, 5) * DAY);
          booking.cancelledBy = g.user?._id || receptionist?._id;
          if (paidPaisa > 0) booking.paymentStatus = chance(0.5) ? "refunded" : "paid";
        }
        await booking.save();
        await backdate(Booking, booking._id, { createdAt, updatedAt: createdAt });
        tally(`bookings:${status}`);

        // Invoice + transaction for anything money has touched
        if (paidPaisa > 0 || ["Checked-In", "Checked-Out"].includes(status)) {
          const invoice = await Invoice.create({
            hotel: ctx.doc._id, company: ctx.company._id, booking: booking._id, guest: profile._id,
            bookingRef: booking.bookingId, guestName: g.fullname,
            room: { type: room.type, number: room.roomNumber },
            checkIn: booking.checkIn, checkOut: booking.checkOut, nights,
            charges: { room: rupees(quote.subtotalPaisa), extras: 0, taxRate: quote.taxRate, tax: rupees(quote.taxPaisa), total },
            paid: rupees(paidPaisa), balance: rupees(quote.totalPaisa - paidPaisa),
            paymentMethod: invoiceMethod,
            status: paidPaisa >= quote.totalPaisa ? (booking.paymentStatus === "refunded" ? "refunded" : "paid") : paidPaisa > 0 ? "partial" : "pending",
            issuedAt: createdAt, dueDate: booking.checkOut,
            paidAt: paidPaisa >= quote.totalPaisa ? booking.paidAt : undefined,
          });
          await backdate(Invoice, invoice._id, { createdAt });
          tally("invoices");
          if (paidPaisa > 0) {
            const txn = await PaymentTransaction.create({
              hotel: ctx.doc._id, company: ctx.company._id, booking: booking._id, invoice: invoice._id, guest: profile._id,
              type: "capture", amount: rupees(paidPaisa), currency: "NPR", method,
              reference: booking.paymentReference, status: status === "Checked-Out" ? "settled" : "captured",
              processedBy: method === "cash" || method === "card" || !g.user ? receptionist?._id : g.user._id,
              processedByName: method === "cash" || method === "card" ? receptionist?.fullname : g.fullname,
              notes: method === "cash" ? "Collected at front desk" : `${method} payment verified`,
            });
            await backdate(PaymentTransaction, txn._id, { createdAt: booking.paidAt });
            tally("transactions");
          }
        }
        if (txnStatus === "pending") {
          const txn = await PaymentTransaction.create({
            hotel: ctx.doc._id, company: ctx.company._id, booking: booking._id, guest: profile._id,
            type: "capture", amount: total, currency: "NPR", method: "bank-transfer",
            reference: ref("NB"), status: "pending", processedBy: g.user?._id, processedByName: g.fullname,
            notes: `Bank transfer from ${pick(["Nabil Bank", "NIC Asia Bank", "Global IME Bank", "Himalayan Bank"])} — awaiting verification`,
          });
          await backdate(PaymentTransaction, txn._id, { createdAt: minutesAgo(between(30, 600)) });
          tally("bankTransfersAwaitingReview");
        }

        list.push({ booking, room, guest: g, profile, status, inDay, outDay, total, paidPaisa });
      }
    }

    // Room statuses and guest profile totals from the timeline
    for (const room of ctx.rooms) {
      const inHouse = list.find((b) => String(b.room._id) === String(room._id) && b.status === "Checked-In");
      const arrivingToday = list.find((b) => String(b.room._id) === String(room._id) && b.status === "Confirmed" && b.inDay === 0);
      const departedToday = list.find((b) => String(b.room._id) === String(room._id) && b.status === "Checked-Out" && b.outDay === 0);
      let status = "available";
      if (inHouse) status = "occupied";
      else if (arrivingToday) status = "reserved";
      else if (departedToday) status = "cleaning";
      room.status = status;
      await Room.updateOne({ _id: room._id }, { $set: { status } });
    }
    // Guest emails already sent in the last few days (Reception → Guest emails).
    const reminderOf = (b, kind, at, extra = {}) => GuestReminder.create({
      booking: b.booking._id, hotel: ctx.doc._id, company: ctx.company._id, kind, email: b.booking.guestInfo?.email || "",
      guestName: b.booking.guestInfo?.name || "", dueAt: at, status: "sent", sentAt: new Date(at.getTime() + 60000), attempts: 1, sendCount: 1, ...extra,
    });
    let seededReminders = 0;
    for (const b of list) {
      if (!b.booking.guestInfo?.email) continue;
      if (b.inDay >= -3 && b.inDay <= 0 && ["Pending", "Confirmed", "Checked-In", "Checked-Out"].includes(b.status)) {
        await reminderOf(b, "arrival", dayAt(b.inDay - 1, 10));
        seededReminders += 1;
      }
      if (b.status === "Checked-Out" && b.outDay >= -3 && b.outDay <= -1) {
        await reminderOf(b, "checkout", dayAt(b.outDay, 7));
        seededReminders += 1;
        if (b.outDay <= -2) { await reminderOf(b, "after_stay", dayAt(b.outDay + 1, 11)); seededReminders += 1; }
      }
    }
    tally("guest-emails", seededReminders);

    // One room per larger hotel is out of service for maintenance.
    const free = ctx.rooms.filter((r) => r.status === "available");
    if (ctx.rooms.length >= 8 && free.length > 2) {
      const r = free[free.length - 1];
      r.status = "maintenance";
      await Room.updateOne({ _id: r._id }, { $set: { status: "maintenance" } });
    }

    for (const profile of new Set(list.map((b) => b.profile))) {
      const mine = list.filter((b) => b.profile === profile);
      const stays = mine.filter((b) => b.status === "Checked-Out");
      const current = mine.find((b) => b.status === "Checked-In");
      const upcoming = mine.find((b) => ["Confirmed", "Pending"].includes(b.status) && b.inDay >= 0);
      const spent = stays.reduce((s, b) => s + b.total, 0);
      const tier = spent > 60000 ? "Gold" : spent > 25000 ? "Silver" : "Bronze";
      await Guest.updateOne({ _id: profile._id }, {
        $set: {
          totalStays: stays.length, totalSpent: Math.round(spent), loyaltyPoints: Math.floor(spent / 100),
          membershipTier: tier, vipStatus: mine.some((b) => b.booking.isVip),
          status: current ? "In-House" : upcoming ? "Reserved" : "Checked-Out",
          currentBooking: (current || upcoming)?.booking._id, currentRoom: current?.room.roomNumber,
        },
      });
    }

    const revenue = list.filter((b) => b.paidPaisa > 0 && b.status !== "Cancelled").reduce((s, b) => s + rupees(b.paidPaisa), 0);
    await Hotel.updateOne({ _id: ctx.doc._id }, {
      $set: {
        totalBookings: list.length,
        totalRevenue: Math.round(revenue),
        availableRooms: ctx.rooms.filter((r) => r.status === "available").length,
      },
    });
  }

  // ── Restaurant: closed history, open tabs, live kitchen orders ──
  for (const ctx of Object.values(hotels)) {
    if (ctx.def.status !== "approved" || !ctx.tables.length) continue;
    const waiter = ctx.staff.waiter[0];
    const available = ctx.menu.filter((m) => m.isAvailable);
    const lines = () => Array.from({ length: between(1, 4) }, () => pick(available))
      .filter((m, i, arr) => arr.indexOf(m) === i)
      .map((m) => ({ menuItem: m._id, name: m.name, price: m.price, quantity: between(1, 3) }));
    const placeOrder = async ({ session, type, table, room, status, customer, minutes }) => {
      const items = lines();
      const order = new Order({
        hotel: ctx.doc._id, session: session._id, orderType: type,
        table: table?._id, tableNumber: table?.tableNumber, room: room?._id, roomNumber: room?.roomNumber,
        orderBy: type === "dineIn" && chance(0.5) ? waiter._id : undefined,
        orderByName: type === "dineIn" ? waiter.fullname : customer?.fullname,
        isGuestOrder: type !== "dineIn" || chance(0.4),
        customerId: customer?.user?._id, customerName: customer?.fullname || session.customerName, customerPhone: customer?.phone,
        items, totalPrice: items.reduce((s, i) => s + i.price * i.quantity, 0),
        status, preparationTime: Math.max(...items.map((i) => available.find((m) => String(m._id) === String(i.menuItem))?.preparationTime || 15)),
        notes: chance(0.2) ? pick(["Less spicy please", "No onion", "Extra achar", "Serve together"]) : undefined,
      });
      const placedAt = minutesAgo(minutes);
      if (["preparing", "ready", "delivered"].includes(status)) order.startedPreparingAt = new Date(placedAt.getTime() + 3 * 60000);
      if (["ready", "delivered"].includes(status)) order.readyAt = new Date(placedAt.getTime() + 18 * 60000);
      if (status === "delivered") order.deliveredAt = new Date(placedAt.getTime() + 22 * 60000);
      await order.save();
      await backdate(Order, order._id, { createdAt: placedAt, updatedAt: placedAt });
      tally(`orders:${status}`);
      return order;
    };

    // History: closed, paid dine-in tabs over the last few weeks.
    for (let i = 0; i < 10; i++) {
      const table = pick(ctx.tables);
      const { session } = await dining.openTableSession({ hotel: ctx.doc, table, source: "staff", user: waiter, customerName: pick(D.GUESTS)[0] });
      const minutes = between(2, 25) * 24 * 60 + between(0, 600);
      await placeOrder({ session, type: "dineIn", table, status: "delivered", minutes });
      if (chance(0.4)) await placeOrder({ session, type: "dineIn", table, status: "delivered", minutes: minutes - 15 });
      await dining.recalculateSession(session._id);
      const method = pick(["cash", "cash", "khalti", "esewa", "card"]);
      await dining.recordPayment({
        sessionId: session._id, hotel: ctx.doc, method,
        reference: method === "cash" || method === "card" ? undefined : ref(method === "khalti" ? "KH" : "ES"),
        idempotencyKey: crypto.randomUUID(), user: waiter,
      });
      const closed = await dining.closeSession({ sessionId: session._id, hotel: ctx.doc, user: waiter });
      const closedAt = minutesAgo(minutes - 40);
      await backdate(DiningSession, closed._id, { openedAt: minutesAgo(minutes), closedAt, createdAt: minutesAgo(minutes), updatedAt: closedAt });
      tally("diningSessions:closed");
    }
    await HotelTable.updateMany({ hotel: ctx.doc._id }, { $set: { status: "available" } });

    // Live: two open tables with orders at different kitchen stages.
    const liveStatuses = [["pending", 3], ["preparing", 12], ["ready", 20], ["confirmed", 6]];
    for (const [i, table] of ctx.tables.slice(0, 2).entries()) {
      const { session } = await dining.openTableSession({ hotel: ctx.doc, table, source: i === 0 ? "qr" : "staff", user: i === 0 ? null : waiter, customerName: pick(D.GUESTS)[0] });
      const [s1, m1] = liveStatuses[i * 2];
      const [s2, m2] = liveStatuses[i * 2 + 1];
      await placeOrder({ session, type: "dineIn", table, status: "delivered", minutes: m1 + 35 });
      await placeOrder({ session, type: "dineIn", table, status: s1, minutes: m1 });
      if (ctx.def.key === "thamel") await placeOrder({ session, type: "dineIn", table, status: s2, minutes: m2 });
      await dining.recalculateSession(session._id);
      await HotelTable.updateOne({ _id: table._id }, { $set: { status: "occupied" } });
      if (i === 1) await dining.markBillRequested(session._id);
      tally("diningSessions:open");
    }

    // Room service for in-house guests, on each stay's room bill.
    // Sita's stay comes first so the guest portal shows a room-service bill.
    const inHouse = (bookingsByHotel[ctx.def.key] || []).filter((b) => b.status === "Checked-In")
      .sort((a, b) => Number(b.guest === sita) - Number(a.guest === sita)).slice(0, 2);
    for (const [i, stay] of inHouse.entries()) {
      const { session } = await dining.openStayTab({ hotel: ctx.doc, booking: { ...stay.booking.toObject(), room: stay.room }, source: i === 0 ? "portal" : "qr" });
      await placeOrder({ session, type: "roomService", room: stay.room, customer: stay.guest, status: i === 0 ? "preparing" : "pending", minutes: i === 0 ? 9 : 2 });
      await dining.recalculateSession(session._id);
      tally("diningSessions:open");
    }

    // Waiter table/room assignments (morning shift).
    for (const [i, w] of ctx.staff.waiter.entries()) {
      const mine = ctx.tables.filter((_, idx) => idx % ctx.staff.waiter.length === i).map((t) => t.tableNumber);
      const rooms = ctx.rooms.filter((_, idx) => idx % ctx.staff.waiter.length === i).map((r) => r.roomNumber);
      await TableAssignment.create({ hotel: ctx.doc._id, waiter: w._id, waiterName: w.fullname, tables: mine, rooms, shift: "morning", isActive: true, assignedBy: (ctx.staff.manager[0] || ctx.staff.hoteladmin[0])._id });
      tally("tableAssignments");
    }

    // A guest at table 1 waiting for the waiter, and a resolved call earlier.
    const t1 = ctx.tables[0];
    await WaiterCall.create({ hotel: ctx.doc._id, tableNumber: t1.tableNumber, source: "guest_qr", guestName: "Table guest", requestType: "assistance", priority: "medium", description: "Could we get some more water please?", status: "open" });
    await WaiterCall.create({ hotel: ctx.doc._id, tableNumber: ctx.tables[1].tableNumber, source: "guest_qr", requestType: "bill", priority: "medium", status: "resolved", assignedTo: waiter._id, acknowledgedAt: minutesAgo(50), resolvedAt: minutesAgo(45) });
    tally("waiterCalls", 2);
  }

  // ── Operations: housekeeping, maintenance, guest requests, stock, shifts ──
  for (const ctx of Object.values(hotels)) {
    if (ctx.def.status !== "approved") continue;
    const hk = ctx.staff.housekeeping;
    const list = bookingsByHotel[ctx.def.key] || [];
    for (const room of ctx.rooms) {
      const inHouse = list.some((b) => String(b.room._id) === String(room._id) && b.status === "Checked-In");
      const departing = list.some((b) => String(b.room._id) === String(room._id) && b.status === "Checked-In" && b.outDay === 0);
      let status = "clean";
      if (room.status === "cleaning") status = "needs-cleaning";
      else if (room.status === "maintenance") status = "maintenance";
      else if (inHouse && chance(0.5)) status = pick(["needs-cleaning", "in-progress"]);
      else if (chance(0.2)) status = "inspected";
      const assignee = hk.length ? pick(hk) : null;
      await HousekeepingTask.create({
        hotel: ctx.doc._id, company: ctx.company._id, room: room._id, roomNumber: room.roomNumber, roomType: room.type, floor: room.floor,
        assignedTo: status === "clean" || !assignee ? undefined : assignee._id, assignedToName: status === "clean" || !assignee ? undefined : assignee.fullname,
        status, priority: departing || room.status === "cleaning" ? "high" : "normal",
        isOccupied: inHouse, checkoutToday: departing,
        estimatedTime: room.price > 9000 ? 45 : 30,
        ...(["needs-cleaning", "in-progress"].includes(status)
          ? { reason: room.status === "cleaning" ? "checkout" : "stay-over", dirtySince: minutesAgo(between(20, 90)) }
          : {}),
        ...(status === "inspected" && assignee ? { completedAt: minutesAgo(between(60, 300)), completedBy: assignee._id, completedByName: assignee.fullname } : {}),
        startedAt: status === "in-progress" ? minutesAgo(between(5, 25)) : undefined,
        lastCleaned: dayAt(-1, between(10, 15)),
        notes: room.status === "maintenance" ? "Blocked until maintenance signs off." : undefined,
      });
      tally("housekeepingTasks");
    }

    const maint = ctx.staff.maintenance[0] || ctx.staff.hoteladmin[0];
    const blocked = ctx.rooms.find((r) => r.status === "maintenance");
    const jobs = [
      { title: "Geyser not heating", category: "plumbing", scheduleType: "one-time", status: "in-progress", priority: "high", room: blocked, scheduledDate: dayAt(0, 10), startedAt: minutesAgo(90), estimatedCost: 4500 },
      { title: "Monthly generator service", category: "preventive", scheduleType: "monthly", status: "scheduled", priority: "normal", scheduledDate: dayAt(3, 9), recurring: true, recurrencePattern: { frequency: "monthly", interval: 1 }, estimatedCost: 6000 },
      { title: "Fire extinguisher inspection", category: "inspection", scheduleType: "quarterly", status: "scheduled", priority: "high", scheduledDate: dayAt(9, 11), estimatedCost: 2500 },
      { title: "Repaint corridor railings", category: "renovation", scheduleType: "one-time", status: "completed", priority: "low", scheduledDate: dayAt(-12, 9), completedAt: dayAt(-11, 16), actualCost: 8200, workPerformed: "Sanded and repainted 2nd floor railings." },
      { title: "AC filter cleaning", category: "hvac", scheduleType: "monthly", status: "overdue", priority: "normal", scheduledDate: dayAt(-3, 10), estimatedCost: 1500 },
    ];
    for (const j of jobs) {
      await MaintenanceSchedule.create({
        hotel: ctx.doc._id, company: ctx.company._id, room: j.room?._id, roomNumber: j.room?.roomNumber,
        title: j.title, category: j.category, scheduleType: j.scheduleType, scheduledDate: j.scheduledDate, scheduledTime: "10:00",
        duration: 90, recurring: Boolean(j.recurring), recurrencePattern: j.recurrencePattern,
        assignedTo: maint?._id, assignedToName: maint?.fullname, assignedDepartment: ctx.staff.maintenance.length ? "maintenance" : "engineering",
        status: j.status, priority: j.priority, startedAt: j.startedAt, completedAt: j.completedAt,
        completedBy: j.completedAt ? maint?._id : undefined, completedByName: j.completedAt ? maint?.fullname : undefined,
        estimatedCost: j.estimatedCost || 0, actualCost: j.actualCost || 0, workPerformed: j.workPerformed,
        createdBy: ctx.staff.hoteladmin[0]?._id, createdByName: ctx.staff.hoteladmin[0]?.fullname,
      });
      tally("maintenanceJobs");
    }

    const inHouse = list.filter((b) => b.status === "Checked-In");
    const requests = [
      ["Two extra towels and a bath mat, please.", "Amenities", "amenities", "medium", "open", "portal"],
      ["The bathroom tap is dripping.", "Maintenance", "maintenance", "urgent", "assigned", "room_qr"],
      ["Please clean the room after 2 pm.", "Other", "housekeeping", "low", "resolved", "room_qr"],
      ["Can you book a taxi to the airport for 6 am tomorrow?", "Other", "concierge", "medium", "open", "portal"],
    ];
    for (const [i, [description, category, kind, urgency, status, source]] of requests.entries()) {
      const stay = inHouse[i % Math.max(inHouse.length, 1)];
      if (!stay) break;
      // Repairs go to maintenance, cleaning and supplies to housekeeping.
      const team = kind === "maintenance" ? ctx.staff.maintenance : ctx.staff.housekeeping;
      const assignee = status !== "open" ? (team[0] || ctx.staff.receptionist[0]) : null;
      const reqDoc = await GuestRequest.create({
        hotel: ctx.doc._id, company: ctx.company._id, booking: stay.booking._id, room: stay.room._id, roomNumber: stay.room.roomNumber,
        guest: stay.profile._id, guestName: stay.guest.fullname,
        guestInfo: { userId: stay.guest.user?._id, email: stay.guest.email, phone: stay.guest.phone },
        description, category, kind, urgency, status, source, verifiedStay: true,
        assignedTo: assignee?._id, assignedToName: assignee?.fullname,
        timeRemainingMinutes: status === "open" ? 25 : undefined,
        resolvedAt: status === "resolved" ? minutesAgo(30) : undefined,
        resolvedBy: status === "resolved" ? assignee?._id : undefined, resolvedByName: status === "resolved" ? assignee?.fullname : undefined,
      });
      await backdate(GuestRequest, reqDoc._id, { createdAt: minutesAgo(between(10, 240)) });
      tally("guestRequests");
    }

    await StockItem.insertMany(D.STOCK.map(([name, category, quantity, unit, lowStockLevel, criticalLevel, unitCost, supplier]) => ({
      hotel: ctx.doc._id, company: ctx.company._id, name, category,
      // Smaller hotels keep less stock.
      quantity: Math.round(quantity * (ctx.rooms.length >= 8 ? 1 : 0.5) * 10) / 10,
      unit, lowStockLevel, criticalLevel, unitCost, supplier,
    })));
    tally("stockItems", D.STOCK.length);

    const desk = ctx.staff.receptionist;
    if (desk.length) {
      const checkouts = list.filter((b) => b.status === "Checked-Out" && b.outDay === 0).length;
      await ShiftHandover.create({
        hotel: ctx.doc._id, company: ctx.company._id, shiftId: `SH-${ctx.def.slug.toUpperCase()}-${crypto.randomBytes(3).toString("hex")}`,
        closedBy: desk[0]._id, closedByName: desk[0].fullname, shiftStart: dayAt(-1, 22), shiftEnd: dayAt(0, 6), shiftType: "night",
        stats: { checkInsProcessed: 1, checkOutsProcessed: checkouts, paymentsCollected: 4200, paymentTransactions: 2, guestRequestsHandled: 2, housekeepingCompleted: 0 },
        notes: "Quiet night. Room heater in one room reported noisy — maintenance informed. Airport taxi booked for a 6 am departure.",
        pendingTasks: [], unresolvedIncidents: [],
        cashDrawer: { openingBalance: 15000, closingBalance: 19200, cashReceived: 4200, cashPaidOut: 0, variance: 0 },
        status: "closed",
      });
      tally("shiftHandovers");
    }

    const actor = desk[0] || ctx.staff.hoteladmin[0];
    const logs = [
      ["booking", "check-in", `Checked in <strong>${inHouse[0]?.guest.fullname || "a guest"}</strong> to room ${inHouse[0]?.room.roomNumber || ""}`, "LogIn", "#10b981"],
      ["payment", "payment-received", "Khalti payment received for an upcoming booking", "CreditCard", "#6366f1"],
      ["housekeeping", "task-completed", "Room cleaning completed and inspected", "Sparkles", "#f59e0b"],
      ["request", "request-created", "New guest request: extra towels", "Bell", "#0ea5e9"],
    ];
    for (const [i, [entityType, action, description, icon, color]] of logs.entries()) {
      const log = await ActivityLog.create({ hotel: ctx.doc._id, company: ctx.company._id, entityType, action, description, icon, color, actor: actor?._id, actorName: actor?.fullname });
      await backdate(ActivityLog, log._id, { createdAt: minutesAgo(20 + i * 35) });
      tally("activityLogs");
    }

    // Staff notifications and a short team chat
    const notifyTargets = [...ctx.staff.receptionist, ...ctx.staff.hoteladmin];
    for (const u of notifyTargets) {
      await Notification.create({ user: u._id, type: "guest_request", title: "New guest request", message: "Extra towels requested — room " + (inHouse[0]?.room.roomNumber || ""), priority: "medium" });
      await Notification.create({ user: u._id, type: "payment_received", title: "Payment received", message: "A booking was paid through Khalti.", priority: "low", isRead: true, readAt: minutesAgo(60) });
      tally("notifications", 2);
    }
    for (const w of ctx.staff.waiter) {
      await Notification.create({ user: w._id, type: "waiter_call", title: "Table 1 needs assistance", message: "A guest at table 1 asked for more water.", priority: "high" });
      tally("notifications");
    }
    if (desk[0] && ctx.staff.chief[0]) {
      const msgs = [
        [desk[0], ctx.staff.chief[0], "Room " + (inHouse[0]?.room.roomNumber || "") + " guest is vegetarian, please note for room service."],
        [ctx.staff.chief[0], desk[0], "Noted, thanks!"],
      ];
      for (const [i, [from, to, content]] of msgs.entries()) {
        const m = await Message.create({ hotel: ctx.doc._id, sender: from._id, recipient: to._id, channel: "direct", content, isRead: i === 0 });
        await backdate(Message, m._id, { createdAt: minutesAgo(80 - i * 5) });
        tally("messages");
      }
    }
  }

  // ── Reviews (with moderation states) and hotel ratings ──
  let textIdx = 0;
  let flaggedDone = false;
  for (const [key, list] of Object.entries(bookingsByHotel)) {
    const ctx = hotels[key];
    // Only guests with a StayHaven account can review, and not all of them do.
    const past = list.filter((b) => b.status === "Checked-Out" && b.guest.user);
    for (const [i, stay] of past.entries()) {
      if (!chance(0.5)) continue;
      const [rating, title, comment] = !flaggedDone && key === "phewa" && i > 2 ? (flaggedDone = true, D.FLAGGED_REVIEW) : D.REVIEW_TEXTS[textIdx++ % D.REVIEW_TEXTS.length];
      const isFlagged = comment === D.FLAGGED_REVIEW[2];
      const moderationStatus = isFlagged ? "flagged" : chance(0.15) ? "pending" : "approved";
      const review = await Review.create({
        hotel: ctx.doc._id, booking: stay.booking._id, guest: stay.guest.user._id,
        rating, title, comment,
        categories: { cleanliness: Math.max(1, Math.min(5, rating + between(-1, 0))), staff: rating, facilities: Math.max(1, rating - between(0, 1)), location: between(4, 5), valueForMoney: Math.max(1, rating - between(0, 1)) },
        moderationStatus,
        autoFlagReasons: isFlagged ? ["Contains profanity or inappropriate language", "Excessive use of capital letters (spam pattern)", "Contains a link (spam pattern)"] : [],
        isVerifiedGuest: true,
        moderatedBy: moderationStatus === "approved" ? superadmin._id : undefined,
        moderatedAt: moderationStatus === "approved" ? dayAt(stay.outDay + 2) : undefined,
        hotelReply: moderationStatus === "approved" && chance(0.4)
          ? { text: `Thank you, ${stay.guest.fullname.split(" ")[0]}! We are glad you enjoyed your stay and hope to welcome you back.`, repliedAt: dayAt(stay.outDay + 3), isPublic: true }
          : undefined,
      });
      await backdate(Review, review._id, { createdAt: dayAt(stay.outDay + 1, 18) });
      tally(`reviews:${moderationStatus}`);
    }
    await recomputeHotelRating(ctx.doc._id);
  }
  // Feature the three best approved reviews as homepage testimonials.
  const best = await Review.find({ moderationStatus: "approved", rating: 5 }).sort({ createdAt: -1 }).limit(3);
  for (const [i, r] of best.entries()) await Review.updateOne({ _id: r._id }, { $set: { isFeatured: true, featuredOrder: i } });

  // ── Finance: payouts and refunds from the real bookings ──
  for (const [key, list] of Object.entries(bookingsByHotel)) {
    const ctx = hotels[key];
    for (const [offset, status] of [[-60, "completed"], [-30, "completed"], [0, "pending"]]) {
      const from = dayAt(offset - 30, 0);
      const to = dayAt(offset, 0);
      const inPeriod = list.filter((b) => b.paidPaisa > 0 && b.status !== "Cancelled" && b.booking.checkOut >= from && b.booking.checkOut < to);
      const gross = inPeriod.reduce((s, b) => s + rupees(b.paidPaisa), 0);
      if (!gross) continue;
      const commission = Math.round(gross * 0.10);
      await Payout.create({
        hotel: ctx.doc._id, period: { from, to }, totalBookings: inPeriod.length,
        grossRevenue: Math.round(gross), platformCommission: commission, taxes: 0, netPayout: Math.round(gross - commission),
        currency: "NPR", status, paymentMethod: "bank_transfer",
        transactionRef: status === "completed" ? ref("PO") : undefined,
        processedAt: status === "completed" ? dayAt(offset + 3) : undefined,
        scheduledFor: status === "pending" ? dayAt(5) : undefined,
        createdBy: superadmin._id,
      });
      tally("payouts");
    }
    // OTA bookings are refunded by the OTA; only direct bookings get a refund record here.
    for (const b of list.filter((x) => x.status === "Cancelled" && x.paidPaisa > 0 && x.guest.user)) {
      const processed = b.booking.paymentStatus === "refunded";
      await Refund.create({
        booking: b.booking._id, hotel: ctx.doc._id, guest: b.guest.user._id, amount: rupees(b.paidPaisa), currency: "NPR",
        reason: "guest_request", reasonDetail: b.booking.cancellationReason,
        status: processed ? "processed" : "requested", requestedAt: b.booking.cancelledAt,
        processedAt: processed ? new Date(b.booking.cancelledAt.getTime() + 2 * DAY) : undefined,
        processedBy: processed ? superadmin._id : undefined,
      });
      tally("refunds");
    }
  }

  // ── Website content ──
  for (const [i, b] of D.HERO_BANNERS.entries()) {
    await HeroBanner.create({ ...b, placement: "home", displayOrder: i, status: "published", publishedAt: dayAt(-30), isActive: true, createdBy: superadmin._id });
  }
  for (const b of D.PAGE_BANNERS) {
    await HeroBanner.create({ ...b, displayOrder: 0, status: "published", publishedAt: dayAt(-30), isActive: true, createdBy: superadmin._id });
  }
  const approvedHotels = Object.values(hotels).filter((x) => x.def.status === "approved");
  for (const [i, [name, province, type, description, images, bestTime, weather, activities, isPopular]] of D.DESTINATIONS.entries()) {
    await Destination.create({
      name, province, type, description, images, bestTime, weather, activities, isPopular,
      displayOrder: i, status: "published", isActive: true,
    });
  }
  for (const [i, o] of D.OFFERS.entries()) {
    const { days, ...rest } = o;
    await Offer.create({ ...rest, validFrom: dayAt(-5), validUntil: dayAt(days), displayOrder: i, status: "published", isActive: true });
  }
  for (const [i, m] of D.MEMBERSHIPS.entries()) {
    await Membership.create({ ...m, displayOrder: i, status: "published", isActive: true });
  }
  // Figures (hotels, guests, rating) are computed live by GET /content/stats.
  await AboutContent.create({ ...D.ABOUT, status: "published", isActive: true });
  await FooterContent.create({ ...D.FOOTER, copyrightText: `© ${new Date().getFullYear()} StayHaven`, newsletterEnabled: true, status: "published", isActive: true });
  // No trust badges: the home page then shows the live figures instead.
  await SiteSettings.create({ trustBadges: [], secureBooking: true, status: "published", publishedAt: dayAt(-30), isActive: true });
  for (const [i, email] of D.NEWSLETTER_EMAILS.entries()) {
    const unsubscribed = i % 6 === 5;
    await NewsletterSubscriber.create({
      email, source: i % 3 === 0 ? "home" : "footer", subscribedAt: dayAt(-60 + i * 4),
      status: unsubscribed ? "unsubscribed" : "subscribed", unsubscribedAt: unsubscribed ? dayAt(-3) : undefined,
    });
  }
  tally("newsletter", D.NEWSLETTER_EMAILS.length);
  for (const [i, x] of approvedHotels.filter((h) => h.def.featured).entries()) {
    await FeaturedHotel.create({ hotelId: x.doc._id, displayOrder: i, status: "published", isActive: true, badge: i === 0 ? "Guest favourite" : undefined });
  }
  for (const [fullName, phoneNo, email, address, feedback, status] of D.FEEDBACK) {
    await Feedback.create({ fullName, phoneNo, email, address, feedback, status });
  }
  tally("cms:destinations", D.DESTINATIONS.length);

  // FAQ, Privacy Policy and Terms: the starter text, published as version 1.
  for (const [kind, t] of Object.entries(LEGAL_TEMPLATES)) {
    const content = { title: t.title, intro: t.intro, sections: t.sections.map((s) => ({ ...s })) };
    const published = { ...content, version: 1, publishedAt: dayAt(-30), publishedBy: superadmin._id, changeNote: "" };
    await LegalDocument.create({ kind, draft: content, draftUpdatedAt: dayAt(-30), draftUpdatedBy: superadmin._id, published });
    await LegalDocumentVersion.create({ kind, ...published });
  }
  const faqOrder = {};
  for (const q of FAQ_STARTER) {
    faqOrder[q.category] = (faqOrder[q.category] ?? -1) + 1;
    await FaqItem.create({ ...q, status: "published", displayOrder: faqOrder[q.category], updatedBy: superadmin._id });
  }
  tally("cms:faq", FAQ_STARTER.length);

  // Superadmin notifications: a hotel waiting for approval.
  const pendingHotel = Object.values(hotels).find((x) => x.def.status === "pending");
  if (pendingHotel) {
    await Notification.create({ user: superadmin._id, type: "system", title: "Hotel awaiting approval", message: `${pendingHotel.doc.name} (${pendingHotel.def.city}) submitted its listing for review.`, priority: "high", actionUrl: "/hotelmanagement" });
  }

  return { dbName };
};

const ROLE_LABEL = { hoteladmin: "Hotel admin", manager: "Manager", receptionist: "Reception", waiter: "Waiter", chief: "Kitchen", housekeeping: "Housekeeping", maintenance: "Maintenance" };
const ROLE_HOME = {
  hoteladmin: "/hoteladmin-dashboard", manager: "/hoteladmin-dashboard", receptionist: "/reception-dashboard",
  waiter: "/waiter-dashboard", chief: "/kitchen-dashboard", housekeeping: "/housekeeping-dashboard", maintenance: "/maintenance-dashboard",
};
function D_ROOM_IMAGES(set) {
  const P = D.SITE_PHOTOS;
  const ROOM_IMAGES = {
    standard: [P.bedroom],
    deluxe: [P.bedroom, P.poolSunset],
    suite: [P.bedroom, P.lobby, P.rooftopBar],
    cottage: [P.lakeVilla, P.bedroom],
    budget: [P.bedroom],
  };
  return ROOM_IMAGES[set] || ROOM_IMAGES.standard;
}

const started = Date.now();
run()
  .then(({ dbName }) => {
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`\n✅ Seeded "${dbName}" in ${seconds}s\n`);
    const width = Math.max(...Object.keys(counts).map((k) => k.length));
    if (!quiet) for (const [k, v] of Object.entries(counts).sort()) console.log(`   ${k.padEnd(width)}  ${v}`);
    console.log(`\n🔑 Demo sign-ins (password for all: ${D.DEMO_PASSWORD} unless noted)\n`);
    for (const [who, email, pw, where] of credentials) {
      console.log(`   ${who}\n      ${email}${pw !== D.DEMO_PASSWORD ? `  ${pw}` : ""}   →  ${where}`);
    }
    console.log("");
  })
  .catch((error) => {
    console.error("\n❌ Seed failed:", error?.stack || error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
