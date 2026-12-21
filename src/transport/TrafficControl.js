// =====================================================================================================
// TrafficControl.js — junction control & traffic law for every road vehicle (loop cars, service fleets,
// trams as priority users) and the walk / don't-walk signals pedestrians obey.
//
//   Junctions  every RoadNetwork node with ≥ 3 arms. Arms are grouped into two axes (x / z: the street grid
//              is axis-aligned). Road class (arterial / collector / local) decides control:
//                signalised  every 4-way on an arterial, arterial × arterial T-junctions
//                priority    everything else: the higher-class axis has priority, the minor approach gives way
//   Signals    fixed-time, common 64 s cycle (green → amber 3 s → all-red 2 s → other axis), a protected right-turn
//              arrow after each main green at arterial × arterial junctions, green-wave offsets along the major
//              axis (10 m/s), night flashing (amber major / red minor, 23:00–05:00) except arterial × arterial.
//              Pre-emption for emergency vehicles running with lights and for trams (others go amber → red).
//   Movements  (armIn, armOut) with a canonical lane polyline per movement; two movements conflict when their
//              polylines come within a vehicle width (merges into the same exit always conflict). Left-hand
//              traffic: a right turn crosses the oncoming lane and is permissive (yields) on a plain green.
//   Vehicles   every frame begin() registers who is inside each junction box and who approaches (with ETA and
//              priority level); rules(c) then returns the stop distance for vehicle c:
//                · stop line on red; amber stop-or-go by braking distance (latched); reckless drivers run late
//                  ambers and sometimes reds
//                · DON'T BLOCK THE BOX: enter only if no conflicting vehicle is in the box and the exit lane has
//                  room for the whole vehicle
//                · give way to higher-priority conflicting traffic (gap acceptance), right turns yield to oncoming
//                · everyone keeps out of the box while an emergency vehicle / tram approaches from another arm
//                · speed limits per road class; vehicles ahead of an emergency vehicle pull over to the left kerb
//                · last-resort deadlock breaker: long waits raise priority (never teleports)
//   Walkers    walkerHold(agent): at the kerb a walker waits for the green man at signalised crosswalks (a
//              personality/mood-driven minority jaywalk when there is a gap), checks for a gap elsewhere, and
//              always holds for emergency vehicles. Police nearby may warn a jaywalker.
// =====================================================================================================
import * as THREE from 'three';
import { ROADS } from '../data/layout.js';
import { bus } from '../core/EventBus.js';
import { S } from '../world/Ground.js';
import { LANE } from './RoadNetwork.js';
import { SignalProps } from '../world/procedural/TrafficProps.js';

export const R_STOP = 10.8;  // stop line distance from the junction centre (behind the zebra crossing)
const R_BOX = 6.8;           // the junction box proper
const R_CLEAR = 9.8;         // a vehicle has cleared the junction when its rear is this far out (past the far zebra)
const CYCLE = 64, AMBER = 3, ALLRED = 2, ARROW = 6, ARROW_AMBER = 2;
const PED_FLASH = 5;         // green man flashes for the last seconds of its walk
const PROG = 10;             // green-wave progression speed (m/s)
const SPEED = { 3: 11.5, 2: 9.2, 1: 7.6 }; // speed limit per road class (m/s ≈ 41 / 33 / 27 km/h)
const ARTERIAL = /^(Higashi-dōri|Minami-dōri|Minami avenue|Shiyakusho-dōri|Shimin-dōri|Kaigan-dōri)$/;
const LOCAL = /^(Ekimae-dōri|West avenue|East avenue|Kita-kōji)$/;
export const roadClass = (r) => (r.ring || ARTERIAL.test(r.name) ? 3 : LOCAL.test(r.name) ? 1 : 2);
const CLASS = new Map(ROADS.map((r) => [r.name, roadClass(r)]));
const left = (dx, dz) => [dz, -dx]; // left-hand normal of a heading (keep-left town)
const lenOf = (v) => v.size?.z ?? 4.4;
const wrapD = (d, L) => ((d % L) + L) % L;
const signedWrap = (d, L) => { d = wrapD(d, L); return d > L / 2 ? d - L : d; };

function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Minimum distance between two sampled polylines (flat [x,z,...]). */
function polyDist(A, B) {
  let best = 1e9;
  for (let i = 0; i < A.length; i += 2) for (let k = 0; k < B.length; k += 2) { const d = (A[i] - B[k]) ** 2 + (A[i + 1] - B[k + 1]) ** 2; if (d < best) best = d; }
  return Math.sqrt(best);
}

class Junction {
  constructor(id, node) {
    this.id = id; this.node = node; this.x = node.x; this.z = node.z;
    // arms: one per incident edge, outward unit vector
    this.arms = node.edges.map((e) => {
      const o = e.a === node ? e.b : e.a, l = Math.hypot(o.x - node.x, o.z - node.z) || 1;
      const ux = (o.x - node.x) / l, uz = (o.z - node.z) / l;
      return { edge: e, ux, uz, axis: Math.abs(ux) > Math.abs(uz) ? 'x' : 'z', cls: CLASS.get(e.road) ?? 2, road: e.road, len: e.len };
    });
    const cx = Math.max(0, ...this.arms.filter((a) => a.axis === 'x').map((a) => a.cls)), cz = Math.max(0, ...this.arms.filter((a) => a.axis === 'z').map((a) => a.cls));
    const lx = this.arms.filter((a) => a.axis === 'x').reduce((s, a) => s + a.len, 0), lz = this.arms.filter((a) => a.axis === 'z').reduce((s, a) => s + a.len, 0);
    this.major = cx > cz || (cx === cz && lx >= lz) ? 'x' : 'z';
    for (const a of this.arms) a.major = a.axis === this.major;
    const hi = Math.max(cx, cz), lo = Math.min(cx, cz), deg = this.arms.length;
    this.signal = lo > 0 && hi === 3 && (lo === 3 || deg >= 4); // small town: arterial crossings and arterial × arterial Ts only
    this.busy = this.signal && hi === 3 && lo === 3;      // protected right-turn arrows
    this.nightFlash = this.signal && !this.busy;
    this.roads = [...new Set(this.arms.map((a) => a.road))];
    this.buildMovements();
    // fixed-time plan
    if (this.signal) {
      const fixed = 2 * (AMBER + ALLRED) + (this.busy ? 2 * (ARROW + ARROW_AMBER + 1.5) : 0);
      const G = CYCLE - fixed, gMaj = hi === lo ? G / 2 : G * 0.58, other = this.major === 'x' ? 'z' : 'x';
      const plan = [];
      for (const [ax, g] of [[this.major, gMaj], [other, G - gMaj]]) {
        plan.push({ kind: 'green', axis: ax, dur: g }, { kind: 'amber', axis: ax, dur: AMBER }, { kind: 'red', axis: null, dur: ALLRED });
        if (this.busy) plan.push({ kind: 'arrow', axis: ax, dur: ARROW }, { kind: 'arrowAmber', axis: ax, dur: ARROW_AMBER }, { kind: 'red', axis: null, dur: 1.5 });
      }
      let t = 0; for (const p of plan) { p.t0 = t; t += p.dur; }
      this.plan = plan;
      // green wave toward the station (decreasing coordinate) along the major axis
      const along = this.major === 'x' ? this.x : this.z;
      this.offset = wrapD(-along / PROG, CYCLE);
    }
    this.ovr = []; this.state = null; this.occ = []; this.app = []; this.blockers = []; this.preReq = null;
    this.flash = false;
  }

