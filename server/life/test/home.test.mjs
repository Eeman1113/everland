// server/life/test/home.test.mjs: the home module (household + possessions).
//   node server/life/test/home.test.mjs            (prints the 60-day sim report; exits non-zero on a failed assert)
//
// 1. Seeding from the real saved mind (read-only copy) never contradicts it.
// 2. A 60-game-day sim with a fake day: he works 07:00–16:00 (days off Sun/Wed, town.json), eats out most work days,
//    sometimes cooks, shops when the list grows, does laundry when the basket fills, rides the scooter when it is dry.
// 3. Determinism: two runs give byte-identical events.jsonl and log lines. No Math.random anywhere.
// 4. Bounded tick cost and compact state.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIFE = path.resolve(HERE, '..');
const REPO = path.resolve(LIFE, '..', '..');
// a pinned copy of his real saved state (2026-12-29) in the repo; override with TAKESHI_STATE=<path>
const REAL_STATE = process.env.TAKESHI_STATE || new URL('./fixtures/takeshi-state-20261229.json', import.meta.url).pathname;

// ---------------------------------------------------------------- core (shimmed if a piece is missing)
async function tryImport(p) { try { return await import(p); } catch { return null; } }
const coreRng = await tryImport(path.join(LIFE, 'core', 'rng.mjs'));
const coreEvents = await tryImport(path.join(LIFE, 'core', 'events.mjs'));
const coreCal = await tryImport(path.join(LIFE, 'core', 'calendar.mjs'));
const coreClimate = await tryImport(path.join(LIFE, 'core', 'climate.mjs'));
const { createHome, CONFIG } = await import(path.join(LIFE, 'home', 'index.mjs'));

function shimRng(seed) {
  const h = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); } x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b); x ^= x >>> 13; return (x >>> 0) / 4294967296; };
  const u = (...k) => h(seed + '|' + k.join('|'));
  return {
    u, draw: (p, ...k) => u(...k) < p, pick: (a, ...k) => (a && a.length ? a[Math.floor(u(...k) * a.length)] : undefined),
    normal: (m = 0, s = 1, ...k) => m + s * Math.sqrt(-2 * Math.log(u(...k, 'a') + 1e-12)) * Math.cos(2 * Math.PI * u(...k, 'b')),
    range: (a, b, ...k) => a + u(...k) * (b - a), int: (a, b, ...k) => a + Math.floor(u(...k) * (b - a + 1)),
    weighted: (pairs, ...k) => { const l = Array.isArray(pairs) ? pairs : Object.entries(pairs); let tot = 0; for (const [, w] of l) tot += Math.max(0, w); if (tot <= 0) return undefined; let x = u(...k) * tot; for (const [v, w] of l) { x -= Math.max(0, w); if (x < 0) return v; } return l[l.length - 1][0]; },
  };
}
function shimEvents(dir, log) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'events.jsonl'); let seq = 0; const ring = [];
  return {
    emit({ type, t, actors, place, causes = [], effects = {}, perceived = true, text, line }) {
      const ev = { id: `e${Math.floor(t / 24) + 1}-${++seq}`, t: Math.round(t * 1e4) / 1e4, type, ...(actors ? { actors } : {}), ...(place != null ? { place } : {}), causes, effects, perceived, ...(text !== undefined ? { text } : {}) };
      fs.appendFileSync(f, JSON.stringify(ev) + '\n'); ring.push(ev); if (line && log) log(line); return ev.id;
    },
    recent({ type, limit = 50 } = {}) { return ring.filter((e) => !type || e.type === type).slice(-limit); },
    get: (id) => ring.find((e) => e.id === id) || null,
    file: f,
  };
}

// ---------------------------------------------------------------- fake economy (consumed through hub.get('economy'))
function fakeEconomy(startCash) {
  const ledger = [];
  const usage = [];
  const bills = [];
  let cash = startCash;
  const extra = JSON.parse(fs.readFileSync(path.join(LIFE, 'data', 'places-extra.json'), 'utf8')).places;
  return {
    name: 'economy',
    // no shops(): the module must find places-extra.json and town.json shops itself (the fallback path)
    price(key, placeId, t, item) { if (key === 'petrol_l') return 163; return undefined; },   // undefined → home fallback prices
    pay({ amount, what, place, causes, t }) { if (amount > cash) return { ok: false, reason: 'cash' }; cash -= amount; ledger.push({ t, amount, what, place, causes }); return { ok: true }; },
    recordUsage(u) { usage.push(u); },
    bill(b) { bills.push(b); },
    _ledger: ledger, _usage: usage, _bills: bills, get cash() { return cash; }, _extra: extra,
  };
}

