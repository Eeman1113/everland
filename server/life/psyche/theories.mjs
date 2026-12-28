// psyche/theories.mjs: his theories about how the world works (hidden rules, plan §11; paper §2.5, Stage 5).
//
// A theory = { id, statement, key (outcome), cond, dir, confidence, support[], contra[], tests[], status, history[] }.
// Deterministic induction from statistics of what he PERCEIVED (never from the machinery), tested by every later
// observation under the condition, revised on failure ("doubted", "abandoned" — never deleted).
// LLM-proposed theories are validated against the same evidence before they count.

import { CONFIG } from './config.mjs';
import { clamp, num, r3, r4, ringPush, F, keywords, clip, dayOf } from './util.mjs';

export const OUTCOMES = {
  'tram:late': { label: 'how late the tram is', more: 'the tram runs late', less: 'the tram runs on time', unit: 'min' },
  'tram:wait': { label: 'the wait for a tram', more: 'I wait longer for the tram', less: 'trams come quickly', unit: 'min' },
  'shop:busy': { label: 'how busy the shop is', more: 'the shop gets busy', less: 'the shop is quiet', unit: 'customers' },
  'crowd': { label: 'how crowded it is', more: 'places get crowded', less: 'places are quiet', unit: '' },
  'tips': { label: 'tips', more: 'customers tip more', less: 'customers tip less', unit: '¥' },
};
export const CONDS = {
  rain: 'when it rains', heavyRain: 'in heavy rain', typhoon: 'when a typhoon comes through', sunny: 'on sunny days', cold: 'on cold days', hot: 'on hot days',
  payday: 'on paydays', weekend: 'at weekends', holiday: 'on holidays', morning: 'in the mornings', lunch: 'at lunchtime', evening: 'in the evenings',
  'dow:0': 'on Sundays', 'dow:1': 'on Mondays', 'dow:2': 'on Tuesdays', 'dow:3': 'on Wednesdays', 'dow:4': 'on Thursdays', 'dow:5': 'on Fridays', 'dow:6': 'on Saturdays',
  'season:summer': 'in summer', 'season:winter': 'in winter', 'season:spring': 'in spring', 'season:autumn': 'in autumn',
};
const COND_WORDS = { rain: ['rain', 'raining', 'rainy', 'wet'], heavyRain: ['heavy', 'pour', 'pouring', 'downpour'], typhoon: ['typhoon', 'storm'], payday: ['payday', 'paydays', 'pay'],
  weekend: ['weekend', 'weekends', 'saturday', 'sunday'], evening: ['evening', 'evenings', 'night'], morning: ['morning', 'mornings'], lunch: ['lunch', 'lunchtime', 'noon'],
  sunny: ['sunny', 'sun'], cold: ['cold'], hot: ['hot', 'heat'] };
const OUT_WORDS = { 'tram:late': ['tram', 'late', 'delay', 'delayed'], 'tram:wait': ['wait', 'tram'], 'shop:busy': ['busy', 'shop', 'customer', 'rush', 'queue', 'line'], crowd: ['crowded', 'crowd', 'packed'], tips: ['tip', 'tips'] };

export function seedTheories() { return { list: [], stats: {}, seq: 0, lastInduceDay: 0 }; }

