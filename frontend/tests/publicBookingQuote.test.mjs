import test from 'node:test';
import assert from 'node:assert/strict';
import { quoteStay, nightsBetween, cancellationNote, formatRs, toLocalISODate } from '../src/features/public/hotels/lib/money.js';
import { bookingQuote } from '../../backend/utils/paymentMoney.js';

// The booking sidebar previews the price the server will charge. These two must never drift apart.
test('client quote equals the server bookingQuote for many prices and stay lengths', () => {
  const prices = [1, 99, 500, 999.5, 1000, 1234.56, 1999.99, 4500, 5000, 7777, 12500.5, 99999];
  for (const rate of [13, 0, 10, 12.5]) {
    for (const price of prices) {
      for (let nights = 1; nights <= 30; nights += 1) {
        const server = bookingQuote(price, nights, rate);
        const client = quoteStay(price, nights, rate);
        assert.equal(client.taxKnown, true);
        assert.equal(client.total, server.totalPaisa / 100, `total ${price} x ${nights} @ ${rate}%`);
        assert.equal(client.subtotal, server.subtotalPaisa / 100, `subtotal ${price} x ${nights} @ ${rate}%`);
        assert.equal(client.taxes, server.taxPaisa / 100, `tax ${price} x ${nights} @ ${rate}%`);
      }
    }
  }
});

// A member's discount comes off the room price before VAT, and the preview must equal the charge.
test('client quote equals the server bookingQuote with a member discount', () => {
  const prices = [1, 99, 500, 999.5, 1234.56, 4500, 7777, 12500.5];
  for (const discount of [5, 10, 15, 12.5]) {
    for (const price of prices) {
      for (let nights = 1; nights <= 14; nights += 1) {
        const server = bookingQuote(price, nights, 13, discount);
        const client = quoteStay(price, nights, 13, discount);
        assert.equal(client.total, server.totalPaisa / 100, `total ${price} x ${nights} - ${discount}%`);
        assert.equal(client.subtotal, server.subtotalPaisa / 100, `subtotal ${price} x ${nights} - ${discount}%`);
        assert.equal(client.taxes, server.taxPaisa / 100, `tax ${price} x ${nights} - ${discount}%`);
        assert.equal(client.discount, (server.discountPaisa || 0) / 100, `discount ${price} x ${nights} - ${discount}%`);
      }
    }
  }
});

test('a member discount that is missing, zero or out of range changes nothing', () => {
  const plain = quoteStay(2500, 2, 13);
  for (const bad of [undefined, null, 0, -5, 80, NaN, 'abc']) {
    assert.equal(quoteStay(2500, 2, 13, bad).total, plain.total, `discount ${String(bad)}`);
    assert.equal(quoteStay(2500, 2, 13, bad).discount, 0);
  }
  const member = quoteStay(2500, 2, 13, 10);
  assert.deepEqual([member.listPrice, member.discount, member.subtotal, member.taxes, member.total], [5000, 500, 4500, 585, 5085]);
});

test('without the hotel\'s VAT rate the preview shows the room subtotal only, never a guessed tax', () => {
  const quote = quoteStay(2500, 2, undefined);
  assert.equal(quote.taxKnown, false);
  assert.equal(quote.taxes, 0);
  assert.equal(quote.total, 5000);
});

test('nights are whole calendar nights and invalid ranges are zero', () => {
  assert.equal(nightsBetween('2030-01-01', '2030-01-04'), 3);
  assert.equal(nightsBetween('2030-01-01', '2030-01-01'), 0);
  assert.equal(nightsBetween('2030-01-04', '2030-01-01'), 0);
  assert.equal(nightsBetween('', '2030-01-01'), 0);
  assert.equal(nightsBetween('2030-02-28', '2030-03-01'), 1);
  assert.equal(nightsBetween('2030-01-01T12:00:00Z', '2030-01-03T12:00:00.001Z'), 2);
  assert.equal(nightsBetween('2030-01-01T18:14:59Z', '2030-01-02T18:15:00Z'), 2);
  assert.equal(nightsBetween('2030-01-01T06:00:00Z', '2030-01-01T07:00:00Z'), 1);
  assert.deepEqual(quoteStay(5000, 0, 13), { nights: 0, listPrice: 0, discount: 0, discountPercent: 0, subtotal: 0, taxes: 0, total: 0, taxRate: 13, taxKnown: true });
});

test('cancellation wording follows the server refund tiers (48h full, 24-48h half, none inside 24h)', () => {
  const now = new Date('2030-06-01T00:00:00Z');
  assert.match(cancellationNote('2030-06-10', now), /^Free cancellation until Jun 8, 2030/);
  assert.match(cancellationNote('2030-06-02T12:00:00Z', now), /50% refund/);
  assert.match(cancellationNote('2030-06-01T10:00:00Z', now), /Not refundable/);
});

test('money and local dates format as the site contract says', () => {
  assert.equal(formatRs(1234), 'Rs. 1,234');
  assert.equal(formatRs(1234.5), 'Rs. 1,234.5');
  assert.equal(formatRs('abc'), 'Rs. 0');
  assert.equal(toLocalISODate(new Date(2030, 0, 5)), '2030-01-05');
});

test('cancellation note and wording follow the hotel own rule', async () => {
  const { describeRule } = await import('../src/shared/utils/cancellationRule.js');
  const server = await import('../../backend/utils/cancellationPolicy.js');
  const now = new Date('2030-06-01T00:00:00Z');
  const rule = { fullRefundHours: 72, partRefundHours: 24, partRefundPercent: 30 };
  assert.match(cancellationNote('2030-06-10', now, rule), /^Free cancellation until Jun 7, 2030/);
  assert.match(cancellationNote('2030-06-03T12:00:00Z', now, rule), /^30% refund if cancelled now \(24-72 hours/);
  const strict = { fullRefundHours: 24, partRefundHours: 24, partRefundPercent: 0 };
  assert.equal(cancellationNote('2030-06-01T12:00:00Z', now, strict), 'Not refundable inside 24 hours of check-in');
  assert.equal(cancellationNote('', now, { fullRefundHours: '', partRefundHours: 1, partRefundPercent: 1 }), 'Free cancellation up to 48 hours before check-in');
  for (const r of [rule, strict, { fullRefundHours: 0, partRefundHours: 0, partRefundPercent: 0 }, { fullRefundHours: 48, partRefundHours: 0, partRefundPercent: 25 }, { fullRefundHours: 48, partRefundHours: 24, partRefundPercent: 100 }]) {
    assert.equal(describeRule(r), server.describeRule(r), 'guest pages say what the server refunds');
  }
});
