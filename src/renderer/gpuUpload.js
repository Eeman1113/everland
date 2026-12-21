import * as THREE from 'three';

// Uploads static geometry straight into WebGL buffers and swaps its attributes for THREE.GLBufferAttribute, so the
// JS typed arrays can be collected right away (while they are still young — the old "drop the array when three
// first draws it" approach left ~100 MB of old-generation garbage, and off-screen chunks kept their copies). Used
// for the merged static batches and the ground layers: nothing reads those on the CPU after boot (bounds are
// precomputed here; no ray casts). Attributes shared between geometries (terrain tiles) are uploaded once.
const typeOf = (gl, a) =>
  a instanceof Float32Array ? gl.FLOAT : a instanceof Uint16Array ? gl.UNSIGNED_SHORT : a instanceof Uint32Array ? gl.UNSIGNED_INT
    : a instanceof Uint8Array ? gl.UNSIGNED_BYTE : a instanceof Int16Array ? gl.SHORT : a instanceof Int32Array ? gl.INT : a instanceof Int8Array ? gl.BYTE : 0;

/** ?bhash (verification runs): keep every CPU copy so geometry can be hashed after boot. */
export const KEEP_CPU = typeof location !== 'undefined' && /[?&]bhash\b/.test(location.search);

export class GPUUploader {
  constructor(renderer) {
    this.renderer = renderer; this.gl = renderer.getContext(); this.done = new WeakMap(); this.bytes = 0; this.open = false;
  }
  /** Can this geometry go GPU-only? (plain, non-interleaved attributes with a known array type) */
  static eligible(g) {
    const list = Object.values(g.attributes); if (g.index) list.push(g.index);
    return !Object.keys(g.morphAttributes).length && list.every((a) => a.isGLBufferAttribute || (a.isBufferAttribute && !a.isInterleavedBufferAttribute && a.array && a.array.length));
  }
  convert(a, target) {
    if (a.isGLBufferAttribute) return a;
    let g = this.done.get(a); if (g) return g;
    const gl = this.gl, arr = a.array, type = typeOf(gl, arr); if (!type) return a;
    if (!this.open) { gl.bindVertexArray(null); this.open = true; } // never touch a VAO three has bound (index bindings are VAO state)
    const buf = gl.createBuffer(); gl.bindBuffer(target, buf); gl.bufferData(target, arr, gl.STATIC_DRAW);
    g = new THREE.GLBufferAttribute(buf, type, a.itemSize, arr.BYTES_PER_ELEMENT, a.count, a.normalized);
    g.name = a.name; this.bytes += arr.byteLength; this.done.set(a, g);
    return g;
  }
  /** Moves a geometry's buffers to the GPU. Returns false (and leaves it alone) when it can't. */
  upload(geo) {
    if (KEEP_CPU || !GPUUploader.eligible(geo)) return false;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    if (!geo.boundingBox) geo.computeBoundingBox();
    const gl = this.gl;
    for (const k of Object.keys(geo.attributes)) geo.setAttribute(k, this.convert(geo.attributes[k], gl.ARRAY_BUFFER));
    if (geo.index) geo.setIndex(this.convert(geo.index, gl.ELEMENT_ARRAY_BUFFER));
    return true;
  }
  /** Restore three's view of the GL state after a run of uploads. */
  finish() {
    if (!this.open) return;
    const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, null); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.renderer.resetState(); this.open = false;
  }
}
