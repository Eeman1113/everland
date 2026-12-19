// =====================================================================================================
// Services.js — the city's working vehicles: emergency response, police beats, refuse rounds, freight.
//
//   Facilities come from world.facilities / world.pois[kind] (foundation agent). Until they exist the
//   whole system is a no-op; it re-checks every few seconds and builds fleets as depots appear.
//   Fleets   hospital → ambulances · fireStation → fire engines · policeStation → patrol cars
//            wasteDepot → refuse trucks · warehouse → truck + van · coldStore → reefer van · port → container trucks
//   Incidents  seeded Poisson generator (rates per game hour; police busier at night, fire rare) emitting
//            incident:new {id,type,pos}; any incident:new on the bus (also from the simulation) is dispatched to
//            the nearest free unit by drivable route cost → incident:dispatched {id,unit} → incident:arrived {id}
//            → on-scene time → incident:resolved {id} (ambulances resolve on hand-over at the hospital).
//   Rounds   refuse trucks leave the depot in the morning, stop at kerbside bin points (service:stop), tip at the
//            depot; freight runs port/warehouse/cold store → factories, supermarket, shōtengai (freight:*).
//   Crew     every vehicle has driverAgentId (null until the people agent assigns one): we emit
//            vehicle:crewAssign {vehicleId, role, depotId}; a reply on the same event (or vehicle:crewAssigned)
//            carrying agentId / driverAgentId links it. Vehicles run without crew.
//   Render   one InstancedMesh per (model, part) for the whole fleet + instanced light bars whose two shared
//            emissive materials blink in anti-phase (one uniform write per frame). Off-screen vehicles tick at 5 Hz.
// The TransportManager owns the traffic rules: it calls vehicle.update(dt, stop) with the same car-following,
// tram-priority, pedestrian and level-crossing limits as the loop traffic.
// =====================================================================================================
import * as THREE from 'three';
import { bus } from '../core/EventBus.js';
import { glowMat, nightMaterials } from '../renderer/materials.js';
import { polyRoute, KERB, Route } from './RoadNetwork.js';
import { S } from '../world/Ground.js';
import { BusService } from './Buses.js';
import { BUS_KERB } from '../data/buses.js';
import { patchMaterial } from '../renderer/shaderPatch.js';

const SCALE = 1.6;
const game = () => globalThis.__lala;
const smooth = (t) => t * t * (3 - 2 * t);

function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// role ids match the occupation ids the people agent is expected to use (see report)
const FLEET = {
  hospital: [{ type: 'ambulance', key: 'ambulance', role: 'paramedic', n: 2, emergency: 'medical', bar: [0.0, 1.4, 0.72] }],
  fireStation: [{ type: 'fireEngine', key: 'firetruck', role: 'firefighter', n: 2, emergency: 'fire', bar: [0.0, 1.6, 0.8] }],
  policeStation: [{ type: 'patrol', key: 'police', role: 'policePatrolOfficer', n: 3, emergency: 'police', bar: [0.0, 1.3, -0.2] }],
  wasteDepot: [{ type: 'refuse', key: 'garbage-truck', role: 'garbageCollector', n: 2 }],
  warehouse: [{ type: 'freight', key: 'truck', role: 'truckDriver', n: 1 }, { type: 'delivery', key: 'delivery', role: 'deliveryDriver', n: 1 }],
  coldStore: [{ type: 'reefer', key: 'delivery-flat', role: 'deliveryDriver', n: 1 }],
  port: [{ type: 'container', key: 'truck-flat', role: 'truckDriver', n: 2 }, { type: 'reefer', key: 'delivery-flat', role: 'deliveryDriver', n: 1 }],
  'port:fish': [{ type: 'reefer', key: 'delivery-flat', role: 'deliveryDriver', n: 1 }],
  'port:ferry': [],
  municipalWorks: [{ type: 'tow', key: 'truck-flat', role: 'towTruckDriver', n: 1 }], // clears wrecks / impounded cars (Enforcement.js)
  // Ever Bus: two city loops × 3 buses, two school / kindergarten buses (Buses.js)
  busDepot: [{ type: 'cityBus', key: 'bus-city', role: 'busDriver', n: 6 }, { type: 'schoolBus', key: 'bus-school', role: 'busDriver', n: 2 }],
};
const NO_BUS = typeof location !== 'undefined' && /[?&]nobus\b/.test(location.search); // (debug: ?nobus runs the town without Ever Bus)
const fleetOf = (p) => (NO_BUS && p.kind === 'busDepot') ? [] : (p.kind === 'port' ? FLEET[`port:${p.variant || (/fish/.test(p.id) ? 'fish' : /ferry/.test(p.id) ? 'ferry' : 'cargo')}`] || FLEET.port : FLEET[p.kind]);
// which vehicleBays (POI bay.kind) each vehicle type may use, best first; '' = untyped bay
const BAY_KINDS = { ambulance: ['ambulance', 'car'], fireEngine: ['fireEngine', 'fire'], patrol: ['police', 'car'], refuse: ['garbageTruck', 'garbage', 'works'], reefer: ['reefer', 'delivery', 'truck', ''], container: ['truck', 'container', ''], freight: ['truck', 'delivery', ''], delivery: ['delivery', 'truck', ''], tow: ['truck', 'works', 'delivery', ''], cityBus: ['bus'], schoolBus: ['bus'] };
function bayFor(dep, v) {
  const want = BAY_KINDS[v.type] || [''];
  for (const k of want) { const b = dep.bays.find((q) => q.busy === v && q.kind === k) || dep.bays.find((q) => !q.busy && q.kind === k); if (b) return b; }
  return null;
}
const UNIT_FOR = { medical: 'ambulance', fire: 'fireEngine', police: 'patrol' };
const ON_SCENE = { medical: [35, 55], fire: [90, 140], police: [25, 45] }; // real seconds
// incidents per game hour: [day, night]
const RATE = { medical: [0.22, 0.14], fire: [0.04, 0.03], police: [0.1, 0.32] };

/** World-space bays for a facility POI (accepts world or footprint-local positions). */
function baysOf(poi) {
  const out = [], plot = poi.facility?.plot, door = poi.pos;
  for (const b of poi.vehicleBays || []) {
    const p = b.pos || b; let x = p.x ?? p[0], z = p.z ?? p[1] ?? p[2]; let rot = b.rot ?? 0;
    if (plot && door) { // local → world when that lands much closer to the door
      const r = plot.rot || 0, c = Math.cos(r), s = Math.sin(r), wx = plot.x + x * c + z * s, wz = plot.z - x * s + z * c;
      if (Math.hypot(wx - door.x, wz - door.z) + 4 < Math.hypot(x - door.x, z - door.z)) { x = wx; z = wz; rot += r; }
    }
    if (Number.isFinite(x) && Number.isFinite(z) && !/^(tram|train)$/i.test(b.kind || '')) out.push({ x, z, rot, kind: b.kind || '', busy: null });
  }
  return out;
}

