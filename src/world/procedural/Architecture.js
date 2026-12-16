import * as THREE from 'three';
import { mat, glowMat, roofTileTex, woodSidingTex, signTex, norenTex, windowTex } from '../../renderer/materials.js';
import { box, cyl, sph, plane, gableRoofGeo, hipRoofGeo, addGeo } from './kit.js';

// Original procedural Japanese-inspired buildings. Every builder returns a Group whose local
// front faces +z, origin at the footprint centre on the ground.

const roofMat = () => mat('#ffffff', { map: roofTileTex(), roughness: 0.6, wet: true });
const sidingMat = () => mat('#ffffff', { map: woodSidingTex(), roughness: 0.9 });
let _winGlow;
const winGlow = () => (_winGlow ??= glowMat('#ffd08a', 1.3, { map: windowTex(), base: '#cfd6d8', day: 0.05 }));
const lanternRed = () => glowMat('#ff5a32', 2.2, { base: '#c8332a', day: 0.25 });
const lanternWhite = () => glowMat('#ffe2b0', 2.0, { base: '#efe4cf', day: 0.2 });

/** Two-storey machiya shop-house with noren, lattice front, vertical signboard. */
export function machiya(shop, w = 8, d = 10, seed = 0) {
  const g = new THREE.Group();
  const plaster = ['#efe6d4', '#e7dcc6', '#f2ece0', '#ded2bd'][seed % 4];
  const timber = '#3b2a20';
  const h1 = 3.4, h2 = 2.9;
  // ground floor: open shop front
  box(g, w, h1, d, plaster, 0, 0, -0.4);
  box(g, w - 0.6, h1 - 0.5, 0.2, '#2a2520', 0, 0, d / 2 - 0.35); // dark interior
  box(g, w * 0.92, 1.0, 0.8, mat('#8a6a4a'), 0, 0, d / 2 - 0.1); // counter
  // shop interior glow
  plane(g, w - 1, h1 - 1, winGlow(), 0, 1.9, d / 2 - 0.22);
  // posts & beams
  for (const sx of [-1, 1]) box(g, 0.3, h1 + h2, 0.3, timber, sx * (w / 2 - 0.15), 0, d / 2 - 0.4);
  box(g, w + 0.2, 0.32, 0.4, timber, 0, h1 - 0.16, d / 2 - 0.4);
  // eave roof between floors
  addGeo(g, gableRoofGeo(w, 1.4, 0.55, 0.2), roofMat(), 0, h1 + 0.05, d / 2 + 0.25).scale.set(1, 1, 1);
  // upper floor with lattice (koshi) windows
  box(g, w, h2, d - 1.2, plaster, 0, h1, -0.9);
  box(g, w - 1.2, 1.4, 0.12, winGlow(), 0, h1 + 0.8, d / 2 - 1.45);
  for (let i = 0; i < Math.floor(w / 0.35); i++) box(g, 0.06, 1.5, 0.08, timber, -w / 2 + 0.8 + i * 0.35, h1 + 0.75, d / 2 - 1.36, 0, { cast: false });
  box(g, w - 1.0, 0.1, 0.14, timber, 0, h1 + 2.3, d / 2 - 1.38);
  // main roof (ridge along width, gable ends sideways)
  addGeo(g, gableRoofGeo(w, d - 1.0, 1.9, 0.55), roofMat(), 0, h1 + h2, -0.9);
  box(g, w + 1.1, 0.25, 0.35, '#2b3038', 0, h1 + h2 + 1.82, -0.9);
  // noren curtain
  const nm = mat('#ffffff', { map: norenTex(shop.jp, shop.color), side: THREE.DoubleSide, sway: 0.35 });
  const noren = plane(g, Math.min(3.2, w * 0.45), 1.0, nm, -w * 0.18, h1 - 0.85, d / 2 - 0.18);
  noren.position.y = h1 - 0.85;
  // vertical signboard (kanban)
  const sm = glowMat('#fff2dc', 1.1, { map: signTex(shop.jp, shop.color, '#fff6e5', { vertical: true }), base: '#ffffff', day: 0.5 });
  box(g, 0.75, 2.6, 0.18, sm, w / 2 - 0.3, h1 + 0.2, d / 2 + 0.05);
  // horizontal English sign
  const hs = glowMat('#fff1d8', 0.9, { map: signTex(shop.name.toUpperCase(), '#1f1b18', '#f3e2c0', { vertical: false, w: 512, h: 96 }), base: '#ffffff', day: 0.6 });
  box(g, w * 0.7, 0.55, 0.12, hs, -0.3, h1 - 0.15, d / 2 - 0.15);
  // paper lanterns
  for (const sx of [-1, 1]) {
    const l = sph(g, 0.32, seed % 2 ? lanternRed() : lanternWhite(), sx * (w / 2 - 0.7), h1 - 0.7, d / 2 + 0.05, 1.35);
    l.castShadow = false;
  }
  // potted plants & crates by the door
  cyl(g, 0.3, 0.45, '#8b5a3c', w / 2 - 0.6, 0, d / 2 + 0.4);
  sph(g, 0.42, mat('#4f7f3a', { sway: 0.4 }), w / 2 - 0.6, 0.75, d / 2 + 0.4);
  if (seed % 3 === 0) box(g, 0.9, 0.5, 0.6, '#b98c55', -w / 2 + 0.8, 0, d / 2 + 0.5);
  // AC unit on the side
  box(g, 0.8, 0.6, 0.35, '#e8e8e2', w / 2 + 0.18, h1 + 0.7, -1, Math.PI / 2);
  // back elevation (faces the service lane): half-timber frame, small lit windows, back door, AC & drainpipe
  const zb = -d / 2 - 0.45;
  for (const sx of [-1, 0, 1]) box(g, 0.22, h1 + h2, 0.12, timber, sx * (w / 2 - 0.12), 0, zb, 0, { cast: false });
  for (const y of [h1 - 0.16, h1 + h2 - 0.2]) box(g, w, 0.2, 0.12, timber, 0, y, zb, 0, { cast: false });
  for (const sx of [-1, 1]) {
    box(g, 1.3, 0.95, 0.08, winGlow(), sx * w / 4, h1 + 0.9, zb - 0.03, 0, { cast: false });
    for (let i = 0; i < 4; i++) box(g, 0.05, 1.0, 0.1, timber, sx * w / 4 - 0.48 + i * 0.32, h1 + 0.88, zb - 0.06, 0, { cast: false });
  }
  box(g, 1.0, 2.1, 0.08, '#4a3426', -w / 4, 0, zb - 0.03, 0, { cast: false });
  addGeo(g, gableRoofGeo(1.6, 0.9, 0.25, 0.1), roofMat(), -w / 4, 2.35, zb - 0.45);
  box(g, 1.0, 0.8, 0.08, winGlow(), w / 4, 1.2, zb - 0.03, 0, { cast: false });
  box(g, 0.8, 0.6, 0.4, '#e8e8e2', w / 4 + 0.2, 0, zb - 0.3);
  box(g, 0.1, h1 + h2, 0.1, '#7d7f82', w / 2 - 0.4, 0, zb - 0.1, 0, { cast: false });
  for (const sx of [-1, 1]) box(g, 0.1, 0.2, d - 0.2, timber, sx * (w / 2 + 0.02), h1 - 0.16, -0.5, 0, { cast: false }); // side beam
  g.userData.door = new THREE.Vector3(0, 0, d / 2 + 1.0);
  g.userData.footprint = [w, d];
  return g;
}

