// psyche/expect.mjs: expectation records, surprise, salience, and the queue of consequences worth reflecting on
// (paper §2.4 step 1 "register outcome vs expectation"; plan §7 expectation records, §8.2 triggers).

import { CONFIG } from './config.mjs';
import { clamp, num, r3, ringPush, F, dayOf, clip, keywords } from './util.mjs';
import { actorsOf, normType } from './appraisal.mjs';

/** Bounded lists; what falls off goes to X.spill, which the host-side module appends to psyche-archive.jsonl. */
export function keep(X, list, item) {
  const gone = ringPush(X[list], item, CONFIG.reflection.keep);
  if (gone.length) (X.spill || (X.spill = [])).push(...gone.map((g) => ({ list, item: g })));
}

export function seedExpect() {
  return { pending: [], resolved: [], decisions: [], queue: [], done: [], seq: 0, perDay: {}, budgetDay: { day: 0, deep: 0, brief: 0 } };
}

/** expect({about, prediction, confidence, due, decisionId, stake?, valence?, theoryId?, text?}) → id */
export function addExpectation(X, { t, about, prediction = {}, confidence = 0.7, due, decisionId = null, stake = 0.5, valence = 0.5, theoryId = null, text = '' }) {
  X.seq++;
  const id = `x${X.seq}`;
  const p = typeof prediction === 'string' ? { text: prediction } : { ...prediction };
  const e = { id, t: r3(t), about: clip(about || p.text || '', 80), prediction: p, confidence: r3(clamp(num(confidence, 0.7), 0.02, 0.98)),
    due: r3(num(due, t + 2)), decisionId, theoryId, stake: r3(clamp(num(stake, 0.5))), valence: r3(clamp(num(valence, 0.5), -1, 1)),
    text: clip(text || p.text || about || '', 140), status: 'pending' };
  X.pending.push(e);
  if (X.pending.length > CONFIG.expect.maxPending) {
    const gone = X.pending.shift();
    gone.status = 'dropped';
    keep(X, 'resolved', gone);
  }
  return id;
}

function typeOk(p, ev) {
  if (!p.type) return true;
  const list = Array.isArray(p.type) ? p.type : String(p.type).split('|');
  return list.some((x) => x.toLowerCase() === String(ev.type).toLowerCase());
}
export function matches(exp, ev) {
  const p = exp.prediction || {}, f = F(ev);
  if (!p.type && !p.place && !p.actor && !p.field) return false;   // free-text predictions are resolved by the caller
  if (!typeOk(p, ev)) return false;
  if (p.from !== undefined && ev.t < num(p.from)) return false;     // e.g. "Takumi will turn up at 19:00", not at lunch
  if (p.place && !String(f.place || '').toLowerCase().includes(String(p.place).toLowerCase())) return false;
  if (p.actor) {
    const a = actorsOf(ev).map((x) => x.toLowerCase());
    if (!a.some((x) => x.includes(String(p.actor).toLowerCase()))) return false;
  }
  if (p.field && !Number.isFinite(num(f[p.field], NaN))) return false;
  return true;
}

export function surpriseOf(conf, held) {
  const fl = CONFIG.expect.surpriseFloorP;
  const pa = clamp(held ? conf : 1 - conf, fl, 1);
  return r3(clamp(-Math.log(pa) / -Math.log(fl)));
}

/** Check one event against pending expectations. Returns resolved records. */
export function resolveWithEvent(X, ev) {
  const out = [];
  for (let i = 0; i < X.pending.length; i++) {
    const e = X.pending[i];
    if (ev.t < e.t || ev.t > e.due + CONFIG.expect.graceH) continue;
    const p = e.prediction, f = F(ev);
    const failOn = p.failOn ? new RegExp(`^(${String(p.failOn)})$`, 'i') : p.actor ? /(Missed|Broken|Cancel(l)?ed|NoShow|StoodUp|Postponed)$/i : null;
    const failing = failOn && failOn.test(normType(ev)) && (!p.actor || actorsOf(ev).some((a) => a.toLowerCase().includes(String(p.actor).toLowerCase())));
    if (!failing && !matches(e, ev)) continue;
    let held = failing ? false : p.occurs !== false, err = null;
    if (p.field && !failing) {
      const x = num(f[p.field]), v = num(p.value), tol = Math.max(1e-6, num(p.tol, Math.abs(v) * 0.2 + 1));
      err = x - v;
      held = p.op === '<=' ? x <= v + tol : p.op === '>=' ? x >= v - tol : Math.abs(err) <= tol;
    }
    X.pending.splice(i--, 1);
    out.push(finish(X, e, { held, ev, err, t: ev.t }));
  }
  return out;
}

/** Time passes: expectations past due resolve as "it did not happen" (or "as expected, it didn't"). */
export function resolveDue(X, t) {
  const out = [];
  for (let i = 0; i < X.pending.length; i++) {
    const e = X.pending[i];
    const p = e.prediction || {};
    if (!(p.type || p.place || p.actor || p.field)) { if (t > e.due + 24) { X.pending.splice(i--, 1); e.status = 'lapsed'; keep(X, 'resolved', e); } continue; }
    if (t <= e.due + CONFIG.expect.graceH) continue;
    X.pending.splice(i--, 1);
    out.push(finish(X, e, { held: p.occurs === false, ev: null, err: null, t: e.due + CONFIG.expect.graceH }));
  }
  return out;
}

