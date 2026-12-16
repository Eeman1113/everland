import { NodeIO } from '@gltf-transform/core';
import { getBounds } from '@gltf-transform/functions';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import fs from 'fs'; import path from 'path';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const dir = process.argv[2]; const filter = process.argv[3] ? new RegExp(process.argv[3]) : null;
for (const f of fs.readdirSync(dir).filter(f=>f.endsWith('.glb') && (!filter||filter.test(f))).sort()) {
  const doc = await io.read(path.join(dir,f)); const root = doc.getRoot();
  const b = getBounds(root.listScenes()[0]); const s = b.max.map((v,i)=>(v-b.min[i]).toFixed(2));
  const anims = root.listAnimations().map(a=>a.getName());
  const tex = root.listTextures().map(t=>t.getURI()||t.getName()).join(',');
  const tris = root.listMeshes().reduce((n,m)=>n+m.listPrimitives().reduce((k,p)=>k+(p.getIndices()?.getCount()||0)/3,0),0);
  console.log(`${f.padEnd(40)} size ${s.join('x')} min[${b.min.map(v=>v.toFixed(2))}] tris ${tris} mats ${root.listMaterials().length} tex[${tex}] anims[${anims.join(',')}] skins ${root.listSkins().length}`);
}
