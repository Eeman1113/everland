# server/life/host: the Persistent Life, wired into the live resident

`createHost()` builds the life core (`server/life/core`) and the seven subsystem modules on top of the running Mind
(`src/mind/Mind.js`) and abstract body (`server/abstract-body.mjs`). The rules of `server/life/CONTRACT.md` and
`research/PERSISTENT_LIFE_PLAN.md` §0 hold everywhere; this file says how the pieces meet.

## Boot order (server/resident-server.mjs)

1. `new AbstractBody(...)`, `new Mind(...)`.
2. `mind.restore(saved.mind)`: the saved mind is loaded synchronously (nothing awaited yet).
3. `createHost({ brainDir, town, body, mind, log, paths })`: the life starts **before the loop and before the mind
   wakes**.
   - Modules are registered and loaded in this order: economy, body, home, social, psyche, memory, wander (it seeds its
     curiosity map from memory, so it comes last). Each reads
     `<BRAIN_DIR>/life/<name>.json`; a module with no file seeds itself from the saved mind and `log.txt`.
   - The first run seeds everything and backfills memory from `log.txt`. That takes about 2 s, once, before the
     10 Hz loop starts, so no tick is starved.
4. `body.attachLife(host)` and `mind.attachLife(host.mindApi)`. The Mind now sends its own money moves to
   `economy.fromMind`, its state is migrated (schema 1 → 2, fingerprinted to `identity.name|born` and logged once), and
   the server gives it a seeded `rnd` (`host.rngFor('mind')`).
5. `mind.init(...)`: the catch-up runs now. Its estimated wages and meals therefore reach the economy's purses. Nightly
   rent is charged only for nights before the economy's rent cutover (`economy.mindRentNights`).

To run without the life, set `LIFE=off`. The resident then behaves exactly as before, and `src/mind/*` keeps working
in the browser's local mode, where no host is attached.

## Events: one path

- **The abstract body.** Every body event the Mind receives (`body.emit`) also goes to `host.fromBody`.
  - `activityStart`, `activityEnd`, `arrived`, `boarded`, `rode`, `chatStart`, `chatEnd`, `read`, `paid` and `habit`
    are written to `life/events.jsonl` with their fields in `effects` (`src: 'abstract-body'`).
  - The rest (`earned`, `said`, `alighted`) are dispatched without a record.
- **Life events.** Every life event goes through `events.on` → `dispatch`. Each module's `onEvent(ev, ctx)` receives
  the record with the body's fields lifted back to the top level (`kind`, `with`, `minutes`, `to`, …).
- **`react()`.** This is the host's own glue: a body `bill` (medical) is paid at the counter through `economy.pay`. The
  cost a body option quotes in `begin()` is never charged a second time.

## Ticks, ctx, saves

- `host.tick()` runs from the server loop, but at most every `CONFIG.tickH` (0.033 game h). `ctx` holds:
  - `t`, `dt`;
  - `clock` = `calendar.at(t)` and `weather` = `climate.state(t)` (plus `state`);
  - `activity` = `{ state, kind, act, optionId, place, placeId, indoors, legMode, travelMode }`. At home `kind` is
    `'home'` while `act` holds the real activity;
  - `pos`, `needs`, `wallet`, `mind` (a live read-only view: getters, never copies), `nearby`, and `body` =
    `body.snapshot()`.
- Module ticks are timed. `GET /api/brain/life?parts=host` shows the average and the maximum per module.
- `host.save()` runs with every 20 s save and on SIGTERM. It writes each module's `serialize()` atomically to
  `life/<name>.json`, and the host's own cooldowns to `life/host.json`.

## Options and activities

