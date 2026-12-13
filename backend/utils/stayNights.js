import { NPT_OFFSET_MS } from './financeDateRange.js';

const DAY = 86400000;

// Booking dates use the Nepal billing calendar. A walk-in can start at an
// actual instant in another hotel zone, with checkout supplied as YYYY-MM-DD.
export function stayNights(checkIn, checkOut, timeZone = 'Asia/Kathmandu') {
  const start = new Date(checkIn);
  const end = new Date(checkOut);
  if (!(end > start)) return 0;
  if (timeZone && timeZone !== 'Asia/Kathmandu') {
    try {
      const local = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
      const from = Date.parse(local.format(start));
      // walkInCheckOut stores a future date-only selection at midnight UTC.
      const to = +end % DAY === 0 ? +end : Date.parse(local.format(end));
      return Math.max(1, (to - from) / DAY);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  const day = date => Math.floor((date.getTime() + NPT_OFFSET_MS) / DAY);
  return Math.max(1, day(end) - day(start));
}
