// =====================================================================================================
// BeachLife.js — what citizens do at the beach (an extension of AgentManager, never a second simulation).
//
// Schedule.decide() returns { kind: 'beach' } (daytime, dry weather, much busier at weekends); this module
// turns it into a concrete reserved spot from world.pois.beach and a specific activity:
//   sunbathe   lying on a towel / lounger (on the back or the tummy)        seat-like, never nudged
//   beachchair sitting in a deck chair under an umbrella                   'sit'
//   swim       wade in, swim out (face down, stroking), tread water, swim back and wade out
//   beachball  two people tossing a beach ball (the ball flies in an arc between them)
//   sandcastle crouched over a castle, patting & digging
//   beachwalk  strolling up and down the waterline
//   kiosk      an ice cream from the beach kiosk
// The simulation position stays on the reserved (walkable) spot; pose() only moves the *view* (into the
// water, along the waterline, lying down) and always brings it back before the activity ends.
// =====================================================================================================
import { SEA_LEVEL, waterDepth } from '../world/Coast.js';
import { terrainHeight } from '../world/Ground.js';
import { waveY } from '../world/OceanKit.js';
import { CHAR_SCALE } from './CharacterViews.js';

export const BEACH_KINDS = { towel: 'sunbathe', lounger: 'sunbathe', chair: 'beachchair', swim: 'swim', ball: 'beachball', castle: 'sandcastle', walk: 'beachwalk', kiosk: 'kiosk' };
const DUR = { towel: [1.3, 2.4], lounger: [1.4, 2.6], chair: [1, 2], swim: [1.3, 2.1], ball: [0.9, 1.5], castle: [1, 1.8], walk: [0.8, 1.3], kiosk: [0.14, 0.24] }; // game hours (1 h ≈ 30 s)
const BODY = 0.671 * CHAR_SCALE; // standing height of a size-1 citizen
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const free = (s, a) => !s.taken || s.taken === a || s.taken.goal?.beach !== s;

export class BeachLife {
  constructor({ world, beach, kit, scene }) {
    Object.assign(this, { world, beach, kit, scene });
    this.hps = 1 / 30; // game hours per real second (refreshed every frame)
    this.balls = new Map();
    this.spots = world.pois.beach || [];
  }

  /** Turn a 'beach' decision into a reserved spot + concrete activity. Returns null when the beach is full. */
  goal(a, g, mgr) {
    const r = mgr.rnd, near = g.poi?.pos || a.pos, n = a.needs, occ = a.occupation.id;
    // already settled on the sand? mostly stay put (just extend), unless hungry or done with a quick thing
    const cur = a.goal?.beach;
    if (cur && cur.taken === a && a.state === 'activity' && !['kiosk', 'walk'].includes(cur.type) && n.hunger < 0.5 && r() < 0.6) {
      const [d0, d1] = DUR[cur.type]; return { ...a.goal, duration: (d0 + r() * (d1 - d0)) * 0.6 };
    }
    const ok = (s) => free(s, a) && Math.abs(s.pos.x - near.x) + Math.abs(s.pos.z - near.z) < 90 && this.walkable(s, mgr);
    const cand = this.spots.filter(ok); if (!cand.length) return null;
    // preference by need & person (a court with one player waiting is irresistible to the sporty)
    const w = (s) => {
      let k = { towel: 3, lounger: 1.6, chair: 1.4, swim: 2, ball: 1.2, castle: 0.9, walk: 0.9, kiosk: 0.15 }[s.type] ?? 1;
      if (s.type === 'kiosk') k += n.hunger > 0.45 ? 8 : n.fun > 0.6 ? 0.6 : 0;
      if (s.type === 'ball') { const o = s.end ? s.court.a : s.court.b; if (o.taken && !free(o, null) && o.taken !== a) k += 5; }
      if (occ === 'retiree') k *= { chair: 2.2, walk: 2, swim: 0.5, ball: 0.3 }[s.type] ?? 1;
      if (occ === 'student') k *= { ball: 2.5, swim: 1.8, castle: 1.6, chair: 0.5 }[s.type] ?? 1;
      if (a.personality.id === 'active') k *= { swim: 2, ball: 1.8, walk: 1.5, towel: 0.6 }[s.type] ?? 1;
      if (this.hour > 17) k *= { walk: 3, swim: 0.4, towel: 0.5 }[s.type] ?? 1;
      if (a.lastBeach === s.type) k *= 0.35; // mix it up over a long afternoon
      const d = Math.abs(s.pos.x - near.x) + Math.abs(s.pos.z - near.z);
      return k / (1 + d / 25);
    };
    let tot = 0; const ws = cand.map((s) => (tot += w(s)));
    const x = r() * tot, s = cand[ws.findIndex((v) => v >= x)] || cand[0];
    s.taken = a; a.lastBeach = s.type;
    const [d0, d1] = DUR[s.type];
    return { kind: BEACH_KINDS[s.type], poi: s, spot: s.pos.clone(), seat: true, face: s.face, duration: d0 + r() * (d1 - d0), beach: s };
  }

