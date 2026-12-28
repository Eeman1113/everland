// node server/life/test/body.test.mjs: tests for server/life/body (no frameworks, no deps).
//   1. seeding from the real saved mind      2. a 2-game-year accelerated life in a fake world (calibration report)
//   3. the vital floor under adversarial input  4. determinism (byte-identical events) and restart continuity
//   5. no Math.random                          6. tick cost and state size        7. perception hides numbers & diagnoses
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BODY_DIR = path.join(HERE, '..', 'body');
const SCRATCH = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live';
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('  FAIL', msg); } };
const section = (s) => console.log(`\n# ${s}`);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'life-body-'));
const r2 = (v) => Math.round(v * 100) / 100;

// Math.random is banned: make any call to it fail loudly for the whole test run
const realRandom = Math.random;
let randomCalls = 0;
Math.random = () => { randomCalls++; return realRandom(); };

const { createBody, CONFIG } = await import('../body/index.mjs');

// ---------------------------------------------------------------- the core (real one if present, else a contract shim)
let createLife;
try { ({ createLife } = await import('../core/index.mjs')); } catch { createLife = null; }
function shimLife({ dir, seed }) {
  const fnv = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const u = (...k) => fnv(seed + '|' + k.join('|')) / 4294967296;
  const rng = { u, draw: (p, ...k) => u(...k) < p, pick: (a, ...k) => a[Math.floor(u(...k) * a.length)], normal: (mu, sd, ...k) => mu + sd * Math.sqrt(-2 * Math.log(Math.max(1e-12, u(...k, 'a')))) * Math.cos(2 * Math.PI * u(...k, 'b')) };
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'events.jsonl'); let seq = 0; const subs = [];
  const events = { emit(e) { const ev = { id: `e${Math.floor(e.t / 24) + 1}-${++seq}`, t: Math.round(e.t * 1e4) / 1e4, type: e.type, actors: e.actors, place: e.place, causes: e.causes || [], effects: e.effects || {}, perceived: e.perceived, text: e.text }; fs.appendFileSync(file, JSON.stringify(ev) + '\n'); subs.forEach((f) => f(ev)); return ev.id; }, on: (f) => subs.push(f) };
  const hub = (() => { const m = new Map(); return { register: (x) => m.set(x.name, x), get: (n) => m.get(n) }; })();
  return { rng, events, hub, calendar: null, climate: null, deps: (x) => ({ rng, events, hub, store: { append() {} }, ...x }) };
}
const makeLife = (o) => (createLife ? createLife(o) : shimLife(o));
console.log(createLife ? '(using the real server/life/core)' : '(core missing: using an in-test shim of the CONTRACT API)');

const town = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
let realState = null;
try { realState = JSON.parse(fs.readFileSync(path.join(SCRATCH, 'state.json'), 'utf8')); } catch { /* optional */ }
const mindSnap = realState?.mind || { identity: { name: 'Takeshi Moriyama', age: 58, likes: ['hand‑rolled cigarettes'], background: 'burned out' } };
const T0 = Math.floor(realState?.mind?.lastT ?? 32131);

