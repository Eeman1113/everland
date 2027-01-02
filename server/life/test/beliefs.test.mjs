// node server/life/test/beliefs.test.mjs
// Beliefs drive decisions (psyche/beliefs.mjs) and the fading-belief fix (psyche/prefs.mjs, psyche migrate):
//   1. no Math.random / wall clock in the new and touched sources
//   2. keyword / structure classification of his real beliefs into decision themes
//   3. the "undefined" belief: the root cause (a belief proposal turned into a pref item) can't recur; an existing one
//      leaves the working set into the archive; a fading like is noticed once per fading step, not every day
//   4. theme weights from the saved mind, growth with evidence lived after the belief, slow decay
//   5. option values, System-1 choice, body-first rest and the extra-shift answer shift with the beliefs (probabilistic),
//      every changed decision is an event with causes and a [mind] line; determinism (byte-identical event streams)
//   6. travel: a bad leg / wet-weather fear makes the tram win over walking in the planner
//   7. the belief → behaviour metric
// Self-contained: uses server/life/test/fixtures/takeshi-state-20261229.json. No frameworks, no npm deps.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng } from '../core/rng.mjs';
import { createCalendar } from '../core/calendar.mjs';
import { createEvents } from '../core/events.mjs';
import { lifeStore } from '../core/store.mjs';
import { createPsyche, migrate } from '../psyche/index.mjs';
import * as BW from '../psyche/beliefs.mjs';
import { AbstractBody } from '../../abstract-body.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const QUIET = process.argv.includes('--quiet');
let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) passes++; else { fails++; console.log(`  ✗ ${msg}`); } };
const say = (...a) => { if (!QUIET) console.log(...a); };
const TMPS = [];
const tmp = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `beliefs-${tag}-`)); TMPS.push(d); return d; };
process.on('exit', () => { for (const d of TMPS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } } });

const FIX = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/takeshi-state-20261229.json'), 'utf8'));
const MIND = FIX.mind;
const town = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/town.json'), 'utf8'));
const calendar = createCalendar();
const T0 = Math.floor(MIND.lastT / 24) * 24 + 8;   // 08:00 on his saved day

// ====================================================================== 1. sources
{
  const files = ['psyche/beliefs.mjs', 'psyche/index.mjs', 'psyche/drives.mjs', 'psyche/prefs.mjs', 'economy/index.mjs'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(HERE, '..', f), 'utf8').replace(/\/\/.*$/gm, '');
    ok(!/Math\.random|Date\.now|new Date\(/.test(src), `${f}: no Math.random / wall clock`);
  }
}

// ====================================================================== 2. classification
{
  const th = (s) => BW.classify(s).map((x) => x.theme);
  ok(th('Ignoring small pains leads to big injuries.').includes('body'), 'body: "Ignoring small pains leads to big injuries."');
  ok(th("Pushing through the feeling of being a rusty hinge is not bravery; it is damage").includes('body'), 'body: the rusty hinge');
  ok(th('Wet stone steps and pavement can take my legs out from under me.').includes('wet'), 'wet: wet stone steps');
  ok(th("The road gets slick in the rain; I nearly didn't get up.").join() === 'wet,ride', 'wet + ride: the slick road');
  ok(th('Steady money steadies my mind, yo').includes('money'), 'money: steady money');
  ok(!th('Savings are useless if my joints lock up before I can spend them, so rest is an investment.').includes('money'), 'structure rule: "savings are useless …" is not money prudence');
  ok(th('Savings are useless if my joints lock up before I can spend them, so rest is an investment.').includes('body'), '… it is about rest');
  ok(!th("I don't need to force connections; the right people like Omar will check on me when I'm quiet.").includes('social'), 'structure rule: "don\'t need to force connections" is not a push to reach out');
  ok(th('Inviting someone out is a gesture of care, even if the plan falls through.').includes('social'), 'social: inviting someone out');
  ok(th('Rain on the roof is my favorite lullaby, yo').length === 0, 'a fond rain belief is not wet-weather caution');
  ok(th('undefined').length === 0 && th('').length === 0, 'nothing from empty text');
  const themes = MIND.beliefs.flatMap(th);
  say(`his saved beliefs → themes: ${MIND.beliefs.map((b) => `${th(b).join('+') || '—'}`).join(' · ')}`);
  ok(themes.filter((x) => x === 'body').length >= 3, 'his saved beliefs are mostly about pain and rest');
}

