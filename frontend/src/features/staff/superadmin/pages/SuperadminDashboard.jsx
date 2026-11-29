import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import SuperAdminLayout from './SuperAdminLayout';
import './SuperadminDashboard.css';
import {
  getDashboardMetrics,
  getRecentActivity,
  getPendingActions,
  getRecentBookingsForDashboard
} from '../../../../core/api/services/superadmin.service';
import { toast } from 'react-toastify';
import { formatRs } from '../utils/format';
import { apiError } from '../utils/apiError';
import PropTypes from 'prop-types';
import SalesChart from '../components/SalesChart';

// Rules G money format, same as Finance ("Rs. 1,234.50").
const formatNPR = formatRs;

// "26 Nov" this year, "26 Nov 2025" otherwise.
const formatDate = (dateString) => {
  const date = new Date(dateString);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
};

// "+12.5%", or no figure at all when the previous period had nothing to measure against.
const changeOf = (metric) => (metric.hasPrevious === false
  ? { trend: 'New', trendUp: null }
  : { trend: `${metric.change >= 0 ? '+' : ''}${metric.change}%`, trendUp: metric.change >= 0 });

// "Sweta Shrestha" → "SS", "Citiz" → "C".
const initials = (name) => {
  const words = String(name || 'Guest').trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] || 'G') + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase();
};

// The guest's profile photo, or their initials when there is none or it fails to load.
const GuestAvatar = ({ name, src }) => {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return <img className="sad-avatar-circle sad-avatar-img" src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
  }
  return <div className="sad-avatar-circle" aria-hidden="true">{initials(name)}</div>;
};

GuestAvatar.propTypes = { name: PropTypes.string, src: PropTypes.string };

const PERIOD_WORDS = { '24h': 'previous 24 hours', '7d': 'previous 7 days', '30d': 'previous 30 days', '90d': 'previous 90 days' };

const PENDING_ICONS = {
  hotel: 'corporate_fare',
  review: 'reviews',
  payout: 'account_balance_wallet',
  'hotel-bill': 'receipt_long',
  'hotel-bill-overdue': 'schedule',
  membership: 'workspace_premium',
};

