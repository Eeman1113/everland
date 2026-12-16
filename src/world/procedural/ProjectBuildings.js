import * as THREE from 'three';
import { mat, glowMat, JP_SANS } from '../../renderer/materials.js';
import { box, cyl, sph, plane, gableRoofGeo, hipRoofGeo, addGeo } from './kit.js';
import { roofTileTex } from '../../renderer/materials.js';

// One building per repository. Name signs are packed into shared canvas atlases so hundreds of
// signs merge into a handful of draw calls via the StaticBatch.
const CELL_W = 512, CELL_H = 96, COLS = 2, ROWS = 21; // 1024 x 2016 atlas, 42 signs each
class SignAtlas {
  constructor() { this.pages = []; }
  page() {
    let p = this.pages[this.pages.length - 1];
    if (!p || p.n >= COLS * ROWS) {
      const c = document.createElement('canvas'); c.width = CELL_W * COLS; c.height = CELL_H * ROWS;
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      const material = glowMat('#ffffff', 1.0, { map: tex, base: '#ffffff', day: 0.55 });
      p = { c, g: c.getContext('2d'), tex, material, n: 0 }; this.pages.push(p);
    }
    return p;
  }
  /** Returns a plane geometry (w x h) whose UVs point at a freshly drawn sign, plus its material. */
  sign(text, sub, bg, fg, w, h) {
    const p = this.page(); const i = p.n++; const cx = (i % COLS) * CELL_W, cy = Math.floor(i / COLS) * CELL_H;
    const g = p.g;
    g.fillStyle = bg; g.fillRect(cx, cy, CELL_W, CELL_H);
    g.strokeStyle = fg; g.globalAlpha = 0.6; g.lineWidth = 3; g.strokeRect(cx + 6, cy + 6, CELL_W - 12, CELL_H - 12); g.globalAlpha = 1;
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    let size = 44; g.font = `700 ${size}px ${JP_SANS}`;
    while (g.measureText(text).width > CELL_W - 36 && size > 14) { size -= 2; g.font = `700 ${size}px ${JP_SANS}`; }
    g.fillText(text, cx + CELL_W / 2, cy + (sub ? 38 : 48));
    if (sub) { g.font = `500 20px ${JP_SANS}`; g.globalAlpha = 0.8; g.fillText(sub, cx + CELL_W / 2, cy + 74); g.globalAlpha = 1; }
    p.tex.needsUpdate = true;
    const geo = new THREE.PlaneGeometry(w, h);
    const W = CELL_W * COLS, H = CELL_H * ROWS;
    const u0 = cx / W, u1 = (cx + CELL_W) / W, v1 = 1 - cy / H, v0 = 1 - (cy + CELL_H) / H;
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([u0, v1, u1, v1, u0, v0, u1, v0], 2));
    return { geo, material: p.material };
  }
}
export const signAtlas = new SignAtlas();

const LAB_GLASS = () => glowMat('#cfe8ff', 1.1, { base: '#6f9cc0', day: 0.12, params: { roughness: 0.15, metalness: 0.4 } });
let _lg, _warm, _neon = new Map();
const labGlass = () => (_lg ??= LAB_GLASS());
const warmWin = () => (_warm ??= glowMat('#ffd08a', 1.3, { base: '#cfd6d8', day: 0.05 }));
const neon = (c) => { if (!_neon.has(c)) _neon.set(c, glowMat(c, 2.6, { base: c, day: 0.6 })); return _neon.get(c); };
const roof = () => mat('#ffffff', { map: roofTileTex(), roughness: 0.6, wet: true });

const ARCADE = ['#d66a7e', '#6a8fd0', '#e0ad4a', '#7fb886', '#a585d4', '#4fb0b8', '#e98a52'];
const LAB = ['#eef1f3', '#dfe5ea', '#e8e6e1', '#d6dde3'];
const WORKS = ['#c9b79c', '#b9a68a', '#d4c4a8', '#a99c88'];
const BOOK = ['#7a4a36', '#3d5a4f', '#5b4a6e', '#7a6a3a', '#4a5a7a'];

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

