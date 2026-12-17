import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { patchMaterial } from '../renderer/shaderPatch.js';

export const CHAR_SCALE = 2.3;

// Pooled skinned character views. Simulation never touches meshes; it asks for a view when an agent
// becomes visible and returns it when the agent leaves the camera or goes indoors.
export class CharacterViews {
  constructor(scene, assets, keys) {
    this.scene = scene; this.assets = assets;
    this.templates = new Map(); this.free = new Map();
    for (const k of keys) {
      const g = assets.model(`characters/${k}`); if (!g) continue;
      g.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; o.frustumCulled = false; if (!o.material.userData.lalaPatched) { o.material = o.material.clone(); o.material.roughness = 0.75; o.material.metalness = 0; patchMaterial(o.material); } } });
      const clips = new Map(g.animations.map((c) => [c.name, c]));
      let body = null; g.scene.traverse((o) => { if (o.isMesh && o.name === 'body-mesh') body = o; });
      this.templates.set(k, { scene: g.scene, clips, bodyMat: body?.material || null });
      this.free.set(k, []);
    }
  }

  get keys() { return [...this.templates.keys()]; }

  /** Shared umbrella parts (built once; a view gets its own small group). Sizes are in model units (root is ×CHAR_SCALE). */
  umbrellaParts() {
    if (this._umb) return this._umb;
    const canopy = new THREE.ConeGeometry(0.36, 0.13, 10, 1, true); canopy.translate(0, 0.065, 0);
    const tip = new THREE.CylinderGeometry(0.008, 0.008, 0.05, 4); tip.translate(0, 0.15, 0);
    const shaft = new THREE.CylinderGeometry(0.009, 0.009, 0.42, 5); shaft.translate(0, -0.2, 0);
    const colors = ['#e05a4f', '#3f7fbf', '#f2c14e', '#6bb39a', '#f4f1ea', '#9b6fc1', '#2f3542', '#ef8fb1'];
    const mats = colors.map((c) => { const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0, side: THREE.DoubleSide }); patchMaterial(m); return m; });
    const dark = new THREE.MeshStandardMaterial({ color: '#2a2a2e', roughness: 0.5 }); patchMaterial(dark);
    return (this._umb = { canopy, tip, shaft, mats, dark });
  }

  /** Show/hide an umbrella over a view (k = 0..1 open amount, eased by the caller). */
  setUmbrella(v, k, colorIdx = 0) {
    if (k <= 0.001) { if (v.umbrella) v.umbrella.visible = false; return; }
    if (!v.umbrella) {
      const U = this.umbrellaParts(), g = new THREE.Group();
      const c = new THREE.Mesh(U.canopy, U.mats[colorIdx % U.mats.length]); c.castShadow = true;
      g.add(c, new THREE.Mesh(U.tip, U.dark), new THREE.Mesh(U.shaft, U.dark));
      g.position.set(0.07, 0.95, 0.02); g.rotation.set(0.12, 0, -0.1);
      v.root.add(g); v.umbrella = g; v.umbrellaColor = colorIdx;
    }
    if (v.umbrellaColor !== colorIdx) { v.umbrella.children[0].material = this.umbrellaParts().mats[colorIdx % 8]; v.umbrellaColor = colorIdx; }
    v.umbrella.visible = true;
    v.umbrella.scale.set(0.3 + 0.7 * k, k, 0.3 + 0.7 * k);
  }

  // ------------------------------------------------------------ uniforms (occupation look, pooled & cheap)
  /** One recoloured copy of the shared Kenney colormap per uniform colour pair (skin swatches untouched). */
  uniformTexture(u) {
    this._utex ||= new Map();
    const id = `${u.color}|${u.secondary || ''}`; let t = this._utex.get(id); if (t) return t;
    const base = [...this.templates.values()].find((x) => x.bodyMat?.map)?.bodyMat.map; if (!base?.image) return null;
    // the palette is 16 flat vertical-gradient swatches × 4 bands: a 64 × 256 copy keeps every swatch exact and is 16× cheaper
    const W = Math.max(16, base.image.width >> 3), H = Math.max(16, base.image.height >> 1), cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.imageSmoothingEnabled = false; cx.drawImage(base.image, 0, 0, W, H);
    const img = cx.getImageData(0, 0, W, H), d = img.data;
    const p = new THREE.Color(u.color), q = new THREE.Color(u.secondary || u.color).multiplyScalar(u.secondary ? 1 : 0.55);
    const toS = (c) => Math.round(Math.min(1, Math.max(0, c)) * 255);
    // colormap is sRGB; tint in sRGB space too (getStyle colours are linear in three → convert back) — once, not per pixel
    const ps = p.clone().convertLinearToSRGB(), qs = q.clone().convertLinearToSRGB();
    // the palette: skin tones live in the left half of the third band (rows 256–384, columns 0–256 of 512)
    const skinY0 = H * 0.5, skinY1 = H * 0.75;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
      if (y >= skinY0 && y < skinY1 && x < W * 0.5) continue;
      const L = 0.3 * r + 0.59 * gg + 0.11 * b; if (L < 0.02) continue;
      const shade = Math.min(1.12, Math.max(0.5, 0.78 + (L - 0.55) * 0.6));
      const cs = L < 0.36 ? qs : ps;
      d[i] = toS(cs.r * shade); d[i + 1] = toS(cs.g * shade); d[i + 2] = toS(cs.b * shade);
    }
    cx.putImageData(img, 0, 0);
    t = new THREE.CanvasTexture(cv); t.flipY = base.flipY; t.colorSpace = base.colorSpace; t.magFilter = base.magFilter; t.minFilter = base.minFilter;
    t.generateMipmaps = base.generateMipmaps; t.wrapS = base.wrapS; t.wrapT = base.wrapT; t.channel = base.channel;
    this._utex.set(id, t); return t;
  }

  uniformMaterial(u) {
    this._umat ||= new Map();
    const id = `${u.color}|${u.secondary || ''}`; let m = this._umat.get(id); if (m) return m;
    const src = [...this.templates.values()].find((x) => x.bodyMat)?.bodyMat; const tex = src && this.uniformTexture(u); if (!tex) return null;
    m = src.clone(); m.userData = {}; m.map = tex; m.onBeforeCompile = () => {}; patchMaterial(m); m.needsUpdate = true;
    this._umat.set(id, m); return m;
  }

  /** Small shared hat meshes (model units, parented to the head bone). */
  hatParts() {
    if (this._hats) return this._hats;
    const mk = (c) => { const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: 0 }); patchMaterial(m); return m; };
    const cap = new THREE.CylinderGeometry(0.205, 0.215, 0.09, 12); cap.translate(0, 0.305, 0);
    const brim = new THREE.BoxGeometry(0.26, 0.018, 0.13); brim.translate(0, 0.27, 0.2);
    const capG = mergeGeos([cap, brim]);
    const dome = new THREE.SphereGeometry(0.235, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2); dome.translate(0, 0.27, 0);
    const rim = new THREE.CylinderGeometry(0.27, 0.27, 0.02, 14); rim.translate(0, 0.27, 0.01);
    const hard = mergeGeos([dome, rim]);
    const helmet = new THREE.SphereGeometry(0.245, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.55); helmet.translate(0, 0.255, -0.01);
    const toque = new THREE.CylinderGeometry(0.2, 0.16, 0.22, 10); toque.translate(0, 0.39, 0);
    return (this._hats = { geo: { cap: capG, hardhat: hard, helmet, toque }, mat: new Map(), mk });
  }

  /** Dress a view for an occupation (uniform = { color, secondary?, accessory? } or null for own clothes). */
  setUniform(v, u) {
    const id = u ? `${u.color}|${u.secondary || ''}|${u.accessory || ''}` : '';
    if (v.uniformId === id) return; v.uniformId = id;
    const t = this.templates.get(v.key);
    if (v.body) v.body.material = (u && this.uniformMaterial(u)) || t?.bodyMat || v.body.material;
    if (v.hat) v.hat.visible = false;
    if (u?.accessory && v.headBone) {
      const H = this.hatParts(), geo = H.geo[u.accessory]; if (!geo) return;
      const hc = u.accessory === 'toque' ? '#f7f7f5' : u.accessory === 'hardhat' ? (u.color === '#d9e021' ? '#f2d21b' : u.color) : u.accessory === 'helmet' ? (u.secondary || u.color) : (u.color);
      let m = H.mat.get(hc); if (!m) H.mat.set(hc, (m = H.mk(hc)));
      if (!v.hat) { v.hat = new THREE.Mesh(geo, m); v.hat.castShadow = true; v.headBone.add(v.hat); }
      v.hat.geometry = geo; v.hat.material = m; v.hat.visible = true;
    }
  }

  acquire(key, uniform = null) {
    const t = this.templates.get(key) || this.templates.values().next().value;
    const pool = this.free.get(key);
    let v = pool?.pop();
    if (!v) {
      const root = SkeletonUtils.clone(t.scene);
      root.scale.setScalar(CHAR_SCALE);
      const mixer = new THREE.AnimationMixer(root);
      v = { key, root, mixer, actions: new Map(), clips: t.clips, current: null };
      root.traverse((o) => { if (o.isMesh && o.name === 'body-mesh') v.body = o; if (o.isBone && o.name === 'head') v.headBone = o; });
    }
    this.setUniform(v, uniform);
    v.root.visible = true;
    this.scene.add(v.root);
    return v;
  }

  release(v) {
    if (!v) return;
    v.mixer.stopAllAction(); v.current = null;
    if (v.umbrella) v.umbrella.visible = false;
    v.root.rotation.x = 0; v.root.rotation.z = 0;
    v.leaving = false; v.pop = 0;
    this.scene.remove(v.root);
    this.free.get(v.key)?.push(v);
  }

  /** Crossfade to a named clip ('idle','walk','sprint','sit','interact-right','emote-yes', ...). */
  play(v, name, { fade = 0.25, timeScale = 1, once = false } = {}) {
    if (!v) return;
    if (v.current?.name === name) { v.current.action.timeScale = timeScale; return; }
    const clip = v.clips.get(name) || v.clips.get('idle'); if (!clip) return;
    let a = v.actions.get(name);
    if (!a) { a = v.mixer.clipAction(clip); v.actions.set(name, a); }
    a.reset(); a.timeScale = timeScale; a.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = once;
    a.play();
    if (v.current) v.current.action.crossFadeTo(a, fade, false);
    v.current = { name, action: a };
  }
}

function mergeGeos(list) {
  const geos = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0; for (const g of geos) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3); let o = 0;
  for (const g of geos) { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.computeBoundingSphere(); return out;
}
