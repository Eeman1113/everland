// economy/places.mjs: the canonical extra places (clinic, hospital, pharmacy, supermarket, konbini, bank, post office,
// petrol, library, gym, city hall, Kazuo's workshop) derived from the REAL 3D town data, plus opening-hours helpers.
//
//   node server/life/economy/places.mjs          → (re)writes server/life/data/places-extra.json
//   import { loadExtraPlaces, isOpen } from './places.mjs'
//
// Where every position comes from (nothing is invented; see `derivedFrom` on each record):
//   - src/data/infrastructure.js FACILITIES: the civic buildings the browser town builds (hospital, clinic, pharmacy,
//     supermarket, library, sports hall & gym, city hall, the apartment block with the ground-floor "MACHI MART").
//     The point is the builder's door: plot centre + (d/2 + 0.8) along the front (Civic.js userData.door, rot = yaw of
//     the front: 0 south, π north, π/2 east, −π/2 west).
//   - src/world/World.js marketBlocks(): ten anonymous commercial buildings (Kenney city-kit "commercial/building-*")
//     on the back rows of the Market District at z = ±21, x = −82, −72, −62, −42, −32 (x ≈ −52 skipped for the tram
//     stop). They carry no name and no project, so the kinds the town lacks are canonised in them: the bank, the post
//     office, Kazuo's workshop and the petrol stand. The point is the building centre (the lot, never the road).
//   - Kinds the town has no building for and that are NOT created: a laundromat (none exists; laundry stays at home).
// Every point is checked against layout.js: inside LAND (not the sea) and ≥ ROAD_W/2 + WALK_W from every road
// centreline (not on a carriageway or pavement).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
export const DATA_FILE = path.resolve(HERE, '../data/places-extra.json');

const r1 = (x) => Math.round(x * 10) / 10;

function districtOf(DISTRICTS, x, z) {
  for (const d of DISTRICTS) {
    if (d.circle) { if (Math.hypot(x - d.circle[0], z - d.circle[1]) < d.circle[2]) return d.name; }
    else if (x >= d.rect[0] && x <= d.rect[2] && z >= d.rect[1] && z <= d.rect[3]) return d.name;
  }
  return 'the edge of town';
}
function segDist(px, pz, [ax, az], [bx, bz]) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  const k = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)) : 0;
  return Math.hypot(px - (ax + dx * k), pz - (az + dz * k));
}

// Opening hours: { default: [[open, close], …], sat?, sun?, holiday? } in local hours; closedDays: dow (0 = Sunday);
// closedDates: 'MM-DD' (New Year etc.). Japanese norms for each kind; facility hours from infrastructure.js win.
const H = (a, b) => [[a, b]];
const NEW_YEAR = ['12-31', '01-01', '01-02', '01-03'];

