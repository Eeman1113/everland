import * as THREE from 'three';
import { mat, glowMat, canvasTex, roofTileTex, woodSidingTex, norenTex, JP_SANS, JP_FONT } from '../../renderer/materials.js';
import { patchMaterial } from '../../renderer/shaderPatch.js';
import { box, cyl, sph, plane, gableRoofGeo, hipRoofGeo, addGeo, rng, UNIT_BOX } from './kit.js';

// ============================================================================================
// Civic & infrastructure architecture — original procedural models in everland's cozy low-poly
// Japanese-town style. One builder per facility kind (see research/INFRA_CONTRACT.md).
//
// Every builder: (spec = { w, d, seed, variant }) => THREE.Group
//   - front faces +z, origin at the footprint centre on the ground, fits inside spec.w x spec.d
//   - userData = {
//       kind, footprint: [w, d],
//       door: Vector3          — just outside the front edge, in line with the main entrance
//       entrance: Vector3      — the visual entrance on the facade
//       staffSpots / visitorSpots: [Vector3] — in open yard / plaza space (see `blocks`)
//       vehicleBays: [{ pos, rot, kind }] — rot = yaw so the vehicle's nose faces local +z rotated by rot
//       dynamic: [Object3D]    — shutters / gates / barriers / rotors. Every mesh inside is flagged
//                                userData.dynamic so the StaticBatch skips it. Each has
//                                userData.setOpen(k 0..1) and/or userData.update(t). Use
//                                mountDynamic(group, scene) after World.put() to keep them in the scene.
//       lights: [Vector3]      — lamp / floodlight positions (for fake light pools)
//       blocks: [[minX, maxX, minZ, maxZ]] — solid building bodies only (finer than the footprint,
//                                so yards/plazas can stay walkable if the placer wants)
//       + kind-specific extras (port: quayEdge, berths; depots: tracks)
//     }
// Materials: plain mat() colours collapse into one vertex-coloured material per option set inside the
// StaticBatch, so colours are free; textured / glowing materials are cached here and shared.
// ============================================================================================

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const G0 = 0.12; // top of the ground slab
const PI = Math.PI;

// ---------------------------------------------------------------- shared material cache
const _mc = new Map();
const cached = (key, make) => { if (!_mc.has(key)) _mc.set(key, make()); return _mc.get(key); };
const METAL = { metalness: 0.4, roughness: 0.5 };
const metal = (c) => mat(c, METAL);
const metalDS = (c) => mat(c, { ...METAL, side: THREE.DoubleSide }); // vaults are open shells
const leaf = (c) => mat(c, { sway: 0.4 });
const roofMat = () => cached('roof', () => mat('#ffffff', { map: roofTileTex(), roughness: 0.6, wet: true }));
const waterMat = () => mat('#5d8c93', { roughness: 0.08, metalness: 0.3, wet: true });
const fenceMesh = () => cached('fenceMesh', () => mat('#8e9a94', { transparent: true, opacity: 0.38, side: THREE.DoubleSide, depthWrite: false }));
const lampGlow = () => cached('lamp', () => glowMat('#fff1d0', 2.6, { base: '#fff6e0', day: 0.15 }));
const redLamp = () => cached('redLamp', () => glowMat('#ff2a1a', 3.0, { base: '#d8261b', day: 0.5 }));
const greenLamp = () => cached('greenLamp', () => glowMat('#5dff8a', 2.6, { base: '#3fae5d', day: 0.4 }));
const amberLamp = () => cached('amberLamp', () => glowMat('#ffb43a', 2.6, { base: '#e0962a', day: 0.4 }));
const blueLamp = () => cached('blueLamp', () => glowMat('#5aa8ff', 2.4, { base: '#3a6fb8', day: 0.4 }));
const glassGlow = () => cached('glassGlow', () => glowMat('#ffe7c0', 1.0, { base: '#a9c3cf', day: 0.05, params: { roughness: 0.2, metalness: 0.3, side: THREE.DoubleSide } }));
const lanternGlow = () => cached('lantern', () => glowMat('#ffd89a', 2.2, { base: '#efe4cf', day: 0.2 }));
const interior = () => cached('interior', () => glowMat('#ffd9a0', 0.9, { base: '#3a3632', day: 0.0 })); // dark bay interiors, softly lit at night

// ---------------------------------------------------------------- canvas textures (cached, repeat)
const _tx = new Map();
const tex = (key, w, h, draw, repeat) => {
  if (_tx.has(key)) return _tx.get(key);
  const t = canvasTex(w, h, draw, { repeat: true }); if (repeat) t.repeat.set(...repeat); _tx.set(key, t); return t;
};
/** Window strip tile: 4 windows across one storey. Panes double as the emissive map (some dark at night). */
function winTex(kind) {
  return tex('win' + kind, 256, 64, (g, w, h) => {
    const P = {
      office: { frame: '#56616b', lit: ['#d9ecf5', '#a9c6d8'], dim: ['#5e7384', '#40525f'], pat: [1, 1, 0, 1, 1, 0, 1, 1] },
      warm: { frame: '#6b4a30', lit: ['#ffe4b0', '#f2bf78'], dim: ['#6c5a48', '#4c3e32'], pat: [1, 0, 1, 1, 1, 1, 0, 1] },
      shop: { frame: '#3c4248', lit: ['#fff4dc', '#ffe1a8'], dim: ['#fff4dc', '#ffe1a8'], pat: [1, 1, 1, 1] },
      school: { frame: '#5a6f5f', lit: ['#e4f1ee', '#bcd6d0'], dim: ['#7d938c', '#5d736c'], pat: [1, 1, 1, 0, 1, 1, 1, 1] },
      shoji: { frame: '#5a3e2a', lit: ['#fff0cf', '#f6d59a'], dim: ['#fff0cf', '#f6d59a'], pat: [1, 1, 1, 1] },
    }[kind];
    g.fillStyle = P.frame; g.fillRect(0, 0, w, h);
    const n = kind === 'shop' ? 2 : 4, pw = w / n;
    for (let i = 0; i < n; i++) {
      const on = P.pat[(i * 3 + 1) % P.pat.length], c = on ? P.lit : P.dim;
      const grd = g.createLinearGradient(0, 4, 0, h - 4); grd.addColorStop(0, c[0]); grd.addColorStop(1, c[1]);
      g.fillStyle = grd; g.fillRect(i * pw + 5, 5, pw - 10, h - 10);
      g.fillStyle = P.frame;
      if (kind === 'shop') { // shelf silhouettes behind big shop glass
        for (let s = 0; s < 3; s++) { g.globalAlpha = 0.35; g.fillRect(i * pw + 12, 20 + s * 13, pw - 24, 3); g.globalAlpha = 1; }
        for (let k = 0; k < 9; k++) { g.fillStyle = ['#e2574c', '#f2b134', '#4fa3d9', '#7cc36a'][k % 4]; g.globalAlpha = 0.5; g.fillRect(i * pw + 14 + k * 12, 13 + (k % 3) * 13, 8, 6); g.globalAlpha = 1; }
        g.fillStyle = P.frame; g.fillRect(i * pw + pw / 2 - 2, 5, 4, h - 10);
      } else if (kind === 'shoji') {
        for (let k = 1; k < 4; k++) g.fillRect(i * pw + 5 + k * (pw - 10) / 4 - 1, 5, 2, h - 10);
        g.fillRect(i * pw + 5, h / 2 - 1, pw - 10, 2);
      } else {
        g.fillRect(i * pw + pw / 2 - 1.5, 5, 3, h - 10); // mullion
        if (kind === 'warm' && on) { g.fillStyle = 'rgba(160,90,60,0.35)'; g.fillRect(i * pw + 5, 5, 12, h - 10); g.fillRect(i * pw + pw - 17, 5, 12, h - 10); }
      }
    }
  });
}
const winMat = (kind) => cached('winM' + kind, () => {
  const em = { office: '#ffe6b8', warm: '#ffd08a', shop: '#fff0d0', school: '#fff0d6', shoji: '#ffd59a' }[kind];
  return glowMat(em, kind === 'shop' ? 1.7 : 1.55, { map: winTex(kind), base: '#ffffff', day: kind === 'shop' ? 0.25 : 0.03 });
});
const _bandGeo = new Map();
/** One quad of windows (w x h) centred at x,y,z facing +z rotated by ry. pane = metres per window. */
function band(g, w, h, x, y, z, ry = 0, kind = 'office', pane = 1.6) {
  const off = ((Math.abs(x * 0.37 + z * 0.21 + y * 0.53)) % 1).toFixed(2);
  const key = `${w.toFixed(2)}|${h.toFixed(2)}|${pane}|${off}`;
  let geo = _bandGeo.get(key);
  if (!geo) {
    geo = new THREE.PlaneGeometry(w, h); const uv = geo.attributes.uv; const ru = w / (4 * pane);
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * ru + +off);
    _bandGeo.set(key, geo);
  }
  const m = new THREE.Mesh(geo, winMat(kind)); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = false; g.add(m); return m;
}
const shutterTex = () => tex('shutter', 64, 64, (g, w, h) => {
  g.fillStyle = '#e4e6e7'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 8) { g.fillStyle = '#9ea3a7'; g.fillRect(0, y + 6, w, 2); g.fillStyle = '#f6f7f7'; g.fillRect(0, y, w, 1); }
}, [1, 10]);
const shutterMat = () => cached('shut', () => mat('#eef0f1', { map: shutterTex(), metalness: 0.3, roughness: 0.55 })); // one shared material for every shutter
const corrugTex = () => tex('corrug', 64, 64, (g, w, h) => {
  g.fillStyle = '#e8e8e8'; g.fillRect(0, 0, w, h);
  for (let x = 0; x < w; x += 8) { g.fillStyle = '#b4b4b4'; g.fillRect(x + 5, 0, 3, h); g.fillStyle = '#ffffff'; g.fillRect(x, 0, 2, h); }
}, [14, 1]);
const CORRUG = ['#d6dadb', '#c9b89a', '#7fa58a']; // limited palette keeps the batch to 3 corrugated materials
const corrug = (c = CORRUG[0]) => { const h = (x) => parseInt(String(x).slice(1), 16); const best = CORRUG.reduce((b, k) => { const a = h(k), q = h(c); const dd = Math.abs((a >> 16) - (q >> 16)) + Math.abs(((a >> 8) & 255) - ((q >> 8) & 255)) + Math.abs((a & 255) - (q & 255)); return dd < b[0] ? [dd, k] : b; }, [1e9, CORRUG[0]])[1]; return cached('corr' + best, () => mat(best, { map: corrugTex(), roughness: 0.6, metalness: 0.15 })); };
const mailTex = () => tex('mail', 128, 64, (g, w, h) => {
  g.fillStyle = '#b9bec2'; g.fillRect(0, 0, w, h);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 8; c++) { g.fillStyle = '#d6dadd'; g.fillRect(c * 16 + 1, r * 21 + 1, 14, 19); g.fillStyle = '#2b2f33'; g.fillRect(c * 16 + 3, r * 21 + 5, 10, 2); g.fillStyle = '#7d858b'; g.fillRect(c * 16 + 10, r * 21 + 12, 3, 3); }
});
const shelfTex = () => tex('books', 256, 64, (g, w, h) => {
  g.fillStyle = '#5a3b26'; g.fillRect(0, 0, w, h);
  const cols = ['#b5452f', '#2f6b4f', '#2b5b8c', '#d9a441', '#7a4a86', '#e8dcc4', '#3a3a3a'];
  for (let row = 0; row < 3; row++) { let x = 2; while (x < w - 4) { const bw = 3 + ((x * 7 + row * 13) % 5); g.fillStyle = cols[(x + row * 3) % cols.length]; g.fillRect(x, row * 21 + 3, bw, 16 - ((x * 3) % 5)); x += bw + 1; } g.fillStyle = '#3b2616'; g.fillRect(0, row * 21 + 19, w, 2); }
});
const shelfMat = () => cached('shelfM', () => glowMat('#ffdca0', 1.0, { map: shelfTex(), base: '#ffffff', day: 0.12 }));
const lockerTex = () => tex('locker', 128, 64, (g, w, h) => {
  g.fillStyle = '#8fa3a0'; g.fillRect(0, 0, w, h);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) { g.fillStyle = '#c9d6d2'; g.fillRect(c * 16 + 1, r * 16 + 1, 14, 14); g.fillStyle = '#5c6e6a'; g.fillRect(c * 16 + 6, r * 16 + 7, 4, 2); }
});
function clockTex() {
  return tex('clock', 128, 128, (g, w) => {
    g.fillStyle = '#fbf6ea'; g.beginPath(); g.arc(64, 64, 60, 0, PI * 2); g.fill();
    g.strokeStyle = '#2b2b2b'; g.lineWidth = 5; g.stroke();
    for (let i = 0; i < 12; i++) { const a = (i / 12) * PI * 2; g.fillStyle = '#2b2b2b'; g.fillRect(64 + Math.sin(a) * 48 - 3, 64 - Math.cos(a) * 48 - 3, 6, 6); }
    g.lineCap = 'round'; g.lineWidth = 7; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.sin(-0.95) * 28, 64 - Math.cos(-0.95) * 28); g.stroke();
    g.lineWidth = 4; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.sin(0.85) * 44, 64 - Math.cos(0.85) * 44); g.stroke();
  });
}
const clockMat = () => cached('clockM', () => glowMat('#fff3d6', 0.9, { map: clockTex(), base: '#ffffff', day: 0.3 }));
function flagTex(kind) {
  return tex('flag' + kind, 96, 64, (g, w, h) => {
    if (kind === 'jp') { g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.fillStyle = '#bc002d'; g.beginPath(); g.arc(w / 2, h / 2, h * 0.3, 0, PI * 2); g.fill(); }
    else if (kind === 'city') { g.fillStyle = '#2f6b8f'; g.fillRect(0, 0, w, h); g.strokeStyle = '#ffffff'; g.lineWidth = 5; g.beginPath(); g.arc(w / 2, h / 2, h * 0.26, 0, PI * 2); g.stroke(); g.fillStyle = '#f6c945'; g.beginPath(); g.arc(w / 2, h / 2, h * 0.1, 0, PI * 2); g.fill(); }
    else { g.fillStyle = '#3d8a5a'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffffff'; g.fillRect(0, h * 0.42, w, h * 0.16); }
  });
}
const flagMat = (k) => cached('flagM' + k, () => mat('#ffffff', { map: flagTex(k), side: THREE.DoubleSide, sway: 0.6 }));

// ---------------------------------------------------------------- shared geometry
const CYL24 = new THREE.CylinderGeometry(0.5, 0.5, 1, 24);
const CONE8 = new THREE.ConeGeometry(0.5, 1, 8);
function cyl24(g, r, h, material, x, y, z) {
  const m = new THREE.Mesh(CYL24, typeof material === 'string' ? mat(material) : material);
  m.scale.set(r * 2, h, r * 2); m.position.set(x, y + h / 2, z); m.castShadow = true; g.add(m); return m;
}
function cone(g, r, h, material, x, y, z) {
  const m = new THREE.Mesh(CONE8, typeof material === 'string' ? mat(material) : material);
  m.scale.set(r * 2, h, r * 2); m.position.set(x, y + h / 2, z); m.castShadow = true; g.add(m); return m;
}
/** Horizontal cylinder along x (pipes, tanks). */
function hcyl(g, r, len, material, x, y, z, ry = 0) {
  const m = cyl(g, r, len, material, x, 0, z); m.rotation.set(0, ry, PI / 2); m.position.y = y; return m;
}
const _arch = new Map();
/** Barrel-vault roof: span along x, length along z, rise above y=0. */
function archGeo(span, len, rise) {
  const k = `${span}|${len}|${rise}`; if (_arch.has(k)) return _arch.get(k);
  const R = (span * span / 4 + rise * rise) / (2 * rise), half = Math.asin(Math.min(1, span / 2 / R));
  const geo = new THREE.CylinderGeometry(R, R, len, 18, 1, true, -half, half * 2);
  geo.rotateX(-PI / 2); geo.translate(0, -(R - rise), 0);
  _arch.set(k, geo); return geo;
}
/** Flat arch-segment (for vault end walls), in XY facing +z, base at y=0. */
function archEndGeo(span, rise) {
  const R = (span * span / 4 + rise * rise) / (2 * rise), half = Math.asin(Math.min(1, span / 2 / R));
  const s = new THREE.Shape(); s.moveTo(-span / 2, 0);
  for (let i = 0; i <= 16; i++) { const a = -half + (i / 16) * half * 2; s.lineTo(Math.sin(a) * R, Math.cos(a) * R - (R - rise)); }
  s.lineTo(span / 2, 0); s.lineTo(-span / 2, 0);
  return new THREE.ShapeGeometry(s, 1);
}
function mesh(g, geo, material, x = 0, y = 0, z = 0, ry = 0, cast = true) {
  const m = new THREE.Mesh(geo, typeof material === 'string' ? mat(material) : material);
  m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = cast; g.add(m); return m;
}

// ---------------------------------------------------------------- building helpers
function start(kind, w, d) {
  const g = new THREE.Group(); g.name = `civic:${kind}`;
  g.userData = { kind, footprint: [w, d], door: V(0, 0, d / 2 + 0.8), entrance: V(0, 0, d / 2), staffSpots: [], visitorSpots: [], vehicleBays: [], dynamic: [], lights: [], blocks: [] };
  return g;
}
function slab(g, w, d, color = '#bdb7ab') { box(g, w, 0.34, d, color, 0, -0.22, 0, 0, { cast: false }); }
/** Thin surface patch on the slab (asphalt, grass, dirt...). */
function pad(g, w, d, color, x = 0, z = 0, lift = 0) { return box(g, w, 0.03, d, color, x, G0 + lift, z, 0, { cast: false }); }
/** Painted line on a pad. */
function line(g, w, d, x, z, color = '#f4f4f0', lift = 0.03) { return box(g, w, 0.02, d, color, x, G0 + lift, z, 0, { cast: false }); }
function blk(g, x, z, w, d) { g.userData.blocks.push([x - w / 2, x + w / 2, z - d / 2, z + d / 2]); }
function body(g, w, h, d, color, x, z, y = G0) { const m = box(g, w, h, d, color, x, y, z); blk(g, x, z, w, d); return m; }
/**
 * Window bands + floor lines on a rectangular block. sides: string of f(ront +z) b(ack) r(ight +x) l(eft -x).
 */
function facade(g, { w, d, x = 0, z = 0, y0 = G0, floors, fh, kind = 'office', sides = 'fbrl', winH = 0.48, inset = 0.8, pane = 1.6, startFloor = 0, lines = null }) {
  for (let f = startFloor; f < floors; f++) {
    const y = y0 + f * fh + fh * 0.5 + 0.1, h = fh * winH;
    if (sides.includes('f')) band(g, w - inset * 2, h, x, y, z + d / 2 + 0.03, 0, kind, pane);
    if (sides.includes('b')) band(g, w - inset * 2, h, x, y, z - d / 2 - 0.03, PI, kind, pane);
    if (sides.includes('r')) band(g, d - inset * 2, h, x + w / 2 + 0.03, y, z, PI / 2, kind, pane);
    if (sides.includes('l')) band(g, d - inset * 2, h, x - w / 2 - 0.03, y, z, -PI / 2, kind, pane);
    if (lines && f > 0) box(g, w + 0.24, 0.22, d + 0.24, lines, x, y0 + f * fh - 0.05, z, 0, { cast: false });
  }
}
function parapet(g, w, d, x, z, y, color = '#a9a49a', h = 0.55) {
  box(g, w + 0.3, h, d + 0.3, color, x, y, z);
  box(g, w - 0.4, 0.05, d - 0.4, '#9d9a92', x, y + h - 0.03, z, 0, { cast: false }); // roof deck inside the rim
}
/** Grey roof deck just above a coloured fascia band that reaches the roof line. */
function roofCap(g, w, d, x, z, y) { box(g, w - 0.3, 0.12, d - 0.3, '#a9a59c', x, y - 0.04, z, 0, { cast: false }); }
function roofUnits(g, x, z, y, n = 3, spread = 4, seed = 1) {
  for (let i = 0; i < n; i++) { const r = Math.sin(seed * 9.1 + i * 3.7); box(g, 1.2, 0.8, 0.9, '#d9dbd8', x + (i - (n - 1) / 2) * 1.8, y, z + r * spread * 0.3); }
}
// ---------------------------------------------------------------- sign atlases
// Every civic sign / banner / nobori is drawn into a few shared canvas pages so they all merge into a
// handful of draw calls (one glowing material per page, plus a cloth twin for nobori flags).
class CivicAtlas {
  constructor(cw, ch, W = 1024, H = 2048) { Object.assign(this, { cw, ch, W, H, pages: [], keys: new Map() }); }
  page() {
    let p = this.pages[this.pages.length - 1];
    if (!p || p.n >= (this.W / this.cw) * (this.H / this.ch)) {
      const c = document.createElement('canvas'); c.width = this.W; c.height = this.H;
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      p = { c, g: c.getContext('2d'), tex, n: 0, glow: glowMat('#ffffff', 1.1, { map: tex, base: '#ffffff', day: 0.28 }), cloth: null };
      this.pages.push(p);
    }
    return p;
  }
  /** Returns { page, uv:[u0,v0,u1,v1] } for a sign of the given aspect (w/h), drawing it once per key. */
  get(key, aspect, draw) {
    if (this.keys.has(key)) return this.keys.get(key);
    const p = this.page(), i = p.n++, cols = this.W / this.cw;
    const cx = (i % cols) * this.cw, cy = Math.floor(i / cols) * this.ch;
    let w = this.cw, h = this.ch;
    if (aspect > w / h) h = Math.max(8, Math.round(w / aspect)); else w = Math.max(8, Math.round(h * aspect));
    const x = cx + (this.cw - w) / 2, y = cy + (this.ch - h) / 2;
    p.g.save(); p.g.beginPath(); p.g.rect(x, y, w, h); p.g.clip(); p.g.translate(x, y); draw(p.g, w, h); p.g.restore();
    p.tex.needsUpdate = true;
    const r = { page: p, uv: [x / this.W, 1 - (y + h) / this.H, (x + w) / this.W, 1 - y / this.H] };
    this.keys.set(key, r); return r;
  }
}
const H_ATLAS = new CivicAtlas(512, 128), V_ATLAS = new CivicAtlas(128, 512);
function drawSign(g, w, h, text, bg, fg, { vertical = false, sub } = {}) {
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const b = Math.max(3, Math.min(w, h) * 0.06);
  g.strokeStyle = fg; g.globalAlpha = 0.7; g.lineWidth = Math.max(2, b * 0.5); g.strokeRect(b, b, w - 2 * b, h - 2 * b); g.globalAlpha = 1;
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (vertical) {
    const chars = [...text]; const size = Math.min(w * 0.66, ((h - 4 * b) / chars.length) * 0.92);
    g.font = `700 ${size}px ${JP_FONT}`;
    chars.forEach((ch, i) => g.fillText(ch, w / 2, 2 * b + ((h - 4 * b) / chars.length) * (i + 0.5)));
  } else {
    let size = h * (sub ? 0.5 : 0.62); g.font = `700 ${size}px ${JP_SANS}`;
    while (g.measureText(text).width > w * 0.88 && size > 8) { size -= 1; g.font = `700 ${size}px ${JP_SANS}`; }
    g.fillText(text, w / 2, sub ? h * 0.4 : h * 0.53);
    if (sub) { let s2 = h * 0.2; g.font = `600 ${s2}px ${JP_SANS}`; while (g.measureText(sub).width > w * 0.9 && s2 > 6) { s2 -= 1; g.font = `600 ${s2}px ${JP_SANS}`; } g.globalAlpha = 0.9; g.fillText(sub, w / 2, h * 0.77); g.globalAlpha = 1; }
  }
}
/** Plane geometry (w x h) mapped onto an atlas cell. */
function atlasPlane(w, h, uv) {
  const geo = new THREE.PlaneGeometry(w, h); const [u0, v0, u1, v1] = uv;
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([u0, v1, u1, v1, u0, v0, u1, v0], 2)); return geo;
}
function atlasSign(text, sub, bg, fg, w, h, vertical) {
  const A = vertical ? V_ATLAS : H_ATLAS;
  return A.get(`${text}|${sub}|${bg}|${fg}|${vertical}|${(w / h).toFixed(2)}`, w / h, (g, cw, ch) => drawSign(g, cw, ch, text, bg, fg, { vertical, sub }));
}
/** Sign: plane with a cached glowing texture on a dark backing board. y is the centre. */
function sign(g, jp, en, { w, h, x = 0, y, z, ry = 0, bg = '#1d3557', fg = '#ffffff', frame = '#2a2b2e', glowI = 1.0, vertical = false, back = true }) {
  const { page, uv } = atlasSign(jp, en, bg, fg, w, h, vertical);
  const s = mesh(g, atlasPlane(w, h, uv), page.glow, x, y, z, ry, false);
  if (back) box(g, w + 0.16, h + 0.16, 0.1, frame, x - Math.sin(ry) * 0.06, y - (h + 0.16) / 2, z - Math.cos(ry) * 0.06, ry, { cast: false });
  return s;
}
/** Medical cross (glowing) on a white disc-ish plate. */
function cross(g, s, x, y, z, ry = 0, c = '#d8261b') {
  const m = c === '#d8261b' ? redLamp() : greenLamp(); // crosses share the lamp glows (fewer materials)
  const fx = Math.sin(ry), fz = Math.cos(ry);
  box(g, s, s, 0.12, '#ffffff', x, y - s / 2, z, ry, { cast: false });
  box(g, s * 0.74, s * 0.24, 0.1, m, x + fx * 0.08, y - s * 0.12, z + fz * 0.08, ry, { cast: false });
  box(g, s * 0.24, s * 0.74, 0.1, m, x + fx * 0.08, y - s * 0.37, z + fz * 0.08, ry, { cast: false });
}
function lampPost(g, x, z, h = 4.6, head = true) {
  box(g, 0.14, h, 0.14, '#4a4f54', x, G0, z);
  if (head) { box(g, 0.9, 0.12, 0.24, '#4a4f54', x + 0.35, G0 + h - 0.1, z); box(g, 0.5, 0.1, 0.22, lampGlow(), x + 0.6, G0 + h - 0.2, z, 0, { cast: false }); }
  g.userData.lights.push(V(x + 0.6, G0 + h - 0.2, z));
}
function tree(g, x, z, s = 1, kind = 'round', seed = 0) {
  if (kind === 'pine') {
    cyl(g, 0.18 * s, 2.0 * s, '#5b4034', x, G0, z);
    for (let i = 0; i < 3; i++) cone(g, (1.5 - i * 0.35) * s, 1.4 * s, leaf(['#3f6b3a', '#36603a'][i % 2]), x, G0 + (1.6 + i * 0.9) * s, z);
    return;
  }
  const cols = kind === 'sakura' ? ['#f4b8c8', '#f7c9d4', '#efa7bd'] : ['#5f8f3e', '#6f9a44', '#4f7f3a']; seed = Math.abs(seed | 0);
  cyl(g, 0.17 * s, 2.0 * s, '#5b4034', x, G0, z);
  sph(g, 1.25 * s, leaf(cols[seed % 3]), x, G0 + 2.8 * s, z, 0.85);
  sph(g, 0.9 * s, leaf(cols[(seed + 1) % 3]), x + 0.6 * s, G0 + 3.4 * s, z - 0.3 * s, 0.85);
}
function shrubRow(g, len, x, z, ry = 0, c = '#557a3c') { box(g, len, 0.75, 0.8, c, x, G0, z, ry); }
function bench(g, x, z, ry = 0) {
  box(g, 1.8, 0.08, 0.5, '#7a5a3e', x, G0 + 0.42, z, ry);
  box(g, 1.8, 0.4, 0.08, '#7a5a3e', x - Math.sin(ry) * 0.22, G0 + 0.55, z - Math.cos(ry) * 0.22, ry);
  for (const s of [-0.75, 0.75]) box(g, 0.08, 0.42, 0.45, '#3a3d40', x + Math.cos(ry) * s, G0, z - Math.sin(ry) * s, ry, { cast: false });
}
/** Straight fence run with posts, rails and a translucent mesh panel. */
function fence(g, x0, z0, x1, z1, h = 2.0, c = '#6e7d76') {
  const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz); if (L < 0.1) return;
  const ry = -Math.atan2(dz, dx), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const n = Math.max(1, Math.round(L / 3));
  for (let i = 0; i <= n; i++) box(g, 0.1, h, 0.1, c, x0 + (dx * i) / n, G0, z0 + (dz * i) / n, 0, { cast: false });
  box(g, L, 0.07, 0.07, c, cx, G0 + h - 0.07, cz, ry, { cast: false });
  box(g, L, 0.07, 0.07, c, cx, G0 + 0.1, cz, ry, { cast: false });
  plane(g, L, h - 0.15, fenceMesh(), cx, G0 + h / 2, cz, ry);
}
/** Fence around a rectangle with an opening on the front (+z) edge between gx0..gx1. */
function fenceRect(g, x0, x1, z0, z1, h, gx0 = null, gx1 = null, c) {
  fence(g, x0, z0, x1, z0, h, c); fence(g, x0, z0, x0, z1, h, c); fence(g, x1, z0, x1, z1, h, c);
  if (gx0 === null) fence(g, x0, z1, x1, z1, h, c);
  else { fence(g, x0, z1, gx0, z1, h, c); fence(g, gx1, z1, x1, z1, h, c); }
}
function parkingRow(g, n, bw, bd, x, z, color = '#f2f2ee', ry = 0) {
  const c = Math.cos(ry), s = Math.sin(ry);
  for (let i = 0; i <= n; i++) { const o = (i - n / 2) * bw; box(g, 0.12, 0.02, bd, color, x + c * o, G0 + 0.03, z - s * o, ry, { cast: false }); }
}
function bike(g, x, z, ry = 0, seed = 0) {
  const col = ['#2b5d8a', '#c0392b', '#e8e8e8', '#2c3e50', '#d4a017', '#5a8f3c'][((seed % 6) + 6) % 6];
  const c = Math.cos(ry), s = Math.sin(ry);
  for (const o of [-0.5, 0.5]) { const w = cyl(g, 0.32, 0.05, '#1f1f1f', x + s * o, 0, z + c * o); w.rotation.set(0, ry, PI / 2); w.position.y = G0 + 0.33; }
  box(g, 0.06, 0.07, 1.0, col, x, G0 + 0.62, z, ry, { cast: false });
  box(g, 0.06, 0.4, 0.06, col, x - s * 0.2, G0 + 0.42, z - c * 0.2, ry, { cast: false });
  box(g, 0.5, 0.05, 0.05, '#555555', x + s * 0.45, G0 + 0.95, z + c * 0.45, ry, { cast: false });
}
/** Bike rack with an optional shelter roof; bikes along x. */
function bikeRack(g, n, x, z, ry = 0, roof = true) {
  const c = Math.cos(ry), s = Math.sin(ry), L = n * 0.7 + 0.6;
  for (let i = 0; i < n; i++) { const o = (i - (n - 1) / 2) * 0.7; bike(g, x + c * o, z - s * o, ry, i * 7 + Math.round(x)); }
  box(g, L, 0.06, 0.06, '#8c9398', x, G0 + 0.5, z - c * 0.6, ry, { cast: false });
  if (roof) {
    box(g, L + 0.4, 0.1, 2.4, '#7f8a8f', x, G0 + 2.2, z, ry);
    for (const o of [-L / 2, L / 2]) box(g, 0.1, 2.2, 0.1, '#6c7478', x + c * o, G0, z - s * o - c * 1.0, ry, { cast: false });
  }
}
function mailboxes(g, w, x, y, z, ry = 0) {
  const m = cached('mailM', () => mat('#ffffff', { map: mailTex(), metalness: 0.3, roughness: 0.5 }));
  box(g, w, 1.1, 0.4, '#8f979c', x, y, z, ry);
  plane(g, w - 0.06, 1.02, m, x + Math.sin(ry) * 0.21, y + 0.55, z + Math.cos(ry) * 0.21, ry);
}
function vendingRow(g, n, x, z, ry = 0) {
  const cols = ['#d33b30', '#2a6fd1', '#2a8f4a', '#f2f2f2'];
  const front = cached('vendFront', () => glowMat('#ffffff', 1.4, { map: tex('vendT', 64, 128, (c, w, h) => { c.fillStyle = '#e8f1f7'; c.fillRect(0, 0, w, h); for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) { c.fillStyle = ['#d33', '#2a6fd1', '#f4c542', '#7cb342'][(r + k) % 4]; c.fillRect(6 + k * 14, 16 + r * 26, 9, 18); } c.fillStyle = '#333'; c.fillRect(8, 100, 48, 18); }), base: '#ffffff', day: 0.6 }));
  const cc = Math.cos(ry), s = Math.sin(ry);
  for (let i = 0; i < n; i++) {
    const o = (i - (n - 1) / 2) * 1.05, px = x + cc * o, pz = z - s * o;
    box(g, 1.0, 1.85, 0.8, cols[i % 4], px, G0, pz, ry);
    plane(g, 0.84, 1.4, front, px + s * 0.41, G0 + 1.05, pz + cc * 0.41, ry);
  }
}
function pallets(g, x, z, n = 2, seed = 0, wrap = true) {
  for (let i = 0; i < n; i++) {
    const px = x + (i % 2) * 1.35, pz = z + Math.floor(i / 2) * 1.35, hgt = 0.6 + ((seed + i) % 3) * 0.35;
    box(g, 1.2, 0.15, 1.2, '#b98c55', px, G0, pz);
    if (wrap) box(g, 1.1, hgt, 1.1, ['#d9c9a8', '#c9b48e', '#e3e0d8', '#9cb3c4'][(seed + i) % 4], px, G0 + 0.15, pz);
  }
}
function cones(g, x, z, n = 3) { for (let i = 0; i < n; i++) cone(g, 0.22, 0.7, '#ee6a1f', x + i * 0.7, G0, z); }
function flagPole(g, x, z, h, kind = 'jp') {
  cyl(g, 0.07, h, '#d9dcdf', x, G0, z); sph(g, 0.1, '#d4b04a', x, G0 + h + 0.05, z);
  plane(g, 1.8, 1.2, flagMat(kind), x + 0.95, G0 + h - 0.75, z);
}
/** Vertical nobori banner flags (cached texture per text). */
function nobori(g, text, color, x, z, ry = 0) {
  const { page, uv } = atlasSign(text, '', color, '#ffffff', 0.6, 2.2, true);
  page.cloth ??= (() => { const m = new THREE.MeshStandardMaterial({ map: page.tex, side: THREE.DoubleSide, roughness: 0.85 }); patchMaterial(m, { sway: 0.5 }); return m; })();
  box(g, 0.05, 3.0, 0.05, '#cfd3d6', x, G0, z, 0, { cast: false });
  mesh(g, atlasPlane(0.6, 2.2, uv), page.cloth, x + Math.cos(ry) * 0.32, G0 + 1.85, z - Math.sin(ry) * 0.32, ry, false);
}

