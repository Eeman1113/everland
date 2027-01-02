// psyche/prefs.mjs: slow, evidence-driven drift of likes, dislikes and quirks (plan §8.3).
//
// Psyche never edits identity. It proposes patches; the Mind applies them. A patch never deletes: a fading like is
// moved to `formerLikes` with the previous value archived and the evidence attached.

import { CONFIG } from './config.mjs';
import { clamp, num, r3, keywords, clip, ringPush, dayOf } from './util.mjs';

// hand-made synonym keys so exposure is recognisable in event text
const EXTRA_KEYS = [
  [/jazz|vinyl/i, ['jazz', 'vinyl', 'record', 'coltrane', 'davis', 'monk']],
  [/ramen/i, ['ramen', 'miso', 'noodle']],
  [/walk/i, ['walk', 'stroll']],
  [/river/i, ['river', 'kawa']],
  [/cigarette|tobacco|smok/i, ['cigarette', 'smoke', 'tobacco']],
  [/crowd/i, ['crowded', 'crowd', 'packed', 'rush']],
  [/train|tram/i, ['tram', 'train']],
  [/sweet|dessert/i, ['dessert', 'sweet', 'cake', 'parfait']],
  [/napkin/i, ['work', 'counter', 'shift', 'serve', 'napkin']],
  [/counter|order/i, ['work', 'counter', 'shift', 'order']],
  [/past/i, ['past', 'nagoya', 'before']],
];

export function keysFor(text) {
  const k = new Set(keywords(text).filter((w) => !['classic', 'early', 'morning', 'along', 'hand', 'rolled', 'overly', 'asked', 'always', 'perfect', 'before', 'taking'].includes(w)));
  for (const [re, extra] of EXTRA_KEYS) if (re.test(text)) for (const x of extra) k.add(x);
  return [...k].sort();
}

export function seedPrefs(identity = {}, t, memTexts = []) {
  const items = [];
  const mk = (field, value) => {
    const keys = keysFor(value);
    // last exposure from his remembered moments (mem) if any matches; else assume recent (seed, never contradict)
    // (his mem covers only the last few days, so no match means "unknown", seeded as now)
    let last = -Infinity;
    for (const m of memTexts) if (keys.some((k) => m.kw.has(k))) last = Math.max(last, m.t);
    if (!Number.isFinite(last)) last = t;
    items.push({ id: `${field}:${value}`, field, value, keys, strength: 1, lastT: r3(last), n: 0, vSum: 0, status: 'active', since: r3(t) });
  };
  for (const v of identity.likes || []) mk('likes', v);
  for (const v of identity.dislikes || []) mk('dislikes', v);
  for (const v of identity.quirks || []) mk('quirks', v);
  return { items, cand: {}, proposals: [], seq: 0 };
}

/** An experience whose text matches a like/dislike/quirk counts as exposure; also candidate topics. */
export function exposePrefs(R, { t, kw, v, id, label, candidate = true }) {
  let hit = false;
  for (const it of R.items) {
    if (it.status === 'archived') continue;
    if (!it.keys.some((k) => kw.has(k))) continue;
    hit = true;
    it.lastT = r3(t); it.n++; it.vSum = r3(it.vSum + v);
    if (it.status === 'fading' && it.strength < 1) it.strength = r3(clamp(it.strength + 0.1));
  }
  if (!hit && candidate && label) {
    const key = String(label).toLowerCase();
    const c = R.cand[key] || (R.cand[key] = { label: clip(label, 60), n: 0, vSum: 0, days: [], ids: [], first: r3(t) });
    c.n++; c.vSum = r3(c.vSum + v);
    const d = dayOf(t);
    if (!c.days.includes(d)) { c.days.push(d); if (c.days.length > 60) c.days.shift(); }
    if (id && !c.ids.includes(id)) ringPush(c.ids, id, 12);
    c.last = r3(t);
    const ks = Object.keys(R.cand);
    if (ks.length > CONFIG.prefs.candCap) {
      ks.sort((a, b) => R.cand[a].last - R.cand[b].last);
      for (const k of ks.slice(0, ks.length - CONFIG.prefs.candCap)) delete R.cand[k];
    }
  }
}

