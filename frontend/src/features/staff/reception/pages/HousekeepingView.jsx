import React, { useState, useEffect, useMemo } from 'react';
import { useTheme } from '../../../../core/hooks/useTheme';
import {
  Search,
  ChevronDown,
  Bed,
  Sparkles,
  Clock,
  AlertTriangle,
  CheckCircle,
  XCircle,
  User,
  Wrench,
  Filter,
  RefreshCw,
  Loader2,
  LayoutGrid,
  List,
  MessageSquare
} from 'lucide-react';
import './HousekeepingView.css';
import * as receptionApi from '../../../../core/api/services/reception.service';
import { toast } from 'react-toastify';
import { useSocket } from '../../../../core/context/SocketContext';

const statusMap = { 'needs-cleaning': 'dirty', 'clean': 'clean', 'in-progress': 'in-progress', 'inspected': 'inspected', 'maintenance': 'maintenance', 'dirty': 'dirty' };

const HousekeepingView = () => {
  const { isDark } = useTheme();
  const [rooms, setRooms] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [floorFilter, setFloorFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [viewMode, setViewMode] = useState('grid');
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);
  const [showFloorDropdown, setShowFloorDropdown] = useState(false);
  const [showPriorityDropdown, setShowPriorityDropdown] = useState(false);
  const [selectedRoom, setSelectedRoom] = useState(null);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [staffList, setStaffList] = useState([]);
  const [assigningStaff, setAssigningStaff] = useState(false);
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [assignedToFilter, setAssignedToFilter] = useState('all');
  const [showAssignedToDropdown, setShowAssignedToDropdown] = useState(false);
  const [loadError, setLoadError] = useState('');

  const fetchStaff = async () => {
    try {
      const res = await receptionApi.getStaffList();
      if (res?.success && res.data) {
        const housekeepingStaff = res.data.filter(s => s.role === 'housekeeping' || s.role === 'Housekeeping');
        setStaffList(housekeepingStaff);
      }
    } catch {
      // silently ignore
    }
  };

  // silent: refresh in the background (live updates) without the spinner.
  const fetchRooms = async (silent = false) => {
    if (!silent) setIsLoading(true);
    setLoadError('');
    try {
      const res = await receptionApi.getHousekeepingTasks();
      if (res?.success && res.data) {
        const mapped = res.data.map(t => {
          const fullType = t.roomType || t.room?.type || 'Standard';
          const shortType = fullType.replace(/\s*(Queen|King|Twin|Double|Single)\s*/gi, '').trim() || fullType;
          return {
            id: t.roomNumber || t.room?.roomNumber || t._id,
            number: t.roomNumber || t.room?.roomNumber || '',
            floor: t.floor || t.room?.floor || parseInt(String(t.roomNumber || t.room?.roomNumber || '1')[0]) || 1,
            type: shortType,
            status: statusMap[t.status] || t.status || 'dirty',
            isOccupied: t.isOccupied || t.room?.status === 'occupied',
            checkoutToday: t.checkoutToday || false,
            priority: t.priority || 'normal',
            assignedTo: t.assignedTo ? { id: t.assignedTo._id || t.assignedTo, name: t.assignedTo.name || t.assignedToName || 'Staff', avatar: t.assignedTo.avatar || null } : null,
            lastCleaned: t.lastCleaned || t.updatedAt || null,
            notes: t.notes || null,
            estimatedTime: t.status === 'in-progress' ? (t.estimatedTime || 20) : null,
            _taskId: t._id,
          };
        });
        setRooms(mapped);
      } else if (res?.success === false) {
        setLoadError(res?.message || 'Unable to load housekeeping tasks.');
      }
    } catch {
      setLoadError('Unable to load housekeeping tasks. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchRooms();
    fetchStaff();
  }, []);

  // Live: check-outs, cleaners finishing rooms on their phones, repairs.
  const { subscribe } = useSocket();
  const fetchRoomsRef = React.useRef(fetchRooms);
  fetchRoomsRef.current = fetchRooms;
  useEffect(() => {
    if (!subscribe) return undefined;
    let timer = null;
    const soon = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; fetchRoomsRef.current(true); }, 400);
    };
    const offs = ['housekeeping-update', 'room-update', 'booking-update'].map((e) => subscribe(e, soon));
    return () => { offs.forEach((off) => off?.()); if (timer) clearTimeout(timer); };
  }, [subscribe]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!e.target.closest('.hk-filter-dropdown')) {
        setShowStatusDropdown(false);
        setShowFloorDropdown(false);
        setShowPriorityDropdown(false);
        setShowAssignedToDropdown(false);
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const floors = useMemo(() => {
    return [...new Set(rooms.map(r => r.floor))].sort((a, b) => a - b);
  }, [rooms]);

  const filteredRooms = useMemo(() => {
    return rooms.filter(room => {
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        if (!room.number.includes(query) &&
          !room.type.toLowerCase().includes(query)) {
          return false;
        }
      }

      if (statusFilter !== 'all' && room.status !== statusFilter) return false;
      if (floorFilter !== 'all' && room.floor !== parseInt(floorFilter)) return false;
      if (priorityFilter !== 'all' && room.priority !== priorityFilter) return false;
      if (assignedToFilter !== 'all') {
        if (assignedToFilter === 'unassigned' && room.assignedTo) return false;
        if (assignedToFilter !== 'unassigned' && room.assignedTo?.id !== assignedToFilter) return false;
      }

      return true;
    });
  }, [rooms, searchQuery, statusFilter, floorFilter, priorityFilter, assignedToFilter]);

  const stats = useMemo(() => ({
    total: rooms.length,
    clean: rooms.filter(r => r.status === 'clean' || r.status === 'inspected').length,
    dirty: rooms.filter(r => r.status === 'dirty').length,
    inProgress: rooms.filter(r => r.status === 'in-progress').length,
    maintenance: rooms.filter(r => r.status === 'maintenance').length,
    highPriority: rooms.filter(r => r.priority === 'high').length
  }), [rooms]);

  const getStatusConfig = (status) => {
    const configs = {
      'clean': { icon: CheckCircle, label: 'Clean', class: 'hk-status-clean' },
      'dirty': { icon: Sparkles, label: 'Needs Cleaning', class: 'hk-status-dirty' },
      'in-progress': { icon: Clock, label: 'In Progress', class: 'hk-status-progress' },
      'inspected': { icon: CheckCircle, label: 'Inspected', class: 'hk-status-inspected' },
      'maintenance': { icon: Wrench, label: 'Maintenance', class: 'hk-status-maintenance' }
    };
    return configs[status] || { icon: AlertTriangle, label: status, class: 'hk-status-default' };
  };

  const updateRoomStatus = async (roomId, newStatus) => {
    try {
      const room = rooms.find(r => r.id === roomId);
      if (room?._taskId) {
        const apiStatus = newStatus === 'dirty' ? 'needs-cleaning' : newStatus;
        await receptionApi.updateHousekeepingTask(room._taskId, { status: apiStatus });
      }
      setRooms(prev => prev.map(r =>
        r.id === roomId ? { ...r, status: newStatus } : r
      ));
      fetchRooms(true);
    } catch (err) {
      fetchRooms(true);
      toast.error(err?.response?.data?.message || 'Failed to update room status. Please try again.', {
        position: 'top-right',
        autoClose: 4000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: true,
        draggable: true,
        theme: isDark ? 'dark' : 'light',
      });
    }
    setSelectedRoom(null);
  };

  const refreshData = async () => {
    await fetchRooms();
  };

  const openAssignModal = (room) => {
    setSelectedRoom(room);
    setSelectedStaffId(room.assignedTo?.id || '');
    setShowAssignModal(true);
  };

  const handleAssignStaff = async () => {
    if (!selectedRoom?._taskId || !selectedStaffId) return;

    setAssigningStaff(true);
    try {
      await receptionApi.updateHousekeepingTask(selectedRoom._taskId, { assignedTo: selectedStaffId });

      const assignedStaff = staffList.find(s => s._id === selectedStaffId);
      setRooms(prev => prev.map(r =>
        r.id === selectedRoom.id ? {
          ...r,
          assignedTo: assignedStaff ? {
            id: assignedStaff._id,
            name: assignedStaff.name || assignedStaff.fullName,
            avatar: assignedStaff.avatar
          } : null
        } : r
      ));

      toast.success('Staff assigned successfully', {
        position: 'top-right',
        autoClose: 3000,
        theme: isDark ? 'dark' : 'light',
      });

      setShowAssignModal(false);
      setSelectedRoom(null);
      fetchRooms(true);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to assign staff. Please try again.', {
        position: 'top-right',
        autoClose: 4000,
        theme: isDark ? 'dark' : 'light',
      });
    } finally {
      setAssigningStaff(false);
    }
  };

  return (
    <div className={`housekeeping-view ${isDark ? 'dark' : ''}`}>
      {/* Stats Overview */}
      <div className="hk-stats-grid grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-6">
        <div className="hk-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
          <div className="hk-stat-icon total w-12 h-12 rounded-xl flex items-center justify-center">
            <Bed size={24} />
          </div>
          <div className="hk-stat-content flex flex-col">
            <span className="hk-stat-value text-2xl font-bold">{stats.total}</span>
            <span className="hk-stat-label text-xs text-slate-500">Total Rooms</span>
          </div>
        </div>
        <div className="hk-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
          <div className="hk-stat-icon clean w-12 h-12 rounded-xl flex items-center justify-center">
            <CheckCircle size={24} />
          </div>
          <div className="hk-stat-content flex flex-col">
            <span className="hk-stat-value text-2xl font-bold">{stats.clean}</span>
            <span className="hk-stat-label text-xs text-slate-500">Clean & Ready</span>
          </div>
        </div>
        <div className="hk-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
          <div className="hk-stat-icon dirty w-12 h-12 rounded-xl flex items-center justify-center">
            <Sparkles size={24} />
          </div>
          <div className="hk-stat-content flex flex-col">
            <span className="hk-stat-value text-2xl font-bold">{stats.dirty}</span>
            <span className="hk-stat-label text-xs text-slate-500">Needs Cleaning</span>
          </div>
        </div>
        <div className="hk-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
          <div className="hk-stat-icon progress w-12 h-12 rounded-xl flex items-center justify-center">
            <Clock size={24} />
          </div>
          <div className="hk-stat-content flex flex-col">
            <span className="hk-stat-value text-2xl font-bold">{stats.inProgress}</span>
            <span className="hk-stat-label text-xs text-slate-500">In Progress</span>
          </div>
        </div>
        <div className="hk-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
          <div className="hk-stat-icon maintenance w-12 h-12 rounded-xl flex items-center justify-center">
            <Wrench size={24} />
          </div>
          <div className="hk-stat-content flex flex-col">
            <span className="hk-stat-value text-2xl font-bold">{stats.maintenance}</span>
            <span className="hk-stat-label text-xs text-slate-500">Maintenance</span>
          </div>
        </div>
        <div className="hk-stat-card flex items-center gap-4 p-4 rounded-xl transition-all duration-200">
          <div className="hk-stat-icon priority w-12 h-12 rounded-xl flex items-center justify-center">
            <AlertTriangle size={24} />
          </div>
          <div className="hk-stat-content flex flex-col">
            <span className="hk-stat-value text-2xl font-bold">{stats.highPriority}</span>
            <span className="hk-stat-label text-xs text-slate-500">High Priority</span>
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="hk-filter-bar flex items-center gap-4 mb-6 flex-wrap">
        <div className="hk-search-wrapper relative flex-1 min-w-[280px]">
          <Search className="hk-search-icon" size={18} aria-hidden="true" />
          <input
            type="text"
            className="hk-search-input w-full h-11 pl-11 pr-4 rounded-xl text-sm"
            placeholder="Search room number or type..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="hk-filter-dropdown relative">
          <button
            className="hk-filter-btn flex items-center gap-2 h-11 px-4 rounded-xl text-sm font-medium transition-all duration-200"
            onClick={(e) => {
              e.stopPropagation();
              setShowStatusDropdown(!showStatusDropdown);
              setShowFloorDropdown(false);
              setShowPriorityDropdown(false);
            }}
          >
            <Filter size={16} />
            <span>{statusFilter === 'all' ? 'All Status' : getStatusConfig(statusFilter).label}</span>
            <ChevronDown size={16} />
          </button>
          {showStatusDropdown && (
            <div className="hk-dropdown-menu absolute top-full left-0 mt-2 min-w-[180px] rounded-xl shadow-lg z-50">
              {[
                { value: 'all', label: 'All Status' },
                { value: 'clean', label: 'Clean' },
                { value: 'dirty', label: 'Needs Cleaning' },
                { value: 'in-progress', label: 'In Progress' },
                { value: 'inspected', label: 'Inspected' },
                { value: 'maintenance', label: 'Maintenance' }
              ].map(option => (
                <button
                  key={option.value}
                  className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${statusFilter === option.value ? 'active' : ''}`}
                  onClick={() => { setStatusFilter(option.value); setShowStatusDropdown(false); }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="hk-filter-dropdown relative">
          <button
            className="hk-filter-btn flex items-center gap-2 h-11 px-4 rounded-xl text-sm font-medium transition-all duration-200"
            onClick={(e) => {
              e.stopPropagation();
              setShowFloorDropdown(!showFloorDropdown);
              setShowStatusDropdown(false);
              setShowPriorityDropdown(false);
            }}
          >
            <span>{floorFilter === 'all' ? 'All Floors' : `Floor ${floorFilter}`}</span>
            <ChevronDown size={16} />
          </button>
          {showFloorDropdown && (
            <div className="hk-dropdown-menu absolute top-full left-0 mt-2 min-w-[180px] rounded-xl shadow-lg z-50">
              <button
                className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${floorFilter === 'all' ? 'active' : ''}`}
                onClick={() => { setFloorFilter('all'); setShowFloorDropdown(false); }}
              >
                All Floors
              </button>
              {floors.map(floor => (
                <button
                  key={floor}
                  className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${floorFilter === floor.toString() ? 'active' : ''}`}
                  onClick={() => { setFloorFilter(floor.toString()); setShowFloorDropdown(false); }}
                >
                  Floor {floor}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="hk-filter-dropdown relative">
          <button
            className="hk-filter-btn flex items-center gap-2 h-11 px-4 rounded-xl text-sm font-medium transition-all duration-200"
            onClick={(e) => {
              e.stopPropagation();
              setShowPriorityDropdown(!showPriorityDropdown);
              setShowStatusDropdown(false);
              setShowFloorDropdown(false);
              setShowAssignedToDropdown(false);
            }}
          >
            <span>{priorityFilter === 'all' ? 'All Priority' : `${priorityFilter.charAt(0).toUpperCase() + priorityFilter.slice(1)} Priority`}</span>
            <ChevronDown size={16} />
          </button>
          {showPriorityDropdown && (
            <div className="hk-dropdown-menu absolute top-full left-0 mt-2 min-w-[180px] rounded-xl shadow-lg z-50">
              {[
                { value: 'all', label: 'All Priority' },
                { value: 'high', label: 'High Priority' },
                { value: 'medium', label: 'Medium Priority' },
                { value: 'normal', label: 'Normal Priority' }
              ].map(option => (
                <button
                  key={option.value}
                  className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${priorityFilter === option.value ? 'active' : ''}`}
                  onClick={() => { setPriorityFilter(option.value); setShowPriorityDropdown(false); }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="hk-filter-dropdown relative">
          <button
            className="hk-filter-btn flex items-center gap-2 h-11 px-4 rounded-xl text-sm font-medium transition-all duration-200"
            onClick={(e) => {
              e.stopPropagation();
              setShowAssignedToDropdown(!showAssignedToDropdown);
              setShowStatusDropdown(false);
              setShowFloorDropdown(false);
              setShowPriorityDropdown(false);
            }}
          >
            <User size={16} />
            <span>{assignedToFilter === 'all' ? 'All Staff' : assignedToFilter === 'unassigned' ? 'Unassigned' : staffList.find(s => s._id === assignedToFilter)?.name || 'Staff'}</span>
            <ChevronDown size={16} />
          </button>
          {showAssignedToDropdown && (
            <div className="hk-dropdown-menu absolute top-full left-0 mt-2 min-w-[180px] rounded-xl shadow-lg z-50 max-h-72 overflow-y-auto">
              <button
                className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${assignedToFilter === 'all' ? 'active' : ''}`}
                onClick={() => { setAssignedToFilter('all'); setShowAssignedToDropdown(false); }}
              >
                All Staff
              </button>
              <button
                className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${assignedToFilter === 'unassigned' ? 'active' : ''}`}
                onClick={() => { setAssignedToFilter('unassigned'); setShowAssignedToDropdown(false); }}
              >
                Unassigned
              </button>
              {staffList.map(staff => (
                <button
                  key={staff._id}
                  className={`hk-dropdown-item w-full text-left px-4 py-2.5 text-sm transition-colors duration-200 ${assignedToFilter === staff._id ? 'active' : ''}`}
                  onClick={() => { setAssignedToFilter(staff._id); setShowAssignedToDropdown(false); }}
                >
                  {staff.name || staff.fullName}
                </button>
              ))}
            </div>
          )}
        </div>

        <button className="hk-refresh-btn w-11 h-11 rounded-xl flex items-center justify-center transition-all duration-200" onClick={refreshData} disabled={isLoading}>
          <RefreshCw size={18} className={isLoading ? 'spinning animate-spin' : ''} />
        </button>

        <div className="hk-view-toggle flex rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700">
          <button
            className={`hk-view-btn w-10 h-10 flex items-center justify-center transition-all duration-200 ${viewMode === 'grid' ? 'active' : ''}`}
            onClick={() => setViewMode('grid')}
          >
            <LayoutGrid size={18} />
          </button>
          <button
            className={`hk-view-btn w-10 h-10 flex items-center justify-center transition-all duration-200 ${viewMode === 'list' ? 'active' : ''}`}
            onClick={() => setViewMode('list')}
          >
            <List size={18} />
          </button>
        </div>
      </div>

      {/* Loading State */}
      {isLoading && (
        <div className="hk-loading flex flex-col items-center justify-center py-20 gap-4">
          <Loader2 className="hk-loading-spinner animate-spin text-indigo-600" size={32} />
          <p className="text-sm text-slate-500">Loading rooms...</p>
        </div>
      )}

      {/* Error State */}
      {!isLoading && loadError && (
        <div className="hk-empty-state flex flex-col items-center justify-center py-20 text-center">
          <AlertTriangle size={48} className="mb-5 text-amber-500" />
          <h3 className="text-lg font-semibold mb-2">Could not load housekeeping tasks</h3>
          <p className="text-sm text-slate-500 max-w-md mb-5">{loadError}</p>
          <button
            className="hk-refresh-btn px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-medium"
            onClick={refreshData}
          >
            Try again
          </button>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !loadError && filteredRooms.length === 0 && (
        <div className="hk-empty-state flex flex-col items-center justify-center py-20 text-center">
          <Bed size={48} className="mb-5 opacity-50 text-slate-400" />
          <h3 className="text-lg font-semibold mb-2">No rooms found</h3>
          <p className="text-sm text-slate-500 max-w-md">Try adjusting your filters to see more rooms.</p>
        </div>
      )}

      {/* Grid View */}
      {!isLoading && filteredRooms.length > 0 && viewMode === 'grid' && (
        <div className="hk-rooms-grid grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
          {filteredRooms.map(room => {
            const statusConfig = getStatusConfig(room.status);
            const StatusIcon = statusConfig.icon;

            return (
              <div
                key={room.id}
                className={`hk-room-card ${room.status} ${room.priority === 'high' ? 'high-priority' : ''} p-4 rounded-xl cursor-pointer transition-all duration-200 hover:shadow-lg`}
                onClick={() => setSelectedRoom(room)}
              >
                <div className="hk-room-header flex items-center justify-between mb-2">
                  <span className="hk-room-number text-lg font-bold">{room.number}</span>
                  {room.priority === 'high' && (
                    <span className="hk-priority-badge text-amber-500">
                      <AlertTriangle size={12} />
                    </span>
                  )}
                </div>
                <div className="hk-room-type text-xs text-slate-500 mb-3">{room.type}</div>
                <div className={`hk-room-status ${statusConfig.class} flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-lg w-fit`}>
                  <StatusIcon size={14} />
                  {statusConfig.label}
                </div>
                {room.isOccupied && (
                  <div className="hk-occupied-indicator flex items-center gap-1 text-xs mt-2 text-amber-600">
                    <User size={12} />
                    Occupied
                  </div>
                )}
                <div className="hk-card-footer mt-3 pt-3 border-t border-slate-100 dark:border-slate-700 flex items-center justify-between">
                  {room.assignedTo ? (
                    <div className="hk-assigned-to flex items-center gap-2">
                      <div className="hk-housekeeper-avatar w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium bg-indigo-100 text-indigo-600">
                        {room.assignedTo.name.split(' ').map(n => n[0]).join('')}
                      </div>
                      <span className="text-xs text-slate-500">{room.assignedTo.name.split(' ')[0]}</span>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-400 italic">Unassigned</span>
                  )}
                  <button
                    className="hk-assign-btn text-xs px-2 py-1 rounded-md transition-all duration-200"
                    onClick={(e) => { e.stopPropagation(); openAssignModal(room); }}
                  >
                    {room.assignedTo ? 'Reassign' : 'Assign'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* List View */}
      {!isLoading && filteredRooms.length > 0 && viewMode === 'list' && (
        <div className="hk-table-container rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700">
          <table className="hk-table w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className="text-left p-4 font-semibold">Room</th>
                <th className="text-left p-4 font-semibold">Type</th>
                <th className="text-left p-4 font-semibold">Floor</th>
                <th className="text-left p-4 font-semibold">Status</th>
                <th className="text-left p-4 font-semibold">Occupancy</th>
                <th className="text-left p-4 font-semibold">Assigned To</th>
                <th className="text-left p-4 font-semibold">Priority</th>
                <th className="text-left p-4 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredRooms.map(room => {
                const statusConfig = getStatusConfig(room.status);
                const StatusIcon = statusConfig.icon;

                return (
                  <tr key={room.id} className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors duration-200">
                    <td className="hk-cell-room p-4 font-semibold">{room.number}</td>
                    <td className="p-4">{room.type}</td>
                    <td className="p-4">Floor {room.floor}</td>
                    <td className="p-4">
                      <span className={`hk-status-badge ${statusConfig.class} inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium`}>
                        <StatusIcon size={14} />
                        {statusConfig.label}
                      </span>
                    </td>
                    <td className="p-4">
                      {room.isOccupied ? (
                        <span className="hk-occupancy occupied text-amber-600 font-medium">Occupied</span>
                      ) : room.checkoutToday ? (
                        <span className="hk-occupancy checkout text-red-600 font-medium">Checkout Today</span>
                      ) : (
                        <span className="hk-occupancy vacant text-green-600 font-medium">Vacant</span>
                      )}
                    </td>
                    <td className="p-4">
                      {room.assignedTo ? (
                        <div className="hk-assigned-cell flex items-center gap-2">
                          <div className="hk-mini-avatar w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium bg-indigo-100 text-indigo-600">
                            {room.assignedTo.name.split(' ').map(n => n[0]).join('')}
                          </div>
                          {room.assignedTo.name}
                        </div>
                      ) : (
                        <span className="hk-unassigned text-slate-400 italic">Unassigned</span>
                      )}
                    </td>
                    <td className="p-4">
                      <span className={`hk-priority-label ${room.priority} px-2.5 py-1 rounded-lg text-xs font-medium`}>
                        {room.priority.charAt(0).toUpperCase() + room.priority.slice(1)}
                      </span>
                    </td>
                    <td className="p-4">
                      <div className="flex items-center gap-2">
                        <button
                          className="hk-action-btn px-3 py-1.5 rounded-lg text-sm font-medium transition-all duration-200"
                          onClick={() => setSelectedRoom(room)}
                        >
                          Update
                        </button>
                        <button
                          className="hk-assign-btn-list px-3 py-1.5 rounded-lg text-sm font-medium transition-all duration-200"
                          onClick={() => openAssignModal(room)}
                        >
                          Assign
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Room Detail Modal */}
      {selectedRoom && (
        <div className="hk-modal-overlay fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setSelectedRoom(null)}>
          <div className="hk-modal w-full max-w-lg rounded-2xl p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="hk-modal-header flex items-center justify-between mb-6">
              <div className="hk-modal-room-info">
                <h2 className="text-xl font-bold">Room {selectedRoom.number}</h2>
                <span className="hk-modal-room-type text-sm text-slate-500">{selectedRoom.type}</span>
              </div>
              <button className="hk-modal-close w-9 h-9 rounded-lg flex items-center justify-center transition-all duration-200" onClick={() => setSelectedRoom(null)}>
                <XCircle size={24} />
              </button>
            </div>

            <div className="hk-modal-body">
              <div className="hk-modal-section mb-6">
                <h3 className="text-sm font-semibold mb-3">Current Status</h3>
                <div className="hk-status-options grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {['clean', 'dirty', 'in-progress', 'inspected', 'maintenance'].map(status => {
                    const config = getStatusConfig(status);
                    const Icon = config.icon;
                    return (
                      <button
                        key={status}
                        className={`hk-status-option flex flex-col items-center gap-2 p-3 rounded-xl transition-all duration-200 ${selectedRoom.status === status ? 'active' : ''}`}
                        onClick={() => updateRoomStatus(selectedRoom.id, status)}
                      >
                        <Icon size={20} />
                        <span className="text-xs">{config.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="hk-modal-section mb-6">
                <h3 className="text-sm font-semibold mb-3">Room Details</h3>
                <div className="hk-modal-details flex flex-col gap-2">
                  <div className="hk-detail-row flex justify-between items-center p-3 rounded-lg">
                    <span className="hk-detail-label text-sm text-slate-500">Floor</span>
                    <span className="hk-detail-value text-sm font-medium">Floor {selectedRoom.floor}</span>
                  </div>
                  <div className="hk-detail-row flex justify-between items-center p-3 rounded-lg">
                    <span className="hk-detail-label text-sm text-slate-500">Occupancy</span>
                    <span className="hk-detail-value text-sm font-medium">
                      {selectedRoom.isOccupied ? 'Occupied' : selectedRoom.checkoutToday ? 'Checkout Today' : 'Vacant'}
                    </span>
                  </div>
                  <div className="hk-detail-row flex justify-between items-center p-3 rounded-lg">
                    <span className="hk-detail-label text-sm text-slate-500">Priority</span>
                    <span className={`hk-detail-value priority-${selectedRoom.priority} text-sm font-medium`}>
                      {selectedRoom.priority.charAt(0).toUpperCase() + selectedRoom.priority.slice(1)}
                    </span>
                  </div>
                  {selectedRoom.assignedTo && (
                    <div className="hk-detail-row flex justify-between items-center p-3 rounded-lg">
                      <span className="hk-detail-label text-sm text-slate-500">Assigned To</span>
                      <span className="hk-detail-value text-sm font-medium">{selectedRoom.assignedTo.name}</span>
                    </div>
                  )}
                  {selectedRoom.lastCleaned && (
                    <div className="hk-detail-row flex justify-between items-center p-3 rounded-lg">
                      <span className="hk-detail-label text-sm text-slate-500">Last Cleaned</span>
                      <span className="hk-detail-value text-sm font-medium">
                        {new Date(selectedRoom.lastCleaned).toLocaleTimeString()}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {selectedRoom.notes && (
                <div className="hk-modal-section mb-6">
                  <h3 className="text-sm font-semibold mb-3">Notes</h3>
                  <div className="hk-notes-box flex items-start gap-3 p-4 rounded-xl">
                    <MessageSquare size={16} className="text-slate-500 shrink-0 mt-0.5" />
                    <span className="text-sm">{selectedRoom.notes}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="hk-modal-footer flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-700">
              <button className="hk-modal-btn secondary px-5 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" onClick={() => setSelectedRoom(null)}>
                Close
              </button>
              <button className="hk-modal-btn primary px-5 py-2.5 rounded-lg text-sm font-medium transition-all duration-200">
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign Staff Modal */}
      {showAssignModal && selectedRoom && (
        <div className="hk-modal-overlay fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => !assigningStaff && setShowAssignModal(false)}>
          <div className="hk-modal w-full max-w-md rounded-2xl p-6" onClick={e => e.stopPropagation()}>
            <div className="hk-modal-header flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold">Assign Staff</h2>
              <button className="hk-modal-close w-9 h-9 rounded-lg flex items-center justify-center transition-all duration-200" onClick={() => !assigningStaff && setShowAssignModal(false)} disabled={assigningStaff}>
                <XCircle size={24} />
              </button>
            </div>

            <div className="hk-modal-body mb-6">
              <div className="mb-4">
                <p className="text-sm text-slate-500 mb-2">Room: <strong>{selectedRoom.number}</strong> - {selectedRoom.type}</p>
                <p className="text-sm text-slate-500">Status: <strong>{getStatusConfig(selectedRoom.status).label}</strong></p>
              </div>

              <div className="mb-4">
                <label className="block text-sm font-semibold mb-2">Select Staff Member</label>
                <select
                  className="w-full px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  value={selectedStaffId}
                  onChange={(e) => setSelectedStaffId(e.target.value)}
                  disabled={assigningStaff}
                >
                  <option value="">-- Select Staff --</option>
                  {staffList.map(staff => (
                    <option key={staff._id} value={staff._id}>
                      {staff.name || staff.fullName}
                    </option>
                  ))}
                </select>
              </div>

              {selectedRoom.assignedTo && (
                <div className="hk-current-assignment p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                  <p className="text-xs text-slate-500 mb-1">Currently assigned to:</p>
                  <div className="flex items-center gap-2">
                    <div className="hk-housekeeper-avatar w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium bg-indigo-100 text-indigo-600">
                      {selectedRoom.assignedTo.name.split(' ').map(n => n[0]).join('')}
                    </div>
                    <span className="text-sm font-medium">{selectedRoom.assignedTo.name}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="hk-modal-footer flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-700">
              <button
                className="hk-modal-btn secondary px-5 py-2.5 rounded-lg text-sm font-medium transition-all duration-200"
                onClick={() => setShowAssignModal(false)}
                disabled={assigningStaff}
              >
                Cancel
              </button>
              <button
                className="hk-modal-btn primary px-5 py-2.5 rounded-lg text-sm font-medium transition-all duration-200 flex items-center gap-2"
                onClick={handleAssignStaff}
                disabled={!selectedStaffId || assigningStaff}
              >
                {assigningStaff && <Loader2 size={16} className="animate-spin" />}
                {assigningStaff ? 'Assigning...' : 'Assign Staff'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default HousekeepingView;
