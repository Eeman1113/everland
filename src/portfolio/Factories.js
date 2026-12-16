import * as THREE from 'three';
import { FACTORY_PLOTS } from '../data/layout.js';
import { FEATURED_PROJECTS } from '../data/projects.js';
import { mat, glowMat, signTex, canvasTex, JP_SANS } from '../renderer/materials.js';
import { box, cyl, sph, plane, gableRoofGeo, addGeo } from '../world/procedural/kit.js';

// Each project becomes a factory with its own architecture. Kenney industrial halls give mass;
// procedural parts give each one a unique silhouette. Local +z = street front.

const IND = 'industrial/';
const ROT = { east: Math.PI / 2, west: -Math.PI / 2 };

function bigSign(text, sub, bg, fg) {
  return glowMat('#fff1d8', 1.3, { map: signTex(text, bg, fg, { vertical: false, w: 1024, h: 192, sub }), base: '#ffffff', day: 0.7 });
}

/** Builds all factories; returns interaction + effects metadata. */
export function buildFactories({ instancer, batch, scene }) {
  const out = [];
  for (const p of FEATURED_PROJECTS) {
    const plot = FACTORY_PLOTS[p.slot];
    const rot = ROT[plot.face];
    const g = new THREE.Group(); g.position.set(plot.x, 0, plot.z); g.rotation.y = rot;
    const meta = { project: p, plot, emitters: [], dynamic: [], workSpots: [], glowPulse: [] };
    // local → world helper for Kenney placements
    const W = (lx, lz) => new THREE.Vector3(lx, 0, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot).add(g.position);
    const placeK = (key, lx, lz, lrot = 0, s = 8, opts) => { const w = W(lx, lz); return instancer.place(IND + key, w.x, 0, w.z, rot + lrot, s, { windows: true, ...opts }); };
    const placeF = (key, lx, lz, lrot = 0, s = 3) => { const w = W(lx, lz); return instancer.place('factory/' + key, w.x, 0.06, w.z, rot + lrot, s); };
    const front = plot.w / 2; // local z of the street edge (plots are rotated so depth runs along local x)
    const D = plot.d, Wd = plot.w;

    // perimeter fence (low wall + mesh) with gate gap at the front centre
    const fenceM = mat('#9aa1a6', { metalness: 0.4, roughness: 0.5 }), wallM = mat('#c9c3b8');
    for (const s of [-1, 1]) {
      box(g, 0.3, 0.6, Wd, wallM, s * D / 2, 0, 0);
      box(g, 0.06, 1.4, Wd, fenceM, s * D / 2, 0.6, 0, 0, { cast: false });
      box(g, D / 2 - 3, 0.6, 0.3, wallM, s * (D / 4 + 1.5), 0, -front);
    }
    for (const s of [-1, 1]) box(g, D / 2 - 3.2, 0.6, 0.3, wallM, s * (D / 4 + 1.6), 0, front);
    // gate pillars + nameplate
    for (const s of [-1, 1]) box(g, 0.7, 2.4, 0.7, '#7f7a72', s * 3, 0, front);
    const plate = glowMat('#fff', 1.0, { map: signTex(p.jp, '#2b2b2b', '#f4e7c8', { vertical: false, w: 256, h: 64 }), base: '#ffffff', day: 0.6 });
    box(g, 1.6, 0.4, 0.06, plate, 3, 1.4, front + 0.38);

    // ---------- archetypes ----------
    switch (p.archetype) {
      case 'foundry': { // rouged — brick foundry, twin stacks, furnace glow
        placeK('building-l', 0, -2, 0, 7.5);
        for (const x of [-5, 5]) { const w = W(x, -8); instancer.place(IND + 'chimney-medium', w.x, 0, w.z, 0, 9); meta.emitters.push({ pos: new THREE.Vector3(w.x, 17.6, w.z), kind: 'smoke' }); }
        const furnace = glowMat('#ff6a1a', 3.5, { base: '#ff5a10', day: 1.4 }); furnace.userData.pulse = true; meta.glowPulse.push(furnace);
        box(g, 4.2, 3.6, 0.2, furnace, 0, 0, 5.6);
        cyl(g, 1.3, 1.8, '#3b3632', -5, 0, 5.5); cyl(g, 1.0, 0.2, furnace, -5, 1.8, 5.5);
        placeF('hopper-high-round', 5.5, 5.5, 0, 2.2);
        meta.workSpots.push([-3.5, 6.5], [3, 6.8]);
        break;
      }
      case 'radar': { // crimeradar — survey works with rotating radar dish on a lattice tower
        placeK('building-c', 0, -1.5, Math.PI / 2, 6.6);
        const tower = new THREE.Group(); tower.position.set(-4, 0, 5);
        const st = mat('#c8ccd0', { metalness: 0.4 });
        for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(tower, 0.18, 12, 0.18, st, x * 0.9, 0, z * 0.9);
        for (let y = 1.5; y < 12; y += 2) box(tower, 2.0, 0.1, 2.0, st, 0, y, 0, 0, { cast: false });
        g.add(tower);
        const dish = new THREE.Group(); dish.userData.dynamic = true;
        const dm = new THREE.Mesh(new THREE.SphereGeometry(2.2, 20, 10, 0, Math.PI * 2, 0, Math.PI / 3.2), mat('#f2f2f2', { side: THREE.DoubleSide }));
        dm.rotation.x = -Math.PI / 2 + 0.5; dm.castShadow = true; dm.userData.dynamic = true; dish.add(dm);
        const feed = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.8), mat('#555')); feed.position.set(0, 0.4, 0.8); feed.rotation.x = 1.1; feed.userData.dynamic = true; dish.add(feed);
        const beacon = glowMat('#ff3b3b', 4, { base: '#ff3b3b', day: 1 }); const b = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), beacon); b.position.y = 1.2; b.userData.dynamic = true; dish.add(b);
        dish.position.set(-4, 12.4, 5);
        meta.dynamic.push({ obj: dish, update: (t) => { dish.rotation.y = t * 0.6; } });
        g.userData.dynamicChildren = [dish];
        // map board on the yard
        const mapTex = canvasTex(512, 320, (c, w, h) => {
          c.fillStyle = '#0f1c2a'; c.fillRect(0, 0, w, h);
          for (let i = 0; i < 260; i++) { const x = Math.random() * w, y = Math.random() * h, r = Math.random() * 22 + 4; const grd = c.createRadialGradient(x, y, 0, x, y, r); grd.addColorStop(0, ['rgba(255,80,60,0.6)', 'rgba(255,190,60,0.5)', 'rgba(80,200,140,0.4)'][i % 3]); grd.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = grd; c.fillRect(x - r, y - r, r * 2, r * 2); }
          c.strokeStyle = 'rgba(160,200,255,0.25)'; for (let x = 0; x < w; x += 32) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); } for (let y = 0; y < h; y += 32) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
        });
        box(g, 4.6, 2.9, 0.12, glowMat('#ffffff', 1.4, { map: mapTex, base: '#ffffff', day: 0.9 }), 4, 0.9, 6.3);
        for (const x of [2, 6]) box(g, 0.12, 0.9, 0.12, '#555', x, 0, 6.3);
        meta.workSpots.push([4, 7.6], [-4, 7.4]);
        break;
      }
      case 'acoustics': { // openwspr — rust-coloured hall with a giant horn & pulsing sound rings
        placeK('building-g', 0, -2.5, 0, 7);
        const rust = mat('#b5562e', { roughness: 0.6, metalness: 0.3 });
        const horn = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 0.25, 4.5, 24, 1, true), mat('#c7a24a', { metalness: 0.7, roughness: 0.3, side: THREE.DoubleSide }));
        horn.rotation.x = -Math.PI / 2 + 0.35; horn.position.set(0, 4.5, 4.6); horn.castShadow = true; g.add(horn);
        box(g, 0.5, 3.2, 0.5, rust, 0, 0, 2.6);
        for (let i = 0; i < 3; i++) {
          const rm = glowMat('#7fe0ff', 2.5, { base: '#7fe0ff', day: 0.8, params: { transparent: true, opacity: 0.8 } });
          const ring = new THREE.Mesh(new THREE.TorusGeometry(1.4, 0.05, 6, 40), rm); ring.userData.dynamic = true;
          ring.position.set(0, 5.4, 7); ring.rotation.x = 0.35;
          g.add(ring);
          meta.dynamic.push({ obj: ring, update: (t) => { const k = (t * 0.5 + i / 3) % 1; ring.scale.setScalar(1 + k * 2.4); ring.position.z = 7 + k * 3.5; rm.opacity = (1 - k) * 0.8; } });
        }
        const mast = new THREE.Group(); box(mast, 0.12, 9, 0.12, '#666', 0, 0, 0); for (let y = 3; y < 9; y += 2) box(mast, 1.6 - y * 0.12, 0.06, 0.06, '#666', 0, y, 0); mast.position.set(4, 0, -6); g.add(mast);
        meta.workSpots.push([3, 6.6], [-3.5, 6.4]);
        break;
      }
      case 'greenhouse': { // MLFS — learning lab with a glass greenhouse and a giant open book
        placeK('building-h', -2.5, -3.5, 0, 8);
        const glass = mat('#bfe3e8', { transparent: true, opacity: 0.35, roughness: 0.1, metalness: 0.1 });
        const frameM = mat('#f2f2ee');
        const gh = new THREE.Group(); gh.position.set(3.5, 0, 3);
        box(gh, 6, 2.6, 5.5, glass, 0, 0.3, 0, 0, { cast: false });
        addGeo(gh, gableRoofGeo(6, 5.5, 1.6, 0), glass, 0, 2.9, 0).castShadow = false;
        for (let x = -3; x <= 3; x += 1.5) box(gh, 0.08, 2.6, 5.6, frameM, x, 0.3, 0, 0, { cast: false });
        box(gh, 6.1, 0.3, 5.6, '#cfc8bb', 0, 0, 0);
        for (let i = 0; i < 10; i++) sph(gh, 0.45, mat(['#4f8a3c', '#6aa84f', '#3d7a4a'][i % 3], { sway: 0.3 }), -2.2 + (i % 5) * 1.1, 0.8, i < 5 ? -1.3 : 1.3);
        const lamp = glowMat('#c58bff', 2, { base: '#e8d6ff', day: 0.4 }); box(gh, 5, 0.06, 0.2, lamp, 0, 2.7, 0, 0, { cast: false });
        g.add(gh);
        // open book sculpture
        const pageTex = canvasTex(256, 192, (c, w, h) => { c.fillStyle = '#fbf6ea'; c.fillRect(0, 0, w, h); c.fillStyle = '#333'; c.font = `600 22px ${JP_SANS}`; c.fillText('∇L(θ)', 20, 40); c.fillText('y = wx + b', 20, 80); c.strokeStyle = '#c0392b'; c.lineWidth = 3; c.beginPath(); for (let x = 0; x < 200; x += 4) c.lineTo(20 + x, 170 - x * 0.45 - Math.sin(x * 0.08) * 12); c.stroke(); });
        const pm = mat('#ffffff', { map: pageTex });
        for (const s of [-1, 1]) { const pg = box(g, 2.2, 0.1, 3, pm, s * 1.15, 0, 7.2); pg.position.y = 1.1; pg.rotation.z = s * 0.25; }
        box(g, 0.5, 1.0, 0.5, '#7a5a3e', 0, 0, 7.2);
        meta.workSpots.push([3.5, 6.2], [-3, 6.6]);
        break;
      }
      case 'garage': { // race_in_progress — sawtooth-roof garage, display car, tyre stacks, chequered flags
        const wallM = mat('#e4e1d8'), roofM = mat('#5d6d7a', { metalness: 0.4, roughness: 0.45 });
        box(g, 13, 5, 11, wallM, 0, 0, -3);
        for (let i = 0; i < 4; i++) {
          const tooth = addGeo(g, new THREE.BufferGeometry(), roofM, 0, 0, 0);
          const x0 = -6.5 + i * 3.25, x1 = x0 + 3.25;
          const pts = [x0, 5, -8.5, x0, 5, 2.5, x1, 7, 2.5, x0, 5, -8.5, x1, 7, 2.5, x1, 7, -8.5, x1, 7, -8.5, x1, 7, 2.5, x1, 5, 2.5, x1, 7, -8.5, x1, 5, 2.5, x1, 5, -8.5];
          tooth.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); tooth.geometry.computeVertexNormals();
          tooth.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(24), 2));
          box(g, 0.1, 1.8, 10.8, glowMat('#cfe8ff', 1.2, { base: '#9ec3d8', day: 0.1 }), x1 - 0.05, 5.1, -3, 0, { cast: false });
        }
        box(g, 9, 3.8, 0.15, mat('#2c2f33'), 0, 0, 2.6); // open roller door (dark interior)
        box(g, 9, 0.6, 0.3, mat('#d0462c'), 0, 3.8, 2.65);
        const w = W(0, 6); instancer.place('vehicles/race', w.x, 0.06, w.z, rot + 0.6, 2.3);
        for (const [x, z] of [[-5, 5.5], [-5.8, 6.6], [5.5, 6.5]]) for (let k = 0; k < 4; k++) { const t = cyl(g, 0.45, 0.28, '#1d1d1d', x, k * 0.28, z); t.scale.set(0.9, 0.28, 0.9); }
        const flagTex = canvasTex(64, 64, (c) => { for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { c.fillStyle = (i + j) % 2 ? '#111' : '#fff'; c.fillRect(i * 8, j * 8, 8, 8); } });
        for (const x of [-3.8, 3.8]) { box(g, 0.08, 4, 0.08, '#888', x, 0, 8.2); plane(g, 1.4, 0.9, mat('#ffffff', { map: flagTex, side: THREE.DoubleSide, sway: 0.4 }), x + 0.72, 3.5, 8.2); }
        meta.workSpots.push([2.5, 5.4], [-2.5, 4.8]);
        break;
      }
      case 'press': { // Bharat Varta — printing press with paper rolls and a broadsheet billboard
        placeK('building-a', 0, -2.5, 0, 7);
        for (let i = 0; i < 6; i++) { const r = cyl(g, 0.7, 1.6, '#f3ecdc', -5 + (i % 3) * 1.5, 0, 5.4 + Math.floor(i / 3) * 1.6); r.rotation.z = Math.PI / 2; r.position.y = 0.72 + 0; }
        const paper = canvasTex(1024, 512, (c, w, h) => {
          c.fillStyle = '#efe6d0'; c.fillRect(0, 0, w, h); c.fillStyle = '#1b1b1b'; c.textAlign = 'center';
          c.font = '700 84px "Libre Caslon Text", Georgia, serif'; c.fillText('Bharat Varta', w / 2, 100);
          c.font = '600 46px "Kohinoor Devanagari", "Noto Serif Devanagari", serif'; c.fillText('भारत वार्ता', w / 2, 160);
          c.fillRect(40, 182, w - 80, 4); c.fillRect(40, 192, w - 80, 1.5);
          for (let col = 0; col < 5; col++) for (let ln = 0; ln < 14; ln++) c.fillRect(50 + col * 190, 220 + ln * 20, 160 - (ln % 4) * 12, 7);
        });
        const bb = new THREE.Group(); bb.position.set(0, 0, 0);
        box(g, 9, 4.5, 0.2, glowMat('#fff4dc', 0.9, { map: paper, base: '#ffffff', day: 0.75 }), 0, 9.2, -1.5);
        for (const x of [-4, 4]) box(g, 0.2, 2.2, 0.2, '#4a4a4a', x, 7.0, -1.6);
        meta.emitters.push({ pos: W(4, -6).setY(8.5), kind: 'steam' });
        meta.workSpots.push([-3.5, 6.8], [3.5, 6.4]);
        break;
      }
      case 'observatory': { // chronica — dome observatory with rotating slit & glowing ASCII banner
        const stone = mat('#d9d2c4');
        cyl(g, 5.2, 6, stone, 0, 0, -1.5);
        box(g, 6, 3.2, 4.5, mat('#cfc6b4'), 0, 0, 3);
        const dome = new THREE.Group(); dome.position.set(0, 6, -1.5); dome.userData.dynamic = true;
        const dm = new THREE.Mesh(new THREE.SphereGeometry(5.3, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), mat('#a7b9c4', { metalness: 0.55, roughness: 0.35 }));
        dm.castShadow = true; dm.userData.dynamic = true; dome.add(dm);
        const slit = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.3, 5.4).translate(0, 4.6, 1.8), mat('#20262b')); slit.rotation.x = -0.5; slit.userData.dynamic = true; dome.add(slit);
        const tel = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 3.6, 12), mat('#e8e1d0', { metalness: 0.3 })); tel.position.set(0, 3.8, 1.5); tel.rotation.x = 0.9; tel.userData.dynamic = true; dome.add(tel);
        g.add(dome);
        meta.dynamic.push({ obj: dome, update: (t) => { dome.rotation.y = Math.sin(t * 0.05) * 1.5; } });
        g.userData.dynamicChildren = [dome];
        const ascii = canvasTex(512, 128, (c, w, h) => { c.fillStyle = '#0b0f0c'; c.fillRect(0, 0, w, h); c.fillStyle = '#7dff9a'; c.font = '600 18px Menlo, monospace'; const rows = ['^^^ ~~ .:. ### ~~~ ^^ .. ## ~ ^^^', '..## ~~ @ ~~ ^^ .:. ## ~~~ @ ..', 'YEAR 412: THE RIVER CLANS UNITE', '~~ ^^ ## .. ~~~ ^ ## ... ~~ ^^']; rows.forEach((r, i) => c.fillText(r, 10, 26 + i * 28)); });
        box(g, 5.4, 1.4, 0.1, glowMat('#7dff9a', 1.6, { map: ascii, base: '#ffffff', day: 0.8 }), 0, 3.3, 5.27);
        meta.workSpots.push([3.6, 6.4], [-3.6, 6.6]);
        break;
      }
      case 'clinic': { // Daath — clean white diagnostics lab with blue glass and detection frames
        const white = mat('#f4f6f7', { roughness: 0.4 }), blue = glowMat('#9fd8ff', 1.0, { base: '#5d8fb5', day: 0.15, params: { roughness: 0.15, metalness: 0.4 } });
        box(g, 12, 7, 9, white, 0, 0, -3);
        for (let f = 0; f < 2; f++) box(g, 11.2, 2.2, 0.1, blue, 0, 1 + f * 3.2, 1.52);
        box(g, 13, 0.4, 10, white, 0, 7, -3);
        box(g, 5, 3.4, 4, white, 3, 0, 3.6);
        box(g, 4.4, 2.6, 0.1, blue, 3, 0.4, 5.62);
        const toothTex = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, h); c.font = '160px "Apple Color Emoji","Segoe UI Emoji",sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('🦷', w / 2, h / 2 + 10); c.strokeStyle = '#00c853'; c.lineWidth = 8; c.strokeRect(36, 36, w - 72, h - 72); c.fillStyle = '#00c853'; c.font = '700 26px Menlo, monospace'; c.fillText('caries 0.91', w / 2, 30); });
        box(g, 3, 3, 0.15, glowMat('#ffffff', 1.2, { map: toothTex, base: '#ffffff', day: 0.8 }), -3.5, 7.6, -1);
        for (const x of [-4.8, -2.2]) box(g, 0.15, 1.2, 0.15, '#888', x, 7.4, -1.1);
        placeF('scanner-high', -4.5, 5.6, Math.PI / 2, 2);
        meta.workSpots.push([-2, 6.4], [5.5, 6.8]);
        break;
      }
    }
    // headline sign above the gate
    const sm = bigSign(p.sign, p.jp, '#1f2a33', '#ffe9c4');
    const signM = box(g, 8.5, 1.6, 0.18, sm, 0, 3.4, front + 0.05);
    for (const s of [-1, 1]) box(g, 0.16, 3.4, 0.16, '#555', s * 3.8, 0, front + 0.05);
    signM.castShadow = true;
    // yard props from the factory kit
    placeF('box-large', -D / 2 + 2.5, -front + 2.2, 0.3, 1.6); placeF('box-small', -D / 2 + 2.2, -front + 4.2, 0.1, 1.6);
    if (p.archetype !== 'garage') placeF('robot-arm-a', D / 2 - 2.2, -front + 2.4, Math.PI, 1.4);
    instancer.place('vehicles/delivery', ...W(-D / 2 + 3, front - 3.5).toArray(), rot + Math.PI / 2, 1.8);

    // static parts are baked into the batch; dynamic parts move to a live holder with the same transform
    const dynamicObjs = new Set([...(g.userData.dynamicChildren || []), ...meta.dynamic.map((d) => d.obj)]);
    batch.addObject(g);
    const holder = new THREE.Group(); holder.position.copy(g.position); holder.rotation.copy(g.rotation);
    for (const d of dynamicObjs) holder.add(d);
    scene.add(holder);
    const gateWorld = W(0, front + 2.2); gateWorld.y = 0;
    meta.gate = gateWorld;
    meta.center = g.position.clone();
    meta.workSpots = meta.workSpots.map(([lx, lz]) => W(lx * 0.9, Math.min(lz, front + 1.5)));
    meta.footprint = { x: plot.x, z: plot.z, hx: (plot.face === 'east' || plot.face === 'west') ? plot.w / 2 : plot.d / 2, hz: (plot.face === 'east' || plot.face === 'west') ? plot.d / 2 : plot.w / 2 }; // local depth (x) maps to world z under ±90°
    meta.rot = rot;
    out.push(meta);
  }
  return out;
}
