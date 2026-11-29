import mongoose from "mongoose";
import { describeRule, ruleForBooking } from "../utils/cancellationPolicy.js";
import { sendStayBill, recordDeskPayment } from "../services/stayBill.js";
import { notifyGuestBooking } from "../services/bookingAlerts.js";
import { ensureBookingGuest, refreshGuestTotals, syncHotelGuests, fillGuestPhotos } from "../services/guestRecords.js";
import { assertCheckoutAllowed, stayBalance, BALANCE_OVERRIDE_ROLES } from "../services/stayCheckout.js";
import { effectiveRole } from "../utils/roles.js";
import { Booking } from "../models/booking.schema.js";
import { Room } from "../models/room.schema.js";
import { Guest } from "../models/guest.schema.js";
import { Invoice } from "../models/invoice.schema.js";
import { HousekeepingTask } from "../models/housekeepingTask.schema.js";
import { GuestRequest } from "../models/guestRequest.schema.js";
import { ActivityLog } from "../models/activityLog.schema.js";
import { User } from "../models/user.schema.js";
import { Order } from "../models/order.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { OperationQueue } from "../models/operationQueue.schema.js";
import { ShiftHandover } from "../models/shiftHandover.schema.js";
import { emitToHotel, emitToUser, isStaffOnline } from "../config/socket.js";
import { MaintenanceSchedule } from "../models/maintenanceSchedule.schema.js";
import { notifyRequestDevice } from "./roomRequestController.js";
import { createNotificationInternal } from "./notificationController.js";
import { syncRoomCards, syncRoomCardsSoon, boardCards } from "../services/housekeepingBoard.js";
import { sendEmail } from "../config/nodemailer.js";
import { paginateQuery, parsePaginationParams, MAX_PAGE_SIZE } from "../utils/pagination.js";
import {
  getReceptionScope, scopeFilter, inScope, searchRegex, escapeHtml, clampInt,
  dayRange, monthStart, localWeekday,
} from "./receptionScope.js";

// Helper: the caller's property scope (see receptionScope.js). `hotel` is the
// single active hotel when one is selected, otherwise null; `filter` always
// restricts queries to the hotels this user may see.
const getCtx = (req) => {
  const scope = getReceptionScope(req);
  return {
    hotel: scope.hotel,
    company: scope.company,
    filter: scopeFilter(req),
    timezone: scope.timezone,
    userId: scope.userId,
    userName: scope.userName,
  };
};

// Helper: start/end of today in the hotel's timezone
const todayRange = (req) => dayRange(getReceptionScope(req).timezone);

const notFound = (res, what = "Resource") => res.status(404).json({ success: false, message: `${what} not found` });
const isId = (id) => mongoose.isValidObjectId(id);

// Find a document by id only when it belongs to one of the caller's hotels.
const findScoped = (Model, req, id) => (isId(id) ? Model.findOne({ _id: id, ...scopeFilter(req) }) : Promise.resolve(null));

const ROOM_STATUSES = ["available", "occupied", "maintenance", "cleaning", "reserved"];
const HOUSEKEEPING_STATUSES = ["needs-cleaning", "in-progress", "clean", "inspected", "maintenance"];
const HOUSEKEEPING_PRIORITIES = ["normal", "medium", "high"];
const CHECKIN_FROM = ["Confirmed", "Pending"];

// Helper: log activity
const logActivity = async (data) => {
  try {
    const log = await ActivityLog.create(data);
    if (data.hotel) {
      emitToHotel(data.hotel.toString(), "activity-log", log);
    }
    return log;
  } catch {
    /* silently ignore activity log failures */
  }
};

const GUEST_COMMUNICATION_TEMPLATES = {
  checkin_welcome: {
    key: "checkin_welcome",
    label: "Check-in Welcome",
    subject: "Welcome to {{hotelName}}, {{guestName}}!",
    body: `Hi {{guestName}},\n\nWelcome to {{hotelName}}! Your check-in is confirmed.\n\nBooking: {{bookingId}}\nRoom: {{roomNumber}} ({{roomType}})\nCheck-in: {{checkInDate}}\nCheck-out: {{checkOutDate}}\n\nIf you need anything, reply to this email or contact front desk.\n\nWarm regards,\n{{hotelName}} Front Desk`,
  },
  checkout_thankyou: {
    key: "checkout_thankyou",
    label: "Check-out Thank You",
    subject: "Thank you for staying with us, {{guestName}}",
    body: `Hi {{guestName}},\n\nThank you for choosing {{hotelName}}. We hope you had a comfortable stay.\n\nBooking: {{bookingId}}\nRoom: {{roomNumber}}\nStay: {{checkInDate}} to {{checkOutDate}}\n\nWe would love to welcome you again soon.\n\nBest regards,\n{{hotelName}} Team`,
  },
  payment_reminder: {
    key: "payment_reminder",
    label: "Pending Payment Reminder",
    subject: "Payment reminder for booking {{bookingId}}",
    body: `Hi {{guestName}},\n\nThis is a gentle reminder for pending payment on your booking.\n\nBooking: {{bookingId}}\nRoom: {{roomNumber}}\nTotal Amount: Rs. {{totalAmount}}\nStatus: {{paymentStatus}}\n\nPlease contact front desk for assistance.\n\nThank you,\n{{hotelName}} Billing Desk`,
  },
};

const renderTemplate = (text, variables) => {
  return String(text).replace(/{{\s*([\w]+)\s*}}/g, (_, token) => {
    const val = variables[token];
    return val === undefined || val === null ? "" : String(val);
  });
};

/* ═══════════════════════════════════════
   DASHBOARD
   ═══════════════════════════════════════ */

