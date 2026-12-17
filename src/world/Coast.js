// =====================================================================================================
// Coast.js — everland's island shoreline. Single source of truth for "where is the sea".
//
// The island outline is an offset of the outer ring road (a rounded rectangle) by a width that varies
// smoothly *along* the coast (periodic noise in the perimeter parameter → gentle bays & headlands),
// plus two hand-placed features: the rocky headland under the western mountain and a small cove at
// each river mouth. Everything is analytic and cheap (a few sines), safe to call per frame.
//
// PUBLIC API (stable — boats / whales / beach life build on this):
//   SEA_LEVEL                 water surface height of the ocean (= river surface, m)
//   coastDistance(x, z)       signed metres to the waterline: < 0 = sea, > 0 = land
//                             (≈ true distance; error < ~8 % thanks to the along-shore parametrisation)
//   isSea(x, z)               true outside the island outline (river channels are NOT sea)
//   waterDepth(x, z)          metres of water above the bed (≥ 0); also works in the river and pond
//   beachBand(x, z)           0..1 — 1 = dry sand, falls to 0 at the waterline (wet sand in between),
//                             0 on grass / rock / in the water
//   sandCover(x, z)           0..1 — sand material weight incl. the sea bed (0 = grass/rock)
//   rockiness(x, z)           0..1 — rocky coast (western headland)
//   shoreline(t)              { x, z, nx, nz } waterline point for t ∈ [0,1) clockwise from the
//                             north-west, with the outward (seaward) unit normal
//   shorePoint(t, off)        same, offset `off` metres along the normal (+ = out to sea, − = inland)
//   coastFrame(x, z)          { s, t, nx, nz, d, w, dune, head, bay } local frame of the nearest coast
//                             (d = metres outside the ring-road kerb, w = waterline offset from the kerb)
//   RIVER_MOUTHS              [{ x, z, dir }] where the river meets the sea (dir = ±1 along x)
//   riverHalfWidth(x)         river half width (flares into an estuary at the mouths)
//   coastHeight(x, z)         natural terrain of the coastal belt (dunes, beach, shelf, cliffs)
//   ISLAND_EXTENT             axis-aligned box that contains the whole waterline (+ margin)
// =====================================================================================================
import { RING, RIVER, riverZ, MOUNTAIN, ROAD_W, WALK_W } from '../data/layout.js';
import { terrainHeight } from './Ground.js';

export const SEA_LEVEL = -0.55;

const CX = (RING.minX + RING.maxX) / 2, CZ = (RING.minZ + RING.maxZ) / 2;
const HX = (RING.maxX - RING.minX) / 2, HZ = (RING.maxZ - RING.minZ) / 2;
const KERB = ROAD_W / 2 + WALK_W; // ring-road centreline → outer kerb
const LC = (Math.PI / 2) * 70;     // corner arc length in the perimeter parameter (nominal radius)
const L1 = 2 * HX, L2 = 2 * HZ;
const O = [0, L1, L1 + LC, L1 + LC + L2, L1 + 2 * LC + L2, 2 * L1 + 2 * LC + L2, 2 * L1 + 3 * LC + L2, 2 * L1 + 3 * LC + 2 * L2];
export const PERIMETER = 2 * L1 + 2 * L2 + 4 * LC;
const TAU = Math.PI * 2;

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// periodic along-shore noise (k = waves per lap)
const nz = (s, ks, ph, am) => { let v = 0; for (let i = 0; i < ks.length; i++) v += am[i] * Math.sin((TAU * ks[i] * s) / PERIMETER + ph[i]); return v; };
const KA = [2, 5, 9, 14], PA = [0.7, 2.1, 4.0, 1.3], AA = [0.45, 0.3, 0.17, 0.08];
const KB = [3, 4, 7, 11, 17], PB = [1.9, 0.4, 5.1, 2.6, 0.2], AB = [0.38, 0.27, 0.18, 0.11, 0.06];

const _f = { s: 0, t: 0, nx: 0, nz: 0, d: 0, w: 0, dune: 0, head: 0, bay: 0, bx: 0, bz: 0 };

