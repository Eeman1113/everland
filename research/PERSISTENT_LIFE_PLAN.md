# Persistent Life: The Takeshi Plan

*Turning a persistent LLM character into a life that is hard to tell from a human one.*

Author: Eeman Majumder · Plan date: 2026-12-28 · Branch: `resident`

This plan builds Eeman Majumder's framework, *Persistent Life: a framework for autonomous agents and continuously evolving
worlds*, and its predecessor, *Generative Life Agents* (Research Square, 2025, doi:10.21203/rs.3.rs-7018899/v1). Takeshi
Moriyama is the first working instance of that framework. He has lived on a server since 2026-12-17 and has written
38,000+ lines of life so far.

The plan rests on three studies, all done on 2026-12-28:
1. **Architecture audit:** every loop, prompt, state field and cap in the current code, with file and line references.
2. **Forensic analysis of the whole life log since genesis:** 38,349 lines, 1,331 game days.
3. **Research grounding:**
   - believable agents: Generative Agents, Lyfe, Humanoid Agents, CoALA, Project Sid, and the 1,000-people simulation;
   - human cognition: forgetting, involuntary memory, affect inertia, habits, friendship hours, personality stability;
   - small-town Japanese life in the 2020s: wages, rent, pension, health insurance, climate, holidays, ramen-shop
     economics and scooter law.

Sources are listed in Appendix C. Wherever this plan gives a number, it gives where the number came from.

---

## 0. The rules of his world (non-negotiable)

These rules come from the owner. Every design decision below must satisfy all of them.

1. **Causal, never scripted.** Nothing "just happens" to him: every event has an antecedent the system can show.
   - Chance may change *how likely* a process is to fire, for example how infectious a customer is. It never creates an
     event from nothing. There are no dice-roll "life events".
   - The randomness that exists is seeded and replayable, so any day can be re-derived from its causes.
2. **Continuous.** His life is one unbroken line.
   - Updates are seamless: a ~0.5 s restart that resumes the same activity, trip and plan.
   - `log.txt` is append-only forever.
   - The state migrates forward. It is never reset.
3. **Nothing he thought is ever deleted.** The mind has a working set; whatever it lets go of goes to an append-only
   archive. Memory can fade, but the record of it never disappears. (In the paper's terms, death would be a memory purge,
   and we never purge.)
4. **He cannot die.** He can be seriously hurt, have accidents, catch diseases, and have an ambulance called. In the worst
   case, doctors or medicine always save him. Recovery takes real time and can leave lasting effects.
5. **Hidden rules (paper §2.5).** He never sees code, prompts, models or simulation settings. He learns his world only by
   living in it, and can form theories about it, which can be wrong.
6. **Nothing invented about the real world.** Facts about the maker's projects come only from the project data.
   - Everything in the town is part of one canonical world state.
   - Generation may fill gaps, but it never rewrites established facts (paper §5.4).
7. **Shared hardware.** The local model (`qwen3.5-text:9b` on Ollama) is shared with another app.
   - Requests go one at a time, and we never load a different model.
   - We never restart or reconfigure Ollama.
   - Cognition has to fit a budget.
8. **No intervention.** Nobody steers him. People can observe; the only inputs come from his world.

---

## 1. Where he is today: the baseline

### 1.1 Humanness scorecard (forensics, 0–5)

| Dimension | Score | Evidence |
|---|---|---|
| Day-level coherence | 3 | A sensible wake → work → eat → sleep pattern; sleep varies by about 1 h |
| Day-to-day variety | 1 | He works the same shifts 100% of the time; plans overlap 0.54–0.62 with the previous day |
| Time, ageing, seasons | **0** | 3.65 game years with no months, seasons or birthdays; always 58; always "a year of recovery" |
| Goals that progress | 1 | The scooter goal vanished at day 240 with ¥1.37M unspent; no real new goal after it |
| Memory and continuity | 1 | 302 consecutive identical stories; he "finished" *Norwegian Wood* three times |
| Relationships | 1 | 85% of conversations are with 3 coworkers; he starts every one; 2–4 lines each; NPCs disclose nothing |
| Promises kept | **0** | Joint coffee 3 times out of 133 promises; takoyaki 0 of 17; never once visited anyone's home |
| Emotion and consequences | 1 | 81% "steady/calm"; no setbacks in 3.6 years; fatigue changes nothing |
| Money realism | 1 | Prices and wage never change; 49% of his spending is at his own workplace |
| Body | 2 | 63% of improvised decisions cite hunger and are handled badly; never ill |
| Language | 1 | "yo" ×9,613; 47% of reflections open with "Lying in bed…"; rain in 94% |
| A moving world | **0** | No news, events, price changes or job changes; NPC names collide |
| Grounding | 1 | Invented people (Kazuo ×98, "Hana" ×38, Jun, Kei, Tomo); invented amounts |
| Initiative | 2 | 22% of decisions are improvised, mostly "hungry, but the plan says…" |

His own mind has noticed: "I want to break the monotony" appears in 16% of his private thoughts during conversations.
That one line sums up this plan.

### 1.2 Root causes (architecture audit)

1. **Broken time.** One game hour is 30 real seconds, so he lives 120 days per real day.
   - There is no year, month, season or holiday, and he never ages.
   - Memories are stamped `Ddd HH:MM` with no date, so a memory from 300 days ago looks like this week's
     (`util.js:186`, `prompts.js:78`).
2. **Thinking slower than time.**
   - A 2–19 s LLM call costs 4–38 game minutes, so decisions time out into habit after 6.5 s (`Mind.js:172`).
   - A 4-call conversation (20–75 s) is longer than the conversation's own time limit (36 s, `abstract-body.mjs:42`).
   - The pacing cap is about 11 LLM calls per game day, which is about 1,320 calls per real day.
3. **A frozen world.**
   - Prices are name hashes, the wage and rent are constant, and the weather is a 3-state Markov chain.
   - NPC days are `hash(id, hour)`. NPCs have no memory, never start contact, and cannot keep a promise.
4. **Invention leaks.** The catch-up narrative and the nightly reflection can create people, events, purchases and goal
   completions with no world check (`Mind.js:1295-1303`, `1401-1452`).
5. **Amnesia.**
   - He keeps 260 memories and 20 day summaries.
   - A 900-character story is rewritten from scratch every night, which is lossy over 1,300 rewrites.
   - Retrieval has a 20-game-hour recency half-life plus exact keyword matching. Years of life cannot be recalled; they
     exist only in the archive, which he cannot read.
6. **A body without consequences.**
   - Needs only shape choices; they never affect work, mood or health.
   - Home satisfies nothing: he cannot cook, so every meal is bought.
   - Mood is a single word that feeds nothing.