  walkable(s, mgr) { if (s.nav === undefined) { const c = mgr.nav.costAtWorld(s.pos.x, s.pos.z); s.nav = c > 0 && c < 3; } return s.nav; }

  /** Seconds of real time left in the agent's current activity. */
  left(a, mgr) { return (a.until - mgr.gameTime) / Math.max(1e-4, this.hps); }

  /** Pose the view for a beach activity. Returns { anim, ts } (or null to fall back to the default). */
  pose(a, v, dt, now, mgr) {
    const s = a.goal.beach, size = a.size || 1, H = BODY * size;
    v.posed = true; v.root.rotation.order = 'YXZ';
    if (v.bs !== s) { v.bs = s; v.bt = 0; v.tilt = v.tilt ?? 0; v.off = v.off ?? 0; v.swim = null; }
    v.bt += dt;
    const ease = (cur, tgt, k) => cur + (tgt - cur) * Math.min(1, dt * k);
    const gx = a.pos.x, gz = a.pos.z;
    switch (s.type) {
      case 'towel': case 'lounger': {
        const front = s.lie === 'front', tgt = front ? Math.PI / 2 : -Math.PI / 2;
        v.tilt = ease(v.tilt, tgt, 2.4); const k = Math.abs(v.tilt) / (Math.PI / 2);
        const yaw = v.root.rotation.y, fx = Math.sin(yaw), fz = Math.cos(yaw), shift = (front ? -1 : 1) * H * 0.5 * k; // centre the body on the towel
        const y = (s.y ?? 0) + mgr.ground.heightAt(gx, gz) + 0.1 * k;
        v.root.position.set(gx + fx * shift, y + (1 - k) * 0.0, gz + fz * shift);
        v.root.rotation.x = v.tilt;
        // now and then a sunbather lifts a hand / shifts (desynchronised)
        const ph = Math.floor(now / 9 + a.id * 0.7) % 5;
        return { anim: ph === 0 && !front ? 'emote-yes' : 'idle', ts: 0.5 };
      }
      case 'chair': this.upright(v, dt); return { anim: 'sit' };
      case 'castle': {
        this.upright(v, dt);
        const ph = Math.floor(now / (3.2 + (a.id % 5) * 0.4) + a.id) % 4;
        return { anim: ph === 0 ? 'interact-right' : ph === 2 ? 'interact-left' : 'pick-up', ts: 0.7 };
      }
      case 'kiosk': this.upright(v, dt); return { anim: v.bt < 4 ? 'interact-right' : 'holding-right' };
      case 'ball': return this.ball(a, v, s, dt);
      case 'walk': return this.stroll(a, v, s, dt, mgr);
      case 'swim': return this.swimPose(a, v, s, dt, mgr, H);
    }
    return null;
  }

  upright(v, dt) { if (v.tilt) { v.tilt += (0 - v.tilt) * Math.min(1, dt * 4); if (Math.abs(v.tilt) < 0.01) v.tilt = 0; } v.root.rotation.x = v.tilt || 0; }

  unpose(v) { v.posed = false; v.bs = null; v.tilt = 0; v.root.rotation.x = 0; v.root.rotation.z = 0; }

