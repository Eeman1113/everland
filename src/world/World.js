import * as THREE from 'three';
import {
  ROADS, ROAD_W, WALK_W, SQUARE, SHOTENGAI, SHOPS, STATION, RAIL, LEVEL_CROSSINGS, TRAM, TRAM_STOPS,
  BRIDGES, riverZ, RIVER, HILL, POND, SHRINE, COMMUNITY_CENTRE, BOUNDS,
} from '../data/layout.js';
import { Ground, S, terrainHeight } from './Ground.js';
import { PERIMETER, shorePoint, coastFrame, coastDistance, rockiness, riverHalfWidth } from './Coast.js';
import { Instancer } from './Instancer.js';
import { buildWater } from './Water.js';
import { railPath, tramPath, tram3Path } from './railPath.js';
import { buildSkyLine, buildTrack, railProfile, railKinds, crossingGates, buildCrossingArms, skyPath, depotPath, tramCatenary, RAIL_TOP } from './SkyLine.js';
import { StaticBatch, mat, glowMat, signTex, vendingTex, canvasTex, JP_FONT } from '../renderer/materials.js';
import { box, cyl, sph, plane, rng } from './procedural/kit.js';
import * as A from './procedural/Architecture.js';
import * as T from './procedural/TransportModels.js';
import { buildFactories } from '../portfolio/Factories.js';
import { signBoard } from './procedural/ProjectBuildings.js';
import { PROJECT_STREETS, DISTRICT_INFO, TRAM3_STOPS, RING, LAND, MOUNTAIN, DISTRICTS } from '../data/layout.js';
import { BUS_STOPS, DIRS } from '../data/buses.js';
import { buildInfrastructure } from './infrastructure/InfrastructureBuilder.js';
import { FEATURED_PROJECTS } from '../data/projects.js';
import REPOS from '../data/repos.json';
// Tree & foliage generator from norio/tokyo-platform (MIT © 2026 norio) — see src/vendor/tokyo-platform/LICENSE
import { woodland } from '../vendor/tokyo-platform/wildTrees.ts';
import { patchMaterial } from '../renderer/shaderPatch.js';
import { pmark } from '../core/prof.js';

// Kenney models used in the city (key → path under public/assets/models/)
const K = (dir, names) => names.map((n) => [`${dir.split('/').pop()}/${n}`, `models/${dir}/${n}.glb`]);
export const MODEL_LIST = [
  ...K('buildings/commercial', ['building-a', 'building-b', 'building-c', 'building-d', 'building-e', 'building-f', 'building-g', 'building-h', 'building-i', 'building-j', 'building-k', 'building-l', 'building-m', 'building-n', 'building-skyscraper-a', 'building-skyscraper-b', 'detail-awning', 'detail-parasol-a', 'detail-parasol-b']),
  ...K('buildings/suburban', [...'abcdefghijklmnopqrstu'].map((c) => `building-type-${c}`).concat(['fence-1x3', 'planter', 'tree-large'])),
  ...K('buildings/industrial', [...[...'abcdefghijklmnopqrst'].map((c) => `building-${c}`), 'chimney-medium', 'chimney-large', 'detail-tank', 'detail-tank-large', 'water-tower', 'shipping-container-a', 'shipping-container-b', 'shipping-container-c', 'solar-panel-landscape-group']),
  ...K('props/factory', ['box-large', 'box-small', 'robot-arm-a', 'hopper-high-round', 'scanner-high', 'conveyor-long', 'crane']),
  ...K('props/street', ['light-curved', 'light-curved-double', 'traffic-light', 'dumpster', 'construction-cone', 'bridge-pillar-wide', 'road-bridge']),
  ...K('vehicles', ['sedan', 'taxi', 'van', 'delivery', 'truck', 'suv', 'police', 'garbage-truck', 'race', 'hatchback-sports', 'ambulance', 'firetruck', 'delivery-flat', 'truck-flat', 'bus-city', 'bus-school']), // buses: Quaternius CC0 (scripts/convert-buses.mjs)
  ...K('environment', ['tree_default', 'tree_default_dark', 'tree_detailed', 'tree_oak', 'tree_oak_dark', 'tree_fat', 'tree_small', 'tree_tall', 'tree_thin', 'tree_simple', 'tree_plateau', 'tree_pineRoundA', 'tree_pineRoundB', 'tree_pineRoundC', 'tree_pineSmallA', 'tree_cone', 'plant_bush', 'plant_bushDetailed', 'plant_bushLarge', 'plant_bushSmall', 'flower_redA', 'flower_redB', 'flower_purpleA', 'flower_purpleB', 'flower_yellowA', 'flower_yellowC', 'grass', 'grass_large', 'rock_largeA', 'rock_largeC', 'rock_largeE', 'rock_smallA', 'rock_smallC', 'rock_smallE', 'lily_large', 'lily_small', 'crops_bambooStageA', 'crops_bambooStageB', 'stump_old', 'log_stack', 'pot_large']),
  ...K('trains', ['train-electric-city-a', 'train-electric-city-c', 'train-electric-bullet-a', 'train-carriage-box', 'train-diesel-a']),
  // Poly Pizza downloads (Quaternius / Isa Lousberg CC0; factories CC-BY — see ATTRIBUTIONS.md)
  ...K('polypizza/trees', ['tree_a', 'tree_b', 'tree_c']),
  ...K('polypizza/bushes', ['bush_flowers', 'bush_large', 'bushes', 'hedge_long']),
  ...K('polypizza/factories', ['factory_a', 'factory_b', 'factory_c', 'factory_d']),
];

const TREE_SWAY = 0.012, BUSH_SWAY = 0.12;
/** Next animation frame (so the loading screen repaints), or a short timeout when the tab is hidden (no rAF). */
const yieldFrame = () => new Promise((r) => { const t = setTimeout(r, 40); requestAnimationFrame(() => { clearTimeout(t); r(); }); });

export class World {
  constructor(scene, assets, groundRaster = null) {
    this.scene = scene; this.assets = assets;
    this.ground = new Ground(groundRaster); // (raster pre-classified by the boot workers when available)
    this.coastData = groundRaster?.coast || null; // ocean coast texture, baked by a boot worker
    this.groundGeometry = groundRaster?.geometry || null; // (promise) terrain + paved-layer arrays from a boot worker
    this.inst = new Instancer(assets);
    this.batch = new StaticBatch();
    this.blockers = []; // {minX,maxX,minZ,maxZ}
    this.pois = { home: [], factory: [], shop: [], food: [], cafe: [], station: [], centre: [], garden: [], bench: [], square: [], park: [], shrine: [], river: [], yatai: [], tramStop: [] };
    this.dynamic = []; // { update(t, dt) }
    this.lamps = [];   // world positions of street lamps (for fake light pools)
    this.rand = rng(2026);
    this.clockFaces = [];
    this.projectBuildings = [];
    this.treePts = []; // [x, z, kind 0 broadleaf | 1 sakura | 2 pine] for the pixel map
    // wild trees are generated 2000 m east (clear of the generator's platform test) and shifted back when batched; the
    // sink keeps only (geometry, material, local matrix) per part — no Mesh objects survive until the batch
    this.woods = { parts: [], m: [], add(o) { o.updateMatrix(); this.parts.push(o.geometry, o.material); this.m.push(...o.matrix.elements); } };
    this.wl = woodland(this.woods); this.wlSakura = woodland(this.woods, { blossom: true });
    const featured = new Set(FEATURED_PROJECTS.map((p) => p.repo.toLowerCase()));
    this.repoQueue = REPOS.filter((r) => !featured.has(r.name.toLowerCase()));
  }

  async build(tex, onStep, gpu = null, focus = null) {
    const t0 = performance.now();
    // between groups of steps: report progress and let the browser paint the loading bar
    const step = (f, msg) => { onStep?.(f, msg); return yieldFrame(); };
    this.tex = tex;
    this.ground.build(this.scene, tex, await this.groundGeometry); this.groundGeometry = null;
    pmark('ground.build');
    this.water = buildWater(this.scene, this.coastData); this.coastData = null;
    pmark('water');
    await step(0.1, 'Paving streets and laying the railway…');
    this.roadMarkings();
    pmark('roadMarkings');
    this.railway(tex);
    pmark('railway');
    this.bridges();
    pmark('bridges');
    this.square();
    pmark('square');
    this.shotengai();
    pmark('shotengai');
    await step(0.25, 'Raising the project districts…');
    this.projectDistricts();
    pmark('projectDistricts');
    await step(0.45, 'Building homes, factories and the shrine…');
    this.marketBlocks();
    pmark('marketBlocks');
    this.residentialNorth();
    pmark('residentialNorth');
    this.residentialSouth();
    pmark('residentialSouth');
    this.factories = buildFactories({ instancer: this.inst, batch: this.batch, scene: this.scene });
    pmark('factories');
    for (const f of this.factories) {
      this.block(f.footprint.x - f.footprint.hx + 0.8, f.footprint.x + f.footprint.hx - 0.8, f.footprint.z - f.footprint.hz + 0.8, f.footprint.z + f.footprint.hz - 0.8);
      this.pois.factory.push({ id: f.project.id, pos: f.gate.clone(), spots: f.workSpots, factory: f });
    }
    this.industrialExtras();
    pmark('industrialExtras');
    this.communityCentre();
    pmark('communityCentre');
    this.park();
    pmark('park');
    this.shrineHill();
    pmark('shrineHill');
    this.tex = this.tex || null;
    this.sky = buildSkyLine(this);
    pmark('skyline');
    for (const c of this.sky.crossings) { // Hana gates: one per approach, on the kerb left of inbound traffic
      crossingGates(this, c, { E: 5.4, hw: ROAD_W / 2 });
      this.crossings.push(Object.assign(c, { closed: 0, axis: 'none' }));
    }
    this.crossingArms = buildCrossingArms(this.scene, this.crossings);
    pmark('crossings');
    await step(0.6, 'Opening hospitals, schools and the harbour…');
    await buildInfrastructure(this); // public services, utilities, port & new housing (plots reserved before lamps / fillers / nav)
    pmark('infrastructure');
    this.busStops(); // (before the lamps / trees, which keep clear of the shelters)
    pmark('busStops');
    await step(0.75, 'Planting trees, lamps and benches…');
    this.streetFurniture();
    pmark('streetFurniture');
    this.fillVoids();
    pmark('fillVoids');
    this.clearBusYard(); // filler crates / trees out of the depot's bay lanes; then the bus-stop shelters block the nav
    for (const b of this._busBlocks || []) this.block(...b);
    this.outskirts();
    pmark('outskirts');
    this.farTrees = false;
    this.flushWoods();
    pmark('woods.add');
    await step(0.9, 'Merging the town into the scene…');
    const nb = this.batch.build(this.scene, gpu, focus);
    pmark('batch.build');
    const ni = this.inst.build(this.scene);
    pmark('inst.build');
    for (const fp of this.inst.footprints) if (fp.box.max.y - fp.box.min.y > 0.6) this.block(fp.box.min.x + fp.pad, fp.box.max.x - fp.pad, fp.box.min.z + fp.pad, fp.box.max.z - fp.pad);
    console.info(`[world] built in ${(performance.now() - t0).toFixed(0)} ms — ${nb} batched meshes, ${ni.draws} instanced draws (${ni.count} instances)`);
  }

