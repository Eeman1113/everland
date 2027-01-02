// =====================================================================================================
// abstract-body.mjs — the resident's body for the always-on server: the whole Body API of
// src/mind/CONTRACT.md §3 (clock, self, perceive, options, act, busy, readBuilding, startChat, say, endChat,
// npc, teleport, setNeeds, townPlaces) as a coarse simulation driven by server/town.json (TOWN_FORMAT.md).
// No three.js, no A*: trips are straight lines with timed legs, the town crowd is a deterministic schedule per
// citizen. The rules mirror the browser (src/mind/Body.js + AgentManager + Agent + Weather):
//   travel      physical: timed by what the 3D town can visibly show (see "Travel" below): walk / tram / his scooter
//   needs       Agent.decay / Agent.satisfy, the same numbers (the resident is 'Sociable')
//   loop        activity over → mind.nextAction(); null → a 0.08 h 'think' beat; after 3 beats → habit
//   money       'earned' on workdays inside the shift (every 0.5 h worked), 'paid' once per visit
//   talk        every ~25 real s when stationary with free people within 4 m → mind.maybeTalk()
//   clock       authoritative and real-time based: gameTime = epoch.game + (now - epoch.ms) / 30 000
//
// Travel: physical (2026-12-29). Every trip lasts as long as the watched body needs to cover it for real in the 3D
//   town at believable visible speeds, so a browser that follows him with F sees one continuous journey (no fade, no
//   hop). 1 real second = 2 game minutes (30 s per game hour). Measured in the browser (vite dev, 2026-12-29):
//   route       the real A* route on the navmesh: server/routes.json holds 4,173 measured pairs between his places
//               (home, work, every non-beach place, the life's places, the tram stops); other pairs 1.2 × straight
//               (the least-squares fit: p10–p90 of route/fit 0.86–1.16; route/straight median 1.16, p90 1.39)
//   walk        1.9 m/s (Agent.speed 1.75–2.15; the watcher pins his to 1.9), ×1.28 in the rain (AgentManager hurry),
//               × the body's speedMul (life) + 2 s at the door → home ⇄ Ramen Hoshi (111 m of route) ≈ 61 s = 2 game h
//   scooter     7 m/s ≈ 25 km/h on the same A* route (cars: 7.6 / 9.2 / 11.5 m/s by road class, so never faster than
//               traffic; a 50cc's legal limit is 30 km/h) + 6 s to walk to it and start + 4 s to park; trips over
//               SCOOTER_MIN_M when he can ride it (owned, working, parked where he is) and it is dry
//               → home ⇄ Ramen Hoshi ≈ 26 s = 53 game min
//   tram        the browser's own trams: 6 m/s + ~5 s per segment to accelerate and brake, 9 s at each stop (×3 at
//               night, 23:00–05:30). Line 1: a 306 m one-way loop, 2 trams → a tram every ~54 s; line 3: a 383 m
//               shuttle, 1 tram → each direction every ~290 s. The server cannot see a browser's trams, so it plans the
//               expected wait (half the headway). Taken only when that beats walking by ≥ 10 s and ≥ 10 %.
//   caps        never under 1 game min; no upper cap below the physical time (only a 24 h safety)
//   minutesTo() uses the same planner, so the minutes in the mind's options are the trip he then takes.
//   History: ≤ 2026-12-28 real walking speed with a crude tram (median 81 game min); 2026-12-28 a compressed game-time
//   model (median 5 game min) that the watcher could only show by fading and hopping him; now physical again, with
//   real routes, the real trams and his scooter.
//
// Persistent Life (server/life/host, attachLife()): when a life host is attached the body also
//   - takes the weather from the climate model (presence keeps 'clear' | 'cloudy' | 'rain'), daylight from the calendar
//   - merges the life modules' options (home, care, shops, errands, calls, visits, meetings) and runs them: the body
//     does the travelling and the time; the module applies its effects in begin()/end()
//   - obeys the body module's constraints (hospital / ambulance, scooter, walking speed, appetite) and the economy's
//     work schedule (holidays, cut hours, extra shifts)
//   - lets the social module steer the crowd (npcOverride), start conversations (wantsToTalk) and bring registry
//     people who aren't town npcs (Mr. Sato, …) into a conversation
//   - uses the life's seeded rng instead of Math.random
// =====================================================================================================
import fs from 'node:fs';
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
// ---- travel (see the header): real seconds and map metres (the browser's units); game minutes = real s × 2
export const TRAVEL = {
  WALK_MS: 1.9, RAIN_HURRY: 1.28, DOOR_S: 2, ROUTE_K: 1.2, ROUTE_SNAP_M: 3,
  SCOOTER_MS: 7, SCOOTER_ON_S: 6, SCOOTER_OFF_S: 4, SCOOTER_PARK_M: 3, SCOOTER_MIN_M: 30, LIVED_SCALE: 3, // (odometer km: lived metres)
  TRAM_MS: 6, TRAM_SEG_LOSS_S: 5, TRAM_DWELL_S: 9, NIGHT_DWELL_K: 3, TRAM_SAVE_S: 10, TRAM_SAVE_FRAC: 0.1, RAIN_WALK_COST: 3, RAIN_HOP_S: 40,
  // the browser's track positions (s, metres along the line) of each stop, its length, loop or shuttle, and how many trams
  TRAM_LINES: {
    1: { loop: true, length: 306.3, trams: 2, s: { ekimae: 60, kojo: 118.6, koen: 213.1, shotengai: 271.7 } },
    3: { loop: false, length: 383.0, trams: 1, s: { 't3-koen': 17, 't3-kawabe': 73.8, 't3-writers': 87.8, 't3-south': 182.5, 't3-civic': 238.4, 't3-shimin': 318.2, 't3-minato': 378 } },
  },
  MIN_TRIP: 1, MAX_TRIP: 24 * 60, NEAR_M: 1.5,
  // the last hour he would still arrive somewhere to do something (not home), and when the town's plain places shut
  LATE_ARRIVE_H: 23, EARLY_H: 5, CLOSE_H: { eat: 22.5, cafe: 20, shop: 20.5, yatai: 23 },
};
// kinds whose trip may end late or cross the night: going home, to bed, staying, the shift, a promise, care
const NIGHT_OK = new Set(['home', 'sleep', 'stay', 'work', 'rest', 'meet', 'ambulance', 'hospital', 'answer', 'call', 'message', 'medicine', 'callInSick', 'think']);
/** An option he would reach only after it has shut, in the small hours, or on another day (a trip across the night). */
export function tooLate(kind, t, minutes) {
  if (!(minutes > 0) || NIGHT_OK.has(kind)) return false;
  const a = t + minutes / 60, h = ((a % 24) + 24) % 24;
  if (Math.floor(a / 24) > Math.floor(t / 24) && h >= TRAVEL.EARLY_H) return true;    // arrives tomorrow: walked all night
  if (h >= TRAVEL.LATE_ARRIVE_H || h < TRAVEL.EARLY_H) return true;
  if (Math.floor((a + minutes / 60) / 24) > Math.floor(t / 24)) return true;     // the way back (about as long) would cross the night
  const close = TRAVEL.CLOSE_H[kind];
  return Number.isFinite(close) && h >= close;
}
const GAME_MIN_PER_S = 60 / SECONDS_PER_HOUR; // 2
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
const sumS = (c) => c.legs.reduce((a, l) => a + l.s, 0);
const wetCost = (c) => c.legs.reduce((a, l) => a + l.s * (l.mode === 'walk' ? TRAVEL.RAIN_WALK_COST : 1), 0);

