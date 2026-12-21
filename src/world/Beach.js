// =====================================================================================================
// Beach.js — the lively side of everland's island coast: piers & the ferry jetty, lifeguard towers,
// kiosks, beach huts, umbrellas / loungers / towels / deck chairs in clusters on the dry sand, palms on the
// dunes, sand castles, surfboards, rocks & tide pools on the headland and coral reefs on the shallow shelf.
//
// Everything static is instanced (PropBatch). Built after World.build() and before the NavGrid, so huts,
// towers and kiosks block walkers like any other building. It also publishes:
//   world.pois.beach    beachgoer spots (see BeachLife.js): towel | lounger | chair | castle | ball | swim | walk | kiosk
//   beach.layout        pier / berth / swim zones / reefs / tide pools / kayak spots for Marine.js & SeaLife.js
// =====================================================================================================
import * as THREE from 'three';
import { shorePoint, coastFrame, coastDistance, beachBand, rockiness, waterDepth, SEA_LEVEL, RIVER_MOUTHS } from './Coast.js';
import { terrainHeight } from './Ground.js';
import { PropBatch, characterClone } from './OceanKit.js';
import { patchMaterial } from '../renderer/shaderPatch.js';
import { glowMat } from '../renderer/materials.js';
import { rng } from './procedural/kit.js';

const TAU = Math.PI * 2;
/** Local coast frame at perimeter parameter t, `d` metres inland of the waterline (negative = out to sea). */
export function frameAt(t, d = 0) {
  const p = shorePoint(t, -d);
  return { x: p.x, z: p.z, nx: p.nx, nz: p.nz, tx: -p.nz, tz: p.nx, yaw: Math.atan2(p.nx, p.nz) }; // tangent = clockwise
}
const at = (f, along, d) => ({ x: f.x + f.tx * along - f.nx * d, z: f.z + f.tz * along - f.nz * d });

// beach zones (perimeter parameter, clockwise from the NW): [t0, t1, cluster spacing (m), density]
const ZONES = [
  { id: 'south', t0: 0.527, t1: 0.69, gap: 10.5, swim: [[0.552, 0.573], [0.607, 0.632]], main: true },
  { id: 'east', t0: 0.262, t1: 0.36, gap: 15, swim: [[0.3, 0.322]] },
  { id: 'east2', t0: 0.398, t1: 0.455, gap: 17, swim: [] },
  { id: 'north', t0: 0.035, t1: 0.2, gap: 17, swim: [[0.1, 0.118]] },
  { id: 'west', t0: 0.757, t1: 0.8, gap: 20, swim: [] },
  { id: 'west2', t0: 0.846, t1: 0.884, gap: 20, swim: [] },
];
const PIER_T = 0.597, EAST_JETTY_T = 0.338, ROW_PIER_T = 0.152;
const REEF_T = [0.664, 0.428, 0.135, 0.868, 0.283];
const TOWEL_COLORS = ['#e25b4f', '#f2b642', '#3f8fd0', '#53b39a', '#f08bb0', '#8e6fd1', '#ffffff', '#ff8a3a', '#2fb8c9', '#d8e05a'];

export class Beach {
  constructor({ world, scene, kit }) {
    this.world = world; this.scene = scene; this.kit = kit;
    this.batch = new PropBatch();
    this.group = new THREE.Group(); this.group.name = 'beach';
    this.r = rng(4242);
    this.pois = [];
    this.layout = { pier: null, jetty: null, swim: [], reefs: [], pools: [], kayaks: [], towers: [], kiosks: [], courts: [], gullPerches: [], palms: [] };
    this.towels = []; this.npcs = [];
    this.occupied = []; // [x, z, r] discs already used by beach props
  }

  // ------------------------------------------------------------------ helpers
  blocked(x, z, m = 1) {
    for (const b of this.world.blockers) if (x > b.minX - m && x < b.maxX + m && z > b.minZ - m && z < b.maxZ + m) return true;
    for (const [ox, oz, or] of this.occupied) if ((x - ox) ** 2 + (z - oz) ** 2 < (or + m) ** 2) return true;
    return false;
  }
  claim(x, z, r) { this.occupied.push([x, z, r]); }
  nearRiver(x, z, m = 30) { return RIVER_MOUTHS.some((q) => Math.hypot(q.x - x, q.z - z) < m); }
  dry(x, z, k = 0.55) { return beachBand(x, z) > k && rockiness(x, z) < 0.1 && !this.nearRiver(x, z, 34); }
  gy(x, z) { return this.world.ground.heightAt(x, z); }
  add(key, x, z, rotY, o = {}) { const t = typeof key === 'string' ? this.kit.part(key, o.part) : key; return this.batch.add(t, x, o.y ?? this.gy(x, z) + (o.dy || 0), z, rotY, o.scale ?? 1, o); }
  block(box, pad = 0.15) { if (box) this.world.block(box.min.x + pad, box.max.x - pad, box.min.z + pad, box.max.z - pad); }

