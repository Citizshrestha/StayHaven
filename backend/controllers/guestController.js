import { randomUUID } from "crypto";
import mongoose from "mongoose";
import { HotelTable } from "../models/hotelTable.schema.js";
import { DiningSession } from "../models/diningSession.schema.js";
import {
  openTableSession,
  recalculateSession,
  findStayForRoom,
  openStayTab,
  markBillRequested,
  serializeForGuest,
  getSessionWithOrders,
} from "../services/diningSessionService.js";
import { Room } from "../models/room.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { MenuItem } from "../models/menuItem.schema.js";
import { Order, Counter } from "../models/order.schema.js";
import { WaiterCall } from "../models/waitercall.schema.js";
import Feedback from "../models/feedback.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { priceMenuLines, sendPricingError } from "../services/orderPricing.js";
import { Booking } from "../models/booking.schema.js";
import { emitToHotelStaff, emitToGuestSession } from "../config/socket.js";
import { announceGuestOrder, announceTakeawayRequest, announceGuestCancellation, confirmOrderToGuest } from "../services/guestOrderAlerts.js";
import { notifyDesk } from "../services/bookingAlerts.js";
import { notifySuperadmins } from "./notificationController.js";
import {
  checkStayPass,
  findCheckedInStay,
  issueStayPass,
  optionalUser,
  requireStayPass,
  sendStayPassError,
  stayGreeting,
  userOwnsStay,
} from "../services/roomStayPass.js";

// Anonymous QR guests order smaller batches than staff.
const QR_ORDER_LIMITS = { maxLines: 30, maxQuantity: 20 };

const TABLE_TOKEN = /^TBL-[A-Za-z0-9]{6,64}$/;
const COUNTER_TOKEN = /^CTR-[a-f0-9]{24}$/;
const GUEST_SESSION_PATTERN = /^GUEST-[A-Za-z0-9_-]{8,90}$/;
const PHONE_PATTERN = /^\+?[0-9][0-9\s-]{5,19}$/;
const ACTIVE_ORDER_WINDOW_MS = 6 * 60 * 60 * 1000;
const DELIVERED_GRACE_MS = 20 * 60 * 1000;

// Counter (takeaway) orders wait for staff before the kitchen sees them.
// These caps stop one phone, or a photo of the QR shared around, from
// flooding the counter with orders nobody will collect.
export const COUNTER_LIMITS = {
  awaitingPerHotel: 40,
  awaitingPerDevice: 3,
  // Not confirmed by then: treated as abandoned and cancelled.
  expireAfterMs: 3 * 60 * 60 * 1000,
};
const optionalText = (value, max) => value == null || (typeof value === "string" && value.length <= max);

// A second tap (or a guest spamming the button) within this window returns
// the call that is already open instead of paging the waiters again.
const CALL_DEDUPE_WINDOW_MS = 60 * 1000;
// Serialises call creation per table + type inside this process, so two
// simultaneous taps can't both miss the "already open" lookup.
const callLocks = new Map();
const withCallLock = async (key, fn) => {
  const previous = callLocks.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  callLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (callLocks.get(key) === tail) callLocks.delete(key);
  }
};

// Validates the shared body of call-waiter / request-bill and resolves the table.
const resolveCallTable = async (req, res) => {
  const { tableToken, hotelId, guestName, guestSessionId } = req.body || {};
  if (typeof tableToken !== "string" || !TABLE_TOKEN.test(tableToken) || !mongoose.isValidObjectId(hotelId)) {
    res.status(400).json({ success: false, message: "Table token and hotel ID are required" });
    return null;
  }
  if (!optionalText(guestName, 100) || !optionalText(guestSessionId, 100)) {
    res.status(400).json({ success: false, message: "Invalid guest details" });
    return null;
  }
  const table = await HotelTable.findOne({ uniqueToken: tableToken, hotel: hotelId, isActive: true, isQrActive: true });
  if (!table) {
    res.status(400).json({ success: false, message: "Invalid table" });
    return null;
  }
  return table;
};

// Returns the open call of this type raised at this table in the last minute, if any.
const findRecentOpenCall = (hotelId, tableNumber, requestType) => WaiterCall.findOne({
  hotel: hotelId,
  tableNumber,
  source: "guest_qr",
  requestType,
  status: "open",
  createdAt: { $gte: new Date(Date.now() - CALL_DEDUPE_WINDOW_MS) },
}).sort({ createdAt: -1 });

// One delivery per staff socket (waiters sit in both the hotel and the waiter room).
const announceCall = (hotelId, call, message) => {
  try {
    emitToHotelStaff(hotelId, "new-waiter-call", { call: call.toObject(), message });
  } catch {
    // Socket emission failed — non-fatal, the call is already persisted
  }
};

