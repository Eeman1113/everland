import * as THREE from 'three';

// Spatial hash of reserved standing spots (agent.slot) so "is this spot free?" is O(1), not O(population).
export const SLOT_CELL = 2;
export const SLOT_GRID = new Map();
const FUN = new Set(['park', 'shrine', 'garden', 'river', 'shop', 'sunbathe', 'swim', 'beachball', 'sandcastle', 'beachwalk', 'beachchair', 'library', 'museum', 'sightsee', 'sports', 'recess', 'family', 'gym', 'event']);
const slotKey = (x, z) => Math.floor(x / SLOT_CELL) * 65536 + Math.floor(z / SLOT_CELL);

// One citizen. Pure simulation state: no meshes. The view (pooled skinned mesh) is attached by
// AgentManager only while the citizen is visible.
export class Agent {
  constructor(id, data) {
    this.id = id;
    // uid (persistent, seeded), name, age, status (Demographics), household, home, occupation (job def or status pseudo-def),
    // job ({ id, occ, wp, shift, rota, spot, beat?, sites?, perch? } from EmploymentManager), personality, model, size, uniform
    Object.assign(this, data);
    this.tier = 0;           // PopulationLOD tier (0 near · 1 mid · 2 far)
    this.onShift = 0;        // absolute start time of the shift being worked (0 = off duty)
    this.pos = new THREE.Vector3(); this.prev = new THREE.Vector3();
    this.yaw = 0; this.prevYaw = 0;
    this.needs = { hunger: Math.random() * 0.5, energy: 0.6 + Math.random() * 0.4, social: Math.random() * 0.6, fun: Math.random() * 0.6 };
    this.state = 'idle';     // idle | walking | activity | indoors | waiting | riding | away
    this.goal = null;        // from Schedule.decide
    this.path = null; this.pathIdx = 0; this.pathPending = false; this.reqSeq = 0;
    this.legs = [];          // multi-leg journeys (walk → tram → walk)
    this.until = 0;          // absolute game time (days*24+h) when the current activity ends
    this.activity = 'sleep';
    this.speed = 1.75 + Math.random() * 0.4;
    this.view = null;
    this.chatWith = null; this.chatText = null; this.chatUntil = 0; this.speaking = false;
    this.day = 1;
    this.slot = null;        // reserved standing/sitting spot {x,z} (keeps people from stacking)
    this.sitting = false;
    this.vel = 0;            // measured ground speed (m/s) → walk-cycle rate
    this.ghost = 0;          // seconds of forced invisibility (discreet repositioning)
    this.blocked = false;    // waiting at a closed level crossing
  }

  get slot() { return this._slot; }
  set slot(v) {
    const o = this._slot;
    if (o) { const k = slotKey(o.x, o.z), c = SLOT_GRID.get(k); if (c) { c.delete(this); if (!c.size) SLOT_GRID.delete(k); } }
    this._slot = v || null;
    if (v) { const k = slotKey(v.x, v.z); let c = SLOT_GRID.get(k); if (!c) SLOT_GRID.set(k, (c = new Set())); c.add(this); }
  }

  get visibleInWorld() { return this.ghost <= 0 && this.state !== 'indoors' && this.state !== 'riding' && this.state !== 'away'; }

  decay(dh) {
    const p = this.personality, n = this.needs;
    n.hunger = Math.min(1, n.hunger + dh * 0.09 * p.hunger);
    n.energy = Math.max(0, n.energy - dh * 0.045 * p.energy);
    n.social = Math.min(1, n.social + dh * 0.07 * p.social);
    n.fun = Math.min(1, n.fun + dh * 0.06);
  }

