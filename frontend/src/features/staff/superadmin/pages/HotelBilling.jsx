import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import SuperAdminLayout from './SuperAdminLayout';
import ReasonModal from '../components/ReasonModal';
import DeleteConfirmModal from '../components/DeleteConfirmModal';
import { apiError } from '../utils/apiError';
import { formatRs } from '../utils/format';
import {
  listHotelBills, getHotelBillingSettings, saveHotelBillingSettings, listHotelListingFees, setHotelListingFee,
  generateHotelBills, confirmHotelBill, rejectHotelBillPayment, voidHotelBill, resendHotelBill, recalculateHotelBill,
} from '../../../../core/api/services/hotelBilling.service';
import './Finance.css';
import './Memberships.css';
import './HotelBilling.css';

// StayHaven's monthly bills to hotels: commission on stays StayHaven brought
// in that the guest paid to the hotel directly, plus an optional listing fee.
const TABS = [
  { id: 'open', label: 'To collect', empty: 'No unpaid bills. Paid website stays are invoiced on the 1st of the month following checkout.' },
  { id: 'payment_submitted', label: 'Payments to check', empty: 'No hotel has reported a payment that needs checking.' },
  { id: 'overdue', label: 'Overdue', empty: 'Nothing is overdue.' },
  { id: 'paid', label: 'Paid', empty: 'No paid bills yet.' },
  { id: 'all', label: 'All bills', empty: 'No bills yet.' },
  { id: 'settings', label: 'Settings' },
];
const STATUS = {
  due: ['Unpaid', 'hb-due'], payment_submitted: ['Payment to check', 'hb-check'], paid: ['Paid', 'hb-paid'],
  no_charge: ['Nothing due', 'hb-none'], void: ['Cancelled', 'hb-void'],
};
const METHOD = { 'bank-transfer': 'Bank transfer', qr: 'QR payment', cash: 'Cash', other: 'Other' };
const date = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const lastMonthKey = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

