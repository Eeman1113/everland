import { readGlb, getAcc } from './glb.mjs';
const dir = 'public/assets/models/characters/';
const models = process.argv.slice(2);
for (const m of models) {
  const g = readGlb(dir + m + '.glb'); const out = [];
  for (const mesh of g.json.meshes) for (const pr of mesh.primitives) {
    const uv = getAcc(g, pr.attributes.TEXCOORD_0), j = getAcc(g, pr.attributes.JOINTS_0), w = getAcc(g, pr.attributes.WEIGHTS_0), pos = getAcc(g, pr.attributes.POSITION);
    const cells = {};
    for (let k = 0; k < uv.count; k++) {
      const u = uv.arr[k * 2], v = uv.arr[k * 2 + 1];
      const cx = Math.floor(u * 16), cy = Math.floor(v * 4);
      let bj = 0, bw = -1; for (let c = 0; c < 4; c++) if (w.arr[k * 4 + c] > bw) { bw = w.arr[k * 4 + c]; bj = j.arr[k * 4 + c]; }
      const key = `${cx},${cy}`; (cells[key] ||= { n: 0, joints: {}, ymin: 9, ymax: -9 }); const c = cells[key];
      c.n++; c.joints[bj] = (c.joints[bj] || 0) + 1; const y = pos.arr[k * 3 + 1]; c.ymin = Math.min(c.ymin, y); c.ymax = Math.max(c.ymax, y);
    }
    const skin = g.json.skins[g.json.nodes.find((n) => n.mesh === g.json.meshes.indexOf(mesh))?.skin ?? 0];
    const jn = (ji) => g.json.nodes[skin.joints[ji]]?.name;
    out.push(`  ${mesh.name}: ` + Object.entries(cells).map(([k, c]) => `[${k}] n${c.n} ${Object.entries(c.joints).map(([ji, n]) => jn(ji) + ':' + n).join('/')} y${c.ymin.toFixed(2)}..${c.ymax.toFixed(2)}`).join(' | '));
  }
  console.log(m + '\n' + out.join('\n'));
}
