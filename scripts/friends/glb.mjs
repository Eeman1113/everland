// Minimal GLB reader/writer + accessor helpers (no deps) for building the friends' characters.
import fs from 'node:fs';
export function readGlb(file) {
  const b = fs.readFileSync(file);
  const jl = b.readUInt32LE(12), json = JSON.parse(b.slice(20, 20 + jl).toString());
  const bo = 20 + jl, bl = b.readUInt32LE(bo), bin = Buffer.from(b.slice(bo + 8, bo + 8 + bl));
  return { json, bin };
}
export function writeGlb(file, json, bin) {
  const pad = (buf, c) => { const n = (4 - (buf.length % 4)) % 4; return n ? Buffer.concat([buf, Buffer.alloc(n, c)]) : buf; };
  const jb = pad(Buffer.from(JSON.stringify(json)), 0x20), bb = pad(bin, 0);
  const h = Buffer.alloc(12); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + jb.length + 8 + bb.length, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(jb.length, 0); c1.writeUInt32LE(0x4e4f534a, 4);
  const c2 = Buffer.alloc(8); c2.writeUInt32LE(bb.length, 0); c2.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([h, c1, jb, c2, bb]));
}
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const CT = { 5126: [Float32Array, 4], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5121: [Uint8Array, 1] };
/** Read an accessor into a typed array copy (+ meta). */
export function getAcc(g, i) {
  const a = g.json.accessors[i], bv = g.json.bufferViews[a.bufferView], n = NC[a.type], [T, sz] = CT[a.componentType];
  const off = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || n * sz, out = new T(a.count * n);
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) {
    const p = off + k * stride + c * sz;
    out[k * n + c] = T === Float32Array ? g.bin.readFloatLE(p) : T === Uint16Array ? g.bin.readUInt16LE(p) : T === Uint32Array ? g.bin.readUInt32LE(p) : g.bin.readUInt8(p);
  }
  return { arr: out, n, count: a.count, acc: a };
}