export function districtName(x, z) {
  for (const d of DISTRICTS) {
    if (d.circle && Math.hypot(x - d.circle[0], z - d.circle[1]) < d.circle[2]) return d.name;
    if (d.rect && x > d.rect[0] && x < d.rect[2] && z > d.rect[1] && z < d.rect[3]) return d.name;
  }
  return 'the edge of town';
}

// ---- the measured routes (server/routes.json): nearest table point within ROUTE_SNAP_M at both ends, else ROUTE_K × d
let ROUTES = null;
function routes() {
  if (ROUTES) return ROUTES;
  ROUTES = { pts: [], len: new Map() };
  try {
    const R = JSON.parse(fs.readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));
    ROUTES.pts = R.pts || [];
    for (const [i, j, L] of R.rows || []) { ROUTES.len.set(i * 1000 + j, L); ROUTES.len.set(j * 1000 + i, L); }
  } catch { /* no table: the fit alone */ }
  return ROUTES;
}
const snapPt = (p) => {
  const R = routes(); let bi = -1, bd = TRAVEL.ROUTE_SNAP_M;
  for (let i = 0; i < R.pts.length; i++) { const d = Math.hypot(R.pts[i][0] - p.x, R.pts[i][1] - p.z); if (d <= bd) { bd = d; bi = i; } }
  return bi;
};
/** Metres of real route (the browser's A*) between two points. */
export function routeLength(p, q) {
  const d = Math.hypot(p.x - q.x, p.z - q.z); if (d < TRAVEL.NEAR_M) return d;
  const i = snapPt(p), j = i >= 0 ? snapPt(q) : -1;
  if (i >= 0 && j >= 0 && i !== j) { const L = routes().len.get(i * 1000 + j); if (Number.isFinite(L)) return Math.max(d, L); }
  return d * TRAVEL.ROUTE_K;
}
/** Real seconds on foot (door to door) for the route between p and q; `mul` = rain hurry × the body's speedMul. */
export const walkSeconds = (p, q, mul = 1) => (dist(p, q) < TRAVEL.NEAR_M ? 0 : TRAVEL.DOOR_S + routeLength(p, q) / (TRAVEL.WALK_MS * mul));
/** The crowd's trips (the abstract townspeople, whom nobody watches walk): PopulationLOD's timed hops, ≈ 9 km/h door to
 *  door, 2–20 game min (game h). */
