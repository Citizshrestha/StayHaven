import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { ExpressCheckOutModalWrapped } from './ActionModals';
import { useTheme } from '../../../../core/hooks/useTheme';
import useModalA11y from '../../../../shared/hooks/useModalA11y';
import useGuestPhotoUpdates, { isSameGuest } from '../lib/useGuestPhotoUpdates';
import {
  Search,
  ChevronDown,
  LogIn,
  LogOut,
  Clock,
  User,
  Phone,
  Mail,
  CreditCard,
  Key,
  CheckCircle,
  XCircle,
  AlertCircle,
  Calendar,
  Loader2,
  X,
  FileText,
  MessageSquare,
  Send
} from 'lucide-react';
import * as receptionApi from '../../../../core/api/services/reception.service';
import RoomBlockedPicker from './RoomBlockedPicker';
import CheckInRoomSelect from './CheckInRoomSelect';
import RegistrationCheck from '../registration/RegistrationCheck';
import BulkCheckInResult from '../registration/BulkCheckInResult';
import { toast } from 'react-toastify';
import './CheckInOutView.css';
import { bookingRef } from '../../../../core/utils/bookingRef';

const roomDetails = (room, fallback = {}) => ({
  type: room?.type || room?.roomName || fallback.type || '',
  number: String(room?.roomNumber ?? room?.number ?? fallback.number ?? ''),
});

const mapArrival = (a, i) => {
  const statusRaw = String(a.status || '').toLowerCase();
  const mappedStatus = statusRaw === 'checked-in'
    ? 'checked-in'
    : statusRaw === 'arrived'
      ? 'arrived'
      : 'expected';

  return {
    id: a.bookingId || `ARR-${i}`,
    recordId: a._id || '',
    bookingId: a.bookingId || '',
    guest: {
      name: a.guest?.name || a.guestInfo?.name || 'Unknown',
      email: a.guest?.email || a.guestInfo?.email || '',
      phone: a.guest?.phone || a.guestInfo?.phone || '',
      avatar: a.guest?.avatarUrl || a.guest?.avatar || null,
      initials: (a.guest?.name || a.guestInfo?.name || 'U').split(' ').map(n => n[0]).join(''),
    },
    room: roomDetails(a.room),
    expectedTime: a.expectedTime || a.expectedArrivalTime || '',
    nights: a.durationNights || 1,
    status: mappedStatus,
    specialRequests: a.earlyCheckinRequested ? 'Early check-in requested' : null,
    paymentStatus: a.paymentStatus || 'pending',
  };
};

const mapDeparture = (d, i) => {
  const statusRaw = String(d.status || '').toLowerCase();
  const mappedStatus = statusRaw === 'checked-out' ? 'checked-out' : statusRaw === 'checking-out' ? 'checking-out' : 'in-room';

  return {
    id: d.bookingId || `DEP-${i}`,
    recordId: d._id || '',
    bookingId: d.bookingId || '',
    guest: {
      name: d.guest?.name || d.guestInfo?.name || 'Unknown',
      email: d.guest?.email || d.guestInfo?.email || '',
      phone: d.guest?.phone || d.guestInfo?.phone || '',
      avatar: d.guest?.avatarUrl || d.guest?.avatar || null,
      initials: (d.guest?.name || d.guestInfo?.name || 'U').split(' ').map(n => n[0]).join(''),
    },
    room: roomDetails(d.room),
    checkOutTime: d.checkOutTime || '11:00',
    // Still in after their check-out date: listed so they can be checked out.
    overdue: Boolean(d.overdue),
    dueOut: d.dueOut || null,
    stayDuration: d.stayDuration || d.durationNights || 1,
    status: mappedStatus,
    balance: d.balance ?? 0,
    balanceRoom: d.balanceRoom ?? d.balance ?? 0,
    balanceRoomService: d.balanceRoomService ?? 0,
    kitchenOrders: d.kitchenOrders ?? 0,
    minibarCharges: 0,
  };
};