  satisfy(kind, dh) {
    const n = this.needs;
    if (kind === 'eat' || kind === 'yatai' || kind === 'kiosk') n.hunger = Math.max(0, n.hunger - dh * 1.6);
    if (kind === 'sleep') n.energy = Math.min(1, n.energy + dh * 0.14);
    if (kind === 'bench' || kind === 'beachchair' || kind === 'sunbathe') n.energy = Math.min(1, n.energy + dh * 0.3);
    if (kind === 'cafe' || kind === 'square' || kind === 'chat' || kind === 'break' || kind === 'event' || kind === 'recess' || kind === 'family' || kind === 'school') n.social = Math.max(0, n.social - dh * 1.2);
    if (FUN.has(kind)) n.fun = Math.max(0, n.fun - dh * 1.1);
  }

  /** Advance along the current path. Returns true on arrival. With `nav`, every move is collision-checked:
   *  a walker nudged off its line by avoidance slides along walls and drifts back to the route, never into them. */
  step(dt, mul = 1, nav = null) {
    if (!this.path) return true;
    let remaining = this.speed * mul * dt;
    // ease into the very last metre so arrivals settle instead of snapping to a halt
    const last = this.path[this.path.length - 1];
    const toEnd = Math.hypot(last[0] - this.pos.x, last[1] - this.pos.z);
    if (this.pathIdx >= this.path.length - 1 && toEnd < 0.9) remaining *= 0.55 + 0.45 * (toEnd / 0.9);
    let guard = 0;
    while (remaining > 1e-4 && this.pathIdx < this.path.length && guard++ < 16) {
      const [tx, tz] = this.path[this.pathIdx];
      const dx = tx - this.pos.x, dz = tz - this.pos.z; const d = Math.hypot(dx, dz);
      if (d < 1e-3) { this.pathIdx++; continue; }
      this.yaw = Math.atan2(dx, dz);
      const mv = Math.min(d, remaining);
      let nx = this.pos.x + (dx / d) * mv, nz = this.pos.z + (dz / d) * mv;
      if (nav && nav.costAtWorld(nx, nz) <= 0 && nav.costAtWorld(this.pos.x, this.pos.z) > 0) {
        // blocked: head for the route line instead (the segment we are meant to be on), else slide on one axis
        const f = this.path[this.pathIdx - 1] || [this.pos.x, this.pos.z];
        const sx = tx - f[0], sz = tz - f[1], l2 = sx * sx + sz * sz || 1;
        const t = Math.max(0, Math.min(1, ((this.pos.x - f[0]) * sx + (this.pos.z - f[1]) * sz) / l2 + mv / Math.sqrt(l2)));
        const px = f[0] + sx * t - this.pos.x, pz = f[1] + sz * t - this.pos.z, pl = Math.hypot(px, pz);
        if (pl > 1e-3 && nav.costAtWorld(this.pos.x + (px / pl) * Math.min(mv, pl), this.pos.z + (pz / pl) * Math.min(mv, pl)) > 0) {
          nx = this.pos.x + (px / pl) * Math.min(mv, pl); nz = this.pos.z + (pz / pl) * Math.min(mv, pl);
        } else if (nav.costAtWorld(nx, this.pos.z) > 0) nz = this.pos.z;
        else if (nav.costAtWorld(this.pos.x, nz) > 0) nx = this.pos.x;
        else { nx = this.pos.x; nz = this.pos.z; this.stuck = (this.stuck || 0) + 1; }
        this.pos.x = nx; this.pos.z = nz; remaining -= mv;
        if (Math.hypot(tx - nx, tz - nz) < 0.05) this.pathIdx++;
        continue;
      }
      this.pos.x = nx; this.pos.z = nz; remaining -= mv; this.stuck = 0;
      if (mv >= d - 1e-6) this.pathIdx++;
    }
    if (this.stuck > 20) { this.pos.x = this.path[this.pathIdx]?.[0] ?? this.pos.x; this.pos.z = this.path[this.pathIdx]?.[1] ?? this.pos.z; this.stuck = 0; } // last resort
    return this.pathIdx >= this.path.length;
  }
}
