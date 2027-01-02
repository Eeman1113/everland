# Changelog: the resident (branch `resident`)

This is the life of **Takeshi Moriyama**, the persistent LLM-driven resident of everland, told as software changes.
Nothing on this branch is merged into `main`; `main` is the public GitHub Pages site and is never touched from here.

- **Watch him:** https://singh-courses-duties-privilege.trycloudflare.com. This is a free Cloudflare quick tunnel, so
  the address can change; the current one is in `~/everland/run/tunnel.url` on the server.
- **His life log:** `/lifelog` on the same address.
- **Server:** `gpu-tgiv` (38.247.185.120, ssh port 2233). Everything runs in user space in `~/everland/app`, and cron
  `keepalive.sh` keeps it running.
- **Design:** `research/PERSISTENT_LIFE_PLAN.md`, built on Eeman Majumder's *Persistent Life* and *Generative Life
  Agents* (doi:10.21203/rs.3.rs-7018899/v1).

Dates are when the change went live. Commit hashes refer to this branch.

---

## 2027-01-02 · Meetings that happen: a time both can keep, and a cause for every no-show

From 06:10 today, about 45 game days on the live brain: of 11 meetings agreed in conversation, 8 failed and 3 happened.
Seven of the failures were one bug. A vague "later" became the time of the talk plus about 4 h, marked "(roughly)",
and nobody checked the other person's day. Mr. Sato, Lena, Omar and Takumi cook at Ramen Hoshi until 21:00 (Mr. Sato
until 21:30), so three hours later came the canned `LINE from Mr. Sato: "Ah, I'm on shift then — can't make a bite to
eat. Sorry!"`. The rest were no-shows with no cause on record: `Omar waited at the river for a walk; Takeshi never
came`, although he had set out at 15:46 for a 16:00 walk. It is a 144-minute walk on his ankle. Still no new LLM call.

### `f67ae10` A time both can keep (`server/life/social/slots.mjs`)
- **Checked before a plan becomes a promise:**
  - **His day:** his shift from the economy's schedule (cut hours and extra shifts too), his bedtime and wake hour,
    and his other promises. He is no longer booked for Lena's coffee and Omar's walk at the same Sat 16:00.
  - **Their day:** their shift and break, sleep, a day away for a life thread, a cold, and an evening already planned
    with a friend.
  - **The place:** its opening hours (the body's venue hours, and the real hours of the places in
    `places-extra.json`).
  - **The trip, both ways:** his trip comes from the body's planner at his walking pace now, and theirs is on foot from
    their workplace or home.
- **A vague time** moves to the nearest free quarter hour, stated in the line: `[people] promise: a bite to eat with
  Takumi, Mon 21:15 at Izakaya Tsuki (no time was said: the first time both are free — Takumi works until 21:00)`.
  "After my shift" / "after we close" now means the later of the two shifts, not only his.
- **A time that was said** is kept if it fits. If it clashes, it moves to the next free time, with the reason:
  `(10:00 didn't work: Lena works until 21:00)`. When the plan came from the follow-up's `plans`, the person whose day
  it is says so in the same conversation: `Lena Watanabe: "Ah, wait — I'm working until 21:00. 21:15 at Izakaya Tsuki
  instead?"` (the Mind says the line; no extra call). A moved time that has already been fitted is not undone by the
  same clashing words in a later confirmation.
- **The place follows the time.** Coffee after the kissa closes is at the izakaya. When the usual spot is hours away
  for him, the nearest one of the same kind is used (a park for a walk).
- **The stats:** `commitments.stats.fitted` counts moved, fixed and unfit plans.

### Attendance, with a cause on both sides
- **Offered when he has to set out:** the meet option comes up his trip plus a quarter hour ahead (up to 8 h), not a
  fixed 1.5 h, and it presses (`urgency: 1`).
  - The Mind tries again if something took him off it.
  - If he is talking to someone when it is time to go, he excuses himself: `Takeshi Moriyama excuses himself from Lena
    Watanabe — he has to go (Meet Takumi for a walk at the park (Mon 17:30))`.
- **On his way:** the other side keeps waiting while he is visibly travelling to them. If he sets out late, he sends
  word and they wait until the time he gave: `LINE to Omar: "Running late, sorry — I'll be there around 19:32."`
- **His promise at his own home counts:** at home, a promise's activity is 'meet', not 'home', so the soup was left at
  the door while he sat inside. It now counts as him being there.
- **When he doesn't come, why is recorded:** he was at work, asleep, talking with someone, his body made him rest, he
  set out from far away, he was doing something else (`he was at the library (City Library) instead`), or it never
  came up in his day. This goes in a new line, `[people] Takeshi missed takoyaki with Takumi: he was at home instead`,
  in the commitment's reason, and in `commitments.stats.byCause`.
- **When they don't come, the cause is their own:** they forgot (less likely after a day at the counter with him), a
  shift, a cold, a better offer, or rain. If they didn't say so beforehand they may send word afterwards: `LINE from
  Omar Takahashi: "I'm so sorry — I completely forgot about udon soup from Omar. Can we try again?"`
- **Rain:** a walk becomes tea indoors at the same hour when a place is open (`"It's raining — tea at Kissa Komorebi
  instead, same time?"`). Before, rain called it off.
- **'meet' failures carry their reason:** on the record itself (`reason`, not only `outcome.reason`) and in
  `actions.byType.meet.why`. Outings from the follow-up's `plans` now count as `meet` proposals too (before, only the
  pattern pass's did).

### `c6332be` `09dbfd4` Edge cases
- **No time at all within 8 days:** the plan is called off at once with the reason, not by a canned message hours
  later: `no time both could keep (Keiko lives in Nagoya)`. An outdoor plan tries tea indoors first.
- **Places too far away:** a place chosen for the company (a café, the river) can be "too far" for him (over 4 h). A
  place chosen for what is there (the clinic) cannot. Help with the groceries at a supermarket that is hours away on
  foot is not arranged (`Marukō Supermarket is ~11 h away for him`).
