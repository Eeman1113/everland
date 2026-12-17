import * as THREE from 'three';
import { RAIL, TRAM, TRAM_STOPS, TRAM2, TRAM2_STOPS, RING, STATION } from '../data/layout.js';
import { railPath, tramPath, tram2Path, tram3Path, LoopPath } from '../world/railPath.js';
import { skyPath, depotPath } from '../world/SkyLine.js';
import { SKY, TRAM3_STOPS } from '../data/layout.js';
import { tramModel } from '../world/procedural/TransportModels.js';
import { bus } from '../core/EventBus.js';
import { RoadNetwork } from './RoadNetwork.js';
import { Services } from './Services.js';
import { TrafficControl } from './TrafficControl.js';
import { Enforcement } from './Enforcement.js';

// Vehicles run on predefined routes independently of the player.
// Speed profiles: accelerate → cruise → brake on a constant-deceleration curve to an exact stop → dwell.
// Rail vehicles sit on the rail heads (path.railY) and are steered by their two bogies, so bodies cut the
// chord on curves like real cars. Road traffic keeps left, follows, and waits at closed level crossings.

function inst(world, key, scale) {
  // Build a live (non-instanced) clone of a Kenney model for moving vehicles
  const t = world.inst.template(key, {});
  const g = new THREE.Group();
  for (const p of t.parts) { const m = new THREE.Mesh(p.geometry, p.material); m.castShadow = true; m.receiveShadow = true; g.add(m); }
  g.scale.setScalar(scale);
  return g;
}

/** Places a rail vehicle of body length len centred at arc length s, `offset` m left of the path, facing `dir`. */
function placeCar(m, path, s, len, { offset = 0, dir = 1, flip = false, y } = {}) {
  const b = len * 0.34, f = path.at(s + b * dir), r = path.at(s - b * dir);
  const fx = f.x + f.dz * offset, fz = f.z - f.dx * offset, rx = r.x + r.dz * offset, rz = r.z - r.dx * offset;
  const yy = y ?? (path.railY ? (path.railY(s + b) + path.railY(s - b)) / 2 : 0.04);
  m.position.set((fx + rx) / 2, yy, (fz + rz) / 2);
  m.rotation.y = Math.atan2(fx - rx, fz - rz) + (flip ? Math.PI : 0);
}
const wrapD = (d, L) => ((d % L) + L) % L;
// Late / night service (23:00–05:30): trains & trams keep running but dwell longer at stops (longer headways).
const SVC = { night: false };
const nightK = (k) => (SVC.night ? k : 1);

/** Level crossings that lie on a road/tram route: [{ c, s }] (s = arc length of the crossing on that route). */
function crossingsOn(world, path, tol = 3) {
  return (world.crossings || []).filter((c) => path.distanceTo(c.x, c.z) < tol).map((c) => ({ c, s: path.project(c.x, c.z) }));
}
const xingBusy = (c) => c.want || c.closed > 0.02;
/** Distance (along the road, from the crossing centre) of the barrier that faces a vehicle at pos. */
function gateDist(c, pos) {
  const a = Math.sign((pos.x - c.x) * c.r[0] + (pos.z - c.z) * c.r[1]) || 1;
  const g = c.gates?.find((q) => q.a === a); return g ? Math.abs(g.u) : 6;
}