- `host.options()` merges every module's `options(ctx)` with the host's town options: the gym, the library and a
  konbini snack from `places-extra.json`, whenever those places are open. Ids are deduplicated and module options win.
  Each option is normalised:
  - `kind` is the id prefix (`cook`, `shop`, `clinic`, `call`, …). A social `visit:<person>` becomes kind `dropby`, so
    the Mind's building logic never sees it.
  - `minutes` is the real travel time (`body.minutesTo`), `dur` is the module's own duration, and `cost` is an
    estimate. Shop options are `paidBy: 'home'`: the household pays inside `end()`, so the body never adds a browse
    price.
  - `life.inPlace` covers calls, messages, medicine from the cupboard and phoning in sick: no travel, done where he is.
  - wander's options keep their own kind. Its **native** ones (`visit:<building>`, `eat:`/`cafe:`/`shop:<place>` of
    a real place) are offered through the host but done by the body's own goal: `native: true`, absent from
    `optionById`, so `goalFor` takes the plain path and a plan block naming one still resolves after the idea has gone.
    Its outdoor spots (`river:river#1`, …) are ordinary life options with `begin`/`end`.
  - For valuation, `mindApi.system1` adds each option's place (the same place key the body's `activityStart` names,
    `core/placekey.mjs`), a module's `needs`, and a live idea's or a dream's pull (`wander.boost(id)`).
- `abstract-body.options()` appends these options. A module option replaces a plain one with the same id (for example
  `shop:Marukō Supermarket`).
- `abstract-body.goalFor(id)` resolves a module option first (`_lifeGoal`). The goal is one of:
  - home;
  - the place where he already is;
  - a town.json place (a meeting at an izakaya);
  - a real building or a friend's door, by position.
- **Begin and end.** The body does the travelling and spends the time; the module applies its effects.
  - On arrival `_begin` calls `host.begin(opt)` → `module.begin(option, ctx)`. Its `minutes` becomes the duration. A
    `null` means the option is no longer legal: the goal ends at once and that id is hidden for
    `CONFIG.failCooldownH`, so it cannot loop.
  - When the activity ends, or is cut short by a hospital stay or a teleport, `_endLife` calls `host.end(opt)` →
    `module.end`, plus psyche's `begin`/`end` and the needs effects in `CONFIG.NEEDS`.
- **Constraints**, merged from body, economy and social:
  - `confinedTo`: the hospital, or waiting where he is for the ambulance. While it holds, the mind is not asked.
  - `onPhone` holds the current activity.
  - `canRideScooter` combines with `home.scooterUsable()` to gate the scooter.
  - `speedMul` slows walking legs; `appetiteMul` and `energyDecayMul` scale the decay of his needs.
  - `cantWork` and `mustRest` are read by the Mind (`_bodyFirst`). The economy's `schedule(t)` (holidays, cut hours,
    extra shifts; `enforceSchedule: true`) is the shift for both the body and the Mind.
- **The crowd.** `_slot(n, t)` asks `social.npcOverride(id)` first, as of now and in O(1):
  - `hidden` puts the person at home asleep;
  - `slot` (sick at home, or with Takeshi for a joint activity) puts them there;
  - `skipWork` gives them a day off.
- **Conversations.**
  - Before `mind.maybeTalk` the body asks `social.wantsToTalk({ ...ctx, nearby: [...near, ...presentAt] })`. A yes
    becomes `startChat(id, { initiator: 'npc', intent, topic })`, and the person speaks first.
  - Registry people who are not town npcs (Mr. Sato, …) can be in a chat as `virtual` partners.
- **Weather and daylight.** `climate.state(t).label` replaces the 3-state Markov chain; presence keeps
  `clear | cloudy | rain`. The calendar gives the date, season, holiday, sunrise and sunset to the Mind's clock and to
  `presence.clock`.

## The Mind with a life (src/mind/Mind.js, src/mind/prompts.js)

- **Money.** `opts.onMoney` is `economy.fromMind`, and the economy mirrors its own moves back through
  `mind.mirrorMoney`.
  - `earned` is not credited directly once payroll accrues (`economy.accrualOnly`).
  - Rent nights come from `economy.mindRentNights`.
  - Prices come from `economy.price`: the staff price at his own workplace, and the makanai option.