const SuperadminDashboard = () => {
  const navigate = useNavigate();
  const [timeFilter, setTimeFilter] = useState('7d');
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState([]);
  const [recentBookings, setRecentBookings] = useState([]);
  const [activityFeed, setActivityFeed] = useState([]);
  const [pendingActions, setPendingActions] = useState([]);
  const [commissionBreakdown, setCommissionBreakdown] = useState([]);
  const [series, setSeries] = useState([]);

  const fetchDashboardData = useCallback(async () => {
    setLoading(true);
    try {
      // Fetch all dashboard data
      const [metricsRes, bookingsRes, activityRes, pendingRes] = await Promise.all([
        getDashboardMetrics({ period: timeFilter }),
        getRecentBookingsForDashboard({ limit: 4 }),
        getRecentActivity({ limit: 6 }),
        getPendingActions()
      ]);

      // Process metrics
      if (metricsRes.success) {
        const metricsData = metricsRes.data;
        const versusOf = (m, nothing) => (m.hasPrevious === false
          ? `${nothing} in the ${PERIOD_WORDS[timeFilter]}`
          : `vs. ${PERIOD_WORDS[timeFilter]}`);
        const rate = metricsData.commission.effectiveRate ?? metricsData.commission.platformRate;
        const paidCount = metricsData.revenue.bookings ?? 0;
        setSeries(metricsData.series || []);
        setStats([
          {
            // StayHaven's own income: the commission on website & app bookings.
            label: 'StayHaven Earnings',
            note: `Our ${rate}% commission`,
            value: formatNPR(metricsData.commission.value),
            ...changeOf(metricsData.commission),
            desc: versusOf(metricsData.commission, 'No commission'),
            icon: 'payments',
            gradient: 'linear-gradient(135deg, #06B6D4 0%, #0D9488 100%)'
          },
          {
            // Money guests paid hotels for bookings made through StayHaven.
            label: 'Booking Value',
            note: `Paid to hotels · ${paidCount} ${paidCount === 1 ? 'booking' : 'bookings'}`,
            value: formatNPR(metricsData.revenue.value),
            ...changeOf(metricsData.revenue),
            desc: versusOf(metricsData.revenue, 'No paid bookings'),
            icon: 'event_available',
            gradient: 'linear-gradient(135deg, #3B82F6 0%, #8B5CF6 100%)'
          },
          {
            label: 'Active Users',
            value: metricsData.activeUsers.value.toLocaleString(),
            ...changeOf(metricsData.activeUsers),
            desc: metricsData.activeUsers.description,
            icon: 'group',
            gradient: 'linear-gradient(135deg, #6366F1 0%, #4F46E5 100%)'
          },
          {
            label: 'Pending Approvals',
            value: `${metricsData.pendingApprovals.hotels} ${metricsData.pendingApprovals.hotels === 1 ? 'Hotel' : 'Hotels'}`,
            trend: `${metricsData.pendingApprovals.reviews} ${metricsData.pendingApprovals.reviews === 1 ? 'Review' : 'Reviews'}`,
            trendUp: null,
            desc: metricsData.pendingApprovals.description,
            icon: 'pending_actions',
            gradient: 'linear-gradient(135deg, #F59E0B 0%, #D97706 100%)'
          },
        ]);
      }

      // Process bookings
      if (bookingsRes.success) {
        const formattedBookings = bookingsRes.data.map(booking => ({
          guest: booking.guest,
          email: booking.email,
          avatar: booking.avatar,
          hotel: booking.hotel,
          date: formatDate(booking.date),
          amount: formatNPR(booking.amount),
          commission: formatNPR(booking.commission),
          status: booking.status,
          statusType: booking.statusType
        }));
        setRecentBookings(formattedBookings);
      }

      // Process activity
      if (activityRes.success) {
        setActivityFeed(activityRes.data);
      }

      // Process pending actions
      if (pendingRes.success) {
        setPendingActions(pendingRes.data);
      }

      // Commission is charged at one platform-wide rate (System Configuration);
      // the old per-category bars were hard-coded and didn't match what
      // Finance actually charges.
      const c = metricsRes.success ? metricsRes.data.commission : null;
      setCommissionBreakdown(c == null ? [] : [
        { type: 'Platform rate', percentage: Math.min(100, Number(c.platformRate) || 0), rate: `${c.platformRate}%`, note: 'Set in System Configuration' },
        ...(c.hotelsWithOwnRate > 0 ? [{ type: 'Hotels with their own rate', count: c.hotelsWithOwnRate, note: 'Set per hotel in Finance' }] : []),
        ...(c.effectiveRate != null ? [{ type: 'Charged in this period', percentage: Math.min(100, Number(c.effectiveRate) || 0), rate: `${c.effectiveRate}%`, note: 'Commission ÷ room charges' }] : []),
      ]);

    } catch (error) {
      toast.error(apiError(error, 'Failed to load dashboard data'));
    } finally {
      setLoading(false);
    }
  }, [timeFilter]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  return (
    <SuperAdminLayout pageTitle="Dashboard Overview">
      <div className="sad-container">

        {/* Top Metrics Row */}
        <div className="sad-stats-grid">
          {loading ? (
            // Loading skeletons
            Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="sad-stat-card sad-skeleton">
                <div className="sad-skeleton-icon" />
                <div className="sad-stat-info">
                  <div className="sad-skeleton-line" style={{ width: '60%', height: '16px' }} />
                  <div className="sad-skeleton-line" style={{ width: '80%', height: '24px', marginTop: '8px' }} />
                  <div className="sad-skeleton-line" style={{ width: '70%', height: '14px', marginTop: '8px' }} />
                </div>
              </div>
            ))
          ) : (
            stats.map((stat, index) => (
              <div key={index} className="sad-stat-card">
                <div className="sad-stat-icon-wrapper" style={{ background: stat.gradient }}>
                  <span className="material-symbols-outlined">{stat.icon}</span>
                </div>
                <div className="sad-stat-info">
                  <p className="sad-stat-label">{stat.label}</p>
                  <h3 className="sad-stat-value">{stat.value}</h3>
                  {stat.note && <p className="sad-stat-note">{stat.note}</p>}
                  <div className="sad-stat-footer">
                    <span className={`sad-stat-trend ${stat.trendUp === true ? 'positive' : stat.trendUp === false ? 'negative' : 'neutral'}`}>
                      <span className="material-symbols-outlined text-sm">
                        {stat.trendUp === true ? 'trending_up' : stat.trendUp === false ? 'trending_down' : 'sync'}
                      </span>
                      {stat.trend}
                    </span>
                    <span className="sad-stat-desc">{stat.desc}</span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Charts and Distribution Grid */}
        <div className="sad-charts-grid">

          {/* Sales Analytics Chart (Large Panel) */}
          <div className="sad-card sad-chart-panel">
            <div className="sad-card-header">
              <div>
                <h3 className="sad-card-title">Bookings Through StayHaven</h3>
                <p className="sad-card-subtitle">Paid website &amp; app bookings by day (Nepal time). Walk-ins and bookings made at reception aren&apos;t counted.</p>
              </div>
              <div className="sad-filters">
                {['24h', '7d', '30d', '90d'].map((f) => (
                  <button
                    key={f}
                    className={`sad-filter-btn ${timeFilter === f ? 'active' : ''}`}
                    onClick={() => setTimeFilter(f)}
                  >
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="sad-chart-stats">
              <div className="sad-c-stat">
                <span className="sad-c-value">{loading ? '-' : stats[1]?.value || 'Rs. 0'}</span>
                <span className="sad-c-label">Booking value (paid to hotels)</span>
              </div>
              <div className="sad-c-stat">
                <span className={`sad-c-value ${loading || stats[1]?.trendUp == null ? '' : stats[1].trendUp ? 'positive' : 'negative'}`}>
                  {loading ? '-' : stats[1]?.trendUp == null ? '—' : stats[1].trend}
                </span>
                <span className="sad-c-label">Booking growth</span>
              </div>
              <div className="sad-c-stat">
                <span className="sad-c-value">{loading ? '-' : stats[0]?.value || 'Rs. 0'}</span>
                <span className="sad-c-label">StayHaven earnings</span>
              </div>
            </div>

            {loading && !series.length ? (
              <div className="sad-skeleton-line" style={{ width: '100%', height: '200px', marginTop: '1rem' }} />
            ) : (
              <SalesChart series={series} unit={timeFilter === '24h' ? 'hour' : 'day'} />
            )}
          </div>

          {/* Revenue Breakdown */}
          <div className="sad-card sad-breakdown-panel">
            <div className="sad-card-header">
              <div>
                <h3 className="sad-card-title">Commission Rates</h3>
                <p className="sad-card-subtitle">What StayHaven charges on room bookings</p>
              </div>
            </div>

            <div className="sad-breakdown-content">
              {commissionBreakdown.map((item, index) => (
                <div key={index} className="sad-progress-item">
                  <div className="sad-progress-header">
                    <span className="sad-progress-label">{item.type}</span>
                    <span className="sad-progress-val">{item.rate ?? item.count}</span>
                  </div>
                  {item.percentage != null && (
                    <div className="sad-progress-track" aria-hidden="true">
                      <div className="sad-progress-bar" style={{ width: `${item.percentage}%`, background: index === 0 ? 'var(--sa-purple)' : 'var(--sa-teal)' }} />
                    </div>
                  )}
                  <p className="sad-progress-note">{item.note}</p>
                </div>
              ))}
            </div>

            <div className="sad-pending-box">
              <h4 className="sad-pending-title">Pending Actions</h4>
              <div className="sad-pending-list">
                {loading ? (
                  <div className="sad-skeleton-line" style={{ width: '100%', height: '40px' }} />
                ) : (
                  pendingActions.map((action, i) => {
                    const targetRoute = action.link || '/finance';
                    return (
                      <div
                        key={i}
                        className={`sad-pending-item ${action.severity}`}
                        onClick={() => navigate(targetRoute)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            navigate(targetRoute);
                          }
                        }}
                        style={{ cursor: 'pointer' }}
                      >
                        <span className="material-symbols-outlined">
                          {PENDING_ICONS[action.type] || 'account_balance_wallet'}
                        </span>
                        <p>{action.text}</p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

        </div>

        {/* Bottom Booking & Activity Grid */}
        <div className="sad-bottom-grid">

          {/* Recent Bookings Table */}
          <div className="sad-card sad-table-panel">
            <div className="sad-card-header">
              <div>
                <h3 className="sad-card-title">Recent Bookings</h3>
                <p className="sad-card-subtitle">Latest guest reservation actions</p>
              </div>
              <button type="button" className="sad-text-link" onClick={() => navigate('/finance')}>
                View All Bookings
              </button>
            </div>

            <div className="sad-table-wrapper">
              <table className="sad-table">
                <thead>
                  <tr>
                    <th>Guest</th>
                    <th>Hotel</th>
                    <th className="num">Total</th>
                    <th className="status">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    Array.from({ length: 4 }).map((_, i) => (
                      <tr key={i}>
                        <td colSpan="4">
                          <div className="sad-skeleton-line" style={{ width: '100%', height: '40px' }} />
                        </td>
                      </tr>
                    ))
                  ) : recentBookings.length === 0 ? (
                    <tr>
                      <td colSpan="4" style={{ textAlign: 'center', padding: '2rem' }}>
                        No recent bookings found
                      </td>
                    </tr>
                  ) : (
                    recentBookings.map((b, i) => (
                      <tr key={i}>
                        <td>
                          <div className="sad-guest-cell">
                            <GuestAvatar name={b.guest} src={b.avatar} />
                            <div className="sad-cell-text">
                              <p className="sad-guest-name" title={b.guest}>{b.guest}</p>
                              <p className="sad-guest-email" title={b.email}>{b.email}</p>
                            </div>
                          </div>
                        </td>
                        <td data-label="Hotel">
                          <div className="sad-cell-text">
                            <p className="sad-cell-main" title={b.hotel}>{b.hotel}</p>
                            <p className="sad-cell-sub">Booked {b.date}</p>
                          </div>
                        </td>
                        <td data-label="Total" className="num">
                          <div className="sad-cell-text">
                            <p className="sad-cell-main">{b.amount}</p>
                            <p className="sad-cell-sub">{b.commission} commission</p>
                          </div>
                        </td>
                        <td data-label="Status" className="status">
                          <span className={`sad-status-badge ${b.statusType}`}>
                            {b.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Real-time Activity Feed */}
          <div className="sad-card sad-activity-panel">
            <div className="sad-card-header">
              <div>
                <h3 className="sad-card-title">Platform Activity</h3>
                <p className="sad-card-subtitle">New bookings and hotels waiting for approval</p>
              </div>
            </div>

            <div className="sad-activity-list">
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="sad-skeleton-line" style={{ width: '100%', height: '60px', marginBottom: '12px' }} />
                ))
              ) : activityFeed.length === 0 ? (
                <div style={{ padding: '2rem', textAlign: 'center', color: '#94A3B8' }}>
                  No recent activity
                </div>
              ) : (
                activityFeed.map((act, index) => (
                  <div key={index} className="sad-activity-item">
                    <div className="sad-activity-badge-line">
                      <span className={`sad-activity-dot ${act.status}`}></span>
                      <span className="sad-activity-time">{act.time}</span>
                    </div>
                    <div className="sad-activity-body">
                      <h5 className="sad-activity-title">{act.action}</h5>
                      <p className="sad-activity-desc">{act.detail}</p>
                      <span className={`sad-activity-tag ${act.status}`}>{act.badge}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>

      </div>
    </SuperAdminLayout>
  );
};

export default SuperadminDashboard;
