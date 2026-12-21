import * as THREE from 'three';

// Splits a big indexed static mesh (the island terrain, the ground layers, the ocean) into square tiles so frustum
// culling can skip what is off-screen. The tiles share the original vertex attributes (uploaded to the GPU once),
// only the index is split; each tile gets its own bounding volume. The first tile stays on the original Mesh object
// (so every reference to it — visibility, material, userData — keeps working) and the others become its children.
// Must run before the mesh is first rendered (the original full index is simply dropped, never uploaded).

/** Returns the number of tiles made (0 = left alone). `margin` pads the bounds for vertex-shader displacement. */
export function tileMesh(mesh, size = 96, margin = 0) {
  const geo = mesh.geometry;
  if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh || !geo?.index || geo.groups.length > 1 || geo.morphAttributes?.position) return 0;
  const pos = geo.attributes.position, idx = geo.index.array, buckets = new Map();
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    const k = (Math.floor(cx / size) + 512) * 1024 + (Math.floor(cz / size) + 512);
    let arr = buckets.get(k); if (!arr) buckets.set(k, (arr = [])); arr.push(a, b, c);
  }
  if (buckets.size < 2) return 0;
  const Ctor = idx.constructor, tiles = [], v = new THREE.Vector3();
  for (const arr of buckets.values()) {
    const g = new THREE.BufferGeometry();
    for (const name of Object.keys(geo.attributes)) g.setAttribute(name, geo.attributes[name]);
    g.setIndex(new THREE.BufferAttribute(new Ctor(arr), 1));
    const box = new THREE.Box3();
    for (let i = 0; i < arr.length; i++) box.expandByPoint(v.fromBufferAttribute(pos, arr[i]));
    box.expandByScalar(margin);
    g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    g.userData = geo.userData; g.name = geo.name;
    tiles.push(g);
  }
  mesh.geometry = tiles[0]; mesh.frustumCulled = true;
  for (let i = 1; i < tiles.length; i++) {
    const m = new THREE.Mesh(tiles[i], mesh.material);
    m.name = mesh.name; m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow; m.renderOrder = mesh.renderOrder;
    m.frustumCulled = true; m.matrixAutoUpdate = false; m.userData.tileOf = mesh;
    m.onBeforeRender = mesh.onBeforeRender; m.onAfterRender = mesh.onAfterRender;
    mesh.add(m);
  }
  return tiles.length;
}

/** Tiles every large indexed static mesh in the scene (≥ minTris triangles, spanning more than minSpan metres). */
export function tileLargeMeshes(root, { size = 96, minTris = 40000, minSpan = 250 } = {}) {
  const list = [];
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.geometry?.index || o.userData.tileOf || o.userData.staticBatch) return; // batch chunks are already tiled
    if (o.geometry.index.count / 3 < minTris) return;
    o.geometry.computeBoundingBox(); const b = o.geometry.boundingBox;
    if (Math.max(b.max.x - b.min.x, b.max.z - b.min.z) < minSpan) return;
    list.push(o);
  });
  const out = [];
  for (const o of list) {
    const shader = !!o.material?.isShaderMaterial; // the ocean's Gerstner swell moves vertices: pad its bounds
    const n = tileMesh(o, o.name === 'ocean' ? 150 : size, shader ? 2.5 : 0.5);
    if (n) out.push(`${o.name || o.parent?.name || '?'}:${n}`);
  }
  return out;
}
