import * as THREE from 'three';
import { patchMaterial } from './shaderPatch.js';

// ---------- shared material cache ----------
const cache = new Map();
// JSON.stringify(texture) runs Texture.toJSON → canvas.toDataURL() (~10 ms a call): serialize each texture once (same
// keys as before: a texture still contributes its full serialization)
const texJSON = new WeakMap();
const keyOf = (o) => {
  let sub = null;
  for (const k in o) { const v = o[k]; if (v && v.isTexture) { sub ??= { ...o }; let j = texJSON.get(v); if (j === undefined) texJSON.set(v, (j = JSON.stringify(v))); sub[k] = j; } }
  return JSON.stringify(sub || o);
};
/** Cached MeshStandardMaterial keyed by colour + options. */
export function mat(color, o = {}) {
  const key = color + keyOf(o);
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

// debug (?bhash): order-sensitive hash of every merged batch mesh as a triangle soup — verifies batching changes
// are output-identical regardless of indexing
export function batchHash(entries) {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer); let h = 2166136261 >>> 0, tris = 0;
  const mix = (v) => { f[0] = v; h = Math.imul(h ^ u[0], 16777619) >>> 0; };
  for (const [key, geo] of entries) {
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
    const idx = geo.index?.array, n = idx ? idx.length : geo.attributes.position.count;
    const names = ['position', 'normal', 'uv', 'color'].filter((k) => geo.attributes[k]);
    for (const k of names) for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 16777619) >>> 0;
    for (let t = 0; t < n; t++) { const v = idx ? idx[t] : t; for (const k of names) { const a = geo.attributes[k]; for (let c = 0; c < a.itemSize; c++) mix(a.array[v * a.itemSize + c]); } }
    tris += n / 3;
  }
  return { hash: h, tris, meshes: entries.length };
}
const matSig = (m) => [m.type, m.color?.getHexString(), m.map ? 'map' + (m.map.image?.width || '') : '', m.vertexColors, m.transparent, m.side, m.alphaTest, m.emissive?.getHexString(), m.roughness, m.metalness, m.name].join(',');

