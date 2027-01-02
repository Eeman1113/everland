// server/life/psyche: System 1 inner life for Takeshi Moriyama (plan §7, §8.2, §8.3, §11; CONTRACT.md).
//
//   affect       valence/arousal with inertia, set point, appraisal impulses with causes, discrete label, stress
//   drives       social, novelty/boredom, autonomy, competence, safety, comfort, meaning + option valuation
//   habits       automaticity per cue→behaviour (Lally 2010), strong habits run without the LLM
//   personality  Big Five in code, seeded from his identity text, traceable drift from sustained evidence
//   prefs        likes/dislikes/quirks fade or emerge by evidence, proposed as patches (never deletions)
//   expectations surprise × salience → a ranked, budgeted reflection queue; packets for LLM reflection; apply
//   theories     hidden-rule discovery from what he perceived; tested; revised on failure
//   speech       anti-monotony (overused phrases, banned openers) that respects his voice ('yo' follows mood/company)
//
// Deterministic: only deps.rng (seeded); no unseeded randomness; no wall clock. All rates in game time (CONFIG).

import { CONFIG } from './config.mjs';
import { clamp, num, r3, r4, relax, clip, dayOf, hourOf, F, keywords, words, isStop, ringPush, kindOf, h32, sortBy } from './util.mjs';
import { appraise, actorsOf, normType, aboutHim, sympathize, SELF_STATE, tone as toneOf } from './appraisal.mjs';
import * as AF from './affect.mjs';
import * as DR from './drives.mjs';
import * as HB from './habits.mjs';
import * as PZ from './personality.mjs';
import * as PR from './prefs.mjs';
import * as XP from './expect.mjs';
import * as TH from './theories.mjs';
import * as SP from './speech.mjs';
import * as BW from './beliefs.mjs';
import { createRng } from '../core/rng.mjs';
import { REGION_WORDS } from '../body/config.mjs';

// hidden rules: body events carry internal region ids ("a bruise (hipR)"); in his own thoughts they're just "my right hip"
const REGION_RX = new RegExp(`\\s*\\((${Object.keys(REGION_WORDS).join('|')})\\)`, 'g');
const plainBody = (s) => String(s ?? '').replace(REGION_RX, (_, r) => ` on ${REGION_WORDS[r].replace(/^my /, 'my ')}`).replace(/\b(hipL|hipR|kneeL|kneeR|ankleL|ankleR|footL|footR|handL|handR|armL|armR|shoulderL|shoulderR|lowerBack|upperBack)\b/g, (r) => REGION_WORDS[r] || r);

export { CONFIG };
export const NAME = 'psyche';

const PERCEIVABLE_CONDS = {
  sleepDebt: (v) => (num(v) > 1.5 ? 'I was short on sleep' : null), tired: () => 'I was tired', fatigue: () => 'I was worn out', energy: (v) => (num(v, 1) < 0.3 ? 'I was worn out' : null),
  hunger: (v) => (num(v) > 0.6 ? 'I was hungry' : null), pain: (v) => (num(v) > 0.2 ? 'I was in pain' : null), cold: () => 'I was cold', wet: () => 'I got wet',
  weather: (v) => `the weather (${v})`, rain: () => 'the rain', heavyRain: () => 'the heavy rain', typhoon: () => 'the typhoon', wind: () => 'the wind',
  crowd: () => 'the crowd', late: () => 'running late', delay: (v) => `a delay${num(v) ? ` (${Math.round(num(v))} min)` : ''}`, stress: () => 'I was on edge', noise: () => 'the noise',
  temp: (v) => (num(v, 18) < 5 ? 'the cold' : num(v, 18) > 31 ? 'the heat' : null), ate: () => 'something I ate', stoodUp: () => 'being stood up',
};
const DEFAULT_DAYS_OFF = [0, 3];   // src/mind/Body.js JOB.daysOff (Sunday, Wednesday)
const EVENT_ID = /^e-?\d+-\d+$/;  // core/events.mjs ids
const COMMON = new Set('maybe someone sometimes everyone people rain tram tea coffee rice home work friday monday tuesday wednesday thursday saturday sunday january february march april may june july august september october november december everland ramen hoshi nagoya japan japanese'.split(' '));

export function migrate(old) {
  if (!old || typeof old !== 'object') return null;
  const s = { ...old };
  if (!s.schema) s.schema = 1;
  s.meta = s.meta && typeof s.meta === 'object' ? s.meta : {};
  const dflt = { seen: [], proposals: [], bpSeq: 0, dm: null, chat: null, act: null };
  for (const k in dflt) if (!(k in s.meta)) s.meta[k] = dflt[k];
  // schema 2: an applied belief proposal (which carries `statement`, not `value`) was once turned into a preference item
  // { field: 'beliefs', value: undefined } that then "faded" every day. Such items leave the working set; nothing is
  // deleted: each goes to psyche-archive.jsonl with a note (load() drains meta.toArchive), its pending moves are voided.
  if (s.R && Array.isArray(s.R.items)) {
    const bad = s.R.items.filter((it) => !PR.validItem(it));
    if (bad.length) {
      s.R.items = s.R.items.filter((it) => PR.validItem(it));
      s.meta.toArchive = [...(s.meta.toArchive || []), ...bad.map((item) => ({ kind: 'prefItem', item, why: `not a usable preference (field ${item?.field}, value ${JSON.stringify(item?.value ?? null)}): moved out of the working set at schema 2` }))];
    }
    for (const p of s.R.proposals || []) if (p.status === 'pending' && p.op === 'move' && !(PR.PREF_FIELDS.has(p.field) && typeof p.value === 'string' && p.value)) p.status = 'void';
  }
  if (s.schema < 2) s.schema = 2;
  if (!s.BW) s.BW = BW.seedBeliefWeights();
  else BW.migrateBeliefWeights(s.BW);
  // familiarity tokens keyed through the shared place normaliser (core/placekey.mjs), once (D.keyV)
  if (s.D) DR.rekeyDrives(s.D);
  return s;
}

