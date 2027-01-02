# Attributions

everland uses CC0 assets, original work and a few CC-BY 3.0 models (marked below: those require attribution).
For the CC0 ones credit is given because the creators deserve it.

## 3D models — Kenney (www.kenney.nl) — CC0 1.0
City Kit (Commercial), City Kit (Suburban), City Kit (Industrial), City Kit (Roads), Factory Kit,
Train Kit, Car Kit, Mini Characters, Nature Kit.
Each folder contains the original `LICENSE-<pack>.txt`.

## 3D models — Quaternius (quaternius.com) — CC0 1.0
- "Bus" and "SchoolBus" from the LowPoly Public Transport pack — https://quaternius.com/packs/publictransport.html
  (author's upload: https://opengameart.org/content/lowpoly-public-transport) → `models/vehicles/bus-city.glb`,
  `models/vehicles/bus-school.glb` (converted, re-coloured into the Ever Bus and school-bus liveries by
  `scripts/convert-buses.mjs`). Licence: `models/vehicles/LICENSE-quaternius-public-transport.txt`.

## 3D models — Poly Pizza (poly.pizza)
CC0 / Public Domain (no attribution required):
- Trees (`models/polypizza/trees/tree_a|b|c.glb`) — Quaternius — https://poly.pizza/m/i4QMw4L64D, /m/qZtx0AHhcy, /m/b0boebSV1r
- Bush with Flowers, Bushes — Quaternius — https://poly.pizza/m/U1ymDy8tbY, /m/J2h3HrO356
- Bush Large, Hedge Straight Long — Isa Lousberg — https://poly.pizza/m/VKKkva9Whj, /m/So5EAOMoNy

CC-BY 3.0 (attribution required):
- "Vespa" by **Jasmine Roberts** — https://poly.pizza/m/blGLclvvdEM — CC-BY 3.0 (https://creativecommons.org/licenses/by/3.0/)
  → `models/vehicles/scooter.glb` (the resident's scooter). Downloaded from that page's own link
  (https://static.poly.pizza/b771a0df-3c43-42a9-b0dd-6e3d10a83b31.glb); modified by `scripts/convert-scooter.mjs`:
  Also rendered to `lifelog/img/scooter.png` (the /lifelog scooter card), same licence and credit.
  re-centred, scaled to 1.6 m, re-coloured (pale sage body). Licence note: `models/vehicles/LICENSE-scooter-vespa.txt`.
- "Factory" by Poly by Google — https://poly.pizza/m/fCiJW5Qdgbf (factory_a.glb)
- "Factory" by Robert Schlyter — https://poly.pizza/m/5nv98CqGjqR (factory_b.glb)
- "Factory" by Poly by Google — https://poly.pizza/m/fYFSfCNjt4X (factory_c.glb)
- "Factory" by Poly by Google — https://poly.pizza/m/3mmIBtmmkkW (factory_d.glb)

## Audio — Kenney — CC0 1.0
RPG Audio, Interface Sounds, Impact Sounds (transcoded from OGG to MP3).

## HDRIs and textures — Poly Haven (polyhaven.com) — CC0 1.0
HDRIs: Kloofendal 48d Partly Cloudy (Pure Sky), Belfast Sunset (Pure Sky), Satara Night (No Lamps).
Textures: Asphalt 02, Rectangular Paving, Cobblestone Floor 04, Aerial Grass Rock, Gravel Concrete 03,
Wood Planks, Concrete Floor Worn 001.

## Original work (this project)
- Ambience, transport and steam audio: synthesised by `scripts/synth-audio.mjs`.
- Background music "everland lo-fi" (original composition): synthesised by `scripts/synth-lofi.mjs`.
- Japanese architecture, trams, station, shrine, torii, clock tower, utility poles, vending machines,
  railway track, river water, lanterns, signage textures: procedural code in `src/world/`.

## Libraries
three.js (MIT), GSAP (GSAP Standard License), Howler.js (MIT), Vite (MIT), glTF-Transform (MIT).

## Fonts
Shippori Mincho, Zen Kaku Gothic New, DM Mono — SIL Open Font License, served by Google Fonts.

## Code & textures from other projects (MIT)
- Tree & foliage generator: `src/vendor/tokyo-platform/` from [norio/tokyo-platform](https://github.com/norio/tokyo-platform) — MIT © 2026 norio.
- Water technique and water textures (`assets/textures/water/`): [norio/three-stylized-water](https://github.com/norio/three-stylized-water), a port of Uber Stylized Water — MIT © 2025 MatrixRex, © 2026 norio.

## Ocean & beach (`assets/models/ocean/`, island update)
Full per-file metadata (bounds, tris, animations, suggested scale) in `assets/models/ocean/OCEAN_ASSETS.json`.

### 3D models — Kenney (www.kenney.nl) — CC0 1.0
- Watercraft Kit — https://kenney.nl/assets/watercraft-kit (`ocean/ships/kenney_*`, `ocean/boats/kenney_*`; licence file `LICENSE-kenney-watercraft-kit.txt`)
- Pirate Kit — https://kenney.nl/assets/pirate-kit (`ocean/reef/kenney_*`, `ocean/beach/kenney_*`; licence file `LICENSE-kenney-pirate-kit.txt`)

### 3D models — Poly Pizza — CC0 / Public Domain (no attribution required)
- "Cruise Ship" by Quaternius — https://poly.pizza/m/yq9EKmEmfC (`ocean/ships/cruise_ship.glb`)
- "Sail Boat" by Quaternius — https://poly.pizza/m/BgSZXwmm7k (`ocean/boats/sailboat_wooden.glb`)
- "Lifeboat" by Quaternius — https://poly.pizza/m/Bkd4KKQA4O (`ocean/boats/inflatable_lifeboat.glb`)
- "Whale" by Quaternius — https://poly.pizza/m/JGFwp6xWgk (`ocean/marine/whale_humpback.glb`)
- "Dolphin" by Quaternius — https://poly.pizza/m/3LzFgI3GLO (`ocean/marine/dolphin.glb`)
- "Manta ray" by Quaternius — https://poly.pizza/m/yzD8b7ZHZm (`ocean/marine/manta_ray.glb`)
- "Blue Tang" by Quaternius — https://poly.pizza/m/TQaMo8GTJl (`ocean/marine/fish_blue_tang.glb`)
- "Butterfly Fish" by Quaternius — https://poly.pizza/m/s2MkBeSzGy (`ocean/marine/fish_butterfly.glb`)
- "Clownfish" by Quaternius — https://poly.pizza/m/769fHo3eEB (`ocean/marine/fish_clownfish.glb`)
- "Yellow Tang" by Quaternius — https://poly.pizza/m/CrDlkPLon0 (`ocean/marine/fish_yellow_tang.glb`)
- "Moorish Idol" by Quaternius — https://poly.pizza/m/M0UX3rVvNX (`ocean/marine/fish_moorish_idol.glb`)
- "Tuna" by Quaternius — https://poly.pizza/m/1tycAcvSVW (`ocean/marine/fish_tuna.glb`)
- "Red Snapper" by Quaternius — https://poly.pizza/m/BRKfDKwPTv (`ocean/marine/fish_red_snapper.glb`)
- "Parrot Fish" by Quaternius — https://poly.pizza/m/lj0WFfJkbb (`ocean/marine/fish_parrot.glb`)
- "Fish" by Quaternius — https://poly.pizza/m/XWl86YFtpF (`ocean/marine/fish_silver.glb`)
- "Swordfish" by Quaternius — https://poly.pizza/m/7hMOlBjln0 (`ocean/marine/fish_swordfish.glb`)
- "Coral Reef Set" by MiniPoly — https://poly.pizza/m/74GL45Fvdh (`ocean/reef/coral_reef_set1.glb`)
- "Seaweed" by Mohabins — https://poly.pizza/m/oYxUdpyc4u (`ocean/reef/seaweed_leafy.glb`)
- "Rock" by Quaternius — https://poly.pizza/m/RtLRqYjfMs (`ocean/reef/sea_rock_cluster.glb`)
- "Rocks" by Quaternius — https://poly.pizza/m/gYhoEOKItJ (`ocean/reef/sea_rocks_set.glb`)
- "Dock Long" by Quaternius — https://poly.pizza/m/bN9Oz3niNm (`ocean/beach/dock_long.glb`)
- "Dock Wide" by Quaternius — https://poly.pizza/m/XndOrGa7rN (`ocean/beach/dock_wide.glb`)
- "Dock Stairs" by Quaternius — https://poly.pizza/m/IaUtCxMAxg (`ocean/beach/dock_stairs.glb`)
- "Dock" by Quaternius — https://poly.pizza/m/XViKoBh2UN (`ocean/beach/dock.glb`)
- "Shack" by Quaternius — https://poly.pizza/m/dlMcSexDWI (`ocean/beach/shack.glb`)
- "Market Stand" by Quaternius — https://poly.pizza/m/DGIM5HGISb (`ocean/beach/kiosk_market_stand.glb`)
- "Palm Tree" by Quaternius — https://poly.pizza/m/A6cKJYFsIb (`ocean/beach/palm_tree_a.glb`)
- "Palm Tree" by Quaternius — https://poly.pizza/m/DsrrAYmucG (`ocean/beach/palm_tree_b.glb`)
- "Palm Trees" by Quaternius — https://poly.pizza/m/VYslw9DEi6 (`ocean/beach/palm_trees_set.glb`)

### 3D models — Poly Pizza — CC-BY 3.0 (attribution REQUIRED, https://creativecommons.org/licenses/by/3.0/)
- "Container Ship" by **Alex Safayan** — https://poly.pizza/m/3AmDGcCu6Ll — CC-BY 3.0 (`ocean/ships/container_ship.glb`)
- "Yacht" by **Alex Safayan** — https://poly.pizza/m/9znU2c-dTSR — CC-BY 3.0 (`ocean/ships/yacht.glb`)
- "Sailboat" by **Poly by Google** — https://poly.pizza/m/7AOnch2wREC — CC-BY 3.0 (`ocean/boats/sailboat.glb`)
- "Kayak" by **Poly by Google** — https://poly.pizza/m/8d-cgFdVEVN — CC-BY 3.0 (`ocean/boats/kayak.glb`)
- "Rowboat" by **Poly by Google** — https://poly.pizza/m/adoP7kR7S17 — CC-BY 3.0 (`ocean/boats/rowboat.glb`)
- "Jellyfish" by **Poly by Google** — https://poly.pizza/m/dA5osnS0Rzj — CC-BY 3.0 (`ocean/marine/jellyfish_pink.glb`)
- "Jellyfish" by **Poly by Google** — https://poly.pizza/m/5PxIqPamrag — CC-BY 3.0 (`ocean/marine/jellyfish_orange.glb`)
- "Turtle" by **Poly by Google** — https://poly.pizza/m/fklSEvGm1Q8 — CC-BY 3.0 (`ocean/marine/sea_turtle.glb`)
- "Crab" by **jeremy** — https://poly.pizza/m/bmZ6-LnPmp0 — CC-BY 3.0 (`ocean/marine/crab.glb`)
- "Flying seagull" by **Poly by Google** — https://poly.pizza/m/6Tpj_vcWP3f — CC-BY 3.0 (`ocean/marine/seagull_flying.glb`)
- "Gull" by **Poly by Google** — https://poly.pizza/m/7sQHkW0ylJy — CC-BY 3.0 (`ocean/marine/seagull_standing.glb`)
- "Starfish" by **Poly by Google** — https://poly.pizza/m/6H-0K9IEr56 — CC-BY 3.0 (`ocean/marine/starfish.glb`) — embedded textures downscaled to 512px
- "Coral Reef Set2" by **MiniPoly** — https://poly.pizza/m/HdrPoAyuCJ — CC-BY 3.0 (`ocean/reef/coral_reef_set2.glb`)
- "Coral Reef Set3" by **MiniPoly** — https://poly.pizza/m/UyswwdHFiL — CC-BY 3.0 (`ocean/reef/coral_reef_set3.glb`)
- "Coral Reef Set4" by **MiniPoly** — https://poly.pizza/m/1mE2eYsGFD — CC-BY 3.0 (`ocean/reef/coral_reef_set4.glb`)
- "Coral Reef Set5" by **MiniPoly** — https://poly.pizza/m/AKpeJtOxNO — CC-BY 3.0 (`ocean/reef/coral_reef_set5.glb`)
- "Coral" by **Poly by Google** — https://poly.pizza/m/4KUXdtDdgHR — CC-BY 3.0 (`ocean/reef/coral_branch_red.glb`)
- "coral" by **Kelli Ray** — https://poly.pizza/m/7Cs3rTEcpcD — CC-BY 3.0 (`ocean/reef/coral_anemone_purple.glb`)
- "Seaweed" by **Laney XR Labs** — https://poly.pizza/m/461xlaa6SZW — CC-BY 3.0 (`ocean/reef/seaweed_ribbon.glb`)
- "Kelp" by **Poly by Google** — https://poly.pizza/m/4cFllH6Iazk — CC-BY 3.0 (`ocean/reef/kelp.glb`)
- "Red/White Beach Umbrella" by **S. Paul Michael** — https://poly.pizza/m/2li3sdSkmCI — CC-BY 3.0 (`ocean/beach/umbrella_red.glb`)
- "Blue/White Beach Umbrella" by **S. Paul Michael** — https://poly.pizza/m/1BLLDjRdxoa — CC-BY 3.0 (`ocean/beach/umbrella_blue.glb`)
- "Rainbow Beach Umbrella" by **S. Paul Michael** — https://poly.pizza/m/cAna-B5z-45 — CC-BY 3.0 (`ocean/beach/umbrella_rainbow.glb`)
- "Dark/Light Blue Beach Umbrella" by **S. Paul Michael** — https://poly.pizza/m/6x1EOUoapv3 — CC-BY 3.0 (`ocean/beach/umbrella_lightblue.glb`)
- "Teal Chaise Lounge Chair" by **S. Paul Michael** — https://poly.pizza/m/7DzApo8dST5 — CC-BY 3.0 (`ocean/beach/lounger_teal.glb`)
- "Orange Chaise Lounge Chair" by **S. Paul Michael** — https://poly.pizza/m/8ir-Gw1ZObm — CC-BY 3.0 (`ocean/beach/lounger_orange.glb`)
- "Beach chair" by **Poly by Google** — https://poly.pizza/m/9TN4PyhWvz1 — CC-BY 3.0 (`ocean/beach/beach_chair.glb`)
- "beach ball" by **the_ normalgamer** — https://poly.pizza/m/4IwPTeOmq6c — CC-BY 3.0 (`ocean/beach/beach_ball.glb`)
- "Lifeguard Tower" by **Daniel Doran** — https://poly.pizza/m/eTXK45QuLQT — CC-BY 3.0 (`ocean/beach/lifeguard_tower.glb`)
- "Carnival Booth" by **sirkitree** — https://poly.pizza/m/4NizXJZsuO2 — CC-BY 3.0 (`ocean/beach/beach_hut_striped.glb`)
- "Sand castle" by **Poly by Google** — https://poly.pizza/m/8PJfF1Q0B7T — CC-BY 3.0 (`ocean/beach/sand_castle.glb`)
- "Surfboard" by **jeremy** — https://poly.pizza/m/3js4cQ-O-p2 — CC-BY 3.0 (`ocean/beach/surfboard.glb`)
- "Parachute" by **Poly by Google** — https://poly.pizza/m/3Z7vJ96JIEB — CC-BY 3.0 (`ocean/beach/parasail_canopy.glb`) — embedded textures downscaled to 512px
- "Life preserver" by **Poly by Google** — https://poly.pizza/m/7n1vrlFN0GH — CC-BY 3.0 (`ocean/beach/life_ring.glb`)

Modified: textures in `reef/sea_rocks_set.glb` and `beach/palm_trees_set.glb` (CC0) and the two CC-BY files noted above were downscaled to 512px; geometry is unchanged.

### Textures — [norio/three-stylized-water](https://github.com/norio/three-stylized-water) — MIT © 2025 MatrixRex, © 2026 norio
- `assets/textures/ground/sand_color_1k.png`, `sand_normal_1k.png` (from `public/textures/scene/sand_*.png`, downscaled to 1024px; licence copy `assets/textures/ground/LICENSE-three-stylized-water.txt`)
- `assets/textures/water/normal3.png`, `foam2.png`, `noise2.png`, `noise3.png`, `noise4.png` (downscaled to 512px) and `caustic2.png`, `caustic3.png` (original 256px)
