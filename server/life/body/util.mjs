// body/util.mjs: small pure helpers (dates, sun, the environment as the body feels it).
import { CLIMATE } from './config.mjs';

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const r2 = (v) => Math.round(v * 100) / 100;
export const r3 = (v) => Math.round(v * 1000) / 1000;
export const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
export const safe = (f, d = null) => { try { const v = f(); return v === undefined ? d : v; } catch { return d; } };

const EPOCH_MS = Date.UTC(2023, 3, 3);   // game day 1 = 2023-04-03 (Monday), CONTRACT.md
const dateCache = new Map();
/** Calendar facts of game time t (cached per day): { day, dow, hour, y, m (0–11), d, doy, iso }. */
export function dateOf(t) {
  const day = Math.floor(t / 24) + 1;
  let c = dateCache.get(day);
  if (!c) {
    const dt = new Date(EPOCH_MS + (day - 1) * 864e5), y = dt.getUTCFullYear();
    const doy = Math.floor((dt - Date.UTC(y, 0, 1)) / 864e5) + 1;
    c = { day, dow: day % 7, y, m: dt.getUTCMonth(), d: dt.getUTCDate(), doy, iso: dt.toISOString().slice(0, 10) };
    if (dateCache.size > 4000) dateCache.clear();
    dateCache.set(day, c);
  }
  return { ...c, hour: ((t % 24) + 24) % 24 };
}

/** Sunrise / sunset (h, JST) at the town's latitude (33.2° N, lon ~132.5° E → solar noon ≈ 12:10). */
export function sunTimes(doy) {
  const L = 12.15 + 2.15 * Math.cos((2 * Math.PI * (doy - 172)) / 365);
  return { rise: 12.17 - L / 2, set: 12.17 + L / 2 };
}

const fnv = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
/** Age from the fixed birth date (born 1964, day of year from hash('birthday|'+name), after Apr 3 so he was 58 at genesis). */
export function ageAt(t, name, calendar) {
  // core/calendar: ageAt(t, name) is whole years; nextBirthday(t, name) gives the fraction of the year
  const nb = safe(() => calendar?.nextBirthday?.(t, name || 'Takeshi Moriyama'));
  if (nb && Number.isFinite(nb.age) && Number.isFinite(nb.inDays)) return nb.age - 1 + clamp((365 - nb.inDays) / 365, 0, 0.999);
  const viaCal = safe(() => calendar?.ageAt?.(t, name || 'Takeshi Moriyama'));
  if (Number.isFinite(viaCal)) return viaCal;
  const bdoy = 94 + (fnv('birthday|' + (name || 'Takeshi Moriyama')) % 271);
  const c = dateOf(t), yearsDone = c.y - 1964 - (c.doy < bdoy ? 1 : 0);
  const sinceBd = c.doy >= bdoy ? c.doy - bdoy : c.doy + 365 - bdoy;
  return yearsDone + sinceBd / 365;
}

/** The environment as it touches his body right now. Accepts the weather as a string or an object, a climate module, or neither. */
export function readEnv(ctx, deps, st) {
  const t = ctx.t, c = dateOf(t);
  const w = ctx.weather, ws = typeof w === 'string' ? { state: w } : (w || {});
  const clim = !Number.isFinite(ws.tempC) ? safe(() => (deps.climate || deps.hub?.get?.('climate'))?.at?.(t)) : null;
  const m = c.m, mean = CLIMATE.meanC[m], range = CLIMATE.rangeC[m];
  // fallback temperature: monthly normal, a diurnal swing peaking 14:30, and a seeded anomaly per day (persists all day)
  const anomaly = deps.rng?.normal ? deps.rng.normal(0, 2.2, 'body', 'tempAnomaly', c.day) : 0;
  const fallbackT = mean + anomaly + (range / 2) * Math.cos((2 * Math.PI * (c.hour - 14.5)) / 24);
  const tempC = num(ws.tempC ?? ws.temp ?? clim?.tempC ?? clim?.temp, fallbackT);
  const humidity = num(ws.humidity ?? clim?.humidity, CLIMATE.humidity[m]);
  const state = ws.label || ws.state || clim?.label || clim?.state || null;
  const precip = ws.precip || clim?.precip || null;
  const rain = state === 'rain' || state === 'storm' || ws.rain === true || precip === 'rain' || precip === 'heavy' || num(ws.rainMm ?? clim?.rainMm, 0) > 0.2;
  const ty = ws.typhoon || clim?.typhoon || null;
  const storm = state === 'storm' || precip === 'heavy' || (!!ty && (ty.warning === 'warning' || ty.warning === 'storm-warning' || ty === true));
  const sun = sunTimes(c.doy), dark = c.hour < sun.rise - 0.3 || c.hour > sun.set + 0.4;
  const a = ctx.activity || {};
  const kind = a.kind || null, stateA = a.state || null;
  const walking = stateA === 'walking' && a.legMode !== 'wait' && a.legMode !== 'ride';
  const riding = stateA === 'riding' && (a.legMode === 'scooter' || a.travelMode === 'scooter');
  const atWork = kind === 'work' && (stateA === 'activity' || stateA === 'indoors');
  const atHome = (kind === 'home' || kind === 'sleep') && stateA !== 'walking' && stateA !== 'riding';
  const asleep = kind === 'sleep' && (stateA === 'indoors' || stateA === 'activity');
  const indoors = !!a.indoors || atHome || ['eat', 'cafe', 'shop', 'clinic', 'hospital', 'pharmacy', 'grocery', 'library'].includes(kind);
  // the air his body is in: a ramen kitchen runs hot in summer; homes and shops are a little cooler than outside
  let feltC = tempC;
  if (atWork) feltC = Math.max(22, tempC + 3);
  else if (atHome) feltC = tempC > 26 ? tempC - 2 : Math.max(tempC, 12);
  else if (indoors) feltC = tempC > 26 ? 26 : Math.max(tempC, 18);
  const stress = clamp(num(safe(() => deps.hub?.get?.('psyche')?.stress?.()), 0.3), 0, 1);
  const noise = clamp(num(ctx.noise, storm ? 0.7 : 0), 0, 1);
  return { t, c, hour: c.hour, tempC, feltC, humidity, rain, storm, dark, sun, kind, stateA, walking, riding, atWork, atHome, asleep, indoors,
    place: a.place || null, placeId: a.placeId || null, hurry: !!(a.hurry || ctx.hurry), stress, noise,
    nearby: Array.isArray(ctx.nearby) ? ctx.nearby : Array.isArray(ctx.people) ? ctx.people : [] };
}
