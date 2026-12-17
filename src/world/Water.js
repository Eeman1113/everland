import * as THREE from 'three';
import { RIVER, riverZ, POND } from '../data/layout.js';
import { G } from '../renderer/shaderPatch.js';
import { terrainHeight } from './Ground.js';
import { coastDistance, riverHalfWidth, RIVER_MOUTHS, rockiness, sandCover, SEA_LEVEL } from './Coast.js';
import { sandUniforms } from './Ground.js';

// Stylised water for WebGL, following the approach of "Uber Stylized Water" (MIT © 2025 MatrixRex,
// three.js port © 2026 norio — https://github.com/norio/three-stylized-water). Textures in
// public/assets/textures/water come from that repository (MIT, licence file alongside).
// Because everland's river bed is analytic, water depth is computed per vertex instead of from a
// scene depth pre-pass, which keeps the effect cheap enough for an isometric city.
export const waterUniforms = {
  uSky: { value: new THREE.Color('#a9cbe0') },
  uHorizon: { value: new THREE.Color('#dce6ee') },
  uDeep: { value: new THREE.Color('#00577f') },
  uShallow: { value: new THREE.Color('#1ccfe0') },
  uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3) },
  uSunCol: { value: new THREE.Color('#fff2d0') },
  uSeaDeep: { value: new THREE.Color('#0b5c96') },
  uSeaShallow: { value: new THREE.Color('#2fd6e2') },
  uNightGlow: { value: 0 },
  uRain: { value: 0 },
  uNormal1: { value: null }, uNormal2: { value: null }, uCaustic: { value: null }, uFoam: { value: null }, uNoise: { value: null },
};

export function loadWaterTextures(base) {
  const L = new THREE.TextureLoader();
  const load = (f) => { const t = L.load(base + f); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; return t; };
  waterUniforms.uNormal1.value = load('normal1.png'); waterUniforms.uNormal2.value = load('normal2.png');
  waterUniforms.uCaustic.value = load('caustic1.png'); waterUniforms.uFoam.value = load('foam1.png'); waterUniforms.uNoise.value = load('noise1.png');
}

