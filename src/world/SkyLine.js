import * as THREE from 'three';
import { SKY, SKYLINE_POINTS, SKY_STATIONS, SKY_DEPOT, ROADS, ROAD_W, WALK_W, RIVER, riverZ } from '../data/layout.js';
import { SplinePath } from './railPath.js';
import { mat, glowMat, signTex, canvasTex } from '../renderer/materials.js';
import { box, cyl, UNIT_BOX } from './procedural/kit.js';
import { terrainHeight, S } from './Ground.js';
import { crossingPost } from './procedural/TransportModels.js';

let _sky, _depot;
export const skyPath = () => (_sky ??= new SplinePath(SKYLINE_POINTS, { closed: true }));
export const depotPath = () => (_depot ??= new SplinePath(SKY_DEPOT, { closed: false }));

// ---------------------------------------------------------------- track profile
/** Rail-head heights: on the ballast bed, over a sidewalk, flush with a carriageway. */
export const RAIL_TOP = { bed: 0.52, walk: 0.24, road: 0.14 };
export const RAIL_HALF = 0.72; // rail centre offset from the track centreline
const PSTEP = 0.5;
const isClosed = (path) => path.closed !== false;
const wrapS = (path, s) => (isClosed(path) ? ((s % path.length) + path.length) % path.length : Math.max(0, Math.min(path.length, s)));
const PAVED = new Set([S.ROAD, S.WALK, S.PLAZA, S.COBBLE, S.BRIDGE]);

/** Standard surface classifier for a rail path: tunnel | water | road | walk | bed. */
export function railKinds(world, { tunnel = false, water = false } = {}) {
  const cls = (x, z) => world.ground.classAt(x, z);
  return (p) => {
    if (tunnel) {
      const lx = p.dz, lz = -p.dx;
      const hc = terrainHeight(p.x, p.z), hs = Math.max(terrainHeight(p.x + lx * 5, p.z + lz * 5), terrainHeight(p.x - lx * 5, p.z - lz * 5));
      if (hc > 0.35 || hs > 0.9) return 'tunnel';
    }
    if (water && Math.abs(p.z - riverZ(p.x)) < RIVER.halfW + 1.4) return 'water';
    const c = cls(p.x, p.z);
    if (c === S.ROAD) return 'road';
    if (PAVED.has(c)) return 'walk';
    return 'bed';
  };
}

/** Samples the path once, stores surface kinds and a smoothed rail-head height profile (ramps into crossings). */
export function railProfile(path, kindAt) {
  if (path.railY) return path;
  const n = Math.ceil(path.length / PSTEP), closed = isClosed(path);
  const kinds = [], base = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) { const k = kindAt(path.at(Math.min(path.length, i * PSTEP))); kinds.push(k); base[i] = RAIL_TOP[k] ?? RAIL_TOP.bed; }
  const W = 4, y = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) {
    let a = 0, c = 0;
    for (let j = -W; j <= W; j++) { let k = i + j; if (closed) k = ((k % n) + n) % n; else if (k < 0 || k > n) continue; a += base[k]; c++; }
    y[i] = a / c;
  }
  path.kinds = kinds; path.railTops = y;
  path.kindAtS = (s) => kinds[Math.round(wrapS(path, s) / PSTEP)];
  path.railY = (s) => { s = wrapS(path, s); const f = s / PSTEP, i = Math.min(n - 1, Math.floor(f)), t = f - i; return y[i] + (y[i + 1] - y[i]) * t; };
  return path;
}

function spansOf(path) {
  const out = []; let cur = null;
  path.kinds.forEach((k0, i) => {
    const k = k0 === 'road' || k0 === 'walk' ? 'xing' : k0, s = Math.min(path.length, i * PSTEP);
    if (!cur || cur.kind !== k) { if (cur) { cur.to = s; out.push(cur); } cur = { kind: k, from: s }; }
  });
  cur.to = path.length; out.push(cur);
  return out.filter((sp) => sp.to - sp.from > 0.01);
}

