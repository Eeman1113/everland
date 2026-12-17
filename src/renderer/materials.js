import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchMaterial } from './shaderPatch.js';

// ---------- shared material cache ----------
const cache = new Map();
/** Cached MeshStandardMaterial keyed by colour + options. */
export function mat(color, o = {}) {
  const key = color + JSON.stringify(o);
  if (cache.has(key)) return cache.get(key);
  const { sway, wet, ...params } = o;
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.82, metalness: 0, ...params });
  patchMaterial(m, { sway, wet });
  // flat-coloured materials can share one vertex-coloured material per option set inside the StaticBatch
  if (!params.map && !params.transparent && !params.emissive && !params.vertexColors && !params.normalMap && !params.alphaTest) m.userData.plainKey = JSON.stringify(o);
  cache.set(key, m);
  return m;
}
const vcShared = new Map();
/** The shared vertex-colour twin of a plain mat() material (see StaticBatch). */
function vertexColorTwin(m) {
  const k = m.userData.plainKey;
  if (!vcShared.has(k)) vcShared.set(k, mat('#ffffff', { ...JSON.parse(k), vertexColors: true }));
  return vcShared.get(k);
}

// Lights that respond to night (emissive intensity driven by DayNight)
export const nightMaterials = new Set();
export function glowMat(color, intensity = 1.6, o = {}) {
  const m = new THREE.MeshStandardMaterial({ color: o.base || '#2a2a2a', emissive: color, emissiveIntensity: 0, roughness: 0.6, ...o.params });
  if (o.map) { m.map = o.map; m.emissiveMap = o.map; }
  m.userData.nightIntensity = intensity;
  m.userData.dayIntensity = o.day ?? 0;
  nightMaterials.add(m);
  patchMaterial(m);
  return m;
}

// ---------- canvas textures ----------
export function canvasTex(w, h, draw, { srgb = true, repeat } = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return t;
}

export const JP_FONT = '"Hiragino Mincho ProN", "Yu Mincho", "Shippori Mincho", "Noto Serif JP", serif';
export const JP_SANS = '"Hiragino Kaku Gothic ProN", "Zen Kaku Gothic New", "Noto Sans JP", "Yu Gothic", sans-serif';

let _tiles;
/** Kawara roof tiles: rows of rounded tile ridges. */
export function roofTileTex() {
  if (_tiles) return _tiles;
  _tiles = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#3d4552'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 16) {
      const grd = g.createLinearGradient(x, 0, x + 16, 0);
      grd.addColorStop(0, '#2c323c'); grd.addColorStop(0.5, '#59626f'); grd.addColorStop(1, '#2c323c');
      g.fillStyle = grd; g.fillRect(x, 0, 16, h);
    }
    for (let y = 0; y < h; y += 32) { g.fillStyle = 'rgba(15,18,24,0.55)'; g.fillRect(0, y, w, 3); }
  }, { repeat: true });
  return _tiles;
}

let _plank;
export function woodSidingTex() {
  if (_plank) return _plank;
  _plank = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#5a3d2b'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) {
      g.fillStyle = `hsl(24, 32%, ${20 + Math.random() * 8}%)`; g.fillRect(0, y, w, 15);
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y + 15, w, 1);
    }
  }, { repeat: true });
  return _plank;
}

/** Vertical shop signboard (kanban) with Japanese text. */
export function signTex(text, bg = '#7a2a2a', fg = '#fff6e5', { vertical = true, w = 128, h = 512, sub } = {}) {
  return canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.strokeStyle = fg; g.lineWidth = 6; g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (vertical) {
      const chars = [...text]; const size = Math.min(w * 0.62, (h - 40) / chars.length * 0.9);
      g.font = `700 ${size}px ${JP_FONT}`;
      chars.forEach((ch, i) => g.fillText(ch, w / 2, 24 + size * 0.6 + i * ((h - 48) / chars.length)));
    } else {
      let size = h * 0.5; g.font = `700 ${size}px ${JP_SANS}`;
      while (g.measureText(text).width > w * 0.88 && size > 8) { size -= 2; g.font = `700 ${size}px ${JP_SANS}`; }
      g.fillText(text, w / 2, sub ? h * 0.4 : h / 2);
      if (sub) { g.font = `500 ${h * 0.2}px ${JP_FONT}`; g.globalAlpha = 0.85; g.fillText(sub, w / 2, h * 0.76); }
    }
  });
}

/** Noren curtain: split fabric with a mon/kanji. */
export function norenTex(text, color) {
  return canvasTex(256, 160, (g, w, h) => {
    g.fillStyle = color; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    for (let i = 1; i < 3; i++) g.fillRect((w / 3) * i - 2, 18, 4, h);
    g.fillStyle = '#f6efe2'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const chars = [...text].slice(0, 3);
    g.font = `700 ${h * 0.44}px ${JP_FONT}`;
    chars.forEach((c, i) => g.fillText(c, (w / chars.length) * (i + 0.5), h * 0.56));
  });
}