// @desc    Validate table QR token and get table info
// @route   GET /api/guest/table/:token
// @access  Public
export const getTableByToken = asyncHandler(async (req, res) => {
  const { token } = req.params;

  if (!token || !token.startsWith('TBL-')) {
    return res.status(400).json({
      success: false,
      message: "Invalid table QR code",
    });
  }

  const table = await HotelTable.findOne({ 
    uniqueToken: token,
    isActive: true,
    isQrActive: true,
  }).populate('hotel', 'name location images contact');

  if (!table) {
    return res.status(404).json({
      success: false,
      message: "Table not found or QR code is inactive",
    });
  }

  // Get hotel details
  const hotel = await Hotel.findById(table.hotel._id);

  if (!hotel || hotel.status !== 'approved' || !hotel.isActive) {
    return res.status(404).json({
      success: false,
      message: "Restaurant is currently unavailable",
    });
  }

  res.status(200).json({
    success: true,
    message: "Table verified successfully",
    data: {
      table: {
        _id: table._id,
        tableNumber: table.tableNumber,
        tableName: table.tableName,
        capacity: table.capacity,
        location: table.location,
        status: table.status,
      },
      hotel: {
        _id: hotel._id,
        name: hotel.name,
        location: hotel.location,
        images: hotel.images,
        contact: hotel.contact,
      },
      orderType: 'dineIn',
    },
  });
});

// @desc    Validate room QR token and get room info
// @route   GET /api/guest/room/:token
// @access  Public
export const getRoomByToken = asyncHandler(async (req, res) => {
  const { token } = req.params;

  if (!token || !token.startsWith('RM-')) {
    return res.status(400).json({
      success: false,
      message: "Invalid room QR code",
    });
  }

  const room = await Room.findOne({ 
    uniqueToken: token,
    isQrActive: true,
  }).populate('hotel', 'name location images contact');

  if (!room) {
    return res.status(404).json({
      success: false,
      message: "Room not found or QR code is inactive",
    });
  }

  // Get hotel details
  const hotel = await Hotel.findById(room.hotel._id);

  if (!hotel || hotel.status !== 'approved' || !hotel.isActive) {
    return res.status(404).json({
      success: false,
      message: "Hotel is currently unavailable",
    });
  }

  // The QR sticker alone proves nothing (a past guest may have kept the
  // link): room services open only on a phone that has confirmed it belongs
  // to the guest checked in right now — by a stay pass it already holds, or
  // by being signed in as that guest.
  const stay = await findCheckedInStay(room._id, hotel._id);
  let verified = false;
  let issued = null;
  if (stay) {
    const held = await checkStayPass(req, { roomId: room._id, hotelId: hotel._id });
    if (held && String(held._id) === String(stay.booking._id)) {
      verified = true;
    } else if (userOwnsStay(stay, await optionalUser(req))) {
      issued = issueStayPass(stay);
      verified = true;
    }
  }

  res.status(200).json({
    success: true,
    message: "Room verified successfully",
    data: {
      room: {
        _id: room._id,
        roomNumber: room.roomNumber,
        roomName: room.roomName,
        type: room.type,
        canOrder: verified,
      },
      stay: {
        active: Boolean(stay),
        verified,
        guestName: verified ? stayGreeting(stay) : null,
        ...(issued ? { stayPass: issued.stayPass, expiresAt: issued.expiresAt } : {}),
      },
      hotel: {
        _id: hotel._id,
        name: hotel.name,
        location: hotel.location,
        images: hotel.images,
        contact: hotel.contact,
      },
      orderType: 'roomService',
    },
  });
});

// @desc    Get menu for guest (via QR scan)
// @route   GET /api/guest/menu/:hotelId
// @access  Public
export const getGuestMenu = asyncHandler(async (req, res) => {
  const { hotelId } = req.params;
  const { category } = req.query;

  if (!hotelId) {
    return res.status(400).json({
      success: false,
      message: "Hotel ID is required",
    });
  }

  // Verify hotel exists and is active
  const hotel = await Hotel.findById(hotelId);
  if (!hotel || hotel.status !== 'approved' || !hotel.isActive) {
    return res.status(404).json({
      success: false,
      message: "Restaurant/Hotel not found",
    });
  }

  // Build query for menu items — return ALL items so unavailable ones
  // can be shown as greyed-out/unorderable on the client
  const query = { hotel: hotelId };

  if (category) {
    query.category = category;
  }

  const menuItems = await MenuItem.find(query)
    .select('-__v -createdAt -updatedAt')
    .sort({ category: 1, displayOrder: 1, name: 1 });

  // Group by category
  const groupedByCategory = {};
  menuItems.forEach((item) => {
    if (!groupedByCategory[item.category]) {
      groupedByCategory[item.category] = [];
    }
    groupedByCategory[item.category].push(item);
  });

  // Get unique categories derived from available items so empty
  // unavailable-only categories do not pollute the tab list
  const categories = [...new Set(
    menuItems.filter(i => i.isAvailable).map(item => item.category)
  )];

  res.status(200).json({
    success: true,
    hotel: {
      _id: hotel._id,
      name: hotel.name,
    },
    count: menuItems.length,
    categories,
    menuItems,
    groupedByCategory,
  });
});

