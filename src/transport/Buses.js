// =====================================================================================================
// Buses.js — Ever Bus (えばーバス): the city loops and the school / kindergarten bus runs.
//
//   Fleet    the Everland Bus Depot (busDepot facility) runs `cityBus` (bus-city.glb) and `schoolBus`
//            (bus-school.glb) ServiceVehicles (Services.js): they share the fleet's routing, instancing, crew
//            handshake (role busDriver, vehicle.driverAgentId) and every traffic rule (TrafficControl signals, box
//            and give-way rules, the wait-for-graph deadlock breaker) — a bus is just another routed road vehicle.
//   Stops    world.pois.busStop (World.busStops builds the shelters from src/data/buses.js). A bus pulls in to
//            the kerb (lane + BUS_KERB) with its centre on the stop point and dwells: at least DWELL_MIN s, longer
//            while anyone is still boarding / alighting (capped), and at a timing stop until the timetable says.
//            Dwelling it is a parked service vehicle: traffic behind overtakes it, it never stands in a junction.
//   Runs     run = { line, kind: city | am | pm, seq: [{ stop, len, hold? }], idx } — idx = the next stop to
//            serve. City buses lap their loop from service start to end (half a lap apart, holding at stops when they
//            bunch); a school bus leaves the depot on school days in time for its morning run (homes → school &
//            nursery), lays over by the campus, runs its afternoon run (nursery & school → homes) and is back at the
//            depot for the night, weekends and holidays. One bus at a time pulls out of / backs into the depot.
//   ETA      eta(stopId, lineId): real seconds until a bus of that line stands at the stop (Infinity: none due).
//            The citizens (AgentManager) only head for a stop when a bus is due about when they get there, and give
//            up and walk on when it does not come — nobody is ever stranded at a stop or on a bus.
// =====================================================================================================
import { bus } from '../core/EventBus.js';
import { BUS_LINES, BUS_KERB, BUS_PARKING, BUS_LAYOVER, DIRS } from '../data/buses.js';
import { schoolDay } from '../simulation/population/Demographics.js';
import { S } from '../world/Ground.js';
const S_ROAD = S.ROAD, S_BRIDGE = S.BRIDGE;

const V_EST = 3.4;        // average speed between stops incl. signals (the arterials are signalised), pulling in / out — soak-tuned
const DWELL_EST = 7;      // seconds per intermediate stop (ETA)
const DEAD_V = 3.0;       // deadhead speed for the departure margin (signals, the tram-3 crossing, queues)
const DWELL_MIN = 5, DWELL_MAX = 22;
const AT_STOP = 7;        // metres: a bus held short of its stop point (someone in the way) still serves it
const game = () => globalThis.__lala;

