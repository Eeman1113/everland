// =====================================================================================================
// InfrastructureBuilder.js — reserves plots for the facility registry (src/data/infrastructure.js), places
// each facility's model and registers it for the simulation (contract: research/INFRA_CONTRACT.md).
//
// Runs inside World.build() BEFORE the nav grid exists (Game.js builds NavGrid from world.blockers):
//   1. reservation pass — every plot is checked against what already stands (blockers, instanced
//      footprints, project buildings), the ground classes under it (no road / water / track / plaza),
//      railway & Hana Line clearance, flat terrain and the other plots; a blocked plot is nudged a few
//      metres or skipped with a warning (never squeezed onto a filled lot);
//   2. placement — CIVIC_BUILDERS[kind](spec) from src/world/procedural/Civic.js (loaded defensively:
//      a missing file / builder / exception falls back to a tasteful procedural placeholder with the
//      requested footprint), added to the static batch via World.put; dynamic parts (doors, shutters,
//      gates) are detached into the scene first so they are never baked;
//   3. registration — a POI per facility in world.pois[kind] (+ alias buckets) and world.facilities:
//      { id, kind, name, jp, district, pos (door, world), staffSpots, visitorSpots, vehicleBays,
//        capacity, hours, facility, staff: [], dynamic, lights }. Apartments also add their capacity to
//      world.pois.home.
// After the nav grid is built, Game.js calls world.infra.verify(nav): every door / spot is snapped to the
// nearest walkable cell of the main walkable region (logged when something had to move).
// =====================================================================================================
import * as THREE from 'three';
import { FACILITIES, KIND_ALIASES } from '../../data/infrastructure.js';

// public buildings that host a café counter (see register)
const CAFE_HOSTS = { hospital: 'Café', university: 'Campus Café', museum: 'Museum Café', library: 'Reading Café', hotel: 'Tea Lounge' };
import { DISTRICTS, ROAD_W, WALK_W } from '../../data/layout.js';
import { S, terrainHeight } from '../Ground.js';
import { harbourWeight, coastDistance } from '../Coast.js';
import { depotPath } from '../SkyLine.js';
import { box, cyl, plane, addGeo, gableRoofGeo, hipRoofGeo, rng } from '../procedural/kit.js';
import { mat, glowMat, windowTex, canvasTex, JP_SANS, JP_FONT } from '../../renderer/materials.js';
import * as A from '../procedural/Architecture.js';

const Y = new THREE.Vector3(0, 1, 0);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const OK_GROUND = new Set([S.GRASS, S.PARK]);
const OK_QUAY = new Set([S.PLAZA]);

// Civic.js is written in parallel by the architecture agent: a lazy glob never fails the build when the
// file is absent (empty map) and a throwing module only costs us the placeholders.
const civicModules = import.meta.glob('../procedural/Civic.js');
async function loadCivic() {
  const load = Object.values(civicModules)[0];
  if (!load) return {};
  try { const m = await load(); return m.CIVIC_BUILDERS || m.default || {}; }
  catch (e) { console.warn('[infra] Civic.js failed to load — using placeholders', e); return {}; }
}

