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
//
// Keeping up. The server times trips in game time (1–25 game min door to door = 0.5–12.5 real s); this tab walks
// them for real with A* at ~1.9 m/s, which takes far longer. So the watched body catches up (RemoteMind.follow):
//   - it travels the way the server does: on a server walk / scooter trip, a local detour to a tram stop is dropped;
//     on the scooter it moves at scooter pace (×SCOOTER_X); `res.travelMode` = 'walk' | 'scooter' | 'tram' | null
//     says what the body is acting out (renderers key off it), `res.travelLeg` the server's current leg mode
//   - out of sight (not followed with F, no view drawn): once the server has arrived, it finishes the trip at once
//   - in sight: a brisk pace while the server's trip runs ahead; after the server arrives, BRISK_S more seconds of
//     brisk walking (TRAM_GRACE_S on a local tram), then a quick fade out → in at the destination
// =====================================================================================================
import * as THREE from 'three';
import { Resident } from './Body.js';

/** Default backend (the Cloudflare tunnel in front of port 5673 on the resident server). */
export const HOSTED_URL = 'https://singh-courses-duties-privilege.trycloudflare.com';
const KEY = 'everland.resident.url';
const POLL_S = 2;
const BRISK = 1.45;        // brisk walking pace (× the body's own speed; stays under the sprint clip's threshold)
const SCOOTER_X = 3.2;     // scooter pace (× walking speed ≈ 6 m/s ≈ 22 km/h on screen)
const BRISK_S = 8;         // in sight: seconds of catching up after the server has arrived, then a fade
const TRAM_GRACE_S = 15;   // ... or riding / waiting for a local tram
const FADE_S = 0.45;       // the fade (ghost) before the body reappears where the server says he is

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