  /** Canonical lane polylines for each (in, out) movement + the conflict matrix. */
  buildMovements() {
    const n = this.arms.length, C = [this.x, this.z];
    const inPt = (a, r) => { const [lx, lz] = left(-a.ux, -a.uz); return [C[0] + a.ux * r + lx * LANE, C[1] + a.uz * r + lz * LANE]; };
    const outPt = (a, r) => { const [lx, lz] = left(a.ux, a.uz); return [C[0] + a.ux * r + lx * LANE, C[1] + a.uz * r + lz * LANE]; };
    this.mv = [];
    for (let i = 0; i < n; i++) for (let o = 0; o < n; o++) {
      const ai = this.arms[i], ao = this.arms[o];
      const dix = -ai.ux, diz = -ai.uz; // travel direction coming in
      let turn = 'U';
      if (i !== o) { const dot = dix * ao.ux + diz * ao.uz; if (dot > 0.7) turn = 'S'; else { const [lx, lz] = left(dix, diz); turn = ao.ux * lx + ao.uz * lz > 0 ? 'L' : 'R'; } }
      const p0 = inPt(ai, R_BOX + 1), p2 = outPt(ao, R_BOX + 1), pts = [];
      // control point: where the two lane lines meet (straight: the midpoint)
      let c1 = [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2];
      if (turn === 'L' || turn === 'R') {
        const den = dix * ao.uz - diz * ao.ux;
        if (Math.abs(den) > 1e-3) { const wx = p2[0] - p0[0], wz = p2[1] - p0[1], t = (wx * ao.uz - wz * ao.ux) / den; c1 = [p0[0] + dix * t, p0[1] + diz * t]; }
      }
      for (let k = 0; k <= 10; k++) { const t = k / 10, u = 1 - t; pts.push(u * u * p0[0] + 2 * u * t * c1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * c1[1] + t * t * p2[1]); }
      this.mv.push({ i, o, turn, pts, id: i * 8 + o });
    }
    const M = this.mv.length; this.conf = new Uint8Array(M * M);
    for (let a = 0; a < M; a++) for (let b = 0; b < M; b++) {
      const A = this.mv[a], B = this.mv[b]; let c = 0;
      if (A.i === B.i) c = 0;                                   // same approach: plain following
      else if (A.turn === 'U' || B.turn === 'U' || A.o === B.o) c = 1; // merge into the same exit
      else c = polyDist(A.pts, B.pts) < 2.5 ? 1 : 0;
      this.conf[a * M + b] = c;
    }
  }
  move(i, o) { return this.mv[i * this.arms.length + o]; }
  conflict(m1, m2) { return !!this.conf[(m1.i * this.arms.length + m1.o) * this.mv.length + (m2.i * this.arms.length + m2.o)]; }
  /** Is world point (x,z) within `r` of movement m's lane polyline? */
  nearMove(m, x, z, r) { const P = m.pts, r2 = r * r; for (let k = 0; k < P.length; k += 2) if ((P[k] - x) ** 2 + (P[k + 1] - z) ** 2 < r2) return true; return false; }
  armOf(x, z) { // arm whose outward direction points most toward (x,z)
    const dx = x - this.x, dz = z - this.z; let best = 0, bd = -1e9;
    this.arms.forEach((a, k) => { const d = a.ux * dx + a.uz * dz; if (d > bd) { bd = d; best = k; } });
    return best;
  }

  /** Signal state at time t: { kind, axis, rem } (natural plan, then any pre-emption override). */
  natural(t) {
    const tt = wrapD(t + this.offset, CYCLE);
    for (const p of this.plan) if (tt < p.t0 + p.dur) return { kind: p.kind, axis: p.axis, rem: p.t0 + p.dur - tt };
    const p = this.plan[this.plan.length - 1]; return { kind: p.kind, axis: p.axis, rem: 0 };
  }
}

export class TrafficControl {
  constructor({ world, scene, network, transport }) {
    this.world = world; this.net = network; this.transport = transport; this.t = 0; this.night = false;
    this.rng = mulberry(77031);
    this.J = []; this.byNode = new Map();
    for (const n of network.nodes) if (n.edges.length >= 3) { const j = new Junction(this.J.length, n); this.J.push(j); this.byNode.set(n, j); }
    // junction grid (24 m cells) for path scans and walker lookups
    this.cell = 24; this.grid = new Map();
    for (const j of this.J) { const k = this.key(Math.floor(j.x / this.cell), Math.floor(j.z / this.cell)); if (!this.grid.has(k)) this.grid.set(k, []); this.grid.get(k).push(j); }
    // edge grid for speed limits (20 m cells, edges within 6 m)
    this.eCell = 20; this.eGrid = new Map();
    for (const e of network.edges) {
      if (!e.ok) continue;
      for (let s = 0; s <= e.len; s += 5) {
        const x = e.a.x + e.dx * s, z = e.a.z + e.dz * s;
        for (const ox of [-6, 6]) for (const oz of [-6, 6]) { const k = this.key(Math.floor((x + ox) / this.eCell), Math.floor((z + oz) / this.eCell)); let l = this.eGrid.get(k); if (!l) this.eGrid.set(k, (l = [])); if (!l.includes(e)) l.push(e); }
      }
    }
    // vehicle hash (rebuilt every frame)
    this.vCell = 16; this.vGrid = new Map(); this.vPool = [];
    this.loopPasses = new Map(); // LoopPath → { 1: passes, -1: passes }
    this.signals = this.J.filter((j) => j.signal);
    this.props = scene ? new SignalProps(scene, this, world) : null;
    this.stats = { violations: 0, red: 0, speeding: 0, jaywalk: 0, warnings: 0, preempt: 0, deadlockBreaks: 0 };
    this.walkSeq = 0; this.warned = new Set();
    console.info(`[traffic] ${this.J.length} junctions: ${this.signals.length} signalised (${this.signals.filter((j) => j.busy).length} with right-turn arrows), ${this.J.length - this.signals.length} priority-controlled`);
  }