// ---------------------------------------------------------------- the fake world: a working man's weeks
const WORKDAYS_OFF = town.resident.work.daysOff;   // [0, 3]: 5 workdays a week
function makeWorld({ dir, seed = 'takeshi', t0 = T0, policy = true, logLines = null }) {
  const life = makeLife({ dir, seed, town, log: logLines ? (l) => logLines.push(l) : null });
  const tally = {}, evs = [];
  let body;
  const mount = () => {
    body = createBody(life.deps({ mindView: () => mindSnap, town }));
    life.hub.register(body);
    return body;
  };
  mount();
  body.load(null, { t: t0, needs: realState?.body?.needs, mind: mindSnap });
  life.events.on((ev) => { tally[ev.type] = (tally[ev.type] || 0) + 1; evs.push(ev); body.onEvent(ev, { t: ev.t }); });
  const W = { life, body, tally, evs, t: t0, seg: null, override: null, lastClinicT: -1e9, lastPharmT: -1e9, unwellSince: null, vitalMin: 1, floorBreaches: 0, perceptionViolations: [],
    sleepWork: [], sleepOff: [], weight0: null };
  const wx = (t) => (life.climate ? life.climate.at(t) : { label: life.rng.u('wx', Math.floor(t / 6)) < 0.3 ? 'rain' : 'clear', tempC: 16 });

  // a deterministic day plan (what his mind usually does), the policy may override it
  function planned(t) {
    const day = Math.floor(t / 24) + 1, h = t - (day - 1) * 24, dow = day % 7, work = !WORKDAYS_OFF.includes(dow);
    const izakaya = life.rng.u('fake', 'izakaya', day) < 0.3, hurry = life.rng.u('fake', 'hurry', day) < 0.1;
    if (work) {
      if (h < 5.85) return { kind: 'sleep', state: 'indoors', place: 'home' };
      if (h < 6.6) return { kind: 'home', state: 'indoors', place: 'home', meal: 'breakfast' };
      if (h < 6.8) return { kind: 'commute', to: 'work', hurry };
      if (h < 12) return { kind: 'work', state: 'activity', place: 'Ramen Hoshi' };
      if (h < 12.5) return { kind: life.rng.u('fake', 'lunch', day) < 0.5 ? 'eat' : 'yatai', state: 'activity', place: life.rng.u('fake', 'lunchp', day) < 0.5 ? 'Pan-ya Mugi' : 'a street-food stall', indoors: true };
      if (h < 16) return { kind: 'work', state: 'activity', place: 'Ramen Hoshi' };
      if (h < 16.2) return { kind: 'commute', to: 'home' };
      if (h < 18.5) return { kind: 'home', state: 'indoors', place: 'home' };
      if (izakaya && h < 20) return { kind: 'eat', state: 'indoors', place: 'Izakaya Tsuki', indoors: true };
      if (h < 19.2) return { kind: 'home', state: 'indoors', place: 'home', meal: izakaya ? null : 'dinner' };
      if (h < 22.9) return { kind: 'home', state: 'indoors', place: 'home' };
      return { kind: 'sleep', state: 'indoors', place: 'home' };
    }
    if (h < 7.9) return { kind: 'sleep', state: 'indoors', place: 'home' };
    if (h < 8.6) return { kind: 'home', state: 'indoors', place: 'home', meal: 'breakfast' };
    if (h < 8.9) return { kind: 'walk' };
    if (h < 10) return { kind: 'river', state: 'activity', place: 'the riverside' };
    if (h < 11) return { kind: 'cafe', state: 'indoors', place: 'Kissa Komorebi', indoors: true };
    if (h < 12.3) return { kind: 'home', state: 'indoors', place: 'home' };
    if (h < 13.2) return { kind: 'eat', state: 'indoors', place: 'Pan-ya Mugi', indoors: true };
    if (h < 15) return { kind: 'home', state: 'indoors', place: 'home' };
    if (h < 16) return { kind: 'shop', state: 'indoors', place: 'Sakana-ya Umi', indoors: true };
    if (h < 18) return { kind: 'park', state: 'activity', place: 'Sakura Linear Park' };
    if (h < 19.5) return { kind: 'home', state: 'indoors', place: 'home', meal: 'dinner' };
    if (h < 23) return { kind: 'home', state: 'indoors', place: 'home' };
    return { kind: 'sleep', state: 'indoors', place: 'home' };
  }

  const segKey = (s) => `${s.kind}|${s.place || ''}|${s.state || ''}|${s.legMode || ''}|${s.meal || ''}`;
  function current(t) {
    const C = body.constraints({ t });
    if (C.confinedTo?.kind === 'hospital') return { kind: 'hospital', state: 'indoors', place: C.confinedTo.place, indoors: true };
    if (C.confinedTo?.kind === 'ambulance') return { kind: 'stay', state: 'activity', place: 'waiting for the ambulance' };
    if (W.override && t < W.override.until) return W.override.seg;
    W.override = null;
    let s = planned(t);
    const h = t % 24;
    if (s.kind === 'work' && (W.offToday === Math.floor(t / 24))) s = { kind: 'home', state: 'indoors', place: 'home' };
    if (C.mustRest && !['sleep', 'home', 'hospital'].includes(s.kind) && h > 6 && h < 23) s = { kind: 'home', state: 'indoors', place: 'home', note: 'resting' };
    if (s.kind === 'commute' || s.kind === 'walk') {
      const rain = wx(t).label === 'rain';
      if (s.kind === 'commute' && !rain && C.canRideScooter && h % 1 > 0.6 - 1e-9 && false) return s;
      const scooter = s.kind === 'commute' && !rain && C.canRideScooter;
      return { kind: s.to === 'work' ? 'work' : 'home', state: scooter ? 'riding' : 'walking', legMode: scooter ? 'scooter' : 'walk', travelMode: scooter ? 'scooter' : 'walk', hurry: s.hurry, place: 'the street' };
    }
    return s;
  }

  function emitBodyEv(ev) { body.onEvent({ ...ev, t: W.t }, { t: W.t }); }
  function lifeEmit(type, effects, extra = {}) { return life.events.emit({ type, t: W.t, actors: extra.actors || ['takeshi'], place: extra.place, causes: extra.causes || [], effects, perceived: true, text: extra.text || type }); }

  function choose(id, ctx) {
    const o = body.options(ctx).find((x) => x.id === id); if (!o) return false;
    const r = body.begin(o, ctx); if (!r) return false;
    W.pendingEnd = { o, at: W.t + (r.minutes || 1) / 60 };
    if (r.goalPatch && r.goalPatch.kind !== 'stay') W.override = { until: W.t + (r.minutes || 30) / 60, seg: { kind: r.goalPatch.kind, state: 'indoors', place: r.goalPatch.name || r.goalPatch.placeId || 'home', indoors: true, note: r.goalPatch.note } };
    return true;
  }

  // the mind-like care policy (what a sensible man does; the LLM would decide in the real game)
  function policyTick(ctx) {
    if (!policy || W.pendingEnd) return;
    const snap = body.snapshot(ctx), C = snap.constraints, h = ctx.t % 24, day = Math.floor(ctx.t / 24);
    const unwell = snap.fever >= 37.5 || snap.painMax >= 4 || snap.illness > 0.15;
    if (unwell) W.unwellSince ??= ctx.t; else W.unwellSince = null;
    const ids = new Set(body.options(ctx).map((o) => o.id));
    if (ids.has('ambulance') && (snap.vital < 0.45 || snap.conds.some((c) => (c.id === 'fracture' && c.sev > 0.6) || c.id === 'internal'))) { choose('ambulance', ctx); return; }
    if (ids.has('callInSick') && h >= 5.9 && h < 7 && (C.cantWork || snap.fever >= 38)) { if (choose('callInSick', ctx)) W.offToday = day; return; }
    if (ids.has('clinic:followUp')) { choose('clinic:followUp', ctx); return; }
    if (ids.has('clinic') && ctx.t - W.lastClinicT > 72 && (snap.fever >= 38 || snap.painMax >= 5.5 || (W.unwellSince != null && ctx.t - W.unwellSince > 40))) { if (choose('clinic', ctx)) W.lastClinicT = ctx.t; return; }
    if (ids.has('pharmacy') && ctx.t - W.lastPharmT > 30 && unwell && h > 17) { if (choose('pharmacy', ctx)) W.lastPharmT = ctx.t; return; }
    if (ids.has('clinic:fluShot') && (Math.floor(ctx.t / 24 / 365) % 2 === 0) && WORKDAYS_OFF.includes((day + 1) % 7)) { choose('clinic:fluShot', ctx); return; }
    if (ids.has('rehab') && h >= 20 && h < 21) { choose('rehab', ctx); return; }
    if (ids.has('stretch') && h >= 21 && h < 21.3 && day % 3 === 0) { choose('stretch', ctx); return; }
  }

  function step(dt) {
    W.t += dt;
    const t = W.t, s = current(t), key = segKey(s);
    if (W.pendingEnd && t >= W.pendingEnd.at) { body.end(W.pendingEnd.o, { t }); W.pendingEnd = null; }
    if (key !== W.segKey) {
      if (W.seg && W.seg.state !== 'walking' && W.seg.state !== 'riding') emitBodyEv({ type: 'activityEnd', kind: W.seg.kind, place: W.seg.place });
      if (s.state === 'riding') emitBodyEv({ type: 'rode', vehicle: 'scooter', from: 'home', to: s.kind === 'work' ? 'Ramen Hoshi' : 'home', minutes: 3 });
      if (s.state !== 'walking' && s.state !== 'riding') emitBodyEv({ type: 'activityStart', kind: s.kind, place: s.place });
      // the fake home: meals at home are reported by the home module as 'ate' (effects carry the nutrition)
      if (s.meal) lifeEmit('ate', { where: 'home', name: s.meal === 'breakfast' ? 'rice, miso soup, egg' : 'grilled fish, rice, vegetables', kcal: s.meal === 'breakfast' ? 600 : 850, salt: s.meal === 'breakfast' ? 2.8 : 3.8, veg: s.meal === 'breakfast' ? 70 : 170, protein: s.meal === 'breakfast' ? 20 : 34, alcohol: 0 }, { place: 'home' });
      if (s.meal === 'dinner' && life.rng.u('fake', 'spoiled', Math.floor(t / 24)) < 1 / 90) lifeEmit('ateSpoiled', { sku: 'mackerel', name: 'mackerel', qty: 1, daysPast: 2, severity: 0.6, risk: 'high' }, { place: 'home' });
      if (s.meal === 'dinner' && life.rng.u('fake', 'beer', Math.floor(t / 24)) < 0.25) lifeEmit('drank', { where: 'home', what: 'beer', ml: 500, alcohol: 20, kcal: 200 }, { place: 'home' });
      W.seg = s; W.segKey = key;
    }
    // the fake home: a snack at home mid-afternoon and in the evening
    const hh = t % 24, snackSlot = hh >= 15 && hh < 15.5 ? 'pm' : hh >= 21 && hh < 21.5 ? 'eve' : null;
    if (snackSlot && s.kind === 'home' && W.snack !== `${Math.floor(t / 24)}|${snackSlot}`) { W.snack = `${Math.floor(t / 24)}|${snackSlot}`; lifeEmit('ate', { where: 'home', name: 'rice crackers and tea', kcal: snackSlot === 'eve' ? 160 : 230, salt: 0.8, veg: 0, protein: 3, alcohol: 0 }, { place: 'home' }); }
    const wxs = wx(t);
    const ctx = { t, dt, weather: wxs, activity: { state: s.state, kind: s.kind, place: s.place, placeId: s.kind === 'home' || s.kind === 'sleep' ? 'home' : s.place, indoors: !!s.indoors || s.state === 'indoors', legMode: s.legMode, travelMode: s.travelMode, hurry: s.hurry, note: s.note },
      nearby: s.kind === 'work' ? [{ id: 'lena', name: 'Lena Watanabe', coworker: true }] : [] };
    body.tick(ctx);
    // the fake people module: a coworker catches what's going around (seasonal), once in a while
    const hourIdx = Math.floor(t);
    if (hourIdx !== W.lastHour) {
      W.lastHour = hourIdx;
      if (hourIdx % 24 === 6) {
        const day = Math.floor(t / 24), m = new Date(Date.UTC(2023, 3, 3) + day * 864e5).getUTCMonth();
        const season = [1.3, 1.3, 1.1, 0.9, 0.8, 0.5, 0.4, 0.4, 0.9, 1.1, 1.2, 1.3][m], flu = m === 0 || m === 1 ? 1 : 0.05;
        for (const who of ['lena', 'omar']) {
          if (life.rng.u('fake', 'coworkerSick', who, day) < 0.006 * season) lifeEmit('sick', { person: who, condition: life.rng.u('fake', 'cwflu', who, day) < 0.25 * flu ? 'flu' : 'cold', coworker: true, until: t + 5 * 24 }, { actors: [who], place: 'Ramen Hoshi' });
        }
        if (day % 30 === 4) lifeEmit('lifted', { kg: 10, what: 'a bag of rice' }, { place: 'home' });
      }
      policyTick({ t, activity: ctx.activity, weather: wxs, nearby: ctx.nearby });
    }
    if (body.vital() < CONFIG.vitalFloor - 1e-9) W.floorBreaches++;
    W.vitalMin = Math.min(W.vitalMin, body.vital());
  }
  W.step = step;
  return W;
}

