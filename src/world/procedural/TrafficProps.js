// =====================================================================================================
// TrafficProps.js — live traffic-signal hardware for the signalised junctions of TrafficControl.
//
//   Per approach: a pole on the far-left corner with a mast arm over the lane and a horizontal Japanese 3-light
//   head (green · amber · red from the driver's left), plus a green right-arrow lamp at arrow junctions.
//   Per crosswalk end: a short pole with a pedestrian head (red man over green man).
//   Everything is instanced (poles, arms, housings, ped housings, lamps = 5 draw calls for the whole town); the
//   lamps are one InstancedMesh with an unlit material and per-instance colour, rewritten only for junctions whose
//   aspect changed this frame (night: lit colours pushed above 1 so the bloom pass makes them glow).
// =====================================================================================================
import * as THREE from 'three';
import { S } from '../Ground.js';

const LIT = { r: [1.0, 0.13, 0.08], a: [1.0, 0.62, 0.02], g: [0.08, 0.95, 0.62], pr: [1.0, 0.16, 0.12], pg: [0.12, 0.95, 0.55] };
const OFF = { r: [0.07, 0.025, 0.025], a: [0.07, 0.05, 0.02], g: [0.02, 0.06, 0.045], pr: [0.06, 0.02, 0.02], pg: [0.02, 0.06, 0.04] };