/** Option id the in-browser body understands, for the server's current place. Life activities (server/life) arrive
 *  already mapped: 'home' (cooking, chores, a call at home), the place he already is, a town place, or 'goto:x,z' with
 *  `resident.target` (a real building's door: clinic, hospital, pharmacy, supermarket, library, gym, a friend's home). */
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
    // a place this tab can't act out (an older or newer server's kind): stay put rather than retrying a teleport
    if (this.bad?.has(id)) return this.res.agent?.goal?.kind && this.res.agent.goal.kind !== 'think' ? { id: 'stay', hours: 0.5, note: 'hosted' } : null;
    return { id, hours: Math.max(0.2, (r.untilT ?? now + 0.5) - Math.max(now, r.arriveT ?? now)), note: 'hosted', target: r.target || null };
  }

  update(dt) {
    try { this.follow(dt); } catch (e) { console.warn('[resident] follow', e); }
    if ((this.pollT -= dt) > 0 || this.busy) return;
    this.pollT = POLL_S * Math.min(8, 1 + this.fails); this.busy = true;
    getJSON(`${this.url}/api/brain/presence`).then((p) => { this.fails = 0; this.apply(p); })
      .catch(() => { this.fails++; }).finally(() => { this.busy = false; });
  }

  // ---- keep the local body up with the server's trip (see the header)
  follow(dt) {
    const res = this.res, a = res.agent, p = this.p; if (!a || !p?.resident) return;
    if (res.debugUntil && Date.now() < res.debugUntil) return; // a dev debug trip (debugTravel / debugRide) is in charge
    const r = p.resident, id = targetId(r), now = serverGameTime(p), sph = p.clock.secondsPerHour || 30, g = res.game;
    this.baseSpeed ??= a.speed;
    const { moving, srvTravel, onTram } = this.modes(r);
    const toTarget = !!id && a.goal?.optionId === id;
    // travel the way the server does: no local detour to a tram / bus stop on a walk or scooter trip
    if (toTarget && a.state === 'walking' && srvTravel && (this.tripMode === 'walk' || this.tripMode === 'scooter') && ['tram', 'bus', 'hana'].includes(a.legs?.[0]?.type)) {
      const m = res.mgr, leg = a.legs[0];
      try { leg.from?.coming?.delete?.(a); } catch { /* ignore */ }
      a.legs = []; a.waitFor = null;
      const d = m.destFor(a, a.goal); m.requestPath(a, d.x, d.z, 'arrive');
    }
    const seen = !!g?.following || !!a.view;
    // how far behind: the server has arrived (or moved on) while this body is still on its way
    const arrived = !srvTravel && Number.isFinite(r.arriveT) && now >= r.arriveT;
    // (still on the way to an older target while the server travels: not behind yet; never jump ahead of the server)
    const behind = moving && !!id && (arrived || (!toTarget && !srvTravel));
    let pace = res.travelMode === 'scooter' ? SCOOTER_X : 1;
    if (!behind) {
      this.lagT = 0; this.fadeT = 0;
      // in sight, a server trip that will be over long before these legs get there: walk briskly from the start
      if (seen && srvTravel && a.state === 'walking' && a.path && toTarget) {
        let rem = 0, x = a.pos.x, z = a.pos.z;
        for (let k = a.pathIdx || 0; k < a.path.length; k++) { const [px, pz] = a.path[k]; rem += Math.hypot(px - x, pz - z); x = px; z = pz; }
        const left = Math.max(0, (r.arriveT - now) * sph);
        if (rem / (this.baseSpeed * pace) > left * 1.5 + 3) pace *= BRISK;
      }
      a.speed = this.baseSpeed * pace;
      return;
    }
    this.lagT = (this.lagT || 0) + dt;
    if (this.lagT < 0) return; // (a finish that failed: wait a moment)
    if (!seen && !this.fadeT) return this.finish(r, id, now);
    a.speed = this.baseSpeed * pace * BRISK;
    if (!this.fadeT && this.lagT > (onTram ? TRAM_GRACE_S : BRISK_S)) { this.fadeT = FADE_S; a.ghost = Math.max(a.ghost || 0, FADE_S + 0.1); }
    if (this.fadeT && (this.fadeT -= dt) <= 0) this.finish(r, id, now);
  }

  /** The server trip's mode → `res.travelMode` (what the body acts out: 'walk' | 'scooter' | 'tram' | null) and
   *  `res.travelLeg` (the server's current leg). Set before a trip is planned locally too (Body.rideScooter reads it). */
  modes(r) {
    const res = this.res, a = res.agent;
    const moving = !!a && (a.state === 'walking' || a.state === 'waiting' || a.state === 'riding');
    const srvTravel = r.state === 'walking' || r.state === 'riding';
    if (srvTravel) this.tripMode = r.travelMode || (r.legs?.some((l) => l.mode === 'ride') ? 'tram' : r.legs?.some((l) => l.mode === 'scooter') ? 'scooter' : 'walk'); // (older servers: from the legs)
    const onTram = !!a && (a.state === 'waiting' || a.state === 'riding');
    const mode = this.tripMode === 'scooter' ? 'scooter' : this.tripMode === 'tram' ? 'tram' : 'walk';
    res.travelMode = onTram ? 'tram' : moving ? (mode === 'scooter' ? 'scooter' : 'walk') : srvTravel ? mode : null;
    res.travelLeg = srvTravel ? r.legMode || null : null;
    return { moving, srvTravel, onTram };
  }

  /** Put the local body where the server says he is, doing it, for the time the server says is left. */
  finish(r, id, now) {
    const res = this.res, a = res.agent;
    this.lagT = 0; this.fadeT = 0; a.speed = this.baseSpeed ?? a.speed;
    if (this.bad?.has(id)) return;
    if (id !== 'sleep' && !res.goalFor({ id, hours: 1, target: r.target || null }, a)) { (this.bad ||= new Set()).add(id); return; } // a kind this tab can't act out: stay where he is
    if (!res.teleport(id === 'sleep' ? 'home' : id, { target: r.target || null })) { (this.bad ||= new Set()).add(id); this.lagT = -5; return; } // unknown here: never retried
    a.until = res.mgr.gameTime + Math.max(0.02, (r.untilT ?? now + 0.5) - now);
    a.ghost = Math.min(a.ghost || 0, 0.12); // back in view at once (the sim's springy pop-in)
    res.travelMode = null;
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
    // the citizen card shows what he is really doing (a life activity: cooking, at the clinic, on the phone…)
    res.agent.labelOverride = p.resident.optionId && p.resident.label ? String(p.resident.label) : null;
    this.modes(p.resident); // the trip's mode before any local trip is planned below
    // where they should be: interrupt the in-browser activity when the server moved on
    const id = targetId(p.resident), cur = res.agent.goal?.optionId;
    const changed = !prev || targetId(prev.resident) !== id || prev.resident.untilT !== p.resident.untilT;
    if (id && (first || changed) && cur !== id) {
      const a = res.agent;
      if (first && p.resident.state !== 'walking' && p.resident.state !== 'riding') { if (!res.teleport(id === 'sleep' ? 'home' : id, { target: p.resident.target || null })) (this.bad ||= new Set()).add(id); }
      else if (!res.act(this.nextAction())) { /* mid-trip: nextAction() picks it up on arrival */ }
      if (first) a.until = Math.min(a.until, res.mgr.gameTime + 0.02);
    }
    // conversations and speech bubbles, replayed
    if (p.chat && !res.chat) res.startChat(p.chat.with, p.chat.name, p.chat.job);
    if (!p.chat && res.chat && !first) res.endChat('done');
    for (const b of p.bubbles || []) {
      const k = `${b.t}|${b.who}|${b.text}`; if (this.seen.has(k)) continue;
      this.seen.add(k);
      const left = (b.untilMs - Date.now()) / 1000; if (first || left < 0.8) continue;
      if (b.who !== 'me' && res.chat?.b?.castAs !== b.who) res.startChat(b.who, p.chat?.with === b.who ? p.chat.name : null, p.chat?.with === b.who ? p.chat.job : null);
      res.say(b.who, b.text, Math.min(9, left));
    }
    if (this.seen.size > 200) this.seen = new Set([...this.seen].slice(-100));
  }
}

