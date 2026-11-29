/**
 * Guest Dashboard Controller
 *
 * Handles all authenticated guest dashboard endpoints.
 * Every handler filters by req.user._id and req.user's hotel context
 * to enforce strict data isolation.
 */

import { ruleForBooking } from "../utils/cancellationPolicy.js";
import mongoose from "mongoose";
import { claimProof } from "../services/paymentProof.js";
import { HOTEL_CARD_REFUSAL, hotelCardPaymentsAllowed } from '../services/platformFinance.js';
import { activeReservationFilter } from "../services/bookingAvailability.js";
import { userTotalSpent, shareGuestPhoto } from "../services/guestRecords.js";
import { openStayTab, recalculateSession, liveTotals, guestRoomTabFilter, findGuestRoomTab, ensureSessionsForOrphanOrders } from "../services/diningSessionService.js";
import { Booking } from "../models/booking.schema.js";
import {
  createStripePaymentIntent,
  getPaymentGatewayConfig,
} from "../services/paymentGatewayService.js";
import { Order, Counter } from "../models/order.schema.js";
import { DiningSession } from "../models/diningSession.schema.js";
import { MenuItem } from "../models/menuItem.schema.js";
import { Invoice } from "../models/invoice.schema.js";
import { GuestRequest } from "../models/guestRequest.schema.js";
import { User } from "../models/user.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { Room } from "../models/room.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { uploadToCloudinary } from "../middleware/upload.js";
import { emitToHotel, emitToUser } from "../config/socket.js";
import { announceGuestOrder, confirmOrderToGuest } from "../services/guestOrderAlerts.js";
import { notifyDesk, deskMoney } from "../services/bookingAlerts.js";
import { announce as announceGuestRequest } from "./roomRequestController.js";
import { priceMenuLines, sendPricingError } from "../services/orderPricing.js";
import * as Sentry from "@sentry/node";
import { acceptsDirectPayment } from "../utils/hotelPayments.js";


// ──────────────────────────────────────────────────────────────────────
// Helper: resolve user's active stay (prioritizes Checked-In over Confirmed)
// ──────────────────────────────────────────────────────────────────────
const resolveActiveStay = async (userId, hotelId = null) => {
  const filter = {
    user: userId,
    status: { $in: ["Confirmed", "Checked-In"] },
    ...(hotelId ? { hotel: hotelId } : {}),
  };
  // "Checked-In" sorts alphabetically before "Confirmed", so an in-house stay
  // always takes precedence over a future Confirmed booking.
  return Booking.findOne(filter)
    .sort({ status: 1, checkIn: 1 })
    .populate("hotel", "name location policies contact logo")
    .populate("room", "roomNumber type roomName title")
    .lean();
};

// Room service and requests need a current or upcoming booking. The code lets
// the guest portal show "book a stay" instead of an error.
const NO_ACTIVE_STAY = "NO_ACTIVE_STAY";

// Hotel services (requests, chat, ordering) are for guests who are in the hotel now.
const resolveCheckedInHotel = async (userId) => {
  const stay = await Booking.findOne({ user: userId, status: "Checked-In" }).sort({ checkIn: -1 }).select("hotel").lean();
  return stay?.hotel ? String(stay.hotel) : null;
};

const resolveActiveHotel = async (userId) => {
  const activeBooking = await resolveActiveStay(userId);
  if (!activeBooking) return null;
  return activeBooking.hotel?._id?.toString?.() || activeBooking.hotel?.toString?.() || activeBooking.hotel;
};

// Query params can arrive as arrays/objects (`?status[]=a`), which crash
// `.trim()` — coerce to a plain string or undefined.
const queryString = (value) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

// Bounded pagination: `limit=0` would return every document and a negative
// page produces a negative skip that Mongo rejects with a 500.
const parsePaging = ({ page, limit }) => {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  return { page: safePage, limit: safeLimit, skip: (safePage - 1) * safeLimit };
};

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 50;

// ──────────────────────────────────────────────────────────────────────
// GET /api/guest/portal/dashboard
// ──────────────────────────────────────────────────────────────────────
export const getDashboardOverview = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  // Fetch dashboard data in parallel
  const [activeBooking, pastBookingsCount, pendingOrdersCount, openRequestsCount, recentOrders, upcomingBookings] =
    await Promise.all([
      // Same selection + priority as resolveActiveStay, so Checked-In wins over Confirmed.
      resolveActiveStay(userId),

      Booking.countDocuments({ user: userId, status: { $in: ["Checked-Out", "Cancelled", "No-Show"] } }),

      Order.countDocuments({ customerId: userId, status: { $in: ["pending", "confirmed", "preparing", "ready"] } }),

      GuestRequest.countDocuments({ "guestInfo.userId": userId, status: "open" }),

      Order.find({ customerId: userId })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),

      // Stale bookings whose stay already ended are not "upcoming".
      // Unpaid checkouts whose payment window has closed are not reservations.
      Booking.find({ user: userId, checkOut: { $gte: new Date() }, ...activeReservationFilter() })
        .sort({ checkIn: 1 })
        .limit(3)
        .populate("hotel", "name")
        .lean(),
    ]);

  const nightsLeft = activeBooking
    ? Math.max(1, Math.ceil((new Date(activeBooking.checkOut) - new Date()) / (1000 * 60 * 60 * 24)))
    : 0;

  res.status(200).json({
    success: true,
    data: {
      activeBooking: activeBooking
        ? {
            _id: activeBooking._id,
            bookingId: activeBooking.bookingId,
            confirmationCode: activeBooking.confirmationCode,
            hotel: activeBooking.hotel,
            room: activeBooking.room,
            checkIn: activeBooking.checkIn,
            checkOut: activeBooking.checkOut,
            status: activeBooking.status,
            isCheckedIn: activeBooking.status === "Checked-In",
            nightsLeft,
            // The whole stay; Extend Stay's "Total Nights" adds to it
            durationNights: activeBooking.durationNights ||
              Math.max(1, Math.ceil((new Date(activeBooking.checkOut) - new Date(activeBooking.checkIn)) / (1000 * 60 * 60 * 24))),
          }
        : null,
      pastBookingsCount,
      pendingOrdersCount,
      openRequestsCount,
      upcomingBookings,
      recentOrders: recentOrders.map((o) => ({
        _id: o._id,
        orderNumber: o.orderNumber,
        orderType: o.orderType,
        status: o.status,
        totalPrice: o.totalPrice,
        roomNumber: o.roomNumber,
        tableNumber: o.tableNumber,
        createdAt: o.createdAt,
      })),
    },
  });
});

// ──────────────────────────────────────────────────────────────────────
// GET /api/guest/portal/bookings
// ──────────────────────────────────────────────────────────────────────
export const getUserBookings = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const status = queryString(req.query.status);
  const { page, limit, skip } = parsePaging(req.query);

  const query = { user: userId };
  if (status && status !== "all") {
    query.status = status;
  }

  const [bookings, total] = await Promise.all([
    Booking.find(query)
      .populate("hotel", "name location images logo contact policies")
      .populate("room", "roomNumber type roomName title")
      .sort({ checkIn: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Booking.countDocuments(query),
  ]);

  res.status(200).json({
    success: true,
    count: bookings.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    // Each with the cancellation rule its refund follows.
    data: bookings.map((b) => ({ ...b, cancellationRule: ruleForBooking(b) })),
  });
});

