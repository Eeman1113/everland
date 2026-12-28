// Test/dev shims for the core services (rng, events, store, calendar), used only when server/life/core is absent.
// They follow CONTRACT.md: FNV-1a keyed rng, an append-only event log, an atomic JSON store with .jsonl appends.
import fs from 'node:fs';
import path from 'node:path';
import { fnv } from './text.mjs';
import { at } from './dates.mjs';

/**
 * The real core services when server/life/core exists, else shims. → { make(dir) → { rng, store, events, calendar }, real }
 * `events.list` records every emit (also with the real store) so tests can compare streams.
 */
export async function loadCore() {
  const core = {};
  const base = new URL('../core/', import.meta.url);
  for (const n of ['rng', 'events', 'store', 'calendar']) { try { core[n] = await import(new URL(`${n}.mjs`, base)); } catch { /* absent */ } }
  const real = { rng: !!core.rng?.createRng, store: !!core.store?.lifeStore, events: !!core.events?.createEvents, calendar: !!core.calendar?.createCalendar };
  function make(dir) {
    const rng = real.rng ? core.rng.createRng('everland') : shimRng('everland');
    const store = real.store ? core.store.lifeStore(dir) : shimStore(dir);
    const inner = real.events ? core.events.createEvents({ dir }) : null;
    const list = [];
    const events = inner ? { ...inner, list, emit: (ev) => { const id = inner.emit(ev); list.push({ id, ...ev }); return id; } } : shimEvents();
    const calendar = real.calendar ? core.calendar.createCalendar() : shimCalendar();
    return { rng, store, events, calendar };
  }
  return { make, real };
}

export function shimRng(seed = 'life') {
  const u = (...k) => parseInt(fnv(`${seed}|${k.join('|')}`), 16) / 2 ** 32;
  return { u, draw: (p, ...k) => u(...k) < p, pick: (a, ...k) => a[Math.floor(u(...k) * a.length)], normal: (mu, sd, ...k) => { const a = Math.max(1e-12, u(...k, 'a')), b = u(...k, 'b'); return mu + sd * Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); } };
}

