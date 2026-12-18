import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiError } from '../utils/apiError';
import SuperAdminLayout from './SuperAdminLayout';
import DeleteConfirmModal from '../components/DeleteConfirmModal';
import { getAdminUsers, updateUserStatus, deleteUser, bringBackUser, permanentlyDeleteUser, USER_COPY } from '../../../../core/api/services/user.service';
import { useConfirm } from '../../../../core/hooks/useConfirm';
import { unlockStaffLogin } from '../../../../core/api/services/staff.service';
import { LockKeyholeOpen } from 'lucide-react';
import UserActionModals from '../components/UserActionModals';
import AddUserModal from '../components/AddUserModal';
import './UserManagement.css';

const PAGE_SIZE = 10;

const roleOptions = [
  { label: 'All Roles', value: 'all' },
  { label: 'Guest', value: 'guest' },
  { label: 'Hotel Owner', value: 'owner' },
  { label: 'Hotel Admin', value: 'hoteladmin' },
  { label: 'Manager', value: 'manager' },
  { label: 'Receptionist', value: 'receptionist' },
  { label: 'Waiter', value: 'waiter' },
  { label: 'Kitchen', value: 'chief' },
  { label: 'Housekeeping', value: 'housekeeping' },
  { label: 'Maintenance', value: 'maintenance' },
  { label: 'SuperAdmin', value: 'superadmin' },
];

