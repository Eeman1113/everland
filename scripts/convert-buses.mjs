// Converts Quaternius' CC0 "LowPoly Public Transport" buses (OBJ, https://quaternius.com/packs/publictransport.html,
// mirrored by the author at https://opengameart.org/content/lowpoly-public-transport) into Kenney-car-kit style GLBs
// for the bus fleet (src/transport/Services.js): +z forward, origin at the centre of the footprint on the ground,
// sized so the fleet's common ×1.6 scale gives a ~9.6 m city bus and a ~7.6 m kindergarten / school bus.
// The OBJ materials carry no colours (they lived in the .blend), so every part gets an Everland livery here —
// the "recolour" step: city bus = Ever Bus depot green & cream, school bus = kindergarten yellow.
//
//   node scripts/convert-buses.mjs "<path to Public Transport/OBJ>"
import fs from 'fs';
import path from 'path';
import { Document, NodeIO } from '@gltf-transform/core';

const SRC = process.argv[2] || '.raw/quaternius/public-transport/OBJ';
const OUT = 'public/assets/models/vehicles';
const hex = (h) => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((c) => Math.pow(c, 2.2)); }; // sRGB → linear factor

// target size in model units (world = ×1.6): [width, height, length]; wheel radius boost (the toy wheels are tiny)
const BUSES = {
  'bus-city': {
    src: 'Bus', size: [1.625, 1.8, 6.0], wheel: 1.3,
    colors: { Top: '#f1ece0', Bottom: '#2f8a5a', Windows: '#34515c', Details: '#2a2e33', Bumper: '#3d4247', Lights: '#fff3c4', Material: '#23252a' },
  },
  'bus-school': {
    src: 'SchoolBus', size: [1.53, 1.74, 4.75], wheel: 1.3,
    colors: { Yellow: '#f6c531', Windows: '#3d5f6e', Details: '#2a2e33', Bumper: '#3a3f44', Lights: '#fff3c4', Wheel: '#23252a' },
  },
};

/** Ear-clipping triangulation of one (possibly concave) planar polygon given as vertex indices into v.
 *  Blender exported the bus sides as 12–16-gons with notches round the window row: a plain fan across a concave
 *  polygon produced the stray slanted slivers over the windows. Returns index triples (same winding). */
function triangulate(ids, v) {
  if (ids.length === 3) return [ids];
  // polygon normal (Newell) → drop its dominant axis and work in 2D
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < ids.length; i++) { const a = v[ids[i]], b = v[ids[(i + 1) % ids.length]]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const [u, w, sgn] = ax >= ay && ax >= az ? [1, 2, Math.sign(nx)] : ay >= az ? [2, 0, Math.sign(ny)] : [0, 1, Math.sign(nz)];
  const P = ids.map((i) => [v[i][u], v[i][w]]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  // (points ON the candidate's edges count as inside: these ngons touch themselves along the window frames, and a
  // strict test let an ear swallow a whole window)
  const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-7 && Math.abs(p[1] - q[1]) < 1e-7;
  const inTri = (p, a, b, c) => { if (same(p, a) || same(p, b) || same(p, c)) return false; const d1 = cross(a, b, p) * sgn, d2 = cross(b, c, p) * sgn, d3 = cross(c, a, p) * sgn; return d1 >= -1e-9 && d2 >= -1e-9 && d3 >= -1e-9; };
  const idx = ids.map((_, i) => i), out = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 500) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      if (cross(P[i0], P[i1], P[i2]) * sgn <= 1e-9) continue; // reflex (or degenerate) corner: not an ear
      if (idx.some((j) => j !== i0 && j !== i1 && j !== i2 && inTri(P[j], P[i0], P[i1], P[i2]))) continue;
      out.push([ids[i0], ids[i1], ids[i2]]); idx.splice(k, 1); cut = true; break;
    }
    if (!cut) break; // numerically stuck: fan the remainder
  }
  for (let k = 1; k < idx.length - 1; k++) out.push([ids[idx[0]], ids[idx[k]], ids[idx[k + 1]]]);
  return out;
}

function parseObj(text) {
  const v = [], vn = [], objects = []; let obj = null, mat = 'default';
  for (const line of text.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'o') { obj = { name: p[1], groups: new Map() }; objects.push(obj); }
    else if (p[0] === 'v') v.push(p.slice(1, 4).map(Number));
    else if (p[0] === 'vn') vn.push(p.slice(1, 4).map(Number));
    else if (p[0] === 'usemtl') mat = p[1];
    else if (p[0] === 'f') {
      const idx = p.slice(1).map((q) => { const [a, , c] = q.split('/'); return [Number(a) - 1, c ? Number(c) - 1 : -1]; });
      if (!obj.groups.has(mat)) obj.groups.set(mat, []);
      const byV = new Map(idx.map((q) => [q[0], q]));
      for (const t of triangulate(idx.map((q) => q[0]), v)) obj.groups.get(mat).push(...t.map((i) => byV.get(i)));
    }
  }
  return { v, vn, objects };
}

