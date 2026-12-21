import { readGlb, getAcc } from './glb.mjs';
const dir = 'public/assets/models/characters/';
for (const m of process.argv.slice(2)) {
  const g = readGlb(dir + m + '.glb');
  const mi = g.json.meshes.findIndex((x) => x.name === 'head-mesh'), pr = g.json.meshes[mi].primitives[0];
  const pos = getAcc(g, pr.attributes.POSITION), uv = getAcc(g, pr.attributes.TEXCOORD_0), b = {};
  for (let k = 0; k < pos.count; k++) {
    const key = `${Math.floor(uv.arr[k * 2] * 16)},${Math.floor(uv.arr[k * 2 + 1] * 4)}`;
    const x = pos.arr[k * 3], y = pos.arr[k * 3 + 1], z = pos.arr[k * 3 + 2];
    const o = (b[key] ||= { x0: 9, x1: -9, y0: 9, y1: -9, z0: 9, z1: -9 });
    o.x0 = Math.min(o.x0, x); o.x1 = Math.max(o.x1, x); o.y0 = Math.min(o.y0, y); o.y1 = Math.max(o.y1, y); o.z0 = Math.min(o.z0, z); o.z1 = Math.max(o.z1, z);
  }
  const node = g.json.nodes.find((n) => n.mesh === mi);
  console.log(m, 'attrs', Object.keys(pr.attributes).join(','), 'node T', JSON.stringify(node.translation || null));
  for (const [k, o] of Object.entries(b)) console.log('  ', k, `x ${o.x0.toFixed(3)}..${o.x1.toFixed(3)} y ${o.y0.toFixed(3)}..${o.y1.toFixed(3)} z ${o.z0.toFixed(3)}..${o.z1.toFixed(3)}`);
}