const CheckInOutView = () => {
  const { isDark } = useTheme();
  const [activeTab, setActiveTab] = useState('arrivals');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);
  const [loadState, setLoadState] = useState({ arrivals: 'loading', departures: 'loading' });
  const requests = useRef({ arrivals: 0, departures: 0 });
  const isLoading = loadState[activeTab] === 'loading';
  const loadError = loadState[activeTab] === 'error';
  const ready = loadState[activeTab] === 'ready';
  const [data, setData] = useState({ arrivals: [], departures: [] });
  // A guest changed their photo: update their arrival / departure card.
  useGuestPhotoUpdates((update) => {
    const apply = (item) => (isSameGuest(update, item.guest) ? { ...item, guest: { ...item.guest, avatar: update.avatarUrl || null } } : item);
    setData((prev) => ({ arrivals: prev.arrivals.map(apply), departures: prev.departures.map(apply) }));
  });
  const [selectedGuest, setSelectedGuest] = useState(null);
  const [checkoutFor, setCheckoutFor] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [actionType, setActionType] = useState(null);
  const [processingAction, setProcessingAction] = useState(false);
  const dialogRef = useRef(null);
  useModalA11y(dialogRef, {
    isOpen: showModal && !!selectedGuest,
    onClose: () => setShowModal(false),
    canClose: !processingAction,
  });
  const [roomProblem, setRoomProblem] = useState(null); // booked room can't take the guest
  const [chosenRoom, setChosenRoom] = useState({ id: '', number: '' }); // '' = the booked room
  // Everyone staying must be registered with photo ID before check-in.
  const [regOpen, setRegOpen] = useState(false);
  const [regState, setRegState] = useState({ loaded: false, complete: false, overrideReason: '' });
  const [regProblem, setRegProblem] = useState(null);
  const [selectedBookingIds, setSelectedBookingIds] = useState([]);
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [bulkResult, setBulkResult] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [selectedTemplateKey, setSelectedTemplateKey] = useState('checkin_welcome');
  const [templateCustomBody, setTemplateCustomBody] = useState('');
  const [sendCommunication, setSendCommunication] = useState(false);
  const [sendingCommunication, setSendingCommunication] = useState(false);

  const loadTab = useCallback(async (tab) => {
    const request = ++requests.current[tab];
    const arrivals = tab === 'arrivals';
    setLoadState(prev => ({ ...prev, [tab]: 'loading' }));
    if (arrivals) setSelectedBookingIds([]);
    try {
      const result = await (arrivals ? receptionApi.getTodayArrivals() : receptionApi.getTodayDepartures());
      if (request !== requests.current[tab]) return;
      if (!result?.success || !Array.isArray(result.data)) throw new Error('Invalid guest list');
      const rows = result.data.map(arrivals ? mapArrival : mapDeparture);
      setData(prev => ({ ...prev, [tab]: rows }));
      setLoadState(prev => ({ ...prev, [tab]: 'ready' }));
    } catch {
      if (request === requests.current[tab]) setLoadState(prev => ({ ...prev, [tab]: 'error' }));
    }
  }, []);

  const loadData = useCallback(() => {
    loadTab('arrivals');
    loadTab('departures');
  }, [loadTab]);

  useEffect(loadData, [loadData]);

  useEffect(() => {
    const loadTemplates = async () => {
      try {
        const res = await receptionApi.getGuestCommunicationTemplates();
        if (res?.success && Array.isArray(res.data)) {
          setTemplates(res.data);
        }
      } catch {
        // templates are optional UX enhancement; fail silently
      }
    };
    loadTemplates();
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!e.target.closest('.cio-filter-dropdown')) {
        setShowStatusDropdown(false);
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const tabCount = tab => {
    if (loadState[tab] === 'error') return <AlertCircle size={14} aria-label="Load failed" />;
    return loadState[tab] === 'loading' ? '…' : data[tab].length;
  };
  const currentData = data[activeTab];

  const filteredData = useMemo(() => {
    return currentData.filter(item => {
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matches =
          item.guest.name.toLowerCase().includes(query) ||
          item.bookingId.toLowerCase().includes(query) ||
          item.room.number.toLowerCase().includes(query);
        if (!matches) return false;
      }

      if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }

      return true;
    });
  }, [currentData, searchQuery, statusFilter]);

  const getBookingKey = (item) => String(item.recordId || item.id || '');

  const isSelectableArrival = (item) => activeTab === 'arrivals' && item.status !== 'checked-in' && !!item.recordId;

  const visibleSelectableIds = useMemo(() => {
    if (activeTab !== 'arrivals') return [];
    return filteredData
      .filter((item) => item.status !== 'checked-in' && !!item.recordId)
      .map((item) => String(item.recordId || item.id || ''))
      .filter(Boolean);
  }, [activeTab, filteredData]);

  const toggleSelectOne = (item) => {
    const id = getBookingKey(item);
    if (!id || !isSelectableArrival(item)) return;
    setSelectedBookingIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const toggleSelectAllVisible = () => {
    if (visibleSelectableIds.length === 0) return;
    const allSelected = visibleSelectableIds.every(id => selectedBookingIds.includes(id));
    if (allSelected) {
      setSelectedBookingIds(prev => prev.filter(id => !visibleSelectableIds.includes(id)));
      return;
    }
    setSelectedBookingIds(prev => Array.from(new Set([...prev, ...visibleSelectableIds])));
  };

  const clearBulkSelection = () => setSelectedBookingIds([]);

  const handleBulkCheckIn = async () => {
    if (selectedBookingIds.length === 0) return;
    setBulkProcessing(true);
    setBulkResult(null);
    try {
      const res = await receptionApi.performBulkCheckIn({ bookingIds: selectedBookingIds });
      const successIds = new Set((res?.data?.success || []).map(s => String(s.bookingId)));
      if (successIds.size > 0) {
        setData(prev => ({
          ...prev,
          arrivals: prev.arrivals.map(a => {
            const id = String(a.recordId || a.id || '');
            return successIds.has(id) ? { ...a, status: 'checked-in' } : a;
          })
        }));
      }
      setBulkResult(res.data);
      setSelectedBookingIds([]);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Bulk check-in failed. Please retry.', {
        autoClose: 4000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: true,
        draggable: true,
        theme: isDark ? 'dark' : 'light',
      });
    } finally {
      setBulkProcessing(false);
    }
  };

  const getStatusOptions = () => {
    if (activeTab === 'arrivals') {
      return [
        { value: 'all', label: 'All Status' },
        { value: 'expected', label: 'Expected' },
        { value: 'arrived', label: 'Arrived' },
        { value: 'checked-in', label: 'Checked In' }
      ];
    }
    return [
      { value: 'all', label: 'All Status' },
      { value: 'in-room', label: 'In Room' },
      { value: 'checking-out', label: 'Checking Out' },
      { value: 'checked-out', label: 'Checked Out' }
    ];
  };

  const getStatusBadge = (status) => {
    const statusConfig = {
      'expected': { class: 'cio-status-expected', icon: Clock, label: 'Expected' },
      'arrived': { class: 'cio-status-arrived', icon: LogIn, label: 'Arrived' },
      'checked-in': { class: 'cio-status-checked-in', icon: CheckCircle, label: 'Checked In' },
      'in-room': { class: 'cio-status-in-room', icon: Key, label: 'In Room' },
      'checking-out': { class: 'cio-status-checking-out', icon: Clock, label: 'Checking Out' },
      'checked-out': { class: 'cio-status-checked-out', icon: LogOut, label: 'Checked Out' }
    };

    const config = statusConfig[status] || { class: 'cio-status-default', icon: AlertCircle, label: status };
    const Icon = config.icon;

    return (
      <span className={`cio-status-badge ${config.class}`}>
        <Icon size={14} />
        {config.label}
      </span>
    );
  };

  const handleAction = (item, type) => {
    // Check-out uses the same window as everywhere else in reception.
    if (type === 'checkout') {
      setCheckoutFor(item);
      return;
    }
    setSelectedGuest(item);
    setActionType(type);
    setRoomProblem(null);
    setRegProblem(null);
    setRegState({ loaded: false, complete: false, overrideReason: '' });
    setRegOpen(false);
    setChosenRoom({ id: '', number: '' });
    setSendCommunication(false);
    setTemplateCustomBody('');
    setSelectedTemplateKey(type === 'checkout' ? 'checkout_thankyou' : 'checkin_welcome');
    setShowModal(true);
  };

  const processAction = async (extraIn = {}, { roomNumber } = {}) => {
    let keepOpen = false;
    const extra = actionType === 'checkin' && regState.overrideReason
      ? { ...extraIn, registrationOverride: { reason: regState.overrideReason } }
      : extraIn;
    // Edge case guards
    if (actionType === 'checkin' && selectedGuest.status === 'checked-in') {
      toast.info('This guest is already checked in.', {
        autoClose: 3000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: true,
        draggable: true,
        theme: isDark ? 'dark' : 'light',
      });
      setShowModal(false);
      return;
    }
    if (actionType === 'checkout' && selectedGuest.status === 'checked-out') {
      toast.info('This guest is already checked out.', {
        autoClose: 3000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: true,
        draggable: true,
        theme: isDark ? 'dark' : 'light',
      });
      setShowModal(false);
      return;
    }

    setProcessingAction(true);
    try {
      if (actionType === 'checkin') {
        const res = await receptionApi.performCheckIn(selectedGuest.recordId || selectedGuest.id, extra);
        const room = roomDetails(res?.data?.room, { type: selectedGuest.room.type, number: roomNumber || selectedGuest.room.number });
        setData(prev => ({
          ...prev,
          arrivals: prev.arrivals.map(a =>
            getBookingKey(a) === getBookingKey(selectedGuest) ? { ...a, status: 'checked-in', room } : a
          )
        }));
        if (res?.movedFrom && room.number) toast.success(`Checked in to room ${room.number} (moved from room ${res.movedFrom})`, { theme: isDark ? 'dark' : 'light' });
        else if (res?.endedPreviousStay) toast.success(`Earlier stay ${res.endedPreviousStay} ended and the new stay checked in`, { theme: isDark ? 'dark' : 'light' });
        if (res?.endedPreviousStay) loadData();
        setRoomProblem(null);
      } else {
        await receptionApi.performCheckOut(selectedGuest.recordId || selectedGuest.id);
        setData(prev => ({
          ...prev,
          departures: prev.departures.map(d =>
            d.id === selectedGuest.id ? { ...d, status: 'checked-out', balance: 0 } : d
          )
        }));
      }

      if (sendCommunication && selectedGuest?.recordId) {
        try {
          setSendingCommunication(true);
          await receptionApi.sendGuestCommunication({
            bookingId: selectedGuest.recordId,
            templateKey: selectedTemplateKey,
            customBody: templateCustomBody.trim() || undefined,
          });
        } catch (err) {
          toast.warning(err.response?.data?.message || 'Action succeeded, but guest communication failed to send.', {
            autoClose: 5000,
            hideProgressBar: false,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            theme: isDark ? 'dark' : 'light',
          });
        } finally {
          setSendingCommunication(false);
        }
      }
    } catch (err) {
      // Not everyone is registered yet: show what is missing and open the register.
      if (actionType === 'checkin' && err.response?.data?.code === 'REGISTRATION_INCOMPLETE') {
        keepOpen = true;
        setRegProblem(err.response.data);
        setRegOpen(true);
        return;
      }
      // The booked room is still taken or not clean: say why and offer free rooms.
      if (actionType === 'checkin' && String(err.response?.data?.code || '').startsWith('ROOM_')) {
        keepOpen = true;
        setRoomProblem(err.response.data);
        return;
      }
      toast.error(err.response?.data?.message || `Failed to ${actionType === 'checkin' ? 'check in' : 'check out'} guest. Please try again.`, {
        autoClose: 4000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: true,
        draggable: true,
        theme: isDark ? 'dark' : 'light',
      });
    } finally {
      setProcessingAction(false);
      if (!keepOpen) {
        setShowModal(false);
        setSelectedGuest(null);
        setSendCommunication(false);
        setTemplateCustomBody('');
      }
    }
  };

  // The register is known to be incomplete and no manager reason is given.
  const registrationPending = actionType === 'checkin' && Boolean(selectedGuest?.recordId)
    && regState.loaded && !regState.complete && !regState.overrideReason;

  const stats = useMemo(() => {
    if (activeTab === 'arrivals') {
      return {
        total: data.arrivals.length,
        expected: data.arrivals.filter(a => a.status === 'expected').length,
        arrived: data.arrivals.filter(a => a.status === 'arrived').length,
        checkedIn: data.arrivals.filter(a => a.status === 'checked-in').length
      };
    }
    return {
      total: data.departures.length,
      inRoom: data.departures.filter(d => d.status === 'in-room').length,
      checkingOut: data.departures.filter(d => d.status === 'checking-out').length,
      checkedOut: data.departures.filter(d => d.status === 'checked-out').length
    };
  }, [data, activeTab]);

  return (
    <div className={`checkinout-view ${isDark ? 'dark' : ''}`}>
      {/* Stats Cards */}
      {ready && <div className="cio-stats-grid grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        {activeTab === 'arrivals' ? (
          <>
            <div className="cio-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
              <div className="cio-stat-icon arrivals flex items-center justify-center w-12 h-12 rounded-xl">
                <LogIn size={24} />
              </div>
              <div className="cio-stat-content flex flex-col">
                <span className="cio-stat-value text-2xl font-bold">{stats.total}</span>
                <span className="cio-stat-label text-sm text-slate-500">Total Arrivals</span>
              </div>
            </div>
            <div className="cio-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
              <div className="cio-stat-icon expected flex items-center justify-center w-12 h-12 rounded-xl">
                <Clock size={24} />
              </div>
              <div className="cio-stat-content flex flex-col">
                <span className="cio-stat-value text-2xl font-bold">{stats.expected}</span>
                <span className="cio-stat-label text-sm text-slate-500">Expected</span>
              </div>
            </div>
            <div className="cio-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
              <div className="cio-stat-icon arrived flex items-center justify-center w-12 h-12 rounded-xl">
                <User size={24} />
              </div>
              <div className="cio-stat-content flex flex-col">
                <span className="cio-stat-value text-2xl font-bold">{stats.arrived}</span>
                <span className="cio-stat-label text-sm text-slate-500">Arrived</span>
              </div>
            </div>
            <div className="cio-stat-card">
              <div className="cio-stat-icon completed">
                <CheckCircle size={24} />
              </div>
              <div className="cio-stat-content">
                <span className="cio-stat-value">{stats.checkedIn}</span>
                <span className="cio-stat-label">Checked In</span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="cio-stat-card">
              <div className="cio-stat-icon departures">
                <LogOut size={24} />
              </div>
              <div className="cio-stat-content">
                <span className="cio-stat-value">{stats.total}</span>
                <span className="cio-stat-label">Total Departures</span>
              </div>
            </div>
            <div className="cio-stat-card">
              <div className="cio-stat-icon in-room">
                <Key size={24} />
              </div>
              <div className="cio-stat-content">
                <span className="cio-stat-value">{stats.inRoom}</span>
                <span className="cio-stat-label">In Room</span>
              </div>
            </div>
            <div className="cio-stat-card">
              <div className="cio-stat-icon checking-out">
                <Clock size={24} />
              </div>
              <div className="cio-stat-content">
                <span className="cio-stat-value">{stats.checkingOut}</span>
                <span className="cio-stat-label">Checking Out</span>
              </div>
            </div>
            <div className="cio-stat-card">
              <div className="cio-stat-icon completed">
                <CheckCircle size={24} />
              </div>
              <div className="cio-stat-content">
                <span className="cio-stat-value">{stats.checkedOut}</span>
                <span className="cio-stat-label">Checked Out</span>
              </div>
            </div>
          </>
        )}
      </div>}

      {/* Tab Navigation */}
      <div className="cio-tabs flex gap-2 mb-6">
        <button
          className={`cio-tab flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-medium transition-all duration-200 ${activeTab === 'arrivals' ? 'active' : ''}`}
          onClick={() => { setActiveTab('arrivals'); setStatusFilter('all'); }}
        >
          <LogIn size={18} />
          <span><span className="cio-tab-today">Today's </span>Arrivals</span>
          <span className="cio-tab-count px-2 py-0.5 rounded-full text-xs font-semibold">{tabCount('arrivals')}</span>
        </button>
        <button
          className={`cio-tab flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-medium transition-all duration-200 ${activeTab === 'departures' ? 'active' : ''}`}
          onClick={() => { setActiveTab('departures'); setStatusFilter('all'); }}
        >
          <LogOut size={18} />
          <span><span className="cio-tab-today">Today's </span>Departures</span>
          <span className="cio-tab-count px-2 py-0.5 rounded-full text-xs font-semibold">{tabCount('departures')}</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="cio-filter-bar flex items-center gap-4 mb-6 flex-wrap">
        <div className="cio-search-wrapper relative flex-1 min-w-[280px]">
          <Search className="cio-search-icon absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={18} />
          <input
            type="text"
            className="cio-search-input w-full py-3 pl-11 pr-4 rounded-xl text-sm transition-all duration-200"
            placeholder="Search guest, booking, room"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="cio-filter-dropdown relative">
          <button
            className="cio-filter-btn flex items-center gap-2 px-4 py-3 rounded-xl text-sm cursor-pointer transition-all duration-200"
            onClick={(e) => {
              e.stopPropagation();
              setShowStatusDropdown(!showStatusDropdown);
            }}
          >
            <span>{getStatusOptions().find(o => o.value === statusFilter)?.label}</span>
            <ChevronDown size={16} className="text-slate-500" />
          </button>
          {showStatusDropdown && (
            <div className="cio-dropdown-menu absolute top-full left-0 mt-2 min-w-[180px] rounded-xl shadow-lg z-50 overflow-hidden">
              {getStatusOptions().map(option => (
                <button
                  key={option.value}
                  className={`cio-dropdown-item block w-full px-4 py-3 text-left text-sm transition-all duration-150 ${statusFilter === option.value ? 'active' : ''}`}
                  onClick={() => { setStatusFilter(option.value); setShowStatusDropdown(false); }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {ready && activeTab === 'arrivals' && (
        <div className="cio-bulk-toolbar">
          <div className="cio-bulk-toolbar-left">
            <button
              className="cio-bulk-btn"
              onClick={toggleSelectAllVisible}
              disabled={visibleSelectableIds.length === 0 || bulkProcessing}
            >
              {visibleSelectableIds.length > 0 && visibleSelectableIds.every(id => selectedBookingIds.includes(id))
                ? 'Unselect Visible'
                : 'Select Visible'}
            </button>
            <button
              className="cio-bulk-btn secondary"
              onClick={clearBulkSelection}
              disabled={selectedBookingIds.length === 0 || bulkProcessing}
            >
              Clear Selection
            </button>
          </div>
          <div className="cio-bulk-toolbar-right">
            <span className="cio-bulk-count">{selectedBookingIds.length} selected</span>
            <button
              className="cio-action-btn cio-checkin-btn"
              onClick={handleBulkCheckIn}
              disabled={selectedBookingIds.length === 0 || bulkProcessing}
            >
              {bulkProcessing ? <Loader2 size={16} className="cio-btn-spinner" /> : <LogIn size={16} />}
              {bulkProcessing ? 'Processing...' : `Bulk Check-In (${selectedBookingIds.length})`}
            </button>
          </div>
        </div>
      )}

      {ready && activeTab === 'arrivals' && bulkResult && (
        <BulkCheckInResult result={bulkResult} arrivals={data.arrivals} isDark={isDark}
          onReview={item => handleAction(item, 'checkin')} onDismiss={() => setBulkResult(null)} />
      )}

      {/* Loading State */}
      {isLoading && (
        <div className="cio-loading flex flex-col items-center justify-center py-20 gap-4">
          <Loader2 className="cio-loading-spinner text-blue-500" size={32} />
          <p className="text-sm text-slate-500 m-0">Loading {activeTab}...</p>
        </div>
      )}

      {loadError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
          <span>Unable to load today’s {activeTab}.</span>
          <button type="button" onClick={() => loadTab(activeTab)} className="min-h-[44px] px-3 font-semibold underline">Retry</button>
        </div>
      )}

      {/* Empty State */}
      {ready && filteredData.length === 0 && (
        <div className="cio-empty-state flex flex-col items-center justify-center py-20 text-center">
          {activeTab === 'arrivals' ? <LogIn size={48} className="mb-5 opacity-50 text-slate-400" /> : <LogOut size={48} className="mb-5 opacity-50 text-slate-400" />}
          <h3 className="text-lg font-semibold mb-2">No {activeTab} found</h3>
          <p className="text-sm text-slate-500 max-w-md">There are no {activeTab} matching your criteria.</p>
        </div>
      )}

      {/* Cards Grid */}
      {ready && filteredData.length > 0 && (
        <div className="cio-cards-grid grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(340px, 100%), 1fr))' }}>
          {filteredData.map(item => (
            <div key={item.id} className="cio-card rounded-xl p-5 transition-all duration-200 hover:shadow-lg">
              <div className="cio-card-header flex items-center gap-3 mb-4 pb-4 border-b border-slate-100 dark:border-slate-700">
                {activeTab === 'arrivals' && (
                  <label className="cio-select-checkbox" title="Select for bulk check-in">
                    <input
                      type="checkbox"
                      checked={selectedBookingIds.includes(getBookingKey(item))}
                      onChange={() => toggleSelectOne(item)}
                      disabled={!isSelectableArrival(item) || bulkProcessing}
                    />
                  </label>
                )}
                {item.guest.avatar ? (
                  <img
                    src={item.guest.avatar}
                    alt={item.guest.name}
                    className="cio-guest-avatar-img w-11 h-11 rounded-full object-cover shrink-0"
                  />
                ) : (
                  <div className="cio-guest-avatar w-11 h-11 rounded-full flex items-center justify-center text-white text-sm font-semibold shrink-0">
                    {item.guest.initials}
                  </div>
                )}
                <div className="cio-guest-info flex flex-col flex-1">
                  <span className="cio-guest-name font-semibold">{item.guest.name}</span>
                  <span className="cio-booking-id text-sm text-slate-500" title={item.bookingId}>{bookingRef(item.bookingId)}</span>
                </div>
                {getStatusBadge(item.status)}
              </div>

              <div className="cio-card-body flex flex-col gap-3 mb-4">
                <div className="cio-info-row flex justify-between items-center">
                  <span className="cio-info-label text-sm text-slate-500">Room</span>
                  <span className="cio-info-value text-sm font-medium">{item.room.type} - {item.room.number}</span>
                </div>
                <div className="cio-info-row flex justify-between items-center">
                  <span className="cio-info-label text-sm text-slate-500">
                    {activeTab === 'arrivals' ? 'Expected Time' : 'Check-out Time'}
                  </span>
                  <span className="cio-info-value text-sm font-medium">
                    {activeTab === 'arrivals' ? item.expectedTime : item.overdue && item.status === 'in-room' ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">Overdue</span>
                        was due {item.dueOut ? new Date(item.dueOut).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''}
                      </span>
                    ) : item.checkOutTime}
                  </span>
                </div>
                <div className="cio-info-row flex justify-between items-center">
                  <span className="cio-info-label text-sm text-slate-500">
                    {activeTab === 'arrivals' ? 'Duration' : 'Stay Duration'}
                  </span>
                  <span className="cio-info-value text-sm font-medium">
                    {activeTab === 'arrivals' ? item.nights : item.stayDuration} nights
                  </span>
                </div>
                {activeTab === 'departures' && item.balance > 0 && (
                  <div className="cio-info-row cio-balance-warning">
                    <span className="cio-info-label">Outstanding Balance</span>
                    <span className="cio-info-value cio-balance">Rs. {Number(item.balance || 0).toLocaleString('en-IN')}</span>
                  </div>
                )}
                {activeTab === 'departures' && item.balanceRoomService > 0 && (
                  <div className="cio-info-row">
                    <span className="cio-info-label">Incl. room service</span>
                    <span className="cio-info-value text-sm">Rs. {Number(item.balanceRoomService).toLocaleString('en-IN')}</span>
                  </div>
                )}
                {activeTab === 'departures' && item.kitchenOrders > 0 && (
                  <div className="cio-special-request">
                    <AlertCircle size={14} />
                    {item.kitchenOrders} room-service order{item.kitchenOrders === 1 ? '' : 's'} still in the kitchen
                  </div>
                )}
                {item.specialRequests && (
                  <div className="cio-special-request">
                    <AlertCircle size={14} />
                    {item.specialRequests}
                  </div>
                )}
              </div>

              <div className="cio-card-footer flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-700">
                <div className="cio-contact-icons flex gap-2">
                  <a
                    href={`tel:${item.guest.phone.replace(/[^+\d]/g, '')}`}
                    className="cio-contact-btn w-9 h-9 rounded-lg flex items-center justify-center transition-all duration-200"
                    title={`Call ${item.guest.phone}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Phone size={16} />
                  </a>
                  <a
                    href={`mailto:${item.guest.email}`}
                    className="cio-contact-btn w-9 h-9 rounded-lg flex items-center justify-center transition-all duration-200"
                    title={`Email ${item.guest.email}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Mail size={16} />
                  </a>
                </div>
                {activeTab === 'arrivals' && item.status !== 'checked-in' && (
                  <button
                    className="cio-action-btn cio-checkin-btn flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200"
                    onClick={() => handleAction(item, 'checkin')}
                  >
                    <LogIn size={16} />
                    Check In
                  </button>
                )}
                {activeTab === 'departures' && item.status !== 'checked-out' && (
                  <button
                    className="cio-action-btn cio-checkout-btn flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200"
                    onClick={() => handleAction(item, 'checkout')}
                  >
                    <LogOut size={16} />
                    Check Out
                  </button>
                )}
                {((activeTab === 'arrivals' && item.status === 'checked-in') ||
                  (activeTab === 'departures' && item.status === 'checked-out')) && (
                    <span className="cio-completed-badge flex items-center gap-1.5 text-sm font-medium text-green-600">
                      <CheckCircle size={16} />
                      Completed
                    </span>
                  )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Check-In/Check-Out Modal */}
      {showModal && selectedGuest && (
        <div className="cio-modal-overlay fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => !processingAction && setShowModal(false)}>
          <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="cio-dialog-title" tabIndex={-1}
            className="cio-modal w-full max-w-lg rounded-2xl p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <button
              aria-label="Close"
              className="cio-modal-close absolute top-4 right-4 w-9 h-9 rounded-lg flex items-center justify-center transition-all duration-200"
              onClick={() => !processingAction && setShowModal(false)}
              disabled={processingAction}
            >
              <X size={20} />
            </button>

            <div className="cio-modal-header text-center mb-6">
              <div className={`cio-modal-icon ${actionType} w-14 h-14 rounded-full mx-auto mb-4 flex items-center justify-center`}>
                {actionType === 'checkin' ? <LogIn size={28} /> : <LogOut size={28} />}
              </div>
              <h2 id="cio-dialog-title" className="text-xl font-bold mb-1">{actionType === 'checkin' ? 'Guest Check-In' : 'Guest Check-Out'}</h2>
              <p className="text-sm text-slate-500" title={selectedGuest.bookingId}>{bookingRef(selectedGuest.bookingId)}</p>
            </div>

            <div className="cio-modal-body mb-6">
              <div className="cio-modal-guest flex items-center gap-4 p-4 rounded-xl mb-5">
                <div className="cio-modal-avatar w-12 h-12 rounded-full flex items-center justify-center text-white font-semibold">
                  {selectedGuest.guest.initials}
                </div>
                <div className="cio-modal-guest-info flex flex-col">
                  <span className="cio-modal-guest-name font-semibold">{selectedGuest.guest.name}</span>
                  <span className="cio-modal-guest-email text-sm text-slate-500">{selectedGuest.guest.email}</span>
                </div>
              </div>

              <div className="cio-modal-details flex flex-col gap-3">
                <div className="cio-modal-detail flex items-center gap-3 p-3 rounded-lg">
                  <Key size={18} className="text-slate-500 shrink-0" />
                  <div className="flex flex-col">
                    <span className="label text-xs text-slate-500">Room</span>
                    <span className="value text-sm font-medium">{selectedGuest.room.type} - Room {selectedGuest.room.number}</span>
                  </div>
                </div>
                <div className="cio-modal-detail flex items-center gap-3 p-3 rounded-lg">
                  <Calendar size={18} className="text-slate-500 shrink-0" />
                  <div className="flex flex-col">
                    <span className="label text-xs text-slate-500">Duration</span>
                    <span className="value text-sm font-medium">
                      {activeTab === 'arrivals' ? selectedGuest.nights : selectedGuest.stayDuration} nights
                    </span>
                  </div>
                </div>
                {actionType === 'checkout' && (
                  <>
                    <div className="cio-modal-detail flex items-center gap-3 p-3 rounded-lg">
                      <CreditCard size={18} className="text-slate-500 shrink-0" />
                      <div className="flex flex-col">
                        <span className="label text-xs text-slate-500">Outstanding Balance</span>
                        <span className={`value text-sm font-medium ${selectedGuest.balance > 0 ? 'warning text-amber-600' : 'success text-green-600'}`}>
                          {selectedGuest.balance > 0 ? `Rs. ${Number(selectedGuest.balance).toLocaleString('en-IN')}` : 'Settled'}
                        </span>
                        {selectedGuest.balanceRoomService > 0 && (
                          <span className="text-xs text-slate-500">
                            Room Rs. {Number(selectedGuest.balanceRoom).toLocaleString('en-IN')} + room service Rs. {Number(selectedGuest.balanceRoomService).toLocaleString('en-IN')}
                          </span>
                        )}
                      </div>
                    </div>
                    {selectedGuest.minibarCharges > 0 && (
                      <div className="cio-modal-detail flex items-center gap-3 p-3 rounded-lg">
                        <FileText size={18} className="text-slate-500 shrink-0" />
                        <div className="flex flex-col">
                          <span className="label text-xs text-slate-500">Minibar Charges</span>
                          <span className="value text-sm font-medium">Rs. {Number(selectedGuest.minibarCharges || 0).toLocaleString('en-IN')}</span>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {actionType === 'checkin' && (
                <div className="cio-checkin-checklist mt-5 p-4 rounded-xl">
                  <h4 className="text-sm font-semibold mb-3">Check-In Checklist</h4>
                  <label className="cio-checkbox flex items-center gap-3 py-2 cursor-pointer">
                    <input type="checkbox" defaultChecked className="w-4 h-4 rounded" />
                    <span className="text-sm">Payment Confirmed</span>
                  </label>
                  <label className="cio-checkbox flex items-center gap-3 py-2 cursor-pointer">
                    <input type="checkbox" className="w-4 h-4 rounded" />
                    <span className="text-sm">Room Key Issued</span>
                  </label>
                  <label className="cio-checkbox flex items-center gap-3 py-2 cursor-pointer">
                    <input type="checkbox" className="w-4 h-4 rounded" />
                    <span className="text-sm">Welcome Package Provided</span>
                  </label>
                </div>
              )}

              {selectedGuest?.guest?.email && (
                <div className="cio-template-panel">
                  <label className="cio-template-toggle">
                    <input
                      type="checkbox"
                      checked={sendCommunication}
                      onChange={(e) => setSendCommunication(e.target.checked)}
                    />
                    <span>
                      <MessageSquare size={14} />
                      Send guest communication email after {actionType === 'checkin' ? 'check-in' : 'check-out'}
                    </span>
                  </label>

                  {sendCommunication && (
                    <>
                      <div className="cio-template-meta">
                        To: <strong>{selectedGuest.guest.email}</strong>
                      </div>
                      <div className="cio-template-select-wrap">
                        <select
                          className="cio-template-select"
                          value={selectedTemplateKey}
                          onChange={(e) => setSelectedTemplateKey(e.target.value)}
                        >
                          {(templates.length > 0 ? templates : [
                            { key: 'checkin_welcome', label: 'Check-in Welcome' },
                            { key: 'checkout_thankyou', label: 'Check-out Thank You' },
                            { key: 'payment_reminder', label: 'Payment Reminder' }
                          ]).map(t => (
                            <option key={t.key} value={t.key}>{t.label}</option>
                          ))}
                        </select>
                      </div>
                      <textarea
                        className="cio-template-textarea"
                        placeholder="Optional custom message body override..."
                        value={templateCustomBody}
                        onChange={(e) => setTemplateCustomBody(e.target.value)}
                        rows={3}
                      />
                    </>
                  )}
                </div>
              )}
            </div>

            {actionType === 'checkin' && selectedGuest?.recordId && (
              <div className="mb-4">
                <RegistrationCheck bookingId={String(selectedGuest.recordId)} open={regOpen} onOpenChange={setRegOpen} onState={setRegState} problem={regProblem} />
              </div>
            )}
            {!roomProblem && actionType === 'checkin' && selectedGuest?.recordId && (
              <div className="mb-4">
                <CheckInRoomSelect bookingId={String(selectedGuest.recordId)} value={chosenRoom.id} disabled={processingAction}
                  onChange={(id, r) => setChosenRoom({ id, number: r?.roomNumber || '' })} />
              </div>
            )}
            {roomProblem && actionType === 'checkin' && (
              <div className="mb-4">
                <RoomBlockedPicker problem={roomProblem} busy={processingAction} onCheckIn={processAction} />
              </div>
            )}

            <div className="cio-modal-footer flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-700">
              <button
                className="cio-modal-btn secondary px-5 py-2.5 rounded-lg text-sm font-medium transition-all duration-200"
                onClick={() => setShowModal(false)}
                disabled={processingAction}
              >
                Cancel
              </button>
              <button
                className={`cio-modal-btn primary ${actionType} flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium transition-all duration-200`}
                onClick={() => (registrationPending
                  ? setRegOpen(true)
                  : actionType === 'checkin' && !roomProblem && chosenRoom.id
                    ? processAction({ roomId: chosenRoom.id }, { roomNumber: chosenRoom.number })
                    : processAction())}
                disabled={processingAction || sendingCommunication}
              >
                {processingAction ? (
                  <>
                    <Loader2 className="cio-btn-spinner animate-spin" size={16} />
                    Processing...
                  </>
                ) : sendingCommunication ? (
                  <>
                    <Send size={16} />
                    Sending Communication...
                  </>
                ) : (
                  <>
                    {actionType === 'checkin' ? <LogIn size={16} /> : <LogOut size={16} />}
                    {registrationPending ? 'Register guests first' : actionType === 'checkin' && roomProblem ? 'Try booked room again' : `Confirm ${actionType === 'checkin' ? 'Check-In' : 'Check-Out'}`}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <ExpressCheckOutModalWrapped
        isOpen={!!checkoutFor}
        isDark={isDark}
        activeBookingId={checkoutFor?.recordId || ''}
        onCheckedOut={() => setData((prev) => ({
          ...prev,
          departures: prev.departures.map((d) => (d.id === checkoutFor?.id ? { ...d, status: 'checked-out', balance: 0 } : d)),
        }))}
        onClose={() => { setCheckoutFor(null); loadData(); }}
      />
    </div>
  );
};

export default CheckInOutView;