/** Two-storey Japanese family house with tiled hip roof, balcony, laundry, bicycle. */
export function jpHouse(seed = 0, w = 8.5, d = 7.5) {
  const g = new THREE.Group();
  const walls = ['#f1ece2', '#e9e1d3', '#d9d3c6', '#efe3cc', '#d7dde0'][seed % 5];
  const h1 = 3, h2 = 2.8;
  box(g, w, 0.4, d, '#9b968c', 0, 0, 0);
  box(g, w, h1, d, walls, 0, 0.4, 0);
  box(g, w - 1.2, h2, d - 0.6, walls, -0.6, 0.4 + h1, 0.3);
  if (seed % 2) { // timber siding on the upper floor
    box(g, w - 1.18, h2 * 0.92, d - 0.55, sidingMat(), -0.6, 0.4 + h1, 0.3);
  }
  // windows (glow at night)
  for (const [x, y] of [[-w / 4, 1.6], [w / 4, 1.6], [-1.8, 4.6], [1.2, 4.6]]) {
    box(g, 1.4, 1.1, 0.1, winGlow(), x, y, d / 2 + 0.02 + (y > 3 ? 0.3 : 0));
    box(g, 1.6, 0.12, 0.25, '#5a4a3c', x, y - 0.1, d / 2 + 0.08 + (y > 3 ? 0.3 : 0));
  }
  // door + entrance canopy
  box(g, 1.1, 2.1, 0.12, '#6a4a32', w / 2 - 1.3, 0.4, d / 2 + 0.03);
  addGeo(g, gableRoofGeo(1.8, 1.0, 0.35, 0.1), roofMat(), w / 2 - 1.3, 2.7, d / 2 + 0.4);
  // eaves + hip roofs
  addGeo(g, hipRoofGeo(w, d, 0.7, 0.5), roofMat(), 0, 0.4 + h1, 0);
  addGeo(g, hipRoofGeo(w - 1.2, d - 0.6, 1.7, 0.7), roofMat(), -0.6, 0.4 + h1 + h2, 0.3);
  // balcony with laundry
  box(g, 3.2, 0.15, 1.1, '#cfcac0', -1.5, 0.4 + h1 + 0.05, d / 2 + 0.85);
  for (let i = 0; i < 9; i++) box(g, 0.05, 0.9, 0.05, '#7d7f82', -3.0 + i * 0.38, 0.4 + h1 + 0.2, d / 2 + 1.38, 0, { cast: false });
  box(g, 3.2, 0.06, 0.06, '#7d7f82', -1.5, 0.4 + h1 + 1.1, d / 2 + 1.38);
  box(g, 3.0, 0.04, 0.04, '#bcbcbc', -1.5, 0.4 + h1 + 1.9, d / 2 + 1.0);
  const cloth = ['#e85d5d', '#f2f2f2', '#5d8de8', '#f2c94c', '#7bc47f'];
  for (let i = 0; i < 4; i++) plane(g, 0.5, 0.75, mat(cloth[(seed + i) % 5], { side: THREE.DoubleSide, sway: 0.6 }), -2.6 + i * 0.7, 0.4 + h1 + 1.48, d / 2 + 1.0);
  // AC unit, utility meter, mailbox, plant pots
  box(g, 0.8, 0.6, 0.35, '#ecece6', -w / 2 - 0.2, 0.4, 0.5, Math.PI / 2);
  box(g, 0.4, 0.5, 0.25, '#c7392e', w / 2 - 0.2, 1.0, d / 2 + 0.9);
  for (let i = 0; i < 3; i++) { cyl(g, 0.22, 0.35, '#9b5f3e', -w / 2 + 0.6 + i * 0.6, 0, d / 2 + 0.6); sph(g, 0.3, mat(['#5c8a3e', '#6f9a44', '#c75d8a'][i], { sway: 0.4 }), -w / 2 + 0.6 + i * 0.6, 0.55, d / 2 + 0.6); }
  g.userData.door = new THREE.Vector3(w / 2 - 1.3, 0, d / 2 + 1.4);
  g.userData.footprint = [w + 0.5, d + 1.5];
  return g;
}