export class BusService {
  constructor(svc) {
    this.svc = svc; this.net = svc.net; this.world = svc.world;
    this.stops = new Map(); this.lines = new Map(); this.legs = new Map();
    this.stats = { runs: 0, laps: 0, stops: 0, boarded: 0, alighted: 0, evicted: 0, missed: 0 };
    for (const p of this.world.pois?.busStop || []) {
      const [dx, dz] = p.dir;
      const rp = this.net.nearest(p.x, p.z, { maxD: 4, heading: { x: dx, z: dz }, headingW: 40 });
      if (!rp) { console.warn(`[buses] stop ${p.id}: no road`); continue; }
      const e = rp.edge, dir = Math.sign(dx * e.dx + dz * e.dz) || 1;
      p.rp = { edge: e, t: rp.t, x: rp.x, z: rp.z, dir };
      const [kx, kz] = this.net.lanePoint(p.rp, dir, BUS_KERB); p.kerb = { x: kx, z: kz }; // where the bus centre stands
      this.stops.set(p.id, p);
    }
    const kerbSpots = (list) => list.map((q) => {
      const [dx, dz] = DIRS[q.dir], rp = this.net.nearest(q.x, q.z, { maxD: 4, heading: { x: dx, z: dz }, headingW: 40 }); if (!rp) return null;
      const dir = Math.sign(dx * rp.edge.dx + dz * rp.edge.dz) || 1, r = { edge: rp.edge, t: rp.t, x: rp.x, z: rp.z, dir };
      const [kx, kz] = this.net.lanePoint(r, dir, BUS_KERB); return { rp: r, dir: [dx, dz], kerb: { x: kx, z: kz }, busy: null, line: q.line || null };
    }).filter(Boolean);
    this.parking = kerbSpots(BUS_PARKING); this.layover = kerbSpots(BUS_LAYOVER);
    for (const L of BUS_LINES) {
      const line = { ...L, vehicles: [] };
      const ok = (ids) => ids.every((id) => this.stops.has(id));
      if (L.kind === 'city' && !ok(L.stops)) { console.warn(`[buses] line ${L.id}: missing stops`); continue; }
      if (L.kind === 'school' && !(ok(L.am.stops) && ok(L.pm.stops))) { console.warn(`[buses] line ${L.id}: missing stops`); continue; }
      this.lines.set(L.id, line);
    }
    for (const line of this.lines.values()) {
      if (line.kind === 'city') { line.lap = 0; line.cum = new Map(); line.lapLen = 0; const s = line.stops; for (let i = 0; i < s.length; i++) { line.cum.set(s[i], line.lapLen); const d = this.legLen(s[i], s[(i + 1) % s.length]); line.lapLen += d; line.lap += d / V_EST + DWELL_EST; } }
      else { // the morning timing stop: early enough to reach the last stop by am.at (estimated at timeScale 1)
        const s = line.am.stops; let t = 0; for (let i = 1; i < s.length; i++) t += this.legLen(s[i - 1], s[i]) / V_EST + DWELL_EST;
        line.am.hold = line.am.at - t / this.secPerHour1();
      }
    }
    console.info(`[buses] ${this.stops.size} stops, lines ${[...this.lines.values()].map((l) => l.kind === 'city' ? `${l.id} (lap ${l.lap.toFixed(0)} s)` : `${l.id} (am ${l.am.hold.toFixed(2)} → ${l.am.at}, pm ${l.pm.at})`).join(', ')}`);
  }

  secPerHour1() { return game()?.dayNight?.secondsPerHour ?? 30; }
  /** Real seconds until game hour h today (0 if past). */
  realUntil(h) { const dn = game()?.dayNight; const ts = Math.max(1, dn?.timeScale ?? 1); return Math.max(0, ((h - this.svc.hour()) * (dn?.secondsPerHour ?? 30)) / ts); }

  /** Driven length of the leg from stop a to stop b (cached: the roads never change). */
  legLen(a, b) {
    const k = `${a}>${b}`; if (this.legs.has(k)) return this.legs.get(k);
    const A = this.stops.get(a), B = this.stops.get(b);
    const r = A && B ? this.net.route(A.rp, B.rp, { noUturn: true, startExtra: BUS_KERB, endExtra: BUS_KERB }) : null;
    const L = r ? r.length : Infinity; this.legs.set(k, L); return L;
  }
  /** Deadhead length from where bus v stands (its bay / kerb) to a stop: the real route, cached per spot. */
  deadLen(v, stopId) {
    const k = `dead:${stopId}@${Math.round(v.pos.x)},${Math.round(v.pos.z)}`; if (this.legs.has(k)) return this.legs.get(k);
    const B = this.stops.get(stopId); let L = 600;
    if (B) {
      let start = null, pre = [];
      if (v.at?.kind === 'bay') { const b = v.at.bay; start = { ...b.rp, dir: 0 }; pre = [[b.x, b.z], v.depot.apron(b)]; }
      else start = v.at?.rp ? { ...v.at.rp, dir: v.at.dir ?? 0 } : v.roadPoint();
      const r = start && this.net.route(start, B.rp, { pre, noUturn: true, endExtra: BUS_KERB });
      if (r) L = r.length;
    }
    this.legs.set(k, L); return L;
  }
  attach(v) {
    const lines = [...this.lines.values()].filter((l) => (l.kind === 'city') === (v.type === 'cityBus'));
    const line = lines.find((l) => l.vehicles.length < l.buses); if (!line) return;
    v.line = line; v.lineSlot = line.vehicles.length; line.vehicles.push(v);
    v.riders = new Set(); v.boarding = new Set(); v.dwellingAt = null; v.trip = null; v.vmax = 8; v.bus = true;
  }

  /** A kerb parking place for a bus that finds no free depot bay (reserved for it). */
  parkSpot(v) {
    const p = this.parking.find((q) => q.busy === v) || this.parking.find((q) => !q.busy || q.busy.trip); if (!p) return null;
    p.busy = v; return p;
  }
  freeSpot(v) { for (const p of this.parking) if (p.busy === v) p.busy = null; }

