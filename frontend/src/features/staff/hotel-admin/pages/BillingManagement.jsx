import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  TrendingUp,
  Clock,
  CheckCircle2,
  Printer,
  Download,
  Eye,
  FileText,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'react-toastify';
import {
  PageHeader,
  Button,
  IconButton,
  Badge,
  Table,
  THead,
  SortableTh,
  EmptyState,
  ErrorState,
  Skeleton,
  TableSkeleton,
  Pagination,
  SearchInput,
  Segmented,
  Modal,
} from '../components/ui';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useTableControls from '../hooks/useTableControls';
import { exportToCsv } from '../utils/csv';
import { escapeHtml } from '../utils/html';
import { getBillingSummary, getInvoices, getBillingMethods, getBillingTransactions, getHotelRefunds } from '../services/billingApi';
import RefundsPanel from '../components/RefundsPanel';
import RefundApprovals from '../../reception/pages/RefundApprovals';
import useHotelId from '../hooks/useHotelId';
import { shortRef } from '../../../../core/utils/bookingRef';

const rs = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN')}`;
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

const TABS = [
  { value: 'invoices', label: 'Invoices' },
  { value: 'transactions', label: 'Transactions' },
  { value: 'refunds', label: 'Refunds' },
  { value: 'methods', label: 'Payment Methods' },
];

const STATUS_META = {
  paid: { tone: 'success', label: 'Paid' },
  pending: { tone: 'warning', label: 'Pending' },
  partial: { tone: 'info', label: 'Partial' },
  overdue: { tone: 'danger', label: 'Overdue' },
  refunded: { tone: 'neutral', label: 'Refunded' },
  captured: { tone: 'success', label: 'Captured' },
  failed: { tone: 'danger', label: 'Failed' },
};

