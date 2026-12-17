// =====================================================================================================
// Workplace.js — one physical place of work (a facility POI, a shop, a factory, a lifeguard tower…).
// Holds its job slots (occupation → capacity / filled), the unique staff spot of every worker, its
// visitor spots and opening hours. Simulation-only: never touches meshes.
// =====================================================================================================
import * as THREE from 'three';

export class Workplace {
  constructor(poi, kind, idx) {
    this.poi = poi; this.kind = kind;
    this.id = String(poi.id ?? poi.facility?.id ?? `${kind}-${idx}`);
    this.name = poi.name || poi.facility?.name || poi.project?.name || poi.factory?.project?.sign || `${kind} ${idx + 1}`;
    this.pos = poi.pos;
    this.staffSpots = (poi.staffSpots || poi.spots || []).map((v) => new THREE.Vector3(v.x, 0, v.z));
    this.visitorSpots = (poi.visitorSpots || []).map((v) => new THREE.Vector3(v.x, 0, v.z));
    this.capacity = poi.capacity?.staff ?? null;
    this.hours = poi.hours || poi.facility?.hours || null;
    this.slots = new Map();     // occId → { cap, filled: [agent] }
    this.staff = [];
    this.spotOwner = new Map(); // spot index → agent
    this.extra = [];            // generated spots (more staff than the builder's spots)
    this.employer = null;
  }

  addSlots(occ, n) { const s = this.slots.get(occ.id) || { occ, cap: 0, filled: [] }; s.cap += n; this.slots.set(occ.id, s); }
  free(occId) { const s = this.slots.get(occId); return s ? s.cap - s.filled.length : 0; }
  get slotCount() { let n = 0; for (const s of this.slots.values()) n += s.cap; return n; }

  hire(a, occ) { this.slots.get(occ.id).filled.push(a); this.staff.push(a); }

  /** A staff spot nobody else owns (builder spots first, then a walkable golden spiral around the door). */
  claimSpot(a, nav, preferVisible = true) {
    for (let i = 0; i < this.staffSpots.length; i++) if (!this.spotOwner.has(i)) { this.spotOwner.set(i, a); return this.staffSpots[i].clone(); }
    const base = this.staffSpots[0] || this.pos;
    for (let k = 1; k < 400; k++) {
      const ang = k * 2.399963, rr = 1.1 + 0.55 * Math.sqrt(k);
      const x = base.x + Math.cos(ang) * rr, z = base.z + Math.sin(ang) * rr;
      if (nav) { const c = nav.costAtWorld(x, z); if (c <= 0 || c >= 3) continue; }
      if (this.extra.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 1.1 * 1.1)) continue;
      if (this.staffSpots.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 1.1 * 1.1)) continue;
      const v = new THREE.Vector3(x, 0, z); this.extra.push(v); return v.clone();
    }
    return preferVisible ? this.pos.clone() : null;
  }

  /** Open to the public right now? ('24h', [open, close] or null = always). */
  isOpen(hour) {
    const h = this.hours; if (!h || h === '24h') return true;
    const [a, b] = h; return a <= b ? hour >= a && hour < b : hour >= a || hour < b;
  }
}