/**
 * Builds the building for a project. Local front faces +z. Returns a Group with userData.door,
 * userData.footprint and userData.signGeos (atlas meshes are added to the group already).
 */
export function projectBuilding(project, style) {
  const g = new THREE.Group(); const h = hash(project.name); const r = (k) => ((h >>> k) & 255) / 255;
  const year = project.created?.slice(0, 4) || '';
  const sub = `${project.language || (project.noRepo ? 'live app' : 'repository')} · ${year}${project.fork ? ' · fork' : ''}`;
  let signY = 3.2, signW = 6.4, signZ = 4.62, W = 8.5, D = 9;
  switch (style) {
    case 'lab': { // AI Quarter: white/glass labs of varying height with rooftop kit
      const floors = 2 + Math.floor(r(0) * 4); const fh = 3.1; const H = floors * fh;
      const body = mat(LAB[h % LAB.length], { roughness: 0.45 });
      box(g, W, H, D, body, 0, 0, 0);
      for (let f = 0; f < floors; f++) box(g, W - 0.8, 1.7, 0.08, labGlass(), 0, 0.7 + f * fh, D / 2 + 0.02, 0, { cast: false });
      for (let f = 0; f < floors; f++) box(g, 0.08, 1.7, D - 1, labGlass(), W / 2 + 0.02, 0.7 + f * fh, 0, 0, { cast: false });
      box(g, W + 0.3, 0.35, D + 0.3, '#9aa4ab', 0, H, 0);
      if (r(8) > 0.5) { cyl(g, 1.0, 0.12, '#e8ecef', W / 4, H + 1.5, -1).rotation.x = -0.7; box(g, 0.1, 1.4, 0.1, '#777', W / 4, H + 0.35, -1); }
      else for (let i = 0; i < 3; i++) box(g, 1.6, 0.08, 1.0, mat('#2c3e66', { metalness: 0.5, roughness: 0.3 }), -2 + i * 1.8, H + 0.6, -1.5).rotation.x = -0.4;
      box(g, 0.08, 2.5 + r(16) * 3, 0.08, '#666', -W / 2 + 1, H + 0.35, -D / 2 + 1);
      box(g, 2.2, 2.4, 0.1, labGlass(), 0, 0, D / 2 + 0.05);
      box(g, 3.4, 0.2, 1.6, '#9aa4ab', 0, 2.6, D / 2 + 0.8);
      signY = 2.95; signZ = D / 2 + 1.62;
      break;
    }
    case 'arcade': { // Arcade Street: colourful halls with neon trims and marquee
      const c = ARCADE[h % ARCADE.length], c2 = ARCADE[(h >>> 3) % ARCADE.length];
      const H = 6 + r(0) * 4;
      box(g, W, H, D, mat(c, { roughness: 0.6 }), 0, 0, 0);
      for (let f = 1; f * 3.2 < H - 2; f++) box(g, W - 1.4, 1.1, 0.08, warmWin(), 0, 1 + f * 3.2, D / 2 + 0.02, 0, { cast: false });
      box(g, W + 0.2, 0.5, D + 0.2, mat('#34323a'), 0, H, 0);
      box(g, W - 0.6, 0.12, D - 0.6, mat('#55525c'), 0, H + 0.5, 0, 0, { cast: false });
      for (let i = 0; i < 2; i++) box(g, 1.1, 0.7, 0.8, '#d9d9d4', -W / 2 + 1.6 + i * 1.5, H + 0.5, -D / 2 + 1.4);
      cyl(g, 0.7, 1.4, '#9aa3a8', W / 2 - 1.3, H + 0.5, -D / 2 + 1.5);
      box(g, W - 2, 1.6, 0.15, neon(c2), 0, H + 0.62, D / 2 - 0.6).scale.set(1, 1, 1);
      box(g, W - 2.3, 1.35, 0.17, mat('#1b1a20'), 0, H + 0.74, D / 2 - 0.6);
      box(g, W - 1, 3, 0.1, warmWin(), 0, 0.3, D / 2 + 0.03);
      box(g, W + 0.4, 0.12, 0.12, neon(c2), 0, H - 0.4, D / 2 + 0.12, 0, { cast: false });
      for (const s of [-1, 1]) box(g, 0.12, H - 1, 0.12, neon(c2), s * (W / 2 + 0.05), 0.4, D / 2 + 0.1, 0, { cast: false });
      for (let i = 0; i < 6; i++) sph(g, 0.12, neon('#fff1a8'), -W / 2 + 0.9 + i * ((W - 1.8) / 5), 3.7, D / 2 + 0.2).castShadow = false;
      box(g, W * 0.95, 0.25, 1.4, mat(c2), 0, 3.3, D / 2 + 0.7);
      signY = H - 2.4; signZ = D / 2 + 0.16; signW = W - 1.2;
      break;
    }
    case 'works': { // Simulation Works: sawtooth workshops with a little chimney
      const c = WORKS[h % WORKS.length];
      box(g, W, 4.6, D, mat(c, { roughness: 0.85 }), 0, 0, 0);
      const rm = mat('#59666f', { metalness: 0.4, roughness: 0.5 });
      for (let i = 0; i < 3; i++) { const t = addGeo(g, gableRoofGeo(W, D / 3, 1.3, 0.05), rm, 0, 4.6, -D / 2 + D / 6 + i * (D / 3)); t.rotation.y = 0; }
      box(g, W - 2, 3.0, 0.12, mat('#2d3135'), 0, 0, D / 2 + 0.03);
      box(g, W - 2.4, 0.9, 0.08, warmWin(), 0, 3.15, D / 2 + 0.05);
      if (r(4) > 0.45) cyl(g, 0.35, 4, '#8f7a68', W / 2 - 1.2, 4.6, -D / 2 + 1.2);
      box(g, 1.2, 0.8, 1.0, '#b98c55', -W / 2 + 0.6, 0, D / 2 + 0.8);
      signY = 3.9; signZ = D / 2 + 0.1;
      g.userData.chimney = r(4) > 0.45 ? new THREE.Vector3(W / 2 - 1.2, 8.8, -D / 2 + 1.2) : null;
      break;
    }
    case 'library': { // Borrowed Books Quarter (forks): quiet wooden kura storehouses with white plaster
      const H = 5.2;
      box(g, W, 1.0, D, '#4a4440', 0, 0, 0);
      box(g, W, H - 1, D, mat('#f2ede2'), 0, 1.0, 0);
      box(g, W + 0.1, 0.4, D + 0.1, '#2f2b28', 0, H - 0.4, 0);
      addGeo(g, gableRoofGeo(W, D, 2.0, 0.6), roof(), 0, H, 0);
      box(g, 1.8, 2.4, 0.15, mat(BOOK[h % BOOK.length]), 0, 0.4, D / 2 + 0.03);
      for (const s of [-1, 1]) box(g, 1.0, 0.9, 0.1, warmWin(), s * 2.4, 3.3, D / 2 + 0.03);
      box(g, 2.6, 0.15, 1.0, '#2f2b28', 0, 2.9, D / 2 + 0.5);
      signY = 3.1; signZ = D / 2 + 1.02; signW = 5.2;
      break;
    }
    case 'bookshop': case 'house': { // Writers Lane: two-storey timber bookshops & homes
      const c = ['#efe6d4', '#e7dcc6', '#f2ece0', '#ded2bd'][h % 4];
      box(g, W, 3.3, D, c, 0, 0, 0);
      box(g, W - 1, 2.6, D - 1, style === 'house' ? '#e9e1d3' : mat(BOOK[h % BOOK.length]), 0, 3.3, -0.5);
      box(g, W - 1, 2.4, 0.1, warmWin(), 0, 0.3, D / 2 + 0.03);
      for (let i = 0; i < 4; i++) box(g, 1.1, 0.9, 0.06, warmWin(), -2.4 + i * 1.6, 4.2, D / 2 - 0.95);
      addGeo(g, hipRoofGeo(W, D, 0.6, 0.5), roof(), 0, 3.3, 0);
      addGeo(g, gableRoofGeo(W - 1, D - 1, 1.6, 0.5), roof(), 0, 5.9, -0.5);
      if (style === 'bookshop') for (let i = 0; i < 3; i++) box(g, 1.2, 0.9, 0.5, mat(BOOK[(h + i) % BOOK.length]), -2 + i * 2, 0, D / 2 + 0.6);
      signY = 2.75; signZ = D / 2 + 0.1;
      break;
    }
    case 'workshop': default: { // Makers Row: garage workshops with roller doors and tool racks
      const c = ['#d8d2c4', '#c9cfd3', '#d6c8b0'][h % 3];
      box(g, W, 4.2, D, c, 0, 0, 0);
      addGeo(g, gableRoofGeo(D, W, 1.1, 0.4), mat('#6d7880', { metalness: 0.3, roughness: 0.5 }), 0, 4.2, 0).rotation.y = Math.PI / 2;
      box(g, 4.6, 3.0, 0.1, mat('#8e979d', { metalness: 0.4 }), -1.2, 0, D / 2 + 0.03);
      for (let i = 0; i < 9; i++) box(g, 4.6, 0.04, 0.12, '#6f777c', -1.2, 0.3 + i * 0.3, D / 2 + 0.06, 0, { cast: false });
      box(g, 1.4, 1.6, 0.08, warmWin(), 2.6, 1.0, D / 2 + 0.03);
      box(g, 1.0, 1.4, 0.4, mat('#c0392b'), 3.2, 0, D / 2 + 0.6);
      signY = 3.25; signZ = D / 2 + 0.1;
    }
  }
  const signBg = style === 'arcade' ? '#14121a' : style === 'lab' ? '#1d2a3a' : style === 'library' ? '#2a2420' : '#1f1b18';
  const signFg = style === 'arcade' ? ARCADE[(h >>> 5) % ARCADE.length] : '#f6e9cc';
  const { geo, material } = signAtlas.sign(project.name, sub, signBg, signFg, signW, signW * (CELL_H / CELL_W));
  const sm = new THREE.Mesh(geo, material); sm.position.set(0, signY + 0.6, signZ); sm.castShadow = false; g.add(sm);
  if (project.shipped2026) { const star = sph(g, 0.22, neon('#ffcf4a'), signW / 2 + 0.3, signY + 0.6, signZ + 0.05); star.castShadow = false; }
  g.userData.door = new THREE.Vector3(0, 0, D / 2 + 1.8);
  g.userData.footprint = [W + 0.4, D + 0.6];
  return g;
}

