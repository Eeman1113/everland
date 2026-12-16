import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

const BASE = import.meta.env.BASE_URL + 'assets/';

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
    await Promise.all(list.map(async ([key, path]) => {
      try { this.models.set(key, await this.gltf.loadAsync(this.url(path))); }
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
