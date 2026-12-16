// The guest register at check-in (directive of 12 Nov 2026): every person
// staying gives an official photo ID and contact details, adults sharing a
// room sign a consent form, and a child's parent or guardian is checked.
// The server has the final say; these rules let the form show what is
// missing as the desk types.

import { esc } from '../../../../shared/billing/stayBillDocument.js';

export const ID_TYPES = [
  { value: 'citizenship', label: 'Citizenship certificate' },
  { value: 'passport', label: 'Passport' },
  { value: 'national-id', label: 'National ID card' },
  { value: 'voter-id', label: 'Voter ID card' },
  { value: 'driving-licence', label: 'Driving licence' },
  { value: 'other-government', label: 'Other government photo ID' },
];
export const idTypeLabel = (value, types = ID_TYPES) => types.find((t) => t.value === value)?.label || value || '';

export const isNepali = (nationality) => /^(nepal|nepali|nepalese|np)$/i.test(String(nationality || '').trim());

let seq = 0;
/** A new row for the form. `key` is only for React; `_id` comes from the server. */
export function blankGuest(kind = 'adult', prefill = {}) {
  seq += 1;
  return {
    key: `new-${Date.now().toString(36)}-${seq}`,
    _id: null,
    kind,
    fullName: '',
    gender: '',
    dateOfBirth: '',
    nationality: 'Nepali',
    idType: '',
    idNumber: '',
    idIssuedBy: '',
    phone: '',
    email: '',
    permanentAddress: '',
    temporaryAddress: '',
    visaNumber: '',
    fnmisRecorded: false,
    consentSigned: false,
    child: kind === 'child' ? { guardianIndex: 0, relationship: 'parent', checkedBy: '', parentName: '', parentPhone: '', parentConsent: false, note: '' } : null,
    idPhoto: null,
    ...prefill,
  };
}

/** Rows from the server, ready for the form. */
export const fromServer = (guests = []) => guests.map((g) => ({ ...blankGuest(g.kind), ...g, key: g._id, child: g.child ? { ...blankGuest('child').child, ...g.child } : null }));

const filled = (v) => String(v ?? '').trim().length > 0;
const phoneOk = (v) => String(v || '').replace(/\D/g, '').length >= 7;

/** What still stops check-in, guest by guest: { complete, missing[], byGuest[] }. */
export function registrationStatus(guests = []) {
  const adults = guests.filter((g) => g.kind === 'adult');
  const missing = [];
  const byGuest = guests.map((g) => {
    const needs = [];
    if (!filled(g.fullName)) needs.push('full name');
    if (!g.idType || !filled(g.idNumber)) needs.push('photo ID type and number');
    if (!filled(g.nationality)) needs.push('nationality');
    if (!filled(g.permanentAddress)) needs.push('permanent address');
    if (g.kind === 'adult' && !phoneOk(g.phone)) needs.push('phone number');
    if (g.kind === 'adult' && adults.length >= 2 && !g.consentSigned) needs.push('signed consent form');
    if (g.kind === 'child') {
      const c = g.child || {};
      const guardian = Number.isInteger(c.guardianIndex) ? guests[c.guardianIndex] : null;
      const withGuardian = guardian?.kind === 'adult' && c.relationship && c.checkedBy;
      const parentAgreed = filled(c.parentName) && phoneOk(c.parentPhone) && c.parentConsent;
      if (!withGuardian && !parentAgreed) needs.push("parent or guardian checked, or a parent's consent by phone");
    }
    return needs;
  });
  if (!adults.length) missing.push('Add at least one adult.');
  byGuest.forEach((needs, i) => { if (needs.length) missing.push(`${guests[i].fullName || `Guest ${i + 1}`}: ${needs.join(', ')}`); });
  return { complete: missing.length === 0, missing, byGuest, adults: adults.length, children: guests.length - adults.length };
}

/** The list as the server takes it. */
export const toPayload = (guests) => guests.map((g) => ({
  _id: g._id || undefined,
  kind: g.kind,
  fullName: g.fullName,
  gender: g.gender || undefined,
  dateOfBirth: g.dateOfBirth || undefined,
  nationality: g.nationality,
  idType: g.idType || undefined,
  idNumber: g.idNumber,
  idIssuedBy: g.idIssuedBy,
  phone: g.phone,
  email: g.email,
  permanentAddress: g.permanentAddress,
  temporaryAddress: g.temporaryAddress,
  visaNumber: isNepali(g.nationality) ? '' : g.visaNumber,
  fnmisRecorded: isNepali(g.nationality) ? false : Boolean(g.fnmisRecorded),
  consentSigned: g.kind === 'adult' ? Boolean(g.consentSigned) : false,
  child: g.kind === 'child' ? {
    guardianIndex: Number.isInteger(g.child?.guardianIndex) ? g.child.guardianIndex : null,
    relationship: g.child?.relationship || '',
    checkedBy: g.child?.checkedBy || '',
    parentName: g.child?.parentName || '',
    parentPhone: g.child?.parentPhone || '',
    parentConsent: Boolean(g.child?.parentConsent),
    note: g.child?.note || '',
  } : undefined,
}));

/** Removes a row and keeps each child pointing at the same guardian. */
export function removeGuest(guests, index) {
  return guests.filter((_, i) => i !== index).map((g) => {
    if (g.kind !== 'child' || !Number.isInteger(g.child?.guardianIndex)) return g;
    const gi = g.child.guardianIndex;
    if (gi === index) return { ...g, child: { ...g.child, guardianIndex: null } };
    return gi > index ? { ...g, child: { ...g.child, guardianIndex: gi - 1 } } : g;
  });
}

const dateText = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

