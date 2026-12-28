// psyche/personality.mjs: Big Five as numbers in code, seeded from his identity text, drifting only from sustained
// evidence, every change logged with evidence ids ("traceable personality drift", Generative Life Agents).
//
// Scale 0..1, population mean 0.5, SD 0.15. The LLM never writes these.
//
// SEED MAPPING (documented, deterministic): base 0.5 per trait, plus age norms at 58, plus one delta per keyword rule
// that matches his identity text (personality, background, speaking, likes, dislikes, quirks) and his beliefs.
// Each rule fires at most once. Result clamped to 0.15..0.85.

import { CONFIG } from './config.mjs';
import { clamp, num, r3, r6, ringPush, dayOf, clip } from './util.mjs';

export const TRAITS = ['O', 'C', 'E', 'A', 'N'];
export const TRAIT_NAMES = { O: 'openness', C: 'conscientiousness', E: 'extraversion', A: 'agreeableness', N: 'neuroticism' };

// Age norms (Roberts, Walton & Viechtbauer 2006; Soto et al. 2011 cross-sectional): by the late 50s C and A sit higher,
// N lower, E and O slightly lower than the young-adult mean. Expressed as deltas on the 0..1 scale (≈ 0.2–0.35 SD).
export const AGE_NORMS_58 = { O: -0.03, C: 0.05, E: -0.02, A: 0.04, N: -0.04 };