/** Window with warm interior & shoji grid; used as emissive map. */
let _win;
export function windowTex() {
  if (_win) return _win;
  _win = canvasTex(128, 128, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, '#ffd89a'); grd.addColorStop(1, '#f0a35a');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#6b4a30'; g.lineWidth = 4;
    for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo((w / 4) * i, 0); g.lineTo((w / 4) * i, h); g.stroke(); }
    for (let i = 1; i < 3; i++) { g.beginPath(); g.moveTo(0, (h / 3) * i); g.lineTo(w, (h / 3) * i); g.stroke(); }
    g.lineWidth = 8; g.strokeRect(0, 0, w, h);
  });
  return _win;
}

let _vend = [];
export function vendingTex(i = 0) {
  if (_vend[i]) return _vend[i];
  const palettes = [['#e8f1f7', '#d33', '#2a6fd1'], ['#f3f3f3', '#2a8f4a', '#e08a1e'], ['#fff3e0', '#c2185b', '#455a64']];
  const [bg, a, b] = palettes[i % 3];
  _vend[i] = canvasTex(128, 256, (g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.fillStyle = a; g.fillRect(0, 0, w, 28);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) {
      g.fillStyle = [a, b, '#f4c542', '#7cb342', '#8d6e63'][(r + c * 2) % 5];
      g.fillRect(10 + c * 22, 40 + r * 52, 14, 34);
      g.fillStyle = '#222'; g.fillRect(10 + c * 22, 78 + r * 52, 14, 5);
    }
    g.fillStyle = '#333'; g.fillRect(14, 205, w - 28, 34);
  });
  return _vend[i];
}

let _glow;
export function glowSprite() {
  if (_glow) return _glow;
  _glow = canvasTex(64, 64, (g, w) => {
    const grd = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.35, 'rgba(255,255,255,0.45)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, w, w);
  });
  return _glow;
}

// ---------- static batching ----------
// Procedural geometry is accumulated here with world transforms, then merged into one mesh per
// (material, chunk). Chunks keep frustum culling effective.
const CHUNK = 110;
function dropArray() { this.array = null; } // BufferAttribute.onUpload callback (three's documented pattern)
export class StaticBatch {
  constructor() { this.buckets = new Map(); }
  add(geometry, material, matrix, { shadow = true, receive = true } = {}) {
    let tint = null;
    if (material.userData.plainKey !== undefined) { tint = material.color; material = vertexColorTwin(material); } // collapse per-colour buckets
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    const keep = material.vertexColors ? ['position', 'normal', 'uv', 'color'] : ['position', 'normal', 'uv'];
    for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
    if (tint) { const n = g.attributes.position.count, c = new Float32Array(n * 3); for (let i = 0; i < n; i++) { c[i * 3] = tint.r; c[i * 3 + 1] = tint.g; c[i * 3 + 2] = tint.b; } g.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
    else if (material.vertexColors && !g.attributes.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
    g.applyMatrix4(matrix);
    g.computeBoundingBox();
    const c = new THREE.Vector3(); g.boundingBox.getCenter(c);
    const key = `${material.uuid}|${Math.floor(c.x / CHUNK)},${Math.floor(c.z / CHUNK)}|${shadow ? 1 : 0}${receive ? 1 : 0}`;
    if (!this.buckets.has(key)) this.buckets.set(key, { material, geos: [], shadow, receive });
    this.buckets.get(key).geos.push(g);
  }
  /** Adds every mesh inside an Object3D (after updating its world matrices). */
  addObject(obj, opts) {
    obj.updateMatrixWorld(true);
    obj.traverse((o) => { if (o.isMesh && !o.userData.dynamic) this.add(o.geometry, o.material, o.matrixWorld, { shadow: o.castShadow !== false && opts?.shadow !== false, receive: true }); });
  }
  build(parent) {
    let n = 0;
    for (const { material, geos, shadow, receive } of this.buckets.values()) {
      const merged = mergeGeometries(geos, false);
      if (!merged) continue;
      merged.computeBoundingSphere();
      // the merged town is never read on the CPU again (culling uses the bounding sphere, nothing ray-casts it):
      // free the JS copy once it is on the GPU (~110 MB of heap on the grown island)
      for (const a of Object.values(merged.attributes)) a.onUpload(dropArray);
      merged.index?.onUpload(dropArray);
      const m = new THREE.Mesh(merged, material);
      m.castShadow = shadow; m.receiveShadow = receive; m.matrixAutoUpdate = false;
      parent.add(m); n++;
      geos.forEach((g) => g.dispose());
    }
    this.buckets.clear();
    return n;
  }
}
