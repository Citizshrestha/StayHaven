import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { AlertTriangle, ChevronLeft, ChevronRight, Download, FileText, Printer, RefreshCw, Search, XCircle } from 'lucide-react';
import { listTaxInvoices, cancelTaxInvoice, saveBillTo, downloadSalesBook, issueRestaurantInvoice } from '../../../../core/api/services/reception.service';
import { getStaffRole } from '../../../../core/utils/authSession';
import { useSocket } from '../../../../core/context/SocketContext';
import { printTaxInvoiceById, issueAndPrintTaxInvoice, printTaxInvoiceInto } from '../../../../shared/billing/printStayBill';
import { bsText, amount, openBillWindow } from '../../../../shared/billing/stayBillDocument';

// Billing → "Tax invoices": the month's invoices (a Nepali month, as VAT returns
// are filed), reprints, cancellation by a manager, the new invoice that
// replaces a cancelled one, and the month's sales book for the accountant.

const SUPERVISORS = ['manager', 'hoteladmin', 'owner'];
const BS_MONTHS = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
const BTN = 'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium disabled:opacity-50';
const FIELD = 'mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-200';
const errText = (err, fallback) => err?.response?.data?.message || fallback;
const adDay = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const shift = ({ year, month }, by) => {
  const i = year * 12 + (month - 1) + by;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
};

