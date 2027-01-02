// server/life/home: his household and possessions (PERSISTENT_LIFE_PLAN §6.1–6.2), written to server/life/CONTRACT.md.
//
//   inventory   fridge / freezer / pantry / bathroom / cleaning shelf, item by item, with printed dates and the real
//               (hidden) spoil time; truth and his belief are kept apart, and he only learns the truth by looking
//   cooking     recipes take ingredients, time and practice; they leave dishes, leftovers and an 'ate' event
//   spoilage    deterministic from dates, storage and temperature; discovered when he looks or opens; eating spoiled
//               food is possible when he does not look (→ 'ateSpoiled' for the body module)
//   shopping    a list built from what he believes is there; real shops (economy), real prices, a carrying limit,
//               unpacking at home
//   upkeep      laundry (weather-dependent drying), dishes, cleaning, the town's rubbish days, toiletries, utilities
//   possessions every owned thing with its history and condition; wear → breakdown → repair or replace; books with
//               page progress; the scooter as a machine (scooter.mjs)
// Everything is causal (rates per game hour / game day in CONFIG; chance only modulates a process that has a cause, via
// the seeded rng). No Math.random. The module never calls the LLM.
//
// What it needs from other modules (all optional, with fallbacks; see README section at the bottom of this file):
//   economy  shops(), isOpen(placeId,t), price(sku,placeId,t), pay({amount,what,place,items,causes,t}),
//            recordUsage({day,month,kWh,gasM3,waterM3,keroseneL,causes}), bill({id,what,amount,dueDay,causes})
//   climate  at(t) → { tempC, state, rain, humidity }   (else ctx.weather, else Uwajima monthly normals)
//   social   get('kazuo') → the canonical mechanic (else the text name "Kazuo")
//   body     ctx.body.energy (0..1) for tiredness; consumes 'ate' / 'ateSpoiled' / 'drank' / 'smoked'

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGUE, LEFTOVER, leftoverSku, SHOP_KIND_MARKUP, sells, inSeason, MONTH_MEAN_C } from './catalogue.mjs';
import { RECIPES, SNACKS, DRINKS } from './recipes.mjs';
import { seedHome } from './seed.mjs';
import { newScooter, ride, hazard, batteryHealth, oilOverdue, quoteService, applyService } from './scooter.mjs';

export const SCHEMA = 1;

export const CONFIG = {
  dayStartH: 4,                       // household "day" rolls over at 04:00 (clothes worn, toiletries used, chores)
  fridgeC: 4, freezerSpoilDays: 30,
  // spoilage spread: each item's true spoil time = shelf life × exp(normal(0, spoilSd))
  spoilSd: 0.15,
  // he throws out a dated item when he looks and it is this far past its printed date (days)
  pastDateTolerance: { useBy: 0.5, bestBefore: { dairy: 3, bread: 2, egg: 14, default: 30 } },
  forgetDays: [7, 14],                // he forgets fridge items he has not seen for this long (per sku, seeded)
  cook: { seedSkill: 0.45, gain: 0.004, practiceScale: 6, maxDishes: 12 },
  read: { pagesPerMin: 0.55, tiredMul: 0.6, outMul: 0.9 },   // log: "read Murakami, 10 pages" in ~0.3 h
  carryKg: { walk: 8, scooter: 14 },
  CONSUME: {                           // per day, truth (bathroom items are seen daily, so belief follows)
    toiletPaper: 0.4, shampoo: 8, soap: 3, toothpaste: 2.5,
  },
  LAUNDRY: {
    outfits: 8, seedClean: 7, towels: 4, seedTowelsClean: 3,
    loadMax: 6, machineH: 0.75, sourAfterH: { cold: 14, mild: 10, warm: 6 },   // wet washing left in the drum (<12 °C, <24 °C, warmer)
    dryH: { clear: 4, sunny: 4, cloudy: 7, fog: 9, indoor: 14, indoorHeated: 10 }, tsuyuMul: 1.3,
  },
  CHORES: { dirtPerDay: 0.035, dirtPerCook: 0.01, cleanMin: 30, cleanBy: 0.6 },
  RUBBISH: {
    // Kita Residential (his district). Municipal style: burnable Mon/Thu, plastic Wed, cans & bottles 2nd & 4th Fri;
    // out on the morning itself by 08:30; no collection Dec 31 – Jan 3.
    'Kita Residential': { burnable: [1, 4], plastic: [3], cans: { dow: 5, nth: [2, 4] } },
    default: { burnable: [2, 5], plastic: [3], cans: { dow: 4, nth: [1, 3] } },
    fromH: 5, deadlineH: 8.5, bagL: 30, noCollection: ['12-31', '01-01', '01-02', '01-03'],
    perCookL: 0.6, perPackPlasticL: 0.3, perWasteL: 0.4,
  },
  UTIL: {                               // kWh, m³ (gas, water); per hour at home unless noted
    baseKWhDay: 1.3, lightsKWhH: 0.05, heaterKWhH: 1.0, acHeatKWhH: 0.55, acCoolKWhH: 0.5,
    heatBelowC: 13, coolAboveC: 27, sleepCoolAboveC: 26,
    showerGas: 0.25, showerGasWinter: 0.36, showerWater: 0.07, baseWaterDay: 0.06,
    cookGas: 0.06, kettleKWh: 0.1, riceCookerKWh: 0.16, washKWh: 0.1, washWater: 0.07,
    keroseneLH: 0.3,
    // fallback tariffs (yen) for the observer when there is no economy: Shikoku-ish 2025
    tariff: { kWh: 31, gasM3: 560, waterM3: 260, base: 2900 },
  },
  WEAR: {                               // lifeYears: typical service life; perUse / perDay condition loss; failAt mean
    futon: { lifeYears: 6, perUse: 0.0003, perDay: 0.00005, failAt: 0.08, replace: 9800, sold: ['homecentre', 'supermarket'] },
    kettle: { lifeYears: 8, perUse: 0.00012, perDay: 0.00004, failAt: 0.1, replace: 3280, sold: ['homecentre', 'supermarket', 'electronics'] },
    riceCooker: { lifeYears: 7, perUse: 0.00025, perDay: 0.00004, failAt: 0.1, replace: 7980, sold: ['homecentre', 'electronics'] },
    fridge: { lifeYears: 12, perUse: 0, perDay: 0.00021, failAt: 0.1, replace: 32800, sold: ['electronics', 'homecentre'] },
    stove: { lifeYears: 10, perUse: 0.00008, perDay: 0.00006, failAt: 0.1, replace: 19800, sold: ['homecentre', 'electronics'] },
    cookware: { lifeYears: 8, perUse: 0.00012, perDay: 0.00003, failAt: 0.08, replace: 3980, sold: ['homecentre', 'supermarket'] },
    washer: { lifeYears: 9, perUse: 0.0009, perDay: 0.0001, failAt: 0.1, replace: 39800, sold: ['electronics', 'homecentre'] },
    heater: { lifeYears: 8, perUse: 0.00006, perDay: 0.00005, failAt: 0.1, replace: 4980, sold: ['homecentre', 'electronics', 'supermarket'] },
    turntable: { lifeYears: 15, perUse: 0.0004, perDay: 0.00002, failAt: 0.1, replace: 3300, replaceWhat: 'a replacement stylus', sold: ['electronics', 'records'] },
    radio: { lifeYears: 12, perUse: 0.00005, perDay: 0.00003, failAt: 0.08, replace: 2980, sold: ['electronics', 'homecentre'] },
    phone: { lifeYears: 4, perUse: 0, perDay: 0.0005, failAt: 0.05, replace: 22000, sold: ['electronics'] },
    umbrella: { lifeYears: 4, perUse: 0.002, perDay: 0.0001, failAt: 0.1, replace: 980, sold: ['konbini', 'supermarket'] },
    lighter: { lifeYears: 2, perUse: 0.0012, perDay: 0, failAt: 0.05, replace: 110, sold: ['konbini'] },
    clothes: { lifeYears: 4, perUse: 0.0015, perDay: 0, failAt: 0.08, replace: 4900, sold: ['supermarket', 'clothing'] },
    aircon: { lifeYears: 13, perUse: 0, perDay: 0.00012, failAt: 0.05 },
    waterHeater: { lifeYears: 13, perUse: 0, perDay: 0.00012, failAt: 0.05 },
    record: { lifeYears: 40, perUse: 0.0008, perDay: 0, failAt: 0.05 },
    book: { lifeYears: 40, perUse: 0.0002, perDay: 0, failAt: 0.01 },
    scooter: { lifeYears: 12, perUse: 0, perDay: 0, failAt: 0.01 },
  },
  SCOOTER: {
    tankL: 4.5, kmPerL: 50, kmPerMin: 0.4, maxRideKm: 3,   // body: ~24 km/h in town (abstract-body SCOOTER_MPM 400); a ride in town is never more than ~3 km
    parkMin: 2.0,                                    // of each ride's door-to-door minutes, parking/helmet/walk
    oilKm: 3000, oilDays: 365, tyreFKm: 10000, tyreRKm: 8000, brakeKm: 10000,
    batteryLifeY: 2.5, batteryWeakAt: 0.1, rainWearMul: 1.6,
    baseHazardKm: 0.0005, oilHazardMul: 6, punctureKm: 0.00012,
    insuranceYen: 7500, taxYen: 2000, partsDelayDays: 3,
    prices: { oil: 1650, tyre: 5500, brakes: 4400, battery: 4950, engine: 12000, petrolL: 176, pickup: 1500, can: 880 },
    // a broken scooter he needs is an errand that grows: urgency ≈ days broken / repairDays × (what it costs him: the
    // walks it would have saved, a bad leg, the belief that walking on it does damage, a friend's advice), so it gets
    // phoned in (Kazuo fetches it in his van) or pushed round within days to a couple of weeks
    canL: 2, repairDays: 7, walkMissMin: 40, walkNeedMin: 600, pushMinSpeed: 0.75, pickupLeadH: 1.5,
  },
  SHOP_HOURS: {                                       // fallback when the economy says nothing: [open, close, closedDow[]]
    supermarket: [9, 21, []], konbini: [0, 24, []], drugstore: [9, 21, []], fish: [8, 18, [0]], bakery: [7, 18, [1]],
    florist: [9, 19, []], petrol: [7, 20, []], workshop: [9, 18, [0]], homecentre: [9, 20, []], electronics: [10, 20, []],
    tobacco: [8, 20, [0]], library: [9, 19, [1]], post: [9, 17, [0, 6]],
  },
  LIBRARY_LOAN_DAYS: 14,
  // Murakami's novels as a public library would hold them (real books; Japanese bunko page counts, approximate)
  MURAKAMI: [
    ['Hear the Wind Sing', '風の歌を聴け', 168], ['Pinball, 1973', '1973年のピンボール', 176],
    ['A Wild Sheep Chase', '羊をめぐる冒険', 540], ['South of the Border, West of the Sun', '国境の南、太陽の西', 296],
    ['Sputnik Sweetheart', 'スプートニクの恋人', 320], ['After Dark', 'アフターダーク', 288],
    ['Kafka on the Shore', '海辺のカフカ', 900], ['Colorless Tsukuru Tazaki and His Years of Pilgrimage', '色彩を持たない多崎つくると、彼の巡礼の年', 420],
  ],
  caps: { waste: 80, trips: 40, history: 30, cooks: 40, washes: 30, months: 24, seen: 300, usage: 12 },
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const dayOf = (t) => Math.floor(t / 24) + 1;
const hourOf = (t) => t - Math.floor(t / 24) * 24;
const num = (x, d = 0) => (Number.isFinite(+x) && x !== null && x !== '' ? +x : d);
const KAZUO = 'p:kazuo tanaka';   // the canonical mechanic (social registry)
const ME = 'Takeshi Moriyama';

function deepMerge(a, b) {
  if (!b) return a;
  const o = Array.isArray(a) ? a.slice() : { ...a };
  for (const k of Object.keys(b)) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' ? deepMerge(a[k], b[k]) : b[k];
  return o;
}

// civil date of a game day without the calendar module (fallback): game day 1 = 2023-04-03
function civilOf(day) {
  const ms = Date.UTC(2023, 3, 3) + (day - 1) * 864e5;
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, dom: d.getUTCDate(), dow: ((day % 7) + 7) % 7 };
}

