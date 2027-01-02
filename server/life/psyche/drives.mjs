// psyche/drives.mjs: the drives psyche owns (hunger and sleep belong to the body) and the option valuation.
//
//   social     rises while alone (slower in surface company), met by real conversation and kept promises
//   boredom    the novelty drive: repetition of places, activities, people and topics breeds it; novel experience
//              relieves it, and boredom raises the value of novel options ("I want to break the monotony")
//   autonomy   met by choosing for himself, frustrated by being forced or blocked
//   competence met by skills progressing, finished things, good work; ebbs without progress
//   safety     health, money runway, weather threats (computed from the moment)
//   comfort    warmth, rest, pain, hunger (computed from the moment)
//   meaning    goals progressing, promises kept, helping; ebbs without them

import { CONFIG } from './config.mjs';
import { clamp, num, relax, r3, r4, ringPush, keywords, jaccard, kindOf, clip } from './util.mjs';
import { beliefPart } from './beliefs.mjs';

export function seedDrives({ t, social = 0.5, boredom = 0.5, meaning = 0.6 }) {
  return {
    social: clamp(social), boredom: clamp(boredom), autonomyS: 0.6, competenceS: 0.5, meaningS: clamp(meaning),
    safety: 0.2, comfort: 0.2,
    fam: {},               // token → [n, lastT]
    sig: { day: Math.floor(t / 24) + 1, tok: [] },
    sigs: [],              // [day, tokens[]] last N days
    rep: 0.58,             // repetition index (forensics: plans overlap 0.54–0.62 with the previous day)
    repSeries: [],         // [day, rep]
    novel: [],             // recent novel experiences {t, tok, f}
    lastT: t,
  };
}

const famHalfH = () => CONFIG.drives.familiarityHalfDays * 24;
/** Seed familiarity from his history (places he uses, people he knows): n effective exposures. */
export function seedFamiliar(D, tok, n, t) { if (tok && !D.fam[tok]) D.fam[tok] = [n, t]; }

export function familiarity(D, tok, t) {
  const e = D.fam[tok];
  if (!e) return 0;
  const n = e[0] * Math.pow(0.5, Math.max(0, t - e[1]) / famHalfH());
  return 1 - Math.exp(-n / 3);
}

/** Register an experience token (act:kind@place, place:X, p:person, topic:word). Returns its prior familiarity. */
export function experience(D, tok, t, { novelty = true } = {}) {
  if (!tok) return 1;
  const f = familiarity(D, tok, t);
  const e = D.fam[tok];
  const n = e ? e[0] * Math.pow(0.5, Math.max(0, t - e[1]) / famHalfH()) : 0;
  D.fam[tok] = [r3(n + 1), r3(t)];
  if (!D.sig.tok.includes(tok) && D.sig.tok.length < CONFIG.drives.sigCap) D.sig.tok.push(tok);
  if (novelty && f < 0.35 && !tok.startsWith('topic:')) {
    D.boredom = clamp(D.boredom - CONFIG.drives.noveltyRelief * (1 - f));
    ringPush(D.novel, { t: r3(t), tok, f: r3(f) }, 30);
  }
  const keys = Object.keys(D.fam);
  if (keys.length > CONFIG.drives.famCap) {
    keys.sort((a, b) => D.fam[a][1] - D.fam[b][1]);
    for (const k of keys.slice(0, keys.length - CONFIG.drives.famCap)) delete D.fam[k];
  }
  return f;
}

/** Close a day: compute the repetition index from day signatures. */
export function closeDay(D, day) {
  const C = CONFIG.drives;
  if (D.sig.tok.length) ringPush(D.sigs, [D.sig.day, D.sig.tok.slice().sort()], C.repWindowDays + 1);
  const today = D.sigs[D.sigs.length - 1];
  if (today && D.sigs.length > 1) {
    const prev = D.sigs.slice(0, -1).slice(-C.repWindowDays);
    let s = 0; for (const p of prev) s += jaccard(today[1], p[1]);
    // the overlap of action sets is the forensic measure; people & topics count with it
    D.rep = r3(0.6 * D.rep + 0.4 * (s / prev.length));
    ringPush(D.repSeries, [today[0], D.rep], 400);
  }
  D.sig = { day, tok: [] };
}

