import test from 'node:test';
import assert from 'node:assert/strict';
import { adDayToBs, bsToAdDay, toBs, fiscalYearOf, formatBs, bsLabel, bsMonthRange, daysInBsMonth } from '../utils/nepaliCalendar.js';
import { amountInWords } from '../utils/amountInWords.js';
import { parseTaxDetails, parseBillTo, cleanPan, salesBookCsv } from '../services/taxInvoice.js';

// Dates checked against published Nepali calendars (Hamro Patro and others).
const PUBLISHED = [
  ['2023-04-14', '2080-01-01'],
  ['2023-07-17', '2080-04-01'],
  ['2024-04-13', '2081-01-01'],
  ['2024-07-16', '2081-04-01'],
  ['2025-04-14', '2082-01-01'],
  ['2025-06-15', '2082-03-01'],
  ['2025-07-17', '2082-04-01'],
  ['2026-04-14', '2083-01-01'],
  ['2026-05-29', '2083-02-15'], // Republic Day, 15 Jestha
  ['2026-06-15', '2083-03-01'],
  ['2026-07-16', '2083-03-32'], // last day of fiscal year 2082/83
  ['2026-07-17', '2083-04-01'], // first day of fiscal year 2083/84
  ['2026-08-11', '2083-04-26'],
  ['2026-08-17', '2083-05-01'],
  ['2026-12-15', '2083-08-29'],
  ['2026-12-16', '2083-09-01'],
  ['2026-12-24', '2083-09-09'],
  ['2027-04-14', '2084-01-01'],
  ['2027-07-17', '2084-04-01'],
];

const day = (iso) => { const [year, month, d] = iso.split('-').map(Number); return { year, month, day: d }; };

test('AD to BS and back match the published calendar', () => {
  for (const [ad, bs] of PUBLISHED) {
    assert.equal(formatBs(adDayToBs(day(ad))), bs, `${ad} should be ${bs}`);
    const [y, m, d] = bs.split('-').map(Number);
    const back = bsToAdDay(y, m, d);
    assert.equal(`${back.year}-${String(back.month).padStart(2, '0')}-${String(back.day).padStart(2, '0')}`, ad);
  }
});

test('every day from 2080 to the end of the table converts both ways', () => {
  let t = Date.UTC(2023, 3, 14);
  let prev = null;
  for (let i = 0; i < 365 * 11; i += 1, t += 86400000) {
    const d = new Date(t);
    const ad = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    const bs = adDayToBs(ad);
    assert.deepEqual(bsToAdDay(bs.year, bs.month, bs.day), ad);
    if (prev) {
      const next = prev.day < daysInBsMonth(prev.year, prev.month)
        ? { ...prev, day: prev.day + 1 }
        : prev.month < 12 ? { year: prev.year, month: prev.month + 1, day: 1 } : { year: prev.year + 1, month: 1, day: 1 };
      assert.deepEqual(bs, next, `day after ${formatBs(prev)}`);
    }
    prev = bs;
  }
});

test('the BS day follows Nepal time, not UTC', () => {
  // 18:14 UTC on 16 July 2026 is 23:59 in Kathmandu (last day of Asar);
  // 18:15 UTC is midnight, 1 Shrawan.
  assert.equal(formatBs(toBs(new Date('2026-07-16T18:14:00Z'))), '2083-03-32');
  assert.equal(formatBs(toBs(new Date('2026-07-16T18:15:00Z'))), '2083-04-01');
});

test('the fiscal year runs from 1 Shrawan to the end of Asar', () => {
  assert.equal(fiscalYearOf(adDayToBs(day('2026-07-16'))).label, '2082/83');
  assert.equal(fiscalYearOf(adDayToBs(day('2026-07-17'))).label, '2083/84');
  assert.equal(fiscalYearOf(adDayToBs(day('2026-12-15'))).label, '2083/84');
  assert.equal(fiscalYearOf(adDayToBs(day('2027-04-14'))).label, '2083/84');
  assert.equal(fiscalYearOf(adDayToBs(day('2027-07-17'))).label, '2084/85');
  assert.equal(fiscalYearOf({ year: 2099, month: 4, day: 1 }).label, '2099/00');
  assert.equal(bsLabel({ year: 2083, month: 8, day: 29 }), '29 Mangsir 2083');
});