function Dialog({ title, onClose, children, labelledBy }) {
  const ref = useRef(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector('input, textarea, button')?.focus();
    const onKey = (e) => { if (e.key === 'Escape') close.current(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); before?.focus?.(); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <h3 id={labelledBy} className="text-lg font-semibold text-slate-900">{title}</h3>
        {children}
      </div>
    </div>
  );
}
Dialog.propTypes = { title: PropTypes.string.isRequired, onClose: PropTypes.func.isRequired, children: PropTypes.node, labelledBy: PropTypes.string.isRequired };

export default function TaxInvoicesPanel({ onChanged }) {
  const role = getStaffRole();
  const supervisor = SUPERVISORS.includes(role);
  const [month, setMonth] = useState(null); // { year, month }; null = this month (the server's)
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [cancelling, setCancelling] = useState(null);
  const [reason, setReason] = useState('');
  const [reissuing, setReissuing] = useState(null);
  const [buyer, setBuyer] = useState({ name: '', address: '', pan: '' });
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const latest = useRef(0);
  const socket = useSocket();
  const subscribe = socket?.subscribe;

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    try {
      const res = await listTaxInvoices({
        ...(month ? { bsYear: month.year, bsMonth: month.month } : {}),
        ...(status !== 'all' ? { status } : {}),
        ...(query ? { search: query } : {}),
      });
      if (request !== latest.current) return;
      setData(res.data);
      setError('');
    } catch (err) {
      if (request !== latest.current) return;
      setError(errText(err, 'Could not load the tax invoices.'));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [month, status, query]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setTimeout(() => setQuery(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  // A check-out anywhere in the hotel adds an invoice.
  useEffect(() => {
    if (!subscribe) return undefined;
    const off = subscribe('booking-update', (e) => { if (e?.type === 'checkout') setTimeout(load, 1500); });
    return () => { if (typeof off === 'function') off(); };
  }, [subscribe, load]);

  const shown = data?.month || month;
  const go = (by) => shown && setMonth(shift(shown, by));

  const doCancel = async () => {
    const note = reason.trim();
    if (note.length < 5) return;
    setBusy(true);
    try {
      const res = await cancelTaxInvoice(cancelling._id, note);
      toast.success(res.message || `Invoice ${cancelling.number} cancelled.`);
      const row = cancelling;
      setCancelling(null);
      setReason('');
      await load();
      onChanged?.();
      // Straight on to the invoice that replaces it.
      setBuyer({ name: row.buyer?.name || '', address: row.buyer?.address || '', pan: row.buyer?.pan || '' });
      setReissuing(row);
    } catch (err) {
      toast.error(errText(err, 'Could not cancel the invoice.'));
    } finally {
      setBusy(false);
    }
  };

  const doReissue = async () => {
    // The print window opens inside the click, before anything is awaited.
    const win = openBillWindow();
    if (!win) {
      toast.error('The browser blocked the print window. Allow pop-ups for this site and try again.');
      return;
    }
    setBusy(true);
    try {
      let done;
      if (reissuing.receiptNumber) {
        const result = await issueRestaurantInvoice(Number(reissuing.receiptNumber), buyer, reissuing.hotelId);
        if (!result.created) toast.info('This receipt was already invoiced. Printing the existing invoice with its original buyer.');
        await printTaxInvoiceInto(win, result.data._id);
        done = true;
      } else {
        await saveBillTo(reissuing.booking, buyer);
        done = await issueAndPrintTaxInvoice(reissuing.booking, { win });
      }
      if (done) {
        setReissuing(null);
        await load();
        onChanged?.();
      }
    } catch (err) {
      win.close();
      toast.error(errText(err, 'Could not save who the invoice is made out to.'));
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    if (!shown) return;
    setExporting(true);
    try {
      const blob = await downloadSalesBook({ bsYear: shown.year, bsMonth: shown.month });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sales-book-${shown.year}-${String(shown.month).padStart(2, '0')}-${BS_MONTHS[shown.month - 1].toLowerCase()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      toast.error(errText(err, 'Could not download the sales book.'));
    } finally {
      setExporting(false);
    }
  };

  const rows = data?.invoices || [];
  const sum = data?.summary;

  return (
    <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="tax-invoices-title">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="tax-invoices-title" className="text-lg font-semibold text-slate-900">Tax invoices</h2>
          <p className="text-sm text-slate-600">Check-out includes room service. For walk-in dining or takeaway, use a closed receipt.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={`${BTN} bg-sky-700 text-white hover:bg-sky-800`} onClick={() => {
            setBuyer({ name: '', address: '', pan: '' });
            setReissuing({ newReceipt: true, receiptNumber: '' });
          }}>Restaurant invoice</button>
          <div className="inline-flex items-center rounded-lg border border-slate-300">
            <button type="button" className={`${BTN} px-2 text-slate-700 hover:bg-slate-50`} onClick={() => go(-1)} disabled={!shown} aria-label="Previous month"><ChevronLeft size={18} aria-hidden="true" /></button>
            <span className="min-w-[8.5rem] px-1 text-center text-sm font-semibold text-slate-900" aria-live="polite">
              {shown ? `${BS_MONTHS[shown.month - 1]} ${shown.year}` : '…'}
            </span>
            <button type="button" className={`${BTN} px-2 text-slate-700 hover:bg-slate-50`} onClick={() => go(1)} disabled={!shown} aria-label="Next month"><ChevronRight size={18} aria-hidden="true" /></button>
          </div>
          {supervisor && (
            <button type="button" className={`${BTN} border border-slate-300 text-slate-700 hover:bg-slate-50`} onClick={exportCsv} disabled={exporting || !shown}>
              <Download size={16} aria-hidden="true" /> {exporting ? 'Preparing…' : 'Sales book (CSV)'}
            </button>
          )}
          <button type="button" className={`${BTN} border border-slate-300 text-slate-700 hover:bg-slate-50`} onClick={load} aria-label="Refresh tax invoices">
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
          </button>
        </div>
      </div>

      {(data?.setupNeeded || []).map((h) => (
        <div key={h.hotel} role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {h.hotelName}’s invoices are missing its {h.missing.join(' and ')}. An owner or hotel admin adds it in Payment Settings → Tax invoice details; invoices issued until then show it as missing.
          </span>
        </div>
      ))}

      <div className="mb-3 flex flex-wrap gap-2">
        <label className="relative min-w-[14rem] flex-1">
          <span className="sr-only">Search invoices</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Invoice no., bill-to name, PAN or booking"
            className="block min-h-[44px] w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-200" />
        </label>
        <label>
          <span className="sr-only">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900">
            <option value="all">All</option>
            <option value="issued">Issued</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>

      {error ? <p role="alert" className="text-sm text-red-600">{error}</p>
        : loading && !data ? <p className="text-sm text-slate-500">Loading…</p>
        : rows.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-slate-500"><FileText size={16} aria-hidden="true" /> No invoices {query || status !== 'all' ? 'match' : 'in this month yet'}. Each check-out adds one.</p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-500">
                  <th className="py-2 pr-3">Invoice no.</th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Bill to</th>
                  <th className="py-2 pr-3">Stay</th>
                  <th className="py-2 pr-3 text-right">VAT</th>
                  <th className="py-2 pr-3 text-right">Total (Rs)</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const cancelled = r.status === 'cancelled';
                  return (
                    <tr key={r._id} className={`border-b border-slate-100 align-top ${cancelled ? 'text-slate-500' : 'text-slate-900'}`}>
                      <td className="py-2.5 pr-3">
                        <span className={`font-semibold tabular-nums ${cancelled ? 'line-through' : ''}`}>{r.number}</span>
                        {r.replacesNumber && <span className="block text-xs text-slate-500">Replaces {r.replacesNumber}</span>}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">{bsText(r.issuedDateBs)}<span className="block text-xs text-slate-500">{adDay(r.issuedAt)}</span></td>
                      <td className="py-2.5 pr-3">{r.buyer?.name || 'Guest'}{r.buyer?.pan && <span className="block text-xs text-slate-500">PAN {r.buyer.pan}</span>}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">{r.receiptNumber ? `Receipt #${r.receiptNumber}` : r.roomNumber ? `Room ${r.roomNumber}` : '—'}<span className="block text-xs text-slate-500">{r.bookingRef}</span></td>
                      <td className="py-2.5 pr-3 text-right tabular-nums">{amount(r.totals?.vat)}</td>
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{amount(r.totals?.total)}</td>
                      <td className="py-2.5 pr-3">
                        {cancelled ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700" title={r.cancelReason}>
                            <XCircle size={12} aria-hidden="true" /> Cancelled
                          </span>
                        ) : (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Issued</span>
                        )}
                        {cancelled && r.cancelReason && <span className="mt-1 block max-w-[14rem] text-xs text-slate-500">{r.cancelReason}</span>}
                        {Number(r.balance) > 0.005 && !cancelled && <span className="mt-1 block text-xs font-medium text-red-600">Rs {amount(r.balance)} due</span>}
                      </td>
                      <td className="py-2.5">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button type="button" className={`${BTN} border border-slate-300 text-slate-700 hover:bg-slate-50`} onClick={() => printTaxInvoiceById(r._id).then((p) => p && load())}
                            aria-label={`Print invoice ${r.number}`}>
                            <Printer size={15} aria-hidden="true" /> {r.printCount > 0 ? 'Print copy' : 'Print'}
                          </button>
                          {cancelled && r.creditNumber && (
                            <button type="button" className={`${BTN} border border-slate-300 text-slate-700`} onClick={() => printTaxInvoiceById(r._id, true)}>
                              <Printer size={15} aria-hidden="true" /> Credit note {r.creditNumber}
                            </button>
                          )}
                          {!cancelled && supervisor && (
                            <button type="button" className={`${BTN} border border-red-200 text-red-700 hover:bg-red-50`} onClick={() => { setReason(''); setCancelling(r); }}>
                              Cancel
                            </button>
                          )}
                          {cancelled && r.replaced === false && (
                            <button type="button" className={`${BTN} bg-sky-700 text-white hover:bg-sky-800`}
                              onClick={() => { setBuyer({ name: r.buyer?.name || '', address: r.buyer?.address || '', pan: r.buyer?.pan || '' }); setReissuing(r); }}>
                              Issue new
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      {sum && rows.length > 0 && (
        <p className="mt-3 text-sm text-slate-600">
          {sum.issued} active invoices shown{sum.cancelled ? `, ${sum.cancelled} cancelled` : ''} · Taxable Rs {amount(sum.taxable)}
          {sum.nonTaxable > 0 ? ` · Non-taxable Rs ${amount(sum.nonTaxable)}` : ''} · VAT Rs {amount(sum.vat)} · <span className="font-semibold text-slate-900">Total Rs {amount(sum.total)}</span>
        </p>
      )}

      {cancelling && (
        <Dialog title={`Cancel invoice ${cancelling.number}?`} labelledBy="ti-cancel-title" onClose={() => !busy && setCancelling(null)}>
          <p className="mt-2 text-sm text-slate-600">
            Cancelling keeps the original invoice and issues a full credit note. No money is returned automatically. You can issue a corrected invoice afterwards.
          </p>
          <label className="mt-4 block text-sm font-medium text-slate-800" htmlFor="ti-cancel-reason">Reason (kept with the invoice)</label>
          <textarea id="ti-cancel-reason" rows={3} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. The company's PAN was missing" className={`${FIELD} py-2`} />
          {reason && reason.trim().length < 5 && <p className="mt-1 text-xs text-red-600">Write at least 5 characters.</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN} border border-slate-300 text-slate-700 hover:bg-slate-50`} onClick={() => setCancelling(null)} disabled={busy}>Keep it</button>
            <button type="button" className={`${BTN} bg-red-700 text-white hover:bg-red-800`} onClick={doCancel} disabled={busy || reason.trim().length < 5}>
              {busy ? 'Cancelling…' : 'Cancel invoice'}
            </button>
          </div>
        </Dialog>
      )}

      {reissuing && (
        <Dialog title={reissuing.newReceipt ? 'Restaurant invoice' : 'Issue the new invoice'} labelledBy="ti-reissue-title" onClose={() => !busy && setReissuing(null)}>
          <p className="mt-2 text-sm text-slate-600">
            {reissuing.newReceipt ? 'Use the receipt number from this hotel. An existing invoice will be reprinted.'
              : reissuing.receiptNumber ? `For receipt #${reissuing.receiptNumber}.` : `For booking ${reissuing.bookingRef}.`}
            {' '}New invoices are dated today. Leave the buyer fields empty for the original guest or walk-in customer.
          </p>
          <div className="mt-4 space-y-3">
            {reissuing.newReceipt && (
              <label className="block text-sm font-medium text-slate-800">Receipt number
                <input className={FIELD} required inputMode="numeric" maxLength={15} value={reissuing.receiptNumber}
                  onChange={(e) => setReissuing({ ...reissuing, receiptNumber: e.target.value.replace(/\D/g, '') })} />
              </label>
            )}
            <label className="block text-sm font-medium text-slate-800">Bill to (name)
              <input className={FIELD} value={buyer.name} maxLength={200} onChange={(e) => setBuyer((b) => ({ ...b, name: e.target.value }))} />
            </label>
            <label className="block text-sm font-medium text-slate-800">PAN (optional)
              <input className={FIELD} value={buyer.pan} inputMode="numeric" maxLength={11} onChange={(e) => setBuyer((b) => ({ ...b, pan: e.target.value }))} />
            </label>
            <label className="block text-sm font-medium text-slate-800">Address (optional)
              <input className={FIELD} value={buyer.address} maxLength={300} onChange={(e) => setBuyer((b) => ({ ...b, address: e.target.value }))} />
            </label>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN} border border-slate-300 text-slate-700 hover:bg-slate-50`} onClick={() => setReissuing(null)} disabled={busy}>Later</button>
            <button type="button" className={`${BTN} bg-sky-700 text-white hover:bg-sky-800`} onClick={doReissue} disabled={busy || (reissuing.newReceipt && !Number(reissuing.receiptNumber))}>
              {busy ? 'Issuing…' : 'Issue and print'}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

TaxInvoicesPanel.propTypes = { onChanged: PropTypes.func };
