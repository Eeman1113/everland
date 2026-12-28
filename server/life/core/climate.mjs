// core/climate.mjs: deterministic seasonal weather for a mild Shikoku coastal town (Uwajima template).
//
// Everything is a pure function of (seed, time): no stored state. Same seed + same t → the same sky after any restart.
//
// Model
// - Wet days (≥ 1 mm) follow a first-order wet/dry Markov chain with per-month persistence (fronts last 1–3 days), its
//   stationary frequency set from the JMA monthly rain-day normals. The chain runs continuously from 2000-01-01 (only one
//   bit per day is carried, cached per year), so there is no seam at New Year.
// - Tsuyu (the baiu front) has a per-year onset/end (nominal Jun 5 / Jul 18, ±~1 week); inside it wet days are more
//   frequent and outside it less, keeping June/July totals on their normals.
// - Wet-day amounts: 1 mm + exponential, mean set from the monthly rainfall normal. The rain falls in a window of hours
//   (fronts spanning midnight are continuous), with a smooth hourly profile.
// - Temperature: smooth climatology through the monthly means (nodes solved so each month averages to its normal),
//   plus multi-scale smooth anomalies (value noise), plus regime effects (wet: cooler days / milder nights; clear: wider
//   range). Diurnal curve: minimum at sunrise, maximum at 14:30, continuous across midnight.
// - Humidity from a daily dew point; wind with a sea breeze, winter monsoon and fronts; cloud by regime with ramps
//   before and after rain.
// - Typhoons: 0–3 near passes a year (mean 1.2), late July–October, peaking Aug–Sep, each a Gaussian burst of rain and
//   wind over ~1–2 days, visible in forecasts 5 days ahead.
// Validate with: node server/life/test/core.test.mjs (prints 30-year monthly statistics vs normals).

import { createRng } from './rng.mjs';
import { daysFromCivil, civilFromDays, isLeap, isoDate } from './calendar.mjs';

// JMA 1991–2020 normals, Uwajima. Temps and rain days ≥1 mm as given by the owner; monthly rainfall for months other
// than Jun (286) and Sep (216) are approximations consistent with the 1,728 mm annual total.
export const NORMALS = {
  tempC:    [7.0, 7.6, 10.7, 15.3, 19.5, 22.8, 26.8, 27.7, 24.5, 19.3, 14.1, 9.1],
  rainDays: [9.2, 8.6, 10.9, 9.3, 8.7, 13.3, 10.8, 8.8, 9.9, 7.3, 7.6, 8.9],
  rainMm:   [61.8, 79.5, 125.8, 140.5, 160.3, 286.5, 236.9, 147.5, 216.1, 116.2, 89.3, 67.4],
  // approximate: mean daily range (max − min), relative humidity %, mean wind m/s
  rangeC:   [7.8, 8.0, 8.4, 8.6, 8.4, 7.2, 7.8, 9.4, 8.4, 8.4, 8.4, 8.0],
  rh:       [63, 63, 65, 68, 73, 81, 82, 79, 76, 71, 69, 65],
  windMs:   [3.0, 3.0, 3.0, 2.8, 2.6, 2.5, 2.6, 2.6, 2.6, 2.6, 2.7, 2.9],
};

export const CONFIG = {
  anchorYear: 2000,
  persistence: [0.45, 0.45, 0.5, 0.5, 0.52, 0.6, 0.6, 0.5, 0.55, 0.5, 0.45, 0.45], // P(wet | wet yesterday)
  tsuyu: { onset: [6, 5], end: [7, 18], sdDays: 6, boost: 1.15 },
  typhoon: {
    countCdf: [0.25, 0.65, 0.9, 1.0],                  // P(n ≤ 0,1,2,3) → mean 1.2 passes a year
    monthShare: { 7: 0.1, 8: 0.35, 9: 0.4, 10: 0.15 },
    meanMm: 130, wetDaysPer: 2.0, sigmaH: 8, announceH: 120,
  },
  anomaly: { slowSd: 1.6, slowScale: 7, fastSd: 0.9, fastScale: 2 },
  drizzleProb: 0.16,                                    // a dry overcast day with a trace (< 1 mm)
  tMaxHour: 14.5,
  heavyMmH: 4, drizzleMmH: 0.5,
};

