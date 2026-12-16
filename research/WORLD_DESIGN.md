# everland — World Design

## Scale & coordinates
- **1 world unit = 1 metre.** `+x` = east, `+z` = south, `+y` = up. Ground plane at `y = 0`.
- Playable bounds: `x ∈ [-118, 118]`, `z ∈ [-108, 114]`. Beyond: fields + fog fade.
- Kenney scale factors (measured in scene): characters ×2.3 (≈1.6 m), suburban/commercial buildings ×8,
  industrial ×10, trees ×5–7, trains ×3.5, cars ×1.8, street lamps ×9.
- All coordinates below are the single source of truth in `src/data/layout.js`.

## Top-down layout

```
 z
-108 ┌──────────────────────────────────────────────────────────────────────────┐
     │  fields / bamboo                                                         │
 -82 │   ╭──────────────── RAILWAY LOOP (north straight) ═[STATION]═──────────╮ │
     │   │ RESIDENTIAL NORTH          │ STATION BLDG │     COMMUNITY  │ FACT A │ │
     │   │ houses · apartments        │ PLAZA (taxi, │     CENTRE     │ FACT B │ │
 -36 │   │ laundry, bikes             │ bikes, koban)│                │        │ │
 -30 │   │ ══════════ HIGASHI-DŌRI (tram) ═══════════════════════════════════  │ │
     │   │ MARKET DISTRICT   ┊R4     ╭─────────╮    ┊R5   FACT G │ FACT C │ D │ │
   0 │   │ ▓▓ SHŌTENGAI (pedestrian, lanterns) ▓▓▓│  CENTRAL │    ┊      ─┼─R6─┼──│ │
     │   │ shops · cafés · izakaya   ┊       │  SQUARE  │    ┊ FACT H │ FACT E │ F │ │
 +30 │   │ ══════════ MINAMI-DŌRI (tram) ════╰─────────╯═══════════════════════  │ │
     │   │ SAKURA LINEAR PARK · playground · benches                         │ │
 +50 │   ╰══════════════ RAILWAY LOOP (south) ═══╪ level crossing ═══════════╯ │
 +56 │  ≈≈≈≈≈≈≈≈≈ KAWA RIVER ≈≈≈(taiko bridge)≈≈≈║ road bridge ║≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈ │
 +72 │  SHRINE HILL + JAPANESE GARDEN │  RESIDENTIAL SOUTH  │  riverside park    │
+114 └──────────────────────────────────────────────────────────────────────────┘
    x=-118                              x=0                                 x=118
```

## Districts

| District | Extent | Character |
|---|---|---|
| **Transportation** | x −28…28, z −92…−36 | Everland Station (エバーランド駅): gabled hall, clock, ticket gates, 110 m island platform with canopy, vending machines, bike parking, taxi rank, koban |
| **Central Town Square** | circle r = 20 at (0, 0) | Cobblestone plaza, brick clock tower with copper roof (shows the in-game time), ring of cherry trees, benches, flower beds |
| **Market District** | x −98…−24, z −26…26 | Shōtengai along z = 0 from the square to x = −90: two-storey machiya shop-houses with noren, vertical signboards, lantern strings overhead; ramen, café, bakery, florist, bookshop, izakaya, grocer, yatai stalls |
| **Industrial District** | x 28…100, z −74…44 | 8 project factories on 20 × 22 m plots, yard machinery, chimneys with smoke, water tower, containers |
| **Residential North** | x −98…−30, z −76…−36 | Japanese two-storey houses, a 4-storey apartment block, block walls, bicycles, AC units, laundry |
| **Residential South** | x −30…100, z 74…108 | Mixed Kenney suburban houses + procedural houses along Kawabe-dōri (z = 88) |
| **Shrine hill & garden** | x −112…−34, z 72…112 | 9 m hill with stone stairs, torii gates, shrine, stone lanterns; koi pond with stepping stones and maples (observation hill) |
| **Sakura Linear Park** | x −46…46, z 34…46 | Strip park beside the railway: cherry trees, benches, playground |

## Road network
| Road | Centreline | Notes |
|---|---|---|
| Ekimae-dōri | x = 0, z −62 → −20 | Station plaza → square (2 lanes, tram crosses at z = −30) |
| Minami avenue | x = 0, z 20 → 108 | Square → level crossing (z = 50) → road bridge → south residential |
| Higashi-dōri | z = −30, x −96 → 98 | Tram line (north side) |
| Minami-dōri | z = 30, x −96 → 98 | Tram line (south side) |
| West avenue | x = −50, z −30 → 30 | Tram line (west side); shōtengai crosses at grade |
| East avenue | x = 50, z −30 → 30 | Tram line (east side) |
| Kōjō-dōri | x = 80, z −74 → 44 | Industrial spine |
| Nishi-dōri | x = −92, z −76 → 30 | Residential west |
| Kawabe-dōri | z = 88, x −30 → 100 | South bank |

