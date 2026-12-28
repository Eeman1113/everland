// social/util.mjs: small pure helpers (no randomness, no clock).

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const r1 = (x) => Math.round(x * 10) / 10;
export const r2 = (x) => Math.round(x * 100) / 100;
export const r3 = (x) => Math.round(x * 1000) / 1000;
export const dist = (p, q) => (p && q && Number.isFinite(p.x) && Number.isFinite(q.x) ? Math.hypot(p.x - q.x, p.z - q.z) : Infinity);
export const firstOf = (name) => String(name || '').trim().split(/\s+/)[0] || '';
export const normName = (s) => String(s || '').toLowerCase().replace(/[‑–—]/g, '-').replace(/\s+/g, ' ').trim();
export const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
export const hhmm = (h) => { const m = Math.round((((h % 24) + 24) % 24) * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const dayOf = (t) => Math.floor(t / 24) + 1;
export const hourOf = (t) => t - (dayOf(t) - 1) * 24;
export const tOfDay = (day, hour) => (day - 1) * 24 + hour;
export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const inRange = (h, a, b) => (a <= b ? h >= a && h < b : h >= a || h < b);

/** Same as src/mind/memory.js relKey: 'n<id>' for townspeople, 'p:<lower name>' for everyone else. */
export function relKey(x) {
  const s = String(x ?? '').trim();
  if (typeof x === 'number' || /^\d+$/.test(s)) return `n${s}`;
  if (/^n\d+$/.test(s) || s.startsWith('p:')) return s;
  return `p:${s.toLowerCase()}`;
}

/** Plain FNV-1a 32-bit (same as core/rng hashStr), for names only — never for chance. */
export function hashStr(str) {
  let h = 0x811c9dc5; const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Keep an array bounded; returns the dropped head (for archiving). */
export function capArray(arr, n) { return arr.length > n ? arr.splice(0, arr.length - n) : []; }

/** Closeness 0–30 from effective shared hours (Hall 2018: ~50 h casual friend, ~90 h friend, 200+ h close friend). */
export const closenessOfHours = (h) => 30 * (1 - Math.exp(-Math.max(0, h) / 160));
export const hoursOfCloseness = (c) => -160 * Math.log(1 - clamp(c, 0, 29.99) / 30);
export function tieLabel(c) {
  return c >= 22 ? 'close friend' : c >= 13 ? 'friend' : c >= 8 ? 'casual friend' : c >= 3 ? 'friendly acquaintance' : c > 0.5 ? 'acquaintance' : 'stranger';
}
export function feelingWord(f) {
  return f >= 4 ? 'very warm' : f >= 2.5 ? 'fond' : f >= 1 ? 'warm' : f > -1 ? 'neutral' : f > -2.5 ? 'a bit hurt' : 'upset';
}
