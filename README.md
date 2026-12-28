# everland

**A living, explorable miniature city where every building is one of my projects.**

everland is a cozy, Japanese-inspired isometric town built with vanilla JavaScript and three.js. Every one of my
**368 projects** — all 357 public GitHub repositories plus the 11 apps from my *2026 shipped* list that have no public
repo — has its own building, grouped into districts by topic. A population of rule-based citizens lives there:
they commute, work in the project buildings, shop in the market street, eat at food stalls, chat on benches, wait at
level crossings and ride the trams and trains. You are an observer: glide over the city and click any building to open
its project.

**▶ Live:** https://eeman1113.github.io/everland/

## Districts

| District | What lives there |
|---|---|
| Industrial District | 8 featured factories — rouged, crimeradar, openwspr, MLFS, race_in_progress, Bharat Varta, chronica, Daath |
| AI Quarter (east) | LLMs, agents, ML, vision and NLP projects |
| Arcade Street (west) | games, emulation, puzzles |
| Simulation Works (far west) | simulations, artificial life, 3D |
| Borrowed Books Quarter (north) | forks (reference copies) |
| Shōtengai market street | web apps and web toys, between real ramen shops and cafés |
| Writers Lane / Makers Row (south) | writing & reading tools, dev tools, personal projects |

A ★ lamp on a sign marks an app shipped in 2026. Dossiers show the GitHub description, language, topics, date, live site
and repository — nothing is invented; fields that aren't in the data are marked "not provided".