const io = new NodeIO();
for (const [key, spec] of Object.entries(BUSES)) {
  const { v, vn, objects } = parseObj(fs.readFileSync(path.join(SRC, `${spec.src}.obj`), 'utf8'));
  // OBJ frame: +x = rear (front wheels at low x), +y up, z across. → model frame: x' = z, y' = y, z' = −x (nose +z)
  const body = objects.find((o) => !/wheel/i.test(o.name));
  const bb = { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] };
  for (const o of objects) for (const tri of o.groups.values()) for (const [i] of tri) for (let k = 0; k < 3; k++) { bb.min[k] = Math.min(bb.min[k], v[i][k]); bb.max[k] = Math.max(bb.max[k], v[i][k]); }
  const len = bb.max[0] - bb.min[0], wid = bb.max[2] - bb.min[2], hgt = bb.max[1] - bb.min[1];
  const sL = spec.size[2] / len, sW = spec.size[0] / wid, sH = spec.size[1] / hgt;
  const cx = (bb.min[0] + bb.max[0]) / 2, cz = (bb.min[2] + bb.max[2]) / 2, y0 = bb.min[1];
  const X = (p) => [(p[2] - cz) * sW, (p[1] - y0) * sH, -(p[0] - cx) * sL];

  const doc = new Document(); const buf = doc.createBuffer(); const scene = doc.createScene(key);
  const mats = new Map();
  const matFor = (name) => {
    if (!mats.has(name)) {
      const c = spec.colors[name] || '#888888', glass = name === 'Windows', lamp = name === 'Lights';
      const m = doc.createMaterial(`${key}-${name}`).setBaseColorFactor([...hex(c), 1]).setMetallicFactor(glass ? 0.1 : 0).setRoughnessFactor(glass ? 0.25 : lamp ? 0.4 : 0.7);
      if (lamp) m.setEmissiveFactor(hex('#5a4a20'));
      mats.set(name, m);
    }
    return mats.get(name);
  };
  for (const o of objects) {
    const wheel = /wheel/i.test(o.name);
    // wheels stay round: offsets from each axle scaled by one factor (height scale × boost), axle moved with the body
    let wc = null, rad = 0, k = 1;
    if (wheel) {
      const pts = [...o.groups.values()].flat().map(([i]) => v[i]);
      const mn = [0, 1, 2].map((a) => Math.min(...pts.map((q) => q[a]))), mx = [0, 1, 2].map((a) => Math.max(...pts.map((q) => q[a])));
      wc = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2]; rad = (mx[1] - mn[1]) / 2; k = sH * spec.wheel;
    }
    const mesh = doc.createMesh(o.name);
    for (const [mname, tris] of o.groups) {
      const pos = new Float32Array(tris.length * 3), nor = new Float32Array(tris.length * 3);
      tris.forEach(([vi, ni], j) => {
        let q;
        if (wheel) { const c = X(wc); const d = [v[vi][0] - wc[0], v[vi][1] - wc[1], v[vi][2] - wc[2]]; q = [c[0] + d[2] * sW, rad * k + d[1] * k, c[2] - d[0] * k]; }
        else q = X(v[vi]);
        pos.set(q, j * 3);
        const n = ni >= 0 ? vn[ni] : [0, 1, 0];
        // normals under the non-uniform scale: inverse-transpose (divide by each axis' scale), then renormalise
        const s = wheel ? [sW, k, k] : [sW, sH, sL];
        let nx = n[2] / s[0], ny = n[1] / s[1], nz = -n[0] / s[2]; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        nor.set([nx, ny, nz], j * 3);
      });
      // wheels: the boost lifts the axle so the tyre still touches the ground (y = 0)
      const prim = doc.createPrimitive().setMaterial(matFor(mname))
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buf))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(nor).setBuffer(buf));
      mesh.addPrimitive(prim);
    }
    scene.addChild(doc.createNode(o.name).setMesh(mesh));
  }
  doc.getRoot().setDefaultScene(scene);
  await io.write(path.join(OUT, `${key}.glb`), doc);
  const tris = objects.reduce((s, o) => s + [...o.groups.values()].reduce((a, t) => a + t.length / 3, 0), 0);
  console.log(`${key}: ${tris} tris, ${(spec.size[2] * 1.6).toFixed(1)} × ${(spec.size[0] * 1.6).toFixed(2)} × ${(spec.size[1] * 1.6).toFixed(2)} m in town, ${fs.statSync(path.join(OUT, `${key}.glb`)).size} bytes`);
}
