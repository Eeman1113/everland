# The resident — a single LLM-driven citizen (local only)

One citizen of everland is driven by an LLM (Groq) instead of `Schedule.decide`. They live a whole
ordinary life — work, meals, errands, wandering, friendships, money, goals — with nobody prompting
them, and believe everything is normal. Everyone else stays rule-based (NPCs answer them with cheap
one-line LLM replies). Only their **speech bubbles** show their inner life to the player.

It only exists on a local `npm run dev` / `npm run preview` (a Vite plugin holds the keys). On the
static GitHub Pages build `/api/brain/*` does not exist → `brainAvailable()` is false → nothing changes.

Three layers, three owners:

```
server/brainPlugin.js   Vite plugin: Groq proxy (key × model rotation, rate limits), state files   [server]
src/mind/llm.js         browser client for that API                                                [server]
src/mind/Mind.js (+ any src/mind/*.js helpers)  memory, identity, planning, decisions,
                        conversations, reflection, catch-up, money, relationships, goals            [mind]
src/mind/Body.js        adapter between Mind and the sim (AgentManager / World); hooks in
                        AgentManager, Game boot, UI star marker                                     [body]
```

## Budget reality (measured 2026-12-17)
Groq headers per key, per model: `x-ratelimit-limit-requests: 100` (rolling ~daily window,
`x-ratelimit-reset-requests` e.g. `14m24s`), `x-ratelimit-limit-tokens: 8000` per minute.
4 keys × usable text models (`openai/gpt-oss-20b`, `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`)
≈ 1 200 requests per window. One game day = 12 real minutes. **Target ≤ ~15 calls per game day**
(≈ 1.2 calls / real minute) and degrade gracefully: with no budget the resident runs on habit
(the body's rule-based fallback) and never freezes.

---

## 1. Server API (`server/brainPlugin.js`, mounted at `/api/brain/`)
Keys: `.env` → `GROQ_API_KEYS=key1,key2,...` (comma separated; read with Vite `loadEnv(mode, root, '')`,
never exposed to the client). State dir: `<root>/.everland-brain/` (gitignored).

| Route | Body → Response |
|---|---|
| `GET /api/brain/health` | `{ ok: true, keys: 4 }` (ok false if no keys) |
| `POST /api/brain/chat` | `{ tier: 'small'|'big', messages: [{role, content}], json?: true, maxTokens?: 700, temperature?: 0.8 }` → `200 { ok: true, content, json, model, key: 'k2', usage }` or `429/502 { ok: false, error, exhausted?: true, retryAfterMs? }` |
| `GET /api/brain/budget` | `{ small: { remaining, limit }, big: { remaining, limit }, keys: [...per key/model status] }` |
| `GET /api/brain/state` | saved JSON or `null` |
| `PUT|POST /api/brain/state` | body = JSON object → `{ ok: true }` (atomic write tmp+rename, keep `state.prev.json`) |
| `POST /api/brain/log` | `{ line }` → appended to `.everland-brain/life.log` (human-readable life log for debugging; the player never sees it in-game) |

Model chains — small: `gpt-oss-20b → qwen3.8-27b → gpt-oss-120b`; big: `gpt-oss-120b → qwen3.8-27b → gpt-oss-20b`.
Pick the (model, key) pair with the most remaining requests that isn't cooling down; update from
response headers; on 429 cool that pair until `retry-after` / reset; try the next pair; if all are
spent return `429 { exhausted: true, retryAfterMs }`. Max 2 upstream calls in flight (queue the rest).
gpt-oss: `reasoning_effort: 'low'`. JSON mode: `response_format: { type: 'json_object' }` (the
system prompt must mention JSON). Strip any `<think>…</think>` before parsing. `json` = parsed object
or null (tolerant: extract the first `{…}` block).

## 2. Browser client (`src/mind/llm.js`)
```js
export async function brainAvailable()            // → boolean (GET health, 1.5 s timeout, never throws)
export async function chat({ tier, messages, json = true, maxTokens, temperature }) // → server response object, never throws
export async function loadState()                 // → object | null
export async function saveState(obj)              // → boolean
export function saveStateBeacon(obj)              // navigator.sendBeacon (page unload)
export async function budget()                    // → budget object | null
export function log(line)                         // fire-and-forget POST /api/brain/log
```

## 3. Mind ⇄ Body contract
All times are **game time**: `gameTime` = absolute game hours since day 1 00:00 (`(day-1)*24 + hour`).
1 game hour = 30 real seconds. `dow`: 0 = Sunday … 6 = Saturday.

### Body → what the Mind can call (implemented in `src/mind/Body.js`)
```js
body.clock()       // { gameTime, day, dow, dayName: 'Tuesday', hour, timeStr: '07:40', weather: 'clear'|'cloudy'|'rain', daylight: 'morning'|'noon'|'afternoon'|'evening'|'night' }
body.self()        // { name, home: 'a small house on Kita-kōji, Kita Residential', job: { title: 'Café staff', place: 'Kissa Komorebi', where: 'the shōtengai market street', shift: [7, 16], daysOff: [0, 3], wagePerHour: 1100 }, look }
body.perceive()    // {
                   //   where: 'Kissa Komorebi, Shōtengai (Market District)', doing: 'working' | 'walking to …' | 'riding tram line 1' | …,
                   //   state: 'idle'|'walking'|'activity'|'indoors'|'waiting'|'riding',
                   //   busy: bool        // travelling / mid-activity whose end time hasn't come
                   //   needs: { hunger, energy, social, fun }   // 0..1; hunger/social/fun: 1 = urgent; energy: 0 = exhausted
                   //   nearby: [{ id, name, occupation, doing, dist, known: bool }]   // ≤ 6 visible people within ~8 m
                   //   sights: ['a tram arriving at Shōtengai', 'rain on the shop awnings', …]  // short notable things (may be empty)
                   // }
body.options()     // feasible actions right now, ≤ ~24, each:
                   // { id: 'work'|'home'|'sleep'|'eat:Ramen Hoshi'|'cafe:Kissa Komorebi'|'shop:Hon-ya Shiori'|'yatai'|'bench'|
                   //   'square'|'park'|'shrine'|'garden'|'river'|'beach'|'visit:<project name>'|'stay', label, minutes /*travel*/, cost /*¥*/, kind }
                   // 'visit:<project>' = walk to one of the town's buildings and look around / read about it (a few, near + far, rotating)
body.act({ id, hours, note })   // start doing an option (travel there first). hours = how long to stay (game hours). → true | false
body.busy()        // true while travelling or before the current activity's end time
body.readBuilding(projectName)  // → { name, district, description, language, topics, created, website } | null  (the building's public facts)
body.startChat(npcId)           // walk up / turn to that nearby person; both enter a conversation (stops their schedule) → true|false
body.say(who, text, seconds = 4) // who: 'me' or npcId — show a speech bubble (≤ ~90 chars, 1 at a time per person)
body.endChat()                  // release the partner back to their life
body.npc(npcId)                 // → { id, name, occupation, personality, doing, home district } | null (for NPC replies)
body.teleport(optionIdOrPlace)  // catch-up only: place the resident at 'home'|'work'|… instantly, no travel
body.setNeeds(partial)          // catch-up only
```

### Mind → what the Body calls (implemented in `src/mind/Mind.js`)
```js
const mind = new Mind({ llm, body });
await mind.init(savedStateOrNull, { realGapMs, gameGapHours })  // first boot: create identity (one 'big' call)
                                                               // returning: catch-up summary for the gap (one 'big' call)
mind.update(dt)            // every sim tick (10 Hz, dt real seconds). Cheap; kicks off async LLM work at most one at a time.
mind.nextAction()          // AgentManager wants the next goal for the resident (sync!): return { id, hours, note } or null.
                           // null → Body runs a short 'pause' (stands still ~0.1 game h) and asks again — "thinking".
                           // If no LLM answer arrives within a few seconds or budget is out → return null and the Body falls
                           // back to habit (Schedule.decide) after a couple of pauses. Mind should prefetch: decide the next
                           // step while the current one is still running.
mind.onEvent(ev)           // { type: 'arrived'|'activityStart'|'activityEnd'|'boarded'|'alighted'|'chatPartnerSaid'|'paid'|'earned'|'read'|'habit', text, ...data }
mind.maybeTalk(nearby)     // called by Body when the resident is idle/at a social activity near people; return npcId to chat with or null
mind.serialize()           // → plain JSON (saved every ~20 s and on unload)
```

### Money
The Mind owns the wallet. Body options carry `cost` (food ¥600–1 400, café ¥450, shop ¥500–3 000,
tram ¥180, beach kiosk ¥300). Body emits `earned` events from work hours (`wagePerHour × hours`).
Mind deducts on `activityStart` of paid kinds. Rent ¥2 000/day deducted at midnight.

### Conversations (one at a time, budget-aware)
1. Mind picks someone (`maybeTalk`) → `body.startChat(id)`.
2. Mind's opener (small tier, JSON `{ say }`) → `body.say('me', …)`.
3. NPC reply: small tier call with the NPC's persona from `body.npc(id)` + the line → `body.say(id, …)`.
4. Optionally one more exchange (≤ 2 round trips total, ≤ 4 calls). Then a short memory note, `body.endChat()`.
Lines are short, everyday, in English, and never mention being an AI, a game, a simulation, players or prompts.
