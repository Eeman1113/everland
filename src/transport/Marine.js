// =====================================================================================================
// Marine.js — sea traffic around the island.
//
// Every vessel class runs in its own lane: a closed loop at a constant offset from the waterline (offset
// curves of the coast never cross each other, so lanes never intersect and no lane ever touches the beach):
//    kayaks & rowing boats  small loops 20–36 m out at the hire piers      (paddle)
//    jet-ski / speedboats   74 / 82 / 90 m, weaving (clear of the jetties & the ferry berth)
//    sailboats              100 / 110 m, heeled to the breeze              (sail)
//    motor yacht            120 m                                          (power)
//    parasail tow boat      132 m, canopy + rider on a catenary tow rope
//    fishing boats          146 m, stop to work the nets now and then
//    ferry                  162 m round-island run, calls at the south jetty (berth inside the lanes)
//    cargo / container      188 / 207 m, slow, opposite directions (the camera can glide ~200 m out)
// The ferry's approach crosses the inner lanes: everyone keeps a look-out ahead and yields to bigger ships
// (and power gives way to sail). Boats ride the ocean shader's Gerstner swell (pitch, roll, heave).
// Off-screen boats keep sailing but skip transforms, wakes and animation.
// =====================================================================================================
import * as THREE from 'three';
import { SplinePath } from '../world/railPath.js';
import { shorePoint, SEA_LEVEL, coastDistance } from '../world/Coast.js';
import { waveY, waveSlope, waveAmp, FxPool, characterClone } from '../world/OceanKit.js';
import { frameAt } from '../world/Beach.js';
import { glowMat } from '../renderer/materials.js';
import { G } from '../renderer/shaderPatch.js';
import { bus } from '../core/EventBus.js';

const TAU = Math.PI * 2;
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Closed lane at `off` metres out from the waterline (optional slow weave). */
function lane(off, { wobble = 0, k = 9, ph = 0, dir = 1, n = 260 } = {}) {
  const pts = [];
  for (let i = 0; i < n; i++) { const t = i / n, o = off + wobble * Math.sin(t * TAU * k + ph) + wobble * 0.4 * Math.sin(t * TAU * (k * 2 + 3) + ph * 1.7); const p = shorePoint(t, o); pts.push([p.x, p.z]); }
  if (dir < 0) pts.reverse();
  return new SplinePath(pts, { closed: true, step: 2 });
}
/** Small closed loop in a local coast frame: [along, off] points. */
function localLoop(f, pts) { return new SplinePath(pts.map(([a, o]) => [f.x + f.tx * a + f.nx * o, f.z + f.tz * a + f.nz * o]), { closed: true, step: 0.5 }); }