// ---------------------------------------------------------------- dynamic parts
function dyn(g, obj, kind, { setOpen, update } = {}) {
  obj.traverse((o) => { o.userData.dynamic = true; });
  Object.assign(obj.userData, { kind, open: 0, setOpen: setOpen ? (k) => { obj.userData.open = k; setOpen(k); } : null, update: update || null });
  g.add(obj); g.userData.dynamic.push(obj); return obj;
}
/** Roller shutter in a door opening (w x h) whose bottom-centre is x,y,z; opens upward into a drum. */
function shutter(g, w, h, x, y, z, ry = 0, color = '#ffffff') {
  box(g, w + 0.3, 0.5, 0.5, '#8a8f93', x - Math.sin(ry) * 0.15, y + h, z - Math.cos(ry) * 0.15, ry); // drum housing (static)
  const pivot = new THREE.Group(); pivot.position.set(x, y + h, z); pivot.rotation.y = ry;
  const p = new THREE.Mesh(UNIT_BOX, shutterMat()); p.scale.set(w, h, 0.08); p.position.y = -h / 2; p.castShadow = true; pivot.add(p);
  return dyn(g, pivot, 'shutter', { setOpen: (k) => { const s = Math.max(0.05, 1 - k); p.scale.y = h * s; p.position.y = -(h * s) / 2; } });
}
/** Sliding gate (bars) of width w along x, slides toward +x by w when open. */
function slideGate(g, w, h, x, z, ry = 0) {
  const grp = new THREE.Group(); grp.position.set(x, G0, z); grp.rotation.y = ry;
  const c = metal('#7d878d');
  box(grp, w, 0.1, 0.08, c, 0, h - 0.1, 0); box(grp, w, 0.1, 0.08, c, 0, 0.1, 0);
  for (let i = 0; i <= Math.round(w / 0.4); i++) box(grp, 0.05, h - 0.1, 0.05, c, -w / 2 + i * (w / Math.round(w / 0.4)), 0.1, 0, 0, { cast: false });
  for (const s of [-1, 1]) cyl(g, 0.12, h + 0.3, '#5a6066', x + Math.cos(ry) * s * (w / 2 + 0.15), G0, z - Math.sin(ry) * s * (w / 2 + 0.15));
  const x0 = x, z0 = z;
  return dyn(g, grp, 'gate', { setOpen: (k) => { grp.position.x = x0 + Math.cos(ry) * k * w * 0.95; grp.position.z = z0 - Math.sin(ry) * k * w * 0.95; } });
}
/** Lift barrier arm of length L hinged at x,z, arm along local +x. */
function barrier(g, L, x, z, ry = 0) {
  box(g, 0.4, 1.0, 0.4, '#e9e9e4', x, G0, z, ry);
  const piv = new THREE.Group(); piv.position.set(x, G0 + 0.95, z); piv.rotation.y = ry;
  const arm = cached('barArm', () => mat('#ffffff', { map: tex('barT', 64, 8, (c, w, h) => { for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#d8261b' : '#ffffff'; c.fillRect(i * 8, 0, 8, h); } }), roughness: 0.6 }));
  const m = new THREE.Mesh(UNIT_BOX, arm); m.scale.set(L, 0.1, 0.1); m.position.x = L / 2; piv.add(m);
  return dyn(g, piv, 'barrier', { setOpen: (k) => { piv.rotation.z = k * 1.35; } });
}

/**
 * Keeps dynamic parts alive after World.put() batched the static meshes: re-parents every
 * userData.dynamic object to `parent` (usually the scene) preserving its world transform.
 */
export function mountDynamic(group, parent) {
  group.updateMatrixWorld(true);
  for (const d of group.userData.dynamic || []) parent.attach(d);
  return group.userData.dynamic || [];
}

// ---------------------------------------------------------------- composite pieces
/** Gable-roofed shed body (portal frame) along x, with corrugated walls and metal roof. */
function shed(g, w, h, d, x, z, wall = '#d9dcd8', roofC = '#5f6f7a', pitch = 1.4) {
  body(g, w, h, d, corrug(wall), x, z);
  addGeo(g, gableRoofGeo(w, d, pitch, 0.4), metal(roofC), x, G0 + h, z);
}
function canopy(g, w, d, x, z, y, color = '#d9dcdf', postC = '#8c9398', posts = true) {
  box(g, w, 0.28, d, color, x, y, z);
  if (posts) for (const sx of [-1, 1]) box(g, 0.2, y - G0, 0.2, postC, x + sx * (w / 2 - 0.3), G0, z + d / 2 - 0.35, 0, { cast: false });
}
function glassDoors(g, w, h, x, y, z, ry = 0) {
  band(g, w, h, x + Math.sin(ry) * 0.04, y + h / 2, z + Math.cos(ry) * 0.04, ry, 'shop', w / 2);
}
function container(g, x, y, z, color, ry = 0, L = 6) {
  box(g, L, 2.5, 2.4, color, x, y, z, ry); // plain colour (free in the batch)
  for (const s of [-1, 1]) box(g, 0.08, 2.3, 2.42, '#3a3d40', x + Math.cos(ry) * s * (L / 2 - 0.04), y + 0.1, z - Math.sin(ry) * s * (L / 2 - 0.04), ry, { cast: false });
}

// ============================================================================================
// P0 — health, safety, education, civic
// ============================================================================================
function hospital(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 32; const g = start('hospital', w, d);
  slab(g, w, d, '#c3bfb5');
  pad(g, w - 2, d * 0.32, '#5d6166', 0, d / 2 - d * 0.16 - 0.6); // forecourt asphalt
  const white = '#f3f2ee', teal = '#7fb4b2';
  // ward tower
  const fl = 6, fh = 3.2, H = fl * fh, tw = w * 0.58, td = Math.min(13, d * 0.36), tx = -w * 0.1, tz = -d / 2 + td / 2 + 1.5;
  body(g, tw, H, td, white, tx, tz);
  facade(g, { w: tw, d: td, x: tx, z: tz, floors: fl, fh, startFloor: 2, lines: teal, kind: 'office' });
  parapet(g, tw, td, tx, tz, G0 + H, '#d6d8d4', 0.7);
  box(g, 1.2, H, td + 0.3, teal, tx - tw / 2 + 0.6, G0, tz); // stair core accent
  // helipad
  const hy = G0 + H + 0.7, hr = Math.min(td / 2 - 0.6, 5.2), hpx = tx + tw / 4;
  cyl24(g, hr, 0.12, '#3d4a45', hpx, hy, tz); cyl24(g, hr * 0.84, 0.13, '#f4f4f0', hpx, hy, tz); cyl24(g, hr * 0.76, 0.14, '#3d4a45', hpx, hy, tz);
  for (const sx of [-1, 1]) box(g, hr * 0.16, 0.02, hr * 0.9, '#f4f4f0', hpx + sx * hr * 0.28, hy + 0.14, tz, 0, { cast: false });
  box(g, hr * 0.5, 0.02, hr * 0.16, '#f4f4f0', hpx, hy + 0.14, tz, 0, { cast: false });
  for (let i = 0; i < 8; i++) { const a = (i / 8) * PI * 2; box(g, 0.25, 0.18, 0.25, i % 2 ? greenLamp() : amberLamp(), hpx + Math.cos(a) * (hr + 0.1), hy, tz + Math.sin(a) * (hr + 0.1), 0, { cast: false }); }
  g.userData.lights.push(V(hpx, hy + 0.5, tz));
  box(g, 4, 3, 4, '#d6d8d4', tx - tw / 2 + 3.2, G0 + H, tz); // lift penthouse
  sign(g, '病院', '', { w: 2.6, h: 2.6, x: tx - tw / 2 + 3.2, y: G0 + H + 1.6, z: tz + 2.08, bg: '#ffffff', fg: '#c62a20', glowI: 1.2 });
  cross(g, 3.6, tx + tw / 2 - 3, G0 + H - 0.4, tz + td / 2 + 0.08);
  cross(g, 3.6, tx + tw / 2 + 0.08, G0 + H - 0.4, tz, PI / 2);
  // outpatient podium (2 floors) in front
  const pw = w * 0.9, pd = Math.min(11, d * 0.34), px = -w * 0.04, ph = 7.6, pz = tz + td / 2 + pd / 2 - 1;
  body(g, pw, ph, pd, '#e9ebe8', px, pz);
  facade(g, { w: pw, d: pd, x: px, z: pz, floors: 2, fh: 3.8, kind: 'office', sides: 'frl', lines: teal });
  parapet(g, pw, pd, px, pz, G0 + ph, teal, 1.6);
  const pf = pz + pd / 2;
  sign(g, '総合病院', 'EVERLAND GENERAL HOSPITAL', { w: 13, h: 1.4, x: px - 4, y: G0 + ph + 0.8, z: pf + 0.22, bg: '#1d5f7a', fg: '#ffffff' });
  cross(g, 1.4, px - 12, G0 + ph + 1.5, pf + 0.22);
  // main entrance
  box(g, 7, 3.4, 0.2, '#3a4248', px - 4, G0, pf + 0.02); glassDoors(g, 6, 3, px - 4, G0, pf + 0.1);
  canopy(g, 9, 4.5, px - 4, pf + 2.25, G0 + 3.8, '#e9ebe8');
  for (let i = 0; i < 3; i++) box(g, 1.4, 0.06, 4, '#f4f4f0', px - 6 + i * 2, G0 + 0.05, pf + 2.4, 0, { cast: false }); // crossing stripes
  // emergency canopy (+x)
  const ex = w / 2 - 6, ez = pf + 4.6;
  box(g, 10.5, 0.4, 9, '#d9dcdf', ex, G0 + 4.4, ez);
  for (const [sx, sz] of [[-5, -4.2], [5, -4.2], [-5, 4.2], [5, 4.2]]) box(g, 0.3, 4.4, 0.3, '#b23a2e', ex + sx, G0, ez + sz, 0, { cast: false });
  sign(g, '救急', 'EMERGENCY', { w: 7, h: 1.0, x: ex, y: G0 + 5.3, z: ez + 4.56, bg: '#c62a20', fg: '#ffffff', glowI: 1.6 });
  sign(g, '救急', 'EMERGENCY', { w: 7, h: 1.0, x: ex + 5.31, y: G0 + 5.3, z: ez, ry: PI / 2, bg: '#c62a20', fg: '#ffffff', glowI: 1.6 });
  box(g, 4, 2.8, 0.15, redLamp(), ex, G0, pf + 0.08, 0, { cast: false }); // lit ER doors
  for (const sx of [-2.4, 2.4]) { line(g, 0.12, 7, ex + sx - 1.4, ez, '#f2c230'); line(g, 0.12, 7, ex + sx + 1.4, ez, '#f2c230'); g.userData.vehicleBays.push({ pos: V(ex + sx, 0, ez), rot: 0, kind: 'ambulance' }); }
  // parking (left)
  const nB = Math.max(3, Math.floor((w * 0.4) / 2.6)); parkingRow(g, nB, 2.6, 5, -w / 2 + 2 + (nB * 2.6) / 2, d / 2 - 3.4);
  for (let i = 0; i < nB; i++) g.userData.vehicleBays.push({ pos: V(-w / 2 + 2 + 1.3 + i * 2.6, 0, d / 2 - 3.4), rot: 0, kind: 'car' });
  // greenery & lamps
  for (const x of [-w / 2 + 1.5, w / 2 - 1.5]) tree(g, x, -d / 2 + 2, 1.1, 'round', 1);
  tree(g, px + 3, pf + 3.6, 0.9, 'sakura', 2); bench(g, px + 3, pf + 1.6, PI);
  lampPost(g, px - 9.5, pf + 5); lampPost(g, ex - 6.5, d / 2 - 1.2);
  // service yard at back right
  box(g, 3, 2.6, 0.2, '#6e757b', tx + tw / 2 + 4, G0, tz - td / 2 + 1);
  g.userData.entrance = V(px - 4, 0, pf); g.userData.door = V(px - 4, 0, d / 2 + 0.8);
  g.userData.visitorSpots.push(V(px - 6, 0, pf + 1.5), V(px - 2, 0, pf + 1.5), V(px + 3, 0, pf + 2.4), V(px - 8, 0, pf + 3));
  g.userData.staffSpots.push(V(ex - 2, 0, pf + 1.2), V(ex + 2, 0, pf + 1.2), V(tx + tw / 2 + 4, 0, tz - td / 2 + 2), V(px + 8, 0, pf + 1.2));
  return g;
}

function clinic(spec = {}) {
  const w = spec.w ?? 14, d = spec.d ?? 12; const g = start('clinic', w, d);
  slab(g, w, d, '#c9c4ba');
  const bw = w - 2, bd = d * 0.62, bz = -d / 2 + bd / 2 + 0.6, H = 6.6;
  body(g, bw, H, bd, '#f4f1ea', 0, bz);
  box(g, bw + 0.2, 0.9, bd + 0.2, '#5a9a8a', 0, G0 + H - 0.9, bz); roofCap(g, bw, bd, 0, bz, G0 + H); // teal fascia band
  facade(g, { w: bw, d: bd, z: bz, floors: 2, fh: 3.2, sides: 'frl', kind: 'office', startFloor: 1, pane: 1.4 });
  const f = bz + bd / 2;
  band(g, bw * 0.55, 2.2, -bw * 0.18, G0 + 1.35, f + 0.04, 0, 'shop', 1.6);
  box(g, 2.2, 2.6, 0.12, '#3a4248', bw * 0.3, G0, f + 0.02); glassDoors(g, 1.9, 2.4, bw * 0.3, G0, f + 0.09);
  canopy(g, 4, 2, bw * 0.3, f + 1, G0 + 2.9, '#e9ebe8', '#8c9398');
  sign(g, 'えばクリニック', 'EVER CLINIC · 内科・小児科', { w: bw * 0.7, h: 0.75, x: -0.8, y: G0 + H - 0.45, z: f + 0.16, bg: '#ffffff', fg: '#2f7a6a' });
  cross(g, 0.9, bw / 2 - 0.8, G0 + H - 0.0, f + 0.16, 0, '#2a9a6a');
  // standing sign + bikes + planters
  box(g, 0.1, 1.8, 0.1, '#555', -w / 2 + 1.2, G0, d / 2 - 1);
  sign(g, '診療中', 'OPEN', { w: 0.9, h: 0.6, x: -w / 2 + 1.2, y: G0 + 1.6, z: d / 2 - 0.92, bg: '#2f7a6a', fg: '#ffffff' });
  bikeRack(g, 3, -w / 4, d / 2 - 1.6, 0, false);
  shrubRow(g, 2.2, w / 2 - 1.6, d / 2 - 0.8);
  g.userData.entrance = V(bw * 0.3, 0, f); g.userData.door = V(bw * 0.3, 0, d / 2 + 0.8);
  g.userData.visitorSpots.push(V(bw * 0.3 - 0.6, 0, f + 1.6), V(bw * 0.3 + 0.8, 0, f + 2.2));
  g.userData.staffSpots.push(V(-bw / 2 + 0.8, 0, f + 1.2));
  return g;
}

function pharmacy(spec = {}) {
  const w = spec.w ?? 10, d = spec.d ?? 10; const g = start('pharmacy', w, d);
  slab(g, w, d, '#c9c4ba');
  const bw = w - 1, bd = d - 3, bz = -1.2, H = 4.4;
  body(g, bw, H, bd, '#f2f3ef', 0, bz);
  box(g, bw + 0.2, 1.1, bd + 0.2, '#3f9a55', 0, G0 + H - 1.1, bz); roofCap(g, bw, bd, 0, bz, G0 + H);
  const f = bz + bd / 2;
  band(g, bw - 1.4, 2.4, 0, G0 + 1.4, f + 0.04, 0, 'shop', 1.4);
  sign(g, '調剤薬局', 'PHARMACY · ドラッグ', { w: bw * 0.74, h: 0.85, x: -0.6, y: G0 + H - 0.55, z: f + 0.16, bg: '#ffffff', fg: '#2e7d46' });
  cross(g, 0.95, bw / 2 - 0.85, G0 + H + 0.0, f + 0.16, 0, '#2fbf5a');
  // projecting vertical 薬 sign on the corner
  sign(g, '薬', '', { w: 0.9, h: 1.7, x: bw / 2 + 0.05, y: G0 + 3.0, z: f - 0.5, ry: PI / 2, bg: '#2e7d46', fg: '#ffffff', vertical: true, glowI: 1.4 });
  box(g, bw, 0.12, 1.4, '#3f9a55', 0, G0 + 2.95, f + 0.7); // awning
  box(g, 1.2, 0.9, 0.6, '#e8e3d4', -bw / 2 + 1, G0, f + 0.8); nobori(g, 'お薬相談', '#2e7d46', bw / 2 - 0.6, f + 1.6);
  g.userData.entrance = V(0, 0, f); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.visitorSpots.push(V(-1, 0, f + 1.5), V(1.2, 0, f + 1.8)); g.userData.staffSpots.push(V(bw / 2 - 1, 0, f + 1.2));
  return g;
}

function fireStation(spec = {}) {
  const w = spec.w ?? 24, d = spec.d ?? 22; const g = start('fireStation', w, d);
  slab(g, w, d, '#bdb8ae');
  pad(g, w - 1, d * 0.4, '#a7a39b', 0, d / 2 - d * 0.2);
  const bw = w * 0.74, bd = d * 0.5, bx = -w * 0.1, bz = -d / 2 + bd / 2 + 0.8, h1 = 5.0, h2 = 3.4;
  body(g, bw, h1 + h2, bd, '#efece6', bx, bz);
  box(g, bw + 0.2, 0.5, bd + 0.2, '#c62a20', bx, G0 + h1 - 0.25, bz); // red band between floors
  facade(g, { w: bw, d: bd, x: bx, z: bz, y0: G0 + h1, floors: 1, fh: h2, kind: 'office', sides: 'frbl', pane: 1.4 });
  parapet(g, bw, bd, bx, bz, G0 + h1 + h2, '#d4d0c8', 0.6);
  const f = bz + bd / 2, nb = Math.max(2, Math.min(4, Math.floor(bw / 5.2))), bayW = 3.9, span = bw - 1.2;
  for (let i = 0; i < nb; i++) {
    const x = bx - span / 2 + (span / nb) * (i + 0.5);
    for (const sx of [-1, 1]) box(g, 0.25, 4.3, 0.3, '#c62a20', x + sx * (bayW / 2 + 0.125), G0, f + 0.05); // red jambs
    box(g, bayW + 0.5, 0.3, 0.3, '#c62a20', x, G0 + 4.0, f + 0.05); // header
    box(g, bayW, 4.0, 0.06, interior(), x, G0, f + 0.03, 0, { cast: false }); // apparatus bay interior
    shutter(g, bayW, 4.0, x, G0, f + 0.2, 0, '#f2f2f2');
    g.userData.vehicleBays.push({ pos: V(x, 0, f + 4.5), rot: 0, kind: 'fireEngine', door: g.userData.dynamic.length - 1 });
    for (let k = 0; k < 4; k++) line(g, 0.3, 0.9, x - bayW / 2 + 0.5 + k * 1.0, f + 1.0 + 0, '#d8261b');
    line(g, bayW, 0.15, x, f + 6.5, '#d8261b');
  }
  sign(g, '消防署', 'EVERLAND FIRE STATION', { w: Math.min(11, bw * 0.6), h: 1.2, x: bx, y: G0 + h1 + h2 * 0.5, z: f + 0.12, bg: '#c62a20', fg: '#ffffff', glowI: 1.3 });
  for (const s of [-1, 1]) box(g, 0.35, 0.35, 0.35, redLamp(), bx + s * (bw / 2 - 0.5), G0 + h1 + h2 + 0.6, f - 0.3, 0, { cast: false });
  // hose / training tower (back right)
  const tx = w / 2 - 3, tz = -d / 2 + 2.6, TH = 17;
  body(g, 3.4, TH, 3.4, '#e9e5dd', tx, tz);
  for (let k = 0; k < 4; k++) { box(g, 3.9, 0.18, 3.9, '#c62a20', tx, G0 + 4 + k * 3.3, tz); band(g, 2.4, 1.4, tx, G0 + 5.2 + k * 3.3, tz + 1.73, 0, 'office', 1.2); band(g, 2.4, 1.4, tx + 1.73, G0 + 5.2 + k * 3.3, tz, PI / 2, 'office', 1.2); }
  box(g, 4.2, 0.4, 4.2, '#c62a20', tx, G0 + TH, tz); for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(g, 0.15, 2.2, 0.15, '#c62a20', tx + sx * 1.9, G0 + TH + 0.4, tz + sz * 1.9);
  box(g, 4.4, 0.25, 4.4, '#8e2a22', tx, G0 + TH + 2.6, tz); box(g, 0.4, 0.6, 0.4, redLamp(), tx, G0 + TH + 2.85, tz, 0, { cast: false });
  box(g, 0.25, 9, 0.12, '#e8d6a0', tx - 0.6, G0 + 5, tz + 1.78, 0, { cast: false }); // hanging hoses
  box(g, 0.25, 8, 0.12, '#e8d6a0', tx + 0.2, G0 + 6, tz + 1.78, 0, { cast: false });
  // hydrant + gear rack + flag
  cyl(g, 0.22, 0.8, '#d8261b', -w / 2 + 1.2, G0, d / 2 - 1.2); sph(g, 0.24, '#d8261b', -w / 2 + 1.2, G0 + 0.85, d / 2 - 1.2);
  box(g, 2.4, 1.6, 0.6, '#c62a20', w / 2 - 1.6, G0, bz + bd / 2 + 1.2);
  flagPole(g, -w / 2 + 1.4, -d / 2 + 2, 8, 'city');
  lampPost(g, w / 2 - 1, d / 2 - 1);
  g.userData.entrance = V(bx + bw / 2 - 1.2, 0, f); g.userData.door = V(bx + bw / 2 - 1.2, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(tx - 2.5, 0, tz + 2.5), V(w / 2 - 1.6, 0, f + 2.2), V(bx - bw / 2 + 1.2, 0, f + 2), V(bx, 0, f + 3));
  g.userData.visitorSpots.push(V(bx + bw / 2 + 1.2, 0, f + 1.6));
  return g;
}

function policeStation(spec = {}) {
  const w = spec.w ?? 24, d = spec.d ?? 20; const g = start('policeStation', w, d);
  slab(g, w, d, '#bcb8b0');
  const bw = w * 0.58, bd = d * 0.55, bx = -w / 2 + bw / 2 + 0.8, bz = -d / 2 + bd / 2 + 0.8, fl = 3, fh = 3.3, H = fl * fh;
  body(g, bw, H, bd, '#dcd6ca', bx, bz);
  facade(g, { w: bw, d: bd, x: bx, z: bz, floors: fl, fh, startFloor: 1, kind: 'office', lines: '#2b4c7e', sides: 'frbl' });
  parapet(g, bw, bd, bx, bz, G0 + H, '#2b4c7e', 0.7);
  const f = bz + bd / 2;
  band(g, bw * 0.4, 2.0, bx - bw * 0.25, G0 + 1.4, f + 0.04, 0, 'office', 1.4);
  box(g, 3.4, 2.8, 0.2, '#2f3a48', bx + bw * 0.18, G0, f + 0.02); glassDoors(g, 3, 2.5, bx + bw * 0.18, G0, f + 0.1);
  canopy(g, 5, 2.4, bx + bw * 0.18, f + 1.2, G0 + 3.1, '#2b4c7e', '#4a5560');
  sph(g, 0.32, redLamp(), bx + bw * 0.18 + 2.0, G0 + 3.0, f + 0.25, 1.1).castShadow = false; // red lamp by the door (赤色灯)
  sign(g, '警察署', 'EVERLAND POLICE', { w: 7.5, h: 1.15, x: bx, y: G0 + fh + 1.0, z: f + 0.14, bg: '#1f3f78', fg: '#ffffff', glowI: 1.3 });
  // gold emblem
  const emb = amberLamp(); cyl24(g, 0.8, 0.12, emb, bx, G0 + H - 1.1, f + 0.1).rotation.x = PI / 2;
  box(g, 0.1, 6, 0.1, '#888', bx - bw / 2 + 1, G0 + H, bz - 1); box(g, 1.4, 0.08, 0.08, '#888', bx - bw / 2 + 1, G0 + H + 5.2, bz - 1); // radio mast
  flagPole(g, bx - bw / 2 + 0.6, d / 2 - 1.2, 8, 'jp');
  // patrol garage (+x) — two bays with shutters
  const gw = w - bw - 2.4, gd = d * 0.34, gx = w / 2 - gw / 2 - 0.4, gz = -d / 2 + gd / 2 + 0.8;
  body(g, gw, 3.8, gd, '#cfc9bd', gx, gz);
  box(g, gw + 0.2, 0.5, gd + 0.2, '#2b4c7e', gx, G0 + 3.8, gz); roofCap(g, gw, gd, gx, gz, G0 + 4.3);
  const gf = gz + gd / 2;
  for (const s of [-1, 1]) { shutter(g, gw / 2 - 1, 3.0, gx + s * gw / 4, G0, gf + 0.06, 0, '#e8eaec'); g.userData.vehicleBays.push({ pos: V(gx + s * gw / 4, 0, gf + 3.5), rot: 0, kind: 'police', door: g.userData.dynamic.length - 1 }); }
  // secure yard with sliding gate
  const yz0 = gf + 0.2, yz1 = d / 2 - 1.2;
  pad(g, gw + 1, yz1 - yz0, '#6a6d70', gx, (yz0 + yz1) / 2);
  fence(g, gx - gw / 2 - 0.5, yz0, gx - gw / 2 - 0.5, yz1, 2.4, '#59626a');
  fence(g, gx + gw / 2 + 0.3, yz0, gx + gw / 2 + 0.3, yz1, 2.4, '#59626a');
  slideGate(g, gw + 0.4, 2.0, gx, yz1);
  for (let i = 0; i < 2; i++) { parkingRow(g, 1, 2.6, 4.6, gx - 1.6 + i * 3.2, (yz0 + yz1) / 2); }
  // visitor parking & planters
  parkingRow(g, 3, 2.6, 4.4, bx - bw * 0.2, d / 2 - 2.6);
  for (let i = 0; i < 3; i++) g.userData.vehicleBays.push({ pos: V(bx - bw * 0.2 - 2.6 + i * 2.6, 0, d / 2 - 2.6), rot: 0, kind: 'car' });
  shrubRow(g, 3, bx - bw / 2 + 2.2, f + 0.8);
  lampPost(g, bx + bw / 2 - 0.4, d / 2 - 0.8);
  g.userData.entrance = V(bx + bw * 0.18, 0, f); g.userData.door = V(bx + bw * 0.18, 0, d / 2 + 0.8);
  g.userData.visitorSpots.push(V(bx + bw * 0.18 - 1, 0, f + 2), V(bx + bw * 0.18 + 1, 0, f + 2.4));
  g.userData.staffSpots.push(V(gx, 0, (yz0 + yz1) / 2), V(gx - 1.5, 0, gf + 1.5), V(bx + bw * 0.18 + 2.4, 0, f + 1.2));
  return g;
}

function school(spec = {}) {
  const w = spec.w ?? 60, d = spec.d ?? 44; const g = start('school', w, d);
  slab(g, w, d, '#bdb8ac');
  // classroom block (back)
  const cw = w * 0.66, cd = 9, cx = -w / 2 + cw / 2 + 1.5, cz = -d / 2 + cd / 2 + 1.5, fl = 3, fh = 3.6, H = fl * fh;
  body(g, cw, H, cd, '#f1ede2', cx, cz);
  facade(g, { w: cw, d: cd, x: cx, z: cz, floors: fl, fh, kind: 'school', lines: '#cfc7b4', winH: 0.55, pane: 1.8 });
  parapet(g, cw, cd, cx, cz, G0 + H, '#cfc7b4', 0.8);
  for (let f = 1; f < fl; f++) box(g, cw - 1, 0.14, 1.0, '#cfc7b4', cx, G0 + f * fh - 0.1, cz + cd / 2 + 0.5); // balconies / sun shades
  // clock tower in the middle
  const tz = cz + cd / 2 - 0.2;
  body(g, 4.2, H + 4.2, 3.4, '#e7e0d0', cx, cz + 2);
  box(g, 4.6, 0.4, 3.8, '#b9a78a', cx, G0 + H + 4.2, cz + 2);
  plane(g, 2.6, 2.6, clockMat(), cx, G0 + H + 2.3, cz + 3.72);
  sign(g, '学校', '', { w: 1.6, h: 0.8, x: cx, y: G0 + H + 0.5, z: cz + 3.74, bg: '#2f5f4a', fg: '#ffffff', back: false });
  // entrance with shoe lockers (getabako)
  const ex = cx + cw * 0.22, ez = cz + cd / 2;
  canopy(g, 6, 3.2, ex, ez + 1.6, G0 + 3.0, '#d9d2c2', '#8f8a80');
  glassDoors(g, 4.5, 2.6, ex, G0, ez + 0.02);
  const lk = cached('lockM', () => mat('#ffffff', { map: lockerTex() }));
  for (const s of [-1, 1]) { box(g, 2.0, 1.5, 0.5, '#7f948f', ex + s * 1.6, G0, ez + 2.2); plane(g, 1.96, 1.46, lk, ex + s * 1.6, G0 + 0.75, ez + 2.46); }
  sign(g, 'えばーらんど学校', 'EVERLAND SCHOOL', { w: 8, h: 1.1, x: cx - cw * 0.22, y: G0 + fh + 0.9, z: ez + 0.12, bg: '#2f5f4a', fg: '#ffffff' });
  // gym with barrel roof (+x back)
  const gw = w - cw - 4.5, gd = Math.min(18, d * 0.42), gx = w / 2 - gw / 2 - 1.5, gz = -d / 2 + gd / 2 + 1.5, gh = 6.5;
  body(g, gw, gh, gd, '#e4ddcd', gx, gz);
  mesh(g, archGeo(gw + 0.6, gd + 0.6, 2.8), metalDS('#5f8c86'), gx, G0 + gh, gz);
  for (const s of [-1, 1]) band(g, gd - 2, 1.4, gx + s * (gw / 2 + 0.03), G0 + gh - 1.3, gz, s * PI / 2, 'school', 1.4);
  band(g, gw - 2, 1.4, gx, G0 + gh - 1.3, gz + gd / 2 + 0.03, 0, 'school', 1.4);
  sign(g, '体育館', '', { w: 3, h: 0.8, x: gx, y: G0 + 3.4, z: gz + gd / 2 + 0.1, bg: '#ffffff', fg: '#2f5f4a', back: false });
  // sports ground (dirt) with track
  const sx0 = -w / 2 + 2, sx1 = w / 2 - 2, sz0 = cz + cd / 2 + 5.2, sz1 = d / 2 - 2;
  const fw = sx1 - sx0, fd = sz1 - sz0, fcx = (sx0 + sx1) / 2 - 4, fcz = (sz0 + sz1) / 2;
  pad(g, fw, fd, '#c9a77a', (sx0 + sx1) / 2, fcz);
  const tr = Math.min(fd * 0.42, 9), tl = Math.min(fw * 0.62, 34);
  const s = new THREE.Shape(); s.absarc(tl / 2 - tr, 0, tr, -PI / 2, PI / 2, false); s.absarc(-tl / 2 + tr, 0, tr, PI / 2, PI * 1.5, false);
  const hole = new THREE.Path(); const ir = tr - 0.22; hole.absarc(tl / 2 - tr, 0, ir, -PI / 2, PI / 2, false); hole.absarc(-tl / 2 + tr, 0, ir, PI / 2, PI * 1.5, false); s.holes.push(hole);
  const tg = new THREE.ShapeGeometry(s, 10); tg.rotateX(-PI / 2); mesh(g, tg, '#f6f2ea', fcx, G0 + 0.05, fcz, 0, false);
  for (const sgn of [-1, 1]) { const gx2 = fcx + sgn * (tl / 2 - 1); box(g, 0.1, 2, 0.1, '#f4f4f0', gx2, G0, fcz - 2.5); box(g, 0.1, 2, 0.1, '#f4f4f0', gx2, G0, fcz + 2.5); box(g, 0.1, 0.1, 5.1, '#f4f4f0', gx2, G0 + 2, fcz); }
  // playground: horizontal bars, jungle gym, slide
  const px = sx1 - 4, pz = fcz;
  for (let i = 0; i < 3; i++) { box(g, 0.08, 1.2 + i * 0.3, 0.08, '#d84a3a', px - 1, G0, pz - 3 + i * 1.2); box(g, 0.08, 1.2 + i * 0.3, 0.08, '#d84a3a', px + 1, G0, pz - 3 + i * 1.2); box(g, 2, 0.06, 0.06, '#d9d9d9', px, G0 + 1.2 + i * 0.3, pz - 3 + i * 1.2); }
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) box(g, 0.06, 2.2, 0.06, '#3a7fc4', px - 1 + a, G0, pz + 1.2 + b, 0, { cast: false });
  for (let b = 0; b < 3; b++) { box(g, 2.1, 0.06, 0.06, '#3a7fc4', px, G0 + 2.2, pz + 1.2 + b, 0, { cast: false }); box(g, 0.06, 0.06, 2.1, '#3a7fc4', px - 1 + b, G0 + 1.1, pz + 2.2, 0, { cast: false }); }
  // fence + gate pillars + sakura along the front
  fenceRect(g, -w / 2 + 0.5, w / 2 - 0.5, -d / 2 + 0.5, d / 2 - 0.5, 1.8, ex - 3, ex + 3, '#5f7d6a');
  for (const sg of [-1, 1]) box(g, 0.8, 2.2, 0.8, '#a7a196', ex + sg * 3.4, G0, d / 2 - 0.5);
  sign(g, 'えばーらんど小中学校', '', { w: 0.6, h: 2.0, x: ex - 3.4, y: G0 + 1.3, z: d / 2 - 0.08, bg: '#f2ede2', fg: '#2a2a2a', vertical: true, back: false, glowI: 0.5 });
  for (let i = 0; i < 5; i++) tree(g, -w / 2 + 4 + i * 6, d / 2 - 1.6, 0.9, 'sakura', i);
  bikeRack(g, 8, cx - cw * 0.38, ez + 2.4, 0, true);
  flagPole(g, ex + 4.6, ez + 3, 9, 'jp');
  lampPost(g, ex + 3.6, d / 2 - 1.6);
  g.userData.entrance = V(ex, 0, ez); g.userData.door = V(ex, 0, d / 2 + 0.8);
  g.userData.walkable = [[sx0, sx1, sz0, sz1]];
  for (let i = 0; i < 8; i++) g.userData.visitorSpots.push(V(fcx - tl / 3 + (i % 4) * (tl / 4.5), 0, fcz - 2 + Math.floor(i / 4) * 4)); // pupils in the yard
  g.userData.staffSpots.push(V(ex - 1.2, 0, ez + 3.6), V(ex + 1.2, 0, ez + 3.6), V(px, 0, pz - 4.2), V(gx, 0, gz + gd / 2 + 1.5));
  return g;
}

function nursery(spec = {}) {
  const w = spec.w ?? 18, d = spec.d ?? 16; const g = start('nursery', w, d);
  slab(g, w, d, '#c7c0b0');
  const bw = w - 2, bd = d * 0.46, bz = -d / 2 + bd / 2 + 0.8, H = 3.8;
  body(g, bw, H, bd, '#fbf1dc', 0, bz);
  addGeo(g, gableRoofGeo(bw, bd, 2.0, 0.7), mat('#e9a23b'), 0, G0 + H, bz);
  const f = bz + bd / 2;
  const cols = ['#e86a5a', '#4fa3d9', '#7cc36a', '#f2c94c'];
  for (let i = 0; i < 4; i++) { const x = -bw / 2 + bw / 8 + (i * bw) / 4; band(g, bw / 4 - 1.2, 1.7, x, G0 + 1.6, f + 0.04, 0, 'warm', 0.9); box(g, bw / 4 - 0.8, 0.22, 0.25, cols[i], x, G0 + 2.55, f + 0.12, 0, { cast: false }); }
  sign(g, 'ひなた保育園', 'HINATA NURSERY', { w: 6.5, h: 1.0, x: 0, y: G0 + H + 0.9, z: f + 0.75, bg: '#ffffff', fg: '#e0743a' });
  box(g, bw + 1, 0.15, 1.8, '#f6e6c4', 0, G0 + 2.9, f + 0.9); // engawa canopy
  // yard: sandbox, slide, swing
  pad(g, w - 2, d - bd - 3.0, '#d8c39a', 0, f + (d / 2 - f) / 2);
  box(g, 3, 0.3, 3, '#a07848', -w / 4, G0, f + 3.6); pad(g, 2.6, 2.6, '#e8d6a8', -w / 4, f + 3.6, 0.3);
  box(g, 1.2, 1.6, 1.2, '#4fa3d9', w / 4 - 1.6, G0, f + 3.2); // slide platform + chute
  const ramp = box(g, 2.8, 0.1, 0.8, '#f2c94c', w / 4 + 0.4, G0 + 0.75, f + 3.2); ramp.rotation.z = -0.5;
  for (const s of [-1, 1]) box(g, 0.08, 2.0, 0.08, '#e86a5a', s * 1.3, G0, f + 5.4); box(g, 2.7, 0.08, 0.08, '#e86a5a', 0, G0 + 2.0, f + 5.4);
  for (const s of [-0.5, 0.5]) box(g, 0.5, 0.06, 0.3, '#7cc36a', s, G0 + 0.5, f + 5.4);
  // colourful picket fence
  const fz = d / 2 - 0.4;
  for (let i = 0; i < Math.floor(w / 0.5); i++) { const x = -w / 2 + 0.25 + i * 0.5; if (Math.abs(x) < 1.2) continue; box(g, 0.32, 1.1, 0.08, cols[i % 4], x, G0, fz, 0, { cast: false }); }
  for (const s of [-1, 1]) for (let i = 0; i < Math.floor((d - bd - 1.4) / 0.5); i++) box(g, 0.08, 1.1, 0.32, cols[i % 4], s * (w / 2 - 0.3), G0, f + 0.6 + i * 0.5, 0, { cast: false });
  bikeRack(g, 3, -w / 2 + 3, f + 0.9, 0, false);
  tree(g, w / 2 - 1.6, -d / 2 + 1.5, 0.9, 'round', 2);
  g.userData.entrance = V(0, 0, f); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 1, w / 2 - 1, f + 0.4, d / 2 - 0.8]];
  g.userData.visitorSpots.push(V(-w / 4, 0, f + 2.0), V(w / 4 - 1, 0, f + 1.8), V(0, 0, f + 4.6), V(-1.5, 0, f + 3.2), V(1.5, 0, f + 4));
  g.userData.staffSpots.push(V(-2, 0, f + 1.4), V(2.4, 0, f + 1.6));
  return g;
}

function university(spec = {}) {
  const w = spec.w ?? 56, d = spec.d ?? 44; const g = start('university', w, d);
  slab(g, w, d, '#bdb6a8');
  // classic brick main hall (centre back) with portico & cupola
  const mw = w * 0.42, md = 12, mz = -d / 2 + md / 2 + 1.5, mh = 9.5;
  body(g, mw, mh, md, '#9c5640', 0, mz);
  box(g, mw + 0.3, 0.5, md + 0.3, '#e6dccb', 0, G0 + mh - 0.5, mz); box(g, mw + 0.2, 0.8, md + 0.2, '#e6dccb', 0, G0, mz);
  facade(g, { w: mw, d: md, z: mz, floors: 2, fh: 4.4, kind: 'warm', winH: 0.5, sides: 'frl', pane: 1.4 });
  addGeo(g, hipRoofGeo(mw, md, 2.8, 0.6), mat('#4d5a60'), 0, G0 + mh, mz);
  const mf = mz + md / 2;
  box(g, 10, 0.9, 3.8, '#e6dccb', 0, G0, mf + 1.9); // steps
  for (let i = 0; i < 6; i++) cyl(g, 0.32, 6.8, '#f1ebe0', -3.75 + i * 1.5, G0 + 0.9, mf + 3.2);
  box(g, 10, 0.6, 4, '#e6dccb', 0, G0 + 7.7, mf + 1.9);
  addGeo(g, gableRoofGeo(4, 9.6, 1.6, 0.2), mat('#e6dccb'), 0, G0 + 8.3, mf + 1.9).rotation.y = PI / 2;
  box(g, 3, 3, 3, '#e6dccb', 0, G0 + mh + 2.4, mz); plane(g, 1.8, 1.8, clockMat(), 0, G0 + mh + 3.9, mz + 1.52);
  cone(g, 2.3, 2.6, metal('#5f9c8a'), 0, G0 + mh + 5.4, mz);
  sign(g, 'えばーらんど大学', 'EVERLAND UNIVERSITY', { w: 8.5, h: 1.0, x: 0, y: G0 + 7.0, z: mf + 3.9, bg: '#3a2a20', fg: '#f3e2c0', back: false });
  // modern lab block (left)
  const lw = w * 0.22, ld = d * 0.55, lx = -w / 2 + lw / 2 + 1.5, lz = -d / 2 + ld / 2 + 1.5, lf = 4;
  body(g, lw, lf * 3.4, ld, '#e8ecee', lx, lz);
  facade(g, { w: lw, d: ld, x: lx, z: lz, floors: lf, fh: 3.4, kind: 'office', lines: '#9aa4ab', winH: 0.6 });
  parapet(g, lw, ld, lx, lz, G0 + lf * 3.4, '#9aa4ab', 0.5); roofUnits(g, lx, lz, G0 + lf * 3.4 + 0.5, 3, 4, 3);
  for (let i = 0; i < 3; i++) { const p = box(g, 1.8, 0.08, 1.1, metal('#2c3e66'), lx - 2 + i * 2, G0 + lf * 3.4 + 0.9, lz + 3); p.rotation.x = -0.45; }
  // lecture block (right)
  const rw = w * 0.22, rd = d * 0.45, rx = w / 2 - rw / 2 - 1.5, rz = -d / 2 + rd / 2 + 1.5;
  body(g, rw, 3 * 3.6, rd, '#d9cbb2', rx, rz);
  facade(g, { w: rw, d: rd, x: rx, z: rz, floors: 3, fh: 3.6, kind: 'office', lines: '#9c5640', pane: 1.3 });
  addGeo(g, gableRoofGeo(rd, rw, 1.8, 0.5), roofMat(), rx, G0 + 10.8, rz).rotation.y = PI / 2;
  // quad: lawn, crossing paths, trees, lamps
  const qz0 = mf + 4.4, qz1 = d / 2 - 1;
  pad(g, w * 0.52, qz1 - qz0, '#7da452', 0, (qz0 + qz1) / 2);
  pad(g, 3, qz1 - qz0, '#d9d0bd', 0, (qz0 + qz1) / 2, 0.01); pad(g, w * 0.52, 2.4, '#d9d0bd', 0, (qz0 + qz1) / 2, 0.01);
  for (const [x, z] of [[-w * 0.18, qz0 + 2.5], [w * 0.18, qz0 + 2.5], [-w * 0.18, qz1 - 2.5], [w * 0.18, qz1 - 2.5]]) tree(g, x, z, 1.15, 'round', Math.round(x));
  for (const s of [-1, 1]) { lampPost(g, s * 2.2, (qz0 + qz1) / 2 - 3, 4, true); bench(g, s * 6, (qz0 + qz1) / 2 - 1.6, 0); }
  // gate
  for (const s of [-1, 1]) box(g, 1, 2.6, 1, '#9c5640', s * 3, G0, d / 2 - 0.6);
  sign(g, '大学', '', { w: 0.7, h: 1.5, x: -3, y: G0 + 1.5, z: d / 2 - 0.08, bg: '#f3e9d6', fg: '#2a2a2a', vertical: true, back: false, glowI: 0.5 });
  fence(g, -w / 2 + 0.5, d / 2 - 0.5, -3.6, d / 2 - 0.5, 1.4, '#3a3a3a'); fence(g, 3.6, d / 2 - 0.5, w / 2 - 0.5, d / 2 - 0.5, 1.4, '#3a3a3a');
  bikeRack(g, 8, -w / 2 + 6, d / 2 - 4, 0, true); bikeRack(g, 6, w / 2 - 6, d / 2 - 4, 0, true);
  g.userData.entrance = V(0, 0, mf + 3.8); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w * 0.26, w * 0.26, qz0, qz1]];
  for (let i = 0; i < 6; i++) g.userData.visitorSpots.push(V(-6 + (i % 3) * 6, 0, qz0 + 3 + Math.floor(i / 3) * 4));
  g.userData.staffSpots.push(V(lx + lw / 2 + 1.2, 0, lz + ld / 2 - 1), V(rx - rw / 2 - 1.2, 0, rz + rd / 2 - 1), V(0, 0, mf + 4.6));
  return g;
}