/** Four-storey apartment block ("mansion") with balconies and external stair. */
export function apartment(seed = 0, w = 18, d = 9, floors = 4) {
  const g = new THREE.Group();
  const fh = 2.9, wall = ['#e8e4da', '#d9dcd8', '#ece0cc'][seed % 3];
  box(g, w, floors * fh + 0.4, d, wall, 0, 0, 0);
  box(g, w + 0.3, 0.5, d + 0.3, '#8e8a82', 0, floors * fh + 0.4, 0);
  for (let f = 0; f < floors; f++) {
    const y = 0.4 + f * fh;
    for (let u = 0; u < 4; u++) {
      const x = -w / 2 + 2.25 + u * 4.5;
      box(g, 2.6, 1.6, 0.1, winGlow(), x, y + 0.8, d / 2 + 0.03);
      if (f > 0) {
        box(g, 4.2, 0.18, 1.2, '#c9c5bb', x, y, d / 2 + 0.6);
        box(g, 4.2, 1.0, 0.1, '#b8c2c8', x, y + 0.18, d / 2 + 1.15);
        if ((u + f + seed) % 3 === 0) plane(g, 1.4, 0.7, mat(['#f2f2f2', '#e8a0a0', '#9fc3e8'][u % 3], { side: THREE.DoubleSide, sway: 0.5 }), x - 0.6, y + 1.5, d / 2 + 0.95);
        if ((u + f) % 2 === 0) box(g, 0.7, 0.5, 0.3, '#ededea', x + 1.5, y + 0.2, d / 2 + 0.45);
      }
    }
  }
  // external stair tower
  box(g, 2.6, floors * fh + 1.2, 3.2, '#bdb8ae', w / 2 + 1.3, 0, 0);
  for (let f = 0; f < floors; f++) box(g, 2.7, 0.12, 3.3, '#8a8780', w / 2 + 1.3, 0.4 + f * fh + 1.4, 0);
  // roof water tank & antenna
  cyl(g, 0.9, 1.6, '#c9d0d4', -w / 2 + 2, floors * fh + 0.9, 0);
  box(g, 0.08, 2.5, 0.08, '#777', w / 2 - 2, floors * fh + 0.9, -1);
  // bicycle shelter
  box(g, 6, 0.1, 2.4, '#7f8a8f', -3, 2.2, d / 2 + 2.6);
  for (const x of [-5.8, -0.2]) box(g, 0.1, 2.2, 0.1, '#6c7478', x, 0, d / 2 + 3.7);
  g.userData.door = new THREE.Vector3(w / 2 + 1.3, 0, d / 2 + 1.2);
  g.userData.footprint = [w + 3, d + 1];
  g.userData.bikes = [[-5, d / 2 + 2.4], [-3.8, d / 2 + 2.4], [-2.6, d / 2 + 2.4], [-1.4, d / 2 + 2.4]];
  return g;
}