  // ------------------------------------------------------------------ timetable
  /** Called by Services for a parked bus (not busy): leave the depot when the next run is due. */
  maybeDepart(v, hour) {
    const L = v.line; if (!L) return;
    const day = this.svc.day();
    if (this.gateBusy(v)) return; // one bus at a time through the depot gate (their exits cross)
    if (L.kind === 'city') {
      const [h0, h1] = L.hours, start = h0 + v.lineSlot * 0.3; // (each further bus starts 1/n of a lap round the loop)
      if (hour >= start && hour < h1 - 0.25 && v.cityDay !== day) this.startCity(v);
      return;
    }
    if (!schoolDay(day)) return;
    const am = L.am, pm = L.pm;
    // (cross-town deadheads meet signals and the tram-3 crossing: leave with a margin, then lay over at the first stop)
    if (v.amDay !== day && hour < am.at + 0.25 && this.realUntil(am.hold) <= this.deadLen(v, am.stops[0]) / DEAD_V + 25) return this.startSchool(v, 'am');
    if (v.pmDay !== day && hour >= am.at + 0.25 && hour < pm.at + 0.4 && this.realUntil(pm.at) <= this.deadLen(v, pm.stops[0]) / DEAD_V + (v.laidOver ? 6 : 25) && !this.yieldsTo(v, pm, hour)) return this.startSchool(v, 'pm'); // (from the campus layover: just in time, behind the other bus)
  }
  /** An earlier school run starting at the same stop has not left it yet: let it go first (one bus per stop). */
  yieldsTo(v, R, hour) {
    if (hour > R.at + 0.3) return false;
    const day = this.svc.day();
    for (const L of this.lines.values()) {
      if (L === v.line || L.kind !== 'school' || L.pm.at >= R.at || L.pm.stops[0] !== R.stops[0]) continue;
      for (const o of L.vehicles) if (o.pmDay !== day || (o.trip?.kind === 'pm' && o.trip.idx === 0)) return true;
    }
    return false;
  }

  /** Is another bus pulling out of / backing into the depot right now (within ~35 m of its gate, on the move)? */
  gateBusy(v) {
    const d = v.depot, g = d.rp; if (!g) return false;
    for (const o of this.svc.vehicles) {
      if (o === v || !o.bus || o.depot !== d || o.state !== 'drive') continue;
      if (Math.hypot(o.pos.x - g.x, o.pos.z - g.z) < 38 && (o.route?.reverse || o.s < 40 || o.trip == null)) return true;
    }
    return false;
  }
  seqOf(ids, firstLen, hold = null) {
    return ids.map((id, i) => ({ stop: this.stops.get(id), len: i ? this.legLen(ids[i - 1], id) : firstLen, hold: i === 0 ? hold : null }));
  }
  /** Where bus v starts its loop: the first bus at the stop nearest the depot (shortest deadhead), the others 1/n of
   *  the loop further round each. */
  startIndex(v) {
    const L = v.line, n = L.stops.length;
    if (L.k0 == null) { let best = 1e9; L.k0 = 0; L.stops.forEach((id, i) => { const d = this.deadLen(v, id); if (d < best) { best = d; L.k0 = i; } }); }
    return (L.k0 + Math.round((v.lineSlot * n) / Math.max(1, L.buses))) % n;
  }
  startCity(v) {
    const L = v.line, n = L.stops.length, k = this.startIndex(v);
    const ids = [...L.stops.slice(k), ...L.stops.slice(0, k)];
    v.cityDay = this.svc.day();
    v.trip = { line: L, kind: 'city', seq: this.seqOf(ids, this.deadLen(v, ids[0])), idx: 0, endIdx: Infinity, loop: true };
    this.begin(v, 'busRoute');
  }
  startSchool(v, which) {
    const L = v.line, R = L[which], day = this.svc.day();
    if (which === 'am') v.amDay = day; else v.pmDay = day;
    v.trip = { line: L, kind: which, seq: this.seqOf(R.stops, this.deadLen(v, R.stops[0]), which === 'am' ? R.hold : R.at), idx: 0, endIdx: R.stops.length - 1, loop: false };
    this.begin(v, 'schoolRun');
  }
  begin(v, task) {
    this.stats.runs++; this.freeSpot(v); for (const p of this.layover) if (p.busy === v) p.busy = null;
    v.busy = { kind: 'bus', line: v.line.id }; this.svc.task(v, task);
    v.run(this.stepsFrom(v, 0)); // (ServiceVehicle.run: the plan)
  }
  /** Plan steps for stops seq[i0..] of the run (a city lap appends itself again at its end). */
  stepsFrom(v, i0) {
    const run = v.trip, steps = [];
    const n = run.seq.length;
    for (let i = i0; i < (run.loop ? i0 + n : n); i++) {
      const e = run.seq[i % n], idx = i;
      steps.push({ call: (q) => { q.trip.idx = idx; if (!run.loop && this.hopeless(q)) { q.plan.length = 0; this.finish(q); } } });
      steps.push(...this.svc.legsTo(() => ({ rp: e.stop.rp, kerb: BUS_KERB }), { vmax: 8, noUturn: true }));
      steps.push({ call: (q) => this.atStop(q, e, idx) });
      steps.push({ go: (q) => (this.holdAt(q, e) ? { hold: 0.25 } : null) });
      steps.push({ call: (q) => this.leave(q, e, idx) });
      if (run.loop) steps.push({ call: (q) => { if (idx >= q.trip.endIdx) { q.plan.length = 0; this.finish(q); } } });
    }
    if (run.loop) steps.push({ call: (q) => { this.stats.laps++; if (q.trip) q.plan.push(...this.stepsFrom(q, i0 + n)); } });
    else steps.push({ call: (q) => this.finish(q) });
    return steps;
  }

