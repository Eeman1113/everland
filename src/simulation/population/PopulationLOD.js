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
      const t = a.view || d < rNear || a.scripted || a.state === 'riding' && !a.inCab || a.state === 'waiting' ? NEAR : d < rMid ? MID : FAR;
      if (t !== a.tier) this.promote(a, t);
      c[a.tier]++;
    }
    this.counts = c;
  }

  promote(a, t) {
    const M = this.mgr;
    if (a.hop && t < FAR) { // finish the hop now (out of sight)
      const h = a.hop; a.hop = null; a.pos.set(h.x, 0, h.z); a.prev.copy(a.pos); a.path = null; a.pathPending = false;
      M.onArrive(a, h.then);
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
    a.hop = { x, z, then, at: this.mgr.gameTime + Math.min(0.33, Math.max(0.03, d / 9000)) };
    return true;
  }

  /** Advance a hop; true when it has arrived. */
  advanceHop(a) {
    const h = a.hop; if (this.mgr.gameTime < h.at) return false;
    a.hop = null; a.pos.set(h.x, 0, h.z); a.prev.copy(a.pos); return true;
  }
}
