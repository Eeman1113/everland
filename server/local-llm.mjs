// =====================================================================================================
// local-llm.mjs — the resident's primary model: a local Ollama (no rate limits), with the Groq proxy
// (brain-core.mjs) as the fallback. No npm deps.
//
//   const local = createLocalLlm({ url, model, trace, onChange })
//   await local.chat({ tier, messages, json = true, maxTokens, temperature })
//        → { ok:true, content, json, model:'local/<model>', key:'local', usage } | { ok:false, error, retryAfterMs? }
//   local.available() → { ok:true } | { ok:false, reason, retryAfterMs }   ·   local.status()   ·   local.close()
//
//   const llm = createRouter({ local, groq, log, trace })   // same chat()/budget() contract as brain-core
//
// The box's Ollama is SHARED with another app, so this client is deliberately polite:
//   · only ever the one configured model (asking for another would evict theirs; MAX_LOADED_MODELS=1)
//   · at most ONE request in flight from this process (FIFO queue); bounded num_predict and timeouts
//     (queue wait included), aborted requests are cancelled by Ollama
//   · keep_alive -1, think:false (qwen3.5 would think otherwise), format:'json' when JSON is wanted
//   · health = GET /api/ps (+ /api/tags), never a generation. If ps shows other models loaded but not ours,
//     we don't call at all (it would evict them)
//   · circuit breaker: after `threshold` consecutive transport/HTTP failures, stay off local for
//     base·2^k (capped at 2 min) and let the router use Groq; one trial call when it expires (half-open)
// =====================================================================================================
import { stripThink, parseJsonLoose } from './brain-core.mjs';

const errText = (e) => (e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : String(e?.cause?.code || e?.message || e));

const DEFAULTS = {
  url: 'http://127.0.0.1:11434',
  model: 'qwen3.5-text:9b',
  timeoutMs: { small: 75e3, big: 120e3 },   // per request, queue wait included (Ollama may be busy with the other app)
  maxPredict: 1600,                          // num_predict cap (the reflect asks for 2200 on Groq, where reasoning eats some)
  healthEveryMs: 30e3, healthTimeoutMs: 5e3, healthFailsDown: 3,
  breaker: { threshold: 3, baseMs: 15e3, maxMs: 120e3 },
};

class LocalLlm {
  constructor(o) {
    this.url = String(o.url || DEFAULTS.url).replace(/\/+$/, '');
    this.model = o.model || DEFAULTS.model;
    this.label = 'local/' + this.model;
    this.timeoutMs = { ...DEFAULTS.timeoutMs, ...(o.timeoutMs || {}) };
    this.maxPredict = o.maxPredict || DEFAULTS.maxPredict;
    this.breaker = { ...DEFAULTS.breaker, ...(o.breaker || {}) };
    this.healthEveryMs = o.healthEveryMs ?? DEFAULTS.healthEveryMs;
    this.healthTimeoutMs = o.healthTimeoutMs ?? DEFAULTS.healthTimeoutMs;
    this.healthFailsDown = o.healthFailsDown ?? DEFAULTS.healthFailsDown;
    this.fetch = o.fetch || globalThis.fetch;
    this.trace = o.trace || (() => {});
    this.onChange = o.onChange || (() => {});

    this.queue = []; this.inflight = 0; this.maxInflightSeen = 0;
    this.fails = 0; this.openUntil = 0; this.opens = 0;            // breaker
    this.health = { ok: null, reason: '', fails: 0, at: 0 };        // null = not checked yet (assume usable)
    this.down = false; this.downReason = '';
    this.stats = { calls: 0, ok: 0, failed: 0, retries: 0, nonJson: 0, promptTok: 0, genTok: 0 };
    this._timer = null;
    if (o.autoHealth !== false && this.healthEveryMs > 0) {
      this.checkHealth();
      this._timer = setInterval(() => this.checkHealth(), this.healthEveryMs);
      this._timer.unref?.();
    }
  }

