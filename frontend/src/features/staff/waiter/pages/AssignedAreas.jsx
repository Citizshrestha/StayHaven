import { useState, useEffect, useMemo } from "react";
import { MapPin, Clock, ChefHat, CheckCircle, AlertCircle, X, Calendar, BedDouble, ShoppingBag, UtensilsCrossed } from "lucide-react";
import axiosClient from "../../../../core/api/client";
import { useTheme } from "../../../../core/hooks/useTheme";

const AssignedAreas = ({ orders = [], onFilterByArea, onClose }) => {
  const [isMobile, setIsMobile] = useState(false);
  const [myAssignment, setMyAssignment] = useState(null);
  const { isDark } = useTheme();

  useEffect(() => {
    const checkScreenSize = () => {
      setIsMobile(window.innerWidth < 640);
    };
    checkScreenSize();
    window.addEventListener('resize', checkScreenSize);
    return () => window.removeEventListener('resize', checkScreenSize);
  }, []);

  // Fetch waiter's assigned tables/rooms
  useEffect(() => {
    const fetchMyAssignment = async () => {
      try {
        const response = await axiosClient.get('/api/v1/staff/table-assignments/my');
        if (response.data.success) {
          setMyAssignment(response.data.data);
        }
      } catch (error) {
        console.error('Failed to fetch table assignment:', error);
      } finally {
        // no-op
      }
    };
    fetchMyAssignment();
  }, []);

  // Calculate assigned areas from actual orders
  const assignedAreas = useMemo(() => {
    const areaMap = new Map();

    orders.forEach(order => {
      const areaName = order.table || 'Unknown';
      const lower = areaName.toLowerCase();
      const isRoom = order.orderType === 'roomService' || lower.includes('room');
      const isTakeaway = order.orderType === 'takeaway' || lower.includes('takeaway') || lower.includes('pickup');

      if (!areaMap.has(areaName)) {
        areaMap.set(areaName, {
          id: areaName,
          name: areaName,
          type: isRoom ? 'room' : isTakeaway ? 'takeaway' : 'table',
          orders: [],
          totalOrders: 0,
          pendingOrders: 0,
          preparingOrders: 0,
          readyOrders: 0,
          deliveredOrders: 0,
        });
      }

      const area = areaMap.get(areaName);
      area.orders.push(order);
      area.totalOrders++;

      switch (order.status) {
        case 'new':
        case 'pending':
        case 'confirmed':
          area.pendingOrders++;
          break;
        case 'preparing':
          area.preparingOrders++;
          break;
        case 'ready':
          area.readyOrders++;
          break;
        case 'delivered':
          area.deliveredOrders++;
          break;
        default:
          break;
      }
    });

    return Array.from(areaMap.values()).sort((a, b) => {
      // Sort by active orders first (pending + preparing + ready)
      const aActive = a.pendingOrders + a.preparingOrders + a.readyOrders;
      const bActive = b.pendingOrders + b.preparingOrders + b.readyOrders;
      return bActive - aActive;
    });
  }, [orders]);

  const getStatusBadgeStyle = (area) => {
    if (area.readyOrders > 0) {
      return isDark
        ? { bg: 'rgba(16, 185, 129, 0.16)', color: '#6EE7B7', border: 'rgba(52, 211, 153, 0.3)' }
        : { bg: '#D1FAE5', color: '#047857', border: '#A7F3D0' };
    }
    if (area.preparingOrders > 0) {
      return isDark
        ? { bg: 'rgba(245, 158, 11, 0.16)', color: '#FCD34D', border: 'rgba(251, 191, 36, 0.3)' }
        : { bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' };
    }
    if (area.pendingOrders > 0) {
      return isDark
        ? { bg: 'rgba(59, 130, 246, 0.16)', color: '#93C5FD', border: 'rgba(96, 165, 250, 0.3)' }
        : { bg: '#DBEAFE', color: '#1D4ED8', border: '#BFDBFE' };
    }
    return isDark
      ? { bg: 'rgba(148, 163, 184, 0.12)', color: '#94A3B8', border: 'rgba(148, 163, 184, 0.2)' }
      : { bg: '#F1F5F9', color: '#64748B', border: '#E2E8F0' };
  };

  const getAreaIconMeta = (type) => {
    if (type === 'room') {
      return {
        Icon: BedDouble,
        bg: isDark ? 'rgba(59, 130, 246, 0.15)' : '#DBEAFE',
        color: isDark ? '#60A5FA' : '#1D4ED8',
        border: isDark ? 'rgba(96, 165, 250, 0.28)' : '#BFDBFE',
      };
    }
    if (type === 'takeaway') {
      return {
        Icon: ShoppingBag,
        bg: isDark ? 'rgba(245, 158, 11, 0.15)' : '#FEF3C7',
        color: isDark ? '#FBBF24' : '#B45309',
        border: isDark ? 'rgba(251, 191, 36, 0.28)' : '#FDE68A',
      };
    }
    return {
      Icon: UtensilsCrossed,
      bg: isDark ? 'rgba(16, 185, 129, 0.15)' : '#D1FAE5',
      color: isDark ? '#34D399' : '#047857',
      border: isDark ? 'rgba(52, 211, 153, 0.28)' : '#A7F3D0',
    };
  };

  const getStatusText = (area) => {
    if (area.readyOrders > 0) return `${area.readyOrders} ready`;
    if (area.preparingOrders > 0) return `${area.preparingOrders} preparing`;
    if (area.pendingOrders > 0) return `${area.pendingOrders} new`;
    return 'No active orders';
  };

  const handleAreaClick = (areaName) => {
    if (onFilterByArea) {
      onFilterByArea(areaName);
    }
  };

  // Styles
  const containerStyle = {
    backgroundColor: 'var(--bg-secondary)',
    minHeight: '100%',
    padding: isMobile ? '16px' : '32px 48px',
    paddingBottom: isMobile ? 'calc(88px + env(safe-area-inset-bottom, 0px))' : '32px',
    fontFamily: "'Nunito', sans-serif",
  };

  const headerStyle = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '28px',
  };

  const titleStyle = {
    fontSize: isMobile ? '26px' : '34px',
    fontWeight: '800',
    color: isDark ? '#F8FAFC' : '#0F172A',
    letterSpacing: '-0.02em',
    margin: 0,
  };

  const subtitleStyle = {
    fontSize: '15px',
    color: isDark ? '#94A3B8' : '#475569',
    marginTop: '6px',
    marginBottom: 0,
    fontWeight: '600',
  };

  const gridStyle = {
    display: 'grid',
    gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(300px, 1fr))',
    gap: '20px',
  };

  const cardStyle = {
    backgroundColor: 'var(--card-bg)',
    borderRadius: '16px',
    padding: '22px 24px',
    border: '1px solid var(--card-border, var(--border-color))',
    cursor: 'pointer',
    boxShadow: 'var(--shadow-sm)',
  };

  const cardHeaderStyle = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    marginBottom: '14px',
  };

  const areaNameStyle = {
    fontSize: '19px',
    fontWeight: '800',
    color: 'var(--text-primary)',
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    minWidth: 0,
  };

  const badgeStyle = (badge) => ({
    padding: '4px 11px',
    borderRadius: '999px',
    fontSize: '12px',
    fontWeight: '700',
    backgroundColor: badge.bg,
    color: badge.color,
    border: `1px solid ${badge.border}`,
    whiteSpace: 'nowrap',
    flexShrink: 0,
  });

  const statsRowStyle = {
    display: 'flex',
    gap: '16px',
    marginTop: '12px',
  };

  const statItemStyle = {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '13px',
    color: 'var(--text-tertiary)',
  };

  const emptyStateStyle = {
    textAlign: 'center',
    padding: '60px 20px',
    color: 'var(--text-tertiary)',
  };

  return (
    <div style={containerStyle}>
      <div style={headerStyle}>
        <div>
          <h1 style={titleStyle}>Assigned Areas</h1>
          <p style={subtitleStyle}>
            {assignedAreas.length} {assignedAreas.length === 1 ? 'area' : 'areas'} with orders
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            style={{
              background: isDark ? 'var(--card-bg)' : 'var(--bg-tertiary)',
              border: '1px solid var(--border-color)',
              borderRadius: '50%',
              width: '44px',
              height: '44px',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              transition: 'background-color 0.18s ease, border-color 0.18s ease',
            }}
          >
            <X size={20} color="var(--text-secondary)" />
          </button>
        )}
      </div>

      {/* My Table Assignment Info */}
      {myAssignment && (myAssignment.tables?.length > 0 || myAssignment.rooms?.length > 0) && (
        <div style={{
          backgroundColor: 'var(--card-bg)',
          borderRadius: '16px',
          padding: '20px',
          marginBottom: '24px',
          border: '1px solid var(--border-color)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' }}>
            <Calendar size={20} color="var(--color-primary)" />
            <span style={{ fontWeight: '700', color: 'var(--text-primary)', fontSize: '16px' }}>
              My Assignment
            </span>
            {myAssignment.shift && (
              <span style={{
                padding: '4px 10px',
                borderRadius: '12px',
                fontSize: '12px',
                fontWeight: '600',
                backgroundColor: 'var(--color-accent-light)',
                color: 'var(--color-primary)',
                textTransform: 'capitalize',
              }}>
                {myAssignment.shift} Shift
              </span>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {myAssignment.tables?.map(table => (
              <span key={`table-${table}`} style={{
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: '600',
                backgroundColor: isDark ? '#064E3B' : '#D1FAE5',
                color: isDark ? '#A7F3D0' : '#065F46',
              }}>
                🍽️ Table {table}
              </span>
            ))}
            {myAssignment.rooms?.map(room => (
              <span key={`room-${room}`} style={{
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: '600',
                backgroundColor: isDark ? '#1E3A8A' : '#DBEAFE',
                color: isDark ? '#BFDBFE' : '#1E40AF',
              }}>
                🛏️ Room {room}
              </span>
            ))}
          </div>
        </div>
      )}

      {assignedAreas.length === 0 ? (
        <div style={emptyStateStyle}>
          <MapPin size={48} color="var(--text-tertiary)" style={{ marginBottom: '16px' }} />
          <h3 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '8px', color: 'var(--text-secondary)' }}>
            No assigned areas yet
          </h3>
          <p>Orders will appear here as they come in</p>
        </div>
      ) : (
        <>
          <div style={gridStyle}>
            {assignedAreas.map((area) => {
              const statusBadge = getStatusBadgeStyle(area);
              const { Icon: AreaIcon, bg: iconBg, color: iconColor, border: iconBorder } = getAreaIconMeta(area.type);
              const activeOrders = area.pendingOrders + area.preparingOrders + area.readyOrders;

              return (
                <div
                  key={area.id}
                  className="waiter-area-card"
                  style={cardStyle}
                  onClick={() => handleAreaClick(area.name)}
                >
                  <div style={cardHeaderStyle}>
                    <div style={areaNameStyle}>
                      <div style={{
                        width: '38px',
                        height: '38px',
                        borderRadius: '11px',
                        backgroundColor: iconBg,
                        color: iconColor,
                        border: `1px solid ${iconBorder}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}>
                        <AreaIcon size={18} strokeWidth={2.2} aria-hidden="true" />
                      </div>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{area.name}</span>
                    </div>
                    <span style={badgeStyle(statusBadge)}>
                      {getStatusText(area)}
                    </span>
                  </div>

                  <div style={statsRowStyle}>
                    {area.pendingOrders > 0 && (
                      <div style={statItemStyle}>
                        <AlertCircle size={14} color="#3B82F6" />
                        <span>{area.pendingOrders} new</span>
                      </div>
                    )}
                    {area.preparingOrders > 0 && (
                      <div style={statItemStyle}>
                        <ChefHat size={14} color="#F59E0B" />
                        <span>{area.preparingOrders} preparing</span>
                      </div>
                    )}
                    {area.readyOrders > 0 && (
                      <div style={statItemStyle}>
                        <CheckCircle size={14} color="#10B981" />
                        <span>{area.readyOrders} ready</span>
                      </div>
                    )}
                    {activeOrders === 0 && (
                      <div style={statItemStyle}>
                        <Clock size={14} />
                        <span>{area.deliveredOrders} delivered</span>
                      </div>
                    )}
                  </div>

                  <div style={{
                    marginTop: '16px',
                    paddingTop: '16px',
                    borderTop: '1px solid var(--border-color)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}>
                    <span style={{ fontSize: '13px', color: isDark ? '#CBD5E1' : '#374151', fontWeight: '600' }}>
                      Total orders: {area.totalOrders}
                    </span>
                    <span style={{
                      fontSize: '13px',
                      color: 'var(--color-primary)',
                      fontWeight: '600',
                    }}>
                      View Orders →
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};

export default AssignedAreas;