function cityHall(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 30; const g = start('cityHall', w, d);
  slab(g, w, d, '#c9c2b4');
  const stone = '#e6e0d3', grey = '#8f9590';
  const bw = w * 0.84, bd = d * 0.42, bz = -d / 2 + bd / 2 + 1.2, fl = 4, fh = 3.4, H = fl * fh;
  body(g, bw, H, bd, stone, 0, bz);
  facade(g, { w: bw, d: bd, z: bz, floors: fl, fh, startFloor: 1, kind: 'office', lines: '#c8c0ae', sides: 'frbl' });
  parapet(g, bw, bd, 0, bz, G0 + H, '#c8c0ae', 0.6);
  // taller centre tower
  const tw = 9, td = bd + 1.2, th = H + 8;
  body(g, tw, th, td, '#ece7dc', 0, bz + 0.6);
  for (let f = 1; f < 6; f++) band(g, tw - 2.4, 1.6, 0, G0 + f * fh + 1.8, bz + 0.6 + td / 2 + 0.03, 0, 'office', 1.4);
  for (let f = 1; f < 6; f++) band(g, td - 2.4, 1.6, tw / 2 + 0.03, G0 + f * fh + 1.8, bz + 0.6, PI / 2, 'office', 1.4);
  box(g, tw + 1.4, 0.5, td + 1.4, grey, 0, G0 + th, bz + 0.6);
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(g, 0.4, 2.6, 0.4, grey, sx * (tw / 2 + 0.3), G0 + th + 0.5, bz + 0.6 + sz * (td / 2 + 0.3));
  box(g, tw + 1.4, 0.4, td + 1.4, grey, 0, G0 + th + 3.1, bz + 0.6);
  plane(g, 3, 3, clockMat(), 0, G0 + th - 2.2, bz + 0.6 + td / 2 + 0.05);
  // colonnade at ground floor
  const f = bz + bd / 2, cf = bz + 0.6 + td / 2;
  box(g, bw * 0.7, 0.4, 3, stone, 0, G0 + fh - 0.1, f + 1.5);
  for (let i = 0; i < 9; i++) cyl(g, 0.28, fh - 0.1, '#f2eee6', -bw * 0.33 + (i * bw * 0.66) / 8, G0, f + 2.7);
  band(g, bw * 0.66, 2.4, 0, G0 + 1.4, f + 0.05, 0, 'shop', 1.8);
  sign(g, '市役所', 'EVERLAND CITY HALL', { w: 9, h: 1.3, x: 0, y: G0 + fh + 1.1, z: cf + 0.12, bg: '#1d3a5f', fg: '#ffffff' });
  // plaza: paving, fountain, flags, planters, benches
  const pz0 = f + 3.2, pz1 = d / 2 - 0.6, pcz = (pz0 + pz1) / 2;
  pad(g, w - 1.2, pz1 - pz0, '#ddd5c4', 0, pcz);
  for (let i = -3; i <= 3; i++) line(g, 0.08, pz1 - pz0, i * 4, pcz, '#c9c0ae');
  cyl24(g, 3.2, 0.6, '#b9b1a2', 0, G0, pcz); cyl24(g, 2.9, 0.05, waterMat(), 0, G0 + 0.58, pcz); cyl(g, 0.3, 1.4, '#b9b1a2', 0, G0, pcz);
  cyl(g, 0.12, 0.8, cached('jet', () => mat('#dff4ff', { transparent: true, opacity: 0.55, roughness: 0.1 })), 0, G0 + 1.4, pcz, { rTop: 0.02 });
  for (let i = 0; i < 3; i++) flagPole(g, -w / 2 + 3 + i * 1.6, pz0 + 1.2, 10 - (i === 1 ? 0 : 1), ['city', 'jp', 'pref'][i]);
  for (const s of [-1, 1]) { tree(g, s * (w / 2 - 4), pcz, 1.1, 'round', 3); shrubRow(g, 5, s * 9, pz1 - 1.2); bench(g, s * 6, pcz + 2.4, PI); lampPost(g, s * 12, pcz); }
  g.userData.entrance = V(0, 0, f); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 0.6, w / 2 - 0.6, pz0, pz1]];
  g.userData.visitorSpots.push(V(-4, 0, pcz), V(4, 0, pcz), V(-6, 0, pcz + 2.6), V(6, 0, pcz + 2.6), V(0, 0, f + 3.6), V(-2, 0, f + 3.6));
  g.userData.staffSpots.push(V(-bw / 2 + 2, 0, f + 1.2), V(bw / 2 - 2, 0, f + 1.2));
  return g;
}

