// The printed bill of a stay (A4): the guest folio before check-out, the tax
// invoice after it. Everything printed comes from the server's copy of the
// bill; this file only lays it out. Text is escaped: the document is written
// into a same-origin window, so a guest name must never run as script.

export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const amount = (value) =>
  (Number(value) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const BS_MONTHS = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];

/** "2083-08-29" → "29 Mangsir 2083" */
export const bsText = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  return `${Number(m[3])} ${BS_MONTHS[Number(m[2]) - 1] || ''} ${m[1]}`;
};

const adDate = (value) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const adDateTime = (value) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

/** "Copy of Original – 2" for reprints; nothing on the original. */
export const copyLabel = (copy) => (Number(copy) > 0 ? `Copy of Original – ${Number(copy)}` : '');

const CSS = `
  @page { size: A4; margin: 14mm 14mm 16mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; color: #14171c; font: 10.5pt/1.45 "Segoe UI", "Noto Sans", "Nirmala UI", "Noto Sans Devanagari", Arial, sans-serif; font-variant-numeric: tabular-nums; }
  .sheet { max-width: 182mm; margin: 0 auto; padding: 8mm 0; }
  .top { display: grid; grid-template-columns: 1fr auto; gap: 8mm; align-items: start; padding-bottom: 5mm; border-bottom: 1.5pt solid #14171c; }
  .hotel { font-size: 17pt; font-weight: 700; letter-spacing: -0.01em; line-height: 1.15; }
  .seller div { margin-top: 1pt; }
  .pan { font-weight: 600; }
  .doc { text-align: right; }
  .doc-title { font-size: 15pt; font-weight: 700; letter-spacing: 0.04em; }
  .doc-title-ne { font-size: 11pt; font-weight: 600; margin-top: 1pt; }
  .doc dl { margin: 4mm 0 0; display: grid; grid-template-columns: auto auto; gap: 1pt 5mm; justify-content: end; }
  .doc dt { color: #555; }
  .doc dd { margin: 0; font-weight: 600; text-align: right; }
  .copy { display: inline-block; margin-top: 3mm; padding: 1.5pt 6pt; border: 1pt solid #14171c; font-weight: 700; font-size: 9.5pt; }
  .note { margin-top: 2mm; color: #555; font-size: 9pt; max-width: 70mm; margin-left: auto; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm; padding: 4mm 0; border-bottom: 0.75pt solid #9aa0a6; }
  .label { font-size: 8.5pt; color: #555; letter-spacing: 0.02em; margin-bottom: 1pt; }
  .party-name { font-weight: 600; }
  table.lines { width: 100%; border-collapse: collapse; margin-top: 4mm; }
  .lines th { font-size: 8.5pt; color: #555; font-weight: 600; text-align: left; padding: 0 2mm 1.5mm; border-bottom: 0.75pt solid #14171c; }
  .lines td { padding: 1.8mm 2mm; border-bottom: 0.5pt solid #d6d9dc; vertical-align: top; }
  .lines .n { width: 9mm; color: #555; }
  .lines .r, .lines th.r { text-align: right; white-space: nowrap; }
  .sums { display: grid; grid-template-columns: 1fr 76mm; gap: 8mm; margin-top: 4mm; align-items: start; }
  .sums table { width: 100%; border-collapse: collapse; }
  .sums td { padding: 1pt 0; }
  .sums td.r { text-align: right; white-space: nowrap; }
  .sums .total td { border-top: 1.5pt solid #14171c; padding-top: 2mm; font-size: 12pt; font-weight: 700; }
  .words { font-style: italic; }
  .pay { margin-top: 5mm; padding-top: 3mm; border-top: 0.75pt solid #9aa0a6; display: grid; grid-template-columns: 1fr 76mm; gap: 8mm; }
  .pay table { width: 100%; border-collapse: collapse; }
  .pay td { padding: 1pt 0; }
  .pay td.r { text-align: right; white-space: nowrap; }
  .due td { font-weight: 700; }
  .foot { margin-top: 14mm; display: grid; grid-template-columns: 1fr 60mm; gap: 8mm; align-items: end; color: #555; font-size: 9pt; }
  .sign { border-top: 0.75pt solid #14171c; padding-top: 1.5mm; text-align: center; color: #14171c; }
  .void { margin: 4mm 0 0; padding: 3mm 4mm; border: 2pt solid #b42318; color: #b42318; font-weight: 700; }
  .void span { display: block; font-weight: 400; color: #14171c; margin-top: 1pt; }
  @media screen { body { background: #eceef0; } .sheet { background: #fff; padding: 14mm; margin: 6mm auto; box-shadow: 0 0 0 1px #d6d9dc; } }
`;

