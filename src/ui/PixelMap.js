import '../vendor/codixel/pixel.js'; // codixel core (MIT) → globalThis.P
import { BOUNDS, riverZ, RIVER, POND, ROADS, ROAD_W, SKY } from '../data/layout.js';
import { S, terrainHeight } from '../world/Ground.js';
import { railPath, tramPath, tram3Path } from '../world/railPath.js';
import { skyPath, depotPath } from '../world/SkyLine.js';
import { coastDistance, beachBand, rockiness, SEA_LEVEL } from '../world/Coast.js';

const P = globalThis.P;

// Living pixel-art map of everland, drawn at 1 px = 1 m from the real city data.
// Static base (relief, ground, road paint, roofs, trees) is rendered once; a live layer (water, vehicles,
// trains, citizens, smoke, cloud shadows, night lights, fireflies) is composited ~12×/s.
// Style notes: research/MAP_DESIGN.md — hue-shifted ramps, one light from the top-left, no random grain.

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const R = (a) => a.map(hex);
const RAMP = {
  grass: R(['#3f6b47', '#5a8a4c', '#77a356', '#97ba62', '#b8cf78']),
  field: R(['#7c8a4a', '#9aa356', '#b8b66a', '#d2c784']),
  park: R(['#4d7c4a', '#6a9a50', '#8db65e', '#a9c86c']),
  moss: R(['#3c5a48', '#52715a', '#6c8a66', '#8aa274']),
  rock: R(['#4a4a5c', '#66667a', '#86848f', '#a8a3a4', '#e8ebf0']),
  road: R(['#3e4452', '#4b5160', '#585e6c']),
  walk: R(['#b8ad9c', '#cfc3ae', '#e2d7c0']),
  plaza: R(['#c4b294', '#d8c6a4', '#e8d9b6']),
  cobble: R(['#a99272', '#c0a985', '#d6c19c']),
  gravel: R(['#8f8a82', '#a8a196', '#bdb5a6']),
  ballast: R(['#5e5752', '#746b62', '#857b70']),
  platform: R(['#b4ab9c', '#cbc2b1']),
  bridge: R(['#8a5a3a', '#a8714a', '#c08a5c']),
  sand: R(['#b89a6e', '#d2b588', '#e6cfa2', '#f3e4c0']),
  sea: R(['#123f6e', '#1a5b8c', '#2478a6', '#2f97be', '#46b9cf', '#7fd8d8', '#c8f0e8']),
  water: R(['#1d4f7a', '#2a6f97', '#3a8fb0', '#5ab2c8', '#8fd3d8', '#d8f2ee']),
  canopy: R(['#2e5440', '#3f6e45', '#5a8c4c', '#7eaa5a', '#a6c46c']),
  sakura: R(['#9a5a7a', '#c97a98', '#e7a2b8', '#f6c8d4', '#fde6ea']),
  pine: R(['#24443c', '#33584a', '#4a7356', '#62905e']),
};

// ---- hue-shifted roof ramps generated from a base colour: shadows lean blue-violet, lights lean warm ----
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
  if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; }
  return [h, s, l];
}
function toRgb([h, s, l]) {
  h = ((h % 360) + 360) % 360 / 360; if (!s) return [l * 255, l * 255, l * 255].map(Math.round);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255));
}
const towards = (h, target, amt) => { const d = ((target - h + 540) % 360) - 180; return h + Math.sign(d) * Math.min(Math.abs(d), amt); };
/** [deep shade, shade, base, lit, highlight] */
function roofRamp(base) {
  const [h, s, l] = toHsl(hex(base));
  return [
    toRgb([towards(h, 240, 26), s * 0.85, l * 0.58]),
    toRgb([towards(h, 240, 14), s * 0.92, l * 0.78]),
    toRgb([h, s, l]),
    toRgb([towards(h, 50, 10), Math.min(1, s * 1.04), Math.min(0.92, l * 1.16 + 0.03)]),
    toRgb([towards(h, 50, 18), s * 0.8, Math.min(0.95, l * 1.32 + 0.06)]),
  ];
}
const ROOFS = ['#424b5c', '#8f4f3b', '#557657', '#8a765e', '#62628a', '#a08c6a', '#6b5a7a', '#9a5848'].map(roofRamp);
const DISTRICT_ROOF = {
  ai: roofRamp('#6e8096'), games: roofRamp('#94507a'), sim: roofRamp('#8c7050'), tools: roofRamp('#7a7a80'),
  forks: roofRamp('#7a5e48'), writing: roofRamp('#6a5240'), web: roofRamp('#424b5c'), personal: roofRamp('#6a5240'),
};
const PEOPLE = [[214, 90, 90], [90, 130, 214], [240, 200, 90], [120, 190, 120], [236, 232, 222], [180, 110, 200], [240, 150, 80], [90, 190, 200]];
const CARS = [[236, 196, 64], [214, 222, 232], [198, 70, 58], [72, 98, 150], [64, 64, 72], [236, 236, 230], [104, 140, 96], [150, 104, 70]];

