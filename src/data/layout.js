// Single source of truth for the city's geography. 1 unit = 1 metre, +x east, +z south.
// World raster (ground classes, nav grid, pixel map): the whole island incl. its beaches + a strip of sea.
// The waterline itself comes from src/world/Coast.js (≈ 50–75 m beyond LAND's edge roads, ±315 / −291..≈505).
export const BOUNDS = { minX: -326, maxX: 316, minZ: -302, maxZ: 516 };
// Camera: the visible ground footprint may glide this far over the sea (the ocean mesh runs to ±900)…
export const VIEW_BOUNDS = { minX: -520, maxX: 510, minZ: -495, maxZ: 705 }; // ~200 m of sea: the shipping lanes (Marine.js) stay in view
// …and the look-at point can always reach this box at any zoom, so every corner lot can be centred.
export const VIEW_REACH = { minX: -236, maxX: 236, minZ: -224, maxZ: 448 };
// Outer ring road (tram line 2 runs in its centre)
export const RING = { minX: -230, maxX: 230, minZ: -215, maxZ: 222, r: 8 };
// The island's built land: the ring rectangle plus the southern reclamation (Civic Quarter, campus, harbour &
// utilities). Its edges are roads (the ring, Hama-nishi / Minato-higashi-dōri and the coastal Kaigan-dōri);
// the coast (Coast.js) is an offset of this rectangle.
export const LAND = { minX: -230, maxX: 230, minZ: -215, maxZ: 422 };
// Harbour quay on the south coast: paved apron (m beyond the Kaigan-dōri kerb) with a quay wall over dredged
// berths between x0..x1 (ramping back to beach over `ramp` m at each end).
export const HARBOUR = { x0: 104, x1: 196, ramp: 30, apron: 42 };

export const ROAD_W = 8;       // carriageway width
export const WALK_W = 3;       // sidewalk width each side
export const CURB_H = 0.15;

// Road centrelines: straight segments [x1, z1, x2, z2]
export const ROADS = [
  { name: 'Ekimae-dōri', a: [0, -62], b: [0, -20] },
  { name: 'Minami avenue', a: [0, 20], b: [0, 222] },
  { name: 'Higashi-dōri', a: [-230, -30], b: [230, -30] },
  { name: 'Minami-dōri', a: [-230, 30], b: [230, 30] },
  { name: 'West avenue', a: [-50, -30], b: [-50, 30] },
  { name: 'East avenue', a: [50, -30], b: [50, 30] },
  { name: 'Kōjō-dōri', a: [80, -215], b: [80, 44] },
  { name: 'Nishi-dōri', a: [-92, -215], b: [-92, 30] },
  { name: 'Kawabe-dōri', a: [-30, 88], b: [230, 88] },
  // outer ring
  { name: 'Ring North', a: [-230, -215], b: [230, -215], ring: true },
  { name: 'Ring South', a: [-230, 222], b: [230, 222], ring: true },
  { name: 'Ring West', a: [-230, -215], b: [-230, 222], ring: true },
  { name: 'Ring East', a: [230, -215], b: [230, 222], ring: true },
  { name: 'Frontier East', a: [200, -205], b: [200, 212] },
  { name: 'Frontier West', a: [-200, -205], b: [-200, 212] },
  { name: 'Frontier North', a: [-215, -190], b: [215, -190] },
  { name: 'Frontier South', a: [-215, 197], b: [215, 197] },
  // district avenues
  { name: 'AI Avenue', a: [128, -168], b: [128, 174] },
  { name: 'Model Street', a: [164, -168], b: [164, 174] },
  { name: 'Arcade Street', a: [-128, -168], b: [-128, 174] },
  { name: 'Simulation Row', a: [-164, -168], b: [-164, 174] },
  { name: 'Library Lane', a: [-180, -110], b: [180, -110] },
  { name: 'Borrowed Books Lane', a: [-180, -150], b: [180, -150] },
  { name: 'Writers Lane', a: [-112, 126], b: [112, 126] },
  { name: 'Makers Row', a: [-112, 162], b: [112, 162] },
  { name: 'Kita-kōji', a: [-92, -57], b: [-24, -57] },
  // southern reclamation (see LAND): coastal road, edge roads, one cross street and three avenues
  { name: 'Kaigan-dōri', a: [-230, 422], b: [230, 422] },
  { name: 'Hama-nishi-dōri', a: [-230, 222], b: [-230, 422] },
  { name: 'Minato-higashi-dōri', a: [230, 222], b: [230, 422] },
  { name: 'Shimin-dōri', a: [-230, 322], b: [230, 322] },
  { name: 'Shiyakusho-dōri', a: [0, 222], b: [0, 422] },
  { name: 'Gakuen-dōri', a: [-116, 222], b: [-116, 422] },
  { name: 'Minato-dōri', a: [116, 222], b: [116, 422] },
];

