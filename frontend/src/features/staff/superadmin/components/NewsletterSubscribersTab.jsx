import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Download, Mail, RefreshCw, Search, Trash2 } from 'lucide-react';
import DeleteConfirmModal from './DeleteConfirmModal';
import {
  getNewsletterSubscribers,
  deleteNewsletterSubscriber,
} from '../../../../core/api/services/content.service';

const PAGE_SIZE = 25;

const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

const StatusPill = ({ status }) => (
  <span
    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
      status === 'subscribed' ? 'bg-teal-50 text-teal-800' : 'bg-gray-100 text-gray-600'
    }`}
  >
    {status === 'subscribed' ? 'Subscribed' : 'Unsubscribed'}
  </span>
);

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

/** Content → Subscribers: people who signed up for the newsletter on the website. */
const NewsletterSubscribersTab = () => {
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState({ subscribed: 0 });
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [exporting, setExporting] = useState(false);

  // Search after the admin stops typing.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await getNewsletterSubscribers({ page, limit: PAGE_SIZE, status: status || undefined, search: search || undefined });
      setItems(data?.data || []);
      setSummary(data?.summary || { subscribed: 0 });
      setPagination(data?.pagination || { page: 1, pages: 1, total: 0 });
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not load subscribers.');
    } finally {
      setLoading(false);
    }
  }, [page, status, search]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async () => {
    if (!confirmDelete) return;
    try {
      await deleteNewsletterSubscriber(confirmDelete._id);
      toast.success('Subscriber removed');
      setConfirmDelete(null);
      // Step back a page if this was the last row on it.
      if (items.length === 1 && page > 1) setPage((p) => p - 1);
      else load();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not remove subscriber');
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const rows = [];
      for (let p = 1; p <= 200; p += 1) {
        const { data } = await getNewsletterSubscribers({ page: p, limit: 100, status: status || undefined, search: search || undefined });
        rows.push(...(data?.data || []));
        if (p >= (data?.pagination?.pages || 1)) break;
      }
      const csv = [
        ['Email', 'Status', 'Source', 'Subscribed', 'Unsubscribed'].map(csvCell).join(','),
        ...rows.map((r) => [r.email, r.status, r.source, r.subscribedAt, r.unsubscribedAt].map(csvCell).join(',')),
      ].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `newsletter-subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <p className="text-sm text-gray-600">
          <span className="font-semibold text-gray-900">{summary.subscribed.toLocaleString('en-US')}</span> active subscriber
          {summary.subscribed === 1 ? '' : 's'}. People sign up from the website footer.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={load} className="cm-btn" aria-label="Refresh">
            <RefreshCw className="h-4 w-4" aria-hidden /> Refresh
          </button>
          <button type="button" onClick={handleExport} disabled={exporting || pagination.total === 0} className="cm-btn cm-btn-soft">
            <Download className="h-4 w-4" aria-hidden /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">Search by e-mail</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by e-mail"
            className="cm-input w-full pl-9"
          />
        </label>
        <label className="sm:w-48">
          <span className="sr-only">Status</span>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="cm-input w-full"
          >
            <option value="">All</option>
            <option value="subscribed">Subscribed</option>
            <option value="unsubscribed">Unsubscribed</option>
          </select>
        </label>
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {error}{' '}
          <button type="button" onClick={load} className="font-semibold underline">Try again</button>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-14 animate-pulse rounded-xl bg-gray-100" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="cm-empty-state">
          <div className="cm-empty-illustration">
            <Mail className="h-8 w-8" aria-hidden />
          </div>
          <h2>{search || status ? 'No matching subscribers' : 'No subscribers yet'}</h2>
          <p>{search || status ? 'Try a different search or filter.' : 'Sign-ups from the website footer will appear here.'}</p>
        </div>
      ) : (
        <>
          {/* Phones: one card per subscriber */}
          <ul className="space-y-2 md:hidden">
            {items.map((s) => (
              <li key={s._id} className="flex items-start justify-between gap-3 rounded-xl border border-gray-200 bg-white p-3">
                <div className="min-w-0">
                  <p className="break-all text-sm font-semibold text-gray-900">{s.email}</p>
                  <p className="mt-1 text-xs text-gray-500">Since {formatDate(s.subscribedAt)} · {s.source}</p>
                  <div className="mt-2"><StatusPill status={s.status} /></div>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(s)}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-600"
                  aria-label={`Remove ${s.email}`}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>

          {/* Tablet and up: table */}
          <div className="hidden overflow-x-auto rounded-xl border border-gray-200 bg-white md:block">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">E-mail</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Source</th>
                  <th className="px-4 py-3 font-semibold">Subscribed</th>
                  <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.map((s) => (
                  <tr key={s._id}>
                    <td className="break-all px-4 py-3 font-medium text-gray-900">{s.email}</td>
                    <td className="px-4 py-3"><StatusPill status={s.status} /></td>
                    <td className="px-4 py-3 capitalize text-gray-600">{s.source}</td>
                    <td className="px-4 py-3 text-gray-600">{formatDate(s.subscribedAt)}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(s)}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-600"
                        aria-label={`Remove ${s.email}`}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pagination.pages > 1 && (
            <nav className="flex items-center justify-between gap-2 text-sm" aria-label="Pages">
              <button type="button" className="cm-btn" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <span className="text-gray-600">
                Page {pagination.page} of {pagination.pages}
              </span>
              <button type="button" className="cm-btn" disabled={page >= pagination.pages || loading} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </nav>
          )}
        </>
      )}

      <DeleteConfirmModal
        isOpen={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={handleDelete}
        title="Remove subscriber"
        message={`Remove ${confirmDelete?.email || 'this subscriber'} from the list? Use this for data-removal requests. They can sign up again later.`}
      />
    </div>
  );
};

export default NewsletterSubscribersTab;