// ---------------------------------------------------------------- a run
const realState = JSON.parse(fs.readFileSync(REAL_STATE, 'utf8'));
const MIND = realState.mind;
const T0 = realState.body.gameTime;            // 32131.31: game day 1339, 2026-12-01 19:18
const town = JSON.parse(fs.readFileSync(path.join(REPO, 'server', 'town.json'), 'utf8'));

function makeRun(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `home-test-${tag}-`));
  const lines = [];
  const log = (l) => lines.push(l);
  const rng = coreRng ? coreRng.createRng('takeshi') : shimRng('takeshi');
  const events = coreEvents ? coreEvents.createEvents({ dir, log }) : shimEvents(dir, log);
  const calendar = coreCal ? coreCal.createCalendar() : null;
  const climate = coreClimate && calendar ? coreClimate.createClimate({ seed: 'takeshi', calendar }) : null;
  const econ = fakeEconomy(MIND.wallet);
  const mods = new Map([['economy', econ]]);
  const hub = { get: (n) => mods.get(n), has: (n) => mods.has(n) };
  const mindSnapshot = JSON.parse(JSON.stringify(MIND));
  const home = createHome({ rng, events, calendar, climate, hub, town, mindView: () => mindSnapshot });
  mods.set('home', home);
  return { dir, lines, rng, events, calendar, climate, econ, home, mindSnapshot };
}

