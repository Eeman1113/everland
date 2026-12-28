// =====================================================================================================
// brain-core.mjs — the Groq proxy for the LLM-driven resident, usable in-process (server/resident-server.mjs)
// and over HTTP (server/brainPlugin.js, the Vite dev/preview plugin). No Vite, no npm deps.
//
//   const brain = createBrain({ keys, log })
//   await brain.chat({ tier: 'small'|'big', messages, json = true, maxTokens = 700, temperature = 0.8 })
//        → { ok:true, content, json, model, key:'k2', usage } | { ok:false, error, exhausted?, retryAfterMs? }
//   await brain.chatHttp(reqBody) → { status, body }   (what POST /api/brain/chat answers)
//   brain.budget()  → { small:{remaining,limit,…}, big:{…}, inflight, queued, keys:[per (key, model) status] }
//   stateStore(dir) → { dir, file, prev, read(), write(obj), clear() }   atomic tmp+rename, keeps state.prev.json
//   parseEnvFile(path) → { KEY: 'value' }   ·   keysFrom(env) → ['k1', …]  (GROQ_API_KEYS, comma separated)
//
// Groq limits (measured): 100 requests per key per model, refilling one every ~14m24s (reset-requests is
// "time until full"), and 8 000 tokens/min. We keep a per-pair estimate that refills linearly with time, so
// picks stay sensible between calls. At most 2 upstream calls in flight; the rest queue FIFO.
// Model chains — small: gpt-oss-20b → qwen3.8-27b → gpt-oss-120b; big: gpt-oss-120b → qwen3.8-27b → gpt-oss-20b.
// 429s cool the pair with exponential backoff + jitter (at least retry-after); requests that can't fit the per-minute
// token limit are shrunk or never sent; json_validate_failed is salvaged from failed_generation or retried on the next
// model; identical failure lines are collapsed (one per 5 min). In the resident server this is only the fallback
// behind the local model (server/local-llm.mjs).
// =====================================================================================================
import fs from 'node:fs';
import path from 'node:path';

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
const RATE_BASE_MS = 2e3, RATE_MAX_MS = 15 * 60e3;     // 429 backoff per pair: base·2^(hits-1) + jitter, capped
const MIN_COMPLETION = 256;                            // below this much completion room a request isn't worth sending
const LOG_REPEAT_MS = 5 * 60e3;                        // identical failure lines (status+model) at most once per 5 min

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
    this.rateHits = 0;                                            // consecutive 429s (exponential backoff)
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
      lastStatus: this.lastStatus, calls: this.calls, seen: !!this.seenAt, rateHits: this.rateHits,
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
    this._seen = new Map();                                       // failure-line key → { at, suppressed }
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

  /** In-process API: → { ok:true, content, json, model, key, usage } | { ok:false, error, exhausted?, retryAfterMs? } (never throws). */
  async chat(reqBody) {
    try { return (await this.chatHttp(reqBody)).body; } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  }

  /** Same, with the HTTP status the proxy route answers with: → { status, body }. */
  async chatHttp(reqBody = {}) {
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
          // pairs we skipped for this request (too large, bad JSON, errors) aren't out of quota: not exhaustion
          if (skip.size && this.pick(tier, needTok, new Set()).pair) return { status: 502, body: { ok: false, error: lastErr } };
          const retryAfterMs = Number.isFinite(sel.waitMs) ? Math.ceil(sel.waitMs) : 15 * 60e3;
          return { status: 429, body: { ok: false, error: 'all keys/models exhausted', exhausted: true, retryAfterMs } };
        }
        attempt++;
        const r = await this._call(sel.pair, tier, messages, json, maxTokens, temperature, promptTok);
        if (r.ok) return { status: 200, body: r.body };
        lastErr = r.error;
        if (r.skipPair) skip.add(sel.pair);
        if (r.skipModel) for (const p of this.pairs) if (p.model === sel.pair.model) skip.add(p);
        if (r.noCall) attempt--;                                 // nothing was sent: doesn't use up an attempt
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
  async _call(pair, tier, messages, json, maxTokens, temperature, promptTok = 0) {
    // Groq counts prompt + max_completion_tokens against the per-minute token limit: never send a request that
    // can't fit (that is a 413/429 "request too large" every time); shrink the completion budget to fit instead.
    const room = Math.floor(pair.limitTok - promptTok - 150);
    if (room < MIN_COMPLETION) return { ok: false, error: `request too large for ${short(pair.model)} (~${promptTok} prompt tok, limit ${pair.limitTok}/min)`, skipModel: true, noCall: true };
    const body = { model: pair.model, messages, max_completion_tokens: Math.min(maxTokens, room), temperature };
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
      pair.rateHits = 0;
      this._log(tier, pair, st, data?.usage?.total_tokens, ms);
      if (json && !parsed) return { ok: false, error: 'model returned non-JSON', skipPair: true };
      return { ok: true, body: { ok: true, content, json: parsed, model: pair.model, key: pair.label, usage: data?.usage || null } };
    }
    const tooBig = st === 413 || /request too large|reduce your message size/i.test(errMsg);
    if (st === 400 && data?.error?.code === 'json_validate_failed') {
      // the model produced almost-JSON; salvage it if we can (not an error worth logging), else try another model
      const salvage = parseJsonLoose(stripThink(data.error.failed_generation));
      this._log(tier, pair, salvage ? 'JSONFIX' : st, null, ms, salvage ? 'salvaged failed_generation' : 'json_validate_failed');
      if (salvage) return { ok: true, body: { ok: true, content: JSON.stringify(salvage), json: salvage, model: pair.model, key: pair.label, usage: null } };
      return { ok: false, error: 'json_validate_failed', skipModel: true };
    }
    this._log(tier, pair, st, null, ms, errMsg.slice(0, 120));
    if (tooBig) return { ok: false, error: 'request too large', skipModel: true };   // not a rate problem: don't cool
    if (st === 429) {
      // exponential backoff with jitter, never shorter than what Groq asks for (retry-after or "try again in 7.5s")
      pair.rateHits++;
      const ra = parseDuration(res.headers.get('retry-after'));
      const hint = parseDuration((errMsg.match(/try again in ([\d.hms]+)/i) || [])[1]);
      const reset = pair.reqNow() <= 0 ? pair.reqWaitMs() : 0;
      const expo = Math.min(RATE_MAX_MS, RATE_BASE_MS * 2 ** (pair.rateHits - 1));
      const wait = Math.max(Number.isFinite(ra) ? ra : 0, Number.isFinite(hint) ? hint : 0, reset, expo);
      pair.coolUntil = Date.now() + Math.min(RATE_MAX_MS, Math.round(wait * (1 + Math.random() * 0.3)));
      return { ok: false, error: 'rate limited', skipPair: true, rate: true };
    }
    if (st >= 500) { pair.coolUntil = Date.now() + 15e3; return { ok: false, error: errMsg, skipPair: true }; }
    if (st === 401 || st === 403) { pair.disabled = true; return { ok: false, error: errMsg, skipPair: true }; }
    if (st === 404) { pair.disabled = true; return { ok: false, error: errMsg, skipPair: true }; }   // model gone
    return { ok: false, error: errMsg, fatal: true };   // other 4xx: our request is wrong; retrying won't help
  }

  _log(tier, pair, st, tokens, ms, note = '') {
    // repeated failures of the same kind on the same model collapse into one line per LOG_REPEAT_MS
    let extra = '';
    if (st !== 200 && st !== 'JSONFIX') {
      const k = `${st}|${pair.model}`, t = Date.now(), seen = this._seen.get(k);
      if (seen && t - seen.at < LOG_REPEAT_MS) { seen.suppressed++; return; }
      if (seen?.suppressed) extra = ` (+${seen.suppressed} similar)`;
      this._seen.set(k, { at: t, suppressed: 0 });
      if (this._seen.size > 64) this._seen.delete(this._seen.keys().next().value);
    }
    const rem = pair.seenAt ? `${pair.reqNow()}req/${pair.tokNow()}tok` : '?';
    this.logger(`[brain] ${tier.padEnd(5)} ${short(pair.model).padEnd(13)} ${pair.label} ${st} ` +
      `${tokens ?? '-'}tok ${ms}ms rem ${rem}${note ? ' · ' + note : ''}${extra}`);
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
// Files: atomic writes, the saved-state pair, .env
// ---------------------------------------------------------------------------------------------------
/** Atomic write: tmp file in the same dir, then rename over the target. */
export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
}

/** state.json + state.prev.json in `dir`. read() falls back to the backup when the main file is missing/corrupt. */
export function stateStore(dir) {
  const file = path.join(dir, 'state.json'), prev = path.join(dir, 'state.prev.json');
  return {
    dir, file, prev,
    read() {
      for (const f of [file, prev]) {
        try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* missing or corrupt → try backup */ }
      }
      return null;
    },
    write(obj) {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(file)) fs.copyFileSync(file, prev);
      writeAtomic(file, JSON.stringify(obj));
    },
    clear() { for (const f of [file, prev]) fs.rmSync(f, { force: true }); },
  };
}

/** Minimal .env parser: KEY=value lines, # comments, optional quotes, `export ` prefix. Missing file → {}. */
export function parseEnvFile(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

export const keysFrom = (env) => String(env?.GROQ_API_KEYS || '').split(',').map((s) => s.trim()).filter(Boolean);

/** The in-process brain. `log(line)` receives one line per upstream call (and errors). */
export function createBrain({ keys = [], log = console.log } = {}) {
  return new Brain(keys, (s) => { try { log(s); } catch { /* ignore */ } });
}

export { Brain, CHAINS, parseDuration, stripThink, parseJsonLoose };