// Nights for the room ("4 nights"), a plain count for dishes, nothing for the service charge.
const quantityText = (line) => {
  if (line.kind === 'serviceCharge') return '';
  if (line.kind === 'room') return `${line.quantity} night${Number(line.quantity) === 1 ? '' : 's'}`;
  return String(line.quantity ?? '');
};

const lineRow = (line, i) => `
  <tr>
    <td class="n">${i + 1}</td>
    <td>${esc(line.description)}</td>
    <td class="r">${esc(quantityText(line))}</td>
    <td class="r">${line.kind === 'serviceCharge' ? '' : amount(line.rate)}</td>
    <td class="r">${amount(line.amount)}</td>
  </tr>`;

const sumRow = (label, value, cls = '') => `<tr class="${cls}"><td>${esc(label)}</td><td class="r">${esc(value)}</td></tr>`;

/** The whole printable page for a bill from the API (kind 'tax-invoice' or 'folio'). */
export function buildStayBillHTML(doc) {
  const credit = doc.kind === 'credit-note';
  const isInvoice = doc.kind === 'tax-invoice' || credit;
  const seller = doc.seller || {};
  const buyer = doc.buyer || {};
  const stay = doc.stay || {};
  const totals = doc.totals || {};
  const cancelled = !credit && isInvoice && doc.status === 'cancelled';
  const title = isInvoice ? (doc.title || 'TAX INVOICE') : 'GUEST FOLIO';
  const titleNe = credit ? 'क्रेडिट नोट' : isInvoice ? (title === 'TAX INVOICE' ? 'कर बीजक' : 'बीजक') : '';
  const vatRows = (doc.vat || []).filter((v) => v.rate > 0)
    .map((v) => sumRow(`VAT ${v.rate}%`, amount(v.vat))).join('');
  const paidSum = (doc.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const paymentText = (doc.payments || []).length
    ? (Math.abs(paidSum - (Number(doc.paid) || 0)) < 0.01
      ? doc.payments.map((p) => `${p.method} Rs ${amount(p.amount)}`).join(', ')
      : doc.payments.map((p) => p.method).join(', '))
    : (Number(doc.paid) > 0 ? 'Paid' : 'Not paid yet');
  const balance = Number(doc.balance) || 0;
  const stayDates = [adDate(stay.checkIn), adDate(stay.checkOut)].filter(Boolean).join(' to ');
  const legal = seller.legalName && seller.legalName !== seller.name ? seller.legalName : '';
  const copy = copyLabel(doc.copy);

  const body = `
  <div class="sheet">
    <header class="top">
      <div class="seller">
        <div class="hotel">${esc(seller.name || 'Hotel')}</div>
        ${legal ? `<div>${esc(legal)}</div>` : ''}
        ${seller.address ? `<div>${esc(seller.address)}</div>` : ''}
        ${seller.phone || seller.email ? `<div>${esc([seller.phone && `Tel ${seller.phone}`, seller.email].filter(Boolean).join('   '))}</div>` : ''}
        <div class="pan">PAN ${esc(seller.pan || '—')}</div>
      </div>
      <div class="doc">
        <div class="doc-title">${esc(title)}</div>
        ${titleNe ? `<div class="doc-title-ne" lang="ne">${titleNe}</div>` : ''}
        <dl>
          ${isInvoice ? `<dt>${credit ? 'Credit note' : 'Invoice'} no.</dt><dd>${esc(doc.number)}</dd>` : ''}
          ${credit ? `<dt>Original invoice</dt><dd>${esc(doc.originalNumber)} · ${esc(bsText(doc.originalDate))}</dd>` : ''}
          ${isInvoice ? `<dt>Date (BS)</dt><dd>${esc(bsText(doc.issuedDateBs))}</dd>` : ''}
          <dt>Date (AD)</dt><dd>${esc(adDate(isInvoice ? doc.issuedAt : doc.printedAt))}</dd>
          ${isInvoice && doc.fiscalYear ? `<dt>Fiscal year</dt><dd>${esc(doc.fiscalYear)}</dd>` : ''}
        </dl>
        ${copy ? `<div class="copy">${esc(copy)}</div>` : ''}
        ${!isInvoice ? '<div class="note">Not a tax invoice. The tax invoice is issued when the guest checks out.</div>' : ''}
        ${isInvoice && doc.replacesNumber ? `<div class="note">Replaces cancelled invoice ${esc(doc.replacesNumber)}</div>` : ''}
      </div>
    </header>
    ${cancelled ? `<div class="void">CANCELLED${doc.cancelledAt ? ` on ${esc(adDate(doc.cancelledAt))}` : ''}<span>${esc(doc.cancelReason || '')}</span></div>` : ''}
    <section class="parties">
      <div>
        <div class="label">Bill to</div>
        <div class="party-name">${esc(buyer.name || 'Guest')}</div>
        ${buyer.address ? `<div>${esc(buyer.address)}</div>` : ''}
        ${buyer.pan ? `<div>PAN ${esc(buyer.pan)}</div>` : ''}
      </div>
      <div>
        ${doc.receiptNumber ? `<div class="label">Restaurant</div><div>Receipt #${esc(doc.receiptNumber)}</div>` : `
        <div class="label">Stay</div>
        <div>${esc([stay.roomNumber ? `Room ${stay.roomNumber}` : 'Room to be assigned', stay.roomType].filter(Boolean).join(', '))}</div>
        ${stayDates ? `<div>${esc(stayDates)}${stay.nights ? ` (${esc(stay.nights)} night${stay.nights === 1 ? '' : 's'})` : ''}</div>` : ''}
        ${stay.bookingRef ? `<div>Booking ${esc(stay.bookingRef)}</div>` : ''}
        `}
      </div>
    </section>
    <table class="lines">
      <thead><tr><th class="n">S.N.</th><th>Description</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount (Rs)</th></tr></thead>
      <tbody>${(doc.lines || []).map(lineRow).join('')}</tbody>
    </table>
    <section class="sums">
      <div><div class="label">Amount in words</div><div class="words">${esc(totals.inWords || '')}</div></div>
      <table>
        ${sumRow('Gross amount', amount(totals.gross))}
        ${(doc.discounts || []).map((d) => sumRow(`Less: ${d.description}`, `− ${amount(d.amount)}`)).join('')}
        ${sumRow('Taxable amount', amount(totals.taxable))}
        ${Number(totals.nonTaxable) > 0 ? sumRow('Non-taxable amount', amount(totals.nonTaxable)) : ''}
        ${vatRows}
        ${sumRow('Total (Rs)', amount(totals.total), 'total')}
      </table>
    </section>
    ${credit ? `<section class="pay"><div>Full credit against invoice ${esc(doc.originalNumber)}. ${esc(doc.cancelReason)}</div><strong>Credit (Rs) ${amount(totals.total)}</strong></section>` : `<section class="pay">
      <div><div class="label">Payment</div>${esc(paymentText)}</div>
      <div>
        <table>
          ${sumRow('Paid', `Rs ${amount(doc.paid)}`)}
          ${sumRow(balance >= 0 ? 'Balance due' : 'Refund due', `Rs ${amount(Math.abs(balance))}`, balance > 0.005 ? 'due' : '')}
        </table>
      </div>
    </section>`}
    <footer class="foot">
      <div>
        ${isInvoice ? `Issued by ${esc(doc.issuedByName || '—')} on ${esc(adDateTime(doc.issuedAt))}.` : `Printed ${esc(adDateTime(doc.printedAt || new Date()))}.`}
        ${isInvoice ? '' : ' Charges may change until check-out.'}
      </div>
      <div class="sign">Authorised signature</div>
    </footer>
  </div>`;

  const docTitle = isInvoice ? `${title} ${doc.number}${copy ? ` (${copy})` : ''}` : `Guest folio - ${buyer.name || 'Guest'}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(docTitle)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

/**
 * Opens the print window straight away, inside the click, so the browser
 * doesn't block it while the bill loads. Returns the window or null.
 */
export function openBillWindow() {
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (!win) return null;
  win.document.open();
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Preparing the bill…</title></head><body style="font:14px system-ui,sans-serif;padding:24px;color:#333">Preparing the bill…</body></html>');
  win.document.close();
  return win;
}

/** Writes the bill into the window and opens the print dialog. */
export function printInto(win, doc) {
  if (!win || win.closed) return false;
  win.document.open();
  win.document.write(buildStayBillHTML(doc));
  win.document.close();
  win.focus();
  setTimeout(() => { try { win.print(); } catch { /* the window was closed */ } }, 300);
  return true;
}
