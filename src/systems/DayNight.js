import * as THREE from 'three';
import { nightMaterials } from '../renderer/materials.js';
import { waterUniforms } from '../world/Water.js';

// Keyframed light palette over 24h.
//  sun/si   key-light colour & intensity while the sun is up (faded by its elevation near the horizon)
//  mi       moonlight intensity (only non-zero while the sun is down, so the key light never jumps)
//  sky/gnd  hemisphere colours (gnd is also the bounce light painted into the env's lower hemisphere)
//  hi       hemisphere intensity           fog   aerial haze / background colour
//  exp      tone-mapping exposure           env   sky fill (normalised HDRI, same units at every hour)
//  et       sky tint                        w     HDRI weights [day, dusk, night] (cross-faded, never switched)
//  night    0 day … 1 night (drives windows, lanterns, lamps)
const KEYS = [
  { h: 0, sun: '#ffd2a0', si: 0, mi: 0.65, sky: '#34467a', gnd: '#2a2634', hi: 0.5, fog: '#172036', exp: 1.32, env: 0.24, et: '#8a9ae0', w: [0, 0, 1], night: 1 },
  { h: 4.4, sun: '#ffd2a0', si: 0, mi: 0.62, sky: '#34467a', gnd: '#2a2634', hi: 0.5, fog: '#1a2440', exp: 1.32, env: 0.24, et: '#8a9ae0', w: [0, 0, 1], night: 1 },
  { h: 5.4, sun: '#ff8c5a', si: 0, mi: 0, sky: '#6a6aa0', gnd: '#3a3038', hi: 0.45, fog: '#5c5a84', exp: 1.26, env: 0.34, et: '#a4a8f0', w: [0, 0.45, 0.55], night: 0.75 },
  { h: 6.0, sun: '#ff8a4c', si: 3.0, mi: 0, sky: '#d0a2a8', gnd: '#6a4a44', hi: 0.4, fog: '#e4aa92', exp: 1.14, env: 0.42, et: '#d8d0f4', w: [0, 1, 0], night: 0.35 },
  { h: 6.8, sun: '#ffb070', si: 3.4, mi: 0, sky: '#b4c2e0', gnd: '#8a6a50', hi: 0.34, fog: '#efcfb0', exp: 1.06, env: 0.46, et: '#eef0ff', w: [0.35, 0.65, 0], night: 0.06 },
  { h: 8.2, sun: '#ffdcb0', si: 3.6, mi: 0, sky: '#a4c4ea', gnd: '#8f7a5e', hi: 0.3, fog: '#e3e4dc', exp: 1.0, env: 0.48, et: '#fff8f0', w: [1, 0, 0], night: 0 },
  { h: 12, sun: '#fff4e4', si: 3.75, mi: 0, sky: '#9ec0ea', gnd: '#8f7a5e', hi: 0.3, fog: '#dce6ee', exp: 0.98, env: 0.48, et: '#ffffff', w: [1, 0, 0], night: 0 },
  { h: 15.6, sun: '#ffe6bc', si: 3.7, mi: 0, sky: '#a2bee0', gnd: '#94785a', hi: 0.3, fog: '#e6e0d0', exp: 1.0, env: 0.47, et: '#fff6ea', w: [1, 0, 0], night: 0 },
  { h: 17.2, sun: '#ffbc70', si: 4.1, mi: 0, sky: '#b0b4d4', gnd: '#94704e', hi: 0.32, fog: '#f0cc9c', exp: 1.04, env: 0.28, et: '#e8ecff', w: [0.45, 0.55, 0], night: 0 },
  { h: 18.1, sun: '#ff8a3a', si: 6.0, mi: 0, sky: '#b4909e', gnd: '#7e4e38', hi: 0.3, fog: '#f2a26e', exp: 1.1, env: 0.2, et: '#c4ccff', w: [0, 1, 0], night: 0.12 },
  { h: 18.65, sun: '#ff5a30', si: 3.0, mi: 0, sky: '#9a7f9c', gnd: '#5a3a36', hi: 0.4, fog: '#cf8c78', exp: 1.22, env: 0.4, et: '#ffc8b4', w: [0, 1, 0], night: 0.38 },
  { h: 19.3, sun: '#ff6038', si: 0, mi: 0, sky: '#4e5c9c', gnd: '#30283c', hi: 0.5, fog: '#3e4a80', exp: 1.28, env: 0.34, et: '#8ea2ff', w: [0, 0.5, 0.5], night: 0.8 },
  { h: 20.3, sun: '#ffd2a0', si: 0, mi: 0.65, sky: '#34467a', gnd: '#2a2634', hi: 0.5, fog: '#192340', exp: 1.32, env: 0.24, et: '#8a9ae0', w: [0, 0, 1], night: 1 },
  { h: 24, sun: '#ffd2a0', si: 0, mi: 0.65, sky: '#34467a', gnd: '#2a2634', hi: 0.5, fog: '#172036', exp: 1.32, env: 0.24, et: '#8a9ae0', w: [0, 0, 1], night: 1 },
];
const C = (s) => new THREE.Color(s);
const PRE = KEYS.map((k) => ({ ...k, sun: C(k.sun), sky: C(k.sky), gnd: C(k.gnd), fog: C(k.fog), et: C(k.et) }));
const MOON_COL = C('#a9c0ff');
const MOON_DIR = new THREE.Vector3(0.62, 0.74, -0.26).normalize(); // from screen-right: cross-light to the day sun
const GREY_SKY = C('#c4cad2'), GREY_SKY_N = C('#4a5264'), GREY_FOG = C('#b4bcc4'), GREY_FOG_N = C('#262d3c');
const DEEP_DAY = C('#0a5a7c'), DEEP_NIGHT = C('#061a2a'), SHALLOW_DAY = C('#2cc4d2'), SHALLOW_NIGHT = C('#123c4c');
// open sea around the island: clearer, more tropical blues
const SEA_DEEP_DAY = C('#0a5d99'), SEA_DEEP_NIGHT = C('#04162c'), SEA_SHALLOW_DAY = C('#2fd8e0'), SEA_SHALLOW_NIGHT = C('#0f3a4e');
// Sun azimuth (deg from +x toward +z) over the day. The camera looks from az 45°, so the path is shaped to
// side-light the town: morning sun from screen-right (shadows fall left), passing behind the camera only
// late morning when it is high (short shadows), then sweeping to screen-left for long golden evenings.
const AZ = [[0, -40], [0.2, -10], [0.4, 45], [0.55, 90], [0.8, 125], [1, 150]];
function sunAzimuth(d) {
  d = THREE.MathUtils.clamp(d, 0, 1); let i = 0; while (i < AZ.length - 2 && AZ[i + 1][0] < d) i++;
  const [d0, a0] = AZ[i], [d1, a1] = AZ[i + 1]; return a0 + (a1 - a0) * ((d - d0) / (d1 - d0));
}
const RISE = 5.6, SET_LEN = 13.2; // sun path parameter (crosses the horizon ≈ 5.9h and ≈ 18.5h)
const _t = new THREE.Color(), _t2 = new THREE.Color(), _g = new THREE.Color(), _fog = new THREE.Color(), _w = new THREE.Vector3();
const TINT_GREY = C('#eef0f4'), TINT_GREY_N = C('#9aa4c0');
const ss = THREE.MathUtils.smoothstep, D2R = THREE.MathUtils.degToRad;