- **Morning plans:** he may set out before his usual wake hour for a morning plan.
- **Moved to another day:** the move is explained by what was wrong with the time that was said.

### Pronouns
- The live `passOn` proposal `"you" is nobody in the registry` (from "…so I'll let you handle it"):
  - "let X" now needs "know", so "I'll let you handle it" passes nothing on.
  - "you" is the person talked to, "me" is the speaker, and "him", "her" and "them" are the person last named in the
    conversation ("Mr. Sato was asking how you are." / "I'll tell him I'm fine." → Mr. Sato).
  - A name that is nobody is still nobody ("Bob").

### Numbers (dry runs from a copy of the live brain, `TEST_TIMESCALE=100 --dry`)
- **Before** (this branch at `c09c289`, 178 game days): 33 meetings, 13 kept (39 %).
  - 13 failed "on shift then", 11 of them by the canned LINE.
  - 10 `Takeshi never came` with no cause, and 19 "(roughly)" promises.
- **After** (90 game days): 16 meetings, 14 kept (88 %). The two that failed: Lena had a cold, and Mr. Sato had a
  better offer.
  - `meet` proposals 14 of 16 done. All commitments, deliveries included: 27 of 31 kept (87 %).
  - 0 "on shift then", 0 "(roughly)", 27 of 31 promise lines fitted with their reason.
- **Tests:** `server/life/test/meetings.test.mjs` (51) covers the above, plus a simulated month of plans with the cooks
  and Mr. Sato (≥ 70 % kept, no "on shift then", every failure with a cause) and determinism. Every other
  `server/life/test/*.test.mjs` still passes (`host.test` against the live copy: 76).

## 2027-01-02 · Said → done: what people say they will do happens, and what didn't happen isn't claimed

Omar said "I'll bring you soup if you can limp out", Takumi "I'll bring some easy udon soup while your foot gets
better", Omar "I'll drive us to the clinic before closing" and "I'll let Mom know you're okay". None of it could ever
happen: the world had no way to act on a sentence except a look at the scooter and Kazuo's van. So his reflections
filled the gap ("Omar dropped by before his shift and left that sweet melon"), and his speech thanked people for
things nobody did. Now what is said becomes a proposal the world checks and, if it can, carries out, like a tool
call. No new LLM call: the deterministic pass reads the lines, and the follow-up's existing `plans` feed the same
registry.

### `8d2bc09` Conversations reach the life
- **What was broken:** the body's `say()` told only the server's log. The people module saw every conversation as
  empty, so the deterministic commitment pass and `actions.mjs` never ran live (all 105 live commitments came from the
  follow-up's `plans`), and psyche's speech tally never saw a line. Each line now goes through `life.fromBody` too.

### `956ab3c` A typed action registry (`server/life/social/actions.mjs`)
- **Eleven types**, a closed set: `bring` (soup, udon, curry, onigiri, melon, pickles, umeboshi, mikan, bread),
  `lend` (an umbrella, a book, and giving it back), `help` (chores, carrying groceries, cooking together), `checkOn`
  (a call or a LINE), `visit`, `accompany` (the clinic), `passOn` (telling someone), `treat` ("my treat"), `payBack`,
  and the existing `scooterHelp` and `arrangeRepair`. Outings from the commitment pass count as `meet`.
- **A proposal** is `{ id, type, actor, to, args, when, where, causes: [the chat] }`, an `actionProposed` event. Each
  type has a schema, a feasibility check, a way to happen, an executor and a claim pattern.
- **Checked against the world:**
  - **Who can do it:** a cook can't fix an engine, and a mechanic takes the scooter to the workshop instead.
  - **Who is away or sick.**
  - **What is in his flat:** he can't give pickles he hasn't got.
  - **His wallet.**
  - **Whether he is unwell:** no clinic visit when he isn't.
  - **Whether "I'll call you when the last bowl clears" is a phone call:** at the counter it's a word across the
    counter, so no.
  - **Whether the person named exists:** "Mom" is Omar's mother, Mrs. Takahashi, in the registry; Lena's isn't.
- **Some become another type:** no car on record, so they walk; telling Kazuo about the scooter becomes
  `arrangeRepair`; no phone or LINE becomes a visit.
- **How it happens:**
  - **A visit:** a commitment at the recipient's home, at a time that suits the one coming (after their shift,
    never on a break; help with the groceries while the supermarket is open). The other side keeps it or breaks it
    for their own reasons, like any plan. Food is left at the
    door when nobody answers: `[people] Takumi came by with udon soup; nobody was in, so it was left at the door`, then
    `[home] Takumi left udon soup (2 servings) at his door; it goes in the fridge.`
  - **Then and there:** "here, take my umbrella", "here's a bag of mikan for you". If he is out, it is carried home
    and put away on arrival.
  - **At work:** at the next shared shift (the umbrella given back).
  - **At the meeting the talk planned:** "my treat" is a real payment through the economy.
  - **By phone or LINE:** `[people] Lena will call to see how he is (Fri 19:30)`, and the phone rings then.
  - **On the actor's own time:** `[people] Omar tells Mrs. Takahashi: "you're okay."` She remembers it.
  - **His own word:** "I'll call you tonight" makes his call option say "(I said I would)", as a duty.
- **Broken promises:** an accepted action that fails is cancelled with its reason (`actionCancelled`) and the other
  side is told by LINE.
  - **Their side** (they fell sick, or never crossed his path at work): his feeling about them dips.
  - **His side** (he never called): `[people] He never got round to calling Omar (he never called)`. Their trust in
    his word and their feeling drop.
  - A commitment that is missed or cancelled fails its proposal with the same reason.
- **Home** (`13d5ce0`) gets the public API for this: `receiveGift`, `lendIn` / `giveAway` (a borrowed thing is a
  possession owned by its lender, and its history stays when it goes back) and `helpWith`. `home.json` migrates;
  nothing is added to `state.json`.

