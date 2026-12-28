// social/ties.mjs: relationship dynamics between Takeshi and each person, and among the people themselves.
//
// Closeness (0–30) grows from shared hours with diminishing returns (Hall 2018: ~50 h to a casual friend, ~90 h to a
// friend, 200+ h to a close friend). Time side by side at work is discounted heavily and alone can never make more than
// a friendly colleague. Without contact closeness decays (Roberts & Dunbar 2015): kin slowly, friends faster; men's
// friendships are protected by shared activities, women's by talking. Feelings move both ways with causes (kept or
// broken promises, help, being stood up) and drift back toward the person's temperament — they never just ratchet up.

import { clamp, r1, r2, dayOf, closenessOfHours, hoursOfCloseness, tieLabel } from './util.mjs';

export const TIES = {
  weight: { leisure: 1, joint: 1, visit: 1, chatWork: 0.25, chat: 0.8, work: 0.015, call: 0.7, message: 0.05 },
  workCap: 8,                  // closeness reachable through mere work proximity (working side by side)
  graceDays: 7,
  decay: { friend: 0.005, kin: 0.0015 },
  protect: { activityDays: 30, activityMul: 0.5, talkDays: 14, talkMul: 0.6 },
  kinFloor: 6,
  feelingDrift: 0.01,          // per day toward the temperament baseline
  timelineMax: 120,
};

export function baselineFeeling(p) { return r2((p.personality.A - 0.5) * 2 + 0.6); }

export function seedTie(S, pid, { rel = null, hist = null, kin = false, coworker = false, mentions = 0 } = {}) {
  const p = S.reg.get(pid);
  const chats = hist?.chats ?? rel?.talks ?? 0;
  const chatH = chats * 0.3;                                   // a logged chat spans ~0.2–0.4 game h
  const workDays = coworker ? Math.max(0, (S.t0 - (rel?.met ?? hist?.firstT ?? S.t0)) / 24) * (5 / 7) : 0;
  const workH = workDays * 5.5;                                // overlapping shift hours (his 07–16, theirs 10:30–21)
  let eff = Math.min(hoursOfCloseness(TIES.workCap), workH * TIES.weight.work) + chatH * (coworker ? TIES.weight.chatWork : TIES.weight.chat);
  if (rel && !hist && !kin) eff += 3 + 0.12 * Math.min(100, mentions);   // dealings he remembers but the simulation never showed
  if (kin) eff = Math.max(eff, hoursOfCloseness(12));
  const proposals = hist?.proposals || 0, accepts = hist?.accepts || 0;
  const tie = {
    id: pid, kin, coworker,
    hours: Object.fromEntries(Object.entries({ chatWork: coworker ? r2(chatH) : 0, chat: coworker ? 0 : r2(chatH), work: r2(workH) }).filter(([, v]) => v > 0)),
    closeness: r2(closenessOfHours(eff)),
    // trust in his promises: Beta(a, b). Historical "coffee after we close" agreements rarely happened (3 of 133 joint
    // coffees, 0 of 17 takoyaki — forensics), weighted lightly because nobody counted them as hard promises.
    trust: { a: r2(1 + 0.003 * accepts), b: r2(1 + 0.03 * accepts) },
    their: { feeling: 0, baseline: baselineFeeling(p) },
    his: { feeling: rel?.feeling ?? null },
    lastContact: rel?.lastTalk ?? hist?.lastT ?? rel?.met ?? null,
    lastActivity: null, lastTalk: rel?.lastTalk ?? hist?.lastT ?? null, recentHurt: null,
    history: { chats, proposals, accepts }, timeline: [],
  };
  const brokenWeight = Math.min(1.5, 0.006 * Math.max(0, accepts));
  tie.their.feeling = r2(clamp(tie.their.baseline + 0.35 * (rel?.feeling ?? 0) + Math.min(1.2, chats / 300) - brokenWeight, -5, 5));
  if (kin) tie.their.feeling = r2(clamp(1.5 + 0.2 * (rel?.feeling ?? 0), -5, 5));
  return tie;
}

export const trustOf = (tie) => r2(tie.trust.a / (tie.trust.a + tie.trust.b));

/** Add shared hours of a kind; closeness moves along the Hall curve from where it is now (decay included). */
export function addHours(S, tie, kind, h, t, cause) {
  if (!(h > 0)) return 0;
  tie.hours[kind] = r2((tie.hours[kind] || 0) + h);
  const eff = h * (TIES.weight[kind] ?? 0.5);
  const before = tie.closeness;
  let next = closenessOfHours(hoursOfCloseness(before) + eff);
  if (kind === 'work' && next > TIES.workCap) next = Math.max(before, TIES.workCap);
  tie.closeness = r2(next);
  if (kind !== 'work') tie.lastContact = t;
  if (kind === 'joint' || kind === 'visit' || kind === 'leisure') tie.lastActivity = t;
  if (kind === 'chat' || kind === 'chatWork' || kind === 'call') tie.lastTalk = t;
  return r2(tie.closeness - before);
}