const statusOptions = [
  { label: 'All Statuses', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Suspended', value: 'suspended' },
];

// Role color mapping for avatars and badges
const roleColors = {
  superadmin: { bg: '#8B5CF6', badge: '#8B5CF6', border: '#8B5CF6' },
  admin: { bg: '#3B82F6', badge: '#3B82F6', border: '#3B82F6' },
  owner: { bg: '#3B82F6', badge: '#3B82F6', border: '#3B82F6' },
  manager: { bg: '#6366F1', badge: '#6366F1', border: '#6366F1' },
  guest: { bg: '#00BFA6', badge: '#00BFA6', border: '#00BFA6' },
  waiter: { bg: '#F59E0B', badge: '#F59E0B', border: '#F59E0B' },
  kitchen: { bg: '#EF4444', badge: '#EF4444', border: '#EF4444' },
  staff: { bg: '#6B7280', badge: '#6B7280', border: '#6B7280' },
};

const UserManagement = () => {
  const [searchParams] = useSearchParams();
  const [searchTerm, setSearchTerm] = useState(() => searchParams.get('search') || '');
  const [debouncedSearch, setDebouncedSearch] = useState(() => (searchParams.get('search') || '').trim());
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [users, setUsers] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [platformStats, setPlatformStats] = useState(null);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [view, setView] = useState('live'); // 'live' | 'deleted'
  const [showAdd, setShowAdd] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const showingDeleted = view === 'deleted';

  // Modal state
  const [modalType, setModalType] = useState(null); // 'view' | 'edit' | null
  const [selectedUser, setSelectedUser] = useState(null);

  // Delete modal state
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState(null);
  const [purgeEmail, setPurgeEmail] = useState('');
  const [purgeMode, setPurgeMode] = useState('remove'); // 'remove' | 'block'
  const [isPurging, setIsPurging] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    const q = searchParams.get('search');
    if (q !== null) setSearchTerm(q);
  }, [searchParams]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, roleFilter, statusFilter, pageSize, view]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const params = {
        page,
        limit: pageSize,
        sort: '-createdAt',
      };

      if (debouncedSearch) params.search = debouncedSearch;
      if (roleFilter !== 'all') params.role = roleFilter;
      if (view === 'deleted') params.deleted = 'true';
      else if (statusFilter !== 'all') params.status = statusFilter;

      const response = await getAdminUsers(params);
      setUsers(response.users || []);
      setTotal(response.total || 0);
      setPlatformStats(response.stats || null);
      setTotalPages(response.totalPages || 1);
    } catch (error) {
      toast.error(apiError(error, 'Failed to load users'));
    } finally {
      setLoading(false);
    }
  }, [page, debouncedSearch, roleFilter, statusFilter, pageSize, view]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  // Counted on the server across all accounts (not just this page of the list).
  const stats = useMemo(() => {
    const activeUsers = platformStats?.active ?? 0;
    const suspendedUsers = platformStats?.suspended ?? 0;
    const newUsers = platformStats?.new30d ?? 0;

    return [
      {
        label: 'Total Users',
        value: (platformStats?.all ?? total).toLocaleString(),
        icon: 'group',
        gradient: 'linear-gradient(135deg, #06B6D4 0%, #0D9488 100%)',
        borderColor: '#06B6D4'
      },
      {
        label: 'Active Users',
        value: activeUsers.toLocaleString(),
        icon: 'check_circle',
        gradient: 'linear-gradient(135deg, #10B981 0%, #059669 100%)',
        borderColor: '#10B981'
      },
      {
        label: 'Suspended',
        value: suspendedUsers.toLocaleString(),
        icon: 'block',
        gradient: 'linear-gradient(135deg, #EF4444 0%, #DC2626 100%)',
        borderColor: '#EF4444'
      },
      {
        label: 'New (30d)',
        value: newUsers.toLocaleString(),
        icon: 'person_add',
        gradient: 'linear-gradient(135deg, #8B5CF6 0%, #7C3AED 100%)',
        borderColor: '#8B5CF6'
      },
    ];
  }, [platformStats, total]);

  const handleToggleStatus = async (user) => {
    try {
      const nextStatus = !user.isActive;
      await updateUserStatus(user._id, nextStatus);
      setUsers((prev) =>
        prev.map((item) =>
          item._id === user._id ? { ...item, isActive: nextStatus } : item
        )
      );
      toast.success(`User ${nextStatus ? 'activated' : 'suspended'} successfully`);
    } catch (error) {
      toast.error(apiError(error, 'Failed to update status'));
    }
  };

  const handleOpenModal = (type, user) => {
    setModalType(type);
    setSelectedUser(user);
  };

  const handleCloseModal = () => {
    setModalType(null);
    setSelectedUser(null);
  };

  // Refresh the list after any change (edit, add, delete, bring back).
  const handleModalSuccess = () => {
    loadUsers();
  };

  const handleUnlock = async user => {
    const ok = await confirm({
      title: 'Clear password lock?',
      message: `Confirm you verified the identity of ${user.fullname || user.username}. This clears password locks on all networks. Two-step verification stays in place.`,
      confirmText: 'Clear lock',
    });
    if (!ok) return;
    try {
      await unlockStaffLogin(user._id);
      toast.success('Password locks cleared. The staff member can try signing in again.');
    } catch (error) {
      toast.error(apiError(error, 'Could not clear password locks.'));
    }
  };

  const handleBringBack = async (user) => {
    const who = user.fullname || user.username || user.email;
    const ok = await confirm({
      title: USER_COPY.bringBackTitle,
      message: USER_COPY.bringBackText(who),
      confirmText: USER_COPY.bringBack,
    });
    if (!ok) return;
    try {
      await bringBackUser(user._id);
      toast.success(USER_COPY.bringBackDone);
      loadUsers();
    } catch (error) {
      toast.error(apiError(error, USER_COPY.bringBackFail));
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteUser(deleteTarget._id);
      toast.success('User deleted successfully');
      setShowDeleteModal(false);
      setDeleteTarget(null);
      handleModalSuccess();
    } catch (error) {
      toast.error(apiError(error, 'Failed to delete user'));
    } finally {
      setIsDeleting(false);
    }
  };

  const handlePurge = async () => {
    if (!purgeTarget) return;
    setIsPurging(true);
    try {
      await permanentlyDeleteUser(purgeTarget._id, purgeEmail.trim(), purgeMode);
      toast.success(purgeMode === 'block' ? USER_COPY.purgeBlockDone : USER_COPY.purgeDone);
      setPurgeTarget(null);
      setPurgeEmail('');
      setPurgeMode('remove');
      loadUsers();
    } catch (error) {
      toast.error(apiError(error, USER_COPY.purgeFail));
    } finally {
      setIsPurging(false);
    }
  };

  // Which hotel(s) an account belongs to, for the Hotel column and the CSV.
  const hotelSummary = (user, roleName) => {
    const hotels = user.hotels || [];
    if (hotels.length) {
      return {
        text: hotels.map((h) => (h.deleted ? `${h.name} (${USER_COPY.hotelRemoved})` : h.name)).join(', '),
        names: hotels,
      };
    }
    if (roleName === 'guest') return { text: USER_COPY.guestNoHotel, hint: USER_COPY.guestNoHotelHint, muted: true };
    if (roleName === 'superadmin') return { text: USER_COPY.superadminHotels, muted: true };
    if (roleName === 'owner') return { text: USER_COPY.ownerNoHotel, hint: USER_COPY.ownerNoHotelHint, muted: true };
    return { text: USER_COPY.staffNoHotel, hint: USER_COPY.staffNoHotelHint, muted: true, warn: true };
  };

  const handleExportUsers = () => {
    if (!users.length) {
      toast.info('No users to export');
      return;
    }
    const headers = ['Full Name', 'Username', 'Email', 'Phone', 'Role', 'Hotel', 'Status', 'Created At'];
    const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows = users.map((u) => [
      u.fullname || u.username || '',
      u.username || '',
      u.email || '',
      u.contact || '',
      u.role?.name || u.companyRole || 'guest',
      hotelSummary(u, u.role?.name || u.companyRole || 'guest').text,
      showingDeleted ? 'Deleted' : (u.isActive ? 'Active' : 'Suspended'),
      u.createdAt ? new Date(u.createdAt).toISOString().split('T')[0] : '',
    ]);
    const csv = [headers.map(escapeCsv).join(','), ...rows.map((r) => r.map(escapeCsv).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stayhaven-users-${Date.now()}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
    toast.success('Users exported to CSV');
  };

  const deletedByText = (user) =>
    user.deletedBy && String(user.deletedBy._id || user.deletedBy) !== String(user._id)
      ? USER_COPY.deletedBy(user.deletedBy.fullname || user.deletedBy.email || 'an admin')
      : USER_COPY.deletedByThemselves;

  const getInitials = (user) => {
    const name = user.fullname || user.username || 'U';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  };

  const getRoleColor = (roleName) => {
    return roleColors[roleName?.toLowerCase()] || roleColors.staff;
  };

  const pageStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = total === 0 ? 0 : Math.min(page * pageSize, total);

  return (
    <SuperAdminLayout pageTitle="User Management">
      <div className="um-container">

        {/* Premium Stats Grid */}
        <div className="um-stats-grid">
          {stats.map((stat, index) => (
            <div key={index} className="um-stat-card" style={{ animationDelay: `${index * 0.05}s` }}>
              <div className="um-stat-icon-wrapper" style={{ background: stat.gradient }}>
                <span className="material-symbols-outlined">{stat.icon}</span>
              </div>
              <div className="um-stat-info">
                <p className="um-stat-label">{stat.label}</p>
                <h3 className="um-stat-value">{stat.value}</h3>
              </div>
              <div className="um-stat-border" style={{ backgroundColor: stat.borderColor }}></div>
            </div>
          ))}
        </div>

        <div className="um-view-tabs" role="tablist" aria-label="Account list">
          <button type="button" role="tab" aria-selected={!showingDeleted}
            className={`um-view-tab ${!showingDeleted ? 'active' : ''}`} onClick={() => setView('live')}>
            {USER_COPY.liveTab}
          </button>
          <button type="button" role="tab" aria-selected={showingDeleted}
            className={`um-view-tab ${showingDeleted ? 'active' : ''}`} onClick={() => setView('deleted')}>
            {USER_COPY.deletedTab}
            {platformStats?.deleted > 0 && <span className="um-view-count">{platformStats.deleted.toLocaleString()}</span>}
          </button>
        </div>

        {/* Premium Toolbar */}
        <div className="um-toolbar">
          <div className="um-toolbar-left">
            <div className="um-search-wrapper">
              <span className="material-symbols-outlined um-search-icon">search</span>
              <input
                type="text"
                className="um-search-input"
                placeholder="Search users by name, email..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <select
              className="um-filter-select"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            >
              {roleOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            {!showingDeleted && (
              <select
                className="um-filter-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                {statusOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="um-toolbar-actions">
            <button type="button" className="um-ghost-btn" onClick={handleExportUsers}>
              <span className="material-symbols-outlined">download</span>
              Export CSV
            </button>
            <button type="button" className="um-invite-btn" onClick={() => setShowAdd(true)}>
              <span className="material-symbols-outlined">person_add</span>
              {USER_COPY.addTitle}
            </button>
          </div>
        </div>

        {/* Premium Data Table */}
        <div className="um-table-card">
          <div className="um-table-wrapper">
            <table className="um-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Email</th>
                  <th>Phone</th>
                  <th>Role</th>
                  <th>{USER_COPY.hotelColumn}</th>
                  <th>Status</th>
                  <th>{showingDeleted ? 'Deleted' : 'Created'}</th>
                  <th className="um-actions-header">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  // Loading skeleton
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i} className="um-skeleton-row">
                      <td colSpan="8">
                        <div className="um-skeleton-shimmer"></div>
                      </td>
                    </tr>
                  ))
                ) : users.length === 0 ? (
                  // Empty state
                  <tr>
                    <td colSpan="8" className="um-empty-cell">
                      <div className="um-empty-state">
                        <span className="material-symbols-outlined um-empty-icon">group_off</span>
                        <h3>{showingDeleted ? USER_COPY.deletedEmpty : 'No users found'}</h3>
                        <p>{showingDeleted ? USER_COPY.deletedEmptyText : 'Try adjusting your search or filters.'}</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  users.map((user, index) => {
                    const roleName = user.role?.name || user.companyRole || 'guest';
                    const roleColor = getRoleColor(roleName);
                    const initials = getInitials(user);

                    return (
                      <tr key={user._id} className="um-table-row" style={{ animationDelay: `${index * 0.05}s` }}>
                        <td>
                          <div className="um-user-cell">
                            <div
                              className="um-avatar"
                              style={{ backgroundColor: roleColor.bg }}
                            >
                              {/* Initials sit underneath; a photo that fails to load hides itself. */}
                              <span>{initials}</span>
                              {user.profilePicture && (
                                <img src={user.profilePicture} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                              )}
                            </div>
                            <div className="um-user-info">
                              <div className="um-user-name">{user.fullname || user.username}</div>
                              <div className="um-user-username">@{user.username}</div>
                            </div>
                          </div>
                        </td>
                        <td className="um-email">{user.email}</td>
                        <td className="um-phone">{user.contact || '—'}</td>
                        <td>
                          <span
                            className="um-role-badge"
                            style={{
                              backgroundColor: `${roleColor.badge}15`,
                              color: roleColor.badge,
                              borderColor: `${roleColor.badge}30`
                            }}
                          >
                            {roleName}
                          </span>
                        </td>
                        <td className="um-hotel-cell">
                          {(() => {
                            const h = hotelSummary(user, roleName);
                            return h.names ? (
                              <div className="um-hotel-list" title={h.text}>
                                {h.names.slice(0, 2).map((x) => (
                                  <span key={x._id} className={`um-hotel-chip${x.deleted ? ' um-hotel-chip--gone' : ''}`}>{x.name}</span>
                                ))}
                                {h.names.length > 2 && <span className="um-hotel-more">+{h.names.length - 2}</span>}
                              </div>
                            ) : (
                              <span className={`um-hotel-none${h.warn ? ' um-hotel-none--warn' : ''}`} title={h.hint}>{h.text}</span>
                            );
                          })()}
                        </td>
                        <td>
                          {showingDeleted ? (
                            <span
                              className="um-deleted-chip"
                              title={deletedByText(user)}
                            >
                              {deletedByText(user)}
                            </span>
                          ) : (
                          <button
                            className={`um-status-toggle ${user.isActive ? 'active' : 'inactive'}`}
                            onClick={() => handleToggleStatus(user)}
                            title={user.isActive ? 'Click to suspend' : 'Click to activate'}
                          >
                            <span className="um-toggle-slider"></span>
                          </button>
                          )}
                        </td>
                        <td className="um-date">
                          {(showingDeleted ? user.deletedAt : user.createdAt) ? new Date(showingDeleted ? user.deletedAt : user.createdAt).toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric'
                          }) : '—'}
                        </td>
                        <td className="um-actions-cell">
                          {showingDeleted ? (
                            <div className="um-deleted-actions">
                              <button
                                type="button"
                                className="um-undo-btn"
                                onClick={() => handleBringBack(user)}
                                aria-label={`${USER_COPY.bringBack} ${user.fullname || user.username}`}
                              >
                                <span className="material-symbols-outlined">undo</span>
                                {USER_COPY.bringBack}
                              </button>
                              <button
                                type="button"
                                className="um-purge-btn"
                                onClick={() => { setPurgeEmail(''); setPurgeMode('remove'); setPurgeTarget(user); }}
                                aria-label={`${USER_COPY.purge}: ${user.fullname || user.username}`}
                              >
                                <span className="material-symbols-outlined" aria-hidden="true">delete</span>
                                {USER_COPY.purge}
                              </button>
                            </div>
                          ) : (
                          <div className="um-actions">
                            {roleName !== 'guest' && user.isActive && (
                              <button type="button" className="um-action-btn um-view" title="Clear password lock"
                                aria-label={`Clear password lock for ${user.fullname || user.username}`}
                                onClick={() => handleUnlock(user)}>
                                <LockKeyholeOpen size={17} aria-hidden="true" />
                              </button>
                            )}
                            <button
                              className="um-action-btn um-view"
                              onClick={() => handleOpenModal('view', user)}
                              title="View details"
                              aria-label={`View ${user.fullname || user.username}`}
                            >
                              <span className="material-symbols-outlined">visibility</span>
                            </button>
                            <button
                              className="um-action-btn um-edit"
                              onClick={() => handleOpenModal('edit', user)}
                              title="Edit user"
                              aria-label={`Edit ${user.fullname || user.username}`}
                            >
                              <span className="material-symbols-outlined">edit</span>
                            </button>
                            <button
                              className="um-action-btn um-delete"
                              onClick={() => {
                                setDeleteTarget(user);
                                setShowDeleteModal(true);
                              }}
                              title="Delete user"
                              aria-label={`Delete ${user.fullname || user.username}`}
                            >
                              <span className="material-symbols-outlined">delete</span>
                            </button>
                          </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Premium Pagination */}
          <div className="um-pagination">
            <div className="um-pagination-info">
              Showing <strong>{pageStart}</strong>–<strong>{pageEnd}</strong> of <strong>{total.toLocaleString()}</strong> users
            </div>

            <div className="um-pagination-controls">
              <select
                className="um-page-size-select"
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
              >
                <option value={10}>10 per page</option>
                <option value={25}>25 per page</option>
                <option value={50}>50 per page</option>
                <option value={100}>100 per page</option>
              </select>

              <div className="um-pagination-buttons">
                <button
                  className="um-page-btn"
                  onClick={() => setPage((prev) => Math.max(prev - 1, 1))}
                  disabled={page === 1}
                >
                  <span className="material-symbols-outlined">chevron_left</span>
                  Previous
                </button>
                <button
                  className="um-page-btn"
                  onClick={() => setPage((prev) => Math.min(prev + 1, totalPages))}
                  disabled={page >= totalPages}
                >
                  Next
                  <span className="material-symbols-outlined">chevron_right</span>
                </button>
              </div>
            </div>
          </div>
        </div>

      </div>

      {/* User Action Modals Portal */}
      <UserActionModals
        modalType={modalType}
        selectedUser={selectedUser}
        onClose={handleCloseModal}
        onSuccess={handleModalSuccess}
      />

      <AddUserModal
        isOpen={showAdd}
        onClose={() => setShowAdd(false)}
        onCreated={() => { setShowAdd(false); setView('live'); loadUsers(); }}
        onShowDeleted={() => { setShowAdd(false); setView('deleted'); }}
      />

      {confirmDialog}

      <DeleteConfirmModal
        isOpen={showDeleteModal}
        onClose={() => {
          setShowDeleteModal(false);
          setDeleteTarget(null);
        }}
        onConfirm={handleDelete}
        title={USER_COPY.deleteTitle}
        message={USER_COPY.deleteMessage}
        itemName={deleteTarget?.fullname || deleteTarget?.username}
        confirmText="Delete User"
        isDeleting={isDeleting}
        warningText={null}
      />

      <DeleteConfirmModal
        isOpen={Boolean(purgeTarget)}
        onClose={() => { if (!isPurging) { setPurgeTarget(null); setPurgeEmail(''); setPurgeMode('remove'); } }}
        onConfirm={handlePurge}
        title={USER_COPY.purgeTitle}
        message={USER_COPY.purgeMessage(purgeTarget?.fullname || purgeTarget?.username || purgeTarget?.email || '')}
        itemName={purgeTarget?.email}
        warningText={USER_COPY.purgeWarning}
        confirmText={purgeMode === 'block' ? USER_COPY.purgeBlockLabel : USER_COPY.purgeRemoveLabel}
        confirmIcon="delete"
        busyText={USER_COPY.purgeBusy}
        isDeleting={isPurging}
        confirmDisabled={purgeEmail.trim().toLowerCase() !== String(purgeTarget?.email || '').toLowerCase()}
      >
        <div className="um-purge-choice" role="group" aria-label="How to delete">
          {[
            { id: 'remove', label: USER_COPY.purgeRemoveLabel, text: USER_COPY.purgeRemoveText },
            { id: 'block', label: USER_COPY.purgeBlockLabel, text: USER_COPY.purgeBlockText },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={purgeMode === opt.id}
              disabled={isPurging}
              onClick={() => setPurgeMode(opt.id)}
              className={`um-purge-opt${purgeMode === opt.id ? ' is-on' : ''}${opt.id === 'block' ? ' is-danger' : ''}`}
            >
              <span className="um-purge-dot" aria-hidden="true" />
              <span className="um-purge-opt-text">
                <strong>{opt.label}</strong>
                <span>{opt.text}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="um-purge-confirm">
          <label htmlFor="um-purge-email">{USER_COPY.purgeTypeLabel(purgeTarget?.email || '')}</label>
          <input
            id="um-purge-email"
            type="email"
            autoComplete="off"
            spellCheck={false}
            value={purgeEmail}
            onChange={(e) => setPurgeEmail(e.target.value)}
            disabled={isPurging}
          />
        </div>
      </DeleteConfirmModal>
    </SuperAdminLayout>
  );
};

export default UserManagement;