/** What could he measure in this event? (only perceived events). Returns [{key, value}]. */
export function observationsOf(ev) {
  if (!ev || ev.perceived === false) return [];
  const f = F(ev), out = [];
  const ty = String(ev.type);
  const delay = num(f.delayMin, num(f.lateMin, NaN));
  if (Number.isFinite(delay) && /rode|boarded|alighted|tram|tramLate|tramDelay|delay|arrived/i.test(ty) && (f.vehicle ? /tram|bus|train/i.test(f.vehicle) : true)) out.push({ key: 'tram:late', value: delay });
  const wait = num(f.waitMin, NaN);
  if (Number.isFinite(wait) && /boarded|tram|wait/i.test(ty)) out.push({ key: 'tram:wait', value: wait });
  const cust = num(f.customers, num(f.busy, num(f.orders, NaN)));
  if (Number.isFinite(cust) && (/work|shift/i.test(String(f.kind || '')) || /shift|work|activityEnd/i.test(ty))) out.push({ key: 'shop:busy', value: cust });
  const crowd = num(f.crowd, NaN);
  if (Number.isFinite(crowd)) out.push({ key: f.place ? `crowd:${f.place}` : 'crowd', value: crowd });
  if (Number.isFinite(num(f.tips, NaN))) out.push({ key: 'tips', value: num(f.tips) });
  // a generic measurement another module can attach: effects.observe = { key, label?, value, more?, less? }
  const o = f.observe;
  if (o && typeof o === 'object' && typeof o.key === 'string' && Number.isFinite(num(o.value, NaN))) {
    out.push({ key: o.key, value: num(o.value), label: o.label, more: o.more, less: o.less });
  }
  return out;
}

const addStat = (s, x) => { s[0]++; s[1] += x; s[2] += x * x; };
const meanOf = (s) => (s[0] ? s[1] / s[0] : 0);
const varOf = (s) => (s[0] > 1 ? Math.max(0, (s[2] - s[1] * s[1] / s[0]) / (s[0] - 1)) : 0);

/** Record observations under the conditions he could perceive at the time; run tests of existing theories. */
export function observe(TH, obs, conds, evId, t) {
  const tested = [];
  for (const o of obs) {
    const S = TH.stats[o.key] || (TH.stats[o.key] = { all: [0, 0, 0], c: {}, label: o.label || null, more: o.more || null, less: o.less || null, last: 0 });
    addStat(S.all, o.value);
    S.last = r3(t);
    for (const c of conds) {
      const cs = S.c[c] || (S.c[c] = [0, 0, 0, []]);
      addStat(cs, o.value);
      ringPush(cs[3], [evId, r3(o.value)], CONFIG.theories.idsKeep);
    }
    for (const th of TH.list) {
      if (th.key !== o.key || th.status === 'abandoned' || th.status === 'hunch') continue;
      if (!conds.includes(th.cond)) continue;
      // the prediction holds when the outcome lands nearer the level he expects under the condition than the usual level
      const base = baselineNot(S, th.cond);
      const thr = th.stats && Number.isFinite(th.stats.muC) ? (th.stats.muC + base) / 2 : base;
      const held = th.dir > 0 ? o.value > thr : o.value < thr;
      testTheory(th, { t, evId, held, value: o.value, base: thr });
      tested.push(th);
    }
  }
  // keep stats bounded: rounding
  for (const o of obs) { const S = TH.stats[o.key]; S.all = S.all.map(r4); }
  return tested;
}

function baselineNot(S, cond) {
  const c = S.c[cond] || [0, 0, 0];
  const n = S.all[0] - c[0];
  return n > 0 ? (S.all[1] - c[1]) / n : meanOf(S.all);
}

function confOf(s, c) { return r3(((s + 1) / (s + c + 2)) * (1 - Math.exp(-(s + c) / 6))); }

export function testTheory(th, { t, evId, held, value, base }) {
  const C = CONFIG.theories;
  if (held) { th.s++; if (evId) ringPush(th.support, evId, C.idsKeep); }
  else { th.c++; if (evId) ringPush(th.contra, evId, C.idsKeep); }
  ringPush(th.tests, [r3(t), evId || null, held ? 1 : 0, r3(value), r3(base)], C.testsKeep);
  th.confidence = confOf(th.s, th.c);
  ringPush(th.confHistory ||= [], [r3(t), r3(th.confidence)], C.testsKeep);   // for the observer
  const recent = th.tests.slice(-C.doubtWindow);
  const fails = recent.filter((x) => !x[2]).length;
  const prev = th.status;
  if (th.status === 'active' && (fails >= C.doubtAfterFails || th.confidence < C.doubtConf)) th.status = 'doubted';
  else if (th.status === 'doubted' && th.confidence < C.abandonConf && th.s + th.c >= C.abandonTests) th.status = 'abandoned';
  else if (th.status === 'doubted' && th.confidence >= 0.5 && fails <= 1) th.status = 'active';
  if (prev !== th.status) th.history.push({ t: r3(t), from: prev, to: th.status, conf: th.confidence, evId: evId || null, why: held ? 'held again' : `failed ${fails} of the last ${recent.length}` });
  th.revisedT = r3(t);
  return prev !== th.status ? th.status : null;
}