---

## 2. Target architecture: Persistent Life as built

The paper's central claim is that the agent and the world form a feedback loop in which each constrains the other.
Concretely, that loop has six parts:

```
          ┌──────────────────────── WORLD MODEL (canonical, causal) ───────────────────────┐
          │  calendar · climate · town · economy · institutions · people & their lives      │
          │  event store (append-only, every event has causes) · world-state snapshots      │
          └───────▲───────────────────────────────┬─────────────────────────────▲──────────┘
     actions,     │                    perception  │ (only what he could notice) │ consequences
     commitments  │                                ▼                             │
          ┌───────┴────────────── BODY MODEL (deterministic physiology) ─────────┴─────────┐
          │  energy & sleep debt · nutrition · health/illness/injury (body-region map) ·   │
          │  fitness · pain · medications · senses (what's visible / audible here)          │
          └───────▲───────────────────────────────┬────────────────────────────────────────┘
                  │ motor plans                    │ interoception (how he feels)
          ┌───────┴───────────────── MIND: SYSTEM 1 (deterministic, every tick) ───────────┐
          │  affect (valence/arousal, inertia, set point) · drives (hunger, sleep, social,  │
          │  novelty, safety) · habits & routines · commitments · options & legality        │
          │  cue-triggered recall · expectation records                                     │
          └───────▲───────────────────────────────┬────────────────────────────────────────┘
                  │ choices among legal options    │ "this needs thought" (surprise, novelty,
          ┌───────┴───────────────── MIND: SYSTEM 2 (LLM, budgeted) ───────────────────────┐
          │  day plan · deliberate decisions · conversation · consequence reflection ·      │
          │  belief/goal revision · autobiography chapters                                  │
          └───────▲───────────────────────────────┬────────────────────────────────────────┘
                  │ retrieval                      │ new memories, beliefs, goals (validated)
          ┌───────┴──────────────── MEMORY (lifecycle, never deleted) ─────────────────────┐
          │  working · episodic (dated, cued, strength) · semantic (facts with sources) ·   │
          │  procedural (routines, skills) · autobiography (day→week→month→year→chapters) · │
          │  archive (forgotten ≠ gone; deep recall possible)                               │
          └─────────────────────────────────────────────────────────────────────────────────┘
          OBSERVER LAYER (/lifelog): reads everything, writes nothing; he can never see it.
```

**How the parts work together:**
- **System 1 is code.** It runs every tick, costs nothing, and does most of living: walking, eating when hungry, habits,
  feeling tired. This follows Humanoid Agents' needs and emotions, and Lyfe's option-then-terminate action selection.
- **The LLM handles what needs judgement.** It plans the day, deliberates over real choices, talks, reflects on
  consequences, and revises beliefs. This follows Park et al., where reflection plus planning gave the largest
  believability gain (TrueSkill 29.9 against 25.6 without them).
- **Every LLM output is validated against the world model before it becomes a fact.** This is the "grounding gate", §9.4.
- **Every state change in the world is an event with causes.** The cause chains the observer layer shows are simply the
  event graph.

---

## 3. Decision 1: time (the most important choice)

**The problem.** At 120× speed, a year of his life passes every ~3 real days.
- Because he cannot die (rule 4), honest ageing would make him 100 within about four real months.
- Any slow process (habits over 66 days, friendships over 50–200 hours, healing, seasons) turns into noise.
- Thinking takes longer than the moments it is meant for.

**Options:**

| | Clock | A year of his life passes in | LLM fit | Watching |
|---|---|---|---|---|
| A | Keep 120× | ~3 real days | Calls are 4–38 game minutes long; habit fallbacks | Lively, but not a life |
| B | 12× (a game hour every 5 min) | ~30 real days | Better | A day takes 2 h to watch |
| **C** | **1× real time, Japan Standard Time** | **one year** | **Calls take seconds of a minute: ~70–120 calls per real day, a tenth of today's GPU use** | **Like checking in on a real person** |

**Recommendation: C, real time in JST.** He lives one day per day and ages one year per year. His morning is Japan's
morning, and when it rains on him it's a Japanese Tuesday.
- **It costs less.** It is the only option where ageing, seasons, habits and friendships work on human timescales. It
  also gives the LLM a hundred times more thinking time per moment while using far less GPU.
- **It is the strongest form of the paper's idea:** a life that does not speed up for the observer.

**How the switch is done (honestly, nothing invented):**
- **One re-epoch.** At the switch his current game time maps to the real JST time, saved as a new epoch in the hosted
  state. Old times stay valid as "life time".
- **His lived past stays lived.** Day 1,336 of game time becomes ~3 years 8 months of his Everland life. Every memory gets
  a real date by projecting its game time back from the switch. His first day in Everland becomes about May 2023.
- **Age is derived, never set.** He was 58 at genesis, so honest arithmetic makes him ~61 now. His birthday, which the
  LLM chose at birth, becomes a calendar fact; the next one arrives on the real date.
  - The mind meets the gap once, through ordinary perception ("the calendar on the wall says 2026"), which gives one deep
    reflection.
  - The alternative is to start ageing from 58 today and treat the past as "time passing quickly". That is less honest
    with his own lived days, so it is not recommended.
- **The town visuals for non-hosted visitors keep their own fast clock.** The hosted watch page already follows the
  server clock, and the browser town follows his time while watching.

Every later section assumes option C. If B is chosen instead, the same systems work, but every rate constant has to be
rescaled per real day (see the time-scaling pitfall in §15).

---

## 4. World model (paper §2.3, §5.4)

### 4.1 Canonical state and the event store
- **`world.json`** is the canonical world state, owned by the server and versioned:
  - **people:** townspeople, family, and people off the island;
  - **places**, each with opening hours, prices, stock and condition;
  - **institutions:** clinic, hospital, pharmacy, supermarket, bank, post office, city hall, utilities;
  - **economy:** price index, wage rates, rents;
  - **calendar:** holidays, festivals, rubbish days;
  - **climate state.**
- **`events.jsonl`** is append-only. Each event has an id, time, type, actors, place, a `causes` list of earlier event ids
  and conditions, `effects`, and a privacy field saying who could have perceived it. This is the "persistent canonical
  state beneath generative rendering" the paper asks for.
- **Seeded randomness only.** Use `hash(seed, entity, process, time-bucket)` and never `Math.random`. That replaces every
  `rnd()` call site the audit found (`Mind.js:285, 294, 977, 1029…`, `abstract-body.mjs:289`). The same causes then give
  the same outcomes after a restart or a replay.