export const tripHours = (d) => (d < TRAVEL.NEAR_M ? 0 : clamp((d * 1.3) / 9000, 0.03, 0.33));
/** Real seconds for the crowd's trip (kept for callers of the old export). */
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
    this.town = town; this.now = now; this.onEventHook = onEvent; this.mind = null; this.life = null; this.rnd = Math.random;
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
      if (h.chat && h.chat.id != null && Number.isFinite(h.chat.until) && (this.npcById.has(h.chat.id) || h.chat.virtual)) this.chat = { ...h.chat };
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
    let daylight = h < 5 || h >= 21 ? 'night' : h < 11 ? 'morning' : h < 14 ? 'noon' : h < 18 ? 'afternoon' : 'evening';
    const out = { gameTime: t, day, dow, dayName: DAY_NAMES[dow], hour: h, timeStr: hhmm(h), weather: this.weather.state, daylight };
    if (this.life) {
      // the real date, the season and the sun (a winter evening at 18:00 is dark)
      try {
        const x = this.life.mindApi.clockExtra(t);
        if (x.light === 'night' && h > 12 && daylight === 'evening') out.daylight = 'night';
        Object.assign(out, { date: x.date, monthName: x.monthName, dom: x.dom, year: x.year, season: x.season, holiday: x.holiday, sunrise: x.sunrise, sunset: x.sunset, tempC: x.tempC, precip: x.precip, age: x.age });
      } catch (e) { this._warn('clock', e); }
    }
    return out;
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

  /** The Persistent Life host (server/life/host): options, weather, constraints, the crowd's lives, the seeded rng. */
  attachLife(host) {
    this.life = host || null;
    if (!host) return;
    try { this.rnd = host.rngFor('abstract-body'); } catch { this.rnd = Math.random; }
    this._weather(this.gameTime(), true);
  }
  /** Life constraints (body + economy + social), merged by the host; {} without a life. */
  _con() { try { return this.life ? this.life.constraints() || {} : {}; } catch { return {}; } }
  /** Today's shift: the economy's schedule (holidays, cut hours, extra shifts) when a life is attached. */
  _shiftToday(t = this.gameTime()) {
    const c = this._parts(t);
    const base = { workday: !this.job.daysOff.includes(c.dow), start: this.job.shift[0], end: this.job.shift[1] };
    if (!this.life) return base;
    try { const s = this.life.mindApi.schedule(t); if (s) return { workday: !!s.workday, start: s.workday ? s.start ?? base.start : base.start, end: s.workday ? s.end ?? base.end : base.end, reason: s.reason }; } catch { /* */ }
    return base;
  }
  /** Lump needs effects of a finished life activity (host CONFIG.NEEDS). */
  adjustNeeds(fx = {}) { const n = this.needs; for (const k of ['hunger', 'energy', 'social', 'fun']) if (Number.isFinite(fx[k])) n[k] = clamp(n[k] + fx[k], 0, 1); }
  emit(ev) {
    try { this.onEventHook?.(ev); } catch { /* ignore */ }
    try { this.life?.fromBody(ev); } catch (e) { /* the life must never break the body */ }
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
    if (this.life) this._confine(t);
    if (this.state === 'walking' || this.state === 'riding') this._travelTick(t);
    if (this.state === 'activity' || this.state === 'indoors') {
      this._satisfy(this.activity, dh);
      if (this.chat) this._satisfy('chat', dh);
      // on the phone (social): whatever he is doing waits until the call is over
      if (t >= this.until && this.life && !this.chat && this._con().onPhone) this.until = t + 0.03;
      if (t >= this.until && !this.chat && !this._awaitingMind()) this.nextActivity();
    } else if (this.state === 'idle' && !this._awaitingMind()) this.nextActivity();
    this._residentTick(dt, dh, t);
  }

  _weather(t, force = false) {
    if (this.life) {
      // the climate model (core/climate.mjs): a pure function of time; presence keeps clear | cloudy | rain
      if (!force && this._wxT != null && Math.abs(t - this._wxT) < 0.05) return;
      this._wxT = t;
      try { const w = this.life.climateAt(t); this.climate = w; const st = w.label === 'rain' || w.precip !== 'none' && w.precip !== 'drizzle' ? 'rain' : w.label === 'clear' ? 'clear' : 'cloudy'; this.weather = { state: st, nextT: t + 0.05 }; } catch (e) { this._warn('climate', e); }
      return;
    }
    let guard = 0;
    while (t >= this.weather.nextT && guard++ < 400) {
      const s = weatherStep(this.weather.state, Math.round(this.weather.nextT * 1000));
      this.weather = { state: s.state, nextT: this.weather.nextT + s.gap };
    }
  }

  _decay(dh) {
    const p = this.personality, n = this.needs, c = this.life ? this._con() : {};
    n.hunger = Math.min(1, n.hunger + dh * 0.09 * p.hunger * (Number.isFinite(c.appetiteMul) ? c.appetiteMul : 1));
    n.energy = Math.max(0, n.energy - dh * 0.045 * p.energy * (Number.isFinite(c.energyDecayMul) ? c.energyDecayMul : 1));
    n.social = Math.min(1, n.social + dh * 0.07 * p.social);
    n.fun = Math.min(1, n.fun + dh * 0.06);
  }
  _satisfy(kind, dh) {
    const n = this.needs;
    if (kind === 'eat' || kind === 'yatai' || kind === 'kiosk') n.hunger = Math.max(0, n.hunger - dh * 1.6);
    if (kind === 'sleep') n.energy = Math.min(1, n.energy + dh * 0.14);
    if (kind === 'hospital') { n.energy = Math.min(1, n.energy + dh * 0.08); n.hunger = Math.max(0, n.hunger - dh * 0.1); }   // ward meals, bed rest
    if (kind === 'dropby' || kind === 'meet') { n.social = Math.max(0, n.social - dh * 1.2); n.fun = Math.max(0, n.fun - dh * 0.8); }
    if (kind === 'bench' || kind === 'beachchair' || kind === 'sunbathe') n.energy = Math.min(1, n.energy + dh * 0.3);
    if (kind === 'cafe' || kind === 'square' || kind === 'chat' || kind === 'break') n.social = Math.max(0, n.social - dh * 1.2);
    if (['park', 'shrine', 'garden', 'river', 'shop', 'sunbathe', 'swim', 'beachball', 'sandcastle', 'beachwalk', 'beachchair'].includes(kind)) n.fun = Math.max(0, n.fun - dh * 1.1);
  }

  _residentTick(dt, dh, t) {
    const c = this._parts(t), today = this._shiftToday(t), sh = [today.start, today.end];
    const workday = today.workday, onShift = workday && c.hour >= sh[0] - 0.5 && c.hour <= sh[1] + 0.25;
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
      this.talkT = TALK_EVERY * (0.7 + this.rnd() * 0.6);
      if (this._stationary() && !['sleep', 'home'].includes(this.goal?.kind) && !(this.life && this._con().onPhone)) {
        this.perceive();
        let near = this._free.filter((n) => n.dist < 4);
        if (this.life) {
          // the people of the registry who are here but aren't town npcs (Mr. Sato at the counter, …)
          const ctx = this.life.ctxNow(), extra = this.life.presentAt(ctx) || [];
          near = [...near, ...extra.filter((x) => x.free !== false || x.coworker)];
          // somebody comes up to him first (social: intents with causes)
          try {
            const w = near.length ? this.life.wantsToTalk({ ...ctx, nearby: near }) : null;
            if (w && !this.chat) {
              const id = w.npcId != null ? w.npcId : w.person;
              if (this.startChat(id, { initiator: 'npc', intent: w.intent, topic: w.topic, person: w.person })) return;
            }
          } catch (e) { this._warn('wantsToTalk', e); }
        }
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
      this._endLife(cur);
      this.emit({ type: 'activityEnd', kind: this.activity || cur.kind, place: this.placeName(cur), note: cur.note || '', text: `finished: ${cur.label || ACTIVITY_LABEL[this.activity] || ACTIVITY_LABEL[cur.kind] || cur.kind}`, earned: cur.kind === 'work' ? this.shiftEarned : undefined });
      if (cur.kind === 'work') this.shiftEarned = 0;
    }
    const g = this._choose();
    const wasIn = this.state === 'indoors', willIn = this._isIndoors(g);
    if (cur && this.state !== 'idle' && !g.life && !cur.life && g.placeId === cur.placeId && g.kind === cur.kind && wasIn === willIn) { this.until = this.gameTime() + (g.duration ?? 0.5); this.goal = { ...cur, ...g, paid: cur.paid || g.paid }; return; }
    if (cur && wasIn && willIn && g.placeId === cur.placeId) { this.beginActivity(g); return; }
    this.travel(g);
  }

  /** A life option that began and is now over (or cut short): the module applies its effects once. */
  _endLife(g, cut = false) {
    if (!g?.life || !g.begun || g.ended || !this.life) return;
    g.ended = true;
    try { this.life.end(g.lifeOpt, { cut }); } catch (e) { this._warn('life.end', e); }
  }

  /** Hospital / ambulance (body module): he is where the care is, whatever he had in mind. */
  /** The emergency department (body: hospitalAdmit … same-day discharge): he is there for the treatment, then home. */
  erVisit(t, hours = 1.5) { this._er = { until: t + hours }; }
  _confine(t) {
    let c = this._con().confinedTo;
    if (!c && this._er) { if (t < this._er.until) c = { kind: 'hospital', until: this._er.until, er: true }; else { this._er = null; if (this.goal?.confined === 'hospital') this.forced = { id: 'home', hours: 2, note: 'home from the hospital' }; } }
    if (!c) {
      // discharged (or the ambulance came): the confinement is over now, and from the hospital he goes home first
      if (this.goal?.confined && !this.goal.released) { this.goal.released = true; this.until = Math.min(this.until, t); if (this.goal.confined === 'hospital') this.forced = { id: 'home', hours: 2, note: 'home from the hospital' }; }
      return;
    }
    if (this.goal?.confined === c.kind) return;
    if (this.chat) this.endChat('left');
    this._endLife(this.goal, true);
    if (c.kind === 'hospital') {
      const p = this._hospital();
      this.trip = null; this.pos = xz(p); const t0 = r3(t); this.lastTrip = { from: { ...this.pos }, departT: t0, arriveT: t0 };
      this._begin({ kind: 'hospital', placeId: p.id || 'hospital', name: c.place || p.name || 'the hospital', pos: xz(p), indoors: true, duration: Math.max(0.5, (c.until ?? t + 24) - t), confined: 'hospital', label: 'in hospital', paid: true }, true);
    } else {
      // the ambulance is on its way: he stays where he is
      if (this.state === 'walking' || this.state === 'riding') { this.trip = null; }
      const here = this.goal && this.goal.kind !== 'think' ? this.goal : null;
      this._begin({ kind: 'stay', placeId: here?.placeId || 'think', name: this.placeName(here), pos: xz(this.pos), indoors: this.state === 'indoors', duration: Math.max(0.2, (c.until ?? t + 1) - t), confined: 'ambulance', label: 'waiting for the ambulance', paid: true,
        browserId: here ? here.browserId || (here.optionId === 'sleep' ? 'home' : here.optionId || here.placeId) : null }, true);
    }
  }
  _hospital() {
    let p = null; try { p = (this.life?.placesExtra?.() || []).find((x) => x.id === 'hospital' || x.kind === 'hospital') || null; } catch { p = null; }
    return p || { id: 'hospital', name: 'the hospital', x: this.home.x, z: this.home.z };
  }

  _choose() {
    if (this.life) { const c = this._con().confinedTo; if (c && this.goal?.confined) return { ...this.goal, duration: Math.max(0.2, (c.until ?? this.gameTime() + 1) - this.gameTime()), paid: true }; }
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
    if (cur && cur.kind !== 'think' && (this.state === 'activity' || this.state === 'indoors') && !(cur.kind === 'work' && h >= this._shiftToday().end)) return { ...this._plain(cur), duration: PAUSE_H, paid: true };
    return { kind: 'think', placeId: 'think', pos: xz(this.pos), duration: PAUSE_H, name: null };
  }

  /** The same place and kind without the life option (a pause, a 'stay' after a module activity ended). */
  _plain(g) { if (!g?.life) return g; const { life, lifeOpt, begun, ended, ...rest } = g; return { ...rest, kind: g.placeId === 'home' ? 'home' : g.kind, label: undefined }; }

  /** A plain rule: sleep at night, work in the shift on workdays, eat when hungry, else a public place. */
  _habitGoal() {
    const c = this.clock(), h = c.hour, tw = this._shiftToday(), sh = [tw.start, tw.end], workday = tw.workday && !this._con().cantWork;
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
    const now = this.gameTime(), t = Number.isFinite(at) ? Math.min(now, at) : now, tw = this._shiftToday(t), sh = [tw.start, tw.end], h = this._parts(t).hour;
    // a life option: the module begins it now that he is there (null = no longer possible → over at once)
    if (events && g.life && !g.begun && this.life) {
      let r = null; try { r = this.life.begin(g.lifeOpt); } catch (e) { this._warn('life.begin', e); }
      if (!r) { this.goal = { ...this._plain(g), kind: g.placeId === 'home' ? 'home' : 'think', duration: 0 }; this.trip = null; this.activity = this.goal.kind; this.until = t; this.state = this._isIndoors(this.goal) ? 'indoors' : 'activity'; return; }
      g.begun = true;
      if (Number.isFinite(r.minutes)) g.duration = Math.max(1, r.minutes) / 60;
      if (r.goalPatch) { const { kind, placeId, name, pos, indoors, note } = r.goalPatch; if (note) g.label = note; if (placeId && placeId !== g.placeId && pos) { g.placeId = placeId; g.name = name || g.name; } if (indoors != null) g.indoors = indoors; void kind; void pos; }
    }
    this.goal = g; this.trip = null;
    this.activity = g.kind === 'beach' ? (g.beachKind || 'sunbathe') : g.kind;
    this.until = t + (g.duration ?? 0.5);
    if (g.kind === 'work') { const left = h <= sh[1] && h >= sh[0] - 1 ? sh[1] - h : 0; this.until = Math.min(this.until, t + left); }
    this.state = this._isIndoors(g) ? 'indoors' : 'activity';
    if (!events || g.kind === 'think') return;
    if (PAID.has(g.kind) && !g.paid && !g.life) {
      g.paid = true;
      const cost = g.cost ?? this._price(g.kind, g);
      if (cost) this.emit({ type: 'paid', amount: cost, kind: g.kind, place: this.placeName(g), text: `paid ¥${cost} at ${this.placeName(g)}` });
    }
    this.emit({ type: 'activityStart', kind: this.activity, id: g.optionId || null, place: this.placeName(g), cost: g.life ? 0 : g.cost || 0, note: g.note || '', text: `${g.label || ACTIVITY_LABEL[this.activity] || this.activity} — ${this.placeName(g)}` });
    if (g.read) { const info = this.readBuilding(g.read); if (info) this.emit({ type: 'read', project: info, text: `looked around ${info.name} (${info.district})` }); }
  }

  /** A place's posted price: the economy's menus (prices move with the CPI; his own workplace has a staff price). */
  _price(kind, p) {
    if (this.life) {
      try {
        const id = p?.placeId || p?.id || (p?.name ? `${kind}:${p.name}` : kind), staff = (p?.name || '') === this.job.place;
        const v = this.life.mindApi.price(kind, kind === 'yatai' ? 'yatai' : id, this.gameTime(), { staff });
        if (Number.isFinite(v) && v >= 0) return Math.round(v);
      } catch { /* the hash price below */ }
    }
    return kind === 'yatai' ? 450 : kind === 'kiosk' ? 300 : priceOf(kind, p?.name);
  }

  // ------------------------------------------------------------------ travel
  /** Does he own a scooter? (mind.possessions(): [{ id: 'scooter', since, note }]; older minds have none) */
  hasScooter() {
    try { const p = this.mind?.possessions?.(); return Array.isArray(p) && p.some((x) => x && (x.id === 'scooter' || /scooter/i.test(String(x.id || '')))); }
    catch { return false; }
  }
  /** Can he ride it now? He owns it, it works (fuel, not at the workshop) and his body allows it (life). */
  canRide() {
    if (!this.hasScooter()) return false;
    if (!this.life) return true;
    if (!this.life.scooterOk()) return false;
    // …and it is where he is: he can't ride home a scooter he left at Ramen Hoshi (or came by ambulance)
    const at = this.life.scooterAt?.(); if (!at || at === 'out') return true;
    if (this.state === 'walking' || this.state === 'riding') return false;
    const here = this.placeName(this.goal);
    return at === here || (at === 'home' && here === 'home');
  }

  /** The tram lines: town.json's stops ordered by the browser's track positions (TRAVEL.TRAM_LINES), segment run times. */
  _lines() {
    if (this._lineCache) return this._lineCache;
    const T = TRAVEL, out = new Map();
    for (const line of new Set(this.stops.map((s) => s.line))) {
      const cfg = T.TRAM_LINES[line]; if (!cfg) continue;
      const ss = this.stops.filter((s) => s.line === line && Number.isFinite(cfg.s[s.id])).sort((p, q) => cfg.s[p.id] - cfg.s[q.id]);
      if (ss.length < 2) continue;
      const n = ss.length, segM = [];
      for (let i = 0; i < (cfg.loop ? n : n - 1); i++) { const a = cfg.s[ss[i].id], b = cfg.s[ss[(i + 1) % n].id]; segM.push(cfg.loop ? (((b - a) % cfg.length) + cfg.length) % cfg.length : b - a); }
      const segS = segM.map((m) => m / T.TRAM_MS + T.TRAM_SEG_LOSS_S);
      out.set(line, { line, stops: ss, loop: cfg.loop, trams: cfg.trams || 1, segM, segS });
    }
    return (this._lineCache = out);
  }

  /** Dwell at a stop at game time t (longer at night, as the browser's late service). */
  _dwellS(t) { const h = this._parts(t).hour; return TRAVEL.TRAM_DWELL_S * (h >= 23 || h < 5.5 ? TRAVEL.NIGHT_DWELL_K : 1); }

  /** A tram every `headway` real seconds at each stop (per direction): the lap / round trip over the trams on the line. */
  _headwayS(L, t) {
    const dw = this._dwellS(t), run = L.segS.reduce((a, b) => a + b, 0);
    const cycle = L.loop ? run + L.stops.length * dw : 2 * (run + (L.stops.length - 2) * dw + dw); // shuttle: there and back, a dwell at each end
    return cycle / L.trams;
  }

  /** Real seconds riding from stop index i to j (one way round a loop; either way on a shuttle), stops passed. */
  _ride(L, i, j, t) {
    const dw = this._dwellS(t), n = L.stops.length;
    let sec = 0, m = 0, k = i, stops = 0;
    if (L.loop) { while (k !== j) { sec += L.segS[k]; m += L.segM[k]; k = (k + 1) % n; stops++; } }
    else { const dir = j > i ? 1 : -1; while (k !== j) { const seg = dir > 0 ? k : k - 1; sec += L.segS[seg]; m += L.segM[seg]; k += dir; stops++; } }
    return { s: sec + Math.max(0, stops - 1) * dw, m, stops, dir: L.loop || j > i ? 1 : -1 };
  }

  /**
   * Plan a trip from `from` to `to` leaving at game time t (hours). Pure: no state changes.
   * → { mode: 'walk'|'tram'|'scooter', minutes, seconds, legs: [{ mode, from, to, min, m, speed, ...extra }] }
   *   min: game minutes of the leg; m: metres of route; speed: the visible pace the watcher should keep (m/s)
   */
  planTrip(from, to, t = this.gameTime(), opt = {}) {
    const T = TRAVEL, d = dist(from, to), finish = (c) => this._finishPlan(c);
    if (d < T.NEAR_M) return { mode: 'walk', minutes: 0, seconds: 0, legs: [] };
    const rain = (opt.weather ?? this.weather?.state) === 'rain';
    // a body that hurts walks slower (life: body constraints speedMul); in the rain he hurries (as the browser's walkers)
    const sp = this.life ? clamp(Number.isFinite(this._con().speedMul) ? this._con().speedMul : 1, 0.25, 1) : 1;
    const v = T.WALK_MS * sp * (rain ? T.RAIN_HURRY : 1);
    const walkLeg = (p, q, extraS = 0) => { const m = routeLength(p, q), s = extraS + m / v; return { mode: 'walk', from: p, to: q, s, m: Math.round(m * 10) / 10, speed: +v.toFixed(2) }; };
    const walk = { mode: 'walk', legs: [walkLeg(from, to, T.DOOR_S)] };
    if (opt.walkOnly) return finish(walk);
    const cands = [walk];
    // the tram: the nearest stop of each line at both ends; the expected wait (half the headway: the browser's trams
    // aren't the server's to see); the ride on the browser's own timing
    let tram = null;
    for (const L of this._lines().values()) {
      const idx = (p) => L.stops.reduce((b, s, i) => (dist(s, p) < dist(L.stops[b], p) ? i : b), 0);
      const i = idx(from), j = idx(to), a = L.stops[i], b = L.stops[j];
      if (i === j || a.name === b.name) continue; // the same stop at both ends: no tram
      const r = this._ride(L, i, j, t), wait = this._headwayS(L, t) / 2;
      const legs = [
        walkLeg(from, xz(a), T.DOOR_S / 2),
        { mode: 'wait', from: xz(a), to: xz(a), s: wait, at: a.name, stopId: a.id, line: `tram ${L.line}` },
        { mode: 'ride', from: xz(a), to: xz(b), s: r.s, m: Math.round(r.m), line: `tram ${L.line}`, lineNo: L.line, fromStop: a.name, toStop: b.name, fromStopId: a.id, toStopId: b.id, stops: r.stops, cost: TRAM_FARE },
        walkLeg(xz(b), to, T.DOOR_S / 2),
      ];
      const c = { mode: 'tram', legs };
      if (!tram || sumS(c) < sumS(tram)) tram = c;
    }
    // dry: the tram only when it is really faster; rain: whichever keeps him out of the rain (walking in it counts
    // RAIN_WALK_COST×, the stop's shelter and the tram 1×), short hops always on foot under the umbrella
    // life: what he believes weighs walking (psyche/beliefs.mjs): a bad leg and "pushing through is damage" make a walk
    // cost more than its minutes; "wet stone steps can take my legs out" makes walking in the rain cost more, and the
    // short hop shorter. The trip itself still takes its real time; only the choice between ways changes.
    const bias = this.life && opt.bias !== false ? this._travelBias() : null;
    const wm = bias ? Math.max(1, +bias.walkMul || 1) : 1, rm = bias && rain ? Math.max(1, +bias.rainMul || 1) : 1, hop = bias && rain ? T.RAIN_HOP_S * clamp(+bias.hopMul || 1, 0.3, 1) : T.RAIN_HOP_S;
    const cost = (c) => c.legs.reduce((a, l) => a + l.s * (l.mode === 'walk' ? wm * (rain ? T.RAIN_WALK_COST * rm : 1) : 1), 0);
    const ws = sumS(walk);
    if (tram && !rain && sumS(tram) <= ws - T.TRAM_SAVE_S && sumS(tram) <= ws * (1 - T.TRAM_SAVE_FRAC)) cands.push(tram);
    else if (tram && !rain && wm > 1 && cost(tram) <= cost(walk) - T.TRAM_SAVE_S && cost(tram) <= cost(walk) * (1 - T.TRAM_SAVE_FRAC)) return this._biased(finish(tram), 'walk', 'body');
    if (tram && rain && ws > T.RAIN_HOP_S && wetCost(tram) < wetCost(walk)) return finish(tram);
    if (tram && rain && ws > hop && cost(tram) < cost(walk)) return this._biased(finish(tram), 'walk', 'wet');
    // his scooter (parked a few steps from the door; dry weather only): the same route at scooter pace
    const scooter = opt.scooter ?? this.canRide();
    if (scooter && !rain && d >= T.SCOOTER_MIN_M) {
      const k = Math.min(0.45, T.SCOOTER_PARK_M / d), p1 = xz(lerp(from, to, k)), p2 = xz(lerp(from, to, 1 - k));
      const m = routeLength(from, to);
      cands.push({ mode: 'scooter', legs: [
        { mode: 'walk', from, to: p1, s: T.SCOOTER_ON_S, m: T.SCOOTER_PARK_M, speed: T.WALK_MS },
        { mode: 'scooter', from: p1, to: p2, s: m / T.SCOOTER_MS, m: Math.round(m * 10) / 10, speed: T.SCOOTER_MS, vehicle: 'scooter', km: +((m * T.LIVED_SCALE) / 1000).toFixed(3) },
        { mode: 'walk', from: p2, to, s: T.SCOOTER_OFF_S, m: T.SCOOTER_PARK_M, speed: T.WALK_MS },
      ] });
    }
    const best = cands.reduce((p, q) => (sumS(q) < sumS(p) ? q : p));
    if (wm > 1 && cands.length > 1) { const bb = cands.reduce((p, q) => (cost(q) < cost(p) ? q : p)); if (bb.mode !== best.mode) return this._biased(finish(bb), best.mode, 'body'); }
    return finish(best);
  }
  /** The psyche's travel weights (null without a life, or when it fails). */
  _travelBias() { try { return this.life.travelBias?.() || null; } catch { return null; } }
  /** A plan whose way of travelling his beliefs changed (the trip records it when it starts). */
  _biased(plan, unbiased, theme) { plan.belief = { unbiased, theme }; return plan; }
  _finishPlan(best) {
    const T = TRAVEL;
    const secs = sumS(best), minutes = clamp(secs * GAME_MIN_PER_S, T.MIN_TRIP, T.MAX_TRIP), f = secs > 0 ? minutes / (secs * GAME_MIN_PER_S) : 1;
    return { mode: best.mode, minutes, seconds: +(minutes / GAME_MIN_PER_S).toFixed(1), legs: best.legs.map(({ s, ...l }) => ({ ...l, min: s * GAME_MIN_PER_S * f })) };
  }

  /** Start a trip from where they stand to the goal (or begin at once when it's right here). */
  travel(g) {
    const t = this.gameTime(), from = xz(this.pos), to = xz(g.pos || this.pos), d = dist(from, to);
    if (d < TRAVEL.NEAR_M) { this.pos = to; if (g.kind !== 'think') this.lastTrip = { from: to, departT: r3(t), arriveT: r3(t) }; this.beginActivity(g); return; }
    // a life option that has to be done on foot the whole way (pushing the broken scooter to the workshop)
    const plan = this.planTrip(from, to, t, g.lifeOpt?.life?.src?.walkOnly ? { walkOnly: true } : {});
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
    if (this.life?.noteTravel && g.kind !== 'think') {
      const b = this._travelBias(), rain = this.weather?.state === 'rain';
      try { this.life.noteTravel({ mode: plan.mode, unbiased: plan.belief?.unbiased || null, theme: plan.belief?.theme || null, rain, leg: !!(b && b.legS > 0.2) }); } catch { /* the life must never break the body */ }
    }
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
        this.emit({ type: 'rode', vehicle: 'scooter', from: tr.fromName || districtName(tr.from.x, tr.from.z), to, minutes, km: Number.isFinite(leg.km) ? leg.km : undefined, toPos: xz(tr.to), text: `rode the scooter to ${to} (${minutes} min door to door)` });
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
    if (g.kind === 'sleep' || g.kind === 'home' || g.placeId === 'home') return 'home';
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
    if (this.goal?.label) return `${String(this.goal.label).replace(/^./, (x) => x.toLowerCase())} — ${this.placeName(this.goal)}`;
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
  minutesTo(pos, opt = {}) { return Math.max(1, Math.round(this.planTrip(xz(this.pos), xz(pos), this.gameTime(), opt).minutes)); }

  options() {
    const c = this.clock(), out = [];
    const add = (id, label, pos, extra = {}) => out.push({ id, label, minutes: pos ? this.minutesTo(pos) : 0, cost: 0, ...extra });
    const tw = this._shiftToday(), sh = [tw.start, tw.end], off = !tw.workday, place = this.job.place;
    const priceOf = (kind, name) => this._price(kind, { name, placeId: `${kind}:${name}` });
    const workLabel = off ? `Go to ${place} (it's your day off)` : c.hour < sh[1] ? `Go to work at ${place} (shift ${hhmm(sh[0])}–${hhmm(sh[1])})` : `Go to ${place} (your shift is over)`;
    add('work', workLabel, this.workPos, { kind: 'work' });
    add('home', 'Go home and potter about', this.home, { kind: 'home' });
    add('sleep', 'Go home and sleep', this.home, { kind: 'sleep' });
    add('stay', 'Carry on with what you are doing', null, { kind: 'stay' });
    const open = c.hour >= 9.5 && c.hour < 20.5, foodOpen = c.hour >= 10.5 && c.hour < 22.5;
    if (foodOpen) for (const p of this.nearestOf('eat', this.pos, 3)) add(`eat:${p.name}`, `Eat at ${p.name}`, p, { kind: 'eat', cost: p.cost ?? priceOf('eat', p.name) });
    if (c.hour >= 7 && c.hour < 20) for (const p of this.nearestOf('cafe', this.pos, 2)) add(`cafe:${p.name}`, p.name === place ? `Sit down as a customer at ${p.name}` : `Coffee at ${p.name}`, p, { kind: 'cafe', cost: p.cost ?? priceOf('cafe', p.name) });
    if (open) for (const p of this.nearestOf('shop', this.pos, 3)) add(`shop:${p.name}`, `Browse ${p.name}`, p, { kind: 'shop', cost: p.cost ?? priceOf('shop', p.name) });
    if (c.hour >= 10 && c.hour < 23) { const y = this.nearestOf('yatai')[0]; if (y) add('yatai', 'Street food at a yatai stall', y, { kind: 'yatai', cost: this._price('yatai', y) }); }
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
    // trips are physical (a 577 m walk is ~10 game hours): a place he would only reach after it has shut, or in the
    // small hours, is not on offer (a "quick bite" that arrives at 23:30, a stroll that ends past midnight)
    for (let i = out.length - 1; i >= 0; i--) if (tooLate(out[i].kind, c.gameTime, out[i].minutes)) out.splice(i, 1);
    if (this.life) {
      // the life's options (home, care, groceries, errands, calls, visits, meetings): a module option replaces the plain
      // one with the same id (e.g. 'shop:Marukō Supermarket' with his list, paid by the household — no browse price)
      let lo = []; try { lo = this.life.options() || []; } catch (e) { this._warn('life.options', e); }
      const ids = new Map(lo.map((o) => [o.id, o]));
      for (let i = out.length - 1; i >= 0; i--) if (ids.has(out[i].id)) out.splice(i, 1);
      // (a native one — wander's look around a real building or place — is done by this body's own goal: no life flag)
      for (const o of lo) out.push(o.native ? { id: o.id, kind: o.kind, label: o.label, minutes: o.minutes, cost: o.cost } : { id: o.id, kind: o.kind, label: o.label, minutes: o.minutes, cost: o.cost, hours: o.hours, dur: o.dur, life: true, inPlace: !!o.life?.inPlace });
    }
    return out;
  }

  townPlaces() {
    return [...(this.byKind.eat || []).map((p) => `eat:${p.name}`), ...(this.byKind.cafe || []).map((p) => `cafe:${p.name}`), ...(this.byKind.shop || []).map((p) => `shop:${p.name}`)].filter((id) => !/:(undefined|null)$/.test(id));
  }

  /** Turn a Mind choice into a goal. Returns null for an unknown/unavailable option. */
  goalFor(act) {
    const id = String(act?.id ?? act?.choice ?? ''); if (!id) return null;
    if (this.life && id !== 'stay' && id !== 'home' && id !== 'sleep' && id !== 'work') {
      let o = null; try { o = this.life.optionById(id); } catch { o = null; }
      if (o) return this._lifeGoal(o, act);
    }
    const c = this.clock(), tw = this._shiftToday(), sh = [tw.start, tw.end];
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
        const cur = this.goal; if (!cur || cur.kind === 'think' || cur.confined || this.state === 'walking' || this.state === 'riding') return null;
        const dur = cur.kind === 'work' ? Math.min(hours, sh[1] - c.hour) : hours; if (dur < 0.1) return null; // no unpaid overtime
        const base = this._plain(cur);
        return Object.assign(tag({ ...base, duration: dur, paid: true }), { optionId: base.optionId || base.placeId });
      }
      case 'eat': case 'cafe': case 'shop': {
        const arr = this.byKind[verb] || [];
        const p = name ? arr.find((q) => q.name === name) : this.nearestOf(verb)[0]; if (!p) return null;
        return tag(at(p, verb, Math.min(hours, verb === 'shop' ? 1 : 2), { cost: p.cost ?? this._price(verb, { name: p.name, placeId: p.id }) }));
      }
      case 'yatai': { const p = this.nearestOf('yatai')[0]; if (!p) return null; return tag(at(p, 'yatai', Math.min(hours, 0.8), { cost: this._price('yatai', p) })); }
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

  /** A life option → a goal: the place (his home, a real building from places-extra.json, a friend's home, where a
   *  meeting is) or right where he is (a phone call, medicine from the cupboard); the module says how long it takes. */
  _lifeGoal(o, act) {
    const L = o.life || {}, here = this.goal && this.goal.kind !== 'think' && this.state !== 'walking' && this.state !== 'riding' ? this.goal : null;
    const dur = Math.max(1 / 60, Number.isFinite(o.dur) ? o.dur : 0.25);
    let g;
    if (L.inPlace) {
      const base = here ? this._plain(here) : { placeId: 'think', name: null, pos: xz(this.pos), indoors: this.state === 'indoors' };
      g = { placeId: base.placeId, name: base.name, district: base.district || null, pos: xz(base.pos || this.pos), indoors: base.placeId === 'home' ? true : !!base.indoors };
    } else if (L.placeId === 'home' || L.place === 'home') g = { placeId: 'home', name: 'home', pos: xz(this.home), indoors: true };
    else g = { placeId: L.placeId || `life:${o.id}`, name: L.place || null, district: L.pos ? districtName(L.pos.x, L.pos.z) : null, pos: xz(L.pos || this.pos), indoors: L.indoors !== false };
    Object.assign(g, { kind: o.kind, duration: dur, life: true, lifeOpt: o, label: o.label, optionId: o.id, note: act?.note || '', paid: true, cost: 0 });
    // where the browser body acts it out (presence.resident.placeId): home, the place he already is, a town.json place,
    // or a real building / a friend's door by position ('goto:x,z')
    const tp = g.placeId && this.placeById.has(g.placeId) ? g.placeId : null;
    if (g.placeId === 'home') g.browserId = 'home';
    else if (L.inPlace) g.browserId = here ? (here.browserId || (here.optionId === 'sleep' ? 'home' : here.optionId || here.placeId)) : null;
    else if (tp) g.browserId = tp;
    else g.browserId = `goto:${g.pos.x},${g.pos.z}`;
    const BK = { clinic: 'clinic', hospital: 'hospital', pharmacy: 'pharmacy', library: 'library', gym: 'gym', shop: 'grocery', konbini: 'grocery', dropby: 'event', meet: 'event' };
    g.browserKind = BK[o.kind] || (L.indoors === false ? 'stroll' : 'shop');
    // the crowd's key for the same place (a friend's home, the place a meeting is at): they and he are "here" together
    if (o.id.startsWith('visit:')) { const pr = this.life.person?.(o.id.slice(6)); if (pr?.npc != null) g.key = `home:${pr.npc}`; }
    else if (tp) g.key = /^(eat|cafe|shop):/.test(tp) ? `name:${this.placeById.get(tp).name}` : tp;
    return g;
  }

  /** Start doing something now (interrupting what's under way where that's possible). */
  act(action) {
    if (this.goal?.confined) return false; // in hospital / waiting for the ambulance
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
    const n = this.npcById.get(id) ?? this.npcById.get(+id);
    if (!n) return this._virtual(id);
    const s = this.npcAt(n);
    return { id: n.id, name: n.name, occupation: n.occupation?.label || 'Resident', personality: n.personality?.label || '', doing: s.doing, home: n.home?.district || districtName(n.home?.x ?? 0, n.home?.z ?? 0),
      coworker: this._coworker(n), workplace: n.work?.name || null };
  }

  /** A person of the life's registry who is here but is not a town npc (Mr. Sato at the counter, …), or null. */
  _virtual(id) {
    if (!this.life || id == null || this.npcById.has(id) || this.npcById.has(+id)) return null;
    let p = null; try { p = (this.life.presentAt(this.life.ctxNow()) || []).find((x) => x.id === id); } catch { p = null; }
    const r = this.life.person?.(id); if (!r && !p) return null;
    return { id, name: p?.name || r?.name || String(id), occupation: p?.occupation || r?.occupation || 'Resident', personality: '', doing: p?.coworker ? 'working' : 'here', home: 'town', coworker: !!p?.coworker, workplace: p?.coworker ? this.job.place : null, virtual: true };
  }

  /** o: { initiator: 'npc', intent, topic } when they start it (social.wantsToTalk). */
  startChat(npcId, o = {}) {
    const n = this.npcById.get(npcId) ?? this.npcById.get(+npcId) ?? this._virtual(npcId);
    if (this.chat) return !!n && this.chat.id === n.id;
    if (!n || !this._stationary()) return false;
    if (!n.virtual) {
      this.perceive();
      const p = this._free.find((x) => x.id === n.id);
      if (!p || p.dist > 5) return false;
    }
    const t = this.gameTime();
    this.chat = { id: n.id, name: n.name, until: t + CHAT_MAX_H, startT: t, virtual: !!n.virtual, initiator: o.initiator || 'me', intent: o.intent || null };
    if (!n.virtual) {
      this.holds.set(n.id, t + CHAT_MAX_H + 1);
      this._pin = { id: n.id, key: this._placeKey(), pos: xz(this.pos), placeName: this.placeName(this.goal) };
    }
    const ev = { type: 'chatStart', with: n.id, name: n.name, text: o.initiator === 'npc' ? `${n.name} came over to talk` : `started talking with ${n.name}` };
    if (o.initiator === 'npc') Object.assign(ev, { initiator: 'npc', intent: o.intent || null, topic: o.topic || null });
    this.emit(ev);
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
    // …and to the life: the people module reads the conversation line by line (commitments, actions.mjs). Until now only
    // the server's log hook heard the lines, so the deterministic pass saw empty conversations
    try { this.life?.fromBody({ type: 'said', who: id, name: me ? this.name : this.chat.name, text: line }); } catch { /* the life must never break the body */ }
    return true;
  }

  endChat(reason = 'done') {
    const c = this.chat; if (!c) return;
    this.chat = null;
    if (!c.virtual) this.holds.set(c.id, this.gameTime() + 0.05);
    this.talkT = TALK_EVERY;
    this.emit({ type: 'chatEnd', with: c.id, name: c.name, reason, text: `stopped talking with ${c.name}` });
  }

  teleport(place) {
    const g = this.goalFor({ id: place === 'work' ? 'work' : place, hours: 1 }) || this.goalFor({ id: 'home', hours: 1 });
    if (!g) return false;
    if (this.chat) this.endChat('left');
    this._endLife(this.goal, true);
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
    // their own lives (social): away / sick / with Takeshi / a day off. Overrides are as of now (cheap: one map lookup)
    let ov = null;
    if (this.life) { try { ov = this.life.npcOverride(n.id, this._ovT ?? t); } catch { ov = null; } }
    if (ov?.hidden) return home;
    if (ov?.slot) return { key: ov.slot.key || `ov:${n.id}`, kind: ov.slot.kind || 'home', name: ov.slot.name || null, pos: ov.slot.pos || home.pos, indoors: ov.slot.indoors !== false, placeId: ov.slot.placeId };
    if (inRange(h, n.sleepAt ?? 23, n.wakeAt ?? 6.5)) return home;
    const dayOff = (WEEKEND_OFF.has(occ.work) && (dow === 0 || (dow === 6 && n.id % 2 === 0))) || !!ov?.skipWork;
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
    this._ovT = this.gameTime();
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
    if (g.key) return g.key;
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
    const lifeG = !!(g.life || g.confined);
    const bid = g.confined === 'hospital' ? `goto:${xz(g.pos).x},${xz(g.pos).z}` : lifeG ? g.browserId || (g.placeId === 'home' ? 'home' : null) : null;
    const resident = {
      name: this.name, model: this.model, size: 1,
      state: this.state === 'idle' ? 'activity' : this.state,
      kind: kind || 'think', activity: this.activity,
      // placeId: what a watching browser body acts out (life activities map to home / the place he is / a building by position)
      place: this.placeName(g), placeId: g.kind === 'think' || !g.kind ? null : lifeG ? bid : g.optionId === 'sleep' ? 'home' : g.optionId || g.placeId || null,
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
    if (lifeG) {
      // life activities (new fields; older watchers read placeId only): the real option, a label for the citizen card, the
      // building to walk to (goto:x,z) and how to be there
      resident.optionId = g.optionId || null; resident.label = g.label || null;
      if (bid && bid.startsWith('goto:')) resident.target = { x: xz(g.pos).x, z: xz(g.pos).z, kind: g.confined === 'hospital' ? 'hospital' : g.browserKind || 'shop', indoors: g.indoors !== false, name: g.name || null };
    }
    if (g.confined) resident.confined = g.confined;
    const cn = this.chat && this.npcById.get(this.chat.id), chat = this.chat ? { with: this.chat.id, name: this.chat.name, job: cn ? [cn.occupation?.label, cn.work?.name].filter(Boolean).join(' · ') || null : null } : null;
    const bubbles = this.bubbles.slice(-MAX_BUBBLES).map((b) => (this.timeScale > 1 ? { ...b, untilMs: Math.round(Date.now() + (b.untilMs - nowMs) / this.timeScale) } : b));
    const { pos, doing, ...sigRes } = resident;
    const sig = JSON.stringify([sigRes, chat, this.bubbles.slice(-MAX_BUBBLES), this.weather.state]);
    if (sig !== this._sig) { this._sig = sig; this.seq++; }
    const c = this._parts(t);
    // (a test clock running timeScale× faster: watchers get real wall ms and the real seconds per game hour)
    const ts = this.timeScale > 1 ? this.timeScale : 0, wall = ts ? Date.now() : nowMs;
    const clock = { gameTime: r3(t), day: c.day, hour: r3(c.hour), weather: this.weather.state, secondsPerHour: ts ? SECONDS_PER_HOUR / ts : SECONDS_PER_HOUR, serverNow: wall, dow: c.dow, timeStr: hhmm(c.hour) };
    if (this.life) {
      // richer clock for watchers and the observer (the browser keeps reading weather as clear | cloudy | rain)
      try {
        const x = this.life.mindApi.clockExtra(t), w = this.climate || {};
        Object.assign(clock, { date: x.date, season: x.season, holiday: x.holiday || null, tempC: w.tempC ?? x.tempC, precip: w.precip ?? x.precip, sunrise: r3(x.sunrise), sunset: r3(x.sunset) });
      } catch (e) { this._warn('presence.clock', e); }
    }
    return { v: 1, seq: this.seq, clock, resident, chat, bubbles };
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
