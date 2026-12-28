// Text tools for memory: hashing, tokenising, light stemming, shingles, similarity and a small BM25 index.
// Everything is deterministic and dependency-free. Lexical only: the shared GPU allows one loaded model, so no
// embedding model is available for retrieval.

/** FNV-1a 32-bit hash of a string, returned as 8 lowercase hex digits. */
export function fnv(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** NFKD, strip diacritics (ō → o), unify quotes and dashes, lower case. */
export function norm(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—]/g, '-').toLowerCase();
}

const STOP = new Set(('a an the and or but if then so of to in on at by for with from as is am are was were be been being '
  + 'i me my mine myself we our you your he him his she her it its they them their this that these those there here '
  + 'do does did doing have has had having not no nor just very too also still yet again ever even only own same '
  + 'can could will would shall should may might must about into over under after before while than up down out off '
  + 'what which who whom whose when where why how all any both each few more most other some such '
  + 'yo s t d ll re ve m one like get got feel felt really much little bit way'
).split(' '));

/** Light English stemmer (Porter-lite): enough to join rain/rains/raining, finish/finished, receipt/receipts. */
export function stem(w) {
  if (w.length <= 3 || /\d/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('ing') && w.length > 5) { const b = w.slice(0, -3); return /(.)\1$/.test(b) && !/[lsz]$/.test(b) ? b.slice(0, -1) : b; }
  if (w.endsWith('ed') && w.length > 4) { const b = w.slice(0, -2); return /(.)\1$/.test(b) && !/[lsz]$/.test(b) ? b.slice(0, -1) : b; }
  if (w.endsWith('ly') && w.length > 5) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && w.length > 3) return w.slice(0, -1);
  return w;
}

/** Content tokens (stop words dropped, stemmed). Yen amounts become 'yen<digits>'. */
export function tokens(s) {
  const out = [];
  const t = norm(s).replace(/¥\s?([\d,]+)/g, (_, d) => ` yen${d.replace(/,/g, '')} `);
  for (const w of t.split(/[^a-z0-9]+/)) {
    if (!w || w.length < 2 || STOP.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

/** All words (stop words kept) for shingling. */
export function words(s) { return norm(s).split(/[^a-z0-9¥]+/).filter(Boolean); }

/** Word k-shingles as a Set of strings. */
export function shingles(s, k = 3) {
  const w = words(s), out = new Set();
  if (w.length < k) { if (w.length) out.add(w.join(' ')); return out; }
  for (let i = 0; i + k <= w.length; i++) out.add(w.slice(i, i + k).join(' '));
  return out;
}

export function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of s) if (l.has(x)) inter++;
  return inter / (a.size + b.size - inter || 1);
}

/** Shingle similarity of two texts (3-word shingles, Jaccard). */
export function similarity(a, b, k = 3) { return jaccard(shingles(a, k), shingles(b, k)); }

/** Token-set Jaccard (for MMR diversity). */
export function tokenSim(ta, tb) { return jaccard(ta instanceof Set ? ta : new Set(ta), tb instanceof Set ? tb : new Set(tb)); }

/** First sentence (or the first `max` chars at a word boundary). */
export function firstSentence(s, max = 140) {
  const t = String(s ?? '').trim();
  const m = t.match(/^(.+?[.!?])(\s|$)/);
  return clip(m ? m[1] : t, max);
}

export function clip(s, max = 240) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1), sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '') + '…';
}

