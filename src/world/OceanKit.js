// =====================================================================================================
// OceanKit.js — shared plumbing for everland's coast life (Beach.js, Marine.js, SeaLife.js).
//
//  • OCEAN_MODELS / loadOcean(assets)   the ocean & beach GLBs (public/assets/models/ocean) + their
//                                       manifest (OCEAN_ASSETS.json → suggestedScale, always applied)
//  • kit.part(key, opts)                a model (or one named node of a "row of pieces" set) baked into
//                                       world-ready geometry: suggestedScale, recentred, seated on y = 0
//  • PropBatch                          merged static props drawn as tiled InstancedMeshes (few draws)
//  • kit.mesh(part) / kit.skinned(key)  live meshes for moving things (shared geometry & materials)
//  • underwater(material)               depth tint + caustics so things below SEA_LEVEL read as seen
//                                       through clear water (drawn after the ocean, never hidden by it)
//  • waveY / waveSlope                  the ocean shader's Gerstner swell, evaluated on the CPU
//  • FxPool                             cheap instanced foam / splash / spray quads (flat or billboard)
// =====================================================================================================
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchMaterial, G } from '../renderer/shaderPatch.js';
import { waterUniforms } from './Water.js';
import { SEA_LEVEL, waterDepth } from './Coast.js';

const O = (p) => [`ocean/${p}`, `models/ocean/${p}.glb`];
export const OCEAN_MODELS = [
  // ships & boats (Kenney Watercraft Kit, Quaternius, Alex Safayan CC-BY)
  'ships/kenney_ship-cargo-a', 'ships/kenney_ship-ocean-liner-small', 'ships/container_ship',
  'boats/kenney_boat-fishing-small', 'boats/kenney_boat-sail-a', 'boats/kenney_boat-sail-b', 'boats/kenney_boat-speed-a',
  'boats/kenney_boat-speed-e', 'boats/kenney_boat-speed-j', 'boats/kenney_boat-tow-a',
  'boats/kenney_boat-row-small', 'boats/kenney_boat-row-large', 'boats/kenney_buoy', 'boats/kenney_buoy-flag',
  'boats/sailboat_wooden', 'boats/kayak', 'boats/inflatable_lifeboat', 'ships/yacht',
  // marine life (Quaternius & others, see ATTRIBUTIONS.md)
  'marine/whale_humpback', 'marine/dolphin', 'marine/manta_ray', 'marine/fish_blue_tang', 'marine/fish_yellow_tang',
  'marine/fish_clownfish', 'marine/fish_silver', 'marine/fish_butterfly', 'marine/jellyfish_orange',
  'marine/sea_turtle', 'marine/crab', 'marine/seagull_flying', 'marine/seagull_standing', 'marine/starfish',
  // reef
  'reef/coral_reef_set1', 'reef/coral_reef_set2', 'reef/coral_reef_set3', 'reef/coral_reef_set4', 'reef/coral_reef_set5',
  'reef/coral_branch_red', 'reef/coral_anemone_purple', 'reef/seaweed_leafy', 'reef/kelp', 'reef/sea_rocks_set',
  'reef/sea_rock_cluster',
  // beach
  'beach/umbrella_red', 'beach/umbrella_blue', 'beach/umbrella_lightblue', 'beach/lounger_teal',
  'beach/beach_ball', 'beach/lifeguard_tower', 'beach/dock_long', 'beach/dock_wide', 'beach/shack',
  'beach/kiosk_market_stand', 'beach/beach_hut_striped', 'beach/sand_castle', 'beach/surfboard',
  'beach/palm_tree_b', 'beach/palm_trees_set', 'beach/parasail_canopy', 'beach/life_ring', 'beach/kenney_palm-bend',
  'beach/kenney_palm-detailed-straight', 'beach/kenney_palm-detailed-bend', 'beach/kenney_structure-platform-dock',
  'beach/kenney_structure-platform-dock-small', 'beach/kenney_barrel', 'beach/kenney_crate',
].map(O);