const aabbOf = (p) => {
  const c = Math.abs(Math.cos(p.rot)), s = Math.abs(Math.sin(p.rot));
  const hx = (p.w * c + p.d * s) / 2, hz = (p.w * s + p.d * c) / 2;
  return { minX: p.x - hx, maxX: p.x + hx, minZ: p.z - hz, maxZ: p.z + hz };
};
/** Rect difference (local [x0, x1, z0, z1] lists): pieces of `rs` not covered by any of `holes`. */
function subtractRects(rs, holes) {
  for (const [hx0, hx1, hz0, hz1] of holes) {
    const out = [];
    for (const [x0, x1, z0, z1] of rs) {
      if (hx1 <= x0 || hx0 >= x1 || hz1 <= z0 || hz0 >= z1) { out.push([x0, x1, z0, z1]); continue; }
      const cz0 = Math.max(z0, hz0), cz1 = Math.min(z1, hz1);
      if (hz0 > z0) out.push([x0, x1, z0, hz0]); if (hz1 < z1) out.push([x0, x1, hz1, z1]);
      if (hx0 > x0) out.push([x0, hx0, cz0, cz1]); if (hx1 < x1) out.push([hx1, x1, cz0, cz1]);
    }
    rs = out.filter(([x0, x1, z0, z1]) => x1 - x0 > 0.3 && z1 - z0 > 0.3);
  }
  return rs;
}
const hashStr = (t) => { let h = 2166136261; for (const c of t) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

export async function buildInfrastructure(world) {
  const b = new InfrastructureBuilder(world);
  b.builders = await loadCivic();
  b.build();
  return b;
}

export class InfrastructureBuilder {
  constructor(world) {
    this.world = world; this.builders = {};
    this.placed = []; this.skipped = []; this.moved = []; this.placeholders = [];
    world.facilities = new Map();
  }

  // ------------------------------------------------------------------ 1. plot reservation
  /** Problems with putting `plot` down (empty array = free). */
  plotProblems(plot, quay, taken) {
    const w = this.world, g = w.ground, bx = aabbOf(plot), m = 1, out = [];
    if (w.occupied(bx.minX - m, bx.maxX + m, bx.minZ - m, bx.maxZ + m)) out.push('occupied');
    if (w.projectBuildings.some((pb) => pb.center.x > bx.minX - 6 && pb.center.x < bx.maxX + 6 && pb.center.z > bx.minZ - 6 && pb.center.z < bx.maxZ + 6)) out.push('project building');
    if (taken.some((o) => bx.maxX + 2 > o.minX && bx.minX - 2 < o.maxX && bx.maxZ + 2 > o.minZ && bx.minZ - 2 < o.maxZ)) out.push('other facility');
    let badCls = 0, track = 0, slope = 0, sea = 0;
    const ok = quay ? OK_QUAY : OK_GROUND;
    for (let x = bx.minX - m; x <= bx.maxX + m + 1e-6; x += 1) for (let z = bx.minZ - m; z <= bx.maxZ + m + 1e-6; z += 1) {
      if (!ok.has(g.classAt(x, z)) && !(quay && coastDistance(x, z) < 2)) badCls++;
      if (w.nearTrack(x, z, 4, 7)) track++;
      if (!quay && Math.abs(terrainHeight(x, z)) > 0.6) slope++;
      if (quay && (harbourWeight(x, z) < 0.55 || coastDistance(x, z) < -1.5)) sea++; // the port's back edge sits on the quay wall
    }
    if (badCls) out.push(`${badCls} cells on road/water/paving`);
    if (track) out.push('track clearance');
    if (slope) out.push('uneven ground');
    if (sea) out.push('off the quay');
    return out;
  }

  /** Reserve every plot (nudging within ±8 m when the drawn plot is blocked). */
  reserve() {
    const taken = [], plan = [];
    for (const f of FACILITIES) {
      if (f.existing) { plan.push({ f, plot: { ...f.plot } }); continue; }
      const quay = f.ground === 'quay';
      let plot = { ...f.plot }, probs = this.plotProblems(plot, quay, taken);
      if (probs.length) {
        let best = null;
        for (let r = 2; r <= 8 && !best; r += 2) for (let dx = -r; dx <= r && !best; dx += 2) for (let dz = -r; dz <= r && !best; dz += 2) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const p = { ...plot, x: plot.x + dx, z: plot.z + dz };
          if (!this.plotProblems(p, quay, taken).length) best = p;
        }
        if (!best) { console.warn(`[infra] plot for ${f.id} is blocked (${probs.join(', ')}) — skipped`); this.skipped.push({ id: f.id, problems: probs }); continue; }
        this.moved.push({ id: f.id, from: [plot.x, plot.z], to: [best.x, best.z], problems: probs }); plot = best;
      }
      taken.push(aabbOf(plot)); plan.push({ f, plot });
    }
    return plan;
  }

  build() {
    const t0 = performance.now(), w = this.world;
    const plan = this.reserve();
    for (const { f, plot } of plan) {
      try { f.existing ? this.registerExisting(f, plot) : this.place(f, plot); }
      catch (e) { console.warn(`[infra] ${f.id} failed`, e); this.skipped.push({ id: f.id, problems: [String(e)] }); }
    }
    atlas?.tex && (atlas.tex.needsUpdate = true);
    console.info(`[infra] ${this.placed.length} facilities in ${(performance.now() - t0).toFixed(0)} ms — ${this.placeholders.length} placeholder models, ${this.moved.length} nudged, ${this.skipped.length} skipped`, this.skipped.length ? this.skipped : '');
    w.infra = this;
  }

  // ------------------------------------------------------------------ 2. placement
  place(f, plot) {
    const w = this.world, spec = { w: plot.w, d: plot.d, seed: hashStr(f.id), variant: f.variant, name: f.name, jp: f.jp, id: f.id, kind: f.kind, capacity: f.capacity };
    const fn = this.builders[f.kind] || (KIND_ALIASES[f.kind] || []).map((k) => this.builders[k]).find(Boolean);
    let g = null;
    if (typeof fn === 'function') {
      try { g = fn(spec); } catch (e) { console.warn(`[infra] CIVIC_BUILDERS.${f.kind} threw — placeholder used`, e); g = null; }
      if (g && !(g instanceof THREE.Object3D)) { console.warn(`[infra] CIVIC_BUILDERS.${f.kind} returned no Object3D`); g = null; }
    }
    if (!g) { g = placeholder(f, spec); this.placeholders.push(f.id); }
    const ud = (g.userData ??= {});
    const fp = ud.footprint || [plot.w, plot.d];
    if (Math.abs(fp[0] - plot.w) > 0.6 || Math.abs(fp[1] - plot.d) > 0.6) console.warn(`[infra] ${f.id}: model footprint ${fp.join('×')} ≠ plot ${plot.w}×${plot.d}`);
    const y = w.ground.heightAt(plot.x, plot.z);
    g.position.set(plot.x, y, plot.z); g.rotation.y = plot.rot; g.updateMatrixWorld(true);
    // dynamic parts → scene (world transform kept), never into the static batch
    const dynamic = [];
    for (const o of ud.dynamic || []) { if (!o?.isObject3D) continue; o.traverse((c) => { c.userData.dynamic = true; }); w.scene.attach(o); o.userData.facility = f.id; dynamic.push(o); }
    w.put(g, plot.x, plot.z, plot.rot, { y, block: false });
    // blockers: the builder's own local rects (open yards, sports fields) or the whole footprint
    const toW = (v) => v.clone().applyAxisAngle(Y, plot.rot).add(V(plot.x, 0, plot.z));
    let solid = ud.blockers?.length ? ud.blockers : ud.blocks?.length ? ud.blocks : null; // solid bodies only (yards stay walkable)
    if (!solid && ud.walkable?.length) { // footprint minus open yards, plus a gate from the door into them
      const dx = ud.door ? ud.door.x : 0;
      solid = subtractRects([[-fp[0] / 2, fp[0] / 2, -fp[1] / 2, fp[1] / 2]], [...ud.walkable, [dx - 2.2, dx + 2.2, fp[1] / 2 - 3, fp[1] / 2 + 1]]);
    }
    if (solid) {
      for (const [x0, x1, z0, z1] of solid) {
        const a = toW(V(x0, 0, z0)), c = toW(V(x1, 0, z1));
        w.block(Math.min(a.x, c.x), Math.max(a.x, c.x), Math.min(a.z, c.z), Math.max(a.z, c.z));
      }
    } else { const bx = aabbOf({ ...plot, w: Math.max(fp[0], plot.w), d: Math.max(fp[1], plot.d) }); w.block(bx.minX, bx.maxX, bx.minZ, bx.maxZ); }
    // POI
    const door = ud.door ? toW(ud.door) : toW(V(0, 0, plot.d / 2 + 0.9));
    const front = (dx, dz) => toW(V(dx, 0, plot.d / 2 + dz));
    const staff = (ud.staffSpots?.length ? ud.staffSpots.map(toW) : [front(-1.6, 0.6), front(1.6, 0.6), front(-3.2, 1.2), front(3.2, 1.2)]);
    const visitors = (ud.visitorSpots?.length ? ud.visitorSpots.map(toW) : [front(-2.6, 2.6), front(2.6, 2.6), front(-5, 3.2), front(5, 3.2), front(0, 4.2)]);
    const bays = (ud.vehicleBays || []).map((vb) => ({ pos: toW(vb.pos || vb), rot: (vb.rot || 0) + plot.rot, kind: vb.kind }));
    const lights = (ud.lights || []).map((l) => toW(l).setY(y + (l.y || 0)));
    const extra = {};
    if (ud.berths) extra.berths = ud.berths.map((b2) => ({ kind: b2.kind, pos: toW(b2.pos), rot: (b2.rot || 0) + plot.rot }));
    if (ud.quayEdge) extra.quayEdge = ud.quayEdge.map(toW);
    if (ud.tracks) extra.tracks = ud.tracks;
    const poi = this.register(f, plot, { door, staff, visitors, bays, lights, dynamic, model: g, placeholder: this.placeholders.includes(f.id) });
    Object.assign(poi, extra);
  }

  /** Facilities that reuse a building already in the world (kōban, Hana Line depot shed). */
  registerExisting(f, plot) {
    const w = this.world, g = w.ground;
    let door, staff = [], visitors = [];
    if (f.existing === 'skyDepot') {
      // beside the engine shed at the end of the depot siding, on the first walkable ground off the corridor
      const dp = depotPath(), e = dp.at(dp.length - 7);
      for (const side of [1, -1]) for (let o = 7; o < 20 && !door; o += 0.5) {
        const x = e.x - e.dz * side * o, z = e.z + e.dx * side * o, c = g.classAt(x, z);
        if ((c === S.GRASS || c === S.WALK || c === S.PARK) && !w.blockers.some((bl) => x > bl.minX - 0.6 && x < bl.maxX + 0.6 && z > bl.minZ - 0.6 && z < bl.maxZ + 0.6)) door = V(x, 0, z);
      }
      door ??= V(e.x, 0, e.z + 8);
      plot.x = e.x; plot.z = e.z;
      staff = [door.clone().add(V(1.4, 0, 0)), door.clone().add(V(-1.4, 0, 0)), door.clone().add(V(3, 0, 0))];
    } else { // koban: front faces +z (World.railway)
      door = V(plot.x, 0, plot.z + plot.d / 2 + 0.9);
      staff = [door.clone().add(V(-1.2, 0, 0.3)), door.clone().add(V(1.2, 0, 0.3))];
      visitors = [door.clone().add(V(0, 0, 1.6))];
    }
    this.register(f, plot, { door, staff, visitors, bays: [], lights: [], dynamic: [], model: null, existing: f.existing });
  }

  // ------------------------------------------------------------------ 3. registration
  register(f, plot, { door, staff, visitors, bays, lights, dynamic, model, placeholder: ph = false, existing }) {
    const w = this.world, gy = (v) => v.setY(w.ground.heightAt(v.x, v.z));
    const poi = {
      id: f.id, kind: f.kind, variant: f.variant, name: f.name, jp: f.jp, district: f.district,
      pos: gy(door), staffSpots: staff.map(gy), visitorSpots: visitors.map(gy), vehicleBays: bays.map((b) => ({ pos: gy(b.pos), rot: b.rot, kind: b.kind })),
      capacity: { ...f.capacity }, hours: f.hours, days: f.days || 'all', rota: !!f.rota, priority: f.priority,
      facility: f, plot: { ...plot }, aabb: aabbOf(plot), staff: [], visitors: [], dynamic, lights, model, placeholder: ph, existing: existing || null,
    };
    for (const k of [f.kind, ...(KIND_ALIASES[f.kind] || [])]) (w.pois[k] ??= []).push(poi);
    w.facilities.set(f.id, poi);
    if (f.kind === 'apartment') w.pois.home.push({ pos: poi.pos.clone(), cap: f.capacity.residents || 12, facility: f.id, apartment: true });
    // a café counter in the big public buildings (hospital, university, museum, library, hotel): café staff get a real
    // workplace and café leisure a destination. pos shares a visitor spot's Vector3, so verify(nav) snaps it too.
    if (CAFE_HOSTS[f.kind] && !existing) {
      const spot = poi.visitorSpots[1] || poi.visitorSpots[0] || poi.pos;
      (w.pois.cafe ??= []).push({ pos: spot, name: `${f.name} ${CAFE_HOSTS[f.kind]}`, jp: 'カフェ', kind: 'cafe', face: plot.rot || 0, host: poi.id, capacity: { staff: 2, visitors: 8 } });
    }
    this.placed.push(poi);
    return poi;
  }

  /** After the nav grid exists: snap doors & spots into the main walkable region. */
  verify(nav) {
    let moved = 0, lost = [];
    const snap = (v, poi, what) => {
      const [i, j] = nav.cellOf(v.x, v.z);
      if (nav.costAt(i, j) > 0 && nav.compAt(i, j) === nav.mainComp) return;
      const c = nav.nearestWalkable(v.x, v.z, 12, nav.mainComp);
      if (!c) { lost.push(`${poi.id}.${what}`); return; }
      const [x, z] = nav.center(c[0], c[1]); v.set(x, this.world.ground.heightAt(x, z), z); moved++;
    };
    for (const poi of this.placed) {
      snap(poi.pos, poi, 'door');
      poi.staffSpots.forEach((v, i) => snap(v, poi, `staff${i}`));
      poi.visitorSpots.forEach((v, i) => snap(v, poi, `visitor${i}`));
    }
    for (const h of this.world.pois.home) if (h.apartment) { const f = this.world.facilities.get(h.facility); if (f) h.pos.copy(f.pos); }
    const msg = `[infra] verify: ${this.placed.length} facilities, ${moved} spots snapped onto the walkable network`;
    if (lost.length) console.warn(msg, '— unreachable:', lost); else console.info(msg);
    return { moved, lost };
  }

  /** Short table for the console / report. */
  summary() {
    return this.placed.map((p) => ({ id: p.id, kind: p.kind, x: +p.plot.x.toFixed(1), z: +p.plot.z.toFixed(1), w: p.plot.w, d: p.plot.d, door: `${p.pos.x.toFixed(1)},${p.pos.z.toFixed(1)}`, staff: p.capacity.staff, model: p.existing ? 'existing' : p.placeholder ? 'placeholder' : 'civic' }));
  }
}

