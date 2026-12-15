import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useTheme } from '../../../../core/hooks/useTheme';
import {
    Search,
    ChevronDown,
    Receipt,
    CreditCard,
    DollarSign,
    Clock,
    CheckCircle,
    XCircle,
    AlertCircle,
    FileText,
    Printer,
    Download,
    Eye,
    Loader2,
    TrendingUp,
    ArrowUpRight,
    ArrowDownRight,
    Calendar,
    User,
    Filter,
    X,
    Building2
} from 'lucide-react';
import './BillingView.css';
import * as receptionApi from '../../../../core/api/services/reception.service';
import RefundsToReturn from './RefundsToReturn';
import RefundApprovals from './RefundApprovals';
import BankTransferReview from './BankTransferReview';
import StaysDue from './StaysDue';
import TaxInvoicesPanel from './TaxInvoicesPanel';
import { printStayBill, issueAndPrintTaxInvoice } from '../../../../shared/billing/printStayBill';
import { bookingRef } from '../../../../core/utils/bookingRef';
import { getActiveProperty } from '../../../../core/utils/authSession';

const BillingView = () => {
    const { isDark } = useTheme();
    const [invoices, setInvoices] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [showStatusDropdown, setShowStatusDropdown] = useState(false);
    const [selectedInvoice, setSelectedInvoice] = useState(null);
    const [revenueTrend, setRevenueTrend] = useState(null);
    const [loadError, setLoadError] = useState('');
    // Every stay that still owes (room + room service), from the Money due list.
    const [due, setDue] = useState({ total: 0, count: 0, loaded: false });

    // Get hotel info for invoice branding
    const hotelInfo = useMemo(() => {
        const stored = getActiveProperty();
        return typeof stored === 'object' && stored?.name ? stored : null;
    }, []);

    const loadInvoices = async () => {
        setIsLoading(true);
        setLoadError('');
        try {
            const res = await receptionApi.getInvoices({ limit: 200 });
            if (res?.success && res.data) {
                const mapped = res.data.map(inv => ({
                    _id: inv._id,
                    id: inv.invoiceId || inv.invoiceNumber || inv._id,
                    bookingId: inv.bookingRef || inv.booking?.bookingId || inv.bookingId || '',
                    bookingObjectId: String(inv.booking?._id || inv.booking || ''),
                    guest: {
                        name: inv.guest?.fullName || inv.guestName || 'Unknown',
                        initials: (inv.guest?.fullName || inv.guestName || 'U').split(' ').map(n => n[0]).join('')
                    },
                    room: {
                        type: inv.room?.type || inv.roomType || 'Standard',
                        number: inv.room?.roomNumber || inv.roomNumber || ''
                    },
                    checkIn: inv.checkIn ? new Date(inv.checkIn) : new Date(),
                    checkOut: inv.checkOut ? new Date(inv.checkOut) : new Date(),
                    nights: inv.nights || 1,
                    charges: {
                        room: inv.charges?.room || 0,
                        extras: inv.charges?.extras || 0,
                        taxRate: inv.charges?.taxRate ?? 0,
                        tax: inv.charges?.tax || 0,
                        total: inv.charges?.total || inv.totalAmount || 0
                    },
                    paid: inv.paid ?? 0,
                    balance: inv.balance ?? 0,
                    status: inv.status || 'pending',
                    paymentMethod: inv.paymentMethod || 'N/A',
                    invoiceDate: inv.invoiceDate || inv.issuedAt ? new Date(inv.invoiceDate || inv.issuedAt) : new Date(),
                    dueDate: inv.dueDate ? new Date(inv.dueDate) : new Date(),
                }));
                setInvoices(mapped);
            } else {
                setLoadError('Unable to load billing data. Please try again.');
            }
            // Revenue trend from backend summary
            if (res?.summary) {
                const { thisMonthRevenue = 0, prevMonthRevenue = 0 } = res.summary;
                if (prevMonthRevenue > 0) {
                    setRevenueTrend(((thisMonthRevenue - prevMonthRevenue) / prevMonthRevenue * 100).toFixed(1));
                } else if (thisMonthRevenue > 0) {
                    setRevenueTrend(100);
                }
            }
        } catch {
            setLoadError('Unable to load billing data. Please try again.');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        loadInvoices();
    }, []);

    useEffect(() => {
        const handler = (e) => {
            if (!e.target.closest('.bl-filter-dropdown')) setShowStatusDropdown(false);
        };
        document.addEventListener('click', handler);
        return () => document.removeEventListener('click', handler);
    }, []);

    const filteredInvoices = useMemo(() => {
        return invoices.filter(inv => {
            if (searchQuery) {
                const q = searchQuery.toLowerCase();
                if (!inv.id.toLowerCase().includes(q) && !inv.guest.name.toLowerCase().includes(q) && !inv.bookingId.toLowerCase().includes(q)) return false;
            }
            if (statusFilter !== 'all' && inv.status !== statusFilter) return false;
            return true;
        });
    }, [invoices, searchQuery, statusFilter]);

    const stats = useMemo(() => ({
        totalRevenue: invoices.reduce((s, i) => s + i.paid, 0),
        pending: invoices.filter(i => i.status === 'pending').reduce((s, i) => s + i.charges.total, 0),
        // What overdue invoices still owe (not their full totals).
        overdue: invoices.filter(i => i.status === 'overdue').reduce((s, i) => s + (Number(i.balance) || 0), 0),
        overdueCount: invoices.filter(i => i.status === 'overdue').length,
        invoiceCount: invoices.length,
        paidCount: invoices.filter(i => i.status === 'paid').length,
        pendingCount: invoices.filter(i => i.status === 'pending').length,
    }), [invoices]);

    const getStatusConfig = (status) => {
        const configs = {
            'paid': { class: 'bl-status-paid', label: 'Paid', icon: CheckCircle },
            'pending': { class: 'bl-status-pending', label: 'Pending', icon: Clock },
            'overdue': { class: 'bl-status-overdue', label: 'Overdue', icon: AlertCircle },
            'partial': { class: 'bl-status-partial', label: 'Partial', icon: DollarSign },
            'refunded': { class: 'bl-status-refunded', label: 'Refunded', icon: ArrowDownRight },
        };
        return configs[status] || { class: '', label: status, icon: Receipt };
    };

    const formatCurrency = (amount) => `Rs. ${Number(amount || 0).toLocaleString('en-IN')}`;
    const formatDate = (date) => new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    // ── Invoice Action Handlers ──
    const handleViewInvoice = useCallback((inv) => {
        setSelectedInvoice(inv);
    }, []);

    // The stay's bill: its tax invoice once the guest has checked out (each
    // print counted, reprints marked as copies), the guest folio before that.
    // "Download PDF" opens the same page; the print dialog saves it as a PDF.
    const [issuePrompt, setIssuePrompt] = useState(null);
    const [taxListKey, setTaxListKey] = useState(0);
    const handlePrintInvoice = useCallback(async (inv) => {
        const result = await printStayBill(inv.bookingObjectId);
        if (result?.kind === 'folio' && result.canIssue) setIssuePrompt({ ...inv, cancelledNumbers: result.cancelled || [] });
        if (result?.kind === 'tax-invoice') setTaxListKey((k) => k + 1);
    }, []);
    const handleDownloadInvoice = handlePrintInvoice;
    const issueNow = async () => {
        const inv = issuePrompt;
        setIssuePrompt(null);
        if (await issueAndPrintTaxInvoice(inv.bookingObjectId)) setTaxListKey((k) => k + 1);
    };
    const roomLabel = (room) => `${room.type}${room.number ? ` · Room ${room.number}` : ' · room to be assigned'}`;

    return (
        <div className={`billing-view ${isDark ? 'dark' : ''}`}>
            {!!loadError && (
                <div style={{ marginBottom: 14, padding: '12px 14px', borderRadius: 10, border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{loadError}</span>
                    <button
                        onClick={loadInvoices}
                        style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fff', color: '#991b1b', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* Revenue Stats */}
            <div className="bl-stats-grid">
                <div className="bl-stat-card bl-revenue">
                    <div className="bl-stat-icon-wrap revenue">
                        <DollarSign size={22} />
                    </div>
                    <div className="bl-stat-info">
                        <span className="bl-stat-number">{formatCurrency(stats.totalRevenue)}</span>
                        <span className="bl-stat-label">Collected on invoices</span>
                        {revenueTrend !== null && (
                        <span className={`bl-stat-trend ${Number(revenueTrend) >= 0 ? 'up' : 'down'}`} title="Compared with last month">
                            {Number(revenueTrend) >= 0 ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                            {Number(revenueTrend) >= 0 ? '+' : ''}{revenueTrend}% vs last month
                        </span>
                        )}
                    </div>
                </div>
                <button
                    type="button"
                    className={`bl-stat-card bl-pending-rev ${due.total > 0 ? 'bl-has-due' : ''}`}
                    onClick={() => document.getElementById('stays-due-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                >
                    <div className="bl-stat-icon-wrap pending">
                        <Clock size={22} />
                    </div>
                    <div className="bl-stat-info">
                        <span className="bl-stat-number" style={due.total > 0 ? { color: '#dc2626' } : undefined}>{due.loaded ? formatCurrency(due.total) : '…'}</span>
                        <span className="bl-stat-label">Money due{due.loaded ? ` (${due.count} stay${due.count === 1 ? '' : 's'})` : ''}</span>
                    </div>
                </button>
                <div className="bl-stat-card bl-overdue-rev">
                    <div className="bl-stat-icon-wrap overdue">
                        <AlertCircle size={22} />
                    </div>
                    <div className="bl-stat-info">
                        <span className="bl-stat-number">{formatCurrency(stats.overdue)}</span>
                        <span className="bl-stat-label">Overdue invoices ({stats.overdueCount})</span>
                    </div>
                </div>
                <div className="bl-stat-card bl-total-inv">
                    <div className="bl-stat-icon-wrap invoices">
                        <FileText size={22} />
                    </div>
                    <div className="bl-stat-info">
                        <span className="bl-stat-number">{stats.invoiceCount}</span>
                        <span className="bl-stat-label">Invoices ({stats.paidCount} paid)</span>
                    </div>
                </div>
            </div>

            <RefundApprovals onDecided={loadInvoices} />
            <RefundsToReturn />

            <StaysDue onChanged={loadInvoices} onLoaded={(rows) => setDue({ total: rows.reduce((sum, r) => sum + r.total, 0), count: rows.length, loaded: true })} />
            <BankTransferReview onSettled={loadInvoices} />
            <TaxInvoicesPanel key={taxListKey} />

            <h2 className="bl-section-title" id="room-charges-title">Room charges</h2>
            <p className="bl-section-sub">The room part of each stay and what has been paid on it. Print gives the stay’s whole bill: its tax invoice after check-out, the guest folio before.</p>

            {/* Filter Bar */}
            <div className="bl-filter-bar">
                <div className="bl-search-wrapper">
                    <Search className="bl-search-icon" size={18} />
                    <input
                        type="text"
                        className="bl-search-input"
                        placeholder="Search invoice, guest, booking..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                </div>

                <div className="bl-filter-dropdown relative">
                    <button
                        className="bl-filter-btn"
                        onClick={(e) => { e.stopPropagation(); setShowStatusDropdown(!showStatusDropdown); }}
                    >
                        <span>{statusFilter === 'all' ? 'All Status' : statusFilter.charAt(0).toUpperCase() + statusFilter.slice(1)}</span>
                        <ChevronDown size={16} />
                    </button>
                    {showStatusDropdown && (
                        <div className="bl-dropdown-menu">
                            {['all', 'paid', 'pending', 'overdue', 'partial', 'refunded'].map(s => (
                                <button
                                    key={s}
                                    className={`bl-dropdown-item ${statusFilter === s ? 'active' : ''}`}
                                    onClick={() => { setStatusFilter(s); setShowStatusDropdown(false); }}
                                >
                                    {s === 'all' ? 'All Status' : s.charAt(0).toUpperCase() + s.slice(1)}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Loading */}
            {isLoading && (
                <div className="bl-loading">
                    <Loader2 className="bl-loading-spinner" size={32} />
                    <p>Loading billing data...</p>
                </div>
            )}

            {/* Empty */}
            {!isLoading && filteredInvoices.length === 0 && (
                <div className="bl-empty-state">
                    <Receipt size={48} className="bl-empty-icon" />
                    <h3>No invoices found</h3>
                    <p>Try adjusting your search or filters.</p>
                </div>
            )}

            {/* Invoice Cards Grid */}
            {!isLoading && filteredInvoices.length > 0 && (
                <div className="bl-invoices-grid">
                    {filteredInvoices.map(inv => {
                        const statusConfig = getStatusConfig(inv.status);
                        const StatusIcon = statusConfig.icon;
                        return (
                            <div key={inv.id} className={`bl-invoice-card ${inv.status}`}>
                                <div className="bl-invoice-header">
                                    <div className="bl-invoice-id-wrap">
                                        <Receipt size={16} />
                                        <span className="bl-invoice-id">{inv.id}</span>
                                    </div>
                                    <span className={`bl-invoice-status ${statusConfig.class}`}>
                                        <StatusIcon size={12} />
                                        {statusConfig.label}
                                    </span>
                                </div>

                                <div className="bl-invoice-guest">
                                    <div className="bl-invoice-avatar">
                                        {inv.guest.initials}
                                    </div>
                                    <div className="bl-invoice-guest-info">
                                        <span className="bl-guest-name">{inv.guest.name}</span>
                                        <span className="bl-booking-id" title={inv.bookingId}>{bookingRef(inv.bookingId)}</span>
                                    </div>
                                </div>

                                <div className="bl-invoice-details">
                                    <div className="bl-detail-row">
                                        <span className="bl-detail-label">Room</span>
                                        <span className="bl-detail-value">{roomLabel(inv.room)}</span>
                                    </div>
                                    <div className="bl-detail-row">
                                        <span className="bl-detail-label">Stay</span>
                                        <span className="bl-detail-value">{inv.nights} night{inv.nights > 1 ? 's' : ''}</span>
                                    </div>
                                    <div className="bl-detail-row">
                                        <span className="bl-detail-label">Payment</span>
                                        <span className="bl-detail-value">{inv.paymentMethod}</span>
                                    </div>
                                </div>

                                <div className="bl-invoice-amounts">
                                    <div className="bl-amount-row">
                                        <span>Room Charges</span>
                                        <span>{formatCurrency(inv.charges.room)}</span>
                                    </div>
                                    <div className="bl-amount-row">
                                        <span>Extras</span>
                                        <span>{formatCurrency(inv.charges.extras)}</span>
                                    </div>
                                    <div className="bl-amount-row">
                                        <span>Tax ({inv.charges.taxRate}%)</span>
                                        <span>{formatCurrency(inv.charges.tax)}</span>
                                    </div>
                                    <div className="bl-amount-row bl-total-row">
                                        <span>Total</span>
                                        <span>{formatCurrency(inv.charges.total)}</span>
                                    </div>
                                    {inv.balance > 0 && (
                                        <div className="bl-amount-row bl-balance-row">
                                            <span>Balance Due</span>
                                            <span>{formatCurrency(inv.balance)}</span>
                                        </div>
                                    )}
                                </div>

                                <div className="bl-invoice-footer">
                                    <span className="bl-invoice-date">
                                        <Calendar size={12} />
                                        {formatDate(inv.invoiceDate)}
                                    </span>
                                    <div className="bl-invoice-actions">
                                        <button className="bl-action-btn" title="View" onClick={() => handleViewInvoice(inv)}>
                                            <Eye size={15} />
                                        </button>
                                        <button className="bl-action-btn" title="Print the stay's bill" aria-label={`Print the bill for ${inv.guest.name}`} onClick={() => handlePrintInvoice(inv)}>
                                            <Printer size={15} />
                                        </button>
                                        <button className="bl-action-btn" title="Download PDF" onClick={() => handleDownloadInvoice(inv)}>
                                            <Download size={15} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {!isLoading && filteredInvoices.length > 0 && (
                <div className="bl-results-info">
                    Showing <strong>{filteredInvoices.length}</strong> of <strong>{invoices.length}</strong> invoices
                </div>
            )}

            {issuePrompt && (
                <div className="bl-modal-overlay" onClick={() => setIssuePrompt(null)}>
                    <div className="bl-modal-content" role="dialog" aria-modal="true" aria-labelledby="bl-issue-title" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()}>
                        <div className="bl-modal-header">
                            <h3 id="bl-issue-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>No tax invoice for this stay yet</h3>
                            <button className="bl-modal-close" onClick={() => setIssuePrompt(null)} aria-label="Close"><X size={18} /></button>
                        </div>
                        <div className="bl-modal-body">
                            <p style={{ marginTop: 0 }}>
                                {issuePrompt.cancelledNumbers?.length
                                    ? `${issuePrompt.guest.name}'s tax invoice ${issuePrompt.cancelledNumbers[issuePrompt.cancelledNumbers.length - 1]} was cancelled, and no new one has been issued yet.`
                                    : `${issuePrompt.guest.name} has checked out, but no tax invoice was issued for the stay.`}
                                {' '}The folio you just printed is not a tax invoice. Issue one now? It gets the next invoice number and today’s date.
                            </p>
                            <div className="bl-modal-actions">
                                <button className="bl-modal-btn bl-modal-btn-secondary" onClick={() => setIssuePrompt(null)}>Not now</button>
                                <button className="bl-modal-btn bl-modal-btn-primary" onClick={issueNow}><FileText size={15} /> Issue and print</button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Invoice Detail Modal ── */}
            {selectedInvoice && (
                <div className="bl-modal-overlay" onClick={() => setSelectedInvoice(null)}>
                    <div className="bl-modal-content" onClick={e => e.stopPropagation()}>
                        <div className="bl-modal-header">
                            <div>
                                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Room charges {selectedInvoice.id}</h3>
                                <span style={{ fontSize: 12, opacity: 0.6 }}>
                                    Issued {formatDate(selectedInvoice.invoiceDate)} &middot; Due {formatDate(selectedInvoice.dueDate)}
                                </span>
                            </div>
                            <button className="bl-modal-close" onClick={() => setSelectedInvoice(null)}>
                                <X size={18} />
                            </button>
                        </div>
                        <div className="bl-modal-body">
                            {/* Status badge */}
                            <div style={{ marginBottom: 20, display: 'flex', justifyContent: 'flex-end' }}>
                                <span className={`bl-invoice-status ${getStatusConfig(selectedInvoice.status).class}`}
                                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, padding: '4px 12px', borderRadius: 20, fontWeight: 600 }}>
                                    {React.createElement(getStatusConfig(selectedInvoice.status).icon, { size: 13 })}
                                    {getStatusConfig(selectedInvoice.status).label}
                                </span>
                            </div>

                            {/* Hotel branding */}
                            {hotelInfo?.name && (
                                <div style={{
                                    textAlign: 'center', marginBottom: 24, paddingBottom: 20,
                                    borderBottom: isDark ? '1px solid rgba(255,255,255,0.08)' : '1px solid #e2e8f0'
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 4 }}>
                                        <Building2 size={18} style={{ opacity: 0.5 }} />
                                        <span style={{ fontSize: 16, fontWeight: 700 }}>{hotelInfo.name}</span>
                                    </div>
                                    {hotelInfo.location && (
                                        <div style={{ fontSize: 12, opacity: 0.5 }}>
                                            {hotelInfo.location.address}{hotelInfo.location.city ? `, ${hotelInfo.location.city}` : ''}
                                        </div>
                                    )}
                                    {hotelInfo.contact && (
                                        <div style={{ fontSize: 11, opacity: 0.4, marginTop: 2 }}>
                                            {hotelInfo.contact.phone && `Tel: ${hotelInfo.contact.phone}`}
                                            {hotelInfo.contact.email && ` | ${hotelInfo.contact.email}`}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Guest & Booking details in two columns */}
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 20 }}>
                                <div className="bl-modal-section">
                                    <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, opacity: 0.5, marginBottom: 10 }}>Guest Details</div>
                                    <div className="bl-modal-row"><span className="bl-modal-label">Name</span><span style={{ fontWeight: 600 }}>{selectedInvoice.guest.name}</span></div>
                                    <div className="bl-modal-row"><span className="bl-modal-label">Booking</span><span title={selectedInvoice.bookingId}>{bookingRef(selectedInvoice.bookingId)}</span></div>
                                </div>
                                <div className="bl-modal-section">
                                    <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, opacity: 0.5, marginBottom: 10 }}>Room Details</div>
                                    <div className="bl-modal-row"><span className="bl-modal-label">Room</span><span>{roomLabel(selectedInvoice.room)}</span></div>
                                    <div className="bl-modal-row"><span className="bl-modal-label">Stay</span><span>{formatDate(selectedInvoice.checkIn)} → {formatDate(selectedInvoice.checkOut)}</span></div>
                                    <div className="bl-modal-row"><span className="bl-modal-label">Duration</span><span>{selectedInvoice.nights} night{selectedInvoice.nights !== 1 ? 's' : ''}</span></div>
                                </div>
                            </div>

                            {/* Charges table */}
                            <div style={{
                                borderRadius: 10, overflow: 'hidden', marginBottom: 20,
                                border: isDark ? '1px solid rgba(255,255,255,0.08)' : '1px solid #e2e8f0'
                            }}>
                                <div style={{
                                    padding: '10px 16px', fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5,
                                    background: isDark ? 'rgba(255,255,255,0.04)' : '#f8fafc',
                                    borderBottom: isDark ? '1px solid rgba(255,255,255,0.06)' : '1px solid #e2e8f0'
                                }}>
                                    Charges Breakdown
                                </div>
                                <div style={{ padding: '12px 16px' }}>
                                    <div className="bl-modal-row"><span>Room Charges</span><span style={{ fontWeight: 500 }}>{formatCurrency(selectedInvoice.charges.room)}</span></div>
                                    <div className="bl-modal-row"><span>Extras / Services</span><span style={{ fontWeight: 500 }}>{formatCurrency(selectedInvoice.charges.extras)}</span></div>
                                    <div className="bl-modal-row" style={{ opacity: 0.7 }}>
                                        <span>Tax ({selectedInvoice.charges.taxRate}%)</span>
                                        <span>{formatCurrency(selectedInvoice.charges.tax)}</span>
                                    </div>
                                    <div className="bl-modal-row" style={{
                                        fontWeight: 700, fontSize: 15, marginTop: 10, paddingTop: 10,
                                        borderTop: isDark ? '2px solid rgba(255,255,255,0.1)' : '2px solid #e2e8f0'
                                    }}>
                                        <span>Total</span><span>{formatCurrency(selectedInvoice.charges.total)}</span>
                                    </div>
                                </div>
                            </div>

                            {/* Payment summary */}
                            <div style={{
                                borderRadius: 10, padding: 16, marginBottom: 16,
                                background: isDark ? 'rgba(16,185,129,0.06)' : 'rgba(16,185,129,0.04)',
                                border: isDark ? '1px solid rgba(16,185,129,0.15)' : '1px solid rgba(16,185,129,0.12)'
                            }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                                    <span style={{ fontSize: 13 }}>Payment Method</span>
                                    <span style={{ fontWeight: 600, fontSize: 13 }}>{selectedInvoice.paymentMethod}</span>
                                </div>
                                {selectedInvoice.paid > 0 && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#10b981' }}>
                                        <span style={{ fontSize: 13 }}>Amount Paid</span>
                                        <span style={{ fontWeight: 700, fontSize: 14 }}>{formatCurrency(selectedInvoice.paid)}</span>
                                    </div>
                                )}
                                {selectedInvoice.balance > 0 && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#ef4444', marginTop: 6 }}>
                                        <span style={{ fontSize: 13, fontWeight: 600 }}>Balance Due</span>
                                        <span style={{ fontWeight: 700, fontSize: 14 }}>{formatCurrency(selectedInvoice.balance)}</span>
                                    </div>
                                )}
                            </div>

                            <div className="bl-modal-actions">
                                <button className="bl-modal-btn bl-modal-btn-secondary" onClick={() => handlePrintInvoice(selectedInvoice)}>
                                    <Printer size={15} /> Print bill
                                </button>
                                <button className="bl-modal-btn bl-modal-btn-primary" onClick={() => handleDownloadInvoice(selectedInvoice)}>
                                    <Download size={15} /> Download PDF
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default BillingView;
