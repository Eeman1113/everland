// Dates for memory. Game time t is in game hours; game day 1 = 2023-04-03 (Monday) per CONTRACT.md.
// If the host injects `deps.calendar`, its holiday names are used; the arithmetic below is the contract's own, so
// memory dates never depend on whether the calendar module is loaded.

export const EPOCH_UTC = Date.UTC(2023, 3, 3); // 2023-04-03
const DAY_MS = 86400000;
export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');

export const dayOf = (t) => Math.floor(t / 24) + 1;
/** The 'evening day': a day runs 05:00 → 05:00, so a reflection at 01:00 belongs to the day before. */
export const lifeDayOf = (t) => Math.floor((t - 5) / 24) + 1;

export function dateOfDay(day) {
  const d = new Date(EPOCH_UTC + (day - 1) * DAY_MS);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, dd = d.getUTCDate();
  return { day, y, m, d: dd, dow: day % 7, ymd: `${y}-${pad(m)}-${pad(dd)}`, month: `${y}-${pad(m)}`, md: `${pad(m)}-${pad(dd)}` };
}

export function season(m) { return m >= 3 && m <= 5 ? 'spring' : m >= 6 && m <= 8 ? 'summer' : m >= 9 && m <= 11 ? 'autumn' : 'winter'; }

export function timeOfDay(h) {
  return h < 5 ? 'night' : h < 8 ? 'early morning' : h < 11 ? 'morning' : h < 14 ? 'midday' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night';
}

/** Everything memory needs about a moment. */
export function at(t, calendar = null) {
  const day = dayOf(t), base = dateOfDay(day), h = ((t % 24) + 24) % 24;
  const out = { t, ...base, hour: h, season: season(base.m), tod: timeOfDay(h), week: weekKey(day) };
  if (calendar?.at) { try { const c = calendar.at(t); if (c?.holiday) out.holiday = c.holiday; if (c?.season && typeof c.season === 'string') out.seasonName = c.season; } catch { /* the calendar is optional */ } }
  return out;
}

/** Weeks run Monday → Sunday. Game day 1 is a Monday, so week n covers days 7n+1 … 7n+7. */
export const weekIndex = (day) => Math.floor((day - 1) / 7);
export function weekKey(day) { return `W${dateOfDay(weekIndex(day) * 7 + 1).ymd}`; }
export function weekRange(day) { const s = weekIndex(day) * 7 + 1; return [s, s + 6]; }
/** First and last game day of the calendar month containing `day`. */
export function monthRange(day) {
  const { y, m } = dateOfDay(day);
  const first = Math.round((Date.UTC(y, m - 1, 1) - EPOCH_UTC) / DAY_MS) + 1;
  const last = Math.round((Date.UTC(y, m, 1) - EPOCH_UTC) / DAY_MS);
  return [first, last];
}
export function yearRange(day) {
  const { y } = dateOfDay(day);
  return [Math.round((Date.UTC(y, 0, 1) - EPOCH_UTC) / DAY_MS) + 1, Math.round((Date.UTC(y + 1, 0, 1) - EPOCH_UTC) / DAY_MS)];
}
export const dayOfYmd = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - EPOCH_UTC) / DAY_MS) + 1; };

/** "Tue 14 Nov 2023" */
export function longDate(day) { const d = dateOfDay(day); return `${DOW[d.dow]} ${d.d} ${MONTHS[d.m - 1].slice(0, 3)} ${d.y}`; }
export function monthName(day) { const d = dateOfDay(day); return `${MONTHS[d.m - 1]} ${d.y}`; }

/** Human duration between two game days, computed from dates (never stored): "3 years and 8 months". */
export function duration(fromDay, toDay) {
  const a = dateOfDay(fromDay), b = dateOfDay(toDay);
  let months = (b.y - a.y) * 12 + (b.m - a.m); if (b.d < a.d) months--;
  const days = toDay - fromDay;
  if (months >= 12) { const y = Math.floor(months / 12), m = months % 12; return `${y} year${y > 1 ? 's' : ''}${m ? ` and ${m} month${m > 1 ? 's' : ''}` : ''}`; }
  if (months >= 2) return `${months} months`;
  if (days >= 14) return `${Math.floor(days / 7)} weeks`;
  if (days >= 2) return `${days} days`;
  return days === 1 ? 'a day' : 'today';
}

/** How a memory's date reads from `nowDay`: "yesterday", "last Tuesday", "in March", "in spring 2024". */
export function relative(day, nowDay) {
  const d = dateOfDay(day), n = dateOfDay(nowDay), gap = nowDay - day;
  if (gap <= 0) return 'today';
  if (gap === 1) return 'yesterday';
  if (gap < 7) return `last ${DOW[d.dow]}`;
  if (gap < 28) return `${Math.round(gap / 7)} week${gap >= 11 ? 's' : ''} ago`;
  if (d.y === n.y) return `in ${MONTHS[d.m - 1]}`;
  if (gap < 365 * 2) return `in ${MONTHS[d.m - 1]} ${d.y}`;
  return `in ${season(d.m)} ${d.y}`;
}

/** Contract: born 1964, day of year from hash('birthday|' + name), so he was 58 at genesis (2023-04-03). */
export function birthDate(name, hash) {
  const h = parseInt(hash(`birthday|${name}`), 16);
  // He must be 58 on 2023-04-03, i.e. born between 1964-04-04 and 1965-04-03; the contract fixes the year at 1964,
  // so the birthday falls between 04-04 and 12-31 of 1964.
  const start = Date.UTC(1964, 3, 4), span = Math.round((Date.UTC(1965, 0, 1) - start) / DAY_MS);
  const d = new Date(start + (h % span) * DAY_MS);
  return { y: 1964, m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}
export function ageOn(day, bd) { const n = dateOfDay(day); return n.y - bd.y - ((n.m < bd.m || (n.m === bd.m && n.d < bd.d)) ? 1 : 0); }
