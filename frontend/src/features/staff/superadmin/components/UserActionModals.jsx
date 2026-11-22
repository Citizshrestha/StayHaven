import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useConfirm } from '../../../../core/hooks/useConfirm';
import { toast } from 'react-toastify';
import { getUserById, updateUser, resetUserPassword, makeOwner, USER_COPY } from '../../../../core/api/services/user.service';
import { formatRs } from '../utils/format';
import { apiError } from '../utils/apiError';
import { OWNER_EMPTY, validateOwnerDetails } from '../utils/ownerDetails';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import './UserActionModals.css';

// Accounts in a hotel company get a hotel role; everyone else is a guest or a superadmin.
const COMPANY_ROLE_OPTIONS = [
  ['owner', 'Hotel Owner'], ['hoteladmin', 'Hotel Admin'], ['manager', 'Manager'], ['receptionist', 'Receptionist'],
  ['waiter', 'Waiter'], ['chief', 'Kitchen'], ['housekeeping', 'Housekeeping'], ['maintenance', 'Maintenance'],
];
// Picking Hotel Owner here also sets up their company (details asked below the role).
const PLATFORM_ROLE_OPTIONS = [['guest', 'Guest'], ['owner', 'Hotel Owner'], ['superadmin', 'Superadmin']];

import { normalizeRole } from '../../../../core/utils/roles';
// Role color mapping
const roleColors = {
  superadmin: '#8B5CF6',
  admin: '#3B82F6',
  owner: '#3B82F6',
  manager: '#6366F1',
  guest: '#00BFA6',
  waiter: '#F59E0B',
  kitchen: '#EF4444',
  staff: '#6B7280',
};

const PROVINCES = ['Koshi', 'Madhesh', 'Bagmati', 'Gandaki', 'Lumbini', 'Karnali', 'Sudurpashchim'];

export const OwnerDetails = ({ form, setForm, errs, setErrs, disabled }) => {
  // Typing in a field clears its error straight away.
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (errs[k]) setErrs((x) => { const n = { ...x }; delete n[k]; return n; });
  };
  const field = (k, label, props = {}) => (
    <div className="uam-form-group">
      <label htmlFor={`own-${k}`}>{label}</label>
      <input id={`own-${k}`} className={`uam-input ${errs[k] ? 'error' : ''}`} value={form[k]} onChange={set(k)}
        aria-invalid={!!errs[k]} disabled={disabled} {...props} />
      {errs[k] && <span className="uam-error">{errs[k]}</span>}
    </div>
  );
  return (
    <fieldset className="uam-owner-box" disabled={disabled}>
      <legend className="uam-owner-title">Hotel Owner details</legend>
      <p className="uam-owner-text">Saving creates their company profile. They can then manage their hotels, rooms, staff and bookings, and you can pick them as owner in Add Hotel.</p>
      {field('businessName', 'Business name *', { maxLength: 120, placeholder: 'e.g. Lakeside Hotels Pvt. Ltd.' })}
      {field('phone', 'Business phone *', { type: 'tel', inputMode: 'tel', maxLength: 30, placeholder: '+977 98XXXXXXXX' })}
      {field('street', 'Street address *', { maxLength: 200, placeholder: 'e.g. Lakeside Road, Ward 6' })}
      <div className="uam-owner-row">
        {field('city', 'City *', { maxLength: 100, placeholder: 'e.g. Pokhara' })}
        <div className="uam-form-group">
          <label htmlFor="own-state">Province *</label>
          <select id="own-state" className={`uam-select ${errs.state ? 'error' : ''}`} value={form.state} onChange={set('state')} aria-invalid={!!errs.state}>
            <option value="">Choose…</option>
            {PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          {errs.state && <span className="uam-error">{errs.state}</span>}
        </div>
      </div>
      {field('postalCode', 'Postal code', { maxLength: 20, inputMode: 'numeric', placeholder: 'Optional' })}
    </fieldset>
  );
};