### `a50a5ce` The grounding gate checks claimed deeds; the thinking text is gated
- **Claims:** "Omar brought me soup", "thanks again for that melon", "Lena lent me her umbrella", "Omar dropped by …
  and left that sweet melon", "Lena called me", "Omar walked me to the clinic" and "Omar treated me" are looked up
  among the deeds on record (`social.judgeClaims`).
  - These things can now only happen through the registry, so no deed in the last 30 days means it didn't happen.
    The clause goes by a certain rule, and a thank-you loses its object: "Hey Omar, thanks again for that melon and
    fixing the chain" becomes "Hey Omar, thanks again. The scooter's still broken, though."
  - A deed on record is accepted. Plans, offers, hopes and negations are left alone.
  - Texts written before the registry began are never judged: a melon slice shared at the counter then went
    unrecorded.
- **Bills:** "I paid the electric bill" with no such payment that day in the ledger loses the clause.
- **The thinking text:** the chat's `(thinking: …)` goes through the gate as purpose `thought`. It gets the certain
  rules and the cache only and is never queued for an adjudication call.
- **Empty lines:** a spoken line that was nothing but an invented claim is not said; the canned line is used instead.

### `69076b0` Life log: "Said → done"
- **People tab:** every proposal, with:
  - who offered it or asked for it, with the quote and the reply;
  - what the world said (feasible, or not and why, or turned into another type);
  - how and when it was scheduled, and what happened;
  - cause-chain links for the proposal, the scheduling and the outcome.
  - Also: by type, what is still waiting (his own word with its deadline), and the deeds the gate checks against.
- **Humanness card:** the share of agreed, feasible proposals that really happened.

### Tests and the dry run
- **Tests:** `said-done.test.mjs` (85) is new. It covers the registry on the real lines, execution effects through
  home, economy and body, broken promises on both sides, claims, the thinking-text gating (nothing is queued for the
  model) and byte-identical determinism. Every suite passes.
