import * as THREE from 'three';
import { RIVER, riverZ, POND } from '../data/layout.js';
import { G } from '../renderer/shaderPatch.js';
import { terrainHeight } from './Ground.js';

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
      varying vec3 vW; varying float vEdge; varying float vDepth;
      void main(){
        vEdge = edge.x; vDepth = depth;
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
      varying vec3 vW; varying float vEdge; varying float vDepth;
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
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
}

const SURFACE_Y = -0.55;

export function buildWater(scene) {
  loadWaterTextures(import.meta.env.BASE_URL + 'assets/textures/water/');
  const group = new THREE.Group(); group.name = 'water';
  // River strip following the meander
  const segs = 340, x0 = -280, x1 = 280, across = 12;
  const pos = [], edge = [], depth = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const x = x0 + (x1 - x0) * (i / segs);
    for (let j = 0; j <= across; j++) {
      const t = j / across; const z = riverZ(x) + (t - 0.5) * 2 * RIVER.halfW;
      pos.push(x, SURFACE_Y, z); edge.push(1 - Math.abs(t - 0.5) * 2, 0);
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
  scene.add(group);
  return group;
}