/** Red torii gate. */
export function torii(scale = 1) {
  const g = new THREE.Group();
  const red = mat('#c8372d', { roughness: 0.55 }), black = mat('#1f1b1b');
  for (const sx of [-1, 1]) { cyl(g, 0.28 * scale, 4.6 * scale, red, sx * 1.9 * scale, 0, 0); cyl(g, 0.36 * scale, 0.5 * scale, black, sx * 1.9 * scale, 0, 0); }
  box(g, 5.0 * scale, 0.3 * scale, 0.36 * scale, red, 0, 3.7 * scale, 0);
  box(g, 6.0 * scale, 0.35 * scale, 0.6 * scale, black, 0, 4.55 * scale, 0);
  box(g, 5.6 * scale, 0.25 * scale, 0.5 * scale, red, 0, 4.35 * scale, 0);
  box(g, 0.35 * scale, 0.7 * scale, 0.2 * scale, black, 0, 3.95 * scale, 0);
  return g;
}

/** Stone lantern (tōrō). */
export function toro(lit = true) {
  const g = new THREE.Group(); const st = mat('#a09a90', { roughness: 0.95 });
  cyl(g, 0.45, 0.25, st, 0, 0, 0, { seg6: true });
  cyl(g, 0.16, 0.8, st, 0, 0.25, 0);
  cyl(g, 0.38, 0.18, st, 0, 1.05, 0, { seg6: true });
  box(g, 0.48, 0.45, 0.48, lit ? glowMat('#ffcf7a', 2.5, { base: '#8e887e', day: 0.1 }) : st, 0, 1.23, 0);
  cyl(g, 0.02, 0.35, st, 0, 1.68, 0, { rTop: 0.02 }).scale.set(1, 0.35, 1);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.38, 6), st); cap.position.y = 1.87; cap.castShadow = true; g.add(cap);
  sph(g, 0.1, st, 0, 2.1, 0);
  return g;
}

/** Hilltop shrine (haiden) with offertory box, rope and bell. */
export function shrine() {
  const g = new THREE.Group();
  const wood = mat('#8a3b2a', { roughness: 0.6 }), dark = mat('#2b2320'), base = mat('#9d978c');
  box(g, 10, 0.8, 8, base, 0, 0, 0);
  for (let i = 0; i < 3; i++) box(g, 4, 0.27, 1, base, 0, i * 0.27, 4.4 + (2 - i) * 0.5);
  for (const [x, z] of [[-4, -3], [4, -3], [-4, 3], [4, 3], [-1.4, 3], [1.4, 3]]) cyl(g, 0.22, 3.4, wood, x, 0.8, z);
  box(g, 7.6, 2.6, 5.4, mat('#efe5d2'), 0, 0.8, -0.6);
  box(g, 2.4, 2.2, 0.1, glowMat('#ffcf8a', 1.2, { base: '#d8c9a8', day: 0.1 }), 0, 0.9, 2.18);
  box(g, 8.8, 0.35, 6.6, dark, 0, 4.2, 0);
  const roof = addGeo(g, gableRoofGeo(8.6, 6.6, 2.6, 1.4), mat('#3f4f57', { roughness: 0.5 }), 0, 4.5, 0);
  roof.rotation.y = Math.PI / 2 * 0;
  box(g, 11.5, 0.3, 0.4, dark, 0, 7.0, 0);
  box(g, 2.2, 0.8, 0.9, mat('#6b4a30'), 0, 0.8, 3.6); // offertory box
  box(g, 6, 0.25, 0.25, mat('#d9c38c'), 0, 3.6, 3.15, 0, { cast: false }); // shimenawa rope
  for (let i = -2; i < 3; i++) plane(g, 0.18, 0.55, mat('#ffffff', { side: THREE.DoubleSide, sway: 0.5 }), i * 1.1, 3.15, 3.3);
  sph(g, 0.28, mat('#c9a646', { metalness: 0.6, roughness: 0.3 }), 0, 3.2, 3.2);
  g.userData.footprint = [10.5, 9];
  return g;
}