/** Their feeling about him changes for a reason; returns the applied delta. */
export function shiftFeeling(S, tie, delta, cause, t) {
  const before = tie.their.feeling;
  tie.their.feeling = r2(clamp(before + delta, -5, 5));
  if (delta < 0) tie.recentHurt = { t, cause };
  return r2(tie.their.feeling - before);
}

export function dailyTie(S, tie, day) {
  const t = (day - 1) * 24;
  const p = S.reg.get(tie.id); if (!p) return;
  const idle = tie.lastContact == null ? 999 : (t - tie.lastContact) / 24;
  if (idle > TIES.graceDays && !(tie.coworker && S.sharesShifts?.(tie.id, day))) {
    let rate = tie.kin ? TIES.decay.kin : TIES.decay.friend;
    const actDays = tie.lastActivity == null ? 999 : (t - tie.lastActivity) / 24;
    const talkDays = tie.lastTalk == null ? 999 : (t - tie.lastTalk) / 24;
    const male = p.gender === 'm';
    if (male && actDays < TIES.protect.activityDays) rate *= TIES.protect.activityMul;
    if (!male && talkDays < TIES.protect.talkDays) rate *= TIES.protect.talkMul;
    tie.closeness = r2(Math.max(tie.kin ? TIES.kinFloor : 0, tie.closeness * (1 - rate)));
  }
  tie.their.feeling = r2(tie.their.feeling + (tie.their.baseline - tie.their.feeling) * TIES.feelingDrift);
  const last = tie.timeline[tie.timeline.length - 1];
  const inner = !!S.st.inner[tie.id];
  const sample = [day, r1(tie.closeness), r1(tie.their.feeling), trustOf(tie)];
  const moved = !last || Math.abs(last[1] - sample[1]) >= (inner ? 0.1 : 0.3) || Math.abs(last[2] - sample[2]) >= (inner ? 0.1 : 0.3);
  if (moved || day - last[0] >= (inner ? 7 : 28)) tie.timeline.push(sample);
  const cap = inner ? TIES.timelineMax : 24;
  if (tie.timeline.length > cap) {                            // the old part goes to the archive, a coarse copy stays
    const old = tie.timeline.splice(0, tie.timeline.length - cap / 2);
    S.archive('tieTimeline', { person: tie.id, samples: old });
    const coarse = old.filter((s, i) => i === 0 || s[0] - old[i - 1][0] >= 28);
    tie.timeline.unshift(...coarse.slice(-cap / 4));
  }
}

/** Relationships among the people themselves (undirected), seeded from who works with whom. */
export function seedNN(S) {
  const nn = {};
  const set = (a, b, c, why) => { nn[[a, b].sort().join('|')] = { c, f: 1, why }; };
  set('n6', 'n35', 12, 'cooks together at Ramen Hoshi'); set('n6', 'n67', 11, 'cooks together at Ramen Hoshi'); set('n35', 'n67', 12, 'cooks together at Ramen Hoshi');
  for (const q of ['n6', 'n35', 'n67']) set('p:mr. sato', q, 9, 'their boss at Ramen Hoshi');
  set('n6', 'p:kazuo tanaka', 5, 'Lena knows Kazuo and passed on his messages about the scooter (log)');
  set('p:hana', 'n15', 10, 'Ren works at her shop'); set('p:hana', 'n18', 9, 'Ren Inoue works at her shop'); set('p:hana', 'n20', 9, 'Ana works at her shop');
  set('p:keiko moriyama', 'p:setsuko moriyama', 25, 'mother and daughter, same household');
  set('n35', 'p:mrs. takahashi', 25, 'mother and son, same household');
  set('p:tomo ishida', 'p:mr. saito', 5, 'Tomo\'s lilies go to the shrine');
  return nn;
}

export function dailyNN(S, day) {
  for (const [k, r] of Object.entries(S.st.nn)) {
    const [a, b] = k.split('|');
    if (S.sharesShifts?.(a, day) && S.sharesShifts?.(b, day) && S.st.inner[a]?.schedule?.place && S.st.inner[a]?.schedule?.place === S.st.inner[b]?.schedule?.place) {
      r.c = r2(Math.max(r.c, Math.min(TIES.workCap + 4, closenessOfHours(hoursOfCloseness(r.c) + 8 * TIES.weight.work * 2))));
    }
  }
}

export { tieLabel };
