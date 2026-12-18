// =====================================================================================================
// build.mjs — the friends of everland: custom characters built from the Kenney mini-character rigs.
//
//   node scripts/friends/build.mjs        → public/assets/models/characters/friends/<slug>.glb + friends.json
//
// Each friend = the body of one base model + the head (hairstyle) of another (they share one skeleton, so every
// animation still works), with each part recoloured to match their photo, plus accessories as real geometry
// (glasses, a beard, a tote bag). Recolouring moves a part's UVs into a free cell of a private copy of the
// palette texture, painted with the friend's colour but keeping Kenney's shading gradient (each pixel keeps its
// ratio to the source cell's mean). The result is one self-contained GLB per friend (texture embedded).
// =====================================================================================================
import fs from 'node:fs';
import path from 'node:path';
import { readGlb, writeGlb, getAcc } from './glb.mjs';
import { readPng, encodePng } from './png.mjs';
import { FRIENDS } from './friends.mjs';

const DIR = 'public/assets/models/characters/';
const OUT = DIR + 'friends/';
const PALETTE = readPng(DIR + 'Textures/colormap.png');
// cells nothing in the kit uses (black in colormap.png): row 0 entirely, row 1 from column 10
const FREE = [...Array.from({ length: 16 }, (_, x) => [x, 0]), ...Array.from({ length: 6 }, (_, k) => [10 + k, 1])];

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const cellOf = (u, v) => [Math.min(15, Math.floor(u * 16)), Math.min(3, Math.floor(v * 4))];
const boneGroup = (name) => name.replace(/-(left|right)$/, '');

function primData(g, meshName) {
  const mi = g.json.meshes.findIndex((m) => m.name === meshName), pr = g.json.meshes[mi].primitives[0];
  const skin = g.json.skins[g.json.nodes.find((n) => n.mesh === mi).skin];
  const A = (k) => getAcc(g, pr.attributes[k]);
  const d = { POSITION: A('POSITION'), NORMAL: A('NORMAL'), TANGENT: A('TANGENT'), TEXCOORD_0: A('TEXCOORD_0'), JOINTS_0: A('JOINTS_0'), WEIGHTS_0: A('WEIGHTS_0'), idx: getAcc(g, pr.indices) };
  const jointNames = skin.joints.map((j) => g.json.nodes[j].name);
  const out = { pos: [...d.POSITION.arr], nor: [...d.NORMAL.arr], tan: [...d.TANGENT.arr], uv: [...d.TEXCOORD_0.arr], jnt: [...d.JOINTS_0.arr], wgt: [...d.WEIGHTS_0.arr], idx: [...d.idx.arr],
    jointNames, jointType: d.JOINTS_0.acc.componentType };
  out.count = d.POSITION.count;
  return out;
}
const vBone = (p, k) => { let bj = 0, bw = -1; for (let c = 0; c < 4; c++) if (p.wgt[k * 4 + c] > bw) { bw = p.wgt[k * 4 + c]; bj = p.jnt[k * 4 + c]; } return boneGroup(p.jointNames[bj]); };

/** Copy the triangles whose vertices all sample one of `cells` from primitive `src` into `dst` (re-skinned to `joint`). */
function transplant(dst, src, cells, joint, tagCell) {
  const want = new Set(cells), map = new Map(), ji = dst.jointNames.indexOf(joint);
  const inCell = (k) => want.has(cellOf(src.uv[k * 2], src.uv[k * 2 + 1]).join(','));
  for (let t = 0; t < src.idx.length; t += 3) {
    const tri = [src.idx[t], src.idx[t + 1], src.idx[t + 2]]; if (!tri.every(inCell)) continue;
    for (const k of tri) {
      if (!map.has(k)) {
        map.set(k, dst.count++);
        dst.pos.push(src.pos[k * 3], src.pos[k * 3 + 1], src.pos[k * 3 + 2]); dst.nor.push(src.nor[k * 3], src.nor[k * 3 + 1], src.nor[k * 3 + 2]);
        dst.tan.push(src.tan[k * 4], src.tan[k * 4 + 1], src.tan[k * 4 + 2], src.tan[k * 4 + 3]); dst.uv.push(src.uv[k * 2], src.uv[k * 2 + 1]);
        dst.jnt.push(ji, 0, 0, 0); dst.wgt.push(1, 0, 0, 0);
        if (tagCell) (dst.tags ||= new Map()).set(dst.count - 1, tagCell(cellOf(src.uv[k * 2], src.uv[k * 2 + 1]).join(',')));
      }
      dst.idx.push(map.get(k));
    }
  }
}