export const SQUARE = { x: 0, z: 0, r: 20 };
export const STATION_PLAZA = { minX: -22, maxX: 22, minZ: -64, maxZ: -36 };
export const SHOTENGAI = { minX: -90, maxX: -22, z: 0, halfW: 4.5 }; // pedestrian street

// Railway loop: rounded rectangle
export const RAIL = { minX: -106, maxX: 106, minZ: -82, maxZ: 50, r: 24, speed: 14, dwell: 18 };
export const STATION = { x: 0, z: -72, platformZ: -77.2, platformHalfLen: 52, building: { minX: -16, maxX: 16, minZ: -71, maxZ: -63 } };
export const LEVEL_CROSSINGS = [
  { x: 0, z: 50, w: 14, road: true, axis: 'z' }, { x: -58, z: 50, w: 3.2, axis: 'z' }, { x: 64, z: 50, w: 3.2, axis: 'z' },
  { x: 80, z: -82, w: 14, road: true, axis: 'z' }, { x: -92, z: -79.8, w: 14, road: true, axis: 'z' },
  { x: -106, z: -30, w: 14, road: true, axis: 'x' }, { x: 106, z: -30, w: 14, road: true, axis: 'x' },
  { x: -106, z: 30, w: 14, road: true, axis: 'x' }, { x: 106, z: 30, w: 14, road: true, axis: 'x' },
];

// Tram loop
export const TRAM = { minX: -50, maxX: 50, minZ: -30, maxZ: 30, r: 8, speed: 6, dwell: 9 }; // r: corner radius kept inside the junctions
// Tram line 2 on the outer ring (retired in favour of the Sky Line; kept for reference)
export const TRAM2_STOPS = [];
export const TRAM2 = { ...RING, speed: 8, dwell: 8 };
export const TRAM2_STOPS_RETIRED = [
  { id: 'r-north', name: 'Library Lane', jp: '図書通り', x: 0, z: -215 }, { id: 'r-ne', name: 'AI Quarter North', jp: 'AI北', x: 146, z: -215 },
  { id: 'r-east', name: 'AI Quarter', jp: 'AI街', x: 230, z: 0 }, { id: 'r-se', name: 'Makers Row', jp: '職人通り', x: 120, z: 222 },
  { id: 'r-south', name: 'Writers Lane', jp: '作家通り', x: 0, z: 222 }, { id: 'r-sw', name: 'Sim Works', jp: 'シム工房', x: -146, z: 222 },
  { id: 'r-west', name: 'Arcade', jp: 'ゲーム街', x: -230, z: 0 }, { id: 'r-nw', name: 'Borrowed Books', jp: '借本街', x: -120, z: -215 },
];
export const TRAM_STOPS = [
  { id: 'shotengai', name: 'Shōtengai', jp: '商店街', x: -50, z: 0 },
  { id: 'ekimae', name: 'Ekimae', jp: '駅前', x: 18, z: -30 }, // eastbound: just past the Ekimae-dōri junction box, so a dwelling tram never stands in it
  { id: 'kojo', name: 'Kōjō', jp: '工場', x: 50, z: 0 },
  { id: 'koen', name: 'Kōen', jp: '公園', x: -18, z: 30 }, // westbound: just past the Minami avenue junction box
];

// River: centre line z = RIVER.z + amp*sin(x*freq)
export const RIVER = { z: 63, amp: 3.5, freq: 0.035, halfW: 7, depth: 1.6 };
export const riverZ = (x) => RIVER.z + RIVER.amp * Math.sin(x * RIVER.freq);
export const BRIDGES = [
  { kind: 'road', x: 0, w: 12 },
  { kind: 'taiko', x: -58, w: 4 },
  { kind: 'foot', x: 64, w: 4 },
];
// Every other north-south road that crosses the river gets a road bridge automatically (see below).

