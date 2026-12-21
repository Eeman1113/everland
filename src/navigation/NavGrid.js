import { BOUNDS } from '../data/layout.js';
import { S } from '../world/Ground.js';

// 1 m navigation raster. cost 0 = blocked, otherwise a traversal multiplier.
export const NAV_CELL = 1;
const COST = { [S.WALK]: 1, [S.PLAZA]: 1, [S.COBBLE]: 1, [S.PLATFORM]: 1, [S.BRIDGE]: 1, [S.GRAVEL]: 1.3, [S.PARK]: 1.6, [S.GRASS]: 2.2, [S.ROAD]: 7, [S.BALLAST]: 0, [S.WATER]: 0, [S.HANA]: 0 };

const QUARTER = [-0.25, 0.25];

export class NavGrid {
  constructor(ground, blockers, crosswalks = []) {
    this.w = Math.ceil((BOUNDS.maxX - BOUNDS.minX) / NAV_CELL);
    this.h = Math.ceil((BOUNDS.maxZ - BOUNDS.minZ) / NAV_CELL);
    this.cost = new Float32Array(this.w * this.h);
    for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) {
      const x = BOUNDS.minX + (i + 0.5) * NAV_CELL, z = BOUNDS.minZ + (j + 0.5) * NAV_CELL;
      // a cell is as good as its worst quarter (keeps paths off water/rail edges)
      let c = 1e9, blocked = false;
      for (let q = 0; q < 4; q++) { // quarters (-,-) (+,-) (-,+) (+,+) — no per-cell arrays (this loop runs 2 M times)
        const k = COST[ground.classAt(x + QUARTER[q & 1], z + QUARTER[q >> 1])] ?? 2;
        if (k === 0) blocked = true; c = Math.min(c, k);
      }
      this.cost[j * this.w + i] = blocked ? 0 : c;
    }
    // level crossings & platform steps are carved as walkable by the ground classes; crosswalks are cheap road
    for (const [x, z] of crosswalks) this.paint(x - 3, x + 3, z - 3, z + 3, (c) => (c > 0 ? Math.min(c, 1.15) : c));
    for (const b of blockers) this.paint(b.minX - 0.35, b.maxX + 0.35, b.minZ - 0.35, b.maxZ + 0.35, () => 0);
    this.blockedStatic = new Float32Array(this.cost); // (copy constructor: Float32Array.from walks an iterator)
    this.labelComponents();
  }

  /** Flood-fill connected walkable regions once, so impossible journeys are refused instantly instead of
   *  exhausting the A* budget (and so targets can be snapped into the walker's own region). */
  labelComponents() {
    const W = this.w, H = this.h, n = W * H, comp = (this.comp = new Int32Array(n)), stack = new Int32Array(n);
    let label = 0;
    for (let s0 = 0; s0 < n; s0++) {
      if (comp[s0] || this.cost[s0] <= 0) continue;
      label++; let sp = 0; stack[sp++] = s0; comp[s0] = label;
      while (sp) {
        const c = stack[--sp], i = c % W, j = (c / W) | 0;
        for (let k = 0; k < 4; k++) {
          const ni = i + (k === 0 ? 1 : k === 1 ? -1 : 0), nj = j + (k === 2 ? 1 : k === 3 ? -1 : 0);
          if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
          const id = nj * W + ni; if (comp[id] || this.cost[id] <= 0) continue;
          comp[id] = label; stack[sp++] = id;
        }
      }
    }
    this.components = label;
    const size = (this.compSize = new Int32Array(label + 1));
    for (let i = 0; i < n; i++) size[comp[i]]++;
    size[0] = 0; this.mainComp = 1;
    for (let l = 1; l <= label; l++) if (size[l] > size[this.mainComp]) this.mainComp = l;
  }

  compAt(i, j) { return i < 0 || j < 0 || i >= this.w || j >= this.h ? 0 : this.comp[j * this.w + i]; }

  paint(minX, maxX, minZ, maxZ, fn) {
    const i0 = Math.max(0, Math.floor((minX - BOUNDS.minX) / NAV_CELL)), i1 = Math.min(this.w - 1, Math.floor((maxX - BOUNDS.minX) / NAV_CELL));
    const j0 = Math.max(0, Math.floor((minZ - BOUNDS.minZ) / NAV_CELL)), j1 = Math.min(this.h - 1, Math.floor((maxZ - BOUNDS.minZ) / NAV_CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.cost[j * this.w + i] = fn(this.cost[j * this.w + i]);
  }

  cellOf(x, z) { return [Math.floor((x - BOUNDS.minX) / NAV_CELL), Math.floor((z - BOUNDS.minZ) / NAV_CELL)]; }
  center(i, j) { return [BOUNDS.minX + (i + 0.5) * NAV_CELL, BOUNDS.minZ + (j + 0.5) * NAV_CELL]; }
  costAt(i, j) { return i < 0 || j < 0 || i >= this.w || j >= this.h ? 0 : this.cost[j * this.w + i]; }
  walkable(x, z) { const [i, j] = this.cellOf(x, z); return this.costAt(i, j) > 0; }
  /** Traversal cost at a world point (0 = blocked). */
  costAtWorld(x, z) { const i = Math.floor((x - BOUNDS.minX) / NAV_CELL), j = Math.floor((z - BOUNDS.minZ) / NAV_CELL); return this.costAt(i, j); }
  /** True when the straight segment a→b only crosses walkable cells no worse than `lim` (sampled every 0.2 m). */
  clearLine(ax, az, bx, bz, lim = 1e9) {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / 0.2));
    for (let k = 0; k <= n; k++) { const t = k / n; const c = this.costAtWorld(ax + (bx - ax) * t, az + (bz - az) * t); if (c <= 0 || c > lim) return false; }
    return true;
  }

  /** Nearest walkable cell to (x,z) within r cells (optionally restricted to one connected region). */
  nearestWalkable(x, z, r = 8, comp = 0) {
    const [ci, cj] = this.cellOf(x, z);
    if (this.costAt(ci, cj) > 0 && this.costAt(ci, cj) < 3 && (!comp || this.compAt(ci, cj) === comp)) return [ci, cj];
    let best = null, bd = 1e9;
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const c = this.costAt(ci + di, cj + dj); if (c <= 0) continue;
      if (comp && this.compAt(ci + di, cj + dj) !== comp) continue;
      const d = di * di + dj * dj + (c > 3 ? 40 : 0); if (d < bd) { bd = d; best = [ci + di, cj + dj]; }
    }
    return best;
  }
}