/** Oriented footprint corners of a road vehicle displaced d metres along its direction of motion. */
function boxOf(v, d = 0, out = []) {
  const h = v.heading ?? v.mesh?.rotation.y ?? Math.atan2(v.fwd.x, v.fwd.z), s = Math.sin(h), c = Math.cos(h);
  const L = (v.size?.z ?? 4.4) / 2 - 0.1, W = (v.size?.x ?? 2.2) / 2 - 0.05, x = v.pos.x + v.fwd.x * d, z = v.pos.z + v.fwd.z * d;
  out.length = 0; for (const [a, b] of [[L, W], [L, -W], [-L, -W], [-L, W]]) out.push(x + s * a + c * b, z + c * a - s * b);
  return out;
}
/** Separating-axis test for two 4-corner boxes (flat [x0,z0,x1,z1,...]). */
function boxesOverlap(A, B) {
  for (const P of [A, B]) for (let e = 0; e < 2; e++) {
    const ax = P[2 + e * 2] - P[e * 2], az = P[3 + e * 2] - P[1 + e * 2];
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (let i = 0; i < 8; i += 2) { const d = A[i] * ax + A[i + 1] * az; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
    for (let i = 0; i < 8; i += 2) { const d = B[i] * ax + B[i + 1] * az; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
    if (a1 < b0 || b1 < a0) return false;
  }
  return true;
}
const _bA = [], _bB = [], _bC = [];

class Train {
  constructor(world, scene) {
    this.path = railPath();
    this.cars = [];
    const keys = ['trains/train-electric-city-a', 'trains/train-electric-city-c', 'trains/train-electric-city-a'];
    keys.forEach((k, i) => { const m = inst(world, k, 3.5); if (i === 2) m.userData.flip = true; scene.add(m); this.cars.push(m); });
    this.carLen = 9.8; this.lens = [8.4, 9.46, 8.4];
    this.stopS = this.path.project(STATION.x, RAIL.minZ); // arc-length of the station stop point (train centre)
    this.s = this.stopS - 40; this.v = RAIL.speed; this.state = 'run'; this.timer = 0; this.dwelling = false;
    this.headlight = new THREE.PointLight('#fff3d6', 0, 26, 1.6); scene.add(this.headlight);
  }

  distAhead() { return wrapD(this.stopS - this.s, this.path.length); }

  update(dt, night) {
    const L = this.path.length;
    if (this.state === 'dwell') {
      this.timer -= dt; this.dwelling = this.timer > 1.5;
      if (this.timer <= 0) { this.state = 'run'; this.dwelling = false; this.sinceDepart = 0; bus.emit('train:depart', this); }
    } else {
      const d = this.distAhead();
      const vt = d < 140 ? Math.max(0.5, Math.sqrt(2 * 1.1 * d)) : RAIL.speed;
      this.v = vt < this.v ? Math.max(vt, this.v - 1.6 * dt) : Math.min(vt, RAIL.speed, this.v + 1.1 * dt);
      const step = this.v * dt;
      // just departed: distAhead() is still ~0 at the platform, so don't re-dock until the train has actually left
      if (this.sinceDepart != null) { this.sinceDepart += step; if (this.sinceDepart > 5) this.sinceDepart = null; }
      if (this.sinceDepart == null && d <= step + 0.01 && d < 2) { this.s = this.stopS; this.v = 0; this.state = 'dwell'; this.timer = RAIL.dwell * nightK(2); this.dwelling = true; this.boarded = 0; this.alighted = 0; bus.emit('train:arrive', this); }
      else this.s = (this.s + step) % L;
    }
    this.cars.forEach((c, i) => placeCar(c, this.path, this.s + (1 - i) * this.carLen, this.lens[i], { flip: c.userData.flip }));
    const head = this.path.at(this.s + this.carLen * 1.6);
    this.headlight.position.set(head.x, 2.2, head.z); this.headlight.intensity = night * 40;
    this.pos = this.cars[1].position;
  }

  distanceTo(x, z) { return Math.min(...this.cars.map((c) => Math.hypot(c.position.x - x, c.position.z - z))); }
}

class Tram {
  constructor(world, scene, s0, livery, line = 1) {
    this.line = line; this.cfg = line === 1 ? TRAM : TRAM2;
    this.path = line === 1 ? tramPath() : tram2Path();
    this.mesh = tramModel(livery); scene.add(this.mesh);
    this.mesh.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.stops = (line === 1 ? TRAM_STOPS : TRAM2_STOPS).map((st) => ({ ...st, s: this.path.project(st.x, st.z) })).sort((a, b) => a.s - b.s);
    this.xings = crossingsOn(world, this.path);
    this.s = s0; this.v = this.cfg.speed; this.state = 'run'; this.timer = 0; this.dwellingAt = null; this.dir = 1;
  }

  dwellFor() { return this.cfg.dwell * nightK(3); }
  /** Real seconds until this tram stands at stop `id` (Infinity if it doesn't serve it). */
  eta(id) {
    if (this.dwellingAt === id) return 0;
    const st = this.stops.find((q) => q.id === id); if (!st) return Infinity;
    const L = this.path.length, d = wrapD(st.s - this.s, L);
    let n = 0; for (const o of this.stops) { const dd = wrapD(o.s - this.s, L); if (dd > 0.5 && dd < d - 0.5) n++; }
    return d / (this.cfg.speed * 0.8) + n * this.dwellFor() + (this.state === 'dwell' ? Math.max(0, this.timer) : 0);
  }

  nextStop() {
    let best = null, bd = 1e9;
    for (const st of this.stops) { const d = wrapD(st.s - this.s, this.path.length); if (d > 0.5 && d < bd) { bd = d; best = st; } }
    return [best, bd];
  }

  update(dt, blocked) {
    if (this.state === 'dwell') {
      this.timer -= dt; if (this.timer <= 0) { this.state = 'run'; this.dwellingAt = null; this.lastStop = this.stopId; bus.emit('tram:depart', this); }
    } else {
      const [st, d] = this.nextStop();
      let hold = 1e9;
      for (const { c, s } of this.xings) { const dd = wrapD(s - this.s, this.path.length) - gateDist(c, this.pos || c) - 7.0; if (xingBusy(c) && dd > -0.6 && dd < 40) hold = Math.min(hold, Math.max(0, dd)); }
      if (blocked) hold = 0;
      if (this.leader) hold = Math.min(hold, Math.max(0, wrapD(this.leader.s - this.s, this.path.length) - 16)); // keep headway
      const vt = Math.min(this.cfg.speed, d < 1e8 ? Math.max(0.5, Math.sqrt(2 * 1.1 * d)) : 1e9, hold < 1e8 ? Math.sqrt(2 * 1.3 * hold) : 1e9);
      this.v = vt < this.v ? Math.max(vt, this.v - 2.5 * dt) : Math.min(vt, this.v + 1.1 * dt);
      const step = Math.max(0, this.v) * dt;
      if (d <= Math.max(step, 0.05) && d < 1.5 && hold > d) { this.s = st.s; this.v = 0; this.state = 'dwell'; this.timer = this.dwellFor(); this.dwellingAt = st.id; this.stopId = st.id; bus.emit('tram:arrive', this); }
      else this.s = (this.s + Math.min(step, hold)) % this.path.length;
    }
    placeCar(this.mesh, this.path, this.s, 12.5, { y: 0.04 });
    this.pos = this.mesh.position; this.fwd = new THREE.Vector3(Math.sin(this.mesh.rotation.y), 0, Math.cos(this.mesh.rotation.y));
  }
}

/** Hana Line EMU. dir ±1; runs on the left-hand track for its direction of travel; stops centred on platforms. */
class SkyTrain {
  constructor(world, scene, stations, dir, s0, keys) {
    this.world = world; this.path = skyPath(); this.dir = dir; this.s = s0; this.v = 0; this.state = 'run'; this.timer = 0;
    this.offset = dir > 0 ? SKY.gauge : -SKY.gauge;
    this.cars = keys.map((k, i) => { const m = inst(world, k, 3.2); if (i === keys.length - 1) m.userData.flip = true; scene.add(m); return m; });
    this.lens = keys.map((k) => (k.includes('bullet') ? 8.96 : 8.64));
    this.carLen = 9.4;
    // lead-car stop point that centres the whole train on the station
    this.stops = stations.map((st) => wrapD(st.s + dir * this.carLen * (keys.length - 1) / 2, this.path.length));
  }
  ahead() { // distance to the next stop in travel direction
    const L = this.path.length; let best = 1e9;
    for (const st of this.stops) { const d = wrapD((st - this.s) * this.dir, L); if (d > 0.3 && d < best) best = d; }
    return best;
  }
  update(dt) {
    const L = this.path.length;
    if (this.state === 'dwell') { this.timer -= dt; if (this.timer <= 0) { this.state = 'run'; bus.emit('train:depart', this); } }
    else {
      const d = this.ahead();
      const vt = Math.min(SKY.speed, Math.max(0.6, Math.sqrt(2 * 1.0 * d)));
      this.v = vt < this.v ? Math.max(vt, this.v - 1.5 * dt) : Math.min(vt, this.v + 0.9 * dt);
      const step = this.v * dt;
      if (d <= Math.max(step + 0.01, 0.35) && d < 2) { this.s += d * this.dir; this.v = 0; this.state = 'dwell'; this.timer = SKY.dwell * nightK(2); bus.emit('train:arrive', this); }
      else this.s += step * this.dir;
      this.s = wrapD(this.s, L);
    }
    this.cars.forEach((c, i) => placeCar(c, this.path, this.s - i * this.carLen * this.dir, this.lens[i], { offset: this.offset, dir: this.dir, flip: c.userData.flip }));
    this.pos = this.cars[0].position;
  }
  distanceTo(x, z) { return Math.min(...this.cars.map((c) => Math.hypot(c.position.x - x, c.position.z - z))); }
  /** Real seconds until this train stands centred on the station at arc length stS (its own direction). */
  eta(stS) {
    const L = this.path.length;
    let tgt = this.stops[0], bd = 1e9; for (const q of this.stops) { const dd = Math.min(wrapD(q - stS, L), wrapD(stS - q, L)); if (dd < bd) { bd = dd; tgt = q; } }
    const d = wrapD((tgt - this.s) * this.dir, L);
    if (this.state === 'dwell' && (d < 0.5 || d > L - 0.5)) return 0;
    let n = 0; for (const q of this.stops) { const dd = wrapD((q - this.s) * this.dir, L); if (dd > 0.3 && dd < d - 0.3) n++; }
    return d / (SKY.speed * 0.8) + n * SKY.dwell * nightK(2) + (this.state === 'dwell' ? Math.max(0, this.timer) : 0);
  }
}

/** Shunting locomotive working the depot siding: shuttles between the turnout and the parked wagons. */
class Shunter {
  constructor(world, scene) {
    this.path = depotPath(); const L = this.path.length;
    this.loco = inst(world, 'trains/train-diesel-a', 3.0); scene.add(this.loco);
    this.parked = [inst(world, 'trains/train-carriage-box', 3.0), inst(world, 'trains/train-carriage-box', 3.0)];
    this.parked.forEach((m, i) => { placeCar(m, this.path, L - 5 - i * 8.2, 7.5); scene.add(m); });
    this.min = 32; this.max = L - 5 - 8.2 - 3.75 - 3.6 - 0.5; this.s = this.min; this.dir = 1; this.wait = 4; this.v = 0;
  }
  update(dt) {
    if (this.wait > 0) this.wait -= dt;
    else {
      const d = this.dir > 0 ? this.max - this.s : this.s - this.min;
      const vt = Math.min(2.4, Math.max(0.25, Math.sqrt(2 * 0.5 * Math.max(0, d))));
      this.v = vt < this.v ? vt : Math.min(vt, this.v + 0.5 * dt);
      const step = this.v * dt;
      if (d <= step) { this.s = this.dir > 0 ? this.max : this.min; this.dir *= -1; this.v = 0; this.wait = 7; }
      else this.s += step * this.dir;
    }
    placeCar(this.loco, this.path, this.s, 7.2);
  }
}

/** Tram line 3: shuttles along an open route, stopping at each stop, reversing at the termini, waiting at crossings. */
class ShuttleTram {
  constructor(world, scene, livery) {
    this.path = tram3Path(); this.mesh = tramModel(livery, 9.6); scene.add(this.mesh); this.half = 5.2; // short single car
    this.world = world;
    this.mesh.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.stops = TRAM3_STOPS.map((st) => ({ ...st, s: this.path.project(st.x, st.z) }));
    this.xings = crossingsOn(world, this.path);
    this.s = this.stops[0].s; this.dir = 1; this.v = 0; this.state = 'dwell'; this.timer = 6; this.dwellingAt = this.stops[0].id; this.line = 3;
  }
  dwellFor() { return 9 * nightK(3); }
  /** Real seconds until the shuttle stands at stop `id` (follows its reversals at the termini). */
  eta(id) {
    if (this.dwellingAt === id) return 0;
    const asc = [...this.stops].sort((a, b) => a.s - b.s);
    const order = this.dir > 0
      ? [...asc.filter((q) => q.s > this.s + 0.4), ...asc.slice(0, -1).reverse(), ...asc.slice(1)]
      : [...asc.filter((q) => q.s < this.s - 0.4).reverse(), ...asc.slice(1), ...asc.slice(0, -1).reverse()];
    let pos = this.s, t = this.state === 'dwell' ? Math.max(0, this.timer) : 0;
    for (const q of order) { t += Math.abs(q.s - pos) / 5; pos = q.s; if (q.id === id) return t; t += this.dwellFor(); }
    return Infinity;
  }
  deckY(s) { // rides up onto the river bridge deck with a short ramp
    const k = (q) => (this.world.ground.classAt(this.path.at(q).x, this.path.at(q).z) === 10 ? 0.27 : 0.04);
    return (k(s - 3) + k(s - 1.5) + k(s) + k(s + 1.5) + k(s + 3)) / 5;
  }
  update(dt, blocked) {
    if (this.state === 'dwell') {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.state = 'run'; this.dwellingAt = null; bus.emit('tram:depart', this);
        const first = Math.min(...this.stops.map((s) => s.s)), last = Math.max(...this.stops.map((s) => s.s));
        if (this.s >= last - 0.5) this.dir = -1; else if (this.s <= first + 0.5) this.dir = 1;
      }
    } else {
      let next = null, d = 1e9;
      for (const st of this.stops) { const dd = (st.s - this.s) * this.dir; if (dd > 0.4 && dd < d) { d = dd; next = st; } }
      if (!next) { this.dir *= -1; return; }
      let hold = blocked ? 0 : 1e9;
      for (const { c, s } of this.xings) { const dd = (s - this.s) * this.dir - gateDist(c, this.pos || c) - this.half - 0.5; if (xingBusy(c) && dd > -0.6 && dd < 40) hold = Math.min(hold, Math.max(0, dd)); }
      const vt = Math.min(6.5, Math.max(0.5, Math.sqrt(2 * 1.1 * d)), hold < 1e8 ? Math.sqrt(2 * 1.3 * hold) : 1e9);
      this.v = vt < this.v ? Math.max(vt, this.v - 2.5 * dt) : Math.min(vt, this.v + 1.1 * dt);
      const step = Math.min(Math.max(0, this.v) * dt, hold);
      if (d <= Math.max(step, 0.05) && hold >= d) { this.s = next.s; this.v = 0; this.state = 'dwell'; this.timer = this.dwellFor(); this.dwellingAt = next.id; bus.emit('tram:arrive', this); }
      else this.s += step * this.dir;
    }
    placeCar(this.mesh, this.path, this.s, 9.6, { y: this.deckY(this.s), dir: this.dir });
    this.pos = this.mesh.position; this.fwd = new THREE.Vector3(Math.sin(this.mesh.rotation.y), 0, Math.cos(this.mesh.rotation.y));
  }
}

let CAR_UID = 1;
class Car {
  constructor(world, scene, key, loop, s, dir) {
    this.uid = CAR_UID++; this.shift = 0; this.shiftGoal = 0; // shift: metres moved toward the centre line to pass a parked vehicle
    this.loop = loop; this.s = s; this.dir = dir; this.v = 0; this.max = 7.5 + Math.random() * 2.5;
    this.mesh = inst(world, `vehicles/${key}`, 1.6); scene.add(this.mesh);
    this.lane = 2.5; // centre of the left-hand lane (keep left)
    this.xings = crossingsOn(world, loop, 2.5);
  }
  /** stop: distance the car centre may still travel before it must be stationary. */
  update(dt, stop) {
    let target = stop <= 0 ? 0 : Math.min(this.max, this.vcap ?? 1e9, Math.sqrt(2 * 3.2 * stop));
    if (Math.abs(this.shift - this.shiftGoal) > 0.4) target = Math.min(target, 1.6);
    this.shift += Math.sign(this.shiftGoal - this.shift) * Math.min(Math.abs(this.shiftGoal - this.shift), 1.3 * dt);
    this.v = target < this.v ? Math.max(target, this.v - 7.5 * dt) : Math.min(target, this.v + 2.2 * dt);
    this.s = (this.s + this.dir * Math.min(this.v * dt, Math.max(0, stop)) + this.loop.length) % this.loop.length; // never past the stop point
    const p = this.loop.at(this.s), q = this.loop.at(this.s + this.dir);
    const dx = (q.x - p.x), dz = (q.z - p.z), l = Math.hypot(dx, dz) || 1;
    const lx = dz / l, lz = -dx / l;
    this.mesh.position.set(p.x + lx * (this.lane - this.shift), 0.02, p.z + lz * (this.lane - this.shift));
    this.mesh.rotation.y = Math.atan2(dx, dz);
    this.pos = this.mesh.position; this.fwd = new THREE.Vector3(dx / l, 0, dz / l);
  }
}

export class TransportManager {
  constructor(world, scene) {
    this.world = world;
    this.train = new Train(world, scene);
    const tp = tramPath();
    this.trams = [new Tram(world, scene, 0, 0), new Tram(world, scene, tp.length / 2, 1), new ShuttleTram(world, scene, 2)];
    this.trams[0].leader = this.trams[1]; this.trams[1].leader = this.trams[0];
    const st = world.sky.stations, sp = skyPath();
    this.skyTrains = [
      new SkyTrain(world, scene, st, 1, 0, ['trains/train-electric-bullet-a', 'trains/train-electric-city-c', 'trains/train-electric-bullet-a']),
      new SkyTrain(world, scene, st, -1, sp.length / 2, ['trains/train-electric-bullet-a', 'trains/train-electric-city-c', 'trains/train-electric-bullet-a']),
    ];
    this.shunter = new Shunter(world, scene);
    // cross-town loop: Higashi-dōri / Minami-dōri between the frontier avenues — crosses the main line at x=±106
    // and the Hana Line at x=±146 (cars queue at the barriers)
    this.carLoop = new LoopPath({ minX: -200, maxX: 200, minZ: -30, maxZ: 30, r: 7 });
    this.cars = [];
    const keys = ['taxi', 'sedan', 'delivery', 'van', 'hatchback-sports', 'suv', 'garbage-truck', 'taxi', 'sedan', 'van', 'police', 'suv', 'taxi', 'delivery'];
    keys.forEach((k, i) => this.cars.push(new Car(world, scene, k, this.carLoop, (i / keys.length) * this.carLoop.length + (i % 2) * 11, i % 2 ? 1 : -1)));
    this.ringLoop = new LoopPath(RING);
    ['truck', 'sedan', 'taxi', 'van', 'suv', 'delivery', 'police', 'sedan', 'taxi', 'garbage-truck'].forEach((k, i) => this.cars.push(new Car(world, scene, k, this.ringLoop, (i / 10) * this.ringLoop.length + 7, i % 2 ? 1 : -1)));
    // routed traffic: emergency services, police beats, refuse rounds, freight (no-op until facilities exist)
    try {
      this.roads = new RoadNetwork(world);
      this.services = new Services({ world, scene, network: this.roads, transport: this });
    } catch (e) { console.error('[services] disabled:', e); this.services = null; }
    // junction control, signals & traffic law (TrafficControl.js) · law-breakers, pursuits, accidents (Enforcement.js)
    try {
      if (this.roads) this.traffic = new TrafficControl({ world, scene, network: this.roads, transport: this });
      if (this.traffic) this.enforcement = new Enforcement({ world, scene, transport: this, traffic: this.traffic });
    } catch (e) { console.error('[traffic] disabled:', e); this.traffic = null; this.enforcement = null; }
  }

  get trains() { return [this.train, ...(this.skyTrains || [])]; }
  get allTrains() { return [this.train, ...this.skyTrains]; }
  tramAt(stopId) { return this.trams.find((t) => t.dwellingAt === stopId) || null; }
  /** Real seconds until any tram stands at tram stop `stopId` (Infinity: nothing serves it). */
  tramEta(stopId) { let b = Infinity; for (const t of this.trams) { const e = t.eta ? t.eta(stopId) : Infinity; if (e < b) b = e; } return b; }
  /** Real seconds until a Hana train running in `dir` stands at the station whose centre is at arc length stS. */
  skyEta(stS, dir) { let b = Infinity; for (const t of this.skyTrains) if (t.dir === dir) b = Math.min(b, t.eta(stS)); return b; }
  get nightService() { return SVC.night; }
  /** Real seconds until the main-line train next stands (doors open) at Everland Station. */
  trainEta() {
    const t = this.train, lap = t.path.length / (RAIL.speed * 0.9) + 8 + RAIL.dwell * nightK(2);
    if (t.state === 'dwell') return t.timer > 1.5 ? 0 : t.timer + lap;
    return t.distAhead() / (RAIL.speed * 0.85) + 3;
  }

  update(dt, { night, player, agents, hour, day, gameHours, focus, radius }) {
    if (hour != null) SVC.night = hour >= 23 || hour < 5.5;
    this.train.update(dt, night);
    for (const t of this.skyTrains) t.update(dt);
    this.shunter.update(dt);
    const sv = this.services;
    if (sv) { try { sv.update(dt, { hour, day, gameHours, focus, radius }); } catch (e) { console.error('[services]', e); this.services = null; } }
    const road = this.services ? this.cars.concat(this.services.vehicles, this.services.statics) : this.cars;
    for (const t of this.trams) {
      let blocked = false; // trams yield to road vehicles that are in their swept path
      const half = t.half ?? 6.6, fw = t.fwd; // mesh faces the direction of travel
      if (t.pos && fw) for (const c of road) {
        if (!c.pos || c.static || c.fwd.dot(fw) < 0.5) continue; // trams have priority over oncoming/crossing traffic
        for (const k of [-2.2, 0, 2.2]) { // car body points vs the tram's swept zone ahead
          const rx = c.pos.x + c.fwd.x * k - t.pos.x, rz = c.pos.z + c.fwd.z * k - t.pos.z, along = rx * fw.x + rz * fw.z;
          if (along > half - 0.5 && along < half + 5 && Math.abs(rx * fw.z - rz * fw.x) < 2.3) { blocked = true; break; }
        }
        if (blocked) break;
      }
      t.update(dt, blocked);
    }
    const len = (v) => v.size?.z ?? 4.4, wid = (v) => v.size?.x ?? 2.1, rank = (v) => (v.lights ? 2 : 1);
    const tc = this.traffic;
    if (tc) { try { tc.begin(dt, road, { hour, trams: this.trams }); } catch (e) { console.error('[traffic]', e); this.traffic = null; } }
    for (const c of road) {
      let stop = 1e9, onc = false;
      if (c.static || (c.service && c.state !== 'drive')) continue; // parked / waiting service vehicles stand still
      if (c.pos) {
        let oncoming = false, passing = c.passing || null, conflict = null;
        if (c.forceT > 0) c.forceT -= dt;
        for (const o of road) {
          if (o === c || !o.pos) continue;
          const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z;
          if (Math.abs(rx) > 46 || Math.abs(rz) > 46) continue;
          const along = rx * c.fwd.x + rz * c.fwd.z, latS = rx * c.fwd.z - rz * c.fwd.x; // latS > 0: o is to our left
          const dot = o.fwd.dot(c.fwd), gap = (len(c) + len(o)) / 2 + 1.6;
          if (dot > 0.3 && along > 0 && along < 40) { // same direction: follow — but a vehicle parked at the kerb can be passed
            const lat = Math.abs(latS + ((c.shiftGoal || 0) - (c.shift || 0))), thr = Math.max(1.8, (wid(c) + wid(o)) / 2 + 0.15);
            const pass = o.parked || (c.lights && o.yieldT > 0), passingIt = pass && (c.shiftGoal || 0) > 0 && lat > thr && (o.parked || Math.abs(latS) > thr - 0.9); // pulled over for an emergency vehicle: passable too
            if (!passingIt && Math.abs(latS) < thr) { stop = Math.min(stop, along - gap); if (pass && along < 16 && !passing) passing = o; }
            if (passingIt) continue;
          }
          if (dot < 0.9) { // not straight ahead in our lane: oncoming, crossing or mid-turn
            if (dot < -0.6) { // oncoming: stop for one that is passing in our lane; note traffic for our own pass
              if (!o.static && along > 0 && along < 50 && Math.abs(latS) < 7) oncoming = true;
              if (along > 0 && along < 30 && (o.shift || 0) > 1 && Math.abs(latS) < 3) stop = Math.min(stop, along - gap - 2);
            }
            if (!(c.service || o.service) || o.static) continue;
            const forced = c.forceT > 0 && o === c.jamWith; // gridlock breaker: only its body squarely ahead still stops us
            // crossing / turning traffic at junctions (right turns cut the oncoming lane): body points of o vs our path
            const moving = o.v > 0.3, s0 = stop;
            // already committed: our nose is in its lane — only hard limits apply, it has to wait for us to clear
            const fx = c.pos.x + c.fwd.x * len(c) / 2 - o.pos.x, fz = c.pos.z + c.fwd.z * len(c) / 2 - o.pos.z;
            const committed = Math.abs(fx * o.fwd.z - fz * o.fwd.x) < wid(o) / 2 + 0.8 && fx * o.fwd.x + fz * o.fwd.z > -len(o) / 2;
            // body points, then (if it is moving) where it will be over the next ~2 s, so we yield in time
            for (const k of forced ? [-1, 0, 1] : moving ? (o.v > 3 ? [-2, 0, 2.5, 5, 9, 13, o.v > 6 ? 18 : 0] : [-2, 0, 2.5, 5]) : [-2, 0, 2]) {
              const px = rx + o.fwd.x * k, pz = rz + o.fwd.z * k, a2 = px * c.fwd.x + pz * c.fwd.z, l2 = Math.abs(px * c.fwd.z - pz * c.fwd.x);
              if (a2 <= 0 || l2 > (forced ? 2.2 : 2.6)) continue;
              if (forced) { stop = Math.min(stop, Math.max(0, a2 - len(c) / 2 - 1.2)); continue; }
              if (a2 < 7 && k <= 2.5) stop = Math.min(stop, Math.max(0, a2 - len(c) / 2 - 1.9)); // physically in front of us (its half-width + margin)
              else if (!committed && a2 < 11 + c.v * 1.5 && (rank(o) > rank(c) || (rank(o) === rank(c) && o.uid < c.uid))) stop = Math.min(stop, a2 - 6.5);
            }
            if (stop < s0) conflict = o;
          }
        }
        c.conflictWith = conflict;
        // gridlock breaker: two vehicles holding each other at a junction — after a few seconds the one with the
        // lower id goes first
        // goes first: the one the other is NOT standing in front of (its centre is off to our side), else the lower id
        if (c.service && conflict && c.v < 0.05 && conflict.v < 0.05 && stop < 0.5) { // (loop traffic never forces its way)
          c.jamT = (c.jamWith === conflict ? c.jamT || 0 : 0) + dt; c.jamWith = conflict;
          const lat = (o) => { const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z; return Math.abs(rx * c.fwd.z - rz * c.fwd.x); };
          const back = (() => { const rx = c.pos.x - conflict.pos.x, rz = c.pos.z - conflict.pos.z; return Math.abs(rx * conflict.fwd.z - rz * conflict.fwd.x); })();
          const mine = lat(conflict) > 2.2 && back < lat(conflict) ? true : lat(conflict) <= 2.2 ? false : c.uid < conflict.uid;
          if (c.jamT > 5 && mine) { c.forceT = 4; c.jamT = 0; }
        }
        else if (!(c.forceT > 0)) c.jamT = 0;
        // overtaking a parked service vehicle: swing out when the oncoming lane is clear, back in once past it
        if (passing) {
          const rx = passing.pos.x - c.pos.x, rz = passing.pos.z - c.pos.z, along = rx * c.fwd.x + rz * c.fwd.z;
          if (!(passing.parked || passing.yieldT > 0) || along < -(len(c) + len(passing)) / 2 - 1.5 || along > 20) { c.passing = null; c.shiftGoal = 0; }
          else if ((c.shiftGoal || 0) === 0 && (!oncoming || (c.lights && passing.yieldT > 0)) && c.v < (c.lights ? 4.5 : 3.5)) { c.passing = passing; c.shiftGoal = 3.0; }
          else if (c.shiftGoal > 0) c.passing = passing;
        } else if (c.shiftGoal) c.shiftGoal = 0;
        // obstacles (people, trams): routed vehicles test them against the curve they will actually drive
        const R = c.route, i0 = R ? R.idxAt(c.s) : 0;
        const check = R ? (p, gap, lat = 1.6, far = 12) => {
          if (Math.abs(p.x - c.pos.x) > far + 3 || Math.abs(p.z - c.pos.z) > far + 3) return;
          const n = Math.min(R.n - 1, i0 + Math.ceil(far / R.ds)), l2 = lat * lat;
          for (let i = i0 + 1; i <= n; i += 2) { const dx = R.x[i] - p.x, dz = R.z[i] - p.z; if (dx * dx + dz * dz < l2) { stop = Math.min(stop, (i - i0) * R.ds - gap); return; } }
        } : (p, gap, lat = 1.6, far = 12) => { const rx = p.x - c.pos.x, rz = p.z - c.pos.z; const along = rx * c.fwd.x + rz * c.fwd.z; if (along > 0 && along < far && Math.abs(rx * c.fwd.z - rz * c.fwd.x) < lat) stop = Math.min(stop, along - gap); };
        if (player) check(player, 3.6);
        // people: walkers anywhere near our path; someone standing still only if actually in the vehicle's way
        // (staff / officers posted on the kerb line must not hold traffic forever)
        const hw = wid(c) / 2;
        for (const a of agents) if (a.view) check(a.pos, 3.6, a.state === 'activity' ? hw + 0.05 : Math.max(1.45, hw + 0.35));
        // trams: test points along the whole body (12 m long), not just its centre
        for (const t of this.trams) if (t.pos && t.fwd) { const h = t.half ?? 6.6; for (const k of [-h, -h / 2, 0, h / 2, h]) check({ x: t.pos.x + t.fwd.x * k, z: t.pos.z + t.fwd.z * k }, 3.6, 2.4, 24); }
        onc = oncoming;
      }
      // last line of defence against clipping: never move into another vehicle's footprint (service traffic pairs)
      if (c.pos && stop > 0) {
        const look = 0.7 + c.v * 0.35;
        for (const o of road) {
          if (o === c || !o.pos || !(c.service || o.service)) continue;
          if (Math.abs(o.pos.x - c.pos.x) > 9 || Math.abs(o.pos.z - c.pos.z) > 9) continue;
          if (boxesOverlap(boxOf(c, look, _bA), boxOf(o, 0, _bB)) && !boxesOverlap(boxOf(c, 0, _bC), _bB)) { stop = 0; c.guardWith = o; break; }
        }
      }
      // nose to nose with a vehicle that cannot move either: a service vehicle backs up a few metres to let it by
      const blocker = c.guardWith || c.conflictWith;
      if (c.service && stop <= 0.05 && blocker && c.v < 0.05 && blocker.v < 0.05) {
        if ((c.guardT = (c.guardT || 0) + dt) > 6 && c.s > 4 && !c.route?.reverse) {
          boxOf(c, -3.4, _bA); // room behind?
          if (!road.some((o) => o !== c && o.pos && Math.abs(o.pos.x - c.pos.x) < 10 && Math.abs(o.pos.z - c.pos.z) < 10 && boxesOverlap(_bA, boxOf(o, 0, _bB)))) c.backT = 2.4;
          c.guardT = 0;
        }
      } else c.guardT = 0;
      if (stop > 0) c.guardWith = null;
      // level crossings: stop before the barrier while it warns / is down (unless already committed)
      if (c.route) {
        for (const { c: x, s } of c.route.xings) {
          if (!xingBusy(x)) continue;
          const dd = s - c.s; if (dd > 60 || dd < -12) continue;
          const toStop = dd - gateDist(x, c.pos) - 3.0;
          if (toStop > -1.2) stop = Math.min(stop, Math.max(0, toStop));
        }
      } else if (c.pos) {
        for (const { c: x, s } of c.xings) {
          if (!xingBusy(x)) continue;
          const dd = wrapD((s - c.s) * c.dir, c.loop.length);
          if (dd > 60) continue;
          const toStop = dd - gateDist(x, c.pos) - 3.0;
          if (toStop > -1.2) stop = Math.min(stop, Math.max(0, toStop));
        }
      }
      if (this.traffic) stop = this.traffic.rules(c, dt, stop, onc); // signals, give way, don't block the box, speed limits
      c.update(dt, stop);
    }
    if (this.enforcement) this.enforcement.update(dt, { gameHours });
    if (this.traffic) this.traffic.end(dt);
    if (this.services) this.services.sync(performance.now() / 1000);
  }
}