// @desc    Place order as guest (via QR scan)
// @route   POST /api/guest/order
// @access  Public
export const createGuestOrder = asyncHandler(async (req, res) => {
  const {
    hotelId,
    tableToken,    // For dine-in orders
    roomToken,     // For room service orders
    orderType,     // 'dineIn' or 'roomService'
    items,
    customerName,
    customerPhone,
    notes,
    // `priority` is intentionally NOT read from the body: an anonymous guest
    // must not be able to jump the kitchen queue.
    guestSessionId,  // Anonymous QR guest session ID for real-time tracking
    idempotencyKey,  // Client-generated key; a retried/duplicate tap must not create a second order
  } = req.body;

  const priority = 'normal';

  // Validate required fields
  if (!hotelId || !mongoose.isValidObjectId(hotelId) || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      success: false,
      message: "Hotel ID and order items are required",
    });
  }
  if (items.length > QR_ORDER_LIMITS.maxLines) {
    return res.status(400).json({ success: false, message: `An order can contain at most ${QR_ORDER_LIMITS.maxLines} lines` });
  }

  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.length > 100) {
    return res.status(400).json({
      success: false,
      message: "A valid idempotency key is required",
    });
  }

  // If this exact submission already succeeded, return the existing order
  // instead of re-validating/re-creating (double-tap / network retry safe).
  const existingOrder = await Order.findOne({ idempotencyKey, hotel: hotelId });
  if (existingOrder) {
    return res.status(200).json({
      success: true,
      message: "Order already placed",
      order: {
        _id: existingOrder._id,
        orderNumber: existingOrder.orderNumber,
        orderType: existingOrder.orderType,
        tableNumber: existingOrder.tableNumber,
        roomNumber: existingOrder.roomNumber,
        items: existingOrder.items,
        totalPrice: existingOrder.totalPrice,
        status: existingOrder.status,
        guestSessionId: existingOrder.guestSessionId,
        createdAt: existingOrder.createdAt,
      },
    });
  }

  if ((customerName != null && typeof customerName !== 'string')
    || (customerPhone != null && typeof customerPhone !== 'string')
    || (notes != null && typeof notes !== 'string')) {
    return res.status(400).json({ success: false, message: "Invalid customer details" });
  }
  // A table already identifies the party, so a name is optional there (fewer
  // steps for people who find typing on a phone hard). Takeaway needs one to
  // call the order out; room service keeps asking for it.
  const cleanName = (customerName || '').replace(/\s+/g, ' ').trim();
  if (orderType === 'takeaway' && cleanName.length < 2) {
    return res.status(400).json({ success: false, message: "Please enter your name so we can call you when it's ready" });
  }
  if (orderType === 'roomService' && !cleanName) {
    return res.status(400).json({ success: false, message: "Customer name is required" });
  }
  const cleanPhone = (customerPhone || '').trim();
  if (cleanPhone && !PHONE_PATTERN.test(cleanPhone)) {
    return res.status(400).json({ success: false, message: "Enter a phone number with digits only, or leave it empty" });
  }
  const partyName = cleanName || 'Guest';

  // Bound free-text input lengths — sanitizeAll() strips dangerous content
  // but does not cap length, so an anonymous endpoint needs its own guard.
  if (cleanName.length > 100) {
    return res.status(400).json({ success: false, message: "Customer name is too long" });
  }
  if (customerPhone && customerPhone.length > 20) {
    return res.status(400).json({ success: false, message: "Customer phone is too long" });
  }
  if (notes && notes.length > 500) {
    return res.status(400).json({ success: false, message: "Notes must be under 500 characters" });
  }
  if (guestSessionId && (typeof guestSessionId !== 'string' || guestSessionId.length > 100)) {
    return res.status(400).json({ success: false, message: "Invalid guest session" });
  }

  // Verify hotel
  const hotel = await Hotel.findById(hotelId);
  if (!hotel || hotel.status !== 'approved' || !hotel.isActive) {
    return res.status(404).json({
      success: false,
      message: "Restaurant/Hotel not found or unavailable",
    });
  }

  let tableNumber = null;
  let tableDoc = null;
  let roomNumber = null;
  let roomId = null;
  let roomStay = null;

  // Validate table/room based on order type
  if (orderType === 'dineIn') {
    if (!tableToken) {
      return res.status(400).json({
        success: false,
        message: "Table token is required for dine-in orders",
      });
    }

    const table = await HotelTable.findOne({
      uniqueToken: tableToken,
      hotel: hotelId,
      isActive: true,
      isQrActive: true,
    });

    if (!table) {
      return res.status(400).json({
        success: false,
        message: "Invalid table or QR code is inactive",
      });
    }

    if (table.status === 'maintenance') {
      return res.status(409).json({
        success: false,
        message: "This table is not in service right now. Please ask a member of staff.",
      });
    }

    tableNumber = table.tableNumber;
    tableDoc = table;
  } else if (orderType === 'roomService') {
    if (!roomToken) {
      return res.status(400).json({
        success: false,
        message: "Room token is required for room service orders",
      });
    }

    const room = await Room.findOne({
      uniqueToken: roomToken,
      hotel: hotelId,
      isQrActive: true,
    });

    if (!room) {
      return res.status(400).json({
        success: false,
        message: "Invalid room or QR code is inactive",
      });
    }

    // Room service is billed to and delivered for the current stay only: a
    // vacant room, a guest who hasn't arrived yet or one who has checked out
    // can't order through the room QR.
    roomStay = await findStayForRoom({ hotelId, roomId: room._id });
    if (!roomStay) {
      return res.status(409).json({
        success: false,
        code: "NO_ACTIVE_STAY",
        message: "Room service ordering is available once you have checked in. Please contact the front desk.",
      });
    }
    // Charged to the room bill, so only the checked-in guest's phone may order.
    try {
      const passStay = await requireStayPass(req, { roomId: room._id, hotelId });
      if (String(passStay._id) !== String(roomStay._id)) {
        return res.status(403).json({ success: false, code: "STAY_VERIFICATION_REQUIRED", message: "Confirm your stay to order to this room." });
      }
    } catch (err) {
      return sendStayPassError(res, err);
    }

    roomNumber = room.roomNumber;
    roomId = room._id;
  } else if (orderType === 'takeaway') {
    const { counterToken, pickupMode } = req.body;
    if (typeof counterToken !== 'string' || !COUNTER_TOKEN.test(counterToken)) {
      return res.status(400).json({ success: false, message: "This counter QR is not valid. Please order at the counter." });
    }
    if (pickupMode != null && !['takeaway', 'eatHere'].includes(pickupMode)) {
      return res.status(400).json({ success: false, message: "Choose take away or eat here" });
    }
    const counter = await Hotel.findOne({ _id: hotelId, 'counterQr.token': counterToken }).select('counterQr').lean();
    if (!counter) {
      return res.status(400).json({ success: false, message: "This counter QR is no longer in use. Please order at the counter." });
    }
    if (!counter.counterQr?.isActive) {
      return res.status(409).json({ success: false, code: "COUNTER_PAUSED", message: "Ordering by phone is paused right now. Please order at the counter." });
    }
    const since = new Date(Date.now() - COUNTER_LIMITS.expireAfterMs);
    const [waitingAtHotel, waitingForDevice] = await Promise.all([
      Order.countDocuments({ hotel: hotelId, awaitingCounter: true, status: 'pending', createdAt: { $gte: since } }),
      guestSessionId
        ? Order.countDocuments({ hotel: hotelId, guestSessionId, awaitingCounter: true, status: 'pending', createdAt: { $gte: since } })
        : 0,
    ]);
    if (waitingForDevice >= COUNTER_LIMITS.awaitingPerDevice) {
      return res.status(429).json({ success: false, message: "You already have orders waiting at the counter. Show your pickup number to the staff first." });
    }
    if (waitingAtHotel >= COUNTER_LIMITS.awaitingPerHotel) {
      return res.status(429).json({ success: false, message: "The counter is very busy right now. Please order at the counter." });
    }
  } else {
    return res.status(400).json({
      success: false,
      message: "Order type must be 'dineIn', 'roomService' or 'takeaway'",
    });
  }
  const isCounterOrder = orderType === 'takeaway';

  // Validate and price every line from this hotel's menu (shared rules for
  // all order paths). Done before opening a tab so bad input never opens one.
  let validatedItems;
  let totalPrice;
  try {
    ({ items: validatedItems, totalPrice } = await priceMenuLines({ hotelId, items, ...QR_ORDER_LIMITS, customLines: 'deny' }));
  } catch (err) {
    return sendPricingError(res, err);
  }

  // Resolve the party's session id once so the tab, the order and the socket
  // room all agree on it.
  const resolvedGuestSessionId = guestSessionId || `GUEST-${randomUUID()}`;

  // Dine-in orders bill to the table's open tab (opened on the first order);
  // room orders to the room bill of the stay in that room.
  let diningSession = null;
  if (roomStay) {
    try {
      ({ session: diningSession } = await openStayTab({ hotel, booking: roomStay, source: 'qr' }));
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        message: err.statusCode ? err.message : "Could not open the room bill. Please try again.",
      });
    }
  } else if (tableDoc) {
    try {
      ({ session: diningSession } = await openTableSession({
        hotel,
        table: tableDoc,
        source: 'qr',
        guestSessionId: resolvedGuestSessionId,
        customerName: cleanName || undefined,
        customerPhone: cleanPhone || undefined,
      }));
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        message: err.statusCode ? err.message : "Could not open the table. Please try again.",
      });
    }
  }

  // Generate order number
  let orderNumber;
  const counter = await Counter.findOneAndUpdate(
    { hotel: hotelId },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  orderNumber = counter.seq;

  // Create the order
  const order = new Order({
    orderNumber,
    hotel: hotelId,
    room: roomId,
    roomNumber,
    tableNumber,
    table: tableDoc?._id,
    session: diningSession?._id,
    orderType,
    items: validatedItems,
    totalPrice,
    customerName: partyName,
    customerPhone: cleanPhone || undefined,
    // A room order is made from the verified guest's phone and charged to
    // their stay, so link it to their account (if the booking has one): their
    // portal then lists it and gets the status notices.
    customerId: roomStay?.user || undefined,
    notes,
    priority,
    status: 'pending',
    // Counter orders wait for staff (no bill is opened until they confirm).
    awaitingCounter: isCounterOrder,
    pickupMode: isCounterOrder ? (req.body.pickupMode === 'eatHere' ? 'eatHere' : 'takeaway') : undefined,
    // Guest order specific fields
    isGuestOrder: true,
    orderBy: null,
    orderByName: isCounterOrder ? 'Guest Order (Counter QR)' : 'Guest Order (QR)',
    // Use client-provided sessionId so the socket room already exists;
    // fall back to a cryptographically strong server-generated value (the
    // client's own fallback historically used Math.random(), which is not
    // suitable as an unguessable ownership token).
    guestSessionId: resolvedGuestSessionId,
    idempotencyKey,
  });

  try {
    await order.save();
  } catch (err) {
    // Unique index violation on idempotencyKey: a concurrent duplicate
    // request won the race and already created the order. Return it instead
    // of failing, so a double-tap/retry is transparent to the guest.
    if (err?.code === 11000 && err?.keyPattern?.idempotencyKey) {
      const winner = await Order.findOne({ idempotencyKey });
      if (winner) {
        return res.status(200).json({
          success: true,
          message: "Order already placed",
          order: {
            _id: winner._id,
            orderNumber: winner.orderNumber,
            orderType: winner.orderType,
            tableNumber: winner.tableNumber,
            roomNumber: winner.roomNumber,
            items: winner.items,
            totalPrice: winner.totalPrice,
            status: winner.status,
            guestSessionId: winner.guestSessionId,
            createdAt: winner.createdAt,
          },
        });
      }
    }
    throw err;
  }

  // Refresh the table tab's running bill (best-effort: the tab always
  // recomputes live on read, so a failure here can never mis-bill).
  if (order.session) {
    await recalculateSession(order.session).catch(() => {});
  }

  // Emit socket events to notify staff
  try {
    // Kitchen, waiters and reception: one real-time event per staff socket
    // (dine-in needs table service, room service needs delivery) plus a
    // persisted high-priority notification for waiters + receptionists.
    if (isCounterOrder) {
      announceTakeawayRequest({ hotelId, order }).catch(() => {});
    } else {
      announceGuestOrder({ hotelId, order, extra: { tableNumber, roomNumber } }).catch(() => {});
      confirmOrderToGuest({ order }).catch(() => {});
    }

    // Notify the anonymous QR guest's session room so their tracking
    // view activates immediately without polling
    if (order.guestSessionId) {
      emitToGuestSession(order.guestSessionId, 'order-status-update', {
        orderId: order._id,
        orderNumber: order.orderNumber,
        status: order.status,
      });
    }
  } catch {
    // Socket errors must not fail the order creation
  }

  res.status(201).json({
    success: true,
    message: "Order placed successfully",
    order: {
      _id: order._id,
      orderNumber: order.orderNumber,
      orderType: order.orderType,
      tableNumber: order.tableNumber,
      roomNumber: order.roomNumber,
      items: order.items,
      totalPrice: order.totalPrice,
      status: order.status,
      awaitingCounter: order.awaitingCounter,
      pickupMode: order.pickupMode,
      guestSessionId: order.guestSessionId,
      createdAt: order.createdAt,
    },
  });
});

