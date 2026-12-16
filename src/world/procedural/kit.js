import * as THREE from 'three';
import { mat } from '../../renderer/materials.js';

// Shared low-level geometry helpers for procedural architecture. All functions add meshes to a parent
// Object3D using unit primitives scaled by the object transform (the StaticBatch bakes them later).
export const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
export const UNIT_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
export const UNIT_CYL6 = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
export const UNIT_SPH = new THREE.IcosahedronGeometry(0.5, 1);
export const UNIT_PLANE = new THREE.PlaneGeometry(1, 1);

export function box(parent, w, h, d, material, x = 0, y = 0, z = 0, ry = 0, { cast = true } = {}) {
  const m = new THREE.Mesh(UNIT_BOX, typeof material === 'string' ? mat(material) : material);
  m.scale.set(w, h, d); m.position.set(x, y + h / 2, z); m.rotation.y = ry; m.castShadow = cast;
  parent.add(m); return m;
}
export function cyl(parent, r, h, material, x = 0, y = 0, z = 0, { seg6 = false, rTop } = {}) {
  const g = rTop !== undefined ? new THREE.CylinderGeometry(rTop, r, 1, 12) : seg6 ? UNIT_CYL6 : UNIT_CYL;
  const m = new THREE.Mesh(g, typeof material === 'string' ? mat(material) : material);
  if (rTop !== undefined) m.scale.set(1, h, 1); else m.scale.set(r * 2, h, r * 2);
  m.position.set(x, y + h / 2, z); parent.add(m); return m;
}
export function sph(parent, r, material, x, y, z, sy = 1) {
  const m = new THREE.Mesh(UNIT_SPH, typeof material === 'string' ? mat(material) : material);
  m.scale.set(r * 2, r * 2 * sy, r * 2); m.position.set(x, y, z); parent.add(m); return m;
}
export function plane(parent, w, h, material, x, y, z, ry = 0, rx = 0) {
  const m = new THREE.Mesh(UNIT_PLANE, material);
  m.scale.set(w, h, 1); m.position.set(x, y, z); m.rotation.set(rx, ry, 0); m.castShadow = false; parent.add(m); return m;
}

/** Gable roof prism spanning width w (x), depth d (z), ridge along x. UVs in metres for tile textures. */
export function gableRoofGeo(w, d, h, over = 0.6) {
  const W = w / 2 + over, D = d / 2 + over;
  const p = [
    // south slope
    -W, 0, D, W, 0, D, W, h, 0, -W, 0, D, W, h, 0, -W, h, 0,
    // north slope
    W, 0, -D, -W, 0, -D, -W, h, 0, W, 0, -D, -W, h, 0, W, h, 0,
    // gable ends
    -W + over, 0, D - over, -W + over, h, 0, -W + over, 0, -D + over,
    W - over, 0, -D + over, W - over, h, 0, W - over, 0, D - over,
    // underside
    -W, 0, -D, W, 0, -D, W, 0, D, -W, 0, -D, W, 0, D, -W, 0, D,
  ];
  const slope = Math.hypot(D, h);
  const u = [0, 0, w, 0, w, slope, 0, 0, w, slope, 0, slope, 0, 0, w, 0, w, slope, 0, 0, w, slope, 0, slope,
    0, 0, d / 2, h, d, 0, 0, 0, d / 2, h, d, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1].map((v) => v / 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
  g.computeVertexNormals();
  return g;
}

/** Hip roof (pyramid-ish with ridge). */
export function hipRoofGeo(w, d, h, over = 0.6) {
  const W = w / 2 + over, D = d / 2 + over, r = Math.max(0, W - D) ;
  const p = [
    -W, 0, D, W, 0, D, r, h, 0, -W, 0, D, r, h, 0, -r, h, 0,
    W, 0, -D, -W, 0, -D, -r, h, 0, W, 0, -D, -r, h, 0, r, h, 0,
    -W, 0, -D, -W, 0, D, -r, h, 0,
    W, 0, D, W, 0, -D, r, h, 0,
    -W, 0, -D, W, 0, -D, W, 0, D, -W, 0, -D, W, 0, D, -W, 0, D,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  const uv = []; for (let i = 0; i < p.length; i += 3) uv.push((p[i] + p[i + 2] * 0.3) / 2, (p[i + 1] * 1.6 + Math.abs(p[i + 2])) / 2);
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

export function addGeo(parent, geo, material, x = 0, y = 0, z = 0, ry = 0) {
  const m = new THREE.Mesh(geo, typeof material === 'string' ? mat(material) : material);
  m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = true; parent.add(m); return m;
}

/** Simple seeded RNG for deterministic city generation. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  const f = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  f.range = (a, b) => a + (b - a) * f();
  f.pick = (arr) => arr[Math.floor(f() * arr.length)];
  f.int = (a, b) => Math.floor(a + (b - a + 1) * f());
  return f;
}