/** Width terms for the coast at perimeter parameter s / base point (bx, bz) on the ring centreline rect. */
function widths(s, bx, bz, out) {
  const dune = 15 + 3 * nz(s, KA, PA, AA);
  const sand = 46 + 12 * nz(s, KB, PB, AB);
  // rocky headland where the western mountain meets the sea
  const head = Math.exp(-(((bz - MOUNTAIN.z) / 46) ** 2)) * smooth(HX - 70, HX, CX - bx);
  // small cove at each river mouth (east & west)
  const bay = Math.exp(-(((bz - RIVER.z) / 26) ** 2)) * smooth(HX - 70, HX, Math.abs(bx - CX));
  out.dune = dune; out.head = head; out.bay = bay;
  out.w = dune + Math.max(20, sand - 18 * bay) * (1 - 0.35 * head) + 34 * head;
  return out;
}

/** Local coast frame of (x, z). Returns a shared object (copy what you need). */
export function coastFrame(x, z, out = _f) {
  const qx = x - CX, qz = z - CZ;
  let s, bx, bz, nx, nzv, sd;
  const ox = qx > HX ? 1 : qx < -HX ? -1 : 0, oz = qz > HZ ? 1 : qz < -HZ ? -1 : 0;
  if (ox && oz) { // outside a corner: radial frame
    const cx = ox * HX, cz = oz * HZ, dx = qx - cx, dz = qz - cz, r = Math.hypot(dx, dz);
    nx = dx / r; nzv = dz / r; sd = r; bx = cx; bz = cz;
    // corner index & its start / end normals (clockwise: N, E, S, W)
    let k, n0x, n0z, n1x, n1z;
    if (ox > 0 && oz < 0) { k = 1; n0x = 0; n0z = -1; n1x = 1; n1z = 0; }
    else if (ox > 0 && oz > 0) { k = 3; n0x = 1; n0z = 0; n1x = 0; n1z = 1; }
    else if (ox < 0 && oz > 0) { k = 5; n0x = 0; n0z = 1; n1x = -1; n1z = 0; }
    else { k = 7; n0x = -1; n0z = 0; n1x = 0; n1z = -1; }
    const a = Math.atan2(nx * n1x + nzv * n1z, nx * n0x + nzv * n0z);
    s = O[k] + (Math.min(Math.PI / 2, Math.max(0, a)) / (Math.PI / 2)) * LC;
  } else {
    // nearest edge (outside: the one we're beyond; inside: the closest)
    let e;
    if (oz < 0) e = 0; else if (ox > 0) e = 2; else if (oz > 0) e = 4; else if (ox < 0) e = 6;
    else {
      const dn = qz + HZ, de = HX - qx, ds = HZ - qz, dw = qx + HX, m = Math.min(dn, de, ds, dw);
      e = m === dn ? 0 : m === de ? 2 : m === ds ? 4 : 6;
    }
    const cx = Math.max(-HX, Math.min(HX, qx)), cz = Math.max(-HZ, Math.min(HZ, qz));
    if (e === 0) { nx = 0; nzv = -1; sd = -HZ - qz; s = O[0] + (cx + HX); bx = cx; bz = -HZ; }
    else if (e === 2) { nx = 1; nzv = 0; sd = qx - HX; s = O[2] + (cz + HZ); bx = HX; bz = cz; }
    else if (e === 4) { nx = 0; nzv = 1; sd = qz - HZ; s = O[4] + (HX - cx); bx = cx; bz = HZ; }
    else { nx = -1; nzv = 0; sd = -HX - qx; s = O[6] + (HZ - cz); bx = -HX; bz = cz; }
  }
  out.s = s; out.t = s / PERIMETER; out.nx = nx; out.nz = nzv; out.d = sd - KERB; out.bx = bx + CX; out.bz = bz + CZ;
  return widths(s, out.bx, out.bz, out);
}

export function coastDistance(x, z) { const f = coastFrame(x, z); return f.w - f.d; }
export function isSea(x, z) { return coastDistance(x, z) < 0; }
export function rockiness(x, z) { return smooth(0.3, 0.7, coastFrame(x, z).head); }

function sandCoverF(f) { return smooth(f.dune - 2, f.dune + 2, f.d) * (1 - smooth(0.3, 0.7, f.head)); }
export function sandCover(x, z) { return sandCoverF(coastFrame(x, z)); }
export function beachBand(x, z) { const f = coastFrame(x, z); return sandCoverF(f) * smooth(0, 7, f.w - f.d); }
export function waterDepth(x, z) { return Math.max(0, SEA_LEVEL - terrainHeight(x, z)); }

