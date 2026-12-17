import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';

export const QUALITY = {
  low: { dpr: 1, minScale: 0.75, shadow: 1024, gtao: false, bloom: false, tilt: false, smaa: false, agents: 110, visible: 18, particles: 0.4, lights: 2 },
  medium: { dpr: 1.25, minScale: 0.7, shadow: 2048, gtao: true, bloom: true, tilt: true, smaa: true, agents: 180, visible: 32, particles: 0.7, lights: 6 },
  high: { dpr: 1.5, minScale: 0.65, shadow: 4096, gtao: true, bloom: true, tilt: true, smaa: true, agents: 260, visible: 48, particles: 1, lights: 12 },
};

// Depth-aware tilt-shift (miniature / macro depth of field).
// The circle of confusion comes from the *scene depth*, measured against a focal plane through the
// look-at point (which is the ground at screen centre), so the sharp zone lies on the ground the way a
// real macro lens would see a model town, and a building is blurred by where it actually stands — not by
// which screen row it happens to cross. `uAnchor` blends from true lens depth (0) toward "ground-anchored"
// blur (1, a building gets the blur of its footprint along its whole height).
// The blur is a separable gather with scatter-aware weights: a tap only contributes if its own CoC
// reaches the centre pixel, so in-focus objects never smear into (or halo over) blurred surroundings.
// The horizontal pass stores the per-pixel CoC in alpha for the vertical pass.
const TILT_TAPS = 8; // per side
const TiltShader = (horizontal) => ({
  uniforms: {
    tDiffuse: { value: null }, tDepth: { value: null }, uRes: { value: new THREE.Vector2(1, 1) },
    uOn: { value: 1 }, uMax: { value: 8 }, uBand: { value: 0.14 }, uFall: { value: 0.3 }, uFocusY: { value: 0 }, uNearBoost: { value: 1.15 },
    uNear: { value: 1 }, uFar: { value: 1200 }, uZf: { value: 220 }, uView: { value: 44 }, uSinE: { value: 0.6 }, uCosE: { value: 0.8 }, uAnchor: { value: 0.35 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse, tDepth; uniform vec2 uRes;
    uniform float uOn, uMax, uBand, uFall, uFocusY, uNearBoost, uNear, uFar, uZf, uView, uSinE, uCosE, uAnchor;
    varying vec2 vUv;
    float cocAt(vec2 uv) {
      float d = texture2D(tDepth, uv).x;
      float dz = uNear + d * (uFar - uNear) - uZf;            // ortho depth is linear
      float y = (uv.y - 0.5) * uView;                           // metres up the screen from the target
      float sd = dz * uSinE / (uView * uCosE);                  // lens depth, in screen-height units on the ground
      float sg = (y * uSinE + dz * uCosE) * uSinE / uView;      // footprint distance along the ground, same units
      float s = mix(sd, sg, uAnchor) - uFocusY;
      s *= s < 0.0 ? uNearBoost : 1.0;
      float k = smoothstep(uBand, uBand + uFall, abs(s));
      return sign(s) * uOn * uMax * k * k * (3.0 - 2.0 * k);   // signed (negative = in front of focus); soft shoulder
    }
    float cocS(vec2 uv) { return ${horizontal ? 'cocAt(uv)' : 'texture2D(tDiffuse, uv).a'}; }
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      float sc0 = ${horizontal ? 'cocAt(vUv)' : 'c.a'};
      vec2 axis = ${horizontal ? 'vec2(1.0, 0.0)' : 'vec2(0.0, 1.0)'} / uRes;
      // near-field spill: blurred objects in front of the focus spread over whatever is behind them,
      // so their silhouettes soften naturally instead of looking cut out.
      float R = abs(sc0);
      for (int j = 1; j <= 2; j++) {
        float o = uMax * float(j) * 0.5;
        float pa = cocS(vUv + axis * o), pb = cocS(vUv - axis * o);
        if (pa < 0.0 && -pa > o * 0.6) R = max(R, min(-pa, o + 2.0));
        if (pb < 0.0 && -pb > o * 0.6) R = max(R, min(-pb, o + 2.0));
      }
      if (R < 0.35) { gl_FragColor = vec4(c.rgb, ${horizontal ? 'sc0' : '1.0'}); return; }
      vec3 acc = c.rgb; float tw = 1.0;
      for (int i = 1; i <= ${TILT_TAPS}; i++) {
        float x = float(i) / ${TILT_TAPS}.0, o = x * R, w = exp(-x * x * 2.2);
        vec2 ua = vUv + axis * o, ub = vUv - axis * o;
        vec4 sa = texture2D(tDiffuse, ua), sb = texture2D(tDiffuse, ub);
        float ca = abs(${horizontal ? 'cocAt(ua)' : 'sa.a'}), cb = abs(${horizontal ? 'cocAt(ub)' : 'sb.a'});
        // scatter-as-gather: a tap only lands here if its own blur disc reaches this pixel
        float wa = w * clamp(ca - o + 1.0, 0.0, 1.0), wb = w * clamp(cb - o + 1.0, 0.0, 1.0);
        acc += sa.rgb * wa + sb.rgb * wb; tw += wa + wb;
      }
      gl_FragColor = vec4(acc / tw, ${horizontal ? 'sc0' : '1.0'});
    }`,
});

// Renders the scene once into a target that keeps its depth as a texture (shared by GTAO and the
// tilt-shift), then hands the colour (with AO blended in when enabled) to the rest of the chain.
class ScenePass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene; this.camera = camera; this.needsSwap = true; this.ao = null;
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) });
    this.rt.texture.name = 'scene.color';
    this.copy = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: this.rt.texture } }, depthTest: false, depthWrite: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tDiffuse, vUv); }`,
    }));
  }
  setSize(w, h) { this.rt.setSize(w, h); }
  render(renderer, writeBuffer) {
    const ac = renderer.autoClear; renderer.autoClear = false;
    renderer.setRenderTarget(this.rt); renderer.clear(); renderer.render(this.scene, this.camera);
    renderer.autoClear = ac;
    if (this.ao && this.ao.enabled) this.ao.render(renderer, writeBuffer, this.rt);
    else { renderer.setRenderTarget(writeBuffer); this.copy.render(renderer); }
  }
}

