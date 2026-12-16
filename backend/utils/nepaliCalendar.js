// Bikram Sambat (BS) dates for tax invoices. A Nepali tax invoice shows the
// BS date, and its number runs per fiscal year, which starts on 1 Shrawan and
// ends on the last day of Asar.
//
// BS months don't have fixed lengths, so the calendar is a table, taken from
// the nepali-date-converter package (MIT). The 2080–2083 rows and the start of
// 2084 match published calendars (Hamro Patro and others); the rows after that
// are projections. Check each year against the official calendar when it is
// published and fix its row here. tests/nepaliCalendar.test.js pins the dates
// that have been checked.

const FIRST_YEAR = 2080;
// 1 Baisakh 2080 = 14 April 2023.
const FIRST_DAY_UTC = Date.UTC(2023, 3, 14);
const DAY_MS = 86400000;

// Days in Baisakh … Chaitra for each BS year from FIRST_YEAR.
const MONTH_DAYS = [
  [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30], // 2080
  [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31], // 2081
  [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 2082
  [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 2083
  [31, 31, 32, 31, 31, 30, 30, 30, 29, 30, 30, 30], // 2084
  [31, 32, 31, 32, 30, 31, 30, 30, 29, 30, 30, 30], // 2085
  [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 30, 30], // 2086
  [31, 31, 32, 31, 31, 31, 30, 30, 29, 30, 30, 30], // 2087
  [30, 31, 32, 32, 30, 31, 30, 30, 29, 30, 30, 30], // 2088
  [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 30, 30], // 2089
  [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 30, 30], // 2090
];
export const LAST_YEAR = FIRST_YEAR + MONTH_DAYS.length - 1;

export const BS_MONTHS = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
export const DEFAULT_TIME_ZONE = 'Asia/Kathmandu';

/** The calendar day (in `timeZone`) that an instant falls on. */
export function localDay(date, timeZone = DEFAULT_TIME_ZONE) {
  const when = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(when.getTime())) throw new RangeError('Not a valid date');
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(when);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(when);
  }
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** BS date { year, month (1–12), day } of a Gregorian calendar day. */
export function adDayToBs({ year, month, day }) {
  let days = Math.round((Date.UTC(year, month - 1, day) - FIRST_DAY_UTC) / DAY_MS);
  if (days < 0) throw new RangeError('Dates before 1 Baisakh 2080 (14 April 2023) are not in the Nepali calendar table.');
  for (let y = 0; y < MONTH_DAYS.length; y += 1) {
    for (let m = 0; m < 12; m += 1) {
      if (days < MONTH_DAYS[y][m]) return { year: FIRST_YEAR + y, month: m + 1, day: days + 1 };
      days -= MONTH_DAYS[y][m];
    }
  }
  throw new RangeError(`The Nepali calendar table ends with ${LAST_YEAR} BS. Add the next years to backend/utils/nepaliCalendar.js.`);
}

/** BS date of an instant, as the day it is in `timeZone` (Nepal by default). */
export function toBs(date, timeZone = DEFAULT_TIME_ZONE) {
  return adDayToBs(localDay(date, timeZone));
}

/** The Gregorian calendar day { year, month, day } of a BS date. */
export function bsToAdDay(year, month, day = 1) {
  const y = year - FIRST_YEAR;
  if (!Number.isInteger(y) || y < 0 || y >= MONTH_DAYS.length) {
    throw new RangeError(`BS year ${year} is not in the Nepali calendar table (${FIRST_YEAR}–${LAST_YEAR}).`);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError('BS month must be 1 to 12');
  if (!Number.isInteger(day) || day < 1 || day > MONTH_DAYS[y][month - 1]) throw new RangeError(`${BS_MONTHS[month - 1]} ${year} has ${MONTH_DAYS[y][month - 1]} days`);
  let days = day - 1;
  for (let i = 0; i < y; i += 1) days += MONTH_DAYS[i].reduce((a, b) => a + b, 0);
  for (let m = 0; m < month - 1; m += 1) days += MONTH_DAYS[y][m];
  const d = new Date(FIRST_DAY_UTC + days * DAY_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export const daysInBsMonth = (year, month) => {
  const y = year - FIRST_YEAR;
  if (y < 0 || y >= MONTH_DAYS.length || month < 1 || month > 12) throw new RangeError('Not in the Nepali calendar table');
  return MONTH_DAYS[y][month - 1];
};

/** Fiscal year of a BS date: from 1 Shrawan (month 4) to the end of Asar. Label like "2083/84". */
export function fiscalYearOf(bs) {
  const start = bs.month >= 4 ? bs.year : bs.year - 1;
  return { start, label: `${start}/${String((start + 1) % 100).padStart(2, '0')}` };
}

const pad = (n) => String(n).padStart(2, '0');
/** "2083-08-29" */
export const formatBs = (bs) => `${bs.year}-${pad(bs.month)}-${pad(bs.day)}`;
/** "29 Mangsir 2083" */
export const bsLabel = (bs) => `${bs.day} ${BS_MONTHS[bs.month - 1]} ${bs.year}`;

/**
 * The instants [from, to) that one BS month covers in `timeZone`, for listing
 * a month's invoices (VAT returns are filed per Nepali month).
 */
export function bsMonthRange(year, month, timeZone = DEFAULT_TIME_ZONE) {
  const first = bsToAdDay(year, month, 1);
  const next = month === 12 ? bsToAdDay(year + 1, 1, 1) : bsToAdDay(year, month + 1, 1);
  return { from: zonedMidnight(first, timeZone), to: zonedMidnight(next, timeZone) };
}

// Midnight of a calendar day ({ year, month, day }) in a time zone, as an instant.
export function zonedMidnight({ year, month, day }, timeZone) {
  const guess = Date.UTC(year, month - 1, day);
  // The zone's offset at that moment (Nepal is a fixed +05:45; others may vary).
  const offsetAt = (t) => {
    const p = localParts(new Date(t), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
  };
  const first = guess - offsetAt(guess);
  return new Date(guess - offsetAt(first));
}

function localParts(date, timeZone) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  const parts = fmt.formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}