  // ---------------------------------------------------------------- beach ball: two players, one shared ball
  ball(a, v, s, dt) {
    this.upright(v, dt);
    const c = s.court, me = s.end, other = me ? c.a : c.b;
    const partner = other.taken && other.taken.goal?.beach === other && other.taken.state === 'activity' ? other.taken : null;
    c.live = partner && partner.view ? 1 : 0; c.seen = performance.now();
    if (!c.live) return { anim: 'holding-both' };
    const st = this.courtState(c);
    if (st.holder === me) return { anim: st.t < 0.25 ? 'interact-right' : 'holding-both' };
    if (st.flying && st.to === me && st.u > 0.65) return { anim: 'holding-both' };
    if (st.flying && st.from === me && st.u < 0.3) return { anim: 'interact-right', ts: 1.4 };
    return { anim: 'idle' };
  }
  courtState(c) {
    const T = (performance.now() / 1000 + c.phase * 3) % 4.0; // hold 0.7 s · fly 1.3 s · hold · fly back
    const half = T % 2, from = T < 2 ? 0 : 1;
    if (half < 0.7) return { holder: from, t: half, flying: false };
    return { flying: true, from, to: 1 - from, u: (half - 0.7) / 1.3 };
  }

  // ---------------------------------------------------------------- strolling the waterline
  stroll(a, v, s, dt, mgr) {
    this.upright(v, dt);
    const L = s.len / 2, speed = 1.05 * (a.size || 1), left = this.left(a, mgr);
    v.off ??= 0; v.dir ??= 1; v.pause = (v.pause || 0) - dt;
    let target;
    if (left < Math.abs(v.off) / speed + 1.5) target = 0; // head back to where we started
    else target = v.dir * L;
    const d = target - v.off;
    let moving = false;
    if (v.pause <= 0 && Math.abs(d) > 0.05) { v.off += Math.sign(d) * Math.min(Math.abs(d), speed * dt); moving = true; }
    else if (target !== 0 && Math.abs(d) <= 0.05) { v.dir = -v.dir; v.pause = 1.5 + Math.random() * 2; }
    const x = a.pos.x + s.dir.tx * v.off, z = a.pos.z + s.dir.tz * v.off;
    v.root.position.set(x, mgr.ground.heightAt(x, z), z);
    const yaw = moving ? Math.atan2(s.dir.tx * Math.sign(d), s.dir.tz * Math.sign(d)) : Math.atan2(s.dir.nx, s.dir.nz); // pause: look out to sea
    v.root.rotation.y += wrap(yaw - v.root.rotation.y) * Math.min(1, dt * 6);
    a.yaw = v.root.rotation.y;
    return moving ? { anim: 'walk', ts: speed / 2.1 } : { anim: 'idle' };
  }

