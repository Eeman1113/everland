#!/usr/bin/env node
// =====================================================================================================
// resident-server.mjs — the resident, hosted: one citizen's life lived 24/7 by the Mind (src/mind/Mind.js) in an
// abstract body (server/abstract-body.mjs) on an authoritative real-time clock, with nobody's browser open.
// Browser tabs only watch, through three read-only public routes:
//   GET /api/brain/health     { ok, mode: 'hosted' }
//   GET /api/brain/world      { clock }
//   GET /api/brain/presence   the presence JSON of server/TOWN_FORMAT.md
//   GET /api/brain/mind       the live mind (identity, beliefs, goals, story, people, memories, plan, wallet) + body
//   GET /api/brain/logfile    log.txt itself from byte ?from=N (gzip when asked; x-log-size = whole size)
//   GET /api/brain/log.txt    the whole raw log.txt since genesis, as a download (gzip in transit when asked)
//   GET /api/brain/archive    memories / people the mind let go of (archive.jsonl, append-only)
//   GET /lifelog              the life-log page (dist/lifelog.html): full searchable log, live brain graph, charts
//   GET /api/brain/life?parts=a,b              { t, clock, weather, age, parts: { <module>: observe() } } (Persistent Life)
//   GET /api/brain/events?since=&limit=&type=  { events, lastSeq } from life/events.jsonl (the causal record)
//   GET /api/brain/chain?id=&depth=            the causes and effects of one event
//   GET /api/brain/memory/search?q=&k=         memory v2 search for the observer (read-only: nothing is reinforced)
// Nothing else is served (no chat, state, log or budget over HTTP); the Groq proxy (server/brain-core.mjs) is
// called in-process.
//
//   node server/resident-server.mjs [--dry]
//   env: PORT (5673) · HOST (0.0.0.0) · BRAIN_DIR (<repo>/.everland-brain) · TOWN (<repo>/server/town.json)
//        GROQ_API_KEYS (else read from <repo>/.env)
//   --dry   a canned fake LLM instead of Groq (tests; spends no quota)
//   LIFE=off                 run without the Persistent Life (server/life/host): the old resident, unchanged
//   TEST_TIMESCALE=<k>       tests only: game time runs k× faster. Refused unless --dry and BRAIN_DIR is set explicitly to a
//                            directory that is not a live brain (never <repo>/.everland-brain, never ~/everland/app/...)
//
// Files in BRAIN_DIR: state.json (+ state.prev.json) saved atomically every 20 s and on SIGTERM/SIGINT;
// log.txt: one human-readable line per life event, from the resident's first day on, never rotated or trimmed
// (the L sheet only reads its tail, so its size never matters).
// =====================================================================================================
import fs from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mind } from '../src/mind/Mind.js';
import { AbstractBody } from './abstract-body.mjs';
import { createBrain, stateStore, parseEnvFile, keysFrom } from './brain-core.mjs';
import { createLocalLlm, createRouter } from './local-llm.mjs';
import { createHost } from './life/host/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const PORT = +(process.env.PORT || 5673);
const HOST = process.env.HOST || '0.0.0.0';
const DIR = path.resolve(process.env.BRAIN_DIR || path.join(ROOT, '.everland-brain'));
const TOWN = path.resolve(process.env.TOWN || path.join(ROOT, 'server', 'town.json'));
const TICK_MS = 100, SAVE_EVERY_MS = 20e3;
const LIFE_ON = !/^(off|0|false|no)$/i.test(process.env.LIFE || '');

// ---- the test clock (never on a live brain)
const SCALE = (() => {
  const k = +(process.env.TEST_TIMESCALE || 0);
  if (!k || k === 1) return 1;
  const live = [path.join(ROOT, '.everland-brain'), path.join(process.env.HOME || '/nonexistent', 'everland', 'app', '.everland-brain')].map((x) => path.resolve(x));
  if (!DRY || !process.env.BRAIN_DIR || live.includes(DIR) || /\/everland\/app\//.test(DIR) || !(k > 1 && k <= 200)) {
    console.error(`[resident] TEST_TIMESCALE refused: tests only (needs --dry, an explicit non-live BRAIN_DIR, 1 < k ≤ 200); BRAIN_DIR=${DIR}`);
    process.exit(2);
  }
  return k;
})();
const TEST_HOOKS = SCALE > 1 && process.env.TEST_HOOKS === '1';   // never on a live brain (SCALE refuses it)
const REAL0 = Date.now();
/** Real-time ms as the body and the mind see it (×SCALE from boot under TEST_TIMESCALE; plain Date.now() otherwise). */
const NOW = SCALE === 1 ? () => Date.now() : () => REAL0 + (Date.now() - REAL0) * SCALE;
const sleepScaled = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms) / SCALE));

fs.mkdirSync(DIR, { recursive: true });