// ──────────────────────────────────────────────────────────────────────
// GET /api/guest/portal/menu
// ──────────────────────────────────────────────────────────────────────
export const getAuthenticatedMenu = asyncHandler(async (req, res) => {
  const hotelId = queryString(req.query.hotelId);
  const category = queryString(req.query.category);
  const search = queryString(req.query.search);

  if (hotelId && !mongoose.isValidObjectId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid hotel ID" });
  }

  let targetHotelId = hotelId;

  // If no hotelId in query, resolve from user's active booking
  if (!targetHotelId) {
    targetHotelId = await resolveActiveHotel(req.user._id);
  }

  if (!targetHotelId) {
    return res.status(409).json({
      success: false,
      code: NO_ACTIVE_STAY,
      message: "Room service is available while you have a booking with us.",
    });
  }

  // Verify hotel is active
  const hotel = await Hotel.findById(targetHotelId).select("name status isActive policies");
  if (!hotel) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found",
    });
  }
  
  if (!hotel.isActive) {
    return res.status(404).json({
      success: false,
      message: "Hotel is currently inactive",
    });
  }
  
  if (hotel.status !== "approved") {
    return res.status(404).json({
      success: false,
      message: `Hotel is not available (status: ${hotel.status})`,
    });
  }

  const query = { hotel: targetHotelId, isAvailable: true };
  if (category) query.category = category;
  if (search) query.$text = { $search: search.slice(0, 100) };

  const [menuItems, stay] = await Promise.all([
    MenuItem.find(query).sort({ category: 1, name: 1 }).lean(),
    resolveActiveStay(req.user._id, targetHotelId),
  ]);

  // Group by category
  const categories = [...new Set(menuItems.map((item) => item.category))];
  const groupedByCategory = {};
  menuItems.forEach((item) => {
    if (!groupedByCategory[item.category]) groupedByCategory[item.category] = [];
    groupedByCategory[item.category].push(item);
  });

  const isCheckedIn = stay?.status === "Checked-In";
  const roomNumber = isCheckedIn ? (stay?.room?.roomNumber || null) : null;
  const orderingAllowed = Boolean(isCheckedIn && roomNumber);

  res.status(200).json({
    success: true,
    hotel: { _id: targetHotelId, name: hotel.name },
    ordering: {
      allowed: orderingAllowed,
      reason: !stay ? "NO_BOOKING" : !isCheckedIn ? "NOT_CHECKED_IN" : !roomNumber ? "NO_ROOM" : null,
      bookingId: stay?._id ? String(stay._id) : null,
      bookingStatus: stay?.status || null,
      checkIn: stay?.checkIn || null,
      checkInTime: hotel.policies?.checkIn || "2:00 PM",
      roomNumber,
    },
    categories,
    count: menuItems.length,
    data: menuItems,
    groupedByCategory,
  });
});

// ──────────────────────────────────────────────────────────────────────
// POST /api/guest/portal/order
// ──────────────────────────────────────────────────────────────────────
export const placeOrder = asyncHandler(async (req, res) => {
  const { hotelId, items, orderType = "roomService", notes } = req.body;

  if (!hotelId || !mongoose.isValidObjectId(hotelId) || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      success: false,
      message: "Hotel ID and at least one item are required",
    });
  }

  if (items.length > MAX_ORDER_ITEMS) {
    return res.status(400).json({
      success: false,
      message: `An order can contain at most ${MAX_ORDER_ITEMS} items`,
    });
  }

  // The portal only offers room service. Accepting dineIn/takeaway here let
  // any guest account push orders into the kitchen of a hotel they have no
  // booking at, because the active-booking check below only ran for
  // roomService.
  if (orderType !== "roomService") {
    return res.status(400).json({
      success: false,
      message: "Only room service orders can be placed from the guest portal",
    });
  }

  // Verify hotel exists
  const hotel = await Hotel.findById(hotelId);
  if (!hotel || hotel.status !== "approved" || !hotel.isActive) {
    return res.status(404).json({
      success: false,
      message: "Hotel/restaurant not found or unavailable",
    });
  }

  // Room context comes from the guest's current stay at this hotel. A
  // Confirmed booking that hasn't checked in yet doesn't count: the room may
  // still be occupied by someone else, so food would go to the wrong guest.
  const activeBooking = await Booking.findOne({
    user: req.user._id,
    hotel: hotelId,
    status: { $in: ["Confirmed", "Checked-In"] },
  })
    .sort({ status: 1, checkIn: 1 }) // "Checked-In" sorts before "Confirmed"
    .populate("room", "roomNumber _id");

  if (!activeBooking?.room) {
    return res.status(400).json({
      success: false,
      message: "No active booking found at this hotel for room service orders",
    });
  }
  if (activeBooking.status !== "Checked-In") {
    return res.status(409).json({
      success: false,
      code: "NOT_CHECKED_IN",
      message: "Room service opens once you have checked in.",
    });
  }

  const roomId = activeBooking.room._id;
  const roomNumber = activeBooking.room.roomNumber;
  if (!roomNumber) {
    return res.status(409).json({ success: false, message: "Your stay has no room assigned yet. Please contact the front desk." });
  }

  // Validate and price every line from this hotel's menu (shared rules for
  // all order paths — see services/orderPricing.js).
  let validatedItems;
  let totalPrice;
  try {
    ({ items: validatedItems, totalPrice } = await priceMenuLines({
      hotelId,
      items,
      maxLines: MAX_ORDER_ITEMS,
      maxQuantity: MAX_ITEM_QUANTITY,
      customLines: "deny",
    }));
  } catch (err) {
    return sendPricingError(res, err);
  }

  // Every room-service order goes on this stay's room bill (service charge +
  // VAT), which the guest pays online or at the front desk before check-out.
  const { session: roomTab } = await openStayTab({ hotel, booking: activeBooking, source: "portal" });

  // Generate order number
  const counter = await Counter.findOneAndUpdate(
    { hotel: hotelId },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );

  const order = new Order({
    orderNumber: counter.seq,
    hotel: hotelId,
    room: roomId,
    roomNumber,
    session: roomTab._id,
    orderType,
    items: validatedItems,
    totalPrice,
    customerId: req.user._id,
    customerName: req.user.fullname,
    customerPhone: req.user.contact || "",
    notes: typeof notes === "string" ? notes.trim().slice(0, 500) : "",
    status: "pending",
    isGuestOrder: true,
    orderBy: req.user._id,
    orderByName: req.user.fullname,
  });

  await order.save();
  await recalculateSession(roomTab._id).catch(() => {});

  // Alert kitchen, waiters and reception: one real-time event per staff socket
  // plus a persisted high-priority notification for waiters + receptionists.
  // Fire-and-forget so a slow notification fan-out never delays the guest.
  announceGuestOrder({ hotelId: hotelId.toString(), order, senderId: req.user._id }).catch((err) => {
    Sentry.captureException(err, { tags: { feature: "guest-order-alert" } });
  });
  confirmOrderToGuest({ order }).catch(() => {});

  // Notify the ordering user of status changes
  emitToUser(req.user._id.toString(), "order-placed", {
    _id: order._id,
    orderNumber: order.orderNumber,
    status: order.status,
    estimatedDelivery: order.preparationTime || 25,
  });

  res.status(201).json({
    success: true,
    message: "Order placed successfully",
    data: {
      _id: order._id,
      orderNumber: order.orderNumber,
      status: order.status,
      items: validatedItems,
      totalPrice: order.totalPrice,
      roomNumber: order.roomNumber,
      estimatedDelivery: order.preparationTime || 25,
    },
  });
});