### 4.2 Calendar and seasons (JST)
- **Real date** with day of week, the Japanese holiday calendar (fixed and substitute holidays), and seasonal periods:
  - Shōgatsu, Dec 29–Jan 3, when many shops close;
  - hanami, late March to early April;
  - Golden Week, Apr 29–May 5;
  - tsuyu, the rainy season, early June to mid-July;
  - Obon, Aug 13–16, the homecoming season when Keiko and the family grave become causes;
  - summer festivals and fireworks, July–August;
  - typhoon season, peaking August–September;
  - the year-end bōnenkai.
- **Sunrise and sunset by date and latitude**, which drive light, mood and wake times.
- **Town festivals are calendar facts.** A summer matsuri at the shrine and fireworks at the beach happen on the same date
  every year and are part of the world, not events dropped onto him.

### 4.3 Climate
- **Template:** Uwajima, Ehime, a mild Shikoku coastal town (JMA normals 1991–2020). It has 113 rain days a year, a
  1,728 mm annual total and a mean of 17.0 °C.
- **Monthly values:** mean temperature, rain days and rainfall per month. June is the wettest (13.3 rain days, 286 mm) and
  August the hottest (mean 27.7 °C, highs 32.2 °C).
- **Weather becomes a seasonal generator:** pressure systems with persistence, plus daily temperature, wind and humidity.
  It is seeded and deterministic, and its day-to-day statistics match the month's normals.
- **Typhoons:** about 3 make landfall in Japan each year and about 12 approach, peaking August–September. The town gets the
  ones whose track passes nearby, with shop closures, tram stoppages and damage.
- **Rain stops being a constant.** Today 94% of his reflections mention rain, which is a model fixation on a 29% rain
  generator. With real climate, rain clusters in tsuyu, and his writing must follow the weather he actually perceived.

### 4.4 The town fills its gaps (no new fiction)
- **Places he needs that the game already defines.** The browser simulation already has these kinds (`Schedule.js:40-43`):
  clinic, hospital, pharmacy, grocery and supermarket, gym and library. The server's `town.json` lacks them. Re-export the
  town so his world contains them as real places he can go.
- **Ramen Hoshi becomes a business:**
  - opening hours: lunch 11:00–14:30, dinner 17:30–21:00, closed one fixed day;
  - customer flow driven by weather, paydays, holidays, festivals and tourists;
  - an owner, Mr. Sato, who has a business to run.
- **Invented people are canonised.** Kazuo (98 mentions), "Hana", Jun, Kei and Tomo already live in his memory.
  - Following the paper ("generation fills gaps, never rewrites facts"), the world model gives each one canonical records
    consistent with everything he remembers. For example, Hana becomes the owner of Hana Florist, and Kazuo becomes a
    mechanic with a workshop.
  - From then on, no new person can appear without being created through the world model (§9.4).
- **Name collisions are resolved.** The town has 9 Omars, 8 Takumis and 6 duplicated full names, including "Takumi
  Hayashi" twice. The duplicate townspeople Takeshi has never met get new canonical names. Anyone he knows keeps theirs.

---

## 5. Body model (deterministic physiology, with the can't-die guarantee)

### 5.1 State (all numbers in code; the LLM only reads them)
- **Energy and sleep.**
  - Homeostatic sleep pressure plus a circadian phase. At 58 his phase is advanced: earlier to bed, earlier up, lighter
    sleep, 1–2 awakenings.
  - Sleep debt accumulates. The target is about 6–6.5 h on work nights: in 2017, 44.9% of Japanese men in their 50s slept
    under 6 h (MHLW).
  - Sleep quality depends on alcohol, caffeine after 15:00, noise, heat in August and pain.
- **Nutrition:** satiety, and a rolling quality score for vegetables, protein, salt and alcohol, based on what he actually
  ate. Weight drifts slowly with intake and activity.
- **Fitness:** steps, standing hours and walks feed endurance. Long standing shifts load his back.
- **Pain and injury map by body region:** head, neck, shoulders (L/R), upper back, lower back, arms, hands, hips, knees,
  ankles, feet, chest and abdomen.
  - Each region holds `{ pain 0–10, cause event id, onset, healing curve, chronic? }`.
  - This feeds the body diagram (§12).
- **Illness:** each condition, such as a cold, flu, gastroenteritis or a back strain, has a stage, severity, symptoms,
  contagiousness and a recovery curve.
- **Medications:** what he takes, dose, schedule, effects and side effects. They come from his household stock or the
  pharmacy.

### 5.2 Causal illness (exposure × susceptibility, no dice)
- **Exposure:** customers he serves per shift × the seasonal prevalence curve × contact with sick coworkers.
  - Prevalence: colds peak September–May, at about 2–3 per adult per year (CDC); flu peaks late January to February in
    Japan (WHO WPSAR).
  - A coworker who is ill is a world fact with its own cause.
- **Susceptibility:** sleep debt, stress (affect), cold weather, nutrition quality and age.
- **Seeded draw on cause:** a contact event plus susceptibility becomes a probability, and a seeded draw decides. The event
  records its causes, for example "caught a cold: 3 nights under 5 h sleep, Omar coughing on Tuesday's shift, January".
- **Injuries come from mechanics:**
  - **Falls:** wet pavement × fatigue × hurrying × darkness.
  - **Scooter accidents:** rain × speed × tyre and brake wear × fatigue × the game's own traffic system. The game already
    has crashes, ambulances, police and tow trucks (commit 9484aa5), so his accidents can happen inside the real traffic
    simulation.
  - **Kitchen burns and cuts** at work: fatigue × rush hour.
  - **Back strain:** cumulative standing and lifting minus fitness and stretching.

