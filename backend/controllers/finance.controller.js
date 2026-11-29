import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { Payout } from "../models/payout.model.js";
import { Refund } from "../models/refund.model.js";
import { Commission } from "../models/commission.model.js";
import { Hotel } from "../models/hotel.schema.js";
import { HotelBill } from "../models/hotelBill.schema.js";
import { MembershipPurchase } from "../models/membershipPurchase.schema.js";
import { logAudit } from "../middleware/auditLogger.js";
import { resolveFinanceDateRange, nepalDayKey } from "../utils/financeDateRange.js";
import { parsePaging } from "../utils/searchQuery.js";
import {
  isObjectId,
  toPaisa,
  fromPaisa,
  sumPaisa,
  commissionPricer,
  getCommissionRate,
  isCollectedByStayHaven,
  STAYHAVEN_SOURCES,
  COMMISSION_BOOKING_FIELDS,
  parseDate,
  csvCell,
} from "../services/platformFinance.js";

const REVENUE_STATUSES = ["Confirmed", "Checked-In", "Checked-Out"];
const badRequest = (res, message) => res.status(400).json({ success: false, message });
// 5xx responses keep the generic message; the detail goes to the server log.
const serverError = (res, message, error) => {
  console.error(`[finance] ${message}:`, error?.message);
  return res.status(500).json({ success: false, message });
};
const paidRevenueMatch = (startDate, endDate) => ({
  createdAt: { $gte: startDate, $lte: endDate },
  status: { $in: REVENUE_STATUSES },
  paymentStatus: "paid",
});
// Bookings made through StayHaven (website / app). Walk-ins and bookings a
// hotel enters itself are the hotel's own business: no commission, so they
// are left out of the platform figures (old bookings without a source were web).
const platformMatch = (startDate, endDate) => ({
  ...paidRevenueMatch(startDate, endDate),
  $or: [{ bookingSource: { $in: STAYHAVEN_SOURCES } }, { bookingSource: { $exists: false } }, { bookingSource: null }],
});

// What each booking source is called on screen, and whether StayHaven earns on it.
const CHANNELS = {
  web: { label: "StayHaven website", platform: true },
  mobile: { label: "StayHaven app", platform: true },
  admin: { label: "Entered by the hotel", platform: false },
  "Walk-in": { label: "Walk-in", platform: false },
  Website: { label: "Hotel's own website", platform: false },
  api: { label: "Partner API", platform: false },
  Agoda: { label: "Agoda", platform: false },
  "Booking.com": { label: "Booking.com", platform: false },
  Expedia: { label: "Expedia", platform: false },
};
const OPEN_BILL_STATUSES = ["due", "payment_submitted"];

export const getFinanceOverview = async (req, res) => {
  try {
    const { startDate, endDate } = resolveFinanceDateRange(req.query);
    const now = new Date();

    const [pendingPayouts, outstandingRefunds, failedPayments, bookings, pricer, openBills, memberships] = await Promise.all([
      Payout.find({ status: { $in: ["pending", "scheduled", "processing"] } }).select("netPayout").lean(),
      Refund.find({ status: { $in: ["requested", "under_review", "approved"] }, payer: { $ne: "hotel" } }).select("amount").lean(),
      PaymentTransaction.find({ createdAt: { $gte: startDate, $lte: endDate }, status: "failed" }).select("amount").lean(),
      Booking.find(platformMatch(startDate, endDate)).select(COMMISSION_BOOKING_FIELDS).lean(),
      commissionPricer(endDate),
      HotelBill.find({ status: { $in: OPEN_BILL_STATUSES } }).select("totalPaisa status dueAt").lean(),
      MembershipPurchase.find({ paidAt: { $gte: startDate, $lte: endDate }, status: { $in: ["active", "superseded", "expired", "cancelled"] } }).select("pricePaisa").lean(),
    ]);
    const split = pricer.totalsRupees(bookings);
    const owedPaisa = openBills.reduce((sum, b) => sum + (b.totalPaisa || 0), 0);

    res.json({
      success: true,
      data: {
        kpis: {
          // StayHaven's bills to hotels (commission + listing fee + VAT) not paid yet.
          owedByHotels: {
            amount: fromPaisa(owedPaisa),
            count: openBills.length,
            overdue: openBills.filter((b) => b.status === "due" && b.dueAt && new Date(b.dueAt) < now).length,
            awaitingCheck: openBills.filter((b) => b.status === "payment_submitted").length,
          },
          membershipSales: {
            amount: fromPaisa(memberships.reduce((sum, m) => sum + (m.pricePaisa || 0), 0)),
            count: memberships.length,
          },
          // Money StayHaven itself received for a hotel (older online payments).
          pendingPayouts: {
            count: pendingPayouts.length,
            amount: fromPaisa(sumPaisa(pendingPayouts, (p) => p.netPayout)),
          },
          outstandingRefunds: {
            count: outstandingRefunds.length,
            amount: fromPaisa(sumPaisa(outstandingRefunds, (r) => r.amount)),
          },
          failedPayments: {
            count: failedPayments.length,
            amount: fromPaisa(sumPaisa(failedPayments, (t) => t.amount)),
          },
          taxesCollected: split.taxes,
        },
        // Where the money from bookings made through StayHaven goes.
        waterfall: {
          bookings: bookings.length,
          grossRevenue: split.gross,
          platformCommission: split.commission,
          taxes: split.taxes,
          netHotelPayout: split.net,
        },
        commissionRate: pricer.rate,
        currency: "NPR",
      },
    });
  } catch (error) {
    serverError(res, "Failed to fetch finance overview", error);
  }
};