// =====================================================================================================
// Placeholder models — original low-poly volumes with the right footprint, signage (EN + JP, one shared
// atlas texture) and a few kind-specific details. Few materials: plain mat() colours collapse into one
// vertex-coloured material in the StaticBatch; windows & signs share one glow material each.
// =====================================================================================================
let atlas = null;
function signAtlas() {
  if (atlas) return atlas;
  const W = 2048, H = 2048, c = document.createElement('canvas'); c.width = W; c.height = H;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  atlas = { c, g: c.getContext('2d'), tex, n: 0, cols: 4, rows: 16, sw: W / 4, sh: H / 16, mat: glowMat('#ffffff', 1.1, { map: tex, base: '#ffffff', day: 0.55 }) };
  return atlas;
}
/** Horizontal two-line name sign (EN over JP) as a plane in the atlas; front faces +z. */
function sign(parent, en, jp, bg, fg, w, h, x, y, z, ry = 0) {
  const at = signAtlas(); if (at.n >= at.cols * at.rows) return null;
  const k = at.n++, cx = (k % at.cols) * at.sw, cy = Math.floor(k / at.cols) * at.sh, { g, sw, sh } = at;
  g.fillStyle = bg; g.fillRect(cx, cy, sw, sh); g.strokeStyle = fg; g.lineWidth = 4; g.strokeRect(cx + 5, cy + 5, sw - 10, sh - 10);
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
  let s = sh * 0.38; g.font = `700 ${s}px ${JP_FONT}`; while (g.measureText(jp).width > sw * 0.9 && s > 10) { s -= 2; g.font = `700 ${s}px ${JP_FONT}`; }
  g.fillText(jp, cx + sw / 2, cy + sh * 0.36);
  s = sh * 0.24; g.font = `600 ${s}px ${JP_SANS}`; while (g.measureText(en).width > sw * 0.9 && s > 8) { s -= 1; g.font = `600 ${s}px ${JP_SANS}`; }
  g.fillText(en, cx + sw / 2, cy + sh * 0.74);
  const geo = new THREE.PlaneGeometry(1, 1), uv = geo.attributes.uv, u0 = cx / at.c.width, u1 = (cx + sw) / at.c.width, v1 = 1 - cy / at.c.height, v0 = 1 - (cy + sh) / at.c.height;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) ? u1 : u0, uv.getY(i) ? v1 : v0);
  const m = new THREE.Mesh(geo, at.mat); m.scale.set(w, h, 1); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = false; parent.add(m);
  at.tex.needsUpdate = true;
  return m;
}
let _win; const winGlow = () => (_win ??= glowMat('#ffd08a', 1.3, { map: windowTex(), base: '#cfd6d8', day: 0.05 }));
let _glass; const glass = () => (_glass ??= mat('#6f8c99', { roughness: 0.25, metalness: 0.3 }));
let _lan; const lantern = () => (_lan ??= glowMat('#ffb35a', 2.2, { base: '#f0d7b0', day: 0.1 }));
let _red; const redLamp = () => (_red ??= glowMat('#ff3030', 3, { base: '#ff3030', day: 0.6 }));