/** Daily induction over the statistics. Returns newly formed theories. */
export function induce(TH, t) {
  const C = CONFIG.theories, born = [];
  for (const key in TH.stats) {
    const S = TH.stats[key];
    if (S.all[0] < C.minN) continue;
    for (const cond in S.c) {
      const cs = S.c[cond];
      const isDow = cond.startsWith('dow:') || cond.startsWith('season:');
      const nC = cs[0], nN = S.all[0] - cs[0];
      if (nC < (isDow ? C.minCellDow : C.minCell) || nN < C.minOther) continue;
      const muC = cs[1] / nC, muN = (S.all[1] - cs[1]) / nN;
      const vC = varOf(cs), sN = [nN, S.all[1] - cs[1], S.all[2] - cs[2]], vN = varOf(sN);
      const pooled = Math.sqrt(Math.max(1e-6, ((nC - 1) * vC + (nN - 1) * vN) / Math.max(1, nC + nN - 2)));
      const d = (muC - muN) / pooled;
      const tStat = (muC - muN) / Math.sqrt(Math.max(1e-9, vC / nC + vN / nN));
      if (Math.abs(d) < (isDow ? C.minDDow : C.minD) || Math.abs(tStat) < C.minT || nC * d * d < (isDow ? C.minEvidenceDow : C.minEvidence)) continue;
      const dir = Math.sign(d);
      const id = `th:${key}|${cond}`;
      let th = TH.list.find((x) => x.id === id);
      if (th) continue;   // existing theories evolve by tests, not by re-induction
      if (TH.list.length >= C.cap) continue;
      const sup = cs[3].filter(([, v]) => (dir > 0 ? v > muN : v < muN)).map(([id2]) => id2);
      const con = cs[3].filter(([, v]) => !(dir > 0 ? v > muN : v < muN)).map(([id2]) => id2);
      TH.seq++;
      th = {
        id, n: TH.seq, key, cond, dir, statement: statementOf(S, key, cond, dir), source: 'induced',
        s: sup.length, c: con.length, confidence: 0, support: sup, contra: con, tests: [], status: 'active',
        stats: { muC: r3(muC), muN: r3(muN), d: r3(d), t: r3(tStat), nC, nN }, createdT: r3(t), revisedT: r3(t),
        history: [{ t: r3(t), from: null, to: 'active', why: `noticed after ${nC} times ${CONDS[cond] || cond} (vs ${nN} otherwise)` }],
      };
      th.confidence = confOf(th.s, th.c);
      TH.list.push(th);
      born.push(th);
    }
  }
  TH.lastInduceDay = dayOf(t);
  return born;
}

export function statementOf(S, key, cond, dir) {
  const base = OUTCOMES[key] || (key.startsWith('crowd:') ? { more: `${key.slice(6)} gets crowded`, less: `${key.slice(6)} is quiet` } : null);
  const more = S?.more || base?.more || `${S?.label || key} goes up`;
  const less = S?.less || base?.less || `${S?.label || key} goes down`;
  return `${dir > 0 ? more : less} ${CONDS[cond] || `when ${cond}`}`;
}

/**
 * An LLM-proposed theory. evidence ids must be perceived events (validated by the caller's isPerceived).
 * Maps onto known statistics when the words allow; otherwise it is a hunch with capped confidence.
 */
