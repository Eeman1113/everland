// =====================================================================================================
// EmploymentManager.js — turns the town's places into employers with job slots and hires residents.
//
//  build()  one Workplace per POI of every workplace kind an occupation names. Facility kinds come from
//           world.pois[kind] (infrastructure registry, foundation agent); a kind with no POI yields 0 slots,
//           so nobody is ever hired into an empty workplace. Slots per POI = occupation.per scaled by the
//           facility's capacity.staff, capped town-wide by occupation.max.
//  hire()   pass 1 fills one slot of every occupation that has any (so each job exists in town), pass 2 the
//           rest; the candidate living closest (from a deterministic sample) gets the job. Each worker gets a
//           unique staff spot, a shift from the occupation's templates, a rota offset, and — by task — a patrol
//           beat or a list of maintenance sites.
//  incidents  'incident:new' → nearby on-shift responders (police on foot always; medical/fire on foot only if
//           the vehicles agent did not dispatch a unit within ~3 s). 'incident:resolved' sends them back.
//  crew     'vehicle:crewAssign' / 'vehicle:crewRelease' put drivers in / out of their vehicle.
// =====================================================================================================
import * as THREE from 'three';
import { OCCUPATIONS, KIND_ALIAS } from '../../data/occupations.js';
import { Workplace } from './Workplace.js';
import { Employer } from './Employer.js';
import { rng } from '../../world/procedural/kit.js';
import { bus } from '../../core/EventBus.js';

const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const RESPONDERS = { police: 2, medical: 2, fire: 3 };
const AT_DEPOT = new Set(['standby', 'loading', 'tipping', 'idle', 'parked']);

export class EmploymentManager {
  constructor(mgr) {
    this.mgr = mgr; this.world = mgr.world; this.nav = mgr.nav;
    this.workplaces = new Map(); // kind → [Workplace]
    this.employers = new Map();
    this.slotsByOcc = new Map(); // occId → [{ wp, n }]
    this.pending = new Map();    // incident id → { inc, t, vehicle }
    this.offs = [];
    this.offs.push(bus.on('incident:new', (inc) => { if (inc?.id != null && inc.pos) this.pending.set(inc.id, { inc, t: performance.now(), vehicle: false }); }));
    this.offs.push(bus.on('incident:dispatched', (e) => { const p = this.pending.get(e?.id); if (p) p.vehicle = true; }));
    this.offs.push(bus.on('incident:resolved', (e) => this.resolve(e?.id)));
    this.offs.push(bus.on('vehicle:crewAssign', (e) => this.crewAssign(e)));
    this.offs.push(bus.on('vehicle:crewRelease', (e) => this.crewRelease(e)));
    this.offs.push(bus.on('vehicle:task', (e) => this.vehicleTask(e)));
    this.vehicles = new Map(); // vehicleId → { role, depotId, agent }
  }

  dispose() { for (const f of this.offs) f(); this.offs = []; }

  // ------------------------------------------------------------------ workplaces
  poisFor(kind) {
    const W = this.world, P = W.pois, ok = (p) => p && p.pos && Number.isFinite(p.pos.x);
    let list;
    switch (kind) {
      case 'factory': list = P.factory.filter((f) => f.factory); break;
      case 'project': { // spread studio jobs over the districts (deterministic order)
        list = P.factory.filter((f) => f.project && !f.factory).sort((a, b) => hashStr(String(a.id)) - hashStr(String(b.id))); break;
      }
      case 'lifeguardTower': list = this.beachPois().towers; break;
      case 'beachKiosk': list = this.beachPois().kiosks; break;
      case 'square': case 'park': list = (P[kind] || []).slice(0, 1); break;
      case 'commute': list = []; break;
      default: list = (KIND_ALIAS[kind] || [kind]).flatMap((k) => P[k] || []);
    }
    const seen = new Set(); // alias kinds may list the same building twice (gym ⇄ sportsHall)
    return list.filter((p) => { const k = p.id ?? p; if (!ok(p) || seen.has(p) || seen.has(k)) return false; seen.add(p); seen.add(k); return true; });
  }