export const getRevenueSummary = async (req, res) => {
  try {
    const { startDate, endDate, dayKeys } = resolveFinanceDateRange(req.query);

    const [bookings, pricer] = await Promise.all([
      Booking.find(platformMatch(startDate, endDate)).select(`${COMMISSION_BOOKING_FIELDS} createdAt`).lean(),
      commissionPricer(endDate),
    ]);
    const split = pricer.totalsRupees(bookings);

    // One entry per Nepal day of the period, quiet days included.
    const byDay = new Map(dayKeys.map((key) => [key, { revenue: 0, commission: 0, bookings: 0 }]));
    for (const booking of bookings) {
      const day = byDay.get(nepalDayKey(booking.createdAt));
      if (!day) continue;
      const line = pricer.line(booking);
      day.revenue += line.grossPaisa;
      day.commission += line.commissionPaisa;
      day.bookings += 1;
    }

    res.json({
      success: true,
      data: {
        summary: {
          totalRevenue: split.gross,
          platformCommission: split.commission,
          hotelsPayouts: split.net,
          taxes: split.taxes,
          totalBookings: bookings.length,
          commissionRate: pricer.rate,
          currency: "NPR",
        },
        byDay: [...byDay].map(([date, d]) => ({ date, revenue: fromPaisa(d.revenue), commission: fromPaisa(d.commission), bookings: d.bookings })),
      },
    });
  } catch (error) {
    serverError(res, "Failed to fetch revenue summary", error);
  }
};

export const getRevenueByHotel = async (req, res) => {
  try {
    const { hotelId, sortBy = "revenue" } = req.query;
    const { startDate, endDate } = resolveFinanceDateRange(req.query);
    const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 10, maxLimit: 100 });

    const matchStage = platformMatch(startDate, endDate);
    if (hotelId) {
      if (!isObjectId(hotelId)) return badRequest(res, "Invalid hotel id");
      matchStage.hotel = new mongoose.Types.ObjectId(hotelId);
    }

    const [aggregation, total, pricer] = await Promise.all([
      Booking.aggregate([
        { $match: matchStage },
        {
          $group: {
            _id: "$hotel",
            bookingCount: { $sum: 1 },
            grossPaisa: { $sum: { $round: [{ $multiply: ["$totalAmount", 100] }, 0] } },
          },
        },
        { $lookup: { from: "hotels", localField: "_id", foreignField: "_id", as: "hotelInfo" } },
        { $unwind: "$hotelInfo" },
        { $project: { hotelId: "$_id", hotelName: "$hotelInfo.name", bookingCount: 1, grossPaisa: 1 } },
        { $sort: sortBy === "revenue" ? { grossPaisa: -1, _id: 1 } : { bookingCount: -1, _id: 1 } },
        { $skip: skip },
        { $limit: limit },
      ]),
      Booking.aggregate([{ $match: matchStage }, { $group: { _id: "$hotel" } }, { $count: "total" }]),
      commissionPricer(endDate),
    ]);
    const pageBookings = aggregation.length
      ? await Booking.find({ ...matchStage, hotel: { $in: aggregation.map((a) => a._id) } }).select(COMMISSION_BOOKING_FIELDS).lean()
      : [];
    const byHotel = new Map();
    for (const b of pageBookings) {
      const key = String(b.hotel);
      if (!byHotel.has(key)) byHotel.set(key, []);
      byHotel.get(key).push(b);
    }

    res.json({
      success: true,
      data: aggregation.map(({ grossPaisa: _grossPaisa, ...item }) => {
        const list = byHotel.get(String(item._id)) || [];
        const split = pricer.totals(list);
        return {
          ...item,
          grossRevenue: fromPaisa(split.gross),
          commission: fromPaisa(split.commission),
          commissionRate: pricer.rateFor(item._id),
          taxes: fromPaisa(split.taxes),
          netPayout: fromPaisa(split.net),
          // Who holds the guests' money: the hotel (paid directly) or StayHaven (older online payments).
          collectedByStayHaven: fromPaisa(sumPaisa(list.filter(isCollectedByStayHaven), (b) => b.totalAmount)),
          avgBookingValue: fromPaisa(Math.round(split.gross / item.bookingCount)),
        };
      }),
      total: total[0]?.total || 0,
      page,
      limit,
    });
  } catch (error) {
    serverError(res, "Failed to fetch revenue by hotel", error);
  }
};