export function proposeTheory(TH, { statement, evidence = [], confidence = 0.5, source = 'llm', t, isPerceived }) {
  const C = CONFIG.theories;
  const ev = (evidence || []).filter((id) => typeof id === 'string' && isPerceived(id));
  if (!statement || String(statement).length < 8) return { ok: false, why: 'empty statement' };
  if (!ev.length) return { ok: false, why: 'no perceived evidence' };
  const kw = new Set(keywords(statement).concat(String(statement).toLowerCase().split(/\W+/)));
  let cond = null, key = null, best = 0;
  for (const c in COND_WORDS) { const m = COND_WORDS[c].filter((w) => kw.has(w)).length; if (m > best) { best = m; cond = c; } }
  if (kw.has('heavy') && cond === 'rain') cond = 'heavyRain';
  best = 0;
  for (const k in OUT_WORDS) { const m = OUT_WORDS[k].filter((w) => kw.has(w)).length; if (m > best) { best = m; key = k; } }
  const dir = /\b(less|fewer|quiet|on time|early|quick|slow(er)? day)\b/i.test(statement) ? -1 : 1;
  const id = key && cond ? `th:${key}|${cond}` : `th:hunch:${TH.seq + 1}`;
  const existing = TH.list.find((x) => x.id === id);
  if (existing) {
    existing.history.push({ t: r3(t), from: existing.status, to: existing.status, why: `${source} restated it: "${clip(statement, 80)}"`, evidence: ev.slice(0, 6) });
    if (existing.dir !== dir) return { ok: true, theory: existing, why: 'contradicts his own stronger theory; kept as a note' };
    return { ok: true, theory: existing, why: 'already held' };
  }
  TH.seq++;
  const S = key ? TH.stats[key] : null;
  let s = ev.length, c = 0, status = 'hunch', stats = null;
  if (S && cond && S.c[cond]) {
    const cs = S.c[cond], muN = baselineNot(S, cond);
    s = cs[3].filter(([, v]) => (dir > 0 ? v > muN : v < muN)).length;
    c = cs[3].length - s;
    status = s > c ? 'active' : 'doubted';
    stats = { muC: r3(meanOf(cs)), muN: r3(muN), nC: cs[0] };
  }
  const th = {
    id, n: TH.seq, key: key || 'hunch', cond: cond || null, dir, statement: clip(statement, 140), source, s, c,
    confidence: status === 'hunch' ? r3(Math.min(C.hunchMaxConf, num(confidence, 0.3), 0.1 * ev.length + 0.1)) : confOf(s, c),
    support: ev.slice(0, C.idsKeep), contra: [], tests: [], status, stats, createdT: r3(t), revisedT: r3(t),
    history: [{ t: r3(t), from: null, to: status, why: `${source} proposed it from ${ev.length} episode(s)${stats ? `; his own tally: ${s} for, ${c} against` : ''}` }],
  };
  if (TH.list.length >= C.cap) return { ok: false, why: 'too many theories' };
  TH.list.push(th);
  return { ok: true, theory: th };
}

export function relevantTheories(TH, conds, { min = 0.5, limit = 3 } = {}) {
  const list = TH.list.filter((x) => (x.status === 'active') && x.confidence >= min);
  return list.map((x) => ({ x, rel: (conds.includes(x.cond) ? 1 : 0) + x.confidence })).sort((a, b) => b.rel - a.rel || (a.x.id < b.x.id ? -1 : 1)).slice(0, limit).map((y) => y.x);
}

export function predictFrom(TH, key, conds) {
  const S = TH.stats[key];
  if (!S) return null;
  let best = null;
  for (const th of TH.list) if (th.key === key && th.status === 'active' && conds.includes(th.cond) && (!best || th.confidence > best.confidence)) best = th;
  const base = meanOf(S.all);
  if (!best) return { key, expected: r3(base), confidence: S.all[0] >= 5 ? 0.5 : 0.3, theoryId: null };
  const cs = S.c[best.cond];
  return { key, expected: r3(meanOf(cs)), baseline: r3(baselineNot(S, best.cond)), dir: best.dir, confidence: best.confidence, theoryId: best.id, statement: best.statement };
}