/** Brick clock tower with copper roof. Returns { group, hands[] } — hands are dynamic. */
export function clockTower(faceTexture) {
  const g = new THREE.Group();
  const brick = mat('#a0533c', { roughness: 0.9 }), stone = mat('#d8cfbf'), copper = mat('#5f9c8a', { roughness: 0.45, metalness: 0.3 });
  box(g, 5.6, 1.2, 5.6, stone, 0, 0, 0);
  box(g, 4.4, 13, 4.4, brick, 0, 1.2, 0);
  for (let i = 0; i < 4; i++) box(g, 4.7, 0.3, 4.7, stone, 0, 3.5 + i * 3.2, 0);
  for (const [x, z] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]]) box(g, 0.6, 13, 0.6, stone, x, 1.2, z);
  box(g, 5, 3.6, 5, stone, 0, 14.2, 0);
  const faceMat = glowMat('#fff3d6', 0.8, { map: faceTexture, base: '#ffffff', day: 0.35 });
  const hands = [];
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const f = plane(g, 3, 3, faceMat, Math.sin(a) * 2.52, 16, Math.cos(a) * 2.52, a);
    f.castShadow = false;
    for (const [len, wid] of [[1.0, 0.16], [1.35, 0.1]]) {
      const hm = new THREE.Mesh(new THREE.BoxGeometry(wid, len, 0.05).translate(0, len / 2, 0), mat('#1d1d22'));
      const pivot = new THREE.Group(); pivot.position.set(Math.sin(a) * 2.56, 16, Math.cos(a) * 2.56); pivot.rotation.y = a;
      pivot.add(hm); pivot.userData.dynamic = true; hm.userData.dynamic = true;
      hands.push(pivot);
    }
  }
  const spire = new THREE.Mesh(new THREE.ConeGeometry(3.9, 5.2, 4), copper); spire.rotation.y = Math.PI / 4; spire.position.y = 20.4; spire.castShadow = true; g.add(spire);
  cyl(g, 0.06, 2.2, '#3a3a3a', 0, 23, 0);
  return { group: g, hands };
}

/** Vending machine (emissive front). */
export function vending(tex) {
  const g = new THREE.Group();
  box(g, 1.0, 1.85, 0.8, mat('#eef1f3'), 0, 0, 0);
  box(g, 0.86, 1.5, 0.05, glowMat('#ffffff', 1.4, { map: tex, base: '#ffffff', day: 0.7 }), 0, 0.22, 0.41);
  box(g, 1.06, 0.12, 0.86, mat('#c83a32'), 0, 1.85, 0);
  return g;
}

/** Japanese concrete utility pole with cross-arms and transformer. */
export function utilityPole(withTransformer = false) {
  const g = new THREE.Group(); const c = mat('#a8a49c', { roughness: 0.9 });
  cyl(g, 0.17, 9.5, c, 0, 0, 0, { rTop: 0.12 });
  for (const y of [8.4, 7.4]) box(g, 1.8, 0.12, 0.12, mat('#6e6a64'), 0, y, 0);
  for (const x of [-0.8, 0, 0.8]) cyl(g, 0.06, 0.18, '#e9e4da', x, 8.52, 0);
  if (withTransformer) { cyl(g, 0.32, 0.9, '#8e9599', 0.45, 5.6, 0); box(g, 0.35, 0.1, 0.5, '#6e6a64', 0.25, 5.5, 0); }
  box(g, 0.32, 0.5, 0.06, mat('#f2d43a'), 0, 1.6, 0.17); // address plate
  return g;
}

export function bench(color = '#7a5a3e') {
  const g = new THREE.Group(); const wood = mat(color), iron = mat('#2f3236', { metalness: 0.5, roughness: 0.5 });
  for (const x of [-0.8, 0.8]) { box(g, 0.08, 0.45, 0.5, iron, x, 0, 0); box(g, 0.08, 0.5, 0.08, iron, x, 0.45, -0.22); }
  for (let i = 0; i < 3; i++) box(g, 1.9, 0.06, 0.14, wood, 0, 0.45, -0.18 + i * 0.17);
  for (let i = 0; i < 2; i++) box(g, 1.9, 0.12, 0.05, wood, 0, 0.62 + i * 0.18, -0.25);
  return g;
}

const bikeColors = ['#2b5d8a', '#c0392b', '#e8e8e8', '#2c3e50', '#d4a017', '#5a8f3c'];
export function bicycle(seed = 0) {
  const g = new THREE.Group(); const frame = mat(bikeColors[seed % bikeColors.length], { metalness: 0.3, roughness: 0.4 }), tire = mat('#1a1a1a');
  const wheel = new THREE.TorusGeometry(0.33, 0.04, 6, 16);
  for (const z of [-0.55, 0.55]) { const w = new THREE.Mesh(wheel, tire); w.rotation.y = Math.PI / 2; w.position.set(0, 0.35, z); w.castShadow = true; g.add(w); }
  const tube = (len, x, y, z, rx) => { const m = box(g, 0.05, len, 0.05, frame, x, y, z); m.position.y = y; m.rotation.x = rx; return m; };
  tube(0.9, 0, 0.62, 0, Math.PI / 2); tube(0.55, 0, 0.6, -0.25, -0.5); tube(0.55, 0, 0.62, 0.4, 0.35);
  box(g, 0.15, 0.06, 0.25, '#222', 0, 0.9, -0.3);
  box(g, 0.55, 0.04, 0.04, '#555', 0, 1.0, 0.48);
  box(g, 0.32, 0.18, 0.3, mat('#5a5a5a'), 0, 0.82, 0.62); // basket (mamachari)
  return g;
}