export const getRevenueBreakdown = async (req, res) => {
  try {
    const { groupBy = "channel" } = req.query;
    const { startDate, endDate } = resolveFinanceDateRange(req.query);

    const matchStage = paidRevenueMatch(startDate, endDate);

    let groupField = "$hotel";
    let lookupCollection = "hotels";
    let lookupField = "name";

    if (groupBy === "channel") {
      groupField = { $ifNull: ["$bookingSource", "web"] };
      lookupCollection = null;
    } else if (groupBy === "roomType") {
      groupField = "$room";
      lookupCollection = "rooms";
      lookupField = "type";
    }

    const aggregation = await Booking.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: groupField,
          count: { $sum: 1 },
          paisa: { $sum: { $round: [{ $multiply: ["$totalAmount", 100] }, 0] } },
        },
      },
      ...(lookupCollection
        ? [
            { $lookup: { from: lookupCollection, localField: "_id", foreignField: "_id", as: "info" } },
            { $unwind: { path: "$info", preserveNullAndEmptyArrays: true } },
          ]
        : []),
      { $sort: { paisa: -1 } },
    ]);

    const totalPaisa = aggregation.reduce((sum, item) => sum + item.paisa, 0);

    const breakdown = aggregation.map((item) => {
      const channel = groupBy === "channel" ? CHANNELS[item._id] : null;
      return {
        key: groupBy === "channel" ? item._id : String(item._id),
        label: lookupCollection ? item.info?.[lookupField] || "Unknown" : channel?.label || item._id,
        // Only website / app bookings earn StayHaven a commission.
        earnsCommission: groupBy === "channel" ? Boolean(channel?.platform) : undefined,
        count: item.count,
        revenue: fromPaisa(item.paisa),
        percentage: totalPaisa > 0 ? parseFloat(((item.paisa / totalPaisa) * 100).toFixed(1)) : 0,
      };
    });

    res.json({ success: true, data: breakdown });
  } catch (error) {
    serverError(res, "Failed to fetch revenue breakdown", error);
  }
};

