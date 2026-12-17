// =====================================================================================================
// Watcher.js — watching the hosted resident. The resident lives 24/7 on a server (server/resident-server.mjs);
// a browser tab only *watches*: it polls the public, read-only presence feed and lets the ordinary in-browser
// sim act out what the server says they're doing (walk there with A*, ride the tram, sit, work, talk).
//
//   RemoteMind        stands in for Mind inside the usual Resident body (src/mind/Body.js): nextAction() returns
//                     the server's current place; bubbles and conversations are replayed; nothing is decided here.
//   WatchedResident   Resident without persistence (the server owns the life) and with the look from the feed.
//   hostedUrl()       ?resident=<url> → remembered in localStorage → HOSTED_URL below. ?resident=off disables.
//
// The town's clock follows the server's clock (the resident's day must match the sky), so time-speed settings
// don't apply while watching.
// =====================================================================================================
import { Resident } from './Body.js';

/** Default backend (the Cloudflare tunnel in front of port 5673 on the resident server). */
export const HOSTED_URL = 'https://pavilion-buzz-laws-altered.trycloudflare.com';
const KEY = 'everland.resident.url';
const POLL_S = 2;

export function hostedUrl() {
  let q = null; try { q = new URLSearchParams(location.search).get('resident'); } catch { /* ignore */ }
  if (q === 'off' || q === 'local') return null;
  if (q) { try { localStorage.setItem(KEY, q); } catch { /* ignore */ } return q.replace(/\/+$/, ''); }
  let s = null; try { s = localStorage.getItem(KEY); } catch { /* ignore */ }
  return (s || HOSTED_URL || '').replace(/\/+$/, '') || null;
}

async function getJSON(url, ms = 4000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** → { url, presence } when a hosted resident answers, else null (never throws). */
export async function probeHosted() {
  const url = hostedUrl(); if (!url) return null;
  // served by the resident server itself (http://host:5673/)? then the feed is right here, same origin
  const cands = [];
  try { if (!new URLSearchParams(location.search).get('resident') && /^https?:$/.test(location.protocol)) cands.push(location.origin); } catch { /* ignore */ }
  cands.push(url);
  for (const u of cands) {
    try {
      const h = await getJSON(`${u}/api/brain/health`, 3000);
      if (!h?.ok || h.mode !== 'hosted') continue;
      const presence = await getJSON(`${u}/api/brain/presence`, 4000);
      if (presence?.resident) return { url: u, presence };
    } catch { /* next */ }
  }
  return null;
}

/** The last `n` lines of the resident's life log (log.txt on the server) → { name, lines } | null. */
export async function fetchLog(url, n = 400) {
  try { return await getJSON(`${url}/api/brain/log?lines=${n}`, 6000); } catch { return null; }
}

/** The server's game time right now (its clock keeps running between polls). */
export function serverGameTime(p) {
  const c = p.clock; return c.gameTime + Math.max(0, Date.now() - c.serverNow) / 1000 / (c.secondsPerHour || 30);
}

/** Option id the in-browser body understands, for the server's current place. */
function targetId(r) {
  if (!r || r.kind === 'think' || !r.placeId) return null;
  if (r.kind === 'sleep') return 'sleep';
  const id = String(r.placeId);
  return id.includes('#') ? id.split('#')[0] : id; // bench#3 → bench (the body picks a free seat nearby)
}

class RemoteMind {
  constructor(res, url, presence) {
    this.res = res; this.url = url; this.p = null; this.pollT = 0; this.busy = false; this.seen = new Set(); this.fails = 0;
    this.apply(presence, true);
  }

  // ---- the Mind API the body calls (decisions all come from the server)
  profile() { return this.p ? { name: this.p.resident.name } : null; }
  knows() { return false; }
  serialize() { return null; }
  onEvent() {}
  maybeTalk() { return null; }

  nextAction() {
    const r = this.p?.resident, id = targetId(r); if (!id) return null;
    const now = serverGameTime(this.p);
    return { id, hours: Math.max(0.2, (r.untilT ?? now + 0.5) - Math.max(now, r.arriveT ?? now)), note: 'hosted' };
  }

  update(dt) {
    if ((this.pollT -= dt) > 0 || this.busy) return;
    this.pollT = POLL_S * Math.min(8, 1 + this.fails); this.busy = true;
    getJSON(`${this.url}/api/brain/presence`).then((p) => { this.fails = 0; this.apply(p); })
      .catch(() => { this.fails++; }).finally(() => { this.busy = false; });
  }

  // ---- follow the feed
  apply(p, first = false) {
    if (!p?.resident) return;
    const prev = this.p; this.p = p;
    const res = this.res, g = res.game;
    // the town's clock is the server's clock
    const st = serverGameTime(p), dn = g.dayNight;
    if (dn) {
      dn.timeScale = 1;
      const local = (dn.day - 1) * 24 + dn.hour;
      if (Math.abs(local - st) > 0.08) { dn.day = Math.floor(st / 24) + 1; dn.hour = st - Math.floor(st / 24) * 24; }
    }
    if (g.weather && p.clock.weather && (g.weather.state !== p.clock.weather || !g.weather.locked)) g.weather.set(p.clock.weather, true);
    if (!res.agent) return;
    res.applyLook(p.resident);
    // where they should be: interrupt the in-browser activity when the server moved on
    const id = targetId(p.resident), cur = res.agent.goal?.optionId;
    const changed = !prev || targetId(prev.resident) !== id || prev.resident.untilT !== p.resident.untilT;
    if (id && (first || changed) && cur !== id) {
      const a = res.agent;
      if (first && p.resident.state !== 'walking' && p.resident.state !== 'riding') res.teleport(id === 'sleep' ? 'home' : id);
      else if (!res.act(this.nextAction())) { /* mid-trip: nextAction() picks it up on arrival */ }
      if (first) a.until = Math.min(a.until, res.mgr.gameTime + 0.02);
    }
    // conversations and speech bubbles, replayed
    if (p.chat && !res.chat) res.startChat(p.chat.with);
    if (!p.chat && res.chat && !first) res.endChat('done');
    for (const b of p.bubbles || []) {
      const k = `${b.t}|${b.who}|${b.text}`; if (this.seen.has(k)) continue;
      this.seen.add(k);
      const left = (b.untilMs - Date.now()) / 1000; if (first || left < 0.8) continue;
      if (b.who !== 'me' && res.chat?.b?.id !== b.who) res.startChat(b.who);
      res.say(b.who, b.text, Math.min(9, left));
    }
    if (this.seen.size > 200) this.seen = new Set([...this.seen].slice(-100));
  }
}

export class WatchedResident extends Resident {
  constructor(game, url, presence) {
    const r = presence.resident;
    super(game, { v: 1, mind: null, body: { name: r.name, model: r.model } });
    this.url = url; this.presence = presence;
  }

  async wake() {
    this.mind = new RemoteMind(this, this.url, this.presence);
    this.ready = true;
    this.applyLook(this.presence.resident);
    console.info(`[resident] watching ${this.presence.resident.name}, who lives on ${this.url}`);
  }

  applyLook(r) {
    const a = this.agent; if (!a || !r) return;
    if (r.name && a.name !== r.name) a.name = r.name;
    if (r.model && r.model !== a.model) { a.model = r.model; if (a.view) { this.mgr.views.release(a.view); a.view = null; this.mgr.viewTimer = 0; } }
  }

  applyProfile() {}
  flush() {} // the server owns the life: a watcher never saves
}