// ---------------------------------------------------------------- geometry helpers
/** Trapezoid-section strip along a path (top + two sides). y / yb: number or fn(s). Offset to the left. */
function ribbon(path, { y, yb, thick = 0.1, width, bottomWidth = width, offset = 0, step = 1, from = 0, to = path.length, uvScale = 0.25, caps = false }) {
  const top = typeof y === 'function' ? y : () => y;
  const bot = yb === undefined ? (s) => top(s) - thick : typeof yb === 'function' ? yb : () => yb;
  const n = Math.max(1, Math.ceil((to - from) / step));
  const pos = [], nor = [], uv = [], idx = [];
  const a = width / 2, b = bottomWidth / 2;
  for (let i = 0; i <= n; i++) {
    const s = from + ((to - from) * i) / n, p = path.at(s);
    const lx = p.dz, lz = -p.dx, cx = p.x + lx * offset, cz = p.z + lz * offset;
    const yt = top(s), y0 = bot(s), dy = yt - y0;
    const nl = Math.hypot(dy, b - a) || 1, ny = (b - a) / nl, nh = dy / nl, v = s * uvScale;
    pos.push(cx + lx * a, yt, cz + lz * a, cx - lx * a, yt, cz - lz * a,
      cx + lx * a, yt, cz + lz * a, cx + lx * b, y0, cz + lz * b,
      cx - lx * a, yt, cz - lz * a, cx - lx * b, y0, cz - lz * b);
    nor.push(0, 1, 0, 0, 1, 0, lx * nh, ny, lz * nh, lx * nh, ny, lz * nh, -lx * nh, ny, -lz * nh, -lx * nh, ny, -lz * nh);
    uv.push(0, v, width * uvScale, v, 0, v, dy * uvScale, v, 0, v, dy * uvScale, v);
    if (i) {
      const p0 = (i - 1) * 6, p1 = i * 6;
      idx.push(p0, p0 + 1, p1, p1, p0 + 1, p1 + 1);
      idx.push(p0 + 2, p1 + 2, p0 + 3, p0 + 3, p1 + 2, p1 + 3);
      idx.push(p0 + 4, p0 + 5, p1 + 4, p0 + 5, p1 + 5, p1 + 4);
    }
  }
  if (caps) for (const [s, sg] of [[from, -1], [to, 1]]) { // end faces: topL, topR, botR, botL
    const p = path.at(s), lx = p.dz, lz = -p.dx, cx = p.x + lx * offset, cz = p.z + lz * offset, yt = top(s), y0 = bot(s), k = pos.length / 3;
    pos.push(cx + lx * a, yt, cz + lz * a, cx - lx * a, yt, cz - lz * a, cx - lx * b, y0, cz - lz * b, cx + lx * b, y0, cz + lz * b);
    for (let i = 0; i < 4; i++) { nor.push(p.dx * sg, 0, p.dz * sg); uv.push(i % 2, i > 1 ? 0 : 1); }
    if (sg > 0) idx.push(k, k + 1, k + 3, k + 1, k + 2, k + 3); else idx.push(k, k + 3, k + 1, k + 1, k + 3, k + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
/** Adds a ribbon split into ≤60 m pieces (keeps the static batch's frustum chunks effective). */
function strip(g, path, o, material, cast = false) {
  const L = o.to - o.from, parts = Math.max(1, Math.ceil(L / 60));
  for (let k = 0; k < parts; k++) {
    const m = new THREE.Mesh(ribbon(path, { ...o, from: o.from + (L * k) / parts, to: o.from + (L * (k + 1)) / parts }), material);
    m.castShadow = cast; m.receiveShadow = true; g.add(m);
  }
}
/** Box placed by its centre, yawed to the path, optionally tilted about its local x (YXZ order). */
function obox(g, w, h, d, material, x, y, z, yaw, tilt = 0, cast = true) {
  const m = new THREE.Mesh(UNIT_BOX, material); m.scale.set(w, h, d); m.position.set(x, y, z);
  m.rotation.order = 'YXZ'; m.rotation.set(tilt, yaw, 0); m.castShadow = cast; g.add(m); return m;
}

let _M;
const M = (tex) => (_M ??= {
  rail: mat('#c3c7cc', { metalness: 0.85, roughness: 0.3 }),
  sleeper: mat('#5a4636', { roughness: 0.95 }),
  concreteSleeper: mat('#c4beb4', { roughness: 0.9 }),
  ballast: mat('#7b7368', { roughness: 1, ...(tex?.gravel || {}) }),
  deck: mat('#55524e', { roughness: 0.85 }),
  groove: mat('#1b1a19', { roughness: 1 }),
  steel: mat('#4f6a7a', { metalness: 0.45, roughness: 0.5 }),
  concrete: mat('#b3ada2', { roughness: 0.92 }),
  dark: mat('#0b0b0c', { roughness: 1 }),
  mast: mat('#7c858c', { metalness: 0.5, roughness: 0.45 }),
  wire: mat('#262626', { roughness: 0.6 }),
});

/**
 * Lays a track (rails, sleepers, ballast bed with sloped shoulders, crossing decking, river bridges) along a
 * profiled path. tracks: lateral offsets of each track centreline. Skips tunnel spans.
 */
export function buildTrack(g, path, { tracks = [0], ballast = true, from = 0, sleeperMat, ballastDrop = 0, tex } = {}) {
  const m = M(tex), ry = path.railY, off = Math.max(...tracks.map(Math.abs));
  const spans = spansOf(path);
  for (const sp of spans) {
    if (sp.kind === 'tunnel' || sp.to <= from) continue;
    const a = Math.max(sp.from, from), b = sp.to;
    if (sp.kind === 'bed' && ballast) strip(g, path, { y: (s) => ry(s) - 0.2 - ballastDrop, yb: -0.03, width: 2 * off + 3.4, bottomWidth: 2 * off + 6.0, from: a, to: b, step: 1, uvScale: 0.5, caps: true }, m.ballast);
    if (sp.kind === 'xing') {
      strip(g, path, { y: (s) => ry(s) - 0.012, yb: 0.0, width: 2 * off + 3.0, from: a - 0.4, to: b + 0.4, step: 0.5 }, m.deck);
      for (const t of tracks) for (const r of [-1, 1]) strip(g, path, { y: (s) => ry(s) - 0.008, thick: 0.02, width: 0.08, offset: t + r * (RAIL_HALF - 0.11), from: a - 0.4, to: b + 0.4, step: 0.5 }, m.groove);
    }
    if (sp.kind === 'water') railBridge(g, path, sp, off);
    if (sp.kind !== 'xing') {
      for (let s = a + 0.31; s < b; s += 0.62) {
        const p = path.at(s), y = ry(s) - 0.16 - 0.065;
        for (const t of tracks) obox(g, 2.5, 0.13, 0.24, sleeperMat || m.sleeper, p.x + p.dz * t, y, p.z - p.dx * t, p.angle, 0, false);
      }
    }
    for (const t of tracks) for (const r of [-RAIL_HALF, RAIL_HALF]) strip(g, path, { y: ry, yb: (s) => ry(s) - 0.17, width: 0.11, bottomWidth: 0.2, offset: t + r, from: a, to: b, step: 1 }, m.rail);
  }
  return spans;
}

/** Pony Warren-truss rail bridge with concrete deck, piers in the river and abutments. */
function railBridge(g, path, sp, off) {
  const m = M(), ry = path.railY, w = 2 * off + 4.4;
  strip(g, path, { y: (s) => ry(s) - 0.3, thick: 0.55, width: w, from: sp.from - 1, to: sp.to + 1, step: 1 }, m.concrete, true);
  strip(g, path, { y: (s) => ry(s) - 0.21, thick: 0.1, width: 2 * off + 3.2, from: sp.from, to: sp.to, step: 1 }, m.ballast);
  for (const side of [-1, 1]) {
    const o = side * (w / 2 - 0.2);
    strip(g, path, { y: (s) => ry(s) + 0.15, thick: 0.5, width: 0.34, offset: o, from: sp.from - 0.6, to: sp.to + 0.6, step: 1 }, m.steel, true);
    strip(g, path, { y: (s) => ry(s) + 2.15, thick: 0.26, width: 0.36, offset: o, from: sp.from - 0.2, to: sp.to + 0.2, step: 1 }, m.steel, true);
    const n = Math.max(2, Math.round((sp.to - sp.from) / 2.4)), d = (sp.to - sp.from) / n;
    for (let i = 0; i <= n; i++) {
      const s = sp.from + i * d, p = path.at(s), y0 = ry(s);
      obox(g, 0.22, 2.0, 0.22, m.steel, p.x + p.dz * o, y0 + 1.0, p.z - p.dx * o, p.angle);
      if (i < n) { const q = path.at(s + d / 2); obox(g, 0.14, Math.hypot(d, 2.0), 0.14, m.steel, q.x + q.dz * o, y0 + 1.0, q.z - q.dx * o, q.angle, (i % 2 ? 1 : -1) * Math.atan2(d, 2.0)); }
    }
  }
  // piers + abutments
  const len = sp.to - sp.from, np = Math.max(1, Math.round(len / 8) - 1);
  for (let i = 1; i <= np; i++) {
    const s = sp.from + (len * i) / (np + 1), p = path.at(s), top = ry(s) - 0.85;
    obox(g, w - 0.8, top + 2.0, 1.3, m.concrete, p.x, (top - 2.0) / 2, p.z, p.angle);
    for (const side of [-1, 1]) { const c = cyl(g, 0.65, top + 2.0, m.concrete, p.x + p.dz * side * (w / 2 - 0.4), -2.0, p.z - p.dx * side * (w / 2 - 0.4)); c.castShadow = false; }
  }
  for (const s of [sp.from - 0.4, sp.to + 0.4]) { const p = path.at(s); obox(g, w + 0.8, ry(s) + 1.6, 1.6, m.concrete, p.x, (ry(s) - 0.3 - 1.9) / 2, p.z, p.angle); }
}

// ---------------------------------------------------------------- level crossings
const cross2 = (ax, az, bx, bz) => ax * bz - az * bx;

/** Every place the path crosses a road centreline (outside tunnels). */
function findRoadCrossings(path) {
  const out = [], n = path.kinds.length - 1;
  for (const r of ROADS) {
    const [ax, az] = r.a, [bx, bz] = r.b, len = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / len, dz = (bz - az) / len, nx = -dz, nz = dx;
    let pf = null;
    for (let i = 0; i <= n; i++) {
      const s = Math.min(path.length, i * PSTEP), p = path.at(s);
      const f = (p.x - ax) * nx + (p.z - az) * nz, along = (p.x - ax) * dx + (p.z - az) * dz;
      if (pf !== null && Math.sign(f) !== Math.sign(pf) && along > -0.5 && along < len + 0.5 && path.kinds[i] !== 'tunnel') {
        const sc = s - PSTEP * (f / (f - pf)), q = path.at(sc);
        const sin = Math.abs(cross2(q.dx, q.dz, dx, dz));
        out.push({ x: q.x, z: q.z, s: sc, angle: q.angle, t: [q.dx, q.dz], r: [dx, dz], road: r.name, w: (ROAD_W + 2 * WALK_W) / Math.max(0.3, sin) });
      }
      pf = f;
    }
  }
  return out;
}

/**
 * Builds the gate posts for one crossing: one post per approach on the kerb to the left of inbound traffic
 * (Japan drives on the left), lights + crossbuck facing that traffic, barrier arm lying across the inbound lane.
 * c: { x, z, t:[tx,tz] track dir, r:[rx,rz] road dir }. E: clearance from the track centreline, hw: half road width.
 */
export function crossingGates(world, c, { E, hw, walk = true }) {
  const [tx, tz] = c.t, [rx, rz] = c.r, nx = rz, nz = -rx; // n = left of the road direction
  const tXr = cross2(tx, tz, rx, rz), tXn = cross2(tx, tz, nx, nz);
  const lights = [glowMat('#ff2a1a', 4, { base: '#4a0d08' }), glowMat('#ff2a1a', 4, { base: '#4a0d08' })];
  lights.forEach((l) => { l.userData.manual = true; });
  c.posts = []; c.gates = []; c.arms = []; c.hw = hw; c.lights = lights;
  for (const a of [-1, 1]) {
    const lp = -a * (hw + (walk ? 1.0 : 0.45)), tip = walk ? a * 0.25 : a * (hw + 0.15);
    const uOf = (l) => (a * Math.sign(tXr) * E - l * tXn) / tXr;
    const ua = a * Math.max(a * uOf(lp), a * uOf(tip), a * uOf(lp - a * 0.6));
    const px = c.x + rx * ua + nx * lp, pz = c.z + rz * ua + nz * lp;
    const yaw = Math.atan2(a * rx, a * rz), y = world.ground.heightAt(px, pz);
    const cp = crossingPost({ lights });
    cp.group.position.set(px, y, pz); cp.group.rotation.y = yaw;
    world.batch.addObject(cp.group);
    c.posts.push({ group: cp.group, lights });
    c.gates.push({ a, u: ua });
    c.arms.push({ c, x: px + a * rx * 0.3, y: y + 1.0, z: pz + a * rz * 0.3, yaw, len: Math.abs(tip - lp) - 0.1 });
  }
  return c;
}

/** One instanced mesh for every barrier arm (striped), animated by World.update. */
export function buildCrossingArms(scene, crossings) {
  const list = crossings.flatMap((c) => c.arms || []);
  const geo = new THREE.BoxGeometry(1, 0.11, 0.07); geo.translate(0.5, 0, 0);
  const tex = canvasTex(256, 8, (x) => { for (let i = 0; i < 10; i++) { x.fillStyle = i % 2 ? '#1d1d1d' : '#f2c230'; x.fillRect(i * 25.6, 0, 25.6, 8); } });
  const material = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 });
  const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, list.length));
  mesh.castShadow = true; mesh.frustumCulled = false; mesh.name = 'crossing-arms';
  scene.add(mesh);
  const tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler(), p: new THREE.Vector3(), s: new THREE.Vector3() };
  const update = () => {
    list.forEach((a, i) => {
      const k = Math.min(1, Math.max(0, a.c.closed)), e = k * k * (3 - 2 * k);
      tmp.e.set(0, a.yaw, (1 - e) * 1.5);
      tmp.q.setFromEuler(tmp.e); tmp.p.set(a.x, a.y, a.z); tmp.s.set(a.len, 1, 1);
      mesh.setMatrixAt(i, tmp.m.compose(tmp.p, tmp.q, tmp.s));
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  update();
  return { mesh, list, update };
}

// ---------------------------------------------------------------- the Hana Line
/** Builds the Hana Line on its own right-of-way: ballast bed, sleepers, rails, catenary, rail bridges,
 *  tunnel through the west mountain, gated level crossings, three stations and a depot siding. */
export function buildSkyLine(world) {
  const path = skyPath(), depot = depotPath();
  const g = new THREE.Group(); g.name = 'hana-line';
  const m = M(world.tex), G = SKY.gauge, tracks = [-G, G];
  railProfile(path, railKinds(world, { tunnel: true, water: true }));
  railProfile(depot, railKinds(world));
  const spans = buildTrack(g, path, { tracks, sleeperMat: m.concreteSleeper, tex: world.tex });

  // depot siding: diverges from the right-hand track; long turnout timbers where both tracks share the bed
  const side0 = depot.at(0), sMain = path.project(side0.x, side0.z);
  const mainAt = (x, z) => { const s = path.project(x, z), p = path.at(s); return { p, d: (x - p.x) * p.dz - (z - p.z) * p.dx }; };
  let sFree = 0;
  for (let s = 0; s < depot.length; s += 0.5) { const q = depot.at(s), { d } = mainAt(q.x, q.z); if (Math.abs(d) > G + 2.7) { sFree = s; break; } }
  buildTrack(g, depot, { tracks: [0], from: sFree, ballastDrop: 0.012 });
  let sRail = 0;
  for (let s = 0; s < sFree; s += 0.31) {
    const q = depot.at(s), { p, d } = mainAt(q.x, q.z), ry = path.railY(path.project(q.x, q.z));
    const dev = Math.abs(d) - G; // depot centre offset from the main right track
    if (!sRail && dev > 0.06) sRail = s;
    if ((s / 0.31) % 2 < 1) { // long timber spanning both tracks (sits 5 mm proud of the plain sleepers)
      const o = Math.sign(d) * (G + dev / 2);
      obox(g, 2.5 + dev, 0.13, 0.26, m.sleeper, p.x + p.dz * o, ry - 0.22, p.z - p.dx * o, p.angle, 0, false);
    }
  }
  for (const r of [-RAIL_HALF, RAIL_HALF]) strip(g, depot, { y: depot.railY, yb: (s) => depot.railY(s) - 0.17, width: 0.11, bottomWidth: 0.2, offset: r, from: sRail, to: sFree + 0.01, step: 0.5 }, m.rail);
  { // point machine + switch lamp beside the turnout
    const s = sMain, p = path.at(s), q = depot.at(Math.min(depot.length, 2)), { d } = mainAt(q.x, q.z), sg = Math.sign(d) || 1;
    const o = sg * (G + 2.3);
    obox(g, 0.7, 0.45, 1.1, mat('#5d6a74'), p.x + p.dz * o, 0.45, p.z - p.dx * o, p.angle);
    box(g, 0.12, 1.3, 0.12, '#2b2b2b', p.x + p.dz * (o + sg * 0.8), 0.2, p.z - p.dx * (o + sg * 0.8));
    box(g, 0.34, 0.34, 0.1, glowMat('#ffd27a', 2.5, { base: '#f1e6c8', day: 0.3 }), p.x + p.dz * (o + sg * 0.8), 1.45, p.z - p.dx * (o + sg * 0.8), p.angle);
  }
  // buffer stop + small engine shed at the siding end
  {
    const e = depot.at(depot.length - 0.6), y = depot.railY(depot.length);
    const red = mat('#c0392b'), lampM = glowMat('#ff3b2b', 3, { base: '#8a1d14', day: 0.6 });
    for (const sd of [-1, 1]) obox(g, 0.22, 1.2, 0.9, red, e.x + e.dz * sd * 0.72, y + 0.2, e.z - e.dx * sd * 0.72, e.angle, -0.5);
    obox(g, 2.4, 0.35, 0.3, red, e.x, y + 0.55, e.z, e.angle + Math.PI / 2);
    obox(g, 0.3, 0.3, 0.08, lampM, e.x, y + 1.0, e.z - e.dx * 0, e.angle);
    const sh = depot.at(depot.length - 7), shed = mat('#8a9196', { metalness: 0.3, roughness: 0.6 }), roofM = mat('#5d4a42', { roughness: 0.7 });
    for (const sd of [-1, 1]) obox(g, 0.18, 4.6, 12, shed, sh.x + sh.dz * sd * 2.55, 2.3, sh.z - sh.dx * sd * 2.55, sh.angle);
    obox(g, 5.8, 0.2, 12.6, roofM, sh.x, 4.7, sh.z, sh.angle);
    obox(g, 5.3, 0.9, 0.15, shed, sh.x - sh.dx * 6, 4.15, sh.z - sh.dz * 6, sh.angle);
    obox(g, 5.3, 4.6, 0.15, shed, sh.x + sh.dx * 6.1, 2.3, sh.z + sh.dz * 6.1, sh.angle);
  }

  // overhead catenary: portal frames on the bed (never on a road, bridge, platform or in the mountain)
  const stS = SKY_STATIONS.map((st) => path.project(st.x, st.z));
  const nearStation = (s) => stS.some((s0) => { let d = Math.abs(s - s0); d = Math.min(d, path.length - d); return d < 25; });
  const okMast = (x, z) => { const c = world.ground.classAt(x, z); return !PAVED.has(c) && c !== S.WATER && terrainHeight(x, z) < 0.3; };
  for (let s = 6; s < path.length; s += 30) {
    let ok = false, sm = s;
    for (const ds of [0, 4, -4, 8, -8]) {
      sm = s + ds; const p = path.at(sm);
      if (nearStation(sm) || ['tunnel', 'water', 'road', 'walk'].some((k) => [sm - 3, sm, sm + 3].some((q) => path.kindAtS(q) === k))) continue;
      if (okMast(p.x + p.dz * 5.35, p.z - p.dx * 5.35) && okMast(p.x - p.dz * 5.35, p.z + p.dx * 5.35)) { ok = true; break; }
    }
    if (!ok) continue;
    const p = path.at(sm);
    for (const sd of [-1, 1]) {
      const x = p.x + p.dz * sd * 5.35, z = p.z - p.dx * sd * 5.35;
      obox(g, 0.7, 0.4, 0.7, m.concrete, x, 0.2, z, p.angle);
      obox(g, 0.26, 6.8, 0.26, m.mast, x, 3.6, z, p.angle);
    }
    obox(g, 11.2, 0.26, 0.2, m.mast, p.x, 6.95, p.z, p.angle);
    for (const t of tracks) obox(g, 0.06, 0.62, 0.06, m.mast, p.x + p.dz * t, 6.55, p.z - p.dx * t, p.angle, 0, false);
  }
  for (const sp of spans) if (sp.kind !== 'tunnel') for (const t of tracks) {
    strip(g, path, { y: 6.27, thick: 0.035, width: 0.035, offset: t, from: sp.from, to: sp.to, step: 3 }, m.wire);
    strip(g, path, { y: 6.86, thick: 0.03, width: 0.03, offset: t, from: sp.from, to: sp.to, step: 3 }, m.wire);
  }

  // tunnel portals (cut-and-cover hood running back into the slope, dark arched mouth)
  for (const sp of spans) if (sp.kind === 'tunnel') {
    if (sp.from > 0.5) portal(g, path, sp.from, -1);
    if (sp.to < path.length - 0.5) portal(g, path, sp.to, 1);
  }

  // level crossings: every road the line crosses
  const crossings = findRoadCrossings(path).map((c) => ({ ...c, line: 'hana', path }));

  // stations: side platforms outside both tracks, canopies, name boards, benches, ramps
  const stations = [];
  for (const st of SKY_STATIONS) {
    const s0 = path.project(st.x, st.z);
    buildPlatforms(world, g, path, s0, st, { edge: G + 2.25 });
    stations.push({ ...st, s: s0 });
  }

  world.batch.addObject(g);
  return { path, depot, stations, crossings, spans };
}

/** Two side platforms centred on s0 (straight track). edge: platform edge offset from the path centreline. */
function buildPlatforms(world, g, path, s0, st, { edge }) {
  const pw = 2.8, half = 19, ramp = 3.6, top = 0.95;
  const slab = mat('#d6d0c4', { roughness: 0.9 }), white = mat('#f4f2ec'), tactile = mat('#f2c230', { roughness: 0.7 });
  const roofM = mat('#3f6b5a', { roughness: 0.5 }), fasc = mat('#2c4f42'), steel = mat('#5f6870', { metalness: 0.4, roughness: 0.5 }), fence = mat('#cfd4d6');
  const sign = glowMat('#ffffff', 1.1, { map: signTex(st.jp, '#ffffff', '#1d3557', { vertical: false, w: 512, h: 128, sub: st.name.toUpperCase() }), base: '#ffffff', day: 0.55 });
  const lampM = glowMat('#fff4e0', 2.5, { base: '#ffffff', day: 0.15 });
  for (const side of [-1, 1]) {
    const c = side * (edge + pw / 2);
    strip(g, path, { y: top, yb: 0, width: pw, offset: c, from: s0 - half, to: s0 + half, step: 2, caps: true }, slab, true);
    for (const e of [-1, 1]) {
      const a = s0 + e * half, b = a + e * ramp;
      strip(g, path, { y: (s) => top - ((s - a) / (b - a)) * (top - 0.16), yb: 0, width: pw, offset: c, from: Math.min(a, b), to: Math.max(a, b), step: 0.6 }, slab, true);
    }
    strip(g, path, { y: top + 0.006, thick: 0.02, width: 0.28, offset: side * (edge + 0.14), from: s0 - half, to: s0 + half, step: 4 }, white);
    strip(g, path, { y: top + 0.006, thick: 0.02, width: 0.32, offset: side * (edge + 0.85), from: s0 - half, to: s0 + half, step: 4 }, tactile);
    strip(g, path, { y: top + 1.0, thick: 1.0, width: 0.06, offset: side * (edge + pw - 0.05), from: s0 - half + 0.5, to: s0 + half - 0.5, step: 4 }, fence);
    // canopy (inner edge kept clear of the train envelope)
    strip(g, path, { y: 4.45, thick: 0.16, width: 3.3, offset: side * (edge + 1.75), from: s0 - 14, to: s0 + 14, step: 4 }, roofM, true);
    strip(g, path, { y: 4.42, thick: 0.4, width: 0.1, offset: side * (edge + 0.15), from: s0 - 14, to: s0 + 14, step: 4 }, fasc);
    for (let k = -12; k <= 12; k += 8) {
      const q = path.at(s0 + k), o = side * (edge + pw - 0.45);
      obox(g, 0.2, 3.5, 0.2, steel, q.x + q.dz * o, top + 1.75, q.z - q.dx * o, q.angle);
      const ob = side * (edge + pw / 2 + 0.2);
      obox(g, 2.0, 0.16, 0.14, steel, q.x + q.dz * ob, 4.2, q.z - q.dx * ob, q.angle);
      if (k % 16 === 4 || k === -12) { const ol = side * (edge + 1.2); obox(g, 0.25, 0.06, 1.4, lampM, q.x + q.dz * ol, 4.32, q.z - q.dx * ol, q.angle, 0, false); }
    }
    // station name boards (駅名標) facing the track, benches
    for (const k of [-9, 9]) {
      const q = path.at(s0 + k * side), o = side * (edge + pw - 0.6);
      obox(g, 3.0, 0.78, 0.08, sign, q.x + q.dz * o, top + 2.0, q.z - q.dx * o, q.angle - Math.PI / 2);
      for (const e of [-1.35, 1.35]) obox(g, 0.08, 1.7, 0.08, steel, q.x + q.dz * o + q.dx * e, top + 0.85, q.z - q.dx * o + q.dz * e, q.angle);
    }
    for (const k of [-15, -3, 4, 15]) {
      const q = path.at(s0 + k), o = side * (edge + pw - 0.75), bx = q.x + q.dz * o, bz = q.z - q.dx * o;
      obox(g, 1.8, 0.07, 0.45, mat('#7a5a3e'), bx, top + 0.45, bz, q.angle - Math.PI / 2);
      obox(g, 1.8, 0.4, 0.06, mat('#7a5a3e'), bx + q.dz * side * 0.22, top + 0.68, bz - q.dx * side * 0.22, q.angle - Math.PI / 2);
      for (const e of [-0.75, 0.75]) obox(g, 0.4, 0.45, 0.06, steel, bx + q.dx * e, top + 0.22, bz + q.dz * e, q.angle);
    }
    for (let k = -16; k <= 16; k += 16) { const q = path.at(s0 + k), o = side * (edge + 1.4); world.lamps.push(new THREE.Vector3(q.x + q.dz * o, top, q.z - q.dx * o)); }
  }
}

/** Portal at path arc length s; out = +1 if the outside lies in the +s direction from the tunnel. */
function portal(g, path, s, out) {
  const m = M(), p = path.at(s), fx = p.dx * out, fz = p.dz * out;
  let Lh = 4;
  for (let k = 1; k < 22; k += 1) {
    const q = path.at(s - out * k), lx = q.dz, lz = -q.dx;
    const h = Math.min(terrainHeight(q.x, q.z), terrainHeight(q.x + lx * 6, q.z + lz * 6), terrainHeight(q.x - lx * 6, q.z - lz * 6));
    Lh = k + 1; if (h > 7.6) break;
  }
  const f = new THREE.Group(); f.position.set(p.x, -0.3, p.z); f.rotation.y = Math.atan2(fx, fz);
  const c1 = mat('#a49e93', { roughness: 0.95 }), c2 = mat('#8f897f', { roughness: 0.95 });
  box(f, 12.8, 8.4, Lh, c1, 0, 0, -Lh / 2);
  box(f, 15.6, 9.6, 0.9, c2, 0, 0, 0.2);
  box(f, 16.4, 0.6, 1.3, c1, 0, 9.4, 0.25);
  for (const sx of [-7.3, 7.3]) box(f, 1.1, 9.6, 1.2, c1, sx, 0, 0.35);
  box(f, 10.6, 5.0, 0.12, m.dark, 0, 0, 0.7, 0, { cast: false });
  const arch = new THREE.CylinderGeometry(5.3, 5.3, 0.12, 28, 1, false, Math.PI / 2, Math.PI);
  arch.rotateX(Math.PI / 2); arch.scale(1, 0.6, 1); arch.translate(0, 5.0, 0.7);
  const am = new THREE.Mesh(arch, m.dark); am.castShadow = false; f.add(am);
  const plate = glowMat('#ffffff', 0.3, { map: signTex('花線トンネル', '#2b2b2b', '#f1e6c8', { vertical: false, w: 256, h: 64 }), base: '#ffffff', day: 0.25 });
  box(f, 3.0, 0.75, 0.08, plate, 0, 8.35, 0.7, 0, { cast: false });
  g.add(f);
}

/** Tram overhead: contact wire above the tram centreline, bracket poles on the kerb every ~30 m. */
export function tramCatenary(world, g, path) {
  const m = M(), cls = (x, z) => world.ground.classAt(x, z);
  const L = path.length, open = path.closed === false;
  strip(g, path, { y: 4.8, thick: 0.03, width: 0.03, from: 0, to: L, step: 2 }, m.wire);
  for (let s = open ? 8 : 0; s < L - (open ? 4 : 0); s += 30) {
    for (const ds of [0, 4, -4, 8]) {
      const p = path.at(s + ds); let done = false;
      for (const sd of [1, -1]) {
        const o = 5.25 * sd, x = p.x + p.dz * o, z = p.z - p.dx * o;
        if (cls(x, z) !== S.WALK || cls(x + p.dx * 1.5, z + p.dz * 1.5) !== S.WALK || cls(x - p.dx * 1.5, z - p.dz * 1.5) !== S.WALK) continue;
        const y0 = world.ground.heightAt(x, z);
        obox(g, 0.16, 5.6, 0.16, m.mast, x, y0 + 2.8, z, p.angle);
        obox(g, 5.3, 0.08, 0.08, m.mast, p.x + p.dz * o / 2, 5.25, p.z - p.dx * o / 2, p.angle, 0, false);
        obox(g, 0.04, 0.45, 0.04, m.mast, p.x, 5.0, p.z, p.angle, 0, false);
        done = true; break;
      }
      if (done) break;
    }
  }
}
