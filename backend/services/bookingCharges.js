import { stayNights } from '../utils/stayNights.js';
import { Invoice } from '../models/invoice.schema.js';
import { PaymentTransaction } from '../models/paymentTransaction.schema.js';
import { WalletPaymentAttempt } from '../models/walletPaymentAttempt.schema.js';

// Keep every billing surface in the same transaction as a stay change.
export async function updateStayCharges(booking, totalAmount, session) {
  const previousTotal = booking.totalAmount;
  const priceChanged = Math.round(totalAmount * 100) !== Math.round(previousTotal * 100);
  if (priceChanged && booking.directHoldKey && !booking.directReceiptAt && booking.status === 'Pending') {
    throw Object.assign(new Error('This room has a bank payment quote. Contact reception before changing the price.'), { status: 409 });
  }
  const invoices = await Invoice.find({ booking: booking._id }).session(session);
  if (priceChanged) {
    // Room-service payments can reference the stay but settle a separate bill.
    const bank = await PaymentTransaction.exists({
      booking: booking._id, type: 'capture', method: 'bank-transfer', status: 'pending', order: null, diningSession: null,
    }).session(session);
    const wallet = !bank && await WalletPaymentAttempt.exists({
      status: { $in: ['initiated', 'pending', 'review'] },
      $or: [
        { targetType: 'booking', targetId: booking._id },
        { targetType: 'invoice', targetId: { $in: invoices.map(invoice => invoice._id) } },
      ],
    }).session(session);
    if (bank || wallet) {
      throw Object.assign(new Error('A payment is being checked. Wait for it to be resolved before changing the stay price.'), { status: 409 });
    }
  }
  booking.totalAmount = Math.round(totalAmount * 100) / 100;
  const paid = booking.paidAmount || (booking.paymentStatus === 'paid' ? previousTotal : 0);
  booking.paidAmount = paid;
  booking.paymentStatus = paid >= booking.totalAmount ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
  if (booking.priceBreakdown?.totalPaisa != null) {
    const taxRate = booking.priceBreakdown.taxRate || 0;
    const totalPaisa = Math.round(booking.totalAmount * 100);
    const subtotalPaisa = Math.round(totalPaisa / (1 + taxRate / 100));
    booking.priceBreakdown = { totalPaisa, subtotalPaisa, taxPaisa: totalPaisa - subtotalPaisa, taxRate };
  }
  for (const invoice of invoices) {
    const delta = booking.totalAmount - previousTotal;
    const rate = invoice.charges.taxRate || 0;
    invoice.charges.room = Math.round((invoice.charges.room + delta / (1 + rate / 100)) * 100) / 100;
    invoice.charges.total = Math.round((invoice.charges.total + delta) * 100) / 100;
    invoice.charges.tax = Math.round((invoice.charges.total - invoice.charges.room - invoice.charges.extras) * 100) / 100;
    invoice.balance = Math.max(0, Math.round((invoice.charges.total - invoice.paid) * 100) / 100);
    invoice.status = invoice.balance === 0 ? 'paid' : invoice.paid > 0 ? 'partial' : 'pending';
    invoice.checkOut = booking.checkOut;
    invoice.checkIn = booking.checkIn;
    invoice.nights = booking.durationNights || stayNights(booking.checkIn, booking.checkOut);
    await invoice.save({ session });
  }
}
