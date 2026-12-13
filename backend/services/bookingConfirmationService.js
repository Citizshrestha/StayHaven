import { stayNights } from '../utils/stayNights.js';
import { jsPDF } from 'jspdf';
import { applyPlugin } from 'jspdf-autotable';
import QRCode from 'qrcode';
import { Booking } from '../models/booking.schema.js';
import { Company } from '../models/company.schema.js';
import { describeRule, ruleForBooking } from '../utils/cancellationPolicy.js';
import { DEFAULT_HOUSE_RULES } from '../models/hotel.schema.js';
import { DEFAULT_TIMEZONE } from '../controllers/receptionScope.js';
import { escapeHtml } from '../utils/html.js';
import { createLogger } from '../utils/logger.js';
import { emailConfigured, sendEmail } from '../config/nodemailer.js';

applyPlugin(jsPDF);

const logger = createLogger('BookingConfirmation');

const PAYMENT_METHOD_LABELS = {
  khalti: 'Khalti',
  esewa: 'eSewa',
  card: 'Credit / Debit Card',
  'credit-card': 'Credit / Debit Card',
  stripe: 'Credit / Debit Card',
  'bank-transfer': 'Bank Transfer',
  bank: 'Bank Transfer',
  cash: 'Cash',
};

export const formatPaymentMethod = (method) => {
  if (!method) return 'Online Payment';
  const key = String(method).trim().toLowerCase();
  return PAYMENT_METHOD_LABELS[key] || String(method);
};

export const formatNpr = (amount) =>
  `NPR ${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export const formatSenderAddress = (displayName = 'StayHaven Bookings') => {
  const raw = (process.env.SENDER_EMAIL || process.env.SMTP_USER || 'noreply@stayhaven.com').trim();
  if (!raw || raw.includes('<')) return raw;
  return `"${displayName.replace(/"/g, '')}" <${raw}>`;
};

const appBaseUrl = () =>
  (process.env.CLIENT_URL || process.env.FRONTEND_URL || '')
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');

const formatHotelAddress = (location) => {
  if (!location) return '';
  if (typeof location === 'string') return location;
  const street = String(location.address || '').trim();
  const city = String(location.city || '').trim();
  if (city && street && street.toLowerCase().includes(city.toLowerCase())) return street;
  return [street, city].filter(Boolean).join(', ');
};

const formatDateInTz = (value, tz, options) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'N/A';
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: tz }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: DEFAULT_TIMEZONE }).format(d);
  }
};

const resolveTimezone = async (companyId) => {
  if (!companyId) return DEFAULT_TIMEZONE;
  try {
    const company = await Company.findById(companyId).select('settings.timezone').lean();
    return company?.settings?.timezone || DEFAULT_TIMEZONE;
  } catch {
    return DEFAULT_TIMEZONE;
  }
};

const resolveLogoImage = async (hotel) => {
  const candidates = [hotel?.logo, hotel?.images?.[0]].filter(Boolean);
  for (const src of candidates) {
    if (typeof src !== 'string') continue;
    if (/^data:image\/(png|jpe?g);base64,/i.test(src)) {
      return { data: src, format: /png/i.test(src.slice(0, 24)) ? 'PNG' : 'JPEG' };
    }
    // Only fetch verified Cloudinary HTTPS assets so owner-supplied text can never trigger SSRF.
    if (/^https:\/\/res\.cloudinary\.com\//i.test(src)) {
      try {
        const res = await fetch(src, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) continue;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('image/png') && !ct.includes('image/jpeg')) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > 1.5 * 1024 * 1024) continue;
        const format = ct.includes('png') ? 'PNG' : 'JPEG';
        const mime = format === 'PNG' ? 'image/png' : 'image/jpeg';
        return { data: `data:${mime};base64,${buf.toString('base64')}`, format };
      } catch {
        // Fall through to clean text header when logo fetch fails or times out.
      }
    }
  }
  return null;
};

const loadBookingForConfirmation = async (bookingOrId) => {
  if (bookingOrId && typeof bookingOrId === 'object' && bookingOrId._id && bookingOrId.hotel?.name) {
    return bookingOrId;
  }
  const id = typeof bookingOrId === 'object' ? bookingOrId?._id : bookingOrId;
  if (!id) return null;
  return Booking.findById(id)
    .populate('hotel', 'name location contact logo images policies company')
    .populate('room', 'roomName title type roomNumber price')
    .populate('user', 'fullname email contact')
    .lean();
};

