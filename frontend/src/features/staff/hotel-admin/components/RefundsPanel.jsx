import React, { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { RotateCcw, Undo2 } from 'lucide-react';
import { Button, Badge, Table, THead, EmptyState, ErrorState, TableSkeleton, Modal, Input, Select, Segmented, Pagination } from './ui';
import { getHotelRefunds, markHotelRefundReturned } from '../services/billingApi';

// Refunds this hotel owes guests. Guests pay the hotel directly, so when a
// booking is cancelled the hotel sends the money back itself and marks it here.
const rs = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const METHODS = [['khalti', 'Khalti'], ['esewa', 'eSewa'], ['bank-transfer', 'Bank transfer'], ['cash', 'Cash']];
const methodLabel = (m) => METHODS.find(([v]) => v === m)?.[1] || m;
const FILTERS = [{ value: 'open', label: 'To return' }, { value: 'done', label: 'Returned' }];
const PAGE_SIZE = 50;
const REASONS = { guest_request: 'Guest cancelled', hotel_cancel: 'Hotel cancelled', system_error: 'System error', duplicate: 'Duplicate payment', chargeback: 'Chargeback', other: 'Other' };

function ReturnModal({ refund, hotelId, onClose, onDone }) {
  const paidWith = METHODS.some(([v]) => v === refund.booking?.paidWith) ? refund.booking.paidWith : 'bank-transfer';
  const [method, setMethod] = useState(paidWith);
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (method !== 'cash' && reference.trim().length < 3) { setError('Enter the transaction ID or receipt number of the refund'); return; }
    setSaving(true);
    try {
      const res = await markHotelRefundReturned(refund.id, { method, reference: reference.trim() }, hotelId ? { hotelId } : {});
      toast.success(res.message || 'Refund marked as returned');
      onDone();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Could not save it');
      if (err?.response?.status === 409) onDone();
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal isOpen onClose={onClose} busy={saving} title={`Return ${rs(refund.amount)} to ${refund.guest.name}`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} loading={saving}>I have sent it</Button>
        </>
      )}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <p className="ha-body" style={{ margin: 0 }}>
          Send the money from your own {refund.booking?.paidWith === 'khalti' ? 'Khalti merchant account' : refund.booking?.paidWith === 'esewa' ? 'eSewa merchant account' : 'account'} first, ideally the same way the guest paid
          {refund.booking?.paidWith ? ` (${methodLabel(refund.booking.paidWith) || refund.booking.paidWith})` : ''}. Then record it here so the guest is told.
        </p>
        {(refund.guest.phone || refund.guest.email) && (
          <p className="ha-small" style={{ color: 'var(--ha-text-subtle)', margin: 0 }}>Guest: {[refund.guest.phone, refund.guest.email].filter(Boolean).join(' · ')}</p>
        )}
        <Select label="How you sent it" value={method} onChange={(e) => { setMethod(e.target.value); setError(''); }}>
          {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
        <Input label={method === 'cash' ? 'Receipt number' : 'Transaction ID'} hint={method === 'cash' ? 'Optional for cash' : 'From your Khalti, eSewa or bank app'}
          value={reference} onChange={(e) => { setReference(e.target.value); setError(''); }} maxLength={100} autoComplete="off" required={method !== 'cash'} error={error} />
      </div>
    </Modal>
  );
}
ReturnModal.propTypes = { refund: PropTypes.object.isRequired, hotelId: PropTypes.string, onClose: PropTypes.func.isRequired, onDone: PropTypes.func.isRequired };

