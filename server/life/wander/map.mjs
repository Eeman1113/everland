// wander/map.mjs: the curiosity map — everything in Everland he could come to know, and what he already knows.
//
// The universe (all real, from the town and the life's own data; nothing here is invented):
//   building  the project buildings of town.json                      → option visit:<name> (the body's own)
//   place     the named eateries, cafés, shops of town.json             → option eat:/cafe:/shop:<name> (the body's own)
//   spot      riverside, garden, park, square, bench, shrine spots, one per kind and district → a life option of wander
//   extra     places-extra.json (gym, library, clinic, bank, …)         → gym:/library:<id> (the host's own) where offered
//   stop      tram stops he has never got off at                        → the nearest building to the stop
//   recipe    home RECIPES he has never cooked                          → cook:<rid> (the home module's own)
// Known-ness comes from permanent records (memory's places and cue index, the Mind's visited buildings, the home
// module's cooking practice) at seeding, then from what he does (arrived, activityStart, read, alighted, cooked).
import { placeKey } from '../core/placekey.mjs';
import { CONFIG } from './config.mjs';

const GENERIC = new Set('the and for with from into this that your you our are was were have has had not but all any can will just more most some such than then them they their there these those what when where which while who why how its his her him she he is it of to in on at by an a or as be do so if no up out use using app web site page project simple small based data tool tools repo code html javascript python typescript css java react node api'.split(' '));
export function words(s) {
  const out = new Set();
  for (const w of String(s || '').toLowerCase().replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^a-z]+/)) if (w.length >= 4 && !GENERIC.has(w)) out.add(w);
  return out;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const SPOT_LABEL = { river: (d) => `the riverside in ${d}`, garden: (d) => `the garden paths of ${d}`, park: (d) => `the far end of ${d}`, square: (d) => `the quiet side of ${d}`, bench: (d) => `a bench in ${d}`, shrine: (d) => `the shrine steps (${d})` };

/** Build the universe once (town.json + places-extra). → { items, byKey, byId, count } */
export function buildUniverse(town, extra = []) {
  const items = [];
  const add = (it) => { if (!it.key || byKey.has(it.key)) return; items.push(it); byKey.set(it.key, it); if (it.id && !byId.has(it.id)) byId.set(it.id, it); };
  const byKey = new Map(), byId = new Map();
  const bl = (town.buildings || []).filter((b) => b?.name && Number.isFinite(b.x) && Number.isFinite(b.z));
  for (const b of bl) add({ key: `b:${placeKey(b.name)}`, type: 'building', name: b.name, id: `visit:${b.name}`, kind: 'visit', native: true, pos: { x: b.x, z: b.z }, district: b.districtName || b.district || null,
    words: [...words(`${b.name} ${b.description || ''} ${(b.topics || []).join(' ')}`)].slice(0, 12) });
  for (const p of town.places || []) {
    if (!p?.name || !['eat', 'cafe', 'shop'].includes(p.kind) || !Number.isFinite(p.x)) continue;
    add({ key: `p:${placeKey(p.name)}`, type: 'place', name: p.name, id: `${p.kind}:${p.name}`, kind: p.kind, native: true, pos: { x: p.x, z: p.z }, district: p.district || null, words: [...words(p.name)] });
  }
  const groups = new Map();
  for (const p of town.places || []) {
    if (!CONFIG.explore.spotKinds.includes(p.kind) || !Number.isFinite(p.x) || !p.district) continue;
    const k = `${p.kind}|${p.district}`;
    if (!groups.has(k) || String(p.id) < String(groups.get(k).id)) groups.set(k, p);
  }
  for (const [k, p] of [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    add({ key: `o:${p.kind}|${placeKey(p.district)}`, type: 'spot', name: SPOT_LABEL[p.kind](p.district), id: `${p.kind}:${p.id}`, kind: p.kind, native: false, placeId: p.id, pos: { x: p.x, z: p.z }, district: p.district, outdoor: true, words: [...words(`${p.kind} ${p.district}`)] });
    void k;
  }
  const XID = { gym: (x) => `gym:${x.id}`, library: (x) => `library:${x.id}` };
  for (const x of extra || []) {
    if (!x?.id || !Number.isFinite(x.x)) continue;
    add({ key: `x:${x.id}`, type: 'extra', name: x.name, id: XID[x.kind] ? XID[x.kind](x) : null, kind: x.kind, native: false, life: !!XID[x.kind], pos: { x: x.x, z: x.z }, district: x.district || null, aliases: x.aliases || [], words: [...words(`${x.name} ${x.kind}`)] });
  }
  for (const s of town.tramStops || []) {
    if (!s?.name || !Number.isFinite(s.x)) continue;
    let near = null, nd = Infinity;
    for (const b of bl) { const d = dist(s, b); if (d < nd || (d === nd && b.name < near.name)) { nd = d; near = b; } }
    add({ key: `s:${placeKey(s.id)}`, type: 'stop', name: s.name, id: near && nd <= CONFIG.explore.stopNearM ? `visit:${near.name}` : null, near: near && nd <= CONFIG.explore.stopNearM ? near.name : null, kind: 'visit', native: true, pos: { x: s.x, z: s.z }, district: null, words: [...words(s.name)] });
  }
  // name → keys (a place name from the log or a memory cue finds what it names)
  const byName = new Map();
  for (const it of items) for (const n of [it.name, ...(it.aliases || [])]) { const k = placeKey(n); if (k && !byName.has(k)) byName.set(k, it.key); }
  return { items, byKey, byId, byName, count: items.length };
}

/** The recipe part of the universe (home RECIPES). */
export function recipeItems(recipes = {}) {
  return Object.entries(recipes).map(([rid, r]) => ({ key: `r:${rid}`, type: 'recipe', name: r.name, id: `cook:${rid}`, kind: 'cook', native: false, life: true, words: [...words(r.name)] }));
}

/** Coverage by type: { building: { known, total }, … } */
export function coverage(U, recipes, known) {
  const out = {};
  for (const it of [...U.items, ...recipes]) {
    const o = out[it.type] || (out[it.type] = { known: 0, total: 0 });
    o.total++; if (known.has(it.key)) o.known++;
  }
  for (const o of Object.values(out)) o.share = o.total ? Math.round((o.known / o.total) * 1000) / 1000 : 0;
  return out;
}

/** The nearest item of the given types to a position, within maxM. */
export function nearestItem(U, pos, types, maxM = 30) {
  let best = null, bd = Infinity;
  for (const it of U.items) { if (!types.includes(it.type) || !it.pos) continue; const d = dist(pos, it.pos); if (d < bd || (d === bd && best && it.key < best.key)) { bd = d; best = it; } }
  return best && bd <= maxM ? best : null;
}
export { dist };