// ------------------------------------------------------------------ log.txt
const LOG = path.join(DIR, 'log.txt');
const UPDATE_MARK = path.join(process.env.HOME || '', 'everland', 'run', 'updating'); // written by server/deploy/update.sh
let body = null; // for the game-time stamp
const pad = (n) => String(n).padStart(2, '0');
const wallStamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
/** One line in log.txt: `2026-12-17 15:20:01 | Tue 07:40 | text`. gameStamp null → taken from the body clock. */
function writeLog(text, gameStamp = null) {
  try {
    const g = gameStamp || (body ? body.stamp() : '--- --:--');
    const line = `${wallStamp()} | ${g} | ${String(text).replace(/\s+$/, '').replace(/\r?\n/g, '\n      ')}\n`;
    fs.appendFileSync(LOG, line);
    if (!process.env.QUIET) process.stdout.write(line);
  } catch (e) { console.error('[resident] log.txt write failed', e?.message || e); }
}
const serverLog = (s) => writeLog(`[server] ${s}`);
/** The Mind's lines look like 'Tue 07:40 — text'; keep its own game stamp. */
function mindLog(s) {
  const m = String(s).match(/^(\w{3} \d{2}:\d{2}) — ([\s\S]*)$/);
  if (m) writeLog(m[2], m[1]); else writeLog(s);
}

// body events worth a line of their own (the Mind logs decisions, conversations, reflections, catch-ups)
function eventLog(ev) {
  const who = body?.name || 'The resident';
  const yen = (n) => `¥${Math.round(+n || 0).toLocaleString('en-US')}`;
  // rent, catch-up estimates, purchases and the nightly [ledger] line are written by the Mind itself (via llm.log)
  switch (ev?.type) {
    case 'arrived': return writeLog(`· ${who} arrives at ${ev.place}${ev.minutes ? ` (${ev.minutes} min on the way)` : ''}`);
    case 'boarded': return writeLog(`· ${who} takes the ${ev.line} from ${ev.from} to ${ev.to} (${yen(ev.cost)})`);
    case 'paid': return writeLog(`· ${who} pays ${yen(ev.amount)} at ${ev.place}`);
    case 'read': { const p = ev.project || {}; const d = p.description ? `: ${String(p.description).replace(/\s+/g, ' ').slice(0, 140)}` : ''; return writeLog(`· ${who} looks around "${p.name}" (${p.district || 'town'}${d})`); }
    case 'activityEnd': if (ev.kind === 'work' && ev.earned) writeLog(`· ${who} ends the shift (earned ${yen(ev.earned)})`); return;
    case 'habit': return writeLog(`· ${who} falls back on routine (no decision came)`);
    case 'chatStart': return ev.initiator === 'npc' ? writeLog(`· ${ev.name} comes over to talk to ${who}${ev.intent ? ` (${ev.intent})` : ''}`) : writeLog(`· ${who} starts talking with ${ev.name}`);
    case 'chatEnd': return writeLog(`· ${who} and ${ev.name} part (${ev.reason})`);
    case 'rode': return writeLog(`· ${who} rides the scooter from ${ev.from} to ${ev.to} (${ev.minutes} min)`);
    case 'error': return writeLog(`[error] body.${ev.where}: ${ev.error}`);
    default: return;
  }
}

process.on('unhandledRejection', (e) => writeLog(`[error] unhandled rejection: ${e?.stack || e}`));
process.on('uncaughtException', (e) => writeLog(`[error] uncaught exception: ${e?.stack || e}`));

// ------------------------------------------------------------------ the llm dependency
function makeLlm() {
  if (DRY) return makeFake();
  const env = { ...parseEnvFile(path.join(ROOT, '.env')), ...(process.env.GROQ_API_KEYS ? { GROQ_API_KEYS: process.env.GROQ_API_KEYS } : {}) };
  const keys = keysFrom(env);
  // upstream bookkeeping lines go to stdout (journald); only failures reach log.txt
  const brain = createBrain({ keys, log: (s) => { if (/ (ERR|4\d\d|5\d\d) /.test(s)) writeLog(`[groq] ${s.replace(/^\[brain\] /, '')}`); else if (!process.env.QUIET) console.log(s); } });
  // primary: the box's own Ollama (LOCAL_LLM=off disables; LOCAL_LLM_URL, LOCAL_LLM_MODEL); Groq is the fallback
  const trace = (s) => { if (!process.env.QUIET) console.log(s); };
  const localOff = /^(off|0|false|no)$/i.test(process.env.LOCAL_LLM || env.LOCAL_LLM || '');
  const local = localOff ? null : createLocalLlm({
    url: process.env.LOCAL_LLM_URL || env.LOCAL_LLM_URL || 'http://127.0.0.1:11434',
    model: process.env.LOCAL_LLM_MODEL || env.LOCAL_LLM_MODEL || 'qwen3.5-text:9b',
    trace,
  });
  const router = createRouter({ local, groq: brain, groqKeys: keys.length, log: writeLog, trace });
  let lastExhaustLog = 0;
  return {
    keys: keys.length,
    local: local ? local.label : null,
    async chat(req) {
      const r = await router.chat(req);
      if (r?.exhausted && Date.now() - lastExhaustLog > 10 * 60e3) { lastExhaustLog = Date.now(); serverLog(`${local ? `local model down and ${keys.length ? 'Groq quota exhausted on every key/model' : 'no Groq keys'}` : 'Groq quota exhausted on every key/model'}; living on habit (retry in ~${Math.round((r.retryAfterMs || 0) / 60000)} min)`); }
      return r;
    },
    async budget() { return router.budget(); },
    status() { return router.status(); },
    log: mindLog,
    async loadState() { return null; },   // the runtime loads and saves; the Mind never needs these
    async saveState() { return true; },
  };
}