function municipalWorks(spec = {}) {
  const w = spec.w ?? 30, d = spec.d ?? 24; const g = start('municipalWorks', w, d);
  slab(g, w, d, '#a8a399');
  // depot shed (back) with 3 shutters
  const sw = w * 0.66, sd = d * 0.4, sx = w / 2 - sw / 2 - 0.8, sz = -d / 2 + sd / 2 + 0.8, sh = 5.2;
  shed(g, sw, sh, sd, sx, sz, '#d8d4c6', '#4e6b5c', 1.2);
  box(g, sw + 0.2, 0.5, sd + 0.2, '#f2a72a', sx, G0 + sh - 0.6, sz);
  for (let i = 0; i < 3; i++) { const x = sx - sw / 3 + (i * sw) / 3; shutter(g, sw / 3 - 1.4, 4.0, x, G0, sz + sd / 2 + 0.06, 0, '#e8e2c8'); g.userData.vehicleBays.push({ pos: V(x, 0, sz + sd / 2 + 4), rot: 0, kind: 'works', door: g.userData.dynamic.length - 1 }); }
  // two-storey office (front left)
  const ow = w * 0.28, od = d * 0.32, ox = -w / 2 + ow / 2 + 0.8, oz = -d / 2 + od / 2 + 0.8;
  body(g, ow, 6.6, od, '#ece6d6', ox, oz);
  facade(g, { w: ow, d: od, x: ox, z: oz, floors: 2, fh: 3.3, kind: 'office', sides: 'frl', lines: '#f2a72a', pane: 1.3 });
  parapet(g, ow, od, ox, oz, G0 + 6.6, '#bdb5a3', 0.4);
  sign(g, '市道路維持センター', 'MUNICIPAL WORKS', { w: ow - 0.8, h: 0.8, x: ox, y: G0 + 3.4, z: oz + od / 2 + 0.12, bg: '#f2a72a', fg: '#1f1f1f' });
  // yard: salt & gravel piles, pipes, cones, barriers
  const yz = sz + sd / 2 + 7;
  cone(g, 3, 2.6, '#9a958c', -w / 2 + 4, G0, d / 2 - 4); cone(g, 2.4, 2.0, '#e9e6de', -w / 2 + 9, G0, d / 2 - 3.4);
  for (const s of [-1, 1]) box(g, 0.4, 1.4, 6, '#b5b0a5', -w / 2 + 6.5 + s * 4.4, G0, d / 2 - 3.6);
  for (let i = 0; i < 4; i++) hcyl(g, 0.45, 5, '#6d7880', w / 2 - 4, G0 + 0.45 + (i > 2 ? 0.8 : 0), d / 2 - 2 - (i % 3) * 0.95);
  cones(g, 2, d / 2 - 1.4, 4);
  for (let i = 0; i < 3; i++) box(g, 1.6, 0.8, 0.3, '#f2a72a', 2 + i * 1.8, G0, yz - 3.8);
  slideGate(g, 6, 1.8, -1.0, d / 2 - 0.4);
  fence(g, -w / 2 + 0.4, d / 2 - 0.4, -4.2, d / 2 - 0.4, 1.8); fence(g, 2.2, d / 2 - 0.4, w / 2 - 0.4, d / 2 - 0.4, 1.8);
  lampPost(g, w / 2 - 1, -0.5); lampPost(g, -w / 2 + 1, -0.5);
  g.userData.entrance = V(ox, 0, oz + od / 2); g.userData.door = V(-1, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 0.8, w / 2 - 0.8, sz + sd / 2 + 0.4, d / 2 - 0.8]];
  g.userData.staffSpots.push(V(sx - sw / 3, 0, sz + sd / 2 + 2), V(sx, 0, sz + sd / 2 + 2.4), V(-w / 2 + 6.5, 0, d / 2 - 6.8), V(w / 2 - 4, 0, d / 2 - 4.8), V(ox, 0, oz + od / 2 + 1.2));
  g.userData.visitorSpots.push(V(ox + 1, 0, oz + od / 2 + 1.6));
  return g;
}

// ============================================================================================
// P1 — utilities, logistics, retail, hospitality, housing, transit
// ============================================================================================
function transformer(g, x, z, s = 1) {
  box(g, 3.2 * s, 2.6 * s, 2.2 * s, '#7f8c86', x, G0 + 0.4, z);
  box(g, 3.6 * s, 0.4, 2.6 * s, '#9a9890', x, G0, z);
  for (let i = 0; i < 6; i++) { box(g, 0.08, 2.0 * s, 0.6 * s, '#6f7c76', x - 1.3 * s + i * 0.52 * s, G0 + 0.7, z + 1.4 * s, 0, { cast: false }); box(g, 0.08, 2.0 * s, 0.6 * s, '#6f7c76', x - 1.3 * s + i * 0.52 * s, G0 + 0.7, z - 1.4 * s, 0, { cast: false }); }
  hcyl(g, 0.4 * s, 2.4 * s, '#7f8c86', x, G0 + 3.5 * s, z - 0.6 * s);
  for (let i = 0; i < 3; i++) { const bx = x - 0.9 * s + i * 0.9 * s; for (let k = 0; k < 4; k++) cyl(g, 0.17 - k * 0.012, 0.28, '#8a4a32', bx, G0 + 3.0 * s + k * 0.3, z + 0.3 * s); }
}
function gantry(g, x, z, span, h, depth = 0) {
  const st = metal('#a7adb0');
  for (const s of [-1, 1]) { box(g, 0.35, h, 0.35, st, x + s * span / 2, G0, z); box(g, 0.12, h * 0.9, 0.12, st, x + s * span / 2, G0, z + 0.8, 0, { cast: false }).rotation.x = -0.18; }
  box(g, span + 0.4, 0.4, 0.4, st, x, G0 + h - 0.4, z);
  for (let i = 0; i < 3; i++) { const ix = x - span / 3 + (i * span) / 3; box(g, 0.14, 1.4, 0.14, '#c9b9a0', ix, G0 + h - 1.8, z, 0, { cast: false }); box(g, 0.05, 0.05, depth || 8, '#3a3a3a', ix, G0 + h - 1.85, z + (depth || 8) / 2, 0, { cast: false }); }
}
function substation(spec = {}) {
  const w = spec.w ?? 28, d = spec.d ?? 22; const g = start('substation', w, d);
  slab(g, w, d, '#a39f96');
  pad(g, w - 2, d - 6, '#8f8b84', 0, -1.5);
  const n = Math.max(2, Math.min(3, Math.floor(w / 9)));
  for (let i = 0; i < n; i++) { const x = -w / 2 + 4 + i * ((w - 12) / Math.max(1, n - 1)) * 0.82; transformer(g, x, -d / 2 + 4.2); }
  gantry(g, -2, -d / 2 + 1.8, w * 0.62, 8.5, 0.01);
  gantry(g, -2, 1.8, w * 0.62, 7.0, 0.01);
  for (let i = 0; i < 3; i++) { const ix = -2 - w * 0.62 / 3 + (i * w * 0.62) / 3; box(g, 0.05, 0.05, 3.6, '#3a3a3a', ix, G0 + 5.2, -d / 2 + 3.6, 0, { cast: false }); box(g, 0.05, 0.05, 4.6, '#3a3a3a', ix, G0 + 5.2, -0.6, 0, { cast: false }); }
  for (let i = 0; i < 6; i++) { const x = -w / 2 + 3 + i * 2.2; cyl(g, 0.3, 1.4, '#9ea3a6', x, G0, 4.8); cyl(g, 0.16, 1.0, '#8a4a32', x, G0 + 1.4, 4.8); } // breakers
  // control kiosk
  const kx = w / 2 - 4, kz = d / 2 - 5;
  body(g, 6, 3.6, 4.6, '#d6d0c2', kx, kz);
  box(g, 6.4, 0.3, 5.0, '#5a6470', kx, G0 + 3.6, kz);
  band(g, 3.4, 1.1, kx - 0.6, G0 + 1.9, kz + 2.33, 0, 'office', 1.2);
  sign(g, '変電所', 'EVERLAND SUBSTATION', { w: 4.8, h: 0.75, x: kx, y: G0 + 3.1, z: kz + 2.42, bg: '#2a3442', fg: '#f2d43a' });
  fenceRect(g, -w / 2 + 0.4, w / 2 - 0.4, -d / 2 + 0.4, d / 2 - 0.4, 2.6, -w / 2 + 6, -w / 2 + 12, '#5e6a70');
  slideGate(g, 6, 2.2, -w / 2 + 9, d / 2 - 0.4);
  for (let i = 0; i < 3; i++) sign(g, '危険', 'DANGER', { w: 0.8, h: 0.6, x: -w / 2 + 14 + i * 4, y: G0 + 1.4, z: d / 2 - 0.34, bg: '#f2d43a', fg: '#1f1f1f', back: false, glowI: 0.3 });
  for (const [x, z] of [[-w / 2 + 1.4, -d / 2 + 1.4], [w / 2 - 1.4, -d / 2 + 1.4], [-w / 2 + 1.4, d / 2 - 2]]) { box(g, 0.18, 7, 0.18, '#7d858a', x, G0, z); box(g, 0.8, 0.4, 0.4, lampGlow(), x, G0 + 7, z, 0, { cast: false }); g.userData.lights.push(V(x, G0 + 7, z)); }
  g.userData.entrance = V(kx, 0, kz + 2.3); g.userData.door = V(-w / 2 + 9, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(kx - 1, 0, kz + 3.6), V(-w / 2 + 6, 0, 2.8), V(0, 0, 3.2));
  return g;
}

