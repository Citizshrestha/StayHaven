import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import SuperAdminLayout from './SuperAdminLayout';
import ReasonModal from '../components/ReasonModal';
import DeleteConfirmModal from '../components/DeleteConfirmModal';
import { apiError } from '../utils/apiError';
import { formatRs } from '../utils/format';
import {
  listMemberships, approveMembershipTransfer, rejectMembershipTransfer, cancelMemberMembership,
  extendMemberMembership, resolveMembershipReview, getMembershipBankAccount, saveMembershipBankAccount, getMembershipProof,
} from '../../../../core/api/services/membership.service';
import './Finance.css';
import './Memberships.css';

const TABS = [
  { id: 'members', label: 'Members', status: 'current', empty: 'No active members yet. Members appear here once they join a plan.' },
  { id: 'transfers', label: 'Bank transfers', status: 'awaiting_verification', empty: 'No bank transfers are waiting for approval.' },
  { id: 'review', label: 'Needs review', status: 'review', empty: 'No payments need review.' },
  { id: 'all', label: 'All purchases', status: 'all', empty: 'No membership purchases yet.' },
  { id: 'account', label: 'Bank account' },
];

const STATUS_LABEL = {
  active: 'Active', awaiting_verification: 'Awaiting approval', pending_payment: 'Payment pending', review: 'Needs review',
  rejected: 'Rejected', failed: 'Failed', cancelled: 'Cancelled', expired: 'Ended', superseded: 'Renewed',
};
const METHOD_LABEL = { khalti: 'Khalti', esewa: 'eSewa', card: 'Card', 'bank-transfer': 'Bank transfer' };

const date = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

// The member's transfer screenshot: a private signed link, or an image the
// server keeps itself, loaded with the admin's session.
const TransferProof = ({ row, large = false }) => {
  const [blobSrc, setBlobSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  const fromServer = !row.proofUrl && row.proofPath ? row.id : null;
  useEffect(() => {
    if (!fromServer) return undefined;
    let url = null;
    let live = true;
    setFailed(false);
    getMembershipProof(fromServer)
      .then((blob) => { if (live) { url = URL.createObjectURL(blob); setBlobSrc(url); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); setBlobSrc(null); };
  }, [fromServer]);
  if (!row.proofUrl && !row.proofPath) {
    return large ? <p className="mem-sub">No screenshot was attached (submitted before screenshots were required). Check the bank statement for the reference.</p> : null;
  }
  const src = row.proofUrl || blobSrc;
  if (!src) return <span className="mem-sub">{failed ? 'Screenshot couldn’t load' : 'Loading screenshot…'}</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" className={large ? 'mem-proof mem-proof--large' : 'mem-proof'} aria-label="Open the member's transfer screenshot in a new tab">
      <img src={src} alt="Member's bank transfer screenshot" loading="lazy" referrerPolicy="no-referrer" />
      {large ? <span>Open full size</span> : <span>Screenshot</span>}
    </a>
  );
};

const EMPTY_ACCOUNT = { enabled: false, accountName: '', bankName: '', accountNumber: '', branch: '' };

const BankAccountForm = () => {
  const [form, setForm] = useState(EMPTY_ACCOUNT);
  const [state, setState] = useState('loading'); // loading | ready | error
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const res = await getMembershipBankAccount();
      setForm({ ...EMPTY_ACCOUNT, ...res.data });
      setState('ready');
    } catch (error) {
      toast.error(apiError(error, 'Could not load the bank account'));
      setState('error');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await saveMembershipBankAccount(form);
      setForm({ ...EMPTY_ACCOUNT, ...res.data });
      toast.success('Bank account saved');
    } catch (error) {
      toast.error(apiError(error, 'Could not save the bank account'));
    } finally { setSaving(false); }
  };

  if (state === 'loading') return <p className="fin-table-empty">Loading…</p>;
  if (state === 'error') return <p className="fin-table-empty">We couldn’t load this. <button type="button" className="btn-small btn-primary" onClick={load}>Try again</button></p>;

  return (
    <form className="fin-panel mem-form" onSubmit={submit}>
      <div className="fin-panel-header">
        <h3>StayHaven bank account</h3>
        <p>Guests who pay for a membership by bank transfer are shown these details. Hotel accounts are separate and are set by each hotel.</p>
      </div>
      <label className="mem-check">
        <input type="checkbox" checked={form.enabled} onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))} />
        <span>Accept membership payments by bank transfer</span>
      </label>
      <div className="mem-grid">
        <label>Account name<input value={form.accountName} onChange={set('accountName')} maxLength={120} required={form.enabled} autoComplete="off" /></label>
        <label>Bank name<input value={form.bankName} onChange={set('bankName')} maxLength={120} required={form.enabled} autoComplete="off" /></label>
        <label>Account number<input value={form.accountNumber} onChange={set('accountNumber')} maxLength={64} required={form.enabled} inputMode="numeric" autoComplete="off" /></label>
        <label>Branch (optional)<input value={form.branch} onChange={set('branch')} maxLength={120} autoComplete="off" /></label>
      </div>
      <div className="mem-actions">
        <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save account'}</button>
      </div>
    </form>
  );
};

