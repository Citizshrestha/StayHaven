import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { apiError } from '../utils/apiError';
import { formatRs } from '../utils/format';
import HotelPicker from '../components/HotelPicker';
import ReasonModal from '../components/ReasonModal';
import { getPayouts, createPayout, updatePayoutStatus } from '../../../../core/api/services/finance.service';

const PAGE_SIZE = 15;
const STATUS_LABEL = { pending: 'To pay', scheduled: 'Scheduled', processing: 'Sending', completed: 'Paid', failed: 'Failed' };
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const EMPTY = { hotel: null, from: '', to: '', scheduled: '' };

/**
 * Payouts: money StayHaven itself received for a hotel and still has to pass
 * on. Guests now pay hotels directly, so this is only for older online
 * payments that came into StayHaven's account.
 */
const FinancePayouts = () => {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [showForm, setShowForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState(null); // { kind: 'complete'|'fail', payout }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getPayouts({ page, limit: PAGE_SIZE, ...(status ? { status } : {}) });
      setRows(res.data || []);
      setTotal(res.total || 0);
    } catch (error) {
      toast.error(apiError(error, 'Could not load payouts'));
    } finally {
      setLoading(false);
    }
  }, [page, status]);
  useEffect(() => { load(); }, [load]);

  const move = async (payout, next, extra = {}) => {
    if (busyId) return;
    setBusyId(payout._id);
    try {
      await updatePayoutStatus(payout._id, { status: next, ...extra });
      toast.success(next === 'completed' ? 'Payout marked as paid' : next === 'failed' ? 'Payout marked as failed' : 'Payout updated');
      setAction(null);
      load();
    } catch (error) {
      toast.error(apiError(error, 'Could not update this payout'));
      if (error?.response?.status === 409) { setAction(null); load(); }
    } finally {
      setBusyId(null);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (creating) return;
    if (!form.hotel) { toast.error('Choose a hotel from the list'); return; }
    if (!form.from || !form.to || form.from > form.to) { toast.error('Choose a period whose start is before its end'); return; }
    setCreating(true);
    try {
      await createPayout({
        hotelId: form.hotel.id,
        periodFrom: `${form.from}T00:00:00+05:45`,
        periodTo: `${form.to}T23:59:59.999+05:45`,
        ...(form.scheduled ? { scheduledFor: `${form.scheduled}T10:00:00+05:45` } : {}),
      });
      toast.success(`Payout created for ${form.hotel.name}`);
      setForm(EMPTY);
      setShowForm(false);
      setPage(1);
      load();
    } catch (error) {
      toast.error(apiError(error, 'Could not create the payout'));
    } finally {
      setCreating(false);
    }
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <div className="payouts-tab">
      <div className="fin-panel fin-note">
        <span className="material-symbols-outlined" aria-hidden="true">info</span>
        <p>Guests pay hotels directly, so most hotels never need a payout. Use this only when StayHaven&rsquo;s own account received a guest&rsquo;s payment for a hotel (older online payments). A payout covers stays that checked out in its period, minus StayHaven&rsquo;s commission and VAT.</p>
      </div>

      <div className="fin-panel">
        <div className="fin-panel-header-row">
          <div className="fin-panel-header">
            <h3>Payouts to hotels</h3>
            <p>{total} {total === 1 ? 'payout' : 'payouts'}{status ? ` · ${STATUS_LABEL[status].toLowerCase()}` : ''}</p>
          </div>
          <div className="fin-row-actions">
            <select className="fin-select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Show payouts">
              <option value="">All payouts</option>
              {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button type="button" className="btn-primary" onClick={() => setShowForm((v) => !v)} aria-expanded={showForm}>
              <span className="material-symbols-outlined" aria-hidden="true">{showForm ? 'close' : 'add'}</span>
              {showForm ? 'Close' : 'New payout'}
            </button>
          </div>
        </div>

        {showForm && (
          <form className="mem-form fin-inline-form" onSubmit={submit}>
            <div className="mem-grid">
              <HotelPicker value={form.hotel} onChange={(hotel) => setForm((f) => ({ ...f, hotel }))} required />
              <label>Stays checked out from<input type="date" value={form.from} onChange={set('from')} required /></label>
              <label>Until<input type="date" value={form.to} min={form.from || undefined} onChange={set('to')} required /></label>
              <label>Send on (optional)<input type="date" value={form.scheduled} onChange={set('scheduled')} /></label>
            </div>
            <div className="mem-actions fin-form-actions">
              <button type="submit" className="btn-primary" disabled={creating}>{creating ? 'Working it out…' : 'Create payout'}</button>
              <span className="mem-sub">The amount is worked out from the stays StayHaven was paid for. If there are none, nothing is created.</span>
            </div>
          </form>
        )}

        {loading && !rows.length ? (
          <p className="fin-table-empty">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="fin-table-empty">{status ? 'No payouts with this status.' : 'No payouts. Hotels are paid by their guests directly.'}</p>
        ) : (
          <div className="fin-table-wrap" aria-busy={loading}>
            <table className="fin-table">
              <thead>
                <tr><th>Hotel</th><th>Stays checked out</th><th className="fin-num">Stays</th><th className="fin-num">Guests paid</th><th className="fin-num">Commission + VAT</th><th className="fin-num">To pay hotel</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const busy = busyId === p._id;
                  return (
                    <tr key={p._id}>
                      <td className="fin-hotel-name" data-label="Hotel">{p.hotel?.name || 'Hotel removed'}</td>
                      <td data-label="Period">{day(p.period?.from)} – {day(p.period?.to)}</td>
                      <td className="fin-num" data-label="Stays">{p.totalBookings ?? '—'}</td>
                      <td className="fin-num" data-label="Guests paid">{formatRs(p.grossRevenue)}</td>
                      <td className="fin-num fin-commission" data-label="Commission + VAT">{formatRs((p.platformCommission || 0) + (p.taxes || 0))}</td>
                      <td className="fin-num fin-payout" data-label="To pay hotel">{formatRs(p.netPayout)}</td>
                      <td data-label="Status">
                        <span className={`status-badge status-${p.status}`}>{STATUS_LABEL[p.status] || p.status}</span>
                        {p.status === 'scheduled' && p.scheduledFor && <><br /><span className="mem-sub">Send {day(p.scheduledFor)}</span></>}
                        {p.status === 'completed' && <><br /><span className="mem-sub">{day(p.processedAt)}{p.transactionRef ? ` · ${p.transactionRef}` : ''}</span></>}
                        {p.status === 'failed' && p.notes && <><br /><span className="mem-sub">{p.notes}</span></>}
                      </td>
                      <td className="fin-actions" data-label="Actions">
                        {['pending', 'scheduled'].includes(p.status) && (
                          <button type="button" className="btn-small btn-primary" disabled={busy} onClick={() => move(p, 'processing')}>{busy ? 'Saving…' : 'Start sending'}</button>
                        )}
                        {p.status === 'processing' && (<>
                          <button type="button" className="btn-small btn-success" disabled={busy} onClick={() => setAction({ kind: 'complete', payout: p })}>Mark paid</button>
                          <button type="button" className="btn-small btn-danger" disabled={busy} onClick={() => setAction({ kind: 'fail', payout: p })}>Failed</button>
                        </>)}
                        {p.status === 'failed' && (
                          <button type="button" className="btn-small btn-primary" disabled={busy} onClick={() => move(p, 'pending')}>{busy ? 'Saving…' : 'Try again'}</button>
                        )}
                        {p.status === 'completed' && '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pages > 1 && (
          <div className="mem-pager">
            <button type="button" className="btn-small btn-secondary" disabled={page <= 1 || loading} onClick={() => setPage((n) => n - 1)}>Previous</button>
            <span>Page {page} of {pages}</span>
            <button type="button" className="btn-small btn-secondary" disabled={page >= pages || loading} onClick={() => setPage((n) => n + 1)}>Next</button>
          </div>
        )}
      </div>

      <ReasonModal
        isOpen={Boolean(action)}
        title={action?.kind === 'complete' ? `Mark ${formatRs(action?.payout?.netPayout)} as paid?` : 'Mark this payout as failed?'}
        description={action?.kind === 'complete'
          ? `Only after the money has left StayHaven's bank for ${action?.payout?.hotel?.name || 'the hotel'}. A paid payout can't be reopened.`
          : 'Say what went wrong, for example "Account number rejected by the bank". You can try again afterwards.'}
        label={action?.kind === 'complete' ? 'Bank transfer reference' : 'What went wrong'}
        confirmText={action?.kind === 'complete' ? 'Mark paid' : 'Mark failed'}
        maxLength={action?.kind === 'complete' ? 100 : 300}
        busy={Boolean(busyId)}
        onCancel={() => setAction(null)}
        onConfirm={(text) => (action?.kind === 'complete'
          ? move(action.payout, 'completed', { transactionRef: text })
          : move(action.payout, 'failed', { notes: text }))}
      />
    </div>
  );
};

export default FinancePayouts;
