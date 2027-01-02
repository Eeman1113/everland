// node server/life/test/wander.test.mjs
// Mind-wandering ideas and the curiosity map (server/life/wander), against the real psyche, memory, social and home
// modules seeded from the self-contained fixture of his saved mind (fixtures/takeshi-state-20261229.json). A 60-game-day
// simulation of his week (shifts, the tram, a bench after work, evenings at home, days off) asserts: determinism
// (byte-identical events and state on a second run), no unseeded chance or wall clock in the source, every idea caused
// and pointing at a legal option, the caps (≤ 3 a day, ≥ 2 game h apart, never asleep or at work), options that never
// beat body constraints or the shift, seeding that agrees with his saved mind, and a compact wander.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createPsyche } from '../psyche/index.mjs';
import { createMemory } from '../memory/index.mjs';
import { createSocial } from '../social/index.mjs';
import { createHome } from '../home/index.mjs';
import { createWander, CONFIG } from '../wander/index.mjs';
import { RECIPES } from '../home/recipes.mjs';
import { placeKey } from '../core/placekey.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOWN = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
const EXTRA = (() => { const j = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'data', 'places-extra.json'), 'utf8')); return Array.isArray(j) ? j : j.places || []; })();
const STATE = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'takeshi-state-20261229.json'), 'utf8'));
const MIND = STATE.mind;
const DAYS = +(process.env.WANDER_DAYS || 60);
let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) { pass++; console.log(`  ✓ ${msg}${extra ? ` — ${extra}` : ''}`); } else { fail++; console.log(`  ✗ ${msg}${extra ? ` — ${extra}` : ''}`); } };
const TMP = [];
process.on('exit', () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });
const nowMs = () => Number(process.hrtime.bigint() / 1000n) / 1000;

// ---------------------------------------------------------------- 0. source hygiene
console.log('\n0. source: no unseeded chance, no wall clock');
const SRC = path.join(HERE, '..', 'wander');
for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.mjs'))) {
  const code = fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/Math\.random|Date\.now|new Date\(|performance\.now/.test(code), `wander/${f}: no Math.random / Date.now / new Date(`);
}

