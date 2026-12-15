import { toast } from 'react-toastify';
import { getStayBill, printTaxInvoice, issueTaxInvoice } from '../../core/api/services/reception.service';
import { openBillWindow, printInto } from './stayBillDocument';

// Printing a stay's bill from any staff screen. Each print of a tax invoice is
// counted by the server, which says whether it is the original or a copy.

const errText = (err, fallback) => err?.response?.data?.message || err?.message || fallback;

const blocked = () => {
  toast.error('The browser blocked the print window. Allow pop-ups for this site and try again.');
  return null;
};

/**
 * Prints the stay's tax invoice once it is issued, otherwise the guest folio.
 * Returns { kind: 'tax-invoice', number, copy } or { kind: 'folio', canIssue, cancelled }, or null.
 */
export async function printStayBill(bookingId) {
  if (!bookingId) return null;
  const win = openBillWindow();
  if (!win) return blocked();
  try {
    const { data } = await getStayBill(bookingId);
    if (data.taxInvoice) {
      const printed = await printTaxInvoice(data.taxInvoice._id);
      printInto(win, printed.data);
      return { kind: 'tax-invoice', number: printed.data.number, copy: printed.data.copy };
    }
    printInto(win, data.folio);
    return { kind: 'folio', canIssue: Boolean(data.canIssue), cancelled: (data.cancelled || []).map((c) => c.number) };
  } catch (err) {
    win.close();
    toast.error(errText(err, 'Could not open the bill. Please try again.'));
    return null;
  }
}

/** Prints an issued (or cancelled) tax invoice by its id. */
export async function printTaxInvoiceById(invoiceId) {
  const win = openBillWindow();
  if (!win) return blocked();
  try {
    const printed = await printTaxInvoice(invoiceId);
    printInto(win, printed.data);
    return { number: printed.data.number, copy: printed.data.copy };
  } catch (err) {
    win.close();
    toast.error(errText(err, 'Could not print the invoice. Please try again.'));
    return null;
  }
}

/**
 * Issues a checked-out stay's tax invoice and prints it. Pass `win` when the
 * caller opened the print window itself (it must, if it awaits anything first).
 */
export async function issueAndPrintTaxInvoice(bookingId, { win: given = null } = {}) {
  const win = given || openBillWindow();
  if (!win) return blocked();
  try {
    const issued = await issueTaxInvoice(bookingId);
    const printed = await printTaxInvoice(issued.data._id);
    printInto(win, printed.data);
    toast.success(issued.message || `Tax invoice ${printed.data.number} issued.`);
    return { number: printed.data.number, copy: printed.data.copy };
  } catch (err) {
    win.close();
    toast.error(errText(err, 'Could not issue the tax invoice. Please try again.'));
    return null;
  }
}

/**
 * Prints a tax invoice into a window the caller opened during the click (for
 * printing straight after check-out). Closes the window if that fails.
 */
export async function printTaxInvoiceInto(win, invoiceId) {
  try {
    const printed = await printTaxInvoice(invoiceId);
    printInto(win, printed.data);
    return printed.data;
  } catch (err) {
    win?.close();
    toast.error(errText(err, 'The guest is checked out, but the invoice could not be printed. Print it from Billing → Tax invoices.'));
    return null;
  }
}
