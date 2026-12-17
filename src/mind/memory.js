// Memory stream (Generative-Agents style) and the relationship book.
// A memory: { t: game hours, k: kind, text, imp: 1..10, who?: [npc ids], where? }
//   kinds: 'obs' (noticed), 'act' (did), 'chat' (conversation), 'thought', 'refl' (reflection/insight),
//          'day' (one-line day summary), 'gap' (time skipped over)
import { clamp, keywords, num, text } from './util.js';

const MAX_MEMORIES = 260;      // hard cap (≈ 260 × ~150 B ≈ 40 KB serialized at worst)
const HALF_LIFE_H = 20;        // recency half-life in game hours

export class MemoryStream {
  constructor(list = []) { this.list = Array.isArray(list) ? list.filter((m) => m && typeof m.text === 'string') : []; }

  add(m) {
    const mem = { t: +num(m.t).toFixed(3), k: m.k || 'obs', text: text(m.text, 240), imp: clamp(Math.round(num(m.imp, 3)), 1, 10) };
    if (m.who?.length) mem.who = [...new Set(m.who)].slice(0, 4);
    if (m.where) mem.where = text(m.where, 60);
    if (!mem.text) return null;
    // de-duplicate: the same text within a few hours is one memory
    for (let i = this.list.length - 1; i >= 0 && i >= this.list.length - 30; i--) {
      const o = this.list[i];
      if (o.text === mem.text && mem.t - o.t < 6) { o.imp = Math.max(o.imp, mem.imp); return o; }
    }
    this.list.push(mem);
    if (this.list.length > MAX_MEMORIES * 1.15) this.prune(mem.t);
    return mem;
  }

  recent(n = 6, kinds = null) {
    const out = [];
    for (let i = this.list.length - 1; i >= 0 && out.length < n; i--) if (!kinds || kinds.includes(this.list[i].k)) out.push(this.list[i]);
    return out.reverse();
  }

  between(t0, t1) { return this.list.filter((m) => m.t >= t0 && m.t < t1); }

  /**
   * Top memories for a moment: recency + importance + relevance (keyword overlap with the people/places/plans in play,
   * and a strong bonus for memories that involve one of `who`). `exclude` = memories already shown.
   */
  retrieve({ now, terms = '', who = [], k = 6, exclude = [] } = {}) {
    const q = keywords(terms), ex = new Set(exclude), whoSet = new Set(who);
    const scored = [];
    for (const m of this.list) {
      if (ex.has(m)) continue;
      const age = Math.max(0, now - m.t);
      const recency = Math.pow(0.5, age / HALF_LIFE_H);
      let rel = 0;
      if (q.size) { let hit = 0; for (const w of keywords(m.text)) if (q.has(w)) hit++; rel = Math.min(1, hit / 2); }
      if (m.who?.some((id) => whoSet.has(id))) rel += 1;
      const s = recency * 1.0 + (m.imp / 10) * 1.0 + rel * 1.6 + (m.k === 'refl' ? 0.15 : 0);
      scored.push([s, m]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    return scored.slice(0, k).map((x) => x[1]).sort((a, b) => a.t - b.t);
  }

  /** Forget the trivial old stuff; keep what mattered. Called nightly after reflection. */
  prune(now) {
    const keep = [];
    for (const m of this.list) {
      const age = now - m.t;
      if (age < 30) { keep.push(m); continue; }                      // yesterday-ish: keep everything
      if (age < 24 * 4 && m.imp >= 4) { keep.push(m); continue; }    // last few days: the notable
      if (m.imp >= 6 || m.k === 'refl' || m.k === 'day' || m.k === 'gap') keep.push(m);
    }
    // still too many: drop the least important / oldest first
    if (keep.length > MAX_MEMORIES) {
      const ranked = keep.map((m) => [m.imp + Math.pow(0.5, (now - m.t) / (24 * 7)) * 4 + (m.k === 'day' ? 3 : 0), m]).sort((a, b) => b[0] - a[0]);
      const set = new Set(ranked.slice(0, MAX_MEMORIES).map((x) => x[1]));
      this.list = keep.filter((m) => set.has(m));
    } else this.list = keep;
    // very old day summaries: keep at most ~20 of them
    const days = this.list.filter((m) => m.k === 'day');
    if (days.length > 20) { const drop = new Set(days.slice(0, days.length - 20)); this.list = this.list.filter((m) => !drop.has(m)); }
  }

  toJSON() { return this.list; }
}

// ------------------------------------------------------------------ relationships
// book: { [key]: { key, id?, name, how, feeling (-5..5), notes, talks, lastTalk (game h), met (game h), last?: 'what we talked about' } }
// key: 'n<id>' for townspeople (stable sim id), 'p:<name>' for people elsewhere (family, old friends).
export function relKey(x) {
  const s = String(x ?? '').trim();
  if (typeof x === 'number' || /^\d+$/.test(s)) return `n${s}`;
  if (/^n\d+$/.test(s) || s.startsWith('p:')) return s;
  return `p:${s.toLowerCase()}`;
}

export function upsertRel(book, { key, id, name, how, feeling, notes, last }, now) {
  const k = key || (id != null ? relKey(id) : name ? relKey(name) : null);
  if (!k) return null;
  const r = book[k] || (book[k] = { key: k, name: text(name || 'someone', 40), how: '', feeling: 0, notes: '', talks: 0, met: now });
  if (id != null) r.id = id;
  if (name) r.name = text(name, 40);
  if (how) r.how = text(how, 80);
  if (Number.isFinite(+feeling)) r.feeling = +clamp(+feeling, -5, 5).toFixed(1);
  if (notes) r.notes = text(notes, 160);
  if (last) r.last = text(last, 160);
  return r;
}

export function feelingWord(f) {
  return f >= 4 ? 'very close' : f >= 2.5 ? 'fond of them' : f >= 1 ? 'like them' : f > -1 ? 'neutral' : f > -2.5 ? 'a bit wary' : 'dislike them';
}

/** Keep the book small: drop strangers met once long ago, cap the total. */
export function pruneRels(book, now) {
  const list = Object.values(book);
  for (const r of list) if (r.id != null && (r.talks || 0) <= 1 && Math.abs(r.feeling) < 1 && now - (r.lastTalk ?? r.met ?? now) > 24 * 10) delete book[r.key];
  const rest = Object.values(book);
  if (rest.length > 40) {
    rest.sort((a, b) => (Math.abs(b.feeling) + (b.talks || 0) * 0.3) - (Math.abs(a.feeling) + (a.talks || 0) * 0.3));
    for (const r of rest.slice(40)) delete book[r.key];
  }
}