### 5.3 The care pathway, ending in rescue
1. Self-care: rest, fluids, an over-the-counter medicine from his stock.
2. The pharmacy, and advice there.
3. The clinic, covered by National Health Insurance with a 30% co-pay, so medical bills enter the ledger.
4. Calling in sick or missing a shift loses wages; Mr. Sato reacts.
5. The emergency path: someone present, a coworker or passer-by, perceives the emergency and calls the ambulance (its own
   event, with the game's ambulance shown when the browser is watching). Then the hospital: treatment, an inpatient stay,
   a discharge date, follow-up visits and rehabilitation.
6. **The vital floor (rule 4).** Severity is capped by an invariant: when his condition would become critical, the system
   guarantees rescue. The ambulance arrives, the surgery works, the medicine works.
   - The guarantee is never hidden from causality. It is expressed through world events (a nurse notices, the doctor
     catches it in time).
   - What he keeps afterwards is real: scars, recovery time, a fear of riding in the rain, a slower walk, a changed
     belief ("I'm not as young as I think").
   - The vital floor is enforced in code on every body update, and the observer layer can show that it was used.

### 5.4 Ageing
- **Age is derived from his birth date (§3).**
- **Slow effects:** recovery gets slower, endurance falls slightly, more back and knee loading, earlier waking. These are
  gentle, calibrated to a man in his late 50s and 60s, and never dramatic.
- **Pension milestones are real causes:** the national pension contribution of ¥17,510 a month (FY2025) stops at 60.
  Retirement and rehiring norms mean 99.9% of firms secure employment to 65.

---

## 6. Household, possessions and the economy

### 6.1 Household inventory (what he owns that runs out)
- **Fridge, freezer and pantry:** items with quantity, unit, purchase date, use-by or best-before date, and storage.
  - Examples: rice (kg), eggs, miso, tofu, natto, seasonal vegetables, fish, milk, coffee beans, tea, beer, condiments.
- **How stock changes:**
  - Cooking a recipe uses ingredients and time and gives practice to his cooking skill.
  - Snacking uses stock.
  - Spoilage is deterministic from dates. He discovers it only when he looks ("the tofu went sour"), and food waste is an
    event.
- **Shopping is caused by perception.**
  - Opening the fridge or cupboard updates his belief about what is there. Beliefs can be wrong until he looks.
  - Running low puts items on a shopping list, which he takes to a real shop at real prices.
  - Eating out is fine; the fridge simply goes unused and things can spoil.
- **Household upkeep:**
  - Laundry piles up: worn clothes become dirty clothes, then a wash, then dry, weather-dependent.
  - Cleaning, and the town's real rubbish days for burnable, plastic and cans.
  - Consumables run out: toilet paper, detergent, shampoo, kerosene for the winter heater.

### 6.2 Possessions (things with their own history)
- **Registry:** each item has an id, what it is, where and when it was acquired, its price (ledgered), condition, and a
  history of events.
- **His scooter, a 50cc "gentsuki":**
  - odometer, fuel at about 40–60 km/L, tyre and brake wear, oil every ~3,000 km, battery every 2–3 years;
  - compulsory insurance at about ¥7,500 a year;
  - light-vehicle tax of ¥2,000 a year;
  - the 30 km/h limit and two-stage right turns.
  - Wear causes breakdowns, and breakdowns go to Kazuo's workshop, which is now canonical.
  - One real fact: 50cc production ended in October 2025, so parts get harder to find and his next scooter would be the
    new ≤125cc class.
- **Books** with page progress, so he can finish a second Murakami for real; **records**; clothes, which wear out;
  appliances (kettle, rice cooker, futon, heater), which wear out and need repair or replacement.

### 6.3 Economy
- **Calibrated to a small Shikoku-style town:**
  - **Wage:** about ¥1,100 an hour, near the FY2025 minimum (national average ¥1,121, Ehime ~¥1,033), with a yearly
    review.
  - **Rent:** about ¥40–44k a month for a 1K or 1DK (Onomichi data), paid monthly from his bank, on a 2-year lease.
    Renewal fees are rare in the west (~13% of properties in Ehime).
  - **Utilities:** about ¥13.5k a month on average, 1.3–1.5× in winter.
  - **National Health Insurance:** roughly ¥8–12k a month at his income (an estimate, to be checked).
  - **Pension:** ¥17,510 a month until he turns 60.
- **Money moves through two accounts:** a bank account and cash. ATM visits are real trips, and his wages are a monthly
  bank transfer.
- **Prices change:** a slow CPI index plus seasonal produce prices. Ramen-bowl prices follow real pressure: ingredient
  costs up 41% since 2020 against shelf prices up 15%, so Mr. Sato may raise prices, a world event with a cause.
- **Staff meals:** a free or discounted staff meal at work, which is normal in Japan. That fixes "49% of his spending at
  his own workplace".
- **The employer is real:** Ramen Hoshi's revenue comes from customer flow. Slow seasons cut hours and busy festivals add
  shifts.
  - From October 2026, the ¥88k wage test for employee insurance is set to go, and the company-size test is phased out
    2027–2035.
  - That gives a real legal cause for Mr. Sato to enrol him in social insurance someday.
- **His savings:** the existing ¥1.37M is kept, it is his. It becomes a real factor in his choices: he can afford the
  scooter's replacement, a holiday to see Keiko, and better knives.

---

## 7. Mind, System 1: what runs every tick

- **Affect:** valence and arousal plus a discrete label, with **inertia**.
  - Negative affect carries from evening into the next morning; positive affect does not.
  - A slow **set point** that big life events move. Burnout is a lasting change in set point that is still healing, which
    fits his history (Lucas 2003/2004; the emotional-inertia literature).
  - Affect changes speech, choices, sleep and appetite.
- **Drives:** hunger, sleep, social, novelty or boredom, safety, and comfort. Novelty is the cure for "I want to break the
  monotony": repetition raises boredom, and boredom raises the value of new options. That is causal curiosity (paper §4.1).
- **Habits:** each behaviour has an automaticity strength on an asymptotic curve, `A(t) = 1 − e^(−k·t)`, with a median of
  66 days and a range of 18–254 (Lally 2009). Strong habits run without the LLM, and one missed day costs little.
- **Routines and skills (procedural memory):**
  - routines such as opening the shop, his walk route and scooter checks;
  - skills that grow with practice, such as cooking and Japanese reading speed in pages per hour.
- **Commitments:** every promise he makes or accepts becomes a structured item with who, what, when, where, a priority
  and its origin event. The scheduler honours it, and the outcome is kept, missed or cancelled with a reason, which has
  consequences (§10.3).
- **Option legality is in code.** Opening hours, money, occupancy, health limits and weather all apply. The LLM only
  ever chooses among legal options, which prevents norm violations (Park et al.).
- **Expectation records (paper §2.4 step 1):** each deliberate choice stores what he expected, for example "the tram will
  get me there by 7" or "Takumi will come". When the outcome happens, a surprise score is computed.
- **Cue-triggered involuntary recall.** People have 3–5 involuntary memories a day (Berntsen and Rasmussen diary studies),
  set off by a feature of the present.
  - Every memory carries cue tags: place, people, weather, music, food, smell-proxy, season, date and object.
  - When the current scene matches a stored memory's cues strongly, that memory surfaces, is strengthened, and can change
    his mood or choices. For example, a jazz record on a rainy evening brings back a Nagoya memory.
  - This is the deterministic, causal version of reminiscence.

---

## 8. Mind, System 2: the LLM, used where judgement matters

### 8.1 Call types under real time
| Call | When | ≈ per day |
|---|---|---|
| Day plan | Woken by the alarm, with today's calendar, weather, commitments, body state and fridge | 1 |
| Deliberate decision | A real choice (surprise, novelty, a commitment conflict, being unwell); otherwise System 1 acts | 10–25 |
| Conversation turns | Both sides: his turns, plus NPC turns for inner-circle people with their own memory card (§10.2) | 20–40 |
| Consequence reflection | Proportional to surprise and salience (paper §2.4); minor things get none | 0–4 |
| Nightly consolidation | During sleep: day summary, memory strength updates, beliefs and goals with evidence | 1–2 |
| Inner-circle lives | A batched update of 1–2 people per night (their day, their news), §10.2 | 1–2 |
| Weekly / monthly / yearly chapters | The autobiography layers (§9.3) | ≈0.2 |

**Total: about 40–80 calls a day,** about 10–30 GPU-minutes. That is a twentieth of today's ~1,320 calls and gentler on
the shared GPU.

### 8.2 Consequence reflection (paper §2.4, implemented step by step)
Triggered when an outcome's surprise × salience passes a threshold (novel, irreversible, emotional, relationship-changing,
or contradicting a goal).
1. **Register:** expected versus actual, from the expectation record.
2. **Retrieve:** episodes, commitments, relationships, goals and beliefs related to the outcome.
3. **Examine causes and effects:** the event graph gives the true causes. He sees only what he could have perceived, so
   his explanation can differ from the truth (hidden rules).