/**
 * The consent form adults sharing a room sign on paper (A4). Each adult's
 * details are printed; they sign by hand and the desk keeps the form with a
 * copy of each ID, then ticks "consent form signed" in the register.
 */
export function buildConsentFormHTML({ hotel = {}, booking = {}, guests = [], idTypes = ID_TYPES }) {
  const adults = guests.filter((g) => g.kind === 'adult');
  const children = guests.filter((g) => g.kind === 'child');
  const row = (label, value) => `<tr><th>${esc(label)}</th><td>${esc(value) || '<span class="blank"></span>'}</td></tr>`;
  const person = (g, i) => `
    <section class="person">
      <h3>${i + 1}. ${esc(g.fullName) || '&nbsp;'}</h3>
      <table>
        ${row('Nationality / राष्ट्रियता', g.nationality)}
        ${row('ID / परिचयपत्र', [idTypeLabel(g.idType, idTypes), g.idNumber].filter(Boolean).join(' · '))}
        ${row('Phone / फोन', g.phone)}
        ${row('Permanent address / स्थायी ठेगाना', g.permanentAddress)}
        ${row('Temporary address / अस्थायी ठेगाना', g.temporaryAddress)}
      </table>
      <div class="sign">
        <div><span class="line"></span>Signature / सही</div>
        <div><span class="line"></span>Date / मिति</div>
        <div class="thumb">Thumbprint<br>औंठाछाप</div>
      </div>
    </section>`;
  return `<!doctype html><html lang="ne"><head><meta charset="utf-8"><title>Consent form ${esc(booking.ref || '')}</title>
<style>
  @page { size: A4; margin: 16mm 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.45 "Noto Sans", "Noto Sans Devanagari", system-ui, sans-serif; color: #1a1a1a; margin: 0; }
  header { text-align: center; border-bottom: 1.5pt solid #1a1a1a; padding-bottom: 8pt; margin-bottom: 10pt; }
  header h1 { font-size: 15pt; margin: 0; }
  header h2 { font-size: 12pt; margin: 2pt 0 0; font-weight: 600; }
  header p { margin: 3pt 0 0; font-size: 9.5pt; }
  .stay { display: flex; flex-wrap: wrap; gap: 4pt 18pt; font-size: 10pt; margin-bottom: 10pt; }
  .statement { border: 1pt solid #888; padding: 8pt 10pt; margin-bottom: 12pt; }
  .statement p { margin: 0 0 5pt; }
  .statement p:last-child { margin: 0; }
  .person { break-inside: avoid; margin-bottom: 12pt; }
  .person h3 { font-size: 11.5pt; margin: 0 0 4pt; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th, td { border: 0.75pt solid #999; padding: 3pt 6pt; text-align: left; vertical-align: top; }
  th { width: 42%; font-weight: 500; background: #f3f3f3; }
  .blank { display: inline-block; min-width: 60%; }
  .sign { display: grid; grid-template-columns: 1fr 1fr 70pt; gap: 14pt; margin-top: 18pt; align-items: end; font-size: 9.5pt; }
  .line { display: block; border-bottom: 0.75pt solid #1a1a1a; height: 20pt; margin-bottom: 2pt; }
  .thumb { border: 0.75pt solid #999; height: 62pt; padding: 3pt; text-align: center; font-size: 8pt; color: #555; }
  footer { margin-top: 14pt; font-size: 9pt; color: #444; border-top: 0.75pt solid #bbb; padding-top: 6pt; }
  .desk { display: grid; grid-template-columns: 1fr 1fr; gap: 14pt; margin-top: 14pt; font-size: 9.5pt; }
  @media screen { body { max-width: 210mm; margin: 12px auto; padding: 0 12px; } }
</style></head><body>
<header>
  <h1>स्वतन्त्र सहमति पत्र</h1>
  <h2>Consent of adults sharing a room</h2>
  <p>${esc(hotel.name || '')}${hotel.address ? ` · ${esc(hotel.address)}` : ''}</p>
</header>
<div class="stay">
  <span><strong>Room / कोठा:</strong> ${esc(booking.roomNumber || '')}</span>
  <span><strong>Booking:</strong> ${esc(booking.ref || '')}</span>
  <span><strong>Arrival / आगमन:</strong> ${esc(dateText(booking.checkIn))}</span>
  <span><strong>Departure / प्रस्थान:</strong> ${esc(dateText(booking.checkOut))}</span>
  ${children.length ? `<span><strong>Children / बालबालिका:</strong> ${esc(children.map((c) => c.fullName).filter(Boolean).join(', '))}</span>` : ''}
</div>
<div class="statement">
  <p>हामी तल सही गर्ने व्यक्तिहरू आफ्नो स्वतन्त्र इच्छा र सहमतिले यस होटलको एउटै कोठामा बस्न सहमत छौं। हाम्रो परिचयपत्रको प्रतिलिपि यसैसाथ संलग्न छ।</p>
  <p>We, the undersigned adults, agree of our own free will to stay together in the same room at this hotel. A copy of each of our identity documents is attached to this form.</p>
</div>
${adults.map(person).join('')}
<div class="desk">
  <div><span class="line"></span>Received by (desk) / बुझिलिनेको सही</div>
  <div><span class="line"></span>Date and time / मिति र समय</div>
</div>
<footer>Keep this form with a copy of each guest's ID, stored securely and privately. Then tick “consent form signed” for each adult in the guest register.</footer>
</body></html>`;
}

/** Opens the consent form in a new window and prints it. Returns false if pop-ups are blocked. */
export function printConsentForm(args) {
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (!win) return false;
  win.document.open();
  win.document.write(buildConsentFormHTML(args));
  win.document.close();
  win.focus();
  setTimeout(() => { try { win.print(); } catch { /* the window was closed */ } }, 300);
  return true;
}

/** Saves a downloaded file. */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
