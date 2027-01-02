// node server/life/test/memory-recall.test.mjs
// Involuntary (cue-triggered) recall over a 30-game-day life: frequency ≈ 3–5 a day awake (Berntsen & Rasmussen),
// every recall caused by a cue of the scene, never while asleep, refractory gaps respected, deterministic.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory, CONFIG } from '../memory/index.mjs';
import { loadCore, runSim, routineAt } from '../memory/devkit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/';
const LIVE = process.env.LIFE_TEST_DATA ? process.env.LIFE_TEST_DATA.replace(/\/?$/, '/') : fs.existsSync(SCRATCH + 'live/state.json') ? SCRATCH + 'live/' : SCRATCH + 'gate/'; // LIFE_TEST_DATA=<dir with state.json + log.txt> overrides // the CONTRACT test-data copy, else the 2026-12-29 gate snapshot
const LOG = path.join(LIVE, 'log.txt'), STATE = path.join(LIVE, 'state.json');
const town = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else fail++; console.log(`  ${c ? '✓' : '✗'} ${msg}${extra ? ` — ${extra}` : ''}`); };
if (!fs.existsSync(LOG) || !fs.existsSync(STATE)) { console.log('test data missing; skipping'); process.exit(0); }
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const log = fs.readFileSync(LOG, 'utf8');
const core = await loadCore();

const TMP = [];
process.on('exit', () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-r-')); TMP.push(base);
{ const svc = core.make(base); const m = createMemory({ ...svc, town, mindView: () => state.mind }); m.load(null, { t: state.body.gameTime, backfill: { log, state } }); svc.store.write('memory', m.serialize()); }
function run(tag, days = 30) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mem-r-${tag}-`));
  TMP.push(dir); fs.cpSync(base, dir, { recursive: true });
  const svc = core.make(dir);
  const m = createMemory({ ...svc, town, mindView: () => state.mind });
  m.load(svc.store.read('memory'), { t: state.body.gameTime });
  const t0 = Math.ceil(state.body.gameTime / 24) * 24 + 6;
  const sim = runSim(m, { t0, days });
  return { m, svc, sim, t0 };
}

console.log('1. thirty game days of his routine (Dec 2026)');
const A = run('A');
const total = A.sim.recalls.length, perDay = total / 30;
const counts = Array.from({ length: 30 }, (_, i) => A.sim.recallsPerDay[Math.floor(A.t0 / 24) + 1 + i] || 0);
console.log(`  ${total} involuntary recalls · ${perDay.toFixed(2)} per day · per-day counts ${counts.join(' ')}`);
ok(perDay >= 3 && perDay <= 5, 'about 3–5 involuntary memories a day', perDay.toFixed(2));
ok(Math.max(...counts) <= CONFIG.recall.maxPerDay, 'never more than the daily cap', `max ${Math.max(...counts)}`);
const recalls = A.svc.events.list.filter((e) => e.type === 'memoryRecall');
ok(recalls.length === total && recalls.every((e) => e.causes.length && e.causes.every((c) => c.cond === 'cue')), 'every recall is an event whose causes are the matching cues');
ok(recalls.every((e) => routineAt(e.t).activity.kind !== 'sleep'), 'none while asleep');
let minGap = Infinity; for (let i = 1; i < recalls.length; i++) minGap = Math.min(minGap, recalls[i].t - recalls[i - 1].t);
ok(minGap >= CONFIG.recall.minGapH - 1e-6, 'refractory gap between recalls', `min ${minGap.toFixed(2)} h`);
const cats = {}; for (const r of A.sim.recalls) for (const c of r.cues) { const k = c.split(':')[0]; cats[k] = (cats[k] || 0) + 1; }
console.log(`  cue categories: ${JSON.stringify(cats)}`);
ok(cats.person > 0 && cats.place > 0 && (cats.music || 0) + (cats.anniversary || 0) > 0, 'people, places, music and dates all trigger memories');
const deep = A.sim.recalls.filter((r) => r.deep).length;
ok(deep > 0, 'some come back from the archive ("it came back to me")', `${deep} deep`);
const old = A.sim.recalls.filter((r) => A.m.episode(r.id).t < A.t0 - 24 * 365).length;
ok(old > 0, 'years-old memories surface', `${old} older than a year`);
console.log('  examples:');
for (const r of A.sim.recalls.filter((x, i) => i % Math.max(1, Math.floor(total / 6)) === 0).slice(0, 6)) {
  const e = A.m.episode(r.id);
  console.log(`    day ${Math.floor(r.t / 24) + 1} ${String(Math.floor(r.t % 24)).padStart(2, '0')}h · cues ${r.cues.filter((c) => !/^(tod|season):/.test(c)).join(', ')} → ${new Date(Date.UTC(2023, 3, 3) + (e.day - 1) * 864e5).toISOString().slice(0, 10)}: ${e.text.slice(0, 90)}`);
}
const line = recalls.find((e) => e.line)?.line;
ok(line && line.startsWith('[memory] '), 'the log line uses the [memory] prefix', line?.slice(0, 120));
const per = A.m.perception({ t: recalls.at(-1).t + 0.2 });
ok(per.facts.length === 1 && /memory came back/.test(per.facts[0]), 'perception: the surfaced memory, for a while after', per.facts[0]?.slice(0, 120));

console.log('\n2. determinism');
const B = run('B');
ok(JSON.stringify(A.sim.recalls) === JSON.stringify(B.sim.recalls), 'the same 30 days recall the same memories at the same moments');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