export const SEED_RULES = [
  { re: /\breserved\b|\bquiet\b(?! pride)|keeps to himself|introvert/i, d: { E: -0.12 }, why: 'reserved / quiet → lower extraversion' },
  { re: /quiet evenings restore me|quiet, steady life|slower rhythm/i, d: { E: -0.04, N: -0.01 }, why: 'prefers quiet evenings and a slower rhythm → lower extraversion' },
  { re: /notices the small details|small details|meticulous|perfect triangle|precise/i, d: { C: 0.08, O: 0.03 }, why: 'notices small details / meticulous → higher conscientiousness' },
  { re: /\balways arranges\b|ritual|routine|discipline/i, d: { C: 0.07 }, why: 'rituals and discipline → higher conscientiousness' },
  { re: /burn(ed|t)? ?out|burnout|relentless pace/i, d: { N: 0.08 }, why: 'burnout history → higher neuroticism (vulnerability)' },
  { re: /masking his fatigue|masks?/i, d: { N: 0.02, E: -0.02 }, why: 'masks fatigue → a little more inner strain, less expressed' },
  { re: /dry humou?r|dry-witted|deadpan/i, d: { O: 0.03, A: -0.03 }, why: 'dry, deadpan humour → slightly higher openness, slightly lower agreeableness' },
  { re: /sarcasm/i, d: { A: -0.02 }, why: 'occasional sarcasm → slightly lower agreeableness' },
  { re: /quiet pride|\bpride\b/i, d: { A: -0.02, C: 0.02 }, why: 'quiet pride → standards high, slightly less yielding' },
  { re: /jazz|vinyl/i, d: { O: 0.05 }, why: 'classic jazz vinyl → aesthetic openness' },
  { re: /being asked about his past/i, d: { E: -0.03, N: 0.02 }, why: 'guarded about his past → lower extraversion' },
  { re: /crowded trains/i, d: { E: -0.02 }, why: 'dislikes crowds → lower extraversion' },
  { re: /climbing the ladder|three decades/i, d: { C: 0.04 }, why: 'three decades of steady career → conscientiousness' },
  { re: /my rhythm matters more than others' expectations/i, d: { A: -0.02 }, why: '"my rhythm matters more than others\' expectations" → slightly lower agreeableness' },
  { re: /steady money steadies my mind|cushion|savings/i, d: { C: 0.02, N: 0.01 }, why: 'money as steadiness → prudence' },
];

export function seedPersonality(identity = {}, beliefs = []) {
  const text = [identity.personality, identity.background, identity.speaking, ...(identity.likes || []), ...(identity.dislikes || []),
    ...(identity.quirks || []), ...(beliefs || [])].filter(Boolean).join(' \n ');
  const v = { O: 0.5, C: 0.5, E: 0.5, A: 0.5, N: 0.5 };
  const hits = [];
  for (const t of TRAITS) v[t] += AGE_NORMS_58[t];
  hits.push({ rule: 'age norms at 58 (Roberts et al. 2006)', d: AGE_NORMS_58 });
  for (const r of SEED_RULES) {
    const m = r.re.exec(text);
    if (!m) continue;
    for (const t in r.d) v[t] += r.d[t];
    hits.push({ rule: r.why, d: r.d, match: clip(m[0], 40) });
  }
  for (const t of TRAITS) v[t] = r6(clamp(v[t], 0.15, 0.85));
  return {
    v, seed: { v: { ...v }, hits },
    drift: [],                                     // drift events (all kept; ≤ a handful a year)
    days: [],                                      // [day, {O,C,E,A,N} raw metrics, {trait: [evidence ids]}]
    base: null,                                    // EMA baselines {trait: [mu, var]}
    yearUsed: {},                                  // gameYear → {trait: |sum delta|}
    lastWindowDay: 0, lastAgeYear: null,
  };
}

/** Daily raw behaviour metrics → stored for windowed evidence. metrics/evidence built by index.mjs during the day. */
export function closePersonalityDay(Pz, day, metrics, evidence) {
  const C = CONFIG.personality;
  ringPush(Pz.days, [day, metrics, evidence], C.windowDays * 2);
  if (!Pz.base) { Pz.base = {}; for (const t of TRAITS) Pz.base[t] = [num(metrics[t]), 1]; }
  const z = {};
  Pz.nDays = (Pz.nDays || 0) + 1;
  const a = Math.max(1 / Pz.nDays, 1 / C.baselineTauDays);   // running mean while young, then an EMA
  for (const t of TRAITS) {
    const [mu, vr] = Pz.base[t];
    const x = num(metrics[t]);
    z[t] = clamp((x - mu) / Math.sqrt(Math.max(0.25, vr)), -2, 2) / 2;
    const mu2 = mu + a * (x - mu);
    Pz.base[t] = [r6(mu2), r6((1 - a) * vr + a * (x - mu) * (x - mu2))];
  }
  Pz.days[Pz.days.length - 1].push(z);
}

/** Every windowDays: look for sustained evidence; returns drift events applied. */
export function maybeDrift(Pz, day, t) {
  const C = CONFIG.personality, out = [];
  if (day - Pz.lastWindowDay < C.windowDays || (Pz.nDays || 0) < C.warmupDays) return out;
  const win = Pz.days.filter((d) => d[0] > day - C.windowDays && d[3]);
  Pz.lastWindowDay = day;
  if (win.length < C.windowDays * 0.8) return out;
  const year = Math.floor((day - 1) / 365);
  const used = Pz.yearUsed[year] || (Pz.yearUsed[year] = {});
  const cap = C.capSDPerYear * C.sd;
  for (const tr of TRAITS) {
    const zs = win.map((d) => d[3][tr]);
    const mean = zs.reduce((s, x) => s + x, 0) / zs.length;
    const same = zs.filter((x) => Math.sign(x) === Math.sign(mean) && x !== 0).length / zs.length;
    if (Math.abs(mean) < C.minMeanZ || same < C.minSameSign) continue;
    const room = cap - num(used[tr]);
    if (room <= 1e-7) continue;
    const delta = Math.sign(mean) * Math.min(room, C.perWindowSD * C.sd * Math.min(1, Math.abs(mean) / 0.5));
    const ids = [];
    for (const d of win) for (const id of (d[2]?.[tr] || [])) if (ids.length < 10 && !ids.includes(id)) ids.push(id);
    // the window's own numbers are evidence too (also for "less of": the absence is in the daily tallies)
    ids.push({ cond: `daily:${tr}`, value: r3(win.reduce((s, d) => s + num(d[1][tr]), 0) / win.length), baseline: r3(Pz.base[tr][0]), days: [win[0][0], win[win.length - 1][0]] });
    out.push(applyDrift(Pz, { t, day, trait: tr, delta, window: [win[0][0], win[win.length - 1][0]], evidence: ids,
      reason: `${win.length} days of ${mean > 0 ? 'more' : 'less'} ${EVIDENCE_WORDS[tr]} than his own norm (mean z ${r3(mean)}, ${Math.round(same * 100)}% of days)` }));
    used[tr] = r6(num(used[tr]) + Math.abs(delta));
  }
  return out;
}

/** Age maturation: once per game year, tiny, within the same cap. */
export function ageDrift(Pz, day, t, age) {
  const C = CONFIG.personality, out = [];
  const year = Math.floor((day - 1) / 365);
  if (Pz.lastAgeYear === year) return out;
  if (Pz.lastAgeYear === null) { Pz.lastAgeYear = year; return out; }
  Pz.lastAgeYear = year;
  const used = Pz.yearUsed[year] || (Pz.yearUsed[year] = {});
  const cap = C.capSDPerYear * C.sd;
  for (const tr in C.ageSDPerYear) {
    const want = C.ageSDPerYear[tr] * C.sd;
    const room = cap - num(used[tr]);
    if (room <= 1e-7) continue;
    const delta = Math.sign(want) * Math.min(room, Math.abs(want));
    out.push(applyDrift(Pz, { t, day, trait: tr, delta, window: [day - 365, day], evidence: [{ cond: 'age', value: age }],
      reason: `a year older${age ? ` (${age})` : ''}: mean-level maturation (Roberts et al. 2006)` }));
    used[tr] = r6(num(used[tr]) + Math.abs(delta));
  }
  return out;
}

function applyDrift(Pz, { t, day, trait, delta, window, evidence, reason }) {
  const before = Pz.v[trait];
  const after = r6(clamp(before + delta, 0.05, 0.95));
  Pz.v[trait] = after;
  const ev = { id: `drift-${trait}-${day}`, t: r3(t), day, trait, delta: r6(after - before), deltaSD: r6((after - before) / CONFIG.personality.sd), before, after, window, evidence, reason };
  Pz.drift.push(ev);
  if (Pz.drift.length > 400) Pz.drift.splice(0, Pz.drift.length - 400);
  return ev;
}

const EVIDENCE_WORDS = {
  O: 'trying new things', C: 'keeping commitments and duties', E: 'seeking company and talk', A: 'warm exchanges', N: 'negative feeling and strain',
};