const formatGuestCount = (guests) => {
  const adults = Number(guests?.adults || 1);
  const children = Number(guests?.children || 0);
  const parts = [`${adults} Adult${adults === 1 ? '' : 's'}`];
  if (children > 0) parts.push(`${children} Child${children === 1 ? '' : 'ren'}`);
  return parts.join(', ');
};

/**
 * Build a crisp, single-page A4 confirmation PDF for a booking.
 * Returns { buffer, filename, booking }.
 */
export async function buildBookingConfirmationPdf(bookingOrId) {
  const booking = await loadBookingForConfirmation(bookingOrId);
  if (!booking) return null;

  const tz = await resolveTimezone(booking.hotel?.company || booking.company);
  const isConfirmed = ['Confirmed', 'Checked-In', 'Checked-Out'].includes(booking.status);
  const reference = String(booking.confirmationCode || booking.bookingId || booking._id);

  const [qrCodeDataUrl, logo] = await Promise.all([
    QRCode.toDataURL(reference, {
      width: 220,
      margin: 1,
      color: { dark: '#0D9488', light: '#FFFFFF' },
    }),
    resolveLogoImage(booking.hotel),
  ]);

  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const primaryColor = [13, 148, 136]; // teal-600
  const darkText = [15, 23, 42]; // slate-900
  const mutedText = [100, 116, 139]; // slate-500

  // ── Header banner (38mm tall so the full confirmation stays on 1 A4 page) ──
  doc.setFillColor(...primaryColor);
  doc.rect(0, 0, 210, 38, 'F');

  let textX = 18;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(16, 7, 22, 22, 2, 2, 'F');
      doc.addImage(logo.data, logo.format, 17, 8, 20, 20);
      textX = 43;
    } catch (err) {
      logger.warn('Failed to add hotel logo to PDF', { message: err?.message });
    }
  }

  const hotelName = booking.hotel?.name || 'StayHaven';
  const hotelAddress = formatHotelAddress(booking.hotel?.location);
  const contactParts = [
    booking.hotel?.contact?.phone ? `Phone: ${booking.hotel.contact.phone}` : null,
    booking.hotel?.contact?.email ? `Email: ${booking.hotel.contact.email}` : null,
  ].filter(Boolean);

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont(undefined, 'bold');
  doc.text(hotelName, textX, 16, { maxWidth: 118 });

  doc.setFontSize(8.5);
  doc.setFont(undefined, 'normal');
  if (hotelAddress) doc.text(hotelAddress, textX, 23, { maxWidth: 118 });
  if (contactParts.length) doc.text(contactParts.join('  |  '), textX, 29, { maxWidth: 118 });

  // QR code (top right)
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(167, 5, 26, 26, 2, 2, 'F');
  doc.addImage(qrCodeDataUrl, 'PNG', 168.5, 6.5, 23, 23);
  doc.setFontSize(6.5);
  doc.setTextColor(255, 255, 255);
  doc.text('Show at check-in', 180, 35, { align: 'center' });

  // ── Title ──
  doc.setTextColor(...darkText);
  doc.setFontSize(16);
  doc.setFont(undefined, 'bold');
  doc.text(isConfirmed ? 'Booking Confirmation' : 'Booking Summary', 18, 48);

  doc.setFontSize(9.5);
  doc.setFont(undefined, 'normal');
  doc.setTextColor(...mutedText);
  doc.text(
    isConfirmed
      ? 'Thank you for choosing us! Your reservation is confirmed.'
      : `This booking is ${String(booking.status || 'pending').toLowerCase()} and will be confirmed once payment is verified.`,
    18,
    54,
  );

  // ── Confirmation highlight box ──
  doc.setDrawColor(...primaryColor);
  doc.setFillColor(240, 253, 250);
  doc.roundedRect(18, 59, 174, 22, 2.5, 2.5, 'FD');

  doc.setTextColor(...mutedText);
  doc.setFontSize(8.5);
  doc.setFont(undefined, 'bold');
  doc.text('CONFIRMATION CODE', 23, 66);

  doc.setFontSize(14);
  doc.setTextColor(...primaryColor);
  doc.text(reference, 23, 74);

  const bookedDate = formatDateInTz(booking.createdAt || new Date(), tz, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  doc.setTextColor(...darkText);
  doc.setFontSize(9);
  doc.setFont(undefined, 'normal');
  doc.text(`Booked: ${bookedDate}`, 122, 65.5);
  doc.text(`Status: ${booking.status || 'Pending'}`, 122, 71);
  doc.text(`Payment: ${String(booking.paymentStatus || 'unpaid').toUpperCase()}`, 122, 76.5);

  // ── Two-column Guest Info + Stay Details (keeps everything on 1 page) ──
  const checkInDate = new Date(booking.checkIn);
  const checkOutDate = new Date(booking.checkOut);
  const nights = booking.durationNights || stayNights(checkInDate, checkOutDate);
  const checkInPolicy = booking.hotel?.policies?.checkIn || '2:00 PM';
  const checkOutPolicy = booking.hotel?.policies?.checkOut || '12:00 PM';
  const roomType = booking.room?.roomName || booking.room?.title || booking.room?.type || 'Standard Room';
  // Room numbers are shown once checked in so pre-arrival changes at reception never contradict the PDF.
  const roomDisplay = booking.status === 'Checked-In' && booking.room?.roomNumber
    ? `Room ${booking.room.roomNumber}`
    : 'Assigned at check-in';

  const guestName = booking.guestInfo?.name || booking.user?.fullname || 'Guest';
  const guestEmail = booking.guestInfo?.email || booking.user?.email || 'N/A';
  const guestPhone = booking.guestInfo?.phone || booking.user?.contact || 'N/A';

  const sectionY = 91;
  doc.setTextColor(...darkText);
  doc.setFontSize(11);
  doc.setFont(undefined, 'bold');
  doc.text('Guest Information', 18, sectionY);
  doc.text('Stay Details', 105, sectionY);

  doc.autoTable({
    startY: sectionY + 3,
    body: [
      ['Name', guestName],
      ['Email', guestEmail],
      ['Phone', guestPhone],
      ['Guests', formatGuestCount(booking.guests)],
    ],
    theme: 'plain',
    styles: { fontSize: 9, cellPadding: { top: 2, right: 2, bottom: 2, left: 0 }, textColor: darkText },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 20, textColor: mutedText },
      1: { cellWidth: 62 },
    },
    margin: { left: 18, right: 110 },
  });
  const leftEndY = doc.lastAutoTable.finalY;

  doc.autoTable({
    startY: sectionY + 3,
    body: [
      ['Check-in', `${formatDateInTz(checkInDate, tz, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} (${checkInPolicy})`],
      ['Check-out', `${formatDateInTz(checkOutDate, tz, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} (${checkOutPolicy})`],
      ['Duration', `${nights} night${nights === 1 ? '' : 's'}`],
      ['Room Type', roomType],
      ['Room No.', roomDisplay],
    ],
    theme: 'plain',
    styles: { fontSize: 9, cellPadding: { top: 2, right: 2, bottom: 2, left: 0 }, textColor: darkText },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 22, textColor: mutedText },
      1: { cellWidth: 65 },
    },
    margin: { left: 105, right: 18 },
  });
  const rightEndY = doc.lastAutoTable.finalY;

  // ── Payment Summary ──
  const paymentHeadingY = Math.max(leftEndY, rightEndY) + 8;
  doc.setTextColor(...darkText);
  doc.setFontSize(11);
  doc.setFont(undefined, 'bold');
  doc.text('Payment Summary', 18, paymentHeadingY);

  const quote = booking.priceBreakdown?.totalPaisa != null ? booking.priceBreakdown : null;
  const totalAmount = Number(booking.totalAmount || 0);
  const paid = booking.paymentStatus === 'paid'
    ? Number(booking.paidAmount ?? totalAmount)
    : Number(booking.paidAmount || 0);
  const balance = Math.max(0, Math.round((totalAmount - paid) * 100) / 100);

  const paymentRows = [];
  if (quote) {
    if (quote.discountPaisa > 0) {
      paymentRows.push(['Room Charges', formatNpr(quote.listPricePaisa / 100)]);
      paymentRows.push([`Member Discount (${quote.discountPercent}%)`, `- ${formatNpr(quote.discountPaisa / 100)}`]);
    } else {
      paymentRows.push(['Room Charges', formatNpr(quote.subtotalPaisa / 100)]);
    }
    paymentRows.push([`VAT (${quote.taxRate}%)`, formatNpr(quote.taxPaisa / 100)]);
  }
  paymentRows.push(['Total Amount', formatNpr(totalAmount)]);
  paymentRows.push(['Amount Paid', formatNpr(paid)]);
  if (balance > 0) {
    paymentRows.push(['Balance Due at Check-in', formatNpr(balance)]);
  }
  paymentRows.push(['Payment Method', formatPaymentMethod(booking.paymentMethod)]);

  doc.autoTable({
    startY: paymentHeadingY + 3,
    body: paymentRows,
    theme: 'striped',
    pageBreak: 'avoid',
    rowPageBreak: 'avoid',
    styles: { fontSize: 9.2, cellPadding: 2.8, textColor: darkText },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 104 },
      1: { halign: 'right', cellWidth: 70 },
    },
    didParseCell: (data) => {
      const label = data.row?.raw?.[0];
      if (label === 'Total Amount' || label === 'Balance Due at Check-in') {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = [240, 253, 250];
      }
    },
    margin: { left: 18, right: 18 },
  });

  // ── Check-in & Policies (concise, real hotel policy, zero duplication) ──
  let yPos = doc.lastAutoTable.finalY + 9;
  doc.setFontSize(10.5);
  doc.setFont(undefined, 'bold');
  doc.setTextColor(...darkText);
  doc.text('Check-In, Cancellation & House Rules', 18, yPos);

  yPos += 5.5;
  doc.setFontSize(8.5);
  doc.setFont(undefined, 'normal');
  doc.setTextColor(...mutedText);

  // The hotel's own rules (Hotel Listing → Policies); the refund line is the
  // rule this booking was made under, the one its refund will follow.
  const houseRules = String(booking.hotel?.policies?.houseRules ?? DEFAULT_HOUSE_RULES)
    .split(/\n+/).map((l) => l.replace(/^[\s•\-*]+/, '').trim()).filter(Boolean);
  const petPolicy = String(booking.hotel?.policies?.petPolicy || '').trim();
  const notes = [
    `• Check-in from ${checkInPolicy}  |  Check-out by ${checkOutPolicy} (early check-in / late check-out subject to availability).`,
    '• Quick check-in: Present the QR code at the top right along with a valid government-issued photo ID at reception.',
    `• Cancellation: ${describeRule(ruleForBooking(booking))}`,
    ...houseRules.map((l) => `• ${l}`),
    ...(petPolicy ? [`• Pets: ${petPolicy}`] : []),
    contactParts.length
      ? `• Need help? Contact ${hotelName} directly (${contactParts.join(' · ')}).`
      : `• Need help? Contact ${hotelName} reception directly.`,
  ];

  // Everything stays on one page: if a hotel wrote long rules, the contact
  // line is kept and the rules that don't fit are left for the hotel's page.
  const lastLine = doc.splitTextToSize(notes.at(-1), 174);
  const limit = 276 - 4 - lastLine.length * 4.2;
  for (const line of notes.slice(0, -1)) {
    const wrapped = doc.splitTextToSize(line, 174);
    if (yPos + wrapped.length * 4.2 > limit) {
      doc.text(`• More house rules are on ${hotelName}'s page on StayHaven.`, 18, yPos);
      yPos += 5.4;
      break;
    }
    doc.text(wrapped, 18, yPos);
    yPos += wrapped.length * 4.2 + 1.2;
  }
  doc.text(lastLine, 18, yPos);

  // ── Footer (always anchored at bottom of page 1) ──
  const footerY = 276;
  doc.setDrawColor(...primaryColor);
  doc.setLineWidth(0.4);
  doc.line(18, footerY, 192, footerY);

  const generatedStamp = formatDateInTz(new Date(), tz, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });

  doc.setTextColor(...mutedText);
  doc.setFontSize(7.8);
  doc.text('This is a computer-generated booking confirmation and does not require a signature.', 105, footerY + 5.5, { align: 'center' });
  doc.text(`Generated on ${generatedStamp}`, 105, footerY + 10, { align: 'center' });

  const buffer = Buffer.from(doc.output('arraybuffer'));
  return {
    buffer,
    filename: `booking-confirmation-${reference}.pdf`,
    booking,
  };
}