/** An axis-aligned box skinned to `joint`, sampling the middle of palette cell `cell` (tagged with a role). */
function addBox(dst, [cx, cy, cz], [sx, sy, sz], joint, role, cell = '15,3') {
  const ji = dst.jointNames.indexOf(joint), [ux, uy] = cell.split(',').map(Number);
  const u = (ux + 0.5) / 16, v = (uy + 0.5) / 4;
  const faces = [[[1, 0, 0], [0, 0, -1]], [[-1, 0, 0], [0, 0, 1]], [[0, 1, 0], [1, 0, 0]], [[0, -1, 0], [1, 0, 0]], [[0, 0, 1], [1, 0, 0]], [[0, 0, -1], [-1, 0, 0]]];
  for (const [n, t] of faces) {
    const axis = n.findIndex((x) => x !== 0), s = n[axis];
    const [a1, a2] = [0, 1, 2].filter((i) => i !== axis);
    const base = dst.count;
    for (const [p, q] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const c = [cx, cy, cz], h = [sx / 2, sy / 2, sz / 2], P = [...c];
      P[axis] += s * h[axis]; P[a1] += p * h[a1]; P[a2] += q * h[a2];
      dst.pos.push(...P); dst.nor.push(...n); dst.tan.push(...t, 1); dst.uv.push(u, v); dst.jnt.push(ji, 0, 0, 0); dst.wgt.push(1, 0, 0, 0);
      (dst.tags ||= new Map()).set(dst.count, `${role}|${cell}`); dst.count++;
    }
    const ccw = s * (axis === 1 ? -1 : 1) > 0; // (e_a1 × e_a2) · n > 0 → the quad's order is counter-clockwise seen from outside
    if (ccw) dst.idx.push(base, base + 1, base + 2, base, base + 2, base + 3); else dst.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
}

/** Rim-only glasses: two open frames (see-through lenses: no glass, just the rim), a bridge, hinges and arms back
 *  to the ears. Kenney's own solid-disc glasses (head cells 5,3 + 15,3) are removed first.
 *  g = { t: rim thickness, d: rim depth, w/h: lens size } (metres, bind pose; the face is the z = 0.16 plane). */
function addGlasses(H, g) {
  const drop = new Set(['5,3', '15,3']), keep = [];
  for (let t = 0; t < H.idx.length; t += 3) {
    const tri = [H.idx[t], H.idx[t + 1], H.idx[t + 2]];
    if (!tri.every((k) => drop.has(cellOf(H.uv[k * 2], H.uv[k * 2 + 1]).join(',')))) keep.push(...tri);
  }
  H.idx = keep;
  const t = g.t ?? 0.008, d = g.d ?? 0.006, w = g.w ?? 0.098, h = g.h ?? 0.084, z = 0.17, cy = 0.482, gap = 0.024;
  const box = (at, size) => addBox(H, at, size, 'head', 'rim', '15,3');
  for (const sgn of [1, -1]) {
    const cx = sgn * (gap / 2 + w / 2);
    box([cx, cy + h / 2 - t / 2, z], [w, t, d]);                     // top
    box([cx, cy - h / 2 + t / 2, z], [w, t, d]);                     // bottom
    box([cx + w / 2 - t / 2, cy, z], [t, h - 2 * t, d]);             // outer / inner sides
    box([cx - w / 2 + t / 2, cy, z], [t, h - 2 * t, d]);
    const ox = sgn * (gap / 2 + w), side = sgn * 0.176;               // hinge out to the side of the head, then the arm
    box([(ox + side) / 2, cy + h / 2 - t * 1.2, z], [Math.abs(side - ox) + t, t, d]);
    box([side, cy + h / 2 - t * 1.2, 0.072], [t * 0.9, t, 0.2]);
  }
  box([0, cy + h * 0.18, z], [gap + t, t * 0.9, d * 0.9]);            // bridge
}

function build(f) {
  const body = readGlb(DIR + f.body + '.glb'), head = readGlb(DIR + f.head + '.glb');
  const B = primData(body, 'body-mesh'), H = primData(head, 'head-mesh');
  if (f.glasses) addGlasses(H, f.glasses);
  for (const b of f.boxes || []) addBox(b.mesh === 'head' ? H : B, b.at, b.size, b.joint, b.role, b.cell);
  // recolour: (mesh, source cell, bone group) → role → a free cell painted with the role's colour
  const tex = { w: 512, h: 512, data: Buffer.from(PALETTE.data) }, alloc = new Map(); let free = 0;
  const cellFor = (role, src) => {
    const key = `${role}|${src}`; if (alloc.has(key)) return alloc.get(key);
    if (free >= FREE.length) throw new Error(`${f.name}: out of free palette cells`);
    const spec = f.colors[role]; if (!spec) throw new Error(`${f.name}: no colour for ${role}`);
    // 'check:#base:#line:period' paints a fine woven check (grid lines every `period` px), else a flat colour
    const [kind, ca, cb, per] = spec.startsWith('check:') ? spec.split(':') : ['flat', spec];
    const col = hex(ca), line = cb ? hex(cb) : col, P = +per || 6;
    if (!col.every(Number.isFinite) || !line.every(Number.isFinite)) throw new Error(`${f.name}: bad colour for ${role}: ${spec}`);
    const dst = FREE[free++], [sx, sy] = src.split(',').map(Number);
    const at = (x, y) => (kind === 'check' && (x % P < 2 || y % P < 2) ? line : col);
    let m = [0, 0, 0], n = 0;
    for (let y = 0; y < 128; y++) for (let x = 0; x < 32; x++) { const i = ((sy * 128 + y) * 512 + sx * 32 + x) * 4; for (let c = 0; c < 3; c++) m[c] += PALETTE.data[i + c]; n++; }
    m = m.map((v) => Math.max(1, v / n));
    const lum = (m[0] + m[1] + m[2]) / 3;
    for (let y = 0; y < 128; y++) for (let x = 0; x < 32; x++) {
      const si = ((sy * 128 + y) * 512 + sx * 32 + x) * 4, di = ((dst[1] * 128 + y) * 512 + dst[0] * 32 + x) * 4;
      const k = (PALETTE.data[si] + PALETTE.data[si + 1] + PALETTE.data[si + 2]) / 3 / lum; // the source cell's shading
      const cc = at(x, y); for (let c = 0; c < 3; c++) tex.data[di + c] = Math.max(0, Math.min(255, Math.round(cc[c] * k)));
      tex.data[di + 3] = 255;
    }
    alloc.set(key, dst); return dst;
  };
  const used = new Set();
  for (const [P, meshKey] of [[B, 'body'], [H, 'head']]) {
    for (let k = 0; k < P.count; k++) {
      const u = P.uv[k * 2], v = P.uv[k * 2 + 1], [cx, cy] = cellOf(u, v), src = `${cx},${cy}`;
      const tag = P.tags?.get(k);
      let role;
      if (tag) role = tag.split('|')[0];
      else { const r = f.parts[meshKey] || {}; role = r[`${src}@${vBone(P, k)}`] ?? r[src]; }
      if (!role) continue;
      used.add(role);
      const [dx, dy] = cellFor(role, src);
      P.uv[k * 2] = (dx + (u * 16 - cx)) / 16; P.uv[k * 2 + 1] = (dy + (v * 4 - cy)) / 4;
    }
  }
  for (const role of Object.keys(f.colors)) if (!used.has(role)) console.warn(`  ! ${f.name}: colour "${role}" is not used by any part`);
  // write: append the new primitives + the texture to the body GLB's buffer
  const json = JSON.parse(JSON.stringify(body.json)); let bin = body.bin;
  const views = json.bufferViews, accs = json.accessors;
  const push = (buf, target) => { const pad = (4 - (bin.length % 4)) % 4; if (pad) bin = Buffer.concat([bin, Buffer.alloc(pad)]); views.push({ buffer: 0, byteOffset: bin.length, byteLength: buf.length, ...(target ? { target } : {}) }); bin = Buffer.concat([bin, buf]); return views.length - 1; };
  const f32 = (a) => Buffer.from(new Float32Array(a).buffer), u16 = (a) => Buffer.from(new Uint16Array(a).buffer), u8 = (a) => Buffer.from(new Uint8Array(a));
  const acc = (view, type, componentType, count, extra = {}) => { accs.push({ bufferView: view, componentType, count, type, ...extra }); return accs.length - 1; };
  const writePrim = (P, meshName) => {
    const mi = json.meshes.findIndex((m) => m.name === meshName), pr = json.meshes[mi].primitives[0];
    const mn = [0, 1, 2].map((c) => Math.min(...P.pos.filter((_, i) => i % 3 === c))), mx = [0, 1, 2].map((c) => Math.max(...P.pos.filter((_, i) => i % 3 === c)));
    pr.attributes = {
      POSITION: acc(push(f32(P.pos), 34962), 'VEC3', 5126, P.count, { min: mn, max: mx }),
      NORMAL: acc(push(f32(P.nor), 34962), 'VEC3', 5126, P.count),
      TANGENT: acc(push(f32(P.tan), 34962), 'VEC4', 5126, P.count),
      TEXCOORD_0: acc(push(f32(P.uv), 34962), 'VEC2', 5126, P.count),
      JOINTS_0: P.jointType === 5121 ? acc(push(u8(P.jnt), 34962), 'VEC4', 5121, P.count) : acc(push(u16(P.jnt), 34962), 'VEC4', 5123, P.count),
      WEIGHTS_0: acc(push(f32(P.wgt), 34962), 'VEC4', 5126, P.count),
    };
    pr.indices = acc(push(P.count > 65535 ? Buffer.from(new Uint32Array(P.idx).buffer) : u16(P.idx), 34963), 'SCALAR', P.count > 65535 ? 5125 : 5123, P.idx.length);
  };
  writePrim(B, 'body-mesh'); writePrim(H, 'head-mesh');
  const png = encodePng(tex);
  json.images = [{ name: `friend-${f.slug}`, mimeType: 'image/png', bufferView: push(png) }];
  json.buffers = [{ byteLength: bin.length }];
  json.asset = { ...json.asset, extras: { friend: f.name, built: 'scripts/friends/build.mjs', from: [f.body, f.head] } };
  fs.mkdirSync(OUT, { recursive: true });
  writeGlb(OUT + f.slug + '.glb', json, bin);
  fs.writeFileSync(OUT + f.slug + '.png', png); // the palette, for inspection
  return { name: f.name, slug: f.slug, file: f.slug + '.glb', gender: f.gender, size: f.size ?? 1, base: `${f.body} + ${f.head}`, occupation: f.occupation || null, about: f.about || null };
}

const manifest = [];
for (const f of FRIENDS) { manifest.push(build(f)); console.log(`✓ ${f.name.padEnd(18)} ${f.body} body + ${f.head} head${f.glasses ? ' + glasses' : ''}${f.boxes?.length ? ` + ${f.boxes.length} pieces` : ''}`); }
fs.writeFileSync(OUT + 'friends.json', JSON.stringify(manifest, null, 2));
console.log(`→ ${path.resolve(OUT)}`);
