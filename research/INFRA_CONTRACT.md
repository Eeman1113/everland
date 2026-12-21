# everland — infrastructure & professions expansion: shared contract

Source brief: `/Users/eemanmajumder/Downloads/everland_infrastructure_assets_professions_claude_brief.pdf` (read it).
Owner decisions (override the brief where they differ):
- **Use our own models** — every new facility is ORIGINAL procedural architecture in everland's cozy low-poly
  Japanese-town style (no Tevy/third-party building downloads). Existing installed assets (Kenney car kit: ambulance,
  firetruck, police, garbage-truck, delivery, truck, van; factory kit; ocean kit) may be reused.
- **Grow the island** to fit the new facilities — never squeeze them onto filled lots.
- **Include EVERY job listed in the brief** (sections 4A–4D + existing roles) as occupation definitions with a real
  workplace, schedule and task behaviour.
- **Performance is a requirement**: MEDIUM ≥ 35 fps at 1080p in city view, LOW playable on phones.

## Facility kinds (stable ids)
P0: `hospital`, `clinic`, `pharmacy`, `fireStation`, `policeStation` (keep existing koban as `policeBox`), `school`
(primary+secondary), `nursery`, `university`, `cityHall`, `municipalWorks`.
P1: `substation`, `powerPlant` (small, gas/solar), `waterPlant`, `wastewaterPlant`, `wasteDepot` (transfer + recycling),
`warehouse` (≥2), `coldStore`, `port` (ferry terminal + cargo quay + fish market; reuse the existing ferry jetty where
possible), `supermarket`, `hotel` (seaside ryokan), `apartment` (new residential blocks), `tramDepot`, `railDepot`.
P2: `library`, `museum`, `gym`/`sportsHall`, `sportsGround`, `eventHall`, `busDepot` (+ bus route only if a real bus
system is implemented).

## Model builders — `src/world/procedural/Civic.js` (architecture agent)
`export const CIVIC_BUILDERS = { hospital(spec), clinic(spec), ... }` — one per facility kind above.
Each returns a `THREE.Group` (front faces +z, origin at footprint centre on the ground) with
`userData = { footprint: [w, d], door: Vector3 (local), staffSpots: [Vector3 local, ...], visitorSpots: [...],
vehicleBays: [{ pos: Vector3, rot }], dynamic: [Object3D] (doors/shutters/gates that animate — NOT batched),
lights: [Vector3 local] }`. `spec = { w, d, seed, variant }` — builders must respect the requested footprint.
Use materials from `src/renderer/materials.js` (`mat`, `glowMat`, `signTex`) and kit helpers (`box`, `cyl`, `gableRoofGeo`,
`hipRoofGeo`) so the static batch merges them (few materials!). Name signs in English + Japanese.

## Plot reservation & registry — `src/world/infrastructure/InfrastructureBuilder.js` (foundation agent)
`src/data/infrastructure.js` lists facilities: `{ id, kind, name, jp, district, plot: {x, z, w, d, rot}, capacity:
{ staff, visitors }, hours: [open, close] | '24h', priority }`. The builder runs in `World.build()` BEFORE NavGrid,
places `CIVIC_BUILDERS[kind]` (or a placeholder box if missing), registers blockers via `World.put`, and pushes a POI
into `world.pois[kind]` (create the bucket):
`{ id, kind, name, pos: door (world), staffSpots: [Vector3], visitorSpots: [Vector3], vehicleBays: [...],
capacity, hours, facility: <registry entry>, staff: [] }`.
Also `world.facilities: Map<id, poi>`. Keep 368 project buildings housed.

## Occupations — `src/data/occupations.js` + `src/simulation/employment/*`, `src/simulation/population/*` (people agent)
Occupation def: `{ id, label, sector, workplace: <facility kind | existing kind>, shifts: [[start,end],...],
days: 'weekdays'|'all'|'rota', minAge, task: 'desk'|'patrol'|'drive'|'teach'|'care'|'counter'|'maintain'|'dock'|...,
uniform: { color, accessory? }, visible: bool }`. Demographic status (child, student, unemployed, caregiver, retiree,
tourist) is separate from occupation. Households with home capacity. Workplace capacity & job slots drive hiring —
never assign a job to a facility without free slots. Multi-rate simulation (near: full 10 Hz; mid: low rate; far:
aggregate) before raising the population.

## Dispatch & service events (vehicles agent ↔ people agent) — via `bus` (src/core/EventBus.js)
- `incident:new` `{ id, type: 'medical'|'fire'|'police', pos }` — emitted by the simulation (or random generator).
- `incident:dispatched` `{ id, unit }`, `incident:arrived` `{ id }`, `incident:resolved` `{ id }`.
- Service rounds: garbage trucks (wasteDepot ↔ streets), delivery vans/freight trucks (port/warehouse ↔ factories,
  supermarket, shōtengai), ambulances (hospital ↔ incidents), fire engines (fireStation), police patrol cars, buses (only
  if implemented). Vehicles use road paths; staff assigned to drive roles are linked to the vehicle via
  `vehicle.driverAgentId`.

## Testing rules (all agents)
Private Vite server with HMR off on your own port; own Chrome tab; **sound always off** (`g.save.settings.master=0;
g.audio.applyVolumes(); g.audio.started=true; g.player.enabled=true; g.started=true; g.ui.startGame();`) — never click
"Enter the town". Don't run `vite build`. Re-read any shared file right before editing (others are editing in
parallel). Report files changed, verification, fps, remaining issues.

## People-agent API (added by the people agent — vehicles/UI may rely on this)
- `g.agents.census()` → `{ residents, households, tourists, byDemographic, byOccupation, bySector, jobs: { slots, filled, byWorkplaceKind }, lod }`.
- Crew: every driver occupation carries `occupation.vehicleRole` ∈ `ambulance | fireEngine | police | garbage | delivery | freight |
  tram | train | ferry | bus | streetSweeper` and its agent gets `agent.vehicleRole` + `agent.workplace` (the depot POI).
  On clock-in/out the people agent emits `crew:onDuty` / `crew:offDuty` `{ agentId, uid, role, poiId, pos }`.
  `g.agents.crewFor(role, poiId?)` → on-duty, idle crew agents at that depot (array).
- Vehicles agent → people agent: `vehicle:crewAssign { vehicleId, agentId, role }` hides the agent "in the cab"
  (state `riding`, `agent.vehicleId`), `vehicle:crewRelease { vehicleId, agentId, pos? }` drops them back at `pos` or at their depot.
  Without these events drivers simply stay on standby at their depot's staffSpot.
- Incidents: on `incident:new` on-shift responders walk/run to `pos` (police: patrol officers always; medical/fire: on foot only if no
  `incident:dispatched` for that id arrives within ~3 s real time); they return to work on `incident:resolved` (or after ~1 game hour).
