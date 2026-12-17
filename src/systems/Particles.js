import * as THREE from 'three';
import { glowSprite } from '../renderer/materials.js';
import { G } from '../renderer/shaderPatch.js';

const SMOKE_NIGHT = new THREE.Color('#5e6370'), RAIN_DAY = new THREE.Color('#dbe6f0'), RAIN_NIGHT = new THREE.Color('#8a9ab2');

function rainMesh(n, vs, fs) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seed = new Float32Array(n * 4).map(() => Math.random());
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  g.instanceCount = n;
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uTime: G.uTime, uCenter: { value: new THREE.Vector3() }, uWind: { value: 0.5 }, uScreenH: { value: 1000 }, uColor: { value: new THREE.Color() }, uOpacity: { value: 0 } },
    vertexShader: vs, fragmentShader: fs,
  });
  const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 4;
  return mesh;
}
const RAIN_COMMON = /* glsl */`
  uniform float uTime, uWind, uScreenH; uniform vec3 uCenter; attribute vec4 aSeed;
  float viewH(){ return 2.0 / projectionMatrix[1][1]; }               // ortho: visible world height
  float wrapTo(float v, float c, float span){ return c + mod(v - c + span * 0.5, span) - span * 0.5; }
`;
const RAIN_VS = /* glsl */`${RAIN_COMMON}
  varying float vT; varying float vA;
  void main(){
    float vh = viewH(), span = max(150.0, vh * 2.6), H = 48.0;
    float y = mod(aSeed.y * H - uTime * (24.0 + 8.0 * aSeed.w), H) - 2.0;
    vec3 p = vec3(wrapTo(aSeed.x * 400.0, uCenter.x, span), y, wrapTo(aSeed.z * 400.0, uCenter.z, span));
    vec3 dir = normalize(vec3(uWind * 0.28, -1.0, uWind * 0.12));
    vec3 right = normalize(vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x));
    float px = vh / uScreenH;                                          // world units per CSS pixel
    float len = 1.0 + vh * 0.014;
    vec3 w = p - dir * position.y * len + right * position.x * px * 1.7;
    vT = position.y; vA = 0.55 + 0.45 * aSeed.w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }`;
const RAIN_FS = /* glsl */`
  uniform vec3 uColor; uniform float uOpacity; varying float vT; varying float vA;
  void main(){ gl_FragColor = vec4(uColor, uOpacity * vA * smoothstep(0.0, 0.12, vT) * (1.0 - vT)); }`;
const SPLASH_VS = /* glsl */`${RAIN_COMMON}
  varying vec2 vUv; varying float vPh;
  float h11(float n){ return fract(sin(n) * 43758.5453); }
  void main(){
    float vh = viewH(), span = max(110.0, vh * 1.9);
    float c = uTime * (1.4 + aSeed.w) + aSeed.y * 17.0, cyc = floor(c); vPh = fract(c);
    float sx = h11(aSeed.x * 91.7 + cyc * 13.1) * 400.0, sz = h11(aSeed.z * 47.3 + cyc * 7.7) * 400.0;
    float r = 0.08 + vPh * 0.38;
    vUv = position.xy * vec2(2.0, 2.0) - vec2(0.0, 1.0);
    vec3 w = vec3(wrapTo(sx, uCenter.x, span) + position.x * 2.0 * r, 0.22, wrapTo(sz, uCenter.z, span) + (position.y - 0.5) * 2.0 * r);
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }`;
const SPLASH_FS = /* glsl */`
  uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv; varying float vPh;
  void main(){
    float d = length(vUv);
    float ring = smoothstep(0.62, 0.88, d) * smoothstep(1.0, 0.88, d);
    gl_FragColor = vec4(uColor, uOpacity * ring * (1.0 - vPh) * (1.0 - vPh));
  }`;

// GPU-friendly particle systems: chimney smoke/steam, sakura petals, rain streaks, fireflies, lamp pools.
const pointsMat = (opts) => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  uniforms: { uMap: { value: glowSprite() }, uColor: { value: new THREE.Color(opts.color) }, uScale: { value: 1 }, uOpacity: { value: opts.opacity ?? 1 } },
  vertexShader: `attribute float aSize; attribute float aAlpha; varying float vA; uniform float uScale;
    void main(){ vA = aAlpha; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = aSize * uScale; }`,
  fragmentShader: `uniform sampler2D uMap; uniform vec3 uColor; uniform float uOpacity; varying float vA;
    void main(){ vec4 t = texture2D(uMap, gl_PointCoord); gl_FragColor = vec4(uColor, t.a * vA * uOpacity); }`,
});

