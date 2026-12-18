import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStayBillHTML, bsText, copyLabel, amount } from '../src/shared/billing/stayBillDocument.js';

test('credit note links the original and omits payment instructions', () => {
  const page = buildStayBillHTML({ ...invoice, kind: 'credit-note', title: 'CREDIT NOTE',
    number: 'CN-001', originalNumber: invoice.number, originalDate: invoice.issuedDateBs,
    status: 'cancelled', cancelReason: 'Fix <address>' });
  assert.match(page, /Credit note no\./);
  assert.ok(page.includes(invoice.number));
  assert.match(page, /Fix &lt;address&gt;/);
  assert.doesNotMatch(page, /Balance due|CANCELLED|Room to be paid/);
});

const invoice = {
  kind: 'tax-invoice',
  title: 'TAX INVOICE',
  number: 'THM-2083/84-0007',
  fiscalYear: '2083/84',
  issuedAt: '2026-12-15T05:00:00Z',
  issuedDateBs: '2083-08-29',
  issuedByName: 'Rita',
  seller: { name: 'Thamel Garden Hotel', legalName: 'Thamel Stays Pvt. Ltd.', address: 'Chaksibari Marg, Thamel, Kathmandu', pan: '601234567', phone: '014111111', email: 'h@thamel.test' },
  buyer: { name: '<img src=x onerror=alert(1)>', address: 'Lakeside, Pokhara', pan: '300400500' },
  stay: { bookingRef: 'BK-1', roomNumber: '', roomType: 'Deluxe King', checkIn: '2026-12-13T08:00:00Z', checkOut: '2026-12-15T06:00:00Z', nights: 2 },
  lines: [
    { kind: 'room', description: 'Accommodation: Deluxe King', quantity: 2, unit: 'nights', rate: 5500, amount: 11000 },
    { kind: 'roomService', description: 'Room service: Chicken Momo', quantity: 2, unit: 'item', rate: 300, amount: 600 },
    { kind: 'serviceCharge', description: 'Service charge 10% on room service', quantity: 1, unit: '', rate: 60, amount: 60 },
  ],
  discounts: [],
  vat: [{ rate: 13, taxable: 11660, vat: 1515.8 }],
  totals: { gross: 11660, discount: 0, taxable: 11660, nonTaxable: 0, vat: 1515.8, total: 13175.8, inWords: 'Rupees Thirteen Thousand One Hundred Seventy Five and Eighty Paisa Only' },
  payments: [{ method: 'Cash', amount: 5000 }, { method: 'Card', amount: 8175.8 }],
  paid: 13175.8,
  balance: 0,
  status: 'issued',
};

test('the tax invoice shows what Rule 17 asks for', () => {
  const html = buildStayBillHTML({ ...invoice, copy: 0 });
  for (const text of ['TAX INVOICE', 'कर बीजक', 'THM-2083/84-0007', '29 Mangsir 2083', 'PAN 601234567', 'Thamel Stays Pvt. Ltd.',
    'Chaksibari Marg, Thamel, Kathmandu', 'PAN 300400500', 'Lakeside, Pokhara', 'VAT 13%', '1,515.80', '13,175.80', 'Rupees Thirteen Thousand',
    'Room to be assigned', 'Cash Rs 5,000.00, Card Rs 8,175.80', 'Issued by Rita']) {
    assert.ok(html.includes(text), `missing: ${text}`);
  }
  assert.ok(!html.includes('Copy of Original'), 'the first print is the original');
  assert.ok(!html.includes('<img src=x'), 'names are escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('reprints are copies, cancelled invoices say so, the folio is not a tax invoice', () => {
  assert.ok(buildStayBillHTML({ ...invoice, copy: 2 }).includes('Copy of Original – 2'));
  const cancelled = buildStayBillHTML({ ...invoice, status: 'cancelled', cancelReason: 'Wrong PAN', cancelledAt: '2026-12-15T06:00:00Z', copy: 1 });
  assert.ok(cancelled.includes('CANCELLED') && cancelled.includes('Wrong PAN'));
  const folio = buildStayBillHTML({ ...invoice, kind: 'folio', number: undefined, printedAt: '2026-12-14T05:00:00Z', balance: 1200 });
  assert.ok(folio.includes('GUEST FOLIO'));
  assert.ok(folio.includes('Not a tax invoice'));
  assert.ok(!folio.includes('कर बीजक'));
  assert.ok(folio.includes('Balance due'));
  const plain = buildStayBillHTML({ ...invoice, title: 'INVOICE', vat: [], totals: { ...invoice.totals, vat: 0 } });
  assert.ok(plain.includes('>INVOICE<') && plain.includes('बीजक') && !plain.includes('कर बीजक'));
});

test('restaurant invoices show the receipt without a room placeholder', () => {
  const html = buildStayBillHTML({ ...invoice, stay: undefined, receiptNumber: 456 });
  assert.match(html, /Receipt #456/);
  assert.doesNotMatch(html, /Room to be assigned/);
});

test('helpers', () => {
  assert.equal(bsText('2083-08-29'), '29 Mangsir 2083');
  assert.equal(bsText('2083-04-01'), '1 Shrawan 2083');
  assert.equal(bsText('bad'), '');
  assert.equal(copyLabel(0), '');
  assert.equal(copyLabel(3), 'Copy of Original – 3');
  assert.equal(amount(112430.5), '1,12,430.50');
});
