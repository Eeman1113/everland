import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { patchMaterial } from '../renderer/shaderPatch.js';
import { nightMaterials } from '../renderer/materials.js';
import { Agent, SLOT_GRID, SLOT_CELL } from './Agent.js';
import { decide, ACTIVITY, ACTIVITY_LABEL, OUTDOOR } from './Schedule.js';
import { CHAR_SCALE } from './CharacterViews.js';
import { PERSONALITIES, CHARACTER_MODELS, CHATTER, CHATTER_BY } from '../data/citizens.js';
import { OCC, OCCUPATIONS, SECTOR_LABEL } from '../data/occupations.js';
import { STATUS, STATUS_OCC, SCHOOL_KIND, SCHOOL_HOURS } from './population/Demographics.js';
import { SCHOOL_STOP, HOME_R } from '../data/buses.js';
import { HouseholdGenerator } from './population/HouseholdGenerator.js';
import { PopulationLOD, NEAR, FAR } from './population/PopulationLOD.js';
import { DailyLife } from './population/DailyLife.js';
import { EmploymentManager } from './employment/EmploymentManager.js';
import { ShiftManager } from './employment/ShiftManager.js';
import { Workplace } from './employment/Workplace.js';
import { STATION, SKY } from '../data/layout.js';
import { GIVEN as GIVEN_LIST, FAMILY as FAMILY_LIST } from '../data/citizens.js';
import { rng } from '../world/procedural/kit.js';
import { bus } from '../core/EventBus.js';
import { FRIENDS, EXERCISE_START, EXERCISE_END, EXERCISE_ANIMS, WALK_PAIRS, WALK_CHANCE, WALK_HOURS, COMMUTE_LEAD, HOME_NEAR } from '../data/friends.js';

const TICK = 0.1;            // fixed simulation step (s)
const PATH_BUDGET = 6;       // A* searches per tick
const PATH_MS = 3;           // …and at most this many ms of searching per tick
const SLOT_GAP = 1.15;       // min distance between two reserved standing spots (m)
const STRIDE = 2.1;          // ground speed (m/s) at which the walk clip's feet stay planted (size 1): ±60° leg swing × 0.176 hip height × 2.3 scale per 1/3 s
const SIT_BACK = 0.62;       // bench POIs sit in front of the bench: shift sitters back onto the seat
const SIT_Y = 0.0;           // extra root height while sitting
// The resident's scooter (only ever theirs: travel() asks resident.rideScooter, nobody else's goals reach it)
export const SCOOTER_MUL = 3.0; // × walking pace along the same A* route (≈ 5–6 m/s: a little scooter in town traffic)
const SCOOTER_Y = 0.62;      // root lift in the 'drive' pose (its hips sit 0.06 m above the root) onto the 0.72 m seat
const SCOOTER_FWD = 0.2;     // the scooter sits this far ahead of the rider's root (the seat is behind its middle)
// Seats for the resident inside a tram / Hana Line car / bus (metres in the vehicle's frame: x across, z along, y up
// from the body's origin; the 'sit' clip's hips are 0.06 m above the root, its head 0.44–1.05 m). A window seat on the
// side nearer the camera, facing forward, seen in profile through the glass (tram: head and shoulders in the
// 2.05–2.95 m band over the 1.85 m waist; from the far side the roof hides them at the camera's 30–50° pitch).
const SEAT = { tram: { x: 0.62, y: 1.62, z: [-3.2, -1.1, 1.1, 3.2] }, sky: { x: 0.95, y: 1.45, z: [-1.8, 0, 1.8] }, bus: { x: 0.5, y: 0.55, z: [-1.6, 0.4, 1.8] } };
const CAM_DIR = [Math.SQRT1_2, Math.SQRT1_2]; // horizontal direction to the camera (Camera.js YAW = 45°)
const PLATFORM_EDGE_Z = STATION.platformZ - 1.8; // last walkable strip before the tracks
const TRAIN_HALF = 13;       // half length of the train's door zone along the platform
const SOCIAL = new Set(['square', 'park', 'bench', 'garden', 'river', 'platform', 'tram', 'bus', 'hana', 'yatai', 'shrine', 'break', 'stroll', 'recess', 'family', 'sightsee', 'schoolrun', 'sports']);
const HANA_EDGE = (SKY?.gauge ?? 1.9) + 2.25; // Hana platform edge offset from the line's centreline (SkyLine.buildPlatforms)
const SCRIPTED = new Set(['hanaWait', 'hanaBoard', 'hanaExit', 'board', 'busboard']);
// Transit vs the compressed clock (1 game hour = 30 real s while vehicles move in real time): a rider only heads
// for a stop if a vehicle is due within TRANSIT_SLACK real seconds of their arrival there, and gives up after WAIT_MAX.
const WALK_MS = 1.3, TRANSIT_SLACK = 15, WAIT_MAX = 25;
const BUS_SLACK = 19; // a bus may be this much later than our arrival at the stop (< WAIT_MAX: nobody waits in vain)
const SPREAD = { yatai: 1.6, square: 2.4, park: 2.2, platform: 1.2, tram: 1.1, bus: 1.1, river: 1.4, garden: 1.6, shrine: 1.5, work: 0.6, break: 1.6, station: 1.0, stroll: 1.8, recess: 2.6, sightsee: 2, sports: 3, family: 1.2, schoolrun: 2.2, respond: 2, patrol: 1.2 };