test('a BS month covers the right instants in Nepal time', () => {
  const { from, to } = bsMonthRange(2083, 8);
  assert.equal(from.toISOString(), '2026-11-16T18:15:00.000Z'); // 1 Mangsir 00:00 NPT
  assert.equal(to.toISOString(), '2026-12-15T18:15:00.000Z'); // 1 Poush 00:00 NPT
  const chaitra = bsMonthRange(2083, 12);
  assert.equal(chaitra.to.toISOString(), '2027-04-13T18:15:00.000Z'); // 1 Baisakh 2084
});

test('dates outside the table say so instead of guessing', () => {
  assert.throws(() => adDayToBs(day('2023-04-13')), /before 1 Baisakh 2080/);
  assert.throws(() => adDayToBs(day('2034-05-01')), /table ends with 2090/);
  assert.throws(() => bsToAdDay(2083, 8, 30), /Mangsir 2083 has 29 days/);
});

test('amounts in words use lakh and crore', () => {
  assert.equal(amountInWords(0), 'Rupees Zero Only');
  assert.equal(amountInWords(12430), 'Rupees Twelve Thousand Four Hundred Thirty Only');
  assert.equal(amountInWords(696.08), 'Rupees Six Hundred Ninety Six and Eight Paisa Only');
  assert.equal(amountInWords(112430.5), 'Rupees One Lakh Twelve Thousand Four Hundred Thirty and Fifty Paisa Only');
  assert.equal(amountInWords(25000000), 'Rupees Two Crore Fifty Lakh Only');
  assert.equal(amountInWords(1000001), 'Rupees Ten Lakh One Only');
  assert.equal(amountInWords(0.1 + 0.2), 'Rupees Zero and Thirty Paisa Only');
});

test('PAN and bill-to details are checked', () => {
  assert.equal(cleanPan('PAN-601234567'), '601234567');
  assert.equal(cleanPan('601 234 567'), '601234567');
  assert.deepEqual(parseTaxDetails({ legalName: ' Thamel  Stays Pvt. Ltd. ', pan: '601-234-567', address: 'Thamel, Kathmandu', prefix: 'thm1' }).details,
    { legalName: 'Thamel Stays Pvt. Ltd.', pan: '601234567', address: 'Thamel, Kathmandu', prefix: 'THM1' });
  assert.match(parseTaxDetails({ legalName: 'X', pan: '12345', address: 'Y' }).error, /9 digits/);
  assert.match(parseTaxDetails({ legalName: 'X', pan: '123456789', address: 'Y', prefix: 'TH-1' }).error, /letters and numbers/);
  assert.match(parseTaxDetails({ pan: '123456789', address: 'Y' }).error, /registered business name/);
  assert.deepEqual(parseBillTo({ name: 'Himal Traders', pan: '300 400 500', address: 'Pokhara' }).billTo, { name: 'Himal Traders', address: 'Pokhara', pan: '300400500' });
  assert.match(parseBillTo({ name: 'Himal Traders', pan: '3004' }).error, /9 digits/);
  assert.match(parseBillTo({ pan: '300400500' }).error, /name the invoice is made out to/);
  assert.deepEqual(parseBillTo({}).billTo, { name: '', address: '', pan: '' });
});

test('the sales book lists cancelled invoices with no sales and guards against spreadsheet formulas', () => {
  const csv = salesBookCsv([
    { issuedDateBs: '2083-08-29', issuedAt: new Date('2026-12-15T05:00:00Z'), number: '2083/84-0001', buyer: { name: '=HYPERLINK("x")', pan: '' }, totals: { total: 12430, nonTaxable: 0, taxable: 11000, vat: 1430 }, status: 'issued' },
    { issuedDateBs: '2083-08-29', issuedAt: new Date('2026-12-15T06:00:00Z'), number: '2083/84-0002', buyer: { name: 'Himal Traders', pan: '300400500' }, totals: { total: 500, nonTaxable: 0, taxable: 442.48, vat: 57.52 }, status: 'cancelled', cancelReason: 'Wrong PAN' },
  ]).split('\r\n');
  assert.equal(csv[0], 'Date (BS),Date (AD),Invoice no.,Buyer name,Buyer PAN,Total sales,Non-taxable sales,Taxable sales,VAT,Status,Note');
  assert.equal(csv[1], `2083-08-29,2026-12-15,2083/84-0001,"'=HYPERLINK(""x"")",,12430.00,0.00,11000.00,1430.00,Issued,`);
  assert.equal(csv[2], '2083-08-29,2026-12-15,2083/84-0002,Himal Traders,300400500,0.00,0.00,0.00,0.00,Cancelled,Cancelled: Wrong PAN');
});