export function createHome(deps = {}) {
  const cfg = deepMerge(CONFIG, deps.config || null);
  const { rng, events } = deps;
  if (!rng || !events) throw new Error('home: deps.rng and deps.events are required');
  const calendar = deps.calendar || null;
  const hub = deps.hub || null;
  const econ = () => { try { return hub?.get?.('economy') || null; } catch { return null; } };
  const climateMod = () => { try { return hub?.get?.('climate') || deps.climate || null; } catch { return deps.climate || null; } };
  const social = () => { try { return hub?.get?.('social') || deps.people || null; } catch { return deps.people || null; } };
  let S = null;
  const seen = new Set();
  let extraPlaces = null;

  // ------------------------------------------------------------------ time, date, weather
  function dateAt(t) {
    const day = dayOf(t);
    if (calendar?.day) { const d = calendar.day(day); return { day, year: d.year, month: d.month, dom: d.dom, dow: d.dow, periods: d.periods || [], date: d.date }; }
    const c = civilOf(day);
    return { day, ...c, periods: [], date: `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.dom).padStart(2, '0')}` };
  }
  function tempAt(t, ctx) {
    const w = ctx?.weather;
    if (w && typeof w === 'object' && Number.isFinite(w.tempC)) return w.tempC;
    if (w && typeof w === 'object' && Number.isFinite(w.temp)) return w.temp;
    const cm = climateMod();
    try { const c = cm?.at?.(t); if (c && Number.isFinite(c.tempC)) return c.tempC; } catch { /* fallback */ }
    const m = dateAt(t).month;
    const h = hourOf(t);
    return MONTH_MEAN_C[m - 1] + 3.5 * Math.sin(((h - 9) / 24) * 2 * Math.PI);
  }
  function weatherOf(ctx, t) {
    const w = ctx?.weather;
    let s = typeof w === 'string' ? w : w?.state || w?.label || w?.kind || null;
    if (!s) { try { const c = climateMod()?.at?.(t); s = c?.label || c?.state || null; } catch { s = null; } }
    return String(s || 'clear');
  }
  const isRain = (s) => /rain|storm|shower|drizzle|typhoon|snow/i.test(String(s));
  const monthMean = (t) => MONTH_MEAN_C[dateAt(t).month - 1];
  const roomC = (t) => Math.max(13, monthMean(t) + 3);   // inside the flat while nobody heats it

  // ------------------------------------------------------------------ where he is
  const act = (ctx) => ctx?.activity || {};
  function atHome(ctx) {
    const a = act(ctx);
    if (a.state === 'walking' || a.state === 'riding') return false;
    return a.placeId === 'home' || a.kind === 'home' || a.kind === 'sleep' || a.placeId === 'sleep';
  }
  const asleep = (ctx) => act(ctx).kind === 'sleep' || act(ctx).placeId === 'sleep';
  const tired = (ctx) => { const e = ctx?.body?.energy ?? ctx?.needs?.energy; return Number.isFinite(e) && e < 0.3; };

  // ------------------------------------------------------------------ events
  function emit(type, t, o = {}) {
    return events.emit({ type, t, actors: o.actors || ['takeshi'], place: o.place ?? null, causes: o.causes || [], effects: o.effects || {}, perceived: o.perceived ?? true, text: o.text, line: o.line });
  }

  // ------------------------------------------------------------------ inventory (truth)
  function spoilFactor(storage, t) {
    if (storage === 'freezer') return 1;
    if (storage === 'fridge') return fridgeWorks() ? 1 : Math.pow(2, (roomC(t) - cfg.fridgeC) / 10);
    return Math.pow(2, (roomC(t) - 20) / 10);
  }
  function fridgeWorks() { const f = poss('fridge'); return !f || !f.broken; }
  function newItem(sku, qty, t, o = {}) {
    const c = CATALOGUE[sku] || (o.leftover ? LEFTOVER : null);
    if (!c) throw new Error(`home: unknown sku ${sku}`);
    const id = `i${++S.inv.next}`;
    const storage = o.storage || c.storage;
    const labelDays = c.label[0];
    const mult = Math.exp(rng.normal(0, cfg.spoilSd, 'home', 'spoil', id, sku));
    const shelf = storage === 'freezer' && c.freezeDays ? c.freezeDays : c.spoil;
    const spoilT = t + (shelf * 24 * mult) / spoilFactor(storage, t);
    const it = {
      id, sku, qty: r3(qty), unit: c.unit, boughtT: r2(o.boughtT ?? t),
      labelT: labelDays == null ? null : r2((o.boughtT ?? t) + labelDays * 24), labelKind: c.label[1],
      spoilT: r2(spoilT), opened: false, storage, from: o.from || null, ev: o.ev || null, yen: o.yen ?? null,
    };
    if (o.nut) it.nut = o.nut;
    if (o.name) it.name = o.name;
    if (storage === 'freezer') it.frozen = true;
    S.inv.items.push(it);
    return it;
  }
  const itemName = (it) => it.name || CATALOGUE[it.sku]?.name || it.sku;
  const itemsOf = (sku) => S.inv.items.filter((i) => i.sku === sku && i.qty > 1e-6).sort((a, b) => a.spoilT - b.spoilT);
  const truthQty = (sku) => itemsOf(sku).reduce((s, i) => s + i.qty, 0);
  const isSpoiled = (it, t) => t >= it.spoilT;
  const severity = (it, t) => clamp((t - it.spoilT) / 48, 0, 1);
  function removeEmpty() { S.inv.items = S.inv.items.filter((i) => i.qty > 1e-6); }
  function markOpened(it, t) {
    if (it.opened) return;
    it.opened = true; it.openedT = r2(t);
    const c = CATALOGUE[it.sku];
    if (c?.opened) it.spoilT = r2(Math.min(it.spoilT, t + (c.opened * 24) / spoilFactor(it.storage, t)));
    if (c && !c.nonFood && it.storage !== 'freezer') S.rubbish.plastic = r2(S.rubbish.plastic + cfg.RUBBISH.perPackPlasticL);
  }
  function nutOf(sku, qty, it) {
    if (it?.nut) return { kcal: it.nut.kcal * qty, protein: it.nut.protein * qty, salt: it.nut.salt * qty, veg: it.nut.veg * qty, alcohol: (it.nut.alcohol || 0) * qty };
    const c = CATALOGUE[sku] || {};
    return { kcal: (c.kcal || 0) * qty, protein: (c.protein || 0) * qty, salt: (c.salt || 0) * qty, veg: (c.veg || 0) * qty, alcohol: (c.alcohol || 0) * qty };
  }

  // ------------------------------------------------------------------ belief (what he thinks is there)
  function believe(sku, t) { const b = S.belief[sku]; return b ? b.qty : 0; }
  function setBelief(sku, qty, t, labelT) {
    if (qty <= 1e-6) { delete S.belief[sku]; return; }
    S.belief[sku] = { qty: r3(qty), seenT: r2(t), labelT: labelT ?? S.belief[sku]?.labelT ?? null };
  }
  function adjustBelief(sku, d, t) { setBelief(sku, Math.max(0, believe(sku) + d), t); }
  function storageOfSku(sku) { return sku.startsWith('leftover:') ? 'fridge' : CATALOGUE[sku]?.storage; }

  /** He looks into storages: spoiled-looking and past-date things go out; belief := what he sees. */
  function look(storages, t, how, causes = []) {
    const wasted = [];
    const st = new Set(storages);
    for (const it of S.inv.items) {
      if (!st.has(it.storage) || it.qty <= 1e-6) continue;
      const c = CATALOGUE[it.sku] || LEFTOVER;
      if (isSpoiled(it, t) && c.sign === 'look') { wasted.push(discard(it, t, 'spoiled', 'look', causes)); continue; }
      if (isSpoiled(it, t) && c.sign === 'open' && severity(it, t) > 0.85) { wasted.push(discard(it, t, 'spoiled', 'smell', causes)); continue; }
      if (pastDate(it, t)) wasted.push(discard(it, t, 'pastDate', 'label', causes));
    }
    removeEmpty();
    const sums = {};
    for (const it of S.inv.items) if (st.has(it.storage)) { const s = sums[it.sku] || (sums[it.sku] = { q: 0, l: null }); s.q += it.qty; if (it.labelT != null) s.l = s.l == null ? it.labelT : Math.min(s.l, it.labelT); }
    for (const sku of Object.keys(S.belief)) if (st.has(storageOfSku(sku)) && !sums[sku]) delete S.belief[sku];
    for (const sku of Object.keys(sums)) setBelief(sku, sums[sku].q, t, sums[sku].l);
    S.lastLook[how] = r2(t);
    return wasted;
  }
  function pastDate(it, t) {
    if (it.labelT == null || it.storage === 'freezer') return false;
    const tol = cfg.pastDateTolerance;
    if (it.labelKind === 'useBy') return t > it.labelT + tol.useBy * 24;
    const tags = CATALOGUE[it.sku]?.tags || [];
    const d = tags.includes('dairy') ? tol.bestBefore.dairy : tags.includes('bread') ? tol.bestBefore.bread : tags.includes('egg') ? tol.bestBefore.egg : tol.bestBefore.default;
    return t > it.labelT + d * 24;
  }
  const WASTE_TEXT = (it, reason, how) => {
    const n = itemName(it);
    const tags = CATALOGUE[it.sku]?.tags || [];
    const pl = /s$/.test(n) && !/ness$/.test(n);
    if (reason === 'pastDate') return `The ${n} ${pl ? 'were' : 'was'} past ${pl ? 'their' : 'its'} ${it.labelKind === 'useBy' ? 'use-by date' : 'date'}; he threw ${pl ? 'them' : 'it'} out.`;
    if (it.sku === 'tofu') return 'The tofu smelled sour; he threw it out.';
    if (it.sku === 'milk') return 'The milk had turned sour; he poured it away.';
    if (it.sku === 'bread') return 'Mould on the bread; he threw it out.';
    if (it.sku === 'eggs') return 'A bad egg; he threw it out.';
    if (it.sku === 'flowers') return 'The flowers had wilted; he threw them out.';
    if (it.sku.startsWith('leftover:')) return `The leftover ${n} had gone off; he threw it out.`;
    if (tags.includes('fish') || tags.includes('meat')) return `The ${n} smelled off; he threw ${pl ? 'them' : 'it'} out.`;
    if (tags.includes('fruit')) return `The ${n} had gone mouldy; he threw ${pl ? 'them' : 'it'} out.`;
    if (tags.includes('veg')) return `The ${n} had gone soft and slimy; he threw ${pl ? 'them' : 'it'} out.`;
    if (tags.includes('pickle')) return `The ${n} had a film of mould; he threw ${pl ? 'them' : 'it'} out.`;
    if (tags.includes('noodle')) return `The ${n} had gone slimy; he threw ${pl ? 'them' : 'it'} out.`;
    return `The ${n} had gone bad; he threw ${pl ? 'them' : 'it'} out.`;
  };
  function discard(it, t, reason, how, causes = []) {
    const c = CATALOGUE[it.sku];
    const nut = nutOf(it.sku, it.qty, it);
    const yen = it.yen != null && c ? Math.round((it.yen * it.qty) / c.pack) : null;
    const rec = { t: r2(t), sku: it.sku, name: itemName(it), qty: r3(it.qty), unit: it.unit, kcal: Math.round(nut.kcal), yen, reason, how, daysPastSpoil: r2((t - it.spoilT) / 24), boughtT: it.boughtT };
    const text = WASTE_TEXT(it, reason, how);
    const id = emit('foodWaste', t, {
      place: 'home', text, line: `[home] ${text}`,
      causes: [...causes, ...(it.ev ? [it.ev] : []), reason === 'pastDate' ? { cond: 'pastLabel', sku: it.sku, labelT: it.labelT } : { cond: 'spoiled', sku: it.sku, spoilT: it.spoilT, storage: it.storage }],
      effects: { wasted: rec },
    });
    rec.ev = id;
    S.waste.push(rec);
    if (S.waste.length > cfg.caps.waste) S.waste.splice(0, S.waste.length - cfg.caps.waste);
    S.wasteTot.count += 1; S.wasteTot.kcal += rec.kcal; S.wasteTot.yen += yen || 0;
    if (!c?.nonFood) S.rubbish.burnable = r2(S.rubbish.burnable + cfg.RUBBISH.perWasteL);
    if (S.belief[it.sku]) adjustBelief(it.sku, -it.qty, t);
    it.qty = 0;
    return rec;
  }

  /** Take qty of sku for use (oldest first). Opening reveals spoilage with a chance set by its signs. */
  function take(sku, qty, t, ctx, causes) {
    const got = [];
    let need = qty;
    for (const it of itemsOf(sku)) {
      if (need <= 1e-6) break;
      const c = CATALOGUE[it.sku] || LEFTOVER;
      if (isSpoiled(it, t)) {
        const sev = severity(it, t);
        const p = c.sign === 'look' ? 0.97 : c.sign === 'open' ? clamp(0.55 + 0.4 * sev - (tired(ctx) ? 0.2 : 0), 0.05, 0.98) : 0;
        if (rng.draw(p, 'home', 'detect', it.id, Math.round(t * 60))) { discard(it, t, 'spoiled', c.sign === 'look' ? 'look' : 'open', causes); continue; }
      }
      const q = Math.min(need, it.qty);
      markOpened(it, t);
      it.qty = r3(it.qty - q);
      need = r3(need - q);
      got.push({ id: it.id, sku: it.sku, qty: q, spoiled: isSpoiled(it, t), sev: severity(it, t), frozen: !!it.frozen, nut: it.nut || null, ev: it.ev, spoilT: it.spoilT, name: itemName(it) });
    }
    removeEmpty();
    adjustBelief(sku, -(qty - need), t);
    if (need > 1e-6 && truthQty(sku) <= 1e-6) delete S.belief[sku];   // he sees it is gone
    noteUse(sku, t);
    return { got, short: need };
  }
  function noteUse(sku, t) {
    const u = S.usage[sku] || (S.usage[sku] = []);
    u.push(r2(t));
    if (u.length > cfg.caps.usage) u.splice(0, u.length - cfg.caps.usage);
  }

  // ------------------------------------------------------------------ possessions
  const poss = (id) => S.poss.find((p) => p.id === id) || null;
  function possHistory(p, t, what, extra = {}) {
    p.history.push({ t: r2(t), what, ...extra });
    if (p.history.length > cfg.caps.history) p.history.splice(1, p.history.length - cfg.caps.history);   // keep the seed entry
  }
  function wear(id, n, t, why, causes = []) {
    const p = poss(id);
    if (!p || p.broken) return p;
    const w = cfg.WEAR[p.wearKind] || {};
    p.uses += n;
    p.condition = r3(Math.max(0, p.condition - (w.perUse || 0) * n));
    checkFail(p, t, why, causes);
    return p;
  }
  function checkFail(p, t, why, causes = []) {
    if (p.broken || p.condition > p.failAt) return;
    const w = cfg.WEAR[p.wearKind] || {};
    const text = p.owner === 'landlord' ? `${cap(p.name)} stopped working; the letting agency will send someone.` : `${cap(p.name)} broke${why ? ` (${why})` : ''}.`;
    const id = emit('possessionBroke', t, {
      place: 'home', text, line: `[home] ${text}`,
      causes: [...causes, { cond: 'wear', value: p.condition }, { cond: 'uses', value: p.uses }, { cond: 'failAt', value: p.failAt }],
      effects: { id: p.id },
    });
    p.broken = { t: r2(t), ev: id, why: why || 'worn out' };
    if (p.owner === 'landlord') p.broken.fixDay = dayOf(t) + 2;
    possHistory(p, t, 'broke', { ev: id, condition: p.condition });
    if (p.id === 'fridge') {             // everything in it starts warming up
      for (const it of S.inv.items) if (it.storage === 'fridge' || it.storage === 'freezer') {
        const left = Math.max(0, it.spoilT - t);
        const f = it.storage === 'freezer' ? 4 : Math.pow(2, (roomC(t) - cfg.fridgeC) / 10);
        it.spoilT = r2(t + (it.storage === 'freezer' ? Math.min(left, 36) : left / f));
        it.warmedBy = id;
      }
    }
    void w;
  }
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  const working = (id) => { const p = poss(id); return !!p && !p.broken; };

  // ------------------------------------------------------------------ places (shops) and prices
  function loadExtraPlaces() {
    if (extraPlaces) return extraPlaces;
    extraPlaces = [];
    try {
      const f = path.join(HERE, '..', 'data', 'places-extra.json');
      if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); extraPlaces = Array.isArray(j) ? j : j.places || []; }
    } catch { extraPlaces = []; }
    return extraPlaces;
  }
  const kindOfName = (name, kind) => {
    const n = String(name || '').toLowerCase();
    if (kind && SHOP_KIND_MARKUP[kind] !== undefined) return kind;
    if (kind && ['workshop', 'homecentre', 'electronics', 'library', 'post', 'records', 'clothing', 'bank', 'cityHall'].includes(kind)) return kind;
    if (kind === 'pharmacy') return 'drugstore';
    if (/florist|hana/.test(n)) return 'florist';
    if (/sakana|fish|魚/.test(n)) return 'fish';
    if (/pan-ya|bakery|bread/.test(n)) return 'bakery';
    if (/konbini|lawson|familymart|family mart|7-eleven|seven-eleven/.test(n)) return 'konbini';
    if (/super|market|mart/.test(n)) return 'supermarket';
    if (/drug|pharm/.test(n)) return 'drugstore';
    if (/petrol|gas station|fuel|eneos/.test(n)) return 'petrol';
    if (/kazuo|workshop|garage|motor/.test(n)) return 'workshop';
    if (/library/.test(n)) return 'library';
    if (/post office/.test(n)) return 'post';
    return null;
  };
  // a shop record: { id, name, kind (primary), kinds[], x, z, hours (array [o,c,closed] or {default,sat,sun,holiday}),
  //                  closedDays, closedDates, closedOnHolidays }
  let shopCache = null, shopCacheKey = null, lastMindPlaces = null;
  function shops(ctx) {
    const e = econ();
    let list = null;
    try { list = e?.shops?.() || e?.places?.() || null; } catch { list = null; }
    if (ctx?.mind?.places) lastMindPlaces = ctx.mind.places;
    const mindPlaces = lastMindPlaces;
    const key = `${Array.isArray(list) ? list.length : 0}|${mindPlaces ? Object.keys(mindPlaces).length : 0}`;
    if (shopCache && shopCacheKey === key && !Array.isArray(list)) return shopCache;
    const out = [];
    const push = (p) => {
      if (!p?.name) return;
      const kinds = [];
      for (const k of [...(p.sells || []), p.shopKind, p.kind]) { const kk = kindOfName(p.name, k); if (kk && !kinds.includes(kk)) kinds.push(kk); }
      const kn = kindOfName(p.name, null);
      if (kn && !kinds.includes(kn)) kinds.push(kn);
      if (!kinds.length) return;
      if (out.some((o) => o.name === p.name)) return;
      out.push({ id: p.id || `shop:${p.name}`, name: p.name, kind: kinds[0], kinds, x: p.x ?? p.pos?.x ?? null, z: p.z ?? p.pos?.z ?? null,
        hours: p.hours || null, closedDays: p.closedDays || null, closedDates: p.closedDates || null, closedOnHolidays: !!p.closedOnHolidays,
        bills: !!(p.services?.billPay), owner: p.owner || null });
    };
    if (Array.isArray(list)) list.forEach(push);
    for (const p of loadExtraPlaces()) push(p);
    for (const p of deps.town?.places || []) if (p.kind === 'shop') push(p);
    // shops he knows from his own life (the mind's places: 'shop:Sakana-ya Umi', 'eat:Pan-ya Mugi'), no map position known
    // (only ones that stand in this town: a name remembered from elsewhere — Sakana-ya Umi, Pan-ya Mugi — has no door)
    if (mindPlaces) {
      const real = new Set([...(deps.town?.places || []).map((p) => p.name), ...loadExtraPlaces().map((p) => p.name)].filter(Boolean));
      for (const [id] of Object.entries(mindPlaces)) {
        const name = id.replace(/^(shop|eat):/, '');
        if (!real.has(name)) continue;
        if (/^shop:/.test(id) || /pan-ya/i.test(name)) push({ id, name, kind: kindOfName(name, null) });
      }
    }
    shopCache = out; shopCacheKey = key;
    return out;
  }
  const shopHas = (sh, kind) => sh.kinds.includes(kind);
  const shopSells = (sh, sku) => sh.kinds.some((k) => sells(k, sku));
  function isOpen(shop, t) {
    const e = econ();
    try { const v = e?.isOpen?.(shop.id, t); if (typeof v === 'boolean') return v; } catch { /* fallback */ }
    const h = hourOf(t), d = dateAt(t);
    const dd = calendar?.day ? calendar.day(dayOf(t)) : { isHoliday: false, dow: d.dow };
    const mmdd = d.date.slice(5);
    if ((shop.closedDates || []).includes(mmdd)) return false;
    if ((shop.closedDays || []).includes(d.dow)) return false;
    if (shop.closedOnHolidays && dd.isHoliday) return false;
    const hrs = shop.hours;
    if (hrs && !Array.isArray(hrs)) {
      const ranges = (dd.isHoliday && hrs.holiday) || (d.dow === 0 && hrs.sun) || (d.dow === 6 && hrs.sat) || hrs.default || [];
      return ranges.some(([a, b]) => h >= a && h < b);
    }
    const [o, c, closed] = hrs || cfg.SHOP_HOURS[shop.kind] || [9, 19, []];
    if ((closed || []).includes(d.dow)) return false;
    if (shop.kind !== 'konbini' && !shop.closedDates && d.month === 1 && d.dom <= 2) return false;
    return h >= o && h < c;
  }
  const ECON_KEY = { petrol: 'petrol_l', kerosene: 'kerosene_18l' };
  function priceOf(sku, shop, t) {
    const e = econ();
    const c = CATALOGUE[sku];
    const kind = shop ? (shop.kinds.find((k) => c && sells(k, sku)) || shop.kind) : null;
    // the economy prices shelf goods from the base this catalogue passes (index × season × place level)
    const item = c ? { sku, name: c.name, base: c.price, tags: c.tags || [], unit: c.packLabel, placeKind: kind } : cfg.WEAR[sku] ? { sku, name: sku, base: cfg.WEAR[sku].replace, cat: 'general', placeKind: kind } : { sku, placeKind: kind };
    // the economy prices a GOODS id ('petrol_l') or a catalogue item object ({ sku, base, tags }); a bare sku it does not know
    try { const v = e?.price?.(ECON_KEY[sku] || (c || cfg.WEAR[sku] ? item : sku), shop?.id || null, t); if (Number.isFinite(v) && v > 0) return v; if (v === null) return null; } catch { /* fallback */ }
    if (sku === 'petrol') return cfg.SCOOTER.prices.petrolL;
    if (!c) return cfg.WEAR[sku]?.replace ?? null;
    const m = SHOP_KIND_MARKUP[kind] ?? 1;
    const seasonal = c.season ? 0.9 : 1;
    return Math.round(c.price * m * seasonal);
  }
  /** Pay through the economy. Returns { ok, id? }. Without an economy: recorded here, ok. */
  function pay(amount, what, place, t, causes, items) {
    amount = Math.round(amount);
    if (amount <= 0) return { ok: true };
    const e = econ();
    if (e?.pay) {
      let r;
      try { r = e.pay.length >= 2 ? e.pay(amount, { what, place, items, causes, t, by: 'home', cat: 'household' }) : e.pay({ amount, what, place, items, causes, t, by: 'home' }); } catch (err) { r = { ok: false, reason: String(err?.message || err) }; }
      if (r === null) return { ok: true };
      if (r === undefined || r === true) return { ok: true };
      if (r === false) return { ok: false };
      return { ok: r.ok !== false, id: r.id || null, reason: r.reason };
    }
    S.spentNoEcon += amount;
    const id = emit('homeSpend', t, { place, text: `paid ¥${amount} for ${what}`, causes, effects: { amount, what, items } });
    return { ok: true, id };
  }

  // ------------------------------------------------------------------ the shopping list (from belief)
  function cookRate(t, days = 14) { return S.cook.log.filter((c) => c.t > t - days * 24).length / days; }
  /** Home dinners per day lately (cooked after 16:00); 0.3 before there is any record. */
  function dinnerRate(t, days = 14) {
    const n = S.cook.log.filter((c) => c.t > t - days * 24 && hourOf(c.t) >= 16).length;
    return S.cook.log.length < 3 ? 0.3 : n / days;
  }
  function regulars(t) {
    const set = new Set();
    for (const [sku, c] of Object.entries(CATALOGUE)) if (c.staple) set.add(sku);
    for (const [sku, u] of Object.entries(S.usage)) if (CATALOGUE[sku] && u.filter((x) => x > t - 21 * 24).length >= 2) set.add(sku);
    if (S.likesTobacco) { set.add('tobacco'); set.add('rollingPapers'); }
    if (S.poss.some((p) => p.kind === 'kerosene-heater')) set.add('kerosene');
    return [...set].filter((s) => !CATALOGUE[s].needs || S.poss.some((p) => p.kind === CATALOGUE[s].needs));
  }
  /** A week's home menu he has in mind: as many dinners as he has been cooking (at least 2), seasonal. */
  function menu(t) {
    const d = dateAt(t);
    const n = clamp(Math.round(cookRate(t) * 7), 2, 5);
    const week = Math.floor(dayOf(t) / 7);
    const cands = Object.entries(RECIPES).filter(([, r]) => seasonOk(r, t) && r.meal.includes('dinner')).map(([id]) => id);
    const weighted = cands.map((id) => [id, 1 + (S.cook.practice[id] || 0)]);
    const picks = [];
    for (let i = 0; i < n && weighted.length; i++) {
      const id = rng.weighted(weighted.filter(([x]) => !picks.includes(x)), 'home', 'menu', week, i, d.month);
      if (id) picks.push(id);
    }
    return picks;
  }
  function seasonOk(r, t) {
    if (!r.months) return true;
    return r.months.includes(dateAt(t).month) || (r.tempMax != null && monthMean(t) <= r.tempMax);
  }
  function buildList(t) {
    const want = new Map();
    const inBag = new Set(S.bag.map((b) => b.sku));
    const add = (sku, why) => { if (!CATALOGUE[sku] || want.has(sku) || inBag.has(sku)) return; want.set(sku, { sku, packs: 1, why }); };
    for (const sku of regulars(t)) {
      const c = CATALOGUE[sku];
      const b = believe(sku, t);
      if (b <= (c.lowAt ?? 0)) add(sku, b <= 1e-6 ? 'out (I think)' : 'running low (I think)');
    }
    const m = dateAt(t).month;
    for (const rid of menu(t)) {
      for (const ing of RECIPES[rid].ing) {
        if (ing.opt) continue;
        const have = ing.any.some((s) => believe(s, t) >= ing.qty);
        if (have) continue;
        const sku = ing.any.find((s) => inSeason(s, m)) || ing.any[0];
        add(sku, `for ${RECIPES[rid].name}`);
      }
    }
    if (inSeason('mandarin', m) && believe('mandarin', t) <= 0) add('mandarin', 'in season');
    const prev = new Map((S.list || []).map((x) => [x.sku, x]));
    S.list = [...want.values()].map((x) => ({ ...x, addedT: prev.get(x.sku)?.addedT ?? r2(t) }));
    return S.list;
  }

  // ------------------------------------------------------------------ laundry
  function dryHours(t, ctx, hangAt) {
    const L = cfg.LAUNDRY;
    const w = weatherOf(ctx, t);
    let h;
    if (hangAt === 'indoors') h = (S.util.heatOnNow ? L.dryH.indoorHeated : L.dryH.indoor);
    else h = isRain(w) ? L.dryH.indoor * 2 : (L.dryH[w] || L.dryH.cloudy);
    if (dateAt(t).periods.includes('tsuyu')) h *= L.tsuyuMul;
    if (monthMean(t) < 10) h *= 1.25;
    return h;
  }
  function wearOutfit(t) {
    const L = S.laundry;
    if (L.clean > 0) { L.clean -= 1; L.dirty += 1; wear('clothes', 1, t); }
    else { L.rewore += 1; S.cues.push({ t: r2(t), text: 'no clean clothes left; I wore yesterday\'s shirt again', until: t + 16 }); }
    L.towelAcc = r2((L.towelAcc || 0) + 0.5);
    if (L.towelAcc >= 1 && L.towelsClean > 0) { L.towelAcc -= 1; L.towelsClean -= 1; L.towelsDirty += 1; }
  }

  // ------------------------------------------------------------------ rubbish
  function rubbishPlan(dist) { return cfg.RUBBISH[dist] || cfg.RUBBISH.default; }
  function collectionKinds(t) {
    const d = dateAt(t);
    const md = `${String(d.month).padStart(2, '0')}-${String(d.dom).padStart(2, '0')}`;
    if (cfg.RUBBISH.noCollection.includes(md)) return [];
    const plan = rubbishPlan(S.district);
    const out = [];
    if (plan.burnable.includes(d.dow)) out.push('burnable');
    if (plan.plastic.includes(d.dow)) out.push('plastic');
    if (d.dow === plan.cans.dow && plan.cans.nth.includes(Math.ceil(d.dom / 7))) out.push('cans');
    return out;
  }
  function rubbishCalendar(t, days = 14) {
    const out = [];
    for (let i = 0; i < days; i++) { const tt = (dayOf(t) - 1 + i) * 24 + 12; const k = collectionKinds(tt); if (k.length) out.push({ day: dayOf(tt), date: dateAt(tt).date, dow: dateAt(tt).dow, kinds: k }); }
    return out;
  }
  const binLoad = (k) => (k === 'burnable' ? S.rubbish.burnable : k === 'plastic' ? S.rubbish.plastic : S.rubbish.cans + S.rubbish.bottles);

  // ------------------------------------------------------------------ utilities
  function utilAdd(k, v) { S.util.day[k] = r3((S.util.day[k] || 0) + v); }
  function closeUtilDay(t, day) {
    const U = cfg.UTIL, d = dateAt((day - 1) * 24 + 12);
    utilAdd('kWh', U.baseKWhDay);
    utilAdd('water', U.baseWaterDay);
    if (S.util.day.homeH > 0.5) {        // he showered at home that day
      utilAdd('gas', monthMean((day - 1) * 24) < 12 ? U.showerGasWinter : U.showerGas);
      utilAdd('water', U.showerWater);
    }
    const month = `${d.year}-${String(d.month).padStart(2, '0')}`;
    const m = S.util.months.find((x) => x.month === month) || (S.util.months.push({ month, kWh: 0, gasM3: 0, waterM3: 0, keroseneL: 0, heatH: 0, coolH: 0, days: 0 }), S.util.months[S.util.months.length - 1]);
    m.kWh = r2(m.kWh + S.util.day.kWh); m.gasM3 = r3(m.gasM3 + (S.util.day.gas || 0)); m.waterM3 = r3(m.waterM3 + (S.util.day.water || 0));
    m.keroseneL = r2(m.keroseneL + (S.util.day.kero || 0)); m.heatH = r2(m.heatH + (S.util.day.heatH || 0)); m.coolH = r2(m.coolH + (S.util.day.coolH || 0)); m.days += 1;
    if (S.util.months.length > cfg.caps.months) S.util.months.splice(0, S.util.months.length - cfg.caps.months);
    const e = econ();
    try {
      e?.recordUsage?.({ day, month, kWh: r3(S.util.day.kWh), gasM3: r3(S.util.day.gas || 0), waterM3: r3(S.util.day.water || 0), keroseneL: r3(S.util.day.kero || 0),
        causes: [{ cond: 'heatingHours', value: r2(S.util.day.heatH || 0) }, { cond: 'coolingHours', value: r2(S.util.day.coolH || 0) }, { cond: 'homeHours', value: r2(S.util.day.homeH || 0) }] });
    } catch { /* the economy's problem */ }
    S.util.day = { kWh: 0, gas: 0, water: 0, kero: 0, heatH: 0, coolH: 0, homeH: 0 };
  }

  // ------------------------------------------------------------------ the scooter
  const scooterOwned = () => !!poss('scooter') && !!S.scooter;
  function scooterUsable() {
    if (!scooterOwned()) return false;
    const sc = S.scooter;
    return !sc.broken && sc.fuelL > 0.02 && sc.at !== 'workshop';
  }
  function scooterRisk(ctx) {
    if (!scooterOwned()) return null;
    const t = ctx?.t ?? S.lastT;
    const h = hazard(S.scooter, cfg, t, isRain(weatherOf(ctx, t)));
    const perRide = 1 - Math.exp(-h.perKm * 1.0);
    return {
      perKm: Math.round(h.perKm * 1e6) / 1e6, perRide1km: Math.round(perRide * 1e6) / 1e6,
      level: h.perKm > 0.004 ? 'high' : h.perKm > 0.0012 ? 'moderate' : 'low',
      factors: { oilOverdue: h.oil, tyreMin: h.tyreMin, brakes: r2(S.scooter.brakes), battery: r2(batteryHealth(S.scooter, t, tempAt(t, ctx))), ageY: h.ageY, fuelL: S.scooter.fuelL, rain: isRain(weatherOf(ctx, t)) },
      usable: scooterUsable(),
    };
  }
  function onRide(ev, ctx) {
    if (!scooterOwned()) return;
    const sc = S.scooter, C = cfg.SCOOTER;
    const t = ev.t ?? ctx?.t ?? S.lastT;
    // the body's leg km (lived metres); without it an estimate from the minutes, capped: since travel is physical a
    // ride's door-to-door minutes are game minutes of a slow-motion town (52 min home → Ramen Hoshi ≈ 0.3 km), and the
    // old fast-clock rate made a 171-min ride 67 km (a tank a day, the odometer and the wear running away)
    const km = Number.isFinite(ev.km) ? ev.km : Math.max(0.15, Math.min(C.maxRideKm, ((ev.minutes || 3) - C.parkMin) * C.kmPerMin));
    const rain = isRain(weatherOf(ctx, t));
    if (sc.broken) return;   // the body should not have ridden; nothing to add
    const res = ride(sc, cfg, rng, t, km, { rain, tempC: tempAt(t, ctx) });
    const p = poss('scooter');
    S.lastRide = { t: r2(t), to: ev.to || null, km: r3(km) };
    p.condition = r3(Math.min(sc.tyreF, sc.tyreR, sc.brakes, 1 - Math.min(1, oilOverdue(sc, cfg, t) / 3)));
    sc.at = ev.to || 'out';
    if (/home/i.test(String(ev.to || ''))) sc.at = 'home';
    sc.parkedT = r2(t);
    sc.atPos = ev.toPos && Number.isFinite(ev.toPos.x) ? { x: r2(ev.toPos.x), z: r2(ev.toPos.z) } : null;   // where it stands (a bench, a building: not always a named place)
    for (const n of res.notices) noticeScooter(n, t);
    if (res.batteryWeak) {
      const text = 'The scooter\'s starter only clicked; he kick-started it.';
      const id = emit('scooterBatteryWeak', t, { place: ev.to, text, line: `[home] ${text}`, causes: [ev.id, { cond: 'batteryAgeY', value: r2((t - sc.batteryT) / 24 / 365) }, { cond: 'batteryHealth', value: res.batteryWeak.health }] });
      possHistory(p, t, 'battery weak (kick-start)', { ev: id });
      noticeScooter('the battery is weak; it needs the kick-starter', t);
    }
    if (res.fuelOut) {
      sc.broken = { what: 'fuel', since: r2(t), at: sc.at };
      const text = 'The scooter ran out of petrol.';
      sc.broken.ev = emit('scooterOutOfFuel', t, { place: ev.to, text, line: `[home] ${text}`, causes: [ev.id, { cond: 'fuelL', value: 0 }, ...(S.lastRefuelEv ? [S.lastRefuelEv] : [])] });
      possHistory(p, t, 'ran out of petrol', { ev: sc.broken.ev });
      return;
    }
    if (res.breakdown) {
      const what = res.breakdown.what;
      const text = what === 'puncture' ? `The scooter got a flat tyre at ${ev.to || 'the roadside'}.` : what === 'brakes' ? 'The scooter\'s rear brake gave out; he walked it.' : `The scooter's engine cut out and would not restart at ${ev.to || 'the roadside'}.`;
      const id = emit('scooterBreakdown', t, { place: ev.to, text, line: `[home] ${text}`, causes: [ev.id, ...res.breakdown.causes], effects: { what, p: res.breakdown.p } });
      sc.broken = { what, since: r2(t), at: sc.at, ev: id };
      possHistory(p, t, `breakdown: ${what}`, { ev: id, odoKm: r2(sc.odoKm) });
    }
  }
  function noticeScooter(text, t) {
    S.scooter.noticed = S.scooter.noticed || {};
    if (!S.scooter.noticed[text]) S.scooter.noticed[text] = r2(t);
  }

  // ------------------------------------------------------------------ bills (scooter tax and insurance)
  function addBill(t, what, amount, dueDays, causes) {
    const id = `bill${dayOf(t)}-${what.replace(/\W+/g, '').slice(0, 12)}`;
    if (S.bills.some((b) => b.id === id)) return;
    const ev = emit('billArrived', t, { place: 'home', text: `a bill: ${what} ¥${amount}`, line: `[home] A bill came: ${what}, ¥${amount.toLocaleString('en-US')}.`, causes, effects: { amount } });
    const b = { id, what, amount, issuedDay: dayOf(t), dueDay: dayOf(t) + dueDays, paid: false, ev };
    const e = econ();
    if (e?.bill) { try { e.bill({ id, what, amount, dueDay: b.dueDay, causes: [ev] }); b.handedToEconomy = true; } catch { /* keep it here */ } }
    S.bills.push(b);
    if (S.bills.length > 20) S.bills = S.bills.filter((x) => !x.paid || x.issuedDay > dayOf(t) - 400).slice(-20);
  }
  function scooterFees(day) {
    if (!scooterOwned() || econ()) return;   // with an economy module: its own scooter tax / insurance bills (no double charge)
    const p = poss('scooter');
    const pd = dayOf(p.acquiredT);
    if (day > pd && (day - pd) % 365 === 0) addBill((day - 1) * 24 + 9, 'scooter compulsory insurance (自賠責), one year', cfg.SCOOTER.insuranceYen, 30, [{ cond: 'insuranceAnniversary', day: pd }]);
    const d = dateAt((day - 1) * 24 + 9);
    if (d.month === 5 && d.dom === 1) addBill((day - 1) * 24 + 9, `light vehicle tax ${d.year} (軽自動車税, 50cc)`, cfg.SCOOTER.taxYen, 30, [{ cond: 'ownerOnApril1', year: d.year }]);
  }

  function scooterFeeDates(t) {
    const p = poss('scooter'); if (!p) return null;
    const pd = dayOf(p.acquiredT), d = dayOf(t);
    const ins = pd + Math.ceil((d - pd) / 365) * 365;
    let y = dateAt(t).year; if (dateAt(t).month >= 5) y += 1;
    return { insurance: { day: ins, date: dateAt((ins - 1) * 24).date, yen: cfg.SCOOTER.insuranceYen }, tax: { date: `${y}-05-01`, yen: cfg.SCOOTER.taxYen, note: 'assessed to the owner on April 1, billed in May' } };
  }

  // ------------------------------------------------------------------ the day rolls over (04:00)
  function newDay(day) {
    const t = (day - 1) * 24 + cfg.dayStartH;
    closeUtilDay(t, day - 1);
    wearOutfit(t);
    // toiletries
    for (const [sku, per] of Object.entries(cfg.CONSUME)) {
      const before = truthQty(sku);
      if (before <= 1e-6) continue;
      takeSilent(sku, per);
      if (truthQty(sku) <= 1e-6) {
        const text = `Out of ${CATALOGUE[sku].name}.`;
        emit('ranOut', t, { place: 'home', text, line: `[home] ${text}`, causes: [{ cond: 'dailyUse', sku, per }] });
      }
      setBelief(sku, truthQty(sku), t);
    }
    if (S.likesTobacco) {                 // a modest habit (identity: hand-rolled cigarettes); smoking events come from options
      // nothing automatic: smoking is an option he chooses
    }
    S.chores.dirt = r3(clamp(S.chores.dirt + cfg.CHORES.dirtPerDay, 0, 1));
    // possessions age
    for (const p of S.poss) {
      if (p.gone) continue;   // given back or away: its history stays, it no longer ages here
      const w = cfg.WEAR[p.wearKind] || {};
      if (p.broken) { if (p.owner === 'landlord' && p.broken.fixDay && day >= p.broken.fixDay) { possHistory(p, t, 'repaired by the letting agency'); p.broken = null; p.condition = Math.max(p.condition, 0.5); } continue; }
      if (w.perDay) { p.condition = r3(Math.max(0, p.condition - w.perDay)); checkFail(p, t, 'age'); }
    }
    // he forgets what is at the back of the fridge
    for (const sku of Object.keys(S.belief)) {
      const st = storageOfSku(sku);
      if (st !== 'fridge' && st !== 'freezer') continue;
      if (CATALOGUE[sku]?.staple) continue;
      const lim = cfg.forgetDays[0] + (cfg.forgetDays[1] - cfg.forgetDays[0]) * rng.u('home', 'forget', sku);
      if (t - S.belief[sku].seenT > lim * 24) { S.forgot.push({ t: r2(t), sku }); if (S.forgot.length > 30) S.forgot.shift(); delete S.belief[sku]; }
    }
    // rubbish not put out yesterday
    for (const k of collectionKinds(t - 24)) if (!S.rubbish.outDay?.[k] || S.rubbish.outDay[k] !== day - 1) { if (binLoad(k) > 0.2) S.rubbish.missed[k] = (S.rubbish.missed[k] || 0) + 1; }
    // a wet load left in the machine goes sour
    const L = S.laundry;
    const sourH = monthMean(t) < 12 ? cfg.LAUNDRY.sourAfterH.cold : monthMean(t) < 24 ? cfg.LAUNDRY.sourAfterH.mild : cfg.LAUNDRY.sourAfterH.warm;
    if (L.state === 'wet' && t - L.wetSince > sourH) {
      const text = 'The washing left in the machine smelled sour; it needs washing again.';
      emit('laundrySour', t, { place: 'home', text, line: `[home] ${text}`, causes: [L.washEv, { cond: 'wetHours', value: r2(t - L.wetSince) }] });
      L.dirty += L.load.o; L.towelsDirty += L.load.tw; L.state = 'idle'; L.load = { o: 0, tw: 0 };
    }
    scooterFees(day);
    if (S.scooter?.broken?.readyDay && day >= S.scooter.broken.readyDay) S.scooter.broken.ready = true;
    buildList(t);
    S.dayDone = day;
  }
  function takeSilent(sku, qty) {
    let need = qty;
    for (const it of itemsOf(sku)) { const q = Math.min(need, it.qty); it.qty = r3(it.qty - q); need -= q; if (need <= 1e-6) break; }
    removeEmpty();
  }

  // ------------------------------------------------------------------ unpacking
  function unpack(t, ctx) {
    if (!S.bag.length) return;
    const lines = [];
    const dr = dinnerRate(t);
    for (const b of S.bag) {
      const c = CATALOGUE[b.sku];
      const hrsOut = t - b.t;
      for (let k = 0; k < b.packs; k++) {
        const parts = [];
        if (c.freezeDays) {
          // he keeps in the fridge what he will cook before the date and freezes the rest (habit: he eats out a lot)
          const inFridge = itemsOf(b.sku).filter((i) => i.storage === 'fridge').reduce((a, i) => a + i.qty, 0);
          const keep = clamp(Math.round(dr * (c.label[0] || 2) * 1.2) - inFridge, 0, c.pack);
          if (keep > 0) parts.push(['fridge', keep]);
          if (c.pack - keep > 0) parts.push(['freezer', c.pack - keep]);
        } else parts.push([c.storage, c.pack]);
        for (const [storage, q] of parts) {
          const it = newItem(b.sku, q, t, { storage, from: b.place, ev: b.ev, yen: b.yen, boughtT: b.t });
          if (hrsOut > 1.5 && tempAt(t, ctx) > 22 && (c.tags || []).some((x) => ['fish', 'meat', 'soy', 'dairy'].includes(x)) && storage !== 'freezer') it.spoilT = r2(it.spoilT - hrsOut * 6);
        }
      }
      adjustBelief(b.sku, c.pack * b.packs, t);
      if (S.belief[b.sku]) S.belief[b.sku].seenT = r2(t);
      lines.push(`${b.packs > 1 ? b.packs + '× ' : ''}${c.name}`);
    }
    S.bag = [];
    S.list = S.list.filter((x) => believe(x.sku, t) <= (CATALOGUE[x.sku].lowAt ?? 0));
    emit('unpacked', t, { place: 'home', text: `put away ${lines.join(', ')}`, causes: S.lastTripEv ? [S.lastTripEv] : [] });
  }

  // ------------------------------------------------------------------ cooking
  function effSkill(rid) { return clamp(0.6 * S.cook.skill + 0.4 * (1 - Math.exp(-(S.cook.practice[rid] || 0) / cfg.cook.practiceScale)), 0, 1); }
  function canCookBelief(rid, t) {
    const r = RECIPES[rid];
    if (!r || !seasonOk(r, t)) return false;
    if (S.chores.dishes >= cfg.cook.maxDishes) return false;
    if (!working('gas-stove') && !['onigiri', 'salad', 'toast', 'ochazuke'].includes(rid)) return false;
    return r.ing.every((ing) => ing.opt || ing.any.some((s) => believe(s, t) >= ing.qty - 1e-6));
  }
  /** The ingredient of a recipe he believes is closest to its printed date (or, undated, longest in the fridge). */
  function useSoon(rid, t) {
    let best = null;
    for (const ing of RECIPES[rid].ing) for (const s of ing.any) {
      const b = S.belief[s]; const c = CATALOGUE[s];
      if (!b || !c || b.qty < ing.qty - 1e-6) continue;
      let hrs = null, label = null;
      if (b.labelT != null && c.label[1] !== 'none' && (c.spoil || 99) < 30) { hrs = b.labelT - t; label = hrs < 0 ? 'it is past its date' : hrs < 24 ? 'its date today' : 'its date tomorrow'; }
      else if (c.label[1] === 'none' && c.spoil < 20) { const held = S.inv.items.filter((i) => i.sku === s).reduce((m, i) => Math.max(m, t - i.boughtT), 0); hrs = c.spoil * 24 * 0.6 - held; label = 'it goes soft'; }
      if (hrs == null || hrs > 48) continue;
      const u = clamp(1 - hrs / 48, 0, 1);
      if (!best || u > best.u) best = { name: c.name, label, u: r2(u) };
    }
    return best;
  }
  function beginCook(rid, t, ctx) {
    const r = RECIPES[rid];
    const causes = [{ cond: 'option', id: `cook:${rid}` }];
    look(['fridge', 'freezer', 'pantry'], t, 'cook', causes);   // he opens the fridge and the cupboard
    // having looked, does he really have what the dish needs?
    const missing = r.ing.find((ing) => !ing.opt && !ing.any.some((s) => truthQty(s) + 1e-6 >= ing.qty));
    if (missing) {
      const text = `Went to cook ${r.name} but there was no ${CATALOGUE[missing.any[0]].name}.`;
      const ev = emit('cookFailed', t, { place: 'home', text, line: `[home] ${text}`, causes: [...causes, { cond: 'missing', sku: missing.any[0] }] });
      buildList(t);
      return { failed: true, ev, minutes: 3 };
    }
    const used = [];
    let thaw = false;
    for (const ing of r.ing) {
      for (const s of ing.any) {
        if (truthQty(s) + 1e-6 < ing.qty) continue;
        const res = take(s, ing.qty, t, ctx, causes);   // opening a pack may still reveal it has gone off
        used.push(...res.got);
        if (res.got.some((g) => g.frozen)) thaw = true;
        if (res.short <= 1e-6) break;
      }
    }
    const s = effSkill(rid);
    const riceCooker = r.ing.some((i) => i.any.includes('rice')) && used.some((u) => u.sku === 'rice');
    let minutes = r.minutes * (1.25 - 0.45 * s) + (thaw ? 10 : 0);
    if (riceCooker && !working('rice-cooker')) minutes += 10;
    return { used, minutes: Math.round(minutes), skill: s, riceCooker, thaw };
  }
  function endCook(rid, pend, t, ctx) {
    const r = RECIPES[rid];
    const used = pend.used;
    const tot = { kcal: 0, protein: 0, salt: 0, veg: 0, alcohol: 0 };
    for (const u of used) { const n = nutOf(u.sku, u.qty, u); for (const k of Object.keys(tot)) tot[k] += n[k]; }
    // rice is per serving already for the eaten portion; the leftover portions carry the rest
    const serv = r.servings;
    const riceUsed = used.filter((u) => u.sku === 'rice').reduce((a, u) => a + nutOf('rice', u.qty).kcal, 0);
    const perServ = {};
    for (const k of Object.keys(tot)) perServ[k] = serv > 1 ? (k === 'kcal' ? (tot.kcal - riceUsed) / serv : tot[k] / serv) : tot[k];
    const eaten = { ...perServ };
    if (serv > 1) eaten.kcal += riceUsed;
    const q = clamp(0.35 + 0.55 * pend.skill + rng.normal(0, 0.08, 'home', 'cookq', rid, Math.round(t * 60)) - (tired(ctx) ? 0.1 : 0), 0, 1);
    S.cook.practice[rid] = (S.cook.practice[rid] || 0) + 1;
    S.cook.skill = r3(S.cook.skill + cfg.cook.gain * (1 - S.cook.skill));
    S.cook.log.push({ t: r2(t), recipe: rid, q: r2(q) });
    if (S.cook.log.length > cfg.caps.cooks) S.cook.log.splice(0, S.cook.log.length - cfg.caps.cooks);
    S.chores.dishes += r.dishes;
    S.chores.dirt = r3(clamp(S.chores.dirt + cfg.CHORES.dirtPerCook, 0, 1));
    S.rubbish.burnable = r2(S.rubbish.burnable + cfg.RUBBISH.perCookL);
    utilAdd('gas', cfg.UTIL.cookGas);
    if (pend.riceCooker && working('rice-cooker')) { utilAdd('kWh', cfg.UTIL.riceCookerKWh); wear('rice-cooker', 1, t); }
    wear('gas-stove', 1, t); wear('cookware', 1, t);
    const cookedEv = emit('cooked', t, {
      place: 'home', text: `cooked ${r.name}`, line: `· ${ME} cooks ${r.name} at home (${pend.minutes} min)`,
      causes: [{ cond: 'option', id: `cook:${rid}` }, ...used.filter((u) => u.ev).map((u) => u.ev).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4)],
      effects: { recipe: rid, quality: r2(q), skill: r2(pend.skill), servings: serv },
    });
    if (serv > 1) {
      const nut = { kcal: r2(perServ.kcal), protein: r2(perServ.protein), salt: r2(perServ.salt), veg: r2(perServ.veg), alcohol: 0 };
      const it = newItem(leftoverSku(rid), serv - 1, t, { leftover: true, name: r.name, nut, ev: cookedEv });
      it.opened = true;
      adjustBelief(it.sku, serv - 1, t);
    }
    const items = used.map((u) => ({ sku: u.sku, qty: r3(u.qty), unit: (CATALOGUE[u.sku] || LEFTOVER).unit }));
    const ateEv = emitAte(t, rid, r.name, items, eaten, q, [cookedEv]);
    spoiledEaten(used, t, ateEv);
    return ateEv;
  }
  /** The 'ate' event: body fields live in effects (events.emit stores only its own keys). */
  function emitAte(t, rid, name, items, n, quality, causes, extra = {}) {
    const eff = { where: 'home', recipe: rid, name, items, kcal: Math.round(n.kcal), salt: r2(n.salt), veg: Math.round(n.veg), protein: r2(n.protein), alcohol: r2(n.alcohol || 0), quality: quality == null ? null : r2(quality), ...extra };
    const id = events.emit({ type: 'ate', t, actors: ['takeshi'], place: 'home', causes, effects: eff, perceived: true, text: `ate ${name} at home (${eff.kcal} kcal)` });
    S.meals.push({ t: r2(t), recipe: rid, kcal: eff.kcal, salt: eff.salt, veg: eff.veg });
    if (S.meals.length > 40) S.meals.shift();
    return id;
  }
  function spoiledEaten(used, t, ateEv) {
    for (const u of used) {
      if (!u.spoiled) continue;
      const c = CATALOGUE[u.sku] || LEFTOVER;
      const text = `The ${u.name} tasted a little off.`;
      emit('ateSpoiled', t, {
        place: 'home', text, line: `[home] ${text}`,
        causes: [ateEv, { cond: 'spoiled', sku: u.sku, spoilT: u.spoilT, daysPast: r2((t - u.spoilT) / 24) }, ...(u.ev ? [u.ev] : [])],
        effects: { sku: u.sku, name: u.name, qty: r3(u.qty), daysPast: r2((t - u.spoilT) / 24), severity: r2(u.sev), risk: c.risk, noticed: c.sign === 'taste' },
      });
      S.ateSpoiled.push({ t: r2(t), sku: u.sku, sev: r2(u.sev), risk: c.risk });
      if (S.ateSpoiled.length > 30) S.ateSpoiled.shift();
    }
  }

  // ------------------------------------------------------------------ books
  function currentBook() { return S.poss.find((p) => p.kind === 'book' && p.status === 'reading') || null; }
  function readPages(minutes, t, ctx, place = 'home', causes = []) {
    const b = currentBook();
    if (!b || minutes <= 0) return 0;
    const R = cfg.read;
    const speed = R.pagesPerMin * (tired(ctx) ? R.tiredMul : 1) * (place === 'home' ? 1 : R.outMul);
    const pages = Math.max(1, Math.round(minutes * speed));
    const before = b.page || 0;
    b.page = Math.min(b.pages, before + pages);
    b.uses += 1;
    S.readLog.push({ t: r2(t), id: b.id, pages: b.page - before, place });
    if (S.readLog.length > 40) S.readLog.shift();
    if (b.page >= b.pages) {
      b.status = 'finished'; b.finishedT = r2(t);
      const title = b.title ? `${b.title}` : 'the Murakami he had been reading';
      const ev = emit('bookFinished', t, { place, text: `finished ${title}`, line: `· ${ME} finishes ${title} (page ${b.pages} of ${b.pages})`, causes, effects: { id: b.id, pages: b.pages } });
      possHistory(b, t, 'finished', { ev });
    }
    return b.page - before;
  }

  // ------------------------------------------------------------------ options
  const OPT = (id, kind, label, minutes, extra = {}) => ({ id, kind, label, minutes: Math.max(1, Math.round(minutes)), ...extra });
  function homeOptions(ctx) {
    const t = ctx.t, h = hourOf(t);
    const out = [];
    for (const rid of Object.keys(RECIPES)) {
      if (!canCookBelief(rid, t)) continue;
      const soon = useSoon(rid, t);
      out.push(OPT(`cook:${rid}`, 'cook', `Cook ${RECIPES[rid].name}${soon ? ` (uses up the ${soon.name} before ${soon.label})` : ''}`, RECIPES[rid].minutes * (1.25 - 0.45 * effSkill(rid)), { place: 'home', urgency: soon ? soon.u : 0 }));
    }
    const lo = Object.keys(S.belief).find((s) => s.startsWith('leftover:'));
    if (lo) out.push(OPT('eat:leftover', 'eat', `Heat up the leftover ${S.inv.items.find((i) => i.sku === lo)?.name || 'food'}`, 6, { place: 'home' }));
    if (SNACKS.some((s) => believe(s.sku, t) >= s.qty)) out.push(OPT('snack', 'eat', 'Have a small snack from the kitchen', 3, { place: 'home' }));
    if (believe('coffeeBeans', t) >= 12) out.push(OPT('coffee', 'drink', working('kettle') ? 'Make coffee' : 'Make coffee (water boiled in a pot)', 8 + (working('kettle') ? 0 : 3), { place: 'home' }));
    if (believe('greenTea', t) >= 3) out.push(OPT('tea', 'drink', 'Make a pot of green tea', 5, { place: 'home' }));
    if (believe('beer', t) >= 1 && (h >= 17 || h < 1)) out.push(OPT('drink:beer', 'drink', 'Open a can of beer', 20, { place: 'home' }));
    if (believe('sake', t) >= 1 && (h >= 18 || h < 1)) out.push(OPT('drink:sake', 'drink', 'Pour a cup of sake', 25, { place: 'home' }));
    if (S.likesTobacco && believe('tobacco', t) >= 1 && believe('rollingPapers', t) >= 1 && working('lighter')) out.push(OPT('smoke', 'smoke', 'Roll a cigarette and smoke it on the balcony', 7, { place: 'home' }));
    out.push(OPT('look:fridge', 'look', 'Check the fridge and cupboards', 3, { place: 'home' }));
    if (S.chores.dishes > 0 && believe('dishSoap', t) >= 1) out.push(OPT('dishes', 'chore', `Wash the dishes (${S.chores.dishes} in the sink)`, 2 + 1.2 * S.chores.dishes, { place: 'home' }));
    const L = S.laundry;
    if (L.state === 'idle' && L.dirty + L.towelsDirty >= 2 && working('washing-machine') && believe('detergent', t) >= 1) out.push(OPT('laundry', 'chore', `Do the laundry (${L.dirty} outfits in the basket)`, 5, { place: 'home' }));
    if (L.state === 'wet') out.push(OPT('laundry:hang', 'chore', 'Hang the washing out', 10, { place: 'home' }));
    if (L.state === 'dry') out.push(OPT('laundry:fold', 'chore', 'Take in and fold the dry washing', 10, { place: 'home' }));
    if (S.chores.dirt > 0.3 && believe('cleaner', t) >= 1) out.push(OPT('clean', 'chore', 'Clean the flat', cfg.CHORES.cleanMin, { place: 'home' }));
    if (S.chores.dirt > 0.3 && believe('cleaner', t) < 1) out.push(OPT('clean', 'chore', 'Sweep and wipe the flat', cfg.CHORES.cleanMin + 5, { place: 'home' }));
    if (h >= cfg.RUBBISH.fromH && h < cfg.RUBBISH.deadlineH) {
      for (const k of collectionKinds(t)) {
        if (binLoad(k) <= 0.2 || S.rubbish.outDay?.[k] === dayOf(t)) continue;
        const bag = k === 'burnable' ? 'binBagBurnable' : k === 'plastic' ? 'binBagPlastic' : null;
        if (bag && believe(bag, t) < 1) continue;
        out.push(OPT(`rubbish:${k}`, 'chore', `Take the ${k === 'cans' ? 'cans and bottles' : k + ' rubbish'} to the collection point`, 4, { place: 'home' }));
      }
    }
    const fu = poss('futon');
    const w = weatherOf(ctx, t);
    if (fu && !fu.broken && /clear|sunny/.test(w) && h >= 8 && h < 11 && (S.futonAiredDay || 0) < dayOf(t) - 3) out.push(OPT('futon:air', 'chore', 'Hang the futon over the balcony rail to air', 5, { place: 'home' }));
    const b = currentBook();
    if (b) out.push(OPT('read', 'read', `Read ${b.title || 'the Murakami'} (page ${b.page} of ${b.pages})`, 30, { place: 'home' }));
    if (working('record-player') && S.poss.some((p) => p.kind === 'record')) out.push(OPT('records', 'leisure', 'Put a jazz record on', 45, { place: 'home' }));
    for (const p of S.poss) if (p.broken && p.owner === 'him' && cfg.WEAR[p.wearKind]?.replace && !S.orders.some((o) => o.id === p.id) && !shops().some((s) => (cfg.WEAR[p.wearKind].sold || []).some((k) => shopHas(s, k)))) {
      out.push(OPT(`order:${p.id}`, 'order', `Order ${cfg.WEAR[p.wearKind].replaceWhat || 'a new ' + p.name.replace(/^(a|an|his|the) /, '')} by phone (cash on delivery)`, 10, { place: 'home', estCost: cfg.WEAR[p.wearKind].replace }));
    }
    if (scooterOwned() && S.scooter.broken && !workshopPlace()) out.push(OPT('repair:scooter', 'repair', 'Ask Kazuo to come and look at the scooter', 60, { place: 'home' }));
    return out;
  }
  function workshopPlace() { return shops().find((s) => shopHas(s, 'workshop')) || null; }
  /** Errands done by phone from wherever he is: ring the workshop about the broken scooter while it is open. */
  function errandOptions(ctx) {
    const out = [], t = ctx.t;
    if (!scooterOwned() || asleep(ctx)) return out;
    const sc = S.scooter, ws = workshopPlace();
    // the scooter left somewhere (collected in the rain, ridden out and walked home): go and get it on a dry day
    const left = scooterUsable() && sc.at && !['home', 'out', 'workshop'].includes(sc.at) && !scooterHere(ctx) && Number.isFinite(sc.parkedT) && t - sc.parkedT > 20;
    const spot = left ? shops(ctx).find((x) => x.name === sc.at) || null : null;
    if (left && !isRain(weatherOf(ctx, t)) && (spot || sc.at !== workshopPlace()?.name)) {
      const pos = spot?.x != null ? { x: spot.x, z: spot.z } : sc.atPos || undefined;
      out.push(OPT('fetch:scooter', 'errand', `Fetch the scooter from ${sc.at} (left there)`, 3, { place: sc.at, ...(spot ? { placeId: spot.id } : {}), ...(pos ? { pos } : {}), urgency: r2(clamp(0.3 + 0.2 * (t - sc.parkedT) / 24, 0, 1.5)) }));
    }
    if (ws && scooterNeedsShop() && !errand().pickup && isOpen(ws, t) && hourOf(t) < 17.5 && kazuoFree(t)) {
      out.push(OPT('phone:workshop', 'phone', `Phone ${ws.name} about the broken scooter (${kazuoName()} can fetch it in his van)`, 6, { urgency: repairUrgency(ctx, t), brokeEv: sc.broken.ev || null }));
    }
    return out;
  }
  function awayOptions(ctx) {
    const t = ctx.t;
    const out = [];
    const list = S.list || [];
    for (const sh of shops(ctx)) {
      if (!isOpen(sh, t)) continue;
      const pos = sh.x != null ? { x: sh.x, z: sh.z } : undefined;
      const base = { place: sh.name, placeId: sh.id, pos, paidBy: 'home', cost: 0 };
      if (sh.kinds.some((k) => ['supermarket', 'konbini', 'drugstore', 'fish', 'bakery', 'tobacco'].includes(k))) {
        const m = dateAt(t).month;
        const items = list.filter((x) => shopSells(sh, x.sku) && inSeason(x.sku, m));
        if (!items.length) continue;
        const est = items.reduce((a, x) => a + (priceOf(x.sku, sh, t) || 0) * x.packs, 0);
        const names = items.slice(0, 3).map((x) => CATALOGUE[x.sku].name).join(', ') + (items.length > 3 ? ` +${items.length - 3}` : '');
        out.push(OPT(`shop:${sh.name}`, 'shop', `Shop at ${sh.name} (list: ${names})`, 10 + 1.2 * items.length, { ...base, estCost: est }));
      }
      if (shopHas(sh, 'florist')) {
        if (!S.inv.items.some((i) => i.sku === 'flowers')) out.push(OPT(`shop:${sh.name}`, 'shop', `Buy a bunch of flowers at ${sh.name}`, 10, { ...base, estCost: priceOf('flowers', sh, t) }));
      }
      if (shopHas(sh, 'petrol') && scooterOwned() && S.scooter.fuelL < cfg.SCOOTER.tankL * 0.7 && (!S.scooter.broken || S.scooter.broken.what === 'fuel') && S.scooter.at !== 'workshop') {
        const dry = S.scooter.broken?.what === 'fuel', ppl = priceOf('petrol', sh, t) || cfg.SCOOTER.prices.petrolL;
        // the scooter goes with him (ridden, or pushed when the tank is dry); if it ran dry somewhere else he brings a can
        if (scooterHere(ctx)) out.push(OPT('refuel', 'errand', `Fill up the scooter at ${sh.name}`, 8 + (dry ? 15 : 0), { ...base, ...(dry ? { walkOnly: true } : {}), estCost: Math.round((cfg.SCOOTER.tankL - S.scooter.fuelL) * ppl), ...(dry ? { urgency: r2(clamp(0.5 + 0.25 * (t - S.scooter.broken.since) / 24, 0, 1.5)), brokeEv: S.scooter.broken.ev || null } : {}) }));
        else if (dry) out.push(OPT('refuel:can', 'errand', `Buy a can of petrol at ${sh.name} for the scooter (it ran dry at ${S.scooter.at === 'home' ? 'home' : S.scooter.at})`, 8, { ...base, estCost: Math.round(cfg.SCOOTER.canL * ppl + cfg.SCOOTER.prices.can), urgency: r2(clamp(0.5 + 0.25 * (t - S.scooter.broken.since) / 24, 0, 1.5)), brokeEv: S.scooter.broken.ev || null }));
      }
      if (shopHas(sh, 'workshop') && scooterOwned()) {
        const sc = S.scooter;
        // collect it when it is ready (a duty: it waits there, paid on collection); take it there only from where it
        // stands — pushed on foot when it won't go (never on the tram), ridden for a service when it will
        if (sc.broken?.ready) { if (!isRain(weatherOf(ctx, t))) out.push(OPT('collect:scooter', 'errand', `Collect the scooter from ${sh.name}`, 15, { ...base, urgency: collectUrgency(t) })); }   // collected to be ridden home: on a dry day
        else if (sc.at !== 'workshop' && !errand().pickup && scooterHere(ctx)) {
          if (sc.broken && sc.broken.what !== 'fuel') { if (canPush(ctx)) out.push(OPT('repair:scooter', 'repair', `Push the scooter to ${sh.name} (it is broken down)`, 75, { ...base, walkOnly: true, urgency: r2(0.8 * repairUrgency(ctx, t)), brokeEv: sc.broken.ev || null })); }
          else if (!sc.broken && Object.keys(sc.noticed || {}).some((n) => !/fuel/.test(n))) out.push(OPT('repair:scooter', 'repair', `Take the scooter to ${sh.name} for a service`, 45, base));
        }
      }
      if (shopHas(sh, 'library')) {
        const b = currentBook();
        const loan = S.poss.find((p) => p.loan && !p.loan.returned);
        if (loan && (loan.status === 'finished' || dayOf(t) >= loan.loan.dueDay)) out.push(OPT('return:library', 'errand', `Return ${loan.title} to the library`, 10, base));
        if (!b && !loan) out.push(OPT('borrow:library', 'errand', 'Borrow a Murakami novel from the library', 20, base));
      }
      // replacements for broken things this shop sells
      for (const p of S.poss) if (p.broken && p.owner === 'him' && (cfg.WEAR[p.wearKind]?.sold || []).some((k) => shopHas(sh, k))) {
        out.push(OPT(`replace:${p.id}`, 'shop', `Buy ${cfg.WEAR[p.wearKind].replaceWhat || 'a new ' + p.name.replace(/^(a|an|his|the) /, '')} at ${sh.name}`, 20, { ...base, estCost: priceOf(p.wearKind, sh, t) ?? cfg.WEAR[p.wearKind].replace }));
      }
      if (sh.bills || shopHas(sh, 'konbini') || shopHas(sh, 'post')) for (const b of S.bills) if (!b.paid && !b.handedToEconomy) out.push(OPT(`paybill:${b.id}`, 'errand', `Pay the ${b.what} at ${sh.name}`, 5, { ...base, estCost: b.amount }));
    }
    // reading at a café or in the park: he carries the book
    const a = act(ctx);
    if (!atHome(ctx) && currentBook() && ['cafe', 'park', 'bench', 'river', 'garden'].includes(a.kind) && (a.indoors || !isRain(weatherOf(ctx, t)))) out.push(OPT('read', 'read', `Read ${currentBook().title || 'the Murakami'} here`, 30, { place: a.place || null }));
    return out;
  }

  // ------------------------------------------------------------------ begin / end of options
  function begin(option, ctx) {
    if (!option?.id) return null;
    const t = ctx.t, id = option.id;
    const P = { id, t: r2(t) };
    let minutes = option.minutes || 5;
    if (id.startsWith('cook:')) {
      const rid = id.slice(5);
      if (!RECIPES[rid]) return null;
      const b = beginCook(rid, t, ctx);
      if (b.failed) { P.failed = true; minutes = b.minutes; }
      else { P.used = b.used; P.skill = b.skill; P.riceCooker = b.riceCooker; P.minutes = b.minutes; minutes = b.minutes; }
    } else if (id === 'eat:leftover') {
      const lo = Object.keys(S.belief).find((s) => s.startsWith('leftover:'));
      look(['fridge'], t, 'leftover');
      const sku = lo && truthQty(lo) > 0 ? lo : S.inv.items.find((i) => i.sku.startsWith('leftover:'))?.sku;
      if (!sku) { P.failed = true; minutes = 2; }
      else {
        const res = take(sku, 1, t, ctx, [{ cond: 'option', id }]);
        P.used = res.got;
        if (!res.got.length) P.failed = true;
        else if (truthQty('rice') >= 150) P.used.push(...take('rice', 150, t, ctx, []).got);
        else if (truthQty('bread') >= 2) P.used.push(...take('bread', 2, t, ctx, []).got);
        minutes = 6;
      }
    } else if (id === 'snack') {
      const opt = SNACKS.filter((s) => truthQty(s.sku) >= s.qty).sort((a, b) => (itemsOf(a.sku)[0]?.spoilT ?? 1e12) - (itemsOf(b.sku)[0]?.spoilT ?? 1e12))[0];
      if (!opt) { P.failed = true; look(['pantry', 'fridge'], t, 'snack'); minutes = 2; }
      else { P.used = take(opt.sku, opt.qty, t, ctx, [{ cond: 'option', id }]).got; if (!P.used.length) P.failed = true; minutes = 3; }
    } else if (id === 'coffee' || id === 'tea' || id === 'drink:beer' || id === 'drink:sake') {
      const d = DRINKS[id === 'coffee' ? 'coffee' : id === 'tea' ? 'tea' : id.slice(6)];
      if (truthQty(d.sku) < d.qty) { setBelief(d.sku, truthQty(d.sku), t); P.failed = true; minutes = 1; }
      else { P.used = take(d.sku, d.qty, t, ctx, [{ cond: 'option', id }]).got; P.drink = d; minutes = d.minutes + (d.kettle && !working('kettle') ? 3 : 0); }
    } else if (id === 'smoke') {
      if (truthQty('tobacco') < 1 || truthQty('rollingPapers') < 1) { P.failed = true; minutes = 1; }
      else { take('tobacco', 1, t, ctx, []); take('rollingPapers', 1, t, ctx, []); wear('lighter', 1, t); minutes = 7; }
    } else if (id === 'look:fridge') {
      minutes = 3;
    } else if (id === 'dishes') {
      P.n = S.chores.dishes; minutes = 2 + 1.2 * P.n;
    } else if (id === 'laundry') {
      if (S.laundry.state !== 'idle' || !working('washing-machine') || truthQty('detergent') < 1) return null;
      minutes = 5;
    } else if (id === 'laundry:hang') { if (S.laundry.state !== 'wet') return null; minutes = 10; }
    else if (id === 'laundry:fold') { if (S.laundry.state !== 'dry') return null; minutes = 10; }
    else if (id === 'clean') minutes = cfg.CHORES.cleanMin;
    else if (id.startsWith('rubbish:')) minutes = 4;
    else if (id === 'futon:air') minutes = 5;
    else if (id === 'read') { minutes = option.minutes || 30; P.place = option.place || act(ctx).place || 'home'; }
    else if (id === 'records') {
      const recs = S.poss.filter((p) => p.kind === 'record' && !p.broken);
      P.record = rng.pick(recs, 'home', 'record', dayOf(t), Math.floor(hourOf(t)))?.id || null;
      minutes = option.minutes || 45;
    } else if (id.startsWith('shop:')) {
      const sh = shops().find((s) => `shop:${s.name}` === id);
      if (!sh || !isOpen(sh, t)) return null;
      P.shop = sh.name; minutes = option.minutes || 15;
    } else if (id === 'fetch:scooter') {
      minutes = 3;
    } else if (id === 'phone:workshop') {
      if (!scooterNeedsShop() || errand().pickup || !kazuoFree(t)) return null;
      minutes = option.minutes || 6;
    } else if (id === 'refuel:can') {
      if (S.scooter?.broken?.what !== 'fuel') return null;
      minutes = 8;
    } else if (id === 'refuel' || id === 'repair:scooter' || id === 'collect:scooter' || id.startsWith('replace:') || id.startsWith('paybill:') || id === 'borrow:library' || id === 'return:library' || id.startsWith('order:')) {
      minutes = option.minutes || 15;
    } else return null;
    S.pending = P;
    return { minutes: Math.max(1, Math.round(minutes)), cost: 0 };
  }

  function end(option, ctx) {
    const P = S.pending && S.pending.id === option?.id ? S.pending : null;
    S.pending = null;
    if (!option?.id) return;
    const t = ctx.t, id = option.id;
    const causes = [{ cond: 'option', id }];
    if (P?.failed) return;
    if (id.startsWith('cook:')) { if (P?.used) endCook(id.slice(5), P, t, ctx); return; }
    if (id === 'eat:leftover' || id === 'snack') {
      if (!P?.used?.length) return;
      const tot = { kcal: 0, protein: 0, salt: 0, veg: 0, alcohol: 0 };
      for (const u of P.used) { const n = nutOf(u.sku, u.qty, u); for (const k of Object.keys(tot)) tot[k] += n[k]; }
      const name = id === 'snack' ? (CATALOGUE[P.used[0].sku]?.name || 'a snack') : `leftover ${P.used[0].name}`;
      if (id === 'eat:leftover') S.chores.dishes += 1;
      const items = P.used.map((u) => ({ sku: u.sku, qty: r3(u.qty), unit: (CATALOGUE[u.sku] || LEFTOVER).unit }));
      const ateEv = emitAte(t, id === 'snack' ? 'snack' : 'leftover', name, items, tot, null, causes, { snack: id === 'snack' });
      spoiledEaten(P.used, t, ateEv);
      return;
    }
    if (P?.drink) {
      const d = P.drink;
      if (d.kettle) { if (working('kettle')) { wear('kettle', 1, t); utilAdd('kWh', cfg.UTIL.kettleKWh); } else utilAdd('gas', 0.02); }
      if (d.sku === 'beer') S.rubbish.cans += 1;
      if (d.sku === 'sake' && truthQty('sake') <= 1e-6) S.rubbish.bottles += 1;
      const n = nutOf(d.sku, d.qty);
      events.emit({ type: 'drank', t, actors: ['takeshi'], place: 'home', causes, perceived: true, text: `drank ${d.name} at home`,
        effects: { where: 'home', what: id.replace('drink:', ''), name: d.name, ml: d.ml, caffeineMg: d.caffeine, alcohol: r2(n.alcohol), kcal: Math.round(n.kcal) } });
      if (d.sku !== 'coffeeBeans' && d.sku !== 'greenTea') S.chores.dishes += 0;
      return;
    }
    if (id === 'smoke') {
      events.emit({ type: 'smoked', t, actors: ['takeshi'], place: 'home', causes, perceived: true, text: 'smoked a hand-rolled cigarette on the balcony', effects: { where: 'home', count: 1 } });
      return;
    }
    if (id === 'look:fridge') { look(['fridge', 'freezer', 'pantry', 'bathroom', 'cleaning', 'shelf'], t, 'check', causes); buildList(t); return; }
    if (id === 'dishes') {
      const n = Math.min(P?.n ?? S.chores.dishes, S.chores.dishes);
      S.chores.dishes -= n; S.chores.lastDishesT = r2(t);
      takeSilent('dishSoap', 1); setBelief('dishSoap', truthQty('dishSoap'), t);
      utilAdd('water', 0.012 * n); utilAdd('gas', 0.005 * n);
      return;
    }
    if (id === 'laundry') {
      const L = S.laundry, LC = cfg.LAUNDRY;
      const o = Math.min(L.dirty, LC.loadMax), tw = Math.min(L.towelsDirty, 3);
      L.dirty -= o; L.towelsDirty -= tw; L.load = { o, tw };
      L.state = 'washing'; L.doneT = r2(t + LC.machineH);
      takeSilent('detergent', 1); setBelief('detergent', truthQty('detergent'), t);
      wear('washing-machine', 1, t);
      utilAdd('kWh', cfg.UTIL.washKWh); utilAdd('water', cfg.UTIL.washWater);
      L.washEv = emit('laundryStarted', t, { place: 'home', text: `started a wash (${o} outfits, ${tw} towels)`, line: `· ${ME} puts a load of washing on`, causes: [...causes, { cond: 'dirtyPile', value: o + tw }, { cond: 'cleanLeft', value: L.clean }] });
      return;
    }
    if (id === 'laundry:hang') {
      const L = S.laundry;
      const w = weatherOf(ctx, t), h = hourOf(t);
      L.hangAt = isRain(w) || h >= 17 || h < 7 ? 'indoors' : 'balcony';
      L.state = 'hung'; L.progress = 0; L.hungT = r2(t); L.soaked = false;
      L.dryHoursAtHang = r2(dryHours(t, ctx, L.hangAt));
      return;
    }
    if (id === 'laundry:fold') {
      const L = S.laundry;
      L.clean += L.load.o; L.towelsClean += L.load.tw;
      L.washes.push({ t: r2(t), startT: L.startT || null, hangAt: L.hangAt, dryH: r2(t - (L.hungT || t)), o: L.load.o, tw: L.load.tw, soaked: !!L.soakedOnce });
      if (L.washes.length > cfg.caps.washes) L.washes.shift();
      L.load = { o: 0, tw: 0 }; L.state = 'idle'; L.soakedOnce = false; L.lastWashT = r2(t);
      return;
    }
    if (id === 'clean') {
      const before = S.chores.dirt;
      S.chores.dirt = r3(Math.max(0, S.chores.dirt - cfg.CHORES.cleanBy)); S.chores.lastCleanT = r2(t);
      if (truthQty('cleaner') >= 1) { takeSilent('cleaner', 1); setBelief('cleaner', truthQty('cleaner'), t); }
      S.chores.cleans.push({ t: r2(t), from: r2(before) }); if (S.chores.cleans.length > 20) S.chores.cleans.shift();
      return;
    }
    if (id.startsWith('rubbish:')) {
      const k = id.slice(8);
      const bag = k === 'burnable' ? 'binBagBurnable' : k === 'plastic' ? 'binBagPlastic' : null;
      const vol = binLoad(k);
      const bags = bag ? Math.max(1, Math.ceil(vol / cfg.RUBBISH.bagL)) : 0;
      if (bag) { takeSilent(bag, Math.min(bags, truthQty(bag))); setBelief(bag, truthQty(bag), t); }
      if (k === 'burnable') S.rubbish.burnable = 0; else if (k === 'plastic') S.rubbish.plastic = 0; else { S.rubbish.cans = 0; S.rubbish.bottles = 0; }
      S.rubbish.outDay = S.rubbish.outDay || {}; S.rubbish.outDay[k] = dayOf(t);
      S.rubbish.out.push({ t: r2(t), kind: k, vol: r2(vol), bags }); if (S.rubbish.out.length > 30) S.rubbish.out.shift();
      emit('rubbishOut', t, { place: 'home', text: `put the ${k} rubbish out`, line: `· ${ME} takes the ${k === 'cans' ? 'cans and bottles' : k + ' rubbish'} out to the collection point`, causes: [...causes, { cond: 'collectionDay', kind: k }] });
      return;
    }
    if (id === 'futon:air') {
      const p = poss('futon'); if (p) { p.condition = r3(Math.min(1, p.condition + 0.002)); possHistory(p, t, 'aired in the sun'); }
      S.futonAiredDay = dayOf(t);
      return;
    }
    if (id === 'read') { readPages(Math.round((t - (P?.t ?? t)) * 60) || option.minutes || 30, t, ctx, P?.place || 'home', causes); return; }
    if (id === 'records') {
      const rec = poss(P?.record);
      const mins = Math.round((t - (P?.t ?? t)) * 60) || 45;
      wear('record-player', mins / 45, t, 'stylus worn');
      if (rec) wear(rec.id, 1, t);
      utilAdd('kWh', 0.02 * mins / 60);
      events.emit({ type: 'listened', t, actors: ['takeshi'], place: 'home', causes, perceived: true, text: `listened to ${rec ? rec.name : 'a record'}`, effects: { record: rec?.id || null, artist: rec?.artist || null, minutes: mins } });
      return;
    }
    if (id.startsWith('shop:')) return endShop(id, t, ctx, causes);
    if (id === 'refuel') return endRefuel(t, ctx, causes);
    if (id === 'refuel:can') return endPetrolCan(t, ctx, causes);
    if (id === 'repair:scooter') return endRepair(t, ctx, causes);
    if (id === 'phone:workshop') { arrangePickup(t, [{ cond: 'option', id }, ...(errand().advice.slice(-1).map((a) => a.ev).filter(Boolean))], { via: 'phone', by: 'takeshi' }); return; }
    if (id === 'collect:scooter') return endCollect(t, ctx, causes);
    if (id.startsWith('replace:')) return endReplace(id.slice(8), t, ctx, causes, act(ctx).place || null);
    if (id.startsWith('order:')) return endOrder(id.slice(6), t, causes);
    if (id.startsWith('paybill:')) {
      const b = S.bills.find((x) => x.id === id.slice(8));
      if (!b || b.paid) return;
      const r = pay(b.amount, b.what, act(ctx).place || null, t, [b.ev, ...causes]);
      if (r.ok) { b.paid = true; b.paidDay = dayOf(t); }
      return;
    }
    if (id === 'borrow:library') return endBorrow(t, causes);
    if (id === 'return:library') {
      const loan = S.poss.find((p) => p.loan && !p.loan.returned);
      if (loan) { loan.loan.returned = dayOf(t); loan.status = loan.status === 'finished' ? 'finished' : 'returned unfinished'; possHistory(loan, t, 'returned to the library'); }
    }
  }

  function endShop(id, t, ctx, causes) {
    const sh = shops().find((s) => `shop:${s.name}` === id);
    if (!sh) return;
    const m = dateAt(t).month;
    const byScooter = scooterUsable() && !!S.lastRide && t - S.lastRide.t < 3 && S.lastRide.to === sh.name;
    const helper = S.carryHelp && t <= S.carryHelp.until ? S.carryHelp.kg : 0;   // a friend came along to carry (social action 'help')
    let capKg = cfg.carryKg[byScooter ? 'scooter' : 'walk'] + helper - S.bag.reduce((a, b) => a + CATALOGUE[b.sku].kg * b.packs, 0);
    const florist = shopHas(sh, 'florist') && !sh.kinds.some((k) => ['supermarket', 'konbini'].includes(k));
    let want = florist ? [{ sku: 'flowers', packs: 1, why: 'for the flat' }] : S.list.filter((x) => shopSells(sh, x.sku) && inSeason(x.sku, m));
    const order = (x) => (x.why.startsWith('out') ? 0 : x.why.startsWith('running') ? 1 : 2);
    want = want.slice().sort((a, b) => order(a) - order(b) || CATALOGUE[a.sku].kg - CATALOGUE[b.sku].kg);
    const bought = [], left = [];
    let total = 0;
    const cash = Number.isFinite(ctx?.wallet) ? ctx.wallet : Infinity;
    for (const x of want) {
      const price = priceOf(x.sku, sh, t);
      const kg = CATALOGUE[x.sku].kg * x.packs;
      if (price == null) { left.push({ ...x, reason: 'not sold here' }); continue; }
      if (kg > capKg + 1e-9) { left.push({ ...x, reason: 'too heavy to carry' }); continue; }
      if (total + price * x.packs > cash) { left.push({ ...x, reason: 'not enough money' }); continue; }
      capKg -= kg; total += price * x.packs;
      bought.push({ sku: x.sku, packs: x.packs, yen: price, why: x.why });
    }
    if (!bought.length) return;
    const r = pay(total, florist ? 'flowers' : 'groceries', sh.name, t, causes, bought.map((b) => ({ sku: b.sku, packs: b.packs, yen: b.yen })));
    if (!r.ok) {
      emit('shopFailed', t, { place: sh.name, text: `couldn't pay ¥${total} at ${sh.name}`, line: `[home] At ${sh.name} the payment didn't go through; he left the basket.`, causes: [...causes, { cond: 'payFailed', reason: r.reason || null }] });
      return;
    }
    const names = bought.map((b) => CATALOGUE[b.sku].name);
    const ev = emit('shopped', t, {
      place: sh.name, text: `bought ${names.join(', ')} for ¥${total}`,
      line: `· ${ME} buys ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''} at ${sh.name} (¥${total.toLocaleString('en-US')})`,
      causes: [...causes, ...(r.id ? [r.id] : []), { cond: 'shoppingList', n: S.list.length }],
      effects: { total, items: bought, left: left.map((x) => ({ sku: x.sku, reason: x.reason })), carryKg: r2(cfg.carryKg[byScooter ? 'scooter' : 'walk'] - capKg) },
    });
    for (const b of bought) S.bag.push({ sku: b.sku, packs: b.packs, yen: b.yen, t: r2(t), place: sh.name, ev });
    const got = new Set(bought.map((b) => b.sku));
    S.list = S.list.filter((x) => !got.has(x.sku));          // crossed off at the till
    S.lastTripEv = ev;
    S.trips.push({ t: r2(t), day: dayOf(t), place: sh.name, kind: sh.kind, list: want.map((x) => x.sku), bought: bought.map((b) => b.sku), left: left.map((x) => `${x.sku}: ${x.reason}`), total, ev });
    if (S.trips.length > cfg.caps.trips) S.trips.shift();
    S.spend.groceries += total;
    if (florist) S.spend.flowers += total;
    if (atHome(ctx)) unpack(t, ctx);
  }
  function endRefuel(t, ctx, causes) {
    if (!scooterOwned()) return;
    const sh = shops().find((s) => shopHas(s, 'petrol'));
    const sc = S.scooter;
    const litres = r2(cfg.SCOOTER.tankL - sc.fuelL);
    if (litres <= 0.05) return;
    const ppl = (sh && priceOf('petrol', sh, t)) || cfg.SCOOTER.prices.petrolL;
    const r = pay(litres * ppl, 'petrol', sh?.name || null, t, causes, [{ sku: 'petrol', litres, yen: ppl }]);
    if (!r.ok) return;
    sc.fuelL = cfg.SCOOTER.tankL; sc.fuelBelief = 1;
    if (sc.broken?.what === 'fuel') sc.broken = null;
    if (sc.noticed) delete sc.noticed['the fuel needle is near E'];
    sc.at = sh?.name || sc.at;
    S.lastRefuelEv = emit('refuelled', t, { place: sh?.name, text: `filled the scooter: ${litres} L`, line: `· ${ME} fills the scooter with ${litres} L of petrol (¥${Math.round(litres * ppl).toLocaleString('en-US')})`, causes: [...causes, ...(r.id ? [r.id] : []), { cond: 'fuelL', value: r2(cfg.SCOOTER.tankL - litres) }] });
    possHistory(poss('scooter'), t, `refuelled ${litres} L`, { ev: S.lastRefuelEv, odoKm: r2(sc.odoKm) });
    S.spend.scooter += Math.round(litres * ppl);
  }
  /** A can of petrol for a scooter that ran dry somewhere else: it starts again where it stands (he still has to go to it). */
  function endPetrolCan(t, ctx, causes) {
    const sc = S.scooter; if (!scooterOwned() || sc.broken?.what !== 'fuel') return;
    const sh = shops().find((s) => shopHas(s, 'petrol')), C = cfg.SCOOTER;
    const ppl = (sh && priceOf('petrol', sh, t)) || C.prices.petrolL;
    const yen = Math.round(C.canL * ppl + C.prices.can);
    const r = pay(yen, 'petrol (a can)', sh?.name || null, t, causes, [{ sku: 'petrol', litres: C.canL, yen: ppl }]);
    if (!r.ok) return;
    const brokeEv = sc.broken.ev;
    sc.fuelL = r2(sc.fuelL + C.canL); sc.fuelBelief = r2(sc.fuelL / C.tankL); sc.broken = null;
    S.lastRefuelEv = emit('refuelled', t, { place: sh?.name, text: `bought a can of petrol (${C.canL} L) for the scooter at ${sc.at}`, line: `· ${ME} buys a can of petrol at ${sh?.name || 'the service station'} for the scooter (¥${yen.toLocaleString('en-US')})`, causes: [...causes, ...(r.id ? [r.id] : []), brokeEv].filter(Boolean) });
    possHistory(poss('scooter'), t, `petrol from a can (${C.canL} L)`, { ev: S.lastRefuelEv, by: 'takeshi' });
    sc.parkedT = Math.min(num(sc.parkedT, t), r2(t - 24));   // he goes to get it now (fetch:scooter)
    S.spend.scooter += yen;
  }
  function kazuoName() {
    try { const k = social()?.get?.('kazuo'); if (k?.name) return k.name; } catch { /* fallback */ }
    return 'Kazuo';
  }
  function endRepair(t, ctx, causes) {
    if (!scooterOwned()) return;
    intake(t, causes, { how: S.scooter.broken ? 'pushed' : 'rode' });
  }
  /** The scooter is at the workshop (he brought it, or Kazuo fetched it): Kazuo quotes the jobs; parts take days, the
   *  rest he does while he waits (or, fetched, by the next day); paid on collection. */
  function intake(t, causes, { how = 'pushed' } = {}) {
    const sc = S.scooter;
    const ws = workshopPlace();
    const q = quoteService(sc, cfg, t);
    if (how === 'fetched') q.jobs.push({ job: 'pickup (van)', yen: cfg.SCOOTER.prices.pickup, minutes: 0 });
    if (!q.jobs.length) {
      if (sc.noticed) sc.noticed = {};
      emit('scooterChecked', t, { place: ws?.name || 'home', actors: ['takeshi', 'kazuo'], text: `${kazuoName()} looked the scooter over: nothing needed`, line: `[home] ${kazuoName()} looked the scooter over and found nothing to do.`, causes });
      return;
    }
    const yen = q.jobs.reduce((a, j) => a + j.yen, 0);
    if (q.partsDelayDays > 0 || how === 'fetched') {
      const days = Math.max(q.partsDelayDays, how === 'fetched' ? 1 : 0);
      sc.broken = { ...(sc.broken || { what: 'service' }), at: 'workshop', readyDay: dayOf(t) + days, jobs: q.jobs, yen };
      sc.at = 'workshop';
      const text = q.partsDelayDays > 0 ? `${kazuoName()} has to order parts for the scooter (50cc parts are slower to get now); ready in ${q.partsDelayDays} days.`
        : `${kazuoName()} took the scooter to the workshop: ${q.jobs.map((j) => j.job).join(', ')} (about ¥${yen.toLocaleString('en-US')}); ready tomorrow.`;
      const ev = emit('scooterInWorkshop', t, { place: ws?.name || 'home', actors: ['takeshi', 'kazuo'], text, line: `[home] ${text}`, causes: [...causes, ...(sc.broken.ev ? [sc.broken.ev] : []), { cond: q.partsDelayDays > 0 ? 'partsNeeded' : 'fetched', jobs: q.jobs.map((j) => j.job) }] });
      possHistory(poss('scooter'), t, 'left at the workshop', { ev, jobs: q.jobs.map((j) => j.job) });
      return;
    }
    finishService(t, q.jobs, yen, ws, causes);
  }

  // ------------------------------------------------------------------ the broken scooter as an errand
  // A scooter he needs that won't go is a job that presses harder every day: the walks it would have saved, a bad leg,
  // what he believes walking on it does, a friend's advice. He phones Kazuo (who fetches it in his van), or, when his
  // legs are good, pushes it round himself; then collects it, pays, and rides again. Conversations add to it (social
  // actions: a friend who looked at it, a promise to ring Kazuo, Kazuo offering to come).
  const errand = () => (S.scooter.errand ||= { walks: 0, walkMin: 0, recent: [], advice: [], pickup: null, postponed: 0 });
  function scooterNeedsShop() { const sc = S.scooter; return scooterOwned() && !!sc.broken && sc.broken.what !== 'fuel' && sc.at !== 'workshop'; }
  function kazuoFree(t) { let w = null; try { w = social()?.whereabouts?.(KAZUO, t) || null; } catch { w = null; } return !w || !['away', 'absent', 'sick'].includes(w.state); }
  function bodyCon(ctx) { try { return hub?.get?.('body')?.constraints?.(ctx) || {}; } catch { return {}; } }
  function scooterHere(ctx) { const sc = S.scooter; return sc.at === 'home' ? atHome(ctx) : !!sc.at && act(ctx).place === sc.at; }
  function canPush(ctx) { const c = bodyCon(ctx); return (Number.isFinite(c.speedMul) ? c.speedMul : 1) >= cfg.SCOOTER.pushMinSpeed && c.canLift !== false && !c.mustRest; }
  /** How pressing the repair feels (0 … 2): days broken / repairDays × (0.5 + walks it cost him + a bad leg + belief + advice). */
  function repairUrgency(ctx, t) {
    if (!scooterNeedsShop() || errand().pickup) return 0;
    const C = cfg.SCOOTER, sc = S.scooter, E = errand();
    const days = Math.max(0, (t - sc.broken.since) / 24);
    const walked = E.recent.filter(([tt]) => t - tt <= 14 * 24).reduce((a, [, m]) => a + m, 0);
    const need = clamp(walked / C.walkNeedMin, 0, 1);
    const sp = num(bodyCon(ctx).speedMul, 1), leg = clamp((1 - sp) / 0.4, 0, 1);
    let wm = 1; try { wm = num(hub?.get?.('psyche')?.travelBias?.(ctx)?.walkMul, 1); } catch { wm = 1; }
    const belief = clamp(wm - 1, 0, 1);
    const advice = E.advice.some((a) => t - a.t < 30 * 24) ? 0.4 : 0;
    const quote = quoteService(sc, cfg, t).jobs.reduce((a, j) => a + j.yen, 0) + C.prices.pickup;
    const afford = num(ctx?.wallet, Infinity) >= quote ? 1 : 0.4;
    return r2(clamp((days / C.repairDays) * (0.5 + 0.5 * need + 0.3 * leg + 0.2 * belief + advice) * afford, 0, 2));
  }
  function collectUrgency(t) { const sc = S.scooter; return sc.broken?.ready ? r2(clamp(1 + 0.25 * Math.max(0, dayOf(t) - (sc.broken.readyDay || dayOf(t))), 0, 2)) : 0; }
  /** A walk the scooter would have saved him (it is broken, at home or by the road). */
  function noteWalk(ev, t) {
    if (!scooterNeedsShop() || ev.mode !== 'walk' || !(num(ev.minutes, 0) >= cfg.SCOOTER.walkMissMin)) return;
    const E = errand();
    E.walks++; E.walkMin += Math.round(ev.minutes);
    E.recent.push([r2(t), Math.round(ev.minutes)]);
    if (E.recent.length > 40) E.recent.splice(0, E.recent.length - 40);
  }
  const DOWN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const hhmmOf = (t) => { const h = hourOf(t); return `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`; };
  /** Kazuo will come by with his van (he phoned, or Kazuo offered in a conversation): a real, dated pickup. */
  function arrangePickup(t, causes = [], { via = 'phone', by = 'takeshi' } = {}) {
    if (!scooterNeedsShop()) return null;
    const E = errand(); if (E.pickup) return E.pickup.ev;
    const sc = S.scooter, ws = workshopPlace(), C = cfg.SCOOTER;
    let when = t + C.pickupLeadH + 1.5 * rng.u('home', 'scooter', 'pickup', dayOf(t));
    if (ws && (!isOpen(ws, when) || hourOf(when) > 17)) {
      when = null;
      for (let d = 1; d <= 8 && when == null; d++) { const c = (dayOf(t) + d - 1) * 24 + 10 + 2 * rng.u('home', 'scooter', 'pickup', dayOf(t), d); if (isOpen(ws, c)) when = c; }
      when ??= t + 24;
    }
    const sameDay = dayOf(when) === dayOf(t);
    const text = `${kazuoName()} will come by with his van for the scooter ${sameDay ? 'later today' : dayOf(when) === dayOf(t) + 1 ? 'tomorrow' : `on ${DOWN[dateAt(when).dow]}`} (around ${hhmmOf(when)}).`;
    const ev = emit('scooterPickupArranged', t, { place: via === 'phone' ? 'phone' : null, actors: ['takeshi', KAZUO], text, line: `[home] ${text}`, causes: [...causes, ...(sc.broken.ev ? [sc.broken.ev] : [])], effects: { at: r2(when), via, by } });
    possHistory(poss('scooter'), t, `pickup arranged with ${kazuoName()} (${via})`, { ev });
    E.pickup = { t: r2(when), ev, via, by, arrangedT: r2(t) };
    return ev;
  }
  /** The van run: Kazuo fetches the scooter from where it stands (outside the house); a day later if he can't come. */
  function fetchScooter(t) {
    const E = errand(), P = E.pickup;
    if (!scooterNeedsShop()) { E.pickup = null; return; }
    if (!kazuoFree(t) && E.postponed < 5) {
      E.postponed++;
      P.t = r2(P.t + 24);
      emit('scooterPickupDelayed', t, { actors: [KAZUO], text: `${kazuoName()} could not come for the scooter today`, line: `[home] ${kazuoName()} couldn't come for the scooter today; tomorrow instead.`, causes: [P.ev, { cond: 'kazuoUnavailable' }] });
      return;
    }
    E.pickup = null; E.postponed = 0; E.recent = [];
    const ev = emit('scooterFetched', t, { place: S.scooter.at === 'home' ? 'home' : S.scooter.at, actors: [KAZUO], text: `${kazuoName()} fetched the scooter in his van`, line: `[home] ${kazuoName()} comes by with his van and takes the scooter to the workshop.`, causes: [P.ev] });
    possHistory(poss('scooter'), t, `fetched by ${kazuoName()}'s van`, { ev });
    intake(t, [ev, P.ev], { how: 'fetched' });
  }
  /** A friend looked at it (social action 'scooterHelp'): the faults a friend can sort out (petrol, a puncture patch, a
   *  loose chain) get sorted; an engine, brakes or crash damage are beyond him — he says it needs Kazuo (advice). */
  function friendHelp(t, { by, name, causes = [] } = {}) {
    if (!scooterOwned()) return { done: false, reason: 'no scooter' };
    const sc = S.scooter, p = poss('scooter'), who = name || 'A friend';
    if (!sc.broken || sc.at === 'workshop') return { done: false, reason: sc.at === 'workshop' ? 'at the workshop' : 'not broken' };
    const what = sc.broken.what;
    if (what === 'fuel') {
      sc.fuelL = r2(Math.max(sc.fuelL, 1)); sc.fuelBelief = Math.max(sc.fuelBelief || 0, 0.25); const brokeEv = sc.broken.ev; sc.broken = null;
      const ev = emit('scooterHelped', t, { actors: ['takeshi', by].filter(Boolean), place: sc.at, text: `${who} brought a can of petrol for the scooter`, line: `[home] ${who} brings a can of petrol; the scooter starts again.`, causes: [...causes, brokeEv].filter(Boolean), effects: { by, what, fixed: true } });
      possHistory(p, t, `petrol from a can (${who})`, { ev, by });
      return { done: true, fixed: true, ev };
    }
    if (what === 'puncture') {
      sc.tyreR = Math.max(sc.tyreR, 0.5); const brokeEv = sc.broken.ev; sc.broken = null;
      const ev = emit('scooterHelped', t, { actors: ['takeshi', by].filter(Boolean), place: sc.at, text: `${who} patched the scooter's flat tyre`, line: `[home] ${who} patches the flat tyre with a repair kit; the scooter rides again.`, causes: [...causes, brokeEv].filter(Boolean), effects: { by, what, fixed: true } });
      possHistory(p, t, `puncture patched (${who})`, { ev, by });
      return { done: true, fixed: true, ev };
    }
    const E = errand();
    const ev = emit('scooterLookedAt', t, { actors: ['takeshi', by].filter(Boolean), place: sc.at, text: `${who} looked at the scooter: the ${what} needs a mechanic`, line: `[home] ${who} has a look at the scooter: the ${what} is beyond him; it needs ${kazuoName()}'s workshop.`, causes: [...causes, sc.broken.ev].filter(Boolean), effects: { by, what, fixed: false, advice: 'workshop' } });
    E.advice.push({ t: r2(t), by, ev }); if (E.advice.length > 10) E.advice.shift();
    possHistory(p, t, `looked at by ${who} (needs the workshop)`, { ev, by });
    return { done: true, fixed: false, ev };
  }
  /** He meant to (a promise in a conversation: "I'll ring Kazuo"): the errand presses as advice does. */
  function noteRepairIntent(t, { by, causes = [] } = {}) {
    if (!scooterNeedsShop()) return null;
    const E = errand();
    const ev = emit('repairIntent', t, { actors: ['takeshi', by].filter(Boolean), perceived: true, text: 'he means to get the scooter to the workshop', causes });
    E.advice.push({ t: r2(t), by: by || 'takeshi', ev }); if (E.advice.length > 10) E.advice.shift();
    return ev;
  }
  // ------------------------------------------------------------------ what people bring, lend, take and help with
  // (social/actions.mjs: a conversation's promise kept). Every change is an event with the meeting and the talk as causes.
  /** Food someone brings him: into the fridge or the cupboard if he is home (or it was left at his door), otherwise in
   *  his hands until he gets home (unpacked on arrival). sku: a catalogue item (pickles, mikan …) or a dish (key + nut). */
  function receiveGift(t, { key, name, sku = null, qty = 1, nut = null, by = null, byName = 'Someone', causes = [], door = false, ctx = null } = {}) {
    const dish = !sku || !CATALOGUE[sku];
    const gsku = dish ? `leftover:gift-${key || 'food'}` : sku;
    const home = door || atHome(ctx);
    const text = door ? `${byName} left ${name} at his door` : `${byName} gave him ${name}`;
    const ev = emit('giftReceived', t, { actors: ['takeshi', by].filter(Boolean), place: home ? 'home' : act(ctx).place || null, causes, effects: { by, item: key, name, sku: gsku, qty, door, stored: home },
      text, line: `[home] ${text}${home ? `; ${dish || CATALOGUE[gsku]?.storage === 'fridge' ? 'it goes in the fridge' : 'he puts it away'}` : '; he carries it home'}.` });
    if (home) { const it = newItem(gsku, qty, t, { leftover: dish, name: dish ? name : undefined, nut: dish ? nut : undefined, from: byName, ev }); if (dish) it.opened = true; adjustBelief(gsku, qty, t); }
    else (S.giftBag ||= []).push({ sku: gsku, qty, dish, name, nut, from: byName, t: r2(t), ev });
    return { done: true, ev, stored: home };
  }
  function unpackGifts(t) {
    if (!S.giftBag?.length) return;
    for (const g of S.giftBag) { const it = newItem(g.sku, g.qty, t, { leftover: g.dish, name: g.dish ? g.name : undefined, nut: g.dish ? g.nut : undefined, from: g.from, ev: g.ev, boughtT: g.t }); if (g.dish) it.opened = true; adjustBelief(g.sku, g.qty, t); }
    emit('unpacked', t, { place: 'home', text: `put away ${S.giftBag.map((g) => g.name).join(', ')}`, causes: S.giftBag.map((g) => g.ev).filter(Boolean).slice(0, 4) });
    S.giftBag = [];
  }
  /** Something of someone else's he now has (an umbrella, a book): a possession owned by them, with the loan's history. */
  function lendIn(t, { thing, by, byName = 'someone', causes = [], ctx = null } = {}) {
    const wk = thing === 'book' ? 'book' : 'umbrella';
    const id = `borrowed:${thing}-${dayOf(t)}-${S.poss.length}`;
    const name = `${byName}'s ${thing}`;
    const ev = emit('possessionLent', t, { actors: ['takeshi', by].filter(Boolean), place: atHome(ctx) ? 'home' : act(ctx).place || null, causes, effects: { id, thing, from: by, to: 'takeshi' },
      text: `${byName} lent him ${thing === 'book' ? 'a book' : 'an umbrella'}`, line: `[home] ${byName} lends him ${thing === 'book' ? 'a book' : 'an umbrella'}.` });
    S.poss.push({ id, name, kind: thing === 'book' ? 'book' : 'gear', wearKind: wk, owner: by, acquiredT: r2(t), acquired: `lent game day ${dayOf(t)}`, from: byName, price: 0,
      condition: 0.8, broken: null, uses: 0, failAt: cfg.WEAR[wk].failAt, status: thing === 'book' ? 'borrowed' : undefined, borrowed: { from: by, t: r2(t), ev }, history: [{ t: r2(t), what: `lent by ${byName}`, ev, by }] });
    return { done: true, ev, id };
  }
  /** He gives something away or back: food from his stock, or a borrowed thing back to its owner. */
  function giveAway(t, { sku = null, qty = 1, possId = null, to = null, toName = 'someone', causes = [], ctx = null } = {}) {
    if (possId) {
      const p = poss(possId);
      if (!p || p.gone) return { done: false, reason: 'he does not have it' };
      const back = p.owner === to;
      const ev = emit(back ? 'possessionReturned' : 'possessionGiven', t, { actors: ['takeshi', to].filter(Boolean), causes, effects: { id: p.id, to }, text: `${back ? 'gave back' : 'gave'} ${p.name} to ${toName}`, line: `[home] He ${back ? 'gives' : 'gives'} ${toName} ${back ? `back ${p.name.replace(/^.*?'s /, 'the ')}` : p.name}.` });
      possHistory(p, t, back ? `returned to ${toName}` : `given to ${toName}`, { ev, by: to });
      p.gone = { t: r2(t), to, ev };
      return { done: true, ev };
    }
    if (!sku || truthQty(sku) + 1e-6 < qty) return { done: false, reason: `no ${CATALOGUE[sku]?.name || sku || 'food'} at home` };
    const res = take(sku, qty, t, ctx, causes);
    const got = res.got.reduce((a, g) => a + g.qty, 0);
    if (got + 1e-6 < qty) return { done: false, reason: `the ${CATALOGUE[sku]?.name || sku} had gone off` };
    const nm = CATALOGUE[sku]?.name || res.got[0]?.name || sku;
    const ev = emit('foodGiven', t, { actors: ['takeshi', to].filter(Boolean), causes, effects: { sku, qty, to }, text: `gave ${toName} some ${nm}`, line: `[home] He gives ${toName} some ${nm} from his fridge.` });
    return { done: true, ev };
  }
  /** Someone helps (a kept promise): chores (dishes and a wipe-down), carrying groceries (more he can carry on the next
   *  shop within 3 h), or cooking together (a real recipe from what is in the flat; the meal is eaten). */
  function helpWith(t, { what, by = null, byName = 'A friend', causes = [], ctx = null } = {}) {
    if (what === 'chores') {
      const before = { dishes: S.chores.dishes, dirt: S.chores.dirt };
      if (before.dishes < 1 && before.dirt < 0.15) return { done: false, reason: 'nothing to do: the flat is clean' };
      S.chores.dishes = 0; S.chores.dirt = r3(Math.max(0, S.chores.dirt - 0.3)); S.chores.lastDishesT = r2(t);
      const ev = emit('choresHelped', t, { actors: ['takeshi', by].filter(Boolean), place: 'home', causes, effects: { by, dishes: before.dishes, dirt: [before.dirt, S.chores.dirt] }, text: `${byName} helped with the dishes and the cleaning`, line: `[home] ${byName} helps with the dishes and wipes down the kitchen.` });
      return { done: true, ev };
    }
    if (what === 'groceries') {
      S.carryHelp = { by, byName, until: r2(t + 3), kg: 8 };
      const ev = emit('carryHelp', t, { actors: ['takeshi', by].filter(Boolean), causes, effects: { by, kg: 8, until: r2(t + 3) }, text: `${byName} came along to carry the shopping`, line: `[home] ${byName} comes along to help carry the shopping.` });
      return { done: true, ev };
    }
    if (what === 'cook') {
      const rid = Object.keys(RECIPES).find((r) => { const R = RECIPES[r]; return seasonOk(R, t) && (working('gas-stove') || ['onigiri', 'salad', 'toast', 'ochazuke'].includes(r)) && R.ing.every((ing) => ing.opt || ing.any.some((s) => truthQty(s) + 1e-6 >= ing.qty)); });
      if (!rid) return { done: false, reason: 'nothing in the flat to cook' };
      const pend = beginCook(rid, t, ctx);
      if (pend.failed) return { done: false, reason: 'went to cook, but something was missing', ev: pend.ev };
      const ateEv = endCook(rid, pend, t, ctx);
      const ev = emit('cookedTogether', t, { actors: ['takeshi', by].filter(Boolean), place: 'home', causes: [...causes, ateEv].filter(Boolean), effects: { by, recipe: rid }, text: `cooked ${RECIPES[rid].name} with ${byName}`, line: `[home] ${byName} cooks ${RECIPES[rid].name} with him.` });
      return { done: true, ev, recipe: rid };
    }
    return { done: false, reason: `no such help (${what})` };
  }
  /** What he has that can be given (the registry validates against it): food in stock, and his / borrowed things. */
  function haveItem(sku) { return sku ? truthQty(sku) : 0; }
  function borrowedFrom(pid) { return S.poss.filter((p) => p.borrowed && !p.gone && (!pid || p.owner === pid)).map((p) => ({ id: p.id, name: p.name, thing: p.kind === 'book' ? 'book' : 'umbrella', owner: p.owner, t: p.acquiredT })); }

  /** What the world says about the scooter, for other modules (social actions validate against it; the grounding gate). */
  function scooterState() {
    if (!scooterOwned()) return null;
    const sc = S.scooter;
    return { owned: true, broken: sc.broken ? sc.broken.what : null, since: sc.broken?.since ?? null, at: sc.at, ready: !!sc.broken?.ready, pickup: sc.errand?.pickup ? { t: sc.errand.pickup.t } : null, brokeEv: sc.broken?.ev || null };
  }
  /** Every fix or help the scooter (or another possession) has had, with who did it: the record claims are checked against. */
  function repairRecord(id = 'scooter') {
    const p = poss(id); if (!p) return null;
    const lastBreak = [...(p.history || [])].reverse().find((h) => /^breakdown|ran out of petrol/.test(h.what)) || null;
    // petrol mends only an empty tank: a refuel is a fix after 'ran out of petrol', never of an engine
    const fuelBreak = lastBreak && /ran out of petrol/.test(lastBreak.what);
    const fixes = (p.history || []).filter((h) => /^(serviced|repaired|puncture patched|petrol from a can|looked at by)/.test(h.what) || (fuelBreak && /^refuelled/.test(h.what) && h.t >= lastBreak.t))
      .map((h) => ({ t: h.t, what: h.what, by: h.by || (/^serviced/.test(h.what) ? KAZUO : null), fixed: !/^looked at/.test(h.what), ev: h.ev || null }));
    return { id, name: p.name, broken: id === 'scooter' && S.scooter ? (S.scooter.broken ? { what: S.scooter.broken.what, since: S.scooter.broken.since } : null) : (p.broken ? { what: p.broken.why || 'broken', since: p.broken.t } : null), lastBreakT: lastBreak?.t ?? null, fixes };
  }
  function finishService(t, jobs, yen, ws, causes) {
    const sc = S.scooter;
    const r = pay(yen, `scooter: ${jobs.map((j) => j.job).join(', ')}`, ws?.name || "Kazuo's workshop", t, causes, jobs);
    if (!r.ok) return;
    const brokeEv = sc.broken?.ev || null;
    const batteryBefore = sc.batteryNo;
    applyService(sc, cfg, t, jobs);
    if (sc.batteryNo !== batteryBefore) sc.batteryLifeY = r2(rng.normal(cfg.SCOOTER.batteryLifeY, 0.3, 'home', 'scooter', 'battery', sc.batteryNo));
    sc.noticed = {};
    sc.at = ws?.name || 'home';
    sc.parkedT = r2(t); sc.atPos = ws && ws.x != null ? { x: ws.x, z: ws.z } : null;
    const text = `${kazuoName()} did the scooter: ${jobs.map((j) => j.job).join(', ')} (¥${yen.toLocaleString('en-US')}).`;
    const ev = emit('scooterServiced', t, { place: ws?.name || 'home', actors: ['takeshi', 'kazuo'], text, line: `[home] ${text}`, causes: [...causes, ...(brokeEv ? [brokeEv] : []), ...(r.id ? [r.id] : [])], effects: { jobs, yen, odoKm: r2(sc.odoKm) } });
    possHistory(poss('scooter'), t, `serviced: ${jobs.map((j) => j.job).join(', ')}`, { ev, yen, odoKm: r2(sc.odoKm) });
    S.spend.scooter += yen;
    S.scooter.services.push({ t: r2(t), jobs: jobs.map((j) => j.job), yen, odoKm: r2(sc.odoKm) });
    if (S.scooter.services.length > 20) S.scooter.services.shift();
  }
  function endCollect(t, ctx, causes) {
    const sc = S.scooter;
    if (!sc?.broken?.ready) return;
    finishService(t, sc.broken.jobs || [], sc.broken.yen || 0, workshopPlace(), causes);
  }
  function endReplace(pid, t, ctx, causes, place) {
    const p = poss(pid);
    if (!p || !p.broken) return;
    const w = cfg.WEAR[p.wearKind];
    const sh = shops().find((s) => s.name === place) || null;
    const yen = (sh && priceOf(p.wearKind, sh, t)) ?? w.replace;
    const r = pay(yen, w.replaceWhat || `a new ${p.name.replace(/^(a|an|his|the) /, '')}`, place, t, [p.broken.ev, ...causes]);
    if (!r.ok) return;
    replaced(p, t, yen, place || 'a shop', r.id);
  }
  function replaced(p, t, yen, from, payEv) {
    const old = p.broken?.ev;
    p.broken = null; p.condition = 1; p.uses = 0;
    p.failAt = r3(clamp(rng.normal(cfg.WEAR[p.wearKind]?.failAt ?? 0.1, 0.04, 'home', 'failAt', p.id, Math.round(t)), 0.03, 0.3));
    const ev = emit('possessionReplaced', t, { place: from, text: `got ${cfg.WEAR[p.wearKind].replaceWhat || 'a new ' + p.name.replace(/^(a|an|his|the) /, '')}`, line: `[home] He replaced ${p.name} (¥${yen.toLocaleString('en-US')}).`, causes: [old, payEv].filter(Boolean) });
    possHistory(p, t, 'replaced', { ev, yen, from });
    S.spend.household += yen;
  }
  function endOrder(pid, t, causes) {
    const p = poss(pid);
    if (!p || !p.broken) return;
    S.orders.push({ id: pid, orderedDay: dayOf(t), arriveDay: dayOf(t) + 3, yen: cfg.WEAR[p.wearKind].replace, causes: [p.broken.ev, ...causes] });
  }
  function endBorrow(t, causes) {
    const read = new Set(S.poss.filter((p) => p.kind === 'book').map((p) => p.title));
    const cands = cfg.MURAKAMI.filter(([en]) => !read.has(en));
    if (!cands.length) return;
    const [en, ja, pages] = rng.pick(cands, 'home', 'library', dayOf(t));
    const id = `book:lib-${dayOf(t)}`;
    const ev = emit('bookBorrowed', t, { place: 'library', text: `borrowed ${en} (${ja})`, line: `· ${ME} borrows ${en} (${ja}) from the library`, causes });
    S.poss.push({ id, name: `${en} (${ja}), library copy`, kind: 'book', wearKind: 'book', owner: 'library', acquiredT: r2(t), acquired: `borrowed game day ${dayOf(t)}`, from: 'Everland Public Library', price: 0,
      condition: 0.8, broken: null, uses: 0, failAt: 0.01, title: en, author: 'Haruki Murakami', lang: 'ja', pages, page: 0, status: 'reading', loan: { dueDay: dayOf(t) + cfg.LIBRARY_LOAN_DAYS, returned: null },
      history: [{ t: r2(t), what: 'borrowed', ev }] });
  }

  // ------------------------------------------------------------------ tick
  function tick(ctx) {
    if (!S) return;
    const t = ctx.t;
    const dt = Math.max(0, Math.min(ctx.dt ?? (t - S.lastT), 1));
    S.lastT = t;
    if (S.scooter?.errand?.pickup && t >= S.scooter.errand.pickup.t) fetchScooter(t);
    const hd = dayOf(t - cfg.dayStartH);
    if (S.dayDone == null) S.dayDone = hd;
    let guard = 0;
    while (S.dayDone < hd && guard++ < 400) newDay(S.dayDone + 1);
    const home = atHome(ctx), sl = asleep(ctx), w = weatherOf(ctx, t), rain = isRain(w);
    const temp = tempAt(t, ctx);
    S.lastWeather = w;
    // utilities while at home
    S.util.heatOnNow = false;
    if (home && dt > 0) {
      const U = cfg.UTIL;
      S.util.day.homeH = r3((S.util.day.homeH || 0) + dt);
      if (!sl) utilAdd('kWh', U.lightsKWhH * dt);
      if (temp < U.heatBelowC && !sl) {
        S.util.heatOnNow = true;
        S.util.day.heatH = r3((S.util.day.heatH || 0) + dt);
        const kh = S.poss.find((p) => p.kind === 'kerosene-heater' && !p.broken);
        if (kh && truthQty('kerosene') > 0) { takeSilent('kerosene', U.keroseneLH * dt); S.util.day.kero = r3((S.util.day.kero || 0) + U.keroseneLH * dt); }
        else if (working('heater')) { utilAdd('kWh', U.heaterKWhH * dt); wear('heater', dt, t); }
        else if (working('aircon')) utilAdd('kWh', U.acHeatKWhH * dt);
      } else if ((temp > U.coolAboveC && !sl) || (temp > U.sleepCoolAboveC && sl)) {
        if (working('aircon')) { utilAdd('kWh', U.acCoolKWhH * dt); S.util.day.coolH = r3((S.util.day.coolH || 0) + dt); }
      }
      if (S.bag.length && !sl) unpack(t, ctx);
      for (const o of S.orders.slice()) if (dayOf(t) >= o.arriveDay && !sl && hourOf(t) >= 9 && hourOf(t) < 20) {
        const p = poss(o.id);
        const r = pay(o.yen, `cash on delivery: ${p?.name || o.id}`, 'home', t, o.causes);
        if (r.ok && p) replaced(p, t, o.yen, 'delivery', r.id);
        S.orders = S.orders.filter((x) => x !== o);
      }
      // the vase and the bathroom shelf are in plain sight
      if (!sl && t - (S.lastLook.sight || 0) > 6) look(['vase', 'bathroom'], t, 'sight');
    }
    // laundry
    const L = S.laundry;
    if (L.state === 'washing' && t >= L.doneT) { L.state = 'wet'; L.wetSince = r2(L.doneT); }
    if (L.state === 'hung') {
      if (L.hangAt === 'balcony' && rain) {
        if (home && !sl) {
          L.hangAt = 'indoors';
          const text = 'Rain started; he brought the washing in from the balcony.';
          emit('laundryIn', t, { place: 'home', text, line: `· ${ME} brings the washing in from the balcony as the rain starts`, causes: [{ cond: 'weather', value: w }] });
        } else if (!L.soaked) {
          L.soaked = true; L.soakedOnce = true; L.progress = Math.max(0, L.progress - 0.6);
          L.soakEv = emit('laundryRainedOn', t, { place: 'home', perceived: false, text: 'the washing on the balcony got rained on', causes: [{ cond: 'weather', value: w }, { cond: 'away', value: true }] });
        }
      }
      if (L.soaked && home && !sl && L.hangAt === 'balcony') {
        L.hangAt = 'indoors'; L.soaked = false;
        const text = 'The washing on the balcony was soaked; he hung it up again indoors.';
        emit('laundryFoundWet', t, { place: 'home', text, line: `[home] ${text}`, causes: [L.soakEv] });
      }
      if (!(L.hangAt === 'balcony' && rain)) L.progress = r3(L.progress + dt / dryHours(t, ctx, L.hangAt));
      if (L.hangAt === 'balcony' && home && sl && L.progress < 1) { L.hangAt = 'indoors'; }   // in before bed
      if (L.progress >= 1) { L.state = 'dry'; L.dryT = r2(t); }
    }
    // rubbish: the bin overflows and smells in warm weather
    if (S.rubbish.burnable > cfg.RUBBISH.bagL && temp > 18 && home && !S.cues.some((c) => c.key === 'bin' && c.until > t)) {
      S.cues.push({ key: 'bin', t: r2(t), until: t + 12, text: 'the kitchen bin is overflowing and starting to smell' });
    }
    if (S.cues.length) S.cues = S.cues.filter((c) => c.until > t).slice(-8);
  }

  // ------------------------------------------------------------------ onEvent
  function onEvent(ev, ctx) {
    if (!S || !ev) return;
    const key = ev.id || `${ev.type}|${ev.t ?? ctx?.t}|${ev.minutes ?? ''}|${ev.to ?? ''}|${ev.kind ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    S.seen.push(key);
    if (S.seen.length > cfg.caps.seen) { const drop = S.seen.splice(0, S.seen.length - cfg.caps.seen); for (const d of drop) seen.delete(d); }
    const t = ev.t ?? ctx?.t ?? S.lastT;
    if (ev.type === 'rode' && (ev.vehicle === 'scooter' || !ev.vehicle)) { onRide({ ...ev, t }, ctx); return; }
    if (ev.type === 'readBook' && Number.isFinite(ev.minutes)) { readPages(ev.minutes, t, ctx, ev.place || 'out', ev.id ? [ev.id] : []); return; }
    if (ev.type === 'activityStart') { S.actStart = { t: r2(t), kind: ev.kind, place: ev.place, note: ev.note || ev.intent || null }; return; }
    if (ev.type === 'activityEnd') {
      const st = S.actStart;
      const note = String(ev.note || ev.intent || st?.note || '');
      // the mind's plan block says he reads there: pages advance for the time he sat (cafés, park, home)
      if (st && /read|murakami|book|pages/i.test(note) && !/vinyl notes|liner notes|magazine/i.test(note)) readPages(Math.round((t - st.t) * 60), t, ctx, st.kind === 'home' ? 'home' : 'out', ev.id ? [ev.id] : []);
      S.actStart = null;
      return;
    }
    if (ev.type === 'arrived') noteWalk(ev, t);
    if (ev.type === 'arrived' && /home/i.test(String(ev.place || '')) && S.bag.length) { unpack(t, ctx); }
    if (ev.type === 'arrived' && /home/i.test(String(ev.place || '')) && S.giftBag?.length) unpackGifts(t);
  }

  // ------------------------------------------------------------------ perception / prompt card
  const fmtQty = (sku, q) => {
    const c = CATALOGUE[sku];
    if (!c) return sku.startsWith('leftover:') ? `leftover ${S.inv.items.find((i) => i.sku === sku)?.name || ''} (${Math.round(q)})` : sku;
    if (c.unit === 'g' || c.unit === 'ml') return `${c.name} (${q >= 1000 ? (q / 1000).toFixed(1) + (c.unit === 'g' ? ' kg' : ' L') : Math.round(q) + ' ' + c.unit})`;
    return `${c.name}${q > 1.01 ? ` ×${Math.round(q)}` : ''}`;
  };
  function perception(ctx) {
    if (!S) return { facts: [], cues: [] };
    const t = ctx.t;
    const facts = [], cues = [];
    const home = atHome(ctx);
    const food = Object.entries(S.belief).filter(([s]) => { const st = storageOfSku(s); return st === 'fridge' || st === 'freezer' || st === 'pantry'; });
    if (home) {
      facts.push(food.length ? `In my kitchen (as far as I know): ${food.slice(0, 10).map(([s, b]) => fmtQty(s, b.qty)).join(', ')}` : 'My fridge is close to empty, as far as I know.');
      if (S.chores.dishes > 0) facts.push(`${S.chores.dishes} dishes in the sink`);
      const L = S.laundry;
      facts.push(`Clean outfits left: ${L.clean}; laundry basket: ${L.dirty}${L.state !== 'idle' ? `; washing ${L.state === 'washing' ? 'in the machine' : L.state === 'wet' ? 'done, waiting to be hung' : L.state === 'hung' ? `hanging ${L.hangAt === 'balcony' ? 'on the balcony' : 'indoors'}` : 'dry, to take in'}` : ''}`);
      if (S.chores.dirt > 0.6) cues.push('the flat looks dusty and the floor feels gritty');
      if (!fridgeWorks()) cues.push('the fridge has gone quiet; it is not humming');
      for (const p of S.poss) if (p.broken && p.owner !== 'library' && p.id !== 'scooter') cues.push(`${p.name} is broken`);
      for (const [sku] of Object.entries(cfg.CONSUME)) if (truthQty(sku) <= 1e-6) cues.push(`out of ${CATALOGUE[sku].name}`); else if (truthQty(sku) <= (CATALOGUE[sku].lowAt ?? 0)) cues.push(`nearly out of ${CATALOGUE[sku].name}`);
      const kinds = collectionKinds(t), h = hourOf(t);
      for (const k of kinds) if (h < cfg.RUBBISH.deadlineH && binLoad(k) > 0.2 && S.rubbish.outDay?.[k] !== dayOf(t)) cues.push(`today is ${k === 'cans' ? 'cans-and-bottles' : k} rubbish day (out by 8:30)`);
      const tom = collectionKinds(t + 24);
      if (h >= 17 && tom.length) facts.push(`Tomorrow is ${tom.join(' and ')} rubbish day`);
      if (S.laundry.soaked && S.laundry.hangAt === 'balcony') cues.push('the washing on the balcony is soaked');
    } else {
      const low = (S.list || []).slice(0, 6).map((x) => CATALOGUE[x.sku].name);
      if (low.length) facts.push(`I think I need: ${low.join(', ')}`);
    }
    if (S.bag.length) facts.push(`Carrying shopping: ${S.bag.map((b) => CATALOGUE[b.sku].name).slice(0, 5).join(', ')}`);
    const b = currentBook();
    if (b) facts.push(`Reading ${b.title || 'a Murakami novel'}: page ${b.page} of ${b.pages}`);
    if (scooterOwned()) {
      const sc = S.scooter;
      if (sc.broken) facts.push(sc.broken.at === 'workshop' ? `My scooter is at ${kazuoName()}'s workshop${sc.broken.ready ? ' and ready to collect' : ''}` : `My scooter is broken down (${sc.broken.what === 'fuel' ? 'out of petrol' : sc.broken.what}) at ${sc.broken.at || 'the roadside'}`);
      else if (sc.fuelBelief != null) facts.push(`Scooter fuel gauge last read ${sc.fuelBelief === 0 ? 'empty' : sc.fuelBelief === 1 ? 'full' : `about ${Math.round(sc.fuelBelief * 4)}/4`}`);
      if (sc.broken && sc.errand?.pickup) facts.push(`${kazuoName()} is coming with his van for the scooter ${dayOf(sc.errand.pickup.t) === dayOf(t) ? 'today' : `on ${DOWN[dateAt(sc.errand.pickup.t).dow]}`} (around ${hhmmOf(sc.errand.pickup.t)})`);
      if (sc.broken && !sc.errand?.pickup && sc.broken.at !== 'workshop') { const last = (poss('scooter')?.history || []).filter((h) => /^looked at by/.test(h.what)).at(-1); if (last && last.t >= sc.broken.since) facts.push(`${last.what.replace(/^looked at by (.*) \(needs the workshop\)$/, '$1')} looked at the scooter; it needs the workshop`); }
      for (const n of Object.keys(sc.noticed || {})) cues.push(n);
    }
    for (const c of S.cues) if (!home && c.key === 'bin') continue; else cues.push(c.text);
    for (const bl of S.bills) if (!bl.paid && !bl.handedToEconomy) facts.push(`Unpaid: ${bl.what} ¥${bl.amount} (due day ${bl.dueDay})`);
    return { facts: facts.slice(0, 8), cues: [...new Set(cues)].slice(0, 6) };
  }
  function promptCard(ctx, purpose) {
    if (!S) return '';
    const t = ctx.t;
    const parts = [];
    const food = Object.entries(S.belief).filter(([s]) => ['fridge', 'freezer'].includes(storageOfSku(s))).map(([s, b]) => fmtQty(s, b.qty));
    parts.push(food.length ? `Fridge (I think): ${food.slice(0, 5).join(', ')}.` : 'Fridge is nearly empty, I think.');
    if (S.list.length) parts.push(`Need: ${S.list.slice(0, 5).map((x) => CATALOGUE[x.sku].name).join(', ')}.`);
    const L = S.laundry;
    if (L.clean <= 2) parts.push(`Only ${L.clean} clean outfits left.`);
    if (S.chores.dishes >= 5) parts.push(`${S.chores.dishes} dishes waiting.`);
    const tom = collectionKinds(t + 24);
    if (tom.length && purpose !== 'chat') parts.push(`Tomorrow: ${tom.join('/')} rubbish.`);
    if (scooterOwned()) {
      const sc = S.scooter;
      if (sc.broken) parts.push(`Scooter: ${sc.broken.at === 'workshop' ? `at Kazuo's${sc.broken.ready ? ', ready' : ''}` : `broken down (${sc.broken.what})${sc.errand?.pickup ? `; Kazuo fetches it ${dayOf(sc.errand.pickup.t) === dayOf(t) ? 'today' : DOWN[dateAt(sc.errand.pickup.t).dow]}` : ''}`}.`);
      else if (Object.keys(sc.noticed || {}).length) parts.push(`Scooter: ${Object.keys(sc.noticed)[0]}.`);
    }
    const b = currentBook();
    if (b && purpose !== 'decide') parts.push(`Reading ${b.title || 'Murakami'}, p.${b.page}/${b.pages}.`);
    let s = parts.join(' ');
    if (s.length > 400) s = s.slice(0, 397) + '…';
    return s;
  }
  function options(ctx) {
    if (!S) return [];
    try { return [...(atHome(ctx) && !asleep(ctx) ? homeOptions(ctx) : []), ...awayOptions(ctx), ...errandOptions(ctx)]; } catch (e) { return []; }
  }

  // ------------------------------------------------------------------ observe (full truth, observer only)
  function observe() {
    if (!S) return null;
    const t = S.lastT;
    const byStorage = {};
    for (const it of S.inv.items) {
      (byStorage[it.storage] = byStorage[it.storage] || []).push({
        id: it.id, sku: it.sku, name: itemName(it), qty: it.qty, unit: it.unit, boughtT: it.boughtT, from: it.from,
        label: it.labelT == null ? null : { kind: it.labelKind, t: it.labelT, date: dateAt(it.labelT).date }, spoilT: it.spoilT, spoiled: isSpoiled(it, t),
        hoursLeft: r2(it.spoilT - t), opened: it.opened, frozen: !!it.frozen, believed: !!S.belief[it.sku],
      });
    }
    const truthBySku = {};
    for (const it of S.inv.items) truthBySku[it.sku] = r3((truthBySku[it.sku] || 0) + it.qty);
    const beliefDiff = [];
    for (const sku of new Set([...Object.keys(truthBySku), ...Object.keys(S.belief)])) {
      const tq = truthBySku[sku] || 0, bq = S.belief[sku]?.qty || 0;
      const spoiled = S.inv.items.filter((i) => i.sku === sku && isSpoiled(i, t)).reduce((a, i) => a + i.qty, 0);
      if (Math.abs(tq - bq) > 1e-3 || spoiled > 0) beliefDiff.push({ sku, truth: tq, belief: bq, spoiledTruth: r3(spoiled) });
    }
    const low = Object.keys(CATALOGUE).filter((s) => truthBySku[s] != null && truthBySku[s] <= (CATALOGUE[s].lowAt ?? -1));
    const sc = S.scooter;
    return {
      schema: SCHEMA, t: r2(t), district: S.district, seededAt: S.seededAt, seedNotes: S.seedNotes,
      inventory: byStorage, belief: S.belief, beliefVsTruth: beliefDiff, runningLow: low, forgotten: S.forgot.slice(-10),
      shoppingList: S.list, trips: S.trips.slice(-15), bag: S.bag,
      waste: { total: S.wasteTot, recent: S.waste.slice(-20) }, ateSpoiled: S.ateSpoiled.slice(-10),
      cooking: { skill: S.cook.skill, practice: S.cook.practice, recent: S.cook.log.slice(-10), menu: menu(t), cookRate14: r2(cookRate(t)) },
      laundry: S.laundry, chores: S.chores,
      rubbish: { bins: { burnable: S.rubbish.burnable, plastic: S.rubbish.plastic, cans: S.rubbish.cans, bottles: S.rubbish.bottles }, missed: S.rubbish.missed, recentOut: S.rubbish.out.slice(-8), calendar: rubbishCalendar(t), plan: rubbishPlan(S.district) },
      utilities: { today: S.util.day, months: S.util.months, estBills: S.util.months.map((m) => ({ month: m.month, yen: Math.round(cfg.UTIL.tariff.base + m.kWh * cfg.UTIL.tariff.kWh + m.gasM3 * cfg.UTIL.tariff.gasM3 + m.waterM3 * cfg.UTIL.tariff.waterM3) })) },
      possessions: S.poss.map((p) => ({ ...p })),
      scooter: sc ? {
        odoKm: r2(sc.odoKm), odoNote: sc.odoNote, fuelL: sc.fuelL, tankL: cfg.SCOOTER.tankL, kmPerL: sc.kmPerL, rangeKm: Math.round(sc.fuelL * sc.kmPerL),
        oil: { kmSince: r2(sc.odoKm - sc.lastOilKm), daysSince: r2((t - sc.lastOilT) / 24), overdue: r2(oilOverdue(sc, cfg, t)) },
        tyres: { front: r2(sc.tyreF), rear: r2(sc.tyreR) }, brakes: r2(sc.brakes), battery: { health: r2(batteryHealth(sc, t, 15)), ageY: r2((t - sc.batteryT) / 24 / 365), lifeY: sc.batteryLifeY, kickStart: sc.kick },
        fees: scooterFeeDates(t),
        rides: sc.rides, rainKm: sc.rainKm, broken: sc.broken, at: sc.at, noticed: sc.noticed || {}, services: sc.services, risk: scooterRisk({ t }), usable: scooterUsable(),
      } : null,
      bills: S.bills, orders: S.orders, spend: { ...S.spend, noEconomy: S.spentNoEcon },
      reading: { current: currentBook() ? { id: currentBook().id, title: currentBook().title, page: currentBook().page, pages: currentBook().pages } : null, recent: S.readLog.slice(-10) },
    };
  }

  // ------------------------------------------------------------------ load / serialize / migrate
  function fresh(mind, t) {
    const seeded = seedHome(mind, t, rng, cfg);
    const st = {
      schema: SCHEMA, seededAt: r2(t), seedNotes: seeded.notes,
      district: deps.town?.resident?.home?.district || 'Kita Residential',
      likesTobacco: /cigarette/i.test((mind?.identity?.likes || []).join(' ')),
      inv: { next: 0, items: [] }, belief: {}, list: [], bag: [], trips: [], lastTripEv: null,
      waste: [], wasteTot: { count: 0, kcal: 0, yen: 0 }, ateSpoiled: [], forgot: [], usage: {}, lastLook: {},
      cook: { skill: cfg.cook.seedSkill, practice: { asagohan: 10, teishoku: 6, instantRamen: 10, yakisoba: 3, toast: 6 }, log: [],
        seedReason: 'log: "Just rice and miso", "Just rice and fish. Simple.", "make a quick ramen on the stove", "A quick stir-fry", bread breakfasts' },
      chores: { dishes: 0, dirt: 0.3, lastCleanT: null, lastDishesT: null, cleans: [] },
      laundry: { clean: cfg.LAUNDRY.seedClean, dirty: cfg.LAUNDRY.outfits - cfg.LAUNDRY.seedClean, towelsClean: cfg.LAUNDRY.seedTowelsClean, towelsDirty: cfg.LAUNDRY.towels - cfg.LAUNDRY.seedTowelsClean,
        state: 'idle', load: { o: 0, tw: 0 }, doneT: null, wetSince: null, hangAt: null, progress: 0, soaked: false, rewore: 0, washes: [], lastWashT: null,
        seedReason: 'log (the day before migration): "goes home for 4.0 h (Rest, laundry, quiet)": the basket is nearly empty' },
      rubbish: { burnable: 4, plastic: 3, cans: 0, bottles: 0, missed: {}, outDay: {}, out: [] },
      util: { day: { kWh: 0, gas: 0, water: 0, kero: 0, heatH: 0, coolH: 0, homeH: 0 }, months: [], heatOnNow: false },
      poss: seeded.poss, scooter: null, bills: [], orders: [], readLog: [], cues: [],
      spend: { groceries: 0, flowers: 0, scooter: 0, household: 0 }, spentNoEcon: 0,
      pending: null, seen: [], dayDone: null, lastT: t, actStart: null, meals: [], lastRide: null, giftBag: [],
    };
    S = st;
    for (const x of seeded.inv) {
      const it = newItem(x.sku, x.qty, x.boughtT, { boughtT: x.boughtT });
      it.seed = x.reason;
      const c = CATALOGUE[x.sku];
      if (x.qty < c.pack) { it.opened = true; it.openedT = it.boughtT; if (c.opened) it.spoilT = r2(Math.min(it.spoilT, it.boughtT + (c.opened * 24) / spoilFactor(it.storage, x.boughtT))); }
    }
    for (const it of S.inv.items) setBelief(it.sku, truthQty(it.sku), t, it.labelT);
    const sp = poss('scooter');
    if (sp) { S.scooter = newScooter(cfg, sp.acquiredT, rng); S.scooter.purchaseT = sp.acquiredT; S.scooter.services = []; S.scooter.noticed = {}; }
    buildList(t);
    S.dayDone = dayOf(t - cfg.dayStartH);
    emit('homeSeeded', t, { place: 'home', perceived: false, text: 'home module seeded at migration', causes: [{ cond: 'migration', notes: seeded.notes.length }], effects: { possessions: S.poss.length, items: S.inv.items.length } });
  }
  function migrate(old) {
    const st = { ...old };
    if (!st.schema) st.schema = 1;
    st.giftBag ||= [];   // food someone gave him while he was out (social actions), put away when he gets home
    // future schema steps go here (idempotent)
    st.schema = SCHEMA;
    return st;
  }
  function load(saved, ctx) {
    const t = ctx?.t ?? 0;
    if (saved && typeof saved === 'object' && saved.inv) {
      S = migrate(saved);
      try { lastMindPlaces = (ctx?.mind || deps.mindView?.())?.places || null; } catch { lastMindPlaces = null; }
      seen.clear();
      for (const k of S.seen || []) seen.add(k);
      return;
    }
    const mind = ctx?.mind || (typeof deps.mindView === 'function' ? deps.mindView() : null) || {};
    lastMindPlaces = mind.places || null;
    fresh(mind, t);
  }
  function serialize() { return JSON.parse(JSON.stringify(S)); }

  // ------------------------------------------------------------------ public
  return {
    name: 'home',
    load, serialize, tick, onEvent, perception, promptCard, options, begin, end, observe,
    // for other modules
    scooterUsable, scooterRisk,
    // the scooter as the world knows it (social actions validate against it; the grounding gate checks claims of repairs)
    scooterState: () => (S ? scooterState() : null),
    repairRecord: (id) => (S ? repairRecord(id) : null),
    // what a conversation can turn into (social/actions.mjs): a friend's help, Kazuo's van, his own intention
    scooterHelp: (o = {}) => (S ? friendHelp(o.t ?? S.lastT, o) : { done: false, reason: 'not loaded' }),
    arrangePickup: (o = {}) => (S ? arrangePickup(o.t ?? S.lastT, o.causes || [], { via: o.via || 'chat', by: o.by || 'takeshi' }) : null),
    noteRepairIntent: (o = {}) => (S ? noteRepairIntent(o.t ?? S.lastT, o) : null),
    // what people bring, lend, take back and help with (social/actions.mjs): each returns { done, ev, reason? }
    receiveGift: (o = {}) => (S ? receiveGift(o.t ?? S.lastT, o) : { done: false, reason: 'not loaded' }),
    lendIn: (o = {}) => (S ? lendIn(o.t ?? S.lastT, o) : { done: false, reason: 'not loaded' }),
    giveAway: (o = {}) => (S ? giveAway(o.t ?? S.lastT, o) : { done: false, reason: 'not loaded' }),
    helpWith: (o = {}) => (S ? helpWith(o.t ?? S.lastT, o) : { done: false, reason: 'not loaded' }),
    haveItem: (sku) => (S ? haveItem(sku) : 0),
    borrowedFrom: (pid) => (S ? borrowedFrom(pid) : []),
    choresState: () => (S ? { dishes: S.chores.dishes, dirt: S.chores.dirt } : null),
    // OTC medicine (body care.mjs): has(id) = he believes there is a dose in the cabinet; take(id) uses one; add(id, n) puts
    // the rest of a pharmacy pack away (catalogue skus = the body's MEDS ids)
    has: (id) => !!S && !!CATALOGUE[id]?.med && believe(id, S.lastT) >= 1 && truthQty(id) >= 1,
    take: (id, ctx) => { if (!S || !CATALOGUE[id]?.med || truthQty(id) < 1) return false; take(id, 1, ctx?.t ?? S.lastT, ctx, [{ cond: 'medicine', id }]); return true; },
    add: (id, qty = 1, o = {}) => { if (!S || !CATALOGUE[id]?.med || !(qty > 0)) return false; const t = o.t ?? S.lastT; newItem(id, qty, t, { from: 'pharmacy', ev: o.cause || null }); setBelief(id, truthQty(id), t); return true; },
    stock: (id) => (S ? truthQty(id) : 0),
    readPages: (minutes, ctx, place, causes) => readPages(minutes, ctx?.t ?? S.lastT, ctx, place, causes),
    believedStock: () => ({ ...S.belief }), shoppingList: () => S.list.slice(),
    hasFood: () => Object.keys(S.belief).some((s) => ['fridge', 'freezer', 'pantry'].includes(storageOfSku(s)) && !CATALOGUE[s]?.tags?.includes('seasoning')),
    possessions: () => S.poss.filter((p) => !p.gone).map(({ id, name, kind, condition, broken }) => ({ id, name, kind, condition, broken: !!broken })),
    utilities: () => ({ today: { ...S.util.day }, months: S.util.months.slice() }),
    rubbishDays: (t, days) => rubbishCalendar(t ?? S.lastT, days),
    _state: () => S,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Interfaces this module expects from its neighbours (all optional; fallbacks in brackets):
//   economy.shops() → [{ id, name, kind: supermarket|konbini|drugstore|fish|bakery|florist|petrol|workshop|homecentre|
//                        electronics|library|post|tobacco, x, z, hours?: [open, close, closedDow[]] }]
//                     [places-extra.json, then town.json shops]
//   economy.isOpen(placeId, t) → boolean                                [CONFIG.SHOP_HOURS by kind]
//   economy.price(sku, placeId, t) → yen per pack | null (not sold)      [catalogue price × shop-kind markup]
//                     skus: catalogue keys, 'petrol' (per litre), and possession wear kinds for replacements
//   economy.pay({ amount, what, place, items, causes, t, by:'home' }) → { ok, id? } | true | false
//                     [recorded in state.spentNoEcon + a 'homeSpend' event]
//   economy.recordUsage({ day, month, kWh, gasM3, waterM3, keroseneL, causes }) once per game day (bill drivers)
//   economy.bill({ id, what, amount, dueDay, causes })   scooter insurance / tax   [paid via 'paybill:<id>' option]
//   climate.at(t) → { tempC, state }                                     [ctx.weather, then Uwajima normals]
//   social.get('kazuo') → { name }                                       ['Kazuo']
// Events emitted (all with causes): ate, ateSpoiled, drank, smoked, listened, cooked, cookFailed, foodWaste, shopped,
//   shopFailed, unpacked, ranOut, laundryStarted, laundryIn, laundryRainedOn, laundryFoundWet, laundrySour, rubbishOut,
//   possessionBroke, possessionReplaced, bookFinished, bookBorrowed, billArrived, refuelled, scooterBatteryWeak,
//   scooterOutOfFuel, scooterBreakdown, scooterInWorkshop, scooterServiced, scooterChecked, homeSpend, homeSeeded.