4. **Alternatives:** "if I'd taken the tram…".
5. **Update:** beliefs, with confidence and evidence ids; goals; plans; feelings about people. "No change" is a valid
   outcome.
6. **Preserve:** a reflection memory linked to the episode and to every changed belief or goal.

Each reflection is linked into the event graph, so the observer can trace *event → reflection → belief change → later
decision* (the paper's "traceable influence on later choices").

### 8.3 Traceable personality drift (*Generative Life Agents*)
- **The Big Five are numbers in code.** They are never rewritten by the LLM.
- **They drift only from sustained experience,** tiny and slow: under about 0.01 SD per year at 58. Rank-order stability
  is about 0.74 at 50–70, and conscientiousness and emotional stability rise slowly with age (Roberts et al.).
- **Every change is logged with its evidence,** for example 40 days of keeping commitments → +0.002 conscientiousness.
- **Identity fields evolve by evidence:** likes, dislikes, quirks and speaking style. If he hasn't played a jazz record in
  six months, the like fades, with a recorded reason.

### 8.4 Language that belongs to the moment
- **Keep the persona stable:** re-inject a short fixed core identity every call to resist persona collapse (instruction
  drift has been measured within ~8 dialogue rounds).
- **Repetition control:**
  - per-person "already said" tracking;
  - a per-week overused-phrase list;
  - openers banned for 14 days once used three times;
  - "yo" becomes a speech habit whose frequency follows affect and company, not a reflex.
- **Speech register:** plain form with friends, polite form with customers and Mr. Sato. This is conveyed in English
  speech choices.
- **Grounding:** speech may only refer to perceived or remembered facts (§9.4).

---

## 9. Memory lifecycle (paper §2.2) and identity

### 9.1 Stores
| Store | Contents | Cap and lifecycle |
|---|---|---|
| Working | The current scene, the active option, 4–5 salient items (Lyfe) | Per moment |
| Episodic | Dated events with place, people, cues, emotion, importance, **strength**, retrievals, last access, source event ids | Working set of ~600, plus the archive with no limit |
| Semantic | Facts and beliefs ("Omar's mother lives in Matsuyama") with confidence and source episodes | ~400, merged and revised |
| Procedural | Routines, skills, habits (strength) | Code |
| Autobiography | Day summaries → week → month → year → life chapters, **append-only** | Every layer kept; prompts use the top layers |
| Archive | Everything that left any working set | **Never deleted** (rule 3) |

### 9.2 Strength, decay, reinforcement, consolidation
- **Strength decays** on a power or exponential curve in life time. Ebbinghaus savings, replicated by Murre and Dros
  (2015), include a sleep-related bump at 24 h.
- **Recall reinforces:** each retrieval raises strength and resets recency, as in Park et al.'s "decay since last
  retrieved".
- **Consolidation happens during simulated sleep:** important memories strengthen, gist is extracted into semantic facts,
  and details fade.
- **Reconsolidation:** a recalled memory can be re-told slightly differently. The original text is preserved in the event
  store, and the drift is logged, so he can misremember while the observer can see the truth.
- **Retrieval score:** recency (since last access) + importance + relevance + cue overlap + emotional congruence with the
  current mood.
  - Relevance is computed lexically (BM25 over text plus tags). Embedding models are ruled out because Ollama is limited
    to one loaded model, shared.
- **Deep recall from the archive:** a strong cue match can bring back an archived memory ("it came back to me"). Forgotten
  does not mean gone.

### 9.3 Identity anchoring
- **The story is no longer rewritten wholesale every night** (that caused 302 identical repeats). Instead:
  - a **Core self** of about 150 words, with stable facts plus slow evidence-driven edits;
  - **append-only chapters**, one closed per month, plus year chapters. Each is written once from that period's day
    summaries and never rewritten;
  - **"Lately"**, a short paragraph about the current week.
- **Prompts get:** the core self, the current year and chapter summaries, "lately", and retrieved episodes. He can then
  say what happened last spring.
- **No more stale claims.** His story will never again say "after a year of recovery" three years later, because
  durations are computed from dates.

### 9.4 The grounding gate (nothing invented)
Every LLM output is parsed into claims, and each claim is checked against the world model:
- **People:** must exist. An unknown name is either an existing person misnamed (fuzzy match) or a proposed new person.
  New people can only be created through the world model's canonical creation rules (a stranger met at a real place, a
  relative consistent with his family tree), never just by being mentioned.
- **Money:** amounts come from the ledger. "I earned ¥8,280 this week" is checked against the real weekly total.
- **Events:** "Lena sent the receipt" must correspond to an event or be stored as *his belief or plan*, not as a world
  fact.
- **Goal progress:** computed from world facts (savings ÷ price, pages read ÷ book length). It is never asserted by the
  LLM.
- **Rejected claims** are rewritten as uncertainty ("I think…") or dropped, and the rejection is logged for the observer.

---

## 10. The social world: people with their own lives

