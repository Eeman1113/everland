// core/calendar.mjs: the real calendar under the game clock.
//
// Game day 1 = 2023-04-03 (Monday, start of Japan's fiscal year); date = epoch + (gameDay − 1) days, proleptic
// Gregorian. `t` is game hours; gameDay = floor(t / 24) + 1; dow = gameDay % 7 (0 = Sunday), which is exactly the real
// weekday of the date. Game hour = local wall-clock hour (JST, UTC+9, no DST).
//
// Holidays: Japan's Act on National Holidays as amended (2018 Emperor's Birthday move to Feb 23, Sports Day name,
// happy-Monday rules), equinox days by the standard astronomical approximation, substitute holidays (振替休日: a
// holiday on Sunday moves to the next day that is not a holiday) and citizens' holidays (国民の休日: a day sandwiched
// between two national holidays). Valid 1980–2150; the life runs 2023 onward.
// Sun: NOAA general solar position (fractional-year series), zenith 90.833° (refraction + solar radius).
// Moon: mean synodic month from the 2000-01-06 18:14 UTC new moon (±~0.5 day accuracy, fine for "it was nearly full").

import { hashStr } from './rng.mjs';

export const CONFIG = {
  epoch: '2023-04-03',
  tz: 'Asia/Tokyo',
  tzOffsetH: 9,
  lat: 33.22,
  lon: 132.56,
  birthYear: 1964,
  // Birthday window inside the birth year so that he was 58 on game day 1 (2023-04-03): Apr 4 … Dec 31.
  birthWindow: ['04-04', '12-31'],
  memoDays: 4096,
};

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// [name, start 'MM-DD', end 'MM-DD'] inclusive; start > end wraps the new year.
export const PERIODS = [
  ['shogatsu', '12-29', '01-03'],       // New Year holidays; many shops close
  ['omisoka', '12-31', '12-31'],        // New Year's Eve
  ['hanami', '03-25', '04-10'],         // cherry-blossom viewing (southern Shikoku)
  ['golden-week', '04-29', '05-05'],
  ['tsuyu', '06-05', '07-18'],          // nominal rainy season; climate.tsuyu(year) gives that year's actual front
  ['summer-festivals', '07-15', '08-31'],
  ['summer-holidays', '07-21', '08-31'], // school summer break
  ['obon', '08-13', '08-16'],
  ['typhoon-season', '08-01', '10-31'],
  ['bonenkai', '12-01', '12-28'],       // year-end parties
];

// ---------------------------------------------------------------- civil date arithmetic (Hinnant)
export function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
export function civilFromDays(z) {
  z += 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { year: yoe + era * 400 + (m <= 2 ? 1 : 0), month: m, dom: d };
}
export const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const weekdayOf = (dayNum) => ((dayNum + 4) % 7 + 7) % 7;   // 1970-01-01 was a Thursday
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
export const isoDate = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
export function parseDate(s) {
  const m = /^(-?\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) throw new Error(`calendar: bad date ${s}`);
  return { year: +m[1], month: +m[2], dom: +m[3] };
}
const dayNumOf = (s) => { const p = parseDate(s); return daysFromCivil(p.year, p.month, p.dom); };

