import * as THREE from 'three';
import { RAIL, TRAM, TRAM_STOPS, TRAM2, TRAM2_STOPS, RING, STATION } from '../data/layout.js';
import { railPath, tramPath, tram2Path, tram3Path, LoopPath } from '../world/railPath.js';
import { skyPath, depotPath } from '../world/SkyLine.js';
import { SKY, TRAM3_STOPS } from '../data/layout.js';
import { tramModel } from '../world/procedural/TransportModels.js';
import { bus } from '../core/EventBus.js';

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
      if (this.timer <= 0) { this.state = 'run'; this.dwelling = false; bus.emit('train:depart', this); }
    } else {
      const d = this.distAhead();
      const vt = d < 140 ? Math.max(0.5, Math.sqrt(2 * 1.1 * d)) : RAIL.speed;
      this.v = vt < this.v ? Math.max(vt, this.v - 1.6 * dt) : Math.min(vt, RAIL.speed, this.v + 1.1 * dt);
      const step = this.v * dt;
      if (d <= step + 0.01 && d < 2) { this.s = this.stopS; this.v = 0; this.state = 'dwell'; this.timer = RAIL.dwell; this.dwelling = true; this.boarded = 0; this.alighted = 0; bus.emit('train:arrive', this); }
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
      if (d <= Math.max(step, 0.05) && d < 1.5 && hold > d) { this.s = st.s; this.v = 0; this.state = 'dwell'; this.timer = this.cfg.dwell; this.dwellingAt = st.id; this.stopId = st.id; bus.emit('tram:arrive', this); }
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
      if (d <= Math.max(step + 0.01, 0.35) && d < 2) { this.s += d * this.dir; this.v = 0; this.state = 'dwell'; this.timer = SKY.dwell; bus.emit('train:arrive', this); }
      else this.s += step * this.dir;
      this.s = wrapD(this.s, L);
    }
    this.cars.forEach((c, i) => placeCar(c, this.path, this.s - i * this.carLen * this.dir, this.lens[i], { offset: this.offset, dir: this.dir, flip: c.userData.flip }));
    this.pos = this.cars[0].position;
  }
  distanceTo(x, z) { return Math.min(...this.cars.map((c) => Math.hypot(c.position.x - x, c.position.z - z))); }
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
      if (d <= Math.max(step, 0.05) && hold >= d) { this.s = next.s; this.v = 0; this.state = 'dwell'; this.timer = 9; this.dwellingAt = next.id; bus.emit('tram:arrive', this); }
      else this.s += step * this.dir;
    }
    placeCar(this.mesh, this.path, this.s, 9.6, { y: this.deckY(this.s), dir: this.dir });
    this.pos = this.mesh.position; this.fwd = new THREE.Vector3(Math.sin(this.mesh.rotation.y), 0, Math.cos(this.mesh.rotation.y));
  }
}

class Car {
  constructor(world, scene, key, loop, s, dir) {
    this.loop = loop; this.s = s; this.dir = dir; this.v = 0; this.max = 7.5 + Math.random() * 2.5;
    this.mesh = inst(world, `vehicles/${key}`, 1.6); scene.add(this.mesh);
    this.lane = 2.5; // centre of the left-hand lane (keep left)
    this.xings = crossingsOn(world, loop, 2.5);
  }
  /** stop: distance the car centre may still travel before it must be stationary. */
  update(dt, stop) {
    const target = stop <= 0 ? 0 : Math.min(this.max, Math.sqrt(2 * 3.2 * stop));
    this.v = target < this.v ? Math.max(target, this.v - 7.5 * dt) : Math.min(target, this.v + 2.2 * dt);
    this.s = (this.s + this.dir * this.v * dt + this.loop.length) % this.loop.length;
    const p = this.loop.at(this.s), q = this.loop.at(this.s + this.dir);
    const dx = (q.x - p.x), dz = (q.z - p.z), l = Math.hypot(dx, dz) || 1;
    const lx = dz / l, lz = -dx / l;
    this.mesh.position.set(p.x + lx * this.lane, 0.02, p.z + lz * this.lane);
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
  }

  get trains() { return [this.train, ...(this.skyTrains || [])]; }
  get allTrains() { return [this.train, ...this.skyTrains]; }
  tramAt(stopId) { return this.trams.find((t) => t.dwellingAt === stopId) || null; }

  update(dt, { night, player, agents }) {
    this.train.update(dt, night);
    for (const t of this.skyTrains) t.update(dt);
    this.shunter.update(dt);
    for (const t of this.trams) {
      let blocked = false; // trams yield to road vehicles that are in their swept path
      const half = t.half ?? 6.6, fw = t.fwd; // mesh faces the direction of travel
      if (t.pos && fw) for (const c of this.cars) {
        if (!c.pos || c.fwd.dot(fw) < 0.5) continue; // trams have priority over oncoming/crossing traffic
        for (const k of [-2.2, 0, 2.2]) { // car body points vs the tram's swept zone ahead
          const rx = c.pos.x + c.fwd.x * k - t.pos.x, rz = c.pos.z + c.fwd.z * k - t.pos.z, along = rx * fw.x + rz * fw.z;
          if (along > half - 0.5 && along < half + 5 && Math.abs(rx * fw.z - rz * fw.x) < 2.3) { blocked = true; break; }
        }
        if (blocked) break;
      }
      t.update(dt, blocked);
    }
    for (const c of this.cars) {
      let stop = 1e9;
      if (c.pos) {
        for (const o of this.cars) {
          if (o === c || !o.pos) continue;
          const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z; const along = rx * c.fwd.x + rz * c.fwd.z;
          if (along > 0 && along < 40 && Math.abs(rx * c.fwd.z - rz * c.fwd.x) < 1.8 && o.fwd.dot(c.fwd) > 0.3) stop = Math.min(stop, along - 6.2);
        }
        const check = (p, gap, lat = 1.6, far = 12) => { const rx = p.x - c.pos.x, rz = p.z - c.pos.z; const along = rx * c.fwd.x + rz * c.fwd.z; if (along > 0 && along < far && Math.abs(rx * c.fwd.z - rz * c.fwd.x) < lat) stop = Math.min(stop, along - gap); };
        if (player) check(player, 3.6);
        for (const a of agents) if (a.view) check(a.pos, 3.6);
        // trams: test points along the whole body (12 m long), not just its centre
        for (const t of this.trams) if (t.pos && t.fwd) { const h = t.half ?? 6.6; for (const k of [-h, -h / 2, 0, h / 2, h]) check({ x: t.pos.x + t.fwd.x * k, z: t.pos.z + t.fwd.z * k }, 3.6, 2.4, 24); }
        // level crossings: stop before the barrier while it warns / is down (unless already committed)
        for (const { c: x, s } of c.xings) {
          if (!xingBusy(x)) continue;
          const dd = wrapD((s - c.s) * c.dir, c.loop.length);
          if (dd > 60) continue;
          const toStop = dd - gateDist(x, c.pos) - 3.0;
          if (toStop > -1.2) stop = Math.min(stop, Math.max(0, toStop));
        }
      }
      c.update(dt, stop);
    }
  }
}