/**
 * Send a branded, responsive HTML + plain-text confirmation email with the
 * confirmation PDF attached. Used uniformly for Wallet, Card, and Bank Transfer.
 */
export async function sendBookingConfirmationEmail(bookingOrId, { messageId } = {}) {
  if (!emailConfigured()) return { sent: false, reason: 'email_not_configured' };

  const booking = await loadBookingForConfirmation(bookingOrId);
  const to = String(booking?.guestInfo?.email || booking?.user?.email || '').trim();
  if (!booking || !to) return { sent: false, reason: 'missing_recipient' };

  const tz = await resolveTimezone(booking.hotel?.company || booking.company);
  const hotelName = booking.hotel?.name || 'StayHaven';
  const address = formatHotelAddress(booking.hotel?.location);
  const phone = booking.hotel?.contact?.phone || '';
  const hotelEmail = booking.hotel?.contact?.email || '';
  const mapUrl = address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${hotelName}, ${address}`)}`
    : '';
  const reference = String(booking.confirmationCode || booking.bookingId || booking._id);
  const guestName = String(booking.guestInfo?.name || booking.user?.fullname || 'Guest').trim();
  const firstName = guestName.split(/\s+/)[0] || 'there';

  const checkInDate = new Date(booking.checkIn);
  const checkOutDate = new Date(booking.checkOut);
  const nights = booking.durationNights || stayNights(checkInDate, checkOutDate);
  const checkInPolicy = booking.hotel?.policies?.checkIn || '2:00 PM';
  const checkOutPolicy = booking.hotel?.policies?.checkOut || '12:00 PM';
  const checkInLabel = `${formatDateInTz(checkInDate, tz, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, from ${checkInPolicy}`;
  const checkOutLabel = `${formatDateInTz(checkOutDate, tz, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, by ${checkOutPolicy}`;
  const roomType = booking.room?.roomName || booking.room?.title || booking.room?.type || 'Room';
  const paymentMethodLabel = formatPaymentMethod(booking.paymentMethod);
  const paid = booking.paymentStatus === 'paid'
    ? Number(booking.paidAmount ?? booking.totalAmount ?? 0)
    : Number(booking.paidAmount || 0);
  const quote = booking.priceBreakdown?.totalPaisa != null ? booking.priceBreakdown : null;

  const base = appBaseUrl();
  const bookingUrl = base ? `${base}/guest-dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}` : '';

  const stayRows = [
    ['Hotel', hotelName],
    ['Check-in', checkInLabel],
    ['Check-out', checkOutLabel],
    ['Stay', `${nights} night${nights === 1 ? '' : 's'} · ${formatGuestCount(booking.guests)}`],
    ['Room Type', roomType],
    ['Cancellation', describeRule(ruleForBooking(booking))],
  ];

  const receiptRows = [];
  if (quote) {
    if (quote.discountPaisa > 0) {
      receiptRows.push(['Room Charges', formatNpr(quote.listPricePaisa / 100)]);
      receiptRows.push([`Member Discount (${quote.discountPercent}%)`, `- ${formatNpr(quote.discountPaisa / 100)}`]);
    } else {
      receiptRows.push(['Room Charges', formatNpr(quote.subtotalPaisa / 100)]);
    }
    receiptRows.push([`VAT (${quote.taxRate}%)`, formatNpr(quote.taxPaisa / 100)]);
  }
  receiptRows.push(['Total Paid', formatNpr(paid)]);
  receiptRows.push(['Payment Method', paymentMethodLabel]);

  const contactLine = [phone && `Phone: ${phone}`, hotelEmail && `Email: ${hotelEmail}`].filter(Boolean).join(' · ');
  const subject = `Booking confirmed — ${hotelName} (${reference})`;

  const text = [
    `Hi ${firstName},`,
    '',
    `Your booking at ${hotelName} is confirmed!`,
    '',
    `Confirmation Code: ${reference}`,
    ...stayRows.map(([k, v]) => `${k}: ${v}`),
    '',
    'Payment Receipt:',
    ...receiptRows.map(([k, v]) => `${k}: ${v}`),
    '',
    'Your printable booking confirmation PDF (with check-in QR code) is attached.',
    'Please bring a valid photo ID at check-in.',
    ...(bookingUrl ? ['', `View your booking: ${bookingUrl}`] : []),
    ...(address ? ['', `${hotelName}, ${address}`] : []),
    ...(mapUrl ? [`Directions: ${mapUrl}`] : []),
    ...(contactLine ? [contactLine] : []),
  ].join('\n');

  const e = escapeHtml;
  const renderRows = (rows) => rows.map(([k, v]) =>
    `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:14px;vertical-align:top;">${e(k)}</td><td style="padding:8px 0 8px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;font-size:14px;text-align:right;vertical-align:top;">${e(v)}</td></tr>`,
  ).join('\n');

  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f1f5f9;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
  <tr><td style="background:#0d9488;padding:24px;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:0.6px;text-transform:uppercase;opacity:0.9;">StayHaven · Booking Confirmed</div>
    <div style="font-size:22px;font-weight:bold;margin-top:6px;line-height:1.25;">${e(hotelName)}</div>
  </td></tr>
  <tr><td style="padding:24px;font-size:15px;line-height:1.6;">
    <p style="margin:0 0 14px;">Hi ${e(firstName)},</p>
    <p style="margin:0 0 18px;color:#334155;">Great news — your payment has been received and your stay is confirmed. Your printable confirmation PDF with check-in QR code is attached to this email.</p>

    <div style="background:#f0fdfa;border:1px solid #99f6e4;border-radius:10px;padding:14px 16px;margin:0 0 20px;">
      <div style="font-size:11px;font-weight:bold;letter-spacing:0.6px;color:#0f766e;text-transform:uppercase;">Confirmation Code</div>
      <div style="font-size:20px;font-weight:bold;font-family:monospace;color:#0d9488;margin-top:4px;">${e(reference)}</div>
    </div>

    <div style="font-size:13px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;color:#64748b;margin-bottom:6px;">Stay Summary</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 20px;">
      ${renderRows(stayRows)}
    </table>

    <div style="font-size:13px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;color:#64748b;margin-bottom:6px;">Payment Receipt</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 20px;">
      ${renderRows(receiptRows)}
    </table>

    ${bookingUrl ? `<p style="margin:20px 0 16px;text-align:center;"><a href="${e(bookingUrl)}" style="display:inline-block;background:#0d9488;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:12px 26px;border-radius:10px;">View My Booking</a></p>` : ''}

    <div style="margin-top:18px;padding:14px 16px;background:#f8fafc;border-radius:10px;font-size:13px;color:#334155;line-height:1.55;">
      <div style="font-weight:bold;color:#0f172a;margin-bottom:4px;">Check-in reminder</div>
      <div>Please bring a valid photo ID and show the QR code on the attached PDF at reception.</div>
      ${address ? `<div style="margin-top:8px;"><strong>${e(hotelName)}</strong> · ${e(address)}${mapUrl ? ` · <a href="${e(mapUrl)}" style="color:#0d9488;font-weight:bold;">Open Map</a>` : ''}</div>` : ''}
      ${contactLine ? `<div>${e(contactLine)}</div>` : ''}
    </div>
  </td></tr>
  <tr><td style="padding:14px 24px 18px;font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;text-align:center;">
    This is a transactional confirmation for booking ${e(reference)} via StayHaven.
  </td></tr>
</table>
</td></tr></table></body></html>`;

  // Attach the confirmation PDF (best effort: never block email delivery if PDF fails).
  let attachments;
  try {
    const pdf = await buildBookingConfirmationPdf(booking);
    if (pdf?.buffer) {
      attachments = [{ filename: pdf.filename, content: pdf.buffer, contentType: 'application/pdf' }];
    }
  } catch (err) {
    logger.warn('Could not attach confirmation PDF to email', { bookingId: String(booking._id), message: err?.message });
  }

  await sendEmail({
    from: formatSenderAddress('StayHaven Bookings'),
    to,
    replyTo: hotelEmail || undefined,
    subject,
    text,
    html,
    ...(messageId ? { messageId } : {}),
    ...(attachments ? { attachments } : {}),
  });

  return { sent: true };
}
