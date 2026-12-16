import test from 'node:test';
import assert from 'node:assert/strict';
import { blankGuest, registrationStatus, toPayload, removeGuest, buildConsentFormHTML } from '../src/features/staff/reception/registration/guestRegister.js';

const adult = (fullName, extra = {}) => ({ ...blankGuest('adult'), fullName, idType: 'citizenship', idNumber: '27-01-75', phone: '9812345678', permanentAddress: 'Pokhara-8', ...extra });

test('the form shows what check-in still needs', () => {
  assert.equal(registrationStatus([adult('Ram')]).complete, true);
  assert.equal(registrationStatus([]).complete, false);
  const pair = registrationStatus([adult('Ram'), adult('Sita')]);
  assert.match(pair.missing[0], /consent/);
  assert.equal(registrationStatus([adult('Ram', { consentSigned: true }), adult('Sita', { consentSigned: true })]).complete, true);
  const child = { ...blankGuest('child'), fullName: 'Asha', idType: 'other-government', idNumber: 'B-123', permanentAddress: 'Pokhara-8' };
  assert.equal(registrationStatus([adult('Ram'), child]).complete, false, 'how the parent was checked is needed');
  assert.equal(registrationStatus([adult('Ram'), { ...child, child: { ...child.child, checkedBy: 'document' } }]).complete, true);
});

test('payload and removing a guest keep children with their guardian', () => {
  const child = { ...blankGuest('child'), fullName: 'Asha', child: { ...blankGuest('child').child, guardianIndex: 1 } };
  const list = removeGuest([adult('Ram'), adult('Sita'), child], 0);
  assert.equal(list[1].child.guardianIndex, 0);
  assert.equal(removeGuest([adult('Ram'), { ...child, child: { ...child.child, guardianIndex: 0 } }], 0)[0].child.guardianIndex, null, 'their guardian left');
  const body = toPayload([adult('John', { nationality: 'Nepali', visaNumber: 'V1', fnmisRecorded: true })])[0];
  assert.equal(body.visaNumber, '', 'no visa for Nepali guests');
  assert.equal(body.fnmisRecorded, false);
  assert.equal('key' in body, false);
});

test('consent form lists each adult and escapes their details', () => {
  const html = buildConsentFormHTML({ hotel: { name: 'Hotel <Test>' }, booking: { roomNumber: '101', ref: 'SH-1' }, guests: [adult('Ram <b>'), adult('Sita')] });
  assert.match(html, /सहमति पत्र/);
  assert.match(html, /Ram &lt;b&gt;/);
  assert.match(html, /Hotel &lt;Test&gt;/);
  assert.equal((html.match(/class="person"/g) || []).length, 2);
});
