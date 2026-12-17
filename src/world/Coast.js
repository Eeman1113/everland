// =====================================================================================================
// Coast.js — everland's island shoreline. Single source of truth for "where is the sea".
//
// The island outline is an offset of LAND (the outer ring road's rectangle grown 200 m south by the
// reclamation — its south edge is the coastal road Kaigan-dōri) by a width that varies smoothly *along*
// the coast (periodic noise in the perimeter parameter → gentle bays & headlands), plus hand-placed
// features: the rocky headland under the western mountain, a small cove at each river mouth and the
// paved harbour quay on the south-east coast (HARBOUR). Analytic and cheap, safe to call per frame.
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
//                             north-west, with the outward (seaward) unit normal. t is the LEGACY
//                             perimeter parameter (pre-reclamation), so old t constants stay valid
//   shoreT(x, z)              inverse: t of the coast nearest to (x, z)
//   harbourWeight(x, z)       0..1 — paved quay / dredged berth of the south-east harbour
//   shorePoint(t, off)        same, offset `off` metres along the normal (+ = out to sea, − = inland)
//   coastFrame(x, z)          { s, t, nx, nz, d, w, dune, head, bay } local frame of the nearest coast
//                             (d = metres outside the LAND kerb, w = waterline offset from the kerb,
//                             hb = harbour weight)
//   RIVER_MOUTHS              [{ x, z, dir }] where the river meets the sea (dir = ±1 along x)
//   riverHalfWidth(x)         river half width (flares into an estuary at the mouths)
//   coastHeight(x, z)         natural terrain of the coastal belt (dunes, beach, shelf, cliffs)
//   ISLAND_EXTENT             axis-aligned box that contains the whole waterline (+ margin)
// =====================================================================================================
import { RING, LAND, HARBOUR, RIVER, riverZ, MOUNTAIN, ROAD_W, WALK_W } from '../data/layout.js';
import { terrainHeight } from './Ground.js';

export const SEA_LEVEL = -0.55;

// The coast is an offset of LAND: the ring-road rectangle plus the southern reclamation (its south edge is the
// coastal road Kaigan-dōri). Geometry below is in true arc length along LAND ("actual" s).
const CX = (LAND.minX + LAND.maxX) / 2, CZ = (LAND.minZ + LAND.maxZ) / 2;
const HX = (LAND.maxX - LAND.minX) / 2, HZ = (LAND.maxZ - LAND.minZ) / 2;
const KERB = ROAD_W / 2 + WALK_W; // coastal-road centreline → outer kerb
const LC = (Math.PI / 2) * 70;     // corner arc length in the perimeter parameter (nominal radius)
const L1 = 2 * HX, L2 = 2 * HZ;
const O = [0, L1, L1 + LC, L1 + LC + L2, L1 + 2 * LC + L2, 2 * L1 + 2 * LC + L2, 2 * L1 + 3 * LC + L2, 2 * L1 + 3 * LC + 2 * L2];
const P_ACTUAL = 2 * L1 + 2 * L2 + 4 * LC;
const TAU = Math.PI * 2;

