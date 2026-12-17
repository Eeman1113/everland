import * as THREE from 'three';
import { VIEW_BOUNDS, VIEW_REACH } from '../data/layout.js';

// Observer controller: there is no avatar. WASD / arrows / mouse-drag glide the camera focus over the
// city; speed scales with zoom so wide views move faster. `pos` is the point the camera looks at.
const SPEED = 0.55;        // fraction of the visible height per second
const ACCEL = 7;           // key response (1/s)
const FLING_DECAY = 3.8;   // drag-release glide damping (1/s): ~0.26 s coast, subtle
const EDGE = 10;           // margin inside the world bounds
const RUBBER = 9;          // how quickly an overshoot past the edge eases back (1/s)

const _r = new THREE.Vector3(), _f = new THREE.Vector3(), _c = new THREE.Vector3(), _lim = new THREE.Vector4();

export class Player {
  constructor({ camera, input, canvas }) {
    Object.assign(this, { camera, input });
    this.pos = new THREE.Vector3(0, 0, -52);
    this.vel = new THREE.Vector3();
    this.yaw = Math.PI; this.enabled = false; this.speed = 0;
    this.dragging = false; this.dragMoved = 0; this.flinging = false;
    this.samples = []; // recent drag positions for the release velocity
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    this.groundAt = (cx, cy) => {
      ndc.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
      ray.setFromCamera(ndc, this.camera.cam);
      const p = new THREE.Vector3(); return ray.ray.intersectPlane(plane, p) ? p : null;
    };
    // Drag-to-pan in screen space, incrementally (so a zoom mid-drag never jumps): pixels → metres on the
    // ground using the ortho view size. The ground point under the cursor stays glued to it.
    // touch: a second finger turns the drag into a pinch (zoom about the midpoint) + two-finger pan
    this.touches = new Map();
    const pinchStart = () => {
      const [a, b] = [...this.touches.values()];
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, view: this.camera.viewGoal, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      this.dragging = false; this.dragMoved = 99; this.flinging = false; this.vel.set(0, 0, 0);
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      if (e.pointerType === 'touch') {
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.touches.size === 2) { pinchStart(); try { canvas.setPointerCapture(e.pointerId); } catch { /* capture optional */ } return; }
        if (this.touches.size > 2) return;
      }
      if (e.button !== 0) return;
      this.dragging = true; this.dragMoved = 0; this.flinging = false;
      this.lx = e.clientX; this.ly = e.clientY; this.ox = e.clientX; this.oy = e.clientY;
      this.raw = this.pos.clone(); this.last = this.pos.clone(); this.vel.set(0, 0, 0);
      this.samples.length = 0; this.samples.push({ t: e.timeStamp, x: this.pos.x, z: this.pos.z });
      try { canvas.setPointerCapture(e.pointerId); } catch { /* capture optional */ } canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size >= 2) {
        const [a, b] = [...this.touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const cam = this.camera;
        cam.viewGoal = THREE.MathUtils.clamp(this.pinch.view * (this.pinch.d / d), cam.minView, cam.maxView);
        if (!cam.focusLock) cam.anchor = { x: (mx / innerWidth) * 2 - 1, y: -(my / innerHeight) * 2 + 1 };
        // two-finger pan by the midpoint's motion
        const mpp = cam.view / innerHeight, { fwd, right } = cam.basis();
        this.pos.addScaledVector(right, -(mx - this.pinch.mx) * mpp).addScaledVector(fwd, ((my - this.pinch.my) * mpp) / Math.sin(cam.elev));
        this.pinch.mx = mx; this.pinch.my = my;
        this.clamp(); cam.snapTo(this.pos);
        return;
      }
      if (!this.dragging) return;
      const dx = e.clientX - this.lx, dy = e.clientY - this.ly; this.lx = e.clientX; this.ly = e.clientY;
      this.dragMoved = Math.max(this.dragMoved, Math.abs(e.clientX - this.ox) + Math.abs(e.clientY - this.oy));
      const mpp = this.camera.view / innerHeight; // metres per CSS pixel (vertical screen axis)
      const { fwd, right } = this.camera.basis();
      if (this.last && !this.last.equals(this.pos)) this.raw.add(_c.subVectors(this.pos, this.last)); // moved by zoom-to-cursor
      this.raw.addScaledVector(right, -dx * mpp).addScaledVector(fwd, (dy * mpp) / Math.sin(this.camera.elev));
      this.rubber(this.raw, this.pos); this.last = (this.last || new THREE.Vector3()).copy(this.pos);
      this.samples.push({ t: e.timeStamp, x: this.pos.x, z: this.pos.z });
      while (this.samples.length > 2 && e.timeStamp - this.samples[0].t > 90) this.samples.shift();
      this.camera.snapTo(this.pos);
    });
    const end = (e) => {
      if (e.pointerType === 'touch') {
        this.touches.delete(e.pointerId);
        if (this.pinch) { if (this.touches.size < 2) this.pinch = null; this.dragging = false; return; }
      }
      if (!this.dragging) return; this.dragging = false; canvas.style.cursor = 'grab';
      if (this.dragMoved < (e.pointerType === 'touch' ? 12 : 6)) { const p = this.groundAt(e.clientX, e.clientY); if (p) this.onClick?.(p); return; }
      // release velocity from the last ~90 ms of motion; a pause before letting go means no fling
      const s = this.samples, a = s[0], b = s[s.length - 1], span = (b.t - a.t) / 1000;
      if (s.length >= 2 && span > 0.008 && e.timeStamp - b.t < 50) {
        this.vel.set((b.x - a.x) / span, 0, (b.z - a.z) / span);
        const cap = this.camera.view * 3; if (this.vel.length() > cap) this.vel.setLength(cap);
        this.flinging = true;
        this.camera.snapTo(this.pos, this.vel); // hand the camera the same velocity: seamless coast
      }
    };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.style.cursor = 'grab';
  }

  /** Allowed range for the look-at point: the visible ground footprint (a 45°-rotated rectangle) stays
   *  over the island's sea (VIEW_BOUNDS, far inside the ocean mesh), and the reach box (every corner lot)
   *  is always allowed so any project can be centred at any zoom. */
  limits() {
    const cam = this.camera, hw = (cam.view * cam.aspect) / 2, hf = cam.view / 2 / Math.sin(cam.elev);
    const ext = Math.max(EDGE, Math.SQRT1_2 * (hw + hf) * 0.9);
    const lim = (lo, hi, rlo, rhi) => (hi - lo > 2 * ext ? [Math.min(rlo, lo + ext), Math.max(rhi, hi - ext)] : [rlo, rhi]);
    const B = VIEW_BOUNDS, Q = VIEW_REACH;
    const [x0, x1] = lim(B.minX, B.maxX, Q.minX, Q.maxX), [z0, z1] = lim(B.minZ, B.maxZ, Q.minZ, Q.maxZ);
    return _lim.set(x0, x1, z0, z1);
  }

  /** Rubber-band mapping of an unconstrained drag position: resistance grows past the edge. */
  rubber(raw, out) {
    const L = this.limits();
    const f = (v, lo, hi) => {
      if (v < lo) { const o = lo - v; return lo - o / (1 + o / 14); }
      if (v > hi) { const o = v - hi; return hi + o / (1 + o / 14); }
      return v;
    };
    out.set(f(raw.x, L.x, L.y), 0, f(raw.z, L.z, L.w));
  }

  clamp() {
    const L = this.limits();
    this.pos.x = THREE.MathUtils.clamp(this.pos.x, L.x, L.y);
    this.pos.z = THREE.MathUtils.clamp(this.pos.z, L.z, L.w);
  }

  update(dt) {
    if (this.dragging) { this.speed = 0; return; }
    const inp = this.input, dir = _c.set(0, 0, 0);
    if (this.enabled) {
      const { fwd, right } = this.camera.basis(); _f.copy(fwd); _r.copy(right);
      if (inp.has('KeyW') || inp.has('ArrowUp')) dir.add(_f);
      if (inp.has('KeyS') || inp.has('ArrowDown')) dir.sub(_f);
      if (inp.has('KeyD') || inp.has('ArrowRight')) dir.add(_r);
      if (inp.has('KeyA') || inp.has('ArrowLeft')) dir.sub(_r);
    }
    const fast = inp.has('ShiftLeft') || inp.has('ShiftRight') ? 2.4 : 1;
    if (dir.lengthSq()) {
      this.flinging = false;
      // equal on-screen speed in every direction: ground-forward motion is foreshortened by sin(pitch)
      const S = this.camera.view * SPEED * fast, sx = dir.dot(_r), sf = dir.dot(_f), n = Math.hypot(sx, sf);
      dir.set(0, 0, 0).addScaledVector(_r, (sx / n) * S).addScaledVector(_f, (sf / n) * S / Math.sin(this.camera.elev));
      this.vel.lerp(dir, 1 - Math.exp(-dt * ACCEL));
    } else {
      this.vel.multiplyScalar(Math.exp(-dt * (this.flinging ? FLING_DECAY : ACCEL)));
      if (this.vel.lengthSq() < 1e-4) { this.vel.set(0, 0, 0); this.flinging = false; }
    }
    this.pos.addScaledVector(this.vel, dt);
    // soft world edge: anything past the margin eases back instead of hitting a wall
    const k = Math.exp(-dt * RUBBER), L = this.limits();
    const cx = THREE.MathUtils.clamp(this.pos.x, L.x, L.y), cz = THREE.MathUtils.clamp(this.pos.z, L.z, L.w);
    if (cx !== this.pos.x) { if (Math.sign(this.vel.x) === Math.sign(this.pos.x - cx)) this.vel.x *= k; this.pos.x = cx + (this.pos.x - cx) * k; }
    if (cz !== this.pos.z) { if (Math.sign(this.vel.z) === Math.sign(this.pos.z - cz)) this.vel.z *= k; this.pos.z = cz + (this.pos.z - cz) * k; }
    this.speed = this.vel.length();
  }
}