// vessel classes. rot: model yaw so the bow faces +Z; draft: metres below the waterline; prio: right of way
const DEF = {
  cargoA: { key: 'ships/kenney_ship-cargo-a', draft: 2.6, len: 60, beam: 22, speed: 4.2, prio: 5, kind: 'ship', lights: [0, 18, -24] },
  cargoB: { key: 'ships/container_ship', scale: 0.85, draft: 4.2, len: 68, beam: 15, speed: 4.6, prio: 5, kind: 'ship', lights: [0, 22, -25] },
  ferry: { key: 'ships/kenney_ship-ocean-liner-small', draft: 2.9, len: 40, beam: 12.5, speed: 5.5, prio: 4, kind: 'ship', lights: [0, 20, 6] },
  fishing: { key: 'boats/kenney_boat-fishing-small', draft: 1.1, len: 8, beam: 3.7, speed: 3.2, prio: 2, kind: 'power', lights: [0, 5.2, -0.5] },
  sailA: { key: 'boats/kenney_boat-sail-a', draft: 0.75, len: 9, beam: 4.3, speed: 3.6, prio: 3, kind: 'sail', day: [6.5, 20] },
  sailB: { key: 'boats/kenney_boat-sail-b', draft: 0.75, len: 9, beam: 4.3, speed: 3.6, prio: 3, kind: 'sail', day: [6.5, 20] },
  sailW: { key: 'boats/sailboat_wooden', draft: 0.5, len: 7, beam: 2.9, speed: 3.6, prio: 3, kind: 'sail', day: [6.5, 20] },
  yacht: { key: 'ships/yacht', rot: -Math.PI / 2, draft: 1.0, len: 18, beam: 3.8, speed: 5.2, prio: 3, kind: 'power', lights: [0, 5.6, 2] },
  speedA: { key: 'boats/kenney_boat-speed-a', draft: 0.45, len: 6, beam: 3.2, speed: 11, prio: 1, kind: 'power', plane: 1, rider: 'drive', day: [8, 19] },
  speedJ: { key: 'boats/kenney_boat-speed-j', draft: 0.4, len: 7, beam: 2.9, speed: 12.5, prio: 1, kind: 'power', plane: 1, rider: 'drive', day: [8, 19] },
  jetski: { key: 'boats/kenney_boat-speed-e', scale: 0.48, draft: 0.22, len: 2.9, beam: 1.0, speed: 13.5, prio: 1, kind: 'power', plane: 1.4, rider: 'sit', riderAt: [0, 0.38, -0.25], day: [8.5, 18.5] },
  tow: { key: 'boats/kenney_boat-tow-a', draft: 0.8, len: 8, beam: 3.8, speed: 7, prio: 2, kind: 'power', plane: 0.5, rider: 'drive', riderAt: [0, 1.25, 0.6], day: [9, 18] },
  kayak: { key: 'boats/kayak', rot: Math.PI / 2, draft: 0.12, len: 4, beam: 1, speed: 1.3, prio: 0, kind: 'paddle', rider: 'sit', riderAt: [0, -0.14, 0.05], day: [7, 18.5] },
  row: { key: 'boats/kenney_boat-row-large', rot: Math.PI / 2, draft: 0.16, len: 3.8, beam: 2.4, speed: 1.1, prio: 0, kind: 'paddle', rider: 'sit', riderAt: [0, 0.02, 0], day: [7, 18.5] },
  rowS: { key: 'boats/kenney_boat-row-small', rot: Math.PI / 2, draft: 0.14, len: 3.2, beam: 2.3, speed: 1.0, prio: 0, kind: 'paddle', rider: 'sit', riderAt: [0, 0.02, 0], day: [7, 18.5] },
};

let LIGHTS;
function navLights() {
  return (LIGHTS ??= {
    white: glowMat('#fff6e0', 6, { base: '#f0f0f0' }), red: glowMat('#ff3a2a', 6, { base: '#802020' }), green: glowMat('#3aff6a', 6, { base: '#206030' }),
    geo: new THREE.SphereGeometry(1, 8, 6),
  });
}

class Boat {
  constructor(m, def, path, s0, { offset = 0, name = '', models = null } = {}) {
    this.m = m; this.def = def; this.path = path; this.s = s0; this.v = def.speed; this.offset = offset; this.name = name; this.id = m.boats.length;
    this.len = def.len; this.beam = def.beam; this.prio = def.prio; this.vmax = def.speed;
    this.g = new THREE.Group(); this.tilt = new THREE.Group(); this.g.add(this.tilt);
    const t = m.kit.part(def.key, { scale: def.scale ?? 1 });
    this.model = m.kit.mesh(t); this.model.rotation.y = def.rot || 0; this.model.position.y = -def.draft;
    this.tilt.add(this.model);
    if (def.lights) {
      const L = navLights(), [lx, ly, lz] = def.lights, sc = Math.max(0.12, def.len * 0.006);
      const add = (mat, x, y, z) => { const s = new THREE.Mesh(L.geo, mat); s.scale.setScalar(sc); s.position.set(x, y - def.draft, z); this.tilt.add(s); };
      add(L.white, lx, ly, lz); add(L.red, -def.beam * 0.45, ly * 0.45, def.len * 0.1); add(L.green, def.beam * 0.45, ly * 0.45, def.len * 0.1);
    }
    if (def.rider) {
      const c = characterClone(m.views, m.riderModel(), 2.3 * (def.kind === 'paddle' ? 0.95 : 1));
      if (c) { const [x, y, z] = def.riderAt || [0, 0.55, -def.len * 0.12]; c.root.position.set(x, y - def.draft + 0.0, z); c.play(def.rider); this.tilt.add(c.root); this.rider = c; }
    }
    this.heading = path.at(s0).angle; this.pos = new THREE.Vector3(); this.fwd = new THREE.Vector3();
    this.wakeAcc = 0; this.roll = 0; this.pitch = 0; this.phase = Math.random() * 10;
    this.place(0, true);
    m.scene.add(this.g); m.boats.push(this);
  }

  targetSpeed() { return this.vmax; }