Roads are 8 m carriageways with 3 m sidewalks (15 cm curbs), dashed centrelines, zebra crossings at every
junction, drainage grates along curbs, manholes. Traffic drives on the **left** (Japan).

## Transport
- **Railway:** single-track loop, rounded rectangle x ±106, z −82…50, corner radius 24, length ≈ 640 m.
  One 3-car EMU at 14 m/s, 18 s dwell at Everland Station. Level crossing (fumikiri) at (0, 50):
  barriers, flashing lights and bells trigger when the train is within 45 m. The station is on the north
  straight. Commuters board in the morning and get off in the evening.
- **Tram:** loop on Higashi/Minami-dōri and the west/east avenues (x ±50, z ±30, corner r = 10, ≈ 300 m).
  Two cream-and-green trams half a loop apart at 6 m/s. Stops: **Shōtengai** (−50, 0),
  **Ekimae** (0, −30), **Kōjō** (50, 0), **Kōen** (0, 30); 9 s dwell. Citizens ride when it saves walking.
- **Cars:** a few delivery vans, taxis and sedans loop on the outer roads, slowing for vehicles and the player.

## Waterways
Kawa River: east–west, centre z ≈ 63 with a gentle sine meander, 14 m wide, 1.6 m deep, stone embankments.
Bridges: road bridge at x = 0, red arched taiko-bashi at x = −58 (garden path), footbridge at x = 64.

## Landmarks
1. Clock tower in the square (0, 0)
2. Everland Station (0, −72)
3. Shrine + torii on the observation hill (−72, 94)
4. Koi garden pond (−46, 88)
5. Taiko-bashi red bridge (−58, 63)
6. Community centre (38, −52)
7. Water tower (96, 38)
8. Shōtengai lantern street (−56, 0)

## Building placement plan
- Shōtengai: shop-houses at 7–9 m frontage, facing the street at z = ±7, both sides, x −88…−24.
- Market back blocks (z ±14…26): Kenney commercial buildings (×8) for bulk + restaurants.
- Residential: lots of 12 × 12 m; houses face the nearest road; every lot gets 2–4 props (bike, plants, AC,
  laundry, mailbox).
- Factories: plots A (64, −54), B (95, −54), C (65, −12.5), D (95, −12.5), E (65, 12.5), F (95, 12.5),
  G (33, −12.5), H (33, 12.5). Each has a unique archetype (see `src/portfolio/Factories.js`).

## Navigation
A 1 m navigation grid covers the bounds (240 × 224 cells). Cell cost: sidewalk/plaza/path 1, park grass 1.6,
crosswalk 1.2, road 8 (jaywalking discouraged), blocked = buildings, water, rail (except crossings and
platform), props. A* with octile heuristic and a binary heap, then line-of-sight path smoothing.

## Expansion — every project gets a building (v2)
City renamed **everland**. Bounds grew to x ±250, z −235…240. An outer ring road (x ±230, z −215…222)
carries **tram line 2** (3 trams, 8 stops) in its centre; Higashi/Minami-dōri, Kōjō-dōri and Nishi-dōri
cross the railway loop at new level crossings to reach the outer districts.

| District | Streets | Projects |
|---|---|---|
| AI Quarter (east) | AI Avenue x=128, Model Street x=164, Frontier East x=200 | AI / ML / agents / NLP / vision |
| Arcade Street (west) | x=−128, Frontier West x=−200 | games |
| Simulation Works (far west) | Simulation Row x=−164 | simulation, artificial life, 3D |
| Borrowed Books Quarter (north) | Library Lane z=−110, Borrowed Books Lane z=−150, Frontier North z=−190 | forks |
| Writers Lane / Makers Row (south) | z=126, z=162, Frontier South z=197 | writing, personal, dev tools |
| Shōtengai | z=0 | web apps (3 of every 5 shops) |
| Industrial District | factory plots A–H | 8 featured projects |

Classification lives in `scripts/build-projects.mjs`; a district that overflows spills into a neighbouring
district, and any leftover empty lots become small parks. Result: 368 / 368 projects housed.
