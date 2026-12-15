import { printStayBill } from '../../../../shared/billing/printStayBill';

// The stay's bill: the guest folio while the guest is in house, the tax
// invoice after check-out (see shared/billing/printStayBill.js).
export const printBookingInvoice = (bookingId) => printStayBill(bookingId);
