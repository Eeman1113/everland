// =====================================================================================================
// Body.js — the resident's body: the one citizen whose life is decided by a Mind (an LLM, via the local
// Groq proxy) instead of Schedule.decide. Everything physical stays in the existing sim — A*, trams, the
// Hana Line, crossings, doors, seats, the beach — so the Mind only ever chooses *what* to do next.
//
//   Resident     orchestrator: creates the citizen, owns the Mind, persistence (every 20 s + on unload),
//                the "time passed while you were away" gap, wages, bills and the conversation plumbing.
//   Body API     what the Mind may call (see src/mind/CONTRACT.md §3): clock, self, perceive, options,
//                act, readBuilding, startChat, say, endChat, npc, teleport, setNeeds.
//
// AgentManager hooks (all guarded by `a.resident`): choose() → resident.goal(), beginActivity() →
// resident.onBegin(), nextActivity() → resident.onEnd(), tram / Hana boarding → resident.event().
// Local only: on the static site /api/brain is missing, so no resident is ever created.
// =====================================================================================================
import * as THREE from 'three';
import { DISTRICTS, DISTRICT_INFO } from '../data/layout.js';
import { PERSONALITIES, CHARACTER_MODELS } from '../data/citizens.js';
import { ACTIVITY_LABEL, beachAppeal } from '../simulation/Schedule.js';
import * as llm from './llm.js';
import { Mind } from './Mind.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const JOB = { title: 'Café staff', shift: [7, 16], daysOff: [0, 3], wagePerHour: 1100 };
const MAX_GAP_H = 24 * 7;           // never fast-forward the town more than a week
const PAUSE_H = 0.08;              // one "thinking" beat (≈ 2.4 real seconds)
const PAUSES_BEFORE_HABIT = 3;     // then fall back to the usual routine for one step
const SAVE_EVERY = 20;             // real seconds
const TALK_EVERY = 25;             // real seconds between attempts to start a conversation
const CHAT_MAX_H = 1.2;            // safety: a conversation never holds people longer than this (game h)
const WALK_MS = 1.9;               // walking speed (m/s, real time)
const SCOOTER_MIN_M = 80;          // local brain: trips shorter than this are walked even with a scooter at home
const DEBUG_HOLD_MS = 4 * 60e3;    // debugTravel / debugRide: the watched feed may not redirect them for this long
const debugOk = () => { try { return !!import.meta.env?.DEV || /[?&]debug\b/.test(location.search); } catch { return false; } };
const PRICE = { eat: [600, 1400], cafe: [450, 650], shop: [500, 3000], yatai: [350, 600], kiosk: [300, 300] };
const PAID = new Set(['eat', 'cafe', 'shop', 'yatai', 'kiosk']);
const OPTION_KINDS = { work: 'work', home: 'home', sleep: 'sleep', yatai: 'yatai', bench: 'bench', square: 'square', park: 'park', shrine: 'shrine', garden: 'garden', river: 'river', beach: 'beach', stay: 'stay' };

