import * as THREE from 'three';
import {
  BOUNDS, ROADS, ROAD_W, WALK_W, CURB_H, SQUARE, STATION_PLAZA, SHOTENGAI, RAIL, STATION,
  RIVER, riverZ, HILL, POND, FACTORY_PLOTS, COMMUNITY_CENTRE, BRIDGES, LEVEL_CROSSINGS, MOUNTAIN,
} from '../data/layout.js';
import { patchMaterial } from '../renderer/shaderPatch.js';
import { railPath, SplinePath } from './railPath.js';
import { SKYLINE_POINTS, SKY_DEPOT, SKY_STATIONS } from '../data/layout.js';
import { SEA_LEVEL, coastFrame, coastHeight, coastDistance, sandCover, riverHalfWidth, harbourWeight } from './Coast.js';

// Surface classes (also used by the nav grid)
export const S = { GRASS: 0, ROAD: 1, WALK: 2, PLAZA: 3, GRAVEL: 4, WATER: 5, BALLAST: 6, PARK: 7, PLATFORM: 8, COBBLE: 9, BRIDGE: 10, HANA: 11, SAND: 12 };
const RAISED = { [S.WALK]: CURB_H, [S.PLAZA]: CURB_H, [S.COBBLE]: CURB_H, [S.PLATFORM]: 0.95, [S.BALLAST]: 0.22, [S.GRAVEL]: 0.06, [S.ROAD]: 0.02, [S.BRIDGE]: CURB_H };
export const CELL = 0.5;

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Natural terrain height (coast, hill, mountain, river bed, pond) before paved layers. */
export function terrainHeight(x, z) {
  let h = coastHeight(x, z);
  const dh = Math.hypot(x - HILL.x, z - HILL.z);
  if (dh < HILL.r) h += HILL.h * smooth(HILL.r, HILL.r * 0.4, dh);
  const dm = Math.hypot(x - MOUNTAIN.x, (z - MOUNTAIN.z) * 0.8);
  if (dm < MOUNTAIN.r) {
    let hm = mountainRaw(x, z);
    // flat cuttings for the Hana Line and the western roads; they stop at a steep face where the cut would be
    // deeper than a portal (≈7 m) and the line continues in tunnel under the untouched mountain. Road faces are
    // decided on the road centreline so each portal face runs square across the carriageway.
    let k = 1 - smooth(6 + 6, 6, hanaPath().distanceTo(x, z)) * (1 - smooth(PORTAL_H - 1.2, PORTAL_H + 0.8, hm));
    for (const r of MTN_ROADS) {
      const [ax, az] = r.a, [bx, bz] = r.b, dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      const nx = ax + t * dx, nz = az + t * dz, d = Math.hypot(x - nx, z - nz);
      if (d < 13.2) k = Math.min(k, 1 - smooth(7.2 + 6, 7.2, d) * (1 - smooth(PORTAL_H - 1.2, PORTAL_H + 0.8, mountainRaw(nx, nz))));
    }
    h += hm * k;
  }
  const dz = Math.abs(z - riverZ(x));
  // the river runs out to sea: its bed flares into a sandy estuary and fades into the shelf offshore
  if (Math.abs(x) < 225) { if (dz < RIVER.halfW + 1) h -= RIVER.depth * smooth(RIVER.halfW + 0.2, RIVER.halfW - 2.5, dz); }
  else if (dz < RIVER.halfW + 7) {
    const hw = riverHalfWidth(x);
    if (dz < hw + 1) h -= RIVER.depth * smooth(hw + 0.2, hw - 2.5, dz) * smooth(-35, 0, coastDistance(x, z));
  }
  const pe = ((x - POND.x) / POND.rx) ** 2 + ((z - POND.z) / POND.rz) ** 2;
  if (pe < 1.3) h -= 1.1 * smooth(1.15, 0.6, pe);
  return h;
}

