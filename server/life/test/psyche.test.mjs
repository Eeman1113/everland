// node server/life/test/psyche.test.mjs
// Psyche (System 1 inner life): unit checks, seeding from the real saved mind, and a 120-game-day simulation with
// synthetic event streams (routine weeks → illness + a broken promise → a kept promise + a finished book → a typhoon).
// Prints trajectories and numbers; asserts the invariants. No frameworks, no npm deps.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng } from '../core/rng.mjs';
import { createCalendar } from '../core/calendar.mjs';
import { createEvents } from '../core/events.mjs';
import { lifeStore } from '../core/store.mjs';
import { createPsyche, CONFIG, migrate } from '../psyche/index.mjs';
import { LABELS } from '../psyche/affect.mjs';
import { kFor } from '../psyche/habits.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/state.json';
const QUIET = process.argv.includes('--quiet');
let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) passes++; else { fails++; console.log(`  ✗ ${msg}`); } };
const say = (...a) => { if (!QUIET) console.log(...a); };
const TMPS = [];
const tmp = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `psyche-${tag}-`)); TMPS.push(d); return d; };
process.on('exit', () => { for (const d of TMPS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } } });
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

const realMind = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')).mind : null;
const FALLBACK_IDENTITY = {
  name: 'Takeshi Moriyama', age: 58, origin: 'Nagoya suburb',
  personality: 'He carries a quiet pride, often masking his fatigue with dry humor. Though reserved, he notices the small details others overlook.',
  background: 'Takeshi spent three decades in a corporate logistics firm in Nagoya, climbing the ladder until the relentless pace burned him out. After a year of recovery, he moved to Everland seeking a slower rhythm.',
  likes: ['spicy miso ramen', 'early morning walks along the Kawa river', 'classic jazz vinyls', 'hand‑rolled cigarettes'],
  dislikes: ['crowded trains', 'overly sweet desserts', 'being asked about his past'],
  quirks: ['always arranges napkins in a perfect triangle before serving', "taps his fingers twice on the counter before taking a customer's order"],
  speaking: "short sentences, dry-witted, occasional deadpan sarcasm, ends statements with a soft 'yo",
};
const FALLBACK_BELIEFS = ['Steady money steadies my mind, yo', 'Rest is discipline, not a reward, yo', 'Small rituals protect my peace, yo',
  "My rhythm matters more than others' expectations, yo", 'Quiet evenings restore me better than busy ones, yo', 'Rain on the roof is my favorite lullaby, yo'];

// ====================================================================== 1. the source has no Math.random
{
  const dir = path.join(HERE, '..', 'psyche');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mjs'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/.*$/gm, '');
    ok(!/Math\.random|Date\.now|new Date\(/.test(src), `${f}: no Math.random / wall clock`);
  }
}

// ====================================================================== 2. habit-rate distribution (Lally 2010)
{
  const rng = createRng('habit-k');
  const ds = [];
  for (let i = 0; i < 400; i++) ds.push(kFor(rng, `beh${i}`).days95);
  ds.sort((a, b) => a - b);
  const med = ds[200];
  say(`habit plateau days (95 % of asymptote): median ${med}, p5 ${ds[20]}, p95 ${ds[380]}, min ${ds[0]}, max ${ds[399]}`);
  ok(med >= 55 && med <= 78, `habit plateau median ≈ 66 (got ${med})`);
  ok(ds[0] >= 18 && ds[399] <= 254, 'habit plateau within 18–254');
}

// ====================================================================== 3. seeding from the real saved mind
{
  const dir = tmp('seed');
  const rng = createRng('everland'), calendar = createCalendar(), events = createEvents({ dir }), store = lifeStore(dir);
  const mind = realMind || { identity: FALLBACK_IDENTITY, beliefs: FALLBACK_BELIEFS, goals: [], born: 7.25, lastT: 32131.3, plan: { mood: 'calm', blocks: [] }, mem: [], rels: {} };
  const ps = createPsyche({ rng, events, store, calendar, mindView: () => mind });
  const t = mind.lastT ?? 32131.3;
  const ctx = { t, dt: 0, clock: calendar.at(t), weather: 'cloudy', activity: { kind: 'home', indoors: true }, needs: { hunger: 0.16, energy: 0.49, social: 0.76 }, body: {}, wallet: mind.wallet, mind };
  ps.load(null, ctx);
  ps.tick(ctx);
  const P = ps.personality(), m = ps.mood(), obs = ps.observe();
  say(`\nSEED from ${realMind ? 'the real state.json copy' : 'fallback identity'} (game day ${calendar.at(t).gameDay}, ${calendar.at(t).date}):`);
  say(`  Big Five  O ${P.O}  C ${P.C}  E ${P.E}  A ${P.A}  N ${P.N}`);
  for (const h of obs.personality.seed.hits) say(`    · ${h.rule}${h.match ? `  ["${h.match}"]` : ''}`);
  say(`  set point ${obs.affect.setPoint.now} (trait ${obs.affect.setPoint.trait}, burnout residual ${r3(obs.affect.setPoint.now - obs.affect.setPoint.trait)})  mood "${m.label}" v ${m.valence}`);
  say(`  drives ${JSON.stringify(ps.drives())}`);
  say(`  habits ${ps.habits(0.5).slice(0, 6).map((h) => `${h.beh}@${h.cue} A=${h.A}`).join(' · ')}`);
  say(`  card(plan): ${ps.promptCard(ctx, 'plan')}`);
  say(`  card(chat): ${ps.promptCard({ ...ctx, company: 'coworker' }, 'chat')}`);
  say(`  perception: ${JSON.stringify(ps.perception(ctx))}`);
  ok(P.E < 0.5 && P.C > 0.5, 'reserved → E < 0.5; meticulous/rituals → C > 0.5');
  ok(LABELS.includes(m.label), 'mood label in vocabulary');
  ok(['steady', 'calm', 'content'].includes(m.label), `seeded mood consistent with his log (steady/calm): ${m.label}`);
  const id = mind.identity;
  ok(JSON.stringify(obs.prefs.items.filter((i) => i.field === 'likes').map((i) => i.value)) === JSON.stringify(id.likes), 'seed keeps his likes exactly');
  ok(obs.prefs.items.every((i) => i.strength === 1 && i.status === 'active'), 'seed fades nothing');
  ok(ps.habitStrength('work', { ...ctx, clock: calendar.at(Math.floor(t / 24) * 24 + 6.5) }) >= 0 && ps.habits(0.95).some((h) => h.beh === 'work'), 'work is a fully formed habit');
  ok(ps.habits(0.9).some((h) => h.beh.startsWith('ritual:always arranges napkins')), 'napkin ritual seeded as a habit');
  ok(ps.promptCard(ctx, 'plan').length <= 400 && ps.promptCard(ctx, 'chat').length <= 400, 'cards ≤ 400 chars');
  ok(!/\d\.\d/.test(JSON.stringify(ps.perception(ctx).facts)), 'perception carries no numbers');
  ok(ps.proposals().length === 0, 'seed proposes no identity changes');
  ok(JSON.stringify(mind.beliefs) === JSON.stringify(realMind ? JSON.parse(fs.readFileSync(STATE, 'utf8')).mind.beliefs : FALLBACK_BELIEFS), 'mind untouched by seeding');
  // migrate idempotent, serialize round trip
  const ser = JSON.stringify(ps.serialize());
  ok(JSON.stringify(migrate(migrate(JSON.parse(ser)))) === JSON.stringify(migrate(JSON.parse(ser))), 'migrate is idempotent');
  const ps2 = createPsyche({ rng, events, store, calendar, mindView: () => mind });
  ps2.load(JSON.parse(ser), ctx);
  ok(JSON.stringify(ps2.serialize()) === ser, 'load(serialize()) round-trips');
}

