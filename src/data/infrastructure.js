// =====================================================================================================
// infrastructure.js — everland's public services, utilities, logistics and new housing (facility registry).
//
// Shared contract: research/INFRA_CONTRACT.md. One entry per facility:
//   { id, kind, name, jp, district, plot: { x, z, w, d, rot }, capacity: { staff, visitors, ... },
//     hours: [open, close] | '24h', priority: 'P0' | 'P1' | 'P2', variant?, existing?, rota? }
// plot: footprint centre (world m), w = frontage width (builder local x), d = depth (local z), rot = yaw of
// the front (+z local): 0 = faces south, π = north, π/2 = east, −π/2 = west.
// `existing` facilities reuse a building that is already in the world (no new model is placed).
// Most plots sit on the southern reclamation (layout.js LAND): row N z 229–315, row S z 329–415 between
// the avenues Hama-nishi (x −230), Gakuen (−116), Shiyakusho (0, tram line 3), Minato (116), Minato-higashi
// (230); Shimin-dōri (z 322) between the rows, the coastal Kaigan-dōri (z 422) and the harbour quay beyond.
// Capacities are sized for a compact island town (a few hundred residents), not a metro.
// =====================================================================================================
const N = Math.PI, E = Math.PI / 2, W = -Math.PI / 2, S = 0;

