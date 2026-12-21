// Weighted A* over the NavGrid (8-connected, octile heuristic, binary heap) + line-of-sight smoothing.
class Heap {
  // grows on demand (doubling) up to `max`: searches are budgeted, so the full 2 × cells (8 MB) is rarely touched
  constructor(max, initial = 1 << 15) { this.max = max; this.items = new Int32Array(Math.min(max, initial)); this.f = new Float32Array(this.items.length); this.size = 0; }
  grow() {
    const n = Math.min(this.max, this.items.length * 2), items = new Int32Array(n), f = new Float32Array(n);
    items.set(this.items); f.set(this.f); this.items = items; this.f = f;
  }
  push(id, f) {
    if (this.size === this.items.length && this.items.length < this.max) this.grow();
    let i = this.size++; this.items[i] = id; this.f[i] = f;
    while (i > 0) { const p = (i - 1) >> 1; if (this.f[p] <= this.f[i]) break; this.swap(i, p); i = p; }
  }
  pop() {
    const top = this.items[0]; this.size--;
    if (this.size > 0) {
      this.items[0] = this.items[this.size]; this.f[0] = this.f[this.size];
      let i = 0;
      for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < this.size && this.f[l] < this.f[m]) m = l; if (r < this.size && this.f[r] < this.f[m]) m = r; if (m === i) break; this.swap(i, m); i = m; }
    }
    return top;
  }
  swap(a, b) { const t = this.items[a]; this.items[a] = this.items[b]; this.items[b] = t; const f = this.f[a]; this.f[a] = this.f[b]; this.f[b] = f; }
}

const SQRT2 = Math.SQRT2;
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1], DL = [1, 1, 1, 1, SQRT2, SQRT2, SQRT2, SQRT2];

export class AStar {
  constructor(grid) {
    this.grid = grid;
    const n = grid.w * grid.h;
    this.g = new Float32Array(n); this.parent = new Int32Array(n); this.stamp = new Uint32Array(n); this.closed = new Uint32Array(n);
    this.run = 0; this.heap = new Heap(n * 2);
    this.cache = new Map(); this.stats = { searches: 0, cacheHits: 0, expanded: 0 };
  }

  /** Synchronous search. Returns an array of [x,z] world points (string-pulled, corners rounded), or null. */
  find(sx, sz, tx, tz, maxExpand = 90000) {
    const job = this.begin(sx, sz, tx, tz, maxExpand);
    while (!job.done) this.advance(job, 1e9);
    return job.path;
  }

  /** Start a resumable search (time-sliced by the caller with advance()). Only one job may be in flight at once. */
  begin(sx, sz, tx, tz, maxExpand = 90000) {
    const G = this.grid;
    const job = { sx, sz, tx, tz, done: false, path: null, maxExpand, n: 0 };
    let s = G.nearestWalkable(sx, sz);
    if (s && G.compSize[G.compAt(s[0], s[1])] < 400) s = G.nearestWalkable(sx, sz, 10, G.mainComp) || s; // nudged into a pocket: rejoin the town
    if (!s) { job.done = true; return job; }
    // the goal must lie in the walker's own connected region (else snap to the closest point of it, or refuse)
    const t = G.nearestWalkable(tx, tz, 8, G.compAt(s[0], s[1]));
    if (!t) { this.stats.refused = (this.stats.refused || 0) + 1; job.done = true; return job; }
    const [ci, cj] = G.cellOf(tx, tz);
    if (ci !== t[0] || cj !== t[1]) [job.tx, job.tz] = G.center(t[0], t[1]);
    job.key = `${s[0]},${s[1]}>${t[0]},${t[1]}`;
    const core = this.cache.get(job.key);
    if (core !== undefined) { this.stats.cacheHits++; this.finish(job, core); return job; }
    // open the search
    this.stats.searches++;
    const W = G.w;
    job.start = s[1] * W + s[0]; job.goal = t[1] * W + t[0]; job.ti = t[0]; job.tj = t[1];
    job.run = ++this.run; this.active = job;
    const { g, parent, stamp, heap } = this;
    heap.size = 0; g[job.start] = 0; parent[job.start] = -1; stamp[job.start] = job.run; heap.push(job.start, 0);
    return job;
  }

  /** Expand up to `budget` nodes. Sets job.done (+ job.path) when finished. */
  advance(job, budget) {
    if (job.done) return job;
    if (this.active !== job) { job.done = true; return job; } // pre-empted (shared buffers reused)
    const G = this.grid, cost = G.cost, W = G.w, H = G.h, { g, parent, stamp, closed, heap } = this;
    const run = job.run, goal = job.goal, ti = job.ti, tj = job.tj;
    const HW = 1.25; // mildly weighted octile heuristic: near-optimal routes, far fewer expansions
    let found = false, failed = false, k0 = 0;
    for (;;) {
      if (!heap.size || job.n > job.maxExpand) { failed = true; break; }
      if (k0++ >= budget) break;
      const cur = heap.pop();
      if (closed[cur] === run) continue;
      closed[cur] = run;
      if (cur === goal) { found = true; break; }
      job.n++;
      const ci = cur % W, cj = (cur / W) | 0, gc = g[cur];
      for (let k = 0; k < 8; k++) {
        const ni = ci + DX[k], nj = cj + DZ[k];
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nid = nj * W + ni, c = cost[nid]; if (c <= 0 || closed[nid] === run) continue;
        if (k >= 4 && (cost[cj * W + ni] <= 0 || cost[nj * W + ci] <= 0)) continue; // no corner cutting
        const ng = gc + DL[k] * c;
        if (stamp[nid] !== run || ng < g[nid]) {
          stamp[nid] = run; g[nid] = ng; parent[nid] = cur;
          const hx = Math.abs(ni - ti), hz = Math.abs(nj - tj);
          heap.push(nid, ng + HW * (hx + hz + (SQRT2 - 2) * (hx < hz ? hx : hz)));
        }
      }
    }
    this.stats.expanded += k0;
    if (!found && !failed) return job;
    this.active = null;
    let core = null;
    if (found) {
      const cells = []; for (let c = goal; c !== -1; c = parent[c]) cells.push(c); cells.reverse();
      core = this.smooth(cells).map((c) => G.center(c % W, (c / W) | 0));
    }
    if (this.cache.size > 1500) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(job.key, core); // failures are cached too (cheap repeat refusals)
    this.finish(job, core);
    return job;
  }