// ====================================================================== 4. emotional inertia: negative carries overnight
{
  const dir = tmp('inertia');
  const calendar = createCalendar();
  const mk = () => { const p = createPsyche({ rng: createRng('i'), events: createEvents({ dir: tmp('i') }), calendar, mindView: () => ({ identity: FALLBACK_IDENTITY, beliefs: [], goals: [], born: 0 }) }); return p; };
  const run = (g) => {
    const p = mk();
    const t0 = 24 * 200 + 22;
    const base = { weather: 'cloudy', needs: { hunger: 0.3, energy: 0.7 }, body: {}, wallet: 1e6 };
    p.load(null, { ...base, t: t0 - 48 });
    for (let t = t0 - 48; t <= t0; t += 0.25) p.tick({ ...base, t, dt: 0.25, clock: calendar.at(t), activity: { kind: 'home', indoors: true } });
    const sp = p.mood().setPoint;
    p.onEvent({ id: `e201-${g > 0 ? 1 : 2}`, type: 'synthetic', t: t0, effects: { appraisal: { r: 1, g, c: 0.5, tag: null } }, text: 'x' }, { t: t0 });
    const v0 = p.mood().valence - sp;
    for (let t = t0 + 0.25; t <= t0 + 8; t += 0.25) p.tick({ ...base, t, dt: 0.25, clock: calendar.at(t), activity: { kind: 'sleep', indoors: true } });
    return { v0: r3(v0), v8: r3(p.mood().valence - sp) };
  };
  const ctl = run(0), p0 = run(0.7), n0 = run(-0.7);
  const pos = { v0: r3(p0.v0 - ctl.v0), v8: r3(p0.v8 - ctl.v8) }, neg = { v0: r3(n0.v0 - ctl.v0), v8: r3(n0.v8 - ctl.v8) };
  say(`\nINERTIA (same-size impulse at 22:00 vs a no-event control, then 8 h asleep): positive ${pos.v0} → ${pos.v8} (${Math.round(100 * pos.v8 / pos.v0)}% left by morning); negative ${neg.v0} → ${neg.v8} (${Math.round(100 * neg.v8 / neg.v0)}% left)`);
  ok(neg.v8 / neg.v0 > 3 * (pos.v8 / pos.v0), 'negative affect carries overnight much more than positive');
  void dir;
}

// The world's payday (truth of the sim world): the 25th, or the last business day before it.
function isPayday(calendar, g) {
  const c = calendar.day(g);
  let p = g - (c.dom - 25);
  while (calendar.day(p).isWeekend || calendar.day(p).isHoliday) p--;
  return p === g;
}

