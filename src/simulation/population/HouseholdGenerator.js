// =====================================================================================================
// HouseholdGenerator.js — fills the town's homes with households (persistent, deterministic).
//
// Each home POI has a capacity (houses 3, the old apartment block 10, district cottages 2, new apartment
// blocks from world.pois.apartment use capacity.residents / cap). Owner rule: every house / cottage / flat holds
// at most 3 residents; apartment blocks are split into ceil(cap / 3) flats of ≤ 3.
// A household's id, members, names and ages come from a generator seeded by the home's *position*, so
// adding a new building elsewhere never reshuffles the existing residents across reloads.
// =====================================================================================================
import { rng } from '../../world/procedural/kit.js';
import { GIVEN, FAMILY } from '../../data/citizens.js';
import { bandOf } from './Demographics.js';

const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const HOME_MAX = 3; // residents per house / cottage / flat
const b36 = (n) => (n >>> 0).toString(36).padStart(6, '0').slice(-6);

// household templates: [weight, minSize, build(r) → member ages]
const ADULT = (r, lo = 26, hi = 58) => Math.floor(lo + r() * (hi - lo));
const KID = (r, lo = 0, hi = 17) => Math.floor(lo + r() * (hi - lo + 1));
const TEMPLATES = [
  [16, 1, (r) => [ADULT(r, 22, 64)]],                                                    // single adult
  [15, 2, (r) => { const a = ADULT(r, 24, 62); return [a, Math.max(19, a + Math.floor(r() * 9) - 4)]; }], // couple
  [26, 3, (r) => { const a = ADULT(r, 28, 50), n = 1 + Math.floor(r() * 3); return [a, a + Math.floor(r() * 7) - 3, ...Array.from({ length: n }, () => KID(r, 0, Math.min(17, a - 20)))]; }], // couple + kids
  [7, 2, (r) => { const a = ADULT(r, 25, 50), n = 1 + Math.floor(r() * 2); return [a, ...Array.from({ length: n }, () => KID(r, 0, Math.min(17, a - 19)))]; }], // single parent
  [11, 2, (r) => { const a = ADULT(r, 66, 84); return [a, a + Math.floor(r() * 7) - 3]; }],   // retired couple
  [6, 1, (r) => [ADULT(r, 68, 90)]],                                                       // retiree living alone
  [6, 4, (r) => { const a = ADULT(r, 32, 48); return [a, a + 2, KID(r, 0, 12), ADULT(r, 66, 85)]; }], // three generations
  [5, 2, (r) => [ADULT(r, 18, 24), ADULT(r, 18, 24), ...(r() < 0.5 ? [ADULT(r, 18, 25)] : [])]], // students sharing
];

export class HouseholdGenerator {
  /** homes: [{ poi, cap, kind }] · opts.occupancy (0..1) share of capacity actually lived in · opts.scale population multiplier */
  static generate(homes, { seed = 2026, occupancy = 0.9 } = {}) {
    const households = [];
    // one entry per address: a building registered twice (e.g. in pois.home and pois.apartment) is one home
    const byAddr = new Map();
    for (const h of homes) {
      const addr = `${Math.round(h.poi.pos.x * 2)}:${Math.round(h.poi.pos.z * 2)}`, o = byAddr.get(addr);
      if (!o || h.cap > o.cap || (h.kind === 'apartment' && o.kind !== 'apartment')) byAddr.set(addr, h);
    }
    for (const h of byAddr.values()) {
      const key = `${h.kind}:${Math.round(h.poi.pos.x * 2)}:${Math.round(h.poi.pos.z * 2)}`;
      const base = (hashStr(key) ^ seed) >>> 0, r = rng(base); r(); r();
      // flats: an apartment block holds several small households
      // owner rule: a home (house, cottage, project building, one flat) holds at most HOME_MAX residents
      const multi = h.kind === 'apartment' || h.cap > 5;
      const flats = Math.max(h.poi.capacity?.households || 0, multi ? Math.max(1, Math.ceil(h.cap / HOME_MAX)) : 1);
      let left = Math.max(1, Math.min(multi ? flats * HOME_MAX : HOME_MAX, Math.round(h.cap * occupancy + (r() - 0.5))));
      for (let f = 0; f < flats && left > 0; f++) {
        if (r() > occupancy + 0.08) continue; // a vacant flat / cottage
        const room = Math.min(HOME_MAX, flats > 1 ? Math.min(left, Math.ceil(h.cap / flats)) : left);
        const fit = TEMPLATES.filter((t) => t[1] <= room);
        let tot = 0; for (const t of fit) tot += t[0];
        let k = r() * tot, tpl = fit[0]; for (const t of fit) { k -= t[0]; if (k <= 0) { tpl = t; break; } }
        const ages = tpl[2](r).slice(0, room).map((x) => Math.max(0, Math.min(95, x)));
        const family = FAMILY[Math.floor(r() * FAMILY.length)];
        const hid = `hh-${b36(base + f * 7919)}`;
        const members = ages.map((age, i) => ({
          uid: `${hid}-${i}`, age, band: bandOf(age), family, given: GIVEN[Math.floor(r() * GIVEN.length)],
          role: age < 18 ? 'child' : age >= 66 && ages.some((x) => x < 66 && x >= 18) ? 'grandparent' : 'adult',
          seed: Math.floor(r() * 1e9),
        }));
        const adults = members.filter((m) => m.role !== 'child');
        for (const m of members) if (m.role === 'child') m.guardian = (adults[0] || members[0]).uid;
        households.push({ id: hid, home: h.poi, homeKind: h.kind, members, budget: Math.floor(200 + r() * 800), tenure: r() < 0.55 ? 'owner' : 'renter' });
        left -= members.length;
      }
    }
    households.capacity = [...byAddr.values()].reduce((n, h) => n + (h.kind === 'apartment' || h.cap > 5 ? h.cap : Math.min(HOME_MAX, h.cap)), 0);
    households.homes = byAddr.size;
    return households;
  }
}
