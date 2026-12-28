// psyche/affect.mjs: core affect (valence, arousal) with inertia, a slow set point, rumination and a discrete label.
//
// v relaxes toward a momentary target = setPoint(t) + couplings (weather, light, body, drives) − concerns.
// Relaxation is asymmetric (negative sticks, especially across sleep). Appraised events add impulses with causes.

import { CONFIG } from './config.mjs';
import { clamp, num, relax, r3, r4, ringPush, dayOf, clip } from './util.mjs';

export const LABELS = ['calm', 'steady', 'content', 'cheerful', 'proud', 'tender', 'nostalgic', 'hopeful', 'bored', 'restless',
  'irritated', 'anxious', 'sad', 'flat', 'lonely', 'weary', 'ashamed'];
const POS_TAGS = new Set(['proud', 'tender', 'hopeful', 'cheerful', 'content', 'nostalgic']);
const NEG_TAGS = new Set(['ashamed', 'irritated', 'anxious', 'sad', 'lonely', 'weary', 'restless']);

export function seedAffect({ t, born, trait, label }) {
  const C = CONFIG.setPoint;
  return {
    v: 0, a: 0.3, mood: 0, label: label && LABELS.includes(label) ? label : 'steady', labelT: t,
    stress: 0.15, lastT: t,
    sp: { trait: r4(trait), genesisT: num(born, 0), burnout: C.burnoutInitial, shifts: [] },
    impulses: [],          // recent tagged impulses {id, t, dv, da, tag, cause, text}
    concerns: [],          // unreflected negative consequences {id, t, w, cause, text, reflected}
    timeline: [],          // hourly samples [t, v, a, sp, labelIdx, stress]
    daily: [],             // [day, vMean, aMean, sp, dominantLabel, stressMean, vMin, vMax]
    acc: { day: dayOf(t), n: 0, v: 0, a: 0, s: 0, min: 1, max: -1, labels: {} },
    lastSampleT: t,
  };
}

export function setPointAt(A, t) {
  const C = CONFIG.setPoint;
  const days = Math.max(0, (t - A.sp.genesisT) / 24);
  let sp = A.sp.trait + A.sp.burnout * (C.burnoutLasting + (1 - C.burnoutLasting) * Math.exp(-days / C.burnoutTauDays));
  for (const s of A.sp.shifts) {
    const d = Math.max(0, (t - s.t) / 24);
    sp += s.delta * (s.lasting + (1 - s.lasting) * Math.exp(-d / s.tauDays));
  }
  return clamp(sp, -0.6, 0.6);
}

/** Momentary target and its parts (for the observer and for the card). */
export function targetOf(A, t, env) {
  const K = CONFIG.couplings, parts = {};
  const sp = setPointAt(A, t);
  const ws = env.weatherState || 'cloudy';
  parts.weather = num(K.weather[ws], 0);
  if (env.rainLover && /rain/i.test(ws) && env.indoors && (env.hour >= 18 || env.hour < 6 || env.sleeping)) parts.weather += K.rainLoverIndoorBonus;
  parts.light = num(env.dayLength, 12) ? (num(env.dayLength, 12) - 12) * K.daylightPerHour : 0;
  const b = env.body || {};
  parts.pain = K.painV * clamp(num(b.pain));
  parts.sleep = K.sleepDebtV * Math.min(K.sleepDebtCap, Math.max(0, num(b.sleepDebt)));
  parts.hunger = num(b.hunger) > K.hungerFrom ? K.hungerV * (num(b.hunger) - K.hungerFrom) / (1 - K.hungerFrom) : 0;
  parts.energy = num(b.energy, 1) < K.lowEnergyFrom ? K.lowEnergyV : 0;
  parts.illness = K.illnessV * clamp(num(b.illness));
  const d = env.drives || {};
  parts.boredom = K.boredomV * clamp(num(d.boredom));
  parts.loneliness = K.lonelinessV * clamp((num(d.social) - 0.5) * 2);
  parts.meaning = K.meaningV * clamp((num(d.meaning) - 0.5) * 2);
  let concern = 0;
  for (const c of A.concerns) concern += c.w;
  parts.concerns = -CONFIG.affect.concernPull * Math.min(1, concern);
  let tv = sp;
  for (const k in parts) tv += parts[k];
  // arousal: circadian rhythm, asleep low, typhoon/pain/hunger up, sleep debt down
  let ta = env.sleeping ? 0.08 : 0.35 + 0.15 * Math.cos(2 * Math.PI * (num(env.hour, 12) - 14) / 24);
  if (/typhoon|storm/i.test(ws)) ta += K.typhoonArousal;
  ta += K.painA * clamp(num(b.pain)) + K.sleepDebtA * Math.min(K.sleepDebtCap, Math.max(0, num(b.sleepDebt)));
  if (num(b.hunger) > K.hungerFrom) ta += K.hungerA;
  ta += 0.2 * clamp(num(d.boredom)) * (env.sleeping ? 0 : 0.5);
  return { sp, tv: clamp(tv, -1, 1), ta: clamp(ta, 0, 1), parts };
}