export const getPaymentMethodMix = async (req, res) => {
  try {
    const { startDate, endDate } = resolveFinanceDateRange(req.query);

    const transactions = await PaymentTransaction.find({
      createdAt: { $gte: startDate, $lte: endDate },
      type: { $in: ["capture", null] },
    })
      .select("method amount status")
      .lean();

    const methods = {};
    transactions.forEach((txn) => {
      const method = txn.method || "cash";
      if (!methods[method]) {
        methods[method] = { method, count: 0, amount: 0, successCount: 0, failedCount: 0, failedAmount: 0 };
      }
      methods[method].count++;

      if (txn.status === "captured" || txn.status === "settled") {
        methods[method].successCount++;
        methods[method].amount += toPaisa(txn.amount);
      } else if (txn.status === "failed") {
        methods[method].failedCount++;
        methods[method].failedAmount += toPaisa(txn.amount);
      }
    });

    const result = Object.values(methods)
      .map((m) => ({
        ...m,
        amount: fromPaisa(m.amount),
        failedAmount: fromPaisa(m.failedAmount),
        successRate: m.count > 0 ? parseFloat(((m.successCount / m.count) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    res.json({ success: true, data: result });
  } catch (error) {
    serverError(res, "Failed to fetch payment method mix", error);
  }
};

const PAYOUT_STATUSES = ["pending", "processing", "completed", "failed", "scheduled"];
const REFUND_STATUSES = ["requested", "under_review", "approved", "processed", "rejected", "chargeback"];

// Shared filter parsing for the payout/refund lists. Returns null after
// sending a 400 when an input is malformed.
const buildListQuery = (req, res, statuses, dateField) => {
  const { status, hotelId, dateFrom, dateTo } = req.query;
  const query = {};
  if (status) {
    if (!statuses.includes(status)) return badRequest(res, "Invalid status filter") && null;
    query.status = status;
  }
  if (hotelId) {
    if (!isObjectId(hotelId)) return badRequest(res, "Invalid hotel id") && null;
    query.hotel = hotelId;
  }
  const from = parseDate(dateFrom);
  const to = parseDate(dateTo);
  if (from === undefined || to === undefined) return badRequest(res, "Invalid date filter") && null;
  if (from || to) {
    query[dateField] = {};
    if (from) query[dateField].$gte = from;
    if (to) query[dateField].$lte = to;
  }
  return query;
};

export const getPayouts = async (req, res) => {
  try {
    const query = buildListQuery(req, res, PAYOUT_STATUSES, "createdAt");
    if (!query) return;
    const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 10, maxLimit: 100 });

    const [payouts, total] = await Promise.all([
      Payout.find(query).populate("hotel", "name").sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Payout.countDocuments(query),
    ]);

    res.json({ success: true, data: payouts, total, page, limit });
  } catch (error) {
    serverError(res, "Failed to fetch payouts", error);
  }
};

export const createPayout = async (req, res) => {
  try {
    const { hotelId, periodFrom, periodTo, scheduledFor } = req.body;

    if (!hotelId || !periodFrom || !periodTo) {
      return badRequest(res, "Hotel ID, period from, and period to are required");
    }
    if (!isObjectId(hotelId)) return badRequest(res, "Invalid hotel id");
    const from = parseDate(periodFrom);
    const to = parseDate(periodTo);
    const scheduled = parseDate(scheduledFor);
    if (!from || !to) return badRequest(res, "Invalid payout period dates");
    if (from > to) return badRequest(res, "Period start must be before period end");
    if (scheduled === undefined) return badRequest(res, "Invalid scheduled date");

    // A booking may be paid out only once: reject any period that overlaps an
    // existing (non-failed) payout for the same hotel. Failed payouts are
    // retried through their status (failed -> pending), not re-created.
    const overlapping = await Payout.exists({
      hotel: hotelId,
      status: { $ne: "failed" },
      "period.from": { $lte: to },
      "period.to": { $gte: from },
    });
    if (overlapping) {
      return res.status(409).json({ success: false, message: "A payout already covers part of this period for this hotel" });
    }

    const [checkedOut, pricer] = await Promise.all([
      Booking.find({
        hotel: hotelId,
        checkOut: { $gte: from, $lte: to },
        status: "Checked-Out",
        paymentStatus: "paid",
      })
        .select(COMMISSION_BOOKING_FIELDS)
        .lean(),
      commissionPricer(to),
    ]);
    // A payout hands over only money StayHaven itself received online. Stays the
    // hotel was paid for directly are billed on the monthly StayHaven bill instead.
    const bookings = checkedOut.filter(isCollectedByStayHaven);
    if (!bookings.length) {
      return badRequest(res, "No online-paid stays checked out in this period, so there is nothing to pay out");
    }
    const split = pricer.totalsRupees(bookings);

    const payout = new Payout({
      hotel: hotelId,
      period: { from, to },
      totalBookings: bookings.length,
      grossRevenue: split.gross,
      platformCommission: split.commission,
      taxes: split.taxes,
      netPayout: split.net,
      currency: "NPR",
      status: scheduled ? "scheduled" : "pending",
      scheduledFor: scheduled || null,
      createdBy: req.user._id,
    });

    try {
      await payout.save();
    } catch (error) {
      // Unique (hotel, period) index: a concurrent double-submit lost the race.
      if (error?.code === 11000) {
        return res.status(409).json({ success: false, message: "A payout for this hotel and period already exists" });
      }
      throw error;
    }

    await logAudit(req.user._id, "create_payout", "payout", payout._id, null, payout.toObject(), req);

    res.json({ success: true, message: "Payout created successfully", data: payout });
  } catch (error) {
    serverError(res, "Failed to create payout", error);
  }
};

const PAYOUT_TRANSITIONS = {
  pending: ["processing", "scheduled"],
  scheduled: ["processing"],
  processing: ["completed", "failed"],
  completed: [],
  failed: ["pending"],
};

export const updatePayoutStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, transactionRef, notes } = req.body;

    if (!isObjectId(id)) return badRequest(res, "Invalid payout id");
    if (typeof status !== "string" || !PAYOUT_STATUSES.includes(status)) return badRequest(res, "Invalid payout status");
    if (transactionRef !== undefined && (typeof transactionRef !== "string" || transactionRef.length > 100)) {
      return badRequest(res, "Transaction reference must be a string of at most 100 characters");
    }
    if (notes !== undefined && (typeof notes !== "string" || notes.length > 1000)) {
      return badRequest(res, "Notes must be a string of at most 1000 characters");
    }

    const payout = await Payout.findById(id).lean();
    if (!payout) return res.status(404).json({ success: false, message: "Payout not found" });

    // Someone else already moved it to this status (e.g. two admins clicking
    // "mark paid" together): that is a conflict, not a bad request.
    if (payout.status === status) {
      return res.status(409).json({ success: false, message: `This payout is already ${status}. Refresh to see the latest state.` });
    }
    if (!PAYOUT_TRANSITIONS[payout.status]?.includes(status)) {
      return badRequest(res, `Cannot transition from ${payout.status} to ${status}`);
    }

    const set = { status };
    if (transactionRef) set.transactionRef = transactionRef.trim();
    if (notes) set.notes = notes;
    if (status === "completed") set.processedAt = new Date();

    // Compare-and-set on the status we validated against, so two admins
    // approving / marking paid at the same time can only succeed once.
    const updated = await Payout.findOneAndUpdate({ _id: id, status: payout.status }, { $set: set }, { new: true, runValidators: true });
    if (!updated) {
      return res.status(409).json({ success: false, message: "This payout was updated by someone else. Refresh and try again." });
    }

    await logAudit(req.user._id, "update_payout_status", "payout", updated._id, payout, updated.toObject(), req);

    res.json({ success: true, message: "Payout status updated successfully", data: updated });
  } catch (error) {
    serverError(res, "Failed to update payout status", error);
  }
};

