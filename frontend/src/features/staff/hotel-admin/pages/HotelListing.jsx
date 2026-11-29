import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { BedDouble, Building2, ExternalLink, ImagePlus, Images, MapPin, Phone, ScrollText, Sparkles, Plus, Trash2, X, CircleCheck, Clock, EyeOff } from 'lucide-react';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import {
  saveHotelName,
  uploadHotelLogo,
  removeHotelLogo,
  checkLogoFile,
  errorText as brandingErrorText,
  HOTEL_NAME_MAX,
} from '../../../../core/api/services/hotelBranding.service';
import DeleteAccountSection from '../../../../shared/components/DeleteAccountSection';
import {
  CATEGORIES,
  COMMON_AMENITIES,
  errorText,
  fieldErrors,
  getHotelListing,
  saveHotelListing,
} from '../../../../core/api/services/hotelListing.service';
import HotelPhotoManager from '../../../../shared/components/hotel-photos/HotelPhotoManager';
import { PageHeader, Button, Input, Textarea, Select, ConfirmModal, EmptyState, ErrorState, Skeleton } from '../components/ui';
import { DEFAULT_RULE, describeRule, normalizeRule } from '../../../../shared/utils/cancellationRule.js';
import '../styles/hotel-admin-tokens.css';
import './PaymentSettings.css';
import './HotelListing.css';
import './HotelBrand.css';

const EDITOR_ROLES = new Set(['owner', 'hoteladmin', 'superadmin']);
const GROUPS = ['description', 'category', 'starRating', 'priceRange', 'location', 'amenities', 'policies', 'contact'];
const REVIEW_GROUPS = ['location', 'category'];

const toForm = (l) => ({
  description: l.description,
  category: l.category,
  starRating: l.starRating,
  priceRange: { min: l.priceRange.min ?? '', max: l.priceRange.max ?? '' },
  location: { ...l.location },
  amenities: [...l.amenities],
  policies: { ...l.policies, refund: { ...(l.policies.refund || DEFAULT_RULE) } },
  contact: { ...l.contact },
});

// Values as the server compares them, so "1500" and 1500 are the same.
const norm = (key, v) => {
  if (key === 'priceRange') return JSON.stringify([Number(v.min) || 0, Number(v.max === '' ? v.min : v.max) || 0]);
  if (key === 'starRating') return String(Number(v));
  if (key === 'description') return String(v).trim();
  if (key === 'policies') {
    const r = v.refund || {};
    return JSON.stringify([v.checkIn, v.checkOut, v.petPolicy, v.houseRules].map((x) => String(x ?? '').trim())
      .concat([r.fullRefundHours, r.partRefundHours, r.partRefundPercent].map((x) => String(x ?? '').trim())));
  }
  if (typeof v === 'object') return JSON.stringify(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? x.trim() : x])));
  return JSON.stringify(v);
};

function StatusLine({ listing }) {
  if (listing.status === 'approved' && listing.isActive) {
    return (
      <div className="ps-status ps-status--on hl-status" role="status">
        <CircleCheck size={18} aria-hidden="true" />
        <span>Live: guests can find and book your hotel. Changes show on your page as soon as you save.</span>
        <a className="hl-status__link" href={`/hotels/${listing._id}`} target="_blank" rel="noreferrer">
          View your page<ExternalLink size={14} aria-hidden="true" />
        </a>
      </div>
    );
  }
  if (listing.status === 'approved') {
    return (
      <div className="ps-status ps-status--off hl-status" role="status">
        <EyeOff size={18} aria-hidden="true" />
        <span>StayHaven has hidden your hotel from guests. You can still edit it; contact StayHaven to show it again.</span>
      </div>
    );
  }
  if (listing.status === 'pending') {
    return (
      <div className="ps-status ps-status--off hl-status" role="status">
        <Clock size={18} aria-hidden="true" />
        <span>Waiting for StayHaven to review. Guests can’t see your hotel until it’s approved.</span>
      </div>
    );
  }
  return (
    <div className="ps-status ps-status--off hl-status" role="status">
      <EyeOff size={18} aria-hidden="true" />
      <span>Not visible to guests ({listing.status}). Contact StayHaven if you think this is a mistake.</span>
    </div>
  );
}