// @desc    Get order status (for guests to track their order)
// @route   GET /api/guest/order/:orderId
// @access  Public (but requires order ID + the guest's own session ID)
// SECURITY: Anonymous guest orders can only be read by the guestSessionId that
// placed them — an order ID alone is not sufficient. Optional hotelId narrows
// the query further.
export const getGuestOrderStatus = asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { hotelId, guestSessionId } = req.query;

  if (!mongoose.isValidObjectId(orderId) || (hotelId && !mongoose.isValidObjectId(hotelId))
    || typeof guestSessionId !== 'string' || guestSessionId.length > 100) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  const query = { _id: orderId };
  if (hotelId) {
    query.hotel = hotelId;
  }

  const order = await Order.findOne(query)
    .select('orderNumber status paymentStatus items totalPrice orderType tableNumber roomNumber createdAt updatedAt readyAt hotel guestSessionId isGuestOrder awaitingCounter pickupMode cancellationReason');

  // This public endpoint only serves anonymous QR orders, and only to the
  // session that placed them. Staff/portal orders are never readable here —
  // an ObjectId alone must not be sufficient.
  if (!order || !order.isGuestOrder || !guestSessionId || order.guestSessionId !== guestSessionId) {
    return res.status(404).json({
      success: false,
      message: "Order not found",
    });
  }

  res.status(200).json({
    success: true,
    order,
  });
});

