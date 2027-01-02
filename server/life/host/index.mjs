// =====================================================================================================
// server/life/host: wires the Persistent Life subsystems (core, economy, body, home, social, psyche, memory, wander) into the
// live resident (server/resident-server.mjs → src/mind/Mind.js + server/abstract-body.mjs). See README.md here.
//
//   const host = createHost({ brainDir, town, body, mind, log, chat, paths });   // after mind.restore(saved)
//   body.attachLife(host); mind.attachLife(host.mindApi);                        // before mind.init(): the catch-up's
//                                                                                // money already reaches the economy
//   loop:  host.tick()  (cheap; runs the modules every CONFIG.tickH game hours)
//   save:  host.save()  (each module → <BRAIN_DIR>/life/<name>.json, atomic)
//
// The host owns no life state of its own beyond a small `host.json` (failed-option cooldowns, the last proposals
// applied). Everything else is in the modules' files. Nothing here calls Math.random or the LLM on its own initiative.
// =====================================================================================================
import fs from 'node:fs';
import path from 'node:path';
import { createLife, CONFIG as CORE } from '../core/index.mjs';
import { createEconomy } from '../economy/index.mjs';
import { isOpen as placeOpen } from '../economy/places.mjs';
import { createBody } from '../body/index.mjs';
import { createHome } from '../home/index.mjs';
import { createSocial } from '../social/index.mjs';
import { createPsyche } from '../psyche/index.mjs';
import { createMemory } from '../memory/index.mjs';
import { createWander } from '../wander/index.mjs';

export const CONFIG = {
  tickH: 0.033,                  // modules tick every ~2 game minutes (≈ 1 s real at the live pace)
  failCooldownH: 0.5,            // an option whose begin() refused is hidden this long (no tight retry loops)
  lateArriveH: 23, earlyH: 5,    // an errand must get him there between 05:00 and 23:00 the same day (trips are physical)
  ORDER: ['economy', 'body', 'home', 'social', 'psyche', 'memory', 'wander'],   // hub registration and load order (wander seeds from memory)
  // body events written to events.jsonl (the causal record); the rest are forwarded without a record
  // (activityEnd is not recorded: it fires on every pause beat too; the next activityStart and the module's own
  //  events carry what happened)
  RECORD: new Set(['activityStart', 'arrived', 'boarded', 'rode', 'chatStart', 'chatEnd', 'read', 'paid', 'habit']),
  cardMax: { plan: 900, decide: 600, chat: 500, reflect: 1000, catchup: 700 },   // the local model's context is shared with the prompt
  // needs effects applied when a module option ends (the abstract body's needs, which the Mind reads)
  NEEDS: {
    cook: { hunger: -0.75, fun: -0.1 }, eat: { hunger: -0.6 }, snack: { hunger: -0.25 }, makanai: { hunger: -0.65, social: -0.1 },
    coffee: { energy: 0.05 }, tea: { energy: 0.03 }, drink: { fun: -0.15 }, smoke: { fun: -0.05 }, read: { fun: -0.35 }, records: { fun: -0.4 },
    call: { social: -0.4 }, message: { social: -0.12 }, answer: { social: -0.35 }, dropby: { social: -0.6, fun: -0.25 }, meet: { social: -0.6, fun: -0.35 },
    reminisce: { fun: -0.15 }, gym: { energy: -0.1, fun: -0.25 }, library: { fun: -0.3 }, konbini: { hunger: -0.3 }, rest: { energy: 0.2 }, stretch: { energy: 0.03 },
  },
};

// option id prefix (or module kind) → the kind the Mind and the abstract body use for it
const PREFIX_KIND = { visit: 'dropby', makanai: 'eat', snack: 'eat' };
// kinds that happen where he stands (no travel, the place does not change)
const IN_PLACE = new Set(['call', 'message', 'answer', 'medicine', 'callInSick', 'ambulance', 'shift', 'look', 'smoke', 'phone']);
const HOME_PLACE = { kind: 'home', placeId: 'home' };
// kinds never held back by the arrival-time check (home, bed, care, a promise, the phone)
const NIGHT_OK = new Set(['home', 'sleep', 'rest', 'rehab', 'stretch', 'reminisce', 'meet', 'ambulance', 'hospital', 'answer', 'call', 'message', 'medicine', 'callInSick', 'phone']);

const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const nowMs = () => Number(process.hrtime.bigint() / 1000n) / 1000;

