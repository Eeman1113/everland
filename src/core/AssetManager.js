import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

const BASE = import.meta.env.BASE_URL + 'assets/';

// THREE.Cache limited to decoded image bitmaps, on while any model batch is loading (batches overlap: town + ocean)
let cacheUsers = 0, cacheRestore = null;
function bitmapCache(d) {
  const C = THREE.Cache;
  if (d > 0 && cacheUsers++ === 0) {
    const add = C.add, was = C.enabled; cacheRestore = () => { C.add = add; C.enabled = was; if (!was) C.clear(); };
    C.enabled = true; C.add = function (k, f) { if (was || k.startsWith('image-bitmap:')) add.call(this, k, f); };
  } else if (d < 0 && --cacheUsers === 0) { cacheRestore(); cacheRestore = null; }
}

// Loads GLBs, textures and HDRIs with a shared progress-reporting manager.
export class AssetManager {
  constructor(onProgress) {
    this.manager = new THREE.LoadingManager();
    this.manager.onProgress = (url, loaded, total) => onProgress?.(loaded / total, url);
    this.gltf = new GLTFLoader(this.manager);
    this.tex = new THREE.TextureLoader(this.manager);
    this.hdr = new HDRLoader(this.manager);
    this.models = new Map();
    this.textures = new Map();
    this.hdris = new Map();
  }

  url(p) { return BASE + p; }

  async loadModels(list) { // list: [key, path]
    // Most Kenney GLBs reference their kit's shared Textures/colormap.png: without a cache each model fetched and
    // decoded its own copy (181 decodes, ~180 GPU textures for ~20 distinct images). Cache image bitmaps by URL —
    // only them: GLB array buffers are not pinned — while this batch loads, then share one Source per image.
    bitmapCache(+1);
    try { await this.loadModelList(list); } finally { bitmapCache(-1); }
    this.shareSources();
  }

  /** Textures holding the same decoded image share one Source (one GPU upload); each keeps its own sampling settings. */
  shareSources() {
    const first = new Map();
    for (const g of this.models.values()) g.scene.traverse((o) => {
      for (const m of o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : []) for (const k in m) {
        const t = m[k]; if (!t?.isTexture || !t.image) continue;
        const src = first.get(t.image); if (!src) first.set(t.image, t.source); else if (t.source !== src) t.source = src;
      }
    });
  }

  async loadModelList(list) {
    await Promise.all(list.map(async ([key, path]) => {
      try {
        const gltf = await this.gltf.loadAsync(this.url(path));
        // keep what the game uses; the parser holds the raw GLB body and every bufferView in its promise cache
        // (~50 MB over the model set) that nothing reads once the scene is built
        this.models.set(key, { scene: gltf.scene, scenes: gltf.scenes, animations: gltf.animations, cameras: gltf.cameras, asset: gltf.asset, userData: gltf.userData });
      }
      catch (e) { console.warn('[assets] model failed', path, e); }
    }));
  }

  async loadTexture(key, path, { srgb = false, repeat = 1 } = {}) {
    try {
      const t = await this.tex.loadAsync(this.url(path));
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(repeat, repeat);
      t.anisotropy = 8;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      this.textures.set(key, t);
      return t;
    } catch (e) { console.warn('[assets] texture failed', path, e); return null; }
  }

  async loadPBR(key, base) { // base like 'textures/ground/asphalt_02'
    const [map, normalMap, roughnessMap] = await Promise.all([
      this.loadTexture(key + ':d', `${base}_diff_1k.jpg`, { srgb: true }),
      this.loadTexture(key + ':n', `${base}_nor_gl_1k.jpg`),
      this.loadTexture(key + ':r', `${base}_rough_1k.jpg`),
    ]);
    return { map, normalMap, roughnessMap };
  }

  async loadHDR(key, path) {
    try { const t = await this.hdr.loadAsync(this.url(path)); t.mapping = THREE.EquirectangularReflectionMapping; this.hdris.set(key, t); return t; }
    catch (e) { console.warn('[assets] hdr failed', path, e); return null; }
  }

  model(key) { return this.models.get(key); }
}
