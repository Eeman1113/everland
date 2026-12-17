// =====================================================================================================
// brainPlugin.js — the local-only "brain" server for the LLM-driven resident (src/mind/CONTRACT.md §1).
// A Vite plugin that adds /api/brain/* middleware to `vite` (dev) and `vite preview`; the static build
// never contains any of it, so on GitHub Pages the routes 404 and the resident simply runs on habit.
//   GET  /api/brain/health   { ok, keys }
//   POST /api/brain/chat     Groq proxy: tier → model fallback chain × key rotation, rate-limit tracking
//   GET  /api/brain/budget   remaining requests per tier + per (key, model) status
//   GET  /api/brain/state    saved mind JSON (or null)       PUT|POST  atomic write, keeps state.prev.json
//                            DELETE  wipe state (used by scripts/brain-smoke.mjs; not part of the contract)
//   POST /api/brain/log      { line } → .everland-brain/life.log
// Keys: .env GROQ_API_KEYS=k1,k2,… (loadEnv, never sent to the client, only labelled k1..kN in logs).
// Groq limits (measured): 100 requests per key per model, refilling one every ~14m24s (reset-requests
// is "time until full"), and 8 000 tokens/min. We keep a per-pair estimate that refills linearly with
// time, so picks stay sensible between calls. At most 2 upstream calls in flight; the rest queue FIFO.
// =====================================================================================================
// The proxy itself (key × model rotation, rate limits, queue, JSON parsing) lives in ./brain-core.mjs, shared with
// the always-on hosted server (server/resident-server.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv } from 'vite';
import { createBrain, stateStore, keysFrom, parseDuration, stripThink, parseJsonLoose } from './brain-core.mjs';

const BODY_LIMIT = 2 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------------------------------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0, over = false; const chunks = [];
    req.on('data', (c) => {               // past the limit: keep draining (so the 413 reaches the client)
      size += c.length;
      if (size > BODY_LIMIT) { if (!over) { over = true; chunks.length = 0; } return; }
      chunks.push(c);
    });
    req.on('end', () => over ? reject(Object.assign(new Error('body too large (2 MB max)'), { status: 413 }))
      : resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error('invalid JSON body'), { status: 400 }); }
}
function send(res, status, obj) {
  const s = JSON.stringify(obj);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(s);
}

export default function brainPlugin() {
  let brain = null, dir = '', logger = console.log, store = null;
  const ensureDir = () => fs.mkdirSync(dir, { recursive: true });
  const readState = () => store.read();

  async function handle(req, res, next) {
    const route = (req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';
    const m = req.method;
    // local pages only: another site open in the browser must not be able to overwrite the save or spend the
    // quota (cross-origin "simple" requests skip CORS preflight), so writes must be same-origin JSON.
    const origin = req.headers.origin, site = req.headers['sec-fetch-site'];
    if ((origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) || (site && site !== 'same-origin' && site !== 'none')) return send(res, 403, { ok: false, error: 'cross-origin request refused' });
    if (m !== 'GET' && m !== 'DELETE' && !/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(res, 415, { ok: false, error: 'content-type must be application/json' });
    try {
      if (route === '/health' && m === 'GET') return send(res, 200, { ok: brain.keys.length > 0, keys: brain.keys.length });
      if (route === '/budget' && m === 'GET') return send(res, 200, brain.budget());
      if (route === '/chat' && m === 'POST') {
        const r = await brain.chatHttp(await readJson(req));
        return send(res, r.status, r.body);
      }
      if (route === '/state' && m === 'GET') return send(res, 200, readState());
      if (route === '/state' && (m === 'PUT' || m === 'POST')) {
        const obj = await readJson(req);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return send(res, 400, { ok: false, error: 'state must be a JSON object' });
        store.write(obj);
        return send(res, 200, { ok: true });
      }
      if (route === '/state' && m === 'DELETE') {        // extra (not in the contract): reset for tests
        store.clear();
        return send(res, 200, { ok: true });
      }
      if (route === '/log' && m === 'POST') {
        const { line } = await readJson(req);
        if (typeof line !== 'string' || !line.trim()) return send(res, 400, { ok: false, error: 'line required' });
        ensureDir();
        const text = line.slice(0, 8000).replace(/\s+$/, '').replace(/\r?\n/g, '\n    ');
        fs.appendFileSync(path.join(dir, 'life.log'), `[${new Date().toISOString()}] ${text}\n`);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { ok: false, error: `no route ${m} ${route}` });
    } catch (e) {
      return send(res, e?.status || 500, { ok: false, error: String(e?.message || e) });
    }
  }

  function mount(server) {
    logger = (s) => server.config.logger.info(s, { timestamp: true });
    // (createBrain's logger forwards to `logger`, which now points at Vite's)
    server.middlewares.use('/api/brain', handle);
    logger(`[brain] /api/brain ready · ${brain.keys.length} key(s) · state ${path.relative(server.config.root, dir)}/`);
  }

  return {
    name: 'everland-brain',
    apply: 'serve',                    // dev + preview only; never part of `vite build`
    configResolved(config) {
      const env = loadEnv(config.mode, config.root, '');
      const keys = keysFrom(env);
      dir = path.join(config.root, '.everland-brain');
      store = stateStore(dir);
      brain = createBrain({ keys, log: (s) => logger(s) });
    },
    configureServer: mount,
    configurePreviewServer: mount,
  };
}

export { parseDuration, stripThink, parseJsonLoose };   // exported for tests / scripts