export function createHost({ brainDir, town, body, mind, log = () => {}, chat = null, paths = {}, onError = null } = {}) {
  if (!brainDir || !town || !body || !mind) throw new Error('createHost: brainDir, town, body and mind are required');
  const lifeDir = path.join(brainDir, 'life');
  const st0 = mind.st || {};
  const who = st0.identity?.name || 'Takeshi Moriyama';
  const seed = `life|${who}|${st0.born ?? 0}`;
  const life = createLife({ dir: lifeDir, seed, town, log, budget: { perDay: 14 } });
  const { events, store, calendar, climate, hub, budget, rng } = life;
  const errs = new Map();
  const err = (where, e) => {
    const k = where, n = (errs.get(k) || 0) + 1; errs.set(k, n);
    if (n <= 3 || n % 200 === 0) { try { log(`[error] life.${where}: ${String(e?.stack || e?.message || e).split('\n').slice(0, 3).join(' | ')}${n > 1 ? ` (${n} so far)` : ''}`); } catch { /* */ } }
    try { onError?.(where, e); } catch { /* */ }
  };
  const stats = { ticks: 0, tickMs: 0, maxTickMs: 0, byMod: {}, events: 0, llm: { asked: 0, ok: 0, failed: 0, byKind: {} } };

  // ---------------------------------------------------------------- the mind, read-only
  let mvCache = null, mvAt = -1;
  function mindView() {
    const st = mind.st; if (!st) return {};
    const t = body.gameTime();
    if (mvCache && Math.abs(t - mvAt) < 0.01 && mvCache._st === st) return mvCache;
    mvAt = t;
    // live getters: numbers (wallet, lastT) are read at the moment of use (the economy's midnight check compares them)
    mvCache = { _st: st, get identity() { return mind.st.identity; }, get rels() { return mind.st.rels; }, get goals() { return mind.st.goals; }, get beliefs() { return mind.st.beliefs; },
      get possessions() { return mind.st.possessions; }, get mem() { return mind.mem?.list || []; }, get wallet() { return mind.st.wallet; }, get places() { return mind.st.places; },
      get lastT() { return mind.st.lastT; }, get born() { return mind.st.born; }, get journals() { return mind.st.journals; }, get story() { return mind.st.story; }, get plan() { return mind.st.plan; }, job: jobOf() };
    return mvCache;
  }
  let job = null;
  function jobOf() { if (!job) { try { job = body.self().job; } catch { job = null; } } return job; }

  // ---------------------------------------------------------------- the LLM, through the Mind's one queue and budget
  async function lifeAsk(kind, tier, messages, opts = {}) {
    stats.llm.asked++; stats.llm.byKind[kind] = (stats.llm.byKind[kind] || 0) + 1;
    try {
      const j = await mind.askLife(kind, tier, messages, opts);
      if (j) stats.llm.ok++; else stats.llm.failed++;
      return j;
    } catch (e) { stats.llm.failed++; err(`llm.${kind}`, e); return null; }
  }
  // memory: chat({ tier, messages, json, maxTokens, temperature }) → { ok, json, content }
  const memLlm = { chat: async (req) => { const j = await lifeAsk(req.kind || 'memory.chapter', req.tier || 'big', req.messages, { maxTokens: req.maxTokens, temperature: req.temperature }); return j ? { ok: true, json: j, content: JSON.stringify(j) } : null; } };
  // social: chat(messages, { json, maxTokens, temperature, kind }) → { content }
  const socialLlm = { chat: async (messages, o = {}) => { const j = await lifeAsk(o.kind || 'npcLife', 'small', messages, { maxTokens: o.maxTokens, temperature: o.temperature }); return j ? { content: JSON.stringify(j) } : null; } };
  budget.connect((kind, priority) => { try { return mind.lifeGrant(kind, priority); } catch { return false; } });

  // ---------------------------------------------------------------- modules
  const deps = (extra) => life.deps({ mindView, ...extra });
  const mods = {};
  mods.economy = createEconomy(deps({ config: { enforceSchedule: true }, mindLedger: (delta, bucket, what, meta) => mind.mirrorMoney(delta, bucket, what, meta) }));
  mods.body = createBody(deps({}));
  mods.home = createHome(deps({}));
  // social: his real trip minutes between two points (the body's planner at his pace now), to fit promises to his day
  mods.social = createSocial(deps({ llm: socialLlm, config: { logPath: paths.log }, travel: (a, b) => body.planTrip({ x: a.x, z: a.z }, { x: b.x, z: b.z }).minutes }));
  mods.psyche = createPsyche(deps({ people: { find: (n) => { try { return mods.social.people?.find?.(n) || null; } catch { return null; } } } }));
  mods.memory = createMemory(deps({ llm: memLlm, config: { backfill: { logPath: paths.log, statePath: paths.state, archivePath: paths.archive } } }));
  // mind-wandering and the curiosity map: real trip minutes from the body's travel planner, the options he has now
  mods.wander = createWander(deps({ travel: (pos) => body.minutesTo(pos), placesExtra: () => loadExtra(), hostOptions: () => options(), constraints: () => constraints() }));
  for (const n of CONFIG.ORDER) hub.register(mods[n]);
  const list = CONFIG.ORDER.map((n) => mods[n]);

  // ---------------------------------------------------------------- context for the modules
  let lastCtx = null, lastTickT = null;
  function activityOf() {
    const g = body.goal || {}, s = body.state;
    const placeId = g.kind === 'sleep' ? 'home' : g.placeId || null;
    const atHomeKind = placeId === 'home' && g.kind !== 'sleep' && s !== 'walking' && s !== 'riding';
    const leg = body._leg?.();
    return {
      state: s === 'idle' ? 'activity' : s, kind: atHomeKind ? 'home' : g.kind || 'think', act: g.kind || null, optionId: g.optionId || null,
      place: body.placeName(g), placeId, indoors: s === 'indoors', legMode: leg?.mode || null, travelMode: body.trip?.mode || null, intent: g.note || '', label: g.label || '',
    };
  }
  function ctxAt(t, dt = 0) {
    const w = climate.state(t);
    const c = { t, dt, clock: calendar.at(t), weather: { ...w, state: w.label }, activity: activityOf(), pos: { x: body.pos.x, z: body.pos.z },
      needs: { ...body.needs }, wallet: mind.st?.wallet ?? 0, mind: mindView(), nearby: (body._crowd?.list || []).filter((n) => n.free !== false) };
    try { c.body = mods.body.snapshot(c); } catch (e) { err('body.snapshot', e); c.body = {}; }
    return c;
  }
  const ctxNow = () => lastCtx && Math.abs(lastCtx.t - body.gameTime()) < 0.02 ? lastCtx : (lastCtx = ctxAt(body.gameTime()));

  // ---------------------------------------------------------------- events: one path for every event to every module
  function dispatch(ev) {
    stats.events++;
    const e = ev.effects && ev.effects.src === 'abstract-body' ? { ...ev.effects, ...ev, effects: ev.effects } : ev;
    const ctx = ctxNow();
    for (const m of list) { try { m.onEvent?.(e, ctx); } catch (x) { err(`${m.name}.onEvent(${e.type})`, x); } }
    react(e);
  }
  events.on(dispatch);
  /** Host-level consequences between modules. */
  function react(ev) {
    try {
      // a medical bill from the body: paid at the counter through the economy (the body option's own cost is never charged)
      if (ev.type === 'hospitalAdmit' && ev.effects?.src === 'body') body.erVisit?.(ev.t, 1.5);   // he is at the hospital for it
      if (ev.type === 'scooterCrash' && (ev.effects?.scooterDamage ?? ev.effects?.severity ?? 0) > 0.3) {
        const H = mods.home._state?.(); const sc = H?.scooter;
        if (sc && !(sc.broken && sc.broken.at === 'workshop')) {
          // Kazuo tows it from the scene to his workshop (he is the town's mechanic); the crash repair is a quoted job, paid on collection
          const dmg = clamp(+(ev.effects?.scooterDamage ?? ev.effects?.severity ?? 0.4), 0, 1), yen = Math.round((6000 + 26000 * dmg) / 100) * 100, days = 3 + Math.round(4 * dmg);
          const bev = events.emit({ type: 'scooterBreakdown', t: ev.t, actors: ['takeshi'], place: ev.place || null, causes: [ev.id], effects: { what: 'crash damage', severity: r2(dmg) }, perceived: true, text: 'the scooter is damaged from the crash', line: '[home] The scooter is too damaged to ride after the crash.' });
          sc.broken = { what: 'crash damage', since: r2(ev.t), at: 'workshop', ev: bev, readyDay: Math.floor(ev.t / 24) + 1 + days, jobs: [{ job: 'crash repair (lever, mirror, fairing)', yen }], yen };
          sc.at = 'workshop';
          events.emit({ type: 'scooterInWorkshop', t: ev.t, actors: ['takeshi', 'kazuo'], place: "Kazuo's workshop", causes: [bev], effects: { jobs: ['crash repair'], yen, readyInDays: days }, perceived: true,
            text: `Kazuo towed the scooter to his workshop; crash repairs ¥${yen.toLocaleString('en-US')}, ready in ${days} days`, line: `[home] Kazuo tows the scooter to his workshop: crash repairs about ¥${yen.toLocaleString('en-US')}, ready in ${days} days.` });
        }
      }
      if (ev.type === 'bill' && ev.effects?.src === 'body' && ev.effects.amount > 0) mods.economy.pay(ev.effects.amount, { cat: 'medical', what: `${ev.effects.category || 'medical'}: ${ev.place || ev.effects.payee || 'care'}`, place: ev.place || null, causes: [ev.id], t: ev.t, method: 'auto' });
    } catch (e) { err('react', e); }
  }
  const PICK = ['kind', 'place', 'placeId', 'with', 'name', 'reason', 'minutes', 'mode', 'line', 'from', 'to', 'cost', 'amount', 'hours', 'vehicle', 'km', 'toPos', 'at', 'id', 'initiator', 'intent', 'note', 'earned', 'project'];
  /** Every event the abstract body sends the Mind also reaches the life (body.onEvent hook). */
  function fromBody(ev) {
    if (!ev || !ev.type || ev.type === 'error') return;
    const t = body.gameTime();
    if (CONFIG.RECORD.has(ev.type)) {
      const eff = { src: 'abstract-body' };
      for (const k of PICK) if (ev[k] !== undefined) eff[k === 'id' ? 'optionId' : k] = k === 'project' ? { name: ev.project?.name, district: ev.project?.district } : ev[k];
      const actors = ['takeshi']; if (ev.with != null) actors.push(ev.with);
      try { events.emit({ type: ev.type, t, actors, place: ev.place || null, causes: [], effects: eff, perceived: true, text: ev.text || ev.type }); } catch (e) { err('events.emit', e); }
    } else dispatch({ ...ev, t });
  }

  // ---------------------------------------------------------------- load (seeding on first run)
  const hostSt = store.read('host') || { schema: 1, failed: {}, acked: [] };
  const loadInfo = {};
  {
    const ctx = ctxAt(body.gameTime());
    lastCtx = ctx;
    for (const m of list) {
      const t0 = nowMs();
      const saved = store.read(m.name);
      try { m.load(saved, ctx); } catch (e) { err(`${m.name}.load`, e); }
      loadInfo[m.name] = { seeded: !saved, ms: Math.round(nowMs() - t0) };
    }
    const seeded = Object.entries(loadInfo).filter(([, v]) => v.seeded).map(([k, v]) => `${k} ${v.ms} ms`);
    if (seeded.length) log(`[world] life: ${seeded.length} subsystem(s) seeded from his saved life (${seeded.join(', ')})`);
  }

  // ---------------------------------------------------------------- tick
  function tick() {
    const t = body.gameTime();
    if (lastTickT != null && t - lastTickT < CONFIG.tickH) return;
    const dt = lastTickT == null ? 0 : clamp(t - lastTickT, 0, 1);
    lastTickT = t;
    const t0 = nowMs();
    const ctx = lastCtx = ctxAt(t, dt);
    budget.tick(t);
    // psyche feels hunger from the body module's satiety (physiology), not the abstract body's coarse hunger need
    const pctx = { ...ctx, needs: { energy: ctx.needs.energy, social: ctx.needs.social, fun: ctx.needs.fun } };
    for (const m of list) {
      const a = nowMs();
      try { m.tick(m.name === 'psyche' ? pctx : ctx); } catch (e) { err(`${m.name}.tick`, e); }
      const b = nowMs() - a; const s = stats.byMod[m.name] || (stats.byMod[m.name] = { ms: 0, max: 0 }); s.ms += b; if (b > s.max) s.max = b;
    }
    if (Math.floor(t) !== Math.floor(t - dt)) hourly(t);
    const ms = nowMs() - t0; stats.ticks++; stats.tickMs += ms; if (ms > stats.maxTickMs) stats.maxTickMs = ms;
  }
  function hourly(t) {
    // psyche's evidence-driven identity proposals → the Mind (old values archived, never deleted), then acknowledged
    try {
      const props = mods.psyche.proposals({ status: 'pending' }) || [];
      for (const p of props.slice(0, 4)) {
        const applied = mind.applyIdentityProposal?.(p, t);
        mods.psyche.ackProposal(p.id, !!applied);
      }
    } catch (e) { err('proposals', e); }
    // failed-option cooldowns
    for (const [k, v] of Object.entries(hostSt.failed)) if (v < t) delete hostSt.failed[k];
  }

  // ---------------------------------------------------------------- options for the Mind and the body
  let optCache = { t: -1, key: '', list: [], byId: new Map() };
  function rawOptions(ctx) {
    const out = [];
    for (const m of list) {
      let os = [];
      try { os = m.options?.(ctx) || []; } catch (e) { err(`${m.name}.options`, e); }
      for (const o of os) if (o && o.id) out.push({ o, mod: m.name });
    }
    for (const o of townOptions(ctx)) out.push({ o, mod: 'host' });
    return out;
  }
  /** Places from places-extra.json that no module covers yet: the gym, the library, a konbini snack. */
  function townOptions(ctx) {
    const out = [], t = ctx.t, h = ctx.clock.hour;
    const extra = mods.economy.CONFIG ? (townExtra ||= loadExtra()) : [];
    const awake = ctx.activity.kind !== 'sleep';
    if (!awake) return out;
    for (const p of extra) {
      if (!placeOpen(p, t, calendar)) continue;
      if (p.kind === 'gym' && h >= 7 && h < 21) out.push({ id: `gym:${p.id}`, kind: 'gym', label: `Work out at ${p.name} (¥${p.services?.visitFee || 400} a visit)`, minutes: 60, place: p.name, placeId: p.id, pos: { x: p.x, z: p.z }, estCost: p.services?.visitFee || 400 });
      if (p.kind === 'library') out.push({ id: `library:${p.id}`, kind: 'library', label: `Sit in ${p.name} and read the papers`, minutes: 45, place: p.name, placeId: p.id, pos: { x: p.x, z: p.z } });
      if (p.kind === 'konbini' && ctx.needs?.hunger > 0.35) out.push({ id: `konbini:${p.id}`, kind: 'konbini', label: `Grab an onigiri and a tea at ${p.name}`, minutes: 8, place: p.name, placeId: p.id, pos: { x: p.x, z: p.z }, estCost: 330 });
    }
    return out;
  }
  let townExtra = null;
  function loadExtra() { try { const j = JSON.parse(fs.readFileSync(new URL('../data/places-extra.json', import.meta.url), 'utf8')); return Array.isArray(j) ? j : j.places || []; } catch { return []; } }
  function placeOfId(id) { return (town.places || []).find((p) => p.id === id || p.name === id) || (townExtra ||= loadExtra()).find((p) => p.id === id || p.name === id) || (town.buildings || []).find((b) => b.name === id && Number.isFinite(b.x)) || null; }

  /** Trips are physical (the post office 78 min away at 16:00 shuts at 17:00; Machi Mart is a 12–14 h walk): an errand
   *  he would reach only after the place has shut, in the small hours, or tomorrow (a walk through the night) is not
   *  offered now. Going home, a promise, care and calls are never held back. */
  function unreachable(kind, placeKey, t, travel, durH = 0.25) {
    if (NIGHT_OK.has(kind)) return false;
    const a = t + travel / 60, h = ((a % 24) + 24) % 24;
    if (Math.floor(a / 24) > Math.floor(t / 24) || h >= CONFIG.lateArriveH || h < CONFIG.earlyH) return true;
    // …and the way back: an errand that would have him walking home through the night (the same trip again) waits
    if (Math.floor((a + durH + travel / 60) / 24) > Math.floor(t / 24)) return true;
    const p = placeKey && placeKey !== 'home' ? (townExtra ||= loadExtra()).find((x) => x.id === placeKey || x.name === placeKey) : null;
    return !!(p && (p.hours || p.closedDays) && !placeOpen(p, a, calendar));
  }
  /** Normalise a module option for the Mind: { id, kind, label, minutes: travel, cost, dur (h), life: {...} }. */
  function norm({ o, mod }, ctx) {
    const prefix = String(o.id).split(':')[0];
    // wander's options keep their own kind (its visit:<building> is a look around, not a social drop-by)
    const kind = mod === 'wander' ? o.kind || prefix : PREFIX_KIND[prefix] || PREFIX_KIND[o.kind] || prefix;
    let pos = o.pos && Number.isFinite(o.pos.x) ? { x: o.pos.x, z: o.pos.z } : null, place = o.place || null, placeId = o.placeId || null, indoors = true;
    const atHome = ctx.activity.placeId === 'home' && ctx.activity.state !== 'walking' && ctx.activity.state !== 'riding';
    let inPlace = IN_PLACE.has(kind) || IN_PLACE.has(o.kind);
    if (!pos && (o.place === 'home' || o.kind === 'home' || ['rest', 'rehab', 'stretch', 'reminisce'].includes(kind))) { pos = { x: body.home.x, z: body.home.z }; place = 'home'; placeId = 'home'; }
    if (!pos && placeId) { const p = placeOfId(placeId); if (p) pos = { x: p.x, z: p.z }; }
    if (!pos && place && place !== 'home') { const p = placeOfId(place); if (p) { pos = { x: p.x, z: p.z }; placeId = p.id || null; } }
    if (!pos && !inPlace) return null;   // a place the town has no position for (e.g. a shop he only knows by name): not offered
    if (placeId === 'home' && atHome) inPlace = true;
    const travel = inPlace ? 0 : body.minutesTo(pos, o.walkOnly ? { walkOnly: true } : undefined);
    if (!inPlace && travel > 0 && mod !== 'wander' && unreachable(kind, placeId || place, ctx.t, travel, (o.minutes || 15) / 60)) return null;
    const dur = Math.max(1, Math.round(o.minutes || 15)) / 60;
    const cost = Math.max(0, Math.round(o.estCost ?? (o.paidBy ? 0 : o.cost) ?? 0));
    // native: an option the body already knows how to do (visit:/eat:/cafe:/shop: at a real place) — offered here, done by
    // the body's own goal (never a life goal), so a plan that names it later still resolves when the idea has gone
    return { id: o.id, kind, label: o.label || o.id, minutes: travel, cost, hours: r2(dur), dur: r2(dur), ...(o.native ? { native: true } : {}), life: { mod, kind: o.kind, place, placeId, pos, indoors, inPlace, src: o } };
  }
  /** The options the Mind sees (merged into abstract-body.options()). Cached per game minute. */
  function options(ctx = ctxNow()) {
    const key = `${Math.floor(ctx.t * 60)}|${ctx.activity.placeId}|${ctx.activity.state}`;
    if (optCache.key === key) return optCache.list;
    const seen = new Set(), out = [];
    for (const r of rawOptions(ctx)) {
      if (seen.has(r.o.id) || hostSt.failed[r.o.id] > ctx.t) continue;
      seen.add(r.o.id);
      try { const n = norm(r, ctx); if (n) out.push(n); } catch (e) { err('norm', e); }
    }
    optCache = { t: ctx.t, key, list: out, byId: new Map(out.filter((x) => !x.native).map((x) => [x.id, x])), nativeById: new Map(out.filter((x) => x.native).map((x) => [x.id, x])) };
    return out;
  }
  function optionById(id) {
    options();
    return optCache.byId.get(id) || null;
  }
  /** A native option offered by a module (wander's visit:/eat:/… of a real place): the body does it, the module only offers it. */
  function nativeById(id) { options(); return optCache.nativeById?.get(id) || null; }

  /** The module option is starting (he is there): the module applies its own begin; → { minutes, goalPatch } | null. */
  function begin(opt) {
    const m = hub.get(opt.life.mod), ctx = ctxNow();
    if (opt.life.mod === 'host') return beginTown(opt, ctx);
    let r = null;
    try { r = m?.begin?.(opt.life.src, ctx) ?? null; } catch (e) { err(`${opt.life.mod}.begin`, e); r = null; }
    try { mods.psyche.begin({ ...opt.life.src, chosen: true, src: opt.src || 'plan' }, ctx); } catch (e) { err('psyche.begin', e); }
    if (!r) { hostSt.failed[opt.id] = ctx.t + CONFIG.failCooldownH; optCache.key = ''; return null; }
    return { minutes: Number.isFinite(r.minutes) ? r.minutes : Math.round(opt.dur * 60), goalPatch: r.goalPatch || null };
  }
  /** The module option finished (or was cut short): the module applies its effects. */
  function end(opt, { cut = false } = {}) {
    const ctx = ctxNow();
    if (opt.life.mod === 'host') endTown(opt, ctx);
    else { try { hub.get(opt.life.mod)?.end?.(opt.life.src, ctx); } catch (e) { err(`${opt.life.mod}.end`, e); } }
    try { mods.psyche.end(opt.life.src, ctx); } catch (e) { err('psyche.end', e); }
    const fx = CONFIG.NEEDS[opt.kind] || CONFIG.NEEDS[opt.life.kind];
    if (fx && !cut) body.adjustNeeds?.(fx);
    optCache.key = '';
  }
  function beginTown(opt, ctx) { return { minutes: Math.round(opt.dur * 60) }; }
  function endTown(opt, ctx) {
    const o = opt.life.src, fee = o.estCost || 0;
    if (fee > 0) {
      const what = o.kind === 'gym' ? `gym visit (${o.place})` : o.kind === 'konbini' ? `onigiri and tea (${o.place})` : o.label;
      try { mods.economy.pay(fee, { cat: o.kind === 'gym' ? 'leisure' : 'eating out', what, place: o.placeId, t: ctx.t, causes: [] }); } catch (e) { err('town.pay', e); }
    }
    if (o.kind === 'konbini') events.emit({ type: 'ate', t: ctx.t, actors: ['takeshi'], place: o.place, causes: [{ cond: 'option', id: o.id }], effects: { where: o.place, out: true, name: 'an onigiri and bottled tea', kcal: 230, salt: 1.2, veg: 0, protein: 5 }, perceived: true, text: `ate an onigiri from ${o.place}` });
    if (o.kind === 'gym') events.emit({ type: 'exercised', t: ctx.t, actors: ['takeshi'], place: o.place, causes: [{ cond: 'option', id: o.id }], effects: { minutes: Math.round(opt.dur * 60), what: 'gym' }, perceived: true, text: `worked out at ${o.place}`, line: `· ${who} works out at ${o.place}` });
  }

  // ---------------------------------------------------------------- constraints (body, economy, social), merged
  let conCache = { t: -1, v: {} };
  function constraints() {
    const t = body.gameTime();
    if (Math.abs(t - conCache.t) < 0.02) return conCache.v;
    const ctx = ctxNow(), v = {};
    for (const n of ['body', 'economy', 'social']) { try { Object.assign(v, mods[n].constraints?.(ctx) || {}); } catch (e) { err(`${n}.constraints`, e); } }
    try { const b = mods.body.constraints(ctx); v.cantWork = !!b.cantWork; v.cantWorkWhy = b.cantWorkWhy; } catch { /* */ }
    conCache = { t, v };
    return v;
  }
  /** Where the scooter is (the home module: a place name, 'home', 'workshop', or null when unknown). */
  function scooterAt() { try { return mods.home._state?.()?.scooter?.at ?? null; } catch { return null; } }
  function scooterOk() {
    try { const c = constraints(); if (c.canRideScooter === false) return false; const h = mods.home; return h.scooterUsable ? !!h.scooterUsable() : true; } catch { return true; }
  }

  // ---------------------------------------------------------------- cards (prompts), perception
  function cards(purpose, ctx = ctxNow()) {
    const out = [];
    for (const n of ['body', 'psyche', 'wander', 'home', 'economy', 'social', 'memory']) {
      let s = ''; try { s = mods[n].promptCard?.(ctx, purpose) || ''; } catch (e) { err(`${n}.promptCard`, e); }
      if (s) out.push(s);
    }
    let txt = out.join('\n'), max = CONFIG.cardMax[purpose] || 900;
    if (txt.length > max) txt = txt.slice(0, max - 1) + '…';
    return txt;
  }
  function perception(ctx = ctxNow()) {
    const facts = [], cues = [];
    for (const n of ['body', 'home', 'economy', 'social', 'memory', 'psyche', 'wander']) {
      try { const p = mods[n].perception?.(ctx); if (p) { facts.push(...(p.facts || [])); cues.push(...(p.cues || [])); } } catch (e) { err(`${n}.perception`, e); }
    }
    return { facts: facts.slice(0, 10), cues: [...new Set(cues)].slice(0, 6) };
  }

  // ---------------------------------------------------------------- the Mind's view of the life (mindApi)
  const mindApi = {
    calendar, climate,
    get ready() { return true; },
    age: (t) => { try { return calendar.ageAt(t ?? body.gameTime(), who); } catch { return null; } },
    clockExtra(t) {
      const c = calendar.at(t), w = climate.state(t);
      return { date: c.date, monthName: c.monthName, dom: c.dom, year: c.year, season: c.season, holiday: c.holiday, periods: c.periods, sunrise: c.sunrise, sunset: c.sunset, light: c.light, tempC: w.tempC, precip: w.precip, age: mindApi.age(t) };
    },
    accrualOnly: (ev, t) => { try { return !!mods.economy.accrualOnly(ev, t); } catch { return false; } },
    mindRentNights: (lastRentDay, today) => { try { return mods.economy.mindRentNights(lastRentDay, today); } catch { return today - lastRentDay; } },
    rentCutover: () => { try { return mods.economy.rentCutover(); } catch { return null; } },
    schedule: (t) => { try { return mods.economy.schedule(t ?? body.gameTime()); } catch { return null; } },
    staffMeal: (t) => { try { return mods.economy.staffMeal(t ?? body.gameTime()); } catch { return null; } },
    price: (kind, placeId, t, o) => { try { return mods.economy.price(kind, placeId, t ?? body.gameTime(), o); } catch { return null; } },
    onMoney: (m) => { try { return mods.economy.fromMind(m); } catch (e) { err('economy.fromMind', e); return null; } },
    constraints,
    options: () => options(),
    isLifeId: (id) => !!optionById(id),
    // memory
    memAdd: (m) => { try { return mods.memory.add(m, ctxNow()); } catch (e) { err('memory.add', e); return null; } },
    retrieve: (q) => { try { return mods.memory.retrieve(q); } catch (e) { err('memory.retrieve', e); return []; } },
    recent: (n) => { try { return mods.memory.recent(n); } catch (e) { err('memory.recent', e); return []; } },
    selfContext: (purpose) => { try { return mods.memory.selfContext(purpose, ctxNow()); } catch (e) { err('memory.selfContext', e); return ''; } },
    check: (input, ctx) => { try { return mods.memory.check(input, ctx); } catch (e) { err('memory.check', e); return { rewritten: input, rejected: [], proposals: [] }; } },
    addReflection: (j, ctx) => { try { return mods.memory.addReflection(j, ctx); } catch (e) { err('memory.addReflection', e); return { rewritten: j, rejected: [], proposals: [], stored: {} }; } },
    cards, perception,
    // psyche
    psyche: mods.psyche,
    mood: () => { try { return mods.psyche.mood(); } catch { return null; } },
    noveltyHints: (opts, purpose) => {
      let out = [];
      try { out = mods.psyche.noveltyHints(ctxNow(), { options: opts || [], purpose }); } catch (e) { err('psyche.noveltyHints', e); }
      if (purpose !== 'chat') { try { const h = mods.wander.hint(ctxNow().t); if (h) out = [...out, h].slice(0, 4); } catch (e) { err('wander.hint', e); } }
      return out;
    },
    sayYo: (company, key) => { try { return mods.psyche.sayYo(ctxNow(), company, key); } catch { return true; } },
    speechStyle: (company) => { try { return mods.psyche.speechStyle(ctxNow(), company); } catch { return null; } },
    system1(opts0) {
      const ctx = ctxNow(), P = mods.psyche;
      // the Mind's copies of life options carry no module data: add what valuation reads (a slip's urgency), map back by id
      const back = new Map(opts0.map((o) => [o.id, o]));
      // …and what valuation needs to see the option for what it is: where it happens (one place key for the option and the
      // body's activityStart), the needs a module attaches (wander: somewhere new), a live idea's or a dream's pull
      const opts = opts0.map((o) => {
        const f = o.life ? optionById(o.id) : nativeById(o.id);
        const u = f?.life?.src?.urgency;
        let w = null; try { w = mods.wander.boost(o.id, ctx.t); } catch (e) { err('wander.boost', e); }
        const needs = f?.life?.src?.needs || w?.needs ? { ...(f?.life?.src?.needs || {}), ...(w?.needs || {}) } : null;
        const place = f?.life?.place || f?.life?.src?.place || null;
        return u || needs || place ? { ...o, ...(u ? { urgency: u } : {}), ...(needs ? { needs } : {}), ...(place ? { place } : {}) } : o;
      });
      const B = (o) => (o ? back.get(o.id) || o : null);
      const hab = P.habitual(opts, ctx);
      if (hab) return { option: B(hab.option), habit: true, think: false };
      const nt = P.needsThought(opts, ctx);
      if (!nt.warranted) { const c = P.choose(opts, ctx, { key: 'mind' }); return { option: B(c?.option), habit: false, think: false, why: c?.why }; }
      return { option: null, think: true, reasons: nt.reasons, ranked: P.rank(opts, ctx, { limit: 8 }).map((r) => B(r.option)) };
    },
    noteDecision: (d) => { try { return mods.psyche.noteDecision(d); } catch (e) { err('psyche.noteDecision', e); return null; } },
    // beliefs → decisions (psyche/beliefs.mjs): body-first rest, the extra-shift answer, duties, plan reconsideration
    beliefRest: (opts, phase) => { try { return mods.psyche.bodyRest(opts, ctxNow(), { phase }); } catch (e) { err('psyche.bodyRest', e); return null; } },
    answerShift: (opts) => { try { return mods.psyche.answerShift(opts, ctxNow()); } catch (e) { err('psyche.answerShift', e); return null; } },
    dutyNow: (opts) => {
      try {
        const full = (opts || []).map((o) => { const f = optionById(o.id); return f ? { ...o, urgency: f.life?.src?.urgency, life: f.life } : null; }).filter(Boolean);
        const r = mods.psyche.duty(full, ctxNow());
        return r ? { ...r, option: (opts || []).find((o) => o.id === r.option.id) || r.option } : null;
      } catch (e) { err('psyche.duty', e); return null; }
    },
    beliefVeto: (o) => { try { return mods.psyche.beliefVeto(o, ctxNow()); } catch (e) { err('psyche.beliefVeto', e); return null; } },
    expect: (s) => { try { return mods.psyche.expect(s); } catch (e) { err('psyche.expect', e); return null; } },
    reflectionItem() {
      try {
        const q = mods.psyche.reflectionDue(ctxNow(), { budgetLeft: 1 }) || [];
        const deep = q.find((x) => x.depthNow === 'deep');
        if (!deep) return null;
        const pk = mods.psyche.reflectionPacket(deep.id, ctxNow());
        return pk ? { itemId: pk.itemId, prompt: pk.prompt, schema: pk.schema, rest: q.filter((x) => x.id !== deep.id).slice(0, 4).map((x) => x.id) } : null;
      } catch (e) { err('psyche.reflectionDue', e); return null; }
    },
    applyReflection(itemId, res) { try { return mods.psyche.applyReflection({ ...(res || {}), itemId }, ctxNow()); } catch (e) { err('psyche.applyReflection', e); return null; } },
    fallbackReflections(ids = null) {
      try {
        const q = ids ? ids.map((id) => ({ id })) : (mods.psyche.reflectionDue(ctxNow(), { budgetLeft: 0 }) || []).slice(0, 4);
        for (const it of q) { const f = mods.psyche.fallbackReflection(it.id); if (f) mods.psyche.applyReflection(f, ctxNow()); }
      } catch (e) { err('psyche.fallback', e); }
    },
    // social
    social: mods.social,
    npcCard: (id, o) => { try { return mods.social.npcCard(id, { t: body.gameTime(), ...o }); } catch (e) { err('social.npcCard', e); return ''; } },
    plansSchema: () => mods.social.PLANS_SCHEMA,
    applyPlans: (plans, chat) => { try { return mods.social.applyLLMPlans(plans, chat, ctxNow()); } catch (e) { err('social.applyLLMPlans', e); return []; } },
    relDeltas: () => { try { return mods.social.drainRelDeltas(); } catch { return []; } },
    person: (id) => { try { const p = mods.social.people?.get(id); return p ? { id: p.id, name: p.name || p.displayName, occupation: p.occupation, kind: p.kind, npc: p.npc ?? null } : null; } catch { return null; } },
    createPerson(prop, cause) {
      try {
        const reg = mods.social.people; if (!reg?.create || !prop?.name) return null;
        if (reg.find?.(prop.name)) return null;
        return reg.create({ name: prop.name, notes: prop.notes || null, cause }, body.gameTime());
      } catch (e) { err('people.create', e); return null; }
    },
    planCatalog() {
      // what the life adds to today's plan vocabulary: home activities he can do, real places, people he could ring
      const os = options(), ids = [];
      const pick = (o) => { if (!ids.includes(o.id)) ids.push(o.id); };
      // his own ideas and somewhere new in reach come first (wander), then the everyday catalogue
      try { for (const id of mods.wander.planIds(ctxNow())) ids.push(id); } catch (e) { err('wander.planIds', e); }
      for (const o of os) if (['cook', 'laundry', 'clean', 'dishes', 'shop', 'clinic', 'pharmacy', 'call', 'meet', 'dropby', 'gym', 'library', 'records', 'read', 'refuel', 'repair', 'phone', 'collect', 'fetch', 'borrow', 'return', 'paybill', 'atm', 'rest', 'rubbish'].includes(o.kind)) pick(o);
      return ids.slice(0, 18);
    },
  };

  // ---------------------------------------------------------------- persistence & observer
  function save() {
    const sizes = {};
    for (const m of list) { try { sizes[m.name] = store.write(m.name, m.serialize()); } catch (e) { err(`${m.name}.save`, e); } }
    try { store.write('host', hostSt); } catch (e) { err('host.save', e); }
    return sizes;
  }
  function observe(parts) {
    const t = body.gameTime(), out = {};
    for (const n of parts) {
      if (n === 'host') { out.host = hostObserve(); continue; }
      if (n === 'world') { out.world = worldObserve(t); continue; }
      const m = hub.get(n); if (!m) continue;
      try { out[n] = m.observe(); } catch (e) { err(`${n}.observe`, e); out[n] = { error: String(e?.message || e) }; }
    }
    return { t: r3(t), clock: calendar.at(t), weather: climate.state(t), age: mindApi.age(t), parts: out };
  }
  /** The world as the observer sees it: forecast, recent days vs normals, typhoons, tsuyu, holidays, the calendar. */
  let worldCache = { day: -1, v: null };
  function worldObserve(t) {
    const g = Math.floor(t / 24) + 1, y = calendar.at(t).year;
    if (worldCache.day === g && worldCache.v) return { ...worldCache.v, forecast: climate.forecast(t, 7) };
    const safe = (f, d) => { try { return f(); } catch (e) { err('world.observe', e); return d; } };
    const days = []; for (let d = Math.max(1, g - 120); d < g; d++) { const x = safe(() => climate.day((d - 1) * 24 + 12), null); if (x) days.push(x); }
    const holidays = {}; for (const yy of [y - 1, y, y + 1]) Object.assign(holidays, safe(() => calendar.holidays(yy), {}));
    const calendarDays = []; for (let d = g - 60; d <= g + 120; d++) { if (d < 1) continue; const c = calendar.day(d); calendarDays.push({ date: c.date, gameDay: d, periods: c.periods, holiday: c.holiday }); }
    const typhoons = [y - 1, y, y + 1].flatMap((yy) => safe(() => climate.typhoons(yy), []) || []);
    const tsuyu = Object.fromEntries([y - 1, y, y + 1].map((yy) => [yy, safe(() => climate.tsuyu(yy), null)]));
    const v = { days, normals: climate.normals, typhoons, tsuyu, holidays, calendarDays, birthday: { date: safe(() => calendar.birthDate(who).date, null), next: safe(() => calendar.nextBirthday(t, who), null) } };
    worldCache = { day: g, v };
    return { ...v, forecast: safe(() => climate.forecast(t, 7), []) };
  }
  function hostObserve() {
    const mod = Object.fromEntries(Object.entries(stats.byMod).map(([k, v]) => [k, { avgMs: r3(v.ms / Math.max(1, stats.ticks)), maxMs: r3(v.max) }]));
    return { ticks: stats.ticks, avgTickMs: r3(stats.tickMs / Math.max(1, stats.ticks)), maxTickMs: r3(stats.maxTickMs), modules: mod, events: stats.events, lastSeq: events.lastSeq,
      llm: stats.llm, budget: budget.stats(), mindCalls: { byDay: mind.stats?.byDay || {}, byPurpose: mind.stats?.byPurpose || {}, fallbacks: mind.stats?.fallbacks || 0, invalid: mind.stats?.invalid || 0 }, errors: Object.fromEntries(errs), load: loadInfo, failed: hostSt.failed, sizes: Object.fromEntries(list.map((m) => [m.name, store.sizeOf(m.name)])) };
  }

  return {
    life, mods, hub, events, calendar, climate, rng, mindApi, stats, loadInfo,
    tick, save, observe, options, optionById, begin, end, constraints, scooterOk, scooterAt, fromBody, cards, perception, ctxNow,
    climateAt: (t) => climate.state(t), clockAt: (t) => calendar.at(t), placesExtra: () => (townExtra ||= loadExtra()),
    onPhone: () => !!constraints().onPhone,
    // the travel planner: how his beliefs weigh walking (psyche, cached per game minute), and the trip it chose
    travelBias: () => { try { return mods.psyche.travelBias(ctxNow()); } catch (e) { err('psyche.travelBias', e); return null; } },
    noteTravel: (info) => { try { mods.psyche.tallyTrip(info); if (info?.unbiased && info.unbiased !== info.mode) mods.psyche.noteTravel(info, ctxNow()); } catch (e) { err('psyche.noteTravel', e); } },
    npcOverride: (id, t) => { try { return mods.social.npcOverride(id, t); } catch { return null; } },
    wantsToTalk: (ctx) => { try { return mods.social.wantsToTalk(ctx); } catch (e) { err('social.wantsToTalk', e); return null; } },
    presentAt: (ctx) => { try { return mods.social.presentAt(ctx); } catch { return []; } },
    person: mindApi.person,
    memorySearch: (q, k = 10) => { try { return mods.memory.search(String(q || ''), { k: clamp(+k || 10, 1, 30) }); } catch (e) { err('memory.search', e); return []; } },
    rngFor: (scope) => { let k = 0, last = -1; return () => { const s = Math.floor(body.gameTime() * 3600); if (s !== last) { last = s; k = 0; } return rng.u(scope, s, ++k); }; },
    errors: () => Object.fromEntries(errs),
    /** TESTS ONLY (the server exposes it solely under TEST_HOOKS with a refused-on-live test clock): force a cause. */
    testInject(what) {
      const B = mods.body._internal, ctx = ctxNow(), t = ctx.t;
      if (what === 'crash') {
        const id = events.emit({ type: 'scooterCrash', t, actors: ['takeshi'], place: ctx.activity.place, causes: [{ cond: 'testInject', value: 'crash' }], effects: { severity: 0.62, scooterDamage: 0.6 }, perceived: true, text: 'came off the scooter (test)', line: `· ${who} comes off his scooter` });
        return { ok: true, id };
      }
      if (what === 'heat') { B.st.loads.heat = 2.6; B.st.intake.hydration = 0.3; return { ok: true, at: ctx.activity.place }; }
      if (what === 'illness') { const c = B._addCond('pneumonia', { sev: 0.9, phase: 'plateau', causes: [{ cond: 'testInject', value: 'illness' }] }); return { ok: true, uid: c.uid }; }
      return { ok: false, error: 'what = crash | heat | illness' };
    },
  };
}
