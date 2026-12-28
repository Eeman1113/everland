import * as THREE from 'three';
import { mat, glowMat, signTex, roofTileTex } from '../../renderer/materials.js';
import { box, cyl, sph, plane, gableRoofGeo, addGeo } from './kit.js';

/** Everland Station building: gabled hall with clock, name board, ticket gates. Front faces +z. */
export function stationBuilding(clockTex) {
  const g = new THREE.Group();
  const wall = mat('#efe7d8'), timber = mat('#4a3426'), glass = glowMat('#ffd9a0', 1.2, { base: '#9fb7c2', day: 0.08 });
  box(g, 32, 0.4, 9, '#b9b2a6', 0, 0, 0);
  box(g, 30, 5.2, 8, wall, 0, 0.4, 0);
  for (let i = -7; i <= 7; i++) box(g, 0.35, 5.2, 0.35, timber, i * 2.1, 0.4, 4.05);
  for (let i = -6; i <= 6; i++) if (Math.abs(i) > 1) box(g, 1.6, 2.2, 0.1, glass, i * 2.1 + 1.05, 1.8, 4.02);
  // main entrance
  box(g, 6.2, 3.6, 0.12, glass, 0, 0.4, 4.05);
  addGeo(g, gableRoofGeo(30, 8, 3.2, 1.2), mat('#ffffff', { map: roofTileTex(), roughness: 0.55, wet: true }), 0, 5.6, 0);
  box(g, 33, 0.3, 0.5, '#2b3038', 0, 8.65, 0);
  // central gable with clock
  box(g, 8, 3.4, 1, wall, 0, 5.6, 4.1);
  addGeo(g, gableRoofGeo(1.6, 8.6, 2.4, 0.4), mat('#ffffff', { map: roofTileTex(), roughness: 0.55 }), 0, 8.9, 4.0).rotation.y = Math.PI / 2;
  const cf = glowMat('#fff3d6', 0.7, { map: clockTex, base: '#ffffff', day: 0.3 });
  plane(g, 2, 2, cf, 0, 7.3, 4.62);
  const sign = glowMat('#fff1d8', 1.0, { map: signTex('エバーランド駅', '#1d3557', '#f1faee', { vertical: false, w: 512, h: 128, sub: 'EVERLAND STATION' }), base: '#ffffff', day: 0.6 });
  box(g, 9, 1.4, 0.15, sign, 0, 4.3, 4.65);
  // canopy over entrance
  box(g, 10, 0.25, 3, '#6b6f74', 0, 3.9, 5.6);
  for (const x of [-4.6, 4.6]) box(g, 0.2, 3.9, 0.2, '#6b6f74', x, 0, 6.9);
  // ticket gates (inside rear passage) + vending machines placed by World
  for (let i = -2; i <= 2; i++) { box(g, 0.3, 1.0, 1.4, '#c9cdd1', i * 1.4, 0.4, -4.6); box(g, 0.32, 0.08, 0.6, glowMat('#58d68d', 1.5, { base: '#58d68d', day: 0.5 }), i * 1.4, 1.4, -4.6); }
  g.userData.footprint = [32, 9];
  return g;
}