- **Dry run:** 29.7 game days (1899 → 1929) on a copy of the live brain (`TEST_TIMESCALE=100 --dry`). The fake
  model's lines include offers and claims from his real log.
  - **Health:** no errors, the ledger ✓ every day (30/30), at most 12 LLM calls a game day, and `log.txt` and
    `events.jsonl` append-only (the copy's first 55,466 / 15,103 lines are unchanged).
  - **Proposals:** 22 feasibility checks (8 done, 2 fell through, 8 not feasible, the rest still waiting or
    confirming an earlier one). Said → done is 80 %.

    | Action | Done | Fell through | Not feasible |
    |---|---|---|---|
    | `checkOn` | 4 (the phone rang) | 1 (his own call, never made) | |
    | `bring` | 2 (both left at the door) | | |
    | `lend` | 2 (an umbrella, then and there) | | |
    | `help` | | 1 (he didn't turn up) | |
    | `passOn` | | | 4 ("Mom" is nobody in the registry) |
    | `treat` | | | 3 (nothing planned) |
    | `accompany` | | | 1 (he was well) |

  - **Claims:** the gate corrected 15 invented claims (9 in the thinking text, 6 in speech). None of his 96 lines,
    thoughts or reflections claims a deed that isn't on record.
  - **Size:** `social.json` is 183 KB (it was 165 KB); the action record adds about 19 KB.

---

## 2027-01-02 · His scooter gets fixed, trips stop crossing the night, and what is said becomes what happens

His scooter's engine died on game day 1543 and stayed dead for 350 game days while he had ¥1.8M and said "the scooter
is broken" every day. Meanwhile his conversations invented a fix ("thanks again for fixing my scooter, Omar") that
never happened. And some trips took 13–15 game hours: a 14 h walk through the night to pay a bill at a konbini, an
809-minute "quick bite". No new LLM call; the pace (1 game h = 30 real s) and the physical trips stay as they are.

### `efce02f` Travel: no errand he'd reach after it shuts or only by walking through the night
- **What happened (809 min):** at 16:00 he set off for the post office, 78 min away. It shut at 17:00, so he arrived
  to a closed door. From home at 19:21 the nearest open place for the overdue slip was Machi Mart, a 577 m walk,
  which is 14.5 game hours at his pace. He walked all night and arrived at 09:53. Starving there, the nearest food was
  the Central Square yatai by tram 3: 258 min on foot to the stop, 288 min waiting for the line's single tram (half its
  headway), and 250 min riding. Nothing in the planner was broken (no replan loop, no speed floor: his pace was 0.82
  from tiredness and age). The destinations were the problem. The same walks through the night cost him sleep: 2 of his
  first 3 nights after the 03:54 deploy, so no dreams either.
- **Fix:** an errand is offered only if he arrives before the place shuts (the places' real hours) and before 23:00,
  and can be home the same day. The town's own options follow the same rule. A bill slip is offered at the two
  nearest open places; duties pick the nearest of equally pressing ones and weigh a long trip against going now.
- **A sore leg:** a sprained ankle or a bruised knee slows his walk to 60–80 % (50 % at worst). Only a broken leg
  (crutches) can still bring it down to a quarter.

### `75b8ead` The broken scooter is an errand that presses
- **Why 350 days:** the only way to the workshop was an option with no value to him and no urgency, so System 1 never
  chose it. The fallback "ask Kazuo to come" appeared only when no workshop existed, and one does.
- **Now:**
  - **Phoning:** he can ring Kazuo's workshop from anywhere while it's open. The urgency grows with the days it has
    been broken, the walks it would have saved, a bad leg, what he believes walking costs, a friend's advice, and
    whether he can pay. A call books a dated van pickup:
    `[home] Kazuo will come by with his van for the scooter tomorrow (around 10:13).`
  - **Kazuo's van:** he fetches it, or comes a day later if he's sick. He orders the parts (3 days), and on a dry day
    he collects it and pays for the van run too:
    `[home] Kazuo did the scooter: engine repair, oil change, battery, pickup (van) (¥20,100).`
  - **Pushing it:** he can push it round himself only from home, with good legs and on foot the whole way (never on
    the tram). A service ride starts only from where the scooter stands. It used to teleport to the shop.
  - **Left somewhere:** if he collected it in the rain or rode out and walked back, he fetches it from where it
    stands, on a dry day. A tank that ran dry away from the station gets a can of petrol.
- **Ride km:** 'rode' now carries its real km to the modules. Without it, home estimated 67 km for a 171-minute ride
  (a tank a day, with runaway wear).

### `619eaa4` What people say they'll do becomes something that happens (`server/life/social/actions.mjs`)
A small, closed registry of action types (detect, who, validate, schedule, run). It runs on every finished
conversation beside the commitment pass, and on the follow-up's existing `plans`.
- **`scooterHelp`:** "Want to look at the scooter?" and "Yeah" (Omar, 2026-12-31) becomes a real visit where the
  scooter stands. On the day, Omar keeps it or breaks it for his own reasons, like any plan.
  - A cook can sort out petrol or a puncture (`scooterHelped`, a real fix in the possession's history).
  - An engine is beyond him: `[home] Omar has a look at the scooter: the engine is beyond him; it needs Kazuo's
    workshop.` That advice makes the errand press harder.
- **`arrangeRepair`:** Kazuo offering his van books the pickup. "I'll ring Kazuo" becomes his intention.
- **Checked against the world:** no scooter, not broken, already at the workshop or a pickup already booked all mean
  the action is recorded and nothing changes. A thank-you for a repair proposes nothing. The outcomes are in
  `social.observe().actions`.
- **Growing it:** new action types are new entries. The general "any speech → any action" system is left for a later
  plan.

### `6ee2023` The grounding gate checks claims of a repair
- **What happened:** 28 lines since 2027-01-01 thanked Omar for a fix or said the scooter was "back on the road". The
  only source was a plan intent on day 1784 ("fix chain with Omar") while the scooter was already dead.
- **The rule:** it is certain and needs no LLM. The source is new (`repairs(item)`, the possession's own history: every
  service, patch, petrol can and friend's look, with who did it). While the thing is broken and no fix since it broke
  is recorded, the claim gives way to the fact: "Thanks again for that melon. The scooter's still broken, though."
- **Left alone:** plans, offers, questions, negations and repairs on record. A claim about a working scooter stays
  unverified and is never rewritten.

### Before / after (dry run, `TEST_TIMESCALE=100`, copy of the live brain from game day 1893, the same 83 game days)
| | before | after |
|---|---|---|
| trip minutes: median / p90 / p99 / max | 147 / 384 / 773 / 872 | 73 / 152 / 259 / 279 |
| trips over 300 min · trips across the night | 28 · 10 | 0 · 0 |
| by scooter · on foot | 0 · 267 | 141 · 165 |
| hours on foot · after dark | 855 · 350 | 322 · 96 |
| nights slept | 79 / 83 | 83 / 83 |
| scooter | broken all along | phoned after 0.9 days, fetched after 1.7, repaired and collected after 5.0 |

- **Falls:** the live rate is 2.2 falls per 30 game days (27 in the last year: 9 sprains, 27 bruises and scrapes).
  The fall hazard grows with time on foot and ×1.8 in the dark, so the expected rate drops by roughly two thirds. The
  dry run shows no falls before or after, because its fast clock skips the fall hazard, so that number can't be
  measured there.

### The wander module live (since 03:54)
- **Working:** 2 ideas (`thinks:`), 0 acted on so far, 0 places explored, 0 `rests instead` lines and 24 `pays the`
  lines. No host errors.
- **No dreams, because he didn't sleep:** the 3 nights since the deploy produced no dreams because he slept only one
  of them. He was walking to Machi Mart through the other two, which the travel fix above stops.
- **Fixed before this deploy:** the old daily `"undefined" is fading from his beliefs` line (`888b383`) no longer
  appears.

## 2027-01-02 · Something new now and then: ideas, a curiosity map, dreams

His life was causal and well grounded, but almost nothing *new* ever entered it: the same places, the same people,
the same acts. A boredom drive existed, and it could value a new option, but nothing ever *offered* one. Real weeks are
roughly 80–90 % routine and 10–20 % new; this aims for that band. No new LLM call: every idea and dream is templated,
deterministic first-person text, and the existing plan and decide calls see the ideas in their cards.

### `426449f` Mind-wandering ideas and a curiosity map (`server/life/wander/`)
- **When:** idle moments — the tram, walking, a bench, a café, an evening at home, the first minutes in bed. A seeded
  draw every quarter game hour, rising with boredom, loneliness and idleness, falling with fatigue and stress.
- **How an idea forms (System 1):** what is around him, what he wants, what just came back to him (a recalled memory,
  last night's dream) → a read-only memory search → the people, places and things in those memories, joined with
  the curiosity map → cue × drive fit × unfamiliarity. Above a threshold:
  `[mind] Takeshi Moriyama thinks: “I must have passed "dev-notes-qa" a hundred times and never once looked inside. One of these evenings, maybe.”`
  - Every idea carries its causes (the memory, the cue, the drive, the idle moment) and points at an option the body
    or a module can really do: a building, a named place, an outdoor spot, a call to someone, a recipe he has never
    cooked. 3 a day at most, 2 game hours apart; each lives 1–2 game days.
  - Acted on: `[mind] Takeshi Moriyama follows through on an idea he had: Look around "dev-notes-qa"`, and an
    expectation psyche checks for surprise. Forgotten: archived (`wander-ideas.jsonl`), never deleted.
- **The curiosity map:** the 368 buildings, the named places, outdoor spots, the extra places, tram stops he never
  got off at, recipes. What he knows comes from his permanent records and then from what he does. Up to 3 unknown
  places a game hour are offered, open, affordable and within real trip minutes. Never one that would make him late
  for the shift, a commitment or bed, and nothing at all under a body constraint.
- **Host:** the building and place options are done by the body's own goal, so a plan block naming one still works
  after the idea has gone. The plan catalogue lists his ideas and somewhere new first.

### `0213f98` Psyche: one place key, a novelty share, an exploration bias
- **One place key** (`core/placekey.mjs`) for options, the body's activity places, memory cues and the map.
  - **What happened:** an option's place and the body's activity place were spelled differently, so familiarity
    never built up for some of them. Home looked new forever.
  - **Fix:** saved familiarity is re-keyed once.
- **The daily novelty share:** the fraction of the day's distinct acts, places and people that were first-ever or
  unfamiliar, kept for 52 weeks. Only what he took part in counts; news of someone's cold does not.
- **The exploration bias:** the softmax temperature of System-1 choice follows him. Bored or in a good mood he strays
  from the obvious choice; tired or stressed he keeps to it. Strong habits still win first.

### `233b32c` Dreams, and no more "undefined NaN" chapters
- **Dreams** (nightly consolidation, no LLM): remembered on about one night in three, more after an emotional day.
  Made of the day's two strongest moments and an older one that shares their strongest cue:
  `[memory] Takeshi Moriyama dreams: I dreamed I was at home with Lena, and Takumi was there too. It felt strange, the way dreams do.`
  - Only registry people and real places appear. Stored with origin `dreamed`, which the grounding gate never counts
    as something that happened.
  - It lingers until midday: a perception line, a small affect impulse, a pull toward calling the people in it.
- **`[memory] chapter closed: undefined NaN` fixed at the root.** Months were queued for periods with no day on
  record (before the log begins), and named from the empty aggregate. A month is now named from its own period, and
  a period with no day on record writes no chapter and never asks the model.

### `bc878fc` `/lifelog`
- **Humanness cards:** weekly novelty share (target 10–20 %), ideas per week, ideas acted on, and dreams remembered
  per week.
- **Mind tab:** an "Ideas & dreams" list with the causes of each, linked to its cause chain.

**Measured** (accelerated dry run, fake LLM, `TEST_TIMESCALE=100`, 53 game days from his 2026-12-29 save):
- **Weekly novelty share:** 26, 20, 17, 19, 13, 21, 17 %.
- **Ideas:** 57 in 53 days (1.1 a day, never more than 3), 7 acted on.
- **Dreams:** 15 in 53 nights.
- **Unchanged:** ≤ 13 LLM calls a day, the books ✓ every day, 0 errors, 0 falls, no phantom places.
- **Tests:** `wander.test` 34; psyche 80, memory 10 (56 with the log), host 64–71. All suites pass.

---

## 2027-01-02 · He learns, and now he adapts

The life log showed a man who formed sensible beliefs ("Ignoring small pains leads to big injuries", "Wet stone steps
and pavement can take my legs out from under me") and then did exactly what he did before. Nothing that chose his
actions read them. Three smaller bugs from the same log are fixed alongside.

### `9e08110` Beliefs drive decisions
**A belief → decision-weight layer** (`server/life/psyche/beliefs.mjs`, deterministic, no LLM call):
- **Themes.** Beliefs (the Mind's list), theories and the body's lasting fears are sorted by keyword and structure
  rules into physical cost & rest, wet-weather caution, scooter caution, care for people, and money prudence.
  - A statement that uses a theme's words to deny it does not count: "Savings are useless if my joints lock up" is
    about rest, not money.
- **Strength from evidence.** An item grows with what he lives through after it formed (an injury, a fall on wet
  pavement, a reminder letter) and decays slowly toward a floor while he holds it; faster once it has left his
  working set. A theme's weight is the noisy-or of its items.
  - A rise of 0.1 is logged: `[mind] Takeshi Moriyama: "Steady money steadies my mind." weighs more in his choices now (money prudence 0.45)`.

**Where it acts.** A probabilistic shift, never an override:
- **System 1 values:** rest when it hurts, no long walks on a bad ankle, no river in the rain, fewer extra shifts.
- **Body first:** real pain and a firmly held belief → he rests, or phones in sick before the shift (drawn once per
  2 game hours).
- **Mr. Sato's extra shift** is now answered at work. It never was before: every offer just expired.
- **Plan blocks** his beliefs argue against right now are reconsidered.
- **Travel:** a bad leg or a wet-weather fear makes walking cost more in the planner, so the tram wins more often.
  The trip still takes its real time.
- **Every changed decision is an event** with causes (the belief's id and text, the condition) and a line:
  `[mind] Takeshi Moriyama rests instead — "Ignoring small pains leads to big injuries."`

**`/lifelog`** (`5a7ba6f`): a **Belief → behaviour** Humanness card, the matching behaviour in the 14 game days after a
theme strengthens against the 14 before.

### `d72034e` Bills: paid because they press, not by luck
- **What happened:** 37 overdue reminders (督促状) for National Health Insurance, with ¥1.7M saved. A slip was only
  ever an 8-minute errand with no weight.
- **Fix:** a seen slip carries its **urgency** from what he knows: 0 two weeks before the due date, 1 on it, more
  when it is late and with every reminder he has read. Psyche weighs it by his conscientiousness.
  - System 1 picks it up on the way past a konbini, or goes out for it when it presses. The draw is seeded, so late
    payment stays possible but rare.
  - A visible line when he pays: `· Takeshi Moriyama pays the National Health Insurance 2027-02 (¥9,600) at Machi Mart`.
- **Also fixed:** the later NHI slips in the same envelope as the first were "seen" before he opened it.
- **Measured** (400 simulated days): every slip paid, none late, no reminders.

### `2da03b2` Plans name only places that stand in this town
- **What happened:** an earlier fix stopped him *going* to remembered places that don't exist here. But 181 plan
  blocks since 2026-12-28 still named them ("12:00 eat:Pan-ya Mugi"), because the plan catalogue offered every place
  in his memory.
- **Fix:** a named eatery, café or shop keeps its name only if it stands in the town.
  - A real place under the wrong kind gets its real id (shop:Everland General Hospital Café → cafe:…).
  - Anything else becomes the generic kind, which turns into a real place when he sets off: Pan-ya Mugi, Sakana-ya
    Umi, a project building as an eatery.
- The catalogue lists only real places; `visit:` keeps only buildings the town data knows; the home module no longer
  offers Sakana-ya Umi as a shop.
- The ledger names no phantom places.

### `888b383` No more "undefined" fading from his beliefs
- **What happened:** `"undefined" is fading from his beliefs` was logged 293 times, once a game day. Around day 1364
  an applied belief proposal (which has a statement, not a value) was turned into a preference item with no text.
  The Mind declined each move of it, so it went back to fading at the same strength.
- **Fix:**
  - Belief proposals never become preference items, and a belief must be a real sentence.
  - The psyche state migrates to schema 2: the empty item leaves the working set for `psyche-archive.jsonl`, with a
    note. Nothing is deleted.
  - A fading like the Mind declines is noticed again only after it fades another step, not every day.

### Tests and the dry run
- **Tests:** `server/life/test/beliefs.test.mjs` (52) and `plans-bills.test.mjs` (28) are new and self-contained on
  the fixture; every suite passes.
- **Dry run:** 60 game days on a copy of the fixture (`TEST_TIMESCALE=100 --dry`, the fake model plans
  "eat:Pan-ya Mugi" every workday):
  - no errors, the ledger ✓ every day (61/61), and at most 13 LLM calls a game day (8.6 on average);
  - no phantom place in any plan, no fading notices, and both NHI slips paid with no reminder;
  - Mr. Sato's extra shift answered (yes), 12 decisions changed by a belief, and no falls.

## 2026-12-28 · Persistent Life: from a persistent character to a life

**The pace stays at 1 game hour = 30 real seconds.** The owner decided to keep it; everything else follows from that.

**The owner's rules, now enforced in code** (`server/life/CONTRACT.md`):
- Everything is **causal**. Chance only modulates processes that already have a cause.
- **He cannot die.** A vital floor holds with a guaranteed rescue.
- **Nothing he thought is ever deleted.**
- **Hidden rules:** he only perceives what he could notice.
- **Nothing is invented:** a grounding gate checks every LLM output.
- His life is **continuous**: seamless updates, an append-only log.

### `7664358` Memory: chapter titles are names, never hedged
- A memory chapter came out titled "I think May 2023: …" because the grounding gate hedged its title. Titles are no
  longer hedged.
- A title the gate would have had to hedge falls back to the extractive title.

### `cd09e07` Conversations come before life jobs all day
- **What happened:** Lena came over on her own to ask him to quiz her for her cook's exam. Both her line and his were
  canned ("could he quiz me…" / "Oh, hey! Not bad, you?"), because the low-priority catch-up of past memory chapters had
  used the day's LLM allowance.
- **Fix:** life jobs (chapters, NPC diaries) now always leave 4 calls of headroom for conversations until 22:00.
- Canned fallback lines now answer what was asked (help, invite, remind, cancel, apologise, complain, news, a life
  thread) and are written in the right person. Social topics are phrased as "you".

### `5dac66e` Persistent Life wired into the live resident
**Host** (`server/life/host/`):
- Runs the six subsystems inside the resident server.
- Every body and mind event goes to the causal event store (`.everland-brain/life/events.jsonl`, append-only) and to
  every module.
- Modules tick about every 2 game minutes and save with the 20 s state save.
- It merges module options into his choices with real travel times, durations and prices; enforces body and economy
  constraints; assembles prompt cards; and routes life LLM work through the Mind's single queue.

**Mind** (`src/mind/Mind.js`, `prompts.js`):
- **System 1 before System 2:** habits and drives choose ordinary actions without the LLM, and the LLM gets only the top
  options when a choice really needs thought.
- **His body comes first:** sick calls, medicine, rest, answering the phone, keeping meetings.
- **Conversations:** people can start them and speak first from their own memory card. Plans agreed in a chat are
  extracted from the existing follow-up call (no extra call).
- **Feelings move both ways.** The old default of +0.3 per chat is gone.
- **Speech:** "yo" is now a habit tied to mood and company. Speech is grounded.
- **Reflection** runs through memory v2, with psyche's deepest item folded into the same call. The nightly story
  rewrite and the `story so far:` log line are gone; his story lives in memory chapters.
- **Age** is derived from the calendar: 62.
- **Migration:** mind schema 1 → 2, fingerprinted to his identity and birth time. Identity, beliefs, goals,
  possessions, story, places and journals stay byte-equal. Top-level `v` stays 1, so the boot gate still recognises him.
- **Limit:** at most 14 LLM calls per game day.

**Body in the world** (`server/abstract-body.mjs`):
- Weather comes from the climate model, and presence carries date, season, holiday, temperature, sunrise and sunset.
- Ambulance and hospital confinement.
- He rides the scooter only from where it is parked.
- Prices come from the economy, including the staff meal at Ramen Hoshi.
- Today's shift comes from the economy; walking slows when he hurts; phone calls hold his activity.
- New real places: clinic, hospital, pharmacy, supermarket, library, gym, bank, post office, konbini, Kazuo's workshop
  and a petrol stand (`server/life/data/places-extra.json`, at real buildings of the 3D town).

**Watcher** (`Watcher.js`, `Body.js`, `AgentManager.js`):
- New places map to a `goto:x,z` walk to the building door, then indoors.
- An unknown kind is marked bad and never retried.
- The citizen card shows the activity's label.

**APIs:**
- `/api/brain/life?parts=…`, for each module plus `host` and `world`.
- `/api/brain/events?since=`
- `/api/brain/chain?id=`
- `/api/brain/memory/search` (read-only; it never strengthens memories).
- `/api/brain/archive` is now cached.
- The test-only fast clock and scenario injections refuse to run without `--dry` and a non-live `BRAIN_DIR`.

**Deploy:** `server/deploy/update.sh` copies the whole brain to `~/everland/brain-backups/<stamp>-pre-update/` before
every update and keeps the last 10.

**Town:** 13 duplicate names of townspeople he had never met were renamed in `server/town.json` (names only; ids are
unchanged). For example, the second "Takumi Hayashi" became Kosuke Hayashi.

**`/lifelog` rebuilt** (`public/lifelog.html`, `public/lifelog/*.js`). It has 15 tabs:
- **Now:** date, season, age, weather, plan against what he actually did, and the causes of what he's doing.
- **Brain** and **Numbers:** as before.
- **Body:** a hand-drawn front/back figure with pain by region, chronic outlines, casts and scars; a replay scrubber;
  vitals; and vital-floor activations.
- **Health:** sleep, illnesses, care episodes and bills, medication, lasting effects.
- **Mind:** affect and set point, drives, habit curves, Big Five drift with evidence, expectations, theories, reflection
  chains.
- **Memory:** search, strength and decay, involuntary recalls and their cues, chapters, retold-memory diffs, and
  grounding-gate rejections.
- **People:** closeness timelines, their life threads, what they remember of him, commitments with reasons, the network
  over time, Keiko's phone.
- **Household:** fridge, freezer and pantry with use-by dates (truth against his belief), shopping, waste, laundry,
  rubbish days, utilities.
- **Possessions:** each item's history, and a scooter dashboard.
- **Money:** cash, bank and IC; the ledger with reconciliation ticks; bills; payslips; prices; Ramen Hoshi's customer
  flow.
- **World:** calendar, climate against normals, forecast, typhoons, town news, an event explorer.
- **Cause chains:** an interactive graph of causes and effects for any event.
- **Humanness:** the plan's §13 metrics with targets and trends.
- **Full log.**

**Tested before going live:**
- **Migration** on clones of his real state.
- **A 30-game-day accelerated run:**
  - daily books reconcile on all 31 days;
  - at most 13 LLM calls a day;
  - zero errors;
  - 33% of conversations started by the other person.
- **Forced scenarios:**
  - a scooter crash: ambulance, X-ray and cast, tow to Kazuo's, sick calls, rehab, a lasting fear of riding;
  - heatstroke at the counter, where a coworker calls 119;
  - pneumonia held at the vital floor, followed by 13 inpatient days and bills capped by National Health Insurance;
  - a restart in the middle of a hospital stay, which resumed exactly.
- **A real local-model run** on a clone, on the server.

### Bugs fixed during integration
- **Money and work:**
  - Groceries were priced at ¥0 (the home and economy call shapes didn't match).
  - He went to work after phoning in sick, because a plan block still resolved to work.
  - A same-day ER visit sent him straight back to work; after discharge he didn't go home first.
  - A broken leg didn't stop him working at a standing job.
- **Care:**
  - Clinic visits piled up follow-ups (about 40 for one fracture).
  - The ambulance stayed offered right after a same-day discharge; a naive policy called 119 148 times.
  - Nobody called 119 for heatstroke.
  - He planned and chatted while confined to hospital.
- **Small ones:**
  - sick calls at 3 a.m.
  - duplicate LINE messages
  - the price index not publishing in the go-live month
  - log phrasing
  - the test clock jumping after a restart
  - he picked remembered places that don't exist in this town, such as Pan-ya Mugi (an old bug)
- **Mood:** in the integrated run he was "weary" or "flat" most days. Other people's colds were counted as his own
  illness, unperceived events moved his mood, and a normal ~6 h work-night sleep was scored as a deficit. Recalibrated:
  his ordinary winter days are now steady 41% and calm 38%, against his real log's 52% and 29%.
- **Sleep at seed:** the body seeded 8–11 h of sleep debt, so his first week read weary. It now seeds from his usual
  routine.

### `39b342f` The Persistent Life subsystems (`server/life/`)
Each module has its own tests: 13 suites, all passing.

- **core:** seeded randomness (no `Math.random` anywhere in `server/life`); the append-only causal event store with
  `chain()`; atomic stores with snapshots.
  - **Japanese calendar:** game day 1 = Monday 2023-04-03. It has every national holiday rule, sunrise and sunset, and
    the moon.
  - **His birthday** is 1964-08-26, so he is 58 at genesis and 62 now.
  - **Climate:** Uwajima 1991–2020 normals. Over 30 simulated years: rain days within 12%, temperatures within 0.6 °C,
    a rainy season, and about one nearby typhoon a year with a forecast.
- **body:** sleep pressure and circadian phase, sleep debt and quality, nutrition, weight, fitness, and a pain map of 20
  regions.
  - **Illness and injury from real causes:** colds and flu from exposure × susceptibility; gastroenteritis from spoiled
    food; back strain, burns, cuts, falls and scooter crashes; heatstroke.
  - **Care pathway:** pharmacy, clinic (30% co-pay), sick calls, ambulance, hospital stay, follow-ups and rehab, plus
    medication.
  - **Vital floor:** under attack, vitality never dropped below 0.15, and the rescue chain always fired.
  - **Calibration, per year:** about 2.3 colds and about 6 h sleep on work nights (49% of nights under 6 h).
  - **Seed:** a mild stiff lower back and shoulders, from his own log lines.
- **home:**
  - **Kitchen:** fridge, freezer and pantry stock with use-by dates. What he believes is there is kept separately from
    what is there, and he discovers spoilage only when he looks.
  - **Daily life:** 12 recipes and a cooking skill; shopping at real shops; laundry dried indoors on rainy days;
    rubbish days; utilities usage.
  - **Possessions** are seeded only from his memories: jazz records, the electric heater, *Norwegian Wood* finished.
  - **Scooter mechanics:** fuel, oil, tyres, brakes and battery. Breakdowns come only from neglect, and repairs happen
    at Kazuo's workshop.
- **economy:** cash, bank and an IC card. He learns his bank balance only from slips.
  - **Wages and bills:** monthly payroll on the 25th with a payslip. Rent becomes ¥42,000 a month from 2027-01, with
    no double charge at the switch. Utilities, phone, National Health Insurance, scooter tax and insurance, lease
    renewal and medical bills.
  - **Prices:** a price index, and changes announced in the shop 14 days ahead.
  - **Ramen Hoshi as a business:** customer flow, staff meals, wage reviews, extra shifts and cuts.
  - **Never retroactive:** nothing is charged for the time before go-live.
- **social:** a canonical registry of 128 people.
  - **Canonised from his memories,** with evidence: Kazuo Tanaka (mechanic), Hana (owner of Hana Florist), Jun Saito,
    Kei Nakamura (pottery), Tomo Ishida, and 9 others.
  - **Family:** Keiko and their mother Setsuko.
  - **Inner circle:** about 8 people with their own life threads (Omar's mother's pneumonia, Lena's exam, Takumi
    saving for Osaka), and their own memory of him.
  - **Behaviour:** NPC-initiated contact, phone and LINE, commitments kept or broken with reasons, closeness from time
    spent together, and decay without contact.
- **psyche:**
  - Affect with inertia and a slow set point (burnout still healing).
  - Drives including boredom and novelty.
  - Habits on Lally curves: a median of about 70 days.
  - The Big Five with drift of at most 0.01 SD a year, each change logged with its evidence.
  - Expectations, surprise and the reflection queue: event → reflection → belief change → later decision.
  - Theories about his world that he tests and revises.
- **memory:**
  - **Backfill:** all 38,599 log lines become 7,580 dated episodes, plus day and week summaries.
  - **Lifecycle:** strength, decay, overnight consolidation, retelling (originals kept), and recall from the archive.
  - **Involuntary recall:** about 3–5 cue-triggered recollections a day.
  - **Story:** append-only month, year and life chapters plus a core self, replacing the nightly 900-character rewrite.
  - **The grounding gate** fixes invented facts. For example, "Omar Hayashi" becomes Omar Takahashi, and "¥8,280 this
    week" becomes the ledger's ¥40,278.

### `ee439b5` The shared contract for the life subsystems (`server/life/CONTRACT.md`)

### `67d17f7`, `eb0742e`, `9592f7b` The Persistent Life plan and forensics
- **`research/PERSISTENT_LIFE_PLAN.md`:** the design, grounded in three studies:
  - an architecture audit;
  - a forensic analysis of the whole life log;
  - research on believable agents, cognition and small-town Japan.
- **Baseline humanness scorecard** (0–5 each):
  - **0:** time and ageing, promises kept, a moving world.
  - **1:** most other dimensions.
- **`research/takeshi-forensics/`:** the scripts behind those numbers. Pass the exported log as an argument; derived JSON
  is ignored by git.

### `825edea` The local LLM, his scooter, seats on trams, sane travel, a ledger, an archive
- **The local model:** `qwen3.5-text:9b` on the server's own Ollama is now primary, with Groq as fallback.
  - Requests go one at a time, and it never requests another model.
  - A circuit breaker and health checks guard it, Groq backs off exponentially, and repeated errors are logged once.
  - Ollama is shared with another app, so it is never restarted or reconfigured, and `num_ctx` is never sent.
- **Travel in game time:**
  - walking at 4.5 km/h, timetabled trams, his scooter;
  - before: median 81 game min, max 386; after: median 5, max about 20.
  - The watcher catches up gracefully.
- **His scooter:** the Vespa model by Jasmine Roberts (CC-BY 3.0, via Poly Pizza), recorded as bought on day 238 from
  his own log line ("the bike's officially mine"). It is ridden and parked in the 3D town.
- **Seated** visibly inside the tram and the Hana Line car.
- **Money ledger:** every wallet change goes through it; rent and catch-up spending are logged; a daily `[ledger]`
  check.
- **Grounded visits:** visits match the real project building, and its description comes from the data.
- **Model output:** validated and coerced, falling back to habit when unusable.
- **`archive.jsonl`:** memories and people the mind lets go of are appended here and shown on `/lifelog`.
- **Seamless updates:** `server/deploy/update.sh` waits for a calm moment, and restarts resume the same activity, trip
  and plan.

### `fcb34a9` Life log: export the full raw log since genesis
- `/api/brain/log.txt` downloads the whole raw log as a file.

---

## 2026-12-21 · A new home on a new server

### `12fc5bd` The life log page at `/lifelog`
- The whole log is searchable and filterable with a live tail.
- His live brain is shown as a network graph.
- Charts and tables come from real data, including rent noted as unlogged at the time.

### `8c70e01` One life log from the first day, never rotated
- The old 5 MB rotation, which would have thrown history away, is gone.
- His first 40 browser-era lines were restored under a `[genesis]` marker.
- Anyone can now be cast as his acquaintances, the maker's friends included.

### `440926e` Map arrow
- While you follow him, the map arrow points the way he faces.

### `1d027da` Merge `main` into `resident`
- **What moved:** the latest town (households and jobs, traffic, Ever Bus, the friends NPCs) under the resident.
- **What stayed:** his own life and acquaintances. The server keeps his old people; the browser casts them onto
  townspeople beside him; Ramen Hoshi got its new address.
- **Fixes:**
  - a "tram from Ekimae to Ekimae"
  - the watcher sending him to the wrong workplace
- **The server** moved from 38.247.185.109 to 38.247.185.120 (a provider migration, disk copied as-is).

---

## 2026-12-17 · Genesis

### `1fd4616` Find and follow
- **F** finds and follows the resident.

### `21c59b8` On the map
- Takeshi is shown as a gold ★ on the minimap and city map, and **L** opens his life log.

### `8722445` The resident server serves the game on port 5673

### `c5908a0` He lives 24/7 on a server
- His life now runs on a server around the clock.
- Pages only watch: a read-only presence feed. A Cloudflare tunnel gives HTTPS.

### `300183a` The resident
- One citizen whose life is lived by an LLM mind.
- His identity was generated once: Takeshi Moriyama, 58, from a Nagoya suburb, burned out after 30 years in logistics,
  counter staff at Ramen Hoshi.
- His first line, at 2026-12-17 09:16 UTC: "Another sunrise, another chance to keep the rhythm steady; I just hope the
  tram isn't late today."