function runDays(W, days, dt = 0.1, every = null) {
  const n = Math.round(days * 24 / dt);
  for (let i = 0; i < n; i++) { W.step(dt); if (every && i % every.n === 0) every.fn(W); }
}

// ================================================================== 1. seeding from the real saved mind
section('seed from the real saved state');
{
  const W = makeWorld({ dir: tmp(), policy: false });
  const o = W.body.observe();
  const id = mindSnap.identity || {};
  ok(o.conditions.length === 0, 'seeded healthy: no active conditions (his mind records no illness)');
  ok(o.regions.lowerBack.chronic && o.regions.lowerBack.chronic.level > 0 && o.regions.lowerBack.chronic.evidence.length > 0, 'mild chronic lower-back stiffness, with log evidence');
  ok(o.traits.smoker === /cigarette/i.test((id.likes || []).join(' ')), 'smoker trait matches identity.likes');
  ok(o.seeded.burnout === /burn/i.test(id.background || ''), 'burnout history matches identity.background');
  const age = o.age;
  ok(age >= 58 && age < 64, `age derived from the calendar (${age}), consistent with 58 at genesis`);
  ok(o.vital === 1, 'vital 1 at seed');
  const pc = W.body.promptCard({ t: T0 });
  ok(pc.length <= 400 && /^Body: /.test(pc), `promptCard ≤ 400 chars: "${pc}"`);
  console.log(`  seed: age ${age}, smoker ${o.traits.smoker}, chronic ${Object.entries(o.lasting ? W.body._internal.st.chronic : {}).map(([r, c]) => `${r}:${c.level}`).join(' ')}, debt ${o.sleep.debtH} h`);
}