export function tickAffect(A, t, dt, env) {
  const C = CONFIG.affect;
  const { sp, tv, ta, parts } = targetOf(A, t, env);
  const dev = A.v - tv;
  const tau = dev >= 0 ? (env.sleeping ? C.tauPosSleep : C.tauPosAwake) : (env.sleeping ? C.tauNegSleep : C.tauNegAwake);
  A.v = relax(A.v, tv, dt, tau);
  A.a = relax(A.a, ta, dt, C.tauArousal);
  A.mood = relax(A.mood, A.v, dt, C.moodTau);
  for (const c of A.concerns) c.w *= Math.exp(-dt / C.concernTau);
  if (A.concerns.length && A.concerns[0].w < 0.01) A.concerns = A.concerns.filter((c) => c.w >= 0.01);
  // stress: allostatic EMA of strain
  const S = CONFIG.stress, b = env.body || {};
  let conc = 0; for (const c of A.concerns) conc += c.w;
  const strain = clamp(S.negV * Math.max(0, -A.v) + S.highA * Math.max(0, A.a - S.aFrom) + S.pain * clamp(num(b.pain)) +
    S.sleepDebt * Math.min(1, Math.max(0, num(b.sleepDebt)) / 6) + S.concerns * Math.min(1, conc) + S.safety * clamp(num(env.drives?.safety)));
  A.stress = relax(A.stress, strain, dt, S.tau);
  A.lastT = t;
  A.label = labelFor(A, t, env);
  return { sp, tv, ta, parts };
}

/** Add an appraisal impulse. Returns {dv, da} actually applied. */
export function impulse(A, ap, { id, t, text, x = 0, sensNeg = 1, sensPos = 1 }) {
  const C = CONFIG.affect;
  const g = ap.g, r = ap.r;
  const sens = g < 0 ? sensNeg : sensPos;
  let dv = C.impulseGainV * g * r * (0.6 + 0.4 * clamp(x)) * sens;
  let da = C.impulseGainA * r * (0.3 + 0.7 * clamp(x)) * (g < 0 ? (1.2 - ap.c) : 0.6);
  if (ap.tag === 'sad' || ap.tag === 'weary' || ap.tag === 'tender') da *= 0.4;   // low-arousal feelings
  // soft saturation
  dv = dv >= 0 ? dv * (1 - Math.max(0, A.v)) : dv * (1 + Math.min(0, A.v));
  A.v = clamp(A.v + dv, -1, 1);
  A.a = clamp(A.a + da, 0, 1);
  if (Math.abs(dv) >= 0.015 || ap.tag) ringPush(A.impulses, { id: id || null, t: r3(t), dv: r4(dv), da: r4(da), tag: ap.tag || null, type: ap.type, text: clip(text, 90) }, 40);
  return { dv, da };
}

export function addConcern(A, { id, t, w, text }) {
  if (!(w > 0.01)) return;
  const ex = A.concerns.find((c) => c.cause === id);
  if (ex) { ex.w = Math.max(ex.w, w); return; }
  ringPush(A.concerns, { id: `c:${id}`, cause: id, t: r3(t), w: r4(w), text: clip(text, 90), reflected: false }, 12);
}
export function settleConcern(A, causeId) {
  for (const c of A.concerns) if (c.cause === causeId && !c.reflected) { c.w *= CONFIG.affect.reflectedConcernKeep; c.reflected = true; return true; }
  return false;
}

