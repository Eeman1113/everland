// node server/life/test/memory.test.mjs
// MEMORY v2: backfill of the real life (log + state), idempotency, retrieval quality, persistence, lifecycle
// (decay, consolidation, reconsolidation, archive), chapters, the repetition guard, determinism and tick cost.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory, CONFIG } from '../memory/index.mjs';
import { loadCore, runSim } from '../memory/devkit.mjs';
import { memId } from '../memory/backfill.mjs';
import * as D from '../memory/dates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/';
const LIVE = process.env.LIFE_TEST_DATA ? process.env.LIFE_TEST_DATA.replace(/\/?$/, '/') : fs.existsSync(SCRATCH + 'live/state.json') ? SCRATCH + 'live/' : SCRATCH + 'gate/'; // LIFE_TEST_DATA=<dir with state.json + log.txt> overrides // the CONTRACT test-data copy, else the 2026-12-29 gate snapshot
const LOG = path.join(LIVE, 'log.txt'), STATE = path.join(LIVE, 'state.json');
const town = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) { pass++; console.log(`  ✓ ${msg}${extra ? ` — ${extra}` : ''}`); } else { fail++; console.log(`  ✗ ${msg}${extra ? ` — ${extra}` : ''}`); } };
const TMP = [];
const tmp = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `mem-${n}-`)); TMP.push(d); return d; };
process.on('exit', () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0);
const fileHash = (f) => (fs.existsSync(f) ? fs.readFileSync(f).toString('base64').length + ':' + fs.readFileSync(f, 'utf8').split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) : 'none');