// ================================================================== 2. two game years
section('two game years in a fake world (calibration)');
const SIM = {};
{
  const logLines = [];
  const W = makeWorld({ dir: tmp(), logLines });
  W.weight0 = W.body._internal.st.weightKg;
  const fit0 = W.body._internal.st.fitness;
  const t0 = W.t, wall0 = performance.now();
  const banned = /\b(influenza|pneumonia|fracture|concussion|gastroenteritis|laceration|osteoarthritis|cellulitis|lumbar)\b/i;
  runDays(W, 730, 0.1, { n: 97, fn: (w) => {
    const p = w.body.perception({ t: w.t });
    for (const f of p.facts) {
      if (/\d/.test(f)) w.perceptionViolations.push(`digit: ${f}`);
      if (banned.test(f) && !/doctor/i.test(f)) w.perceptionViolations.push(`undiagnosed name: ${f}`);
    }
  } });
  const wallS = (performance.now() - wall0) / 1000;
  const st = W.body._internal.st, o = W.body.observe(), years = (W.t - t0) / 24 / 365;
  const hist = [...(st.history.conds || [])];
  // archived history overflow is not in memory: count from the event stream instead
  const onsets = (type, id) => W.evs.filter((e) => e.type === type && e.effects?.cond === id).length;
  const nights = st.days.filter((d) => d.sleptH != null);
  const evNights = W.evs.filter((e) => e.type === 'slept');
  const wd = evNights.filter((e) => !WORKDAYS_OFF.includes((Math.floor(e.t / 24) + 1) % 7)), od = evNights.filter((e) => WORKDAYS_OFF.includes((Math.floor(e.t / 24) + 1) % 7));
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const stays = W.evs.filter((e) => e.type === 'discharge' && !e.effects?.sameDay);
  const bills = W.evs.filter((e) => e.type === 'bill').reduce((a, e) => a + (e.effects?.amount || 0), 0);
  Object.assign(SIM, {
    years: r2(years), wallS: r2(wallS),
    coldsPerYr: r2(onsets('illness', 'cold') / years), fluPerYr: r2(onsets('illness', 'flu') / years), gastroPerYr: r2(onsets('illness', 'gastro') / years),
    pneumonia: onsets('illness', 'pneumonia'), hangovers: onsets('illness', 'hangover'), heat: onsets('illness', 'heat'), heatstroke: W.evs.filter((e) => e.type === 'illness' && e.effects?.cond === 'heatstroke').length,
    backStrains: onsets('injury', 'backStrain'), kneeFlares: onsets('injury', 'kneeFlare'), burns: onsets('injury', 'burn'), cuts: onsets('injury', 'cut'), falls: W.tally.fall || 0,
    sprains: onsets('injury', 'sprain'), fractures: onsets('injury', 'fracture'), concussions: onsets('injury', 'concussion'), crashes: W.tally.scooterCrash || 0, woundInfections: onsets('illness', 'woundInfection'),
    clinicVisits: W.tally.clinicVisit || 0, pharmacyVisits: W.tally.pharmacyVisit || 0, sickCalls: W.tally.callInSick || 0, ambulances: W.tally.ambulance || 0,
    hospitalStays: stays.length, hospitalDays: stays.reduce((a, e) => a + (e.effects?.days || 0), 0), erVisits: W.evs.filter((e) => e.type === 'discharge' && e.effects?.sameDay).length,
    medicalYen: bills, vitalFloorActivations: W.tally.vitalFloor || 0, vitalMin: r2(W.vitalMin),
    sleepWorkH: r2(mean(wd.map((e) => e.effects.sleptH))), sleepOffH: r2(mean(od.map((e) => e.effects.sleptH))), sleepQ: r2(mean(evNights.map((e) => e.effects.quality))),
    shortNightsPct: r2(100 * evNights.filter((e) => e.effects.sleptH < 6).length / Math.max(1, evNights.length)), debtMean: r2(mean(nights.map((d) => d.debtH))),
    wakingsMean: r2(mean(evNights.map((e) => e.effects.wakings))),
    weight0: r2(W.weight0), weight1: r2(st.weightKg), fitness0: fit0, fitness1: st.fitness, nutritionQ: st.intake.q,
    saltMean: r2(mean(st.days.map((d) => d.salt))), vegMean: Math.round(mean(st.days.map((d) => d.veg))), kcalMean: Math.round(mean(st.days.map((d) => d.kcal))),
    stepsMean: Math.round(mean(st.days.map((d) => d.steps))), chronic: Object.fromEntries(Object.entries(st.chronic).map(([r, c]) => [r, c.level])),
    scars: st.lasting.scars.length, fears: st.lasting.fears.map((f) => f.about), stateKB: r2(JSON.stringify(W.body.serialize()).length / 1024), logLines: logLines.length,
  });
  console.log('  ' + JSON.stringify(SIM, null, 1).split('\n').join('\n  '));
  ok(W.floorBreaches === 0, 'vital floor never breached in two years');
  ok(SIM.coldsPerYr >= 1.2 && SIM.coldsPerYr <= 4.5, `colds/yr in the adult range (CDC 2–3): ${SIM.coldsPerYr}`);
  ok(SIM.fluPerYr <= 1, `flu at most ~1/yr: ${SIM.fluPerYr}`);
  ok(SIM.sleepWorkH >= 5.2 && SIM.sleepWorkH <= 7.2, `work-night sleep ~6–6.5 h (MHLW): ${SIM.sleepWorkH}`);
  ok(Math.abs(SIM.weight1 - SIM.weight0) < 8, `weight drifts slowly: ${SIM.weight0} → ${SIM.weight1} kg`);
  ok(SIM.stateKB < 200, `state compact (${SIM.stateKB} KB < 200 KB)`);
  ok(W.perceptionViolations.length === 0, `perception never shows numbers or undiagnosed names (${W.perceptionViolations.slice(0, 3).join(' | ')})`);
  ok(randomCalls === 0, `no Math.random calls during the sim (${randomCalls})`);
  // every illness/injury event carries causes
  const uncaused = W.evs.filter((e) => ['illness', 'injury', 'infected', 'emergency', 'ambulance', 'hospitalAdmit', 'fall', 'scooterCrash'].includes(e.type) && !(e.causes || []).length);
  ok(uncaused.length === 0, `every illness/injury/emergency event has causes (${uncaused.length} without)`);
  // every infection names its exposure
  const inf = W.evs.filter((e) => e.type === 'infected');
  ok(inf.every((e) => e.causes.some((c) => typeof c === 'string' || ['customersServed', 'crowdContacts', 'closeContact', 'spoiledFood', 'mealOut', 'season'].includes(c?.cond))), 'every infection is caused by an exposure');
  ok(logLines.every((l) => /^(\[health\]|\[body\]|\[home\]|· )/.test(l)), 'log lines use the subsystem prefixes');
  SIM.sampleLines = logLines.slice(0, 12);
  console.log('  sample log lines:\n    ' + SIM.sampleLines.join('\n    '));
}