const DIM = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const CUM = DIM.reduce((a, d, i) => (a.push(a[i] + d), a), [0]);
const MID = DIM.map((d, i) => CUM[i] + d / 2);          // month mid-points on a 365-day template

// Periodic piecewise-linear interpolation through 12 nodes at month mid-points; x in [0,365).
function interp(nodes, x) {
  let i = 11;
  for (let k = 0; k < 12; k++) if (x < MID[k]) { i = k - 1; break; }
  const a = (i + 12) % 12, b = (i + 1) % 12;
  const xa = i < 0 ? MID[11] - 365 : MID[a];
  const xb = i === 11 ? MID[0] + 365 : MID[b];
  const f = (x - xa) / (xb - xa);
  return nodes[a] + (nodes[b] - nodes[a]) * f;
}
// Solve node values so that each month's average of the interpolation equals the target.
function solveNodes(target) {
  const nodes = target.slice();
  for (let it = 0; it < 60; it++) {
    for (let m = 0; m < 12; m++) {
      let s = 0;
      for (let d = 0; d < DIM[m]; d++) s += interp(nodes, CUM[m] + d + 0.5);
      nodes[m] += target[m] - s / DIM[m];
    }
  }
  return nodes;
}
const T_NODES = solveNodes(NORMALS.tempC);

const erf = (x) => {                                     // Abramowitz–Stegun 7.1.26
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
};
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const smooth = (f) => f * f * (3 - 2 * f);
const dewPoint = (T, rh) => { const g = Math.log(rh / 100) + 17.62 * T / (243.12 + T); return 243.12 * g / (17.62 - g); };
const rhFrom = (T, Td) => 100 * Math.exp(17.62 * Td / (243.12 + Td) - 17.62 * T / (243.12 + T));