// ──────────────────────────────────────────────────────────────────────
// GET /api/guest/portal/orders
// ──────────────────────────────────────────────────────────────────────
export const getUserOrders = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const status = queryString(req.query.status);
  const { page, limit, skip } = parsePaging(req.query);

  const query = { customerId: userId };
  if (status && status !== "all") {
    query.status = status;
  }

  const [orders, total] = await Promise.all([
    Order.find(query)
      .populate("hotel", "name bankTransferAccount paymentQrProviders")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(query),
  ]);

  res.status(200).json({
    success: true,
    count: orders.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    data: orders.map((o) => ({
      _id: o._id,
      orderNumber: o.orderNumber,
      orderType: o.orderType,
      status: o.status,
      totalPrice: o.totalPrice,
      items: o.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        price: item.price,
        notes: item.notes,
      })),
      roomNumber: o.roomNumber,
      tableNumber: o.tableNumber,
      notes: o.notes,
      createdAt: o.createdAt,
      deliveredAt: o.deliveredAt,
    })),
  });
});

// ──────────────────────────────────────────────────────────────────────
// GET /api/guest/portal/invoices
// Returns both booking invoices AND unpaid orders with bills sent
// ──────────────────────────────────────────────────────────────────────
export const getUserInvoices = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  // Get all bookings for this user
  const userBookings = await Booking.find({ user: userId }).select("_id bookingId").lean();
  const bookingIds = userBookings.map((b) => b._id);

  const status = queryString(req.query.status);
  const { page, limit, skip } = parsePaging(req.query);
  const invoiceQuery = { booking: { $in: bookingIds } };
  if (status && status !== "all") {
    invoiceQuery.status = status;
  }

  // Fetch booking invoices. The outstanding balance is summed over every
  // invoice the guest has, not just the current page / status filter —
  // summing the page under-reported debt past 20 invoices and showed
  // Rs 0 outstanding whenever the "paid" filter was active.
  const [invoices, invoiceTotal, balanceAgg] = await Promise.all([
    Invoice.find(invoiceQuery)
      .populate("hotel", "name bankTransferAccount paymentQrProviders")
      .populate({ path: "booking", select: "bookingId status checkIn checkOut room", populate: { path: "room", select: "roomNumber" } })
      .sort({ issuedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Invoice.countDocuments(invoiceQuery),
    Invoice.aggregate([
      { $match: { booking: { $in: bookingIds } } },
      { $group: { _id: null, balance: { $sum: { $ifNull: ["$balance", 0] } } } },
    ]),
  ]);

  // Room-service orders placed before room bills existed are attached to
  // their stay's bill once, so they show up (and are collected) below.
  const orphanHotels = await Order.distinct("hotel", {
    customerId: userId,
    orderType: "roomService",
    status: { $ne: "cancelled" },
    paymentStatus: { $ne: "paid" },
    $and: [
      { $or: [{ session: null }, { session: { $exists: false } }] },
      { $nor: [{ paymentStatus: "pending", paymentMethod: "bank" }] },
    ],
  });
  for (const hotelId of orphanHotels) {
    await ensureSessionsForOrphanOrders(hotelId).catch(() => {});
  }

  // Room-service bills of the guest's stays: food + service charge + VAT,
  // exactly what the hotel's Bills screen shows and collects.
  const tabFilter = await guestRoomTabFilter(userId);
  const tabs = await DiningSession.find({ ...tabFilter, status: { $in: ["open", "closed"] } })
    .populate("hotel", "name bankTransferAccount paymentQrProviders")
    .populate("booking", "bookingId status")
    .sort({ openedAt: -1 })
    .limit(100)
    .lean();
  const pendingTransfers = new Set(
    (await PaymentTransaction.find({ diningSession: { $in: tabs.map((t) => t._id) }, method: "bank-transfer", status: "pending" })
      .select("diningSession").lean()).map((t) => String(t.diningSession))
  );
  let tabBalance = 0;
  const tabRows = [];
  for (const tab of tabs) {
    const { orders, totals } = tab.status === "open"
      ? await liveTotals(tab)
      : { orders: await Order.find({ session: tab._id }).select("orderNumber status items").lean(), totals: tab.totals };
    if (tab.status === "open" && totals.orderCount === 0) continue;
    const due = tab.status === "open" ? Math.max(0, totals.balance) : 0;
    tabBalance += due;
    const rowStatus = tab.status === "closed" || due <= 0 ? "paid" : totals.paid - totals.refunded > 0 ? "partial" : "pending";
    tabRows.push({
      _id: tab._id,
      invoiceId: tab.receiptNumber ? `Receipt #${tab.receiptNumber}` : `Room ${tab.roomNumber} room service`,
      hotel: tab.hotel || null,
      bookingRef: tab.booking?.bookingId || `Room ${tab.roomNumber}`,
      guestName: tab.customerName,
      charges: {
        room: 0,
        extras: totals.subtotal,
        discount: totals.discount,
        serviceChargeRate: tab.charges?.serviceChargeRate ?? 0,
        serviceCharge: totals.serviceCharge,
        taxRate: tab.charges?.taxRate ?? 0,
        tax: totals.tax,
        total: totals.total,
      },
      paid: Math.round((totals.paid - totals.refunded) * 100) / 100,
      balance: due,
      status: rowStatus,
      issuedAt: tab.openedAt,
      dueDate: null,
      paidAt: tab.closedAt || null,
      orderType: "room-service",
      roomNumber: tab.roomNumber,
      kitchenOrdersOpen: totals.openKitchenOrders,
      bankTransferPending: pendingTransfers.has(String(tab._id)),
      bankTransferAvailable: tab.hotel?.bankTransferAccount?.enabled === true,
      items: orders
        .filter((o) => o.status !== "cancelled")
        .flatMap((o) => (o.items || []).map((i) => ({ orderNumber: o.orderNumber, name: i.name, quantity: i.quantity, price: i.price }))),
    });
  }

  // Older food orders billed on their own (no room bill), e.g. a per-order bank
  // transfer still awaiting verification. Shown as charged, without a tax split.
  const legacyOrders = await Order.find({
    customerId: userId,
    paymentStatus: { $ne: "paid" },
    status: { $ne: "cancelled" },
    billSent: true,
    $or: [{ session: null }, { session: { $exists: false } }],
  }).populate("hotel", "name").sort({ billSentAt: -1 }).limit(50).lean();
  const transferPending = (o) => o.paymentStatus === "pending" && o.paymentMethod === "bank";
  const legacyBalance = legacyOrders
    .filter((o) => !transferPending(o))
    .reduce((sum, o) => sum + (o.totalPrice || 0), 0);
  const legacyRows = legacyOrders.map((order) => ({
    _id: order._id,
    invoiceId: `ORD-${order.orderNumber}`,
    hotel: order.hotel,
    bookingRef: order.roomNumber ? `Room ${order.roomNumber}` : order.tableNumber ? `Table ${order.tableNumber}` : "Takeaway",
    guestName: order.customerName,
    charges: { room: 0, extras: order.totalPrice, taxRate: 0, tax: 0, total: order.totalPrice },
    paid: 0,
    balance: transferPending(order) ? 0 : order.totalPrice,
    status: "pending",
    bankTransferPending: transferPending(order),
    issuedAt: order.billSentAt || order.createdAt,
    dueDate: null,
    paidAt: null,
    orderType: "food-service",
    orderNumber: order.orderNumber,
    orderId: order._id,
  }));

  // Stays that owe for the room but have no invoice yet (e.g. a walk-in who
  // pays at the desk). Shown so the guest never reads "all settled" while the
  // hotel has money due; once reception sends the bill it becomes an invoice
  // they can pay here.
  const invoicedBookings = new Set((await Invoice.distinct("booking", { booking: { $in: bookingIds } })).map(String));
  const unbilled = await Booking.find({
    _id: { $in: bookingIds.filter((id) => !invoicedBookings.has(String(id))) },
    status: { $in: ["Confirmed", "Checked-In", "Checked-Out"] },
    paymentStatus: { $ne: "paid" },
  }).populate("hotel", "name").populate("room", "roomNumber").select("bookingId hotel room guestInfo checkIn checkOut totalAmount paidAmount priceBreakdown createdAt status").lean();
  let unbilledBalance = 0;
  const stayRows = [];
  for (const b of unbilled) {
    const total = Math.round((Number(b.totalAmount) || 0) * 100) / 100;
    const paid = Math.round((Number(b.paidAmount) || 0) * 100) / 100;
    const due = Math.max(0, Math.round((total - paid) * 100) / 100);
    if (due <= 0) continue;
    unbilledBalance += due;
    const q = b.priceBreakdown?.totalPaisa != null ? b.priceBreakdown : null;
    stayRows.push({
      _id: b._id,
      invoiceId: null,
      hotel: b.hotel || null,
      bookingRef: b.bookingId,
      guestName: b.guestInfo?.name,
      charges: { room: q ? q.subtotalPaisa / 100 : total, extras: 0, taxRate: q?.taxRate ?? 0, tax: q ? q.taxPaisa / 100 : 0, total },
      paid,
      balance: due,
      status: paid > 0 ? "partial" : "pending",
      issuedAt: b.createdAt,
      dueDate: null,
      paidAt: null,
      roomNumber: b.room?.roomNumber || null,
      checkIn: b.checkIn,
      checkOut: b.checkOut,
      orderType: "stay-due",
      // No invoice to pay against yet: paid at the desk, or here once billed.
      payable: false,
    });
  }

  const matchesFilter = (row) => !status || status === "all"
    || (status === "pending" ? ["pending", "partial", "overdue"].includes(row.status) : row.status === status);
  // Room bills and older orders are listed on the first page, above invoices.
  const extraRows = page === 1 ? [...stayRows, ...tabRows, ...legacyRows].filter(matchesFilter) : [];
  const extraCount = [...stayRows, ...tabRows, ...legacyRows].filter(matchesFilter).length;

  const invoiceBalance = balanceAgg[0]?.balance || 0;
  const outstandingBalance = Math.round((invoiceBalance + tabBalance + legacyBalance + unbilledBalance) * 100) / 100;

  const invoiceTransfers = new Set(
    (await PaymentTransaction.find({ invoice: { $in: invoices.map((inv) => inv._id) }, method: "bank-transfer", status: "pending" })
      .select("invoice").lean()).map((t) => String(t.invoice))
  );
  const allInvoices = [...invoices.map(inv => ({
    _id: inv._id,
    invoiceId: inv.invoiceId,
    hotel: inv.hotel,
    bookingRef: inv.bookingRef,
    guestName: inv.guestName,
    charges: inv.charges,
    paid: inv.paid,
    balance: inv.balance,
    status: inv.status,
    issuedAt: inv.issuedAt,
    dueDate: inv.dueDate,
    paidAt: inv.paidAt,
    bankTransferPending: invoiceTransfers.has(String(inv._id)),
    // What the guest recognises the bill by: the room and the dates of the stay.
    roomNumber: inv.room?.number || inv.booking?.room?.roomNumber || null,
    checkIn: inv.checkIn || inv.booking?.checkIn || null,
    checkOut: inv.checkOut || inv.booking?.checkOut || null,
    orderType: 'booking', // Flag to identify this is a booking invoice
  })), ...extraRows].sort((a, b) => new Date(b.issuedAt) - new Date(a.issuedAt));

  res.status(200).json({
    success: true,
    count: allInvoices.length,
    total: invoiceTotal + extraCount,
    totalPages: Math.max(1, Math.ceil(invoiceTotal / limit)),
    currentPage: page,
    outstandingBalance,
    data: allInvoices,
  });
});