function powerPlant(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 32; const g = start('powerPlant', w, d);
  slab(g, w, d, '#a8a39a');
  // turbine hall
  const hw = w * 0.5, hd = d * 0.42, hx = -w / 2 + hw / 2 + 1, hz = -d / 2 + hd / 2 + 1, hh = 10;
  shed(g, hw, hh, hd, hx, hz, '#dfe3e4', '#4f6f86', 1.6);
  box(g, hw + 0.2, 1.0, hd + 0.2, '#2f6b8f', hx, G0 + hh - 2.2, hz);
  band(g, hw - 3, 1.2, hx, G0 + hh - 3.6, hz + hd / 2 + 0.03, 0, 'office', 1.6);
  sign(g, '発電所', 'EVERLAND POWER STATION', { w: 10, h: 1.1, x: hx, y: G0 + 5.4, z: hz + hd / 2 + 0.12, bg: '#2f6b8f', fg: '#ffffff' });
  shutter(g, 4.5, 5, hx + hw / 2 - 4, G0, hz + hd / 2 + 0.06, 0, '#e8eaec');
  // heat-recovery boilers + stacks
  for (let i = 0; i < 2; i++) {
    const bx = hx + hw / 2 + 4 + i * 6.4, bz = hz;
    body(g, 4.6, 9, 7, '#c9cfd2', bx, bz);
    box(g, 4.8, 0.6, 7.2, '#2f6b8f', bx, G0 + 7.6, bz); box(g, 1.4, 1.4, 3.2, '#b9c0c4', bx, G0 + 7.4, bz - 3.0); // band + duct to the stack
    for (let k = 0; k < 3; k++) box(g, 4.7, 0.12, 0.6, '#9aa3a8', bx, G0 + 2.2 + k * 2.2, bz + 3.6, 0, { cast: false }); // service walkways
    const sh = 24; cyl(g, 1.0, sh, '#e8e8e4', bx, G0, bz - 4);
    for (const y of [sh - 3.2, sh - 1.4]) cyl(g, 1.04, 0.9, '#c62a20', bx, G0 + y, bz - 4);
    box(g, 0.3, 0.3, 0.3, redLamp(), bx, G0 + sh + 0.1, bz - 4, 0, { cast: false });
    for (let k = 0; k < 4; k++) box(g, 0.8, 0.06, 0.06, '#7d858a', bx, G0 + 4 + k * 5, bz - 2.9, 0, { cast: false });
    g.userData.chimneys ??= []; g.userData.chimneys.push(V(bx, G0 + sh + 0.5, bz - 4));
  }
  // gas pipes (yellow) + cooling fans
  for (let i = 0; i < 3; i++) hcyl(g, 0.22, w * 0.6, '#e2b42a', -w * 0.1, G0 + 1 + i * 0.6, hz + hd / 2 + 2.2);
  for (let i = 0; i < 4; i++) { const x = hx - hw / 2 + 3 + i * 4; box(g, 3.4, 2.2, 3.4, '#c9cfd2', x, G0, hz + hd / 2 + 6); cyl24(g, 1.3, 0.1, '#3a4044', x, G0 + 2.2, hz + hd / 2 + 6); }
  // solar array (front right)
  const ax0 = 2, ax1 = w / 2 - 2, az0 = 3, az1 = d / 2 - 2;
  pad(g, ax1 - ax0, az1 - az0, '#8aa660', (ax0 + ax1) / 2, (az0 + az1) / 2);
  for (let z = az0 + 1.4; z < az1 - 0.6; z += 2.6) {
    const p = box(g, ax1 - ax0 - 1, 0.08, 1.8, metal('#2c3e66'), (ax0 + ax1) / 2, G0 + 0.9, z); p.rotation.x = -0.45;
    box(g, ax1 - ax0 - 1, 0.04, 0.04, '#8c9398', (ax0 + ax1) / 2, G0 + 0.4, z, 0, { cast: false });
  }
  fenceRect(g, -w / 2 + 0.4, w / 2 - 0.4, -d / 2 + 0.4, d / 2 - 0.4, 2.4, -w / 2 + 4, -w / 2 + 10);
  barrier(g, 5.4, -w / 2 + 4.3, d / 2 - 0.8);
  box(g, 2, 2.6, 2, '#e3ddd0', -w / 2 + 2.6, G0, d / 2 - 3); band(g, 1.4, 0.9, -w / 2 + 2.6, G0 + 1.7, d / 2 - 1.97, 0, 'office', 0.7);
  lampPost(g, -w / 2 + 12, d / 2 - 1.2); lampPost(g, hx + hw / 2 + 1, hz + hd / 2 + 1);
  g.userData.entrance = V(hx, 0, hz + hd / 2); g.userData.door = V(-w / 2 + 7, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(hx, 0, hz + hd / 2 + 1.4), V(hx + hw / 2 + 4, 0, hz + 4.6), V(-w / 2 + 2.6, 0, d / 2 - 1.5), V(hx - 4, 0, hz + hd / 2 + 3.6));
  return g;
}

function clarifier(g, x, z, r, ring = '#b9b3a8', water, spin = 0.04) {
  cyl24(g, r, 1.6, ring, x, G0, z);
  cyl24(g, r - 0.35, 0.05, water || waterMat(), x, G0 + 1.58, z);
  cyl(g, 0.5, 1.9, '#9ea3a6', x, G0, z);
  const br = new THREE.Group(); br.position.set(x, G0 + 1.9, z);
  box(br, r * 2 - 0.4, 0.25, 0.9, metal('#6f8fa6'), 0, 0, 0);
  for (const s of [-1, 1]) box(br, r * 2 - 0.4, 0.6, 0.05, '#e0e2e4', 0, 0.2, s * 0.45, 0, { cast: false });
  dyn(g, br, 'rotor', { update: (t) => { br.rotation.y = t * spin; } });
}
function waterPlant(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 32; const g = start('waterPlant', w, d);
  slab(g, w, d, '#aaa59b');
  pad(g, w - 2, d - 2, '#8aa660', 0, 0);
  const r = Math.min(6, d * 0.18);
  clarifier(g, -w / 2 + r + 2, -d / 2 + r + 2, r); clarifier(g, -w / 2 + r * 3 + 4, -d / 2 + r + 2, r);
  // rectangular sedimentation basins
  const sx = w / 2 - 9, sz = -d / 2 + 6;
  box(g, 14, 1.4, 9, '#b9b3a8', sx, G0, sz); for (let i = 0; i < 3; i++) box(g, 3.9, 0.05, 7.8, waterMat(), sx - 4.6 + i * 4.6, G0 + 1.38, sz, 0, { cast: false });
  for (let i = 0; i < 2; i++) box(g, 0.3, 0.2, 9, '#cfcac0', sx - 2.3 + i * 4.6, G0 + 1.4, sz);
  // filter hall + office
  const fw = w * 0.45, fd = d * 0.26, fx = -w / 2 + fw / 2 + 2, fz = d / 2 - fd / 2 - 3;
  body(g, fw, 6, fd, '#e7e3d8', fx, fz);
  addGeo(g, gableRoofGeo(fw, fd, 1.4, 0.4), metal('#4f7f9a'), fx, G0 + 6, fz);
  facade(g, { w: fw, d: fd, x: fx, z: fz, floors: 1, fh: 6, kind: 'office', sides: 'frl', winH: 0.4 });
  sign(g, '浄水場', 'WATER TREATMENT WORKS', { w: 9, h: 1.0, x: fx, y: G0 + 1.6, z: fz + fd / 2 + 0.12, bg: '#2f6b8f', fg: '#ffffff' });
  // blue pipe runs + elevated tank
  for (let i = 0; i < 2; i++) hcyl(g, 0.35, w * 0.55, '#3a78b8', w * 0.05, G0 + 0.5 + i * 0.8, -d / 2 + r * 2 + 3.6);
  const tx = w / 2 - 5, tz = d / 2 - 6;
  for (const [sx2, sz2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(g, 0.3, 8, 0.3, '#8c9398', tx + sx2 * 1.8, G0, tz + sz2 * 1.8);
  cyl24(g, 3, 3.6, '#d9e2e6', tx, G0 + 8, tz); cone(g, 3.1, 1.2, '#7aa6c0', tx, G0 + 11.6, tz);
  sign(g, 'EVER', '', { w: 3, h: 0.9, x: tx, y: G0 + 9.8, z: tz + 3.05, bg: '#3a78b8', fg: '#ffffff', back: false });
  body(g, 4, 3, 3.2, '#e7e3d8', 2, d / 2 - 3.5); band(g, 2.4, 0.9, 2, G0 + 1.8, d / 2 - 1.87, 0, 'office', 1.2); // pump house
  fenceRect(g, -w / 2 + 0.4, w / 2 - 0.4, -d / 2 + 0.4, d / 2 - 0.4, 2.0, 4.5, 10.5);
  barrier(g, 5.6, 4.7, d / 2 - 0.9);
  lampPost(g, 11.5, d / 2 - 1.2); lampPost(g, -2, -d / 2 + 2 * r + 2.6);
  g.userData.entrance = V(fx, 0, fz + fd / 2); g.userData.door = V(7.5, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(-w / 2 + r * 2 + 3, 0, -d / 2 + r * 2 + 3), V(sx, 0, sz + 5.6), V(fx + 2, 0, fz + fd / 2 + 1.2), V(2, 0, d / 2 - 1.4));
  return g;
}

function wastewaterPlant(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 32; const g = start('wastewaterPlant', w, d);
  slab(g, w, d, '#a7a298');
  const brown = mat('#6f7a52', { roughness: 0.15, metalness: 0.2, wet: true });
  // aeration basins (back, long)
  const bw = w * 0.56, bd = d * 0.34, bx = -w / 2 + bw / 2 + 1.5, bz = -d / 2 + bd / 2 + 1.5;
  box(g, bw, 1.6, bd, '#b5afa3', bx, G0, bz);
  for (let i = 0; i < 3; i++) { box(g, bw - 1, 0.05, bd / 3 - 0.8, brown, bx, G0 + 1.58, bz - bd / 3 + (i * bd) / 3, 0, { cast: false }); }
  for (let i = 0; i < 2; i++) box(g, bw, 0.25, 0.5, '#cfcac0', bx, G0 + 1.6, bz - bd / 6 + (i * bd) / 3 - 0 * 0);
  for (let i = 0; i < 8; i++) box(g, 0.6, 0.06, 0.6, '#d9e4d0', bx - bw / 2 + 2 + i * (bw - 4) / 7, G0 + 1.61, bz + ((i % 3) - 1) * bd / 3, 0, { cast: false }); // bubbles
  // clarifiers
  const r = Math.min(5, d * 0.15);
  clarifier(g, w / 2 - r - 1.5, -d / 2 + r + 1.5, r, '#b5afa3', brown, 0.03);
  clarifier(g, w / 2 - r - 1.5, -d / 2 + r * 3 + 3, r, '#b5afa3', brown, -0.03);
  // egg-shaped digesters
  for (let i = 0; i < 2; i++) { const x = -w / 2 + 5 + i * 7; sph(g, 2.8, metal('#c9ced2'), x, G0 + 4.4, d / 2 - 6.5, 1.6); cyl(g, 0.8, 1.4, '#9ea3a6', x, G0, d / 2 - 6.5); box(g, 0.1, 0.1, 6, '#7d858a', x, G0 + 8.6, d / 2 - 6.5 + 0, 0, { cast: false }); }
  // control building
  const cw = w * 0.3, cd = d * 0.22, cx = 2 + cw / 2 - 2, cz = d / 2 - cd / 2 - 2;
  body(g, cw, 6.4, cd, '#e2ddd1', cx, cz);
  facade(g, { w: cw, d: cd, x: cx, z: cz, floors: 2, fh: 3.2, kind: 'office', sides: 'frl', lines: '#5d8a6a', pane: 1.3 });
  parapet(g, cw, cd, cx, cz, G0 + 6.4, '#5d8a6a', 0.5);
  sign(g, '浄化センター', 'WASTEWATER WORKS', { w: cw - 1, h: 0.9, x: cx, y: G0 + 3.3, z: cz + cd / 2 + 0.12, bg: '#3d6e52', fg: '#ffffff' });
  for (let i = 0; i < 2; i++) hcyl(g, 0.4, w * 0.5, '#7a6a52', -2, G0 + 0.5 + i * 0.9, bz + bd / 2 + 1.6);
  fenceRect(g, -w / 2 + 0.4, w / 2 - 0.4, -d / 2 + 0.4, d / 2 - 0.4, 2.0, w / 2 - 9, w / 2 - 3);
  barrier(g, 5.4, w / 2 - 8.7, d / 2 - 0.9);
  for (let i = 0; i < 3; i++) tree(g, -w / 2 + 2 + i * 3, d / 2 - 2, 0.9, 'pine', i);
  lampPost(g, w / 2 - 2, d / 2 - 1.4); lampPost(g, bx, bz + bd / 2 + 0.6);
  g.userData.entrance = V(cx, 0, cz + cd / 2); g.userData.door = V(w / 2 - 6, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(bx, 0, bz + bd / 2 + 0.8), V(w / 2 - r * 2 - 2.4, 0, -d / 2 + r * 2 + 2), V(cx, 0, cz + cd / 2 + 1.2), V(-w / 2 + 8.5, 0, d / 2 - 2.6));
  return g;
}

function wasteDepot(spec = {}) {
  const w = spec.w ?? 36, d = spec.d ?? 28; const g = start('wasteDepot', w, d);
  slab(g, w, d, '#a39e94');
  // transfer shed with open bays
  const sw = w * 0.52, sd = d * 0.46, sx = -w / 2 + sw / 2 + 1, sz = -d / 2 + sd / 2 + 1, sh = 8;
  body(g, sw, sh, sd, corrug('#7fa58a'), sx, sz);
  addGeo(g, gableRoofGeo(sw, sd, 1.4, 0.5), metal('#4e6b5c'), sx, G0 + sh, sz);
  const f = sz + sd / 2;
  for (let i = 0; i < 2; i++) { const x = sx - sw / 4 + (i * sw) / 2; box(g, sw / 2 - 2, 6, 0.1, interior(), x, G0, f + 0.03, 0, { cast: false }); box(g, sw / 2 - 1.6, 0.4, 0.3, '#f2c230', x, G0 + 6, f + 0.1); g.userData.vehicleBays.push({ pos: V(x, 0, f + 5), rot: PI, kind: 'garbageTruck' }); }
  sign(g, '清掃センター', 'EVERLAND RECYCLING CENTRE', { w: sw - 3, h: 1.0, x: sx, y: G0 + sh - 0.9, z: f + 0.12, bg: '#2f6b4f', fg: '#ffffff' });
  // coloured recycling bays (right)
  const kinds = [['#3a78c8', 'プラ', 'PLASTIC'], ['#3f9a55', 'びん', 'GLASS'], ['#e8b931', 'かん', 'CANS'], ['#9a6a3e', '紙', 'PAPER'], ['#c8402e', '有害', 'HAZARD']];
  const bayW = (w - sw - 3.5) / kinds.length, by0 = sx + sw / 2 + 1.5, bzB = -d / 2 + 4.5;
  for (let i = 0; i < kinds.length; i++) {
    const x = by0 + bayW * (i + 0.5), [c, jp, en] = kinds[i];
    box(g, 0.35, 2.2, 6.5, '#b9b3a8', x - bayW / 2, G0, bzB);
    pad(g, bayW - 0.4, 5.6, c, x, bzB, 0.02);
    for (let k = 0; k < 3; k++) box(g, bayW * 0.5, 0.5 + (k % 2) * 0.3, 0.9, c, x + ((k % 2) - 0.5) * 0.4, G0 + 0.05, bzB - 1.6 + k * 1.2);
    sign(g, jp, en, { w: bayW - 0.5, h: 0.75, x, y: G0 + 3.2, z: bzB - 3.0, bg: c, fg: '#ffffff', glowI: 0.8 });
    box(g, 0.1, 2.8, 0.1, '#5a6066', x, G0, bzB - 3.1, 0, { cast: false });
  }
  box(g, 0.35, 2.2, 6.5, '#b9b3a8', by0 + bayW * kinds.length, G0, bzB);
  // skip bins + compactor
  for (let i = 0; i < 3; i++) { box(g, 3.4, 1.4, 1.8, ['#2f6b4f', '#3a78c8', '#d4a017'][i], by0 + 1.8 + i * 3.8, G0, 2.2); }
  box(g, 3.4, 2.4, 2.6, '#c9cfd2', sx + sw / 2 - 2, G0, f + 2.4); box(g, 2.6, 0.5, 0.2, '#f2c230', sx + sw / 2 - 2, G0 + 2.0, f + 3.7);
  // weighbridge + booth + barrier
  const wx = w / 2 - 6, wz = d / 2 - 4;
  box(g, 3.4, 0.12, 8, '#6e7378', wx, G0, wz - 1.4); line(g, 3.2, 0.12, wx, wz - 5.3, '#f2c230', 0.13); line(g, 3.2, 0.12, wx, wz + 2.5, '#f2c230', 0.13);
  body(g, 2.2, 2.6, 2.2, '#e3ddd0', wx + 3.4, wz); band(g, 1.6, 0.9, wx + 3.4 - 1.13, G0 + 1.7, wz, -PI / 2, 'office', 0.8);
  barrier(g, 3.4, wx + 1.9, wz + 3, PI);
  lampPost(g, by0, 6); lampPost(g, -w / 2 + 1.2, d / 2 - 1.2);
  g.userData.entrance = V(wx + 3.4, 0, wz + 1.1); g.userData.door = V(wx, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 1, w / 2 - 1, f + 0.4, d / 2 - 0.5]];
  g.userData.staffSpots.push(V(by0 + bayW, 0, bzB + 3.8), V(by0 + bayW * 3, 0, bzB + 3.8), V(sx, 0, f + 2), V(wx + 2.2, 0, wz + 1.6), V(sx + sw / 2 - 2, 0, f + 4.4));
  return g;
}

function dockDoors(g, n, w, x, z, y, color = '#ffffff', kind = 'truck') {
  const span = w / n;
  for (let i = 0; i < n; i++) {
    const dx = x - w / 2 + span * (i + 0.5);
    box(g, 3.6, 3.6, 0.3, '#2b2d30', dx, y - 0.2, z + 0.02, 0, { cast: false }); // dock seal
    shutter(g, 3.0, 3.0, dx, y, z + 0.2, 0, color);
    box(g, 2.6, 0.08, 1.2, metal('#8c9398'), dx, y - 0.08, z + 0.85); // leveller
    for (const s of [-1, 1]) box(g, 0.3, 0.45, 0.3, '#1f1f1f', dx + s * 1.5, y - 0.7, z + 0.3, 0, { cast: false }); // bumpers
    g.userData.vehicleBays.push({ pos: V(dx, 0, z + 5.2), rot: PI, kind, door: g.userData.dynamic.length - 1 });
    line(g, 0.12, 9, dx - 1.75, z + 5.4, '#f2c230'); line(g, 0.12, 9, dx + 1.75, z + 5.4, '#f2c230');
  }
}
function warehouse(spec = {}) {
  const w = spec.w ?? 32, d = spec.d ?? 22; const g = start('warehouse', w, d); const v = Math.abs(Math.floor(Number(spec.variant ?? spec.seed ?? 0)) || 0) % 3;
  slab(g, w, d, '#9e9a92');
  pad(g, w - 1, d * 0.38, '#5d6166', 0, d / 2 - d * 0.19 - 0.3);
  const wall = ['#d6dadb', '#c9b89a', '#b8c7cf'][v], band2 = ['#2f6b8f', '#c0572e', '#3d6e52'][v], roofC = ['#5a6a76', '#6a5a4e', '#4f6658'][v];
  const sw = w - 2, sd = d * 0.56, sz = -d / 2 + sd / 2 + 0.6, sh = 8.5;
  // raised dock floor
  box(g, sw, 1.2, sd, '#9a958c', 0, G0, sz);
  body(g, sw, sh - 1.2, sd, corrug(wall), 0, sz, G0 + 1.2);
  addGeo(g, gableRoofGeo(sw, sd, 1.3, 0.5), metal(roofC), 0, G0 + sh, sz);
  box(g, sw + 0.15, 0.7, sd + 0.15, band2, 0, G0 + sh - 1.4, sz);
  const f = sz + sd / 2;
  const n = Math.max(2, Math.min(5, Math.floor((sw - 8) / 5)));
  dockDoors(g, n, sw - 9, 3.5, f, G0 + 1.2, '#ffffff');
  canopy(g, sw - 8, 1.3, 3.5, f + 0.65, G0 + 5.0, '#c9cfd2', '#8c9398', false);
  // office annex (left front)
  const ow = 7, od = 6, ox = -sw / 2 + ow / 2, oz = f + od / 2 - 0.5;
  body(g, ow, 6.4, od, '#ece8de', ox, oz);
  facade(g, { w: ow, d: od, x: ox, z: oz, floors: 2, fh: 3.2, kind: 'office', sides: 'frl', pane: 1.2, inset: 0.6 });
  parapet(g, ow, od, ox, oz, G0 + 6.4, band2, 0.5);
  sign(g, `倉庫 ${v + 1}号`, `EVER LOGISTICS · WAREHOUSE ${v + 1}`, { w: Math.min(16, sw * 0.5), h: 1.4, x: 3.5, y: G0 + sh - 2.6, z: f + 0.1, bg: band2, fg: '#ffffff' });
  // pallet stacks + forklift lane
  pallets(g, -sw / 2 + 0.8, -d / 2 + 1.2, 0, v);
  pallets(g, sw / 2 - 3.2, d / 2 - 3.6, 4, v + 1); pallets(g, -sw / 2 + 8.5, d / 2 - 3.6, 3, v + 2);
  line(g, sw - 10, 0.15, 3.5, d / 2 - 1.0, '#f2c230');
  lampPost(g, sw / 2 - 0.4, f + 1.6); lampPost(g, -sw / 2 + 0.6, d / 2 - 1.0);
  g.userData.entrance = V(ox, 0, oz + od / 2); g.userData.door = V(ox, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 0.5, w / 2 - 0.5, f + 0.4, d / 2 - 0.5]];
  g.userData.staffSpots.push(V(-2, 0, f + 2), V(5, 0, f + 2), V(sw / 2 - 2, 0, d / 2 - 1.6), V(ox + ow / 2 + 1, 0, oz + 1));
  return g;
}

function coldStore(spec = {}) {
  const w = spec.w ?? 26, d = spec.d ?? 20; const g = start('coldStore', w, d);
  slab(g, w, d, '#9e9a92'); pad(g, w - 1, d * 0.36, '#5d6166', 0, d / 2 - d * 0.18 - 0.3);
  const sw = w - 2, sd = d * 0.58, sz = -d / 2 + sd / 2 + 0.6, sh = 8;
  box(g, sw, 1.2, sd, '#9a958c', 0, G0, sz);
  const panel = cached('coldPanel', () => mat('#f4f6f7', { map: tex('panelT', 64, 64, (c, W, H) => { c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H); c.fillStyle = '#d5dadd'; c.fillRect(0, 0, W, 2); c.fillRect(0, 32, W, 2); }, [1, 6]), roughness: 0.5 }));
  body(g, sw, sh - 1.2, sd, panel, 0, sz, G0 + 1.2);
  box(g, sw + 0.15, 0.9, sd + 0.15, '#3a8ad0', 0, G0 + sh - 2.2, sz); box(g, sw + 0.15, 0.25, sd + 0.15, '#9fd0f2', 0, G0 + sh - 2.6, sz);
  box(g, sw + 0.3, 0.4, sd + 0.3, '#cfd5d8', 0, G0 + sh, sz);
  for (let i = 0; i < 4; i++) { const x = -sw / 2 + 3 + i * ((sw - 6) / 3); box(g, 3, 1.4, 2.2, '#dfe3e5', x, G0 + sh + 0.4, sz - 1); cyl24(g, 0.8, 0.08, '#3a4044', x - 0.7, G0 + sh + 1.8, sz - 1); cyl24(g, 0.8, 0.08, '#3a4044', x + 0.7, G0 + sh + 1.8, sz - 1); }
  const f = sz + sd / 2;
  dockDoors(g, 3, sw - 8, 2.5, f, G0 + 1.2, '#dff0fb', 'reefer');
  sign(g, '冷蔵倉庫', 'EVER COLD STORAGE', { w: 9, h: 1.2, x: 2.5, y: G0 + sh - 1.75, z: f + 0.12, bg: '#ffffff', fg: '#2a6fb5' });
  body(g, 5, 3.4, 4, '#e8ecee', -sw / 2 + 2.5, f + 2); band(g, 3.4, 1.1, -sw / 2 + 2.5, G0 + 2, f + 4.03, 0, 'office', 1.1);
  sph(g, 0.25, blueLamp(), -sw / 2 + 5.1, G0 + 3.0, f + 3.9).castShadow = false;
  lampPost(g, sw / 2 - 0.4, d / 2 - 1.0);
  g.userData.entrance = V(-sw / 2 + 2.5, 0, f + 4); g.userData.door = V(-sw / 2 + 2.5, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(0, 0, f + 2.2), V(6, 0, f + 2.2), V(-sw / 2 + 5.4, 0, f + 5.2));
  return g;
}

