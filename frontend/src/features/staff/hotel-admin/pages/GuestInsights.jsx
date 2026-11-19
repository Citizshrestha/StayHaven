import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Users, Repeat, BedDouble, Crown, RefreshCw, Wallet } from 'lucide-react';
import { getGuestInsights } from '../../../../core/api/services/reception.service';
import {
  PageHeader,
  Button,
  Badge,
  StatCard,
  StatCardSkeleton,
  SearchInput,
  FilterTabs,
  Table,
  THead,
  TableSkeleton,
  EmptyState,
  Pagination,
} from '../components/ui';
import useDebouncedValue from '../hooks/useDebouncedValue';
import '../styles/hotel-admin-tokens.css';

const PAGE_SIZE = 25;
const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
const rs = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

const SORTS = [
  { value: 'spent', label: 'Most spent' },
  { value: 'stays', label: 'Most stays' },
  { value: 'recent', label: 'Recently active' },
  { value: 'name', label: 'Name A–Z' },
];

// The hotel's guests with their real history: completed stays and money spent
// (updated at every check-out), last stay, VIP and who is in house now.
const GuestInsights = () => {
  const [rows, setRows] = useState([]);
  const [stats, setStats] = useState(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [segment, setSegment] = useState('all');
  const [sort, setSort] = useState('spent');
  const [page, setPage] = useState(1);
  const requestId = useRef(0);

  const load = useCallback(async (manual = false) => {
    const id = ++requestId.current;
    if (manual) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const res = await getGuestInsights({ search: debouncedSearch || undefined, segment, sort, page, limit: PAGE_SIZE });
      if (id !== requestId.current) return; // a newer request is on its way
      setRows(res.data || []);
      setStats(res.stats || null);
      setTotal(res.pagination?.total || 0);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(err?.response?.data?.message || 'Check your connection and try again.');
    } finally {
      if (id === requestId.current) { setLoading(false); setRefreshing(false); }
    }
  }, [debouncedSearch, segment, sort, page]);

  useEffect(() => { load(); }, [load]);
  // A new search, segment or sort starts again from page 1.
  useEffect(() => { setPage(1); }, [debouncedSearch, segment, sort]);

  const segments = [
    { value: 'all', label: 'All', count: stats?.total },
    { value: 'repeat', label: 'Repeat', count: stats?.repeat },
    { value: 'inhouse', label: 'In house', count: stats?.inHouse },
    { value: 'vip', label: 'VIP', count: stats?.vip },
  ];

  return (
    <div className="ha-page">
      <PageHeader
        title="Guests"
        subtitle="Who stays with you, how often and how much they spend."
        actions={
          <Button variant="secondary" onClick={() => load(true)} disabled={refreshing}>
            <RefreshCw size={16} aria-hidden="true" /> Refresh
          </Button>
        }
        toolbar={
          <>
            <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email, phone or guest ID…" ariaLabel="Search guests" />
            <FilterTabs options={segments} value={segment} onChange={setSegment} ariaLabel="Show guests" />
            <div className="ha-field" style={{ minWidth: 160 }}>
              <select className="ha-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort guests">
                {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>
          </>
        }
      />

      <div className="ha-kpi-grid" style={{ marginBottom: 24 }}>
        {loading && !stats ? (
          Array.from({ length: 4 }).map((_, i) => <StatCardSkeleton key={i} />)
        ) : (
          <>
            <StatCard icon={<Users size={22} />} iconBg="linear-gradient(135deg,#6366f1,#4f46e5)" label="Guests" value={fmt(stats?.total)} />
            <StatCard icon={<Repeat size={22} />} iconBg="var(--ha-success)" label="Came back" value={`${stats?.repeatRate ?? 0}%`} trend={`${fmt(stats?.repeat)} repeat`} trendTone="flat" />
            <StatCard icon={<Wallet size={22} />} iconBg="linear-gradient(135deg,#f59e0b,#f97316)" label="Average spend" value={rs(stats?.averageSpent)} />
            <StatCard icon={<BedDouble size={22} />} iconBg="var(--ha-info)" label="In house now" value={fmt(stats?.inHouse)} />
          </>
        )}
      </div>

      {error ? (
        <EmptyState icon={<Users size={26} />} title="Couldn't load guests" description={error} action={<Button variant="secondary" size="sm" onClick={() => load(true)}>Retry</Button>} />
      ) : (
        <>
          <Table minWidth={760}>
            <THead>
              <th scope="col">Guest</th>
              <th scope="col">Stays</th>
              <th scope="col">Spent</th>
              <th scope="col">Last stay</th>
              <th scope="col">Now</th>
            </THead>
            {loading ? (
              <TableSkeleton rows={8} cols={5} />
            ) : (
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState
                        icon={<Users size={26} />}
                        title={debouncedSearch || segment !== 'all' ? 'No guests match' : 'No guests yet'}
                        description={debouncedSearch || segment !== 'all' ? 'Try another search or show all guests.' : 'Guests appear here after their first booking at your hotel.'}
                      />
                    </td>
                  </tr>
                ) : (
                  rows.map((g) => (
                    <tr key={g._id}>
                      <td>
                        <div className="ha-body-strong" style={{ color: 'var(--ha-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                          {g.fullName}
                          {g.vip && <Crown size={14} aria-label="VIP" style={{ color: 'var(--ha-warning)' }} />}
                        </div>
                        <div className="ha-small" style={{ color: 'var(--ha-text-subtle)', overflowWrap: 'anywhere' }}>{g.email || g.phone || g.guestId}</div>
                      </td>
                      <td className="haNum">
                        {g.totalStays}
                        {g.totalStays >= 2 && <Badge tone="success" style={{ marginLeft: 8 }}>Repeat</Badge>}
                      </td>
                      <td className="ha-money haNum">{rs(g.totalSpent)}</td>
                      <td className="haNum" style={{ whiteSpace: 'nowrap' }}>{fmtDate(g.lastStay)}</td>
                      <td>
                        {g.blacklisted ? <Badge tone="danger">Blocked</Badge>
                          : g.status === 'In-House' ? <Badge tone="success">{g.currentRoom ? `Room ${g.currentRoom}` : 'In house'}</Badge>
                          : g.status === 'Reserved' ? <Badge tone="info">Booked</Badge>
                          : <span className="ha-small" style={{ color: 'var(--ha-text-subtle)' }}>—</span>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            )}
          </Table>
          {!loading && total > 0 && (
            <Pagination page={page} pageSize={PAGE_SIZE} totalItems={total} onPageChange={setPage} itemLabel="guests" />
          )}
        </>
      )}
    </div>
  );
};

export default GuestInsights;