- **Memory.** Every `mem.add` also goes to `memory.add`, except in `_reflect`, where `memory.addReflection` stores the
  journal and the insights.
  - `_memsFor` uses `memory.retrieve` + `memory.recent`. The cards print dated `${m.when} · ${m.text}`.
  - `selfCard` shows `memory.selfContext(purpose)` and the modules' `promptCard`s instead of "My story so far". It
    shows his real age (`calendar.ageAt`).
  - Reflection drops `story` from the schema. Its JSON goes through `memory.addReflection`, and the rewritten beliefs,
    goals and people are applied. `st.story` stays as it was (frozen) and the "story so far:" log line stops.
  - The catch-up goes through `memory.check(…, { purpose: 'catchup' })`. People the gate proposes from the catch-up's
    `people[]` become `social.people.create({ name, cause })`. His spoken lines go through
    `memory.check(…, { purpose: 'speech' })`.
- **System 1.** When the plan or habit has a reason to ask the model, `_system1` hands the sensible legal options to
  psyche:
  - a strong habit → done without the LLM (logged `[system 1: habit]`);
  - no reason to deliberate → psyche's choice (`[system 1: instinct]`);
  - otherwise the model chooses among psyche's top 8 plus the plan's fallback.
  - A deliberate choice records `noteDecision` and an `expect({ arrived at … })`.
- **Reflection.** Psyche's deepest due item rides inside the nightly reflection call (`## Something I keep turning
  over` + `"think_over"` in the JSON), so there is no extra call. The rest get `fallbackReflection`.
- **Identity.** Every game hour psyche's identity proposals (likes, dislikes, beliefs) are applied by
  `mind.applyIdentityProposal`. Old values go to `archive.jsonl` (kind `identity`) and are never deleted; then
  `ackProposal`.
- **Conversations.**
  - The NPC side gets `social.npcCard(id, { intent, topic })`.
  - The follow-up JSON carries `PLANS_SCHEMA` → `social.applyLLMPlans`, in the same call.
  - The default feeling change of +0.3 is gone. `social.drainRelDeltas()` moves feelings by evidence.
  - `psyche.sayYo` decides whether his soft "yo" stays on a line.
- **Plan.** The plan prompt lists the life's ids ("Things I could also do today") and psyche's novelty hints, and the
  mood word is `psyche.mood().word`.
- **Budget.**
  - The Mind's cap is `dailyCalls` 12, clamped to 13 + 1 for the reflection, under a hard ceiling of 14 calls per game
    day.
  - Life modules ask `budget.request`, which `budget.connect` routes to `mind.lifeGrant`: only real slack after the
    plan, the reflection and the day's conversations, and low priority needs more slack.
  - The call itself goes through `mind.askLife`: one queue, counted.
- **Log lines.** New activities log new phrases from the option label (`Takeshi Moriyama cooks teishoku … for 0.4 h`);
  the existing phrases are unchanged.

## Observer API (read-only)

- `GET /api/brain/life?parts=economy,body,…,host` → `{ t, clock, weather, age, parts: { <name>: observe() } }`
  (gzip).
- `GET /api/brain/events?since=<seq>&limit=<n>&type=<t>` → `{ events, lastSeq }`. This reads the in-memory ring, or a
  binary search over `events.jsonl` byte offsets plus a forward read; it never reads the whole file.
- `GET /api/brain/chain?id=<eventId>&depth=3` → `events.chain`.
- `GET /api/brain/memory/search?q=&k=` → `memory.search`. It is read-only (`reinforce: false`): nothing is
  strengthened or recalled into the working set.
- `GET /api/brain/archive` is cached by size and mtime. Only the bytes appended since the last poll are parsed.

## Tests

- `TEST_TIMESCALE=<k>` runs game time k× faster (the body's clock, the Mind's timers, the fake LLM's latency). It is
  refused without `--dry`, without an explicit `BRAIN_DIR`, or on a live brain path.
- `node server/life/test/host.test.mjs` builds the whole stack on a copy of the real state, in-process with a fake
  clock and the fake LLM, and checks:
  - the migration invariants;
  - the prompt shapes and schemas;
  - module options end to end;
  - the money reconciliation;
  - the observer API's read-only search.
