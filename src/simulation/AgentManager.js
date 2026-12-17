import * as THREE from 'three';
import { Agent } from './Agent.js';
import { decide, ACTIVITY, ACTIVITY_LABEL, OUTDOOR } from './Schedule.js';
import { CHAR_SCALE } from './CharacterViews.js';
import { GIVEN, FAMILY, OCCUPATIONS, PERSONALITIES, CHARACTER_MODELS, CHATTER, CHATTER_BY } from '../data/citizens.js';
import { STATION, SKY } from '../data/layout.js';
import { rng } from '../world/procedural/kit.js';
import { bus } from '../core/EventBus.js';

const TICK = 0.1;            // fixed simulation step (s)
const PATH_BUDGET = 6;       // A* searches per tick
const PATH_MS = 3;           // …and at most this many ms of searching per tick
const SLOT_GAP = 1.15;       // min distance between two reserved standing spots (m)
const STRIDE = 2.1;          // ground speed (m/s) at which the walk clip's feet stay planted (size 1): ±60° leg swing × 0.176 hip height × 2.3 scale per 1/3 s
const SIT_BACK = 0.62;       // bench POIs sit in front of the bench: shift sitters back onto the seat
const SIT_Y = 0.0;           // extra root height while sitting
const PLATFORM_EDGE_Z = STATION.platformZ - 1.8; // last walkable strip before the tracks
const TRAIN_HALF = 13;       // half length of the train's door zone along the platform
const SOCIAL = new Set(['square', 'park', 'bench', 'garden', 'river', 'platform', 'tram', 'hana', 'yatai', 'shrine', 'break', 'stroll']);
const HANA_EDGE = (SKY?.gauge ?? 1.9) + 2.25; // Hana platform edge offset from the line's centreline (SkyLine.buildPlatforms)
const SCRIPTED = new Set(['hanaWait', 'hanaBoard', 'hanaExit', 'board']);
const SPREAD = { yatai: 1.6, square: 2.4, park: 2.2, platform: 1.2, tram: 1.1, river: 1.4, garden: 1.6, shrine: 1.5, work: 0.6, break: 1.6, station: 1.0, stroll: 1.8 };

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export class AgentManager {
  constructor({ world, nav, astar, views, transport, ground }) {
    Object.assign(this, { world, nav, astar, views, transport, ground });
    this.agents = []; this.acc = 0; this.queue = []; this.rnd = rng(77);
    this.visibleCap = 32; this.population = 120;
    this.gameTime = 0; // absolute hours
    this.focus = new THREE.Vector3(); this.focusRadius = 40;
    this.rain = false; this.umbrella = 0; this.hour = 12;
    this.grid = new Map();
    this.weatherName = 'clear'; this.day = 1;
    bus.on('weather', (w) => { this.rain = w === 'rain'; this.weatherName = w; });
  }

  spawn(count, hour, day) {
    this.population = count; this.hour = hour; this.day = day;
    const r = this.rnd, P = this.world.pois;
    // outer districts are lived in too: the cottages, bookshops and workshops of the forks / writers / tools quarters
    const districtHomes = [];
    for (const b of this.world.projectBuildings || []) {
      if (!['forks', 'writing', 'tools', 'games', 'sim'].includes(b.district)) continue;
      const poi = P.factory.find((f) => f.project === b.project); if (poi) districtHomes.push({ pos: poi.pos, cap: 2, district: b.district, name: b.project?.name });
    }
    this.districtHomes = districtHomes;
    // home slots with capacity; workers live near their work (short, believable commutes)
    const slots = [...P.home.map((h) => ({ h, left: h.cap || 3 })), ...districtHomes.map((h) => ({ h, left: h.cap }))];
    const homeFor = (wp) => {
      let best = null, bd = 1e9;
      for (let k = 0; k < 10; k++) {
        const s = slots[Math.floor(r() * slots.length)]; if (s.left <= 0) continue;
        const d = wp?.pos ? Math.hypot(s.h.pos.x - wp.pos.x, s.h.pos.z - wp.pos.z) : r();
        if (d < bd) { bd = d; best = s; }
      }
      best ||= slots.find((s) => s.left > 0) || slots[Math.floor(r() * slots.length)];
      best.left--; return best.h;
    };
    const staff = new Map();
    const factoryOcc = OCCUPATIONS.find((o) => o.id === 'factory');
    const realF = P.factory.filter((f) => f.factory), projF = P.factory.filter((f) => !f.factory);
    const pickShop = (arr) => { let best = null; for (const s of arr || []) { const n = staff.get(s) || 0; if (n < 3 && (!best || n < (staff.get(best) || 0))) best = s; } return best; };
    const workPoi = (o) => {
      switch (o.work) {
        case 'shop': case 'food': case 'cafe': {
          const s = pickShop(P[o.work]); if (!s) return workPoi(factoryOcc).concat([factoryOcc]); // town has no room: works in a studio instead
          staff.set(s, (staff.get(s) || 0) + 1);
          return [s, this.keeperSpot(s)];
        }
        case 'factory': {
          const pool = realF.length && (r() < 0.45 || !projF.length) ? realF : projF;
          const f = pool[Math.floor(r() * pool.length)]; return [f, f.spots[Math.floor(r() * f.spots.length)]];
        }
        case 'station': { const s = P.station[0]; return [s, s.spots[Math.floor(r() * s.spots.length)]]; }
        case 'centre': { const c = P.centre[0]; return [c, c.pos.clone().add(new THREE.Vector3((r() - 0.5) * 5, 0, 2.5 + r() * 2))]; }
        case 'garden': { const g = P.garden[Math.floor(r() * P.garden.length)]; return [g, g.pos]; }
        case 'commute': return [{ pos: this.world.stationGate }, this.world.stationGate];
        default: return [null, null];
      }
    };
    const totalW = OCCUPATIONS.reduce((s, o) => s + o.weight, 0);
    // who each citizen is (name, job, temperament, look) comes from its own generator, so citizen #i is the same
    // person at every boot whatever the hour or weather (the resident remembers people by id across sessions)
    const ri = rng(1913);
    for (let i = 0; i < count; i++) {
      let k = ri() * totalW, occ = OCCUPATIONS[0]; for (const o of OCCUPATIONS) { k -= o.weight; if (k <= 0) { occ = o; break; } }
      const [wp, ws, swap] = workPoi(occ); if (swap) occ = swap;
      const a = new Agent(i, {
        name: `${GIVEN[Math.floor(ri() * GIVEN.length)]} ${FAMILY[Math.floor(ri() * FAMILY.length)]}`,
        occupation: occ, personality: PERSONALITIES[Math.floor(ri() * PERSONALITIES.length)],
        model: occ.model && ri() < 0.6 ? occ.model : CHARACTER_MODELS[Math.floor(ri() * CHARACTER_MODELS.length)],
        home: homeFor(occ.work === 'commute' ? { pos: this.world.stationGate } : wp), workPoi: wp, workSpot: ws ? ws.clone() : null,
        sleepAt: 22.5 + r() * 1.5, wakeAt: 5.5 + r() * 1.5 + (occ.id === 'retiree' ? 1 : 0), homeBy: 20.5 + r() * 2,
        lunchAt: 11.8 + r() * 1.1, size: (occ.id === 'student' ? 0.86 : 0.95) + r() * 0.1, umbrellaColor: Math.floor(r() * 8),
      });
      a.day = day;
      if (wp && ['shop', 'food', 'cafe'].includes(occ.work)) { a.frontKeeper = staff.get(wp) === 1; if (!a.frontKeeper) a.workSpot = null; }
      this.agents.push(a);
      this.placeInitial(a, hour);
    }
  }

  /** The resident (src/mind/Body.js): one extra citizen whose goals come from a Mind instead of Schedule.decide. */
  addResident(data, resident) {
    const a = new Agent(this.agents.reduce((m, b) => Math.max(m, b.id), -1) + 1, data);
    a.resident = true; a.day = this.day; this.resident = resident;
    this.agents.push(a);
    this.placeInitial(a, this.hour);
    return a;
  }

  /** Where a shopkeeper stands: just outside the door, on the street side, facing passers-by. */
  keeperSpot(s) {
    const f = s.face ?? 0;
    for (const sign of [1, -1]) {
      const x = s.pos.x + Math.sin(f) * sign * 1.1, z = s.pos.z + Math.cos(f) * sign * 1.1;
      if (this.nav.costAtWorld(x, z) > 0 && this.nav.costAtWorld(x, z) < 3) { s.keeperFace = sign > 0 ? f : f + Math.PI; return new THREE.Vector3(x, s.pos.y, z); }
    }
    s.keeperFace = f; return s.pos.clone();
  }

  choose(a, hour) {
    if (a.resident) {
      const rg = this.resident?.goal(a, hour); if (rg) return rg;
      // habit, briefly: the resident's own mind gets the next say within the game hour
      const hg = this.chooseHabit(a, hour); hg.duration = Math.min(hg.duration ?? 0.5, 0.75); return hg;
    }
    return this.chooseHabit(a, hour);
  }

  chooseHabit(a, hour) {
    const g = decide(a, hour, this.world, this.rnd, { rain: this.rain, dow: this.day % 7, weather: this.weatherName, now: this.gameTime });
    if (g.kind === 'beach') { // BeachLife reserves a towel / chair / swim / court… (a full beach → a stroll in the park)
      const b = this.beachLife?.goal(a, g, this);
      if (b) return b;
      a.beachUntil = 0; const P = this.world.pois;
      return { kind: 'park', poi: P.park[Math.floor(this.rnd() * P.park.length)] || P.square[0], duration: 0.5 };
    }
    if (g.kind === 'yatai') return this.stallGoal(a, g);
    if (g.kind === 'bench') return this.benchGoal(a, g);
    return g;
  }

  /** A stall serves a handful at a time: queue elsewhere (another stall, a restaurant, a bento on a bench). */
  stallGoal(a, g) {
    const P = this.world.pois;
    const load = (p) => { let n = 0; for (const b of this.agents) if (b !== a && b.goal?.poi === p && b.goal.kind === 'yatai' && (b.state === 'activity' || b.state === 'walking')) n++; return n; };
    const stalls = [...P.yatai].sort((p, q) => p.pos.distanceToSquared(a.pos) - q.pos.distanceToSquared(a.pos));
    for (const s of [g.poi, ...stalls]) if (load(s) < 4) return { ...g, poi: s };
    if (P.food.length && this.hour >= 10.5 && this.hour < 21) return { kind: 'eat', poi: P.food[Math.floor(this.rnd() * P.food.length)], duration: g.duration + 0.2 };
    return this.benchGoal(a, { ...g, kind: 'bench', poi: P.bench[Math.floor(this.rnd() * P.bench.length)] });
  }

  /** Benches seat two; take a free seat on this bench or a nearby one, otherwise stand in the park instead. */
  benchGoal(a, g) {
    const benches = [g.poi, ...this.world.pois.bench.filter((b) => b !== g.poi).sort((p, q) => p.pos.distanceToSquared(g.poi.pos) - q.pos.distanceToSquared(g.poi.pos)).slice(0, 4)];
    for (const b of benches) {
      const f = b.face ?? 0, fx = Math.sin(f), fz = Math.cos(f), lx = Math.cos(f), lz = -Math.sin(f);
      for (const side of (a.id % 2 ? [1, -1] : [-1, 1])) {
        const x = b.pos.x - fx * SIT_BACK + lx * side * 0.5, z = b.pos.z - fz * SIT_BACK + lz * side * 0.5;
        if (!this.slotTaken(a, x, z, 0.8)) return { ...g, poi: b, spot: new THREE.Vector3(x, b.pos.y, z), face: f, seat: true };
      }
    }
    const P = this.world.pois;
    return P.park.length ? { kind: 'park', poi: P.park[Math.floor(this.rnd() * P.park.length)], duration: g.duration } : { kind: 'square', poi: P.square[0], duration: g.duration };
  }

  /** Put the citizen where their schedule says they should be right now (no 6 a.m. stampede on load). */
  placeInitial(a, hour) {
    const g = this.choose(a, hour);
    if (g.kind === 'commute') {
      if (hour < a.occupation.shift[0]) { this.beginActivity(a, { kind: 'sleep', poi: a.home, duration: a.occupation.shift[0] - 0.8 - hour }); a.pos.copy(this.doorPoint(a, a.home)); a.prev.copy(a.pos); return; }
      a.state = 'away'; a.returnAt = this.abs(a.occupation.shift[1]); a.pos.copy(this.world.stationGate); return;
    }
    const d = this.destFor(a, g);
    a.pos.set(d.x, 0, d.z);
    a.prev.copy(a.pos);
    this.beginActivity(a, g);
  }

  abs(h) { return Math.floor(this.gameTime / 24) * 24 + h; }

  /** Deterministic personal patch around a shared spot so people never stack on one point. */
  spread(a, kind) {
    const r = SPREAD[kind] ?? 0;
    if (!r) return new THREE.Vector3();
    const ang = a.id * 2.399963, rad = r * (0.55 + ((a.id * 7919) % 100) / 220);
    return new THREE.Vector3(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
  }

  slotTaken(a, x, z, gap = SLOT_GAP) {
    const g2 = gap * gap;
    for (const b of this.agents) if (b !== a && b.slot && (b.slot.x - x) ** 2 + (b.slot.z - z) ** 2 < g2) return true;
    return false;
  }

  /** Reserve a free, walkable (off-road) standing spot near (x,z): personal offset first, then a golden spiral outwards. */
  claim(a, x, z, kind) {
    const off = this.spread(a, kind), base = [[x + off.x, z + off.z]];
    for (let k = 1; k < 64; k++) { const ang = a.id * 1.7 + k * 2.399963, rr = 0.5 * Math.sqrt(k); base.push([x + off.x * 0.5 + Math.cos(ang) * rr, z + off.z * 0.5 + Math.sin(ang) * rr]); }
    for (const [px, pz] of base) {
      const c = this.nav.costAtWorld(px, pz);
      if (c <= 0 || c >= 3 || this.slotTaken(a, px, pz)) continue;
      a.slot = { x: px, z: pz }; return a.slot;
    }
    a.slot = null; return null; // genuinely full: caller picks something else
  }

  /** A personal spot beside a door (people don't all funnel into one point when they go in or come out). */
  doorPoint(a, poi) {
    const p = poi.pos;
    let fallback = null;
    for (let k = 0; k < 16; k++) {
      const ang = a.id * 2.399963 + k * 2.399963, rr = 0.45 + (k % 4) * 0.3;
      const x = p.x + Math.cos(ang) * rr, z = p.z + Math.sin(ang) * rr;
      const c = this.nav.costAtWorld(x, z); if (c <= 0 || c >= 3) continue;
      let busy = false;
      for (const b of this.agents) if (b !== a && b.visibleInWorld && (b.pos.x - x) ** 2 + (b.pos.z - z) ** 2 < 0.4) { busy = true; break; }
      if (!busy) return new THREE.Vector3(x, 0, z);
      fallback ||= new THREE.Vector3(x, 0, z);
    }
    return fallback || new THREE.Vector3(p.x, 0, p.z);
  }

  isIndoors(a, g) {
    const spec = ACTIVITY[g.kind] || {};
    const staffInside = g.kind === 'work' && ['shop', 'food', 'cafe'].includes(a.occupation.work) && !a.frontKeeper;
    return !!(spec.indoors || g.indoors || staffInside);
  }

  /** Final standing point for a goal (reserving it), or the door for indoor goals. */
  destFor(a, g) {
    if (g.kind === 'commute') { // straight to a free spot on the platform
      const spots = this.world.platformWait, s = spots[(a.id * 7 + Math.floor(this.rnd() * 3)) % spots.length];
      return this.claim(a, s.x, Math.min(s.z + 0.6, STATION.platformZ + 1.4), 'platform') || this.claim(a, s.x, s.z, 'square') || s;
    }
    if (this.isIndoors(a, g)) { a.slot = null; return this.doorPoint(a, g.poi); }
    if (g.seat) { a.slot = { x: g.spot.x, z: g.spot.z }; return g.spot; }
    if (g.kind === 'work' && a.frontKeeper && g.spot) { a.slot = { x: g.spot.x, z: g.spot.z }; return g.spot; }
    const b = g.spot || g.poi.pos;
    const c = this.claim(a, b.x, b.z, g.kind);
    if (c) return c;
    // no room left out here: work happens indoors instead; leisure moves to the poi's wider surroundings
    if (g.kind === 'work' || g.kind === 'break') { g.indoors = true; g.kind = 'work'; return this.doorPoint(a, g.poi); }
    return this.claim(a, b.x, b.z, 'square') || this.doorPoint(a, g.poi);
  }

  beginActivity(a, g) {
    a.goal = g; a.path = null; a.legs = []; a.blocked = false;
    a.activity = g.kind;
    a.until = this.gameTime + (g.duration ?? 0.5);
    const sh = a.occupation.shift;
    if ((g.kind === 'work' || g.kind === 'break') && sh) { // arrived late (long walk)? never work past the end of the shift
      const h = this.hour, left = h <= sh[1] && h >= sh[0] - 1 ? sh[1] - h : 0;
      a.until = Math.min(a.until, this.gameTime + left);
    }
    a.sitting = !!g.seat;
    a.state = this.isIndoors(a, g) ? 'indoors' : 'activity';
    if (a.resident) this.resident?.onBegin(a, g);
    if (a.state === 'indoors') { a.slot = null; return; }
    a.yaw = this.restYaw(a, g);
  }

  /** Which way to face while doing something: seats & counters have a facing; groups face their gathering point. */
  restYaw(a, g) {
    if (g.face !== undefined) return g.face;
    if (g.kind === 'work' && a.frontKeeper && g.poi.keeperFace !== undefined) return g.poi.keeperFace;
    const p = g.poi?.pos; if (!p) return a.yaw;
    if (g.poi.face !== undefined) { // look past the spot (into the stall, over the water…)
      const tx = p.x + Math.sin(g.poi.face) * 3, tz = p.z + Math.cos(g.poi.face) * 3;
      return Math.atan2(tx - a.pos.x, tz - a.pos.z);
    }
    const dx = p.x - a.pos.x, dz = p.z - a.pos.z;
    if (g.kind === 'work' && a.workPoi?.factory) return Math.atan2(dx, dz) + Math.PI; // factory yard: face the machines, back to the gate
    return dx * dx + dz * dz > 0.25 ? Math.atan2(dx, dz) : a.yaw;
  }

  requestPath(a, tx, tz, then) {
    a.pathPending = true; a.state = 'walking'; a.activity = 'walking'; a.path = null; a.blocked = false; a.sitting = false;
    this.queue.push({ a, tx, tz, then, id: ++a.reqSeq });
  }

  /** Straight short walk (no A*) — stepping up to a tram door or the platform edge. */
  walkTo(a, x, z, then) {
    a.state = 'walking'; a.activity = 'walking'; a.pathPending = false; a.sitting = false; a.blocked = false;
    a.path = [[x, z]]; a.pathIdx = 0; a.then = then; a.reqSeq++;
  }

  /** Plan a journey: walk directly, or walk → tram → walk when it saves a long walk. */
  travel(a, goal) {
    a.goal = goal; a.chatWith && this.endChat(a);
    const dest = this.destFor(a, goal);
    const d = Math.hypot(dest.x - a.pos.x, dest.z - a.pos.z);
    const stops = this.world.pois.tramStop;
    let hana = null;
    const H = d > 100 ? this.hanaInfo() : null;
    if (H) { // the Hana Line: walk to a station ramp, ride, walk on
      const nearSt = (p) => H.reduce((b, h) => (Math.hypot(h.st.x - p.x, h.st.z - p.z) < Math.hypot(b.st.x - p.x, b.st.z - p.z) ? h : b), H[0]);
      const A = nearSt(a.pos), B = nearSt(dest);
      if (A !== B) {
        const L = this.world.sky.path.length, fwd = (((B.st.s - A.st.s) % L) + L) % L, dir = fwd <= L / 2 ? 1 : -1;
        const endOf = (h, p) => h.sides[dir].ends.reduce((b, e) => (Math.hypot(e.foot[0] - p.x, e.foot[1] - p.z) < Math.hypot(b.foot[0] - p.x, b.foot[1] - p.z) ? e : b));
        const eA = endOf(A, a.pos), eB = endOf(B, dest);
        const walk = Math.hypot(eA.foot[0] - a.pos.x, eA.foot[1] - a.pos.z) + Math.hypot(eB.foot[0] - dest.x, eB.foot[1] - dest.z);
        if (walk < d * 0.6) hana = { walk, leg: { type: 'hana', A, B, dir, eA, eB } };
      }
    }
    if (d > 60 && stops.length) {
      let A = null, B = null, best = Math.min(d * (a.occupation.id === 'visitor' ? 0.8 : 0.65), hana ? hana.walk : 1e9);
      for (const line of [1, 3]) {
        const ls = stops.filter((s) => s.line === line); if (!ls.length) continue;
        const near = (p) => ls.reduce((b, s) => (s.pos.distanceTo(p) < b.pos.distanceTo(p) ? s : b), ls[0]);
        const a0 = near(a.pos), b0 = near(dest); const walk = a0.pos.distanceTo(a.pos) + b0.pos.distanceTo(dest);
        if (a0 !== b0 && walk < best) { best = walk; A = a0; B = b0; }
      }
      if (A && B) {
        a.legs = [{ type: 'tram', from: A, to: B }, { type: 'walk', dest: new THREE.Vector3(dest.x, 0, dest.z) }];
        const w = this.claim(a, A.pos.x, A.pos.z, 'tram') || A.pos;
        this.requestPath(a, w.x, w.z, 'tramwait');
        return;
      }
    }
    if (hana) {
      a.legs = [hana.leg, { type: 'walk' }];
      this.requestPath(a, hana.leg.eA.foot[0], hana.leg.eA.foot[1], 'hanaEnter');
      return;
    }
    a.legs = [];
    this.requestPath(a, dest.x, dest.z, 'arrive');
  }

  onArrive(a, then) {
    a.path = null;
    if (then === 'hanaEnter') { // up the ramp onto the platform, to a free waiting spot
      const leg = a.legs[0], h = leg.A, e = leg.eA, side = leg.dir;
      let spot = null;
      for (let k = 0; k < 24 && !spot; k++) {
        const along = (((a.id * 7 + k * 5) % 31) - 15), off = side * (HANA_EDGE + 1.15 + ((a.id + k) % 2) * 0.7);
        const [x, z] = h.pt(along, off); if (!this.slotTaken(a, x, z, 1.0)) spot = [x, z];
      }
      spot ||= h.pt(0, side * (HANA_EDGE + 1.4));
      const onDeck = a.plat === h; a.slot = { x: spot[0], z: spot[1] }; a.plat = h; a.scripted = true;
      a.state = 'walking'; a.activity = 'walking'; a.path = onDeck ? [spot] : [e.bottom, e.top, spot]; a.pathIdx = 0; a.then = 'hanaWait'; a.reqSeq++;
      return;
    }
    if (then === 'hanaWait') {
      const leg = a.legs[0]; a.state = 'waiting'; a.activity = 'hana'; a.boardT = undefined; a.scripted = true;
      const q = leg.A.q0; a.yaw = Math.atan2(-q.dz * leg.dir, q.dx * leg.dir); // face the track
      return;
    }
    if (then === 'hanaBoard') {
      const leg = a.legs[0], t = this.skyAt(leg.A, leg.dir);
      if (t) { a.state = 'riding'; a.sky = t; a.slot = null; a.alightT = undefined; if (a.resident) this.resident?.event({ type: 'boarded', line: 'Hana Line', from: leg.A.st.name, to: leg.B.st.name, text: `boarded the Hana Line at ${leg.A.st.name}` }); return; }
      return this.onArrive(a, 'hanaEnter'); // missed it: back to a waiting spot
    }
    if (then === 'hanaExit') {
      a.plat = null; a.scripted = false; a.legs = [];
      const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive'); return;
    }
    if (then === 'tramwait') { const leg = a.legs.shift(); a.state = 'waiting'; a.activity = 'tram'; a.waitFor = leg; a.boardT = undefined; a.yaw = this.trackYaw(a, leg.from); return; }
    if (then === 'board') {
      const tram = this.transport?.tramAt(a.waitFor.from.id);
      if (tram) {
        a.state = 'riding'; a.tram = tram; a.rideTo = a.waitFor.to; a.slot = null; a.alightT = undefined;
        if (a.resident) this.resident?.event({ type: 'boarded', line: `tram ${a.waitFor.from.line || 1}`, from: a.waitFor.from.name, to: a.waitFor.to.name, cost: 180, text: `took the tram from ${a.waitFor.from.name} to ${a.waitFor.to.name} (¥180)` });
        return;
      }
      // doors closed in our face: step back to the shelter and wait for the next one
      const w = this.claim(a, a.waitFor.from.pos.x, a.waitFor.from.pos.z, 'tram') || a.waitFor.from.pos;
      a.legs.unshift(a.waitFor); this.requestPath(a, w.x, w.z, 'tramwait'); return;
    }
    if (then === 'trainboard') {
      const train = this.transport?.train;
      if (train?.dwelling) { this.leaveOnTrain(a, train); return; }
      a.state = 'waiting'; a.activity = 'platform'; a.boardT = undefined; a.yaw = Math.PI; return;
    }
    if (then === 'platform') { a.state = 'waiting'; a.activity = 'platform'; a.yaw = Math.PI + (this.rnd() - 0.5) * 0.6; a.boardT = undefined; return; }
    if (then === 'leg') { const leg = a.legs.shift(); if (leg) this.requestPath(a, leg.dest.x, leg.dest.z, 'arrive'); return; }
    if (a.goal?.kind === 'commute') return this.onArrive(a, 'platform');
    if (a.resident) this.resident?.onArrived(a);
    this.beginActivity(a, a.goal);
  }

  /** Hana Line station geometry (platforms from SkyLine.buildPlatforms: side platforms, ramps at both ends). */
  hanaInfo() {
    if (this._hana !== undefined) return this._hana;
    const sky = this.world.sky, P = sky?.path;
    if (!P || !sky.stations?.length || !this.transport?.skyTrains?.length) return (this._hana = null);
    const mid = HANA_EDGE + 1.4;
    this._hana = sky.stations.map((st) => {
      const q0 = P.at(st.s);
      // straight track through the station: local frame (along the line, offset to its left)
      const pt = (along, off) => [q0.x + q0.dx * along + q0.dz * off, q0.z + q0.dz * along - q0.dx * off];
      const sides = {};
      for (const side of [-1, 1]) sides[side] = { ends: [-1, 1].map((e) => ({ e, foot: pt(e * 23.2, side * mid), bottom: pt(e * 22.2, side * mid), top: pt(e * 18.6, side * mid) })) };
      return { st, q0, pt, sides };
    });
    return this._hana;
  }

  /** Platform deck height at (x,z) for someone on a Hana station platform or ramp. */
  platformHeight(h, x, z) {
    const u = Math.abs((x - h.q0.x) * h.q0.dx + (z - h.q0.z) * h.q0.dz);
    return u <= 19 ? 0.95 : u <= 22.6 ? 0.95 - ((u - 19) / 3.6) * 0.79 : this.ground.heightAt(x, z);
  }

  /** A Hana train standing at this station, running in `dir` (its doors face the `dir` platform). */
  skyAt(h, dir) {
    const L = this.world.sky.path.length;
    for (const t of this.transport?.skyTrains || []) {
      if (t.state !== 'dwell' || t.dir !== dir) continue;
      const d = Math.abs((((t.s - h.st.s) % L) + L) % L); if (Math.min(d, L - d) < 12) return t;
    }
    return null;
  }

  rideSky(a, dt) {
    const t = a.sky, leg = a.legs[0];
    if (t.pos) a.pos.set(t.pos.x, 0, t.pos.z);
    if (!leg || this.skyAt(leg.B, leg.dir) !== t) { a.alightT = undefined; return; }
    if (a.alightT === undefined) a.alightT = 0.3 + this.rnd() * 2.4;
    a.alightT -= dt; if (a.alightT > 0) return;
    // step off onto the platform edge, walk to the ramp and down to the street
    const along = ((a.id * 5) % 25) - 12, [x, z] = leg.B.pt(along, leg.dir * (HANA_EDGE + 0.45));
    a.pos.set(x, 0, z); a.prev.copy(a.pos); a.sky = null; a.alightT = undefined; a.plat = leg.B; a.scripted = true;
    const q = leg.B.q0; a.yaw = Math.atan2(q.dz * leg.dir, -q.dx * leg.dir);
    const e = leg.eB, [ix, iz] = leg.B.pt(along, leg.dir * (HANA_EDGE + 1.4));
    a.state = 'walking'; a.activity = 'walking'; a.path = [[ix, iz], e.top, e.bottom, e.foot]; a.pathIdx = 0; a.then = 'hanaExit'; a.reqSeq++;
  }

  /** Tram waiters look out at the tracks (where the tram will pull in). */
  trackYaw(a, stop) {
    const tram = this.transport?.trams?.find((t) => (t.line ?? 1) === stop.line && t.path);
    const p = tram?.path.at(stop.s ?? tram.path.project(stop.pos.x, stop.pos.z));
    return p ? Math.atan2(p.x - a.pos.x, p.z - a.pos.z) : a.yaw;
  }

  leaveOnTrain(a, train) {
    a.state = 'away'; a.slot = null; a.boardT = undefined;
    a.returnAt = this.abs(a.occupation.shift?.[1] ?? 18); if (a.returnAt < this.gameTime) a.returnAt += 24;
    train.boarded = (train.boarded || 0) + 1; this.endChat(a);
  }

  update(dt, hour, day) {
    this.acc = Math.min(this.acc + dt, TICK * 4);
    let ticks = 0;
    while (this.acc >= TICK && ticks < 4) { this.acc -= TICK; ticks++; this.tick(TICK, hour, day); }
    this.alpha = this.acc / TICK;
    this.updateViews(dt);
  }

  tick(dt, hour, day) {
    const prevAbs = this.gameTime;
    this.gameTime = (day - 1) * 24 + hour; this.hour = hour; this.day = day;
    const dh = Math.max(0, this.gameTime - prevAbs);
    // path requests: resumable A* jobs, time-sliced so one long search never hitches a frame
    const t0 = performance.now();
    let started = 0;
    while (performance.now() - t0 < PATH_MS) {
      if (!this.job) {
        if (!this.queue.length || started >= PATH_BUDGET) break;
        const req = this.queue.shift();
        if (req.id !== req.a.reqSeq || req.a.state !== 'walking') continue; // superseded request
        started++;
        this.job = { req, j: this.astar.begin(req.a.pos.x, req.a.pos.z, req.tx, req.tz) };
      }
      const { req, j } = this.job;
      if (req.id !== req.a.reqSeq || req.a.state !== 'walking') { if (!j.done) this.astar.active = null; this.job = null; continue; }
      if (!j.done) this.astar.advance(j, 1500);
      if (!j.done) continue;
      this.job = null;
      const { a, tx, tz, then, id } = req;
      if (id !== a.reqSeq || a.state !== 'walking') continue;
      this.applyPath(a, j.path, tx, tz, then);
    }
    const train = this.transport?.train;
    const hurry = this.rain ? 1.28 : 1;
    for (const a of this.agents) {
      a.prev.copy(a.pos); a.prevYaw = a.yaw;
      if (a.ghost > 0) a.ghost -= dt;
      a.decay(dh);
      if (hour < 5 && a.day !== day) { a.day = day; a.doneWork = false; }
      switch (a.state) {
        case 'walking':
          if (a.pathPending || !a.path) break;
          a.blocked = !a.scripted && this.crossingBlocks(a);
          if (a.blocked) break;
          // out of everyone's sight walkers make up time (the town's clock runs faster than legs do)
          const unseen = !a.view && Math.abs(a.pos.x - this.focus.x) + Math.abs(a.pos.z - this.focus.z) > this.focusRadius + 25 ? 3 : 1;
          if (a.step(dt, unseen * hurry * (a.throttle ?? 1) * (a.then === 'board' || a.then === 'trainboard' ? 1.15 : 1), SCRIPTED.has(a.then) ? null : this.nav)) this.onArrive(a, a.then);
          break;
        case 'activity': case 'indoors':
          a.satisfy(a.activity, dh);
          if (a.chatWith) a.satisfy('chat', dh);
          if (this.gameTime >= a.until && !a.llmChat) this.nextActivity(a, hour);
          break;
        case 'waiting':
          if (a.activity === 'platform') {
            if (train?.dwelling) {
              if (a.boardT === undefined) a.boardT = 0.3 + this.rnd() * 3.2;
              a.boardT -= dt;
              if (a.boardT <= 0) { // step up to the nearest door
                this.endChat(a);
                const x = Math.max(-TRAIN_HALF, Math.min(TRAIN_HALF, a.pos.x)) + (this.rnd() - 0.5) * 1.2;
                this.walkTo(a, x, PLATFORM_EDGE_Z, 'trainboard');
              }
            } else a.boardT = undefined;
          } else if (a.activity === 'hana') {
            const leg = a.legs[0], t = leg && this.skyAt(leg.A, leg.dir);
            if (t) {
              if (a.boardT === undefined) a.boardT = 0.3 + this.rnd() * 2.2;
              a.boardT -= dt;
              if (a.boardT <= 0) { // step to the platform edge (doors open)
                this.endChat(a); a.boardT = undefined;
                const q = leg.A.q0, along = (a.pos.x - q.x) * q.dx + (a.pos.z - q.z) * q.dz;
                const [x, z] = leg.A.pt(Math.max(-12, Math.min(12, along)), leg.dir * (HANA_EDGE + 0.4));
                a.state = 'walking'; a.activity = 'walking'; a.path = [[x, z]]; a.pathIdx = 0; a.then = 'hanaBoard'; a.reqSeq++;
              }
            } else a.boardT = undefined;
          } else if (a.activity === 'tram') {
            const tram = this.transport?.tramAt(a.waitFor.from.id);
            if (tram?.pos) {
              if (a.boardT === undefined) a.boardT = this.rnd() * 1.6;
              a.boardT -= dt;
              if (a.boardT <= 0) {
                this.endChat(a); a.boardT = undefined;
                const dx = a.waitFor.from.pos.x - tram.pos.x, dz = a.waitFor.from.pos.z - tram.pos.z, l = Math.hypot(dx, dz) || 1;
                const sx = -dz / l, sz = dx / l, side = ((a.id % 5) - 2) * 0.7; // spread along the tram's flank
                this.walkTo(a, tram.pos.x + (dx / l) * 1.55 + sx * side, tram.pos.z + (dz / l) * 1.55 + sz * side, 'board');
              }
            } else a.boardT = undefined;
          }
          break;
        case 'riding':
          if (a.sky) { this.rideSky(a, dt); break; }
          if (a.tram?.pos) a.pos.set(a.tram.pos.x, 0, a.tram.pos.z);
          if (a.tram && a.tram.dwellingAt === a.rideTo.id) {
            if (a.alightT === undefined) a.alightT = 0.4 + this.rnd() * 2;
            a.alightT -= dt;
            if (a.alightT <= 0) {
              const t = a.tram, dx = a.rideTo.pos.x - t.pos.x, dz = a.rideTo.pos.z - t.pos.z, l = Math.hypot(dx, dz) || 1;
              const side = ((a.id % 5) - 2) * 0.7;
              a.pos.set(t.pos.x + (dx / l) * 1.6 - (dz / l) * side, 0, t.pos.z + (dz / l) * 1.6 + (dx / l) * side); a.prev.copy(a.pos);
              a.yaw = Math.atan2(dx, dz); a.tram = null; a.state = 'idle'; a.alightT = undefined;
              if (a.resident) this.resident?.event({ type: 'alighted', at: a.rideTo.name, text: `got off the tram at ${a.rideTo.name}` });
              a.legs = [];
              const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive');
            }
          }
          break;
        case 'away':
          if (this.gameTime >= a.returnAt && train?.dwelling) {
            if (a.alightT === undefined) a.alightT = 0.2 + this.rnd() * 3.5;
            a.alightT -= dt;
            if (a.alightT <= 0) {
              const x = (this.rnd() * 2 - 1) * TRAIN_HALF;
              a.pos.set(x, 0, PLATFORM_EDGE_Z); a.prev.copy(a.pos); a.yaw = 0; a.alightT = undefined;
              a.doneWork = true; a.state = 'idle'; train.alighted = (train.alighted || 0) + 1;
            }
          } else a.alightT = undefined;
          break;
        case 'idle': default: {
          const g = this.choose(a, hour);
          this.travel(a, g);
        }
      }
    }
    this.separate(dt);
    if (this.resident) this.resident.tick(dt, dh);
    for (const a of this.agents) {
      a.vel = Math.hypot(a.pos.x - a.prev.x, a.pos.z - a.prev.z) / dt;
      // hemmed in (narrow kerb, someone standing in the way)? after a moment, squeeze past instead of jamming
      a.jam = a.state === 'walking' && a.path && !a.blocked && a.vel < 0.45 ? (a.jam || 0) + dt : 0;
      const vis = a.visibleInWorld; // stepping out of a door / off a train → springy pop-in
      if (vis && a.wasVis === false) { a.appearT = 1; this.viewTimer = 0; }
      a.wasVis = vis; if (a.appearT > 0) a.appearT -= dt;
    }
    this.social(dt);
  }

  applyPath(a, p, tx, tz, then) {
    a.pathPending = false;
    if (!p) {
      // unreachable: in view, think again (pick another plan); off-screen, quietly arrive
      if (a.view && (a.retries = (a.retries || 0) + 1) <= 2 && then === 'arrive') { a.state = 'idle'; a.slot = null; return; }
      a.retries = 0; a.ghost = a.view ? 0.7 : 0; a.pos.set(tx, a.pos.y, tz); a.prev.copy(a.pos); this.onArrive(a, then); return;
    }
    a.retries = 0;
    // the walker may have been nudged while the route was computed: start from where they stand now
    if (p.length && Math.hypot(p[0][0] - a.pos.x, p[0][1] - a.pos.z) > 0.05) p[0] = [a.pos.x, a.pos.z];
    a.path = p; a.pathIdx = 0; a.then = then;
  }

  nextActivity(a, hour) {
    if (a.resident) this.resident?.onEnd(a);
    if (a.activity === 'work' && a.occupation.shift && hour >= a.occupation.shift[1] - 0.05) a.doneWork = true;
    const g = this.choose(a, hour), cur = a.goal;
    const wasIn = a.state === 'indoors', willIn = this.isIndoors(a, g);
    if (cur && g.poi === cur.poi && g.kind === cur.kind && wasIn === willIn && !!g.seat === !!cur.seat) { a.until = this.gameTime + (g.duration ?? 0.5); return; }
    if (cur && wasIn && willIn && g.poi === cur.poi) { this.beginActivity(a, g); return; } // e.g. asleep → pottering at home
    this.endChat(a);
    if (wasIn) { // step out of the door
      if (cur?.poi?.pos) a.pos.copy(this.doorPoint(a, cur.poi)); a.pos.y = 0; a.prev.copy(a.pos);
      if (cur?.poi?.face !== undefined) a.yaw = cur.poi.keeperFace ?? cur.poi.face;
    }
    this.travel(a, g);
  }

  /** Level crossings: walkers wait behind the gate while the bells ring or the arms are down (main-line LCs and
   *  Hana Line diagonals alike — measured along/across the crossing's own track direction). Anyone already between
   *  the gates keeps going and clears the tracks. */
  crossingBlocks(a) {
    const [tx, tz] = a.path[a.pathIdx] || [a.pos.x, a.pos.z];
    for (const c of this.world.crossings || []) {
      if (!(c.want || c.closed > 0.1)) continue;
      const px = a.pos.x - c.x, pz = a.pos.z - c.z;
      if (px * px + pz * pz > 900) continue;
      let ux, uz; // unit vector along the track
      if (c.t) [ux, uz] = c.t; else if (c.axis === 'x') { ux = 0; uz = 1; } else if (c.axis === 'z') { ux = 1; uz = 0; } else { ux = Math.sin(c.angle); uz = Math.cos(c.angle); }
      const along = px * ux + pz * uz, across = px * uz - pz * ux;
      const hana = c.line === 'hana' || c.axis === 'none';
      const inner = hana ? 4.6 : 2.9;                     // danger band half-width around the track centreline
      if (Math.abs(across) <= inner) continue;            // already between the gates: keep going, clear the tracks
      const qx = tx - c.x, qz = tz - c.z, nAlong = qx * ux + qz * uz, nAcross = qx * uz - qz * ux;
      if (Math.sign(nAcross) === Math.sign(across) && Math.abs(nAcross) >= inner) continue; // not heading over
      // where (and how soon) this leg of the walk would enter the band — works for oblique approaches too
      const f = (Math.abs(across) - inner) / Math.max(1e-6, Math.abs(across - nAcross));
      const segLen = Math.hypot(tx - a.pos.x, tz - a.pos.z);
      if (f * segLen > 2.6) continue;                     // not at the gate yet
      const entry = along + (nAlong - along) * f;
      const halfRoad = Math.max(c.w / 2, (c.hw ?? c.w / 2) + 3.2) + 2;
      if (Math.abs(entry) > halfRoad) continue;
      a.yaw = Math.atan2(-uz * Math.sign(across), ux * Math.sign(across));
      return true;
    }
    return false;
  }

  /** Local avoidance: walkers keep a personal radius from everyone and step left (keep-left town) for oncoming people. */
  separate(dt) {
    const G = this.grid; G.clear();
    const key = (i, j) => i * 4096 + j;
    for (const a of this.agents) {
      if (!a.visibleInWorld || a.state === 'idle') continue;
      const k = key(Math.floor(a.pos.x / 1.5), Math.floor(a.pos.z / 1.5));
      let b = G.get(k); if (!b) G.set(k, (b = [])); b.push(a);
    }
    for (const a of this.agents) {
      a.throttle = 1;
      if (a.state !== 'walking' || !a.visibleInWorld || a.scripted) continue;
      const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
      const ci = Math.floor(a.pos.x / 1.5), cj = Math.floor(a.pos.z / 1.5);
      let px = 0, pz = 0;
      const end = a.path?.[a.path.length - 1];
      const nearEnd = !!end && a.pathIdx >= a.path.length - 1 && Math.hypot(end[0] - a.pos.x, end[1] - a.pos.z) < 1.2;
      const moving = !!a.path && !a.blocked;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const cell = G.get(key(ci + di, cj + dj)); if (!cell) continue;
        for (const b of cell) {
          if (b === a) continue;
          const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z, d2 = dx * dx + dz * dz;
          const bWalk = b.state === 'walking' && b.path && !b.blocked;
          if (!bWalk && a.jam > 1.2) continue; // squeezing past
          if (!bWalk && !b.sitting && !b.plat && d2 < 0.64 && b.state !== 'walking') { // the person in the way steps aside a touch
            const sx = fz * (dx * fz - dz * fx > 0 ? -1 : 1), sz = -fx * (dx * fz - dz * fx > 0 ? -1 : 1), nx = b.pos.x + sx * 0.04, nz = b.pos.z + sz * 0.04;
            const cb = this.nav.costAtWorld(nx, nz); if (cb > 0 && cb < 3) { b.pos.x = nx; b.pos.z = nz; }
          }
          const R = bWalk ? 0.85 : nearEnd ? 0.75 : 1.0;
          if (d2 < R * R) {
            const d = Math.sqrt(d2);
            if (d < 1e-3) { px += hash(a.id) - 0.5; pz += hash(a.id + 9) - 0.5; continue; }
            const w = ((R - d) / R) * (bWalk ? 0.55 : 1);
            px += (dx / d) * w; pz += (dz / d) * w;
          }
          if (moving && d2 < 12) {
            const along = -(dx * fx + dz * fz), lat = -(dx * fz - dz * fx);
            const head = fx * Math.sin(b.yaw) + fz * Math.cos(b.yaw);
            if (bWalk && along > 0 && head < -0.4 && Math.abs(lat) < 0.9) { const s = (1 - along / 3.5) * 0.35; px += fz * s; pz -= fx * s; } // oncoming: drift left early
            else if (along > 0 && along < 1.8 && Math.abs(lat) < 0.85 && (!bWalk || head > 0.3) && !(nearEnd && !bWalk)) {
              // someone just ahead (slower walker, or a person standing in the way): ease off and step round on the right
              a.throttle = Math.min(a.throttle, bWalk ? Math.max(0.35, (b.speed / a.speed) * 0.95) : 0.6 + 0.3 * (along / 1.8));
              const s = (1 - along / 1.8) * (bWalk ? 0.5 : 0.9) * (lat < -0.05 ? -1 : 1); px -= fz * s; pz += fx * s;
            }
          }
        }
      }
      const m = Math.hypot(px, pz); if (m < 1e-4) continue;
      const k = Math.min(0.16, m * 0.25) / m;
      const nx = a.pos.x + px * k, nz = a.pos.z + pz * k;
      const c0 = this.nav.costAtWorld(a.pos.x, a.pos.z), c1 = this.nav.costAtWorld(nx, nz);
      if (c1 > 0 && (c1 < 3 || c0 >= 3)) { a.pos.x = nx; a.pos.z = nz; }
      else { // slide along the obstacle on one axis
        const cx = this.nav.costAtWorld(nx, a.pos.z), cz = this.nav.costAtWorld(a.pos.x, nz);
        if (cx > 0 && (cx < 3 || c0 >= 3)) a.pos.x = nx; else if (cz > 0 && (cz < 3 || c0 >= 3)) a.pos.z = nz;
      }
    }
  }

  line(a) {
    const h = this.hour, r = this.rnd();
    let pool = null;
    if (this.rain && r < 0.45) pool = CHATTER_BY.rain;
    else if (a.activity === 'break' && r < 0.6) pool = CHATTER_BY.work;
    else if (r < 0.55) pool = h < 10.5 ? CHATTER_BY.morning : h < 14 ? CHATTER_BY.noon : h < 20 ? CHATTER_BY.evening : CHATTER_BY.night;
    pool ||= CHATTER;
    return pool[Math.floor(this.rnd() * pool.length)];
  }

  social(dt) {
    const t = this.gameTime;
    const can = (a) => (a.state === 'activity' || a.state === 'waiting') && !a.chatWith && !a.resident && a.ghost <= 0 && SOCIAL.has(a.activity);
    for (let i = 0; i < 6; i++) {
      const a = this.agents[Math.floor(this.rnd() * this.agents.length)];
      if (!can(a) || this.rnd() > a.needs.social + 0.2) continue;
      let busy = false; // one conversation per little group, so a crowd isn't a wall of bubbles
      for (const b of this.agents) if (b.chatWith && (a.pos.x - b.pos.x) ** 2 + (a.pos.z - b.pos.z) ** 2 < 9) { busy = true; break; }
      if (busy) continue;
      for (const b of this.agents) {
        if (b === a || !can(b)) continue;
        const d2 = (a.pos.x - b.pos.x) ** 2 + (a.pos.z - b.pos.z) ** 2;
        if (d2 < 2.6 * 2.6) {
          a.chatWith = b; b.chatWith = a; a.chatUntil = b.chatUntil = t + 0.25 + this.rnd() * 0.3;
          a.restYawChat = a.yaw; b.restYawChat = b.yaw;
          const yab = Math.atan2(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
          if (!a.sitting) a.yaw = yab; else a.yaw = a.yaw + wrap(yab - a.yaw) * 0.25; // sitters just turn their head-ish
          if (!b.sitting) b.yaw = yab + Math.PI; else b.yaw = b.yaw + wrap(yab + Math.PI - b.yaw) * 0.25;
          a.speaking = true; b.speaking = false; a.turnT = 2 + this.rnd() * 1.5; a.chatText = this.line(a); b.chatText = null;
          bus.emit('chat', { a, b });
          break;
        }
      }
    }
    for (const a of this.agents) {
      if (!a.chatWith || a.llmChat) continue; // the resident's conversations are paced by Body.js
      if (t > a.chatUntil) { this.endChat(a); continue; }
      if (a.speaking) { // take turns: one speaks, the other listens and nods
        a.turnT -= dt;
        if (a.turnT <= 0) { const b = a.chatWith; a.speaking = false; a.chatText = null; b.speaking = true; b.turnT = 1.8 + this.rnd() * 1.8; b.chatText = this.line(b); }
      }
    }
  }

  endChat(a) {
    const b = a.chatWith;
    for (const x of [a, b]) {
      if (!x) continue;
      x.chatWith = null; x.chatText = null; x.speaking = false;
      if (x.restYawChat !== undefined && x.state === 'activity') x.yaw = x.restYawChat;
      x.restYawChat = undefined;
    }
  }

  // ---------------- views (rendering side) ----------------
  updateViews(dt) {
    this.viewTimer = (this.viewTimer || 0) - dt;
    if (this.viewTimer <= 0) { this.viewTimer = 0.35; this.assignViews(); }
    const alpha = this.alpha ?? 1, now = performance.now() / 1000;
    this.umbrella += ((this.rain ? 1 : 0) - this.umbrella) * Math.min(1, dt * 1.5);
    for (const a of this.agents) {
      const v = a.view; if (!v) continue;
      const size = CHAR_SCALE * (a.size || 1);
      // pop: a springy little hop out of doorways, a squash-and-shrink back in
      if (v.leaving || !a.visibleInWorld) { v.leaving = true; v.pop = (v.pop ?? 1) - dt * 3.6; if (v.pop <= 0) { this.views.release(v); a.view = null; continue; } }
      else v.pop = Math.min(1, (v.pop ?? 1) + dt * 3.2);
      const k = Math.max(0, v.pop);
      let s, sy, hop;
      if (v.leaving) { const u = 1 - k; s = 1 - u * u * u; sy = s * (1 - 0.22 * Math.sin(Math.PI * Math.min(1, u * 1.6))); hop = Math.sin(Math.PI * u) * 0.18; }
      else if (k < 1) { const c1 = 1.9, c3 = c1 + 1, q = k - 1; s = 1 + c3 * q * q * q + c1 * q * q; sy = s * (1 + 0.14 * Math.sin(Math.PI * k)); hop = Math.sin(Math.PI * k) * 0.3; }
      else { s = 1; sy = 1; hop = 0; }
      const sxz = s * (1 - (sy - s) * 0.5);
      v.root.scale.set(size * Math.max(0.001, sxz), size * Math.max(0.001, sy), size * Math.max(0.001, sxz));
      if (!v.leaving) { // freeze in place while shrinking away (riders' sim position follows the tram)
        v.x = a.prev.x + (a.pos.x - a.prev.x) * alpha; v.z = a.prev.z + (a.pos.z - a.prev.z) * alpha;
      }
      const gy = (a.plat ? this.platformHeight(a.plat, v.x, v.z) : this.ground.heightAt(v.x, v.z)) + (a.sitting && a.state === 'activity' ? SIT_Y : 0);
      v.y = v.y === undefined ? gy : v.y + (gy - v.y) * Math.min(1, dt * 14); // ease up/down kerbs & steps
      v.root.position.set(v.x, v.y + hop, v.z);
      // smooth turning, a little faster when standing still
      let dy = wrap(a.yaw - v.root.rotation.y);
      v.root.rotation.y += dy * Math.min(1, dt * (a.vel > 0.3 ? 7 : 5));
      // animation
      let anim = 'idle', ts = 1;
      const moving = a.vel > 0.3 && !v.leaving;
      if (moving) { anim = 'walk'; ts = Math.max(0.55, Math.min(1.7, a.vel / (STRIDE * (a.size || 1)))); }
      else if (a.chatWith) anim = a.speaking ? (Math.floor(now / 2.2 + a.id) % 3 === 2 ? 'emote-yes' : 'interact-right') : (Math.floor(now / 1.7 + a.id * 0.37) % 3 === 0 ? 'emote-yes' : (a.sitting ? 'sit' : 'idle'));
      else if (a.state === 'activity') anim = this.activityAnim(a, now);
      if (a.sitting && a.state === 'activity' && !moving) anim = 'sit';
      // beach activities pose the view themselves (lying down, swimming, strolling the waterline, ball games)
      const bp = a.goal?.beach && a.state === 'activity' && !v.leaving && this.beachLife ? this.beachLife.pose(a, v, dt, now, this) : null;
      if (bp) { anim = bp.anim; ts = bp.ts ?? 1; } else if (v.posed) this.beachLife?.unpose(v);
      this.views.play(v, anim, { timeScale: ts, fade: moving || anim === 'walk' ? 0.18 : 0.3 });
      v.mixer.update(dt);
      // umbrellas out in the rain (not under a stall, not while sitting)
      const umb = this.umbrella * (a.state !== 'indoors' && !a.sitting && !a.plat && a.activity !== 'yatai' ? 1 : 0) * (hash(a.id * 3.3) < 0.85 ? 1 : 0);
      v.umb = (v.umb ?? 0) + (umb - (v.umb ?? 0)) * Math.min(1, dt * 3);
      this.views.setUmbrella(v, v.umb, a.umbrellaColor || 0);
    }
  }

  /** Per-activity body language with slow, desynchronised variation so a crowd never moves in lockstep. */
  activityAnim(a, now) {
    if (a.goal?.anim) return a.goal.anim;
    const kind = a.activity, phase = Math.floor(now / (5 + hash(a.id) * 4) + a.id * 0.61), h = hash(phase * 13.7 + a.id);
    if (kind === 'work') {
      const w = a.occupation.work;
      if (a.frontKeeper) return h < 0.6 ? 'idle' : h < 0.85 ? 'interact-left' : 'emote-yes';
      if (w === 'garden') return h < 0.5 ? 'pick-up' : h < 0.8 ? 'interact-right' : 'idle';
      if (w === 'station') return h < 0.55 ? 'idle' : 'interact-left';
      if (a.workPoi?.factory) return h < 0.45 ? 'interact-right' : h < 0.8 ? 'interact-left' : 'idle';
      return h < 0.4 ? 'interact-right' : h < 0.65 ? 'idle' : 'interact-left'; // out front of a studio: on the phone, sketching…
    }
    if (kind === 'square' || kind === 'park' || kind === 'river' || kind === 'garden' || kind === 'break' || kind === 'stroll') return h < 0.82 ? 'idle' : 'emote-yes';
    return ACTIVITY[kind]?.anim || 'idle';
  }

  assignViews() {
    const f = this.focus, R = this.focusRadius;
    const cand = [];
    for (const a of this.agents) {
      if (!a.visibleInWorld) { if (a.view) a.view.leaving = true; continue; }
      const d = Math.abs(a.pos.x - f.x) + Math.abs(a.pos.z - f.z);
      if (d < R) cand.push([d, a]); else if (a.view) { this.views.release(a.view); a.view = null; }
    }
    cand.sort((p, q) => p[0] - q[0]);
    cand.forEach(([, a], i) => {
      if (i < this.visibleCap) {
        if (!a.view) {
          const v = (a.view = this.views.acquire(a.model));
          v.x = a.pos.x; v.z = a.pos.z; v.y = undefined; v.root.position.copy(a.pos); v.root.rotation.y = a.yaw; v.umb = this.umbrella;
          // pop only when stepping out of somewhere; people simply walking into the camera's range are already there
          v.pop = a.appearT > 0 ? 0 : 1; v.leaving = false;
        } else if (a.visibleInWorld) a.view.leaving = false;
      } else if (a.view) { this.views.release(a.view); a.view = null; }
    });
  }

  setCaps(visible) { this.visibleCap = visible; this.viewTimer = 0; }

  nearestTo(p, r = 2.2) {
    let best = null, bd = r;
    for (const a of this.agents) { if (!a.view) continue; const d = Math.hypot(a.pos.x - p.x, a.pos.z - p.z); if (d < bd) { bd = d; best = a; } }
    return best;
  }

  describe(a) {
    let act = a.chatWith ? `Chatting with ${a.chatWith.name.split(' ')[0]}` : ACTIVITY_LABEL[a.activity] || a.activity;
    if (a.state === 'riding') act = a.sky ? 'On the Hana Line' : ACTIVITY_LABEL.riding;
    else if (a.activity === 'hana') act = `Waiting for the Hana Line · ${a.legs[0]?.A.st.name || ''}`; else if (a.state === 'away') act = ACTIVITY_LABEL.away;
    else if (a.blocked) act = 'Waiting at the crossing';
    else if (a.state === 'walking' && (a.then === 'board' || a.then === 'trainboard')) act = ACTIVITY_LABEL.boarding;
    else if (a.state === 'walking' && a.goal) act = `Heading to ${(ACTIVITY_LABEL[a.goal.kind] || a.goal.kind).toLowerCase()}`;
    if (this.rain && a.state === 'walking') act += ' (hurrying, rain)';
    const where = a.goal?.poi?.name ? ` · ${a.goal.poi.name}` : a.goal?.poi?.project?.name ? ` · ${a.goal.poi.project.name}` : '';
    return { name: a.name, occupation: a.occupation.label, personality: a.personality.label, activity: act + where, needs: a.needs };
  }

  stats() {
    const s = { total: this.agents.length, visible: 0, walking: 0, working: 0, indoors: 0, away: 0, riding: 0 };
    for (const a of this.agents) { if (a.view) s.visible++; if (a.state === 'walking') s.walking++; if (a.activity === 'work') s.working++; if (a.state === 'indoors') s.indoors++; if (a.state === 'away') s.away++; if (a.state === 'riding') s.riding++; }
    return s;
  }
}
