// host.test.mjs — the Persistent Life wired into the real Mind and abstract body, in-process, on a COPY of the real
// state (a fake clock, a recording fake LLM). Asserts the migration invariants, the prompt shapes and JSON schemas the
// local model receives, module options end to end, money reconciliation and the read-only observer search.
//   node server/life/test/host.test.mjs [stateDir]   (stateDir holds state.json + log.txt; default: CONTRACT test data)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mind } from '../../../src/mind/Mind.js';
import { AbstractBody } from '../../abstract-body.mjs';
import { createHost } from '../host/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SRC = process.argv[2] || '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live';
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log(`  ✗ ${msg}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (!fs.existsSync(path.join(SRC, 'state.json'))) { console.log(`host.test: no test data at ${SRC} (skipped)`); process.exit(0); }

// ---- a copy of the real brain
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-test-'));
fs.copyFileSync(path.join(SRC, 'state.json'), path.join(dir, 'state.json'));
fs.copyFileSync(path.join(SRC, 'log.txt'), path.join(dir, 'log.txt'));
fs.writeFileSync(path.join(dir, 'archive.jsonl'), '');
const orig = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
const logBytes0 = fs.readFileSync(path.join(dir, 'log.txt'));
const town = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/town.json'), 'utf8'));

// ---- a fake clock: right after the save (no catch-up gap), then it runs as fast as we step it
let ms = orig.body.savedAt + 1000;
const now = () => ms;
const logLines = [];
const log = (s) => { logLines.push(String(s)); fs.appendFileSync(path.join(dir, 'log.txt'), `2099-01-01 00:00:00 | --- --:-- | ${s}\n`); };

// ---- a recording fake LLM (every prompt is kept and checked)
const prompts = [];
const taskOf = (messages) => { const u = messages[messages.length - 1].content, sys = messages[0]?.content || ''; const m = u.match(/## Task: ([^\n(]+)/); if (m) return m[1].trim(); if (/diary line for/.test(sys)) return 'npcLife'; if (/memoir/.test(sys)) return 'chapter'; return /Say your first line/.test(u) ? 'npcOpener' : 'npc'; };
const fake = {
  log: (s) => log(s), async budget() { return { small: { remaining: 800 }, big: { remaining: 800 } }; },
  async chat({ messages, json }) {
    const t = taskOf(messages), u = messages[messages.length - 1].content;
    prompts.push({ t, u, sys: messages[0]?.content || '', json });
    let j;
    if (t.startsWith('plan')) { const life = ((u.match(/Things I could also do today \(ids\): ([^\n]+)/) || [])[1] || '').split(', ').filter(Boolean); j = { thought: 'Okay.', mood: 'steady', focus: 'the chores', blocks: [{ from: '08:00', to: '09:00', do: life[0] || 'home', intent: 'first thing' }, { from: '09:00', to: '12:00', do: 'home', intent: 'rest' }, { from: '12:00', to: '13:00', do: 'eat', intent: 'lunch' }, { from: '13:00', to: '22:30', do: life[1] || 'park', intent: 'afternoon' }, { from: '23:00', to: '06:00', do: 'sleep', intent: 'bed' }] }; }
    else if (t.startsWith('what next')) { const ids = [...u.matchAll(/^- (\S+(?::[^—\n]+?)?) — /gm)].map((m) => m[1].trim()); j = { thought: 'Right.', choice: ids[0] || 'home', hours: 1, say: null }; }
    else if (t.startsWith('lying in bed')) { j = { journal: `Day ${prompts.length}: a quiet one at the counter.`, day_summary: 'Work and home.', insights: [{ text: `Small things add up (${prompts.length}).`, importance: 5 }], beliefs: ['I do better with routine.'], goals: [], people: [{ name: 'Totally Invented Person', how: 'met today', feeling: 2, notes: 'x' }], tomorrow: 'Same again.' }; if (/"think_over":/.test(u)) j.think_over = { explanation: 'I was tired.', alternatives: [], beliefs: [], theory: null, feeling: null, lesson: null, noChange: true }; }
    else if (t.startsWith('remember what I did')) j = { summary: 'Shifts and sleep.', moments: [], extra_spent: 0, people: [], needs: { hunger: 0.5, energy: 0.6, social: 0.5, fun: 0.4 }, thought: 'Hm.' };
    else if (t.startsWith('say something')) j = { thought: 'hi', say: 'Cold one today, yo.' };
    else if (t.startsWith('reply')) j = { thought: 'ok', say: 'Sure, see you at ten tomorrow.', feeling_change: 0.1, learned: null, plans: [] };
    else if (t === 'npcLife') j = { note: 'A steady day at work; I was tired by the end.', mood: 'tired', mood_shift: -0.05, takeshi_feeling_shift: 0, tell: null };
    else if (t === 'chapter') j = { title: 'A quiet stretch', summary: 'I worked my shifts at the counter and kept to my small routines. Some days were long and some were short. I cooked a little at home, walked by the river when the weather allowed, and talked with the people I work with. Nothing dramatic happened, and that was a comfort in its own way.', turning_points: [], people: [], places: [] };
    else j = { say: 'Oh, hi! Busy today.' };
    return { ok: true, content: JSON.stringify(j), json: j };
  },
};

// ---- boot exactly as the server does
const body = new AbstractBody({ town, saved: orig.body, now });
let mindRnd = Math.random;
const archived = [];
const mind = new Mind({ llm: fake, body, opts: { dailyCalls: 12, now, sleepMs: async () => {}, rnd: () => mindRnd(), archive: (o) => archived.push(o) } });
ok(mind.restore(orig.mind), 'restore() loads the saved mind');
const t0 = Date.now();
const host = createHost({ brainDir: dir, town, body, mind, log, paths: { log: path.join(dir, 'log.txt'), state: path.join(dir, 'state.json'), archive: path.join(dir, 'archive.jsonl') } });
const bootMs = Date.now() - t0;
body.attachLife(host); mind.attachLife(host.mindApi); mindRnd = host.rngFor('mind');
await mind.init(orig.mind, { realGapMs: 1000, gameGapHours: 0.01 });
body.attachMind(mind);
console.log(`  host boot ${bootMs} ms (memory backfill ${host.loadInfo.memory.ms} ms)`);

// ---- 1. migration invariants
const st = mind.serialize();
ok(st.v === 1, 'top-level v stays 1 (the boot gate)');
ok(st.schema === 2 && st.migrated?.fp === `${orig.mind.identity.name}|${orig.mind.born}`, 'mind schema 2, fingerprinted to identity + born');
ok(eq(st.identity, orig.mind.identity), 'identity unchanged');
ok(eq(st.beliefs, orig.mind.beliefs), 'beliefs unchanged');
ok(eq(st.goals, orig.mind.goals), 'goals unchanged');
ok(eq(st.rels, orig.mind.rels), 'rels unchanged');
ok(eq(st.possessions, orig.mind.possessions), 'possessions unchanged');
ok(st.story === orig.mind.story, 'story kept (frozen), not deleted');
const memK = (m) => `${m.t}|${m.k}|${m.text}`;
const memNow = new Set(st.mem.map(memK));
ok(orig.mind.mem.every((m) => memNow.has(memK(m))), 'every saved memory still in the working set');
ok(st.wallet === orig.mind.wallet, `wallet unchanged at boot (${st.wallet} vs ${orig.mind.wallet})`);
ok(JSON.stringify(st).length < 60000, `mind state under 60 KB (${JSON.stringify(st).length})`);
// a second migration pass is a no-op (idempotent)
const before = JSON.stringify(mind.st); mind._migrate(mind._clock()); ok(JSON.stringify(mind.st) === before, 'mind migration idempotent');
ok(Object.values(host.loadInfo).every((x) => x.seeded), 'every module seeded on first run');
const mem = host.mods.memory;
ok(mem.size.episodes > 5000, `memory backfilled from log.txt (${mem.size.episodes} episodes)`);

// ---- 2. step two game days
const wanderSeen = new Map();   // wander's options as the Mind receives them (sampled every game hour)
const step = async (hours) => {
  const n = Math.ceil(hours / 0.02);
  for (let i = 0; i < n; i++) {
    ms += 0.02 * 30000;   // 0.02 game h
    body.tick(0.6); mind.update(0.6); host.tick();
    if (i % 50 === 0) for (const o of host.options()) if (o.life?.mod === 'wander' && !wanderSeen.has(o.id)) wanderSeen.set(o.id, { o, byId: host.optionById(o.id), goal: body.goalFor({ id: o.id, hours: 0.5 }), inBody: body.options().find((x) => x.id === o.id) || null });
    if (i % 5 === 0) await new Promise((r) => setImmediate(r));
  }
};
await step(48);
const opts = body.options();
ok(opts.some((o) => o.life), 'life options merged into the body\'s options');
ok(new Set(opts.map((o) => o.id)).size === opts.length, 'option ids unique (module options replace plain ones)');
const kinds = new Set(host.events.recent({ type: 'activityStart', limit: 500 }).map((e) => e.effects.kind));
ok(kinds.size >= 4, `varied activities over two days (${[...kinds].join(', ')})`);

// ---- 2b. mind-wandering (wander): its options reach the Mind through norm(), the native ones are the body's own goals
ok(host.hub.names().includes('wander'), 'wander registered with the other modules');
const ws = [...wanderSeen.values()];
console.log(`  wander: ${ws.length} options seen (${ws.slice(0, 4).map((x) => x.o.id).join(', ')}) · ${host.events.recent({ type: 'idea', limit: 100 }).length} ideas · ${JSON.stringify(host.mods.wander.observe().stats)}`);
ok(ws.length >= 1, 'wander options reach the host option list');
ok(ws.every((x) => x.o.life.pos && Number.isFinite(x.o.minutes) && x.o.kind === x.o.life.src.kind), 'every wander option normalised with a position, real trip minutes and its own kind');
ok(ws.filter((x) => x.o.native).every((x) => !x.byId && x.goal && x.goal.kind !== 'think' && !x.goal.life && x.inBody && !x.inBody.life), 'native ones (visit:/eat:/…) are done by the body\'s own goal, not as life options');
ok(ws.filter((x) => !x.o.native).every((x) => x.byId && x.goal?.life), 'spot options are life options (begin/end through the host)');

const byT = (p) => prompts.filter((x) => x.t.startsWith(p));
const plan = byT('plan'), dec = byT('what next'), refl = byT('lying in bed');
ok(plan.length >= 1, `plan prompts sent (${plan.length})`);
for (const p of plan) {
  ok(/## Who I am/.test(p.u) && !/## My story so far/.test(p.u), 'plan: memory v2 self context replaces the story');
  ok(/\d{1,2} [A-Z][a-z]+ 20\d\d/.test(p.u) && /(winter|spring|summer|autumn)/.test(p.u), 'plan: the real date and season');
  ok(new RegExp(`${orig.mind.identity.name}, 6[0-9]`).test(p.u), 'plan: his derived age (60s), not 58');
  ok(/"blocks": \[/.test(p.u), 'plan: the blocks schema');
}
for (const p of dec) {
  const n = [...p.u.matchAll(/^- \S+.* — /gm)].length;
  ok(n >= 2 && n <= 24, `decide: an option list (${n})`);
  ok(/"choice": string/.test(p.u), 'decide: the choice schema');
}
for (const p of refl) {
  ok(!/"story": string/.test(p.u), 'reflect: no story field with a life');
  if (/## Something I keep turning over/.test(p.u)) ok(/"think_over":/.test(p.u), 'reflect: psyche item rides in the same call');
}
const reply = byT('reply');
for (const p of reply) ok(/"plans": \[/.test(p.u), 'reply: the PLANS_SCHEMA in the follow-up JSON');
const npc = prompts.filter((x) => x.t === 'npc' || x.t === 'npcOpener');
for (const p of npc) ok(/JSON: \{"say": string/.test(p.u), 'npc: say schema');
ok(prompts.every((p) => p.json !== false), 'every request asks for JSON');
// the grounding gate kept the invented person out of his people
ok(!Object.values(mind.st.rels).some((r) => /Totally Invented/.test(r.name)), 'grounding: an invented person never enters the rels');
// no new LLM task kinds: the same prompt shapes and budget kinds as before wander existed (ideas and dreams are templated)
const KNOWN_TASKS = /^(the|lying|plan|what|say|npc|npcLife|npcOpener|reply|remember|chapter|identity)$/;
ok(prompts.every((p) => KNOWN_TASKS.test(p.t.split(' ')[0])), `no new LLM task kinds (${[...new Set(prompts.map((p) => p.t.split(' ')[0]))].join(', ')})`);
ok(Object.keys(host.stats.llm.byKind).every((k) => !/wander|idea|dream|explore/i.test(k)) && Object.keys(host.life.budget.stats()?.byKind || {}).every((k) => !/wander|idea|dream|explore/i.test(k)), 'no wander/idea/dream budget kinds');
// LLM calls per game day ≤ 14
const perDay = Object.values(mind.stats.byDay);
ok(perDay.every((n) => n <= 14), `≤ 14 LLM calls per game day (${perDay.join(', ')})`);

// ---- 4. money: the economy's books and the Mind's wallet agree
const eco = host.mods.economy.observe();
const recs = eco.reconciliation.days;
ok(recs.length >= 1 && recs.every((d) => d.ok), `economy day books balance (${recs.length} days)`);
ok(recs.every((d) => d.mindOk !== false), `the Mind's wallet agrees at every close (${recs.map((d) => d.mindOk).join(',')})`);
ok(eco.accounts.total === mind.st.wallet, `economy total = Mind wallet now (${eco.accounts.total} vs ${mind.st.wallet})`);

// ---- 5. the observer's search is read-only
const hotBefore = JSON.stringify([...mem._debug.hot.entries()].sort());
const res = host.memorySearch('scooter', 5);
ok(res.length > 0, 'memory search finds things');
ok(JSON.stringify([...mem._debug.hot.entries()].sort()) === hotBefore, 'memory search reinforces nothing (read-only)');

// ---- 6. presence stays valid for the watcher; files append-only; state sizes
const pr = body.presence();
ok(pr.v === 1 && ['clear', 'cloudy', 'rain'].includes(pr.clock.weather) && pr.resident?.name, 'presence valid (weather clear|cloudy|rain)');
ok(pr.clock.date && pr.clock.season, 'presence.clock carries date and season');
const logNow = fs.readFileSync(path.join(dir, 'log.txt'));
ok(logNow.subarray(0, logBytes0.length).equals(logBytes0), 'log.txt only appended');
host.save();
for (const n of host.hub.names()) { const sz = host.life.store.sizeOf(n); ok(sz > 0 && sz < 200 * 1024, `${n}.json ${sz} B (≤ 200 KB)`); }
ok(Object.keys(host.errors()).length === 0, `no life errors (${JSON.stringify(host.errors()).slice(0, 300)})`);

if (process.env.DUMP) { const p = prompts.find((x) => x.t.startsWith('plan')); for (const sec of p.u.split(/\n(?=## )/)) console.log(`    ${sec.length}\t${sec.slice(0, 50).replace(/\n/g, ' ')}`); }
// ---- 7. the local model path: every prompt shape as local-llm.mjs sends it. Only per-request options (temperature,
// num_predict) — never num_ctx or anything else that would make the shared Ollama reload the model; same model always.
{
  const { createLocalLlm } = await import('../../local-llm.mjs');
  const bodies = [];
  const fetchFake = async (url, o) => { if (/\/api\/chat$/.test(url)) bodies.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({ message: { content: '{"say":"ok"}' }, done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 }) }; };
  const L = createLocalLlm({ url: 'http://127.0.0.1:1', model: 'qwen3.5-text:9b', fetch: fetchFake, healthEveryMs: 1e12 });
  for (const p of prompts) await L.chat({ tier: 'small', messages: [{ role: 'system', content: p.sys }, { role: 'user', content: p.u }], json: true, maxTokens: 2400 });
  ok(bodies.length === prompts.length, `local-llm sent every prompt (${bodies.length}/${prompts.length})`);
  ok(bodies.every((b) => Object.keys(b.options).every((k) => k === 'temperature' || k === 'num_predict')), 'local-llm options: only temperature + num_predict (no num_ctx)');
  ok(bodies.every((b) => b.model === 'qwen3.5-text:9b' && b.keep_alive === -1 && b.format === 'json'), 'local-llm: one model, keep_alive -1, format json');
  const maxTok = Math.max(...prompts.map((p) => (p.u.length + p.sys.length) / 3.2));
  console.log(`  largest prompt ≈ ${Math.round(maxTok)} tokens (+ ≤ ${Math.max(...bodies.map((b) => b.options.num_predict))} out) vs OLLAMA_CONTEXT_LENGTH 98304`);
  ok(maxTok + 1600 < 98304 * 0.1, 'largest prompt + output well inside the live context (98,304)');
}
const sizes = {}; for (const p of prompts) { const k = p.t.split(' ')[0]; sizes[k] = Math.max(sizes[k] || 0, p.u.length + p.sys.length); }
console.log(`  max prompt chars: ${Object.entries(sizes).map(([k, v]) => `${k} ${v}`).join(', ')}`);
// the local model (local-llm.mjs) sets no num_ctx: Ollama's default window must hold prompt + output (~4 chars/token)
ok(Object.values(sizes).every((v) => v / 4 + 1600 < 8192), 'prompts + output fit an 8k context');
console.log(`  prompts: ${Object.entries(prompts.reduce((m, p) => ((m[p.t.split(' ')[0]] = (m[p.t.split(' ')[0]] || 0) + 1), m), {})).map(([k, v]) => `${k} ${v}`).join(', ')}`);
fs.rmSync(dir, { recursive: true, force: true });
console.log(`host.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