export const FACILITIES = [
  // ---------------------------------------------------------------- P0 — health, safety, education, civic
  { id: 'hospital', kind: 'hospital', name: 'Everland General Hospital', jp: 'えばーらんど総合病院', district: 'medical',
    plot: { x: 60, z: 255, w: 46, d: 32, rot: N }, capacity: { staff: 40, visitors: 30, beds: 36 }, hours: '24h', rota: true, priority: 'P0' },
  { id: 'clinic', kind: 'clinic', name: 'Minami Family Clinic', jp: '南ファミリークリニック', district: 'medical',
    plot: { x: 21, z: 246, w: 16, d: 14, rot: W }, capacity: { staff: 6, visitors: 10 }, hours: [8.5, 18], priority: 'P0' },
  { id: 'pharmacy', kind: 'pharmacy', name: 'Aoba Pharmacy', jp: 'あおば薬局', district: 'civic',
    plot: { x: -17, z: 304, w: 12, d: 10, rot: E }, capacity: { staff: 3, visitors: 6 }, hours: [9, 19], priority: 'P0' },
  { id: 'fire-station', kind: 'fireStation', name: 'Everland Fire Station', jp: '消防署', district: 'medical',
    plot: { x: 82, z: 300, w: 26, d: 20, rot: S }, capacity: { staff: 12, visitors: 2, engines: 2, ambulances: 1 }, hours: '24h', rota: true, priority: 'P0' },
  { id: 'police-station', kind: 'policeStation', name: 'Everland Police Station', jp: '警察署', district: 'medical',
    plot: { x: 30, z: 303, w: 22, d: 16, rot: S }, capacity: { staff: 14, visitors: 4, cars: 2 }, hours: '24h', rota: true, priority: 'P0' },
  { id: 'koban-ekimae', kind: 'policeBox', name: 'Ekimae Kōban', jp: '駅前交番', district: 'transport', existing: 'koban',
    plot: { x: -18, z: -40, w: 4, d: 3.4, rot: S }, capacity: { staff: 2, visitors: 2 }, hours: '24h', rota: true, priority: 'P0' },
  { id: 'school', kind: 'school', name: 'Everland Elementary & Junior High', jp: 'えばーらんど小中学校', district: 'campus',
    plot: { x: -190, z: 251, w: 50, d: 34, rot: N }, capacity: { staff: 25, visitors: 120, pupils: 120 }, hours: [7.75, 16.5], days: 'weekdays', priority: 'P0' },
  { id: 'nursery', kind: 'nursery', name: 'Hiyoko Nursery', jp: 'ひよこ保育園', district: 'campus',
    plot: { x: -140, z: 244, w: 18, d: 16, rot: N }, capacity: { staff: 8, visitors: 30, children: 30 }, hours: [7.5, 18.5], days: 'weekdays', priority: 'P0' },
  { id: 'university', kind: 'university', name: 'Everland University', jp: 'えばーらんど大学', district: 'academy',
    plot: { x: -58, z: 353, w: 60, d: 40, rot: N }, capacity: { staff: 22, visitors: 150, students: 150 }, hours: [8.5, 20], days: 'weekdays', priority: 'P0' },
  { id: 'city-hall', kind: 'cityHall', name: 'Everland City Hall', jp: 'えばーらんど市役所', district: 'civic',
    plot: { x: -28, z: 262, w: 36, d: 26, rot: E }, capacity: { staff: 24, visitors: 20 }, hours: [8.5, 17.25], days: 'weekdays', priority: 'P0' },
  { id: 'municipal-works', kind: 'municipalWorks', name: 'Municipal Works Office', jp: '市土木事務所', district: 'harbour',
    plot: { x: 96, z: 368, w: 28, d: 22, rot: E }, capacity: { staff: 12, visitors: 2, vans: 2 }, hours: [7, 16], days: 'weekdays', priority: 'P0' },

  // ---------------------------------------------------------------- P1 — utilities, logistics, port, retail, housing, depots
  { id: 'substation', kind: 'substation', name: 'Minato Substation', jp: '港変電所', district: 'logistics',
    plot: { x: 150, z: 272, w: 22, d: 16, rot: E }, capacity: { staff: 2, visitors: 0 }, hours: '24h', priority: 'P1' },
  { id: 'power-plant', kind: 'powerPlant', name: 'Everland Gas & Solar Power Station', jp: '発電所', district: 'utilities',
    plot: { x: 150, z: 348, w: 40, d: 30, rot: N }, capacity: { staff: 8, visitors: 0 }, hours: '24h', rota: true, priority: 'P1' },
  { id: 'water-plant', kind: 'waterPlant', name: 'Water Treatment Plant', jp: '浄水場', district: 'utilities',
    plot: { x: 201, z: 347, w: 36, d: 28, rot: N }, capacity: { staff: 6, visitors: 0 }, hours: '24h', rota: true, priority: 'P1' },
  { id: 'wastewater-plant', kind: 'wastewaterPlant', name: 'Wastewater Treatment Works', jp: '下水処理場', district: 'utilities',
    plot: { x: 200, z: 398, w: 38, d: 28, rot: S }, capacity: { staff: 6, visitors: 0 }, hours: '24h', rota: true, priority: 'P1' },
  { id: 'waste-depot', kind: 'wasteDepot', name: 'Recycling & Waste Transfer Depot', jp: 'リサイクルセンター', district: 'utilities',
    plot: { x: 148, z: 399, w: 36, d: 24, rot: S }, capacity: { staff: 10, visitors: 4, trucks: 2 }, hours: [6, 15], priority: 'P1' },
  { id: 'warehouse-north', kind: 'warehouse', name: 'Sōko No. 1 Distribution Centre', jp: '第一倉庫', district: 'logistics',
    plot: { x: 150, z: 244, w: 34, d: 20, rot: N }, capacity: { staff: 10, visitors: 0, docks: 3 }, hours: [6, 20], priority: 'P1', variant: 'a' },
  { id: 'warehouse-south', kind: 'warehouse', name: 'Sōko No. 2 Freight Shed', jp: '第二倉庫', district: 'logistics',
    plot: { x: 150, z: 301, w: 34, d: 20, rot: S }, capacity: { staff: 10, visitors: 0, docks: 3 }, hours: [6, 20], priority: 'P1', variant: 'b' },
  { id: 'cold-store', kind: 'coldStore', name: 'Minato Cold Store', jp: '冷凍倉庫', district: 'logistics',
    plot: { x: 200, z: 244, w: 26, d: 18, rot: N }, capacity: { staff: 6, visitors: 0, docks: 2 }, hours: [5, 17], priority: 'P1' },
  { id: 'minato-port', kind: 'port', name: 'Minato Port', jp: '港', district: 'utilities', ground: 'quay',
    plot: { x: 150, z: 451, w: 64, d: 40, rot: N }, // on the quay apron, back (−z local) on the quay wall over the berths
    capacity: { staff: 30, visitors: 60, berths: 3, cranes: 1 }, hours: [5, 21], priority: 'P1',
    parts: { ferryTerminal: { staff: 8, hours: [6, 21] }, cargoQuay: { staff: 14, hours: [6, 20] }, fishMarket: { staff: 8, hours: [4, 12] } } },
  { id: 'supermarket', kind: 'supermarket', name: 'Marukō Supermarket', jp: 'マルコウスーパー', district: 'harbour',
    plot: { x: 62, z: 345, w: 32, d: 24, rot: N }, capacity: { staff: 14, visitors: 40 }, hours: [9, 21], priority: 'P1' },
  { id: 'ryokan', kind: 'hotel', name: 'Ryokan Shiokaze', jp: '旅館 潮風', district: 'seaside',
    plot: { x: -176, z: 400, w: 44, d: 24, rot: S }, capacity: { staff: 12, visitors: 30, rooms: 24 }, hours: '24h', rota: true, priority: 'P1' },
  { id: 'apartments-hamabe-1', kind: 'apartment', name: 'Hamabe Heights A', jp: '浜辺ハイツA', district: 'seaside',
    plot: { x: -205, z: 345, w: 22, d: 14, rot: N }, capacity: { staff: 0, visitors: 0, residents: 24, households: 8 }, hours: '24h', priority: 'P1' },
  { id: 'apartments-hamabe-2', kind: 'apartment', name: 'Hamabe Heights B', jp: '浜辺ハイツB', district: 'seaside',
    plot: { x: -212, z: 372, w: 22, d: 14, rot: W }, capacity: { staff: 0, visitors: 0, residents: 24, households: 8 }, hours: '24h', priority: 'P1' },
  { id: 'apartments-gakuen', kind: 'apartment', name: 'Gakuen Court', jp: '学園コート', district: 'academy',
    plot: { x: -99, z: 355, w: 22, d: 14, rot: W }, capacity: { staff: 0, visitors: 0, residents: 24, households: 8 }, hours: '24h', priority: 'P1' },
  { id: 'apartments-minato', kind: 'apartment', name: 'Minato Mansion', jp: '港マンション', district: 'harbour',
    plot: { x: 62, z: 377, w: 24, d: 14, rot: S }, capacity: { staff: 0, visitors: 0, residents: 27, households: 9 }, hours: '24h', priority: 'P1' },
  { id: 'apartments-campus', kind: 'apartment', name: 'Sakura Dormitory', jp: '桜寮', district: 'campus',
    plot: { x: -131, z: 267, w: 24, d: 12, rot: E }, capacity: { staff: 1, visitors: 0, residents: 20, households: 10 }, hours: '24h', priority: 'P1' },
  { id: 'tram-depot', kind: 'tramDepot', name: 'Line 3 Tram Depot', jp: '路面電車車庫', district: 'harbour',
    plot: { x: 27, z: 368, w: 18, d: 34, rot: W }, capacity: { staff: 6, visitors: 0, bays: 2 }, hours: [5, 23.5], rota: true, priority: 'P1' },
  { id: 'rail-depot', kind: 'railDepot', name: 'Hana Line Depot', jp: '花線車両基地', district: 'forks', existing: 'skyDepot',
    plot: { x: 0, z: -169, w: 6, d: 12, rot: W }, capacity: { staff: 6, visitors: 0 }, hours: [5, 23.5], rota: true, priority: 'P1' },

  // ---------------------------------------------------------------- P2 — culture, sport, events, buses
  { id: 'library', kind: 'library', name: 'Everland Public Library', jp: '市立図書館', district: 'civic',
    plot: { x: -82, z: 243, w: 24, d: 18, rot: N }, capacity: { staff: 5, visitors: 30 }, hours: [9.5, 19], priority: 'P2' },
  { id: 'museum', kind: 'museum', name: 'Island History Museum', jp: '島の歴史博物館', district: 'civic',
    plot: { x: -78, z: 300, w: 32, d: 22, rot: S }, capacity: { staff: 6, visitors: 40 }, hours: [10, 17], priority: 'P2' },
  { id: 'sports-hall', kind: 'sportsHall', name: 'Hamabe Sports Hall & Gym', jp: '浜辺体育館', district: 'seaside',
    plot: { x: -150, z: 347, w: 32, d: 26, rot: N }, capacity: { staff: 5, visitors: 40 }, hours: [7, 22], priority: 'P2' },
  { id: 'sports-ground', kind: 'sportsGround', name: 'Gakuen Sports Ground', jp: '学園グラウンド', district: 'campus',
    plot: { x: -172, z: 293, w: 60, d: 38, rot: S }, capacity: { staff: 2, visitors: 60 }, hours: [7, 21], priority: 'P2' },
  { id: 'event-hall', kind: 'eventHall', name: 'Shiokaze Event Hall', jp: '潮風ホール', district: 'academy',
    plot: { x: -62, z: 399, w: 38, d: 24, rot: S }, capacity: { staff: 6, visitors: 120 }, hours: [10, 22], priority: 'P2' },
  { id: 'bus-depot', kind: 'busDepot', name: 'Everland Bus Depot', jp: 'バス営業所', district: 'logistics',
    plot: { x: 199, z: 300, w: 36, d: 24, rot: S }, capacity: { staff: 8, visitors: 0, bays: 4 }, hours: [5, 23.5], rota: true, priority: 'P2' },
];

/** Every facility kind (stable ids, see the contract). `gym` is an alias bucket of `sportsHall`. */
export const FACILITY_KINDS = [...new Set(FACILITIES.map((f) => f.kind))];
export const KIND_ALIASES = { sportsHall: ['gym'] };
export const facilityById = (id) => FACILITIES.find((f) => f.id === id);
/** True when the facility is open at hour h (0..24). */
export function isOpen(f, h) {
  if (f.hours === '24h') return true;
  const [a, b] = f.hours; return a <= b ? h >= a && h < b : h >= a || h < b;
}
