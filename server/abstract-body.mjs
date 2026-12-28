// =====================================================================================================
// abstract-body.mjs — the resident's body for the always-on server: the whole Body API of
// src/mind/CONTRACT.md §3 (clock, self, perceive, options, act, busy, readBuilding, startChat, say, endChat,
// npc, teleport, setNeeds, townPlaces) as a coarse simulation driven by server/town.json (TOWN_FORMAT.md).
// No three.js, no A*: trips are straight lines with timed legs, the town crowd is a deterministic schedule per
// citizen. The rules mirror the browser (src/mind/Body.js + AgentManager + Agent + Weather):
//   travel      timed in GAME time (see "Travel" below): walk / tram / his own scooter, door to door 1–25 game min
//   needs       Agent.decay / Agent.satisfy, the same numbers (the resident is 'Sociable')
//   loop        activity over → mind.nextAction(); null → a 0.08 h 'think' beat; after 3 beats → habit
//   money       'earned' on workdays inside the shift (every 0.5 h worked), 'paid' once per visit
//   talk        every ~25 real s when stationary with free people within 4 m → mind.maybeTalk()
//   clock       authoritative and real-time based: gameTime = epoch.game + (now - epoch.ms) / 30 000
//
// Travel (game minutes; 1 game hour = 30 real s, so 1 game minute = 0.5 real s)
//   The 3D town is a miniature: figures are life-size but the streets are compressed (a station, a factory
//   quarter, the civic centre, a ferry port and the beach fit in ~0.6 × 0.8 km). Trips are timed for the town it
//   depicts: map metres × TOWN_SCALE (3) = lived metres, × ROUTE (1.3) for streets that aren't straight lines.
//   walk        4.5 km/h (75 lived m per game min) + 1 min at the doors (stepping out, crossings)
//               → home ⇄ Ramen Hoshi (77 m on the map) ≈ 5 min; a median trip (225 m) ≈ 13 min
//   tram        a timetable: line 1 (one-way loop) every 6 min, line 3 (both ways) every 8 min, each stop's
//               departures fixed in the day; ~25 km/h between stops + 0.5 min per stop on the way; ¥180.
//               Walk to the nearest stop of a line, wait for the next departure, ride, walk on. Taken only when it
//               saves ≥ 2 min and ≥ 10 % door to door over walking (and never between two stops of the same name).
//   scooter     when the mind says he owns one (mind.possessions() has id 'scooter'), not in the rain, trips over
//               SCOOTER_MIN_M map metres: 0.6 min to the parking spot, ~24 km/h in town traffic + 0.8 min helmet /
//               start / lock, 0.6 min from the spot to the door → home ⇄ work ≈ 3 min. In the rain: tram or walk.
//   caps        door to door never under 1 min (a step away: instant) nor over 25 min (long legs shrink pro rata)
//   minutesTo() uses the same planner at the current time, so the minutes in the mind's options are the real ones.
//   The browser watcher acts the trip out at real walking speed; Watcher.js catches up gracefully.
//   Before (≤ 2026-12-28) trips were timed from real walking speed (1.9 m/s real): median 81 game min, max 386.
// =====================================================================================================
import { DISTRICTS } from '../src/data/layout.js';
import { PERSONALITIES, CHARACTER_MODELS } from '../src/data/citizens.js';
import { ACTIVITY_LABEL, beachAppeal } from '../src/simulation/Schedule.js';

export const SECONDS_PER_HOUR = 30;
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PAUSE_H = 0.08;               // one "thinking" beat (≈ 2.4 real seconds)
const PAUSES_BEFORE_HABIT = 3;
const TALK_EVERY = 25;              // real seconds between attempts to start a conversation
const CHAT_MAX_H = 1.2;             // a conversation never holds people longer than this (game h)
const MIND_WAIT_MS = 30e3;          // after a hosted restore, hold the current activity up to this long for the mind to wake
// ---- travel (see the header): all durations in game minutes, distances in map metres unless "lived"
export const TRAVEL = {
  TOWN_SCALE: 3, ROUTE: 1.3,
  WALK_MPM: 75, DOOR_MIN: 1,
  TRAM_MPM: 420, TRAM_DWELL: 0.5, HEADWAY: { 1: 6, 3: 8 }, HEADWAY_DEFAULT: 8, LOOP_LINES: [1], TRAM_SAVE_MIN: 2, TRAM_SAVE_FRAC: 0.1,
  SCOOTER_MPM: 400, SCOOTER_PARK: 0.6, SCOOTER_PREP: 0.8, SCOOTER_MIN_M: 60, SCOOTER_PARK_M: 4,
  MIN_TRIP: 1, MAX_TRIP: 25, NEAR_M: 1.5,
};
const TRAM_FARE = 180;
const NEAR_M = 8;                   // "nearby" radius
const MAX_NEARBY = 6;
const MAX_BUBBLES = 6;
const PRICE = { eat: [600, 1400], cafe: [450, 650], shop: [500, 3000], yatai: [350, 600], kiosk: [300, 300] };
const PAID = new Set(['eat', 'cafe', 'shop', 'yatai', 'kiosk']);
const INDOOR_KINDS = new Set(['sleep', 'home', 'eat', 'cafe', 'shop']);          // Schedule ACTIVITY .indoors
const OUTDOOR = new Set(['yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river', 'stroll', 'beach']);
const BEACH_KINDS = ['sunbathe', 'swim', 'beachwalk', 'beachchair'];
const PREFER_KIND = { square: 'square', izakaya: 'eat', cafe: 'cafe', shrine: 'shrine', garden: 'garden', park: 'park', food: 'eat', yatai: 'yatai', river: 'river', hill: 'shrine', shop: 'shop', market: 'shop' };
const LEISURE = ['square', 'park', 'bench', 'river', 'garden', 'shrine', 'yatai', 'eat', 'cafe', 'shop', 'beach'];
const WEEKEND_OFF = new Set(['factory', 'centre', 'commute']);