function Section({ id, icon, title, sub, children }) {
  return (
    <section className="ha-card ha-card--pad ps-card" aria-labelledby={id}>
      <div className="ps-card__head">
        <span className="ps-card__icon" aria-hidden="true">{icon}</span>
        <div>
          <h2 id={id} className="ps-card__title">{title}</h2>
          {sub && <p className="ps-card__sub">{sub}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * The hotel's name and logo, shown in the dashboard sidebar and on the
 * hotel's public page. Both save on their own, straight away.
 */
function NameAndLogo({ hotel, canEdit, onChanged }) {
  const [name, setName] = useState(hotel.name || '');
  const [nameError, setNameError] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => { setName(hotel.name || ''); setNameError(''); }, [hotel._id, hotel.name]);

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
      toast.error(brandingErrorText(err, 'Could not save the hotel name'));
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
      toast.error(brandingErrorText(err, 'Could not upload the logo'));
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
      toast.error(brandingErrorText(err, 'Could not remove the logo'));
    } finally {
      setLogoBusy(false);
    }
  };

  return (
    <Section id="hl-brand" icon={<Building2 size={18} />} title="Name and logo" sub="Shown in your dashboard sidebar and on your hotel page. These save on their own, straight away.">
      <div className="hb-row">
        <div className="hb-logo">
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
          <p className="hb-hint">PNG, JPEG or WEBP, up to 2 MB. A square image looks best.</p>
        </div>

        <form className="hb-name" onSubmit={submitName} noValidate>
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
      </div>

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
    </Section>
  );
}

/**
 * Hotel Listing: the hotel's name, logo and everything guests see on its
 * page. Name, logo and photos save on their own; the details below save
 * together with one button.
 */
