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
// Travelling. The server times every trip physically (server/abstract-body.mjs, "Travel"): as long as this body needs
// to cover the real A* route at visible speeds (walk 1.9 m/s, scooter 7 m/s, the town's own trams). So the body
// plays the server's legs for real (RemoteMind.follow), and never fades or hops while it is in view or followed:
//   - the trip takes the server's shape: on foot (no local tram / bus detour), by scooter (he walks to where it is
//     parked, mounts, rides the route, parks at the destination: the scooter stays where he leaves it), or by tram
//     (walks to the server's stop, waits for the next real tram, rides it to the server's stop, walks on)
//   - a gentle time-warp: each walking / riding leg is paced toward the server's leg end, within 0.8–1.3× its pace;
//     if he is behind he keeps travelling (late, never popping) and the next activity starts when he gets there
//   - out of view and not followed, with his destination out of view too, a discreet catch-up is still allowed
//   - `res.travelMode` = 'walk' | 'scooter' | 'tram' | null (what the body acts out; Body.rideScooter / the scooter
//     renderer read it), `res.travelLeg` the server's leg, and the citizen card says "Riding his scooter to X" /
//     "On the tram to X" / "Walking to X"
// =====================================================================================================
import * as THREE from 'three';
import { Resident } from './Body.js';

/** Default backend (the Cloudflare tunnel in front of port 5673 on the resident server). */
export const HOSTED_URL = 'https://singh-courses-duties-privilege.trycloudflare.com';
const KEY = 'everland.resident.url';
const POLL_S = 2;
const WALK_MS = 1.9;        // the server's walking pace (abstract-body TRAVEL.WALK_MS); his Agent.speed is pinned to it
const SCOOTER_MS = 7;       // the server's scooter pace (TRAVEL.SCOOTER_MS ≈ 25 km/h: under the town's car speeds)
const WARP = [0.8, 1.3];    // pacing toward the server's leg end: never slower / faster than this × the leg's pace
const SEEN_MARGIN = 25;     // metres beyond the camera's focus radius that still count as "in view"
const MOUNT_MAX_M = 40;     // the parked scooter is this close: walk to it first (further: it gets on where he stands)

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

