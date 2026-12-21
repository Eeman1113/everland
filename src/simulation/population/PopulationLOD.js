// =====================================================================================================
// PopulationLOD.js — multi-rate simulation so the town can hold its whole population cheaply.
//   tier 0  near  (camera view + margin, or has a view)  full 10 Hz: A* paths, avoidance, chat, boarding
//   tier 1  mid   (a ring further out)                   2.5 Hz: same schedule & route progress, bigger steps,
//                                                         no avoidance / chat
//   tier 2  far   (everyone else)                        ~0.6 Hz: aggregate — decisions still follow the schedule
//                                                         but journeys are timed hops (no A*) in game time
//                                                         (≈ 9 km/h door to door, walk + tram)
// Tiers are re-evaluated twice a second. Promotion of a far citizen mid-hop lands them at their destination
// (that always happens outside the camera's range, so nobody sees the hop).
// =====================================================================================================
export const NEAR = 0, MID = 1, FAR = 2;
const RATE = [1, 4, 16];        // simulate every Nth tick

export class PopulationLOD {
  constructor(mgr) { this.mgr = mgr; this.t = 0; this.tickN = 0; this.counts = [0, 0, 0]; this.near = []; }

  /** Re-tier everyone (cheap Manhattan distance to the camera focus). */
  update(dt) {
    this.t -= dt; if (this.t > 0) return; this.t = 0.5;
    const M = this.mgr, f = M.focus, R = M.focusRadius, c = [0, 0, 0];
    const rNear = R + 22, rMid = R * 2 + 70;
    for (const a of M.agents) {
      const d = Math.abs(a.pos.x - f.x) + Math.abs(a.pos.z - f.z);
      const t = a.view || a.friend || a.resident || d < rNear || a.scripted || a.state === 'riding' && !a.inCab || a.state === 'waiting' ? NEAR : d < rMid ? MID : FAR;
      if (t !== a.tier) this.promote(a, t);
      c[a.tier]++;
    }
    this.counts = c;
  }

  promote(a, t) {
    const M = this.mgr;
    if (a.hop && t < FAR) {
      const h = a.hop; a.hop = null; a.path = null; a.pathPending = false;
      a.tier = t; a.lodAcc = 0;
      if (this.resume(a, h)) return;
      a.pos.set(h.x, 0, h.z); a.prev.copy(a.pos); M.onArrive(a, h.then); // (out of sight)
    }
    a.tier = t; a.lodAcc = 0;
  }

  /** Should agent `a` be simulated this tick? Returns the dt to use (0 = skip). */
  step(a, dt) {
    const n = RATE[a.tier || 0]; if (n === 1) return dt;
    a.lodAcc = (a.lodAcc || 0) + dt;
    if ((this.tickN + a.id) % n !== 0) return 0;
    const d = a.lodAcc; a.lodAcc = 0; return d;
  }

  /** Far citizens travel as timed hops instead of A* walks. Returns true when handled. */
  hop(a, x, z, then, force = false) {
    if (a.tier !== FAR && !force) return false;
    // game-time journey: brisk walk / tram / Hana Line average ≈ 9 km/h door to door, 2–20 game minutes
    const d = Math.hypot(x - a.pos.x, z - a.pos.z) * 1.3;
    a.state = 'walking'; a.activity = 'walking'; a.path = null; a.pathPending = false; a.reqSeq++;
    a.hop = { x, z, then, ox: a.pos.x, oz: a.pos.z, t0: this.mgr.gameTime, at: this.mgr.gameTime + Math.min(0.33, Math.max(0.03, d / 9000)) };
    return true;
  }

  /** Advance a hop; true when it has arrived. */
  advanceHop(a) {
    const h = a.hop; if (this.mgr.gameTime < h.at) return false;
    a.hop = null;
    if (this.resume(a, h)) return false;
    a.pos.set(h.x, 0, h.z); a.prev.copy(a.pos); return true;
  }

  /** A hop whose destination is now on screen must not pop in there: put the traveller back on the way, out of sight
   *  (where the hop has got to, else where it started), and let them walk / ride the rest for real. */
  resume(a, h) {
    const M = this.mgr, f = M.focus, rNear = M.focusRadius + 22, seen = (x, z) => Math.abs(x - f.x) + Math.abs(z - f.z) < rNear;
    if (h.then !== 'arrive' || !a.goal || !seen(h.x, h.z)) return false;
    const u = Math.min(1, Math.max(0, (M.gameTime - h.t0) / Math.max(1e-6, h.at - h.t0)));
    let x = h.ox + (h.x - h.ox) * u, z = h.oz + (h.z - h.oz) * u;
    if (seen(x, z)) { x = h.ox; z = h.oz; }
    if (seen(x, z)) return false; // started in view (rare): nothing better than arriving
    a.pos.set(x, 0, z); a.prev.copy(a.pos); a.path = null; a.pathPending = false; a.state = 'idle';
    a.tier = 0; a.lodAcc = 0; // full rate for the rest of the journey
    M.travel(a, a.goal);
    return true;
  }
}