/** Cherry blossom tree (original procedural), shared across instances via the StaticBatch. */
export function sakura(seed = 0, scale = 1) {
  const g = new THREE.Group();
  const trunk = mat('#5b4034', { roughness: 0.95 });
  const pinks = ['#f4b8c8', '#f7c9d4', '#efa7bd', '#fbd3df'];
  cyl(g, 0.22 * scale, 2.6 * scale, trunk, 0, 0, 0, { rTop: 0.14 * scale });
  const r = (n) => Math.sin(seed * 12.9898 + n * 78.233) * 0.5 + 0.5;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + seed, br = box(g, 0.12 * scale, 1.8 * scale, 0.12 * scale, trunk, Math.cos(a) * 0.4 * scale, 2.2 * scale, Math.sin(a) * 0.4 * scale);
    br.rotation.set(Math.sin(a) * 0.6, 0, -Math.cos(a) * 0.6);
  }
  for (let i = 0; i < 9; i++) {
    const a = r(i) * Math.PI * 2, rad = (0.8 + r(i + 20) * 1.4) * scale;
    sph(g, (0.9 + r(i + 40) * 0.7) * scale, mat(pinks[i % 4], { roughness: 0.9, sway: 0.03 }), Math.cos(a) * rad, (3.4 + r(i + 60) * 1.4) * scale, Math.sin(a) * rad, 0.75);
  }
  return g;
}

export function maple(seed = 0, scale = 1) {
  const g = new THREE.Group();
  cyl(g, 0.16 * scale, 2.2 * scale, mat('#4d3a2e'), 0, 0, 0, { rTop: 0.1 * scale });
  const reds = ['#c2412d', '#d9622b', '#b8322a', '#e0873a'];
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4 + seed, rad = (0.6 + (i % 3) * 0.5) * scale;
    sph(g, (0.7 + (i % 2) * 0.4) * scale, mat(reds[(i + seed) % 4], { sway: 0.04 }), Math.cos(a) * rad, (2.6 + (i % 3) * 0.6) * scale, Math.sin(a) * rad, 0.7);
  }
  return g;
}

/** Overhead paper lantern string for the shōtengai. */
export function lanternString(length, sag = 0.8, colors = ['#e04a32', '#f3e2c0']) {
  const g = new THREE.Group();
  const n = Math.max(3, Math.floor(length / 2.2));
  const mats = [glowMat('#ff6a3d', 2.0, { base: colors[0], day: 0.25 }), glowMat('#ffe7b8', 1.8, { base: colors[1], day: 0.2 })];
  const pts = [];
  for (let i = 0; i <= 24; i++) { const t = i / 24; pts.push(new THREE.Vector3((t - 0.5) * length, -Math.sin(t * Math.PI) * sag, 0)); }
  const wire = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.035, 4, false), mat('#2a2a2a'));
  wire.castShadow = false; g.add(wire);
  for (let i = 1; i < n; i++) {
    const t = i / n; const l = sph(g, 0.24, mats[i % 2], (t - 0.5) * length, -Math.sin(t * Math.PI) * sag - 0.35, 0, 1.4);
    l.castShadow = false;
  }
  return g;
}

// ---------------------------------------------------------------- countryside (outskirts)
const _paddyWater = () => mat('#5d8c93', { roughness: 0.08, metalness: 0.3, wet: true });
/** Flooded rice paddy (tanbo): earth bunds, a still water sheet and rows of young rice. */
export function ricePaddy(w = 16, d = 12, seed = 0) {
  const g = new THREE.Group();
  const bund = mat('#8a7a5a', { roughness: 1 }), grassTop = mat('#7da452');
  for (const s of [-1, 1]) {
    box(g, w, 0.32, 0.7, bund, 0, -0.04, s * (d / 2 - 0.35), 0, { cast: false });
    box(g, 0.7, 0.32, d - 1.4, bund, s * (w / 2 - 0.35), -0.04, 0, 0, { cast: false });
    box(g, w, 0.03, 0.5, grassTop, 0, 0.28, s * (d / 2 - 0.35), 0, { cast: false });
  }
  box(g, w - 1.4, 0.06, d - 1.4, _paddyWater(), 0, 0.08, 0, 0, { cast: false });
  const stage = seed % 3; // young / tall green / golden before harvest
  const rice = mat(['#8cc25a', '#6fa846', '#d8b85a'][stage], { sway: 0.25 });
  const rows = Math.floor((d - 2.2) / 0.55), hgt = [0.22, 0.42, 0.55][stage];
  for (let i = 0; i < rows; i++) box(g, w - 2.2, hgt, 0.24, rice, 0, 0.1, -d / 2 + 1.35 + i * 0.55, 0, { cast: false });
  g.userData.footprint = [w, d];
  return g;
}