export class DayNight {
  constructor({ lighting, scene, renderer, grade }) {
    Object.assign(this, { lighting, scene, renderer, grade });
    this.hour = 7.25; this.day = 1;
    this.secondsPerHour = 30; // 1 in-game day = 12 real minutes at timeScale 1
    this.timeScale = 1;
    this.fog = new THREE.Fog('#cfdde8', 120, 420);
    scene.fog = this.fog; scene.background = new THREE.Color('#cfdde8');
    this.cur = { sun: new THREE.Color(), sky: new THREE.Color(), gnd: new THREE.Color(), fog: new THREE.Color(), et: new THREE.Color() };
    this.night = 0; this.sunUp = 1;
    this.envMirror = false; // verified with a chrome probe sphere: HDRI glow lands on the sun-lit side
  }

  get timeString() { const h = Math.floor(this.hour), m = Math.floor((this.hour % 1) * 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; }
  get period() { const h = this.hour; return h < 5 ? 'Night' : h < 7 ? 'Dawn' : h < 11 ? 'Morning' : h < 14 ? 'Midday' : h < 17.5 ? 'Afternoon' : h < 19.5 ? 'Dusk' : 'Night'; }

  update(dt, weather) {
    this.hour += (dt * this.timeScale) / this.secondsPerHour;
    if (this.hour >= 24) { this.hour -= 24; this.day++; }
    if (this.hour < 0) this.hour += 24;
    const h = this.hour;
    let i = 0; while (i < PRE.length - 2 && PRE[i + 1].h < h) i++;
    const a = PRE[i], b = PRE[i + 1]; const t = THREE.MathUtils.clamp((h - a.h) / (b.h - a.h), 0, 1);
    const c = this.cur;
    for (const k of ['sun', 'sky', 'gnd', 'fog', 'et']) c[k].copy(a[k]).lerp(b[k], t);
    const lerp = (k) => a[k] + (b[k] - a[k]) * t;
    const overcast = weather?.overcast ?? 0, rain = weather?.rain ?? 0;
    this.night = lerp('night');
    const n = ss(this.night, 0.25, 0.75);
    const L = this.lighting;

    // ---- key light: art-directed sun path (rises east, swings through the south so light comes from
    // screen-left; elevation capped at ~52° so shadows stay long), then moonlight from screen-right.
    const day = (h - RISE) / SET_LEN;
    const elDeg = -4 + 56 * Math.sin(Math.PI * THREE.MathUtils.clamp(day, -0.1, 1.1));
    const sunUp = ss(elDeg, -1, 5) * (day > -0.1 && day < 1.1 ? 1 : 0);
    this.sunUp = sunUp;
    const si = lerp('si') * sunUp, mi = lerp('mi');
    if (si >= mi && day > -0.1 && day < 1.1) {
      const el = D2R(Math.max(elDeg, 4)), az = D2R(sunAzimuth(day)); // azimuth from east (+x) toward south (+z)
      L.sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).normalize();
      L.sun.color.copy(c.sun);
    } else {
      L.sunDir.copy(MOON_DIR);
      L.sun.color.copy(MOON_COL);
    }
    // the light itself (shading + shadows) never goes flatter than ~11.5°: dawn/dusk shadows stay long but
    // finite, and the ground keeps some golden light instead of going flat
    L.shadowDir.copy(L.sunDir); if (L.shadowDir.y < 0.2) { const k = Math.sqrt((1 - 0.04) / Math.max(1e-6, 1 - L.shadowDir.y ** 2)); L.shadowDir.x *= k; L.shadowDir.z *= k; L.shadowDir.y = 0.2; }
    const key = Math.max(si, mi);
    L.sun.intensity = key * (1 - overcast * 0.72);
    L.sun.shadow.intensity = 1 - overcast * 0.55;
    // (never toggle castShadow here: it changes every program's defines and recompiles the whole town)

    // ---- fill: hemisphere bounce + blended, normalised HDRI sky
    const skyC = _t.copy(c.sky).lerp(n > 0.5 ? GREY_SKY_N : GREY_SKY, overcast * 0.7);
    L.hemi.color.copy(skyC); L.hemi.groundColor.copy(c.gnd);
    L.hemi.intensity = lerp('hi') * (1 + overcast * 0.3);
    this.scene.environmentIntensity = lerp('env') * (1 + overcast * 0.35 * (1 - n));
    _w.set(a.w[0] + (b.w[0] - a.w[0]) * t, a.w[1] + (b.w[1] - a.w[1]) * t, a.w[2] + (b.w[2] - a.w[2]) * t);
    const tint = _t2.copy(c.et).lerp(n > 0.5 ? TINT_GREY_N : TINT_GREY, overcast * 0.6);
    // lower hemisphere of the env = light bouncing off the town: brighter & warmer while the sun is up
    const ground = _g.copy(c.gnd).multiplyScalar(0.7 + 0.9 * sunUp * (1 - overcast * 0.6));
    const dirAz = Math.atan2(L.sunDir.z, L.sunDir.x);
    L.setEnvBlend(_w, tint, ground, 1 - overcast * 0.75, this.envMirror ? Math.PI - dirAz : dirAz);

    // ---- atmosphere: fog colour = background, so the world edge melts into the sky; distances set by Lighting
    const fogC = _fog.copy(c.fog).lerp(n > 0.5 ? GREY_FOG_N : GREY_FOG, overcast * 0.65);
    this.fog.color.copy(fogC); this.scene.background.copy(fogC);
    L.haze = 1 + overcast * 0.6 + rain * 0.5;
    this.renderer.toneMappingExposure = lerp('exp') * (1 - overcast * 0.05);

    // ---- night lights (windows, lanterns): on at dusk, and dimly on under heavy cloud
    const lit = Math.max(n, overcast * 0.35);
    for (const m of nightMaterials) {
      if (m.userData.manual) continue;
      const pulse = m.userData.pulse ? 0.85 + 0.15 * Math.sin(performance.now() * 0.006) : 1;
      m.emissiveIntensity = (m.userData.dayIntensity + (m.userData.nightIntensity - m.userData.dayIntensity) * lit) * pulse;
    }

    // ---- water reflects the sky: zenith colour for the body, horizon (fog) colour at grazing angles
    const wu = waterUniforms;
    wu.uSky.value.copy(skyC);
    wu.uHorizon.value.copy(fogC);
    wu.uSunDir.value.copy(L.sunDir);
    wu.uSunCol.value.copy(L.sun.color).multiplyScalar(Math.min(1.4, key * 0.35) * (1 - overcast * 0.8));
    const level = THREE.MathUtils.clamp(0.25 + 0.75 * (1 - n), 0, 1); // how much light the water body receives
    wu.uDeep.value.copy(DEEP_DAY).lerp(DEEP_NIGHT, n).lerp(_t.copy(fogC).multiplyScalar(0.35), 0.18 * level);
    wu.uShallow.value.copy(SHALLOW_DAY).lerp(SHALLOW_NIGHT, n).lerp(_t.copy(c.sun).multiplyScalar(0.5), 0.12 * sunUp * (1 - overcast));
    wu.uDeep.value.multiplyScalar(1 - overcast * 0.25); wu.uShallow.value.multiplyScalar(1 - overcast * 0.35);
    wu.uSeaDeep.value.copy(SEA_DEEP_DAY).lerp(SEA_DEEP_NIGHT, n).lerp(_t.copy(fogC).multiplyScalar(0.35), 0.04 * level + 0.25 * overcast).multiplyScalar(1 - overcast * 0.3);
    wu.uSeaShallow.value.copy(SEA_SHALLOW_DAY).lerp(SEA_SHALLOW_NIGHT, n).lerp(_t.copy(c.sun).multiplyScalar(0.5), 0.1 * sunUp * (1 - overcast)).multiplyScalar(1 - overcast * 0.4);
    // the water shader is unlit: scale it with the scene's light level so it never glows brighter than the
    // moonlit ground around it (and dims under heavy cloud)
    const wb = (1 - 0.6 * n) * (1 - overcast * 0.2);
    for (const k of ['uSky', 'uHorizon', 'uDeep', 'uShallow', 'uSeaDeep', 'uSeaShallow']) wu[k].value.multiplyScalar(wb);
    wu.uNightGlow.value = n;

    // ---- colour grade: warm golden hours, cool blue nights, muted rain
    if (this.grade) {
      const u = this.grade.uniforms;
      const warm = (Math.max(0, 1 - Math.abs(h - 18.0) / 1.5) + Math.max(0, 1 - Math.abs(h - 6.3) / 1.1) * 0.75) * (1 - overcast * 0.7);
      const blue = Math.max(0, 1 - Math.abs(h - 19.4) / 0.9) * (1 - overcast * 0.5);
      u.uGain.value.set(1 + warm * 0.08 - n * 0.03 - blue * 0.02, 1 + warm * 0.015, 1 - warm * 0.08 + n * 0.05 + blue * 0.04);
      u.uSat.value = 1.12 + warm * 0.06 - overcast * 0.24 - n * 0.05;
      u.uLift.value.set(0.004 + warm * 0.006, 0.004 + n * 0.002, 0.006 + n * 0.012 + blue * 0.006);
      u.uShadow.value.set(n > 0.5 ? '#5a6fb0' : '#7090cc');
      u.uHigh.value.set('#ffd9a8').lerp(_t.set('#ff9f6a'), Math.min(1, warm));
      u.uSplit.value = 0.12 + warm * 0.1 + n * 0.04 - overcast * 0.08;
      u.uContrast.value = 1.06 - overcast * 0.06;
    }
    return lit;
  }
}
