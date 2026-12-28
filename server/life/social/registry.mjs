// social/registry.mjs: the canonical registry of persons (contract: "No subsystem may refer to a person not in the
// registry; new persons are created only through people.create({ …, cause })").
//
// Sources, in order: town.json npcs (ids preserved as 'n<id>', the keys of his rels book), the canon (family,
// off-island, people canonised from his memories), then persons created at run time (persisted by the social module).
// Name collisions among townspeople he has never met are resolved by computeRenames(): deterministic, and never
// touching anyone in his rels book or named in his log.

import { CANON, REL_ALIASES, REL_ALIAS_CONFIDENCE, ENTITIES, BELIEF_MISMATCH, DUPLICATE_RESOLUTION, RESERVED_FIRST, RENAME_POOL, INNER, INNER_TOWN } from './canon.mjs';
import { clamp, r2, relKey, firstOf, hashStr, normName } from './util.mjs';

const BIG5_BY_LABEL = {
  Foodie: { O: 0.6, C: 0.45, E: 0.55, A: 0.6, N: 0.45 },
  Active: { O: 0.55, C: 0.55, E: 0.65, A: 0.55, N: 0.4 },
  Sociable: { O: 0.55, C: 0.5, E: 0.75, A: 0.65, N: 0.45 },
  Quiet: { O: 0.5, C: 0.6, E: 0.3, A: 0.6, N: 0.55 },
  'Curious shopper': { O: 0.7, C: 0.45, E: 0.55, A: 0.55, N: 0.45 },
};
const AGE_BY_OCC = {
  student: [15, 21], retiree: [66, 84], factory: [24, 62], commute: [23, 60], food: [22, 58], garden: [30, 68], shop: [25, 66],
  station: [22, 60], centre: [25, 62], homemaker: [28, 70], visitor: [20, 70],
};
const occKey = (n) => {
  const id = n.occupation?.id || '', w = n.occupation?.work || '';
  if (/student/.test(id)) return 'student';
  if (/retiree/.test(id)) return 'retiree';
  if (/homemaker/.test(id)) return 'homemaker';
  if (/visitor/.test(id)) return 'visitor';
  return AGE_BY_OCC[w] ? w : 'commute';
};
const genderOfModel = (m, id) => (/female/.test(m || '') ? 'f' : /male/.test(m || '') ? 'm' : hashStr(`gender|${id}`) % 2 ? 'f' : 'm');
const SEED_YEAR = 2026;

/**
 * computeRenames(town, { protectedIds:Set<number>, metNames:Set<string> }) → [{ id, from, to, reason }]
 * Renames a townsperson only when they are not protected (in his rels or named in his log) and
 *   (a) their full name duplicates someone else's, or (b) their first name is one of the inner circle's/canonised.
 */
export function computeRenames(town, { protectedIds = new Set(), metNames = new Set() } = {}) {
  const npcs = (town?.npcs || []).filter((n) => n && n.id != null).slice().sort((a, b) => a.id - b.id);
  const byName = new Map();
  for (const n of npcs) { const a = byName.get(n.name) || []; a.push(n); byName.set(n.name, a); }
  const keep = new Set(protectedIds);
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    const prot = list.filter((n) => protectedIds.has(n.id));
    if (prot.length) continue;                          // the one in his rels keeps it
    const res = DUPLICATE_RESOLUTION[name];
    keep.add(res ? res.keep : list[0].id);
  }
  for (const n of npcs) if (metNames.has(n.name) && (byName.get(n.name) || []).length === 1) keep.add(n.id);
  const used = new Set(npcs.map((n) => firstOf(n.name)));
  for (const c of CANON) if (c.name) used.add(firstOf(c.name));
  const taken = new Set(npcs.map((n) => n.name));
  const out = [];
  for (const n of npcs) {
    if (keep.has(n.id)) continue;
    const dup = (byName.get(n.name) || []).length > 1;
    const first = firstOf(n.name);
    const reserved = RESERVED_FIRST.includes(first);
    if (!dup && !reserved) continue;
    const g = genderOfModel(n.model, n.id), pool = RENAME_POOL[g];
    const sur = n.name.split(' ').slice(1).join(' ');
    let k = hashStr(`rename|${n.id}`) % pool.length, to = null;
    for (let i = 0; i < pool.length * 2; i++) {
      const cand = `${pool[(k + i) % pool.length]} ${sur}`;
      if (!taken.has(cand) && !used.has(firstOf(cand))) { to = cand; break; }
    }
    if (!to) continue;
    taken.add(to); used.add(firstOf(to));
    const res = DUPLICATE_RESOLUTION[n.name];
    out.push({ id: n.id, from: n.name, to, reason: dup ? `duplicate full name "${n.name}"${res ? ` — kept by n${res.keep}: ${res.why}` : ''}` : `first name "${first}" is reserved for ${first === 'Omar' ? 'Omar Takahashi' : first === 'Takumi' ? 'Takumi Hayashi' : first === 'Lena' ? 'Lena Watanabe' : 'a canonised person'}; never met him/her` });
  }
  return out;
}