  /** A school run so late it no longer makes sense (fast-forward, a long jam): with nobody aboard, give it up and go
   *  back to the depot — the waiting pupils see no bus due and walk. (With pupils aboard it always finishes.) */
  hopeless(v) {
    const t = v.trip, L = v.line, h = this.svc.hour(); if (!t || t.loop || v.riders.size) return false;
    if (t.kind === 'am') return h > L.am.at + 0.75 || h < L.am.hold - 7;
    return h > L.pm.at + 2 || h < L.pm.at - 7;
  }

  // ------------------------------------------------------------------ at a stop
  atStop(v, e, idx) {
    const k = e.stop.kerb;
    const off = Math.hypot(k.x - v.pos.x, k.z - v.pos.z);
    if (off > AT_STOP) {
      // held short behind another bus standing at the stop: wait, then pull up to it (a few tries)
      if (off < 30 && (v._retry = (v._retry || 0) + 1) <= 20) { v.plan.unshift({ wait: 1.5 }, ...this.svc.legsTo(() => ({ rp: e.stop.rp, kerb: BUS_KERB }), { vmax: 4, noUturn: true }), { call: (q) => this.atStop(q, e, idx) }); return; }
      v._retry = 0; v.dwellingAt = null; this.stats.missed++; return; // never got there
    }
    v._retry = 0;
    v.dwellingAt = e.stop.id; v.dwellT0 = this.svc.t; v._held = false; this.stats.stops++; v.trip.started = true;
    bus.emit('bus:arrive', { vehicleId: v.id, line: v.line.id, stop: e.stop.id, pos: v.pos.clone(), driverAgentId: v.driverAgentId });
  }
  /** Keep dwelling? min dwell, the timetable, then anyone still boarding / alighting (capped). */
  holdAt(v, e) {
    if (v.dwellingAt !== e.stop.id) return false;
    const el = this.svc.t - v.dwellT0;
    if (el < DWELL_MIN) return true;
    if (e.hold != null && this.svc.hour() < e.hold && this.svc.hour() > e.hold - 6) return true; // timing stop: wait for the timetable
    if (e.hold != null && !v._held) { v._held = true; v.dwellT0 = this.svc.t - DWELL_MIN; return true; } // (layover over: the dwell clock starts now)
    if (el > (v.trip.kind === 'city' ? DWELL_MAX : 45)) return false; // (a school bus waits longer for its pupils)
    if (this.busyAt(v, e.stop)) return true;
    // headway: a city bus that has caught up with the one ahead waits here a little (no bus bunching)
    return v.trip.kind === 'city' && el < DWELL_MIN + 14 && this.gapAhead(v) < 0.6 / Math.max(1, v.line.buses);
  }
  /** City line: how far (fraction of a lap) the next bus ahead of v is. */
  gapAhead(v) {
    const L = v.line, me = this.loopPos(v); if (me == null) return 1;
    let best = 1;
    for (const o of L.vehicles) { if (o === v || !o.trip) continue; const p = this.loopPos(o); if (p == null) continue; const f = (((p - me) % L.lapLen) + L.lapLen) % L.lapLen / L.lapLen; if (f > 0.005 && f < best) best = f; }
    return best;
  }
  /** Position (m) of a city bus along its line's loop (from the first stop), or null before its first stop. */
  loopPos(v) {
    const t = v.trip; if (!t || t.kind !== 'city' || !t.started) return null;
    const e = t.seq[t.idx % t.seq.length], c = v.line.cum.get(e.stop.id);
    const rem = v.dwellingAt === e.stop.id ? 0 : v.state === 'drive' && v.route && !v.route.reverse ? Math.max(0, v.route.length - v.s) : e.len;
    return c - Math.min(rem, e.len);
  }
  /** Someone still stepping on (walking to the door, or about to) or off at this stop? */
  busyAt(v, stop) {
    for (const a of v.boarding) if (!(a.state === 'walking' && a.boardBus === v)) v.boarding.delete(a);
    if (v.boarding.size) return true;
    for (const a of v.riders) { if (a.state !== 'riding' || a.tram !== v) { v.riders.delete(a); continue; } if (a.rideTo?.id === stop.id) return true; }
    for (const a of stop.waiters) {
      if (a.state !== 'waiting' || a.activity !== 'bus' || a.waitFor?.from !== stop) { stop.waiters.delete(a); continue; }
      if (a.waitFor.line === v.line.id && this.serves(v, stop.id, a.waitFor.to.id)) return true;
    }
    // … or hurrying to the stop for this bus, nearly there (a school bus waits for its pupils a little longer)
    for (const a of stop.coming || []) {
      const leg = a.legs?.[0];
      if (a.state !== 'walking' || (a.then !== 'buswait' && !a.pathPending) || leg?.from !== stop) { stop.coming.delete(a); continue; }
      if (leg.line === v.line.id && this.serves(v, stop.id, leg.to.id) && Math.hypot(a.pos.x - stop.pos.x, a.pos.z - stop.pos.z) < (leg.school ? 70 : 22)) return true;
    }
    return false;
  }
  leave(v, e, idx) {
    if (v.dwellingAt) bus.emit('bus:depart', { vehicleId: v.id, line: v.line.id, stop: e.stop.id, riders: v.riders.size });
    v.dwellingAt = null; v.trip.idx = idx + 1;
    // end of the service day: back to the depot from this stop
    const L = v.line; if (!v.trip.loop || v.trip.endIdx !== Infinity) return;
    const h = this.svc.hour(), over = h >= L.hours[1] - 0.05 || h < L.hours[0] - 0.5 || this.svc.day() !== v.cityDay; // (also across midnight, e.g. fast-forward)
    if (over) v.trip.endIdx = idx; // service over: this was the last stop (anyone still aboard steps off here)
  }
  finish(v) {
    const kind = v.trip?.kind;
    this.evict(v);
    v.trip = null; v.dwellingAt = null;
    // after the morning run: back to the depot if there is time before the afternoon run, else lay over by the campus
    const L = v.line, lay = kind === 'am' && L.kind === 'school' && v.pmDay !== this.svc.day() && this.layoverSpot(v);
    const roundTrip = Math.hypot(v.pos.x - v.depot.pos.x, v.pos.z - v.depot.pos.z) * 2.6; // (there and back, along the streets)
    if (lay && this.realUntil(L.pm.at) < roundTrip / DEAD_V + 60) {
      this.svc.task(v, 'layover');
      return v.run([...this.svc.legsTo(() => ({ rp: lay.rp, kerb: BUS_KERB }), { vmax: 8, noUturn: true }), { call: (q) => { q.busy = null; q.laidOver = true; } }]);
    }
    if (lay) lay.busy = null;
    this.svc.task(v, 'return');
    v.run([...this.svc.homeLegs(v), { call: (q) => { q.busy = null; q.laidOver = false; this.svc.task(q, 'standby'); } }]); // (new plan: the current one is dropped)
  }
  layoverSpot(v) {
    const p = this.layover.find((q) => q.busy === v) || this.layover.find((q) => !q.busy && (!q.line || q.line === v.line.id)); if (!p) return null;
    p.busy = v; return p;
  }
  /** Everyone still aboard steps off here (end of a run): they walk on to where they were going. */
  evict(v) {
    for (const a of v.riders) if (a.state === 'riding' && a.tram === v) { this.stats.evicted++; a._evict = true; }
  }