// @desc    Call waiter (via QR scan)
// @route   POST /api/guest/call-waiter
// @access  Public
// Persists a WaiterCall (source: guest_qr) and emits 'new-waiter-call' — the
// exact event the staff WaiterCallsPanel already listens to — so anonymous QR
// guests reach the same real-time queue as room-based staff calls.
export const callWaiter = asyncHandler(async (req, res) => {
  const { hotelId, reason, guestName, guestSessionId } = req.body || {};
  if (!optionalText(reason, 300)) {
    return res.status(400).json({ success: false, message: "Reason must be under 300 characters" });
  }
  const table = await resolveCallTable(req, res);
  if (!table) return;

  const lockKey = `${hotelId}:${table.tableNumber}:assistance`;
  const { call, duplicate } = await withCallLock(lockKey, async () => {
    const existing = await findRecentOpenCall(hotelId, table.tableNumber, "assistance");
    if (existing) return { call: existing, duplicate: true };
    const created = await WaiterCall.create({
      hotel: hotelId,
      tableNumber: table.tableNumber,
      source: 'guest_qr',
      guestSessionId: guestSessionId || undefined,
      guestName: guestName?.trim() || undefined,
      requestType: 'assistance',
      priority: 'medium',
      description: reason?.trim() || 'Assistance requested',
      status: 'open',
    });
    return { call: created, duplicate: false };
  });

  if (!duplicate) announceCall(hotelId, call, `Assistance requested at Table ${table.tableNumber}`);

  res.status(duplicate ? 200 : 201).json({
    success: true,
    duplicate,
    message: duplicate ? "A waiter is already on the way" : "Waiter has been notified",
    tableNumber: table.tableNumber,
    callId: call._id,
  });
});

