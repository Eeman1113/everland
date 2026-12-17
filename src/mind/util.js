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

/** '07:40' | '7.5' | 7.5 | '19h' → hours (float) or NaN */
export function parseHour(v) {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{1,2})[:.h](\d{2})/);
  if (m) return +m[1] + +m[2] / 60;
  m = s.match(/^(\d{1,2}(?:\.\d+)?)\s*(am|pm)?$/i);
  if (m) { let h = +m[1]; if (m[2]?.toLowerCase() === 'pm' && h < 12) h += 12; return h; }
  return NaN;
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
  if (s == null || s === false) return null;
  const t = clipLine(s, max);
  if (!t || t.length < 2 || isMeta(t) || /^null$/i.test(t)) return null;
  // English bubbles (a romanised Japanese word is fine; whole lines in other scripts are not)
  const foreign = (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff]/g) || []).length;
  if (foreign > 2 || !/[a-z]{2}/i.test(t)) return null;
  return t;
}

/** Plain text field (thought, note…) — clipped, never null-crashing. */
export const text = (s, max = 300) => clipLine(typeof s === 'string' ? s : s == null ? '' : JSON.stringify(s), max);

/** Parse the JSON payload of a chat() response tolerantly. */
export function parseJSON(resp) {
  if (!resp) return null;
  if (resp.json && typeof resp.json === 'object') return resp.json;
  const c = String(resp.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const a = c.indexOf('{'), b = c.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(c.slice(a, b + 1)); } catch { return null; }
}

const STOP = new Set('the a an and or but to of in on at for with from by is are was were be been it its this that these those i me my we our you your he she they them his her their as so not no do did does have has had just very really some any into out up down over about after before then than there here what when where who how why can could would should will one all more most also too only much many like get got go went going back new old day today'.split(' '));
/** Keyword set for cheap relevance. */
export function keywords(s) {
  const out = new Set();
  for (const w of String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/)) if (w.length >= 3 && !STOP.has(w)) out.add(w);
  return out;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