  // ------------------------------------------------------------------ queries (AgentManager)
  /** Does bus v (on its current trip) call at `fromId` (or stand there now) and then at `toId`? */
  serves(v, fromId, toId) { return !!v.trip && this.servesAhead(v.trip, fromId, toId); }
  /** A bus of `lineId` dwelling at stop `stopId` that goes on to `toId`. */
  at(stopId, lineId, toId) {
    const L = this.lines.get(lineId); if (!L) return null;
    for (const v of L.vehicles) if (v.dwellingAt === stopId && v.trip && (!toId || this.serves(v, stopId, toId))) return v;
    return null;
  }
  /** Real seconds until a bus of `lineId` stands at stop `stopId` and will go on to `toId` (Infinity: none due). */
  eta(stopId, lineId, toId = null) {
    const L = this.lines.get(lineId); if (!L) return Infinity;
    let best = Infinity;
    for (const v of L.vehicles) best = Math.min(best, this.etaOf(v, stopId, toId));
    return best;
  }
  etaOf(v, stopId, toId) {
    const run = v.trip;
    if (!run) return this.parkedEta(v, stopId, toId);
    if (toId && !this.servesAhead(run, stopId, toId)) return Infinity;
    const n = run.seq.length, last = run.loop ? Math.min(run.endIdx, run.idx + n) : n - 1;
    let t = 0;
    for (let i = run.idx; i <= last; i++) {
      const e = run.seq[i % n];
      if (i === run.idx) {
        if (v.dwellingAt === e.stop.id) { if (e.stop.id === stopId) return 0; t += Math.max(0, DWELL_MIN - (this.svc.t - v.dwellT0)) + (e.hold != null ? this.realUntil(e.hold) : 0); continue; }
        t += (v.state === 'drive' && v.route && !v.route.reverse ? Math.max(0, v.route.length - v.s) : e.len) / V_EST;
      } else t += e.len / V_EST;
      if (e.hold != null) t = Math.max(t, this.realUntil(e.hold));
      if (e.stop.id === stopId) return t;
      t += DWELL_EST;
    }
    return Infinity;
  }
  /** { eta, until }: real seconds until a bus of the line stands at the stop, and until it will have left again
   *  (its timetable hold, else the minimum dwell) — a walker who cannot reach the stop before `until` stays away. */
  due(stopId, lineId, toId = null) {
    const L = this.lines.get(lineId); let best = { eta: Infinity, until: -Infinity };
    if (!L) return best;
    for (const v of L.vehicles) {
      const eta = this.etaOf(v, stopId, toId); if (!Number.isFinite(eta)) continue;
      let until = eta + DWELL_MIN;
      if (v.trip && v.dwellingAt === stopId) { const e = v.trip.seq[v.trip.idx % v.trip.seq.length]; until = Math.max(0, DWELL_MIN - (this.svc.t - v.dwellT0)) + (e.hold != null ? this.realUntil(e.hold) : 0) + 2; }
      else { const e = this.seqEntry(v, stopId); if (e?.hold != null) until = Math.max(until, this.realUntil(e.hold) + DWELL_MIN); }
      if (until > best.until) best = { eta, until };
    }
    return best;
  }
  seqEntry(v, stopId) {
    if (v.trip) return v.trip.seq.find((e) => e.stop.id === stopId) || null;
    const L = v.line; if (L.kind !== 'school') return null;
    const R = v.amDay !== this.svc.day() ? L.am : L.pm, i = R.stops.indexOf(stopId);
    return i === 0 ? { hold: R === L.am ? R.hold : R.at } : null;
  }
  /** toId comes after stopId in the remainder of the run (within one lap). */
  servesAhead(run, stopId, toId) {
    const n = run.seq.length, last = run.loop ? Math.min(run.endIdx, run.idx + 2 * n) : n - 1;
    let seen = false;
    for (let i = run.idx; i <= last; i++) { const id = run.seq[i % n].stop.id; if (seen && id === toId) return true; if (id === stopId) seen = true; }
    return false;
  }
  /** A bus waiting at the depot for its next run: ETA from the timetable (only for runs due within the hour). */
  parkedEta(v, stopId, toId) {
    const L = v.line, hour = this.svc.hour(), day = this.svc.day();
    let ids, hold, start;
    if (L.kind === 'city') {
      if (v.state !== 'park' || hour >= L.hours[1] - 0.25 || v.cityDay === day) return Infinity;
      const k = this.startIndex(v);
      ids = [...L.stops.slice(k), ...L.stops.slice(0, k)]; start = L.hours[0] + v.lineSlot * 0.3; hold = null;
    } else {
      if (!schoolDay(day) || v.state !== 'park') return Infinity;
      if (v.amDay !== day && hour < L.am.at + 0.25) { ids = L.am.stops; hold = L.am.hold; start = null; }
      else if (v.pmDay !== day && hour < L.pm.at + 0.4) { ids = L.pm.stops; hold = L.pm.at; start = null; }
      else return Infinity;
    }
    const i0 = ids.indexOf(stopId); if (i0 < 0) return Infinity;
    if (toId && ids.indexOf(toId, i0 + 1) < 0 && !(L.kind === 'city' && ids.includes(toId))) return Infinity;
    const dead = this.deadLen(v, ids[0]) / V_EST;
    let t = start != null ? this.realUntil(start) + dead : Math.max(this.realUntil(hold), dead);
    for (let i = 1; i <= i0; i++) t += DWELL_EST + this.legLen(ids[i - 1], ids[i]) / V_EST;
    return t > 600 ? Infinity : t;
  }
  /** Ride time estimate (s) from stop a to stop b on a line (along its stop order). */
  rideTime(lineId, a, b) {
    const L = this.lines.get(lineId); if (!L) return Infinity;
    const ids = L.kind === 'city' ? L.stops : null; if (!ids) return Infinity;
    const n = ids.length, i0 = ids.indexOf(a), i1 = ids.indexOf(b); if (i0 < 0 || i1 < 0 || i0 === i1) return Infinity;
    let t = 0; for (let i = i0; i % n !== i1 || i === i0; i++) { t += this.legLen(ids[i % n], ids[(i + 1) % n]) / V_EST + DWELL_EST; if (i - i0 > n) return Infinity; }
    return t;
  }
  /** Front-door point of bus v on its kerb side (where people step on / off). */
  door(v, out = {}) {
    const f = v.fwd, half = (v.size?.z ?? 9.6) / 2, w = (v.size?.x ?? 2.6) / 2 + 0.75;
    const lx = f.z, lz = -f.x; // left of travel (keep left: the kerb side)
    out.x = v.pos.x + f.x * (half - 1.6) + lx * w; out.z = v.pos.z + f.z * (half - 1.6) + lz * w;
    return out;
  }
  /** Clearance check (run at start-up, logged): at every stop and depot bay the bus's footprint (+ margin) must stay
   *  on the carriageway (stops) and clear of every blocker, instanced prop (lamps, trees, signal poles, crates…) and
   *  static kerb obstacle. Returns the list of conflicts (empty = all clear). */
  audit(margin = 0.25) {
    const W = this.world, g = W.ground, out = [];
    const sizes = { cityBus: [2.6, 9.6], schoolBus: [2.45, 7.6] };
    const obb = (x, z, fx, fz, w, l) => { const hw = w / 2 + margin, hl = l / 2 + margin, lx = fz, lz = -fx; return [[hl, hw], [hl, -hw], [-hl, -hw], [-hl, hw]].map(([a, b]) => [x + fx * a + lx * b, z + fz * a + lz * b]); };
    const inside = (P, x, z) => { let s = 0; for (let i = 0; i < 4; i++) { const [ax, az] = P[i], [bx, bz] = P[(i + 1) % 4], c = (bx - ax) * (z - az) - (bz - az) * (x - ax); if (c !== 0) { if (s && Math.sign(c) !== s) return false; s = Math.sign(c); } } return true; };
    const hitBox = (P, b) => { // AABB vs OBB: sample the box corners + edges, and the OBB corners in the AABB
      for (const [x, z] of P) if (x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ) return true;
      for (let i = 0; i <= 4; i++) for (let k = 0; k <= 4; k++) { const x = b.minX + ((b.maxX - b.minX) * i) / 4, z = b.minZ + ((b.maxZ - b.minZ) * k) / 4; if (inside(P, x, z)) return true; }
      return false;
    };
    const props = [...W.blockers, ...W.inst.footprints.filter((f) => f.box.max.y - f.box.min.y > 0.3).map((f) => ({ minX: f.box.min.x, maxX: f.box.max.x, minZ: f.box.min.z, maxZ: f.box.max.z, key: f.key }))];
    const check = (what, P, body) => {
      if (body) for (const [x, z] of body) { const c = g.classAt(x, z); if (c !== S_ROAD && c !== S_BRIDGE) { out.push(`${what}: corner on ${c} at ${x.toFixed(1)},${z.toFixed(1)}`); break; } }
      for (const b of props) if (hitBox(P, b)) out.push(`${what}: ${b.key || 'blocker'} [${b.minX.toFixed(1)}..${b.maxX.toFixed(1)}, ${b.minZ.toFixed(1)}..${b.maxZ.toFixed(1)}]`);
    };
    for (const st of this.stops.values()) {
      const [fx, fz] = st.dir, types = st.school ? ['schoolBus'] : ['cityBus', ...(st.id === 'hamabe' ? ['schoolBus'] : [])];
      for (const t of types) {
        const m = margin; margin = -0.08; const body = obb(st.kerb.x, st.kerb.z, fx, fz, sizes[t][0], sizes[t][1]); margin = m; // (the body itself, on the carriageway: kerb raster ±0.1 m)
        check(`stop ${st.id} (${t})`, obb(st.kerb.x, st.kerb.z, fx, fz, sizes[t][0], sizes[t][1]), body);
        // never in a junction box, its zebras or signal poles: both ends stay beyond the stop-line radius
        for (const n of this.net.nodes) if (n.edges.length >= 3) for (const e of [-1, 1]) { const x = st.kerb.x + fx * e * sizes[t][1] / 2, z = st.kerb.z + fz * e * sizes[t][1] / 2; if (Math.hypot(x - n.x, z - n.z) < 11.5) out.push(`stop ${st.id} (${t}): end ${e > 0 ? 'nose' : 'tail'} ${Math.hypot(x - n.x, z - n.z).toFixed(1)} m from junction (${n.x | 0},${n.z | 0})`); }
      }
    }
    for (const p of [...this.parking, ...this.layover]) { const m = margin; margin = -0.08; const body = obb(p.kerb.x, p.kerb.z, p.dir[0], p.dir[1], 2.6, 9.6); margin = m; check(`parking @${p.kerb.x.toFixed(0)},${p.kerb.z.toFixed(0)}`, obb(p.kerb.x, p.kerb.z, p.dir[0], p.dir[1], 2.6, 9.6), body); }
    for (const d of this.svc.depots.values()) if (d.kind === 'busDepot') for (const b of d.bays) {
      check(`bay ${d.id} @${b.x.toFixed(0)}`, obb(b.x, b.z, Math.sin(b.rot), Math.cos(b.rot), 2.6, 9.6), null);
      const [ax, az] = d.apron(b); check(`bay exit ${d.id} @${b.x.toFixed(0)}`, obb((b.x + b.rp.x) / 2, (b.z + b.rp.z) / 2 - 2, Math.sin(b.rot), Math.cos(b.rot), 2.6, Math.hypot(b.rp.x - b.x, b.rp.z - b.z) - 6), null); void ax; void az;
    }
    return out;
  }
  /** Pixel map: the city loops as lane polylines [{ color, pts: [[x, z], …] }] and the stops (cached). */
  mapLines() {
    if (this._map) return this._map;
    const out = [];
    for (const L of this.lines.values()) {
      const ids = L.kind === 'city' ? [...L.stops, L.stops[0]] : null; if (!ids) continue;
      const pts = [];
      for (let i = 1; i < ids.length; i++) { const A = this.stops.get(ids[i - 1]), B = this.stops.get(ids[i]); const r = this.net.route(A.rp, B.rp, { noUturn: true }); if (r) for (let k = 0; k < r.n; k += 2) pts.push([r.x[k], r.z[k]]); }
      out.push({ id: L.id, color: L.color, pts });
    }
    return (this._map = { lines: out, stops: [...this.stops.values()].map((s) => ({ x: s.kerb.x, z: s.kerb.z, school: s.school })) });
  }
  /** Debug / soak summary. */
  report() {
    const out = { ...this.stats, buses: [] };
    for (const L of this.lines.values()) for (const v of L.vehicles) out.buses.push({ id: v.id, line: L.id, state: v.state, task: v.task, run: v.trip?.kind || null, idx: v.trip?.idx ?? null, at: v.dwellingAt, riders: v.riders.size, x: v.pos.x | 0, z: v.pos.z | 0, driver: v.driverAgentId });
    return out;
  }
}