// ---- legacy perimeter parameter ----------------------------------------------------------------------
// The public parameter t (shorePoint, coastFrame().t / .s, PERIMETER) is the island's ORIGINAL perimeter
// parameter (the ring-road rectangle before the reclamation), so every hard-coded t in Beach / Marine /
// SeaLife still names the same stretch of coast: the north, east and west beaches are untouched, the south
// beach moved south with the coast. The new east / west shores of the reclamation are folded into the
// south-east and south-west corner intervals (stretched ≈ 2.8×). The along-shore noise also runs on the
// legacy parameter, so the old coastline keeps its exact bays and headlands.
const EXT = LAND.maxZ - RING.maxZ;                    // metres of reclamation on the east & west shores
const L2L = RING.maxZ - RING.minZ;                     // legacy east / west edge length
export const PERIMETER = 2 * L1 + 2 * L2L + 4 * LC;    // legacy perimeter (≈ 2234 m) — t = s / PERIMETER
export const SHORE_LENGTH = P_ACTUAL;                  // true length of the reference outline
// piece boundaries: legacy s ↔ actual s (8 pieces; pieces 3 & 5 hold the reclamation shores)
const PL = [0, L1, L1 + LC, L1 + LC + L2L, L1 + 2 * LC + L2L, 2 * L1 + 2 * LC + L2L, 2 * L1 + 3 * LC + L2L, 2 * L1 + 3 * LC + 2 * L2L, PERIMETER];
const PA = [0, L1, L1 + LC, L1 + LC + L2L, O[4], O[5], O[6] + EXT, O[7], P_ACTUAL];
const remap = (s, from, to) => {
  let k = 7; for (let i = 0; i < 8; i++) if (s < from[i + 1]) { k = i; break; }
  const span = from[k + 1] - from[k];
  return to[k] + (span > 0 ? (s - from[k]) / span : 0) * (to[k + 1] - to[k]);
};
const toActual = (sl) => remap(((sl % PERIMETER) + PERIMETER) % PERIMETER, PL, PA);
const toLegacy = (sa) => remap(((sa % P_ACTUAL) + P_ACTUAL) % P_ACTUAL, PA, PL);

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// periodic along-shore noise (k = waves per lap)
const nz = (s, ks, ph, am) => { let v = 0; for (let i = 0; i < ks.length; i++) v += am[i] * Math.sin((TAU * ks[i] * s) / PERIMETER + ph[i]); return v; };
const KA = [2, 5, 9, 14], PA_ = [0.7, 2.1, 4.0, 1.3], AA = [0.45, 0.3, 0.17, 0.08];
const KB = [3, 4, 7, 11, 17], PB = [1.9, 0.4, 5.1, 2.6, 0.2], AB = [0.38, 0.27, 0.18, 0.11, 0.06];

const _f = { s: 0, t: 0, nx: 0, nz: 0, d: 0, w: 0, dune: 0, head: 0, bay: 0, hb: 0, bx: 0, bz: 0 };

/** Harbour weight (0..1) of a base point on the LAND rect: the quay along the south coast (HARBOUR.x0..x1). */
function harbourW(bx, bz) {
  if (bz < LAND.maxZ - 0.5) return 0;
  return smooth(HARBOUR.x0 - HARBOUR.ramp, HARBOUR.x0, bx) * smooth(HARBOUR.x1 + HARBOUR.ramp, HARBOUR.x1, bx);
}

/** Width terms for the coast at legacy perimeter parameter s / base point (bx, bz) on the LAND rect. */
function widths(s, bx, bz, out) {
  let dune = 15 + 3 * nz(s, KA, PA_, AA);
  const sand = 46 + 12 * nz(s, KB, PB, AB);
  // rocky headland where the western mountain meets the sea
  const head = Math.exp(-(((bz - MOUNTAIN.z) / 46) ** 2)) * smooth(HX - 70, HX, CX - bx);
  // small cove at each river mouth (east & west)
  const bay = Math.exp(-(((bz - RIVER.z) / 26) ** 2)) * smooth(HX - 70, HX, Math.abs(bx - CX));
  // the harbour: a paved quay apron (HARBOUR.apron m) ending in a vertical quay wall over deep water
  const hb = harbourW(bx, bz);
  let w = dune + Math.max(20, sand - 18 * bay) * (1 - 0.35 * head) + 34 * head;
  if (hb > 0) { w += (HARBOUR.apron - w) * hb; dune += (1 - dune) * hb; }
  out.dune = dune; out.head = head; out.bay = bay; out.hb = hb; out.w = w;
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
  const sl = toLegacy(s);
  out.s = sl; out.t = sl / PERIMETER; out.nx = nx; out.nz = nzv; out.d = sd - KERB; out.bx = bx + CX; out.bz = bz + CZ;
  return widths(sl, out.bx, out.bz, out);
}