export function tickDrives(D, t, dt, env, P) {
  const C = CONFIG.drives;
  const E = P.E, O = P.O;
  if (!env.sleeping) {
    const inChat = env.chatting;
    const rise = C.socialRisePerH * (0.4 + 1.2 * E) * (inChat ? 0 : env.inCompany ? C.socialSurfaceMul : 1);
    D.social = clamp(D.social + rise * dt);
    const rep = Math.max(D.rep, env.monotony || 0);
    const eq = clamp(C.boredomEqBase + C.boredomEqSlope * (rep - C.boredomEqFrom)) * (0.7 + 0.6 * O);
    D.boredom = clamp(relax(D.boredom, eq, dt, C.boredomTauDays * 24));
  }
  D.competenceS = relax(D.competenceS, C.competenceRest, dt, C.competenceTauDays * 24);
  D.meaningS = relax(D.meaningS, C.meaningRest, dt, C.meaningTauDays * 24);
  D.autonomyS = relax(D.autonomyS, C.autonomyRest, dt, C.autonomyTauDays * 24);
  // computed from the moment
  const b = env.body || {};
  const runwayDays = num(env.wallet, 1e6) / Math.max(1, num(env.dailySpend, 3500));
  const money = runwayDays > 60 ? 0 : clamp(1 - runwayDays / 60);
  const threat = /typhoon|storm/i.test(env.weatherState || '') ? (env.indoors ? 0.3 : 0.7) : 0;
  D.safety = r3(clamp(Math.max(0.7 * clamp(num(b.illness)) + 0.4 * clamp(num(b.pain)), 0.8 * money, threat)));
  const cold = num(env.temp, 18) < 5 && !env.indoors ? 0.3 : num(env.temp, 18) > 32 && !env.indoors ? 0.3 : 0;
  D.comfort = r3(clamp(0.5 * clamp(num(b.pain)) + 0.3 * clamp(1 - num(b.energy, 1)) + 0.25 * Math.max(0, num(b.hunger) - 0.5) * 2 + cold));
  D.lastT = t;
}

export function satisfy(D, drive, amount) {
  if (!amount) return;
  if (drive === 'social') D.social = clamp(D.social - amount);
  else if (drive === 'competence') D.competenceS = clamp(D.competenceS + amount);
  else if (drive === 'meaning') D.meaningS = clamp(D.meaningS + amount);
  else if (drive === 'autonomy') D.autonomyS = clamp(D.autonomyS + amount);
  else if (drive === 'novelty') D.boredom = clamp(D.boredom - amount);
}

export function drivesView(D) {
  return {
    social: r3(D.social), novelty: r3(D.boredom), boredom: r3(D.boredom), repetition: r3(D.rep),
    autonomy: r3(1 - D.autonomyS), competence: r3(1 - D.competenceS), meaning: r3(1 - D.meaningS),
    safety: r3(D.safety), comfort: r3(D.comfort),
  };
}

// ------------------------------------------------------------------ option valuation
// Affordances: what each kind of option tends to give. Other modules can pass option.needs to override or add.
export const AFFORD = {
  work: { competence: 0.25, meaning: 0.25, social: 0.15, safety: 0.3 },
  home: { rest: 0.5, comfort: 0.6 },
  sleep: { rest: 1, comfort: 0.4 },
  eat: { food: 1, social: 0.15, comfort: 0.2 },
  yatai: { food: 0.85, social: 0.25 },
  cafe: { social: 0.35, comfort: 0.3, food: 0.25 },
  shop: { novelty: 0.15 },
  visit: { novelty: 0.45, competence: 0.15, meaning: 0.15 },
  read: { competence: 0.35, comfort: 0.4, meaning: 0.15, novelty: 0.15 },
  cook: { food: 0.85, competence: 0.4, comfort: 0.3 },
  call: { social: 0.7, meaning: 0.3 },
  chat: { social: 0.6 },
  park: { novelty: 0.2, comfort: 0.25, rest: 0.15 }, river: { novelty: 0.2, comfort: 0.3, rest: 0.15 },
  garden: { novelty: 0.2, comfort: 0.3 }, beach: { novelty: 0.25, comfort: 0.3 }, shrine: { novelty: 0.15, meaning: 0.3, comfort: 0.2 },
  square: { social: 0.3, novelty: 0.2 }, bench: { rest: 0.4, comfort: 0.2 }, stay: { rest: 0.2 },
  clinic: { safety: 0.9 }, pharmacy: { safety: 0.6 }, hospital: { safety: 1 },
  laundry: { comfort: 0.25, competence: 0.05 }, bath: { comfort: 0.6, rest: 0.4 }, sento: { comfort: 0.6, rest: 0.4, social: 0.15 },
  walk: { novelty: 0.2, comfort: 0.2 },
};
export const OUTDOOR = new Set(['park', 'river', 'garden', 'beach', 'shrine', 'square', 'bench', 'walk', 'yatai']);
const SOCIAL_KINDS = new Set(['call', 'chat', 'visit:person', 'meet']);

export function optionTokens(o) {
  const k = kindOf(o);
  const place = o.place || (String(o.id || '').includes(':') ? String(o.id).split(':').slice(1).join(':') : '');
  return { k, place, act: `act:${k}@${place || '-'}`, placeTok: place ? `place:${place}` : null };
}

/**
 * valueOf(option, ctx, psy) → { id, value, parts, why[] }
 * psy = { D, P (big five), habitPull(id)→A, habitAgainst(id)→{A, beh}, likes, dislikes, goals, commitments, t, mood, stress }
 */