// ---------------------------------------------------------------- the harness
const HOME = TOWN.resident.home, WORK = { x: TOWN.resident.work.x, z: TOWN.resident.work.z };
const BENCH = TOWN.places.find((p) => p.kind === 'bench'), PARK = TOWN.places.find((p) => p.kind === 'park'), CAFE = TOWN.places.find((p) => p.kind === 'cafe');
function scheduleAt(t) {
  const day = Math.floor(t / 24) + 1, h = ((t % 24) + 24) % 24, off = [0, 3].includes(day % 7);
  if (!off) {
    if (h < 6) return { kind: 'sleep', state: 'sleeping', place: 'home', pos: HOME };
    if (h < 6.6) return { kind: 'work', state: 'riding', travelMode: 'tram', legMode: 'ride', place: null, pos: { x: (HOME.x + WORK.x) / 2, z: (HOME.z + WORK.z) / 2 } };
    if (h < 16) return { kind: 'work', state: 'activity', place: 'Ramen Hoshi', pos: WORK };
    if (h < 16.5) return { kind: 'bench', state: 'riding', travelMode: 'tram', legMode: 'ride', place: null, pos: { x: (BENCH.x + WORK.x) / 2, z: (BENCH.z + WORK.z) / 2 } };
    if (h < 17.5) return { kind: 'bench', state: 'activity', place: 'a bench (Central Square)', pos: BENCH };
    if (h < 23) return { kind: 'home', state: 'indoors', place: 'home', placeId: 'home', pos: HOME };
    return { kind: 'sleep', state: 'sleeping', place: 'home', pos: HOME };
  }
  if (h < 8) return { kind: 'sleep', state: 'sleeping', place: 'home', pos: HOME };
  if (h < 12) return { kind: 'home', state: 'indoors', place: 'home', placeId: 'home', pos: HOME };
  if (h < 13) return { kind: 'cafe', state: 'indoors', place: CAFE.name, pos: CAFE };
  if (h < 15) return { kind: 'park', state: 'activity', place: 'Sakura Linear Park', pos: PARK };
  if (h < 23) return { kind: 'home', state: 'indoors', place: 'home', placeId: 'home', pos: HOME };
  return { kind: 'sleep', state: 'sleeping', place: 'home', pos: HOME };
}
function run({ days = DAYS, constraints = () => ({}), act = true, label = 'A' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `wander-${label}-`)); TMP.push(dir);
  const seed = `life|${MIND.identity.name}|${MIND.born}`;
  const life = createLife({ dir, seed, town: TOWN, log: () => {} });
  const mindView = () => MIND;
  const deps = (x) => life.deps({ mindView, ...x });
  const social = createSocial(deps({}));
  const psyche = createPsyche(deps({ people: { find: (n) => { try { return social.people?.find?.(n) || null; } catch { return null; } } } }));
  const memory = createMemory(deps({}));
  const home = createHome(deps({}));
  let cur = null;
  const hostOptions = () => [...(social.options(cur) || []), ...(home.options?.(cur) || [])];
  const wander = createWander(deps({ travel: (pos) => Math.round(Math.hypot(pos.x - cur.pos.x, pos.z - cur.pos.z) / 9), placesExtra: () => EXTRA, hostOptions, constraints }));
  const mods = [home, social, psyche, memory, wander];
  for (const m of mods) life.hub.register(m);
  const t0 = Math.ceil(MIND.lastT / 24) * 24 + 0.001;
  const ctxAt = (t, dt) => {
    const a = scheduleAt(t);
    return { t, dt, clock: life.calendar.at(t), weather: { state: 'cloudy' }, activity: { ...a, placeId: a.placeId || null, indoors: a.state === 'indoors' }, pos: { x: a.pos.x, z: a.pos.z },
      needs: { energy: 0.7, social: 0.5, fun: 0.5, hunger: 0.4 }, wallet: MIND.wallet, mind: MIND, body: { energy: 0.7, pain: 0.05 } };
  };
  cur = ctxAt(t0, 0);
  life.events.on((ev) => { for (const m of mods) { try { m.onEvent?.(ev, cur); } catch (e) { console.log('  onEvent error', m.name, e.message); } } });
  for (const m of mods) m.load(null, cur);
  const seededKnown = wander._state().known.length;
  let last = null, tickMs = 0, ticks = 0, maxMs = 0;
  const acted = [];
  const DT = 0.1;
  for (let t = t0; t < t0 + days * 24; t += DT) {
    cur = ctxAt(t, DT);
    const a = cur.activity, sig = `${a.kind}|${a.state}|${a.place}`;
    if (sig !== last) { last = sig; if (a.state !== 'riding') life.events.emit({ type: 'activityStart', t, actors: ['takeshi'], place: a.place, causes: [], effects: { kind: a.kind, place: a.place }, perceived: true, text: `${a.kind} — ${a.place}` }); }
    for (const m of mods) {
      const s = nowMs();
      m.tick(m.name === 'psyche' ? { ...cur, needs: { energy: 0.7, social: 0.5, fun: 0.5 } } : cur);
      if (m.name === 'wander') { const d = nowMs() - s; tickMs += d; ticks++; if (d > maxMs) maxMs = d; }
    }
    // on a day off at the park, he sometimes follows one of his ideas (the option the module offers)
    const h = ((t % 24) + 24) % 24;
    if (act && a.kind === 'park' && h >= 14.0 && h < 14.1) {
      const os = wander.options(cur).filter((o) => o.idea);
      if (os[0]) { acted.push(os[0].id); life.events.emit({ type: 'activityStart', t: t + 0.01, actors: ['takeshi'], place: os[0].place, causes: [], effects: { kind: os[0].kind, place: os[0].place, optionId: os[0].id }, perceived: true, text: os[0].label }); }
    }
  }
  life.store.write('wander', wander.serialize());
  const evBytes = fs.readFileSync(path.join(dir, 'events.jsonl')), stBytes = fs.readFileSync(path.join(dir, 'wander.json'));
  return { evBytes, stBytes, dir, life, wander, memory, psyche, social, t0, seededKnown, acted, tickAvg: tickMs / Math.max(1, ticks), tickMax: maxMs };
}

// ---------------------------------------------------------------- 1. seeding from his saved mind
console.log('\n1. seeding: the curiosity map from what he already knows');
const A = run({ label: 'A' });
const U = A.wander.universe();
const S0 = A.wander._state();
ok(A.seededKnown > 0, 'he starts knowing some of the town', `${A.seededKnown} of ${U.count + Object.keys(RECIPES).length}`);
const knownFromMind = Object.keys(MIND.places || {}).map((id) => U.byId.get(id) || U.byKey.get(U.byName.get(placeKey(id.split(':').slice(1).join(':'))))).filter(Boolean);
ok(knownFromMind.every((it) => A.wander.isKnown(it.key)), 'every real place in his saved mind is known to the map (no contradiction)', `${knownFromMind.length} places`);
ok(S0.known.every((k) => U.byKey.has(k) || k.startsWith('r:')), 'every known key is a real item of the town (or a real recipe)');
ok(A.wander.isKnown(`p:${placeKey('Ramen Hoshi')}`), 'his workplace is known');

