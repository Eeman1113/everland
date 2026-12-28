// Small pure helpers for the Mind (no browser / three.js dependencies: runs in node too).

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const num = (x, d = 0) => (Number.isFinite(+x) ? +x : d);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** 7.6667 → '07:40' */
export function hhmm(h) {
  const m = Math.round(((((+h || 0) % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** '07:40' | '7.5' | 7.5 | '19h' | '7:30 pm' | '19:30:00' | 'noon' | '2026-12-28T19:30' → hours (float) or NaN */
export function parseHour(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (v && typeof v === 'object' && !Array.isArray(v)) return parseHour(v.time ?? v.at ?? v.hour);
  let s = String(v ?? '').trim().toLowerCase();
  if (!s) return NaN;
  if (s === 'noon' || s === 'midday') return 12;
  if (s === 'midnight') return 24;
  const iso = s.match(/\d{4}-\d{2}-\d{2}[t ](\d{1,2}:\d{2})/); if (iso) s = iso[1];
  let m = s.match(/^(\d{1,2})[:.h](\d{2})(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?/);
  if (m) { let h = +m[1] + +m[2] / 60; const ap = m[3]?.[0]; if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h >= 12) h -= 12; return h; }
  m = s.match(/^(\d{1,2}(?:\.\d+)?)\s*(am|pm|a\.m\.|p\.m\.|h|hrs?)?$/i);
  if (m) { let h = +m[1]; const ap = m[2]?.[0]; if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h >= 12) h -= 12; return h; }
  return NaN;
}

// ------------------------------------------------------------------ coercion of model output (small local models
// return wrong types: "hours":"16:05", "progress":"96%", "importance":"high", a string where a list was asked …)

/** A number from loose output: 3 | "3" | "¥1,200" | "about 2.5" | "+1" | "96%" | [4] | {value:4} → number, else d. */
export function numLoose(x, d = 0) {
  if (typeof x === 'number') return Number.isFinite(x) ? x : d;
  if (x == null || typeof x === 'boolean') return d;
  if (Array.isArray(x)) return x.length ? numLoose(x[0], d) : d;
  if (typeof x === 'object') return numLoose(x.value ?? x.amount ?? x.n ?? null, d);
  const s = String(x).replace(/(\d)[,_](?=\d{3}\b)/g, '$1').replace(/[−–]/g, '-');
  const m = s.match(/[-+]?\d+(?:\.\d+)?/);
  return m ? +m[0] : d;
}

/** Integer in [a, b] (rounded), d when unusable. */
export const intIn = (x, a, b, d) => clamp(Math.round(numLoose(x, d)), a, b);

/** Importance 1..10 (accepts words: low/medium/high). */
export function importance(x, d = 5, lo = 1, hi = 10) {
  if (typeof x === 'string' && !/\d/.test(x)) { const w = x.toLowerCase(); x = /very high|crucial|huge/.test(w) ? 9 : /high|big|important/.test(w) ? 7 : /medium|moderate/.test(w) ? 5 : /low|small|minor/.test(w) ? 3 : d; }
  return intIn(x, lo, hi, d);
}

/** A feeling −5..5 (one decimal). */
export const feelingNum = (x, d = 0) => +clamp(numLoose(x, d), -5, 5).toFixed(1);

/** A 0..1 need level; accepts 0..10 and 0..100 scales and percentages. */
export function unit(x, d = 0.5) {
  let v = numLoose(x, NaN);
  if (!Number.isFinite(v)) return d;
  if (/%/.test(String(x)) || v > 10) v /= 100; else if (v > 1) v /= 10;
  return clamp(v, 0, 1);
}

/** Percent 0..100 ("96%", 0.96 → 96, "half" → 50). */
export function percent(x, d = 0) {
  if (typeof x === 'string' && /half/i.test(x)) return 50;
  if (typeof x === 'string' && /\b(done|complete|finished)\b/i.test(x)) return 100;
  let v = numLoose(x, NaN);
  if (!Number.isFinite(v)) return clamp(Math.round(d), 0, 100);
  if (v > 0 && v < 1 && !/%/.test(String(x))) v *= 100;
  return clamp(Math.round(v), 0, 100);
}

/**
 * A duration in hours from loose output. 1.5 | "1.5" | "1.5 h" | "90 min" | "half an hour" | "1-2 hours" → hours.
 * A clock time where a duration was asked ("16:05", "until 5pm") → the hours from `now` until then (when `now` is
 * given, else `def`); "H:MM" with H < 5 and no am/pm reads as a duration ("1:30"). Always within [min, max].
 */
export function durationHours(v, { now = null, def = 1, min = 0.25, max = 4 } = {}) {
  const fin = (h) => (Number.isFinite(h) && h > 0 ? clamp(h, min, max) : clamp(def, min, max));
  if (typeof v === 'number') return fin(v);
  if (v == null || typeof v === 'boolean') return fin(NaN);
  if (Array.isArray(v)) return durationHours(v[0], { now, def, min, max });
  if (typeof v === 'object') return durationHours(v.hours ?? v.duration ?? v.value ?? null, { now, def, min, max });
  const s = String(v).trim().toLowerCase();
  const until = (h) => {
    if (!Number.isFinite(h)) return NaN;
    if (Number.isFinite(now)) { const d = (((h - now) % 24) + 24) % 24; return d < 0.05 ? NaN : d; }
    return NaN;
  };
  let m = s.match(/^(?:until|till|til|to)\s+(.+)$/);
  if (m) return fin(until(parseHour(m[1])));
  m = s.match(/^(\d{1,2})[:h.](\d{2})(?::\d{2})?\s*(am|pm)?$/);
  if (m && (s.includes(':') || m[3])) {
    const H = +m[1], M = +m[2];
    if (!m[3] && H < 5) return fin(H + M / 60);            // "1:30" — an hour and a half
    return fin(until(parseHour(s)));                         // "16:05" — a clock time: until then
  }
  if (/^\d{1,2}\s*(am|pm)$/.test(s)) return fin(until(parseHour(s)));
  if (/half an? hour|half-hour|half hour/.test(s)) return fin(0.5);
  if (/quarter of an hour|quarter-hour/.test(s)) return fin(0.25);
  if (/^(an|one) hour/.test(s)) return fin(1);
  if (/couple of hours/.test(s)) return fin(2);
  if (/few hours/.test(s)) return fin(3);
  const nums = s.replace(/,/g, '.').match(/\d+(?:\.\d+)?/g);
  if (!nums) return fin(NaN);
  let h = nums.length >= 2 && /\d\s*(-|–|to)\s*\d/.test(s) ? (+nums[0] + +nums[1]) / 2 : +nums[0];
  if (/\bmin|\d\s*m\b|\d\s*m$/.test(s)) h /= 60;
  return fin(h);
}

/** One of a fixed set of words (with synonyms), else d. */
export function oneOf(x, allowed, d, synonyms = {}) {
  const s = String(x ?? '').trim().toLowerCase().replace(/[^a-z\- ]/g, '');
  if (allowed.includes(s)) return s;
  for (const [k, v] of Object.entries(synonyms)) if (s === k || s.startsWith(k)) return v;
  return allowed.find((a) => s.startsWith(a)) || d;
}

/** A list from loose output: an array, a newline/semicolon separated string, or one value → capped array of items. */
export function listOf(x, n = 6) {
  let a = [];
  if (Array.isArray(x)) a = x;
  else if (typeof x === 'string') a = x.split(/\n|;\s*|\s+\|\s+/).map((y) => y.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ''));
  else if (x && typeof x === 'object') a = Object.values(x);
  return a.filter((y) => y != null && y !== '' && y !== false).slice(0, n);
}

/** A list of short strings (objects → their text/name field), deduped, capped. */
export function strList(x, n = 6, max = 140) {
  const out = [];
  for (const y of listOf(x, n * 2)) {
    const t = text(typeof y === 'object' ? (y.text ?? y.name ?? y.belief ?? y.value ?? '') : y, max);
    if (t && t.length >= 2 && !/^(null|none|n\/a|undefined)$/i.test(t) && !out.includes(t)) out.push(t);
    if (out.length >= n) break;
  }
  return out;
}

/** A plain object (or {}) — unwrapping one level when the model nests the answer ({"response":{…}}). */
export function obj(x, expect = []) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {};
  if (expect.length && !expect.some((k) => k in x)) {
    const vals = Object.values(x).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
    if (Object.keys(x).length === 1 && vals.length === 1 && expect.some((k) => k in vals[0])) return vals[0];
  }
  return x;
}

/** Pick an option for a loose choice: exact id, id with stray spacing/quotes, "id — label", a label, a place name, a number. */
export function closestOption(raw, opts) {
  if (raw == null || !Array.isArray(opts) || !opts.length) return null;
  if (typeof raw === 'object') raw = raw.id ?? raw.choice ?? raw.option ?? null;
  if (raw == null) return null;
  if (typeof raw === 'number' || /^\s*\d+\s*$/.test(String(raw))) { const o = opts[Math.round(+raw) - 1]; if (o) return o; }
  let s = String(raw).trim().replace(/^[-*•]\s*/, '').replace(/^["“'`]+|["”'`]+$/g, '').trim();
  const num0 = s.match(/^(\d+)[.)]\s+(.*)$/); if (num0) s = num0[2];
  const lc = s.toLowerCase(), base = lc.split(/\s+[—–]\s+|\s+-\s+/)[0].trim().replace(/\s*:\s*/, ':');
  const ids = (o) => String(o.id).toLowerCase();
  let o = opts.find((x) => x.id === s) || opts.find((x) => ids(x) === lc) || opts.find((x) => ids(x) === base)
    || opts.find((x) => String(x.label || '').toLowerCase() === lc) || opts.find((x) => String(x.label || '').toLowerCase() === base);
  if (o) return o;
  // a bare place name: "Ramen Hoshi" → eat:Ramen Hoshi; "visit Dhvani" → visit:Dhvani
  const name = base.replace(/^(eat|cafe|café|shop|visit|look around|go to|browse|coffee)( at)?\s+/, '').replace(/^["“]|["”]$/g, '');
  o = opts.find((x) => ids(x).includes(':') && ids(x).split(':').slice(1).join(':') === name);
  if (o) return o;
  // token overlap (≥ 60% of the option's words)
  const toks = (t) => new Set(String(t).toLowerCase().split(/[^a-z0-9ōū]+/).filter((w) => w.length >= 2));
  const q = toks(base);
  let best = null, bestS = 0;
  for (const x of opts) {
    const w = toks(String(x.id).replace(/^\w+:/, '')); if (!w.size) continue;
    let hit = 0; for (const t of w) if (q.has(t)) hit++;
    const sc = hit / w.size;
    if (sc > bestS) { bestS = sc; best = x; }
  }
  return bestS >= 0.6 ? best : null;
}

/** Day-of-week for an absolute game day, given today's (day, dow). */
export const dowOf = (day, refDay, refDow) => (((refDow - (refDay - day)) % 7) + 7) % 7;

/** Absolute game time → 'Tue 07:40' (needs a reference day/dow to name the weekday). */
export function stamp(t, refDay, refDow) {
  const day = Math.floor(t / 24) + 1;
  return `${DAY_SHORT[dowOf(day, refDay, refDow)]} ${hhmm(t - (day - 1) * 24)}`;
}

export const yen = (n) => `¥${Math.round(+n || 0).toLocaleString('en-US')}`;

/** Trim to one speakable line ≤ max chars, cutting at a word boundary. */
export function clipLine(s, max = 90) {
  let t = String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^["“'«]+|["”'»]+$/g, '').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[,;:\-–—\s]+$/, '') + '…';
}

// Lines that break the world: the resident (and the townsfolk) live an ordinary life.
const META = /\b(as an ai|an ai\b|a(?:n)? (?:language )?model|language model|llm|chatbot|simulat(?:ion|ed)(?! works| row)|npc|video ?game|in this game|players?\b|prompt|json|the camera|being watched|someone watching|virtual|programmed|my code|roleplay|role-play|character in|fictional)\b/i;
export const isMeta = (s) => META.test(String(s ?? ''));

/** A safe bubble line or null. */
export function speech(s, max = 90) {
  if (s && typeof s === 'object') s = Array.isArray(s) ? s[0] : s.text ?? s.say ?? s.line ?? null;
  if (s == null || s === false || typeof s === 'boolean') return null;
  const t = clipLine(s, max);
  if (!t || t.length < 2 || isMeta(t) || /^null$/i.test(t)) return null;
  // English bubbles (a romanised Japanese word is fine; whole lines in other scripts are not)
  const foreign = (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff]/g) || []).length;
  if (foreign > 2 || !/[a-z]{2}/i.test(t)) return null;
  return t;
}

/** Plain text field (thought, note…) — clipped, never null-crashing. */
export const text = (s, max = 300) => clipLine(typeof s === 'string' ? s : s == null || typeof s === 'boolean' ? ''
  : typeof s === 'number' ? String(s) : Array.isArray(s) ? s.filter((x) => typeof x === 'string').join(' ')
  : typeof s === 'object' ? (typeof (s.text ?? s.summary ?? s.value) === 'string' ? (s.text ?? s.summary ?? s.value) : '') : String(s), max);

/** Parse the JSON payload of a chat() response tolerantly: fences, <think>, trailing commas, smart quotes. Objects only. */
export function parseJSON(resp) {
  if (!resp) return null;
  if (resp.json && typeof resp.json === 'object') return Array.isArray(resp.json) ? (resp.json.length && typeof resp.json[0] === 'object' && !Array.isArray(resp.json[0]) ? resp.json[0] : null) : resp.json;
  const c = String(resp.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/gi, '');
  const a = c.indexOf('{'), b = c.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  const raw = c.slice(a, b + 1);
  for (const t of [raw, raw.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"')]) {
    try { const j = JSON.parse(t); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { /* next */ }
  }
  return null;
}

const STOP = new Set('the a an and or but to of in on at for with from by is are was were be been it its this that these those i me my we our you your he she they them his her their as so not no do did does have has had just very really some any into out up down over about after before then than there here what when where who how why can could would should will one all more most also too only much many like get got go went going back new old day today'.split(' '));
/** Keyword set for cheap relevance. */
export function keywords(s) {
  const out = new Set();
  for (const w of String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/)) if (w.length >= 3 && !STOP.has(w)) out.add(w);
  return out;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