// @desc    Request bill (via QR scan)
// @route   POST /api/guest/request-bill
// @access  Public
// Persists a 'bill' WaiterCall and emits 'new-waiter-call' so the request lands
// in the same staff queue with the count of the table's active orders.
export const requestBill = asyncHandler(async (req, res) => {
  const { hotelId, guestName, guestSessionId } = req.body || {};
  const table = await resolveCallTable(req, res);
  if (!table) return;

  // The bill is the table's current open tab — not every historical order
  // that ever used this table number.
  const tab = await DiningSession.findOne({ table: table._id, isActive: true, type: 'dineIn' }).lean();
  if (!tab) {
    return res.status(409).json({
      success: false,
      message: "There is no open bill on this table yet.",
    });
  }

  const lockKey = `${hotelId}:${table.tableNumber}:bill`;
  const { call, duplicate } = await withCallLock(lockKey, async () => {
    const existing = await findRecentOpenCall(hotelId, table.tableNumber, "bill");
    if (existing) return { call: existing, duplicate: true };
    const { session: liveTab } = await getSessionWithOrders(tab._id, hotelId);
    await markBillRequested(tab._id);
    const { orderCount = 0, total = 0, balance = 0 } = liveTab.totals || {};
    const created = await WaiterCall.create({
      hotel: hotelId,
      tableNumber: table.tableNumber,
      source: 'guest_qr',
      guestSessionId: guestSessionId || undefined,
      guestName: guestName?.trim() || undefined,
      requestType: 'bill',
      priority: 'medium',
      description: `Bill requested — ${orderCount} order${orderCount === 1 ? '' : 's'}, total Rs ${total.toFixed(2)}${balance !== total ? `, due Rs ${balance.toFixed(2)}` : ''}`.slice(0, 500),
      status: 'open',
    });
    return { call: created, duplicate: false };
  });

  if (!duplicate) {
    announceCall(hotelId, call, `Bill requested at Table ${table.tableNumber}`);
    // The front desk settles restaurant bills too, so it gets a saved notice.
    notifyDesk(hotelId, {
      type: 'waiter_call',
      title: `Table ${table.tableNumber} asked for the bill`,
      message: call.description || `Bill requested at Table ${table.tableNumber}`,
      payload: { callId: String(call._id), tableNumber: table.tableNumber, view: 'restaurantBills' },
    }).catch(() => {});
  }

  res.status(duplicate ? 200 : 201).json({
    success: true,
    duplicate,
    message: duplicate ? "Your bill request is already with the waiter" : "Bill request has been sent to the waiter",
    tableNumber: table.tableNumber,
    callId: call._id,
  });
});

// @desc    The current party's running bill for a table (QR guests)
// @route   GET /api/guest/table/:token/tab?guestSessionId=
// @access  Public — but only devices that ordered on the open tab can read it,
//          so a stale photo of the QR code never exposes another party's bill.
export const getTableTab = asyncHandler(async (req, res) => {
  const { token } = req.params;
  const { guestSessionId } = req.query;

  if (!token || !token.startsWith('TBL-') || typeof guestSessionId !== 'string' || guestSessionId.length > 100) {
    return res.status(400).json({ success: false, message: "Invalid request" });
  }

  const table = await HotelTable.findOne({ uniqueToken: token, isActive: true, isQrActive: true }).select('_id hotel tableNumber');
  if (!table) {
    return res.status(404).json({ success: false, message: "Table not found" });
  }

  const open = await DiningSession.findOne({
    table: table._id,
    isActive: true,
    type: 'dineIn',
    guestSessionIds: guestSessionId,
  }).select('_id').lean();

  if (open) {
    const { session, orders } = await getSessionWithOrders(open._id, table.hotel);
    return res.json({ success: true, data: { active: true, tab: serializeForGuest(session, orders) } });
  }

  // Recently settled tab for this device → lets the page show "paid, thank you"
  // after a refresh instead of silently forgetting the meal.
  const recent = await DiningSession.findOne({
    table: table._id,
    type: 'dineIn',
    status: 'closed',
    guestSessionIds: guestSessionId,
    closedAt: { $gte: new Date(Date.now() - 3 * 60 * 60 * 1000) },
  })
    .sort({ closedAt: -1 })
    .select('status tableNumber closedAt receiptNumber totals')
    .lean();

  return res.json({
    success: true,
    data: {
      active: false,
      lastClosed: recent
        ? { receiptNumber: recent.receiptNumber, total: recent.totals?.total || 0, closedAt: recent.closedAt }
        : null,
    },
  });
});

