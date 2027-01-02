// server/life/wander: mind-wandering ideas and the curiosity map (the novelty plan; CONTRACT.md module interface).
//
//   ideas    In idle moments (on the tram, on a bench, at home in the evening, lying awake) a seeded draw asks whether a
//            passing thought becomes an intention. Spreading activation, all System 1: the scene's cues + what he wants
//            (psyche drives) + what just surfaced (a recalled memory, last night's dream) → a read-only memory retrieval
//            → the people, places and things in those memories, joined with the curiosity map → scored by cue ×
//            drive fit (psyche valueOf) × unfamiliarity. Above a threshold an idea is born: a record with its causes, a
//            LEGAL option id (the body's visit:/eat:/cafe:/shop:, a spot of ours, or another module's call:/visit:/
//            cook:/gym:/library:), deterministic first-person words, and an expiry of 1–2 game days.
//   map      Everything in the town he could come to know (buildings, named places, outdoor spots, the extra places,
//            tram stops, recipes), and which of it he knows — from permanent records, kept current from events. Up to 3
//            "explore" options a game hour: unknown, open, affordable, reachable (real trip minutes) and never making
//            him late for the shift, a commitment or bed.
// Effects, with no LLM call of its own: an 'idea' event with its cause chain and a [mind] line; the idea's option is
// offered (or another module's option boosted) while it lives; ≤ 2 live ideas in perception and the plan/decide cards, so
// the existing plan and decide calls can schedule them; acted → an expectation (psyche) checked for surprise; forgotten
// → faded, archived (wander-ideas.jsonl, append-only). Ideas never override constraints, the shift or commitments.
//
// Deterministic: only deps.rng (seeded), keyed by entity + process + time bucket. No wall clock.
import { CONFIG } from './config.mjs';
import { buildUniverse, recipeItems, coverage, nearestItem, words, dist } from './map.mjs';
import { ideaText, ideaLabel, whenPhrase, causePhrase, shortName } from './ideas.mjs';
import { placeKey } from '../core/placekey.mjs';
import { createRng } from '../core/rng.mjs';
import { RECIPES } from '../home/recipes.mjs';

export { CONFIG };
export const NAME = 'wander';

const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const num = (x, d = 0) => (Number.isFinite(+x) ? +x : d);
const dayOf = (t) => Math.floor(t / 24) + 1;
const hourOf = (t) => ((t % 24) + 24) % 24;
const clip = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x; };
const EVENT_ID = /^e-?\d+-\d+$/;
const OWN_PREFIX = /^(visit|eat|cafe|shop|river|garden|park|square|bench|shrine):/;   // options this module offers itself

export function migrate(old) {
  if (!old || typeof old !== 'object') return null;
  const f = fresh(num(old.lastT, 0));
  const s = { ...f, ...old };
  s.schema = CONFIG.schema;
  s.stats = { ...f.stats, ...(old.stats || {}) };
  for (const k of ['known', 'ideas', 'dreams', 'weeks', 'seen']) if (!Array.isArray(s[k])) s[k] = [];
  if (!s.perDay || typeof s.perDay !== 'object') s.perDay = {};
  return s;
}
function fresh(t) {
  return { schema: CONFIG.schema, seededT: r3(t), lastT: r3(t), known: [], ideas: [], seq: 0, perDay: {}, lastIdeaT: -99, lastSlot: -1, sleepStartT: null,
    dreams: [], weeks: [], seen: [], stats: { ideas: 0, acted: 0, faded: 0, evals: 0, fired: 0, below: 0, learned: 0, explored: 0 } };
}