## The island
everland is an island: sand beaches and dunes ring the city, the river runs out to sea through two estuaries, and the
western mountain ends in a rocky headland. The ocean is a stylised, depth-coloured sea with caustics, refraction-like
seabed distortion, rolling shore waves and swash, built on the techniques of three-stylized-water. Out at sea, cargo
ships and a ferry (which docks at the island's jetty) pass by, sailboats heel in the wind, fishing boats stop to fish,
speedboats and jet-skis leave foam wakes, and a tow boat pulls a parasail. On the sand: lifeguards, kiosks, beach huts,
sunbathers on towels and loungers, swimmers, beach-ball games, sand castles and waterline walks — busier on Saturdays
and packed on Sundays. Jellyfish, fish schools over coral reefs, turtles, a manta ray, dolphin pods, crabs and gulls
live along the coast, and every few hours a humpback whale surfaces offshore.

## The living city
- **Railways:** a main loop line with Everland Station and gated level crossings, plus the **Hana Line (花線)** — a
  double-track loop on its own right-of-way that weaves through the districts, crosses the river on truss bridges,
  dives through a mountain tunnel, stops at three stations and has a depot spur with a shunting engine.
- **Trams:** line 1 loops the centre; line 3 branches off at Kōen and shuttles south across the river.
- **Ever Bus (えばーバス):** two city loops from the Everland Bus Depot cover what the rails don't — the **Hamabe Line**
  (ryokan & beach, event hall, university, sports hall, Hamabe Heights) and the **Minato Line** (Minato Mansion &
  beach, the port and fish market, the power station, the supermarket) — with kerbside shelters and real dwell times.
  On school days two yellow **school / kindergarten buses** leave the depot before dawn, pick the children up at stops
  by their homes, drop them at the school and Hiyoko Nursery, and bring them home after the after-school club.
- **Citizens:** personalities, needs, daily schedules, A* pathfinding, crowd avoidance, umbrellas in the rain, chats with
  speech bubbles, and transit trips.
- **Day/night & weather:** art-directed sun path, golden hour, blue hour, moonlit nights with real lamp light, rain with
  puddles and splashes, drifting cloud shadows.
- **Live pixel-art map:** the minimap and city map are drawn at 1 px = 1 m from the real city, with every citizen, train
  and tram moving on it.
- **Original lo-fi soundtrack** and ambience, synthesised in code.

## The resident
**Hosted, 24/7:** Takeshi Moriyama lives on a server whether or not anyone has the site open. A page with the resident code
watches him through a read-only feed (https://singh-courses-duties-privilege.trycloudflare.com/api/brain/presence).
See [`server/README.md`](server/README.md) for the setup, routes and `log.txt`.

### Running the brain locally
When everland runs on a local dev server with Groq API keys, one citizen is not rule-based. A *Mind* (an LLM)
lives their life: on first boot it invents who they are, and from then on they plan each day, go to work,
eat, ride the trams, wander into project buildings, chat with townspeople, earn and spend money, keep
relationships and personal goals, and reflect each night. Nobody prompts them, and they believe it's an ordinary town. When you
close the tab their life carries on: on the next visit the clock has moved on and they remember what they did.
You only see their speech bubbles. A tiny ★ over their head lets you find them.

```bash
echo 'GROQ_API_KEYS=gsk_...,gsk_...' > .env    # gitignored; one or more keys
npm run dev                                     # the resident appears; their mind is saved in .everland-brain/
```
- `server/brainPlugin.js`: a Vite dev/preview plugin that proxies Groq. It rotates the key × model pairs on their rate limits,
  and the keys never reach the browser. It also stores the mind in `.everland-brain/` (gitignored) and writes a readable `life.log` there.
- `src/mind/Mind.js` (+ `memory.js`, `prompts.js`): identity, memory stream, daily plan, decisions, conversations,
  nightly reflection, catch-up after a gap. It stays within ~10 calls per game day and falls back to habit when quota runs out.
- `src/mind/Body.js`: the adapter to the simulation (options, perception, travel, wages, conversations, persistence).
- The static GitHub Pages build has no `/api/brain`, so there is no resident there and nothing changes.
- `node scripts/mind-sim.mjs --dry` runs the mind against a mock town; `node scripts/brain-smoke.mjs` checks a running dev server.
- To start a new life, stop the server and delete `.everland-brain/state.json` and `state.prev.json`.

## Controls
WASD / arrows or drag — glide · Mouse wheel — zoom (toward the cursor) · Click — open a building or follow a citizen ·
E — inspect what's under the centre · M — city map · I — journal · Esc — pause / close

## Run locally
```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # static site in dist/
npm run preview
```

## Deploy (GitHub Pages)
Pushing to `main` runs `.github/workflows/deploy.yml`, which builds the site and publishes `dist/` to GitHub Pages
(Settings → Pages → Source: GitHub Actions). `vite.config.js` uses a relative base, so it works under any repo path.

## Regenerating data & assets
- `research/github_repos_raw.jsonl` — `gh api --paginate "users/Eeman1113/repos?per_page=100&type=owner"`
- `node scripts/build-projects.mjs` → `src/data/repos.json` (district classification + 2026 list merge)
- `node scripts/synth-audio.mjs`, `node scripts/synth-lofi.mjs` → original ambience & music
- `node scripts/prepare-assets.mjs` → copies the selected CC0 assets and writes `research/ASSET_MANIFEST.json`

Design notes live in `research/` (asset research, world design, technical architecture, map design).

---

## Credits

everland stands on the generous work of many people. Thank you.

### 3D models
- **[Kenney](https://kenney.nl)** (Kenney Vleugels) — CC0 1.0. City Kit (Commercial), City Kit (Suburban),
  City Kit (Industrial), City Kit (Roads), Factory Kit, Train Kit, Car Kit, Mini Characters (every citizen and their
  animations), Nature Kit. Original licence files are kept beside each kit in `public/assets/models/`.
- **[Quaternius](https://quaternius.com)** — CC0 / Public Domain, via [Poly Pizza](https://poly.pizza): Tree models
  ([i4QMw4L64D](https://poly.pizza/m/i4QMw4L64D), [qZtx0AHhcy](https://poly.pizza/m/qZtx0AHhcy),
  [b0boebSV1r](https://poly.pizza/m/b0boebSV1r)), "Bush with Flowers" ([U1ymDy8tbY](https://poly.pizza/m/U1ymDy8tbY)),
  "Bushes" ([J2h3HrO356](https://poly.pizza/m/J2h3HrO356)).
- **[Quaternius](https://quaternius.com)** — CC0 1.0: the Ever Bus city buses and the yellow school / kindergarten
  buses are the "Bus" and "SchoolBus" of the [LowPoly Public Transport](https://quaternius.com/packs/publictransport.html)
  pack ([author's upload](https://opengameart.org/content/lowpoly-public-transport)), converted and re-coloured by
  `scripts/convert-buses.mjs`.
- **Isa Lousberg** — CC0 / Public Domain, via Poly Pizza: "Bush Large" ([VKKkva9Whj](https://poly.pizza/m/VKKkva9Whj)),
  "Hedge Straight Long" ([So5EAOMoNy](https://poly.pizza/m/So5EAOMoNy)).
- **Poly by Google** — CC-BY 3.0, via Poly Pizza: "Factory" ([fCiJW5Qdgbf](https://poly.pizza/m/fCiJW5Qdgbf)),
  "Factory" ([fYFSfCNjt4X](https://poly.pizza/m/fYFSfCNjt4X)), "Factory" ([3mmIBtmmkkW](https://poly.pizza/m/3mmIBtmmkkW)).
- **Robert Schlyter** — CC-BY 3.0, via Poly Pizza: "Factory" ([5nv98CqGjqR](https://poly.pizza/m/5nv98CqGjqR)).
- **Jasmine Roberts** — CC-BY 3.0 ([licence](https://creativecommons.org/licenses/by/3.0/)), via Poly Pizza: "Vespa"
  ([blGLclvvdEM](https://poly.pizza/m/blGLclvvdEM)) is the resident's scooter, re-centred, scaled and re-coloured by
  `scripts/convert-scooter.mjs`.

### Ocean & beach models (via [Poly Pizza](https://poly.pizza) and Kenney)
- **Kenney** — Watercraft Kit & Pirate Kit (ships, boats, buoys, piers, palms, rocks) — CC0 1.0.
- **Quaternius** — humpback whale, dolphin, manta ray, 11 animated fish, cruise ship, wooden sailboat, dinghy, jetties,
  dock, shack, kiosk stand, palms, rocks — CC0 / Public Domain.
- **Mohabins** — leafy seaweed — CC0. **MiniPoly** — coral reef sets (set 1 CC0; sets 2–5 CC-BY 3.0).
- CC-BY 3.0, with thanks: **Poly by Google** (sailing yacht, kayak, rowboat, jellyfish, sea turtle, gulls, starfish,
  coral, kelp, deck chair, beach ball, parachute canopy, life ring and more), **S. Paul Michael** (beach umbrellas and
  sun loungers), **Alex Safayan** (container ship, yacht), **jeremy** (crab, surfboard), **Kelli Ray** (purple coral),
  **Laney XR Labs** (ribbon seaweed), **the_ normalgamer**, **Daniel Doran** (lifeguard tower), **sirkitree** (striped
  beach hut).
- Per-model author, page link and licence: [`public/assets/models/ocean/OCEAN_ASSETS.json`](public/assets/models/ocean/OCEAN_ASSETS.json)
  and the "Ocean & beach" section of [`public/assets/ATTRIBUTIONS.md`](public/assets/ATTRIBUTIONS.md).

### Textures & HDRIs
- **[Poly Haven](https://polyhaven.com)** — CC0 1.0. HDRIs: Kloofendal 48d Partly Cloudy (Pure Sky) and Belfast Sunset
  (Pure Sky) by Greg Zaal & Jarod Guest, Satara Night (No Lamps). Textures: Asphalt 02, Rectangular Paving,
  Cobblestone Floor 04, Aerial Grass Rock, Gravel Concrete 03, Wood Planks, Concrete Floor Worn 001.
- **Water & sand textures** (normal, caustic, foam, noise maps; beach sand colour & normal) from
  [three-stylized-water](https://github.com/norio/three-stylized-water) — MIT, © 2025 MatrixRex, © 2026 norio.

### Code adapted from other projects
- **Tree & foliage generator** — from [tokyo-platform](https://github.com/norio/tokyo-platform) by **norio** (MIT © 2026),
  vendored in `src/vendor/tokyo-platform/` (with a small blossom-palette addition for the sakura).
- **Stylised water technique** — after *Uber Stylized Water* by **MatrixRex** (MIT © 2025) and its three.js port
  [three-stylized-water](https://github.com/norio/three-stylized-water) by **norio** (MIT © 2026), re-implemented in GLSL.
- **Pixel-art core** — [codixel](https://github.com/mankidev/codixel) by **mankidev** (MIT), vendored in
  `src/vendor/codixel/`, used to draw the live pixel map.

### Audio
- **[Kenney](https://kenney.nl)** — CC0 1.0: RPG Audio, Interface Sounds, Impact Sounds (footsteps, UI, bells).
- Ambience, transport sounds and the background lo-fi music are original, synthesised in `scripts/`.

### Fonts
Shippori Mincho, Zen Kaku Gothic New and DM Mono — SIL Open Font License, served by Google Fonts.

### Libraries
[three.js](https://threejs.org) (MIT), [GSAP](https://gsap.com) (GSAP Standard License),
[Howler.js](https://howlerjs.com) (MIT), [Vite](https://vite.dev) (MIT), [glTF-Transform](https://gltf-transform.dev) (MIT).

### Design references
Pixel-map design research: [80.lv on Dorfromantik's minimalist cozy design](https://80.lv/articles/how-dorfromantik-expands-its-cozy-world-through-minimalist-design),
[Slynyrd Pixelblog](https://www.slynyrd.com/blog/2021/11/30/pixelblog-35-top-down-interiors),
[budgetpixel](https://budgetpixel.com/blog/how-to-create-a-cozy-pixel-art-scene-in-5-steps). Architecture references:
Wikipedia articles on machiya and shōtengai. All of everland's art direction is original.

A complete per-file list is in [`public/assets/ATTRIBUTIONS.md`](public/assets/ATTRIBUTIONS.md) and
[`research/ASSET_MANIFEST.json`](research/ASSET_MANIFEST.json).

## Licence
everland's own code is © Eeman Majumder. Third-party assets and code keep their original licences listed above.