  advance(dt) {
    const vt = Math.min(this.targetSpeed(), this.yieldV ?? 1e9);
    this.v += Math.max(-1.6 * dt * (this.def.kind === 'ship' ? 0.35 : 1), Math.min(0.9 * dt * (this.def.kind === 'ship' ? 0.3 : 1), vt - this.v));
    const step = Math.max(0, this.v) * dt;
    this.s = this.path.closed ? (this.s + step) % this.path.length : this.s + step;
    return step;
  }

  place(dt, force = false) {
    const p = this.path.at(this.s), q = this.path.at(this.s + Math.max(2, this.len * 0.4));
    const x = p.x - p.dz * this.offset, z = p.z + p.dx * this.offset;
    const want = Math.atan2(q.x - p.x, q.z - p.z);
    this.heading = force ? want : this.heading + wrapA(want - this.heading) * Math.min(1, dt * 1.8);
    this.pos.set(x, 0, z); this.fwd.set(Math.sin(this.heading), 0, Math.cos(this.heading));
  }

  /** Visual pose on the swell (only when on screen). */
  pose(dt, t) {
    const x = this.pos.x, z = this.pos.z, amp = waveAmp(x, z), size = Math.max(1, this.len / 8);
    // big hulls average the swell over their length (they ride through the short waves)
    let y, sx, sz;
    if (this.len > 14) {
      const fx = this.fwd.x * this.len * 0.35, fz = this.fwd.z * this.len * 0.35;
      const yb = waveY(x + fx, z + fz, t, amp), ys = waveY(x - fx, z - fz, t, amp), ym = waveY(x, z, t, amp);
      y = (yb + ys + ym * 2) / 4; this.pitch += ((ys - yb) / (this.len * 0.7) * 0.6 - this.pitch) * Math.min(1, dt * 2); sx = 0; sz = 0;
      this.roll += (Math.sin(t * 0.5 + this.phase) * 0.006 - this.roll) * Math.min(1, dt);
    } else {
      y = waveY(x, z, t, amp); const sl = waveSlope(x, z, t, amp); sx = sl.x; sz = sl.z;
      const along = sx * this.fwd.x + sz * this.fwd.z, across = sx * this.fwd.z - sz * this.fwd.x;
      const k = 1 / size;
      this.pitch += (Math.atan(along) * 0.8 * k - this.pitch) * Math.min(1, dt * 4);
      this.roll += (Math.atan(across) * 0.9 * k - this.roll) * Math.min(1, dt * 4);
    }
    const d = this.def, sp = this.v / Math.max(0.1, d.speed);
    let pitch = this.pitch, roll = this.roll, heave = y;
    if (d.plane) { pitch -= 0.07 * d.plane * sp; heave += 0.12 * d.plane * sp + Math.sin(t * 7 + this.phase) * 0.03 * sp * d.plane; }
    if (d.kind === 'sail') roll += (0.13 + 0.05 * G.uWind.value) * this.heelSide() + Math.sin(t * 0.7 + this.phase) * 0.02;
    if (d.kind === 'paddle') { roll += Math.sin(t * 2.2 + this.phase) * 0.04; heave += Math.sin(t * 2.2 + this.phase) * 0.015; }
    // turning: lean into the turn (power) / slight skid
    const turn = wrapA(this.path.at(this.s + 6).angle - this.path.at(this.s).angle);
    if (d.kind === 'power') roll -= turn * 0.5 * sp;
    this.g.position.set(this.pos.x, SEA_LEVEL + heave, this.pos.z);
    this.g.rotation.y = this.heading;
    this.tilt.rotation.set(pitch, 0, roll, 'YXZ');
  }

  /** Sailboats heel away from the breeze (prevailing wind from the north-east). */
  heelSide() { return Math.sign(this.fwd.x * 0.7 - this.fwd.z * 0.7) || 1; }