  key(i, k) { return i * 65536 + k; }
  junctionNear(x, z, r) {
    const i0 = Math.floor((x - r) / this.cell), i1 = Math.floor((x + r) / this.cell), k0 = Math.floor((z - r) / this.cell), k1 = Math.floor((z + r) / this.cell);
    let best = null, bd = r * r;
    for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) for (const j of this.grid.get(this.key(i, k)) || []) { const d = (j.x - x) ** 2 + (j.z - z) ** 2; if (d < bd) { bd = d; best = j; } }
    return best;
  }
  edgeAt(x, z) {
    let best = null, bd = 1e9;
    for (const e of this.eGrid.get(this.key(Math.floor(x / this.eCell), Math.floor(z / this.eCell))) || []) {
      const t = Math.max(0, Math.min(e.len, (x - e.a.x) * e.dx + (z - e.a.z) * e.dz)), d = Math.hypot(e.a.x + e.dx * t - x, e.a.z + e.dz * t - z);
      if (d < bd) { bd = d; best = e; }
    }
    return bd < 9 ? best : null;
  }
  limitAt(x, z) { const e = this.edgeAt(x, z); return SPEED[CLASS.get(e?.road) ?? 2]; }
  roadAt(x, z) { return this.edgeAt(x, z)?.road || 'the street'; }

  // ------------------------------------------------------------------ paths → junction passes
  /** Scan a parametrised path pt(u) → [x,z] (u in [u0,u1]) for junction passes. */
  scan(pt, u0, u1, step = 1) {
    const out = []; let cur = null;
    for (let u = u0; u <= u1 + 1e-6; u += step) {
      const [x, z] = pt(u);
      const j = cur ? cur.j : this.junctionNear(x, z, R_STOP);
      const d = j ? Math.hypot(x - j.x, z - j.z) : 1e9;
      if (!cur) { if (j && d < R_STOP) cur = { j, uStop: u, uIn: null, uOut: u, uClear: u, ex: x, ez: z, start: u === u0, pts: [] }; continue; }
      if (d < R_BOX) { if (cur.uIn == null) cur.uIn = u; cur.uOut = u; }
      if (d < R_CLEAR) { cur.uClear = u; cur.cx = x; cur.cz = z; if (cur.pts.length < 60) cur.pts.push(x, z); }
      if (d > R_STOP + 1 || u + step > u1 + 1e-6) {
        if (cur.uIn != null) {
          const ai = cur.j.armOf(cur.ex, cur.ez), ao = cur.j.armOf(cur.cx ?? x, cur.cz ?? z);
          cur.mv = cur.j.move(ai, ao); out.push(cur);
        }
        cur = null;
        // the point we're on may already be inside the next junction's zone
        const j2 = this.junctionNear(x, z, R_STOP); if (j2 && j2 !== (out[out.length - 1]?.j)) { const d2 = Math.hypot(x - j2.x, z - j2.z); if (d2 < R_STOP) cur = { j: j2, uStop: u, uIn: null, uOut: u, uClear: u, ex: x, ez: z, pts: [] }; }
      }
    }
    return out;
  }
  routePasses(R) {
    if (R._tc) return R._tc;
    if (R.reverse || R.length < 4) return (R._tc = []);
    return (R._tc = this.scan((u) => { const i = Math.min(R.n - 1, Math.round(u / R.ds)); return [R.x[i], R.z[i]]; }, 0, R.length, 1));
  }
  loopPassesFor(path, dir) {
    let m = this.loopPasses.get(path); if (!m) this.loopPasses.set(path, (m = {}));
    if (m[dir]) return m[dir];
    const L = path.length, pt = (u) => { const s = dir > 0 ? wrapD(u, L) : wrapD(L - u, L), p = path.at(s); return [p.x, p.z]; };
    // start the scan somewhere clear of every junction so no pass is split by the wrap
    let u0 = 0; for (let u = 0; u < L; u += 3) { const [x, z] = pt(u); if (!this.junctionNear(x, z, R_STOP + 3)) { u0 = u; break; } }
    const ps = this.scan(pt, u0, u0 + L, 1);
    for (const p of ps) for (const k of ['uStop', 'uIn', 'uOut', 'uClear']) p[k] = wrapD(p[k], L);
    m.L = L; return (m[dir] = ps);
  }
  /** Lane position of vehicle c's path at parameter u (for exit-space checks). */
  lanePos(c, u, out) {
    if (c.route) { const p = c.route.at(u); out[0] = p.x; out[1] = p.z; out[2] = p.dx; out[3] = p.dz; return out; }
    const L = c.loop.length, s = c.dir > 0 ? wrapD(u, L) : wrapD(L - u, L), p = c.loop.at(s), q = c.loop.at(s + c.dir);
    let dx = q.x - p.x, dz = q.z - p.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const [lx, lz] = left(dx, dz); out[0] = p.x + lx * (c.lane ?? LANE); out[1] = p.z + lz * (c.lane ?? LANE); out[2] = dx; out[3] = dz; return out;
  }
  /** Per-vehicle path state: { passes, u, L (wrap length or 0) }. */
  pathState(c) {
    let st = c._tc; if (!st) st = c._tc = { passes: [], path: null, wait: 0, still: 0, lim: 9, limT: Math.random() * 0.6, latch: null, why: '' };
    if (c.route) {
      if (st.path !== c.route) { st.path = c.route; st.passes = this.routePasses(c.route); st.latch = null; st.ran = null; st.stopped = null; }
      st.u = c.s; st.L = 0;
    } else if (c.loop) {
      if (st.path !== c.loop || st.dir !== c.dir) { st.path = c.loop; st.dir = c.dir; st.passes = this.loopPassesFor(c.loop, c.dir); }
      st.L = c.loop.length; st.u = c.dir > 0 ? c.s : wrapD(st.L - c.s, st.L);
    } else st.passes = [];
    return st;
  }
  du(st, target) { return st.L ? signedWrap(target - st.u, st.L) : target - st.u; }

  // ------------------------------------------------------------------ signals
  signalState(j) {
    if (!j.signal) return null;
    if (this.night && j.nightFlash) return { kind: 'flash', axis: j.major };
    while (j.ovr.length && this.t >= j.ovr[0].until) { const done = j.ovr.shift(); if (done.hold && !j.ovr.length) this.releasePre(j, done.axis); }
    if (j.ovr.length) { const o = j.ovr[0]; return { kind: o.kind, axis: o.axis, rem: o.until - this.t, pre: true }; }
    return j.natural(this.t);
  }
  /** Pre-emption: get `axis` (an arm's axis) to green as soon as safely possible and hold it. */
  preempt(j, axis) {
    if (!j.signal || (this.night && j.nightFlash) || this.t < (j.preCool || 0)) return;
    const hold = j.ovr.find((o) => o.hold);
    if (hold) {
      if (hold.axis === axis) {
        // starvation guard: a hold never lasts more than 30 s; then the junction cycles normally for a while
        if (this.t - hold.since > 30) { hold.until = this.t; j.preCool = this.t + 25; return; }
        hold.until = Math.max(hold.until, this.t + 0.8); return;
      }
    }
    if (j.ovr.length) return; // a transition is running: let it finish
    const cur = j.natural(this.t), T = this.t; let q = [];
    if (cur.kind === 'green' && cur.axis === axis) q = [];
    else if (cur.kind === 'green') q = [{ kind: 'amber', axis: cur.axis, dur: AMBER }, { kind: 'red', axis: null, dur: ALLRED }];
    else if (cur.kind === 'amber' || cur.kind === 'arrowAmber') q = [{ kind: cur.kind, axis: cur.axis, dur: Math.min(AMBER, cur.rem) }, { kind: 'red', axis: null, dur: ALLRED }];
    else if (cur.kind === 'arrow') q = [{ kind: 'arrowAmber', axis: cur.axis, dur: ARROW_AMBER }, { kind: 'red', axis: null, dur: ALLRED }];
    else q = [{ kind: 'red', axis: null, dur: Math.min(ALLRED, Math.max(0.5, cur.rem)) }];
    let t = T; for (const s of q) { s.until = t + s.dur; t = s.until; }
    q.push({ kind: 'green', axis, hold: true, until: t + 0.8, since: t });
    j.ovr = q; this.stats.preempt++;
  }
  releasePre(j, axis) { // leaving pre-emption: amber + all-red unless the plan is green on the same axis anyway
    const n = j.natural(this.t); if (n.kind === 'green' && n.axis === axis) return;
    j.ovr = [{ kind: 'amber', axis, until: this.t + AMBER }, { kind: 'red', axis: null, until: this.t + AMBER + ALLRED }];
  }
  /** Vehicle permission for movement m of junction j: { lvl, kind } — lvl 0 red, 1 give way, 1.5 permissive, 2 priority. */
  permit(j, m) {
    const arm = j.arms[m.i], right = m.turn === 'R' || m.turn === 'U';
    const sg = j.state;
    if (!sg) return { lvl: arm.major ? (right ? 1.5 : 2) : 1, kind: arm.major ? 'P' : 'Y' };
    if (sg.kind === 'flash') return arm.major ? { lvl: right ? 1.5 : 2, kind: 'FA' } : { lvl: 1, kind: 'FR' };
    if (sg.axis !== arm.axis) return { lvl: 0, kind: 'R' };
    switch (sg.kind) {
      case 'green': return { lvl: right ? 1.5 : 2, kind: 'G' };
      case 'amber': return { lvl: 2, kind: 'A', rem: sg.rem };
      case 'arrow': return right ? { lvl: 2, kind: 'G' } : { lvl: 0, kind: 'R' };
      case 'arrowAmber': return right ? { lvl: 2, kind: 'A', rem: sg.rem } : { lvl: 0, kind: 'R' };
      default: return { lvl: 0, kind: 'R' };
    }
  }
  /** Pedestrian signal for the crosswalk over arm k: 'walk' | 'flash' | 'stop' | 'off' (unsignalised / night flash). */
  ped(j, k) {
    const sg = j.state; if (!sg || sg.kind === 'flash') return 'off';
    const arm = j.arms[k];
    if (sg.kind !== 'green' || sg.axis === arm.axis) return 'stop';
    if (sg.pre) return 'stop';
    return sg.rem < PED_FLASH ? 'flash' : 'walk';
  }

  // ------------------------------------------------------------------ per frame (before the vehicle loop)
  begin(dt, road, { hour, trams } = {}) {
    this.t += dt; this.dt = dt;
    if (hour != null) this.night = hour >= 23 || hour < 5;
    for (const j of this.signals) j.state = this.signalState(j);
    for (const j of this.J) { j.occ.length = 0; j.app.length = 0; j.blockers.length = 0; }
    // vehicle hash
    for (const l of this.vGrid.values()) { l.length = 0; this.vPool.push(l); }
    this.vGrid.clear();
    const vc = this.vCell;
    for (const c of road) {
      if (!c.pos) continue;
      const k = this.key(Math.floor(c.pos.x / vc), Math.floor(c.pos.z / vc));
      let l = this.vGrid.get(k); if (!l) { l = this.vPool.pop() || []; this.vGrid.set(k, l); } l.push(c);
    }
    this.road = road;
    // stationary service vehicles / statics standing inside a junction box physically block movements near them
    for (const c of road) {
      if (!c.pos || !c.service || c.state === 'drive') continue;
      const j = this.junctionNear(c.pos.x, c.pos.z, R_BOX + 1.5); if (j) j.blockers.push(c);
    }
    // registrations: occupants (front past the stop line, rear not yet clear) and approaches
    for (const c of road) {
      if (!c.pos || c.static || (c.service && c.state !== 'drive')) { if (c._tc) { c._tc.next = null; c._tc.inside = null; } continue; }
      const st = this.pathState(c), half = lenOf(c) / 2;
      st.next = null; st.inside = null; st.dF = 1e9;
      for (const p of st.passes) {
        const dF = this.du(st, p.uStop) - half, dR = this.du(st, p.uClear) + half;
        if (dF <= 0 && dR > 0) { if (!st.inside) { st.inside = p; p.j.occ.push({ c, m: p.mv }); } }
        else if (dF > 0 && dF < st.dF) { st.dF = dF; st.next = p; }
      }
      // amber latch / red-run decisions belong to one junction pass: once the vehicle is through it they are stale
      // (a leftover latch made trams yield to it — and a leftover `ran` skipped don't-block-the-box — at every later
      // junction)
      if (st.latch && st.latch !== st.next && st.latch !== st.inside) st.latch = null;
      if (st.ran && st.ran !== st.next && st.ran !== st.inside) st.ran = null;
      if (st.stopped && st.stopped !== st.next && st.stopped !== st.inside) st.stopped = null;
      if (st.next && st.dF < 70) {
        const p = st.next, pm = this.permit(p.j, p.mv);
        const lvl = c.emergency && c.lights ? 3 : pm.lvl + (st.wait > 20 ? 1 : 0);
        p.j.app.push({ c, m: p.mv, eta: st.dF / Math.max(c.v, 1.2), lvl, waiting: st.why !== '' && c.v < 0.3 });
        if (c.emergency && c.lights && st.dF < 110 && (c.v > 0.5 || st.still < 5)) this.preempt(p.j, p.j.arms[p.mv.i].axis);
      } else if (st.inside && c.emergency && c.lights && (c.v > 0.5 || st.still < 5)) this.preempt(st.inside.j, st.inside.j.arms[st.inside.mv.i].axis);
      // speed limit (refreshed a few times a second)
      if ((st.limT -= dt) <= 0) {
        st.limT = 0.6; st.lim = this.limitAt(c.pos.x, c.pos.z);
        if (!c.service && c.v > st.lim * 1.12) { st.speedT = (st.speedT || 0) + 0.6; if (st.speedT > 2.4 && this.t > (st.speedNote || 0)) { st.speedNote = this.t + 25; st.speedT = 0; this.violation(c, 'speeding'); } }
        else st.speedT = 0;
      }
    }
    // trams: priority users of the junctions they run through
    for (const t of trams || []) this.tramPass(t);
    // emergency vehicles running with lights: traffic ahead (and oncoming) pulls over to the left kerb
    for (const ev of road) {
      if (!(ev.emergency && ev.lights && ev.state === 'drive' && ev.pos) || (ev.v < 1 && (ev._tc?.still ?? 0) > 3)) continue; // (a stuck one doesn't clear the road)
      this.near(ev.pos.x, ev.pos.z, 70, (o) => {
        if (o === ev || o.static || (o.emergency && o.lights) || o.fleeT > 0 || o._pull || o.chased || (o.service && o.state !== 'drive')) return;
        const rx = o.pos.x - ev.pos.x, rz = o.pos.z - ev.pos.z, along = rx * ev.fwd.x + rz * ev.fwd.z, lat = rx * ev.fwd.z - rz * ev.fwd.x, dot = o.fwd.x * ev.fwd.x + o.fwd.z * ev.fwd.z;
        if (dot > 0.6 && along > -(lenOf(ev) + lenOf(o)) / 2 - 2.5 && along < 65 && Math.abs(lat) < 3.6) { o.yieldT = 1.0; o.yieldEv = ev; } // (until it is fully past)
        else if (dot < -0.6 && along > -(lenOf(ev) + lenOf(o)) / 2 - 2.5 && along < 60 && Math.abs(lat) < 8) { o.yieldT = 1.0; o.yieldEv = ev; }
      });
    }
  }
  tramPass(t) {
    if (!t.path || !t.pos) return;
    const dir = t.dir || 1, path = t.path, L = path.length, open = t.half != null; // the shuttle runs an open line
    let m = this.loopPasses.get(path); if (!m) this.loopPasses.set(path, (m = {}));
    if (!m[dir]) {
      const pt = (u) => { const s = dir > 0 ? (open ? u : wrapD(u, L)) : (open ? L - u : wrapD(L - u, L)), p = path.at(Math.max(0, Math.min(L, s))); return [p.x, p.z]; };
      m[dir] = this.scan(pt, 0, L, 1);
    }
    const u = dir > 0 ? t.s : L - t.s, half = t.half ?? 6.6;
    // priority is not a licence to hit anyone: before its front crosses a stop line the tram waits for road vehicles
    // already committed to a conflicting movement (inside the box, or through the line on an amber / a gap they
    // took before the tram was due) — they in turn drive on and clear its path instead of waiting for it
    t.tcHold = null; (t.yieldTo ??= new Set()).clear();
    const brakeD = ((t.v || 0) ** 2) / (2 * 2.5) + 3;
    // how far its centre travels before it next stands at a stop: a tram stopping (or terminating) at the edge of a
    // junction only claims the part of it that it will really occupy, not the whole way through
    // (the same stop the tram itself steers for: only the stop it dwells at / has just left is skipped — a plain
    // `dd > 0.4` dropped its stop in the last 0.4 m of the approach, so a tram creeping onto a platform whose far end
    // touches a stop line turned into an approach to that junction, held at the line by tcHold = 0 and never docked)
    let dNext = Infinity;
    for (const st of t.stops || []) {
      const dd = open ? (st.s - t.s) * dir : wrapD((st.s - t.s) * dir, L);
      const skip = t.state === 'dwell' ? st.id === t.dwellingAt || dd < 0.4 : st.id === t.lastStop && (dd < 0.5 || dd > L - 4);
      if (!skip && dd > -0.05 && dd < dNext) dNext = Math.max(0, dd);
    }
    for (const p of m[dir]) {
      const dF = (open ? p.uStop - u : signedWrap(p.uStop - u, L)) - half, dR = (open ? p.uClear - u : signedWrap(p.uClear - u, L)) + half;
      if (dF <= 0 && dR > 0) {
        // the junction is blocked only where the tram actually is: its body while it dwells (a stop at the box's
        // edge leaves the other movements free), the rest of its track through the box once it moves / is about to
        const going = t.state !== 'dwell' || t.timer < 2.5;
        const body = this.tramSweep(t, dir, open, u, going ? Math.max(u + 1, u + Math.min(dR, dNext)) : u); // (to where its rear clears, or its stop)
        p.j.occ.push({ c: t, m: p.mv, tram: true, p, body });
      }
      else if (dF > 0 && dF < 90 && dNext > dF) { // (stopping short of the line: not an approach to this junction yet)
        const sweep = dNext < dR ? this.tramSweep(t, dir, open, u + dF, u + dNext) : null;
        if (dF < brakeD + 6) {
          const hd = Math.max(0, dF - 1); // (stop a metre short of the line, so it stays an approach — and keeps yielding)
          for (const o of p.j.occ) if (!o.tram && this.tramConflict(p, o.m, t, sweep)) { t.yieldTo.add(o.c); t.tcHold = Math.min(t.tcHold ?? 1e9, hd); }
          // (committed = latched for this very pass and still rolling: a latch left over from an earlier junction, or a
          // vehicle that stopped at the line, is not — the tram used to hold for every ring car carrying a stale latch
          // while those stood at the red its own pre-emption gave them, for hours)
          for (const a of p.j.app) { const s2 = a.c._tc; if (!a.tram && s2?.latch && s2.latch === s2.next && s2.next.j === p.j && s2.dF < 25 && a.c.v > 1 && this.tramConflict(p, a.m, t, sweep)) { t.yieldTo.add(a.c); t.tcHold = Math.min(t.tcHold ?? 1e9, hd); } }
        }
        // honest arrival time: a tram pulling away from a stop accelerates (1.1 m/s²) — dF / 1.5 overestimated it
        // by seconds, so cross traffic was still let into the box it was about to sweep
        const v0 = Math.max(0, t.v || 0), vmax = t.cfg?.speed ?? 6.5, a = 1.1, dAcc = Math.max(0, (vmax * vmax - v0 * v0) / (2 * a));
        const run = dF <= dAcc ? (Math.sqrt(v0 * v0 + 2 * a * dF) - v0) / a : (vmax - v0) / a + (dF - dAcc) / vmax;
        const eta = (t.state === 'dwell' ? Math.max(0, t.timer) + 0.5 : 0) + run;
        p.j.app.push({ c: t, m: p.mv, eta, lvl: 3, tram: true, p, sweep });
        if (eta < 14 && t.state !== 'dwell') this.preempt(p.j, p.j.arms[p.mv.i].axis); // not while it dwells at a stop
      }
    }
  }
  near(x, z, r, fn) {
    const vc = this.vCell, i0 = Math.floor((x - r) / vc), i1 = Math.floor((x + r) / vc), k0 = Math.floor((z - r) / vc), k1 = Math.floor((z + r) / vc);
    for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) { const l = this.vGrid.get(this.key(i, k)); if (l) for (const o of l) if (fn(o) === true) return true; }
    return false;
  }

  // ------------------------------------------------------------------ per vehicle (inside the TransportManager loop)
  /** Returns the (possibly reduced) stop distance for vehicle c; sets c.vcap (speed cap) and kerb pull-over. */
  rules(c, dt, stop, oncoming) {
    const st = c._tc; if (!st || !c.pos) { c.vcap = undefined; return stop; }
    let lim = stop, cap = st.lim * (c.reckless ? 1.32 : 1) * (c.emergency && c.lights ? 1.3 : 1) * (c.fleeT > 0 ? 1.4 : 1);
    if (c.fleeT > 0) c.fleeT -= dt;
    // pulled over by the police / crashed and coasting to the kerb (Enforcement sets c._pull = { u })
    if (c._pull) {
      const d = this.du(st, c._pull.u); c.shiftGoal = (c.shift || 0) > -0.2 && this.kerbBusy(c) ? Math.min(0, c.shift || 0) : -1.0; cap = Math.min(cap, 5);
      lim = Math.min(lim, Math.max(0, d));
      if (d < 0.4 && c.v < 0.05) c._pull.done = true;
    } else if (c.yieldT > 0) { // emergency vehicle behind / oncoming: pull over to the left kerb and slow right down
      c.yieldT -= dt;
      if (!st.inside) { if ((c.shift || 0) > -0.2 && this.kerbBusy(c)) c.shiftGoal = Math.min(0, c.shift || 0); else c.shiftGoal = -1.0; const ev = c.yieldEv, d = ev?.pos ? Math.hypot(ev.pos.x - c.pos.x, ev.pos.z - c.pos.z) : 99; cap = Math.min(cap, d < 30 ? 0.8 : 2.5); }
    }
    // emergency vehicle overtaking a vehicle that pulled over: swing out (less if traffic is coming)
    if (c.emergency && c.lights && c.passing?.yieldT > 0 && (!c.tramNear || (c.shift || 0) > 0.3)) c.shiftGoal = oncoming ? 2.6 : 3.0;
    // emergency vehicle held behind something parked while traffic keeps coming: oncoming cars stop for it (they
    // pull over), so after a moment it swings out anyway, provided the oncoming lane right ahead is empty
    if (c.emergency && c.lights && !c.passing && !c.tramNear && st.still > 3 && !st.inside && !st.next?.j.occ.some((o) => o.c === c) && (c.shiftGoal || 0) === 0 && !this.near(c.pos.x, c.pos.z, 15, (o) => o !== c && o.emergency && o.lights && o.state === 'drive')) {
      const half = lenOf(c) / 2; let target = null, busy = false;
      this.near(c.pos.x, c.pos.z, 20, (o) => {
        if (o === c || !o.pos) return;
        const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z, al = rx * c.fwd.x + rz * c.fwd.z, lat = rx * c.fwd.z - rz * c.fwd.x; // lat > 0: left
        if (o.parked && al > 0 && al < 12 && Math.abs(lat) < 2) target = o;
        else if (!o.parked && al > -2 && al < 18 && lat < -1.5 && lat > -7 && o.v > 0.5) busy = true;
      });
      if (target && !busy) { c.passing = target; c.shiftGoal = 2.6; }
    }
    // no overtaking (of a wreck / parked van) on the approach to a junction: wait behind it instead
    if (!(c.emergency && c.lights) && c.passing && (!c.passing.static || c.passing.crash) && (c.shift || 0) < 0.3) {
      const jj = st.inside?.j || (st.next && st.dF < 6 ? st.next.j : null), q = c.passing.pos;
      if ((c.passing.crash && st.next && st.dF < 25) || (jj && Math.hypot(q.x - jj.x, q.z - jj.z) < R_CLEAR + 1)) { c.shiftGoal = 0; c.passing = null; } // nor round something standing in a junction
    }
    if (c.busy?.kind === 'pursuit' && c.passing?.chased) { c.shiftGoal = 0; c.passing = null; } // stays behind the car it stops
    // junction ahead
    st.why = ''; st.holder = null;
    if (st.freeT > 0 && (st.freeT -= dt) <= 0) st.freeOf = null; // (deadlock breaker release: see TransportManager.breakCycles)
    if (st.next && (!c._pull || this.du(st, c._pull.u) > st.dF)) lim = Math.min(lim, this.decide(c, st, dt, (v) => { cap = Math.min(cap, v); }));
    else st.wait = 0;
    if (!c._pull) lim = this.xingRule(c, st, lim);
    // last-resort breaker for two vehicles wedged against each other (both stopped, each the other's blocker):
    // the one that has the other less squarely in front creeps forward a few metres to untangle them
    const blk = c.guardWith || c.conflictWith;
    if (!(st.sepT > 0) && st.still > 15 && blk?.pos && blk._tc && blk._tc.still > 15 && !(blk._tc.sepT > 0) && Math.hypot(blk.pos.x - c.pos.x, blk.pos.z - c.pos.z) < 6) {
      const mine = (blk.pos.x - c.pos.x) * c.fwd.x + (blk.pos.z - c.pos.z) * c.fwd.z, its = (c.pos.x - blk.pos.x) * blk.fwd.x + (c.pos.z - blk.pos.z) * blk.fwd.z;
      // only a true wedge (the other is beside / behind us, not simply the car ahead in a queue), never through a red
      if (!st.why && Math.abs(mine) < lenOf(c) / 2 && (mine < its || (Math.abs(mine - its) < 0.1 && c.uid < blk.uid)) && this.frontClear(c, blk)) { st.sepT = 4; this.stats.deadlockBreaks++; }
    }
    // ... or one held by nothing we know about (two queues facing each other round a parked obstacle): creep on if
    // nothing moving stands squarely in front of us
    if (!(st.sepT > 0) && !c._pull && st.still > 45 && (!st.why || st.still > 90 && /^(box|exit|blocked|yield)$/.test(st.why))) {
      const clear = this.frontClear(c, null);
      const gates = (this.world.crossings || []).some((x) => (x.want || x.closed > 0.02) && Math.hypot(x.x - c.pos.x, x.z - c.pos.z) < 32);
      if (clear && !gates) { st.sepT = 3; this.stats.deadlockBreaks++; }
    }
    if (st.sepT > 0) { st.sepT -= dt; cap = Math.min(cap, 1.3); if (!c.guardStop) lim = Math.max(lim, 1.5); st.why = 'untangle'; } // (never through the clipping guard)
    c.vcap = cap;
    // stationary bookkeeping (deadlock detector / soak stats)
    if (c.v < 0.05 && lim < 0.6) { st.still += dt; } else st.still = 0;
    if (st.still > 40 && !st.why.startsWith('red') && !c._pull && !st.broke) { st.broke = true; this.stats.deadlockBreaks++; st.wait = Math.max(st.wait, 40); }
    if (st.still === 0) st.broke = false;
    return lim;
  }

  decide(c, st, dt, capFn) {
    const p = st.next, j = p.j, d = st.dF, v = c.v, m = p.mv, ev = c.emergency && c.lights;
    const brake = (v * v) / (2 * 3.4);
    if (d > Math.max(32, brake + 18)) { st.wait = 0; return 1e9; }
    const pm = this.permit(j, m);
    let lvl = ev ? 3 : pm.lvl, go = true, why = '';
    if (st.latch === p && v < 1 && st.ran !== p) st.latch = null; // a queued vehicle re-decides at the line
    const latched = st.latch === p;
    // ---- signal
    if (!ev && !latched) {
      if (pm.kind === 'R') {
        // a reckless driver at speed sometimes runs a fresh red (decided once per approach)
        if (c.reckless && st.ranTry !== p && v > 5.5 && d < 26 && d > brake * 0.5) { st.ranTry = p; if (this.rng() < 0.3) { st.ran = p; st.latch = p; } }
        if (st.ran !== p) {
          // a right-turner that has waited at the line may clear during the first moments of the all-red
          go = false; why = 'red';
        }
      } else if (pm.kind === 'A') {
        const canStop = d > brake - 0.8;
        const late = !canStop || (c.reckless && d < v * 2.4);
        if (late && v > 1.5) st.latch = p; else if (!(m.turn === 'R' && v < 0.3 && d < 1.6 && st.wait > 3 && pm.rem > 1.4)) { go = false; why = 'red'; }
      } else if (pm.kind === 'FR' && st.stopped !== p) { // flashing red: full stop at the line first
        if (v < 0.3 && d < 1.6) st.stopped = p; else { go = false; why = 'stopline'; }
      }
    }
    if (pm.kind === 'Y' && !ev) capFn(3.2 + d * 0.45); // minor road approach: slow down to look
    if (ev && pm.kind !== 'G' && pm.kind !== 'P') capFn(3.6 + d * 0.35); // through a red / priority junction carefully
    // ---- box & priority checks (also for latched vehicles: never drive into someone)
    let tramS = null; // [sweep poses, tram] of a tram we hold for
    if (go) {
      const myEta = d / Math.max(v, 1.2), gap = (c.reckless ? 2.4 : 3.6) + (v < 1 ? 0.8 : 0), aged = st.wait > 20 ? 1 : 0;
      const freed = (o) => o === st.freeOf || (o === c.tramFree); // (released by the deadlock breaker)
      for (const o of j.occ) {
        if (o.c === c || freed(o.c) || (o.tram && (o.c.blockedBy === c || o.c.yieldTo?.has(c)))) continue; // a tram waiting for us to clear its path
        const cf = o.tram ? this.sweepHits(o.body, m.pts, o.c) : j.conflict(m, o.m) && !(o.c.v < 0.05 && !j.nearMove(m, o.c.pos.x, o.c.pos.z, 3.4));
        if (cf) { go = false; why = o.tram ? 'tram' : 'box'; st.holder = o.c; if (o.tram) tramS = [o.body, o.c]; break; }
      }
      if (go && st.wait < 30) for (const b of j.blockers) if (b !== st.freeOf && j.nearMove(m, b.pos.x, b.pos.z, lenOf(b) / 2 + 1.2)) { go = false; why = 'blocked'; st.holder = b; break; }
      if (go && !latched) for (const a of j.app) {
        if (a.c === c || freed(a.c) || (a.tram && (a.c.blockedBy === c || a.c.yieldTo?.has(c)))) continue;
        const cf = a.tram ? this.tramConflict(a.p, m, a.c, a.sweep) : a.m.i !== m.i && (j.conflict(m, a.m) || a.lvl === 3);
        if (!cf) continue;
        if (a.lvl === 3 && lvl < 3 && a.eta < 9 && (a.tram ? a.c.v > 0.3 || a.c.state === 'dwell' || a.c.tcHold != null : a.c.v > 0.3 || (a.c._tc?.still ?? 0) < 4)) { go = false; why = a.tram ? 'tram' : 'emergency'; st.holder = a.c; if (a.tram) tramS = [a.sweep || this.passSweep(a.p, a.c), a.c]; break; } // (an EV that is itself stuck doesn't hold the junction; a tram dwelling short of the box only once it is due to arrive within the window)
        if (a.waiting) continue;
        if (a.lvl > lvl + aged && a.eta < gap) { go = false; why = 'yield'; st.holder = a.c; break; }
        if (a.lvl === lvl + aged && lvl < 3 && a.eta < Math.min(3, myEta - 0.4)) { go = false; why = 'yield'; st.holder = a.c; break; }
      }
      // don't block the box: the exit lane must have room for the whole vehicle
      if (go && !st.ran && this.exitBlocked(c, st, p)) { go = false; why = 'exit'; st.holder = this._rbHit; }
    }
    if (!go) {
      st.why = why || 'wait'; if (v < 0.3) st.wait += dt;
      if (st.latch === p && why !== 'box' && why !== 'exit' && why !== 'blocked' && why !== 'tram') return 1e9; // committed through the amber (never into a tram)
      // waiting for a tram: stop where the body is clear of its swing envelope — on the loop corners the turning
      // tram's flank sweeps across the approach lane a few metres outside the box
      if (tramS) return Math.max(0, d - this.tramSetback(c, st, p, tramS[0], tramS[1]));
      return Math.max(0, d);
    }
    st.why = ''; st.wait = 0;
    if (d < brake + 0.5) st.latch = p;
    if (d <= v * dt + 0.35) { // crossing the stop line now
      if (!j.occ.some((o) => o.c === c)) j.occ.push({ c, m });
      if (pm.kind === 'R' && !ev && st.ran === p && st.redNote !== p) { st.redNote = p; this.violation(c, 'red', j); this.redConflict(c, j, m); }
    }
    return 1e9;
  }

  /** Nothing (moving, parked or a kerb prop) squarely in front of c for the next couple of metres? */
  frontClear(c, exclude) {
    const half = lenOf(c) / 2, W = (c.size?.x ?? 2.1) / 2;
    const hit = (o) => {
      if (o === c || o === exclude || !o.pos) return false;
      const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z, al = rx * c.fwd.x + rz * c.fwd.z, lat = Math.abs(rx * c.fwd.z - rz * c.fwd.x);
      return al > 0 && al < half + lenOf(o) / 2 + 2 && lat < W + (o.size?.x ?? 2.1) / 2 - 0.3;
    };
    // never creep into a tram's path: not near a moving tram at all; past a standing one only if the few metres we
    // creep stay clear of its body and of the track just ahead of it (a blanket "no tram within 22 m" left every
    // vehicle round a held tram — e.g. at a stop beside a junction — without any deadlock breaker)
    for (const t of this.transport?.trams || []) {
      if (!t.pos || Math.hypot(t.pos.x - c.pos.x, t.pos.z - c.pos.z) > 22) continue;
      if ((t.v || 0) > 0.3 && t.state !== 'dwell') return false;
      const tf = t.fwd || { x: 0, z: 1 }, hl = (t.size?.z ?? 12.5) / 2 + 0.5, ahead = t.state === 'dwell' ? 0.5 : 6, hw = (t.size?.x ?? 2.5) / 2 + 0.4;
      for (const k of [0.5, 1.5, 2.5]) for (const a of [half, -half]) for (const w of [W, -W]) {
        const px = c.pos.x + c.fwd.x * (a + k) + c.fwd.z * w - t.pos.x, pz = c.pos.z + c.fwd.z * (a + k) - c.fwd.x * w - t.pos.z;
        const al = px * tf.x + pz * tf.z, lt = Math.abs(px * tf.z - pz * tf.x);
        if (al > -hl && al < hl + ahead && lt < hw) return false;
      }
    }
    return !this.near(c.pos.x, c.pos.z, half + 8, hit); // (the hash holds statics too)
  }
  /** Something beside us on the kerb side (a van nosing out of a bay, a parked car)? Then don't swerve left. */
  kerbBusy(c) {
    const half = lenOf(c) / 2;
    return this.near(c.pos.x, c.pos.z, 12, (o) => {
      if (o === c || !o.pos) return;
      const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z, along = rx * c.fwd.x + rz * c.fwd.z, latL = rx * c.fwd.z - rz * c.fwd.x; // > 0: to our left
      return Math.abs(along) < half + lenOf(o) / 2 + 1.5 && latL > 0.4 && latL < 4.6;
    });
  }
  /** Poses [x, z, fx, fz, …] of tram t's body (centre + unit heading, steered by its two bogies like placeCar) for
   *  every metre of its path parameter u0..u1 — the area it sweeps, including the inside overhang on curves. */
  tramSweep(t, dir, open, u0, u1) {
    const path = t.path, L = path.length, b = (t.size?.z ?? 12.5) * 0.34, out = [];
    const S = (q) => (open ? Math.max(0, Math.min(L, q)) : wrapD(q, L));
    for (let u = u0; ; u = Math.min(u1, u + 1)) {
      const s = dir > 0 ? u : L - u, f = path.at(S(s + b * dir)), r = path.at(S(s - b * dir));
      const fx = f.x - r.x, fz = f.z - r.z, l = Math.hypot(fx, fz) || 1;
      out.push((f.x + r.x) / 2, (f.z + r.z) / 2, fx / l, fz / l);
      if (u >= u1) break;
    }
    return out;
  }
  /** Does lane polyline pts come within a car half-width of the tram body at any of the poses P? */
  sweepHits(P, pts, t) {
    const hl = (t.size?.z ?? 12.5) / 2 + 0.3, hw = (t.size?.x ?? 2.5) / 2 + 1.15;
    for (let i = 0; i < pts.length; i += 2) for (let k = 0; k < P.length; k += 4) {
      const rx = pts[i] - P[k], rz = pts[i + 1] - P[k + 1], al = rx * P[k + 2] + rz * P[k + 3], lt = rx * P[k + 3] - rz * P[k + 2];
      if (Math.abs(al) < hl && Math.abs(lt) < hw) return true;
    }
    return false;
  }
  passSweep(p, t) { if (!p.sweep) { const half = t.half ?? 6.6; p.sweep = this.tramSweep(t, t.dir || 1, t.half != null, p.uStop - half, p.uClear + half); } return p.sweep; }
  /** Metres short of its stop line vehicle c must stand so that its whole body is clear of the tram sweep S. */
  tramSetback(c, st, p, S, t) {
    const len = lenOf(c), P = this._sbP || (this._sbP = [0, 0, 0, 0]), pts = [];
    let k = 0;
    for (; k <= 14; k += 1) {
      pts.length = 0;
      for (let q = 0; q <= len + 0.6; q += 1) { const e = this.lanePos(c, p.uStop - k - q, P); pts.push(e[0], e[1]); }
      if (!this.sweepHits(S, pts, t)) break;
    }
    return k;
  }
  /** Does movement m cross the area the tram sweeps through this junction? (cached per pass) */
  tramConflict(p, m, t, sweep = null) {
    if (sweep) return this.sweepHits(sweep, m.pts, t); // (only part of the way through: its stop is in / at the box)
    const k = p.cf || (p.cf = new Map()); let r = k.get(m);
    if (r == null) {
      if (!p.sweep) { const half = t.half ?? 6.6, open = t.half != null; p.sweep = this.tramSweep(t, t.dir || 1, open, p.uStop - half, p.uClear + half); }
      r = this.sweepHits(p.sweep, m.pts, t); k.set(m, r);
    }
    return r;
  }
  /** Something slow or stopped in our lane just past the junction, within one vehicle length + margin? */
  exitBlocked(c, st, p) { return this.regionBlocked(c, p.uClear, lenOf(c) + 1.6); }
  /** Keep level crossings clear: don't drive onto the tracks unless there is room beyond the far gate. */
  xingRule(c, st, stop) {
    const list = c.route ? c.route.xings : c.xings; if (!list?.length) return stop;
    const half = lenOf(c) / 2;
    for (const { c: x, s } of list) {
      const d = c.route ? s - c.s : wrapD((s - c.s) * c.dir, c.loop.length);
      if (d > 40) continue;
      const hw = (x.w ?? 14) / 2 + 1.2, dEntry = d - hw - half;
      if (dEntry < 0.4) continue; // already on it: clear it
      if (this.regionBlocked(c, st.u + d + hw, lenOf(c) + 1.2)) { stop = Math.min(stop, dEntry); st.why = st.why || 'xing'; }
    }
    return stop;
  }
  regionBlocked(c, ux, need) {
    const P = this._p || (this._p = [0, 0, 0, 0]);
    const ex = this.lanePos(c, ux + need / 2, P), x = ex[0], z = ex[1];
    this._rbHit = null;
    return this.near(x, z, need / 2 + 6, (o) => {
      if (o === c || o.static || o.parked || (o.service && o.state !== 'drive') || o.v > 2.8 || o === c._tc?.freeOf) return;
      for (let k = -0.5; k <= need; k += 1.5) {
        const q = this.lanePos(c, ux + k, P), rx = q[0] - o.pos.x, rz = q[1] - o.pos.z;
        const along = rx * o.fwd.x + rz * o.fwd.z, lat = rx * o.fwd.z - rz * o.fwd.x;
        if (Math.abs(along) < lenOf(o) / 2 + 0.6 && Math.abs(lat) < 1.5) { this._rbHit = o; return true; }
      }
    });
  }

  violation(c, kind, j = null) {
    this.stats.violations++; this.stats[kind] = (this.stats[kind] || 0) + 1;
    bus.emit('traffic:violation', { vehicle: c, kind, junction: j?.id ?? null, pos: c.pos.clone(), road: j ? j.roads.join(' / ') : this.roadAt(c.pos.x, c.pos.z) });
  }
  /** A red-light runner entering with conflicting traffic around: near miss (Enforcement may turn it into a crash). */
  redConflict(c, j, m) {
    let other = null;
    for (const o of j.occ) if (o.c !== c && !o.tram && j.conflict(m, o.m)) { other = o.c; break; }
    if (!other) for (const a of j.app) if (a.c !== c && !a.tram && a.eta < 2.2 && j.conflict(m, a.m)) { other = a.c; break; }
    if (other) bus.emit('traffic:nearMiss', { a: c, b: other, junction: j, pos: new THREE.Vector3((c.pos.x + other.pos.x) / 2, 0, (c.pos.z + other.pos.z) / 2) });
  }
  /** Arc position (vehicle path parameter) ≥ minAhead m ahead where a vehicle may stop at the kerb clear of junctions. */
  kerbSpot(c, minAhead) {
    const st = this.pathState(c); let u = st.u + minAhead;
    for (let guard = 0; guard < 14; guard++) {
      const hit = st.passes.find((p) => { const a = this.du(st, p.uStop) + st.u - 8, b = this.du(st, p.uClear) + st.u + 8 + lenOf(c); return u > a && u < b; });
      if (hit) { u = this.du(st, hit.uClear) + st.u + 9 + lenOf(c); continue; }
      const q = this.lanePos(c, u, this._q || (this._q = [0, 0, 0, 0])); // nor on / next to a level crossing
      if ((this.world.crossings || []).some((x) => Math.hypot(x.x - q[0], x.z - q[1]) < (x.w ?? 14) / 2 + 4 + lenOf(c) / 2)) { u += 6; continue; }
      break;
    }
    if (c.route && u > c.route.length - 1) return null;
    return u;
  }
  /** Vehicle path parameter of c now (route s, or loop u in travel direction). */
  uOf(c) { return this.pathState(c).u; }

  // ------------------------------------------------------------------ pedestrians
  /** Should walker `a` (walking, about to leave the kerb) wait? Called every frame for walking agents. */
  walkerHold(a, then) {
    if (!a.view || a.hop || then === 'board' || then === 'trainboard' || then === 'busboard') return false;
    const g = this.world.ground, t = this.t, now = this.t;
    if (a._warnUntil) { if (now < a._warnUntil) return true; a._warnUntil = 0; if (a.chatText === a._warnText) a.chatText = null; }
    const tg = a.path?.[a.pathIdx]; if (!tg) return false;
    let dx = tg[0] - a.pos.x, dz = tg[1] - a.pos.z; const dl = Math.hypot(dx, dz); if (dl < 1e-3) return false;
    dx /= dl; dz /= dl;
    const here = g.classAt(a.pos.x, a.pos.z), onRoad = here === S.ROAD;
    const xw = a._xw;
    if (onRoad) { if (xw) xw.onRoad = true; return false; } // already crossing: keep going and clear the road
    if (xw && xw.onRoad) { // reached the far kerb
      if (xw.viol && !xw.done) { xw.done = true; this.maybeWarn(a); }
      a._xw = null; return false;
    }
    const ax = a.pos.x + dx * 1.3, az = a.pos.z + dz * 1.3;
    if (g.classAt(ax, az) !== S.ROAD) { if (xw && Math.hypot(xw.x - a.pos.x, xw.z - a.pos.z) > 6) a._xw = null; return false; }
    // at the kerb, about to step onto the carriageway
    let cur = xw;
    if (!cur || Math.hypot(cur.x - a.pos.x, cur.z - a.pos.z) > 4) {
      cur = a._xw = { x: a.pos.x, z: a.pos.z, t0: now, jay: this.wouldJaywalk(a), j: null, k: -1, onRoad: false, viol: false };
      const j = this.junctionNear(a.pos.x, a.pos.z, 17);
      if (j && j.signal) {
        let bk = -1, bs = 1e9;
        j.arms.forEach((arm, k) => { const rx = a.pos.x - j.x, rz = a.pos.z - j.z, along = rx * arm.ux + rz * arm.uz, lat = Math.abs(rx * arm.uz - rz * arm.ux); if (along > 4 && along < 15 && lat < 9.5) { const sc = Math.abs(along - 8.6) + lat * 0.1; if (sc < bs) { bs = sc; bk = k; } } });
        if (bk >= 0) { cur.j = j; cur.k = bk; }
      }
    }
    // everybody holds for an emergency vehicle running with lights
    // (within 55 m for real — the hash query returns whole cells — and only one that is actually on the move: walkers
    // froze at every kerb round an ambulance stuck in a queue 70 m away, and the cars stopped for them in turn)
    if (this.near(a.pos.x, a.pos.z, 55, (o) => o.emergency && o.lights && o.state === 'drive' && (o.pos.x - a.pos.x) ** 2 + (o.pos.z - a.pos.z) ** 2 < 55 * 55 && (o.v > 0.5 || (o._tc?.still ?? 0) < 5))) { cur.why = 'emergency'; return true; }
    const waited = now - cur.t0, mx = a.pos.x + dx * 5, mz = a.pos.z + dz * 5;
    const gap = () => !this.near(mx, mz, 34, (o) => {
      if (o.static || o.parked || o.v < 0.8) return;
      const rx = mx - o.pos.x, rz = mz - o.pos.z, along = rx * o.fwd.x + rz * o.fwd.z, lat = Math.abs(rx * o.fwd.z - rz * o.fwd.x);
      return along > -3 && lat < 6.5 && along / Math.max(o.v, 0.5) < 5.5;
    });
    if (cur.j) {
      const ps = this.ped(cur.j, cur.k);
      if (ps === 'walk') return false;
      if (ps === 'off') return !gap() && waited < 45;
      // red / flashing man: the law-abiding wait; a jaywalker (or someone who has waited far too long) goes on a gap
      if ((cur.jay && waited > 1.5) || waited > 80) { if (gap()) { if (!cur.viol) { cur.viol = true; this.stats.jaywalk++; bus.emit('traffic:jaywalk', { agentId: a.id, pos: a.pos.clone() }); } return false; } }
      cur.why = 'red man'; return true;
    }
    // no signal: look both ways
    if (!gap()) { cur.why = 'traffic'; return waited < 45; }
    return false;
  }
  /** Personality / mood → will this walker cross against the red man here? (decided once per crossing) */
  wouldJaywalk(a) {
    const age = a.age ?? 30; if (age < 12) return false;
    let p = 0.05;
    p *= { quiet: 0.3, social: 1.15, active: 1.6, foodie: 1.1, shopper: 0.9 }[a.personality?.id] ?? 1;
    if (age < 20) p *= 2.6; else if (age > 66) p *= 0.35;
    if (a.goal?.run) p += 0.28;                                // late / in a hurry
    const n = a.needs || {};
    if ((n.energy ?? 1) < 0.22) p += 0.07;                      // tired and grumpy
    if ((n.hunger ?? 0) > 0.82) p += 0.05;
    if (this.night) p *= 2;                                    // empty roads late at night
    this.walkSeq++; return this.rng() < Math.min(0.6, p);
  }
  /** A jaywalker reaching the far kerb near police (officer on foot or a patrol car) may get a word. */
  maybeWarn(a) {
    if (a.chatWith || this.rng() > 0.6) return;
    const P = this.transport?.services?.vehicles || [];
    const car = P.find((v) => v.type === 'patrol' && Math.hypot(v.pos.x - a.pos.x, v.pos.z - a.pos.z) < 40);
    const agents = globalThis.__lala?.agents?.agents || [];
    let cop = null;
    if (!car) for (const o of agents) { if (o === a || !o.view || o.chatWith) continue; if ((o.uniform?.u === 'police' || /police|officer/i.test(o.occupation?.id || '')) && Math.hypot(o.pos.x - a.pos.x, o.pos.z - a.pos.z) < 25) { cop = o; break; } }
    if (!car && !cop) return;
    this.stats.warnings++;
    const say = (who, text, dur) => { who._warnText = text; who.chatText = text; who._warnUntil = this.t + dur; this.warned.add(who); };
    if (cop) { say(cop, 'Please wait for the green light.', 3.2); cop.yaw = Math.atan2(a.pos.x - cop.pos.x, a.pos.z - cop.pos.z); }
    say(a, car ? 'Sorry, officer!' : 'Sorry…', 2.6);
    bus.emit('police:warning', { agentId: a.id, by: car ? car.id : cop.id, pos: a.pos.clone() });
  }
  /** Small public API: may a walker at `pos` cross toward `dir` right now? */
  canCross(pos, dir) {
    const j = this.junctionNear(pos.x, pos.z, 17); if (!j || !j.signal) return true;
    const k = j.armOf(pos.x, pos.z); return this.ped(j, k) === 'walk';
  }

  // ------------------------------------------------------------------ after the vehicle loop
  end(dt) {
    // clear expired warning bubbles (the officer is not necessarily walking, so walkerHold never sees him)
    for (const w of this.warned) if (this.t > (w._warnUntil || 0)) { if (w.chatText === w._warnText) w.chatText = null; w._warnUntil = 0; this.warned.delete(w); }
    if (this.props) this.props.update(this.t, this.night);
  }

  /** Debug / soak: who is standing still and why. */
  report(minStill = 30) {
    const out = [];
    for (const c of this.road || []) { const st = c._tc; if (st && st.still > minStill) out.push({ id: c.id || `loop-${c.uid}`, still: +st.still.toFixed(1), why: st.why, x: c.pos.x | 0, z: c.pos.z | 0, j: st.next?.j.id ?? st.inside?.j.id }); }
    return out;
  }
}