export function sentences(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+(?=[A-Z“"'(¥0-9])/).filter(Boolean);
}

export const yenFmt = (n) => `¥${Math.round(+n || 0).toLocaleString('en-US')}`;

// ------------------------------------------------------------------ BM25
/**
 * A small incremental BM25 index (Robertson/Spärck Jones; k1 = 1.2, b = 0.75). Documents are never removed: memory
 * is never deleted, archived documents simply carry a flag that the caller filters on.
 */
export class BM25 {
  constructor({ k1 = 1.2, b = 0.75 } = {}) {
    this.k1 = k1; this.b = b;
    this.post = new Map();   // term → Map(docIdx → tf)
    this.len = [];           // docIdx → length
    this.ids = [];           // docIdx → id
    this.byId = new Map();   // id → docIdx
    this.total = 0;
  }
  get size() { return this.ids.length; }
  add(id, toks) {
    if (this.byId.has(id)) return this.byId.get(id);
    const i = this.ids.length;
    this.ids.push(id); this.byId.set(id, i); this.len.push(toks.length); this.total += toks.length;
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [t, n] of tf) { let p = this.post.get(t); if (!p) this.post.set(t, (p = new Map())); p.set(i, n); }
    return i;
  }
  /** Add more tokens to an existing document (a retold version is searchable too). */
  extend(id, toks) {
    const i = this.byId.get(id);
    if (i == null) return this.add(id, toks);
    this.len[i] += toks.length; this.total += toks.length;
    for (const t of toks) { let p = this.post.get(t); if (!p) this.post.set(t, (p = new Map())); p.set(i, (p.get(i) || 0) + 1); }
    return i;
  }
  idf(t) { const n = this.post.get(t)?.size || 0, N = this.ids.length || 1; return Math.log(1 + (N - n + 0.5) / (n + 0.5)); }
  /** → Map(id → score). `maxDf` skips terms in more than that fraction of documents (cost bound). */
  search(qtoks, { maxDf = 0.5, filter = null, limit = 300 } = {}) {
    const N = this.ids.length; if (!N) return new Map();
    const avg = this.total / N, acc = new Map();
    for (const t of new Set(qtoks)) {
      const p = this.post.get(t); if (!p) continue;
      if (p.size > N * maxDf && p.size > 50) continue;
      const idf = this.idf(t);
      for (const [i, tf] of p) {
        const s = idf * (tf * (this.k1 + 1)) / (tf + this.k1 * (1 - this.b + this.b * this.len[i] / avg));
        acc.set(i, (acc.get(i) || 0) + s);
      }
    }
    let rows = [...acc];
    if (filter) rows = rows.filter(([i]) => filter(this.ids[i]));
    rows.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    return new Map(rows.slice(0, limit).map(([i, s]) => [this.ids[i], s]));
  }
}

/** Levenshtein distance (small strings: names). */
export function lev(a, b) {
  a = norm(a); b = norm(b);
  if (a === b) return 0;
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
export const nameSim = (a, b) => { const l = Math.max(norm(a).length, norm(b).length) || 1; return 1 - lev(a, b) / l; };

// ------------------------------------------------------------------ gist & salience
const STOCK = /^(lying (?:in bed|here)|i lay in bed|the rain|rain )|\b(drum\w*|tapping|patter\w*) (?:on|against) the (?:roof|window)\b/i;
/** The most specific sentence of a text (names, numbers, objects; not the stock opener), ≤ max chars. */
export function gistOf(text, max = 140, query = null) {
  const ss = sentences(text);
  if (ss.length <= 1) return clip(text, max);
  const q = query ? new Set(tokens(query)) : null;
  let best = ss[0], bs = -Infinity;
  ss.forEach((s, i) => {
    let v = 0;
    v += (s.match(/\b[A-Z][a-z]+/g) || []).length * 0.6 - (/^[A-Z]/.test(s) ? 0.6 : 0);
    v += (s.match(/¥|\d/g) || []).length ? 1 : 0;
    v += /\b(finally|first|bought|finished|mine|met|lost|found|decided|promised|gave|sent|told|learned|realis|realiz)\w*/i.test(s) ? 1.5 : 0;
    v -= STOCK.test(s) ? 2 : 0;
    v -= i * 0.15;
    if (q) { let hit = 0; for (const t of tokens(s)) if (q.has(t)) hit++; v += hit * 3; }
    if (v > bs) { bs = v; best = s; }
  });
  return clip(best, max);
}
/** Lexical salience of a reflection: milestones and strong feeling make it matter more (Park et al. score importance; this is its lexical stand-in). */
export function salience(text) {
  const t = String(text || '');
  let s = 0;
  if (/\b(finally|for the first time|first time|officially|at last)\b/i.test(t)) s++;
  if (/\b(bought|finished|paid off|signed|moved|mine now|officially mine|promoted|quit|hired|ill|sick|hospital|injur|accident|died|funeral|wedding|birthday)\w*/i.test(t)) s++;
  return s;
}