/** Animated parts exposed by the facility model (doors / shutters / gates / crane). */
function dynamicOf(poi) {
  const list = poi.dynamic || poi.parts?.dynamic || poi.group?.userData?.dynamic || poi.model?.userData?.dynamic || poi.object?.userData?.dynamic || poi.facility?.group?.userData?.dynamic || [];
  const doors = [], crane = [];
  for (const o of list) {
    if (!o?.isObject3D) continue;
    const tag = `${o.userData?.kind || ''} ${o.userData?.role || ''} ${o.name || ''}`.toLowerCase();
    const wp = new THREE.Vector3(); o.getWorldPosition(wp);
    if (/crane|trolley|spreader|boom|hoist/.test(tag)) crane.push(o);
    else if (/door|shutter|gate|barrier/.test(tag)) {
      const bb = new THREE.Box3().setFromObject(o), sz = new THREE.Vector3(); bb.getSize(sz);
      doors.push({ o, wp, k: 0, goal: 0, base: o.position.clone(), lift: o.userData?.lift ?? Math.max(0.5, sz.y * 0.92), slide: /gate/.test(tag) ? Math.max(sz.x, sz.z) * 0.95 : 0 });
    }
  }
  return { doors, crane };
}

class LightBars {
  constructor(scene, max) {
    this.on = [glowMat('#ff2418', 9, { base: '#ff3020', day: 1 }), glowMat('#ff2418', 9, { base: '#ff3020', day: 1 })];
    this.on.forEach((m) => { m.userData.manual = true; });
    const off = new THREE.MeshStandardMaterial({ color: '#7a1c18', roughness: 0.4 });
    const geo = new THREE.BoxGeometry(0.34, 0.16, 0.26), base = new THREE.BoxGeometry(1.1, 0.08, 0.32);
    this.meshes = [new THREE.InstancedMesh(geo, this.on[0], max), new THREE.InstancedMesh(geo, this.on[1], max), new THREE.InstancedMesh(geo, off, max * 2), new THREE.InstancedMesh(base, new THREE.MeshStandardMaterial({ color: '#2b2f36', roughness: 0.5 }), max)];
    for (const m of this.meshes) { m.frustumCulled = false; m.count = 0; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m); }
    this.m = new THREE.Matrix4(); this.l = new THREE.Matrix4(); this.zero = new THREE.Matrix4().makeScale(0, 0, 0);
  }
  sync(list, t) {
    const [a, b, off, base] = this.meshes; let na = 0, nb = 0, no = 0, nbs = 0;
    for (const v of list) {
      if (!v.bar) continue;
      const [bx, by, bz] = v.bar;
      this.m.makeRotationY(v.heading).setPosition(v.pos.x, v.pos.y, v.pos.z);
      base.setMatrixAt(nbs++, this.l.makeTranslation(bx * SCALE, by * SCALE + 0.04, bz * SCALE).premultiply(this.m));
      for (const side of [-1, 1]) {
        const mm = this.l.makeTranslation(bx * SCALE + side * 0.38, by * SCALE + 0.16, bz * SCALE).premultiply(this.m);
        if (v.lights) (side < 0 ? a : b).setMatrixAt(side < 0 ? na++ : nb++, mm); else off.setMatrixAt(no++, mm);
      }
    }
    a.count = na; b.count = nb; off.count = no; base.count = nbs;
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;
    const ph = Math.floor(t * 3.2) % 2; // Japanese red beacons alternating left/right
    this.on[0].emissiveIntensity = ph ? 9 : 0.3; this.on[1].emissiveIntensity = ph ? 0.3 : 9;
  }
}

/** Instanced fleet bodies: one InstancedMesh per (model key, material part). */
class FleetMeshes {
  constructor(world, scene) { this.world = world; this.scene = scene; this.groups = new Map(); this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.s = new THREE.Vector3(SCALE, SCALE, SCALE); this.up = new THREE.Vector3(0, 1, 0); }
  template(key) { return this.world.inst.template(`vehicles/${key}`, {}) || this.world.inst.template('vehicles/van', {}); }
  rebuild(vehicles) {
    for (const g of this.groups.values()) for (const im of g.meshes) { this.scene.remove(im); im.dispose(); }
    this.groups.clear();
    const by = new Map(); for (const v of vehicles) { if (!by.has(v.key)) by.set(v.key, []); by.get(v.key).push(v); }
    for (const [key, list] of by) {
      const t = this.template(key); if (!t) continue;
      const meshes = t.parts.map((p) => { const im = new THREE.InstancedMesh(p.geometry, this.lit(key, p.material), list.length); im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.name = `fleet:${key}`; this.scene.add(im); return im; });
      list.forEach((v, i) => { v.slot = i; v.size = t.size.clone().multiplyScalar(SCALE); });
      this.groups.set(key, { list, meshes });
    }
  }
  /** Buses: windows glow warm and the lamps light up at night (one shared material per part; DayNight drives it). */
  lit(key, m) {
    if (!/^bus-/.test(key) || !/-(Windows|Lights)$/.test(m.name || '')) return m;
    this.litCache ??= new Map(); if (this.litCache.has(m.name)) return this.litCache.get(m.name);
    const w = /Windows$/.test(m.name), g = m.clone();
    g.emissive = new THREE.Color(w ? '#ffd9a0' : '#fff2c8'); g.emissiveIntensity = 0;
    g.userData = { nightIntensity: w ? 0.55 : 2.2, dayIntensity: w ? 0 : 0.15 }; patchMaterial(g);
    nightMaterials.add(g); this.litCache.set(m.name, g); return g;
  }
  sync() {
    for (const { list, meshes } of this.groups.values()) {
      let dirty = false;
      list.forEach((v, i) => {
        if (!v.dirty) return; v.dirty = false; dirty = true;
        this.m.compose(v.pos, this.q.setFromAxisAngle(this.up, v.heading), this.s);
        for (const im of meshes) im.setMatrixAt(i, this.m);
      });
      if (dirty) for (const im of meshes) im.instanceMatrix.needsUpdate = true;
    }
  }
}

let UID = 1000;
export class ServiceVehicle {
  constructor(svc, def, depot, i) {
    this.svc = svc; this.uid = UID++;
    this.id = `${def.type}-${depot.id}-${i + 1}`; this.type = def.type; this.key = def.key; this.role = def.role; this.depot = depot;
    this.emergency = def.emergency || null; this.bar = def.bar || null;
    this.driverAgentId = null; this.service = true;
    this.pos = new THREE.Vector3(); this.fwd = new THREE.Vector3(0, 0, 1); this.heading = 0;
    this.v = 0; this.s = 0; this.route = null; this.state = 'park'; this.parked = true; this.lights = false;
    this.shift = 0; this.shiftGoal = 0; this.plan = []; this.wait = 0; this.busy = null; this.task = 'idle';
    this.vmax = def.emergency ? 11.5 : def.type === 'patrol' ? 7 : /Bus$/.test(def.type) ? 8 : 8.5;
    this.acc = 0; this.far = false; this.dirty = true; this.cargo = null;
    this.bay = bayFor(depot, this); if (this.bay) this.bay.busy = this;
    this.home = this.bay; this.parkAtStart();
  }

  parkAtStart() {
    const d = this.depot;
    if (this.bay) { this.heading = this.bay.rot; this.pos.set(this.bay.x, 0.02, this.bay.z); this.at = { kind: 'bay', bay: this.bay, facility: d }; }
    else if (/^bus-/.test(this.key) && this.svc.buses?.parkSpot(this)) { const p = this.svc.buses.parkSpot(this); this.pos.set(p.kerb.x, 0.02, p.kerb.z); this.heading = Math.atan2(p.dir[0], p.dir[1]); this.at = { kind: 'kerb', rp: p.rp, dir: p.rp.dir, extra: BUS_KERB }; }
    else { const k = d.kerbSpot(this.depot.fleet.length, this.key === 'bus-city' ? 9.6 : this.key === 'bus-school' ? 7.6 : 0, /^bus-/.test(this.key) ? BUS_KERB : KERB); this.pos.set(k.x, 0.02, k.z); this.heading = k.heading; this.at = { kind: 'kerb', rp: k.rp, dir: k.dir, extra: /^bus-/.test(this.key) ? BUS_KERB : 0 }; }
    this.fwd.set(Math.sin(this.heading), 0, Math.cos(this.heading)); this.dirty = true;
  }