export class WatchedResident extends Resident {
  constructor(game, url, presence) {
    const r = presence.resident;
    super(game, { v: 1, mind: null, body: { name: r.name, model: r.model, cafeName: r.work?.name, age: r.age ?? undefined } }); // the server's workplace, not a guess
    this.url = url; this.presence = presence; this.cast = new Map();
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
    if (Number.isFinite(r.age) && a.age !== r.age) a.age = r.age;
    if (r.model && r.model !== a.model) { a.model = r.model; if (a.view) { this.mgr.views.release(a.view); a.view = null; this.mgr.viewTimer = 0; } }
  }

  // The server's townspeople (its town.json roster: the people the resident has known all along) aren't this tab's
  // citizens, so whoever stands right beside the resident plays the part for the visit: they take the name, and the
  // conversation's bubbles appear over them.
  castFor(sid, name, job) {
    const a = this.agent, m = this.mgr; if (!a) return null;
    const near = (x) => (x.pos.x - a.pos.x) ** 2 + (x.pos.z - a.pos.z) ** 2 < 25;
    const free = (x) => x !== a && !x.resident && !x.chatWith && x.visibleInWorld && (x.state === 'activity' || x.state === 'waiting');
    let b = this.cast.get(sid);
    if (b && m.agents.includes(b) && !b.chatWith && b.visibleInWorld && (b.goal?.kind === 'chat' || (near(b) && free(b)))) return b; // on their way over, or right here
    if (b) this.uncast(sid);
    let bd = Infinity; b = null;
    for (const x of m.agents) {
      if (x.castAs != null || !free(x) || !near(x)) continue;
      const d = (x.pos.x - a.pos.x) ** 2 + (x.pos.z - a.pos.z) ** 2; if (d < bd) { bd = d; b = x; }
    }
    if (!b) { // nobody standing beside them: the nearest passer-by in sight (out of doors, on foot) comes over to talk
      bd = 18 * 18;
      for (const x of m.agents) {
        if (x === a || x.resident || x.castAs != null || x.chatWith || x.scripted || !x.visibleInWorld || !['walking', 'activity', 'waiting'].includes(x.state)) continue;
        const d = (x.pos.x - a.pos.x) ** 2 + (x.pos.z - a.pos.z) ** 2; if (d < bd) { bd = d; b = x; }
      }
      if (!b) return null;
      const f = a.yaw, spot = new THREE.Vector3(a.pos.x + Math.sin(f) * 1.2, 0, a.pos.z + Math.cos(f) * 1.2);
      m.travel(b, { kind: 'chat', poi: { pos: spot }, spot, duration: 0.6 });
    }
    if (name) { b.realName ??= b.name; b.name = name; }
    if (job) b.castJob = job;
    b.castAs = sid; this.cast.set(sid, b); return b;
  }

  uncast(sid) {
    const b = this.cast.get(sid); this.cast.delete(sid); if (!b) return;
    if (b.realName != null) { b.name = b.realName; b.realName = undefined; }
    b.castAs = undefined; b.castJob = undefined;
  }

  startChat(sid, name, job) { const b = this.castFor(sid, name, job); return b && b.state !== 'walking' ? super.startChat(b.id) : false; }

  say(who, text, seconds) {
    if (who === 'me') return super.say('me', text, seconds);
    const b = this.cast.get(who); return b ? super.say(b.id, text, seconds) : false;
  }

  applyProfile() {}
  flush() {} // the server owns the life: a watcher never saves
}