export class SignalProps {
  constructor(scene, tc, world) {
    this.tc = tc; this.world = world;
    const g = world?.ground, walk = (x, z) => !g || [S.WALK, S.PLAZA, S.GRASS, S.PARK, S.COBBLE].includes(g.classAt(x, z));
    const poles = [], arms = [], heads = [], peds = [], lamps = []; // matrices / lamp records
    const M = () => new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    const at = (x, y, z, yaw, sx = 1, sy = 1, sz = 1) => M().compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, yaw).clone(), new THREE.Vector3(sx, sy, sz));
    this.junctions = [];
    for (const j of tc.signals) {
      const rec = { j, lamps: [], key: '' };
      j.arms.forEach((arm, k) => {
        // ---- vehicle head for traffic arriving on arm k (travel direction d = -u)
        const dx = -arm.ux, dz = -arm.uz, lx = dz, lz = -dx; // driver's left
        const yawFace = Math.atan2(-dx, -dz);                // faces the approaching driver
        let px = j.x + dx * 6.2 + lx * 5.5, pz = j.z + dz * 6.2 + lz * 5.5;
        if (!walk(px, pz)) { px = j.x + dx * 6.8 + lx * 4.9; pz = j.z + dz * 6.8 + lz * 4.9; }
        if (walk(px, pz)) {
          poles.push(at(px, 2.7, pz, 0, 1, 5.4, 1));
          const hx = j.x + dx * 6.2 + lx * 2.4, hz = j.z + dz * 6.2 + lz * 2.4; // head over the lane
          const mx = (px + hx) / 2, mz = (pz + hz) / 2, ml = Math.hypot(px - hx, pz - hz) + 0.3;
          arms.push(at(mx, 5.25, mz, Math.atan2(lx, lz), 1, 1, ml));
          heads.push(at(hx, 5.0, hz, yawFace));
          const fx = hx - dx * 0.18, fz = hz - dz * 0.18;
          for (const [col, off] of [['g', 0.56], ['a', 0], ['r', -0.56]]) lamps.push({ rec, arm: k, kind: col, m: at(fx + lx * off, 5.0, fz + lz * off, yawFace) });
          if (j.busy) lamps.push({ rec, arm: k, kind: 'arrow', m: at(fx - lx * 0.56, 4.5, fz - lz * 0.56, yawFace, 0.62, 0.62, 1) });
        }
        // ---- pedestrian heads at both ends of the zebra over arm k (8.6 m out), facing across the road
        for (const sd of [-1, 1]) {
          const nx = arm.uz * sd, nz = -arm.ux * sd; // across the road toward this end
          const ex = j.x + arm.ux * 10.4 + nx * 5.1, ez = j.z + arm.uz * 10.4 + nz * 5.1;
          if (!walk(ex, ez)) continue;
          poles.push(at(ex, 1.45, ez, 0, 0.7, 2.9, 0.7));
          const yaw = Math.atan2(-nx, -nz); // look at the far end
          peds.push(at(ex - nx * 0.12, 2.55, ez - nz * 0.12, yaw));
          const fx = ex - nx * 0.27, fz = ez - nz * 0.27;
          lamps.push({ rec, arm: k, kind: 'pr', m: at(fx, 2.74, fz, yaw, 0.8, 0.8, 1) });
          lamps.push({ rec, arm: k, kind: 'pg', m: at(fx, 2.36, fz, yaw, 0.8, 0.8, 1) });
        }
      });
      this.junctions.push(rec);
    }
    const body = new THREE.MeshStandardMaterial({ color: '#5d636b', roughness: 0.55, metalness: 0.35 });
    const housing = new THREE.MeshStandardMaterial({ color: '#7f868e', roughness: 0.5, metalness: 0.3 });
    const mk = (geo, mat, list, cast = true) => {
      if (!list.length) return null;
      const im = new THREE.InstancedMesh(geo, mat, list.length); list.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = cast; im.receiveShadow = false; im.name = 'trafficSignals'; im.computeBoundingSphere(); scene.add(im); return im;
    };
    this.meshes = [
      mk(new THREE.CylinderGeometry(0.1, 0.12, 1, 6), body, poles),
      mk(new THREE.BoxGeometry(0.12, 0.12, 1), body, arms, false),
      mk(new THREE.BoxGeometry(1.76, 0.58, 0.32), housing, heads),
      mk(new THREE.BoxGeometry(0.34, 0.78, 0.22), housing, peds, false),
    ];
    // lamps: circle discs facing +z after the instance yaw
    const disc = new THREE.CircleGeometry(0.22, 12);
    this.lampMat = new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
    this.lamp = new THREE.InstancedMesh(disc, this.lampMat, Math.max(1, lamps.length));
    lamps.forEach((l, i) => { l.i = i; l.rec.lamps.push(l); this.lamp.setMatrixAt(i, l.m); this.lamp.setColorAt(i, new THREE.Color(...OFF[l.kind === 'arrow' ? 'g' : l.kind])); });
    this.lamp.count = lamps.length; this.lamp.name = 'trafficLamps'; this.lamp.computeBoundingSphere(); scene.add(this.lamp);
    this.col = new THREE.Color(); this.nightK = -1;
    this.counts = { poles: poles.length, heads: heads.length, peds: peds.length, lamps: lamps.length };
  }

  /** Rewrite lamp colours of junctions whose aspect changed. */
  update(t, night) {
    const tc = this.tc, blink1 = Math.floor(t * 1.6) % 2 === 0, blink2 = Math.floor(t * 2.5) % 2 === 0;
    const k = night ? 4 : 1.9; let dirty = false;
    const nightChanged = this.nightK !== k; this.nightK = k;
    for (const rec of this.junctions) {
      const j = rec.j, sg = j.state; if (!sg) continue;
      // aspect per arm: vehicle lamp char + ped char
      let key = sg.kind + (sg.axis || '');
      if (sg.kind === 'flash') key += blink1 ? '1' : '0';
      const peds = j.arms.map((_, a) => tc.ped(j, a)); key += peds.join('');
      if (peds.includes('flash')) key += blink2 ? '1' : '0';
      if (key === rec.key && !nightChanged) continue;
      rec.key = key; dirty = true;
      for (const l of rec.lamps) {
        const arm = j.arms[l.arm]; let on = false;
        if (l.kind === 'pr' || l.kind === 'pg') {
          const p = peds[l.arm];
          on = l.kind === 'pr' ? p === 'stop' : p === 'walk' || (p === 'flash' && blink2);
        } else if (sg.kind === 'flash') {
          on = blink1 && ((arm.major && l.kind === 'a') || (!arm.major && l.kind === 'r'));
        } else {
          const mine = sg.axis === arm.axis;
          if (l.kind === 'arrow') on = mine && sg.kind === 'arrow';
          else if (l.kind === 'g') on = mine && sg.kind === 'green';
          else if (l.kind === 'a') on = mine && (sg.kind === 'amber');
          else on = !(mine && (sg.kind === 'green' || sg.kind === 'amber'));
        }
        const base = l.kind === 'arrow' ? 'g' : l.kind, c = on ? LIT[base] : OFF[base], m = on ? k : 1;
        this.lamp.setColorAt(l.i, this.col.setRGB(c[0] * m, c[1] * m, c[2] * m));
      }
    }
    if (dirty && this.lamp.instanceColor) this.lamp.instanceColor.needsUpdate = true;
  }
}
