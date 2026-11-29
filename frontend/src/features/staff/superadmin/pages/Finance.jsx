import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import SuperAdminLayout from './SuperAdminLayout';
import { toast } from 'react-toastify';
import { apiError } from '../utils/apiError';
import FinanceRates from './FinanceRates';
import {
  getFinanceOverview,
  getRevenueSummary,
  getRevenueByHotel,
  getRevenueBreakdown,
  getPaymentMethodMix,
  getFinancialReport,
} from '../../../../core/api/services/finance.service';
import { formatRs } from '../utils/format';
import './Finance.css';
import './Memberships.css';

const METHOD_LABELS = {
  khalti: 'Khalti', esewa: 'eSewa', card: 'Card', 'credit-card': 'Card', 'debit-card': 'Card',
  'bank-transfer': 'Bank transfer', cash: 'Cash', online: 'Online', upi: 'UPI',
};
const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'rates', label: 'Hotel rates' },
  { id: 'reports', label: 'Reports' },
];
const RANGE_WORDS = { '7d': 'last 7 days', '30d': 'last 30 days', '90d': 'last 90 days' };

// "2026-11-29" (a Nepal calendar day) shown as "29 Nov".
const shortDay = (key) => {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const longDay = (key) => {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const Finance = () => {
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(false);
  const [dateRange, setDateRange] = useState('30d');

  const [overview, setOverview] = useState(null);
  const [revenueSummary, setRevenueSummary] = useState(null);
  const [revenueByHotel, setRevenueByHotel] = useState([]);
  const [channelBreakdown, setChannelBreakdown] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [reportData, setReportData] = useState([]);
  const [exporting, setExporting] = useState(false);

  const dateParams = useMemo(() => ({ dateRange }), [dateRange]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const [overviewRes, summaryRes, byHotelRes, breakdownRes, methodsRes] = await Promise.all([
        getFinanceOverview(dateParams),
        getRevenueSummary(dateParams),
        getRevenueByHotel({ ...dateParams, page: 1, limit: 25 }),
        getRevenueBreakdown({ ...dateParams, groupBy: 'channel' }),
        getPaymentMethodMix(dateParams),
      ]);
      setOverview(overviewRes.data);
      setRevenueSummary(summaryRes.data);
      setRevenueByHotel(byHotelRes.data || []);
      setChannelBreakdown(breakdownRes.data || []);
      setPaymentMethods(methodsRes.data || []);
    } catch (error) {
      toast.error(apiError(error, 'Failed to load finance data'));
    } finally {
      setLoading(false);
    }
  }, [dateParams]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const result = await getFinancialReport(dateParams);
      setReportData(result.data || []);
    } catch (error) {
      toast.error(apiError(error, 'Failed to load report'));
    } finally {
      setLoading(false);
    }
  }, [dateParams]);

  useEffect(() => {
    if (activeTab === 'overview') loadOverview();
    else if (activeTab === 'reports') loadReport();
  }, [activeTab, loadOverview, loadReport]);

  const exportReport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const result = await getFinancialReport({ ...dateParams, format: 'csv' });
      const blob = new Blob([result], { type: 'text/csv;charset=utf-8' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `stayhaven-finance-${dateRange}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      toast.success('Report downloaded');
    } catch (error) {
      toast.error(apiError(error, 'Failed to export report'));
    } finally {
      setExporting(false);
    }
  };

  const kpis = overview?.kpis;
  const waterfall = overview?.waterfall;
  const byDay = revenueSummary?.byDay || [];
  const maxDaily = Math.max(1, ...byDay.map((d) => d.revenue));
  const labelEvery = byDay.length > 31 ? 10 : byDay.length > 7 ? 5 : 1;
  const showsRange = ['overview', 'reports'].includes(activeTab);

  return (
    <SuperAdminLayout pageTitle="Finance Management">
      <div className="finance-page">
        <div className="finance-header">
          <div className="tab-navigation" role="tablist" aria-label="Finance sections">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {showsRange && (
            <div className="finance-header-actions">
              <div className="date-range-picker">
                <span className="material-symbols-outlined" aria-hidden="true">calendar_month</span>
                <select value={dateRange} onChange={(e) => setDateRange(e.target.value)} aria-label="Period">
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                  <option value="90d">Last 90 days</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {activeTab === 'rates' && <FinanceRates />}

        {loading && ['overview', 'reports'].includes(activeTab) ? (
          <div className="fin-loading">
            <div className="fin-spinner" />
            <p>Loading finance data...</p>
          </div>
        ) : (
          <>
            {activeTab === 'overview' && overview && (
              <div className="revenue-tab">
                {/* Money that needs action, whatever the period */}
                <div className="fin-kpi-grid">
                  <Link to="/hotel-billing" className="fin-kpi-card accent-teal fin-kpi-link">
                    <div className="fin-kpi-icon"><span className="material-symbols-outlined">receipt_long</span></div>
                    <div>
                      <p className="fin-kpi-label">Hotels owe StayHaven</p>
                      <h3 className="fin-kpi-value">{formatRs(kpis.owedByHotels.amount)}</h3>
                      <span className="fin-kpi-meta">
                        {kpis.owedByHotels.count === 0 ? 'All hotel bills are paid'
                          : `${plural(kpis.owedByHotels.count, 'unpaid bill')}${kpis.owedByHotels.overdue ? ` · ${kpis.owedByHotels.overdue} overdue` : ''}${kpis.owedByHotels.awaitingCheck ? ` · ${kpis.owedByHotels.awaitingCheck} to check` : ''}`}
                      </span>
                    </div>
                  </Link>
                  <Link to="/member-management" className="fin-kpi-card accent-amber fin-kpi-link">
                    <div className="fin-kpi-icon"><span className="material-symbols-outlined">workspace_premium</span></div>
                    <div>
                      <p className="fin-kpi-label">Membership sales</p>
                      <h3 className="fin-kpi-value">{formatRs(kpis.membershipSales.amount)}</h3>
                      <span className="fin-kpi-meta">{plural(kpis.membershipSales.count, 'plan')} sold, {RANGE_WORDS[dateRange]}</span>
                    </div>
                  </Link>
                  <div className="fin-kpi-card accent-red">
                    <div className="fin-kpi-icon"><span className="material-symbols-outlined">error</span></div>
                    <div>
                      <p className="fin-kpi-label">Failed payments</p>
                      <h3 className="fin-kpi-value">{formatRs(kpis.failedPayments.amount)}</h3>
                      <span className="fin-kpi-meta">{plural(kpis.failedPayments.count, 'attempt')}, {RANGE_WORDS[dateRange]}</span>
                    </div>
                  </div>
                </div>

                {/* Where booking money goes */}
                <div className="fin-panel fin-waterfall-panel">
                  <div className="fin-panel-header">
                    <h3>Where booking money goes</h3>
                    <p>
                      {waterfall.bookings === 0
                        ? `No paid bookings were made through the StayHaven website or app in the ${RANGE_WORDS[dateRange]}.`
                        : `${plural(waterfall.bookings, 'paid booking')} made through the StayHaven website or app, ${RANGE_WORDS[dateRange]}. Guests pay the hotel; StayHaven bills the hotel its commission and VAT each month.`}
                    </p>
                  </div>
                  <div className="fin-waterfall">
                    {[
                      { label: 'Guests paid hotels', value: waterfall.grossRevenue, color: '#3b82f6', pct: 100 },
                      { label: `StayHaven commission (${overview.commissionRate}% platform rate)`, value: waterfall.platformCommission, color: '#8b5cf6' },
                      { label: 'VAT on the commission (13%)', value: waterfall.taxes, color: '#f59e0b' },
                      { label: 'Hotels keep', value: waterfall.netHotelPayout, color: '#00bfa6' },
                    ].map((step) => {
                      const pct = step.pct ?? (waterfall.grossRevenue ? (step.value / waterfall.grossRevenue) * 100 : 0);
                      return (
                        <div key={step.label} className="fin-waterfall-step">
                          <div className="fin-waterfall-label">
                            <span>{step.label}</span>
                            <strong>{formatRs(step.value)}</strong>
                          </div>
                          <div className="fin-waterfall-track">
                            <div className="fin-waterfall-bar" style={{ width: `${waterfall.grossRevenue ? Math.max(pct, 2) : 0}%`, background: step.color }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="fin-two-col">
                  <div className="fin-panel">
                    <div className="fin-panel-header">
                      <h3>Bookings through StayHaven per day</h3>
                      <p>What guests paid hotels, by the day they booked (Nepal time)</p>
                    </div>
                    {byDay.length > 0 && <p className="mem-sub fin-chart-range">{shortDay(byDay[0].date)} to {shortDay(byDay[byDay.length - 1].date)}</p>}
                    {byDay.every((d) => d.revenue === 0) ? (
                      <p className="fin-table-empty">No paid website or app bookings in this period.</p>
                    ) : (
                      <div className="fin-bar-chart" role="img" aria-label={`Booking value per day, ${RANGE_WORDS[dateRange]}`}>
                        {byDay.map((d, i) => (
                          <div key={d.date} className="fin-bar-col" title={`${longDay(d.date)}: ${formatRs(d.revenue)} · ${plural(d.bookings, 'booking')} · ${formatRs(d.commission)} commission`}>
                            <div className={`fin-bar ${d.revenue ? '' : 'fin-bar--empty'}`} style={{ height: `${(d.revenue / maxDaily) * 100}%` }} />
                            <span className="fin-bar-label">{(byDay.length - 1 - i) % labelEvery === 0 ? (labelEvery === 1 ? shortDay(d.date) : Number(d.date.slice(8))) : ''}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="fin-panel">
                    <div className="fin-panel-header">
                      <h3>Paid bookings by source</h3>
                      <p>Every paid booking at every hotel. Only the StayHaven website and app earn commission.</p>
                    </div>
                    {channelBreakdown.length === 0 ? (
                      <p className="fin-table-empty">No paid bookings in this period.</p>
                    ) : (
                      <div className="fin-breakdown-list">
                        {channelBreakdown.map((item) => (
                          <div key={item.key || item.label} className="fin-breakdown-item">
                            <div className="fin-breakdown-top">
                              <span className="fin-breakdown-label">
                                {item.label}
                                <span className={`fin-tag ${item.earnsCommission ? 'fin-tag--earns' : ''}`}>{item.earnsCommission ? 'Earns commission' : "Hotel's own"}</span>
                              </span>
                              <span className="fin-breakdown-val">{formatRs(item.revenue)} · {plural(item.count, 'booking')} · {item.percentage}%</span>
                            </div>
                            <div className="fin-breakdown-track">
                              <div className={`fin-breakdown-bar ${item.earnsCommission ? '' : 'fin-breakdown-bar--muted'}`} style={{ width: `${item.percentage}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {paymentMethods.length > 0 && (
                  <div className="fin-panel">
                    <div className="fin-panel-header">
                      <h3>Online and recorded payments</h3>
                      <p>Payments recorded in StayHaven, mostly into hotels&rsquo; own accounts, and how often each method went through</p>
                    </div>
                    <div className="fin-payment-grid">
                      {paymentMethods.map((method) => (
                        <div key={method.method} className="fin-payment-card">
                          <div className="fin-payment-icon">
                            <span className="material-symbols-outlined">account_balance_wallet</span>
                          </div>
                          <h4>{METHOD_LABELS[method.method] || method.method}</h4>
                          <p className="fin-payment-amount">{formatRs(method.amount)}</p>
                          <p className="fin-payment-meta">{plural(method.successCount, 'payment')} received of {method.count}</p>
                          <div className={`fin-success-rate ${method.successRate >= 90 ? 'good' : method.successRate >= 70 ? 'warn' : 'bad'}`}>
                            {method.successRate}% went through
                          </div>
                          {method.failedAmount > 0 && (
                            <p className="fin-payment-failed">{formatRs(method.failedAmount)} failed</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="fin-panel">
                  <div className="fin-panel-header">
                    <h3>By hotel</h3>
                    <p>Bookings made through StayHaven, {RANGE_WORDS[dateRange]}. Commission and VAT go on each hotel&rsquo;s monthly bill.</p>
                  </div>
                  {revenueByHotel.length === 0 ? (
                    <p className="fin-table-empty">No paid website or app bookings in this period.</p>
                  ) : (
                    <div className="fin-table-wrap">
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Hotel</th>
                            <th className="fin-num">Bookings</th>
                            <th className="fin-num">Guests paid</th>
                            <th className="fin-num">Rate</th>
                            <th className="fin-num">Commission</th>
                            <th className="fin-num">VAT</th>
                            <th className="fin-num">Hotel keeps</th>
                          </tr>
                        </thead>
                        <tbody>
                          {revenueByHotel.map((hotel) => (
                            <tr key={hotel.hotelId}>
                              <td className="fin-hotel-name" data-label="Hotel">{hotel.hotelName}</td>
                              <td className="fin-num" data-label="Bookings">{hotel.bookingCount}</td>
                              <td className="fin-num" data-label="Guests paid">{formatRs(hotel.grossRevenue)}</td>
                              <td className="fin-num" data-label="Rate">{hotel.commissionRate}%</td>
                              <td className="fin-num fin-commission" data-label="Commission">{formatRs(hotel.commission)}</td>
                              <td className="fin-num" data-label="VAT">{formatRs(hotel.taxes)}</td>
                              <td className="fin-num fin-payout" data-label="Hotel keeps">{formatRs(hotel.netPayout)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'reports' && (
              <div className="reports-tab">
                <div className="fin-panel">
                  <div className="fin-panel-header fin-panel-header-row">
                    <div>
                      <h3>Daily finance report</h3>
                      <p>Bookings through StayHaven and membership sales, by Nepal day, {RANGE_WORDS[dateRange]}</p>
                    </div>
                    <div className="reports-actions">
                      <button type="button" className="btn-primary" onClick={exportReport} disabled={exporting || reportData.length === 0}>
                        <span className="material-symbols-outlined" aria-hidden="true">download</span>
                        {exporting ? 'Preparing…' : 'Download CSV'}
                      </button>
                    </div>
                  </div>
                  {reportData.length === 0 ? (
                    <p className="fin-table-empty">Nothing happened in this period.</p>
                  ) : (
                    <div className="fin-table-wrap">
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Day</th>
                            <th className="fin-num">Bookings</th>
                            <th className="fin-num">Guests paid</th>
                            <th className="fin-num">Commission</th>
                            <th className="fin-num">VAT</th>
                            <th className="fin-num">Memberships</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reportData.map((row) => (
                            <tr key={row.date}>
                              <td data-label="Day">{longDay(row.date)}</td>
                              <td className="fin-num" data-label="Bookings">{row.bookings}</td>
                              <td className="fin-num" data-label="Guests paid">{formatRs(row.revenue)}</td>
                              <td className="fin-num fin-commission" data-label="Commission">{formatRs(row.commission)}</td>
                              <td className="fin-num" data-label="VAT">{formatRs(row.taxes)}</td>
                              <td className="fin-num" data-label="Memberships">{formatRs(row.memberships)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr>
                            <th scope="row">Total</th>
                            <td className="fin-num">{reportData.reduce((s, r) => s + r.bookings, 0)}</td>
                            <td className="fin-num">{formatRs(reportData.reduce((s, r) => s + r.revenue, 0))}</td>
                            <td className="fin-num fin-commission">{formatRs(reportData.reduce((s, r) => s + r.commission, 0))}</td>
                            <td className="fin-num">{formatRs(reportData.reduce((s, r) => s + r.taxes, 0))}</td>
                            <td className="fin-num">{formatRs(reportData.reduce((s, r) => s + r.memberships, 0))}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}

      </div>
    </SuperAdminLayout>
  );
};

export default Finance;