  close() { if (this._timer) clearInterval(this._timer); this._timer = null; }

  _setDown(reason) {
    if (!this.down) { this.down = true; this.downReason = reason; this.onChange('down', reason); }
    else this.downReason = reason;
  }
  _setUp() { if (this.down) { this.down = false; this.downReason = ''; this.onChange('up'); } }

  /** Should the router try local right now? */
  available(t = Date.now()) {
    if (this.health.ok === false) return { ok: false, reason: this.health.reason, retryAfterMs: this.healthEveryMs };
    if (t < this.openUntil) return { ok: false, reason: `circuit open after ${this.fails} failures (${this.lastError || '?'})`, retryAfterMs: this.openUntil - t };
    return { ok: true };
  }

  // ------------------------------------------------------------------ health (no generation)
  async _getJson(pathname) {
    const res = await this.fetch(this.url + pathname, { signal: AbortSignal.timeout(this.healthTimeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${pathname}`);
    return res.json();
  }
  async checkHealth() {
    if (this._checking) return this._checking;
    this._checking = (async () => {
      let ok = false, reason = '';
      try {
        const ps = await this._getJson('/api/ps');
        const loaded = (ps?.models || []).map((m) => m.name || m.model);
        if (loaded.includes(this.model)) ok = true;
        else if (loaded.length) reason = `Ollama has ${loaded.join(', ')} loaded, not ${this.model} (won't evict it)`;
        else {
          const tags = await this._getJson('/api/tags');
          if ((tags?.models || []).some((m) => (m.name || m.model) === this.model)) ok = true;   // idle; ours loads on demand
          else reason = `${this.model} is not installed in Ollama`;
        }
      } catch (e) { reason = `Ollama unreachable (${errText(e)})`; }
      const h = this.health;
      h.at = Date.now();
      if (ok) {
        h.fails = 0; h.reason = '';
        if (h.ok === false) this.trace(`[local] health ok again (${this.model})`);
        h.ok = true;
      } else {
        h.fails++; h.reason = reason;
        // an unreachable server needs a few misses in a row; a wrong/missing model is decisive at once
        if (h.fails >= this.healthFailsDown || !/unreachable/.test(reason)) {
          if (h.ok !== false) this.trace(`[local] unhealthy: ${reason}`);
          h.ok = false; this._setDown(reason);
        }
      }
      return h.ok !== false;
    })().finally(() => { this._checking = null; });
    return this._checking;
  }

  // ------------------------------------------------------------------ the one-at-a-time queue
  _run(job) {
    return new Promise((resolve) => { this.queue.push({ job, resolve }); this._pump(); });
  }
  _pump() {
    if (this.inflight >= 1 || !this.queue.length) return;
    const { job, resolve } = this.queue.shift();
    this.inflight++; this.maxInflightSeen = Math.max(this.maxInflightSeen, this.inflight);
    job().catch((e) => ({ ok: false, error: String(e?.message || e) }))
      .then((r) => { this.inflight--; resolve(r); this._pump(); });
  }

  _fail(error, { service = true } = {}) {
    this.stats.failed++;
    this.lastError = error;
    if (service) {
      this.fails++;
      if (this.fails >= this.breaker.threshold) {
        const ms = Math.min(this.breaker.maxMs, this.breaker.baseMs * 2 ** this.opens);
        this.opens++; this.openUntil = Date.now() + ms;
        this.trace(`[local] circuit open for ${Math.round(ms / 1000)}s after ${this.fails} failures (${error})`);
        this._setDown(`${error}; ${this.fails} failures in a row`);
      }
    }
    return { ok: false, error: 'local: ' + error, retryAfterMs: Math.max(3000, this.openUntil - Date.now()) };
  }

  /** In-process API, same contract as brain-core's chat() (never throws). */
  async chat(req = {}) {
    try { return await this._chat(req); } catch (e) { return { ok: false, error: 'local: ' + String(e?.message || e) }; }
  }
  async _chat(req) {
    const tier = req.tier === 'big' ? 'big' : 'small';
    const messages = Array.isArray(req.messages) ? req.messages
      .filter((m) => m && typeof m.content === 'string')
      .map((m) => ({ role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user', content: m.content })) : [];
    if (!messages.length) return { ok: false, error: 'messages required' };
    const json = req.json !== false;
    const numPredict = Math.max(16, Math.min(this.maxPredict, Number(req.maxTokens) || 700));
    const temperature = Number.isFinite(Number(req.temperature)) ? Number(req.temperature) : 0.8;
    const timeout = this.timeoutMs[tier];
    const deadline = Date.now() + timeout;

    return this._run(async () => {
      const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      for (let attempt = 0; attempt < 2; attempt++) {
        // the nudge retry gets a fresh (shorter) window; the first try includes the time spent queued here
        const left = attempt === 0 ? deadline - Date.now() : Math.min(timeout, 60e3);
        if (left < 5e3) return this._fail('timed out waiting in queue', { service: false });
        const msgs = attempt === 0 ? messages : [...messages, {
          role: 'user', content: 'Your last reply was cut off or was not a JSON object. Reply with one complete JSON object only, and keep it brief.',
        }];
        const body = {
          model: this.model, stream: false, think: false, keep_alive: -1, messages: msgs,
          options: { temperature, num_predict: numPredict },
        };
        if (json) body.format = 'json';
        const t0 = Date.now();
        this.stats.calls++;
        let res, data;
        try {
          res = await this.fetch(this.url + '/api/chat', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
            signal: AbortSignal.timeout(left),
          });
          data = await res.json().catch(() => null);
        } catch (e) {
          this.trace(`[local] ${tier.padEnd(5)} ERR ${Date.now() - t0}ms · ${errText(e)}`);
          return this._fail(errText(e) === 'timeout' ? `timeout after ${Math.round((Date.now() - t0) / 1000)}s` : 'network: ' + errText(e));
        }
        const ms = Date.now() - t0;
        if (!res.ok) {
          const msg = String(data?.error || `HTTP ${res.status}`).slice(0, 160);
          this.trace(`[local] ${tier.padEnd(5)} ${res.status} ${ms}ms · ${msg}`);
          if (res.status === 404) { this.health.ok = false; this.health.reason = msg; this._setDown(msg); return this._fail(msg, { service: false }); }
          return this._fail(`HTTP ${res.status}: ${msg}`);
        }
        // the service answered: whatever the content, it's healthy
        this.fails = 0; this.opens = 0; this.openUntil = 0;
        this._setUp();
        const pt = data?.prompt_eval_count || 0, gt = data?.eval_count || 0;
        usage.prompt_tokens += pt; usage.completion_tokens += gt; usage.total_tokens += pt + gt;
        this.stats.promptTok += pt; this.stats.genTok += gt;
        const content = stripThink(data?.message?.content);
        const parsed = json ? parseJsonLoose(content) : parseJsonLoose(content.includes('{') ? content : '');
        this.trace(`[local] ${tier.padEnd(5)} 200 ${pt}+${gt}tok ${ms}ms${data?.done_reason && data.done_reason !== 'stop' ? ' · ' + data.done_reason : ''}${json && !parsed ? ' · non-JSON' : ''}`);
        if (!json || parsed) {
          this.stats.ok++;
          return { ok: true, content, json: parsed, model: this.label, key: 'local', usage };
        }
        this.stats.nonJson++;
        if (attempt === 0) this.stats.retries++;
      }
      return this._fail('model returned non-JSON twice', { service: false });
    });
  }

  budget() {
    // effectively unlimited, but reported so the Mind keeps its normal pacing (its scale tops out at 1.1)
    return { small: { remaining: 1000, limit: 1000, model: this.label }, big: { remaining: 1000, limit: 1000, model: this.label }, inflight: this.inflight, queued: this.queue.length };
  }

  status() {
    return {
      model: this.label, url: this.url, available: this.available(), down: this.down, downReason: this.downReason,
      health: { ...this.health }, breaker: { fails: this.fails, opens: this.opens, openMs: Math.max(0, this.openUntil - Date.now()) },
      inflight: this.inflight, queued: this.queue.length, maxInflightSeen: this.maxInflightSeen, stats: { ...this.stats },
    };
  }
}

export function createLocalLlm(opts = {}) { return new LocalLlm(opts); }

// ---------------------------------------------------------------------------------------------------
// Router: local primary → Groq fallback → { ok:false, exhausted } only when both are out
// ---------------------------------------------------------------------------------------------------
/**
 * @param local  a LocalLlm or null (disabled)
 * @param groq   a brain-core Brain or null; `groqKeys` = how many keys it has (0 → no fallback)
 * @param log    meaningful events for log.txt (rate-limited here)
 * @param trace  chatty per-call lines (stdout)
 */
export function createRouter({ local = null, groq = null, groqKeys = 0, log = () => {}, trace = () => {}, downLogEveryMs = 10 * 60e3 } = {}) {
  let lastDownLog = 0, downLogged = false;
  const haveGroq = !!groq && groqKeys > 0;
  const say = (s) => { try { log(s); } catch { /* ignore */ } };
  if (local) {
    const prev = local.onChange;
    local.onChange = (ev, reason) => {
      try { prev?.(ev, reason); } catch { /* ignore */ }
      if (ev === 'down') {
        if (Date.now() - lastDownLog >= downLogEveryMs) {
          lastDownLog = Date.now(); downLogged = true;
          say(`[llm] local model unavailable, ${haveGroq ? 'using Groq' : 'no Groq fallback: living on habit'} (${String(reason || '?').slice(0, 160)})`);
        }
      } else if (ev === 'up' && downLogged) { downLogged = false; say(`[llm] local model back (${local.model})`); }
    };
  }

  return {
    async chat(req) {
      let localErr = null, localRetry = null;
      if (local) {
        const av = local.available();
        if (av.ok) {
          const r = await local.chat(req);
          if (r.ok) return r;
          localErr = r.error; localRetry = r.retryAfterMs;
          // a transient hiccup that just opened the breaker is the 'down' event; per-call lines stay on stdout
        } else { localErr = 'local: ' + av.reason; localRetry = av.retryAfterMs; }
      }
      if (haveGroq) {
        const g = await groq.chat(req);
        if (g?.ok) return g;
        if (!local) return g;
        // both failed: exhaustion only when local is out too (not just a single failed call)
        const localOut = !local.available().ok;
        if (g?.exhausted && localOut) return { ...g, retryAfterMs: Math.min(g.retryAfterMs ?? Infinity, localRetry ?? Infinity) };
        return { ok: false, error: `${localErr} · groq: ${g?.error || '?'}`, retryAfterMs: Math.max(3000, Math.min(localRetry ?? 15e3, g?.retryAfterMs ?? 15e3)) };
      }
      if (!local) return { ok: false, error: 'no LLM configured', exhausted: true, retryAfterMs: 15 * 60e3 };
      if (!local.available().ok) return { ok: false, error: localErr, exhausted: true, retryAfterMs: Math.max(60e3, localRetry ?? 60e3) };
      return { ok: false, error: localErr, retryAfterMs: Math.max(3000, localRetry ?? 15e3) };
    },
    async budget() {
      if (local && local.available().ok) return { ...local.budget(), source: 'local' };
      if (haveGroq) return { ...groq.budget(), source: 'groq' };
      return { ...(local ? local.budget() : {}), small: { remaining: 0, limit: 0 }, big: { remaining: 0, limit: 0 }, source: 'none' };
    },
    status() { return { local: local?.status() || null, groq: haveGroq ? groq.budget() : null }; },
    close() { local?.close(); },
  };
}