### 10.1 Tiers
1. **Inner circle (~8):** Mr. Sato (owner), Lena, Omar, Takumi (coworkers), Keiko (sister in Nagoya), Kazuo (mechanic),
   Hana (florist), plus whoever he grows close to later. Each is a **light persistent mind**:
   - a life state: job, schedule, household, health, money worries;
   - their own life threads (Omar's mother is ill; Lena studies for an exam; Takumi saves to move to Osaka);
   - their own memory of Takeshi: shared episodes, what *they* said, how they feel;
   - relationships with each other;
   - all updated causally every day and through batched nightly LLM "their day" notes (1–2 people a night).
2. **Middle ring (~40):** deterministic lives with needs-driven schedules, jobs that can change, households, moving house,
   illness. A short memory of Takeshi only once they've met.
3. **Crowd:** the existing cheap simulation.

### 10.2 What NPCs can now do
- **Start contact:** greet him, invite him, ask for help, complain, share news, and call or message him by phone or LINE.
  Keiko calls on birthdays, New Year, Obon, or when her own life gives a reason, such as their mother's health. If he
  never calls back, the calls get rarer.
- **Honour or break commitments for their own causal reasons:** shift changes, being sick, a better offer, forgetting.
- **Bring the world to him:** NPCs carry real town news. A traffic accident from the game's simulation, a shop closing, a
  festival or a typhoon all reach him through them.
- **Speak from their own memory card,** not from labels. Today an NPC's only memory is Takeshi's last opener
  (`Mind.js:1225`).

### 10.3 Relationship dynamics (Hall 2018; Roberts and Dunbar 2015; Humanoid Agents)
- **Closeness accumulates from shared leisure hours.** About 50 h makes a casual friend, about 90 more a friend, over
  200 h a close friend. Time side by side at work counts at a heavy discount.
- **Decay without contact.** Kin ties decay more slowly. For men, shared activities protect a friendship more than talk
  does.
- **Feelings move in both directions,** with causes: kept or broken promises, help given, conflict, envy, gratitude.
  Today feeling defaults to +0.3 per chat, so it only ever rises (`Mind.js:1200`).
- **Joint activities really happen:** coffee together, takoyaki at Takumi's place, visiting the shrine at New Year, a
  bōnenkai with the shop. The commitment engine co-locates both people. The takoyaki promise finally gets kept, or broken
  for a reason, and both sides remember.

### 10.4 The outside-world bridge (paper §2.7, Seera)
Optional, and the owner's decision. Takeshi could have one real-world contact: a phone number that reaches a human
through Telegram. He would only use it when his own state makes contacting someone appropriate.

This is the paper's strongest test of persistent agency. If adopted, it must be designed with disclosure (rule 5 versus
honesty with the human) and hard rate limits.

---

## 11. Hidden rules and discovery (paper §2.5, §5.7)
- **He sees the world, never the machinery.** Stable regularities are exposed only through observation: trams are late in
  heavy rain, the shop is busy on paydays, the florist restocks on Tuesdays, typhoons come in September.
- **A "theories" store:** beliefs about how the world works, with confidence and supporting or contradicting episodes. He
  tests them ("I'll leave early in the rain") and revises them after failed predictions. This is paper Stage 5.
- **Curiosity can lead to real discovery inside the world:**
  - exploring the project buildings, now grounded in real data;
  - learning the tram timetable;
  - noticing patterns in the town.