/** Window bands on the four façades of a block centred at (x, z). */
function windows(g, w, d, floors, fh, x = 0, z = 0, y0 = 0, back = false) {
  for (let f = 0; f < floors; f++) {
    const y = y0 + f * fh + fh * 0.5;
    plane(g, w - 1.6, fh * 0.42, winGlow(), x, y, z + d / 2 + 0.03);
    if (back) plane(g, w - 1.6, fh * 0.42, winGlow(), x, y, z - d / 2 - 0.03, Math.PI);
    if (d > 5) { plane(g, d - 1.6, fh * 0.42, winGlow(), x + w / 2 + 0.03, y, z, Math.PI / 2); plane(g, d - 1.6, fh * 0.42, winGlow(), x - w / 2 - 0.03, y, z, -Math.PI / 2); }
  }
}
/** A walled block with plinth, cornice, window bands and an optional roof. */
function block(g, w, d, floors, { x = 0, z = 0, y = 0, fh = 3.2, wall = '#e6dfd2', trim = '#8f8a82', roof = 'flat', roofColor = '#5b5f66', back = true, wins = true } = {}) {
  const h = floors * fh;
  box(g, w + 0.4, 0.35, d + 0.4, '#bdb6aa', x, y, z);
  box(g, w, h, d, wall, x, y + 0.35, z);
  if (wins) windows(g, w, d, floors, fh, x, z, y + 0.35, back);
  const top = y + 0.35 + h;
  if (roof === 'flat') { box(g, w + 0.3, 0.5, d + 0.3, trim, x, top, z); box(g, w - 1, 0.12, d - 1, '#9a9a96', x, top + 0.5, z, 0, { cast: false }); }
  else if (roof === 'hip') { box(g, w + 0.2, 0.25, d + 0.2, trim, x, top, z); addGeo(g, w >= d ? hipRoofGeo(w, d, Math.min(w, d) * 0.28, 0.9) : hipRoofGeo(d, w, Math.min(w, d) * 0.28, 0.9), roofColor, x, top + 0.25, z, w >= d ? 0 : Math.PI / 2); }
  else if (roof === 'gable') { addGeo(g, w >= d ? gableRoofGeo(w, d, Math.min(w, d) * 0.22, 0.6) : gableRoofGeo(d, w, Math.min(w, d) * 0.22, 0.6), roofColor, x, top, z, w >= d ? 0 : Math.PI / 2); }
  else if (roof === 'shed') { addGeo(g, w >= d ? gableRoofGeo(w, d, Math.min(w, d) * 0.08, 0.4) : gableRoofGeo(d, w, Math.min(w, d) * 0.08, 0.4), roofColor, x, top, z, w >= d ? 0 : Math.PI / 2); }
  return top;
}
function doorway(g, w, h, z, x = 0, color = '#3d342c') { box(g, w + 0.5, h + 0.3, 0.25, '#8f8a82', x, 0.35, z - 0.05); box(g, w, h, 0.2, color, x, 0.35, z + 0.02); }
function canopy(g, w, dep, h, z, x = 0, color = '#f3efe6') { box(g, w, 0.3, dep, color, x, h, z + dep / 2); for (const sx of [-1, 1]) cyl(g, 0.14, h, '#8f8a82', x + sx * (w / 2 - 0.4), 0, z + dep - 0.4); }
function fence(g, w, d, h = 1.6, color = '#7d8387', gapFront = 0) {
  const post = (x, z) => box(g, 0.12, h, 0.12, color, x, 0, z, 0, { cast: false });
  const rail = (len, x, z, ry) => { box(g, len, 0.06, 0.06, color, x, h - 0.1, z, ry, { cast: false }); box(g, len, 0.06, 0.06, color, x, 0.25, z, ry, { cast: false }); };
  rail(d, -w / 2, 0, Math.PI / 2); rail(d, w / 2, 0, Math.PI / 2); rail(w, 0, -d / 2, 0);
  if (gapFront > 0) { const s = (w - gapFront) / 2; rail(s, -w / 2 + s / 2, d / 2, 0); rail(s, w / 2 - s / 2, d / 2, 0); } else rail(w, 0, d / 2, 0);
  for (let x = -w / 2; x <= w / 2 + 1e-6; x += 3) { post(x, -d / 2); if (Math.abs(x) > gapFront / 2) post(x, d / 2); }
  for (let z = -d / 2 + 3; z < d / 2; z += 3) { post(-w / 2, z); post(w / 2, z); }
}
function paving(g, w, d, color = '#d9d2c4', x = 0, z = 0) { box(g, w, 0.08, d, color, x, 0, z, 0, { cast: false }); }
function tank(g, r, h, x, z, color = '#d7d9d6') { cyl(g, r, h, color, x, 0, z); cyl(g, r * 1.02, 0.3, '#9aa0a3', x, h, z); }
function stack(g, r, h, x, z) { cyl(g, r, h, '#c9c4bc', x, 0, z, { rTop: r * 0.8 }); cyl(g, r * 0.85, 1.2, '#c0463b', x, h - 2.4, z); }
function crossSign(g, x, y, z, color = '#d33a2c') { box(g, 2.2, 2.2, 0.2, '#ffffff', x, y - 2.2, z); box(g, 1.6, 0.5, 0.25, color, x, y - 1.35, z + 0.02); box(g, 0.5, 1.6, 0.25, color, x, y - 1.9, z + 0.02); }

const KIND_COLOURS = {
  hospital: ['#eef0ec', '#8fa7b3'], clinic: ['#f1ede4', '#6f9a8c'], pharmacy: ['#f0ece2', '#3f8a6a'], fireStation: ['#e9e2d6', '#b8392e'],
  policeStation: ['#e2e4e6', '#2f4b7c'], school: ['#efe6d3', '#7a6a52'], nursery: ['#f6ead6', '#e0954a'], university: ['#e7ded0', '#6a5a4c'],
  cityHall: ['#ece4d6', '#55606b'], municipalWorks: ['#ddd8cc', '#7c7a52'], substation: ['#cfd3d4', '#5d6a72'], powerPlant: ['#d9d6cf', '#6d7377'],
  waterPlant: ['#dfe3e0', '#3d7ea6'], wastewaterPlant: ['#d8d9d2', '#5c7a5e'], wasteDepot: ['#d6d3c9', '#4f8a4f'], warehouse: ['#cbc6bc', '#6e7f8c'],
  coldStore: ['#eef1f2', '#3f86b8'], port: ['#e3ddd0', '#2c5f8a'], supermarket: ['#f2eee6', '#d6452f'], hotel: ['#e9dcc6', '#3d3a38'],
  apartment: ['#e8e4da', '#8e8a82'], tramDepot: ['#d4cec2', '#3f6b5a'], railDepot: ['#d4cec2', '#7a3a2a'], library: ['#ece2cf', '#5a3f2e'],
  museum: ['#efe9dc', '#6c5844'], sportsHall: ['#e6e2d8', '#2f7a8a'], sportsGround: ['#e6e2d8', '#2f7a5a'], eventHall: ['#e9e3d8', '#7a2f4f'], busDepot: ['#d9d4c8', '#d18a2c'],
};

