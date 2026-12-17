// =====================================================================================================
// RoadNetwork.js — drivable street graph built from layout.ROADS (+ any roads the island grows later).
//
//   nodes   road ends + every junction (crossings and T-junctions, merged within 1.5 m)
//   edges   the straight pieces of road between consecutive nodes; an edge is disabled if its centreline
//           runs over water / sand, or over rails (ballast / Hana bed) away from a gated level crossing
//   route() Dijkstra over directed edges with turn costs (left turns are cheap, right turns cross the
//           oncoming lane, U-turns only at dead ends unless nothing else works), then a lane polyline:
//           keep LEFT (Japan) at LANE m from the centreline, mitred corners filleted into smooth arcs,
//           U-turns as half circles, optional bay connectors and a kerb pull-in/out at either end.
//   Route   uniform 0.5 m samples: at(s), length, distanceTo, project (same interface as LoopPath, so the
//           TransportManager's level-crossing logic works unchanged), a curvature speed limit with a
//           braking look-ahead, and the gated crossings that lie on it.
// =====================================================================================================
import * as THREE from 'three';
import { ROADS } from '../data/layout.js';
import { S } from '../world/Ground.js';

export const LANE = 2.5;   // centre of the left-hand lane (same as the loop traffic)
export const KERB = 1.1;   // extra offset when a service vehicle pulls in to the kerb
const DS = 0.5;            // route sample spacing

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class Route {
  /** pts: lane-level polyline [[x,z],...]; opts: { startExtra, endExtra, vmax, aLat, brake, reverse } */
  constructor(pts, { startExtra = 0, endExtra = 0, vmax = 9, aLat = 2.4, brake = 2.6, reverse = false } = {}) {
    this.reverse = reverse;
    // resample at uniform arc length
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const L = cum[cum.length - 1];
    const n = Math.max(2, Math.ceil(L / DS) + 1);
    this.x = new Float32Array(n); this.z = new Float32Array(n);
    let j = 0;
    for (let i = 0; i < n; i++) {
      const s = (i / (n - 1)) * L;
      while (j < pts.length - 2 && cum[j + 1] < s) j++;
      const seg = cum[j + 1] - cum[j] || 1, t = Math.min(1, Math.max(0, (s - cum[j]) / seg));
      this.x[i] = pts[j][0] + (pts[j + 1][0] - pts[j][0]) * t; this.z[i] = pts[j][1] + (pts[j + 1][1] - pts[j][1]) * t;
    }
    this.n = n; this.ds = L / (n - 1) || DS; this.length = L;
    // kerb pull-out / pull-in: shift samples to the left near the ends
    if (startExtra || endExtra) {
      const dir = this.headings();
      for (let i = 0; i < n; i++) {
        const s = i * this.ds, e = startExtra * (1 - smooth(0, 11, s)) + endExtra * smooth(L - 13, L - 1.5, s);
        if (e) { this.x[i] += dir[i * 2 + 1] * e; this.z[i] -= dir[i * 2] * e; }
      }
    }
    this.dir = this.headings();
    // speed limit from curvature, then a backward pass so vehicles brake before the bend
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 3), b = Math.min(n - 1, i + 3);
      const h0 = Math.atan2(this.dir[a * 2], this.dir[a * 2 + 1]), h1 = Math.atan2(this.dir[b * 2], this.dir[b * 2 + 1]);
      const dh = Math.abs(Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0))), k = dh / Math.max(DS, (b - a) * this.ds);
      v[i] = Math.min(vmax, Math.max(1.6, Math.sqrt(aLat / Math.max(1e-4, k))));
    }
    for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * brake * this.ds));
    this.vlim = v;
    this.xings = [];
  }

  headings() {
    const n = this.n, d = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let dx = this.x[b] - this.x[a], dz = this.z[b] - this.z[a]; const l = Math.hypot(dx, dz) || 1;
      d[i * 2] = dx / l; d[i * 2 + 1] = dz / l;
    }
    return d;
  }

  /** Does the route reverse direction on the spot (a cusp) within its first `within` metres? */
  static cusp(r, within = 12) {
    const n = Math.min(r.n - 2, Math.ceil(within / r.ds));
    for (let i = 0; i < n; i++) if (r.dir[i * 2] * r.dir[i * 2 + 2] + r.dir[i * 2 + 1] * r.dir[i * 2 + 3] < 0.2) return true;
    return false;
  }

  idxAt(s) { return Math.min(this.n - 1, Math.max(0, Math.round(s / this.ds))); }

  at(s) {
    s = Math.max(0, Math.min(this.length, s));
    const f = s / this.ds, i = Math.min(this.n - 2, Math.floor(f)), t = f - i;
    const x = this.x[i] + (this.x[i + 1] - this.x[i]) * t, z = this.z[i] + (this.z[i + 1] - this.z[i]) * t;
    let dx = this.dir[i * 2] + (this.dir[i * 2 + 2] - this.dir[i * 2]) * t, dz = this.dir[i * 2 + 1] + (this.dir[i * 2 + 3] - this.dir[i * 2 + 1]) * t;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    return { x, z, dx, dz, angle: Math.atan2(dx, dz) };
  }
  speedAt(s) { return this.vlim[this.idxAt(s)]; }

  distanceTo(x, z) { let b = 1e18; for (let i = 0; i < this.n; i++) { const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2; if (d < b) b = d; } return Math.sqrt(b); }
  project(x, z) { let b = 1e18, bi = 0; for (let i = 0; i < this.n; i++) { const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2; if (d < b) { b = d; bi = i; } } return bi * this.ds; }

  /** Gated level crossings on this route: [{ c, s }] (also catches a crossing passed twice). */
  findCrossings(crossings, tol = 4) {
    this.xings = [];
    for (const c of crossings || []) {
      let inside = false, best = 1e9, bs = 0;
      for (let i = 0; i < this.n; i += 2) {
        const d = Math.hypot(this.x[i] - c.x, this.z[i] - c.z);
        if (d < tol) { inside = true; if (d < best) { best = d; bs = i * this.ds; } }
        else if (inside && d > tol + 6) { this.xings.push({ c, s: bs }); inside = false; best = 1e9; }
      }
      if (inside) this.xings.push({ c, s: bs });
    }
    return this.xings;
  }
}