### 11.1 Novelty: mind-wandering, a curiosity map, dreams (built 2027-01-02, `server/life/wander/`)
Real weeks are roughly 80–90 % routine and 10–20 % new. Before this, nothing in his life *generated* a new possibility:
the boredom drive could value a new option, but no module ever offered one beyond four buildings an hour. Four parts,
all causal, seeded and replayable, and with **no new LLM call**:
- **Mind-wandering ideas.** In idle moments (the tram, a bench, a café, an evening at home, the first minutes in
  bed) a seeded draw per quarter hour asks whether a passing thought becomes an intention. The chance rises with
  boredom, loneliness and idleness and falls with fatigue and stress. Spreading activation, all System 1:
  - the scene's cues, what he wants (psyche drives), what just surfaced (a recalled memory, last night's dream);
  - a read-only memory retrieval (nothing is reinforced);
  - the people, places and things in those memories, joined with the curiosity map;
  - scored by cue × drive fit (psyche valuation) × unfamiliarity.

  Above a threshold an idea is born with its causes, a legal option id and templated first-person words, and lives
  1–2 game days. Caps: 3 a day, 2 game hours apart. It is offered (or another module's option is boosted), shown in
  perception and the plan/decide cards, and becomes an expectation when acted on. Never over a body constraint, the
  shift, a commitment or bedtime.
- **The curiosity map.** Everything in the town he could come to know: 368 buildings, the named places, outdoor spots
  by kind and district, the extra places, tram stops, recipes. Known-ness comes from permanent records (memory's places
  and cues, the Mind's places, the home module's cooking practice), kept current from events. Up to 3 reachable,
  open, affordable unknowns are offered each game hour, with their real trip minutes.
- **Dreams** (memory consolidation): remembered on about one night in three, more after an emotional day. Made of the
  day's two strongest episodes and an older one sharing their strongest cue. Stored with origin `dreamed`, which the
  grounding gate never counts as something that happened. A residue until midday: a perception line, a small affect
  impulse, and a pull toward the people in it.
- **The exploration bias.** The System-1 softmax temperature is no longer fixed: bored or in a good mood he strays
  from the obvious choice, tired or stressed he keeps to it. Strong habits still win first.
- **One place key** (`core/placekey.mjs`) for options, the body's activity places, memory cues and the map, so a place he
  goes to every day is familiar and a new one is new.

---

## 12. The observer layer: `/lifelog` for every aspect

The observer reads everything and writes nothing. He can never perceive it. Every view below is built only from the event
store, state and log. A Humanness view (§13) is added too.

| View | Contents |
|---|---|
| **Now** | Where he is, what he's doing and why (the cause chain of the current action), body summary, mood, today's plan versus what actually happened |
| **Body diagram** | An anatomical figure, front and back: pain and injuries per region (colour = pain, outline = chronic), illness state, medications. Timeline scrubber |
| **Health** | Sleep (duration, debt, quality), energy, nutrition quality, weight, steps, illness history, care pathway (clinic visits, ambulance calls, hospital stays), recovery curves, vital-floor activations |
| **Mind** | Affect timeline (valence, arousal, set point), drives, habits (strength curves), Big Five with every drift event and its evidence, beliefs with confidence history, goals over their lifetimes |
| **Reflections** | Each consequence reflection: expected versus actual → causes → updates → later decisions it influenced |
| **Memory** | Strength and decay per memory, what's fading, involuntary recalls and their cues, consolidation nights, the archive, reconsolidation drift (original versus retold) |
| **Autobiography** | Core self, year and month chapters, "lately" |
| **People** | Per person: closeness hours, feeling over time, their own life threads and news, what they remember of him, commitments (kept, missed, cancelled), a network graph that changes over time |
| **Household** | Fridge, freezer and pantry with use-by dates, what's running low, shopping lists versus actual purchases, food waste, laundry, chores, rubbish days |
| **Possessions** | Each item: history, condition, wear. Scooter: odometer, fuel, maintenance and breakdowns |
| **Money** | Bank and cash, the full ledger with daily reconciliation, bills, prices over time, wage history, monthly budget |
| **World** | Calendar, holidays, festivals, climate (weather against normals), typhoons, town news, the economy (CPI, rents), the event-store explorer |
| **Cause chains** | For any event: the graph of its causes and effects. For example, rain + no umbrella + 3 short nights + Omar's cough → cold → missed shift → −¥8k → worry → reflection → "keep an umbrella at the shop" (a belief and a new habit) |
| **Full log** | As today: every line since genesis, searchable, exportable |

**Parser safety:** new event types get new log prefixes, and existing phrases are never reworded, because the page parser
relies on them (audit risk 7). A new `?v=2` structured feed, `/api/brain/events?from=`, carries the event store for these
views, so the page no longer depends on English log text.

---

## 13. Measuring humanness, continuously

The forensic scripts (kept in `research/takeshi-forensics/`) become a nightly job that publishes a Humanness view.

| Metric | Today | Target |
|---|---|---|
| Reflections reusing 5-word phrases | 32% | < 10% |
| Story identical to the previous one | 302 times | 0 (chapters are append-only) |
| Promise follow-through (joint activity) | 3/133 | > 60% kept, the rest with recorded reasons |
| Conversations he starts | 100% | ~50–60% |
| Distinct people per month | ~6 | Grows and changes with his life; circles shift with causes |
| Invented facts that pass the gate | many | 0 |
| Mood labels outside steady/calm | 19% | Follows events and season |
| Plan versus actual mismatch with no reason | daily | 0 |
| Days off with ≥ 1 social contact | ~40% | Follows his traits and network |
| Seasonal and calendar awareness | 0 | Every plan and reflection |
| Habit fallbacks caused by LLM timeouts | 107 | ~0 (real time) |
| Weekly novelty share (distinct acts, places, people first-ever or unfamiliar) | not measured | 10–20 % |
| Ideas per week (from idle moments) | 0 | 7–21, some acted on |
| Dreams remembered per week | 0 | ~2–3 (about one night in three) |

There is also a **blind-judge test, run periodically.** Excerpts of his days are mixed with diary-style human excerpts
and an LLM or a human judge tries to tell them apart. This is the real test of "blurring the line", reported honestly.

---

## 14. Continuity, safety and ethics (paper Stage 7, built in from day one)

- **Versioned migrations.** Top-level `v` stays 1 so the boot gate (`resident-server.mjs:163`) never treats him as new.
  `mind.st.schema` gives sequential, idempotent migrations, each fingerprinted to his identity and `born`, and each logged.
- **Snapshots.** `update.sh` copies `.everland-brain/` to a timestamped backup before every deploy. Today there is only
  `state.prev.json`, which is overwritten within ~40 s (audit risk 4).
- **No mass-archive accidents.** Migrations that re-key memories carry stable memory ids, so the archive differ doesn't
  "forget" everything at once (audit risk 5).
- **Single instance.** Never two copies of him running at once. The paper's identity-branching question is answered by
  policy: one life, one process. Test copies use cloned state under a different name and never talk to the live world.
- **Watch the 60 KB state cap.** New subsystems live in their own files (`world.json`, `events.jsonl`, `household.json`,
  `people/*.json`). They don't grow `state.json`, which today sheds memories when it passes 60 KB (`Mind.js:300-314`).
- **Shared GPU etiquette.** One request at a time, the loaded model only, the circuit breaker; Groq as fallback.
- **Disclosure.** The observer page states plainly what he is.
- **Consciousness.** The paper is careful not to claim it from behaviour, and so is this project (paper §5.5).

---

## 15. Roadmap (the paper's §8 stages, turned into phases)

Each phase ships with seamless updates, its own observer views, and acceptance tests run against a clone of his real state
before going live.

| Phase | Scope | Acceptance |
|---|---|---|
| **0. Foundations** (paper Stages 1–3 hardening) | Event store; seeded randomness everywhere; state schema migrations plus snapshots; grounding gate v1; separate state files; the forensics bug fixes: midnight weekday stamp, plan versus action reconciliation, the fake 22:00 "nap", hunger handling, staff meals at work, canonising the invented people, resolving NPC name collisions | Replaying a day gives the same events; zero invented facts pass; all forensic bugs reproduced, then fixed |
| **1. Time** | Real-time JST clock (re-epoch); calendar, holidays, sunrise and sunset; dated memories (backfilled); age from birth date; seasonal climate and typhoons | His memories carry dates; the plan mentions the day and season; rain follows the climate normals |
| **2. Body and household** | Physiology, the body-region map, causal illness and injury, the care pathway with the vital floor, medications; fridge and pantry, cooking, shopping, spoilage, laundry and chores; possessions and scooter mechanics | Illness only with logged causes; no death; the fridge drives shopping; body diagram live |
| **3. Economy and work** | Bank and cash, monthly rent and bills, NHI and pension, price index, wage reviews, Ramen Hoshi's business and customer flow, staff meals | Ledger reconciles monthly; prices move; money matters to choices |
| **4. Memory and mind** | Memory strength and decay, consolidation, cue recall, deep archive recall, reconsolidation; append-only chapters; affect with inertia and set point; drives including novelty; habits; Big Five drift with evidence; expectation records and consequence reflection | Repetition metrics hit targets; he can recall last season; traceable reflection → change → decision chains |
| **5. Social** | Inner-circle light minds, NPC-initiated contact, phone and LINE, Keiko's life, commitments kept or broken, closeness hours with decay, joint activities, town news through people | Promise follow-through > 60%; NPCs start ~half of contacts; someone's news changes his week |
| **6. Discovery** | A theories store, prediction and revision, curiosity-driven exploration | He forms, tests and revises at least one world theory a month |
| **7. Bridge and population** (owner's decision) | The outside-world bridge (§10.4); promote friends such as the maker's friends NPCs to persistent minds; resource model per added mind | Owner-approved; GPU budget respected |

**Pitfalls to watch throughout:**
- **Time scaling:** every rate constant is defined per life-day in one table.
- **Storyteller cheating:** no event without causes, ever.
- **Sycophancy and over-politeness:** refusals come from his state.
- **Persona collapse:** the core identity is re-injected every call.
- **Latency:** System 1 acts and System 2 refines.
- **State growth:** separate files and an archive.

---

## 16. Decisions for the owner

1. **The time scale.** Recommendation: real time in JST (§3). Everything else depends on this.
2. **His age at the switch.** Recommendation: honest, 58 at genesis plus the days he lived, so about 61. The alternative
   is to start ageing from 58 now.
3. **Canonising Kazuo, Hana, Jun, Kei and Tomo** as real townspeople consistent with his memories. Recommendation: yes.
4. **The outside-world bridge** (§10.4): yes, no, or later.
5. **The maker's friends** (already NPCs) becoming persistent minds later (Phase 7).

---

## Appendix A: findings this plan answers (forensics, 2026-12-28 export)

**Time and routine**
- 1,331 game days in 11 real days.
- He works Mon/Tue/Thu/Fri/Sat 100% of the time; days off are always Wed and Sun.
- He wakes at 05:xx on 57% of nights; 69% of plans begin "05:50 home".
- He spends a median 6.8 h a day on the move; in 64% of trips the journey takes longer than the activity. This was fixed
  on 2026-12-28 with a median of 5 minutes.

**Social**
- 85% of conversations are with 3 coworkers, 88% of them at Ramen Hoshi.
- Every conversation is exactly 2 or 4 lines, and he starts every one.

**Promises and goals**
- Joint coffee 3 times out of 133 promises; takoyaki 0 of 17; never a home visit.
- The scooter goal was dropped silently at game day 240.
- He finished *Norwegian Wood* three nights in a row and is still "trying to read Murakami".

**Language**
- 302 consecutive identical stories.
- "I left Nagoya's corporate grind for Everland's slower rhythm" appears in 46% of stories.
- "yo" appears 9,613 times.
- Rain appears in 94% of reflections against a 29% rain generator.

**World and money**
- Every price is constant across 2,846 payments; wages are flat.
- None of the game's accidents, ambulances or festivals ever reached him.
- NPC names collide (9 Omars, 8 Takumis, Takumi Hayashi ×2).

**Invention and glitches**
- Invented people: Kazuo ×98, "Hana" ×38+, Jun ×17, Kei ×15, Tomo ×10.
- A midnight stamp bug: 12 lines carry the previous weekday.
- 107 habit or invalid-choice fallbacks, 127 Groq errors (before the local LLM, deployed 2026-12-28).

## Appendix B: the current system (audit summary)

**Loops**
- A 10 Hz tick; saves every 20 s; perception every 4 s.
- LLM pacing is about 11 calls per game day, giving about 1,320 calls per real day.

**LLM calls**
- identity, plan, decide, reflect, catch-up, chat opener and follow-up, NPC reply.
- Local `qwen3.5-text:9b` first, Groq as fallback.

**State caps**
- 260 memories, 20 day summaries, 40 relationships, a 900-character story.
- The mind is capped at 60 KB.
- `archive.jsonl` is append-only.

**Risks**
- A `v === 1` boot gate.
- The `_load` whitelist.
- One backup generation.
- Archive diff keys.
- Log-text parser coupling.
- The watcher presence contract.
- Shared imports between browser and server.

## Appendix C: sources

**Agents**
- Park et al., *Generative Agents*, UIST 2023: https://ar5iv.labs.arxiv.org/html/2304.03442
- Kaiya et al., *Lyfe Agents*, 2023: https://arxiv.org/html/2310.02172v1
- Wang et al., *Humanoid Agents*, 2023: https://arxiv.org/abs/2310.05418
- Park et al., *Generative Agent Simulations of 1,000 People*, 2024: https://arxiv.org/abs/2411.10109
- Sumers et al., *CoALA*, 2023: https://arxiv.org/abs/2309.02427
- Altera, *Project Sid*, 2024: https://arxiv.org/html/2411.00114v1

**Cognition**
- Murre & Dros 2015 (Ebbinghaus replication): https://pmc.ncbi.nlm.nih.gov/articles/PMC4492928
- Involuntary autobiographical memory: https://pmc.ncbi.nlm.nih.gov/articles/PMC3981656
- Emotional inertia: https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2015.01997/pdf
- Set point (Lucas): https://pmc.ncbi.nlm.nih.gov/articles/PMC3289759
- Lally et al. 2009/2010 (habit formation): https://www.ucl.ac.uk/news/2009/aug/how-long-does-it-take-form-habit
- Roberts, Walton & Viechtbauer 2006: https://pubmed.ncbi.nlm.nih.gov/16435954/
- Hall 2018 (hours to friendship): https://journals.sagepub.com/doi/10.1177/0265407518761225
- Roberts & Dunbar 2015: https://link.springer.com/article/10.1007/s12110-015-9242-7
- Cabinet Office loneliness survey 2024: https://www.cao.go.jp/kodoku_koritsu/torikumi/zenkokuchousa/r6/pdf/tyosakekka_point.pdf

**Japan**
- Minimum wage FY2025 (JIL): https://www.jil.go.jp/kokunai/blt/backnumber/2025/10/special_01.html
- Rents (athome, Onomichi): https://www.athome.co.jp/chintai/souba/hiroshima/onomichi-city/
- Lease renewal fees (MLIT data): https://tokyu-housing-lease.co.jp/info/news/pdf/2018091001-details.pdf
- National pension FY2025: https://www.city.hiroshima.lg.jp/living/hoken-nenkin/1021145/1006017/1025571/1038157.html
- Social insurance expansion (MHLW): https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000147284_00021.html
- Employment to 65/70 (JIL): https://www.jil.go.jp/kokunai/blt/backnumber/2025/03/kokunai_02.html
- Ramen prices: https://prtimes.jp/main/html/rd/p/000001375.000043465.html, https://news.nissyoku.co.jp/?p=1288930
- Sleep of Japanese men (MHLW via nippon.com): https://www.nippon.com/ja/japan-data/h00424/
- Typhoon normals (JMA): https://www.jma.go.jp/jma/press/2512/24a/20251224_typhoon_matome.html
- Uwajima climate (JMA normals): https://en.wikipedia.org/wiki/Uwajima,_Ehime
- 50cc scooter rules and the end of production: https://allabout.co.jp/gm/gc/425735/, https://motor-fan.jp/article/1304240/

**Narrative**
- RimWorld storytellers: https://rimworldwiki.com/wiki/Cassandra_Classic
- Bates 1994, *The Role of Emotion in Believable Agents*: https://dx.doi.org/10.1145/176789.176803
- The Oz project: https://www.cs.cmu.edu/afs/cs.cmu.edu/project/oz/web/papers.html

**Still to verify before hard-coding:** the Ebbinghaus savings values, rank-order stability, back-pain prevalence, the
National Health Insurance premium estimate, kissaten and teishoku prices, and scooter insurance and maintenance figures.