export const HILL = { x: -74, z: 94, r: 22, h: 9 };
export const POND = { x: -44, z: 90, rx: 9, rz: 6 };
export const SHRINE = { x: -74, z: 96 };

// Factory plots (centre, size). Assigned to projects in data/projects.js by slot letter.
export const FACTORY_PLOTS = {
  A: { x: 64, z: -54, w: 17, d: 20, face: 'east' },
  B: { x: 95, z: -54, w: 12, d: 20, face: 'west' },
  C: { x: 65, z: -12.5, w: 15, d: 19, face: 'east' },
  D: { x: 95, z: -12.5, w: 14, d: 19, face: 'west' },
  E: { x: 65, z: 12.5, w: 15, d: 19, face: 'east' },
  F: { x: 95, z: 12.5, w: 14, d: 19, face: 'west' },
  G: { x: 33, z: -12.5, w: 18, d: 19, face: 'east' },
  H: { x: 33, z: 12.5, w: 18, d: 19, face: 'east' },
};

export const COMMUNITY_CENTRE = { x: 38, z: -52 };

// District polygons as axis-aligned rects (for HUD naming and minimap tint)
export const DISTRICTS = [
  { id: 'transport', name: 'Station District', jp: '駅前', rect: [-28, -96, 28, -36], tint: '#c9b8a3' },
  { id: 'square', name: 'Central Square', jp: '中央広場', circle: [0, 0, 22], tint: '#d8c7a8' },
  { id: 'market', name: 'Market District', jp: '商店街', rect: [-98, -26, -22, 26], tint: '#e0a989' },
  { id: 'industrial', name: 'Industrial District', jp: '工業地区', rect: [26, -76, 104, 46], tint: '#a9b3b8' },
  { id: 'resnorth', name: 'Kita Residential', jp: '北住宅街', rect: [-104, -80, -28, -36], tint: '#b9c9a0' },
  { id: 'park', name: 'Sakura Linear Park', jp: '桜公園', rect: [-60, 34, 60, 47], tint: '#a8c98f' },
  { id: 'river', name: 'Kawa River', jp: '川', rect: [-118, 52, 118, 73], tint: '#8fb4c4' },
  { id: 'shrine', name: 'Shrine Hill & Garden', jp: '神社と庭園', rect: [-118, 73, -32, 114], tint: '#9fbf8c' },
  { id: 'ressouth', name: 'Minami Residential', jp: '南住宅街', rect: [-32, 73, 118, 114], tint: '#c4cfa3' },
  { id: 'east', name: 'Community Quarter', jp: '公民館', rect: [26, -80, 52, -36], tint: '#c0b6c9' },
  { id: 'ai', name: 'AI Quarter', jp: 'AI街', rect: [110, -235, 250, 228], tint: '#b8c6d8' },
  { id: 'games', name: 'Arcade Street', jp: 'ゲーム街', rect: [-146, -215, -110, 222], tint: '#e3b3c8' },
  { id: 'sim', name: 'Simulation Works', jp: 'シム工房', rect: [-250, -235, -146, 228], tint: '#c9c2a3' },
  { id: 'forks', name: 'Borrowed Books Quarter', jp: '借本街', rect: [-110, -235, 110, -130], tint: '#cbbfa8' },
  { id: 'library', name: 'Library Lane', jp: '図書通り', rect: [-110, -130, 110, -86], tint: '#c8b9a0' },
  { id: 'writing', name: 'Writers Lane', jp: '作家通り', rect: [-110, 116, 110, 144], tint: '#d6c3a1' },
  { id: 'makers', name: 'Makers Row', jp: '職人通り', rect: [-110, 144, 110, 228], tint: '#c4b49e' },
  // southern reclamation (row N: z 229–315, row S: z 329–415; Shimin-dōri between, Kaigan-dōri on the coast)
  { id: 'campus', name: 'Gakuen Campus', jp: '学園', rect: [-250, 228, -110, 329], tint: '#c6d3a6' },
  { id: 'civic', name: 'Civic Quarter', jp: '市役所前', rect: [-110, 228, 0, 329], tint: '#d6c6a6' },
  { id: 'medical', name: 'Medical & Safety Quarter', jp: '医療・防災街', rect: [0, 228, 110, 329], tint: '#d9b9b0' },
  { id: 'logistics', name: 'Sōko Logistics Park', jp: '倉庫街', rect: [110, 228, 250, 329], tint: '#b4b2aa' },
  { id: 'seaside', name: 'Hamabe Seaside', jp: '浜辺', rect: [-250, 329, -110, 430], tint: '#cfd6b4' },
  { id: 'academy', name: 'University Quarter', jp: '大学街', rect: [-110, 329, 0, 430], tint: '#c9c3a8' },
  { id: 'harbour', name: 'Minato Harbour', jp: '港', rect: [0, 329, 110, 470], tint: '#b9c4cc' },
  { id: 'utilities', name: 'Harbour Works', jp: '港湾工業', rect: [110, 329, 250, 470], tint: '#a9aeb0' },
];

