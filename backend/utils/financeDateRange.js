// Finance periods are whole calendar days in Nepal time (UTC+5:45, no daylight
// saving), the same way the dashboard counts them: "Last 7 days" is today plus
// the six days before it, from Nepal midnight until now.

export const NPT_OFFSET_MS = (5 * 60 + 45) * 60 * 1000;
const DAY_MS = 86400000;
const RANGE_DAYS = { "7d": 7, "30d": 30, "90d": 90 };

/** Nepal calendar date ("2026-11-29") of an instant. */
export const nepalDayKey = (date) => new Date(new Date(date).getTime() + NPT_OFFSET_MS).toISOString().slice(0, 10);

/** The instant Nepal midnight starts on the given "YYYY-MM-DD". */
const nepalMidnight = (key) => new Date(Date.parse(`${key}T00:00:00Z`) - NPT_OFFSET_MS);

const validKey = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value.slice(0, 10)));

export const resolveFinanceDateRange = (query = {}, now = new Date()) => {
  const { dateRange, dateFrom, dateTo } = query;
  const todayKey = nepalDayKey(now);
  let endDate = now;
  if (validKey(dateTo) && dateTo.slice(0, 10) < todayKey) {
    endDate = new Date(nepalMidnight(dateTo.slice(0, 10)).getTime() + DAY_MS - 1);
  }
  let startDate;
  if (validKey(dateFrom)) {
    startDate = nepalMidnight(dateFrom.slice(0, 10));
  } else {
    const days = RANGE_DAYS[dateRange] || 30;
    startDate = new Date(nepalMidnight(nepalDayKey(endDate)).getTime() - (days - 1) * DAY_MS);
  }
  if (startDate > endDate) startDate = nepalMidnight(nepalDayKey(endDate));

  // Every Nepal day in the period, oldest first, so charts can show quiet days as zero.
  const dayKeys = [];
  for (let t = startDate.getTime(); t <= endDate.getTime(); t += DAY_MS) dayKeys.push(nepalDayKey(t));
  return { startDate, endDate, dayKeys };
};
