// social/canon.mjs: the people who are not in town.json, made canonical once, consistent with every mention of them
// in his saved mind (state.json rels, mem, possessions) and in log.txt since genesis. Nothing here contradicts those;
// where his memory was vague the record stays vague (unknown fields are null, never guessed into a fact he denies).
//
// Evidence strings are verbatim quotes (game time t in hours) so the observer can show why each record is what it is.

export const MIGRATION_CAUSE = 'canonised from his memories at migration';

// born: { y, m, d } — age is derived from the calendar, never stored.
// big5: O, C, E, A, N in [0, 1].
export const CANON = [
  {
    id: 'p:keiko moriyama', name: 'Keiko Moriyama', kind: 'family', relation: 'elder sister', gender: 'f',
    born: { y: 1961, m: 2, d: 11 }, occupation: 'part-time care worker', workplace: { name: 'a care home in Nagoya', offisland: true },
    home: { city: 'Nagoya', offisland: true }, household: { size: 2, members: ['p:setsuko moriyama'], note: 'lives with their mother' },
    big5: { O: 0.45, C: 0.75, E: 0.55, A: 0.68, N: 0.66 }, contact: { phone: true, line: true },
    cause: 'family in his saved mind since genesis',
    evidence: ['rels p:keiko moriyama: "Elder sister in Nagoya" · feeling -2 · "Rare contact, worries about health" (met t=7.25)'],
  },
  {
    id: 'p:setsuko moriyama', name: 'Setsuko Moriyama', kind: 'family', relation: 'mother', gender: 'f',
    born: { y: 1937, m: 9, d: 3 }, occupation: 'retired', workplace: null,
    home: { city: 'Nagoya', offisland: true }, household: { size: 2, members: ['p:keiko moriyama'] },
    big5: { O: 0.35, C: 0.7, E: 0.4, A: 0.7, N: 0.55 }, contact: { phone: true },
    cause: 'family tree completed at migration: the mother Keiko worries about (rels note "worries about health"); nothing in his memory mentions her, so nothing contradicts her',
    evidence: ['rels p:keiko moriyama notes: "worries about health"'],
  },
  {
    id: 'p:mr. sato', name: 'Mr. Sato', kind: 'canonised', gender: 'm',
    born: { y: 1959, m: 6, d: 20 }, occupation: 'owner of Ramen Hoshi', workplace: { name: 'Ramen Hoshi', placeId: 'eat:Ramen Hoshi' },
    home: { district: 'Market District' }, household: { size: 2, members: [] },
    big5: { O: 0.35, C: 0.8, E: 0.45, A: 0.5, N: 0.5 }, contact: { phone: true },
    cause: 'Ramen Hoshi\'s owner (world plan §4.4), canonised at migration; consistent with "when the boss isn\'t looking" in his reflections',
    evidence: ['t≈23,000 reflection: "it\'s the only way I can stay steady when the boss isn\'t looking."'],
  },
  {
    id: 'p:kazuo tanaka', name: 'Kazuo Tanaka', kind: 'canonised', gender: 'm', aliases: ['Kazuo'],
    born: { y: 1968, m: 11, d: 2 }, occupation: 'scooter mechanic', workplace: { name: "Kazuo's workshop", placeName: "Kazuo's workshop" },
    home: { district: null }, household: { size: 1, members: [] },
    big5: { O: 0.4, C: 0.35, E: 0.4, A: 0.3, N: 0.5 }, contact: { phone: true },
    traits: ['stubborn about prices', 'stiff on the phone', 'misses appointments'],
    cause: MIGRATION_CAUSE,
    evidence: [
      'rels p:kazuo tanaka: "Mechanic, potential scooter seller" · "Called to confirm price, ready to buy." (met t=2878.8)',
      'rels p:kazuo: "Scooter contact" · "Handles payments" (met t=4583.9)',
      'possession scooter: "bought on Day 238 … the deal with Kazuo settled, Lena passed on the receipt; the price was never written down"',
      'log: "Kazuo\'s shop is open, right? If the scooter is there…"',
      'log: "I sat on the bench in Sakura Linear Park waiting for Kazuo, but he didn\'t show up again."',
      'log: "Kazuo wants full price upfront, no installments." · "Kazuo\'s stubborn, but I dig it."',
      'log (Lena): "Kazuo says he\'ll be in after 4." · "Kazuo said he\'ll settle by tomorrow, but he’s still waiting for the bank\'s update."',
    ],
  },
  {
    id: 'p:hana', name: 'Hana', kind: 'canonised', gender: 'f', aliases: ['Hana Florist owner'],
    born: { y: 1976, m: 3, d: 28 }, occupation: 'florist, owner of Hana Florist', workplace: { name: 'Hana Florist', placeId: 'shop:Hana Florist' },
    home: { district: 'Market District', note: 'lives above the shop' }, household: { size: 1, members: [] },
    big5: { O: 0.7, C: 0.65, E: 0.6, A: 0.75, N: 0.4 }, contact: { phone: true },
    staff: ['n15', 'n18', 'n20'],
    cause: MIGRATION_CAUSE + ' (made the owner and keeper of the existing Hana Florist; its town.json shopkeepers Ren Mori, Ren Inoue and Ana Ikeda work for her)',
    evidence: [
      'rels p:hana florist owner: "Hana" · "Florist owner on shōtengai" · "Jade plant thriving" (met t=14398.7)',
      'rels p:hana florist: "Bouquet delivery" · "Brightened kitchen today"',
      'log: "I bought a jade plant from Hana, a small living thing to anchor my shelf"',
      'log: "the scent of jasmine from Hana\'s shop drifting in" · "the quick chat with Ren at Hana"',
      'log: "A modest bouquet from Hana brightened my home"',
    ],
  },
  {
    id: 'p:jun saito', name: 'Jun Saito', kind: 'canonised', aliases: ['Jun'],
    born: { y: 1990, m: 8, d: 9 }, occupation: 'office clerk', workplace: null,
    home: { district: null }, household: { size: 1, members: [] },
    big5: { O: 0.55, C: 0.55, E: 0.35, A: 0.6, N: 0.45 }, contact: {},
    regularAt: 'eat:Ramen Hoshi', likes: ['yuzu ramen'],
    cause: MIGRATION_CAUSE,
    evidence: [
      'rels p:jun saito: "Regular customer at Ramen Hoshi" · "Loves yuzu ramen" (met t=13607)',
      'log: "Omar’s yuzu test went fine, and seeing Jun eat it without complaint made my chest feel a bit lighter."',
      'log: "Jun gave a rare nod – a quiet win."',
    ],
  },
  {
    id: 'p:kei nakamura', name: 'Kei Nakamura', kind: 'canonised', aliases: ['Kei'],
    born: { y: 1979, m: 5, d: 17 }, occupation: 'pottery instructor', workplace: { name: "Kei's pottery studio", district: 'Makers Row' },
    home: { district: 'Makers Row' }, household: { size: 1, members: [] },
    big5: { O: 0.8, C: 0.6, E: 0.5, A: 0.72, N: 0.32 }, contact: { phone: true },
    hours: { open: 10, close: 18, closedDows: [1] },
    cause: MIGRATION_CAUSE,
    evidence: [
      'rels p:kei nakamura: "Pottery instructor" · "Calm influence" (met t=31439)',
      'log: "The plan says Kei\'s studio at 13:00…" · says "See you at the wheel, Kei."',
      'log: "buy a small bouquet for Kei\'s studio" · "stop by Kei\'s pottery workshop, chat"',
      'log: "…maybe check if Kei\'s studio is even open in this weather."',
    ],
  },
  {
    id: 'p:tomo ishida', name: 'Tomo Ishida', kind: 'canonised', aliases: ['Tomo'],
    born: { y: 1972, m: 7, d: 1 }, occupation: 'takoyaki stall keeper', workplace: { name: "Tomo's takoyaki stall", kind: 'yatai', placeId: 'yatai#0' },
    home: { district: 'Kita Residential', note: 'a neighbour, keeps a small garden of lilies' }, household: { size: 1, members: [] },
    big5: { O: 0.5, C: 0.55, E: 0.55, A: 0.78, N: 0.38 }, contact: {},
    hours: { open: 11, close: 21, closedDows: [] },
    cause: MIGRATION_CAUSE + ' (his two memories of Tomo — the neighbour who gave lilies and the street vendor with cheap takoyaki — are one person)',
    evidence: [
      'rels p:tomo ishida: "Neighbour, garden help" · "Gave lilies, enjoys quiet" (met t=22465)',
      'rels p:tomo street vendor: "Tomo" · "Street vendor" · "Cheap takoyaki, small pleasure" (met t=29783)',
      'log: "I’m grateful for the lilies Tomo gave, they’ll be at the shrine tomorrow"',
      'log: "walked home with a cheap takoyaki from Tomo"',
    ],
  },
  {
    id: 'p:mrs. takahashi', name: 'Mrs. Takahashi', kind: 'townsperson', relation: 'Omar Takahashi\'s mother', gender: 'f',
    born: { y: 1950, m: 1, d: 24 }, occupation: 'retired', workplace: null,
    home: { sameAs: 'n35' }, household: { size: 2, members: ['n35'] },
    big5: { O: 0.4, C: 0.7, E: 0.45, A: 0.7, N: 0.55 }, contact: {},
    cause: 'household of Omar Takahashi completed at migration (his life thread: his mother\'s health)', evidence: [],
  },
  // ---- people in his rels book he never met in the simulation (named in reflections) — kept exactly as he remembers
  { id: 'p:mrs. sato', name: 'Mrs. Sato', kind: 'canonised', gender: 'f', born: { y: 1957, m: 10, d: 5 }, occupation: 'owner of Pan-ya Mugi (bakery)', workplace: { name: 'Pan-ya Mugi' }, home: { district: 'Market District' }, household: { size: 2, members: [] }, big5: { O: 0.5, C: 0.7, E: 0.6, A: 0.8, N: 0.4 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:mrs. sato: "Neighbour shop owner" · "Gave a bun, friendly chat" (met t=72.9)'] },
  { id: 'p:mr. tanaka', name: 'Mr. Tanaka', kind: 'canonised', gender: 'm', born: { y: 1952, m: 4, d: 14 }, occupation: 'retired', workplace: null, regularAt: 'eat:Ramen Hoshi', home: { district: null }, household: { size: 2, members: [] }, big5: { O: 0.45, C: 0.65, E: 0.5, A: 0.65, N: 0.4 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:mr. tanaka: "Regular customer" · "Compliments napkin triangles"', 'log t≈120: "my napkin triangles got a compliment from Mr. Tanaka"'] },
  { id: 'p:maria', name: 'Maria', kind: 'canonised', gender: 'f', born: { y: 1984, m: 12, d: 2 }, occupation: null, workplace: null, home: { district: 'Kita Residential' }, household: { size: 3, members: [] }, big5: { O: 0.6, C: 0.5, E: 0.65, A: 0.65, N: 0.4 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:maria: "Neighbour in Kita Residential" · "Waves from across street"'] },
  { id: 'p:yuki sato', name: 'Yuki Sato', kind: 'canonised', born: { y: 1970, m: 2, d: 19 }, occupation: null, workplace: null, home: { district: 'Kita Residential' }, household: { size: 2, members: [] }, big5: { O: 0.5, C: 0.6, E: 0.5, A: 0.75, N: 0.4 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:yuki sato: "Neighbour" · "Brought lemons, brief smiles"'] },
  { id: 'p:haruki sato', name: 'Haruki Sato', kind: 'canonised', gender: 'm', born: { y: 1987, m: 6, d: 30 }, occupation: null, workplace: null, regularAt: 'eat:Ramen Hoshi', home: { district: null }, household: { size: 1, members: [] }, big5: { O: 0.5, C: 0.5, E: 0.5, A: 0.6, N: 0.45 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:haruki sato: "Regular at Ramen Hoshi" · "Likes napkin triangles"'] },
  { id: 'p:kenta mori', name: 'Kenta Mori', kind: 'canonised', gender: 'm', born: { y: 1993, m: 9, d: 12 }, occupation: null, workplace: null, regularAt: 'eat:Ramen Hoshi', home: { district: null }, household: { size: 1, members: [] }, big5: { O: 0.5, C: 0.55, E: 0.45, A: 0.6, N: 0.45 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:kenta mori: "Regular customer" · "Notices napkin triangles."'] },
  { id: 'p:mr. saito', name: 'Mr. Saito', kind: 'canonised', gender: 'm', born: { y: 1948, m: 3, d: 8 }, occupation: 'shrine caretaker', workplace: { name: 'the shrine', placeId: 'shrine#0' }, home: { district: 'Shrine Hill & Garden' }, household: { size: 2, members: [] }, big5: { O: 0.45, C: 0.8, E: 0.4, A: 0.7, N: 0.35 }, contact: {}, cause: MIGRATION_CAUSE, evidence: ['rels p:mr. saito: "Shrine caretaker" · "Appreciates lilies"'] },
  { id: 'p:regular customer', name: null, displayName: 'a regular customer at Ramen Hoshi', nameKnown: false, kind: 'canonised', born: { y: 1975, m: 1, d: 1 }, occupation: null, workplace: null, regularAt: 'eat:Ramen Hoshi', home: { district: null }, household: { size: 1, members: [] }, big5: { O: 0.5, C: 0.55, E: 0.5, A: 0.65, N: 0.4 }, contact: {}, cause: MIGRATION_CAUSE + ' (he never learned the name)', evidence: ['rels p:regular customer: "Frequent diner" · "Steady tipper" (met t=72.9)'] },
  { id: 'p:yatai stall owner', name: null, displayName: 'the late-night stall owner near the station', nameKnown: false, kind: 'canonised', born: { y: 1966, m: 1, d: 1 }, occupation: 'yatai keeper', workplace: { name: 'a late-night stall near the station', kind: 'yatai' }, home: { district: null }, household: { size: 1, members: [] }, big5: { O: 0.5, C: 0.55, E: 0.6, A: 0.65, N: 0.4 }, contact: {}, cause: MIGRATION_CAUSE + ' (he never learned the name)', evidence: ['rels p:yatai stall owner: "Runs late‑night stall near station" · "Cheap bowls, friendly smile"'] },
];

/** Every key in his rels book → a registry record. Town keys n<id> map to themselves (added by the registry). */
export const REL_ALIASES = {
  'p:kazuo': 'p:kazuo tanaka',
  'p:hana florist owner': 'p:hana',
  'p:hana florist': 'p:hana',             // "Bouquet delivery · Brightened kitchen today": Hana's shop delivered it
  'p:tomo street vendor': 'p:tomo ishida',
  'p:ana': 'n20',                         // Ana Ikeda, shopkeeper at Hana Florist (they spoke there, t≈31,600)
  'p:kenji sato': 'n26',                  // the only Kenji Sato in town; "regular at Pan-ya Mugi" fits a factory engineer
  'p:saki': 'n95',                        // "Counter co-worker": he believes Saki Yoshida cooks at Ramen Hoshi (rels n95)
};
export const REL_ALIAS_CONFIDENCE = { 'p:saki': 'probable', 'p:kenji sato': 'probable' };

/** rels entries that are not one person: kept as entities so every rels key still resolves. */
export const ENTITIES = {
  'p:makers row folks': { kind: 'group', name: 'Makers Row Folks', note: 'people he saw at image_to_json' },
  'p:homebrew‑tap staff': { kind: 'group', name: 'Homebrew-Tap staff', note: 'staff who served cheap pizza' },
  'p:homebrew-tap staff': { kind: 'group', name: 'Homebrew-Tap staff', note: 'same group, second spelling' },
  'p:neon sign mystery': { kind: 'object', name: 'Neon Sign Mystery', note: 'a sign seen from the tram' },
  'p:sakura linear park bench': { kind: 'place', name: 'Sakura Linear Park bench', note: 'his resting spot' },
};

/** Where his own memory disagrees with town.json: his belief stays his; the world fact stays the world's. */
export const BELIEF_MISMATCH = {
  n15: 'he remembers Ren Mori as the shopkeeper at Sakana-ya Umi who supplies fish; town.json has Ren at Hana Florist',
  n95: 'he remembers Saki Yoshida as a cook at Ramen Hoshi; town.json has Saki at Izakaya Tsuki',
  n101: 'he remembers Saki Sato as "Saka Sato"',
};

/**
 * Duplicate full names that appear in his log without an id. Resolved by the town's own schedules
 * (abstract-body _slot: factory/commute/centre staff are at work weekdays, odd ids also Saturdays).
 */
export const DUPLICATE_RESOLUTION = {
  'Takumi Hayashi': { keep: 67, why: 'rels n67, his coworker at Ramen Hoshi (144 chats)' },
  'Saki Hayashi': { keep: 47, why: 'rels n47; his Sat/Fri/Mon 11:15–11:21 chats were while n29 (community centre, odd id) was at work' },
  'Kaito Kato': { keep: 71, why: 'his Wed 10:04/11:42 and Sat 16:01 chats were while n81 (commuter, odd id) was at work' },
  'Takumi Suzuki': { keep: 78, why: 'his one chat (Sat 11:16 at Ramen Hoshi) was while n51 (factory, odd id) was at work' },
  'Tomas Ikeda': { keep: 34, why: 'both of his chats were on Sundays, when either could be free; kept by the lower id (ambiguous)' },
  'Maya Sato': { keep: 31, why: 'never met; kept by the lower id' },
};

/** First names that must stay unambiguous in town (inner circle and canonised people). */
export const RESERVED_FIRST = ['Omar', 'Takumi', 'Lena', 'Kazuo', 'Hana', 'Jun', 'Kei', 'Tomo', 'Keiko'];

export const RENAME_POOL = {
  m: ['Hayato', 'Daisuke', 'Shota', 'Ryota', 'Kazuki', 'Naoki', 'Masato', 'Yusuke', 'Tatsuya', 'Shingo', 'Atsushi', 'Makoto', 'Takeru', 'Kosuke', 'Yoshiki'],
  f: ['Ayumi', 'Chihiro', 'Misaki', 'Natsuki', 'Haruka', 'Yui', 'Kana', 'Erika', 'Megumi', 'Asuka', 'Sayaka', 'Noriko', 'Rie', 'Kaori', 'Shiori'],
};

/** The inner circle at migration (plan §10.1). Others join when closeness grows (CONFIG.promoteAt). */
export const INNER = ['p:mr. sato', 'n6', 'n35', 'n67', 'p:keiko moriyama', 'p:kazuo tanaka', 'p:hana'];

/** Explicit records for the inner circle's town people (age, Big Five, household) on top of town.json. */
export const INNER_TOWN = {
  n6: { born: { y: 1995, m: 10, d: 14 }, gender: 'f', big5: { O: 0.6, C: 0.75, E: 0.45, A: 0.6, N: 0.5 }, household: { size: 1, members: [] }, contact: { phone: true, line: true } },
  n35: { born: { y: 1981, m: 4, d: 22 }, gender: 'm', big5: { O: 0.5, C: 0.62, E: 0.3, A: 0.72, N: 0.55 }, household: { size: 2, members: ['p:mrs. takahashi'] }, contact: { phone: true, line: true } },
  n67: { born: { y: 1999, m: 1, d: 30 }, gender: 'm', big5: { O: 0.65, C: 0.6, E: 0.65, A: 0.72, N: 0.35 }, household: { size: 1, members: [] }, contact: { phone: true, line: true } },
};
