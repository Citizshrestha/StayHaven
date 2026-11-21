import React, { useEffect, useState, useCallback } from 'react';
import {
  BedDouble,
  ShoppingBag,
  DollarSign,
  Users,
  ArrowUpRight,
  Activity,
  ClipboardList,
  Building2,
} from 'lucide-react';
import { Database } from 'lucide-react';
import {
  getReportsOverview,
  getBillingSummary,
  getRevenueSplit,
} from '../../../../core/api/services/reception.service';
import {
  StatCard,
  StatCardSkeleton,
  Skeleton,
  ErrorState,
  EmptyState,
  Button,
} from '../components/ui';
import useHotelId from '../hooks/useHotelId';

const stripHtml = (str = '') => String(str).replace(/<[^>]*>/g, '');
const rs = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN')}`;

/**
 * Hotel-admin dashboard home.
 *
 * Wired to the SAME real reception endpoints ReportsAnalytics uses
 * (getReportsOverview + getBillingSummary) plus getRevenueSplit for the
 * revenue breakdown bars. All KPIs and activity are live.
 */
export default function DashboardHome({ onNavigate, onStats }) {
  const hotelId = useHotelId();
  const [overview, setOverview] = useState(null);
  const [billing, setBilling] = useState(null);
  const [revenue, setRevenue] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [noHotelYet, setNoHotelYet] = useState(false);

  const load = useCallback(() => {
    setError(null);
    setNoHotelYet(false);
    return Promise.all([getReportsOverview(), getBillingSummary(), getRevenueSplit()])
      .then(([r, b, rev]) => {
        setOverview(r.data);
        setBilling(b.data);
        setRevenue(rev?.data || rev || null);
        const roomsArr = r.data?.roomStatus || [];
        const totalRooms = roomsArr.reduce((sum, x) => sum + (x.total || 0), 0);
        onStats?.({ totalRooms });
      })
      .catch((e) => {
        // A new Hotel Owner whose hotel hasn't been added yet: not an error.
        if (e.response?.data?.code === 'NO_HOTELS_YET') {
          setNoHotelYet(true);
          return;
        }
        setError(e.response?.data?.message || e.message || 'Failed to load dashboard');
      });
  }, [onStats]);

  // Reload when the active property changes (the reception endpoints read it).
  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load, hotelId]);


  if (loading) {
    return (
      <div className="ha-page">
        <div className="ha-page-header">
          <div className="ha-page-header__row">
            <div>
              <Skeleton width={180} height={28} style={{ marginBottom: 8 }} />
              <Skeleton width={280} height={16} />
            </div>
          </div>
        </div>
        <div className="ha-kpi-grid" style={{ marginBottom: 24 }}>
          {Array.from({ length: 4 }).map((_, i) => (
            <StatCardSkeleton key={i} />
          ))}
        </div>
        <div className="ha-card ha-card--pad">
          <Skeleton width="40%" height={18} style={{ marginBottom: 16 }} />
          <Skeleton width="100%" height={120} />
        </div>
      </div>
    );
  }

  if (noHotelYet) {
    return (
      <div className="ha-page">
        <EmptyState
          icon={<Building2 size={26} />}
          title="Welcome to StayHaven"
          description="Your hotel hasn't been added yet. Once StayHaven sets up your hotel, your bookings, rooms and earnings will show here. You don't need to do anything else."
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setLoading(true);
                load().finally(() => setLoading(false));
              }}
            >
              Check again
            </Button>
          }
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="ha-page">
        <ErrorState
          title="Couldn't load the dashboard"
          description={error}
          onRetry={() => {
            setLoading(true);
            load().finally(() => setLoading(false));
          }}
        />
      </div>
    );
  }

  const occ = overview?.occupancy || {};
  const guests = overview?.guestActivity || {};
  const ci = overview?.checkIns || {};
  const co = overview?.checkOuts || {};
  const rooms = overview?.roomStatus || [];
  const activity = overview?.recentActivity || [];
  const bill = billing || {};

  const totalRooms = rooms.reduce((s, r) => s + (r.total || 0), 0);
  const occupiedRooms = rooms.reduce((s, r) => s + (r.occupied || 0), 0);

  return (
    <div className="ha-page">
      <div className="ha-page-header">
        <div className="ha-page-header__row">
          <div>
            <h1 className="ha-page-header__title">Dashboard</h1>
            <p className="ha-page-header__subtitle">
              Welcome back — here's what's happening across your property today.
            </p>
          </div>
        </div>
      </div>

      {/* Empty-property helper — shown when this hotel has no rooms yet */}
      {totalRooms === 0 && (
        <div
          className="ha-card"
          role="note"
          style={{ padding: '14px 16px', marginBottom: 20, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}
        >
          <Database size={18} aria-hidden="true" style={{ color: 'var(--ha-primary)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <div className="ha-body-strong" style={{ color: 'var(--ha-text)' }}>Set up your property</div>
            <div className="ha-small" style={{ color: 'var(--ha-text-subtle)' }}>
              Add your rooms first. Bookings, QR codes and reports appear here once rooms exist.
            </div>
          </div>
          <Button variant="primary" size="sm" onClick={() => onNavigate?.('rooms')}>
            Add rooms
          </Button>
        </div>
      )}

      {/* KPI row — real data */}
      <div className="ha-kpi-grid" style={{ marginBottom: 24 }}>
        <StatCard
          icon={<BedDouble size={22} />}
          iconBg="linear-gradient(135deg,#6366f1,#4f46e5)"
          label="Occupancy"
          value={`${occ.current ?? 0}%`}
          trend={`${occupiedRooms}/${totalRooms || 0}`}
          trendTone="flat"
          onClick={() => onNavigate?.('rooms')}
        />
        <StatCard
          icon={<ShoppingBag size={22} />}
          iconBg="linear-gradient(135deg,#8b5cf6,#7c3aed)"
          label="Arrivals Today"
          value={ci.today ?? 0}
          trend={!ci.today ? 'None due' : ci.pending ? `${ci.pending} still to arrive` : 'All arrived'}
          trendTone={ci.pending ? 'warn' : 'up'}
        />
        <StatCard
          icon={<DollarSign size={22} />}
          iconBg="linear-gradient(135deg,#10b981,#059669)"
          label="Collected this month"
          value={rs(revenue?.total ?? 0)}
          trend={bill.pending ? `${rs(bill.pending)} unpaid` : null}
          trendTone={bill.pending ? 'warn' : 'up'}
          onClick={() => onNavigate?.('billing')}
        />
        <StatCard
          icon={<Users size={22} />}
          iconBg="linear-gradient(135deg,#f59e0b,#f97316)"
          label="Current Guests"
          value={guests.currentGuests ?? 0}
          trend={guests.vipGuests ? `${guests.vipGuests} VIP` : null}
          trendTone="flat"
          onClick={() => onNavigate?.('guests')}
        />
      </div>

      {/* Two-column body */}
      <div
        style={{
          display: 'grid',
          gap: 16,
          gridTemplateColumns: 'minmax(0,1fr)',
          marginBottom: 16,
        }}
        className="ha-dashboard-body"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Check-in / check-out summary (real) */}
          <div className="ha-card ha-card--pad">
            <h2 className="ha-h2" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <ClipboardList size={18} aria-hidden="true" /> Front Desk Today
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 16 }}>
              <FrontDeskStat label="Check-ins" value={ci.today ?? 0} sub={`${ci.completed ?? 0} done · ${ci.pending ?? 0} pending`} />
              <FrontDeskStat label="Check-outs" value={co.today ?? 0} sub={`${co.completed ?? 0} done · ${co.pending ?? 0} pending`} />
              <FrontDeskStat label="Occupied Rooms" value={occupiedRooms} sub={`of ${totalRooms || 0} total`} />
            </div>
          </div>

          {/* Room status by type (real) */}
          <div className="ha-card ha-card--pad">
            <h2 className="ha-h2" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <BedDouble size={18} aria-hidden="true" /> Rooms by Type
            </h2>
            {rooms.length === 0 ? (
              <EmptyState title="No room data" description="Room breakdown will appear here once rooms are configured." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {rooms.map((r) => {
                  const pct = r.total ? Math.round((r.occupied / r.total) * 100) : 0;
                  return (
                    <div key={r.type}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                        <span className="ha-body-strong">{r.type}</span>
                        <span className="ha-small haNum" style={{ color: 'var(--ha-text-subtle)' }}>
                          {r.occupied}/{r.total} · {pct}%
                        </span>
                      </div>
                      <div style={{ height: 8, borderRadius: 999, background: 'var(--ha-surface-sunken)', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${pct}%`, background: 'var(--ha-primary)', borderRadius: 999, transition: 'width 300ms ease-out' }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Recent activity (real) */}
          <div className="ha-card ha-card--pad">
            <h2 className="ha-h2" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Activity size={18} aria-hidden="true" /> Recent Activity
            </h2>
            {activity.length === 0 ? (
              <EmptyState title="No recent activity" description="Property activity will show up here as it happens." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {activity.slice(0, 8).map((a, i) => (
                  <div
                    key={a.id || i}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '10px 0',
                      borderBottom: i < 7 ? '1px solid var(--ha-border)' : 'none',
                    }}
                  >
                    <span className="ha-body" style={{ color: 'var(--ha-text-muted)' }}>{stripHtml(a.description)}</span>
                    <span className="ha-small haNum" style={{ color: 'var(--ha-text-subtle)', whiteSpace: 'nowrap' }}>{a.time}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Revenue breakdown — live from getRevenueSplit (same source as Reports) */}
          <div className="ha-card ha-card--pad">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h2 className="ha-h2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ArrowUpRight size={18} aria-hidden="true" /> Collected this month
              </h2>
            </div>
            {!revenue ? (
              <EmptyState title="Nothing collected yet" description="Payments for rooms and food this month will show here." />
            ) : (
              <>
                {[
                  ['Rooms', revenue.rooms ?? 0, 'var(--ha-info)'],
                  ['Food & drink', revenue.food ?? 0, 'var(--ha-success)'],
                  ...(revenue.services ? [['Other', revenue.services, 'var(--ha-warning)']] : []),
                ].map(([label, value, color]) => {
                  const max = Math.max(revenue.rooms ?? 0, revenue.food ?? 0, revenue.services ?? 0, 1);
                  return (
                    <div key={label} style={{ marginBottom: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                        <span className="ha-body" style={{ color: 'var(--ha-text-muted)' }}>{label}</span>
                        <b className="haNum" style={{ color: 'var(--ha-text)' }}>{rs(value)}</b>
                      </div>
                      <div style={{ height: 8, borderRadius: 999, background: 'var(--ha-surface-sunken)', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${(value / max) * 100}%`, background: color, borderRadius: 999, transition: 'width 300ms ease-out' }} />
                      </div>
                    </div>
                  );
                })}
                <div className="ha-money-large haNum" style={{ marginTop: 8, color: 'var(--ha-text)' }}>Total: {rs(revenue.total ?? 0)}</div>
                <p className="ha-small" style={{ color: 'var(--ha-text-subtle)', marginTop: 4 }}>Payments received minus refunds, since the 1st.</p>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function FrontDeskStat({ label, value, sub }) {
  return (
    <div>
      <div className="ha-kpi-value" style={{ fontSize: 24, lineHeight: '30px' }}>{value}</div>
      <div className="ha-body-strong" style={{ color: 'var(--ha-text)' }}>{label}</div>
      <div className="ha-small" style={{ color: 'var(--ha-text-subtle)' }}>{sub}</div>
    </div>
  );
}
