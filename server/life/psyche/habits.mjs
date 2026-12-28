// psyche/habits.mjs: automaticity per cue→behaviour (Lally, van Jaarsveld, Potts & Wardle 2010).
//
// A(n) = 1 − e^(−k·n_eff), n_eff = effective repetitions (≈ one per game day the behaviour is done in its cue).
// k is drawn once per behaviour from a lognormal "days to 95 % of the plateau" (median 66, 18–254), seeded.
// A missed opportunity costs a fraction of a repetition; long disuse fades the habit slowly.
// Cues: time band × day type ('T'), the preceding action ('P'); rituals ('R') and speech habits ('S') too.

import { CONFIG } from './config.mjs';
import { clamp, num, r3, r4, ringPush, dayOf } from './util.mjs';

export const timeBand = (hour) => `h${String(Math.floor(((num(hour) % 24) + 24) % 24 / 2) * 2).padStart(2, '0')}`;
export const cueKeyT = (workday, hour) => `${workday ? 'wd' : 'off'}|${timeBand(hour)}`;

export function seedHabits() { return { list: {}, prev: null, today: { day: 0, done: [] } }; }

export function kFor(rng, beh) {
  const C = CONFIG.habits;
  const z = clamp(rng.normal(0, 1, 'psyche', 'habit-k', beh), -2.2, 2.2);
  const days95 = clamp(Math.exp(Math.log(C.plateauMedianDays) + C.plateauSigma * z), C.plateauMin, C.plateauMax);
  return { k: r6(Math.log(20) / days95), days95: Math.round(days95) };
}
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const Aof = (h) => 1 - Math.exp(-h.k * Math.max(0, h.n));

function ensure(H, rng, kind, cue, beh, t) {
  const key = `${kind}:${cue}→${beh}`;
  let h = H.list[key];
  if (!h) {
    const { k, days95 } = kFor(rng, beh);
    h = H.list[key] = { key, kind, cue, beh, n: 0, k, days95, A: 0, first: dayOf(t), lastDay: 0, dayN: 0, misses: 0, broken: 0, marks: [], curve: [] };
  }
  return h;
}

/** One performance. Returns habits whose strength crossed a mark (for events). */
export function perform(H, rng, { beh, t, workday, hour, prev, kinds = ['T', 'P'], weight = 1 }) {
  const C = CONFIG.habits, day = dayOf(t), crossed = [];
  if (H.today.day !== day) H.today = { day, done: [] };
  if (!H.today.done.includes(beh)) H.today.done.push(beh);
  const cues = [];
  if (kinds.includes('T')) cues.push(['T', cueKeyT(workday, hour)]);
  if (kinds.includes('P') && prev && prev !== beh) cues.push(['P', `after:${prev}`]);
  if (kinds.includes('R')) cues.push(['R', 'ritual']);
  if (kinds.includes('S')) cues.push(['S', 'speech']);
  for (const [kind, cue] of cues) {
    const h = ensure(H, rng, kind, cue, beh, t);
    const before = h.A;
    if (h.lastDay === day) { if (h.dayN < 3) { h.n += C.sameDayExtra * weight; h.dayN++; } }
    else { h.n += weight; h.lastDay = day; h.dayN = 1; }
    h.A = r4(Aof(h));
    for (const m of C.formedMarks) if (before < m && h.A >= m && !h.marks.some((x) => x[0] === m)) { h.marks.push([m, day]); crossed.push({ h, mark: m }); }
    const last = h.curve[h.curve.length - 1];
    if (!last || (day - last[0] >= C.curveEveryDays) || (h.A - last[1] >= C.curveDeltaA) || crossed.some((x) => x.h === h)) ringPush(h.curve, [day, h.A], C.curvePoints);
  }
  if (kinds.includes('T') || kinds.includes('P')) H.prev = beh;
  return crossed;
}

/** Seed a habit directly from his history (n effective repetitions). */
export function seedHabit(H, rng, { kind, cue, beh, n, t, why }) {
  const h = ensure(H, rng, kind, cue, beh, t);
  h.n = Math.max(h.n, n); h.A = r4(Aof(h)); h.lastDay = dayOf(t) - 1; h.seeded = why || 'history';
  for (const m of CONFIG.habits.formedMarks) if (h.A >= m) h.marks.push([m, null]);
  h.curve.push([dayOf(t), h.A]);
  return h;
}

/** Day close: misses for habits whose cue came and went; slow disuse. */
export function closeHabitDay(H, day, { workday }) {
  const C = CONFIG.habits;
  const done = H.today.day === day ? H.today.done : [];
  const doneSet = new Set(done);
  for (const key in H.list) {
    const h = H.list[key];
    if (h.A < 0.05 && h.lastDay < day - 60) continue;
    let opp = false;
    if (h.kind === 'T') opp = h.cue.startsWith(workday ? 'wd|' : 'off|');
    else if (h.kind === 'P') opp = doneSet.has(h.cue.slice(6));
    if (opp && h.lastDay !== day && h.A > 0.05) { h.n = Math.max(0, h.n - C.missCost); h.misses++; }
    if (h.lastDay && day - h.lastDay > C.disuseAfterDays) h.n *= 1 - C.disuseRate;
    h.A = r4(Aof(h));
  }
  // cap: archive the weakest, least recent
  const keys = Object.keys(H.list);
  const gone = [];
  if (keys.length > C.cap) {
    keys.sort((a, b) => (H.list[a].A - H.list[b].A) || (H.list[a].lastDay - H.list[b].lastDay));
    for (const k of keys.slice(0, keys.length - C.cap)) { gone.push(H.list[k]); delete H.list[k]; }
  }
  H.today = { day: day + 1, done: [] };
  return gone;
}

/** Strength of doing `beh` in the current cue. */
export function strengthFor(H, beh, { workday, hour, prev }) {
  const a = H.list[`T:${cueKeyT(workday, hour)}→${beh}`]?.A || 0;
  const b = prev ? (H.list[`P:after:${prev}→${beh}`]?.A || 0) : 0;
  return Math.max(a, 0.85 * b);
}

/** The strongest habit in this cue other than `beh`. */
export function strongestOther(H, beh, cue) {
  const ct = `T:${cueKeyT(cue.workday, cue.hour)}→`, cp = cue.prev ? `P:after:${cue.prev}→` : null;
  let best = null;
  for (const key in H.list) {
    const h = H.list[key];
    if (h.beh === beh || h.A < 0.3) continue;
    const s = key.startsWith(ct) ? h.A : cp && key.startsWith(cp) ? 0.85 * h.A : 0;
    if (s > (best?.A || 0)) best = { A: r3(s), beh: h.beh, key };
  }
  return best;
}

export function habitsView(H, { min = 0 } = {}) {
  return Object.values(H.list).filter((h) => h.A >= min).sort((a, b) => b.A - a.A || (a.key < b.key ? -1 : 1));
}