function KpiSkeleton() {
  return (
    <div className="ha-kpi-grid" style={{ marginBottom: 24, gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="ha-card ha-card--pad">
          <Skeleton width={44} height={44} />
          <Skeleton width="60%" height={24} style={{ marginTop: 12 }} />
          <Skeleton width="40%" height={14} style={{ marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

export default function BillingManagement() {
  const hotelId = useHotelId();
  const [tab, setTab] = useState('invoices');

  // Invoices
  const [invoices, setInvoices] = useState([]);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const debouncedInvoiceSearch = useDebouncedValue(invoiceSearch, 300);
  const [invoicePage, setInvoicePage] = useState(1);
  const invoicePageSize = 20;
  const [invoiceTotal, setInvoiceTotal] = useState(0);

  // Summary (KPI)
  const [summary, setSummary] = useState(null);

  // Transactions
  const [transactions, setTransactions] = useState([]);

  // Methods
  const [methods, setMethods] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeInvoice, setActiveInvoice] = useState(null);

  // Refunds this hotel still has to send back (guests paid the hotel directly).
  const [refundsDue, setRefundsDue] = useState(null);
  const loadRefundsDue = useCallback(() => {
    getHotelRefunds({ ...(hotelId ? { hotelId } : {}), status: 'open', limit: 1 })
      .then((r) => setRefundsDue(r.summary || null))
      .catch(() => setRefundsDue(null));
  }, [hotelId]);
  useEffect(() => { loadRefundsDue(); }, [loadRefundsDue]);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const hp = hotelId ? { hotelId } : {};
      const [invRes, sumRes, txRes, methRes] = await Promise.all([
        getInvoices({ ...hp, page: invoicePage, limit: invoicePageSize, search: debouncedInvoiceSearch || undefined }),
        getBillingSummary(hp),
        getBillingTransactions({ ...hp, page: 1, limit: 50 }),
        getBillingMethods(hp),
      ]);
      // getInvoices: { success, data: [], pagination, summary }
      // Normalize to handle both { data: [] } and direct arrays
      const invData = invRes?.data ?? invRes ?? [];
      setInvoices(Array.isArray(invData) ? invData : []);
      setInvoiceTotal(invRes?.pagination?.total ?? (Array.isArray(invData) ? invData.length : 0));
      const sumData = sumRes?.data ?? sumRes ?? null;
      setSummary(sumData);
      const txData = txRes?.data ?? txRes ?? [];
      setTransactions(Array.isArray(txData) ? txData : []);
      const methData = methRes?.data ?? methRes ?? [];
      setMethods(Array.isArray(methData) ? methData : []);
    } catch (e) {
      const msg = e?.response?.data?.message || e?.message || 'Failed to load billing data';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, [hotelId, invoicePage, debouncedInvoiceSearch]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    setInvoicePage(1);
  }, [debouncedInvoiceSearch]);

  const invoiceRows = useMemo(() => {
    // Client-side search is already server-filtered; just pass through
    return invoices;
  }, [invoices]);

  const { paged: pagedInvoices, sortKey, sortDir, toggleSort } = useTableControls(
    invoiceRows,
    {
      pageSize: invoicePageSize,
      initialSortKey: 'date',
      initialSortDir: 'desc',
      accessors: {
        id: (r) => r.invoiceId || r._id || '',
        amount: (r) => r.charges?.total ?? r.paid ?? 0,
        guest: (r) => r.guestName || '',
        date: (r) => r.issuedAt || r.createdAt || '',
      },
    }
  );

  const handleExportInvoices = () => {
    if (invoices.length === 0) {
      toast.info('No invoices to export.');
      return;
    }
    exportToCsv(
      'invoices.csv',
      ['Invoice ID', 'Guest', 'Amount (Rs.)', 'Status', 'Date', 'Method'],
      invoices.map((inv) => [
        inv.invoiceId || inv._id || '',
        inv.guestName || '—',
        inv.charges?.total ?? inv.paid ?? 0,
        inv.status || '—',
        fmtDate(inv.issuedAt || inv.createdAt),
        inv.paymentMethod || '—',
      ])
    );
    toast.success(`Exported ${invoices.length} invoices to CSV.`);
  };

  const handlePrintInvoice = (inv) => {
    const id = shortRef(inv.invoiceId || inv._id || '');
    const guest = inv.guestName || '—';
    const amount = inv.charges?.total ?? inv.paid ?? 0;
    const status = inv.status || '—';
    const date = fmtDate(inv.issuedAt || inv.createdAt);
    const method = inv.paymentMethod || '—';
    const w = window.open('', '_blank');
    if (!w) {
      toast.error('Popup blocked. Allow popups to print the invoice.');
      return;
    }
    w.document.write(`
      <html><head><title>Invoice ${escapeHtml(id)}</title>
      <style>body{font-family:Inter,Arial,sans-serif;padding:32px;color:#111827}
      h1{font-size:20px}table{width:100%;border-collapse:collapse;margin-top:16px}
      td,th{padding:8px 12px;border:1px solid #e5e7eb;text-align:left}
      th{background:#f3f4f6}</style></head>
      <body><h1>Invoice ${escapeHtml(id)}</h1>
      <table><tbody>
      <tr><th>Guest</th><td>${escapeHtml(guest)}</td></tr>
      <tr><th>Amount</th><td>${escapeHtml(rs(amount))}</td></tr>
      <tr><th>Status</th><td>${escapeHtml(status)}</td></tr>
      <tr><th>Date</th><td>${escapeHtml(date)}</td></tr>
      <tr><th>Method</th><td>${escapeHtml(method)}</td></tr>
      </tbody></table></body></html>`);
    w.document.close();
    setTimeout(() => {
      try { w.focus(); w.print(); } catch { /* ignore */ }
    }, 300);
  };

  return (
    <div className="ha-page">
      <PageHeader
        title="Billing & Payments"
        subtitle="Manage financial transactions and payment records."
        actions={
          <>
            <Button variant="secondary" onClick={fetchAll} disabled={loading}>
              <RefreshCw size={16} aria-hidden="true" /> Refresh
            </Button>
            {tab === 'invoices' && (
              <Button variant="secondary" onClick={handleExportInvoices} disabled={loading || invoices.length === 0}>
                <Download size={16} aria-hidden="true" /> Export CSV
              </Button>
            )}
          </>
        }
        toolbar={
          <>
            <Segmented options={TABS} value={tab} onChange={setTab} ariaLabel="Billing view" />
            {tab === 'invoices' && (
              <SearchInput
                value={invoiceSearch}
                onChange={(e) => setInvoiceSearch(e.target.value)}
                placeholder="Search invoices…"
                ariaLabel="Search invoices"
              />
            )}
          </>
        }
      />

      {refundsDue?.toReturnCount > 0 && tab !== 'refunds' && (
        <div className="ha-alert ha-alert--danger" role="status" style={{ marginBottom: 16, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>
            {refundsDue.toReturnCount === 1
              ? `You owe a guest a refund of ${rs(refundsDue.toReturnAmount)}.`
              : `You owe ${refundsDue.toReturnCount} guests refunds of ${rs(refundsDue.toReturnAmount)} in total.`}
          </span>
          <Button size="sm" variant="secondary" onClick={() => setTab('refunds')}>See refunds</Button>
        </div>
      )}

      {error && !loading && (
        <ErrorState title="Could not load billing" description={error} onRetry={fetchAll} />
      )}

      {/* KPI row — live from /billing/summary */}
      {loading ? (
        <KpiSkeleton />
      ) : (
        <div className="ha-kpi-grid" style={{ marginBottom: 24, gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
          <div className="ha-statcard">
            <div className="ha-statcard__top">
              <span className="ha-statcard__icon" style={{ background: 'var(--ha-success)' }}>
                <TrendingUp size={22} />
              </span>
            </div>
            <div className="ha-money-large" style={{ color: 'var(--ha-text)' }}>{rs(summary?.totalRevenue ?? 0)}</div>
            <span className="ha-statcard__label">Paid on room invoices (all time)</span>
            {summary?.totalInvoices != null && (
              <span className="ha-small" style={{ color: 'var(--ha-text-subtle)', display: 'block' }}>{summary.totalInvoices} invoices</span>
            )}
          </div>
          <div className="ha-statcard">
            <div className="ha-statcard__top">
              <span className="ha-statcard__icon" style={{ background: 'var(--ha-warning)' }}>
                <Clock size={22} />
              </span>
            </div>
            <div className="ha-money-large" style={{ color: 'var(--ha-text)' }}>{rs(summary?.pending ?? 0)}</div>
            <span className="ha-statcard__label">Pending Payments</span>
          </div>
          <div className="ha-statcard">
            <div className="ha-statcard__top">
              <span className="ha-statcard__icon" style={{ background: 'var(--ha-info)' }}>
                <CheckCircle2 size={22} />
              </span>
            </div>
            <div className="ha-money-large" style={{ color: 'var(--ha-text)' }}>{summary?.overdue ? rs(summary.overdue) : rs(summary?.pending ?? 0)}</div>
            <span className="ha-statcard__label">{summary?.overdue ? 'Overdue' : 'Outstanding Balance'}</span>
          </div>
        </div>
      )}

      {/* Invoices */}
      {tab === 'invoices' && (
        <>
          {loading ? (
            <Table minWidth={680}><THead><th>Invoice ID</th><th>Guest</th><th>Amount</th><th>Status</th><th>Date</th><th>Method</th><th>Actions</th></THead><TableSkeleton rows={6} cols={7} /></Table>
          ) : (
            <>
              <Table minWidth={680}>
                <THead>
                  <SortableTh sortKey="id" activeKey={sortKey} dir={sortDir} onSort={toggleSort}>Invoice ID</SortableTh>
                  <SortableTh sortKey="guest" activeKey={sortKey} dir={sortDir} onSort={toggleSort}>Guest</SortableTh>
                  <SortableTh sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={toggleSort}>Amount</SortableTh>
                  <th scope="col">Status</th>
                  <SortableTh sortKey="date" activeKey={sortKey} dir={sortDir} onSort={toggleSort}>Date</SortableTh>
                  <th scope="col">Method</th>
                  <th scope="col">Actions</th>
                </THead>
                <tbody>
                  {pagedInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState
                          icon={<FileText size={24} />}
                          title={debouncedInvoiceSearch ? 'No matching invoices' : 'No invoices yet'}
                          description={debouncedInvoiceSearch ? 'Try a different search term.' : 'Invoices will appear here once guests check in and billing runs.'}
                        />
                      </td>
                    </tr>
                  ) : (
                    pagedInvoices.map((inv) => {
                      const id = inv.invoiceId || inv._id || '—';
                      const guest = inv.guestName || '—';
                      const amount = inv.charges?.total ?? inv.paid ?? 0;
                      const status = inv.status || 'pending';
                      const date = fmtDate(inv.issuedAt || inv.createdAt);
                      const method = inv.paymentMethod || '—';
                      return (
                        <tr key={inv._id || id}>
                          <td><span className="ha-body-strong" style={{ color: 'var(--ha-primary)', whiteSpace: 'nowrap' }} title={id}>{shortRef(id)}</span></td>
                          <td>{guest}</td>
                          <td className="ha-money haNum" style={{ whiteSpace: 'nowrap' }}>{rs(amount)}</td>
                          <td><Badge status={status} tone={STATUS_META[status]?.tone} /></td>
                          <td className="haNum" style={{ whiteSpace: 'nowrap' }}>{date}</td>
                          <td>{method}</td>
                          <td>
                            <div className="ha-table__row-actions">
                              <IconButton aria-label={`View invoice ${id}`} onClick={() => setActiveInvoice(inv)}>
                                <Eye size={16} aria-hidden="true" />
                              </IconButton>
                              <IconButton aria-label={`Print invoice ${id}`} onClick={() => handlePrintInvoice(inv)}>
                                <Printer size={16} aria-hidden="true" />
                              </IconButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </Table>
              <Pagination page={invoicePage} pageSize={invoicePageSize} totalItems={invoiceTotal} onPageChange={setInvoicePage} itemLabel="invoices" />
            </>
          )}
        </>
      )}

      {/* Transactions — live from PaymentTransaction */}
      {tab === 'transactions' && (
        <>
          {loading ? (
            <Table minWidth={640}><THead><th>Transaction ID</th><th>Type</th><th>Amount</th><th>Status</th><th>Date</th><th>Reference</th></THead><TableSkeleton rows={6} cols={6} /></Table>
          ) : transactions.length === 0 ? (
            <EmptyState icon={<FileText size={24} />} title="No transactions yet" description="Payment transactions will appear here once payments are captured." />
          ) : (
            <Table minWidth={640}>
              <THead>
                <th scope="col">Transaction ID</th>
                <th scope="col">Type</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Date</th>
                <th scope="col">Reference</th>
              </THead>
              <tbody>
                {transactions.map((t) => {
                  const id = t.transactionId || t._id || '—';
                  const type = t.type || 'capture';
                  const amount = t.amount ?? 0;
                  const status = t.status || 'pending';
                  const date = fmtDate(t.createdAt);
                  const ref = t.reference || t.invoiceId || '—';
                  return (
                    <tr key={t._id || id}>
                      <td><span className="ha-body-strong">{id}</span></td>
                      <td style={{ textTransform: 'capitalize' }}>{type}</td>
                      <td className="ha-money haNum">{rs(amount)}</td>
                      <td><Badge status={status} tone={STATUS_META[status]?.tone || 'neutral'} /></td>
                      <td className="haNum">{date}</td>
                      <td>{ref}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </>
      )}

      {tab === 'refunds' && (
        <>
          <RefundApprovals key={`approvals-${hotelId}`} hotelId={hotelId || undefined} onDecided={loadRefundsDue} />
          <RefundsPanel key={`refunds-${hotelId}`} hotelId={hotelId || undefined} onChanged={loadRefundsDue} />
        </>
      )}

      {/* Payment methods — live aggregation over Invoice */}
      {tab === 'methods' && (
        <>
          {loading ? (
            <Table minWidth={520}><THead><th>Method</th><th>Transactions</th><th>Total Revenue</th></THead><TableSkeleton rows={4} cols={3} /></Table>
          ) : methods.length === 0 ? (
            <EmptyState icon={<FileText size={24} />} title="No payment methods yet" description="Breakdown by payment method will appear once invoices exist." />
          ) : (
            <Table minWidth={520}>
              <THead>
                <th scope="col">Method</th>
                <th scope="col">Transactions</th>
                <th scope="col">Total Revenue</th>
              </THead>
              <tbody>
                {methods.map((m) => (
                  <tr key={m.method}>
                    <td><span className="ha-body-strong">{m.method}</span></td>
                    <td className="haNum">{m.count}</td>
                    <td className="ha-money haNum">{rs(m.revenue ?? m.paidRevenue ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </>
      )}

      {/* Invoice detail modal */}
      <Modal
        isOpen={!!activeInvoice}
        onClose={() => setActiveInvoice(null)}
        title={activeInvoice ? `Invoice ${shortRef(activeInvoice.invoiceId || activeInvoice._id || '')}` : ''}
        footer={
          activeInvoice && (
            <>
              <Button variant="secondary" onClick={() => handlePrintInvoice(activeInvoice)}>
                <Printer size={16} aria-hidden="true" /> Print
              </Button>
              <Button variant="primary" onClick={() => setActiveInvoice(null)}>Close</Button>
            </>
          )
        }
      >
        {activeInvoice && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div>
              <p className="ha-field__label">Guest</p>
              <p className="ha-body-strong">{activeInvoice.guestName || '—'}</p>
            </div>
            <div>
              <p className="ha-field__label">Amount</p>
              <p className="ha-money-large haNum">{rs(activeInvoice.charges?.total ?? activeInvoice.paid ?? 0)}</p>
            </div>
            <div>
              <p className="ha-field__label">Status</p>
              <Badge status={activeInvoice.status || 'pending'} />
            </div>
            <div>
              <p className="ha-field__label">Date</p>
              <p className="ha-body-strong haNum">{fmtDate(activeInvoice.issuedAt || activeInvoice.createdAt)}</p>
            </div>
            <div>
              <p className="ha-field__label">Method</p>
              <p className="ha-body-strong">{activeInvoice.paymentMethod || '—'}</p>
            </div>
            <div>
              <p className="ha-field__label">Booking Ref</p>
              <p className="ha-body-strong">{activeInvoice.bookingRef || '—'}</p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