let MANIFEST = new Map();
export async function loadOcean(assets) {
  try {
    const j = await fetch(assets.url('models/ocean/OCEAN_ASSETS.json')).then((r) => r.json());
    MANIFEST = new Map(j.models.map((m) => [m.path.replace(/^assets\/models\/ocean\//, '').replace(/\.glb$/, ''), m]));
  } catch (e) { console.warn('[ocean] manifest failed', e); }
  await assets.loadModels(OCEAN_MODELS);
}
export const suggestedScale = (key) => MANIFEST.get(key)?.suggestedScale ?? 1;

// ---------------------------------------------------------------- waves (mirror of Water.js buildOcean vertex shader)
const WAVES = [[0.8, 0.6, 34, 0.16, 0.55], [-0.32, 0.947, 21, 0.09, 0.6], [0.95, -0.31, 13, 0.045, 0.7]]
  .map(([dx, dz, len, amp, spd]) => { const k = (Math.PI * 2) / len; return { dx, dz, k, amp, w: Math.sqrt(9.8 * k) * spd }; });
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Swell amplitude factor at (x,z) (0 on the beach, 1 offshore). Pass depth when you already know it. */
export function waveAmp(x, z, depth = waterDepth(x, z)) { return sstep(0.4, 5, depth) * (1 - sstep(430, 520, Math.max(Math.abs(x), Math.abs(z)))); }
/** Height of the ocean surface above SEA_LEVEL at time t (= G.uTime). */
export function waveY(x, z, t = G.uTime.value, amp = waveAmp(x, z)) {
  let y = 0; for (const W of WAVES) y += W.amp * Math.cos((x * W.dx + z * W.dz) * W.k - W.w * t); return y * amp;
}
/** Surface slope (dy/dx, dy/dz) → boats pitch & roll with the swell. */
export function waveSlope(x, z, t = G.uTime.value, amp = waveAmp(x, z), out = { x: 0, z: 0 }) {
  out.x = 0; out.z = 0;
  for (const W of WAVES) { const s = -W.amp * W.k * Math.sin((x * W.dx + z * W.dz) * W.k - W.w * t) * amp; out.x += s * W.dx; out.z += s * W.dz; }
  return out;
}

// ---------------------------------------------------------------- materials
const matCache = new Map();
function convert(src, opts = {}) {
  const key = src.uuid + (opts.uw ? '|uw' : '');
  if (matCache.has(key)) return matCache.get(key);
  let m;
  if (src.isMeshStandardMaterial && !src.transparent) m = src.clone();
  else m = new THREE.MeshStandardMaterial({ map: src.map || null, color: src.color ? src.color.clone() : new THREE.Color(1, 1, 1) });
  m.roughness = Math.max(0.55, m.roughness ?? 0.8); m.metalness = Math.min(0.15, m.metalness ?? 0);
  m.envMapIntensity = 0.8;
  if (src.transparent || src.alphaTest > 0 || src.alphaMode === 'BLEND' || /leaf|leaves/i.test(src.name)) { m.transparent = false; m.alphaTest = 0.45; m.side = THREE.DoubleSide; m.opacity = 1; }
  m.name = src.name;
  if (opts.uw) underwater(m, { minAlpha: 0.45, k: 1.15 }); else patchMaterial(m);
  matCache.set(key, m);
  return m;
}

/** Turns a lit material into one that reads as seen through the water column (depth tint, caustics, see-through). */
export function underwater(m, { minAlpha = 0.5, k = 1 } = {}) {
  if (m.userData.uw) return m;
  m.userData.uw = true; m.transparent = true; m.depthWrite = true;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    prev?.call(m, sh, r);
    Object.assign(sh.uniforms, { uSeaShallow: waterUniforms.uSeaShallow, uSeaDeep: waterUniforms.uSeaDeep, uCaustic: waterUniforms.uCaustic, uNightGlow: waterUniforms.uNightGlow, uUwTime: G.uTime, uUwGlow: m.userData.uwGlow || { value: 0 } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vUwPos;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 uwW = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            uwW = instanceMatrix * uwW;
          #endif
          vUwPos = (modelMatrix * uwW).xyz; }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vUwPos; uniform vec3 uSeaShallow, uSeaDeep; uniform sampler2D uCaustic; uniform float uNightGlow, uUwTime, uUwGlow;`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        { float d = max(0.0, ${SEA_LEVEL.toFixed(2)} + 0.06 - vUwPos.y);
          vec3 T = exp(-d * vec3(0.95, 0.52, 0.42) * ${k.toFixed(2)});
          vec3 wc = mix(uSeaShallow, uSeaDeep, 1.0 - exp(-d / 2.1));
          float ca = texture2D(uCaustic, vUwPos.xz * 0.3 + vec2(0.035, 0.024) * uUwTime).r;
          vec3 lit = gl_FragColor.rgb * (1.0 + ca * 0.9 * smoothstep(0.0, 0.3, d) * exp(-d * 0.35) * (1.0 - uNightGlow));
          gl_FragColor.rgb = lit * T + wc * (1.0 - T) + vec3(0.35, 0.75, 1.0) * uUwGlow * uNightGlow;
          gl_FragColor.a *= mix(1.0, ${minAlpha.toFixed(2)}, smoothstep(0.02, 2.2, d)); }`);
  };
  const ck = m.customProgramCacheKey?.bind(m);
  m.customProgramCacheKey = () => (ck ? ck() : '') + `|uw${minAlpha}${k}`;
  return m;
}

// ---------------------------------------------------------------- templates
const _m = new THREE.Matrix4(), _box = new THREE.Box3();
export class OceanKit {
  constructor(assets) { this.assets = assets; this.cache = new Map(); }

  /**
   * World-ready template of a model or of one node of a set. opts:
   *  node       name of the sub-mesh to keep (sets that are rows of pieces)
   *  scale      multiplier on top of suggestedScale
   *  seat       'base' (default, lowest vertex on y=0) | 'keep' (keep model origin height) | 'centre'
   *  centre     recentre XZ on the bounding box (default true)
   *  uw         underwater shading
   */
  part(key, opts = {}) {
    const id = key + JSON.stringify(opts);
    if (this.cache.has(id)) return this.cache.get(id);
    const gltf = this.assets.model(`ocean/${key}`);
    if (!gltf) { console.warn('[ocean] missing model', key); this.cache.set(id, null); return null; }
    const s = suggestedScale(key) * (opts.scale ?? 1);
    gltf.scene.updateMatrixWorld(true);
    const byMat = new Map();
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (opts.node && !(o.name === opts.node || o.parent?.name === opts.node)) return;
      const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
      for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(n)) g.deleteAttribute(n);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      if (!g.attributes.normal) g.computeVertexNormals();
      const mk = o.material.uuid;
      if (!byMat.has(mk)) byMat.set(mk, { src: o.material, geos: [] });
      byMat.get(mk).geos.push(g.index ? g.toNonIndexed() : g);
    });
    const parts = [];
    _box.makeEmpty();
    for (const { src, geos } of byMat.values()) {
      const hasCol = geos.every((q) => q.attributes.color);
      if (!hasCol) for (const q of geos) q.deleteAttribute('color');
      const geometry = mergeGeometries(geos, false); if (!geometry) continue;
      geometry.scale(s, s, s); geometry.computeBoundingBox(); _box.union(geometry.boundingBox);
      const material = convert(src, opts); if (hasCol && src.vertexColors) material.vertexColors = true;
      parts.push({ geometry, material });
    }
    const c = _box.getCenter(new THREE.Vector3());
    const dx = opts.centre === false ? 0 : -c.x, dz = opts.centre === false ? 0 : -c.z;
    const dy = opts.seat === 'keep' ? 0 : opts.seat === 'centre' ? -c.y : -_box.min.y;
    for (const p of parts) { p.geometry.translate(dx, dy, dz); p.geometry.computeBoundingSphere(); p.geometry.computeBoundingBox(); }
    _box.translate(new THREE.Vector3(dx, dy, dz));
    const t = { key, parts, box: _box.clone(), size: _box.getSize(new THREE.Vector3()) };
    this.cache.set(id, t);
    return t;
  }

  /** Node names of a set's pieces (for splitting rows of corals / rocks / palms). */
  nodes(key, re) { const out = []; this.assets.model(`ocean/${key}`)?.scene.traverse((o) => { if (o.isMesh && (!re || re.test(o.name))) out.push(o.name); }); return out; }

  /** Live mesh group of a template (shares geometry & materials). */
  mesh(t, { cast = true } = {}) {
    const g = new THREE.Group();
    for (const p of t?.parts || []) { const m = new THREE.Mesh(p.geometry, p.material); m.castShadow = cast; m.receiveShadow = true; g.add(m); }
    return g;
  }

  /** Skinned, animated clone: { root, mixer, actions, clip(name) } — root is scaled by suggestedScale. */
  skinned(key, { scale = 1, uw = false, glow = null } = {}) {
    const gltf = this.assets.model(`ocean/${key}`); if (!gltf) return null;
    const inner = SkeletonUtils.clone(gltf.scene);
    inner.scale.multiplyScalar(suggestedScale(key) * scale);
    inner.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false; o.castShadow = !uw; o.receiveShadow = true;
      const mk = o.material.uuid + (uw ? 'uw' : '') + 'sk';
      if (!matCache.has(mk)) { const m = new THREE.MeshStandardMaterial({ map: o.material.map || null, color: o.material.color?.clone() || new THREE.Color(1, 1, 1), roughness: 0.6, metalness: 0 }); if (glow) m.userData.uwGlow = glow; if (uw) underwater(m, { minAlpha: 0.62 }); else patchMaterial(m); matCache.set(mk, m); }
      o.material = matCache.get(mk);
    });
    const root = new THREE.Group(); root.add(inner);
    const mixer = new THREE.AnimationMixer(inner);
    const clips = new Map(gltf.animations.map((c) => [c.name, c]));
    return { root, inner, mixer, clips, play(name, ts = 1) { const c = clips.get(name) || gltf.animations[0]; if (!c) return null; const a = mixer.clipAction(c); a.timeScale = ts; a.play(); return a; } };
  }

  /** Bind-pose geometry of a skinned model (for vertex-shader animated instancing, e.g. fish schools). */
  bindPose(key, { scale = 1 } = {}) { return this.part(key, { scale, seat: 'centre', uw: true }); }
}