  wake(dt, step) {
    const d = this.def, W = this.m.wakes; if (!W) return;
    const fast = d.kind === 'power' && this.v > 4;
    const spacing = d.kind === 'paddle' ? 1.2 : d.kind === 'ship' ? 2.6 : fast ? 0.9 : 1.4;
    this.wakeAcc += step; if (this.wakeAcc < spacing || this.v < 0.3) return; this.wakeAcc = 0;
    const fx = this.fwd.x, fz = this.fwd.z, lx = fz, lz = -fx, half = this.len * 0.46, b = this.beam * 0.38;
    const sx = this.pos.x - fx * half, sz = this.pos.z - fz * half;
    const k = Math.min(1, this.v / 6), ship = d.kind === 'ship', life = ship ? 7 : d.kind === 'paddle' ? 1.8 : 2.6 + k * 1.2;
    // kelvin-ish V: two arms spreading sideways from the stern quarters, prop wash in the middle, bow wave
    for (const side of [-1, 1]) {
      const lat = this.v * (ship ? 0.1 : 0.22);
      W.spawn(sx + lx * b * side, 0, sz + lz * b * side, { vx: lx * side * lat - fx * 0.2, vz: lz * side * lat - fz * 0.2, life, s0: Math.max(0.9, this.beam * 0.3), s1: this.beam * (ship ? 0.9 : 1.1) + this.v * 0.18, a: d.kind === 'paddle' ? 0.25 : 0.38 + 0.12 * k, ride: true, drag: 0.35 });
    }
    if (d.kind !== 'paddle') W.spawn(sx - fx * 0.5, 0, sz - fz * 0.5, { vx: -fx * this.v * 0.12, vz: -fz * this.v * 0.12, life: life * 0.75, s0: Math.max(1.1, this.beam * 0.45), s1: Math.max(2.4, this.beam * 1.1), a: fast ? 0.62 : 0.38, ride: true });
    if (ship || fast) { const bx = this.pos.x + fx * half * 0.9, bz = this.pos.z + fz * half * 0.9; for (const side of [-1, 1]) W.spawn(bx + lx * b * 0.6 * side, 0, bz + lz * b * 0.6 * side, { vx: lx * side * this.v * 0.25, vz: lz * side * this.v * 0.25, life: 1.8, s0: this.beam * 0.22, s1: this.beam * 0.7, a: 0.45, ride: true }); }
  }

  update(dt, t, ctx) {
    const step = this.advance(dt);
    this.place(dt);
    const vis = Math.abs(this.pos.x - ctx.focus.x) + Math.abs(this.pos.z - ctx.focus.z) < ctx.radius * 1.3 + this.len;
    // leisure craft go home for the night (swapped out only while nobody is looking)
    const hrs = this.def.day; if (hrs && !vis) this.parked = ctx.hour < hrs[0] || ctx.hour > hrs[1];
    this.g.visible = vis && !this.parked;
    if (!vis) return;
    this.pose(dt, t);
    this.wake(dt, step);
    if (this.rider) this.rider.mixer.update(dt);
  }
}

/** The fishing boats stop now and then to work their nets (drifting, slowly turning). */
class FishingBoat extends Boat {
  constructor(...a) { super(...a); this.next = 40 + Math.random() * 80; this.stop = 0; }
  targetSpeed() { return this.stop > 0 ? 0 : this.vmax; }
  advance(dt) { if (this.stop > 0) this.stop -= dt; else if ((this.next -= dt) <= 0) { this.stop = 25 + Math.random() * 30; this.next = 60 + Math.random() * 90; } return super.advance(dt); }
}

/** Ferry: round-island run, calling at the south jetty (decelerates to an exact stop, dwells, departs). */
class Ferry extends Boat {
  constructor(m, def, path, berthS) { super(m, def, path, (berthS - 260 + path.length) % path.length, { name: 'ferry' }); this.berthS = berthS; this.state = 'run'; this.timer = 0; }
  dist() { return (((this.berthS - this.s) % this.path.length) + this.path.length) % this.path.length; }
  targetSpeed() { const d = this.dist(); return this.state === 'dwell' ? 0 : d < 160 ? Math.max(0.35, Math.sqrt(2 * 0.09 * d)) : this.vmax; }
  advance(dt) {
    if (this.state === 'dwell') {
      this.v = 0;
      if ((this.timer -= dt) <= 0) { this.state = 'run'; this.s = (this.berthS + 0.6) % this.path.length; bus.emit('ferry:depart', { terminalId: this.terminalId, pos: this.berthPos, boarded: this.boarding }); }
      return 0;
    }
    const d = this.dist(), step0 = this.v * dt;
    if (d < 120 && d <= step0 + 0.05) {
      this.s = this.berthS; this.v = 0; this.state = 'dwell'; this.timer = 45;
      // passengers: the people agent may spawn arriving visitors / board waiting citizens on these events
      this.alighting = 4 + Math.floor(Math.random() * 12); this.boarding = 3 + Math.floor(Math.random() * 10);
      bus.emit('ferry:arrive', { terminalId: this.terminalId, pos: this.berthPos, dwell: 45, alighting: this.alighting, boarding: this.boarding });
      return d;
    }
    return super.advance(dt);
  }
}