// Shop list for the shōtengai (procedural signage, data-driven)
export const SHOPS = [
  { name: 'Ramen Hoshi', jp: 'ラーメン', color: '#c8432b', kind: 'food' },
  { name: 'Kissa Komorebi', jp: '喫茶', color: '#6b4a32', kind: 'cafe' },
  { name: 'Pan-ya Mugi', jp: 'パン', color: '#d49a3a', kind: 'food' },
  { name: 'Hana Florist', jp: '花屋', color: '#c75d8a', kind: 'shop' },
  { name: 'Hon-ya Shiori', jp: '本屋', color: '#2f5d62', kind: 'shop' },
  { name: 'Izakaya Tsuki', jp: '居酒屋', color: '#7a2a2a', kind: 'food' },
  { name: 'Yaoya Midori', jp: '八百屋', color: '#4f8a3c', kind: 'shop' },
  { name: 'Sakana-ya Umi', jp: '魚屋', color: '#2b5c8a', kind: 'shop' },
  { name: 'Wagashi Kumo', jp: '和菓子', color: '#a8557a', kind: 'cafe' },
  { name: 'Denki Hikari', jp: '電気', color: '#3a6fb0', kind: 'shop' },
  { name: 'Soba Kaze', jp: '蕎麦', color: '#5a4636', kind: 'food' },
  { name: 'Kusuri Aoba', jp: '薬', color: '#2f8a6f', kind: 'shop' },
  { name: 'Okonomi Nami', jp: 'お好み焼', color: '#b5562e', kind: 'food' },
  { name: 'Tea Shop Hōji', jp: 'お茶', color: '#6f7a32', kind: 'cafe' },
  { name: 'Tofu-ya Yuki', jp: '豆腐', color: '#8a8a7a', kind: 'shop' },
  { name: 'Kamera Kage', jp: 'カメラ', color: '#333844', kind: 'shop' },
];

// Project streets: where each topic district's buildings stand. kind 'ns' = avenue along z at x, 'ew' = along x at z.
export const PROJECT_STREETS = [
  { district: 'ai', kind: 'ns', at: 128, from: -168, to: 174 }, { district: 'ai', kind: 'ns', at: 164, from: -168, to: 174 },
  { district: 'games', kind: 'ns', at: -128, from: -168, to: 174 }, { district: 'sim', kind: 'ns', at: -164, from: -168, to: 174 },
  { district: 'forks', kind: 'ew', at: -150, from: -104, to: 104 }, { district: 'forks', kind: 'ew', at: -110, from: -104, to: 104 },
  { district: 'writing', kind: 'ew', at: 126, from: -106, to: 106 }, { district: 'tools', kind: 'ew', at: 162, from: -106, to: 106 },
  { district: 'ai', kind: 'ns', at: 200, from: -205, to: 212 }, { district: 'games', kind: 'ns', at: -200, from: -205, to: 212 },
  { district: 'forks', kind: 'ew', at: -190, from: -186, to: 186 }, { district: 'writing', kind: 'ew', at: 197, from: -186, to: 186 },
];
export const DISTRICT_INFO = {
  ai: { name: 'AI Quarter', jp: 'AI街', style: 'lab' }, games: { name: 'Arcade Street', jp: 'ゲーム街', style: 'arcade' },
  sim: { name: 'Simulation Works', jp: 'シム工房', style: 'works' }, forks: { name: 'Borrowed Books Quarter', jp: '借本街', style: 'library' },
  writing: { name: 'Writers Lane', jp: '作家通り', style: 'bookshop' }, tools: { name: 'Makers Row', jp: '職人通り', style: 'workshop' },
  web: { name: 'Shōtengai', jp: '商店街', style: 'shop' }, personal: { name: 'Writers Lane', jp: '作家通り', style: 'house' },
};