// ====================================================================== 5. the 120-day simulation
function simulate(seedStr, { verbose = false } = {}) {
  const dir = tmp('sim');
  const rng = createRng(seedStr), calendar = createCalendar();
  const lines = [];
  const events = createEvents({ dir, log: (l) => lines.push(l) });
  const store = lifeStore(dir);
  const identity = realMind?.identity || FALLBACK_IDENTITY;
  const goals = [{ text: 'Keep savings steady without overspending', status: 'active', progress: 80 }, { text: 'Plan takoyaki night with Takumi', status: 'active', progress: 30 }, { text: 'Finish reading Norwegian Wood', status: 'active', progress: 10 }];
  const rels = { 'p:takumi': { name: 'Takumi Endo', feeling: 2, talks: 30 }, n35: { name: 'Omar Takahashi', feeling: 1, talks: 120 }, n103: { name: 'Sota Yamamoto', feeling: 0, talks: 5 } };
  // his usual day (as in the real plan) and the places he uses: the seed treats them as familiar
  const blocks = [{ from: 5.83, do: 'home' }, { from: 6.5, do: 'eat:Izakaya Tsuki' }, { from: 7, do: 'work' }, { from: 16, do: 'eat:Izakaya Tsuki' }, { from: 17.4, do: 'bench' }, { from: 19, do: 'eat:Ramen Hoshi' }, { from: 23, do: 'sleep' }];
  const places = Object.fromEntries(['work', 'home', 'sleep', 'bench', 'river', 'eat:Ramen Hoshi', 'eat:Izakaya Tsuki', 'eat:Pan-ya Mugi', 'cafe:Kissa Komorebi'].map((k) => [k, { id: k }]));
  const mind = { identity, beliefs: realMind?.beliefs || FALLBACK_BELIEFS, goals, rels, born: 7.25, wallet: 1380000, plan: { mood: 'steady', blocks }, places, mem: [] };
  const ps = createPsyche({ rng, events, store, calendar, mindView: () => mind });
  const D0 = calendar.gameDayOf('2027-06-01');
  const T0 = (D0 - 1) * 24 + 5;
  const DAYS = 120;
  const wrng = createRng(seedStr + '/world');
  const weatherOf = (day) => {
    if (day - D0 === 100 || day - D0 === 101) return 'typhoon';
    const u = wrng.u('weather', day);
    return u < 0.12 ? 'heavyRain' : u < 0.34 ? 'rain' : u < 0.7 ? 'cloudy' : 'sunny';
  };
  const body = { pain: 0, sleepDebt: 0.5, illness: 0 };
  let activity = { kind: 'home', indoors: true, place: 'home' };
  const ctxAt = (t, dt) => ({ t, dt, clock: calendar.at(t), weather: { state: weatherOf(Math.floor(t / 24) + 1) }, activity, needs: { hunger: 0.35, energy: Math.max(0.15, 1 - Math.max(0, calendar.at(t).hour - 6) / 22), social: 0.5 }, body: { ...body }, wallet: mind.wallet, mind });
  const fire = (spec, t) => { const id = events.emit({ t, ...spec }); ps.onEvent(events.get(id), ctxAt(t, 0)); return id; };
  ps.load(null, ctxAt(T0, 0));
  const SAY = ['Double tap for the first order, yo.', 'Rain again. The broth likes it, yo.', 'Steady mind, steady money, yo.', 'Morning. Same as always, yo.',
    'Napkins first. Then the world.', 'Another bowl, another day.', 'Busy one today, huh.', 'Quiet evenings restore me better than busy ones.', 'You eating, or just watching?', 'Same as always, yo.'];
  const stats = { daily: [], reflections: [], queue: [], tickMs: 0, ticks: 0, labels: {}, decisions: 0, llmReflections: 0, fallbacks: 0 };
  let promiseExp = null;
  for (let d = 0; d < DAYS; d++) {
    const day = D0 + d, dayT = (day - 1) * 24, ws = weatherOf(day), clock = calendar.at(dayT + 12);
    const sick = d >= 40 && d <= 45, typhoon = ws === 'typhoon';
    const workday = ![0, 3].includes(clock.dow) && !sick && !typhoon;
    const sched = [];   // [hour, fn]
    const act = (h, kind, place, extra = {}) => sched.push([h, (t) => { activity = { kind, place, indoors: ['home', 'work', 'eat', 'cafe', 'read', 'visit', 'sleep'].includes(kind) }; fire({ type: 'activityStart', place, effects: { kind, id: extra.id || (kind === 'work' || kind === 'home' || kind === 'sleep' ? kind : `${kind}:${place}`) }, text: `${kind} — ${place}` }, t); }]);
    const endAct = (h, kind, extra = {}) => sched.push([h, (t) => fire({ type: 'activityEnd', effects: { kind, ...extra }, text: `finished: ${kind}` }, t)]);
    const chat = (h, who, nLines) => sched.push([h, (t) => {
      fire({ type: 'chatStart', actors: [who], effects: { with: who, name: who }, text: `started talking with ${who}` }, t);
      for (let i = 0; i < nLines; i++) {
        const line = SAY[Math.floor(rng.u('say', day, h, i) * SAY.length)];
        fire({ type: 'said', effects: { who: 'me', name: identity.name, text: line }, text: line }, t + 0.02 * (2 * i + 1));
        fire({ type: 'said', effects: { who: who, name: who, text: 'Sure, thanks.' }, text: 'Sure, thanks.' }, t + 0.02 * (2 * i + 2));
      }
      fire({ type: 'chatEnd', actors: [who], effects: { with: who, name: who }, text: `stopped talking with ${who}` }, t + 0.25);
    }]);
    if (d === 40) sched.push([7, (t) => { body.illness = 0.55; body.pain = 0.3; body.sleepDebt = 2.5; fire({ type: 'illness', effects: { severity: 0.6, kind: 'cold' }, causes: [{ cond: 'exposure', value: 0.7 }, { cond: 'sleepDebt', value: 2.5 }], text: 'came down with a feverish cold' }, t); }]);
    if (d === 46) sched.push([9, (t) => { body.illness = 0; body.pain = 0; body.sleepDebt = 0.8; fire({ type: 'recovered', text: 'the fever is gone' }, t); }]);
    if (workday) {
      act(6.4, 'eat', 'Izakaya Tsuki'); act(7, 'work', 'Ramen Hoshi');
      chat(10.5, 'Omar Takahashi', 2); chat(13.3, 'Sota Yamamoto', 1);
      const cust = 40 + (isPayday(calendar, day) ? 18 : 0) - (ws === 'heavyRain' ? 6 : 0) + Math.round(rng.normal(0, 5, 'cust', day));
      endAct(16, 'work', { customers: cust });
      act(16.2, 'eat', 'Izakaya Tsuki'); act(17.4, 'bench', 'Sakura Linear Park'); act(19, 'eat', 'Ramen Hoshi'); act(20.4, 'home', 'home');
    } else if (!sick && !typhoon) {
      act(8.5, 'home', 'home');
      const delay = Math.max(0, Math.round(2 + (ws === 'heavyRain' ? 9 : ws === 'rain' ? 2 : 0) + rng.normal(0, 1.5, 'tram', day)));
      sched.push([9.6, (t) => {
        // the integration's expectation, informed by his own theory when he has one
        const pr = ps.predict('tram:late', ctxAt(t, 0));
        const thinksLate = pr?.theoryId && pr.dir > 0;
        ps.expect({ about: 'the tram', prediction: { type: 'boarded', field: 'delayMin', op: '<=', value: thinksLate ? Math.round(pr.expected) + 2 : 3, tol: 2 }, confidence: thinksLate ? 0.75 : 0.7, due: t + 0.5, stake: 0.3, valence: 0.4, theoryId: thinksLate ? pr.theoryId : null, text: thinksLate ? 'the tram will be late in this rain' : 'the tram will be on time' });
        fire({ type: 'boarded', effects: { vehicle: 'tram', delayMin: delay, waitMin: delay + 3 }, text: `boarded the tram (${delay} min late)` }, t + 0.1);
      }]);
      if (d === 89) act(10.2, 'visit', 'Island History Museum'); else act(10.2, 'river', 'Kawa river');
      act(12, 'eat', 'Pan-ya Mugi'); act(14, 'cafe', 'Kissa Komorebi'); chat(14.5, 'Takumi Endo', 3); act(18, 'eat', 'Ramen Hoshi'); act(20, 'home', 'home');
    } else {
      act(9, 'home', 'home');
      if (typhoon && d === 100) sched.push([6, (t) => fire({ type: 'typhoon', effects: { severity: 0.8, name: 'Typhoon No. 14' }, text: 'a typhoon is coming through; the shop stays shut' }, t)]);
    }
    // the new habit being formed: reading before bed, from day 20 (missed on some days)
    if (d >= 20 && !(d % 9 === 0)) act(21.2, 'read', 'home', { id: 'read:Norwegian Wood' });
    // promises
    if (d === 45) sched.push([18, (t) => { fire({ type: 'commitmentMade', actors: ['Takumi Endo'], effects: { who: 'Takumi Endo', what: 'takoyaki night', when: 'in two days 19:00' }, text: 'agreed with Takumi on takoyaki night in two days at 19:00' }, t);
      promiseExp = ps.expect({ about: 'Takumi at takoyaki night', prediction: { type: 'chatStart', actor: 'Takumi', from: t + 48.8 }, confidence: 0.85, due: t + 49.5, stake: 0.8, valence: 0.8, decisionId: 'dec-takoyaki-1', text: 'Takumi will come to takoyaki night' });
      ps.noteDecision({ decisionId: 'dec-takoyaki-1', chosen: { id: 'plan:takoyaki', label: 'takoyaki with Takumi' }, options: [{ id: 'plan:takoyaki', label: 'takoyaki with Takumi' }, { id: 'home', label: 'a quiet evening at home' }, { id: 'confirm', label: 'call Takumi to confirm first' }], reason: 'he said yes' }); }]);
    if (d === 47) sched.push([19.8, (t) => fire({ type: 'commitmentMissed', actors: ['Takumi Endo'], effects: { by: 'Takumi Endo', what: 'takoyaki night' }, text: 'Takumi never showed up for takoyaki night' }, t)]);
    if (d === 58) sched.push([18, (t) => { fire({ type: 'commitmentMade', actors: ['Takumi Endo'], effects: { who: 'Takumi Endo', what: 'takoyaki night' }, text: 'Takumi asked to make up for it: takoyaki in two days' }, t);
      ps.expect({ about: 'Takumi at takoyaki night', prediction: { type: 'chatStart', actor: 'Takumi', from: t + 48.8 }, confidence: 0.5, due: t + 49.5, stake: 0.8, valence: 0.8, text: 'Takumi will come this time (maybe)' }); }]);
    if (d === 60) { chat(19.1, 'Takumi Endo', 4); sched.push([21, (t) => fire({ type: 'commitmentKept', actors: ['Takumi Endo'], effects: { by: 'Takumi Endo', what: 'takoyaki night' }, text: 'takoyaki night with Takumi, finally — he brought his own grill' }, t)]); }
    if (d === 62) sched.push([22, (t) => { goals[2].progress = 100; fire({ type: 'bookFinished', effects: { title: 'Norwegian Wood' }, text: 'finished Norwegian Wood, properly this time' }, t); }]);
    act(23, 'sleep', 'home', { id: 'sleep' });
    // nightly reflection by the "integration": deep items within budget get an LLM-shaped result, others the fallback
    sched.push([22.6, (t) => {
      const q = ps.reflectionDue(ctxAt(t, 0));
      stats.queue.push(q.length);
      for (const it of q.slice(0, 4)) {
        const pk = ps.reflectionPacket(it.id, ctxAt(t, 0));
        if (it.depthNow === 'deep') {
          stats.llmReflections++;
          const res = { itemId: it.id, explanation: `${pk.register.actual}. ${pk.causes.length ? `Probably because ${pk.causes[0].text}.` : 'I can\'t say why.'}`,
            beliefs: it.register.held === false && /Takumi/.test(it.register.expected || '') ? [{ statement: 'Plans with Takumi need a confirmation the same day', confidence: 0.6, evidence: pk.allowedEvidence.slice(0, 2) }, { statement: 'Hiroshi from the harbour never keeps his word', confidence: 0.9, evidence: ['e1-1'] }] : [],
            theory: /tram/.test(it.about || '') ? { statement: 'the tram runs late when it rains heavily', confidence: 0.6, evidence: pk.allowedEvidence.slice(0, 3) } : null,
            feeling: { label: it.register.held === false ? 'sad' : 'calm' }, lesson: it.register.held === false ? 'Confirm plans on the day.' : null };
          const r = ps.applyReflection(res, ctxAt(t, 0));
          stats.reflections.push({ day: d, item: it.id, about: it.about, salience: it.salience, changes: r.changes.map((c) => c.kind), rejected: r.rejected.length });
        } else { stats.fallbacks++; ps.applyReflection(ps.fallbackReflection(it.id), ctxAt(t, 0)); }
      }
    }]);
    sched.sort((a, b) => a[0] - b[0]);
    let si = 0;
    for (let h = 0; h < 24; h += 0.25) {
      const t = dayT + h;
      if (t < T0) continue;
      while (si < sched.length && sched[si][0] <= h) { sched[si][1](dayT + sched[si][0]); si++; }
      if (h >= 23 || h < 5.5) activity = { kind: 'sleep', indoors: true, place: 'home' };
      const c = ctxAt(t, 0.25);
      const s0 = performance.now();
      ps.tick(c);
      stats.tickMs += performance.now() - s0; stats.ticks++;
      if ([8, 12, 15, 18, 21].includes(h)) { const m = ps.mood(); stats.labels[m.label] = (stats.labels[m.label] || 0) + 1; }
      // System-1 decision sample (no LLM): what would he pick at 17:30 among legal options?
      if (h === 17.5 && workday) {
        const opts = [{ id: 'bench', kind: 'bench', label: 'Sit on a bench' }, { id: 'home', kind: 'home', label: 'Go home' }, { id: 'cafe:Kissa Komorebi', kind: 'cafe', label: 'Kissa Komorebi', cost: 600 },
          { id: 'visit:Island History Museum', kind: 'visit', label: 'Island History Museum', place: 'Island History Museum' }, { id: 'river', kind: 'river', label: 'Walk along the Kawa river' }];
        const ch = ps.choose(opts, c, { key: 'evening' });
        const nt = ps.needsThought(opts, c);
        if (nt.warranted) stats.decisions++;
        if (d % 20 === 0) stats.choices = [...(stats.choices || []), `d${d}: ${ch.option.id}${ch.habitual ? ' (habit)' : ''} [${(ch.why || []).join(',')}]${nt.warranted ? ` think:${nt.reasons[0]}` : ''}`];
      }
    }
    const o = ps.drives();
    stats.daily.push({ d, day, ws, label: ps.mood().label, boredom: o.boredom, social: o.social, rep: o.repetition, stress: ps.stress() });
  }
  const obs = ps.observe();
  return { ps, obs, stats, dir, lines, D0, promiseExp, ser: JSON.stringify(ps.serialize()), eventsFile: fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8') };
}

{
  const A = simulate('sim-seed-1');
  const B = simulate('sim-seed-1');
  ok(A.eventsFile === B.eventsFile, 'determinism: byte-identical events.jsonl across two runs');
  ok(A.ser === B.ser, 'determinism: identical serialized state across two runs');
  ok(A.lines.join('\n') === B.lines.join('\n'), 'determinism: identical log lines');
  const { obs, stats, D0 } = A;
  const daily = obs.affect.daily;   // [day, vMean, aMean, sp, label, stress, vMin, vMax]
  const byD = new Map(daily.map((r) => [r[0] - D0, r]));
  const preBase = [...Array(20).keys()].map((i) => byD.get(15 + i)[1]).reduce((s, x) => s + x, 0) / 20;
  say('\nAFFECT TRAJECTORY (daily mean valence, set point, dominant label, boredom, social need, stress):');
  say('  day  date        weather    vMean    sp     label       bored  social stress');
  for (const s of stats.daily) {
    const r = byD.get(s.d);
    if (!r) continue;
    if (s.d % 5 !== 0 && ![39, 40, 41, 43, 46, 47, 48, 50, 55, 60, 61, 62, 63, 90, 91, 100, 101, 102, 104].includes(s.d)) continue;
    say(`  ${String(s.d).padStart(3)}  ${createCalendar().dateOf(s.day)}  ${s.ws.padEnd(9)} ${String(r[1]).padStart(6)}  ${String(r[3]).padStart(6)}  ${String(r[4]).padEnd(10)}  ${String(s.boredom).padEnd(5)}  ${String(s.social).padEnd(5)}  ${s.stress}`);
  }
  // recovery to set point
  // recovery: daily mean back within 0.04 of his routine baseline (days 15–34)
  const recover = (from) => { for (let d = from; d < 120; d++) { const r = byD.get(d); if (r && Math.abs(r[1] - preBase) < 0.04) return d - from; } return null; };
  const minAfter = (a, b) => Math.min(...[...Array(b - a).keys()].map((i) => byD.get(a + i)?.[1] ?? 9));
  say(`\n  routine weeks (days 15–34) mean valence ${r3(preBase)} vs set point ${byD.get(25)[3]} (the gap: standing boredom and loneliness pulling the target down)`);
  say(`  setback: illness day 40, broken promise day 47 → low ${r3(minAfter(40, 50))}; back within 0.04 of his routine baseline ${recover(48)} days after day 48`);
  say(`  joy: kept promise day 60 (${byD.get(60)[1]}), finished book day 62 (${byD.get(62)[1]}) → peak ${r3(Math.max(...[60, 61, 62, 63].map((d) => byD.get(d)[7])))}; back to baseline ${recover(63)} days after day 63`);
  say(`  typhoon day 100–101: ${byD.get(100)[1]} / ${byD.get(101)[1]} (stress ${byD.get(100)[5]}); back ${recover(102)} days after day 102`);
  const nLab = Object.values(stats.labels).reduce((s, x) => s + x, 0);
  say(`  labels (08/12/15/18/21 h samples) over 120 days: ${Object.entries(stats.labels).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${Math.round(100 * v / nLab)}%`).join(', ')}  (his log: steady 52%, calm 29%)`);
  ok(minAfter(40, 50) < preBase - 0.1, 'setback lowers affect clearly below his routine baseline');
  ok(recover(48) !== null && recover(48) <= 25, 'recovers to set point after the setback');
  ok(Math.max(...[60, 61, 62, 63].map((d) => byD.get(d)[7])) > preBase + 0.15, 'joy lifts affect above his routine baseline');
  ok(Object.keys(stats.labels).length >= 4, 'affect labels vary (no 81% "steady/calm" monoculture)');
  const boredom = stats.daily.map((s) => s.boredom);
  say(`  boredom: day 0 ${boredom[0]}, day 30 ${boredom[30]}, day 88 ${boredom[88]}, day 89 (a first visit to the museum) ${boredom[89]}, day 92 ${boredom[92]}; repetition index day 30 ${stats.daily[30].rep}`);
  ok(boredom[89] < boredom[88] - 0.1, 'a novel experience relieves boredom');

  say('\nHABITS:');
  const rd = obs.habits.find((h) => h.beh === 'read:Norwegian Wood' && h.key.startsWith('T:'));
  if (rd) say(`  reading before bed (from day 20, skipped every 9th day): k=${rd.k} (95 % plateau ≈ ${rd.days95} reps); marks ${rd.marks.map(([m, d]) => `A≥${m} on day ${d - D0} (${d - D0 - 20} days in)`).join(', ') || 'none yet'}; now A=${rd.A}, misses ${rd.misses}`);
  say(`  curve: ${rd ? rd.curve.map(([d, a]) => `${d - D0}:${a}`).join(' ') : '—'}`);
  ok(rd && rd.A > 0.3, 'a new habit forms over ~100 days');
  ok(rd && !rd.marks.some(([m, d]) => m >= 0.8 && d - D0 - 20 < 15), 'no instant habits (≥0.8 takes weeks)');
  for (const h of obs.habits.slice(0, 8)) say(`  ${h.beh.padEnd(40)} ${h.cue.padEnd(18)} A=${h.A} reps=${h.reps}${h.seeded ? ' (seeded)' : ''}`);
  say(`  System-1 evening choices: ${(stats.choices || []).join(' | ')}`);
  say(`  LLM decisions warranted at the 17:30 sample: ${stats.decisions} of ${stats.daily.filter((s) => ![0, 3].includes(createCalendar().day(s.day).dow)).length} workdays`);

  say('\nPERSONALITY DRIFT:');
  say(`  seed ${JSON.stringify(obs.personality.seed.v)}`);
  say(`  now  ${JSON.stringify(obs.personality.v)}  total change in SD ${JSON.stringify(obs.personality.totalSD)}`);
  for (const dr of obs.personality.drift) say(`  · day ${dr.day - D0}: ${dr.trait} ${dr.delta >= 0 ? '+' : ''}${dr.delta} (${dr.deltaSD} SD) — ${dr.reason}; evidence ${JSON.stringify(dr.evidence.slice(0, 3))}`);
  const maxSD = Math.max(...Object.values(obs.personality.totalSD).map(Math.abs));
  ok(maxSD <= CONFIG.personality.capSDPerYear + 1e-6, `drift ≤ 0.01 SD within the (part-)year (max ${maxSD})`);
  ok(obs.personality.drift.every((d) => d.evidence.length > 0), 'every drift event carries evidence');

  say('\nREFLECTION:');
  const pd = Object.entries(obs.reflection.perDay).map(([, v]) => v);
  const mean = (k) => r2(pd.reduce((s, v) => s + v[k], 0) / Math.max(1, pd.length));
  say(`  per day: candidates ${mean('candidates')}, queued ${mean('queued')} (deep ${mean('deep')}, brief ${mean('brief')}); max queued in a day ${Math.max(...pd.map((v) => v.queued))}; queue length at 22:36 mean ${r2(stats.queue.reduce((s, x) => s + x, 0) / stats.queue.length)}, max ${Math.max(...stats.queue)}`);
  say(`  LLM-depth reflections ${stats.llmReflections} (${r2(stats.llmReflections / 120)}/day), fallback/brief ${stats.fallbacks}`);
  for (const r of stats.reflections.slice(0, 12)) say(`  · day ${r.day}: ${r.about} (salience ${r.salience}) → ${r.changes.join(', ') || 'no change'}${r.rejected ? ` · ${r.rejected} rejected` : ''}`);
  ok(stats.llmReflections / 120 <= CONFIG.reflection.maxDeepPerDay, 'deep reflections within budget');
  const takoyaki = stats.reflections.find((r) => /Takumi/.test(r.about || ''));
  ok(!!takoyaki, 'the broken promise reached deep reflection');
  ok(takoyaki && takoyaki.rejected >= 1, 'an invented person in a reflection is rejected (grounding)');
  const bp = obs.beliefProposals.find((p) => /Takumi/.test(p.statement));
  ok(bp && bp.reflectionId && bp.evidence.length, 'belief patch traceable: event → reflection → belief (with evidence)');
  const chainEv = bp ? A.ps.observe().reflection.done.find((x) => x.reflectionId === bp.reflectionId) : null;
  say(`  chain: ${chainEv ? `${chainEv.outcomeEventId || chainEv.eventId} → ${chainEv.reflectionId} → ${bp.id} "${bp.statement}"` : '—'}`);

  say('\nTHEORIES:');
  for (const th of obs.theories) say(`  · [${th.status}] "${th.statement}" conf ${th.confidence} (${th.s} for / ${th.c} against, ${th.source}, formed day ${Math.floor(th.createdT / 24) + 1 - D0})${th.stats?.muC !== undefined ? ` μ ${th.stats.muC} vs ${th.stats.muN}` : ''}`);
  ok(obs.theories.some((x) => x.key === 'tram:late' && x.cond === 'heavyRain' && x.dir > 0), 'theory formed: the tram runs late in heavy rain');
  ok(obs.theories.some((x) => x.key === 'shop:busy' && x.cond === 'payday' && x.dir > 0), 'theory formed: the shop gets busy on paydays');
  ok(!obs.theories.some((x) => x.cond && x.cond.startsWith('dow:') && x.key === 'tram:late'), 'no spurious weekday theory about trams');

  say('\nSPEECH:');
  const ou = A.ps.overused();
  say(`  overused phrases: ${ou.phrases.slice(0, 5).map((p) => `"${p.p}"×${p.n}`).join(', ')}`);
  say(`  banned openers: ${ou.banned.slice(0, 5).join(' | ')}; protected: ${ou.protected.join(', ')}`);
  say(`  yo: ${JSON.stringify(obs.speech.yo)}; style now ${JSON.stringify(obs.speech.style)}; with a customer ${JSON.stringify(A.ps.speechStyle(null, 'customer'))}; with a friend ${JSON.stringify(A.ps.speechStyle(null, 'friend'))}`);
  say(`  hints: ${JSON.stringify(A.ps.noveltyHints(null, { purpose: 'plan', options: [{ id: 'visit:Lighthouse', kind: 'visit', label: 'the old lighthouse', place: 'Lighthouse' }] }))}`);
  ok(!ou.phrases.some((p) => /\byo\b/.test(p.p)), '"yo" is never listed as overused');
  ok(ou.phrases.length > 0, 'overused phrases detected');

  const size = Buffer.byteLength(A.ser);
  const st = JSON.parse(A.ser);
  say(`\nSTATE SIZE by part (KB): ${Object.entries(st).map(([k, v]) => `${k} ${r2(Buffer.byteLength(JSON.stringify(v)) / 1024)}`).join(', ')}; D: ${Object.entries(st.D).map(([k, v]) => `${k} ${r2(Buffer.byteLength(JSON.stringify(v)) / 1024)}`).filter((x) => !/ 0(\.0\d)?$/.test(x)).join(', ')}; A: ${Object.entries(st.A).map(([k, v]) => `${k} ${r2(Buffer.byteLength(JSON.stringify(v)) / 1024)}`).filter((x) => !/ 0(\.0\d)?$/.test(x)).join(', ')}`);
  const tickMs = stats.tickMs / stats.ticks;
  say(`\nCOST: state ${Math.round(size / 1024)} KB; tick ${r3(tickMs)} ms avg over ${stats.ticks} ticks; events ${A.eventsFile.split('\n').length - 1}; log lines ${A.lines.length}`);
  ok(size < 200 * 1024, 'state ≤ 200 KB');
  ok(tickMs < 2, 'tick < 2 ms');
  say(`  [mind] lines sample:\n    ${A.lines.filter((l) => l.startsWith('[mind]')).slice(0, 10).join('\n    ')}`);
  ok(A.lines.every((l) => /^\[(mind|body|health|home|money|people|memory|world)\]|^· /.test(l)), 'log lines use contract prefixes');
}

// ====================================================================== 6. likes fade by evidence (no jazz for months)
{
  const calendar = createCalendar(), events = createEvents({ dir: tmp('prefs') });
  const mind = { identity: FALLBACK_IDENTITY, beliefs: FALLBACK_BELIEFS, goals: [], born: 0, rels: {} };
  const ps = createPsyche({ rng: createRng('p'), events, calendar, mindView: () => mind });
  const t0 = 24 * 400;
  ps.load(null, { t: t0 });
  let firstProposal = null;
  for (let d = 0; d < 230; d++) {
    for (let h = 0; h < 24; h += 2) ps.tick({ t: t0 + d * 24 + h, dt: 2, weather: 'cloudy', activity: { kind: h < 6 ? 'sleep' : 'home', indoors: true }, needs: {}, body: {} });
    if (d >= 100) for (let k = 0; k < 3; k++) {
      const tt = t0 + d * 24 + 10 + k * 2;
      for (const [ty, extra] of [['chatStart', {}], ['said', { who: 'me', name: 'Takeshi Moriyama', text: 'Good to see you, thanks for coming by.' }], ['chatEnd', {}]]) {
        const id = events.emit({ type: ty, t: tt + (ty === 'chatEnd' ? 0.3 : ty === 'said' ? 0.1 : 0), actors: ['Omar Takahashi'], effects: { with: 'Omar Takahashi', name: extra.name || 'Omar Takahashi', ...extra }, text: extra.text || `${ty} Omar Takahashi` });
        ps.onEvent(events.get(id), { t: tt });
      }
    }
    if (d % 2 === 0) { const id = events.emit({ type: 'activityStart', t: t0 + d * 24 + 19, effects: { kind: 'eat', id: 'eat:Ramen Hoshi' }, place: 'Ramen Hoshi', text: 'eat — spicy miso ramen at Ramen Hoshi' }); ps.onEvent(events.get(id), { t: t0 + d * 24 + 19 }); }
    if (!firstProposal && ps.proposals().length) firstProposal = { d, p: ps.proposals() };
  }
  const props = ps.proposals();
  const jazz = props.find((p) => /jazz/.test(p.value));
  say(`\nPREFS after 230 days without jazz or cigarettes (ramen every other day): first proposal on day ${firstProposal?.d}: ${props.map((p) => `${p.op} ${p.field} "${p.value}" → ${p.to} (${p.reason})`).join(' | ')}`);
  ok(jazz && jazz.op === 'move' && jazz.to === 'formerLikes' && jazz.archive?.value === jazz.value, 'jazz like proposed to fade into formerLikes, previous value archived');
  ok(!props.some((p) => /ramen/.test(p.value)), 'a like he keeps living (ramen) does not fade');
  const dr = ps.observe().personality;
  say(`DRIFT after 130 days of three warm chats a day (from day 100): ${dr.drift.map((x) => `day ${x.day - 400}: ${x.trait} ${x.delta >= 0 ? '+' : ''}${x.delta} (${x.deltaSD} SD; ${x.reason}; evidence ${x.evidence.length})`).join(' | ') || 'none'}; total SD ${JSON.stringify(dr.totalSD)}`);
  ok(dr.drift.some((x) => x.trait === 'E' && x.delta > 0), 'sustained sociability drifts extraversion up');
  ok(dr.drift.every((x) => x.evidence.length > 0 && Math.abs(x.deltaSD) <= 0.01 + 1e-9), 'drift events are tiny and carry evidence');
  ok(Object.values(dr.yearUsed).every((y) => Object.values(y).every((v) => v <= CONFIG.personality.capSDPerYear * CONFIG.personality.sd + 1e-9)), 'drift ≤ 0.01 SD per game year per trait');
  ok(jazz && ps.ackProposal(jazz.id, true) && ps.observe().prefs.items.some((i) => /jazz/.test(i.value) && i.status === 'archived'), 'applied fade archives the like (never deleted)');
}

// ====================================================================== 7. hidden rules in the reflection packet
{
  const dir = tmp('hidden');
  const calendar = createCalendar(), events = createEvents({ dir });
  const ps = createPsyche({ rng: createRng('h'), events, calendar, mindView: () => ({ identity: FALLBACK_IDENTITY, beliefs: FALLBACK_BELIEFS, goals: [], born: 0, rels: {} }) });
  const t = 24 * 300 + 9;
  ps.load(null, { t });
  const hidden = events.emit({ type: 'exposure', t: t - 30, perceived: false, effects: { source: 'customer', infectiousness: 0.8 }, text: 'a customer coughing (infectious)' });
  const seen = events.emit({ type: 'wetCommute', t: t - 28, perceived: true, text: 'got soaked on the way home' });
  const ill = events.emit({ type: 'illness', t, causes: [hidden, seen, { cond: 'sleepDebt', value: 3 }, { cond: 'immunity', value: 0.2 }], effects: { severity: 0.7 }, text: 'came down with a fever' });
  ps.onEvent(events.get(ill), { t });
  const q = ps.reflectionDue({ t });
  ok(q.length >= 1, 'an unexpected illness queues a reflection');
  const pk = ps.reflectionPacket(q[0].id, { t });
  const txt = JSON.stringify(pk.causes) + pk.prompt;
  say(`\nHIDDEN RULES packet causes: ${JSON.stringify(pk.causes.map((c) => c.text))}`);
  ok(/soaked/.test(txt) && /short on sleep/.test(txt), 'perceived causes reach the packet');
  ok(!/infectious|coughing|immunity/.test(txt), 'hidden causes never reach the packet');
  ok(ps.observe().reflection.queue.find((x) => x.id === q[0].id) && JSON.stringify(ps.observe()).includes('immunity'), 'observer still sees the hidden causes');
  say(`  packet prompt:\n    ${pk.prompt.split('\n').join('\n    ')}`);
  ps.resolve(events.recent({ limit: 50 }), { t });
  const before = JSON.stringify(ps.serialize());
  ps.resolve(events.recent({ limit: 50 }), { t });
  ok(JSON.stringify(ps.serialize()) === before, 'resolve(eventStream) is idempotent per event id');
  const r = ps.proposeTheory({ statement: 'I get sick when I get soaked', evidence: [seen, hidden] });
  ok(r.ok && r.theory.status === 'hunch' && !r.theory.support.includes(hidden), 'LLM theory keeps only perceived evidence; untested → hunch');
  ok(!ps.proposeTheory({ statement: 'Customers are infectious in winter', evidence: [hidden] }).ok, 'a theory resting only on hidden evidence is rejected');
}

// ====================================================================== 8. his ordinary day reads as his ordinary self (integration calibration)
// The host passes the body module's snapshot: chronic lower-back/shoulder ache (pain ≈ 0.15–0.2), ~6 h work nights
// (sleep debt 2–6 h), hunger = 1 − satiety (high between meals), winter daylight; other people's colds arrive as
// events with their own actors, some unperceived. None of that is a setback for him.
{
  const calendar = createCalendar(), events = createEvents({ dir: tmp('ordinary') });
  const mind = realMind || { identity: FALLBACK_IDENTITY, beliefs: FALLBACK_BELIEFS, goals: [], born: 7.25, rels: {} };
  const ps = createPsyche({ rng: createRng('o'), events, calendar, mindView: () => mind });
  const t0 = (calendar.gameDayOf('2026-12-10') - 1) * 24;
  ps.load(null, { t: t0 });
  const labels = {}; let vs = 0, n = 0, stressSum = 0;
  for (let d = 0; d < 21; d++) {
    for (let h = 0; h < 24; h += 0.5) {
      const t = t0 + d * 24 + h, work = ![0, 3].includes(calendar.at(t).dow);
      const asleep = h < 5.8 || h >= 23;
      const sinceMeal = Math.min(...[6.5, 12, 19].map((m) => (h >= m ? h - m : 99)));
      const body = { pain: 0.15 + 0.05 * Math.sin(d), sleepDebt: work ? 4 + (d % 3) : 2.5, hunger: clamp01(0.1 + 0.2 * Math.min(sinceMeal, 5)), energy: asleep ? 0.6 : 0.85 - 0.03 * Math.max(0, h - 7), illness: 0 };
      ps.tick({ t, dt: 0.5, clock: calendar.at(t), weather: { state: d % 4 === 0 ? 'rain' : 'cloudy', temp: 8 }, activity: { kind: asleep ? 'sleep' : work && h >= 7 && h < 16 ? 'work' : 'home', indoors: true }, needs: { social: 0.4 }, body, mind });
      if (h === 13 || h === 19.5) {
        const id = events.emit({ type: 'sick', t, actors: [`n${80 + d}`], perceived: 'partial', effects: { person: `n${80 + d}`, illness: 'cold', severity: 0.4 }, text: `Someone at the market came down with a cold` });
        ps.onEvent(events.get(id), { t });
        const id2 = events.emit({ type: 'recovered', t, actors: [`n${60 + d}`], perceived: false, effects: { person: `n${60 + d}` }, text: 'someone got over the flu' });
        ps.onEvent(events.get(id2), { t });
      }
      if (h === 10 || h === 14) for (const ty of ['chatStart', 'chatEnd']) { const id = events.emit({ type: ty, t: t + (ty === 'chatEnd' ? 0.2 : 0), actors: ['takeshi', 35], effects: { src: 'abstract-body', with: 35, name: 'Omar Takahashi' }, text: ty }); ps.onEvent(events.get(id), { t }); }
      if (!asleep && h >= 7 && d >= 7) { const m = ps.mood(); labels[m.label] = (labels[m.label] || 0) + 1; vs += m.valence; n++; stressSum += ps.stress(); }
    }
  }
  const tot = Object.values(labels).reduce((s, x) => s + x, 0);
  const share = (ls) => ls.reduce((s, l) => s + (labels[l] || 0), 0) / tot;
  say(`\nORDINARY WINTER WEEKS (chronic ache, 6 h nights, meal gaps, others' colds): ${Object.entries(labels).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${Math.round(100 * v / tot)}%`).join(', ')}; mean valence ${r3(vs / n)}; body-scale stress ${r3(stressSum / n)}; concerns ${ps.mood().concerns.length}`);
  ok(share(['steady', 'calm', 'content', 'nostalgic', 'cheerful']) >= 0.75, 'ordinary days: steady/calm/content dominate');
  ok(!ps.mood().concerns.length, "other people's colds leave no concern behind");
  ok(Math.abs(stressSum / n - 0.3) < 0.08, 'stress on the body scale sits near its neutral 0.3 on ordinary days');
}
function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// ====================================================================== 9. theories are tested and revised on failure
{
  const calendar = createCalendar(), events = createEvents({ dir: tmp('theory') });
  const ps = createPsyche({ rng: createRng('t'), events, calendar, mindView: () => ({ identity: FALLBACK_IDENTITY, beliefs: [], goals: [] }) });
  const t0 = 24 * 600;
  ps.load(null, { t: t0 });
  const ride = (d, ws, delay) => {
    const t = t0 + d * 24 + 9;
    ps.tick({ t, dt: 0, weather: ws, activity: { kind: 'tram' } });
    const id = events.emit({ type: 'boarded', t, effects: { vehicle: 'tram', delayMin: delay }, text: `boarded the tram (${delay} min late)` });
    ps.onEvent(events.get(id), { t, weather: ws });
    ps.tick({ t: t + 15, dt: 15, weather: ws, activity: { kind: 'home' } });   // the day closes → induction
  };
  let d = 0;
  for (; d < 40; d++) ride(d, d % 3 === 0 ? 'heavyRain' : 'sunny', d % 3 === 0 ? 12 + (d % 2) : 2 + (d % 2));
  const th = () => ps.theories().find((x) => x.id === 'th:tram:late|heavyRain');
  const formed = th() && { ...th() };
  // the tram company fixes the line (a change in the world he does not see): rain no longer delays it
  for (; d < 80; d++) ride(d, d % 3 === 0 ? 'heavyRain' : 'sunny', 2 + (d % 2));
  const after = th();
  say(`\nTHEORY REVISION: formed "${formed?.statement}" conf ${formed?.confidence} → after the line was fixed: [${after?.status}] conf ${after?.confidence}; history ${JSON.stringify(after?.history.map((h) => `${h.from}→${h.to} (${h.why})`))}`);
  ok(formed && formed.status === 'active', 'induced from perceived rides');
  ok(after && ['doubted', 'abandoned'].includes(after.status) && after.confidence < formed.confidence, 'failed predictions make him doubt the theory (kept, not deleted)');
}

// ====================================================================== 10. the exploration bias (novelty plan)
{
  const calendar = createCalendar();
  const mk = (tag) => { const ps = createPsyche({ rng: createRng(`temp-${tag}`), events: createEvents({ dir: tmp(`temp-${tag}`) }), calendar, mindView: () => ({ identity: FALLBACK_IDENTITY, beliefs: [], goals: [] }) }); ps.load(null, { t: 24 * 700 }); return ps; };
  const ctx = (t, { fatigue = 0.1 } = {}) => ({ t, dt: 0, clock: calendar.at(t), weather: { state: 'cloudy' }, activity: { kind: 'home', indoors: true, place: 'home' }, needs: { energy: 1 - fatigue, social: 0.4 }, body: { energy: 1 - fatigue, pain: 0 } });
  const ps = mk('a'), S = ps.serialize(), t = 24 * 700 + 14;
  const T = (b, f, st = 0.05, v = 0) => { S.D.boredom = b; S.A.stress = st; S.A.v = v; return ps.temperature(ctx(t, { fatigue: f })).T; };
  const Tb = [T(0.1, 0.1), T(0.5, 0.1), T(0.9, 0.1)], Tf = [T(0.5, 0.05), T(0.5, 0.5), T(0.5, 0.9)];
  say(`\nEXPLORATION BIAS: T by boredom 0.1/0.5/0.9 → ${Tb.join(' / ')}; by fatigue 0.05/0.5/0.9 → ${Tf.join(' / ')}; stressed ${T(0.5, 0.1, 0.9)}; cheerful ${T(0.5, 0.1, 0.05, 0.6)}`);
  ok(Tb[0] < Tb[1] && Tb[1] < Tb[2], 'the softmax temperature rises with boredom');
  ok(Tf[0] > Tf[1] && Tf[1] >= Tf[2], '… and falls with fatigue');
  ok(T(0.5, 0.1, 0.9) < T(0.5, 0.1, 0.05) && T(0.5, 0.1, 0.05, 0.6) > T(0.5, 0.1, 0.05, 0), '… falls with stress, rises with a good mood');
  ok([...Tb, ...Tf].every((x) => x >= CONFIG.value.temp.min && x <= CONFIG.value.temp.max), `clamped to [${CONFIG.value.temp.min}, ${CONFIG.value.temp.max}]`);
  // bored: an unfamiliar option wins more often than when tired; a strong habit wins either way
  const opts = [{ id: 'home', kind: 'home', label: 'Go home' }, { id: 'visit:Lighthouse', kind: 'visit', label: 'Look around the Lighthouse', place: 'Lighthouse' }, { id: 'cafe:Kissa Komorebi', kind: 'cafe', label: 'Coffee at Kissa Komorebi' }];
  const share = (b, f) => { let n = 0; for (let i = 0; i < 200; i++) { S.D.boredom = b; S.A.stress = 0.05; S.A.v = 0; if (ps.choose(opts, ctx(t + i * 0.01, { fatigue: f }), { key: `x${b}${f}${i}` }).option.id !== ps.rank(opts, ctx(t + i * 0.01, { fatigue: f }), { limit: 1 })[0].id) n++; } return n / 200; };
  const off = [share(0.9, 0.05), share(0.1, 0.8)];
  say(`  off-the-top choices: bored & fresh ${Math.round(100 * off[0])}% vs not bored & tired ${Math.round(100 * off[1])}%`);
  ok(off[0] > off[1], 'bored and fresh he strays from the obvious choice more than tired');
  const hb = mk('habit');
  const HS = hb.serialize(); HS.H.list['T:wd|h14→home'] = { key: 'T:wd|h14→home', kind: 'T', cue: 'wd|h14', beh: 'home', n: 200, A: 0.97, k: 0.05, first: 1, lastDay: 700, misses: 0, broken: 0, marks: [0.5, 0.8, 0.95], curve: [] };
  const HSd = hb.serialize().D; HSd.boredom = 0.95;
  let habitWins = 0; for (let i = 0; i < 50; i++) { const c = hb.choose(opts, ctx(24 * 701 + 14 + i * 0.001), { key: `h${i}` }); if (c.option.id === 'home' && c.habitual) habitWins++; }
  ok(habitWins === 50 || hb.habitual(opts, ctx(24 * 701 + 14)) === null, 'a strong habit still wins first, however bored', `${habitWins}/50`);
}

// ====================================================================== 11. the daily novelty share
{
  const calendar = createCalendar(), events = createEvents({ dir: tmp('share') });
  const ps = createPsyche({ rng: createRng('share'), events, calendar, mindView: () => ({ identity: FALLBACK_IDENTITY, beliefs: [], goals: [] }) });
  const t0 = 24 * 800;
  ps.load(null, { t: t0 });
  const routine = [['work', 'Ramen Hoshi'], ['cafe', 'Kissa Komorebi'], ['home', 'home'], ['sleep', 'home']];
  for (let d = 0; d < 21; d++) {
    const T0 = t0 + d * 24;
    routine.forEach(([kind, place], i) => { const id = events.emit({ type: 'activityStart', t: T0 + 8 + i * 3, actors: ['takeshi'], effects: { kind, place }, place, text: `${kind} — ${place}` }); ps.onEvent(events.get(id), { t: T0 + 8 + i * 3 }); });
    if (d % 7 === 3) { const id = events.emit({ type: 'activityStart', t: T0 + 20, actors: ['takeshi'], effects: { kind: 'stroll', place: `Building ${d}` }, place: `Building ${d}`, text: 'a new place' }); ps.onEvent(events.get(id), { t: T0 + 20 }); }
    ps.tick({ t: T0 + 23.9, dt: 0.1, activity: { kind: 'home' } });
  }
  ps.tick({ t: t0 + 21 * 24 + 1, dt: 0.1, activity: { kind: 'home' } });
  const dv = ps.observe().drives, w = dv.noveltyWeekly;
  say(`NOVELTY SHARE: daily ${dv.noveltySeries.slice(-8).map((r) => r[1]).join(' ')} · weekly ${w.map((r) => r[1]).join(' ')}`);
  ok(dv.noveltySeries.length >= 20 && w.length >= 3, 'a daily series and 7-day blocks, kept in psyche state');
  ok(w.at(-1)[1] > 0 && w.at(-1)[1] < 0.2, 'a routine week with one new place: a small novelty share (10–20 % needs more than that)', `${w.at(-1)[1]}`);
  ok(dv.noveltySeries[0][1] > w.at(-1)[1], 'the first, unfamiliar day is more novel than a routine week');
}

console.log(`\npsyche: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