const UserActionModals = ({ modalType, selectedUser, onClose, onSuccess }) => {
  const [confirm, confirmDialog] = useConfirm();
  const [loading, setLoading] = useState(false);
  const [userData, setUserData] = useState(null);
  const [formData, setFormData] = useState({});
  const [errors, setErrors] = useState({});
  const [initialRole, setInitialRole] = useState('');
  const [ownerForm, setOwnerForm] = useState(OWNER_EMPTY);
  const [ownerErrs, setOwnerErrs] = useState({});
  const { staffUser } = useStaffAuth();
  // The parent passes a new onClose each render; keep the latest without refetching.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  const fetchUserDetails = useCallback(async () => {
    if (!selectedUser?._id) return;

    setLoading(true);
    try {
      const response = await getUserById(selectedUser._id);
      setUserData(response.data);

      if (modalType === 'edit') {
        // The role that actually decides access: the platform role first, then the company role.
        const u = response.data.user;
        const current = normalizeRole(u.role?.name || u.companyRole) || 'guest';
        setInitialRole(current);
        setOwnerForm({ ...OWNER_EMPTY, phone: u.contact || '' });
        setOwnerErrs({});
        setFormData({
          fullname: u.fullname || '',
          email: u.email || '',
          contact: u.contact || '',
          role: current,
          isActive: u.isActive !== false,
        });
      }
    } catch (error) {
      toast.error(apiError(error, 'Failed to load user details'));
      onCloseRef.current?.();
    } finally {
      setLoading(false);
    }
  }, [selectedUser?._id, modalType]);

  useEffect(() => {
    if (modalType === 'view' || modalType === 'edit') {
      fetchUserDetails();
    }
  }, [modalType, fetchUserDetails]);

  const getInitials = (user) => {
    const name = user?.fullname || user?.username || 'U';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  };

  const getRoleColor = (roleName) => {
    return roleColors[roleName?.toLowerCase()] || roleColors.staff;
  };

  const validateForm = () => {
    const newErrors = {};

    if (!formData.fullname?.trim()) {
      newErrors.fullname = 'Name is required';
    }

    if (!formData.email?.trim()) {
      newErrors.email = 'Email is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email.trim())) {
      newErrors.email = 'Invalid email format';
    }

    const phone = (formData.contact || '').trim();
    if (phone && !/^\+?[0-9][0-9 -]{5,18}$/.test(phone)) {
      newErrors.contact = 'Enter a valid phone number';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();

    if (!validateForm()) return;
    // Guest → Hotel Owner: needs the business details for their company.
    const becomingOwner = !userData?.user?.company && formData.role === 'owner' && initialRole !== 'owner';
    if (becomingOwner) {
      const e2 = validateOwnerDetails(ownerForm);
      setOwnerErrs(e2);
      if (Object.keys(e2).length) return;
    }

    setLoading(true);
    try {
      if (becomingOwner) {
        // Save name/email/phone/status first (no role), then create the company + Owner role.
        await updateUser(selectedUser._id, {
          fullname: formData.fullname.trim(),
          email: formData.email.trim(),
          contact: (formData.contact || '').trim(),
          isActive: formData.isActive,
        });
        const res = await makeOwner(selectedUser._id, Object.fromEntries(Object.entries(ownerForm).map(([k, v]) => [k, v.trim()])));
        toast.success(`${res?.message || 'Now a Hotel Owner'}. They need to sign in again.`);
        onSuccess();
        onClose();
        return;
      }
      const payload = {
        fullname: formData.fullname.trim(),
        email: formData.email.trim(),
        contact: (formData.contact || '').trim(),
        isActive: formData.isActive,
        // Only send the role when it changed: an unchanged role needs no checks.
        ...(formData.role !== initialRole && { role: formData.role }),
      };
      await updateUser(selectedUser._id, payload);
      toast.success(formData.role !== initialRole
        ? 'User updated. They’ll need to sign in again for the new role.'
        : 'User updated successfully');
      onSuccess();
      onClose();
    } catch (error) {
      toast.error(apiError(error, 'Failed to update user'));
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    const ok = await confirm({ title: 'Send a password reset email?', message: `${selectedUser.email || 'This user'} gets an email with a link to set a new password.`, confirmText: 'Send email', variant: 'info' });
    if (!ok) return;

    setLoading(true);
    try {
      const result = await resetUserPassword(selectedUser._id);
      toast.success(result?.message || 'Password reset email sent');
    } catch (error) {
      toast.error(error?.response?.data?.message || error?.message || 'Failed to send reset email');
    } finally {
      setLoading(false);
    }
  };

  const handleBackdropClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  if (!modalType || !selectedUser) return null;

  const user = userData?.user || selectedUser;
  const stats = userData?.stats || { totalBookings: 0, totalSpent: 0 };
  const roleName = user.role?.name || user.companyRole || 'guest';
  const roleColor = getRoleColor(roleName);

  // VIEW DRAWER
  if (modalType === 'view') {
    return createPortal(
      <div className="uam-backdrop" onClick={handleBackdropClick}>
        {confirmDialog}
        <div className="uam-drawer">
          <div className="uam-drawer-header">
            <h2>User Profile</h2>
            <button type="button" className="uam-close-btn" onClick={onClose} aria-label="Close">
              <span className="material-symbols-outlined">close</span>
            </button>
          </div>

          {loading ? (
            <div className="uam-loading">
              <div className="uam-spinner"></div>
              <p>Loading user details...</p>
            </div>
          ) : (
            <div className="uam-drawer-content">
              {/* Premium Profile Header */}
              <div className="uam-view-profile-header">
                <div
                  className="uam-view-avatar-large"
                  style={{ backgroundColor: roleColor }}
                >
                  {user.profilePicture ? (
                    <img src={user.profilePicture} alt={user.fullname} />
                  ) : (
                    <span>{getInitials(user)}</span>
                  )}
                </div>
                <div className="uam-view-profile-info">
                  <h3>{user.fullname || user.username}</h3>
                  <p className="uam-view-username">@{user.username}</p>
                  <div className="uam-view-badges">
                    <span
                      className="uam-view-role-badge"
                      style={{
                        backgroundColor: `${roleColor}15`,
                        color: roleColor,
                        borderColor: `${roleColor}30`
                      }}
                    >
                      <span className="material-symbols-outlined">badge</span>
                      {roleName}
                    </span>
                    <span className={`uam-view-status-badge ${user.isActive ? 'active' : 'inactive'}`}>
                      <span className="material-symbols-outlined">
                        {user.isActive ? 'check_circle' : 'cancel'}
                      </span>
                      {user.isActive ? 'Active' : 'Suspended'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Contact Information Section */}
              <div className="uam-view-section">
                <h4 className="uam-view-section-title">
                  <span className="material-symbols-outlined">contact_mail</span>
                  Contact Information
                </h4>
                <div className="uam-view-info-cards">
                  <div className="uam-view-info-card">
                    <div className="uam-view-info-icon" style={{ backgroundColor: `${roleColor}15` }}>
                      <span className="material-symbols-outlined" style={{ color: roleColor }}>email</span>
                    </div>
                    <div className="uam-view-info-text">
                      <span className="uam-view-info-label">Email Address</span>
                      <span className="uam-view-info-value">{user.email}</span>
                    </div>
                  </div>

                  <div className="uam-view-info-card">
                    <div className="uam-view-info-icon" style={{ backgroundColor: `${roleColor}15` }}>
                      <span className="material-symbols-outlined" style={{ color: roleColor }}>phone</span>
                    </div>
                    <div className="uam-view-info-text">
                      <span className="uam-view-info-label">Phone Number</span>
                      <span className="uam-view-info-value">{user.contact || 'Not provided'}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Account Information Section */}
              <div className="uam-view-section">
                <h4 className="uam-view-section-title">
                  <span className="material-symbols-outlined">account_circle</span>
                  Account Information
                </h4>
                <div className="uam-view-info-cards">
                  <div className="uam-view-info-card">
                    <div className="uam-view-info-icon" style={{ backgroundColor: 'rgba(59, 130, 246, 0.1)' }}>
                      <span className="material-symbols-outlined" style={{ color: '#3B82F6' }}>calendar_today</span>
                    </div>
                    <div className="uam-view-info-text">
                      <span className="uam-view-info-label">Member Since</span>
                      <span className="uam-view-info-value">
                        {user.createdAt ? new Date(user.createdAt).toLocaleDateString('en-US', {
                          month: 'long',
                          day: 'numeric',
                          year: 'numeric'
                        }) : 'Unknown'}
                      </span>
                    </div>
                  </div>

                  <div className="uam-view-info-card">
                    <div className="uam-view-info-icon" style={{ backgroundColor: 'rgba(16, 185, 129, 0.1)' }}>
                      <span className="material-symbols-outlined" style={{ color: '#10B981' }}>schedule</span>
                    </div>
                    <div className="uam-view-info-text">
                      <span className="uam-view-info-label">Last Login</span>
                      <span className="uam-view-info-value">
                        {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        }) : 'Never logged in'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Hotels this account belongs to */}
              <div className="uam-view-section">
                <h4 className="uam-view-section-title">
                  <span className="material-symbols-outlined">apartment</span>
                  {USER_COPY.hotelsTitle}
                </h4>
                {(userData?.hotels || []).length ? (
                  <ul className="uam-hotel-list">
                    {userData.hotels.map((h) => (
                      <li key={h._id} className={`uam-hotel-item${h.deleted ? ' uam-hotel-item--gone' : ''}`}>
                        {h.name}{h.deleted ? ` (${USER_COPY.hotelRemoved})` : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="uam-hotel-empty">
                    {roleName === 'guest' ? USER_COPY.guestNoHotelHint : roleName === 'superadmin' ? USER_COPY.superadminHotels : roleName === 'owner' ? `${USER_COPY.ownerNoHotel}. ${USER_COPY.ownerNoHotelHint}` : `${USER_COPY.staffNoHotel}. ${USER_COPY.staffNoHotelHint}`}
                  </p>
                )}
                {user.company?.name && <p className="uam-hotel-company">{user.company.name}</p>}
              </div>

              {/* Activity Stats Section */}
              <div className="uam-view-section">
                <h4 className="uam-view-section-title">
                  <span className="material-symbols-outlined">analytics</span>
                  Activity Statistics
                </h4>
                <div className="uam-view-stats-cards">
                  <div className="uam-view-stat-card-premium">
                    <div className="uam-view-stat-icon-wrapper" style={{ background: 'linear-gradient(135deg, #3B82F6 0%, #2563EB 100%)' }}>
                      <span className="material-symbols-outlined">book_online</span>
                    </div>
                    <div className="uam-view-stat-content">
                      <p className="uam-view-stat-value">{stats.totalBookings}</p>
                      <p className="uam-view-stat-label">Total Bookings</p>
                    </div>
                  </div>

                  <div className="uam-view-stat-card-premium">
                    <div className="uam-view-stat-icon-wrapper" style={{ background: 'linear-gradient(135deg, #10B981 0%, #059669 100%)' }}>
                      <span className="material-symbols-outlined">payments</span>
                    </div>
                    <div className="uam-view-stat-content">
                      <p className="uam-view-stat-value">{formatRs(stats.totalSpent)}</p>
                      <p className="uam-view-stat-label">Total Spent</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>,
      document.body
    );
  }

  // EDIT MODAL
  if (modalType === 'edit') {
    const inCompany = Boolean(user.company);
    // A superadmin can't also own a hotel (the server refuses), so don't offer it.
    const roleOptions = inCompany ? COMPANY_ROLE_OPTIONS
      : PLATFORM_ROLE_OPTIONS.filter(([v]) => !(v === 'owner' && initialRole === 'superadmin'));
    const isSelf = staffUser?._id && String(staffUser._id) === String(user._id);
    return createPortal(
      <div className="uam-backdrop" onClick={handleBackdropClick}>
        <div className="uam-modal uam-edit-modal">
          <div className="uam-modal-header">
            <h2>Edit User</h2>
            <button type="button" className="uam-close-btn" onClick={onClose} aria-label="Close">
              <span className="material-symbols-outlined">close</span>
            </button>
          </div>

          {loading && !formData.fullname ? (
            <div className="uam-loading">
              <div className="uam-spinner"></div>
              <p>Loading user details...</p>
            </div>
          ) : (
            <form onSubmit={handleEditSubmit} className="uam-edit-form">
              {isSelf && (
                <p className="uam-warn" role="status">This is your own account. Change your details in System Configuration → Profile; your own role and status can’t be changed here.</p>
              )}
              {/* Avatar Display */}
              <div className="uam-edit-avatar-section">
                <div
                  className="uam-edit-avatar"
                  style={{ backgroundColor: roleColor }}
                >
                  {user.profilePicture ? (
                    <img src={user.profilePicture} alt={user.fullname} />
                  ) : (
                    <span>{getInitials(user)}</span>
                  )}
                </div>
              </div>

              {/* Form Fields */}
              <div className="uam-form-group">
                <label htmlFor="fullname">Full Name</label>
                <input
                  id="fullname"
                  type="text"
                  className={`uam-input ${errors.fullname ? 'error' : ''}`}
                  value={formData.fullname || ''}
                  onChange={(e) => setFormData({ ...formData, fullname: e.target.value })}
                  placeholder="Enter full name"
                />
                {errors.fullname && <span className="uam-error">{errors.fullname}</span>}
              </div>

              <div className="uam-form-group">
                <label htmlFor="email">Email</label>
                <input
                  id="email"
                  type="email"
                  className={`uam-input ${errors.email ? 'error' : ''}`}
                  value={formData.email || ''}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  placeholder="Enter email"
                />
                {errors.email && <span className="uam-error">{errors.email}</span>}
              </div>

              <div className="uam-form-group">
                <label htmlFor="contact">Phone</label>
                <input
                  id="contact"
                  type="tel"
                  inputMode="tel"
                  maxLength={20}
                  className={`uam-input ${errors.contact ? 'error' : ''}`}
                  value={formData.contact || ''}
                  onChange={(e) => setFormData({ ...formData, contact: e.target.value })}
                  placeholder="Enter phone number"
                />
                {errors.contact && <span className="uam-error">{errors.contact}</span>}
              </div>

              <div className="uam-form-group">
                <label htmlFor="role">Role</label>
                <select
                  id="role"
                  className="uam-select"
                  value={formData.role || ''}
                  disabled={isSelf}
                  onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                  aria-describedby="role-hint"
                >
                  {!roleOptions.some(([v]) => v === formData.role) && formData.role && (
                    <option value={formData.role}>{formData.role}</option>
                  )}
                  {roleOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <span id="role-hint" className="uam-hint">
                  {inCompany
                    ? `Staff of ${user.company?.name || 'a hotel company'}: hotel roles only.`
                    : 'Not part of a hotel company yet: choose Hotel Owner to set up their company, or keep them a guest.'}
                </span>
                {formData.role === 'superadmin' && initialRole !== 'superadmin' && (
                  <span className="uam-warn" role="alert">A superadmin can manage the whole platform, including every hotel, payment and user. Only give this to people you trust.</span>
                )}
                {formData.role !== initialRole && initialRole === 'superadmin' && (
                  <span className="uam-warn" role="alert">This person will lose access to the superadmin dashboard.</span>
                )}
              </div>

              {!inCompany && formData.role === 'owner' && initialRole !== 'owner' && (
                <OwnerDetails form={ownerForm} setForm={setOwnerForm} errs={ownerErrs} setErrs={setOwnerErrs} disabled={loading} />
              )}

              <div className="uam-form-group">
                <label className="uam-toggle-label">
                  <span>Account Status</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={formData.isActive}
                    aria-label="Account active"
                    disabled={isSelf}
                    className={`uam-toggle ${formData.isActive ? 'active' : 'inactive'}`}
                    onClick={() => setFormData({ ...formData, isActive: !formData.isActive })}
                  >
                    <span className="uam-toggle-slider"></span>
                  </button>
                  <span className="uam-toggle-text">
                    {formData.isActive ? 'Active' : 'Suspended'}
                  </span>
                </label>
              </div>

              {/* Action Buttons */}
              <div className="uam-form-actions">
                <button
                  type="submit"
                  className="uam-btn uam-btn-primary"
                  disabled={loading || isSelf}
                >
                  {loading ? (
                    <>
                      <div className="uam-btn-spinner"></div>
                      Saving...
                    </>
                  ) : (
                    'Save Changes'
                  )}
                </button>

                <button
                  type="button"
                  className="uam-btn uam-btn-secondary"
                  onClick={handleResetPassword}
                  disabled={loading}
                >
                  <span className="material-symbols-outlined">lock_reset</span>
                  Reset Password
                </button>
              </div>
            </form>
          )}
        </div>
      </div>,
      document.body
    );
  }

  return null;
};

export default UserActionModals;