  /** Called by the TransportManager every frame with the distance it may still travel. */
  update(dt, stop) {
    if (this.state !== 'drive' || !this.route) return;
    if (this.backT > 0) { // backing up along our own path to clear a gridlock
      this.backT -= dt; this.v = 0; this.s = Math.max(0, this.s - 1.3 * dt); this.pose(); this.fwd.multiplyScalar(-1); this.fwdFlipped = true; return;
    }
    if (this.far) { this.acc += dt; if (this.acc < 0.2) return; dt = this.acc; this.acc = 0; }
    const r = this.route, remain = r.length - this.s;
    let lim = Math.min(stop, remain);
    let vt = lim <= 0 ? 0 : Math.min(this.vmax * (r.reverse ? 0.22 : 1), this.vcap ?? 1e9, r.speedAt(this.s), Math.sqrt(2 * 3.0 * lim));
    if (Math.abs(this.shift - this.shiftGoal) > 0.4) vt = Math.min(vt, 1.6);
    this.v = vt < this.v ? Math.max(vt, this.v - 7 * dt) : Math.min(vt, this.v + (this.emergency && this.lights ? 2.6 : 1.9) * dt);
    this.s = Math.min(r.length, this.s + Math.max(0, Math.min(this.v * dt, lim > 0 ? lim : 0)));
    if (!this.shiftHold) this.shift += Math.sign(this.shiftGoal - this.shift) * Math.min(Math.abs(this.shiftGoal - this.shift), 1.3 * dt);
    this.pose();
    // arrived — or blocked a few metres short of the end for a long time (someone parked on our spot): call it there
    this.stuck = this.v < 0.05 && r.length - this.s < 14 ? (this.stuck || 0) + dt : 0;
    if (r.length - this.s < 0.06 || (this.stuck > 20 && !r.reverse)) { this.v = 0; this.stuck = 0; this.state = 'arrived'; }
  }

  pose() {
    const r = this.route, b = 1.3, f = r.at(this.s + b), q = r.at(this.s - b), p = r.at(this.s);
    let h = Math.atan2(f.x - q.x, f.z - q.z);
    const lx = p.dz, lz = -p.dx; // left normal
    const x = p.x - lx * this.shift, z = p.z - lz * this.shift;
    const g = this.svc.world.ground, c = g?.classAt(x, z);
    const y = c === S.BRIDGE ? g.heightAt(x, z) + 0.02 : 0.02;
    this.pos.set(x, this.pos.y + (y - this.pos.y) * 0.25, z);
    this.fwd.set(Math.sin(h), 0, Math.cos(h)); this.fwdFlipped = false; // direction of motion (traffic logic)
    if (r.reverse) h += Math.PI;
    this.heading = h; this.dirty = true;
  }

  // ---- plan steps: { go: () => Route, fn? } | { wait: s } | { call: fn }
  run(steps) { this.gen = (this.gen || 0) + 1; this.plan = steps; this.next(); }
  next() {
    const gen = this.gen;
    while (this.plan.length) {
      const st = this.plan.shift();
      if (st.call) { st.call(this); if (this.gen !== gen) return; continue; }
      if (st.wait != null) { this.state = 'wait'; this.wait = st.wait; this.parked = true; return; }
      if (st.go) {
        const r = st.go(this);
        if (!r) continue; // unreachable leg: skip it
        if (r.hold) { this.plan.unshift(st); this.state = 'wait'; this.wait = r.hold; this.parked = true; return; } // e.g. bay door still opening
        this.route = r; this.s = 0; this.state = 'drive'; this.parked = false; this.pd = 0; if (r.reverse || this.at?.kind === 'bay') this.v = 0;
        return;
      }
    }
    this.state = 'park'; this.parked = true; this.route = null; this.svc.idle(this);
  }
  tick(dt) {
    if (this.state === 'wait') { this.wait -= dt; if (this.wait <= 0) this.next(); }
    else if (this.state === 'arrived') { this.parked = true; this.next(); }
  }

  /** Is the vehicle standing (within a metre) at the lane / kerb point `at` describes? */
  standsAt(at) {
    const [x, z] = this.svc.net.lanePoint(at.rp, at.dir || 1, at.extra || 0);
    return Math.hypot(x - this.pos.x, z - this.pos.z) < 1;
  }
  /** Road point + heading of where the vehicle is now (start of its next route). */
  roadPoint({ strict = false, heading = null, ahead = 4 } = {}) {
    const N = this.svc.net, h = heading || this.fwd;
    if (this.at?.rp && !strict) return { ...this.at.rp, dir: this.at.dir ?? 0 };
    // (strict: on the move — the edge we are driving along, a little ahead, never a cross street)
    const ax = strict ? this.pos.x + h.x * ahead : this.pos.x, az = strict ? this.pos.z + h.z * ahead : this.pos.z;
    const rp = N.nearest(ax, az, { heading: h, headingW: strict ? 40 : 6 }); if (!rp) return null;
    const d = h.x * rp.edge.dx + h.z * rp.edge.dz;
    return { ...rp, dir: Math.abs(d) > 0.5 ? Math.sign(d) : 0 };
  }
}

/** A facility with a fleet: bays, kerb parking, doors. */
class Depot {
  constructor(svc, poi) {
    this.svc = svc; this.poi = poi; this.id = poi.id; this.kind = poi.kind; this.pos = poi.pos;
    this.bays = baysOf(poi); this.dyn = dynamicOf(poi); this.fleet = [];
    const N = svc.net;
    for (const b of this.bays) { b.ox = Math.sin(b.rot); b.oz = Math.cos(b.rot); b.rp = N.nearest(b.x + b.ox * 10, b.z + b.oz * 10, { maxD: 60 }); b.door = this.nearestDoor(b); b.ok = !!b.rp && svc.connectorClear(b.x, b.z, b.rp.x, b.rp.z, poi); }
    this.bays = this.bays.filter((b) => b.ok);
    this.rp = N.nearest(poi.pos.x, poi.pos.z, { maxD: 80 });
  }
  nearestDoor(b) { let best = null, bd = 9; for (const d of this.dyn.doors) { const q = Math.hypot(d.wp.x - b.x, d.wp.z - b.z); if (q < bd) { bd = q; best = d; } } return best; }
  /** Point in front of a bay toward its road. */
  /** Point straight out in front of a bay (bay rot = yaw of a vehicle parked nose-out). */
  apron(b) { const l = Math.hypot(b.rp.x - b.x, b.rp.z - b.z), a = Math.max(3, Math.min(7, l * 0.5)); return [b.x + b.ox * a, b.z + b.oz * a]; }
  /** i-th kerbside parking spot in a row on the depot's side of the street (left of travel faces the door). */
  kerbSpot(i, len = 0, extra = KERB) {
    const rp = this.rp, e = rp.edge, side = (this.pos.x - rp.x) * e.dz - (this.pos.z - rp.z) * e.dx; // > 0: door left of a→b
    const dir = side >= 0 ? 1 : -1;
    // spots 8.5 m apart along the kerb (a bus's length + 2.5 m for buses), skipping the mouths of the bay driveways
    const spots = [], gap = Math.max(8.5, len + 2.5);
    for (let k = 0; k < 24 && spots.length <= i; k++) {
      const t = rp.t + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * gap * dir; if (t < 3 || t > e.len - 3) continue;
      const x0 = e.a.x + e.dx * t, z0 = e.a.z + e.dz * t;
      if (this.bays.some((b) => b.rp && Math.hypot(b.rp.x - x0, b.rp.z - z0) < 11)) continue;
      spots.push(t);
    }
    const t = spots[i] ?? Math.max(3, Math.min(e.len - 3, rp.t + (i + 2) * gap * dir));
    const p = { edge: e, t, x: e.a.x + e.dx * t, z: e.a.z + e.dz * t }; const [x, z] = this.svc.net.lanePoint(p, dir, extra);
    return { x, z, heading: Math.atan2(e.dx * dir, e.dz * dir), rp: p, dir };
  }
  door(b, open) { if (b?.door) b.door.hold = open ? 3.5 : 0; }
}

