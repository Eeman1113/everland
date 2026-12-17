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
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv } from 'vite';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const CHAINS = {
  small: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b'],
  big: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'],
};
const MODELS = [...new Set([...CHAINS.small, ...CHAINS.big])];
const LIMIT_REQ = 100, LIMIT_TOK = 8000;             // defaults until a response tells us otherwise
const REQ_WINDOW_MS = 24 * 3600e3;                     // 100 req refill over ~a day (14m24s each)
const TOK_WINDOW_MS = 60e3;
const MAX_INFLIGHT = 2, UPSTREAM_TIMEOUT_MS = 30e3, MAX_ATTEMPTS = 5;
const MAX_TOKEN_WAIT_MS = 12e3;                        // wait this long at most for a token bucket to refill
const BODY_LIMIT = 2 * 1024 * 1024;

const short = (m) => m.replace(/^.*\//, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** '14m24s' | '2.017s' | '450ms' | '1h2m' → ms (NaN if unparseable). */
function parseDuration(s) {
  if (s == null || s === '') return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s) * 1000;
  let ms = 0, hit = false;
  for (const [, n, u] of String(s).matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    hit = true; ms += parseFloat(n) * { ms: 1, s: 1e3, m: 60e3, h: 3600e3 }[u];
  }
  return hit ? ms : NaN;
}

/** Remove <think>…</think> (and an unterminated leading one). */
function stripThink(s) {
  return String(s ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^\s*<think>[\s\S]*$/i, '').trim();
}