function feelsLike(T, rh, w) {
  if (T >= 27 && rh >= 40) {                            // NOAA heat index (Rothfusz), °F internally
    const F = T * 9 / 5 + 32;
    const HI = -42.379 + 2.04901523 * F + 10.14333127 * rh - 0.22475541 * F * rh - 6.83783e-3 * F * F
      - 5.481717e-2 * rh * rh + 1.22874e-3 * F * F * rh + 8.5282e-4 * F * rh * rh - 1.99e-6 * F * F * rh * rh;
    return (HI - 32) * 5 / 9;
  }
  const v = w * 3.6;
  if (T <= 10 && v > 4.8) return 13.12 + 0.6215 * T - 11.37 * v ** 0.16 + 0.3965 * T * v ** 0.16;
  return T;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

export function createClimate({ seed = 'everland', calendar, rng } = {}) {
  if (!calendar) throw new Error('createClimate: calendar required');
  const R = rng ? rng.fork('climate') : createRng(`${seed}/climate`);
  const C = CONFIG;

  // ---------------------------------------------------------------- per-year structure (tsuyu, typhoons)
  const yearMeta = new Map();
  function meta(Y) {
    let m = yearMeta.get(Y);
    if (m) return m;
    const jan1 = daysFromCivil(Y, 1, 1);
    const onset = daysFromCivil(Y, C.tsuyu.onset[0], C.tsuyu.onset[1]) + Math.round(clamp(R.normal(0, C.tsuyu.sdDays, 'tsuyu', 'on', Y), -14, 14));
    const end = daysFromCivil(Y, C.tsuyu.end[0], C.tsuyu.end[1]) + Math.round(clamp(R.normal(0, C.tsuyu.sdDays + 1, 'tsuyu', 'end', Y), -16, 16));
    // typhoons
    const uc = R.u('typhoon', 'count', Y);
    let n = C.typhoon.countCdf.findIndex((p) => uc < p);
    if (n < 0) n = C.typhoon.countCdf.length - 1;
    const shares = Object.entries(C.typhoon.monthShare);
    const typhoons = [];
    for (let k = 0; k < n; k++) {
      const mo = Number(R.weighted(shares, 'typhoon', 'month', Y, k));
      const lo = mo === 7 ? 15 : 1, hi = mo === 10 ? 25 : DIM[mo - 1];
      let dn = daysFromCivil(Y, mo, R.int(lo, hi, 'typhoon', 'dom', Y, k));
      while (typhoons.some((ty) => Math.abs(ty.dn - dn) < 5)) dn += 6;
      const peakHour = R.range(0, 24, 'typhoon', 'hour', Y, k);
      const dist = R.range(30, 280, 'typhoon', 'dist', Y, k);
      const strength = clamp(1 - dist / 320 + R.normal(0, 0.12, 'typhoon', 'str', Y, k), 0.15, 1);
      typhoons.push({
        dn, peakHour, distanceKm: Math.round(dist),
        mm: Math.round(50 + 170 * strength * (0.6 + 0.8 * R.u('typhoon', 'mm', Y, k))),
        windMs: r1(10 + 20 * strength),
        pressureHPa: Math.round(990 - 45 * strength),
      });
    }
    typhoons.sort((a, b) => a.dn - b.dn);
    typhoons.forEach((ty, i) => {
      const c = civilFromDays(ty.dn);
      // JMA numbers typhoons in order of formation each year; a plausible ordinal for the date
      const base = Math.max(1, Math.round(1 + (ty.dn - daysFromCivil(Y, 5, 1)) / 9 + R.u('typhoon', 'no', Y, i) * 3));
      ty.no = Math.max(base, i ? typhoons[i - 1].no + 1 : 1);
      ty.name = `Typhoon No. ${ty.no}`;
      ty.date = isoDate(c.year, c.month, c.dom);
      ty.peakT = (ty.dn - calendar.epochDayNum) * 24 + ty.peakHour;          // game hours
      ty.id = `ty-${Y}-${ty.no}`;
    });
    m = { Y, jan1, days: isLeap(Y) ? 366 : 365, tsuyuOn: onset, tsuyuEnd: end, typhoons };
    yearMeta.set(Y, m);
    return m;
  }

  // expected typhoon contribution per month (wet days, mm) to subtract from the regime targets
  const meanCount = C.typhoon.countCdf.reduce((s, p, i, a) => s + i * (p - (i ? a[i - 1] : 0)), 0);
  const tyDays = new Array(12).fill(0), tyMm = new Array(12).fill(0);
  for (const [mo, sh] of Object.entries(C.typhoon.monthShare)) {
    tyDays[mo - 1] = meanCount * C.typhoon.wetDaysPer * sh;
    tyMm[mo - 1] = meanCount * C.typhoon.meanMm * sh;
  }
  const PI_M = NORMALS.rainDays.map((d, i) => (d - tyDays[i]) / DIM[i]);
  const MU_M = NORMALS.rainMm.map((mm, i) => (mm - tyMm[i]) / (NORMALS.rainDays[i] - tyDays[i]));

  // tsuyu redistribution for June/July of year Y → { in, out } wet frequency per month index 5/6
  function tsuyuSplit(Y, mi) {
    const M = meta(Y);
    const first = daysFromCivil(Y, mi + 1, 1), last = first + DIM[mi] - 1;
    const a = Math.max(first, M.tsuyuOn), b = Math.min(last, M.tsuyuEnd);
    const f = b >= a ? (b - a + 1) / DIM[mi] : 0;
    const pi = PI_M[mi];
    if (f <= 0) return { in: pi, out: pi };
    if (f >= 1) return { in: pi, out: pi };
    let pin = Math.min(0.75, pi * (mi === 5 ? C.tsuyu.boost : C.tsuyu.boost + 0.2));
    let pout = (pi - f * pin) / (1 - f);
    if (pout < 0.08) { pout = 0.08; pin = (pi - (1 - f) * pout) / f; }
    return { in: pin, out: pout };
  }
  function wetProb(Y, dn, mi) {
    if (mi === 5 || mi === 6) {
      const M = meta(Y);
      const s = tsuyuSplit(Y, mi);
      return dn >= M.tsuyuOn && dn <= M.tsuyuEnd ? s.in : s.out;
    }
    if (mi === 4) {                                       // late-May fronts if tsuyu starts early
      const M = meta(Y);
      if (dn >= M.tsuyuOn) return Math.min(0.6, PI_M[5]);
    }
    return PI_M[mi];
  }

  // ---------------------------------------------------------------- the wet/dry chain (continuous from anchor)
  const wetCache = new Map();                            // Y → Uint8Array
  function wetSeries(Y) {
    let w = wetCache.get(Y);
    if (w) return w;
    if (Y < C.anchorYear) {
      w = runChain(Y, R.u('wet', 'init', Y) < PI_M[0] ? 1 : 0);
    } else {
      // walk forward from the latest cached year (or the anchor)
      let y0 = C.anchorYear;
      for (let y = Y - 1; y >= C.anchorYear; y--) if (wetCache.has(y)) { y0 = y + 1; break; }
      let prev = y0 === C.anchorYear ? (R.u('wet', 'init', y0) < PI_M[0] ? 1 : 0) : wetCache.get(y0 - 1)[wetCache.get(y0 - 1).length - 1];
      for (let y = y0; y <= Y; y++) {
        const s = runChain(y, prev);
        wetCache.set(y, s);
        prev = s[s.length - 1];
      }
      w = wetCache.get(Y);
    }
    wetCache.set(Y, w);
    return w;
  }
  function runChain(Y, prev) {
    const M = meta(Y);
    const out = new Uint8Array(M.days);
    for (let i = 0; i < M.days; i++) {
      const dn = M.jan1 + i;
      const mi = civilFromDays(dn).month - 1;
      const pi = wetProb(Y, dn, mi);
      const p11 = C.persistence[mi];
      const p01 = clamp(pi * (1 - p11) / (1 - pi), 0, 1);
      const p = prev ? p11 : p01;
      prev = R.u('wet', dn) < p ? 1 : 0;
      out[i] = prev;
    }
    return out;
  }
  const yearOf = (dn) => civilFromDays(dn).year;
  function baseWet(dn) {
    const Y = yearOf(dn);
    return wetSeries(Y)[dn - meta(Y).jan1] === 1;
  }

  // ---------------------------------------------------------------- typhoon rain/wind as functions of t
  function typhoonsNear(t, beforeH = C.typhoon.announceH, afterH = 24) {
    const g = Math.floor(t / 24) + 1;
    const Y = calendar.day(g).year;
    const out = [];
    for (const y of [Y - 1, Y, Y + 1]) {
      for (const ty of meta(y).typhoons) if (t >= ty.peakT - beforeH && t <= ty.peakT + afterH) out.push(ty);
    }
    return out;
  }
  const tyCentre = (ty) => ty.peakT - 2;                 // rain leads the closest approach a little
  function typhoonRate(ty, t) {                          // mm/h
    const s = C.typhoon.sigmaH, x = (t - tyCentre(ty)) / s;
    return ty.mm / (Math.sqrt(Math.PI) * s) * Math.exp(-x * x);
  }
  function typhoonMmBetween(ty, t0, t1) {
    const s = C.typhoon.sigmaH, c = tyCentre(ty);
    return ty.mm / 2 * (erf((t1 - c) / s) - erf((t0 - c) / s));
  }
  function typhoonWind(ty, t) {
    const x = (t - ty.peakT) / 10;
    return ty.windMs * Math.exp(-x * x);
  }

  // ---------------------------------------------------------------- daily rows
  const rowCache = new Map();
  function row(dn) {
    let r = rowCache.get(dn);
    if (r) return r;
    const c = civilFromDays(dn);
    const Y = c.year, mi = c.month - 1;
    const M = meta(Y);
    const doy = dn - M.jan1;
    const x = (doy + 0.5) * 365 / M.days;
    const wet = baseWet(dn);
    const prevWet = baseWet(dn - 1), nextWet = baseWet(dn + 1);
    const inTsuyu = dn >= M.tsuyuOn && dn <= M.tsuyuEnd;
    // regime
    let regime = 'rain';
    let mm = 0, rs = 0, re = 0, rate = 0, drizzle = false;
    if (wet) {
      mm = 1 + (MU_M[mi] - 1) * -Math.log(1 - R.u('mm', dn) * 0.9999);
      // a front spanning midnight: both days agree because the link is keyed by the later day
      const fromMidnight = prevWet && R.u('link', dn) < 0.5;
      const toMidnight = nextWet && R.u('link', dn + 1) < 0.5;
      const dur = clamp(2 + mm / 4 + R.range(0, 5, 'dur', dn), 2, 20);
      if (fromMidnight && toMidnight) { rs = 0; re = 24; } else if (fromMidnight) { rs = 0; re = dur; } else if (toMidnight) { rs = 24 - dur; re = 24; } else { rs = R.range(0, 24 - dur, 'rs', dn); re = rs + dur; }
      rate = mm / (re - rs);
    } else {
      const pc = mi === 5 || mi === 6 ? (inTsuyu ? 0.65 : 0.45) : mi === 11 || mi <= 1 ? 0.28 : 0.38;
      const overcast = R.u('overcast', dn) < pc;
      regime = overcast ? 'cloudy' : 'clear';
      if (overcast && R.u('drizzle', dn) < C.drizzleProb * (inTsuyu ? 2 : 1)) {
        drizzle = true;
        rs = R.range(3, 19, 'drs', dn);
        re = rs + R.range(1.5, 4, 'drd', dn);
        mm = R.range(0.2, 0.9, 'drmm', dn);
        rate = mm / (re - rs);
      }
    }
    // typhoon contributions to this day's total
    const t0 = (dn - calendar.epochDayNum) * 24;
    let tyMmDay = 0;
    for (const y of [Y - 1, Y, Y + 1]) for (const ty of meta(y).typhoons) {
      if (Math.abs(ty.peakT - t0 - 12) < 72) tyMmDay += typhoonMmBetween(ty, t0, t0 + 24);
    }
    const totalMm = mm + tyMmDay;
    const isWet = totalMm >= 1;
    if (tyMmDay >= 5) regime = 'typhoon';
    // temperature
    const an = C.anomaly;
    const noise = (scale, key) => {
      const p = dn / scale, i = Math.floor(p), f = smooth(p - i);
      const a = R.normal(0, 1, key, i), b = R.normal(0, 1, key, i + 1);
      return a + (b - a) * f;
    };
    const clim = interp(T_NODES, x);
    const bias = 0.5 * PI_M[mi] + 0.05;                  // removes the mean regime offset below
    const mean = clim + bias + an.slowSd * noise(an.slowScale, 'tslow') + an.fastSd * noise(an.fastScale, 'tfast');
    const range = NORMALS.rangeC[mi] * (isWet ? 0.62 : regime === 'clear' ? 1.15 : 0.9) * (1 + R.normal(0, 0.08, 'range', dn));
    const shift = isWet ? -0.5 : regime === 'clear' ? 0 : -0.1;
    const tmax = mean + shift + range / 2, tmin = mean + shift - range / 2;
    // humidity, wind
    const rhDay = clamp(NORMALS.rh[mi] + (isWet ? 12 : regime === 'clear' ? -6 : 3) + R.normal(0, 4, 'rh', dn), 30, 97);
    const td = dewPoint(mean + shift, rhDay);
    const winter = mi === 11 || mi <= 1;
    const wind = NORMALS.windMs[mi] * Math.exp(R.normal(-0.04, 0.28, 'wind', dn)) * (isWet ? 1.35 : 1) * (winter && regime === 'clear' ? 1.2 : 1);
    const dir = (winter ? 315 : mi >= 5 && mi <= 7 ? 200 : 250) + (isWet ? -70 : 0) + R.normal(0, 25, 'wdir', dn);
    const cloudBase = isWet ? R.range(0.75, 0.9, 'cl', dn) : regime === 'cloudy' ? R.range(0.6, 0.9, 'cl', dn) : R.range(0.05, 0.4, 'cl', dn);
    r = {
      dn, date: isoDate(c.year, c.month, c.dom), year: Y, month: c.month, wet: isWet, regime, drizzle,
      mm: totalMm, baseMm: mm, rs, re, rate, tmin, tmax, td, wind, dir, cloudBase, inTsuyu,
      sunrise: null,
    };
    if (rowCache.size > 2000) rowCache.clear();
    rowCache.set(dn, r);
    return r;
  }
  const dnOfT = (t) => calendar.epochDayNum + Math.floor(t / 24);

  function sunriseOf(dn) {
    return calendar.day(dn - calendar.epochDayNum + 1).sunrise ?? 6;
  }
  function tempAt(dn, h) {
    const d = row(dn), sr = sunriseOf(dn), tx = C.tMaxHour;
    if (h < sr) {
      const p = row(dn - 1);
      const span = sr + 24 - tx;
      return d.tmin + (p.tmax - d.tmin) * (1 + Math.cos(Math.PI * (h + 24 - tx) / span)) / 2;
    }
    if (h < tx) return d.tmin + (d.tmax - d.tmin) * (1 - Math.cos(Math.PI * (h - sr) / (tx - sr))) / 2;
    const n = row(dn + 1), srn = sunriseOf(dn + 1);
    const span = srn + 24 - tx;
    return n.tmin + (d.tmax - n.tmin) * (1 + Math.cos(Math.PI * (h - tx) / span)) / 2;
  }
  function baseRateAt(d, h) {
    if (!(d.rate > 0) || h < d.rs || h >= d.re) return 0;
    const dur = d.re - d.rs, f = (h - d.rs) / dur;
    const prof = (1 + 0.6 * Math.sin(Math.PI * f)) / (1 + 0.6 * 2 / Math.PI);
    const wob = 0.7 + 0.6 * R.u('wob', d.dn, Math.floor(h));
    return d.rate * prof * wob;
  }

  // ---------------------------------------------------------------- public: state(t)
  let lastT = NaN, lastS = null;
  function state(t) {
    if (t === lastT) return lastS;
    const dn = dnOfT(t), h = t - Math.floor(t / 24) * 24;
    const d = row(dn);
    let rate = baseRateAt(d, h);
    let wind = d.wind * (1 + 0.35 * Math.sin(Math.PI * clamp((h - 9) / 10, 0, 1))) * (h < 6 || h > 21 ? 0.8 : 1);
    let dir = d.dir;
    let typhoon;
    const tys = typhoonsNear(t);
    for (const ty of tys) {
      rate += typhoonRate(ty, t);
      const tw = typhoonWind(ty, t);
      if (tw > wind) { wind = tw; dir = ty.peakT > t ? 100 : 250; }
      const dt = ty.peakT - t;
      const phase = dt > 30 ? 'forecast' : dt > 6 ? 'approaching' : dt > -6 ? 'passing' : 'departing';
      const tw2 = typhoonWind(ty, t);
      typhoon = {
        id: ty.id, no: ty.no, name: ty.name, phase, etaH: r1(dt), peakT: r2(ty.peakT),
        distanceKm: Math.round(ty.distanceKm + 18 * Math.abs(dt)), closestKm: ty.distanceKm, pressureHPa: ty.pressureHPa,
        warning: tw2 >= 20 ? 'storm-warning' : tw2 >= 12 || typhoonRate(ty, t) >= 10 ? 'warning' : phase === 'forecast' ? 'none' : 'advisory',
      };
    }
    // cloud with ramps before/after rain windows
    let cloud = d.cloudBase;
    if (d.rate > 0 && !d.drizzle) {
      if (h >= d.rs && h < d.re) cloud = Math.max(cloud, 0.92);
      else if (h < d.rs) cloud = Math.max(cloud, 0.92 - 0.06 * (d.rs - h));
      else cloud = Math.max(cloud * 0.8, 0.92 - 0.1 * (h - d.re));
    } else if (d.drizzle && h >= d.rs - 1 && h < d.re + 1) cloud = Math.max(cloud, 0.9);
    const n = row(dn + 1);
    if (n.wet && n.rs < 6 && h > 18) cloud = Math.max(cloud, 0.9 - 0.08 * (24 + n.rs - h));
    if (d.month >= 6 && d.month <= 9 && h >= 12 && h < 17 && d.regime === 'clear') cloud += 0.12;
    if (rate > 0.05) cloud = Math.max(cloud, 0.88);
    cloud = clamp(cloud, 0, 1);
    // temperature, humidity
    let T = tempAt(dn, h);
    if (rate > 1) T -= Math.min(1.5, rate * 0.15);
    let rh = clamp(rhFrom(T, d.td), 25, 99);
    if (rate > 0.05) rh = Math.max(rh, Math.min(99, 88 + rate * 2));
    const precip = rate < 0.05 ? 'none' : rate < C.drizzleMmH ? 'drizzle' : rate < C.heavyMmH ? 'rain' : 'heavy';
    const snow = precip !== 'none' && T <= 1.5;
    const label = precip !== 'none' ? 'rain' : cloud >= 0.6 ? 'cloudy' : 'clear';
    const s = {
      t, tempC: r1(T), feelsC: r1(feelsLike(T, rh, wind)), humidity: Math.round(rh), windMs: r1(wind), gustMs: r1(wind * 1.6),
      windDir: compass(dir), cloud: r2(cloud), precip, rainMm: r2(rate), label, snow,
      dayMinC: r1(d.tmin), dayMaxC: r1(d.tmax), regime: d.regime,
    };
    if (typhoon) s.typhoon = typhoon;
    lastT = t; lastS = s;
    return s;
  }

  /** Daily truth for the observer: { date, tminC, tmaxC, rainMm, wet, regime, tsuyu, typhoon? }. */
  function daySummary(t) {
    const dn = dnOfT(t), d = row(dn);
    const out = { date: d.date, tminC: r1(d.tmin), tmaxC: r1(d.tmax), rainMm: r1(d.mm), wet: d.wet, regime: d.regime, tsuyu: d.inTsuyu };
    const t0 = (dn - calendar.epochDayNum) * 24;
    const ty = typhoonsNear(t0 + 12, 36, 36)[0];
    if (ty) out.typhoon = { id: ty.id, name: ty.name, peakT: r2(ty.peakT) };
    return out;
  }

  // ---------------------------------------------------------------- forecasts (what TV/phone would say)
  // MISS[lead]: chance the forecaster's view of that day is wrong (replaced by a climatological guess)
  const MISS = [0.03, 0.08, 0.15, 0.25, 0.35, 0.45, 0.52, 0.58, 0.62, 0.65];
  function forecast(t, days = 7) {
    const g = Math.floor(t / 24) + 1, h = t - (g - 1) * 24;
    // issued at 05:00, 11:00, 17:00 local
    let ig = g, ih = h < 5 ? 17 : h < 11 ? 5 : h < 17 ? 11 : 17;
    if (h < 5) ig = g - 1;
    const issuedT = (ig - 1) * 24 + ih;
    const out = [];
    for (let k = 0; k < days; k++) {
      const tg = g + k, dn = calendar.epochDayNum + tg - 1, d = row(dn), cd = calendar.day(tg);
      const lead = Math.min(MISS.length - 1, tg - ig);
      const sk = 1 - MISS[lead];
      const mi = d.month - 1;
      let truth = d.wet ? 1 : d.drizzle ? 0.3 : 0;
      if (R.u('fc', 'miss', issuedT, tg) < MISS[lead]) truth = R.u('fc', 'guess', issuedT, tg) < PI_M[mi] ? 1 : 0;
      let pop = sk * truth + (1 - sk) * PI_M[mi] + R.normal(0, 0.1 * (1 - sk) + 0.03, 'fc', 'pop', issuedT, tg);
      pop = clamp(Math.round(pop * 10) * 10, 0, 100);
      const hi = d.tmax + R.normal(0, 0.6 + 0.3 * lead, 'fc', 'hi', issuedT, tg);
      const lo = d.tmin + R.normal(0, 0.6 + 0.3 * lead, 'fc', 'lo', issuedT, tg);
      const cl = clamp(sk * d.cloudBase + (1 - sk) * 0.55 + R.normal(0, 0.1, 'fc', 'cl', issuedT, tg), 0, 1);
      let label, text;
      if (pop >= 60) {
        label = hi <= 3 ? 'snow' : d.mm >= 30 && lead <= 2 ? 'heavy-rain' : 'rain';
        text = label === 'snow' ? 'Snow' : label === 'heavy-rain' ? 'Heavy rain' : cl > 0.85 ? 'Rain' : 'Rain, clearing later';
      } else if (pop >= 30) { label = 'cloudy'; text = 'Cloudy, occasional rain'; } else if (cl >= 0.6) { label = 'cloudy'; text = 'Cloudy'; } else if (cl >= 0.4) { label = 'sunny'; text = 'Sunny, cloudy at times'; } else { label = 'sunny'; text = 'Sunny'; }
      const entry = { date: cd.date, gameDay: tg, dayName: cd.dayName, label, text, pop, hiC: Math.round(hi), loC: Math.round(lo) };
      for (const ty of typhoonsNear((tg - 1) * 24 + 12, 36, 36)) {
        if (ty.peakT - issuedT > C.typhoon.announceH) continue;
        entry.label = 'typhoon'; entry.text = `${ty.name}: storm, heavy rain`; entry.pop = Math.max(entry.pop, 90);
      }
      out.push(entry);
    }
    const res = { issuedT, issuedAt: `${calendar.day(ig).date} ${String(ih).padStart(2, '0')}:00`, days: out };
    // typhoon bulletin with track uncertainty that shrinks as it nears
    const ty = typhoonsNear(issuedT, C.typhoon.announceH, 0)[0];
    if (ty) {
      const leadH = ty.peakT - issuedT;
      const errH = R.normal(0, 2 + leadH * 0.12, 'fc', 'tyeta', ty.id, issuedT);
      const etaG = Math.floor((ty.peakT + errH) / 24) + 1;
      const when = calendar.day(etaG);
      const distErr = Math.round(ty.distanceKm + R.normal(0, 8 + leadH * 0.5, 'fc', 'tydist', ty.id, issuedT));
      res.typhoon = {
        id: ty.id, name: ty.name, expectedDate: when.date, expectedDay: when.dayName, closestKm: Math.max(20, distErr),
        text: `${ty.name} is forecast to come near on ${when.dayName}${leadH < 30 ? ' (tonight into tomorrow)' : ''}; heavy rain and strong winds possible.`,
      };
    }
    res.text = out.slice(0, 3).map((e) => `${e.dayName}: ${e.text}, ${e.hiC}°/${e.loC}°, rain ${e.pop}%`).join('; ');
    return res;
  }

  function tsuyu(year) {
    const M = meta(year);
    const f = (dn) => { const c = civilFromDays(dn); return isoDate(c.year, c.month, c.dom); };
    return { onset: f(M.tsuyuOn), end: f(M.tsuyuEnd) };
  }
  function typhoons(year) {
    return meta(year).typhoons.map((ty) => ({ id: ty.id, no: ty.no, name: ty.name, date: ty.date, peakT: r2(ty.peakT), closestKm: ty.distanceKm, rainMm: ty.mm, windMs: ty.windMs, pressureHPa: ty.pressureHPa }));
  }

  return { state, at: state, day: daySummary, forecast, tsuyu, typhoons, normals: NORMALS, config: CONFIG };
}