/** Platform canopy + furniture. Local x along the track. */
export function platformCanopy(len) {
  const g = new THREE.Group();
  const steel = mat('#5f6870', { metalness: 0.4, roughness: 0.5 }), roof = mat('#d8dcdf', { roughness: 0.5 });
  for (let x = -len / 2 + 4; x <= len / 2 - 4; x += 8) { box(g, 0.3, 3.6, 0.3, steel, x, 0, 0); box(g, 0.2, 0.3, 4.4, steel, x, 3.4, 0); }
  box(g, len - 4, 0.18, 5.0, roof, 0, 3.7, 0);
  box(g, len - 4, 0.5, 0.12, mat('#1d3557'), 0, 3.3, 2.45);
  // yellow tactile strip & white edge line
  box(g, len, 0.02, 0.4, mat('#f2c230'), 0, 0, -1.6, 0, { cast: false });
  box(g, len, 0.02, 0.15, mat('#f4f4f2'), 0, 0, -2.25, 0, { cast: false });
  // hanging sign + lamps
  for (let x = -len / 2 + 8; x <= len / 2 - 8; x += 16) {
    box(g, 2.4, 0.5, 0.12, glowMat('#ffffff', 1.2, { map: signTex('エバーランド', '#ffffff', '#1d3557', { vertical: false, w: 256, h: 64 }), base: '#ffffff', day: 0.6 }), x, 2.7, 0);
    box(g, 1.6, 0.08, 0.3, glowMat('#fff4e0', 2.5, { base: '#ffffff', day: 0.2 }), x + 4, 3.55, 0);
  }
  return g;
}

/** Original two-tone streetcar (Japanese-inspired). Returns a Group with dynamic parts. */
export function tramModel(livery = 0, L = 12.5) {
  const g = new THREE.Group();
  const liveries = [['#f1e6c8', '#2f6b4f'], ['#f1e6c8', '#b5452f'], ['#e9eef0', '#2b5b8c']];
  const [cream, band] = liveries[livery % liveries.length];
  const body = mat(cream, { roughness: 0.45 }), bandM = mat(band, { roughness: 0.45 }), dark = mat('#222428');
  const W = 2.4, nWin = Math.floor((L - 1.6) / 2 / 1.08);
  box(g, W, 0.5, L, dark, 0, 0.25, 0);                // under-frame
  box(g, W, 1.1, L, bandM, 0, 0.75, 0);               // lower band
  box(g, W, 1.25, L - 0.4, body, 0, 1.85, 0).name = 'belt'; // window belt (hidden while the resident rides: see-through)
  const glass = box(g, W - 0.1, 0.9, L - 0.6, glowMat('#ffe7b8', 1.4, { base: '#334048', day: 0.0 }), 0, 2.05, 0);
  glass.scale.x = W + 0.02; glass.name = 'windows'; // (AgentManager.seeThrough: clear while the resident rides inside)
  for (let i = -nWin; i <= nWin; i++) box(g, W + 0.04, 0.95, 0.12, body, 0, 2.0, i * 1.08);
  box(g, W, 0.35, L - 0.2, bandM, 0, 3.1, 0);
  box(g, W - 0.3, 0.25, L - 1.2, mat('#d9d4c4'), 0, 3.45, 0);  // roof
  for (const s of [-1, 1]) {                         // rounded-ish cab ends
    box(g, W - 0.25, 2.6, 0.4, body, 0, 0.5, s * (L / 2 + 0.1));
    box(g, W - 0.5, 0.9, 0.06, glowMat('#cfe3ef', 0.6, { base: '#2c3a42' }), 0, 2.0, s * (L / 2 + 0.32));
    box(g, 0.25, 0.18, 0.05, glowMat('#fff6dd', 3.0, { base: '#fff6dd', day: 0.4 }), 0.75, 1.1, s * (L / 2 + 0.32));
    box(g, 0.25, 0.18, 0.05, glowMat('#fff6dd', 3.0, { base: '#fff6dd', day: 0.4 }), -0.75, 1.1, s * (L / 2 + 0.32));
    box(g, 1.2, 0.35, 0.08, glowMat('#ffb347', 1.6, { map: signTex('エバー環状', '#111', '#ffb347', { vertical: false, w: 256, h: 64 }), base: '#ffffff', day: 0.6 }), 0, 2.85, s * (L / 2 + 0.33));
  }
  for (const z of [-L * 0.32, L * 0.32]) for (const x of [-0.8, 0.8]) { const w = cyl(g, 0.35, 0.18, dark, x, 0.0, z); w.rotation.z = Math.PI / 2; w.position.y = 0.35; }
  // pantograph
  const p = new THREE.Group(); p.position.set(0, 3.6, 0);
  box(p, 0.08, 1.2, 0.08, dark, 0, 0, 0.3).rotation.x = -0.6; box(p, 0.08, 1.2, 0.08, dark, 0, 0, -0.3).rotation.x = 0.6;
  box(p, 1.6, 0.06, 0.1, dark, 0, 1.0, 0);
  g.add(p);
  g.userData.length = L;
  return g;
}