function waterMaterial(flow, flowDir) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true, lights: true, // lights: only to receive the sun's shadow map
    uniforms: { ...waterUniforms, uTime: G.uTime, uFlow: { value: flow }, uFlowDir: { value: flowDir }, ...THREE.UniformsLib.fog, ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights) },
    vertexShader: /* glsl */`
      #include <common>
      #include <fog_pars_vertex>
      #include <shadowmap_pars_vertex>
      attribute vec2 edge; attribute float depth;
      varying vec3 vW; varying float vEdge; varying float vDepth; varying float vSea;
      void main(){
        vEdge = edge.x; vSea = edge.y; vDepth = depth;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);
        vW = worldPosition.xyz;
        vec4 mvPosition = viewMatrix * worldPosition;
        gl_Position = projectionMatrix * mvPosition;
        #include <shadowmap_vertex>
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      #include <common>
      #include <packing>
      #include <fog_pars_fragment>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      uniform float uTime, uFlow, uNightGlow, uRain; uniform vec2 uFlowDir;
      uniform vec3 uSky, uHorizon, uDeep, uShallow, uSunDir, uSunCol;
      uniform sampler2D uNormal1, uNormal2, uCaustic, uFoam, uNoise;
      varying vec3 vW; varying float vEdge; varying float vDepth; varying float vSea;
      vec3 nmap(sampler2D t, vec2 uv){ vec3 n = texture2D(t, uv).xyz * 2.0 - 1.0; return vec3(n.x, n.z, n.y); }
      void main(){
        vec2 p = vW.xz;
        float t = uTime;
        // surface distortion from noise, then two panning normal maps (different scales & directions)
        vec2 dist = (texture2D(uNoise, p * 0.04 + t * 0.01).rg - 0.5) * 0.06;
        vec3 n1 = nmap(uNormal1, p * 0.09 + uFlowDir * t * 0.045 * uFlow + dist);
        vec3 n2 = nmap(uNormal2, p * 0.05 - vec2(uFlowDir.y, -uFlowDir.x) * t * 0.03 + dist);
        vec3 N = normalize(vec3(0.0, 1.0, 0.0) + vec3(n1.x + n2.x, 0.0, n1.z + n2.z) * 0.55);
        if (uRain > 0.0) { float r = texture2D(uNoise, p * 0.6 + t * 1.7).r; N.xz += (r - 0.5) * uRain * 0.6; N = normalize(N); }
        // depth-based colour: ws = 1 at the shore, 0 in deep water (world-space exponential falloff)
        float ws = clamp(exp(-max(vDepth, 0.0) / 0.55), 0.0, 1.0);
        // the sun's shadow (bridges, piers, trees, buildings) darkens the water body, caustics and glints
        float sh = mix(1.0, getShadowMask(), 1.0 - uNightGlow * 0.6);
        vec3 col = mix(uDeep, uShallow, ws) * mix(0.55, 1.0, sh);
        float alpha = mix(0.88, 0.32, ws);
        // caustics shimmering on the bed, strongest in the shallows
        vec2 cuv = p * 0.16 + dist * 3.0;
        float c = min(texture2D(uCaustic, cuv + vec2(t * 0.03, t * 0.02)).r, texture2D(uCaustic, cuv * 1.13 - vec2(t * 0.025, -t * 0.018)).r);
        col += vec3(0.7, 1.0, 0.95) * c * (0.15 + ws * 0.9) * (1.0 - uNightGlow * 0.8) * sh;
        // reflection: fresnel towards the sky colour
        // (ortho camera: use the true view direction, not cameraPosition - vW, which is meaningless)
        vec3 V = normalize(vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z));
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
        // the reflected ray climbs from the horizon (fog colour) toward the zenith as ripples tilt it
        vec3 R = reflect(-V, N);
        vec3 skyR = mix(uHorizon, uSky, smoothstep(0.05, 0.6, R.y));
        float refl = 0.12 + fres * 0.6;
        col = mix(col, skyR, refl);
        alpha = max(alpha, refl * 0.85);
        // stylised specular: hard-edged sun glints
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 380.0);
        spec = smoothstep(0.35, 0.6, spec) * 2.2;
        // broad sun sheen (wide lobe) so low golden sun paints a glow path, not only sparkles
        spec += pow(max(dot(N, H), 0.0), 24.0) * 0.18;
        spec *= sh;
        col += uSunCol * spec; alpha = max(alpha, spec);
        // surface foam patches + animated shoreline foam bands
        float foamTex = texture2D(uFoam, p * 0.12 + vec2(t * 0.01, t * 0.012)).r;
        float shore = smoothstep(0.1, 0.0, vEdge);
        float bands = smoothstep(0.7, 0.95, sin(vEdge * 46.0 - t * 1.4) * 0.5 + 0.5) * smoothstep(0.16, 0.02, vEdge);
        float foam = max(step(1.0 - shore * 0.9, foamTex), bands * step(0.45, foamTex));
        foam = max(foam * 0.7, smoothstep(0.02, 0.0, vEdge) * 0.8);
        col = mix(col, vec3(0.97, 1.0, 1.0), foam * 0.7);
        alpha = max(alpha, foam * 0.9);
        // night: warm city light scattered on the surface
        float glint = texture2D(uNoise, p * 0.08 - t * 0.02).r;
        col += vec3(1.0, 0.72, 0.42) * uNightGlow * (0.05 + 0.1 * smoothstep(0.55, 0.9, glint * (0.6 + 0.8 * abs(N.x + N.z))));
        // river mouths: the river fades out over the ocean, which takes over seamlessly
        gl_FragColor = vec4(col, alpha * (1.0 - vSea));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
}

const SURFACE_Y = -0.55;

export function buildWater(scene, coastData = null) { // coastData: coastTextureData() from the boot worker
  loadWaterTextures(import.meta.env.BASE_URL + 'assets/textures/water/');
  const group = new THREE.Group(); group.name = 'water';
  // River strip following the meander
  // runs from mouth to mouth, a little past the waterline at each end (the ocean takes over there)
  const x0 = RIVER_MOUTHS[0].x - 24, x1 = RIVER_MOUTHS[1].x + 24, segs = Math.round((x1 - x0) / 1.6), across = 12;
  const pos = [], edge = [], depth = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const x = x0 + (x1 - x0) * (i / segs);
    for (let j = 0; j <= across; j++) {
      const t = j / across; const z = riverZ(x) + (t - 0.5) * 2 * (Math.abs(x) < 225 ? RIVER.halfW : riverHalfWidth(x));
      const cd = coastDistance(x, riverZ(x)), sea = Math.min(1, Math.max(0, (26 - cd) / 34));
      pos.push(x, SURFACE_Y, z); edge.push(1 - Math.abs(t - 0.5) * 2, sea * sea * (3 - 2 * sea));
      depth.push(SURFACE_Y - terrainHeight(x, z));
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < across; j++) { const a = i * (across + 1) + j, b = a + across + 1; idx.push(a, a + 1, b, a + 1, b + 1, b); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('edge', new THREE.Float32BufferAttribute(edge, 2));
  g.setAttribute('depth', new THREE.Float32BufferAttribute(depth, 1));
  g.setIndex(idx);
  const river = new THREE.Mesh(g, waterMaterial(1.0, new THREE.Vector2(1, 0))); river.renderOrder = 2; river.receiveShadow = true;
  group.add(river);
  // Koi pond (ellipse)
  const pg = new THREE.CircleGeometry(1, 64, 0, Math.PI * 2); pg.rotateX(-Math.PI / 2);
  const n = pg.attributes.position.count; const e = new Float32Array(n * 2), dp = new Float32Array(n);
  pg.scale(POND.rx, 1, POND.rz); pg.translate(POND.x, -0.45, POND.z);
  for (let v = 0; v < n; v++) {
    const x = pg.attributes.position.getX(v), z = pg.attributes.position.getZ(v);
    e[v * 2] = 1 - Math.hypot((x - POND.x) / POND.rx, (z - POND.z) / POND.rz);
    dp[v] = -0.45 - terrainHeight(x, z);
  }
  pg.setAttribute('edge', new THREE.BufferAttribute(e, 2)); pg.setAttribute('depth', new THREE.BufferAttribute(dp, 1));
  const pond = new THREE.Mesh(pg, waterMaterial(0.15, new THREE.Vector2(0.6, 0.8))); pond.renderOrder = 2; pond.receiveShadow = true;
  group.add(pond);
  group.add(buildOcean(coastData));
  scene.add(group);
  return group;
}

// =====================================================================================================
// OCEAN — one draw call. GLSL re-implementation (for WebGLRenderer) of the techniques in
// norio/three-stylized-water (MIT): world-space depth colour (analytic, from a baked coast/bed texture
// instead of a depth pre-pass), two-direction panning normal maps blended by pixel footprint ("distance"
// blend) with noise-warped UVs and macro variation, Gerstner waves, stylised hard specular, fresnel sky
// reflection, parallax caustics on the sea bed, refraction-like distortion of the (shader-drawn) sand bed,
// intersection foam, shoreline wave bands rolling in, swash running up the beach, and sparkles.
// =====================================================================================================
// covers the island + ~250 m of sea (the reclaimed south coast reaches z ≈ 500): ≈ 2.25 m / texel
const COAST_TEX = { nx: 512, nz: 600, minX: -576, minZ: -600, spanX: 1152, spanZ: 1350 };

/** RGBA half-float: R = coastDistance (±60 m), G = bed height, B = rockiness, A = sand cover. */
export function coastTextureData() {
  const { nx, nz, minX, minZ, spanX, spanZ } = COAST_TEX, data = new Uint16Array(nx * nz * 4), h = THREE.DataUtils.toHalfFloat;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = minX + ((i + 0.5) / nx) * spanX, z = minZ + ((j + 0.5) / nz) * spanZ, cd = coastDistance(x, z), k = (j * nx + i) * 4;
    const skip = cd > (Math.abs(z - riverZ(x)) < RIVER.halfW + 9 ? 44 : 16); // island interior (but keep the estuaries)
    const bed = skip ? 1 : terrainHeight(x, z);
    data[k] = h(Math.max(-60, Math.min(60, cd))); data[k + 1] = h(Math.max(-14, Math.min(8, bed)));
    data[k + 2] = h(skip ? 0 : rockiness(x, z)); data[k + 3] = h(skip ? 0 : sandCover(x, z));
  }
  return data;
}
function coastTexture(data) {
  const t = new THREE.DataTexture(data, COAST_TEX.nx, COAST_TEX.nz, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true;
  return t;
}

/** Tensor-product grid lines: 3.5 m near the island, growing geometrically to the horizon (no T-junctions). */
function gridLines(inner = 480, step = 3.5, outer = 900, lo = -inner) {
  const v = []; for (let x = lo; x <= inner + 1e-6; x += step) v.push(x);
  let s = step, x = inner; while (x < outer) { s *= 1.22; x = Math.min(outer, x + s); v.push(x); }
  s = step; x = lo; while (x > -outer) { s *= 1.22; x = Math.max(-outer, x - s); v.unshift(x); }
  return v;
}

// optional extra textures from the asset agent (fall back to the existing set)
const oceanTex = { uNormal3: { value: null }, uCaustic2: { value: null }, uFoam2: { value: null }, uNoise2: { value: null } };
function loadOceanExtras(base) {
  oceanTex.uNormal3.value = waterUniforms.uNormal1.value; oceanTex.uCaustic2.value = waterUniforms.uCaustic.value;
  oceanTex.uFoam2.value = waterUniforms.uFoam.value; oceanTex.uNoise2.value = waterUniforms.uNoise.value;
  const L = new THREE.TextureLoader();
  for (const [u, f] of [['uNormal3', 'normal3.png'], ['uCaustic2', 'caustic2.png'], ['uFoam2', 'foam2.png'], ['uNoise2', 'noise2.png']]) {
    L.load(base + f, (t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; oceanTex[u].value = t; }, undefined, () => {});
  }
}

export function buildOcean(coastData = null) {
  loadOceanExtras(import.meta.env.BASE_URL + 'assets/textures/water/');
  const xs = gridLines(), zs = gridLines(560, 3.5, 900, -480), nx = xs.length, nzl = zs.length, idxOf = new Int32Array(nx * nzl).fill(-1), pos = [], idx = []; // z: fine grid reaches the reclaimed south coast
  const land = new Uint8Array(nx * nzl);
  for (let j = 0; j < nzl; j++) for (let i = 0; i < nx; i++) land[j * nx + i] = coastDistance(xs[i], zs[j]) > (Math.abs(zs[j] - riverZ(xs[i])) < RIVER.halfW + 9 ? 40 : 14) ? 1 : 0; // keep the estuaries
  const vid = (i, j) => { const k = j * nx + i; if (idxOf[k] < 0) { idxOf[k] = pos.length / 3; pos.push(xs[i], SEA_LEVEL, zs[j]); } return idxOf[k]; };
  for (let j = 0; j < nzl - 1; j++) for (let i = 0; i < nx - 1; i++) {
    if (land[j * nx + i] && land[j * nx + i + 1] && land[(j + 1) * nx + i] && land[(j + 1) * nx + i + 1]) continue; // island interior
    const a = vid(i, j), b = vid(i + 1, j), c = vid(i, j + 1), d = vid(i + 1, j + 1);
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1300);
  const coast = coastTexture(coastData?.length === COAST_TEX.nx * COAST_TEX.nz * 4 ? coastData : coastTextureData());
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true, lights: true,
    uniforms: {
      ...waterUniforms, ...oceanTex, uTime: G.uTime, uCoast: { value: coast }, uCoastRect: { value: new THREE.Vector4(COAST_TEX.minX, COAST_TEX.minZ, COAST_TEX.spanX, COAST_TEX.spanZ) },
      uSandMap: sandUniforms.uSandMap, uSandTint: sandUniforms.uSandTint,
      ...THREE.UniformsLib.fog, ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
    },
    vertexShader: /* glsl */`
      #include <common>
      #include <fog_pars_vertex>
      #include <shadowmap_pars_vertex>
      uniform sampler2D uCoast; uniform vec4 uCoastRect; uniform float uTime;
      varying vec3 vW; varying float vAmp;
      // Gerstner wave (SG_GerstnerWaveGenerator): returns displacement
      vec3 gerstner(vec2 p, vec2 dir, float len, float amp, float spd, float q, float t) {
        float k = 6.283185 / len, w = sqrt(9.8 * k), ph = dot(p, dir) * k - w * t * spd;
        return vec3(-dir.x * q * amp * sin(ph), amp * cos(ph), -dir.y * q * amp * sin(ph));
      }
      void main(){
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vec4 c = texture2D(uCoast, (worldPosition.xz - uCoastRect.xy) / uCoastRect.zw);
        float depth = ${SEA_LEVEL.toFixed(2)} - c.g;
        float far = max(abs(worldPosition.x), abs(worldPosition.z));
        vAmp = smoothstep(0.4, 5.0, depth) * (1.0 - smoothstep(430.0, 520.0, far));
        vec2 p = worldPosition.xz; float t = uTime;
        vec3 d = gerstner(p, vec2(0.8, 0.6), 34.0, 0.16, 0.55, 0.7, t) + gerstner(p, vec2(-0.32, 0.947), 21.0, 0.09, 0.6, 0.7, t)
               + gerstner(p, vec2(0.95, -0.31), 13.0, 0.045, 0.7, 0.6, t);
        worldPosition.xyz += d * vAmp;
        // the swash sheet hugs the sand of the beach so it can run up it
        if (c.g > ${(SEA_LEVEL - 0.45).toFixed(2)} && c.g < ${(SEA_LEVEL + 0.6).toFixed(2)}) worldPosition.y = max(worldPosition.y, c.g + 0.05);
        vW = worldPosition.xyz;
        vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);
        vec4 mvPosition = viewMatrix * worldPosition;
        gl_Position = projectionMatrix * mvPosition;
        #include <shadowmap_vertex>
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      #include <common>
      #include <packing>
      #include <fog_pars_fragment>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      uniform float uTime, uNightGlow, uRain;
      uniform vec3 uSky, uHorizon, uSeaDeep, uSeaShallow, uSunDir, uSunCol, uSandTint;
      uniform sampler2D uNormal1, uNormal2, uNormal3, uCaustic, uCaustic2, uFoam, uFoam2, uNoise, uNoise2, uCoast, uSandMap;
      uniform vec4 uCoastRect;
      varying vec3 vW; varying float vAmp;
      const float SEA = ${SEA_LEVEL.toFixed(2)};
      vec2 nmap(sampler2D t, vec2 uv){ return texture2D(t, uv).xy * 2.0 - 1.0; } // tangent-space xy slope
      vec2 gerstSlope(vec2 p, vec2 dir, float len, float amp, float spd, float t) {
        float k = 6.283185 / len, w = sqrt(9.8 * k), ph = dot(p, dir) * k - w * t * spd;
        return dir * (k * amp * sin(ph));
      }
      void main(){
        vec2 p = vW.xz; float t = uTime;
        vec4 cs = texture2D(uCoast, (p - uCoastRect.xy) / uCoastRect.zw);
        float cd = cs.r, bed = cs.g, rock = cs.b;
        float depth = max(vW.y - bed, 0.0);
        float fw = length(fwidth(p));                    // metres per pixel → detail / distance blend
        float fine = 1.0 - smoothstep(0.09, 0.4, fw);
        // ---- macro variation + noise-warped UVs (never one tile repeated)
        vec4 macro = texture2D(uNoise2, p * 0.0019 + vec2(0.13, 0.71));
        float region = macro.r;
        vec2 warp = (texture2D(uNoise, p * 0.0105 + t * vec2(0.0031, 0.0019)).rg - 0.5) * 9.0;
        vec2 q = p + warp;
        const mat2 R1 = mat2(0.799, -0.602, 0.602, 0.799), R2 = mat2(0.391, 0.921, -0.921, 0.391);
        // ---- normals: two-direction panning pairs at four scales, footprint-blended
        vec2 nA = nmap(uNormal1, q * 0.105 + vec2(0.021, 0.013) * t);
        vec2 nB = nmap(uNormal2, q * 0.072 - vec2(0.010, 0.019) * t);
        vec2 nC = nmap(uNormal3, R1 * q * 0.033 + vec2(-0.0065, 0.0042) * t);
        vec2 nD = nmap(uNormal2, R2 * q * 0.0155 + vec2(0.0032, 0.0051) * t);
        float shallowCalm = mix(0.35, 1.0, smoothstep(0.0, 2.5, depth));
        vec2 slope = ((nA + nB) * 0.5 * mix(0.28, 0.6, region) * fine + nC * mix(0.42, 0.24, region) + nD * mix(0.2, 0.34, macro.g)) * shallowCalm;
        slope += (gerstSlope(p, vec2(0.8, 0.6), 34.0, 0.16, 0.55, t) + gerstSlope(p, vec2(-0.32, 0.947), 21.0, 0.09, 0.6, t)
                + gerstSlope(p, vec2(0.95, -0.31), 13.0, 0.045, 0.7, t)) * vAmp;
        if (uRain > 0.0) { float r = texture2D(uNoise, p * 0.6 + t * 1.7).r; slope += (r - 0.5) * uRain * 0.7 * fine; }
        vec3 N = normalize(vec3(slope.x, 1.0, slope.y));
        vec3 V = normalize(vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z)); // ortho view direction
        // shadow casters only stand on the island: skip the PCF lookups out at sea (coherent branch)
        float sh = 1.0;
        if (cd > -45.0) sh = mix(1.0, getShadowMask(), 1.0 - uNightGlow * 0.6);
        float day = 1.0 - uNightGlow;
        // ---- swash: water runs up the beach and drains back, phase varies along the coast
        vec4 sN = texture2D(uNoise, p * 0.0042 + 0.37);
        float ph = sN.r * 2.2 + sN.g * 0.35;
        float cyc = fract(t * 0.105 + ph);
        float reach = (1.6 + 3.2 * sN.b) * (1.0 - rock);
        float sw = reach * (cyc < 0.25 ? smoothstep(0.0, 0.25, cyc) : 1.0 - smoothstep(0.25, 1.0, cyc));
        float wet = cd < sw ? 1.0 : 0.0;
        float inWater = smoothstep(sw + 0.25, sw - 0.25, cd);
        inWater = max(inWater, smoothstep(SEA - 0.02, SEA - 0.25, bed) * smoothstep(36.0, 24.0, cd)); // estuary: the sea runs up the river mouth
        // ---- depth colour (world-space exponential falloff)
        float ws = exp(-depth / 2.1);
        vec3 water = mix(uSeaDeep, uSeaShallow, ws) * (0.93 + 0.14 * region);
        water = mix(water, water * vec3(0.86, 1.08, 0.94), smoothstep(0.55, 0.8, macro.b) * 0.5); // greener patches
        // ---- sea bed drawn in the shader: parallax-projected and refraction-distorted sand / rock
        vec3 col = water; vec3 bedAlb = vec3(0.6, 0.55, 0.45);
        vec3 light = uSunCol * max(uSunDir.y, 0.0) * 0.95 * sh + uSky * 0.55 + vec3(0.04) * (1.0 - 0.8 * uNightGlow);
        if (depth < 8.0) { // the bed is invisible below ~8 m: skip it (and its caustics) in deep water
        vec2 bedP = p - V.xz / max(V.y, 0.25) * depth * 0.75 + slope * depth * 0.55;
        vec3 sand = texture2D(uSandMap, bedP * 0.25).rgb; sand = mix(vec3(dot(sand, vec3(0.3, 0.55, 0.15))), sand, 0.72) * 1.06 * uSandTint;
        bedAlb = mix(sand, vec3(0.42, 0.4, 0.37) * (0.7 + 0.6 * texture2D(uNoise, bedP * 0.08).r), rock);
        vec3 bedLit = bedAlb * light;
        // caustics (two panned samples combined with min, distorted), strongest in the shallows
        vec2 cuv = bedP * 0.3 + (texture2D(uNoise, bedP * 0.05 + t * 0.02).rg - 0.5) * 0.35;
        float ca = min(texture2D(uCaustic, cuv + vec2(0.035, 0.024) * t).r, texture2D(uCaustic2, cuv * 1.3 - vec2(0.03, -0.021) * t).r);
        bedLit += uSunCol * ca * 1.6 * smoothstep(7.0, 0.3, depth) * smoothstep(0.0, 0.25, depth) * sh * day * mix(0.35, 1.0, fine);
        vec3 T = exp(-depth * vec3(0.95, 0.52, 0.42));    // red is absorbed first
        col = bedLit * T + water * (1.0 - T);
        }
        float alpha = mix(0.0, 1.0, smoothstep(0.0, 0.22, depth));
        alpha = max(alpha, smoothstep(1.5, 7.0, depth));
        // ---- reflection: fresnel toward the sky (horizon colour at grazing angles)
        vec3 Rf = reflect(-V, N);
        vec3 skyR = mix(uHorizon, uSky, smoothstep(0.02, 0.65, Rf.y));
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
        float refl = (0.1 + 0.85 * fres) * smoothstep(0.0, 0.6, depth + 0.1);
        col = mix(col, skyR, refl);
        // ---- stylised specular (hard-edged phong) + broad sheen + sparkles
        vec3 L = normalize(uSunDir);
        float rv = max(dot(reflect(-L, N), V), 0.0);
        float spec = smoothstep(0.5, 0.65, pow(rv, 420.0)) * 2.4 + pow(rv, 22.0) * 0.22;
        float sp = texture2D(uNoise, q * 0.83 + t * vec2(0.05, 0.03)).r * texture2D(uNoise2, q * 0.61 - t * vec2(0.04, 0.06)).g;
        spec += smoothstep(0.62, 0.72, sp) * smoothstep(0.55, 0.95, pow(rv, 6.0) + 0.25) * 2.0 * fine;
        spec *= sh * smoothstep(0.05, 0.5, depth);
        col += uSunCol * spec; alpha = max(alpha, min(1.0, spec) * inWater);
        // ---- foam: intersection band at the waterline / rocks, shoreline waves rolling in, swash lip
        float fA = texture2D(uFoam, p * 0.14 + warp * 0.02 + vec2(0.012, 0.009) * t).r;
        float fB = texture2D(uFoam2, p * 0.083 - vec2(0.008, 0.013) * t).r;
        float foamTex = max(fA, fB * 0.9);
        float wsI = exp(-depth / (0.35 + rock * 0.5));
        float inter = smoothstep(0.82, 1.0, wsI + foamTex * 0.28) * step(-30.0, cd) * (cd < 0.0 || rock > 0.2 ? 1.0 : 0.0);
        float u = t * 0.105 + ph - cd / 9.0;               // crest front travels toward the shore, arrives with the swash
        float crest = pow(1.0 - fract(u), 5.0) * smoothstep(-24.0, -4.0, cd) * smoothstep(0.5, -1.5, cd) * (1.0 - rock * 0.6);
        float bands = step(1.0 - crest * 0.8, foamTex) * smoothstep(0.15, 0.5, crest);
        float lip = smoothstep(1.1, 0.0, abs(cd - sw)) * step(0.35, foamTex + 0.25) * smoothstep(0.0, 0.6, reach);
        float drain = smoothstep(sw + 0.2, sw - 1.8, cd) * smoothstep(-0.5, 1.5, cd) * step(0.62, foamTex) * (1.0 - smoothstep(0.25, 0.6, cyc)); // bubbly sheet
        float patches = step(0.93, texture2D(uFoam2, p * 0.031 + warp * 0.01 + t * 0.004).r) * smoothstep(-60.0, -10.0, cd) * 0.22 * fine;
        float foam = clamp(max(max(inter, bands * 0.85), max(lip, drain * 0.6)) + patches, 0.0, 1.0) * inWater;
        vec3 foamCol = vec3(0.96, 0.99, 1.0) * mix(0.72, 1.0, sh) * min(vec3(1.0), uSky * 0.72 + uSunCol * 0.5 * max(uSunDir.y, 0.0) + 0.05);
        col = mix(col, foamCol, foam * 0.92); alpha = max(alpha, foam * 0.95);
        // wet sand left behind by the swash: dark, glossy, fading as it drains
        float wetSand = smoothstep(reach + 0.6, sw, cd) * (1.0 - inWater) * step(-0.5, cd) * (1.0 - rock);
        col = mix(col, bedAlb * light * 0.6 + skyR * 0.12, wetSand); alpha = max(alpha * inWater, wetSand * 0.22);
        // ---- night: warm town light scattered on the water near the island
        float glint = texture2D(uNoise, p * 0.08 - t * 0.02).r;
        col += vec3(1.0, 0.72, 0.42) * uNightGlow * exp(-max(-cd, 0.0) / 70.0) * (0.01 + 0.1 * smoothstep(0.55, 0.9, glint * (0.6 + 0.8 * abs(N.x + N.z))));
        if (alpha < 0.003) discard;
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.name = 'ocean'; mesh.renderOrder = 1; mesh.receiveShadow = true; mesh.frustumCulled = false;
  mesh.userData.coastTexture = coast;
  return mesh;
}
