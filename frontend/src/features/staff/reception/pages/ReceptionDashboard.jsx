import React, { useReducer, useEffect, useCallback, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import './ReceptionDashboard.css';
import './ReceptionMobile.css';
import Sidebar from './Sidebar';
import DashboardContent from './DashboardContent';
import ReceptionTopbar from './ReceptionTopbar';
import MobileBottomNav from './MobileBottomNav';
import BookingsView from './BookingsView';
import CheckInOutView from './CheckInOutView';
import RoomsView from './RoomsView';
import HousekeepingView from './HousekeepingView';
import GuestsView from './GuestsView';
import RegisterView from '../registration/RegisterView';
import BillingView from './BillingView';
import GuestEmailsView from './GuestEmailsView';
import ReceptionOrdersView from './ReceptionOrdersView';
import TableBillsPanel from '../../../../shared/components/dining/TableBillsPanel';
import ReportsView from './ReportsView';
import StaffView from './StaffView';
import ReceptionSettings from './ReceptionSettings';
import MessagingPanel from '../../../../shared/components/MessagingPanel';
import { resolveMessageChatTarget } from '../../../../shared/utils/notificationChatTarget';
import { useTheme } from '../../../../core/hooks/useTheme';
import { useSocket } from '../../../../core/context/SocketContext';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import { toast } from 'react-toastify';
import { FIELD_STAFF_ENABLED } from '../../../../core/config/features';

const formatOrderLocation = ({ orderType, roomNumber, tableNumber }) => {
  if (orderType === 'roomService') {
    return roomNumber ? `Room ${roomNumber}` : 'Room Service';
  }

  if (orderType === 'dineIn') {
    return tableNumber ? `Table ${tableNumber}` : 'Dine-in';
  }

  if (orderType === 'takeaway') {
    return 'Takeaway';
  }

  return tableNumber ? `Table ${tableNumber}` : roomNumber ? `Room ${roomNumber}` : 'Order';
};

// Sections that have their own address (/reception-dashboard#bookings), so a
// refresh, the Back button and a shared link all land on the same section.
const VIEWS = ['dashboard', 'bookings', 'checkinout', 'rooms', ...(FIELD_STAFF_ENABLED ? ['housekeeping'] : []), 'guests', 'register', 'orders', 'restaurantBills', 'billing', 'guestEmails', 'reports', 'staff', 'settings'];
const viewFromHash = (hash) => {
  const id = decodeURIComponent(String(hash || '').replace(/^#/, ''));
  return VIEWS.includes(id) ? id : 'dashboard';
};

const ReceptionDashboard = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const initialState = {
    activeView: viewFromHash(typeof window !== 'undefined' ? window.location.hash : ''),
    sidebarCollapsed: false,
    isMobile: false,
    isMessagingOpen: false,
    messageRecipient: null,
    messageTarget: null,
  };

  const reducer = (state, action) => {
    switch (action.type) {
      case 'SET_ACTIVE_VIEW':
        return { ...state, activeView: action.payload };
      case 'TOGGLE_SIDEBAR':
        return { ...state, sidebarCollapsed: !state.sidebarCollapsed };
      case 'SET_MOBILE':
        return { ...state, isMobile: action.payload };
      case 'OPEN_MESSAGING':
        return {
          ...state,
          isMessagingOpen: true,
          messageRecipient: action.payload ?? state.messageRecipient,
          messageTarget: null,
        };
      case 'OPEN_MESSAGE_TARGET':
        return {
          ...state,
          isMessagingOpen: true,
          messageRecipient: null,
          messageTarget: action.payload,
        };
      case 'TOGGLE_MESSAGING':
        return {
          ...state,
          isMessagingOpen: !state.isMessagingOpen,
          messageRecipient: state.isMessagingOpen ? null : state.messageRecipient,
          messageTarget: state.isMessagingOpen ? null : state.messageTarget,
        };
      default:
        return state;
    }
  };

  const [state, dispatch] = useReducer(reducer, initialState);
  const { isDark } = useTheme();
  const { subscribe, isConnected } = useSocket();
  const { staffUser } = useStaffAuth();

  // Get current user ID for filtering self-notifications
  const currentUserId = staffUser?._id;

  // Apply theme to document root for CSS variables
  useEffect(() => {
    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }, [isDark]);

  // The address decides the section; changing section changes the address.
  useEffect(() => {
    // An old Housekeeping link opens Rooms, where cleaning is handled while that page is off.
    if (!FIELD_STAFF_ENABLED && location.hash === '#housekeeping') {
      navigate({ hash: 'rooms' }, { replace: true });
      return;
    }
    dispatch({ type: 'SET_ACTIVE_VIEW', payload: viewFromHash(location.hash) });
  }, [location.hash, navigate]);

  const handleViewChange = useCallback((view) => {
    if (view === 'messages') {
      dispatch({ type: 'OPEN_MESSAGING', payload: null });
      return;
    }
    const next = VIEWS.includes(view) ? view : 'dashboard';
    if (viewFromHash(window.location.hash) === next) return;
    navigate({ hash: next === 'dashboard' ? '' : next });
  }, [navigate]);

  // Socket.io real-time notifications for orders
  useEffect(() => {
    if (!subscribe || !isConnected) return;

    // Listen for new orders
    const unsubscribeNewOrder = subscribe('new-order', (data) => {
      // Skip notification if current user created this order (self-notification)
      if (data.creatorId && currentUserId && data.creatorId === currentUserId) {
        return;
      }
      
      const location = formatOrderLocation({
        orderType: data.order?.orderType,
        roomNumber: data.order?.roomNumber,
        tableNumber: data.order?.tableNumber,
      });

      // Show clickable toast notification
      toast.info(
        <div onClick={() => handleViewChange('orders')} style={{ cursor: 'pointer' }}>
          <strong>🔔 New Order #{data.order?.orderNumber}</strong>
          <div style={{ fontSize: '13px', marginTop: '4px', opacity: 0.9 }}>
            {location} • Click to view
          </div>
        </div>,
        {
          // Same id as the orders view's toast → the guest order shows once.
          toastId: `new-order-${data.order?._id || data.order?.orderNumber}`,
          autoClose: 8000,
          onClick: () => handleViewChange('orders'),
          style: { 
            background: 'linear-gradient(135deg, #059669, #10b981)', 
            color: '#fff', 
            fontWeight: 600,
            cursor: 'pointer'
          },
        }
      );
    });

    // Listen for order status updates
    const unsubscribeStatusUpdate = subscribe('order-status-updated', (data) => {
      // Skip notification if current user updated this order (self-notification)
      if (data.updaterId && currentUserId && data.updaterId === currentUserId) {
        return;
      }
      
      const location = formatOrderLocation({
        orderType: data.orderType,
        roomNumber: data.roomNumber,
        tableNumber: data.tableNumber,
      });

      // Show clickable toast notification
      toast.info(
        <div onClick={() => handleViewChange('orders')} style={{ cursor: 'pointer' }}>
          <strong>📊 Order #{data.orderNumber} Updated</strong>
          <div style={{ fontSize: '13px', marginTop: '4px', opacity: 0.9 }}>
            {location} • Status: {data.status} • Click to view
          </div>
        </div>,
        {
          autoClose: 6000,
          onClick: () => handleViewChange('orders'),
          style: { 
            background: 'linear-gradient(135deg, #3B82F6, #2563EB)', 
            color: '#fff', 
            fontWeight: 600,
            cursor: 'pointer'
          },
        }
      );
    });

    return () => {
      unsubscribeNewOrder();
      unsubscribeStatusUpdate();
    };
  }, [subscribe, isConnected, currentUserId, handleViewChange]);

  useEffect(() => {
    const handleResize = () => dispatch({ type: 'SET_MOBILE', payload: window.innerWidth <= 768 });
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const prev = document.body.style.overflow;
    const prevHtml = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      document.documentElement.style.overflow = prevHtml;
    };
  }, []);

  const handleOpenMessageFor = useCallback((recipient) => {
    dispatch({ type: 'OPEN_MESSAGING', payload: recipient });
  }, []);

  const handleOpenMessageNotification = useCallback((notification) => {
    dispatch({
      type: 'OPEN_MESSAGE_TARGET',
      payload: { ...resolveMessageChatTarget(notification), _reqId: Date.now() },
    });
  }, []);

  const handleToggleMessaging = useCallback(() => {
    dispatch({ type: 'TOGGLE_MESSAGING' });
  }, []);

  // A guest request picked from the bell: the dashboard shows it, ready to assign.
  const [focusRequest, setFocusRequest] = useState(null);
  // "New booking" / "Walk-in guest" from search: the dashboard opens that form.
  const [dashboardCommand, setDashboardCommand] = useState(null);
  const handleOpenRequest = useCallback((requestId) => {
    setFocusRequest({ id: requestId, at: Date.now() });
    handleViewChange('dashboard');
  }, [handleViewChange]);
  // A booking picked from the bell: Reservations shows that booking's card.
  const [focusBooking, setFocusBooking] = useState(null);
  const handleOpenBooking = useCallback(({ id, ref } = {}) => {
    if (!id) return;
    setFocusBooking({ id: String(id), ref: ref || '', at: Date.now() });
    handleViewChange('bookings');
  }, [handleViewChange]);
  const handleCommand = useCallback((command) => {
    setDashboardCommand({ type: command, at: Date.now() });
    handleViewChange('dashboard');
  }, [handleViewChange]);

  const renderContent = () => {
    switch (state.activeView) {
      case 'dashboard': return <DashboardContent onNavigate={handleViewChange} focusRequest={focusRequest} command={dashboardCommand} />;
      case 'bookings': return <BookingsView focusBooking={focusBooking} onFocusHandled={() => setFocusBooking(null)} />;
      case 'checkinout': return <CheckInOutView />;
      case 'rooms': return <RoomsView />;
      case 'housekeeping': return <HousekeepingView />;
      case 'guests': return <GuestsView onMessageGuest={handleOpenMessageFor} />;
      case 'register': return <RegisterView />;
      case 'orders': return <ReceptionOrdersView />;
      case 'restaurantBills': {
        const billId = new URLSearchParams(location.search).get('bill');
        return <TableBillsPanel key={billId || 'bills'} title="Restaurant bills" initialSessionId={/^[a-f\d]{24}$/i.test(billId || '') ? billId : null} />;
      }
      case 'billing': return <BillingView />;
      case 'guestEmails': return <GuestEmailsView />;
      case 'reports': return <ReportsView />;
      case 'staff': return <StaffView onMessageStaff={handleOpenMessageFor} />;
      case 'settings': return <ReceptionSettings onClose={() => handleViewChange('dashboard')} />;
      default: return <DashboardContent onNavigate={handleViewChange} focusRequest={focusRequest} command={dashboardCommand} />;
    }
  };

  return (
    <div className={`reception-dashboard ${isDark ? 'dark' : ''}`}>
      {!state.isMobile && (
        <Sidebar
          activeView={state.activeView}
          onViewChange={handleViewChange}
          collapsed={state.sidebarCollapsed}
          onToggleCollapse={() => dispatch({ type: 'TOGGLE_SIDEBAR' })}
        />
      )}

      <main className="reception-main-content">
        <ReceptionTopbar
          activeView={state.activeView}
          views={VIEWS}
          onNavigate={handleViewChange}
          onOpenMessageNotification={handleOpenMessageNotification}
          onOpenRequest={handleOpenRequest}
          onOpenBooking={handleOpenBooking}
          onCommand={handleCommand}
        />
        {renderContent()}
      </main>

      {state.isMobile && (
        <MobileBottomNav activeView={state.activeView} onViewChange={handleViewChange} />
      )}

      {/* Floating Messenger Panel */}
      <MessagingPanel
        isOpen={state.isMessagingOpen}
        onToggle={handleToggleMessaging}
        defaultRecipient={state.messageRecipient}
        initialChat={state.messageTarget}
        showFab={true}
      />
    </div>
  );
};

export default ReceptionDashboard;