/** Parasail: tow boat with a ram-air canopy flying ~20 m up, a rider in a harness, a catenary tow rope. */
class Parasail {
  constructor(m, boat) {
    this.m = m; this.boat = boat;
    this.g = new THREE.Group(); m.scene.add(this.g);
    this.canopy = m.kit.mesh(m.kit.part('beach/parasail_canopy', { seat: 'keep', centre: false }), { cast: true });
    this.cg = new THREE.Group(); this.cg.add(this.canopy); this.g.add(this.cg);
    const c = characterClone(m.views, 'character-female-d', 2.2);
    if (c) { c.play('sit'); this.cg.add(c.root); c.root.position.set(0, -1.75, 0.05); this.rider = c; }
    // harness: two straps from the spreader bar to the rider's hips + a seat strap
    const strap = new THREE.MeshStandardMaterial({ color: '#1f2a36', roughness: 0.7 });
    for (const s of [-1, 1]) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.2, 0.04), strap); b.position.set(s * 0.22, -0.62, 0.02); b.rotation.z = s * 0.12; this.cg.add(b); }
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.38), strap); seat.position.set(0, -1.2, 0.02); this.cg.add(seat);
    this.N = 26; this.rope = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.N * 3), 3)), new THREE.LineBasicMaterial({ color: '#2c2a28' }));
    this.rope.frustumCulled = false; this.g.add(this.rope);
    this.sway = 0; this.cp = new THREE.Vector3(); this.tmp = new THREE.Vector3();
  }
  update(dt, t, ctx) {
    const b = this.boat; if (b.parked) { this.g.visible = false; return; }
    const vis = b.g.visible || Math.abs(this.cp.x - ctx.focus.x) + Math.abs(this.cp.z - ctx.focus.z) < ctx.radius * 1.3;
    this.g.visible = vis; if (!vis) { this.cp.set(b.pos.x, 0, b.pos.z); return; }
    const back = 34, p = b.path.at(b.s - back), q = b.path.at(b.s - back + 6), lift = Math.min(1, b.v / 5);
    const sway = Math.sin(t * 0.31) * 3.2 + Math.sin(t * 0.83 + 1) * 0.9;
    const hx = p.x - p.dz * sway, hz = p.z + p.dx * sway;
    const y = SEA_LEVEL + 1.6 + (17 + Math.sin(t * 0.47) * 1.4) * lift;
    this.cp.set(hx, y, hz);
    this.cg.position.copy(this.cp);
    this.cg.rotation.set(-0.18 * lift, Math.atan2(q.x - p.x, q.z - p.z), -Math.sin(t * 0.31 + 0.6) * 0.16, 'YXZ');
    if (this.rider) { this.rider.mixer.update(dt); this.rider.root.rotation.x = 0.18 * lift + Math.sin(t * 1.1) * 0.05; }
    // tow rope: from the tow tower to the spreader bar, sagging like a catenary
    b.tilt.updateWorldMatrix(true, false);
    const a = this.tmp.set(0, 4.25 - b.def.draft, -1.4).applyMatrix4(b.tilt.matrixWorld);
    const e = this.cp, arr = this.rope.geometry.attributes.position.array, sag = 2.6 + (1 - lift) * 4;
    for (let i = 0; i < this.N; i++) { const u = i / (this.N - 1); arr[i * 3] = a.x + (e.x - a.x) * u; arr[i * 3 + 1] = a.y + (e.y - 0.2 - a.y) * u - sag * 4 * u * (1 - u) * (0.4 + 0.6 * u); arr[i * 3 + 2] = a.z + (e.z - a.z) * u; }
    this.rope.geometry.attributes.position.needsUpdate = true;
  }
}

