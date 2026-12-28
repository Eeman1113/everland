# server/life: shared contract for the Persistent Life subsystems

This file is the contract every subsystem module under `server/life/` is written against. The design rationale is in
`research/PERSISTENT_LIFE_PLAN.md`. The rules there (§0) are binding:

- causal, never scripted;
- continuous;
- nothing he thought is ever deleted;
- **he cannot die**;
- hidden rules;
- nothing invented;
- shared GPU;
- no intervention.

## Time

- `t` is absolute **game time in hours**, the existing clock. 1 game hour is 30 real seconds.
- `day = floor(t / 24) + 1` and `dow = day % 7`. Game day 1 is a Monday.
- **The pace stays as it is (owner's decision).** Every life process (habits, healing, friendship, seasons) runs in game
  time. Define every rate per game hour or per game day, in one exported `CONFIG` object per module.
- **Calendar epoch:** game day 1 = **2023-04-03 (Monday)**, the start of Japan's fiscal year. The date is
  `epoch + (day − 1)` days.
  - Weekdays match the existing `dow`.
  - 365/366-day years and real Gregorian months.
  - Today (game day 1339) is 2026-12-01, a Tuesday.
- **Age is derived, never stored.** The birth date is fixed so that he was 58 at genesis: born 1964, day of year from
  `hash('birthday|' + name)`, which keeps it deterministic.

## Determinism: no `Math.random` anywhere

`core/rng.mjs` exposes:

| Function | Returns |
|---|---|
| `u(...key)` | A uniform number in [0, 1) from a FNV-1a hash of the joined key and the life seed |
| `draw(p, ...key)` | `u(...key) < p` |
| `pick(arr, ...key)` | One element of `arr` |
| `normal(mu, sd, ...key)` | A normally distributed value |

- Keys always include the entity, the process and a time bucket, for example `('illness', 'cold', 'exposure', day, shiftIdx)`.
- The same causes give the same outcome after a restart or a replay.
- Chance only modulates processes that already have a cause. It never creates an event from nothing.

## Events: the causal record

`core/events.mjs` provides `createEvents({ dir, log })`:

- `emit({ type, t, actors?, place?, causes = [], effects = {}, perceived = true|false|'partial', text, line? })` returns
  an id.
  - The event is appended to `<dir>/events.jsonl` and never rewritten.
  - `causes` holds earlier event ids, or condition records such as `{ cond: 'sleepDebt', value: 3.2 }`.
  - `line`: when present, a log line is written to `log.txt` through `log(line)`.
- `get(id)`, `recent({ type?, since?, limit? })` and `chain(id, depth)` (causes and effects) serve the observer.
  Recent events are also kept in memory.
- **Log line prefixes.** Never reword the existing log lines (the `/lifelog` parser depends on them). New lines use these
  prefixes:
  - `· Takeshi Moriyama …`: an action you could see him take;
  - `[body]`, `[health]`, `[home]`, `[money]`, `[people]`, `[mind]`, `[memory]`, `[world]`: subsystem notes.

## Persistence

`core/store.mjs` provides `lifeStore(dir)`:

- `read(name)` / `write(name, obj)` handle `<BRAIN_DIR>/life/<name>.json`, written atomically (tmp file, rename, and a
  `.prev` copy).
- `append(name, obj)` writes to an append-only `<name>.jsonl`.
- Each module owns one `<name>.json`, which keeps the existing `state.json` mind under its 60 KB cap. It is already at
  59 KB; never put new state in `state.json`.
- Every module's state has `schema: N`, and `migrate(old)` upgrades it idempotently. A module given no saved state
  **seeds** itself deterministically, consistent with his saved mind and log (seeds may read the mind state; they may
  never contradict it).

## The module interface

Each subsystem `server/life/<name>/index.mjs` exports `create<Name>(deps)`:

```
deps = { rng, events, store, calendar, config?, llm?, budget?, town, people?, mindView }
   // mindView(): read-only snapshot of the Mind (identity, rels, goals, possessions, mem, wallet, …)
module = {
  name,
  load(saved | null, ctx) → void        // saved = store.read(name); null → seed
  serialize() → JSON                    // written by the host every save (20 s real)
  tick(ctx) → void                      // host calls ~every 1 s real (dt ≈ 0.033 game h); cheap (< 2 ms)
  onEvent(ev, ctx) → void               // every existing body/mind event (activityStart, activityEnd, arrived, paid,
                                        // earned, rode, boarded, alighted, chatStart, chatEnd, read, …) and life events
  perception(ctx) → { facts: string[], cues: string[] }  // ONLY what he could notice right now (hidden rules)
  promptCard(ctx, purpose) → string     // ≤ ~400 chars, first person, for plan/decide/reflect/chat prompts
  options(ctx) → Option[]               // extra legal options; legality enforced here, never by the LLM
  begin(option, ctx) → { minutes?, cost?, goalPatch? } | null   // option chosen and starting
  end(option, ctx) → void               // option finished (effects applied; events emitted with causes)
  observe() → JSON                      // full truth for the observer (/lifelog); he never sees this
  constraints?(ctx) → { cantWork?, mustRest?, speedMul?, … }  // body-driven limits other modules respect
}
ctx = { t, dt, clock /*calendar.at(t)*/, weather, activity:{state, kind, place, placeId, indoors}, pos, needs,
        body /*body module snapshot*/, wallet, mind: mindView() }
Option = { id, kind, label, minutes?, cost?, place?, pos?:{x,z}, hours?, needs? }  // ids namespaced: 'cook', 'shop:Supermarket', 'clinic', 'call:Keiko', 'laundry', …
```

- `onEvent` handlers must be idempotent per event id.
- Modules can call each other only through an injected `deps.hub.get('<name>')` and its public methods. No circular
  imports.

## The world (shared facts)

- **`town`** is `server/town.json`: places (id, kind, name, x, z, district, indoors), buildings, tramStops and npcs.
- **New canonical places** (supermarket, clinic, hospital, pharmacy, bank/ATM, konbini, Kazuo's workshop, post office)
  come from `server/life/data/places-extra.json`, owned by the economy agent. They must sit at real buildings or spots of
  the 3D town. Check the browser world's POIs in `src/world/**` and `src/data/**`; never put a place in the sea or on a
  road.
- **People** (`server/life/social`) are the canonical registry of persons: town npcs, family and off-island contacts, and
  the canonised people from his memories (Kazuo, Hana, Jun, Kei, Tomo).
  - No subsystem may refer to a person not in the registry.
  - New persons are created only through `people.create({ …, cause })`.

## Prompts and the LLM

- Modules never call the LLM on their own initiative per tick. A module that needs LLM work (an inner-circle life update,
  a memory chapter) asks `budget.request(kind, priority)` and must have a deterministic fallback for when it is refused
  or fails.
- The local model is `qwen3.5-text:9b`. It is shared, runs one request at a time, and takes about 2–19 s. Budget about 11
  calls per game day today. The integration may raise that to about 14; it may not go higher.

## Hard invariants (tests must assert them)

1. **The vital floor.** The body never reaches death. At critical severity the guaranteed rescue path fires: someone
   present calls an ambulance (or he gets himself to the clinic), then treatment, then survival. Every step is an event
   with causes.
2. Nothing in `events.jsonl`, `archive.jsonl` or `log.txt` is ever rewritten or truncated.
3. No `Math.random`. Running the same inputs twice gives byte-identical event streams.
4. A module handed the real saved mind (`state.json` copy) seeds itself without contradicting it.
5. The cost of a tick stays bounded. State files stay compact (each ≤ ~200 KB; archive overflow goes to `.jsonl`).

## Test data

These are read-only copies:
- Real state: `/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/state.json`
- Full log since genesis: `/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/log.txt`
- Parsed forensics: `.../scratchpad/forensics/events.json`, `days.json`
- Scripts: `research/takeshi-forensics/`

Tests live in `server/life/test/<name>.test.mjs` and run with `node server/life/test/<name>.test.mjs`. No test
frameworks and no npm dependencies.