/** The spec: which real building each canonical place sits in, and what it offers. */
function spec(F) {
  const fac = (id) => { const f = F.find((x) => x.id === id); if (!f) throw new Error(`places: facility ${id} missing from infrastructure.js`); return f; };
  const hrs = (f) => (f.hours === '24h' ? H(0, 24) : H(f.hours[0], f.hours[1]));
  return [
    { id: 'hospital', kind: 'hospital', from: { facility: 'hospital' }, name: () => fac('hospital').name,
      hours: () => ({ default: H(8.5, 11.5) }), closedDays: [0], closedDates: NEW_YEAR, emergency24h: true,
      services: { outpatient: true, emergency: true, pharmacyOutside: true, card: true },
      note: 'outpatient reception mornings (Japanese hospital norm); emergency 24 h' },
    { id: 'clinic', kind: 'clinic', from: { facility: 'clinic' }, name: () => fac('clinic').name,
      hours: () => ({ default: hrs(fac('clinic')), sat: H(8.5, 12.5) }), closedDays: [0], closedDates: NEW_YEAR, closedOnHolidays: true,
      services: { outpatient: true, cash: true } },
    { id: 'pharmacy', kind: 'pharmacy', from: { facility: 'pharmacy' }, name: () => fac('pharmacy').name,
      hours: () => ({ default: hrs(fac('pharmacy')), sat: H(9, 13) }), closedDays: [0], closedDates: NEW_YEAR, closedOnHolidays: true,
      services: { prescriptions: true, otc: true, card: true }, sells: ['pharmacy', 'drugstore'] },
    { id: 'supermarket', kind: 'supermarket', from: { facility: 'supermarket' }, name: () => fac('supermarket').name,
      hours: () => ({ default: hrs(fac('supermarket')) }), closedDays: [], closedDates: ['01-01'],
      services: { atm: { fee: 'partner', hours: { default: H(9, 21) } }, card: true, qr: true }, sells: ['supermarket'],
      note: 'ATM corner by the entrance (Japanese supermarket norm)' },
    { id: 'konbini', kind: 'konbini', from: { facility: 'apartments-hamabe-1', variant: 2, sign: 'まちの店 MACHI MART' }, name: () => 'Machi Mart',
      hours: () => ({ default: H(7, 23) }), closedDays: [], closedDates: [],
      services: { atm: { fee: 'partner', hours: { default: H(7, 23) } }, billPay: true, post: true, card: true, qr: true, ic: true, scooterInsurance: true },
      sells: ['konbini'],
      note: 'the ground-floor shop of Hamabe Heights A (Civic.js apartment variant 2, sign まちの店 MACHI MART); hashStr(id) % 3 = 2' },
    { id: 'library', kind: 'library', from: { facility: 'library' }, name: () => fac('library').name,
      hours: () => ({ default: hrs(fac('library')) }), closedDays: [1], closedDates: ['12-29', '12-30', ...NEW_YEAR], services: { borrow: true } },
    { id: 'gym', kind: 'gym', from: { facility: 'sports-hall' }, name: () => fac('sports-hall').name,
      hours: () => ({ default: hrs(fac('sports-hall')) }), closedDays: [], closedDates: NEW_YEAR, services: { gym: true, visitFee: 400 } },
    { id: 'city-hall', kind: 'cityHall', from: { facility: 'city-hall' }, name: () => fac('city-hall').name,
      hours: () => ({ default: hrs(fac('city-hall')) }), closedDays: [0, 6], closedDates: ['12-29', '12-30', ...NEW_YEAR], closedOnHolidays: true,
      services: { taxCounter: true, nhiCounter: true, pensionCounter: true, billPay: true } },
    // ---- kinds the town lacks, canonised in the anonymous Market District back blocks (World.js marketBlocks)
    { id: 'bank', kind: 'bank', from: { block: [-32, -21] }, name: () => 'Everland Shinkin Bank',
      hours: () => ({ default: H(9, 15) }), closedDays: [0, 6], closedDates: ['12-31', '01-01', '01-02', '01-03'], closedOnHolidays: true,
      services: { counter: true, bankbook: true, billPay: true, atm: { fee: 'own', hours: { default: H(8, 21), sat: H(9, 19), sun: H(9, 19), holiday: H(9, 19) } } },
      note: 'his bank: a shinkin (local co-operative bank) branch by the station end of the shōtengai' },
    { id: 'post-office', kind: 'post', from: { block: [-42, -21] }, name: () => 'Everland Post Office',
      hours: () => ({ default: H(9, 17) }), closedDays: [0, 6], closedDates: ['12-31', '01-01', '01-02', '01-03'], closedOnHolidays: true,
      services: { post: true, billPay: true, atm: { fee: 'partner', hours: { default: H(8.75, 19), sat: H(9, 17), sun: H(9, 17), holiday: H(9, 17) } } } },
    { id: 'workshop:kazuo', kind: 'workshop', from: { block: [-82, 21] }, name: () => "Kazuo's workshop", owner: 'kazuo',
      hours: () => ({ default: H(9, 18.5), sun: H(10, 16) }), closedDays: [2], closedDates: ['12-30', ...NEW_YEAR],
      services: { scooterRepair: true, bicycleRepair: true, scooterInsurance: true, cash: true },
      note: 'scooter & bicycle repair (his memories: Kazuo the mechanic, the scooter deal on day 238); corner lot by Nishi-dōri' },
    { id: 'petrol', kind: 'petrol', from: { block: [-32, 21] }, name: () => 'Minami-dōri Service Station',
      hours: () => ({ default: H(7, 20) }), closedDays: [], closedDates: ['01-01'],
      services: { fuel: true, kerosene: true, card: true, cash: true }, sells: ['petrol'],
      note: 'no forecourt canopy exists in the 3D town; the stand is canonised in the commercial lot on Minami-dōri, the nearest main road' },
  ];
}