export function shiftSetPoint(A, { t, delta, positive, cause, why }) {
  const C = CONFIG.setPoint;
  const s = { id: `sp${A.sp.shifts.length + 1}-${dayOf(t)}`, t: r3(t), delta: r4(delta), lasting: positive ? C.lastingPos : C.lastingNeg,
    tauDays: positive ? C.tauPosDays : C.tauNegDays, cause, why: clip(why, 120) };
  A.sp.shifts.push(s);
  return s;
}

function labelFor(A, t, env) {
  // labels describe how he feels relative to his own normal (the set point): "steady" is his ordinary self
  const C = CONFIG.affect, v = A.v - setPointAt(A, t), a = A.a, b = env.body || {}, d = env.drives || {};
  // a recent strong tagged impulse colours the feeling while the sign still agrees
  let tagged = null;
  for (let i = A.impulses.length - 1; i >= 0; i--) {
    const im = A.impulses[i];
    if (t - im.t > C.tagMemoryH) break;
    if (!im.tag || Math.abs(im.dv) < 0.06) continue;
    const decayOk = Math.abs(im.dv) * Math.exp(-(t - im.t) / 4) > 0.03;
    if (!decayOk) continue;
    if ((POS_TAGS.has(im.tag) && v > -0.05) || (NEG_TAGS.has(im.tag) && v < 0.08)) { tagged = im.tag; break; }
  }
  const held = t - A.labelT < C.labelHoldH;
  let L;
  if (env.sleeping) L = v < -0.15 ? 'flat' : 'calm';
  else if (tagged) L = tagged;
  else if ((num(b.energy, 1) < 0.15 || num(b.sleepDebt) > 4 || num(b.illness) > 0.3) && v < 0.05) L = 'weary';
  else if (a > 0.62) L = v > 0.25 ? 'cheerful' : v < -0.12 ? (num(d.safety) > 0.45 || /typhoon|storm/i.test(env.weatherState || '') ? 'anxious' : 'irritated') : 'restless';
  else if (num(d.boredom) > 0.62 && v < 0.2) L = a > 0.4 ? 'restless' : 'bored';
  else if (num(d.social) > 0.72 && v < 0.05 && !env.inCompany) L = 'lonely';
  else if (v < -0.25) L = 'sad';
  else if (v < -0.1) L = 'flat';
  else if (env.nostalgicCue && v > -0.1 && v < 0.3) L = 'nostalgic';
  else if (v > 0.34) L = a > 0.45 ? 'cheerful' : 'content';
  else if (v > 0.15) L = 'content';
  else L = a < 0.32 ? 'calm' : 'steady';
  if (L !== A.label) {
    if (held && !tagged) return A.label;
    A.labelT = t;
  }
  return L;
}

/** Hourly sample + daily summary (cheap; called from tick). Returns archived daily rows. */
export function sampleAffect(A, t) {
  const C = CONFIG.affect;
  const day = dayOf(t);
  let out = [];
  const acc = A.acc;
  if (day !== acc.day && acc.n) {
    const dom = Object.entries(acc.labels).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]?.[0] || A.label;
    out = ringPush(A.daily, [acc.day, r3(acc.v / acc.n), r3(acc.a / acc.n), r3(setPointAt(A, (acc.day - 1) * 24 + 12)), dom, r3(acc.s / acc.n), r3(acc.min), r3(acc.max)], C.dailyKeep);
    A.acc = { day, n: 0, v: 0, a: 0, s: 0, min: 1, max: -1, labels: {} };
  } else if (day !== acc.day) A.acc = { day, n: 0, v: 0, a: 0, s: 0, min: 1, max: -1, labels: {} };
  if (t - A.lastSampleT >= C.sampleEveryH) {
    A.lastSampleT = t;
    const ac = A.acc;
    ac.n++; ac.v += A.v; ac.a += A.a; ac.s += A.stress; ac.min = Math.min(ac.min, A.v); ac.max = Math.max(ac.max, A.v);
    ac.labels[A.label] = (ac.labels[A.label] || 0) + 1;
    ringPush(A.timeline, [r3(t), r3(A.v), r3(A.a), r3(setPointAt(A, t)), LABELS.indexOf(A.label), r3(A.stress)], C.timelineHours);
  }
  return out;
}