/** The caller can resolve a free-text expectation itself. */
export function resolveManually(X, id, { held, t, eventId = null, actual = '' }) {
  const i = X.pending.findIndex((e) => e.id === id);
  if (i < 0) return null;
  const e = X.pending.splice(i, 1)[0];
  return finish(X, e, { held: !!held, ev: eventId ? { id: eventId, t, type: 'manual', text: actual } : null, err: null, t, actual });
}

function finish(X, e, { held, ev, err, t, actual }) {
  e.status = held ? 'held' : 'failed';
  e.outcomeT = r3(t);
  e.eventId = ev?.id || null;
  e.actual = clip(actual || (ev ? ev.text || ev.type : held ? 'as expected, it did not happen' : `it had not happened by ${hm(e.due)}`), 140);
  e.err = err === null ? null : r3(err);
  e.surprise = surpriseOf(e.confidence, held);
  keep(X, 'resolved', e);
  return e;
}
const hm = (t) => { const h = ((t % 24) + 24) % 24; return `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`; };

/** salience = surprise^0.7 × (0.2 + 0.8 × noisyOr(w·x)) */
export function salienceOf(surprise, parts) {
  const W = CONFIG.reflection.w;
  let keep = 1;
  for (const k in W) keep *= 1 - clamp(W[k] * clamp(num(parts[k])));
  return r3(Math.pow(clamp(surprise), 0.7) * (0.2 + 0.8 * (1 - keep)));
}

export function enqueue(X, item) {
  const C = CONFIG.reflection;
  const day = dayOf(item.t);
  const pd = X.perDay[day] || (X.perDay[day] = { candidates: 0, queued: 0, deep: 0, brief: 0, max: 0 });
  pd.candidates++;
  pd.max = Math.max(pd.max, item.salience);
  if (item.salience < C.briefAt) return null;
  if (item.eventId && X.queue.some((q) => q.eventId === item.eventId)) return null;
  X.seq++;
  const q = { id: `rq${X.seq}`, ...item, day, depth: item.salience >= C.deepAt ? 'deep' : 'brief', status: 'queued' };
  X.queue.push(q);
  pd.queued++; pd[q.depth]++;
  if (X.queue.length > C.queueCap) {
    X.queue.sort((a, b) => b.salience - a.salience || (a.id < b.id ? -1 : 1));
    for (const g of X.queue.splice(C.queueCap)) { g.status = 'let go'; keep(X, 'done', g); }
  }
  const days = Object.keys(X.perDay).map(Number).sort((a, b) => a - b);
  if (days.length > 400) for (const d of days.slice(0, days.length - 400)) delete X.perDay[d];
  return q;
}

/** The ranked queue; lapses old items (kept as 'let go'); respects the per-day deep budget. */
export function dueQueue(X, t, { budgetLeft = Infinity } = {}) {
  const C = CONFIG.reflection;
  const day = dayOf(t);
  if (X.budgetDay.day !== day) X.budgetDay = { day, deep: 0, brief: 0 };
  for (let i = 0; i < X.queue.length; i++) {
    const q = X.queue[i];
    if (q.status === 'queued' && t - q.t > C.expireDays * 24) { q.status = 'let go'; X.queue.splice(i--, 1); keep(X, 'done', q); }
  }
  const ranked = X.queue.filter((q) => q.status === 'queued' || q.status === 'packeted').sort((a, b) => b.salience - a.salience || (a.id < b.id ? -1 : 1));
  let deepLeft = Math.max(0, Math.min(C.maxDeepPerDay - X.budgetDay.deep, num(budgetLeft, Infinity)));
  return ranked.map((q) => {
    let depth = q.depth;
    if (depth === 'deep') { if (deepLeft > 0) deepLeft--; else depth = 'brief'; }
    return { ...q, depthNow: depth };
  });
}

export function noteDecision(X, { decisionId, t, chosen, options = [], reason = '', influences = [] }) {
  if (!decisionId) return null;
  const d = { decisionId, t: r3(t), chosen: chosen && typeof chosen === 'object' ? { id: chosen.id, label: clip(chosen.label || chosen.id, 60) } : { id: String(chosen ?? ''), label: String(chosen ?? '') },
    options: options.slice(0, 8).map((o) => (typeof o === 'object' ? { id: o.id, label: clip(o.label || o.id, 60) } : { id: String(o), label: String(o) })),
    reason: clip(reason, 160), influences: influences.slice(0, 8) };
  const i = X.decisions.findIndex((x) => x.decisionId === decisionId);
  if (i >= 0) X.decisions[i] = d; else keep(X, 'decisions', d);
  return d;
}

export const goalOverlap = (goals, text) => {
  const kw = new Set(keywords(text));
  return goals.some((g) => g.keys.some((k) => kw.has(k))) ? 1 : 0;
};
