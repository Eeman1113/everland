# server/town.json: the town as the always-on server sees it

The browser builds the 3D town; the server never loads three.js. Instead, a static description of the
town is exported once from a dev page (`await __lala.exportTown()` → `server/town.json`, committed). The
world is deterministic, so it doesn't drift. All positions are metres (x east, z south), y ignored.

```js
{
  "version": 1,
  "exportedAt": "ISO date",
  "places": [            // everything the resident can go to (one entry per POI)
    { "id": "eat:Ramen Hoshi", "kind": "eat", "name": "Ramen Hoshi", "x": -80.8, "z": -3.9, "district": "Market District", "indoors": true, "cost": 980 },
    // kinds: eat | cafe | shop | yatai | bench | square | park | shrine | garden | river | beach
    //        (bench/square/park/... are many; ids get a numeric suffix: "bench#12")
  ],
  "buildings": [         // one per project building (the resident can "visit" and read them)
    { "name": "chronica", "district": "sim", "districtName": "Simulation Works", "x": 33, "z": -12.5,
      "description": "…", "language": "JavaScript", "topics": [], "created": "2026-09-11", "website": "…" }
  ],
  "tramStops": [ { "id": "shotengai", "name": "Shōtengai", "line": 1, "x": -50, "z": 0 } ],
  "resident": {
    "homeIdx": 37, "home": { "x": -29.05, "z": -63.35, "district": "Kita Residential" },
    "work": { "name": "Ramen Hoshi", "kind": "food", "title": "Counter staff", "placeKind": "a small restaurant",
              "x": -80.8, "z": -3.9, "shift": [7, 16], "daysOff": [0, 3], "wagePerHour": 1100 },
    "model": "character-male-b"
  },
  "npcs": [              // the first 110 citizens (every graphics preset spawns at least these; ids are stable)
    { "id": 6, "name": "Lena Watanabe",
      "occupation": { "id": "cook", "label": "Cook", "work": "food", "shift": [10.5, 21] },
      "personality": { "id": "foodie", "label": "Foodie", "prefers": ["food", "yatai", "cafe"] },
      "home": { "x": 0, "z": 0, "district": "…" },
      "work": { "name": "Ramen Hoshi", "x": -80.8, "z": -3.9 } | null,
      "sleepAt": 23.1, "wakeAt": 6.0, "homeBy": 21.4, "lunchAt": 12.3 }
  ]
}
```

## Presence: what the server publishes (`GET /api/brain/presence`, read-only, public)
```js
{
  "v": 1, "seq": 1234,                      // seq increments on every change
  "clock": { "gameTime": 39.52, "day": 2, "hour": 15.52, "weather": "clear", "secondsPerHour": 30, "serverNow": 1797500736567 },
  "resident": {
    "name": "Takeshi Moriyama", "model": "character-male-b", "size": 1,
    "state": "walking" | "activity" | "indoors" | "riding",
    "kind": "work",                         // activity kind (Schedule ACTIVITY names: work, eat, cafe, shop, yatai, bench, square, park, shrine, garden, river, beach, home, sleep, stroll (=visit), think)
    "place": "Ramen Hoshi", "placeId": "eat:Ramen Hoshi" | "home" | "work" | "visit:chronica" | …,
    "from": { "x": -29, "z": -63 },          // where the current trip started
    "to":   { "x": -80.8, "z": -3.9 },        // where they are going / are
    "departT": 38.9, "arriveT": 39.4,         // game hours: trip start / arrival (state walking/riding between them)
    "untilT": 41.6,                           // activity end (game h)
    "indoors": true,
    "legs": null | [                          // the trip under way, leg by leg (game h); unknown modes → treat as walking
      { "mode": "walk",    "from": {…}, "to": {…}, "t0": 38.9,  "t1": 38.91 },
      { "mode": "scooter", "from": {…}, "to": {…}, "t0": 38.91, "t1": 38.935, "vehicle": "scooter" },
      { "mode": "walk",    "from": {…}, "to": {…}, "t0": 38.935, "t1": 38.945 }
      // a tram trip: walk → { "mode": "wait", "at": "Kōen" } → { "mode": "ride", "line": "tram 3", "fromStop", "toStop", "cost": 180 } → walk
    ],
    "travelMode": null | "walk" | "tram" | "scooter",   // the whole trip's mode (null when not travelling)
    "legMode": null | "walk" | "wait" | "ride" | "scooter"  // the leg under way (state "riding" on a ride or scooter leg)
  },
  "chat": null | { "with": 6, "name": "Lena Watanabe" },
  "bubbles": [ { "who": "me" | 6, "name": "Takeshi Moriyama", "text": "…", "t": 39.50, "untilMs": 1797500740000 } ]  // last few lines
}
```
## Travel (how long trips take; `abstract-body.mjs` header has the full model)
Trips are **physical**: each lasts as long as a watching browser's body needs to cover it for real at visible speeds
(1 real s = 2 game min), so someone following him with F sees one continuous journey. Route lengths are the browser's
real A* routes (`server/routes.json`: 4,173 measured pairs between his places; other pairs 1.2 × straight). Walking
1.9 m/s (×1.28 in the rain, as the sim's walkers hurry); his scooter 7 m/s ≈ 25 km/h (under the town's car speeds) + 6 s
to get on, 4 s to park, when he can ride it (owned, working, parked where he is) and it's dry; the town's own trams
(6 m/s, ~5 s per segment to start and stop, 9 s per stop, ×3 at night; line 1 a 306 m one-way loop with 2 trams ≈ every
54 s, line 3 a 383 m shuttle ≈ every 290 s each way) with the expected wait, half the headway. Dry: the tram only when it
beats walking by ≥ 10 s and 10 %; rain: whichever keeps him out of the rain (walking counts 3×), short hops on foot.
Home ⇄ Ramen Hoshi: 52 game min (26 s) by scooter, 121 (61 s) on foot. No upper cap. The `minutes` in the mind's
options come from the same planner.

Legs carry what a watcher needs to play them: `m` (metres of route), `speed` (m/s to keep), and on tram legs `stopId`,
`fromStopId`, `toStopId`, `lineNo`, `stops`; the scooter leg `km` (lived km for the odometer: route × 3). Events:
`boarded` / `alighted` (tram), `rode` (`{ type: 'rode', vehicle: 'scooter', from, to, minutes, km, text }`, once per
scooter trip), `arrived` (`minutes`, `mode`).

The browser plays the legs (`src/mind/Watcher.js`): walk / scooter (from where it's parked) / the server's tram stops on
a real tram, paced toward each leg's end within 0.8–1.3×. In view or followed it never fades or hops; behind, it simply
arrives late. Only out of view (with the destination out of view too) may it finish a trip discreetly.

`GET /api/brain/world` → `{ clock }` only (cheap, for clock sync). `GET /api/brain/health` → `{ ok, mode: "hosted" }`.
Everything else (`/chat`, `/state`, `/log`, `/budget`) is **not** exposed by the hosted server: the Groq
proxy is called in-process by the mind.
