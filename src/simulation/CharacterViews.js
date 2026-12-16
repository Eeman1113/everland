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
      this.templates.set(k, { scene: g.scene, clips });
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

  acquire(key) {
    const t = this.templates.get(key) || this.templates.values().next().value;
    const pool = this.free.get(key);
    let v = pool?.pop();
    if (!v) {
      const root = SkeletonUtils.clone(t.scene);
      root.scale.setScalar(CHAR_SCALE);
      const mixer = new THREE.AnimationMixer(root);
      v = { key, root, mixer, actions: new Map(), clips: t.clips, current: null };
    }
    v.root.visible = true;
    this.scene.add(v.root);
    return v;
  }

  release(v) {
    if (!v) return;
    v.mixer.stopAllAction(); v.current = null;
    if (v.umbrella) v.umbrella.visible = false;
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