function port(spec = {}) {
  const w = spec.w ?? 60, d = spec.d ?? 40; const g = start('port', w, d);
  // deck + quay wall (back edge sits over water; the wall drops to -4)
  box(g, w, 0.4, d, '#b9b4aa', 0, -0.28, 0, 0, { cast: false });
  box(g, w, 4.5, 1.2, '#9e988c', 0, -4.4, -d / 2 + 0.6);
  for (let x = -w / 2 + 2; x < w / 2; x += 4) box(g, 0.5, 4.6, 0.5, '#7d776c', x, -4.4, -d / 2 - 0.1, 0, { cast: false });
  line(g, w, 0.3, 0, -d / 2 + 1.5, '#f2c230');
  for (let x = -w / 2 + 3; x < w / 2; x += 6) { cyl(g, 0.28, 0.6, '#2b2d30', x, G0, -d / 2 + 0.7); box(g, 1.4, 1.2, 0.35, '#1f1f1f', x + 3, -1.2, -d / 2 - 0.1, 0, { cast: false }); }
  // ferry terminal (front-left)
  const tw = w * 0.32, td = d * 0.34, tx = -w / 2 + tw / 2 + 1.5, tz = d / 2 - td / 2 - 3;
  body(g, tw, 6.8, td, '#eef0ee', tx, tz);
  facade(g, { w: tw, d: td, x: tx, z: tz, floors: 2, fh: 3.4, kind: 'office', sides: 'frbl', winH: 0.62, pane: 1.5 });
  const roof = mesh(g, archGeo(td + 2, tw + 2, 1.8), metalDS('#d9dfe2'), tx, G0 + 6.8, tz); roof.rotation.y = PI / 2;
  sign(g, 'フェリーターミナル', 'EVERLAND FERRY TERMINAL', { w: tw - 2, h: 1.0, x: tx, y: G0 + 3.5, z: tz + td / 2 + 0.14, bg: '#1d5f8a', fg: '#ffffff' });
  canopy(g, 6, 2.6, tx, tz + td / 2 + 1.3, G0 + 3.0, '#d9dfe2'); glassDoors(g, 4, 2.6, tx, G0, tz + td / 2 + 0.02);
  // covered gangway to the ferry berth
  const gz0 = tz - td / 2, gx = tx - tw / 4;
  box(g, 2.4, 2.6, gz0 + d / 2 - 1.5, '#d9dfe2', gx, G0 + 4.0, (gz0 + -d / 2 + 1.5) / 2);
  band(g, gz0 + d / 2 - 2.5, 1.0, gx + 1.23, G0 + 5.3, (gz0 + -d / 2 + 1.5) / 2, PI / 2, 'office', 1.5);
  for (const z of [gz0 - 3, -d / 2 + 3]) box(g, 0.4, 4.0, 0.4, '#8c9398', gx, G0, z);
  // fish market hall (front-centre-right) with sawtooth roof
  const mw = w * 0.3, md = d * 0.26, mx = w * 0.05 + mw / 2 - 3, mz = d / 2 - md / 2 - 1.5;
  body(g, mw, 4.4, md, '#e3ddcf', mx, mz);
  for (let i = 0; i < 4; i++) addGeo(g, gableRoofGeo(md, mw / 4, 1.1, 0.15), metal('#5f7f8a'), mx - mw / 2 + mw / 8 + (i * mw) / 4, G0 + 4.4, mz).rotation.y = PI / 2;
  box(g, mw - 2, 2.8, 0.1, interior(), mx, G0, mz + md / 2 + 0.03, 0, { cast: false });
  canopy(g, mw, 3, mx, mz + md / 2 + 1.5, G0 + 3.3, '#5f7f8a', '#8c9398');
  sign(g, '魚市場', 'FISH MARKET', { w: 6, h: 1.0, x: mx, y: G0 + 4.2, z: mz + md / 2 + 3.02, bg: '#1d5f8a', fg: '#ffffff' });
  for (let i = 0; i < 6; i++) box(g, 1.1, 0.4 + (i % 2) * 0.4, 0.7, i % 3 ? '#f4f4f0' : '#3a78c8', mx - mw / 2 + 2 + i * 1.6, G0, mz + md / 2 + 2.2); // styrofoam & crates
  // container stacks (right)
  const cx0 = Math.max(-w / 2 + tw + 4, 2), cz0 = -d / 2 + 6;
  const cc = ['#c0572e', '#2f6b8f', '#3d6e52', '#d4a017', '#8a3b5a', '#5a6a76'];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) { const hgt = 1 + ((r * 2 + c) % 3); for (let k = 0; k < hgt; k++) container(g, cx0 + c * 7.2, G0 + k * 2.55, cz0 + r * 2.7, cc[(r * 3 + c + k * 2) % cc.length]); }
  // quay crane (rail-mounted gantry) — trolley is dynamic
  const qx = w / 2 - 8, qz = -d / 2 + 4.5, ch = 22, red = mat('#d9452b'), wh = mat('#f0f0ec');
  for (const s of [-1, 1]) {
    for (const z of [-3, 3]) box(g, 0.8, ch, 0.8, red, qx + s * 4, G0, qz + z);
    box(g, 0.6, 0.6, 7, red, qx + s * 4, G0 + 1.5, qz); box(g, 0.6, 0.6, 7, red, qx + s * 4, G0 + ch - 7, qz);
    box(g, w - 2, 0.2, 0.2, '#3a3a3a', 0, G0 + 0.02, qz + s * 3, 0, { cast: false }); // crane rails along the quay
  }
  box(g, 9, 1.0, 1.0, red, qx, G0 + ch - 7, qz - 3); box(g, 9, 1.0, 1.0, red, qx, G0 + ch - 7, qz + 3);
  box(g, 3.2, 1.2, 34, wh, qx, G0 + ch, qz - 9); // boom over the water (-z) and back-reach
  box(g, 2.6, 4, 2.6, red, qx, G0 + ch + 1.2, qz + 2); for (const s of [-1, 1]) { const st = box(g, 0.2, 0.2, 18, '#6d6d6d', qx + s * 1.2, G0 + ch + 3.5, qz - 7, 0, { cast: false }); st.rotation.x = -0.2; }
  box(g, 2.4, 2, 2.6, '#e8eaec', qx + 2, G0 + ch - 2.4, qz - 1); band(g, 2.4, 0.9, qx + 2, G0 + ch - 1.2, qz + 0.33, 0, 'office', 1.2);
  box(g, 0.5, 0.5, 0.5, redLamp(), qx, G0 + ch + 5.4, qz + 2, 0, { cast: false });
  const trolley = new THREE.Group(); trolley.position.set(qx, G0 + ch - 0.9, qz);
  box(trolley, 3, 1.0, 2.4, '#3a3a3a', 0, 0, 0); box(trolley, 0.08, 9, 0.08, '#2a2a2a', 0, -9, 0, 0, { cast: false }); box(trolley, 2.6, 0.5, 6, '#f2c230', 0, -9.5, 0);
  dyn(g, trolley, 'craneTrolley', { update: (t) => { trolley.position.z = qz - 8 + Math.sin(t * 0.15) * 9; } });
  // customs kiosk + barrier at the gate
  const kx = w * 0.05 + 2 + mw - 3, kz = d / 2 - 2.5;
  body(g, 2.4, 2.8, 2.4, '#eef0ee', kx + 1, kz); box(g, 2.8, 0.25, 2.8, '#1d5f8a', kx + 1, G0 + 2.8, kz);
  band(g, 1.8, 1.0, kx + 1, G0 + 1.7, kz + 1.23, 0, 'office', 0.9);
  sign(g, '税関', 'CUSTOMS', { w: 2.2, h: 0.55, x: kx + 1, y: G0 + 3.4, z: kz + 1.42, bg: '#1d5f8a', fg: '#ffffff' });
  barrier(g, 5, kx + 2.5, kz - 1.8, 0);
  for (let x = -w / 2 + 4; x < w / 2 - 2; x += 14) lampPost(g, x, -d / 2 + 2.4, 7);
  g.userData.quayEdge = [V(-w / 2, 0, -d / 2), V(w / 2, 0, -d / 2)];
  g.userData.berths = [{ kind: 'ferry', pos: V(gx, 0, -d / 2 - 5), rot: PI / 2 }, { kind: 'cargo', pos: V(qx - 4, 0, -d / 2 - 7), rot: PI / 2 }, { kind: 'fishing', pos: V(mx, 0, -d / 2 - 4), rot: PI / 2 }];
  g.userData.entrance = V(tx, 0, tz + td / 2); g.userData.door = V(tx, 0, d / 2 + 0.8);
  g.userData.vehicleBays.push({ pos: V(kx + 6, 0, kz - 6), rot: PI / 2, kind: 'truck' }, { pos: V(cx0 + 3, 0, cz0 + 9.2), rot: PI / 2, kind: 'truck' });
  g.userData.walkable = [[-w / 2 + 0.5, w / 2 - 0.5, -d / 2 + 1, tz - td / 2 - 0.5]];
  g.userData.staffSpots.push(V(mx - 3, 0, mz + md / 2 + 1.2), V(mx + 3, 0, mz + md / 2 + 1.2), V(qx - 5, 0, qz + 4), V(cx0 + 3, 0, cz0 + 8), V(kx + 1, 0, kz + 2), V(gx + 3, 0, -d / 2 + 2.4), V(-w / 2 + 6, 0, -d / 2 + 2.4));
  g.userData.visitorSpots.push(V(tx - 2, 0, tz + td / 2 + 1.8), V(tx + 2, 0, tz + td / 2 + 1.8), V(mx - 5, 0, mz + md / 2 + 3.6), V(mx + 4, 0, mz + md / 2 + 3.6));
  return g;
}

function supermarket(spec = {}) {
  const w = spec.w ?? 30, d = spec.d ?? 24; const g = start('supermarket', w, d);
  slab(g, w, d, '#bcb7ad'); pad(g, w - 1, d * 0.34, '#5d6166', 0, d / 2 - d * 0.17 - 0.3);
  const bw = w - 2, bd = d * 0.58, bz = -d / 2 + bd / 2 + 0.6, H = 6.4;
  body(g, bw, H, bd, '#f1ebdc', 0, bz);
  box(g, bw + 0.3, 1.6, bd + 0.3, '#e0572e', 0, G0 + H - 1.6, bz); roofCap(g, bw, bd, 0, bz, G0 + H); box(g, bw + 0.35, 0.25, bd + 0.35, '#f2c230', 0, G0 + H - 1.85, bz);
  const f = bz + bd / 2;
  band(g, bw - 4, 3.0, 0, G0 + 1.7, f + 0.04, 0, 'shop', 2.0);
  for (let i = 0; i < 7; i++) box(g, 0.14, 3.2, 0.12, '#3c4248', -(bw - 4) / 2 + (i * (bw - 4)) / 6, G0, f + 0.08, 0, { cast: false });
  sign(g, 'スーパー エバマート', 'EVERMART · 新鮮食品', { w: bw * 0.6, h: 1.25, x: 0, y: G0 + H - 0.8, z: f + 0.22, bg: '#e0572e', fg: '#ffffff', frame: '#b8441f', glowI: 1.3 });
  sign(g, '新鮮', '', { w: 1.2, h: 1.2, x: bw / 2 + 0.2, y: G0 + H - 0.8, z: f - 1, ry: PI / 2, bg: '#f2c230', fg: '#b8441f', back: false });
  canopy(g, 9, 3, 0, f + 1.5, G0 + 3.4, '#e0572e', '#8c9398');
  // produce stand under the canopy
  for (let i = 0; i < 4; i++) { box(g, 1.3, 0.8, 0.9, '#a07848', -bw / 2 + 2.2 + i * 1.5, G0, f + 0.9); box(g, 1.2, 0.2, 0.8, ['#e2574c', '#7cc36a', '#f2b134', '#9a5ad0'][i], -bw / 2 + 2.2 + i * 1.5, G0 + 0.8, f + 0.9, 0, { cast: false }); }
  for (let i = 0; i < 3; i++) nobori(g, ['特売', '朝どれ', '惣菜'][i], ['#d8261b', '#2f8a3a', '#2a5fb8'][i], bw / 2 - 1 - i * 1.4, f + 2.3);
  // cart corral + bikes + parking
  for (let i = 0; i < 4; i++) { box(g, 0.6, 0.6, 0.9, metal('#b9c0c5'), 6 + i * 0.25, G0 + 0.25, f + 2.2 + i * 0.05); }
  box(g, 2.2, 0.06, 1.2, '#8c9398', 6.4, G0 + 1.0, f + 2.3);
  bikeRack(g, 7, -bw / 2 + 4, d / 2 - 1.4, 0, true);
  parkingRow(g, 5, 2.6, 4.6, 6, d / 2 - 2.8);
  for (let i = 0; i < 5; i++) g.userData.vehicleBays.push({ pos: V(6 - 5.2 + i * 2.6, 0, d / 2 - 2.8), rot: 0, kind: 'car' });
  roofUnits(g, -bw / 4, bz - 2, G0 + H + 0.1, 4, 4, 2); roofUnits(g, bw / 4, bz + 1, G0 + H + 0.1, 3, 4, 5);
  // rear loading dock
  shutter(g, 3.4, 3.2, bw / 2 - 4, G0, bz - bd / 2 - 0.06, PI, '#ffffff');
  g.userData.vehicleBays.push({ pos: V(bw / 2 - 4, 0, bz - bd / 2 - 1.5), rot: 0, kind: 'delivery', door: g.userData.dynamic.length - 1 });
  vendingRow(g, 2, bw / 2 - 1.4, f + 0.6, 0);
  lampPost(g, -1, d / 2 - 0.8); lampPost(g, w / 2 - 1.4, d / 2 - 0.8);
  g.userData.entrance = V(0, 0, f); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.visitorSpots.push(V(-2, 0, f + 2.0), V(2, 0, f + 2.0), V(-bw / 2 + 3, 0, f + 2.4), V(6.4, 0, f + 3.4));
  g.userData.staffSpots.push(V(bw / 2 - 4, 0, bz - bd / 2 - 0.9), V(-bw / 2 + 4, 0, f + 2.2));
  return g;
}

function hotel(spec = {}) {
  const w = spec.w ?? 36, d = spec.d ?? 28; const g = start('hotel', w, d);
  slab(g, w, d, '#b9b0a0');
  const plaster = '#efe6d4', timber = '#4a3426';
  // main two-storey wing
  const mw = w * 0.62, md = d * 0.4, mx = -w / 2 + mw / 2 + 1.5, mz = -d / 2 + md / 2 + 1.5, h1 = 3.4, h2 = 3.2;
  body(g, mw, h1, md, cached('sid', () => mat('#ffffff', { map: woodSidingTex(), roughness: 0.9 })), mx, mz);
  facade(g, { w: mw, d: md, x: mx, z: mz, floors: 1, fh: h1, kind: 'shoji', sides: 'frl', winH: 0.5, pane: 1.1 });
  addGeo(g, hipRoofGeo(mw, md, 0.8, 0.9), roofMat(), mx, G0 + h1, mz);
  box(g, mw - 1.4, h2, md - 1.4, plaster, mx, G0 + h1, mz);
  for (let i = 0; i < Math.floor(mw / 2.6); i++) box(g, 0.16, h2, 0.16, timber, mx - mw / 2 + 0.9 + i * 2.6, G0 + h1, mz + md / 2 - 0.62, 0, { cast: false });
  band(g, mw - 2.6, 1.3, mx, G0 + h1 + 1.5, mz + md / 2 - 0.66, 0, 'shoji', 1.0);
  band(g, md - 2.6, 1.3, mx + mw / 2 - 0.66, G0 + h1 + 1.5, mz, PI / 2, 'shoji', 1.0);
  box(g, mw - 1.2, 0.1, 1.0, timber, mx, G0 + h1 + 0.8, mz + md / 2 - 0.1); // balcony rail
  addGeo(g, hipRoofGeo(mw - 1.4, md - 1.4, 2.4, 1.0), roofMat(), mx, G0 + h1 + h2, mz);
  box(g, Math.max(1, mw - md + 0.4), 0.3, 0.3, '#2b3038', mx, G0 + h1 + h2 + 2.3, mz); // ridge cap
  // genkan porch with gable roof, noren & lanterns
  const ex = mx + mw * 0.18, ef = mz + md / 2;
  box(g, 5, 0.3, 3.6, '#a09a90', ex, G0, ef + 1.8);
  for (const s of [-1, 1]) for (const z of [0.4, 3.2]) box(g, 0.28, 3.1, 0.28, timber, ex + s * 2.1, G0 + 0.3, ef + z);
  addGeo(g, gableRoofGeo(5, 3.8, 1.4, 0.5), roofMat(), ex, G0 + 3.4, ef + 1.8).rotation.y = PI / 2;
  box(g, 3.4, 2.4, 0.1, interior(), ex, G0 + 0.3, ef + 0.04, 0, { cast: false });
  const nm = cached('ryoNoren', () => mat('#ffffff', { map: norenTex('旅館', '#2c3f6b'), side: THREE.DoubleSide, sway: 0.35 }));
  plane(g, 3.2, 1.0, nm, ex, G0 + 2.5, ef + 0.4);
  for (const s of [-1, 1]) sph(g, 0.3, lanternGlow(), ex + s * 2.1, G0 + 2.6, ef + 3.4, 1.35).castShadow = false;
  sign(g, '海辺旅館', '', { w: 0.8, h: 2.6, x: ex + 3.2, y: G0 + 1.6, z: ef + 3.4, bg: '#3a2a20', fg: '#f3e2c0', vertical: true, glowI: 1.0 });
  sign(g, '旅館 うみかぜ', 'SEASIDE RYOKAN UMIKAZE', { w: 7, h: 1.0, x: mx - mw * 0.2, y: G0 + h1 - 0.55, z: ef + 0.95, bg: '#2a2420', fg: '#f3e2c0' });
  // side wing (+x) with onsen
  const sw = w - mw - 4.5, sd = md * 0.86, sx = w / 2 - sw / 2 - 1.5, sz = mz + 0.4;
  body(g, sw, 3.4, sd, plaster, sx, sz);
  facade(g, { w: sw, d: sd, x: sx, z: sz, floors: 1, fh: 3.4, kind: 'shoji', sides: 'fr', winH: 0.45, pane: 1.0 });
  addGeo(g, gableRoofGeo(sw, sd, 1.7, 0.7), roofMat(), sx, G0 + 3.4, sz);
  sign(g, '♨ 温泉', 'ONSEN', { w: 3, h: 0.7, x: sx, y: G0 + 2.7, z: sz + sd / 2 + 0.12, bg: '#8a2a20', fg: '#ffffff' });
  cyl(g, 0.3, 4.5, '#8a8a84', sx + sw / 2 - 1, G0 + 3.4, sz - sd / 2 + 1);
  g.userData.chimneys = [V(sx + sw / 2 - 1, G0 + 8, sz - sd / 2 + 1)];
  // garden: pond, rocks, pine, stone lanterns, maple
  const gz = ef + 3.6 + (d / 2 - ef - 3.6) / 2;
  pad(g, mw * 0.6, d / 2 - ef - 4.4, '#6f9a44', mx - mw * 0.2, gz);
  const pond = new THREE.Mesh(CYL24, waterMat()); pond.scale.set(7, 0.05, 3.6); pond.position.set(mx - mw * 0.22, G0 + 0.05, gz); g.add(pond);
  for (let i = 0; i < 5; i++) sph(g, 0.35 + (i % 2) * 0.2, '#8e8a84', mx - mw * 0.22 - 3.6 + i * 1.8, G0 + 0.2, gz + 1.8 - (i % 3) * 1.6, 0.6);
  tree(g, mx - mw / 2 + 2.2, gz, 1.0, 'pine', 0); tree(g, mx - mw * 0.05, gz + 0.6, 0.8, 'round', 1);
  for (const x of [mx - mw * 0.36, mx - mw * 0.06]) { cyl(g, 0.16, 0.8, '#a09a90', x, G0, gz - 2.0); box(g, 0.45, 0.42, 0.45, lanternGlow(), x, G0 + 0.8, gz - 2.0); cone(g, 0.5, 0.35, '#a09a90', x, G0 + 1.22, gz - 2.0); g.userData.lights.push(V(x, G0 + 1, gz - 2)); }
  // bamboo fence (front) with gate gap
  for (let x = -w / 2 + 0.6; x < w / 2 - 0.4; x += 0.3) { if (Math.abs(x - ex) < 2.4) continue; box(g, 0.12, 1.5, 0.12, '#b5a25c', x, G0, d / 2 - 0.4, 0, { cast: false }); }
  box(g, w - 0.8, 0.08, 0.16, '#6b5a30', 0, G0 + 1.1, d / 2 - 0.4, 0, { cast: false });
  bench(g, sx, sz + sd / 2 + 2.4, PI); tree(g, sx + sw / 2 - 1.2, d / 2 - 2.4, 0.9, 'sakura', 1);
  lampPost(g, ex + 3.0, d / 2 - 1.2, 3.6);
  g.userData.entrance = V(ex, 0, ef + 1); g.userData.door = V(ex, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 0.6, w / 2 - 0.6, ef + 3.8, d / 2 - 0.8]];
  g.userData.visitorSpots.push(V(ex - 1, 0, ef + 4.2), V(ex + 1.4, 0, ef + 4.6), V(mx - mw * 0.22, 0, gz + 2.8), V(sx, 0, sz + sd / 2 + 3.4));
  g.userData.staffSpots.push(V(ex, 0, ef + 2.6), V(sx + sw / 2 - 0.6, 0, sz + sd / 2 + 1.2), V(mx - mw / 2 + 1, 0, ef + 1.2));
  return g;
}