function simulate(run, days = 60) {
  const { home, climate, rng, econ, mindSnapshot } = run;
  const R = rng;
  let t = T0;
  const DT = 0.05;
  let evn = 0;
  const stats = { tickMs: 0, ticks: 0, mealsOut: 0, mealsHome: 0, rides: 0, trips: 0, choices: {} };
  let act = { state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true };
  let wakeT = T0 - 13;
  const weatherAt = (tt) => (climate ? climate.at(tt) : { label: 'cloudy', tempC: 10 });
  const ctxOf = () => ({ t, dt: DT, weather: weatherAt(t), activity: act, needs: { energy: Math.max(0.05, 1 - (t - wakeT) / 18) }, body: { energy: Math.max(0.05, 1 - (t - wakeT) / 18) }, wallet: econ.cash, mind: mindSnapshot });
  const send = (ev) => { const e = { id: `body-${++evn}`, t, ...ev }; home.onEvent(e, ctxOf()); };
  function advance(tEnd) {
    while (t < tEnd - 1e-9) {
      const step = Math.min(DT, tEnd - t);
      t += step;
      const c = ctxOf(); c.dt = step;
      const a = process.hrtime.bigint();
      home.tick(c);
      stats.tickMs += Number(process.hrtime.bigint() - a) / 1e6; stats.ticks++;
    }
  }
  const setAct = (kind, place, placeId, indoors = true, state = 'indoors') => { act = { state, kind, place, placeId, indoors }; };
  function opt(id) {
    const c = ctxOf();
    const list = home.options(c);
    const o = typeof id === 'function' ? list.find(id) : list.find((x) => x.id === id);
    if (!o) return false;
    const b = home.begin(o, c);
    if (!b) return false;
    stats.choices[o.id.split(':')[0]] = (stats.choices[o.id.split(':')[0]] || 0) + 1;
    advance(t + b.minutes / 60);
    home.end(o, ctxOf());
    return o;
  }
  function travel(toName, kind, placeId, indoors = true) {
    const rain = /rain/.test(weatherAt(t).label || '');
    if (home.scooterUsable() && !rain) {
      setAct(kind, toName, placeId, indoors, 'riding');
      send({ type: 'rode', vehicle: 'scooter', from: act.place, to: toName, minutes: toName === 'Ramen Hoshi' || toName === 'home' ? 3 : 5 });
      stats.rides++;
      advance(t + 4 / 60);
    } else { setAct(kind, toName, placeId, indoors, 'walking'); advance(t + 8 / 60); }
    setAct(kind, toName, placeId, indoors, 'indoors');
    send({ type: 'arrived', place: toName, minutes: 5 });
  }
  const goHome = () => travel('home', 'home', 'home');
  const homeTo = (h) => { const tt = Math.floor(t / 24) * 24 + h; if (tt > t) advance(tt); };
  // the fake mind: leftovers first, then whatever uses up something near its date, then his preferences
  const cookSomething = (pref) => {
    if (opt('eat:leftover')) return true;
    const cooks = home.options(ctxOf()).filter((o) => o.id.startsWith('cook:') && pref.includes(o.id.slice(5)));
    cooks.sort((a, b) => (b.urgency || 0) - (a.urgency || 0) || pref.indexOf(a.id.slice(5)) - pref.indexOf(b.id.slice(5)));
    for (const o of cooks) if (opt(o.id)) return true;
    return false;
  };
  // laundry when the basket is full or clean clothes run low; wait for the machine, then hang it
  const laundryIfNeeded = () => {
    const L = home.observe().laundry;
    if (L.state !== 'idle' || !(L.dirty >= 5 || L.clean <= 2)) return;
    if (!opt('laundry')) return;
    opt('read'); advance(t + 0.3);
    opt('laundry:hang');
  };
  const dinnerPrefs = ['nabe', 'curry', 'teishoku', 'yakisoba', 'gyoza', 'tamagoyaki', 'asagohan', 'instantRamen', 'ochazuke'];
  const breakfastPrefs = ['asagohan', 'tamagoyaki', 'toast', 'onigiri', 'ochazuke'];
  function shopRun(ctxDay) {
    const list = home.shoppingList();
    const outs = list.filter((x) => x.why.startsWith('out')).length;
    if (list.length < 4 && outs < 2) return;
    const c = ctxOf();
    const shops = home.options(c).filter((o) => o.id.startsWith('shop:') && o.kind === 'shop' && !/flowers/.test(o.label));
    if (!shops.length) return;
    const best = shops.sort((a, b) => (b.label.match(/,/g) || []).length - (a.label.match(/,/g) || []).length)[0];
    travel(best.place, 'shop', best.id);
    if (opt(best.id)) stats.trips++;
    const fishList = home.shoppingList().some((x) => x.sku === 'fish');
    if (fishList) { const f = home.options(ctxOf()).find((o) => /Sakana/.test(o.id)); if (f) { travel(f.place, 'shop', f.id); if (opt(f.id)) stats.trips++; } }
    goHome();
  }

  advance(T0 + 0.01);
  for (let d = 0; d < days; d++) {
    // ---- the rest of today's evening (first day) / sleep
    const dayStart = Math.floor(t / 24) * 24;
    const dayIdx = Math.floor(t / 24) + 1;
    const nextDay = dayStart + 24;
    homeTo(22.9);
    opt('laundry:fold');
    if (R.u('test', 'dishes-night', dayIdx) < 0.5) opt('dishes');
    setAct('sleep', 'home', 'sleep');
    const dow = (dayIdx + 1) % 7;   // tomorrow's weekday (game day 1 Monday: dow = day % 7)
    const off = dow === 0 || dow === 3;
    const wake = off ? 8 : 5 + 50 / 60;
    advance(nextDay + wake);
    wakeT = t;
    setAct('home', 'home', 'home');
    const di = dayIdx + 1;
    opt('coffee');
    opt('smoke');
    for (const k of ['burnable', 'plastic', 'cans']) opt(`rubbish:${k}`);
    if (!off) {
      // work day: breakfast at home a third of the time, else Pan-ya Mugi
      if (R.u('test', 'bk', di) < 0.35 && cookSomething(breakfastPrefs)) stats.mealsHome++;
      else { travel('Pan-ya Mugi', 'eat', 'eat:Pan-ya Mugi'); advance(t + 0.4); stats.mealsOut++; }
      travel('Ramen Hoshi', 'work', 'work');
      advance(nextDay + 16);
      stats.mealsOut++;                                   // staff meal at lunch
      if (R.u('test', 'shop-after-work', di) < 0.5) shopRun();
      goHome();
      laundryIfNeeded();
      opt('read');
      if (R.u('test', 'rec', di) < 0.4) opt('records');
      homeTo(18.5);
      opt('laundry:fold');
      if (R.u('test', 'dinner-home', di) < 0.35 && cookSomething(dinnerPrefs)) stats.mealsHome++;
      else { travel('Izakaya Tsuki', 'eat', 'eat:Izakaya Tsuki'); advance(t + 1); stats.mealsOut++; goHome(); }
      opt('smoke');
      opt('read');
      if (R.u('test', 'beer', di) < 0.15) opt('drink:beer');
    } else {
      if (R.u('test', 'bk-off', di) < 0.75 && cookSomething(breakfastPrefs)) stats.mealsHome++;
      else { travel('Pan-ya Mugi', 'eat', 'eat:Pan-ya Mugi'); advance(t + 0.5); stats.mealsOut++; goHome(); }
      opt('look:fridge');
      homeTo(9.5);
      laundryIfNeeded();
      opt('futon:air');
      if (home.options(ctxOf()).some((o) => o.id === 'clean') && R.u('test', 'clean', di) < 0.6) opt('clean');
      opt('dishes');
      // river walk
      travel('the Kawa river', 'river', 'river#0', false); advance(t + 1);
      if (R.u('test', 'lunch-off', di) < 0.5) { travel('Pan-ya Mugi', 'eat', 'eat:Pan-ya Mugi'); advance(t + 0.6); stats.mealsOut++; }
      shopRun();
      // errands: petrol, Kazuo, library
      const c = ctxOf();
      const sc = home.observe().scooter;
      if (sc && sc.fuelL < 1.8) { const o = home.options(c).find((x) => x.id === 'refuel'); if (o) { travel(o.place, 'errand', o.placeId); opt('refuel'); goHome(); } }
      const rep = home.options(ctxOf()).find((x) => x.id === 'repair:scooter' || x.id === 'collect:scooter');
      if (rep && rep.place && rep.place !== 'home') { travel(rep.place, 'errand', rep.placeId); opt(rep.id); goHome(); } else if (rep) opt(rep.id);
      const lib = home.options(ctxOf()).find((x) => x.id === 'borrow:library' || x.id === 'return:library');
      if (lib) { travel(lib.place, 'errand', lib.placeId); opt(lib.id); const b2 = home.options(ctxOf()).find((x) => x.id === 'borrow:library'); if (b2) opt(b2.id); goHome(); }
      // reading at Kissa Komorebi (the plan block says so: the activityEnd carries the intent)
      travel('Kissa Komorebi', 'cafe', 'cafe:Kissa Komorebi');
      send({ type: 'activityStart', kind: 'cafe', place: 'Kissa Komorebi', note: 'read Murakami, 10 pages' });
      advance(t + 0.75);
      send({ type: 'activityEnd', kind: 'cafe', place: 'Kissa Komorebi' });
      goHome();
      opt('laundry:fold');
      homeTo(18.5);
      if (R.u('test', 'dinner-off', di) < 0.7 && cookSomething(dinnerPrefs)) stats.mealsHome++;
      else { travel('Izakaya Tsuki', 'eat', 'eat:Izakaya Tsuki'); advance(t + 1); stats.mealsOut++; goHome(); }
      opt('read');
      opt('records');
      opt('smoke');
      if (R.u('test', 'beer-off', di) < 0.35) opt('drink:beer');
    }
  }
  return { t, stats };
}

