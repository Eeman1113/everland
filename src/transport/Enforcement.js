// =====================================================================================================
// Enforcement.js — the human side of traffic: reckless drivers, police pursuits & arrests, accidents.
//
//   Reckless   a small seeded share of the loop traffic drives badly: faster than the limit, runs late ambers and
//              sometimes reds (TrafficControl applies it; this module just hands out the trait).
//   Police     traffic:violation (red light / speeding) seen by a free patrol car within sight → lights on, pursuit:
//              the car re-routes onto the offender every couple of seconds; the offender may floor it briefly,
//              then pulls over at the kerb clear of junctions; the patrol stops behind, the officer has a word →
//              police:ticket (speeding: driver continues, chastened) or police:arrest (red light / fleeing: the car
//              is taken away by the tow truck, or removed if none). Events police:pursuit / police:pullover /
//              police:arrest / police:ticket; a subtle toast when the camera is nearby.
//   Accidents  mostly from violations: a red-light runner meeting crossing traffic (traffic:nearMiss) or a
//              reckless driver rear-ending a slowing car. Wrecks stop at the kerb with hazard blinkers, debris and
//              a smoke puff; incident:new medical + police go to Services (ambulance takes the injured to hospital,
//              patrol secures the scene); afterwards the at-fault wreck is towed (municipal tow truck) or cleared,
//              the other car drives on. traffic:accident / traffic:cleared.
//   Budget     game-hour cool-downs keep it a small town: a chase or a crash every few game hours, never constant.
// =====================================================================================================
import * as THREE from 'three';
import { bus } from '../core/EventBus.js';
import { KERB } from './RoadNetwork.js';
import { boxOf, boxesOverlap } from './TransportManager.js';

const game = () => globalThis.__lala;
function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const lenOf = (v) => v.size?.z ?? 4.4;
const RECKLESS_SHARE = 0.13;
const PURSUIT_GAP = 1.6, ACCIDENT_GAP = 2.6; // game hours between events (minimum)
const RESPOND_NEAR = 80, RESPOND_FAR = 130; // m: patrol in sight of the offence / furthest response after a quiet spell