/** Natural height of the coastal belt (0 inside the ring). */
export function coastHeight(x, z) {
  if (Math.abs(x - CX) < HX && Math.abs(z - CZ) < HZ) return 0; // inside the ring: no coast term
  const f = coastFrame(x, z);
  if (f.d <= 0) return 0;
  const cd = f.w - f.d, rock = smooth(0.3, 0.7, f.head);
  if (cd >= 0) {
    const sw = f.w - f.dune;
    let h;
    if (f.d < f.dune) { // grassy dune strip with low hummocks
      const u = Math.max(0, (f.d - 2) / (f.dune - 2));
      h = 0.2 * smooth(0, 4, f.d) + 0.5 * Math.sin(Math.PI * u) ** 2 * (0.55 + 0.45 * Math.sin(f.s * 0.07 + Math.sin(f.s * 0.023) * 3));
    } else h = SEA_LEVEL + (0.2 - SEA_LEVEL) * Math.min(1, cd / sw);
    if (rock > 0) { // cliff-edged rocky plateau below the mountain
      const top = 5.5 + 1.2 * Math.sin(x * 0.19 + z * 0.07) * Math.cos(z * 0.23);
      h = Math.max(h, rock * top * smooth(0, 6, cd) * smooth(6, 18, f.d));
    }
    return h;
  }
  const s = -cd;
  const D = 2.6 * (1 - Math.exp(-((s / 16) ** 1.6))) + 9.6 * smooth(45, 170, s) + rock * 5 * (1 - Math.exp(-s / 5));
  return SEA_LEVEL - D;
}

/** River half width: flares into a sandy estuary over the last ~30 m before the sea. */
export function riverHalfWidth(x) { return RIVER.halfW + 5 * smooth(28, -4, coastDistance(x, riverZ(x))); }

/** Point on the shoreline. t ∈ [0,1) clockwise from the NW end of the north coast. */
export function shorePoint(t, off = 0) {
  let s = (((t % 1) + 1) % 1) * PERIMETER, k = 7;
  for (let i = 0; i < 8; i++) if (s < (O[i + 1] ?? PERIMETER)) { k = i; break; }
  const u = s - O[k];
  let bx, bz, nx, nzv;
  if (k === 0) { bx = -HX + u; bz = -HZ; nx = 0; nzv = -1; }
  else if (k === 2) { bx = HX; bz = -HZ + u; nx = 1; nzv = 0; }
  else if (k === 4) { bx = HX - u; bz = HZ; nx = 0; nzv = 1; }
  else if (k === 6) { bx = -HX; bz = HZ - u; nx = -1; nzv = 0; }
  else {
    const a = (u / LC) * (Math.PI / 2), C = { 1: [HX, -HZ, 0, -1, 1, 0], 3: [HX, HZ, 1, 0, 0, 1], 5: [-HX, HZ, 0, 1, -1, 0], 7: [-HX, -HZ, -1, 0, 0, -1] }[k];
    bx = C[0]; bz = C[1]; nx = C[2] * Math.cos(a) + C[4] * Math.sin(a); nzv = C[3] * Math.cos(a) + C[5] * Math.sin(a);
  }
  const f = widths(s, bx + CX, bz + CZ, {});
  const r = KERB + f.w + off;
  return { x: bx + CX + nx * r, z: bz + CZ + nzv * r, nx, nz: nzv };
}
export function shoreline(t) { return shorePoint(t, 0); }

/** Box containing the whole waterline (computed once). */
export const ISLAND_EXTENT = (() => {
  const e = { minX: 1e9, maxX: -1e9, minZ: 1e9, maxZ: -1e9 };
  for (let i = 0; i < 1024; i++) { const p = shorePoint(i / 1024); e.minX = Math.min(e.minX, p.x); e.maxX = Math.max(e.maxX, p.x); e.minZ = Math.min(e.minZ, p.z); e.maxZ = Math.max(e.maxZ, p.z); }
  return e;
})();

/** Where the river reaches the sea (centre of the mouth on the waterline). */
export const RIVER_MOUTHS = [-1, 1].map((dir) => {
  let x = dir * 235; while (Math.abs(x) < 500 && coastDistance(x, riverZ(x)) > 0) x += dir;
  return { x, z: riverZ(x), dir };
});