// ================================================================== 3. the vital floor under adversarial input
section('vital floor: adversarial');
{
  const W = makeWorld({ dir: tmp(), policy: false });
  const B = W.body._internal;
  let breaches = 0, minV = 1;
  const check = () => { const v = W.body.vital(); minV = Math.min(minV, v); if (!(v >= CONFIG.vitalFloor - 1e-9)) breaches++; if (B._vitalRaw() < CONFIG.vitalFloor - 1e-9) breaches++; };
  const lethal = ['pneumonia', 'internal', 'concussion', 'flu', 'gastro', 'burn', 'woundInfection'];
  for (let k = 0; k < 24 * 20; k++) {
    // every game hour, force max severity on everything that can hurt him, starve him of water, crash the scooter, cook him
    for (const id of lethal) B._addCond(id, { sev: 1, phase: 'plateau', region: id === 'burn' ? 'handL' : id === 'woundInfection' ? 'handR' : id === 'internal' ? 'abdomen' : null, causes: [{ cond: 'adversarial', value: k }] });
    for (const c of B.st.conds) c.sev = 1;
    B.st.intake.hydration = 0; B.st.loads.heat = 9;
    W.body.onEvent({ type: 'scooterCrash', id: `adv-crash-${k}`, t: W.t, effects: { severity: 1 }, causes: [] }, { t: W.t }); check();
    W.body.onEvent({ type: 'ateSpoiled', id: `adv-sp-${k}`, t: W.t, effects: { daysPast: 30, risk: 'high', severity: 1 } }, { t: W.t }); check();
    for (let j = 0; j < 10; j++) { W.step(0.1); check(); }
  }
  // and then let him live 30 days with no more attacks
  for (let j = 0; j < 30 * 24 * 10; j++) { W.step(0.1); check(); }
  const fl = W.body.observe().vitalFloor.activations;
  ok(breaches === 0, `vital never below the floor (${CONFIG.vitalFloor}) under 480 h of max-severity attacks (min ${r2(minV)})`);
  ok(fl.length > 0 && fl.every((a) => a.vitalFloor === true), `vital-floor activations recorded for the observer (${fl.length}, vitalFloor:true)`);
  ok((W.tally.ambulance || 0) >= 1 && (W.tally.hospitalAdmit || 0) >= 1, `rescue path fired: ambulance ${W.tally.ambulance}, admitted ${W.tally.hospitalAdmit}`);
  const amb = W.evs.find((e) => e.type === 'ambulance'), em = W.evs.find((e) => e.type === 'emergency');
  ok(em && amb && amb.causes.includes(em.id) && em.causes.length > 0, 'emergency → ambulance is a caused chain');
  const adm = W.evs.find((e) => e.type === 'hospitalAdmit');
  ok(adm && adm.causes.includes(amb.id), 'ambulance → hospital admission is caused');
  ok(W.evs.some((e) => e.type === 'treatment'), 'treatment event recorded');
  ok(W.evs.some((e) => e.type === 'trauma'), 'lasting fear/lesson events emitted (trauma)');
  const st = B.st;
  ok(st.lasting.scars.length > 0, `lasting effects: scars (${st.lasting.scars.length})`);
  console.log(`  min vital ${r2(minV)}, floor activations ${fl.length}, ambulances ${W.tally.ambulance}, admissions ${W.tally.hospitalAdmit}, discharges ${W.tally.discharge || 0}, still inpatient ${!!st.care.inpatient}, alive (vital ${W.body.vital()})`);
  // direct attack between ticks: severity forced after the last tick is caught by the next onEvent/tick
  for (const c of B.st.conds) c.sev = 1;
  W.body.onEvent({ type: 'noop', id: 'adv-noop', t: W.t }, { t: W.t });
  ok(W.body.vital() >= CONFIG.vitalFloor - 1e-9, 'floor enforced on onEvent too');
  W.body.tick({ t: W.t, activity: { state: 'indoors', kind: 'home' } });
  ok(W.body.vital() >= CONFIG.vitalFloor - 1e-9, 'floor enforced on a zero-dt tick');
}

