#!/usr/bin/env node
// ground-eval: run the grounding gate (v2) over every LLM output in a life log and write a precision report.
//
//   node server/life/memory/tools/ground-eval.mjs --log <clone>/log.txt --state <clone>/state.json \
//        [--autobio <clone>/life/memory-autobio.jsonl] [--mode deterministic|fixture|llm] [--max-calls 40] \
//        [--out ./ground-eval-report.json] [--no-social]
//   env: LOCAL_LLM_URL (http://127.0.0.1:11434) · LOCAL_LLM_MODEL (qwen3.5-text:9b) · BRAIN_DIR (refused as input/output)
//
// Safety: it only READS the given files; all memory state is built in a fresh temp dir and deleted afterwards; it refuses
// any path inside $BRAIN_DIR (run it on a clone, never on the live brain). In llm mode it talks to the local model through
// server/local-llm.mjs (one request at a time, the one configured model, think:false, format json, no num_ctx) and stops
// after --max-calls adjudication calls.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory } from '../index.mjs';
import { loadCore } from '../devkit.mjs';
import { collect } from './corpus.mjs';
import { fixtureLlm, loadFixture, fixtureVerdict } from './fixture-llm.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const arg = (k, d = null) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const logPath = arg('log'), statePath = arg('state'), autobioPath = arg('autobio'), mode = arg('mode', 'deterministic');
const maxCalls = +arg('max-calls', 40), outPath = path.resolve(arg('out', path.join(process.cwd(), 'ground-eval-report.json')));
if (!logPath || !statePath) { console.error('usage: ground-eval.mjs --log <log.txt> --state <state.json> [--autobio <memory-autobio.jsonl>] [--mode deterministic|fixture|llm] [--max-calls N] [--out file]'); process.exit(2); }
const brain = process.env.BRAIN_DIR ? path.resolve(process.env.BRAIN_DIR) : path.join(ROOT, '.everland-brain');
for (const p of [logPath, statePath, autobioPath, outPath].filter(Boolean)) {
  const r = path.resolve(p);
  if (r === brain || r.startsWith(brain + path.sep)) { console.error(`refused: ${p} is inside the live BRAIN_DIR (${brain}). Copy the files to a clone first.`); process.exit(3); }
}
if (!['deterministic', 'fixture', 'llm'].includes(mode)) { console.error(`unknown --mode ${mode}`); process.exit(2); }

const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const town = JSON.parse(fs.readFileSync(arg('town', path.join(ROOT, 'server', 'town.json')), 'utf8'));
const log = fs.readFileSync(logPath, 'utf8');
const autobio = autobioPath && fs.existsSync(autobioPath) ? fs.readFileSync(autobioPath, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ground-eval-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const core = await loadCore();
const svc = core.make(tmp);
const mods = new Map(), hub = { get: (n) => mods.get(n) };
if (!flag('no-social')) {
  try { const { createSocial } = await import('../../social/index.mjs'); const soc = createSocial({ ...svc, town, hub, mindView: () => state.mind }); soc.load(null, { t: state.body?.gameTime, mind: state.mind }); mods.set('social', soc); }
  catch (e) { console.error(`social registry unavailable (${e.message}); using the fallback registry`); }
}
let llm = null, calls = 0;
const fx = fs.existsSync(path.join(HERE, 'fixtures', 'ground-verdicts.json')) ? loadFixture() : null;
if (mode === 'fixture') llm = fixtureLlm(fx);
if (mode === 'llm') {
  const { createLocalLlm } = await import(path.join(ROOT, 'server', 'local-llm.mjs'));
  const local = createLocalLlm({ url: process.env.LOCAL_LLM_URL || 'http://127.0.0.1:11434', model: process.env.LOCAL_LLM_MODEL || 'qwen3.5-text:9b', autoHealth: false });
  llm = { chat: async ({ messages, maxTokens, temperature }) => { const r = await local.chat({ tier: 'small', messages, json: true, maxTokens, temperature }); return r?.ok ? r : null; } };
}
const budget = { request: () => { if (calls >= maxCalls) return false; calls++; return true; } };
const m = createMemory({ ...svc, town, hub, llm, budget: llm ? budget : null, mindView: () => state.mind });
m.load(null, { t: state.body?.gameTime, backfill: { log, state } });

const corpus = collect({ log, autobio, epoch: state.body?.hosted?.epoch || null, born: state.mind?.born ?? 7.25, name: state.mind?.identity?.name });
const report = { mode, at: new Date().toISOString(), outputs: corpus.length, byPurpose: {}, withCandidates: 0, adjudicated: 0, calls: 0, certain: [], llm: [], unverified: 0, precision: {} };
for (const c of corpus) report.byPurpose[c.purpose] = (report.byPurpose[c.purpose] || 0) + 1;
const t0 = Date.now();
for (const c of corpus) {
  const ctx = { t: c.t, day: c.day, purpose: c.purpose, window: c.window };
  const first = m.check(c.input, ctx, { quiet: true });
  if (first.candidates.length) report.withCandidates++;
  const res = llm && first.candidates.length && calls < maxCalls ? await m.checkAsync(c.input, ctx) : first;
  if (res !== first) report.adjudicated++;
  report.unverified += res.unverified.length;
  for (const r of res.rejected) {
    const row = { id: c.id, purpose: c.purpose, kind: r.kind, text: r.text, reason: r.reason, action: r.action, to: r.to ?? null, by: r.by, confidence: r.confidence };
    if (r.by === 'llm') { const lab = fx ? fixtureVerdict(fx, r.text, r.kind) : null; row.label = lab?.truth ?? null; report.llm.push(row); } else report.certain.push(row);
  }
}
report.calls = calls; report.ms = Date.now() - t0;
const lab = report.llm.filter((r) => r.label);
report.precision = {
  certain: { n: report.certain.length, note: 'certain verdicts: review the list by hand (each one cites the record it rests on)' },
  llm: { n: report.llm.length, labelled: lab.length, true: lab.filter((r) => r.label === 'true').length, false: lab.filter((r) => r.label === 'false').length, unverifiable: lab.filter((r) => r.label === 'unverifiable').length,
    // a rewrite is justified only by a real error: 'false' and 'unverifiable' labels both count against it
    precision: lab.length ? +(lab.filter((r) => r.label === 'true').length / lab.length).toFixed(3) : null,
    note: 'labels come from fixtures/ground-verdicts.json (truth: true / false / unverifiable); unlabelled spans are listed for review' },
};
fs.writeFileSync(outPath, JSON.stringify(report, null, 1));
console.log(`${mode}: ${report.outputs} outputs · ${report.withCandidates} with candidates · ${report.adjudicated} adjudicated in ${calls} calls · ${report.certain.length} certain + ${report.llm.length} llm rejections · ${report.unverified} unverified · ${report.ms} ms → ${outPath}`);