  /** Wild trees → static batch, in generation order, with the -2000 m shift (same maths as a parent Group at x = -2000). */
  flushWoods() {
    const P = this.woods.parts, M = this.woods.m, shift = new THREE.Matrix4().compose(new THREE.Vector3(-2000, 0, 0), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
    const local = new THREE.Matrix4(), world = new THREE.Matrix4();
    for (let i = 0, j = 0; i < P.length; i += 2, j += 16) {
      const material = P[i + 1];
      // (as before: only the first part of each material casts a shadow — the patch flag short-circuited the rest)
      const first = !material.userData.lalaPatched;
      if (first) patchMaterial(material);
      world.multiplyMatrices(shift, local.fromArray(M, j));
      this.batch.add(P[i], material, world, { shadow: first, receive: true });
    }
    this.woods.parts = []; this.woods.m = [];
  }

  block(minX, maxX, minZ, maxZ) { if (maxX > minX && maxZ > minZ) this.blockers.push({ minX, maxX, minZ, maxZ }); }

  /** Add a procedural group to the static batch at a world transform; blocks its footprint. */
  put(group, x, z, rotY = 0, { y, block = true, pad = 0 } = {}) {
    group.position.set(x, y ?? this.ground.heightAt(x, z), z); group.rotation.y = rotY;
    this.batch.addObject(group);
    if (block && group.userData.footprint) {
      const [w, d] = group.userData.footprint; const c = Math.abs(Math.cos(rotY)), s = Math.abs(Math.sin(rotY));
      const hx = (w * c + d * s) / 2 - pad, hz = (w * s + d * c) / 2 - pad;
      this.block(x - hx, x + hx, z - hz, z + hz);
    }
    const door = group.userData.door ? group.userData.door.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY).add(new THREE.Vector3(x, 0, z)) : null;
    return door;
  }

  k(key, x, z, rotY = 0, scale = 1, opts = {}) { return this.inst.place(key, x, opts.y ?? this.ground.heightAt(x, z), z, rotY, scale, opts); }

  /** True when (x,z) is within the clearance envelope of the main loop or the Hana Line (incl. depot spur). */
  nearTrack(x, z, mr = 3.6, ms = 6.5) {
    this._rp ??= railPath();
    return this._rp.distanceTo(x, z) < mr || skyPath().distanceTo(x, z) < ms || depotPath().distanceTo(x, z) < ms;
  }

  tree(x, z, kind = 'tree_default', s = 5) {
    if (!this.farTrees && this.nearTrack(x, z, 3.2 + s * 0.25, 5.5 + s * 0.25)) return null; // canopies never overhang the tracks
    const v = 0.85 + this.rand() * 0.3;
    this.treePts.push([x, z, /pine|cone/.test(kind) ? 2 : 0, s]);
    if (!/pine|cone|bamboo/.test(kind) && !this.farTrees) { // broadleaf → tokyo-platform wild trees
      const h = s * 1.5 * v, y = this.ground.heightAt(x, z);
      this.wl.tree(x + 2000, y, z, h, h < 6.5);
      this.block(x - 0.45, x + 0.45, z - 0.45, z + 0.45);
      return null;
    }
    if (!/pine|cone|bamboo/.test(kind)) { // far forest: instanced low-poly trees (Kenney ~100 tris, a few Quaternius tree_c for variety)
      const roll = this.rand();
      const key = roll < (this.cheapTrees ? 0 : 0.2) ? 'trees/tree_c' : `environment/${['tree_default', 'tree_oak', 'tree_tall', 'tree_fat', 'tree_default'][Math.floor(roll * 31) % 5]}`;
      const t = this.inst.template(key, { sway: TREE_SWAY }); if (!t) return null;
      const sc = (s * 1.45 * v) / t.size.y;
      return this.k(key, x, z, this.rand() * 6.28, sc, { sway: TREE_SWAY * 0.6, pad: t.size.x * sc * 0.38, block: true });
    }
    return this.k(`environment/${kind}`, x, z, this.rand() * 6.28, s * v, { sway: TREE_SWAY, pad: s * 0.25, block: true });
  }
  sakuraTree(x, z, h = 6) {
    this.wlSakura.sakura(x + 2000, this.ground.heightAt(x, z), z, h);
    this.treePts.push([x, z, 1, 6]); this.block(x - 0.45, x + 0.45, z - 0.45, z + 0.45);
  }
  bush(x, z, kind = 'plant_bush', s = 4) {
    if (!this.farTrees && this.nearTrack(x, z, 3, 5)) return null;
    if (/^plant_bush/.test(kind) && !this.farTrees) {
      const y = this.ground.heightAt(x, z);
      this.wl.cluster(new THREE.Vector3(x + 2000, y + 0.25 * s * 0.3, z), s * 0.32, true, 8, 0.55);
      return null;
    }
    if (/^plant_bush/.test(kind)) {
      const key = ['bushes/bush_large', 'bushes/bush_flowers', 'bushes/bush_large', 'bushes/bushes'][Math.floor(this.rand() * 4)];
      const t = this.inst.template(key, { sway: BUSH_SWAY * 0.3 }); if (!t) return null;
      const sc = (s * 0.34) / Math.max(t.size.y, 0.4) * (0.8 + this.rand() * 0.4);
      return this.k(key, x, z, this.rand() * 6.28, Math.min(sc, (s * 0.9) / Math.max(t.size.x, t.size.z)), { sway: BUSH_SWAY * 0.3, block: false });
    }
    return this.k(`environment/${kind}`, x, z, this.rand() * 6.28, s, { sway: BUSH_SWAY, block: false });
  }

  // ---------------------------------------------------------------- roads
  roadMarkings() {
    const white = mat('#c9c6bd', { roughness: 0.8 }), yellow = mat('#e8b52f', { roughness: 0.7 });
    const g = new THREE.Group();
    const isJunction = (x, z, self) => ROADS.some((r) => r !== self && distSeg(x, z, r) < ROAD_W / 2 + 1.5);
    for (const r of ROADS) {
      const [ax, az] = r.a, [bx, bz] = r.b; const len = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / len, dz = (bz - az) / len;
      const ang = Math.atan2(dx, dz);
      for (let s = 2; s < len - 2; s += 6) {
        const x = ax + dx * s, z = az + dz * s;
        if (isJunction(x, z, r) || this.ground.classAt(x, z) !== S.ROAD) continue;
        const m = box(g, 0.15, 0.02, 3, yellow, x, 0.02, z, ang, { cast: false });
        m.castShadow = false;
      }
      // zebra crossings near each end and at junctions with other roads
      for (const other of ROADS) {
        if (other === r) continue;
        const hit = segIntersect(r, other); if (!hit) continue;
        for (const sgn of [-1, 1]) {
          const cx = hit[0] + dx * sgn * (ROAD_W / 2 + WALK_W + 1.6), cz = hit[1] + dz * sgn * (ROAD_W / 2 + WALK_W + 1.6);
          if (this.ground.classAt(cx, cz) !== S.ROAD) continue;
          for (let k = -3; k <= 3; k++) box(g, 0.5, 0.02, 2.6, white, cx + dz * k * 1.05, 0.02, cz - dx * k * 1.05, ang + Math.PI / 2 * 0, { cast: false }).rotation.y = ang;
          box(g, ROAD_W / 2 - 0.4, 0.02, 0.35, white, cx - dx * sgn * 2 - dz * (ROAD_W / 4), 0.02, cz - dz * sgn * 2 + dx * (ROAD_W / 4), ang, { cast: false });
          this.crosswalks ??= []; this.crosswalks.push([cx, cz]);
        }
      }
      // manholes & drainage grates
      for (let s = 9; s < len - 4; s += 23) {
        const x = ax + dx * s + dz * 1.6, z = az + dz * s - dx * 1.6;
        if (this.ground.classAt(x, z) === S.ROAD) { const mh = cyl(g, 0.4, 0.03, '#4d4f52', x, 0.02, z); mh.castShadow = false; }
        for (const sgn of [-1, 1]) { const gx = ax + dx * s + dz * sgn * (ROAD_W / 2 - 0.35), gz = az + dz * s - dx * sgn * (ROAD_W / 2 - 0.35); if (this.ground.classAt(gx, gz) === S.ROAD) box(g, 0.45, 0.025, 0.9, '#3d3f42', gx, 0.02, gz, ang, { cast: false }); }
      }
    }
    // tram rails embedded in the street (lifted onto the decking where they cross a railway: diamond crossings)
    const railM = mat('#8d9096', { metalness: 0.7, roughness: 0.35 });
    const sky = skyPath(), main = railPath();
    for (const tp of [tramPath(), tram3Path()]) for (let s = 0; s < tp.length; s += 1) {
      const p = tp.at(s), q = tp.at(s + 1);
      for (const off of [-0.72, 0.72]) {
        const x = (p.x + q.x) / 2 + p.dz * off, z = (p.z + q.z) / 2 - p.dx * off;
        const onDeck = sky.distanceTo(x, z) < 4 || main.distanceTo(x, z) < 1.6, onBridge = this.ground.classAt(x, z) === S.BRIDGE;
        box(g, 0.1, 0.03, 1.05, railM, x, onBridge ? 0.25 : onDeck ? RAIL_TOP.road - 0.012 : 0.02, z, Math.atan2(q.x - p.x, q.z - p.z), { cast: false });
      }
    }
    for (const tp of [tramPath(), tram3Path()]) tramCatenary(this, g, tp);
    this.batch.addObject(g);
  }