function BillDetail({ bill, onClose }) {
  const id = useId();
  const closeRef = useRef(null);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', onKey); };
  }, [onClose]);
  return createPortal(
    <div className="sa-reason-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sa-reason-sheet hb-detail" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}>
        <div className="hb-detail-head">
          <div>
            <p className="mem-sub">{bill.hotelName} · {bill.periodLabel}</p>
            <h2 id={`${id}-t`} className="sa-reason-title">Bill {bill.number}</h2>
          </div>
          <button ref={closeRef} type="button" className="btn-small btn-secondary" onClick={onClose}>Close</button>
        </div>
        <p><span className={`status-badge ${STATUS[bill.status][1]}`}>{STATUS[bill.status][0]}</span>{bill.overdue && <span className="status-badge hb-overdue">Overdue</span>} <span className="mem-sub">Issued {date(bill.issuedAt)} · due {date(bill.dueAt)}</span></p>
        <h3 className="hb-h3">Stays booked on StayHaven ({bill.lines.length})</h3>
        {bill.lines.length === 0 ? <p className="mem-sub">None this month.</p> : (
          <div className="fin-table-wrap">
            <table className="fin-table hb-lines">
              <thead><tr><th>Booking</th><th>Stay</th><th>Paid by</th><th className="fin-num">Room price</th><th className="fin-num">Rate</th><th className="fin-num">Commission</th></tr></thead>
              <tbody>
                {bill.lines.map((l) => (
                  <tr key={String(l.booking)}>
                    <td data-label="Booking"><span className="mem-mono">{l.reference}</span><br /><span className="mem-sub">{l.guestName}</span></td>
                    <td data-label="Stay">{date(l.checkIn)} – {date(l.checkOut)}</td>
                    <td data-label="Paid by">{l.kind === 'late_cancellation' ? `Late cancellation (hotel kept ${formatRs(l.kept)})` : (l.paymentMethod || 'Direct')}</td>
                    <td className="fin-num" data-label="Room price">{formatRs(l.roomCharge)}</td>
                    <td className="fin-num" data-label="Rate">{l.ratePercent}%</td>
                    <td className="fin-num" data-label="Commission">{formatRs(l.commission)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <dl className="hb-totals">
          <div><dt>Commission</dt><dd>{formatRs(bill.commission)}</dd></div>
          <div><dt>Listing fee{bill.listingFeeMonthly > 0 && bill.listedDays < bill.daysInMonth ? ` (${bill.listedDays} of ${bill.daysInMonth} days)` : ''}</dt><dd>{formatRs(bill.listingFee)}</dd></div>
          <div><dt>VAT {bill.vatRate}%</dt><dd>{formatRs(bill.vat)}</dd></div>
          <div className="hb-total"><dt>Total</dt><dd>{formatRs(bill.total)}</dd></div>
        </dl>
        {bill.payment && (
          <p className="hb-note"><strong>Payment:</strong> {METHOD[bill.payment.method] || bill.payment.method}, reference <span className="mem-mono">{bill.payment.reference}</span>
            {bill.payment.submittedAt && <> · reported {date(bill.payment.submittedAt)}</>}{bill.payment.confirmedAt && <> · confirmed {date(bill.payment.confirmedAt)}</>}
            {bill.payment.note && <><br />Note: {bill.payment.note}</>}</p>
        )}
        {bill.rejections.length > 0 && (
          <div className="hb-note"><strong>Payments not found earlier:</strong>
            <ul>{bill.rejections.map((r, i) => <li key={i}>{date(r.at)}: <span className="mem-mono">{r.reference || '—'}</span> · {r.reason}</li>)}</ul>
          </div>
        )}
        {bill.voidReason && <p className="hb-note"><strong>Cancelled:</strong> {bill.voidReason}</p>}
        <p className="mem-sub">Email: {bill.email.sentAt ? `sent ${date(bill.email.sentAt)}` : bill.email.lastError ? `not sent yet (${bill.email.lastError}); retrying automatically` : 'sending…'}</p>
      </div>
    </div>,
    document.body,
  );
}

function FeeEditor({ hotel, defaultFee, onSaved }) {
  const [value, setValue] = useState(hotel.customFee ?? '');
  const [busy, setBusy] = useState(false);
  const save = async (fee) => {
    setBusy(true);
    try {
      const res = await setHotelListingFee(hotel._id, fee);
      toast.success(res.message);
      onSaved(res.data.customFee);
      setValue(res.data.customFee ?? '');
    } catch (e) { toast.error(apiError(e, 'Could not save the fee')); } finally { setBusy(false); }
  };
  return (
    <form className="hb-fee" onSubmit={(e) => { e.preventDefault(); if (value === '') save(null); else save(Number(value)); }}>
      <label className="sr-only" htmlFor={`fee-${hotel._id}`}>Listing fee for {hotel.name}</label>
      <input id={`fee-${hotel._id}`} type="number" min="0" step="0.01" inputMode="decimal" value={value} placeholder={`Default (${formatRs(defaultFee)})`} onChange={(e) => setValue(e.target.value)} />
      <button type="submit" className="btn-small btn-primary" disabled={busy}>Save</button>
      {hotel.customFee !== null && <button type="button" className="btn-small btn-secondary" disabled={busy} onClick={() => save(null)}>Use default</button>}
    </form>
  );
}

function SettingsTab() {
  const [s, setS] = useState(null);
  const [form, setForm] = useState({ listingFee: '', dueDays: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [hotels, setHotels] = useState(null);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [hPage, setHPage] = useState(1);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await getHotelBillingSettings();
      setS(res.data);
      setForm({ listingFee: String(res.data.listingFee), dueDays: String(res.data.dueDays) });
    } catch (e) { setError(apiError(e, 'Could not load billing settings')); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const loadHotels = useCallback(async () => {
    try { setHotels(await listHotelListingFees({ search: search || undefined, page: hPage, limit: 10 })); }
    catch (e) { toast.error(apiError(e, 'Could not load hotels')); }
  }, [search, hPage]);
  useEffect(() => { loadHotels(); }, [loadHotels]);

  const submit = async (e) => {
    e.preventDefault();
    const fee = Number(form.listingFee);
    const days = Number(form.dueDays);
    if (form.listingFee === '' || !Number.isFinite(fee) || fee < 0) { toast.error('Enter a listing fee of Rs 0 or more'); return; }
    if (!Number.isInteger(days) || days < 1 || days > 60) { toast.error('Days to pay must be a whole number from 1 to 60'); return; }
    setSaving(true);
    try {
      const res = await saveHotelBillingSettings({ listingFee: fee, dueDays: days });
      toast.success(res.message);
      await load();
      loadHotels();
    } catch (err) { toast.error(apiError(err, 'Could not save')); } finally { setSaving(false); }
  };

  if (error) return <p className="fin-table-empty">{error} <button type="button" className="btn-small btn-primary" onClick={load}>Try again</button></p>;
  if (!s) return <p className="fin-table-empty">Loading…</p>;
  const pages = hotels ? Math.max(1, Math.ceil(hotels.total / hotels.limit)) : 1;
  return (
    <>
      <form className="fin-panel mem-form" onSubmit={submit}>
        <div className="fin-panel-header">
          <h3>How hotels are billed</h3>
          <p>Paid bookings from the StayHaven website accrue commission on the room price before guest VAT. The hotel receives its bill on the 1st after checkout, including any listing fee and 13% VAT on StayHaven’s charges. Payments collected by StayHaven settle through payouts.</p>
        </div>
        <div className="mem-grid">
          <label>Monthly listing fee (Rs)<input type="number" min="0" step="0.01" inputMode="decimal" value={form.listingFee} onChange={(e) => setForm((f) => ({ ...f, listingFee: e.target.value }))} required />
            <span className="mem-sub">Rs 0 means no fee. Hotels that join mid-month pay for the days they were listed.</span></label>
          <label>Days to pay<input type="number" min="1" max="60" step="1" inputMode="numeric" value={form.dueDays} onChange={(e) => setForm((f) => ({ ...f, dueDays: e.target.value }))} required />
            <span className="mem-sub">Reminders go 3 days before, on the day, and once when overdue.</span></label>
        </div>
        <ul className="hb-facts">
          <li>Commission rate: <strong>{s.commissionRate}%</strong> (change it in <Link to="/system-config">System Configuration</Link>; per-hotel rates are commission rules in Finance).</li>
          <li>Hotels pay to: {s.payTo ? <strong>{s.payTo.accountName}, {s.payTo.bankName}, {s.payTo.accountNumber}</strong> : <span className="hb-warn">no bank account set. Add it in <Link to="/member-management">Memberships → Bank account</Link>, or hotels won’t see where to pay.</span>}</li>
          <li>Automatic billing has run up to: <strong>{s.lastBilledLabel || 'not yet'}</strong>. Next automatic run: <strong>{date(s.nextRunAt)}</strong>.</li>
        </ul>
        <div className="mem-actions"><button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button></div>
      </form>

      <div className="fin-panel">
        <div className="fin-panel-header-row">
          <div className="fin-panel-header"><h3>Listing fee per hotel</h3><p>Leave empty to use the default. Set Rs 0 to waive the fee for one hotel.</p></div>
          <form className="mem-search" role="search" onSubmit={(e) => { e.preventDefault(); setHPage(1); setSearch(q.trim()); }}>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search hotel or city" aria-label="Search hotels" maxLength={80} />
            <button type="submit" className="btn-small btn-primary">Search</button>
          </form>
        </div>
        {!hotels ? <p className="fin-table-empty">Loading…</p> : hotels.data.length === 0 ? <p className="fin-table-empty">No listed hotels match.</p> : (
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead><tr><th>Hotel</th><th>Listed since</th><th>Fee</th></tr></thead>
              <tbody>
                {hotels.data.map((h) => (
                  <tr key={h._id}>
                    <td data-label="Hotel"><strong>{h.name}</strong><br /><span className="mem-sub">{h.city}</span></td>
                    <td data-label="Listed since">{date(h.listedSince)}</td>
                    <td data-label="Fee"><FeeEditor hotel={h} defaultFee={hotels.defaultFee}
                      onSaved={(fee) => setHotels((cur) => ({ ...cur, data: cur.data.map((x) => (x._id === h._id ? { ...x, customFee: fee } : x)) }))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="mem-pager">
            <button type="button" className="btn-small btn-secondary" disabled={hPage <= 1} onClick={() => setHPage((p) => p - 1)}>Previous</button>
            <span>Page {hPage} of {pages}</span>
            <button type="button" className="btn-small btn-secondary" disabled={hPage >= pages} onClick={() => setHPage((p) => p + 1)}>Next</button>
          </div>
        )}
      </div>
    </>
  );
}

const HotelBilling = () => {
  const [tab, setTab] = useState('open');
  const [period, setPeriod] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState(null); // { kind, bill }
  const [detail, setDetail] = useState(null);
  const [genMonth, setGenMonth] = useState(lastMonthKey());
  const requestId = useRef(0);
  const current = TABS.find((t) => t.id === tab);

  const load = useCallback(async () => {
    if (tab === 'settings') return;
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const res = await listHotelBills({ status: tab, period: period || undefined, search: search || undefined, page, limit: 15 });
      if (id === requestId.current) setData(res);
    } catch (e) {
      if (id === requestId.current) setError(apiError(e, 'Could not load hotel bills'));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [tab, period, search, page]);
  useEffect(() => { load(); }, [load]);

  const run = async (call, ok) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call();
      toast.success(res?.message || ok);
      setAction(null);
      load();
    } catch (e) {
      toast.error(apiError(e, 'That did not work. Please try again.'));
      if (e?.response?.status === 409) { setAction(null); load(); }
    } finally { setBusy(false); }
  };

  const onReason = (text) => {
    const { kind, bill } = action;
    if (kind === 'reject') return run(() => rejectHotelBillPayment(bill._id, text), 'Sent back to the hotel');
    if (kind === 'void') return run(() => voidHotelBill(bill._id, text), 'Bill cancelled');
    if (kind === 'markPaid') {
      if (text.length < 4) { toast.error('Enter the transaction ID you see on the bank statement'); return undefined; }
      return run(() => confirmHotelBill(bill._id, { method: 'bank-transfer', reference: text }), 'Marked paid');
    }
    return undefined;
  };
  const REASONS = {
    reject: { title: 'Payment not found?', label: 'What was wrong (sent to the hotel)', confirmText: 'Send back to hotel', description: 'The bill goes back to unpaid and the hotel is emailed this message, for example “No transfer with this reference on our statement.”' },
    void: { title: 'Cancel this bill?', label: 'Reason', confirmText: 'Cancel bill', description: 'The hotel will no longer owe it. Use Recalculate instead if only the amount is wrong.' },
    markPaid: { title: 'Mark this bill paid?', label: 'Transaction ID from StayHaven’s bank statement', confirmText: 'Mark paid', maxLength: 60, description: 'Use this when the hotel paid but did not report it in its dashboard.' },
  };
  const reasonModal = action && REASONS[action.kind];
  const rows = data?.data || [];
  const sum = data?.summary;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <SuperAdminLayout pageTitle="Hotel Bills">
      <div className="finance-page">
        <div className="finance-header">
          <div className="tab-navigation" role="tablist" aria-label="Hotel bill sections">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab-btn ${tab === t.id ? 'active' : ''}`}
                onClick={() => { setTab(t.id); setPage(1); setData(null); }}>
                {t.label}
                {t.id === 'payment_submitted' && sum?.submitted.count > 0 && <span className="mem-count">{sum.submitted.count}</span>}
                {t.id === 'overdue' && sum?.overdue.count > 0 && <span className="mem-count">{sum.overdue.count}</span>}
              </button>
            ))}
          </div>
        </div>

        {tab === 'settings' ? <SettingsTab /> : (
          <>
            {sum && (
              <div className="fin-kpi-grid">
                {sum.unbilled && <div className="fin-kpi-card accent-teal"><div>
                  <p className="fin-kpi-label">Unbilled website commission</p>
                  <h3 className="fin-kpi-value">{formatRs(sum.unbilled.amount)}</h3>
                  <span className="fin-kpi-meta">{sum.unbilled.count} booking{sum.unbilled.count === 1 ? '' : 's'} · {formatRs(sum.unbilled.roomAmount)} in room charges before VAT</span>
                </div></div>}
                <div className="fin-kpi-card accent-amber"><div><p className="fin-kpi-label">Unpaid</p><h3 className="fin-kpi-value">{formatRs(sum.due.amount)}</h3><span className="fin-kpi-meta">{sum.due.count} bill{sum.due.count === 1 ? '' : 's'}</span></div></div>
                <div className="fin-kpi-card accent-red"><div><p className="fin-kpi-label">Overdue</p><h3 className="fin-kpi-value">{formatRs(sum.overdue.amount)}</h3><span className="fin-kpi-meta">{sum.overdue.count} bill{sum.overdue.count === 1 ? '' : 's'}</span></div></div>
                <div className="fin-kpi-card accent-teal"><div><p className="fin-kpi-label">Payments to check</p><h3 className="fin-kpi-value">{sum.submitted.count}</h3><span className="fin-kpi-meta">{formatRs(sum.submitted.amount)}</span></div></div>
                <div className="fin-kpi-card accent-teal"><div><p className="fin-kpi-label">Collected this month</p><h3 className="fin-kpi-value">{formatRs(sum.collectedThisMonth.amount)}</h3><span className="fin-kpi-meta">{sum.collectedThisMonth.count} bill{sum.collectedThisMonth.count === 1 ? '' : 's'}</span></div></div>
              </div>
            )}
            {sum?.emailsNotSent > 0 && <p className="hb-banner">{sum.emailsNotSent} bill email{sum.emailsNotSent === 1 ? ' has' : 's have'} not been delivered yet. They retry automatically; check the email settings on the server if this stays.</p>}

            <div className="fin-panel">
              <div className="fin-panel-header-row hb-toolbar">
                <div className="fin-panel-header"><h3>{current.label}</h3></div>
                <div className="hb-tools">
                  <label className="hb-month">Month<input type="month" value={period} onChange={(e) => { setPeriod(e.target.value); setPage(1); }} aria-label="Filter by month" /></label>
                  {period && <button type="button" className="btn-small btn-secondary" onClick={() => setPeriod('')}>All months</button>}
                  <form className="mem-search" role="search" onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(query.trim()); }}>
                    <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Hotel, bill no. or reference" aria-label="Search bills" maxLength={80} />
                    <button type="submit" className="btn-small btn-primary">Search</button>
                    {search && <button type="button" className="btn-small btn-secondary" onClick={() => { setQuery(''); setSearch(''); setPage(1); }}>Clear</button>}
                  </form>
                </div>
              </div>

              {error ? (
                <p className="fin-table-empty">{error} <button type="button" className="btn-small btn-primary" onClick={load}>Try again</button></p>
              ) : loading && !data ? <p className="fin-table-empty">Loading…</p> : rows.length === 0 ? (
                <p className="fin-table-empty">{search || period ? 'No bills match these filters.' : current.empty}</p>
              ) : (
                <div className="fin-table-wrap" aria-busy={loading}>
                  <table className="fin-table">
                    <thead><tr><th>Hotel</th><th>Month</th><th className="fin-num">Amount</th><th>Due</th><th>Status</th><th>Actions</th></tr></thead>
                    <tbody>
                      {rows.map((b) => (
                        <tr key={b._id}>
                          <td data-label="Hotel"><strong>{b.hotelName}</strong><br /><span className="mem-sub mem-mono">{b.number}</span></td>
                          <td data-label="Month">{b.periodLabel}<br /><span className="mem-sub">{b.lines.length} stay{b.lines.length === 1 ? '' : 's'}</span></td>
                          <td className="fin-num" data-label="Amount">{formatRs(b.total)}</td>
                          <td data-label="Due">{['due', 'payment_submitted'].includes(b.status) ? date(b.dueAt) : '—'}{b.overdue && <><br /><span className="status-badge hb-overdue">Overdue</span></>}</td>
                          <td data-label="Status"><span className={`status-badge ${STATUS[b.status][1]}`}>{STATUS[b.status][0]}</span>
                            {b.payment?.reference && b.status === 'payment_submitted' && <><br /><span className="mem-sub mem-mono">{b.payment.reference}</span></>}
                            {!b.email.sentAt && b.status !== 'void' && <><br /><span className="mem-sub hb-warn">Email not sent</span></>}</td>
                          <td className="fin-actions" data-label="Actions">
                            <button type="button" className="btn-small btn-secondary" onClick={() => setDetail(b)}>View</button>
                            {b.status === 'payment_submitted' && (<>
                              <button type="button" className="btn-small btn-success" disabled={busy} onClick={() => setAction({ kind: 'confirm', bill: b })}>Confirm</button>
                              <button type="button" className="btn-small btn-danger" disabled={busy} onClick={() => setAction({ kind: 'reject', bill: b })}>Not found</button>
                            </>)}
                            {b.status === 'due' && <button type="button" className="btn-small btn-success" disabled={busy} onClick={() => setAction({ kind: 'markPaid', bill: b })}>Mark paid</button>}
                            {['due', 'no_charge'].includes(b.status) && <button type="button" className="btn-small btn-secondary" disabled={busy} onClick={() => setAction({ kind: 'recalc', bill: b })}>Recalculate</button>}
                            {b.status !== 'void' && <button type="button" className="btn-small btn-secondary" disabled={busy} onClick={() => run(() => resendHotelBill(b._id), 'Bill emailed')}>Email again</button>}
                            {['due', 'payment_submitted', 'no_charge'].includes(b.status) && <button type="button" className="btn-small btn-danger" disabled={busy} onClick={() => setAction({ kind: 'void', bill: b })}>Cancel</button>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {data && pages > 1 && (
                <div className="mem-pager">
                  <button type="button" className="btn-small btn-secondary" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</button>
                  <span>Page {page} of {pages}</span>
                  <button type="button" className="btn-small btn-secondary" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
                </div>
              )}
            </div>

            <form className="fin-panel hb-generate" onSubmit={(e) => { e.preventDefault(); if (/^\d{4}-\d{2}$/.test(genMonth)) setAction({ kind: 'generate' }); }}>
              <div className="fin-panel-header"><h3>Create bills by hand</h3><p>Bills are created automatically on the 1st. Use this for a past month that was missed. Hotels that already have a bill for that month are skipped.</p></div>
              <div className="hb-tools">
                <label className="hb-month">Month<input type="month" value={genMonth} max={lastMonthKey()} onChange={(e) => setGenMonth(e.target.value)} required /></label>
                <button type="submit" className="btn-small btn-primary" disabled={busy}>Create bills</button>
              </div>
            </form>
          </>
        )}
      </div>

      {detail && <BillDetail bill={detail} onClose={() => setDetail(null)} />}
      <ReasonModal isOpen={Boolean(reasonModal)} title={reasonModal?.title} description={reasonModal?.description} label={reasonModal?.label}
        confirmText={reasonModal?.confirmText} maxLength={reasonModal?.maxLength || 300} busy={busy} onCancel={() => setAction(null)} onConfirm={onReason} />
      <DeleteConfirmModal
        isOpen={['confirm', 'recalc', 'generate'].includes(action?.kind)}
        onClose={() => setAction(null)}
        onConfirm={() => {
          if (action.kind === 'confirm') run(() => confirmHotelBill(action.bill._id), 'Payment confirmed');
          else if (action.kind === 'recalc') run(() => recalculateHotelBill(action.bill._id), 'Recalculated');
          else run(() => generateHotelBills(genMonth), 'Bills created');
        }}
        isDeleting={busy}
        title={action?.kind === 'confirm' ? 'Confirm this payment?' : action?.kind === 'recalc' ? 'Recalculate this bill?' : `Create bills for ${genMonth}?`}
        message={action?.kind === 'confirm' ? `${action.bill.hotelName} reported paying ${formatRs(action.bill.total)} for ${action.bill.periodLabel}.`
          : action?.kind === 'recalc' ? `${action.bill.hotelName}, ${action.bill.periodLabel}. This bill is cancelled and a new one is made from the bookings as they are now, then emailed.`
            : 'Every listed hotel without a bill for that month gets one by email.'}
        itemName={action?.bill?.payment?.reference || action?.bill?.number || genMonth}
        confirmText={action?.kind === 'confirm' ? 'Confirm payment' : action?.kind === 'recalc' ? 'Recalculate' : 'Create bills'}
        confirmIcon="task_alt"
        tone="success"
        busyText="Working…"
        warningText={action?.kind === 'confirm' ? 'Only confirm after you have seen this exact amount and reference on StayHaven’s bank statement.' : 'Hotels are emailed straight away.'}
      />
    </SuperAdminLayout>
  );
};

export default HotelBilling;