const hashStr = (t) => { let h = 2166136261; for (const c of String(t)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const hash01 = (...k) => (hashStr(k.join('|')) % 100000) / 100000;
const priceOf = (kind, name) => { const p = PRICE[kind]; if (!p) return 0; const k = (hashStr(name || kind) % 1000) / 1000; return Math.round((p[0] + (p[1] - p[0]) * k) / 10) * 10; };
const hhmm = (h) => { const m = Math.round((((h % 24) + 24) % 24) * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const inRange = (h, a, b) => (a <= b ? h >= a && h < b : h >= a || h < b);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const dist = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);
const xz = (p) => ({ x: +(+p.x).toFixed(2), z: +(+p.z).toFixed(2) });
const lerp = (p, q, k) => ({ x: p.x + (q.x - p.x) * k, z: p.z + (q.z - p.z) * k });
const r3 = (x) => Math.round(x * 1000) / 1000;

export function districtName(x, z) {
  for (const d of DISTRICTS) {
    if (d.circle && Math.hypot(x - d.circle[0], z - d.circle[1]) < d.circle[2]) return d.name;
    if (d.rect && x > d.rect[0] && x < d.rect[2] && z > d.rect[1] && z < d.rect[3]) return d.name;
  }
  return 'the edge of town';
}

/** Game minutes on foot for d map metres (no door time). */
export const walkMinutes = (d) => (d * TRAVEL.TOWN_SCALE * TRAVEL.ROUTE) / TRAVEL.WALK_MPM;
/** Game minutes door to door on foot for d map metres (the crowd's trips; the resident's walking option). */
export const walkTripMinutes = (d) => (d < TRAVEL.NEAR_M ? 0 : clamp(TRAVEL.DOOR_MIN + walkMinutes(d), TRAVEL.MIN_TRIP, TRAVEL.MAX_TRIP));
/** Game hours door to door on foot (kept for callers of the old export). */
export const tripHours = (d) => walkTripMinutes(d) / 60;
/** Real seconds door to door on foot (kept for callers of the old export). */
export const tripSeconds = (d) => tripHours(d) * SECONDS_PER_HOUR;

/** clear → cloudy → rain, like src/systems/Weather.js, with a seeded rng so restarts stay coherent. */
function weatherStep(state, seed) {
  const r = hash01('w', seed), r2 = hash01('wn', seed);
  const next = state === 'clear' ? (r < 0.65 ? 'cloudy' : 'clear') : state === 'cloudy' ? (r < 0.45 ? 'rain' : r < 0.8 ? 'clear' : 'cloudy') : (r < 0.7 ? 'cloudy' : 'rain');
  return { state: next, gap: 2.5 + r2 * 5 };
}

export class AbstractBody {
  /**
   * @param {object} p
   * @param {object} p.town         parsed server/town.json
   * @param {object} [p.saved]      the `body` section of a saved state (browser or hosted format) or null
   * @param {() => number} [p.now]  real-time ms
   * @param {(ev) => void} [p.onEvent]  observer for every event sent to the mind (for log.txt)
   * @param {number} [p.maxGapH]    migrating a browser save: never fast-forward more than this (game h)
   */
  constructor({ town, saved = null, now = () => Date.now(), onEvent = null, maxGapH = 24 * 7 }) {
    this.town = town; this.now = now; this.onEventHook = onEvent; this.mind = null;
    this.personality = PERSONALITIES.find((p) => p.id === 'social') || { social: 1, hunger: 1, energy: 1 };
    this._index(town);
    const R = town.resident || {}, W = R.work || {};
    this.home = { x: R.home?.x ?? 0, z: R.home?.z ?? 0, district: R.home?.district || districtName(R.home?.x ?? 0, R.home?.z ?? 0) };
    this.job = {
      title: W.title || 'Counter staff', place: W.name || 'the restaurant', placeKind: W.placeKind || 'a small restaurant',
      shift: Array.isArray(W.shift) ? [...W.shift] : [7, 16], daysOff: Array.isArray(W.daysOff) ? [...W.daysOff] : [0, 3], wagePerHour: W.wagePerHour || 1100,
    };
    this.workPos = W.spot ? { x: W.spot.x, z: W.spot.z } : { x: W.x ?? 0, z: W.z ?? 0 };
    this.workDistrict = districtName(W.x ?? this.workPos.x, W.z ?? this.workPos.z);
    this.homeIdx = saved?.homeIdx ?? R.homeIdx ?? 0;
    this.cafeName = this.job.place;

    const sb = saved || {}, h = sb.hosted;
    this.name = sb.name || 'New resident';
    this.model = sb.model || R.model || null;
    this.needs = { hunger: 0.3, energy: 0.7, social: 0.3, fun: 0.3, ...(sb.needs || {}) };
    this.bubbles = []; this.chat = null; this.forced = null; this.pauses = 0; this.talkT = 8; this.workAcc = 0; this.shiftEarned = 0;
    this.holds = new Map(); // npc id → game time until which they stay put (after a conversation)
    this._sig = ''; this.seq = 0; this._crowd = { key: null, list: [] }; this._free = [];
    this._queue = []; // events while no mind is attached yet (delivered by attachMind: the wallet misses nothing)
    const nowMs = this.now();
    this.bootMs = nowMs;
    let restoredLastT = null;
    if (h && h.epoch && Number.isFinite(h.epoch.ms) && Number.isFinite(h.epoch.game)) {
      // hosted save: the clock simply kept running while the server was down
      this.epoch = { ms: h.epoch.ms, game: h.epoch.game };
      this.weather = h.weather?.state ? { state: h.weather.state, nextT: h.weather.nextT } : null;
      this.seq = h.seq || 0;
      const t = this.gameTime(nowMs);
      this.pos = h.pos ? { x: h.pos.x, z: h.pos.z } : { ...this.home };
      this.state = h.state || 'idle'; this.goal = h.goal || null; this.trip = h.trip || null;
      this.activity = h.activity || this.goal?.kind || 'home'; this.until = Number.isFinite(h.until) ? h.until : t;
      this.workAcc = h.workAcc || 0; this.shiftEarned = h.shiftEarned || 0; this.lastTrip = h.lastTrip || null;
      if (this.state === 'walking' || this.state === 'riding') { if (!this.trip) { this.state = 'idle'; } }
      // the small things that make the next seconds identical to the last ones before the restart
      this.pauses = h.pauses || 0;
      if (Number.isFinite(h.talkT)) this.talkT = h.talkT;
      if (Array.isArray(h.holds)) for (const [id, until] of h.holds) if (Number.isFinite(until) && until > t) this.holds.set(id, until);
      if (h.pin && h.pin.id != null) this._pin = h.pin;
      if (h.chat && h.chat.id != null && Number.isFinite(h.chat.until) && this.npcById.has(h.chat.id)) this.chat = { ...h.chat };
      if (Array.isArray(h.bubbles)) this.bubbles = h.bubbles.filter((b) => b && Number.isFinite(b.untilMs) && b.untilMs > nowMs).slice(-MAX_BUBBLES);
      if (h.lastTrip !== undefined) this.lastTrip = h.lastTrip;
      restoredLastT = Number.isFinite(h.lastT) ? h.lastT : Number.isFinite(sb.gameTime) ? sb.gameTime : null;
      if (h.sig) this._sig = h.sig;
      this.restored = 'hosted';
    } else {
      // browser save (or none): continue its clock, fast-forwarded by the real time since it was saved (capped)
      const savedGame = Number.isFinite(sb.gameTime) ? sb.gameTime : 24 + 5.3;
      const gapH = sb.savedAt ? Math.min(maxGapH, Math.max(0, nowMs - sb.savedAt) / 1000 / SECONDS_PER_HOUR) : 0;
      this.epoch = { ms: nowMs, game: savedGame + gapH };
      this.weather = null;
      this.pos = { ...this.home }; this.state = 'idle'; this.goal = null; this.trip = null; this.activity = 'home'; this.until = 0;
      this.restored = saved ? 'browser' : 'fresh';
      this.migratedGapH = gapH;
    }
    // needs keep decaying over the restart's second or two (tick() clamps a step to 1 game h)
    this.lastT = restoredLastT != null && restoredLastT <= this.gameTime(nowMs) ? restoredLastT : this.gameTime(nowMs);
    if (!this.weather) this.weather = { state: 'clear', nextT: this.lastT + 3 + hash01('w0', Math.floor(this.lastT)) * 4 };
    if (this.state === 'idle' || !this.goal) this._placeByHabit();
  }

  // ------------------------------------------------------------------ town index
  _index(town) {
    this.places = Array.isArray(town.places) ? town.places.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.z)) : [];
    this.byKind = {};
    for (const p of this.places) (this.byKind[p.kind] ||= []).push(p);
    this.placeById = new Map(this.places.map((p) => [p.id, p]));
    this.buildings = (town.buildings || []).filter((b) => b?.name && Number.isFinite(b.x));
    this.stops = (town.tramStops || []).filter((s) => Number.isFinite(s.x));
    this.npcs = (town.npcs || []).filter((n) => n && n.id != null);
    this.npcById = new Map(this.npcs.map((n) => [n.id, n]));
  }
  nearestOf(kind, from = this.pos, n = 1) {
    return [...(this.byKind[kind] || [])].sort((p, q) => dist(p, from) - dist(q, from)).slice(0, n);
  }

  // ------------------------------------------------------------------ clock
  gameTime(ms = this.now()) { return this.epoch.game + (ms - this.epoch.ms) / 1000 / SECONDS_PER_HOUR; }
  get t() { return this.gameTime(); }
  _parts(t) { const day = Math.floor(t / 24) + 1, hour = t - (day - 1) * 24; return { day, hour, dow: day % 7 }; }

  clock() {
    const t = this.gameTime(), { day, hour: h, dow } = this._parts(t);
    const daylight = h < 5 || h >= 21 ? 'night' : h < 11 ? 'morning' : h < 14 ? 'noon' : h < 18 ? 'afternoon' : 'evening';
    return { gameTime: t, day, dow, dayName: DAY_NAMES[dow], hour: h, timeStr: hhmm(h), weather: this.weather.state, daylight };
  }
  /** 'Tue 07:40' for log lines. */
  stamp() { const c = this.clock(); return `${DAY_SHORT[c.dow]} ${c.timeStr}`; }

  // ------------------------------------------------------------------ the mind
  attachMind(mind) {
    this.mind = mind;
    const p = mind?.profile?.();
    if (p?.name) this.name = p.name;
    if (!this.model) {
      const set = CHARACTER_MODELS.filter((m) => m !== 'character-worker' && (p?.gender === 'male' ? m.includes('-male-') : p?.gender === 'female' ? m.includes('-female-') : true));
      this.model = set[hashStr(this.name || 'r') % set.length] || 'character-female-c';
    }
    // hand over from habit: whatever routine they were placed in ends now, so their own choices take over.
    // Not after a hosted restore: that activity was already his own mind's choice, and the life simply goes on.
    if (this.restored !== 'hosted' && (this.state === 'activity' || this.state === 'indoors') && !this.chat) this.until = Math.min(this.until, this.gameTime() + 0.02);
    // what happened while the mind was waking (a wage, a fare, an arrival) reaches it now, in order
    const q = this._queue; this._queue = [];
    if (this.ready) for (const ev of q) { try { this.mind.onEvent(ev); } catch (e) { this._warn('onEvent', e); } }
    // a conversation cut by a restart (saved mid-chat: a crash, or a server without shutdown()): the mind lost its
    // half of it, so it ends here, naturally, and is logged; the partner stays put a moment as after any chat
    if (this.chat) this.endChat('done');
  }
  get ready() { return !!this.mind?.ready; }
  emit(ev) {
    try { this.onEventHook?.(ev); } catch { /* ignore */ }
    if (!this.ready) { if (this._queue && this._queue.length < 200) this._queue.push(ev); return; }
    try { this.mind.onEvent(ev); } catch (e) { this._warn('onEvent', e); }
  }

  /** Before a planned stop (SIGTERM): close what can't survive a restart, so the log reads naturally. Idempotent. */
  shutdown() {
    if (this.chat) this.endChat('done');
  }

  /** A hosted save waking up: keep doing exactly what he was doing until his mind is back (≤ MIND_WAIT_MS). */
  _awaitingMind() { return this.restored === 'hosted' && !this.mind && this.now() - this.bootMs < MIND_WAIT_MS; }

  // ------------------------------------------------------------------ per tick (10 Hz from the server)
  tick(dt) {
    const t = this.gameTime();
    const dh = clamp(t - this.lastT, 0, 1); this.lastT = t;
    this._weather(t);
    this._decay(dh);
    if (this.state === 'walking' || this.state === 'riding') this._travelTick(t);
    if (this.state === 'activity' || this.state === 'indoors') {
      this._satisfy(this.activity, dh);
      if (this.chat) this._satisfy('chat', dh);
      if (t >= this.until && !this.chat && !this._awaitingMind()) this.nextActivity();
    } else if (this.state === 'idle' && !this._awaitingMind()) this.nextActivity();
    this._residentTick(dt, dh, t);
  }

  _weather(t) {
    let guard = 0;
    while (t >= this.weather.nextT && guard++ < 400) {
      const s = weatherStep(this.weather.state, Math.round(this.weather.nextT * 1000));
      this.weather = { state: s.state, nextT: this.weather.nextT + s.gap };
    }
  }

  _decay(dh) {
    const p = this.personality, n = this.needs;
    n.hunger = Math.min(1, n.hunger + dh * 0.09 * p.hunger);
    n.energy = Math.max(0, n.energy - dh * 0.045 * p.energy);
    n.social = Math.min(1, n.social + dh * 0.07 * p.social);
    n.fun = Math.min(1, n.fun + dh * 0.06);
  }
  _satisfy(kind, dh) {
    const n = this.needs;
    if (kind === 'eat' || kind === 'yatai' || kind === 'kiosk') n.hunger = Math.max(0, n.hunger - dh * 1.6);
    if (kind === 'sleep') n.energy = Math.min(1, n.energy + dh * 0.14);
    if (kind === 'bench' || kind === 'beachchair' || kind === 'sunbathe') n.energy = Math.min(1, n.energy + dh * 0.3);
    if (kind === 'cafe' || kind === 'square' || kind === 'chat' || kind === 'break') n.social = Math.max(0, n.social - dh * 1.2);
    if (['park', 'shrine', 'garden', 'river', 'shop', 'sunbathe', 'swim', 'beachball', 'sandcastle', 'beachwalk', 'beachchair'].includes(kind)) n.fun = Math.max(0, n.fun - dh * 1.1);
  }

  _residentTick(dt, dh, t) {
    const c = this._parts(t), sh = this.job.shift;
    const workday = !this.job.daysOff.includes(c.dow), onShift = workday && c.hour >= sh[0] - 0.5 && c.hour <= sh[1] + 0.25;
    if (onShift && this.goal?.kind === 'work' && this.state === 'activity') {
      this.workAcc += dh;
      if (this.workAcc >= 0.5) {
        const h = this.workAcc, amt = Math.round(h * this.job.wagePerHour); this.workAcc = 0; this.shiftEarned += amt;
        this.emit({ type: 'earned', amount: amt, hours: h, text: `earned ¥${amt} for ${h.toFixed(1)} h at ${this.job.place}` });
      }
    }
    if (this.bubbles.length > MAX_BUBBLES) this.bubbles.splice(0, this.bubbles.length - MAX_BUBBLES);
    for (const [id, until] of this.holds) if (t > until) this.holds.delete(id);
    if (this.chat) {
      if (t > this.chat.until) this.endChat('timeout');
    } else if (this.ready && (this.talkT -= dt) <= 0) {
      this.talkT = TALK_EVERY * (0.7 + Math.random() * 0.6);
      if (this._stationary() && !['sleep', 'home'].includes(this.goal?.kind)) {
        this.perceive();
        const near = this._free.filter((n) => n.dist < 4);
        if (near.length) {
          try { const id = this.mind.maybeTalk?.(near); if (id != null && !this.chat) this.startChat(id); } catch (e) { this._warn('maybeTalk', e); }
        }
      }
    }
  }

  _stationary() { return this.state === 'activity' || this.state === 'indoors' || (this.state === 'walking' && this._leg()?.mode === 'wait'); }

  // ------------------------------------------------------------------ the next-action loop (AgentManager + Body)
  nextActivity() {
    const cur = this.goal;
    if (cur && this.state !== 'idle' && cur.kind !== 'think') {
      this.emit({ type: 'activityEnd', kind: this.activity || cur.kind, place: this.placeName(cur), text: `finished: ${ACTIVITY_LABEL[this.activity] || ACTIVITY_LABEL[cur.kind] || cur.kind}`, earned: cur.kind === 'work' ? this.shiftEarned : undefined });
      if (cur.kind === 'work') this.shiftEarned = 0;
    }
    const g = this._choose();
    const wasIn = this.state === 'indoors', willIn = this._isIndoors(g);
    if (cur && this.state !== 'idle' && g.placeId === cur.placeId && g.kind === cur.kind && wasIn === willIn) { this.until = this.gameTime() + (g.duration ?? 0.5); this.goal = { ...cur, ...g, paid: cur.paid || g.paid }; return; }
    if (cur && wasIn && willIn && g.placeId === cur.placeId) { this.beginActivity(g); return; }
    this.travel(g);
  }

  _choose() {
    if (this.ready) { const g = this._goal(); if (g) return g; }
    const hg = this._habitGoal(); hg.duration = Math.min(hg.duration ?? 0.5, 0.75); return hg;
  }

  /** The Mind's choice, a short pause while it thinks, or null (habit). */
  _goal() {
    let act = this.forced; this.forced = null;
    if (!act) { try { act = this.mind.nextAction(); } catch (e) { this._warn('nextAction', e); act = null; } }
    if (act) { const g = this.goalFor(act); if (g) { this.pauses = 0; return g; } }
    if (++this.pauses > PAUSES_BEFORE_HABIT) { this.pauses = 0; this.emit({ type: 'habit', text: 'fell back on routine' }); return null; }
    const cur = this.goal, h = this.clock().hour;
    if (cur && cur.kind !== 'think' && (this.state === 'activity' || this.state === 'indoors') && !(cur.kind === 'work' && h >= this.job.shift[1])) return { ...cur, duration: PAUSE_H, paid: true };
    return { kind: 'think', placeId: 'think', pos: xz(this.pos), duration: PAUSE_H, name: null };
  }

  /** A plain rule: sleep at night, work in the shift on workdays, eat when hungry, else a public place. */
  _habitGoal() {
    const c = this.clock(), h = c.hour, sh = this.job.shift, workday = !this.job.daysOff.includes(c.dow);
    if (h >= 23 || h < 6.2) return this.goalFor({ id: 'sleep', hours: 0 });
    if (workday && h >= sh[0] - 0.4 && h < sh[1]) return this.goalFor({ id: 'work', hours: sh[1] - h });
    if (this.needs.hunger > 0.6 && h >= 10.5 && h < 22.5) { const g = this.goalFor({ id: 'eat', hours: 0.7 }) || this.goalFor({ id: 'yatai', hours: 0.5 }); if (g) return g; }
    if (h >= 21) return this.goalFor({ id: 'home', hours: 1 });
    const pub = this.weather.state === 'rain' ? ['home'] : ['square', 'park', 'bench', 'river'];
    for (const k of pub) { const g = this.goalFor({ id: k, hours: 0.75 }); if (g) return g; }
    return this.goalFor({ id: 'home', hours: 1 });
  }

  /** Where the resident is at boot without a hosted save: in their routine, already there. */
  _placeByHabit() {
    const g = this._habitGoal(); g.paid = true;
    this.pos = xz(g.pos); this.trip = null;
    const t = r3(this.gameTime()); this.lastTrip = { from: { ...this.pos }, departT: t, arriveT: t };
    this._begin(g, false);
  }

  _isIndoors(g) { return !!g && (INDOOR_KINDS.has(g.kind) || (!!g.indoors && g.kind !== 'work')); }

  /** Begin `g`; `at` (game h, ≤ now) is when it really began: an arrival noticed late (a restart) loses no time. */
  beginActivity(g, at = null) { this._begin(g, true, at); }
  _begin(g, events, at = null) {
    const now = this.gameTime(), t = Number.isFinite(at) ? Math.min(now, at) : now, sh = this.job.shift, h = this._parts(t).hour;
    this.goal = g; this.trip = null;
    this.activity = g.kind === 'beach' ? (g.beachKind || 'sunbathe') : g.kind;
    this.until = t + (g.duration ?? 0.5);
    if (g.kind === 'work') { const left = h <= sh[1] && h >= sh[0] - 1 ? sh[1] - h : 0; this.until = Math.min(this.until, t + left); }
    this.state = this._isIndoors(g) ? 'indoors' : 'activity';
    if (!events || g.kind === 'think') return;
    if (PAID.has(g.kind) && !g.paid) {
      g.paid = true;
      const cost = g.cost ?? priceOf(g.kind, g.name);
      if (cost) this.emit({ type: 'paid', amount: cost, kind: g.kind, place: this.placeName(g), text: `paid ¥${cost} at ${this.placeName(g)}` });
    }
    this.emit({ type: 'activityStart', kind: this.activity, id: g.optionId || null, place: this.placeName(g), cost: g.cost || 0, text: `${ACTIVITY_LABEL[this.activity] || this.activity} — ${this.placeName(g)}` });
    if (g.read) { const info = this.readBuilding(g.read); if (info) this.emit({ type: 'read', project: info, text: `looked around ${info.name} (${info.district})` }); }
  }

  // ------------------------------------------------------------------ travel
  /** Does he own a scooter? (mind.possessions(): [{ id: 'scooter', since, note }]; older minds have none) */
  hasScooter() {
    try { const p = this.mind?.possessions?.(); return Array.isArray(p) && p.some((x) => x && (x.id === 'scooter' || /scooter/i.test(String(x.id || '')))); }
    catch { return false; }
  }

  /** The tram lines from town.json: stops in line order, cumulative ride minutes, loop or shuttle. */
  _lines() {
    if (this._lineCache) return this._lineCache;
    const T = TRAVEL, out = new Map();
    for (const line of new Set(this.stops.map((s) => s.line))) {
      const ss = this.stops.filter((s) => s.line === line);
      const loop = T.LOOP_LINES.includes(line) && ss.length > 2;
      // segment lengths: tram tracks follow the streets (Manhattan between consecutive stops)
      const seg = ss.map((s, i) => { const n = ss[(i + 1) % ss.length]; return Math.abs(n.x - s.x) + Math.abs(n.z - s.z); });
      const segMin = seg.map((m) => (m * T.TOWN_SCALE) / T.TRAM_MPM + T.TRAM_DWELL);
      const cum = [0]; for (let i = 1; i < ss.length; i++) cum.push(cum[i - 1] + segMin[i - 1]);
      out.set(line, { line, stops: ss, loop, segMin, cum, total: cum[ss.length - 1] + (loop ? segMin[ss.length - 1] : 0), headway: T.HEADWAY[line] ?? T.HEADWAY_DEFAULT });
    }
    return (this._lineCache = out);
  }

  /** Ride minutes from stop index i to j on line L (one way round a loop; either way on a shuttle) + direction. */
  _ride(L, i, j) {
    if (L.loop) { let m = 0, n = 0; for (let k = i; k !== j; k = (k + 1) % L.stops.length) { m += L.segMin[k]; n++; } return { min: m - TRAVEL.TRAM_DWELL, dir: 1, stops: n }; }
    const dir = j > i ? 1 : -1;
    return { min: Math.abs(L.cum[j] - L.cum[i]) - TRAVEL.TRAM_DWELL, dir, stops: Math.abs(j - i) };
  }

  /** Game minutes from `atMin` (absolute game minutes) to the next departure from stop i of line L going `dir`. */
  _waitAt(L, i, dir, atMin) {
    const H = L.headway, phase0 = hash01('tram', L.line, dir) * H;
    // a tram leaving the line's first stop at phase0 + kH is at stop i that many ride minutes later
    const off = dir > 0 || L.loop ? L.cum[i] : L.cum[L.stops.length - 1] - L.cum[i];
    const phase = (((phase0 + off) % H) + H) % H;
    const k = Math.ceil((atMin - phase) / H - 1e-9);
    return Math.max(0, phase + k * H - atMin);
  }

  /**
   * Plan a trip from `from` to `to` leaving at game time t (hours). Pure: no state changes.
   * → { mode: 'walk'|'tram'|'scooter', minutes, legs: [{ mode, from, to, min, ...extra }] }
   */
  planTrip(from, to, t = this.gameTime(), opt = {}) {
    const T = TRAVEL, d = dist(from, to);
    if (d < T.NEAR_M) return { mode: 'walk', minutes: 0, legs: [] };
    const walk = { mode: 'walk', minutes: T.DOOR_MIN + walkMinutes(d), legs: [{ mode: 'walk', from, to, min: T.DOOR_MIN + walkMinutes(d) }] };
    const cands = [walk];
    // the tram: the nearest stop of each line at both ends, the real wait for the next departure
    let tram = null;
    if (this.stops.length) {
      for (const L of this._lines().values()) {
        const idx = (p) => L.stops.reduce((b, s, i) => (dist(s, p) < dist(L.stops[b], p) ? i : b), 0);
        const i = idx(from), j = idx(to), a = L.stops[i], b = L.stops[j];
        if (i === j || a.name === b.name) continue; // the same stop at both ends: no tram
        const wA = T.DOOR_MIN / 2 + walkMinutes(dist(from, a)), wB = walkMinutes(dist(b, to)) + T.DOOR_MIN / 2;
        const r = this._ride(L, i, j);
        const wait = opt.expectedWait ? L.headway / 2 : this._waitAt(L, i, r.dir, t * 60 + wA);
        const total = wA + wait + r.min + wB;
        if (!tram || total < tram.minutes) {
          tram = { mode: 'tram', minutes: total, legs: [
            { mode: 'walk', from, to: xz(a), min: wA },
            { mode: 'wait', from: xz(a), to: xz(a), min: wait, at: a.name },
            { mode: 'ride', from: xz(a), to: xz(b), min: r.min, line: `tram ${L.line}`, fromStop: a.name, toStop: b.name, cost: TRAM_FARE },
            { mode: 'walk', from: xz(b), to, min: wB },
          ] };
        }
      }
    }
    if (tram && tram.minutes <= walk.minutes - T.TRAM_SAVE_MIN && tram.minutes <= walk.minutes * (1 - T.TRAM_SAVE_FRAC)) cands.push(tram);
    // his scooter: parked a few steps from the door, not in the rain
    const scooter = opt.scooter ?? this.hasScooter(), rain = (opt.weather ?? this.weather?.state) === 'rain';
    if (scooter && !rain && d >= T.SCOOTER_MIN_M) {
      const k = Math.min(0.45, T.SCOOTER_PARK_M / d), p1 = xz(lerp(from, to, k)), p2 = xz(lerp(from, to, 1 - k));
      const ride = T.SCOOTER_PREP + (dist(p1, p2) * T.TOWN_SCALE * T.ROUTE) / T.SCOOTER_MPM;
      cands.push({ mode: 'scooter', minutes: T.SCOOTER_PARK * 2 + ride, legs: [
        { mode: 'walk', from, to: p1, min: T.SCOOTER_PARK },
        { mode: 'scooter', from: p1, to: p2, min: ride, vehicle: 'scooter' },
        { mode: 'walk', from: p2, to, min: T.SCOOTER_PARK },
      ] });
    }
    const best = cands.reduce((p, q) => (q.minutes < p.minutes ? q : p));
    // door-to-door caps: never under a minute, never over MAX_TRIP (every leg shrinks pro rata)
    const total = clamp(best.minutes, T.MIN_TRIP, T.MAX_TRIP), f = best.minutes > 0 ? total / best.minutes : 1;
    return { mode: best.mode, minutes: total, legs: best.legs.map((l) => ({ ...l, min: l.min * f })) };
  }

  /** Start a trip from where they stand to the goal (or begin at once when it's right here). */
  travel(g) {
    const t = this.gameTime(), from = xz(this.pos), to = xz(g.pos || this.pos), d = dist(from, to);
    if (d < TRAVEL.NEAR_M) { this.pos = to; if (g.kind !== 'think') this.lastTrip = { from: to, departT: r3(t), arriveT: r3(t) }; this.beginActivity(g); return; }
    const plan = this.planTrip(from, to, t);
    const legs = [];
    let t0 = t;
    for (const { min, ...l } of plan.legs) {
      const h = min / 60;
      legs.push({ ...l, from: xz(l.from), to: xz(l.to), t0: r3(t0), t1: r3(t0 + h) });
      t0 += h;
    }
    const prev = this.goal;
    this.goal = g;
    this.trip = { from, to, departT: r3(t), arriveT: legs[legs.length - 1].t1, legs, leg: 0, mode: plan.mode,
      fromName: prev && prev.kind !== 'think' ? this.placeName(prev) : districtName(from.x, from.z) };
    this.state = 'walking';
    this._travelTick(t);
  }

  _leg() { return this.trip?.legs?.[this.trip.leg] || null; }

  _travelTick(t) {
    const tr = this.trip; if (!tr) { this.state = 'idle'; return; }
    let guard = 0;
    while (guard++ < 8) {
      const leg = tr.legs[tr.leg];
      if (!leg) break;
      if (leg.mode === 'ride' && !leg.started) {
        leg.started = true;
        this.emit({ type: 'boarded', line: leg.line, from: leg.fromStop, to: leg.toStop, cost: leg.cost, text: `took the tram from ${leg.fromStop} to ${leg.toStop} (¥${leg.cost})` });
      }
      if (leg.mode === 'scooter' && !leg.started) {
        leg.started = true;
        const to = this.placeName(this.goal), minutes = Math.max(1, Math.round((tr.arriveT - tr.departT) * 60));
        this.emit({ type: 'rode', vehicle: 'scooter', from: tr.fromName || districtName(tr.from.x, tr.from.z), to, minutes, text: `rode the scooter to ${to} (${minutes} min door to door)` });
      }
      if (t < leg.t1) break;
      if (leg.mode === 'ride') this.emit({ type: 'alighted', at: leg.toStop, text: `got off the tram at ${leg.toStop}` });
      tr.leg++;
    }
    const leg = tr.legs[tr.leg];
    if (!leg) { // arrived
      this.pos = { ...tr.to };
      this.lastTrip = { from: tr.from, departT: tr.departT, arriveT: tr.arriveT };
      const g = this.goal;
      if (g && g.kind !== 'think') this.emit({ type: 'arrived', place: this.placeName(g), minutes: Math.round((tr.arriveT - tr.departT) * 60), mode: tr.mode || null, text: `arrived at ${this.placeName(g)}` });
      this.beginActivity(g, tr.arriveT);
      return;
    }
    const k = leg.t1 > leg.t0 ? clamp((t - leg.t0) / (leg.t1 - leg.t0), 0, 1) : 1;
    this.pos = lerp(leg.from, leg.to, k);
    this.state = leg.mode === 'ride' || leg.mode === 'scooter' ? 'riding' : 'walking';
  }

  // ------------------------------------------------------------------ Body API (for the Mind)
  self() {
    return {
      name: this.name,
      home: `a small house in ${this.home.district} (north-west of the station)`,
      job: { title: this.job.title, place: this.job.place, placeKind: this.job.placeKind, where: /market|shōtengai/i.test(this.workDistrict) ? 'the shōtengai market street' : this.workDistrict,
        shift: [...this.job.shift], daysOff: [...this.job.daysOff], wagePerHour: this.job.wagePerHour },
      look: this.model,
    };
  }

  placeName(g) {
    if (!g) return 'somewhere';
    if (g.kind === 'sleep' || g.kind === 'home') return 'home';
    if (g.kind === 'work') return this.job.place;
    if (g.kind === 'beach') return 'the beach';
    if (g.name) return g.name;
    const where = g.district || (g.pos ? districtName(g.pos.x, g.pos.z) : '');
    return { square: 'the central square', park: 'Sakura Linear Park', shrine: 'the shrine on the hill', garden: 'the koi garden', river: 'the riverside', bench: `a bench (${where})`, yatai: `a street-food stall (${where})`, think: where }[g.kind] || where || 'somewhere';
  }

  _doing() {
    const leg = this._leg();
    if (this.chat) return `talking with ${this.chat.name}`;
    if (this.state === 'riding' && leg?.mode === 'scooter') return `riding his scooter to ${this.placeName(this.goal)}`;
    if (this.state === 'riding') return `riding the ${leg?.line || 'tram'} to ${leg?.toStop || 'the next stop'}`;
    if (this.state === 'walking' && leg?.mode === 'wait') return `waiting for the tram at ${leg.at || 'the stop'}`;
    if (this.state === 'walking') return `walking to ${this.placeName(this.goal)}`;
    if (this.goal?.kind === 'think') return 'standing still for a moment';
    return `${(ACTIVITY_LABEL[this.activity] || this.activity || 'idle').toLowerCase()} — ${this.placeName(this.goal)}`;
  }

  perceive() {
    const c = this.clock();
    const at = this.state === 'indoors' || (this.state === 'activity' && this.goal?.kind !== 'think');
    const where = at ? `${this.placeName(this.goal)}, ${districtName(this.pos.x, this.pos.z)}` : districtName(this.pos.x, this.pos.z);
    const nearby = this._nearby();
    const sights = [];
    if (c.weather === 'rain') sights.push(this.state === 'indoors' ? 'rain against the windows' : 'rain, umbrellas everywhere');
    const leg = this._leg();
    if (leg?.mode === 'wait' && c.gameTime > leg.t1 - 0.05) sights.push(`a tram arriving at ${leg.at}`);
    if (this.state !== 'indoors') {
      const pb = this.buildings.map((b) => [b, dist(b, this.pos)]).filter(([, d]) => d < 16).sort((p, q) => p[1] - q[1]).slice(0, 2);
      for (const [b] of pb) sights.push(`the ${b.districtName || districtName(b.x, b.z)} building "${b.name}"`);
    }
    if (c.hour > 17.6 && c.hour < 18.8 && c.weather !== 'rain') sights.push('the sky turning gold');
    this._free = nearby.filter((n) => n.free).map(({ free, ...n }) => n);
    return { where, doing: this._doing(), state: this.state === 'walking' && leg?.mode === 'wait' ? 'waiting' : this.state, busy: this.busy(), needs: { ...this.needs }, nearby: nearby.map(({ free, ...n }) => n), sights: sights.slice(0, 5) };
  }

  busy() { return this.state === 'walking' || this.state === 'riding' || !!this.chat || this.gameTime() < this.until - 1e-3; }

  /** Travel estimate in game minutes: the very plan travel() would make if he left now (walk, tram or scooter). */
  minutesTo(pos) { return Math.max(1, Math.round(this.planTrip(xz(this.pos), xz(pos), this.gameTime()).minutes)); }

  options() {
    const c = this.clock(), out = [];
    const add = (id, label, pos, extra = {}) => out.push({ id, label, minutes: pos ? this.minutesTo(pos) : 0, cost: 0, ...extra });
    const sh = this.job.shift, off = this.job.daysOff.includes(c.dow), place = this.job.place;
    const workLabel = off ? `Go to ${place} (it's your day off)` : c.hour < sh[1] ? `Go to work at ${place} (shift ${hhmm(sh[0])}–${hhmm(sh[1])})` : `Go to ${place} (your shift is over)`;
    add('work', workLabel, this.workPos, { kind: 'work' });
    add('home', 'Go home and potter about', this.home, { kind: 'home' });
    add('sleep', 'Go home and sleep', this.home, { kind: 'sleep' });
    add('stay', 'Carry on with what you are doing', null, { kind: 'stay' });
    const open = c.hour >= 9.5 && c.hour < 20.5, foodOpen = c.hour >= 10.5 && c.hour < 22.5;
    if (foodOpen) for (const p of this.nearestOf('eat', this.pos, 3)) add(`eat:${p.name}`, `Eat at ${p.name}`, p, { kind: 'eat', cost: p.cost ?? priceOf('eat', p.name) });
    if (c.hour >= 7 && c.hour < 20) for (const p of this.nearestOf('cafe', this.pos, 2)) add(`cafe:${p.name}`, p.name === place ? `Sit down as a customer at ${p.name}` : `Coffee at ${p.name}`, p, { kind: 'cafe', cost: p.cost ?? priceOf('cafe', p.name) });
    if (open) for (const p of this.nearestOf('shop', this.pos, 3)) add(`shop:${p.name}`, `Browse ${p.name}`, p, { kind: 'shop', cost: p.cost ?? priceOf('shop', p.name) });
    if (c.hour >= 10 && c.hour < 23) { const y = this.nearestOf('yatai')[0]; if (y) add('yatai', 'Street food at a yatai stall', y, { kind: 'yatai', cost: 450 }); }
    for (const k of ['bench', 'square', 'park', 'shrine', 'garden', 'river']) {
      const p = this.nearestOf(k)[0]; if (!p) continue;
      const lbl = { bench: 'Sit on a bench nearby', square: 'Hang out in the central square', park: 'Walk in Sakura Linear Park', shrine: 'Visit the shrine on the hill', garden: 'Watch the koi in the garden', river: 'Sit by the river' }[k];
      add(k, lbl, p, { kind: k });
    }
    if (this.byKind.beach?.length && beachAppeal(c.hour, c.dow, c.weather) > 0.05) add('beach', 'Go to the beach', this.nearestOf('beach')[0], { kind: 'beach' });
    // the town's buildings: two close by, two further afield (rotating every game hour)
    const close = [...this.buildings].sort((p, q) => dist(p, this.pos) - dist(q, this.pos)).slice(0, 2);
    const seed = Math.floor(c.gameTime), far = this.buildings.filter((p) => !close.includes(p));
    for (let k = 0; k < 2 && far.length; k++) { const b = far[hashStr(seed + ':' + k) % far.length]; if (!close.includes(b)) close.push(b); }
    for (const b of close) add(`visit:${b.name}`, `Look around "${b.name}" (${b.districtName || districtName(b.x, b.z)})`, b, { kind: 'visit' });
    return out;
  }

  townPlaces() {
    return [...(this.byKind.eat || []).map((p) => `eat:${p.name}`), ...(this.byKind.cafe || []).map((p) => `cafe:${p.name}`), ...(this.byKind.shop || []).map((p) => `shop:${p.name}`)].filter((id) => !/:(undefined|null)$/.test(id));
  }

  /** Turn a Mind choice into a goal. Returns null for an unknown/unavailable option. */
  goalFor(act) {
    const id = String(act?.id ?? act?.choice ?? ''); if (!id) return null;
    const c = this.clock(), sh = this.job.shift;
    const hours = Math.max(0.15, Math.min(10, +act.hours || 1));
    const [verb, ...rest] = id.split(':'), name = rest.join(':');
    const tag = (g) => (g ? Object.assign(g, { optionId: id, note: act.note || '' }) : null);
    const at = (p, kind, duration, extra = {}) => ({ kind, placeId: p.id, name: p.name || null, district: p.district || null, pos: xz(p), indoors: !!p.indoors, duration, ...extra });
    switch (verb) {
      case 'work': {
        const left = c.hour < sh[1] ? sh[1] - Math.max(c.hour, sh[0]) : hours;
        return tag({ kind: 'work', placeId: 'work', name: this.job.place, pos: xz(this.workPos), indoors: false, duration: Math.max(0.3, Math.min(hours, left || hours)) });
      }
      case 'home': return tag({ kind: 'home', placeId: 'home', name: null, pos: xz(this.home), indoors: true, duration: hours });
      case 'sleep': {
        const wake = act.wakeAt ?? 6.2, until = c.hour < wake ? wake - c.hour : 24 - c.hour + wake;
        return tag({ kind: 'sleep', placeId: 'home', name: null, pos: xz(this.home), indoors: true, duration: Math.min(hours > 1 ? hours : until, 12) });
      }
      case 'stay': {
        const cur = this.goal; if (!cur || cur.kind === 'think' || this.state === 'walking' || this.state === 'riding') return null;
        const dur = cur.kind === 'work' ? Math.min(hours, sh[1] - c.hour) : hours; if (dur < 0.1) return null; // no unpaid overtime
        return Object.assign(tag({ ...cur, duration: dur, paid: true }), { optionId: cur.optionId || cur.placeId });
      }
      case 'eat': case 'cafe': case 'shop': {
        const arr = this.byKind[verb] || [];
        const p = name ? arr.find((q) => q.name === name) : this.nearestOf(verb)[0]; if (!p) return null;
        return tag(at(p, verb, Math.min(hours, verb === 'shop' ? 1 : 2), { cost: p.cost ?? priceOf(verb, p.name) }));
      }
      case 'yatai': { const p = this.nearestOf('yatai')[0]; if (!p) return null; return tag(at(p, 'yatai', Math.min(hours, 0.8), { cost: 450 })); }
      case 'bench': case 'square': case 'park': case 'shrine': case 'garden': case 'river': {
        const p = this.nearestOf(verb)[0]; if (!p) return null; return tag(at(p, verb, hours));
      }
      case 'beach': {
        const p = this.nearestOf('beach')[0]; if (!p) return null;
        return tag(at(p, 'beach', Math.min(hours, 3), { beachKind: BEACH_KINDS[hashStr(`${p.id}:${Math.floor(c.gameTime)}`) % BEACH_KINDS.length] }));
      }
      case 'visit': {
        const b = this.buildings.find((q) => q.name === name); if (!b) return null;
        return tag({ kind: 'stroll', placeId: `visit:${b.name}`, name: b.name, district: b.districtName || null, pos: xz(b), indoors: false, duration: Math.min(hours, 1), read: b.name });
      }
      default: return null;
    }
  }

  /** Start doing something now (interrupting what's under way where that's possible). */
  act(action) {
    const leg = this._leg();
    // mid-journey (riding, or walking to a tram stop) the trip has to finish first
    if (this.state === 'riding' && leg?.mode !== 'scooter') return false; // (on the scooter he can just turn off)
    if (this.state === 'walking' && leg && leg.mode === 'walk' && this.trip.leg < this.trip.legs.length - 1) return false;
    if (!this.goalFor(action)) return false; // validate (rebuilt in _goal())
    this.forced = action;
    if (this.chat) this.endChat('left');
    if (this.state === 'activity' || this.state === 'indoors') this.until = this.gameTime();
    else if (this.state === 'walking' || this.state === 'riding') { this.trip = null; this.travel(this._goal() || this.goal); }
    else this.state = 'idle';
    return true;
  }

  readBuilding(projectName) {
    const b = this.buildings.find((q) => q.name === projectName); if (!b) return null;
    return { name: b.name, district: b.districtName || districtName(b.x, b.z), description: b.description || null, language: b.language || null, topics: b.topics || [], created: b.created || null, website: b.website || null };
  }

  npc(id) {
    const n = this.npcById.get(id) ?? this.npcById.get(+id); if (!n) return null;
    const s = this.npcAt(n);
    return { id: n.id, name: n.name, occupation: n.occupation?.label || 'Resident', personality: n.personality?.label || '', doing: s.doing, home: n.home?.district || districtName(n.home?.x ?? 0, n.home?.z ?? 0),
      coworker: this._coworker(n), workplace: n.work?.name || null };
  }

  startChat(npcId) {
    const n = this.npcById.get(npcId) ?? this.npcById.get(+npcId);
    if (this.chat) return !!n && this.chat.id === n.id;
    if (!n || !this._stationary()) return false;
    this.perceive();
    const p = this._free.find((x) => x.id === n.id);
    if (!p || p.dist > 5) return false;
    const t = this.gameTime();
    this.chat = { id: n.id, name: n.name, until: t + CHAT_MAX_H, startT: t };
    this.holds.set(n.id, t + CHAT_MAX_H + 1);
    this._pin = { id: n.id, key: this._placeKey(), pos: xz(this.pos), placeName: this.placeName(this.goal) };
    this.emit({ type: 'chatStart', with: n.id, name: n.name, text: `started talking with ${n.name}` });
    return true;
  }

  say(who, text, seconds = 4) {
    if (!text) return false;
    const me = who === 'me';
    if (!me && this.chat?.id !== who && this.chat?.id !== +who) return false; // a townsperson only speaks inside the current conversation
    const line = String(text).replace(/\s+/g, ' ').trim().slice(0, 120); if (!line) return false;
    const id = me ? 'me' : this.chat.id;
    this.bubbles.push({ who: id, name: me ? this.name : this.chat.name, text: line, t: r3(this.gameTime()), untilMs: this.now() + Math.max(2.5, Math.min(9, +seconds || 4)) * 1000 });
    if (this.bubbles.length > MAX_BUBBLES) this.bubbles.splice(0, this.bubbles.length - MAX_BUBBLES);
    try { this.onEventHook?.({ type: 'said', who: id, name: me ? this.name : this.chat.name, text: line }); } catch { /* ignore */ }
    return true;
  }

  endChat(reason = 'done') {
    const c = this.chat; if (!c) return;
    this.chat = null;
    this.holds.set(c.id, this.gameTime() + 0.05);
    this.talkT = TALK_EVERY;
    this.emit({ type: 'chatEnd', with: c.id, name: c.name, reason, text: `stopped talking with ${c.name}` });
  }

  teleport(place) {
    const g = this.goalFor({ id: place === 'work' ? 'work' : place, hours: 1 }) || this.goalFor({ id: 'home', hours: 1 });
    if (!g) return false;
    if (this.chat) this.endChat('left');
    this.trip = null; this.pos = xz(g.pos); g.paid = true;
    const t = r3(this.gameTime()); this.lastTrip = { from: { ...this.pos }, departT: t, arriveT: t };
    this.beginActivity(g);
    return true;
  }

  setNeeds(n) { for (const k of ['hunger', 'energy', 'social', 'fun']) if (Number.isFinite(n?.[k])) this.needs[k] = clamp(n[k], 0, 1); }

  // ------------------------------------------------------------------ the town crowd (deterministic schedules)
  _coworker(n) { return !!this.job.place && !!n.work?.name && n.work.name === this.job.place; }

  /** What a citizen's routine says at game time t: { key, kind, name, pos, indoors }. */
  _slot(n, t) {
    const { hour: h, dow } = this._parts(t), occ = n.occupation || {};
    const home = { key: `home:${n.id}`, kind: 'sleep', name: null, pos: n.home || { x: 0, z: 0 }, indoors: true };
    if (inRange(h, n.sleepAt ?? 23, n.wakeAt ?? 6.5)) return home;
    const dayOff = WEEKEND_OFF.has(occ.work) && (dow === 0 || (dow === 6 && n.id % 2 === 0));
    if (n.work && Array.isArray(occ.shift) && !dayOff && inRange(h, occ.shift[0], occ.shift[1])) {
      const key = n.work.name ? `name:${n.work.name}` : `work:${Math.round(n.work.x)},${Math.round(n.work.z)}`;
      return { key, kind: 'work', name: n.work.name || null, pos: { x: n.work.x, z: n.work.z }, indoors: false };
    }
    if (inRange(h, n.homeBy ?? 21, n.sleepAt ?? 23)) return { ...home, kind: 'home' };
    // leisure: a place picked by hash(id, game hour), weighted by the personality's preferences
    const seg = Math.floor(t), rain = this.weather.state === 'rain';
    const lunch = Number.isFinite(n.lunchAt) && h >= n.lunchAt && h < n.lunchAt + 0.7;
    const openK = (k) => (this.byKind[k]?.length) && !(rain && OUTDOOR.has(k)) && (k !== 'eat' || (h >= 10.5 && h < 22.5)) && (k !== 'cafe' || (h >= 7 && h < 20)) && (k !== 'shop' || (h >= 9.5 && h < 20.5)) && (k !== 'yatai' || (h >= 10 && h < 23)) && (k !== 'beach' || beachAppeal(h, dow, this.weather.state) > 0.3);
    let kind = null;
    if (lunch && openK('eat')) kind = 'eat';
    if (!kind) {
      const pool = [];
      for (const p of n.personality?.prefers || []) { const k = PREFER_KIND[p]; if (k && openK(k)) pool.push(k, k, k); }
      for (const k of LEISURE) if (openK(k)) pool.push(k);
      if (!pool.length) return { ...home, kind: 'home' };
      kind = pool[hashStr(`${n.id}:${seg}:k`) % pool.length];
    }
    const arr = this.byKind[kind];
    const p = arr[hashStr(`${n.id}:${seg}:p`) % arr.length];
    return { key: p.name ? `name:${p.name}` : p.id, kind, name: p.name || null, pos: { x: p.x, z: p.z }, indoors: !!p.indoors, placeId: p.id };
  }

  /** Where a citizen is right now, and whether they're on the way there. */
  npcAt(n, t = this.gameTime()) {
    if (this._pin && (this.chat?.id === n.id || (this.holds.has(n.id) && this._pin.id === n.id))) {
      return { key: this._pin.key, kind: 'chat', name: this._pin.placeName, pos: this._pin.pos, travelling: false, doing: `${ACTIVITY_LABEL.chat} with ${this.name.split(' ')[0]}`, free: false };
    }
    const cur = this._slot(n, t);
    // when did this slot begin? (step back in 3-minute steps, at most 2 h)
    let start = t - 2, prev = null;
    for (let k = 1; k <= 40; k++) { const s = this._slot(n, t - k * 0.05); if (s.key !== cur.key) { start = t - (k - 0.5) * 0.05; prev = s; break; } }
    let travelling = false, pos = cur.pos;
    if (prev) {
      const th = tripHours(dist(prev.pos, cur.pos)); // on foot, door to door (1–25 game min)
      if (t < start + th) { travelling = true; pos = lerp(prev.pos, cur.pos, clamp((t - start) / th, 0, 1)); }
    }
    const label = ACTIVITY_LABEL[cur.kind === 'sleep' ? 'sleep' : cur.kind] || cur.kind;
    const where = cur.name ? ` · ${cur.name}` : '';
    const doing = travelling ? `Heading to ${label.toLowerCase()}${where}` : `${label}${where}`;
    return { ...cur, pos, travelling, doing, free: !travelling && cur.kind !== 'sleep' && cur.kind !== 'home' };
  }

  /** The resident's location key (matches _slot keys) or null when travelling / at home. */
  _placeKey() {
    const g = this.goal;
    if (!g || this.state === 'walking' || this.state === 'riding' || g.kind === 'home' || g.kind === 'sleep') return null;
    if (g.kind === 'work') return `name:${this.job.place}`;
    if (g.kind === 'think') return null;
    return g.name ? `name:${g.name}` : g.placeId;
  }

  _nearby() {
    const t = this.gameTime(), q = Math.floor(t * 400); // recomputed every 0.0025 game h (≈ 4.5 real s), or on a move
    const key = `${q}|${this._placeKey()}|${Math.round(this.pos.x)},${Math.round(this.pos.z)}|${this.chat?.id ?? ''}`;
    if (this._crowd.key === key) return this._crowd.list.map((p) => ({ ...p, known: !!this.mind?.knows?.(p.id) }));
    const out = [], mine = this._placeKey(), atHome = ['home', 'sleep'].includes(this.goal?.kind) && this.state === 'indoors';
    if (!atHome && this.state !== 'riding') {
      for (const n of this.npcs) {
        const s = this.npcAt(n, t);
        if (s.travelling) continue;
        const same = mine && s.key === mine;
        let d;
        if (same) d = 1.2 + (hashStr(`${n.id}:${mine}`) % 30) / 10;
        else if (this.state !== 'indoors' && !s.indoors) { d = dist(s.pos, this.pos); if (d > NEAR_M) continue; }
        else continue;
        if (s.kind === 'sleep' || s.kind === 'home') continue;
        out.push({ id: n.id, name: n.name, occupation: n.occupation?.label || 'Resident', doing: s.doing, dist: +d.toFixed(1), coworker: this._coworker(n), free: s.free });
      }
      out.sort((p, q2) => p.dist - q2.dist); out.length = Math.min(out.length, MAX_NEARBY);
    }
    this._crowd = { key, list: out };
    return out.map((p) => ({ ...p, known: !!this.mind?.knows?.(p.id) }));
  }

  // ------------------------------------------------------------------ presence (TOWN_FORMAT.md) + persistence
  presence() {
    const t = this.gameTime(), nowMs = this.now(), g = this.goal || {}, tr = this.trip;
    const kind = this.state === 'walking' || this.state === 'riding' ? g.kind : g.kind === 'visit' ? 'stroll' : g.kind;
    const here = xz(this.pos);
    const resident = {
      name: this.name, model: this.model, size: 1,
      state: this.state === 'idle' ? 'activity' : this.state,
      kind: kind || 'think', activity: this.activity,
      place: this.placeName(g), placeId: g.kind === 'think' || !g.kind ? null : g.optionId === 'sleep' ? 'home' : g.optionId || g.placeId || null,
      spot: g.placeId && this.placeById.has(g.placeId) ? g.placeId : null,   // the town.json place id (bench#3, eat:Ramen Hoshi…)
      from: tr ? tr.from : this.lastTrip?.from || here, to: tr ? tr.to : here,
      departT: tr ? tr.departT : this.lastTrip?.departT ?? r3(t), arriveT: tr ? tr.arriveT : this.lastTrip?.arriveT ?? r3(t),
      untilT: r3(tr ? tr.arriveT + (g.duration ?? 0.5) : this.until),
      indoors: this.state === 'indoors',
      legs: tr ? tr.legs.map(({ started, ...l }) => l) : null,
      travelMode: tr ? tr.mode || 'walk' : null,                              // 'walk' | 'tram' | 'scooter' (whole trip)
      legMode: tr ? this._leg()?.mode || null : null,                         // the leg under way: walk | wait | ride | scooter
      pos: here, doing: this._doing(),
      work: { name: this.cafeName, title: this.job.title }, age: (() => { try { return this.mind?.profile?.()?.age ?? null; } catch { return null; } })(),
      possessions: (() => { try { return (this.mind?.possessions?.() || []).map(({ id, name, since }) => ({ id, name, since })); } catch { return []; } })(), // his scooter parked at home, for watchers
    };
    const cn = this.chat && this.npcById.get(this.chat.id), chat = this.chat ? { with: this.chat.id, name: this.chat.name, job: cn ? [cn.occupation?.label, cn.work?.name].filter(Boolean).join(' · ') || null : null } : null;
    const bubbles = this.bubbles.slice(-MAX_BUBBLES);
    const { pos, doing, ...sigRes } = resident;
    const sig = JSON.stringify([sigRes, chat, bubbles, this.weather.state]);
    if (sig !== this._sig) { this._sig = sig; this.seq++; }
    const c = this._parts(t);
    return {
      v: 1, seq: this.seq,
      clock: { gameTime: r3(t), day: c.day, hour: r3(c.hour), weather: this.weather.state, secondsPerHour: SECONDS_PER_HOUR, serverNow: nowMs, dow: c.dow, timeStr: hhmm(c.hour) },
      resident, chat, bubbles,
    };
  }

  worldClock() { return this.presence().clock; }

  /** The `body` section of the saved state: browser-compatible fields + our own under `hosted`. */
  serialize() {
    const t = this.gameTime(), c = this._parts(t);
    const strip = (o) => (o ? JSON.parse(JSON.stringify(o)) : null);
    return {
      savedAt: this.now(), gameTime: t, day: c.day, hour: c.hour, name: this.name, model: this.model, homeIdx: this.homeIdx, cafeName: this.cafeName, needs: { ...this.needs },
      hosted: {
        v: 1, epoch: { ...this.epoch }, weather: { ...this.weather }, seq: this.seq,
        pos: xz(this.pos), state: this.state, goal: strip(this.goal), trip: strip(this.trip), lastTrip: strip(this.lastTrip), activity: this.activity, until: this.until,
        workAcc: this.workAcc, shiftEarned: this.shiftEarned,
        // continuity across a restart: the loop's small state, the conversation (ended naturally on restore), the
        // people held in place after a chat, the speech bubbles still showing, and the last tick's game time
        lastT: this.lastT, pauses: this.pauses, talkT: this.talkT, sig: this._sig,
        chat: strip(this.chat), pin: strip(this._pin || null), holds: [...this.holds], bubbles: strip(this.bubbles.filter((b) => b.untilMs > this.now())),
      },
    };
  }

  _warn(where, e) { try { this.onEventHook?.({ type: 'error', where, error: String(e?.stack || e?.message || e) }); } catch { /* ignore */ } }
}