// @desc    Open the counter (takeaway) QR
// @route   GET /api/v1/guest/counter/:token
// @access  Public
export const getCounterByToken = asyncHandler(async (req, res) => {
  const { token } = req.params;
  const guestSessionId = typeof req.query?.guestSessionId === 'string' ? req.query.guestSessionId.trim() : '';
  if (typeof token !== 'string' || !COUNTER_TOKEN.test(token)) {
    return res.status(404).json({ success: false, message: "This QR code is not valid" });
  }
  const hotel = await Hotel.findOne({ 'counterQr.token': token, deletedAt: null })
    .select('name location contact logo counterQr status isActive')
    .lean();
  if (!hotel) {
    return res.status(404).json({ success: false, message: "This QR code is no longer in use. Please order at the counter." });
  }
  if (hotel.status !== 'approved' || !hotel.isActive) {
    return res.status(404).json({ success: false, message: "Restaurant is currently unavailable" });
  }

  // If this phone already has a recent order at this counter, return it right away
  // so re-scanning the QR restores Pickup # without needing a login or cached orderId.
  let activeOrder = null;
  if (GUEST_SESSION_PATTERN.test(guestSessionId)) {
    const cutoff = new Date(Date.now() - ACTIVE_ORDER_WINDOW_MS);
    const deliveredCutoff = new Date(Date.now() - DELIVERED_GRACE_MS);
    activeOrder = await Order.findOne({
      hotel: hotel._id,
      orderType: 'takeaway',
      isGuestOrder: true,
      guestSessionId,
      createdAt: { $gte: cutoff },
      $or: [
        { status: { $in: ['pending', 'confirmed', 'preparing', 'ready'] } },
        { status: 'delivered', updatedAt: { $gte: deliveredCutoff } },
      ],
    })
      .sort({ createdAt: -1 })
      .select('orderNumber status items totalPrice orderType createdAt updatedAt readyAt hotel guestSessionId isGuestOrder awaitingCounter pickupMode cancellationReason')
      .lean();
  }

  res.json({
    success: true,
    data: {
      hotel: {
        _id: hotel._id,
        name: hotel.name,
        logo: hotel.logo || null,
        location: { address: hotel.location?.address, city: hotel.location?.city },
        phone: hotel.contact?.phone || null,
      },
      orderType: 'takeaway',
      // Paused: the page still opens but says to order at the counter.
      open: Boolean(hotel.counterQr?.isActive),
      ...(activeOrder ? { activeOrder } : {}),
    },
  });
});

// @desc    Restore this device's active QR order/table visit (no login required)
// @route   GET /api/v1/guest/active-session?guestSessionId=GUEST-...
// @access  Public (strictly scoped to the unguessable guestSessionId generated on that phone)
export const getActiveGuestSession = asyncHandler(async (req, res) => {
  const guestSessionId = typeof req.query?.guestSessionId === 'string' ? req.query.guestSessionId.trim() : '';
  if (!GUEST_SESSION_PATTERN.test(guestSessionId)) {
    return res.json({ success: true, active: false, visit: null });
  }

  const cutoff = new Date(Date.now() - ACTIVE_ORDER_WINDOW_MS);
  const deliveredCutoff = new Date(Date.now() - DELIVERED_GRACE_MS);

  const [counterOrder, tableTab] = await Promise.all([
    Order.findOne({
      orderType: 'takeaway',
      isGuestOrder: true,
      guestSessionId,
      createdAt: { $gte: cutoff },
      $or: [
        { status: { $in: ['pending', 'confirmed', 'preparing', 'ready'] } },
        { status: 'delivered', updatedAt: { $gte: deliveredCutoff } },
      ],
    })
      .sort({ updatedAt: -1 })
      .select('_id hotel orderNumber status awaitingCounter pickupMode totalPrice createdAt updatedAt')
      .lean(),
    DiningSession.findOne({
      type: 'dineIn',
      isActive: true,
      guestSessionIds: guestSessionId,
      updatedAt: { $gte: cutoff },
    })
      .sort({ updatedAt: -1 })
      .select('_id hotel table tableNumber totals updatedAt')
      .lean(),
  ]);

  const candidates = [];

  if (counterOrder) {
    const hotel = await Hotel.findOne({ _id: counterOrder.hotel, deletedAt: null, isActive: true, status: 'approved' })
      .select('name +counterQr.token')
      .lean();
    if (hotel?.counterQr?.token) {
      candidates.push({
        kind: 'counter',
        route: `/guest/counter/${hotel.counterQr.token}`,
        hotelName: hotel.name,
        orderId: String(counterOrder._id),
        orderNumber: counterOrder.orderNumber,
        pickupMode: counterOrder.pickupMode || 'takeaway',
        awaitingCounter: Boolean(counterOrder.awaitingCounter),
        status: counterOrder.status,
        totalPrice: counterOrder.totalPrice || 0,
        inProgress: counterOrder.status !== 'delivered',
        updatedAt: counterOrder.updatedAt || counterOrder.createdAt,
      });
    }
  }

  if (tableTab?.table) {
    const [table, hotel, latestOrder] = await Promise.all([
      HotelTable.findOne({ _id: tableTab.table, isActive: true, isQrActive: true }).select('uniqueToken tableNumber tableName').lean(),
      Hotel.findOne({ _id: tableTab.hotel, deletedAt: null, isActive: true, status: 'approved' }).select('name').lean(),
      Order.findOne({ session: tableTab._id, status: { $ne: 'cancelled' } })
        .sort({ createdAt: -1 })
        .select('orderNumber status')
        .lean(),
    ]);
    if (table?.uniqueToken && hotel) {
      candidates.push({
        kind: 'table',
        route: `/guest/table/${table.uniqueToken}`,
        hotelName: hotel.name,
        tableLabel: table.tableName || `Table ${table.tableNumber}`,
        orderNumber: latestOrder?.orderNumber || null,
        status: latestOrder?.status || 'open',
        balance: tableTab.totals?.balance ?? 0,
        orderCount: tableTab.totals?.orderCount || 0,
        inProgress: true,
        updatedAt: tableTab.updatedAt,
      });
    }
  }

  if (!candidates.length) {
    return res.json({ success: true, active: false, visit: null });
  }

  // Prefer in-progress visits first, then most recently updated.
  candidates.sort((a, b) => {
    if (a.inProgress !== b.inProgress) return a.inProgress ? -1 : 1;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });

  return res.json({ success: true, active: true, visit: candidates[0] });
});