/** Bobbing buoys (swim-zone flags, channel markers) — one instanced draw per buoy part. */
class Buoys {
  constructor(m, list) {
    this.list = list; this.meshes = [];
    for (const [key, filter] of [['boats/kenney_buoy-flag', (b) => b.flag], ['boats/kenney_buoy', (b) => !b.flag]]) {
      const items = list.filter(filter); if (!items.length) continue;
      const t = m.kit.part(key, { seat: 'keep', centre: false });
      for (const p of t.parts) { const im = new THREE.InstancedMesh(p.geometry, p.material, items.length); im.castShadow = true; im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.scene.add(im); this.meshes.push({ im, items }); }
    }
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); this._v = new THREE.Vector3(); this._s = new THREE.Vector3(1, 1, 1);
  }
  update(dt, t, ctx) {
    for (const { im, items } of this.meshes) {
      let any = false;
      items.forEach((b, i) => {
        const vis = Math.abs(b.x - ctx.focus.x) + Math.abs(b.z - ctx.focus.z) < ctx.radius * 1.2; any ||= vis; if (!vis) return;
        const amp = b.amp ??= waveAmp(b.x, b.z), y = waveY(b.x, b.z, t, Math.max(0.35, amp));
        const sl = waveSlope(b.x, b.z, t, Math.max(0.35, amp));
        this._e.set(Math.atan(sl.z) * 1.6 + Math.sin(t * 1.3 + i) * 0.05, b.yaw, -Math.atan(sl.x) * 1.6, 'YXZ');
        this._m.compose(this._v.set(b.x, SEA_LEVEL + y - (b.flag ? 0.42 : 0.5), b.z), this._q.setFromEuler(this._e), this._s.setScalar(b.flag ? 0.72 : 1));
        im.setMatrixAt(i, this._m);
      });
      im.visible = any; if (any) im.instanceMatrix.needsUpdate = true;
    }
  }
}

export class Marine {
  constructor({ scene, kit, beach, views }) {
    Object.assign(this, { scene, kit, beach, views });
    this.boats = []; this.obstacles = []; this.t = 0; this.riderN = 0;
    this.wakes = new FxPool(scene, { max: 1100, mode: 'flat', opacity: 0.8, order: 2 });
    this.build();
  }
  riderModel() { const M = ['character-male-b', 'character-female-a', 'character-male-d', 'character-female-c', 'character-male-a', 'character-female-e', 'character-male-e', 'character-female-f']; return M[this.riderN++ % M.length]; }

  build() {
    const D = DEF, L = this.beach.layout;
    // big ships far out: opposite directions in separate lanes
    const cargoLane = lane(188, { wobble: 2, k: 3 }), contLane = lane(207, { wobble: 2, k: 2, dir: -1 });
    new Boat(this, D.cargoA, cargoLane, cargoLane.length * 0.08);
    new Boat(this, D.cargoB, contLane, contLane.length * 0.55);
    // ferry: round-island at 240 m with an approach to the south jetty's berth
    this.terminal = this.portBerth();
    this.ferry = this.ferryRoute(this.terminal || L.pier);
    // fishing boats
    const fish = lane(146, { wobble: 2.5, k: 5, ph: 1 });
    for (let i = 0; i < 3; i++) new FishingBoat(this, D.fishing, fish, fish.length * (i / 3 + 0.05));
    // parasail tow
    const tow = lane(132, { wobble: 2, k: 4, ph: 2 }), tb = new Boat(this, D.tow, tow, tow.length * 0.58, { name: 'parasail' });
    this.parasail = new Parasail(this, tb);
    // yacht & sailboats
    const yl = lane(120, { wobble: 2, k: 6, dir: -1 }); new Boat(this, D.yacht, yl, yl.length * 0.4, { name: 'yacht' });
    const s1 = lane(100, { wobble: 2.5, k: 7, ph: 0.5 }), s2 = lane(110, { wobble: 2, k: 5, ph: 3, dir: -1 });
    [D.sailA, D.sailB, D.sailW, D.sailA].forEach((d, i) => new Boat(this, d, s1, s1.length * (i / 4 + 0.03)));
    [D.sailB, D.sailW, D.sailA].forEach((d, i) => new Boat(this, d, s2, s2.length * (i / 3 + 0.2)));
    // speedboats & jet-ski zipping (fast lanes, weaving)
    const j = lane(74, { wobble: 2.5, k: 23 }), sA = lane(82, { wobble: 1.5, k: 11, ph: 1, dir: -1 }), sJ = lane(90, { wobble: 1.5, k: 13, ph: 2 });
    new Boat(this, D.jetski, j, j.length * 0.6, { name: 'jetski' }); new Boat(this, D.jetski, j, j.length * 0.1, { name: 'jetski' });
    new Boat(this, D.speedA, sA, sA.length * 0.62); new Boat(this, D.speedJ, sJ, sJ.length * 0.57); new Boat(this, D.speedA, sJ, sJ.length * 0.07);
    // kayaks & rowing boats near the hire piers and over the south reef
    const loops = [[0.152, [[-24, 22], [0, 20], [24, 23], [28, 32], [0, 35], [-28, 31]], ['row', 'kayak', 'rowS']], [0.656, [[-20, 21], [0, 19], [22, 22], [24, 32], [0, 34], [-24, 30]], ['kayak', 'kayak']], [0.284, [[-18, 22], [0, 21], [18, 23], [20, 32], [0, 33], [-20, 31]], ['kayak', 'row']]];
    for (const [t, pts, kinds] of loops) { const p = localLoop(frameAt(t), pts); kinds.forEach((k, i) => new Boat(this, D[k], p, p.length * (i / kinds.length))); }
    // moored boats at the east fishing jetty, an anchored yacht off the north beach
    this.moored = [];
    for (const [i, q] of (L.jetty?.moor || []).entries()) { const b = new Boat(this, i === 1 ? D.rowS : D.fishing, { at: () => ({ x: q.x, z: q.z, dx: L.jetty.f.nx, dz: L.jetty.f.nz, angle: L.jetty.f.yaw }), length: 1, closed: true }, 0); b.vmax = 0; b.v = 0; this.moored.push(b); }
    // buoys: swim-zone lines + markers off the boat-hire piers
    const buoys = [];
    for (const z of L.swim) for (let t = z.t0; t <= z.t1 + 1e-6; t += (z.t1 - z.t0) / 6) { const p = shorePoint(t, 24); buoys.push({ x: p.x, z: p.z, flag: true, yaw: Math.random() * 6 }); }
    // red channel markers inside the kayak areas' outer edge (clear of every lane, the ferry approach and swimmers)
    for (const t of [0.152, 0.284]) for (const k of [-1, 1]) { const f = frameAt(t); const x = f.x + f.tx * k * 30 + f.nx * 44, z = f.z + f.tz * k * 30 + f.nz * 44; buoys.push({ x, z, yaw: 0 }); }
    this.buoys = new Buoys(this, buoys.filter((b) => coastDistance(b.x, b.z) < -6));
  }

