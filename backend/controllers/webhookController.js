import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger('WebhookController');

// Khalti and eSewa return here after the guest pays the hotel's own account.
export { handleKhaltiCallback, handleEsewaCallback } from './walletPaymentController.js';

/**
 * Verify payment status (for polling)
 * GET /api/webhooks/payment/:bookingId/status
 */
export const verifyPaymentStatus = async (req, res) => {
  try {
    const { bookingId } = req.params;

    if (typeof bookingId !== 'string' || !mongoose.isValidObjectId(bookingId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid booking ID',
      });
    }

    const booking = await Booking.findById(bookingId)
      .select('status paymentStatus paymentMethod paidAmount bookingId')
      .lean();

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found',
      });
    }

    res.json({
      success: true,
      data: {
        bookingId: booking._id,
        bookingRef: booking.bookingId,
        status: booking.status,
        paymentStatus: booking.paymentStatus,
        paymentMethod: booking.paymentMethod,
        paidAmount: booking.paidAmount,
      },
    });
  } catch (error) {
    logger.error('Payment status check error', { error: error.message });
    res.status(500).json({
      success: false,
      message: 'Failed to check payment status',
    });
  }
};