/** A canned fake LLM (like scripts/mind-sim.mjs --dry), with a little latency. It answers every prompt shape the Mind
 *  and the life send (plan, decide, reflect + think_over, catch-up, opener, reply + plans, NPC lines, NPC diary lines,
 *  memory chapters, grounding verdicts) from the prompt itself, so the shapes and the JSON schemas are exercised end to end. Seeded. */
function makeFake() {
  let calls = 0, seed = 0x9e3779b9;
  const rnd = () => { seed = (Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x6d2b79f5) >>> 0; return seed / 4294967296; };
  const byKind = {};
  const task = (messages) => {
    const u = messages[messages.length - 1].content, sys = messages[0]?.content || '';
    const m = u.match(/## Task: ([^\n(]+)/);
    if (m) return m[1].trim();
    if (/Create the person/.test(messages[1]?.content || '')) return 'identity';
    if (/diary line for/.test(sys)) return 'npcLife';
    if (/memoir/.test(sys)) return 'chapter';
    return /Say your first line/.test(u) ? 'npcOpener' : 'npc';
  };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  return {
    keys: 0, dry: true,
    get calls() { return calls; }, byKind,
    log: mindLog,
    async loadState() { return null; }, async saveState() { return true; },
    async budget() { return { small: { remaining: 800, limit: 1200 }, big: { remaining: 800, limit: 1200 } }; },
    async chat({ messages }) {
      // a local model takes ~2–9 s real (4–18 game min): the same in game time under TEST_TIMESCALE
      await new Promise((r) => setTimeout(r, (1500 + rnd() * 6000) / SCALE));
      calls++;
      const t = task(messages), u = messages[messages.length - 1].content;
      byKind[t.split(' ')[0]] = (byKind[t.split(' ')[0]] || 0) + 1;
      let json;
      if (t === 'identity') json = { name: 'Tomoe Kurosawa', gender: 'female', age: 29, pronouns: 'she/her', origin: 'Hakodate', personality: 'Dry wit, soft heart.', background: 'Grew up near the Hakodate morning market; came to Everland on a whim.', likes: ['the sea at dusk', 'old jazz records'], dislikes: ['crowded trams'], quirks: ['counts change twice'], speaking_style: 'short sentences, teasing', beliefs: ['I do better with routine.'], goals: [{ text: 'Save ¥80,000 for a trip home', why: 'Mum' }], people: [{ name: 'Mum (Kazuko)', how: 'my mother', feeling: 4, notes: 'calls on Sundays' }], wake_workday: '05:45', wake_dayoff: '08:15', bedtime: '23:00', first_thought: 'Another early one.' };
      else if (t.startsWith('plan')) {
        // use the life's own ids when the prompt offers them (cook, laundry, shop:…, clinic, call:…, meet:…)
        const life = ((u.match(/Things I could also do today \(ids\): ([^\n]+)/) || [])[1] || '').split(', ').filter(Boolean);
        const work = /It's a work day/.test(u);
        const l1 = life.length ? pick(life) : 'home', l2 = life.length ? pick(life) : 'park';
        json = { thought: pick(['Counter, lunch, a walk. Okay.', 'Cold morning. Coffee first.', 'One thing at a time today.']), mood: 'steady', focus: pick(['be kind to the regulars', 'get the chores done', 'see someone today']), blocks: work ? [
          { from: '06:00', to: '06:35', do: 'home', intent: 'coffee and toast' }, { from: '06:35', to: '12:00', do: 'work', intent: 'morning rush' },
          { from: '12:00', to: '12:40', do: 'eat:Pan-ya Mugi', intent: 'cheap lunch', say: 'Melon pan, my old friend.' }, { from: '12:40', to: '16:00', do: 'work', intent: 'afternoon' },
          { from: '16:10', to: '17:00', do: l1, intent: 'after work' }, { from: '17:00', to: '18:00', do: 'park', intent: 'clear my head' },
          { from: '18:00', to: '19:00', do: l2, intent: 'something from the list' }, { from: '19:00', to: '22:45', do: 'home', intent: 'records' }, { from: '23:00', to: '05:45', do: 'sleep', intent: 'bed' }]
          : [{ from: '08:00', to: '09:30', do: 'home', intent: 'slow morning' }, { from: '09:30', to: '10:30', do: l1, intent: 'errand' }, { from: '10:30', to: '12:00', do: 'visit', intent: 'curious about the workshops' },
            { from: '12:00', to: '13:00', do: 'eat:Izakaya Tsuki', intent: 'lunch out' }, { from: '13:00', to: '15:00', do: l2, intent: 'the afternoon' }, { from: '15:00', to: '18:00', do: 'home', intent: 'chores, rest' },
            { from: '18:00', to: '19:00', do: life.find((x) => x.startsWith('cook:')) || 'eat', intent: 'dinner' }, { from: '19:00', to: '22:45', do: 'home', intent: 'evening in' }, { from: '23:00', to: '08:00', do: 'sleep', intent: 'bed' }] };
      } else if (t.startsWith('what next')) {
        const ids = [...u.matchAll(/^- (\S+(?::[^—\n]+?)?) — /gm)].map((m) => m[1].trim());
        const choice = ids.length ? ids[Math.floor(rnd() * ids.length)] : 'home';
        json = { thought: 'Hm. That seems right.', choice, hours: 1, say: rnd() < 0.3 ? "Right, let's go." : null };
      } else if (t.startsWith('lying in bed')) {
        json = { journal: pick(['A long shift, but a good one.', 'Quiet day. The rice cooker clicked off just as the rain started.', 'Tired feet. Lena laughed at my napkins again.', 'Did the laundry, finally. Small wins.']), day_summary: pick(['Work, a walk, dinner.', 'A day off at home.', 'Shift, groceries, an early night.']),
          insights: [{ text: pick(['Talking to people helps.', 'Cooking at home is cheaper than I thought.', 'I sleep better after a walk.']), importance: 6 }], beliefs: ['I do better with routine.', 'Steady money steadies my mind.'], goals: [], people: [], tomorrow: 'Same again, a little kinder.' };
        if (/"story": string/.test(u)) json.story = 'I live in Everland and work the counter on the shōtengai. The days have a good rhythm.';
        if (/"think_over":/.test(u)) json.think_over = { explanation: "I didn't see that coming; I was tired.", alternatives: ['If I had rested…'], beliefs: [], theory: null, feeling: { label: 'calm', toward: null }, lesson: 'Rest when I first feel off.', noChange: false };
      } else if (t.startsWith('remember what I did')) json = { summary: 'Worked my shifts, went home, slept a lot.', moments: [], extra_spent: 800, people: [], where_now: 'home', needs: { hunger: 0.5, energy: 0.6, social: 0.5, fun: 0.4 }, thought: 'Where did the time go?' };
      else if (t.startsWith('say something')) json = { thought: 'say hi', say: pick(['Evening! Busy one today, huh?', 'Cold one today, yo.', 'Morning. Same as ever?']) };
      else if (t.startsWith('reply')) {
        // offers and claims from his real log (2026-12-29 … 2027-01-02), so the action registry and the gate are exercised
        json = { thought: pick(['nice', 'nice', 'Omar brought me soup yesterday; kind of him.', 'My ankle throbs, but this helps.']), say: pick(['Ha, true. I should get back to it though.', "Sounds good — let's do that.", 'Sure, see you then, yo.', 'Thanks again for that melon, yo.', "I'll call you tonight, okay?", "Thanks, that'd be great."]), feeling_change: 0.2, learned: 'They like old records too.' };
        if (/"plans":/.test(u)) {
          const tr = (u.match(/## Talking with[^\n]*\n([\s\S]*?)\n\n## Task/) || [])[1] || '';
          const q = (tr.split('\n').map((l) => l.replace(/^[^:]+: /, '')).find((l) => /\b(tomorrow|tonight|at \d|o'clock|next|coffee|tea|takoyaki|drink|dinner|lunch)\b/i.test(l)) || '').trim();
          json.plans = q.length >= 6 ? [{ quote: q, what: (q.match(/coffee|tea|takoyaki|drink|dinner|lunch/i) || ['meet'])[0], when: (q.match(/tomorrow|tonight|at \d+|next \w+/i) || ['soon'])[0], where: null, agreed: true }] : [];
        }
      } else if (t === 'npcOpener') json = { say: pick(['Hey, got a minute?', 'Takeshi! Coffee tomorrow at 10?', 'Did you hear? The fish shop is closing early this week.', "Ankle still bad? I'll bring some easy udon soup after my shift.", "I'll call you tonight to see how the ankle is.", 'Let me walk you to the clinic tomorrow morning.']) };
      else if (t === 'npcLife') json = { note: 'A steady day at work; I was tired by the end.', mood: 'tired', mood_shift: -0.05, takeshi_feeling_shift: 0, tell: null };
      else if (t.startsWith('check these spans')) {
        // the grounding gate's adjudication: one verdict per numbered span, from the prompt itself. A span with an
        // offered fix that is a known place gets it (a misspelling); everything else stays 'unverifiable' (no rewrite)
        const spans = [...u.matchAll(/^(\d+)\. "(.+?)" \((\w+)\) in: .*?(?:possible fix: "([^"]+)")?$/gm)];
        json = { verdicts: spans.map((m) => (m[3] === 'place' && m[4] ? { n: +m[1], span: m[2], kind: 'place', verdict: 'misnamed', fix: m[4], refersTo: null, evidence: m[4], reason: 'a misspelt place', confidence: 0.9 }
          : { n: +m[1], span: m[2], kind: m[3], verdict: 'unverifiable', fix: null, refersTo: null, evidence: null, reason: 'dry run', confidence: 0.4 })) };
      }
      else if (t === 'chapter') json = { title: 'A quiet stretch', summary: 'I worked my shifts at the counter and kept to my small routines. Some days were long, some were short. I cooked a little more at home, walked by the river when the weather allowed, and talked with the people I work with. Nothing dramatic happened, and that was its own kind of comfort for me in this town.', turning_points: [], people: [], places: [] };
      else json = { say: pick(['Oh, hi! Yeah, it never stops today.', 'Ha, same old. You?', 'See you around!', "Sure! I'll drop off some mikan tomorrow evening.", "Here, take my umbrella, it's pouring.", "Rest up, and I'll let Mom know you're okay.", "I can help you carry the groceries after work.", 'Sounds good. My treat.', "Here's a bag of mikan for you, my aunt sent a box."]) };
      return { ok: true, content: JSON.stringify(json), json, model: 'dry', key: 'fake' };
    },
  };
}

// ------------------------------------------------------------------ boot
const store = stateStore(DIR);
const saved0 = store.read();
const saved = saved0 && saved0.v === 1 ? saved0 : null;
let town;
try { town = JSON.parse(fs.readFileSync(TOWN, 'utf8')); }
catch (e) { serverLog(`cannot read the town (${TOWN}): ${e?.message || e}`); process.exit(1); }

body = new AbstractBody({ town, saved: saved?.body || null, onEvent: eventLog, now: NOW });
if (SCALE > 1) {
  body.timeScale = SCALE;
  // the test clock's ms are not wall ms: a test restart resumes at the saved game time (no jump back or ahead)
  if (saved?.body?.hosted && Number.isFinite(saved.body.gameTime)) { body.epoch = { ms: NOW(), game: saved.body.gameTime }; body.lastT = saved.body.gameTime; }
}
const llm = makeLlm();
const ARCHIVE = path.join(DIR, 'archive.jsonl');
/** One line in archive.jsonl (append-only): what the mind let go of, and the identity values psyche replaced. */
function archiveItem(kind, item) { try { fs.appendFileSync(ARCHIVE, JSON.stringify({ wall: new Date().toISOString(), kind, item }) + '\n'); } catch (e) { serverLog(`archive write failed: ${e?.message || e}`); } }
// the mind's chance (talk timing, canned lines, tie-breaks) is seeded by the life once it is attached (host.rngFor)
let mindRnd = Math.random;
const mind = new Mind({ llm, body, opts: { dailyCalls: 12, now: NOW, sleepMs: sleepScaled, rnd: () => mindRnd(), archive: (o) => archiveItem(o.kind || 'identity', o) } });
const bootAt = Date.now();
const savedAt = saved?.body?.savedAt || 0;
const realGapMs = savedAt ? Math.max(0, bootAt - savedAt) : 0;
const gameGapHours = savedAt ? Math.max(0, body.gameTime() - (saved.body.gameTime ?? body.gameTime())) : 0;
let updated = false;
try { updated = Date.now() - (+fs.readFileSync(UPDATE_MARK, 'utf8')) * 1000 < 10 * 60e3; fs.unlinkSync(UPDATE_MARK); } catch { /* no marker: an ordinary start */ }
if (updated && body.restored === 'hosted') serverLog(`updated · same life continues (away ${(realGapMs / 1000).toFixed(1)} s real = ${(gameGapHours * 60).toFixed(1)} game min)`);
else serverLog(`start · ${DRY ? 'DRY (fake llm)' : `${llm.keys} Groq key(s)`} · ${saved ? `continuing ${saved.body?.name || saved.mind?.identity?.name || 'the resident'} (${body.restored} save, away ${(realGapMs / 60000).toFixed(1)} min real = ${gameGapHours.toFixed(2)} game h)` : 'no saved life: a new resident will be born'} · town ${path.basename(TOWN)} (${town.places?.length} places, ${town.npcs?.length} people) · dir ${DIR}`);
if (!DRY && !llm.keys) serverLog(llm.local ? `no GROQ_API_KEYS: ${llm.local} only, no fallback` : 'no GROQ_API_KEYS: the resident will live on habit');
if (!DRY && llm.local) serverLog(`llm · primary ${llm.local} · fallback ${llm.keys ? `Groq (${llm.keys} key(s))` : 'none'}`);
if (SCALE > 1) serverLog(`TEST CLOCK · game time runs ${SCALE}× faster (tests only; this is not a live brain)`);

// ------------------------------------------------------------------ the Persistent Life (server/life/host)
// Built on the saved mind before the loop starts (the first run seeds every subsystem and backfills memory from
// log.txt: a few seconds, once) and before the mind wakes, so the catch-up's money already reaches the economy.
let host = null;
function startLife() {
  if (!LIFE_ON || host || !mind.st?.identity) return;
  const t0 = Date.now();
  try {
    host = createHost({ brainDir: DIR, town, body, mind, log: (line) => writeLog(line), paths: { log: LOG, state: path.join(DIR, 'state.json'), archive: ARCHIVE } });
    body.attachLife(host);
    mind.attachLife(host.mindApi);
    mindRnd = host.rngFor('mind');
    serverLog(`life · ${host.hub.names().join(', ')} · ${Date.now() - t0} ms · events seq ${host.events.lastSeq}`);
  } catch (e) { host = null; serverLog(`life failed to start; living without it: ${e?.stack || e}`); }
}
if (saved?.mind) { mind.restore(saved.mind); startLife(); }

// ------------------------------------------------------------------ persistence
let saving = false, lastSaveFail = 0;
function snapshot() {
  return { v: 1, mind: mind.ready ? mind.serialize() : saved?.mind || null, body: body.serialize() };
}
// Nothing he ever thought is lost: the mind keeps a working set (≈260 memories, ≈40 people), and whatever it lets go
// of is appended here (one JSON line each, never rewritten) before the save that drops it. Beliefs and goals the
// nightly reflection replaced, and a story that stopped being kept, are archived the same way.
const memKey = (m) => `${m.t}|${m.k}|${m.text}`;
let known = null; // { mem: Map, rels: Map, beliefs: Set, goals: Map, story } as of the last save
function remember(mindState) {
  return { mem: new Map((mindState?.mem || []).map((m) => [memKey(m), m])), rels: new Map(Object.entries(mindState?.rels || {})),
    beliefs: new Set(mindState?.beliefs || []), goals: new Map((mindState?.goals || []).map((g) => [g.text, g])), story: mindState?.story || '' };
}
function archiveForgotten(mindState) {
  if (!mindState) return;
  const now = remember(mindState);
  if (known) {
    const wall = new Date().toISOString(), lines = [];
    for (const [k, m] of known.mem) if (!now.mem.has(k)) lines.push(JSON.stringify({ wall, kind: 'memory', item: m }));
    for (const [k, r] of known.rels) if (!now.rels.has(k)) lines.push(JSON.stringify({ wall, kind: 'person', item: r }));
    for (const b of known.beliefs || []) if (!now.beliefs.has(b)) lines.push(JSON.stringify({ wall, kind: 'belief', item: { text: b, t: mindState.lastT } }));
    for (const [k, g] of known.goals || []) if (!now.goals.has(k)) lines.push(JSON.stringify({ wall, kind: 'goal', item: g }));
    if (known.story && known.story !== now.story) lines.push(JSON.stringify({ wall, kind: 'story', item: { text: known.story, t: mindState.lastT } }));
    if (lines.length) { try { fs.appendFileSync(ARCHIVE, lines.join('\n') + '\n'); } catch (e) { serverLog(`archive write failed: ${e?.message || e}`); return; } }
  }
  known = now;
}
function save(why = 'periodic') {
  if (saving) return false;
  saving = true;
  try {
    const sn = snapshot(); archiveForgotten(sn.mind); store.write(sn);
    if (host) { try { host.save(); } catch (e) { serverLog(`life save failed (${why}): ${e?.message || e}`); } }
    return true;
  }
  catch (e) { if (Date.now() - lastSaveFail > 60e3) { lastSaveFail = Date.now(); serverLog(`save failed (${why}): ${e?.message || e}`); } return false; }
  finally { saving = false; }
}

known = saved?.mind ? remember(saved.mind) : null;

// ------------------------------------------------------------------ the loop (10 Hz, cheap)
let last = Date.now(), lastSave = Date.now(), errCount = 0, lastErrLog = 0;
const loop = setInterval(() => {
  const now = Date.now(), dt = Math.min(5, (now - last) / 1000) * SCALE; last = now;
  try {
    body.tick(dt);
    if (mind.ready) mind.update(dt);
    if (host && mind.ready) host.tick();
  } catch (e) {
    errCount++;
    if (now - lastErrLog > 10e3) { lastErrLog = now; writeLog(`[error] tick: ${e?.stack || e} (${errCount} so far)`); }
  }
  if (now - lastSave >= SAVE_EVERY_MS) { lastSave = now; save(); }
}, TICK_MS);

(async () => {
  try {
    await mind.init(saved?.mind || null, { realGapMs, gameGapHours });
    if (!host) startLife(); // a resident born just now: the life starts on the new mind
    body.attachMind(mind);
    serverLog(`${body.name} is awake in the world (${body.perceive().doing}; wallet ¥${mind.st?.wallet ?? '?'})`);
    save('wake');
  } catch (e) { serverLog(`the mind failed to wake; living on habit: ${e?.stack || e}`); }
})();

// ------------------------------------------------------------------ HTTP (read-only, public)
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': '*', 'access-control-max-age': '86400' };
function send(res, status, obj, req = null) {
  const s = JSON.stringify(obj);
  if (req && s.length > 8e3 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const z = zlib.gzipSync(s);
    res.writeHead(status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': z.length });
    return res.end(z);
  }
  res.writeHead(status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

/** The whole raw log.txt, from the genesis line to this moment, as a file to save (streamed: any size). */
function downloadLog(req, res) {
  let size = 0; try { size = fs.statSync(LOG).size; } catch { return send(res, 404, { ok: false, error: 'no log yet' }); }
  const who = String(body?.name || 'resident').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'resident';
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const head = { ...CORS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${who}-life-log-since-genesis-${stamp}.txt"`, 'x-log-size': String(size) };
  const rs = fs.createReadStream(LOG, { start: 0, end: Math.max(0, size - 1) }); // a snapshot up to now: lines written meanwhile go in the next export
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { res.writeHead(200, { ...head, 'content-encoding': 'gzip', vary: 'accept-encoding' }); rs.pipe(zlib.createGzip()).pipe(res); }
  else { res.writeHead(200, { ...head, 'content-length': size }); rs.pipe(res); }
  rs.on('error', () => res.destroy());
}

/** log.txt from byte `from` to the end (at most 16 MB per call; the page keeps asking from where it got to). */
function sendLogFile(req, res) {
  let size = 0; try { size = fs.statSync(LOG).size; } catch { /* no log yet */ }
  const from = Math.max(0, Math.min(size, Math.floor(+new URL(req.url, 'http://x').searchParams.get('from') || 0)));
  const end = Math.min(size, from + 16 * 1024 * 1024);
  const head = { ...CORS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-log-size': String(size), 'x-log-end': String(end), 'access-control-expose-headers': 'x-log-size, x-log-end' };
  if (end <= from) { res.writeHead(200, { ...head, 'content-length': 0 }); return res.end(); }
  const buf = Buffer.alloc(end - from);
  const fd = fs.openSync(LOG, 'r'); try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
  if (buf.length > 4e3 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const z = zlib.gzipSync(buf); res.writeHead(200, { ...head, 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': z.length }); return res.end(z);
  }
  res.writeHead(200, { ...head, 'content-length': buf.length }); res.end(buf);
}
// the game itself (the `vite build` output in <repo>/dist, or WEB_DIR): open http://host:5673/ and watch the resident
const WEB = path.resolve(process.env.WEB_DIR || path.join(ROOT, 'dist'));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream', '.hdr': 'application/octet-stream', '.ktx2': 'image/ktx2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8' };
function serveStatic(req, res) {
  let rel; try { rel = decodeURIComponent((req.url || '/').split('?')[0]); } catch { return false; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(WEB, '.' + rel);
  if (!file.startsWith(WEB + path.sep)) return false; // no escaping the web root
  let st; try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': st.size,
    'cache-control': ext === '.html' || rel.startsWith('/lifelog/') ? 'no-cache' : rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' }); // lifelog modules aren't hashed: always revalidate
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(file).pipe(res);
  return true;
}

/** archive.jsonl, parsed, cached by size/mtime: a poll re-reads only what was appended since. */
let archCache = { size: 0, mtime: 0, items: [], tail: '' };
function archiveItems() {
  let st; try { st = fs.statSync(ARCHIVE); } catch { return []; }
  if (st.size === archCache.size && st.mtimeMs === archCache.mtime) return archCache.items;
  if (st.size < archCache.size) archCache = { size: 0, mtime: 0, items: [], tail: '' }; // (never happens: append-only)
  const len = st.size - archCache.size, buf = Buffer.alloc(len);
  const fd = fs.openSync(ARCHIVE, 'r'); try { fs.readSync(fd, buf, 0, len, archCache.size); } finally { fs.closeSync(fd); }
  const text = archCache.tail + buf.toString('utf8'), lines = text.split('\n');
  const tail = lines.pop(); // an unfinished last line waits for the next read
  for (const l of lines) { if (!l) continue; try { archCache.items.push(JSON.parse(l)); } catch { /* torn */ } }
  archCache.size = st.size; archCache.mtime = st.mtimeMs; archCache.tail = tail || '';
  return archCache.items;
}

/** events.jsonl from seq `since` (exclusive): served from the in-memory ring when it reaches back that far, else by a
 *  binary search over the file's byte offsets and a forward read (never the whole file). */
const SEQ_RE = /"id":"e-?\d+-(\d+)"/;
function eventsSince(since, limit, type) {
  const E = host.events, out = [];
  const ring = E.recent({ limit: 5000 });
  const seqOf = (ev) => +String(ev.id).split('-').pop();
  if (ring.length && seqOf(ring[0]) <= since + 1) {
    for (const ev of ring) { if (seqOf(ev) <= since || (type && ev.type !== type)) continue; out.push(ev); if (out.length >= limit) break; }
    return out;
  }
  const file = E.file; let fd; try { fd = fs.openSync(file, 'r'); } catch { return out; }
  try {
    const size = fs.fstatSync(fd).size, buf = Buffer.alloc(64 * 1024);
    const lineAt = (off) => { // first full line at or after off → { text, next }
      let p = off, start = off;
      if (off > 0) { let found = -1; while (p < size && found < 0) { const n = fs.readSync(fd, buf, 0, buf.length, p); if (!n) break; const i = buf.subarray(0, n).indexOf(0x0a); if (i >= 0) found = p + i + 1; else p += n; } if (found < 0) return null; start = found; }
      const parts = []; p = start;
      while (p < size) { const n = fs.readSync(fd, buf, 0, buf.length, p); if (!n) break; const i = buf.subarray(0, n).indexOf(0x0a); if (i >= 0) { parts.push(Buffer.from(buf.subarray(0, i))); p += i + 1; break; } parts.push(Buffer.from(buf.subarray(0, n))); p += n; }
      return { text: Buffer.concat(parts).toString('utf8'), next: p };
    };
    let lo = 0, hi = size;
    while (hi - lo > 128 * 1024) { const mid = Math.floor((lo + hi) / 2); const ln = lineAt(mid); const m = ln && SEQ_RE.exec(ln.text); if (!m || +m[1] > since) hi = mid; else lo = mid; }
    let ln = lineAt(lo), read = 0;
    while (ln && out.length < limit && read < 8 * 1024 * 1024) {
      read += ln.text.length + 1;
      const m = SEQ_RE.exec(ln.text);
      if (m && +m[1] > since) { try { const ev = JSON.parse(ln.text); if (!type || ev.type === type) out.push(ev); } catch { /* torn */ } }
      if (ln.next >= size) break;
      ln = lineAt(ln.next);
    }
  } finally { fs.closeSync(fd); }
  return out;
}

/** Last n lines of a text file (reads only its tail). */
function tailLines(file, n) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return []; }
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, Math.max(64e3, n * 400));
    const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    if (len < size) lines.shift(); // first line may be cut
    return lines.slice(-n);
  } finally { fs.closeSync(fd); }
}

const server = http.createServer((req, res) => {
  try {
    const route = (req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (req.method === 'GET') {
      if (route === '/api/brain/health') return send(res, 200, { ok: true, mode: 'hosted' });
      if (route === '/api/brain/world') return send(res, 200, { clock: body.worldClock() });
      if (route === '/api/brain/presence') return send(res, 200, body.presence());
      if (route === '/api/brain/mind') { const sn = snapshot(); return send(res, 200, { v: 1, mind: sn.mind, body: sn.body, presence: body.presence(), serverNow: Date.now() }, req); }
      if (route === '/api/brain/logfile') return sendLogFile(req, res);
      if (route === '/api/brain/log.txt') return downloadLog(req, res);
      if (route === '/api/brain/archive') return send(res, 200, { items: archiveItems() }, req);
      // TESTS ONLY: forced causes (scooter crash, heatstroke, severe illness) — exists only under TEST_HOOKS=1 with the
      // test clock, which itself refuses to start on a live brain (see SCALE)
      if (route === '/api/test/inject' && TEST_HOOKS && host) return send(res, 200, host.testInject(new URL(req.url, 'http://x').searchParams.get('what')));
      if (route.startsWith('/api/brain/life') || route === '/api/brain/events' || route === '/api/brain/chain' || route === '/api/brain/memory/search') {
        if (!host) return send(res, 503, { ok: false, error: 'the life is not running' });
        const q = new URL(req.url, 'http://x').searchParams;
        if (route === '/api/brain/life') {
          const all = [...host.hub.names(), 'host', 'world'];
          const parts = (q.get('parts') || '').split(',').map((x) => x.trim()).filter((x) => all.includes(x));
          return send(res, 200, host.observe(parts.length ? parts : []), req);
        }
        if (route === '/api/brain/events') {
          const since = Math.max(0, Math.floor(+q.get('since') || 0)), limit = Math.max(1, Math.min(2000, Math.floor(+q.get('limit') || 200))), type = q.get('type') || null;
          return send(res, 200, { events: eventsSince(since, limit, type), lastSeq: host.events.lastSeq }, req);
        }
        if (route === '/api/brain/chain') {
          const id = String(q.get('id') || ''), depth = Math.max(1, Math.min(6, Math.floor(+q.get('depth') || 3)));
          const ch = id ? host.events.chain(id, depth) : null;
          return ch ? send(res, 200, ch, req) : send(res, 404, { ok: false, error: 'no such event' });
        }
        if (route === '/api/brain/memory/search') return send(res, 200, { q: q.get('q') || '', results: host.memorySearch(q.get('q') || '', +q.get('k') || 10) }, req);
      }
      if (route === '/lifelog') { req.url = '/lifelog.html'; if (serveStatic(req, res)) return; }
      if (route === '/api/brain/log') { // the life log (log.txt), read-only: the last N lines
        const n = Math.max(1, Math.min(2000, +new URL(req.url, 'http://x').searchParams.get('lines') || 400));
        return send(res, 200, { name: body.name, lines: tailLines(LOG, n) });
      }
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && !route.startsWith('/api/') && serveStatic(req, res)) return;
    return send(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    writeLog(`[error] http ${req.method} ${req.url}: ${e?.message || e}`);
    try { send(res, 500, { ok: false, error: 'internal error' }); } catch { /* ignore */ }
  }
});
server.on('error', (e) => { serverLog(`http server error: ${e?.message || e}`); if (e?.code === 'EADDRINUSE') process.exit(1); });
server.listen(PORT, HOST, () => serverLog(`listening on http://${HOST}:${PORT}/api/brain/ (health, world, presence)`));

// ------------------------------------------------------------------ shutdown
let stopping = false;
function stop(sig) {
  if (stopping) return; stopping = true;
  clearInterval(loop);
  try { body.shutdown?.(); } catch { /* ignore */ }
  const ok = save(sig);
  serverLog(`${fs.existsSync(UPDATE_MARK) ? 'stopping for an update' : `stop (${sig})`} · state ${ok ? 'saved' : 'NOT saved'} · ${body.name} ${body.perceive().doing}`);
  server.close(); setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
