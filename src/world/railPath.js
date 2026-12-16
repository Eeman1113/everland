import * as THREE from 'three';
import { RAIL, TRAM, TRAM2, TRAM3_POINTS } from '../data/layout.js';

/**
 * Closed rounded-rectangle path (clockwise when viewed from above, +z south).
 * Provides arc-length parameterisation and an analytic distance function.
 */
export class LoopPath {
  constructor({ minX, maxX, minZ, maxZ, r }) {
    Object.assign(this, { minX, maxX, minZ, maxZ, r });
    this.cx = (minX + maxX) / 2; this.cz = (minZ + maxZ) / 2;
    this.hx = (maxX - minX) / 2 - r; this.hz = (maxZ - minZ) / 2 - r;
    // segments: top straight (west→east), NE arc, right straight (north→south), SE arc, bottom (east→west), SW arc, left (south→north), NW arc
    const sx = 2 * this.hx, sz = 2 * this.hz, a = (Math.PI / 2) * r;
    this.segs = [sx, a, sz, a, sx, a, sz, a];
    this.length = this.segs.reduce((s, v) => s + v, 0);
  }

  /** Point at arc length s (wraps). Returns {x,z,angle} where angle is heading (atan2(dx,dz)). */
  at(s) {
    s = ((s % this.length) + this.length) % this.length;
    const { cx, cz, hx, hz, r } = this;
    const corners = [[cx + hx, cz - hz, -Math.PI / 2], [cx + hx, cz + hz, 0], [cx - hx, cz + hz, Math.PI / 2], [cx - hx, cz - hz, Math.PI]];
    let i = 0;
    while (s > this.segs[i]) { s -= this.segs[i]; i++; }
    let x, z, dx, dz;
    switch (i) {
      case 0: x = cx - hx + s; z = cz - hz - r; dx = 1; dz = 0; break;
      case 2: x = cx + hx + r; z = cz - hz + s; dx = 0; dz = 1; break;
      case 4: x = cx + hx - s; z = cz + hz + r; dx = -1; dz = 0; break;
      case 6: x = cx - hx - r; z = cz + hz - s; dx = 0; dz = -1; break;
      default: {
        const [ox, oz, a0] = corners[(i - 1) / 2];
        const a = a0 + s / r;
        x = ox + Math.cos(a) * r; z = oz + Math.sin(a) * r; dx = -Math.sin(a); dz = Math.cos(a);
      }
    }
    return { x, z, dx, dz, angle: Math.atan2(dx, dz) };
  }

  /** Unsigned distance from (x,z) to the loop centreline. */
  distanceTo(x, z) {
    const qx = Math.abs(x - this.cx) - this.hx, qz = Math.abs(z - this.cz) - this.hz;
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
    const inside = Math.min(Math.max(qx, qz), 0);
    return Math.abs(outside + inside - this.r);
  }

  /** Arc length of the nearest point (coarse search + refine). */
  project(x, z) {
    let best = 0, bd = 1e9;
    for (let s = 0; s < this.length; s += 2) { const p = this.at(s); const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = s; } }
    for (let s = best - 2; s < best + 2; s += 0.1) { const p = this.at(s); const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = s; } }
    return (best + this.length) % this.length;
  }

  points(step = 1, y = 0) {
    const pts = [];
    for (let s = 0; s < this.length; s += step) { const p = this.at(s); pts.push(new THREE.Vector3(p.x, y, p.z)); }
    return pts;
  }
}

let _rail, _tram;
export const railPath = () => (_rail ??= new LoopPath(RAIL));
export const tramPath = () => (_tram ??= new LoopPath(TRAM));
let _tram2;
export const tram2Path = () => (_tram2 ??= new LoopPath(TRAM2));

/**
 * Smooth path through control points (centripetal Catmull-Rom), closed or open, with an arc-length
 * table so vehicles move at constant speed. Same interface as LoopPath (at, length, distanceTo, project).
 */
export class SplinePath {
  constructor(points, { closed = true, step = 1 } = {}) {
    this.closed = closed;
    this.curve = new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, 0, z)), closed, 'centripetal', 0.5);
    this.length = this.curve.getLength();
    const n = Math.ceil(this.length / step);
    this.samples = []; // [x, z, dx, dz] at uniform arc length
    for (let i = 0; i <= n; i++) {
      const u = i / n; const p = this.curve.getPointAt(u), t = this.curve.getTangentAt(u);
      this.samples.push([p.x, p.z, t.x, t.z]);
    }
    this.ds = this.length / n;
    // coarse spatial grid for fast distance queries
    this.cell = 16; this.grid = new Map();
    this.samples.forEach((s, i) => { const k = `${Math.floor(s[0] / this.cell)},${Math.floor(s[1] / this.cell)}`; if (!this.grid.has(k)) this.grid.set(k, []); this.grid.get(k).push(i); });
  }

  at(s) {
    const L = this.length;
    s = this.closed ? ((s % L) + L) % L : Math.max(0, Math.min(L, s));
    const f = s / this.ds, i = Math.min(this.samples.length - 2, Math.floor(f)), t = f - i;
    const a = this.samples[i], b = this.samples[i + 1];
    const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
    let dx = a[2] + (b[2] - a[2]) * t, dz = a[3] + (b[3] - a[3]) * t; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    return { x, z, dx, dz, angle: Math.atan2(dx, dz) };
  }

  distanceTo(x, z) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell); let best = 1e9;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const list = this.grid.get(`${cx + a},${cz + b}`); if (!list) continue;
      for (const i of list) { const s = this.samples[i]; const d = (s[0] - x) ** 2 + (s[1] - z) ** 2; if (d < best) best = d; }
    }
    return Math.sqrt(best);
  }

  project(x, z) {
    let bi = 0, bd = 1e18;
    this.samples.forEach((s, i) => { const d = (s[0] - x) ** 2 + (s[1] - z) ** 2; if (d < bd) { bd = d; bi = i; } });
    return bi * this.ds;
  }
}
let _tram3;
export const tram3Path = () => (_tram3 ??= new SplinePath(TRAM3_POINTS, { closed: false }));