const PORTAL_H = 7;
function mountainRaw(x, z) {
  const dm = Math.hypot(x - MOUNTAIN.x, (z - MOUNTAIN.z) * 0.8);
  return dm < MOUNTAIN.r ? MOUNTAIN.h * smooth(MOUNTAIN.r, MOUNTAIN.r * 0.15, dm) * (0.85 + 0.15 * Math.sin(x * 0.21) * Math.cos(z * 0.17)) : 0;
}
let _hanaPath; const hanaPath = () => (_hanaPath ??= new SplinePath(SKYLINE_POINTS, { closed: true }));
const MTN_ROADS = ROADS.filter((r) => ['Ring West', 'Frontier West', 'Frontier North', 'Ring North'].includes(r.name));

/** Legacy: the river used to end at weirs here; it now flows out to the sea (see Coast.js). */
export const RIVER_END = 279, WEIR_X = 274;

/** Legacy: the wooded hills beyond the farm belt are now sea — kept so old imports keep working. */
export function outerHills() { return 0; }

/** Ground class of the coastal belt outside the ring-road kerb (cheap: no road / rail tests). */
function coastClass(x, z) {
  const dz = Math.abs(z - riverZ(x));
  if (dz < RIVER.halfW + 7 && dz < riverHalfWidth(x)) return S.WATER;
  const f = coastFrame(x, z);
  if (f.hb > 0.5) return f.d < f.w - 0.25 ? S.PLAZA : S.WATER; // harbour quay apron, wall straight into the berths
  if (coastHeight(x, z) < SEA_LEVEL - 0.3) return S.WATER; // shallow surf (< 0.3 m) stays walkable sand
  return sandCover(x, z) > 0.5 ? S.SAND : S.GRASS;
}

/** Hana station access: a footpath from the foot of each platform ramp straight out to the nearest street. */
function hanaFootpaths(path) {
  const segs = [];
  for (const st of SKY_STATIONS) {
    const s0 = path.project(st.x, st.z);
    for (const e of [-1, 1]) for (const side of [-1, 1]) {
      const p = path.at(s0 + e * 23.2), lx = p.dz * side, lz = -p.dx * side, o = 6.05;
      segs.push([p.x + lx * o, p.z + lz * o, p.x + lx * (o + 15), p.z + lz * (o + 15)]);
    }
  }
  return segs;
}

/** True when (x,z) is paved only by the rounded end cap of a road (no road passes through it). Hana corridor use. */
function roadEndOnly(x, z, sw) {
  for (const r of ROADS) {
    const [ax, az] = r.a, [bx, bz] = r.b, dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = ((x - ax) * dx + (z - az) * dz) / l2;
    if (t > 0 && t < 1 && Math.abs((x - ax) * dz - (z - az) * dx) / Math.sqrt(l2) < sw) return false;
  }
  return true;
}