// ---------------------------------------------------------------- 0. dreams & chapter labels (self-contained: the fixture)
{
  console.log('\n0. dreams (consolidation, no LLM) and chapter labels — on the fixture of his saved mind');
  const FIX = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'takeshi-state-20261229.json'), 'utf8')).mind;
  const core0 = await loadCore();
  const mk = (dir) => { const { store, events, rng, calendar } = core0.make(dir); return { m: createMemory({ store, events, rng, calendar, town, mindView: () => FIX }), events, store }; };
  const people = Object.values(FIX.rels || {}).filter((r) => r?.name && /^n\d+$/.test(r.key || '') && (r.talks || 0) > 0).map((r) => r.name).slice(0, 6);
  const places = ['Ramen Hoshi', 'Kissa Komorebi', 'Sakura Linear Park', 'Izakaya Tsuki', 'Hana Florist'];
  const live = (dir) => {
    const X = mk(dir), t0 = Math.ceil(FIX.lastT / 24) * 24;
    X.m.load(null, { t: t0 });
    for (let d = 0; d < 60; d++) {
      const T = t0 + d * 24;
      for (let k = 0; k < 3; k++) {
        const who = people[(d * 3 + k) % people.length], where = places[(d + k) % places.length];
        const v = ((d * 7 + k * 3) % 11) / 10 - 0.45;
        X.m.add({ t: T + 9 + 3 * k, k: 'chat', text: `${v > 0.2 ? 'A warm' : v < -0.2 ? 'A tense' : 'A short'} talk with ${who} at ${where}.`, people: [who], where, imp: 3 + ((d + k) % 4) }, { t: T + 9 + 3 * k, activity: { place: where } });
      }
      X.m.tick({ t: T + 26, dt: 0.033, activity: { kind: 'sleep', state: 'sleeping' } });
    }
    return X;
  };
  const dA = tmp('dreamA'), dB = tmp('dreamB');
  const X = live(dA), Y = live(dB);
  const dreams = X.m.observe().dreams;
  const eps = [...X.m._debug.eps.values()].filter((e) => e.kind === 'dream');
  console.log(`  ${eps.length} dreams in ${dreams.nights.length} nights (rate ${dreams.rate}) · e.g. “${eps[0]?.text}”`);
  ok(dreams.nights.length >= 55 && dreams.rate >= 0.2 && dreams.rate <= 0.5, 'he remembers a dream on about 1 night in 3', `${dreams.rate}`);
  ok(eps.length > 0 && eps.every((e) => e.origin === 'dreamed' && e.kind === 'dream'), 'dreams are stored as episodes with origin "dreamed"');
  const reg = new Set([...people, ...(town.npcs || []).map((n) => n.name), ...Object.values(FIX.rels || {}).map((r) => r?.name).filter(Boolean)]);
  ok(eps.every((e) => e.people.every((p) => reg.has(p))), 'a dream holds only people from the registry');
  const ev = X.events.list.filter((e) => e.type === 'memoryDream');
  ok(ev.length === eps.length && ev.every((e) => e.causes.some((c) => c?.cond === 'episode') && e.causes.some((c) => c?.cond === 'dreamChance')), 'every dream is an event with its causes (the episodes it is made of, the night\'s chance)');
  // the gate's evidence ignores anything dreamed: the same talk, once dreamed and once lived, on a day he saw no one
  const Z = mk(tmp('dreamZ')), tz = Math.ceil(FIX.lastT / 24) * 24 + 24 * 90 + 12;
  Z.m.load(null, { t: tz - 1 });
  const who = people[0];
  Z.m.add({ t: tz, kind: 'chat', origin: 'dreamed', text: `A talk with ${who} by the river.`, people: [who], where: 'home', imp: 4 });
  const GZ = Z.m._debug.groundingSources();
  ok(!GZ.happened({ person: who, fromT: tz - 1, toT: tz + 1 }) && !GZ.met(who, tz - 1) && !GZ.peopleMet(tz - 1, tz + 1).length, 'the grounding gate never takes something dreamed as something that happened', who);
  Z.m.add({ t: tz + 2, kind: 'chat', text: `A talk with ${who} at the counter.`, people: [who], where: 'Ramen Hoshi', imp: 4 });
  ok(GZ.happened({ person: who, fromT: tz + 1, toT: tz + 3 }) && GZ.met(who, tz + 1), '… while the same talk, lived, counts');
  const res = X.m.dreamResidue(Math.floor(eps.at(-1).t / 24) * 24 + 9);
  ok(!res || res.until > res.t, 'dream residue lasts until midday');
  ok(fs.readFileSync(path.join(dA, 'events.jsonl')).equals(fs.readFileSync(path.join(dB, 'events.jsonl'))), 'dreams are deterministic (byte-identical streams)');
  // chapter labels: a month with no day on record is not written (it was "undefined NaN"); a real month is named from its period
  const ch = [...X.m._debug.chapters.values()].filter((c) => c.kind === 'month');
  ok(ch.every((c) => /^[A-Z][a-z]+ \d{4}/.test(c.title) && !/undefined|NaN/.test(`${c.title} ${c.text}`)), 'month chapters are named from their period (never "undefined NaN")', ch.map((c) => c.title).join(', '));
  ok(X.m.closePeriod('month', '2023-03', { now: true }) === null && ![...X.m._debug.chapters.keys()].includes('month:2023-03'), 'a month with no day on record writes no chapter');
}