/**
 * Level-crossing post (踏切): barrier machine housing, striped pole, twin red lamps on both faces with hoods,
 * yellow/black crossbuck and bell. Local +z faces approaching traffic; the barrier arm (instanced elsewhere)
 * pivots at (0, 1.0, 0.3) and points along local +x. Pass shared `lights` so a crossing's posts blink together.
 */
export function crossingPost({ lights } = {}) {
  const g = new THREE.Group();
  const yb = mat('#f2c230', { roughness: 0.6 }), blk = mat('#1d1d1d'), grey = mat('#a3a9ae', { metalness: 0.35, roughness: 0.5 }), white = mat('#f4f4f4');
  lights ??= [glowMat('#ff2a1a', 4, { base: '#4a0d08' }), glowMat('#ff2a1a', 4, { base: '#4a0d08' })].map((m) => { m.userData.manual = true; return m; });
  box(g, 0.5, 1.05, 0.42, grey, 0, 0, 0);                 // barrier machine
  box(g, 0.56, 0.06, 0.48, blk, 0, 1.05, 0);
  box(g, 0.3, 0.3, 0.12, blk, 0, 0.85, 0.24);             // arm hub
  for (let i = 0; i < 5; i++) box(g, 0.13, 0.5, 0.13, i % 2 ? blk : yb, 0, 1.1 + i * 0.5, -0.05);
  box(g, 0.13, 0.7, 0.13, grey, 0, 3.6, -0.05);
  // lamps: bar, backplates, hoods, lenses (front and back)
  box(g, 1.05, 0.09, 0.09, blk, 0, 2.72, -0.05);
  for (const sz of [1, -1]) for (const [i, sx] of [[0, -0.36], [1, 0.36]]) {
    box(g, 0.42, 0.42, 0.04, blk, sx, 2.56, -0.05 + sz * 0.09);
    box(g, 0.34, 0.05, 0.2, blk, sx, 2.94, -0.05 + sz * 0.17);
    sph(g, 0.13, lights[i], sx, 2.77, -0.05 + sz * 0.11);
  }
  // crossbuck (yellow boards with black edging) and the bell dome
  for (const r of [0.62, -0.62]) {
    box(g, 1.5, 0.24, 0.03, blk, 0, 3.32, 0.04).rotation.z = r;
    box(g, 1.42, 0.17, 0.04, yb, 0, 3.355, 0.06).rotation.z = r;
  }
  sph(g, 0.17, blk, 0, 4.3, -0.05, 0.7);
  box(g, 0.32, 0.16, 0.04, white, 0, 2.15, 0.03);          // 踏切 plate
  return { group: g, lights };
}

/** Catenary mast for the electrified railway (cantilever reaches 3.4 m along local +z). */
export function catenaryMast() {
  const g = new THREE.Group(); const s = mat('#7c858c', { metalness: 0.5, roughness: 0.5 });
  box(g, 0.6, 0.35, 0.6, mat('#b3ada2'), 0, 0, 0);
  box(g, 0.25, 7.2, 0.25, s, 0, 0, 0);
  box(g, 0.12, 0.12, 3.6, s, 0, 6.95, 1.7);
  box(g, 0.08, 0.08, 3.2, s, 0, 6.5, 1.5).rotation.x = -0.14;
  box(g, 0.05, 0.4, 0.05, s, 0, 6.55, 3.4);
  return g;
}

/**
 * Road bridge: concrete deck (top at local y=0), asphalt carriageway, raised kerbs/footways, parapets with
 * handrail and lamp posts, edge beams. Local x across the deck, deck spans along z.
 */