export class Particles {
  constructor(scene, { emitters, sakuraSpots, lamps, pond }) {
    this.scene = scene; this.mult = 1;
    // ---- smoke & steam ----
    this.emitters = emitters;
    const N = 60 * Math.max(1, emitters.length);
    this.smoke = { n: N, pos: new Float32Array(N * 3), vel: new Float32Array(N * 3), age: new Float32Array(N), life: new Float32Array(N), size: new Float32Array(N), alpha: new Float32Array(N), src: new Int16Array(N) };
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.smoke.pos, 3));
    sg.setAttribute('aSize', new THREE.BufferAttribute(this.smoke.size, 1));
    sg.setAttribute('aAlpha', new THREE.BufferAttribute(this.smoke.alpha, 1));
    this.smokeMat = pointsMat({ color: '#d9d4cc', opacity: 0.55 });
    this.smokePts = new THREE.Points(sg, this.smokeMat); this.smokePts.frustumCulled = false; scene.add(this.smokePts);
    for (let i = 0; i < N; i++) { this.smoke.src[i] = i % Math.max(1, emitters.length); this.smoke.age[i] = Math.random() * 6; this.smoke.life[i] = 5 + Math.random() * 3; }
    // ---- sakura petals ----
    const P = 520; this.petal = { n: P, pos: new Float32Array(P * 3), seed: new Float32Array(P), home: sakuraSpots };
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.petal.pos, 3));
    const ps = new Float32Array(P).map(() => 5 + Math.random() * 4), pa = new Float32Array(P).fill(0.9);
    pg.setAttribute('aSize', new THREE.BufferAttribute(ps, 1)); pg.setAttribute('aAlpha', new THREE.BufferAttribute(pa, 1));
    this.petalMat = pointsMat({ color: '#f6b9cb' });
    this.petalPts = new THREE.Points(pg, this.petalMat); this.petalPts.frustumCulled = false; scene.add(this.petalPts);
    for (let i = 0; i < P; i++) { this.petal.seed[i] = Math.random() * 1000; this.resetPetal(i, true); }
    // ---- rain: GPU-animated, world-anchored streak quads (≥1.6px wide at any zoom) + ground splash rings ----
    this.rainN = 3200; this.splashN = 700;
    this.rain = rainMesh(this.rainN, RAIN_VS, RAIN_FS); scene.add(this.rain);
    this.splash = rainMesh(this.splashN, SPLASH_VS, SPLASH_FS); scene.add(this.splash);
    // ---- fireflies near the garden pond ----
    const F = 60; this.fly = { n: F, pos: new Float32Array(F * 3), seed: new Float32Array(F).map(() => Math.random() * 100), pond };
    const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.BufferAttribute(this.fly.pos, 3));
    fg.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(F).fill(9), 1)); fg.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(F).fill(1), 1));
    this.flyMat = pointsMat({ color: '#e8ff9a', additive: true, opacity: 0 });
    this.flyPts = new THREE.Points(fg, this.flyMat); this.flyPts.frustumCulled = false; scene.add(this.flyPts);
    // ---- light pools under street lamps (fake lighting for lamps without a real light, one instanced draw) ----
    // Soft gaussian falloff (no bright core / hard rim), so a pool reads as light on the ground, not a decal.
    const pool = new THREE.CircleGeometry(7.5, 32).rotateX(-Math.PI / 2);
    this.poolMat = new THREE.MeshBasicMaterial({ map: poolTexture(), color: '#ffbf73', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.pools = new THREE.InstancedMesh(pool, this.poolMat, Math.max(1, lamps.length));
    lamps.forEach((p, i) => { this.pools.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p.x, p.y + 0.05, p.z)); this.pools.setColorAt(i, new THREE.Color(1, 1, 1)); });
    this.pools.count = lamps.length;
    this.pools.renderOrder = 3; this.pools.frustumCulled = false; scene.add(this.pools);
    this.lamps = lamps;
    this.poolK = new Float32Array(lamps.length).fill(1); // 1 = fake pool visible, 0 = a real light covers this lamp
    // A small set of real point lights is handed between the lamps nearest the view. Lights never jump:
    // a light whose lamp leaves the set fades out, then reappears at a newly needed lamp and fades in.
    this.allLampLights = Array.from({ length: 12 }, () => { const l = new THREE.PointLight('#ffb66a', 0, 16, 1.8); l.userData = { lamp: -1, k: 0 }; scene.add(l); return l; });
    this.lampLights = this.allLampLights; this.lightsLive = true;
  }

  /** Real point lights handed between lamps: LOW 2, MEDIUM 6, HIGH 12 (fake pools cover the rest).
   *  Every point light costs every lit fragment, so in daylight (lamps off) they are all hidden: the
   *  zero-light shader variant is compiled up-front (Game.prewarm) so the dusk/dawn switch never hitches. */
  setLightBudget(n) {
    this.lampLights = this.allLampLights.slice(0, n);
    for (const l of this.allLampLights.slice(n)) { l.visible = false; l.intensity = 0; l.userData.k = 0; if (l.userData.lamp >= 0) this.poolK[l.userData.lamp] = 1; l.userData.lamp = -1; }
    this.lightsLive = null; // re-evaluated next update
  }

  /** Show/hide the live light set (changes the shader light count -> only at dusk/dawn, programs are pre-warmed). */
  setLightsLive(live) {
    if (this.lightsLive === live) return;
    this.lightsLive = live;
    for (const l of this.lampLights) l.visible = live;
    for (const l of this.extraLights || []) l.visible = live; // e.g. the train headlight: same switch, one variant
  }

  resetPetal(i, anywhere) {
    const h = this.petal.home; if (!h.length) return;
    const s = h[Math.floor(Math.random() * h.length)];
    this.petal.pos.set([s.x + (Math.random() - 0.5) * 6, anywhere ? Math.random() * 5 : 4.5 + Math.random() * 1.5, s.z + (Math.random() - 0.5) * 6], i * 3);
  }

  update(dt, { camTarget, night, rain, wind, scale }) {
    const t = G.uTime.value;
    // smoke
    const S = this.smoke;
    for (let i = 0; i < S.n; i++) {
      S.age[i] += dt;
      const e = this.emitters[S.src[i]]; if (!e) continue;
      if (S.age[i] > S.life[i]) {
        S.age[i] = 0; S.pos.set([e.pos.x + (Math.random() - 0.5) * 0.6, e.pos.y, e.pos.z + (Math.random() - 0.5) * 0.6], i * 3);
        S.vel.set([(Math.random() - 0.5) * 0.3 + wind * 0.9, (e.kind === 'steam' ? 1.4 : 1.0) + Math.random() * 0.5, (Math.random() - 0.5) * 0.3 + wind * 0.4], i * 3);
      }
      const k = S.age[i] / S.life[i];
      S.pos[i * 3] += S.vel[i * 3] * dt; S.pos[i * 3 + 1] += S.vel[i * 3 + 1] * dt * (1 - k * 0.6); S.pos[i * 3 + 2] += S.vel[i * 3 + 2] * dt;
      S.size[i] = (18 + k * 70) * (e.kind === 'steam' ? 0.7 : 1);
      S.alpha[i] = Math.sin(Math.min(1, k * 1.4) * Math.PI) * (e.kind === 'steam' ? 0.55 : 0.75) * (1 - rain * 0.3);
    }
    this.smokePts.geometry.attributes.position.needsUpdate = true; this.smokePts.geometry.attributes.aSize.needsUpdate = true; this.smokePts.geometry.attributes.aAlpha.needsUpdate = true;
    this.smokeMat.uniforms.uColor.value.set('#d9d4cc').lerp(SMOKE_NIGHT, THREE.MathUtils.smoothstep(night, 0.2, 0.8));
    this.smokeMat.uniforms.uScale.value = scale;
    // petals
    const Pp = this.petal;
    for (let i = 0; i < Pp.n; i++) {
      const sd = Pp.seed[i];
      Pp.pos[i * 3] += (Math.sin(t * 0.9 + sd) * 0.4 + wind * 1.3) * dt;
      Pp.pos[i * 3 + 1] -= (0.35 + Math.sin(sd) * 0.15 + rain * 1.5) * dt;
      Pp.pos[i * 3 + 2] += (Math.cos(t * 0.7 + sd) * 0.4 + wind * 0.5) * dt;
      if (Pp.pos[i * 3 + 1] < 0.2) this.resetPetal(i, false);
    }
    this.petalPts.geometry.attributes.position.needsUpdate = true;
    this.petalMat.uniforms.uScale.value = scale; this.petalPts.visible = this.mult > 0.3;
    // rain (all motion happens in the vertex shader)
    const rv = rain > 0.01;
    this.rain.visible = this.splash.visible = rv;
    if (rv) {
      for (const m of [this.rain, this.splash]) {
        const u = m.material.uniforms;
        u.uCenter.value.copy(camTarget); u.uWind.value = wind; u.uScreenH.value = innerHeight;
        u.uColor.value.copy(RAIN_DAY).lerp(RAIN_NIGHT, night);
        u.uOpacity.value = rain * (m === this.rain ? 0.42 - night * 0.12 : 0.5 - night * 0.2);
      }
      this.rain.geometry.instanceCount = Math.floor(this.rainN * Math.max(0.35, this.mult));
      this.splash.geometry.instanceCount = Math.floor(this.splashN * Math.max(0.35, this.mult));
    }
    // petals are sunlit specks: fade them out at night instead of leaving white dots everywhere
    this.petalMat.uniforms.uOpacity.value = 1 - THREE.MathUtils.smoothstep(night, 0.2, 0.8) * 0.85;
    // fireflies (night, dry)
    const Fl = this.fly; const fOn = night * (1 - rain);
    for (let i = 0; i < Fl.n; i++) {
      const sd = Fl.seed[i];
      Fl.pos.set([Fl.pond.x + Math.sin(t * 0.3 + sd) * (Fl.pond.rx + 5), 0.8 + Math.sin(t * 1.3 + sd * 3) * 0.6, Fl.pond.z + Math.cos(t * 0.23 + sd * 2) * (Fl.pond.rz + 5)], i * 3);
    }
    this.flyPts.geometry.attributes.position.needsUpdate = true;
    this.flyMat.uniforms.uOpacity.value = fOn * (0.6 + 0.4 * Math.sin(t * 3)); this.flyMat.uniforms.uScale.value = scale;
    // ---- lamps: real lights near the view, soft fake pools elsewhere
    const on = THREE.MathUtils.smoothstep(night, 0.25, 0.75);
    const lights = this.lampLights;
    // hysteresis: lights join at the first glimmer of dusk and leave once fully faded at dawn
    this.setLightsLive(this.lightsLive ? night > 0.001 || lights.some((l) => l.intensity > 0.01) : night > 0.002);
    this.lightT = (this.lightT || 0) - dt;
    if (this.lightT <= 0 && this.lamps.length) {
      this.lightT = 0.25;
      // wanted set: the N lamps nearest the view centre (with a little hysteresis for lamps already lit)
      const want = this.lamps.map((p, i) => [Math.hypot(p.x - camTarget.x, p.z - camTarget.z) * (lights.some((l) => l.userData.lamp === i) ? 0.9 : 1), i])
        .sort((a, b) => a[0] - b[0]).slice(0, lights.length).map((e) => e[1]);
      this.want = new Set(want);
      for (const i of want) {
        if (lights.some((l) => l.userData.lamp === i)) continue;
        const free = lights.find((l) => l.userData.k <= 0.001 && !this.want.has(l.userData.lamp));
        if (!free) break;
        const p = this.lamps[i]; free.userData.lamp = i; free.position.set(p.x, p.y + 5.2, p.z);
      }
    }
    const fade = Math.min(1, dt * 2.5);
    for (const l of lights) {
      const u = l.userData, keep = this.want?.has(u.lamp);
      u.k = THREE.MathUtils.clamp(u.k + (keep ? fade : -fade), 0, 1);
      l.intensity = 52 * on * u.k * u.k * (3 - 2 * u.k); // (never toggle .visible: light count changes recompile every shader)
      if (u.lamp >= 0) this.poolK[u.lamp] = 1 - u.k;
    }
    // fake pools: hidden where a real light is doing the job, otherwise a soft glow
    if (this.pools.instanceColor) {
      const ic = this.pools.instanceColor.array;
      for (let i = 0; i < this.lamps.length; i++) { const k = 0.25 + 0.75 * this.poolK[i]; ic[i * 3] = ic[i * 3 + 1] = ic[i * 3 + 2] = k; }
      this.pools.instanceColor.needsUpdate = true;
    }
    // zoomed far out the pools would read as a grid of identical discs: let them recede (view ≈ 44·dpr/scale)
    const approxView = 55 / Math.max(scale, 1e-3);
    this.poolMat.opacity = on * 0.26 * (1 - 0.6 * THREE.MathUtils.smoothstep(approxView, 45, 120));
    this.pools.visible = on > 0.001;
  }
}

let _pool;
function poolTexture() {
  if (_pool) return _pool;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), img = g.createImageData(128, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const r = Math.hypot(x - 63.5, y - 63.5) / 64;
    const v = r >= 1 ? 0 : Math.exp(-r * r * 4.2) * (1 - r * r) ** 2; // gaussian, forced to 0 at the rim
    const i = (y * 128 + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = 255; img.data[i + 3] = Math.round(v * 255);
  }
  g.putImageData(img, 0, 0);
  _pool = new THREE.CanvasTexture(c); _pool.colorSpace = THREE.SRGBColorSpace;
  return _pool;
}
