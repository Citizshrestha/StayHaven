import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { AlertTriangle, Check, CheckCircle2, ChevronRight, Clock, Copy, Info, Receipt } from 'lucide-react';
import { getStayHavenBills, reportStayHavenPayment } from '../services/paymentSettingsApi';
import useHotelId from '../hooks/useHotelId';
import { PageHeader, Button, Badge, Modal, Input, Select, Textarea, EmptyState, ErrorState, Skeleton } from '../components/ui';
import '../styles/hotel-admin-tokens.css';
import './StayHavenBills.css';

// StayHaven's monthly bill to this hotel: what it is for, where to pay, and
// telling StayHaven once it's paid.
const rs = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (v) => (v ? new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const errMessage = (err, fallback) => err?.response?.data?.message || err?.message || fallback;
const STATUS = {
  due: ['Unpaid', 'warning'], payment_submitted: ['Waiting for StayHaven', 'info'], paid: ['Paid', 'success'],
  no_charge: ['Nothing to pay', 'neutral'], void: ['Cancelled', 'neutral'],
};
const METHODS = [['bank-transfer', 'Bank transfer'], ['qr', 'QR / mobile banking'], ['cash', 'Cash'], ['other', 'Other']];

function CopyValue({ label, value, mono = false }) {
  const [done, setDone] = useState(false);
  return (
    <div className="shb-copy">
      <dt>{label}</dt>
      <dd>
        <span className={mono ? 'shb-mono' : undefined}>{value}</span>
        <button type="button" className="ha-btn ha-btn--ghost ha-btn--sm" aria-label={`Copy ${label}`}
          onClick={async () => { try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* selectable anyway */ } }}>
          {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{done ? 'Copied' : 'Copy'}
        </button>
      </dd>
    </div>
  );
}

function BillModal({ bill, payTo, hotelId, onClose, onUpdated }) {
  const [form, setForm] = useState({ method: 'bank-transfer', reference: '', note: '' });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const canPay = bill.status === 'due';

  const submit = async () => {
    const ref = form.reference.trim();
    const found = {};
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._/-]{3,59}$/.test(ref)) found.reference = 'Enter the transaction ID from your receipt (at least 4 characters)';
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const { data } = await reportStayHavenPayment(hotelId, bill._id, { ...form, reference: ref, note: form.note.trim() });
      toast.success(data.message);
      onUpdated(data.data);
    } catch (err) {
      toast.error(errMessage(err, 'Could not send your payment details'));
      if (err?.response?.status === 409) onUpdated(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} busy={saving} size="lg" title={`StayHaven bill · ${bill.periodLabel}`}
      footer={canPay ? (
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Close</Button>
          <Button onClick={submit} loading={saving}>I have paid</Button>
        </>
      ) : <Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="shb-detail">
        <div className="shb-detail__top">
          <Badge tone={STATUS[bill.status][1]}>{STATUS[bill.status][0]}</Badge>
          {bill.overdue && <Badge tone="danger">Overdue</Badge>}
          <span className="shb-muted">Bill {bill.number} · issued {date(bill.issuedAt)}{['due', 'payment_submitted'].includes(bill.status) && ` · due ${date(bill.dueAt)}`}</span>
        </div>

        <h3 className="shb-h3">Stays booked on StayHaven</h3>
        {bill.lines.length === 0 ? <p className="shb-muted">None this month.</p> : (
          <ul className="shb-lines">
            {bill.lines.map((l) => (
              <li key={String(l.booking)}>
                <div>
                  <span className="shb-mono">{l.reference}</span> · {l.guestName}
                  <span className="shb-muted shb-block">{date(l.checkIn)} – {date(l.checkOut)} · {l.kind === 'late_cancellation'
                    ? <>late cancellation, you kept {rs(l.kept)}</>
                    : <>paid by {l.paymentMethod || 'direct payment'}</>}</span>
                </div>
                <div className="shb-num">
                  {rs(l.commission)}
                  <span className="shb-muted shb-block">{l.ratePercent}% of {rs(l.roomCharge)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <dl className="shb-totals">
          <div><dt>Commission</dt><dd>{rs(bill.commission)}</dd></div>
          {(bill.listingFee > 0 || bill.listingFeeMonthly > 0) && <div><dt>Listing fee{bill.listedDays < bill.daysInMonth ? ` (${bill.listedDays} of ${bill.daysInMonth} days)` : ''}</dt><dd>{rs(bill.listingFee)}</dd></div>}
          <div><dt>VAT {bill.vatRate}%</dt><dd>{rs(bill.vat)}</dd></div>
          <div className="shb-totals__sum"><dt>Total</dt><dd>{rs(bill.total)}</dd></div>
        </dl>
        <p className="shb-muted shb-small">Commission is on the room price only, not on the VAT your guest paid you. For a late cancellation it is only on the money you kept after the refund. Older bookings that were paid online to StayHaven are not here; StayHaven pays those out to you, minus commission.</p>

        {bill.rejections?.length > 0 && bill.status === 'due' && (
          <div className="shb-alert shb-alert--danger" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <div><strong>StayHaven could not find your last payment.</strong> {bill.rejections.at(-1).reason}</div>
          </div>
        )}
        {bill.status === 'payment_submitted' && (
          <div className="shb-alert shb-alert--info" role="status">
            <Clock size={16} aria-hidden="true" />
            <div>You reported paying by {METHODS.find(([v]) => v === bill.payment.method)?.[1] || bill.payment.method}, reference <span className="shb-mono">{bill.payment.reference}</span>. StayHaven will confirm it, usually within 1–2 working days.</div>
          </div>
        )}
        {bill.status === 'paid' && bill.payment && (
          <div className="shb-alert shb-alert--success" role="status">
            <CheckCircle2 size={16} aria-hidden="true" />
            <div>Paid. Reference <span className="shb-mono">{bill.payment.reference}</span>{bill.payment.confirmedAt && `, confirmed ${date(bill.payment.confirmedAt)}`}.</div>
          </div>
        )}

        {canPay && (
          <>
            <h3 className="shb-h3">Pay StayHaven</h3>
            {payTo ? (
              <dl className="shb-payto">
                <CopyValue label="Account name" value={payTo.accountName} />
                <CopyValue label="Bank" value={`${payTo.bankName}${payTo.branch ? `, ${payTo.branch}` : ''}`} />
                <CopyValue label="Account number" value={payTo.accountNumber} mono />
                <CopyValue label="Amount" value={Number(bill.total).toFixed(2)} mono />
                <CopyValue label="Remarks / reference" value={bill.number} mono />
              </dl>
            ) : (
              <p className="shb-alert shb-alert--warning"><Info size={16} aria-hidden="true" /> StayHaven has not added its bank details yet. Contact StayHaven before paying.</p>
            )}
            <p className="shb-muted shb-small">After paying, tell us the transaction ID so we can match it.</p>
            <div className="ha-form-grid">
              <Select label="How you paid" value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
                {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
              <Input label="Transaction ID" value={form.reference} required maxLength={60} autoComplete="off" error={errors.reference}
                onChange={(e) => { setForm((f) => ({ ...f, reference: e.target.value })); setErrors({}); }} placeholder="From your bank receipt" />
              <div className="ha-form-grid__full">
                <Textarea label="Note (optional)" value={form.note} maxLength={300} rows={2} counter onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export default function StayHavenBills() {
  const hotelId = useHotelId();
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    if (!hotelId) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const { data } = await getStayHavenBills(hotelId, { page, limit: 12 });
      setState({ loading: false, error: null, data });
    } catch (err) {
      setState({ loading: false, error: errMessage(err, 'Could not load your StayHaven bills'), data: null });
    }
  }, [hotelId, page]);
  useEffect(() => { load(); }, [load]);

  const header = <PageHeader title="StayHaven Bills" subtitle="What your hotel owes StayHaven each month, and where to pay it." />;
  if (!hotelId) return <div className="shb-page">{header}<EmptyState title="No hotel selected" description="Sign in with an account that is assigned to a hotel." /></div>;
  if (state.loading && !state.data) {
    return <div className="shb-page">{header}<div className="ha-card ha-card--pad"><Skeleton width="40%" height={24} /><Skeleton height={80} style={{ marginTop: 16 }} /></div></div>;
  }
  if (state.error) return <div className="shb-page">{header}<div className="ha-card"><ErrorState description={state.error} onRetry={load} /></div></div>;

  const { data: bills, summary, terms, total, limit } = state.data;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="shb-page">
      {header}
      <div className={`ha-card ha-card--pad shb-summary ${summary.overdue ? 'shb-summary--overdue' : ''}`}>
        <div>
          <p className="shb-muted">Due on issued bills</p>
          <p className="shb-owing">{rs(summary.owing)}</p>
          <p className="shb-muted">
            {summary.owing > 0 ? (summary.overdue ? 'Overdue. Please pay as soon as you can.' : `Next due ${date(summary.nextDueAt)}`) : 'Nothing to pay right now.'}
            {summary.awaitingConfirmation > 0 && ` ${summary.awaitingConfirmation} payment${summary.awaitingConfirmation === 1 ? '' : 's'} waiting for StayHaven to confirm.`}
          </p>
          {summary.unbilled && <p>
            <strong>{rs(summary.unbilled.amount)}</strong> unbilled website commission<br />
            <span className="shb-muted">{summary.unbilled.count} booking{summary.unbilled.count === 1 ? '' : 's'} · {rs(summary.unbilled.roomAmount)} in room charges before VAT</span>
          </p>}
        </div>
        <ul className="shb-terms">
          <li>Paid bookings from the StayHaven website accrue commission at <strong>{terms.commissionRate}%</strong> of the room price before guest VAT. Stays appear on the monthly bill after checkout.</li>
          <li>{terms.listingFee > 0 ? <><strong>{rs(terms.listingFee)}</strong> monthly listing fee</> : 'No monthly listing fee'}</li>
          <li>Plus 13% VAT · pay within <strong>{terms.dueDays} days</strong> · bills arrive on the 1st</li>
        </ul>
      </div>

      {bills.length === 0 ? (
        <div className="ha-card"><EmptyState icon={<Receipt size={26} />} title="No bills yet" description="Your first bill arrives by email on the 1st of next month." /></div>
      ) : (
        <ul className="shb-list" aria-label="Bills">
          {bills.map((b) => (
            <li key={b._id}>
              <button type="button" className="ha-card shb-row" onClick={() => setOpen(b)}>
                <span className="shb-row__main">
                  <span className="shb-row__title">{b.periodLabel}</span>
                  <span className="shb-muted">{b.number} · {b.lines.length} stay{b.lines.length === 1 ? '' : 's'}</span>
                </span>
                <span className="shb-row__side">
                  <span className="shb-row__amount">{rs(b.total)}</span>
                  <span className="shb-row__badges">
                    <Badge tone={STATUS[b.status][1]}>{STATUS[b.status][0]}</Badge>
                    {b.overdue && <Badge tone="danger">Overdue</Badge>}
                  </span>
                  {b.status === 'due' && <span className="shb-muted">Due {date(b.dueAt)}</span>}
                </span>
                <ChevronRight size={18} aria-hidden="true" className="shb-row__chev" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="shb-pager">
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="shb-muted">Page {page} of {pages}</span>
          <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}

      {open && (
        <BillModal bill={open} payTo={state.data.payTo} hotelId={hotelId} onClose={() => setOpen(null)}
          onUpdated={(updated) => { setOpen(updated); load(); }} />
      )}
    </div>
  );
}