export function roadBridge(w, len) {
  const g = new THREE.Group(); const c = mat('#bdb6aa', { roughness: 0.9 }), edge = mat('#a8a194', { roughness: 0.9 });
  const asphalt = mat('#6d6e72', { roughness: 0.92 }), foot = mat('#d8d2c6', { roughness: 0.9 }), rail = mat('#4a4f55', { metalness: 0.5, roughness: 0.4 });
  const road = w >= 8 ? Math.min(8, w - 3) : 0, fw = (w - road) / 2;
  box(g, w, 0.6, len, c, 0, -0.62, 0);                       // deck slab
  for (const s of [-1, 1]) box(g, 0.5, 0.65, len + 0.2, edge, s * (w / 2 + 0.05), -0.7, 0); // edge beams
  if (road) {
    box(g, road, 0.02, len, asphalt, 0, -0.02, 0, 0, { cast: false });
    const yel = mat('#e8b52f', { roughness: 0.7 }), wht = mat('#c9c6bd', { roughness: 0.8 });
    for (let z = -len / 2 + 1.5; z < len / 2 - 1; z += 6) box(g, 0.15, 0.012, 3, yel, 0, 0, z + 1.5, 0, { cast: false });
    for (const s of [-1, 1]) box(g, 0.12, 0.012, len, wht, s * (road / 2 - 0.35), 0, 0, 0, { cast: false });
  }
  for (const s of [-1, 1]) {
    const fx = s * (w / 2 - fw / 2);
    box(g, fw, road ? 0.12 : 0.02, len, foot, fx, road ? -0.02 : -0.02, 0, 0, { cast: false });
    box(g, 0.32, 0.75, len, c, s * (w / 2 - 0.16), 0, 0);    // parapet
    box(g, 0.42, 0.08, len, '#8e877b', s * (w / 2 - 0.16), 0.75, 0);
    for (let z = -len / 2 + 1; z <= len / 2 - 1; z += 2) box(g, 0.05, 0.4, 0.05, rail, s * (w / 2 - 0.16), 0.83, z, 0, { cast: false });
    box(g, 0.06, 0.06, len, rail, s * (w / 2 - 0.16), 1.22, 0, 0, { cast: false });
    if (road) for (const z of [-len / 2 + 2.5, len / 2 - 2.5]) { cyl(g, 0.07, 3.6, rail, s * (w / 2 - 0.16), 0.83, z); box(g, 0.25, 0.12, 0.5, glowMat('#ffe8c0', 2, { base: '#ffffff', day: 0.1 }), s * (w / 2 - 0.4), 4.35, z); }
  }
  return g;
}

/** Red arched taiko-bashi footbridge. arch(z) → height. */
export function taikoBridge(w, len, rise) {
  const g = new THREE.Group(); const red = mat('#c8372d', { roughness: 0.55 }), wood = mat('#8a6a48');
  const n = 16;
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n; const z0 = (t0 - 0.5) * len, z1 = (t1 - 0.5) * len;
    const y0 = rise * (1 - (2 * t0 - 1) ** 2), y1 = rise * (1 - (2 * t1 - 1) ** 2);
    const seg = box(g, w, 0.2, Math.hypot(z1 - z0, y1 - y0) + 0.05, wood, 0, 0, (z0 + z1) / 2);
    seg.position.y = (y0 + y1) / 2 - 0.1; seg.rotation.x = -Math.atan2(y1 - y0, z1 - z0);
    for (const s of [-1, 1]) {
      const r = box(g, 0.12, 0.12, Math.hypot(z1 - z0, y1 - y0) + 0.05, red, s * w / 2, 0, (z0 + z1) / 2);
      r.position.y = (y0 + y1) / 2 + 0.85; r.rotation.x = seg.rotation.x;
      if (i % 2 === 0) box(g, 0.14, 0.9, 0.14, red, s * w / 2, y0, z0);
    }
  }
  return g;
}
