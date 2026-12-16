# everland — Technical Architecture

Vanilla ES modules + three.js 0.187, bundled by Vite. No framework, no backend. Static output in `dist/`
(relative `base: './'`) deploys to GitHub Pages.

## Frame & simulation loop (`core/Game.js`)
```
requestAnimationFrame
 ├─ accumulate dt → fixed 10 Hz simulation ticks (AgentManager decisions, schedules, social, transport boarding)
 ├─ per-frame: player movement (variable dt, clamped), vehicle motion, agent interpolation
 │            (render pos = lerp(prev, cur, alpha)), animation mixers (visible only), particles
 ├─ DayNight → Lighting uniforms; Weather → rain/fog/wetness uniforms
 └─ Renderer: EffectComposer [Render → GTAO(HIGH) → Bloom(MED+) → TiltShift/Grade → Output → SMAA]
```

## Layers (each separated as the brief requires)
| Concern | Module |
|---|---|
| Decision making | `simulation/Schedule.js` (time-based plans), `simulation/Agent.js` (needs, state machine) |
| Pathfinding | `navigation/NavGrid.js` (cost raster built from layout), `navigation/AStar.js` (binary heap A*, LOS smoothing, path cache) |
| Movement | `simulation/Agent.js` path following at walking/running speed, avoidance via separation |
| Animation | `simulation/AgentView.js` — pooled skinned clones (SkeletonUtils) + AnimationMixer crossfades, only for visible agents |
| Rendering | `world/Instancer.js` merges every Kenney GLB into one geometry and draws all copies with one `InstancedMesh` |

## Population vs visible population
`AgentManager` simulates every citizen (LOW 80 / MEDIUM 120 / HIGH 160). Each sim tick it ranks agents
by distance to the camera target and assigns at most N skinned views (18/32/48). Agents outside the view
are moved along their paths at the same logical speed but skip animation and view updates entirely.
Agents that are indoors (home, work inside a building) have no view.

## Shared shader injection (`renderer/shaderPatch.js`)
All world materials get a small `onBeforeCompile` patch driven by global uniforms:
`uTime`, `uWind`, `uCloudShadow`, `uWet`, `uNight`. It provides wind sway (foliage only, gated by a
vertex attribute/material flag), scrolling cloud shadows, rain darkening + lower roughness, and night
emissive for window masks. One patch, zero extra draw calls.

## Assets (`core/AssetManager.js`)
GLTFLoader with a progress-reporting LoadingManager. Kenney GLBs → baked into the Instancer
(merged geometry + kit material); character GLBs → kept as templates for SkeletonUtils.clone.
Kit colormaps are scanned on a canvas to build a window emissive mask (pale-blue glass swatches).

## Data-driven content
- `data/layout.js` — every road, plot, POI, route and district polygon.
- `data/projects.js` — factory registry built from `data/projects.csv` (the owner's repository list).
  Featured factories reference repos by name; all fields come from the CSV. Missing fields (year, role,
  achievements, images) are shown as "not provided", never invented.
- `data/citizens.js` — names, occupations, personality archetypes.

## Persistence (`systems/SaveSystem.js`)
localStorage (wrapped in try/catch): settings, discovered factories, journal, clock.

## Quality presets
| | LOW | MEDIUM | HIGH |
|---|---|---|---|
| Pixel ratio | 1 | min(dpr,1.5) | min(dpr,2) |
| Shadows | 1024 | 2048 | 4096 |
| GTAO | off | off | on |
| Bloom | off | on | on |
| Tilt-shift | off | on | on |
| Citizens sim / visible | 80 / 18 | 120 / 32 | 160 / 48 |
| Particles | ×0.4 | ×0.7 | ×1 |
