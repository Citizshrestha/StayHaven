import mongoose from "mongoose";
import crypto from "crypto";
import { claimProof } from "../services/paymentProof.js";
import { HOTEL_CARD_REFUSAL, hotelCardPaymentsAllowed } from "../services/platformFinance.js";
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
import {
  createStripePaymentIntent,
  cancelStripePaymentIntent,
} from "../services/paymentGatewayService.js";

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


/**
 * Create booking with payment
 * REQUIRES AUTHENTICATION - User must be logged in
 * POST /api/public/bookings/create-with-payment
 */
export const createBookingWithPayment = asyncHandler(async (req, res) => {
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
      paymentMethod, // 'esewa', 'khalti', 'card', 'bank'
      // Note: raw card data (number/CVV) is intentionally never accepted
      // here — card payments are collected client-side via Stripe Elements
      // and confirmed through verify-card-payment. See the "card" branch.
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

    // Validate payment method
    if (!["card", "bank", "bank-transfer"].includes(paymentMethod)) {
      throw Object.assign(new Error("Invalid payment method"), { status: 400 });
    }
    // The guest pays the hotel directly; a card would go through StayHaven.
    if (paymentMethod === "card" && !hotelCardPaymentsAllowed()) {
      throw Object.assign(new Error(HOTEL_CARD_REFUSAL), { status: 409 });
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
    // A guest who backs out of the card step ("Change payment method") or reloads and tries
    // again must not be blocked by their OWN unpaid card hold on the same room. Only unpaid card
    // checkouts of this guest are released (they carry a Stripe intent and no payment method yet);
    // a submitted bank transfer or a wallet checkout may already have money in flight and is never touched.
    const releasedIntents = [];
    const ownHolds = await Booking.find({
      user: authenticatedUser._id, room: roomId, status: "Pending", paymentStatus: "unpaid",
      paymentMethod: { $in: [null, ""] }, paymentReference: /^pi_/,
      checkIn: { $lt: new Date(checkOut) }, checkOut: { $gt: new Date(checkIn) },
      paymentHoldExpiresAt: { $gt: new Date() },
    }).session(session);
    for (const hold of ownHolds) {
      hold.paymentHoldExpiresAt = new Date();
      await hold.save({ session });
      releasedIntents.push(hold.paymentReference);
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
    const checkInDate = new Date(checkIn);
    const checkOutDate = new Date(checkOut);
    const nights = Math.ceil((checkOutDate - checkInDate) / (1000 * 60 * 60 * 24));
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
      // Every unpaid online booking holds its room only for a limited time. Card checkouts get
      // 1 hour; manual bank transfers get 48 hours to be verified. Without an expiry a single
      // account could keep a room off the market forever with an unverified transfer.
      paymentHoldExpiresAt: new Date(Date.now() + (paymentMethod === "card" ? 60 : 48 * 60) * 60 * 1000),
      currency: "NPR",
      status: "Pending", // Will be updated to Confirmed after payment
      paymentStatus: "unpaid",
      specialRequests: specialRequests || "",
      bookingSource: "web",
    };

    const [booking] = await Booking.create([bookingData], { session });

    // ============================================
    // 6. PROCESS PAYMENT
    // ============================================
    let paymentResult = null;
    let transactionId = null;

    try {
      if (paymentMethod === "card") {
        // Card payment via Stripe Elements — the browser collects the card
        // number/CVV directly into Stripe's iframe and never sends it to
        // this server (PCI-DSS scope stays with Stripe, not us). We only
        // create a PaymentIntent here; the booking stays "Pending"/"unpaid"
        // until the charge is actually confirmed and verified server-side
        // via POST /api/v1/public/bookings/verify-card-payment (or the
        // Stripe webhook as a backup) — see webhookController.js
        // finalizeStripeBookingPayment, which re-checks the PaymentIntent
        // with Stripe's API before ever marking a booking paid.
        paymentResult = await createStripePaymentIntent({
          amount: totalAmount,
          currency: "npr",
          // Cards only: the checkout confirms in-page (3-D Secure opens in Stripe's overlay), so
          // redirect-based methods that would leave the page can never be offered.
          cardOnly: true,
          metadata: {
            bookingId: booking._id.toString(),
            bookingRef: booking.bookingId,
            hotelName: hotel.name,
          },
        });

        booking.paymentReference = paymentResult.paymentIntentId;
        await booking.save({ session });

        await session.commitTransaction();
        // Superseded checkouts can no longer be paid. Best effort, never blocks the new one.
        releasedIntents.forEach((id) => { cancelStripePaymentIntent(id); });

        return res.status(200).json({
          success: true,
          message: "Booking created. Confirm your card to complete payment.",
          requiresClientConfirmation: true,
          clientSecret: paymentResult.clientSecret,
          simulated: !!paymentResult.simulated,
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
        });
      } else if (paymentMethod === "bank" || paymentMethod === "bank-transfer") {
        // Bank transfer - requires manual verification
        const bankFields = ["accountName", "accountNumber", "bankName", "transactionId"];
        if (
          !bankTransferDetails ||
          bankFields.some((f) => typeof bankTransferDetails[f] !== "string" || !bankTransferDetails[f].trim() || bankTransferDetails[f].length > 100)
        ) {
          throw Object.assign(new Error("Bank transfer details are required"), { status: 400 });
        }

        transactionId = `BANK-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
        // Screenshot of the payment (required), shown to reception.
        const proof = await claimProof({ proofId: bankTransferDetails.proofId, userId: req.user._id, session });

        // Store bank transfer details in payment reference
        booking.paymentMethod = "bank-transfer";
        booking.paymentReference = JSON.stringify({
          transactionId: bankTransferDetails.transactionId,
          accountName: bankTransferDetails.accountName,
          accountNumber: bankTransferDetails.accountNumber,
          bankName: bankTransferDetails.bankName,
        });
        await booking.save({ session });

        // Create payment transaction record (pending verification)
        await PaymentTransaction.create(
          [
            {
              transactionId,
              hotel: hotelId,
              company: hotel.company,
              booking: booking._id,
              amount: totalAmount,
              currency: "NPR",
              method: "bank-transfer",
              type: "capture",
              reference: bankTransferDetails.transactionId,
              ...(proof ? { proof } : {}),
              status: "pending", // Requires manual verification
              processedAt: new Date(),
            },
          ],
          { session }
        );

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
      }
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
      if (/not configured/i.test(paymentError?.message || "")) {
        throw Object.assign(new Error("Card payments are currently unavailable. Please choose another payment method."), { status: 503 });
      }
      // Anything else (gateway SDK, driver) can contain provider details; never echo it to the browser.
      throw Object.assign(new Error("Payment could not be started. Please try again or choose another payment method."), { status: 502 });
    }
  } catch (error) {
    console.error("Booking creation error:", error);
    console.error("Error stack:", error.stack);
    // Only abort if transaction is still active
    if (session.inTransaction()) {
      await session.abortTransaction();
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