// ================================================================== 4. determinism and restart
section('determinism and restart continuity');
{
  const runA = (dir) => { const W = makeWorld({ dir }); runDays(W, 120, 0.1); return { ev: fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8'), st: JSON.stringify(W.body.serialize()) }; };
  const a = runA(tmp()), b = runA(tmp());
  ok(a.ev.length > 1000 && a.ev === b.ev, `same inputs → byte-identical events.jsonl (${(a.ev.length / 1024).toFixed(1)} KB)`);
  ok(a.st === b.st, 'same inputs → identical body state');
}
{
  // a clean restart test: the driver is rebuilt around a body loaded from a save, with the events dir carried over
  const dA = tmp(); const WA = makeWorld({ dir: dA }); runDays(WA, 50, 0.1);
  const dB = tmp(); const WB = makeWorld({ dir: dB }); runDays(WB, 25, 0.1);
  const saved = JSON.parse(JSON.stringify(WB.body.serialize()));
  const tB = WB.t, segB = { seg: WB.seg, segKey: WB.segKey, override: WB.override, pendingEnd: WB.pendingEnd, lastHour: WB.lastHour, lastClinicT: WB.lastClinicT, lastPharmT: WB.lastPharmT, unwellSince: WB.unwellSince, offToday: WB.offToday };
  const WC = makeWorld({ dir: dB, t0: tB });   // new life core over the same dir (events seq recovered from the file)
  WC.body.load(saved, { t: tB });
  Object.assign(WC, segB);
  runDays(WC, 25, 0.1);
  const evA = fs.readFileSync(path.join(dA, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => { const e = JSON.parse(l); return `${e.t}|${e.type}|${JSON.stringify(e.effects)}`; });
  const evB = fs.readFileSync(path.join(dB, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => { const e = JSON.parse(l); return `${e.t}|${e.type}|${JSON.stringify(e.effects)}`; });
  ok(evA.length === evB.length && evA.every((x, i) => x === evB[i]), `a restart mid-life changes nothing (${evA.length} vs ${evB.length} events)`);
  const sA = WA.body.serialize(), sC = WC.body.serialize();
  ok(JSON.stringify({ ...sA, seen: [] }.conds) === JSON.stringify({ ...sC, seen: [] }.conds) && sA.weightKg === sC.weightKg && sA.sleep.debtH === sC.sleep.debtH && sA.fitness === sC.fitness, 'body state after restart equals the uninterrupted run');
}

// ================================================================== 5. no Math.random in the source
section('no Math.random');
{
  const src = fs.readdirSync(BODY_DIR).filter((f) => f.endsWith('.mjs')).map((f) => fs.readFileSync(path.join(BODY_DIR, f), 'utf8').replace(/\/\/.*$/gm, '')).join('\n');
  ok(!/Math\.random/.test(src), 'body/*.mjs never calls Math.random');
  ok(randomCalls === 0, `no Math.random call at runtime (${randomCalls})`);
}

// ================================================================== 6. tick cost
section('tick cost');
{
  const W = makeWorld({ dir: tmp() });
  runDays(W, 3, 0.1);
  const B = W.body;
  // realistic host cadence: dt = 1/30 game h per real second
  const times = [];
  for (let i = 0; i < 24 * 30 * 4; i++) {
    const s0 = performance.now(); W.step(1 / 30); times.push(performance.now() - s0);
  }
  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length, p99 = times[Math.floor(times.length * 0.99)];
  // body.tick alone
  const ctx = { t: W.t, activity: { state: 'activity', kind: 'work', place: 'Ramen Hoshi' }, weather: W.life.climate ? W.life.climate.at(W.t) : 'clear' };
  const n = 20000, s1 = performance.now();
  for (let i = 0; i < n; i++) { ctx.t += 1 / 30; B.tick(ctx); }
  const bodyAvg = (performance.now() - s1) / n;
  const s2 = performance.now(); B.tick({ ...ctx, t: ctx.t + 24 * 7 }); const catchup = performance.now() - s2;
  console.log(`  world+body step avg ${avg.toFixed(4)} ms (p99 ${p99.toFixed(4)}); body.tick avg ${bodyAvg.toFixed(4)} ms; one-week catch-up ${catchup.toFixed(1)} ms`);
  SIM.tickMs = +bodyAvg.toFixed(4); SIM.catchupMs = +catchup.toFixed(1);
  ok(bodyAvg < 2, `body.tick < 2 ms (${bodyAvg.toFixed(4)} ms)`);
  ok(catchup < 500, `a week-long restart gap integrates in < 0.5 s (${catchup.toFixed(1)} ms)`);
}

// ================================================================== 7. API shapes others depend on
section('API: options legality, constraints, perception, snapshot');
{
  const W = makeWorld({ dir: tmp(), policy: false });
  const B = W.body, I = B._internal;
  runDays(W, 2, 0.1);
  // a fractured wrist from a fall: constraints, options, clinic → diagnosis appears in perception only afterwards
  I._addCond('fracture', { region: 'handR', sev: 0.6, what: 'wrist', causes: [{ cond: 'test' }] });
  const C = B.constraints({ t: W.t });
  ok(C.cantWork && !C.canRideScooter && C.cantRideWhy.includes('broken bone'), 'a broken wrist: can\'t work, can\'t ride');
  const before = B.perception({ t: W.t }).facts.join(' ');
  ok(!/fracture|broken/i.test(before) && /wrist/i.test(before), `before the doctor: he feels it, can't name it ("${before.slice(0, 140)}…")`);
  // find a time the clinic is open (weekday 10:00)
  while (!(I._isOpen('clinic', W.t + 0.1) && (W.t % 24) > 9.5)) W.step(0.1);
  const opts = B.options({ t: W.t, activity: { state: 'indoors', kind: 'home', placeId: 'home' } });
  ok(opts.some((o) => o.id === 'clinic' && o.place && o.pos), `clinic option with a real place (${opts.find((o) => o.id === 'clinic')?.place})`);
  ok(B.begin({ id: 'not-an-option' }, { t: W.t }) === null, 'begin refuses an illegal option');
  const o = opts.find((x) => x.id === 'clinic'); const r = B.begin(o, { t: W.t });
  ok(r && r.minutes > 0 && r.goalPatch?.kind === 'clinic', 'begin(clinic) returns minutes and a goal');
  W.t += 1.25; B.end(o, { t: W.t });
  const after = B.perception({ t: W.t }).facts.join(' ');
  ok(/doctor said it's a broken wrist/i.test(after), `after the clinic: "${after.slice(0, 160)}…"`);
  ok(W.evs.some((e) => e.type === 'bill' && e.effects.amount > 0 && e.effects.insurance.copay === 0.3), 'clinic visit emits an NHI 30% bill for the economy');
  ok(I.st.conds.find((c) => c.id === 'fracture').tx.immobilised, 'fracture put in a cast');
  ok(I.st.care.followUps.length >= 3, 'follow-ups scheduled');
  const sn = B.snapshot({ t: W.t });
  ok(sn.visibleSigns.some((s) => /cast/.test(s)) && sn.pain >= 0 && sn.pain <= 1 && Number.isFinite(sn.energy), `snapshot: visible signs (${sn.visibleSigns.join(', ')}), psyche fields 0..1`);
  const risk = B.riskOfAccident({ t: W.t, weather: { label: 'rain', tempC: 12 } }, { minutes: 5 });
  ok(risk.p > 0 && risk.factors.wet > 1 && Array.isArray(risk.causes), `riskOfAccident: p=${risk.p.toExponential(2)} per 5-min trip in rain, factors ${JSON.stringify(risk.factors)}`);
  ok(B.contagious(W.t).length === 0, 'contagious() lists only infectious windows');
  const age = B.ageEffects(61); ok(age.recoveryMul < 1 && age.wakeShiftH < 0, `ageEffects(61): recovery ×${age.recoveryMul}, wake ${age.wakeShiftH} h earlier`);
}

// ================================================================== 8. causal scenarios through the whole care pathway
section('scenarios: crash in the rain, heatstroke at work, pneumonia → hospital');
{
  // (a) a scooter crash on a wet road, reported by the traffic layer
  const W = makeWorld({ dir: tmp(), policy: false });
  const B = W.body, I = B._internal;
  runDays(W, 1, 0.1);
  I.st.loads.wet = 1;
  const crashId = W.life.events.emit({ type: 'scooterCrash', t: W.t, actors: ['takeshi'], place: 'Minami-dōri', causes: [{ cond: 'wetRoad' }, { cond: 'car', value: 'a delivery van braked hard' }], effects: { severity: 0.62 }, text: 'came off the scooter' });
  ok(W.evs.some((e) => e.type === 'injury' && e.causes.includes(crashId)), 'crash → injuries caused by the crash event');
  ok(I.st.conds.some((c) => c.id === 'fracture') && I.st.conds.some((c) => c.id === 'concussion'), 'severity 0.62: a fracture and a concussion (helmet-damped)');
  ok(W.evs.some((e) => e.type === 'trauma' && e.effects.about === 'riding in rain'), 'a fear of riding in the rain (trauma event for psyche/memory)');
  ok(W.evs.some((e) => e.type === 'emergency' && e.causes.includes(crashId) && e.effects.witness.role === 'police'), 'bystanders/police call the ambulance at the scene');
  runDays(W, 1, 0.1);
  ok(W.evs.some((e) => e.type === 'hospitalAdmit') && W.evs.some((e) => e.type === 'treatment'), 'admitted and treated');
  ok(!B.constraints({ t: W.t }).canRideScooter, 'no scooter after the crash');
  runDays(W, 75, 0.1);
  const o = B.observe();
  ok(o.history.conds.some((c) => c.id === 'fracture' && c.lasting.some((l) => l.kind === 'chronic' || l.kind === 'fitness')), 'the healed fracture left a lasting effect');
  ok(W.evs.some((e) => e.type === 'bill' && e.effects.category === 'medical'), 'medical bills for the economy');
  console.log(`  crash: ${W.evs.filter((e) => ['emergency', 'ambulance', 'hospitalAdmit', 'treatment', 'discharge', 'missedFollowUp', 'recovered'].includes(e.type)).map((e) => e.type).join(' → ')}`);

  // (b) heatstroke in the August kitchen with a coworker beside him: she perceives it and calls 119
  const H = makeWorld({ dir: tmp(), policy: false, t0: (1590 - 1) * 24 + 13 });   // a game day in mid-August 2027
  runDays(H, 0.1, 0.1);
  const HI = H.body._internal;
  HI.st.loads.heat = 2.6; HI.st.intake.hydration = 0.2;
  H.body.tick({ t: H.t + 0.05, activity: { state: 'activity', kind: 'work', place: 'Ramen Hoshi' }, weather: { label: 'clear', tempC: 35 }, nearby: [{ id: 'lena', name: 'Lena Watanabe', coworker: true }] });
  const em = H.evs.find((e) => e.type === 'emergency');
  ok(HI.st.conds.some((c) => c.id === 'heat' && c.stroke) || em, 'heatstroke develops from heat load × dehydration');
  ok(em && em.effects.witness.name === 'Lena Watanabe', `a coworker present perceives it and calls (${em?.effects?.witness?.how})`);

  // (c) the flu turns into pneumonia, he does nothing: the vital floor's rescue path takes over
  const P = makeWorld({ dir: tmp(), policy: false });
  runDays(P, 0.5, 0.1);
  const PI = P.body._internal;
  PI._addCond('pneumonia', { phase: 'rising', causes: [{ cond: 'test: after influenza' }] });
  runDays(P, 20, 0.1);
  const adm = P.evs.find((e) => e.type === 'hospitalAdmit');
  ok(adm && P.evs.some((e) => e.type === 'emergency'), 'untreated pneumonia → critical → emergency → hospital');
  ok(P.evs.filter((e) => e.type === 'hospitalDay').length >= 3 && P.evs.some((e) => e.type === 'discharge'), `inpatient days and discharge (${P.evs.filter((e) => e.type === 'hospitalDay').length} days)`);
  const inBills = P.evs.filter((e) => e.type === 'bill' && /inpatient/.test(e.effects.items[0].what));
  ok(inBills.length && inBills.every((b) => b.effects.amount <= CONFIG.monthlyCap), `inpatient bills capped at the high-cost limit (¥${inBills.map((b) => b.effects.amount).join(', ¥')})`);
  ok(P.body.vital() > 0.5 && P.evs.some((e) => e.type === 'trauma' && e.effects.lesson), `he survives, with a lesson: "${P.evs.find((e) => e.type === 'trauma')?.effects?.lesson}"`);
  ok(P.evs.some((e) => e.type === 'callInSick' && e.effects.how === 'hospital'), 'missed shifts while in hospital are reported to Ramen Hoshi');
}

console.log(`\n${pass} passed, ${fail} failed`);
Math.random = realRandom;
process.exit(fail ? 1 : 0);