// ──────────────────────────────────────────────────────────────────────
// POST /api/guest/portal/orders/:id/pay
// Enhanced payment processing with multiple payment methods
// ──────────────────────────────────────────────────────────────────────
export const payOrder = asyncHandler(async (req, res) => {
  const { id: targetId } = req.params;
  // NOTE: amount is intentionally NOT taken from the client — always derived
  // server-side from the order total / invoice balance. Card number/expiry/
  // CVV are never accepted here either — see processCardPayment below.
  const { paymentMethod = "bank" } = req.body;

  // Validate payment method
  const validMethods = ['card', 'bank']; // Wallet routes use the durable attempt service.
  if (!validMethods.includes(paymentMethod)) {
    return res.status(400).json({
      success: false,
      message: `Invalid payment method. Use: ${validMethods.join(', ')}`,
    });
  }

  // Try order payment first
  const order = await Order.findOne({
    _id: targetId,
    customerId: req.user._id,
  });

  let paymentAmount = order?.totalPrice;
  let paymentMetadata = {};
  let roomTab = null;
  let bookingIds = [];

  if (order) {
    if (order.status === "cancelled") {
      return res.status(400).json({
        success: false,
        message: "Cannot pay for a cancelled order",
      });
    }

    // Check if already paid
    if (order.paymentStatus === 'paid') {
      return res.status(400).json({
        success: false,
        message: "Order is already paid",
      });
    }

    // Orders on a room or table bill are paid as part of that bill.
    if (order.session) {
      return res.status(409).json({
        success: false,
        code: "ON_ROOM_BILL",
        tabId: order.session,
        message: "This order is on your room-service bill. Pay the bill from Billing instead.",
      });
    }

    paymentMetadata = {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber?.toString() || "",
      customerId: req.user._id.toString(),
      customerName: req.user.fullname || req.user.name || "Guest",
      customerEmail: req.user.email || "guest@example.com",
      customerPhone: req.user.phone || req.user.phoneNumber || "9800000000",
      targetType: "order",
      paymentMethod,
    };
  } else {
    // Fallback: support invoice payment from billing page
    const userBookings = await Booking.find({ user: req.user._id }).select("_id").lean();
    bookingIds = userBookings.map((b) => b._id);

    const invoice = await Invoice.findOne({
      _id: targetId,
      booking: { $in: bookingIds },
    }).populate("booking", "bookingId");

    if (!invoice) {
      // A room-service bill of one of the guest's stays.
      roomTab = await findGuestRoomTab(req.user._id, targetId);
      if (!roomTab) {
        return res.status(404).json({
          success: false,
          message: "Order/Invoice not found or access denied",
        });
      }
      if (roomTab.status !== "open") {
        return res.status(409).json({ success: false, message: "This room-service bill is already settled" });
      }
      const { totals } = await liveTotals(roomTab);
      if (!(totals.balance > 0)) {
        return res.status(409).json({ success: false, message: "Nothing is due on this room-service bill" });
      }
      paymentAmount = totals.balance;
      paymentMetadata = {
        tabId: roomTab._id.toString(),
        customerId: req.user._id.toString(),
        customerName: req.user.fullname || req.user.name || "Guest",
        targetType: "tab",
        paymentMethod,
      };
    }
  }
  if (!order && !roomTab) {
    const invoice = await Invoice.findOne({
      _id: targetId,
      booking: { $in: bookingIds },
    }).populate("booking", "bookingId");

    if (invoice.status === "paid") {
      return res.status(400).json({
        success: false,
        message: "Invoice is already paid",
      });
    }

    paymentAmount = invoice.balance;
    paymentMetadata = {
      invoiceId: invoice._id.toString(),
      invoiceNumber: invoice.invoiceId?.toString() || "",
      bookingId: invoice.booking?._id?.toString?.() || "",
      customerId: req.user._id.toString(),
      customerName: req.user.fullname || req.user.name || "Guest",
      customerEmail: req.user.email || "guest@example.com",
      customerPhone: req.user.phone || req.user.phoneNumber || "9800000000",
      targetType: "invoice",
      paymentMethod,
    };
  }

  if (!paymentAmount || paymentAmount <= 0) {
    return res.status(400).json({
      success: false,
      message: "Valid amount is required",
    });
  }

  if (paymentMethod === 'bank') {
    const targetHotelId = order?.hotel || roomTab?.hotel || (await Invoice.findById(targetId).select('hotel').lean())?.hotel;
    const hotelAccount = await Hotel.findById(targetHotelId).select('bankTransferAccount paymentQrProviders').lean();
    if (!acceptsDirectPayment(hotelAccount)) {
      return res.status(400).json({ success: false, message: 'Bank transfer is not configured for this hotel' });
    }
  }

  // Process payment based on method
  try {
    let paymentResult;
    let bankProof = null;

    if (paymentMethod === 'card' && !hotelCardPaymentsAllowed()) {
      return res.status(409).json({ success: false, message: HOTEL_CARD_REFUSAL });
    }
    if (paymentMethod === 'card') {
      // Card number/expiry/CVV are never collected here — the frontend
      // renders Stripe's own Elements iframe and only ever sends us the
      // resulting PaymentIntent id (verified in confirmOrderPayment below).
      paymentResult = await processCardPayment(paymentAmount, paymentMetadata);
    } else if (paymentMethod === 'bank') {
      // Validate bank transfer details
      const bankDetails = req.body.bankTransferDetails;
      const bankFields = ["accountName", "accountNumber", "bankName", "transactionId"];
      if (!bankDetails || bankFields.some((f) => typeof bankDetails[f] !== "string" || !bankDetails[f].trim() || bankDetails[f].length > 100)) {
        return res.status(400).json({
          success: false,
          message: "Complete bank transfer details are required",
        });
      }
      // A transfer already awaiting verification must not be filed twice
      // (double tap, or a retry after a slow response).
      const alreadyPending = order
        ? order.paymentStatus === "pending" && order.paymentMethod === "bank"
        : roomTab
          ? await PaymentTransaction.exists({ diningSession: roomTab._id, method: "bank-transfer", status: "pending" })
          : await PaymentTransaction.exists({ invoice: targetId, method: "bank-transfer", status: "pending" });
      if (alreadyPending) {
        return res.status(409).json({
          success: false,
          message: "A bank transfer for this bill is already awaiting verification.",
        });
      }
      // Screenshot of the payment (required), shown to reception. Checked before
      // anything is recorded so a missing one never leaves a half-made payment.
      if (!bankDetails?.proofId) {
        return res.status(400).json({ success: false, message: "Attach a screenshot of your payment so the hotel can check it." });
      }
      paymentResult = await processBankTransferPayment(paymentAmount, bankDetails);
      if (paymentResult?.success) bankProof = await claimProof({ proofId: bankDetails.proofId, userId: req.user._id });
    }

    // Guard: if paymentResult wasn't set, reject
    if (!paymentResult) {
      return res.status(400).json({
        success: false,
        message: "Payment method not supported",
      });
    }

    // If payment failed at gateway level, return error
    if (!paymentResult.success && !paymentResult.requiresRedirect && !paymentResult.requiresClientConfirmation) {
      return res.status(400).json({
        success: false,
        message: paymentResult.message || "Payment processing failed",
      });
    }

    // If payment successful, update order/invoice and create transaction
    // For redirect-based payments (Khalti/eSewa), return redirect data to frontend
    if (paymentResult.requiresRedirect) {
      return res.json({
        success: true,
        requiresRedirect: true,
        redirectType: paymentResult.redirectType,
        paymentUrl: paymentResult.paymentUrl || null,
        formUrl: paymentResult.formUrl || null,
        formData: paymentResult.formData || null,
        pidx: paymentResult.pidx || null,
        transactionId: paymentResult.transactionId,
        expiresAt: paymentResult.expiresAt || null,
        message: paymentResult.message,
        method: paymentResult.method,
      });
    }

    // For Stripe card payments that need client-side confirmation
    if (paymentResult.requiresClientConfirmation) {
      return res.json({
        success: true,
        requiresClientConfirmation: true,
        clientSecret: paymentResult.clientSecret,
        paymentIntentId: paymentResult.paymentIntentId,
        transactionId: paymentResult.transactionId,
        method: paymentResult.method,
        last4: paymentResult.last4,
        message: paymentResult.message,
      });
    }

    // For bank transfer payments that require manual verification
    if (paymentResult.requiresVerification) {
      // Create pending payment transaction
      if (order) {
        const hotelDoc = await Hotel.findById(order.hotel).select("company");
        // company is a required tenant reference on PaymentTransaction; a
        // dummy id here would silently misfile the row under a fake
        // company instead of the order's real one, corrupting every
        // company-scoped finance/report query that later reads it.
        if (!hotelDoc?.company) {
          return res.status(404).json({ success: false, message: "Hotel or company not found" });
        }
        const txn = await PaymentTransaction.create({
          hotel: order.hotel,
          company: hotelDoc.company,
          order: order._id,
          guest: null,
          type: "capture",
          amount: paymentAmount,
          currency: "NPR",
          // "bank-transfer" is the PaymentTransaction.method enum value (the
          // schema has no "bank"); order.paymentMethod below is a different
          // model with its own enum where "bank" IS correct -- don't unify these.
          method: "bank-transfer",
          reference: paymentResult.bankDetails.transactionId,
          ...(bankProof ? { proof: bankProof } : {}),
          status: "pending", // Pending verification
          processedBy: req.user._id,
          processedByName: req.user.fullname,
          notes: `Bank transfer from ${paymentResult.bankDetails.bankName} - Account: ${paymentResult.bankDetails.accountNumber} - Ref: ${paymentResult.bankDetails.transactionId}`,
        });

        // Update order with pending payment
        order.paymentStatus = "pending";
        order.paymentMethod = "bank";
        order.paymentReference = paymentResult.transactionId;
        await order.save();

        notifyDesk(order.hotel, {
          type: "payment_received", priority: "high",
          title: `Payment to verify: ${deskMoney(paymentAmount)}`,
          message: `${order.customerName || "A guest"} says they paid order #${order.orderNumber} by bank transfer / QR (ref ${paymentResult.bankDetails.transactionId}). Check your account, then confirm it in Billing.`,
          payload: { orderId: String(order._id), verify: true, view: "billing" },
        }).catch(() => {});

        // Notify hotel staff about pending bank transfer
        emitToHotel(order.hotel.toString(), "bank-transfer-pending", {
          orderId: order._id,
          orderNumber: order.orderNumber,
          amount: paymentAmount,
          currency: "NPR",
          customerName: order.customerName,
          bankDetails: paymentResult.bankDetails,
          transactionId: txn.transactionId,
        });

        return res.json({
          success: true,
          requiresVerification: true,
          message: paymentResult.message,
          data: {
            transaction: txn,
            order: { _id: order._id, orderNumber: order.orderNumber },
            paymentMethod: "bank",
            transactionId: paymentResult.transactionId,
          },
        });
      } else if (roomTab) {
        const hotelDoc = await Hotel.findById(roomTab.hotel).select("company");
        if (!hotelDoc?.company) {
          return res.status(404).json({ success: false, message: "Hotel or company not found" });
        }
        const txn = await PaymentTransaction.create({
          hotel: roomTab.hotel,
          company: hotelDoc.company,
          booking: roomTab.booking || undefined,
          diningSession: roomTab._id,
          type: "capture",
          amount: paymentAmount,
          currency: "NPR",
          method: "bank-transfer",
          reference: paymentResult.bankDetails.transactionId,
          ...(bankProof ? { proof: bankProof } : {}),
          status: "pending",
          processedBy: req.user._id,
          processedByName: req.user.fullname,
          notes: `Room ${roomTab.roomNumber} room service. Bank transfer from ${paymentResult.bankDetails.bankName} - Account: ${paymentResult.bankDetails.accountNumber} - Ref: ${paymentResult.bankDetails.transactionId}`,
        });
        notifyDesk(roomTab.hotel, {
          type: "payment_received", priority: "high",
          title: `Payment to verify: ${deskMoney(paymentAmount)}`,
          message: `${req.user.fullname || "A guest"} (Room ${roomTab.roomNumber}) says they paid their room service bill by bank transfer / QR (ref ${paymentResult.bankDetails.transactionId}). Check your account, then confirm it in Billing.`,
          payload: { tabId: String(roomTab._id), verify: true, view: "billing" },
        }).catch(() => {});
        emitToHotel(roomTab.hotel.toString(), "bank-transfer-pending", {
          tabId: roomTab._id,
          roomNumber: roomTab.roomNumber,
          amount: paymentAmount,
          currency: "NPR",
          customerName: req.user.fullname,
          bankDetails: paymentResult.bankDetails,
          transactionId: txn.transactionId,
        });
        return res.json({
          success: true,
          requiresVerification: true,
          message: paymentResult.message,
          data: { transaction: { _id: txn._id, transactionId: txn.transactionId, amount: txn.amount, status: txn.status }, tab: { _id: roomTab._id, roomNumber: roomTab.roomNumber }, paymentMethod: "bank" },
        });
      } else {
        // Invoice payment
        const invoice = await Invoice.findById(targetId);
        const hotelDoc = await Hotel.findById(invoice.hotel).select("company");

        const txn = await PaymentTransaction.create({
          hotel: invoice.hotel,
          company: hotelDoc.company,
          booking: invoice.booking,
          invoice: invoice._id,
          guest: invoice.guest || null,
          type: "capture",
          amount: paymentAmount,
          currency: "NPR",
          // See the identical comment on the order branch above.
          method: "bank-transfer",
          reference: paymentResult.bankDetails.transactionId,
          ...(bankProof ? { proof: bankProof } : {}),
          status: "pending", // Pending verification
          processedBy: req.user._id,
          processedByName: req.user.fullname,
          notes: `Bank transfer from ${paymentResult.bankDetails.bankName} - Account: ${paymentResult.bankDetails.accountNumber} - Ref: ${paymentResult.bankDetails.transactionId}`,
        });

        notifyDesk(invoice.hotel, {
          type: "payment_received", priority: "high",
          title: `Payment to verify: ${deskMoney(paymentAmount)}`,
          message: `${req.user.fullname || "A guest"} says they paid invoice ${invoice.invoiceId || ""} by bank transfer / QR (ref ${paymentResult.bankDetails.transactionId}). Check your account, then confirm it in Billing.`,
          payload: { invoiceId: String(invoice._id), verify: true, view: "billing" },
        }).catch(() => {});

        // Notify hotel staff
        emitToHotel(invoice.hotel.toString(), "bank-transfer-pending", {
          invoiceId: invoice._id,
          invoiceNumber: invoice.invoiceId,
          amount: paymentAmount,
          customerName: req.user.fullname,
          bankDetails: paymentResult.bankDetails,
          transactionId: txn.transactionId,
        });

        return res.json({
          success: true,
          requiresVerification: true,
          message: paymentResult.message,
          data: {
            transaction: txn,
            invoice: {
              _id: invoice._id,
              invoiceId: invoice.invoiceId,
              status: invoice.status,
            },
            paymentMethod: "bank",
            transactionId: paymentResult.transactionId,
          },
        });
      }
    }

    if (paymentResult.success) {
      if (order) {
        // Update order payment status
        order.paymentStatus = 'paid';
        order.paymentMethod = paymentMethod;
        order.paidAt = new Date();
        order.paidAmount = paymentAmount;
        order.paymentReference = paymentResult.transactionId;
        await order.save();

        // Create payment transaction record
        const hotelDoc = await Hotel.findById(order.hotel).select("company");
        if (!hotelDoc?.company) {
          return res.status(404).json({ success: false, message: "Hotel or company not found" });
        }

        const txn = await PaymentTransaction.create({
          hotel: order.hotel,
          company: hotelDoc.company,
          order: order._id,
          guest: null,
          type: "capture",
          amount: paymentAmount,
          method: paymentMethod,
          reference: paymentResult.transactionId,
          status: "captured",
          processedBy: req.user._id,
          processedByName: req.user.fullname,
          notes: `Payment via ${paymentMethod} for order #${order.orderNumber}`,
        });

        // Emit real-time payment confirmation to user
        emitToUser(req.user._id.toString(), "payment-confirmed", {
          orderId: order._id,
          orderNumber: order.orderNumber,
          amount: paymentAmount,
          transactionId: txn.transactionId,
          paymentMethod,
        });

        // Emit to hotel staff
        emitToHotel(order.hotel.toString(), "payment-received", {
          orderId: order._id,
          orderNumber: order.orderNumber,
          amount: paymentAmount,
          paymentMethod,
          customerName: order.customerName,
        });

        return res.json({
          success: true,
          message: "Payment successful",
          data: {
            transaction: txn,
            order: { _id: order._id, orderNumber: order.orderNumber },
            paymentMethod,
            transactionId: paymentResult.transactionId,
          },
        });
      } else {
        // Update invoice payment status
        const invoice = await Invoice.findById(targetId);
        const hotelDoc = await Hotel.findById(invoice.hotel).select("company");

        const payableAmount = Number(invoice.balance) || 0;
        
        const txn = await PaymentTransaction.create({
          hotel: invoice.hotel,
          company: hotelDoc.company,
          booking: invoice.booking,
          invoice: invoice._id,
          guest: invoice.guest || null,
          type: "capture",
          amount: payableAmount,
          method: paymentMethod,
          reference: paymentResult.transactionId,
          status: "captured",
          processedBy: req.user._id,
          processedByName: req.user.fullname,
          notes: `Payment via ${paymentMethod} for invoice #${invoice.invoiceId}`,
        });

        invoice.paid = (Number(invoice.paid) || 0) + payableAmount;
        invoice.balance = Math.max(0, (Number(invoice.balance) || 0) - payableAmount);
        invoice.status = invoice.balance <= 0 ? "paid" : "partial";
        if (invoice.status === "paid") {
          invoice.paidAt = new Date();
        }
        await invoice.save();

        emitToUser(req.user._id.toString(), "payment-confirmed", {
          invoiceId: invoice._id,
          amount: payableAmount,
          transactionId: txn.transactionId,
          paymentMethod,
        });

        return res.json({
          success: true,
          message: "Invoice payment successful",
          data: {
            transaction: txn,
            invoice: {
              _id: invoice._id,
              invoiceId: invoice.invoiceId,
              status: invoice.status,
              paid: invoice.paid,
              balance: invoice.balance,
            },
            paymentMethod,
            transactionId: paymentResult.transactionId,
          },
        });
      }
    } else {
      throw new Error(paymentResult.message || 'Payment processing failed');
    }
  } catch (error) {
    console.error('Payment processing error:', error);
    Sentry.captureException(error, { tags: { feature: "guest-payment" } });
    
    return res.status(500).json({
      success: false,
      message: error.message || "Payment processing failed. Please try again.",
    });
  }
});