// ---------------------------------------------------------------- run everything
const realRandom = Math.random;
Math.random = () => { throw new Error('Math.random called'); };
const mindBefore = JSON.stringify(MIND);

// ---- 1. seeding from the real mind
const A = makeRun('a');
A.home.load(null, { t: T0, mind: A.mindSnapshot });
const seedObs = A.home.observe();
{
  const sc = seedObs.possessions.find((p) => p.id === 'scooter');
  assert.ok(sc, 'scooter seeded from mind.possessions');
  assert.equal(sc.acquiredT, MIND.possessions.find((p) => p.id === 'scooter').since, 'scooter keeps since=5711.9');
  assert.equal(sc.price, null, 'scooter price not invented (never written down)');
  assert.equal(sc.from, 'kazuo');
  for (const p of seedObs.possessions) {
    assert.equal(p.history[0].what, 'seeded at migration', `${p.id} has a seed record`);
    assert.ok(p.history[0].reason && p.history[0].reason.length > 10, `${p.id} has a reason`);
    assert.ok(p.from == null || p.from === 'kazuo' || /^a gift from/.test(p.from), `${p.id}: no invented person (${p.from})`);
  }
  const nw = seedObs.possessions.find((p) => p.id === 'book:norwegian-wood');
  assert.equal(nw.status, 'finished', 'Norwegian Wood finished per his log');
  for (const p of MIND.possessions) assert.ok(seedObs.possessions.some((q) => q.id === p.id), `mind possession ${p.id} represented`);
  const allowed = new Set(['scooter', 'futon', 'kettle', 'rice-cooker', 'fridge', 'gas-stove', 'cookware', 'washing-machine', 'heater', 'record-player', 'radio', 'phone', 'umbrella', 'lighter', 'clothes', 'aircon', 'water-heater', 'record:miles-davis', 'record:coltrane', 'record:bill-evans', 'book:norwegian-wood', 'book:murakami-2', 'magazines']);
  for (const p of seedObs.possessions) assert.ok(allowed.has(p.id), `seeded only identity-consistent things (${p.id})`);
  assert.ok(!seedObs.possessions.some((p) => p.kind === 'kerosene-heater'), 'no kerosene heater: his log says the heater runs on electricity');
  const nItems = Object.values(seedObs.inventory).reduce((a, l) => a + l.length, 0);
  assert.ok(nItems <= 20, 'kitchen seeded small (his log: "fridge bare")');
  assert.ok(!Object.values(seedObs.inventory).flat().some((i) => ['beer', 'sake'].includes(i.sku)), 'no alcohol seeded (none in the record)');
  assert.equal(seedObs.district, 'Kita Residential');
}

