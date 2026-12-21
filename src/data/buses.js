// =====================================================================================================
// buses.js — Ever Bus (えばーバス): kerbside stops, two city loops and the school / kindergarten bus runs.
//
//   Stops    { id, name, jp, x, z, dir } — (x, z) is the point on the road CENTRELINE where the bus's centre
//            stands, dir the direction of travel (N = −z, S = +z, E = +x, W = −x). Traffic keeps left, so the
//            shelter and the waiting spots are on the left kerb of that direction. Every stop stands ≥ 20 m from
//            the nearest junction centre (a dwelling bus never blocks a junction box or its zebra) and off the
//            tram-line 3 street (Shiyakusho-dōri).
//   Lines    city: a loop of stops served all day by `buses` vehicles (left = inside of the loop: the
//            southern reclamation's row S — university, apartments, ryokan, supermarket — with the beaches and the
//            harbour across Kaigan-dōri). Neither the trams, the main line nor the Hana Line reach this area.
//            school: morning run (homes → school / nursery) and afternoon run (school / nursery → homes) on
//            school days only; in between it lays over by the campus (BUS_LAYOVER), otherwise it stays at the Everland
//            Bus Depot (nights, weekends, holidays).
// The road network routes the bus between consecutive stops (src/transport/Buses.js).
// =====================================================================================================

export const BUS_STOPS = [
  // ---- city loop W: Hamabe & University (浜辺・大学線)
  { id: 'w-ryokan', name: 'Ryokan Shiokaze / Hamabe Beach', jp: '潮風旅館・浜辺海岸', x: -176, z: 422, dir: 'E' },
  { id: 'w-hall', name: 'Shiokaze Hall / Minami Beach', jp: '潮風ホール', x: -62, z: 422, dir: 'E' },
  { id: 'w-daigaku', name: 'Daigaku-mae', jp: '大学前', x: -58, z: 322, dir: 'W' },
  { id: 'w-sports', name: 'Hamabe Sports Hall', jp: '浜辺体育館', x: -150, z: 322, dir: 'W' },
  { id: 'hamabe', name: 'Hamabe Heights', jp: '浜辺ハイツ', x: -230, z: 372, dir: 'S' }, // also the school bus's afternoon drop
  // ---- city loop E: Minato Harbour (港線)
  { id: 'e-mansion', name: 'Minato Mansion / Minami Beach', jp: '港マンション', x: 60, z: 422, dir: 'E' },
  { id: 'e-port', name: 'Minato Port / Fish Market', jp: '港・魚市場', x: 160, z: 422, dir: 'E' },
  { id: 'e-power', name: 'Power Station / Water Works', jp: '発電所前', x: 152, z: 322, dir: 'W' },
  { id: 'e-super', name: 'Marukō Supermarket', jp: 'マルコウ前', x: 62, z: 322, dir: 'W' },
  // ---- school / kindergarten bus (スクールバス)
  { id: 'sb-hamabe', name: 'Hamabe Heights (school bus)', jp: '浜辺ハイツ', x: -206, z: 322, dir: 'W', school: true },
  { id: 'sb-gakuen', name: 'Gakuen Court (school bus)', jp: '学園コート', x: -95, z: 322, dir: 'W', school: true },
  { id: 'sb-gakuen-s', name: 'Gakuen Court', jp: '学園コート', x: -116, z: 354, dir: 'S', school: true },
  { id: 'sb-school-w', name: 'Everland School', jp: '小中学校前', x: -186, z: 222, dir: 'W', school: true },
  { id: 'sb-school-e', name: 'Everland School', jp: '小中学校前', x: -194, z: 222, dir: 'E', school: true },
  { id: 'sb-school-w2', name: 'Everland School (west gate)', jp: '小中学校西門', x: -210, z: 222, dir: 'W', school: true },
  { id: 'sb-nursery-w', name: 'Hiyoko Nursery', jp: 'ひよこ保育園前', x: -142, z: 222, dir: 'W', school: true },
  { id: 'sb-nursery-e', name: 'Hiyoko Nursery', jp: 'ひよこ保育園前', x: -146, z: 222, dir: 'E', school: true },
];

export const BUS_LINES = [
  { id: 'W', kind: 'city', name: 'Hamabe Line', jp: '浜辺線', color: '#2f8a5a', buses: 3, hours: [5.75, 22.75],
    stops: ['w-ryokan', 'w-hall', 'w-daigaku', 'w-sports', 'hamabe'] },
  { id: 'E', kind: 'city', name: 'Minato Line', jp: '港線', color: '#2a6fb0', buses: 3, hours: [5.75, 22.75],
    stops: ['e-mansion', 'e-port', 'e-power', 'e-super'] },
  // school runs: `at` = arrival at the last morning stop / departure from the first afternoon stop (game hours: the
  // clock runs 120× faster than the buses drive, so the first pick-up is ~1.5 game hours before the bell);
  // homes = stops a pupil may live near (assigned at spawn: home door within HOME_R m)
  { id: 'SB1', kind: 'school', name: 'School Bus 1 (Hamabe)', jp: 'スクールバス1号', color: '#e0a81e', buses: 1,
    am: { stops: ['sb-hamabe', 'sb-school-e', 'sb-nursery-e'], at: 8.1 }, // last stop: the nursery (opens for the little ones at 8.2)
    pm: { stops: ['sb-school-e', 'sb-nursery-e', 'hamabe'], at: 16.0 }, // (eastbound: from its layover on Hama-nishi-dōri)
    homes: { am: 'sb-hamabe', pm: 'hamabe' } },
  { id: 'SB2', kind: 'school', name: 'School Bus 2 (Gakuen)', jp: 'スクールバス2号', color: '#e0a81e', buses: 1,
    am: { stops: ['sb-gakuen', 'sb-nursery-w', 'sb-school-w'], at: 7.98 },
    pm: { stops: ['sb-nursery-w', 'sb-school-w2', 'sb-gakuen-s'], at: 16.2 }, // (westbound, from its layover on Gakuen-dōri; the pupils board at the school's west gate)
    homes: { am: 'sb-gakuen', pm: 'sb-gakuen-s' } },
];
/** Overnight / layover kerb parking for buses without a free depot bay: along the depot's side street
 *  (Minato-higashi-dōri, southbound kerb across from the depot), clear of the Shimin-dōri and Ring South junctions. */
export const BUS_PARKING = [{ x: 230, z: 258, dir: 'S' }, { x: 230, z: 271, dir: 'S' }, { x: 230, z: 284, dir: 'S' }, { x: 230, z: 297, dir: 'S' }]; // (southbound: they pull away toward Shimin-dōri)
/** School-bus stop serving each school POI kind on a run. */
export const SCHOOL_STOP = { school: ['sb-school-e', 'sb-school-w', 'sb-school-w2'], nursery: ['sb-nursery-e', 'sb-nursery-w'] };
/** Midday layover by the campus for each school bus (northbound kerbs, a short hop from its afternoon stops): the 120× clock leaves no time to
 *  drive the ~1 km back to the depot and out again between the morning and afternoon runs (they would if there were). */
export const BUS_LAYOVER = [{ line: 'SB1', x: -230, z: 262, dir: 'N' }, { line: 'SB2', x: -116, z: 288, dir: 'N' }];
export const HOME_R = 75;       // a pupil whose home door is this close to a line's home stop rides that school bus
export const BUS_KERB = 0.15;   // pull-in beyond the lane centre at a stop: the body's kerb-side edge stays just inside the carriageway (4 m)
export const DIRS = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