export const getDashboardSummary = async (req, res) => {
  try {
    // scopeFilter() already holds ObjectIds, so it works inside $match.
    const { filter, timezone } = getCtx(req);
    const { start, end } = todayRange(req);
    const { start: yesterday, end: yesterdayEnd } = dayRange(timezone, -1);

    // ── 1. Single Booking aggregation with $facet (replaces 13 individual queries) ──
    const [bookingStats] = await Booking.aggregate([
      { $match: filter },
      {
        $facet: {
          todayCheckIns: [
            { $match: { status: "Checked-In", updatedAt: { $gte: start, $lte: end } } },
            { $count: "n" },
          ],
          todayCheckOuts: [
            { $match: { status: "Checked-Out", updatedAt: { $gte: start, $lte: end } } },
            { $count: "n" },
          ],
          pendingPayments: [
            // An unpaid online checkout that ran out of time is not money owed.
            { $match: { paymentStatus: { $in: ["unpaid", "partial"] }, status: { $nin: ["Cancelled", "No-Show"] }, $nor: [{ status: "Pending", paymentHoldExpiresAt: { $lte: new Date() } }] } },
            { $count: "n" },
          ],
          yesterdayCheckIns: [
            { $match: { status: "Checked-In", updatedAt: { $gte: yesterday, $lte: yesterdayEnd } } },
            { $count: "n" },
          ],
          yesterdayCheckOuts: [
            { $match: { status: "Checked-Out", updatedAt: { $gte: yesterday, $lte: yesterdayEnd } } },
            { $count: "n" },
          ],
          totalArrivals: [
            { $match: { checkIn: { $gte: start, $lte: end }, status: "Confirmed" } },
            { $count: "n" },
          ],
          totalDepartures: [
            { $match: { checkOut: { $gte: start, $lte: end }, status: "Checked-In" } },
            { $count: "n" },
          ],
        },
      },
    ]);

    // ── 2. Single Room aggregation (replaces 3 countDocuments calls) ──
    const roomAgg = await Room.aggregate([
      { $match: filter },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]);
    const roomMap = {};
    let totalRooms = 0;
    roomAgg.forEach((r) => { roomMap[r._id] = r.count; totalRooms += r.count; });
    const occupiedRooms = roomMap["occupied"] || 0;
    const availableRooms = roomMap["available"] || 0;

    // ── 3. Sparkline: batched 7-day aggregation using $facet (replaces 28 queries) ──
    const sparkDayBounds = [];
    for (let i = 6; i >= 0; i--) {
      const { start: dayStart, end: dayEnd } = dayRange(timezone, -i);
      sparkDayBounds.push({ dayStart, dayEnd });
    }

    // Build $facet stages dynamically for each day
    const sparkFacet = {};
    sparkDayBounds.forEach((d, idx) => {
      sparkFacet[`ci_${idx}`] = [
        { $match: { status: "Checked-In", updatedAt: { $gte: d.dayStart, $lte: d.dayEnd } } },
        { $count: "n" },
      ];
      sparkFacet[`co_${idx}`] = [
        { $match: { status: "Checked-Out", updatedAt: { $gte: d.dayStart, $lte: d.dayEnd } } },
        { $count: "n" },
      ];
      sparkFacet[`occ_${idx}`] = [
        { $match: { checkIn: { $lte: d.dayEnd }, checkOut: { $gte: d.dayStart }, status: { $in: ["Confirmed", "Checked-In"] } } },
        { $count: "n" },
      ];
    });

    const [sparkResult] = await Booking.aggregate([
      { $match: filter },
      { $facet: sparkFacet },
    ]);

    // Revenue = money the hotel actually received that day: every payment
    // (room bills, food, deposits, any method) minus refunds, from the payments
    // ledger. Room prices of bookings touched that day were counted before,
    // which left out food and taxes and counted a booking again whenever it
    // was edited.
    const moneyIn = (from, to) => ({
      createdAt: { $gte: from, $lte: to },
      $or: [
        { type: "capture", status: { $in: ["captured", "settled"] } },
        { type: "refund", status: "refunded" },
      ],
    });
    const revenueFacet = { today: [], yesterday: [], allTime: [] };
    const sumNet = [{ $group: { _id: null, total: { $sum: { $cond: [{ $eq: ["$type", "refund"] }, { $multiply: ["$amount", -1] }, "$amount"] } } } }];
    revenueFacet.today = [{ $match: moneyIn(start, end) }, ...sumNet];
    revenueFacet.yesterday = [{ $match: moneyIn(yesterday, yesterdayEnd) }, ...sumNet];
    // Everything the hotel has ever received, net of refunds.
    revenueFacet.allTime = [{ $match: { $or: moneyIn(start, end).$or } }, ...sumNet];
    sparkDayBounds.forEach((d, idx) => { revenueFacet[`d_${idx}`] = [{ $match: moneyIn(d.dayStart, d.dayEnd) }, ...sumNet]; });
    const [revenueResult] = await PaymentTransaction.aggregate([
      { $match: filter },
      { $facet: revenueFacet },
    ]);
    const moneyFor = (key) => Math.round((revenueResult?.[key]?.[0]?.total || 0) * 100) / 100;

    const sparklineData = { checkIns: [], checkOuts: [], occupancy: [], revenue: [] };
    sparkDayBounds.forEach((_, idx) => {
      sparklineData.checkIns.push(sparkResult[`ci_${idx}`]?.[0]?.n || 0);
      sparklineData.checkOuts.push(sparkResult[`co_${idx}`]?.[0]?.n || 0);
      sparklineData.revenue.push(moneyFor(`d_${idx}`));
      const occ = sparkResult[`occ_${idx}`]?.[0]?.n || 0;
      sparklineData.occupancy.push(totalRooms > 0 ? Math.round((occ / totalRooms) * 100) : 0);
    });

    // ── Extract facet results ──
    const f = (arr) => arr?.[0]?.n || 0;
    const todayCheckIns = f(bookingStats.todayCheckIns);
    const todayCheckOuts = f(bookingStats.todayCheckOuts);
    const pendingPayments = f(bookingStats.pendingPayments);
    const yesterdayCheckIns_ = f(bookingStats.yesterdayCheckIns);
    const yesterdayCheckOuts_ = f(bookingStats.yesterdayCheckOuts);
    const totalArrivals = f(bookingStats.totalArrivals);
    const totalDepartures = f(bookingStats.totalDepartures);
    const revenue = moneyFor("today");
    const yRevenue = moneyFor("yesterday");
    const occupancy = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;
    // Trend compares booking-based occupancy for today vs yesterday (same measure on both sides).
    const occToday = sparklineData.occupancy[6] || 0;
    const yOccupancy = sparklineData.occupancy[5] || 0;

    const calcDelta = (today, yesterday) => {
      if (yesterday === 0) return today > 0 ? "+100%" : "0%";
      const diff = ((today - yesterday) / yesterday * 100).toFixed(0);
      return diff >= 0 ? `+${diff}%` : `${diff}%`;
    };

    // Exact: whole rupees without decimals, otherwise two (Rs 1,469 / Rs 1,751.50).
    const formatRevenue = (v) => {
      const n = Math.round((Number(v) || 0) * 100) / 100;
      return `Rs ${n.toLocaleString("en-IN", Number.isInteger(n) ? undefined : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    res.json({
      success: true,
      data: {
        checkIns: { value: todayCheckIns, total: todayCheckIns + totalArrivals, trend: calcDelta(todayCheckIns, yesterdayCheckIns_), up: todayCheckIns >= yesterdayCheckIns_, sparkline: sparklineData.checkIns },
        checkOuts: { value: todayCheckOuts, total: todayCheckOuts + totalDepartures, trend: calcDelta(todayCheckOuts, yesterdayCheckOuts_), up: todayCheckOuts >= yesterdayCheckOuts_, sparkline: sparklineData.checkOuts },
        occupancy: { value: occupancy, trend: calcDelta(occToday, yOccupancy), up: occToday >= yOccupancy, sparkline: sparklineData.occupancy },
        revenue: { value: formatRevenue(revenue), amount: revenue, trend: calcDelta(revenue, yRevenue), up: revenue >= yRevenue, sparkline: sparklineData.revenue },
        // All money ever received (the card's headline); today's amount is its trend line.
        totalRevenue: { value: formatRevenue(moneyFor("allTime")), amount: moneyFor("allTime"), today: revenue, sparkline: sparklineData.revenue },
        // No day-over-day history is tracked for these two, so no trend is reported.
        pendingPayments: { value: pendingPayments, trend: null, up: false },
        availableRooms: { value: availableRooms, trend: null, up: false },
        totalRooms,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getLiveRoomStatus = async (req, res) => {
  try {
    const { filter } = getCtx(req);

    const [statusCounts, totalRooms] = await Promise.all([
      Room.aggregate([
        { $match: filter },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Room.countDocuments(filter),
    ]);

    const statusMap = {};
    statusCounts.forEach((s) => {
      statusMap[s._id] = s.count;
    });

    res.json({
      success: true,
      data: {
        available: statusMap.available || 0,
        occupied: statusMap.occupied || 0,
        cleaning: statusMap.cleaning || 0,
        maintenance: statusMap.maintenance || 0,
        reserved: statusMap.reserved || 0,
        total: totalRooms,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getWeeklyOccupancy = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const totalRooms = await Room.countDocuments(filter) || 1;

    const days = [];
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const fullNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

    for (let i = 6; i >= 0; i--) {
      const { start: d, end: dEnd } = dayRange(timezone, -i);
      const weekday = localWeekday(d, timezone);

      const occupied = await Booking.countDocuments({
        ...filter,
        checkIn: { $lte: dEnd },
        checkOut: { $gte: d },
        status: { $in: ["Confirmed", "Checked-In"] },
      });

      days.push({
        day: dayNames[weekday],
        name: fullNames[weekday],
        value: Math.round((occupied / totalRooms) * 100),
      });
    }

    const avg = Math.round(days.reduce((a, d) => a + d.value, 0) / days.length);
    res.json({ success: true, data: { days, avg } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Money actually collected in [from, to], from the payment ledger: payments
// received minus refunds paid out. Room money is anything tied to a booking or
// invoice; food and drink is anything tied to an order or restaurant tab.
const collectedRevenue = async (hotelFilter, from, to) => {
  const rows = await PaymentTransaction.aggregate([
    {
      $match: {
        ...hotelFilter,
        createdAt: { $gte: from, $lte: to },
        $or: [
          { type: "capture", status: { $in: ["captured", "settled"] } },
          { type: "refund", status: "refunded" },
        ],
      },
    },
    {
      $group: {
        _id: {
          kind: {
            $cond: [
              { $or: [{ $gt: ["$order", null] }, { $gt: ["$diningSession", null] }] },
              "food",
              { $cond: [{ $or: [{ $gt: ["$booking", null] }, { $gt: ["$invoice", null] }] }, "rooms", "other"] },
            ],
          },
          type: "$type",
        },
        total: { $sum: "$amount" },
      },
    },
  ]);
  const out = { rooms: 0, food: 0, other: 0 };
  for (const r of rows) out[r._id.kind] += r._id.type === "refund" ? -r.total : r.total;
  const round = (n) => Math.round(n * 100) / 100;
  out.rooms = round(out.rooms); out.food = round(out.food); out.other = round(out.other);
  return { ...out, total: round(out.rooms + out.food + out.other) };
};

// GET /reception/revenue-split — money collected this month (hotel time),
// split into rooms, food & drink and other.
export const getRevenueSplit = async (req, res) => {
  try {
    const { timezone } = getCtx(req);
    const from = monthStart(timezone);
    const to = new Date();
    const c = await collectedRevenue(scopeFilter(req), from, to);
    res.json({
      success: true,
      data: {
        rooms: c.rooms,
        food: c.food,
        // Kept as "services" for older screens; it's money not tied to a room or order.
        services: c.other,
        total: c.total,
        period: { from, to, label: "This month" },
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// The time to show for an arrival or departure. Online bookings store a date
// only (midnight UTC, which read as 05:45 in Nepal), so those show the hotel's
// own check-in / check-out time; a walk-in's real time is shown as it is.
const hotelTimes = async (hotelIds) => {
  const ids = [...new Set(hotelIds.map(String))];
  const hotels = await Hotel.find({ _id: { $in: ids } }).select("policies.checkIn policies.checkOut").lean();
  return new Map(hotels.map((h) => [String(h._id), h.policies || {}]));
};
const stayTime = (date, timezone, policyTime, fallback) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return policyTime || fallback;
  const dateOnly = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
  if (dateOnly) return policyTime || fallback;
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: timezone });
};

export const getTodayArrivals = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const { start, end } = todayRange(req);
    // Guest photos come from their accounts; copy any new ones first.
    await fillGuestPhotos({ ...(filter.hotel ? { hotel: filter.hotel } : {}), ...(filter.company ? { company: filter.company } : {}) }).catch(() => {});

    // Only real stays: not cancelled ones, and not unpaid online checkouts that
    // are still waiting for (or never got) their Khalti / eSewa / bank payment.
    const arrivals = await Booking.find({
      ...filter,
      checkIn: { $gte: start, $lte: end },
      status: { $in: ["Confirmed", "Checked-In", "Checked-Out"] },
    })
      .populate("room", "roomNumber roomName type price floor")
      .populate("guest", "fullName email phone guestId avatarUrl membershipTier vipStatus")
      .sort({ checkIn: 1 })
      .lean();

    const policies = await hotelTimes(arrivals.map((b) => b.hotel));
    const formatted = arrivals.map((b) => ({
      _id: b._id,
      bookingId: b.bookingId || b.confirmationCode || b._id.toString().slice(-8),
      guest: {
        name: b.guest?.fullName || b.guestInfo?.name || "Unknown",
        email: b.guest?.email || b.guestInfo?.email || "",
        phone: b.guest?.phone || b.guestInfo?.phone || "",
        initials: (b.guest?.fullName || b.guestInfo?.name || "U").split(" ").map((n) => n[0]).join(""),
        vip: b.isVip || b.guest?.vipStatus || false,
        avatarUrl: b.guest?.avatarUrl,
      },
      room: {
        type: b.room?.type || b.room?.roomName || "",
        number: b.room?.roomNumber || "",
      },
      expectedTime: b.expectedArrivalTime || stayTime(b.checkIn, timezone, policies.get(String(b.hotel))?.checkIn, "2:00 PM"),
      nights: b.durationNights || Math.ceil((b.checkOut - b.checkIn) / (1000 * 60 * 60 * 24)),
      // Checked out the same day: already handled, like a checked-in arrival.
      status: b.status === "Confirmed" ? "expected" : "checked-in",
      source: b.bookingSource || "web",
      paymentStatus: b.paymentStatus,
      specialRequests: b.earlyCheckinRequested ? "Early check-in requested" : b.specialRequests || null,
    }));

    const stats = {
      total: formatted.length,
      expected: formatted.filter((a) => a.status === "expected").length,
      arrived: formatted.filter((a) => a.status === "arrived").length,
      checkedIn: formatted.filter((a) => a.status === "checked-in").length,
    };

    res.json({ success: true, data: formatted, stats });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getTodayDepartures = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const { start, end } = todayRange(req);
    // Guest photos come from their accounts; copy any new ones first.
    await fillGuestPhotos({ ...(filter.hotel ? { hotel: filter.hotel } : {}), ...(filter.company ? { company: filter.company } : {}) }).catch(() => {});

    const departures = await Booking.find({
      ...filter,
      checkOut: { $gte: start, $lte: end },
      status: { $in: ["Checked-In", "Checked-Out"] },
    })
      .populate("room", "roomNumber roomName type price floor")
      .populate("guest", "fullName email phone guestId avatarUrl membershipTier vipStatus")
      .sort({ checkOut: 1 })
      .lean();

    // Same balance the check-out uses: room bill plus unpaid room service.
    const balances = await Promise.all(departures.map((b) => (
      b.status === "Checked-In" ? stayBalance(b) : Promise.resolve({ room: 0, roomService: 0, total: 0, kitchenOrders: 0 })
    )));

    const policies = await hotelTimes(departures.map((b) => b.hotel));
    const formatted = departures.map((b, i) => ({
      _id: b._id,
      bookingId: b.bookingId || b.confirmationCode || b._id.toString().slice(-8),
      guest: {
        name: b.guest?.fullName || b.guestInfo?.name || "Unknown",
        email: b.guest?.email || b.guestInfo?.email || "",
        phone: b.guest?.phone || b.guestInfo?.phone || "",
        initials: (b.guest?.fullName || b.guestInfo?.name || "U").split(" ").map((n) => n[0]).join(""),
        vip: b.isVip || b.guest?.vipStatus || false,
        avatarUrl: b.guest?.avatarUrl,
      },
      room: {
        type: b.room?.type || b.room?.roomName || "",
        number: b.room?.roomNumber || "",
      },
      checkOutTime: stayTime(b.checkOut, timezone, policies.get(String(b.hotel))?.checkOut, "12:00 PM"),
      stayDuration: b.durationNights || Math.ceil((b.checkOut - b.checkIn) / (1000 * 60 * 60 * 24)),
      status: b.status === "Checked-Out" ? "checked-out" : "in-room",
      balance: balances[i].total,
      balanceRoom: balances[i].room,
      balanceRoomService: balances[i].roomService,
      kitchenOrders: balances[i].kitchenOrders,
      source: b.bookingSource || "web",
      paymentStatus: b.paymentStatus,
    }));

    const stats = {
      total: formatted.length,
      inRoom: formatted.filter((d) => d.status === "in-room").length,
      checkingOut: 0,
      checkedOut: formatted.filter((d) => d.status === "checked-out").length,
    };

    res.json({ success: true, data: formatted, stats });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   CHECK-IN / CHECK-OUT ACTIONS
   ═══════════════════════════════════════ */

/**
 * Route guard that runs BEFORE preventDoubleCheckIn (which flips the room to
 * "occupied" as a side effect): ownership, status transition, arrival window
 * and room readiness are all rejected here without touching any data.
 */
export const validateCheckIn = async (req, res, next) => {
  try {
    const { bookingId } = req.params;
    const booking = await findScoped(Booking, req, bookingId);
    if (!booking) return notFound(res, "Booking");
    if (booking.status === "Checked-In") {
      return res.status(409).json({ success: false, message: "Guest is already checked in." });
    }
    if (!CHECKIN_FROM.includes(booking.status)) {
      return res.status(409).json({ success: false, message: `A ${booking.status.toLowerCase()} booking cannot be checked in.` });
    }
    const { timezone } = getCtx(req);
    const { end: todayEnd } = dayRange(timezone);
    if (booking.checkIn > todayEnd) {
      const day = booking.checkIn.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: timezone });
      return res.status(409).json({ success: false, message: `This booking arrives on ${day}. Check-in opens on the arrival day.` });
    }
    if (booking.checkOut <= new Date()) {
      return res.status(409).json({ success: false, message: "This stay has already ended. Update the dates before checking in." });
    }
    if (booking.room) {
      const room = await Room.findById(booking.room).select("roomNumber status").lean();
      if (room && ["cleaning", "maintenance"].includes(room.status)) {
        return res.status(409).json({ success: false, message: `Room ${room.roomNumber} is not ready (${room.status}). Mark it clean or change the room first.` });
      }
    }
    next();
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const performCheckIn = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const { bookingId } = req.params;
    const { userId, userName } = getCtx(req);
    const expectedVersion = req.body?.__v; // optimistic locking

    await session.withTransaction(async () => {
      const booking = await Booking.findById(bookingId).populate("room").populate("guest").session(session);
      // Property-scope validation: booking must belong to one of the caller's hotels
      if (!booking || !inScope(req, booking.hotel)) throw Object.assign(new Error("Booking not found"), { status: 404 });

      // Optimistic locking: reject if version mismatch
      if (expectedVersion !== undefined && booking.__v !== expectedVersion) {
        throw Object.assign(new Error("Booking was modified by another user. Please refresh and try again."), { status: 409 });
      }

      // Prevent duplicate check-in
      if (booking.status === "Checked-In") {
        throw Object.assign(new Error("Guest is already checked in."), { status: 409 });
      }
      if (!CHECKIN_FROM.includes(booking.status)) {
        throw Object.assign(new Error(`A ${booking.status.toLowerCase()} booking cannot be checked in.`), { status: 409 });
      }

      booking.status = "Checked-In";
      await booking.save({ session });

      if (booking.room) {
        await Room.findByIdAndUpdate(booking.room._id, { status: "occupied" }, { session });
      }

      if (!booking.guest) await ensureBookingGuest(booking, { session });
      if (booking.guest) {
        await Guest.findByIdAndUpdate(booking.guest._id || booking.guest, {
          status: "In-House",
          currentBooking: booking._id,
          currentRoom: booking.room?.roomNumber,
        }, { session });
      }
    });

    // Post-commit: logging & events (non-critical, outside transaction)
    const booking = await Booking.findById(bookingId).populate("room").populate("guest");

    await logActivity({
      hotel: booking.hotel, company: booking.company,
      entityType: "booking", entityId: booking.bookingId || booking._id,
      action: "check-in",
      description: `<strong>${booking.guest?.fullName || booking.guestInfo?.name || "Guest"}</strong> checked in to Room ${booking.room?.roomNumber || ""}`,
      icon: "CalendarCheck", color: "#10b981", actor: userId, actorName: userName,
    });

    emitToHotel(booking.hotel.toString(), "booking-update", { type: "check-in", booking });
    emitToHotel(booking.hotel.toString(), "room-update", { roomId: booking.room?._id, status: "occupied" });
    if (booking.user) {
      emitToUser(booking.user.toString(), "stay-status-changed", {
        bookingId: String(booking._id),
        status: "Checked-In",
        roomNumber: booking.room?.roomNumber || null,
      });
    }
    await notifyGuestBooking(booking._id, { outcome: "checked_in" });

    res.json({ success: true, message: "Check-in successful", data: booking });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ success: false, message: err.message });
  } finally {
    session.endSession();
  }
};

// GET /bookings/:bookingId/balance — what a stay still owes before check-out.
export const getStayBalance = async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!isId(bookingId)) return notFound(res, "Booking");
    const booking = await Booking.findById(bookingId).select("hotel company bookingId totalAmount paidAmount paymentStatus status").lean();
    if (!booking || !inScope(req, booking.hotel)) return notFound(res, "Booking");
    const balance = await stayBalance(booking);
    res.json({ success: true, data: { ...balance, canOverride: BALANCE_OVERRIDE_ROLES.includes(effectiveRole(req.user)) } });
  } catch (err) {
    console.error("[reception] stay balance failed:", err?.message);
    res.status(500).json({ success: false, message: "Could not load the balance for this stay" });
  }
};

// POST /bookings/:bookingId/send-bill — sends the guest their stay's bill:
// in their guest app (bell + Billing, payable there) and/or by email.
export const sendBookingBill = async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!isId(bookingId)) return notFound(res, "Booking");
    const raw = req.body?.channels;
    const channels = (Array.isArray(raw) ? raw : ["app"]).filter((c) => c === "app" || c === "email");
    if (channels.length === 0) return res.status(400).json({ success: false, message: "Choose the app, email, or both." });
    const { userId, userName } = getCtx(req);
    const result = await sendStayBill({ bookingId, scope: (hotel) => inScope(req, hotel), channels, senderId: userId });
    const where = result.sentTo.map((c) => (c === "app" ? "the guest's app" : "email")).join(" and ");
    await logActivity({
      hotel: getReceptionScope(req).hotel,
      company: getReceptionScope(req).company,
      entityType: "invoice",
      entityId: bookingId,
      action: "stay-bill-sent",
      description: `Bill of Rs ${result.balance.total.toFixed(2)} sent to ${where}`,
      icon: "Receipt",
      color: "#0d9488",
      actor: userId,
      actorName: userName,
    }).catch(() => {});
    res.json({
      success: true,
      message: `Bill for Rs ${result.balance.total.toFixed(2)} sent to ${where}.`,
      data: { sentTo: result.sentTo, invoiceId: result.invoice?.invoiceId || null, balance: result.balance },
    });
  } catch (err) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode : Number.isInteger(err.status) ? err.status : 500;
    if (status >= 500) console.error("[reception] send bill failed:", err?.message);
    res.status(status).json({ success: false, message: status >= 500 && status !== 502 ? "Could not send the bill. Try again." : err.message });
  }
};

// GET /billing/stays-due — stays in house (or checked out within 30 days)
// that still owe for the room or room service, for the Billing screen.
export const getStaysDue = async (req, res) => {
  try {
    const since = new Date(Date.now() - 30 * 86400000);
    const bookings = await Booking.find({
      ...scopeFilter(req),
      $or: [
        { status: "Checked-In" },
        { status: "Checked-Out", paymentStatus: { $ne: "paid" }, checkOut: { $gte: since } },
      ],
    }).populate("room", "roomNumber type roomName").select("bookingId status room guestInfo user checkIn checkOut totalAmount paidAmount paymentStatus hotel company specialRequests")
      .sort({ checkOut: 1 }).limit(200).lean();
    const rows = [];
    for (const b of bookings) {
      const balance = await stayBalance(b);
      if (balance.total <= 0) continue;
      rows.push({
        _id: b._id,
        bookingRef: b.bookingId,
        status: b.status,
        guestName: b.guestInfo?.name || "Guest",
        email: b.guestInfo?.email || null,
        phone: b.guestInfo?.phone || null,
        hasAccount: Boolean(b.user),
        roomNumber: b.room?.roomNumber || null,
        checkIn: b.checkIn,
        checkOut: b.checkOut,
        walkIn: /^Walk-in/i.test(b.specialRequests || ""),
        room: balance.room,
        roomService: balance.roomService,
        total: balance.total,
      });
    }
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error("[reception] stays due failed:", err?.message);
    res.status(500).json({ success: false, message: "Could not load the stays with money due" });
  }
};

// POST /bookings/:bookingId/payments — money the guest paid at the desk for
// the room (cash, card, eSewa, Khalti, bank transfer).
export const recordBookingPayment = async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!isId(bookingId)) return notFound(res, "Booking");
    const { amount, method, reference } = req.body || {};
    const result = await recordDeskPayment({
      bookingId, scope: (hotel) => inScope(req, hotel), amount: Number(amount), method, reference, staff: req.user,
    });
    const { userId, userName } = getCtx(req);
    await logActivity({
      hotel: result.invoice.hotel, company: result.invoice.company,
      entityType: "payment", entityId: result.transaction.transactionId || String(result.transaction._id),
      action: "desk-payment",
      description: `Rs ${Number(result.transaction.amount).toFixed(2)} received by ${result.transaction.method} for booking ${result.invoice.bookingRef || bookingId}`,
      icon: "CreditCard", color: "#10b981", actor: userId, actorName: userName,
    }).catch(() => {});
    emitToHotel(String(result.invoice.hotel), "payment-update", { type: "confirmed", bookingId, invoiceId: String(result.invoice._id) });
    res.json({
      success: true,
      message: result.fullyPaid ? "Payment recorded. The room is fully paid." : `Payment recorded. Rs ${result.roomBalance.toFixed(2)} still due for the room.`,
      data: { roomBalance: result.roomBalance, fullyPaid: result.fullyPaid, invoiceId: result.invoice.invoiceId },
    });
  } catch (err) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode : Number.isInteger(err.status) ? err.status : 500;
    if (status >= 500) console.error("[reception] desk payment failed:", err?.message);
    res.status(status).json({ success: false, message: status >= 500 ? "Could not record the payment. Try again." : err.message });
  }
};

export const performCheckOut = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const { bookingId } = req.params;
    const { userId, userName } = getCtx(req);
    const expectedVersion = req.body?.__v;
    if (!isId(bookingId)) return notFound(res, "Booking");

    await session.withTransaction(async () => {
      const booking = await Booking.findById(bookingId).populate("room").populate("guest").session(session);
      if (!booking || !inScope(req, booking.hotel)) throw Object.assign(new Error("Booking not found"), { status: 404 });

      if (expectedVersion !== undefined && booking.__v !== expectedVersion) {
        throw Object.assign(new Error("Booking was modified by another user. Please refresh and try again."), { status: 409 });
      }

      if (booking.status === "Checked-Out") {
        throw Object.assign(new Error("Guest is already checked out."), { status: 409 });
      }

      // Only an in-house stay can be checked out (not pending, cancelled or no-show).
      if (booking.status !== "Checked-In") {
        throw Object.assign(new Error(`A ${booking.status.toLowerCase()} booking cannot be checked out. Check the guest in first.`), { status: 409 });
      }

      // Room and room-service balances must be paid first (see stayCheckout.js).
      await assertCheckoutAllowed({
        booking,
        user: req.user,
        allowOutstanding: req.body?.allowOutstanding === true,
        reason: req.body?.reason,
        dbSession: session,
      });

      booking.status = "Checked-Out";
      await booking.save({ session });

      if (booking.room) {
        await Room.findByIdAndUpdate(booking.room._id, { status: "cleaning" }, { session });
      }

      if (booking.guest) {
        await Guest.findByIdAndUpdate(booking.guest._id || booking.guest, {
          status: "Checked-Out",
          currentBooking: null,
          currentRoom: null,
        }, { session });
      }
    });

    const booking = await Booking.findById(bookingId).populate("room").populate("guest");
    if (booking.guest) await refreshGuestTotals([booking.guest]).catch(() => {});

    await logActivity({
      hotel: booking.hotel, company: booking.company,
      entityType: "booking", entityId: booking.bookingId || booking._id,
      action: "checkout",
      description: `<strong>${booking.guest?.fullName || booking.guestInfo?.name || "Guest"}</strong> checked out from Room ${booking.room?.roomNumber || ""}`,
      icon: "LogOut", color: "#f97316", actor: userId, actorName: userName,
    });

    emitToHotel(booking.hotel.toString(), "booking-update", { type: "checkout", booking });
    emitToHotel(booking.hotel.toString(), "room-update", { roomId: booking.room?._id, status: "cleaning" });
    if (booking.room) syncRoomCardsSoon({ roomIds: [booking.room._id], reason: "checkout", timezone: getCtx(req).timezone });

    if (booking.user) emitToUser(booking.user.toString(), "stay-status-changed", { bookingId: String(booking._id), status: "Checked-Out" });
    await notifyGuestBooking(booking._id, { outcome: "checked_out" });

    res.json({ success: true, message: "Check-out successful", data: booking });
  } catch (err) {
    const status = err.statusCode || (Number.isInteger(err.status) ? err.status : 500);
    res.status(status).json({
      success: false,
      message: status >= 500 ? "Check-out failed. Please try again." : err.message,
      ...(typeof err.code === "string" && { code: err.code }),
      ...(err.data && status < 500 && { data: err.data }),
    });
  } finally {
    session.endSession();
  }
};

/* ═══════════════════════════════════════
   GUEST COMMUNICATION TEMPLATES
   ═══════════════════════════════════════ */

export const getGuestCommunicationTemplates = async (_req, res) => {
  try {
    res.json({
      success: true,
      data: Object.values(GUEST_COMMUNICATION_TEMPLATES).map((t) => ({
        key: t.key,
        label: t.label,
        subject: t.subject,
        body: t.body,
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const sendGuestCommunication = async (req, res) => {
  try {
    const { bookingId, templateKey, customSubject, customBody } = req.body;
    const { userId, userName } = getCtx(req);

    if (!bookingId || !isId(bookingId)) {
      return res.status(400).json({ success: false, message: "bookingId is required" });
    }
    if ((customSubject && typeof customSubject !== "string") || (customBody && typeof customBody !== "string")) {
      return res.status(400).json({ success: false, message: "Subject and message must be text." });
    }
    if (String(customSubject || "").length > 200 || String(customBody || "").length > 5000) {
      return res.status(400).json({ success: false, message: "Subject is limited to 200 characters and the message to 5000." });
    }

    const booking = await Booking.findById(bookingId)
      .populate("guest", "fullName email")
      .populate("room", "roomNumber type roomName")
      .populate("hotel", "name contact")
      .lean();

    if (!booking) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    if (!inScope(req, booking.hotel?._id || booking.hotel)) {
      return notFound(res, "Booking");
    }

    const template = GUEST_COMMUNICATION_TEMPLATES[templateKey] || GUEST_COMMUNICATION_TEMPLATES.checkin_welcome;
    const guestName = booking.guest?.fullName || booking.guestInfo?.name || "Guest";
    const guestEmail = booking.guest?.email || booking.guestInfo?.email || "";

    if (!guestEmail) {
      return res.status(400).json({ success: false, message: "Guest email is missing for this booking." });
    }

    const vars = {
      guestName,
      bookingId: booking.bookingId || booking.confirmationCode || booking._id.toString().slice(-8),
      roomNumber: booking.room?.roomNumber || "N/A",
      roomType: booking.room?.type || booking.room?.roomName || "Room",
      checkInDate: booking.checkIn ? new Date(booking.checkIn).toLocaleDateString("en-US") : "",
      checkOutDate: booking.checkOut ? new Date(booking.checkOut).toLocaleDateString("en-US") : "",
      totalAmount: Number(booking.totalAmount || 0).toLocaleString("en-IN"),
      paymentStatus: booking.paymentStatus || "pending",
      hotelName: booking.hotel?.name || "StayHaven",
    };

    const subject = renderTemplate(customSubject || template.subject, vars).trim();
    const body = renderTemplate(customBody || template.body, vars).trim();

    const emailResult = await sendEmail({
      from: process.env.SENDER_EMAIL || booking.hotel?.contact?.email,
      to: guestEmail,
      subject,
      text: body,
      // Guest names and staff-typed text are escaped so they can't inject markup into the email.
      html: `<div style="font-family: Inter, Arial, sans-serif; line-height: 1.6; color: #0f172a; white-space: pre-wrap;">${escapeHtml(body).replace(/\n/g, "<br />")}</div>`,
    });

    if (!emailResult?.success) {
      return res.status(502).json({ success: false, message: "Failed to send guest communication email." });
    }

    await logActivity({
      hotel: booking.hotel?._id,
      company: booking.company,
      entityType: "communication",
      entityId: booking.bookingId || booking._id,
      action: "guest-communication-sent",
      description: `Guest communication <strong>${template.label}</strong> sent to ${guestName} (${guestEmail})`,
      icon: "Mail",
      color: "#6366f1",
      actor: userId,
      actorName: userName,
    });

    res.json({
      success: true,
      message: "Guest communication sent successfully.",
      data: {
        bookingId: booking._id,
        guestName,
        guestEmail,
        templateKey: template.key,
        subject,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   BOOKINGS (RESERVATIONS)
   ═══════════════════════════════════════ */

export const getReservations = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const { status, search, dateRange } = req.query;
    
    // Parse pagination params (enforces 100 max limit)
    const pagination = parsePaginationParams(req);

    if (status && status !== "all") {
      const statusMap = {
        "Confirmed": "Confirmed",
        "Checked In": "Checked-In",
        "Checked Out": "Checked-Out",
        "Pending": "Pending",
        "Cancelled": "Cancelled",
        "No Show": "No-Show",
      };
      filter.status = String(statusMap[status] || status);
    }

    const rx = searchRegex(search);
    if (rx) {
      filter.$or = [
        { "guestInfo.name": rx },
        { "guestInfo.email": rx },
        { "guestInfo.phone": rx },
        { bookingId: rx },
        { confirmationCode: rx },
      ];
    }

    if (dateRange && dateRange !== "all") {
      if (dateRange === "thisMonth") {
        filter.checkIn = { $gte: monthStart(timezone) };
      } else if (dateRange === "lastMonth") {
        filter.checkIn = { $gte: monthStart(timezone, -1), $lt: monthStart(timezone) };
      }
    }

    // Use cursor-based pagination
    const result = await paginateQuery({
      model: Booking,
      filter,
      pagination,
      populate: [
        { path: "room", select: "roomNumber roomName type price floor" },
        { path: "guest", select: "fullName email phone guestId avatarUrl vipStatus" },
      ],
      lean: true,
    });

    // Older bookings have no copy of the cancellation rule; they follow their hotel's.
    const hotelIds = [...new Set(result.items.map((b) => String(b.hotel)))];
    const hotelRules = new Map((await Hotel.find({ _id: { $in: hotelIds } }).select("policies.refund").lean())
      .map((h) => [String(h._id), h]));

    const formatted = result.items.map((b) => ({
      _id: b._id,
      refundText: describeRule(ruleForBooking(b, hotelRules.get(String(b.hotel)))),
      id: b.bookingId || `#BK-${b._id.toString().slice(-4)}`,
      numericId: parseInt((b.bookingId || "").replace("#BK-", "")) || 0,
      guest: {
        name: b.guest?.fullName || b.guestInfo?.name || "Unknown",
        email: b.guest?.email || b.guestInfo?.email || "",
        avatar: b.guest?.avatarUrl || null,
        initials: (b.guest?.fullName || b.guestInfo?.name || "U").split(" ").map((n) => n[0]).join(""),
      },
      room: {
        type: b.room?.type || b.room?.roomName || "",
        number: b.room?.roomNumber || "",
      },
      checkIn: b.checkIn,
      checkOut: b.checkOut,
      status: b.status.replace("-", " "),
      nights: b.durationNights || Math.ceil((b.checkOut - b.checkIn) / (1000 * 60 * 60 * 24)),
      source: b.bookingSource || "web",
      totalAmount: b.totalAmount,
      paymentStatus: b.paymentStatus,
      paidAmount: b.paymentStatus === "paid" ? b.totalAmount : (b.paidAmount || 0),
      guests: { adults: b.guests?.adults || 1, children: b.guests?.children || 0 },
      phone: b.guest?.phone || b.guestInfo?.phone || "",
      specialRequests: b.specialRequests || "",
      cancellationReason: b.cancellationReason || "",
      cancelledAt: b.cancelledAt || null,
      createdAt: b.createdAt,
    }));

    res.json({
      success: true,
      data: formatted,
      pagination: result.pagination,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   ROOMS
   ═══════════════════════════════════════ */

export const getRoomsList = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    const { status, floor, type, search, sort } = req.query;

    if (status && status !== "all") filter.status = String(status);
    if (floor && floor !== "all") filter.floor = clampInt(floor, 0, -10, 500);
    if (type && type !== "all") filter.type = String(type);
    const rx = searchRegex(search);
    if (rx) {
      filter.$or = [{ roomNumber: rx }, { roomName: rx }, { type: rx }];
    }
    // Only allow sorting on known fields (sort strings can otherwise reach arbitrary paths).
    const SORTS = { roomNumber: "roomNumber", floor: "floor", type: "type", status: "status", price: "price", "-price": "-price" };
    const rooms = await Room.find(filter).sort(SORTS[sort] || "roomNumber").lean();

    // Get current occupants for occupied rooms
    const occupiedRoomIds = rooms.filter((r) => r.status === "occupied").map((r) => r._id);
    const activeBookings = occupiedRoomIds.length > 0
      ? await Booking.find({
        room: { $in: occupiedRoomIds },
        status: "Checked-In",
      })
        .populate("guest", "fullName guestId avatarUrl")
        .lean()
      : [];

    const bookingMap = {};
    activeBookings.forEach((b) => {
      bookingMap[b.room.toString()] = b;
    });

    // Get reserved rooms guest info
    const reservedRoomIds = rooms.filter((r) => r.status === "reserved").map((r) => r._id);
    const reservedBookings = reservedRoomIds.length > 0
      ? await Booking.find({
        room: { $in: reservedRoomIds },
        status: "Confirmed",
      })
        .populate("guest", "fullName guestId avatarUrl")
        .lean()
      : [];

    const reservedMap = {};
    reservedBookings.forEach((b) => {
      reservedMap[b.room.toString()] = b;
    });

    const formatted = rooms.map((r) => {
      const booking = bookingMap[r._id.toString()] || reservedMap[r._id.toString()];
      return {
        _id: r._id,
        id: `RM-${r.roomNumber}`,
        number: r.roomNumber,
        floor: r.floor || parseInt(r.roomNumber?.[0]) || 1,
        type: r.type || r.roomName,
        status: r.status,
        basePrice: r.price,
        maxGuests: r.maxGuests || r.capacity?.adults || 2,
        beds: r.bedType || null,
        amenities: r.amenities || [],
        rating: r.rating ?? null,
        lastCleaned: r.lastCleaned || r.updatedAt,
        guest: booking
          ? {
            name: booking.guest?.fullName || booking.guestInfo?.name || "",
            checkIn: booking.checkIn,
            checkOut: booking.checkOut,
          }
          : null,
      };
    });

    // Status counts
    const statusCounts = {};
    rooms.forEach((r) => {
      statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    });

    res.json({
      success: true,
      data: formatted,
      stats: {
        total: rooms.length,
        available: statusCounts.available || 0,
        occupied: statusCounts.occupied || 0,
        cleaning: statusCounts.cleaning || 0,
        maintenance: statusCounts.maintenance || 0,
        reserved: statusCounts.reserved || 0,
        occupancyRate: rooms.length > 0 ? Math.round(((statusCounts.occupied || 0) / rooms.length) * 100) : 0,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   GUESTS
   ═══════════════════════════════════════ */

// GET /reception/guests/insights — the hotel's guests with their real stay
// history: completed stays and money spent (kept up to date at check-out), the
// last stay, VIP and in-house status. Paged on the server with search, a
// segment (all | repeat | inhouse | vip) and a sort (spent | stays | name | recent).
const GUEST_SEGMENTS = {
  all: {},
  repeat: { totalStays: { $gte: 2 } },
  inhouse: { status: "In-House" },
  vip: { vipStatus: true },
};
const GUEST_SORTS = {
  spent: { totalSpent: -1, _id: 1 },
  stays: { totalStays: -1, totalSpent: -1, _id: 1 },
  name: { fullName: 1, _id: 1 },
  recent: { updatedAt: -1, _id: 1 },
};
export const getGuestInsights = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    // Paid bookings without a guest record are linked, and stays and spend are
    // recounted from bookings, invoices and food bills before listing.
    await syncHotelGuests(filter).catch(() => {});
    const segment = GUEST_SEGMENTS[req.query.segment] ? req.query.segment : "all";
    const sort = GUEST_SORTS[req.query.sort] ? req.query.sort : "spent";
    const limit = clampInt(req.query.limit, 25, 1, 100);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const base = { ...filter };
    const rx = searchRegex(req.query.search);
    if (rx) base.$or = [{ fullName: rx }, { email: rx }, { phone: rx }, { guestId: rx }];
    const match = { ...base, ...GUEST_SEGMENTS[segment] };

    const [items, total, counts] = await Promise.all([
      Guest.find(match)
        .sort(GUEST_SORTS[sort])
        .skip((page - 1) * limit)
        .limit(limit)
        .select("guestId fullName email phone country avatarUrl totalStays totalSpent vipStatus status currentRoom blacklisted createdAt")
        .lean(),
      Guest.countDocuments(match),
      Guest.aggregate([
        { $match: base },
        {
          $group: {
            _id: null,
            all: { $sum: 1 },
            repeat: { $sum: { $cond: [{ $gte: ["$totalStays", 2] }, 1, 0] } },
            inhouse: { $sum: { $cond: [{ $eq: ["$status", "In-House"] }, 1, 0] } },
            vip: { $sum: { $cond: ["$vipStatus", 1, 0] } },
            spent: { $sum: { $ifNull: ["$totalSpent", 0] } },
            withStay: { $sum: { $cond: [{ $gte: ["$totalStays", 1] }, 1, 0] } },
          },
        },
      ]),
    ]);

    // Last completed stay for the guests on this page only.
    const last = items.length
      ? await Booking.aggregate([
        { $match: { ...filter, guest: { $in: items.map((g) => g._id) }, status: "Checked-Out" } },
        { $group: { _id: "$guest", lastStay: { $max: "$checkOut" } } },
      ])
      : [];
    const lastBy = new Map(last.map((r) => [String(r._id), r.lastStay]));
    const c = counts[0] || { all: 0, repeat: 0, inhouse: 0, vip: 0, spent: 0, withStay: 0 };

    res.json({
      success: true,
      data: items.map((g) => ({
        _id: g._id,
        guestId: g.guestId,
        fullName: g.fullName,
        email: g.email || "",
        phone: g.phone || "",
        country: g.country || "",
        avatarUrl: g.avatarUrl,
        totalStays: g.totalStays || 0,
        totalSpent: g.totalSpent || 0,
        vip: Boolean(g.vipStatus),
        status: g.status,
        currentRoom: g.status === "In-House" ? g.currentRoom || "" : "",
        blacklisted: Boolean(g.blacklisted),
        lastStay: lastBy.get(String(g._id)) || null,
        firstSeen: g.createdAt,
      })),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
      stats: {
        total: c.all,
        repeat: c.repeat,
        inHouse: c.inhouse,
        vip: c.vip,
        totalSpent: Math.round(c.spent * 100) / 100,
        averageSpent: c.withStay ? Math.round((c.spent / c.withStay) * 100) / 100 : 0,
        repeatRate: c.withStay ? Math.round((c.repeat / c.withStay) * 100) : 0,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getGuestsList = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    await syncHotelGuests(filter).catch(() => {});
    const { status, tier, search } = req.query;
    
    // Parse pagination params (enforces 100 max limit)
    const pagination = parsePaginationParams(req);
    if (status && status !== "all") filter.status = String(status);
    if (tier && tier !== "all") filter.membershipTier = String(tier);
    const rx = searchRegex(search);
    if (rx) {
      filter.$or = [{ fullName: rx }, { email: rx }, { phone: rx }, { guestId: rx }];
    }

    // Get stats in parallel with paginated query
    const [result, inHouseCount, vipCount, newThisMonth] = await Promise.all([
      paginateQuery({
        model: Guest,
        filter,
        pagination,
        populate: [{ path: "currentBooking", select: "checkIn checkOut" }],
        lean: true,
      }),
      Guest.countDocuments({ ...filter, status: "In-House" }),
      Guest.countDocuments({ ...filter, vipStatus: true }),
      Guest.countDocuments({ ...filter, createdAt: { $gte: monthStart(timezone) } }),
    ]);

    // The guest's StayHaven account (matched by email), so staff can message
    // them in the app. Walk-ins without an account have none.
    const emails = [...new Set(result.items.map((g) => String(g.email || "").toLowerCase()).filter(Boolean))];
    const accounts = emails.length
      ? await User.find({ email: { $in: emails }, isDeleted: { $ne: true } }).select("_id email profilePicture").lean()
      : [];
    const accountByEmail = new Map(accounts.map((u) => [u.email.toLowerCase(), u]));

    const formatted = result.items.map((g) => ({
      _id: g._id,
      userId: accountByEmail.get(String(g.email || "").toLowerCase())?._id || null,
      guestId: g.guestId,
      fullName: g.fullName,
      email: g.email,
      phone: g.phone,
      country: g.country,
      avatarUrl: g.avatarUrl,
      initials: g.fullName?.split(" ").map((n) => n[0]).join("") || "",
      membershipTier: g.membershipTier,
      loyaltyPoints: g.loyaltyPoints,
      totalStays: g.totalStays,
      totalSpent: g.totalSpent,
      vipStatus: g.vipStatus,
      isActive: g.isActive !== false,
      blacklisted: g.blacklisted || false,
      blacklistReason: g.blacklistReason || "",
      status: g.status,
      currentRoom: g.currentRoom,
      currentBooking: g.currentBooking,
    }));

    res.json({
      success: true,
      data: formatted,
      stats: {
        total: result.pagination.total,
        inHouse: inHouseCount,
        vip: vipCount,
        newThisMonth,
      },
      pagination: result.pagination,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getGuestById = async (req, res) => {
  try {
    if (!isId(req.params.id)) return notFound(res, "Guest");
    const guest = await Guest.findOne({ _id: req.params.id, ...scopeFilter(req) })
      .populate("currentBooking", "checkIn checkOut bookingId")
      .lean();
    if (!guest) return res.status(404).json({ success: false, message: "Guest not found" });
    res.json({ success: true, data: guest });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   HOUSEKEEPING
   ═══════════════════════════════════════ */

export const getHousekeepingTasks = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const { status, floor, priority, search } = req.query;

    // One card per room, kept in line with the rooms (check-outs, repairs,
    // new rooms) before it is shown.
    await syncRoomCards({ filter, timezone });
    const match = {};
    if (status && status !== "all") {
      match.status = { $in: String(status).split(",").map((s) => s.trim()) };
    }
    if (floor && floor !== "all") match.floor = clampInt(floor, 0, -10, 500);
    if (priority && priority !== "all") match.priority = String(priority);
    const rx = searchRegex(search);
    if (rx) {
      match.$or = [{ roomNumber: rx }, { roomType: rx }, { assignedToName: rx }];
    }

    const PRIORITY_RANK = { high: 0, medium: 1, normal: 2 };
    const cards = (await boardCards(filter)).filter((t) => {
      if (match.status && !match.status.$in.includes(t.status)) return false;
      if (match.floor !== undefined && t.floor !== match.floor) return false;
      if (match.priority && t.priority !== match.priority) return false;
      if (match.$or && ![t.roomNumber, t.roomType, t.assignedToName].some((v) => rx.test(String(v || "")))) return false;
      return true;
    });
    const people = await User.find({ _id: { $in: cards.map((c) => c.assignedTo).filter(Boolean) } }).select("fullname profilePicture").lean();
    const byId = new Map(people.map((p) => [String(p._id), p]));
    const tasks = cards
      .map((t) => ({ ...t, assignedTo: t.assignedTo ? byId.get(String(t.assignedTo)) || { _id: t.assignedTo, fullname: t.assignedToName } : null }))
      .sort((a, b) => ((PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2))
        || String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, { numeric: true }));

    const statusCounts = {};
    let highPriority = 0;
    tasks.forEach((t) => {
      statusCounts[t.status] = (statusCounts[t.status] || 0) + 1;
      if (t.priority === "high") highPriority++;
    });

    res.json({
      success: true,
      data: tasks.map((t) => ({
        ...t,
        assignedTo: t.assignedTo
          ? {
            _id: t.assignedTo._id,
            name: t.assignedTo.fullname || t.assignedToName,
            avatar: t.assignedTo.profilePicture,
            initials: (t.assignedTo.fullname || "").split(" ").map((n) => n[0]).join(""),
          }
          : null,
      })),
      stats: {
        total: tasks.length,
        clean: (statusCounts.clean || 0) + (statusCounts.inspected || 0),
        needsCleaning: statusCounts["needs-cleaning"] || 0,
        inProgress: statusCounts["in-progress"] || 0,
        maintenance: statusCounts.maintenance || 0,
        highPriority,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const updateHousekeepingTask = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, assignedTo, priority, notes } = req.body || {};
    const { userId, userName, company } = getCtx(req);

    if (status !== undefined && !HOUSEKEEPING_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: `Status must be one of: ${HOUSEKEEPING_STATUSES.join(", ")}` });
    }
    if (priority !== undefined && !HOUSEKEEPING_PRIORITIES.includes(priority)) {
      return res.status(400).json({ success: false, message: `Priority must be one of: ${HOUSEKEEPING_PRIORITIES.join(", ")}` });
    }
    if (notes !== undefined && (typeof notes !== "string" || notes.length > 500)) {
      return res.status(400).json({ success: false, message: "Notes must be text of at most 500 characters." });
    }

    const existing = await findScoped(HousekeepingTask, req, id);
    if (!existing) return notFound(res, "Task");
    // Only the room's newest card is live; an old screen must not reopen history.
    const newest = await HousekeepingTask.findOne({ room: existing.room }).sort({ createdAt: -1, _id: -1 }).select("_id").lean();
    if (newest && String(newest._id) !== String(existing._id)) {
      return res.status(409).json({ success: false, message: `Room ${existing.roomNumber} changed. Refresh and try again.` });
    }

    let assignee = null;
    if (assignedTo) {
      // Only staff of the same company assigned to this task's hotel can take it.
      assignee = isId(assignedTo)
        ? await User.findOne({ _id: assignedTo, company, assignedProperties: existing.hotel, staffRemovedAt: null }).select("fullname").lean()
        : null;
      if (!assignee) return res.status(400).json({ success: false, message: "Choose a staff member of this hotel." });
    }

    const CLOSED = ["clean", "inspected"];
    const now = new Date();
    const inHouse = existing.room ? await Booking.exists({ room: existing.room, status: "Checked-In" }) : null;
    const update = {};
    if (assignee) { update.assignedTo = assignee._id; update.assignedToName = assignee.fullname; }
    if (priority) update.priority = priority;
    if (notes !== undefined) update.notes = notes.trim();

    // A cleaned room that needs cleaning again starts a new card, so the
    // earlier cleaning stays on record.
    const reopen = status && CLOSED.includes(existing.status) && !CLOSED.includes(status);
    if (status) update.status = status;
    if (status === "in-progress" && existing.status !== "in-progress") update.startedAt = now;
    if (status === "needs-cleaning") Object.assign(update, { startedAt: null, dirtySince: existing.dirtySince && !reopen ? existing.dirtySince : now });
    if (CLOSED.includes(status) && !CLOSED.includes(existing.status)) {
      Object.assign(update, {
        completedAt: now, lastCleaned: now,
        completedBy: existing.assignedTo || assignee?._id || null,
        completedByName: existing.assignedTo ? existing.assignedToName : assignee?.fullname || null,
      });
    }

    // Room first, so a board refresh never sees a clean card on a dirty room.
    if (existing.room && CLOSED.includes(status)) {
      await Room.updateOne({ _id: existing.room, hotel: existing.hotel }, { lastCleaned: now });
      if (!inHouse) {
        const freed = await Room.updateOne({ _id: existing.room, hotel: existing.hotel, status: { $in: ["cleaning", "maintenance"] } }, { status: "available" });
        if (freed.modifiedCount) emitToHotel(existing.hotel.toString(), "room-update", { roomId: existing.room, status: "available" });
      }
    }
    if (existing.room && status === "maintenance" && !inHouse) {
      const blocked = await Room.updateOne({ _id: existing.room, hotel: existing.hotel, status: { $in: ["available", "cleaning"] } }, { status: "maintenance" });
      if (blocked.modifiedCount) emitToHotel(existing.hotel.toString(), "room-update", { roomId: existing.room, status: "maintenance" });
    }
    if (existing.room && reopen && status !== "maintenance" && !inHouse) {
      await Room.updateOne({ _id: existing.room, hotel: existing.hotel, status: "available" }, { status: "cleaning" });
    }

    let task;
    if (reopen) {
      task = await HousekeepingTask.create({
        hotel: existing.hotel, company: existing.company, room: existing.room, roomNumber: existing.roomNumber,
        roomType: existing.roomType, floor: existing.floor, isOccupied: Boolean(inHouse), checkoutToday: existing.checkoutToday,
        estimatedTime: existing.estimatedTime, lastCleaned: existing.lastCleaned,
        status, priority: priority || "normal", reason: inHouse ? "stay-over" : "manual", dirtySince: now,
        startedAt: status === "in-progress" ? now : undefined,
        assignedTo: assignee?._id, assignedToName: assignee?.fullname,
        notes: notes !== undefined ? notes.trim() : undefined,
      });
      await task.populate("assignedTo", "fullname profilePicture");
    } else {
      task = await HousekeepingTask.findOneAndUpdate({ _id: existing._id }, update, { new: true, runValidators: true })
        .populate("assignedTo", "fullname profilePicture");
    }
    if (!task) return notFound(res, "Task");

    await logActivity({
      hotel: task.hotel,
      company: task.company,
      entityType: "housekeeping",
      entityId: task.roomNumber,
      action: "status-change",
      description: status
        ? `Room ${task.roomNumber} moved to <strong>${status}</strong>`
        : assignee ? `Room ${task.roomNumber} given to <strong>${escapeHtml(assignee.fullname || "staff")}</strong>` : `Room ${task.roomNumber} updated`,
      icon: "Sparkles",
      color: "#f59e0b",
      actor: userId,
      actorName: userName,
    });

    emitToHotel(task.hotel.toString(), "housekeeping-update", task);

    // Tell the cleaner their phone has a new room.
    if (assignee && String(assignee._id) !== String(existing.assignedTo || "") && String(assignee._id) !== String(userId)) {
      await createNotificationInternal({
        userId: assignee._id,
        senderId: userId,
        type: "task_assigned",
        title: `Room ${task.roomNumber} is yours to clean`.slice(0, 100),
        message: `${userName || "The front desk"} gave you Room ${task.roomNumber}${task.priority === "high" ? " (urgent)" : ""}.`.slice(0, 500),
        priority: task.priority === "high" ? "high" : "medium",
        actionUrl: "/housekeeping-dashboard",
        payload: { taskId: String(task._id), roomNumber: task.roomNumber },
      }).catch(() => {});
    }

    res.json({ success: true, data: task });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   GUEST REQUESTS
   ═══════════════════════════════════════ */

export const getGuestRequests = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    filter.status = { $in: ["open", "assigned"] };

    const requests = await GuestRequest.find(filter)
      .populate("assignedTo", "fullname profilePicture")
      .sort({ urgency: -1, createdAt: -1 })
      .lean();

    res.json({
      success: true,
      data: requests,
      newCount: requests.filter((r) => r.status === "open").length,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Scope for request writes: the caller's hotels. Never unscoped — an id
// alone must not let staff edit another hotel's queue.
const requestScope = (req) => scopeFilter(req);

// Tells the guest who raised the request (portal user or room-QR phone).
const REQUEST_STATUS_TEXT = {
  assigned: "A staff member is on it.",
  resolved: "Your request has been taken care of.",
  ignored: "The front desk closed this request. Contact them if you still need help.",
};

export const notifyRequester = (request) => {
  if (!request) return;
  const payload = { requestId: request._id, status: request.status, resolvedAt: request.resolvedAt || null };
  const userId = request.guestInfo?.userId;
  try {
    if (userId) emitToUser(String(userId), "request-status-update", payload);
  } catch { /* best-effort */ }
  // Saved notification for the portal bell (registered guests only).
  if (userId && REQUEST_STATUS_TEXT[request.status]) {
    createNotificationInternal({
      userId,
      type: "guest_request",
      title: `${request.category || "Request"}: ${request.status === "assigned" ? "in progress" : request.status === "resolved" ? "done" : "closed"}`.slice(0, 100),
      message: REQUEST_STATUS_TEXT[request.status],
      actionUrl: "/guest-dashboard/requests",
      payload: { requestId: String(request._id), status: request.status },
    }).catch(() => {});
  }
  notifyRequestDevice(request);
};

export const assignGuestRequest = async (req, res) => {
  try {
    const { id } = req.params;
    const { assignedTo } = req.body;
    const { userId, userName } = getCtx(req);
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ success: false, message: "Request not found" });

    const current = await GuestRequest.findOne({ _id: id, ...requestScope(req) }).select("hotel status").lean();
    if (!current) return res.status(404).json({ success: false, message: "Request not found" });
    if (!["open", "assigned"].includes(current.status)) {
      return res.status(409).json({ success: false, message: "This request is already closed." });
    }

    let assignee = { _id: userId, fullname: userName };
    if (assignedTo && String(assignedTo) !== String(userId)) {
      assignee = isId(assignedTo)
        ? await User.findOne({ _id: assignedTo, company: getCtx(req).company, assignedProperties: current.hotel, staffRemovedAt: null }).select("fullname").lean()
        : null;
      if (!assignee) return res.status(400).json({ success: false, message: "Choose a staff member of this hotel." });
    }

    const request = await GuestRequest.findOneAndUpdate(
      { _id: id, ...requestScope(req), status: { $in: ["open", "assigned"] } },
      { status: "assigned", assignedTo: assignee._id, assignedToName: assignee.fullname },
      { new: true }
    );

    if (!request) return res.status(409).json({ success: false, message: "This request just changed. Refresh and try again." });
    if (String(assignee._id) !== String(userId)) {
      await createNotificationInternal({
        userId: assignee._id,
        senderId: userId,
        type: "task_assigned",
        title: `Room ${request.roomNumber}: guest request`.slice(0, 100),
        message: `${userName || "The front desk"} asked you to handle: ${request.description}`.slice(0, 500),
        priority: request.urgency === "urgent" ? "high" : "medium",
        payload: { requestId: String(request._id), roomNumber: request.roomNumber },
      }).catch(() => {});
    }

    await logActivity({
      hotel: request.hotel,
      company: request.company,
      entityType: "request",
      entityId: request.roomNumber,
      action: "assigned",
      description: `Guest request for Room ${request.roomNumber} assigned to <strong>${assignee.fullname || "staff"}</strong>`,
      icon: "Users",
      color: "#06b6d4",
      actor: userId,
      actorName: userName,
    });

    emitToHotel(request.hotel.toString(), "request-update", request);
    notifyRequester(request);

    res.json({ success: true, data: request });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const ignoreGuestRequest = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ success: false, message: "Request not found" });
    const request = await GuestRequest.findOneAndUpdate({ _id: id, ...requestScope(req) }, { status: "ignored" }, { new: true });
    if (!request) return res.status(404).json({ success: false, message: "Request not found" });
    emitToHotel(request.hotel.toString(), "request-update", request);
    notifyRequester(request);
    res.json({ success: true, data: request });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const resolveGuestRequest = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ success: false, message: "Request not found" });
    const { userId, userName } = getCtx(req);
    const request = await GuestRequest.findOneAndUpdate(
      { _id: id, ...requestScope(req) },
      { status: "resolved", resolvedAt: new Date(), resolvedBy: userId, resolvedByName: userName },
      { new: true }
    );
    if (!request) return res.status(404).json({ success: false, message: "Request not found" });
    emitToHotel(request.hotel.toString(), "request-update", request);
    notifyRequester(request);
    res.json({ success: true, data: request });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   BILLING / INVOICES
   ═══════════════════════════════════════ */

export const getInvoices = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const { status, search } = req.query;
    const page = clampInt(req.query.page, 1, 1, 100000);
    // BillingView loads up to 200 cards at once; anything larger is clamped.
    const limit = clampInt(req.query.limit, 30, 1, 2 * MAX_PAGE_SIZE);
    const baseFilter = { ...filter };

    if (status && status !== "all") filter.status = String(status);
    // One booking's invoice (Check-Out modal's Print Invoice); still inside the hotel scope above
    if (req.query.booking !== undefined) {
      if (!isId(req.query.booking)) return res.status(400).json({ success: false, message: "Invalid booking id" });
      filter.booking = req.query.booking;
    }
    const rx = searchRegex(search);
    if (rx) {
      filter.$or = [{ invoiceId: rx }, { guestName: rx }, { bookingRef: rx }];
    }

    const skip = (page - 1) * limit;
    const [invoices, total] = await Promise.all([
      Invoice.find(filter).sort({ issuedAt: -1 }).skip(skip).limit(limit).lean(),
      Invoice.countDocuments(filter),
    ]);

    // Summary stats (only the fields the totals need)
    const allInvoices = await Invoice.find(baseFilter).select("charges.total balance status issuedAt createdAt").lean();
    const totalRevenue = allInvoices.reduce((s, i) => s + (i.charges?.total || 0), 0);
    const pendingTotal = allInvoices.filter((i) => i.status === "pending").reduce((s, i) => s + (i.balance || 0), 0);
    const overdueTotal = allInvoices.filter((i) => i.status === "overdue").reduce((s, i) => s + (i.balance || 0), 0);

    // Revenue trend: current month vs previous month
    const thisMonthStart = monthStart(timezone);
    const prevMonthStart = monthStart(timezone, -1);
    const thisMonthRevenue = allInvoices
      .filter(i => new Date(i.issuedAt || i.createdAt) >= thisMonthStart)
      .reduce((s, i) => s + (i.charges?.total || 0), 0);
    const prevMonthRevenue = allInvoices
      .filter(i => {
        const d = new Date(i.issuedAt || i.createdAt);
        return d >= prevMonthStart && d < thisMonthStart;
      })
      .reduce((s, i) => s + (i.charges?.total || 0), 0);

    res.json({
      success: true,
      data: invoices,
      summary: {
        totalRevenue,
        pending: pendingTotal,
        overdue: overdueTotal,
        totalInvoices: total,
        thisMonthRevenue,
        prevMonthRevenue,
      },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getBillingSummary = async (req, res) => {
  try {
    const { filter } = getCtx(req);

    const invoices = await Invoice.find(filter).select("paid balance status").lean();
    const totalRevenue = invoices.reduce((s, i) => s + (i.paid || 0), 0);
    const pendingTotal = invoices.filter((i) => i.status === "pending").reduce((s, i) => s + (i.balance || 0), 0);
    const overdueTotal = invoices.filter((i) => i.status === "overdue").reduce((s, i) => s + (i.balance || 0), 0);

    res.json({
      success: true,
      data: {
        totalRevenue,
        pending: pendingTotal,
        overdue: overdueTotal,
        totalInvoices: invoices.length,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getBillingMethods = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    const rows = await Invoice.aggregate([
      { $match: filter },
      { $group: { _id: "$paymentMethod", count: { $sum: 1 }, revenue: { $sum: { $ifNull: ["$charges.total", 0] } }, paidRevenue: { $sum: { $ifNull: ["$paid", 0] } } } },
      { $sort: { revenue: -1 } },
    ]);
    const data = rows.map((r) => ({ method: r._id || "Unknown", count: r.count, revenue: r.revenue, paidRevenue: r.paidRevenue }));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getBillingTransactions = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const skip = (page - 1) * limit;
    const [transactions, total] = await Promise.all([
      PaymentTransaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      PaymentTransaction.countDocuments(filter),
    ]);
    // Fallback: if no PaymentTransaction rows yet, derive synthetic transactions from invoices so the tab is not blank
    let data = transactions;
    let fallback = false;
    if (total === 0) {
      const invoices = await Invoice.find(filter).sort({ issuedAt: -1 }).limit(limit).lean();
      data = invoices.map((inv) => ({
        _id: inv._id,
        transactionId: inv.invoiceId,
        type: "capture",
        amount: inv.charges?.total || inv.paid || 0,
        method: inv.paymentMethod,
        status: inv.status === "paid" ? "captured" : inv.status === "pending" ? "pending" : inv.status,
        reference: inv.bookingRef,
        createdAt: inv.issuedAt || inv.createdAt,
        invoiceId: inv.invoiceId,
      }));
      fallback = true;
    }
    res.json({
      success: true,
      data,
      fallback,
      pagination: { page, limit, total: fallback ? data.length : total, pages: Math.ceil((fallback ? data.length : total) / limit) },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   STAFF
   ═══════════════════════════════════════ */

export const getStaffList = async (req, res) => {
  try {
    const { company, filter: hotelFilter, timezone } = getCtx(req);
    if (!company) return res.status(403).json({ success: false, message: 'Company context is required' });
    const { department, search } = req.query;
    const filter = { company, staffRemovedAt: null };
    filter.assignedProperties = hotelFilter.hotel;
    filter.companyRole = { $exists: true, $ne: null };

    if (department && department !== "all") {
      // Map department names to roles
      const deptRoleMap = {
        "Front Office": ["receptionist", "manager"],
        "Housekeeping": ["housekeeping"],
        "Food & Beverage": ["chief", "waiter"],
        "Guest Services": ["waiter"],
        "Maintenance": ["maintenance"],
        "Security": ["staff"],
      };
      if (deptRoleMap[department]) {
        filter.companyRole = { $in: deptRoleMap[department] };
      }
    }

    const rx = searchRegex(search);
    if (rx) {
      filter.$or = [{ fullname: rx }, { email: rx }];
    }

    const staff = await User.find(filter)
      .select("fullname username email contact companyRole role isActive accountStatus createdAt profilePicture")
      .populate("role", "name")
      .lean();

    // Work done this month (hotel time): rooms cleaned, repairs finished and
    // shifts handed over. All three are recorded by the existing screens.
    const ids = staff.map((s) => s._id);
    const since = monthStart(timezone);
    const hotelMatch = hotelFilter.hotel;
    const [cleaned, repaired, shifts] = ids.length ? await Promise.all([
      HousekeepingTask.aggregate([
        // Who cleaned it (older cards only recorded the assignee).
        { $match: { hotel: hotelMatch, status: { $in: ["clean", "inspected"] }, completedAt: { $gte: since }, $or: [{ completedBy: { $in: ids } }, { completedBy: null, assignedTo: { $in: ids } }] } },
        { $group: { _id: { $ifNull: ["$completedBy", "$assignedTo"] }, n: { $sum: 1 } } },
      ]),
      MaintenanceSchedule.aggregate([
        { $match: { hotel: hotelMatch, completedBy: { $in: ids }, status: "completed", completedAt: { $gte: since } } },
        { $group: { _id: "$completedBy", n: { $sum: 1 } } },
      ]),
      ShiftHandover.aggregate([
        { $match: { hotel: hotelMatch, closedBy: { $in: ids }, shiftEnd: { $gte: since } } },
        { $sort: { shiftEnd: -1 } },
        { $group: { _id: "$closedBy", n: { $sum: 1 }, last: { $first: "$shiftType" } } },
      ]),
    ]) : [[], [], []];
    const byId = (rows) => new Map(rows.map((r) => [String(r._id), r]));
    const cleanedBy = byId(cleaned);
    const repairedBy = byId(repaired);
    const shiftsBy = byId(shifts);

    const formatted = staff.map((s) => {
      const key = String(s._id);
      const role = s.companyRole || s.role?.name || "staff";
      const shift = shiftsBy.get(key);
      const name = s.fullname || s.username || "Unknown";
      let status = "off-duty";
      if (s.isActive === false || s.accountStatus === "deactivated") status = "on-leave";
      else if (isStaffOnline(key)) status = "on-duty";
      return {
        _id: s._id,
        id: `STF-${key.slice(-6).toUpperCase()}`,
        name,
        initials: name.split(" ").filter(Boolean).map((n) => n[0]).join("").slice(0, 2).toUpperCase(),
        role,
        department: getDepartment(role),
        email: s.email,
        phone: s.contact || "",
        // Last shift type they handed over this month, if any.
        shift: shift?.last ? shift.last.charAt(0).toUpperCase() + shift.last.slice(1) : null,
        status,
        joinDate: s.createdAt,
        tasksCompleted: (cleanedBy.get(key)?.n || 0) + (repairedBy.get(key)?.n || 0),
        shiftsThisMonth: shift?.n || 0,
        profilePicture: s.profilePicture,
      };
    });

    res.json({ success: true, data: formatted });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

function getDepartment(role) {
  const map = {
    receptionist: "Front Office",
    manager: "Front Office",
    owner: "Management",
    admin: "Management",
    chief: "Food & Beverage",
    waiter: "Food & Beverage",
    housekeeping: "Housekeeping",
    maintenance: "Maintenance",
    staff: "General",
  };
  return map[role] || "General";
}

/* ═══════════════════════════════════════
   REPORTS
   ═══════════════════════════════════════ */

// Report periods offered by the reception Reports screen, in hotel time.
const REPORT_PERIODS = ["today", "yesterday", "week", "month"];
const reportPeriodKey = (p) => (REPORT_PERIODS.includes(p) ? p : "today");
const reportPeriod = (period, timezone) => {
  const today = dayRange(timezone, 0);
  switch (reportPeriodKey(period)) {
    case "yesterday": return dayRange(timezone, -1);
    case "week": {
      // Week starts on Sunday, the usual calendar week in Nepal.
      const back = localWeekday(new Date(), timezone);
      return { start: dayRange(timezone, -back).start, end: today.end };
    }
    case "month": return { start: monthStart(timezone), end: today.end };
    default: return today;
  }
};

export const getReportsOverview = async (req, res) => {
  try {
    const { filter, timezone } = getCtx(req);
    const { start, end } = reportPeriod(req.query.period, timezone);
    const { start: yStart, end: yEnd } = dayRange(timezone, -1);
    const inPeriod = { $gte: start, $lte: end };

    // Arrivals and departures are booked dates that fall in the period; the
    // booking status says whether they happened.
    const countBy = (match) => Booking.aggregate([
      { $match: { ...filter, ...match } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]).then((rows) => Object.fromEntries(rows.map((r) => [r._id, r.n])));

    const [
      totalRooms, occupiedRooms, arrivals, departures, currentGuests, vipGuests,
      roomStatusCounts, openTasks, doneTasks, yesterdayOccupied, lateCheckouts,
    ] = await Promise.all([
      Room.countDocuments(filter),
      Room.countDocuments({ ...filter, status: "occupied" }),
      countBy({ checkIn: inPeriod, status: { $ne: "Cancelled" } }),
      countBy({ checkOut: inPeriod, status: { $in: ["Checked-In", "Checked-Out"] } }),
      Guest.countDocuments({ ...filter, status: "In-House" }),
      Guest.countDocuments({ ...filter, vipStatus: true, status: "In-House" }),
      Room.aggregate([{ $match: filter }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      // Work still open right now, whatever the period.
      HousekeepingTask.aggregate([{ $match: { ...filter, status: { $in: ["needs-cleaning", "in-progress"] } } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      // Rooms finished during the period.
      HousekeepingTask.aggregate([{ $match: { ...filter, status: { $in: ["clean", "inspected"] }, $or: [{ completedAt: inPeriod }, { completedAt: null, updatedAt: inPeriod }] } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      // Rooms that were booked (confirmed or in-house) at any point yesterday.
      Booking.countDocuments({ ...filter, status: { $in: ["Confirmed", "Checked-In", "Checked-Out"] }, checkIn: { $lte: yEnd }, checkOut: { $gt: yStart } }),
      // Still in-house although the departure time has passed.
      Booking.countDocuments({ ...filter, status: "Checked-In", checkOut: { $lt: new Date() } }),
    ]);

    const occupancy = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;
    const previousOccupancy = totalRooms > 0 ? Math.min(100, Math.round((yesterdayOccupied / totalRooms) * 100)) : null;

    const roomStatusMap = {};
    roomStatusCounts.forEach((s) => { roomStatusMap[s._id] = s.count; });

    const hkMap = {};
    [...openTasks, ...doneTasks].forEach((s) => { hkMap[s._id] = s.count; });

    const arrived = (arrivals["Checked-In"] || 0) + (arrivals["Checked-Out"] || 0);
    const noShows = arrivals["No-Show"] || 0;
    const expectedArrivals = Object.values(arrivals).reduce((a, b) => a + b, 0);
    const checkedOut = departures["Checked-Out"] || 0;
    const expectedDepartures = checkedOut + (departures["Checked-In"] || 0);

    // Occupancy by room type
    const roomTypeCounts = await Room.aggregate([
      { $match: filter },
      { $group: { _id: "$type", total: { $sum: 1 }, occupied: { $sum: { $cond: [{ $eq: ["$status", "occupied"] }, 1, 0] } } } },
    ]);

    // Recent activity
    const activity = await ActivityLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(6)
      .lean();

    res.json({
      success: true,
      data: {
        occupancy: {
          current: occupancy,
          // Yesterday's booking-based occupancy; null when the hotel has no rooms.
          previous: previousOccupancy,
          trend: previousOccupancy == null ? null : occupancy >= previousOccupancy ? "up" : "down",
          rooms: {
            occupied: roomStatusMap.occupied || 0,
            available: roomStatusMap.available || 0,
            maintenance: roomStatusMap.maintenance || 0,
            reserved: roomStatusMap.reserved || 0,
          }
        },
        period: { key: reportPeriodKey(req.query.period), start, end },
        checkIns: { today: expectedArrivals, completed: arrived, pending: Math.max(0, expectedArrivals - arrived - noShows), noShow: noShows },
        checkOuts: { today: expectedDepartures, completed: checkedOut, pending: departures["Checked-In"] || 0, lateCheckout: lateCheckouts },
        guestActivity: { currentGuests, vipGuests, newArrivals: arrived, departures: checkedOut },
        housekeeping: {
          clean: (hkMap.clean || 0) + (hkMap.inspected || 0),
          dirty: hkMap["needs-cleaning"] || 0,
          inProgress: hkMap["in-progress"] || 0,
          inspected: hkMap.inspected || 0,
        },
        roomStatus: roomTypeCounts.map((r) => ({ type: r._id, total: r.total, occupied: r.occupied })),
        recentActivity: activity.map((a) => ({
          id: a._id,
          type: a.action,
          description: a.description,
          time: getRelativeTime(a.createdAt),
          icon: a.icon,
          color: a.color,
        })),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

function getRelativeTime(date) {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (seconds < 60) return "Just now";
  const ago = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return ago(Math.floor(seconds / 3600), "hour");
  return ago(Math.floor(seconds / 86400), "day");
}

/* ═══════════════════════════════════════
   ACTIVITY LOG
   ═══════════════════════════════════════ */

export const getActivityLog = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    const limit = clampInt(req.query.limit, 20, 1, MAX_PAGE_SIZE);

    const logs = await ActivityLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    res.json({
      success: true,
      data: logs.map((l) => ({
        _id: l._id,
        text: l.description,
        time: getRelativeTime(l.createdAt),
        icon: l.icon || "CheckCircle",
        color: l.color || "#6366f1",
        live: (Date.now() - new Date(l.createdAt).getTime()) < 300000,
        createdAt: l.createdAt,
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   ROOM STATUS CHANGE
   ═══════════════════════════════════════ */

export const updateRoomStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};
    const { userId, userName } = getCtx(req);

    if (!ROOM_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: `Status must be one of: ${ROOM_STATUSES.join(", ")}` });
    }
    const current = await findScoped(Room, req, id);
    if (!current) return notFound(res, "Room");

    // A room with a guest in it stays occupied (maintenance is still allowed)
    // until the guest is checked out.
    if (!["occupied", "maintenance"].includes(status)) {
      const inHouse = await Booking.exists({ room: current._id, status: "Checked-In" });
      if (inHouse) {
        return res.status(409).json({ success: false, message: `Room ${current.roomNumber} has a checked-in guest. Check the guest out first.` });
      }
    }

    const update = { status };
    if (status === "available") update.lastCleaned = new Date();
    const room = await Room.findOneAndUpdate({ _id: current._id }, update, { new: true, runValidators: true });
    if (!room) return notFound(res, "Room");

    await logActivity({
      hotel: room.hotel,
      company: room.company,
      entityType: "room",
      entityId: room.roomNumber,
      action: "status-change",
      description: `Room ${room.roomNumber} moved to <strong>${status}</strong>`,
      icon: "Sparkles",
      color: "#f59e0b",
      actor: userId,
      actorName: userName,
    });

    emitToHotel(room.hotel.toString(), "room-update", { roomId: room._id, status });
    // Keep the housekeeping card in line ("available" = staff say it is ready).
    await syncRoomCards({ roomIds: [room._id], roomMarkedReady: status === "available", actorName: userName, timezone: getCtx(req).timezone })
      .catch(() => { /* the next board read repairs it */ });

    res.json({ success: true, data: room });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   GUEST STATUS MANAGEMENT
   Receptionists can mark guests as inactive or blacklisted,
   but NEVER delete them — preserves financial and legal records.
   ═══════════════════════════════════════ */

export const updateGuestStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;
    const { userId, userName } = getCtx(req);

    if (typeof isActive !== "boolean") {
      return res.status(400).json({ success: false, message: "isActive (boolean) is required" });
    }

    const guest = await findScoped(Guest, req, id);
    if (!guest) return notFound(res, "Guest");

    guest.isActive = isActive;
    if (!isActive) {
      guest.deactivatedAt = new Date();
      guest.deactivatedBy = userId;
    } else {
      guest.deactivatedAt = null;
      guest.deactivatedBy = null;
    }
    await guest.save();

    await logActivity({
      hotel: guest.hotel,
      company: guest.company,
      entityType: "guest",
      entityId: guest.guestId,
      action: isActive ? "reactivated" : "deactivated",
      description: `Guest <strong>${guest.fullName}</strong> (${guest.guestId}) marked as <strong>${isActive ? "Active" : "Inactive"}</strong> by ${userName}`,
      icon: isActive ? "UserCheck" : "UserX",
      color: isActive ? "#10b981" : "#ef4444",
      actor: userId,
      actorName: userName,
    });

    res.json({
      success: true,
      message: `Guest ${isActive ? "reactivated" : "deactivated"} successfully`,
      data: { _id: guest._id, guestId: guest.guestId, fullName: guest.fullName, isActive: guest.isActive },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const flagGuestBlacklist = async (req, res) => {
  try {
    const { id } = req.params;
    const { blacklisted, reason } = req.body;
    const { userId, userName } = getCtx(req);

    if (typeof blacklisted !== "boolean") {
      return res.status(400).json({ success: false, message: "blacklisted (boolean) is required" });
    }
    if (reason !== undefined && (typeof reason !== "string" || reason.length > 500)) {
      return res.status(400).json({ success: false, message: "Reason must be text of at most 500 characters." });
    }

    const guest = await findScoped(Guest, req, id);
    if (!guest) return notFound(res, "Guest");

    guest.blacklisted = blacklisted;
    guest.blacklistReason = blacklisted ? (reason || "").trim() : "";
    guest.blacklistedAt = blacklisted ? new Date() : null;
    guest.blacklistedBy = blacklisted ? userId : null;
    await guest.save();

    await logActivity({
      hotel: guest.hotel,
      company: guest.company,
      entityType: "guest",
      entityId: guest.guestId,
      action: blacklisted ? "blacklisted" : "un-blacklisted",
      description: `Guest <strong>${guest.fullName}</strong> (${guest.guestId}) ${blacklisted ? "flagged on blacklist" : "removed from blacklist"} by ${userName}${blacklisted && reason ? `. Reason: ${reason}` : ""}`,
      icon: blacklisted ? "ShieldAlert" : "ShieldCheck",
      color: blacklisted ? "#dc2626" : "#10b981",
      actor: userId,
      actorName: userName,
    });

    res.json({
      success: true,
      message: `Guest ${blacklisted ? "blacklisted" : "removed from blacklist"} successfully`,
      data: { _id: guest._id, guestId: guest.guestId, fullName: guest.fullName, blacklisted: guest.blacklisted, blacklistReason: guest.blacklistReason },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   STAFF ISSUE NOTIFICATION
   Receptionists CANNOT delete/deactivate staff.
   Instead they can notify a manager about a staff issue.
   ═══════════════════════════════════════ */

export const notifyManagerAboutStaff = async (req, res) => {
  try {
    const { staffId } = req.params;
    const { reason } = req.body || {};
    const urgency = req.body?.urgency === "high" ? "high" : "normal";
    const { userId, userName, company, filter: hotelFilter } = getCtx(req);

    if (typeof reason !== "string" || !reason.trim()) {
      return res.status(400).json({ success: false, message: "Reason is required" });
    }
    if (reason.length > 1000) {
      return res.status(400).json({ success: false, message: "Reason is limited to 1000 characters." });
    }

    // Only staff of the caller's company working at one of the caller's hotels can be reported.
    const staffMember = isId(staffId)
      ? await User.findOne({ _id: staffId, company, assignedProperties: hotelFilter.hotel }).populate("role", "name").lean()
      : null;
    if (!staffMember) return res.status(404).json({ success: false, message: "Staff member not found" });
    // Log against a hotel the reported member actually works at.
    const hotel = (staffMember.assignedProperties || []).map(String).find((h) => inScope(req, h));

    const staffName = staffMember.fullname || staffMember.username || "Unknown";
    const staffRole = staffMember.companyRole || staffMember.role?.name || "staff";

    // Log this as an activity so managers see it in the activity feed
    await logActivity({
      hotel,
      company,
      entityType: "staff-report",
      entityId: staffId,
      action: "staff-issue-reported",
      description: `⚠️ <strong>${userName}</strong> reported an issue with <strong>${staffName}</strong> (${staffRole}): "${reason.trim()}"`,
      icon: "AlertTriangle",
      color: urgency === "high" ? "#dc2626" : "#f59e0b",
      actor: userId,
      actorName: userName,
    });

    // Emit real-time notification to managers in the hotel
    if (hotel) {
      emitToHotel(hotel.toString(), "staff-issue-reported", {
        reportedBy: userName,
        staffName,
        staffRole,
        reason,
        urgency,
        timestamp: new Date(),
      });
    }

    res.json({
      success: true,
      message: `Issue reported to management about ${staffName}. Managers have been notified.`,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   PAYMENT SETTLEMENT WORKFLOW
   ═══════════════════════════════════════ */

export const capturePayment = async (req, res) => {
  try {
    const { bookingId, method, reference, notes } = req.body;
    const amount = Number(req.body?.amount);
    const { userId, userName } = getCtx(req);

    if (!bookingId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: "bookingId and positive amount are required" });
    }

    const booking = await findScoped(Booking, req, bookingId);
    if (!booking) return notFound(res, "Booking");
    if (["Cancelled", "No-Show"].includes(booking.status)) {
      return res.status(409).json({ success: false, message: `Payments can't be recorded on a ${booking.status.toLowerCase()} booking.` });
    }

    const txn = await PaymentTransaction.create({
      hotel: booking.hotel, company: booking.company,
      booking: booking._id, guest: booking.guest,
      type: "capture", amount, method: method || "cash",
      reference, notes, status: "captured",
      processedBy: userId, processedByName: userName,
    });

    // Update booking payment status
    const totalPaid = await PaymentTransaction.aggregate([
      { $match: { booking: booking._id, type: "capture", status: { $in: ["captured", "settled"] } } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]);
    const paidAmount = totalPaid[0]?.total || 0;
    booking.paymentStatus = paidAmount >= booking.totalAmount ? "paid" : "partial";
    await booking.save();

    await logActivity({
      hotel: booking.hotel, company: booking.company,
      entityType: "payment", entityId: txn.transactionId,
      action: "payment-captured",
      description: `Payment of <strong>${amount}</strong> captured for booking ${booking.bookingId || booking._id}`,
      icon: "CreditCard", color: "#10b981", actor: userId, actorName: userName,
    });

    emitToHotel(booking.hotel.toString(), "payment-update", { type: "capture", txn, booking });
    res.json({ success: true, message: "Payment captured", data: txn });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const refundPayment = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const { userId, userName } = getCtx(req);

    const txn = await findScoped(PaymentTransaction, req, id);
    if (!txn) return notFound(res, "Transaction");
    if (!["captured", "settled"].includes(txn.status)) {
      return res.status(400).json({ success: false, message: `Cannot refund a transaction in '${txn.status}' status` });
    }

    txn.status = "refund-requested";
    txn.refundReason = reason || "";
    await txn.save();

    await logActivity({
      hotel: txn.hotel, company: txn.company,
      entityType: "payment", entityId: txn.transactionId,
      action: "refund-requested",
      description: `Refund requested for <strong>${txn.transactionId}</strong> (${txn.amount})${reason ? `: ${reason}` : ""}`,
      icon: "RotateCcw", color: "#f59e0b", actor: userId, actorName: userName,
    });

    res.json({ success: true, message: "Refund requested", data: txn });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const disputePayment = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const { userId, userName } = getCtx(req);

    const txn = await findScoped(PaymentTransaction, req, id);
    if (!txn) return notFound(res, "Transaction");
    if (!["captured", "settled"].includes(txn.status)) {
      return res.status(400).json({ success: false, message: `Cannot dispute a transaction in '${txn.status}' status` });
    }

    txn.status = "disputed";
    txn.disputeReason = reason || "";
    await txn.save();

    await logActivity({
      hotel: txn.hotel, company: txn.company,
      entityType: "payment", entityId: txn.transactionId,
      action: "payment-disputed",
      description: `Payment <strong>${txn.transactionId}</strong> disputed${reason ? `: ${reason}` : ""}`,
      icon: "AlertCircle", color: "#dc2626", actor: userId, actorName: userName,
    });

    res.json({ success: true, message: "Payment disputed", data: txn });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getBookingPayments = async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!(await findScoped(Booking, req, bookingId))) return notFound(res, "Booking");
    const txns = await PaymentTransaction.find({ booking: bookingId, ...scopeFilter(req) })
      .sort({ createdAt: -1 }).lean();

    const summary = {
      totalCaptured: txns.filter(t => ["captured", "settled"].includes(t.status)).reduce((s, t) => s + t.amount, 0),
      totalRefunded: txns.filter(t => t.status === "refunded").reduce((s, t) => s + t.amount, 0),
      pendingRefunds: txns.filter(t => t.status === "refund-requested").reduce((s, t) => s + t.amount, 0),
      disputes: txns.filter(t => t.status === "disputed").length,
    };

    res.json({ success: true, data: txns, summary });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   OFFLINE OPERATION QUEUE
   ═══════════════════════════════════════ */

export const enqueueOperation = async (req, res) => {
  try {
    const { operationType, payload, priority, clientTimestamp, idempotencyKey } = req.body;
    const { hotel, company, userId, userName } = getCtx(req);

    if (!operationType || !payload) {
      return res.status(400).json({ success: false, message: "operationType and payload are required" });
    }
    if (!hotel) return res.status(400).json({ success: false, message: "Select a hotel first." });

    // Idempotency: if same key exists, return existing op
    if (idempotencyKey) {
      const existing = await OperationQueue.findOne({ idempotencyKey: String(idempotencyKey), hotel });
      if (existing) return res.json({ success: true, message: "Operation already queued", data: existing });
    }

    const op = await OperationQueue.create({
      hotel, company, operationType, payload,
      priority: priority || "normal",
      clientTimestamp: clientTimestamp ? new Date(clientTimestamp) : new Date(),
      idempotencyKey,
      queuedBy: userId, queuedByName: userName,
    });

    await logActivity({
      hotel, company,
      entityType: "queue", entityId: op.operationId,
      action: "operation-queued",
      description: `Offline operation <strong>${op.operationId}</strong> (${operationType}) queued by ${userName}`,
      icon: "CloudOff", color: "#6366f1", actor: userId, actorName: userName,
    });

    res.status(201).json({ success: true, message: "Operation queued", data: op });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const syncOperations = async (req, res) => {
  try {
    const { filter: hotelFilter, userId, userName } = getCtx(req);
    const filter = { ...hotelFilter, status: "queued" };

    const ops = await OperationQueue.find(filter)
      .sort({ priority: -1, createdAt: 1 })
      .limit(20);

    const results = [];
    for (const op of ops) {
      op.status = "processing";
      op.attempts += 1;
      op.lastAttemptAt = new Date();
      await op.save();

      try {
        // Process based on type (simplified — real impl would call the actual handler)
        let result;
        switch (op.operationType) {
          case "check-in": {
            // The queued op's own hotel bounds which booking it may touch.
            const booking = isId(op.payload?.bookingId) ? await Booking.findOne({ _id: op.payload.bookingId, hotel: op.hotel }) : null;
            if (booking && CHECKIN_FROM.includes(booking.status)) {
              booking.status = "Checked-In";
              await booking.save();
              if (booking.room) await Room.findByIdAndUpdate(booking.room, { status: "occupied" });
              if (booking.user) {
                emitToUser(booking.user.toString(), "stay-status-changed", {
                  bookingId: String(booking._id),
                  status: "Checked-In",
                });
              }
              await notifyGuestBooking(booking._id, { outcome: "checked_in" });
              result = { bookingId: booking._id, status: "Checked-In" };
            } else {
              result = { skipped: true, reason: booking ? `Booking is ${booking.status}` : "Booking not found" };
            }
            break;
          }
          case "check-out": {
            const booking = isId(op.payload?.bookingId) ? await Booking.findOne({ _id: op.payload.bookingId, hotel: op.hotel }) : null;
            const blocked = booking && booking.status === "Checked-In"
              ? await assertCheckoutAllowed({ booking, user: req.user }).then(() => null, (e) => (e.isOperational ? e.message : Promise.reject(e)))
              : null;
            if (blocked) {
              result = { skipped: true, reason: blocked };
            } else if (booking && booking.status === "Checked-In") {
              booking.status = "Checked-Out";
              await booking.save();
              if (booking.room) {
                await Room.findByIdAndUpdate(booking.room, { status: "cleaning" });
                syncRoomCardsSoon({ roomIds: [booking.room], reason: "checkout" });
              }
              result = { bookingId: booking._id, status: "Checked-Out" };
            } else {
              result = { skipped: true, reason: booking ? `Booking is ${booking.status}` : "Booking not found" };
            }
            break;
          }
          default:
            result = { message: "Operation type processed generically" };
        }

        op.status = "completed";
        op.result = result;
        op.completedAt = new Date();
        op.processedBy = userId;
        op.processedByName = userName;
        await op.save();
        results.push({ operationId: op.operationId, status: "completed", result });
      } catch (opErr) {
        op.status = op.attempts >= op.maxAttempts ? "failed" : "queued";
        op.errorLog.push({ attempt: op.attempts, error: opErr.message, at: new Date() });
        // Exponential backoff for next retry
        if (op.status === "queued") {
          op.nextRetryAt = new Date(Date.now() + Math.pow(2, op.attempts) * 1000);
        }
        await op.save();
        results.push({ operationId: op.operationId, status: op.status, error: opErr.message });
      }
    }

    res.json({ success: true, processed: results.length, results });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getPendingOperations = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    const { status = "queued" } = req.query;
    if (status !== "all") filter.status = String(status);

    const ops = await OperationQueue.find(filter)
      .sort({ priority: -1, createdAt: -1 })
      .limit(100).lean();

    res.json({ success: true, data: ops, count: ops.length });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ═══════════════════════════════════════
   SHIFT HANDOVER WORKFLOW
   ═══════════════════════════════════════ */

export const closeShift = async (req, res) => {
  try {
    const { shiftType, shiftStart, notes, pendingTasks, unresolvedIncidents, cashDrawer } = req.body;
    const { hotel, company, userId, userName } = getCtx(req);

    if (!shiftType) return res.status(400).json({ success: false, message: "shiftType is required" });
    if (!hotel) return res.status(400).json({ success: false, message: "Select a hotel first." });

    const parsedStart = shiftStart ? new Date(shiftStart) : null;
    const start = parsedStart && !Number.isNaN(parsedStart.getTime()) ? parsedStart : new Date(Date.now() - 8 * 60 * 60 * 1000);
    const end = new Date();

    // Auto-aggregate stats for this shift window
    const bookingFilter = scopeFilter(req);
    const [checkIns, checkOuts, paymentTxns, guestReqs, hkTasks] = await Promise.all([
      Booking.countDocuments({ ...bookingFilter, status: "Checked-In", updatedAt: { $gte: start, $lte: end } }),
      Booking.countDocuments({ ...bookingFilter, status: "Checked-Out", updatedAt: { $gte: start, $lte: end } }),
      PaymentTransaction.aggregate([
        { $match: { ...bookingFilter, status: "captured", createdAt: { $gte: start, $lte: end } } },
        { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
      ]),
      GuestRequest.countDocuments({ ...bookingFilter, status: "resolved", updatedAt: { $gte: start, $lte: end } }),
      HousekeepingTask.countDocuments({ ...bookingFilter, status: { $in: ["clean", "inspected"] }, updatedAt: { $gte: start, $lte: end } }),
    ]);

    const handover = await ShiftHandover.create({
      hotel, company,
      closedBy: userId, closedByName: userName,
      shiftStart: start, shiftEnd: end, shiftType,
      stats: {
        checkInsProcessed: checkIns,
        checkOutsProcessed: checkOuts,
        paymentsCollected: paymentTxns[0]?.total || 0,
        paymentTransactions: paymentTxns[0]?.count || 0,
        guestRequestsHandled: guestReqs,
        housekeepingCompleted: hkTasks,
      },
      notes: notes || "",
      pendingTasks: pendingTasks || [],
      unresolvedIncidents: unresolvedIncidents || [],
      cashDrawer: cashDrawer || {},
      status: "closed",
    });

    await logActivity({
      hotel, company,
      entityType: "shift", entityId: handover.shiftId,
      action: "shift-closed",
      description: `<strong>${userName}</strong> closed ${shiftType} shift (${handover.shiftId})`,
      icon: "ClipboardList", color: "#8b5cf6", actor: userId, actorName: userName,
      metadata: { shiftId: handover.shiftId, stats: handover.stats },
    });

    emitToHotel(hotel?.toString(), "shift-closed", { shiftId: handover.shiftId, closedBy: userName, shiftType });

    res.status(201).json({ success: true, message: "Shift closed successfully", data: handover });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getCurrentShiftSummary = async (req, res) => {
  try {
    const { filter: bookingFilter } = getCtx(req);

    // Approximate shift start: beginning of last 8-hour window
    const shiftStart = new Date(Date.now() - 8 * 60 * 60 * 1000);

    const [checkIns, checkOuts, paymentTxns, pendingRequests, pendingOps] = await Promise.all([
      Booking.countDocuments({ ...bookingFilter, status: "Checked-In", updatedAt: { $gte: shiftStart } }),
      Booking.countDocuments({ ...bookingFilter, status: "Checked-Out", updatedAt: { $gte: shiftStart } }),
      PaymentTransaction.aggregate([
        { $match: { ...bookingFilter, status: "captured", createdAt: { $gte: shiftStart } } },
        { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
      ]),
      GuestRequest.countDocuments({ ...bookingFilter, status: { $in: ["open", "assigned"] } }),
      OperationQueue.countDocuments({ ...bookingFilter, status: "queued" }),
    ]);

    res.json({
      success: true,
      data: {
        shiftStart,
        checkInsProcessed: checkIns,
        checkOutsProcessed: checkOuts,
        paymentsCollected: paymentTxns[0]?.total || 0,
        paymentTransactions: paymentTxns[0]?.count || 0,
        pendingGuestRequests: pendingRequests,
        pendingQueuedOperations: pendingOps,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getShiftHistory = async (req, res) => {
  try {
    const { filter } = getCtx(req);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 20, 1, MAX_PAGE_SIZE);

    const skip = (page - 1) * limit;
    const [shifts, total] = await Promise.all([
      ShiftHandover.find(filter).sort({ shiftEnd: -1 }).skip(skip).limit(limit).lean(),
      ShiftHandover.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: shifts,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getShiftById = async (req, res) => {
  try {
    if (!isId(req.params.id)) return notFound(res, "Shift record");
    const shift = await ShiftHandover.findOne({ _id: req.params.id, ...scopeFilter(req) })
      .populate("closedBy", "fullname profilePicture")
      .populate("acknowledgedBy", "fullname profilePicture")
      .lean();
    if (!shift) return res.status(404).json({ success: false, message: "Shift record not found" });
    res.json({ success: true, data: shift });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const acknowledgeShift = async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, userName } = getCtx(req);

    const shift = await findScoped(ShiftHandover, req, id);
    if (!shift) return notFound(res, "Shift record");
    if (shift.status === "acknowledged") {
      return res.status(409).json({ success: false, message: "Shift already acknowledged" });
    }

    shift.acknowledgedBy = userId;
    shift.acknowledgedByName = userName;
    shift.acknowledgedAt = new Date();
    shift.status = "acknowledged";
    await shift.save();

    await logActivity({
      hotel: shift.hotel, company: shift.company,
      entityType: "shift", entityId: shift.shiftId,
      action: "shift-acknowledged",
      description: `<strong>${userName}</strong> acknowledged shift handover ${shift.shiftId}`,
      icon: "CheckCircle", color: "#10b981", actor: userId, actorName: userName,
    });

    res.json({ success: true, message: "Shift acknowledged", data: shift });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