  /** Lifeguard towers and beach kiosks (Beach.js layout) become real workplaces. */
  beachPois() {
    if (this._beach) return this._beach;
    const L = this.mgr.beachLife?.beach?.layout, nav = this.nav, towers = [], kiosks = [];
    const walkNear = (x, z, r0 = 1.2) => {
      for (let k = 0; k < 80; k++) { const ang = k * 2.399963, rr = r0 + 0.35 * Math.sqrt(k); const px = x + Math.cos(ang) * rr, pz = z + Math.sin(ang) * rr, c = nav.costAtWorld(px, pz); if (c > 0 && c < 3) return new THREE.Vector3(px, 0, pz); }
      return null;
    };
    (L?.towers || []).forEach((t, i) => {
      const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw), base = walkNear(t.x + fx * 2.4, t.z + fz * 2.4, 0.4); if (!base) return;
      const spots = [base]; for (let k = 0; k < 6; k++) { const s = walkNear(t.x + fx * (3 + k), t.z + fz * (3 + k) + (k % 2 ? 2 : -2), 0.5); if (s) spots.push(s); }
      towers.push({ id: `beach-tower-${i}`, kind: 'lifeguardTower', name: 'Lifeguard tower', pos: base, staffSpots: spots, perch: { x: t.x, y: t.y, z: t.z, yaw: t.yaw }, npcAt: [t.x, t.z] });
    });
    (L?.kiosks || []).forEach((k, i) => {
      const base = walkNear(k.counter.x, k.counter.z, 0.3); if (!base) return;
      kiosks.push({ id: `beach-kiosk-${i}`, kind: 'beachKiosk', name: 'Beach kiosk', pos: base, staffSpots: [base], perch: { x: k.x, y: null, z: k.z, yaw: k.yaw }, npcAt: [k.x, k.z] });
    });
    return (this._beach = { towers, kiosks });
  }

  build() {
    this.workplaces.clear(); this.employers.clear(); this.slotsByOcc.clear(); this._beach = null;
    const byKind = new Map();
    for (const occ of OCCUPATIONS) {
      if (occ.workplace === 'commute') continue;
      if (!byKind.has(occ.workplace)) byKind.set(occ.workplace, this.poisFor(occ.workplace).map((p, i) => new Workplace(p, occ.workplace, i)));
    }
    this.workplaces = byKind;
    // base staff per kind (sum of `per`) → capacity scaling
    const basePer = new Map(); for (const occ of OCCUPATIONS) basePer.set(occ.workplace, (basePer.get(occ.workplace) || 0) + occ.per);
    for (const occ of OCCUPATIONS) {
      const wps = byKind.get(occ.workplace) || []; const list = [];
      if (!wps.length) { this.slotsByOcc.set(occ.id, list); continue; }
      let total = 0;
      const want = wps.map((wp) => { const sc = wp.capacity ? Math.min(2.5, Math.max(0.5, wp.capacity / basePer.get(occ.workplace))) : 1; return Math.max(1, Math.round(occ.per * sc)); });
      // round robin so a town-wide cap spreads over the sites
      const n = wps.map(() => 0);
      for (let pass = 0; pass < 8 && total < occ.max; pass++) for (let i = 0; i < wps.length && total < occ.max; i++) if (n[i] < want[i]) { n[i]++; total++; }
      wps.forEach((wp, i) => { if (n[i]) { wp.addSlots(occ, n[i]); list.push({ wp, n: n[i] }); } });
      this.slotsByOcc.set(occ.id, list);
    }
    // employers: one per workplace (a public body / business), named after the place
    for (const wps of byKind.values()) for (const wp of wps) if (wp.slotCount) this.employers.set(wp.id, new Employer(wp.id, wp.name, wp.kind).add(wp));
  }

  // ------------------------------------------------------------------ hiring
  /** pool: employable residents (agents with status 'labour'); returns { hired, vacancies: [{ occ, wp }] } */
  hire(pool) {
    const r = rng(9001), M = this.mgr;
    const slots = [];
    for (const occ of OCCUPATIONS) for (const { wp, n } of this.slotsByOcc.get(occ.id) || []) for (let k = 0; k < n; k++) slots.push({ occ, wp, k, first: false });
    // pass 1: the first slot of every occupation; pass 2: everything else, interleaved by slot rank
    const seen = new Set();
    for (const s of slots) if (!seen.has(s.occ.id)) { seen.add(s.occ.id); s.first = true; }
    // essential round-the-clock services are staffed before the rest of the town (night nurses before a 4th shop assistant)
    const PRI = { health: 0, fire: 0, police: 0, utilities: 1, transit: 1, education: 1 };
    const pri = (o) => PRI[o.sector] ?? 2;
    // at equal rank, street-facing businesses (cafés, shops, food…) before the ~360 project studios' first desks, so the
    // shōtengai and the civic cafés are actually staffed (project slot counts are unchanged; commuters fill the rest)
    const studio = (s) => (s.wp.kind === 'project' ? 1 : 0);
    slots.sort((a, b) => (b.first - a.first) || (pri(a.occ) - pri(b.occ)) || (a.k - b.k) || (studio(a) - studio(b)));
    const avail = pool.slice(); const vacancies = [];
    for (const s of slots) {
      if (!avail.length) { vacancies.push(s); continue; }
      let best = -1, bd = 1e18;
      for (let t = 0; t < Math.min(14, avail.length); t++) {
        const i = Math.floor(r() * avail.length), c = avail[i]; if (c.age < s.occ.minAge) continue;
        const d = (c.home.pos.x - s.wp.pos.x) ** 2 + (c.home.pos.z - s.wp.pos.z) ** 2; if (d < bd) { bd = d; best = i; }
      }
      if (best < 0) { vacancies.push(s); continue; }
      const a = avail[best]; avail[best] = avail[avail.length - 1]; avail.pop();
      this.assign(a, s.occ, s.wp, s.k);
    }
    return { left: avail, vacancies };
  }

  /** Give an agent a job: slot, shift, rota, staff spot, behaviour data. */
  assign(a, occ, wp, k) {
    const M = this.mgr, r = rng((hashStr(`${wp.id}:${occ.id}:${k}`) ^ 0x5bd1e995) >>> 0); r();
    wp.hire(a, occ); wp.employer?.hire(a);
    const shift = occ.shifts[k % occ.shifts.length];
    const job = { id: `${wp.id}:${occ.id}:${k}`, occ, wp, shift, rota: (k * 3 + (hashStr(wp.id + occ.id) % 7)) % 7, spot: null };
    a.job = job; a.occupation = occ; a.workPoi = wp.poi; a.status = a.status === 'inCommuter' ? 'inCommuter' : 'employed';
    a.vehicleRole = occ.vehicleRole || null; a.workplace = wp.poi;
    // the first counter worker of a shop / café / kiosk stands out front; colleagues work inside
    const front = ['shop', 'food', 'cafe', 'beachKiosk', 'station'].includes(wp.kind) && (occ.task === 'counter' || occ.task === 'kiosk') && !wp.staff.some((b) => b !== a && b.frontKeeper && b.job.shift === shift);
    a.frontKeeper = front || occ.task === 'kiosk';
    if (['shop', 'food', 'cafe'].includes(wp.kind)) job.spot = front ? M.keeperSpot(wp.poi) : null;
    else job.spot = wp.claimSpot(a, this.nav);
    if (wp.poi.perch) job.perch = wp.poi.perch;
    if (occ.task === 'patrol') job.beat = this.beat(wp, occ, r);
    if (occ.task === 'maintain' || occ.task === 'clean' || occ.task === 'garden') job.sites = this.sites(wp, occ, r);
    return job;
  }

  /** A walking loop: 5–6 public places around the workplace, ordered by angle so the beat is a loop. */
  beat(wp, occ, r) {
    const P = this.world.pois, c = wp.pos;
    let cand;
    if (occ.id === 'tourGuide') cand = [...P.shrine, ...P.garden.slice(0, 2), ...P.square.slice(0, 2), ...(P.museum || []), ...(P.port || []), ...P.river.slice(0, 3)];
    else if (occ.id === 'petCare') cand = [...P.park, ...P.bench.filter((b) => b.district === 'park')];
    else if (occ.id === 'safetyOfficer') cand = (wp.poi.spots || []).map((s) => ({ pos: s }));
    else cand = [...P.square, ...P.tramStop, ...P.shop, ...P.food, ...P.cafe, ...P.bench, ...P.park, ...P.station, ...P.yatai, ...(P.supermarket || []), ...(P.school || [])];
    const R = occ.id === 'tourGuide' ? 260 : 120;
    let near = cand.filter((p) => p.pos && Math.hypot(p.pos.x - c.x, p.pos.z - c.z) < R);
    if (near.length < 3) near = cand.filter((p) => p.pos).sort((a, b) => a.pos.distanceToSquared(c) - b.pos.distanceToSquared(c)).slice(0, 8);
    const pick = [];
    while (near.length && pick.length < 6) pick.push(near.splice(Math.floor(r() * near.length), 1)[0]);
    pick.sort((a, b) => Math.atan2(a.pos.z - c.z, a.pos.x - c.x) - Math.atan2(b.pos.z - c.z, b.pos.x - c.x));
    return pick.map((p) => new THREE.Vector3(p.pos.x, 0, p.pos.z));
  }

  /** Work sites for maintenance / cleaning / gardening jobs. */
  sites(wp, occ, r) {
    const W = this.world, P = W.pois, c = wp.pos;
    const own = [...wp.staffSpots, ...wp.visitorSpots];
    const around = () => { const out = []; for (let k = 0; k < 6; k++) { const ang = k * 1.047 + r(), rr = 3 + r() * 5; out.push(new THREE.Vector3(c.x + Math.cos(ang) * rr, 0, c.z + Math.sin(ang) * rr)); } return out; };
    const nearOf = (list, R, n) => {
      const L = list.filter((p) => p && Math.hypot(p.x - c.x, p.z - c.z) < R), out = [];
      while (L.length && out.length < n) out.push(L.splice(Math.floor(r() * L.length), 1)[0]);
      return out;
    };
    const street = () => [...P.bench, ...P.tramStop, ...P.square, ...P.yatai, ...P.shop, ...P.food, ...P.river, ...P.park].map((p) => p.pos);
    const id = occ.id;
    if (id === 'gardener') return P.garden.map((g) => g.pos.clone());
    if (id === 'beachCleaner') return nearOf((P.beach || []).filter((s) => s.type === 'walk' || s.type === 'towel').map((s) => s.pos), 120, 8);
    if (['trackWorker', 'signalTech', 'overheadTech'].includes(id)) {
      const pts = (W.crossings || []).map((x) => new THREE.Vector3(x.x + 4, 0, x.z + 4));
      const st = id === 'overheadTech' ? P.tramStop.map((s) => s.pos) : [];
      return nearOf([...pts, ...st], 400, 6);
    }
    if (['buildingInspector', 'fireInspector', 'architect'].includes(id)) return nearOf([...P.factory.map((f) => f.pos), ...P.shop.map((s) => s.pos), ...P.food.map((s) => s.pos)], 160, 6);
    if (['industrialElectrician', 'millwright', 'industrialCleaner'].includes(id) || wp.kind === 'factory') return [...(wp.poi.spots || []).map((s) => s.clone()), ...around()];
    if (['streetCleaner', 'roadWorker', 'constructionWorker', 'foreperson', 'carpenter', 'mason', 'painter', 'glazier', 'electrician', 'plumber',
      'civilEngineer', 'sewerWorker', 'waterNetworkTech', 'buildingTech', 'hazwasteTech'].includes(id)) {
      const s = nearOf(street(), 150, 7); return s.length ? s : around();
    }
    if (occ.task === 'garden') return own.length ? [...own, ...around()] : around();
    return own.length >= 3 ? own : [...own, ...around()];
  }

  /** All Beach.js scripted staff replaced by real lifeguards / kiosk attendants are retired (no duplicates). */
  retireScriptedBeachStaff() {
    const npcs = this.mgr.beachLife?.beach?.npcs || [];
    for (const wp of [...(this.workplaces.get('lifeguardTower') || []), ...(this.workplaces.get('beachKiosk') || [])]) {
      if (!wp.staff.length) continue;
      const [x, z] = wp.poi.npcAt;
      for (const n of npcs) if (Math.hypot(n.x - x, n.z - z) < 1.5) { n.day = [99, 99]; n.root.visible = false; }
    }
  }

  // ------------------------------------------------------------------ incidents & crews
  update() {
    if (!this.pending.size) return;
    const now = performance.now();
    for (const [id, p] of this.pending) {
      if (p.done) continue;
      const wait = p.inc.type === 'police' ? 0 : 3000;
      if (now - p.t < wait) continue;
      p.done = true;
      if (p.vehicle && p.inc.type !== 'police') continue; // a unit is on its way: its crew rides with it
      this.callout(p.inc);
    }
  }

  callout(inc) {
    const M = this.mgr, want = RESPONDERS[inc.type] || 2, cand = [];
    for (const a of M.agents) {
      if (!a.job || a.job.occ.respond !== inc.type || !a.onShift || a.callout || a.inCab || a.state === 'away') continue;
      if (a.job.occ.task === 'lifeguard' && Math.hypot(a.pos.x - inc.pos.x, a.pos.z - inc.pos.z) > 120) continue;
      cand.push([Math.hypot(a.pos.x - inc.pos.x, a.pos.z - inc.pos.z), a]);
    }
    cand.sort((p, q) => p[0] - q[0]);
    const pos = new THREE.Vector3(inc.pos.x, 0, inc.pos.z), out = [];
    for (const [, a] of cand.slice(0, want)) {
      a.callout = { id: inc.id, type: inc.type, pos, until: M.gameTime + 1.2 };
      M.interrupt(a); out.push(a);
    }
    if (out.length) bus.emit('incident:responders', { id: inc.id, agents: out.map((a) => a.id) });
    return out;
  }

  resolve(id) {
    this.pending.delete(id);
    for (const a of this.mgr.agents) if (a.callout?.id === id) { a.callout = null; this.mgr.interrupt(a); }
  }

  /**
   * Crew handshake with the vehicles agent (src/transport/Services.js):
   *   vehicle:crewAssign { vehicleId, role, depotId } (no agentId) = "who drives this?" → we pick an on-duty
   *   worker of that role (same depot first) and answer vehicle:crewAssigned { vehicleId, agentId }.
   *   vehicle:crewAssign carrying an agentId (legacy / explicit) puts that agent straight in the cab.
   *   vehicle:task { vehicleId, driverAgentId, task } — out on a job: the driver rides in the cab (hidden);
   *   back at the depot (standby / loading / tipping): the driver steps out at the depot.
   *   At clock-out the vehicle is handed to a colleague on the next shift.
   */
  crewAssign(e) {
    if (!e || e.vehicleId == null) return;
    if (e.agentId != null || e.driverAgentId != null) { // explicit: put this agent in the cab
      const a = this.mgr.agents[e.agentId ?? e.driverAgentId]; if (a) { this.link(a, e.vehicleId, e.role, e.depotId); this.enterCab(a); } return;
    }
    const v = this.vehicles.get(e.vehicleId) || { role: e.role, depotId: e.depotId, agent: null };
    v.role = e.role; v.depotId = e.depotId; this.vehicles.set(e.vehicleId, v);
    if (v.agent && v.agent.linkedVehicle === e.vehicleId) { bus.emit('vehicle:crewAssigned', { vehicleId: e.vehicleId, agentId: v.agent.id, uid: v.agent.uid }); return; }
    const a = this.pickCrew(v.role, v.depotId); if (!a) return;
    this.link(a, e.vehicleId, v.role, v.depotId);
    bus.emit('vehicle:crewAssigned', { vehicleId: e.vehicleId, agentId: a.id, uid: a.uid });
  }

  /** Occupations that can crew a vehicle role (the vehicles agent uses occupation ids; a few aliases). */
  rolesFor(role) {
    const R = { policePatrolOfficer: ['trafficOfficer', 'patrolOfficer'], paramedic: ['paramedic', 'emt'], firefighter: ['firefighter', 'crewLeader'],
      garbageCollector: ['garbageCollector'], truckDriver: ['truckDriver'], deliveryDriver: ['deliveryDriver', 'truckDriver'] };
    return R[role] || [role];
  }

  pickCrew(role, depotId) {
    const ids = this.rolesFor(role); let best = null, bs = -1;
    for (const a of this.mgr.agents) {
      if (!a.job || !ids.includes(a.job.occ.id) || a.linkedVehicle || a.state === 'away' || a.callout) continue;
      const sc = (a.onShift ? 4 : 0) + (String(a.job.wp.id) === String(depotId) ? 2 : 0) + (ids[0] === a.job.occ.id ? 1 : 0);
      if (sc > bs) { bs = sc; best = a; }
    }
    return best && best.onShift ? best : null;
  }

  link(a, vehicleId, role, depotId) {
    const v = this.vehicles.get(vehicleId) || { role, depotId, agent: null }; this.vehicles.set(vehicleId, v);
    if (v.agent && v.agent !== a) { this.exitCab(v.agent); v.agent.linkedVehicle = null; }
    v.agent = a; a.linkedVehicle = vehicleId;
    if (v.task) this.syncCab(a, v.task); // already out on a round / patrol: the new driver is aboard
  }

  vehicleTask(e) {
    if (e?.vehicleId == null) return;
    const v = this.vehicles.get(e.vehicleId) || { role: e.role, depotId: e.depotId, agent: null }; v.task = e.task; this.vehicles.set(e.vehicleId, v);
    const a = e.driverAgentId != null ? this.mgr.agents[e.driverAgentId] : v.agent; if (!a || a.linkedVehicle !== e.vehicleId) return;
    this.syncCab(a, e.task);
  }

  syncCab(a, task) {
    if (!task || AT_DEPOT.has(task)) this.exitCab(a); else if (a.onShift && a.state !== 'away') this.enterCab(a);
  }

  /** Off shift: hand the vehicle to a colleague who is on duty (or leave it unassigned until one is). */
  handOver(a) {
    const vid = a.linkedVehicle; if (vid == null) return;
    const v = this.vehicles.get(vid); this.exitCab(a); a.linkedVehicle = null; if (v) v.agent = null;
    const b = v && this.pickCrew(v.role, v.depotId);
    if (b) { this.link(b, vid, v.role, v.depotId); bus.emit('vehicle:crewAssigned', { vehicleId: vid, agentId: b.id, uid: b.uid }); }
  }

  enterCab(a) {
    if (a.inCab) return;
    this.mgr.endChat(a); if (a.goal?.beach) a.goal.beach.taken = null;
    a.vehicleId = a.linkedVehicle ?? true; a.state = 'riding'; a.inCab = true; a.slot = null; a.path = null; a.hop = null; a.tram = null; a.sky = null;
  }

  exitCab(a, pos) {
    if (!a?.inCab) return;
    a.inCab = false; a.vehicleId = null; a.state = 'idle';
    const p = pos || a.job?.spot || a.job?.wp.pos; if (p) { a.pos.set(p.x, 0, p.z); a.prev.copy(a.pos); }
    a.ghost = 0.3;
  }

  crewRelease(e) { const a = this.mgr.agents[e?.agentId]; if (a) this.exitCab(a, e.pos); }

  crewFor(role, poiId = null) {
    return this.mgr.agents.filter((a) => (a.vehicleRole === role || this.rolesFor(role).includes(a.job?.occ.id)) && a.onShift && !a.inCab && !a.linkedVehicle && !a.callout && a.state !== 'away' && (poiId == null || a.job.wp.id === String(poiId)));
  }

  // ------------------------------------------------------------------ reporting
  summary() {
    const byKind = {}; let slots = 0, filled = 0;
    for (const [kind, wps] of this.workplaces) {
      let s = 0, f = 0; for (const wp of wps) for (const x of wp.slots.values()) { s += x.cap; f += x.filled.length; }
      byKind[kind] = { pois: wps.length, slots: s, filled: f }; slots += s; filled += f;
    }
    return { slots, filled, byWorkplaceKind: byKind };
  }
}