if (!fs.existsSync(LOG) || !fs.existsSync(STATE)) { console.log('test data missing (see CONTRACT.md "Test data"); skipping'); console.log(`\nmemory.test: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const logText = fs.readFileSync(LOG, 'utf8');
const mindView = () => state.mind;
const core = await loadCore();
console.log(`core services: ${Object.entries(core.real).map(([k, v]) => `${k} ${v ? 'real' : 'shim'}`).join(', ')}`);

function make(dir, extra = {}) {
  const { store, events, rng, calendar } = core.make(dir);
  const m = createMemory({ store, events, rng, calendar, town, mindView, ...extra });
  return { m, store, events };
}

// ---------------------------------------------------------------- 1. backfill of the real life
console.log('\n1. backfill: the whole log since genesis + the saved mind');
const dirA = tmp('A');
const A = make(dirA);
let t0 = performance.now();
A.m.load(null, { t: state.body.gameTime, backfill: { log: logText, state } });
const bfMs = performance.now() - t0;
A.store.write('memory', A.m.serialize());
const info = A.m._debug.state().backfill;
const o = A.m.observe();
console.log(`  backfill: ${bfMs.toFixed(0)} ms · ${info.parsed} lines · ${o.counts.episodes} episodes (${JSON.stringify(o.byOrigin)}) · ${o.counts.days} day summaries · ${o.counts.weeks} weeks · ${o.counts.life} life chapter(s) · ${o.counts.stories} distinct old stories · ${o.counts.semantic} facts`);
console.log(`  kinds: ${JSON.stringify(o.byKind)}`);
for (const f of fs.readdirSync(dirA).sort()) console.log(`  file ${f}: ${(fs.statSync(path.join(dirA, f)).size / 1024).toFixed(0)} KB`);
ok(bfMs < 6000, 'backfill of 38k lines is fast', `${bfMs.toFixed(0)} ms`);
ok(o.counts.episodes > 7000, 'thousands of past episodes become recallable', `${o.counts.episodes}`);
ok(o.counts.hot === CONFIG.hotCap, 'working set filled to its cap', `${o.counts.hot}`);
ok(o.byOrigin.perceived > 1500 && o.byOrigin.reflected > 4000, 'origins recorded (perceived / reflected)');
ok(o.counts.days > 1300, 'a day summary for every lived day', `${o.counts.days}`);
ok(fs.statSync(path.join(dirA, 'memory.json')).size < 200 * 1024, 'memory.json stays compact (< 200 KB)', `${(fs.statSync(path.join(dirA, 'memory.json')).size / 1024).toFixed(0)} KB`);
const allMem = state.mind.mem.filter((x) => x.k !== 'day');
const imported = allMem.filter((x) => A.m.episode(memId(x))).length;
ok(imported + 5 >= allMem.length, 'every saved memory imported with the server archive key (or merged into its log twin)', `${imported}/${allMem.length}`);
const ep238 = A.m.episode('L6836');
ok(ep238 && ep238.day === 239 && A.m.chapter('day', '2023-11-26')?.journal?.id === 'L6836', 'log line 6836 (the receipt) dated to day 238 → 2023-11-26 (calendar epoch)');
const genesis = A.m.episode('L3');
ok(genesis && Math.abs(genesis.t - 7.25) < 0.01, 'genesis line maps to t = 7.25 (born)', `${genesis?.t}`);
const lastEp = [...A.m._debug.eps.values()].at(-1);
ok(Math.abs(lastEp.t - state.body.gameTime) < 3, 'last log line maps to the saved body clock', `${lastEp.t.toFixed(2)} vs ${state.body.gameTime.toFixed(2)}`);

// idempotency: the same module again, and a fresh module in a fresh dir
const before = { ep: lines(path.join(dirA, 'memory-episodes.jsonl')), ab: lines(path.join(dirA, 'memory-autobio.jsonl')), ar: lines(path.join(dirA, 'memory-archive.jsonl')) };
const again = A.m.backfill({ log: logText, state });
ok(again.added === 0 && lines(path.join(dirA, 'memory-episodes.jsonl')) === before.ep && lines(path.join(dirA, 'memory-autobio.jsonl')) === before.ab, 'backfill twice: nothing new appended', `added ${again.added}`);
const dirB = tmp('B');
const B = make(dirB);
B.m.load(null, { t: state.body.gameTime, backfill: { log: logText, state } });
const idsA = [...A.m._debug.eps.keys()].join(','), idsB = [...B.m._debug.eps.keys()].join(',');
ok(idsA === idsB, 'fresh run gives the same ids in the same order', `${A.m._debug.eps.size} ids`);
ok(fileHash(path.join(dirA, 'memory-episodes.jsonl')) === fileHash(path.join(dirB, 'memory-episodes.jsonl')), 'episode files byte-identical across runs');

// reload from files
const C = make(dirA);
t0 = performance.now();
C.m.load(C.store.read('memory'), { t: state.body.gameTime });
const reloadMs = performance.now() - t0;
ok(C.m.size.episodes === A.m.size.episodes && C.m.size.hot === A.m.size.hot, 'reload from files restores the same memory', `${reloadMs.toFixed(0)} ms`);

// ---------------------------------------------------------------- 2. retrieval quality
console.log('\n2. retrieval (BM25 + cues + structure, MMR)');
const q = (query, k = 6, extra = {}) => C.m.retrieve({ query, k, purpose: 'reflect', reinforce: false, chrono: false, ...extra });
const sc = q('scooter');
ok(sc.some((r) => r.id === 'L6836'), "'scooter' → the day-238 receipt memory surfaces", sc.map((r) => r.id).join(' '));
console.log(`    ${sc.find((r) => r.id === 'L6836')?.when}: ${sc.find((r) => r.id === 'L6836')?.text}`);
const nw = q('Norwegian Wood');
ok(nw.some((r) => r.id === 'L1868'), "'Norwegian Wood' → the finishing reflection (log 1868, Jun 2023)", nw.slice(0, 4).map((r) => r.id).join(' '));
const om = C.m.retrieve({ query: 'broth', people: ['Omar Takahashi'], k: 5, purpose: 'chat', reinforce: false });
ok(om.length === 5 && om.every((r) => r.people.includes('Omar Takahashi') || /omar/i.test(r.text)), 'person-targeted retrieval for a chat', om.map((r) => r.when.split(' (')[0]).join(' | '));
const toks = om.map((r) => new Set(r.text.toLowerCase().split(/\W+/)));
let maxSim = 0; for (let i = 0; i < toks.length; i++) for (let j = i + 1; j < toks.length; j++) { const a = toks[i], b = toks[j]; let n = 0; for (const x of a) if (b.has(x)) n++; maxSim = Math.max(maxSim, n / (a.size + b.size - n)); }
ok(maxSim < CONFIG.retrieve.dupSim, 'MMR keeps near-duplicates out', `max pairwise token Jaccard ${maxSim.toFixed(2)}`);
ok(sc.every((r) => /\d{4}|today|yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun/.test(r.when)), 'memories carry real dates, not bare "Ddd HH:MM"', sc[3]?.when);
const deep = q('mackerel Ren Sakana-ya fresh', 6);
ok(deep.some((r) => r.archived), 'archived memories come back on a strong cue (deep recall)', `${deep.filter((r) => r.archived).length} from the archive`);
t0 = performance.now(); for (let i = 0; i < 50; i++) C.m.retrieve({ query: ['rain broth', 'Omar', 'tram late', 'river walk'][i % 4], k: 6, purpose: 'decide', reinforce: false }); const rMs = (performance.now() - t0) / 50;
ok(rMs < 25, 'retrieval cost', `${rMs.toFixed(1)} ms per call over ${C.m.size.episodes} episodes`);

// ---------------------------------------------------------------- 3. identity: selfContext replaces the story
console.log('\n3. identity: core self + chapters + lately (no nightly story rewrite)');
const sc1 = C.m.selfContext('plan');
console.log(sc1.split('\n').map((l) => `    ${l}`).join('\n'));
ok(/\b6[1-3]\b/.test(sc1) && sc1.includes(D.duration(1, D.lifeDayOf(state.body.gameTime))) && !/after a year of recovery, I now/i.test(sc1), 'durations computed from dates (2023-04-03 → 2026-12-01)');
ok(sc1.length <= 1300, 'plan context within budget', `${sc1.length} chars`);
ok(/Lately/.test(sc1), "'lately' present");
const story = state.mind.story;
ok(!sc1.includes(story.slice(0, 60)), 'the old rewritten story is not identity any more (archived as a version)');

// ---------------------------------------------------------------- 4. lifecycle in a 30-day life
console.log('\n4. lifecycle: 30 game days (decay, recall, consolidation, archive, chapters)');
const mkSim = (tag) => { const d = tmp(tag); fs.cpSync(dirA, d, { recursive: true }); const s = make(d); s.m.load(s.store.read('memory'), { t: state.body.gameTime }); return { ...s, dir: d }; };
const S1 = mkSim('S1');
const start = Math.ceil(state.body.gameTime / 24) * 24 + 6;
const idsBefore = new Set(S1.m._debug.eps.keys());
const archLines = [];
let lastArch = lines(path.join(S1.dir, 'memory-archive.jsonl')), lastEps = S1.m.size.episodes, mono = true;
t0 = performance.now();
const sim = runSim(S1.m, { t0: start, days: 30, onDay: () => {
  const a = lines(path.join(S1.dir, 'memory-archive.jsonl')), e = S1.m.size.episodes;
  if (a < lastArch || e < lastEps) mono = false; lastArch = a; lastEps = e; archLines.push(a);
} });
const simMs = performance.now() - t0;
S1.store.write('memory', S1.m.serialize());
const ms = sim.tickMs.slice().sort((a, b) => a - b), mean = ms.reduce((a, b) => a + b, 0) / ms.length;
console.log(`  ${sim.tickMs.length} ticks in ${(simMs / 1000).toFixed(1)} s · tick mean ${mean.toFixed(3)} ms, p99 ${ms[Math.floor(ms.length * 0.99)].toFixed(2)} ms, max ${ms.at(-1).toFixed(1)} ms (nightly consolidation)`);
ok(mean < 2 && ms[Math.floor(ms.length * 0.99)] < 2, 'tick cost bounded (< 2 ms mean and p99)');
ok(ms.at(-1) < 100, 'nightly consolidation tick bounded', `${ms.at(-1).toFixed(1)} ms`);
ok(mono, 'no deletion: episode count and archive file only grow', `archive ${archLines[0]} → ${archLines.at(-1)} lines`);
const S1r = make(S1.dir); S1r.m.load(S1r.store.read('memory'), { t: start + 30 * 24 });
ok([...idsBefore].every((id) => S1r.m.episode(id)), 'every earlier episode is still there after 30 days and a reload', `${idsBefore.size} checked`);
const ob = S1.m.observe();
ok(S1.m._debug.state().consolidation.count >= 29, 'a consolidation every night', `${S1.m._debug.state().consolidation.count} nights`);
ok(ob.counts.months >= 45 && ob.counts.years >= 4, 'past months/years written lazily (fallback without budget), Dec 2026 and 2026 closed', `${ob.counts.months} months, ${ob.counts.years} years`);
console.log(`    month: ${S1.m.chapter('month', '2023-04')?.text}`);
console.log(`    year:  ${S1.m.chapter('year', '2024')?.text}`);
const strengths = ob.decayCurves[0];
ok(strengths && strengths.R[0] > strengths.R[1] && strengths.R[1] > strengths.R[2] && strengths.R[2] > strengths.R[3], 'retention decays on a power curve (1 d > 1 w > 1 m > 1 y)', JSON.stringify(strengths?.R));
const one = [...S1.m._debug.hot.entries()].find(([id]) => S1.m.episode(id).imp >= 5);
if (one) { const [id, d] = one; const s0 = d.S; S1.m.retrieve({ query: S1.m.episode(id).text.slice(0, 40), k: 3, purpose: 'decide' }); ok(S1.m._debug.hot.get(id).S >= s0, 'recall reinforces (stability grows, recency resets)', `${s0} → ${S1.m._debug.hot.get(id).S}`); }
ok(ob.reconsolidation.every((r) => r.original && r.retold && r.original !== r.retold), 'reconsolidation keeps the original beside the retold version', `${ob.counts.retold} retold`);
if (ob.reconsolidation[0]) console.log(`    original: ${ob.reconsolidation[0].original.slice(0, 120)}\n    retold:   ${ob.reconsolidation[0].retold.slice(0, 120)} (${ob.reconsolidation[0].op})`);
ok(ob.repetition.story.rejected >= 25 && ob.repetition.reflection.rejected > 0, 'repetition guard rejects repeated stories / journals', JSON.stringify({ story: ob.repetition.story, reflection: { checked: ob.repetition.reflection.checked, rejected: ob.repetition.reflection.rejected } }));

// determinism: the same 30 days again from the same start → identical event stream and state
const S2 = mkSim('S2');
runSim(S2.m, { t0: start, days: 30 });
S2.store.write('memory', S2.m.serialize());
ok(JSON.stringify(S1.events.list) === JSON.stringify(S2.events.list), 'determinism: identical event streams', `${S1.events.list.length} events`);
ok(fileHash(path.join(S1.dir, 'memory.json')) === fileHash(path.join(S2.dir, 'memory.json')) && fileHash(path.join(S1.dir, 'memory-retold.jsonl')) === fileHash(path.join(S2.dir, 'memory-retold.jsonl')), 'determinism: identical state and retold files');
const src = ['index.mjs', 'text.mjs', 'dates.mjs', 'cues.mjs', 'emotion.mjs', 'backfill.mjs', 'grounding.mjs', 'autobio.mjs'].map((f) => fs.readFileSync(path.join(HERE, '..', 'memory', f), 'utf8')).join('\n');
const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
ok(!/Math\.random/.test(code) && !/Date\.now\(\)/.test(code) && !/new Date\(\)/.test(code), 'no Math.random / Date.now / new Date() in memory code');

// ---------------------------------------------------------------- 5. chapters through the budget (strict schema, fallback)
console.log('\n5. closePeriod via budget/llm with fallback');
const mkLlm = (json) => ({ chat: async () => ({ ok: true, json }) });
const grant = { request: () => true };
const L1 = mkSim('L1');
L1.m.load(L1.store.read('memory'), { t: state.body.gameTime });
const good = { title: 'Rain and the counter', summary: 'That month I worked the counter at Ramen Hoshi most days and talked with Omar Takahashi and Lena Watanabe about the broth. The rain came often. I walked by the river on my days off and kept my napkins folded into triangles. I saved what I could and ate at Izakaya Tsuki when I was too tired to cook. It was a steady, quiet month.', turning_points: [], people: ['Omar Takahashi', 'Lena Watanabe'], places: ['Ramen Hoshi'] };
const Lg = make(L1.dir, { llm: mkLlm(good), budget: grant });
Lg.m.load(Lg.store.read('memory'), { t: state.body.gameTime });
const pending = Lg.m._debug.state().chapters.pending.filter((p) => p.kind === 'month');
const target = pending[0];
for (let i = 0; i < 3 && Lg.m._debug.state().chapters.pending.includes(target); i++) { Lg.m.tick({ t: state.body.gameTime + i + 1.01, dt: 1.02, activity: { kind: 'home' } }); await new Promise((r) => setTimeout(r, 5)); }
const written = Lg.m.chapter('month', target.key);
ok(written?.src === 'llm', 'a month chapter written by the LLM through the budget', `${target.key}: ${written?.title}`);
const Lb = make(L1.dir, { llm: mkLlm({ title: 'x', summary: 'too short' }), budget: grant });
Lb.m.load(Lb.store.read('memory'), { t: state.body.gameTime });
const p2 = Lb.m._debug.state().chapters.pending.find((p) => p.kind === 'month' && p.k !== target.k);
for (let i = 0; i < 6; i++) { Lb.m.tick({ t: state.body.gameTime + i * 2 + 1.01, dt: 1.02, activity: { kind: 'home' } }); await new Promise((r) => setTimeout(r, 5)); }
ok(Lb.m.chapter('month', p2.key)?.src === 'extract', 'invalid LLM JSON → deterministic extractive fallback', p2.key);
const Lr = make(L1.dir, { llm: mkLlm(good), budget: { request: () => false } });
Lr.m.load(Lr.store.read('memory'), { t: state.body.gameTime });
const res = Lr.m.closePeriod('month', '2026-11', { now: true });
ok(res?.src === 'extract' && /November 2026/.test(res.text), 'closePeriod(now) writes the extractive chapter', clip(res?.text));

// ---------------------------------------------------------------- 6. module interface
console.log('\n6. interface');
const ctxHome = { t: start + 30 * 24 + 14, activity: { kind: 'home', placeId: 'home', place: 'home' }, weather: 'rain' };
const opts = S1.m.options(ctxHome);
ok(opts.length === 1 && opts[0].id === 'reminisce', "option 'reminisce' at home");
const b = S1.m.begin(opts[0], ctxHome); S1.m.end(opts[0], { ...ctxHome, t: ctxHome.t + 0.5 });
ok(b?.minutes === 30 && S1.events.list.some((e) => e.type === 'memoryReminisce'), 'reminisce begins/ends with an event');
ok(S1.m.options(ctxHome).length === 0, 'once a day');
ok(S1.m.promptCard(ctxHome, 'plan').length <= 400 && typeof S1.m.perception(ctxHome).facts === 'object', 'promptCard ≤ 400 chars, perception shape');
const obs = S1.m.observe();
ok(obs.recalls.length && obs.fading && obs.chapters.length && obs.grounding && obs.core.text, 'observe(): strengths, fading, recalls, chapters, grounding, core');

console.log(`\n${pass} passed, ${fail} failed`);
function clip(s, n = 100) { return String(s || '').slice(0, n); }
process.exit(fail ? 1 : 0);