// ---------- static batching ----------
// Procedural geometry is accumulated here with world transforms, then merged into one mesh per
// (material, chunk). Chunks keep frustum culling effective.
const CHUNK = 110;
const DEBUG_HASH = typeof location !== 'undefined' && /[?&]bhash\b/.test(location.search);
function dropArray() { this.array = null; } // BufferAttribute.onUpload callback (three's documented pattern)
const _nm = new THREE.Matrix3(), _m4 = new THREE.Matrix4(), _e = new Float64Array(16);
const _ph = {};
/** Empty stand-in for a not-yet-merged chunk: same attribute set (same shader variant), bounds no camera sees. */
function placeholder(color) {
  return (_ph[color] ??= (() => {
    const g = new THREE.BufferGeometry();
    for (const [k, n] of [['position', 3], ['normal', 3], ['uv', 2], ...(color ? [['color', 3]] : [])]) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(0), n));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, -1e7, 0), 0); g.boundingBox = new THREE.Box3(); // far below the world: culled by every camera
    return g;
  })());
}
/** Plain Float32 (non-interleaved, non-normalized) attribute of the given item size? Anything else takes the clone path. */
const plainAttr = (a, size) => a && !a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array && (size === undefined || a.itemSize === size);
export class StaticBatch {
  constructor() { this.buckets = new Map(); this.mats = new Float64Array(16 * 8192); this.nm = 0; } // world matrices of the entries, packed
  /**
   * Records a mesh for merging. Plain geometries are NOT copied here: the entry keeps a reference to the source
   * geometry + its world matrix and the vertices are transformed straight into the merged buffers in build() — the
   * old per-add toNonIndexed() clone cost ~250 MB of short-lived heap on the grown island. The arithmetic below is
   * exactly BufferGeometry.applyMatrix4 (Vector3.applyMatrix4 / applyNormalMatrix) so the output is bit-identical.
   */
  add(geometry, material, matrix, { shadow = true, receive = true } = {}) {
    let tint = null;
    if (material.userData.plainKey !== undefined) { tint = material.color; material = vertexColorTwin(material); } // collapse per-colour buckets
    const A = geometry.attributes, vc = material.vertexColors;
    const plain = plainAttr(A.position, 3) && plainAttr(A.normal, 3) && (!A.uv || plainAttr(A.uv, 2)) && (!vc || tint || !A.color || plainAttr(A.color, 3)) &&
      !Object.keys(geometry.morphAttributes).length && (!geometry.index || !geometry.index.isInterleavedBufferAttribute);
    let entry, cx, cz;
    if (plain) {
      // world-space bounds of the referenced vertices (= the old clone's bounding box) → chunk key
      const p = A.position.array, e = matrix.elements, idx = geometry.index?.array, n = idx ? idx.length : A.position.count;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = 0; k < n; k++) {
        const i = (idx ? idx[k] : k) * 3, x = p[i], y = p[i + 1], z = p[i + 2];
        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        const X = Math.fround((e[0] * x + e[4] * y + e[8] * z + e[12]) * w), Z = Math.fround((e[2] * x + e[6] * y + e[10] * z + e[14]) * w);
        if (X < x0) x0 = X; if (X > x1) x1 = X; if (Z < z0) z0 = Z; if (Z > z1) z1 = Z;
      }
      cx = (x0 + x1) * 0.5; cz = (z0 + z1) * 0.5;
      if (!this.mats) { this.mats = new Float64Array(16 * 64); this.nm = 0; } // (released after build; late adds start a new pool)
      if (this.nm + 16 > this.mats.length) { const m = new Float64Array(this.mats.length * 2); m.set(this.mats); this.mats = m; }
      const mo = this.nm; for (let k = 0; k < 16; k++) this.mats[mo + k] = e[k]; this.nm += 16;
      entry = { geometry, mo, tint: tint ? [tint.r, tint.g, tint.b] : null };
    } else { // unusual attribute layouts: the original clone + bake path
      StaticBatch.slow = (StaticBatch.slow || 0) + 1;
      const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const keep = vc ? ['position', 'normal', 'uv', 'color'] : ['position', 'normal', 'uv'];
      for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
      if (tint) { const n = g.attributes.position.count, c = new Float32Array(n * 3); for (let i = 0; i < n; i++) { c[i * 3] = tint.r; c[i * 3 + 1] = tint.g; c[i * 3 + 2] = tint.b; } g.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
      else if (vc && !g.attributes.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
      g.applyMatrix4(matrix);
      g.computeBoundingBox();
      const c = new THREE.Vector3(); g.boundingBox.getCenter(c); cx = c.x; cz = c.z;
      entry = { baked: g };
    }
    const ix = Math.floor(cx / CHUNK), iz = Math.floor(cz / CHUNK), key = `${material.uuid}|${ix},${iz}|${shadow ? 1 : 0}${receive ? 1 : 0}`;
    let b = this.buckets.get(key);
    if (!b) this.buckets.set(key, (b = { material, items: [], shadow, receive, x: (ix + 0.5) * CHUNK, z: (iz + 0.5) * CHUNK }));
    b.items.push(entry);
  }
  /** Adds every mesh inside an Object3D (after updating its world matrices). */
  addObject(obj, opts) {
    obj.updateMatrixWorld(true);
    obj.traverse((o) => { if (o.isMesh && !o.userData.dynamic) this.add(o.geometry, o.material, o.matrixWorld, { shadow: o.castShadow !== false && opts?.shadow !== false, receive: true }); });
  }
  /** Merge one bucket straight into fresh typed arrays (indexed whenever any source was indexed). */
  static merge(items, withColor, mats) {
    let nv = 0, ni = 0, anyIndex = false;
    for (const it of items) {
      const g = it.geometry || it.baked, c = g.attributes.position.count;
      nv += c; ni += g.index ? g.index.count : c; if (g.index) anyIndex = true;
    }
    if (!nv) return null;
    const P = new Float32Array(nv * 3), Nn = new Float32Array(nv * 3), U = new Float32Array(nv * 2), C = withColor ? new Float32Array(nv * 3) : null;
    const I = anyIndex ? (nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni)) : null;
    let v = 0, q = 0;
    for (const it of items) {
      if (it.baked) { // already transformed (clone path)
        const A = it.baked.attributes, c = A.position.count;
        P.set(A.position.array, v * 3); Nn.set(A.normal.array, v * 3); U.set(A.uv.array, v * 2); if (C) C.set(A.color.array, v * 3);
        if (I) for (let k = 0; k < c; k++) I[q++] = v + k;
        v += c; it.baked.dispose(); continue;
      }
      const g = it.geometry, A = g.attributes, c = A.position.count, e = _e;
      for (let k = 0; k < 16; k++) e[k] = mats[it.mo + k];
      const p = A.position.array, n = A.normal.array;
      _nm.getNormalMatrix(_m4.fromArray(e)); const ne = _nm.elements;
      for (let k = 0, o = v * 3; k < c; k++, o += 3) {
        const x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2];
        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        P[o] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w; P[o + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w; P[o + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
        const a = n[k * 3], bb = n[k * 3 + 1], cc = n[k * 3 + 2];
        let nx = ne[0] * a + ne[3] * bb + ne[6] * cc, ny = ne[1] * a + ne[4] * bb + ne[7] * cc, nz = ne[2] * a + ne[5] * bb + ne[8] * cc;
        const s = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); nx *= s; ny *= s; nz *= s;
        Nn[o] = nx; Nn[o + 1] = ny; Nn[o + 2] = nz;
      }
      if (A.uv) U.set(A.uv.array.subarray(0, c * 2), v * 2); // (missing uv stays 0, like the old zero-filled attribute)
      if (C) {
        if (it.tint) { const [r, gg, b] = it.tint; for (let k = 0, o = v * 3; k < c; k++, o += 3) { C[o] = r; C[o + 1] = gg; C[o + 2] = b; } }
        else if (A.color) C.set(A.color.array.subarray(0, c * 3), v * 3);
        else C.fill(1, v * 3, (v + c) * 3);
      }
      if (I) { if (g.index) { const src = g.index.array; for (let k = 0; k < src.length; k++) I[q++] = src[k] + v; } else for (let k = 0; k < c; k++) I[q++] = v + k; }
      v += c;
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(P, 3)); merged.setAttribute('normal', new THREE.BufferAttribute(Nn, 3)); merged.setAttribute('uv', new THREE.BufferAttribute(U, 2));
    if (C) merged.setAttribute('color', new THREE.BufferAttribute(C, 3));
    if (I) merged.setIndex(new THREE.BufferAttribute(I, 1));
    return merged;
  }
  /** Merged geometry of one bucket, GPU-only when `gpu` can take it (else its JS copy is dropped on first upload). */
  static finish(items, material, gpu, mats) {
    const merged = StaticBatch.merge(items, !!material.vertexColors, mats);
    items.length = 0;
    if (!merged) return null;
    merged.computeBoundingSphere();
    // the merged town is never read on the CPU again (culling uses the bounding sphere, nothing ray-casts it)
    if (!(gpu && gpu.upload(merged))) {
      for (const a of Object.values(merged.attributes)) a.onUpload(dropArray);
      merged.index?.onUpload(dropArray);
    }
    return merged;
  }
  /**
   * One mesh per bucket, in bucket order. `gpu` (GPUUploader): merged buffers go straight to the GPU (no JS copies).
   * `focus` ({ x, z, r }: the first view): chunks farther away are merged after boot by drain() — their meshes exist
   * from the start (real material, so shader prewarm covers them) with an empty, always-culled placeholder geometry;
   * each is merged and uploaded in one go, so its big arrays die young.
   */
  build(parent, gpu = null, focus = null) {
    let n = 0; this.gpu = gpu; this.deferred = [];
    for (const { material, items, shadow, receive, x, z } of this.buckets.values()) {
      const d2 = focus ? (x - focus.x) ** 2 + (z - focus.z) ** 2 : 0, later = focus && !DEBUG_HASH && d2 > focus.r * focus.r && items.some((it) => (it.geometry || it.baked).attributes.position.count);
      const merged = later ? placeholder(!!material.vertexColors) : StaticBatch.finish(items, material, gpu, this.mats);
      if (!merged) continue;
      const m = new THREE.Mesh(merged, material);
      if (later) this.deferred.push({ mesh: m, items, d2 });
      m.castShadow = shadow; m.receiveShadow = receive; m.matrixAutoUpdate = false; m.userData.staticBatch = true;
      parent.add(m); n++;
      if (DEBUG_HASH) (this._dbg ||= []).push([matSig(material) + '|' + shadow + receive, merged]);
    }
    this.buckets.clear();
    gpu?.finish();
    this.deferred.sort((a, b) => b.d2 - a.d2); // pop() = nearest
    if (!this.deferred.length) this.mats = null;
    if (DEBUG_HASH) { window.__batchHash = batchHash(this._dbg); this._dbg = null; }
    return n;
  }
  get pending() { return this.deferred?.length || 0; }
  /** Merge deferred chunks, nearest first, for up to `ms` milliseconds (between frames, never during a render). */
  drain(ms = 4) {
    const t0 = performance.now();
    while (this.deferred.length && performance.now() - t0 < ms) {
      const { mesh, items } = this.deferred.pop();
      const merged = StaticBatch.finish(items, mesh.material, this.gpu, this.mats);
      if (merged) mesh.geometry = merged; // (the shared placeholder is never disposed)
    }
    this.gpu?.finish();
    if (!this.deferred.length) { this.gpu = null; this.mats = null; }
  }
}