// Colour grade in linear HDR before tone mapping: split-toning (cool shade, warm light), gentle contrast,
// saturation, vignette.
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null }, uRes: { value: new THREE.Vector2(1, 1) },
    uShadow: { value: new THREE.Color('#6d8cc8') }, uHigh: { value: new THREE.Color('#ffd9a8') }, uSplit: { value: 0.12 },
    uLift: { value: new THREE.Vector3(0, 0, 0) }, uGain: { value: new THREE.Vector3(1, 1, 1) }, uSat: { value: 1.15 }, uContrast: { value: 1.06 }, uVignette: { value: 0.34 },
    uRain: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uSat, uContrast, uVignette, uRain, uSplit; uniform vec3 uLift, uGain, uShadow, uHigh; varying vec2 vUv;
    void main(){
      vec4 base = texture2D(tDiffuse, vUv); vec3 col = base.rgb;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float ln = l / (1.0 + l);                       // 0..1 perceptual-ish luminance
      col = mix(col, col * uShadow * 1.6, (1.0 - ln) * (1.0 - ln) * uSplit);
      col = mix(col, col * uHigh * 1.2, ln * ln * uSplit);
      col = mix(vec3(l), col, uSat);
      col = pow(max(col, 0.0) / 0.18, vec3(uContrast)) * 0.18;  // contrast pivot at mid-grey
      col = col * uGain + uLift * (1.0 - clamp(ln, 0.0, 1.0));
      vec2 q = vUv - 0.5; col *= 1.0 - uVignette * smoothstep(0.1, 0.75, dot(q, q) * 2.0);
      col = mix(col, col * vec3(0.84, 0.9, 0.97), uRain * 0.45);
      gl_FragColor = vec4(col, base.a);
    }`,
};

export class Renderer {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.quality = QUALITY.medium;
    this.dynScale = 1; // dynamic resolution: fraction of the quality's pixel ratio actually rendered (UI is DOM: stays crisp)
  }

  /** Pixel ratio for the 3D buffer: quality cap x dynamic-resolution scale. */
  pixelRatio() { return Math.max(0.5, Math.min(devicePixelRatio, this.quality.dpr) * this.dynScale); }

  /** Lowest dynamic-resolution scale: the quality's floor, but never under 0.85 buffer px per CSS px (on a 1x display
   *  the governor has almost nothing to give; on retina it can trade the surplus density). */
  dynFloor() { const base = Math.min(devicePixelRatio, this.quality.dpr); return Math.min(1, Math.max(this.quality.minScale ?? 0.7, 0.85 / base)); }

  /** Dynamic resolution step (called by the frame-rate governor). Returns true if the scale changed. */
  setDynScale(k) {
    k = Math.round(THREE.MathUtils.clamp(k, this.dynFloor(), 1) * 100) / 100;
    if (k === this.dynScale) return false;
    this.dynScale = k; this.renderer.setPixelRatio(this.pixelRatio()); this.resize();
    return true;
  }

  setup(scene, camera, qualityName) {
    this.scene = scene; this.camera = camera;
    const r = this.renderer;
    this.composer = new EffectComposer(r, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 0, depthBuffer: false }));
    this.scenePass = new ScenePass(scene, camera);
    const depth = this.scenePass.rt.depthTexture;
    // GTAO reuses the main depth (normals reconstructed from it) instead of re-rendering the whole scene
    this.gtao = new GTAOPass(scene, camera, 1, 1, { depthTexture: depth });
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.4, thickness: 1.5, scale: 1, samples: 10 });
    this.gtao.updatePdMaterial?.({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 12 });
    this.scenePass.ao = this.gtao;
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.6, 1.4);
    this.tiltH = new ShaderPass(TiltShader(true)); this.tiltV = new ShaderPass(TiltShader(false));
    this.tiltH.uniforms.tDepth.value = depth;
    this.grade = new ShaderPass(GradeShader);
    this.output = new OutputPass();
    this.smaa = new SMAAPass();
    for (const p of [this.grade, this.tiltH, this.tiltV]) { p.material.depthTest = false; p.material.depthWrite = false; }
    for (const p of [this.scenePass, this.bloom, this.grade, this.tiltH, this.tiltV, this.output, this.smaa]) this.composer.addPass(p);
    this.setQuality(qualityName);
    addEventListener('resize', () => this.resize());
  }

  setQuality(name) {
    this.qualityName = QUALITY[name] ? name : 'medium';
    const q = (this.quality = QUALITY[this.qualityName]);
    this.dynScale = 1; this.renderer.setPixelRatio(this.pixelRatio());
    this.gtao.enabled = q.gtao; this.bloom.enabled = q.bloom; this.smaa.enabled = q.smaa;
    this.tiltEnabled = q.tilt; this.tiltH.enabled = this.tiltV.enabled = q.tilt;
    this.resize();
  }

  /** Per-frame tilt-shift parameters from the camera (zoom, pitch). Blur is sized relative to the
   *  drawing-buffer height, so it looks identical at any window size or pixel ratio. */
  updateTilt(cam, on) {
    const run = this.tiltEnabled && on;
    this.tiltH.enabled = this.tiltV.enabled = run;
    if (!run) return;
    const zoomK = THREE.MathUtils.smoothstep(Math.log(cam.view), Math.log(16), Math.log(110));
    const hPx = this.tiltH.uniforms.uRes.value.y;
    const u = this.tiltH.uniforms;
    // near-zero when zoomed right in (a close-up reads as a real street), full miniature when wide
    const closeK = THREE.MathUtils.smoothstep(cam.view, 19, 36);
    u.uMax.value = hPx * (0.0055 * closeK + 0.0056 * zoomK); // gentler at wide zoom so haze & shadows stay readable
    u.uBand.value = 0.15 - 0.06 * zoomK; u.uFall.value = 0.3 - 0.04 * zoomK;
    u.uNear.value = cam.cam.near; u.uFar.value = cam.cam.far; u.uZf.value = cam.distance;
    u.uView.value = cam.view; u.uSinE.value = Math.sin(cam.elev); u.uCosE.value = Math.cos(cam.elev);
    for (const k of ['uMax', 'uBand', 'uFall']) this.tiltV.uniforms[k].value = u[k].value;
  }

  resize() {
    const w = innerWidth, h = innerHeight, pr = this.renderer.getPixelRatio();
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(pr); this.composer.setSize(w, h);
    const bw = Math.floor(w * pr), bh = Math.floor(h * pr);
    this.grade.uniforms.uRes.value.set(bw, bh);
    for (const t of [this.tiltH, this.tiltV]) t.uniforms.uRes.value.set(bw, bh);
    if (this.gtao) this.gtao.setSize(Math.round(bw * 0.5), Math.round(bh * 0.5)); // half-res AO
    this.onResize?.(w, h);
  }

  render() { this.composer.render(); }
}