// ---- 2. the 60-day sim
const t0 = Date.now();
const { stats } = simulate(A, 60);
const wallMs = Date.now() - t0;
const obs = A.home.observe();
const evs = fs.readFileSync(path.join(A.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const by = (type) => evs.filter((e) => e.type === type);

// invariants
assert.equal(JSON.stringify(MIND), mindBefore, 'the saved mind is never mutated');
for (const e of evs) assert.ok(Array.isArray(e.causes) && e.causes.length > 0, `every home event has causes (${e.type} ${e.id})`);
const stateBytes = JSON.stringify(A.home.serialize()).length;
assert.ok(stateBytes < 200 * 1024, `state compact (${stateBytes} B)`);
const tickAvg = stats.tickMs / stats.ticks;
assert.ok(tickAvg < 2, `tick < 2 ms (avg ${tickAvg.toFixed(3)} ms)`);
for (const f of fs.readdirSync(path.join(LIFE, 'home'))) assert.ok(!/Math\.random/.test(fs.readFileSync(path.join(LIFE, 'home', f), 'utf8').replace(/\/\/.*$/gm, '')), `no Math.random in ${f}`);
assert.ok(by('ate').length > 10, 'he ate at home');
for (const e of by('ate')) { assert.equal(e.effects.where, 'home'); for (const k of ['recipe', 'items', 'kcal', 'salt', 'veg', 'protein', 'alcohol']) assert.ok(k in e.effects, `ate.${k}`); }
assert.ok(by('shopped').length > 0, 'he went shopping');
assert.ok(by('laundryStarted').length > 0, 'he did laundry');

// ---- reload continuity: serialize → load into a fresh module → same observe
{
  const B = makeRun('reload');
  const saved = JSON.parse(JSON.stringify(A.home.serialize()));
  B.home.load(saved, { t: obs.t, mind: B.mindSnapshot });
  assert.deepEqual(JSON.parse(JSON.stringify(B.home.observe().inventory)), JSON.parse(JSON.stringify(obs.inventory)), 'reload keeps the inventory');
  B.home.load(B.home.serialize(), { t: obs.t });   // migrate is idempotent
}

// ---- 2b. scenarios: hidden spoilage, discovery, eating spoiled food, a fridge failure, scooter neglect
const scen = {};
{
  const D = makeRun('scen');
  D.home.load(null, { t: T0, mind: D.mindSnapshot });
  const S = D.home._state();
  const homeAct = { state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true };
  let t = T0 + 0.5;
  const cx = (extra = {}) => ({ t, dt: 0.05, weather: { label: 'cloudy', tempC: 9 }, activity: homeAct, needs: { energy: 0.8 }, body: { energy: 0.8 }, wallet: 1e6, mind: D.mindSnapshot, ...extra });
  const run = (id, c = cx()) => { const o = D.home.options(c).find((x) => x.id === id); assert.ok(o, `option ${id} offered`); const b = D.home.begin(o, c); t += b.minutes / 60; D.home.end(o, cx()); return o; };
  const evsOf = (type) => fs.readFileSync(path.join(D.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === type);
  // a tofu bought 7 days ago: sour by now (sign 'open'); he still believes it is fine
  S.inv.items.push({ id: 'i900', sku: 'tofu', qty: 1, unit: 'block', boughtT: t - 7 * 24, labelT: t - 3 * 24, labelKind: 'useBy', spoilT: t - 30, opened: false, storage: 'fridge', from: 'test', ev: null, yen: 88 });
  S.belief.tofu = { qty: 1, seenT: t - 7 * 24, labelT: t - 3 * 24 };
  const per = D.home.perception(cx());
  assert.ok(!/sour|spoil|gone off/.test(JSON.stringify(per)), 'perception never reveals unseen spoilage');
  assert.ok(D.home.observe().inventory.fridge.some((i) => i.sku === 'tofu' && i.spoiled), 'the observer sees the truth');
  // looking: the tofu is past its use-by → out (label rule), with a waste event
  run('look:fridge');
  const w1 = evsOf('foodWaste').find((e) => e.effects.wasted.sku === 'tofu');
  assert.ok(w1, 'looking discovers the past-date tofu');
  scen.tofuLook = w1.text;
  // an undated tofu-like case: sour tofu still inside its date (bad storage) → only opening reveals it
  S.inv.items.push({ id: 'i901', sku: 'tofu', qty: 1, unit: 'block', boughtT: t - 24, labelT: t + 48, labelKind: 'useBy', spoilT: t - 40, opened: false, storage: 'fridge', from: 'test', ev: null, yen: 88 });
  S.belief.tofu = { qty: 1, seenT: t, labelT: t + 48 };
  run('look:fridge');
  assert.ok(D.home.observe().inventory.fridge.some((i) => i.id === 'i901'), 'a closed tofu pack looks fine from outside');
  for (const sku of ['rice', 'miso']) if ((S.belief[sku]?.qty || 0) < 200) { S.inv.items.push({ id: `i9${sku}`, sku, qty: 600, unit: 'g', boughtT: t, labelT: t + 2000, labelKind: 'bestBefore', spoilT: t + 4000, opened: true, storage: sku === 'miso' ? 'fridge' : 'pantry', from: 'test', ev: null, yen: 0 }); S.belief[sku] = { qty: (S.belief[sku]?.qty || 0) + 600, seenT: t, labelT: null }; }
  run('cook:asagohan');
  const sour = evsOf('foodWaste').find((e) => e.effects.wasted.sku === 'tofu' && e.effects.wasted.how === 'open');
  const ateBad = evsOf('ateSpoiled').find((e) => e.effects.sku === 'tofu');
  assert.ok(sour || ateBad, 'opening the sour tofu: either he smells it or he eats it');
  scen.tofuOpen = sour ? sour.text : `ate it: ${ateBad.text}`;
  // a 'taste'-sign item (instant ramen past it) is only noticed on eating → ateSpoiled for the body
  S.inv.items.push({ id: 'i902', sku: 'instantRamen', qty: 1, unit: 'pack', boughtT: t - 60 * 24, labelT: t + 100 * 24, labelKind: 'bestBefore', spoilT: t - 10, opened: false, storage: 'pantry', from: 'test', ev: null, yen: 100 });
  S.belief.instantRamen = { qty: (S.belief.instantRamen?.qty || 0) + 1, seenT: t, labelT: null };
  S.inv.items.sort((a, b) => a.spoilT - b.spoilT);
  t += 2;
  S.chores.dishes = 0;
  run('cook:instantRamen');
  const ar = evsOf('ateSpoiled').find((e) => e.effects.sku === 'instantRamen');
  assert.ok(ar && ar.causes.length >= 2 && ar.effects.noticed === true, 'taste-sign spoilage reaches the body as ateSpoiled with causes');
  scen.ateSpoiled = { text: ar.text, effects: ar.effects, causes: ar.causes };
  // the fridge fails: contents warm up (spoil times shorten), he hears it gone quiet
  const fishIt = { id: 'i903', sku: 'fish', qty: 2, unit: 'fillet', boughtT: t, labelT: t + 48, labelKind: 'useBy', spoilT: t + 72, opened: false, storage: 'fridge', from: 'test', ev: null, yen: 398 };
  S.inv.items.push(fishIt);
  const fr = S.poss.find((p) => p.id === 'fridge');
  fr.condition = fr.failAt + 0.0001;
  for (let k = 0; k < 2; k++) { t += 24; D.home.tick(cx({ dt: 0.05 })); }
  const brk = evsOf('possessionBroke').find((e) => e.effects.id === 'fridge');
  assert.ok(brk, 'the fridge broke from wear, with an event');
  const fishNow = S.inv.items.find((i) => i.id === 'i903');
  assert.ok(!fishNow || fishNow.spoilT < t + 72 - 24, 'warm fridge: the fish spoils sooner');
  assert.ok(D.home.perception(cx()).cues.some((c) => /quiet/.test(c)), 'he notices the fridge is not humming');
  scen.fridge = brk.text;
  // scooter: the same 300 rides with and without a service
  const { newScooter, ride } = await import(path.join(LIFE, 'home', 'scooter.mjs'));
  const sc1 = newScooter(CONFIG, 5711.9, D.rng), sc2 = newScooter(CONFIG, 5711.9, D.rng);
  sc1.purchaseT = sc2.purchaseT = 5711.9;
  sc2.lastOilT = T0; sc2.lastOilKm = 0; sc2.batteryT = T0;             // serviced at migration
  let b1 = 0, b2 = 0;
  for (let k = 0; k < 300; k++) {
    const tt = T0 + k * 4;
    sc1.fuelL = sc2.fuelL = 4;
    if (ride(sc1, CONFIG, D.rng, tt, 1.2, { tempC: 9 }).breakdown) { b1++; sc1.broken = null; }
    if (ride(sc2, CONFIG, D.rng, tt + 0.001, 1.2, { tempC: 9 }).breakdown) { b2++; sc2.broken = null; }
  }
  scen.scooter = { neglected: b1, serviced: b2, km: 360 };
  assert.ok(b1 >= b2, 'neglect breaks down at least as often as a serviced scooter');
  fs.rmSync(D.dir, { recursive: true, force: true });
}

// ---- 3. determinism: a second identical run
const C = makeRun('c');
C.home.load(null, { t: T0, mind: C.mindSnapshot });
simulate(C, 60);
const fa = fs.readFileSync(path.join(A.dir, 'events.jsonl'));
const fc = fs.readFileSync(path.join(C.dir, 'events.jsonl'));
assert.ok(fa.equals(fc), 'byte-identical events.jsonl across runs');
assert.deepEqual(A.lines, C.lines, 'identical log lines across runs');
Math.random = realRandom;

// ---------------------------------------------------------------- report
const weeks = 60 / 7;
const bought = by('shopped').reduce((a, e) => a + e.effects.items.reduce((s, i) => s + i.packs, 0), 0);
const foodBought = by('shopped').reduce((a, e) => a + e.effects.items.filter((i) => !['toiletPaper', 'shampoo', 'soap', 'toothpaste', 'detergent', 'dishSoap', 'cleaner', 'binBagBurnable', 'binBagPlastic', 'flowers', 'tobacco', 'rollingPapers'].includes(i.sku)).reduce((s, i) => s + i.packs, 0), 0);
const groceryYen = A.econ._ledger.filter((l) => /groceries|flowers/.test(l.what)).reduce((a, l) => a + l.amount, 0);
const scooterYen = A.econ._ledger.filter((l) => /petrol|scooter/.test(l.what)).reduce((a, l) => a + l.amount, 0);
const washes = obs.laundry.washes;
const washT = by('laundryStarted').map((e) => e.t);
const gaps = washT.slice(1).map((x, i) => (x - washT[i]) / 24);
const fmt = (x, d = 1) => Number(x).toFixed(d);
const out = [];
out.push('home module: 60-game-day simulation from the real saved mind (day 1339, 2026-12-01 → 2027-01-30)');
out.push(`  wall ${wallMs} ms for ${stats.ticks} ticks (avg ${tickAvg.toFixed(4)} ms/tick), state ${(stateBytes / 1024).toFixed(1)} KB, ${evs.length} events, ${A.lines.length} log lines`);
out.push(`  meals: ${stats.mealsHome} cooked/eaten at home vs ${stats.mealsOut} out (incl. staff lunches); 'ate' events ${by('ate').length}; cooked ${by('cooked').length}; cook failed ${by('cookFailed').length}`);
out.push(`  cooking skill ${fmt(0.45, 3)} → ${fmt(obs.cooking.skill, 3)}; practice ${JSON.stringify(obs.cooking.practice)}`);
const wasteKinds = {};
for (const e of by('foodWaste')) { const k = `${e.effects.wasted.sku}/${e.effects.wasted.reason}`; wasteKinds[k] = (wasteKinds[k] || 0) + 1; }
out.push(`  spoilage: ${by('foodWaste').length} items thrown out (${obs.waste.total.kcal} kcal, ¥${obs.waste.total.yen}) of ${foodBought} food packs bought → ${fmt((100 * by('foodWaste').length) / Math.max(1, foodBought))}% by count; ate spoiled ${by('ateSpoiled').length}×`);
const { CATALOGUE } = await import(path.join(LIFE, 'home', 'catalogue.mjs'));
const kcalBought = by('shopped').reduce((a, e) => a + e.effects.items.reduce((s2, i) => s2 + (CATALOGUE[i.sku]?.kcal || 0) * (CATALOGUE[i.sku]?.pack || 0) * i.packs, 0), 0);
const foodYen = A.econ._ledger.filter((l) => l.what === 'groceries').reduce((a, l) => a + l.amount, 0);
out.push(`    by value: ¥${obs.waste.total.yen} of ¥${foodYen} groceries = ${fmt((100 * obs.waste.total.yen) / Math.max(1, foodYen))}%; by energy: ${fmt((100 * obs.waste.total.kcal) / Math.max(1, kcalBought))}% of ${Math.round(kcalBought)} kcal bought (rice 5 kg bag dominates kcal)`);
out.push(`    waste by item: ${JSON.stringify(wasteKinds)}`);
out.push(`  shopping: ${by('shopped').length} trips (${fmt(by('shopped').length / weeks, 2)}/week), ${bought} packs, grocery spend ¥${groceryYen.toLocaleString('en-US')} (¥${Math.round(groceryYen / weeks).toLocaleString('en-US')}/week)`);
const shopsUsed = {};
for (const e of by('shopped')) shopsUsed[e.place] = (shopsUsed[e.place] || 0) + 1;
out.push(`    shops: ${JSON.stringify(shopsUsed)}; items left on the shelf (carry/price): ${by('shopped').reduce((a, e) => a + e.effects.left.length, 0)}`);
out.push(`  laundry: ${by('laundryStarted').length} washes, every ${gaps.length ? fmt(gaps.reduce((a, b) => a + b, 0) / gaps.length) : '-'} days; dried indoors ${washes.filter((w) => w.hangAt === 'indoors').length}/${washes.length}, hung→folded mean ${washes.length ? fmt(washes.reduce((a, w) => a + w.dryH, 0) / washes.length) : '-'} h; rained on ${by('laundryRainedOn').length}, brought in ${by('laundryIn').length}, sour ${by('laundrySour').length}; re-wore ${obs.laundry.rewore}×`);
out.push(`  chores: dishes in sink ${obs.chores.dishes}, dirt ${obs.chores.dirt}, cleans ${obs.chores.cleans.length}; rubbish out ${by('rubbishOut').length} (${JSON.stringify(by('rubbishOut').reduce((a, e) => { const k = e.text.split(' ')[2]; a[k] = (a[k] || 0) + 1; return a; }, {}))}), missed ${JSON.stringify(obs.rubbish.missed)}`);
out.push(`  ran out: ${by('ranOut').map((e) => e.text).join('; ') || 'nothing'}`);
const sc = obs.scooter;
out.push(`  scooter: ${sc.rides} rides, ${fmt(sc.odoKm, 1)} km, fuel ${sc.fuelL}/${sc.tankL} L, oil overdue ${sc.oil.overdue}, battery ${sc.battery.health} (${sc.battery.ageY} y), tyres ${sc.tyres.front}/${sc.tyres.rear}, brakes ${sc.brakes}, risk ${sc.risk.level} (${sc.risk.perKm}/km)`);
out.push(`    events: batteryWeak ${by('scooterBatteryWeak').length}, breakdowns ${by('scooterBreakdown').length} ${JSON.stringify(by('scooterBreakdown').map((e) => e.effects.what))}, out of fuel ${by('scooterOutOfFuel').length}, refuels ${by('refuelled').length}, services ${by('scooterServiced').length} ${JSON.stringify(sc.services.map((s) => s.jobs.join('+')))}, in workshop ${by('scooterInWorkshop').length}; scooter spend ¥${scooterYen.toLocaleString('en-US')}`);
out.push(`    noticed now: ${JSON.stringify(Object.keys(sc.noticed))}; bills: ${JSON.stringify(obs.bills.map((b) => `${b.what} ¥${b.amount}`))}; next fees ${JSON.stringify(sc.fees)}`);
out.push(`  possessions broke: ${by('possessionBroke').map((e) => e.text).join('; ') || 'none'}`);
out.push(`  reading: ${obs.reading.current ? `${obs.reading.current.title || 'the Murakami'} p.${obs.reading.current.page}/${obs.reading.current.pages}` : 'none'}; finished ${by('bookFinished').map((e) => e.text).join('; ') || 'none'}; borrowed ${by('bookBorrowed').map((e) => e.text).join('; ') || 'none'}`);
out.push(`  utilities by month: ${obs.utilities.months.map((m) => `${m.month} ${fmt(m.kWh, 0)} kWh / ${fmt(m.gasM3, 1)} m³ gas / ${fmt(m.waterM3, 1)} m³ water / heat ${fmt(m.heatH, 0)} h (${m.days} d)`).join('; ')}; reported to economy ${A.econ._usage.length} days`);
out.push(`  belief vs truth now: ${obs.beliefVsTruth.length} differing skus ${JSON.stringify(obs.beliefVsTruth.slice(0, 6))}; forgotten ${obs.forgotten.length}`);
out.push(`  option choices: ${JSON.stringify(stats.choices)}`);
out.push(`  scenarios: look → "${scen.tofuLook}"; open → "${scen.tofuOpen}"; taste → ateSpoiled ${JSON.stringify(scen.ateSpoiled.effects)} causes ${JSON.stringify(scen.ateSpoiled.causes)}; fridge → "${scen.fridge}"`);
out.push(`  scooter neglect vs serviced, 300 rides × 1.2 km: ${scen.scooter.neglected} vs ${scen.scooter.serviced} breakdowns`);
out.push('  determinism: two runs byte-identical (events.jsonl and log); Math.random trapped; mind unmutated  OK');
{
  const c = { t: obs.t, dt: 0.05, weather: A.climate ? A.climate.at(obs.t) : null, activity: { state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true }, needs: { energy: 0.6 }, body: { energy: 0.6 }, wallet: A.econ.cash, mind: A.mindSnapshot };
  out.push(`  perception at home (end): ${JSON.stringify(A.home.perception(c))}`);
  const card = A.home.promptCard(c, 'plan');
  assert.ok(card.length <= 400, 'promptCard ≤ 400 chars');
  out.push(`  promptCard(plan): "${card}" (${card.length} chars)`);
  out.push(`  options at home (end): ${A.home.options(c).map((o) => o.id).join(', ')}`);
}
console.log(out.join('\n'));
console.log('\nsample log lines:\n  ' + A.lines.filter((l, i, a) => a.findIndex((x) => x.slice(0, 28) === l.slice(0, 28)) === i).slice(0, 18).join('\n  '));
for (const r of [A, C]) fs.rmSync(r.dir, { recursive: true, force: true });
console.log('\nhome.test: all assertions passed');