// ---------------------------------------------------------------- 2. ideas: caused, legal, capped
console.log(`\n2. ideas over ${DAYS} game days`);
const ideas = A.life.events.recent({ type: 'idea', limit: 5000 });
const perDay = {}; for (const e of ideas) { const d = Math.floor(e.t / 24) + 1; perDay[d] = (perDay[d] || 0) + 1; }
const mean = ideas.length / DAYS;
console.log(`  ${ideas.length} ideas (${mean.toFixed(2)} a day) · stats ${JSON.stringify(S0.stats)}`);
for (const e of ideas.slice(0, 6)) console.log(`    ${e.id} ${e.effects.option} — ${e.text}  ← ${JSON.stringify(e.causes).slice(0, 180)}`);
ok(ideas.length > 0 && mean >= 0.5 && mean <= 3, 'between ½ and 3 ideas a day on average', mean.toFixed(2));
ok(Object.values(perDay).every((n) => n <= CONFIG.idea.maxPerDay), '≤ 3 ideas on any day', JSON.stringify(Object.values(perDay).reduce((m, n) => Math.max(m, n), 0)));
let gapOk = true; for (let i = 1; i < ideas.length; i++) if (ideas[i].t - ideas[i - 1].t < CONFIG.idea.minGapH - 1e-6) gapOk = false;
ok(gapOk, 'ideas at least 2 game hours apart');
const starts = A.life.events.recent({ type: 'activityStart', limit: 20000 });
const lyingOk = (e) => { if (scheduleAt(e.t).kind !== 'sleep') return true; const st = starts.filter((x) => x.t <= e.t).at(-1); return st?.effects?.kind === 'sleep' && e.t - st.t < CONFIG.idea.lyingAwakeH; };
ok(ideas.every((e) => scheduleAt(e.t).kind !== 'work' || scheduleAt(e.t).state === 'riding'), 'no idea while he works (only on the way)');
ok(ideas.every(lyingOk), 'no idea while asleep (only lying awake in the first minutes in bed)');
const causeOk = (e) => Array.isArray(e.causes) && e.causes.length >= 2 && e.causes.some((c) => c?.cond === 'drive') && e.causes.some((c) => typeof c === 'string' || ['memory', 'cue', 'dream', 'passing', 'here', 'recall', 'lonely'].includes(c?.cond));
ok(ideas.every(causeOk), 'every idea carries its causes (a memory, cue or scene, and the drive)');
const reg = A.social.people;
const legal = (id) => {
  if (U.byId.has(id)) return true;
  const [k, ...r] = id.split(':'), rest = r.join(':');
  if (['call', 'visit', 'message'].includes(k)) return !!reg.get(rest);
  if (k === 'cook') return !!RECIPES[rest];
  if (k === 'gym' || k === 'library') return EXTRA.some((x) => x.id === rest && x.kind === k);
  return false;
};
ok(ideas.every((e) => legal(e.effects.option)), 'every idea points at a legal option id', [...new Set(ideas.map((e) => e.effects.option.split(':')[0]))].join(', '));
const townNames = new Set([...TOWN.buildings.map((b) => b.name), ...TOWN.places.map((p) => p.name).filter(Boolean), ...TOWN.tramStops.map((s) => s.name), ...EXTRA.map((x) => x.name)]);
const quotedOk = ideas.every((e) => [...e.text.matchAll(/"([^"]+)"/g)].every((m) => townNames.has(m[1])));
ok(quotedOk, 'every building an idea names stands in the town');
const live = S0.ideas.filter((x) => x.status !== 'live');
ok(S0.stats.acted > 0 && live.some((x) => x.status === 'acted') && live.some((x) => x.status === 'faded'), 'some ideas acted on, some forgotten (archived)', `acted ${S0.stats.acted}, faded ${S0.stats.faded}`);
const arch = fs.existsSync(path.join(A.dir, 'wander-ideas.jsonl')) ? fs.readFileSync(path.join(A.dir, 'wander-ideas.jsonl'), 'utf8').trim().split('\n').length : 0;
ok(arch === S0.stats.acted + S0.stats.faded, 'every outcome appended to wander-ideas.jsonl', `${arch}`);
const actedEv = A.life.events.recent({ type: 'ideaActed', limit: 500 });
ok(actedEv.every((e) => e.causes.some((c) => typeof c === 'string' && A.life.events.get(c)?.type === 'idea')), 'an acted idea links back to the idea event');
const pend = A.psyche.observe().expectations;
ok([...pend.pending, ...pend.resolved].some((x) => String(x.about).startsWith('idea:')), 'an acted idea becomes an expectation (psyche)');

// ---------------------------------------------------------------- 3. options: explore, time windows, constraints
console.log('\n3. options');
const w = A.wander;
const t = A.t0 + DAYS * 24 + 24 * ((7 - ((Math.floor((A.t0 + DAYS * 24) / 24) + 1) % 7)) % 7) + 10;   // a Sunday (day off), 10:00
const ctxOff = { t, dt: 0.1, clock: A.life.calendar.at(t), weather: { state: 'cloudy' }, activity: { kind: 'home', state: 'indoors', place: 'home', placeId: 'home' }, pos: { x: HOME.x, z: HOME.z }, wallet: 100000, needs: {} };
w.tick(ctxOff);
const offered = w.options(ctxOff);
console.log(`  day off 10:00: ${offered.map((o) => `${o.id} (${o.trip} min)`).join(', ')}`);
ok(offered.length >= 1 && offered.length <= CONFIG.explore.perHour + CONFIG.idea.liveMax, 'explore options offered on a day off', `${offered.length}`);
ok(offered.every((o) => o.pos && Number.isFinite(o.pos.x) && (o.native ? /^(visit|eat|cafe|shop):/.test(o.id) : /^(river|garden|park|square|bench|shrine):/.test(o.id))), 'every option has a position and a form the body or the host can do');
ok(offered.every((o) => !w.isKnown(o.item) || o.idea), 'explore options are places he has never been');
const bus = TOWN.places.filter((p) => ['eat', 'cafe', 'shop'].includes(p.kind)).map((p) => `${p.kind}:${p.name}`);
ok(offered.filter((o) => /^(eat|cafe|shop):/.test(o.id)).every((o) => bus.includes(o.id)), 'eateries/cafés/shops offered are real town places (they pass the Mind\'s phantom-place filter)');
// the same hour on a workday, 20 minutes before the shift: nothing that would make him late
const tw = t + 24 - 10 + 6.4; const ctxW = { ...ctxOff, t: tw, clock: A.life.calendar.at(tw) };
ok(w.options(ctxW).length === 0, 'nothing offered just before the shift (never late for work)');
const late = t - 10 + 22.6; ok(w.options({ ...ctxOff, t: late, clock: A.life.calendar.at(late) }).length === 0, 'nothing offered at bedtime');
ok(w.options({ ...ctxOff, activity: { kind: 'sleep', state: 'sleeping' } }).length === 0, 'nothing offered while asleep');
const B = run({ days: 4, constraints: () => ({ mustRest: true }), act: false, label: 'B' });
const tb = B.t0 + 24 * 3 + 10;
ok(B.wander.options({ ...ctxOff, t: tb, clock: B.life.calendar.at(tb) }).length === 0, 'with mustRest (body constraints) no idea or explore option is offered');

// ---------------------------------------------------------------- 4. determinism & size & cost
console.log('\n4. determinism, size, tick cost');
const A2 = run({ label: 'A2' });
ok(A.evBytes.equals(A2.evBytes), 'same inputs → byte-identical event stream', `${A.evBytes.length} B`);
ok(A.stBytes.equals(A2.stBytes), 'same inputs → identical wander.json');
const kb = fs.statSync(path.join(A.dir, 'wander.json')).size / 1024;
ok(kb <= 200, `wander.json ≤ 200 KB after ${DAYS} days`, `${kb.toFixed(1)} KB`);
ok(A.tickAvg < 2, 'wander tick < 2 ms on average', `${A.tickAvg.toFixed(3)} ms avg, ${A.tickMax.toFixed(1)} ms max`);
// reload: a saved state loads without seeding again and keeps what he knows
const W2 = createWander({ town: TOWN, placesExtra: () => EXTRA });
W2.load(JSON.parse(fs.readFileSync(path.join(A.dir, 'wander.json'), 'utf8')), { t: A.t0 });
ok(W2._state().known.length === S0.known.length && W2._state().ideas.length === S0.ideas.length, 'reload keeps the map and the ideas (no reseed)');
const obs = A.wander.observe();
ok(obs.coverage?.building?.total === TOWN.buildings.length && obs.weeks.length >= 8, 'observe(): coverage per type and weekly series', `buildings ${obs.coverage.building.known}/${obs.coverage.building.total}, weeks ${obs.weeks.length}`);
console.log(`  weekly: ${obs.weeks.map((x) => `${x.ideas}/${x.acted}/${x.learned}`).join(' ')}`);

console.log(`\nwander.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