export class Services {
  constructor({ world, scene, network, transport }) {
    this.world = world; this.scene = scene; this.net = network; this.transport = transport;
    this.vehicles = []; this.depots = new Map(); this.incidents = new Map(); this.pending = [];
    this.rng = mulberry(20261217); this.seq = 1; this.t = 0; this.checkT = 0; this.crewT = 2; this.stats = { incidents: 0, dispatched: 0, arrived: 0, resolved: 0, binStops: 0, deliveries: 0, rounds: 0 };
    this.mesh = new FleetMeshes(world, scene); this.bars = new LightBars(scene, 24); this.containers = null;
    this.generate = true; this.log = [];
    bus.on('incident:new', (inc) => this.onIncident(inc));
    const crew = (d) => { const id = d?.agentId ?? d?.driverAgentId; if (id != null) this.assignCrew(d.vehicleId, id); };
    bus.on('vehicle:crewAssign', crew); bus.on('vehicle:crewAssigned', crew);
    this.statics = network.staticObstacles();
    try { this.buses = new BusService(this); } catch (e) { console.error('[buses] disabled:', e); this.buses = null; }
    this.scan();
  }

  // ------------------------------------------------------------------ facilities → fleets
  facilities() {
    const W = this.world, out = [];
    if (W.facilities?.size) for (const p of W.facilities.values()) out.push(p);
    else for (const k of Object.keys(FLEET)) for (const p of W.pois?.[k] || []) out.push({ kind: k, ...p });
    return out.filter((p) => p && p.pos && fleetOf(p)?.length);
  }
  scan() {
    let added = false;
    for (const poi of this.facilities()) {
      if (this.depots.has(poi.id)) continue;
      const d = new Depot(this, poi); if (!d.rp && !d.bays.length) continue;
      if (!d.rp) d.rp = d.bays[0].rp;
      this.depots.set(d.id, d); this.paveDriveways(d);
      for (const def of fleetOf(poi)) for (let i = 0; i < def.n; i++) { const v = new ServiceVehicle(this, def, d, d.fleet.length); d.fleet.push(v); this.vehicles.push(v); if (/Bus$/.test(def.type)) this.buses?.attach(v); }
      added = true;
      console.info(`[services] ${poi.kind} ${d.id}: ${d.fleet.length} vehicles, ${d.bays.length} bays, ${d.dyn.doors.length} doors${d.dyn.crane.length ? ', crane' : ''}`);
    }
    if (added && this.buses && this.vehicles.some((v) => v.bus) && !this.busAudit) { this.busAudit = this.buses.audit(); if (this.busAudit.length) console.warn('[buses] clearance audit:', this.busAudit); else console.info('[buses] clearance audit: every stop and depot bay clear'); }
    if (added) { this.mesh.rebuild(this.vehicles); this.buildContainers(); for (const v of this.vehicles) if (v.state === 'park' && !v.busy) this.idle(v); this.crewT = 0.5; }
  }
  buildContainers() {
    const list = this.vehicles.filter((v) => v.type === 'container'); if (!list.length) return;
    if (this.containers) { this.scene.remove(this.containers); this.containers.dispose(); }
    const geo = new THREE.BoxGeometry(2.1, 1.55, 3.0); geo.translate(0, 0.78, 0);
    const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, metalness: 0.15 }), list.length);
    const cols = ['#b5452f', '#2f5d8a', '#3f7a4a', '#c99a2e']; list.forEach((v, i) => { v.cslot = i; im.setColorAt(i, new THREE.Color(cols[i % cols.length])); });
    im.castShadow = true; im.frustumCulled = false; im.count = list.length; this.scene.add(im); this.containers = im; this.cList = list;
  }

  /** Straight bay → road connector must not cut through another building. */
  connectorClear(x0, z0, x1, z1, poi) {
    const own = (b) => (x0 > b.minX - 0.5 && x0 < b.maxX + 0.5 && z0 > b.minZ - 0.5 && z0 < b.maxZ + 0.5) || (poi.pos && poi.pos.x > b.minX - 1 && poi.pos.x < b.maxX + 1 && poi.pos.z > b.minZ - 1 && poi.pos.z < b.maxZ + 1);
    const L = Math.hypot(x1 - x0, z1 - z0);
    for (const b of this.world.blockers || []) {
      if (own(b)) continue;
      for (let s = 1.5; s < L - 1; s += 1) { const x = x0 + ((x1 - x0) * s) / L, z = z0 + ((z1 - z0) * s) / L; if (x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ) return false; }
    }
    return true;
  }

  assignCrew(vehicleId, agentId) { const v = this.vehicles.find((q) => q.id === vehicleId); if (v) v.driverAgentId = agentId; return !!v; }
  byId(id) { return this.vehicles.find((v) => v.id === id); }
  // clock comes from TransportManager.update (Game passes hour/day/gameHours); the global is only a standalone fallback
  hour() { return this.clock?.hour ?? game()?.dayNight?.hour ?? 12; }
  day() { return this.clock?.day ?? game()?.dayNight?.day ?? 1; }
  task(v, task) { v.task = task; bus.emit('vehicle:task', { vehicleId: v.id, driverAgentId: v.driverAgentId, role: v.role, task, depotId: v.depot.id }); }

  // ------------------------------------------------------------------ route legs
  /** Leg(s) that take the vehicle from where it stands onto the road and to `to(v)` (bay: reverse out first). */
  legsTo(to, { vmax, noUturn = false } = {}) {
    const N = this.net;
    return [{
      go: (v) => {
        const dest = to(v); if (!dest) return null;
        v._dest = dest; v._leg = { to, vmax };
        const opts = { endExtra: dest.bay ? 0 : (dest.kerb ?? 0), vmax: vmax ?? v.vmax, noUturn };
        let start, pre = [];
        if (v.at?.kind === 'bay') { // drive out nose-first through the (opened) door
          const b = v.at.bay, dep = v.at.facility;
          if (b.door && b.door.k < 0.95) { dep.door(b, true); return { hold: 0.3 }; }
          start = { ...b.rp, dir: 0 }; pre = [[b.x, b.z], dep.apron(b)];
        } else if (!v.at?.rp || !v.standsAt(v.at)) {
          // re-routed while driving (dispatch, pursuit, recall), or setting off from where it was held short of its
          // last destination: the new route starts exactly where the vehicle is, so it never jumps (projecting onto
          // the "nearest" edge — or the planned end point — could snap it metres away into whoever stood there)
          start = v.roadPoint({ strict: true, heading: noUturn ? v._fwdDir : null });
          // (from its actual position, lane shift folded into the route: a shift kept across a change of heading
          // would swing the body sideways)
          pre = [[v.pos.x, v.pos.z], [v.pos.x + v.fwd.x * 2.5, v.pos.z + v.fwd.z * 2.5]]; v.shift = 0; v.shiftGoal = 0; v.passing = null; // (leaving along its current heading: no snap turn)
        } else { start = v.roadPoint(); opts.startExtra = v.at?.extra || 0; }
        if (!start) return null;
        let r = N.route(start, dest.rp, { ...opts, pre });
        if (r && pre.length && !(v.at?.kind === 'bay') && Route.cusp(r, 12)) {
          // the way on lies behind it: joined to the current pose that is a reversal on the spot — start from its
          // lane instead and let the lane builder lay a proper U-turn arc
          const here = v.roadPoint({ strict: true, heading: v.fwd, ahead: 0 });
          r = (here && N.route(here, dest.rp, { ...opts, pre: [] })) || r; pre = [];
        }
        if (!r) return null;
        const legs = [r];
        if (dest.bay) { // pull past the entrance, then reverse in so the vehicle stands nose-out (ready to respond)
          const e = r.at(r.length), q = [e.x + e.dx * 7, e.z + e.dz * 7];
          r = N.route(start, dest.rp, { ...opts, pre, post: [q] }) || r; legs[0] = r;
          const qq = r.at(r.length);
          legs.push(polyRoute([[qq.x, qq.z], dest.facility.apron(dest.bay), [dest.bay.x, dest.bay.z]], { reverse: true, vmax: 2.4 }));
        }
        if (v.at?.kind === 'bay') { const b = v.at.bay; if (b.busy === v) b.busy = null; v.at.facility.door(b, true); }
        v.at = { kind: 'road' };
        for (let i = legs.length - 1; i > 0; i--) { const L = legs[i]; v.plan.unshift({ go: () => L, extraLeg: true }); }
        return legs[0];
      },
    }, { call: (v) => this.arrive(v) }];
  }
  /** The vehicle cannot set off on its current leg (its turning space is blocked by a wreck / parked vehicle right
   *  at the start): plan the same leg again from where it stands, driving on round the block instead of turning. */
  replan(v) {
    const leg = v._leg; if (!leg || v.state !== 'drive' || v.route?.reverse) return false;
    const a = v.route.at(0), b = v.route.at(Math.min(v.route.length, 2)); // the way it was heading before the turn
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1; v._fwdDir = { x: (b.x - a.x) / l, z: (b.z - a.z) / l };
    const [go] = this.legsTo(leg.to, { vmax: leg.vmax, noUturn: true });
    // a bay leg queued its reverse-in leg behind this one: set it aside (the new plan queues its own) and restore it
    // if no other way is found
    const extra = []; while (v.plan[0]?.extraLeg) extra.push(v.plan.shift());
    const old = v.route, s0 = v.s, dest = v._dest; v.plan.unshift(go); v.next();
    if (v.route === old) { v.s = s0; v._dest = dest; v.plan.unshift(...extra); return false; }
    this.note(`${v.id} re-planned round a blocked turn`); return true;
  }
  arrive(v) {
    const d = v._dest; v._dest = null; if (!d) return;
    if (d.bay) {
      // held short of the bay (someone parked in the way) and called arrived there: it is NOT in the bay — the next
      // leg must start from where it stands, not from the bay (which made it jump into whatever blocked it)
      if (Math.hypot(d.bay.x - v.pos.x, d.bay.z - v.pos.z) > 1.5) { if (d.bay.busy === v) d.bay.busy = null; v.at = { kind: 'road' }; return; }
      v.at = { kind: 'bay', bay: d.bay, facility: d.facility }; d.facility.door(d.bay, true); return;
    }
    const e = d.rp.edge, dir = Math.sign(v.fwd.x * e.dx + v.fwd.z * e.dz) || 1;
    v.at = { kind: d.scene ? 'scene' : 'kerb', rp: d.rp, dir, extra: d.kerb ?? 0 };
  }

  /** Destination: a facility bay (nose-in) if one is free, else the kerb near the POI. */
  destFacility(dep, v) {
    const b = bayFor(dep, v);
    if (b) { b.busy = v; return { rp: b.rp, bay: b, facility: dep }; }
    const pk = v.bus && this.buses?.parkSpot(v); if (pk) return { rp: pk.rp, kerb: BUS_KERB }; // buses: the depot's side-street kerb
    const k = dep.kerbSpot(Math.max(0, dep.fleet.indexOf(v)), v.bus ? v.size?.z ?? 9.6 : 0, v.bus ? BUS_KERB : KERB);
    return { rp: k.rp, kerb: v.bus ? BUS_KERB : KERB };
  }
  destPoint(pos, { kerb = KERB, scene = false } = {}) {
    const rp = this.net.nearest(pos.x, pos.z, { maxD: 70, avoid: (e) => this.loopEdge(e) ? 12 : 0 }); if (!rp) return null;
    return { rp, kerb, scene };
  }
  loopEdge(e) {
    const T = this.transport, mx = (e.a.x + e.b.x) / 2, mz = (e.a.z + e.b.z) / 2;
    return (e.loop ??= [T?.carLoop, T?.ringLoop].some((L) => L && L.distanceTo(mx, mz) < 3));
  }

  // ------------------------------------------------------------------ idle behaviour per type
  idle(v) {
    if (v.busy) return;
    v.lights = false;
    if (v.type === 'patrol' && v.idleT === 0) this.patrol(v);
    else if (v.type === 'refuse' || v.type === 'freight' || v.type === 'delivery' || v.type === 'reefer' || v.type === 'container') { v.state = 'park'; v.parked = true; v.idleT = 8 + this.rng() * 30; this.task(v, 'standby'); }
    else { v.state = 'park'; v.parked = true; this.task(v, 'standby'); }
  }
  homeLegs(v, extra = []) {
    const dep = v.depot;
    return [...this.legsTo(() => this.destFacility(dep, v)), { call: (q) => { q.lights = false; } }, ...extra];
  }

  patrol(v) {
    const dep = v.depot, N = this.net;
    v.beats = (v.beats || 0) + 1;
    if (v.beats % 4 === 0 && v.at?.kind !== 'bay') { this.task(v, 'return'); return v.run([...this.homeLegs(v), { wait: 40 }, { call: (q) => this.patrol(q) }]); }
    if ((v.pd = (v.pd || 0) + 1) > 4) { v.pd = 0; v.state = 'park'; v.parked = true; v.idleT = 15; return; } // no reachable beat: retry later
    // a beat: three road nodes within ~170 m of the station
    const near = N.nodes.filter((n) => n.edges.length >= 2 && Math.hypot(n.x - dep.pos.x, n.z - dep.pos.z) < 170);
    if (!near.length) { v.state = 'park'; return; }
    const pts = []; for (let i = 0; i < 3; i++) pts.push(near[Math.floor(this.rng() * near.length)]);
    const steps = [];
    for (const n of pts) {
      const e = n.edges[Math.floor(this.rng() * n.edges.length)], t = n === e.a ? Math.min(e.len * 0.5, 14) : Math.max(e.len * 0.5, e.len - 14);
      const rp = { edge: e, t, x: e.a.x + e.dx * t, z: e.a.z + e.dz * t };
      steps.push(...this.legsTo(() => ({ rp, kerb: 0 }), { vmax: 7 }));
    }
    this.task(v, 'patrol');
    v.run([...steps, { call: (q) => this.patrol(q) }]);
  }

  // ------------------------------------------------------------------ incidents
  trigger(type = 'medical', pos = null) {
    pos = pos || this.incidentSpot(type); if (!pos) return null;
    const id = `inc-${this.seq++}`;
    bus.emit('incident:new', { id, type, pos: pos.clone ? pos.clone() : new THREE.Vector3(pos.x, 0, pos.z) });
    return id;
  }
  incidentSpot(type) {
    const P = this.world.pois || {};
    const night = this.hour() < 5 || this.hour() > 21;
    const kinds = type === 'fire' ? ['home', 'shop', 'food', 'factory'] : type === 'police' ? (night ? ['food', 'yatai', 'shop', 'station', 'park'] : ['shop', 'station', 'home', 'park', 'square']) : ['home', 'shop', 'food', 'cafe', 'park', 'bench', 'square', 'station', 'beach'];
    const cands = kinds.flatMap((k) => P[k] || []).filter((p) => p?.pos);
    for (let i = 0; i < 12 && cands.length; i++) {
      const p = cands[Math.floor(this.rng() * cands.length)].pos;
      if (this.net.nearest(p.x, p.z, { maxD: 45 })) return new THREE.Vector3(p.x, 0, p.z);
    }
    return null;
  }
  onIncident(inc) {
    if (!inc?.id || this.incidents.has(inc.id) || !UNIT_FOR[inc.type]) return;
    const rec = { ...inc, t0: this.t, units: [], state: 'pending', done: 0 };
    this.incidents.set(inc.id, rec); this.pending.push(rec); this.stats.incidents++;
    this.note(`${inc.id} ${inc.type} at (${inc.pos.x | 0}, ${inc.pos.z | 0})`);
    this.dispT = 0; // dispatch on the next tick, after every listener has seen incident:new
  }
  free(type) { return this.vehicles.filter((v) => v.type === type && !v.busy); }
  dispatch() {
    for (const inc of [...this.pending]) {
      const scene = this.destPoint(inc.pos, { kerb: KERB, scene: true });
      if (!scene) { this.resolve(inc, 'unreachable'); continue; }
      const want = inc.type === 'fire' ? 2 : 1;
      const cand = this.free(UNIT_FOR[inc.type]).map((v) => { const rp = v.at?.kind === 'bay' ? { ...v.at.bay.rp, dir: 0 } : v.roadPoint(); return { v, c: rp ? this.net.cost(rp, scene.rp) : Infinity }; }).filter((q) => q.c < Infinity).sort((a, b) => a.c - b.c);
      if (!cand.length) { if (this.t - inc.t0 > 240) this.resolve(inc, 'unattended'); continue; }
      this.pending.splice(this.pending.indexOf(inc), 1); inc.state = 'dispatched';
      cand.slice(0, want).forEach(({ v, c }, k) => {
        let sc = scene;
        if (k) { const e = scene.rp.edge, t = scene.rp.t + (scene.rp.t > 10 ? -9 : 9) * k, tt = Math.max(0, Math.min(e.len, t)); sc = { ...scene, rp: { edge: e, t: tt, x: e.a.x + e.dx * tt, z: e.a.z + e.dz * tt } }; }
        this.send(v, inc, sc, c);
      });
    }
  }
  send(v, inc, scene, cost) {
    v.busy = inc; inc.units.push(v); v.lights = true; this.stats.dispatched++;
    this.task(v, `respond:${inc.type}`);
    bus.emit('incident:dispatched', { id: inc.id, unit: v.id, type: inc.type, depotId: v.depot.id, driverAgentId: v.driverAgentId, eta: cost / 9 });
    this.note(`${inc.id} → ${v.id}`);
    const [lo, hi] = ON_SCENE[inc.type];
    const steps = [
      ...(inc.units.length > 1 ? [{ wait: 3.5 * (inc.units.length - 1) }] : []), // second engine rolls out behind the first
      ...this.legsTo(() => scene),
      { call: (q) => { q.task = 'onScene'; if (inc.state !== 'arrived') { inc.state = 'arrived'; inc.tArr = this.t; this.stats.arrived++; bus.emit('incident:arrived', { id: inc.id, unit: q.id, pos: q.pos.clone() }); } } },
      { wait: lo + this.rng() * (hi - lo) },
    ];
    if (inc.type === 'medical') { // patient on board: back to the hospital with the beacons on, hand over, then resolve
      steps.push({ call: (q) => this.task(q, 'transport') }, ...this.legsTo(() => this.destFacility(v.depot, v)), { call: (q) => { q.lights = false; } }, { wait: 12 }, { call: (q) => this.unitDone(inc, q) });
    } else {
      steps.push({ call: (q) => { q.lights = false; this.unitDone(inc, q); this.task(q, 'return'); } }, ...this.homeLegs(v));
    }
    steps.push({ call: (q) => { q.busy = null; } });
    // a patrol car out on its beat goes straight from where it is
    v.run(steps);
  }
  unitDone(inc, v) { inc.done++; if (inc.done >= inc.units.length) this.resolve(inc, 'ok'); }
  resolve(inc, how) {
    if (inc.state === 'resolved') return;
    const i = this.pending.indexOf(inc); if (i >= 0) this.pending.splice(i, 1);
    inc.state = 'resolved'; inc.how = how; this.stats.resolved++;
    bus.emit('incident:resolved', { id: inc.id, type: inc.type, outcome: how });
    this.note(`${inc.id} resolved (${how})`);
    setTimeout(() => this.incidents.delete(inc.id), 60000);
  }

  // ------------------------------------------------------------------ refuse rounds
  binStops(v, n = 8) {
    const homes = (this.world.pois.home || []).filter((p) => p?.pos); if (!homes.length) return [];
    const r = mulberry(this.day() * 977 + v.uid);
    const seed = homes[Math.floor(r() * homes.length)].pos;
    const near = homes.map((h) => ({ h, d: Math.hypot(h.pos.x - seed.x, h.pos.z - seed.z) + r() * 30 })).sort((a, b) => a.d - b.d);
    const stops = [], taken = this.vehicles.filter((q) => q !== v && q.type === 'refuse' && q.round).flatMap((q) => q.round);
    for (const { h } of near) {
      const rp = this.net.nearest(h.pos.x, h.pos.z, { maxD: 30 }); if (!rp) continue;
      if (stops.some((s) => Math.hypot(s.rp.x - rp.x, s.rp.z - rp.z) < 28) || taken.some((s) => Math.hypot(s.rp.x - rp.x, s.rp.z - rp.z) < 45)) continue; // the other crew's streets
      stops.push({ rp, pos: h.pos }); if (stops.length >= n) break;
    }
    // greedy nearest-neighbour order from the depot
    const out = []; let cur = v.depot.pos;
    while (stops.length) { let bi = 0, bd = 1e9; stops.forEach((s, i) => { const d = Math.hypot(s.rp.x - cur.x, s.rp.z - cur.z); if (d < bd) { bd = d; bi = i; } }); const s = stops.splice(bi, 1)[0]; out.push(s); cur = s.rp; }
    return out;
  }
  refuseRound(v) {
    const stops = this.binStops(v); if (!stops.length) return false;
    v.round = stops;
    v.busy = { kind: 'round' }; v.lastRound = this.day(); this.task(v, 'refuseRound'); this.stats.rounds++;
    const steps = [];
    stops.forEach((s, i) => steps.push(...this.legsTo(() => ({ rp: s.rp, kerb: 0.9 }), { vmax: 7 }), { call: (q) => { this.stats.binStops++; bus.emit('service:stop', { vehicleId: q.id, kind: 'garbage', pos: q.pos.clone(), stop: i, of: stops.length, driverAgentId: q.driverAgentId }); } }, { wait: 7 }));
    steps.push(...this.homeLegs(v), { call: (q) => this.task(q, 'tipping') }, { wait: 15 }, { call: (q) => { q.busy = null; q.round = null; bus.emit('service:roundComplete', { vehicleId: q.id, kind: 'garbage', stops: stops.length }); } });
    v.run(steps); return true;
  }

  // ------------------------------------------------------------------ freight
  sinksFor(v) {
    const F = [...this.depots.values()], P = this.world.pois || {}, fac = (k) => (this.world.facilities ? [...this.world.facilities.values()].filter((p) => p.kind === k && p.pos) : (P[k] || []));
    const asT = (p, kind) => ({ id: p.id ?? `${kind}@${p.pos.x | 0},${p.pos.z | 0}`, kind, pos: p.pos, dep: F.find((d) => d.id === p.id) || (p.vehicleBays?.length ? this.sinkDepot(p) : null) });
    const pick = (list) => list.filter((p) => p?.pos);
    switch (v.type) {
      case 'container': return [...fac('warehouse').map((p) => asT(p, 'warehouse')), ...pick(P.factory || []).map((p) => asT(p, 'factory'))];
      case 'freight': return [...pick(P.factory || []).map((p) => asT(p, 'factory')), ...fac('supermarket').map((p) => asT(p, 'supermarket')), ...fac('port').map((p) => asT(p, 'port'))];
      case 'reefer': return [...fac('supermarket').map((p) => asT(p, 'supermarket')), ...pick(P.food || []).map((p) => asT(p, 'food')), ...fac('hotel').map((p) => asT(p, 'hotel'))];
      default: return [...fac('supermarket').map((p) => asT(p, 'supermarket')), ...pick(P.shop || []).map((p) => asT(p, 'shop')), ...pick(P.cafe || []).map((p) => asT(p, 'cafe')), ...pick(P.food || []).map((p) => asT(p, 'food'))];
    }
  }
  freightTrip(v) {
    const sinks = this.sinksFor(v).filter((s) => s.id !== v.depot.id); if (!sinks.length) return false;
    const to = sinks[Math.floor(this.rng() * sinks.length)];
    const cargo = { container: 'container', freight: 'parts', reefer: 'chilled', delivery: 'goods' }[v.type] || 'goods';
    v.busy = { kind: 'freight', to }; this.task(v, 'loading');
    const dest = () => (to.dep ? this.destFacility(to.dep, v) : this.destPoint(to.pos, { kerb: KERB }));
    const port = v.depot.kind === 'port';
    v.run([
      { call: (q) => { if (port) this.crane(v.depot, 1); } }, { wait: port ? 14 : 10 },
      { call: (q) => { q.cargo = cargo; if (port) this.crane(v.depot, 0); bus.emit('freight:depart', { vehicleId: q.id, from: q.depot.id, to: to.id, toKind: to.kind, cargo, driverAgentId: q.driverAgentId }); this.task(q, 'delivering'); } },
      ...this.legsTo(dest),
      { wait: 12 },
      { call: (q) => { q.cargo = null; this.stats.deliveries++; bus.emit('freight:delivered', { vehicleId: q.id, from: q.depot.id, to: to.id, toKind: to.kind, cargo, pos: q.pos.clone(), driverAgentId: q.driverAgentId }); this.task(q, 'return'); } },
      ...this.homeLegs(v),
      { call: (q) => { q.busy = null; } },
    ]);
    return true;
  }
  crane(dep, on) { dep.craneOn = on; }
  /** Delivery docks of a facility without its own fleet (supermarket, hotel…): bays usable by visiting vans. */
  sinkDepot(p) { this.sinks ??= new Map(); if (!this.sinks.has(p.id)) { const d = new Depot(this, p); if (!d.rp && d.bays.length) d.rp = d.bays[0].rp; this.sinks.set(p.id, d.rp ? d : null); if (d.rp) this.paveDriveways(d); } return this.sinks.get(p.id); }

  /** Paved driveways where a bay's exit (bay → apron → road, the route vehicles actually drive) crosses grass:
   *  one ground-hugging ribbon mesh per depot, ending at the road edge. Purely visual (the nav grid is untouched:
   *  grass and paving are both walkable). */
  paveDriveways(d) {
    const G = this.world?.ground; if (!G || !d.bays.length || this.paved?.has(d.id)) return;
    (this.paved ??= new Set()).add(d.id);
    const soft = new Set([S.GRASS, S.PARK, S.SAND]), hard = new Set([S.ROAD, S.BRIDGE]), HW = 1.9;
    const pos = [], idx = [];
    for (const b of d.bays) {
      if (!b.rp) continue;
      const [ax, az] = d.apron(b), pts = [[b.x, b.z], [ax, az], [b.rp.x, b.rp.z]], samp = [];
      for (let i = 0; i < 2; i++) {
        const [x0, z0] = pts[i], [x1, z1] = pts[i + 1], L = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(L / 0.9));
        for (let k = i ? 1 : 0; k <= n; k++) samp.push([x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n]);
      }
      let end = samp.length, start = -1;
      for (let k = 0; k < samp.length; k++) { const c = G.classAt(samp[k][0], samp[k][1]); if (start < 0 && soft.has(c)) start = Math.max(0, k - 1); if (k > 1 && hard.has(c)) { end = k + 1; break; } }
      if (start < 0 || end - start < 2) continue; // the exit never crosses grass
      const run = samp.slice(start, Math.min(end, samp.length)), base = pos.length / 3;
      for (let k = 0; k < run.length; k++) {
        const [x, z] = run[k], [px, pz] = run[Math.max(0, k - 1)], [nx, nz] = run[Math.min(run.length - 1, k + 1)];
        let tx = nx - px, tz = nz - pz; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        for (const sd of [-1, 1]) { const qx = x - tz * HW * sd, qz = z + tx * HW * sd; pos.push(qx, G.heightAt(qx, qz) + 0.04, qz); }
        if (k) { const i0 = base + (k - 1) * 2; idx.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2); } // CCW from above
      }
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx);
    geo.computeVertexNormals(); geo.computeBoundingSphere();
    this.driveMat ??= new THREE.MeshStandardMaterial({ color: '#77736c', roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const m = new THREE.Mesh(geo, this.driveMat); m.receiveShadow = true; m.castShadow = false; m.matrixAutoUpdate = false; m.name = `driveway:${d.id}`;
    this.scene.add(m);
  }

  // ------------------------------------------------------------------ per-frame
  update(dt, ctx = {}) {
    this.t += dt;
    if ((this.checkT -= dt) <= 0) { this.checkT = 5; this.scan(); }
    if (!this.vehicles.length) return;
    if (ctx.hour != null) this.clock = { hour: ctx.hour, day: ctx.day ?? this.clock?.day ?? 1 };
    const hour = this.hour(), focus = ctx.focus || null, R = ctx.radius || 1e9;
    let dh = ctx.gameHours; if (dh == null) { const dn = game()?.dayNight; dh = dn ? (dt * dn.timeScale) / dn.secondsPerHour : 0; }
    // crew requests (people agent may subscribe after us; repeat for the unassigned every minute)
    if ((this.crewT -= dt) <= 0) { this.crewT = 60; for (const v of this.vehicles) if (v.driverAgentId == null) bus.emit('vehicle:crewAssign', { vehicleId: v.id, role: v.role, depotId: v.depot.id, type: v.type }); }
    // incident generator (seeded Poisson process in game time)
    if (this.generate && dh > 0) {
      const night = hour < 5 || hour > 21;
      const active = [...this.incidents.values()].filter((i) => i.state !== 'resolved').length;
      for (const type of Object.keys(RATE)) if (active < 3 && this.free(UNIT_FOR[type]).length && this.rng() < RATE[type][night ? 1 : 0] * dh) this.trigger(type);
    }
    if (this.pending.length && (this.dispT = (this.dispT || 0) - dt) <= 0) { this.dispT = 2; this.dispatch(); }
    // daily rounds / freight
    for (const v of this.vehicles) {
      if (v.busy || v.state !== 'park') continue;
      if (v.type === 'refuse') { const start = 7 + v.depot.fleet.indexOf(v) * 1.5; if (hour >= start && hour < 15 && v.lastRound !== this.day()) this.refuseRound(v); }
      else if (['freight', 'delivery', 'reefer', 'container'].includes(v.type) && hour >= 6 && hour < 20) { if ((v.idleT = (v.idleT ?? 10) - dt) <= 0) { v.idleT = 20 + this.rng() * 50; this.freightTrip(v); } }
      else if (v.type === 'cityBus' || v.type === 'schoolBus') this.buses?.maybeDepart(v, hour);
      else if (v.type === 'patrol' && v.state === 'park') { if ((v.idleT = (v.idleT ?? 4 + v.depot.fleet.indexOf(v) * 25) - dt) <= 0) { v.idleT = 0; this.patrol(v); } }
    }
    for (const v of this.vehicles) { v.tick(dt); v.far = focus ? Math.abs(v.pos.x - focus.x) + Math.abs(v.pos.z - focus.z) > R : false; }
    // doors & cranes
    for (const d of [...this.depots.values(), ...(this.sinks?.values() || [])]) {
      if (!d) continue;
      for (const dr of d.dyn.doors) {
        // open while held (a vehicle leaving / just parked) or while a fleet vehicle drives within 14 m of it
        dr.hold = Math.max(0, (dr.hold || 0) - dt);
        const goal = dr.hold > 0 || this.vehicles.some((v) => v.state === 'drive' && Math.abs(v.pos.x - dr.wp.x) + Math.abs(v.pos.z - dr.wp.z) < 16) ? 1 : 0;
        if (Math.abs(dr.k - goal) < 1e-3) continue;
        dr.k += Math.sign(goal - dr.k) * Math.min(Math.abs(goal - dr.k), dt / 1.6);
        const e = smooth(dr.k);
        if (typeof dr.o.userData?.setOpen === 'function') dr.o.userData.setOpen(e);
        else if (dr.slide) dr.o.position.x = dr.base.x + dr.slide * e;
        else dr.o.position.y = dr.base.y + dr.lift * e;
      }
      if (d.dyn.crane.length && d.craneOn) { // the quay crane only works while a truck is being loaded
        d.craneT = (d.craneT || 0) + dt * 2.2;
        for (const o of d.dyn.crane) {
          if (typeof o.userData.update === 'function') { o.userData.update(d.craneT); continue; }
          o.userData.base ??= { ry: o.rotation.y, x: o.position.x, y: o.position.y };
          const tag = `${o.userData.kind || ''} ${o.name}`.toLowerCase(), ph = Math.sin(d.craneT * 0.45);
          if (/trolley/.test(tag)) o.position.x = o.userData.base.x + ph * 4;
          else if (/spreader|hoist/.test(tag)) o.position.y = o.userData.base.y - (0.5 + 0.5 * Math.sin(d.craneT * 0.9)) * 3;
          else o.rotation.y = o.userData.base.ry + ph * 0.6;
        }
      }
    }
  }

  /** After the TransportManager moved everything: write instance matrices. */
  sync(t) {
    if (!this.vehicles.length) return;
    this.mesh.sync();
    this.bars.sync(this.vehicles, t);
    if (this.containers) {
      const m = new THREE.Matrix4(), z = new THREE.Matrix4().makeScale(0, 0, 0), l = new THREE.Matrix4().makeTranslation(0, 0.62, -0.55);
      this.cList.forEach((v) => this.containers.setMatrixAt(v.cslot, v.cargo ? m.makeRotationY(v.heading).setPosition(v.pos).multiply(l) : z));
      this.containers.instanceMatrix.needsUpdate = true;
    }
  }

  inYard(x, z) {
    for (const d of this.depots.values()) { const b = d.poi.aabb, p = d.poi.plot || d.poi.facility?.plot; if (b && x > b.minX - 2 && x < b.maxX + 2 && z > b.minZ - 2 && z < b.maxZ + 2) return true; if (!b && p && Math.abs(x - p.x) < p.w / 2 + 6 && Math.abs(z - p.z) < p.d / 2 + 6) return true; }
    for (const p of this.world.facilities?.values() || []) { const b = p.aabb; if (b && x > b.minX - 2 && x < b.maxX + 2 && z > b.minZ - 2 && z < b.maxZ + 2) return true; }
    return false;
  }
  note(s) { this.log.push(`[${this.hour().toFixed(2)}] ${s}`); if (this.log.length > 80) this.log.shift(); }

  /** Debug: samples every active route; counts points inside blockers / off the drivable surface. */
  audit() {
    const W = this.world, g = W.ground, bad = { blocked: 0, offRoad: 0, samples: 0, where: [] };
    const ok = new Set([S.ROAD, S.BRIDGE, S.WALK, S.PLAZA, S.COBBLE, S.GRAVEL]);
    for (const v of this.vehicles) {
      const r = v.route; if (!r) continue;
      for (let i = 0; i < r.n; i += 2) {
        const x = r.x[i], z = r.z[i], s = i * r.ds; bad.samples++;
        if (s < 9 || s > r.length - 9) continue; // bay connectors at the ends
        if (this.inYard(x, z)) continue; // facility forecourts / yards
        if (W.blockers.some((b) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ && !this.statics.some((q) => q.box === b))) { bad.blocked++; bad.where.push([v.id, x | 0, z | 0, 'blk']); }
        const c = g.classAt(x, z); if (!ok.has(c) && !(W.crossings || []).some((q) => Math.hypot(q.x - x, q.z - z) < 10)) { bad.offRoad++; bad.where.push([v.id, x | 0, z | 0, c]); }
      }
    }
    bad.where = bad.where.slice(0, 20);
    return bad;
  }
}