// ---- sand: the terrain material blends a sand albedo / normal in by a per-vertex weight (sandW.x), with
// wet sand (sandW.y) darker and glossier toward the waterline. Textures: ground/sand_*_1k if present,
// otherwise a procedural grain so the beach never renders as grass.
export const sandUniforms = {
  uSandMap: { value: null }, uSandNormal: { value: null }, uSandTint: { value: new THREE.Color('#f0dcb4') }, uSandHasNormal: { value: 0 },
};
function proceduralSand() {
  const n = 256, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), im = g.createImageData(n, n);
  let r = 12345; const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < n * n; i++) { const v = 205 + rnd() * 40 - (rnd() > 0.985 ? 60 : 0); im.data.set([v, v * 0.93, v * 0.8, 255], i * 4); }
  g.putImageData(im, 0, 0); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; return t;
}
function loadSand() {
  if (sandUniforms.uSandMap.value) return;
  sandUniforms.uSandMap.value = proceduralSand();
  const flat = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1); flat.needsUpdate = true; sandUniforms.uSandNormal.value = flat;
  const L = new THREE.TextureLoader(), base = import.meta.env.BASE_URL + 'assets/textures/ground/';
  const tryLoad = (name, ok, exts = ['jpg', 'png', 'webp']) => { if (!exts.length) return; L.load(`${base}${name}.${exts[0]}`, ok, undefined, () => tryLoad(name, ok, exts.slice(1))); };
  tryLoad('sand_color_1k', (t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; sandUniforms.uSandMap.value = t; sandUniforms.uSandTint.value.set('#ffffff'); });
  tryLoad('sand_normal_1k', (t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; sandUniforms.uSandNormal.value = t; sandUniforms.uSandHasNormal.value = 1; });
}
function sandTerrain(mat) {
  loadSand();
  mat.customProgramCacheKey = () => 'everland-sand-terrain';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, sandUniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 sandW; varying vec2 vSandW; varying vec2 vSandUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvSandW = sandW; vSandUv = uv * 2.25;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uSandMap, uSandNormal; uniform vec3 uSandTint; uniform float uSandHasNormal; varying vec2 vSandW; varying vec2 vSandUv;
        // two rotated scales so the sand never shows a repeating tile
        vec3 sandAlbedo(vec2 uv) {
          vec3 a = texture2D(uSandMap, uv).rgb, b = texture2D(uSandMap, mat2(0.8, -0.6, 0.6, 0.8) * uv * 0.37 + 0.31).rgb;
          vec3 c = mix(a, b, 0.45) * (0.92 + 0.16 * b.g);
          return mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))), c, 0.72) * 1.06; // a little paler & less orange
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        { vec3 sc = sandAlbedo(vSandUv) * uSandTint * mix(1.0, 0.68, vSandW.y);
          diffuseColor.rgb = mix(diffuseColor.rgb, sc, vSandW.x); }`)
      .replace('mapN.xy *= normalScale;', `mapN = normalize(mix(mapN, mix(vec3(0.0, 0.0, 1.0), texture2D(uSandNormal, vSandUv).xyz * 2.0 - 1.0, uSandHasNormal * 0.8), vSandW.x));
        mapN.xy *= normalScale;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, mix(0.94, 0.38, vSandW.y * vSandW.y), vSandW.x);`);
  };
}

function distSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az; const l2 = dx * dx + dz * dz;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

export class Ground {
  constructor() {
    this.w = Math.round((BOUNDS.maxX - BOUNDS.minX) / CELL);
    this.h = Math.round((BOUNDS.maxZ - BOUNDS.minZ) / CELL);
    this.cls = new Uint8Array(this.w * this.h);
    this.prom = new Uint8Array(this.w * this.h); // riverside promenade cells (drawn as a smooth ribbon)
    this.rail = railPath();
    this.hana = new SplinePath(SKYLINE_POINTS, { closed: true }); this.hanaDepot = new SplinePath(SKY_DEPOT, { closed: false });
    this.classify();
  }

  idx(x, z) {
    const i = Math.floor((x - BOUNDS.minX) / CELL), j = Math.floor((z - BOUNDS.minZ) / CELL);
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return -1;
    return j * this.w + i;
  }
  classAt(x, z) { const i = this.idx(x, z); return i < 0 ? S.WATER : this.cls[i]; } // beyond the raster: open sea

  /** Walkable surface height at (x,z) — used by player, citizens and props. */
  heightAt(x, z) {
    const c = this.classAt(x, z);
    if (c === S.BRIDGE) return this.bridgeHeight(x, z);
    if (c === S.PLATFORM) return RAISED[S.PLATFORM];
    if (c === S.HANA) return 0.3;
    if (c in RAISED && c !== S.BALLAST) return RAISED[c];
    if (c === S.BALLAST) return RAISED[S.BALLAST];
    return terrainHeight(x, z);
  }

  bridgeHeight(x, z) {
    for (const b of BRIDGES) {
      if (Math.abs(x - b.x) <= b.w / 2 + 0.2) {
        if (b.kind === 'taiko') { const dz = (z - riverZ(b.x)) / (RIVER.halfW + 2); return CURB_H + Math.max(0, 1 - dz * dz) * 2.2; }
        return CURB_H + 0.1;
      }
    }
    return CURB_H;
  }

  classify() {
    const { w, h, cls } = this;
    const rw = ROAD_W / 2, sw = ROAD_W / 2 + WALK_W;
    const P = FACTORY_PLOTS;
    // road bounding boxes (padded by the sidewalk) — skip the exact distance test for far roads
    const rb = ROADS.map((r) => [Math.min(r.a[0], r.b[0]) - sw - 1, Math.max(r.a[0], r.b[0]) + sw + 1, Math.min(r.a[1], r.b[1]) - sw - 1, Math.max(r.a[1], r.b[1]) + sw + 1]);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const x = BOUNDS.minX + (i + 0.5) * CELL, z = BOUNDS.minZ + (j + 0.5) * CELL;
      if (coastFrame(x, z).d > 0.5) { cls[j * w + i] = coastClass(x, z); continue; } // dunes, beach & sea
      let c = S.GRASS;
      // parks
      if (x > -48 && x < 48 && z > 34 && z < 46.5) c = S.PARK;
      // roads & sidewalks
      let dRoad = 1e9;
      for (let k = 0; k < ROADS.length; k++) { const b = rb[k]; if (x < b[0] || x > b[1] || z < b[2] || z > b[3]) continue; const r = ROADS[k]; dRoad = Math.min(dRoad, distSeg(x, z, r.a[0], r.a[1], r.b[0], r.b[1])); }
      if (dRoad < sw) c = S.WALK;
      // plazas
      if (Math.hypot(x - SQUARE.x, z - SQUARE.z) < SQUARE.r + 3) c = S.COBBLE;
      if (x > STATION_PLAZA.minX && x < STATION_PLAZA.maxX && z > STATION_PLAZA.minZ && z < STATION_PLAZA.maxZ) c = S.PLAZA;
      if (x > STATION.building.minX - 6 && x < STATION.building.maxX + 6 && z > -76 && z < STATION_PLAZA.maxZ) c = S.PLAZA;
      if (x > SHOTENGAI.minX && x < SHOTENGAI.maxX && Math.abs(z - SHOTENGAI.z) < SHOTENGAI.halfW) c = S.COBBLE;
      if (Math.abs(x - COMMUNITY_CENTRE.x) < 13 && Math.abs(z - COMMUNITY_CENTRE.z) < 13) c = S.PLAZA;
      for (const k in P) { const p = P[k]; if (Math.abs(x - p.x) < p.w / 2 + 1 && Math.abs(z - p.z) < p.d / 2 + 1) c = S.GRAVEL; }
      if (dRoad < rw) c = S.ROAD;
      // railway ballast
      const dr = this.rail.distanceTo(x, z);
      if (dr < 2.8) c = S.BALLAST;
      for (const lc of LEVEL_CROSSINGS) { const a = lc.axis === 'x' ? z - lc.z : x - lc.x, b = lc.axis === 'x' ? x - lc.x : z - lc.z; if (Math.abs(a) < lc.w / 2 && Math.abs(b) < 3.4) c = lc.road && Math.abs(a) < rw ? S.ROAD : S.WALK; }
      // footpaths from the park to the pedestrian crossings
      for (const lc of LEVEL_CROSSINGS) if (!lc.road && lc.axis === 'z' && Math.abs(x - lc.x) < lc.w / 2 && z > 44 && z < 56 && c === S.GRASS) c = S.WALK;
      // Hana Line corridor: street-running on roads, ballast elsewhere, a bridge deck over water
      const dh = Math.min(this.hana.distanceTo(x, z), this.hanaDepot.distanceTo(x, z));
      const nearSt = SKY_STATIONS.some((st) => Math.hypot(x - st.x, z - st.z) < 30);
      if (dh < (nearSt ? 8.6 : 5.8) && ((c !== S.ROAD && c !== S.WALK) || roadEndOnly(x, z, sw))) c = S.HANA; // reserved corridor (bed drawn as a smooth mesh); dead-end road tips stop at the line
      if (nearSt && (c === S.HANA || c === S.GRASS || c === S.PARK) && (this.hanaPaths ??= hanaFootpaths(this.hana)).some(([ax, az, bx, bz]) => distSeg(x, z, ax, az, bx, bz) < 1.2)) c = S.WALK; // footpaths from platform ramps to the street
      // platform (south of the north straight)
      if (Math.abs(x - STATION.x) < STATION.platformHalfLen && z > RAIL.minZ + 2.3 && z < STATION.platformZ + 2.4) c = S.PLATFORM;
      // water
      const dz = Math.abs(z - riverZ(x));
      if (dz < RIVER.halfW) c = S.WATER;
      else if (dz < RIVER.halfW + 2.2 && c === S.GRASS) { c = S.WALK; this.prom[j * w + i] = 1; } // riverside promenade
      const pe = ((x - POND.x) / POND.rx) ** 2 + ((z - POND.z) / POND.rz) ** 2;
      if (pe < 1) c = S.WATER;
      // bridges over the river
      for (const b of BRIDGES) if (Math.abs(x - b.x) < b.w / 2 && dz < RIVER.halfW + 2.3) c = S.BRIDGE;
      if (dh < 5.8 && dz < RIVER.halfW + 1) c = S.HANA; // Hana Line rail bridge (not walkable)
      cls[j * w + i] = c;
    }
  }

  /** Build terrain + paved surface meshes. */
  build(scene, tex) {
    const group = new THREE.Group(); group.name = 'ground';
    // --- natural terrain (grass, hill, mountain, river bed, dunes, beach, sea bed) ---
    const W = BOUNDS.maxX - BOUNDS.minX + 260, H = BOUNDS.maxZ - BOUNDS.minZ + 260;
    const geo = new THREE.PlaneGeometry(W, H, Math.round(W / 3), Math.round(H / 3)); geo.rotateX(-Math.PI / 2);
    geo.translate((BOUNDS.minX + BOUNDS.maxX) / 2, 0, (BOUNDS.minZ + BOUNDS.maxZ) / 2);
    const pos = geo.attributes.position; const col = new Float32Array(pos.count * 3); const uv = geo.attributes.uv;
    const sandW = new Float32Array(pos.count * 2);
    const cA = new THREE.Color('#8fb85e'), cB = new THREE.Color('#b0cc72'), cBed = new THREE.Color('#a89a78'), cDune = new THREE.Color('#a3bd6c'), cHill = new THREE.Color('#6f9a4e');
    const cRock = new THREE.Color('#8f8a7e'), cHigh = new THREE.Color('#a9ae8c'), cCliff = new THREE.Color('#857d72');
    const tmp = new THREE.Color();
    const paint = (x, z, y) => {
      const n = 0.5 + 0.5 * Math.sin(x * 0.11 + Math.sin(z * 0.07) * 2) * Math.cos(z * 0.09);
      tmp.copy(cA).lerp(cB, n);
      const f = coastFrame(x, z), d = f.d, cd = f.w - f.d, rock = smooth(0.3, 0.7, f.head);
      if (d > 0) tmp.lerp(cDune, smooth(0, 6, d) * 0.55); // salt-bleached dune grass behind the beach
      if (Math.hypot(x - HILL.x, z - HILL.z) < HILL.r) tmp.lerp(cHill, 0.5);
      if (y > 1.5 && Math.hypot(x - MOUNTAIN.x, (z - MOUNTAIN.z) * 0.8) < MOUNTAIN.r) { // rock strata on steep mountain faces
        const e = 1.2, sl = Math.hypot(terrainHeight(x + e, z) - terrainHeight(x - e, z), terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
        tmp.lerp(cRock, smooth(0.45, 1.05, sl) * (0.75 + 0.25 * Math.sin(y * 1.7 + x * 0.05)));
        tmp.lerp(cHigh, smooth(16, 28, y) * 0.35);
      }
      if (rock > 0 && d > 4) { // headland: weathered rock on the cliffs and below the water, scrub on top
        const e = 1.5, sl = Math.hypot(terrainHeight(x + e, z) - terrainHeight(x - e, z), terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
        tmp.lerp(cCliff, rock * Math.max(smooth(0.35, 0.9, sl), smooth(3, -1, cd)) * (0.8 + 0.2 * Math.sin(y * 2.1 + z * 0.3)));
        tmp.lerp(cCliff, rock * smooth(1, 3, y) * 0.45 * smooth(0.1, 0.9, 0.5 + 0.5 * Math.sin(x * 0.13 + Math.sin(z * 0.05) * 2) * Math.cos(z * 0.11))); // bare rock patches on the plateau
      }
      if (y < -0.25 && d <= 0) tmp.lerp(cBed, smooth(-0.25, -1.0, y));
      return tmp;
    };
    const sandAt = (v, x, z) => {
      const f = coastFrame(x, z), cd = f.w - f.d;
      sandW[v * 2] = sandCover(x, z); sandW[v * 2 + 1] = cd < 0 ? 1 : 1 - smooth(0, 9, cd);
    };
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v), z = pos.getZ(v); const y = terrainHeight(x, z);
      pos.setY(v, y - 0.01);
      uv.setXY(v, x / 9, z / 9);
      const c = paint(x, z, y); col.set([c.r, c.g, c.b], v * 3); sandAt(v, x, z);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('sandW', new THREE.BufferAttribute(sandW, 2));
    geo.computeVertexNormals();
    const grassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, ...tex.grass, color: '#ffffff' });
    if (grassMat.normalMap) grassMat.normalScale.set(0.6, 0.6);
    sandTerrain(grassMat);
    patchMaterial(grassMat, { wet: true });
    const terrain = new THREE.Mesh(geo, grassMat); terrain.receiveShadow = true; terrain.name = 'terrain';
    group.add(terrain);
    // coarse sea-bed skirt around the detailed terrain (deep water: the ocean is opaque there)
    const tx0 = (BOUNDS.minX + BOUNDS.maxX) / 2 - W / 2, tx1 = tx0 + W, tz0 = (BOUNDS.minZ + BOUNDS.maxZ) / 2 - H / 2, tz1 = tz0 + H, R = 640, RS = 840, ov = 3; // RS: the reclaimed south runs further out
    for (const [x0, x1, z0, z1] of [[-R, R, -R, tz0 + ov], [-R, R, tz1 - ov, RS], [-R, tx0 + ov, tz0, tz1], [tx1 - ov, R, tz0, tz1]]) {
      const sg = new THREE.PlaneGeometry(x1 - x0, z1 - z0, Math.max(1, Math.round((x1 - x0) / 20)), Math.max(1, Math.round((z1 - z0) / 20)));
      sg.rotateX(-Math.PI / 2); sg.translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
      const sp = sg.attributes.position, su = sg.attributes.uv, sc = new Float32Array(sp.count * 3), sw = new Float32Array(sp.count * 2).fill(1);
      for (let v = 0; v < sp.count; v++) {
        const x = sp.getX(v), z = sp.getZ(v), y = terrainHeight(x, z);
        sp.setY(v, y - 0.08); su.setXY(v, x / 9, z / 9);
        const c = paint(x, z, y); sc.set([c.r, c.g, c.b], v * 3);
      }
      sg.setAttribute('color', new THREE.BufferAttribute(sc, 3)); sg.setAttribute('sandW', new THREE.BufferAttribute(sw, 2)); sg.computeVertexNormals();
      const skirt = new THREE.Mesh(sg, grassMat); skirt.receiveShadow = false; skirt.name = 'terrain-skirt';
      group.add(skirt);
    }

    // --- paved layers from the class raster (greedy row/column merge) ---
    const mats = {
      [S.ROAD]: this.pbrMat(tex.asphalt, '#8d8e92', 0.9),
      [S.WALK]: this.pbrMat(tex.paving, '#f0ede6', 0.85),
      [S.PLAZA]: this.pbrMat(tex.paving, '#f7f2e8', 0.85),
      [S.COBBLE]: this.pbrMat(tex.cobble, '#f3ebde', 0.9),
      [S.GRAVEL]: this.pbrMat(tex.gravel, '#b9b2a6', 0.95),
      [S.BALLAST]: this.pbrMat(tex.gravel, '#8f877c', 1),
      [S.PLATFORM]: this.pbrMat(tex.concrete, '#cfc8bb', 0.85),
      [S.PARK]: null,
    };
    const curbMat = this.pbrMat(tex.concrete, '#bdb6aa', 0.9);
    const builders = {};
    const quad = (k, x0, z0, x1, z1, y) => {
      const b = (builders[k] ??= { p: [], n: [], u: [] });
      b.p.push(x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0);
      for (let i = 0; i < 6; i++) b.n.push(0, 1, 0);
      const s = 1 / 4;
      b.u.push(x0 * s, -z0 * s, x0 * s, -z1 * s, x1 * s, -z1 * s, x0 * s, -z0 * s, x1 * s, -z1 * s, x1 * s, -z0 * s);
    };
    const wall = (x0, z0, x1, z1, yb, yt, nx, nz) => {
      const b = (builders.curb ??= { p: [], n: [], u: [] });
      b.p.push(x0, yb, z0, x1, yb, z1, x1, yt, z1, x0, yb, z0, x1, yt, z1, x0, yt, z0);
      for (let i = 0; i < 6; i++) b.n.push(nx, 0, nz);
      const L = Math.hypot(x1 - x0, z1 - z0);
      b.u.push(0, 0, L, 0, L, yt - yb, 0, 0, L, yt - yb, 0, yt - yb);
    };
    const { w, h, cls } = this;
    const done = new Uint8Array(w * h);
    // curved edges (square rim, river promenade) are drawn as smooth meshes below instead of 0.5 m cells
    const SQR = SQUARE.r + 3, skip = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const x = BOUNDS.minX + (i + 0.5) * CELL, z = BOUNDS.minZ + (j + 0.5) * CELL, c = cls[j * w + i];
      if ((c === S.COBBLE && Math.hypot(x - SQUARE.x, z - SQUARE.z) > SQR - 1.2 && Math.hypot(x - SQUARE.x, z - SQUARE.z) < SQR + 1) || (c === S.WALK && this.prom[j * w + i])) { skip[j * w + i] = 1; done[j * w + i] = 1; }
    }
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = cls[j * w + i];
      if (done[j * w + i] || !mats[k]) continue;
      let i2 = i; while (i2 + 1 < w && cls[j * w + i2 + 1] === k && !done[j * w + i2 + 1]) i2++;
      let j2 = j; outer: while (j2 + 1 < h) { for (let ii = i; ii <= i2; ii++) if (cls[(j2 + 1) * w + ii] !== k || done[(j2 + 1) * w + ii]) break outer; j2++; }
      for (let jj = j; jj <= j2; jj++) for (let ii = i; ii <= i2; ii++) done[jj * w + ii] = 1;
      const x0 = BOUNDS.minX + i * CELL, x1 = BOUNDS.minX + (i2 + 1) * CELL, z0 = BOUNDS.minZ + j * CELL, z1 = BOUNDS.minZ + (j2 + 1) * CELL;
      quad(k, x0, z0, x1, z1, RAISED[k] ?? 0.02);
    }
    // curb / edge faces where a raised surface meets a lower one
    const hOf = (c) => (c === S.GRASS || c === S.PARK || c === S.WATER ? 0 : (RAISED[c] ?? 0));
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const c = cls[j * w + i]; if (c === S.BRIDGE || skip[j * w + i]) continue; const hc = hOf(c); if (hc < 0.05) continue;
      const x0 = BOUNDS.minX + i * CELL, z0 = BOUNDS.minZ + j * CELL, x1 = x0 + CELL, z1 = z0 + CELL;
      const nb = [[i + 1, j, x1, z0, x1, z1, 1, 0], [i - 1, j, x0, z1, x0, z0, -1, 0], [i, j + 1, x1, z1, x0, z1, 0, 1], [i, j - 1, x0, z0, x1, z0, 0, -1]];
      for (const [ni, nj, ax, az, bx, bz, nx, nz] of nb) {
        if (ni < 0 || nj < 0 || ni >= w || nj >= h) continue;
        const nc = cls[nj * w + ni]; if (nc === S.BRIDGE) continue;
        let hn = nc === S.WATER ? -1.6 : hOf(nc);
        if (nc === S.WATER && c === S.PLAZA && harbourWeight((ax + bx) / 2, (az + bz) / 2) > 0.5) hn = -7.2; // harbour quay wall down to the berth floor
        if (hn < hc - 0.03) wall(ax, az, bx, bz, Math.min(hn, terrainHeight((ax + bx) / 2, (az + bz) / 2)) - 0.02, hc, nx, nz);
      }
    }
    // --- smooth curved edges ---
    const tri = (k, a, b2, c2) => { // auto-orient to face up
      const bb = (builders[k] ??= { p: [], n: [], u: [] });
      const cr = (b2[0] - a[0]) * (c2[2] - a[2]) - (b2[2] - a[2]) * (c2[0] - a[0]);
      const pts = cr > 0 ? [a, c2, b2] : [a, b2, c2];
      for (const q of pts) { bb.p.push(q[0], q[1], q[2]); bb.n.push(0, 1, 0); bb.u.push(q[0] / 4, -q[2] / 4); }
    };
    const quad4 = (k, a, b2, c2, d) => { tri(k, a, b2, c2); tri(k, a, c2, d); };
    const vwall = (x0, z0, x1, z1, yb, yt, nx, nz) => { // vertical face, wound to face (nx,nz)
      const tx = x1 - x0, tz = z1 - z0; // facing check: cross(t, up) = (-tz, 0, tx)·n
      if (-tz * nx + tx * nz > 0) wall(x0, z0, x1, z1, yb, yt, nx, nz); else wall(x1, z1, x0, z0, yb, yt, nx, nz);
    };
    const low = (c) => c === S.GRASS || c === S.PARK;
    { // central square rim + round curb
      const N = 240, r0 = SQR - 1.6, y = RAISED[S.COBBLE];
      for (let n = 0; n < N; n++) {
        const a0 = (n / N) * Math.PI * 2, a1 = ((n + 1) / N) * Math.PI * 2, am = (a0 + a1) / 2;
        const P = (a, r) => [SQUARE.x + Math.cos(a) * r, y, SQUARE.z + Math.sin(a) * r];
        const mid = P(am, SQR - 0.6);
        const cm = this.classAt(mid[0], mid[2]); if (cm === S.ROAD) continue;
        quad4(S.COBBLE, P(a0, r0), P(a1, r0), P(a1, SQR), P(a0, SQR));
        const out = P(am, SQR + 0.3);
        if (low(this.classAt(out[0], out[2]))) { const A0 = P(a0, SQR), A1 = P(a1, SQR); vwall(A0[0], A0[2], A1[0], A1[2], -0.02, y, Math.cos(am), Math.sin(am)); }
      }
    }
    { // river promenades: smooth ribbons with a stone embankment wall down to the water
      const y = RAISED[S.WALK], dx = 1;
      for (const sd of [-1, 1]) for (let x = BOUNDS.minX; x < BOUNDS.maxX; x += dx) {
        const xm = x + dx / 2, mi = this.idx(xm, riverZ(xm) + sd * (RIVER.halfW + 1.1));
        if (mi < 0 || !this.prom[mi] || cls[mi] !== S.WALK) continue;
        const zi0 = riverZ(x) + sd * RIVER.halfW, zi1 = riverZ(x + dx) + sd * RIVER.halfW;
        const zo0 = riverZ(x) + sd * (RIVER.halfW + 2.2), zo1 = riverZ(x + dx) + sd * (RIVER.halfW + 2.2);
        quad4(S.WALK, [x, y, zi0], [x + dx, y, zi1], [x + dx, y, zo1], [x, y, zo0]);
        vwall(x, zi0, x + dx, zi1, -1.75, y, 0, -sd);
        if (low(this.classAt(xm, riverZ(xm) + sd * (RIVER.halfW + 2.5)))) vwall(x, zo0, x + dx, zo1, Math.min(0, terrainHeight(xm, (zo0 + zo1) / 2)) - 0.02, y, 0, sd);
      }
    }
    for (const [k, b] of Object.entries(builders)) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.u, 2));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, k === 'curb' ? curbMat : mats[k]);
      m.receiveShadow = true; m.castShadow = k === 'curb' || +k === S.PLATFORM;
      group.add(m);
    }
    scene.add(group);
    this.group = group;
    return group;
  }

  pbrMat(t, color, rough) {
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, ...(t || {}) });
    if (m.normalMap) m.normalScale.set(0.8, 0.8);
    patchMaterial(m, { wet: true });
    return m;
  }
}