/** Offsets a centreline polyline to the left lane: mitred corners (radius hints kept), half-circle U-turns. */
function laneLine(cl, off) {
  const out = []; // [x, z, radius]
  const dirs = [];
  for (let i = 0; i < cl.length - 1; i++) { const dx = cl[i + 1][0] - cl[i][0], dz = cl[i + 1][1] - cl[i][1], l = Math.hypot(dx, dz) || 1; dirs.push([dx / l, dz / l, l]); }
  if (!dirs.length) return [[cl[0][0], cl[0][1], 0]];
  const left = (d) => [d[1], -d[0]];
  { const n = left(dirs[0]); out.push([cl[0][0] + n[0] * off, cl[0][1] + n[1] * off, 0]); }
  for (let i = 1; i < cl.length - 1; i++) {
    const d1 = dirs[i - 1], d2 = dirs[i], n1 = left(d1), n2 = left(d2), [vx, vz] = cl[i];
    const dot = d1[0] * d2[0] + d1[1] * d2[1];
    if (dot > 0.9995) { out.push([vx + n1[0] * off, vz + n1[1] * off, 0]); continue; }
    if (dot < -0.985) { // U-turn: half circle around the vertex, swinging right across the centreline
      const N = 10;
      for (let k = 0; k <= N; k++) { const a = (k / N) * Math.PI; out.push([vx + n1[0] * off * Math.cos(a) + d1[0] * off * Math.sin(a), vz + n1[1] * off * Math.cos(a) + d1[1] * off * Math.sin(a), 0]); }
      continue;
    }
    const isLeft = d2[0] * n1[0] + d2[1] * n1[1] > 0;
    const k = off / (1 + dot);
    out.push([vx + (n1[0] + n2[0]) * k, vz + (n1[1] + n2[1]) * k, isLeft ? 6.5 : 11]);
  }
  { const d = dirs[dirs.length - 1], n = left(d), e = cl[cl.length - 1]; out.push([e[0] + n[0] * off, e[1] + n[1] * off, 0]); }
  return out;
}

/** Rounds each mitred corner with a quadratic Bézier whose tangent length fits the neighbouring legs. */
function fillet(pts) {
  const out = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, pz] = pts[i - 1], [cx, cz, R] = pts[i], [nx, nz] = pts[i + 1];
    if (!R) { out.push([cx, cz]); continue; }
    let ax = cx - px, az = cz - pz, bx = nx - cx, bz = nz - cz; const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-3 || lb < 1e-3) { out.push([cx, cz]); continue; }
    ax /= la; az /= la; bx /= lb; bz /= lb;
    const phi = Math.acos(Math.max(-1, Math.min(1, ax * bx + az * bz)));
    const T = Math.min(R * Math.tan(phi / 2), la * 0.48, lb * 0.48);
    const sx = cx - ax * T, sz = cz - az * T, ex = cx + bx * T, ez = cz + bz * T, N = Math.max(4, Math.ceil(T * phi * 1.2));
    for (let k = 0; k <= N; k++) { const t = k / N, u = 1 - t; out.push([u * u * sx + 2 * u * t * cx + t * t * ex, u * u * sz + 2 * u * t * cz + t * t * ez]); }
  }
  out.push([pts[pts.length - 1][0], pts[pts.length - 1][1]]);
  return out;
}