// ---------------------------------------------------------------------- a psyche on the saved mind
function mkPsyche(tag, { beliefs = MIND.beliefs, seed = 'beliefs' } = {}) {
  const dir = tmp(tag);
  const lines = [];
  const events = createEvents({ dir, log: (l) => lines.push(l) });
  const store = lifeStore(dir);
  const mind = { ...MIND, beliefs: beliefs.slice() };
  const ps = createPsyche({ rng: createRng(seed), events, store, calendar, mindView: () => mind });
  return { ps, events, store, lines, dir, mind };
}
const ctxOf = (t, { pain = 0, where = null, weather = 'cloudy', kind = 'home', fatigue = 0.2, limping = false } = {}) => ({
  t, dt: 0.25, clock: calendar.at(t), weather: { state: weather }, activity: { kind, indoors: kind === 'home', place: kind === 'home' ? 'home' : 'town' },
  needs: { hunger: 0.3, energy: 1 - fatigue, social: 0.4 }, wallet: MIND.wallet,
  body: { pain, painMax: pain * 10, painWhere: where, energy: 1 - fatigue, hunger: 0.3, visibleSigns: limping ? ['limping'] : [] },
});
const run = (ps, t0, t1, opt) => { for (let t = t0; t <= t1 + 1e-9; t += 0.25) ps.tick(ctxOf(t, opt)); };

// ====================================================================== 3. the "undefined" belief
{
  // the root cause: an applied belief proposal used to become a preference item { field: 'beliefs', value: undefined }
  const { ps } = mkPsyche('root');
  ps.load(null, ctxOf(T0));
  run(ps, T0, T0 + 1);
  const r = ps.applyReflection({ itemId: 'none' }, ctxOf(T0 + 1));
  void r;
  const S = ps.serialize();
  S.meta.proposals.push({ id: 'bp1', op: 'add', field: 'beliefs', statement: 'Pain is a signal, not a suggestion, yo.', confidence: 0.7, evidence: [], status: 'pending', t: T0 });
  ok(ps.ackProposal('bp1', true), 'a belief proposal is acknowledged');
  ok(!ps.serialize().R.items.some((it) => it.field === 'beliefs' || it.value === undefined), 'an applied belief proposal never becomes a preference item');
  // the LLM can't create one either
  const bad = ps.proposals().filter((p) => p.kind === 'belief' && typeof p.statement !== 'string');
  ok(bad.length === 0, 'no belief proposal without a statement');

  // an existing bad item (as in the live state): migrated out of the working set into the archive, with a note
  const saved = JSON.parse(JSON.stringify(ps.serialize()));
  saved.schema = 1; delete saved.BW;
  saved.R.items.push({ id: 'beliefs:undefined', field: 'beliefs', keys: [], strength: 0.31, lastT: (1364 - 1) * 24 + 10, n: 0, vSum: 0, status: 'fading', since: (1364 - 1) * 24 });
  saved.R.proposals.push({ id: 'pref99', t: T0, day: 1400, status: 'pending', op: 'move', field: 'beliefs', to: 'formerLikes', reason: 'no contact with it for 175 days (last 1364)', evidence: [] });
  const m = migrate(JSON.parse(JSON.stringify(saved)));
  ok(m.schema === 2 && !m.R.items.some((it) => it.field === 'beliefs'), 'migrate: the undefined belief leaves the working set');
  ok(m.R.proposals.find((p) => p.id === 'pref99')?.status === 'void', 'migrate: its pending move is voided (kept, not deleted)');
  ok(JSON.stringify(migrate(JSON.parse(JSON.stringify(m)))) === JSON.stringify(m), 'migrate is idempotent');
  const B = mkPsyche('mig');
  B.ps.load(saved, ctxOf(T0 + 2));
  const arch = fs.existsSync(path.join(B.dir, 'psyche-archive.jsonl')) ? fs.readFileSync(path.join(B.dir, 'psyche-archive.jsonl'), 'utf8') : '';
  ok(/"kind":"prefItem"/.test(arch) && /beliefs:undefined/.test(arch) && /moved out of the working set/.test(arch), 'the removed item is in psyche-archive.jsonl with a note (nothing deleted)');
  // then 300 days of the host loop (proposals → the Mind, which can't apply a move of an unknown value → declined)
  const likes = [...(MIND.identity.likes || [])];
  let undef = 0, fadeLines = 0;
  const perItem = {};
  const lines0 = B.lines.length;
  for (let t = T0 + 2; t < T0 + 2 + 300 * 24; t += 1) {
    B.ps.tick({ ...ctxOf(t), dt: 1 });
    for (const p of B.ps.proposals({ status: 'pending' })) {
      const applied = p.kind === 'pref' && p.op === 'move' ? false : p.kind === 'belief';  // the Mind declines every move (worst case)
      B.ps.ackProposal(p.id, applied);
    }
  }
  for (const l of B.lines.slice(lines0)) {
    if (/"undefined" is fading/.test(l)) undef++;
    const mm = l.match(/: "(.+?)" is fading from his (\w+)/); if (mm) { fadeLines++; perItem[mm[1]] = (perItem[mm[1]] || 0) + 1; }
  }
  say(`300 days after migration: ${fadeLines} fading notices (${Object.entries(perItem).map(([k, v]) => `${k.slice(0, 24)} ×${v}`).join(', ') || 'none'}); likes kept ${likes.length}`);
  ok(undef === 0, `no "undefined" fading notices (${undef})`);
  ok(Object.values(perItem).every((n) => n <= 7), `a declined fading like is noticed once per fading step, not every day (max ${Math.max(0, ...Object.values(perItem))} per item over 300 days)`);
  ok(fadeLines > 0, 'fading still happens (the likes he never meets do fade)');
}

