import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Baby, Camera, CheckCircle2, Eye, Trash2, UserPlus, AlertCircle, X } from 'lucide-react';
import { uploadGuestIdPhoto, getGuestIdPhoto, deleteGuestIdPhoto } from '../../../../core/api/services/reception.service';
import { ID_TYPES, blankGuest, isNepali, registrationStatus, removeGuest } from './guestRegister';

// The people staying in one room, as a controlled form. Used at check-in, in
// the walk-in form (draft: nothing is saved until check-in) and from a
// reservation. ID photos can be added once a guest is saved.

const errText = (err, fallback) => err?.response?.data?.message || fallback;

const Field = ({ label, required, hint, children, wide }) => (
  <label className={`gr-field${wide ? ' gr-wide' : ''}`}>
    <span className="gr-label">{label}{required && <span className="gr-req" aria-hidden> *</span>}</span>
    {children}
    {hint && <span className="gr-hint">{hint}</span>}
  </label>
);

/** Add, view or remove the photo of one saved guest's ID. */
function IdPhoto({ guest, disabled, onChanged }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  if (!guest._id) return <p className="gr-hint gr-photo-note">You can add a photo of the ID once the register is saved.</p>;

  const pick = async (file) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast.error('Choose a JPEG, PNG or WebP photo.'); return; }
    if (file.size > 6 * 1024 * 1024) { toast.error('That photo is larger than 6 MB. Take it again at a lower size.'); return; }
    setBusy(true);
    try {
      const res = await uploadGuestIdPhoto(guest._id, file);
      setPreview('');
      onChanged({ uploadedAt: res.data?.uploadedAt || new Date().toISOString() });
      toast.success('ID photo saved');
    } catch (err) {
      toast.error(errText(err, 'The ID photo could not be saved.'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const view = async () => {
    setBusy(true);
    try {
      setPreview(URL.createObjectURL(await getGuestIdPhoto(guest._id)));
    } catch (err) {
      toast.error(errText(err, 'The ID photo could not be opened.'));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await deleteGuestIdPhoto(guest._id);
      setPreview('');
      onChanged(null);
    } catch (err) {
      toast.error(errText(err, 'The ID photo could not be removed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gr-photo">
      <span className="gr-label">Photo of the ID (optional)</span>
      <div className="gr-photo-actions">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="gr-sr" tabIndex={-1}
          onChange={(e) => pick(e.target.files?.[0])} aria-hidden />
        <button type="button" className="gr-btn gr-btn-soft" disabled={disabled || busy} onClick={() => input.current?.click()}>
          <Camera size={16} aria-hidden /> {guest.idPhoto ? 'Replace photo' : 'Add photo'}
        </button>
        {guest.idPhoto && (
          <>
            <button type="button" className="gr-btn gr-btn-ghost" disabled={busy} onClick={preview ? () => setPreview('') : view}>
              {preview ? <X size={16} aria-hidden /> : <Eye size={16} aria-hidden />} {preview ? 'Hide' : 'View'}
            </button>
            <button type="button" className="gr-btn gr-btn-ghost gr-danger" disabled={disabled || busy} onClick={remove}>
              <Trash2 size={16} aria-hidden /> Remove
            </button>
          </>
        )}
      </div>
      {preview && <img className="gr-photo-preview" src={preview} alt={`ID of ${guest.fullName}`} />}
    </div>
  );
}

export default function GuestListEditor({ guests, onChange, idTypes = ID_TYPES, disabled = false, draft = false, roomLimit = null }) {
  const status = registrationStatus(guests);
  const adults = guests.map((g, i) => ({ g, i })).filter(({ g }) => g.kind === 'adult');
  const sharing = adults.length >= 2;

  const update = (index, patch) => onChange(guests.map((g, i) => (i === index ? { ...g, ...patch } : g)));
  const updateChild = (index, patch) => onChange(guests.map((g, i) => (i === index ? { ...g, child: { ...g.child, ...patch } } : g)));
  const add = (kind) => {
    const lead = guests.find((g) => g.kind === 'adult');
    // A child usually shares the lead guest's address.
    onChange([...guests, blankGuest(kind, kind === 'child' && lead ? { nationality: lead.nationality, permanentAddress: lead.permanentAddress, temporaryAddress: lead.temporaryAddress } : {})]);
  };
  const full = roomLimit && guests.length >= roomLimit;

  return (
    <div className="gr-editor">
      <ol className="gr-guests">
        {guests.map((g, i) => {
          const needs = status.byGuest[i];
          const kindNo = guests.slice(0, i + 1).filter((x) => x.kind === g.kind).length;
          const foreign = g.nationality && !isNepali(g.nationality);
          const viaPhone = g.kind === 'child' && g.child && !Number.isInteger(g.child.guardianIndex);
          return (
            <li key={g.key || g._id || i} className="gr-guest">
              <fieldset disabled={disabled}>
                <legend className="gr-guest-head">
                  <span className="gr-guest-title">
                    {g.kind === 'child' ? <Baby size={16} aria-hidden /> : null}
                    {g.kind === 'child' ? `Child ${kindNo}` : `Adult ${kindNo}`}{g.fullName ? `: ${g.fullName}` : ''}
                  </span>
                  {needs.length === 0
                    ? <span className="gr-chip gr-chip-ok"><CheckCircle2 size={14} aria-hidden /> Complete</span>
                    : <span className="gr-chip gr-chip-todo"><AlertCircle size={14} aria-hidden /> {needs.length} to add</span>}
                </legend>

                <div className="gr-grid">
                  <Field label="Full name" required wide>
                    <input value={g.fullName} onChange={(e) => update(i, { fullName: e.target.value })} autoComplete="off" maxLength={120} />
                  </Field>
                  <Field label="Nationality" required>
                    <input value={g.nationality} onChange={(e) => update(i, { nationality: e.target.value })} list="gr-nationalities" maxLength={60} />
                  </Field>
                  <Field label="Date of birth" hint={g.kind === 'child' ? undefined : 'Optional'}>
                    <input type="date" value={g.dateOfBirth || ''} max={new Date().toISOString().slice(0, 10)} onChange={(e) => update(i, { dateOfBirth: e.target.value })} />
                  </Field>
                  <Field label="Photo ID" required>
                    <select value={g.idType} onChange={(e) => update(i, { idType: e.target.value })}>
                      <option value="">Choose the ID shown</option>
                      {idTypes.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  </Field>
                  <Field label="ID number" required>
                    <input value={g.idNumber} onChange={(e) => update(i, { idNumber: e.target.value })} autoComplete="off" maxLength={40} />
                  </Field>
                  <Field label={g.kind === 'adult' ? 'Phone' : 'Phone (if any)'} required={g.kind === 'adult'}>
                    <input type="tel" inputMode="tel" value={g.phone} onChange={(e) => update(i, { phone: e.target.value })} maxLength={20} />
                  </Field>
                  <Field label="Email (optional)">
                    <input type="email" value={g.email} onChange={(e) => update(i, { email: e.target.value })} maxLength={120} />
                  </Field>
                  <Field label="Permanent address" required wide>
                    <input value={g.permanentAddress} onChange={(e) => update(i, { permanentAddress: e.target.value })} maxLength={300} placeholder="Municipality-ward, district (or city, country)" />
                  </Field>
                  <Field label="Temporary address (optional)" wide>
                    <input value={g.temporaryAddress} onChange={(e) => update(i, { temporaryAddress: e.target.value })} maxLength={300} />
                  </Field>
                  {foreign && (
                    <>
                      <Field label="Visa number (optional)">
                        <input value={g.visaNumber} onChange={(e) => update(i, { visaNumber: e.target.value })} maxLength={40} />
                      </Field>
                      <label className="gr-check gr-check-field">
                        <input type="checkbox" checked={Boolean(g.fnmisRecorded)} onChange={(e) => update(i, { fnmisRecorded: e.target.checked })} />
                        <span>Entered in FNMIS (foreign nationals system)</span>
                      </label>
                    </>
                  )}
                </div>

                {g.kind === 'adult' && sharing && (
                  <label className="gr-check gr-consent">
                    <input type="checkbox" checked={Boolean(g.consentSigned)} onChange={(e) => update(i, { consentSigned: e.target.checked })} />
                    <span>Signed the consent form for sharing the room, with a copy of their ID kept</span>
                  </label>
                )}

                {g.kind === 'child' && g.child && (
                  <div className="gr-child" role="group" aria-label={`Who ${g.fullName || 'this child'} is with`}>
                    <div className="gr-segment">
                      <label className={`gr-segment-option${!viaPhone ? ' on' : ''}`}>
                        <input type="radio" name={`gr-with-${g.key || i}`} checked={!viaPhone} onChange={() => updateChild(i, { guardianIndex: adults[0]?.i ?? 0 })} />
                        With a parent or guardian here
                      </label>
                      <label className={`gr-segment-option${viaPhone ? ' on' : ''}`}>
                        <input type="radio" name={`gr-with-${g.key || i}`} checked={viaPhone} onChange={() => updateChild(i, { guardianIndex: null })} />
                        Parent agreed by phone
                      </label>
                    </div>
                    {!viaPhone ? (
                      <div className="gr-grid">
                        <Field label="Parent or guardian" required>
                          <select value={g.child.guardianIndex ?? ''} onChange={(e) => updateChild(i, { guardianIndex: Number(e.target.value) })}>
                            {adults.map(({ g: a, i: ai }) => <option key={ai} value={ai}>{a.fullName || `Adult ${adults.findIndex((x) => x.i === ai) + 1}`}</option>)}
                          </select>
                        </Field>
                        <Field label="They are the child's" required>
                          <select value={g.child.relationship} onChange={(e) => updateChild(i, { relationship: e.target.value })}>
                            <option value="">Choose</option>
                            <option value="parent">Parent</option>
                            <option value="guardian">Guardian</option>
                          </select>
                        </Field>
                        <Field label="Checked by" required wide hint="If anything seems wrong, don't check them in: inform the police.">
                          <select value={g.child.checkedBy} onChange={(e) => updateChild(i, { checkedBy: e.target.value })}>
                            <option value="">How was the relationship checked?</option>
                            <option value="document">A document showing the relationship</option>
                            <option value="other">Another reliable way (say how below)</option>
                          </select>
                        </Field>
                      </div>
                    ) : (
                      <div className="gr-grid">
                        <Field label="Parent's name" required>
                          <input value={g.child.parentName} onChange={(e) => updateChild(i, { parentName: e.target.value })} maxLength={120} />
                        </Field>
                        <Field label="Parent's phone" required>
                          <input type="tel" inputMode="tel" value={g.child.parentPhone} onChange={(e) => updateChild(i, { parentPhone: e.target.value })} maxLength={20} />
                        </Field>
                        <label className="gr-check gr-check-field gr-wide">
                          <input type="checkbox" checked={Boolean(g.child.parentConsent)} onChange={(e) => updateChild(i, { parentConsent: e.target.checked })} />
                          <span>I phoned the parent and they agreed. Without their agreement, inform the police.</span>
                        </label>
                      </div>
                    )}
                    <Field label="Note (optional)" wide>
                      <input value={g.child.note} onChange={(e) => updateChild(i, { note: e.target.value })} maxLength={300} />
                    </Field>
                  </div>
                )}

                {!draft && <IdPhoto guest={g} disabled={disabled} onChanged={(idPhoto) => update(i, { idPhoto })} />}

                {needs.length > 0 && <p className="gr-needs">Still needed: {needs.join(', ')}.</p>}

                {guests.length > 1 && (
                  <button type="button" className="gr-btn gr-btn-ghost gr-danger gr-remove" onClick={() => onChange(removeGuest(guests, i))}>
                    <Trash2 size={16} aria-hidden /> Remove {g.fullName || 'this guest'}
                  </button>
                )}
              </fieldset>
            </li>
          );
        })}
      </ol>

      <datalist id="gr-nationalities">
        {['Nepali', 'Indian', 'Chinese', 'American', 'British', 'German', 'French', 'Australian', 'Japanese', 'Korean', 'Bangladeshi', 'Sri Lankan'].map((n) => <option key={n} value={n} />)}
      </datalist>

      <div className="gr-add">
        <button type="button" className="gr-btn gr-btn-soft" disabled={disabled || full} onClick={() => add('adult')}><UserPlus size={16} aria-hidden /> Add adult</button>
        <button type="button" className="gr-btn gr-btn-soft" disabled={disabled || full || !adults.length} onClick={() => add('child')}><Baby size={16} aria-hidden /> Add child</button>
        {full && <span className="gr-hint">This room takes up to {roomLimit} guests.</span>}
      </div>
    </div>
  );
}
