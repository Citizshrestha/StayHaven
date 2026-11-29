import { toast } from 'react-toastify';
import { getInvoices, getInvoicePdf } from '../../../../core/api/services/reception.service';

// The booking's invoice PDF in a new tab. The tab opens before the requests so
// the popup blocker treats it as the click's own window.
export const printBookingInvoice = async (bookingId) => {
  if (!bookingId) return;
  const win = window.open('', '_blank');
  try {
    const res = await getInvoices({ booking: bookingId, limit: 1 });
    const invoice = res?.data?.[0];
    if (!invoice) {
      win?.close();
      toast.info('No invoice yet for this stay. Use Send bill to create one, or Take payment.');
      return;
    }
    const url = URL.createObjectURL(await getInvoicePdf(invoice._id));
    if (win) win.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    win?.close();
    toast.error(err.response?.data?.message || 'Could not open the invoice. Please try again.');
  }
};