export function createPsyche(deps = {}) {
  const rng = deps.rng || createRng('everland/psyche');
  const events = deps.events || null;
  const store = deps.store || null;
  const calendar = deps.calendar || null;
  const hub = deps.hub || null;
  let S = null;
  let last = null;          // last env snapshot (for event-time conditions)
  let cardRefs = [];        // theory / reflection ids shown in the latest card (traceable influence)

  // ------------------------------------------------------------------ helpers
  const name = () => S?.meta?.name || 'Takeshi Moriyama';
  const P = () => S.Pz.v;
  const mindOf = (ctx) => ctx?.mind || (deps.mindView ? safe(() => deps.mindView()) : null) || {};
  function safe(fn, d = null) { try { return fn(); } catch { return d; } }
  function emit(e) {
    if (!events) return null;
    return safe(() => events.emit(e));
  }
  function archive(obj) { if (store?.append) safe(() => store.append('psyche-archive', obj)); }
  const clockOf = (ctx, t) => ctx?.clock || (calendar ? calendar.at(t) : { t, day: dayOf(t), hour: hourOf(t), dow: dayOf(t) % 7, dom: 1, month: 4, season: 'spring', dayLength: 12 });

  function bodyOf(ctx) {
    let b = ctx?.body;
    if (!b && hub) b = safe(() => hub.get('body')?.snapshot?.(ctx)) || null;
    b = b || {};
    const n = ctx?.needs || {};
    const ill = b.illness && typeof b.illness === 'object' ? num(b.illness.severity, 0.5) : num(b.illness, num(b.sick ? 0.5 : 0));
    let pain = num(b.pain, NaN);
    if (!Number.isFinite(pain) && b.pain && typeof b.pain === 'object') pain = Math.max(0, ...Object.values(b.pain).map((x) => num(x)));
    const raw = {
      pain: clamp(Number.isFinite(pain) ? pain : 0), sleepDebt: Math.max(0, num(b.sleepDebt, num(b.sleep?.debt))),
      hunger: clamp(num(b.hunger, num(n.hunger))),
      // physiology first (body module: 1 − fatigue); the abstract body's coarse energy need only as a fallback
      energy: clamp(num(b.energy, num(n.energy, 1))), illness: clamp(ill),
    };
    // Hedonic adaptation to chronic conditions (Frederick & Loewenstein 1999; chronic pain: partial adaptation): what
    // he FEELS is the departure from his own habitual level. His usual short work-night sleep (~6 h; 49 % of Japanese
    // men his age sleep < 6 h, MHLW) and his usual lower-back/shoulder ache are his normal, not a fresh deficit.
    const H = S?.meta?.hab;
    if (!H) return { ...raw, raw };
    const HC = CONFIG.habituation;
    const felt = { ...raw, raw };
    felt.pain = clamp(raw.pain - HC.painAdapt * Math.min(raw.pain, H.pain));
    felt.sleepDebt = Math.max(0, raw.sleepDebt - H.sleepDebt);
    // hunger: the gap between meals is ordinary; what is felt is hours on an empty stomach beyond the usual gap
    felt.hunger = clamp(HC.hungerFeltFrom + (1 - HC.hungerFeltFrom) * clamp((num(H.emptyH) - HC.emptyOkH) / HC.emptyFullH));
    if (num(H.emptyH) <= HC.emptyOkH) felt.hunger = Math.min(raw.hunger, HC.hungerFeltFrom);
    return felt;
  }
  /** Slow baselines of his own body (called from tick). */
  function habituate(raw, dt) {
    const HC = CONFIG.habituation;
    if (!S.meta.hab) S.meta.hab = { pain: r3(raw.pain), sleepDebt: r3(clamp(Math.max(HC.sleepDebtSeed, raw.sleepDebt), HC.sleepDebtFloor, HC.sleepDebtCap)), since: r3(S.meta.lastT) };
    const H = S.meta.hab;
    if (!(dt > 0)) return;
    H.pain = r4(relax(H.pain, raw.pain, dt, HC.painTauDays * 24));
    H.emptyH = raw.hunger >= 0.95 ? r3(num(H.emptyH) + dt) : raw.hunger < 0.8 ? 0 : num(H.emptyH);
    H.sleepDebt = r4(clamp(relax(H.sleepDebt, raw.sleepDebt, dt, HC.sleepTauDays * 24), HC.sleepDebtFloor, HC.sleepDebtCap));
  }
  function weatherOf(ctx, t) {
    let w = ctx?.weather;
    const cl = hub ? safe(() => hub.get('climate')?.now?.(t)) : null;
    if (cl && typeof cl === 'object') w = { ...(typeof w === 'object' ? w : { state: w }), ...cl };
    if (!w) return { state: 'cloudy', temp: 18 };
    if (typeof w === 'string') w = { state: w };
    let s = String(w.state || w.kind || w.sky || 'cloudy');
    if (w.typhoon || /typhoon/i.test(s)) s = 'typhoon';
    else if (/storm/i.test(s)) s = 'storm';
    else if (/rain|shower|drizzle/i.test(s) || num(w.rainMm, num(w.rain)) > 0) s = num(w.rainMm, num(w.rain)) >= 8 || /heavy/i.test(s) || w.heavy ? 'heavyRain' : 'rain';
    else if (/sun|clear|fine/i.test(s)) s = 'sunny';
    else if (/snow/i.test(s)) s = 'snow';
    else if (/fog|mist/i.test(s)) s = 'fog';
    else s = 'cloudy';
    return { state: s, temp: num(w.temp, num(w.tempC, 18)) };
  }
  function envOf(ctx) {
    const t = num(ctx?.t, S.meta.lastT);
    const clock = clockOf(ctx, t);
    const act = ctx?.activity || {};
    const kind = String(act.kind || act.state || '');
    const sleeping = kind === 'sleep' || act.state === 'sleeping' || act.state === 'asleep';
    const w = weatherOf(ctx, t);
    const chatting = !!S.meta.chat;
    const inCompany = chatting || ['work', 'cafe', 'eat', 'yatai', 'square', 'shop', 'visit'].includes(kind.split(':')[0]);
    const intent = `${act.intent || ''} ${act.label || ''} ${act.place || ''}`;
    const evening = clock.hour >= 18 || clock.hour < 5;
    const nostalgicCue = /jazz|vinyl|record|photo|letter|nagoya|old days|memory/i.test(intent) || (S.meta.rainLover && /rain/i.test(w.state) && evening && act.indoors);
    const mind = mindOf(ctx);
    return {
      t, clock, hour: clock.hour, sleeping, indoors: act.indoors !== undefined ? !!act.indoors : kind === 'home' || kind === 'work' || sleeping,
      weatherState: w.state, temp: w.temp, dayLength: num(clock.dayLength, 12), body: bodyOf(ctx), chatting, inCompany, nostalgicCue,
      rainLover: S.meta.rainLover, drives: DR.drivesView(S.D), wallet: num(ctx?.wallet, num(mind.wallet, 1e6)), dailySpend: S.meta.dailySpend || 3500,
      workday: !(S.meta.daysOff || DEFAULT_DAYS_OFF).includes(clock.dow), kind, place: act.place || act.placeId || '', monotony: 0,
    };
  }
  function condsOf(env) {
    const c = [], ws = env.weatherState, cl = env.clock;
    if (ws === 'rain' || ws === 'heavyRain') c.push('rain');
    if (ws === 'heavyRain') c.push('heavyRain');
    if (ws === 'typhoon' || ws === 'storm') c.push('typhoon');
    if (ws === 'sunny') c.push('sunny');
    if (env.temp < 6) c.push('cold');
    if (env.temp > 30) c.push('hot');
    if (isPayday(cl)) c.push('payday');
    if (cl.dow === 0 || cl.dow === 6) c.push('weekend');
    if (cl.isHoliday) c.push('holiday');
    const h = env.hour;
    if (h >= 5 && h < 11) c.push('morning'); else if (h >= 11 && h < 14) c.push('lunch'); else if (h >= 17 && h < 23) c.push('evening');
    c.push(`dow:${cl.dow}`);
    if (cl.season) c.push(`season:${cl.season}`);
    return c;
  }
  /** Payday in Japan: the 25th, or the last business day before it when the 25th is a weekend or holiday. */
  function isPayday(cl) {
    if (cl.payday !== undefined) return !!cl.payday;
    if (!calendar || !cl.gameDay) return cl.dom === 25;
    let g = cl.gameDay - (cl.dom - 25);
    for (let i = 0; i < 5; i++) { const d = safe(() => calendar.day(g)); if (!d || !(d.isWeekend || d.isHoliday)) break; g--; }
    return cl.gameDay === g;
  }
  const goalsOf = (ctx) => (mindOf(ctx).goals || []).filter((g) => g && (g.status || 'active') === 'active').map((g) => ({ text: g.text, progress: num(g.progress), keys: keywords(`${g.text} ${g.next || ''}`).filter((k) => k.length > 3) }));
  const commitmentsOf = (ctx) => {
    let list = ctx?.commitments || (hub ? safe(() => hub.get('social')?.commitments?.({ status: 'open' })) : null) || [];
    if (!Array.isArray(list)) list = [];
    return list.slice(0, 12).map((c) => ({ text: c.what || c.text || '', keys: keywords(`${c.what || c.text || ''} ${c.where || ''} ${c.who || ''}`) }));
  };
  function psyCtx(ctx) {
    const env = last && last.t === num(ctx?.t, -1) ? last : envOf(ctx || {});
    const cue = { workday: env.workday, hour: env.hour, prev: S.H.prev };
    const lists = PR.prefLists(S.R);
    return {
      D: S.D, P: P(), t: env.t, mood: S.A.v, stress: S.A.stress, weatherState: env.weatherState,
      habitPull: (id) => HB.strengthFor(S.H, id, cue), habitAgainst: (id) => HB.strongestOther(S.H, id, cue),
      likes: lists.likes, dislikes: lists.dislikes, goals: goalsOf(ctx), commitments: commitmentsOf(ctx), env, cue,
      bw: S.BW, bcond: bcond(env, ctx),
    };
  }

  // ------------------------------------------------------------------ beliefs → decisions (beliefs.mjs)
  /** The conditions a belief speaks to, as he feels them now (felt pain, a bad leg, tiredness, rain, loneliness). */
  function bcond(env, ctx) {
    const b = env?.body || {};
    const sb = ctx?.body && typeof ctx.body === 'object' ? ctx.body : (hub ? safe(() => hub.get('body')?.snapshot?.(ctx)) || {} : {});
    const where = String(sb.painWhere || '');
    const leg = Math.max(/ankle|knee|foot|hip|leg/i.test(where) ? clamp(num(sb.pain)) : 0, (sb.visibleSigns || []).includes('limping') ? 0.5 : 0);
    const ws = String(env?.weatherState || '');
    return { pain: r3(clamp(num(b.pain))), leg: r3(leg), fatigue: r3(clamp(1 - num(b.energy, 1))), rain: /rain|storm|typhoon/i.test(ws), heavy: /heavy|storm|typhoon/i.test(ws), social: r3(num(S.D?.social)) };
  }
  function beliefSources(ctx) {
    const mind = mindOf(ctx), out = [];
    for (const b of Array.isArray(mind.beliefs) ? mind.beliefs : []) if (typeof b === 'string') out.push({ src: 'belief', text: b });
    for (const th of S.TH.list) if (th.status !== 'abandoned' && num(th.confidence) >= 0.3) out.push({ src: 'theory', text: th.statement, ref: th.id, conf: th.confidence, since: th.history?.[0]?.t });
    for (const f of S.meta.fears || []) out.push({ src: 'fear', text: f.lesson || `I'm wary of ${f.about}.`, ref: f.ev || null, conf: f.strength, since: f.t });
    return out;
  }
  /** Lasting fears the body holds (trauma records): merged once a game day (and from 'trauma' events as they happen). */
  function syncFears(t) {
    const bo = hub ? safe(() => hub.get('body')?.observe?.()) : null;
    const fs = S.meta.fears || (S.meta.fears = []);
    for (const f of bo?.lasting?.fears || []) {
      if (!f?.about) continue;
      const x = fs.find((q) => q.about === f.about);
      if (x) x.strength = r3(Math.max(num(x.strength), num(f.strength)));
      else fs.push({ about: f.about, lesson: BW.LESSONS[f.about] || null, strength: r3(num(f.strength, 0.5)), t: r3(num(f.t, t)), ev: (f.causes || [])[0] || null });
    }
    while (fs.length > 12) archive({ kind: 'fear', t: r3(t), fear: fs.shift() });
  }
  function refreshBeliefs(ctx, t) {
    const B = S.BW;
    const first = !(B.lastRefreshT >= 0);
    const dt = first ? 0 : t - B.lastRefreshT;
    B.lastRefreshT = r3(t);
    if (first || dayOf(t) !== B.fearDay) { B.fearDay = dayOf(t); syncFears(t); }
    for (const it of BW.sync(B, beliefSources(ctx), t)) archive({ kind: 'beliefWeight', t: r3(t), item: it });
    BW.decay(B, dt);
    const marks = BW.weigh(B, t, { silent: first });
    for (const mk of marks) {
      const top = BW.topItems(B, mk.theme, 1)[0];
      mk.eventId = emit({ type: 'psyche:beliefWeight', t, causes: [...(top?.ev || []).slice(-4), top ? { belief: top.id, text: top.text } : null].filter(Boolean), effects: { theme: mk.theme, W: mk.W, from: mk.from }, perceived: false,
        text: `${BW.THEME_LABEL[mk.theme]} weighs more in his choices (${mk.from} → ${mk.W})`, line: `[mind] ${name()}: "${clip(top?.text || mk.theme, 100)}" weighs more in his choices now (${BW.THEME_LABEL[mk.theme]} ${mk.W})` });
    }
  }
  /** Lived experience that bears out a theme (items formed before it grow stronger). */
  function beliefEvidence(ev, f, t) {
    const B = S.BW; if (!B) return;
    const type = String(ev.type || '');
    const mine = f.effects?.src === 'body' || (Array.isArray(ev.actors) && ev.actors.includes('takeshi'));
    const conds = (ev.causes || []).map((c) => (c && typeof c === 'object' ? c.cond : null)).filter(Boolean);
    const hit = (theme) => BW.support(B, theme, t, ev.id || null);
    if (type === 'trauma' && mine) {
      const ef = f.effects || {}, fs = S.meta.fears || (S.meta.fears = []);
      const x = fs.find((q) => q.about === ef.about);
      if (x) { x.strength = r3(Math.min(1, Math.max(num(x.strength), num(ef.strength)))); if (!x.lesson && ef.lesson) x.lesson = clip(ef.lesson, 140); }
      else if (ef.about) { fs.push({ about: ef.about, lesson: ef.lesson ? clip(ef.lesson, 140) : BW.LESSONS[ef.about] || null, strength: r3(num(ef.strength, 0.5)), t: r3(t), ev: ev.id || null }); while (fs.length > 12) archive({ kind: 'fear', t: r3(t), fear: fs.shift() }); }
      return;
    }
    if (mine && ['injury', 'fall', 'scooterCrash', 'emergency', 'hospitalAdmit'].includes(type)) hit('body');
    if (mine && type === 'fall' && conds.includes('wetPavement')) hit('wet');
    if (mine && type === 'scooterCrash') { hit('ride'); if (conds.some((c) => c === 'wet' || c === 'rain')) hit('wet'); }
    if (type === 'mail' && /督促状|Reminder|debit .* failed/i.test(JSON.stringify(f.effects?.items || f.items || []))) hit('money');
    if (type === 'chatEnd' && num(f.effects?.tone) > 0.3) hit('social');
  }
  /** Count the opportunity / the matching behaviour for the metric (once per key). */
  function tallyOnce(key, theme, matched) {
    const B = S.BW; const seenK = B.tallied || (B.tallied = []);
    if (seenK.includes(key)) return;
    ringPush(seenK, key, 40);
    BW.tally(B, theme, dayOf(S.meta.lastT), !!matched);
  }
  function tallyChoice(options, chosen, cond, key) {
    const ops = BW.opportunities(cond, options || [], kindOf);
    const k = `ch|${Math.round(S.meta.lastT * 60)}|${key}`;
    for (const th of ops) tallyOnce(`${k}|${th}`, th, BW.matches(th, kindOf(chosen), chosen?.id));
  }
  /** A decision that came out differently because of a belief: an event with causes and a [mind] line. */
  function beliefDecision(chosen, instead, theme, cond, ctx, extra = {}) {
    const B = S.BW, t = num(ctx?.t, S.meta.lastT);
    const top = BW.topItems(B, theme, 1)[0];
    if (!top) return null;
    const k = extra.kind || kindOf(chosen);
    const verb = extra.verb || BW.insteadVerb(chosen, k);
    const causes = [{ belief: top.id, text: top.text, src: top.src, strength: r3(top.s) }, ...(top.ev || []).slice(-2)];
    if (theme === 'body' || theme === 'ride') { if (cond.pain > 0.05) causes.push({ cond: 'pain', value: cond.pain }); if (cond.leg > 0.05) causes.push({ cond: 'legPain', value: cond.leg }); if (cond.fatigue > 0.4) causes.push({ cond: 'fatigue', value: cond.fatigue }); }
    if (theme === 'wet' && cond.rain) causes.push({ cond: 'rain', value: cond.heavy ? 'heavy' : 'rain' });
    if (theme === 'social') causes.push({ cond: 'lonely', value: cond.social });
    if (extra.cond) causes.push(extra.cond);
    const lastL = num(B.lastLine[theme], -99);
    const loud = t - lastL >= BCONFIG_LINE_H;
    if (loud) B.lastLine[theme] = r3(t);
    const rec = { t: r3(t), theme, chosen: chosen?.id || k, instead: instead?.id || null, belief: top.id, text: top.text, W: B.W[theme], verb };
    rec.eventId = emit({ type: 'psyche:beliefDecision', t, causes, effects: { theme, chosen: rec.chosen, instead: rec.instead, W: rec.W, belief: top.id }, perceived: true,
      text: `${verb} — "${top.text}"`, line: loud ? `[mind] ${name()} ${verb} — "${clip(top.text, 140)}"` : undefined });
    ringPush(B.decisions, rec, BW.BCONFIG.decisionsKeep);
    return rec;
  }
  const BCONFIG_LINE_H = BW.BCONFIG.lineEveryH;
  function dm() {
    const d = dayOf(S.meta.lastT);
    if (!S.meta.dm || S.meta.dm.day !== d) S.meta.dm = { day: d, m: { O: 0, C: 0, E: 0, A: 0, N: 0 }, ids: { O: [], C: [], E: [], A: [], N: [] }, worked: false, negH: 0, sH: 0, h: 0, spend: 0 };
    return S.meta.dm;
  }
  function evid(tr, x, id) { const d = dm(); d.m[tr] += x; if (id && d.ids[tr].length < 4 && !d.ids[tr].includes(id)) d.ids[tr].push(id); }
  const sensNeg = () => 1 + 1.2 * (P().N - 0.5);
  const sensPos = () => 1 + 0.6 * (P().E - 0.5);

  // ------------------------------------------------------------------ seeding
  function seed(ctx) {
    const mind = mindOf(ctx);
    DR.setWorkPlace(mind.job?.place || mind.self?.job?.place);
    const id = mind.identity || {};
    const t = num(ctx?.t, num(mind.lastT, 0));
    const beliefs = Array.isArray(mind.beliefs) ? mind.beliefs : [];
    const Pz = PZ.seedPersonality(id, beliefs);
    const C = CONFIG.setPoint;
    const trait = C.base + C.eWeight * (Pz.v.E - 0.5) + C.nWeight * (Pz.v.N - 0.5);
    const planMood = String(mind.plan?.mood || '').toLowerCase();
    const A = AF.seedAffect({ t, born: num(mind.born, 0), trait, label: planMood });
    A.v = AF.setPointAt(A, t); A.mood = A.v;
    const goals = (mind.goals || []).filter((g) => (g.status || 'active') === 'active');
    const meaningS = goals.length ? clamp(goals.reduce((s, g) => s + num(g.progress, 50), 0) / goals.length / 100 * 0.8) : 0.45;
    // boredom seed: the forensic record — plans overlap 0.54–0.62 with the previous day; "I want to break the
    // monotony" in 16 % of his private thoughts during conversations → a standing, moderate boredom.
    const D = DR.seedDrives({ t, social: num(ctx?.needs?.social, 0.5), boredom: 0.55, meaning: meaningS });
    // familiarity from his history: the places in his routine, the people he knows, the everyday event types
    for (const pid of Object.keys(mind.places || {})) { DR.seedFamiliar(D, `place:${DR.placeKey(pid.includes(':') ? pid.split(':').slice(1).join(':') : pid)}`, 12, t); }
    for (const b of mind.plan?.blocks || []) if (b?.do) {
      const [k, ...rest] = String(b.do).split(':');
      DR.seedFamiliar(D, DR.actKey(k, rest.join(':') || (k === 'work' ? (mind.self?.job?.place || 'Ramen Hoshi') : k === 'home' || k === 'sleep' ? 'home' : '')), 30, t);
      if (rest.length) DR.seedFamiliar(D, `place:${DR.placeKey(rest.join(':'))}`, 30, t);
    }
    for (const r of Object.values(mind.rels || {})) if (r?.name) DR.seedFamiliar(D, DR.personTokenFor(r.name), Math.min(30, 2 + num(r.talks)), t);
    for (const ty of ['activityStart', 'activityEnd', 'arrived', 'paid', 'earned', 'rode', 'boarded', 'alighted', 'chatStart', 'chatEnd', 'said', 'read', 'habit', 'money'])
      DR.seedFamiliar(D, `type:${ty}`, 60, t);
    const H = HB.seedHabits();
    const daysOff = mind.self?.job?.daysOff || mind.job?.daysOff || DEFAULT_DAYS_OFF;
    const lived = Math.max(1, (t - num(mind.born, 0)) / 24);
    const workdays = lived * (7 - daysOff.length) / 7;
    HB.seedHabit(H, rng, { kind: 'T', cue: 'wd|h06', beh: 'work', n: Math.round(workdays * 0.95), t, why: `the shift at the same hour every workday for ${Math.round(lived)} days` });
    for (const q of id.quirks || []) HB.seedHabit(H, rng, { kind: 'R', cue: 'ritual', beh: `ritual:${clip(q, 60)}`, n: Math.round(workdays * 0.95), t, why: 'a quirk in his identity: done every shift' });
    const dow = (calendar ? calendar.at(t).dow : dayOf(t) % 7);
    const wdToday = !daysOff.includes(dow);
    for (const b of mind.plan?.blocks || []) {
      if (!b?.do || b.do === 'work' || b.do === 'sleep') continue;
      // today's plan blocks are what he usually does: plans overlap ~0.58 with the previous day (forensics) → seeded as
      // moderately formed habits (n ≈ 0.58 × 60 recent days), not fully automatic
      HB.seedHabit(H, rng, { kind: 'T', cue: HB.cueKeyT(wdToday, num(b.from)), beh: b.do, n: 35, t, why: 'part of his usual day (today\'s plan)' });
    }
    // 'yo': 9,613 uses in his log — a fully formed speech habit; how often it comes out follows mood and company
    HB.seedHabit(H, rng, { kind: 'S', cue: 'speech', beh: 'speech:yo', n: 900, t, why: 'his soft "yo", thousands of times' });
    const memTexts = (mind.mem || []).map((m) => ({ t: num(m.t), kw: new Set(keywords(m.text)) }));
    const R = PR.seedPrefs(id, t, memTexts);
    const said = [];
    for (const m of (mind.mem || []).filter((x) => x.k === 'chat').slice(-20)) {
      for (const q of String(m.text).matchAll(/I: "([^"]+)"/g)) said.push({ t: m.t, text: q[1], kind: 'said', with: 'someone' });
    }
    for (const j of (mind.journals || []).slice(-8)) said.push({ t, text: j, kind: 'journal' });
    const SPc = SP.seedSpeech(t, said);
    const rainLover = [...beliefs, ...(id.likes || [])].some((b) => /rain/i.test(b) && /lullaby|love|favou?rite|like|enjoy/i.test(b));
    S = {
      schema: CONFIG.schema, A, D, H, Pz, R, X: XP.seedExpect(), TH: TH.seedTheories(), SP: SPc, BW: BW.seedBeliefWeights(),
      meta: { name: id.name || 'Takeshi Moriyama', born: num(mind.born, 0), seededT: r3(t), lastT: t, day: dayOf(t), daysOff, rainLover,
        seen: [], proposals: [], bpSeq: 0, dm: null, chat: null, act: null, goalProg: Object.fromEntries(goals.map((g) => [g.text, num(g.progress)])), dailySpend: 3500, lastGoalCheckT: t },
    };
  }

  // ------------------------------------------------------------------ day close
  function closeDay(day, env) {
    const t = day * 24;
    DR.closeDay(S.D, day + 1);
    const workday = !(S.meta.daysOff || DEFAULT_DAYS_OFF).includes((calendar ? calendar.day(day).dow : day % 7));
    const gone = HB.closeHabitDay(S.H, day, { workday });
    for (const h of gone) archive({ kind: 'habit', t, h });
    // personality evidence for the day
    const d = S.meta.dm && S.meta.dm.day === day ? S.meta.dm : { m: { O: 0, C: 0, E: 0, A: 0, N: 0 }, ids: { O: [], C: [], E: [], A: [], N: [] }, worked: false, negH: 0, sH: 0, h: 1, spend: 0 };
    if (workday && !d.worked && !(env?.body?.illness > 0.3)) d.m.C -= 1;
    d.m.N += d.h ? 4 * d.negH / d.h + 2 * d.sH / d.h : 0;
    PZ.closePersonalityDay(S.Pz, day, Object.fromEntries(Object.entries(d.m).map(([k, v]) => [k, r3(v)])), d.ids);
    const drifts = PZ.maybeDrift(S.Pz, day, t);
    const age = calendar && safe(() => calendar.ageAt(t, name()));
    drifts.push(...PZ.ageDrift(S.Pz, day, t, age));
    for (const dr of drifts) {
      dr.eventId = emit({ type: 'psyche:drift', t, causes: dr.evidence.slice(0, 12), effects: { trait: dr.trait, delta: dr.delta, deltaSD: dr.deltaSD, before: dr.before, after: dr.after }, perceived: false,
        text: `${PZ.TRAIT_NAMES[dr.trait]} ${dr.delta >= 0 ? '+' : ''}${dr.delta} (${dr.reason})`, line: `[mind] ${name()}: ${PZ.TRAIT_NAMES[dr.trait]} drifts ${dr.delta >= 0 ? '+' : ''}${r4(dr.deltaSD)} SD — ${dr.reason}` });
    }
    if (d.spend) S.meta.dailySpend = r3(0.9 * num(S.meta.dailySpend, 3500) + 0.1 * d.spend);
    // likes / dislikes / quirks
    // "it soured him" is judged against how he has felt lately overall, not against the set point
    const sp = num(S.meta.vLong, AF.setPointAt(S.A, t));
    for (const pr of PR.closePrefsDay(S.R, day, t, sp)) {
      pr.eventId = emit({ type: 'psyche:prefProposal', t, causes: pr.evidence.filter((x) => typeof x === 'string').slice(0, 12).concat(pr.evidence.filter((x) => typeof x === 'object')), effects: { op: pr.op, field: pr.field, value: pr.value, to: pr.to || null, proposal: pr.id }, perceived: false,
        text: `${pr.op} ${pr.field}: ${pr.value} — ${pr.reason}`, line: `[mind] ${name()}: ${pr.op === 'move' ? `"${pr.value}" is fading from his ${pr.field}` : `"${pr.value}" is becoming one of his ${pr.field}`} (${pr.reason})` });
    }
    // theories
    for (const th of TH.induce(S.TH, t)) {
      th.eventId = emit({ type: 'psyche:theory', t, causes: th.support.slice(0, 8), effects: { id: th.id, statement: th.statement, confidence: th.confidence, status: th.status }, perceived: true,
        text: `he starts to think ${th.statement}`, line: `[mind] ${name()} has noticed something: “${th.statement}” (${th.s} times for, ${th.c} against)` });
    }
    // expectations due, queue upkeep
    XP.dueQueue(S.X, t);
  }

  // ------------------------------------------------------------------ expectation outcome → affect, theory test, queue
  function handleResolved(e, env) {
    const t = num(e.outcomeT, S.meta.lastT);
    const failed = e.status === 'failed';
    let dv = 0;
    if (!e.eventId || failed) {
      const social = !!e.prediction?.actor;
      const ap = failed
        ? { r: e.stake, g: -0.6 * e.valence * e.stake, c: 0.4, agency: social ? 'other' : 'circ', social: social ? -0.35 * e.stake : 0, irrev: 0, tag: social ? 'sad' : 'irritated', type: 'expectation' }
        : { r: e.stake * 0.5, g: 0.15 * e.valence * e.stake, c: 0.7, agency: 'circ', social: 0, irrev: 0, tag: null, type: 'expectation' };
      const im = AF.impulse(S.A, ap, { id: e.eventId, t, text: failed ? `expected ${e.text}; ${e.actual}` : `as expected: ${e.text}`, x: e.surprise, sensNeg: sensNeg(), sensPos: sensPos() });
      dv = im.dv;
      if (failed && e.stake >= 0.4) AF.addConcern(S.A, { id: e.eventId || e.id, t, w: 0.6 * e.stake * e.surprise, text: `${e.text} — ${e.actual}` });
    }
    if (e.theoryId) {
      const th = S.TH.list.find((x) => x.id === e.theoryId);
      if (th) theoryStatus(th, TH.testTheory(th, { t, evId: e.eventId, held: e.status === 'held', value: e.err ?? 0, base: 0 }), t);
    }
    let sid = null;
    if (e.surprise >= 0.25) {
      sid = emit({ type: 'psyche:surprise', t, causes: [e.eventId, e.decisionId && EVENT_ID.test(e.decisionId) ? e.decisionId : null].filter(Boolean),
        effects: { expectation: e.id, held: e.status === 'held', surprise: e.surprise }, perceived: true, text: `expected ${e.text}; ${e.actual}` });
    }
    const ev = e.eventId && events ? safe(() => events.get(e.eventId)) : null;
    const ap = ev ? appraise(ev) : null;
    const goals = goalsOf({ mind: mindOf(null) });
    const parts = {
      novelty: 1 - DR.familiarity(S.D, `type:${ev?.type || 'expectation'}`, t),
      irrev: ap?.irrev || 0, emotion: clamp((Math.abs(dv) + (ap ? Math.abs(ap.g) * ap.r * 0.3 : 0)) / 0.2),
      relation: Math.abs(ap?.social || (e.prediction?.actor ? 0.5 * e.stake : 0)),
      goal: failed ? clamp(e.stake * (XP.goalOverlap(goals, `${e.text} ${e.about}`) ? 1 : 0.5)) : 0,
    };
    const sal = XP.salienceOf(e.surprise, parts);
    XP.enqueue(S.X, { t: r3(t), eventId: sid || e.eventId, outcomeEventId: e.eventId, expId: e.id, decisionId: e.decisionId, salience: sal, surprise: e.surprise, parts: rParts(parts),
      register: { expected: plainBody(e.text), confidence: e.confidence, actual: plainBody(e.actual), held: e.status === 'held' }, about: e.about });
  }
  const rParts = (p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, r3(v)]));
  function theoryStatus(th, changed, t) {
    if (!changed) return;
    emit({ type: 'psyche:theory', t, causes: [th.tests.at(-1)?.[1]].filter(Boolean), effects: { id: th.id, statement: th.statement, confidence: th.confidence, status: th.status }, perceived: true,
      text: `${changed === 'doubted' ? 'he starts to doubt' : changed === 'abandoned' ? 'he gives up on the idea' : 'he believes again'} that ${th.statement}`,
      line: `[mind] ${name()} ${changed === 'doubted' ? 'starts to doubt' : changed === 'abandoned' ? 'gives up on the idea' : 'believes again'} that ${th.statement}` });
  }

  // ------------------------------------------------------------------ the event handler
  function handle(ev, ctx) {
    const f = F(ev);
    const t = num(ev.t, num(ctx?.t, S.meta.lastT));
    const env = last || envOf(ctx || { t });
    const type = normType(ev);
    const actors = actorsOf(ev);
    const myName = name().toLowerCase();
    // 1. expectations
    const resolved = XP.resolveWithEvent(S.X, ev);
    // 2. type-specific bookkeeping (before appraisal: chatEnd needs its line count)
    let evA = ev;
    if (type === 'chatStart') {
      S.meta.chat = { with: f.name || f.with || actors[0] || 'someone', t: r3(t), lines: 0, mine: 0, tone: 0 };
      DR.experience(S.D, DR.personTokenFor(S.meta.chat.with), t);
      evid('E', 1, ev.id);
    } else if (type === 'said') {
      const me = f.who === 'me' || f.who === 'self' || String(f.name || '').toLowerCase() === myName;
      if (me) {
        SP.noteText(S.SP, { t, text: f.text, kind: 'said', with: S.meta.chat?.with || null }); evid('E', 0.3, ev.id);
        if (/\byo\b/i.test(f.text || '')) HB.perform(S.H, rng, { beh: 'speech:yo', t, kinds: ['S'] });
      }
      if (S.meta.chat) { S.meta.chat.lines++; if (me) S.meta.chat.mine++; S.meta.chat.tone = r3(S.meta.chat.tone + toneOf(f.text)); }
      for (const k of keywords(f.text).filter((w) => w.length > 4).slice(0, 3)) DR.experience(S.D, `topic:${k}`, t, { novelty: false });
    } else if (type === 'chatEnd') {
      const c = S.meta.chat || { lines: 2, tone: 0, with: f.name };
      const tn = clamp(c.lines ? c.tone / Math.max(1, c.lines) * 2 : 0.15, -1, 1);
      evA = { ...ev, effects: { ...f.effects, lines: c.lines, tone: num(f.tone, tn) } };
      const rel = closeness(ctx, c.with);
      DR.satisfy(S.D, 'social', Math.min(CONFIG.drives.socialMaxChat, (CONFIG.drives.socialChatBase + CONFIG.drives.socialPerLine * c.lines) * (0.5 + rel)));
      if (tn > 0.3) evid('A', 1, ev.id);
      S.meta.chat = null;
    } else if (type === 'activityStart') {
      const beh = f.optionId || (typeof f.effects?.id === 'string' ? f.effects.id : null) || (f.kind ? `${f.kind}${f.place && f.kind !== 'work' && f.kind !== 'home' ? `:${f.place}` : ''}` : null);
      const tok = DR.actKey(f.kind || kindOf({ id: beh }), f.place);
      const fam = DR.experience(S.D, tok, t);
      if (f.place) DR.experience(S.D, `place:${DR.placeKey(f.place)}`, t, { novelty: false });   // one relief per experience (the act token)
      if (fam < 0.35) evid('O', 1, ev.id);
      if (beh) performHabit(beh, t, env, ev.id);
      if (f.kind === 'work') for (const k in S.H.list) if (S.H.list[k].kind === 'R') HB.perform(S.H, rng, { beh: S.H.list[k].beh, t, kinds: ['R'] });
      S.meta.act = { beh, kind: f.kind, place: f.place, t: r3(t), text: f.text };
    } else if (type === 'activityEnd') {
      if (f.kind === 'work') { DR.satisfy(S.D, 'competence', 0.01); DR.satisfy(S.D, 'meaning', 0.006); dm().worked = true; evid('C', 0.5, ev.id); }
      S.meta.act = null;
    } else if (type === 'read') {
      const p = f.project?.name || f.place || f.text;
      if (p) { const fam = DR.experience(S.D, `place:${clip(DR.placeKey(p), 40)}`, t); if (fam < 0.35) evid('O', 0.5, ev.id); }
      DR.satisfy(S.D, 'competence', 0.02);
    } else if (type === 'paid') {
      dm().spend += num(f.amount);
    } else if (type === 'habit') {
      DR.satisfy(S.D, 'autonomy', -0.01);
    } else if (/^(commitment|promise)/i.test(type)) {
      const self = /self|me|takeshi/i.test(String(f.by ?? f.who ?? ''));
      if (/kept|met|honou?red|fulfilled/i.test(type)) evid('C', self ? 1 : 0.3, ev.id);
      else if (/missed|broken|failed/i.test(type) && self) evid('C', -2, ev.id);
    } else if (/^(conflict|argument|quarrel)/i.test(type)) evid('A', -1.5, ev.id);
    // hidden rules: only people in something he perceived become part of his experience (an NPC's private diary line or a
    // plan between two others is not); word that someone has a cold (perceived 'partial') is news to him, not something he
    // did, so it never counts in the day's novelty share. Registry ids ('p:mrs. sato') are already person keys
    if (ev.perceived !== false) for (const a of actors) if (type !== 'chatStart' && type !== 'said') DR.experience(S.D, String(a).startsWith('p:') ? String(a).toLowerCase() : DR.personTokenFor(a), t, { novelty: type !== 'chatEnd', share: ev.perceived !== 'partial' });
    beliefEvidence(ev, type === 'chatEnd' ? F(evA) : f, t);
    // 3. appraisal → affect
    // hidden rules: what he did not perceive cannot move him; someone else's illness moves him only through sympathy
    let ap = ev.perceived === false ? null : appraise(evA, ctx);
    if (ap && SELF_STATE.test(type) && !aboutHim(ev)) ap = sympathize(ap, Math.max(0.2, ...actors.map((a) => closeness(ctx, a))));
    if (ap && ev.perceived === 'partial') ap.r *= 0.7;
    const famType = DR.familiarity(S.D, `type:${type}`, t);
    DR.experience(S.D, `type:${type}`, t, { novelty: false });
    let im = { dv: 0, da: 0 };
    if (ap) {
      const xr = resolved.length ? Math.max(...resolved.map((r) => r.surprise)) : 0;
      const x = Math.max(xr, (1 - famType) * 0.8);
      im = AF.impulse(S.A, ap, { id: ev.id, t, text: ev.text || type, x, sensNeg: sensNeg(), sensPos: sensPos() });
      for (const k in ap.drive || {}) {
        const v = ap.drive[k];
        if (k === 'social') DR.satisfy(S.D, 'social', v);
        else if (k !== 'safety') DR.satisfy(S.D, k, v);
      }
      if (ap.g < -0.2 && !ap.other) AF.addConcern(S.A, { id: ev.id, t, w: Math.abs(ap.g) * ap.r * (0.5 + 0.5 * ap.irrev), text: ev.text || type });
      const big = Math.abs(ap.g) * ap.r * ap.irrev;
      if (big >= CONFIG.setPoint.bigEventMin) {
        const sh = AF.shiftSetPoint(S.A, { t, delta: CONFIG.setPoint.shiftScale * ap.g * ap.irrev * ap.r, positive: ap.g > 0, cause: ev.id, why: ev.text || type });
        sh.eventId = emit({ type: 'psyche:setpoint', t, causes: [ev.id], effects: { delta: sh.delta, lasting: sh.lasting, tauDays: sh.tauDays }, perceived: false,
          text: `a life event moves his emotional set point ${sh.delta > 0 ? 'up' : 'down'} (${sh.delta})`, line: `[mind] ${name()}: "${clip(ev.text || type, 60)}" moves his baseline mood ${sh.delta > 0 ? 'up' : 'down'}` });
      }
      // unexpected events (no expectation resolved) can be worth reflecting on too
      if (!resolved.length && ap.r >= 0.35 && !ap.other) {
        const goals = goalsOf(ctx);
        const surprise = r3(clamp((0.25 + 0.75 * (1 - famType)) * clamp(ap.r + 0.2)));
        const parts = { novelty: 1 - famType, irrev: ap.irrev, emotion: clamp((Math.abs(im.dv) + 0.5 * Math.abs(im.da)) / 0.2), relation: Math.abs(ap.social),
          goal: ap.g < 0 ? clamp(ap.r * (XP.goalOverlap(goals, ev.text || '') ? 1 : 0.4)) : 0 };
        XP.enqueue(S.X, { t: r3(t), eventId: ev.id, salience: XP.salienceOf(surprise, parts), surprise, parts: rParts(parts), register: { expected: null, actual: clip(plainBody(ev.text || type), 140) }, about: type });
      }
    }
    for (const r of resolved) handleResolved(r, env);
    // 4. hidden-rule observations
    const obs = TH.observationsOf(ev);
    if (obs.length) {
      const env2 = envOf({ ...(ctx || {}), t });
      const tested = TH.observe(S.TH, obs, condsOf(env2), ev.id, t);
      for (const th of tested) if (th.history.at(-1)?.t === r3(t) && th.history.at(-1)?.evId === ev.id) theoryStatus(th, th.status, t);
    }
    // 5. preference exposure
    if (ev.perceived !== false) {
      const label = type === 'activityStart' && f.place && !['home', 'work', 'sleep'].includes(f.kind) ? f.place : null;
      const kw = new Set(keywords(`${ev.text || ''} ${f.place || ''} ${f.kind || ''} ${f.intent || ''} ${f.label || ''}`));
      if (kw.size) PR.exposePrefs(S.R, { t, kw, v: S.A.v, id: ev.id, label, candidate: !!label });
    }
  }
  function performHabit(beh, t, env, evId) {
    const crossed = HB.perform(S.H, rng, { beh, t, workday: env.workday, hour: hourOf(t), prev: S.H.prev });
    // acting against a strong habit at this cue costs a little effort (and is a choice of his own)
    const other = HB.strongestOther(S.H, beh, { workday: env.workday, hour: hourOf(t), prev: null });
    if (other && other.A >= 0.6 && HB.strengthFor(S.H, beh, { workday: env.workday, hour: hourOf(t) }) < 0.3) {
      const h = S.H.list[other.key]; if (h) h.broken++;
      S.A.stress = clamp(S.A.stress + 0.02 * other.A);
      DR.satisfy(S.D, 'autonomy', 0.02);
    }
    for (const { h, mark } of crossed) {
      if (h.kind === 'S') continue;
      const loud = h.kind === 'T' && mark >= 0.8;   // log only time-cued habits becoming automatic (sequence habits stay in events)
      emit({ type: 'psyche:habit', t, causes: [evId].filter(Boolean), effects: { key: h.key, A: h.A, mark, reps: r3(h.n), days95: h.days95 }, perceived: mark >= 0.8,
        text: `${h.beh} ${mark >= 0.95 ? 'is fully a habit now' : mark >= 0.8 ? 'has become a habit' : 'is turning into a habit'}`,
        line: loud && `[mind] ${name()}: ${h.beh.replace(/^[a-z]+:/, '')} (${h.cue.replace('wd|', 'workdays ').replace('off|', 'days off ')}) ${mark >= 0.95 ? 'is fully a habit now' : mark >= 0.8 ? 'has become a habit' : 'is turning into a habit'}` });
    }
  }
  function closeness(ctx, who) {
    const rels = mindOf(ctx).rels || {};
    const w = String(who || '').toLowerCase();
    if (rels[who] || rels[`n${who}`]) { const r = rels[who] || rels[`n${who}`]; return clamp(0.4 + 0.1 * num(r.feeling) + 0.02 * Math.min(10, num(r.talks)), 0.1, 1); }
    for (const k in rels) { const r = rels[k]; if (r?.name && String(r.name).toLowerCase() === w) return clamp(0.4 + 0.1 * num(r.feeling) + 0.02 * Math.min(10, num(r.talks)), 0.1, 1); }
    return 0.4;
  }

  // ------------------------------------------------------------------ goal progress (from the mind's goals, hourly)
  function checkGoals(ctx, t) {
    const goals = (mindOf(ctx).goals || []).filter((g) => g && g.text);
    const prev = S.meta.goalProg || {};
    const now = {};
    for (const g of goals) {
      const p = num(g.progress);
      now[g.text] = p;
      if (g.text in prev && p > prev[g.text]) {
        const delta = p - prev[g.text];
        DR.satisfy(S.D, 'meaning', Math.min(0.2, 0.005 * delta)); DR.satisfy(S.D, 'competence', Math.min(0.1, 0.003 * delta));
        if (delta >= 10 || (p >= 100 && prev[g.text] < 100)) AF.impulse(S.A, { r: 0.4, g: p >= 100 ? 0.5 : 0.2, c: 0.8, tag: p >= 100 ? 'proud' : null, type: 'goalProgress', irrev: 0, social: 0 }, { id: null, t, text: `progress: ${g.text}`, x: 0.2, sensNeg: sensNeg(), sensPos: sensPos() });
      }
    }
    S.meta.goalProg = now;
  }

  // ------------------------------------------------------------------ the module
  const mod = {
    name: NAME,
    CONFIG,

    load(saved, ctx) {
      DR.setWorkPlace(mindOf(ctx).job?.place);
      if (saved && typeof saved === 'object' && saved.schema) {
        S = migrate(saved);
        for (const a of S.meta.toArchive || []) { archive({ ...a, t: r3(S.meta.lastT) }); emit({ type: 'psyche:archived', t: S.meta.lastT, causes: [{ cond: 'invalidPrefItem', value: String(a.item?.field) }], effects: { item: a.item?.id ?? null }, perceived: false, text: a.why }); }
        delete S.meta.toArchive;
        return;
      }
      seed(ctx || {});
    },
    serialize() { return S; },

    tick(ctx) {
      if (!S) seed(ctx || {});
      const t = num(ctx?.t, S.meta.lastT);
      let dt = num(ctx?.dt, t - S.meta.lastT);
      if (t < S.meta.lastT) return;               // time never runs backwards; ignore
      dt = Math.max(0, Math.min(dt, t - S.meta.lastT + 1e-9));
      // day rollover(s)
      while (S.meta.day < dayOf(t)) { closeDay(S.meta.day, last); S.meta.day++; }
      if (dt > 0) habituate(bodyOf(ctx || {}).raw || {}, dt);
      const env = envOf(ctx || { t });
      env.monotony = S.meta.act && t - S.meta.act.t > 3 && !env.sleeping ? 0.5 : 0;
      last = env;
      // catch up long gaps in ≤ 1 h steps (bounded)
      const steps = Math.min(48, Math.max(1, Math.ceil(dt / 1)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        DR.tickDrives(S.D, t, h, env, P());
        env.drives = DR.drivesView(S.D);
        AF.tickAffect(S.A, t, h, env);
      }
      S.meta.vLong = r4(relax(num(S.meta.vLong, S.A.v), S.A.v, dt, 30 * 24));
      const rows = AF.sampleAffect(S.A, t);
      for (const r of rows) archive({ kind: 'affectDay', row: r });
      const d = dm(); d.h += dt; if (S.A.v < -0.1) d.negH += dt; d.sH += dt * S.A.stress;
      for (const e of XP.resolveDue(S.X, t)) handleResolved(e, env);
      if (t - num(S.meta.lastGoalCheckT, -9) >= 1) { S.meta.lastGoalCheckT = r3(t); checkGoals(ctx, t); }
      if (!(t - num(S.BW.lastRefreshT, -99) < 1)) refreshBeliefs(ctx, t);
      if (S.X.spill?.length) { for (const x of S.X.spill) archive({ kind: `expect.${x.list}`, item: x.item }); S.X.spill = []; }
      S.meta.lastT = t;
    },

    onEvent(ev, ctx) {
      if (!S) seed(ctx || {});
      if (!ev || !ev.type || String(ev.type).startsWith('psyche:')) return;
      // contract events carry ids e<day>-<seq>; the body's own events may carry an option id in `id` instead
      const real = typeof ev.id === 'string' && EVENT_ID.test(ev.id);
      const id = real ? ev.id : `s:${ev.type}:${r3(num(ev.t, num(ctx?.t, S.meta.lastT)))}:${h32(`${ev.id || ''}|${ev.text || ''}|${ev.name || ''}`)}`;
      if (S.meta.seen.includes(id)) return;
      ringPush(S.meta.seen, id, CONFIG.eventIdsKeep);
      if (!real) ev = { ...ev, id: null, optionId: ev.optionId ?? (ev.id || undefined), t: num(ev.t, num(ctx?.t, S.meta.lastT)) };
      if (!Number.isFinite(ev.t)) ev = { ...ev, t: num(ctx?.t, S.meta.lastT) };
      handle(ev, ctx);
    },

    // -------------------------------------------------------------- affect
    mood() {
      const A = S.A, t = S.meta.lastT;
      const causes = A.impulses.filter((i) => t - i.t < 24 && Math.abs(i.dv) >= 0.03).sort((a, b) => Math.abs(b.dv) * Math.exp(-(t - b.t) / 8) - Math.abs(a.dv) * Math.exp(-(t - a.t) / 8)).slice(0, 3)
        .map((i) => ({ eventId: i.id, text: i.text, dv: i.dv, tag: i.tag }));
      return { label: A.label, word: A.label, valence: r3(A.v), arousal: r3(A.a), mood: r3(A.mood), setPoint: r3(AF.setPointAt(A, t)), stress: r3(A.stress), causes,
        concerns: A.concerns.filter((c) => c.w > 0.03).map((c) => ({ eventId: c.cause, text: c.text, weight: r3(c.w), reflected: c.reflected })) };
    },
    /** On the body module's scale, where 0.3 is an ordinary day (body/util.mjs treats stress − 0.3 as the excess). */
    stress() { return r3(clamp(CONFIG.stress.bodyRest + (1 - CONFIG.stress.bodyRest) * num(S?.A?.stress, 0.05))); },
    affectCard() {
      const m = mod.mood();
      const why = feelingWhy(m);
      return clip(`I feel ${m.label}${why ? ` — ${why}` : ''}.`, 160);
    },

    // -------------------------------------------------------------- drives & valuation
    drives() { return DR.drivesView(S.D); },
    /** How familiar a token is to him now (0 new … 1 routine): 'place:<placeKey>', 'act:<kind>@<place>', 'p:<name>'. */
    familiarity(tok, t) { return r3(DR.familiarity(S.D, tok, num(t, S.meta.lastT))); },
    valueOf(option, ctx) { return DR.valueOf(option, ctx || {}, psyCtx(ctx || { t: S.meta.lastT })); },
    rank(options, ctx, { limit = 8 } = {}) {
      const p = psyCtx(ctx || { t: S.meta.lastT });
      return sortBy((options || []).map((o) => ({ option: o, ...DR.valueOf(o, ctx || {}, p) })), (x) => x.value).slice(0, limit);
    },
    /** System-1 choice without the LLM: a strong habit if one applies, else a seeded softmax over values. */
    choose(options, ctx, { key = '' } = {}) {
      if (!options?.length) return null;
      const p = psyCtx(ctx || { t: S.meta.lastT });
      const hab = mod.habitual(options, ctx);
      if (hab) { tallyChoice(options, hab.option, p.bcond, key); return { option: hab.option, value: null, habitual: true, A: hab.A, why: ['habit'] }; }
      const all = options.map((o) => ({ option: o, ...DR.valueOf(o, ctx || {}, p) }));
      const T = temperatureOf(p);
      const u0 = rng.u('psyche', 'choose', name(), Math.round(num(ctx?.t, S.meta.lastT) * 60), key);
      // the same draw with and without what he believes: when they differ, the belief changed the decision
      const pick = (val) => {
        const ranked = sortBy(all, val).slice(0, 12), mx = val(ranked[0]);
        const ws = ranked.map((r) => Math.exp((val(r) - mx) / T)), tot = ws.reduce((a, x) => a + x, 0);
        let u = u0 * tot;
        for (let i = 0; i < ranked.length; i++) { u -= ws[i]; if (u < 0) return { r: ranked[i], ranked }; }
        return { r: ranked[0], ranked };
      };
      const a = pick((r) => r.value), b = pick((r) => r.value - num(r.parts.belief));
      const r = a.r;
      if (b.r.option.id !== r.option.id) {
        const theme = (r.belief && r.belief.x > 0 ? r.belief.theme : null) || (b.r.belief && b.r.belief.x < 0 ? b.r.belief.theme : null) || r.belief?.theme || b.r.belief?.theme;
        if (theme) beliefDecision(r.option, b.r.option, theme, p.bcond, ctx);
      }
      tallyChoice(options, r.option, p.bcond, key);
      return { option: r.option, value: r.value, habitual: false, why: r.why, margin: r3(a.ranked[0].value - (a.ranked[1]?.value ?? 0)) };
    },

    /** The System-1 softmax temperature right now (the exploration bias: boredom and a good mood widen it, fatigue and
     *  stress narrow it). → { T, parts } */
    temperature(ctx) { const p = psyCtx(ctx || { t: S.meta.lastT }); return { T: temperatureOf(p), boredom: r3(S.D.boredom), valence: r3(S.A.v), fatigue: r3(p.bcond.fatigue), stress: r3(S.A.stress) }; },

    // -------------------------------------------------------------- beliefs → decisions
    beliefWeights() { return { ...S.BW.W }; },
    /** Body first: a firmly held "rest / don't push through" belief and real pain → he stops (seeded, once per 2 h). */
    bodyRest(options, ctx, { phase = 'free' } = {}) {
      const env = ctx ? envOf(ctx) : last || envOf({ t: S.meta.lastT });
      const cond = bcond(env, ctx), BC = CONFIG.beliefs, W = S.BW.W.body;
      const strain = Math.max(cond.pain, 0.8 * cond.fatigue - 0.2);
      if (W < 0.15 || strain < BC.restMinStrain) return null;
      const t = num(ctx?.t, S.meta.lastT), bucket = Math.floor(t / 2);
      const sick = (options || []).find((o) => kindOf(o) === 'callInSick');
      const rest = (options || []).find((o) => kindOf(o) === 'rehab') || (options || []).find((o) => kindOf(o) === 'rest') || (options || []).find((o) => o.id === 'home');
      // during the shift only a sick call sends him home; before it, he phones in rather than pushing through; free time: rest
      const pick = phase === 'working' ? sick : phase === 'beforeShift' ? sick || rest : rest;
      if (!pick) return null;
      const p = r3(clamp(W * (strain - 0.35) / 0.4) * BC.restP);
      const fire = rng.u('psyche', 'bodyRest', name(), bucket) < p;
      tallyOnce(`rest|${bucket}`, 'body', fire);
      if (!fire) return null;
      const rec = beliefDecision(pick, null, 'body', cond, ctx, { kind: kindOf(pick), cond: { cond: 'pRest', value: p } });
      return { option: pick, why: rec ? clip(rec.text, 70) : 'my body says stop', p };
    },
    /** Mr. Sato's extra shift: yes or no, by what it gives him and what he believes (seeded per offer). */
    answerShift(options, ctx) {
      const acc = (options || []).find((o) => String(o.id).startsWith('shift:accept')), dec = (options || []).find((o) => String(o.id).startsWith('shift:decline'));
      if (!acc || !dec) return acc || dec || null;
      const p = psyCtx(ctx || { t: S.meta.lastT });
      const va = DR.valueOf(acc, ctx || {}, p), vd = DR.valueOf(dec, ctx || {}, p);
      const T = CONFIG.beliefs.shiftTemp, oid = String(acc.id).split(':').pop();
      const u = rng.u('psyche', 'shiftAnswer', name(), oid);
      const pa = (x, y) => 1 / (1 + Math.exp((y - x) / T));
      const yes = u < pa(va.value, vd.value), yes0 = u < pa(va.value - num(va.parts.belief), vd.value - num(vd.parts.belief));
      const chosen = yes ? acc : dec;
      if (yes !== yes0) beliefDecision(chosen, yes ? dec : acc, (yes ? va : vd).belief?.theme || (yes ? vd : va).belief?.theme || 'body', p.bcond, ctx);
      if (Math.max(p.bcond.pain, 0.8 * p.bcond.fatigue - 0.2) >= 0.3) tallyOnce(`shift|${oid}`, 'body', !yes);
      return chosen;
    },
    /** A plan block his beliefs argue against right now (a long walk on a bad ankle, the river in the rain). */
    beliefVeto(option, ctx) {
      if (!option) return null;
      const p = psyCtx(ctx || { t: S.meta.lastT });
      const bp = BW.beliefPart(S.BW, option, kindOf(option), p.bcond);
      if (!bp || bp.x > CONFIG.beliefs.vetoAt) return null;
      const t = num(ctx?.t, S.meta.lastT);
      const q = r3(clamp(-bp.x * 2.5));
      if (rng.u('psyche', 'veto', name(), option.id, Math.floor(t)) >= q) return null;
      const top = BW.topItems(S.BW, bp.theme, 1)[0];
      if (!top) return null;
      const rec = beliefDecision({ id: 'reconsider', kind: 'reconsider' }, option, bp.theme, p.bcond, ctx, { verb: `thinks better of ${clip(String(option.label || option.id).replace(/^[A-Z]/, (c) => c.toLowerCase()), 50)}`, cond: { cond: 'pVeto', value: q } });
      return { theme: bp.theme, text: top.text, eventId: rec?.eventId || null };
    },
    /** How he weighs walking vs the tram / the scooter right now (the travel planner asks; cached per game minute). */
    travelBias(ctx) {
      const t = num(ctx?.t, S.meta.lastT), key = Math.floor(t * 60);
      if (S.meta.tbias?.key === key) return S.meta.tbias.v;
      const env = ctx ? envOf(ctx) : last || envOf({ t });
      const cond = bcond(env, ctx), W = S.BW.W;
      const legS = clamp((Math.max(cond.leg, cond.pain * 0.6) - 0.15) / 0.5);
      const v = { walkMul: r3(1 + 1.5 * W.body * legS), rainMul: r3(1 + 1.2 * W.wet), hopMul: r3(1 / (1 + W.wet)), body: r3(W.body * legS), legS: r3(legS), wet: r3(W.wet), rain: cond.rain };
      S.meta.tbias = { key, v };
      return v;
    },
    /** The planner chose another way to travel because of the bias: record why (and count it for the metric). */
    noteTravel({ mode, unbiased, rain, theme } = {}, ctx) {
      const env = ctx ? envOf(ctx) : last || envOf({ t: S.meta.lastT });
      const cond = bcond(env, ctx);
      const th = theme || (rain ? 'wet' : 'body');
      if (mode && unbiased && mode !== unbiased) beliefDecision({ id: mode, kind: mode }, { id: unbiased, kind: unbiased }, th, cond, ctx, { kind: mode });
    },
    /** Count a trip for the belief → behaviour metric (wet: not on foot in the rain; body: not on foot on a bad leg). */
    tallyTrip({ mode, rain, leg } = {}) {
      const k = `trip|${Math.round(S.meta.lastT * 60)}`;
      if (rain) tallyOnce(`${k}|w`, 'wet', mode !== 'walk');
      if (leg) tallyOnce(`${k}|b`, 'body', mode !== 'walk');
    },
    /** A duty he can see (an open bill slip): picked up on the way when he is by a place to pay, or gone out for when it
     *  is pressing. Seeded per 2 game hours; weighed by urgency and conscientiousness. → { option, why } | null */
    duty(options, ctx) {
      const due = (options || []).filter((o) => num(o.urgency ?? o.life?.src?.urgency) > 0);
      if (!due.length) return null;
      // the most pressing duty; of equally pressing ones (the same slip payable at two places) the nearest
      const urg = (x) => Math.round(num(x.urgency ?? x.life?.src?.urgency) * 20) / 20;
      const o = due.sort((a, b) => urg(b) - urg(a) || num(a.minutes, 99) - num(b.minutes, 99))[0];
      const u = num(o.urgency ?? o.life?.src?.urgency), C = P().C, W = S.BW.W.money;
      const near = num(o.minutes, 99) <= CONFIG.beliefs.dutyNearMin;
      // a long way to go for it (a 12 h walk to the konbini) weighs against going now; the pull stays, so it still gets
      // done, on a day with time or when it presses harder
      const far = clamp(CONFIG.beliefs.dutyFarMin / Math.max(CONFIG.beliefs.dutyFarMin, num(o.minutes, 0)), 0.15, 1);
      const p = r3(clamp((near ? 0.3 + 0.45 * u : 0.1 * u * u * far) * (0.5 + C) * (1 + 0.5 * W)));
      const t = num(ctx?.t, S.meta.lastT), bucket = Math.floor(t / 2);
      const fire = rng.u('psyche', 'duty', name(), o.id, bucket) < p;
      tallyOnce(`duty|${o.id}|${bucket}`, 'money', fire);
      if (!fire) return null;
      emit({ type: 'psyche:duty', t, causes: [o.life?.src?.billEv || o.life?.src?.brokeEv || null, { cond: 'urgency', value: r3(u) }, near ? { cond: 'nearby', value: num(o.minutes) } : null, { cond: 'conscientiousness', value: r3(C) }].filter(Boolean), effects: { option: o.id, p }, perceived: true, text: `${near ? 'while he is here' : 'it can\'t wait'}: ${o.label}` });
      return { option: o, why: near ? 'while I\'m here' : u >= 1 ? 'it\'s overdue, get it done' : 'before it\'s due' };
    },
    /** Is an LLM decision warranted right now? */
    needsThought(options, ctx) {
      const ranked = mod.rank(options || [], ctx, { limit: 5 });
      const reasons = [];
      const top = ranked[0], second = ranked[1];
      const hab = mod.habitual(options || [], ctx);
      const topHabit = top ? (top.parts.habit || 0) / CONFIG.value.habitPull : 0;
      if (top && second && top.value > 0.25 && top.value - second.value < CONFIG.value.thinkMargin && topHabit < 0.5) reasons.push(`a close call between ${top.option.label || top.id} and ${second.option.label || second.id}`);
      if (S.D.boredom > 0.6 && ranked.slice(0, 2).some((r) => r.novelty > 0.7 && r.value > 0.15)) reasons.push('something new is within reach and the days have been samey');
      if (Math.abs(S.A.v - AF.setPointAt(S.A, S.meta.lastT)) > 0.3) reasons.push(`feeling ${S.A.label}, not like usual`);
      if (XP.dueQueue(S.X, S.meta.lastT).some((q) => q.depthNow === 'deep' && q.status === 'queued' && S.meta.lastT - q.t < 12)) reasons.push('something happened that I keep turning over');
      if (!hab && ranked.length && (ranked[0].parts.commitment || 0) > 0) reasons.push('a promise is involved');
      return { warranted: reasons.length > 0 && !(hab && reasons.length === 1 && reasons[0].startsWith('a close call')), reasons, ranked: ranked.map((r) => ({ id: r.id, value: r.value, why: r.why })), habitual: hab ? hab.option.id : null };
    },

    // -------------------------------------------------------------- habits
    habitual(options, ctx) {
      const env = last || envOf(ctx || { t: S.meta.lastT });
      const cue = { workday: env.workday, hour: num(ctx?.clock?.hour, env.hour), prev: S.H.prev };
      let best = null;
      for (const o of options || []) {
        const A = HB.strengthFor(S.H, o.id, cue);
        if (A >= CONFIG.habits.autoThreshold && (!best || A > best.A)) best = { option: o, A: r3(A) };
      }
      return best;
    },
    habitStrength(beh, ctx) { const env = last || envOf(ctx || { t: S.meta.lastT }); return r3(HB.strengthFor(S.H, beh, { workday: env.workday, hour: env.hour, prev: S.H.prev })); },
    habits(min = 0.2) { return HB.habitsView(S.H, { min }).map((h) => ({ key: h.key, beh: h.beh, cue: h.cue, A: h.A, reps: r3(h.n), days95: h.days95, marks: h.marks })); },

    // -------------------------------------------------------------- personality & preferences
    personality() { return { ...S.Pz.v, sd: CONFIG.personality.sd }; },
    proposals({ status = 'pending' } = {}) {
      return [...S.R.proposals.filter((p) => !status || p.status === status).map((p) => ({ ...p, kind: 'pref' })),
        ...S.meta.proposals.filter((p) => !status || p.status === status).map((p) => ({ ...p, kind: 'belief' }))];
    },
    /** The Mind tells psyche what it did with a proposal (applied / declined). Nothing is deleted either way. */
    ackProposal(id, applied = true) {
      const pref = S.R.proposals.find((x) => x.id === id);
      const p = pref || S.meta.proposals.find((x) => x.id === id);
      if (!p) return false;
      p.status = applied ? 'applied' : 'declined';
      // a belief proposal (S.meta.proposals, { statement }) is the Mind's business: it never becomes a preference item
      if (!pref) return true;
      const it = S.R.items.find((x) => x.field === p.field && x.value === p.value);
      if (it && p.op === 'move') it.status = applied ? 'archived' : 'fading';
      if (p.op === 'add' && applied && PR.PREF_FIELDS.has(p.field) && typeof p.value === 'string' && p.value.trim()) S.R.items.push({ id: `${p.field}:${p.value}`, field: p.field, value: p.value, keys: PR.keysFor(p.value), strength: 0.6, lastT: S.meta.lastT, n: 0, vSum: 0, status: 'active', since: S.meta.lastT, fromProposal: p.id });
      return true;
    },

    // -------------------------------------------------------------- expectations, surprise, reflection
    expect(spec) { return XP.addExpectation(S.X, { t: num(spec?.t, S.meta.lastT), ...spec }); },
    /** Feed a batch of events (e.g. events.recent({since})). Idempotent per id. Returns resolved expectations. */
    resolve(eventStream = [], ctx) {
      const before = S.X.resolved.length;
      for (const ev of eventStream || []) mod.onEvent(ev, ctx || { t: num(ev?.t, S.meta.lastT) });
      const t = Math.max(S.meta.lastT, ...((eventStream || []).map((e) => num(e?.t, 0))));
      for (const e of XP.resolveDue(S.X, t)) handleResolved(e, last || envOf({ t }));
      return S.X.resolved.slice(before);
    },
    resolveExpectation(id, outcome) { const e = XP.resolveManually(S.X, id, { t: S.meta.lastT, ...outcome }); if (e) handleResolved(e, last || envOf({ t: S.meta.lastT })); return e; },
    noteDecision(d) { return XP.noteDecision(S.X, { t: S.meta.lastT, influences: cardRefs.slice(), ...d }); },
    reflectionDue(ctx, opts = {}) {
      let budgetLeft = opts.budgetLeft;
      if (budgetLeft === undefined && deps.budget?.remaining) budgetLeft = safe(() => deps.budget.remaining('reflect'), undefined);
      return XP.dueQueue(S.X, num(ctx?.t, S.meta.lastT), { budgetLeft });
    },
    reflectionPacket(itemOrId, ctx) { return packet(itemOrId, ctx); },
    applyReflection(result, ctx) { return apply(result, ctx); },
    fallbackReflection(itemOrId) { return fallback(itemOrId); },

    // -------------------------------------------------------------- theories
    theories({ min = 0, status } = {}) { return S.TH.list.filter((x) => x.confidence >= min && (!status || x.status === status)); },
    proposeTheory(spec) {
      const r = TH.proposeTheory(S.TH, { ...spec, t: S.meta.lastT, isPerceived });
      if (r.ok && r.theory && !r.why) r.theory.eventId = emit({ type: 'psyche:theory', t: S.meta.lastT, causes: r.theory.support.slice(0, 8), effects: { id: r.theory.id, statement: r.theory.statement, confidence: r.theory.confidence, status: r.theory.status, source: r.theory.source }, perceived: true, text: `he wonders whether ${r.theory.statement}` });
      return r;
    },
    predict(key, ctx) { return TH.predictFrom(S.TH, key, condsOf(last || envOf(ctx || { t: S.meta.lastT }))); },

    // -------------------------------------------------------------- speech
    overused(textHistory, opts = {}) { return SP.overused(S.SP, textHistory, { t: S.meta.lastT, ...opts }); },
    noveltyHints(ctx, { options = [], purpose = 'chat' } = {}) { return hints(ctx, options, purpose); },
    speechStyle(ctx, company) {
      const yoA = S.H.list['S:speech→speech:yo']?.A ?? 0.95;
      return { ...SP.speechStyle({ label: S.A.label, valence: S.A.v, habitA: yoA }, company), label: S.A.label };
    },
    /** Deterministic: should this line carry his soft 'yo'? key = something unique to the line (e.g. chat id + turn). */
    sayYo(ctx, company, key) { return rng.draw(mod.speechStyle(ctx, company).yoP, 'psyche', 'yo', name(), key ?? Math.round(S.meta.lastT * 600)); },

    // -------------------------------------------------------------- contract surface
    perception(ctx) { return perceive(ctx); },
    promptCard(ctx, purpose = 'decide') { return card(ctx, purpose); },
    options() { return []; },
    begin(option, ctx) {
      if (!option) return null;
      if (option.src === 'llm' || option.src === 'plan' || option.chosen) DR.satisfy(S.D, 'autonomy', 0.01);
      if (option.forced) DR.satisfy(S.D, 'autonomy', -0.02);
      if (option.decisionId) mod.noteDecision({ decisionId: option.decisionId, chosen: option, options: option.alternatives || [] });
      S.meta.begun = { id: option.id, t: r3(num(ctx?.t, S.meta.lastT)), prev: S.H.prev };
      return null;
    },
    end(option, ctx) {
      if (!option) return;
      const t = num(ctx?.t, S.meta.lastT);
      const env = last || envOf(ctx || { t });
      const b = S.meta.begun && S.meta.begun.id === option.id ? S.meta.begun : { t, prev: S.H.prev };
      const k = kindOf(option);
      HB.perform(S.H, rng, { beh: option.id, t: b.t, workday: env.workday, hour: hourOf(b.t), prev: b.prev });
      const { act } = DR.optionTokens(option);
      const famPrev = DR.familiarity(S.D, act, t);
      if (!S.meta.act || S.meta.act.t < b.t - 0.01) DR.experience(S.D, act, t);
      if (famPrev < 0.35) evid('O', 1, null);
      const aff = DR.AFFORD[k] || {};
      if (aff.competence) DR.satisfy(S.D, 'competence', 0.02 * aff.competence);
      if (aff.meaning) DR.satisfy(S.D, 'meaning', 0.02 * aff.meaning);
      if (k === 'call') DR.satisfy(S.D, 'social', 0.25);
      S.meta.begun = null;
    },
    observe() { return observer(); },
    constraints() { return {}; },
  };

  /** T = base × (1 + b·boredom + v·max(0, valence) − f·fatigue − s·stress), clamped (CONFIG.value.temp). */
  function temperatureOf(p) {
    const V = CONFIG.value, C = V.temp;
    const x = V.temperature * (1 + C.boredom * clamp(S.D.boredom) + C.valence * Math.max(0, S.A.v) - C.fatigue * clamp(num(p?.bcond?.fatigue)) - C.stress * clamp(S.A.stress));
    return r4(clamp(x, C.min, C.max));
  }

  // ------------------------------------------------------------------ perception & cards (first person, no numbers)
  function feelingWhy(m) {
    const t = S.meta.lastT;
    const c = m.causes[0];
    const conc = m.concerns.filter((x) => !x.reflected).sort((a, b) => b.weight - a.weight)[0];
    if (c && Math.abs(c.dv) >= 0.06 && t - (S.A.impulses.find((i) => i.id === c.eventId)?.t ?? t) < 10) return clip(c.text, 70);
    if (conc && conc.weight > 0.08) return `still on my mind: ${clip(conc.text, 60)}`;
    const b = last?.body || {};
    if (b.sleepDebt > 3) return 'short on sleep';
    if (b.pain > 0.3) return 'aching';
    if (S.D.boredom > 0.6) return 'the days are running together';
    if (S.D.social > 0.72) return 'I haven\'t really talked to anyone';
    return '';
  }
  function wants() {
    const d = DR.drivesView(S.D);
    const W = [
      ['social', d.social, 'some real company'], ['novelty', d.boredom, 'something different'], ['meaning', d.meaning, 'my days to add up to something'],
      ['competence', d.competence, 'to get better at something'], ['safety', d.safety, 'to feel safe'], ['comfort', d.comfort, 'to be comfortable'],
    ].filter((x) => x[1] >= 0.55).sort((a, b) => b[1] - a[1]).slice(0, 2);
    return W.map((x) => x[2]);
  }
  function perceive(ctx) {
    if (!S) seed(ctx || {});
    const env = last || envOf(ctx || { t: S.meta.lastT });
    const m = mod.mood();
    const facts = [mod.affectCard()];
    const cues = [m.label];
    if (S.D.boredom > 0.6) { facts.push('The days have been running together lately.'); cues.push('bored'); }
    if (S.D.social > 0.7 && !env.chatting) { facts.push('I could do with some company.'); cues.push('lonely'); }
    if (S.A.stress > 0.5) { facts.push('I feel wound up.'); cues.push('stressed'); }
    const th = TH.relevantTheories(S.TH, condsOf(env), { min: 0.6, limit: 1 }).filter((x) => condsOf(env).includes(x.cond))[0];
    if (th) { facts.push(`I've noticed ${th.statement}.`); cues.push(`theory:${th.id}`); }
    return { facts: facts.slice(0, 4), cues };
  }
  function card(ctx, purpose) {
    if (!S) seed(ctx || {});
    const env = last || envOf(ctx || { t: S.meta.lastT });
    cardRefs = [];
    const parts = [mod.affectCard()];
    const w = wants();
    if (w.length) parts.push(`I want ${w.join(' and ')}.`);
    const conds = condsOf(env);
    if (purpose === 'plan' || purpose === 'decide') {
      for (const th of TH.relevantTheories(S.TH, conds, { min: 0.55, limit: purpose === 'plan' ? 2 : 1 })) { parts.push(`I've noticed ${th.statement}${th.confidence < 0.7 ? ' (I think)' : ''}.`); cardRefs.push(th.id); }
      const rf = S.X.done.filter((d) => d.status === 'done' && d.lesson && S.meta.lastT - d.doneT < 24 * 7).slice(-1)[0];
      if (rf) { parts.push(`Lesson lately: ${clip(rf.lesson, 80)}`); cardRefs.push(rf.reflectionId); }
      if (purpose === 'plan' && S.D.boredom > 0.55) parts.push('Same places, same faces lately; something new would do me good if it is real and in reach.');
    } else if (purpose === 'reflect') {
      const today = S.X.resolved.filter((e) => S.meta.lastT - num(e.outcomeT) < 24 && e.surprise >= 0.3).slice(-2);
      for (const e of today) parts.push(`Didn't expect: ${clip(e.actual, 70)} (I'd thought ${clip(e.text, 50)}).`);
      if (S.A.concerns.some((c) => !c.reflected && c.w > 0.1)) parts.push(`Still sitting with: ${clip(S.A.concerns.filter((c) => !c.reflected).sort((a, b) => b.w - a.w)[0].text, 70)}.`);
    } else if (purpose === 'chat') {
      const st = mod.speechStyle(ctx, ctx?.company || null);
      parts.push(`${st.register === 'polite' ? 'Polite, short' : 'Plain, short'} sentences; a soft "yo" ${st.yoP >= 0.4 ? 'comes easily now' : st.yoP >= 0.2 ? 'now and then' : 'rarely right now'}.`);
      const ou = SP.overused(S.SP, null, { t: S.meta.lastT });
      if (ou.banned.length) parts.push(`Don't start with "${ou.banned.slice(0, 2).join('" or "')}".`);
    }
    let out = '';
    for (const p of parts) { if ((out + ' ' + p).trim().length > 400) break; out = (out + ' ' + p).trim(); }
    return out;
  }
  function hints(ctx, options, purpose) {
    const ou = SP.overused(S.SP, null, { t: S.meta.lastT });
    const out = [];
    const ph = ou.phrases.filter((p) => !/\byo\b/.test(p.p)).slice(0, 3).map((p) => `"${p.p}"`);
    if (ph.length) out.push(`Phrases I've leaned on lately: ${ph.join(', ')}; say something else unless they really fit.`);
    if (ou.banned.length) out.push(`Don't open with "${ou.banned.slice(0, 3).join('", "')}".`);
    const ws = ou.words.slice(0, 3).map((x) => x.w);
    if (ws.length && purpose !== 'chat') out.push(`Words I keep reaching for: ${ws.join(', ')}.`);
    if (S.D.boredom > 0.55 && options?.length) {
      const p = psyCtx(ctx || { t: S.meta.lastT });
      const nov = options.map((o) => ({ o, v: DR.valueOf(o, ctx || {}, p) })).filter((x) => x.v.novelty > 0.6 && x.v.value > 0).sort((a, b) => b.v.value - a.v.value || (a.o.id < b.o.id ? -1 : 1))[0];
      if (nov) out.push(`I haven't done this in a long while (or ever): ${nov.o.label || nov.o.id}.`);
    }
    return out.slice(0, 4);
  }

  // ------------------------------------------------------------------ reflection (paper §2.4 steps 1–6)
  function findItem(x) {
    const id = typeof x === 'string' ? x : x?.id;
    return S.X.queue.find((q) => q.id === id) || S.X.done.find((q) => q.id === id) || null;
  }
  function isPerceived(id) {
    if (!events || typeof id !== 'string') return false;
    const e = safe(() => events.get(id));
    return !!e && e.perceived !== false;
  }
  function packet(itemOrId, ctx) {
    const item = findItem(itemOrId);
    if (!item) return null;
    const t = S.meta.lastT;
    const ev = item.outcomeEventId || item.eventId ? safe(() => events?.get(item.outcomeEventId || item.eventId)) : null;
    const rootId = item.outcomeEventId || item.eventId;
    // step 3: causes — walk the true graph, keep only what he could have perceived
    const causes = [], hidden = [];
    const ch = rootId && events?.chain ? safe(() => events.chain(rootId, 3)) : null;
    const walk = (nodes, depth) => {
      for (const n of nodes || []) {
        if (n.cond !== undefined) {
          const fn = PERCEIVABLE_CONDS[n.cond];
          const txt = fn ? fn(n.value) : null;
          if (txt) causes.push({ cond: n.cond, text: txt, depth }); else hidden.push({ cond: n.cond, value: n.value });
          continue;
        }
        if (!n.id || n.missing || n.cycle) continue;
        const full = safe(() => events.get(n.id));
        if (!full) continue;
        if (full.perceived === false) hidden.push({ id: n.id, type: full.type });
        else causes.push({ id: n.id, text: `${full.perceived === 'partial' ? 'partly: ' : ''}${clip(full.text || full.type, 100)}`, depth });
        if (n.causes) walk(n.causes, depth + 1);
      }
    };
    if (ch) walk(ch.causes, 1);
    // step 2: retrieve related context (perceived only)
    const actors = ev ? actorsOf(ev) : [];
    const place = ev ? F(ev).place : null;
    const related = [];
    if (events?.recent) {
      const recent = safe(() => events.recent({ since: t - 24 * 30, limit: 400 }), []) || [];
      for (let i = recent.length - 1; i >= 0 && related.length < 8; i--) {
        const e = recent[i];
        if (!e || e.id === rootId || e.perceived === false || String(e.type).startsWith('psyche:') && e.type !== 'psyche:reflection') continue;
        const ea = actorsOf(e);
        if ((actors.length && ea.some((a) => actors.includes(a))) || (place && F(e).place === place && e.type === ev?.type) || (ev && e.type === ev.type && !['activityStart', 'activityEnd', 'arrived', 'said'].includes(e.type))) related.push({ id: e.id, t: e.t, text: clip(e.text || e.type, 90) });
      }
    }
    const mind = mindOf(ctx);
    const kw = new Set(keywords(`${item.register?.expected || ''} ${item.register?.actual || ''} ${item.about || ''} ${actors.join(' ')}`));
    const beliefs = (mind.beliefs || []).map((b, i) => ({ i, b, s: keywords(b).filter((k) => kw.has(k)).length })).filter((x) => x.s > 0).slice(0, 3).map((x) => x.b);
    const goals = goalsOf(ctx).filter((g) => g.keys.some((k) => kw.has(k))).slice(0, 2).map((g) => g.text);
    const theories = S.TH.list.filter((th) => th.status !== 'abandoned' && (keywords(th.statement).some((k) => kw.has(k)) || (ev && TH.observationsOf(ev).some((o) => o.key === th.key)))).slice(0, 3)
      .map((th) => ({ id: th.id, statement: th.statement, confidence: th.confidence, status: th.status }));
    // step 4: alternatives
    const dec = item.decisionId ? S.X.decisions.find((d) => d.decisionId === item.decisionId) : null;
    const alternatives = [];
    if (dec) for (const o of dec.options) if (o.id !== dec.chosen.id && alternatives.length < 3) alternatives.push(`If I had chosen "${o.label}" instead of "${dec.chosen.label}"…`);
    const ty = String(ev?.type || item.about || '');
    if (/missed|broken|noshow|stoodup/i.test(ty) || (item.register?.held === false && actors.length)) alternatives.push('If I had confirmed the time that morning…');
    if (/ill|sick|injur|fever/i.test(ty)) alternatives.push('If I had rested when I first felt off…');
    if (/typhoon|storm/i.test(ty)) alternatives.push('If I had stocked up the day before…');
    if (/late|delay/i.test(ty)) alternatives.push('If I had left earlier…');
    if (!alternatives.length) alternatives.push('What else could I have done?');
    const allowed = [rootId, item.eventId, ...causes.filter((c) => c.id).map((c) => c.id), ...related.map((r) => r.id)].filter(Boolean);
    item.packet = { t: r3(t), allowed: [...new Set(allowed)], hidden, names: actors };
    if (item.status === 'queued') item.status = 'packeted';
    const reg = item.register || {};
    const depth = item.depthNow || item.depth;
    const prompt = [
      `Something to think over (${depth === 'deep' ? 'take it seriously' : 'briefly'}):`,
      reg.expected ? `I expected: ${reg.expected}${reg.confidence ? ` (I was ${reg.confidence >= 0.8 ? 'sure' : reg.confidence >= 0.6 ? 'fairly sure' : 'not sure'})` : ''}.` : 'I did not see it coming.',
      `What happened: ${reg.actual}.`,
      causes.length ? `What I noticed around it: ${causes.slice(0, 4).map((c) => c.text).join('; ')}.` : 'I did not notice any reason at the time.',
      related.length ? `Related moments: ${related.slice(0, 4).map((r) => r.text).join('; ')}.` : '',
      beliefs.length ? `What I believe: ${beliefs.join(' / ')}.` : '',
      theories.length ? `What I'd figured: ${theories.map((x) => x.statement).join('; ')}.` : '',
      `Alternatives: ${alternatives.join(' ')}`,
      'Explain it to yourself only with what you noticed; you may be wrong. "No change" is a fine answer.',
    ].filter(Boolean).join('\n');
    const schema = '{"explanation": string (1-2 sentences, first person), "alternatives": [string], "beliefs": [{"statement": string, "confidence": 0..1, "evidence": [event ids from above], "replaces": string|null}], "theory": {"statement": string, "confidence": 0..1, "evidence": [event ids]} | null, "feeling": {"label": string, "toward": string|null} | null, "lesson": string|null, "noChange": boolean}';
    return { itemId: item.id, depth, register: reg, retrieved: { events: related, beliefs, goals, theories, decision: dec }, causes, alternatives, allowedEvidence: item.packet.allowed, prompt, schema };
  }

  /** Grounding (a light gate; the integration's §9.4 gate is the real one): every name-like word in a statement must
   *  be someone/something he perceived or knows. Name-like = capitalised and not an ordinary word he uses; a
   *  sentence-initial capital counts only when it doesn't look like an English word (suffix -s/-ed/-ing/-ly/…). */
  function grounded(statement, item, ctx) {
    const mind = mindOf(ctx);
    const known = new Set([...(item.packet?.names || []), ...Object.values(mind.rels || {}).map((r) => r?.name).filter(Boolean)].flatMap((n) => String(n).toLowerCase().split(/\s+/)));
    const id = mind.identity || {};
    const lexicon = new Set(words([item.register?.expected, item.register?.actual, ...(mind.beliefs || []), id.personality, id.background, ...(id.likes || []), ...(id.dislikes || []), ...(id.quirks || []), ...(mind.journals || [])].join(' ')));
    const toks = String(statement).split(/\s+/);
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i].replace(/[^A-Za-z'-]/g, '');
      if (!/^[A-Z][a-z]{2,}/.test(w)) continue;
      const lw = w.toLowerCase().replace(/'s$/, '');
      const initial = i === 0 || /[.!?:]$/.test(toks[i - 1]);
      if (known.has(lw) || lexicon.has(lw) || isStop(lw) || COMMON.has(lw)) continue;
      if (initial && /(s|ed|ing|ly|er|tion|ness|ment|ful|less|able)$/.test(lw)) continue;
      if (deps.people?.find && safe(() => deps.people.find(w))) continue;
      return false;
    }
    return true;
  }

  function apply(result, ctx) {
    if (!result) return null;
    const item = findItem(result.itemId);
    if (!item) return { ok: false, why: 'unknown item' };
    const t = num(ctx?.t, S.meta.lastT);
    const allowed = new Set(item.packet?.allowed || [item.eventId, item.outcomeEventId].filter(Boolean));
    const ev = (ids) => (Array.isArray(ids) ? ids.filter((x) => allowed.has(x)) : []);
    const changes = [], rejected = [], patches = [];
    for (const b of (Array.isArray(result.beliefs) ? result.beliefs : []).slice(0, 3)) {
      if (typeof b?.statement !== 'string') continue;   // a belief is a sentence, never undefined / an object
      const st = clip(b.statement, 140);
      if (!st || st.length < 6 || /^(undefined|null|none|n\/a)$/i.test(st)) continue;
      if (!grounded(st, item, ctx)) { rejected.push({ statement: st, why: 'names someone not in what he perceived' }); continue; }
      const evIds = ev(b.evidence);
      S.meta.bpSeq++;
      const p = { id: `bp${S.meta.bpSeq}`, op: b.replaces ? 'revise' : 'add', field: 'beliefs', statement: st, confidence: r3(clamp(num(b.confidence, 0.6))), evidence: evIds.length ? evIds : [item.eventId].filter(Boolean),
        replaces: b.replaces ? clip(b.replaces, 140) : null, archive: b.replaces ? { field: 'beliefs', value: clip(b.replaces, 140), t: r3(t) } : null, status: 'pending', t: r3(t), itemId: item.id };
      S.meta.proposals.push(p); patches.push(p); changes.push({ kind: 'belief', id: p.id });
    }
    if (S.meta.proposals.length > 200) for (const p of S.meta.proposals.splice(0, S.meta.proposals.length - 200)) archive({ kind: 'beliefProposal', p });
    const th = result.theory;
    if (th && th.statement) {
      const r = TH.proposeTheory(S.TH, { statement: th.statement, evidence: ev(th.evidence).length ? ev(th.evidence) : [item.outcomeEventId || item.eventId].filter(Boolean), confidence: th.confidence, source: 'reflection', t, isPerceived });
      if (r.ok) changes.push({ kind: 'theory', id: r.theory.id, note: r.why || 'new' }); else rejected.push({ theory: clip(th.statement, 100), why: r.why });
    }
    // affect: making sense of it settles the rumination; a named feeling colours it a little
    const settled = AF.settleConcern(S.A, item.outcomeEventId || item.eventId) || AF.settleConcern(S.A, item.eventId);
    S.A.a = clamp(S.A.a - 0.05);
    const fl = String(result.feeling?.label || '').toLowerCase();
    if (AF.LABELS.includes(fl)) {
      const pos = ['content', 'cheerful', 'proud', 'tender', 'hopeful', 'calm', 'nostalgic'].includes(fl);
      AF.impulse(S.A, { r: 0.3, g: pos ? 0.15 : -0.1, c: 0.7, tag: fl, type: 'reflection', irrev: 0, social: 0 }, { id: null, t, text: `thinking over: ${clip(item.register?.actual, 60)}`, x: 0, sensNeg: sensNeg(), sensPos: sensPos() });
      changes.push({ kind: 'feeling', label: fl });
    }
    if (settled) changes.push({ kind: 'affect', note: 'concern settled' });
    const explanation = clip(result.explanation || '', 240);
    const lesson = result.lesson ? clip(result.lesson, 140) : null;
    const dec = item.decisionId ? S.X.decisions.find((d) => d.decisionId === item.decisionId) : null;
    const rid = emit({ type: 'psyche:reflection', t, causes: [item.outcomeEventId, item.eventId, dec && EVENT_ID.test(dec.decisionId) ? dec.decisionId : null].filter(Boolean),
      effects: { itemId: item.id, depth: item.depthNow || item.depth, changes, rejected: rejected.length, source: result.source || 'llm', noChange: !!result.noChange || !changes.some((c) => c.kind === 'belief' || c.kind === 'theory') },
      perceived: true, text: explanation || `thought over: ${clip(item.register?.actual, 80)}`, line: `[mind] ${name()} thinks it over: “${clip(explanation || item.register?.actual || '', 160)}”${changes.length ? ` → ${changes.map((c) => c.kind).join(', ')}` : ' (no change)'}` });
    for (const p of patches) p.reflectionId = rid;
    const qi = S.X.queue.indexOf(item);
    if (qi >= 0) S.X.queue.splice(qi, 1);
    Object.assign(item, { status: 'done', doneT: r3(t), reflectionId: rid, explanation, lesson, changes, rejected, source: result.source || 'llm' });
    XP.keep(S.X, 'done', item);
    const day = dayOf(t);
    if (S.X.budgetDay.day !== day) S.X.budgetDay = { day, deep: 0, brief: 0 };
    S.X.budgetDay[(item.depthNow || item.depth) === 'deep' ? 'deep' : 'brief']++;
    return { ok: true, reflectionId: rid, patches, changes, rejected };
  }

  function fallback(itemOrId) {
    const item = findItem(itemOrId);
    if (!item) return null;
    const reg = item.register || {};
    const explanation = reg.expected
      ? `I'd counted on ${clip(reg.expected, 60)}, and ${clip(reg.actual, 70)}. ${reg.held ? 'So that holds.' : 'That one is worth remembering.'}`
      : `${clip(reg.actual, 90)}. I didn't see it coming.`;
    const tag = S.A.impulses.slice().reverse().find((i) => i.id === (item.outcomeEventId || item.eventId) && i.tag)?.tag || null;
    return { itemId: item.id, explanation, beliefs: [], theory: null, feeling: tag ? { label: tag } : null, lesson: null, noChange: true, source: 'fallback' };
  }

  // ------------------------------------------------------------------ the observer (full truth; he never sees it)
  function observer() {
    const t = S.meta.lastT;
    const env = last || envOf({ t });
    const tgt = AF.targetOf(S.A, t, env);
    return {
      name: NAME, t: r3(t), day: dayOf(t),
      affect: { now: mod.mood(), target: { v: r3(tgt.tv), a: r3(tgt.ta), parts: rParts(tgt.parts) }, setPoint: { now: r3(tgt.sp), trait: S.A.sp.trait, burnout: S.A.sp.burnout, shifts: S.A.sp.shifts },
        impulses: S.A.impulses.slice(-20), concerns: S.A.concerns, timeline: S.A.timeline.slice(-72), daily: S.A.daily.slice(-120) },
      drives: { now: DR.drivesView(S.D), repetitionSeries: S.D.repSeries.slice(-120), novel: S.D.novel.slice(-15),
        // the novelty share: [day, share, novel, seen] per day and per 7-day block (52 weeks); target band 10–20 %
        noveltySeries: (S.D.novSeries || []).slice(-364), noveltyWeekly: DR.noveltyWeekly(S.D, 52),
        noveltyToday: S.D.nd ? { day: S.D.nd.day, novel: S.D.nd.novel, seen: S.D.nd.seen.length, share: S.D.nd.seen.length ? r3(S.D.nd.novel / S.D.nd.seen.length) : null } : null,
        temperature: temperatureOf(psyCtx({ t })) },
      habits: HB.habitsView(S.H, { min: 0.05 }).slice(0, 40).map((h) => ({ key: h.key, beh: h.beh, cue: h.cue, A: h.A, reps: r3(h.n), k: h.k, days95: h.days95, first: h.first, lastDay: h.lastDay, misses: h.misses, broken: h.broken, marks: h.marks, curve: h.curve, seeded: h.seeded || null })),
      personality: { v: S.Pz.v, sd: CONFIG.personality.sd, seed: S.Pz.seed, drift: S.Pz.drift, yearUsed: S.Pz.yearUsed, totalSD: Object.fromEntries(PZ.TRAITS.map((tr) => [tr, r4((S.Pz.v[tr] - S.Pz.seed.v[tr]) / CONFIG.personality.sd)])) },
      prefs: { items: S.R.items, proposals: S.R.proposals, candidates: Object.values(S.R.cand).sort((a, b) => b.n - a.n).slice(0, 10) },
      beliefProposals: S.meta.proposals.slice(-30),
      beliefs: { weights: S.BW.W, labels: BW.THEME_LABEL, items: S.BW.items, fears: S.meta.fears || [], marks: S.BW.marks, decisions: S.BW.decisions, days: S.BW.days.slice(-60), metric: BW.metric(S.BW) },
      expectations: { pending: S.X.pending, resolved: S.X.resolved.slice(-40), decisions: S.X.decisions.slice(-20) },
      reflection: { queue: XP.dueQueue(S.X, t), done: S.X.done.slice(-40), perDay: S.X.perDay },
      theories: S.TH.list, theoryStats: Object.fromEntries(Object.entries(S.TH.stats).map(([k, s]) => [k, { n: s.all[0], mean: r3(s.all[1] / Math.max(1, s.all[0])), conds: Object.fromEntries(Object.entries(s.c).map(([c, v]) => [c, { n: v[0], mean: r3(v[1] / Math.max(1, v[0])) }])) }])),
      speech: { overused: SP.overused(S.SP, null, { t }), yo: S.SP.yo, style: mod.speechStyle(null, null) },
    };
  }

  return mod;
}

export default createPsyche;
