import * as THREE from 'three';
import gsap from 'gsap';
import { VIEW_BOUNDS } from '../data/layout.js';

// Orthographic 3/4 "diorama" camera.
// - Pitch follows zoom on a log curve: low and cinematic up close, high and map-like when wide.
// - Position and zoom both run on exact (frame-rate independent) critically damped springs, so every
//   start and stop is an ease-in/ease-out with no overshoot.
// - Wheel zoom is anchored to the cursor *every frame* of the glide (including the pitch change),
//   so the ground point under the pointer stays put the whole way, not just at the end.
const YAW = Math.PI / 4;
const ELEV_CLOSE = THREE.MathUtils.degToRad(30), ELEV_WIDE = THREE.MathUtils.degToRad(50);
const DIST = 220; // camera distance from its target (ortho: only affects clipping / depth)
const W_POS = 7.5, W_ZOOM = 9;
const LOG_CLOSE = Math.log(18), LOG_WIDE = Math.log(105);

/** Exact critically damped spring step. Returns [x, v] for offset x from the goal. */
function spring(x, v, w, dt) {
  const e = Math.exp(-w * dt), k = v + w * x;
  return [(x + k * dt) * e, (v - w * k * dt) * e];
}

export class IsoCamera {
  constructor() {
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1200);
    this.target = new THREE.Vector3(0, 0, -48);
    this.goal = this.target.clone();
    this.vel = new THREE.Vector3();
    this.view = 44; this.viewGoal = 44; this.zoomVel = 0;
    this.minView = 16; this.maxView = 130;
    this.distance = DIST;
    this.focusLock = null;
    this.dir = new THREE.Vector3();
    this.elev = this.elevFor(this.view);
    this.anchor = null; // { x, y } NDC of the cursor while a wheel zoom glides
    this.resize(innerWidth, innerHeight);
    addEventListener('wheel', (e) => {
      if (e.target.closest?.('.paper, .overlay, .sheet')) return;
      let dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      if (e.ctrlKey) dy *= 2.2; // trackpad pinch reports small deltas
      const factor = Math.exp(THREE.MathUtils.clamp(dy, -160, 160) * 0.0015);
      this.viewGoal = THREE.MathUtils.clamp(this.viewGoal * factor, this.minView, this.maxView);
      if (!this.focusLock) this.anchor = { x: (e.clientX / innerWidth) * 2 - 1, y: -(e.clientY / innerHeight) * 2 + 1 };
    }, { passive: true });
  }

  elevFor(view) {
    const t = THREE.MathUtils.smootherstep(Math.log(view), LOG_CLOSE, LOG_WIDE);
    return THREE.MathUtils.lerp(ELEV_CLOSE, ELEV_WIDE, t);
  }

  resize(w, h) { this.aspect = w / h; this.applyFrustum(); }

  applyFrustum() {
    const hh = this.view / 2, hw = hh * this.aspect;
    Object.assign(this.cam, { left: -hw, right: hw, top: hh, bottom: -hh });
    this.cam.updateProjectionMatrix();
  }

  follow(p) { if (!this.focusLock) this.goal.set(p.x, p.y, p.z); }

  /** Glide to a point of interest (building dossier). `release()` restores the previous zoom. */
  focus(p, view = 30) {
    gsap.killTweensOf(this.goal); gsap.killTweensOf(this, 'viewGoal');
    if (!this.focusLock) this.focusLock = { view: this.viewGoal };
    this.anchor = null;
    gsap.to(this.goal, { x: p.x, y: 0, z: p.z, duration: 1.15, ease: 'power2.inOut' });
    gsap.to(this, { viewGoal: view, duration: 1.15, ease: 'power2.inOut' });
  }
  release() {
    if (!this.focusLock) return;
    gsap.killTweensOf(this.goal); gsap.killTweensOf(this, 'viewGoal');
    gsap.to(this, { viewGoal: this.focusLock.view, duration: 1.1, ease: 'power2.inOut' });
    this.focusLock = null;
    this.onZoomShift?.(this.goal); // the observer continues from where the camera is looking
  }

  /** Ground offset (world xz) of the screen point `ndc` relative to the look-at target. */
  groundOffset(nx, ny, view, elev, out) {
    const hh = view / 2, hw = hh * this.aspect;
    const s = Math.sin(YAW), c = Math.cos(YAW);
    const r = nx * hw, f = (ny * hh) / Math.sin(elev); // metres along screen-right / screen-forward
    return out.set(s * r - c * f, 0, -c * r - s * f); // right = (s,0,-c), fwd = (-c,0,-s)
  }

  update(dt) {
    // soft safety bounds (the observer controller does the rubber-banding; this only stops runaways)
    this.goal.x = THREE.MathUtils.clamp(this.goal.x, VIEW_BOUNDS.minX, VIEW_BOUNDS.maxX);
    this.goal.z = THREE.MathUtils.clamp(this.goal.z, VIEW_BOUNDS.minZ, VIEW_BOUNDS.maxZ);

    // zoom: critically damped spring in log space (zooming feels equally gentle at every scale)
    const oldView = this.view, oldElev = this.elev;
    const lg = Math.log(this.viewGoal);
    let [x, v] = spring(Math.log(this.view) - lg, this.zoomVel, W_ZOOM, dt);
    if (Math.abs(x) < 1e-5 && Math.abs(v) < 1e-4) { x = 0; v = 0; }
    this.view = Math.exp(lg + x); this.zoomVel = v;
    this.elev = this.elevFor(this.view);
    if (this.view !== oldView) {
      this.applyFrustum();
      if (this.anchor && !this.focusLock) {
        // keep the ground point under the cursor fixed through this frame's zoom + pitch change
        const a = this.groundOffset(this.anchor.x, this.anchor.y, oldView, oldElev, _a);
        const b = this.groundOffset(this.anchor.x, this.anchor.y, this.view, this.elev, _b);
        const dx = a.x - b.x, dz = a.z - b.z;
        this.target.x += dx; this.target.z += dz; this.goal.x += dx; this.goal.z += dz;
        this.onZoomShift?.(this.goal);
      }
    } else this.anchor = null;

    // position: critically damped spring toward the goal (smooth start & stop, no overshoot)
    [this.target.x, this.vel.x] = spring(this.target.x - this.goal.x, this.vel.x, W_POS, dt); this.target.x += this.goal.x;
    [this.target.z, this.vel.z] = spring(this.target.z - this.goal.z, this.vel.z, W_POS, dt); this.target.z += this.goal.z;
    this.target.y = this.goal.y;

    this.dir.set(Math.cos(this.elev) * Math.cos(YAW), Math.sin(this.elev), Math.cos(this.elev) * Math.sin(YAW));
    this.cam.position.copy(this.target).addScaledVector(this.dir, DIST);
    this.cam.lookAt(this.target);
    this.cam.updateMatrixWorld();
  }

  /** Locks the camera onto a point instantly (used while dragging). */
  snapTo(p, vel) {
    this.goal.copy(p); this.target.x = p.x; this.target.z = p.z; this.target.y = p.y;
    if (vel) this.vel.set(vel.x, 0, vel.z); else this.vel.set(0, 0, 0);
  }

  basis() {
    const fwd = new THREE.Vector3(-Math.cos(YAW), 0, -Math.sin(YAW));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    return { fwd, right };
  }
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3();
