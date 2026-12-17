// =====================================================================================================
// townExport.js — the 3D town flattened into server/town.json for the always-on resident server
// (format: server/TOWN_FORMAT.md). Dev-only: `await __lala.exportTown()` on `npm run dev`.
// =====================================================================================================
import { DISTRICT_INFO } from '../data/layout.js';
import { districtName } from './Body.js';

const r1 = (v) => Math.round(v * 10) / 10;
const NPC_COUNT = 110; // every graphics preset spawns at least this many citizens (ids are stable)

export function buildTown(game) {
  const w = game.world, P = w.pois, res = game.resident, places = [];
  const add = (kind, arr, { named = false, indoors = false } = {}) => (arr || []).forEach((p, i) => {
    if (!p?.pos) return;
    const id = named && p.name ? `${kind}:${p.name}` : `${kind}#${i}`;
    places.push({ id, kind, name: p.name || null, x: r1(p.pos.x), z: r1(p.pos.z), district: districtName(p.pos.x, p.pos.z), indoors, ...(p.face !== undefined ? { face: +p.face.toFixed(3) } : {}) });
  });
  add('eat', P.food, { named: true, indoors: true }); add('cafe', P.cafe, { named: true, indoors: true }); add('shop', P.shop, { named: true, indoors: true });
  for (const k of ['yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river']) add(k, P[k]);
  add('beach', (P.beach || []).filter((s, i) => i % 3 === 0)); // a sample of the sand is plenty
  const buildings = w.projectBuildings.map((b) => ({ name: b.project.name, district: b.district, districtName: DISTRICT_INFO[b.district]?.name || '', x: r1(b.door.x), z: r1(b.door.z),
    description: b.project.description || null, language: b.project.language || null, topics: b.project.topics || [], created: b.project.created || null, website: b.project.website || null }));
  for (const f of w.factories) buildings.push({ name: f.project.name, district: 'industrial', districtName: 'Industrial District', x: r1(f.gate.x), z: r1(f.gate.z),
    description: f.project.description, language: null, topics: f.project.topics || [], created: f.project.year || null, website: f.project.website || null, featured: true });
  const tramStops = P.tramStop.map((s) => ({ id: s.id, name: s.name, line: s.line, x: r1(s.pos.x), z: r1(s.pos.z) }));
  const a = res?.agent;
  const resident = a ? {
    homeIdx: res.homeIdx, home: { x: r1(a.home.pos.x), z: r1(a.home.pos.z), district: districtName(a.home.pos.x, a.home.pos.z) },
    work: { name: res.cafeName, kind: a.occupation.work, title: res.job.title, placeKind: res.job.kindOfPlace, x: r1(a.workPoi.pos.x), z: r1(a.workPoi.pos.z),
      shift: res.job.shift, daysOff: res.job.daysOff, wagePerHour: res.job.wagePerHour, spot: a.workSpot ? { x: r1(a.workSpot.x), z: r1(a.workSpot.z) } : null },
    model: a.model,
  } : null;
  const npcs = game.agents.agents.filter((b) => !b.resident && b.id < NPC_COUNT).map((b) => ({
    id: b.id, name: b.name,
    occupation: { id: b.occupation.id, label: b.occupation.label, work: b.occupation.work, shift: b.occupation.shift },
    personality: { id: b.personality.id, label: b.personality.label, prefers: b.personality.prefers },
    home: b.home?.pos ? { x: r1(b.home.pos.x), z: r1(b.home.pos.z), district: districtName(b.home.pos.x, b.home.pos.z) } : null,
    work: b.workPoi?.pos ? { name: b.workPoi.name || b.workPoi.project?.name || (b.workPoi.factory ? b.workPoi.factory.project.name : null), x: r1(b.workPoi.pos.x), z: r1(b.workPoi.pos.z) } : null,
    sleepAt: +b.sleepAt.toFixed(2), wakeAt: +b.wakeAt.toFixed(2), homeBy: +b.homeBy.toFixed(2), lunchAt: +b.lunchAt.toFixed(2), model: b.model,
  }));
  return { version: 1, exportedAt: new Date().toISOString(), places, buildings, tramStops, resident, npcs };
}

export async function exportTown(game) {
  const town = buildTown(game);
  const res = await fetch('/api/town-export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(town) });
  return res.json();
}