export class Enforcement {
  constructor({ world, scene, transport, traffic }) {
    this.world = world; this.scene = scene; this.T = transport; this.tc = traffic;
    this.rng = mulberry(4242); this.hours = 0; this.lastPursuit = -1.2; this.lastAccident = -1.5; this.t = 0;
    this.pursuit = null; this.accidents = []; this.tows = []; this.gone = []; this.log = [];
    this.stats = { pursuits: 0, arrests: 0, tickets: 0, accidents: 0, towed: 0, cleared: 0 };
    for (const c of transport.cars) this.assignTrait(c);
    bus.on('traffic:violation', (e) => this.onViolation(e));
    bus.on('traffic:nearMiss', (e) => this.onNearMiss(e));
    // hazard blinkers / debris / smoke
    const amber = new THREE.MeshBasicMaterial({ color: '#ffae1a', toneMapped: false });
    this.haz = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 0.14, 0.12), amber, 32); this.haz.count = 0; this.haz.frustumCulled = false; this.hazMat = amber; scene.add(this.haz);
    this.debris = new THREE.InstancedMesh(new THREE.BoxGeometry(0.32, 0.06, 0.22), new THREE.MeshStandardMaterial({ color: '#3a3d42', roughness: 0.7, metalness: 0.4 }), 48); this.debris.count = 0; this.debris.frustumCulled = false; scene.add(this.debris);
    this.smokeTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 2, 32, 32, 30); gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); })();
    this.puffs = [];
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.up = new THREE.Vector3(0, 1, 0);
  }

  assignTrait(c) {
    c.reckless = this.rng() < RECKLESS_SHARE;
    if (c.baseMax == null) c.baseMax = c.max;
    c.max = c.reckless ? c.baseMax * 1.5 : c.baseMax;
  }
  get svc() { return this.T.services; }
  note(s) { const h = game()?.dayNight?.hour ?? 0; this.log.push(`[${h.toFixed(2)}] ${s}`); if (this.log.length > 60) this.log.shift(); }
  toast(msg, pos) {
    const g = game(); if (!g?.ui?.toast) return;
    const f = g.camera?.target; if (pos && f && Math.hypot(pos.x - f.x, pos.z - f.z) > 260) return; // only news from where you are looking
    g.ui.toast(msg, 4);
  }
  busyCar(c) { return c.static || c._pull || c.crash || c.chased; }

  // ------------------------------------------------------------------ police
  onViolation(e) {
    const c = e.vehicle; if (!c || c.service || this.busyCar(c) || this.pursuit) return;
    if (this.hours - this.lastPursuit < PURSUIT_GAP) return;
    // a long quiet spell makes a free patrol more willing to respond, but only from where it could plausibly have
    // seen the offence or catch up with it: never a chase across town
    const overdue = this.hours - this.lastPursuit > 5;
    const free = (this.svc?.vehicles || []).filter((v) => v.type === 'patrol' && !v.busy && (v.state === 'drive' || v.state === 'park' || v.state === 'wait'));
    let best = null, bd = overdue ? RESPOND_FAR : RESPOND_NEAR;
    for (const v of free) { const d = Math.hypot(v.pos.x - c.pos.x, v.pos.z - c.pos.z); if (d < bd) { bd = d; best = v; } }
    if (!best) return;
    if (overdue && bd > RESPOND_NEAR) { // farther out: the drive along the streets must be short as well
      const from = best.at?.kind === 'bay' ? { ...best.at.bay.rp, dir: 0 } : best.roadPoint(), to = this.rpAt(c.pos.x, c.pos.z, c.fwd);
      if (!from || !to || this.svc.net.cost(from, to) > RESPOND_FAR * 1.5) return;
    }
    if (!overdue && this.rng() > 0.75) return;
    this.startPursuit(best, c, e.kind, e.road);
  }
  startPursuit(v, c, kind, road) {
    this.lastPursuit = this.hours; this.stats.pursuits++;
    const p = this.pursuit = { v, c, kind, road, t: 0, phase: 'chase', reT: 0, fled: false, close: 0 };
    v.busy = { kind: 'pursuit' }; v.lights = true; c.chased = true; this.svc.task(v, 'pursuit');
    bus.emit('police:pursuit', { unit: v.id, offender: c.uid, kind, road, pos: c.pos.clone() });
    this.note(`pursuit ${v.id} → car ${c.uid} (${kind}, ${road})`);
    this.toast(kind === 'speeding' ? `A patrol car gives chase to a speeding driver on ${road}.` : `A patrol car goes after a driver who ran a red light on ${road}.`, c.pos);
    this.chaseLeg(p, 'chase');
  }
  /** Road point near world (x,z) on the edge we are heading along, travelled in that direction. */
  rpAt(x, z, fwd) {
    const N = this.svc.net, rp = N.nearest(x, z, { heading: fwd, maxD: 20 }); if (!rp) return null;
    const d = fwd.x * rp.edge.dx + fwd.z * rp.edge.dz; return { ...rp, dir: Math.abs(d) > 0.5 ? Math.sign(d) : 0 };
  }
  chaseLeg(p, mode) {
    const { v, c } = p, S = this.svc;
    let to;
    if (mode === 'chase') { const lead = Math.min(25, 6 + c.v * 1.5); to = () => { const r = this.rpAt(c.pos.x + c.fwd.x * lead, c.pos.z + c.fwd.z * lead, c.fwd); return r ? { rp: r, kerb: 0 } : null; }; }
    else { to = () => { const r = this.rpAt(c.pos.x - c.fwd.x * (lenOf(c) / 2 + 4.6), c.pos.z - c.fwd.z * (lenOf(c) / 2 + 4.6), c.fwd); return r ? { rp: r, kerb: KERB } : null; }; }
    // already standing right behind the stopped car (it pulled over just ahead of us): stop here — a route to a
    // point a few metres behind the patrol would be a lap round the block it can never start (it won't pass the car)
    const rx = c.pos.x - v.pos.x, rz = c.pos.z - v.pos.z, al = rx * v.fwd.x + rz * v.fwd.z, lt = Math.abs(rx * v.fwd.z - rz * v.fwd.x);
    const behind = mode !== 'chase' && v.fwd.x * c.fwd.x + v.fwd.z * c.fwd.z > 0.7 && al > 0 && al < (lenOf(c) + lenOf(v)) / 2 + 9 && lt < 3.2;
    const steps = behind ? [] : [...S.legsTo(to, { vmax: 12 })];
    if (mode === 'chase') steps.push({ call: () => { if (this.pursuit === p && p.phase !== 'stop') this.chaseLeg(p, 'chase'); } });
    else steps.push({ call: (q) => { q.lights = true; this.svc.task(q, 'trafficStop'); } }, { wait: 9 }, { call: () => this.conclude(p) });
    v.run(steps); p.reT = 2.2;
    if (v.route && v.state === 'drive') v.s = Math.min(8, v.route.project(v.pos.x, v.pos.z)); // re-route without a jump
  }
  updatePursuit(dt) {
    const p = this.pursuit; if (!p) return;
    const { v, c } = p; p.t += dt;
    const d = Math.hypot(v.pos.x - c.pos.x, v.pos.z - c.pos.z);
    if (p.phase === 'chase') {
      if (!p.fled && d < 45) { p.fled = true; if (this.rng() < 0.55) c.fleeT = 5 + this.rng() * 6; } // floors it for a moment
      if (d < 22) p.close += dt;
      if (!(c.fleeT > 0) && (p.close > 2.5 || p.t > 50)) { // gives up: pull over at the kerb clear of junctions
        const u = this.tc.kerbSpot(c, Math.max(8, (c.v * c.v) / 4 + 4));
        if (u != null) { c._pull = { u }; c.fleeT = 0; p.phase = 'pullover'; this.note(`car ${c.uid} pulling over`); }
      }
      if ((p.reT -= dt) <= 0 && (v.state === 'drive' || v.state === 'park') && !this.tc.junctionNear(v.pos.x, v.pos.z, 9)) this.chaseLeg(p, 'chase');
      if (p.t > 150) return this.endPursuit(p, 'lost');
    } else if (p.phase === 'pullover') {
      if (c._pull?.done) { c.parked = true; p.phase = 'stop'; bus.emit('police:pullover', { unit: v.id, offender: c.uid, pos: c.pos.clone(), road: this.tc.roadAt(c.pos.x, c.pos.z) }); this.chaseLeg(p, 'stop'); }
      else if ((p.reT -= dt) <= 0 && (v.state === 'drive' || v.state === 'park') && !this.tc.junctionNear(v.pos.x, v.pos.z, 9)) this.chaseLeg(p, 'chase');
      if (p.t > 170) return this.endPursuit(p, 'lost');
    } else if (p.t > 240) this.endPursuit(p, 'timeout');
  }
  conclude(p) {
    const { v, c } = p, road = this.tc.roadAt(c.pos.x, c.pos.z);
    const arrest = p.kind !== 'speeding' || c.fleeT != null && p.fled && this.rng() < 0.5;
    if (arrest) {
      this.stats.arrests++;
      bus.emit('police:arrest', { unit: v.id, offender: c.uid, kind: p.kind, pos: c.pos.clone(), road, station: this.world.pois?.policeStation?.[0]?.id ?? null });
      this.note(`arrest: car ${c.uid} on ${road}`); this.toast(`Police arrest a driver on ${road} — the car will be towed.`, c.pos);
      this.removeLater(c, 'arrest');
      v.lights = false; v.run([...this.svc.homeLegs(v), { wait: 30 }, { call: (q) => { q.busy = null; q.idleT = 0; } }]);
    } else {
      this.stats.tickets++;
      bus.emit('police:ticket', { unit: v.id, offender: c.uid, kind: p.kind, pos: c.pos.clone(), road });
      this.note(`ticket: car ${c.uid} on ${road}`); this.toast(`Police pull over a speeding driver on ${road}.`, c.pos);
      c._pull = null; c.parked = false; c.chased = false; c.reckless = false; c.max = c.baseMax; c.reformT = 600;
      v.lights = false; v.busy = null; v.idleT = 0; this.svc.patrol(v);
    }
    this.pursuit = null;
  }
  endPursuit(p, why) {
    const { v, c } = p; this.note(`pursuit ${why}`);
    c._pull = null; c.parked = false; c.chased = false; c.fleeT = 0;
    v.lights = false; v.busy = null; v.idleT = 0; this.svc.patrol(v);
    this.pursuit = null;
  }

  // ------------------------------------------------------------------ accidents
  onNearMiss({ a, b, pos }) {
    if (this.hours - this.lastAccident < ACCIDENT_GAP || this.accidents.length >= 2) return;
    if (!this.crashable(a) || !this.crashable(b) || this.nearRails(pos, 22)) return;
    if (this.rng() > 0.55) return;
    this.crash(a, b, pos, 'red light');
  }
  nearRails(p, r = 15) { for (const x of this.world.crossings || []) if (Math.abs(x.x - p.x) < r && Math.abs(x.z - p.z) < r) return true; return false; }
  crashable(v) { return v && v.pos && !v.static && !this.busyCar(v) && !(v.emergency) && (!v.service || (v.state === 'drive' && v.type !== 'tow')) && v !== this.pursuit?.c; }
  /** Periodic check: a reckless driver closing fast on a slowing car mid-block may rear-end it. */
  rearEnds(dt) {
    if ((this.reT = (this.reT || 0) - dt) > 0) return; this.reT = 0.5;
    const since = this.hours - this.lastAccident; if (since < ACCIDENT_GAP || this.accidents.length >= 2) return;
    const p = since > 6 ? 0.5 : 0.1;
    for (const c of this.T.cars) {
      if (!(c.reckless || since > 8) || c.v < 3 || !this.crashable(c) || !c._tc) continue; // long quiet spell: a distracted driver will do
      const st = c._tc; if (st.inside) continue;
      for (const o of this.T.cars) {
        if (o === c || o.loop !== c.loop || o.dir !== c.dir || !this.crashable(o) || o.v > c.v - 1.5) continue;
        const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z, along = rx * c.fwd.x + rz * c.fwd.z;
        if (along < 0 || along > (lenOf(c) + lenOf(o)) / 2 + 6.5 || Math.abs(rx * c.fwd.z - rz * c.fwd.x) > 1.5) continue;
        if (o._tc?.inside || Math.abs(rx * c.fwd.z - rz * c.fwd.x) > 1.2) continue;
        if ((o._tc?.dF ?? 99) < 7 && !(o.v < 0.5 && o._tc?.why === 'red')) continue; // at a stop line only when it is waiting at the red
        if (this.nearRails(c.pos) || this.nearRails(o.pos)) continue; // never on / beside a level crossing
        if (this.rng() < p) { this.crash(c, o, new THREE.Vector3(c.pos.x + c.fwd.x * lenOf(c) / 2, 0, c.pos.z + c.fwd.z * lenOf(c) / 2), 'rear-end'); return; }
      }
    }
  }
  crash(a, b, pos, cause) {
    this.lastAccident = this.hours; this.stats.accidents++;
    const road = this.tc.roadAt(pos.x, pos.z);
    const acc = { a, b, pos: pos.clone(), cause, road, t: 0, state: 'scene', inc: [], wrecks: [] };
    for (const v of [a, b]) {
      v.crash = acc;
      // coast clear of any junction to the kerb (red-light crashes happen in the box)
      const u = cause === 'rear-end' ? this.tc.uOf(v) + Math.min(1.2, v.v * 0.15) : this.tc.kerbSpot(v, 6);
      if (v.service && v.route && (u == null || u > v.route.length - 1)) { this.wreck(v, acc); continue; }
      if (u == null) { this.wreck(v, acc); continue; }
      v._pull = { u }; v.v = Math.min(v.v, cause === 'rear-end' ? 1.5 : 3.5);
    }
    this.accidents.push(acc);
    this.puff(pos); this.scatter(acc, pos);
    // emergency services
    acc.inc.push(this.svc?.trigger('medical', pos), this.svc?.trigger('police', pos));
    bus.emit('traffic:accident', { pos: pos.clone(), cause, road, vehicles: [a.id || a.uid, b.id || b.uid], incidents: acc.inc });
    this.note(`accident (${cause}) on ${road}`);
    this.toast(`Collision on ${road} — ambulance and police on the way.`, pos);
  }
  wreck(v, acc) {
    if (acc.wrecks.includes(v)) return;
    acc.wrecks.push(v); v._pull = null; v.v = 0;
    // knocked askew by the impact — only as far as it does not swing the body into a neighbour
    const yaw = (this.rng() - 0.5) * 0.35, near = [...this.T.cars, ...(this.svc?.vehicles || []), ...this.T.trams].filter((o) => o !== v && o.pos && Math.abs(o.pos.x - v.pos.x) < 12 && Math.abs(o.pos.z - v.pos.z) < 12);
    const turn = (dh) => { if (v.service) v.heading += dh; else v.mesh.rotation.y += dh; };
    turn(yaw); const A = boxOf(v, 0, []); if (near.some((o) => boxesOverlap(A, boxOf(o, 0, [])))) turn(-yaw);
    if (v.service) { v.run([{ wait: 1e6 }]); v.fwd.set(Math.sin(v.heading), 0, Math.cos(v.heading)); v.dirty = true; }
    else { v.static = true; v.parked = true; }
  }
  updateAccidents(dt) {
    for (const acc of [...this.accidents]) {
      acc.t += dt;
      for (const v of [acc.a, acc.b]) {
        if (acc.wrecks.includes(v)) continue;
        if (v._pull?.done || (v.service && v.state !== 'drive') || acc.t > 25) this.wreck(v, acc);
      }
      if (acc.state === 'scene') {
        const S = this.svc, inc = acc.inc.map((id) => S?.incidents.get(id));
        const med = inc[0], pol = inc[1];
        const medDone = !med || med.state === 'resolved' || med.units.some((u) => u.task === 'transport' || !u.busy);
        const polDone = !pol || pol.state === 'resolved';
        // (bounded: the units may be stuck in the very queue the wreck causes — at timeScale 5 the old 300 s were 50
        // game hours of a blocked junction, tram line included)
        if ((medDone && polDone && acc.t > 30) || acc.t > 180) this.clear(acc);
      }
    }
  }
  clear(acc) {
    acc.state = 'cleared'; this.stats.cleared++;
    const fault = acc.a; // the red-light runner / rear-ending driver
    for (const v of [acc.a, acc.b]) {
      if (v === fault && !v.service) continue;
      this.release(v);
    }
    if (!fault.service) this.removeLater(fault, 'wreck');
    bus.emit('traffic:cleared', { pos: acc.pos.clone(), road: acc.road });
    this.note(`accident on ${acc.road} cleared`);
    this.accidents.splice(this.accidents.indexOf(acc), 1);
    this.debris.count = 0; this.debrisList = this.accidents.flatMap((a) => a.debris || []);
    this.debrisList.forEach((m, i) => this.debris.setMatrixAt(i, m)); this.debris.count = this.debrisList.length; this.debris.instanceMatrix.needsUpdate = true;
  }
  release(v) {
    v.crash = null; v._pull = null;
    if (v.service) { v.busy = null; v.round = null; v.run([...this.svc.homeLegs(v), { call: (q) => { q.busy = null; } }]); v.busy = { kind: 'return' }; }
    else { v.static = false; v.parked = false; v.v = 0; }
  }
  /** Take a loop car off the road: the tow truck fetches it if there is one, else it is cleared once out of view. */
  removeLater(c, why) {
    c._pull = null; c.static = true; c.parked = true; c.chased = false;
    const tow = (this.svc?.vehicles || []).find((v) => v.type === 'tow' && !v.busy);
    const job = { c, why, t: 0, tow: null };
    this.tows.push(job);
    if (tow) this.sendTow(tow, job);
  }
  sendTow(tow, job) {
    const S = this.svc, c = job.c; job.tow = tow; tow.busy = { kind: 'tow', car: c.uid }; S.task(tow, 'towing');
    const to = () => { const r = this.rpAt(c.pos.x - c.fwd.x * (lenOf(c) / 2 + 4.8), c.pos.z - c.fwd.z * (lenOf(c) / 2 + 4.8), c.fwd); return r ? { rp: r, kerb: KERB } : null; };
    tow.run([...S.legsTo(to, { vmax: 9 }), { wait: 6 }, { call: () => { job.loaded = true; c.pos = new THREE.Vector3(1e5, 0, 1e5); this.stats.towed++; } }, ...S.homeLegs(tow), { wait: 5 }, { call: (q) => { this.vanish(job); q.busy = null; } }]);
  }
  vanish(job) {
    const c = job.c; c.mesh.visible = false; c.mesh.position.set(1e5, 0, 1e5); c.pos = new THREE.Vector3(1e5, 0, 1e5); job.done = true;
    this.tows.splice(this.tows.indexOf(job), 1);
    this.gone.push({ c, t: 90 + this.rng() * 90 });
  }
  updateTows(dt) {
    for (const job of [...this.tows]) {
      job.t += dt; const c = job.c;
      if (job.loaded && job.tow) { // ride on the flatbed
        const v = job.tow, h = v.heading;
        c.mesh.position.set(v.pos.x - Math.sin(h) * 1.55, v.pos.y + 1.0, v.pos.z - Math.cos(h) * 1.55); c.mesh.rotation.y = h; c.mesh.scale.setScalar(1.6 * 0.8);
      }
      if (job.tow && !job.loaded && job.t > 120) {
        // the tow truck has not got through in 2 minutes (typically stuck in the very jam the wreck caused): recall it
        // and have the wreck cleared — once out of view, or regardless after 3 minutes — so the jam can drain
        const f = game()?.camera?.target;
        if (!f || Math.hypot(f.x - c.mesh.position.x, f.z - c.mesh.position.z) > 120 || job.t > 180) {
          const tow = job.tow, S = this.svc; job.tow = null;
          if (tow.busy?.kind === 'tow' && tow.busy.car === c.uid) { tow.busy = { kind: 'return' }; S.task(tow, 'return'); tow.run([...S.homeLegs(tow), { call: (q) => { q.busy = null; } }]); }
          this.note(`tow for car ${c.uid} recalled; wreck cleared`); this.vanish(job); continue;
        }
      }
      if (!job.tow) {
        const tow = (this.svc?.vehicles || []).find((v) => v.type === 'tow' && !v.busy);
        if (tow && job.t < 120) this.sendTow(tow, job);
        else if (job.t > 45) { const f = game()?.camera?.target; if (!f || Math.hypot(f.x - c.mesh.position.x, f.z - c.mesh.position.z) > 120 || job.t > 120) this.vanish(job); }
      }
    }
    for (const g of [...this.gone]) if ((g.t -= dt) <= 0 && this.respawn(g.c)) this.gone.splice(this.gone.indexOf(g), 1);
  }
  respawn(c) {
    const L = c.loop.length;
    for (let k = 0; k < 12; k++) {
      const s = this.rng() * L, p = c.loop.at(s);
      if (this.tc.junctionNear(p.x, p.z, 16)) continue;
      if ([...this.T.cars, ...(this.svc?.vehicles || []), ...this.T.trams].some((o) => o !== c && o.pos && !o.static && Math.hypot(o.pos.x - p.x, o.pos.z - p.z) < 28)) continue; // (service fleets and trams too)
      const f = game()?.camera?.target; if (f && Math.hypot(f.x - p.x, f.z - p.z) < 70) continue; // pop in out of view
      c.s = s; c.v = 0; c.shift = 0; c.shiftGoal = 0; c.mesh.visible = true; c.mesh.scale.setScalar(1.6); c.static = false; c.parked = false; c.crash = null; c._pull = null; c.chased = false;
      c.pos = c.mesh.position; c._tc = null; this.assignTrait(c); c.update(0, 0);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ effects
  puff(pos) {
    const mat = new THREE.SpriteMaterial({ map: this.smokeTex, color: '#8c8c8c', transparent: true, opacity: 0.75, depthWrite: false });
    const g = new THREE.Group();
    for (let i = 0; i < 6; i++) { const s = new THREE.Sprite(mat); s.position.set(pos.x + (this.rng() - 0.5) * 1.6, 0.8 + this.rng() * 0.6, pos.z + (this.rng() - 0.5) * 1.6); s.scale.setScalar(1.2); s.userData.vy = 0.5 + this.rng() * 0.6; g.add(s); }
    this.scene.add(g); this.puffs.push({ g, mat, t: 0 });
  }
  scatter(acc, pos) {
    acc.debris = [];
    for (let i = 0; i < 7; i++) acc.debris.push(new THREE.Matrix4().compose(new THREE.Vector3(pos.x + (this.rng() - 0.5) * 4, 0.05, pos.z + (this.rng() - 0.5) * 4), this.q.setFromAxisAngle(this.up, this.rng() * 6.28).clone(), new THREE.Vector3(0.6 + this.rng(), 1, 0.6 + this.rng())));
    this.debrisList = this.accidents.flatMap((a) => a.debris || []);
    this.debrisList.slice(0, 48).forEach((m, i) => this.debris.setMatrixAt(i, m)); this.debris.count = Math.min(48, this.debrisList.length); this.debris.instanceMatrix.needsUpdate = true;
  }
  effects(dt) {
    for (const p of [...this.puffs]) {
      p.t += dt; p.mat.opacity = Math.max(0, 0.75 * (1 - p.t / 6));
      for (const s of p.g.children) { s.position.y += s.userData.vy * dt; s.scale.setScalar(1.2 + p.t * 0.9); }
      if (p.t > 6) { this.scene.remove(p.g); p.mat.dispose(); this.puffs.splice(this.puffs.indexOf(p), 1); }
    }
    // hazard blinkers on wrecks and pulled-over cars
    let n = 0; const on = Math.floor(this.t * 1.7) % 2 === 0;
    const list = [...this.accidents.flatMap((a) => a.wrecks), ...(this.pursuit?.phase === 'stop' ? [this.pursuit.c] : [])];
    if (on) for (const v of list) {
      if (!v.pos || n > 28) continue;
      const h = v.heading ?? v.mesh.rotation.y, s = Math.sin(h), c = Math.cos(h), L = lenOf(v) / 2 - 0.1, W = (v.size?.x ?? 2.1) / 2 - 0.12;
      for (const [a, b] of [[L, W], [L, -W], [-L, W], [-L, -W]]) { this.m.compose(new THREE.Vector3(v.pos.x + s * a + c * b, 0.95, v.pos.z + c * a - s * b), this.q.setFromAxisAngle(this.up, h), new THREE.Vector3(1, 1, 1)); this.haz.setMatrixAt(n++, this.m); }
    }
    this.haz.count = n; this.haz.instanceMatrix.needsUpdate = true;
  }

  update(dt, { gameHours = 0 } = {}) {
    this.t += dt; this.hours += gameHours;
    for (const c of this.T.cars) if (c.reformT > 0 && (c.reformT -= dt) <= 0) this.assignTrait(c);
    if (!this.svc) return;
    try {
      this.updatePursuit(dt);
      this.rearEnds(dt);
      this.updateAccidents(dt);
      this.updateTows(dt);
      this.effects(dt);
    } catch (e) { console.error('[enforcement]', e); }
  }
}