/** New residential blocks — variant 0: mid-rise "mansion"; 1: low-rise apāto with open corridors; 2: shop-under-flats. */
function apartment(spec = {}) {
  const v = Math.abs(Math.floor(Number(spec.variant ?? spec.seed ?? 0)) || 0) % 3;
  const w = spec.w ?? [20, 18, 16][v], d = spec.d ?? [14, 12, 14][v]; const g = start('apartment', w, d);
  slab(g, w, d, '#bdb8ad');
  const rnd = rng(spec.seed ?? 7);
  if (v === 0) {
    const fl = 6, fh = 2.9, H = fl * fh, bw = w - 4.5, bd = d - 5.5, bx = -1.6, bz = -d / 2 + bd / 2 + 0.8;
    body(g, bw, H, bd, ['#e4dccb', '#d7d9d4', '#e9e0d0'][rnd.int(0, 2)], bx, bz);
    facade(g, { w: bw, d: bd, x: bx, z: bz, floors: fl, fh, kind: 'warm', sides: 'frbl', startFloor: 1, pane: 1.5 });
    const f = bz + bd / 2;
    for (let k = 1; k < fl; k++) { // balconies with frosted panels
      box(g, bw, 0.18, 1.2, '#c9c5bb', bx, G0 + k * fh, f + 0.6);
      box(g, bw, 1.0, 0.08, cached('frost', () => mat('#c9d8de', { transparent: true, opacity: 0.75, roughness: 0.3 })), bx, G0 + k * fh + 0.18, f + 1.16, 0, { cast: false });
      for (let u = 0; u < 4; u++) { if (rnd() < 0.4) plane(g, 1.2, 0.6, mat(['#f2f2f2', '#e8a0a0', '#9fc3e8'][u % 3], { side: THREE.DoubleSide, sway: 0.5 }), bx - bw / 2 + 2 + u * (bw / 4), G0 + k * fh + 1.5, f + 0.9); if (rnd() < 0.5) box(g, 0.7, 0.5, 0.3, '#ededea', bx - bw / 2 + 3.2 + u * (bw / 4), G0 + k * fh + 0.18, f + 0.3); }
    }
    parapet(g, bw, bd, bx, bz, G0 + H, '#8e8a82', 0.5);
    box(g, 3, 2.6, 3, '#cfcac0', bx - bw / 2 + 2, G0 + H, bz - 1); cyl(g, 0.9, 1.6, '#c9d0d4', bx + bw / 2 - 2, G0 + H + 0.5, bz);
    // entrance hall + mailbox wall + canopy
    const ex = bx + bw * 0.3;
    box(g, 3.4, 2.8, 0.2, '#3a4248', ex, G0, f + 0.02); glassDoors(g, 3, 2.5, ex, G0, f + 0.12);
    canopy(g, 4.2, 2.2, ex, f + 1.1, G0 + 2.9, '#8e8a82', '#6c7478');
    mailboxes(g, 2.4, ex - 3.2, G0 + 0.5, f + 0.32);
    sign(g, 'メゾン エバー', 'MAISON EVER', { w: 3.4, h: 0.5, x: ex, y: G0 + 3.4, z: f + 2.24, bg: '#2a2420', fg: '#f3e2c0', back: false });
    // bike parking at side (+x)
    bikeRack(g, 6, w / 2 - 1.6, bz, PI / 2, true);
    shrubRow(g, 4, bx - bw / 2 + 2.6, f + 1.0); tree(g, -w / 2 + 1.2, d / 2 - 1.6, 0.8, 'round', 2);
    g.userData.entrance = V(ex, 0, f); g.userData.door = V(ex, 0, d / 2 + 0.8); g.userData.capacity = (fl - 1) * 4 + 2;
    g.userData.visitorSpots.push(V(ex - 1, 0, f + 2.6), V(ex + 1.4, 0, f + 2.8)); g.userData.staffSpots.push(V(ex - 3.2, 0, f + 1.2));
  } else if (v === 1) {
    const fl = 3, fh = 2.8, H = fl * fh, bw = w - 3.8, bd = d - 6, bx = -1.2, bz = -d / 2 + bd / 2 + 0.8;
    body(g, bw, H, bd, ['#e9dcc4', '#d9dde0', '#e3d3bc'][rnd.int(0, 2)], bx, bz);
    facade(g, { w: bw, d: bd, x: bx, z: bz, floors: fl, fh, kind: 'warm', sides: 'bl', pane: 1.4 });
    addGeo(g, gableRoofGeo(bw, bd + 1.6, 1.0, 0.4), metal('#6a7a86'), bx, G0 + H, bz + 0.8);
    const f = bz + bd / 2, units = Math.max(3, Math.floor(bw / 3.2));
    for (let k = 0; k < fl; k++) {
      const y = G0 + k * fh;
      if (k > 0) { box(g, bw, 0.18, 1.6, '#b9b5ab', bx, y, f + 0.8); box(g, bw, 1.0, 0.06, metal('#8a9196'), bx, y + 0.18, f + 1.58, 0, { cast: false }); for (let i = 0; i <= units; i++) box(g, 0.05, 1.0, 0.05, '#8a9196', bx - bw / 2 + (i * bw) / units, y + 0.18, f + 1.58, 0, { cast: false }); }
      for (let u = 0; u < units; u++) {
        const ux = bx - bw / 2 + (bw / units) * (u + 0.5);
        box(g, 0.9, 2.0, 0.08, ['#6a4a32', '#4a5a6a', '#7a6a52'][(u + k) % 3], ux - 0.6, y + (k ? 0.18 : 0), f + 0.04, 0, { cast: false });
        band(g, 1.0, 0.7, ux + 0.7, y + 1.6, f + 0.04, 0, 'warm', 0.5);
        box(g, 0.6, 0.45, 0.3, '#ededea', ux + 0.7, y + (k ? 0.18 : 0), f + 0.3);
      }
    }
    // external steel stair on +x end
    const sx = bx + bw / 2 + 1.1;
    for (let k = 0; k < fl - 1; k++) { const st = box(g, 1.6, 0.14, 4.6, metal('#7a8a96'), sx, G0 + k * fh + fh / 2, f - 1.8); st.rotation.x = (k % 2 ? 1 : -1) * 0.55; box(g, 1.8, 0.14, 1.8, metal('#7a8a96'), sx, G0 + (k + 1) * fh, f + 0.7); }
    for (const z of [f - 4, f + 1.5]) box(g, 0.12, H, 0.12, '#6a7a86', sx + 0.8, G0, z, 0, { cast: false });
    mailboxes(g, 1.8, sx, G0 + 0.4, f + 2.6, 0);
    bikeRack(g, 6, bx, d / 2 - 1.6, 0, true);
    sign(g, 'コーポ はな', 'CORPO HANA', { w: 2.4, h: 0.45, x: bx - bw / 2 + 1.6, y: G0 + 1.4, z: f + 0.12, bg: '#f2ede2', fg: '#3a2a20' });
    g.userData.entrance = V(sx, 0, f + 1.5); g.userData.door = V(sx, 0, d / 2 + 0.8); g.userData.capacity = fl * units;
    g.userData.visitorSpots.push(V(sx - 1, 0, f + 3)); g.userData.staffSpots.push(V(bx, 0, f + 3.2));
  } else {
    const fl = 5, fh = 3.0, bw = w - 2, bd = d - 4, bz = -d / 2 + bd / 2 + 0.8, H = 4.2 + (fl - 1) * fh;
    body(g, bw, 4.2, bd, '#5a5f64', 0, bz);
    body(g, bw, H - 4.2, bd - 0.8, ['#d9d2c4', '#cfd6d8', '#e4dac8'][rnd.int(0, 2)], 0, bz - 0.4, G0 + 4.2);
    facade(g, { w: bw, d: bd - 0.8, z: bz - 0.4, y0: G0 + 4.2, floors: fl - 1, fh, kind: 'warm', sides: 'frl', pane: 1.4, lines: '#a9a39a' });
    const f = bz + bd / 2;
    // ground-floor shop (konbini-ish)
    band(g, bw * 0.62, 2.6, -bw * 0.16, G0 + 1.5, f + 0.04, 0, 'shop', 1.8);
    box(g, bw * 0.66, 0.7, 0.2, '#2f8a5a', -bw * 0.16, G0 + 3.1, f + 0.12);
    sign(g, 'まちの店', 'MACHI MART', { w: bw * 0.4, h: 0.6, x: -bw * 0.16, y: G0 + 3.45, z: f + 0.26, bg: '#2f8a5a', fg: '#ffffff', back: false });
    box(g, 2.2, 2.6, 0.12, '#3a4248', bw * 0.3, G0, f + 0.02); glassDoors(g, 1.8, 2.4, bw * 0.3, G0, f + 0.09);
    mailboxes(g, 1.8, bw * 0.3 + 2.2, G0 + 0.5, f + 0.32);
    for (let k = 1; k < fl; k++) box(g, bw * 0.3, 1.0, 1.0, '#c9c5bb', bw * 0.25, G0 + 4.2 + (k - 1) * fh + 0.1, f - 0.2); // corner balconies
    parapet(g, bw, bd - 0.8, 0, bz - 0.4, G0 + H, '#8e8a82', 0.5);
    vendingRow(g, 2, -bw / 2 + 1.4, f + 0.6, 0);
    bikeRack(g, 5, -2, d / 2 - 1.2, 0, false);
    g.userData.entrance = V(bw * 0.3, 0, f); g.userData.door = V(bw * 0.3, 0, d / 2 + 0.8); g.userData.capacity = (fl - 1) * 3;
    g.userData.visitorSpots.push(V(-bw * 0.16, 0, f + 1.4), V(-bw * 0.3, 0, f + 1.8)); g.userData.staffSpots.push(V(-bw * 0.16 + 1.5, 0, f + 1.2));
  }
  return g;
}

function rails(g, x0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz), ry = -Math.atan2(dz, dx), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const nx = -dz / L, nz = dx / L;
  box(g, L, 0.06, 2.6, '#7d756a', cx, G0 + 0.01, cz, ry, { cast: false }); // ballast strip
  for (const s of [-0.72, 0.72]) box(g, L, 0.14, 0.1, metal('#8a8f93'), cx + nx * s, G0 + 0.07, cz + nz * s, ry, { cast: false });
  return { a: V(x0, 0, z0), b: V(x1, 0, z1) };
}
function tramDepot(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 24; const g = start('tramDepot', w, d);
  slab(g, w, d, '#a9a49a');
  const sw = w * 0.66, sd = d - 6, sx = -w / 2 + sw / 2 + 1, sz = -d / 2 + sd / 2 + 1, sh = 6.4, n = 3;
  body(g, sw, sh, sd, '#e6ddca', sx, sz);
  for (let i = 0; i < n; i++) { const x = sx - sw / 2 + (sw / n) * (i + 0.5); addGeo(g, gableRoofGeo(sd, sw / n, 1.8, 0.2), roofMat(), x, G0 + sh, sz).rotation.y = PI / 2; }
  const f = sz + sd / 2;
  g.userData.tracks = [];
  for (let i = 0; i < n; i++) {
    const x = sx - sw / 2 + (sw / n) * (i + 0.5);
    box(g, sw / n - 1.6, 4.6, 0.1, interior(), x, G0, f + 0.03, 0, { cast: false });
    box(g, sw / n - 1.0, 0.35, 0.3, '#2f6b4f', x, G0 + 4.6, f + 0.1);
    g.userData.tracks.push(rails(g, x, sz - sd / 2 + 1, x, d / 2));
    g.userData.vehicleBays.push({ pos: V(x, 0, sz), rot: 0, kind: 'tram' });
    box(g, 0.25, 6.2, 0.25, '#6b6f74', x + (sw / n) / 2 - 0.3, G0, d / 2 - 1.5); box(g, sw / n, 0.12, 0.12, '#6b6f74', x, G0 + 6.0, d / 2 - 1.5, 0, { cast: false }); // catenary
    box(g, 0.04, 0.04, d / 2 - f + 0.2, '#2a2a2a', x, G0 + 5.6, (f + d / 2) / 2, 0, { cast: false });
  }
  sign(g, '電車庫', 'EVER TRAM DEPOT · 市電', { w: Math.min(12, sw * 0.5), h: 1.0, x: sx, y: G0 + sh + 0.35, z: f + 0.32, bg: '#2f6b4f', fg: '#f1e6c8' });
  // workshop / office (+x)
  const ow = w - sw - 3, od = d * 0.5, ox = w / 2 - ow / 2 - 1, oz = -d / 2 + od / 2 + 1;
  body(g, ow, 6, od, '#efe7d8', ox, oz); facade(g, { w: ow, d: od, x: ox, z: oz, floors: 2, fh: 3, kind: 'office', sides: 'frl', pane: 1.2, inset: 0.5 });
  addGeo(g, gableRoofGeo(ow, od, 1.4, 0.4), roofMat(), ox, G0 + 6, oz);
  pallets(g, ox - 1, oz + od / 2 + 1.6, 2, 2);
  lampPost(g, w / 2 - 1.2, d / 2 - 1.2);
  g.userData.entrance = V(ox, 0, oz + od / 2); g.userData.door = V(ox, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(ox, 0, oz + od / 2 + 1.2), V(sx - sw / 3 + 1.8, 0, f + 1.5), V(sx + 2, 0, f + 1.5), V(ox + 1.5, 0, oz + od / 2 + 3));
  return g;
}

function railDepot(spec = {}) {
  const w = spec.w ?? 60, d = spec.d ?? 26; const g = start('railDepot', w, d);
  slab(g, w, d, '#a39e94');
  const sw = w * 0.7, sd = d * 0.56, sx = -w / 2 + sw / 2, sz = -d / 2 + sd / 2 + 1, sh = 8;
  body(g, sw, sh, sd, corrug('#c9cfd2'), sx, sz);
  addGeo(g, gableRoofGeo(sw, sd, 1.6, 0.4), metal('#56646e'), sx, G0 + sh, sz);
  box(g, sw * 0.9, 1.2, 2.4, '#d9dfe2', sx, G0 + sh + 1.2, sz); band(g, sw * 0.88, 0.8, sx, G0 + sh + 1.8, sz + 1.22, 0, 'office', 2.0); // roof monitor
  box(g, sw + 0.2, 0.7, sd + 0.2, '#1d5f8a', sx, G0 + sh - 1.4, sz);
  band(g, sw - 4, 1.2, sx, G0 + 4.6, sz + sd / 2 + 0.03, 0, 'office', 2.0);
  sign(g, '車両基地', 'EVERLAND RAIL DEPOT', { w: 11, h: 1.1, x: sx, y: G0 + sh - 2.7, z: sz + sd / 2 + 0.12, bg: '#1d5f8a', fg: '#ffffff' });
  g.userData.tracks = [];
  for (const k of [-1, 1]) {
    const tz = sz + k * sd * 0.22;
    g.userData.tracks.push(rails(g, -w / 2, tz, w / 2, tz));
    box(g, 0.1, 4.8, 3.6, interior(), sx + sw / 2 + 0.03, G0, tz, 0, { cast: false });
    g.userData.vehicleBays.push({ pos: V(sx, 0, tz), rot: PI / 2, kind: 'train' });
  }
  // wash plant frame + sand tower (outside, +x)
  const wx = w / 2 - 7;
  for (const s of [-1, 1]) box(g, 0.4, 5, 0.4, '#8c9398', wx, G0, sz + s * 2.6); box(g, 0.6, 0.6, 5.6, '#3a78c8', wx, G0 + 5, sz);
  for (let i = 0; i < 6; i++) cyl(g, 0.2, 3.6, '#2a5fa0', wx - 0.4, G0 + 0.8, sz - 2.2 + i * 0.9);
  cyl(g, 1.0, 6, '#b9b3a8', wx + 4, G0, sz - sd / 2 + 1.5);
  // signal & office
  box(g, 0.2, 4.5, 0.2, '#3a3a3a', w / 2 - 1.5, G0, sz + sd * 0.22 + 1.8); box(g, 0.5, 1.0, 0.3, '#1f1f1f', w / 2 - 1.5, G0 + 4.5, sz + sd * 0.22 + 1.8); sph(g, 0.14, greenLamp(), w / 2 - 1.5, G0 + 5.2, sz + sd * 0.22 + 1.97).castShadow = false;
  const ow = 10, od = 6, ox = -w / 2 + ow / 2 + 1, oz = d / 2 - od / 2 - 1;
  body(g, ow, 6.4, od, '#ece6d6', ox, oz); facade(g, { w: ow, d: od, x: ox, z: oz, floors: 2, fh: 3.2, kind: 'office', sides: 'frl', pane: 1.3, lines: '#1d5f8a' });
  parapet(g, ow, od, ox, oz, G0 + 6.4, '#1d5f8a', 0.4);
  pallets(g, 4, d / 2 - 3.4, 3, 1); hcyl(g, 0.45, 6, '#6d6560', 14, G0 + 0.45, d / 2 - 2.4); // spare wheelsets / rails
  lampPost(g, -2, d / 2 - 1.2, 6); lampPost(g, w / 2 - 3, d / 2 - 1.2, 6);
  g.userData.entrance = V(ox, 0, oz + od / 2); g.userData.door = V(ox, 0, d / 2 + 0.8);
  g.userData.staffSpots.push(V(ox, 0, oz + od / 2 + 1.0), V(wx - 2, 0, sz + 4), V(sx + sw / 2 + 2, 0, sz + sd / 2 + 1.2), V(8, 0, d / 2 - 1.6));
  return g;
}

// ============================================================================================
// P2 — culture & leisure
// ============================================================================================
function library(spec = {}) {
  const w = spec.w ?? 30, d = spec.d ?? 22; const g = start('library', w, d);
  slab(g, w, d, '#c4bdb0');
  const bw = w - 3, bd = d * 0.58, bz = -d / 2 + bd / 2 + 1, H = 7.4;
  body(g, bw, H, bd, '#e9e2d4', 0, bz);
  // big glazing with bookshelves behind, both floors
  const f = bz + bd / 2;
  for (let k = 0; k < 2; k++) plane(g, bw - 2, 2.6, shelfMat(), 0, G0 + 1.6 + k * 3.6, f + 0.04);
  plane(g, bd - 2, 2.6, shelfMat(), bw / 2 + 0.04, G0 + 1.6, bz, PI / 2); plane(g, bd - 2, 2.6, shelfMat(), bw / 2 + 0.04, G0 + 5.2, bz, PI / 2);
  box(g, bw + 0.2, 0.35, bd + 0.2, '#b8a888', 0, G0 + 3.2, bz);
  // vertical timber louvres
  for (let i = 0; i < Math.floor(bw / 0.7); i++) box(g, 0.12, H - 0.4, 0.3, '#9a6a42', -bw / 2 + 0.4 + i * 0.7, G0 + 0.2, f + 0.4, 0, { cast: false });
  for (let i = 0; i < Math.floor(bd / 0.7); i++) box(g, 0.3, H - 0.4, 0.12, '#9a6a42', bw / 2 + 0.4, G0 + 0.2, bz - bd / 2 + 0.4 + i * 0.7, 0, { cast: false });
  // mono-pitch roof with deep eave
  const rg = new THREE.BoxGeometry(bw + 2.4, 0.4, bd + 3.2); const r = mesh(g, rg, '#4a4f54', 0, G0 + H + 0.9, bz + 0.6); r.rotation.x = 0.12;
  sign(g, '図書館', 'EVERLAND PUBLIC LIBRARY', { w: 9, h: 1.0, x: -bw * 0.18, y: G0 + 0.9, z: f + 2.0, bg: '#3a2a20', fg: '#f3e2c0' });
  box(g, 9.2, 0.6, 0.6, '#8a7a62', -bw * 0.18, G0, f + 2.0); // sign plinth
  glassDoors(g, 3, 2.6, bw * 0.3, G0, f + 0.06);
  box(g, 0.8, 1.1, 0.6, '#2f6b4f', bw * 0.3 + 2.4, G0, f + 1.0); // book drop
  // reading terrace: deck, benches, trees
  pad(g, bw, d / 2 - f - 1, '#b58a5a', 0, (f + d / 2) / 2 + 0.3, 0.01);
  for (let i = 0; i < 3; i++) bench(g, -bw / 2 + 3 + i * 4.2, d / 2 - 2.0, PI);
  for (const x of [-bw / 2 + 1.2, bw / 2 - 1.2]) tree(g, x, d / 2 - 1.6, 0.95, 'round', Math.round(x));
  bikeRack(g, 5, bw * 0.3 + 4.5, d / 2 - 1.5, 0, false);
  lampPost(g, bw * 0.3 - 2.6, d / 2 - 1.0, 3.8);
  g.userData.entrance = V(bw * 0.3, 0, f); g.userData.door = V(bw * 0.3, 0, d / 2 + 0.8);
  g.userData.walkable = [[-bw / 2, bw / 2, f + 0.6, d / 2 - 0.5]];
  g.userData.visitorSpots.push(V(-bw / 2 + 3, 0, d / 2 - 2.8), V(-bw / 2 + 7.2, 0, d / 2 - 2.8), V(bw * 0.3, 0, f + 1.6), V(0, 0, f + 1.4));
  g.userData.staffSpots.push(V(bw * 0.3 + 2.4, 0, f + 2));
  return g;
}

function museum(spec = {}) {
  const w = spec.w ?? 34, d = spec.d ?? 26; const g = start('museum', w, d);
  slab(g, w, d, '#cfc8b9');
  const stone = '#ddd3c0';
  const bw = w - 4, bd = d * 0.55, bz = -d / 2 + bd / 2 + 1, H = 10;
  body(g, bw, H, bd, stone, 0, bz);
  for (let k = 0; k < 6; k++) box(g, bw + 0.04, 0.06, bd + 0.04, '#c9bea9', 0, G0 + 1.6 + k * 1.6, bz, 0, { cast: false }); // stone coursing
  box(g, bw + 0.6, 0.8, bd + 0.6, '#c9bea9', 0, G0 + H, bz); // cornice
  box(g, bw * 0.5, 1.4, bd * 0.5, glassGlow(), 0, G0 + H + 0.8, bz);
  const f = bz + bd / 2;
  // tall portico with slender columns + broad steps
  box(g, 16, 0.4, 5.6, '#e7dfcf', 0, G0, f + 2.8); box(g, 14, 0.4, 4.6, '#e7dfcf', 0, G0 + 0.4, f + 2.3);
  for (let i = 0; i < 6; i++) box(g, 0.6, 7.6, 0.6, '#f2ece0', -5.5 + i * 2.2, G0 + 0.8, f + 3.6);
  box(g, 14, 1.0, 4.4, '#e7dfcf', 0, G0 + 8.4, f + 2.0);
  box(g, 6, 4.6, 0.1, interior(), 0, G0 + 0.8, f + 0.03, 0, { cast: false });
  sign(g, '博物館', 'EVERLAND MUSEUM OF ART & HISTORY', { w: 12, h: 1.0, x: 0, y: G0 + 8.9, z: f + 4.26, bg: '#5a3a28', fg: '#f3e2c0', back: false, glowI: 0.9 });
  // exhibition banners hanging between columns
  sign(g, '浮世絵展', '', { w: 1.4, h: 5, x: -bw / 2 + 2, y: G0 + 5.6, z: f + 0.08, bg: '#b5452f', fg: '#fff6e5', vertical: true, back: false });
  sign(g, '海と島の歴史', '', { w: 1.4, h: 5, x: bw / 2 - 2, y: G0 + 5.6, z: f + 0.08, bg: '#1d5f8a', fg: '#fff6e5', vertical: true, back: false });
  sign(g, '浮世絵展', '', { w: 1.4, h: 5, x: bw / 2 + 0.08, y: G0 + 5.6, z: bz, ry: PI / 2, bg: '#b5452f', fg: '#fff6e5', vertical: true, back: false });
  // forecourt sculpture + trees
  const pz = (f + 6 + d / 2) / 2;
  pad(g, w - 2, d / 2 - f - 5.8, '#e4dccb', 0, pz);
  box(g, 1.8, 1.2, 1.8, '#9a958c', -w / 4, G0, pz); sph(g, 0.9, metal('#b07a3a'), -w / 4, G0 + 2.1, pz, 1.3); const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.18, 6, 16), metal('#b07a3a')); ring.position.set(-w / 4 + 0.2, G0 + 2.4, pz); ring.rotation.y = 0.6; ring.castShadow = true; g.add(ring);
  for (const s of [-1, 1]) { tree(g, s * (w / 2 - 2), pz, 1.0, 'round', 2); lampPost(g, s * 8.6, pz + 1, 4); }
  bench(g, w / 4, pz, PI);
  g.userData.entrance = V(0, 0, f); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 1, w / 2 - 1, f + 6, d / 2 - 0.5]];
  g.userData.visitorSpots.push(V(-w / 4 + 2.4, 0, pz + 0.6), V(w / 4 - 1, 0, pz - 1), V(-2, 0, f + 5.6), V(2, 0, f + 5.6), V(0, 0, pz + 1.8));
  g.userData.staffSpots.push(V(4, 0, f + 5.4));
  return g;
}