class Heap { // binary min-heap of [cost, node, edge]
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(c, n, e) { const a = this.a; a.push([c, n, e]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top;
  }
}

/** A short free-form manoeuvre (bay ↔ apron ↔ lane) with rounded corners. */
export function polyRoute(pts, opts = {}) { return new Route(fillet(pts.map((p, i) => [p[0], p[1], i && i < pts.length - 1 ? 3.5 : 0])), opts); }

export class RoadNetwork {
  constructor(world, roads = ROADS) {
    this.world = world; this.nodes = []; this.edges = []; this.disabled = [];
    this.build(roads);
  }

  node(x, z) {
    for (const n of this.nodes) if (Math.abs(n.x - x) < 1.5 && Math.abs(n.z - z) < 1.5) return n;
    const n = { id: this.nodes.length, x, z, edges: [] }; this.nodes.push(n); return n;
  }

  build(roads) {
    const segs = roads.map((r) => { const [ax, az] = r.a, [bx, bz] = r.b, len = Math.hypot(bx - ax, bz - az); return { r, ax, az, bx, bz, len, dx: (bx - ax) / len, dz: (bz - az) / len, cuts: [0, len] }; });
    const TOL = 4.5; // a road ending this close to another one joins it (T-junction)
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i], b = segs[j], den = a.dx * b.dz - a.dz * b.dx;
      if (Math.abs(den) < 1e-6) { // collinear end-to-end continuation
        for (const [p, q] of [[a, b], [b, a]]) for (const [ex, ez] of [[q.ax, q.az], [q.bx, q.bz]]) {
          const t = (ex - p.ax) * p.dx + (ez - p.az) * p.dz, d = Math.abs((ex - p.ax) * p.dz - (ez - p.az) * p.dx);
          if (d < 1 && t > 0.5 && t < p.len - 0.5) p.cuts.push(t);
        }
        continue;
      }
      const wx = b.ax - a.ax, wz = b.az - a.az, ta = (wx * b.dz - wz * b.dx) / den, tb = (wx * a.dz - wz * a.dx) / den;
      if (ta < -TOL || ta > a.len + TOL || tb < -TOL || tb > b.len + TOL) continue;
      a.cuts.push(Math.max(0, Math.min(a.len, ta))); b.cuts.push(Math.max(0, Math.min(b.len, tb)));
    }
    for (const sg of segs) {
      const cuts = [...new Set(sg.cuts.map((c) => Math.round(c * 10) / 10))].sort((p, q) => p - q);
      let prev = null;
      for (const t of cuts) {
        const n = this.node(sg.ax + sg.dx * t, sg.az + sg.dz * t);
        if (prev && prev !== n) {
          const len = Math.hypot(n.x - prev.x, n.z - prev.z);
          if (len > 0.8) {
            const e = { id: this.edges.length, a: prev, b: n, len, dx: (n.x - prev.x) / len, dz: (n.z - prev.z) / len, road: sg.r.name, ok: true };
            e.ok = this.validate(e);
            this.edges.push(e);
            if (e.ok) { prev.edges.push(e); n.edges.push(e); } else this.disabled.push(e);
          }
        }
        prev = n;
      }
    }
    if (this.disabled.length) console.info('[roads] disabled edges', this.disabled.map((e) => `${e.road} (${e.a.x | 0},${e.a.z | 0})→(${e.b.x | 0},${e.b.z | 0})`).join('; '));
    console.info(`[roads] ${this.nodes.length} nodes, ${this.edges.length - this.disabled.length} drivable edges`);
  }

  /** Centreline must stay on paved road/bridge; rails only at a gated crossing. */
  validate(e) {
    const g = this.world?.ground; if (!g) return true;
    const xs = this.world.crossings || [];
    for (let s = 1; s < e.len - 1; s += 2) {
      const x = e.a.x + e.dx * s, z = e.a.z + e.dz * s, c = g.classAt(x, z);
      if (c === S.WATER || c === S.SAND) return false;
      if ((c === S.BALLAST || c === S.HANA || c === S.PLATFORM) && !xs.some((q) => Math.hypot(q.x - x, q.z - z) < 10)) return false;
    }
    return true;
  }

  /** Nearest point on a drivable edge: { edge, t, x, z, d }. opts.avoid(edge) → extra metres of penalty. */
  nearest(x, z, { maxD = 1e9, avoid = null, heading = null, headingW = 6 } = {}) {
    let best = null, bd = 1e18;
    for (const e of this.edges) {
      if (!e.ok) continue;
      const t = Math.max(0, Math.min(e.len, (x - e.a.x) * e.dx + (z - e.a.z) * e.dz));
      const px = e.a.x + e.dx * t, pz = e.a.z + e.dz * t;
      let d = Math.hypot(px - x, pz - z);
      if (d > maxD) continue;
      let score = d + (avoid ? avoid(e) : 0);
      if (heading) score += (1 - Math.abs(heading.x * e.dx + heading.z * e.dz)) * headingW; // prefer the road we are driving along
      if (score < bd) { bd = score; best = { edge: e, t, x: px, z: pz, d }; }
    }
    return best;
  }

  /**
   * Shortest drivable path between two road points. start.dir: +1 heading a→b, -1 b→a, 0 either.
   * Returns { cl: centreline points, cost } or null.
   */
  path(start, end, { noUturn = false } = {}) {
    const se = start.edge, ee = end.edge, dir = start.dir || 0;
    const UT = noUturn ? 1e6 : 60; // mid-block U-turn penalty (noUturn: the turning space is blocked — drive on round the block)
    // same edge, already heading the right way
    if (se === ee) {
      const fwd = end.t >= start.t ? 1 : -1;
      if ((dir === 0 || dir === fwd) && (!end.dir || end.dir === fwd)) return { cl: [[start.x, start.z], [end.x, end.z]], cost: Math.abs(end.t - start.t) };
    }
    const direct = se === ee && (!end.dir || end.dir === (end.t >= start.t ? 1 : -1)) ? { cl: [[start.x - se.dx * dir * 0.6, start.z - se.dz * dir * 0.6], [start.x, start.z], [end.x, end.z]], cost: Math.abs(end.t - start.t) + UT } : null;
    const N = this.nodes.length;
    // state = (node reached, edge it came in on, direction travelled)
    const dist = new Map(), prev = new Map(), heap = new Heap();
    const key = (n, e) => n.id * 4096 + (e ? e.id + 1 : 0);
    const push = (n, e, c, from, ux) => { const k = key(n, e); if (c < (dist.get(k) ?? 1e18)) { dist.set(k, c); prev.set(k, { from, n, e, ux }); heap.push(c, n, e); } };
    const sb = se.b, sa = se.a;
    if (dir >= 0) push(sb, se, se.len - start.t, null, false); else push(sb, se, se.len - start.t + UT, null, true);
    if (dir <= 0) push(sa, se, start.t, null, false); else push(sa, se, start.t + UT, null, true);
    let bestCost = 1e18, bestKey = null, bestEndFrom = null;
    const turnCost = (inE, at, outE) => {
      if (!inE) return 0;
      const id = at === inE.b ? [inE.dx, inE.dz] : [-inE.dx, -inE.dz], od = at === outE.a ? [outE.dx, outE.dz] : [-outE.dx, -outE.dz];
      const dot = id[0] * od[0] + id[1] * od[1]; if (dot > 0.95) return 0;
      if (inE === outE) return at.edges.length <= 1 ? 18 : 400; // U-turn: fine at a dead end, never mid-junction unless nothing else works
      const left = od[0] * id[1] - od[1] * id[0] > 0; // od · leftNormal(id)
      return left ? 3 : 9;
    };
    let guard = 0;
    while (heap.size && guard++ < 20000) {
      const [c, n, inE] = heap.pop();
      const k = key(n, inE); if (c > (dist.get(k) ?? 1e18)) continue;
      if (c >= bestCost) break;
      // finish onto the destination edge
      if ((n === ee.a && end.dir !== -1) || (n === ee.b && end.dir !== 1)) { // end.dir (optional): arrive travelling a→b (+1) / b→a (-1)
        const tc = turnCost(inE, n, ee), rest = n === ee.a ? end.t : ee.len - end.t;
        if (c + tc + rest < bestCost) { bestCost = c + tc + rest; bestKey = k; bestEndFrom = n; }
      }
      for (const e2 of n.edges) {
        const other = e2.a === n ? e2.b : e2.a;
        push(other, e2, c + turnCost(inE, n, e2) + e2.len, k, false);
      }
    }
    if (direct && direct.cost <= bestCost) return direct;
    if (!bestKey) return direct;
    // unwind
    const chain = []; let k = bestKey;
    while (k != null) { const p = prev.get(k); chain.push(p); k = p.from; }
    chain.reverse();
    const cl = [[start.x, start.z]];
    if (chain[0].ux) { // initial U-turn: a short stub behind us so the lane builder sees the reversal
      const e = se, d = chain[0].n === e.b ? -1 : 1; // we were heading opposite to the chosen node
      cl.unshift([start.x - e.dx * d * 0.6, start.z - e.dz * d * 0.6]);
    }
    for (const p of chain) cl.push([p.n.x, p.n.z]);
    // arriving at the end node and continuing onto the destination edge
    cl.push([end.x, end.z]);
    // drop duplicate consecutive points
    const clean = [cl[0]]; for (let i = 1; i < cl.length; i++) if (Math.hypot(cl[i][0] - clean[clean.length - 1][0], cl[i][1] - clean[clean.length - 1][1]) > 0.05) clean.push(cl[i]);
    return { cl: clean, cost: bestCost };
  }

  /** Path cost only (dispatch ETA ranking). */
  cost(start, end) { const p = this.path(start, end); return p ? p.cost : Infinity; }

  /**
   * Full lane route. from/to: road points ({edge,t,x,z} + optional dir). pre/post: extra lane-level points
   * (e.g. a bay → apron connector) joined with rounded corners. Returns a Route or null.
   */
  route(from, to, { pre = [], post = [], startExtra = 0, endExtra = 0, vmax = 9, noUturn = false } = {}) {
    const p = this.path(from, to, { noUturn }); if (!p) return null;
    let lane = laneLine(p.cl, LANE);
    if (p.cl.length > 2 || pre.length || post.length) {
      const pts = [...pre.map(([x, z]) => [x, z, 0]), ...lane, ...post.map(([x, z]) => [x, z, 0])];
      // corners at the joins get a radius too
      if (pre.length) pts[pre.length][2] = 4.5;
      if (post.length) pts[pts.length - post.length - 1][2] = 4.5;
      if (pre.length > 1) pts[pre.length - 1][2] = 3.5;
      lane = pts;
    }
    const r = new Route(fillet(lane), { startExtra: pre.length ? 0 : startExtra, endExtra: post.length ? 0 : endExtra, vmax });
    r.cost = p.cost;
    r.findCrossings(this.world?.crossings);
    return r;
  }

  /** Lane point (with optional kerb extra) for a road point travelled in direction dir. */
  lanePoint(rp, dir = 1, extra = 0) {
    const e = rp.edge, dx = e.dx * dir, dz = e.dz * dir, o = LANE + extra;
    return [rp.x + dz * o, rp.z - dx * o];
  }

  /**
   * Small blockers standing in a carriageway (props / parked cars placed by the world builder): returned as
   * permanently parked pseudo-vehicles (one per travel direction) so traffic queues and passes around them.
   */
  staticObstacles(uid = 900000) {
    const out = [];
    for (const b of this.world?.blockers || []) {
      const w = b.maxX - b.minX, d = b.maxZ - b.minZ; if (Math.max(w, d) > 7 || w * d < 0.5) continue;
      const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
      for (const e of this.edges) {
        if (!e.ok) continue;
        const t = (cx - e.a.x) * e.dx + (cz - e.a.z) * e.dz; if (t < 0 || t > e.len) continue;
        const lat = (cx - e.a.x) * e.dz - (cz - e.a.z) * e.dx; // > 0: left of a→b
        const half = Math.abs(e.dx) * d / 2 + Math.abs(e.dz) * w / 2; // half-width across the road
        if (Math.abs(lat) - half > 3.9) continue;
        // a kerbside object (street tree, pole) on the kerb line whose padded footprint merely laps over the
        // carriageway edge stays clear of a vehicle in its lane (lane centre LANE, body half-width ≈ 1.1): it is
        // not an obstacle — treating it as one made traffic swing out to "overtake" trees at junction corners
        if (Math.abs(lat) - half > LANE + 0.9) continue;
        const along = Math.abs(e.dx) * w + Math.abs(e.dz) * d;
        for (const sg of [1, -1]) out.push({ static: true, parked: true, uid: uid++, v: 0, shift: 0, pos: { x: cx, y: 0, z: cz }, fwd: new THREE.Vector3(e.dx * sg, 0, e.dz * sg), size: { z: along, x: half * 2 }, box: b });
        break;
      }
    }
    if (out.length) console.info(`[roads] ${out.length / 2} small obstacles stand in carriageways (traffic passes them)`);
    return out;
  }

  /** Debug: centreline segments of all drivable edges. */
  segments() { return this.edges.filter((e) => e.ok).map((e) => [e.a.x, e.a.z, e.b.x, e.b.z]); }
}