const BOARD = { ai: ['#1d2a3a', '#cfe8ff'], games: ['#14121a', '#ffb3d1'], sim: ['#2a2620', '#f6e2b0'], tools: ['#2a2620', '#f6e2b0'],
  forks: ['#2a2420', '#f2ead8'], writing: ['#3a2a20', '#f6e9cc'], personal: ['#3a2a20', '#f6e9cc'], web: ['#1f1b18', '#f6e9cc'] };
/** Two-post wooden name board with the project's name (and a ★ lamp for 2026 launches). */
export function signBoard(project, district) {
  const g = new THREE.Group();
  const [bg, fg] = BOARD[district] || BOARD.web;
  const year = project.created?.slice(0, 4) || '';
  const sub = `${project.language || (project.noRepo ? 'live app' : 'repository')} · ${year}${project.fork ? ' · fork' : ''}`;
  const wood = mat('#4a3426');
  for (const s of [-1, 1]) box(g, 0.14, 2.5, 0.14, wood, s * 1.55, 0, 0);
  box(g, 3.5, 0.12, 0.2, wood, 0, 2.5, 0);
  box(g, 3.3, 0.66, 0.08, mat('#2b211b'), 0, 1.62, -0.03);
  const { geo, material } = signAtlas.sign(project.name, sub, bg, fg, 3.2, 3.2 * (CELL_H / CELL_W));
  const sm = new THREE.Mesh(geo, material); sm.position.set(0, 1.95, 0.03); sm.castShadow = false; g.add(sm);
  const back = new THREE.Mesh(geo, material); back.position.set(0, 1.95, -0.09); back.rotation.y = Math.PI; back.castShadow = false; g.add(back);
  if (project.shipped2026) sph(g, 0.16, neon('#ffcf4a'), 1.55, 2.68, 0).castShadow = false;
  return g;
}