export function valueOf(o, ctx, psy) {
  const W = CONFIG.value, w = W.w, P = psy.P, D = psy.D, t = psy.t;
  const { k, act, placeTok } = optionTokens(o);
  const aff = { ...(AFFORD[k] || {}), ...(o.needs && typeof o.needs === 'object' ? o.needs : {}) };
  const n = ctx.needs || {}, b = ctx.body || {};
  const hunger = clamp(num(b.hunger, num(n.hunger))), tired = clamp(1 - num(b.energy, num(n.energy, 1)));
  const parts = {};
  const pw = { social: 0.7 + 0.6 * P.E, novelty: 0.6 + 0.8 * P.O, safety: 0.7 + 0.6 * P.N, meaning: 0.7 + 0.6 * P.C, competence: 0.8 + 0.4 * P.C, comfort: 1, rest: 1, food: 1 };
  const need = { food: hunger, rest: Math.max(tired, 0.5 * clamp(psy.stress)), social: D.social, novelty: D.boredom, comfort: D.comfort + 0.3 * clamp(psy.stress),
    competence: 1 - D.competenceS, meaning: 1 - D.meaningS, safety: D.safety };
  for (const d in aff) {
    if (!(d in w)) continue;
    const x = w[d] * pw[d] * clamp(need[d]) * num(aff[d]);
    if (x) parts[d] = x;
  }
  // novelty of this particular option: unfamiliar places/activities gain value when he is bored
  const fam = Math.max(familiarity(D, act, t), placeTok ? familiarity(D, placeTok, t) * 0.8 : 0);
  const nov = 1 - fam;
  parts.newness = w.novelty * pw.novelty * D.boredom * nov * 0.8;
  // habit pull and the effort of breaking a habit
  const hp = psy.habitPull(o.id);
  if (hp > 0) parts.habit = W.habitPull * hp;
  const against = psy.habitAgainst(o.id);
  if (against && against.A > 0.3) parts.habitBreak = -CONFIG.habits.breakEffort * against.A * (1 - 0.5 * D.boredom);
  // likes / dislikes (by keyword)
  const txt = `${o.label || ''} ${o.id || ''} ${o.place || ''} ${o.intent || ''}`;
  const kw = new Set(keywords(txt));
  for (const L of psy.likes) if (L.strength > 0.15 && L.keys.some((x) => kw.has(x))) { parts.like = (parts.like || 0) + W.like * L.strength; }
  for (const L of psy.dislikes) if (L.strength > 0.15 && L.keys.some((x) => kw.has(x))) { parts.dislike = (parts.dislike || 0) + W.dislike * L.strength; }
  // goals and commitments
  for (const g of psy.goals) if (g.keys.some((x) => kw.has(x))) { parts.goal = W.goalMatch * (0.7 + 0.6 * P.C); break; }
  if (o.commitment || psy.commitments.some((c) => c.keys.some((x) => kw.has(x)))) parts.commitment = W.commitment * (0.6 + 0.8 * P.C);
  // money and weather
  const cost = num(o.cost);
  if (cost > 0) parts.cost = -W.costScale * (cost / Math.max(3000, num(ctx.wallet, 100000) * 0.01)) * (0.6 + 0.8 * P.C);
  const ws = psy.weatherState || '';
  if (OUTDOOR.has(k)) {
    if (/typhoon|storm/i.test(ws)) parts.weather = W.outdoorTyphoon;
    else if (/rain/i.test(ws)) parts.weather = W.outdoorRain * (/heavy/i.test(ws) ? 1.6 : 1);
  }
  // affect congruence: low mood shies from crowds, high arousal shies from rest
  if (psy.mood < -0.2 && (k === 'square' || k === 'cafe')) parts.mood = -0.08;
  // a duty with a deadline (an open bill slip he has seen): urgency from the due date and the reminders he has read,
  // weighted by his conscientiousness
  const urg = num(o.urgency ?? o.life?.src?.urgency);
  if (urg > 0) parts.duty = W.duty * Math.min(2, urg) * (0.5 + P.C);
  // an extra shift Mr. Sato asked for: a wage and being needed, against the day off
  if (String(o.id || '').startsWith('shift:accept')) parts.work = W.extraShift * (0.6 + 0.8 * P.C) - 0.3 * tired;
  if (String(o.id || '').startsWith('shift:decline')) parts.rest = (parts.rest || 0) + 0.08 + 0.25 * tired;
  // what he has come to believe (beliefs.mjs): a probabilistic shift, never an override
  let belief = null;
  if (psy.bw) { belief = beliefPart(psy.bw, o, k, psy.bcond || {}); if (belief) parts.belief = belief.x; }
  let value = 0; for (const p in parts) value += parts[p];
  const why = Object.entries(parts).filter(([, x]) => Math.abs(x) >= 0.05).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3)
    .map(([p, x]) => `${p}${x > 0 ? '+' : '−'}`);
  for (const p in parts) parts[p] = r3(parts[p]);
  return { id: o.id, value: r4(value), parts, novelty: r3(nov), why, belief };
}

export function personTokenFor(name) { return `p:${clip(String(name).toLowerCase(), 40)}`; }
export { SOCIAL_KINDS };