export const getRefunds = async (req, res) => {
  try {
    const query = buildListQuery(req, res, REFUND_STATUSES, "requestedAt");
    if (!query) return;
    const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 10, maxLimit: 100 });

    const [refunds, total] = await Promise.all([
      Refund.find(query)
        .populate("booking", "bookingId")
        .populate("hotel", "name")
        .populate("guest", "fullname email")
        .sort({ requestedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Refund.countDocuments(query),
    ]);

    res.json({ success: true, data: refunds, total, page, limit });
  } catch (error) {
    serverError(res, "Failed to fetch refunds", error);
  }
};

const REFUND_REASONS = Refund.schema.path("reason").enumValues;

export const createRefund = async (req, res) => {
  try {
    const { bookingId, amount, reason, reasonDetail } = req.body;

    if (!bookingId || amount === undefined || !reason) {
      return badRequest(res, "Booking ID, amount, and reason are required");
    }
    if (!isObjectId(bookingId)) return badRequest(res, "Invalid booking id");
    const amountNumber = typeof amount === "number" ? amount : typeof amount === "string" && amount.trim() ? Number(amount) : NaN;
    if (!Number.isFinite(amountNumber) || amountNumber <= 0 || Math.round(amountNumber * 100) !== Number((amountNumber * 100).toFixed(6))) {
      return badRequest(res, "Amount must be a positive number with at most two decimals");
    }
    if (!REFUND_REASONS.includes(reason)) return badRequest(res, "Invalid refund reason");
    if (reasonDetail !== undefined && (typeof reasonDetail !== "string" || reasonDetail.length > 1000)) {
      return badRequest(res, "Reason detail must be at most 1000 characters");
    }

    const booking = await Booking.findById(bookingId);
    if (!booking) return res.status(404).json({ success: false, message: "Booking not found" });

    if (toPaisa(amountNumber) > toPaisa(booking.totalAmount)) {
      return badRequest(res, "Refund amount cannot exceed booking amount");
    }

    const existingRefund = await Refund.findOne({ booking: bookingId, status: { $nin: ["rejected"] } });
    if (existingRefund) {
      return badRequest(res, "A refund request already exists for this booking");
    }

    const refund = new Refund({
      booking: bookingId,
      hotel: booking.hotel,
      guest: booking.user || booking.guest,
      payer: isCollectedByStayHaven(booking) ? "stayhaven" : "hotel",
      amount: fromPaisa(toPaisa(amountNumber)),
      currency: booking.currency || "NPR",
      reason,
      reasonDetail,
      status: "requested",
    });

    await refund.save();

    await logAudit(req.user._id, "create_refund", "refund", refund._id, null, refund.toObject(), req);

    res.json({ success: true, message: "Refund request created successfully", data: refund });
  } catch (error) {
    serverError(res, "Failed to create refund", error);
  }
};

const REFUND_TRANSITIONS = {
  requested: ["under_review", "approved", "rejected"],
  under_review: ["approved", "rejected"],
  approved: ["processed", "rejected"],
  processed: ["chargeback"],
  rejected: [],
  chargeback: [],
};

