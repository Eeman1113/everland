// Converts "Vespa" by Jasmine Roberts (CC-BY 3.0, https://poly.pizza/m/blGLclvvdEM — the GLB from that page's own
// download link, https://static.poly.pizza/b771a0df-3c43-42a9-b0dd-6e3d10a83b31.glb) into the resident's scooter
// (src/simulation/AgentManager.js, scooter riding): +z forward, origin on the ground under the middle of the
// footprint, baked in metres (no runtime scale) at the Kenney mini-character scale — seat ≈ 0.72 m, ≈ 1.6 m long (the chibi riders have big heads), so
// a CHAR_SCALE 2.3 citizen in the 'drive' pose sits on it with the feet on the floorboard.
// The model's flat materials are re-coloured into an Everland livery (pale sage body, dark seat & tyres, cream lamp).
//
//   node scripts/convert-scooter.mjs [.raw/polypizza/vespa-jasmine-roberts.glb]
import fs from 'fs';
import { NodeIO } from '@gltf-transform/core';
import { dedup, weld, prune, getBounds } from '@gltf-transform/functions';

const SRC = process.argv[2] || '.raw/polypizza/vespa-jasmine-roberts.glb';
const OUT = 'public/assets/models/vehicles/scooter.glb';
const LENGTH = 1.6; // metres, nose to tail
const hex = (h) => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((c) => Math.pow(c, 2.2)); }; // sRGB → linear
// source material → [name, colour, roughness, metalness, emissive?]
const LIVERY = {
  'Material.001': ['scooter-body', '#a9d1bb', 0.5, 0.05],
  'Material.002': ['scooter-seat-tyres', '#2b2a2e', 0.8, 0],
  'Material.003': ['scooter-details', '#3d4147', 0.6, 0.1],
  'Material.004': ['scooter-lamp', '#fff1c8', 0.35, 0, '#6a5a2a'],
  'Material.005': ['scooter-bars', '#b9bec4', 0.35, 0.5],
};

const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot(), scene = root.listScenes()[0];
const b = getBounds(scene); // source: +y up, nose at +z already
const s = LENGTH / (b.max[2] - b.min[2]), cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2, y0 = b.min[1];
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
  const a = p.getAttribute('POSITION'), arr = a.getArray().slice();
  for (let i = 0; i < arr.length; i += 3) { arr[i] = (arr[i] - cx) * s; arr[i + 1] = (arr[i + 1] - y0) * s; arr[i + 2] = (arr[i + 2] - cz) * s; }
  a.setArray(arr); // uniform scale: normals unchanged
}
for (const n of root.listNodes()) { n.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]); n.setName('scooter'); }
for (const m of root.listMaterials()) {
  const L = LIVERY[m.getName()]; if (!L) continue;
  m.setName(L[0]).setBaseColorFactor([...hex(L[1]), 1]).setRoughnessFactor(L[2]).setMetallicFactor(L[3]);
  if (L[4]) m.setEmissiveFactor(hex(L[4]));
}
await doc.transform(weld(), dedup(), prune());
await io.write(OUT, doc);
const nb = getBounds(doc.getRoot().listScenes()[0]);
const tris = root.listMeshes().reduce((n, me) => n + me.listPrimitives().reduce((k, p) => k + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0), 0);
console.log(`scooter: ${tris} tris, ${nb.max.map((v, i) => (v - nb.min[i]).toFixed(2)).join(' × ')} m (w × h × l), seat ≈ ${((0.92 - y0) * s).toFixed(2)} m, ${fs.statSync(OUT).size} bytes`);
