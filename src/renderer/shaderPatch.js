import * as THREE from 'three';

// Global uniforms shared by every world material (one patch, zero extra draw calls).
export const G = {
  uTime: { value: 0 },
  uWind: { value: 0.4 },
  uCloud: { value: 0.35 },
  uCloudOffset: { value: new THREE.Vector2() },
  uWet: { value: 0 },
};

// three's light loop with the cloud shadow applied to directional lights only (inlined so it can be edited)
const LIGHTS_BEGIN = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getDirectionalLightInfo( directionalLight, directLight );',
  'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= lalaCloud;');

const NOISE = /* glsl */`
uniform float uTime; uniform float uWind; uniform float uCloud; uniform vec2 uCloudOffset; uniform float uWet;
varying vec3 vLalaWorld;
// sine-free hash (Hoskins): same look, far cheaper than sin() on mobile/Apple GPUs (x16 per fbm)
float lalaHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float lalaNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(lalaHash(i), lalaHash(i+vec2(1,0)), f.x), mix(lalaHash(i+vec2(0,1)), lalaHash(i+vec2(1,1)), f.x), f.y); }
float lalaFbm(vec2 p){ float v=0.0, a=0.5; for(int i=0;i<4;i++){ v+=a*lalaNoise(p); p*=2.03; a*=0.5; } return v; }
`;

/**
 * Patches a material in place. opts.sway (0..1) enables wind sway scaled by local height;
 * opts.wet enables rain darkening/gloss (ground & roofs).
 */
export function patchMaterial(mat, opts = {}) {
  if (mat.userData.lalaPatched) return mat;
  mat.userData.lalaPatched = true;
  const sway = opts.sway || 0;
  const wet = opts.wet ? 1 : 0;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, r) => {
    prev?.call(mat, shader, r);
    Object.assign(shader.uniforms, G);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${NOISE}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 lalaBase = instanceMatrix[3].xyz;
        #else
          vec3 lalaBase = vec3(modelMatrix[3].xyz);
        #endif
        ${sway > 0 ? `{
          float gust = 0.6 + 0.4 * sin(uTime * 0.37 + lalaBase.x * 0.05);
          #ifdef USE_INSTANCING
            // instanced vegetation: local height above the model base drives the bend
            float h = clamp(transformed.y, 0.0, 3.0);
            float ph = uTime * 1.6 + lalaBase.x * 0.21 + lalaBase.z * 0.17;
            float amt = min(${sway.toFixed(3)} * uWind * gust * h * h, 0.25);
          #else
            // baked (world-space) geometry: small flutter only — never height-scaled
            float ph = uTime * 2.3 + transformed.x * 0.7 + transformed.z * 0.5;
            float amt = min(${sway.toFixed(3)}, 1.0) * uWind * gust * 0.035;
          #endif
          transformed.x += sin(ph) * amt;
          transformed.z += cos(ph * 0.83) * amt * 0.7;
        }` : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        {
          vec4 lw = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            lw = instanceMatrix * lw;
          #endif
          #ifdef USE_SKINNING
            lw = vec4(transformed, 1.0);
          #endif
          vLalaWorld = (modelMatrix * lw).xyz;
        }`);
    let fs = shader.fragmentShader.replace('#include <common>', `#include <common>\n${NOISE}`);
    if (wet) {
      const physical = fs.includes('#include <lights_physical_fragment>');
      const WET = /* glsl */`
        {
          // rain: everything darkens and turns glossy; flat ground also collects puddles (near-mirror,
          // so they pick up the sky by day and the lamps at night)
          float lalaUp = ${physical ? 'clamp(dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)), 0.0, 1.0)' : '1.0'};
          float lalaPud = uWet > 0.001 ? uWet * smoothstep(0.9, 0.98, lalaUp) * smoothstep(0.56, 0.66, lalaFbm(vLalaWorld.xz * 0.16 + 7.3)) : 0.0; // dry: skip the fbm
          float lalaW = uWet * (0.6 + 0.4 * lalaUp);
          diffuseColor.rgb *= 1.0 - 0.3 * lalaW - 0.12 * lalaPud;
          ${physical ? 'roughnessFactor = mix(mix(roughnessFactor, 0.2, lalaW * 0.85), 0.04, lalaPud);' : ''}
        }`;
      fs = physical ? fs.replace('#include <lights_physical_fragment>', `${WET}\n#include <lights_physical_fragment>`)
        : fs.replace('#include <color_fragment>', `#include <color_fragment>\n${WET}`);
    }
    // drifting cloud shadows: attenuate the sun/moon only (street lamps & other point lights are unaffected)
    fs = fs.replace('#include <lights_fragment_begin>', `
      float lalaCloud = uCloud > 0.001 ? 1.0 - uCloud * smoothstep(0.42, 0.7, lalaFbm(vLalaWorld.xz * 0.011 + uCloudOffset)) * 0.75 : 1.0;
      ${LIGHTS_BEGIN}`);
    shader.fragmentShader = fs;
  };
  const key = `lala-${sway}-${wet}`;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = () => key + (prevKey ? prevKey.call(mat) : '');
  return mat;
}