export const updateRefundStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, rejectionReason, khaltiRefRef } = req.body;

    if (!isObjectId(id)) return badRequest(res, "Invalid refund id");
    if (typeof status !== "string" || !REFUND_STATUSES.includes(status)) return badRequest(res, "Invalid refund status");
    if (rejectionReason !== undefined && (typeof rejectionReason !== "string" || rejectionReason.length > 1000)) {
      return badRequest(res, "Rejection reason must be at most 1000 characters");
    }
    if (khaltiRefRef !== undefined && (typeof khaltiRefRef !== "string" || khaltiRefRef.length > 100)) {
      return badRequest(res, "Gateway reference must be at most 100 characters");
    }

    const refund = await Refund.findById(id).lean();
    if (!refund) return res.status(404).json({ success: false, message: "Refund not found" });

    // The hotel received this money, so the hotel returns it (Billing & Payments).
    if (refund.payer === "hotel" && ["approved", "processed"].includes(status)) {
      return res.status(409).json({ success: false, message: "The hotel received this payment, so the hotel returns it and marks it in its own Billing & Payments." });
    }
    if (!REFUND_TRANSITIONS[refund.status]?.includes(status)) {
      return badRequest(res, `Cannot move a refund from ${refund.status} to ${status}`);
    }

    const set = { status, processedBy: req.user._id, processedAt: new Date() };
    if (rejectionReason) set.rejectionReason = rejectionReason;
    if (khaltiRefRef) set.khaltiRefRef = khaltiRefRef;

    const updated = await Refund.findOneAndUpdate({ _id: id, status: refund.status }, { $set: set }, { new: true, runValidators: true });
    if (!updated) {
      return res.status(409).json({ success: false, message: "This refund was updated by someone else. Refresh and try again." });
    }

    await logAudit(req.user._id, "update_refund_status", "refund", updated._id, refund, updated.toObject(), req);

    res.json({ success: true, message: "Refund status updated successfully", data: updated });
  } catch (error) {
    serverError(res, "Failed to update refund status", error);
  }
};

export const getCommissionRules = async (req, res) => {
  try {
    const now = new Date();
    const [rules, platformRate] = await Promise.all([
      Commission.find({ isActive: true }).populate("hotel", "name").sort({ priority: -1, updatedAt: -1 }).lean(),
      getCommissionRate(),
    ]);
    res.json({
      success: true,
      data: rules.map((r) => ({
        ...r,
        // Only hotel rates are used when bookings are priced; the platform rate
        // lives in System Configuration.
        applies: r.scope === "hotel" && Boolean(r.hotel)
          && (!r.validFrom || new Date(r.validFrom) <= now) && (!r.validUntil || new Date(r.validUntil) >= now),
      })),
      platformRate,
    });
  } catch (error) {
    serverError(res, "Failed to fetch commission rules", error);
  }
};

// A hotel's own rate is the only kind of rule the pricing uses; everything else
// would be a rule that looks active but never changes a bill.
const validateHotelRate = (body, { partial }) => {
  const { scope, hotel, rate, validFrom, validUntil, note } = body;
  if (scope !== undefined && scope !== "hotel") {
    return "Only hotel rates can be set here. Change the rate for every hotel in System Configuration.";
  }
  if (!partial || hotel !== undefined) {
    if (!isObjectId(hotel)) return "Choose a hotel";
  }
  if (!partial || rate !== undefined) {
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 100 || Math.round(rate * 100) !== Number((rate * 100).toFixed(6))) {
      return "Rate must be a number from 0 to 100 with at most two decimals";
    }
  }
  const from = parseDate(validFrom);
  const until = parseDate(validUntil);
  if (from === undefined) return "Invalid start date";
  if (until === undefined) return "Invalid end date";
  if (from && until && from > until) return "The start date must be before the end date";
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 300)) return "Note must be at most 300 characters";
  return null;
};

// Another live rate for the same hotel whose dates overlap (open ends count as forever).
const overlapsExisting = async ({ hotel, validFrom, validUntil, excludeId }) => {
  const open = (field) => [{ [field]: null }, { [field]: { $exists: false } }];
  const and = [];
  if (validUntil) and.push({ $or: [...open("validFrom"), { validFrom: { $lte: validUntil } }] });
  if (validFrom) and.push({ $or: [...open("validUntil"), { validUntil: { $gte: validFrom } }] });
  return Commission.exists({
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    isActive: true,
    scope: "hotel",
    hotel,
    ...(and.length ? { $and: and } : {}),
  });
};

export const createCommissionRule = async (req, res) => {
  try {
    const invalid = validateHotelRate(req.body, { partial: false });
    if (invalid) return badRequest(res, invalid);
    const { hotel, rate, note } = req.body;
    // A new rate starts now unless a later day is chosen: it never reaches back
    // to bookings already made.
    const now = new Date();
    const chosenFrom = parseDate(req.body.validFrom);
    const validFrom = chosenFrom && chosenFrom > now ? chosenFrom : now;
    const validUntil = parseDate(req.body.validUntil) || null;
    if (validUntil && validUntil < validFrom) return badRequest(res, "The end date must be after the rate starts");

    const hotelDoc = await Hotel.findById(hotel).select("name").lean();
    if (!hotelDoc) return res.status(404).json({ success: false, message: "Hotel not found" });

    if (await overlapsExisting({ hotel, validFrom, validUntil })) {
      return res.status(409).json({ success: false, message: `${hotelDoc.name} already has a rate for these dates. Edit that one instead.` });
    }

    const rule = new Commission({
      scope: "hotel",
      hotel,
      rate,
      validFrom,
      validUntil,
      notes: typeof note === "string" ? note.trim() : undefined,
      createdBy: req.user._id,
    });
    await rule.save();

    await logAudit(req.user._id, "create_commission_rule", "commission", rule._id, null, rule.toObject(), req);
    await rule.populate("hotel", "name");

    res.status(201).json({ success: true, message: `${hotelDoc.name} now pays ${rate}% commission`, data: rule });
  } catch (error) {
    serverError(res, "Failed to create commission rule", error);
  }
};