export function createRegistry({ town, rng, renames = [], created = [], patches = {}, rings = {}, onCreate = null } = {}) {
  const people = new Map();
  const nameIndex = new Map();     // normalised full name / alias → [ids]
  const firstIndex = new Map();    // normalised first name → [ids]
  const renameById = new Map(renames.map((r) => [r.id, r]));
  const placesByName = new Map((town?.places || []).filter((p) => p.name).map((p) => [p.name, p]));

  const index = (p) => {
    const keys = new Set([p.name, ...(p.aliases || [])].filter(Boolean).map(normName));
    for (const k of keys) { const a = nameIndex.get(k) || []; if (!a.includes(p.id)) a.push(p.id); nameIndex.set(k, a); }
    if (p.name) { const f = normName(firstOf(p.name)); const a = firstIndex.get(f) || []; if (!a.includes(p.id)) a.push(p.id); firstIndex.set(f, a); }
  };
  const add = (p) => { people.set(p.id, p); index(p); return p; };

  // ---- town.json
  for (const n of (town?.npcs || [])) {
    if (!n || n.id == null) continue;
    const id = `n${n.id}`, rn = renameById.get(n.id), inner = INNER_TOWN[id];
    const ok = occKey(n), [a0, a1] = AGE_BY_OCC[ok];
    const age = a0 + Math.floor(rng.u('social', 'age', id) * (a1 - a0 + 1));
    const doy = 1 + Math.floor(rng.u('social', 'birthday', id) * 365);
    const born = inner?.born || { y: SEED_YEAR - age - 1, ...mdOf(doy) };
    const base = BIG5_BY_LABEL[n.personality?.label] || BIG5_BY_LABEL.Quiet;
    const big5 = inner?.big5 || Object.fromEntries(Object.entries(base).map(([k, v]) => [k, r2(clamp(v + rng.normal(0, 0.08, 'social', 'big5', id, k), 0.05, 0.95))]));
    const wp = n.work ? { name: n.work.name || null, placeId: n.work.name && placesByName.get(n.work.name)?.id || null, x: n.work.x, z: n.work.z } : null;
    add({
      id, npc: n.id, name: rn ? rn.to : n.name, origName: rn ? n.name : undefined, kind: 'townsperson', gender: inner?.gender || genderOfModel(n.model, n.id),
      born, occupation: n.occupation?.label || 'Resident', occ: n.occupation?.id || null, workKind: n.occupation?.work || null,
      shift: Array.isArray(n.occupation?.shift) ? n.occupation.shift.slice() : null, workplace: wp,
      home: { district: n.home?.district || null, x: n.home?.x, z: n.home?.z },
      personality: { label: n.personality?.label || null, ...big5 },
      household: inner?.household || { size: 1 + Math.floor(rng.u('social', 'household', id) * (ok === 'homemaker' ? 4 : ok === 'retiree' ? 2 : 3)), members: [] },
      contact: inner?.contact || {}, beliefMismatch: BELIEF_MISMATCH[id],
      created: { t: 0, cause: rn ? `town.json at genesis; renamed at migration (${rn.reason})` : 'town.json at genesis' },
    });
  }
  // ---- canon
  for (const c of CANON) {
    const home = c.home?.sameAs ? { ...(people.get(c.home.sameAs)?.home || {}), sameAs: c.home.sameAs } : c.home;
    add({
      id: c.id, name: c.name, displayName: c.displayName, nameKnown: c.nameKnown !== false, aliases: c.aliases || [], kind: c.kind, relation: c.relation,
      gender: c.gender || null, born: c.born, occupation: c.occupation, workplace: c.workplace || null, home, household: c.household,
      personality: { label: null, ...c.big5 }, contact: c.contact || {}, traits: c.traits, hours: c.hours, regularAt: c.regularAt, likes: c.likes, staff: c.staff,
      created: { t: 0, cause: c.cause }, evidence: c.evidence,
    });
  }
  // ---- created at run time (persisted)
  for (const p of created) add({ ...p });
  for (const [id, patch] of Object.entries(patches)) { const p = people.get(id); if (p) Object.assign(p, patch); }

  const ringOf = (id) => rings[id] || (INNER.includes(id) ? 'inner' : null);

  const api = {
    get: (id) => people.get(api.canonId(id)) || null,
    has: (id) => people.has(api.canonId(id)),
    all: () => [...people.values()],
    ids: () => [...people.keys()],
    /** 'n6' | 6 | 'p:hana florist owner' | 'Lena Watanabe' → canonical person id (or the input when unknown). */
    canonId(x) {
      if (x == null) return null;
      if (typeof x === 'number' || /^\d+$/.test(String(x))) return `n${x}`;
      const s = String(x);
      if (people.has(s)) return s;
      if (REL_ALIASES[s]) return REL_ALIASES[s];
      if (s.startsWith('p:') || /^n\d+$/.test(s)) return s;
      const hit = nameIndex.get(normName(s));
      return hit && hit.length === 1 ? hit[0] : s;
    },
    /** Resolve one of his rels keys: { id?, entity?, confidence } — every key resolves to something. */
    resolveRel(key, rel) {
      if (ENTITIES[key]) return { entity: { key, ...ENTITIES[key] }, confidence: 'certain' };
      const id = REL_ALIASES[key] || key;
      if (people.has(id)) return { id, confidence: REL_ALIAS_CONFIDENCE[key] || 'certain' };
      if (rel?.name) { const f = api.find(rel.name); if (f) return { id: f, confidence: 'name' }; }
      return { id: null, confidence: 'none' };
    },
    /** Find by spoken name. Full names first, then a first name that is unique (or preferred among `prefer` ids). */
    find(name, { prefer = [] } = {}) {
      if (!name) return null;
      const full = nameIndex.get(normName(name));
      if (full?.length === 1) return full[0];
      if (full?.length > 1) return full.find((id) => prefer.includes(id)) || full[0];
      const f = firstIndex.get(normName(firstOf(name)));
      if (!f) return null;
      const pref = f.filter((id) => prefer.includes(id));
      if (pref.length) return pref[0];
      const inner = f.filter((id) => ringOf(id) === 'inner');
      if (inner.length === 1) return inner[0];
      return f.length === 1 ? f[0] : null;
    },
    displayName(id) { const p = api.get(id); return p ? (p.name || p.displayName || id) : String(id); },
    first(id) { const p = api.get(id); return p?.name ? firstOf(p.name).replace(/^(Mr|Mrs|Ms)\.$/, p.name) : (p?.displayName || String(id)); },
    npcIdOf(id) { const p = api.get(id); return p?.npc ?? null; },
    ring: ringOf,
    setRing(id, ring) { rings[api.canonId(id)] = ring; },
    rings: () => ({ ...rings }),
    inner: () => api.all().filter((p) => ringOf(p.id) === 'inner').map((p) => p.id),
    ageAt(id, date) {
      const p = api.get(id); if (!p?.born || !date) return null;
      let a = date.year - p.born.y; if (date.month < p.born.m || (date.month === p.born.m && date.dom < p.born.d)) a--; return a;
    },
    /** contract: people.create({ …, cause }) — the only way a new person enters the world. */
    create(rec, t = 0) {
      if (!rec || !rec.cause) throw new Error('people.create: cause required');
      const name = rec.name ? String(rec.name).slice(0, 40) : null;
      let id = rec.id || (name ? relKey(name) : `p:unnamed-${hashStr(JSON.stringify(rec)) % 1e6}`);
      if (people.has(id)) return people.get(id);
      const p = { kind: 'canonised', born: null, occupation: null, workplace: null, home: { district: null }, household: { size: 1, members: [] }, personality: { label: null, O: 0.5, C: 0.5, E: 0.5, A: 0.5, N: 0.5 }, contact: {}, ...rec, id, name, created: { t: r2(t), cause: rec.cause } };
      delete p.cause;
      add(p); created.push(p);
      onCreate?.(p);
      return p;
    },
    patch(id, patchObj) { const cid = api.canonId(id); const p = people.get(cid); if (!p) return null; patches[cid] = { ...(patches[cid] || {}), ...patchObj }; Object.assign(p, patchObj); return p; },
    persisted: () => ({ created, patches, rings }),
    entities: () => ({ ...ENTITIES }),
  };
  return api;
}

function mdOf(doy) {
  const ml = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let d = doy, m = 0; while (m < 11 && d > ml[m]) { d -= ml[m]; m++; }
  return { m: m + 1, d };
}
