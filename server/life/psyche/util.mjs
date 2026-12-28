// psyche/util.mjs: small pure helpers shared by the psyche parts. Pure: no randomness, no wall clock.

export const clamp = (x, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
export const num = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
export const r3 = (x) => Math.round(num(x) * 1000) / 1000;
export const r4 = (x) => Math.round(num(x) * 10000) / 10000;
export const r6 = (x) => Math.round(num(x) * 1e6) / 1e6;
/** Exact exponential relaxation of x toward target over dt with time constant tau (dt-stable). */
export const relax = (x, target, dt, tau) => target + (x - target) * Math.exp(-Math.max(0, dt) / Math.max(1e-6, tau));
export const dayOf = (t) => Math.floor(num(t) / 24) + 1;
export const hourOf = (t) => num(t) - (dayOf(t) - 1) * 24;
export const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

/** Ring push: keeps the last `cap` items. Returns what fell off (for archiving). */
export function ringPush(arr, item, cap) {
  arr.push(item);
  return arr.length > cap ? arr.splice(0, arr.length - cap) : [];
}

/** Flatten an event: existing body events carry fields at top level (kind, place, amount, with, name); life events
 *  carry them in `effects`. Top level wins for ids/type/t. */
export function F(ev) {
  if (!ev || typeof ev !== 'object') return {};
  const e = ev.effects && typeof ev.effects === 'object' ? ev.effects : {};
  return { ...e, ...ev, effects: e };
}

const STOP = new Set(('a an the and or but if then so to of in on at for with from by as is are was were be been being am i me my ' +
  'mine you your he she it its we our they them their this that these those there here what which who whom when where why how ' +
  'not no yes do does did done have has had will would can could should just very really too also only than out up down off over ' +
  'into about after before again some any all more most much many such own same other each few both now still yet even ' +
  'get got go going went come came make made let lets take took bit little one two day today tonight tomorrow yo im ive ill id ' +
  'dont didnt cant wont isnt its thats theres well like back way thing things time feel felt').split(/\s+/));
export const isStop = (w) => STOP.has(w);

export function words(s) {
  return String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9぀-ヿ一-鿿¥]+/g, ' ').split(' ').filter(Boolean);
}
/** Content keywords (stop words out, light plural stemming). */
export function keywords(s) {
  const out = [];
  for (let w of words(s)) {
    if (w.length < 3 || STOP.has(w)) continue;
    if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
    else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}
export function jaccard(a, b) {
  if (!a.length && !b.length) return 0;
  const A = new Set(a), B = new Set(b);
  let i = 0; for (const x of A) if (B.has(x)) i++;
  return i / (A.size + B.size - i);
}
/** Deterministic string hash (FNV-1a 32) for synthetic keys. */
export function h32(str) {
  let h = 0x811c9dc5;
  str = String(str);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
export const kindOf = (o) => String(o?.kind || String(o?.id || '').split(':')[0] || '');
export const sortBy = (arr, f) => arr.slice().sort((a, b) => f(b) - f(a) || (String(a.id ?? '') < String(b.id ?? '') ? -1 : 1));