// @desc    Cancel your own counter order while it is still waiting for staff
// @route   POST /api/v1/guest/order/:orderId/cancel   { guestSessionId }
// @access  Public (only the phone that placed it)
export const cancelGuestCounterOrder = asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { guestSessionId } = req.body || {};
  if (!mongoose.isValidObjectId(orderId) || typeof guestSessionId !== 'string' || !guestSessionId || guestSessionId.length > 100) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  const order = await Order.findOneAndUpdate(
    { _id: orderId, guestSessionId, isGuestOrder: true, awaitingCounter: true, status: 'pending' },
    { $set: { status: 'cancelled', awaitingCounter: false, cancelledAt: new Date(), cancellationReason: 'Cancelled by the customer' } },
    { new: true },
  );
  if (!order) {
    const existing = await Order.findOne({ _id: orderId, guestSessionId, isGuestOrder: true }).select('status').lean();
    if (!existing) return res.status(404).json({ success: false, message: "Order not found" });
    return res.status(409).json({
      success: false,
      message: existing.status === 'cancelled'
        ? "This order is already cancelled"
        : "The kitchen has your order now. Please ask at the counter to change it.",
    });
  }
  announceGuestCancellation({ order, reason: 'Cancelled by the customer before it was confirmed' }).catch(() => {});
  emitToGuestSession(order.guestSessionId, 'order-status-update', { orderId: order._id, orderNumber: order.orderNumber, status: 'cancelled' });
  res.json({ success: true, message: "Order cancelled", order: { _id: order._id, status: order.status } });
});

// @desc    Submit rating & feedback for a collected counter QR order
// @route   POST /api/v1/guest/order/:orderId/feedback
// @access  Public (only the phone session that placed the order)
export const submitGuestCounterFeedback = asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { guestSessionId, rating, tags, comment } = req.body || {};

  if (
    !mongoose.isValidObjectId(orderId) ||
    typeof guestSessionId !== "string" ||
    !GUEST_SESSION_PATTERN.test(guestSessionId)
  ) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }

  const parsedRating = Number(rating);
  if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
    return res.status(400).json({ success: false, message: "Please select a star rating from 1 to 5" });
  }

  if (comment != null && (typeof comment !== "string" || comment.length > 300)) {
    return res.status(400).json({ success: false, message: "Keep feedback under 300 characters" });
  }

  const cleanTags = Array.isArray(tags)
    ? tags
        .filter((t) => typeof t === "string" && t.trim().length > 0 && t.trim().length <= 40)
        .slice(0, 6)
        .map((t) => t.trim())
    : [];

  const order = await Order.findOne({ _id: orderId, guestSessionId, isGuestOrder: true })
    .select("orderNumber status hotel customerName customerPhone")
    .lean();

  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  if (order.status !== "delivered") {
    return res.status(409).json({ success: false, message: "You can rate this order once it has been collected" });
  }

  const hotelDoc = await Hotel.findById(order.hotel).select("name").lean();
  const hotelLabel = hotelDoc?.name || "Hotel Counter";
  const subjectKey = `Counter QR · Pickup #${order.orderNumber} (${hotelLabel})`.slice(0, 150);

  // Idempotent per order so double-submits do not create duplicate inbox rows
  const existing = await Feedback.findOne({
    source: "feedback",
    subject: subjectKey,
    createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
  }).select("_id").lean();

  if (existing) {
    return res.status(200).json({
      success: true,
      message: "Thank you for your feedback!",
      data: { id: existing._id, alreadySubmitted: true },
    });
  }

  const cleanComment = typeof comment === "string" ? comment.trim() : "";
  const lines = [`Rating: ${parsedRating}/5 stars (${hotelLabel}, Pickup #${order.orderNumber})`];
  if (cleanTags.length > 0) lines.push(`Highlights: ${cleanTags.join(", ")}`);
  if (cleanComment) lines.push(`Comment: ${cleanComment}`);

  const created = await Feedback.create({
    fullName: (order.customerName || "Counter Guest").trim().slice(0, 100),
    phoneNo: (order.customerPhone || "Counter QR").trim().slice(0, 30),
    address: hotelLabel.slice(0, 300),
    subject: subjectKey,
    feedback: lines.join("\n"),
    source: "feedback",
    ipAddress: req.ip || req.connection?.remoteAddress,
  });

  notifySuperadmins({
    type: "message",
    title: "New Counter QR feedback",
    message: `${created.fullName} rated ${parsedRating}/5 ★ at ${hotelLabel}`,
    priority: "medium",
    actionUrl: "/messages",
    payload: { messageId: String(created._id), source: "feedback" },
  }).catch(() => {});

  return res.status(201).json({
    success: true,
    message: "Thank you for your feedback!",
    data: { id: created._id },
  });
});