/** Tolerant JSON: whole string, else the first balanced {…} block (string-aware). */
function parseJsonLoose(s) {
  if (!s) return null;
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { /* fall through */ }
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Rate-limit book-keeping per (key, model) pair
// ---------------------------------------------------------------------------------------------------
class Pair {
  constructor(keyIdx, model) {
    this.keyIdx = keyIdx; this.model = model; this.label = 'k' + (keyIdx + 1);
    this.limitReq = LIMIT_REQ; this.limitTok = LIMIT_TOK;
    this.req = LIMIT_REQ; this.tok = LIMIT_TOK; this.seenAt = 0;   // last header snapshot (0 = never)
    this.reqResetMs = 0; this.tokResetMs = 0;
    this.coolUntil = 0; this.lastStatus = null; this.calls = 0; this.disabled = false;
  }
  /** Estimated remaining requests now (linear refill toward the limit). */
  reqNow(t = Date.now()) {
    if (!this.seenAt) return this.req;
    const missing = this.limitReq - this.req;
    if (missing <= 0) return this.limitReq;
    const per = this.reqResetMs > 0 ? this.reqResetMs / missing : REQ_WINDOW_MS / this.limitReq;
    return Math.min(this.limitReq, this.req + Math.floor((t - this.seenAt) / per));
  }
  tokNow(t = Date.now()) {
    if (!this.seenAt) return this.tok;
    const missing = this.limitTok - this.tok;
    if (missing <= 0) return this.limitTok;
    const rate = this.tokResetMs > 0 ? missing / this.tokResetMs : this.limitTok / TOK_WINDOW_MS;
    return Math.min(this.limitTok, Math.floor(this.tok + (t - this.seenAt) * rate));
  }
  /** ms until `need` tokens are available (0 if now). */
  tokWaitMs(need, t = Date.now()) {
    const have = this.tokNow(t);
    if (have >= need) return 0;
    if (need > this.limitTok) return Infinity;
    return Math.ceil((need - have) / (this.limitTok / TOK_WINDOW_MS));
  }
  /** ms until the next request slot (0 if now). */
  reqWaitMs(t = Date.now()) {
    if (this.reqNow(t) > 0) return 0;
    const missing = this.limitReq - this.req;
    const per = this.reqResetMs > 0 && missing > 0 ? this.reqResetMs / missing : REQ_WINDOW_MS / this.limitReq;
    return Math.max(1000, this.seenAt + per - t);
  }
  update(h) {
    const num = (k) => { const v = parseFloat(h.get(k)); return Number.isFinite(v) ? v : null; };
    const lr = num('x-ratelimit-limit-requests'), lt = num('x-ratelimit-limit-tokens');
    const rr = num('x-ratelimit-remaining-requests'), rt = num('x-ratelimit-remaining-tokens');
    if (rr == null && rt == null) return;
    if (lr) this.limitReq = lr; if (lt) this.limitTok = lt;
    if (rr != null) this.req = rr; if (rt != null) this.tok = rt;
    this.reqResetMs = parseDuration(h.get('x-ratelimit-reset-requests')) || 0;
    this.tokResetMs = parseDuration(h.get('x-ratelimit-reset-tokens')) || 0;
    this.seenAt = Date.now();
  }
  status(t = Date.now()) {
    return {
      key: this.label, model: this.model,
      remainingRequests: this.reqNow(t), limitRequests: this.limitReq,
      remainingTokens: this.tokNow(t), limitTokens: this.limitTok,
      coolingMs: Math.max(0, this.coolUntil - t), disabled: this.disabled,
      lastStatus: this.lastStatus, calls: this.calls, seen: !!this.seenAt,
    };
  }
}

// ---------------------------------------------------------------------------------------------------
// The Groq proxy: queue, pair selection, upstream call with fallback
// ---------------------------------------------------------------------------------------------------
class Brain {
  constructor(keys, logger) {
    this.keys = keys; this.logger = logger;
    this.pairs = [];
    keys.forEach((_, i) => MODELS.forEach((m) => this.pairs.push(new Pair(i, m))));
    this.inflight = 0; this.queue = [];
  }

  /** FIFO gate: at most MAX_INFLIGHT upstream jobs at once. */
  run(job) {
    return new Promise((resolve) => {
      this.queue.push({ job, resolve });
      this._pump();
    });
  }
  _pump() {
    while (this.inflight < MAX_INFLIGHT && this.queue.length) {
      const { job, resolve } = this.queue.shift();
      this.inflight++;
      job().catch((e) => ({ status: 502, body: { ok: false, error: String(e?.message || e) } }))
        .then((r) => { this.inflight--; resolve(r); this._pump(); });
    }
  }

  /**
   * Best usable pair for a tier: walk the model chain in order; within a model take the key with the most
   * remaining requests that isn't cooling and has token headroom. Returns { pair } or { waitMs } (soonest
   * a pair becomes usable) or { waitMs: Infinity } when nothing will be usable for a long while.
   */
  pick(tier, needTok, skip) {
    const t = Date.now();
    let soonest = Infinity;
    for (const model of CHAINS[tier]) {
      let best = null;
      for (const p of this.pairs) {
        if (p.model !== model || p.disabled || skip.has(p)) continue;
        const wait = Math.max(p.coolUntil - t, p.reqWaitMs(t), p.tokWaitMs(needTok, t));
        if (wait > 0) { soonest = Math.min(soonest, wait); continue; }
        if (!best || p.reqNow(t) > best.reqNow(t)) best = p;
      }
      if (best) return { pair: best };
    }
    return { waitMs: soonest };
  }

  async chat(reqBody) {
    if (!this.keys.length) return { status: 502, body: { ok: false, error: 'no GROQ_API_KEYS configured' } };
    const tier = reqBody.tier === 'big' ? 'big' : 'small';
    const messages = Array.isArray(reqBody.messages) ? reqBody.messages
      .filter((m) => m && typeof m.content === 'string')
      .map((m) => ({ role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user', content: m.content })) : [];
    if (!messages.length) return { status: 400, body: { ok: false, error: 'messages required' } };
    const json = reqBody.json !== false;                       // contract default: json = true
    const maxTokens = Math.max(16, Math.min(4096, Number(reqBody.maxTokens) || 700));
    const temperature = Number.isFinite(Number(reqBody.temperature)) ? Number(reqBody.temperature) : 0.8;
    // token headroom: rough prompt estimate (~3.5 chars/token) + a share of the completion budget
    const promptTok = Math.ceil(messages.reduce((n, m) => n + m.content.length + 8, 0) / 3.5);
    const needTok = Math.min(LIMIT_TOK, promptTok + Math.min(maxTokens, 500));

    return this.run(async () => {
      const skip = new Set();
      let lastErr = 'no usable model/key', tokenWaited = 0, lastRate = false;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; ) {
        const sel = this.pick(tier, needTok, skip);
        if (!sel.pair) {
          // only a short token-bucket wait is worth sitting through; otherwise report exhaustion
          if (sel.waitMs <= 5000 && tokenWaited + sel.waitMs <= MAX_TOKEN_WAIT_MS) {
            tokenWaited += sel.waitMs + 50; await sleep(sel.waitMs + 50); continue;
          }
          const retryAfterMs = Number.isFinite(sel.waitMs) ? Math.ceil(sel.waitMs) : 15 * 60e3;
          return { status: 429, body: { ok: false, error: 'all keys/models exhausted', exhausted: true, retryAfterMs } };
        }
        attempt++;
        const r = await this._call(sel.pair, tier, messages, json, maxTokens, temperature);
        if (r.ok) return { status: 200, body: r.body };
        lastErr = r.error;
        if (r.skipPair) skip.add(sel.pair);
        if (r.fatal) return { status: 502, body: { ok: false, error: r.error } };
        lastRate = !!r.rate;
      }
      // out of attempts: if nothing is usable any more that's exhaustion, else a transient failure
      const left = this.pick(tier, needTok, new Set());
      if (!left.pair) {
        const retryAfterMs = Number.isFinite(left.waitMs) ? Math.ceil(left.waitMs) : 15 * 60e3;
        return { status: 429, body: { ok: false, error: 'all keys/models exhausted', exhausted: true, retryAfterMs } };
      }
      if (lastRate) return { status: 429, body: { ok: false, error: lastErr, retryAfterMs: 2000 } };
      return { status: 502, body: { ok: false, error: lastErr } };
    });
  }

  /** One upstream request on one pair → { ok, body } | { ok:false, error, skipPair, fatal }. */
  async _call(pair, tier, messages, json, maxTokens, temperature) {
    const body = { model: pair.model, messages, max_completion_tokens: maxTokens, temperature };
    if (pair.model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
    // qwen3.8 on Groq: no reasoning unless asked; 'hidden' guarantees none leaks into content
    else if (pair.model.startsWith('qwen/')) body.reasoning_format = 'hidden';
    if (json) body.response_format = { type: 'json_object' };

    const t0 = Date.now();
    pair.calls++;
    let res, data = null;
    try {
      res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + this.keys[pair.keyIdx] },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      pair.update(res.headers);
      data = await res.json().catch(() => null);
    } catch (e) {
      const msg = e?.name === 'TimeoutError' ? 'upstream timeout' : 'network: ' + (e?.message || e);
      pair.lastStatus = 'ERR'; pair.coolUntil = Date.now() + 20e3;
      this._log(tier, pair, 'ERR', null, Date.now() - t0, msg);
      return { ok: false, error: msg, skipPair: true };
    }
    const ms = Date.now() - t0, st = res.status;
    pair.lastStatus = st;
    const errMsg = data?.error?.message || `HTTP ${st}`;

    if (st === 200) {
      const msg = data?.choices?.[0]?.message || {};
      const content = stripThink(msg.content);
      const parsed = json ? parseJsonLoose(content) : parseJsonLoose(content.includes('{') ? content : '');
      this._log(tier, pair, st, data?.usage?.total_tokens, ms);
      if (json && !parsed) return { ok: false, error: 'model returned non-JSON', skipPair: true };
      return { ok: true, body: { ok: true, content, json: parsed, model: pair.model, key: pair.label, usage: data?.usage || null } };
    }
    this._log(tier, pair, st, null, ms, errMsg.slice(0, 120));
    if (st === 429) {
      const ra = parseDuration(res.headers.get('retry-after'));
      const reset = pair.reqNow() <= 0 ? pair.reqWaitMs() : pair.tokWaitMs(LIMIT_TOK / 2);
      pair.coolUntil = Date.now() + Math.max(1000, Number.isFinite(ra) ? ra : reset || 60e3);
      return { ok: false, error: 'rate limited', skipPair: true, rate: true };
    }
    if (st >= 500) { pair.coolUntil = Date.now() + 15e3; return { ok: false, error: errMsg, skipPair: true }; }
    if (st === 401 || st === 403) { pair.disabled = true; return { ok: false, error: errMsg, skipPair: true }; }
    if (st === 404) { pair.disabled = true; return { ok: false, error: errMsg, skipPair: true }; }   // model gone
    if (st === 400 && data?.error?.code === 'json_validate_failed') {
      // the model produced almost-JSON; salvage it if we can, else let another model try
      const salvage = parseJsonLoose(stripThink(data.error.failed_generation));
      if (salvage) return { ok: true, body: { ok: true, content: JSON.stringify(salvage), json: salvage, model: pair.model, key: pair.label, usage: null } };
      return { ok: false, error: errMsg, skipPair: true };
    }
    return { ok: false, error: errMsg, fatal: true };   // other 4xx: our request is wrong; retrying won't help
  }

  _log(tier, pair, st, tokens, ms, note = '') {
    const rem = pair.seenAt ? `${pair.reqNow()}req/${pair.tokNow()}tok` : '?';
    this.logger(`[brain] ${tier.padEnd(5)} ${short(pair.model).padEnd(13)} ${pair.label} ${st} ` +
      `${tokens ?? '-'}tok ${ms}ms rem ${rem}${note ? ' · ' + note : ''}`);
  }

  budget() {
    const t = Date.now();
    const tierSum = (tier) => {
      let remaining = 0, limit = 0;
      for (const p of this.pairs) {
        if (!CHAINS[tier].includes(p.model) || p.disabled) continue;
        limit += p.limitReq; remaining += p.coolUntil > t ? 0 : p.reqNow(t);
      }
      const primary = this.pairs.filter((p) => p.model === CHAINS[tier][0] && !p.disabled);
      return {
        remaining, limit, model: CHAINS[tier][0],
        primary: { remaining: primary.reduce((n, p) => n + (p.coolUntil > t ? 0 : p.reqNow(t)), 0), limit: primary.reduce((n, p) => n + p.limitReq, 0) },
      };
    };
    return { small: tierSum('small'), big: tierSum('big'), inflight: this.inflight, queued: this.queue.length, keys: this.pairs.map((p) => p.status(t)) };
  }
}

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

/** Atomic write: tmp file in the same dir, then rename over the target. */
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export default function brainPlugin() {
  let brain = null, dir = '', logger = console.log;
  const ensureDir = () => fs.mkdirSync(dir, { recursive: true });
  const stateFile = () => path.join(dir, 'state.json');
  const prevFile = () => path.join(dir, 'state.prev.json');

  function readState() {
    for (const f of [stateFile(), prevFile()]) {
      try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* missing or corrupt → try backup */ }
    }
    return null;
  }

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
        const r = await brain.chat(await readJson(req));
        return send(res, r.status, r.body);
      }
      if (route === '/state' && m === 'GET') return send(res, 200, readState());
      if (route === '/state' && (m === 'PUT' || m === 'POST')) {
        const obj = await readJson(req);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return send(res, 400, { ok: false, error: 'state must be a JSON object' });
        ensureDir();
        if (fs.existsSync(stateFile())) fs.copyFileSync(stateFile(), prevFile());
        writeAtomic(stateFile(), JSON.stringify(obj));
        return send(res, 200, { ok: true });
      }
      if (route === '/state' && m === 'DELETE') {        // extra (not in the contract): reset for tests
        for (const f of [stateFile(), prevFile()]) fs.rmSync(f, { force: true });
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
    brain.logger = logger;
    server.middlewares.use('/api/brain', handle);
    logger(`[brain] /api/brain ready · ${brain.keys.length} key(s) · state ${path.relative(server.config.root, dir)}/`);
  }

  return {
    name: 'everland-brain',
    apply: 'serve',                    // dev + preview only; never part of `vite build`
    configResolved(config) {
      const env = loadEnv(config.mode, config.root, '');
      const keys = (env.GROQ_API_KEYS || '').split(',').map((s) => s.trim()).filter(Boolean);
      dir = path.join(config.root, '.everland-brain');
      brain = new Brain(keys, (s) => logger(s));
    },
    configureServer: mount,
    configurePreviewServer: mount,
  };
}

export { parseDuration, stripThink, parseJsonLoose };   // exported for tests / scripts