// ====================================================================== 4. weights, evidence, decay
{
  const A = mkPsyche('w');
  A.ps.load(null, ctxOf(T0));
  run(A.ps, T0, T0 + 1.5);
  const o = A.ps.observe().beliefs;
  say(`theme weights from his saved beliefs: ${Object.entries(o.weights).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  ok(o && o.weights.body >= 0.4, `body weight from his beliefs (${o.weights.body})`);
  ok(o.items.length >= 3 && o.items.every((it) => it.themes.length && it.s > 0), 'items carry themes and strengths');
  ok(o.marks.length === 0, 'no "strengthens" mark at the first weighing (that is where he already stands)');
  const body0 = BW.topItems(A.ps.serialize().BW, 'body', 1)[0].s;
  // an injury after the belief: body items grow; a fall on wet pavement with a trauma: a wet fear appears
  const tI = T0 + 2;
  const inj = A.events.emit({ type: 'injury', t: tI, actors: ['takeshi'], causes: [{ cond: 'walking' }], effects: { cond: 'sprain', region: 'ankleR', severity: 0.5, src: 'body' }, perceived: 'partial', text: 'sprain (ankleR)' });
  A.ps.onEvent(A.events.get(inj), ctxOf(tI));
  const fall = A.events.emit({ type: 'fall', t: tI + 0.1, actors: ['takeshi'], causes: [{ cond: 'walking' }, { cond: 'wetPavement', value: 0.8 }], effects: { severity: 0.4, src: 'body' }, perceived: true, text: 'slipped and fell' });
  A.ps.onEvent(A.events.get(fall), ctxOf(tI + 0.1));
  const tr = A.events.emit({ type: 'trauma', t: tI + 0.1, actors: ['takeshi'], causes: [fall], effects: { about: 'wet pavement in the rain', strength: 0.4, lesson: 'Wet stone steps and pavement can take my legs out from under me.', src: 'body' }, perceived: true, text: 'shaken: wet pavement in the rain' });
  A.ps.onEvent(A.events.get(tr), ctxOf(tI + 0.1));
  run(A.ps, tI + 0.25, tI + 2);
  const S = A.ps.serialize().BW;
  const top = BW.topItems(S, 'body', 1)[0];
  ok(top.s > body0 && top.n >= 1 && top.ev.length >= 1, `an injury after the belief strengthens it (${BW.topItems(S, 'body', 1)[0].s} > ${body0}), with the event recorded`);
  ok(S.W.wet >= 0.25 && S.items.some((it) => it.src === 'fear' && /Wet stone steps/.test(it.text)), `the fall leaves a wet-weather fear in his choices (wet ${S.W.wet})`);
  ok(S.marks.some((m) => m.theme === 'wet'), 'the wet theme strengthens (a mark for the metric)');
  ok(A.lines.some((l) => /^\[mind\] Takeshi Moriyama: "Wet stone steps.+" weighs more in his choices now \(wet-weather caution [\d.]+\)$/.test(l)), 'a [mind] line says so');
  const sBefore = top.s;
  run(A.ps, tI + 2.25, tI + 2 + 60 * 24, {});
  const after = BW.topItems(A.ps.serialize().BW, 'body', 1)[0];
  ok(after.s < sBefore && after.s >= 0.5 * after.s0 - 1e-6, `slow decay toward its floor over 60 days (${sBefore} → ${after.s}, floor ${0.5 * after.s0})`);
}

// ====================================================================== 5. decisions shift with beliefs
function decisions(tag, beliefs, { pain = 0.6, n = 240 } = {}) {
  const X = mkPsyche(tag, { beliefs });
  X.ps.load(null, ctxOf(T0));
  // his walks are as familiar as home (he takes them most days): the choice is about his ankle and what he believes, not
  // about one option looking new (the act tokens are the ones the body's activityStart produces: core/placekey.mjs)
  for (let i = 0; i < 12; i++) for (const [kind, place] of [['park', 'Sakura Linear Park'], ['river', 'the riverside'], ['stroll', 'Pokedex-RL']]) X.ps.onEvent({ type: 'activityStart', t: T0 + 0.1 + i * 0.1, kind, place, text: `${kind} — ${place}` }, ctxOf(T0 + 0.1 + i * 0.1));
  run(X.ps, T0, T0 + 1.5, {});
  const opts = [{ id: 'home', kind: 'home', label: 'Go home and rest', minutes: 10 }, { id: 'park:Sakura Linear Park', kind: 'park', label: 'Walk in Sakura Linear Park', minutes: 14 },
    { id: 'river', kind: 'river', label: 'Walk along the river', minutes: 16 }, { id: 'visit:Pokedex-RL', kind: 'visit', label: 'Look around "Pokedex-RL"', minutes: 12 }];
  let rest = 0;
  for (let i = 0; i < n; i++) {
    const t = T0 + 2 + i * 0.5;
    const c = X.ps.choose(opts, ctxOf(t, { pain, where: 'ankleR', kind: 'walk' }), { key: `k${i}` });
    if (c.option.id === 'home') rest++;
  }
  // body-first rest and the extra-shift answer
  let rested = 0;
  for (let i = 0; i < 48; i++) { const t = T0 + 200 + i * 2; if (X.ps.bodyRest([{ id: 'home', kind: 'home' }, { id: 'rest', kind: 'rest', dur: 1.5 }], ctxOf(t, { pain, where: 'ankleR', kind: 'park' }))) rested++; }
  let declined = 0;
  for (let i = 0; i < 120; i++) { const t = T0 + 400 + i; const c = X.ps.answerShift([{ id: `shift:accept:o${i}`, kind: 'shift' }, { id: `shift:decline:o${i}`, kind: 'shift' }], ctxOf(t, { pain, where: 'ankleR', kind: 'work' })); if (c.id.startsWith('shift:decline')) declined++; }
  let declinedWell = 0;
  for (let i = 0; i < 120; i++) { const t = T0 + 600 + i; const c = X.ps.answerShift([{ id: `shift:accept:w${i}`, kind: 'shift' }, { id: `shift:decline:w${i}`, kind: 'shift' }], ctxOf(t, { pain: 0, kind: 'work' })); if (c.id.startsWith('shift:decline')) declinedWell++; }
  return { rest: rest / n, rested, declined: declined / 120, declinedWell: declinedWell / 120, X, ev: fs.existsSync(path.join(X.dir, 'events.jsonl')) ? fs.readFileSync(path.join(X.dir, 'events.jsonl'), 'utf8') : '' };
}
{
  const withB = decisions('with', MIND.beliefs), none = decisions('none', []);
  say(`with a sore ankle (pain 0.6): rest chosen ${Math.round(100 * withB.rest)}% with his beliefs vs ${Math.round(100 * none.rest)}% without · body-first rests ${withB.rested}/48 vs ${none.rested}/48 · extra shift declined ${Math.round(100 * withB.declined)}% vs ${Math.round(100 * none.declined)}% (healthy: ${Math.round(100 * withB.declinedWell)}%)`);
  ok(withB.rest > none.rest + 0.1, 'System 1 rests more often when he believes pushing through is damage');
  ok(withB.rest < 0.98, 'a probabilistic shift, not an override (he still sometimes goes)');
  ok(withB.rested > 0 && none.rested === 0, 'body-first: a firmly held belief and real pain → he stops (never without the belief)');
  ok(withB.rested < 48, 'body-first rest is a draw, not a rule');
  ok(withB.declined > none.declined + 0.1, 'he turns down extra shifts more often when it hurts and he believes it');
  ok(withB.declinedWell < 0.6 && withB.declinedWell > 0.05, `healthy, he mostly says yes to an extra shift (declined ${Math.round(100 * withB.declinedWell)}%)`);
  const evs = withB.ev.trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'psyche:beliefDecision');
  ok(evs.length > 0, `decisions changed by a belief are events (${evs.length})`);
  ok(evs.every((e) => e.causes.some((c) => c && c.belief && c.text) && e.causes.some((c) => c && c.cond)), 'each with causes: the belief (id + text) and the condition');
  const lines = withB.X.lines.filter((l) => /^\[mind\] Takeshi Moriyama (rests instead|turns down the extra shift|calls in sick instead|thinks better of)/.test(l));
  ok(lines.length > 0 && lines.every((l) => / — ".+"$/.test(l)), `[mind] lines name the belief (${lines[0] || 'none'})`);
  ok(withB.X.lines.filter((l) => /instead|turns down/.test(l)).length <= evs.length, 'lines are rate-limited (never more lines than decisions)');
  const obs = withB.X.ps.observe().beliefs;
  ok(obs.decisions.length > 0 && obs.metric && obs.metric.totals.body.n > 0, 'observe() exposes decisions and the behaviour tallies');
  // determinism: the same inputs give a byte-identical event stream
  const again = decisions('with2', MIND.beliefs);
  ok(again.ev === withB.ev, 'byte-identical event streams on a second run');
}

// ====================================================================== 6. travel
{
  const X = mkPsyche('travel');
  X.ps.load(null, ctxOf(T0));
  run(X.ps, T0, T0 + 1.5);
  const sore = X.ps.travelBias(ctxOf(T0 + 2, { pain: 0.6, where: 'ankleR', limping: true }));
  const well = X.ps.travelBias(ctxOf(T0 + 2.1, { pain: 0 }));
  ok(sore.walkMul > 1.3 && well.walkMul === 1, `a bad ankle makes walking cost more to him (×${sore.walkMul}; healthy ×${well.walkMul})`);
  const N = mkPsyche('travel0', { beliefs: [] });
  N.ps.load(null, ctxOf(T0)); run(N.ps, T0, T0 + 1.5);
  ok(N.ps.travelBias(ctxOf(T0 + 2, { pain: 0.6, where: 'ankleR', limping: true })).walkMul === 1, 'without the belief a sore ankle alone does not change the trade-off');
  // the planner: somewhere the tram is not faster, a walk would be chosen; with the bias, the tram
  const body = new AbstractBody({ town, saved: FIX.body, now: () => FIX.body.savedAt + 1000 });
  let bias = { walkMul: 3, rainMul: 1, hopMul: 1, body: 1, legS: 1, wet: 0 };
  body.life = { travelBias: () => bias, constraints: () => ({}), scooterOk: () => false, scooterAt: () => null };
  const stops = [];
  for (const L of body._lines().values()) for (const s of L.stops) stops.push(s);
  let found = null;
  outer: for (const a of stops) for (const b of stops) {
    if (a === b) continue;
    const from = { x: a.x + 6, z: a.z + 6 }, to = { x: b.x + 6, z: b.z + 6 };
    const p0 = body.planTrip(from, to, T0, { bias: false, scooter: false, weather: 'clear' }), p1 = body.planTrip(from, to, T0, { scooter: false, weather: 'clear' });
    if (p0.mode === 'walk' && p1.mode === 'tram') { found = { p0, p1 }; break outer; }
  }
  ok(!!found && found.p1.belief?.unbiased === 'walk', 'planner: a walk becomes a tram ride when walking costs him more (and the plan records why)');
  bias = { walkMul: 1, rainMul: 1, hopMul: 1, body: 0, legS: 0, wet: 0 };
  if (found) { const s = found.p0.legs[0].from, e = found.p0.legs.at(-1).to; ok(body.planTrip(s, e, T0, { scooter: false, weather: 'clear' }).mode === 'walk', 'planner: without the bias the same trip is a walk'); }
}

// ====================================================================== 7. the metric
{
  const B = BW.seedBeliefWeights();
  for (let d = 100; d < 114; d++) { for (let i = 0; i < 4; i++) BW.tally(B, 'body', d, i === 0); }
  B.marks.push({ theme: 'body', t: 114 * 24, day: 114, W: 0.6, from: 0.4, items: [], text: 'Ignoring small pains leads to big injuries.' });
  for (let d = 115; d < 129; d++) { for (let i = 0; i < 4; i++) BW.tally(B, 'body', d, i < 3); }
  const m = BW.metric(B);
  ok(m.scored === 1 && m.marks[0].before.r === 0.25 && m.marks[0].after.r === 0.75 && m.meanDelta === 0.5, `metric: matching behaviour 14 days after vs before a theme strengthens (${m.marks[0].before.r} → ${m.marks[0].after.r})`);
}

console.log(`\nbeliefs.test: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
