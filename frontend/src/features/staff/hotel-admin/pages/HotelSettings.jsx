import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Building2, ImagePlus, Trash2 } from 'lucide-react';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import {
  saveHotelName,
  uploadHotelLogo,
  removeHotelLogo,
  checkLogoFile,
  errorText,
  HOTEL_NAME_MAX,
} from '../../../../core/api/services/hotelBranding.service';
import { PageHeader, Button, Input, ConfirmModal, EmptyState, Skeleton } from '../components/ui';
import DeleteAccountSection from '../../../../shared/components/DeleteAccountSection';
import '../styles/hotel-admin-tokens.css';
import './PaymentSettings.css';
import './HotelSettings.css';

const EDITOR_ROLES = new Set(['owner', 'hoteladmin', 'superadmin']);

/**
 * Hotel Settings: the hotel name and logo shown in this dashboard's sidebar.
 * Saving updates the sidebar straight away through onChanged.
 */
export default function HotelSettings({ hotel, loaded, onChanged }) {
  const { staffUser } = useStaffAuth();
  const role = String(staffUser?.role?.name || staffUser?.role || '').toLowerCase();
  const canEdit = EDITOR_ROLES.has(role);

  const [name, setName] = useState(hotel?.name || '');
  const [nameError, setNameError] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => { setName(hotel?.name || ''); setNameError(''); }, [hotel?._id, hotel?.name]);

  const header = <PageHeader title="Hotel Settings" subtitle="Your hotel's name and logo. Photos, description and everything else guests see are in Hotel Listing." />;

  if (!loaded) {
    return (
      <div className="ps-page">{header}
        <div className="ha-card ha-card--pad ps-card"><Skeleton width="30%" height={20} /><Skeleton height={96} style={{ marginTop: 16 }} /></div>
      </div>
    );
  }
  if (!hotel) {
    return (
      <div className="ps-page">{header}
        <div className="ha-card">
          <EmptyState icon={<Building2 size={26} />} title="No hotel yet" description="Once StayHaven adds your hotel, you can set its name and logo here." />
        </div>
        <DeleteAccountSection scope="staff" />
      </div>
    );
  }

  const trimmed = name.replace(/\s+/g, ' ').trim();
  const nameDirty = trimmed !== hotel.name;

  const submitName = async (e) => {
    e.preventDefault();
    if (trimmed.length < 2) { setNameError('Enter at least 2 characters'); return; }
    if (/[<>]/.test(trimmed)) { setNameError('Remove the < and > characters'); return; }
    setSavingName(true);
    try {
      const res = await saveHotelName(hotel._id, trimmed);
      toast.success(res.message || 'Hotel name saved');
      onChanged?.(res.data);
    } catch (err) {
      toast.error(errorText(err, 'Could not save the hotel name'));
    } finally {
      setSavingName(false);
    }
  };

  const pickLogo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkLogoFile(file);
    if (problem) { toast.error(problem); return; }
    setLogoBusy(true);
    try {
      const res = await uploadHotelLogo(hotel._id, file);
      toast.success(res.message || 'Logo saved');
      onChanged?.(res.data);
    } catch (err) {
      toast.error(errorText(err, 'Could not upload the logo'));
    } finally {
      setLogoBusy(false);
    }
  };

  const doRemove = async () => {
    setLogoBusy(true);
    try {
      const res = await removeHotelLogo(hotel._id);
      toast.success(res.message || 'Logo removed');
      onChanged?.(res.data);
      setConfirmRemove(false);
    } catch (err) {
      toast.error(errorText(err, 'Could not remove the logo'));
    } finally {
      setLogoBusy(false);
    }
  };

  return (
    <div className="ps-page">
      {header}
      {!canEdit && (
        <div className="ps-status ps-status--off" role="status">
          <span>Only the hotel owner or hotel admin can change these.</span>
        </div>
      )}

      <section className="ha-card ha-card--pad ps-card" aria-labelledby="hs-logo-title">
        <div className="ps-card__head">
          <span className="ps-card__icon" aria-hidden="true"><ImagePlus size={18} /></span>
          <div>
            <h2 id="hs-logo-title" className="ps-card__title">Logo</h2>
            <p className="ps-card__sub">PNG, JPEG or WEBP, up to 2 MB. A square image looks best.</p>
          </div>
        </div>
        <div className="hs-logo-row">
          <div className="hs-logo-preview" aria-hidden={!hotel.logo}>
            {hotel.logo
              ? <img src={hotel.logo} alt={`${hotel.name} logo`} />
              : <span className="hs-logo-initial">{(hotel.name || '?').charAt(0).toUpperCase()}</span>}
          </div>
          <div className="hs-logo-actions">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hs-file" onChange={pickLogo} tabIndex={-1} aria-hidden="true" />
            <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} loading={logoBusy} disabled={!canEdit}>
              <ImagePlus size={14} aria-hidden="true" />{hotel.logo ? 'Change logo' : 'Upload logo'}
            </Button>
            {hotel.logo && (
              <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(true)} disabled={!canEdit || logoBusy}>
                <Trash2 size={14} aria-hidden="true" />Remove
              </Button>
            )}
          </div>
        </div>
      </section>

      <form className="ha-card ha-card--pad ps-card" onSubmit={submitName} noValidate aria-labelledby="hs-name-title">
        <div className="ps-card__head">
          <span className="ps-card__icon" aria-hidden="true"><Building2 size={18} /></span>
          <div>
            <h2 id="hs-name-title" className="ps-card__title">Hotel name</h2>
            <p className="ps-card__sub">Shown in the sidebar and on your public hotel page.</p>
          </div>
        </div>
        <Input
          label="Hotel name"
          value={name}
          onChange={(e) => { setName(e.target.value); setNameError(''); }}
          error={nameError}
          maxLength={HOTEL_NAME_MAX}
          autoComplete="organization"
          disabled={!canEdit}
          required
        />
        <div className="ps-card__actions">
          {nameDirty && <Button variant="ghost" onClick={() => { setName(hotel.name); setNameError(''); }} disabled={savingName}>Discard</Button>}
          <Button type="submit" loading={savingName} disabled={!canEdit || !nameDirty}>Save name</Button>
        </div>
      </form>

      <ConfirmModal
        isOpen={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={doRemove}
        loading={logoBusy}
        variant="danger"
        title="Remove the logo?"
        message="The sidebar will show the default icon until you upload a new logo."
        confirmText="Remove logo"
      />

      <DeleteAccountSection scope="staff" />
    </div>
  );
}
