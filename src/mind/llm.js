// =====================================================================================================
// llm.js — browser client for the local brain server (server/brainPlugin.js, CONTRACT.md §2).
// Every call is defensive: nothing here ever throws. On the static GitHub Pages build /api/brain/*
// doesn't exist, so brainAvailable() resolves false and the Mind never starts.
//   brainAvailable()  chat({ tier, messages, json, maxTokens, temperature })  budget()
//   loadState()  saveState(obj)  saveStateBeacon(obj)  log(line)
// =====================================================================================================
const BASE = '/api/brain/';   // the dev / preview server serves the plugin at the root

async function request(route, { method = 'GET', body, timeoutMs } = {}) {
  const opts = { method, headers: {} };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  if (timeoutMs) opts.signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(BASE + route, opts);
  const data = await res.json().catch(() => null);
  return { res, data };
}

/** true when the local brain server is up and has at least one key (1.5 s timeout). */
export async function brainAvailable() {
  try {
    const { res, data } = await request('health', { timeoutMs: 1500 });
    return !!(res.ok && data && data.ok);
  } catch { return false; }
}

/** → server response: { ok:true, content, json, model, key, usage } | { ok:false, error, exhausted?, retryAfterMs? } */
export async function chat({ tier = 'small', messages, json = true, maxTokens, temperature } = {}) {
  try {
    const { res, data } = await request('chat', { method: 'POST', body: { tier, messages, json, maxTokens, temperature } });
    if (data && typeof data === 'object') return data;
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/** Saved mind JSON, or null (none saved / server missing). */
export async function loadState() {
  try {
    const { res, data } = await request('state');
    return res.ok && data && typeof data === 'object' ? data : null;
  } catch { return null; }
}

export async function saveState(obj) {
  try {
    const { res, data } = await request('state', { method: 'PUT', body: obj, timeoutMs: 8000 });
    return !!(res.ok && data && data.ok);
  } catch { return false; }
}

/** Page-unload save. sendBeacon payloads are capped (~64 KB) by browsers; falls back to keepalive fetch. */
export function saveStateBeacon(obj) {
  try {
    const text = JSON.stringify(obj);
    if (navigator.sendBeacon && navigator.sendBeacon(BASE + 'state', new Blob([text], { type: 'application/json' }))) return true;
    fetch(BASE + 'state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: text, keepalive: true }).catch(() => {});
    return true;
  } catch { return false; }
}

/** → { small: { remaining, limit }, big: { remaining, limit }, keys: [...] } | null */
export async function budget() {
  try {
    const { res, data } = await request('budget');
    return res.ok && data ? data : null;
  } catch { return null; }
}

/** Fire-and-forget line for .everland-brain/life.log. */
export function log(line) {
  try {
    request('log', { method: 'POST', body: { line: String(line) } }).catch(() => {});
  } catch { /* ignore */ }
}
