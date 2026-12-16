import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchMaterial } from '../renderer/shaderPatch.js';
import { nightMaterials } from '../renderer/materials.js';

// Turns each Kenney GLB into one merged geometry (they all use a single kit material) and draws every
// placement with one InstancedMesh. Also derives a night window-glow mask from the kit colormap.
const maskCache = new Map();

function windowMask(map) {
  if (!map?.image) return null;
  if (maskCache.has(map.image)) return maskCache.get(map.image);
  const img = map.image; const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height); const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i], gg = p[i + 1], b = p[i + 2];
    // pale blue glass swatch. (Tried the kits' blue-grey swatches too: they are shared with trims/roof edges and
    // glow as stripes, so Kenney houses keep glass-only lighting.)
    const glass = b > 190 && r > 150 && b - r > 18 && gg > 170 && b > gg - 4;
    p[i] = glass ? 255 : 0; p[i + 1] = glass ? 200 : 0; p[i + 2] = glass ? 130 : 0; p[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.flipY = map.flipY;
  t.magFilter = map.magFilter; t.minFilter = map.minFilter;
  maskCache.set(map.image, t);
  return t;
}

// Art-directed palette for Kenney's flat-colour materials (keyed by material name)
const PALETTE = {
  leafsGreen: '#4f8a3e', leafsDark: '#3a6838', leafsFall: '#d4843a', leafs: '#4f8a3e', grass: '#6c9e45', woodBark: '#6e4a33',
  wood: '#8a6446', dirt: '#8b6b4b', stone: '#a6a39a', stoneDark: '#7f7c75', flowerRed: '#d8453a', flowerPurple: '#8e5fc4', flowerYellow: '#f0c03a',
  lily: '#4f9a52', water: '#4f8fa0', woodDark: '#5a3e2c', woodBarkDark: '#553a2a', woodBirch: '#e8e0d0', woodInner: '#d8c09a',
  colorPurple: '#9466c9', colorRed: '#d8453a', colorYellow: '#f0c03a', colorWhite: '#f4f1ea',
};
const stdCache = new Map();
function toStandard(src) {
  const key = src.uuid;
  if (stdCache.has(key)) return stdCache.get(key).clone();
  const m = new THREE.MeshStandardMaterial({ map: src.map || null, roughness: 0.8, metalness: 0, side: src.side });
  m.name = src.name;
  const named = Object.keys(PALETTE).find((n) => (src.name || '').toLowerCase() === n.toLowerCase());
  if (named) m.color.set(PALETTE[named]);
  else if (src.color) m.color.copy(src.color);
  // (vertexColors is decided per template from the merged geometry — a missing colour attribute renders black)
  if (src.transparent || src.alphaTest > 0 || (src.map && /leaf|leaves|bush|flower/i.test(src.name + (src.map.name || '')))) { m.alphaTest = 0.45; m.transparent = false; m.side = THREE.DoubleSide; }
  if (src.normalMap) m.normalMap = src.normalMap;
  stdCache.set(key, m);
  return m.clone();
}

export class Instancer {
  constructor(assets) {
    this.assets = assets;
    this.templates = new Map(); // key -> { geometry, material, litMaterial, size }
    this.placements = new Map(); // key|lit -> matrices[]
    this.footprints = [];
  }

  template(key, { sway = 0, windows = false, wet = false } = {}) {
    if (this.templates.has(key)) return this.templates.get(key);
    const gltf = this.assets.model(key);
    if (!gltf) return null;
    const byMat = new Map();
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
      for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const k = o.material.name || o.material.uuid;
      if (!byMat.has(k)) byMat.set(k, { src: o.material, geos: [] });
      byMat.get(k).geos.push(g.index ? g.toNonIndexed() : g);
    });
    const parts = [];
    const box3 = new THREE.Box3();
    for (const { src, geos } of byMat.values()) {
      const geometry = mergeGeometries(geos, false);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere(); box3.union(geometry.boundingBox);
      const m = toStandard(src);
      if (src.vertexColors && geos.every((gg) => gg.attributes.color)) m.vertexColors = true;
      const isFoliage = /leaf|leafs|grass|flower|bamboo|lily/i.test(src.name || '');
      patchMaterial(m, { sway: isFoliage || !src.name ? sway : sway * 0.25, wet });
      let litMaterial = null;
      if (windows && m.map) {
        const mask = windowMask(m.map);
        if (mask) {
          litMaterial = m.clone(); patchMaterial(litMaterial, { wet });
          litMaterial.emissive = new THREE.Color('#ffc47a'); litMaterial.emissiveMap = mask; litMaterial.emissiveIntensity = 0;
          litMaterial.userData.nightIntensity = 1.5; litMaterial.userData.dayIntensity = 0;
          nightMaterials.add(litMaterial);
        }
      }
      parts.push({ geometry, material: m, litMaterial });
    }
    const size = new THREE.Vector3(); box3.getSize(size);
    const t = { parts, size, box: box3, hasLit: parts.some((p) => p.litMaterial) };
    this.templates.set(key, t);
    return t;
  }

  /** Place a model. Returns the world-space AABB (for collision / nav blocking). */
  place(key, x, y, z, rotY = 0, scale = 1, opts = {}) {
    const t = this.template(key, opts);
    if (!t) return null;
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : scale;
    // seat the model's lowest vertex on the given ground height (some kits model a basement / float their base)
    if (!opts.raw && Math.abs(t.box.min.y) > 1e-3 && !/tree|bush|hedge|grass|flower|plant|rock|lily|bamboo|stump/.test(key)) y -= t.box.min.y * s.y;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), s);
    const lit = t.hasLit && (opts.lit ?? Math.random() < 0.72);
    const k = key + (lit ? '|lit' : '');
    if (!this.placements.has(k)) this.placements.set(k, []);
    this.placements.get(k).push(m);
    const box = t.box.clone().applyMatrix4(m);
    if (opts.block !== false) this.footprints.push({ box, key, pad: opts.pad ?? 0.3 });
    return box;
  }

  /**
   * One InstancedMesh per (model, part, 96 m tile) so frustum culling can reject off-screen tiles; tiny props
   * (< 1.2 m tall once scaled) skip shadow casting.
   */
  build(parent) {
    let draws = 0, count = 0; const TILE = 96, p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    for (const [k, mats] of this.placements) {
      const [key, lit] = k.split('|');
      const t = this.templates.get(key);
      const tiles = new Map();
      for (const m of mats) { p.setFromMatrixPosition(m); const tk = `${Math.floor(p.x / TILE)},${Math.floor(p.z / TILE)}`; if (!tiles.has(tk)) tiles.set(tk, []); tiles.get(tk).push(m); }
      for (const list of tiles.values()) {
        let tall = 0; for (const m of list) { m.decompose(p, q, sc); tall = Math.max(tall, t.size.y * sc.y); }
        for (const part of t.parts) {
          const im = new THREE.InstancedMesh(part.geometry, lit && part.litMaterial ? part.litMaterial : part.material, list.length);
          list.forEach((m, i) => im.setMatrixAt(i, m));
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = tall > 1.2; im.receiveShadow = true;
          im.computeBoundingSphere();
          im.name = key;
          parent.add(im); draws++;
        }
      }
      count += mats.length;
    }
    return { draws, count };
  }
}