const Memberships = () => {
  const [tab, setTab] = useState('members');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState(null); // { kind, row }
  const requestId = useRef(0);

  const current = TABS.find((t) => t.id === tab);

  const load = useCallback(async () => {
    if (!current.status) return;
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const res = await listMemberships({ status: current.status, q: search || undefined, page, limit: 15 });
      if (id === requestId.current) setData(res.data);
    } catch (e) {
      if (id === requestId.current) setError(apiError(e, 'Could not load memberships'));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [current.status, search, page]);

  useEffect(() => { load(); }, [load]);

  const switchTab = (id) => { setTab(id); setPage(1); setData(null); };

  const run = async (call, success) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call();
      toast.success(res?.message || success);
      setAction(null);
      load();
    } catch (e) {
      toast.error(apiError(e, 'That did not work. Please try again.'));
      if (e?.response?.status === 409) { setAction(null); load(); } // someone else already handled it
    } finally { setBusy(false); }
  };

  const confirm = (text) => {
    const { kind, row } = action;
    if (kind === 'reject') return run(() => rejectMembershipTransfer(row.id, text), 'Transfer rejected');
    if (kind === 'cancel') return run(() => cancelMemberMembership(row.id, text), 'Membership cancelled');
    if (kind === 'activate') return run(() => resolveMembershipReview(row.id, 'activate', text), 'Membership activated');
    if (kind === 'fail') return run(() => resolveMembershipReview(row.id, 'reject', text), 'Marked failed');
    if (kind === 'extend') {
      const days = Number(text);
      if (!Number.isInteger(days) || days < 1 || days > 366) { toast.error('Enter a whole number of days from 1 to 366.'); return undefined; }
      return run(() => extendMemberMembership(row.id, days), 'Membership extended');
    }
    return undefined;
  };

  const MODALS = {
    reject: { title: 'Reject this transfer?', label: 'Reason (shown to the member)', confirmText: 'Reject transfer', description: 'Say what was wrong, for example “No transfer with this reference in the bank statement.”' },
    cancel: { title: 'Cancel this membership?', label: 'Reason', confirmText: 'Cancel membership', description: 'The member loses the discount immediately. Refund them by hand if one is due.' },
    activate: { title: 'Activate this membership?', label: 'Note (what you checked)', confirmText: 'Activate', description: 'Only do this after you have confirmed the money reached StayHaven.' },
    fail: { title: 'Mark this payment as failed?', label: 'Note', confirmText: 'Mark failed', description: 'Check the payment provider first. If the outcome is still unknown, leave it under review. Only refund money you confirmed was received and has not already been returned.' },
    extend: { title: 'Extend this membership', label: 'Days to add (1 to 366)', confirmText: 'Extend', maxLength: 3, description: 'Adds free days to the end date, for example as an apology.' },
  };
  const modal = action && MODALS[action.kind];

  const rows = data?.items || [];

  return (
    <SuperAdminLayout pageTitle="Memberships">
      <div className="finance-page">
        <div className="finance-header">
          <Link to="/contentmanagement?tab=memberships" className="btn-secondary mem-plans-link">
            <span className="material-symbols-outlined" aria-hidden="true">edit</span>
            Edit plans and prices
          </Link>
          <div className="tab-navigation" role="tablist" aria-label="Membership sections">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab-btn ${tab === t.id ? 'active' : ''}`} onClick={() => switchTab(t.id)}>
                {t.label}
                {t.id === 'transfers' && data?.stats?.awaitingVerification > 0 && <span className="mem-count">{data.stats.awaitingVerification}</span>}
              </button>
            ))}
          </div>
        </div>

        {tab === 'account' ? <BankAccountForm /> : (
          <>
            {data?.stats && (
              <div className="fin-kpi-grid">
                <div className="fin-kpi-card accent-teal"><div><p className="fin-kpi-label">Active members</p><h3 className="fin-kpi-value">{data.stats.activeMembers}</h3></div></div>
                <div className="fin-kpi-card accent-amber"><div><p className="fin-kpi-label">Awaiting approval</p><h3 className="fin-kpi-value">{data.stats.awaitingVerification}</h3></div></div>
                <div className="fin-kpi-card accent-teal"><div><p className="fin-kpi-label">Membership sales</p><h3 className="fin-kpi-value">{formatRs(data.stats.revenue)}</h3><span className="fin-kpi-meta">All time, StayHaven&rsquo;s income</span></div></div>
              </div>
            )}

            <div className="fin-panel">
              <div className="fin-panel-header-row">
                <div className="fin-panel-header"><h3>{current.label}</h3></div>
                <form className="mem-search" onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(query.trim()); }} role="search">
                  <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or email" aria-label="Search members" maxLength={80} />
                  <button type="submit" className="btn-small btn-primary">Search</button>
                  {search && <button type="button" className="btn-small btn-secondary" onClick={() => { setQuery(''); setSearch(''); setPage(1); }}>Clear</button>}
                </form>
              </div>

              {error ? (
                <p className="fin-table-empty">{error} <button type="button" className="btn-small btn-primary" onClick={load}>Try again</button></p>
              ) : loading && !data ? (
                <p className="fin-table-empty">Loading…</p>
              ) : rows.length === 0 ? (
                <p className="fin-table-empty">{search ? 'No one matches that search.' : current.empty}</p>
              ) : (
                <div className="fin-table-wrap" aria-busy={loading}>
                  <table className="fin-table">
                    <thead>
                      <tr><th>Member</th><th>Plan</th><th>Amount</th><th>Method</th><th>Status</th><th>Valid until</th><th>Actions</th></tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id}>
                          <td data-label="Member"><strong>{row.member?.name || 'Deleted user'}</strong><br /><span className="mem-sub">{row.member?.email}</span></td>
                          <td data-label="Plan">{row.tierName}<br /><span className="mem-sub">{row.discountPercent}% off · {row.billingCycle}</span></td>
                          <td className="fin-num" data-label="Amount">{formatRs(row.price)}</td>
                          <td data-label="Method">
                            {METHOD_LABEL[row.method] || row.method}
                            {row.bankReference && <><br /><span className="mem-sub mem-mono">{row.bankReference}</span></>}
                            {row.method === 'bank-transfer' && <><br /><TransferProof row={row} /></>}
                          </td>
                          <td data-label="Status"><span className={`status-badge mem-status-${row.status}`}>{STATUS_LABEL[row.status] || row.status}</span>{row.rejectReason && <><br /><span className="mem-sub">{row.rejectReason}</span></>}</td>
                          <td data-label="Valid until">{row.status === 'active' ? <>{date(row.endsAt)}<br /><span className="mem-sub">{row.daysLeft} day{row.daysLeft === 1 ? '' : 's'} left</span></> : date(row.endsAt)}</td>
                          <td className="fin-actions" data-label="Actions">
                            {row.status === 'awaiting_verification' && (<>
                              <button type="button" className="btn-small btn-success" disabled={busy} onClick={() => setAction({ kind: 'approve', row })}>Approve</button>
                              <button type="button" className="btn-small btn-danger" disabled={busy} onClick={() => setAction({ kind: 'reject', row })}>Reject</button>
                            </>)}
                            {row.status === 'review' && (<>
                              <button type="button" className="btn-small btn-success" disabled={busy} onClick={() => setAction({ kind: 'activate', row })}>Activate</button>
                              <button type="button" className="btn-small btn-danger" disabled={busy} onClick={() => setAction({ kind: 'fail', row })}>Mark failed</button>
                            </>)}
                            {row.status === 'active' && (<>
                              <button type="button" className="btn-small btn-primary" disabled={busy} onClick={() => setAction({ kind: 'extend', row })}>Extend</button>
                              <button type="button" className="btn-small btn-danger" disabled={busy} onClick={() => setAction({ kind: 'cancel', row })}>Cancel</button>
                            </>)}
                            {!['awaiting_verification', 'review', 'active'].includes(row.status) && '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {data && data.pages > 1 && (
                <div className="mem-pager">
                  <button type="button" className="btn-small btn-secondary" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</button>
                  <span>Page {data.page} of {data.pages}</span>
                  <button type="button" className="btn-small btn-secondary" disabled={page >= data.pages || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <ReasonModal
        isOpen={Boolean(modal)}
        title={modal?.title}
        description={modal?.description}
        label={modal?.label}
        confirmText={modal?.confirmText}
        maxLength={modal?.maxLength || 300}
        busy={busy}
        onCancel={() => setAction(null)}
        onConfirm={confirm}
      />
      <DeleteConfirmModal
        isOpen={action?.kind === 'approve'}
        onClose={() => setAction(null)}
        onConfirm={() => run(() => approveMembershipTransfer(action.row.id), 'Transfer approved')}
        isDeleting={busy}
        title="Approve this transfer?"
        message={action?.row ? `${action.row.member?.name || 'This member'} paid ${formatRs(action.row.price)} for ${action.row.tierName}. Reference: ${action.row.bankReference}.` : ''}
        itemName={action?.row?.bankReference || ''}
        confirmText="Approve and start membership"
        confirmIcon="task_alt"
        tone="success"
        busyText="Approving…"
        warningText="Only approve after you have seen this exact amount and reference in StayHaven’s bank statement. The membership starts immediately."
      >
        {action?.kind === 'approve' && action.row && <TransferProof row={action.row} large />}
      </DeleteConfirmModal>
    </SuperAdminLayout>
  );
};

export default Memberships;