// ---- Hana Line (花線): ground-level double-track loop weaving through the districts. Street-running on
// the avenues, its own ballast bed between them, level crossings at roads, a tunnel through the mountain. ----
export const SKY = { y: 0, speed: 13, dwell: 14, gauge: 2.4 }; // gauge = half the track-centre spacing (4.8 m)
// Own right-of-way through the blocks: straight runs between the streets, level crossings near right angles,
// never along a carriageway. West side dives into the mountain (south portal) and returns through its east face.
export const SKYLINE_POINTS = [
  [-146, 60], [-146, -20], [-146, -46], [-148, -62], [-155, -74], [-166, -80], [-188, -81], [-204, -86], [-213, -96],
  [-218, -110], [-226, -128], [-230, -150], [-224, -168], [-212, -176.5], [-190, -176.5], [-128, -176.5], [-80, -176.5],
  [0, -176.5], [80, -176.5], [122, -176.5], [138, -172], [146, -158], [146, -96], [146, -20], [146, 40], [146, 112],
  [143, 132], [132, 141.5], [116, 144], [40, 144], [-40, 144], [-116, 144], [-132, 141.5], [-143, 132], [-146, 112],
];
export const SKY_STATIONS = [
  { id: 'sky-library', name: 'Borrowed Books Station', jp: '借本街駅', x: 40, z: -176.5 },
  { id: 'sky-ai', name: 'AI Quarter Station', jp: 'AI街駅', x: 146, z: 0 },
  { id: 'sky-writers', name: 'Writers Lane Station', jp: '作家通り駅', x: -60, z: 144 },
];
// Depot siding: turnout off the south (westbound) track of the north side, ends in a small shed + buffer stop.
export const SKY_DEPOT = [[-80, -174.1], [-72, -174.1], [-64, -173.5], [-56, -171.6], [-48, -169.6], [-40, -169.0], [-30, -169.0], [6, -169.0]];
// A mountain on the west edge; the Sky Line runs through it in a tunnel.
export const MOUNTAIN = { x: -238, z: -146, r: 44, h: 30 };

// ---- Tram line 3: shuttle from Kōen south across the river to the city's southern edge ----
// Extended (reclamation) down Shiyakusho-dōri to the harbour: Civic Quarter, Shimin-dōri and the ferry terminus.
// ([0, 46] pins the spline to the centre line: without it the Catmull-Rom curve bulged ~0.5 m east between z 42 and
// 84, so the tram body brushed southbound traffic beside it — at the Kōen stop, the level crossing and the bridge)
export const TRAM3_POINTS = [[-10, 30], [-2, 33], [0, 42], [0, 46], [0, 90], [0, 150], [0, 205], [0, 300], [0, 407]];
export const TRAM3_STOPS = [
  { id: 't3-koen', name: 'Kōen', jp: '公園', x: 0, z: 40.6 }, // short car fits between Minami-dōri and the main-line barrier
  { id: 't3-kawabe', name: 'Kawabe', jp: '川辺', x: 0, z: 97.5 }, // rear clear of the Kawabe-dōri lanes (junction at z=88)
  { id: 't3-writers', name: 'Writers Lane', jp: '作家通り', x: 0, z: 112 }, // clear of the Hana Line crossing at z=144
  { id: 't3-south', name: 'Minami', jp: '南', x: 0, z: 206.5 }, // clear of the Frontier South lanes (z=197) and Ring South (z=222)
  { id: 't3-civic', name: 'Shiyakusho-mae', jp: '市役所前', x: 0, z: 262 }, // city hall, hospital, clinic
  { id: 't3-shimin', name: 'Shimin-dōri', jp: '市民通り', x: 0, z: 342 }, // university, supermarket, tram depot
  { id: 't3-minato', name: 'Minato Ferry', jp: '港', x: 0, z: 402 }, // terminus: ferry terminal & fish market
];

// automatic road bridges for north–south roads that cross the river
for (const r of ROADS) {
  if (r.a[0] !== r.b[0]) continue;
  const x = r.a[0], z0 = Math.min(r.a[1], r.b[1]), z1 = Math.max(r.a[1], r.b[1]);
  const zr = riverZ(x);
  if (zr > z0 && zr < z1 && !BRIDGES.some((b) => Math.abs(b.x - x) < 8)) BRIDGES.push({ kind: 'road', x, w: 12 });
}