// ---------------------------------------------------------------- static instanced batch
/** Collects placements of templates and draws them as one InstancedMesh per (template part, 80 m tile). */
export class PropBatch {
  constructor() { this.list = new Map(); this.footprints = []; }
  add(t, x, y, z, rotY = 0, scale = 1, { tilt = null, block = false, pad = 0.2 } = {}) {
    if (!t) return null;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    if (tilt) q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt[0], 0, tilt[1])));
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : scale;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, s);
    if (!this.list.has(t)) this.list.set(t, []);
    this.list.get(t).push(m);
    const box = t.box.clone().applyMatrix4(m);
    if (block) this.footprints.push({ box, pad });
    return box;
  }
  build(parent, { tile = 80, shadowMin = 1.0 } = {}) {
    let draws = 0, count = 0; const p = new THREE.Vector3();
    for (const [t, mats] of this.list) {
      const tiles = new Map();
      for (const m of mats) { p.setFromMatrixPosition(m); const k = `${Math.floor(p.x / tile)},${Math.floor(p.z / tile)}`; if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(m); }
      for (const l of tiles.values()) for (const part of t.parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, l.length);
        l.forEach((m, i) => im.setMatrixAt(i, m));
        im.castShadow = !part.material.userData.uw && t.size.y > shadowMin; im.receiveShadow = true;
        if (part.material.userData.uw) im.renderOrder = 3;
        im.computeBoundingSphere(); im.name = 'coast:' + t.key; parent.add(im); draws++;
      }
      count += mats.length;
    }
    return { draws, count };
  }
}

