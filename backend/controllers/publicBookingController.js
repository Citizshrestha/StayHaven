import { stayNights } from '../utils/stayNights.js';
import mongoose from "mongoose";
import crypto from "crypto";
import { claimProof } from "../services/paymentProof.js";
import { Booking } from "../models/booking.schema.js";
import { Room } from "../models/room.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { User } from "../models/user.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { createLogger } from "../utils/logger.js";
import { validateStayDates } from "../services/bookingAvailability.js";
import { bookingQuote } from "../utils/paymentMoney.js";
import { getBookingTaxRate } from "../services/bookingTax.js";
import { getMemberDiscount } from "../services/membershipService.js";
import { acceptsDirectPayment } from "../utils/hotelPayments.js";
import { buildBookingConfirmationPdf } from "../services/bookingConfirmationService.js";
import { announceNewBooking } from "../services/bookingAlerts.js";
import { releaseOwnWalletHolds } from "../services/walletPaymentService.js";
import { pickFreeRoom, hotelHasFreeRoom } from "../services/roomAssignment.js";

const logger = createLogger('PublicBookingController');

// Helper function to generate unique booking ID
const generateBookingId = () => {
  return `BK-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
};

// Helper function to generate unique confirmation code
const generateConfirmationCode = () => {
  return `SH${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
};

// Helper function to validate dates
const validateDates = validateStayDates;


const directBookingView = (booking) => ({
  serverTime: new Date(),
  _id: booking._id, bookingId: booking.bookingId, confirmationCode: booking.confirmationCode,
  status: booking.status, paymentStatus: booking.paymentStatus, totalAmount: booking.totalAmount,
  checkIn: booking.checkIn, checkOut: booking.checkOut, guests: booking.guests,
  paymentHoldExpiresAt: booking.paymentHoldExpiresAt, directReceiptAt: booking.directReceiptAt,
});

// The slip belongs to the original quote even after expiry. Late evidence goes
// to reception without reviving a cancelled booking or taking a new room.
async function recordReceipt(booking, details, userId, session) {
  const fields = ["accountName", "accountNumber", "bankName", "transactionId"];
  if (fields.some((key) => typeof details?.[key] !== "string" || !details[key].trim() || details[key].length > 100)) {
    throw Object.assign(new Error("Bank transfer details are required"), { status: 400 });
  }
  const reference = details.transactionId.trim().toUpperCase();
  const proof = await claimProof({ proofId: details.proofId, userId, session });
  const receivedAt = new Date();
  const late = booking.status !== "Pending" || booking.paymentHoldExpiresAt <= receivedAt;
  booking.paymentMethod = "bank-transfer";
  booking.paymentReference = JSON.stringify({
    transactionId: reference, accountName: details.accountName,
    accountNumber: details.accountNumber, bankName: details.bankName,
  });
  booking.directReceiptAt = receivedAt;
  if (!late) booking.paymentHoldExpiresAt = new Date(receivedAt.getTime() + 48 * 3600000);
  await booking.save({ session });
  const [transaction] = await PaymentTransaction.create([{
    transactionId: 'BANK-' + crypto.randomUUID(), hotel: booking.hotel, company: booking.company,
    booking: booking._id, amount: booking.totalAmount, currency: "NPR", method: "bank-transfer",
    type: "capture", reference, proof, status: "pending",
    ...(late && { notes: "Receipt received after hold expiry. Verify payment and room availability before confirmation." }),
  }], { session });
  return transaction;
}

export const submitBookingReceipt = asyncHandler(async (req, res) => {
  const id = req.params.bookingId;
  if (!mongoose.isValidObjectId(id)) throw Object.assign(new Error("Booking not found"), { status: 404 });
  const details = req.body.bankTransferDetails;
  let booking;
  let transaction;
  let replayed;
  try {
    await mongoose.connection.transaction(async (session) => {
      booking = await Booking.findOne({ _id: id, user: req.user._id, directHoldKey: { $exists: true } }).session(session);
      if (!booking) throw Object.assign(new Error("Booking not found"), { status: 404 });
      replayed = Boolean(booking.directReceiptAt);
      if (replayed) {
        transaction = await PaymentTransaction.findOne({
          booking: id, method: "bank-transfer", type: "capture", reference: String(details?.transactionId || "").trim().toUpperCase(),
        }).session(session);
        if (!transaction) throw Object.assign(new Error("A different receipt was already submitted. Contact the hotel with your booking reference."), { status: 409 });
        return;
      }
      if (booking.paymentStatus !== "unpaid" || !["Pending", "Cancelled"].includes(booking.status)) {
        throw Object.assign(new Error("This booking has changed. Contact the hotel with your booking reference and receipt."), { status: 409 });
      }
      transaction = await recordReceipt(booking, details, req.user._id, session);
    });
  } catch (error) {
    if (error.code === 11000) throw Object.assign(new Error("This receipt is already in use. Contact the hotel with your reference."), { status: 409 });
    throw error;
  }
  if (!replayed) await announceNewBooking(booking._id, { stage: "awaiting_transfer" }).catch(() => logger.warn("Receipt notification failed"));
  return res.status(200).json({
    success: true, requiresVerification: transaction.status === "pending",
    data: { booking: directBookingView(booking), transaction: { status: transaction.status, transactionId: transaction.transactionId } },
  });
});

/**
 * Create booking with payment
 * REQUIRES AUTHENTICATION - User must be logged in
 * POST /api/public/bookings/create-with-payment
 */
export const createBookingWithPayment = asyncHandler(async (req, res) => {
  const holdOnly = req.body.holdOnly === true;
  let directHoldKey;
  let directHoldFingerprint;
  if (holdOnly) {
    const key = req.get("Idempotency-Key");
    if (!req.user || typeof key !== "string" || !/^[a-z0-9-]{16,80}$/i.test(key)) {
      throw Object.assign(new Error("A checkout key is required"), { status: 400 });
    }
    directHoldKey = String(req.user._id) + ":" + key;
    const { hotelId, roomId, checkIn, checkOut, guests, guestName, guestEmail, guestPhone, specialRequests } = req.body;
    directHoldFingerprint = crypto.createHash("sha256").update(JSON.stringify([
      hotelId, roomId, checkIn, checkOut, guests?.adults, guests?.children, guestName, guestEmail, guestPhone, specialRequests,
    ])).digest("hex");
    const existing = await Booking.findOne({ user: req.user._id, directHoldKey }).select("+directHoldFingerprint");
    if (existing) {
      if (existing.directHoldFingerprint !== directHoldFingerprint) {
        throw Object.assign(new Error("This checkout belongs to another stay. Check My bookings."), { status: 409 });
      }
      return res.status(200).json({ success: true, replayed: true, data: { booking: directBookingView(existing) } });
    }
  }
  const bookingTaxRate = await getBookingTaxRate();
  // A guest who gave up on a Khalti / eSewa checkout here and now pays another
  // way must not be locked out by their own unpaid hold when the hotel has no
  // other room left. Done before the transaction: it may ask Khalti / eSewa
  // about that payment. With another room free, the hold is left alone (it may
  // be the guest's other room of a group booking).
  const { hotelId: bodyHotel, checkIn: bodyIn, checkOut: bodyOut, guests: bodyGuests } = req.body || {};
  if (req.user && mongoose.isValidObjectId(String(bodyHotel)) && typeof bodyIn === "string" && typeof bodyOut === "string" &&
      Number.isFinite(+new Date(bodyIn)) && Number.isFinite(+new Date(bodyOut))) {
    const scope = { userId: req.user._id, hotelId: bodyHotel, start: new Date(bodyIn), end: new Date(bodyOut) };
    const guestCount = (Number(bodyGuests?.adults) || 1) + (Number(bodyGuests?.children) || 0);
    if (!(await hotelHasFreeRoom({ hotelId: bodyHotel, start: scope.start, end: scope.end, guestCount }))) await releaseOwnWalletHolds(scope);
  }
  const session = await mongoose.startSession();
  session.startTransaction();

  try {

    // Get authenticated user
    const authenticatedUser = req.user;
    if (!authenticatedUser) {
      console.error('Authentication failed: No user found in request');
      throw Object.assign(new Error("Authentication required to create booking"), { status: 401 });
    }

    logger.debug('Authenticated user:', {
      id: authenticatedUser._id,
      username: authenticatedUser.username,
      email: authenticatedUser.email
    });

    const {
      // Booking details
      hotelId,
      roomId,
      checkIn,
      checkOut,
      guests,
      specialRequests,
      // Guest details (optional - defaults to authenticated user)
      guestName,
      guestEmail,
      guestPhone,
      // Payment details
      paymentMethod, // 'bank' here; Khalti and eSewa go through the wallet flow
      bankTransferDetails, // For bank transfer
    } = req.body;

    // ============================================
    // 1. VALIDATE INPUT
    // ============================================

    if (!hotelId || !roomId || !checkIn || !checkOut || !paymentMethod) {
      const missingFields = [];
      if (!hotelId) missingFields.push('hotelId');
      if (!roomId) missingFields.push('roomId');
      if (!checkIn) missingFields.push('checkIn');
      if (!checkOut) missingFields.push('checkOut');
      if (!paymentMethod) missingFields.push('paymentMethod');

      console.error('Missing required fields:', missingFields);
      throw Object.assign(
        new Error(`Missing required fields: ${missingFields.join(', ')}`),
        { status: 400 }
      );
    }

    // Use authenticated user's details as default, allow override for booking on behalf of others
    const finalGuestName = guestName || authenticatedUser.fullname || authenticatedUser.username;
    const finalGuestEmail = guestEmail || authenticatedUser.email;
    const finalGuestPhone = guestPhone || authenticatedUser.phone || '';

    // Validate guest name
    if (typeof finalGuestName !== "string" || finalGuestName.trim().length < 2) {
      throw Object.assign(new Error("Guest name must be at least 2 characters"), { status: 400 });
    }

    // Validate phone if provided
    let cleanPhone = '';
    if (typeof finalGuestPhone !== "string") throw Object.assign(new Error("Invalid phone number"), { status: 400 });
    if (finalGuestPhone) {
      cleanPhone = finalGuestPhone.replace(/\D/g, "");
      if (cleanPhone && !/^\d{10,}$/.test(cleanPhone)) {
        throw Object.assign(new Error("Invalid phone number format (minimum 10 digits)"), { status: 400 });
      }
    }

    // Validate email
    if (!finalGuestEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(finalGuestEmail)) {
      throw Object.assign(new Error("Valid email is required"), { status: 400 });
    }

    // Validate payment method (Khalti and eSewa are handled by the wallet flow)
    if (!["bank", "bank-transfer"].includes(paymentMethod)) {
      throw Object.assign(new Error("Choose Khalti, eSewa or bank transfer"), { status: 400 });
    }

    // Validate dates
    validateDates(checkIn, checkOut);

    // ============================================
    // 2. VERIFY HOTEL AND ROOM
    // ============================================

    const hotel = await Hotel.findById(hotelId).session(session);
    if (!hotel) {
      console.error('Hotel not found:', hotelId);
      throw Object.assign(new Error("Hotel not found"), { status: 404 });
    }

    if (hotel.status !== 'approved' || hotel.isActive === false) {
      throw Object.assign(new Error('Hotel is unavailable for booking'), { status: 409 });
    }
    if ((paymentMethod === "bank" || paymentMethod === "bank-transfer") && !acceptsDirectPayment(hotel)) {
      throw Object.assign(new Error("This hotel does not accept bank transfer or QR payments yet"), { status: 400 });
    }
    // The room the page showed. It is only a preference: pickFreeRoom() below
    // locks and books it if still free, or another free room otherwise.
    let room = await Room.findOne({ _id: roomId, hotel: hotelId }).session(session);
    if (!room) {
      throw Object.assign(new Error("Room not found"), { status: 404 });
    }

    const adults = guests?.adults ?? 2;
    const children = guests?.children ?? 0;
    if (!Number.isInteger(adults) || adults < 1 || adults > 10 || !Number.isInteger(children) || children < 0 || children > 8 || adults + children > room.maxGuests) {
      throw Object.assign(new Error('Invalid guest count or room capacity exceeded'), { status: 400 });
    }
    // The server picks the room: the one shown if still free, else another free
    // room at the same price or less. Each is locked in this transaction first.
    const shownRoom = room;
    room = await pickFreeRoom({
      hotelId: hotel._id, preferredRoomId: shownRoom._id, start: new Date(checkIn), end: new Date(checkOut),
      guestCount: adults + children, maxPrice: Number(shownRoom.price), company: hotel.company, session,
    });

    // ============================================
    // 3. CALCULATE TOTAL AMOUNT
    // ============================================
    const nights = stayNights(checkIn, checkOut);
    // Members get their plan's discount off the room price, before VAT.
    const memberDiscount = await getMemberDiscount(authenticatedUser._id, { session });
    const priceBreakdown = bookingQuote(room.price, nights, bookingTaxRate, memberDiscount?.percent || 0);
    const totalAmount = priceBreakdown.totalPaisa / 100;

    // ============================================
    // 4. CREATE BOOKING (PENDING STATUS)
    // ============================================
    const bookingId = generateBookingId();
    const confirmationCode = generateConfirmationCode();

    const bookingData = {
      bookingId,
      confirmationCode,
      user: authenticatedUser._id, // Link to authenticated user
      guestInfo: {
        name: finalGuestName,
        phone: cleanPhone,
        email: finalGuestEmail,
      },
      hotel: hotelId,
      company: hotel.company,
      room: room._id,
      checkIn: new Date(checkIn),
      checkOut: new Date(checkOut),
      guests: {
        adults,
        children,
      },
      totalAmount,
      priceBreakdown,
      ...(holdOnly && { directHoldKey, directHoldFingerprint, paymentMethod: "bank-transfer" }),
      paymentHoldExpiresAt: new Date(Date.now() + 15 * 60000),
      currency: "NPR",
      status: "Pending", // Will be updated to Confirmed after payment
      paymentStatus: "unpaid",
      specialRequests: specialRequests || "",
      bookingSource: "web",
    };

    const [booking] = await Booking.create([bookingData], { session });

    if (holdOnly) {
      await session.commitTransaction();
      return res.status(200).json({ success: true, data: { booking: directBookingView(booking) } });
    }

    // Compatibility for existing clients that already have a receipt.
    try {
      const { transactionId } = await recordReceipt(booking, bankTransferDetails, req.user._id, session);
      await session.commitTransaction();
      // The front desk has a transfer to check and a booking to expect.
      announceNewBooking(booking._id, { stage: "awaiting_transfer" }).catch(() => {});

      return res.status(200).json({
        success: true,
        message: "Booking created. Bank transfer details submitted for verification.",
        requiresVerification: true,
        data: {
          booking: {
            _id: booking._id,
            bookingId: booking.bookingId,
            confirmationCode: booking.confirmationCode,
            status: booking.status,
            paymentStatus: booking.paymentStatus,
            totalAmount: booking.totalAmount,
            checkIn: booking.checkIn,
            checkOut: booking.checkOut,
            hotelName: hotel.name,
            hotelAddress: hotel.location?.address,
            roomType: room.roomName || room.title,
            guests: booking.guests,
          },
          transaction: {
            transactionId,
            amount: totalAmount,
            method: "bank-transfer",
            status: "pending",
          },
        },
      });
    } catch (paymentError) {
      logger.error("Payment processing error", { message: paymentError?.message, code: paymentError?.code });
      // Only abort if transaction is still active
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      // A bank-transfer reference is unique per transfer; reusing a receipt for a second booking is refused.
      if (paymentError?.code === 11000) {
        throw Object.assign(new Error("This bank transfer reference has already been used. Enter the reference from your own transfer receipt."), { status: 409 });
      }
      // Validation errors raised on purpose carry their own status and a user-safe message.
      const own = Number.isInteger(paymentError?.status) ? paymentError.status : paymentError?.statusCode;
      if (Number.isInteger(own) && own >= 400 && own < 500) throw Object.assign(paymentError, { status: own });
      // Anything else (gateway SDK, driver) can contain provider details; never echo it to the browser.
      throw Object.assign(new Error("Receipt could not be confirmed. Keep your payment reference and contact the hotel before sending any more money."), { status: 502 });
    }
  } catch (error) {
    logger.warn("Booking creation failed", { code: error.code, status: error.status });
    // Only abort if transaction is still active
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    if (holdOnly && (error.code === 11000 || error.hasErrorLabel?.("TransientTransactionError"))) {
      const existing = await Booking.findOne({ user: req.user._id, directHoldKey, directHoldFingerprint });
      if (existing) return res.status(200).json({ success: true, replayed: true, data: { booking: directBookingView(existing) } });
      throw Object.assign(new Error("Room availability changed. Please check your dates."), { status: 409 });
    }
    if (error.hasErrorLabel?.("TransientTransactionError")) throw Object.assign(new Error("Room availability changed. Please try again."), { status: 409 });
    throw error;
  } finally {
    session.endSession();
  }
});

/**
 * Get booking details by ID
 * Public endpoint - no authentication required
 * GET /api/public/bookings/:bookingId
 */
export const getBookingDetails = asyncHandler(async (req, res) => {
  const { bookingId } = req.params;


  // Find booking by MongoDB _id
  const booking = await Booking.findById(bookingId)
    .populate('hotel', 'name location images')
    .populate('room', 'roomName title price')
    .lean();

  if (!booking) {
    throw Object.assign(new Error("Booking not found"), { status: 404 });
  }

  // Return booking details with confirmation code
  res.status(200).json({
    success: true,
    data: {
      _id: booking._id,
      bookingId: booking.bookingId,
      confirmationCode: booking.confirmationCode,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      paymentMethod: booking.paymentMethod,
      totalAmount: booking.totalAmount,
      paidAmount: booking.paidAmount,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      guests: booking.guests,
      guestInfo: booking.guestInfo,
      hotelId: booking.hotel?._id,
      hotelName: booking.hotel?.name,
      hotelAddress: booking.hotel?.location?.address,
      hotelImage: booking.hotel?.images?.[0],
      roomType: booking.room?.roomName || booking.room?.title,
    },
  });
});

/**
 * Generate booking confirmation PDF
 * Protected by `protect, ownBooking` in publicBookingRoutes.js.
 * GET /api/v1/public/bookings/:bookingId/confirmation-pdf
 */
export const generateBookingConfirmationPDF = asyncHandler(async (req, res) => {
  const { bookingId } = req.params;
  const pdf = await buildBookingConfirmationPdf(bookingId);

  if (!pdf) {
    throw Object.assign(new Error("Booking not found"), { status: 404 });
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=${pdf.filename}`);
  res.send(pdf.buffer);
});