/** The town's tram stops (World pois). */
const res_stops = (m) => m.world?.pois?.tramStop || [];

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

  // ---- play the server's trip physically (see the header)
  follow(dt) {
    const res = this.res, a = res.agent, p = this.p; if (!a || !p?.resident) return;
    if (res.debugUntil && Date.now() < res.debugUntil) return; // a dev debug trip (debugTravel / debugRide) is in charge
    const r = p.resident, id = targetId(r), now = serverGameTime(p), sph = p.clock.secondsPerHour || 30, g = res.game, m = res.mgr;
    const { moving, srvTravel } = this.modes(r);
    const toTarget = !!id && a.goal?.optionId === id;
    const key = `${r.departT}|${id}`;
    if (this.tripKey !== key && srvTravel) { this.tripKey = key; this.shaped = null; this.mountAt = null; this.mountDone = false; this.modes(r); }
    if (toTarget && srvTravel && a.state === 'walking') this.shape(r, a, m);
    // walking to the parked scooter: on it once he's there (his path went by it)
    const M = this.mountAt;
    if (M && M.laid && (a.state !== 'walking' || Math.hypot(a.pos.x - M.x, a.pos.z - M.z) < 0.9)) {
      this.mountAt = null; this.mountDone = true;
      if (a.state === 'walking' && a.then === 'arrive' && this.tripMode === 'scooter') a.ride = 'scooter';
      this.modes(r);
    }
    this.pace(r, a, m, now, sph, toTarget);
    this.label(r, a, toTarget);
    // out of everyone's sight (and the place he's going too), a body still on its way after the server arrived may
    // finish the trip discreetly; in view, or followed, never: he keeps travelling and gets there late
    const arrived = !srvTravel && Number.isFinite(r.arriveT) && now >= r.arriveT;
    const behind = moving && !!id && (arrived || (!toTarget && !srvTravel));
    const f = m.focus, R = (m.focusRadius ?? 60) + SEEN_MARGIN, inView = (x, z) => Math.abs(x - f.x) + Math.abs(z - f.z) < R;
    const seen = !!g?.following || !!a.view || inView(a.pos.x, a.pos.z) || (r.to && inView(r.to.x, r.to.z));
    if (!behind || seen) { this.lagT = 0; return; }
    this.lagT = (this.lagT || 0) + dt;
    if (this.lagT > 1.5) this.finish(r, id, now); // (a moment's grace: a camera passing by shouldn't trigger it)
  }

  /** Give the local trip the server's shape (once per server trip). */
  shape(r, a, m) {
    const mode = this.tripMode, legs = r.legs || [];
    if (mode === 'walk' || mode === 'scooter') {
      // no local detour to a tram / bus stop
      if (['tram', 'bus', 'hana'].includes(a.legs?.[0]?.type)) {
        try { a.legs[0].from?.coming?.delete?.(a); } catch { /* ignore */ }
        a.legs = []; a.waitFor = null; a.patient = false;
        const d = m.destFor(a, a.goal); m.requestPath(a, d.x, d.z, 'arrive');
        if (mode === 'scooter') this.shaped = null;
      }
      // by scooter, parked a few steps away: his route goes by it first (the renderer shows it parked until he's on)
      const M = this.mountAt;
      if (mode === 'scooter' && M && !M.laid && a.path && !a.pathPending && a.then === 'arrive' && a.ride !== 'scooter') {
        M.laid = true;
        a.path = [[M.x, M.z], ...a.path.slice(a.pathIdx || 0)]; a.pathIdx = 0;
      }
      return;
    }
    if (mode === 'tram' && this.shaped !== 'tram') {
      // by tram: the server's stops, and he waits for the next real tram however long it takes
      const ride = legs.find((l) => l.mode === 'ride'); if (!ride) return;
      if (a.legs?.[0]?.type === 'tram' && a.legs[0].from?.id === ride.fromStopId && a.legs[0].to?.id === ride.toStopId) { this.shaped = 'tram'; a.patient = true; return; }
      if (a.then !== 'arrive' && a.then !== 'tramwait') return;
      const stops = res_stops(m), A = stops.find((s) => s.id === ride.fromStopId), B = stops.find((s) => s.id === ride.toStopId);
      if (!A || !B) { this.shaped = 'tram'; return; } // an older server (no stop ids): the body's own choice
      this.shaped = 'tram';
      try { a.legs?.[0]?.from?.coming?.delete?.(a); } catch { /* ignore */ }
      const dest = m.destFor(a, a.goal);
      a.ride = null; a.patient = true; a.waitFor = null;
      a.legs = [{ type: 'tram', from: A, to: B }, { type: 'walk', dest: dest.clone ? dest.clone() : { x: dest.x, y: 0, z: dest.z } }];
      const w = m.claim(a, A.pos.x, A.pos.z, 'tram') || A.pos;
      m.requestPath(a, w.x, w.z, 'tramwait');
    }
  }

  /** Pace the leg under way toward the server's end of it (WARP × the leg's own pace); his normal pace otherwise. */
  pace(r, a, m, now, sph, onTrip) {
    const hurry = m.rain ? 1.28 : 1;
    let base, v = WALK_MS;
    if (onTrip && a.state === 'walking' && a.path && !a.pathPending) {
      const legs = r.legs || [], scoot = a.ride === 'scooter';
      const srvLeg = scoot ? legs.find((l) => l.mode === 'scooter') : null;
      base = scoot ? srvLeg?.speed ?? SCOOTER_MS : (legs.find((l) => l.mode === 'walk')?.speed ?? WALK_MS * hurry) / hurry;
      // where this stretch ends on the server: the scooter leg's end, the walk to the stop (before the wait), or arrival
      let end = r.arriveT;
      if (scoot && srvLeg) end = srvLeg.t1;
      else if (a.then === 'tramwait') { const w = legs.find((l) => l.mode === 'wait'); if (w) end = w.t0; }
      let rem = 0, x = a.pos.x, z = a.pos.z;
      for (let k = a.pathIdx || 0; k < a.path.length; k++) { const [px, pz] = a.path[k]; rem += Math.hypot(px - x, pz - z); x = px; z = pz; }
      const left = (end - now) * sph;
      const need = left > 0.2 ? rem / left : Infinity; // (late: as fast as the warp allows)
      v = Math.max(base * WARP[0], Math.min(base * WARP[1], need)); // (walking: base excludes the rain hurry the sim adds)
    }
    a.speed = v;
  }

  /** The citizen card while travelling: what he is really doing, and where to. */
  label(r, a, toTarget) {
    const res = this.res, place = toTarget ? r.place : a.goal?.poi?.name || a.goal?.poi?.project?.name || null, to = place ? ` to ${place}` : '';
    let t = null;
    if (a.state === 'riding' && a.tram && !a.tram.bus && !a.sky) t = `On the tram${to}`;
    else if (a.state === 'waiting' && a.activity === 'tram') t = `Waiting for the tram at ${a.waitFor?.from?.name || 'the stop'}${to}`;
    else if (a.state === 'walking' && a.ride === 'scooter') t = `Riding his scooter${to}`;
    else if (a.state === 'walking' && this.mountAt) t = 'Walking to his scooter';
    else if (a.state === 'walking' && a.then === 'tramwait') t = `Walking to the tram stop${a.legs?.[0]?.from?.name ? ` (${a.legs[0].from.name})` : ''}`;
    else if (a.state === 'walking' && a.goal && a.then === 'arrive') t = `Walking${to}`;
    res.travelLabel = t;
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
    // by scooter, but it's parked a few steps away: walk to it first (Body.rideScooter says no until he's on it)
    const S = this.res.mgr?.scooter?.parked;
    if (srvTravel && mode === 'scooter' && a && a.ride !== 'scooter' && S && !this.mountDone) {
      const d = Math.hypot(S.x - a.pos.x, S.z - a.pos.z);
      if (d > 1.2 && d < MOUNT_MAX_M) this.mountAt ||= { x: S.x, z: S.z, yaw: S.yaw, laid: false };
    }
    res.travelMode = onTram ? 'tram' : moving ? (mode === 'scooter' && !this.mountAt ? 'scooter' : 'walk') : srvTravel ? (mode === 'scooter' && this.mountAt ? 'walk' : mode) : null;
    res.travelLeg = srvTravel ? r.legMode || null : null;
    return { moving, srvTravel, onTram };
  }

  /** Put the local body where the server says he is, doing it, for the time the server says is left. */
  finish(r, id, now) {
    const res = this.res, a = res.agent;
    this.lagT = 0; a.speed = WALK_MS; this.mountAt = null;
    if (this.bad?.has(id)) return;
    if (id !== 'sleep' && !res.goalFor({ id, hours: 1, target: r.target || null }, a)) { (this.bad ||= new Set()).add(id); return; } // a kind this tab can't act out: stay where he is
    if (!res.teleport(id === 'sleep' ? 'home' : id, { target: r.target || null })) { (this.bad ||= new Set()).add(id); this.lagT = -5; return; } // unknown here: never retried
    a.until = res.mgr.gameTime + Math.max(0.02, (r.untilT ?? now + 0.5) - now);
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
    // the citizen card: "Riding his scooter to X" / "On the tram to X" / "Walking to X" while he travels
    const m = this.mgr, d0 = m.describe.bind(m);
    m.describe = (x) => { const o = d0(x); if (x === this.agent && this.travelLabel && ['walking', 'waiting', 'riding'].includes(x.state) && !x.chatWith) o.activity = this.travelLabel; return o; };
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