function sportsHall(spec = {}) {
  const w = spec.w ?? 34, d = spec.d ?? 26; const g = start('sportsHall', w, d);
  slab(g, w, d, '#c2bcb0');
  const bw = w - 3, bd = d * 0.66, bz = -d / 2 + bd / 2 + 1, H = 6;
  body(g, bw, H, bd, '#e8e6e0', 0, bz);
  box(g, bw + 0.1, 0.8, bd + 0.1, '#2a8ac4', 0, G0 + 1.0, bz); box(g, bw + 0.12, 0.3, bd + 0.12, '#f2c230', 0, G0 + 1.9, bz);
  const vault = mesh(g, archGeo(bd + 1, bw + 1, 5), metalDS('#8fa6b2'), 0, G0 + H, bz); vault.rotation.y = PI / 2;
  // glazed arch end walls (+x / -x)
  const endM = glassGlow();
  const eg = archEndGeo(bd + 0.98, 4.98);
  for (const s of [-1, 1]) { const e = mesh(g, eg, endM, s * (bw / 2 + 0.3), G0 + H, bz, s * PI / 2, false); for (let i = 1; i < 8; i++) box(g, 0.08, 5 * Math.sqrt(Math.max(0, 1 - ((i / 8 - 0.5) * 2) ** 2)), 0.08, '#5a6470', s * (bw / 2 + 0.34), G0 + H, bz - bd / 2 + (i * bd) / 8, 0, { cast: false }); }
  facade(g, { w: bw, d: bd, z: bz, y0: G0 + 2.4, floors: 1, fh: 3.4, kind: 'office', sides: 'fr', winH: 0.55, pane: 2.0 });
  const f = bz + bd / 2;
  canopy(g, 10, 3.4, 0, f + 1.7, G0 + 3.2, '#2a8ac4', '#8c9398'); glassDoors(g, 6, 2.6, 0, G0, f + 0.08);
  sign(g, '体育館', 'EVER SPORTS HALL', { w: 8, h: 1.0, x: 0, y: G0 + 4.2, z: f + 3.42, bg: '#2a8ac4', fg: '#ffffff' });
  bikeRack(g, 8, -w / 2 + 5.5, d / 2 - 1.4, 0, true);
  for (let i = 0; i < 3; i++) nobori(g, ['市民大会', 'バスケ', '卓球'][i], ['#2a8ac4', '#e0572e', '#2f8a3a'][i], w / 2 - 2 - i * 1.4, d / 2 - 1.2);
  lampPost(g, 6.4, d / 2 - 1.0);
  g.userData.entrance = V(0, 0, f); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.visitorSpots.push(V(-2, 0, f + 2.4), V(2, 0, f + 2.4), V(-4.4, 0, f + 4.2), V(4, 0, f + 4.4));
  g.userData.staffSpots.push(V(5.4, 0, f + 1.4));
  return g;
}

function sportsGround(spec = {}) {
  const w = spec.w ?? 70, d = spec.d ?? 46; const g = start('sportsGround', w, d);
  slab(g, w, d, '#a9b08f');
  // stands along the back
  const sd = 7, sz = -d / 2 + sd / 2 + 0.5, sw = w * 0.6;
  for (let k = 0; k < 5; k++) box(g, sw, 0.6 + k * 0.6, sd - k * 1.3, k % 2 ? '#2a8ac4' : '#3a96d0', 0, G0, sz - (k * 1.3) / 2 + 0);
  box(g, sw, 3.4, 0.4, '#d9d6cf', 0, G0, -d / 2 + 0.7);
  box(g, sw + 1, 0.3, sd + 1.6, '#e8e8e4', 0, G0 + 6.4, sz + 0.4); for (let i = 0; i <= 6; i++) box(g, 0.25, 6.4, 0.25, '#8c9398', -sw / 2 + (i * sw) / 6, G0, -d / 2 + 0.9, 0, { cast: false });
  for (let i = 0; i <= 6; i++) { const st = box(g, 0.2, 0.2, sd + 1.2, '#8c9398', -sw / 2 + (i * sw) / 6, G0 + 6.2, sz + 0.4, 0, { cast: false }); }
  // track & pitch
  const tz = (sz + sd / 2 + d / 2) / 2 + 0.2, tdep = d - sd - 2.4, tlen = w - 4, R = tdep / 2;
  const sh = new THREE.Shape(); sh.absarc(tlen / 2 - R, 0, R, -PI / 2, PI / 2, false); sh.absarc(-tlen / 2 + R, 0, R, PI / 2, PI * 1.5, false);
  const ri = R - 4.8; const hole = new THREE.Path(); hole.absarc(tlen / 2 - R, 0, ri, -PI / 2, PI / 2, false); hole.absarc(-tlen / 2 + R, 0, ri, PI / 2, PI * 1.5, false); sh.holes.push(hole);
  const tg = new THREE.ShapeGeometry(sh, 14); tg.rotateX(-PI / 2); mesh(g, tg, '#b8553e', 0, G0 + 0.04, tz, 0, false);
  for (let k = 1; k < 4; k++) { const rr = ri + k * 1.2; const ls = new THREE.Shape(); ls.absarc(tlen / 2 - R, 0, rr + 0.06, -PI / 2, PI / 2, false); ls.absarc(-tlen / 2 + R, 0, rr + 0.06, PI / 2, PI * 1.5, false); const lh = new THREE.Path(); lh.absarc(tlen / 2 - R, 0, rr - 0.06, -PI / 2, PI / 2, false); lh.absarc(-tlen / 2 + R, 0, rr - 0.06, PI / 2, PI * 1.5, false); ls.holes.push(lh); const lg = new THREE.ShapeGeometry(ls, 14); lg.rotateX(-PI / 2); mesh(g, lg, '#f4f4f0', 0, G0 + 0.06, tz, 0, false); }
  const pw = tlen - 2 * R + ri * 1.2, pd = ri * 2 - 1.4;
  pad(g, pw, pd, '#5f9a3c', 0, tz, 0.01);
  for (let i = 0; i < 6; i++) pad(g, pw / 6, pd, i % 2 ? '#5f9a3c' : '#6aa646', -pw / 2 + pw / 12 + (i * pw) / 6, tz, 0.015);
  line(g, pw, 0.12, 0, tz - pd / 2 + 0.3, '#f4f4f0', 0.05); line(g, pw, 0.12, 0, tz + pd / 2 - 0.3, '#f4f4f0', 0.05);
  line(g, 0.12, pd - 0.6, -pw / 2 + 0.3, tz, '#f4f4f0', 0.05); line(g, 0.12, pd - 0.6, pw / 2 - 0.3, tz, '#f4f4f0', 0.05); line(g, 0.12, pd - 0.6, 0, tz, '#f4f4f0', 0.05);
  const cc = new THREE.Mesh(new THREE.RingGeometry(3.0, 3.15, 24), mat('#f4f4f0')); cc.rotation.x = -PI / 2; cc.position.set(0, G0 + 0.06, tz); g.add(cc);
  for (const s of [-1, 1]) { const gx = s * (pw / 2 - 0.3); box(g, 0.12, 2.4, 0.12, '#f4f4f0', gx, G0, tz - 3.6); box(g, 0.12, 2.4, 0.12, '#f4f4f0', gx, G0, tz + 3.6); box(g, 0.12, 0.12, 7.3, '#f4f4f0', gx, G0 + 2.4, tz); line(g, 0.12, 14, gx - s * 5.5, tz, '#f4f4f0', 0.05); line(g, 5.5, 0.12, gx - s * 2.75, tz - 7, '#f4f4f0', 0.05); line(g, 5.5, 0.12, gx - s * 2.75, tz + 7, '#f4f4f0', 0.05); }
  // floodlights at the corners
  for (const [sx, sz2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const x = sx * (w / 2 - 1.5), z = sz2 < 0 ? -d / 2 + 2 : d / 2 - 1.5;
    box(g, 0.4, 16, 0.4, '#8c9398', x, G0, z);
    box(g, 2.6, 1.6, 0.4, '#5a6066', x, G0 + 15.6, z); box(g, 2.3, 1.3, 0.1, lampGlow(), x - sx * 0.1, G0 + 15.75, z - sz2 * 0.25, 0, { cast: false });
    g.userData.lights.push(V(x, G0 + 16, z));
  }
  // scoreboard (+x end)
  box(g, 0.5, 6, 0.5, '#5a6066', w / 2 - 1.2, G0, tz - 3); box(g, 0.5, 6, 0.5, '#5a6066', w / 2 - 1.2, G0, tz + 3);
  box(g, 0.6, 3.4, 7.6, '#2a2d30', w / 2 - 1.2, G0 + 5.4, tz);
  sign(g, 'EVER 2 - 1 HANA', '', { w: 7, h: 2.6, x: w / 2 - 1.55, y: G0 + 7.1, z: tz, ry: -PI / 2, bg: '#101418', fg: '#f2c230', back: false, glowI: 1.6 });
  sign(g, '市民運動場', 'EVERLAND SPORTS GROUND', { w: 10, h: 1.1, x: 0, y: G0 + 4.6, z: -d / 2 + 0.96, bg: '#2a8ac4', fg: '#ffffff', back: false });
  fence(g, -w / 2 + 0.4, d / 2 - 0.4, -4, d / 2 - 0.4, 2.4); fence(g, 4, d / 2 - 0.4, w / 2 - 0.4, d / 2 - 0.4, 2.4);
  g.userData.entrance = V(0, 0, d / 2 - 0.4); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 1, w / 2 - 1, sz + sd / 2, d / 2 - 0.6]];
  for (let i = 0; i < 10; i++) g.userData.visitorSpots.push(V(-sw / 2 + 2 + i * (sw - 4) / 9, 0.6 + (i % 3) * 0.6, sz + 2.4 - (i % 3) * 1.3)); // spectators in the stands
  for (let i = 0; i < 8; i++) g.userData.staffSpots.push(V(-pw / 3 + (i % 4) * (pw / 4.5), 0, tz - 4 + Math.floor(i / 4) * 8)); // players / coaches
  return g;
}

function eventHall(spec = {}) {
  const w = spec.w ?? 40, d = spec.d ?? 30; const g = start('eventHall', w, d);
  slab(g, w, d, '#c7c0b2');
  const bw = w - 4, bd = d * 0.56, bz = -d / 2 + bd / 2 + 1, H = 9;
  body(g, bw, H, bd, '#cfc4b2', 0, bz);
  // fly tower at the back
  body(g, bw * 0.4, H + 6, bd * 0.4, '#bfb39f', 0, bz - bd * 0.2);
  // folded (zig-zag) roof
  const n = 5;
  for (let i = 0; i < n; i++) { const x = -bw / 2 + (bw / n) * (i + 0.5); const r = addGeo(g, gableRoofGeo(bd + 0.4, bw / n, 1.8, 0.2), metal(i % 2 ? '#7a8a96' : '#8a9aa6'), x, G0 + H, bz); r.rotation.y = PI / 2; }
  const f = bz + bd / 2;
  // full-height glass foyer + cantilever canopy
  box(g, bw * 0.7, H - 1, 4, '#3a4248', 0, G0, f + 2); band(g, bw * 0.7 - 0.4, H - 1.6, 0, G0 + (H - 1) / 2, f + 4.03, 0, 'shop', 2.4);
  box(g, bw * 0.8, 0.5, 7, '#e8e4dc', 0, G0 + H - 1, f + 3.4);
  for (let i = 0; i < 4; i++) box(g, 0.3, H - 1, 0.3, '#8c9398', -bw * 0.3 + i * bw * 0.2, G0, f + 6.6, 0, { cast: false });
  sign(g, '文化ホール', 'EVERLAND CIVIC HALL', { w: 12, h: 1.4, x: 0, y: G0 + H + 0.2, z: f + 6.92, bg: '#5a2a4a', fg: '#ffffff', glowI: 1.4 });
  // marquee bulbs along the canopy
  for (let i = 0; i < 14; i++) sph(g, 0.12, lampGlow(), -bw * 0.38 + (i * bw * 0.76) / 13, G0 + H - 1.15, f + 6.95).castShadow = false;
  // poster boards & nobori on the plaza
  const pzz = (f + 7 + d / 2) / 2;
  pad(g, w - 2, d / 2 - f - 6.6, '#ddd3c2', 0, pzz);
  const pm = cached('poster', () => glowMat('#ffffff', 0.9, { map: canvasTex(128, 192, (c, W, Hh) => { const gr = c.createLinearGradient(0, 0, 0, Hh); gr.addColorStop(0, '#5a2a4a'); gr.addColorStop(1, '#e0743a'); c.fillStyle = gr; c.fillRect(0, 0, W, Hh); c.fillStyle = '#f6d36a'; c.beginPath(); c.arc(W / 2, 70, 34, 0, PI * 2); c.fill(); c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = `700 22px ${JP_SANS}`; c.fillText('夏祭り', W / 2, 140); c.font = `500 13px ${JP_SANS}`; c.fillText('LIVE · 8/15', W / 2, 168); }), base: '#ffffff', day: 0.5 }));
  for (const s of [-1, 1]) { box(g, 1.6, 2.6, 0.2, '#2a2b2e', s * (w / 2 - 4), G0, pzz); plane(g, 1.4, 2.1, pm, s * (w / 2 - 4), G0 + 1.4, pzz + 0.11); }
  for (let i = 0; i < 4; i++) nobori(g, ['公演中', '夏祭り', '寄席', '音楽会'][i], ['#5a2a4a', '#e0743a', '#2f6b4f', '#2a5fb8'][i], -6 + i * 4, d / 2 - 1.2);
  for (const s of [-1, 1]) { tree(g, s * (w / 2 - 1.5), -d / 2 + 2, 1.0, 'round', 1); lampPost(g, s * 9, pzz, 4.4); }
  g.userData.entrance = V(0, 0, f + 4); g.userData.door = V(0, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 1, w / 2 - 1, f + 4.4, d / 2 - 0.5]];
  for (let i = 0; i < 8; i++) g.userData.visitorSpots.push(V(-8 + (i % 4) * 5.3, 0, f + 5.4 + Math.floor(i / 4) * 2.2));
  g.userData.staffSpots.push(V(bw * 0.38, 0, f + 5), V(-bw * 0.38, 0, f + 5));
  return g;
}

function busDepot(spec = {}) {
  const w = spec.w ?? 36, d = spec.d ?? 26; const g = start('busDepot', w, d);
  slab(g, w, d, '#a9a49a'); pad(g, w - 1, d - 1, '#5d6166');
  // sawtooth canopy over the bus bays
  const cw = w * 0.66, cx = -w / 2 + cw / 2 + 1, cz = -d / 2 + 7.5, n = 4;
  for (let i = 0; i < n; i++) {
    const x = cx - cw / 2 + (cw / n) * (i + 0.5);
    const r = box(g, cw / n + 0.2, 0.22, 13, '#e8e4dc', x, G0 + 5.4, cz); r.rotation.z = 0.18;
    box(g, 0.3, 5.6, 0.3, '#2f8a5a', x - cw / n / 2 + 0.3, G0, cz - 5.4); box(g, 0.3, 5.6, 0.3, '#2f8a5a', x - cw / n / 2 + 0.3, G0, cz + 5.4);
    line(g, 0.15, 12, x - cw / n / 2 + 0.3, cz, '#f2c230');
    g.userData.vehicleBays.push({ pos: V(x, 0, cz), rot: 0, kind: 'bus' });
    sign(g, `${i + 1}番`, '', { w: 1.6, h: 0.5, x, y: G0 + 4.85, z: cz + 6.45, bg: '#2f8a5a', fg: '#ffffff', back: false });
  }
  box(g, 0.3, 5.6, 0.3, '#2f8a5a', cx + cw / 2 - 0.3, G0, cz - 5.4); box(g, 0.3, 5.6, 0.3, '#2f8a5a', cx + cw / 2 - 0.3, G0, cz + 5.4);
  for (let i = 0; i < n; i++) g.userData.lights.push(V(cx - cw / 2 + (cw / n) * (i + 0.5), G0 + 5.2, cz));
  // office (+x back)
  const ow = w - cw - 3, od = 9, ox = w / 2 - ow / 2 - 1, oz = -d / 2 + od / 2 + 1;
  body(g, ow, 6.4, od, '#ece6d6', ox, oz); facade(g, { w: ow, d: od, x: ox, z: oz, floors: 2, fh: 3.2, kind: 'office', sides: 'frl', pane: 1.2, inset: 0.5, lines: '#2f8a5a' });
  parapet(g, ow, od, ox, oz, G0 + 6.4, '#2f8a5a', 0.5);
  sign(g, 'バス営業所', 'EVER BUS DEPOT', { w: ow - 0.8, h: 0.8, x: ox, y: G0 + 3.3, z: oz + od / 2 + 0.12, bg: '#2f8a5a', fg: '#ffffff' });
  // fuel island + wash bay — laid out ALONG the bay lanes (the buses drive straight out of their bays to the street):
  // the pump island stands in the gap between bays 1 and 2, the drive-through wash frames bay 4's lane
  const fz = d / 2 - 5, lane = (i) => cx - cw / 2 + (cw / n) * (i + 0.5), fx = (lane(0) + lane(1)) / 2, wx = lane(3);
  box(g, 1.4, 0.25, 5, '#d9d6cf', fx, G0, fz); for (const s of [-1, 1]) { box(g, 0.5, 1.6, 0.7, '#e0572e', fx, G0 + 0.25, fz + s * 1.4); box(g, 0.06, 0.4, 0.5, cached('pumpS', () => glowMat('#bff0ff', 1.4, { base: '#203040', day: 0.4 })), fx + 0.26, G0 + 1.2, fz + s * 1.4, 0, { cast: false }); }
  box(g, 3, 0.3, 6.5, '#e8e4dc', fx, G0 + 5, fz); for (const s of [-1, 1]) box(g, 0.25, 5, 0.25, '#8c9398', fx, G0, fz + s * 2.6);
  for (const s of [-1, 1]) box(g, 0.4, 4.2, 4.6, '#c9cfd2', wx + s * 2.2, G0, fz); for (let i = 0; i < 4; i++) cyl(g, 0.25, 3.6, '#2a5fa0', wx + (i % 2 ? 1.75 : -1.75), G0 + 0.3, fz - 1.5 + Math.floor(i / 2) * 3);
  box(g, 4.8, 0.35, 4.6, '#c9cfd2', wx, G0 + 4.2, fz); // wash gantry beam (well above the 2.9 m buses)
  barrier(g, 5.4, w / 2 - 7.2, d / 2 - 0.9);
  lampPost(g, w / 2 - 1.2, d / 2 - 1.2, 5);
  g.userData.entrance = V(ox, 0, oz + od / 2); g.userData.door = V(ox, 0, d / 2 + 0.8);
  g.userData.walkable = [[-w / 2 + 0.5, w / 2 - 0.5, -d / 2 + 0.5, d / 2 - 0.5]];
  g.userData.staffSpots.push(V(ox, 0, oz + od / 2 + 1.2), V(fx + 1.15, 0, fz + 0.4), V((lane(2) + lane(3)) / 2, 0, fz + 3.5), V((lane(1) + lane(2)) / 2, 0, cz + 7));
  return g;
}

// ============================================================================================
export const CIVIC_BUILDERS = {
  hospital, clinic, pharmacy, fireStation, policeStation, school, nursery, university, cityHall, municipalWorks,
  substation, powerPlant, waterPlant, wastewaterPlant, wasteDepot, warehouse, coldStore, port, supermarket, hotel, apartment,
  tramDepot, railDepot, library, museum, gym: sportsHall, sportsHall, sportsGround, eventHall, busDepot,
};
/** Default footprints [w, d] (metres) — the size each builder was designed around. */
export const CIVIC_DEFAULT_SIZE = {
  hospital: [40, 32], clinic: [14, 12], pharmacy: [10, 10], fireStation: [24, 22], policeStation: [24, 20], school: [60, 44], nursery: [18, 16],
  university: [56, 44], cityHall: [40, 30], municipalWorks: [30, 24], substation: [28, 22], powerPlant: [40, 32], waterPlant: [40, 32],
  wastewaterPlant: [40, 32], wasteDepot: [36, 28], warehouse: [32, 22], coldStore: [26, 20], port: [60, 40], supermarket: [30, 24], hotel: [36, 28],
  apartment: [20, 14], tramDepot: [40, 24], railDepot: [60, 26], library: [30, 22], museum: [34, 26], gym: [34, 26], sportsHall: [34, 26],
  sportsGround: [70, 46], eventHall: [40, 30], busDepot: [36, 26],
};

// ---------------------------------------------------------------- dev showroom (?showroom only)
/** Triangle / material stats for a built group (static + dynamic). */
export function civicStats(g) {
  let tris = 0; const mats = new Set(), plain = new Set();
  g.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry; tris += (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    const m = o.material; if (m.userData.plainKey !== undefined) plain.add(m.userData.plainKey); else mats.add(m.uuid);
  });
  return { tris: Math.round(tris), batchMaterials: mats.size + plain.size, textured: mats.size, dynamic: g.userData.dynamic.length };
}
if (typeof window !== 'undefined' && /[?&]showroom\b/.test(location.search)) {
  /**
   * Lays every builder out in a grid over the sea south of the island. Returns the list of
   * { kind, x, z, stats }. `__civicShowroom.go(kind | index, view = 30)` frames one of them.
   */
  window.__civicShowroom = (game = window.__lala, { x0 = -350, z0 = 560, cols = 9, step = 82 } = {}) => {
    import('../../data/layout.js').then(({ VIEW_BOUNDS }) => Object.assign(VIEW_BOUNDS, { minX: -900, maxX: 900, minZ: -900, maxZ: 900 })); // showroom sits beyond the island
    const root = new THREE.Group(); root.name = 'civic-showroom'; game.scene.add(root);
    const list = [];
    const entries = Object.keys(CIVIC_BUILDERS).filter((k) => k !== 'gym').flatMap((k) => k === 'apartment' || k === 'warehouse' ? [0, 1, 2].map((v) => [k, v]) : [[k, 0]]);
    entries.forEach(([kind, variant], i) => {
      const x = x0 + (i % cols) * step, zz = z0 + Math.floor(i / cols) * step * 0.8;
      const g = CIVIC_BUILDERS[kind]({ variant, seed: i + 1 });
      const [w, d] = g.userData.footprint;
      const base = box(root, w + 6, 4, d + 6, '#c9c2ae', x, -3.9, zz, 0, { cast: false }); base.receiveShadow = true;
      g.position.set(x, 0.1, zz); root.add(g);
      g.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
      list.push({ kind, variant, x, z: zz, stats: civicStats(g), group: g });
    });
    window.__civicShowroom.list = list;
    return list.map(({ kind, variant, x, z, stats }) => ({ kind, variant, x, z, ...stats }));
  };
  window.__civicShowroom.go = (k, view = 30, game = window.__lala) => {
    const it = typeof k === 'number' ? window.__civicShowroom.list[k] : window.__civicShowroom.list.find((e) => e.kind === k);
    if (!it) return null;
    game.player.pos.set(it.x, 0, it.z); game.camera.goal.set(it.x, 0, it.z); game.camera.snapTo(new THREE.Vector3(it.x, 0, it.z)); game.camera.viewGoal = view; game.camera.view = view; game.camera.applyFrustum();
    return it.kind;
  };
  window.__civicShowroom.animate = (t) => { for (const it of window.__civicShowroom.list || []) for (const d of it.group.userData.dynamic) { d.userData.update?.(t); d.userData.setOpen?.(0.5 + 0.5 * Math.sin(t)); } };
}