export default function RefundsPanel({ hotelId, onChanged }) {
  const [filter, setFilter] = useState('open');
  const [state, setState] = useState({ loading: true, error: '', rows: [], page: 1, total: 0 });
  const [returning, setReturning] = useState(null);
  const latestLoad = useRef(0);
  const load = useCallback(async (page = 1) => {
    const request = ++latestLoad.current;
    setState(s => ({ ...s, loading: true, error: '', page }));
    try {
      const res = await getHotelRefunds({ hotelId, status: filter, page, limit: PAGE_SIZE });
      if (request !== latestLoad.current) return;
      if (!Array.isArray(res.data)) throw new Error('Invalid refund list');
      setState({ loading: false, error: '', rows: res.data, page: res.page ?? page, total: res.total ?? res.data.length });
    } catch (e) {
      if (request !== latestLoad.current) return;
      setState({ loading: false, error: e?.response?.data?.message || e?.message || 'Could not load refunds', rows: [], page, total: 0 });
    }
  }, [hotelId, filter]);
  useEffect(() => { load(); }, [load]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <p className="ha-body" style={{ margin: 0, maxWidth: 640 }}>
          Guests pay your hotel directly, so when a booking is cancelled you send the refund back yourself. The amount follows the cancellation policy.
        </p>
        <Segmented options={FILTERS} value={filter} onChange={setFilter} ariaLabel="Refunds to show" />
      </div>
      {state.error ? <ErrorState title="Could not load refunds" description={state.error} onRetry={() => load(state.page)} />
        : state.loading ? (
          <Table minWidth={720}><THead><th>Guest</th><th>Booking</th><th>Amount</th><th>Reason</th><th>Date</th><th /></THead><TableSkeleton rows={3} cols={6} /></Table>
        ) : state.rows.length === 0 ? (
          <EmptyState icon={<RotateCcw size={24} />} title={filter === 'open' ? 'No refunds to send' : 'No refunds returned yet'}
            description={filter === 'open' ? 'When a guest who paid you cancels, the refund you owe them appears here.' : 'Refunds you have sent back appear here.'} />
        ) : (
          <Table minWidth={720}>
            <THead>
              <th scope="col">Guest</th>
              <th scope="col">Booking</th>
              <th scope="col">Amount</th>
              <th scope="col">Reason</th>
              <th scope="col">{filter === 'open' ? 'Cancelled' : 'Returned'}</th>
              <th scope="col"><span className="sr-only">Action</span></th>
            </THead>
            <tbody>
              {state.rows.map((r) => (
                <tr key={r.id}>
                  <td><span className="ha-body-strong">{r.guest.name}</span><br /><span className="ha-small" style={{ color: 'var(--ha-text-subtle)' }}>{r.guest.phone || r.guest.email}</span></td>
                  <td><span className="ha-body-strong">{r.booking?.reference || '—'}</span><br /><span className="ha-small" style={{ color: 'var(--ha-text-subtle)' }}>Paid with {methodLabel(r.booking?.paidWith) || 'direct payment'}</span></td>
                  <td className="ha-money haNum">{rs(r.amount)}</td>
                  <td>{REASONS[r.reason] || r.reason}
                    {r.needsReview && <p className="ha-small">Review other refunds and original receipts before sending money.</p>}
                  </td>
                  <td>{fmtDate(filter === 'open' ? r.requestedAt : r.returnedAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    {r.status === 'to_return' ? (
                      <Button size="sm" onClick={() => setReturning(r)}><Undo2 size={14} aria-hidden="true" /> Mark as returned</Button>
                    ) : r.status === 'returned' ? (
                      <Badge tone="success">{methodLabel(r.refundMethod)}{r.refundReference ? ` · ${r.refundReference}` : ''}</Badge>
                    ) : <Badge tone="neutral">{r.status}</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      {!state.loading && !state.error && state.total > PAGE_SIZE && (
        <Pagination page={state.page} pageSize={PAGE_SIZE} totalItems={state.total} onPageChange={load} itemLabel="refunds" />
      )}
      {returning && (
        <ReturnModal refund={returning} hotelId={hotelId} onClose={() => setReturning(null)}
          onDone={() => { setReturning(null); load(state.page); onChanged?.(); }} />
      )}
    </div>
  );
}
RefundsPanel.propTypes = { hotelId: PropTypes.string, onChanged: PropTypes.func };