export function createWander(deps = {}) {
  const rng = deps.rng || createRng('everland/wander');
  const events = deps.events || null, store = deps.store || null, town = deps.town || {};
  const hub = deps.hub || { get: () => null };
  const safe = (f, d = null) => { try { const v = f(); return v ?? d; } catch { return d; } };
  const mod = (n) => safe(() => hub.get(n));
  const emit = (e) => (events ? safe(() => events.emit(e)) : null);
  const archive = (obj) => { if (store?.append) safe(() => store.append('wander-ideas', obj)); };
  const me = () => safe(() => deps.mindView?.().identity?.name) || 'Takeshi Moriyama';
  const C = CONFIG;
  let S = null, U = null, REC = null, stopByName = null;
  const known = new Set();
  let exploreCache = { key: '', list: [] };
  const tripCache = new Map();    // option id → [hourKey, minutes]

  // ------------------------------------------------------------------ the universe & what he knows
  function universe() {
    if (!U) {
      U = buildUniverse(town, safe(() => deps.placesExtra?.(), []) || []);
      REC = recipeItems(RECIPES);
      stopByName = new Map(U.items.filter((it) => it.type === 'stop').map((it) => [placeKey(it.name), it.key]));
    }
    return U;
  }
  const keyOfName = (n) => (n ? universe().byName.get(placeKey(n)) || null : null);
  function markKnown(key, { t = S?.lastT ?? 0, learned = true } = {}) {
    if (!key || known.has(key)) return false;
    known.add(key); S.known.push(key); exploreCache.key = '';
    if (learned) { S.stats.learned++; week(t).learned++; }
    return true;
  }
  function seedKnown(ctx) {
    const Uv = universe();
    const k = safe(() => mod('memory').known(), null) || { places: [], cues: [] };
    for (const p of k.places || []) markKnown(keyOfName(p), { learned: false });
    for (const c of k.cues || []) if (c.startsWith('place:')) { markKnown(keyOfName(c.slice(6)), { learned: false }); markKnown(stopByName.get(placeKey(c.slice(6))), { learned: false }); }
    const mv = safe(() => deps.mindView?.(), {}) || {};
    for (const id of Object.keys(mv.places || {})) markKnown(Uv.byId.get(id)?.key || keyOfName(String(id).split(':').slice(1).join(':')), { learned: false });
    const work = mv.job?.place || town.resident?.work?.name; if (work) markKnown(keyOfName(work), { learned: false });
    // the outdoor spots the body's own options take him to (the nearest of each kind to home and to work)
    const cues = new Set(k.cues || []);
    const NATIVE = { park: 'sakura linear park', shrine: 'the shrine on the hill', garden: 'the koi garden', river: 'the riverside', square: 'the central square' };
    const anchors = [town.resident?.home, town.resident?.work].filter((a) => a && Number.isFinite(a.x));
    for (const [kind, label] of Object.entries(NATIVE)) {
      if (!cues.has(`place:${label}`)) continue;
      for (const a of anchors) { const it = nearestOf(kind, a); if (it) markKnown(it.key, { learned: false }); }
    }
    for (const a of anchors) { const it = nearestOf('bench', a); if (it && [...cues].some((c) => c.startsWith('place:a bench'))) markKnown(it.key, { learned: false }); }
    const H = safe(() => mod('home')._state?.(), null);
    for (const [rid, n] of Object.entries(H?.cook?.practice || {})) if (n > 0) markKnown(`r:${rid}`, { learned: false });
  }
  function nearestOf(kind, pos) {
    let best = null, bd = Infinity;
    for (const it of universe().items) { if (it.type !== 'spot' || it.kind !== kind) continue; const d = dist(pos, it.pos); if (d < bd || (d === bd && it.key < best.key)) { bd = d; best = it; } }
    return best;
  }

  // ------------------------------------------------------------------ time windows (never late for the shift, a commitment, bed)
  /** The shift today: the economy's schedule (extra shifts, holidays, cut hours), else his job in town.json. */
  function scheduleOf(t) {
    const s = safe(() => mod('economy').schedule(t), null);
    if (s) return s;
    const w = town.resident?.work || {}, off = (w.daysOff || [0, 3]).includes(dayOf(t) % 7);
    return off ? { workday: false } : { workday: true, start: (w.shift || [7, 16])[0], end: (w.shift || [7, 16])[1] };
  }
  function freeHours(ctx) {
    const t = ctx.t, d0 = (dayOf(t) - 1) * 24;
    let end = d0 + C.explore.bedH;
    const sch = scheduleOf(t);
    if (sch?.workday && Number.isFinite(sch.start)) {
      const s0 = d0 + sch.start - C.explore.marginH, s1 = d0 + sch.end;
      if (t < s1) { if (t >= s0) return 0; end = Math.min(end, s0); }
    }
    const due = safe(() => mod('social').due(ctx, 12), []) || [];
    for (const c of due) if (Number.isFinite(c.t) && c.t > t) end = Math.min(end, c.t - C.explore.marginH);
    return Math.max(0, end - t);
  }
  function workdayOf(t) { return !!scheduleOf(t).workday; }
  const openAt = (kind, h) => { const w = C.explore.hours[kind]; return !w || (h >= w[0] && h < w[1]); };
  const opensLater = (kind, h) => { const w = C.explore.hours[kind]; return !!w && h < w[0] && h >= 5; };
  function trip(it, pos, t) {
    const key = it.id, hk = Math.floor(t);
    const c = tripCache.get(key); if (c && c[0] === hk) return c[1];
    const target = it.type === 'stop' ? universe().byId.get(it.id)?.pos || it.pos : it.pos;
    const m = num(safe(() => deps.travel?.(target, pos), null), Math.round(dist(pos || target, target) / 60));
    tripCache.set(key, [hk, m]); if (tripCache.size > 200) tripCache.delete(tripCache.keys().next().value);
    return m;
  }
  function fits(o, ctx) {
    const h = hourOf(ctx.t);
    if (!openAt(o.kind, h)) return false;
    if (o.estCost && o.estCost > num(ctx.wallet, 1e9)) return false;
    if (/rain|storm|typhoon/i.test(String(ctx.weather?.state || '')) && o.outdoor) return false;
    const need = (2 * num(o.trip, 20)) / 60 + num(o.minutes, 40) / 60;
    return need <= freeHours(ctx);
  }

  // ------------------------------------------------------------------ options
  function optionFor(it, extra = {}) {
    const m = C.explore.minutes[it.kind] || 40;
    const place = it.type === 'stop' ? it.near : it.name;
    const pos = it.type === 'stop' ? universe().byId.get(it.id)?.pos || it.pos : it.pos;
    const label = extra.label || (it.type === 'spot' ? `Sit at ${it.name} for a while (I never stop there)`
      : it.type === 'stop' ? `Get off at ${it.name} and look around "${it.near}"`
      : it.kind === 'eat' ? `Try a meal at ${it.name} (never eaten there)` : it.kind === 'cafe' ? `Coffee at ${it.name} (never sat in there)`
      : it.kind === 'shop' ? `Look in at ${it.name} (never been in)` : `Look around "${it.name}"${it.district ? ` (${it.district})` : ''} — somewhere new`);
    const o = { id: it.id, kind: it.kind, label, minutes: m, place, pos, native: !!it.native, outdoor: !!it.outdoor, wander: true, item: it.key,
      needs: { novelty: r3(C.explore.boost + (extra.idea ? C.idea.boost : 0)), ...(extra.needs || {}) }, ...(C.explore.cost[it.kind] ? { estCost: C.explore.cost[it.kind] } : {}) };
    if (it.type === 'spot') o.placeId = it.placeId;
    if (extra.idea) o.idea = extra.idea;
    if (extra.explore) o.explore = true;
    if (Number.isFinite(extra.trip)) o.trip = extra.trip;
    return o;
  }
  function explore(ctx) {
    const t = ctx.t, hk = Math.floor(t), day = dayOf(t), h = hourOf(t);
    if (exploreCache.key === hk) return exploreCache.list;
    const pos = ctx.pos && Number.isFinite(ctx.pos.x) ? ctx.pos : null;
    const Uv = universe(), list = [];
    const ps = mod('psyche'), dv = safe(() => ps.drives(), {}) || {};
    const likes = words([...(safe(() => deps.mindView?.().identity?.likes, []) || []), ...((safe(() => deps.mindView?.().goals, []) || []).map((g) => g?.text || ''))].join(' '));
    const wallet = num(ctx.wallet, 1e9);
    const cands = [];
    for (const it of Uv.items) {
      if (!it.id || known.has(it.key) || !(it.native || it.type === 'spot') || !(openAt(it.kind, h) || opensLater(it.kind, h))) continue;
      if ((C.explore.cost[it.kind] || 0) > wallet) continue;
      const d = pos ? dist(pos, it.pos) : 300;
      let w = (0.4 + num(dv.boredom, 0.5)) * Math.exp(-d / 350);
      const ov = it.words?.filter((x) => likes.has(x)).length || 0;
      if (ov) w *= 1 + 0.5 * ov;
      if (it.type === 'place' || it.type === 'spot') w *= 1.4;
      cands.push([it, r3(w)]);
    }
    const short = [];
    for (let i = 0; i < C.explore.shortlist && cands.length; i++) {
      const it = rng.weighted(cands.map(([x, w]) => [x.key, w]), 'wander', 'explore', 'short', day, hk, i);
      const j = cands.findIndex(([x]) => x.key === it); if (j < 0) break;
      short.push(cands[j][0]); cands.splice(j, 1);
    }
    const reach = [];
    for (const it of short) { const m = trip(it, pos, t); if (m <= C.explore.maxTripMin) reach.push([it, m]); }
    for (let i = 0; i < C.explore.perHour && reach.length; i++) {
      const k = rng.weighted(reach.map(([x, m]) => [x.key, 1 / (1 + m / 25)]), 'wander', 'explore', 'pick', day, hk, i);
      const j = reach.findIndex(([x]) => x.key === k); if (j < 0) break;
      list.push(optionFor(reach[j][0], { explore: true, trip: reach[j][1] }));
      reach.splice(j, 1);
    }
    exploreCache = { key: hk, list };
    return list;
  }
  function liveIdeas(t) { return S.ideas.filter((it) => it.status === 'live' && t <= it.until); }

  // ------------------------------------------------------------------ idle moments
  function idleOf(ctx) {
    const a = ctx.activity || {}, t = ctx.t, h = hourOf(t);
    if (a.kind === 'sleep' || a.state === 'sleeping') return S.sleepStartT != null && t - S.sleepStartT < C.idea.lyingAwakeH && t >= S.sleepStartT ? 'awake' : null;
    if (a.legMode === 'wait') return 'wait';
    if (a.state === 'riding' && (a.travelMode === 'tram' || a.legMode === 'ride')) return 'tram';
    if (a.state === 'riding') return 'scooter';   // the road he knows, the mind elsewhere
    if (a.state === 'walking') return 'walk';
    const k = String(a.kind || '').split(':')[0];
    if (k === 'home' || (k === 'rest' && a.placeId === 'home') || k === 'rest') { const tag = k === 'rest' ? 'rest' : 'home'; return h >= C.idea.homeEvening && h < C.idea.homeUntil ? tag : (!workdayOf(t) && h >= C.idea.homeDayOff && h < C.idea.homeUntil ? tag : null); }
    return C.idea.idle[k] && k !== 'awake' ? k : null;
  }

  // ------------------------------------------------------------------ an idea forms
  function personOpt(pid, hostOpts) {
    const ids = [`visit:${pid}`, `call:${pid}`, `message:${pid}`];
    for (const id of ids) { const o = hostOpts.find((x) => x.id === id); if (o) return o; }
    return null;
  }
  function formIdea(ctx, info) {
    const t = ctx.t, day = info.day;
    const mem = mod('memory'), ps = mod('psyche'), soc = mod('social'), reg = soc?.people || null;
    const Uv = universe();
    const hostOpts = safe(() => deps.hostOptions?.(), []) || [];
    const cueSet = new Set(safe(() => mem.sceneCues(ctx), []) || []);
    const trig = [];   // what set the thought off (perceived)
    const sur = safe(() => mem.surfaced(t), null);
    if (sur) { for (const c of sur.cues || []) if (/^(person|place|object|food|music):/.test(c) && c !== 'place:home') cueSet.add(c); trig.push({ kind: 'recall', memory: sur.id }); }
    const dr = lastDream(t);
    if (dr) { for (const p of dr.people || []) cueSet.add(`person:${placeKey(p)}`); for (const pl of dr.places || []) if (pl !== 'home') cueSet.add(`place:${placeKey(pl)}`); trig.push({ kind: 'dream', about: dr.people[0] || dr.places[0] || null, eventId: dr.eventId, memory: dr.memory }); }
    const dv = info.drives || {};
    const ties = safe(() => soc.tieList(), []) || [];
    if (num(dv.social) >= 0.55) {
      for (const x of ties.filter((q) => q.closeness >= 3 && reg?.get?.(q.pid)).sort((a, b) => num(a.lastContact, -1e9) - num(b.lastContact, -1e9) || (a.pid < b.pid ? -1 : 1)).slice(0, 2)) cueSet.add(`person:${placeKey(reg.displayName(x.pid))}`);
      trig.push({ kind: 'lonely' });
    }
    const mood = safe(() => ps.mood(), null);
    const mems = (safe(() => mem.retrieve({ cues: [...cueSet], mood: mood ? { v: mood.valence, a: mood.arousal } : null, k: C.idea.k, purpose: 'wander', deep: true, reinforce: false, t }), []) || [])
      .filter((m) => m.kind !== 'plan').sort((a, b) => num(b.score) - num(a.score) || (a.id < b.id ? -1 : 1));
    const cands = [];
    // a thought he had this week doesn't come back as a new idea (it is still there, or he let it go)
    const recent = new Set(S.ideas.filter((x) => t - x.t < C.idea.repeatDays * 24).map((x) => x.option));
    const push = (c) => { if (c && c.option?.id && !recent.has(c.option.id) && !cands.some((x) => x.option.id === c.option.id)) cands.push(c); };
    const tieOf = (pid) => ties.find((x) => x.pid === pid) || null;
    const personCand = (pname, w, src) => {
      const pid = safe(() => reg.find(pname), null); if (!pid || /takeshi/i.test(pid)) return;
      const p = safe(() => reg.get(pid), null); if (!p || p.away) return;
      const tie = tieOf(pid);
      const o = personOpt(pid, hostOpts);
      const gapD = tie && Number.isFinite(tie.lastContact) ? (t - tie.lastContact) / 24 : 30;
      if (o) {
        const shape = o.id.startsWith('visit:') ? 'dropby' : o.id.startsWith('call:') ? 'call' : 'message';
        push({ shape, option: { ...o, needs: { social: 0.4 } }, person: reg.displayName(pid), pid, w, unf: clamp(gapD / 10, 0.15, 1), src });
        return;
      }
      if (tie && tie.closeness < 3 && tie.hours > 0 && p.workplace?.name) {
        const it = Uv.byKey.get(keyOfName(p.workplace.name));
        if (it && it.id && it.native) push({ shape: 'workplace', item: it, option: optionFor(it, { idea: true, needs: { social: 0.35 } }), person: reg.displayName(pid), pid, w: w * 0.9, unf: 0.85, src });
      }
    };
    const here = placeKey(ctx.activity?.place || ''), work = placeKey(safe(() => deps.mindView?.().job?.place, '') || town.resident?.work?.name || '');
    const placeCand = (it, w, src) => {
      if (!it || !it.id || it.type === 'recipe') return;
      // not where he is right now, not where he works; "going back" only to somewhere he really hasn't been lately
      if (placeKey(it.name) === here || placeKey(it.name) === work || (it.near && placeKey(it.near) === here)) return;
      if (known.has(it.key) && num(safe(() => ps.familiarity(`place:${placeKey(it.type === 'stop' ? it.near : it.name)}`, t), 1), 1) > C.idea.revisitBelow) return;
      if (!(it.native || it.type === 'spot')) { const o = hostOpts.find((x) => x.id === it.id); if (o) push({ shape: 'extra', item: it, option: { ...o, place: it.name }, w, unf: known.has(it.key) ? 0.4 : 1, src }); return; }
      const shape = it.type === 'stop' ? 'stop' : it.type === 'spot' ? 'spot' : known.has(it.key) ? 'revisit' : it.type === 'place' ? it.kind : 'building';
      push({ shape, item: it, option: optionFor(it, { idea: true }), w, unf: known.has(it.key) ? null : 1, src });
    };
    mems.forEach((m, i) => {
      const w = 1 - 0.1 * i;
      const src = { kind: 'memory', memory: m.id, events: (safe(() => mem.episode(m.id)?.src, []) || []).filter((x) => /^event:/.test(x)).map((x) => x.slice(6)).filter((x) => EVENT_ID.test(x)).slice(0, 2), cue: null };
      const mc = safe(() => mem.episode(m.id)?.cues, []) || [];
      src.cue = mc.find((c) => cueSet.has(c) && !/^(season|tod|weather):/.test(c)) || null;
      for (const p of m.people || []) personCand(p, w, src);
      if (m.place && m.place !== 'home') placeCand(Uv.byKey.get(keyOfName(m.place)), w * 0.9, src);
      // the map: somewhere unknown that shares a word with the memory (jazz → a record building)
      const mw = words(m.text);
      const hits = Uv.items.filter((it) => it.id && !known.has(it.key) && !recent.has(it.id) && it.words?.some((x) => mw.has(x))).map((it) => [it, it.words.filter((x) => mw.has(x)).length]).sort((a, b) => b[1] - a[1] || (a[0].key < b[0].key ? -1 : 1)).slice(0, 1);
      for (const [it, n] of hits) placeCand(it, w * Math.min(0.9, 0.4 + 0.2 * n), src);
    });
    // passing by (on the tram, walking past): unknown places right here
    const pos = ctx.pos && Number.isFinite(ctx.pos.x) ? ctx.pos : null;
    if (pos && ['tram', 'wait', 'walk', 'scooter', 'bench', 'square', 'park', 'river', 'garden'].includes(info.idle)) {
      const near = Uv.items.filter((it) => it.id && !known.has(it.key) && it.pos && (it.native || it.type === 'spot')).map((it) => [it, dist(pos, it.pos)]).filter(([, d]) => d >= 30 && d <= 140).sort((a, b) => a[1] - b[1] || (a[0].key < b[0].key ? -1 : 1)).slice(0, 3);
      for (const [it, d] of near) placeCand(it, 0.75 * (1 - d / 280), { kind: ['tram', 'wait', 'walk', 'scooter'].includes(info.idle) ? 'passing' : 'here', place: ctx.activity?.place || null, idle: info.idle, cue: null, events: [] });
    }
    if (dr) for (const p of dr.people || []) personCand(p, 0.9, { kind: 'dream', memory: dr.memory, events: dr.eventId ? [dr.eventId] : [], cue: null, about: p });
    // lonely: the people he hasn't been in touch with longest come to mind by themselves
    if (num(dv.social) >= 0.55) for (const x of ties.filter((q) => q.closeness >= 3 && reg?.get?.(q.pid)).sort((a, b) => num(a.lastContact, -1e9) - num(b.lastContact, -1e9) || (a.pid < b.pid ? -1 : 1)).slice(0, 2))
      personCand(reg.displayName(x.pid), 0.5 + 0.4 * clamp((num(dv.social) - 0.55) / 0.45), { kind: 'lonely', events: [], cue: null });
    if (info.idle === 'home' || info.idle === 'rest' || info.idle === 'awake') for (const r of REC) if (!known.has(r.key)) { const o = hostOpts.find((x) => x.id === r.id); if (o) push({ shape: 'cook', item: r, option: { ...o, place: 'home' }, w: 0.55, unf: 1, src: { kind: 'here', place: 'home', events: [], cue: null } }); }
    if (!cands.length) return null;
    // score: cue × drive fit × unfamiliarity
    const wallet = num(ctx.wallet, 1e9);
    for (const c of cands) {
      const v = safe(() => ps.valueOf({ ...c.option, needs: { ...(c.option.needs || {}) } }, ctx), null);
      const fit = clamp(C.idea.fitBase + num(v?.value), 0.05, 1.2);
      const unf = c.unf == null ? clamp(num(v?.novelty, 0.5), 0.1, 1) : c.unf;
      c.parts = v?.parts || {};
      c.score = r3(c.w * fit * unf);
      if ((c.option.estCost || c.option.cost || 0) > wallet) c.score = 0;
    }
    cands.sort((a, b) => b.score - a.score || (a.option.id < b.option.id ? -1 : 1));
    // reachability of the best few (ideas can be for tomorrow: a long trip halves the pull, no more)
    for (const c of cands.slice(0, 3)) if (c.item?.pos && pos) { const m = trip(c.item, pos, t); c.trip = m; if (m > C.explore.maxTripMin * 1.6) c.score = r3(c.score * 0.5); }
    cands.sort((a, b) => b.score - a.score || (a.option.id < b.option.id ? -1 : 1));
    const best = cands[0];
    if (!best || best.score < C.idea.threshold) return { below: true, best: best ? { id: best.option.id, score: best.score } : null };
    if (liveIdeas(t).some((x) => x.option === best.option.id)) return { below: true, dup: best.option.id };
    return createIdea(ctx, best, trig, info);
  }
  function createIdea(ctx, c, trig, info) {
    const t = ctx.t, day = info.day;
    const id = `i${day}-${++S.seq}`;
    const life = rng.range(C.idea.lifeH[0], C.idea.lifeH[1], 'wander', 'ideaLife', id);
    const src = c.src || {};
    const trigger = src.kind === 'dream' ? trig.find((x) => x.kind === 'dream') : src.kind === 'passing' || src.kind === 'here' ? src : trig[0] || null;
    const cause = causePhrase(trigger ? { ...trigger, place: trigger.place || ctx.activity?.place || null } : null);
    const it = c.item || null;
    const x = { name: it?.type === 'stop' ? it.name : it?.name || c.option.place || '', near: it?.near || null, district: it?.district || null, person: c.person || null, when: whenPhrase(hourOf(t), workdayOf(t + 24), workdayOf(t)), cause, known: it ? known.has(it.key) : false };
    const text = ideaText(c.shape, x, rng.pick, id);
    // the drive it answers (the valuation's biggest pull among what mind-wandering serves; 'newness' is novelty)
    const DRV = { newness: 'novelty', novelty: 'novelty', social: 'social', meaning: 'meaning', competence: 'competence' };
    const agg = {}; for (const [k, v] of Object.entries(c.parts || {})) if (DRV[k] && v > 0) agg[DRV[k]] = (agg[DRV[k]] || 0) + v;
    const drive = Object.entries(agg).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] || 'novelty';
    const causes = [...new Set([...(src.events || []), ...(trigger?.eventId ? [trigger.eventId] : [])])].filter((e) => EVENT_ID.test(e)).slice(0, 4);
    if (src.memory) causes.push({ cond: 'memory', value: src.memory });
    if (src.cue) causes.push({ cond: 'cue', value: src.cue });
    if (trigger && trigger.kind !== 'memory') causes.push({ cond: trigger.kind, value: trigger.about || trigger.place || trigger.memory || null });
    causes.push({ cond: 'drive', value: drive, level: r3(num(info.drives?.[drive === 'novelty' ? 'boredom' : drive])) });
    causes.push({ cond: 'idle', value: info.idle }, { cond: 'pIdea', value: r3(info.p) });
    const own = !!(c.option.wander && OWN_PREFIX.test(c.option.id));
    const rec = { id, t: r3(t), day, shape: c.shape, option: c.option.id, own, kind: c.option.kind || String(c.option.id).split(':')[0], label: c.option.wander ? ideaLabel(c.shape, x) : c.option.label || c.option.id,
      text, person: c.person || null, pid: c.pid || null, place: c.option.place || null, item: it?.key || null, causes, score: c.score, drive, until: r3(t + life), status: 'live' };
    rec.needs = c.shape === 'call' || c.shape === 'dropby' || c.shape === 'message' ? { social: C.idea.boost } : c.shape === 'cook' ? { competence: C.idea.boost * 0.6, novelty: C.idea.boost } : { novelty: C.idea.boost };
    rec.eventId = emit({ type: 'idea', t, actors: ['takeshi'], place: ctx.activity?.place || null, causes, effects: { idea: id, option: rec.option, shape: rec.shape, score: rec.score, until: rec.until, drive }, perceived: true,
      text, line: `[mind] ${me()} thinks: “${clip(text, 180)}”` });
    S.ideas.push(rec);
    trim();
    S.perDay[day] = (S.perDay[day] || 0) + 1; S.lastIdeaT = r3(t); S.stats.ideas++; week(t).ideas++;
    for (const k of Object.keys(S.perDay)) if (+k < day - 60) delete S.perDay[k];
    return rec;
  }
  function trim() {
    if (S.ideas.length <= C.idea.keep) return;
    const drop = S.ideas.filter((x) => x.status !== 'live').slice(0, S.ideas.length - C.idea.keep);
    S.ideas = S.ideas.filter((x) => !drop.includes(x));
  }
  function week(t) {
    const w = Math.floor((dayOf(t) - 1) / 7);
    let r = S.weeks.at(-1);
    if (!r || r.w !== w) { r = { w, from: w * 7 + 1, ideas: 0, acted: 0, faded: 0, dreams: 0, learned: 0, explored: 0 }; S.weeks.push(r); if (S.weeks.length > C.weeks) S.weeks.shift(); }
    return r;
  }
  function lastDream(t) { const d = S.dreams.at(-1); return d && t >= d.t && t < d.until ? d : null; }
  function outcome(it, status, t, ev) {
    it.status = status; it.outcomeT = r3(t);
    if (status === 'acted') {
      it.actedEv = ev?.id || null; S.stats.acted++; week(t).acted++;
      it.outcomeEv = emit({ type: 'ideaActed', t, actors: ['takeshi'], place: ev?.place || it.place || null, causes: [it.eventId, ev?.id].filter((x) => typeof x === 'string' && EVENT_ID.test(x)), effects: { idea: it.id, option: it.option }, perceived: true,
        text: `followed up an idea: ${it.label}`, line: `[mind] ${me()} follows through on an idea he had: ${clip(it.label.replace(/ \(an idea I had\)$/, ''), 110)}` });
      const ps = mod('psyche');
      it.expectation = safe(() => ps.expect({ t, about: `idea:${it.id}`, prediction: { type: 'activityEnd', ...(it.place && it.own ? { place: it.place } : {}) }, confidence: 0.65, due: t + 4, stake: 0.3, valence: 0.5, text: `${clip(it.label.replace(/ \(an idea I had\)$/, ''), 80)} would do me good` }), null);
    } else {
      S.stats.faded++; week(t).faded++;
      it.outcomeEv = emit({ type: 'ideaFaded', t, actors: ['takeshi'], causes: [it.eventId].filter(Boolean), effects: { idea: it.id, option: it.option }, perceived: false, text: `an idea faded: ${clip(it.text, 120)}` });
    }
    archive({ kind: 'idea', ...it });
  }

  /** One quarter hour of an idle moment: does a passing thought become an idea? → true when one formed. */
  function wanderSlot(ctx, idle, slot) {
    const t = ctx.t;
    S.stats.evals++;
    const day = dayOf(t);
    if ((S.perDay[day] || 0) >= C.idea.maxPerDay || t - S.lastIdeaT < C.idea.minGapH) return false;
    if (liveIdeas(t).length >= C.idea.liveMax) return false;
    const ps = mod('psyche');
    const dv = safe(() => ps.drives(), {}) || {}, md = safe(() => ps.mood(), {}) || {};
    const fatigue = clamp(1 - num(ctx.body?.energy, num(ctx.needs?.energy, 1))), stress = clamp(num(md.stress));
    const I = C.idea;
    const p = clamp(I.baseP * (0.4 + I.boredom * num(dv.boredom, 0.5) + I.lonely * num(dv.social, 0.5) + num(I.idle[idle])) * (1 - I.fatigue * fatigue) * (1 - I.stress * stress), 0, 0.6);
    if (!rng.draw(p, 'wander', 'idea', day, slot)) return false;
    S.stats.fired++;
    const r = safe(() => formIdea(ctx, { idle, drives: dv, mood: md, day, slot, p }), null);
    if (!r || r.below) { S.stats.below++; return false; }
    return true;
  }

  // ------------------------------------------------------------------ the module
  const api = {
    name: NAME, CONFIG,
    load(saved, ctx) {
      universe();
      S = saved && saved.schema ? migrate(saved) : null;
      known.clear();
      if (S) { for (const k of S.known) known.add(k); return; }
      S = fresh(num(ctx?.t, 0));
      seedKnown(ctx || {});
    },
    serialize() { return S; },
    tick(ctx) {
      if (!S) api.load(null, ctx);
      const t = num(ctx?.t, S.lastT);
      S.lastT = r3(t);
      for (const it of S.ideas) if (it.status === 'live' && t > it.until) outcome(it, 'faded', t, null);
      const slot = Math.floor(t / C.evalEveryH);
      if (slot === S.lastSlot) return;
      // a coarse tick (a slow loop, an accelerated test clock) still gives every quarter hour of this moment its draw
      const from = Math.max(S.lastSlot + 1, slot - C.catchUpSlots);
      S.lastSlot = slot;
      const idle = idleOf(ctx);
      if (!idle) return;
      for (let sl = from; sl <= slot; sl++) if (wanderSlot(ctx, idle, sl)) break;
    },
    onEvent(ev, ctx) {
      if (!S || !ev || !ev.type) return;
      const key = ev.id && EVENT_ID.test(ev.id) ? ev.id : `${ev.type}|${r3(num(ev.t, 0))}|${ev.place || ev.at || ''}`;
      if (S.seen.includes(key)) return;
      S.seen.push(key); if (S.seen.length > 300) S.seen.shift();
      const t = num(ev.t, num(ctx?.t, S.lastT)), f = ev.effects || {};
      const type = ev.type;
      if (type === 'activityStart') {
        const kind = ev.kind || f.kind, place = ev.place || f.place;
        const oid = ev.optionId || f.optionId || (typeof f.id === 'string' ? f.id : null);
        S.sleepStartT = kind === 'sleep' ? r3(t) : null;
        if (place) markKnown(keyOfName(place), { t });
        if (C.explore.spotKinds.includes(kind) && ctx?.pos) { const it = nearestItem(universe(), ctx.pos, ['spot'], 40); if (it && it.kind === kind) markKnown(it.key, { t }); }
        if (oid) {
          const it0 = universe().byId.get(oid);
          if (it0 && !known.has(it0.key) && markKnown(it0.key, { t })) { S.stats.explored++; week(t).explored++; }
          for (const it of S.ideas) if (it.status === 'live' && it.option === oid) outcome(it, 'acted', t, ev);
        }
      } else if (type === 'arrived') { markKnown(keyOfName(ev.place || f.place), { t }); }
      else if (type === 'read') { const n = ev.project?.name || f.project?.name; if (n) markKnown(keyOfName(n), { t }); }
      else if (type === 'alighted') { markKnown(stopByName?.get(placeKey(ev.at || f.at)), { t }); }
      else if (type === 'boarded') { markKnown(stopByName?.get(placeKey(ev.from || f.from)), { t }); }
      else if (type === 'cooked') { const rid = f.recipe || ev.recipe; if (rid) markKnown(`r:${rid}`, { t }); }
      else if (type === 'memoryDream') {
        S.dreams.push({ t: r3(t), eventId: ev.id || null, memory: f.memory || null, text: clip(String(ev.text || '').replace(/^Dreamed: /, ''), 200), people: f.people || [], places: f.places || [], until: num(f.until, t + 8) });
        if (S.dreams.length > 60) S.dreams.shift();
        week(t).dreams++;
      }
    },
    perception(ctx) {
      if (!S) return { facts: [], cues: [] };
      const live = liveIdeas(ctx.t).slice(-1);
      return { facts: live.map((it) => `An idea I've had: ${clip(it.text, 140)}`), cues: live.length ? ['idea'] : [] };
    },
    promptCard(ctx, purpose) {
      if (!S || !['plan', 'decide'].includes(purpose)) return '';
      const live = liveIdeas(ctx.t).slice(-2);
      const parts = [];
      if (live.length) parts.push(`Ideas I've had (option ids): ${live.map((it) => `${clip(it.text, 90)} [${it.option}]`).join(' ')}`);
      if (purpose === 'plan') { const ex = explore(ctx).slice(0, 2); if (ex.length) parts.push(`Somewhere I've never been, in reach: ${ex.map((o) => `${clip(o.place, 40)} [${o.id}]`).join(', ')}.`); }
      return clip(parts.join(' '), 360);
    },
    options(ctx) {
      if (!S || !ctx || ctx.activity?.kind === 'sleep') return [];
      const con = safe(() => deps.constraints?.(), {}) || {};
      if (con.mustRest || con.cantWalk || con.confined || con.inpatient || con.bedRest) return [];
      const out = [], pos = ctx.pos && Number.isFinite(ctx.pos.x) ? ctx.pos : null;
      for (const it of liveIdeas(ctx.t)) {
        if (!it.own || !it.item) continue;
        const item = universe().byKey.get(it.item); if (!item) continue;
        const o = optionFor(item, { idea: it.id, label: it.label, trip: trip(item, pos, ctx.t), needs: it.needs });
        if (fits(o, ctx)) out.push(o);
      }
      for (const o of explore(ctx)) if (!out.some((x) => x.id === o.id) && fits(o, ctx)) out.push(o);
      return out;
    },
    begin(option) { if (!option) return null; return { minutes: Math.round(num(option.minutes, 40)) }; },
    end(option, ctx) {
      if (!option || !S) return;
      const it = option.item ? universe().byKey.get(option.item) : universe().byId.get(option.id);
      if (it && markKnown(it.key, { t: num(ctx?.t, S.lastT) })) { S.stats.explored++; week(num(ctx?.t, S.lastT)).explored++; }
    },
    constraints() { return {}; },
    observe() {
      if (!S) return {};
      const t = S.lastT, Uv = universe();
      const cov = coverage(Uv, REC, known);
      const weeks = S.weeks.map((w) => ({ ...w, actedShare: w.ideas ? r3(w.acted / w.ideas) : null }));
      return {
        name: NAME, t, config: C, stats: S.stats, live: liveIdeas(t), ideas: S.ideas.slice(-40).reverse(), perDay: S.perDay, weeks,
        coverage: cov, known: known.size, universe: Uv.count + REC.length, explore: exploreCache.list.map((o) => ({ id: o.id, label: o.label, trip: o.trip ?? null })),
        dreams: S.dreams.slice(-20).reverse(), actedShare: S.stats.ideas ? r3(S.stats.acted / Math.max(1, S.stats.acted + S.stats.faded)) : null,
      };
    },
    // ---------------------------------------------------------------- for the host
    /** A live idea (or last night's dream) makes another module's option weigh more: { needs, idea } | null. */
    boost(id, t = S?.lastT ?? 0) {
      if (!S || !id) return null;
      const it = liveIdeas(t).find((x) => x.option === id);
      if (it) return { needs: it.needs || { novelty: C.idea.boost }, idea: it.id, place: it.place || null };
      const d = lastDream(t);
      if (d && /^(call|visit|message):/.test(id)) {
        const reg = mod('social')?.people;
        const pid = id.split(':').slice(1).join(':');
        if ((d.people || []).some((n) => safe(() => reg.find(n)) === pid)) return { needs: { social: 0.15 }, dream: d.memory };
      }
      return null;
    },
    /** One line for the Mind's novelty hints: the freshest live idea. */
    hint(t = S?.lastT ?? 0) { const it = S ? liveIdeas(t).at(-1) : null; return it ? `An idea I had: ${clip(it.text, 120)} (${it.option})` : null; },
    /** Option ids the day plan may use: live ideas first, then somewhere new in reach. */
    planIds(ctx) { if (!S) return []; const ids = liveIdeas(ctx.t).map((x) => x.option); for (const o of explore(ctx)) if (!ids.includes(o.id)) ids.push(o.id); return ids.slice(0, 4); },
    isKnown: (key) => known.has(key),
    universe: () => universe(),
    _state: () => S,
  };
  return api;
}

export default createWander;
