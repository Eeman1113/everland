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
Trips are timed in **game** time (1 game hour = 30 real s), for the town the miniature depicts: map metres × 3 = lived
metres, × 1.3 for streets. Walking 4.5 km/h + 1 min at the doors; trams on a timetable (line 1 a one-way loop every
6 min, line 3 both ways every 8 min, ~25 km/h + 0.5 min per stop, ¥180), taken only when that saves ≥ 2 min and ≥ 10 %;
his own scooter (when the mind's `possessions()` has one; not in the rain; trips ≥ 60 map m) ~24 km/h + 2 min of
parking/helmet. Door to door 1–25 game min (home ⇄ Ramen Hoshi: 5 min on foot, 3 by scooter). The `minutes` in the
mind's options come from the same planner. Events: `boarded` / `alighted` (tram), `rode`
(`{ type: 'rode', vehicle: 'scooter', from, to, minutes, text }`, once per scooter trip), `arrived` (`minutes`, `mode`).

The browser acts the trip out with real A* walking, much slower than game time: `src/mind/Watcher.js` keeps up
(out of sight: it finishes the trip once the server has arrived; followed / in view: a brisk pace, then a quick fade).

`GET /api/brain/world` → `{ clock }` only (cheap, for clock sync). `GET /api/brain/health` → `{ ok, mode: "hosted" }`.
Everything else (`/chat`, `/state`, `/log`, `/budget`) is **not** exposed by the hosted server: the Groq
proxy is called in-process by the mind.