// Editing a rate that has already been charged never rewrites history: a new
// percentage ends the old rate now and starts the new one from now. A rate that
// hasn't started yet is simply changed.
export const updateCommissionRule = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return badRequest(res, "Invalid commission rule id");
    const invalid = validateHotelRate(req.body, { partial: true });
    if (invalid) return badRequest(res, invalid);
    if (req.body.hotel !== undefined) return badRequest(res, "A rate can't move to another hotel. Add a new rate instead.");

    const rule = await Commission.findOne({ _id: id, isActive: true });
    if (!rule) return res.status(404).json({ success: false, message: "Commission rule not found" });
    if (rule.scope !== "hotel" || !rule.hotel) {
      return badRequest(res, "This old rule is not used for pricing. Remove it and add a hotel rate instead.");
    }

    const now = new Date();
    const started = !rule.validFrom || rule.validFrom <= now;
    if (rule.validUntil && rule.validUntil < now) {
      return res.status(409).json({ success: false, message: "This rate has ended. Add a new rate instead." });
    }
    const before = rule.toObject();
    const nextUntil = req.body.validUntil !== undefined ? (parseDate(req.body.validUntil) || null) : rule.validUntil;
    const nextNote = req.body.note !== undefined ? (typeof req.body.note === "string" ? req.body.note.trim() : undefined) : rule.notes;

    if (started) {
      const asked = parseDate(req.body.validFrom);
      if (asked && rule.validFrom && asked.getTime() !== rule.validFrom.getTime()) {
        return badRequest(res, "This rate has already started, so its start date can't change.");
      }
      if (nextUntil && nextUntil < now) return badRequest(res, "To stop this rate today, use End now.");
      const rateChanged = req.body.rate !== undefined && req.body.rate !== rule.rate;
      if (rateChanged) {
        const replacement = new Commission({
          scope: "hotel", hotel: rule.hotel, rate: req.body.rate, validFrom: now, validUntil: nextUntil,
          notes: nextNote, priority: rule.priority, createdBy: req.user._id,
        });
        rule.validUntil = now;
        await rule.save();
        await replacement.save();
        await logAudit(req.user._id, "update_commission_rule", "commission", replacement._id, before, replacement.toObject(), req);
        await replacement.populate("hotel", "name");
        return res.json({ success: true, message: `New rate of ${req.body.rate}% applies from now. Earlier bookings keep ${before.rate}%.`, data: replacement });
      }
      rule.validUntil = nextUntil;
      rule.notes = nextNote;
    } else {
      if (req.body.rate !== undefined) rule.rate = req.body.rate;
      if (req.body.validFrom !== undefined) {
        const from = parseDate(req.body.validFrom);
        rule.validFrom = from && from > now ? from : now;
      }
      rule.validUntil = nextUntil;
      rule.notes = nextNote;
    }
    if (rule.validFrom && rule.validUntil && rule.validFrom > rule.validUntil) return badRequest(res, "The end date must be after the rate starts");

    if (await overlapsExisting({ hotel: rule.hotel, validFrom: rule.validFrom, validUntil: rule.validUntil, excludeId: rule._id })) {
      return res.status(409).json({ success: false, message: "Another rate for this hotel covers some of these dates." });
    }

    await rule.save();
    await logAudit(req.user._id, "update_commission_rule", "commission", rule._id, before, rule.toObject(), req);
    await rule.populate("hotel", "name");

    res.json({ success: true, message: "Commission rate updated", data: rule });
  } catch (error) {
    serverError(res, "Failed to update commission rule", error);
  }
};

// Removing a hotel rate ends it today, so bookings made while it was in force
// keep the rate they were made under. A rate that never took effect (starts
// later) or an old rule the pricing never used is switched off completely.
export const deleteCommissionRule = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return badRequest(res, "Invalid commission rule id");

    const rule = await Commission.findOne({ _id: id, isActive: true });
    if (!rule) return res.status(404).json({ success: false, message: "Commission rule not found" });

    const before = rule.toObject();
    const now = new Date();
    const neverUsed = rule.scope !== "hotel" || !rule.hotel || (rule.validFrom && rule.validFrom > now);
    if (neverUsed) {
      rule.isActive = false;
    } else if (rule.validUntil && rule.validUntil < now) {
      return res.status(409).json({ success: false, message: "This rate has already ended. It stays on record for the bookings made under it." });
    } else {
      rule.validUntil = now;
    }
    await rule.save();

    await logAudit(req.user._id, "delete_commission_rule", "commission", rule._id, before, rule.toObject(), req);

    res.json({ success: true, message: neverUsed ? "Rate removed" : "Rate ended today. New bookings pay the platform rate." });
  } catch (error) {
    serverError(res, "Failed to delete commission rule", error);
  }
};

