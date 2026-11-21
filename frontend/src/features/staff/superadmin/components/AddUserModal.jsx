import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'react-toastify';
import { createAdminUser, USER_COPY } from '../../../../core/api/services/user.service';
import { apiError } from '../utils/apiError';
import { OwnerDetails } from './UserActionModals';
import { OWNER_EMPTY, validateOwnerDetails } from '../utils/ownerDetails';
import './UserActionModals.css';

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMPTY = { fullname: '', email: '', contact: '', role: 'guest' };

/**
 * Superadmin → Add User. Creates a guest or a Hotel Owner; the person chooses
 * their own password from an emailed link.
 */
const AddUserModal = ({ isOpen, onClose, onCreated, onShowDeleted }) => {
  const [form, setForm] = useState(EMPTY);
  const [errs, setErrs] = useState({});
  const [owner, setOwner] = useState(OWNER_EMPTY);
  const [ownerErrs, setOwnerErrs] = useState({});
  const [saving, setSaving] = useState(false);
  const [deletedHit, setDeletedHit] = useState(false);

  if (!isOpen) return null;

  const reset = () => { setForm(EMPTY); setErrs({}); setOwner(OWNER_EMPTY); setOwnerErrs({}); setDeletedHit(false); };
  const close = () => { if (saving) return; reset(); onClose(); };
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (errs[k]) setErrs((x) => { const n = { ...x }; delete n[k]; return n; });
    if (k === 'email') setDeletedHit(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    const found = {};
    if (form.fullname.trim().length < 2) found.fullname = 'Enter the full name';
    if (!EMAIL_OK.test(form.email.trim())) found.email = 'Enter a valid email address';
    const phone = form.contact.trim();
    if (phone && (!/^\+?[\d\s\-()]{7,30}$/.test(phone) || phone.replace(/\D/g, '').length < 7)) found.contact = 'Enter a valid phone number';
    const ownerFound = form.role === 'owner' ? validateOwnerDetails(owner) : {};
    setErrs(found);
    setOwnerErrs(ownerFound);
    if (Object.keys(found).length || Object.keys(ownerFound).length) return;

    setSaving(true);
    try {
      const body = { role: form.role, fullname: form.fullname.trim(), email: form.email.trim(), contact: phone || undefined };
      if (form.role === 'owner') {
        Object.assign(body, {
          businessName: owner.businessName.trim(), phone: owner.phone.trim(), street: owner.street.trim(),
          city: owner.city.trim(), state: owner.state, postalCode: owner.postalCode.trim(),
        });
      }
      const res = await createAdminUser(body);
      if (res.emailSent) toast.success(res.message); else toast.warn(res.message);
      reset();
      onCreated?.();
    } catch (error) {
      if (error?.response?.data?.code === 'USER_DELETED') {
        setDeletedHit(true);
        setErrs({ email: USER_COPY.deletedEmailHint });
      } else {
        toast.error(apiError(error, USER_COPY.addFail));
      }
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="uam-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="uam-modal uam-edit-modal" role="dialog" aria-modal="true" aria-labelledby="add-user-title">
        <div className="uam-modal-header">
          <h2 id="add-user-title">{USER_COPY.addTitle}</h2>
          <button type="button" className="uam-close-btn" onClick={close} aria-label="Close">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <form onSubmit={submit} className="uam-edit-form" noValidate>
          <p className="uam-owner-text">{USER_COPY.addNote}</p>

          <div className="uam-form-group">
            <label htmlFor="add-fullname">Full name *</label>
            <input id="add-fullname" className={`uam-input ${errs.fullname ? 'error' : ''}`} value={form.fullname} onChange={set('fullname')}
              maxLength={100} autoComplete="off" aria-invalid={!!errs.fullname} autoFocus />
            {errs.fullname && <span className="uam-error">{errs.fullname}</span>}
          </div>

          <div className="uam-form-group">
            <label htmlFor="add-email">Email *</label>
            <input id="add-email" type="email" className={`uam-input ${errs.email ? 'error' : ''}`} value={form.email} onChange={set('email')}
              maxLength={254} autoComplete="off" aria-invalid={!!errs.email} />
            {errs.email && <span className="uam-error">{errs.email}</span>}
            {deletedHit && (
              <button type="button" className="uam-link-btn" onClick={() => { reset(); onShowDeleted?.(); }}>
                {USER_COPY.showDeleted}
              </button>
            )}
          </div>

          <div className="uam-form-group">
            <label htmlFor="add-contact">Phone</label>
            <input id="add-contact" type="tel" inputMode="tel" className={`uam-input ${errs.contact ? 'error' : ''}`} value={form.contact}
              onChange={set('contact')} maxLength={30} placeholder="Optional" aria-invalid={!!errs.contact} />
            {errs.contact && <span className="uam-error">{errs.contact}</span>}
          </div>

          <div className="uam-form-group">
            <label htmlFor="add-role">Role</label>
            <select id="add-role" className="uam-select" value={form.role} onChange={set('role')}>
              <option value="guest">Guest</option>
              <option value="owner">Hotel Owner</option>
            </select>
          </div>

          {form.role === 'owner' && (
            <OwnerDetails form={owner} setForm={setOwner} errs={ownerErrs} setErrs={setOwnerErrs} disabled={saving} />
          )}

          <div className="uam-form-actions">
            <button type="submit" className="uam-btn uam-btn-primary" disabled={saving}>
              {saving ? (<><div className="uam-btn-spinner"></div>Creating...</>) : USER_COPY.addSubmit}
            </button>
            <button type="button" className="uam-btn uam-btn-secondary" onClick={close} disabled={saving}>Cancel</button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

export default AddUserModal;