// ---------------------------------------------------------------- foam / spray particles
function foamTexture() {
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  const img = g.createImageData(S, S); let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const blobs = Array.from({ length: 26 }, () => [S / 2 + (rnd() - 0.5) * S * 0.6, S / 2 + (rnd() - 0.5) * S * 0.6, 6 + rnd() * 16]);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const r = Math.hypot(i - S / 2, j - S / 2) / (S / 2);
    let v = 0; for (let q = 0; q < blobs.length; q++) { const b = blobs[q]; v = Math.max(v, 1 - Math.hypot(i - b[0], j - b[1]) / b[2]); } // (indexed: no iterator per pixel × blob)
    const a = Math.max(0, Math.min(1, v * 1.6 - 0.15)) * Math.max(0, 1 - r * r) ;
    const k = (j * S + i) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = 255; img.data[k + 3] = a * 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function ringTexture() {
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const r = Math.hypot(i - S / 2, j - S / 2) / (S / 2), n = 0.6 + 0.4 * Math.sin(Math.atan2(j - S / 2, i - S / 2) * 9) * Math.sin(Math.atan2(j - S / 2, i - S / 2) * 4 + 1);
    const a = Math.max(0, 1 - Math.abs(r - 0.82) / 0.12) * n;
    const k = (j * S + i) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = 255; img.data[k + 3] = Math.min(1, a) * 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
let _foamTex, _ringTex;

/**
 * A pool of short-lived quads. mode 'flat' lies on the water (foam, wakes, rings), 'billboard' faces the
 * camera (spray, spouts, splashes). spawn(x,y,z, {vx,vy,vz, life, s0, s1, a, grav, rot, ride}) — ride: follow the swell.
 */
export class FxPool {
  constructor(scene, { max = 600, mode = 'flat', tex = 'foam', color = '#ffffff', opacity = 0.85, order = 2 } = {}) {
    this.mode = mode; this.max = max; this.n = 0;
    const geo = new THREE.PlaneGeometry(1, 1); if (mode === 'flat') geo.rotateX(-Math.PI / 2);
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(max), 1); this.fade.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFade', this.fade);
    const map = tex === 'ring' ? (_ringTex ??= ringTexture()) : (_foamTex ??= foamTexture());
    const m = new THREE.MeshBasicMaterial({ map, color, transparent: true, depthWrite: false, opacity, fog: true });
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aFade; varying float vFade;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFade = aFade;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vFade;').replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vFade;');
    };
    m.customProgramCacheKey = () => 'fxpool';
    this.mesh = new THREE.InstancedMesh(geo, m, max); this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.renderOrder = order;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.p = []; scene.add(this.mesh);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._s = new THREE.Vector3();
  }
  spawn(x, y, z, o = {}) {
    if (this.p.length >= this.max) this.p.shift();
    this.p.push({ x, y, z, vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0, age: 0, life: o.life || 3, s0: o.s0 ?? 1, s1: o.s1 ?? 3, a: o.a ?? 1, grav: o.grav || 0, rot: o.rot ?? Math.random() * 6.283, ride: !!o.ride, drag: o.drag ?? 0.6 });
  }
  update(dt, camera) {
    const P = this.p; let w = 0;
    const t = G.uTime.value;
    if (this.mode === 'billboard' && camera) this._q.copy(camera.quaternion);
    for (let i = 0; i < P.length; i++) {
      const q = P[i]; q.age += dt; if (q.age >= q.life) continue;
      const k = Math.exp(-q.drag * dt); q.vx *= k; q.vz *= k; q.vy -= q.grav * dt;
      q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
      const u = q.age / q.life, s = q.s0 + (q.s1 - q.s0) * (1 - (1 - u) * (1 - u));
      const y = q.ride ? SEA_LEVEL + waveY(q.x, q.z, t) + 0.04 : q.y;
      if (this.mode === 'flat') this._q.setFromAxisAngle(this._v.set(0, 1, 0), q.rot + u * 0.4);
      this._m.compose(this._v.set(q.x, y, q.z), this._q, this._s.set(s, s, s));
      this.mesh.setMatrixAt(w, this._m);
      this.fade.array[w] = q.a * Math.min(1, u * 8) * (1 - u) * (1 - u * 0.3);
      P[w++] = q;
    }
    P.length = w; this.mesh.count = w;
    if (w) { this.mesh.instanceMatrix.needsUpdate = true; this.fade.needsUpdate = true; }
  }
}

export const ocean = { kit: null }; // set by Game (shared OceanKit instance)

/** A citizen-looking extra (lifeguard, vendor, rider…) cloned from CharacterViews' templates; not a simulated agent. */
export function characterClone(views, model = 'character-male-a', scale = 2.3) {
  const t = views?.templates.get(model) || views?.templates.values().next().value; if (!t) return null;
  const root = SkeletonUtils.clone(t.scene); root.scale.setScalar(scale);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
  const mixer = new THREE.AnimationMixer(root); let cur = null;
  return {
    root, mixer,
    play(name, { fade = 0.3, ts = 1 } = {}) {
      if (cur?.name === name) return; const c = t.clips.get(name) || t.clips.get('idle'); if (!c) return;
      const a = mixer.clipAction(c); a.reset(); a.timeScale = ts; a.play(); if (cur) cur.a.crossFadeTo(a, fade, false); cur = { name, a };
    },
  };
}