export default function HotelListing({ hotel, loaded, onChanged }) {
  const { staffUser } = useStaffAuth();
  const role = String(staffUser?.role?.name || staffUser?.role || '').toLowerCase();
  const canEdit = EDITOR_ROLES.has(role);

  const [listing, setListing] = useState(null);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmReview, setConfirmReview] = useState(false);
  const [newAmenity, setNewAmenity] = useState('');

  const load = useCallback(async () => {
    if (!hotel?._id) return;
    setLoadError('');
    try {
      const data = await getHotelListing(hotel._id);
      setListing(data);
      setForm(toForm(data));
      setErrors({});
    } catch (err) {
      setLoadError(errorText(err, 'Could not load your hotel page'));
    }
  }, [hotel?._id]);

  useEffect(() => { setListing(null); setForm(null); load(); }, [load]);

  const changed = useMemo(() => {
    if (!listing || !form) return [];
    const base = toForm(listing);
    return GROUPS.filter((key) => norm(key, form[key]) !== norm(key, base[key]));
  }, [listing, form]);

  // Leaving the page with unsaved details asks first.
  useEffect(() => {
    if (!changed.length) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed.length]);

  const header = <PageHeader title="Hotel Listing" subtitle="Your hotel’s name and logo, and what guests see on its page: photos, description, prices, amenities, address and policies." />;

  // A new name also shows in the page header straight away.
  const onBrandChanged = (data) => {
    if (data?.name) setListing((l) => (l ? { ...l, name: data.name } : l));
    onChanged?.(data);
  };

  if (!loaded || (hotel && !listing && !loadError)) {
    return (
      <div className="ps-page hl-page">{header}
        <div className="ha-card ha-card--pad ps-card"><Skeleton width="30%" height={20} /><Skeleton height={220} style={{ marginTop: 16 }} /></div>
        <div className="ha-card ha-card--pad ps-card"><Skeleton width="25%" height={20} /><Skeleton height={120} style={{ marginTop: 16 }} /></div>
      </div>
    );
  }
  if (!hotel) {
    return (
      <div className="ps-page hl-page">{header}
        <div className="ha-card">
          <EmptyState icon={<Building2 size={26} />} title="No hotel yet" description="Once StayHaven adds your hotel, you can set its name and logo and edit its page here." />
        </div>
        <DeleteAccountSection scope="staff" />
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="ps-page hl-page">{header}
        <div className="ha-card"><ErrorState title="Couldn’t load your hotel page" description={loadError} onRetry={load} /></div>
      </div>
    );
  }

  const set = (path, value) => {
    setForm((f) => {
      const [group, key, sub] = path.split('.');
      if (sub) return { ...f, [group]: { ...f[group], [key]: { ...f[group][key], [sub]: value } } };
      return key ? { ...f, [group]: { ...f[group], [key]: value } } : { ...f, [group]: value };
    });
    setErrors((e) => {
      if (!e[path]) return e;
      const next = { ...e };
      delete next[path];
      return next;
    });
  };

  const toggleAmenity = (name) => {
    const has = form.amenities.some((a) => a.toLowerCase() === name.toLowerCase());
    set('amenities', has ? form.amenities.filter((a) => a.toLowerCase() !== name.toLowerCase()) : [...form.amenities, name]);
  };
  const addAmenity = () => {
    const v = newAmenity.replace(/\s+/g, ' ').trim();
    if (!v) return;
    if (v.length > 40) { toast.warn('Keep each amenity under 40 characters'); return; }
    if (!form.amenities.some((a) => a.toLowerCase() === v.toLowerCase())) set('amenities', [...form.amenities, v]);
    setNewAmenity('');
  };
  const customAmenities = form.amenities.filter((a) => !COMMON_AMENITIES.some((c) => c.toLowerCase() === a.toLowerCase()));

  const needsReview = listing.status === 'approved' && role !== 'superadmin' && changed.some((k) => REVIEW_GROUPS.includes(k));

  const save = async () => {
    setConfirmReview(false);
    const body = Object.fromEntries(changed.map((k) => [k, form[k]]));
    setSaving(true);
    try {
      const res = await saveHotelListing(hotel._id, body);
      if (res.sentForReview) toast.info(res.message, { autoClose: 8000 });
      else toast.success(res.message);
      setListing(res.data);
      setForm(toForm(res.data));
      setErrors({});
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(fe);
      toast.error(errorText(err, 'Could not save your changes'));
      const first = Object.keys(fe)[0];
      if (first) document.querySelector(`[data-field="${first}"] input, [data-field="${first}"] textarea, [data-field="${first}"] select, [data-field="${first}"] button`)?.focus();
    } finally {
      setSaving(false);
    }
  };
  const onSubmit = (e) => {
    e.preventDefault();
    if (!changed.length) return;
    if (needsReview) setConfirmReview(true); else save();
  };

  const field = (name, el) => <div data-field={name}>{el}</div>;

  return (
    <div className="ps-page hl-page">
      {header}
      <StatusLine listing={listing} />
      {!canEdit && (
        <div className="ps-status ps-status--off" role="status"><span>Only the hotel owner or hotel admin can change these.</span></div>
      )}

      <NameAndLogo hotel={hotel} canEdit={canEdit} onChanged={onBrandChanged} />

      <Section id="hl-photos" icon={<Images size={18} />} title="Photos" sub="The first photo is the cover on search results and your page. Changes here save straight away.">
        <HotelPhotoManager
          hotelId={hotel._id}
          images={listing.images}
          usingStockPhoto={listing.usingStockPhoto}
          onChange={(data) => setListing((l) => ({ ...l, images: data.images, usingStockPhoto: data.usingStockPhoto }))}
          onReload={load}
          disabled={!canEdit}
        />
      </Section>

      <form onSubmit={onSubmit} noValidate className="hl-form">
        <fieldset disabled={!canEdit || saving} className="hl-fieldset">
          <Section id="hl-about" icon={<Building2 size={18} />} title="About the hotel" sub="The description and property type guests see on your page.">
            {field('description', <Textarea
              label="Description"
              rows={7}
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              error={errors.description}
              hint="What makes a stay here good: the rooms, the view, breakfast, what’s nearby."
              maxLength={4000}
              counter
              required
            />)}
            <div className="hl-grid hl-grid--2">
              {field('category', <Select label="Property type" value={form.category} onChange={(e) => set('category', e.target.value)} error={errors.category} required>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>)}
              <div className="ha-field" data-field="starRating">
                <span className="ha-field__label" id="hl-stars-label">Star rating <span aria-hidden="true">*</span></span>
                <div className="hl-stars" role="radiogroup" aria-labelledby="hl-stars-label">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={form.starRating === n}
                      aria-label={`${n} star${n === 1 ? '' : 's'}`}
                      className={`hl-star ${n <= form.starRating ? 'hl-star--on' : ''}`}
                      onClick={() => set('starRating', n)}
                    >★</button>
                  ))}
                </div>
                {errors.starRating && <span className="ha-field__error" role="alert">{errors.starRating}</span>}
              </div>
            </div>
            {listing.status === 'approved' && role !== 'superadmin' && (
              <p className="ps-note">Changing the property type or the address hides your hotel until StayHaven reviews it, usually within a day.</p>
            )}
          </Section>

          <Section id="hl-prices" icon={<BedDouble size={18} />} title="Prices" sub="The nightly price range shown on search results, in Nepali rupees. Each room’s own price is set in Rooms.">
            <div className="hl-grid hl-grid--2">
              {field('priceRange.min', <Input label="From (per night)" type="number" inputMode="numeric" min="1" value={form.priceRange.min} onChange={(e) => set('priceRange.min', e.target.value)} error={errors['priceRange.min']} required />)}
              {field('priceRange.max', <Input label="Up to (per night)" type="number" inputMode="numeric" min="1" value={form.priceRange.max} onChange={(e) => set('priceRange.max', e.target.value)} error={errors['priceRange.max']} hint="Leave empty if every room costs the same." />)}
            </div>
          </Section>

          <Section id="hl-amenities" icon={<Sparkles size={18} />} title="Amenities" sub="Tick what guests can use. Add anything that isn’t listed.">
            <div className="hl-chips" data-field="amenities">
              {COMMON_AMENITIES.map((name) => {
                const on = form.amenities.some((a) => a.toLowerCase() === name.toLowerCase());
                return (
                  <button key={name} type="button" className={`hl-chip ${on ? 'hl-chip--on' : ''}`} aria-pressed={on} onClick={() => toggleAmenity(name)}>
                    {name}
                  </button>
                );
              })}
              {customAmenities.map((name) => (
                <span key={name} className="hl-chip hl-chip--on hl-chip--custom">
                  {name}
                  <button type="button" onClick={() => toggleAmenity(name)} aria-label={`Remove ${name}`}><X size={13} aria-hidden="true" /></button>
                </span>
              ))}
            </div>
            <div className="hl-add-amenity">
              <Input
                label="Add another amenity"
                value={newAmenity}
                maxLength={40}
                onChange={(e) => setNewAmenity(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addAmenity(); } }}
                placeholder="e.g. Mountain view terrace"
              />
              <Button variant="secondary" onClick={addAmenity} disabled={!newAmenity.trim()}><Plus size={14} aria-hidden="true" />Add</Button>
            </div>
            {errors.amenities && <span className="ha-field__error" role="alert">{errors.amenities}</span>}
          </Section>

          <Section id="hl-location" icon={<MapPin size={18} />} title="Address">
            {field('location.address', <Input label="Street address" value={form.location.address} onChange={(e) => set('location.address', e.target.value)} error={errors['location.address']} autoComplete="street-address" maxLength={200} required />)}
            <div className="hl-grid hl-grid--2">
              {field('location.city', <Input label="City" value={form.location.city} onChange={(e) => set('location.city', e.target.value)} error={errors['location.city']} autoComplete="address-level2" maxLength={80} required />)}
              {field('location.country', <Input label="Country" value={form.location.country} onChange={(e) => set('location.country', e.target.value)} error={errors['location.country']} autoComplete="country-name" maxLength={80} />)}
            </div>
          </Section>

          <Section id="hl-policies" icon={<ScrollText size={18} />} title="Policies">
            <div className="hl-grid hl-grid--2">
              {field('policies.checkIn', <Input label="Check-in from" value={form.policies.checkIn} onChange={(e) => set('policies.checkIn', e.target.value)} error={errors['policies.checkIn']} placeholder="2:00 PM" maxLength={30} required />)}
              {field('policies.checkOut', <Input label="Check-out by" value={form.policies.checkOut} onChange={(e) => set('policies.checkOut', e.target.value)} error={errors['policies.checkOut']} placeholder="12:00 PM" maxLength={30} required />)}
            </div>
            {field('policies.petPolicy', <Input label="Pets" value={form.policies.petPolicy} onChange={(e) => set('policies.petPolicy', e.target.value)} error={errors['policies.petPolicy']} placeholder="Pets not allowed" maxLength={200} />)}
            {field('policies.houseRules', <Textarea label="House rules" rows={4} value={form.policies.houseRules} onChange={(e) => set('policies.houseRules', e.target.value)} error={errors['policies.houseRules']} hint="One rule per line, e.g. no smoking in rooms, quiet hours, visitors. Shown on your page and the booking confirmation." maxLength={1000} counter />)}

            <fieldset className="hl-refund">
              <legend className="hl-refund__title">Cancellation and refunds</legend>
              <div className="hl-grid hl-grid--3">
                {field('policies.refund.fullRefundHours', <Input label="Full refund if cancelled at least" type="number" inputMode="numeric" min={0} max={720} step={1} value={form.policies.refund.fullRefundHours} onChange={(e) => set('policies.refund.fullRefundHours', e.target.value)} error={errors['policies.refund.fullRefundHours']} hint="hours before check-in" required />)}
                {field('policies.refund.partRefundPercent', <Input label="Part refund" type="number" inputMode="numeric" min={0} max={100} step={1} value={form.policies.refund.partRefundPercent} onChange={(e) => set('policies.refund.partRefundPercent', e.target.value)} error={errors['policies.refund.partRefundPercent']} hint="% of what was paid; 0 for none" required />)}
                {field('policies.refund.partRefundHours', <Input label="Part refund if cancelled at least" type="number" inputMode="numeric" min={0} max={720} step={1} value={form.policies.refund.partRefundHours} onChange={(e) => set('policies.refund.partRefundHours', e.target.value)} error={errors['policies.refund.partRefundHours']} hint="hours before check-in" required />)}
              </div>
              <p className="hl-refund__preview" aria-live="polite">
                Guests see: <strong>{normalizeRule(form.policies.refund) ? describeRule(form.policies.refund) : 'Fill in all three as whole numbers, part-refund hours no more than full-refund hours.'}</strong>
              </p>
              <p className="hl-refund__note">Applies to bookings made after you save. Existing bookings keep the rule they were made under. If your hotel cancels, the guest always gets everything back.</p>
            </fieldset>
          </Section>

          <Section id="hl-contact" icon={<Phone size={18} />} title="Contact" sub="Shown to guests on your page and in booking emails.">
            <div className="hl-grid hl-grid--2">
              {field('contact.phone', <Input label="Phone" type="tel" value={form.contact.phone} onChange={(e) => set('contact.phone', e.target.value)} error={errors['contact.phone']} autoComplete="tel" maxLength={20} required />)}
              {field('contact.email', <Input label="Email" type="email" value={form.contact.email} onChange={(e) => set('contact.email', e.target.value)} error={errors['contact.email']} autoComplete="email" maxLength={120} required />)}
            </div>
            {field('contact.website', <Input label="Website" type="url" value={form.contact.website} onChange={(e) => set('contact.website', e.target.value)} error={errors['contact.website']} placeholder="https://" maxLength={200} />)}
          </Section>
        </fieldset>

        {canEdit && (
          <div className={`hl-savebar ${changed.length ? 'hl-savebar--dirty' : ''}`} role="region" aria-label="Save changes">
            <span className="hl-savebar__text" aria-live="polite">
              {changed.length ? `Unsaved changes: ${changed.length} section${changed.length === 1 ? '' : 's'}` : 'All changes saved'}
            </span>
            <div className="hl-savebar__actions">
              {changed.length > 0 && (
                <Button variant="ghost" onClick={() => { setForm(toForm(listing)); setErrors({}); }} disabled={saving}>Discard</Button>
              )}
              <Button type="submit" loading={saving} disabled={!changed.length}>Save changes</Button>
            </div>
          </div>
        )}
      </form>

      <ConfirmModal
        isOpen={confirmReview}
        onClose={() => setConfirmReview(false)}
        onConfirm={save}
        loading={saving}
        title="Send your hotel for review?"
        message="You changed the address or property type. Your hotel will be hidden from guests until StayHaven reviews the change. Your other changes go live straight away."
        variant="warning"
        confirmText="Save and send for review"
      />

      <DeleteAccountSection scope="staff" />
    </div>
  );
}
