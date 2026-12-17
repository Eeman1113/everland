// =====================================================================================================
// SeaLife.js — what lives around the island.
//   fish schools      instanced bind-pose Quaternius fish, tail wiggle in the vertex shader, boid-ish
//                     loops around the reefs (only on-screen schools are packed into the draw)
//   jellyfish         instanced, drifting & pulsing in the shallows, a soft glow at night
//   sea turtles, manta ray (skinned), dolphins (skinned pod that arcs out of the water now and then)
//   crabs             scuttling sideways on the wet sand of the headland & quiet beaches
//   seagulls          gliding loops over the beaches, landing on the jetties and the sand
//   whale             every few game hours somewhere offshore near the camera: surfaces, spouts, then a
//                     breach or a fluke-up dive (+ splash rings, spray, a subtle toast)
// Everything below SEA_LEVEL uses OceanKit.underwater() shading, so it reads as seen through the water.
// =====================================================================================================
import * as THREE from 'three';
import { SEA_LEVEL, waterDepth, coastDistance, shorePoint, coastFrame, ISLAND_EXTENT } from './Coast.js';
import { terrainHeight } from './Ground.js';
import { waveY, FxPool, underwater } from './OceanKit.js';
import { frameAt } from './Beach.js';
import { G } from '../renderer/shaderPatch.js';

const TAU = Math.PI * 2;
const near = (x, z, ctx, k = 1) => Math.abs(x - ctx.focus.x) + Math.abs(z - ctx.focus.z) < ctx.radius * k;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