export const generateInvoice = async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!isObjectId(bookingId)) return badRequest(res, "Invalid booking id");

    const booking = await Booking.findById(bookingId)
      .populate("hotel", "name address")
      .populate("user", "fullname email phone")
      .populate("room", "type pricePerNight")
      .lean();

    if (!booking) return res.status(404).json({ success: false, message: "Booking not found" });

    const nights = Math.max(1, Math.ceil((new Date(booking.checkOut) - new Date(booking.checkIn)) / (1000 * 60 * 60 * 24)));

    const invoice = {
      invoiceNumber: `INV-${booking.bookingId}`,
      issuedAt: new Date(),
      dueDate: new Date(booking.checkIn),
      hotel: {
        name: booking.hotel?.name || "Unknown Hotel",
        address: booking.hotel?.address || "N/A",
        taxId: "N/A",
      },
      guest: {
        name: booking.user?.fullname || booking.guestInfo?.name || "Guest",
        email: booking.user?.email || booking.guestInfo?.email || "N/A",
        phone: booking.user?.phone || booking.guestInfo?.phone || "N/A",
      },
      booking: {
        bookingId: booking.bookingId,
        roomType: booking.room?.type || "Standard Room",
        checkIn: booking.checkIn,
        checkOut: booking.checkOut,
        nights,
      },
      lineItems: [
        {
          description: `${booking.room?.type || "Room"} - ${nights} night(s)`,
          quantity: nights,
          unitPrice: fromPaisa(Math.round(toPaisa(booking.totalAmount) / nights)),
          total: booking.totalAmount,
        },
      ],
      subtotal: booking.totalAmount,
      tax: 0,
      total: booking.totalAmount,
      currency: booking.currency || "NPR",
      paymentMethod: "Online",
      paymentStatus: booking.paymentStatus,
    };

    res.json({ success: true, data: invoice });
  } catch (error) {
    serverError(res, "Failed to generate invoice", error);
  }
};

export const getFinancialReport = async (req, res) => {
  try {
    const { format = "json" } = req.query;
    const { startDate, endDate, dayKeys } = resolveFinanceDateRange(req.query);

    const [bookings, refunds, memberships, pricer] = await Promise.all([
      Booking.find(platformMatch(startDate, endDate)).select(`createdAt ${COMMISSION_BOOKING_FIELDS}`).lean(),
      Refund.find({ processedAt: { $gte: startDate, $lte: endDate }, status: "processed", payer: { $ne: "hotel" } }).select("processedAt amount").lean(),
      MembershipPurchase.find({ paidAt: { $gte: startDate, $lte: endDate }, status: { $in: ["active", "superseded", "expired", "cancelled"] } }).select("paidAt pricePaisa").lean(),
      commissionPricer(endDate),
    ]);

    // One row per Nepal day that had any activity.
    const days = new Map(dayKeys.map((key) => [key, { items: [], refunds: 0, memberships: 0 }]));
    for (const b of bookings) days.get(nepalDayKey(b.createdAt))?.items.push(b);
    for (const r of refunds) { const d = days.get(nepalDayKey(r.processedAt)); if (d) d.refunds += toPaisa(r.amount); }
    for (const m of memberships) { const d = days.get(nepalDayKey(m.paidAt)); if (d) d.memberships += m.pricePaisa || 0; }

    const report = [...days]
      .filter(([, d]) => d.items.length || d.refunds || d.memberships)
      .map(([date, d]) => {
        const split = pricer.totals(d.items);
        return {
          date,
          bookings: d.items.length,
          revenue: fromPaisa(split.gross),
          commission: fromPaisa(split.commission),
          taxes: fromPaisa(split.taxes),
          payouts: fromPaisa(split.net),
          memberships: fromPaisa(d.memberships),
          refunds: fromPaisa(d.refunds),
        };
      });

    if (format === "csv") {
      const csv = [
        "Date (Nepal),Bookings through StayHaven,Booking value (paid to hotels),StayHaven commission,VAT on commission,Hotels keep,Membership sales,Refunds StayHaven returned",
        ...report.map((row) =>
          [row.date, row.bookings, row.revenue, row.commission, row.taxes, row.payouts, row.memberships, row.refunds].map(csvCell).join(",")
        ),
      ].join("\n");

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename=stayhaven-finance-${nepalDayKey(startDate)}-to-${nepalDayKey(endDate)}.csv`);
      return res.send(csv);
    }

    res.json({ success: true, data: report });
  } catch (error) {
    serverError(res, "Failed to generate financial report", error);
  }
};