const hashStr = (t) => { let h = 2166136261; for (const c of String(t)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const priceOf = (kind, name) => { const p = PRICE[kind]; if (!p) return 0; const k = (hashStr(name || kind) % 1000) / 1000; return Math.round((p[0] + (p[1] - p[0]) * k) / 10) * 10; };
const hhmm = (h) => { const m = Math.round((((h % 24) + 24) % 24) * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

export function districtName(x, z) {
  for (const d of DISTRICTS) {
    if (d.circle && Math.hypot(x - d.circle[0], z - d.circle[1]) < d.circle[2]) return d.name;
    if (d.rect && x > d.rect[0] && x < d.rect[2] && z > d.rect[1] && z < d.rect[3]) return d.name;
  }
  return 'the edge of town';
}

export class Resident {
  /** Is the local brain server running? (false on the static site — then nothing here ever runs) */
  static async probe() {
    if (!(await llm.brainAvailable())) return null;
    const saved = await llm.loadState();
    return { saved: saved && saved.v === 1 ? saved : null };
  }

  /** How far the town's clock should move on: the real time since the resident was last saved. */
  static gapHours(saved, secondsPerHour, timeScale) {
    const at = saved?.body?.savedAt; if (!at) return 0;
    const real = Math.max(0, Date.now() - at) / 1000;
    return Math.min(MAX_GAP_H, (real * timeScale) / secondsPerHour);
  }

  constructor(game, saved) {
    this.game = game; this.mgr = game.agents; this.world = game.world; this.saved = saved;
    this.mind = null; this.ready = false; this.pauses = 0; this.forced = null;
    this.saveT = SAVE_EVERY; this.talkT = 8; this.bubbles = new Map(); this.workAcc = 0;
    this.chat = null; this.lastDay = null;
  }

  // ------------------------------------------------------------------ birth / rebirth
  /** Create the citizen now (habit mode) and wake the Mind asynchronously. */
  spawn(gapHours = 0) {
    const P = this.world.pois, sb = this.saved?.body || {};
    // home: a house in Kita Residential (stable across sessions)
    const kita = P.home.map((h, i) => [h, i]).filter(([h]) => h.pos.x > -104 && h.pos.x < -28 && h.pos.z > -80 && h.pos.z < -36);
    const homeIdx = sb.homeIdx ?? (kita.length ? kita[Math.floor(kita.length * 0.37)][1] : 0);
    const home = P.home[homeIdx] || P.home[0];
    // work: Kissa Komorebi if the shōtengai has it, otherwise the nearest café, otherwise a restaurant
    // (by name first, among cafés and eateries alike: a resident keeps their job even if the town gains new cafés)
    const want = sb.cafeName || 'Kissa Komorebi';
    const cafe = [...(P.cafe || []), ...(P.food || [])].find((c) => c.name === want) || P.cafe[0] || P.food[0];
    this.homeIdx = homeIdx; this.cafeName = cafe?.name || 'the café';
    // the job follows the real workplace (the shōtengai may have no café left: then it's a counter at a ramen-ya)
    const isCafe = !!cafe && P.cafe.includes(cafe);
    this.job = { ...JOB, title: isCafe ? 'Café staff' : 'Counter staff', kindOfPlace: isCafe ? 'a little kissa (coffee house)' : 'a small restaurant' };
    this.agent = this.mgr.addResident({
      uid: 'resident', status: 'employed', age: sb.age ?? 40, name: sb.name || 'New resident',
      occupation: { id: 'resident', label: this.job.title, work: isCafe ? 'cafe' : 'food', shift: JOB.shift, weight: 0 },
      personality: PERSONALITIES.find((p) => p.id === 'social'),
      model: sb.model || 'character-female-c',
      home, workPoi: cafe, workSpot: cafe ? this.mgr.keeperSpot(cafe) : null,
      sleepAt: 23, wakeAt: 6.2, homeBy: 21, lunchAt: 12.2, size: 1, umbrellaColor: 5,
      frontKeeper: true, // works out front: greeting passers-by, wiping the tables, in view (set before the first placement)
    }, this);
    if (sb.needs) Object.assign(this.agent.needs, sb.needs);
    this.mgr.resident = this;
    this.gapHours = gapHours;
    this.wake();
    addEventListener('beforeunload', () => this.flush(true));
    addEventListener('pagehide', () => this.flush(true));
    return this.agent;
  }

  async wake() {
    try {
      const mind = new Mind({ llm, body: this });
      await mind.init(this.saved?.mind || null, { realGapMs: this.saved?.body?.savedAt ? Date.now() - this.saved.body.savedAt : 0, gameGapHours: this.gapHours });
      this.mind = mind; this.ready = true;
      this.applyProfile();
      // hand over from habit: whatever routine they were placed in ends now, so their own choices take over
      const a = this.agent; if ((a.state === 'activity' || a.state === 'indoors') && !a.llmChat) a.until = Math.min(a.until, this.mgr.gameTime + 0.02);
      llm.log(`${this.clock().dayName} ${this.clock().timeStr} — [body] ${this.agent.name} is awake in the world (gap ${this.gapHours.toFixed(1)} game h)`);
      this.flush();
    } catch (e) { console.warn('[resident] mind failed to wake; living on habit', e); }
  }

  applyProfile() {
    const p = this.mind?.profile?.(); if (!p) return;
    const a = this.agent;
    if (p.name && a.name !== p.name) a.name = p.name;
    if (!this.saved?.body?.model || this.modelFor !== p.gender) {
      // a look of their own: a model from the matching set, fixed for life
      const set = CHARACTER_MODELS.filter((m) => m !== 'character-worker' && (p.gender === 'male' ? m.includes('-male-') : p.gender === 'female' ? m.includes('-female-') : true));
      const model = this.saved?.body?.model && set.includes(this.saved.body.model) ? this.saved.body.model : set[hashStr(p.name || 'r') % set.length];
      this.modelFor = p.gender;
      if (model && model !== a.model) { a.model = model; if (a.view) { this.mgr.views.release(a.view); a.view = null; this.mgr.viewTimer = 0; } }
    }
  }

  // ------------------------------------------------------------------ persistence
  snapshot() {
    const a = this.agent, c = this.clock();
    return { v: 1, mind: this.ready ? this.mind.serialize() : this.saved?.mind || null,
      body: { savedAt: Date.now(), gameTime: c.gameTime, day: c.day, hour: c.hour, name: a.name, model: a.model, homeIdx: this.homeIdx, cafeName: this.cafeName, needs: { ...a.needs } } };
  }
  flush(unload = false) {
    if (!this.agent) return;
    let s; try { s = this.snapshot(); } catch (e) { console.warn('[resident] snapshot failed', e); this.saveT = 5; return; }
    if (unload) { llm.saveStateBeacon(s); return; }
    if (this.saving) return; // one save in flight at a time
    this.saving = true;
    llm.saveState(s).then((ok) => { if (!ok) { console.warn('[resident] save failed — retrying in 5 s'); this.saveT = 5; } else this.lastSaved = Date.now(); })
      .finally(() => { this.saving = false; });
  }

  // ------------------------------------------------------------------ per tick (from AgentManager.tick)
  tick(dt, dh) {
    const a = this.agent; if (!a) return;
    // days off are days off (habit included); wages only for time on shift on a workday
    const c = this.clock(), workday = !JOB.daysOff.includes(c.dow), onShift = workday && c.hour >= JOB.shift[0] - 0.5 && c.hour <= JOB.shift[1] + 0.25;
    if (!workday && c.hour >= 5) a.doneWork = true;
    if (onShift && a.activity === 'work' && (a.state === 'activity' || a.state === 'indoors')) {
      this.workAcc += dh;
      if (this.workAcc >= 0.5) { const h = this.workAcc; this.workAcc = 0; this.event({ type: 'earned', amount: Math.round(h * JOB.wagePerHour), hours: h, text: `earned ¥${Math.round(h * JOB.wagePerHour)} for ${h.toFixed(1)} h at ${this.cafeName}` }); }
    }
    // bubbles fade after their time; a line said in passing survives the sim clearing chat text on a goal change
    const now = performance.now();
    for (const [id, b] of this.bubbles) {
      const x = this.byId(id);
      if (now > b.until || !x) { if (x && x.chatText === b.text) { x.chatText = null; x.speaking = false; x.mindBubble = false; } this.bubbles.delete(id); }
      else if (x === a && !this.chat && x.chatText !== b.text && !x.chatWith) { x.chatText = b.text; x.mindBubble = true; }
    }
    // conversations: keep both turned to each other; never longer than CHAT_MAX_H
    if (this.chat) {
      const b = this.chat.b;
      if (!a.llmChat || !b || b.chatWith !== a || this.mgr.gameTime > this.chat.until) this.endChat('timeout');
    } else if (this.ready && (this.talkT -= dt) <= 0) {
      this.talkT = TALK_EVERY * (0.7 + Math.random() * 0.6);
      if ((a.state === 'activity' || a.state === 'waiting') && a.ghost <= 0 && !a.chatWith) {
        this.perceive(); const near = this._free.filter((n) => n.dist < 4);
        if (near.length) {
          try { const id = this.mind.maybeTalk?.(near); if (id != null && !this.chat) this.startChat(id); } catch (e) { console.warn('[resident] maybeTalk', e); }
        }
      }
    }
    if (this.ready) { try { this.mind.update(dt); } catch (e) { console.warn('[resident] mind.update', e); } }
    this.followTravelMode(a);
    if ((this.saveT -= dt) <= 0) { this.saveT = SAVE_EVERY; this.flush(); }
    // midnight: a new day (the Mind charges rent / reflects on its own clock)
    if (this.lastDay !== this.mgr.day) { this.lastDay = this.mgr.day; }
  }

  event(ev) { if (!this.ready) return; try { this.mind.onEvent(ev); } catch (e) { console.warn('[resident] onEvent', e); } }

  // ------------------------------------------------------------------ AgentManager hooks
  /** The next goal for the resident: the Mind's choice, a short pause while it thinks, or habit (null). */
  goal(a, hour) {
    if (!this.ready) return null;
    let act = this.forced; this.forced = null;
    if (!act) { try { act = this.mind.nextAction(); } catch (e) { console.warn('[resident] nextAction', e); act = null; } }
    if (act) {
      const g = this.goalFor(act, a);
      if (g) { this.pauses = 0; return g; }
    }
    if (++this.pauses > PAUSES_BEFORE_HABIT) { this.pauses = 0; this.event({ type: 'habit', text: 'fell back on routine' }); return null; }
    // a beat to think: carry on with what they are doing (indoors stays indoors), or stand still a moment
    const cur = a.goal;
    if (cur && cur.poi && (a.state === 'activity' || a.state === 'indoors') && cur.kind !== 'commute' && !(cur.kind === 'work' && hour >= JOB.shift[1])) return { ...cur, duration: PAUSE_H, paid: true };
    return { kind: 'think', poi: { pos: a.pos.clone() }, duration: PAUSE_H };
  }

  onBegin(a, g) {
    if (g.kind === 'think') return;
    // the bill, once per visit
    if (PAID.has(g.kind) && !g.paid) {
      g.paid = true;
      const cost = g.cost ?? priceOf(g.kind, g.poi?.name);
      if (cost) this.event({ type: 'paid', amount: cost, kind: g.kind, place: this.placeName(g), text: `paid ¥${cost} at ${this.placeName(g)}` });
    }
    this.event({ type: 'activityStart', kind: g.kind, id: g.optionId || null, place: this.placeName(g), cost: g.cost || 0, text: `${ACTIVITY_LABEL[g.kind] || g.kind} — ${this.placeName(g)}` });
    if (g.read) {
      const info = this.readBuilding(g.read);
      if (info) this.event({ type: 'read', project: info, text: `looked around ${info.name} (${info.district})` });
    }
  }

  onEnd(a) {
    const g = a.goal; if (!g || g.kind === 'think') return;
    this.event({ type: 'activityEnd', kind: g.kind, place: this.placeName(g), text: `finished: ${ACTIVITY_LABEL[g.kind] || g.kind}` });
  }

  onArrived(a) { const g = a.goal; if (g && g.kind !== 'think') this.event({ type: 'arrived', place: this.placeName(g), text: `arrived at ${this.placeName(g)}` }); }

  // ------------------------------------------------------------------ Body API (for the Mind)
  clock() {
    const m = this.mgr, h = m.hour, w = this.game.weather?.state || m.weatherName || 'clear';
    const daylight = h < 5 || h >= 21 ? 'night' : h < 11 ? 'morning' : h < 14 ? 'noon' : h < 18 ? 'afternoon' : 'evening';
    return { gameTime: m.gameTime, day: m.day, dow: m.day % 7, dayName: DAY_NAMES[m.day % 7], hour: h, timeStr: hhmm(h), weather: w, daylight };
  }

  self() {
    const a = this.agent, hp = a.home.pos;
    return {
      name: a.name,
      home: `a small house in ${districtName(hp.x, hp.z)} (north-west of the station)`,
      job: { title: this.job.title, place: this.cafeName, placeKind: this.job.kindOfPlace, where: 'the shōtengai market street', shift: [...JOB.shift], daysOff: [...JOB.daysOff], wagePerHour: JOB.wagePerHour },
      look: a.model,
    };
  }

  placeName(g) {
    if (!g) return 'somewhere';
    const p = g.poi || {};
    if (g.kind === 'sleep' || g.kind === 'home') return 'home';
    if (g.kind === 'work') return this.cafeName;
    if (g.beach) return 'the beach';
    if (p.name) return p.name;
    if (p.project) return `${p.project.name}${p.project.description ? '' : ''}`;
    if (p.archive) return 'the Community Centre';
    const where = p.pos ? districtName(p.pos.x, p.pos.z) : '';
    return { square: 'the central square', park: 'Sakura Linear Park', shrine: 'the shrine on the hill', garden: 'the koi garden', river: 'the riverside', bench: `a bench (${where})`, yatai: `a street-food stall (${where})`, think: where }[g.kind] || where || 'somewhere';
  }

  perceive() {
    const a = this.agent, m = this.mgr, c = this.clock();
    let doing;
    if (this.chat) doing = `talking with ${this.chat.b.name}`;
    else if (a.state === 'riding') doing = a.sky ? 'riding the Hana Line' : `riding the tram (line ${a.tram?.line || 1}) to ${a.rideTo?.name || 'the next stop'}`;
    else if (a.state === 'waiting') doing = a.activity === 'tram' ? `waiting for the tram at ${a.waitFor?.from?.name || 'the stop'}` : a.activity === 'hana' ? 'waiting on a Hana Line platform' : 'waiting';
    else if (a.state === 'walking') doing = a.blocked ? 'waiting at a level crossing' : `${a.ride === 'scooter' ? 'riding the scooter' : 'walking'} to ${this.placeName(a.goal)}`;
    else if (a.goal?.kind === 'think') doing = 'standing still for a moment';
    else doing = `${(ACTIVITY_LABEL[a.activity] || a.activity || 'idle').toLowerCase()} — ${this.placeName(a.goal)}`;
    const where = a.state === 'indoors' || (a.state === 'activity' && a.goal?.kind !== 'think') ? `${this.placeName(a.goal)}, ${districtName(a.pos.x, a.pos.z)}` : districtName(a.pos.x, a.pos.z);
    // people around (who you could actually talk to)
    const nearby = [];
    if (a.state !== 'indoors' && a.state !== 'riding') {
      for (const b of m.agents) {
        if (b === a || !b.visibleInWorld) continue;
        const d = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z); if (d > 8) continue;
        nearby.push({ id: b.id, name: b.name, occupation: b.occupation.label, doing: m.describe(b).activity, dist: +d.toFixed(1), coworker: !!a.workPoi && b.workPoi === a.workPoi,
          known: !!this.mind?.knows?.(b.id), free: (b.state === 'activity' || b.state === 'waiting') && !b.chatWith && b.ghost <= 0 });
      }
      nearby.sort((p, q) => p.dist - q.dist); nearby.length = Math.min(nearby.length, 6);
    }
    // notable things
    const sights = [];
    if (c.weather === 'rain') sights.push(a.state === 'indoors' ? 'rain against the windows' : 'rain, umbrellas everywhere');
    const tr = this.game.transport;
    for (const s of this.world.pois.tramStop) if (Math.hypot(s.pos.x - a.pos.x, s.pos.z - a.pos.z) < 30 && tr?.tramAt(s.id)) sights.push(`a tram waiting at ${s.name}`);
    if (tr?.train?.dwelling && Math.hypot(a.pos.x, a.pos.z + 72) < 45) sights.push('a train standing at Everland Station');
    if (a.blocked) sights.push('the crossing bells ringing, a train coming');
    const pb = this.world.projectBuildings.map((b) => [b, Math.hypot(b.door.x - a.pos.x, b.door.z - a.pos.z)]).filter(([, d]) => d < 16).sort((p, q) => p[1] - q[1]).slice(0, 2);
    for (const [b] of pb) sights.push(`the ${DISTRICT_INFO[b.district]?.name || ''} building "${b.project.name}"`);
    if (c.hour > 17.6 && c.hour < 18.8 && c.weather !== 'rain') sights.push('the sky turning gold');
    this._free = nearby.filter((n) => n.free).map(({ free, ...n }) => n);
    return { where, doing, state: a.state, busy: this.busy(), needs: { ...a.needs }, nearby: nearby.map(({ free, ...n }) => n), sights: sights.slice(0, 5) };
  }

  busy() { const a = this.agent; return a.state === 'walking' || a.state === 'waiting' || a.state === 'riding' || !!this.chat || this.mgr.gameTime < a.until - 1e-3; }

  /** Travel estimate in game minutes (the town's clock runs ~2 game min per real second). */
  minutesTo(pos) {
    const a = this.agent, d = Math.hypot(pos.x - a.pos.x, pos.z - a.pos.z);
    const real = d > 60 ? d * 0.6 / WALK_MS + 25 : d / WALK_MS; // the tram/Hana Line roughly halves long trips (+ waiting)
    return Math.max(1, Math.round((real / this.game.dayNight.secondsPerHour) * 60));
  }

  options() {
    const a = this.agent, P = this.world.pois, c = this.clock(), out = [];
    const near = (arr, n = 1) => [...arr].filter((p) => p?.pos).sort((p, q) => p.pos.distanceToSquared(a.pos) - q.pos.distanceToSquared(a.pos)).slice(0, n);
    const add = (id, label, pos, extra = {}) => out.push({ id, label, minutes: pos ? this.minutesTo(pos) : 0, cost: 0, ...extra });
    const sh = JOB.shift, off = JOB.daysOff.includes(c.dow);
    const workLabel = off ? `Go to ${this.cafeName} (it's your day off)` : c.hour < sh[1] ? `Go to work at ${this.cafeName} (shift ${hhmm(sh[0])}–${hhmm(sh[1])})` : `Go to ${this.cafeName} (your shift is over)`;
    if (this.cafeName) add('work', workLabel, a.workPoi?.pos, { kind: 'work' });
    add('home', 'Go home and potter about', a.home.pos, { kind: 'home' });
    add('sleep', 'Go home and sleep', a.home.pos, { kind: 'sleep' });
    add('stay', 'Carry on with what you are doing', null, { kind: 'stay' });
    const open = c.hour >= 9.5 && c.hour < 20.5, foodOpen = c.hour >= 10.5 && c.hour < 22.5;
    if (foodOpen) for (const p of near(P.food, 3)) add(`eat:${p.name}`, `Eat at ${p.name}`, p.pos, { kind: 'eat', cost: priceOf('eat', p.name) });
    if (c.hour >= 7 && c.hour < 20) for (const p of near(P.cafe, 2)) add(`cafe:${p.name}`, p === a.workPoi ? `Sit down as a customer at ${p.name}` : `Coffee at ${p.name}`, p.pos, { kind: 'cafe', cost: priceOf('cafe', p.name) });
    if (open) for (const p of near(P.shop, 3)) add(`shop:${p.name}`, `Browse ${p.name}`, p.pos, { kind: 'shop', cost: priceOf('shop', p.name) });
    if (c.hour >= 10 && c.hour < 23) { const y = near(P.yatai)[0]; if (y) add('yatai', 'Street food at a yatai stall', y.pos, { kind: 'yatai', cost: 450 }); }
    for (const k of ['bench', 'square', 'park', 'shrine', 'garden', 'river']) {
      const p = near(P[k])[0]; if (!p) continue;
      const lbl = { bench: 'Sit on a bench nearby', square: 'Hang out in the central square', park: 'Walk in Sakura Linear Park', shrine: 'Visit the shrine on the hill', garden: 'Watch the koi in the garden', river: 'Sit by the river' }[k];
      add(k, lbl, p.pos, { kind: k });
    }
    if (P.beach?.length && beachAppeal(c.hour, c.dow, c.weather) > 0.05) { const b = near(P.beach)[0]; add('beach', 'Go to the beach', b.pos, { kind: 'beach' }); }
    // the town's buildings: two close by, two further afield (rotating every game hour)
    const pois = P.factory.filter((f) => f.project);
    const close = near(pois, 2);
    const seed = Math.floor(c.gameTime), far = pois.filter((p) => !close.includes(p));
    for (let k = 0; k < 2 && far.length; k++) close.push(far[(hashStr(seed + ':' + k) % far.length)]);
    for (const p of close) add(`visit:${p.project.name}`, `Look around "${p.project.name}" (${DISTRICT_INFO[this.buildingDistrict(p)]?.name || 'a building in town'})`, p.pos, { kind: 'visit' });
    return out;
  }

  /** Every eatery, café and shop that really exists on the shōtengai, as option ids (for planning ahead). */
  townPlaces() {
    const P = this.world.pois;
    return [...P.food.map((p) => `eat:${p.name}`), ...P.cafe.map((p) => `cafe:${p.name}`), ...P.shop.map((p) => `shop:${p.name}`)].filter((id) => !id.endsWith(':undefined'));
  }

  buildingDistrict(poi) { return this.world.projectBuildings.find((b) => b.project === poi.project)?.district; }

  /** Turn a Mind choice into a sim goal. Returns null for an unknown/unavailable option. */
  goalFor(act, a = this.agent) {
    const id = String(act?.id ?? act?.choice ?? ''); if (!id) return null;
    const P = this.world.pois, m = this.mgr, c = this.clock();
    const hours = Math.max(0.15, Math.min(10, +act.hours || 1));
    const [verb, ...rest] = id.split(':'), name = rest.join(':');
    const nearest = (arr) => [...(arr || [])].filter((p) => p?.pos).sort((p, q) => p.pos.distanceToSquared(a.pos) - q.pos.distanceToSquared(a.pos))[0];
    const tag = (g) => (g ? Object.assign(g, { optionId: id, note: act.note }) : null);
    switch (verb) {
      case 'work': {
        if (!a.workPoi) return null;
        const left = c.hour < JOB.shift[1] ? JOB.shift[1] - Math.max(c.hour, JOB.shift[0]) : hours;
        const spot = m.claim(a, a.workSpot?.x ?? a.workPoi.pos.x, a.workSpot?.z ?? a.workPoi.pos.z, 'work');
        return tag({ kind: 'work', poi: a.workPoi, spot: spot ? new THREE.Vector3(spot.x, 0, spot.z) : a.workSpot, duration: Math.max(0.3, Math.min(hours, left || hours)) });
      }
      case 'home': return tag({ kind: 'home', poi: a.home, duration: hours });
      case 'sleep': {
        const wake = (act.wakeAt ?? 6.2), until = c.hour < wake ? wake - c.hour : 24 - c.hour + wake;
        return tag({ kind: 'sleep', poi: a.home, duration: Math.min(hours > 1 ? hours : until, 12) });
      }
      case 'stay': {
        const cur = a.goal; if (!cur || cur.kind === 'think' || !cur.poi) return null;
        const dur = cur.kind === 'work' ? Math.min(hours, JOB.shift[1] - c.hour) : hours; if (dur < 0.1) return null; // no unpaid overtime
        return tag({ ...cur, duration: dur, paid: true });
      }
      case 'eat': case 'cafe': case 'shop': {
        const arr = P[verb === 'eat' ? 'food' : verb]; const p = (name && arr.find((q) => q.name === name)) || (!name && nearest(arr)); if (!p) return null;
        return tag({ kind: verb, poi: p, duration: Math.min(hours, verb === 'shop' ? 1 : 2), cost: priceOf(verb, p.name) });
      }
      case 'yatai': { const p = nearest(P.yatai); if (!p) return null; return tag(m.stallGoal(a, { kind: 'yatai', poi: p, duration: Math.min(hours, 0.8), cost: 450 })); }
      case 'bench': { const p = nearest(P.bench); if (!p) return null; return tag(m.benchGoal(a, { kind: 'bench', poi: p, duration: hours })); }
      case 'square': return tag({ kind: 'square', poi: P.square[a.id % P.square.length], duration: hours });
      case 'park': case 'shrine': case 'garden': case 'river': { const p = nearest(P[verb]); if (!p) return null; return tag({ kind: verb, poi: p, duration: hours }); }
      case 'beach': { const b = nearest(P.beach); if (!b) return null; a.beachUntil = m.gameTime + hours; const g = m.beachLife?.goal(a, { kind: 'beach', poi: b, duration: hours }, m); return tag(g ? { ...g, duration: Math.min(hours, g.duration * 1.5) } : null); }
      case 'visit': {
        const p = P.factory.find((f) => f.project?.name === name); if (!p) return null;
        const spot = p.spots?.[a.id % (p.spots.length || 1)] || p.pos;
        return tag({ kind: 'stroll', poi: p, spot: spot.clone(), duration: Math.min(hours, 1), read: name });
      }
      case 'goto': {
        // a watched resident's life activity at a real building or a friend's door, by position ('goto:x,z'):
        // walk to its door and go in (clinic, hospital, pharmacy, groceries, library, gym, a visit), or stand there
        const [x, z] = name.split(',').map(Number); if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
        const tg = act.target || {}, KIND = new Set(['clinic', 'hospital', 'pharmacy', 'grocery', 'library', 'gym', 'event', 'shop', 'stroll']);
        const kind = KIND.has(tg.kind) ? tg.kind : 'shop';
        return tag({ kind, poi: { pos: new THREE.Vector3(x, 0, z), name: tg.name || null }, indoors: tg.indoors !== false && kind !== 'stroll', duration: Math.min(hours, 12) });
      }
      default: return null;
    }
  }

  /** Start doing something now (interrupting what's under way where that's possible). */
  act(action) {
    const a = this.agent;
    if (this.debugUntil && Date.now() < this.debugUntil) return false; // a debug trip under way (debugTravel / debugRide)
    // mid-journey (riding, boarding, on a raised Hana platform, a scripted step) the trip has to finish first
    if (a.state === 'riding' || a.plat || a.scripted || (a.state === 'walking' && a.then !== 'arrive') || (a.state === 'waiting' && a.activity !== 'tram')) return false;
    if (!this.goalFor(action, a)) return false; // validate (cheap; rebuilt in goal())
    this.forced = action;
    if (this.chat) this.endChat('left');
    if (a.state === 'activity' || a.state === 'indoors') a.until = this.mgr.gameTime; // nextActivity on the next tick
    else if (a.state === 'waiting' || a.state === 'idle') { a.legs = []; a.waitFor = null; a.state = 'idle'; a.slot = null; }
    else if (a.state === 'walking') { this.mgr.travel(a, this.goal(a, this.mgr.hour) || a.goal); }
    return true;
  }

  readBuilding(projectName) {
    const b = this.world.projectBuildings.find((q) => q.project.name === projectName);
    const f = !b && this.world.factories.find((q) => q.project.name === projectName || q.project.repo === projectName);
    const p = b?.project || f?.project; if (!p) return null;
    return { name: p.name, district: DISTRICT_INFO[b?.district]?.name || 'Industrial District', description: p.description || null, language: p.language || null,
      topics: p.topics || [], created: p.created || p.year || null, website: p.website || null };
  }

  byId(id) { return id === 'me' ? this.agent : this.mgr.agents.find((x) => x.id === id) || null; }

  npc(id) {
    const b = this.byId(id); if (!b || b === this.agent) return null;
    return { id: b.id, name: b.name, occupation: b.occupation.label, personality: b.personality.label, doing: this.mgr.describe(b).activity, home: districtName(b.home?.pos?.x ?? 0, b.home?.pos?.z ?? 0),
      coworker: !!this.agent.workPoi && b.workPoi === this.agent.workPoi, workplace: b.workPoi?.name || b.workPoi?.project?.name || null };
  }

  startChat(npcId) {
    const a = this.agent, b = this.byId(npcId), m = this.mgr;
    if (this.chat) return this.chat.b === b;
    if (!b || b === a || b.chatWith || !b.visibleInWorld || !a.visibleInWorld) return false;
    if (!['activity', 'waiting'].includes(b.state) || !['activity', 'waiting'].includes(a.state)) return false;
    if (Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z) > 5) return false;
    m.endChat(a);
    a.chatWith = b; b.chatWith = a; a.llmChat = b.llmChat = true; a.speaking = b.speaking = false;
    a.chatUntil = b.chatUntil = m.gameTime + CHAT_MAX_H + 1; // the sim's own chat timer never ends it; we do
    a.restYawChat = a.yaw; b.restYawChat = b.yaw;
    const yab = Math.atan2(b.pos.x - a.pos.x, b.pos.z - a.pos.z), wrap = (x) => Math.atan2(Math.sin(x), Math.cos(x));
    if (!a.sitting) a.yaw = yab; else a.yaw += wrap(yab - a.yaw) * 0.25;
    if (!b.sitting) b.yaw = yab + Math.PI; else b.yaw += wrap(yab + Math.PI - b.yaw) * 0.25;
    this.chat = { b, until: m.gameTime + CHAT_MAX_H };
    this.event({ type: 'chatStart', with: b.id, name: b.name, text: `started talking with ${b.name}` });
    return true;
  }

  say(who, text, seconds = 4) {
    const x = this.byId(who); if (!x || !text) return false;
    if (x !== this.agent && this.chat?.b !== x) return false; // a townsperson only speaks inside the current conversation
    const line = String(text).replace(/\s+/g, ' ').trim().slice(0, 120); if (!line) return false;
    if (this.chat) { const other = x === this.agent ? this.chat.b : this.agent; if (other.llmChat) { other.speaking = false; other.chatText = null; this.bubbles.delete(other.id); } }
    x.chatText = line; x.speaking = !!this.chat; x.mindBubble = true;
    this.bubbles.set(x.id, { text: line, until: performance.now() + Math.max(2.5, Math.min(9, seconds)) * 1000 });
    return true;
  }

  endChat(reason = 'done') {
    const a = this.agent, c = this.chat; if (!c) return;
    this.chat = null;
    for (const x of [a, c.b]) { if (!x) continue; x.llmChat = false; if (x.mindBubble) { x.chatText = null; x.speaking = false; x.mindBubble = false; } this.bubbles.delete(x.id); }
    if (a.chatWith) this.mgr.endChat(a); else if (c.b?.chatWith === a) this.mgr.endChat(c.b);
    if (c.b) { c.b.until = Math.max(c.b.until, this.mgr.gameTime + 0.05); }
    this.talkT = TALK_EVERY;
    this.event({ type: 'chatEnd', with: c.b?.id, name: c.b?.name, reason, text: `stopped talking with ${c.b?.name}` });
  }

  teleport(place, extra = null) {
    const a = this.agent, m = this.mgr;
    const g = this.goalFor({ ...(extra || {}), id: place === 'work' ? 'work' : place, hours: 1 }, a) || this.goalFor({ id: 'home', hours: 1 }, a);
    if (!g) return false;
    if (this.chat) this.endChat('left');
    a.path = null; a.legs = []; a.tram = null; a.sky = null; a.plat = null; a.scripted = false; a.waitFor = null;
    const d = m.destFor(a, g); a.pos.set(d.x, 0, d.z); a.prev.copy(a.pos);
    if (a.view) { m.views.release(a.view); a.view = null; }
    g.paid = true; m.beginActivity(a, g);
    return true;
  }

  // ------------------------------------------------------------------ the scooter (AgentManager draws it)
  /** Do they own a scooter? Local: the Mind's possessions. Watched: the feed's travel legs / possessions. Latches. */
  hasScooter() {
    if (this._ownsScooter) return true;
    const pr = this.mind?.p?.resident || this.presence?.resident; // (watched: the latest presence feed)
    const own = this.debugMode === 'scooter' || this.travelMode === 'scooter' || !!this.mind?.owns?.('scooter')
      || !!pr?.possessions?.some?.((x) => (x?.id ?? x) === 'scooter');
    return (this._ownsScooter = own);
  }

  /** Does the trip to `dest` go by scooter? (AgentManager.travel asks; true → the A* route at scooter pace.)
   *  Watched: whatever the server's current leg says (`this.travelMode`, set by Watcher.js from the presence legs).
   *  Local: they own one and it's further than SCOOTER_MIN_M. A debug override (debugTravel) wins over both. */
  rideScooter(a, dest) {
    const d = Math.hypot(dest.x - a.pos.x, dest.z - a.pos.z); if (d < 20) return false;
    if (this.debugMode) return this.debugMode === 'scooter';
    if (this.url) return this.travelMode === 'scooter'; // watching a hosted resident: the server decides
    return d >= SCOOTER_MIN_M && !!this.mind?.owns?.('scooter');
  }

  /** Step multiplier while on the scooter. Watched: 1 — Watcher.js already sets a.speed to scooter pace from the
   *  server's leg (so it isn't applied twice); local / debug trips: AgentManager's SCOOTER_MUL (null → default). */
  scooterPace() { return this.url && !this.debugMode ? 1 : null; }

  /** Watched: the feed may say "scooter" after the walk was already planned (or while waiting at a stop): get on. */
  followTravelMode(a) {
    if (a.patient && (a.state === 'activity' || a.state === 'indoors')) { a.patient = false; if (this.debugMode === 'ride') this.debugMode = null; } // a debug ride is over
    if (!this.url || this.travelMode !== 'scooter' || this.debugMode || a.ride === 'scooter') return;
    if (a.state === 'walking' && a.then === 'arrive' && !a.scripted && !a.hop && !a.legs?.length) a.ride = 'scooter';
    else if (a.state === 'waiting' && (a.activity === 'tram' || a.activity === 'bus')) this.mgr.abandonWait(a); // walks on → the line above
  }

  // ------------------------------------------------------------------ dev-only hooks (vite dev, or ?debug)
  /** __lala.resident.debugTravel('scooter' | 'walk' | null, optionId?) — force the travel mode (null = back to normal)
   *  and, with a mode, send them on a trip now (default: the furthest place on their options list). */
  debugTravel(mode = 'scooter', optionId = null) {
    if (!debugOk()) return 'dev only';
    const a = this.agent, m = this.mgr; if (!a) return 'no resident';
    this.debugMode = mode || null; if (!mode) { this.debugUntil = 0; return 'travel mode back to normal'; }
    if (a.state === 'riding' || a.plat) return 'on a train / tram: try again when they are off';
    const opts = this.options().filter((o) => o.id !== 'stay' && o.id !== 'sleep');
    const pick = optionId ? opts.find((o) => o.id === optionId) : opts.sort((p, q) => q.minutes - p.minutes)[0];
    const g = pick && this.goalFor({ id: pick.id, hours: 0.5 }, a); if (!g) return `no such option: ${optionId}`;
    if (this.chat) this.endChat('left');
    a.legs = []; a.waitFor = null; a.scripted = false; a.hop = null; a.slot = null; a.state = 'idle';
    this.debugUntil = Date.now() + DEBUG_HOLD_MS;
    m.travel(a, g);
    return `${mode} → ${pick.label} (${Math.round(Math.hypot(a.pos.x - (g.spot || g.poi.pos).x, a.pos.z - (g.spot || g.poi.pos).z))} m)`;
  }

  /** __lala.resident.debugRide('tram' | 'hana', { teleport }) — ride the nearest tram line (or the Hana Line) a few
   *  stops, seated inside; with teleport (default) they start at the stop. Waits as long as it takes. */
  debugRide(kind = 'tram', { teleport = true } = {}) {
    if (!debugOk()) return 'dev only';
    const a = this.agent, m = this.mgr, V = THREE.Vector3; if (!a) return 'no resident';
    if (a.state === 'riding') return 'already riding';
    if (this.chat) this.endChat('left');
    a.legs = []; a.waitFor = null; a.scripted = false; a.hop = null; a.slot = null; a.plat = null; a.ride = null; this.debugMode = 'ride'; // (not by scooter)
    this.debugUntil = Date.now() + DEBUG_HOLD_MS;
    const place = (x, z) => { if (!teleport) return; a.pos.set(x, 0, z); a.prev.copy(a.pos); a.state = 'idle'; };
    if (kind === 'hana') {
      const H = m.hanaInfo(); if (!H) return 'no Hana Line';
      const A = H.reduce((b, h) => (Math.hypot(h.st.x - a.pos.x, h.st.z - a.pos.z) < Math.hypot(b.st.x - a.pos.x, b.st.z - a.pos.z) ? h : b), H[0]);
      const L = this.world.sky.path.length, fwd = (h) => (((h.st.s - A.st.s) % L) + L) % L;
      const B = H.filter((h) => h !== A).sort((p, q) => fwd(p) - fwd(q))[0], dir = 1;
      const endOf = (h, p) => h.sides[dir].ends.reduce((b, e) => (Math.hypot(e.foot[0] - p.x, e.foot[1] - p.z) < Math.hypot(b.foot[0] - p.x, b.foot[1] - p.z) ? e : b));
      const eA = endOf(A, a.pos), eB = endOf(B, new V(B.st.x, 0, B.st.z));
      place(eA.foot[0], eA.foot[1]); a.patient = true;
      a.goal = { kind: 'think', poi: { pos: new V(eB.foot[0], 0, eB.foot[1]) }, duration: 0.3, optionId: 'debug' };
      a.legs = [{ type: 'hana', A, B, dir, eA, eB }, { type: 'walk' }];
      m.requestPath(a, eA.foot[0], eA.foot[1], 'hanaEnter');
      return `Hana Line ${A.st.name} → ${B.st.name}`;
    }
    const stops = this.world.pois.tramStop.filter((s) => (s.line ?? 1) === 1); if (!stops.length) return 'no tram stops';
    const A = stops.reduce((b, s) => (s.pos.distanceTo(a.pos) < b.pos.distanceTo(a.pos) ? s : b), stops[0]);
    const B = stops.filter((s) => s !== A && s.pos.distanceTo(A.pos) > 60).sort((p, q) => p.pos.distanceTo(A.pos) - q.pos.distanceTo(A.pos))[0] || stops.find((s) => s !== A);
    place(A.pos.x, A.pos.z); a.patient = true;
    a.goal = { kind: 'think', poi: { pos: B.pos.clone() }, duration: 0.3, optionId: 'debug' };
    a.legs = [{ type: 'tram', from: A, to: B }, { type: 'walk', dest: B.pos.clone() }];
    const w = m.claim(a, A.pos.x, A.pos.z, 'tram') || A.pos;
    m.requestPath(a, w.x, w.z, 'tramwait');
    return `tram ${A.name} → ${B.name}`;
  }

  setNeeds(n) { for (const k of ['hunger', 'energy', 'social', 'fun']) if (Number.isFinite(n?.[k])) this.agent.needs[k] = Math.max(0, Math.min(1, n[k])); }
}