/** Tail wiggle for bind-pose fish (body along Z, head at +Z when head = 1). */
function fishMaterial(src, { head = 1, len = 1, amp = 0.09, freq = 7, tint = null } = {}) {
  const m = new THREE.MeshStandardMaterial({ map: src.map || null, color: tint ? new THREE.Color(tint) : src.color ? src.color.clone() : new THREE.Color(1, 1, 1), roughness: 0.45, metalness: 0.05 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = G.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        { float u = clamp((${(head * len * 0.5).toFixed(3)} - transformed.z * ${head.toFixed(1)}) / ${len.toFixed(3)}, 0.0, 1.0); // 0 head → 1 tail
          float id = float(gl_InstanceID);
          float ph = uTime * ${freq.toFixed(1)} * (0.85 + fract(id * 0.37) * 0.3) + id * 1.7 - u * 4.2;
          transformed.x += sin(ph) * ${(amp * len).toFixed(3)} * u * u + sin(ph - 1.2) * ${(amp * len * 0.25).toFixed(3)}; }`);
  };
  m.customProgramCacheKey = () => `fish${head}${len}${amp}${freq}`;
  return underwater(m, { minAlpha: 0.78, k: 0.8 });
}

class Schools {
  constructor(sea, reefs) {
    this.species = [];
    const SP = [
      { key: 'marine/fish_silver', head: 1, scale: 2.6, n: 18, school: 'big', tint: '#4d6f8c' },
      { key: 'marine/fish_blue_tang', head: 1, scale: 3.2, n: 7 },
      { key: 'marine/fish_yellow_tang', head: 1, scale: 3.2, n: 7 },
      { key: 'marine/fish_clownfish', head: 1, scale: 3.6, n: 5 },
      { key: 'marine/fish_butterfly', head: 1, scale: 3.2, n: 6 },
    ];
    this.schools = [];
    let si = 0;
    for (const sp of SP) {
      const t = sea.kit.part(sp.key, { scale: sp.scale, seat: 'centre', uw: true }); if (!t) continue;
      const len = t.size.z, mats = t.parts.map((p) => fishMaterial(p.material, { head: sp.head, len, amp: sp.school === 'big' ? 0.06 : 0.1, tint: sp.tint }));
      const list = [];
      for (const reef of reefs) {
        if (sp.school !== 'big' && Math.random() < 0.15) continue;
        const ang = Math.random() * TAU, rr = reef.r * (sp.school === 'big' ? 1.3 : 0.55);
        const sc = { reef, sp, n: sp.n, cx: reef.x, cz: reef.z, rx: rr * (0.8 + Math.random() * 0.4), rz: rr * (0.6 + Math.random() * 0.3), w: (sp.school === 'big' ? 0.09 : 0.05) * (Math.random() < 0.5 ? 1 : -1), ph: ang, fish: [], id: si++ };
        for (let i = 0; i < sc.n; i++) sc.fish.push({ ox: (Math.random() - 0.5) * 2.6, oy: (Math.random() - 0.5) * 0.5, oz: (Math.random() - 0.5) * 2.6, ph: Math.random() * TAU, yaw: 0, x: reef.x, y: SEA_LEVEL - 1, z: reef.z });
        list.push(sc); this.schools.push(sc);
      }
      const total = list.reduce((s, q) => s + q.n, 0); if (!total) continue;
      const meshes = t.parts.map((p, i) => { const im = new THREE.InstancedMesh(p.geometry, mats[i], total); im.frustumCulled = false; im.renderOrder = 3; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.count = 0; sea.scene.add(im); return im; });
      this.species.push({ sp, list, meshes });
    }
  }
  update(dt, t, ctx) {
    for (const { list, meshes } of this.species) {
      let w = 0;
      for (const sc of list) {
        if (!near(sc.cx, sc.cz, ctx, 1.1)) continue;
        sc.ph += sc.w * dt;
        // the school's centre wanders around the reef on a lissajous loop; fish keep loose formation and turn with it
        const cx = sc.cx + Math.cos(sc.ph) * sc.rx, cz = sc.cz + Math.sin(sc.ph * 1.3) * sc.rz;
        for (const f of sc.fish) {
          const wob = Math.sin(t * 0.7 + f.ph) * 0.6, tx = cx + f.ox + wob, tz = cz + f.oz + Math.cos(t * 0.6 + f.ph) * 0.6;
          const bed = terrainHeight(tx, tz), top = SEA_LEVEL - 0.35;
          const ty = Math.min(top, Math.max(bed + 0.45, SEA_LEVEL - 0.55 - Math.max(0, (SEA_LEVEL - bed) * 0.12) + f.oy * 0.6 + Math.sin(t * 0.9 + f.ph) * 0.12));
          const k = Math.min(1, dt * 2.2), dx = tx - f.x, dz = tz - f.z;
          f.x += dx * k; f.z += dz * k; f.y += (ty - f.y) * k;
          if (dx * dx + dz * dz > 1e-4) f.yaw += Math.atan2(Math.sin(Math.atan2(dx, dz) - f.yaw), Math.cos(Math.atan2(dx, dz) - f.yaw)) * Math.min(1, dt * 4);
          _e.set(-Math.atan2(ty - f.y, 1) * 0.5, f.yaw, 0, 'YXZ');
          _m.compose(_v.set(f.x, f.y, f.z), _q.setFromEuler(_e), _s.set(1, 1, 1));
          for (const im of meshes) im.setMatrixAt(w, _m);
          w++;
        }
      }
      for (const im of meshes) { im.count = w; im.visible = w > 0; if (w) im.instanceMatrix.needsUpdate = true; }
    }
  }
}

class Jellies {
  constructor(sea, reefs) {
    const t = sea.kit.part('marine/jellyfish_orange', { scale: 1.6, seat: 'centre', uw: true }); this.items = [];
    if (!t) return;
    this.mats = t.parts.map((p) => { const m = new THREE.MeshStandardMaterial({ map: p.material.map, color: '#ffffff', roughness: 0.3, emissive: '#ff9fd0', emissiveMap: p.material.map, emissiveIntensity: 0.05 }); return underwater(m, { minAlpha: 0.42, k: 0.75 }); });
    // blooms: over two reefs and in the east shallows
    const spots = [...reefs.slice(0, 3).map((r) => [r.x, r.z, r.f]), (() => { const f = frameAt(0.41), p = { x: f.x + f.nx * 30, z: f.z + f.nz * 30 }; return [p.x, p.z, f]; })()];
    const cols = ['#ffffff', '#ffb0d8', '#b8d8ff', '#ffd9a8'];
    for (const [x, z, f] of spots) {
      for (let i = 0; i < 10; i++) {
        const a = Math.random() * TAU, rr = 6 + Math.random() * 16, px = x + Math.cos(a) * rr + f.nx * 8, pz = z + Math.sin(a) * rr + f.nz * 8;
        if (waterDepth(px, pz) < 1.4) continue;
        this.items.push({ x: px, z: pz, y0: 0, ph: Math.random() * TAU, sp: 0.9 + Math.random() * 0.5, dx: (Math.random() - 0.5) * 0.25, dz: (Math.random() - 0.5) * 0.25, col: cols[i % 4], home: [px, pz], s: 0.8 + Math.random() * 0.5 });
      }
    }
    this.meshes = t.parts.map((p, i) => { const im = new THREE.InstancedMesh(p.geometry, this.mats[i], this.items.length); im.frustumCulled = false; im.renderOrder = 3; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); sea.scene.add(im); return im; });
    const c = new THREE.Color(); this.items.forEach((j, i) => { for (const im of this.meshes) im.setColorAt(i, c.set(j.col)); });
    for (const im of this.meshes) if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }
  update(dt, t, ctx) {
    if (!this.items.length) return;
    for (const m of this.mats) m.emissiveIntensity = 0.05 + ctx.night * 1.4;
    let any = false;
    this.items.forEach((j, i) => {
      const vis = near(j.x, j.z, ctx, 1.1); any ||= vis;
      if (!vis) { if (j.shown) { _m.makeScale(0, 0, 0); for (const im of this.meshes) im.setMatrixAt(i, _m); j.shown = false; } return; }
      j.shown = true;
      // drift with a slow current, tethered to the bloom
      j.x += (j.dx + (j.home[0] - j.x) * 0.004) * dt; j.z += (j.dz + (j.home[1] - j.z) * 0.004) * dt;
      const bed = terrainHeight(j.x, j.z), p = (t * j.sp + j.ph) % TAU, pulse = Math.max(0, Math.sin(p));
      const y = Math.max(bed + 0.5, SEA_LEVEL - 0.55 - (SEA_LEVEL - bed) * 0.35 + Math.sin(t * 0.21 + j.ph) * 0.25) + pulse * 0.05;
      _e.set(Math.sin(t * 0.4 + j.ph) * 0.15, j.ph, Math.cos(t * 0.33 + j.ph) * 0.15);
      _m.compose(_v.set(j.x, y, j.z), _q.setFromEuler(_e), _s.set(j.s * (1 - pulse * 0.14), j.s * (1 + pulse * 0.16), j.s * (1 - pulse * 0.14)));
      for (const im of this.meshes) im.setMatrixAt(i, _m);
    });
    for (const im of this.meshes) { im.visible = any; if (any) im.instanceMatrix.needsUpdate = true; }
  }
}

class Turtles {
  constructor(sea, reefs) {
    const t = sea.kit.part('marine/sea_turtle', { scale: 1.3, seat: 'centre', uw: true }); this.list = [];
    if (!t) return;
    for (const [i, r] of reefs.slice(0, 4).entries()) {
      const g = sea.kit.mesh(t, { cast: false }); g.traverse((o) => { o.renderOrder = 3; }); sea.scene.add(g);
      this.list.push({ g, reef: r, ph: Math.random() * TAU, w: (i % 2 ? 1 : -1) * 0.045, breath: 30 + Math.random() * 40, up: 0 });
    }
  }
  update(dt, t, ctx) {
    for (const q of this.list) {
      const vis = near(q.reef.x, q.reef.z, ctx, 1.1); q.g.visible = vis; if (!vis) continue;
      q.ph += q.w * dt; q.breath -= dt;
      if (q.breath < 0) { q.up = Math.min(1, q.up + dt * 0.25); if (q.breath < -12) { q.breath = 35 + Math.random() * 40; } } else q.up = Math.max(0, q.up - dt * 0.2);
      const R = q.reef.r * 1.15, x = q.reef.x + Math.cos(q.ph) * R, z = q.reef.z + Math.sin(q.ph) * R * 0.7;
      const bed = terrainHeight(x, z), deep = Math.max(bed + 0.5, SEA_LEVEL - 1.1), y = deep + (SEA_LEVEL - 0.12 + waveY(x, z, t) - deep) * q.up;
      const dx = -Math.sin(q.ph) * R * q.w, dz = Math.cos(q.ph) * R * 0.7 * q.w;
      q.g.position.set(x, y, z);
      q.g.rotation.set(Math.sin(t * 1.4 + q.ph) * 0.06 - q.up * 0.1 * Math.sign(0.5 - q.up), Math.atan2(dx, dz), Math.sin(t * 0.9 + q.ph) * 0.12, 'YXZ');
    }
  }
}

class Crabs {
  constructor(sea, beach) {
    const t = sea.kit.part('marine/crab', { scale: 2.2 }); this.items = [];
    if (!t) return;
    const spots = [];
    for (const p of beach.layout.pools) spots.push([p[0], p[1], 3]);
    for (const tt of [0.89, 0.905, 0.92, 0.938, 0.955, 0.81, 0.7, 0.52, 0.215, 0.025, 0.37, 0.247]) { const f = frameAt(tt, 3.5); spots.push([f.x, f.z, 5]); }
    for (const [x, z, r] of spots) for (let i = 0; i < 3; i++) {
      const px = x + (Math.random() - 0.5) * r * 2, pz = z + (Math.random() - 0.5) * r * 2, cd = coastDistance(px, pz);
      if (cd < 0.4 || cd > 9) continue;
      const f = coastFrame(px, pz);
      this.items.push({ x: px, z: pz, tx: -f.nz, tz: f.nx, yaw: Math.atan2(f.nx, f.nz), state: 0, timer: Math.random() * 4, dir: 1, speed: 0.9 + Math.random() * 0.5, home: [px, pz] });
    }
    this.meshes = t.parts.map((p) => { const im = new THREE.InstancedMesh(p.geometry, p.material, Math.max(1, this.items.length)); im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); sea.scene.add(im); return im; });
    this.ground = sea.game.world.ground;
  }
  update(dt, t, ctx) {
    let w = 0;
    for (const c of this.items) {
      if (!near(c.x, c.z, ctx, 0.9)) continue;
      c.timer -= dt;
      if (c.timer <= 0) { c.state = 1 - c.state; c.timer = c.state ? 0.6 + Math.random() * 1.8 : 1.5 + Math.random() * 5; c.dir = Math.random() < 0.5 ? -1 : 1; if (Math.hypot(c.x - c.home[0], c.z - c.home[1]) > 4) c.dir = Math.sign((c.home[0] - c.x) * c.tx + (c.home[1] - c.z) * c.tz) || 1; }
      let hop = 0;
      if (c.state) { // sideways scuttle along the shore
        const nx = c.x + c.tx * c.dir * c.speed * dt, nz = c.z + c.tz * c.dir * c.speed * dt;
        if (coastDistance(nx, nz) > 0.3) { c.x = nx; c.z = nz; }
        hop = Math.abs(Math.sin(t * 22 + c.home[0])) * 0.02;
      }
      const y = this.ground.heightAt(c.x, c.z) + hop;
      _e.set(0, c.yaw + (c.state ? Math.sin(t * 18) * 0.06 : 0), 0);
      _m.compose(_v.set(c.x, y, c.z), _q.setFromEuler(_e), _s.set(1, 1, 1));
      for (const im of this.meshes) im.setMatrixAt(w, _m);
      w++;
    }
    for (const im of this.meshes || []) { im.count = w; im.visible = w > 0; if (w) im.instanceMatrix.needsUpdate = true; }
  }
}

class Gulls {
  constructor(sea, beach) {
    const fly = sea.kit.part('marine/seagull_flying', { scale: 1.1, seat: 'centre' }), stand = sea.kit.part('marine/seagull_standing', { scale: 1.3 });
    this.items = []; if (!fly || !stand) return;
    const perches = [...beach.layout.gullPerches];
    for (const tt of [0.56, 0.6, 0.64, 0.31, 0.43, 0.12, 0.78]) for (let i = 0; i < 2; i++) { const f = frameAt(tt + i * 0.006, 4 + Math.random() * 6); perches.push({ x: f.x, y: null, z: f.z }); }
    this.perches = perches.map((p) => ({ ...p, used: false }));
    const centres = [0.55, 0.58, 0.62, 0.66, 0.3, 0.33, 0.42, 0.1, 0.16, 0.78].map((tt) => frameAt(tt, -6));
    centres.forEach((c, i) => {
      for (let k = 0; k < (i < 4 ? 2 : 1); k++) this.items.push({ c, r: 12 + Math.random() * 16, h: 9 + Math.random() * 8, ph: Math.random() * TAU, w: (Math.random() < 0.5 ? 1 : -1) * (0.22 + Math.random() * 0.1), state: 'fly', timer: 20 + Math.random() * 60, perch: null, u: 0, x: c.x, y: 10, z: c.z, yaw: 0, roll: 0 });
    });
    const mk = (t) => t.parts.map((p) => { const im = new THREE.InstancedMesh(p.geometry, p.material, this.items.length); im.frustumCulled = false; im.castShadow = true; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); sea.scene.add(im); return im; });
    this.fly = mk(fly); this.stand = mk(stand); this.ground = sea.game.world.ground;
  }
  flightPos(g, t, out) {
    const a = g.ph, cx = g.c.x + g.c.nx * 4, cz = g.c.z + g.c.nz * 4;
    out.x = cx + Math.cos(a) * g.r; out.z = cz + Math.sin(a) * g.r * 0.75; out.y = SEA_LEVEL + g.h + Math.sin(t * 0.5 + g.ph * 2) * 1.2;
    out.yaw = Math.atan2(-Math.sin(a) * g.w, Math.cos(a) * 0.75 * g.w); out.roll = -Math.sign(g.w) * 0.35;
    return out;
  }
  update(dt, t, ctx) {
    if (!this.items.length) return;
    let wf = 0, ws = 0; const F = {};
    for (const g of this.items) {
      g.ph += g.w * dt;
      const vis = near(g.c.x, g.c.z, ctx, 1.2);
      g.timer -= dt;
      if (g.state === 'fly' && g.timer <= 0) { const p = this.perches.filter((q) => !q.used && Math.hypot(q.x - g.c.x, q.z - g.c.z) < 70); if (p.length) { g.perch = p[Math.floor(Math.random() * p.length)]; g.perch.used = true; g.state = 'land'; g.u = 0; g.sx = g.x; g.sy = g.y; g.sz = g.z; } else g.timer = 30; }
      if (!vis) { // nobody watching: skip the transitions
        if (g.state === 'land') { g.state = 'sit'; g.timer = 12 + Math.random() * 30; const p = g.perch; g.x = p.x; g.z = p.z; g.y = p.y ?? this.ground.heightAt(p.x, p.z); }
        else if (g.state === 'takeoff' || (g.state === 'sit' && g.timer <= 0)) { g.state = 'fly'; g.perch.used = false; g.timer = 30 + Math.random() * 60; }
        continue;
      }
      if (g.state === 'fly') { this.flightPos(g, t, F); g.x = F.x; g.y = F.y; g.z = F.z; g.yaw = F.yaw; g.roll = F.roll; }
      else if (g.state === 'land' || g.state === 'takeoff') {
        g.u += dt / 4.5; const u = Math.min(1, g.u), e = u * u * (3 - 2 * u), p = g.perch, py = p.y ?? this.ground.heightAt(p.x, p.z);
        this.flightPos(g, t, F);
        const [ax, ay, az, bx, by, bz] = g.state === 'land' ? [g.sx, g.sy, g.sz, p.x, py, p.z] : [p.x, py, p.z, F.x, F.y, F.z];
        const nx = ax + (bx - ax) * e, nz = az + (bz - az) * e, ny = ay + (by - ay) * (g.state === 'land' ? 1 - (1 - u) * (1 - u) : u * u);
        if (Math.hypot(nx - g.x, nz - g.z) > 1e-3) g.yaw = Math.atan2(nx - g.x, nz - g.z);
        g.x = nx; g.y = ny; g.z = nz; g.roll *= 0.95;
        if (u >= 1) { if (g.state === 'land') { g.state = 'sit'; g.timer = 12 + Math.random() * 30; g.yaw += (Math.random() - 0.5) * 2; } else { g.state = 'fly'; g.timer = 30 + Math.random() * 60; g.perch.used = false; } }
      } else if (g.state === 'sit' && g.timer <= 0) { g.state = 'takeoff'; g.u = 0; }
      if (g.state === 'sit') {
        _e.set(0, g.yaw + Math.sin(t * 0.7 + g.ph) * 0.3, 0); _m.compose(_v.set(g.x, g.y, g.z), _q.setFromEuler(_e), _s.set(1, 1, 1));
        for (const im of this.stand) im.setMatrixAt(ws, _m); ws++;
      } else {
        const flap = g.state === 'fly' ? 1 : 1 + Math.sin(t * 16) * 0.12;
        _e.set(0, g.yaw, g.roll, 'YXZ'); _m.compose(_v.set(g.x, g.y, g.z), _q.setFromEuler(_e), _s.set(flap, 1, 1));
        for (const im of this.fly) im.setMatrixAt(wf, _m); wf++;
      }
    }
    for (const [list, n] of [[this.fly, wf], [this.stand, ws]]) for (const im of list) { im.count = n; im.visible = n > 0; if (n) im.instanceMatrix.needsUpdate = true; }
  }
}

/** A pod of dolphins that shows up off the coast near the camera, arcing out of the water. */
class Dolphins {
  constructor(sea) {
    this.sea = sea; this.pod = []; this.active = false; this.next = 25 + Math.random() * 40;
    for (let i = 0; i < 4; i++) { const d = sea.kit.skinned('marine/dolphin', { scale: 1.25, uw: true }); if (!d) break; d.play('Armature|Swim', 1.4); d.root.visible = false; d.root.traverse((o) => { o.renderOrder = 3; }); sea.scene.add(d.root); this.pod.push({ ...d, ph: i * 0.8 + Math.random(), lat: (i - 1.5) * 3.2, lag: Math.random() * 4 }); }
  }
  start(ctx, at) {
    const f = at ? null : coastFrame(ctx.focus.x, ctx.focus.z);
    let x, z, hx, hz;
    if (at) ({ x, z } = at); else { const p = shorePoint(f.t + (Math.random() - 0.5) * 0.02, 55 + Math.random() * 60); x = p.x; z = p.z; }
    const cf = coastFrame(x, z); const dir = Math.random() < 0.5 ? 1 : -1; hx = -cf.nz * dir; hz = cf.nx * dir;
    this.active = true; this.time = 0; this.dur = 38; this.x0 = x - hx * 60; this.z0 = z - hz * 60; this.hx = hx; this.hz = hz; this.lx = cf.nx; this.lz = cf.nz;
    for (const d of this.pod) d.root.visible = true;
  }
  update(dt, t, ctx) {
    if (!this.active) {
      this.next -= dt;
      if (this.next <= 0) { this.next = 70 + Math.random() * 80; const f = coastFrame(ctx.focus.x, ctx.focus.z); if (Math.abs(f.d - f.w) < ctx.view * 1.4 + 60 && ctx.hour > 6 && ctx.hour < 19.5) this.start(ctx); }
      return;
    }
    this.time += dt; const T = this.time, sp = 4.2;
    const vis = near(this.x0 + this.hx * sp * T, this.z0 + this.hz * sp * T, ctx, 1.4);
    for (const d of this.pod) {
      d.root.visible = vis; if (!vis) continue;
      const s = sp * T + d.lag, x = this.x0 + this.hx * s + this.lx * (d.lat + Math.sin(T * 0.3 + d.ph) * 1.5), z = this.z0 + this.hz * s + this.lz * (d.lat + Math.sin(T * 0.3 + d.ph) * 1.5);
      // leap cycle: 4.6 s; airborne for the first ~1.1 s
      const c = ((T + d.ph * 1.7) % 4.6), air = c < 1.1 ? c / 1.1 : -1, fade = Math.min(1, T / 3, (this.dur - T) / 3);
      let y, pitch;
      if (air >= 0 && fade > 0.5) { y = SEA_LEVEL - 0.3 + Math.sin(Math.PI * air) * 2.0; pitch = -Math.cos(Math.PI * air) * 0.85; if (Math.abs(air - 0.97) < 0.03 && !d.splashed) { this.sea.splash(x, z, 1.1, 6); d.splashed = true; } if (air < 0.5) d.splashed = false; }
      else { y = SEA_LEVEL - 0.9 - (1 - fade) * 2 + Math.sin(c * 1.6) * 0.25; pitch = Math.sin(c * 1.6) * 0.15; }
      d.root.position.set(x, y, z); d.root.rotation.set(pitch, Math.atan2(this.hx, this.hz), 0, 'YXZ');
      d.mixer.update(dt);
    }
    if (T > this.dur) { this.active = false; for (const d of this.pod) d.root.visible = false; }
  }
}

class Manta {
  constructor(sea, reefs) {
    this.r = reefs[0]; this.m = this.r && sea.kit.skinned('marine/manta_ray', { scale: 1.2, uw: true });
    if (this.m) { this.m.play('Armature|Swim', 0.8); this.m.root.traverse((o) => { o.renderOrder = 3; }); sea.scene.add(this.m.root); this.ph = 0; }
  }
  update(dt, t, ctx) {
    if (!this.m) return;
    const f = this.r.f, cx = this.r.x + f.nx * 22, cz = this.r.z + f.nz * 22, vis = near(cx, cz, ctx, 1.2); this.m.root.visible = vis; if (!vis) return;
    this.ph += dt * 0.06; const R = 26, x = cx + Math.cos(this.ph) * R, z = cz + Math.sin(this.ph) * R * 0.55;
    const y = Math.max(terrainHeight(x, z) + 0.6, SEA_LEVEL - 1.5) + Math.sin(t * 0.4) * 0.15;
    this.m.root.position.set(x, y, z); this.m.root.rotation.set(0, Math.atan2(-Math.sin(this.ph), Math.cos(this.ph) * 0.55), Math.sin(t * 0.5) * 0.12, 'YXZ');
    this.m.mixer.update(dt);
  }
}

/** The occasional humpback: surfacing glide with spouts, then a breach or a fluke-up dive. */
class Whale {
  constructor(sea) {
    this.sea = sea; this.w = sea.kit.skinned('marine/whale_humpback', { scale: 1.15, uw: true });
    this.active = false; this.nextAt = null;
    if (this.w) { this.w.root.traverse((o) => { if (o.isMesh && !o.material.userData.dark) { o.material.userData.dark = true; o.material.color.multiplyScalar(0.55); o.material.roughness = 0.8; } }); this.w.play('Armature|Swim', 0.55); this.w.root.visible = false; this.w.root.traverse((o) => { o.renderOrder = 3; }); sea.scene.add(this.w.root); }
  }
  /** Start an appearance (x,z optional: defaults to offshore of the camera's nearest coast). */
  start(ctx, at = null, mode = null) {
    if (!this.w) return;
    let x, z; const f = coastFrame(ctx.focus.x, ctx.focus.z);
    if (at) ({ x, z } = at); else { const p = shorePoint(f.t + (Math.random() - 0.5) * 0.03, 52 + Math.random() * 40); x = p.x; z = p.z; }
    const cf = coastFrame(x, z), dir = Math.random() < 0.5 ? 1 : -1;
    this.hx = -cf.nz * dir; this.hz = cf.nx * dir; this.cx = x; this.cz = z; this.time = 0; this.active = true; this.mode = mode || (Math.random() < 0.55 ? 'breach' : 'fluke'); this.spouts = 0; this.splashed = 0;
    this.w.root.visible = true;
    // tell the boats to keep clear
    this.obstacle = { pos: new THREE.Vector3(x, 0, z), fwd: new THREE.Vector3(this.hx, 0, this.hz), len: 22, beam: 14, prio: 9, v: 1.5, vmax: 0, id: 1e6 };
    this.sea.marine?.obstacles.push(this.obstacle);
    const c = { x: (ISLAND_EXTENT.minX + ISLAND_EXTENT.maxX) / 2, z: (ISLAND_EXTENT.minZ + ISLAND_EXTENT.maxZ) / 2 }, a = Math.atan2(z - c.z, x - c.x) / Math.PI * 180;
    const side = a > -45 && a <= 45 ? 'east' : a > 45 && a <= 135 ? 'south' : a > -135 && a <= -45 ? 'north' : 'west';
    this.sea.game.ui?.toast?.(`A whale off the ${side} coast!`, 4);
  }
  end() { this.active = false; this.w.root.visible = false; const B = this.sea.marine?.obstacles; if (B && this.obstacle) { const i = B.indexOf(this.obstacle); if (i >= 0) B.splice(i, 1); } this.obstacle = null; }
  update(dt, t, ctx) {
    if (!this.w) return;
    const gt = (ctx.day - 1) * 24 + ctx.hour;
    if (this.nextAt === null) this.nextAt = gt + 1 + Math.random() * 2;
    if (!this.active) { if (gt >= this.nextAt && gt < this.nextAt + 1 && ctx.hour > 6.5 && ctx.hour < 19) { this.start(ctx); } if (gt >= this.nextAt) this.nextAt = gt + 2.5 + Math.random() * 3.5; return; }
    const T = (this.time += dt), sp = 1.6, s = sp * T - 30;
    let x = this.cx + this.hx * s, z = this.cz + this.hz * s, y, pitch = 0, roll = 0;
    const surf = SEA_LEVEL + waveY(x, z, t);
    const RISE = 7, GLIDE = 15, END = this.mode === 'breach' ? 9 : 10;
    if (T < RISE) { const u = T / RISE; y = surf - 4.5 + u * u * (3 - 2 * u) * 3.9; pitch = -0.08 * (1 - u); }
    else if (T < RISE + GLIDE) {
      const u = (T - RISE) / GLIDE; y = surf - 0.6 + Math.sin(u * TAU * 1.5) * 0.12; pitch = Math.sin(u * TAU * 1.5) * 0.03; roll = Math.sin(u * TAU) * 0.04;
      for (const k of [0.12, 0.45, 0.78]) if (u > k && this.spouts < [0.12, 0.45, 0.78].indexOf(k) + 1) { this.spouts++; this.sea.spout(x + this.hx * 5.2, surf + 0.6, z + this.hz * 5.2); }
      if (u < 0.03 && !this.splashed) { this.splashed = 1; this.sea.ring(x, z, 10, 0.9); }
    } else {
      const u = (T - RISE - GLIDE) / END;
      if (this.mode === 'breach') { // short dive, then a leap with a twist, falling back on its side
        if (u < 0.35) { const k = u / 0.35; y = surf - 0.6 - Math.sin(k * Math.PI) * 2.6; pitch = 0.25 * Math.sin(k * Math.PI); }
        else if (u < 0.72) { const k = (u - 0.35) / 0.37; y = surf - 3 + Math.sin(k * Math.PI) * 10.5; pitch = -1.15 * Math.cos(k * Math.PI * 0.9); roll = k * 1.4; if (k > 0.86 && this.splashed < 2) { this.splashed = 2; this.sea.splash(x, z, 4, 34); this.sea.ring(x, z, 18, 1); } }
        else { const k = (u - 0.72) / 0.28; y = surf - 2 - k * 5; pitch = 0.4; roll = 1.4 + k * 0.4; }
      } else { // fluke-up: nose down, tail lifts clear of the water and slides under
        const k = Math.min(1, u); pitch = 1.25 * (k * k * (3 - 2 * k)); y = surf - 1.0 - k * 4.5 + Math.sin(Math.min(1, k * 1.6) * Math.PI) * 1.3;
        if (k > 0.25 && this.splashed < 2) { this.splashed = 2; this.sea.ring(x, z, 9, 0.7); }
        if (k > 0.75 && this.splashed < 3) { this.splashed = 3; this.sea.splash(x - this.hx * 6, z - this.hz * 6, 1.6, 12); }
      }
      if (u >= 1) { this.end(); return; }
    }
    if (this.obstacle) { this.obstacle.pos.set(x, 0, z); }
    const vis = near(x, z, ctx, 1.5); this.w.root.visible = vis; if (!vis) return;
    this.w.root.position.set(x, y, z); this.w.root.rotation.set(pitch, Math.atan2(this.hx, this.hz), roll, 'YXZ');
    this.w.mixer.update(dt);
  }
}

export class SeaLife {
  constructor({ scene, kit, beach, marine, game }) {
    Object.assign(this, { scene, kit, beach, marine, game });
    const reefs = beach.layout.reefs;
    this.fx = new FxPool(scene, { max: 260, mode: 'billboard', opacity: 0.9, order: 4 });
    this.rings = new FxPool(scene, { max: 40, mode: 'flat', tex: 'ring', opacity: 0.85, order: 2 });
    this.parts = [new Schools(this, reefs), new Jellies(this, reefs), new Turtles(this, reefs), new Crabs(this, beach), new Gulls(this, beach), new Manta(this, reefs)];
    this.dolphins = new Dolphins(this); this.whale = new Whale(this);
  }
  /** Blow from the whale's blowhole: a column of mist that drifts and fades. */
  spout(x, y, z) {
    for (let i = 0; i < 26; i++) this.fx.spawn(x + (Math.random() - 0.5) * 0.4, y, z + (Math.random() - 0.5) * 0.4, { vx: (Math.random() - 0.5) * 1.2 + 0.6, vy: 6 + Math.random() * 4, vz: (Math.random() - 0.5) * 1.2, grav: 4.5, drag: 1.4, life: 2.2 + Math.random() * 1.2, s0: 0.5, s1: 2.6 + Math.random() * 1.4, a: 0.75 });
  }
  splash(x, z, size = 2, n = 20) {
    const y = SEA_LEVEL + 0.1;
    for (let i = 0; i < n; i++) { const a = Math.random() * TAU, sp = (1.5 + Math.random() * 3) * Math.sqrt(size); this.fx.spawn(x + Math.cos(a) * size * 0.4, y, z + Math.sin(a) * size * 0.4, { vx: Math.cos(a) * sp, vy: (3 + Math.random() * 5) * Math.sqrt(size), vz: Math.sin(a) * sp, grav: 9.8, drag: 0.5, life: 1.0 + Math.random() * 0.8, s0: 0.3 * size, s1: 0.9 * size, a: 0.95 }); }
    this.marine?.wakes.spawn(x, 0, z, { life: 4, s0: size, s1: size * 3, a: 0.8, ride: true });
  }
  ring(x, z, r = 8, a = 0.8) { this.rings.spawn(x, 0, z, { life: 4.5, s0: r * 0.3, s1: r * 2, a, ride: true }); }

  update(dt, ctx) {
    if (dt <= 0) return;
    const t = G.uTime.value;
    for (const p of this.parts) p.update(dt, t, ctx);
    this.dolphins.update(dt, t, ctx); this.whale.update(dt, t, ctx);
    this.fx.update(dt, ctx.camera); this.rings.update(dt, ctx.camera);
  }
}
