import { readPng } from './png.mjs';
import { readGlb, getAcc } from './glb.mjs';
const img = readPng('public/assets/models/characters/Textures/colormap.png');
const avg = (cx, cy) => { let r = 0, g = 0, b = 0, n = 0; for (let y = cy * 128; y < cy * 128 + 128; y++) for (let x = cx * 32; x < cx * 32 + 32; x++) { const i = (y * 512 + x) * 4; r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++; } return '#' + [r, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join(''); };
const dir = 'public/assets/models/characters/';
for (const m of process.argv.slice(2)) {
  const g = readGlb(dir + m + '.glb'); const lines = [];
  for (const mesh of g.json.meshes) for (const pr of mesh.primitives) {
    const uv = getAcc(g, pr.attributes.TEXCOORD_0), j = getAcc(g, pr.attributes.JOINTS_0), w = getAcc(g, pr.attributes.WEIGHTS_0);
    const skin = g.json.skins[g.json.nodes.find((n) => n.mesh === g.json.meshes.indexOf(mesh)).skin], cells = {};
    for (let k = 0; k < uv.count; k++) {
      const key = `${Math.floor(uv.arr[k * 2] * 16)},${Math.floor(uv.arr[k * 2 + 1] * 4)}`;
      let bj = 0, bw = -1; for (let c = 0; c < 4; c++) if (w.arr[k * 4 + c] > bw) { bw = w.arr[k * 4 + c]; bj = j.arr[k * 4 + c]; }
      const jn = g.json.nodes[skin.joints[bj]].name.replace(/-(left|right)/, '');
      (cells[key] ||= {}); cells[key][jn] = (cells[key][jn] || 0) + 1;
    }
    lines.push(`  ${mesh.name.padEnd(9)} ` + Object.entries(cells).map(([k, c]) => `${k}=${avg(...k.split(',').map(Number))}(${Object.entries(c).map(([a, n]) => a + n).join('+')})`).join('  '));
  }
  console.log(m); console.log(lines.join('\n'));
}
