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
// Nothing else is served (no chat, state, log or budget over HTTP); the Groq proxy (server/brain-core.mjs) is
// called in-process.
//
//   node server/resident-server.mjs [--dry]
//   env: PORT (5673) · HOST (0.0.0.0) · BRAIN_DIR (<repo>/.everland-brain) · TOWN (<repo>/server/town.json)
//        GROQ_API_KEYS (else read from <repo>/.env)
//   --dry   a canned fake LLM instead of Groq (tests; spends no quota)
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const PORT = +(process.env.PORT || 5673);
const HOST = process.env.HOST || '0.0.0.0';
const DIR = path.resolve(process.env.BRAIN_DIR || path.join(ROOT, '.everland-brain'));
const TOWN = path.resolve(process.env.TOWN || path.join(ROOT, 'server', 'town.json'));
const TICK_MS = 100, SAVE_EVERY_MS = 20e3;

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
    case 'chatStart': return writeLog(`· ${who} starts talking with ${ev.name}`);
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

/** A canned fake LLM (like scripts/mind-sim.mjs --dry), with a little latency. */
function makeFake() {
  let calls = 0;
  const task = (messages) => (messages[messages.length - 1].content.match(/## Task: ([^\n(]+)/) || [])[1]?.trim() || (/Create the person/.test(messages[1]?.content) ? 'identity' : 'npc');
  return {
    keys: 0, dry: true,
    get calls() { return calls; },
    log: mindLog,
    async loadState() { return null; }, async saveState() { return true; },
    async budget() { return { small: { remaining: 800, limit: 1200 }, big: { remaining: 800, limit: 1200 } }; },
    async chat({ messages }) {
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 500));
      calls++;
      const t = task(messages), rnd = Math.random;
      let json;
      if (t === 'identity') json = { name: 'Tomoe Kurosawa', gender: 'female', age: 29, pronouns: 'she/her', origin: 'Hakodate', personality: 'Dry wit, soft heart.', background: 'Grew up near the Hakodate morning market; came to Everland on a whim.', likes: ['the sea at dusk', 'old jazz records'], dislikes: ['crowded trams'], quirks: ['counts change twice'], speaking_style: 'short sentences, teasing', beliefs: ['I do better with routine.'], goals: [{ text: 'Save ¥80,000 for a trip home', why: 'Mum' }], people: [{ name: 'Mum (Kazuko)', how: 'my mother', feeling: 4, notes: 'calls on Sundays' }], wake_workday: '05:45', wake_dayoff: '08:15', bedtime: '23:00', first_thought: 'Another early one.' };
      else if (t.startsWith('plan')) json = { thought: 'Counter, lunch, a walk. Okay.', mood: 'steady', focus: 'be kind to the regulars', blocks: [
        { from: '06:00', to: '06:35', do: 'home', intent: 'coffee and toast' }, { from: '06:35', to: '12:00', do: 'work', intent: 'morning rush' },
        { from: '12:00', to: '12:40', do: 'eat:Pan-ya Mugi', intent: 'cheap lunch', say: 'Melon pan, my old friend.' }, { from: '12:40', to: '16:00', do: 'work', intent: 'afternoon' },
        { from: '16:10', to: '17:30', do: 'park', intent: 'clear my head' }, { from: '17:30', to: '18:30', do: 'visit', intent: 'curious about the workshops' },
        { from: '18:30', to: '19:30', do: 'eat:Izakaya Tsuki', intent: 'treat' }, { from: '19:30', to: '22:45', do: 'home', intent: 'records' }, { from: '23:00', to: '05:45', do: 'sleep', intent: 'bed' }] };
      else if (t.startsWith('what next')) {
        const ids = [...messages[1].content.matchAll(/^- (\S+(?::[^—\n]+?)?) — /gm)].map((m) => m[1].trim());
        const choice = ids.length ? ids[Math.floor(rnd() * ids.length)] : 'home';
        json = { thought: 'Hm. That seems right.', choice, hours: 1, say: rnd() < 0.3 ? "Right, let's go." : null };
      } else if (t.startsWith('lying in bed')) json = { journal: 'A long shift, but a good one.', day_summary: 'Work, a walk, dinner.', insights: [{ text: 'Talking to people helps.', importance: 6 }], beliefs: ['I do better with routine.'], goals: [], people: [], story: 'I live in Everland and work the counter on the shōtengai. The days have a good rhythm.', tomorrow: 'Same again, a little kinder.' };
      else if (t.startsWith('remember what I did')) json = { summary: 'Worked my shifts, went home, slept a lot.', moments: [], extra_spent: 800, people: [], where_now: 'home', needs: { hunger: 0.5, energy: 0.6, social: 0.5, fun: 0.4 }, thought: 'Where did the time go?' };
      else if (t.startsWith('say something')) json = { thought: 'say hi', say: 'Evening! Busy one today, huh?' };
      else if (t.startsWith('reply')) json = { thought: 'nice', say: 'Ha, true. I should get back to it though.', feeling_change: 0.5, learned: 'They like old records too.' };
      else json = { say: 'Oh, hi! Yeah, it never stops today.' };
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

body = new AbstractBody({ town, saved: saved?.body || null, onEvent: eventLog });
const llm = makeLlm();
const mind = new Mind({ llm, body });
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

// ------------------------------------------------------------------ persistence
let saving = false, lastSaveFail = 0;
function snapshot() {
  return { v: 1, mind: mind.ready ? mind.serialize() : saved?.mind || null, body: body.serialize() };
}
// Nothing he ever thought is lost: the mind keeps a working set (≈260 memories, ≈40 people), and whatever it lets go
// of is appended here (one JSON line each, never rewritten) before the save that drops it.
const ARCHIVE = path.join(DIR, 'archive.jsonl');
const memKey = (m) => `${m.t}|${m.k}|${m.text}`;
let known = null; // { mem: Map, rels: Map } as of the last save
function remember(mindState) {
  return { mem: new Map((mindState?.mem || []).map((m) => [memKey(m), m])), rels: new Map(Object.entries(mindState?.rels || {})) };
}
function archiveForgotten(mindState) {
  if (!mindState) return;
  const now = remember(mindState);
  if (known) {
    const wall = new Date().toISOString(), lines = [];
    for (const [k, m] of known.mem) if (!now.mem.has(k)) lines.push(JSON.stringify({ wall, kind: 'memory', item: m }));
    for (const [k, r] of known.rels) if (!now.rels.has(k)) lines.push(JSON.stringify({ wall, kind: 'person', item: r }));
    if (lines.length) { try { fs.appendFileSync(ARCHIVE, lines.join('\n') + '\n'); } catch (e) { serverLog(`archive write failed: ${e?.message || e}`); return; } }
  }
  known = now;
}
function save(why = 'periodic') {
  if (saving) return false;
  saving = true;
  try { const sn = snapshot(); archiveForgotten(sn.mind); store.write(sn); return true; }
  catch (e) { if (Date.now() - lastSaveFail > 60e3) { lastSaveFail = Date.now(); serverLog(`save failed (${why}): ${e?.message || e}`); } return false; }
  finally { saving = false; }
}

known = saved?.mind ? remember(saved.mind) : null;

// ------------------------------------------------------------------ the loop (10 Hz, cheap)
let last = Date.now(), lastSave = Date.now(), errCount = 0, lastErrLog = 0;
const loop = setInterval(() => {
  const now = Date.now(), dt = Math.min(5, (now - last) / 1000); last = now;
  try {
    body.tick(dt);
    if (mind.ready) mind.update(dt);
  } catch (e) {
    errCount++;
    if (now - lastErrLog > 10e3) { lastErrLog = now; writeLog(`[error] tick: ${e?.stack || e} (${errCount} so far)`); }
  }
  if (now - lastSave >= SAVE_EVERY_MS) { lastSave = now; save(); }
}, TICK_MS);

(async () => {
  try {
    await mind.init(saved?.mind || null, { realGapMs, gameGapHours });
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
    'cache-control': ext === '.html' ? 'no-cache' : rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(file).pipe(res);
  return true;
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
      if (route === '/api/brain/archive') { let t = ''; try { t = fs.readFileSync(ARCHIVE, 'utf8'); } catch { /* none yet */ } return send(res, 200, { items: t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) }, req); }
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