// ──────────────────────────────────────────────────────────────────────
// Payment Processing Functions (Real Gateway Integrations)
// ──────────────────────────────────────────────────────────────────────


/**
 * Process card payment via Stripe Payment Intents.
 * Returns a client_secret so the frontend can confirm payment using Stripe.js.
 */
async function processCardPayment(amount, metadata) {
  try {
    const result = await createStripePaymentIntent({
      amount,
      currency: "npr",
      metadata: {
        orderId: metadata.orderId || "",
        invoiceId: metadata.invoiceId || "",
        customerEmail: metadata.customerEmail || "",
        paymentMethod: "card",
      },
    });

    if (result.simulated) {
      // Dev fallback (no Stripe key configured) — auto-complete so the
      // flow is still testable end-to-end without real credentials.
      return {
        success: true,
        transactionId: `CARD-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        message: "Card payment processed (dev mode)",
        method: "card",
      };
    }

    // Real Stripe: hand the clientSecret to the frontend, which renders
    // Stripe's own Elements iframe — card details never reach our server.
    return {
      success: true,
      requiresClientConfirmation: true,
      clientSecret: result.clientSecret,
      paymentIntentId: result.paymentIntentId,
      transactionId: result.paymentIntentId,
      message: "Card payment intent created",
      method: "card",
    };
  } catch (error) {
    console.error("Card payment error:", error);
    return {
      success: false,
      message: error.message || "Card payment processing failed",
    };
  }
}

/**
 * Process bank transfer payment.
 * Creates a pending payment transaction that requires manual verification.
 */
async function processBankTransferPayment(amount, bankDetails) {
  try {
    // Validate bank transfer details
    if (!bankDetails.accountName || bankDetails.accountName.length < 3) {
      return { success: false, message: "Valid account name is required" };
    }
    if (!bankDetails.accountNumber || bankDetails.accountNumber.length < 5) {
      return { success: false, message: "Valid account number is required" };
    }
    if (!bankDetails.bankName || bankDetails.bankName.length < 3) {
      return { success: false, message: "Valid bank name is required" };
    }
    if (!bankDetails.transactionId || bankDetails.transactionId.length < 5) {
      return { success: false, message: "Valid transaction ID is required" };
    }

    // Generate unique transaction reference
    const transactionRef = bankDetails.transactionId.trim().toUpperCase();

    // Return success with pending status
    // The actual payment transaction will be created with "pending" status
    return {
      success: true,
      requiresVerification: true,
      transactionId: transactionRef,
      message: "Bank transfer details submitted. Payment will be verified within 24 hours.",
      method: "bank",
      bankDetails: {
        accountName: bankDetails.accountName,
        accountNumber: bankDetails.accountNumber,
        bankName: bankDetails.bankName,
        transactionId: transactionRef,
      },
    };
  } catch (error) {
    console.error("Bank transfer processing error:", error);
    return {
      success: false,
      message: error.message || "Bank transfer processing failed",
    };
  }
}

// ──────────────────────────────────────────────────────────────────────
// POST /api/guest/portal/payments/confirm
// Stripe webhook callback handler for order payments
// ──────────────────────────────────────────────────────────────────────

// ──────────────────────────────────────────────────────────────────────
// POST /api/guest/portal/payments/verify-khalti
// Verify a Khalti payment after user returns from Khalti portal
// ──────────────────────────────────────────────────────────────────────
export { verifyKhaltiCallback, verifyEsewaPaymentCallback } from './walletPaymentController.js';

export const getPaymentConfig = asyncHandler(async (req, res) => {
  return res.json({ success: true, data: getPaymentGatewayConfig() });
});
export const getProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .select("fullname username email profilePicture contact companyRole assignedProperties wishlist isGoogleUser createdAt")
    .populate("role", "name")
    .lean();

  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }

  // Total spent is what the guest has actually paid: stays, room-service and
  // food bills (less refunds), the same money the Billing page lists as paid.
  const [activeBookingCount, totalBookings, totalStays, totalSpent] = await Promise.all([
    Booking.countDocuments({ user: req.user._id, status: { $in: ["Confirmed", "Checked-In"] } }),
    Booking.countDocuments({ user: req.user._id, status: { $nin: ["Cancelled"] } }),
    Booking.countDocuments({ user: req.user._id, status: { $in: ["Checked-In", "Checked-Out"] } }),
    userTotalSpent(req.user._id),
  ]);

  res.status(200).json({
    success: true,
    data: {
      profile: {
        fullname: user.fullname,
        username: user.username,
        email: user.email,
        profilePicture: user.profilePicture,
        contact: user.contact,
        role: user.role?.name,
        companyRole: user.companyRole,
        wishlist: user.wishlist,
        isGoogleUser: Boolean(user.isGoogleUser),
        createdAt: user.createdAt,
      },
      stats: {
        activeBookings: activeBookingCount,
        totalBookings,
        totalStays,
        totalSpent,
      },
    },
  });
});

// ──────────────────────────────────────────────────────────────────────
// PUT /api/guest/portal/profile
// ──────────────────────────────────────────────────────────────────────
export const updateProfile = asyncHandler(async (req, res) => {
  const { fullname, contact, profilePicture } = req.body;

  // Build update payload with only validated fields
  const updateFields = {};
  // Non-string values used to crash `.trim()` / `.replace()` with a 500, and
  // profilePicture was stored verbatim (javascript: URLs, objects, megabytes).
  if (fullname !== undefined) {
    const name = typeof fullname === "string" ? fullname.trim() : "";
    if (name.length < 2 || name.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Full name must be between 2 and 100 characters",
      });
    }
    updateFields.fullname = name;
  }
  if (contact !== undefined && contact !== null) {
    if (typeof contact !== "string" && typeof contact !== "number") {
      return res.status(400).json({ success: false, message: "Invalid phone number" });
    }
    const rawPhone = String(contact).trim();
    const cleanPhone = rawPhone.replace(/\D/g, "");
    // An empty value clears the number; anything else must be a real number
    // ("abc" used to silently clear it).
    if (rawPhone && (!/^[+\d\s()-]+$/.test(rawPhone) || !/^\d{10,15}$/.test(cleanPhone))) {
      return res.status(400).json({
        success: false,
        message: "Phone number must contain 10 to 15 digits",
      });
    }
    updateFields.contact = cleanPhone;
  }
  if (profilePicture !== undefined) {
    if (profilePicture === null || profilePicture === "") {
      updateFields.profilePicture = "";
    } else {
      let valid = false;
      if (typeof profilePicture === "string" && profilePicture.length <= 2048) {
        try {
          valid = ["http:", "https:"].includes(new URL(profilePicture).protocol);
        } catch {
          valid = false;
        }
      }
      if (!valid) {
        return res.status(400).json({
          success: false,
          message: "Profile picture must be an http(s) URL",
        });
      }
      updateFields.profilePicture = profilePicture;
    }
  }

  if (Object.keys(updateFields).length === 0) {
    return res.status(400).json({
      success: false,
      message: "No valid fields to update",
    });
  }

  const updatedUser = await User.findByIdAndUpdate(
    req.user._id,
    { $set: updateFields },
    { new: true, runValidators: true }
  ).select("fullname username email profilePicture contact createdAt");
  if (updateFields.profilePicture !== undefined) shareGuestPhoto(req.user._id).catch(() => {});

  res.status(200).json({
    success: true,
    message: "Profile updated successfully",
    data: {
      fullname: updatedUser.fullname,
      email: updatedUser.email,
      profilePicture: updatedUser.profilePicture,
      contact: updatedUser.contact,
    },
  });
});

// Cloudinary folder: StayHaven/guest/<guest_full_name>/img  (e.g. "Test Guest" -> test_guest)
const guestPictureFolder = (fullname, username) => {
  const safe = String(fullname || username || "unknown")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "unknown";
  return `StayHaven/guest/${safe}/img`;
};

// ──────────────────────────────────────────────────────────────────────
// POST /api/guest/portal/profile/picture   (multipart, field: profilePicture)
// ──────────────────────────────────────────────────────────────────────
export const uploadProfilePicture = asyncHandler(async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: "Please choose an image to upload" });
  }

  const user = await User.findById(req.user._id).select("fullname username");
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }

  let result;
  try {
    result = await uploadToCloudinary(req.file.buffer, { folder: guestPictureFolder(user.fullname, user.username) });
  } catch (error) {
    Sentry.captureException(error);
    return res.status(502).json({ success: false, message: "Image upload failed. Please try again." });
  }

  const updatedUser = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { profilePicture: result.secure_url } },
    { new: true }
  ).select("profilePicture");
  shareGuestPhoto(req.user._id).catch(() => {});

  res.status(200).json({
    success: true,
    message: "Profile photo updated",
    data: { profilePicture: updatedUser.profilePicture },
  });
});

// ──────────────────────────────────────────────────────────────────────
// DELETE /api/guest/portal/profile/picture
// ──────────────────────────────────────────────────────────────────────
export const removeProfilePicture = asyncHandler(async (req, res) => {
  await User.findByIdAndUpdate(req.user._id, { $set: { profilePicture: null } });
  res.status(200).json({
    success: true,
    message: "Profile photo removed",
    data: { profilePicture: null },
  });
});

// ──────────────────────────────────────────────────────────────────────
// PUT /api/guest/portal/profile/password
// Body: { currentPassword, newPassword }
// ──────────────────────────────────────────────────────────────────────
export const changeGuestPassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};

  if (typeof currentPassword !== "string" || typeof newPassword !== "string" || !currentPassword || !newPassword) {
    return res.status(400).json({ success: false, message: "Current and new passwords are required" });
  }
  // bcrypt only uses the first 72 bytes; reject anything longer outright.
  if (newPassword.length > 72) {
    return res.status(400).json({ success: false, message: "Password must be at most 72 characters" });
  }

  const user = await User.findById(req.user._id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  // Google sign-ups get a random password they never saw; they sign in with Google.
  if (user.isGoogleUser) {
    return res.status(400).json({
      success: false,
      message: "Your account uses Google sign-in, so there is no password to change",
    });
  }

  const isMatch = await user.matchPassword(currentPassword);
  if (!isMatch) {
    return res.status(400).json({
      success: false,
      field: "currentPassword",
      message: "Current password is incorrect",
    });
  }

  const { isValid, errors } = user.validatePassword(newPassword);
  if (!isValid) {
    return res.status(400).json({ success: false, field: "newPassword", message: errors[0], errors });
  }

  if (await user.matchPassword(newPassword)) {
    return res.status(400).json({
      success: false,
      field: "newPassword",
      message: "New password must be different from your current password",
    });
  }

  user.password = newPassword; // hashed by the pre-save hook
  await user.save();

  res.status(200).json({ success: true, message: "Password changed successfully" });
});

// ──────────────────────────────────────────────────────────────────────
// POST /api/guest/portal/request
// ──────────────────────────────────────────────────────────────────────
export const submitRequest = asyncHandler(async (req, res) => {
  // roomNumber from the body is deliberately ignored: trusting it (and a
  // body hotelId with no booking check) let any guest file requests into
  // another hotel's queue under an arbitrary room number.
  const { hotelId, description, category = "Other", urgency = "medium" } = req.body;

  if (hotelId !== undefined && hotelId !== null && hotelId !== "" && !mongoose.isValidObjectId(hotelId)) {
    return res.status(400).json({ success: false, message: "Invalid hotel ID" });
  }

  const targetHotelId = hotelId || (await resolveCheckedInHotel(req.user._id));

  if (!targetHotelId) {
    return res.status(409).json({
      success: false,
      code: NO_ACTIVE_STAY,
      message: "Requests open once you’ve checked in.",
    });
  }

  const cleanDescription = typeof description === "string" ? description.trim() : "";
  if (cleanDescription.length < 5 || cleanDescription.length > 500) {
    return res.status(400).json({
      success: false,
      message: "Description must be between 5 and 500 characters",
    });
  }

  const validCategories = ["Room Service", "Checkout", "Maintenance", "Amenities", "Other"];
  if (!validCategories.includes(category)) {
    return res.status(400).json({
      success: false,
      message: `Category must be one of: ${validCategories.join(", ")}`,
    });
  }

  const validUrgencies = ["urgent", "medium", "low"];
  if (!validUrgencies.includes(urgency)) {
    return res.status(400).json({
      success: false,
      message: `Urgency must be one of: ${validUrgencies.join(", ")}`,
    });
  }

  // Room context always comes from the guest's own active booking at this hotel.
  const activeBooking = await Booking.findOne({
    user: req.user._id,
    hotel: targetHotelId,
    status: "Checked-In",
  }).populate("room", "roomNumber _id");

  if (!activeBooking?.room?.roomNumber) {
    return res.status(409).json({
      success: false,
      code: NO_ACTIVE_STAY,
      message: "Requests open once you’ve checked in.",
    });
  }

  const resolvedRoomNumber = activeBooking.room.roomNumber;
  const resolvedBookingId = activeBooking._id;
  const resolvedRoomId = activeBooking.room._id;

  const hotelDoc = await Hotel.findById(targetHotelId).select("company");

  const request = await GuestRequest.create({
    hotel: targetHotelId,
    company: hotelDoc?.company || null,
    booking: resolvedBookingId,
    room: resolvedRoomId,
    roomNumber: resolvedRoomNumber,
    guest: null,
    guestName: req.user.fullname,
    guestInfo: {
      userId: req.user._id,
      email: req.user.email,
    },
    description: cleanDescription,
    category,
    // Which team handles it (housekeeping, maintenance or the front desk).
    kind: PORTAL_REQUEST_KIND[category],
    urgency,
    status: "open",
    source: "portal",
    verifiedStay: activeBooking.status === "Checked-In",
  });

  // Live alert to hotel staff, plus a saved alert for the team that handles it.
  try {
    await announceGuestRequest(targetHotelId, request);
  } catch (socketError) {
    Sentry.captureException(socketError, { tags: { feature: "guest-request-socket" } });
  }

  res.status(201).json({
    success: true,
    message: "Request submitted successfully",
    data: {
      _id: request._id,
      category: request.category,
      urgency: request.urgency,
      description: request.description,
      status: request.status,
      roomNumber: request.roomNumber,
      createdAt: request.createdAt,
    },
  });
});

const PORTAL_REQUEST_KIND = { Amenities: "amenities", Maintenance: "maintenance", Checkout: "checkout", "Room Service": "concierge", Other: "concierge" };

// ──────────────────────────────────────────────────────────────────────
// GET /api/guest/portal/requests
// Get current guest's submitted requests
// ──────────────────────────────────────────────────────────────────────
export const getGuestRequests = asyncHandler(async (req, res) => {
  const status = queryString(req.query.status);
  const { page, limit, skip } = parsePaging(req.query);
  const query = { "guestInfo.userId": req.user._id };

  if (status && status !== "all") {
    query.status = status === "in-progress" ? "assigned" : status;
  }

  const [requests, total, activeHotel] = await Promise.all([
    GuestRequest.find(query)
      .populate("assignedTo", "fullname")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    GuestRequest.countDocuments(query),
    resolveCheckedInHotel(req.user._id),
  ]);

  res.status(200).json({
    success: true,
    canSubmit: Boolean(activeHotel), // only while checked in
    count: requests.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    data: requests.map((r) => ({
      _id: r._id,
      category: r.category,
      urgency: r.urgency,
      description: r.description,
      status: r.status,
      roomNumber: r.roomNumber,
      assignedTo: r.assignedTo?.fullname || null,
      isOverdue: r.isOverdue,
      timeRemainingMinutes: r.timeRemainingMinutes,
      resolvedAt: r.resolvedAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })),
  });
});