  finish(job, core) {
    job.done = true;
    if (!core) { job.path = null; return; }
    const G = this.grid, { sx, sz, tx, tz } = job;
    // exact ends: start where the walker stands (no step back to its cell centre), finish on the exact target
    const pts = core.map((q) => [q[0], q[1]]);
    const c0 = G.costAtWorld(sx, sz);
    if (c0 > 0 && (pts.length < 2 || G.clearLine(sx, sz, pts[1][0], pts[1][1], Math.max(c0, G.costAtWorld(pts[1][0], pts[1][1]), 1) + 0.01))) {
      pts[0] = [sx, sz];
      if (pts.length > 2 && G.clearLine(sx, sz, pts[2][0], pts[2][1], Math.max(c0, 1) + 0.01)) pts.splice(1, 1);
    } else pts.unshift([sx, sz]); // stand on a cell edge: first step back onto the centre line
    if (G.clearLine(pts[pts.length - 2]?.[0] ?? tx, pts[pts.length - 2]?.[1] ?? tz, tx, tz)) pts[pts.length - 1] = [tx, tz];
    else pts.push([tx, tz]);
    job.path = this.round(pts);
  }

  /** Round every corner with a short arc (two Chaikin passes, cut ≤ 1.1 m) where the cut stays on walkable ground,
   *  so walkers curve through turns instead of pivoting on the spot. */
  round(pts) {
    const G = this.grid;
    for (let pass = 0; pass < 2; pass++) {
      if (pts.length < 3) return pts;
      const out = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        const [px, pz] = pts[i - 1], [cx, cz] = pts[i], [nx, nz] = pts[i + 1];
        const l1 = Math.hypot(px - cx, pz - cz), l2 = Math.hypot(nx - cx, nz - cz);
        const cut = pass === 0 ? 1.1 : 0.45;
        const k1 = Math.min(0.25 * (pass ? 2 : 1), cut / Math.max(l1, 1e-3)), k2 = Math.min(0.25 * (pass ? 2 : 1), cut / Math.max(l2, 1e-3));
        const ax = cx + (px - cx) * Math.min(k1, 0.5), az = cz + (pz - cz) * Math.min(k1, 0.5);
        const bx = cx + (nx - cx) * Math.min(k2, 0.5), bz = cz + (nz - cz) * Math.min(k2, 0.5);
        const lim = Math.max(G.costAtWorld(ax, az), G.costAtWorld(bx, bz), 1) + 0.01;
        if (l1 > 0.2 && l2 > 0.2 && G.clearLine(ax, az, bx, bz, lim)) out.push([ax, az], [bx, bz]); else out.push(pts[i]);
      }
      out.push(pts[pts.length - 1]);
      pts = out;
    }
    return pts;
  }

  /** Greedy string-pulling: skip ahead while the straight segment stays on cells no worse than its ends. */
  smooth(cells) {
    if (cells.length < 3) return cells;
    const out = [cells[0]]; let a = 0;
    while (a < cells.length - 1) {
      let b = Math.min(cells.length - 1, a + 40);
      for (; b > a + 1; b--) if (this.los(cells[a], cells[b])) break;
      out.push(cells[b]); a = b;
    }
    return out;
  }

  /** Supercover line of sight between two cell centres: every cell the segment touches must be open and no
   *  worse than the endpoints (so a shortcut never grazes a wall corner, rail ballast or the river edge). */
  los(a, b) {
    const G = this.grid, W = G.w;
    const x0 = a % W, y0 = (a / W) | 0, x1 = b % W, y1 = (b / W) | 0;
    const lim = Math.max(G.cost[a], G.cost[b], 1) + 0.01;
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let x = x0, y = y0, ix = 0, iy = 0;
    const ok = (i, j) => { const c = G.costAt(i, j); return c > 0 && c <= lim; };
    if (!ok(x, y)) return false;
    while (ix < dx || iy < dy) {
      const ex = (0.5 + ix) / (dx || 1e-9), ey = (0.5 + iy) / (dy || 1e-9);
      if (dx && dy && Math.abs(ex - ey) < 1e-9) { // passes exactly through a corner: both side cells must be open
        if (!ok(x + sx, y) || !ok(x, y + sy)) return false;
        x += sx; y += sy; ix++; iy++;
      } else if (dy === 0 || (dx && ex < ey)) { x += sx; ix++; } else { y += sy; iy++; }
      if (!ok(x, y)) return false;
    }
    return true;
  }
}