  // ---------------------------------------------------------------- swimming
  swimPose(a, v, s, dt, mgr, H) {
    const o = s.out;
    if (s.wade === undefined) { let d = 0; while (d < 25 && waterDepth(a.pos.x + o.nx * d, a.pos.z + o.nz * d) < 0.55) d += 0.5; s.wade = d; }
    const sw = (v.swim ??= { d: 0, lat: 0, mode: 'wade', t: 0, back: false, ph: Math.random() * 6 });
    const left = this.left(a, mgr), wadeSp = 0.9, swimSp = 0.75, reach = s.wade + s.reach;
    if (!sw.back && left < (sw.d - s.wade) / swimSp + s.wade / wadeSp + 3 + Math.abs(sw.lat) / swimSp) sw.back = true;
    sw.t += dt;
    let tgtD, tgtLat = sw.lat, anim = 'walk', ts = 0.8, tilt = 0, swimming = false;
    if (!sw.back) {
      if (sw.d < s.wade - 0.05) { tgtD = s.wade; }
      else { // out to the swim spot, then alternate: lazy laps, treading water & waving
        swimming = true; const cyc = (sw.t + sw.ph * 5) % 22;
        if (cyc < 13) { tgtD = reach + Math.sin(sw.t * 0.25 + sw.ph) * 2.5; tgtLat = Math.sin(sw.t * 0.18 + sw.ph) * 6; }
        else { tgtD = sw.d; tgtLat = sw.lat; swimming = 'tread'; }
      }
    } else { tgtD = sw.d > s.wade + 0.3 ? s.wade : 0; tgtLat = sw.d > s.wade + 0.3 ? sw.lat * 0.9 : sw.lat; swimming = sw.d > s.wade + 0.3; if (!swimming) tgtLat = sw.lat + (0 - sw.lat) * Math.min(1, dt); }
    const sp = swimming === true ? swimSp : wadeSp, dd = tgtD - sw.d, dl = tgtLat - sw.lat, m = Math.hypot(dd, dl);
    if (swimming === 'tread') { anim = Math.floor(sw.t / 3 + a.id) % 4 === 0 ? 'emote-yes' : 'idle'; ts = 0.7; }
    else if (m > 0.04) { const k = Math.min(1, (sp * dt) / m); sw.d += dd * k; sw.lat += dl * k; }
    else { anim = 'idle'; if (sw.back && sw.d < 0.05) { this.upright(v, dt); } }
    // not back yet but nothing to do (arrived on the sand early): just stand on the wet sand looking out
    sw.lat = Math.max(-8, Math.min(8, sw.lat));
    const x = a.pos.x + o.nx * sw.d + o.tx * sw.lat, z = a.pos.z + o.nz * sw.d + o.tz * sw.lat;
    const surf = SEA_LEVEL + waveY(x, z);
    let y = sw.d > 0.3 ? Math.min(mgr.ground.heightAt(x, z), terrainHeight(x, z)) : mgr.ground.heightAt(x, z); // feet on the sand / sea bed
    if (swimming === true) { tilt = Math.PI / 2 - 0.12; y = surf - 0.2 * (a.size || 1); anim = 'walk'; ts = 0.75; }
    else if (swimming === 'tread') y = surf - H * 0.78;
    else y = Math.max(y, surf - H * 0.85);
    v.tilt = (v.tilt ?? 0) + (tilt - (v.tilt ?? 0)) * Math.min(1, dt * 2.5);
    v.root.rotation.x = v.tilt;
    v.root.position.set(x, y, z);
    // heading: direction of travel (out / along / back), looking at the beach while treading
    const hx = o.nx * dd + o.tx * dl, hz = o.nz * dd + o.tz * dl;
    const yaw = m > 0.05 && swimming !== 'tread' ? Math.atan2(hx, hz) : Math.atan2(-o.nx, -o.nz);
    v.root.rotation.y += wrap(yaw - v.root.rotation.y) * Math.min(1, dt * 3); a.yaw = v.root.rotation.y;
    if (swimming === true && Math.random() < dt * 2.2) this.splashes?.spawn(x + Math.sin(v.root.rotation.y) * 0.9, 0, z + Math.cos(v.root.rotation.y) * 0.9, { life: 1.6, s0: 0.4, s1: 1.4, a: 0.55, ride: true });
    return { anim, ts };
  }

  // ---------------------------------------------------------------- per frame: balls, rain
  update(dt, ctx) {
    this.hour = ctx.hour;
    this.hps = (ctx.timeScale ?? 1) / (ctx.secondsPerHour ?? 30);
    const mgr = this.mgr;
    // a shower sends everyone packing (activities wrap up within a few seconds)
    if (mgr && ctx.weather?.state === 'rain') for (const a of mgr.agents) if (a.goal?.beach && a.state === 'activity') a.until = Math.min(a.until, mgr.gameTime + 0.12);
    const now = performance.now();
    for (const c of this.beach.layout.courts) {
      let b = this.balls.get(c);
      const active = c.seen && now - c.seen < 300;
      if (!active) { if (b) b.visible = false; continue; }
      if (!b) { b = this.kit.mesh(this.kit.part('beach/beach_ball', { seat: 'centre' })); b.scale.setScalar(1.15); this.scene.add(b); this.balls.set(c, b); }
      b.visible = true;
      const A = c.a.taken?.view?.root, B = c.b.taken?.view?.root;
      const P = [A, B];
      if (!c.live) { const h = P.find((p, i) => p && [c.a, c.b][i].taken?.goal?.beach === [c.a, c.b][i]); if (h) this.hand(h, b); continue; }
      const st = this.courtState(c);
      if (!st.flying) { const h = P[st.holder]; if (h) this.hand(h, b); continue; }
      const f = P[st.from], t = P[st.to]; if (!f || !t) continue;
      const u = st.u, hy = 1.02;
      b.position.set(f.position.x + (t.position.x - f.position.x) * u, f.position.y + hy + (t.position.y - f.position.y) * u + 4 * 2.2 * u * (1 - u), f.position.z + (t.position.z - f.position.z) * u);
      b.rotation.x += dt * 6; b.rotation.z += dt * 3;
    }
  }
  hand(root, b) { const yaw = root.rotation.y; b.position.set(root.position.x + Math.sin(yaw) * 0.42, root.position.y + 1.02, root.position.z + Math.cos(yaw) * 0.42); }
}