/** Vegetable allotment: tilled soil with ridged rows of greens and a few net poles. */
export function vegPlot(w = 14, d = 10, seed = 0) {
  const g = new THREE.Group();
  box(g, w, 0.1, d, mat('#7a5a40', { roughness: 1 }), 0, 0, 0, 0, { cast: false });
  const greens = ['#5f9a3c', '#7aae4a', '#4f8a44', '#9bbf5a'];
  const rows = Math.floor((d - 1) / 0.9);
  for (let i = 0; i < rows; i++) {
    const z = -d / 2 + 0.9 + i * 0.9;
    box(g, w - 1.2, 0.14, 0.5, mat('#6a4a34'), 0, 0.1, z, 0, { cast: false });
    if ((i + seed) % 4 !== 3) box(g, w - 1.6, 0.28, 0.38, mat(greens[(i + seed) % 4], { sway: 0.2 }), 0, 0.2, z, 0, { cast: false });
  }
  for (const [x, z] of [[-w / 2 + 0.4, -d / 2 + 0.4], [w / 2 - 0.4, -d / 2 + 0.4], [-w / 2 + 0.4, d / 2 - 0.4], [w / 2 - 0.4, d / 2 - 0.4]]) box(g, 0.08, 1.4, 0.08, '#8a7350', x, 0, z);
  g.userData.footprint = [w, d];
  return g;
}

/** Hasa-gake rice drying rack: poles with sheaves of straw hung over a rail. */
export function hasaRack(len = 7) {
  const g = new THREE.Group(); const pole = mat('#7a5f40'), straw = mat('#d6b65e', { roughness: 1 });
  const n = Math.max(2, Math.round(len / 2.4));
  for (let i = 0; i <= n; i++) { const x = -len / 2 + (i * len) / n; const a = box(g, 0.1, 2.4, 0.1, pole, x, 0, -0.35); a.rotation.x = 0.16; const b = box(g, 0.1, 2.4, 0.1, pole, x, 0, 0.35); b.rotation.x = -0.16; }
  box(g, len + 0.4, 0.08, 0.08, pole, 0, 2.05, 0);
  box(g, len, 1.0, 0.5, straw, 0, 1.15, 0);
  g.userData.footprint = [len + 0.4, 1.2];
  return g;
}

/** Small farm shed (koya) with a corrugated lean-to roof. */
export function farmShed(seed = 0) {
  const g = new THREE.Group();
  box(g, 4.2, 2.6, 3.2, mat(['#8a6a4a', '#7a5a3e', '#9a8a70'][seed % 3]), 0, 0, 0);
  const r = box(g, 4.8, 0.12, 3.9, mat('#6e7b84', { metalness: 0.4, roughness: 0.5 }), 0, 2.7, 0); r.rotation.x = 0.12;
  box(g, 1.3, 2.0, 0.08, '#3d2e24', -0.8, 0, 1.62);
  box(g, 1.2, 0.8, 0.9, '#b98c55', 1.6, 0, 2.1);
  g.userData.footprint = [4.8, 3.9];
  return g;
}

/** Low concrete river weir (seki) with a sluice gate and a footbridge — closes the river at the world edge. */
export function weir(width = 18) {
  const g = new THREE.Group(); const conc = mat('#b9b3a8', { roughness: 0.9 }), steel = mat('#4f6f86', { metalness: 0.4, roughness: 0.5 });
  box(g, 3.8, 1.9, width, conc, 0, -1.8, 0);
  box(g, 1.2, 0.5, width, mat('#a6a096'), -1.6, -0.6, 0, 0, { cast: false }); // spill step
  for (const s of [-1, 1]) for (const zz of [3.2, width / 2 + 0.2]) box(g, 1.2, 4.4, 1.2, conc, 0, -1.8, s * zz);
  box(g, 1.0, 1.4, 5.2, steel, 0, -0.2, 0); // sluice gate leaf
  box(g, 1.6, 0.35, width + 1, conc, 0, 2.6, 0); // walkway
  for (const s of [-1, 1]) for (let i = 0; i < 9; i++) box(g, 0.06, 0.9, 0.06, '#5a5f63', s * 0.75, 2.95, -width / 2 + i * (width / 8), 0, { cast: false });
  for (const s of [-1, 1]) box(g, 0.06, 0.06, width + 1, '#5a5f63', s * 0.75, 3.85, 0, 0, { cast: false });
  return g;
}