// ---------------------------------------------------------------- Japanese national holidays
function nthWeekday(y, m, n, wd) {               // n-th weekday wd (0=Sun) of month m → dom
  const first = weekdayOf(daysFromCivil(y, m, 1));
  return 1 + ((wd - first + 7) % 7) + (n - 1) * 7;
}
export function vernalEquinoxDay(y) {
  if (y <= 2099) return Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  return Math.floor(21.8510 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}
export function autumnalEquinoxDay(y) {
  if (y <= 2099) return Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  return Math.floor(24.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}

const holidayCache = new Map();
/** Map 'YYYY-MM-DD' → holiday name for year y (current law). */
export function holidaysOf(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const named = new Map();                              // dayNum → name (国民の祝日 proper)
  const add = (m, d, name) => named.set(daysFromCivil(y, m, d), name);
  add(1, 1, "New Year's Day");
  add(1, nthWeekday(y, 1, 2, 1), 'Coming of Age Day');
  add(2, 11, 'National Foundation Day');
  add(2, 23, "Emperor's Birthday");
  add(3, vernalEquinoxDay(y), 'Vernal Equinox Day');
  add(4, 29, 'Showa Day');
  add(5, 3, 'Constitution Memorial Day');
  add(5, 4, 'Greenery Day');
  add(5, 5, "Children's Day");
  add(7, nthWeekday(y, 7, 3, 1), 'Marine Day');
  add(8, 11, 'Mountain Day');
  add(9, nthWeekday(y, 9, 3, 1), 'Respect for the Aged Day');
  add(9, autumnalEquinoxDay(y), 'Autumnal Equinox Day');
  add(10, nthWeekday(y, 10, 2, 1), 'Sports Day');
  add(11, 3, 'Culture Day');
  add(11, 23, 'Labour Thanksgiving Day');
  const all = new Map(named);
  // substitute holidays (振替休日)
  for (const dn of [...named.keys()].sort((a, b) => a - b)) {
    if (weekdayOf(dn) !== 0) continue;
    let s = dn + 1;
    while (all.has(s)) s++;
    all.set(s, 'Substitute Holiday');
  }
  // citizens' holidays (国民の休日): a non-holiday between two national holidays
  for (const dn of named.keys()) {
    const mid = dn + 1;
    if (!all.has(mid) && named.has(mid + 1)) all.set(mid, "Citizens' Holiday");
  }
  const out = new Map();
  for (const dn of [...all.keys()].sort((a, b) => a - b)) {
    const c = civilFromDays(dn);
    if (c.year === y) out.set(isoDate(c.year, c.month, c.dom), all.get(dn));
  }
  holidayCache.set(y, out);
  return out;
}

// ---------------------------------------------------------------- sun and moon
const RAD = Math.PI / 180;
/** NOAA sunrise/sunset for a civil date; returns local hours (tzOffsetH) or null for polar day/night. */
export function sunTimes(year, doy, lat, lon, tzOffsetH) {
  const N = isLeap(year) ? 366 : 365;
  const g = (2 * Math.PI / N) * (doy - 1);                // at local noon ≈ 12h UTC offset irrelevant at this precision
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const latR = lat * RAD;
  const cosH = Math.cos(90.833 * RAD) / (Math.cos(latR) * Math.cos(decl)) - Math.tan(latR) * Math.tan(decl);
  const noonMin = 720 - 4 * lon - eqt;                    // UTC minutes
  const noon = noonMin / 60 + tzOffsetH;
  if (cosH > 1) return { sunrise: null, sunset: null, noon, dayLength: 0 };
  if (cosH < -1) return { sunrise: null, sunset: null, noon, dayLength: 24 };
  const ha = Math.acos(cosH) / RAD;                       // degrees
  const sunrise = (noonMin - 4 * ha) / 60 + tzOffsetH;
  const sunset = (noonMin + 4 * ha) / 60 + tzOffsetH;
  return { sunrise, sunset, noon, dayLength: sunset - sunrise };
}

const SYNODIC = 29.530588853;
const NEW_MOON_JD = 2451550.1;                             // 2000-01-06 18:14 UTC
export function moonPhaseAt(dayNum, hourLocal, tzOffsetH) {
  const jd = dayNum + 2440587.5 + (hourLocal - tzOffsetH) / 24;
  const x = (jd - NEW_MOON_JD) / SYNODIC;
  return x - Math.floor(x);
}
export function moonName(p) {
  const names = ['new moon', 'waxing crescent', 'first quarter', 'waxing gibbous', 'full moon', 'waning gibbous', 'last quarter', 'waning crescent'];
  return names[Math.floor(((p * 8) + 0.5)) % 8];
}

const hhmm = (h) => {
  const m = Math.floor(((h % 24) + 24) % 24 * 60 + 1e-6);
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
};
const r3 = (x) => (x === null ? null : Math.round(x * 1000) / 1000);
const seasonOf = (m) => (m === 12 || m <= 2 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'summer' : 'autumn');
const mmdd = (m, d) => m * 100 + d;
const PERIOD_RANGES = PERIODS.map(([name, a, b]) => {
  const [am, ad] = a.split('-').map(Number), [bm, bd] = b.split('-').map(Number);
  return { name, s: mmdd(am, ad), e: mmdd(bm, bd) };
});

// ---------------------------------------------------------------- the calendar
export function createCalendar(opts = {}) {
  const o = { ...CONFIG, ...opts };
  if (opts.tz && opts.tzOffsetH === undefined) {
    o.tzOffsetH = opts.tz === 'Asia/Tokyo' ? 9 : CONFIG.tzOffsetH;
  }
  const epochDay = dayNumOf(o.epoch);
  const dayMemo = new Map();

  const gameDayOfT = (t) => Math.floor(t / 24) + 1;
  const dayNumOfGameDay = (g) => epochDay + g - 1;
  const gameDayOfDayNum = (dn) => dn - epochDay + 1;

  /** Day-level facts for a game day (memoised). Frozen: do not mutate. */
  function day(g) {
    let d = dayMemo.get(g);
    if (d) return d;
    const dn = dayNumOfGameDay(g);
    const { year, month, dom } = civilFromDays(dn);
    const date = isoDate(year, month, dom);
    const doy = dn - daysFromCivil(year, 1, 1) + 1;
    const dow = ((g % 7) + 7) % 7;
    const md = mmdd(month, dom);
    const periods = [];
    for (const p of PERIOD_RANGES) {
      const inside = p.s <= p.e ? md >= p.s && md <= p.e : md >= p.s || md <= p.e;
      if (inside) periods.push(p.name);
    }
    const holiday = holidaysOf(year).get(date) || null;
    const sun = sunTimes(year, doy, o.lat, o.lon, o.tzOffsetH);
    d = Object.freeze({
      gameDay: g, day: g, dayNum: dn, date, year, month, monthName: MONTH_NAMES[month - 1], dom, doy, dow,
      dayName: DAY_NAMES[dow], season: seasonOf(month), periods: Object.freeze(periods), holiday, isHoliday: !!holiday,
      isWeekend: dow === 0 || dow === 6, isOffDay: dow === 0 || dow === 6 || !!holiday,
      sunrise: r3(sun.sunrise), sunset: r3(sun.sunset), solarNoon: r3(sun.noon), dayLength: r3(sun.dayLength),
      daysInMonth: [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1],
      daysInYear: isLeap(year) ? 366 : 365,
    });
    if (dayMemo.size >= o.memoDays) dayMemo.clear();
    dayMemo.set(g, d);
    return d;
  }

  /** Everything about the moment t (game hours). */
  function at(t) {
    const g = gameDayOfT(t);
    const d = day(g);
    const hour = t - (g - 1) * 24;
    const sunUp = d.sunrise !== null && hour >= d.sunrise && hour < d.sunset;
    const light = d.sunrise === null ? (d.dayLength >= 24 ? 'day' : 'night')
      : hour < d.sunrise - 0.5 || hour >= d.sunset + 0.5 ? 'night'
        : hour < d.sunrise + 0.5 ? 'dawn' : hour >= d.sunset - 0.5 ? 'dusk' : 'day';
    const daylight = hour < 5 || hour >= 21 ? 'night' : hour < 11 ? 'morning' : hour < 14 ? 'noon' : hour < 18 ? 'afternoon' : 'evening';
    const moonPhase = moonPhaseAt(d.dayNum, hour, o.tzOffsetH);
    return {
      t, gameDay: d.gameDay, day: d.gameDay, date: d.date, year: d.year, month: d.month, monthName: d.monthName,
      dom: d.dom, doy: d.doy, dow: d.dow, dayName: d.dayName, hour, timeStr: hhmm(hour), season: d.season,
      periods: d.periods, holiday: d.holiday, isHoliday: d.isHoliday, isWeekend: d.isWeekend, isOffDay: d.isOffDay,
      sunrise: d.sunrise, sunset: d.sunset, solarNoon: d.solarNoon, dayLength: d.dayLength, sunUp, light, daylight,
      moonPhase, moonName: moonName(moonPhase),
    };
  }

  // ---- date ↔ game time
  const gameDayOf = (date) => gameDayOfDayNum(dayNumOf(date));
  const tOf = (date, hour = 0) => (gameDayOf(date) - 1) * 24 + hour;
  const dateOf = (g) => day(g).date;
  const holidays = (year) => Object.fromEntries(holidaysOf(year));
  const inPeriod = (t, name) => day(gameDayOfT(t)).periods.includes(name);

  // ---- birthday and age (derived, never stored)
  const [wsM, wsD] = o.birthWindow[0].split('-').map(Number), [weM, weD] = o.birthWindow[1].split('-').map(Number);
  const bStart = daysFromCivil(o.birthYear, wsM, wsD), bEnd = daysFromCivil(o.birthYear, weM, weD);
  const birthMemo = new Map();
  function birthDate(name) {
    if (birthMemo.has(name)) return birthMemo.get(name);
    const span = bEnd - bStart + 1;
    const dn = bStart + (hashStr('birthday|' + name) % span);
    const c = civilFromDays(dn);
    const b = Object.freeze({ year: c.year, month: c.month, dom: c.dom, date: isoDate(c.year, c.month, c.dom), doy: dn - daysFromCivil(c.year, 1, 1) + 1 });
    birthMemo.set(name, b);
    return b;
  }
  function ageAt(t, name) {
    const b = birthDate(name);
    const d = day(gameDayOfT(t));
    let age = d.year - b.year;
    if (d.month < b.month || (d.month === b.month && d.dom < b.dom)) age--;
    return age;
  }
  function birthdayIn(year, b) {
    // Feb 29 birthdays fall on Feb 28 in common years
    const dom = b.month === 2 && b.dom === 29 && !isLeap(year) ? 28 : b.dom;
    return isoDate(year, b.month, dom);
  }
  /** The next birthday on or after t's date: { date, gameDay, t (00:00 of that day), age (turning), inDays }. */
  function nextBirthday(t, name) {
    const b = birthDate(name);
    const d = day(gameDayOfT(t));
    let y = d.year;
    let date = birthdayIn(y, b);
    if (date < d.date) { y++; date = birthdayIn(y, b); }
    const g = gameDayOf(date);
    return { date, gameDay: g, t: (g - 1) * 24, age: y - b.year, inDays: g - d.gameDay };
  }
  const isBirthday = (t, name) => nextBirthday(t, name).inDays === 0;

  // self-check: the game weekday must equal the real weekday of the date
  if (weekdayOf(dayNumOfGameDay(1)) !== 1 % 7) {
    // not fatal for other epochs, but the contract's epoch is a Monday
    if (o.epoch === CONFIG.epoch) throw new Error('calendar: epoch weekday mismatch');
  }

  return {
    config: Object.freeze({ ...o }),
    at, day, gameDayOf, tOf, dateOf, holidays, inPeriod,
    birthDate, ageAt, nextBirthday, isBirthday,
    gameDayOfT, epochDayNum: epochDay,
  };
}