  /**
   * Ferry berth of the port facility (world.facilities, kind 'port', berths[{kind:'ferry'}]) if the foundation
   * placed one: returns a pier-like { t, off, berth, terminalId } in coast coordinates; else null (south jetty).
   */
  portBerth() {
    const W = this.beach?.world, F = W?.facilities; if (!F?.size) return null;
    for (const p of F.values()) {
      if (p.kind !== 'port' && p.kind !== 'ferryTerminal') continue;
      const b = (p.berths || []).find((q) => q.kind === 'ferry') || (p.kind === 'ferryTerminal' ? p.berths?.[0] : null); if (!b?.pos) continue;
      let best = null, be = 1e9;
      for (let i = 0; i < 4000; i++) { // coast parameter whose outward normal passes through the berth
        const t = i / 4000, q = shorePoint(t, 0), dx = b.pos.x - q.x, dz = b.pos.z - q.z, o = dx * q.nx + dz * q.nz, lat = Math.abs(dx * q.nz - dz * q.nx);
        if (o > 4 && lat + o * 0.02 < be) { be = lat + o * 0.02; best = { t, off: o }; }
      }
      if (!best || be >= 25) continue;
      // lie alongside the quay: the hull's axis follows the berth yaw (flipped to the clockwise run), held off the
      // quay wall by half the beam + fenders
      const q = shorePoint(best.t, 0), tx = -q.nz, tz = q.nx; let ux = Math.sin(b.rot || 0), uz = Math.cos(b.rot || 0);
      if (ux * tx + uz * tz < 0) { ux = -ux; uz = -uz; }
      const hold = 2.5; let bx = b.pos.x + q.nx * hold, bz = b.pos.z + q.nz * hold;
      if (p.quayEdge?.length === 2) { // keep the whole hull alongside the quay wall (not over the beach past its end)
        const [e0, e1] = p.quayEdge, a0 = (e0.x - bx) * ux + (e0.z - bz) * uz, a1 = (e1.x - bx) * ux + (e1.z - bz) * uz;
        const lo = Math.min(a0, a1) + DEF.ferry.len / 2 + 3, hi = Math.max(a0, a1) - DEF.ferry.len / 2 - 3;
        const sh = lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, 0)); bx += ux * sh; bz += uz * sh;
      }
      return { t: best.t, off: best.off + hold, u: [ux, uz], n: [q.nx, q.nz], berth: { x: bx, z: bz, yaw: Math.atan2(ux, uz) }, terminalId: p.id };
    }
    return null;
  }

  ferryRoute(pier) {
    if (!pier) return null;
    const pts = [], T = pier.t, ring = 162, o = Math.min(pier.off ?? 57.5, 140);
    const push = (t, off) => { const p = shorePoint(t, off); pts.push([p.x, p.z]); };
    // berth (heading clockwise = west along the south coast), out to the ring, round the island, back in from the east
    const k = (v) => Math.max(v, o + (v - 57.5) * 0.6);
    if (pier.u) { // port berth: straight run-in along the quay, then out to the ring
      const [ux, uz] = pier.u, [nx, nz] = pier.n, B = pier.berth, P = (a, n) => pts.push([B.x + ux * a + nx * n, B.z + uz * a + nz * n]);
      P(0, 0); P(35, 1.5); P(75, 12); push(T + 0.044, k(118)); push(T + 0.062, Math.max(150, o + 20));
      for (let t = T + 0.085; t < T + 1 - 0.07; t += 0.012) push(t, Math.max(ring, o + 30));
      push(T - 0.062, Math.max(150, o + 20)); push(T - 0.044, k(118)); P(-75, 12); P(-35, 1.5);
    } else {
      push(T, o); push(T + 0.014, k(62)); push(T + 0.028, k(82)); push(T + 0.044, k(118)); push(T + 0.062, Math.max(150, o + 20));
      for (let t = T + 0.085; t < T + 1 - 0.07; t += 0.012) push(t, Math.max(ring, o + 30));
      push(T - 0.062, Math.max(150, o + 20)); push(T - 0.044, k(118)); push(T - 0.028, k(82)); push(T - 0.014, k(62));
    }
    const path = new SplinePath(pts, { closed: true, step: 2 });
    const f = new Ferry(this, DEF.ferry, path, path.project(pier.berth.x, pier.berth.z));
    f.terminalId = pier.terminalId || 'south-jetty'; f.berthPos = { x: pier.berth.x, z: pier.berth.z };
    return f;
  }

  /** Look-out ahead: slow for anything in the corridor in front; lower priority yields in crossings. */
  avoid() {
    const B = this.boats;
    for (const a of B) a.yieldV = undefined;
    for (const a of B) {
      if (a.vmax <= 0) continue;
      for (const b of this.obstacles.length ? [...B, ...this.obstacles] : B) {
        if (a === b || b.parked) continue;
        const rx = b.pos.x - a.pos.x, rz = b.pos.z - a.pos.z, R = (a.len + b.len) / 2 + 8 + a.v * 4;
        if (Math.abs(rx) > R + 40 || Math.abs(rz) > R + 40) continue;
        const along = rx * a.fwd.x + rz * a.fwd.z, lat = Math.abs(rx * a.fwd.z - rz * a.fwd.x);
        const cr = Math.abs(a.fwd.x * b.fwd.z - a.fwd.z * b.fwd.x), dot = Math.abs(a.fwd.x * b.fwd.x + a.fwd.z * b.fwd.z);
        if (along <= 0 || along > R || lat > a.beam / 2 + cr * b.len / 2 + dot * b.beam / 2 + 2.5) continue;
        const same = a.fwd.x * b.fwd.x + a.fwd.z * b.fwd.z > 0.7;
        // a bigger ship crossing ahead of us, or anyone dead ahead going our way, or an equal we must defer to
        if (!same && (a.prio > b.prio || (a.prio === b.prio && a.id < b.id))) continue;
        const gap = along - (a.len + b.len) / 2 - 3;
        const v = gap <= 0 ? 0 : Math.min(a.vmax, Math.sqrt(2 * 0.6 * gap) * 0.8 + (same ? b.v * 0.8 : 0));
        a.yieldV = Math.min(a.yieldV ?? 1e9, v);
      }
    }
  }

  update(dt, ctx) {
    if (dt <= 0) return;
    const t = G.uTime.value;
    this.avoidT = (this.avoidT || 0) - dt; if (this.avoidT <= 0) { this.avoidT = 0.25; this.avoid(); }
    for (const b of this.boats) b.update(dt, t, ctx);
    this.parasail?.update(dt, t, ctx);
    this.buoys?.update(dt, t, ctx);
    this.wakes.update(dt, ctx.camera);
  }
}