/** Procedural stand-in for CIVIC_BUILDERS[kind] with the exact plot footprint (front faces +z). */
export function placeholder(f, { w, d, seed, variant }) {
  const g = new THREE.Group(); g.name = `facility:${f.id}`;
  const [wall, accent] = KIND_COLOURS[f.kind] || ['#e6dfd2', '#6d7377'];
  const r = rng(seed || 1), F = d / 2; // front face z
  const bays = [], staff = [], visitors = [];
  let door = V(0, 0, F + 0.9), signY = 6, signW = Math.min(w * 0.6, 12), blockers = null;
  const S2 = (en, jp, y = signY, sw = signW, z = F + 0.08) => sign(g, en, jp, accent, '#fbf7ef', sw, sw / 4, 0, y, z);
  switch (f.kind) {
    case 'hospital': {
      const top = block(g, w - 12, d - 10, 4, { z: -3, wall });
      block(g, 8, d - 6, 2, { x: -w / 2 + 4.5, z: -2, wall }); block(g, 8, d - 6, 2, { x: w / 2 - 4.5, z: -2, wall });
      paving(g, w, 8, '#d8d4cc', 0, F - 4); canopy(g, 10, 4.5, 3.4, F - 8.6, w / 2 - 9, '#e9ecea');
      doorway(g, 4, 2.8, F - 8, -6, '#3b5560'); crossSign(g, -(w - 12) / 2 + 3, top - 0.6, F - 7.9);
      S2(f.name, f.jp, top - 2.4, 14, F - 7.9); door = V(-6, 0, F + 0.6);
      bays.push({ pos: V(w / 2 - 9, 0, F - 3), rot: 0 }, { pos: V(w / 2 - 15, 0, F - 3), rot: 0 }); // ambulance bay under the canopy
      break;
    }
    case 'clinic': case 'pharmacy': {
      const fl = f.kind === 'clinic' ? 2 : 1, top = block(g, w - 1, d - 1, fl, { wall, roof: f.kind === 'clinic' ? 'hip' : 'flat', roofColor: '#4d5a5e' });
      doorway(g, 2.2, 2.4, F - 0.5, 0, '#365a52'); canopy(g, w * 0.6, 1.6, 2.9, F - 0.5, 0, accent);
      crossSign(g, w / 2 - 2.2, top - 0.4, F - 0.4, '#2f9a6a'); S2(f.name, f.jp, fl > 1 ? top - 2.8 : 3.6, Math.min(w * 0.55, 8), F - 0.38); break;
    }
    case 'fireStation': {
      const top = block(g, w - 6, d - 4, 2, { x: -3, z: -2, fh: 3.8, wall, wins: false });
      windows(g, w - 6, d - 4, 1, 3.8, -3, -2, 4.15, false);
      for (let i = 0; i < 3; i++) { const x = -3 - (w - 6) / 2 + (w - 6) / 6 * (2 * i + 1); box(g, (w - 6) / 3 - 1.2, 3.4, 0.2, accent, x, 0.35, F - 3.9); bays.push({ pos: V(x, 0, F - 0.5), rot: 0 }); }
      box(g, 4, 15, 4, '#d9d2c4', w / 2 - 2.5, 0, -d / 2 + 2.5); box(g, 4.6, 0.6, 4.6, accent, w / 2 - 2.5, 15, -d / 2 + 2.5); // hose tower
      paving(g, w, 4, '#cfc8bb', 0, F - 2); S2(f.name, f.jp, top - 1.5, 10, F - 3.9); door = V(w / 2 - 3, 0, F + 0.6); break;
    }
    case 'policeStation': {
      const top = block(g, w - 2, d - 6, 3, { z: -3, wall, trim: accent });
      box(g, w - 1.8, 0.5, 0.2, accent, 0, 3.6, F - 5.9); doorway(g, 2.6, 2.6, F - 6, -3, '#2a3a52');
      box(g, 6, 3.2, 0.2, '#6c7378', w / 2 - 4.5, 0.35, F - 5.95); paving(g, w, 6, '#cfc8bb', 0, F - 3);
      box(g, 0.9, 0.4, 0.15, redLamp(), -3, 3.3, F - 5.85);
      S2(f.name, f.jp, top - 1.6, 9, F - 5.85); door = V(-3, 0, F + 0.4); bays.push({ pos: V(w / 2 - 4.5, 0, F - 2.5), rot: 0 }, { pos: V(w / 2 - 9.5, 0, F - 2.5), rot: 0 }); break;
    }
    case 'school': case 'university': {
      const fl = f.kind === 'school' ? 3 : 4, bd = f.kind === 'school' ? 12 : 16;
      const top = block(g, w - 2, bd, fl, { z: -d / 2 + bd / 2 + 1, wall, roof: f.kind === 'university' ? 'hip' : 'flat', roofColor: '#5d5048' });
      if (f.kind === 'university') { block(g, 12, d - bd - 6, 3, { x: -w / 2 + 7, z: 3, wall, roof: 'hip', roofColor: '#5d5048' }); box(g, 5, top + 6, 5, wall, 0, 0, -d / 2 + bd / 2 + 1); addGeo(g, hipRoofGeo(5, 5, 3, 0.5), '#5d5048', 0, top + 6, -d / 2 + bd / 2 + 1); }
      else { box(g, 3.4, 3.4, 0.3, '#ffffff', 0, top - 4, -d / 2 + bd + 1.05); }
      paving(g, w - 2, d - bd - 2, f.kind === 'school' ? '#c9b48e' : '#d9d2c4', 0, (bd + 1) / 2); // yard / quad
      fence(g, w - 0.5, d - 0.5, 1.4, '#6f7a72', 8);
      doorway(g, 3, 2.8, -d / 2 + bd + 1, 0, '#3d342c'); S2(f.name, f.jp, top - 1.8, 13, -d / 2 + bd + 1.1);
      door = V(0, 0, F + 0.9);
      for (let i = 0; i < 6; i++) visitors.push(V(-w / 4 + r() * w / 2, 0, -d / 2 + bd + 4 + r() * (d - bd - 8)));
      staff.push(V(-2, 0, -d / 2 + bd + 2.5), V(2, 0, -d / 2 + bd + 2.5));
      bays.push({ pos: V(w / 2 - 5, 0, F + 3), rot: Math.PI / 2 });
      blockers = [[-w / 2, w / 2, -d / 2, -d / 2 + bd + 1.5]]; if (f.kind === 'university') blockers.push([-w / 2 + 1, -w / 2 + 13, -d / 2 + bd + 1, d / 2 - 2]);
      break;
    }
    case 'nursery': {
      const top = block(g, w - 6, d - 6, 1, { x: -2, z: -2, fh: 3.4, wall, roof: 'hip', roofColor: accent });
      paving(g, 6, d - 4, '#c9b48e', w / 2 - 3, 0); box(g, 1.6, 1.2, 1.6, '#e7c34a', w / 2 - 3, 0, -2); box(g, 0.3, 2.2, 3, '#d65a4a', w / 2 - 3.4, 0, 2.5);
      fence(g, w - 0.4, d - 0.4, 1.1, '#e0a05a', 3); doorway(g, 2, 2.3, F - 5, -2); S2(f.name, f.jp, 3.2, 8, F - 4.9); door = V(-2, 0, F + 0.6); break;
    }
    case 'cityHall': {
      const top = block(g, w - 2, d - 6, 4, { z: -3, wall, roof: 'hip', roofColor: '#55606b' });
      box(g, 10, 5.2, 3.6, '#efe9dc', 0, 0.35, F - 4.2); for (const x of [-4, -1.4, 1.4, 4]) cyl(g, 0.35, 4.8, '#f3efe6', x, 0.35, F - 2.6);
      doorway(g, 3, 3, F - 6, 0, '#4a3c30'); paving(g, w, 6, '#e2dccf', 0, F - 3);
      cyl(g, 0.08, 10, '#c9c9c9', w / 2 - 3, 0, F - 1.5); box(g, 1.8, 1.2, 0.05, '#ffffff', w / 2 - 2.05, 8.6, F - 1.5); cyl(g, 0.35, 0.05, '#d33a2c', w / 2 - 2.05, 9.2 - 0.025, F - 1.47);
      S2(f.name, f.jp, 6.3, 9, F - 2.38); door = V(0, 0, F + 0.6); break;
    }
    case 'library': case 'museum': {
      const top = block(g, w - 2, d - 4, 2, { z: -2, fh: 3.8, wall, roof: f.kind === 'library' ? 'gable' : 'hip', roofColor: f.kind === 'library' ? '#6b4f3a' : '#4f5358' });
      if (f.kind === 'museum') { for (const x of [-6, -2, 2, 6]) cyl(g, 0.45, 6.4, '#f3efe6', x, 0.35, F - 3); box(g, 14, 0.6, 3, '#e7e1d4', 0, 6.7, F - 3.5); }
      else canopy(g, 6, 2, 3, F - 4, 0, accent);
      doorway(g, 2.8, 2.8, F - 4, 0); paving(g, w, 4, '#e2dccf', 0, F - 2); S2(f.name, f.jp, f.kind === 'museum' ? 8.4 : 4.6, 9, F - 1.9); door = V(0, 0, F + 0.6); break;
    }
    case 'municipalWorks': {
      block(g, 12, d - 2, 2, { x: -w / 2 + 6.5, wall }); box(g, w - 14, 5.5, d - 8, '#bdb7aa', 6, 0, -3); addGeo(g, gableRoofGeo(w - 14, d - 8, 1, 0.4), accent, 6, 5.5, -3);
      paving(g, w - 13, 6, '#cfc8bb', 6.5, F - 3); doorway(g, 2, 2.4, F - 1, -w / 2 + 6.5); S2(f.name, f.jp, 5.4, 8, F - 0.92);
      for (let i = 0; i < 3; i++) box(g, 0.8, 0.8, 0.8, '#e08a2a', w / 2 - 2 - i * 1.4, 0, F - 4.5); door = V(-w / 2 + 6.5, 0, F + 0.6);
      bays.push({ pos: V(4, 0, F - 3), rot: 0 }, { pos: V(10, 0, F - 3), rot: 0 }); break;
    }
    case 'substation': {
      paving(g, w, d, '#bfb8ac'); fence(g, w - 0.3, d - 0.3, 2.4, '#8a9196', 3);
      for (let i = 0; i < 3; i++) { const x = -w / 2 + 4 + i * 5; box(g, 3, 2.6, 2.4, '#7f8c8f', x, 0, -2); for (const k of [-0.9, 0, 0.9]) cyl(g, 0.12, 1.4, '#c9c2a8', x + k, 2.6, -2); }
      for (const z of [-d / 2 + 2.5, d / 2 - 5]) { box(g, 0.3, 7, 0.3, '#9aa0a3', -w / 2 + 2, 0, z); box(g, 0.3, 7, 0.3, '#9aa0a3', w / 2 - 6, 0, z); box(g, w - 7.7, 0.3, 0.3, '#9aa0a3', -2, 7, z); }
      box(g, 4, 3, 3.6, wall, w / 2 - 3, 0, 3); doorway(g, 1.2, 2.2, 4.8, w / 2 - 3); S2(f.name, f.jp, 1.6, 4, F + 0.02);
      door = V(w / 2 - 3, 0, F + 0.8); blockers = [[-w / 2, w / 2, -d / 2, d / 2]]; break;
    }
    case 'powerPlant': {
      const top = block(g, w * 0.55, d - 6, 3, { x: -w * 0.2, z: -2, fh: 4, wall, roof: 'shed', roofColor: '#6d7377' });
      stack(g, 1.4, 26, w / 2 - 6, -d / 2 + 4); stack(g, 1.1, 22, w / 2 - 11, -d / 2 + 4);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) { const p = box(g, 4.2, 0.12, 2.4, '#2d3e5c', w / 2 - 6 - j * 6, 1.1, 4 + i * 3.4); p.rotation.x = -0.35; }
      fence(g, w - 0.3, d - 0.3, 2, '#8a9196', 8); doorway(g, 2.4, 2.6, F - 4.95, -w * 0.2); S2(f.name, f.jp, top - 2, 10, F - 4.9);
      door = V(-w * 0.2, 0, F + 0.8); bays.push({ pos: V(4, 0, F - 2), rot: 0 }); blockers = [[-w / 2, w / 2, -d / 2, d / 2]]; break;
    }
    case 'waterPlant': case 'wastewaterPlant': {
      const ww = f.kind === 'wastewaterPlant';
      block(g, 12, 10, 2, { x: -w / 2 + 7, z: d / 2 - 7, wall, roof: 'flat' });
      for (let i = 0; i < (ww ? 3 : 4); i++) { const x = -w / 2 + 18 + i * (ww ? 8 : 6) , z = -d / 2 + 8; if (ww) { cyl(g, 3.6, 1.6, '#bfc2bd', x, 0, z); cyl(g, 3.3, 0.06, '#4f6a55', x, 1.62, z); box(g, 7, 0.2, 0.4, '#8a9196', x, 2.2, z); } else tank(g, 2.4, 6 + (i % 2) * 2, x, z, '#d7dcda'); }
      box(g, w - 22, 4, 6, '#c9cdc8', 6, 0, 4); addGeo(g, gableRoofGeo(w - 22, 6, 0.8, 0.3), accent, 6, 4, 4);
      for (let i = 0; i < 4; i++) cyl(g, 0.3, 0.3, '#3d7ea6', -w / 2 + 14 + i * 4, 0.4, 0); // pipe manifold stubs
      fence(g, w - 0.3, d - 0.3, 2, '#8a9196', 6); S2(f.name, f.jp, 5.2, 9, d / 2 - 1.95); doorway(g, 1.8, 2.4, d / 2 - 2, -w / 2 + 7);
      door = V(-w / 2 + 7, 0, F + 0.8); bays.push({ pos: V(4, 0, F - 2.5), rot: 0 }); blockers = [[-w / 2, w / 2, -d / 2, d / 2]]; break;
    }
    case 'wasteDepot': {
      box(g, w - 2, 7, d - 8, '#c7c2b6', 0, 0, -4); addGeo(g, gableRoofGeo(w - 2, d - 8, 1.6, 0.6), accent, 0, 7, -4);
      box(g, w - 8, 5.5, 0.15, '#3a3d40', 0, 0, F - 8.05); paving(g, w, 8, '#bdb6aa', 0, F - 4);
      const cols = ['#3f8a4f', '#3a6fb0', '#d8b23a', '#8a8a8a', '#b5562e'];
      for (let i = 0; i < 5; i++) { box(g, 2.4, 1.3, 1.8, cols[i], -w / 2 + 3 + i * 3, 0, F - 2); }
      S2(f.name, f.jp, 6.4, 10, F - 8.0); door = V(w / 2 - 3, 0, F + 0.6);
      bays.push({ pos: V(-4, 0, F - 4), rot: 0 }, { pos: V(4, 0, F - 4), rot: 0 }); break;
    }
    case 'warehouse': case 'coldStore': case 'tramDepot': case 'busDepot': {
      const cold = f.kind === 'coldStore', depot = f.kind === 'tramDepot' || f.kind === 'busDepot', bd = depot ? d - 2 : d - 6;
      const h = f.kind === 'busDepot' ? 6 : cold ? 7 : 8.5;
      box(g, w - 1, h, bd, cold ? '#eef1f2' : wall, 0, 0, -d / 2 + bd / 2 + 0.5); addGeo(g, gableRoofGeo(w - 1, bd, cold ? 0.6 : 1.6, 0.5), cold ? '#c9d2d6' : accent, 0, h, -d / 2 + bd / 2 + 0.5);
      const nd = f.kind === 'tramDepot' ? 2 : f.kind === 'busDepot' ? 4 : cold ? 2 : 3, fz = -d / 2 + bd + 0.52;
      for (let i = 0; i < nd; i++) { const x = -w / 2 + (w / nd) * (i + 0.5); box(g, Math.min(4.2, w / nd - 1.4), h * 0.62, 0.15, depot ? '#3f454a' : '#8c949a', x, 0, fz); bays.push({ pos: V(x, 0, fz + (depot ? -bd / 2 : 3)), rot: 0 }); }
      if (!depot) { paving(g, w, 5.4, '#c4bdb0', 0, F - 2.7); box(g, w - 2, 1.2, 1.4, '#a9a29a', 0, 0, fz + 0.7); }
      if (cold) for (let i = 0; i < 3; i++) box(g, 2, 1.2, 1.6, '#9aa4a8', -w / 4 + i * 4, h + 0.5, -2);
      box(g, 5, 3.2, 4, '#e6dfd2', w / 2 - 3.5, 0, fz + 2); windows(g, 5, 4, 1, 3.2, w / 2 - 3.5, fz + 2, 0, false); // dispatch office
      S2(f.name, f.jp, h * 0.8, Math.min(12, w * 0.4), fz + 0.1); door = V(w / 2 - 3.5, 0, fz + 4.9);
      if (depot) blockers = [[-w / 2, w / 2, -d / 2, fz + 0.3], [w / 2 - 6, w / 2 - 1, fz, fz + 4]];
      break;
    }
    case 'port': {
      if (variant === 'cargo') { // quay: gantry crane, container stacks, bollards, customs kiosk
        paving(g, w, d, '#c2bcb0');
        const cc = ['#c0463b', '#2f6fa8', '#d8a23a', '#3f8a5a', '#8a8f93', '#e07a3a'];
        for (let i = 0; i < 8; i++) for (let k = 0; k < 1 + (i % 3 === 0 ? 2 : i % 2); k++) box(g, 6, 2.5, 2.4, cc[(i * 3 + k) % cc.length], -w / 2 + 6 + (i % 4) * 7, k * 2.5, -d / 2 + 2.5 + Math.floor(i / 4) * 3);
        const cx = w / 2 - 14; for (const sx of [-4, 4]) for (const sz of [-5, 5]) box(g, 0.8, 18, 0.8, '#d8a23a', cx + sx, 0, sz);
        box(g, 10, 1.2, 1.2, '#d8a23a', cx, 18, -5); box(g, 10, 1.2, 1.2, '#d8a23a', cx, 18, 5); box(g, 2, 1, 22, '#c99a32', cx, 18.5, 4); box(g, 3, 2.4, 3, '#e8e2d6', cx, 15, 2);
        for (let x = -w / 2 + 3; x < w / 2; x += 9) cyl(g, 0.35, 0.7, '#2d2d2d', x, 0, F - 0.6);
        box(g, 3, 2.8, 2.6, '#e8e2d6', -w / 2 + 3, 0, F - 4); S2(f.name, f.jp, 2.4, 3, F - 2.65);
        door = V(-w / 2 + 3, 0, F - 2.2); for (let i = 0; i < 4; i++) staff.push(V(-6 + i * 6, 0, F - 3)); staff.push(V(cx, 0, 0));
        bays.push({ pos: V(-8, 0, 2), rot: Math.PI / 2 }, { pos: V(2, 0, 2), rot: Math.PI / 2 });
        blockers = [[-w / 2 + 2, -w / 2 + 31, -d / 2 + 1, -d / 2 + 8.5], [cx - 5, cx + 5, -6, -4], [cx - 5, cx + 5, 4, 6]];
        break;
      }
      if (variant === 'fish') {
        box(g, w - 2, 0.3, d - 2, '#d9d2c4', 0, 0, 0); for (const sx of [-1, 1]) for (let z = -d / 2 + 2; z <= d / 2 - 2; z += (d - 4) / 2) cyl(g, 0.22, 4.5, '#6b5a48', sx * (w / 2 - 1.5), 0, z);
        addGeo(g, gableRoofGeo(w - 1, d - 1, 1.8, 0.6), '#4d6b7a', 0, 4.6, 0); box(g, 8, 3.2, 5, wall, -w / 2 + 5, 0, -d / 2 + 3.5);
        for (let i = 0; i < 10; i++) box(g, 1.1, 0.5, 0.8, i % 3 ? '#3a7ac0' : '#f0f0f0', -6 + (i % 5) * 3, 0.3, -1 + Math.floor(i / 5) * 3);
        S2(f.name, f.jp, 5.2, 9, F - 0.4); door = V(0, 0, F + 0.4);
        for (let i = 0; i < 4; i++) staff.push(V(-6 + i * 4, 0, 1)); for (let i = 0; i < 5; i++) visitors.push(V(-8 + i * 4, 0, 3.6));
        blockers = [[-w / 2, -w / 2 + 9, -d / 2, -d / 2 + 6.5]]; bays.push({ pos: V(w / 2 - 3, 0, -d / 2 + 3), rot: Math.PI / 2 }); break;
      }
      // ferry terminal: glazed hall, canopy toward the jetty side, flat roof with a mast
      const top = block(g, w - 2, d - 5, 2, { z: -2, fh: 3.8, wall, trim: accent }); box(g, w - 6, 3.4, 0.2, glass(), 0, 0.35, F - 4.4);
      canopy(g, w - 4, 3.6, 3.6, F - 4.5, 0, '#f3efe6'); doorway(g, 3, 2.8, F - 4.5); S2(f.name, f.jp, top - 1.8, 12, F - 4.4);
      cyl(g, 0.12, 6, '#c9c9c9', w / 2 - 3, top, -2); door = V(0, 0, F + 0.6); for (let i = 0; i < 6; i++) visitors.push(V(-6 + i * 2.4, 0, F + 2.2));
      break;
    }
    case 'supermarket': {
      const top = block(g, w - 1, d - 7, 1, { z: -3, fh: 5, wall, wins: false });
      box(g, w * 0.7, 3, 0.2, glass(), -2, 0.35, F - 6.4); canopy(g, w * 0.7, 2, 3.5, F - 6.5, -2, accent);
      paving(g, w, 6.5, '#8d8e92', 0, F - 3.25); for (let x = -w / 2 + 2.5; x < w / 2 - 1; x += 2.6) box(g, 0.12, 0.02, 4, '#f0ede6', x, 0.09, F - 3.3, 0, { cast: false });
      S2(f.name, f.jp, 4.4, 12, F - 6.38); door = V(-2, 0, F + 0.6); bays.push({ pos: V(w / 2 - 2.5, 0, -d / 2 + 2), rot: Math.PI / 2 });
      blockers = [[-w / 2, w / 2, -d / 2, F - 6.4]]; break;
    }
    case 'hotel': {
      const top = block(g, w - 2, d - 8, 3, { z: -4, fh: 3, wall, trim: '#5a4636', roof: 'hip', roofColor: '#3d3a38' });
      box(g, 12, 3.4, 4, '#d9c8ac', 0, 0.35, F - 5.6); addGeo(g, hipRoofGeo(12, 4, 1.6, 0.6), '#3d3a38', 0, 3.75, F - 5.6);
      for (const x of [-4.5, 4.5]) { const l = box(g, 0.7, 1, 0.7, lantern(), x, 1.2, F - 3.3); l.castShadow = false; }
      paving(g, 14, 5, '#cfc3ad', 0, F - 2.5); for (const x of [-9, 9]) { const t = A.toro(false); t.position.set(x, 0, F - 1.6); g.add(t); }
      S2(f.name, f.jp, 3.0, 8, F - 3.55); door = V(0, 0, F + 0.5); break;
    }
    case 'apartment': {
      const floors = 4; const ap = A.apartment(seed % 3, w - 1, d - 4, floors); ap.position.z = -1.5; g.add(ap);
      S2(f.name, f.jp, 1.9, 4, d / 2 - 3.3 + 0.12); door = V(w / 2 - 3, 0, F + 0.3);
      for (const [bx, bz] of ap.userData.bikes || []) { const b = A.bicycle(seed + bx); b.position.set(bx, 0, bz - 1.5); g.add(b); }
      break;
    }
    case 'railDepot': {
      block(g, w - 1, d - 1, 1, { wall }); S2(f.name, f.jp, 2.6, 4, F); break;
    }
    case 'sportsHall': case 'eventHall': {
      const h = f.kind === 'sportsHall' ? 9 : 10;
      box(g, w - 1, h, d - 5, wall, 0, 0, -2.5); addGeo(g, gableRoofGeo(w - 1, d - 5, f.kind === 'sportsHall' ? 2.4 : 0.8, 0.5), accent, 0, h, -2.5);
      if (f.kind === 'eventHall') box(g, 10, h + 5, 8, '#d9d2c4', 0, 0, -d / 2 + 5);
      box(g, w * 0.5, 3, 0.2, glass(), 0, 0.35, F - 4.9); canopy(g, w * 0.55, 3, 3.6, F - 5, 0, '#f3efe6');
      paving(g, w, 5, '#e2dccf', 0, F - 2.5); S2(f.name, f.jp, h - 2.5, 12, F - 4.88); door = V(0, 0, F + 0.6);
      for (let i = 0; i < 6; i++) visitors.push(V(-7 + i * 2.8, 0, F + 2.4)); break;
    }
    case 'sportsGround': {
      box(g, w, 0.06, d, '#c46a4a', 0, 0, 0, 0, { cast: false }); box(g, w - 8, 0.08, d - 8, '#6fa24f', 0, 0, 0, 0, { cast: false });
      for (const z of [-(d - 8) / 2 + 0.1, (d - 8) / 2 - 0.1]) box(g, w - 8, 0.09, 0.15, '#f4f4f0', 0, 0, z, 0, { cast: false });
      for (const x of [-(w - 8) / 2 + 0.1, 0, (w - 8) / 2 - 0.1]) box(g, 0.15, 0.09, d - 8, '#f4f4f0', x, 0, 0, 0, { cast: false });
      for (const sx of [-1, 1]) { box(g, 0.12, 2.4, 0.12, '#ffffff', sx * ((w - 8) / 2 - 0.2), 0, -3.6); box(g, 0.12, 2.4, 0.12, '#ffffff', sx * ((w - 8) / 2 - 0.2), 0, 3.6); box(g, 0.12, 0.12, 7.3, '#ffffff', sx * ((w - 8) / 2 - 0.2), 2.4, 0); }
      for (let k = 0; k < 3; k++) box(g, 18, 0.5, 1.2, '#9aa0a3', 0, k * 0.5, F + 0.2 - 1.2 * (k + 1) + 0.6 * 0); // low stand on the street side
      fence(g, w - 0.2, d - 0.2, 2.2, '#6f7a72', 10); S2(f.name, f.jp, 3.0, 8, F - 0.04);
      door = V(0, 0, F + 0.9); for (let i = 0; i < 10; i++) visitors.push(V(-w / 3 + r() * (w * 2 / 3), 0, -d / 3 + r() * (d * 2 / 3)));
      staff.push(V(-w / 2 + 3, 0, F - 2), V(w / 2 - 3, 0, F - 2));
      blockers = [[-w / 2, -w / 2 + 0.4, -d / 2, d / 2], [w / 2 - 0.4, w / 2, -d / 2, d / 2], [-w / 2, w / 2, -d / 2, -d / 2 + 0.4], [-w / 2, -5, d / 2 - 0.4, d / 2], [5, w / 2, d / 2 - 0.4, d / 2], [-9, 9, F - 3.6, F - 0.2]];
      break;
    }
    default: { const top = block(g, w - 1, d - 1, 2, { wall }); S2(f.name, f.jp, top - 1.5); }
  }
  g.userData = { footprint: [w, d], door, staffSpots: staff, visitorSpots: visitors, vehicleBays: bays, dynamic: [], lights: [], ...(blockers ? { blockers } : {}) };
  return g;
}

/** District of a world point (for logs / HUD). */
export function districtOf(x, z) {
  for (const d of DISTRICTS) if (d.rect && x >= d.rect[0] && x <= d.rect[2] && z >= d.rect[1] && z <= d.rect[3]) return d.id;
  return null;
}
export const KERB = ROAD_W / 2 + WALK_W;