  build() {
    const t0 = performance.now();
    this.pier(); this.eastJetty(); this.rowPier();
    for (const z of ZONES) this.zone(z);
    this.palms(); this.headland(); this.reefs();
    this.batch.build(this.group);
    this.buildTowels();
    this.scene.add(this.group);
    this.world.pois.beach = this.pois;
    this.world.beach = this;
    console.info(`[beach] built in ${(performance.now() - t0).toFixed(0)} ms — ${this.pois.length} beach spots, ${this.layout.reefs.length} reefs`);
  }

  // ------------------------------------------------------------------ piers
  /** Ferry jetty on the south beach: plank deck on posts from the dry sand out to a T-head with the berth. */
  pier() {
    const f = frameAt(PIER_T), yaw = f.yaw, deckY = 0.72, base = deckY - 1.86;
    const L = this.kit.part('beach/dock_long'), W = this.kit.part('beach/dock_wide');
    for (let k = 0; k < 5; k++) { // 10 m pieces from d = +12 (inland) to off 38
      const c = 12 - 5 - k * 10, p = at(f, 0, c);
      this.batch.add(L, p.x, base, p.z, yaw);
      if (c > -2) this.block(L.box.clone().applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, base, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1))), 0.4);
    }
    const h = at(f, 0, -43); this.batch.add(W, h.x, base, h.z, yaw);
    // a landing step of planks where the deck meets the sand, lamp posts and life rings
    const s0 = at(f, 0, 13.2); this.add('beach/kenney_structure-platform-dock-small', s0.x, s0.z, yaw, { scale: 0.7, y: this.gy(s0.x, s0.z) - 0.55 });
    const lamp = glowMat('#ffd8a0', 2.2, { base: '#f4ead8' }), post = new THREE.MeshStandardMaterial({ color: '#3b3330', roughness: 0.6 }); patchMaterial(post);
    for (const d of [8, -12, -32, -46]) for (const side of [-1, 1]) {
      const p = at(f, side * 1.85, d); const g = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.4, 6), post); pole.position.y = 1.2; pole.castShadow = true;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), lamp); head.position.y = 2.5;
      g.add(pole, head); g.position.set(p.x, deckY, p.z); this.group.add(g);
    }
    for (const d of [-20, -40]) { const p = at(f, 2.05, d); this.add('beach/life_ring', p.x, p.z, yaw + Math.PI / 2, { y: deckY + 0.55, tilt: [Math.PI / 2, 0] }); }
    this.add('beach/kenney_barrel', at(f, -1.3, -44).x, at(f, -1.3, -44).z, 0.3, { y: deckY });
    this.add('beach/kenney_crate', at(f, 5, -46).x, at(f, 5, -46).z, yaw + 0.2, { y: deckY });
    this.claim(f.x, f.z, 0); for (let d = 16; d > -2; d -= 2) { const p = at(f, 0, d); this.claim(p.x, p.z, 9); }
    const berth = at(f, 0, -57.5);
    this.layout.pier = { t: PIER_T, f, deckY, head: h, berth: { x: berth.x, z: berth.z, yaw: Math.atan2(f.tx, f.tz) } };
    // anglers & gull perches at the T-head
    this.layout.anglers = [at(f, -5.5, -47.6), at(f, 4.2, -47.6)].map((p, i) => ({ x: p.x, z: p.z, y: deckY, yaw: f.yaw + (i ? 0.25 : -0.2) }));
    for (const d of [-8, -18, -28]) { const p = at(f, -2.1, d); this.layout.gullPerches.push({ x: p.x, y: deckY + 1.2, z: p.z }); }
  }

  /** Fishing jetty on the east beach (moored fishing boats). */
  eastJetty() {
    const f = frameAt(EAST_JETTY_T), yaw = f.yaw, deckY = 0.62, base = deckY - 1.86, L = this.kit.part('beach/dock_long');
    for (let k = 0; k < 3; k++) { const c = 6 - 5 - k * 10, p = at(f, 0, c); this.batch.add(L, p.x, base, p.z, yaw); }
    const s0 = at(f, 0, 6.6); this.add('beach/kenney_structure-platform-dock-small', s0.x, s0.z, yaw, { scale: 0.7, y: this.gy(s0.x, s0.z) - 0.6 });
    for (let d = 10; d > -2; d -= 2) { const p = at(f, 0, d); this.claim(p.x, p.z, 8); }
    this.add('beach/kenney_barrel', at(f, 1.2, -18).x, at(f, 1.2, -18).z, 0, { y: deckY });
    this.add('beach/kenney_crate', at(f, -1.1, -12).x, at(f, -1.1, -12).z, 0.4, { y: deckY });
    const sh = at(f, 9, 22); if (!this.blocked(sh.x, sh.z, 2)) { this.block(this.add('beach/shack', sh.x, sh.z, yaw + Math.PI)); this.claim(sh.x, sh.z, 4); }
    this.layout.jetty = { t: EAST_JETTY_T, f, deckY, moor: [at(f, 4.6, -12), at(f, -4.6, -20), at(f, 4.6, -24)] };
    for (const d of [-6, -16]) { const p = at(f, 2.1, d); this.layout.gullPerches.push({ x: p.x, y: deckY + 1.2, z: p.z }); }
  }

  /** Little rowing-boat & kayak hire on the north beach: a short pirate-kit pier and a hire shack. */
  rowPier() {
    const f = frameAt(ROW_PIER_T), yaw = f.yaw, D = this.kit.part('beach/kenney_structure-platform-dock');
    for (let k = 0; k < 5; k++) { const c = 2 - k * 3, p = at(f, 0, c); this.batch.add(D, p.x, this.gy(p.x, p.z) - 0.55 - Math.max(0, -c) * 0.03, p.z, yaw); this.claim(p.x, p.z, 3); }
    const sh = at(f, -8, 16); if (!this.blocked(sh.x, sh.z, 2)) { this.block(this.add('beach/shack', sh.x, sh.z, yaw + Math.PI)); this.claim(sh.x, sh.z, 4); }
    for (let i = 0; i < 3; i++) { const p = at(f, 4 + i * 2.2, 4.5); this.add('beach/kenney_crate', p.x, p.z, yaw, {}); }
    this.layout.kayaks.push({ t: ROW_PIER_T, f });
  }

  // ------------------------------------------------------------------ beach zones
  zone(Z) {
    const r = this.r, P = 2011; // approx perimeter (only for spacing)
    const step = Z.gap / P;
    const inSwim = (t) => Z.swim.some(([a, b]) => t > a && t < b);
    for (const [a, b] of Z.swim) this.layout.swim.push({ t0: a, t1: b, zone: Z.id });
    let n = 0, lastTower = -1, lastKiosk = Z.t0 - 0.02, lastHuts = Z.t0 - 0.03;
    for (let t = Z.t0; t < Z.t1; t += step * (0.8 + r() * 0.4), n++) {
      const f0 = frameAt(t), cf = coastFrame(f0.x, f0.z), sandW = cf.w - cf.dune;
      if (cf.bay > 0.15 || cf.head > 0.05 || sandW < 24) continue;
      if (Math.abs(t - PIER_T) < 0.008 || Math.abs(t - EAST_JETTY_T) < 0.006 || Math.abs(t - ROW_PIER_T) < 0.008) continue;
      const cl = { id: `${Z.id}${n}`, zone: Z.id, t, spots: [] };
      // facilities first (kiosk / lifeguard tower / huts) at fixed rhythm
      // facilities at a steady rhythm along the sand (perimeter ≈ 2000 m: 0.05 ≈ 100 m)
      if (inSwim(t) && t - lastTower > 0.03 && this.tower(t, sandW)) lastTower = t;
      if (t - lastKiosk > (Z.main ? 0.045 : 0.06) && this.kiosk(t, sandW, cl)) lastKiosk = t;
      if (Z.main && t - lastHuts > 0.07 && this.huts(t, sandW)) lastHuts = t;
      this.cluster(cl, t, sandW, inSwim(t), Z.main ? 1 : 0.7);
    }
  }

  spot(cl, type, x, z, o = {}) {
    const s = { type, pos: new THREE.Vector3(x, 0.15, z), cluster: cl.id, zone: cl.zone, t: cl.t, taken: null, ...o };
    cl.spots.push(s); this.pois.push(s); return s;
  }

  /** One family's patch of sand: an umbrella with chairs or loungers, towels around it, maybe a castle, a ball court, a swim. */
  cluster(cl, t, sandW, swim, density) {
    const r = this.r, f = frameAt(t);
    const dU = 12 + r() * Math.max(2, sandW - 22), along = (r() - 0.5) * 6;
    const u = at(f, along, dU);
    if (!this.dry(u.x, u.z) || this.blocked(u.x, u.z, 3)) return;
    this.claim(u.x, u.z, 3.2);
    const ukey = ['beach/umbrella_red', 'beach/umbrella_blue', 'beach/umbrella_lightblue', 'beach/umbrella_red', 'beach/umbrella_blue'][Math.floor(r() * 5)];
    this.add(ukey, u.x, u.z, r() * TAU, { tilt: [(r() - 0.5) * 0.12, (r() - 0.5) * 0.12], dy: -0.25 });
    const faceSea = Math.atan2(f.nx, f.nz); // looking out to sea
    if (r() < 0.55) { // two deck chairs under the umbrella, facing the water
      for (const side of [-1, 1]) {
        const p = at(f, along + side * 0.75, dU + 0.35);
        this.batch.add(this.deckChair(Math.floor(r() * 4)), p.x, this.gy(p.x, p.z), p.z, faceSea + (r() - 0.5) * 0.3);
        this.spot(cl, 'chair', p.x, p.z, { face: faceSea, y: 0.0 });
      }
    } else { // a pair of loungers beside it
      for (const side of [-1, 1]) {
        const p = at(f, along + side * 1.9, dU + 0.4), yaw = faceSea + Math.PI / 2 + (r() - 0.5) * 0.15;
        this.add('beach/lounger_teal', p.x, p.z, yaw + Math.PI, {});
        // lounger long axis is model X → the body lies along the shore normal; head at the backrest
        this.spot(cl, 'lounger', p.x, p.z, { face: faceSea, len: 1.0, y: 0.36, back: true });
      }
    }
    // towels around, mostly toward the water
    const nt = Math.round((1 + r() * 2.6) * density);
    for (let i = 0; i < nt; i++) {
      const a2 = along + (r() - 0.5) * 9, d2 = dU - 3 - r() * 4;
      const p = at(f, a2, d2); if (!this.dry(p.x, p.z, 0.6) || this.blocked(p.x, p.z, 1)) continue;
      this.claim(p.x, p.z, 1.1);
      const yaw = faceSea + (r() - 0.5) * 0.5 + (r() < 0.25 ? Math.PI : 0);
      this.towels.push([p.x, this.gy(p.x, p.z) + 0.02, p.z, yaw, TOWEL_COLORS[Math.floor(r() * TOWEL_COLORS.length)], Math.floor(r() * 3)]);
      this.spot(cl, 'towel', p.x, p.z, { face: yaw, lie: r() < 0.6 ? 'back' : 'front' });
    }
    // surfboards stuck in the sand / a ball / buckets
    if (r() < 0.3) { const p = at(f, along - 2.6, dU + 1.6); if (this.dry(p.x, p.z)) this.add('beach/surfboard', p.x, p.z, f.yaw + r(), { dy: -0.35, tilt: [(r() - 0.5) * 0.2, (r() - 0.5) * 0.2] }); }
    if (r() < 0.25) { const p = at(f, along + 3, dU - 1.5); if (this.dry(p.x, p.z)) this.add('beach/beach_ball', p.x, p.z, r() * TAU, { dy: -0.03 }); }
    // sand castle on the damp sand
    if (r() < 0.45) {
      const p = at(f, along + (r() - 0.5) * 6, 5.5 + r() * 2.5);
      if (beachBand(p.x, p.z) > 0.15 && !this.blocked(p.x, p.z, 1.5)) {
        this.claim(p.x, p.z, 1.6);
        this.add('beach/sand_castle', p.x, p.z, r() * TAU, { scale: 1.25 + r() * 0.5, dy: -0.04 });
        this.spot(cl, 'castle', p.x + f.tx * 0.95, p.z + f.tz * 0.95, { face: Math.atan2(-f.tx, -f.tz), castle: { x: p.x, z: p.z } });
      }
    }
    // beach ball court (two ends 6.5 m apart along the shore, on the firm sand)
    if (r() < 0.38 * density + 0.1) {
      const dd = 8 + r() * 2, a0 = along - 3.2 + (r() - 0.5) * 3, A = at(f, a0, dd), B = at(f, a0 + 6.5, dd + (r() - 0.5) * 2);
      if (beachBand(A.x, A.z) > 0.2 && beachBand(B.x, B.z) > 0.2 && !this.blocked(A.x, A.z, 1.2) && !this.blocked(B.x, B.z, 1.2)) {
        this.claim((A.x + B.x) / 2, (A.z + B.z) / 2, 3.6);
        const court = { a: null, b: null, phase: Math.random() * 2, holder: 0 };
        court.a = this.spot(cl, 'ball', A.x, A.z, { face: Math.atan2(B.x - A.x, B.z - A.z), court, end: 0 });
        court.b = this.spot(cl, 'ball', B.x, B.z, { face: Math.atan2(A.x - B.x, A.z - B.z), court, end: 1 });
        this.layout.courts.push(court);
      }
    }
    // swimming (swim zones only): entry on the wet sand, the water spot out past the breakers
    if (swim) for (let i = 0; i < 3; i++) {
      const a3 = along + (i - 1) * 4 + (r() - 0.5) * 2, E = at(f, a3, 1.6);
      if (coastDistance(E.x, E.z) < 0.6 || this.blocked(E.x, E.z, 0.8)) continue;
      this.spot(cl, 'swim', E.x, E.z, { face: Math.atan2(f.nx, f.nz), out: { nx: f.nx, nz: f.nz, tx: f.tx, tz: f.tz }, reach: 4 + r() * 6 });
    }
    // strolls along the waterline
    if (r() < 0.5) { const W = at(f, along, 3.2); if (coastDistance(W.x, W.z) > 1.2) this.spot(cl, 'walk', W.x, W.z, { face: Math.atan2(f.tx, f.tz), dir: { tx: f.tx, tz: f.tz, nx: f.nx, nz: f.nz }, len: 10 + r() * 10 }); }
  }

  /** Low wooden deck chair with striped canvas (seat ≈ 0.48 m: the citizens' sit pose). */
  deckChair(variant) {
    this._chairs ??= [];
    if (this._chairs[variant]) return this._chairs[variant];
    const cols = ['#e25b4f', '#3f8fd0', '#f2b642', '#53b39a'];
    const c = document.createElement('canvas'); c.width = 8; c.height = 32; const g = c.getContext('2d');
    for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#f6f1e6' : cols[variant]; g.fillRect(0, i * 4, 8, 4); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.NearestFilter;
    const wood = new THREE.MeshStandardMaterial({ color: '#b48a5e', roughness: 0.8 }); patchMaterial(wood);
    const cloth = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, side: THREE.DoubleSide }); patchMaterial(cloth);
    const geo = (w, h, d, x, y, z, rx = 0) => { const b = new THREE.BoxGeometry(w, h, d); if (rx) b.rotateX(rx); b.translate(x, y, z); return b; };
    const woodG = [geo(0.05, 0.05, 0.62, -0.3, 0.44, -0.02), geo(0.05, 0.05, 0.62, 0.3, 0.44, -0.02),
      geo(0.05, 0.46, 0.05, -0.3, 0.22, 0.26), geo(0.05, 0.46, 0.05, 0.3, 0.22, 0.26), geo(0.05, 0.86, 0.05, -0.3, 0.43, -0.25, -0.38), geo(0.05, 0.86, 0.05, 0.3, 0.43, -0.25, -0.38)];
    const clothG = [geo(0.56, 0.02, 0.56, 0, 0.45, 0), geo(0.56, 0.02, 0.6, 0, 0.72, -0.36, -1.15)];
    const merge = mergeAll;
    const t = { key: 'deckchair' + variant, parts: [{ geometry: merge(woodG), material: wood }, { geometry: merge(clothG), material: cloth }], box: new THREE.Box3(new THREE.Vector3(-0.33, 0, -0.6), new THREE.Vector3(0.33, 0.95, 0.3)) };
    t.size = t.box.getSize(new THREE.Vector3());
    return (this._chairs[variant] = t);
  }

  /** Lifeguard tower on the dry sand facing the sea, with a lifeguard on the platform during the day. */
  tower(t, sandW) {
    const f = frameAt(t), d = Math.min(20, sandW - 10), p = at(f, 6, d);
    if (!this.dry(p.x, p.z) || this.blocked(p.x, p.z, 3)) return false;
    const yaw = Math.atan2(f.nx, f.nz) + Math.PI; // the lifeguard_tower's ramp is at -z → turn its front to the sea
    this.block(this.add('beach/lifeguard_tower', p.x, p.z, yaw, {}), 0.3); this.claim(p.x, p.z, 3.5);
    const fl = at(f, 6, d - 1.35); // out on the porch, watching the swimmers
    this.layout.towers.push({ x: fl.x, z: fl.z, y: this.gy(p.x, p.z) + 1.5, yaw: Math.atan2(f.nx, f.nz) });
    const ring = at(f, 7.6, d - 1.2); this.add('beach/life_ring', ring.x, ring.z, f.yaw, { dy: 0.35, tilt: [1.25, 0] });
    const lb = at(f, 2.2, d - 3.5); if (this.dry(lb.x, lb.z, 0.4)) { this.add('boats/inflatable_lifeboat', lb.x, lb.z, f.yaw + Math.PI / 2 + 0.25, {}); this.claim(lb.x, lb.z, 2.2); } // rescue dinghy
    return true;
  }

  /** Beach kiosk (ice cream & drinks) with a vendor and a counter spot for customers. */
  kiosk(t, sandW, cl) {
    const f = frameAt(t), d = Math.min(sandW - 7, 24), p = at(f, -7, d);
    if (!this.dry(p.x, p.z, 0.5) || this.blocked(p.x, p.z, 3)) return false;
    const front = Math.atan2(f.nx, f.nz); // counter faces the sea
    this.block(this.add('beach/kiosk_market_stand', p.x, p.z, front + Math.PI, { scale: 1.15 }), 0.2); this.claim(p.x, p.z, 4);
    const v = at(f, -7, d + 0.55), c = at(f, -7, d - 2.3);
    this.layout.kiosks.push({ x: v.x, z: v.z, yaw: front, counter: c });
    for (let i = 0; i < 3; i++) { const q = at(f, -7 + (i - 1) * 1.1, d - 2.2 - (i % 2) * 0.4); this.spot(cl, 'kiosk', q.x, q.z, { face: front + Math.PI, kiosk: { x: p.x, z: p.z } }); }
    const sb = at(f, -9.4, d + 0.8); this.add('beach/surfboard', sb.x, sb.z, f.yaw, { dy: -0.3, tilt: [0.15, 0] });
    for (const k of [-1, 1]) { const tb = at(f, -7 + k * 3.2, d - 1.2); this.batch.add(this.deckChair(2 + (k > 0)), tb.x, this.gy(tb.x, tb.z), tb.z, front + k * 0.4); this.spot(cl, 'chair', tb.x, tb.z, { face: front + k * 0.4, y: 0 }); }
    return true;
  }

  /** A row of striped changing huts by the dunes. */
  huts(t, sandW) {
    const f = frameAt(t), d = sandW - 5; let n = 0;
    for (let i = 0; i < 5; i++) {
      const p = at(f, i * 1.9 - 4 + 14, d); if (!this.dry(p.x, p.z, 0.35) || this.blocked(p.x, p.z, 0.5)) continue;
      this.block(this.add('beach/beach_hut_striped', p.x, p.z, Math.atan2(f.nx, f.nz), {}), 0.1); this.claim(p.x, p.z, 1.1); n++;
    }
    return n > 0;
  }

  // ------------------------------------------------------------------ dunes, headland, reefs
  palms() {
    const r = this.r, keys = ['beach/kenney_palm-detailed-straight', 'beach/kenney_palm-detailed-bend', 'beach/kenney_palm-bend', 'beach/palm_tree_b'];
    // each palm of the set is one node whose trunk and leaves are separate meshes (PalmTree_N_1 / _2): place whole trees
    const set = new Set(this.kit.nodes('beach/palm_trees_set').map((n) => n.replace(/_\d+$/, ''))); for (const n of set) keys.push({ set: n });
    for (const Z of ZONES) for (let t = Z.t0; t < Z.t1; t += 0.0035 + r() * 0.004) {
      if ((0.5 + 0.5 * Math.sin(t * TAU * 31 + Math.sin(t * 40))) < 0.35) continue; // clumps
      const f = frameAt(t), cf = coastFrame(f.x, f.z), sandW = cf.w - cf.dune;
      const p = at(f, (r() - 0.5) * 3, sandW - 1.5 + r() * 4);
      if (rockiness(p.x, p.z) > 0.1 || this.nearRiver(p.x, p.z, 30) || this.blocked(p.x, p.z, 2.2) || coastDistance(p.x, p.z) < 18) continue;
      const k = keys[Math.floor(r() * keys.length)], tpl = typeof k === 'string' ? this.kit.part(k) : this.kit.part('beach/palm_trees_set', { node: k.set });
      this.batch.add(tpl, p.x, this.gy(p.x, p.z) - 0.1, p.z, r() * TAU, (typeof k === 'string' ? 1.0 : 0.85) + r() * 0.35);
      this.world.block(p.x - 0.4, p.x + 0.4, p.z - 0.4, p.z + 0.4); this.claim(p.x, p.z, 1.6);
      this.layout.palms.push([p.x, p.z]);
    }
  }

  /** Rocky headland under the western mountain: sandy rocks at the cliff foot, tide pools with starfish & crabs. */
  headland() {
    const r = this.r;
    const setRocks = this.kit.nodes('reef/sea_rocks_set');
    const poolMat = new THREE.MeshStandardMaterial({ color: '#2d8c97', roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.78 }); patchMaterial(poolMat);
    const pools = [];
    for (let t = 0.885; t < 0.96; t += 0.0022) {
      const f = frameAt(t); if (rockiness(f.x, f.z) < 0.35) continue;
      if (r() < 0.55) { // dark sea rocks scattered at the cliff foot and in the surf
        const p = at(f, (r() - 0.5) * 4, -3 + r() * 6), y = terrainHeight(p.x, p.z);
        if (y > 1.5) continue;
        const tpl = r() < 0.7 ? this.kit.part('reef/sea_rocks_set', { node: setRocks[Math.floor(r() * setRocks.length)] }) : this.kit.part('reef/sea_rock_cluster');
        this.batch.add(tpl, p.x, Math.max(y, SEA_LEVEL - 1.2) - 0.25, p.z, r() * TAU, 0.7 + r() * 0.8);
      }
      if (r() < 0.22) {
        const p = at(f, (r() - 0.5) * 3, 1.5 + r() * 2.5), y = terrainHeight(p.x, p.z);
        if (y < SEA_LEVEL + 0.05 || y > 1.2 || pools.some((q) => Math.hypot(q[0] - p.x, q[1] - p.z) < 6)) continue;
        const rad = 1.1 + r() * 1.3;
        const m = new THREE.Mesh(new THREE.CircleGeometry(rad, 18), poolMat); m.rotation.x = -Math.PI / 2; m.scale.set(1, 0.7 + r() * 0.4, 1);
        m.position.set(p.x, y + 0.06, p.z); m.receiveShadow = true; this.group.add(m);
        for (let k = 0; k < 7; k++) { const a = (k / 7) * TAU, q = [p.x + Math.cos(a) * rad * 1.05, p.z + Math.sin(a) * rad * 1.05]; this.batch.add(this.kit.part('reef/sea_rock_cluster'), q[0], y - 0.12, q[1], r() * TAU, 0.25 + r() * 0.2); }
        if (r() < 0.8) this.add('marine/starfish', p.x + (r() - 0.5) * rad, p.z + (r() - 0.5) * rad, r() * TAU, { y: y + 0.02, scale: 1.6 });
        pools.push([p.x, p.z, y, rad]);
      }
    }
    this.layout.pools = pools;
  }

  /** Coral reefs on the shallow shelf (1–3 m), seen through the water: split coral sets, anemones, kelp, rocks. */
  reefs() {
    const r = this.r, pieces = [];
    for (const k of ['reef/coral_reef_set1', 'reef/coral_reef_set2', 'reef/coral_reef_set3', 'reef/coral_reef_set4', 'reef/coral_reef_set5']) for (const n of this.kit.nodes(k)) pieces.push([k, n]);
    for (const t of REEF_T) {
      const f = frameAt(t); let cx = 0, cz = 0, ok = false;
      for (const off of [22, 18, 26, 14, 30]) { const p = at(f, 0, -off), d = waterDepth(p.x, p.z); if (d > 1.5 && d < 3.0) { cx = p.x; cz = p.z; ok = true; break; } }
      if (!ok) continue;
      const R = 11 + r() * 4, reef = { x: cx, z: cz, r: R, t, f };
      for (let i = 0; i < 95; i++) {
        const a = r() * TAU, rr = Math.sqrt(r()) * R; // elongated along the shore
        const X = cx + f.tx * (Math.cos(a) * rr * 1.4) - f.nx * (Math.sin(a) * rr * 0.75), Zz = cz + f.tz * (Math.cos(a) * rr * 1.4) - f.nz * (Math.sin(a) * rr * 0.75);
        const bed = terrainHeight(X, Zz), dep = SEA_LEVEL - bed; if (dep < 0.9 || dep > 3.6) continue;
        const roll = r();
        let tpl, sc;
        if (roll < 0.62) { const [k, n] = pieces[Math.floor(r() * pieces.length)]; tpl = this.kit.part(k, { node: n, uw: true }); sc = 1.5 + r() * 1.2; }
        else if (roll < 0.7) { tpl = this.kit.part('reef/coral_branch_red', { uw: true }); sc = 1.2 + r() * 0.6; }
        else if (roll < 0.76) { tpl = this.kit.part('reef/coral_anemone_purple', { uw: true }); sc = 1.0 + r() * 0.5; }
        else if (roll < 0.88) { tpl = this.kit.part(r() < 0.5 ? 'reef/kelp' : 'reef/seaweed_leafy', { uw: true }); sc = 1.1 + r() * 0.6; }
        else { tpl = this.kit.part('reef/sea_rock_cluster', { uw: true }); sc = 0.6 + r() * 0.7; }
        sc = Math.min(sc * 0.75, (dep - 0.75) / Math.max(0.1, tpl.size.y)); if (sc < 0.45) continue; // always well below the surface
        this.batch.add(tpl, X, bed - 0.05, Zz, r() * TAU, sc);
      }
      this.layout.reefs.push(reef);
    }
  }

  // ------------------------------------------------------------------ towels (one instanced draw)
  buildTowels() {
    if (!this.towels.length) return;
    const c = document.createElement('canvas'); c.width = 16; c.height = 64; const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 16, 64); g.fillStyle = '#cfcfcf';
    for (let i = 0; i < 64; i += 8) g.fillRect(0, i, 16, 3);
    g.fillStyle = '#e6e6e6'; g.fillRect(0, 0, 16, 2); g.fillRect(0, 62, 16, 2);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(0.95, 1.9, 1, 1); geo.rotateX(-Math.PI / 2);
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }); patchMaterial(m);
    const im = new THREE.InstancedMesh(geo, m, this.towels.length); im.receiveShadow = true; im.name = 'coast:towels';
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
    this.towels.forEach(([x, y, z, yaw, cc], i) => {
      M.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
      im.setMatrixAt(i, M); im.setColorAt(i, col.set(cc));
    });
    im.computeBoundingSphere(); this.group.add(im);
  }

  // ------------------------------------------------------------------ people who work here (not citizens)
  /** Lifeguards on their towers, kiosk vendors and anglers on the jetty (daytime NPCs, animated only on screen). */
  attach(views) {
    const mk = (model, x, y, z, yaw, clip) => { const c = characterClone(views, model); if (!c) return null; c.root.position.set(x, y, z); c.root.rotation.y = yaw; c.play(clip); this.scene.add(c.root); const n = { ...c, x, z, clip }; this.npcs.push(n); return n; };
    for (const tw of this.layout.towers) mk('character-male-c', tw.x, tw.y, tw.z, tw.yaw, 'idle').day = [8.5, 18.5];
    for (const k of this.layout.kiosks) mk(['character-female-b', 'character-male-e'][this.npcs.length % 2], k.x, this.gy(k.x, k.z), k.z, k.yaw, 'interact-right').day = [8.5, 19];
    for (const a of this.layout.anglers || []) { const n = mk('character-male-f', a.x, a.y, a.z, a.yaw, 'holding-both'); if (n) { n.day = [5.5, 19.5]; n.rod = this.rod(n.root); } }
  }

  rod(parent) {
    const m = new THREE.MeshStandardMaterial({ color: '#3a2a1e', roughness: 0.6 });
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.012, 1.4, 4), m); rod.position.set(0, 0.32, 0.35); rod.rotation.x = 1.0;
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0, -1.3, 0.25)]), new THREE.LineBasicMaterial({ color: '#d8d8d8', transparent: true, opacity: 0.6 }));
    rod.add(line); parent.add(rod); return rod;
  }

  update(dt, { hour, focus, radius }) {
    for (const n of this.npcs) {
      const on = hour >= n.day[0] && hour < n.day[1];
      const near = Math.abs(n.x - focus.x) + Math.abs(n.z - focus.z) < radius;
      n.root.visible = on && near;
      if (n.root.visible) n.mixer.update(dt);
    }
  }
}

function mergeAll(list) {
  // tiny local merge (positions / normals / uvs, non-indexed) to avoid another import path
  const geos = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0; for (const g of geos) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2); let o = 0;
  for (const g of geos) { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); uv.set(g.attributes.uv.array, o * 2); o += g.attributes.position.count; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere(); out.computeBoundingBox(); return out;
}