/** The fields a preference item can live in (beliefs are the Mind's own list, never a pref item). */
export const PREF_FIELDS = new Set(['likes', 'dislikes', 'quirks']);
/** A usable preference item: a known field and a real, non-empty text value. */
export const validItem = (it) => !!it && PREF_FIELDS.has(it.field) && typeof it.value === 'string' && it.value.trim().length > 0 && it.value !== 'undefined';

/** Day close: fades and new likes/dislikes → proposals. sp = his set point (the "normal" valence). */
export function closePrefsDay(R, day, t, sp) {
  const C = CONFIG.prefs, out = [];
  for (const it of R.items) {
    if (it.status === 'archived' || it.status === 'proposed-move' || it.status === 'invalid') continue;
    if (!validItem(it)) continue;
    const idleDays = (t - it.lastT) / 24;
    const start = it.field === 'quirks' ? C.quirkFadeStartDays : C.fadeStartDays;
    const end = it.field === 'quirks' ? C.quirkFadeDays : C.likeFadeDays;
    if (idleDays > start) {
      const s = r3(clamp(1 - 0.55 * (idleDays - start) / (end - start)));
      if (s < it.strength) { it.strength = s; it.status = 'fading'; }
      // one notice per fading step: a move the Mind declined is proposed again only once the like has faded a further
      // step (not every day at the same strength)
      const stepOk = !Number.isFinite(it.proposedAt) || it.strength <= it.proposedAt - C.fadeStep;
      if (it.strength < C.proposeBelow && it.field !== 'dislikes' && stepOk) {
        it.status = 'proposed-move'; it.proposedAt = it.strength;
        out.push(propose(R, t, { op: 'move', field: it.field, to: it.field === 'likes' ? 'formerLikes' : 'formerQuirks', value: it.value,
          reason: `no ${it.field === 'quirks' ? 'occasion for it' : 'contact with it'} for ${Math.round(idleDays)} days (last ${dayOf(it.lastT)})`,
          evidence: [{ cond: 'noExposureDays', value: Math.round(idleDays) }, { cond: 'lastExposureDay', value: dayOf(it.lastT) }] }));
      }
    }
  }
  for (const key in R.cand) {
    const c = R.cand[key];
    if (c.proposed) continue;
    const span = c.days.length ? c.days[c.days.length - 1] - c.days[0] : 0;
    const mean = c.n ? c.vSum / c.n : 0;
    if (c.n >= C.newLikeMinN && span >= C.newLikeMinDays && mean >= sp + C.newLikeMargin) {
      c.proposed = true;
      out.push(propose(R, t, { op: 'add', field: 'likes', value: c.label, reason: `${c.n} times over ${span} days, and it lifted him (mean valence ${r3(mean)} vs normal ${r3(sp)})`, evidence: c.ids.slice() }));
    } else if (c.n >= C.newDislikeMinN && mean <= sp + C.newDislikeMargin && span >= 7) {
      c.proposed = true;
      out.push(propose(R, t, { op: 'add', field: 'dislikes', value: c.label, reason: `${c.n} times and it reliably soured him (mean valence ${r3(mean)} vs normal ${r3(sp)})`, evidence: c.ids.slice() }));
    }
  }
  return out;
}

function propose(R, t, p) {
  R.seq++;
  const pr = { id: `pref${R.seq}`, t: r3(t), day: dayOf(t), status: 'pending', archive: p.op === 'move' ? { field: p.field, value: p.value, t: r3(t) } : null, ...p };
  R.proposals.push(pr);
  if (R.proposals.length > 200) R.proposals.splice(0, R.proposals.length - 200);
  return pr;
}

export function prefLists(R) {
  const likes = R.items.filter((i) => i.field === 'likes' && i.status !== 'archived');
  const dislikes = R.items.filter((i) => i.field === 'dislikes' && i.status !== 'archived');
  return { likes, dislikes };
}