/** coastFrame(x, z).d alone (metres outside the LAND kerb) — same arithmetic, without the along-shore width terms. */
export function coastKerbOffset(x, z) {
  const qx = x - CX, qz = z - CZ;
  const ox = qx > HX ? 1 : qx < -HX ? -1 : 0, oz = qz > HZ ? 1 : qz < -HZ ? -1 : 0;
  let sd;
  if (ox && oz) sd = Math.hypot(qx - ox * HX, qz - oz * HZ);
  else {
    let e;
    if (oz < 0) e = 0; else if (ox > 0) e = 2; else if (oz > 0) e = 4; else if (ox < 0) e = 6;
    else {
      const dn = qz + HZ, de = HX - qx, ds = HZ - qz, dw = qx + HX, m = Math.min(dn, de, ds, dw);
      e = m === dn ? 0 : m === de ? 2 : m === ds ? 4 : 6;
    }
    sd = e === 0 ? -HZ - qz : e === 2 ? qx - HX : e === 4 ? qz - HZ : -HX - qx;
  }
  return sd - KERB;
}
export function coastDistance(x, z) { const f = coastFrame(x, z); return f.w - f.d; }
export function isSea(x, z) { return coastDistance(x, z) < 0; }
export function rockiness(x, z) { return smooth(0.3, 0.7, coastFrame(x, z).head); }

export function sandCoverF(f) { return smooth(f.dune - 2, f.dune + 2, f.d) * (1 - smooth(0.3, 0.7, f.head)) * (1 - smooth(0.15, 0.6, f.hb)); }
/** 0..1 — paved harbour quay (south-east coast): 1 on the apron and its deep berths, 0 on natural coast. */
export function harbourWeight(x, z) { return coastFrame(x, z).hb; }
/** Legacy perimeter parameter t of the coast nearest to (x, z) (inverse of shorePoint). */
export function shoreT(x, z) { return coastFrame(x, z).t; }
export function sandCover(x, z) { return sandCoverF(coastFrame(x, z)); }
export function beachBand(x, z) { const f = coastFrame(x, z); return sandCoverF(f) * smooth(0, 7, f.w - f.d); }
export function waterDepth(x, z) { return Math.max(0, SEA_LEVEL - terrainHeight(x, z)); }

/** Natural height of the coastal belt (0 inside the ring). */
export function coastHeight(x, z, frame) {
  if (Math.abs(x - CX) < HX && Math.abs(z - CZ) < HZ) return 0; // inside the ring: no coast term
  const f = frame || coastFrame(x, z); // (callers may pass coastFrame(x, z) they already have)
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
    if (f.hb > 0) h += (0.1 - h) * f.hb; // flat quay apron (paved, see Ground)
    return h;
  }
  const s = -cd;
  let D = 2.6 * (1 - Math.exp(-((s / 16) ** 1.6))) + 9.6 * smooth(45, 170, s) + rock * 5 * (1 - Math.exp(-s / 5));
  if (f.hb > 0) D += (6.5 * smooth(0, 2.5, s) + 4 * smooth(20, 140, s) - D) * f.hb; // dredged berths below the quay wall
  return SEA_LEVEL - D;
}

/** River half width: flares into a sandy estuary over the last ~30 m before the sea. */
export function riverHalfWidth(x) { return RIVER.halfW + 5 * smooth(28, -4, coastDistance(x, riverZ(x))); }

/** Point on the shoreline. t ∈ [0,1) clockwise from the NW end of the north coast. */
export function shorePoint(t, off = 0) {
  const sl = (((t % 1) + 1) % 1) * PERIMETER;
  let s = toActual(sl), k = 7;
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
  const f = widths(sl, bx + CX, bz + CZ, {});
  const r = KERB + f.w + off;
  return { x: bx + CX + nx * r, z: bz + CZ + nzv * r, nx, nz: nzv };
}
export function shoreline(t) { return shorePoint(t, 0); }

/** Box containing the whole waterline (computed once). */
export const ISLAND_EXTENT = (() => {
  const e = { minX: 1e9, maxX: -1e9, minZ: 1e9, maxZ: -1e9 };
  for (let i = 0; i < 2048; i++) { const p = shorePoint(i / 2048); e.minX = Math.min(e.minX, p.x); e.maxX = Math.max(e.maxX, p.x); e.minZ = Math.min(e.minZ, p.z); e.maxZ = Math.max(e.maxZ, p.z); }
  return e;
})();

/** Where the river reaches the sea (centre of the mouth on the waterline). */
export const RIVER_MOUTHS = [-1, 1].map((dir) => {
  let x = dir * 235; while (Math.abs(x) < 500 && coastDistance(x, riverZ(x)) > 0) x += dir;
  return { x, z: riverZ(x), dir };
});
