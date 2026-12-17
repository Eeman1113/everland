import * as THREE from 'three';

// Sun/moon key light + hemisphere bounce + HDRI image-based lighting. Values are driven every frame by DayNight.
//
// Image-based lighting: the three Poly Haven skies (day / dusk / night) are very different in absolute
// brightness (the night sky is ~15x darker than dusk) and the day sky contains a 12 000-nit sun that
// competes with the real sun as a second key light. So each HDRI is normalised on load (mean upper-hemisphere
// luminance = 1), its sun is clamped away, it is rotated so its bright side lines up with
// the current sun/moon, and the three are cross-faded on the GPU into one equirect that is re-prefiltered
// (PMREM) only when the blend actually changes. Result: environmentIntensity means "sky fill" in the same
// units at every hour, and switching HDRIs never pops.
const ORIGIN = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _p = new THREE.Vector3(), _n = new THREE.Vector3(), _f = new THREE.Vector3();

const BlendShader = {
  uniforms: {
    tDay: { value: null }, tDusk: { value: null }, tNight: { value: null },
    uW: { value: new THREE.Vector3(1, 0, 0) }, uScale: { value: new THREE.Vector3(1, 1, 1) }, uOff: { value: new THREE.Vector3() },
    uTint: { value: new THREE.Color(1, 1, 1) }, uGround: { value: new THREE.Color(0.3, 0.26, 0.2) }, uSat: { value: 1 }, uClamp: { value: 5 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDay, tDusk, tNight; uniform vec3 uW, uScale, uOff, uTint, uGround; uniform float uSat, uClamp;
    varying vec2 vUv;
    vec3 tap(sampler2D t, float off, float s){ return min(texture2D(t, vec2(fract(vUv.x - off), vUv.y)).rgb * s, vec3(uClamp)); }
    void main(){
      vec3 c = vec3(0.0);
      if (uW.x > 0.001) c += uW.x * tap(tDay, uOff.x, uScale.x);
      if (uW.y > 0.001) c += uW.y * tap(tDusk, uOff.y, uScale.y);
      if (uW.z > 0.001) c += uW.z * tap(tNight, uOff.z, uScale.z);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSat) * uTint;
      // lower hemisphere: warm bounce from the town instead of the HDRI's empty ground
      c = mix(c, uGround, smoothstep(0.505, 0.45, vUv.y));
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/** Texture.onUpdate: the equirect HDRs are only sampled on the GPU (env blend) once uploaded — free the 4 MB half-float copies. */
function dropTexData(t) { if (t.image?.data) t.image.data = null; t.onUpdate = null; }

/** Mean upper-hemisphere luminance (sun clamped) and the azimuth (u) of the brightest point. */
function analyseHDR(tex) {
  const { width: w, height: h, data } = tex.image;
  const isHalf = data instanceof Uint16Array, stride = data.length / (w * h);
  const rd = isHalf ? (i) => THREE.DataUtils.fromHalfFloat(data[i]) : (i) => data[i];
  const pass = (cap) => {
    let s = 0, ws = 0, best = -1, bu = 0.5;
    for (let y = 0; y < h / 2; y += 2) {
      const th = ((y + 0.5) / h) * Math.PI, wt = Math.sin(th); // solid angle: walls see the horizon as much as roofs see the zenith
      for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * stride;
        const l = 0.2126 * rd(i) + 0.7152 * rd(i + 1) + 0.0722 * rd(i + 2);
        if (l * wt > best) { best = l * wt; bu = (x + 0.5) / w; }
        s += Math.min(l, cap) * wt; ws += wt;
      }
    }
    return { avg: s / ws, u: bu };
  };
  const a0 = pass(1e9), a1 = pass(Math.max(a0.avg * 6, 1e-4));
  return { scale: 1 / Math.max(pass(a1.avg * 5).avg, 1e-5), u: a0.u };
}

export class Lighting {
  constructor(scene, renderer) {
    this.scene = scene; this.renderer = renderer;
    this.sun = new THREE.DirectionalLight('#fff1d6', 3);
    this.sun.castShadow = true;
    const s = this.sun.shadow;
    s.camera.near = 1; s.camera.far = 400;
    s.bias = -0.0003; s.normalBias = 0.05; s.radius = 2;
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight('#bcd6ff', '#7a6a55', 0.9);
    scene.add(this.hemi);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envs = {};
    this.sunDir = new THREE.Vector3(0.5, 0.8, 0.3).normalize();
    this.shadowDir = this.sunDir.clone(); // sun direction used for the shadow camera (elevation clamped)
    this.span = 70; this.hx = 0; this.hy = 0;
    this.softness = 0.09; // world-space penumbra radius
    // the view camera is captured from the first render so the shadow frustum can be fitted to it exactly
    const prev = scene.onBeforeRender;
    scene.onBeforeRender = (r, sc, cam, rt) => { if (cam.isOrthographicCamera && !this.viewCam) this.viewCam = cam; prev?.call(scene, r, sc, cam, rt); };
    // env blend state
    this.envState = { w: new THREE.Vector3(1, 0, 0), tint: new THREE.Color(1, 1, 1), ground: new THREE.Color(0.3, 0.26, 0.2), sat: 1, az: 0 };
    this.envSig = null; this.envClock = 0;
  }

  setEnvironments(hdris) {
    const fallback = new THREE.DataTexture(new Float32Array([0.6, 0.7, 0.9, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType); fallback.needsUpdate = true;
    const U = BlendShader.uniforms, info = {};
    for (const [k, slot, i] of [['day', 'tDay', 'x'], ['dusk', 'tDusk', 'y'], ['night', 'tNight', 'z']]) {
      const t = hdris[k];
      if (t) { t.wrapS = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true; info[k] = analyseHDR(t); t.onUpdate = dropTexData; }
      else info[k] = { scale: 1, u: 0.5 };
      U[slot].value = t || fallback; U.uScale.value[i] = info[k].scale;
    }
    this.hdrInfo = info;
    this.blendMat = new THREE.ShaderMaterial({ ...BlendShader, uniforms: THREE.UniformsUtils.clone(U), depthTest: false, depthWrite: false });
    for (const k of ['tDay', 'tDusk', 'tNight']) this.blendMat.uniforms[k].value = U[k].value;
    this.blendMat.uniforms.uScale.value.copy(U.uScale.value);
    this.blendQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blendMat); this.blendQuad.frustumCulled = false;
    this.blendScene = new THREE.Scene(); this.blendScene.add(this.blendQuad);
    this.blendCam = new THREE.Camera();
    this.blendRT = new THREE.WebGLRenderTarget(1024, 512, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false });
    this.blendRT.texture.mapping = THREE.EquirectangularReflectionMapping;
    this.rebuildEnv();
  }

  /**
   * Called by DayNight every frame. w = weights (day, dusk, night); tint/ground colours; sat = sky saturation;
   * az = azimuth (radians, three's equirect convention) the HDRI's bright side should face.
   */
  setEnvBlend(w, tint, ground, sat, az) {
    const e = this.envState; e.w.copy(w); e.tint.copy(tint); e.ground.copy(ground); e.sat = sat; e.az = az;
    if (!this.blendMat) return;
    const sig = [w.x, w.y, w.z, tint.r, tint.g, tint.b, ground.r, ground.g, ground.b, sat];
    const now = performance.now();
    let d = 0; if (this.envSig) for (let i = 0; i < sig.length; i++) d = Math.max(d, Math.abs(sig[i] - this.envSig[i]) / Math.max(0.05, Math.abs(this.envSig[i])));
    const da = this.envSig ? Math.abs(Math.atan2(Math.sin(az - this.envAz), Math.cos(az - this.envAz))) : 9;
    // re-prefilter only when something visibly changed (≥ ~2% or 3°), and at most ~4x per second
    if (!this.envSig || ((d > 0.02 || da > 0.05) && now - this.envClock > 250) || d > 0.25) { this.envSig = sig; this.envAz = az; this.envClock = now; this.rebuildEnv(); }
  }

  rebuildEnv() {
    const e = this.envState, u = this.blendMat.uniforms, info = this.hdrInfo;
    u.uW.value.copy(e.w); u.uTint.value.copy(e.tint); u.uGround.value.copy(e.ground); u.uSat.value = e.sat;
    const ut = e.az / (Math.PI * 2) + 0.5;
    u.uOff.value.set(ut - info.day.u, ut - info.dusk.u, ut - info.night.u);
    const r = this.renderer, prevRT = r.getRenderTarget(), prevTM = r.toneMapping, prevXR = r.xr.enabled;
    r.xr.enabled = false; r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this.blendRT); r.render(this.blendScene, this.blendCam);
    r.setRenderTarget(prevRT); r.toneMapping = prevTM; r.xr.enabled = prevXR;
    this.envRT = this.pmrem.fromEquirectangular(this.blendRT.texture, this.envRT || null);
    this.scene.environment = this.envRT.texture;
    this.envBuilds = (this.envBuilds || 0) + 1;
  }

  setShadowSize(n) {
    const s = this.sun.shadow;
    if (s.mapSize.x === n) return;
    s.mapSize.set(n, n); s.map?.dispose(); s.map = null;
  }

  /** Fit the shadow frustum to exactly what the camera sees (in light space), texel-snapped. */
  update(target, view) {
    const s = this.sun.shadow, sc = s.camera, cam = this.viewCam, map = s.mapSize.x;
    const L = this.shadowDir;
    _m.lookAt(L, ORIGIN, UP); _inv.copy(_m).transpose(); // light basis (pure rotation)
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const add = (p) => { p.applyMatrix4(_inv); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); };
    let d0 = Infinity, d1 = -Infinity;
    if (cam) {
      cam.updateMatrixWorld();
      for (const nx of [-1.04, 1.04]) for (const ny of [-1.04, 1.04]) {
        _n.set(nx, ny, -1).unproject(cam); _f.set(nx, ny, 1).unproject(cam); _f.sub(_n);
        for (const Y of [-1, 9]) {
          const t = (Y - _n.y) / _f.y;
          if (Y < 0) { const d = cam.near + t * (cam.far - cam.near); d0 = Math.min(d0, d); d1 = Math.max(d1, d); }
          add(_p.copy(_n).addScaledVector(_f, t));
        }
      }
    } else {
      for (const dx of [-1, 1]) for (const dz of [-1, 1]) add(_p.set(target.x + dx * view, 0, target.z + dz * view));
    }
    const margin = 2.5;
    const nhx = (x1 - x0) / 2 + margin, nhy = (y1 - y0) / 2 + margin;
    // size changes are quantised with hysteresis so zooming doesn't re-rasterise the map every frame
    const q = (cur, need) => (need > cur || need < cur * 0.8 ? Math.ceil((need * 1.08) / 2) * 2 : cur);
    const hx = q(this.hx, nhx), hy = q(this.hy, nhy);
    if (hx !== this.hx || hy !== this.hy) {
      this.hx = hx; this.hy = hy; this.span = Math.max(hx, hy);
      sc.left = -hx; sc.right = hx; sc.top = hy; sc.bottom = -hy; sc.updateProjectionMatrix();
    }
    // snap the frustum centre to whole shadow texels in light space -> static shadows never shimmer when panning
    const tx = (2 * hx) / map, ty = (2 * hy) / map;
    const cx = Math.round((x0 + x1) / 2 / tx) * tx, cy = Math.round((y0 + y1) / 2 / ty) * ty;
    // casters can stand well above/upstream of the receivers when the sun is low (mountain, towers)
    const up = Math.min(320, 45 / Math.max(L.y, 0.14));
    _p.set(cx, cy, z1 + up).applyMatrix4(_m); this.sun.position.copy(_p);
    _p.set(cx, cy, z0).applyMatrix4(_m); this.sun.target.position.copy(_p);
    const range = up + (z1 - z0) + 8;
    if (Math.abs(sc.far - range) > 4) { sc.near = 1; sc.far = range; sc.updateProjectionMatrix(); }
    // bias & softness in world units, so they stay constant as the texel size changes with zoom
    const texel = Math.max(tx, ty);
    s.bias = -0.035 / sc.far;
    s.normalBias = Math.min(0.25, texel * 1.4);
    s.radius = THREE.MathUtils.clamp(this.softness / texel, 1, 3.2);
    // aerial perspective: no haze on the near half of the view, rising toward the top of the screen;
    // stronger the further we zoom out (and in rain), so distant districts recede into the sky colour
    const fog = this.scene.fog;
    if (fog && cam && d1 > d0) {
      const a = Math.min(0.8, (0.04 + 0.22 * THREE.MathUtils.smoothstep(view, 30, 125)) * (this.haze || 1));
      fog.near = d0 + (d1 - d0) * 0.3;
      fog.far = fog.near + (d1 - fog.near) / a;
    }
  }

  setEnv() { /* kept for compatibility: environments are blended continuously now */ }
}