const CIVVY = CHARACTER_MODELS.filter((k) => k !== 'character-worker'); // the hard-hat model is for workers only
const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export class AgentManager {
  constructor({ world, nav, astar, views, transport, ground }) {
    Object.assign(this, { world, nav, astar, views, transport, ground });
    this.agents = []; this.acc = 0; this.queue = []; this.rnd = rng(77);
    this.visibleCap = 32; this.population = 120;
    this.gameTime = 0; // absolute hours
    this.focus = new THREE.Vector3(); this.focusRadius = 40;
    this.rain = false; this.umbrella = 0; this.hour = 12;
    this.grid = new Map();
    this.weatherName = 'clear'; this.day = 1;
    bus.on('weather', (w) => { this.rain = w === 'rain'; this.weatherName = w; });
    this.shifts = new ShiftManager(this);
    this.lod = new PopulationLOD(this);
    this.life = new DailyLife(this);
    this.households = [];
  }

  /**
   * Populate the town. The population comes from the housing (households fill homes up to an occupancy set by
   * the quality preset: `count` is the preset's citizen budget, 180 = medium) and the workplaces (jobs hire
   * residents; unfilled jobs bring in a capped number of off-island commuters), plus hotel tourists.
   */
  spawn(count, hour, day) {
    this.hour = hour; this.day = day; this.budget = count;
    const P = this.world.pois, scale = count / 180;
    for (const a of this.agents) if (a.view) { this.views.release(a.view); a.view = null; }
    for (const a of this.agents) a.slot = null;
    this.agents = []; this.queue = []; this.job = null; SLOT_GRID.clear();
    // outer districts are lived in too: the cottages, bookshops and workshops of the forks / writers / tools quarters
    const districtHomes = [];
    for (const b of this.world.projectBuildings || []) {
      if (!['forks', 'writing', 'tools', 'games', 'sim'].includes(b.district)) continue;
      const poi = P.factory.find((f) => f.project === b.project); if (poi) districtHomes.push({ pos: poi.pos, cap: 2, district: b.district, name: b.project?.name });
    }
    this.districtHomes = districtHomes;
    const homes = [
      ...P.home.map((h) => ({ poi: h, cap: h.cap || 3, kind: (h.cap || 3) > 5 ? 'apartment' : 'house' })),
      ...(P.apartment || []).filter((p) => p.pos).map((p) => ({ poi: p, cap: p.capacity?.residents ?? p.cap ?? p.capacity?.visitors ?? 12, kind: 'apartment' })),
      ...districtHomes.map((h) => ({ poi: h, cap: h.cap, kind: 'cottage' })),
    ];
    const occupancy = Math.min(0.95, Math.max(0.35, 0.86 * scale));
    const households = (this.households = HouseholdGenerator.generate(homes, { occupancy }));
    this.housingCapacity = households.capacity; this.homeCount = households.homes;
    this.infants = 0;
    const byUid = new Map();
    const mk = (m, hh, status, home) => {
      const r = rng(m.seed + 1); r();
      const a = new Agent(this.agents.length, {
        uid: m.uid, name: `${m.given} ${m.family}`, age: m.age, status, household: hh, home,
        occupation: STATUS_OCC[status] || STATUS_OCC.outside, job: null, personality: PERSONALITIES[Math.floor(r() * PERSONALITIES.length)],
        model: CIVVY[Math.floor(r() * CIVVY.length)], umbrellaColor: Math.floor(r() * 8), seedR: r,
        size: (STATUS[status]?.size ?? 1) * (0.95 + r() * 0.1), lunchAt: 11.8 + r() * 1.1,
      });
      a.day = day; this.agents.push(a); byUid.set(m.uid, a); return a;
    };
    for (const hh of households) {
      const hasSmall = hh.members.some((m) => m.age < 5), adults = hh.members.filter((m) => m.age >= 18 && m.age < 67);
      hh.members.forEach((m) => {
        if (m.band === 'infant') { this.infants++; m.simulated = false; return; }
        let st;
        if (m.band === 'toddler') st = 'toddler';
        else if (m.band === 'primary') st = 'primary';
        else if (m.band === 'secondary') st = 'secondary';
        else if (m.band === 'senior') st = 'retiree';
        else if (m.band === 'young' && (m.seed % 100) < 58) st = 'student';
        else if (hasSmall && adults.length >= 2 && m === adults[1] && (m.seed % 100) < 65) st = 'caregiver';
        else if ((m.seed % 100) < 4) st = 'outside';
        else st = 'labour';
        m.simulated = true; mk(m, hh, st, hh.home);
      });
    }
    // ---- employment
    this.jobs?.dispose?.();
    this.jobs = new EmploymentManager(this); this.jobs.build();
    const labour = this.agents.filter((a) => a.status === 'labour');
    const { left, vacancies } = this.jobs.hire(labour);
    // residents without a local job: a few look for work, most take the train to the city
    const commuteOcc = OCC.get('commuter'), gate = this.world.stationGate;
    const cw = (this.commuteWp = new Workplace({ id: 'commute', pos: gate.clone(), name: 'Train to the city', staffSpots: [gate] }, 'commute', 0));
    const seekers = Math.round(labour.length * 0.07);
    left.forEach((a, i) => {
      if (i < seekers) { a.status = 'jobseeker'; a.occupation = STATUS_OCC.jobseeker; return; }
      cw.addSlots(commuteOcc, 1); this.jobs.assign(a, commuteOcc, cw, cw.staff.length); a.job.spot = gate.clone();
    });
    // unfilled local jobs: a capped number of workers commute in from the mainland
    const inCap = Math.round(this.agents.length * 0.3 * Math.min(1.2, scale));
    const offIsland = { pos: gate.clone(), offIsland: true, name: 'the mainland' };
    let inbound = 0;
    for (const s of vacancies) {
      if (inbound >= inCap) break;
      const k = s.wp.free(s.occ.id); if (k <= 0) continue;
      const uid = `in-${s.wp.id}-${s.occ.id}-${s.k}`;
      const r = rng(hashStr(uid)); r();
      const a = mk({ uid, age: 24 + Math.floor(r() * 38), given: GIVEN_LIST[Math.floor(r() * GIVEN_LIST.length)], family: FAMILY_LIST[Math.floor(r() * FAMILY_LIST.length)], seed: Math.floor(r() * 1e9) }, null, 'inCommuter', offIsland);
      this.jobs.assign(a, s.occ, s.wp, s.k); a.status = 'inCommuter'; inbound++;
    }
    this.vacancies = vacancies.filter((s) => s.wp.free(s.occ.id) > 0).length;
    // ---- tourists: hotel guests (or B&B guests in the cottages while the town has no hotel)
    const hotels = (P.hotel || []).filter((h) => h.pos);
    const nT = hotels.length ? Math.round(hotels.reduce((s, h) => s + (h.capacity?.visitors ?? 24), 0) * 0.55 * Math.min(1.2, scale)) : Math.round(this.agents.length * 0.04);
    for (let i = 0; i < nT; i++) {
      const uid = `tour-${i}`, r = rng(hashStr(uid)); r();
      const home = hotels.length ? hotels[i % hotels.length] : (districtHomes[Math.floor(r() * districtHomes.length)] || P.home[0]);
      mk({ uid, age: 19 + Math.floor(r() * 50), given: GIVEN_LIST[Math.floor(r() * GIVEN_LIST.length)], family: FAMILY_LIST[Math.floor(r() * FAMILY_LIST.length)], seed: Math.floor(r() * 1e9) }, null, 'tourist', home);
    }
    this.addFriends(mk);
    // ---- per-person routine: schools, guardians, sleep, look
    const schoolOf = (a) => { for (const k of SCHOOL_KIND[a.status] || []) { const L = (P[k] || []).filter((p) => p.pos); if (L.length) { let b = L[0]; for (const p of L) if (p.pos.distanceToSquared(a.home.pos) < b.pos.distanceToSquared(a.home.pos)) b = p; return Object.assign(b, { kind: b.kind || k }); } } return null; };
    for (const a of this.agents) {
      const r = a.seedR;
      a.school = SCHOOL_KIND[a.status] ? schoolOf(a) : null;
      if (a.household && a.age < 18) {
        const gu = a.household.members.find((m) => m.uid === a.household.members.find((x) => x.uid === a.uid)?.guardian);
        const g = (gu && byUid.get(gu.uid)) || null;
        // the caregiver / grandparent at home takes the kids when there is one
        const carer = a.household.members.map((m) => byUid.get(m.uid)).find((b) => b && (b.status === 'caregiver' || b.status === 'retiree')) || g;
        a.guardian = carer; if (carer) (carer.kids ||= []).push(a);
      }
      if (a.job?.occ.model && r() < 0.6) a.model = a.job.occ.model;
      a.uniform = a.job?.occ.uniform || null;
      this.routine(a, r); this.nightOwl(a, r);
      if (a.friend) { a.wakeAt = (EXERCISE_START - COMMUTE_LEAD + 0.02 + 24) % 24; a.sleepAt = 20.4; a.homeBy = Math.min(a.homeBy, 19.6); } // early birds: up in the small hours for the tram to the shrine
      a.pos.copy(a.home.pos); a.prev.copy(a.pos);
    }
    for (const a of this.agents) this.placeInitial(a, hour);
    this.jobs.retireScriptedBeachStaff();
    // pre-build the uniform materials (a recoloured 64×256 palette each) so nobody's first shift hitches a frame
    for (const u of new Set(this.agents.map((a) => a.uniform).filter(Boolean))) this.views.uniformMaterial?.(u);
    this.population = this.agents.length;
  }

  /** The maker and his friends (src/data/friends.js): extra residents with their own characters, homes by the shrine
   *  hill and desk jobs at the project studios (the team at one studio in the AI Quarter). They take no one's slot:
   *  hiring is already done when they move in, and their jobs are their own. */
  addFriends(mk) {
    this._pairs = null; // re-found from the new population
    const P = this.world.pois, shrine = P.shrine[0]; if (!shrine) return;
    const studios = (this.jobs.workplaces.get('project') || []).filter((w) => w.poi?.project);
    const district = (w) => (this.world.projectBuildings || []).find((b) => b.project === w.poi.project)?.district;
    const byName = (a, b) => a.name.localeCompare(b.name);
    const team = studios.filter((w) => district(w) === 'ai').sort(byName)[0] || studios.sort(byName)[0];
    const studio2 = team && studios.filter((w) => w !== team).sort((p, q) => p.pos.distanceToSquared(team.pos) - q.pos.distanceToSquared(team.pos))[0];
    const base = OCC.get('architect');
    // flats (houses or live-in studios) by Minami tram stop, two friends to each: they take the tram to the shrine
    const hd = (h) => Math.hypot(h.pos.x - HOME_NEAR.x, h.pos.z - HOME_NEAR.z);
    const homes = [...P.home, ...(this.districtHomes || [])].filter((h) => h.pos && h.pos.distanceTo(shrine.pos) > 110).sort((p, q) => hd(p) - hd(q));
    FRIENDS.forEach((f, i) => {
      const a = mk({ uid: `friend-${f.slug}`, age: f.age, given: f.name.split(' ')[0], family: f.name.split(' ').slice(1).join(' '), seed: hashStr(f.slug) }, null, 'labour', homes[i >> 1] || P.home[0]);
      a.friend = f; a.model = `friends/${f.slug}`; a.size = f.size;
      const wp = (f.architect ? studio2 : team) || team;
      if (!wp || !base) return;
      const occ = { ...base, id: `friend-${f.slug}`, label: f.job, uniform: null, model: null, max: 1 };
      wp.addSlots(occ, 1); this.jobs.assign(a, occ, wp, 0);
    });
  }

  /** Every morning at dawn the friends meet on the shrine plaza and exercise together, two rows of four facing the shrine. */
  exerciseGoal(a, hour) {
    // workdays: straight from the shrine to the studio, there before the shift starts
    const sh = a.job?.shift, dow = this.day % 7;
    if (hour >= EXERCISE_END && sh && hour < sh[0] && dow >= 1 && dow <= 5 && a.exercised === this.day)
      return { kind: 'work', poi: a.job.wp.poi, indoors: true, duration: Math.max(0.2, sh[0] - hour) };
    if (hour < EXERCISE_START - COMMUTE_LEAD || hour >= EXERCISE_END) return null; // set off early: it's a tram ride away
    const s = this.world.pois.shrine[0]; if (!s) return null;
    a.exercised = this.day;
    const i = FRIENDS.indexOf(a.friend), f = s.face ?? 0, fx = Math.sin(f), fz = Math.cos(f), lx = Math.cos(f), lz = -Math.sin(f);
    // the open strip in front of the shrine (between the hall and the trees): front row 1.4 m nearer the hall
    const row = Math.floor(i / 4), col = (i % 4) - 1.5, ahead = 1.4 - row * 1.3;
    const spot = new THREE.Vector3(s.pos.x + fx * ahead + lx * col * 1.15, s.pos.y, s.pos.z + fz * ahead + lz * col * 1.15);
    return { kind: 'exercise', poi: s, spot, face: f, duration: Math.min(0.25, EXERCISE_END - hour), anims: EXERCISE_ANIMS };
  }

  /** Is today one of a pair's rare stroll days (each pair has its own), and is it the hour? → window end, or 0. */
  walkWindow(hour, key) {
    if (hashStr(`walk-${key}-${this.day}`) % WALK_CHANCE) return 0;
    const dow = this.day % 7, [a, b] = dow === 0 || dow === 6 ? WALK_HOURS.weekend : WALK_HOURS.weekday;
    return hour >= a && hour < b ? b : 0;
  }

  /** [{ key, L, R }] for every pair whose both people live in town. */
  walkPairs() {
    return (this._pairs ||= WALK_PAIRS.map(([l, r]) => ({ key: `${l}+${r}`, L: this.agents.find((b) => b.friend?.slug === l), R: this.agents.find((b) => b.friend?.slug === r) })).filter((p) => p.L && p.R));
  }

  /** The stroll: both head to a meeting spot; once together (see walkTogether) the leader walks from one nearby
   *  park / riverside / garden spot to the next and the partner keeps pace beside. */
  walkGoal(a, hour) {
    const pair = this.walkPairs().find((p) => p.L === a || p.R === a); if (!pair) return null;
    const { key, L, R } = pair;
    if (!this.walkWindow(hour, key) || L.onShift || R.onShift) { if (L.holding) this.letGo(pair); return null; }
    const P = this.world.pois, spots = [...P.park, ...P.river, ...P.garden].filter((p) => p.pos);
    if (!spots.length) return null;
    if (!L.holding) {
      const meet = (pair.meetDay === this.day && pair.meet) || this.meetSpot(pair, spots), side = a === L ? 0.6 : -0.6;
      return { kind: 'meet', poi: meet, spot: meet.pos.clone().add(new THREE.Vector3(side, 0, 0)), duration: 0.25 };
    }
    if (a === R) return { ...R.goal, duration: 1 }; // the partner just keeps walking alongside
    // the next spot: a nearby one they haven't just been to (short hops, never a tram ride)
    const seen = (L.walkSeen ||= []);
    const next = spots.filter((p) => !seen.includes(p)).map((p) => [p, p.pos.distanceTo(L.pos)]).filter(([, d]) => d > 12 && d < 60).sort((p, q) => p[1] - q[1])[0]?.[0]
      || spots.filter((p) => !seen.includes(p))[0] || spots[0];
    seen.push(next); if (seen.length > 6) seen.shift();
    return { kind: 'walkTogether', poi: next, duration: 0.15 };
  }

  /** Each tick: join a pair up when both reach the meeting spot, then keep the partner alongside. */
  walkTogether() {
    if (!this.agents.length) return;
    this.walkPairs();
    for (const pair of this._pairs) {
      const { key, L, R } = pair;
      if (L.holding && !this.walkWindow(this.hour, key)) { this.letGo(pair); continue; } // the evening's over (whatever happened to the clock)
      if (!L.holding) {
        // the evening's come: whatever they're up to (not work, not asleep) they set off to meet — once a day
        if (pair.called !== this.day && this.walkWindow(this.hour, key)) {
          pair.called = this.day; this.meetSpot(pair);
          for (const x of [L, R]) if (!x.onShift && x.activity !== 'sleep' && x.state !== 'riding' && x.state !== 'waiting' && x.activity !== 'meet') this.interrupt(x);
        }
        if (L.state === 'activity' && R.state === 'activity' && L.activity === 'meet' && R.activity === 'meet' && Math.hypot(L.pos.x - R.pos.x, L.pos.z - R.pos.z) < 7) { // (a crowded spot can push them a few metres apart)
          L.holding = R; R.hand = L; L.walkSeen = [L.goal.poi]; L.until = this.gameTime; R.slot = null;
          R.goal = { kind: 'walkTogether', poi: L.goal.poi, duration: 1 }; R.activity = 'walkTogether'; R.sitting = false;
        }
        continue;
      }
      // side by side, ~1.1 m apart
      const f = L.yaw, rx = -Math.cos(f), rz = Math.sin(f);
      R.pos.set(L.pos.x + rx * 1.1, L.pos.y, L.pos.z + rz * 1.1); R.yaw = L.yaw;
      R.state = L.state === 'indoors' ? 'indoors' : 'activity';
      R.until = Math.max(R.until, this.gameTime + 0.5); R.ghost = L.ghost; R.path = null;
    }
  }

  /** Where they meet today: the park / riverside / garden spot nearest the midpoint between them (fixed for the day). */
  meetSpot(pair, spots) {
    if (pair.meetDay === this.day && pair.meet) return pair.meet;
    const P = this.world.pois; spots ||= [...P.park, ...P.river, ...P.garden].filter((p) => p.pos);
    const mx = (pair.L.pos.x + pair.R.pos.x) / 2, mz = (pair.L.pos.z + pair.R.pos.z) / 2;
    let best = spots[0], bd = Infinity;
    for (const p of spots) { const d = (p.pos.x - mx) ** 2 + (p.pos.z - mz) ** 2; if (d < bd) { bd = d; best = p; } }
    pair.meet = best; pair.meetDay = this.day; return best;
  }

  letGo({ L, R }) { L.holding = null; R.hand = null; L.walkSeen = null; R.until = 0; }

  /** Inner arms held out a little, no swing. */
  holdHands(a, v) {
    v.armL ||= v.root.getObjectByName('arm-left'); v.armR ||= v.root.getObjectByName('arm-right');
    const arm = a.holding ? v.armR : v.armL, out = a.holding ? -0.32 : 0.32;
    if (arm) { arm.rotation.x = 0; arm.rotation.z = out; }
  }

  /** Sleep / wake / home-by times from age and shift (night workers sleep in the day). */
  routine(a, r) {
    const st = a.status, sh = a.job?.shift;
    a.homeBy = 19.8 + r() * 1.8; // most head home 19:45–21:35 (walks are long on the grown island): home by ~22:00
    if (st === 'toddler') { a.sleepAt = 19.5 + r() * 0.6; a.wakeAt = 6.4 + r() * 0.5; a.homeBy = 18; return; }
    if (st === 'primary') { a.sleepAt = 20.5 + r() * 0.7; a.wakeAt = 6.5 + r() * 0.5; a.homeBy = 18.2 + r() * 0.6; return; }
    if (st === 'secondary') { a.sleepAt = 22.2 + r(); a.wakeAt = 6.3 + r() * 0.6; a.homeBy = 19.5 + r(); return; }
    if (st === 'retiree') { a.sleepAt = 21.5 + r() * 1.2; a.wakeAt = 5.5 + r() * 1.5; a.homeBy = 19 + r() * 1.5; return; }
    if (sh && a.job.occ.task !== 'commute') {
      const [s, e] = sh;
      if (s >= 4 && s < 11) { a.wakeAt = s - 1.1 - r() * 0.5; a.sleepAt = (a.wakeAt - 7.3 + 24) % 24; if (a.sleepAt < 20 && a.sleepAt > 12) a.sleepAt = 21.5; }
      else if (s >= 11 && s < 19.5) { a.sleepAt = (e + 0.8 + r() * 0.6) % 24; a.wakeAt = (a.sleepAt + 7.5) % 24; a.homeBy = (e + 0.5) % 24 > 12 ? 23.5 : 23.9; }
      else { a.sleepAt = (e + 1.2 + r() * 0.6) % 24; a.wakeAt = (a.sleepAt + 7) % 24; a.homeBy = 23.9; }
      return;
    }
    a.sleepAt = 22.5 + r() * 1.5; a.wakeAt = 5.5 + r() * 1.5;
  }

  /** A few adults are night owls (personality-weighted): out at the izakaya / yatai / promenade until 23:30–01:00,
   *  a smaller set until 01:00–03:00 (weekends a little later, see Schedule.decide). Never past a morning shift. */
  nightOwl(a, r) {
    const st = a.status;
    if (!['labour', 'student', 'caregiver', 'outside', 'tourist'].includes(st) || a.home?.offIsland) return;
    const s0 = a.job?.shift?.[0];
    if (s0 != null && s0 < 9.5 && s0 > 4) return; // early shift tomorrow: no late nights
    if (s0 != null && (s0 >= 19.5 || s0 < 4)) return; // night workers already have their own rhythm
    const k = { social: 2.1, foodie: 1.5, active: 0.8, shopper: 1, quiet: 0.35 }[a.personality?.id] ?? 1;
    if (r() > 0.075 * k * (st === 'student' ? 1.5 : st === 'tourist' ? 1.3 : 1)) return;
    const late = r() < 0.28 && (s0 == null || s0 >= 11);
    a.nightOwl = late ? 2 : 1;
    a.homeBy = late ? 25 + r() * 2.2 : 23.4 + r() * 1.5; // > 24 = after midnight
    if (s0 != null) a.homeBy = Math.min(a.homeBy, s0 + 24 - 9.2); // still 8 h of sleep before the shift
    a.sleepAt = (a.homeBy + 0.3) % 24; a.wakeAt = (a.sleepAt + 7.6) % 24;
  }

  /** The resident (src/mind/Body.js): one extra citizen whose goals come from a Mind instead of Schedule.decide. */
  addResident(data, resident) {
    const a = new Agent(this.agents.reduce((m, b) => Math.max(m, b.id), -1) + 1, data);
    a.resident = true; a.day = this.day; this.resident = resident;
    this.loadScooter();
    this.agents.push(a);
    this.placeInitial(a, this.hour);
    return a;
  }

  /** Where a shopkeeper stands: just outside the door, on the street side, facing passers-by. */
  keeperSpot(s) {
    const f = s.face ?? 0;
    for (const sign of [1, -1]) {
      const x = s.pos.x + Math.sin(f) * sign * 1.1, z = s.pos.z + Math.cos(f) * sign * 1.1;
      if (this.nav.costAtWorld(x, z) > 0 && this.nav.costAtWorld(x, z) < 3) { s.keeperFace = sign > 0 ? f : f + Math.PI; return new THREE.Vector3(x, s.pos.y, z); }
    }
    s.keeperFace = f; return s.pos.clone();
  }

  choose(a, hour) {
    if (a.resident) {
      const rg = this.resident?.goal(a, hour); if (rg) return rg;
      // habit, briefly: the resident's own mind gets the next say within the game hour
      const hg = this.chooseHabit(a, hour); hg.duration = Math.min(hg.duration ?? 0.5, 0.75); return hg;
    }
    return this.chooseHabit(a, hour);
  }

  chooseHabit(a, hour) {
    if (a.friend) { const ex = this.exerciseGoal(a, hour) || this.walkGoal(a, hour); if (ex) return ex; }
    const env = { rain: this.rain, dow: this.day % 7, weather: this.weatherName, now: this.gameTime };
    let g = this.shifts.workGoal(a, hour, env);
    // off-island workers go home on the train once their shift is over
    if (!g && a.home.offIsland) {
      // the main line calls every ~1–1.5 real minutes (2–3 game hours): rather than queue on the platform that long,
      // have a drink near the station and set off when a train is nearly due
      const gate = this.world.stationGate, eta = this.transport?.trainEta ? this.transport.trainEta() : 0;
      const lead = eta - Math.hypot(gate.x - a.pos.x, gate.z - a.pos.z) / WALK_MS - 12; // real seconds to spare
      const P = this.world.pois, bar = lead > 15 ? this.life.nearest({ pos: gate }, [...(P.food || []), ...(P.cafe || [])]) : null;
      if (bar && lead > 60 && Math.hypot(bar.pos.x - gate.x, bar.pos.z - gate.z) < 140) {
        const hrs = Math.min(1.5, Math.max(0.1, (lead * Math.max(1, this.timeScale || 1)) / 30 - 0.15));
        return { kind: bar.kind === 'cafe' ? 'cafe' : 'eat', poi: bar, duration: hrs, indoors: true };
      }
      // otherwise to the station: wait in the concourse (indoors) and only go up to the platform when a train is due
      return { kind: 'commute', poi: { pos: gate }, leave: true, concourse: eta > 22 };
    }
    g ||= this.life.goal(a, hour, env) || decide(a, hour, this.world, this.rnd, env);
    if (g.kind === 'beach') { // BeachLife reserves a towel / chair / swim / court… (a full beach → a stroll in the park)
      const b = this.beachLife?.goal(a, g, this);
      if (b) return b;
      a.beachUntil = 0; const P = this.world.pois;
      return { kind: 'park', poi: P.park[Math.floor(this.rnd() * P.park.length)] || P.square[0], duration: 0.5 };
    }
    if (g.kind === 'yatai') return this.stallGoal(a, g);
    if (g.kind === 'bench') return this.benchGoal(a, g);
    return g;
  }

  /** A stall serves a handful at a time: queue elsewhere (another stall, a restaurant, a bento on a bench). */
  stallGoal(a, g) {
    const P = this.world.pois;
    if (this._stallT !== this.gameTime) { // stall queues, counted once per tick
      this._stallT = this.gameTime; const L = (this._stallLoad ||= new Map()); L.clear();
      for (const b of this.agents) if (b.goal?.kind === 'yatai' && (b.state === 'activity' || b.state === 'walking')) L.set(b.goal.poi, (L.get(b.goal.poi) || 0) + 1);
    }
    const load = (p) => (this._stallLoad.get(p) || 0) - (a.goal?.poi === p && a.goal.kind === 'yatai' ? 1 : 0);
    const stalls = [...P.yatai].sort((p, q) => p.pos.distanceToSquared(a.pos) - q.pos.distanceToSquared(a.pos));
    for (const s of [g.poi, ...stalls]) if (load(s) < 4) return { ...g, poi: s };
    if (P.food.length && this.hour >= 10.5 && this.hour < 21) return { kind: 'eat', poi: P.food[Math.floor(this.rnd() * P.food.length)], duration: g.duration + 0.2 };
    return this.benchGoal(a, { ...g, kind: 'bench', poi: P.bench[Math.floor(this.rnd() * P.bench.length)] });
  }

  /** Benches seat two; take a free seat on this bench or a nearby one, otherwise stand in the park instead. */
  benchGoal(a, g) {
    const benches = [g.poi, ...this.world.pois.bench.filter((b) => b !== g.poi).sort((p, q) => p.pos.distanceToSquared(g.poi.pos) - q.pos.distanceToSquared(g.poi.pos)).slice(0, 4)];
    for (const b of benches) {
      const f = b.face ?? 0, fx = Math.sin(f), fz = Math.cos(f), lx = Math.cos(f), lz = -Math.sin(f);
      for (const side of (a.id % 2 ? [1, -1] : [-1, 1])) {
        const x = b.pos.x - fx * SIT_BACK + lx * side * 0.5, z = b.pos.z - fz * SIT_BACK + lz * side * 0.5;
        if (!this.slotTaken(a, x, z, 0.8)) return { ...g, poi: b, spot: new THREE.Vector3(x, b.pos.y, z), face: f, seat: true };
      }
    }
    const P = this.world.pois;
    return P.park.length ? { kind: 'park', poi: P.park[Math.floor(this.rnd() * P.park.length)], duration: g.duration } : { kind: 'square', poi: P.square[0], duration: g.duration };
  }

  /** Put the citizen where their schedule says they should be right now (no 6 a.m. stampede on load). */
  placeInitial(a, hour) {
    const g = this.choose(a, hour);
    if (g.kind === 'commute') {
      const inst = this.shifts.instance(a);
      if (g.leave || !inst) { a.state = 'away'; a.returnAt = this.shifts.nextStart(a) - 0.45; a.pos.copy(this.world.stationGate); a.prev.copy(a.pos); return; } // off-island
      if (this.gameTime >= inst.start) { a.state = 'away'; a.awayShift = inst.start; a.returnAt = inst.end; a.pos.copy(this.world.stationGate); a.prev.copy(a.pos); return; }
    }
    const d = this.destFor(a, g);
    a.pos.set(d.x, 0, d.z);
    a.prev.copy(a.pos);
    this.beginActivity(a, g);
  }

  abs(h) { return Math.floor(this.gameTime / 24) * 24 + h; }

  /** Deterministic personal patch around a shared spot so people never stack on one point. */
  spread(a, kind) {
    const r = SPREAD[kind] ?? 0;
    if (!r) return new THREE.Vector3();
    const ang = a.id * 2.399963, rad = r * (0.55 + ((a.id * 7919) % 100) / 220);
    return new THREE.Vector3(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
  }

  slotTaken(a, x, z, gap = SLOT_GAP) {
    const g2 = gap * gap;
    const c0 = Math.floor((x - gap) / SLOT_CELL), c1 = Math.floor((x + gap) / SLOT_CELL), r0 = Math.floor((z - gap) / SLOT_CELL), r1 = Math.floor((z + gap) / SLOT_CELL);
    for (let i = c0; i <= c1; i++) for (let j = r0; j <= r1; j++) {
      const cell = SLOT_GRID.get(i * 65536 + j); if (!cell) continue;
      for (const b of cell) if (b !== a && (b.slot.x - x) ** 2 + (b.slot.z - z) ** 2 < g2) return true;
    }
    return false;
  }

  /** Reserve a free, walkable (off-road) standing spot near (x,z): personal offset first, then a golden spiral outwards. */
  claim(a, x, z, kind) {
    const off = this.spread(a, kind);
    for (let k = 0; k < 64; k++) { // personal offset first, then a golden spiral (no per-call arrays: this runs a lot)
      const ang = a.id * 1.7 + k * 2.399963, rr = 0.5 * Math.sqrt(k);
      const px = k ? x + off.x * 0.5 + Math.cos(ang) * rr : x + off.x, pz = k ? z + off.z * 0.5 + Math.sin(ang) * rr : z + off.z;
      const c = this.nav.costAtWorld(px, pz);
      if (c <= 0 || c >= 3 || this.slotTaken(a, px, pz)) continue;
      a.slot = { x: px, z: pz }; return a.slot;
    }
    a.slot = null; return null; // genuinely full: caller picks something else
  }

  /** A personal spot beside a door (people don't all funnel into one point when they go in or come out). */
  doorPoint(a, poi) {
    const p = poi.pos;
    let fallback = null;
    for (let k = 0; k < 16; k++) {
      const ang = a.id * 2.399963 + k * 2.399963, rr = 0.45 + (k % 4) * 0.3;
      const x = p.x + Math.cos(ang) * rr, z = p.z + Math.sin(ang) * rr;
      const c = this.nav.costAtWorld(x, z); if (c <= 0 || c >= 3) continue;
      let busy = false;
      for (const b of this.nearList || this.agents) if (b !== a && b.visibleInWorld && (b.pos.x - x) ** 2 + (b.pos.z - z) ** 2 < 0.4) { busy = true; break; }
      if (!busy) return new THREE.Vector3(x, 0, z);
      fallback ||= new THREE.Vector3(x, 0, z);
    }
    return fallback || new THREE.Vector3(p.x, 0, p.z);
  }

  isIndoors(a, g) {
    const spec = ACTIVITY[g.kind] || {};
    return !!(spec.indoors || g.indoors);
  }

  /** Final standing point for a goal (reserving it), or the door for indoor goals. */
  destFor(a, g) {
    if (g.kind === 'commute' && g.concourse) return this.world.stationGate; // station door: wait inside (see onArrive)
    if (g.kind === 'commute') { // straight to a free spot on the platform
      const spots = this.world.platformWait, s = spots[(a.id * 7 + Math.floor(this.rnd() * 3)) % spots.length];
      return this.claim(a, s.x, Math.min(s.z + 0.6, STATION.platformZ + 1.4), 'platform') || this.claim(a, s.x, s.z, 'square') || s;
    }
    if (this.isIndoors(a, g)) { a.slot = null; return this.doorPoint(a, g.poi); }
    if (g.seat) { a.slot = { x: g.spot.x, z: g.spot.z }; return g.spot; }
    if (g.perch && g.spot) { a.slot = { x: g.perch.x, z: g.perch.z }; return g.spot; } // walk to the foot of the tower / the kiosk
    if (g.kind === 'work' && a.frontKeeper && g.spot) { a.slot = { x: g.spot.x, z: g.spot.z }; return g.spot; }
    const b = g.spot || g.poi.pos;
    const c = this.claim(a, b.x, b.z, g.kind);
    if (c) return c;
    // no room left out here: work happens indoors instead; leisure moves to the poi's wider surroundings
    if (g.kind === 'work' || g.kind === 'break') { g.indoors = true; g.kind = 'work'; return this.doorPoint(a, g.poi); }
    return this.claim(a, b.x, b.z, 'square') || this.doorPoint(a, g.poi);
  }

  beginActivity(a, g) {
    a.goal = g; a.path = null; a.legs = []; a.blocked = false;
    a.activity = g.kind;
    a.until = this.gameTime + (g.duration ?? 0.5);
    if ((g.kind === 'work' || g.kind === 'break' || g.kind === 'patrol') && a.shiftEnd) a.until = Math.min(a.until, a.shiftEnd); // arrived late? never work past the shift
    a.sitting = !!g.seat;
    a.state = this.isIndoors(a, g) ? 'indoors' : 'activity';
    if (a.resident) this.resident?.onBegin(a, g);
    if (a.state === 'indoors') { a.slot = null; return; }
    if (g.perch) { // up onto the lifeguard tower / in behind the kiosk counter
      const P0 = g.perch; P0.by = a; a.pos.set(P0.x, 0, P0.z); a.slot = { x: P0.x, z: P0.z }; a.yaw = P0.yaw; a.ghost = Math.max(a.ghost, 0.25); return;
    }
    a.yaw = this.restYaw(a, g);
  }

  /** Which way to face while doing something: seats & counters have a facing; groups face their gathering point. */
  restYaw(a, g) {
    if (g.face !== undefined) return g.face;
    if (g.faceOut && g.poi?.pos) { const dx = a.pos.x - g.poi.pos.x, dz = a.pos.z - g.poi.pos.z; if (dx * dx + dz * dz > 0.04) return Math.atan2(dx, dz); }
    if (g.kind === 'work' && a.frontKeeper && g.poi.keeperFace !== undefined) return g.poi.keeperFace;
    const p = g.poi?.pos; if (!p) return a.yaw;
    if (g.poi.face !== undefined) { // look past the spot (into the stall, over the water…)
      const tx = p.x + Math.sin(g.poi.face) * 3, tz = p.z + Math.cos(g.poi.face) * 3;
      return Math.atan2(tx - a.pos.x, tz - a.pos.z);
    }
    const dx = p.x - a.pos.x, dz = p.z - a.pos.z;
    if (g.kind === 'work' && a.workPoi?.factory) return Math.atan2(dx, dz) + Math.PI; // factory yard: face the machines, back to the gate
    return dx * dx + dz * dz > 0.25 ? Math.atan2(dx, dz) : a.yaw;
  }

  requestPath(a, tx, tz, then) {
    a.pathPending = true; a.state = 'walking'; a.activity = 'walking'; a.path = null; a.blocked = false; a.sitting = false;
    const req = { a, tx, tz, then, id: ++a.reqSeq };
    if (!a.tier) this.queue.unshift(req); else this.queue.push(req); // what the camera sees is routed first
  }

  /** Straight short walk (no A*) — stepping up to a tram door or the platform edge. */
  walkTo(a, x, z, then) {
    a.state = 'walking'; a.activity = 'walking'; a.pathPending = false; a.sitting = false; a.blocked = false;
    a.path = [[x, z]]; a.pathIdx = 0; a.then = then; a.reqSeq++;
  }

  /** Plan a journey: walk directly, or walk → tram → walk when it saves a long walk. */
  travel(a, goal) {
    a.goal = goal; a.chatWith && this.endChat(a); a.waitT = 0;
    const dest = this.destFor(a, goal);
    a.legs = [];
    // the school bus really carries its pupils (even far from the camera: no hop for them)
    if (a.sbGo) { const go = a.sbGo; a.sbGo = null; if (this.schoolBusTrip(a, goal, go)) return; }
    if (!a.friend && this.lod.hop(a, dest.x, dest.z, 'arrive', this.offscreenTrip(a, goal, dest))) return; // far from the camera: a timed hop, no A*
    if (a.resident) { // their own scooter: the same route on foot would take, at scooter pace (no tram / bus legs)
      a.ride = this.resident?.rideScooter?.(a, dest) ? 'scooter' : null;
      if (a.ride) { this.requestPath(a, dest.x, dest.z, 'arrive'); return; }
    }
    const d = Math.hypot(dest.x - a.pos.x, dest.z - a.pos.z);
    const stops = this.world.pois.tramStop;
    let hana = null;
    const H = d > 100 ? this.hanaInfo() : null;
    if (H) { // the Hana Line: walk to a station ramp, ride, walk on
      const nearSt = (p) => H.reduce((b, h) => (Math.hypot(h.st.x - p.x, h.st.z - p.z) < Math.hypot(b.st.x - p.x, b.st.z - p.z) ? h : b), H[0]);
      const A = nearSt(a.pos), B = nearSt(dest);
      if (A !== B) {
        const L = this.world.sky.path.length, fwd = (((B.st.s - A.st.s) % L) + L) % L, dir = fwd <= L / 2 ? 1 : -1;
        const endOf = (h, p) => h.sides[dir].ends.reduce((b, e) => (Math.hypot(e.foot[0] - p.x, e.foot[1] - p.z) < Math.hypot(b.foot[0] - p.x, b.foot[1] - p.z) ? e : b));
        const eA = endOf(A, a.pos), eB = endOf(B, dest);
        const walk = Math.hypot(eA.foot[0] - a.pos.x, eA.foot[1] - a.pos.z) + Math.hypot(eB.foot[0] - dest.x, eB.foot[1] - dest.z);
        // only when a train is due about when we reach the platform (the clock runs 120x faster than the trains:
        // a long platform wait would be hours of game time) — and never into an ended service
        const reach = Math.hypot(eA.foot[0] - a.pos.x, eA.foot[1] - a.pos.z) / WALK_MS + 6;
        const eta = this.transport?.skyEta ? this.transport.skyEta(A.st.s, dir) : 0;
        if (walk < d * 0.6 && eta - reach < TRANSIT_SLACK) hana = { walk, leg: { type: 'hana', A, B, dir, eA, eB } };
      }
    }
    if (d > 60 && stops.length) {
      let A = null, B = null, best = Math.min(d * (a.friend ? 0.85 : a.occupation.id === 'visitor' ? 0.8 : 0.65), hana ? hana.walk : 1e9);
      for (const line of [1, 3]) {
        const ls = stops.filter((s) => s.line === line); if (!ls.length) continue;
        const near = (p) => ls.reduce((b, s) => (s.pos.distanceTo(p) < b.pos.distanceTo(p) ? s : b), ls[0]);
        const a0 = near(a.pos), b0 = near(dest); const walk = a0.pos.distanceTo(a.pos) + b0.pos.distanceTo(dest);
        if (a0 === b0 || walk >= best) continue;
        // a tram must be due about when we get to the stop (see TRANSIT_SLACK); otherwise just walk
        const eta = this.transport?.tramEta ? this.transport.tramEta(a0.id) : 0;
        if (eta - a0.pos.distanceTo(a.pos) / WALK_MS > TRANSIT_SLACK) continue;
        best = walk; A = a0; B = b0;
      }
      // Ever Bus city loops (the reclamation's harbour, beaches, campus and civic streets): when that saves more walking
      const bp = this.cityBusPick(a, dest, d, A && B ? best : Math.min(d * (a.occupation.id === 'visitor' ? 0.8 : 0.65), hana ? hana.walk : 1e9));
      if (bp) {
        a.legs = [{ type: 'bus', line: bp.line, from: bp.from, to: bp.to }, { type: 'walk', dest: new THREE.Vector3(dest.x, 0, dest.z) }];
        const w = this.busSpot(a, bp.from); this.requestPath(a, w.x, w.z, 'buswait'); (bp.from.coming ??= new Set()).add(a);
        return;
      }
      if (A && B) {
        a.legs = [{ type: 'tram', from: A, to: B }, { type: 'walk', dest: new THREE.Vector3(dest.x, 0, dest.z) }];
        const w = this.claim(a, A.pos.x, A.pos.z, 'tram') || A.pos;
        this.requestPath(a, w.x, w.z, 'tramwait');
        return;
      }
    }
    if (hana) {
      a.legs = [hana.leg, { type: 'walk' }];
      this.requestPath(a, hana.leg.eA.foot[0], hana.leg.eA.foot[1], 'hanaEnter');
      return;
    }
    a.legs = [];
    this.requestPath(a, dest.x, dest.z, 'arrive');
  }

  /** The best city-bus trip that walks less than `best` m: { line, from, to } — only when a bus is due about when we
   *  reach the stop (TRANSIT_SLACK), and the ride is no slower than walking the whole way. */
  cityBusPick(a, dest, d, best) {
    const BS = this.transport?.buses; if (!BS || a.friend || a.scripted || d < 70) return null;
    let pick = null;
    for (const L of BS.lines.values()) {
      if (L.kind !== 'city' || !L.vehicles.length) continue;
      let a0 = null, b0 = null, da = 1e9, db = 1e9;
      for (const id of L.stops) { const st = BS.stops.get(id), x = Math.hypot(st.pos.x - a.pos.x, st.pos.z - a.pos.z), y = Math.hypot(st.pos.x - dest.x, st.pos.z - dest.z); if (x < da) { da = x; a0 = st; } if (y < db) { db = y; b0 = st; } }
      if (!a0 || a0 === b0 || da + db >= best) continue;
      const reach = da / WALK_MS, { eta, until } = BS.due(a0.id, L.id, b0.id);
      if (!(eta - reach <= BUS_SLACK && until >= reach * 0.8 + 1)) continue; // due when we get there, and still there
      // door to door it must beat walking: walk to the stop, wait, ride (round the loop), walk on
      if (Math.max(reach, eta) + BS.rideTime(L.id, a0.id, b0.id) + db / WALK_MS > d / WALK_MS * 0.9) continue;
      best = da + db; pick = { line: L.id, from: a0, to: b0 };
    }
    return pick;
  }
  /** The school bus this pupil rides (cached): home within HOME_R of a line's home stops, school served by it. */
  schoolBusOf(a) {
    if (a._sb !== undefined) return a._sb;
    const BS = this.transport?.buses; if (!BS) return null; // (not ready yet: ask again later)
    a._sb = null;
    if (a.friend || !a.school || !SCHOOL_STOP[a.school.kind] || !SCHOOL_HOURS[a.status] || a.home?.offIsland || !a.home?.pos) return null;
    if (Math.hypot(a.home.pos.x - a.school.pos.x, a.home.pos.z - a.school.pos.z) < 110) return null; // a short walk: on foot
    for (const L of BS.lines.values()) {
      if (L.kind !== 'school' || !L.vehicles.length) continue;
      const amFrom = BS.stops.get(L.homes.am), pmTo = BS.stops.get(L.homes.pm);
      if (Math.hypot(amFrom.pos.x - a.home.pos.x, amFrom.pos.z - a.home.pos.z) > HOME_R) continue;
      const sid = SCHOOL_STOP[a.school.kind], amTo = L.am.stops.find((id) => sid.includes(id)), pmFrom = L.pm.stops.find((id) => sid.includes(id));
      if (!amTo || !pmFrom) continue;
      a.wakeAt = Math.min(a.wakeAt, L.am.hold - 1.1); // up early for the bus
      return (a._sb = { line: L.id, amFrom, amTo: BS.stops.get(amTo), pmFrom: BS.stops.get(pmFrom), pmTo });
    }
    return null;
  }
  /** School-day goals of a school-bus pupil around the runs (DailyLife asks first): home until the morning bus is
   *  nearly due, then to school by bus; after school, in the after-school club until the afternoon bus, then home. */
  schoolBusGoal(a, hour) {
    const sb = this.schoolBusOf(a), T = this.transport; if (!sb || !T?.buses) return null;
    const L = T.buses.lines.get(sb.line), [s, e] = SCHOOL_HOURS[a.status], day = this.day;
    const kind = a.status === 'toddler' ? 'nursery' : 'school';
    const near = (p, r) => Math.hypot(p.x - a.pos.x, p.z - a.pos.z) < r;
    if (hour >= L.am.hold - 1.05 && hour < s && a.sbAM !== day && near(a.home.pos, 25)) {
      const { eta, until } = T.busDue(sb.amFrom.id, sb.line, sb.amTo.id), reach = Math.hypot(sb.amFrom.pos.x - a.pos.x, sb.amFrom.pos.z - a.pos.z) / WALK_MS;
      if (!Number.isFinite(eta) || until < reach * 0.8 + 1) { a.sbAM = day; return null; } // no bus today / it has gone: walk as usual
      if (eta - (reach * 1.4 + 6) > 9 && until - reach * 1.4 > 16) return { kind: 'home', poi: a.home, duration: 0.06 }; // breakfast, the satchel…
      a.sbAM = day; a.sbGo = 'am';
      return { kind, poi: a.school, indoors: true, duration: Math.max(0.15, Math.min(e, 10.3) - hour) };
    }
    if (hour >= e - 0.05 && hour < L.pm.at + 1.0 && a.sbPM !== day && near(a.school.pos, 30)) {
      const { eta, until } = T.busDue(sb.pmFrom.id, sb.line, sb.pmTo.id), reach = Math.hypot(sb.pmFrom.pos.x - a.pos.x, sb.pmFrom.pos.z - a.pos.z) / WALK_MS;
      if (!Number.isFinite(eta) || until < reach * 0.8 + 1) { a.sbPM = day; return null; }
      if (eta - (reach * 1.4 + 6) > 9 && until - reach * 1.4 > 16) return { kind, poi: a.school, indoors: true, duration: 0.06 }; // after-school club until the bus
      a.sbPM = day; a.sbGo = 'pm';
      return { kind: 'home', poi: a.home, duration: 0.5 + this.rnd() * 0.5 };
    }
    return null;
  }
  /** Walk to the school bus stop (the bus must be due about when we get there); false → go on foot. */
  schoolBusTrip(a, goal, go) {
    const sb = this.schoolBusOf(a), T = this.transport; if (!sb || !T?.buses) return false;
    if (go === 'am' ? goal.poi !== a.school : goal.kind !== 'home') return false;
    const from = go === 'am' ? sb.amFrom : sb.pmFrom, to = go === 'am' ? sb.amTo : sb.pmTo;
    const reach = Math.hypot(from.pos.x - a.pos.x, from.pos.z - a.pos.z) / WALK_MS, { eta, until } = T.busDue(from.id, sb.line, to.id);
    if (!(eta - reach <= TRANSIT_SLACK + 4 && until >= reach * 0.8 + 1)) return false;
    a.legs = [{ type: 'bus', line: sb.line, from, to, school: true }, { type: 'walk' }];
    const w = this.busSpot(a, from); this.requestPath(a, w.x, w.z, 'buswait'); (from.coming ??= new Set()).add(a); // (the school bus waits for its pupils)
    return true;
  }
  /** A free waiting spot along the kerb at a bus stop (reserved as the agent's slot). */
  busSpot(a, stop) {
    for (const [x, z] of stop.spots) if (!this.slotTaken(a, x, z, 0.8)) { a.slot = { x, z }; return a.slot; }
    return this.claim(a, stop.pos.x, stop.pos.z, 'bus') || stop.pos;
  }
  /** Leave bus v at its front door (on the kerb side) and walk on to the goal. */
  alightBus(a, v) {
    const p = this.transport.buses.door(v, {});
    const [lx, lz] = [v.fwd.z, -v.fwd.x];
    a.pos.set(p.x, 0, p.z); a.prev.copy(a.pos); a.yaw = Math.atan2(lx, lz); a.tram = null; a.state = 'idle'; a.alightT = undefined; a._evict = false;
    v.riders?.delete(a); this.transport.buses.stats.alighted++;
    a.legs = []; a.waitFor = null;
    const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive');
  }

  onArrive(a, then) {
    a.path = null;
    if (then === 'hanaEnter') { // up the ramp onto the platform, to a free waiting spot
      const leg = a.legs[0], h = leg.A, e = leg.eA, side = leg.dir;
      let spot = null;
      for (let k = 0; k < 24 && !spot; k++) {
        const along = (((a.id * 7 + k * 5) % 31) - 15), off = side * (HANA_EDGE + 1.15 + ((a.id + k) % 2) * 0.7);
        const [x, z] = h.pt(along, off); if (!this.slotTaken(a, x, z, 1.0)) spot = [x, z];
      }
      spot ||= h.pt(0, side * (HANA_EDGE + 1.4));
      const onDeck = a.plat === h; a.slot = { x: spot[0], z: spot[1] }; a.plat = h; a.scripted = true;
      a.state = 'walking'; a.activity = 'walking'; a.path = onDeck ? [spot] : [e.bottom, e.top, spot]; a.pathIdx = 0; a.then = 'hanaWait'; a.reqSeq++;
      return;
    }
    if (then === 'hanaWait') {
      const leg = a.legs[0]; a.state = 'waiting'; a.activity = 'hana'; a.boardT = undefined; a.scripted = true; a.waitT = 0;
      const q = leg.A.q0; a.yaw = Math.atan2(-q.dz * leg.dir, q.dx * leg.dir); // face the track
      return;
    }
    if (then === 'hanaBoard') {
      const leg = a.legs[0], t = this.skyAt(leg.A, leg.dir);
      if (t) { a.state = 'riding'; a.sky = t; a.slot = null; a.alightT = undefined; if (a.resident) this.resident?.event({ type: 'boarded', line: 'Hana Line', from: leg.A.st.name, to: leg.B.st.name, text: `boarded the Hana Line at ${leg.A.st.name}` }); return; }
      return this.onArrive(a, 'hanaEnter'); // missed it: back to a waiting spot
    }
    if (then === 'hanaExit') {
      a.plat = null; a.scripted = false; a.legs = [];
      const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive'); return;
    }
    if (then === 'buswait') { // at the stop: face the road, wait for our line
      const leg = a.legs.shift(); a.state = 'waiting'; a.activity = 'bus'; a.waitFor = leg; a.boardT = undefined; a.waitT = a.waitT ?? 0; leg.from.coming?.delete(a);
      a.yaw = Math.atan2(-leg.from.left[0], -leg.from.left[1]); leg.from.waiters.add(a); return;
    }
    if (then === 'busboard') {
      const v = a.boardBus, leg = a.waitFor; a.boardBus = null; v?.boarding?.delete(a);
      if (v && leg && v.dwellingAt === leg.from.id && this.transport.buses.serves(v, leg.from.id, leg.to.id)) { // step in (pop)
        a.state = 'riding'; a.tram = v; a.rideTo = leg.to; a.slot = null; a.alightT = undefined; leg.from.waiters.delete(a);
        v.riders.add(a); this.transport.buses.stats.boarded++; return;
      }
      if (leg) { a.legs.unshift(leg); const w = this.busSpot(a, leg.from); this.requestPath(a, w.x, w.z, 'buswait'); return; } // doors shut: back to the stop
    }
    if (then === 'tramwait') { const leg = a.legs.shift(); a.state = 'waiting'; a.activity = 'tram'; a.waitFor = leg; a.boardT = undefined; a.waitT = a.waitT ?? 0; a.yaw = this.trackYaw(a, leg.from); return; }
    if (then === 'board') {
      const tram = this.transport?.tramAt(a.waitFor.from.id);
      if (tram) {
        a.state = 'riding'; a.tram = tram; a.rideTo = a.waitFor.to; a.slot = null; a.alightT = undefined;
        if (a.resident) this.resident?.event({ type: 'boarded', line: `tram ${a.waitFor.from.line || 1}`, from: a.waitFor.from.name, to: a.waitFor.to.name, cost: 180, text: `took the tram from ${a.waitFor.from.name} to ${a.waitFor.to.name} (¥180)` });
        return;
      }
      // doors closed in our face: step back to the shelter and wait for the next one
      const w = this.claim(a, a.waitFor.from.pos.x, a.waitFor.from.pos.z, 'tram') || a.waitFor.from.pos;
      a.legs.unshift(a.waitFor); this.requestPath(a, w.x, w.z, 'tramwait'); return;
    }
    if (then === 'trainboard') {
      const train = this.transport?.train;
      if (train?.dwelling) { this.leaveOnTrain(a, train); return; }
      a.state = 'waiting'; a.activity = 'platform'; a.boardT = undefined; a.yaw = Math.PI; return;
    }
    if (then === 'platform') { a.state = 'waiting'; a.activity = 'platform'; a.yaw = Math.PI + (this.rnd() - 0.5) * 0.6; a.boardT = undefined; return; }
    if (then === 'leg') { const leg = a.legs.shift(); if (leg) this.requestPath(a, leg.dest.x, leg.dest.z, 'arrive'); return; }
    if (a.goal?.kind === 'commute' && a.goal.concourse) { // at the station door: inside until the train is nearly due
      const eta = this.transport?.trainEta ? this.transport.trainEta() : 0, g = a.goal;
      if (eta > 22) { this.beginActivity(a, { ...g, indoors: true, duration: Math.max(0.05, ((eta - 16) * Math.max(1, this.timeScale || 1)) / 30) }); return; }
      a.goal = { kind: 'commute', poi: g.poi, leave: true }; const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive'); return;
    }
    if (a.goal?.kind === 'commute') return this.onArrive(a, 'platform');
    if (a.resident) this.resident?.onArrived(a);
    this.beginActivity(a, a.goal);
  }

  /** Trips nobody can see may be timed hops even for near-tier citizens: going home (any hour), anything at night,
   *  or a long trip that never crosses the view — when both ends lie outside the camera's view. (Walking pace vs the 120x clock would otherwise keep a
   *  homeward walker out for hours of game time.) */
  offscreenTrip(a, goal, dest) {
    if (a.view || a.scripted || a.resident) return false; // the resident always walks the whole way (their mind sees the trip)
    // late evening / night: anyone not drawn goes straight there (the few drawn walkers are the night's street life)
    const night = this.hour >= 22 || this.hour < 5, home = goal?.kind === 'sleep' || goal?.kind === 'home';
    if (night || (home && this.hour >= 19)) return true;
    const f = this.focus, R = this.focusRadius + 12, off = (p) => Math.abs(p.x - f.x) + Math.abs(p.z - f.z) > R;
    if (!off(a.pos) || !off(dest)) return false;
    if (home) return true;
    // long cross-town trips whose straight line never comes near the view (walkers crossing the screen still walk)
    const dx = dest.x - a.pos.x, dz = dest.z - a.pos.z, L2 = dx * dx + dz * dz; if (L2 < 120 * 120) return false;
    const t = Math.max(0, Math.min(1, ((f.x - a.pos.x) * dx + (f.z - a.pos.z) * dz) / L2));
    return Math.hypot(a.pos.x + dx * t - f.x, a.pos.z + dz * t - f.z) > R;
  }

  /** Give up on a tram / Hana wait (nothing due, or it's bedtime): walk the rest of the way instead. */
  waitTooLong(a, eta) {
    if (a.patient) return a.waitT > 240; // a debug ride (Resident.debugRide): wait for the next one, however long
    const bed = this.hour >= 23.5 || this.hour < 5;
    return a.waitT > WAIT_MAX || (a.waitT > 3 && eta > TRANSIT_SLACK + 5) || (bed && a.waitT > 3 && eta > 6);
  }
  abandonWait(a) {
    this.endChat(a); a.boardT = undefined; a.waitT = 0;
    if (a.activity === 'hana' && a.legs[0]?.eA) { // back down the ramp, then on foot (hanaExit re-plans to the goal)
      const e = a.legs[0].eA; a.state = 'walking'; a.activity = 'walking'; a.path = [e.top, e.bottom, e.foot]; a.pathIdx = 0; a.then = 'hanaExit'; a.reqSeq++;
      return;
    }
    if (a.activity === 'bus') a.waitFor?.from?.waiters?.delete(a);
    a.waitFor = null; a.legs = []; a.slot = null;
    const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive');
  }

  /** Hana Line station geometry (platforms from SkyLine.buildPlatforms: side platforms, ramps at both ends). */
  hanaInfo() {
    if (this._hana !== undefined) return this._hana;
    const sky = this.world.sky, P = sky?.path;
    if (!P || !sky.stations?.length || !this.transport?.skyTrains?.length) return (this._hana = null);
    const mid = HANA_EDGE + 1.4;
    this._hana = sky.stations.map((st) => {
      const q0 = P.at(st.s);
      // straight track through the station: local frame (along the line, offset to its left)
      const pt = (along, off) => [q0.x + q0.dx * along + q0.dz * off, q0.z + q0.dz * along - q0.dx * off];
      const sides = {};
      for (const side of [-1, 1]) sides[side] = { ends: [-1, 1].map((e) => ({ e, foot: pt(e * 23.2, side * mid), bottom: pt(e * 22.2, side * mid), top: pt(e * 18.6, side * mid) })) };
      return { st, q0, pt, sides };
    });
    return this._hana;
  }

  /** Platform deck height at (x,z) for someone on a Hana station platform or ramp. */
  platformHeight(h, x, z) {
    const u = Math.abs((x - h.q0.x) * h.q0.dx + (z - h.q0.z) * h.q0.dz);
    return u <= 19 ? 0.95 : u <= 22.6 ? 0.95 - ((u - 19) / 3.6) * 0.79 : this.ground.heightAt(x, z);
  }

  /** A Hana train standing at this station, running in `dir` (its doors face the `dir` platform). */
  skyAt(h, dir) {
    const L = this.world.sky.path.length;
    for (const t of this.transport?.skyTrains || []) {
      if (t.state !== 'dwell' || t.dir !== dir) continue;
      const d = Math.abs((((t.s - h.st.s) % L) + L) % L); if (Math.min(d, L - d) < 12) return t;
    }
    return null;
  }

  rideSky(a, dt) {
    const t = a.sky, leg = a.legs[0];
    if (t.pos) a.pos.set(t.pos.x, 0, t.pos.z);
    if (!leg || this.skyAt(leg.B, leg.dir) !== t) { a.alightT = undefined; return; }
    if (a.alightT === undefined) a.alightT = 0.3 + this.rnd() * 2.4;
    a.alightT -= dt; if (a.alightT > 0) return;
    // step off onto the platform edge, walk to the ramp and down to the street
    const along = ((a.id * 5) % 25) - 12, [x, z] = leg.B.pt(along, leg.dir * (HANA_EDGE + 0.45));
    a.pos.set(x, 0, z); a.prev.copy(a.pos); a.sky = null; a.alightT = undefined; a.plat = leg.B; a.scripted = true;
    const q = leg.B.q0; a.yaw = Math.atan2(q.dz * leg.dir, -q.dx * leg.dir);
    const e = leg.eB, [ix, iz] = leg.B.pt(along, leg.dir * (HANA_EDGE + 1.4));
    a.state = 'walking'; a.activity = 'walking'; a.path = [[ix, iz], e.top, e.bottom, e.foot]; a.pathIdx = 0; a.then = 'hanaExit'; a.reqSeq++;
  }

  /** Tram waiters look out at the tracks (where the tram will pull in). */
  trackYaw(a, stop) {
    const tram = this.transport?.trams?.find((t) => (t.line ?? 1) === stop.line && t.path);
    const p = tram?.path.at(stop.s ?? tram.path.project(stop.pos.x, stop.pos.z));
    return p ? Math.atan2(p.x - a.pos.x, p.z - a.pos.z) : a.yaw;
  }

  leaveOnTrain(a, train) {
    a.state = 'away'; a.slot = null; a.boardT = undefined;
    const inst = this.shifts.instance(a);
    if (a.home.offIsland || !inst) a.returnAt = this.shifts.nextStart(a) - 0.45;
    else { a.awayShift = inst.start; a.returnAt = inst.end; }
    if (a.returnAt < this.gameTime) a.returnAt = this.gameTime + 0.5;
    if (a.onShift && a.home.offIsland) this.shifts.clockOut(a);
    train.boarded = (train.boarded || 0) + 1; this.endChat(a);
  }

  update(dt, hour, day) {
    this.acc = Math.min(this.acc + dt, TICK * 4);
    let ticks = 0;
    while (this.acc >= TICK && ticks < 4) { this.acc -= TICK; ticks++; this.tick(TICK, hour, day); }
    this.alpha = this.acc / TICK;
    this.lod.update(dt);
    this.jobs?.update();
    this.updateViews(dt);
  }

  tick(dt, hour, day) {
    const prevAbs = this.gameTime;
    this.gameTime = (day - 1) * 24 + hour; this.hour = hour; this.day = day;
    const dh = Math.max(0, this.gameTime - prevAbs);
    // path requests: resumable A* jobs, time-sliced so one long search never hitches a frame
    const t0 = performance.now();
    let started = 0;
    while (performance.now() - t0 < PATH_MS) {
      if (!this.job) {
        if (!this.queue.length || started >= PATH_BUDGET) break;
        const req = this.queue.shift();
        if (req.id !== req.a.reqSeq || req.a.state !== 'walking') continue; // superseded request
        started++;
        this.job = { req, j: this.astar.begin(req.a.pos.x, req.a.pos.z, req.tx, req.tz) };
      }
      const { req, j } = this.job;
      if (req.id !== req.a.reqSeq || req.a.state !== 'walking') { if (!j.done) this.astar.active = null; this.job = null; continue; }
      if (!j.done) this.astar.advance(j, 1500);
      if (!j.done) continue;
      this.job = null;
      const { a, tx, tz, then, id } = req;
      if (id !== a.reqSeq || a.state !== 'walking') continue;
      this.applyPath(a, j.path, tx, tz, then);
    }
    const train = this.transport?.train;
    const hurry = this.rain ? 1.28 : 1, TS = Math.max(1, this.timeScale || 1), lateNight = hour >= 22 || hour < 5;
    const L = this.lod; L.tickN++;
    const near = (this.nearList ||= []); near.length = 0;
    const tickDt = dt;
    for (const a of this.agents) {
      const adt = L.step(a, tickDt); if (!adt) continue; // multi-rate: mid / far citizens tick less often
      if (!a.tier) near.push(a);
      const dt = adt, dh = Math.max(0, this.gameTime - (a.lastT ?? prevAbs)); a.lastT = this.gameTime;
      a.prev.copy(a.pos); a.prevYaw = a.yaw;
      if (a.ghost > 0) a.ghost -= dt;
      a.decay(dh);
      if (hour < 5 && a.day !== day) a.day = day;
      switch (a.state) {
        case 'walking':
          if (a.hop) { const then = a.hop.then; if (L.advanceHop(a, dt)) this.onArrive(a, then); break; }
          if (a.pathPending || !a.path) break;
          // night: an undrawn walker still out on a long evening trip finishes it as a timed hop (checked every ~2 s)
          if (lateNight && !a.view && !a.scripted && a.then === 'arrive' && ((a.hopChk = (a.hopChk || 0) + 1) % 20) === 0) {
            const e = a.path[a.path.length - 1]; if (!a.friend && Math.hypot(e[0] - a.pos.x, e[1] - a.pos.z) > 25) { this.lod.hop(a, e[0], e[1], 'arrive', true); break; }
          }
          a.blocked = !a.scripted && (this.crossingBlocks(a) || !!this.transport?.traffic?.walkerHold(a, a.then)); // + walk signals / gaps (TrafficControl)
          if (a.blocked) break;
          // out of everyone's sight walkers make up time (the town's clock runs faster than legs do)
          // ... and keep pace when the clock is sped up (on-screen walkers always move at real walking speed)
          // (at night the unrendered ones near the camera too: the few drawn walkers are the night's life, the rest go home)
          const unseen = a.tier ? Math.min(12, 6 * TS) : !a.view ? (lateNight || Math.abs(a.pos.x - this.focus.x) + Math.abs(a.pos.z - this.focus.z) > this.focusRadius + 25 ? Math.min(12, 3 * TS) : Math.min(8, TS)) : 1;
          if (a.step(dt, unseen * hurry * (a.goal?.run ? 1.75 : 1) * (a.throttle ?? 1) * (a.then === 'board' || a.then === 'trainboard' || a.then === 'busboard' ? 1.15 : 1) * (a.ride === 'scooter' && a.then === 'arrive' ? this.resident?.scooterPace?.() ?? SCOOTER_MUL : 1), SCRIPTED.has(a.then) ? null : this.nav)) this.onArrive(a, a.then);
          break;
        case 'activity': case 'indoors':
          a.satisfy(a.activity, dh);
          if (a.chatWith) a.satisfy('chat', dh);
          if (this.gameTime >= a.until && !a.llmChat) this.nextActivity(a, hour);
          break;
        case 'waiting':
          if (a.activity === 'platform') {
            if (train?.dwelling) {
              if (a.boardT === undefined) a.boardT = 0.3 + this.rnd() * 3.2;
              a.boardT -= dt;
              if (a.boardT <= 0) { // step up to the nearest door
                this.endChat(a);
                const x = Math.max(-TRAIN_HALF, Math.min(TRAIN_HALF, a.pos.x)) + (this.rnd() - 0.5) * 1.2;
                this.walkTo(a, x, PLATFORM_EDGE_Z, 'trainboard');
              }
            } else a.boardT = undefined;
          } else if (a.activity === 'hana') {
            const leg = a.legs[0], t = leg && this.skyAt(leg.A, leg.dir);
            a.waitT = (a.waitT || 0) + dt;
            if (!t && leg && this.waitTooLong(a, this.transport?.skyEta ? this.transport.skyEta(leg.A.st.s, leg.dir) : 0)) { this.abandonWait(a); break; }
            if (t) {
              if (a.boardT === undefined) a.boardT = 0.3 + this.rnd() * 2.2;
              a.boardT -= dt;
              if (a.boardT <= 0) { // step to the platform edge (doors open)
                this.endChat(a); a.boardT = undefined;
                const q = leg.A.q0, along = (a.pos.x - q.x) * q.dx + (a.pos.z - q.z) * q.dz;
                const [x, z] = leg.A.pt(Math.max(-12, Math.min(12, along)), leg.dir * (HANA_EDGE + 0.4));
                a.state = 'walking'; a.activity = 'walking'; a.path = [[x, z]]; a.pathIdx = 0; a.then = 'hanaBoard'; a.reqSeq++;
              }
            } else a.boardT = undefined;
          } else if (a.activity === 'bus') {
            const leg = a.waitFor, T = this.transport, v = leg && T?.busAt(leg.from.id, leg.line, leg.to.id);
            a.waitT = (a.waitT || 0) + dt;
            if (!leg || (!v && this.waitTooLong(a, (T?.busEta ? T.busEta(leg.from.id, leg.line, leg.to.id) : Infinity) - (BUS_SLACK - TRANSIT_SLACK)))) { this.abandonWait(a); break; }
            if (v?.pos) {
              if (a.boardT === undefined) a.boardT = 0.2 + this.rnd() * 1.4;
              a.boardT -= dt;
              if (a.boardT <= 0) { // step up to the front door
                this.endChat(a); a.boardT = undefined; a.boardBus = v; v.boarding.add(a);
                const p = T.buses.door(v, {}); this.walkTo(a, p.x, p.z, 'busboard');
              }
            } else a.boardT = undefined;
          } else if (a.activity === 'tram') {
            const tram = this.transport?.tramAt(a.waitFor.from.id);
            a.waitT = (a.waitT || 0) + dt;
            if (!tram && this.waitTooLong(a, this.transport?.tramEta ? this.transport.tramEta(a.waitFor.from.id) : 0)) { this.abandonWait(a); break; }
            if (tram?.pos) {
              if (a.boardT === undefined) a.boardT = this.rnd() * 1.6;
              a.boardT -= dt;
              if (a.boardT <= 0) {
                this.endChat(a); a.boardT = undefined;
                const dx = a.waitFor.from.pos.x - tram.pos.x, dz = a.waitFor.from.pos.z - tram.pos.z, l = Math.hypot(dx, dz) || 1;
                const sx = -dz / l, sz = dx / l, side = ((a.id % 5) - 2) * 0.7; // spread along the tram's flank
                this.walkTo(a, tram.pos.x + (dx / l) * 1.55 + sx * side, tram.pos.z + (dz / l) * 1.55 + sz * side, 'board');
              }
            } else a.boardT = undefined;
          }
          break;
        case 'riding':
          if (a.inCab) { if (this.gameTime >= (a.shiftEnd || 0)) { this.shifts.clockOut(a); this.jobs.exitCab(a); } break; } // in a vehicle (vehicles agent): shift over → hand over at the depot
          if (a.sky) { this.rideSky(a, dt); break; }
          if (a.tram?.pos) a.pos.set(a.tram.pos.x, 0, a.tram.pos.z);
          if (a.tram?.bus) { // Ever Bus: off at our stop (or wherever the run ends / the bus stops serving our stop)
            const v = a.tram, here = v.dwellingAt === a.rideTo.id, lost = a._evict || (!v.trip && v.v < 0.05) || (v.dwellingAt && !here && !this.transport.buses.serves(v, v.dwellingAt, a.rideTo.id));
            if (here || lost) {
              if (a.alightT === undefined) a.alightT = 0.3 + this.rnd() * 1.6;
              a.alightT -= dt; if (a.alightT <= 0 || (lost && v.state === 'drive')) this.alightBus(a, v);
            }
            break;
          }
          if (a.tram && a.tram.dwellingAt === a.rideTo.id) {
            if (a.alightT === undefined) a.alightT = 0.4 + this.rnd() * 2;
            a.alightT -= dt;
            if (a.alightT <= 0) {
              const t = a.tram, dx = a.rideTo.pos.x - t.pos.x, dz = a.rideTo.pos.z - t.pos.z, l = Math.hypot(dx, dz) || 1;
              const side = ((a.id % 5) - 2) * 0.7;
              a.pos.set(t.pos.x + (dx / l) * 1.6 - (dz / l) * side, 0, t.pos.z + (dz / l) * 1.6 + (dx / l) * side); a.prev.copy(a.pos);
              a.yaw = Math.atan2(dx, dz); a.tram = null; a.state = 'idle'; a.alightT = undefined;
              if (a.resident) this.resident?.event({ type: 'alighted', at: a.rideTo.name, text: `got off the tram at ${a.rideTo.name}` });
              a.legs = [];
              const d = this.destFor(a, a.goal); this.requestPath(a, d.x, d.z, 'arrive');
            }
          }
          break;
        case 'away':
          if (this.gameTime >= a.returnAt && train?.dwelling) {
            if (a.alightT === undefined) a.alightT = 0.2 + this.rnd() * 3.5;
            a.alightT -= dt;
            if (a.alightT <= 0) {
              const x = (this.rnd() * 2 - 1) * TRAIN_HALF;
              a.pos.set(x, 0, PLATFORM_EDGE_Z); a.prev.copy(a.pos); a.yaw = 0; a.alightT = undefined;
              if (a.awayShift) { a.doneShift = a.awayShift; a.awayShift = 0; }
              a.state = 'idle'; train.alighted = (train.alighted || 0) + 1;
            }
          } else a.alightT = undefined;
          break;
        case 'idle': default: {
          const g = this.choose(a, hour);
          this.travel(a, g);
        }
      }
    }
    this.separate(dt);
    if (this.resident) this.resident.tick(dt, dh);
    this.walkTogether();
    for (const a of near) {
      a.vel = Math.hypot(a.pos.x - a.prev.x, a.pos.z - a.prev.z) / dt;
      // hemmed in (narrow kerb, someone standing in the way)? after a moment, squeeze past instead of jamming
      a.jam = a.state === 'walking' && a.path && !a.blocked && a.vel < 0.45 ? (a.jam || 0) + dt : 0;
      const vis = a.visibleInWorld; // stepping out of a door / off a train → springy pop-in
      if (vis && a.wasVis === false) { a.appearT = 1; this.viewTimer = 0; }
      a.wasVis = vis; if (a.appearT > 0) a.appearT -= dt;
    }
    this.social(dt);
  }

  applyPath(a, p, tx, tz, then) {
    a.pathPending = false;
    if (!p) {
      // unreachable: in view, think again (pick another plan); off-screen, quietly arrive
      if (a.view && (a.retries = (a.retries || 0) + 1) <= 2 && then === 'arrive') { a.state = 'idle'; a.slot = null; return; }
      a.retries = 0; a.ghost = a.view ? 0.7 : 0; a.pos.set(tx, a.pos.y, tz); a.prev.copy(a.pos); this.onArrive(a, then); return;
    }
    a.retries = 0;
    // the walker may have been nudged while the route was computed: start from where they stand now
    if (p.length && Math.hypot(p[0][0] - a.pos.x, p[0][1] - a.pos.z) > 0.05) p[0] = [a.pos.x, a.pos.z];
    a.path = p; a.pathIdx = 0; a.then = then;
  }

  nextActivity(a, hour) {
    if (a.resident) this.resident?.onEnd(a);
    const g = this.choose(a, hour), cur = a.goal;
    const wasIn = a.state === 'indoors', willIn = this.isIndoors(a, g);
    if (cur && g.poi === cur.poi && g.kind === cur.kind && wasIn === willIn && !!g.seat === !!cur.seat) { a.until = this.gameTime + (g.duration ?? 0.5); return; }
    if (cur && wasIn && willIn && g.poi === cur.poi) { this.beginActivity(a, g); return; } // e.g. asleep → pottering at home
    this.endChat(a);
    if (cur?.perch && !wasIn && cur.spot) { if (cur.perch.by === a) cur.perch.by = null; a.pos.set(cur.spot.x, 0, cur.spot.z); a.prev.copy(a.pos); a.ghost = Math.max(a.ghost, 0.25); } // climb down
    if (wasIn) { // step out of the door
      if (cur?.poi?.pos) a.pos.copy(this.doorPoint(a, cur.poi)); a.pos.y = 0; a.prev.copy(a.pos);
      if (cur?.poi?.face !== undefined) a.yaw = cur.poi.keeperFace ?? cur.poi.face;
    }
    this.travel(a, g);
  }

  /** Level crossings: walkers wait behind the gate while the bells ring or the arms are down (main-line LCs and
   *  Hana Line diagonals alike — measured along/across the crossing's own track direction). Anyone already between
   *  the gates keeps going and clears the tracks. */
  crossingBlocks(a) {
    const [tx, tz] = a.path[a.pathIdx] || [a.pos.x, a.pos.z];
    for (const c of this.world.crossings || []) {
      if (!(c.want || c.closed > 0.1)) continue;
      const px = a.pos.x - c.x, pz = a.pos.z - c.z;
      if (px * px + pz * pz > 900) continue;
      let ux, uz; // unit vector along the track
      if (c.t) [ux, uz] = c.t; else if (c.axis === 'x') { ux = 0; uz = 1; } else if (c.axis === 'z') { ux = 1; uz = 0; } else { ux = Math.sin(c.angle); uz = Math.cos(c.angle); }
      const along = px * ux + pz * uz, across = px * uz - pz * ux;
      const hana = c.line === 'hana' || c.axis === 'none';
      const inner = hana ? 4.6 : 2.9;                     // danger band half-width around the track centreline
      if (Math.abs(across) <= inner) continue;            // already between the gates: keep going, clear the tracks
      const qx = tx - c.x, qz = tz - c.z, nAlong = qx * ux + qz * uz, nAcross = qx * uz - qz * ux;
      if (Math.sign(nAcross) === Math.sign(across) && Math.abs(nAcross) >= inner) continue; // not heading over
      // where (and how soon) this leg of the walk would enter the band — works for oblique approaches too
      const f = (Math.abs(across) - inner) / Math.max(1e-6, Math.abs(across - nAcross));
      const segLen = Math.hypot(tx - a.pos.x, tz - a.pos.z);
      if (f * segLen > 2.6) continue;                     // not at the gate yet
      const entry = along + (nAlong - along) * f;
      const halfRoad = Math.max(c.w / 2, (c.hw ?? c.w / 2) + 3.2) + 2;
      if (Math.abs(entry) > halfRoad) continue;
      a.yaw = Math.atan2(-uz * Math.sign(across), ux * Math.sign(across));
      return true;
    }
    return false;
  }

  /** Local avoidance: walkers keep a personal radius from everyone and step left (keep-left town) for oncoming people. */
  separate(dt) {
    const G = this.grid; G.clear();
    const key = (i, j) => i * 4096 + j, list = this.nearList || this.agents; // only the near tier jostles
    for (const a of list) {
      if (!a.visibleInWorld || a.state === 'idle') continue;
      const k = key(Math.floor(a.pos.x / 1.5), Math.floor(a.pos.z / 1.5));
      let b = G.get(k); if (!b) G.set(k, (b = [])); b.push(a);
    }
    for (const a of list) {
      a.throttle = 1;
      if (a.state !== 'walking' || !a.visibleInWorld || a.scripted) continue;
      const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
      const ci = Math.floor(a.pos.x / 1.5), cj = Math.floor(a.pos.z / 1.5);
      let px = 0, pz = 0;
      const end = a.path?.[a.path.length - 1];
      const nearEnd = !!end && a.pathIdx >= a.path.length - 1 && Math.hypot(end[0] - a.pos.x, end[1] - a.pos.z) < 1.2;
      const moving = !!a.path && !a.blocked;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const cell = G.get(key(ci + di, cj + dj)); if (!cell) continue;
        for (const b of cell) {
          if (b === a) continue;
          const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z, d2 = dx * dx + dz * dz;
          const bWalk = b.state === 'walking' && b.path && !b.blocked;
          if (!bWalk && a.jam > 1.2) continue; // squeezing past
          if (!bWalk && !b.sitting && !b.plat && !b.goal?.perch && d2 < 0.64 && b.state !== 'walking') { // the person in the way steps aside a touch
            const sx = fz * (dx * fz - dz * fx > 0 ? -1 : 1), sz = -fx * (dx * fz - dz * fx > 0 ? -1 : 1), nx = b.pos.x + sx * 0.04, nz = b.pos.z + sz * 0.04;
            const cb = this.nav.costAtWorld(nx, nz); if (cb > 0 && cb < 3) { b.pos.x = nx; b.pos.z = nz; }
          }
          const R = bWalk ? 0.85 : nearEnd ? 0.75 : 1.0;
          if (d2 < R * R) {
            const d = Math.sqrt(d2);
            if (d < 1e-3) { px += hash(a.id) - 0.5; pz += hash(a.id + 9) - 0.5; continue; }
            const w = ((R - d) / R) * (bWalk ? 0.55 : 1);
            px += (dx / d) * w; pz += (dz / d) * w;
          }
          if (moving && d2 < 12) {
            const along = -(dx * fx + dz * fz), lat = -(dx * fz - dz * fx);
            const head = fx * Math.sin(b.yaw) + fz * Math.cos(b.yaw);
            if (bWalk && along > 0 && head < -0.4 && Math.abs(lat) < 0.9) { const s = (1 - along / 3.5) * 0.35; px += fz * s; pz -= fx * s; } // oncoming: drift left early
            else if (along > 0 && along < 1.8 && Math.abs(lat) < 0.85 && (!bWalk || head > 0.3) && !(nearEnd && !bWalk)) {
              // someone just ahead (slower walker, or a person standing in the way): ease off and step round on the right
              a.throttle = Math.min(a.throttle, bWalk ? Math.max(0.35, (b.speed / a.speed) * 0.95) : 0.6 + 0.3 * (along / 1.8));
              const s = (1 - along / 1.8) * (bWalk ? 0.5 : 0.9) * (lat < -0.05 ? -1 : 1); px -= fz * s; pz += fx * s;
            }
          }
        }
      }
      const m = Math.hypot(px, pz); if (m < 1e-4) continue;
      const k = Math.min(0.16, m * 0.25) / m;
      const nx = a.pos.x + px * k, nz = a.pos.z + pz * k;
      const c0 = this.nav.costAtWorld(a.pos.x, a.pos.z), c1 = this.nav.costAtWorld(nx, nz);
      if (c1 > 0 && (c1 < 3 || c0 >= 3)) { a.pos.x = nx; a.pos.z = nz; }
      else { // slide along the obstacle on one axis
        const cx = this.nav.costAtWorld(nx, a.pos.z), cz = this.nav.costAtWorld(a.pos.x, nz);
        if (cx > 0 && (cx < 3 || c0 >= 3)) a.pos.x = nx; else if (cz > 0 && (cz < 3 || c0 >= 3)) a.pos.z = nz;
      }
    }
  }

  line(a) {
    const h = this.hour, r = this.rnd();
    let pool = null;
    if (a.age < 12 && r < 0.75) pool = CHATTER_BY.kids;
    else if (a.age < 18 && r < 0.6) pool = CHATTER_BY.teen;
    else if (a.onShift && r < 0.4) pool = CHATTER_BY.shift;
    else if (this.rain && r < 0.45) pool = CHATTER_BY.rain;
    else if (a.activity === 'break' && r < 0.6) pool = CHATTER_BY.work;
    else if (r < 0.55) pool = h < 10.5 ? CHATTER_BY.morning : h < 14 ? CHATTER_BY.noon : h < 20 ? CHATTER_BY.evening : CHATTER_BY.night;
    pool ||= CHATTER;
    return pool[Math.floor(this.rnd() * pool.length)];
  }

  social(dt) {
    const t = this.gameTime;
    const can = (a) => (a.state === 'activity' || a.state === 'waiting') && !a.chatWith && !a.resident && a.ghost <= 0 && SOCIAL.has(a.activity) && !a.goal?.perch && !a.callout;
    const pool = this.nearList?.length ? this.nearList : this.agents;
    for (let i = 0; i < 6; i++) {
      const a = pool[Math.floor(this.rnd() * pool.length)]; if (!a) break;
      if (!can(a) || this.rnd() > a.needs.social + 0.2) continue;
      let busy = false; // one conversation per little group, so a crowd isn't a wall of bubbles
      for (const b of pool) if (b.chatWith && (a.pos.x - b.pos.x) ** 2 + (a.pos.z - b.pos.z) ** 2 < 9) { busy = true; break; }
      if (busy) continue;
      for (const b of pool) {
        if (b === a || !can(b)) continue;
        const d2 = (a.pos.x - b.pos.x) ** 2 + (a.pos.z - b.pos.z) ** 2;
        if (d2 < 2.6 * 2.6) {
          a.chatWith = b; b.chatWith = a; a.chatUntil = b.chatUntil = t + 0.25 + this.rnd() * 0.3;
          a.restYawChat = a.yaw; b.restYawChat = b.yaw;
          const yab = Math.atan2(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
          if (!a.sitting) a.yaw = yab; else a.yaw = a.yaw + wrap(yab - a.yaw) * 0.25; // sitters just turn their head-ish
          if (!b.sitting) b.yaw = yab + Math.PI; else b.yaw = b.yaw + wrap(yab + Math.PI - b.yaw) * 0.25;
          a.speaking = true; b.speaking = false; a.turnT = 2 + this.rnd() * 1.5; a.chatText = this.line(a); b.chatText = null;
          bus.emit('chat', { a, b });
          break;
        }
      }
    }
    for (const a of this.agents) {
      if (!a.chatWith || a.llmChat) continue; // the resident's conversations are paced by Body.js
      if (t > a.chatUntil) { this.endChat(a); continue; }
      if (a.speaking) { // take turns: one speaks, the other listens and nods
        a.turnT -= dt;
        if (a.turnT <= 0) { const b = a.chatWith; a.speaking = false; a.chatText = null; b.speaking = true; b.turnT = 1.8 + this.rnd() * 1.8; b.chatText = this.line(b); }
      }
    }
  }

  endChat(a) {
    const b = a.chatWith;
    for (const x of [a, b]) {
      if (!x) continue;
      x.chatWith = null; x.chatText = null; x.speaking = false;
      if (x.restYawChat !== undefined && x.state === 'activity') x.yaw = x.restYawChat;
      x.restYawChat = undefined;
    }
  }

  // ---------------- views (rendering side) ----------------
  updateViews(dt) {
    this.viewTimer = (this.viewTimer || 0) - dt;
    if (this.viewTimer <= 0) { this.viewTimer = 0.35; this.assignViews(); }
    const alpha = this.alpha ?? 1, now = performance.now() / 1000;
    this.umbrella += ((this.rain ? 1 : 0) - this.umbrella) * Math.min(1, dt * 1.5);
    for (const a of this.agents) {
      const v = a.view; if (!v) continue;
      const size = CHAR_SCALE * (a.size || 1);
      const seat = a.resident ? this.seatFor(a) : null;
      // pop: a springy little hop out of doorways, a squash-and-shrink back in
      if (v.leaving || (!a.visibleInWorld && !seat)) { v.leaving = true; v.pop = (v.pop ?? 1) - dt * 3.6; if (v.pop <= 0) { this.views.release(v); a.view = null; continue; } }
      else v.pop = Math.min(1, (v.pop ?? 1) + dt * 3.2);
      const k = Math.max(0, v.pop);
      let s, sy, hop;
      if (v.leaving) { const u = 1 - k; s = 1 - u * u * u; sy = s * (1 - 0.22 * Math.sin(Math.PI * Math.min(1, u * 1.6))); hop = Math.sin(Math.PI * u) * 0.18; }
      else if (k < 1) { const c1 = 1.9, c3 = c1 + 1, q = k - 1; s = 1 + c3 * q * q * q + c1 * q * q; sy = s * (1 + 0.14 * Math.sin(Math.PI * k)); hop = Math.sin(Math.PI * k) * 0.3; }
      else { s = 1; sy = 1; hop = 0; }
      const sxz = s * (1 - (sy - s) * 0.5);
      v.root.scale.set(size * Math.max(0.001, sxz), size * Math.max(0.001, sy), size * Math.max(0.001, sxz));
      if (!v.leaving) { // freeze in place while shrinking away (riders' sim position follows the tram)
        v.x = a.prev.x + (a.pos.x - a.prev.x) * alpha; v.z = a.prev.z + (a.pos.z - a.prev.z) * alpha;
      }
      const perchY = a.state === 'activity' && a.goal?.perch?.y != null && a.goal.perch.by === a ? a.goal.perch.y : null;
      const gy = perchY ?? (a.plat ? this.platformHeight(a.plat, v.x, v.z) : this.ground.heightAt(v.x, v.z)) + (a.sitting && a.state === 'activity' ? SIT_Y : 0);
      this.views.setUniform(v, this.dress(a));
      v.y = v.y === undefined ? gy : v.y + (gy - v.y) * Math.min(1, dt * 14); // ease up/down kerbs & steps
      const scoot = a.resident && a.ride === 'scooter' && a.state === 'walking' && !v.leaving;
      let yaw = a.yaw, turn = a.vel > 0.3 ? 7 : 5;
      if (a.resident) { // seated in a vehicle (exact pose from its mesh this frame) · on the scooter · eased in and out of both
        let tx = v.x, ty = v.y + hop, tz = v.z;
        if (seat) { const p = this.seatPose(a, seat); tx = p.x; ty = p.y; tz = p.z; yaw = p.yaw; turn = 12; v.y = p.y; }
        else if (scoot) ty += SCOOTER_Y;
        const key = seat ? 'seat' : scoot ? 'scooter' : '';
        if (v.rideKey !== undefined && v.rideKey !== key) { // glide the last step in / out of the seat; a longer way (a door further down the car) is a pop instead of a slide
          v.bx = v.root.position.x - tx; v.by = v.root.position.y - ty; v.bz = v.root.position.z - tz;
          if (Math.hypot(v.bx, v.bz) > 2.5) { v.bx = v.by = v.bz = 0; v.pop = 0; }
        }
        v.rideKey = key;
        const e = Math.exp(-dt * 7); v.bx = (v.bx || 0) * e; v.by = (v.by || 0) * e; v.bz = (v.bz || 0) * e;
        v.root.position.set(tx + v.bx, ty + v.by, tz + v.bz);
      } else v.root.position.set(v.x, v.y + hop, v.z);
      // smooth turning, a little faster when standing still
      let dy = wrap(yaw - v.root.rotation.y);
      v.root.rotation.y += dy * Math.min(1, dt * turn);
      // animation
      let anim = 'idle', ts = 1;
      const moving = a.vel > 0.3 && !v.leaving;
      if (moving && a.goal?.run && a.vel > 2.8) { anim = 'sprint'; ts = Math.max(0.6, Math.min(1.5, a.vel / (STRIDE * 1.9 * (a.size || 1)))); }
      else if (moving) { anim = 'walk'; ts = Math.max(0.55, Math.min(1.7, a.vel / (STRIDE * (a.size || 1)))); }
      else if (a.chatWith) anim = a.speaking ? (Math.floor(now / 2.2 + a.id) % 3 === 2 ? 'emote-yes' : 'interact-right') : (Math.floor(now / 1.7 + a.id * 0.37) % 3 === 0 ? 'emote-yes' : (a.sitting ? 'sit' : 'idle'));
      else if (a.state === 'activity') anim = this.activityAnim(a, now);
      if (a.sitting && a.state === 'activity' && !moving) anim = 'sit';
      if (seat) { anim = 'sit'; ts = 1; } else if (scoot) { anim = 'drive'; ts = 1; }
      // beach activities pose the view themselves (lying down, swimming, strolling the waterline, ball games)
      const bp = a.goal?.beach && a.state === 'activity' && !v.leaving && this.beachLife ? this.beachLife.pose(a, v, dt, now, this) : null;
      if (bp) { anim = bp.anim; ts = bp.ts ?? 1; } else if (v.posed) this.beachLife?.unpose(v);
      this.views.play(v, anim, { timeScale: ts, fade: moving || anim === 'walk' ? 0.18 : 0.3 });
      v.mixer.update(dt);
      if (a.hand || a.holding) this.holdHands(a, v);
      // umbrellas out in the rain (not under a stall, not while sitting)
      const umb = this.umbrella * (a.state !== 'indoors' && !a.sitting && !a.plat && a.activity !== 'yatai' && !seat && !scoot ? 1 : 0) * (hash(a.id * 3.3) < 0.85 ? 1 : 0);
      v.umb = (v.umb ?? 0) + (umb - (v.umb ?? 0)) * Math.min(1, dt * 3);
      this.views.setUmbrella(v, v.umb, a.umbrellaColor || 0);
    }
    if (this.resident?.agent) this.updateResidentRide(dt);
  }

  // ---------------- the resident's rides (rendering side; costs nothing when there is no resident) ----------------
  /** The vehicle the resident is seated in: { kind, obj (tram mesh / Hana car), bus } or null. */
  seatFor(a) {
    if (a.state !== 'riding' || a.inCab) return null;
    if (a.sky) { const c = a.sky.cars?.[0]; return c ? { kind: 'sky', obj: c } : null; } // the lead car (where the sim keeps them)
    const t = a.tram; if (!t?.pos) return null;
    if (t.bus) return { kind: 'bus', bus: t };
    return t.mesh ? { kind: 'tram', obj: t.mesh } : null;
  }

  /** World pose of the resident's seat this frame (the vehicle has already moved: TransportManager updates first). */
  seatPose(a, seat) {
    const S = SEAT[seat.kind], o = seat.obj, b = seat.bus;
    const px = o ? o.position.x : b.pos.x, py = o ? o.position.y : (b.pos.y || 0), pz = o ? o.position.z : b.pos.z;
    const h = o ? o.rotation.y : (b.heading ?? Math.atan2(b.fwd.x, b.fwd.z));
    const who = o || b;
    if (a.seatOf !== who) { // a seat on boarding: a window seat on the side nearer the camera (the roof hides the far one)
      a.seatOf = who;
      a.seatSide = Math.cos(h) * CAM_DIR[0] - Math.sin(h) * CAM_DIR[1] > 0 ? 1 : -1; // local +x points (cos h, −sin h)
      a.seatZ = S.z[(a.id + Math.floor(Math.random() * 7)) % S.z.length];
    }
    const lx = a.seatSide * S.x, lz = a.seatZ, c = Math.cos(h), s = Math.sin(h);
    return { x: px + lx * c + lz * s, y: py + S.y, z: pz - lx * s + lz * c, yaw: h }; // facing the way it goes
  }

  /** Make a tram's windows (or a Hana car's shell) see-through while the resident rides in it; restore after. */
  seeThrough(obj, on) {
    if (!obj) return;
    const tram = obj.userData.length != null; // tramModel: only the window band; Kenney train cars: the whole shell
    obj.traverse((o) => {
      if (tram && o.name === 'belt') { o.visible = !on; return; } // the solid core behind the glass: open the cabin up
      if (!o.isMesh || (tram && o.name !== 'windows')) return;
      if (on && !o.userData.opaqueMat) {
        const src = o.material, m = src.clone();
        m.userData = { ...src.userData }; delete m.userData.lalaPatched; m.onBeforeCompile = () => {}; patchMaterial(m);
        m.transparent = true; m.opacity = tram ? 0.4 : 0.55; m.depthWrite = !tram; // (a whole shell: its nearest faces only, not every inner face)
        if (src.userData.nightIntensity != null) nightMaterials.add(m);
        o.userData.opaqueMat = src; o.material = m;
      } else if (!on && o.userData.opaqueMat) {
        nightMaterials.delete(o.material); o.material.dispose(); o.material = o.userData.opaqueMat; o.userData.opaqueMat = null;
      }
    });
  }

  loadScooter() {
    if (this.scooter) return;
    this.scooter = { mesh: null, parked: null };
    new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/models/vehicles/scooter.glb`).then((g) => {
      const m = g.scene;
      m.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; patchMaterial(o.material); } });
      m.visible = false; this.views.scene.add(m); this.scooter.mesh = m;
    }).catch((e) => console.warn('[resident] scooter model failed to load', e));
  }

  /** Park the scooter beside someone standing at `at` facing `yaw` (right, else left, else behind: never in a wall). */
  parkScooter(at, yaw) {
    const S = this.scooter; if (!S) return;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const [ox, oz] of [[-0.75, 0.2], [0.75, 0.2], [0, -1.1], [0, 0]]) {
      const x = at.x + ox * c + oz * s, z = at.z - ox * s + oz * c;
      if ((!ox && !oz) || this.nav.costAtWorld(x, z) > 0) { S.parked = { x, z, yaw }; return; }
    }
  }

  updateResidentRide(dt) {
    const R = this.resident, a = R.agent, v = a.view;
    // see-through windows on the vehicle they're seated in
    const seat = this.seatFor(a), obj = v && !v.leaving ? seat?.obj || null : null;
    if (obj !== this._seeThru) { this.seeThrough(this._seeThru, false); this.seeThrough(obj, true); this._seeThru = obj; }
    if (!seat) a.seatOf = null;
    // the scooter: under them while riding, parked where they got off, home again overnight
    const S = this.scooter; if (!S) return;
    const riding = a.ride === 'scooter' && a.state === 'walking';
    if (a.ride === 'scooter' && !riding) { a.ride = null; this.parkScooter(a.pos, a.yaw); } // arrived (or the trip was cut short)
    const own = riding || !!R.hasScooter?.();
    if (riding) S.parked = null;
    else if (own && (!S.parked || (a.state === 'indoors' && a.goal?.kind === 'sleep' && !v && Math.hypot(S.parked.x - a.home.pos.x, S.parked.z - a.home.pos.z) > 30
      && Math.abs(S.parked.x - this.focus.x) + Math.abs(S.parked.z - this.focus.z) > this.focusRadius + 10))) {
      S.home ||= this.doorPoint(a, a.home); this.parkScooter(S.home, a.home.face ?? 0); // by the front door (nobody watching it move)
    }
    const m = S.mesh; if (!m) return;
    if (riding && v && !v.leaving) {
      const r = v.root, y = r.rotation.y;
      m.position.set(r.position.x + Math.sin(y) * SCOOTER_FWD, r.position.y - SCOOTER_Y, r.position.z + Math.cos(y) * SCOOTER_FWD);
      m.rotation.y = y; m.visible = true;
    } else if (own && S.parked) {
      m.position.set(S.parked.x, this.ground.heightAt(S.parked.x, S.parked.z), S.parked.z); m.rotation.y = S.parked.yaw; m.visible = true;
    } else m.visible = false;
  }

  /** Per-activity body language with slow, desynchronised variation so a crowd never moves in lockstep. */
  activityAnim(a, now) {
    if (a.goal?.anims) return a.goal.anims[Math.floor(now / 3.2) % a.goal.anims.length]; // the friends' routine, in sync
    if (a.goal?.anim) return a.goal.anim;
    const kind = a.activity, phase = Math.floor(now / (5 + hash(a.id) * 4) + a.id * 0.61), h = hash(phase * 13.7 + a.id);
    if (kind === 'work') {
      const w = a.job?.wp.kind;
      if (a.frontKeeper) return h < 0.6 ? 'idle' : h < 0.85 ? 'interact-left' : 'emote-yes';
      if (w === 'garden' || w === 'sportsGround' || w === 'shrine') return h < 0.5 ? 'pick-up' : h < 0.8 ? 'interact-right' : 'idle';
      if (w === 'station') return h < 0.55 ? 'idle' : 'interact-left';
      if (a.workPoi?.factory) return h < 0.45 ? 'interact-right' : h < 0.8 ? 'interact-left' : 'idle';
      return h < 0.4 ? 'interact-right' : h < 0.65 ? 'idle' : 'interact-left'; // out front of a studio: on the phone, sketching…
    }
    if (kind === 'square' || kind === 'park' || kind === 'river' || kind === 'garden' || kind === 'break' || kind === 'stroll') return h < 0.82 ? 'idle' : 'emote-yes';
    return ACTIVITY[kind]?.anim || 'idle';
  }

  assignViews() {
    const f = this.focus, R = this.focusRadius;
    const cand = [];
    for (const a of this.agents) {
      const seated = a.resident && this.seatFor(a); // the resident stays drawn, seated, inside the tram / train
      if (!a.visibleInWorld && !seated) { if (a.view) a.view.leaving = true; continue; }
      if (a.hop && !a.view) continue; // mid timed-hop: not really standing there
      const d = Math.abs(a.pos.x - f.x) + Math.abs(a.pos.z - f.z);
      if (d < R) cand.push([d, a]); else if (a.view) { this.views.release(a.view); a.view = null; }
    }
    cand.sort((p, q) => p[0] - q[0]);
    cand.forEach(([, a], i) => {
      if (i < this.visibleCap) {
        if (!a.view) {
          const v = (a.view = this.views.acquire(a.model, this.dress(a)));
          v.x = a.pos.x; v.z = a.pos.z; v.y = undefined; v.root.position.copy(a.pos); v.root.rotation.y = a.yaw; v.umb = this.umbrella;
          // pop only when stepping out of somewhere; people simply walking into the camera's range are already there
          v.pop = a.appearT > 0 ? 0 : 1; v.leaving = false;
        } else if (a.visibleInWorld || seated) a.view.leaving = false;
      } else if (a.view) { this.views.release(a.view); a.view = null; }
    });
  }

  /** Uniform shown while on shift (and on the way to / from it); own clothes otherwise. */
  dress(a) { return a.uniform && (a.onShift || a.goal?.kind === 'work') ? a.uniform : null; }

  /** Make a citizen re-decide right away (emergency callout, call-off). */
  interrupt(a) {
    if (a.state === 'activity' || a.state === 'indoors') a.until = 0;
    else if (a.state === 'walking' && !a.scripted) { a.path = null; a.pathPending = false; a.hop = null; a.state = 'idle'; a.reqSeq++; }
  }

  /** On-duty crew of a vehicle role at a depot (for the vehicles agent). */
  crewFor(role, poiId = null) { return this.jobs?.crewFor(role, poiId) || []; }

  /** Counts by demographic / occupation / sector, jobs and LOD tiers (for the journal UI). */
  census() {
    const byDemographic = { infant: this.infants || 0 }, byOccupation = {}, bySector = {};
    let onShift = 0, named = [];
    for (const a of this.agents) {
      byDemographic[a.status] = (byDemographic[a.status] || 0) + 1;
      if (!a.job) continue;
      const o = a.job.occ, e = (byOccupation[o.id] ||= { label: o.label, sector: o.sector, workers: 0, onShift: 0 });
      e.workers++; if (a.onShift) { e.onShift++; onShift++; }
      const sc = (bySector[o.sector] ||= { label: SECTOR_LABEL[o.sector] || o.sector, workers: 0 }); sc.workers++;
      if (o.special === 'named') named.push(`${o.label}: ${a.name}`);
    }
    const jobs = this.jobs?.summary() || { slots: 0, filled: 0, byWorkplaceKind: {} };
    const occWithSlots = OCCUPATIONS.filter((o) => o.workplace === 'commute' || (this.jobs?.slotsByOcc.get(o.id) || []).length).map((o) => o.id);
    const labels = {}; for (const [k, v] of Object.entries(byDemographic)) labels[k] = STATUS[k]?.label || k;
    return {
      residents: this.agents.filter((a) => a.household).length + (this.infants || 0), simulated: this.agents.length,
      households: this.households.length, housingCapacity: this.housingCapacity, tourists: byDemographic.tourist || 0, inCommuters: byDemographic.inCommuter || 0,
      byDemographic, demographicLabels: labels, byOccupation, bySector, onShift, named,
      jobs: { ...jobs, vacancies: this.vacancies || 0, occupations: OCCUPATIONS.length, occupationsWithSlots: occWithSlots.length, occupationsFilled: Object.keys(byOccupation).length, missing: OCCUPATIONS.filter((o) => !occWithSlots.includes(o.id)).map((o) => `${o.id}@${o.workplace}`) },
      lod: { near: this.lod.counts[0], mid: this.lod.counts[1], far: this.lod.counts[2] },
    };
  }

  setCaps(visible) { this.visibleCap = visible; this.viewTimer = 0; }

  nearestTo(p, r = 2.2) {
    let best = null, bd = r;
    for (const a of this.agents) { if (!a.view) continue; const d = Math.hypot(a.pos.x - p.x, a.pos.z - p.z); if (d < bd) { bd = d; best = a; } }
    return best;
  }

  describe(a) {
    let act = a.chatWith ? `Chatting with ${a.chatWith.name.split(' ')[0]}` : (a.resident && a.state !== 'walking' && a.labelOverride) || ACTIVITY_LABEL[a.activity] || a.activity;
    if (a.state === 'riding') act = a.sky ? 'On the Hana Line' : a.tram?.bus ? (a.tram.type === 'schoolBus' ? 'On the school bus' : `On the ${a.tram.line?.name || 'bus'}`) : ACTIVITY_LABEL.riding;
    else if (a.activity === 'bus') act = `Waiting for the ${a.waitFor?.school ? 'school bus' : this.transport?.buses?.lines.get(a.waitFor?.line)?.name || 'bus'} · ${a.waitFor?.from?.name || ''}`;
    else if (a.activity === 'hana') act = `Waiting for the Hana Line · ${a.legs[0]?.A.st.name || ''}`; else if (a.state === 'away') act = ACTIVITY_LABEL.away;
    else if (a.blocked) act = 'Waiting at the crossing';
    else if (a.state === 'walking' && (a.then === 'board' || a.then === 'trainboard' || a.then === 'busboard')) act = ACTIVITY_LABEL.boarding;
    else if (a.state === 'walking' && a.goal && a.ride === 'scooter') act = `Riding the scooter to ${(ACTIVITY_LABEL[a.goal.kind] || a.goal.kind).toLowerCase()}`;
    else if (a.state === 'walking' && a.goal) act = `Heading to ${(ACTIVITY_LABEL[a.goal.kind] || a.goal.kind).toLowerCase()}`;
    if (this.rain && a.state === 'walking') act += ' (hurrying, rain)';
    const where = a.goal?.poi?.name ? ` · ${a.goal.poi.name}` : a.goal?.poi?.project?.name ? ` · ${a.goal.poi.project.name}` : '';
    const job = a.job ? `${a.occupation.label}${a.job.wp.kind !== 'commute' ? ` · ${a.job.wp.name}` : ''}${a.onShift ? ' (on shift)' : ''}` : a.occupation.label;
    return { name: a.name, occupation: a.castJob || `${job} · ${a.age}`, personality: a.personality.label, activity: act + where, needs: a.needs, uid: a.uid, status: a.status, household: a.household?.id };
  }

  stats() {
    const s = { total: this.agents.length, visible: 0, walking: 0, working: 0, indoors: 0, away: 0, riding: 0 };
    for (const a of this.agents) { if (a.view) s.visible++; if (a.state === 'walking') s.walking++; if (a.activity === 'work') s.working++; if (a.state === 'indoors') s.indoors++; if (a.state === 'away') s.away++; if (a.state === 'riding') s.riding++; }
    return s;
  }
}