  // ---------------------------------------------------------------- railway
  railway(tex) {
    const rp = railProfile(railPath(), railKinds(this));
    const g = new THREE.Group();
    // ballast is the ground's own raised bed; lay sleepers + rails, decking (rails flush) where roads cross
    buildTrack(g, rp, { tracks: [0], ballast: false, tex: tex || this.tex });
    // catenary: masts outside the loop (clear of the platform), contact + messenger wire above the train roofs
    const wireM = mat('#2b2b2b');
    const free = (x, z) => [S.GRASS, S.PARK, S.GRAVEL, S.BALLAST].includes(this.ground.classAt(x, z));
    for (let s = 0; s < rp.length; s += 28) {
      for (const ds of [0, 5, -5, 10]) {
        const p = rp.at(s + ds), mx = p.x + p.dz * 3.4, mz = p.z - p.dx * 3.4;
        if (!free(mx, mz) || ['road', 'walk'].includes(rp.kindAtS(s + ds))) continue;
        const mast = T.catenaryMast(); mast.position.set(mx, 0, mz); mast.rotation.y = p.angle - Math.PI / 2;
        g.add(mast); break;
      }
    }
    for (let s = 0; s < rp.length; s += 4) {
      const p = rp.at(s), q = rp.at(s + 4);
      for (const y of [6.55, 7.0]) box(g, 0.03, 0.03, 4.05, wireM, (p.x + q.x) / 2, y, (p.z + q.z) / 2, Math.atan2(q.x - p.x, q.z - p.z), { cast: false });
    }
    this.batch.addObject(g);

    // station
    const clockTex = this.clockTexture();
    const sb = T.stationBuilding(clockTex);
    this.put(sb, STATION.x, (STATION.building.minZ + STATION.building.maxZ) / 2, 0, { y: 0.15 });
    const canopy = T.platformCanopy(STATION.platformHalfLen * 2);
    canopy.position.set(STATION.x, 0.95, RAIL.minZ + 4.6); this.batch.addObject(canopy);
    for (let x = -36; x <= 36; x += 18) { this.put(A.bench('#5d6d7a'), x + 4, RAIL.minZ + 5.6, Math.PI, { y: 0.95, block: false }); }
    // vending machines line the forecourt (classic night light source)
    for (const [x, i] of [[-19.5, 0], [-18.4, 1], [18.4, 2], [19.5, 0]]) this.put(A.vending(vendingTex(i)), x, -66, 0, { y: 0.15, block: false });
    this.block(-20.2, -17.8, -66.6, -65.4); this.block(17.8, 20.2, -66.6, -65.4);
    // steps from concourse up to platform
    for (let i = 0; i < 5; i++) box(this.stepsG ??= new THREE.Group(), 20, 0.16 * (i + 1), 0.4, '#c9c2b5', 0, 0.15, STATION.platformZ + 2.4 + i * 0.4);
    this.batch.addObject(this.stepsG);
    // station POIs
    this.stationGate = new THREE.Vector3(0, 0.15, -60);
    this.pois.station.push({ pos: new THREE.Vector3(0, 0.15, -61), spots: [new THREE.Vector3(-6, 0.15, -61), new THREE.Vector3(6, 0.15, -61), new THREE.Vector3(0, 0.15, -64.5)] });
    this.platformWait = [];
    for (let x = -30; x <= 30; x += 5) this.platformWait.push(new THREE.Vector3(x, 0.95, STATION.platformZ + 0.2));
    // bike parking & taxi rank on the plaza
    for (let i = 0; i < 14; i++) this.put(A.bicycle(i), -19 + i * 0.75, -47, Math.PI / 2, { y: 0.15, block: false });
    this.block(-19.5, -8.5, -48, -46);
    this.k('vehicles/taxi', 12, -46, Math.PI, 1.8); this.k('vehicles/taxi', 12, -52, Math.PI, 1.8);
    // koban (police box)
    const koban = new THREE.Group(); box(koban, 4, 3, 3.4, '#d9d4c8'); box(koban, 4.4, 0.3, 3.8, '#3a4652', 0, 3); box(koban, 1.2, 0.35, 0.1, glowMat('#ff3030', 3, { base: '#ff3030', day: 0.6 }), 0, 2.6, 1.75);
    box(koban, 2.2, 0.45, 0.08, glowMat('#ffffff', 1.0, { map: signTex('交番 KOBAN', '#1d3557', '#ffffff', { vertical: false, w: 256, h: 64 }), base: '#fff', day: 0.6 }), 0, 2.05, 1.75);
    koban.userData.footprint = [4, 3.4];
    this.put(koban, -18, -40, 0, { y: 0.15 });

    // level crossings (barrier arms are instanced + animated in update())
    this.crossings = [];
    for (const lc of LEVEL_CROSSINGS) {
      const p = rp.at(rp.project(lc.x, lc.z));
      const c = { ...lc, x: p.x, z: p.z, t: [p.dx, p.dz], r: lc.axis === 'x' ? [1, 0] : [0, 1], line: 'main', path: rp, closed: 0 };
      crossingGates(this, c, lc.road ? { E: 3.4, hw: ROAD_W / 2 } : { E: 3.2, hw: lc.w / 2, walk: false });
      this.crossings.push(c);
    }
  }

  clockTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#f7f1e3'; g.beginPath(); g.arc(128, 128, 124, 0, 7); g.fill();
    g.lineWidth = 10; g.strokeStyle = '#2b2b2b'; g.stroke();
    g.fillStyle = '#2b2b2b'; g.font = `700 30px ${JP_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let i = 1; i <= 12; i++) { const a = (i / 12) * Math.PI * 2; g.fillText(String(i), 128 + Math.sin(a) * 92, 128 - Math.cos(a) * 92); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // ---------------------------------------------------------------- bridges
  bridges() {
    for (const b of BRIDGES) {
      const z = riverZ(b.x), len = 2 * RIVER.halfW + 4.4;
      if (b.kind === 'taiko') { const g = T.taikoBridge(b.w, 2 * RIVER.halfW + 1.6, 2.2); g.position.set(b.x, 0.15, z); this.batch.addObject(g); } // lands just clear of the main line
      else {
        const g = T.roadBridge(b.w, len); g.position.set(b.x, 0.25, z); this.batch.addObject(g);
        if (b.kind === 'road') for (const dz of [-RIVER.halfW * 0.45, RIVER.halfW * 0.45]) for (const dx of [-b.w * 0.3, b.w * 0.3]) this.k('street/bridge-pillar-wide', b.x + dx, z + dz, 0, new THREE.Vector3(12, 3.6, 12), { y: -1.6, block: false });
      }
    }
  }

  // ---------------------------------------------------------------- central square
  square() {
    // lamps ringing the square and lining the station forecourt (warm night light for the plazas)
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8, x = Math.cos(a) * 19.5, z = Math.sin(a) * 19.5;
      if (ROADS.some((r) => distSeg(x, z, r) < ROAD_W / 2 + 1)) continue;
      this.k('street/light-curved-double', x, z, -a + Math.PI / 2, 9, { y: 0.15, block: false });
      this.block(x - 0.2, x + 0.2, z - 0.2, z + 0.2); this.lamps.push(new THREE.Vector3(x, 0.17, z));
    }
    for (const [x, z] of [[-17, -58], [17, -58], [-17, -44], [17, -44], [-8, -62], [8, -62]]) {
      this.k('street/light-curved-double', x, z, x < 0 ? Math.PI / 2 : -Math.PI / 2, 9, { y: 0.15, block: false });
      this.block(x - 0.2, x + 0.2, z - 0.2, z + 0.2); this.lamps.push(new THREE.Vector3(x, 0.17, z));
    }
    const { group, hands } = A.clockTower(this.clockTexture());
    this.put(group, 0, 0, 0, { y: 0.15 });
    this.block(-2.8, 2.8, -2.8, 2.8);
    this.clockHands = hands; hands.forEach((h) => this.scene.add(h)); hands.forEach((h) => h.position.y += 0.15);
    // ring of sakura & benches, flower beds
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3; const x = Math.cos(a) * 15, z = Math.sin(a) * 15;
      const near = (px, pz) => ROADS.some((r) => distSeg(px, pz, r) < ROAD_W / 2 + 1.5);
      if (near(x, z)) continue;
      this.wlSakura.sakura(x + 2000, 0.15, z, 6.0 + (i % 3) * 0.5); this.treePts.push([x, z, 1, 6]); this.block(x - 0.45, x + 0.45, z - 0.45, z + 0.45);
      const bx = Math.cos(a + 0.31) * 11, bz = Math.sin(a + 0.31) * 11;
      this.put(A.bench(), bx, bz, -a - Math.PI / 2 - 0.31, { y: 0.15, block: false });
      this.pois.bench.push({ pos: new THREE.Vector3(bx - Math.cos(a + 0.31) * 0.9, 0.15, bz - Math.sin(a + 0.31) * 0.9), face: Math.atan2(-Math.cos(a + 0.31), -Math.sin(a + 0.31)), district: 'square' });
    }
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4; const x = Math.cos(a) * 6.5, z = Math.sin(a) * 6.5;
      const bed = new THREE.Group(); cyl(bed, 1.8, 0.45, '#b9ae9c', 0, 0, 0); cyl(bed, 1.6, 0.1, '#5b4a3a', 0, 0.42, 0);
      this.put(bed, x, z, 0, { y: 0.15, block: false }); this.block(x - 1.6, x + 1.6, z - 1.6, z + 1.6);
      for (let f = 0; f < 7; f++) this.bush(x + Math.cos(f) * 1.1, z + Math.sin(f) * 1.1, ['flower_redA', 'flower_purpleA', 'flower_yellowA', 'flower_redB'][f % 4], 4.2);
    }
    for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; this.pois.square.push({ pos: new THREE.Vector3(Math.cos(a) * 8.5, 0.15, Math.sin(a) * 8.5) }); }
    // yatai food stalls in the square
    for (const [x, z, r, txt, col] of [[-12, 8, 0.6, 'たこ焼', '#c0392b'], [12, 9, -0.6, 'やきとり', '#8e44ad'], [9, -13, 2.6, 'かき氷', '#2980b9']]) {
      const y = this.yatai(txt, col); this.put(y, x, z, r, { y: 0.15 });
      this.pois.yatai.push({ pos: new THREE.Vector3(x + Math.sin(r) * 2, 0.15, z + Math.cos(r) * 2), face: r + Math.PI });
    }
  }

  yatai(txt, color) {
    const g = new THREE.Group();
    box(g, 2.4, 1.0, 1.4, mat('#8b6a48')); box(g, 2.6, 0.1, 1.6, mat('#6a4a32'), 0, 1.0, 0);
    for (const [x, z] of [[-1.1, -0.6], [1.1, -0.6], [-1.1, 0.6], [1.1, 0.6]]) box(g, 0.1, 2.3, 0.1, '#4a3426', x, 1.0, z);
    box(g, 2.9, 0.12, 2.0, mat(color), 0, 2.3, 0);
    plane(g, 2.4, 0.6, mat('#ffffff', { map: signTex(txt, color, '#fff', { vertical: false, w: 256, h: 64 }), side: THREE.DoubleSide, sway: 0.3 }), 0, 2.0, 0.81);
    sph(g, 0.25, glowMat('#ff6a3d', 2.4, { base: '#e04a32', day: 0.25 }), 1.3, 1.85, 0.85, 1.4).castShadow = false;
    g.userData.footprint = [2.6, 1.6];
    return g;
  }

  // ---------------------------------------------------------------- shōtengai
  shotengai() {
    const r = this.rand; let si = 0, stall = 0;
    const STALL_ORDER = [1, 5, 0, 3, 8, 2, 6, 13, 10, 4]; // Kissa, Izakaya, Ramen, Florist, Wagashi, Pan-ya, Yaoya, Tea, Soba, Hon-ya
    const segments = [[-84, -58], [-42, -25]];
    for (const [x0, x1] of segments) {
      for (const side of [-1, 1]) {
        let x = x0;
        while (x < x1 - 5) {
          const w = Math.min(x1 - x, 6.5 + Math.floor(r() * 3)), cx = x + w / 2;
          const web = (si % 5 === 1 || si % 5 === 3 || si % 5 === 4) ? this.takeRepo('web') : null;
          // the stalls that aren't web-project studios follow a curated order, so the street always has a kissaten,
          // an izakaya, a ramen bar and a florist (si % SHOPS.length never landed on a café slot)
          const shop = web ? { name: web.name, jp: web.shipped2026 ? '二〇二六' : 'ウェブ', color: ['#2f5d62', '#7a2a2a', '#4f8a3c', '#3a6fb0', '#a8557a'][si % 5], kind: 'project' } : SHOPS[STALL_ORDER[(stall++) % STALL_ORDER.length]];
          si++;
          const g = A.machiya(shop, w - 0.3, 9.5, si);
          const z = side * (SHOTENGAI.halfW + 5.2);
          const door = this.put(g, cx, z, side < 0 ? 0 : Math.PI, { y: 0.15 });
          const kind = shop.kind;
          const poi = { pos: door.setY(0.15), name: shop.name, jp: shop.jp, kind, face: side < 0 ? Math.PI : 0 };
          if (web) this.registerProject(web, door, new THREE.Vector3(cx, 0, z), 'web');
          else this.pois[kind].push(poi);
          x += w;
        }
      }
      // overhead lantern strings across the street
      for (let x = x0 + 3; x < x1 - 2; x += 7) {
        const l = A.lanternString(SHOTENGAI.halfW * 2 + 2.5, 0.6);
        l.position.set(x, 5.4, 0); l.rotation.y = Math.PI / 2; this.batch.addObject(l);
      }
      // shōtengai entrance arch
      for (const ex of [x0 + 0.6, x1 - 0.6]) {
        const arch = new THREE.Group();
        for (const s of [-1, 1]) box(arch, 0.4, 6.2, 0.4, '#5a6470', 0, 0, s * (SHOTENGAI.halfW + 0.3));
        box(arch, 0.5, 1.3, SHOTENGAI.halfW * 2 + 1.2, glowMat('#ffe8c0', 1.2, { map: signTex('エバー商店街', '#7a2a2a', '#fff3dc', { vertical: false, w: 512, h: 96, sub: 'EVER SHŌTENGAI' }), base: '#fff', day: 0.6 }), 0, 6.2, 0);
        this.put(arch, ex, 0, Math.PI / 2 * 0, { y: 0.15, block: false });
        this.block(ex - 0.3, ex + 0.3, -SHOTENGAI.halfW - 0.6, -SHOTENGAI.halfW); this.block(ex - 0.3, ex + 0.3, SHOTENGAI.halfW, SHOTENGAI.halfW + 0.6);
      }
    }
    // planters + bicycles + vending machines along the street
    for (let x = -82; x < -26; x += 9) {
      if (Math.abs(x + 50) < 9) continue;
      const side = (Math.floor(x / 9) % 2) ? 1 : -1;
      if (this.rand() < 0.5) this.put(A.bicycle(Math.floor(-x)), x + 2, side * (SHOTENGAI.halfW - 0.7), 0.2, { y: 0.15, block: false });
      else { const v = A.vending(vendingTex(Math.floor(-x) % 3)); this.put(v, x + 2, side * (SHOTENGAI.halfW - 0.5), side < 0 ? 0 : Math.PI, { y: 0.15, block: false }); this.block(x + 1.5, x + 2.5, side * (SHOTENGAI.halfW - 0.5) - 0.4, side * (SHOTENGAI.halfW - 0.5) + 0.4); }
    }
  }

  // ---------------------------------------------------------------- every repository gets a building
  takeRepo(district) {
    const i = this.repoQueue.findIndex((r) => r.district === district);
    return i < 0 ? null : this.repoQueue.splice(i, 1)[0];
  }

  registerProject(project, door, center, district) {
    const pb = { project, door: door.clone().setY(this.ground.heightAt(door.x, door.z)), center, district };
    this.projectBuildings.push(pb);
    this.pois.factory.push({ id: project.name, pos: pb.door, spots: [pb.door.clone().add(new THREE.Vector3(1.2, 0, 0.4)), pb.door.clone().add(new THREE.Vector3(-1.2, 0, 0.4))], project });
  }

  projectDistricts() {
    // slots along every project street (both sides), front facing the street
    const slots = [];
    for (const st of PROJECT_STREETS) {
      for (let t = st.from + 6; t <= st.to - 6; t += 9.8) {
        for (const side of [-1, 1]) {
          const off = ROAD_W / 2 + WALK_W + 5.6;
          const x = st.kind === 'ns' ? st.at + side * off : t, z = st.kind === 'ns' ? t : st.at + side * off;
          // keep clear of crossing streets and anything already standing
          const clear = [[0, 0], [4.5, 4.5], [-4.5, 4.5], [4.5, -4.5], [-4.5, -4.5]].every(([dx, dz]) => {
            const c = this.ground.classAt(x + dx, z + dz); return (c === S.GRASS || c === S.PARK) && terrainHeight(x + dx, z + dz) < 0.6;
          }) && !this.blockers.some((b) => x + 5 > b.minX && x - 5 < b.maxX && z + 5 > b.minZ && z - 5 < b.maxZ);
          if (!clear) continue;
          const rot = st.kind === 'ns' ? (side < 0 ? Math.PI / 2 : -Math.PI / 2) : (side < 0 ? 0 : Math.PI);
          slots.push({ x, z, rot, district: st.district, used: false });
        }
      }
    }
    // Real downloaded models (Kenney CC0 kits) per district; procedural Japanese houses mixed into Writers Lane.
    const L = (pre, arr) => [...arr].map((c) => `${pre}${c}`);
    const POOLS = {
      ai: [...L('commercial/building-', 'abcdfghilm'), 'commercial/building-skyscraper-a', 'commercial/building-skyscraper-b'],
      games: L('commercial/building-', 'abcdefghikn'),
      web: L('commercial/building-', 'abcdfgh'),
      sim: [...L('industrial/building-', 'acdefghijkmnost'), ...L('factories/factory_', 'abcdabcd')],
      tools: [...L('industrial/building-', 'dhijkmnop'), ...L('factories/factory_', 'abcd')],
      forks: L('suburban/building-type-', 'abcdefghijklmnopqrstu'),
      writing: [...L('suburban/building-type-', 'acegjkoprtu'), 'jp', 'jp', 'jp'],
      personal: [...L('suburban/building-type-', 'abdfhlnq'), 'jp'],
    };
    const LOT_W = 9.4, LOT_D = 11;
    const placeIn = (slot, repo) => {
      slot.used = true;
      const pool = POOLS[slot.district] || POOLS.web;
      const key = pool[(hashStr(repo.name) >>> 0) % pool.length];
      const fwd = new THREE.Vector3(Math.sin(slot.rot), 0, Math.cos(slot.rot)); // building front direction (+z local)
      let depth;
      if (key === 'jp') {
        const g = A.jpHouse(hashStr(repo.name) % 97, 8.2, 7.2); this.put(g, slot.x, slot.z, slot.rot); depth = 8.7;
      } else {
        const t = this.inst.template(key, { windows: true });
        if (!t) return;
        const sz = t.size; const base = key.startsWith('factories') ? Infinity : key.startsWith('industrial') ? 9 : key.startsWith('suburban') ? 7 : 8;
        const sc = Math.min(base, LOT_W / sz.x, LOT_D / sz.z);
        const cx = (t.box.min.x + t.box.max.x) / 2, cz = (t.box.min.z + t.box.max.z) / 2; // recentre on the lot
        const off = new THREE.Vector3(cx * sc, 0, cz * sc).applyAxisAngle(new THREE.Vector3(0, 1, 0), slot.rot);
        this.k(key, slot.x - off.x, slot.z - off.z, slot.rot, sc, { windows: true, pad: 0.2 });
        depth = sz.z * sc;
        // warm entrance lamp on the façade so Kenney houses read as lived-in at night
        this.porchMat ??= glowMat('#ffcf88', 2.4, { base: '#f1e2c4', day: 0.15 });
        const gy = this.ground.heightAt(slot.x, slot.z);
        const o = new THREE.Vector3(slot.x, gy + 2.3, slot.z).addScaledVector(fwd, depth / 2 + 2).addScaledVector(new THREE.Vector3(fwd.z, 0, -fwd.x), -1.6);
        const hit = this.facadeHit(key, new THREE.Matrix4().compose(new THREE.Vector3(slot.x - off.x, gy, slot.z - off.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), slot.rot), new THREE.Vector3(sc, sc, sc)), o, fwd.clone().negate());
        if (hit && hit.distanceTo(o) < 4.5) { // only where a wall really is (no lamps hanging in porch air)
          const lamp = new THREE.Group(); box(lamp, 0.28, 0.38, 0.22, this.porchMat, 0, 0, 0, 0, { cast: false }); box(lamp, 0.36, 0.06, 0.3, '#3a3430', 0, 0.38, 0, 0, { cast: false });
          lamp.position.copy(hit).addScaledVector(fwd, 0.11); lamp.position.y -= 0.19; lamp.rotation.y = slot.rot; this.batch.addObject(lamp);
        }
      }
      // freestanding name board by the door (atlas sign → merges into a few draw calls)
      const door = new THREE.Vector3(slot.x, 0, slot.z).addScaledVector(fwd, depth / 2 + 1.4);
      const side = new THREE.Vector3(fwd.z, 0, -fwd.x);
      const sp = door.clone().addScaledVector(side, 3.2).addScaledVector(fwd, 0.4);
      const board = signBoard(repo, slot.district);
      board.position.set(sp.x, this.ground.heightAt(sp.x, sp.z), sp.z); board.rotation.y = slot.rot;
      this.batch.addObject(board); this.block(sp.x - 0.4, sp.x + 0.4, sp.z - 0.4, sp.z + 0.4);
      this.registerProject(repo, door, new THREE.Vector3(slot.x, 0, slot.z), slot.district);
      // a district-flavoured street detail on the other side of the door (back edge of the sidewalk)
      const hp = hashStr(repo.name + '#'), pp = door.clone().addScaledVector(side, -3.1).addScaledVector(fwd, -0.55);
      const yy = this.ground.heightAt(pp.x, pp.z), pick = hp % 7;
      let prop = null;
      if (slot.district === 'games') prop = pick < 3 ? A.gachapon(3, hp) : pick < 5 ? A.vending(vendingTex(hp % 3)) : A.bicycle(hp);
      else if (slot.district === 'ai') prop = pick < 3 ? A.planter(1.8, hp) : pick < 4 ? A.bicycle(hp) : null;
      else if (slot.district === 'sim' || slot.district === 'tools') prop = pick < 3 ? A.crates(hp) : pick < 5 ? A.bicycle(hp) : pick < 6 ? A.vending(vendingTex(hp % 3)) : null;
      else prop = pick < 2 ? A.planter(1.3, hp) : pick < 4 ? A.bicycle(hp) : pick === 4 ? A.postBox() : pick === 5 ? A.vending(vendingTex(hp % 3)) : null;
      if (prop) { prop.position.set(pp.x, yy, pp.z); prop.rotation.y = slot.rot; this.batch.addObject(prop); this.block(pp.x - 0.5, pp.x + 0.5, pp.z - 0.5, pp.z + 0.5); }
    };
    this.chimneys = [];
    const fallback = { web: 'writing', personal: 'writing', writing: 'tools', tools: 'writing', forks: 'tools', ai: 'sim', sim: 'games', games: 'sim' };
    // pass 1: own district; pass 2: fallback district; pass 3: anywhere free
    for (const pass of [0, 1, 2]) {
      for (const repo of [...this.repoQueue]) {
        const want = pass === 0 ? repo.district : pass === 1 ? fallback[repo.district] : null;
        const slot = slots.find((s) => !s.used && (want === null || s.district === want));
        if (!slot) continue;
        this.repoQueue.splice(this.repoQueue.indexOf(repo), 1);
        placeIn(slot, { ...repo, placedIn: slot.district });
      }
    }
    if (this.repoQueue.length) console.warn('[world] projects without a building:', this.repoQueue.map((r) => r.name));
    console.info(`[world] ${this.projectBuildings.length} project buildings (${slots.filter((s) => !s.used).length} empty lots)`);
    // empty lots become small parks
    for (const s of slots) if (!s.used) { this.tree(s.x, s.z, ['tree_oak', 'tree_default', 'tree_detailed'][Math.floor(this.rand() * 3)], 5); this.bush(s.x + 2, s.z + 2, 'plant_bushLarge', 3); }
  }

  /** Ray-cast a Kenney template placed with matrix m (for snapping façade details onto real walls). */
  facadeHit(key, m, origin, dir) {
    const t = this.inst.template(key, { windows: true }); if (!t) return null;
    this._rayMeshes ??= new Map();
    if (!this._rayMeshes.has(key)) this._rayMeshes.set(key, t.parts.map((p) => new THREE.Mesh(p.geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))));
    const rc = this._rc ??= new THREE.Raycaster(); rc.set(origin, dir); rc.far = 6;
    let best = null;
    for (const mesh of this._rayMeshes.get(key)) { mesh.matrixAutoUpdate = false; mesh.matrix.copy(m); mesh.matrixWorld.copy(m); const h = rc.intersectObject(mesh, false)[0]; if (h && (!best || h.distance < best.distance)) best = h; }
    return best ? best.point : null;
  }

  // ---------------------------------------------------------------- market back blocks
  marketBlocks() {
    const keys = ['building-a', 'building-b', 'building-d', 'building-f', 'building-g', 'building-h', 'building-k', 'building-c'];
    let i = 0;
    for (const zRow of [-21, 21]) {
      for (let x = -82; x < -28; x += 10) {
        if (Math.abs(x + 50) < 8) continue;
        const key = keys[i++ % keys.length];
        const t = this.inst.template(`commercial/${key}`, { windows: true }); if (!t) continue;
        const sc = Math.min(8, 9.2 / t.size.x, 12 / t.size.z), rot = zRow < 0 ? Math.PI : 0; // fit the 10 m lot, no party-wall overlaps
        const cx = (t.box.min.x + t.box.max.x) / 2 * sc, cz = (t.box.min.z + t.box.max.z) / 2 * sc;
        const ox = rot ? -cx : cx, oz = rot ? -cz : cz;
        this.k(`commercial/${key}`, x - ox, zRow - oz, rot, sc, { windows: true, y: 0, pad: 0.4 }); // straddles curb & grass: seat at grade
        if (i % 3 === 0) this.k('commercial/detail-parasol-a', x + 4, zRow + (zRow < 0 ? -4.5 : 4.5), 0, 5, { block: false, y: 0.15 });
      }
    }
    this.k('street/dumpster', -68, -16.8, 0, 7);
    this.k('street/dumpster', -36, 16.8, Math.PI, 7);
  }

  // ---------------------------------------------------------------- residential
  residentialNorth() {
    let seed = 1;
    for (const [zc, rot] of [[-68.5, 0], [-46, Math.PI]]) {
      for (let x = -82; x <= -32; x += 12.5) {
        const lot = seed++;
        if (lot === 3) { // apartment block
          const az = zc + (rot ? 2 : -2); const ap = A.apartment(lot, 18, 9); const door = this.put(ap, x + 3, az, rot, { pad: 0.2 }); // set back so balconies clear the pole wires
          this.pois.home.push({ pos: door, cap: 10 });
          for (const [bx, bz] of ap.userData.bikes) { const p = new THREE.Vector3(bx, 0, bz).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot).add(new THREE.Vector3(x + 3, 0, az)); this.put(A.bicycle(lot + bx), p.x, p.z, rot + Math.PI / 2, { block: false }); }
          x += 12.5; continue;
        }
        if (lot % 4 === 2) {
          const key = ['building-type-a', 'building-type-c', 'building-type-e', 'building-type-j'][lot % 4];
          this.k(`suburban/${key}`, x, zc, rot, 7, { windows: true, pad: 0.3 });
          this.pois.home.push({ pos: new THREE.Vector3(x, 0, zc + (rot ? -5.5 : 5.5)), cap: 3 });
        } else {
          const h = A.jpHouse(lot); const door = this.put(h, x, zc, rot);
          this.pois.home.push({ pos: door, cap: 3 });
          this.put(A.bicycle(lot), x - 4.5, zc + (rot ? -5 : 5), rot + 1.3, { block: false });
        }
        // garden block wall + trees
        const wz = zc + (rot ? 6.6 : -6.6) * -1;
        const wall = new THREE.Group(); box(wall, 11, 1.1, 0.25, '#b8b2a6'); box(wall, 11.1, 0.1, 0.32, '#8f8a80', 0, 1.1, 0);
        this.put(wall, x, wz, 0, { block: false }); this.block(x - 5.5, x + 5.5, wz - 0.2, wz + 0.2);
        this.tree(x + 4.6, zc + (rot ? 3.5 : -3.5), lot % 2 ? 'tree_oak' : 'tree_fat', 4);
        this.bush(x - 3.5, wz + (rot ? -0.8 : 0.8), 'plant_bushDetailed', 3.2);
      }
    }
  }

  residentialSouth() {
    let seed = 40;
    for (let x = -24; x <= 96; x += 12.5) {
      if (Math.abs(x) < 9) continue;
      const lot = seed++;
      if (lot % 3 === 0) {
        const key = ['building-type-g', 'building-type-k', 'building-type-o', 'building-type-p', 'building-type-r', 'building-type-u'][lot % 6];
        this.k(`suburban/${key}`, x, 99.5, Math.PI, 7, { windows: true, pad: 0.3 });
        this.pois.home.push({ pos: new THREE.Vector3(x, 0, 93.5), cap: 3 });
      } else {
        const h = A.jpHouse(lot); const door = this.put(h, x, 99.5, Math.PI);
        this.pois.home.push({ pos: door, cap: 3 });
      }
      this.tree(x + 5.2, 106, ['tree_default', 'tree_oak', 'tree_detailed'][lot % 3], 4.5);
      if (lot % 2) this.put(A.bicycle(lot), x - 4.6, 94.4, 0.4, { block: false });
    }
    // riverside park on the south bank
    for (let x = 6; x < 100; x += 9) {
      const z = riverZ(x) + RIVER.halfW + 4.5;
      if (this.ground.classAt(x, z) === S.GRASS && this.ground.classAt(x, z + 1.5) === S.GRASS && z < 83) this.sakuraTree(x, z + 1.5, 5.6 + (x % 3) * 0.3); // hanami along the river
    }
    for (let x = 12; x < 96; x += 18) { const z = riverZ(x) + RIVER.halfW + 1.2; this.put(A.bench(), x, z, Math.PI, { block: false }); this.pois.river.push({ pos: new THREE.Vector3(x, 0.15, z - 0.9), face: Math.PI }); }
    for (let x = -100; x < 100; x += 16) { const z = riverZ(x) - RIVER.halfW - 1.2; if (this.ground.classAt(x, z) === S.WALK) this.pois.river.push({ pos: new THREE.Vector3(x, 0.15, z), face: 0 }); }
  }

  // ---------------------------------------------------------------- industrial extras
  industrialExtras() {
    // utility yard between the community centre and the railway (clear of plots, roads and ballast)
    this.k('industrial/water-tower', 31, -71, 0, 6.5);
    this.k('industrial/detail-tank-large', 47.5, -70.6, 0, 4);
    this.k('industrial/solar-panel-landscape-group', 38.5, -66, 0, 6, { block: false });
    // container stack tucked inside the rail curve by Kōjō-dōri
    this.k('industrial/shipping-container-a', 90.5, 39.2, Math.PI / 2, 7);
    this.k('industrial/shipping-container-b', 90.5, 42.1, Math.PI / 2, 7);
    this.k('industrial/shipping-container-c', 90.5, 40.6, Math.PI / 2 + 0.06, 7, { y: 2.45, block: false });
    for (const [x, z] of [[73, -40.5], [88, -40.5], [70, 40], [100, -40.5]]) this.k('environment/tree_pineRoundB', x, z, 0, 5, { sway: TREE_SWAY });
  }

  communityCentre() {
    const g = new THREE.Group();
    box(g, 18, 6.5, 12, mat('#e7dfd1'));
    for (let i = -3; i <= 3; i++) box(g, 1.8, 3.6, 0.1, glowMat('#ffd9a0', 1.1, { base: '#a7bcc6', day: 0.06 }), i * 2.4, 1.2, 6.02);
    box(g, 19, 0.5, 13, mat('#7c8a8f'), 0, 6.5, 0);
    box(g, 9, 1.2, 0.15, glowMat('#fff', 1.0, { map: signTex('公民館', '#2f5d62', '#f1faee', { vertical: false, w: 512, h: 128, sub: 'COMMUNITY CENTRE · ARCHIVE' }), base: '#fff', day: 0.6 }), 0, 4.9, 6.1);
    box(g, 8, 0.25, 3, '#6b6f74', 0, 3.3, 7.4);
    g.userData.footprint = [18, 12]; g.userData.door = new THREE.Vector3(0, 0, 7.8);
    const door = this.put(g, COMMUNITY_CENTRE.x, COMMUNITY_CENTRE.z - 2, 0, { y: 0.15 });
    this.pois.centre.push({ pos: door.setY(0.15), archive: true });
    this.archiveGate = door.clone();
    for (const x of [-9, 9]) this.tree(COMMUNITY_CENTRE.x + x, COMMUNITY_CENTRE.z + 9, 'tree_detailed', 4);
  }

  // ---------------------------------------------------------------- park
  park() {
    for (let x = -42; x <= 42; x += 7) {
      if (Math.abs(x) < 7) continue;
      this.wlSakura.sakura(x + 2000, this.ground.heightAt(x, 44.5), 44.5, 5.4 + (Math.abs(x) % 3) * 0.4); this.treePts.push([x, 44.5, 1, 6]); this.block(x - 0.45, x + 0.45, 44.05, 44.95);
      if (Math.abs(x) % 14 === 0) { this.put(A.bench(), x + 2.5, 38, Math.PI, { block: false }); this.pois.bench.push({ pos: new THREE.Vector3(x + 2.5, 0, 37.1), face: Math.PI, district: 'park' }); }
    }
    // playground
    const pg = new THREE.Group();
    for (const x of [-1.6, 1.6]) { const leg = box(pg, 0.12, 2.6, 0.12, '#d35400', x, 0, -0.8); leg.rotation.x = 0.3; const l2 = box(pg, 0.12, 2.6, 0.12, '#d35400', x, 0, 0.8); l2.rotation.x = -0.3; }
    box(pg, 3.4, 0.12, 0.12, '#d35400', 0, 2.5, 0);
    for (const x of [-0.7, 0.7]) box(pg, 0.5, 0.06, 0.3, '#2c3e50', x, 0.6, 0);
    const slide = new THREE.Group(); box(slide, 0.9, 1.6, 0.9, '#2980b9', 0, 0, 0); const sl = box(slide, 0.7, 0.08, 3, '#f1c40f', 0, 0.8, 1.6); sl.rotation.x = 0.5;
    pg.add(slide); slide.position.set(4, 0, 0);
    pg.userData.footprint = [7, 3];
    this.put(pg, -24, 40, 0);
    for (let i = 0; i < 8; i++) this.pois.park.push({ pos: new THREE.Vector3(-36 + i * 10, 0, 40.5) });
    for (let x = -40; x <= 40; x += 6) this.bush(x + 3, 35.6, x % 4 ? 'plant_bushLarge' : 'plant_bush', 3.4);
  }

  // ---------------------------------------------------------------- shrine hill & garden
  shrineHill() {
    const topY = terrainHeight(SHRINE.x, SHRINE.z);
    const sh = A.shrine(); this.put(sh, SHRINE.x, SHRINE.z - 1, Math.PI / 2, { y: topY });
    this.pois.shrine.push({ pos: new THREE.Vector3(SHRINE.x + 6.2, topY, SHRINE.z - 1), face: -Math.PI / 2 });
    // torii line + stone stairs from the garden (east) up to the shrine
    const g = new THREE.Group();
    for (let i = 0; i < 26; i++) {
      const x = SHRINE.x + 8 + i * 0.85, z = SHRINE.z - 1; const y = terrainHeight(x, z) + 0.05;
      const yb = Math.min(terrainHeight(x - 0.45, z), terrainHeight(x + 0.45, z), terrainHeight(x, z - 1.5), terrainHeight(x, z + 1.5)) - 0.25; // risers reach the slope
      box(g, 0.9, y - yb, 3, '#a39d92', x, yb, z, 0, { cast: false });
    }
    this.batch.addObject(g);
    for (let i = 0; i < 4; i++) { const x = SHRINE.x + 10 + i * 5.5; const t = A.torii(0.85); this.put(t, x, SHRINE.z - 1, Math.PI / 2, { y: terrainHeight(x, SHRINE.z - 1), block: false }); this.block(x - 0.3, x + 0.3, SHRINE.z - 2.9, SHRINE.z - 2.3); this.block(x - 0.3, x + 0.3, SHRINE.z + 0.3, SHRINE.z + 0.9); }
    for (const dz of [-3.5, 3.5]) for (const dx of [7, 16]) { const x = SHRINE.x + dx; this.put(A.toro(), x, SHRINE.z - 1 + dz, 0, { y: terrainHeight(x, SHRINE.z - 1 + dz), block: false }); }
    // forest around the hill
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2, rr = HILL.r * (0.55 + this.rand() * 0.5);
      const x = HILL.x + Math.cos(a) * rr, z = HILL.z + Math.sin(a) * rr;
      if (Math.abs(z - (SHRINE.z - 1)) < 4 && x > SHRINE.x) continue;
      if (Math.hypot(x - SHRINE.x, z - SHRINE.z) < 9 || this.ground.classAt(x, z) !== S.GRASS) continue;
      this.tree(x, z, ['tree_pineRoundA', 'tree_pineRoundC', 'tree_cone', 'tree_tall'][i % 4], 5.5);
    }
    for (let i = 0; i < 18; i++) { const x = -108 + this.rand() * 14, z = 76 + this.rand() * 34; this.k(`environment/crops_bambooStage${i % 2 ? 'A' : 'B'}`, x, z, this.rand() * 6, 6, { sway: 0.05, block: false }); }
    // Japanese garden around the koi pond
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; const x = POND.x + Math.cos(a) * (POND.rx + 1.4), z = POND.z + Math.sin(a) * (POND.rz + 1.4); if (this.ground.classAt(x, z) === S.ROAD || this.ground.classAt(x, z) === S.WALK) continue; this.k(`environment/rock_${['largeA', 'smallA', 'largeC', 'smallC', 'largeE'][i % 5]}`, x, z, a, 3, { block: i % 2 === 0 }); }
    for (let i = 0; i < 6; i++) { const a = i * 1.05 + 0.4; this.put(A.maple(i, 1.0), POND.x + Math.cos(a) * (POND.rx + 4), POND.z + Math.sin(a) * (POND.rz + 4), a, { block: false }); }
    for (const [dx, dz] of [[-POND.rx - 2.5, 2], [POND.rx + 2.5, -1]]) this.put(A.toro(), POND.x + dx, POND.z + dz, 0, { block: false });
    for (let i = 0; i < 7; i++) this.k(`environment/lily_${i % 2 ? 'large' : 'small'}`, POND.x - 5 + i * 1.6, POND.z + Math.sin(i) * 2, i, 4, { y: -0.42, block: false });
    for (let i = 0; i < 5; i++) { const s = new THREE.Group(); cyl(s, 0.55, 0.3, '#a8a196', 0, 0, 0); this.put(s, POND.x + 3 + i * 1.3, POND.z + POND.rz - 0.8 - i * 0.2, 0, { y: -0.25, block: false }); }
    for (let i = 0; i < 6; i++) this.pois.garden.push({ pos: new THREE.Vector3(POND.x + Math.cos(i) * (POND.rx + 2.6), 0, POND.z + Math.sin(i) * (POND.rz + 2.6)), face: Math.atan2(-Math.cos(i), -Math.sin(i)) });
  }

  // ---------------------------------------------------------------- Ever Bus stops
  /** Ever Bus stops (src/data/buses.js): a kerbside shelter with a bench and a lit name board, and the round
   *  バス停 pole sign beside the bus's front door (green for the city lines, yellow for school-bus stops). Static
   *  batch; the shelter is a nav blocker; the waiting spots line the kerb in front of it. */
  busStops() {
    const list = (this.pois.busStop = []); this._busBlocks = [];
    const discTex = (bg, fg, txt) => canvasTex(128, 128, (g, w, h) => {
      g.fillStyle = bg; g.fillRect(0, 0, w, h); g.strokeStyle = fg; g.lineWidth = 9; g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 10, 0, Math.PI * 2); g.stroke();
      g.fillStyle = fg; g.font = `bold 40px ${JP_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, w / 2, h / 2 + 2);
    });
    const discMat = (t) => { const m = new THREE.MeshStandardMaterial({ color: '#ffffff', map: t, roughness: 0.5 }); patchMaterial(m); return m; };
    const discCity = discMat(discTex('#2f8a5a', '#ffffff', 'バス')), discSchool = discMat(discTex('#f2c230', '#3a2a10', '園バス'));
    const pole = mat('#9aa1a6', { metalness: 0.4, roughness: 0.45 }), frame = mat('#2f8a5a'), frameS = mat('#d9a521'), roofM = mat('#e9e5da'), glass = mat('#9fc0c8', { roughness: 0.2, metalness: 0.1 });
    const plate = mat('#f4f1ea');
    for (const st of BUS_STOPS) {
      const [dx, dz] = DIRS[st.dir], nx = dz, nz = -dx; // left of travel = the kerb the bus pulls in to
      const at = (along, lat) => [st.x + dx * along + nx * lat, st.z + dz * along + nz * lat];
      const free = (along, lat, hl, hw) => [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw], [0, 0]].every(([a, l]) => { const [x, z] = at(along + a, lat + l); return this.ground.classAt(x, z) === S.WALK && !this.blockers.some((b) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ); });
      // the shelter wholly on sidewalk, a little behind the front door; slid along the kerb if a driveway / plot is in the way
      let sa = null; for (const d of [-0.6, 1.4, -2.6, 3.4, -4.6, 5.4]) if (free(d, 6.15, 1.75, 0.65)) { sa = d; break; }
      if (sa == null) { sa = -0.6; console.warn(`[buses] stop ${st.id}: shelter not on a clear sidewalk`); }
      const L = ROAD_W / 2, school = !!st.school;
      const g = new THREE.Group(), fm = school ? frameS : frame;
      box(g, 3.5, 0.1, 1.5, roofM, 0, 2.38, -0.08); box(g, 3.5, 0.06, 1.56, fm, 0, 2.32, -0.08);
      for (const sx of [-1.65, 1.65]) { box(g, 0.08, 2.32, 0.08, fm, sx, 0, 0.55); box(g, 0.08, 2.32, 0.08, fm, sx, 0, -0.55); }
      box(g, 3.3, 1.5, 0.04, glass, 0, 0.62, 0.56, 0, { cast: false }); box(g, 0.04, 1.5, 1.0, glass, 1.65, 0.62, 0.05, 0, { cast: false }); // back + upstream side
      box(g, 3.0, 0.42, 0.05, glowMat('#ffffff', 1.0, { map: signTex(`${st.jp}  ${st.name.replace(/ \(school bus\)/, '')}`, school ? '#b8860b' : '#2f6b4f', '#f6efd8', { vertical: false, w: 512, h: 72 }), base: '#fff', day: 0.6 }), 0, 1.9, 0.53);
      const bench = A.bench('#5d4a3a'); bench.position.set(0, 0, 0.22); bench.rotation.y = Math.PI; g.add(bench);
      const [sx, sz] = at(sa, 6.15); g.position.set(sx, 0.15, sz); g.rotation.y = Math.atan2(dx, dz) + Math.PI / 2; this.batch.addObject(g);
      // 3.5 m along × 1.2 m deep footprint (roads are axis-aligned: so is the box)
      // (registered after the lamps / trees / fillers: they keep clear of the stops without drawing the town's random
      // stream any differently — see streetFurniture)
      const c0 = at(sa - 1.75, 5.5), c1 = at(sa + 1.75, 6.8);
      this._busBlocks.push([Math.min(c0[0], c1[0]), Math.max(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[1], c1[1])]);
      // pole sign beside the front door (the bus's centre stands at along 0)
      const pa = school ? 2.6 : 3.8, [px, pz] = at(pa, L + 0.55);
      const ps = new THREE.Group();
      cyl(ps, 0.05, 2.55, pole, 0, 0, 0);
      const disc = cyl(ps, 0.34, 0.05, school ? discSchool : discCity, 0, 2.4, 0); disc.rotation.x = Math.PI / 2; disc.position.y = 2.42; // faces up / down the road
      box(ps, 0.36, 0.5, 0.04, plate, 0, 1.3, 0.04); box(ps, 0.4, 0.08, 0.06, fm, 0, 1.82, 0.04); // timetable
      cyl(ps, 0.2, 0.12, '#6b6f72', 0, 0, 0);
      ps.position.set(px, 0.15, pz); ps.rotation.y = Math.atan2(dx, dz); this.batch.addObject(ps);
      this._busBlocks.push([px - 0.15, px + 0.15, pz - 0.15, pz + 0.15]);
      // waiting spots: a row along the kerb in front of the shelter, then beside it (clear of the bus's swept lane)
      const spots = [];
      for (const a of [0.2, 1.0, -0.6, 1.8, -1.4, 2.6, -2.2]) spots.push(at(sa + a, 5.05));
      for (const a of [2.5, 3.2, -2.5]) spots.push(at(sa + a, 6.2));
      const [wx, wz] = at(sa + 0.6, 5.05);
      list.push({ id: st.id, name: st.name, jp: st.jp, school, x: st.x, z: st.z, dir: [dx, dz], left: [nx, nz], pos: new THREE.Vector3(wx, 0.15, wz), spots: spots.filter(([x, z]) => this.ground.classAt(x, z) === S.WALK), waiters: new Set() });
    }
  }

  // ---------------------------------------------------------------- lamps, poles, trees along streets
  streetFurniture() {
    const r = this.rand;
    for (const road of ROADS) {
      const [ax, az] = road.a, [bx, bz] = road.b; const len = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / len, dz = (bz - az) / len;
      for (let s = 6; s < len - 4; s += 17) {
        for (const side of [-1, 1]) {
          const off = ROAD_W / 2 + 0.5; const x = ax + dx * s + dz * side * off, z = az + dz * s - dx * side * off;
          if (this.ground.classAt(x, z) !== S.WALK || this.nearTrack(x, z)) continue;
          if (this.blockers.some((b) => x > b.minX - 0.5 && x < b.maxX + 0.5 && z > b.minZ - 0.5 && z < b.maxZ + 0.5)) continue;
          // nothing in the buses' driveways in front of the depot nor at a bus stop (placements skipped, the random stream
          // drawn exactly as before so the rest of the town is unchanged)
          const sup = this.busYard(x, x, z, z, 7.5) || this.nearBusStop(x, z, 1.2);
          const face = Math.atan2(-dz * side, dx * side) - Math.PI / 2;
          if ((Math.floor(s / 17) + (side > 0 ? 1 : 0)) % 2 === 0) {
            if (sup) continue;
            this.k('street/light-curved', x, z, face + Math.PI, 9, { block: false });
            this.block(x - 0.2, x + 0.2, z - 0.2, z + 0.2);
            this.lamps.push(new THREE.Vector3(x - dz * side * 1.6, 0.17, z + dx * side * 1.6));
          } else if (road.name !== 'Higashi-dōri' && road.name !== 'Minami-dōri' && r() < 0.8) {
            const tx = x + dz * side * 1.3, tz = z - dx * side * 1.3;
            if (this.ground.classAt(tx, tz) === S.WALK) {
              const kind = ['tree_simple', 'tree_small', 'tree_thin'][Math.floor(r() * 3)];
              if (!sup && !this.nearBusStop(tx, tz, 2.6)) this.tree(tx, tz, kind, 4.2); // (no crown hanging into a bus shelter)
              else if (!this.nearTrack(tx, tz, 3.2 + 4.2 * 0.25, 5.5 + 4.2 * 0.25)) r(); // (the draw tree() would have made)
            }
          }
        }
      }
      // Japanese utility poles with sagging wires along residential & market roads
      if (['Kita-kōji', 'Nishi-dōri', 'Kawabe-dōri', 'Kōjō-dōri', 'Minami avenue', 'Arcade Street', 'Simulation Row', 'Writers Lane', 'Makers Row', 'Borrowed Books Lane', 'Library Lane', 'Frontier South', 'Frontier West'].includes(road.name)) {
        const poles = [];
        for (let s = 3; s < len; s += 21) {
          const off = ROAD_W / 2 + WALK_W - 0.4; const x = ax + dx * s + dz * off, z = az + dz * s - dx * off;
          if (this.ground.classAt(x, z) !== S.WALK || this.nearTrack(x, z, 4, 6.5) || this.blockers.some((b) => x > b.minX - 1.2 && x < b.maxX + 1.2 && z > b.minZ - 1.2 && z < b.maxZ + 1.2)) { poles.push(null); continue; }
          const p = A.utilityPole(poles.length % 3 === 1); this.put(p, x, z, Math.atan2(dx, dz) + Math.PI / 2, { block: false });
          this.block(x - 0.2, x + 0.2, z - 0.2, z + 0.2);
          poles.push(new THREE.Vector3(x, this.ground.heightAt(x, z), z));
        }
        const wires = new THREE.Group(); const wm = mat('#262626');
        for (let i = 1; i < poles.length; i++) {
          const a = poles[i - 1], b = poles[i]; if (!a || !b) continue;
          for (const k of [-0.8, 0, 0.8]) {
            const pts = []; for (let t = 0; t <= 10; t++) { const u = t / 10; pts.push(new THREE.Vector3(a.x + (b.x - a.x) * u + dx * 0 + dz * 0, a.y + 8.6 - Math.sin(u * Math.PI) * 0.6, a.z + (b.z - a.z) * u).add(new THREE.Vector3(dz * 0, 0, 0)).add(new THREE.Vector3(-dz * 0, 0, 0)).add(new THREE.Vector3(dx === 0 ? k : 0, 0, dz === 0 ? k : 0))); }
            const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.025, 3), wm); tube.castShadow = false; wires.add(tube);
          }
        }
        this.batch.addObject(wires, { shadow: false });
      }
    }
    // traffic lights at main junctions
    // (the old decorative Kenney traffic lights here are replaced by live signals: world/procedural/TrafficProps.js)
    // parked cars (none within a junction: the Kōjō-dōri one moved up the kerb, the one on the Minami avenue tram street removed)
    for (const [x, z, rot, key] of [[-88.5, -10, 0, 'van'], [-88.5, 12, Math.PI, 'sedan'], [83.5, -40, 0, 'truck'], [76.5, 8, Math.PI, 'suv'], [96, 84.5, Math.PI / 2, 'sedan']]) this.k(`vehicles/${key}`, x, z, rot, 1.8);
    // tram stop shelters
    for (const [line, tp, stops] of [[1, tramPath(), TRAM_STOPS], [3, tram3Path(), TRAM3_STOPS]]) for (const st of stops) {
      // slide the stop along the line until the shelter stands wholly on sidewalk (not across a side street)
      const s0 = tp.project(st.x, st.z); let p = tp.at(s0), ox = 0, oz = 0, x = 0, z = 0;
      for (const d of [0, 5, -5, 7, -7, 9, -9]) { // ≤ 9 m so the shelter still sits beside the stopped tram
        const q = tp.at(s0 + d), qx = -q.dz * (ROAD_W / 2 + 1.4), qz = q.dx * (ROAD_W / 2 + 1.4);
        const cx = q.x + qx, cz = q.z + qz;
        if ([-2.2, 0, 2.2].every((t) => this.ground.classAt(cx + q.dx * t, cz + q.dz * t) === S.WALK)) { p = q; ox = qx; oz = qz; x = cx; z = cz; break; }
        if (d === 0) { p = q; ox = qx; oz = qz; x = cx; z = cz; }
      }
      const sh = new THREE.Group();
      box(sh, 4, 0.12, 1.6, mat('#3f6b5a'), 0, 2.5, 0);
      for (const sx of [-1.8, 1.8]) box(sh, 0.1, 2.5, 0.1, '#3f6b5a', sx, 0, -0.7);
      box(sh, 3.6, 0.6, 0.06, glowMat('#ffffff', 1.0, { map: signTex(`${st.jp}  ${st.name}`, '#2f6b4f', '#f1e6c8', { vertical: false, w: 512, h: 80 }), base: '#fff', day: 0.6 }), 0, 2.0, -0.75);
      sh.position.set(x, 0.15, z); sh.rotation.y = Math.atan2(p.dx, p.dz) + Math.PI / 2; this.batch.addObject(sh);
      const bench = A.bench('#5d4a3a'); bench.position.set(x, 0.15, z); bench.rotation.y = sh.rotation.y; this.batch.addObject(bench);
      this.pois.tramStop.push({ id: st.id, name: st.name, line, pos: new THREE.Vector3(x - ox * 0.25, 0.15, z - oz * 0.25), s: s0 });
    }
  }

  // ---------------------------------------------------------------- outskirts: the island's coast
  outskirts() {
    const r = this.rand; this.farTrees = true;
    const free = (x, z, m) => [[0, 0], [m, 0], [-m, 0], [0, m], [0, -m]].every(([dx, dz]) => this.ground.classAt(x + dx, z + dz) === S.GRASS)
      && !this.blockers.some((b) => x > b.minX - m && x < b.maxX + m && z > b.minZ - m && z < b.maxZ + m);
    const inMtn = (x, z, k = 0.95) => Math.hypot(x - MOUNTAIN.x, (z - MOUNTAIN.z) * 0.8) < MOUNTAIN.r * k;
    this.cheapTrees = true;
    // pines on the western mountain (instanced, clear of cuttings, portals and roads)
    for (let i = 0, placed = 0; i < 5000 && placed < 520; i++) {
      const x = MOUNTAIN.x + (r() * 2 - 1) * MOUNTAIN.r, z = MOUNTAIN.z + (r() * 2 - 1) * MOUNTAIN.r / 0.8;
      if (!inMtn(x, z) || !free(x, z, 3.5)) continue;
      this.tree(x, z, ['tree_pineRoundA', 'tree_pineRoundC', 'tree_cone', 'tree_pineRoundB'][i % 4], 5.5 + r() * 3.5); placed++;
    }
    // dense conifers + a few rocks on the western mountain
    for (let i = 0; i < 900; i++) {
      const a = r() * Math.PI * 2, rr = Math.sqrt(r()) * MOUNTAIN.r * 0.95;
      const x = MOUNTAIN.x + Math.cos(a) * rr, z = MOUNTAIN.z + Math.sin(a) * rr / 0.8;
      if (!free(x, z, 4)) continue;
      if (i % 9 === 0) { this.k(`environment/rock_${['largeA', 'largeC', 'largeE'][i % 3]}`, x, z, r() * 6, 4 + r() * 3, { y: this.ground.heightAt(x, z) - 0.4, block: false }); continue; }
      this.tree(x, z, ['tree_pineRoundA', 'tree_pineRoundC', 'tree_cone', 'tree_pineRoundB', 'tree_tall'][i % 5], 5 + r() * 3);
    }
    this.coastline(free, inMtn);
    this.cheapTrees = false;
    for (let i = 0; i < 1100; i++) {
      const x = BOUNDS.minX + r() * (BOUNDS.maxX - BOUNDS.minX), z = BOUNDS.minZ + r() * (BOUNDS.maxZ - BOUNDS.minZ);
      if (this.ground.classAt(x, z) !== S.GRASS || this.blockers.some((b) => x > b.minX - 1 && x < b.maxX + 1 && z > b.minZ - 1 && z < b.maxZ + 1)) continue;
      this.k(`environment/${['grass', 'grass_large', 'plant_bushSmall', 'flower_yellowC', 'flower_purpleB', 'rock_smallE'][i % 6]}`, x, z, r() * 6, 3.5, { sway: BUSH_SWAY, block: false });
    }
  }

  /** Dune strip behind the beaches: pine groves, marram grass at the sand line, rocks on the headland. */
  coastline(free, inMtn) {
    const r = this.rand, P = PERIMETER;
    const nearRiver = (x, z, m) => Math.abs(z - riverZ(x)) < riverHalfWidth(x) + m;
    // the perimeter parameter is compressed on the inner side of the corners: thin samples to even density
    const thin = (t, off) => { const a = shorePoint(t, off), b = shorePoint(t + 1 / P, off); return r() > Math.hypot(b.x - a.x, b.z - a.z); };
    // pine groves (black pines, the classic Japanese coastal windbreak)
    for (let s = 0; s < P; s += 3.2) {
      const t = s / P, grove = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 23 + Math.sin(t * Math.PI * 2 * 7) * 2);
      if (grove < 0.32 || r() > 0.75) continue;
      const w = shorePoint(t), f = coastFrame(w.x, w.z), dune = f.dune, ww = f.w;
      const dT = 3.5 + r() * Math.max(1, dune - 6.5), p = shorePoint(t, -(ww - dT));
      if (thin(t, -(ww - dT))) continue;
      const x = p.x + (r() - 0.5) * 2, z = p.z + (r() - 0.5) * 2;
      if (rockiness(x, z) > 0.4 || inMtn(x, z, 1.05) || nearRiver(x, z, 5) || !free(x, z, 2.2)) continue;
      this.tree(x, z, ['tree_pineRoundA', 'tree_pineRoundB', 'tree_pineRoundC', 'tree_cone', 'tree_pineRoundA'][Math.floor(r() * 5)], 4.4 + r() * 2.8);
    }
    // marram grass & low scrub along the sand line, sparse tufts on the dry sand
    for (let s = 0; s < P; s += 1.6) {
      const t = s / P, w = shorePoint(t), f = coastFrame(w.x, w.z);
      const off = f.w - f.dune + (r() - 0.65) * 5, p = shorePoint(t, -off), x = p.x + (r() - 0.5) * 1.5, z = p.z + (r() - 0.5) * 1.5;
      if (thin(t, -off)) continue;
      if (rockiness(x, z) > 0.4 || nearRiver(x, z, 2) || coastDistance(x, z) < 6) continue;
      if (this.blockers.some((b) => x > b.minX - 1 && x < b.maxX + 1 && z > b.minZ - 1 && z < b.maxZ + 1)) continue;
      const kind = r() < 0.75 ? (r() < 0.5 ? 'grass_large' : 'grass') : 'plant_bushSmall';
      this.k(`environment/${kind}`, x, z, r() * 6, 3 + r() * 1.5, { sway: BUSH_SWAY, block: false });
    }
    // rocky headland: boulders along the cliff foot and out in the surf, scrub pines on top
    for (let s = 0; s < P; s += 2.2) {
      const t = s / P, w = shorePoint(t);
      if (rockiness(w.x, w.z) < 0.45) continue;
      const p = shorePoint(t, (r() - 0.35) * 8), x = p.x, z = p.z;
      const y = terrainHeight(x, z);
      this.k(`environment/rock_${['largeA', 'largeC', 'largeE', 'smallA', 'smallC'][Math.floor(r() * 5)]}`, x, z, r() * 6, 2.2 + r() * 3, { y: Math.max(y, -3) - 0.5, block: false });
      if (r() < 0.45) {
        const q = shorePoint(t, -(8 + r() * 14));
        if (free(q.x, q.z, 2) && terrainHeight(q.x, q.z) > 2) this.tree(q.x, q.z, ['tree_pineRoundA', 'tree_cone', 'tree_pineRoundC'][Math.floor(r() * 3)], 4 + r() * 2.5);
      }
    }
  }

  // ---------------------------------------------------------------- empty lawns inside the town get district-flavoured fillers
  occupied(x0, x1, z0, z1) {
    return this.blockers.some((b) => x1 > b.minX && x0 < b.maxX && z1 > b.minZ && z0 < b.maxZ)
      || this.inst.footprints.some(({ box: b }) => x1 > b.min.x && x0 < b.max.x && z1 > b.min.z && z0 < b.max.z);
  }
  /** Drop filler props (instanced placements) that landed in the bus depot's yard — its bays and lanes out. */
  clearBusYard() {
    for (const [k, mats] of this.inst.placements) {
      const keep = mats.filter((m) => { const x = m.elements[12], z = m.elements[14]; return !this.busYard(x, x, z, z, 0.5); });
      if (keep.length !== mats.length) this.inst.placements.set(k, keep);
    }
    this.inst.footprints = this.inst.footprints.filter((f) => !this.busYard(f.box.min.x, f.box.max.x, f.box.min.z, f.box.max.z, -0.5) || f.box.max.y - f.box.min.y > 8);
  }
  /** Within r m of a bus-stop shelter or pole sign? */
  nearBusStop(x, z, r) { return (this.pois.busStop || []).some((s) => Math.hypot(s.pos.x - x, s.pos.z - z) < r + 3); }
  /** The bus depot's yard (bays, fuel island, wash lane: the buses' way out to the street) gets no filler clutter. */
  busYard(x0, x1, z0, z1, pad = 1) {
    for (const f of this.facilities?.values?.() || []) {
      if (f.kind !== 'busDepot') continue;
      const p = f.plot || f.facility?.plot; if (!p) continue;
      const q = Math.abs(Math.sin(p.rot || 0)) > 0.5, hw = (q ? p.d : p.w) / 2 + pad, hd = (q ? p.w : p.d) / 2 + pad;
      if (x1 > p.x - hw && x0 < p.x + hw && z1 > p.z - hd && z0 < p.z + hd) return true;
    }
    return false;
  }
  districtAt(x, z) {
    for (const d of DISTRICTS) {
      if (d.circle) { if (Math.hypot(x - d.circle[0], z - d.circle[1]) < d.circle[2]) return d.id; }
      else if (x >= d.rect[0] && x <= d.rect[2] && z >= d.rect[1] && z <= d.rect[3]) return d.id;
    }
    return 'outskirts';
  }
  fillVoids() {
    const C = 13, h = C / 2, r = this.rand; const tally = {};
    const lawn = (x, z) => { for (let dx = -h; dx <= h; dx += h / 2) for (let dz = -h; dz <= h; dz += h / 2) { const c = this.ground.classAt(x + dx, z + dz); if ((c !== S.GRASS && c !== S.PARK) || Math.abs(terrainHeight(x + dx, z + dz)) > 0.25) return false; } return true; };
    for (let x = LAND.minX + 12; x <= LAND.maxX - 12; x += C) for (let z = LAND.minZ + 12; z <= LAND.maxZ - 12; z += C) {
      if (!lawn(x, z) || this.occupied(x - h - 1, x + h + 1, z - h - 1, z + h + 1)) continue;
      const d = this.districtAt(x, z); tally[d] = (tally[d] || 0) + 1;
      const rot = Math.floor(r() * 4) * Math.PI / 2, jx = (r() - 0.5) * 2, jz = (r() - 0.5) * 2;
      const tree = (dx, dz, k = 'tree_default', s = 4.4) => this.tree(x + dx, z + dz, k, s);
      switch (d) {
        case 'ai': // solar garden & a lone tree on the lab lawns
          this.k('industrial/solar-panel-landscape-group', x - 2 + jx, z + jz, rot, 5, { block: true, pad: 0.2 });
          tree(4, 4, 'tree_detailed', 4.2); this.bush(-4, 4.5, 'plant_bushDetailed', 3);
          break;
        case 'games': { // pocket plaza with a row of vending machines and a bench
          const pl = new THREE.Group(); box(pl, 9, 0.12, 6, mat('#d9cfbf'), 0, 0, 0, 0, { cast: false }); this.put(pl, x, z, rot, { y: 0, block: false });
          for (let i = 0; i < 3; i++) { const p = new THREE.Vector3(-1.2 + i * 1.15, 0, -2.3).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot); this.put(A.vending(vendingTex((i + Math.floor(x)) % 3)), x + p.x, z + p.z, rot, { y: 0.12 }); }
          const b = new THREE.Vector3(2.5, 0, 1.6).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot); this.put(A.bench(), x + b.x, z + b.z, rot + Math.PI, { y: 0.12, block: false });
          tree(-3.2, 2, 'tree_small', 4);
          break;
        }
        case 'sim': case 'logistics': case 'utilities': // little container & crate yard
          this.k(`industrial/shipping-container-${'abc'[Math.floor(r() * 3)]}`, x + jx, z - 1.5, rot, 6);
          this.k('factory/box-large', x + 3.5, z + 3, rot, 1.4); this.k('factory/box-small', x + 2, z + 4, rot + 0.4, 1.4);
          tree(-4, 4, 'tree_pineRoundB', 4.5);
          break;
        case 'forks': case 'library': // quiet bamboo reading garden with a stone lantern
          for (let i = 0; i < 9; i++) this.k(`environment/crops_bambooStage${i % 2 ? 'A' : 'B'}`, x - 4 + (i % 3) * 1.6 + r(), z - 4 + Math.floor(i / 3) * 1.5 + r(), r() * 6, 5.5, { sway: 0.05, block: false });
          this.put(A.toro(), x + 3, z + 2.5, 0, { block: false }); this.block(x + 2.6, x + 3.4, z + 2.1, z + 2.9);
          this.put(A.bench('#6a5440'), x + 3.2, z - 1, -Math.PI / 2, { block: false });
          break;
        case 'writing': case 'ressouth': case 'resnorth': case 'shrine': // neighbourhood allotment
          this.put(A.vegPlot(8.5, 7, Math.floor(x + z)), x + jx, z + jz, rot, { y: 0 });
          tree(4.8, -4.8, 'tree_oak', 4);
          break;
        case 'makers': // timber yard
          this.put(A.farmShed(Math.floor(x)), x - 1.5, z, rot, { y: 0 });
          this.k('environment/log_stack', x + 3.5, z + 3, rot, 4, { block: true });
          this.k('factory/box-large', x + 3.8, z - 3, rot, 1.4);
          tree(-4.5, 4.5, 'tree_fat', 4);
          break;
        default: // pocket park
          tree(jx - 2, jz - 1, ['tree_oak', 'tree_default', 'tree_detailed'][Math.floor(r() * 3)], 4.8);
          tree(3.5, 3, 'tree_small', 3.8);
          this.bush(3, -3, 'plant_bushLarge', 3.2); this.bush(-4, 3.5, 'plant_bush', 3);
          this.put(A.bench(), x + 0.5, z + 3.4, Math.PI, { block: false });
      }
    }
    console.info('[world] void fillers', JSON.stringify(tally));
  }

  /** Per-frame animation of world parts (clock hands, crossings…). */
  update(t, dt, hour, trains) {
    if (this.clockHands) {
      const hA = ((hour % 12) / 12) * Math.PI * 2, mA = ((hour % 1)) * Math.PI * 2;
      this.clockHands.forEach((h, i) => { h.rotation.z = -(i % 2 === 0 ? hA : mA); });
    }
    // level crossings: warn (bells + alternating lamps) when a train on that line approaches or occupies it,
    // lower the arms after a short warning, raise them once the last car has cleared
    for (const c of this.crossings || []) {
      c.trainD ??= [];
      let want = false;
      trains.forEach((tr, i) => {
        if (c.path && tr.path && tr.path !== c.path) return;
        const d = tr.distanceTo(c.x, c.z), prev = c.trainD[i] ?? d; c.trainD[i] = d;
        if (d < 13 || (d < 64 && d < prev - 1e-5)) want = true;
      });
      c.hold = want ? 1.2 : Math.max(0, (c.hold || 0) - dt);
      c.want = c.hold > 0;
      c.warn = c.want ? (c.warn || 0) + dt : 0;
      const down = c.want && c.warn > 1.6;
      c.closed = down ? Math.min(1, c.closed + dt / 3.2) : Math.max(0, c.closed - dt / 2.6);
      c.active = c.want;
      const lit = c.want || c.closed > 0.02, blink = Math.floor(t * 2.6) % 2;
      if (c.lights) { c.lights[0].emissiveIntensity = lit ? (blink ? 5 : 0.08) : 0; c.lights[1].emissiveIntensity = lit ? (blink ? 0.08 : 5) : 0; }
    }
    this.crossingArms?.update();
  }
}

function distSeg(px, pz, r) {
  const [ax, az] = r.a, [bx, bz] = r.b; const dx = bx - ax, dz = bz - az; const l2 = dx * dx + dz * dz;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
function segIntersect(r, o) {
  const [x1, z1] = r.a, [x2, z2] = r.b, [x3, z3] = o.a, [x4, z4] = o.b;
  const d = (x1 - x2) * (z3 - z4) - (z1 - z2) * (x3 - x4); if (Math.abs(d) < 1e-6) return null;
  const t = ((x1 - x3) * (z3 - z4) - (z1 - z3) * (x3 - x4)) / d, u = -((x1 - x2) * (z1 - z3) - (z1 - z2) * (x1 - x3)) / d;
  const e = 0.02; if (t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
  return [x1 + t * (x2 - x1), z1 + t * (z2 - z1)];
}

function hashStr(t) { let h = 2166136261; for (const c of t) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