const pack = (r, g, b, a = 255) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
const shadeRamp = (ramp, v, x, y) => { const n = ramp.length; const f = Math.max(0, Math.min(0.999, v)) * (n - 1); const i = Math.floor(f); const t = f - i; return ramp[Math.min(n - 1, i + (t > P.bt(x, y) ? 1 : 0))]; };

export class PixelMap {
  constructor(game) {
    this.g = game; const W = (this.W = BOUNDS.maxX - BOUNDS.minX), H = (this.H = BOUNDS.maxZ - BOUNDS.minZ);
    this.base = new Uint32Array(W * H);
    this.canvas = document.createElement('canvas'); this.canvas.width = W; this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d');
    this.img = this.ctx.createImageData(W, H); this.frame = new Uint32Array(this.img.data.buffer);
    this.light = new Float32Array(W * H); // night light map (lamps, windows)
    this.water = []; // [index, edge 0..1, x, y]
    this.surf = []; // sea pixels near the shore: [index, depth, x, y]
    this.flies = []; // firefly spawn points (parks, shrine garden)
    this.t = 0; this.acc = 1;
    this.buildBase();
  }

  px(x, z) { return [Math.floor(x - BOUNDS.minX), Math.floor(z - BOUNDS.minZ)]; }

  buildBase() {
    const { W, H, base } = this, gr = this.g.world.ground;
    const CL = { [S.GRASS]: 'grass', [S.PARK]: 'park', [S.ROAD]: 'road', [S.WALK]: 'walk', [S.PLAZA]: 'plaza', [S.COBBLE]: 'cobble', [S.GRAVEL]: 'gravel', [S.BALLAST]: 'ballast', [S.HANA]: 'ballast', [S.PLATFORM]: 'platform', [S.BRIDGE]: 'bridge', [S.SAND]: 'sand' };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const wx = BOUNDS.minX + x + 0.5, wz = BOUNDS.minZ + y + 0.5; const c = gr.classAt(wx, wz);
      let ramp = RAMP[CL[c]] || RAMP.grass, v;
      if (c === S.WATER || c === S.SAND) {
        const cd = coastDistance(wx, wz), river = Math.abs(wz - riverZ(wx)) < RIVER.halfW + 6 && cd > -2;
        if (c === S.WATER && !river && cd < 4) { // open sea: depth ramp baked into the base, shore pixels animated live
          const dep = SEA_LEVEL - terrainHeight(wx, wz), rk = rockiness(wx, wz);
          let v = 0.06 + 0.8 * Math.exp(-dep / 2.6) + P.fbm(x * 0.05, y * 0.05, 2, 13) * 0.12;
          if (((x * 3 + y * 7) % 23 === 0) && P.noise(x * 0.07, y * 0.02, 5) > 0.62) v += 0.12; // swell streaks
          const [r, g, b] = shadeRamp(RAMP.sea, v, x, y); base[y * W + x] = pack(r, g, b);
          if (dep < 1.4 || rk > 0.4 && dep < 4) this.surf.push([y * W + x, dep, x, y]);
          continue;
        }
        if (c === S.WATER) { this.water.push([y * W + x, this.edgeOf(wx, wz), x, y]); base[y * W + x] = 0; continue; }
        v = 0.25 + beachBand(wx, wz) * 0.6 + P.fbm(x * 0.15, y * 0.15, 2, 17) * 0.18; // wet sand darker toward the sea
        if (P.hash(x, y, 53) > 0.993) v -= 0.25; // shells & pebbles
      }
      if (c === S.GRASS || c === S.PARK) {
        // relief: elevation picks the material, a top-left light shades the slopes (hillshade)
        const h0 = terrainHeight(wx, wz), slope = (terrainHeight(wx + 1, wz + 1) - terrainHeight(wx - 1, wz - 1)) * 0.5;
        v = 0.25 + P.fbm(x * 0.035, y * 0.035, 3, 7) * 0.75;
        const out = c === S.GRASS && (Math.abs(wx) > 238 || wz < -228 || wz > 232);
        if (out && h0 < 2) { ramp = RAMP.field; v = 0.45 + P.fbm(x * 0.09, y * 0.09, 2, 21) * 0.5; } // dune grass
        if (out && rockiness(wx, wz) > 0.4 && h0 > 1) { ramp = RAMP.rock; v = 0.3 + P.noise(x * 0.3, y * 0.3, 3) * 0.35 - slope * 0.2; } // headland cliffs
        if (h0 > 14) { ramp = RAMP.rock; v = 0.35 + (h0 - 14) / 22 + P.noise(x * 0.25, y * 0.25, 3) * 0.2; }
        else if (h0 > 6) { ramp = RAMP.moss; v = 0.3 + P.fbm(x * 0.08, y * 0.08, 2, 5) * 0.6; }
        v -= slope * 0.11;
        if (c === S.PARK && P.hash(x, y, 31) > 0.985) { base[y * W + x] = pack(...[[246, 214, 120], [240, 170, 190], [250, 246, 236]][P.hash(x, y, 7) * 3 | 0]); continue; } // flowers
        if (c === S.PARK || (c === S.GRASS && h0 > 3 && h0 < 9)) if (P.hash(x, y, 41) > 0.996) this.flies.push([wx, wz]);
      }
      else if (c === S.COBBLE) v = ((x + (y >> 1)) % 3 === 0 || y % 2 === 0 ? 0.35 : 0.75) - P.noise(x * 0.3, y * 0.3) * 0.2;
      else if (c === S.ROAD) v = 0.5 + (P.noise(x * 0.4, y * 0.4) - 0.5) * 0.35;
      else if (c === S.BALLAST || c === S.HANA) v = P.hash(x, y) * 0.6 + 0.2;
      else if (c === S.PLAZA) v = (x % 4 === 0 || y % 4 === 0) ? 0.25 : 0.55 + P.fbm(x * 0.12, y * 0.12, 2, 3) * 0.4; // paving joints
      else if (c === S.BRIDGE) v = y % 2 ? 0.75 : 0.4; // planks
      else if (c !== S.SAND) v = 0.45 + P.fbm(x * 0.12, y * 0.12, 2, 3) * 0.5;
      const [r, g, b] = shadeRamp(ramp, v, x, y);
      base[y * W + x] = pack(r, g, b);
    }
    this.paintRoads();
    // main railway: ballast already in the ground; sleepers then rails on top
    const rp = railPath();
    for (let s = 0; s < rp.length; s += 2) { const p = rp.at(s); for (let k = -1.3; k <= 1.3; k += 0.5) this.put(p.x + p.dz * k, p.z - p.dx * k, [92, 72, 56], 0.75); }
    for (let s = 0; s < rp.length; s += 0.5) { const p = rp.at(s); for (const off of [-0.7, 0.7]) this.put(p.x + p.dz * off, p.z - p.dx * off, [178, 180, 188]); }
    for (const tp of [tramPath(), tram3Path()]) for (let s = 0; s < tp.length; s += 0.6) { const p = tp.at(s); for (const off of [-0.7, 0.7]) this.put(p.x + p.dz * off, p.z - p.dx * off, [126, 130, 140], 0.8); }
    // Ever Bus loops: a thin line in each line's colour along its lane, stops as cream dots (school-bus stops yellow)
    const bm = this.g.transport?.buses?.mapLines?.();
    if (bm) {
      for (const L of bm.lines) { const c = hex(L.color); for (let i = 0; i < L.pts.length; i++) { const [x, z] = L.pts[i], [nx, nz] = L.pts[Math.min(L.pts.length - 1, i + 1)], dx = nx - x, dz = nz - z, l = Math.hypot(dx, dz) || 1; for (const o of [0, 0.9]) this.put(x + (dz / l) * o, z - (dx / l) * o, c, 0.9); } } // 2 px line along the lane
      for (const st of bm.stops) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) this.put(st.x + dx, st.z + dz, st.school ? [240, 196, 60] : [250, 244, 226]);
    }
    // Hana Line: warm ballast bed off-street, sleepers, twin tracks (single on the depot spur)
    const sky = skyPath(), inTunnel = (p) => terrainHeight(p.x, p.z) > 5; // the line dives under the mountain
    for (const sp of [sky, depotPath()]) {
      const wide = sp === sky ? 5 : 2.5, tracks = sp === sky ? [-SKY.gauge, SKY.gauge] : [0];
      for (let s = 0; s < sp.length; s += 0.5) { const p = sp.at(s); if (gr.classAt(p.x, p.z) === S.ROAD || inTunnel(p)) continue; for (let k = -wide + 1; k <= wide - 1; k += 0.7) this.put(p.x + p.dz * k, p.z - p.dx * k, [116, 107, 98]); }
      for (let s = 0; s < sp.length; s += 1.6) { const p = sp.at(s); if (inTunnel(p)) continue; for (const t of tracks) for (let k = -1.1; k <= 1.1; k += 0.5) this.put(p.x + p.dz * (t + k), p.z - p.dx * (t + k), [86, 66, 54], 0.7); }
      for (let s = 0; s < sp.length; s += 0.5) { const p = sp.at(s); if (inTunnel(p)) continue; for (const t of tracks) for (const r of [-0.7, 0.7]) this.put(p.x + p.dz * (t + r), p.z - p.dx * (t + r), [184, 172, 168]); }
      // tunnel portals: a dark arch mouth with a stone lintel where the track meets the hillside
      for (let s = 0, was = inTunnel(sp.at(0)); s < sp.length; s += 0.5) {
        const p = sp.at(s), now = inTunnel(p); if (now === was) continue; was = now;
        for (let k = -wide; k <= wide; k += 0.5) for (let d = 0; d <= 2; d += 0.5) { const q = sp.at(s + (now ? d : -d)); this.put(q.x + q.dz * k, q.z - q.dx * k, Math.abs(k) > wide - 0.8 ? [150, 146, 140] : [24, 22, 30]); }
      }
    }
    this.tunnel = inTunnel; this.sky = sky;
    for (const st of this.g.world.sky?.stations || []) { const p = sky.at(st.s); for (const side of [-4.2, 4.2]) for (let k = -14; k <= 14; k += 0.5) { const q = sky.at(st.s + k); this.put(q.x + q.dz * side, q.z - q.dx * side, [214, 204, 186]); } void p; }
    this.paintRoofs();
    this.paintTrees();
    for (const l of this.g.world.lamps) this.addLight(l.x, l.z, 4.5, 1);
    for (const f of this.g.world.factories) this.addLight(f.gate.x, f.gate.z, 3, 0.8);
  }

  /** Lane paint: dashed centre line and zebra crossings where avenues meet. */
  paintRoads() {
    const gr = this.g.world.ground, half = ROAD_W / 2;
    const segs = ROADS.map((r) => ({ ...r, h: Math.abs(r.a[1] - r.b[1]) < 0.01 }));
    const xs = []; // intersections
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
      const A = segs[i], B = segs[j]; if (A.h === B.h) continue;
      const hs = A.h ? A : B, vs = A.h ? B : A, x = vs.a[0], z = hs.a[1];
      if (x >= Math.min(hs.a[0], hs.b[0]) - 1 && x <= Math.max(hs.a[0], hs.b[0]) + 1 && z >= Math.min(vs.a[1], vs.b[1]) - 1 && z <= Math.max(vs.a[1], vs.b[1]) + 1) xs.push([x, z]);
    }
    const nearX = (x, z) => xs.some(([a, b]) => Math.abs(a - x) < half + 3 && Math.abs(b - z) < half + 3);
    const isRoad = (x, z) => gr.classAt(x, z) === S.ROAD;
    for (const r of segs) {
      const [x0, z0] = r.a, [x1, z1] = r.b, L = Math.hypot(x1 - x0, z1 - z0), ux = (x1 - x0) / L, uz = (z1 - z0) / L;
      for (let s = 0; s < L; s += 1) {
        if ((s | 0) % 5 > 1) continue; const x = x0 + ux * s, z = z0 + uz * s;
        if (!isRoad(x, z) || nearX(x, z)) continue; this.put(x, z, [222, 206, 150], 0.7);
      }
    }
    for (const [x, z] of xs) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const cx = x + dx * (half + 2.2), cz = z + dz * (half + 2.2); if (!isRoad(cx, cz)) continue;
      for (let k = -half + 0.5; k < half; k += 1) { if (((k + 10) | 0) % 2) continue; for (let d = -1; d <= 1; d++) this.put(cx + dz * k + dx * d, cz + dx * k + dz * d, [236, 232, 222], 0.85); }
    }
  }

  /** Roofs: drop shadow, then per type — gabled (lit/shaded pitch + ridge), flat (parapet + plant), small (hip). */
  paintRoofs() {
    const pb = this.g.world.projectBuildings, roofs = [];
    for (const bl of this.g.world.blockers) {
      const w = bl.maxX - bl.minX, d = bl.maxZ - bl.minZ; if (w * d < 5 || w < 1.6 || d < 1.6) continue;
      const cx = (bl.minX + bl.maxX) / 2, cz = (bl.minZ + bl.maxZ) / 2, hsh = P.hash(Math.floor(cx), Math.floor(cz), 3);
      let ramp = ROOFS[Math.floor(hsh * ROOFS.length) % ROOFS.length];
      const proj = pb.find((b) => Math.abs(b.center.x - cx) < 4 && Math.abs(b.center.z - cz) < 4);
      if (proj) ramp = DISTRICT_ROOF[proj.district] || ramp;
      const kind = w * d > 260 ? 'flat' : w > 4 && d > 4 ? (hsh > 0.78 ? 'flat' : 'gable') : 'hip';
      roofs.push({ bl, ramp, kind, w, d, hsh });
    }
    for (const { bl } of roofs) { this.rect(bl.minX + 1, bl.minZ + 1, bl.maxX + 1.6, bl.maxZ + 2, [20, 24, 46], 0.28); this.rect(bl.maxX, bl.minZ + 1, bl.maxX + 1, bl.maxZ + 1, [20, 24, 46], 0.18); }
    for (const { bl, ramp, kind, w, d, hsh } of roofs) {
      const { minX: x0, minZ: z0, maxX: x1, maxZ: z1 } = bl, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
      if (kind === 'gable') {
        if (w >= d) { this.rect(x0, z0, x1, mz, ramp[3], 1); this.rect(x0, mz, x1, z1, ramp[1], 1); for (let x = x0 + 1; x < x1 - 1; x += 2) { this.rect(x, z0 + 1, x + 1, mz - 0.5, ramp[2], 0.35); } this.rect(x0, mz - 0.5, x1, mz + 0.5, ramp[4], 1); }
        else { this.rect(x0, z0, mx, z1, ramp[3], 1); this.rect(mx, z0, x1, z1, ramp[1], 1); for (let z = z0 + 1; z < z1 - 1; z += 2) { this.rect(x0 + 1, z, mx - 0.5, z + 1, ramp[2], 0.35); } this.rect(mx - 0.5, z0, mx + 0.5, z1, ramp[4], 1); }
        this.rect(x0, z1 - 1, x1, z1, ramp[0], 1); // eave shadow line
      } else if (kind === 'flat') {
        this.rect(x0, z0, x1, z1, ramp[2], 1);
        this.rect(x0, z0, x1, z0 + 1, ramp[4], 1); this.rect(x0, z0, x0 + 1, z1, ramp[3], 1);
        this.rect(x0, z1 - 1, x1, z1, ramp[0], 1); this.rect(x1 - 1, z0, x1, z1, ramp[1], 1);
        // rooftop plant: AC boxes, a skylight or a solar array (deterministic per building)
        if (w > 6 && d > 6) {
          if (hsh > 0.5) { for (let x = x0 + 2; x < x1 - 4; x += 4) for (let z = z0 + 2; z < z1 - 3; z += 3) { this.rect(x, z, x + 3, z + 2, [40, 58, 96], 1); this.rect(x, z, x + 3, z + 0.9, [92, 120, 170], 1); } }
          else { const ax = x0 + 2 + Math.floor(hsh * 7) % Math.max(1, w - 5), az = z0 + 2; this.rect(ax, az, ax + 2, az + 2, [168, 170, 176], 1); this.put(ax + 1, az + 1, [96, 98, 108]); this.rect(ax + 2, az + 2, ax + 3, az + 3, [30, 30, 46], 0.4); this.rect(x1 - 4, z1 - 4, x1 - 2, z1 - 2, [150, 196, 214], 1); }
        }
      } else {
        this.rect(x0, z0, x1, z1, ramp[2], 1); this.rect(x0, z0, x1, z0 + 1, ramp[3], 1); this.rect(x0, z0, x0 + 1, z1, ramp[3], 1);
        this.rect(x0, z1 - 1, x1, z1, ramp[0], 1); this.rect(x1 - 1, z0, x1, z1, ramp[1], 1); this.put(mx, mz, ramp[4]);
      }
      // windows that glow at night (sparse, a few per roof)
      for (let x = x0 + 1.5; x < x1 - 1; x += 2.5) for (let z = z0 + 1.5; z < z1 - 1; z += 3) if (P.hash(Math.floor(x), Math.floor(z), 5) > 0.72) this.addLight(x, z, 1.4, 0.7);
    }
  }

  paintTrees() {
    for (const [x, z, kind, s] of this.g.world.treePts) {
      const ramp = kind === 1 ? RAMP.sakura : kind === 2 ? RAMP.pine : RAMP.canopy; const r = kind === 1 ? 2.6 : Math.max(1.6, s * 0.38);
      this.disc(x + 1, z + 1.4, r, [20, 30, 40], 0.34); // shadow
      if (kind === 1) for (let k = 0; k < 9; k++) { const a = P.hash(Math.floor(x), k, 9) * 6.28, d = r + 1 + P.hash(k, Math.floor(z), 4) * 3; this.put(x + Math.cos(a) * d, z + Math.sin(a) * d, [246, 200, 214], 0.75); } // fallen petals
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        const d2 = (dx * dx + dz * dz) / (r * r); if (d2 > 1) continue;
        const lit = 0.75 - (dx + dz) / (2.6 * r) * 0.6 - d2 * 0.35 + P.noise((x + dx) * 0.7, (z + dz) * 0.7) * 0.25;
        const [px, py] = this.px(x + dx, z + dz);
        this.put(x + dx, z + dz, shadeRamp(ramp, lit, px, py));
      }
    }
  }

  edgeOf(x, z) {
    const pe = ((x - POND.x) / POND.rx) ** 2 + ((z - POND.z) / POND.rz) ** 2;
    if (pe < 1) return 1 - Math.sqrt(pe);
    return Math.max(0, 1 - Math.abs(z - riverZ(x)) / RIVER.halfW);
  }

  put(x, z, c, a = 1) {
    const [px, py] = this.px(x, z); if (px < 0 || py < 0 || px >= this.W || py >= this.H) return;
    const i = py * this.W + px, o = this.base[i];
    if (a >= 1 || !o) { this.base[i] = pack(c[0], c[1], c[2]); return; }
    const r = o & 255, g = (o >>> 8) & 255, b = (o >>> 16) & 255;
    this.base[i] = pack(r + (c[0] - r) * a, g + (c[1] - g) * a, b + (c[2] - b) * a);
  }
  rect(x0, z0, x1, z1, c, a) { for (let z = Math.floor(z0); z < z1; z++) for (let x = Math.floor(x0); x < x1; x++) this.put(x, z, c, a); }
  disc(cx, cz, r, c, a) { for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dz * dz <= r * r) this.put(cx + dx, cz + dz, c, a); }
  addLight(x, z, r, k) {
    const [cx, cy] = this.px(x, z);
    for (let dy = -Math.ceil(r); dy <= r; dy++) for (let dx = -Math.ceil(r); dx <= r; dx++) {
      const px = cx + dx, py = cy + dy; if (px < 0 || py < 0 || px >= this.W || py >= this.H) continue;
      const f = Math.max(0, 1 - Math.hypot(dx, dy) / r); this.light[py * this.W + px] = Math.min(1.4, this.light[py * this.W + px] + f * f * k);
    }
  }

  /** Composite the live layer. Call every frame; it redraws ~12×/s. Returns true when a new frame was drawn.
   *  `view` = { x0, y0, x1, y1 } (pixel rect): only that window is animated & uploaded (the minimap shows ~1% of the
   *  island); omit it (big map open) for the whole island. Pixels outside the window just hold the base layer. */
  update(dt, view = null) {
    this.t += dt; this.acc += dt;
    if (this.acc < 1 / 12) return false;
    this.acc = 0;
    const { W, H, frame, base, t, light: L } = this, g = this.g;
    const X0 = view ? Math.max(0, view.x0 | 0) : 0, Y0 = view ? Math.max(0, view.y0 | 0) : 0;
    const X1 = view ? Math.min(W, Math.ceil(view.x1)) : W, Y1 = view ? Math.min(H, Math.ceil(view.y1)) : H;
    if (X1 <= X0 || Y1 <= Y0) return false;
    const out = (x, y) => x < X0 || y < Y0 || x >= X1 || y >= Y1;
    const night = g.dayNight.night, nk = night > 0.15 ? Math.min(1, (night - 0.15) / 0.6) : 0;
    frame.set(base);
    // water: depth ramp, drifting ripple bands, foam at the banks, sun glints by day / lamp reflections by night
    const wr = RAMP.water;
    for (const [i, edge, x, y] of this.water) {
      if (out(x, y)) continue;
      const n = P.noise(x * 0.18 + t * 0.35, y * 0.3 + Math.sin(t * 0.2) * 0.4, 9) * 0.6 + P.noise(x * 0.5 - t * 0.6, y * 0.5, 4) * 0.4;
      let v = 0.12 + (1 - Math.min(1, edge * 1.6)) * 0.42 + n * 0.3;
      const band = Math.sin(x * 0.45 - y * 0.9 + t * 1.6 + n * 3); if (band > 0.93 && edge > 0.2) v += 0.25; // shimmer streaks
      if (edge < 0.08) v = 0.84 + n * 0.12; // foam lip
      if (!nk && n > 0.84 && ((x + y + Math.floor(t * 3)) & 7) === 0) v = 1; // sun glints
      const [r, gg, b] = shadeRamp(wr, v, x, y);
      frame[i] = pack(r, gg, b);
    }
    // sea: surf rolls onto the beaches and breaks around the headland rocks
    for (const [i, dep, x, y] of this.surf) {
      if (out(x, y)) continue;
      const k = Math.sin(dep * 7 - t * 2.1 + P.noise(x * 0.05, y * 0.05, 7) * 6);
      if (dep < 0.25 ? k > -0.6 : k > 0.86) frame[i] = pack(232, 246, 242);
    }
    // cloud shadows drift across the town (checkerboard dither keeps them soft)
    const cloud = g.weather?.cur?.cloud ?? 0.3;
    if (cloud > 0.1) { // noise sampled on a 4 m grid (cheap), edges softened by the checkerboard + Bayer threshold
      const G = 4, gw = Math.ceil(W / G) + 1, gh = Math.ceil(H / G) + 1, thr = 0.62 - cloud * 0.12;
      const cg = this.cloudGrid || (this.cloudGrid = new Float32Array(gw * gh));
      const j0 = (Y0 / G) | 0, j1 = Math.min(gh - 1, ((Y1 / G) | 0) + 1), i0 = (X0 / G) | 0, i1 = Math.min(gw - 1, ((X1 / G) | 0) + 1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cg[j * gw + i] = P.noise(i * G * 0.012 + t * 0.03, j * G * 0.012 + t * 0.012, 11);
      for (let y = Y0; y < Y1; y++) { const j = (y / G) | 0, fy = (y % G) / G; for (let x = X0 + ((X0 + y) & 1); x < X1; x += 2) {
        const i = (x / G) | 0, fx = (x % G) / G, a = cg[j * gw + i], b = cg[j * gw + i + 1], c = cg[(j + 1) * gw + i], d = cg[(j + 1) * gw + i + 1];
        const v = (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
        if (v > thr + (P.bt(x, y) - 0.5) * 0.02) { const k = y * W + x, o = frame[k]; frame[k] = pack((o & 255) * 0.86, ((o >>> 8) & 255) * 0.86, ((o >>> 16) & 255) * 0.9); }
      } }
    }
    const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) frame[y * W + x] = c; };
    const dot = (wx, wz, c, rad = 0) => { const [px, py] = this.px(wx, wz); for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) set(px + dx, py + dy, c); };
    const glow = []; // dynamic lights for the night pass: [x, y, r, k]
    // a rolling stock car: oriented body 3 px wide, darker ends, windows lit at night
    const car = (path, s, len, body, stripe, front) => {
      for (let k = -len / 2; k <= len / 2; k += 0.5) {
        const p = path.at(s + k), end = Math.abs(k) > len / 2 - 0.8;
        if (path === this.sky && this.tunnel(p)) continue;
        for (let w = -1; w <= 1; w++) {
          const wx = p.x + p.dz * w, wz = p.z - p.dx * w;
          const win = w !== 0 && !end && ((k * 2) | 0) % 3 !== 0;
          dot(wx, wz, end ? pack(body[0] * 0.7, body[1] * 0.7, body[2] * 0.75) : w === 0 ? pack(...stripe) : win && nk > 0.3 ? pack(255, 226, 150) : pack(...body));
        }
      }
      if (front && nk) { const p = path.at(s + front * (len / 2 + 1)); const [x, y] = this.px(p.x, p.z); glow.push([x, y, 4, 0.9]); }
    };
    // chimney smoke puffs (looping, drift downwind)
    for (const e of [...g.world.factories.flatMap((f) => f.emitters), ...(g.world.chimneys || []).map((pos) => ({ pos }))]) {
      for (let k = 0; k < 4; k++) {
        const ph = (t * 0.25 + k / 4) % 1; const [px, py] = this.px(e.pos.x + ph * 6, e.pos.z - ph * 9); const r = 1 + ph * 2; const a = (1 - ph) * 0.55;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r) { const x = px + dx | 0, y = py + dy | 0; if (x < 0 || y < 0 || x >= W || y >= H) continue; const i = y * W + x, o = frame[i]; frame[i] = pack((o & 255) + (235 - (o & 255)) * a, ((o >>> 8) & 255) + (232 - ((o >>> 8) & 255)) * a, ((o >>> 16) & 255) + (228 - ((o >>> 16) & 255)) * a); }
      }
    }
    // citizens: 1 px figure in their own colour with a 1 px shadow
    for (const a of g.agents.agents) {
      if (!a.visibleInWorld) continue;
      const c = PEOPLE[a.id % PEOPLE.length];
      dot(a.pos.x + 0.7, a.pos.z + 0.9, pack(36, 34, 52)); dot(a.pos.x, a.pos.z, pack(c[0], c[1], c[2]));
    }
    // road vehicles: 2×3 oriented body, dark windscreen, headlights at night
    g.transport.cars.forEach((cv, i) => {
      if (!cv.pos) return; const f = cv.fwd || { x: 1, z: 0 }; const c = CARS[i % CARS.length], lx = -f.z, lz = f.x;
      for (let k = -1.5; k <= 1.5; k += 0.75) for (const w of [-0.4, 0.4]) dot(cv.pos.x + f.x * k + lx * w, cv.pos.z + f.z * k + lz * w, k > 0.6 && k < 1.2 ? pack(40, 46, 64) : pack(...c));
      if (nk) { const [x, y] = this.px(cv.pos.x + f.x * 3.5, cv.pos.z + f.z * 3.5); glow.push([x, y, 3, 0.7]); }
    });
    // Ever Bus: oriented bodies 3 px wide (green / blue city livery, yellow school bus), lit windows at night
    for (const v of g.transport.services?.vehicles || []) {
      if (!v.bus || !v.pos) continue;
      const f = v.fwd, half = (v.size?.z ?? 9.6) / 2, body = v.type === 'schoolBus' ? [246, 197, 49] : v.line?.id === 'E' ? [236, 240, 244] : [241, 236, 224], band = v.type === 'schoolBus' ? [60, 52, 40] : hex(v.line?.color || '#2f8a5a');
      for (let k = -half; k <= half; k += 0.5) for (let w = -1; w <= 1; w++) { const win = w !== 0 && Math.abs(k) < half - 0.8 && ((k * 2) | 0) % 3 !== 0; dot(v.pos.x + f.x * k + f.z * w, v.pos.z + f.z * k - f.x * w, w === 0 ? pack(...band) : win && nk > 0.3 ? pack(255, 226, 150) : pack(...body)); }
      if (nk) { const [x, y] = this.px(v.pos.x + f.x * (half + 1), v.pos.z + f.z * (half + 1)); glow.push([x, y, 3, 0.7]); }
    }
    // trams: cream body with a green waistband
    for (const tr of g.transport.trams) if (tr.path) car(tr.path, tr.s, 10, [238, 228, 196], [60, 120, 86], tr.dir || 1);
    // Hana Line (花線): white cars with a sakura stripe
    for (const st of g.transport.skyTrains || []) { const n = st.cars?.length || 3, cl = st.carLen || 9; for (let i = 0; i < n; i++) car(st.path, st.s - i * cl * st.dir, cl - 1.2, [246, 246, 250], [226, 120, 150], i === 0 ? st.dir : 0); }
    // main line: silver cars with a navy stripe
    const train = g.transport.train;
    if (train) for (let i = 0; i < 3; i++) car(train.path, train.s + (1 - i) * train.carLen, train.carLen - 1.2, [214, 222, 234], [44, 62, 104], i === 0 ? 1 : 0);
    // depot shunter
    const sh = g.transport.shunter; if (sh?.path) car(sh.path, sh.s, 6, [214, 150, 62], [60, 52, 48], 0);
    // night: indigo dim + warm glows from lamps, windows, headlights; lamp reflections on water; fireflies
    if (nk) {
      for (const [cx, cy, r, k] of glow) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue; const f = Math.max(0, 1 - Math.hypot(dx, dy) / r); frame[y * W + x] = addWarm(frame[y * W + x], f * f * k * 140); }
      const flick = 0.92 + Math.sin(t * 2.3) * 0.04;
      for (let y = Y0; y < Y1; y++) for (let i = y * W + X0, ie = y * W + X1; i < ie; i++) {
        const o = frame[i]; let r = o & 255, gg = (o >>> 8) & 255, b = (o >>> 16) & 255;
        const lit = L[i] * nk * flick;
        r = r * (1 - 0.62 * nk) + lit * 180; gg = gg * (1 - 0.58 * nk) + lit * 122; b = b * (1 - 0.36 * nk) + lit * 52 + 14 * nk;
        frame[i] = pack(r > 255 ? 255 : r, gg > 255 ? 255 : gg, b > 255 ? 255 : b);
      }
      // water mirrors the lamps on the bank as shimmering streaks
      for (const [i, edge, x, y] of this.water) { if (edge < 0.1 || y < 3 || out(x, y)) continue; const src = Math.max(L[i - W * 3] || 0, L[i + W * 3] || 0); if (src > 0.25 && Math.sin(y * 1.7 + t * 5 + x * 0.3) > 0.2) frame[i] = addWarm(frame[i], src * nk * 70); }
      for (let k = 0; k < this.flies.length; k++) { const [fx, fz] = this.flies[k]; const ph = (t * 0.6 + k * 0.37) % 1; if (ph > 0.45) continue; const [x, y] = this.px(fx + Math.sin(t * 0.7 + k) * 3, fz + Math.cos(t * 0.5 + k * 2) * 2); set(x, y, pack(230, 240, 140)); }
    }
    if (view) this.ctx.putImageData(this.img, 0, 0, X0, Y0, X1 - X0, Y1 - Y0); else this.ctx.putImageData(this.img, 0, 0);
    return true;
  }
}

function addWarm(o, k) {
  const r = (o & 255) + k * 1.0, g = ((o >>> 8) & 255) + k * 0.72, b = ((o >>> 16) & 255) + k * 0.3;
  return pack(r > 255 ? 255 : r, g > 255 ? 255 : g, b > 255 ? 255 : b);
}