export function shimStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const f = (n, ext) => path.join(dir, `${n}.${ext}`);
  return {
    dir,
    read(n) { try { return JSON.parse(fs.readFileSync(f(n, 'json'), 'utf8')); } catch { return null; } },
    write(n, obj) { const p = f(n, 'json'); const tmp = `${p}.tmp`; fs.writeFileSync(tmp, JSON.stringify(obj)); if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.prev`); fs.renameSync(tmp, p); },
    append(n, obj) { fs.appendFileSync(f(n, 'jsonl'), JSON.stringify(obj) + '\n'); },
    lines(n) { try { return fs.readFileSync(f(n, 'jsonl'), 'utf8').split('\n').filter(Boolean); } catch { return []; } },
  };
}

export function shimEvents() {
  const list = []; let seq = 0;
  return {
    list,
    emit(ev) { const id = `ev${++seq}`; list.push({ id, ...ev }); return id; },
    get: (id) => list.find((e) => e.id === id) || null,
    recent: ({ type, since, limit = 200 } = {}) => list.filter((e) => (!type || e.type === type) && (since == null || e.t >= since)).slice(-limit),
  };
}

export function shimCalendar() { return { at: (t) => at(t) }; }

// ------------------------------------------------------------------ a deterministic life to run memory against
const WORK = new Set([1, 2, 4, 5, 6]);
const h01 = (...k) => parseInt(fnv(k.join('|')), 16) / 2 ** 32;
/** Where he is and who is around at game time t (a plain weekly routine, as the forensics found it). */
export function routineAt(t) {
  const day = Math.floor(t / 24) + 1, dow = day % 7, h = ((t % 24) + 24) % 24;
  const wx = h01('wx', day, Math.floor(h / 6)); const weather = wx < 0.3 ? 'rain' : wx < 0.6 ? 'cloudy' : 'clear';
  const vinyl = h01('vinyl', day) < 0.35;
  let a;
  if (WORK.has(dow)) {
    if (h < 5.83 || h >= 23) a = { kind: 'sleep', place: 'home', placeId: 'home' };
    else if (h < 6.5) a = { kind: 'home', place: 'home', placeId: 'home' };
    else if (h < 7) a = { kind: 'eat', place: 'Izakaya Tsuki', placeId: 'eat:Izakaya Tsuki' };
    else if (h < 16) a = { kind: 'work', place: 'Ramen Hoshi', placeId: 'work', present: ['Omar Takahashi', 'Lena Watanabe', ...(h >= 12 ? ['Takumi Hayashi'] : [])] };
    else if (h < 18.5) a = { kind: 'bench', place: 'Sakura Linear Park', placeId: 'bench' };
    else if (h < 19.5) a = { kind: 'eat', place: 'Izakaya Tsuki', placeId: 'eat:Izakaya Tsuki', present: ['Tomas Suzuki'] };
    else a = { kind: 'home', place: 'home', placeId: 'home', sceneCues: vinyl ? ['music:vinyl', 'music:jazz'] : [] };
  } else {
    if (h < 8 || h >= 23) a = { kind: 'sleep', place: 'home', placeId: 'home' };
    else if (h < 10) a = { kind: 'home', place: 'home', placeId: 'home' };
    else if (h < 12) a = { kind: 'river', place: 'Kawa River', placeId: 'river' };
    else if (h < 13.5) a = { kind: 'cafe', place: 'Kissa Komorebi', placeId: 'cafe:Kissa Komorebi', present: ['Maya Ito'] };
    else if (h < 16) a = { kind: 'shop', place: 'Sakana-ya Umi', placeId: 'shop:Sakana-ya Umi', present: ['Ren Mori'] };
    else a = { kind: 'home', place: 'home', placeId: 'home', sceneCues: vinyl ? ['music:vinyl', 'music:jazz'] : [] };
  }
  return { day, dow, h, weather, activity: { state: a.kind === 'sleep' ? 'sleeping' : 'activity', kind: a.kind, place: a.place, placeId: a.placeId, indoors: a.kind !== 'river' && a.kind !== 'bench' }, present: a.present || [], sceneCues: a.sceneCues || [] };
}

/**
 * Run memory through `days` game days from t0 (ticks of dt game h), with the events and memories the Mind would add,
 * and a nightly reflection. Returns { recallsPerDay, tickMs: [..], sizes: [..] }.
 */
export function runSim(m, { t0, days = 30, dt = 1 / 30, reflect = true, onDay = null } = {}) {
  const out = { recallsPerDay: {}, tickMs: [], sizes: [], recalls: [] };
  const end = t0 + days * 24;
  let lastPlace = null, lastDay = null, evN = 0;
  for (let t = t0; t < end; t += dt) {
    const r = routineAt(t);
    const ctx = { t, dt, weather: r.weather, activity: r.activity, present: r.present, sceneCues: r.sceneCues, mind: {} };
    if (r.activity.place !== lastPlace) {
      lastPlace = r.activity.place;
      if (r.activity.kind !== 'sleep') m.onEvent({ id: `sim${++evN}`, type: 'arrived', t, place: r.activity.place }, ctx);
      if (r.activity.kind === 'eat') m.onEvent({ id: `sim${++evN}`, type: 'paid', t, amount: r.activity.place === 'Izakaya Tsuki' ? 1070 : 1280, place: r.activity.place }, ctx);
      if (r.activity.kind !== 'sleep' && r.activity.kind !== 'work') m.add({ t: +t.toFixed(3), k: 'act', text: `Went to ${r.activity.place === 'home' ? 'home' : r.activity.place}.`, imp: 2, where: r.activity.place }, ctx);
    }
    const day = r.day;
    if (day !== lastDay) { lastDay = day; onDay?.(day, t); }
    if (r.activity.kind === 'work' && Math.abs(r.h - 13) < dt / 2) {
      const who = h01('chat', day) < 0.5 ? 'Omar Takahashi' : 'Lena Watanabe';
      m.add({ t: +t.toFixed(3), k: 'chat', text: `Talked with ${who} at Ramen Hoshi. I: "${['Busy one', 'Rain again', 'Broth smells good', 'Long day'][Math.floor(h01('line', day) * 4)]}, huh?" ${who.split(' ')[0]}: "Yeah."`, imp: 4, who: [], where: 'Ramen Hoshi', people: [who] }, ctx);
      m.onEvent({ id: `sim${++evN}`, type: 'chatEnd', t, name: who }, ctx);
    }
    if (r.activity.kind === 'work' && Math.abs(r.h - 15.9) < dt / 2) m.onEvent({ id: `sim${++evN}`, type: 'earned', t, amount: 9900 }, ctx);
    if (reflect && Math.abs(r.h - 22.8) < dt / 2) {
      const pick = (arr, k) => arr[Math.floor(h01(k, day) * arr.length)];
      const j = {
        journal: `${pick(['The shift went quickly', 'My back aches a little tonight', 'Omar laughed at the napkins', 'Lena tried a new miso batch', 'The tram was late again'], 'j1')}. ${pick(['I ate at Izakaya Tsuki', 'Tomas gave me extra pickles', 'I sat in Sakura Linear Park for a while', 'I counted my change twice'], 'j2')}. ${pick(['Tomorrow I want to walk by the river', 'I should call Keiko soon', 'The jazz record sounded warm', 'Day ' + day + ' felt like a good one'], 'j3')}.`,
        day_summary: `Day ${day}: ${WORK.has(r.dow) ? 'a shift at Ramen Hoshi' : 'a day off'}.`,
        insights: [{ text: pick(['Small rituals protect my peace', 'Talking to Omar makes the shift lighter', 'I like the quiet of the river', 'Money steadies me more than I admit'], 'ins'), importance: 6 }],
        story: 'I left Nagoya for Everland and work the counter at Ramen Hoshi.',
      };
      m.addReflection(j, ctx);
    }
    const a = performance.now();
    m.tick(ctx);
    out.tickMs.push(performance.now() - a);
    const s = m._debug.state().recall.log.at(-1);
    if (s && s.t === +t.toFixed(3)) { out.recalls.push(s); out.recallsPerDay[day] = (out.recallsPerDay[day] || 0) + 1; }
    if (Math.abs(r.h - 12) < dt / 2) out.sizes.push({ t, ...m.size });
  }
  return out;
}