/** Rebuild the records from the browser town's data (pure; no file writes). */
export async function buildExtraPlaces() {
  const layout = await import(path.join(ROOT, 'src/data/layout.js'));
  const infra = await import(path.join(ROOT, 'src/data/infrastructure.js'));
  const { DISTRICTS, ROADS, LAND, ROAD_W, WALK_W, SHOTENGAI } = layout;
  const F = infra.FACILITIES;
  const minRoad = ROAD_W / 2 + WALK_W;
  // World.js marketBlocks(): keys and lots, replicated exactly (rows z −21 / +21, x −82..−32 step 10, |x+50| < 8 skipped)
  const keys = ['building-a', 'building-b', 'building-d', 'building-f', 'building-g', 'building-h', 'building-k', 'building-c'];
  const blocks = []; let i = 0;
  for (const zRow of [-21, 21]) for (let x = -82; x < -28; x += 10) { if (Math.abs(x + 50) < 8) continue; blocks.push({ x, z: zRow, model: `commercial/${keys[i++ % keys.length]}` }); }

  const out = [];
  for (const s of spec(F)) {
    let x, z, derivedFrom;
    if (s.from.facility) {
      const f = F.find((q) => q.id === s.from.facility);
      const p = f.plot, k = p.d / 2 + 0.8;
      x = p.x + Math.sin(p.rot) * k; z = p.z + Math.cos(p.rot) * k;
      derivedFrom = { source: 'src/data/infrastructure.js', facility: f.id, facilityName: f.name, plot: { ...p }, point: 'door', ...(s.from.sign ? { sign: s.from.sign } : {}) };
    } else {
      const [bx, bz] = s.from.block;
      const b = blocks.find((q) => q.x === bx && q.z === bz);
      if (!b) throw new Error(`places: no market back block at ${bx},${bz}`);
      x = b.x; z = b.z;
      derivedFrom = { source: 'src/world/World.js marketBlocks()', model: b.model, lot: [b.x, b.z], point: 'building centre' };
    }
    x = r1(x); z = r1(z);
    // validity: on land, off every road and pavement, off the shōtengai street
    const inLand = x > LAND.minX && x < LAND.maxX && z > LAND.minZ && z < LAND.maxZ;
    const road = Math.min(...ROADS.map((r) => segDist(x, z, r.a, r.b)));
    const onShotengai = x > SHOTENGAI.minX && x < SHOTENGAI.maxX && Math.abs(z - SHOTENGAI.z) < SHOTENGAI.halfW;
    if (!inLand || road < minRoad || onShotengai) throw new Error(`places: ${s.id} at ${x},${z} is not on a lot (land ${inLand}, road ${road.toFixed(1)} m, shōtengai ${onShotengai})`);
    out.push({
      id: s.id, kind: s.kind, name: s.name(), x, z, district: districtOf(DISTRICTS, x, z), indoors: true,
      hours: s.hours(), closedDays: s.closedDays, closedDates: s.closedDates, ...(s.closedOnHolidays ? { closedOnHolidays: true } : {}),
      ...(s.emergency24h ? { emergency24h: true } : {}), services: s.services, ...(s.sells ? { sells: s.sells } : {}),
      ...(s.owner ? { owner: s.owner } : {}), derivedFrom: { ...derivedFrom, roadClearanceM: r1(road) }, ...(s.note ? { note: s.note } : {}),
    });
  }
  return { version: 1, generatedFrom: ['src/data/infrastructure.js', 'src/data/layout.js', 'src/world/World.js#marketBlocks'], notCreated: { laundromat: 'the town has none; laundry stays at home' }, places: out };
}

let cache = null;
/** The canonical extra places (reads the generated JSON; falls back to nothing if it is missing). */
export function loadExtraPlaces(file = DATA_FILE) {
  if (cache && cache.file === file) return cache.places;
  let places = [];
  try { places = JSON.parse(fs.readFileSync(file, 'utf8')).places || []; } catch { places = []; }
  cache = { file, places };
  return places;
}

/** Hour ranges for the day `d` (a calendar.day() record) from an hours table. */
export function rangesFor(hours, d) {
  if (!hours) return [];
  if (d.isHoliday && hours.holiday) return hours.holiday;
  if (d.dow === 0 && hours.sun) return hours.sun;
  if (d.dow === 6 && hours.sat) return hours.sat;
  return hours.default || [];
}
/** Is place (or one of its services, e.g. 'atm') open at t? `day` = calendar.day(gameDay). */
export function isOpen(place, t, calendar, service = null) {
  if (!place) return false;
  const d = calendar.day(Math.floor(t / 24) + 1), h = t - Math.floor(t / 24) * 24;
  const mmdd = d.date.slice(5);
  if ((place.closedDates || []).includes(mmdd)) return false;
  const svc = service ? place.services?.[service] : null;
  if (service && !svc) return false;
  if (!svc || !svc.hours) {
    if ((place.closedDays || []).includes(d.dow)) return false;
    if (place.closedOnHolidays && d.isHoliday) return false;
  }
  const ranges = rangesFor(svc?.hours || place.hours, d);
  return ranges.some(([a, b]) => h >= a && h < b);
}

// ---- CLI: regenerate the data file
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const data = await buildExtraPlaces();
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 1) + '\n');
  for (const p of data.places) console.log(`${p.id.padEnd(16)} ${p.kind.padEnd(12)} ${p.name.padEnd(34)} (${p.x}, ${p.z}) ${p.district}  ← ${p.derivedFrom.facility || p.derivedFrom.model}`);
  console.log(`wrote ${path.relative(ROOT, DATA_FILE)} (${data.places.length} places)`);
}