/** Steel lattice power pylon for the countryside. */
export function pylon(h = 24) {
  const g = new THREE.Group(); const st = mat('#9ea3a6', { metalness: 0.5, roughness: 0.5 });
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const l = box(g, 0.18, h, 0.18, st, x * 1.1, 0, z * 1.1); l.rotation.set(z * 0.045, 0, -x * 0.045); }
  for (let y = 3; y < h - 2; y += 3.2) { const k = 1.1 - (y / h) * 0.9; box(g, k * 2.2, 0.1, 0.1, st, 0, y, k * 1.1, 0, { cast: false }); box(g, k * 2.2, 0.1, 0.1, st, 0, y, -k * 1.1, 0, { cast: false }); box(g, 0.1, 0.1, k * 2.2, st, k * 1.1, y, 0, 0, { cast: false }); box(g, 0.1, 0.1, k * 2.2, st, -k * 1.1, y, 0, 0, { cast: false }); }
  for (const y of [h - 5, h - 1.5]) box(g, 7.5, 0.22, 0.3, st, 0, y, 0);
  box(g, 0.2, 2.4, 0.2, st, 0, h - 1.4, 0);
  g.userData.arms = [h - 5, h - 1.5];
  return g;
}

// ---------------------------------------------------------------- small street details
/** Row of capsule-toy (gachapon) machines. */
export function gachapon(n = 3, seed = 0) {
  const g = new THREE.Group(); const cols = ['#e2574c', '#f2b134', '#4fa3d9', '#7cc36a', '#c77bd8'];
  const clear = mat('#e8f4f8', { roughness: 0.1, metalness: 0.1, transparent: true, opacity: 0.55 });
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 0.56; const c = cols[(seed + i) % cols.length];
    box(g, 0.5, 0.7, 0.45, mat(c), x, 0, 0);
    box(g, 0.46, 0.42, 0.41, clear, x, 0.7, 0, 0, { cast: false });
    for (let k = 0; k < 3; k++) sph(g, 0.07, mat(cols[(seed + i + k + 1) % cols.length]), x - 0.12 + k * 0.12, 0.78, 0.02);
    box(g, 0.5, 0.08, 0.45, mat(c), x, 1.12, 0);
  }
  return g;
}

/** Wooden planter box with shrubs and flowers. */
export function planter(w = 1.4, seed = 0) {
  const g = new THREE.Group();
  box(g, w, 0.5, 0.55, mat(['#8a6446', '#6e5a48', '#9a9488'][seed % 3]), 0, 0, 0);
  box(g, w - 0.1, 0.06, 0.45, '#4a3a2c', 0, 0.48, 0, 0, { cast: false });
  const n = Math.max(2, Math.round(w / 0.45));
  for (let i = 0; i < n; i++) sph(g, 0.24, mat(['#5c8a3e', '#6f9a44', '#4f7f3a'][(i + seed) % 3], { sway: 0.4 }), -w / 2 + 0.25 + i * ((w - 0.5) / (n - 1)), 0.68, 0, 0.85);
  if (seed % 2) for (let i = 0; i < 3; i++) sph(g, 0.08, mat(['#e85d8a', '#f2c94c', '#ffffff'][(i + seed) % 3]), -w / 4 + i * (w / 4), 0.9, 0.12);
  return g;
}

/** Red Japanese post box. */
export function postBox() {
  const g = new THREE.Group(); const red = mat('#c8302a', { roughness: 0.5 });
  box(g, 0.5, 0.35, 0.5, '#4a4a4a', 0, 0, 0);
  cyl(g, 0.3, 1.0, red, 0, 0.35, 0);
  cyl(g, 0.34, 0.12, red, 0, 1.35, 0);
  box(g, 0.32, 0.05, 0.05, '#2a2a2a', 0, 1.15, 0.29, 0, { cast: false });
  return g;
}

/** Stack of crates / tool rack for workshop fronts. */
export function crates(seed = 0) {
  const g = new THREE.Group(); const w = ['#b98c55', '#a07848', '#c9a06a'];
  box(g, 0.8, 0.6, 0.6, w[seed % 3], 0, 0, 0); box(g, 0.8, 0.6, 0.6, w[(seed + 1) % 3], 0.85, 0, 0.05, 0.1); box(g, 0.7, 0.5, 0.55, w[(seed + 2) % 3], 0.35, 0.6, 0);
  return g;
}
