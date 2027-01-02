// server/life/memory — MEMORY v2: the memory lifecycle, the autobiography, recall, and the grounding gate.
// PERSISTENT_LIFE_PLAN §9 (memory & identity), §9.4 (grounding), §7 (cue-triggered involuntary recall).
//
// Rules this module keeps (the test greps the code, not these comments, for the forbidden calls):
//  - NOTHING HE THOUGHT IS EVER DELETED. Episodes are append-only (memory-episodes.jsonl). Leaving the working set
//    writes an 'out' record to memory-archive.jsonl; archived memories stay searchable and can come back ("deep recall").
//    A retold (reconsolidated) memory keeps its original; the retelling is appended (memory-retold.jsonl).
//  - Nothing invented: every LLM output passes the grounding gate (grounding.mjs) before it becomes memory.
//  - Deterministic: no unseeded randomness, no wall clock in any decision. Chance comes from deps.rng with keyed draws.
//  - Lexical retrieval (BM25 + cue tags + structure). No embedding model: the shared GPU keeps one model loaded.
//  - Game-time rates (1 game hour = 30 real s), all in CONFIG.
//
// Files (via deps.store; <BRAIN_DIR>/life/…):
//   memory.json            compact state: working-set dynamics, semantic facts, core self, lately, guard, queues, stats
//   memory-episodes.jsonl  every episode ever encoded (immutable)
//   memory-retold.jsonl    reconsolidated versions (original kept)
//   memory-archive.jsonl   everything that left a working set ('out'), and deep recalls ('in')
//   memory-autobio.jsonl   day/week/month/year/life chapters, core-self revisions, lately versions, old stories
import fs from 'node:fs';
import path from 'node:path';
import { fnv, tokens, clip, firstSentence, similarity, shingles, jaccard, norm, BM25, tokenSim, yenFmt, gistOf, salience, sentences } from './text.mjs';
import * as D from './dates.mjs';
import { cueExtractor, placeImplies, CUE_WEIGHT, cueCat } from './cues.mjs';
import { affectOf } from './emotion.mjs';
import { parseLog, importMems, daySummaryText, memId } from './backfill.mjs';
import { createGrounding } from './grounding.mjs';
import * as A from './autobio.mjs';

export const CONFIG = {
  schema: 1,
  hotCap: 600,              // episodic working set (PERSISTENT_LIFE_PLAN §9.1)
  hotSlack: 40,             // evict only when the set exceeds cap + slack (cheap amortised eviction)
  semanticCap: 300,
  decay: {                  // FSRS / Wixted power-law forgetting: R(Δ) = (1 + 19/81 · Δ/S)^−0.5, R(S) = 0.9
    baseH: 24,              // stability of an importance-1 memory, game hours
    growth: 1.35,           // ×1.35 per importance step (imp 5 ≈ 80 h, imp 9 ≈ 265 h)
    arousalMul: 0.8,        // emotional arousal lengthens stability (up to +80%)
    sleepBump: 1.3,         // consolidation during sleep for important/emotional memories (Murre & Dros 2015)
    sleepMinor: 1.04,
    recallGain: 1.6,        // S ×= 1 + gain·(1 − R) on recall: harder recall, bigger gain (spacing effect)
    backfillBump: 1.5,      // past memories of importance ≥ 6 survived consolidation
  },
  fadeR: 0.25,              // below this retention and older than fadeAgeH, prompts get the gist, not the detail
  fadeAgeH: 24 * 30,
  retrieve: { w: { rec: 1.0, imp: 1.2, rel: 1.6, cue: 1.0, emo: 0.25, pp: 1.0, fact: 0.8 }, mmrLambda: 0.72, dupSim: 0.6, deepRel: 0.7, candidates: 1500 },
  recall: {                 // involuntary recall (Berntsen & Rasmussen diary studies: 3–5 a day)
    evalEveryH: 0.25, baseP: 0.09, mRef: 6, minMatch: 0.9, minGapH: 1.5, maxPerDay: 7, minAgeH: 48, cooldownH: 72, noveltyMul: 1.6, surfaceH: 1.5,
  },
  recon: { p: 0.1, minAgeH: 72 },  // reconsolidation: a recalled memory may be retold with small drift
  guard: { sim: 0.85, keep: 12 },  // repetition guard for stored texts
  chapters: { llmWaitH: 48, backfillWaitH: 24 * 30, maxTries: 2, requestEveryH: 1, maxLlmPerDay: 2 }, // ≤ 2 chapter calls a game day on the shared GPU
  core: { stableDays: 14, minGapDays: 30, minEvidence: 3 },
  ground: { priority: 0.5, maxPerDay: 8, maxItems: 10, cacheCap: 400, queueCap: 20, maxTokens: 700 }, // LLM adjudication (between chapters 0.15–0.35 and conversations)
  lately: { days: 7 },
  // dreams (consolidation, no LLM): remembered on ~1 night in 3, more after a high-emotion day (emotional memories are
  // preferentially reactivated in sleep — Stickgold & Walker 2013; dream recall ~1–2 nights a week in surveys)
  dream: { baseP: 0.26, emoGain: 0.3, emoRef: 0.75, minP: 0.18, maxP: 0.65, imp: 4, residueUntilH: 12, olderMinAgeH: 48, keep: 40, nights: 120 },
};

const now0 = (x) => (Number.isFinite(x) ? x : 0);
const R = (dt, S) => Math.pow(1 + (19 / 81) * Math.max(0, dt) / Math.max(1, S), -0.5);

export function createMemory(deps = {}) {
  const cfg = mergeCfg(CONFIG, deps.config?.memory || deps.config || {});
  const store = deps.store || null;
  const hub = deps.hub || { get: () => null };
  const mindView = () => { try { return deps.mindView?.() || {}; } catch { return {}; } };
  const rngU = (...k) => (deps.rng?.u ? deps.rng.u(...k) : parseInt(fnv(k.join('|')), 16) / 2 ** 32);
  const draw = (p, ...k) => (deps.rng?.draw ? deps.rng.draw(p, ...k) : rngU(...k) < p);
  const pick = (arr, ...k) => (deps.rng?.pick ? deps.rng.pick(arr, ...k) : arr[Math.floor(rngU(...k) * arr.length)]);
  const emit = (ev) => { try { return deps.events?.emit?.(ev) ?? null; } catch { return null; } };
  const town = deps.town || {};
  const name = () => mindView().identity?.name || deps.config?.name || 'Takeshi Moriyama';

  // ------------------------------------------------------------------ in-RAM structures
  let S = null;                         // persisted compact state
  const eps = new Map();                // id → episode (immutable)
  const byTime = [];                    // ids in time order
  const hot = new Map();                // id → { S, la, n }
  const cold = new Map();               // id → { S, la, n } (archived; absent → initial dynamics)
  const retold = new Map();             // id → [{ v, t, text, emo, why }]
  const index = new BM25({ k1: 1.2, b: 0.5 }); // milder length normalisation: journals are naturally longer than plan lines
  const cueIdx = new Map();             // cue → [document numbers in the BM25 index]
  const acc = {};                       // scratch arrays for cue recall
  const mdIdx = new Map();              // 'MM-DD' → [ids] (anniversaries)
  const days = new Map();               // lifeDay → day record
  const chapters = new Map();           // 'kind:key' → chapter record
  const autobioIds = new Set();
  let archiveLines = 0, storyCount = 0, extract = null, grounding = null, lastCtx = null, inflight = null;
  const seenEv = new Set();
  const lowerWords = new Map();         // words he writes in lower case (his common nouns), from his own corpus
  let groundInflight = null;

  // ------------------------------------------------------------------ persistence helpers
  const append = (n, obj) => { try { store?.append?.(n, obj); } catch { /* the host logs store failures */ } };
  function readJsonl(n) {
    try {
      for (const f of ['lines', 'readLines', 'readAll', 'readAppend', 'readJsonl']) {
        if (typeof store?.[f] === 'function') { const r = store[f](n); if (Array.isArray(r)) return r.map((x) => (typeof x === 'string' ? safeParse(x) : x)).filter(Boolean); }
      }
      const dir = store?.dir || store?.root || store?.path || deps.config?.lifeDir;
      if (dir) for (const p of [path.join(dir, `${n}.jsonl`), path.join(dir, 'life', `${n}.jsonl`)]) if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').split('\n').map(safeParse).filter(Boolean);
    } catch { /* unreadable: start empty */ }
    return [];
  }

  function fresh() {
    return {
      schema: cfg.schema, born: null, backfill: { done: false },
      hot: {}, semantic: {}, core: { slots: null, rev: [], cand: {}, lastEdit: {} }, lately: null,
      guard: { reflection: [], story: [], lately: [], insight: [], stats: {} },
      recall: { lastEval: -1, lastT: -99, perDay: {}, log: [], scene: '' },
      consolidation: { lastNight: 0, nights: [] },
      chapters: { pending: [], lastDayClosed: 0, lastWeekIdx: -1, written: 0, llm: 0, fallback: 0, lastRequestT: -99 },
      live: {}, dayText: {}, grounding: freshGrounding(), groundCache: {}, groundQueue: [], repairs: {},
      retold: 0, deep: 0, stats: { added: 0, archived: 0, recalled: 0 }, reminisceDay: 0, now: 0,
      dreams: { list: [], nights: [] },
    };
  }
  function migrate(old) {
    const s = { ...fresh(), ...(old || {}) };
    s.schema = cfg.schema;
    for (const k of ['guard', 'recall', 'consolidation', 'chapters', 'grounding', 'stats', 'core', 'dreams']) s[k] = { ...fresh()[k], ...(old?.[k] || {}) };
    for (const k of ['groundCache', 'repairs']) s[k] = old?.[k] && typeof old[k] === 'object' ? old[k] : {};
    s.groundQueue = Array.isArray(old?.groundQueue) ? old.groundQueue : [];
    return s;
  }

  // ------------------------------------------------------------------ world views (registry, places)
  function registryPeople() {
    const out = [], seen = new Set();
    const soc = hub.get?.('social');
    // the social module's registry (server/life/social: hub.get('social').people.all()) is canonical when present
    const reg = soc?.people && typeof soc.people.all === 'function' ? soc.people : null;
    const list = reg ? safe(() => reg.all()) : soc ? (safe(() => soc.list?.()) || safe(() => soc.all?.()) || null) : null;
    const add = (p) => { const k = norm(p.name); if (!p.name || seen.has(k)) return; seen.add(k); out.push(p); };
    const mv = mindView();
    if (list) for (const p of list) {
      const nm = p.name || p.displayName; if (!nm) continue;
      const talks = mv.rels?.[p.id]?.talks || p.talks || 0;
      const known = p.known ?? ((p.kind && p.kind !== 'townsperson') || !!safe(() => reg?.ring?.(p.id)) || talks > 0 || !!mv.rels?.[p.id]?.coworker);
      const info = [p.occupation, p.workplace?.name ? `at ${p.workplace.name}` : null].filter(Boolean).join(' ');
      add({ name: nm, aliases: [...(p.aliases || []), ...(p.displayName && p.displayName !== nm ? [p.displayName] : [])], known, talks, id: p.id, info: info || null, relation: p.relation || null, household: p.household?.members || null, kind: p.kind || null });
      if (p.origName) add({ name: p.origName, known: false, talks: 0, renamedTo: nm }); // the name he knew them by before a rename
    }
    else {
      const born = mv.born ?? S?.born ?? 0;
      for (const r of Object.values(mv.rels || {})) {
        if (!r?.name) continue;
        if (/^n\d+$/.test(r.key || '')) add({ name: r.name, known: (r.talks || 0) > 0 || !!r.coworker, talks: r.talks || 0, id: r.key, info: r.how || null });
        else if (Number.isFinite(+r.met) && +r.met <= born + 1) add({ name: r.name, known: true, talks: 0, id: r.key, info: r.how || null, relation: r.how || null });   // family from his genesis
      }
    }
    for (const n of town.npcs || []) add({ name: n.name, known: false, talks: 0, id: `n${n.id}`, info: n.occupation?.label || null });
    return out;
  }
  /** The registry relative: "Omar Takahashi" + "mother" → Mrs. Takahashi (social canon relation / household), else null. */
  function relativeOf(owner, rel) {
    const o = norm(owner), r = norm(rel), people = registryPeople();
    const ownerP = people.find((p) => norm(p.name) === o);
    for (const p of people) {
      const rs = norm(p.relation || '');
      if (!rs) continue;
      if (rs === `${o}'s ${r}` || rs === `${o.split(' ')[0]}'s ${r}`) return p;
      if (ownerP?.id && (p.household || []).includes(ownerP.id) && new RegExp(`\\b${r}\\b`).test(rs)) return p;
      if ((o === norm(name()) || o === norm(name()).split(' ')[0]) && new RegExp(`(^|\\s)${r}$`).test(rs) && p.kind === 'family') return p;
    }
    return null;
  }
  function registryPlaces() {
    const out = [];
    for (const p of town.places || []) if (p?.name) out.push({ name: p.name });
    for (const b of town.buildings || []) if (b?.name) out.push({ name: b.name });
    for (const s of town.tramStops || []) if (s?.name) out.push({ name: s.name });
    const dists = new Set([...(town.places || []).map((p) => p.district), ...(town.npcs || []).map((n) => n.home?.district), town.resident?.home?.district].filter(Boolean));
    for (const d of dists) out.push({ name: d });
    for (const p of placesExtra()) out.push({ name: p.name, aliases: p.aliases || [] });
    for (const p of S?.places || []) out.push({ name: p });
    for (const g of ['Everland', 'Nagoya', 'home', 'the river', 'the beach', 'the shrine', 'the square', 'the station', 'Shōtengai', 'Sakura Linear Park', 'Kawa River']) out.push({ name: g });
    return out;
  }
  let extraCache = null;
  function placesExtra() {
    if (extraCache) return extraCache;
    extraCache = deps.placesExtra || [];
    if (!deps.placesExtra) {
      try {
        const p = deps.config?.placesExtraPath || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'places-extra.json');
        if (fs.existsSync(p)) { const j = JSON.parse(fs.readFileSync(p, 'utf8')); extraCache = Array.isArray(j) ? j : j.places || []; }
      } catch { extraCache = []; }
    }
    return extraCache;
  }
  function cues() {
    if (!extract) extract = cueExtractor({ places: registryPlaces().filter((p) => p.name.length > 3 && /[A-Z]/.test(p.name)), people: registryPeople().filter((p) => p.known !== false) });
    return extract;
  }

  // ------------------------------------------------------------------ episodes
  function s0(ep) { return cfg.decay.baseH * Math.pow(cfg.decay.growth, ep.imp - 1) * (1 + cfg.decay.arousalMul * (ep.emo?.a ?? 0.3) * Math.min(1, Math.abs(ep.emo?.v ?? 0) * 2 + 0.2)); }
  function dynOf(id) { return hot.get(id) || cold.get(id) || initDyn(eps.get(id)); }
  function initDyn(ep, bump = 1) { return { S: +(s0(ep) * bump).toFixed(2), la: ep.t, n: 0 }; }
  function retention(id, t) { const d = dynOf(id); return R(t - d.la, d.S); }

  /** Complete an episode's derived fields (dates, cues, gist, emotion). */
  function shape(e) {
    const t = +e.t, day = D.dayOf(t), dd = D.dateOfDay(day);
    const people = [...new Set((e.people || []).filter(Boolean).map(String))].slice(0, 6);
    const text = clip(String(e.text || ''), 480);
    const base = new Set(cues()(text, { people, place: e.place && e.place !== 'home' ? e.place : null }));
    if (e.place === 'home') base.add('place:home');
    for (const c of placeImplies(e.place || '', '')) base.add(c);
    base.add(`season:${D.season(dd.m)}`); base.add(`tod:${D.timeOfDay(((t % 24) + 24) % 24)}`);
    if (e.first) base.add('first:yes');
    for (const o of e.objects || []) base.add(`object:${norm(o)}`);
    const emo = e.emo || affectOf(text);
    return {
      id: e.id, t: +t.toFixed(3), day, kind: e.kind || 'obs', origin: e.origin || 'perceived', imp: Math.max(1, Math.min(10, Math.round(+e.imp || 3) + (['journal', 'thought', 'gap'].includes(e.kind) ? salience(text) : 0))),
      people, place: e.place || null, text, gist: e.gist || gistOf(text, 140), cues: [...base].sort(), emo, src: e.src || [], ...(e.flags?.length ? { flags: e.flags } : {}), ...(e.first ? { first: true } : {}), ...(e.aboutDay ? { aboutDay: e.aboutDay } : {}),
    };
  }
  function indexEp(ep) {
    eps.set(ep.id, ep);
    for (const w of String(ep.text).match(/(?<![.!?]\s|^)\b[a-z][a-z'-]{2,}\b/g) || []) lowerWords.set(w, (lowerWords.get(w) || 0) + 1);
    if (!byTime.length || byTime.at(-1) && eps.get(byTime.at(-1)).t <= ep.t) byTime.push(ep.id);
    else { let i = byTime.length; while (i > 0 && eps.get(byTime[i - 1]).t > ep.t) i--; byTime.splice(i, 0, ep.id); }
    const di = index.add(ep.id, tokens(`${ep.text} ${ep.people.join(' ')} ${ep.place || ''}`));
    for (const c of ep.cues) { let a = cueIdx.get(c); if (!a) cueIdx.set(c, (a = [])); a.push(di); }
    if (ep.imp >= 5 && ep.kind !== 'plan') { const md = D.dateOfDay(ep.day).md; let a = mdIdx.get(md); if (!a) mdIdx.set(md, (a = [])); a.push(ep.id); }
  }
  /** Encode an episode (idempotent by id). */
  function ingest(e, { persist = true, toHot = true, bump = 1 } = {}) {
    if (!e?.id || eps.has(e.id)) return eps.get(e?.id) || null;
    const ep = shape(e);
    if (!ep.text) return null;
    indexEp(ep);
    if (persist) append('memory-episodes', ep);
    if (toHot) hot.set(ep.id, initDyn(ep, bump));
    S.stats.added++;
    return ep;
  }

  /** Public: add a memory as the Mind encodes it. Accepts the MemoryStream shape { t, k, text, imp, who, where }. */
  function add(m, ctx = lastCtx) {
    if (!m || typeof m.text !== 'string') return null;
    const t = Number.isFinite(+m.t) ? +m.t : S.now;
    const kind = m.kind || ({ refl: 'insight', thought: m.imp === 5 ? 'journal' : 'thought', obs: 'obs', act: 'act', chat: 'chat', gap: 'gap', day: 'day' }[m.k] || 'obs');
    if (kind === 'day') { setDayText(D.lifeDayOf(t), m.text.replace(/^\w{3}: /, ''), 'reflection'); return null; }
    const rels = mindView().rels || {};
    const people = m.people || (m.who || []).map((w) => rels[`n${w}`]?.name || rels[w]?.name || (town.npcs || []).find((n) => n.id === +w)?.name).filter(Boolean);
    const id = m.id || (m.k ? memId({ t: m.t, k: m.k, text: m.text }) : `E${fnv(`${t}|${kind}|${m.text}`)}`);
    const origin = m.origin || (['refl', 'thought', 'gap'].includes(m.k) || ['insight', 'journal', 'thought', 'gap', 'plan'].includes(kind) ? 'reflected' : 'perceived');
    const ep = ingest({ id, t, kind, origin, imp: m.imp, people, place: m.where || m.place || ctx?.activity?.place || null, text: m.text, src: m.src || (m.events ? m.events : ['mind']), flags: m.flags, first: m.first });
    if (ep && ep.kind === 'chat' && ep.origin !== 'dreamed' && !S.sawChatEvents) for (const p of ep.people) liveDay(D.lifeDayOf(t)).people[p] = (liveDay(D.lifeDayOf(t)).people[p] || 0) + 1;
    maybeEvict();
    return ep;
  }

  // ------------------------------------------------------------------ working set & archive
  function priority(id, t) { const ep = eps.get(id), d = dynOf(id); return R(t - d.la, d.S) * (0.5 + ep.imp / 10) + (t - ep.t < 48 ? 1 : 0); }
  function maybeEvict(force = false) {
    if (!force && hot.size <= cfg.hotCap + cfg.hotSlack) return 0;
    const t = S.now;
    const ranked = [...hot.keys()].map((id) => [priority(id, t), id]).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
    let out = 0;
    for (const [, id] of ranked) { if (hot.size <= cfg.hotCap) break; archiveOut(id, t, 'faded from the working set'); out++; }
    return out;
  }
  function archiveOut(id, t, why) {
    const d = hot.get(id); if (!d) return;
    hot.delete(id); cold.set(id, d);
    append('memory-archive', { r: 'out', what: 'episode', id, t: +t.toFixed(3), dyn: d, why });
    archiveLines++; S.stats.archived++;
  }
  function archiveIn(id, t, cue) {
    const d = cold.get(id) || initDyn(eps.get(id));
    cold.delete(id); hot.set(id, d);
    append('memory-archive', { r: 'in', what: 'episode', id, t: +t.toFixed(3), cue });
    archiveLines++; S.deep++;
  }
  function reinforce(id, t, why) {
    const d = hot.get(id) || cold.get(id) || initDyn(eps.get(id));
    const r = R(t - d.la, d.S);
    d.S = +(d.S * (1 + cfg.decay.recallGain * (1 - r)) + 2).toFixed(2); d.la = +t.toFixed(3); d.n = (d.n || 0) + 1;
    if (hot.has(id)) hot.set(id, d); else cold.set(id, d);
    S.stats.recalled++;
    void why;
    return r;
  }

  // ------------------------------------------------------------------ reconsolidation (retelling with small drift)
  function latestText(id) { const v = retold.get(id); return v?.length ? v.at(-1).text : eps.get(id).text; }
  function maybeRetell(id, t, mood, key) {
    const ep = eps.get(id); if (!ep || t - ep.t < cfg.recon.minAgeH) return null;
    const r = retention(id, t);
    if (!draw(cfg.recon.p * (1.2 - r), 'memory', 'retell', id, dynOf(id).n)) return null;
    const cur = latestText(id);
    const ops = ['amounts', 'detail', 'time', 'mood'];
    const order = [...ops].sort((a, b) => rngU('memory', 'retellOp', id, a, key) - rngU('memory', 'retellOp', id, b, key));
    for (const op of order) {
      let text = cur, emo = { ...(retold.get(id)?.at(-1)?.emo || ep.emo) };
      if (op === 'amounts') text = cur.replace(/¥\s?([\d,]{4,})/g, (_, n) => { const v = +n.replace(/,/g, ''); const p = Math.pow(10, Math.max(0, String(v).length - 2)); return `about ${yenFmt(Math.round(v / p) * p)}`; }).replace(/about about/g, 'about');
      else if (op === 'detail') { const m = cur.match(/^(.*?)(\s*\([^)]{4,}\)|,\s[^,.]{12,}(?=[.!?]))/); if (m) text = cur.replace(m[2], ''); }
      else if (op === 'time') text = cur.replace(/\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b/g, 'one day').replace(/\b\d{1,2}:\d{2}\b/g, 'that day');
      else if (op === 'mood' && mood && Math.abs((mood.v ?? 0) - emo.v) > 0.3) { emo = { v: +(emo.v + 0.3 * ((mood.v ?? 0) - emo.v)).toFixed(2), a: emo.a }; text = cur; }
      if (text !== cur || (op === 'mood' && emo.v !== (retold.get(id)?.at(-1)?.emo || ep.emo).v)) {
        const v = { id, v: (retold.get(id)?.length || 0) + 1, t: +t.toFixed(3), op, text: clip(text, 480), emo };
        (retold.get(id) || retold.set(id, []).get(id)).push(v);
        append('memory-retold', v);
        S.retold++;
        emit({ type: 'memoryRetold', t, perceived: false, causes: [{ cond: 'recall', value: id }], effects: { op }, text: `retold ${id} (${op})` });
        return v;
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ retrieval
  function cueWeight(c) { const df = cueIdx.get(c)?.length || 0; const N = eps.size || 1; return (CUE_WEIGHT[cueCat(c)] ?? 0.5) * Math.log(1 + N / (1 + df)); }
  function view(id, t, extra = {}, query = null) {
    const ep = eps.get(id), d = dynOf(id), r = R(t - d.la, d.S);
    const faded = r < cfg.fadeR && t - ep.t > cfg.fadeAgeH;
    const rt = retold.get(id);
    const nowDay = D.dayOf(t);
    return { id, t: ep.t, day: ep.day, date: D.dateOfDay(ep.day).ymd, when: whenStr(ep, nowDay), kind: ep.kind, origin: ep.origin, people: ep.people, place: ep.place,
      text: faded ? (query ? gistOf(ep.text, 160, query) : ep.gist) : (rt?.length ? rt.at(-1).text : ep.text), original: rt?.length ? ep.text : undefined, faded, strength: +r.toFixed(3), imp: ep.imp, emo: ep.emo,
      archived: !hot.has(id), ...extra };
  }
  function whenStr(ep, nowDay) {
    const gap = nowDay - ep.day, hh = D.DOW[ep.day % 7];
    const clock = `${String(Math.floor(((ep.t % 24) + 24) % 24)).padStart(2, '0')}:${String(Math.floor((((ep.t % 24) + 24) % 1) * 60)).padStart(2, '0')}`;
    if (gap <= 0) return `today ${clock}`;
    if (gap < 7) return `${gap === 1 ? 'yesterday' : hh} ${clock}`;
    return `${D.longDate(ep.day)} (${D.relative(ep.day, nowDay)})`;
  }

  /**
   * retrieve({ query, cues, people, place, k, purpose, mood, deep, reinforce, exclude, kinds, t })
   * score = recency/strength + importance + BM25 relevance + cue overlap + emotional congruence + person/place match,
   * then MMR for diversity. Recall reinforces (unless reinforce:false) and may retell.
   */
  function retrieve(q = {}) {
    const t = Number.isFinite(q.t) ? q.t : S.now;
    const k = Math.max(1, Math.min(30, q.k ?? 6));
    const purpose = q.purpose || 'decide';
    const people = (q.people || []).filter(Boolean).map(String);
    const qPeople = new Set(people.map(norm));
    const qtoks = tokens(`${q.query || ''} ${people.join(' ')} ${q.place || ''}`);
    const qcues = new Set([...(q.cues || []), ...people.map((p) => `person:${norm(p)}`), ...(q.place ? [`place:${norm(q.place)}`] : []),
      ...(q.query ? cues()(q.query).filter((c) => /^(object|person|music|food|place):/.test(c)) : [])]);
    const exclude = new Set((q.exclude || []).map((x) => (typeof x === 'string' ? x : x?.id)));
    const kinds = q.kinds ? new Set(q.kinds) : null;
    const deepOk = q.deep ?? ['reflect', 'chat', 'reminisce', 'search', 'chapter'].includes(purpose);
    const bm = index.search(qtoks, { limit: cfg.retrieve.candidates });
    const maxBm = Math.max(1e-9, ...bm.values());
    const cand = new Set(bm.keys());
    const N = eps.size || 1;
    for (const c of qcues) { const docs = cueIdx.get(c); if (docs && docs.length <= Math.max(60, N * 0.3)) for (const i of docs.slice(-400)) cand.add(index.ids[i]); }
    const recentHot = [...hot.entries()].sort((a, b) => b[1].la - a[1].la || (a[0] < b[0] ? -1 : 1)).slice(0, 40).map(([id]) => id);
    for (const id of recentHot) cand.add(id);
    // structure: semantic facts that match the query point at the episodes they came from
    const factBoost = new Map();
    if (qtoks.length) {
      const qs = new Set(qtoks);
      for (const f of Object.values(S.semantic)) {
        if (!f.sources?.length) continue;
        let hit = 0; for (const tk of new Set(tokens(f.fact))) if (qs.has(tk)) hit++;
        if (hit) for (const id of f.sources) if (eps.has(id)) { factBoost.set(id, Math.max(factBoost.get(id) || 0, f.confidence * Math.min(1, hit / qs.size))); cand.add(id); }
      }
    }
    const qw = [...qcues].reduce((s, c) => s + cueWeight(c), 0) || 1;
    const W = cfg.retrieve.w, mood = q.mood || null;
    const scored = [];
    for (const id of cand) {
      if (exclude.has(id)) continue;
      const ep = eps.get(id); if (!ep || ep.t > t + 1e-6) continue;
      if (kinds && !kinds.has(ep.kind)) continue;
      if (q.since != null && ep.t < q.since) continue;
      const rel = (bm.get(id) || 0) / maxBm;
      let cue = 0, strongCues = 0;
      if (qcues.size) for (const c of ep.cues) if (qcues.has(c)) { cue += cueWeight(c); if (!['weather', 'season', 'tod'].includes(cueCat(c))) strongCues++; }
      cue /= qw;
      const isHot = hot.has(id), fb0 = factBoost.get(id) || 0;
      // deep recall from the archive: a strong cue, or a strong lexical match (important memories come back more easily)
      if (!isHot && !(deepOk && (fb0 > 0 || rel >= cfg.retrieve.deepRel - 0.06 * Math.max(0, ep.imp - 5) || strongCues >= 2))) continue;
      const d = dynOf(id), rec = R(t - d.la, d.S);
      const pp = ep.people.some((p) => qPeople.has(norm(p))) ? 1 : q.place && ep.place && norm(ep.place) === norm(q.place) ? 0.5 : 0;
      const emo = mood ? 1 - Math.abs((mood.v ?? 0) - ep.emo.v) / 2 : 0.5;
      const fb = factBoost.get(id) || 0;
      let s = W.rec * rec + W.imp * ep.imp / 10 + W.rel * rel + W.cue * cue + W.emo * emo + W.pp * pp + W.fact * fb - (isHot ? 0 : 0.25);
      if (qtoks.length && rel === 0 && cue === 0 && pp === 0) s *= 0.35; // a query was asked: unrelated memories only fill gaps
      scored.push({ id, s, rec, rel, cue, pp, emo, deep: !isHot });
    }
    scored.sort((a, b) => b.s - a.s || (a.id < b.id ? -1 : 1));
    // MMR: relevance minus redundancy with what is already picked
    const pool = scored.slice(0, Math.max(40, k * 6)), picked = [], toks = new Map();
    const tk = (id) => toks.get(id) || toks.set(id, new Set(tokens(latestText(id)))).get(id);
    while (picked.length < k && pool.length) {
      let bi = 0, bv = -Infinity;
      for (let i = 0; i < pool.length; i++) {
        let red = 0; for (const p of picked) red = Math.max(red, tokenSim(tk(pool[i].id), tk(p.id)));
        const v = cfg.retrieve.mmrLambda * pool[i].s - (1 - cfg.retrieve.mmrLambda) * red * 3;
        if (red >= cfg.retrieve.dupSim) continue;
        if (v > bv) { bv = v; bi = i; }
      }
      if (bv === -Infinity) break;
      picked.push(pool.splice(bi, 1)[0]);
    }
    const reinforceOn = q.reinforce ?? !['search', 'observe'].includes(purpose);
    const out = [];
    for (const p of picked) {
      if (reinforceOn) {
        if (p.deep) { archiveIn(p.id, t, `retrieval:${purpose}`); emit({ type: 'memoryDeepRecall', t, perceived: false, causes: [{ cond: 'retrieval', value: purpose }], effects: { memory: p.id }, text: `deep recall of ${p.id} for ${purpose}` }); }
        reinforce(p.id, t, purpose);
        maybeRetell(p.id, t, mood, `${purpose}|${Math.floor(t)}`);
      }
      out.push(view(p.id, t, { score: +p.s.toFixed(3), why: { rec: +p.rec.toFixed(2), rel: +p.rel.toFixed(2), cue: +p.cue.toFixed(2), pp: p.pp }, deep: p.deep }, q.query || null));
    }
    if (reinforceOn) maybeEvict();
    return q.chrono === false ? out : out.sort((a, b) => a.t - b.t);
  }
  /** The most recent n memories (working set), oldest first. */
  function recent(n = 6, kinds = null) {
    const out = [];
    for (let i = byTime.length - 1; i >= 0 && out.length < n; i--) { const ep = eps.get(byTime[i]); if (!kinds || kinds.includes(ep.kind)) out.push(view(ep.id, S.now)); }
    return out.reverse();
  }
  function between(t0, t1) { return byTime.map((id) => eps.get(id)).filter((e) => e.t >= t0 && e.t < t1).map((e) => view(e.id, S.now)); }
  /** Observer search: everything, archive included, no reinforcement. */
  function search(query, { k = 20, t = S.now } = {}) { return retrieve({ query, k, t, purpose: 'search', deep: true, reinforce: false, chrono: false }); }
  /** The prompt card for retrieved memories (dated, no more "Ddd HH:MM" ambiguity). */
  function memoriesCard(list) { return list?.length ? `## What I remember\n${list.map((m) => `${m.when} · ${m.text}`).join('\n')}` : ''; }

  // ------------------------------------------------------------------ involuntary recall
  function sceneCues(ctx) {
    const c = new Set();
    const place = ctx.activity?.place || ctx.activity?.placeId || null;
    if (place) { c.add(`place:${norm(String(place).replace(/^\w+:/, ''))}`); for (const x of placeImplies(String(place), ctx.activity?.kind)) c.add(x); }
    if (ctx.activity?.kind === 'home' || ctx.activity?.kind === 'sleep') c.add('place:home');
    for (const p of ctx.present || ctx.people || []) c.add(`person:${norm(p.name || p)}`);
    const w = String(ctx.weather?.state || ctx.weather || '').toLowerCase();
    if (/rain|drizzle|shower/.test(w)) c.add('weather:rain'); else if (/clear|sun/.test(w)) c.add('weather:sun'); else if (/cloud|overcast/.test(w)) c.add('weather:cloud');
    if (/storm|typhoon/.test(w)) c.add('weather:storm'); if (/snow/.test(w)) c.add('weather:snow');
    const at = D.at(ctx.t);
    c.add(`season:${at.season}`); c.add(`tod:${at.tod}`);
    for (const x of ctx.sceneCues || ctx.cues || []) if (typeof x === 'string' && x.includes(':')) c.add(x);
    return c;
  }
  /**
   * cueRecall(ctx): does something in the scene bring an old memory back? Called by tick every evalEveryH game hours.
   * Cause = the matched cues (place, people present, weather, food, music, season, date anniversary); chance only
   * modulates how often a strong match surfaces (≈ 3–5 a day awake). → { memory, cues, score, deep } | null
   */
  function cueRecall(ctx) {
    const t = ctx.t, rc = cfg.recall;
    if (ctx.activity?.kind === 'sleep' || ctx.activity?.state === 'sleeping') return null;
    const day = D.dayOf(t), today = S.recall.perDay[day] || 0;
    if (today >= rc.maxPerDay || t - S.recall.lastT < rc.minGapH) return null;
    const scene = sceneCues(ctx);
    const sig = [...scene].filter((c) => /^(place|person)/.test(c)).sort().join('|');
    const novel = sig !== S.recall.scene; S.recall.scene = sig;
    const md = D.dateOfDay(day).md;
    const anniv = new Set((mdIdx.get(md) || []).filter((id) => eps.get(id).day < day - 300));
    const N = eps.size || 1;
    // accumulate cue matches in typed arrays indexed by document number (no per-candidate objects: tick cost)
    if (!acc.score || acc.score.length < index.size) { const n = Math.max(1024, index.size * 2); acc.score = new Float64Array(n); acc.cnt = new Uint8Array(n); acc.strong = new Uint8Array(n); acc.mark = new Uint32Array(n); acc.stamp = 0; }
    const stamp = ++acc.stamp, touched = [];
    const weak = (c) => WEAK.has(cueCat(c));
    const touch = (i) => { if (acc.mark[i] !== stamp) { acc.mark[i] = stamp; acc.score[i] = 0; acc.cnt[i] = 0; acc.strong[i] = 0; touched.push(i); } };
    const w = new Map([...scene].map((c) => [c, cueWeight(c)]));
    const counted = new Set();
    for (const c of scene) {
      const docs = cueIdx.get(c); if (!docs || docs.length > N * 0.3) continue;
      counted.add(c);
      const wc = w.get(c), st = weak(c) ? 0 : 1;
      for (let k = docs.length - 1, n = 0; k >= 0 && n < 1500; k--, n++) { const i = docs[k]; touch(i); acc.score[i] += wc; acc.cnt[i]++; acc.strong[i] += st; }
    }
    const annivBonus = CUE_WEIGHT.anniversary * 2, annivSet = new Set();
    for (const id of anniv) { const i = index.byId.get(id); touch(i); acc.score[i] += annivBonus; acc.cnt[i]++; acc.strong[i]++; annivSet.add(i); }
    const weakExtra = [...scene].filter((c) => weak(c) && !counted.has(c));
    let best = null;
    for (const i of touched) {
      if (acc.strong[i] < 1 || (acc.cnt[i] < 2 && !annivSet.has(i))) continue;
      const id = index.ids[i], ep = eps.get(id);
      if (t - ep.t < rc.minAgeH || ep.kind === 'plan') continue;
      // weak cues (weather, season, time of day) too common to search by still add to a strong match
      let m = acc.score[i]; for (const c of weakExtra) if (ep.cues.includes(c)) m += w.get(c);
      if (m < rc.minMatch) continue;
      const d = dynOf(id);
      if (t - d.la < rc.cooldownH && d.n > 0) continue;
      const pr = m * (0.6 + 0.4 * ep.imp / 10) * (0.6 + 0.4 * R(t - d.la, d.S)) * (hot.has(id) ? 1 : 0.7);
      if (!best || pr > best.pr || (pr === best.pr && id < best.id)) best = { id, i, pr, m };
    }
    if (best) {
      const ep = eps.get(best.id);
      best.cues = [...ep.cues.filter((c) => scene.has(c) && (counted.has(c) || weak(c))), ...(annivSet.has(best.i) ? [`anniversary:${md}`] : [])];
    }
    if (!best) return null;
    const slot = Math.floor(t / rc.evalEveryH);
    const p = Math.min(0.6, rc.baseP * Math.min(2.2, best.m / rc.mRef) * (novel ? rc.noveltyMul : 1));
    const st = S.recall.stats || (S.recall.stats = { evals: 0, sumP: 0, sumM: 0, fired: 0 });
    st.evals++; st.sumP = +(st.sumP + p).toFixed(4); st.sumM = +(st.sumM + best.m).toFixed(3);
    if (!draw(p, 'memory', 'cueRecall', day, slot)) return null;
    // it surfaces
    st.fired++;
    const deep = !hot.has(best.id);
    if (deep) archiveIn(best.id, t, best.cues.join(','));
    const r = reinforce(best.id, t, 'involuntary');
    const mood = moodOf(ctx);
    const rt = maybeRetell(best.id, t, mood, `cue|${slot}`);
    const v = view(best.id, t);
    const cueWords = best.cues.map(cueLabel).filter(Boolean);
    const rec = { t: +t.toFixed(3), id: best.id, cues: best.cues, score: +best.m.toFixed(2), deep, retention: +r.toFixed(3), gist: v.text.slice(0, 160), retold: !!rt };
    S.recall.log.push(rec); if (S.recall.log.length > 60) S.recall.log.shift();
    S.recall.perDay[day] = today + 1; S.recall.lastT = t;
    for (const k of Object.keys(S.recall.perDay)) if (+k < day - 40) delete S.recall.perDay[k];
    S.recall.surfaced = { t, id: best.id, text: v.text, cues: cueWords, when: v.when };
    emit({ type: 'memoryRecall', t, actors: [name()], perceived: true, place: ctx.activity?.place,
      causes: best.cues.map((c) => ({ cond: 'cue', value: c })), effects: { memory: best.id, affect: eps.get(best.id).emo, deep },
      text: `A memory surfaced (${cueWords.join(', ')}): ${clip(v.text, 140)}`, line: `[memory] ${name()} remembers ${v.when} (${cueWords.join(', ')}): ${clip(v.text, 120)}` });
    // psyche reads the 'memoryRecall' event (effects.affect) through onEvent like any other appraisable event
    return { memory: v, cues: best.cues, score: rec.score, deep };
  }
  const cueLabel = (c) => { const [cat, v] = [cueCat(c), c.slice(c.indexOf(':') + 1)]; if (cat === 'tod' || cat === 'season') return null; if (cat === 'anniversary') return 'this date'; if (cat === 'person') return titleCase(v); if (cat === 'place') return v === 'home' ? 'home' : titleCase(v); return v; };
  function moodOf(ctx) { try { const ps = hub.get?.('psyche'); const a = ps?.mood?.() || ps?.affect?.() || ctx?.affect || ctx?.mood; const v = +(a?.v ?? a?.valence), ar = +(a?.a ?? a?.arousal); if (Number.isFinite(v)) return { v, a: Number.isFinite(ar) ? ar : 0.3 }; } catch { /* optional */ } return null; }

  // ------------------------------------------------------------------ day facts (live) & ledger
  function liveDay(d) { let r = S.live[d]; if (!r) S.live[d] = r = { earned: 0, spent: 0, rent: 0, shifts: 0, pays: [], places: {}, people: {}, visits: [], firsts: [] }; return r; }
  function factsOf(d) { return days.get(d)?.facts || S.live[d] || null; }
  function ledgerSum(fromT, toT) {
    const eco = hub.get?.('economy');
    const e = eco && (safe(() => eco.ledgerSum?.(fromT, toT)) || safe(() => eco.totals?.(fromT, toT)));
    if (e && Number.isFinite(+e.earned)) return { earned: +e.earned, spent: +e.spent || 0, rent: +e.rent || 0, net: e.net };
    // fallback: the Mind's own ledger rows ([day, start, earned, spent, rent, other, end]) + memory's day facts
    const mv = mindView(), rows = new Map((mv.ledger || []).map((r) => [r[0], r]));
    let earned = 0, spent = 0, rent = 0, any = false;
    for (let d = D.lifeDayOf(fromT); d <= D.lifeDayOf(toT - 1e-6); d++) { // life days (05:00 → 05:00); ledger rows by the same day number
      const r = rows.get(d);
      if (r) { earned += r[2]; spent += r[3]; rent += r[4]; any = true; continue; }
      if (mv.money?.day === d) { earned += mv.money.earned || 0; spent += mv.money.spent || 0; any = true; continue; }
      const f = factsOf(d); if (f) { earned += f.earned; spent += f.spent; rent += f.rent || 0; any = true; }
    }
    return any ? { earned, spent, rent } : null;
  }

  function onEvent(ev, ctx) {
    if (!ev || ev.id == null && !ev.type) return;
    const key = ev.id ?? `${ev.type}|${ev.t}|${ev.text || ''}|${ev.place || ''}`;
    if (seenEv.has(key)) return; seenEv.add(key); if (seenEv.size > 2000) seenEv.delete(seenEv.values().next().value);
    const t = Number.isFinite(+ev.t) ? +ev.t : ctx?.t ?? S.now;
    const d = liveDay(D.lifeDayOf(t)), type = String(ev.type || '');
    const amt = +(ev.amount ?? ev.yen ?? ev.effects?.amount ?? ev.effects?.yen ?? NaN);
    const place = ev.place || ev.name || ev.placeName || null;
    if (type === 'earned' && Number.isFinite(amt)) { d.earned += amt; d.shifts++; }
    else if (type === 'paid' && Number.isFinite(amt)) { d.spent += amt; d.pays.push([amt, place || '?']); }
    else if (type === 'rent' && Number.isFinite(amt)) d.rent += amt;
    else if (type === 'arrived' && place) {
      d.places[place] = (d.places[place] || 0) + 1;
      if (/^[A-Z]/.test(place) && !(S.places || []).includes(place)) { (S.places ||= []).push(place); d.firsts.push(`first time at ${place}`); extract = null; }
    } else if (type === 'chatEnd' || type === 'chatStart') { S.sawChatEvents = true; const who = ev.with?.name || ev.name || ev.person; if (who && type === 'chatEnd') d.people[who] = (d.people[who] || 0) + 1; }
    else if (type === 'visit' && place) d.visits.push(place);
    // life events from other subsystems that he perceived become episodes
    if (ev.text && ev.perceived !== false && !type.startsWith('memory') && !type.startsWith('idea') && !BODY_TYPES.has(type) && ev.id != null) {
      ingest({ id: `V${fnv(String(ev.id))}`, t, kind: 'event', origin: 'perceived', imp: ev.importance ?? ev.effects?.importance ?? EVENT_IMP[type] ?? 4, people: ev.actors?.filter((a) => a !== name()) || [], place: ev.place || ctx?.activity?.place || null, text: ev.text, src: [`event:${ev.id}`] });
      maybeEvict();
    }
  }

  // ------------------------------------------------------------------ autobiography
  function setDayText(d, text, src) { S.dayText[d] = { text: clip(text, 300), src }; }
  function writeChapter(rec) {
    const key = `${rec.kind}:${rec.key}`;
    if (chapters.has(key) || (rec.kind === 'day' && days.has(rec.day))) return null;
    const r = { r: 'chapter', ...rec };
    if (rec.kind === 'day') days.set(rec.day, r); else chapters.set(key, r);
    autobioIds.add(key);
    append('memory-autobio', r);
    if (rec.kind !== 'day') S.chapters.written++;
    return r;
  }
  function dayRecs(from, to) { const out = []; for (let d = from; d <= to; d++) { const r = days.get(d); if (r) out.push(r); } return out; }
  function notableIn(fromDay, toDay) {
    const out = [];
    for (const id of byTime) { const e = eps.get(id); if (e.aboutDay) continue; if (e.day < fromDay || e.day > toDay + 1) continue; if (D.lifeDayOf(e.t) < fromDay || D.lifeDayOf(e.t) > toDay) continue; if ((e.kind === 'event' && e.imp >= 6) || (e.imp >= 8 && !['insight', 'journal', 'plan', 'thought'].includes(e.kind))) out.push(e); }
    for (const e of eps.values()) if (e.aboutDay && e.aboutDay >= fromDay && e.aboutDay <= toDay && !out.includes(e)) out.push(e);
    return out.filter((e) => !e.aboutDay || (e.aboutDay >= fromDay && e.aboutDay <= toDay));
    return out;
  }
  function workPlace() { return S.work?.place || mindView().job?.place || town.resident?.work?.name || null; }
  function closeDay(d, { t } = {}) {
    if (days.has(d)) return days.get(d);
    const facts = S.live[d] || { earned: 0, spent: 0, rent: 0, shifts: 0, pays: [], places: {}, people: {}, visits: [], firsts: [] };
    const from = (d - 1) * 24 + 5, to = d * 24 + 5;
    const dayEps = byTime.map((id) => eps.get(id)).filter((e) => e.t >= from && e.t < to);
    const journal = [...dayEps].reverse().find((e) => e.kind === 'journal');
    const rec0 = { ...facts, journal: journal?.id || null };
    const llm = S.dayText[d];
    const text = llm ? `${llm.text}${facts.earned ? ` (earned ${yenFmt(facts.earned)}, spent ${yenFmt(facts.spent + (facts.rent || 0))})` : ''}` : daySummaryText(rec0, dayEps, { workPlace: workPlace() });
    const r = writeChapter({ kind: 'day', key: D.dateOfDay(d).ymd, day: d, t: +(t ?? to).toFixed(3), text: clip(text, 420), facts: compactFacts(facts), journal: journal ? { id: journal.id, text: journal.gist } : null, src: llm ? llm.src : 'extract' });
    delete S.live[d]; delete S.dayText[d];
    S.chapters.lastDayClosed = Math.max(S.chapters.lastDayClosed, d);
    return r;
  }
  function closeWeekIfDone(d) {
    const wi = D.weekIndex(d); const [s, e] = D.weekRange(d);
    if (d !== e || chapters.has(`week:${D.weekKey(d)}`)) return null;
    const recs = dayRecs(s, e); if (!recs.length) return null;
    const text = A.weekText(recs.map((r) => ({ ...r, journal: r.journal ? { text: r.journal.text } : null })), { workPlace: workPlace(), notable: notableIn(s, e) });
    S.chapters.lastWeekIdx = Math.max(S.chapters.lastWeekIdx, wi);
    return writeChapter({ kind: 'week', key: D.weekKey(d), from: s, to: e, t: +(e * 24 + 5).toFixed(3), title: `Week of ${D.longDate(s)}`, text, src: 'extract' });
  }
  function enqueue(kind, key, from, to, t, wait) {
    const k = `${kind}:${key}`;
    if (chapters.has(k) || S.chapters.pending.some((p) => p.k === k)) return;
    S.chapters.pending.push({ k, kind, key, from, to, queuedT: +t.toFixed(3), deadlineT: +(t + wait).toFixed(3), tries: 0 });
  }
  function closeMonthYearIfDone(d, t, wait = cfg.chapters.llmWaitH) {
    const [ms, me] = D.monthRange(d);
    if (d === me) enqueue('month', D.dateOfDay(d).month, Math.max(1, ms), me, t, wait);
    const [ys, ye] = D.yearRange(d);
    if (d === ye) enqueue('year', String(D.dateOfDay(d).y), Math.max(1, ys), ye, t, wait + 1);
  }
  /** Extractive chapter text for a pending month/year (the deterministic fallback). */
  function extractive(p) {
    const recs = dayRecs(p.from, p.to);
    // a period without a single day record (months before the log begins, a mind-only seed) has nothing to tell: no chapter
    if (!recs.length) return null;
    if (p.kind === 'month') {
      const newPeople = [...new Set(recs.flatMap((r) => (r.facts?.firsts || []).filter((f) => f.startsWith('met ')).map((f) => f.slice(4))))];
      const { title, text } = A.monthText(recs.map((r) => ({ ...r, journal: r.journal ? { text: r.journal.text } : null })), { workPlace: workPlace(), notable: notableIn(p.from, p.to), newPeople, firstMonth: p.from <= 1, from: p.from });
      return { title, text };
    }
    const months = [...chapters.values()].filter((c) => c.kind === 'month' && c.from >= p.from && c.to <= p.to);
    const agg = { ...A.aggregate(recs), months: new Set(recs.map((r) => D.dateOfDay(r.day).month)).size };
    return A.yearText(months, agg, { workPlace: workPlace(), notable: notableIn(p.from, p.to), year: p.key, firstYear: p.from <= 1 });
  }
  const previews = new Map();
  function previewOf(p) { if (!previews.has(p.k)) previews.set(p.k, { kind: p.kind, key: p.key, from: p.from, to: p.to, ...(extractive(p) || { title: p.key, text: '' }), src: 'preview' }); return previews.get(p.k); }
  function finishPending(p, { title, text, src, llm } = {}) {
    previews.delete(p.k);
    S.chapters.pending = S.chapters.pending.filter((x) => x.k !== p.k);
    if (!title || !text) { S.chapters.empty = (S.chapters.empty || 0) + 1; return null; }   // nothing lived on record in the period
    if (p.revisionOf) { // a re-write of a damaged chapter: appended as its next revision
      if (src !== 'llm') return chapters.get(p.revisionOf); // the extractive interim revision is already there
      return writeRevision(p.revisionOf, { title, text, src, ...(llm ? { llm } : {}), method: 'rewritten after gate v1 damage' });
    }
    const rec = writeChapter({ kind: p.kind, key: p.key, from: p.from, to: p.to, t: +S.now.toFixed(3), title, text, src, ...(llm ? { llm } : {}) });
    if (rec) {
      if (src === 'llm') S.chapters.llm++; else S.chapters.fallback++;
      emit({ type: 'memoryChapter', t: S.now, perceived: false, causes: [{ cond: 'periodClosed', value: p.k }], effects: { src }, text: `${p.kind} chapter ${p.key} (${src})`, line: `[memory] chapter closed: ${title} (${src === 'llm' ? 'written' : 'from notes'})` });
    }
    return rec;
  }
  /** closePeriod(kind, key?) → the chapter now (extractive) or { queued } for LLM writing through the budget. */
  function closePeriod(kind, key = null, { now = false } = {}) {
    const t = S.now, d = D.lifeDayOf(t) - 1;
    if (kind === 'day') return closeDay(key ? D.dayOfYmd(key) : d, { t });
    if (kind === 'week') return closeWeekIfDone(key ? D.dayOfYmd(key.replace(/^W/, '')) + 6 : D.weekRange(d)[1] <= d ? d : D.weekRange(d)[0] - 1);
    if (kind === 'life') return closeLifeChapter(t, null);
    const anchor = key ? (kind === 'year' ? D.dayOfYmd(`${key}-06-15`) : D.dayOfYmd(`${key}-15`)) : d;
    const [from, to] = kind === 'year' ? D.yearRange(anchor) : D.monthRange(anchor);
    const k = kind === 'year' ? String(D.dateOfDay(anchor).y) : D.dateOfDay(anchor).month;
    enqueue(kind, k, Math.max(1, from), to, t, now ? 0 : cfg.chapters.llmWaitH);
    const p = S.chapters.pending.find((x) => x.k === `${kind}:${k}`);
    if (!p) return chapters.get(`${kind}:${k}`) || null;
    if (now || !deps.llm || !deps.budget) return finishPending(p, { ...extractive(p), src: 'extract' });
    return { queued: true, key: p.k };
  }
  async function writeWithLlm(p) {
    const recs = dayRecs(p.from, p.to);
    const lines = p.kind === 'month' ? recs.map((r) => `${D.longDate(r.day)} · ${clip(r.text, 150)}`).slice(0, 31)
      : [...chapters.values()].filter((c) => c.kind === 'month' && c.from >= p.from && c.to <= p.to).map((c) => `${c.key} · ${clip(c.text, 220)}`);
    const agg = A.aggregate(recs);
    const facts = [`work days: ${agg.workDays}`, `earned ${yenFmt(agg.earned)}, spent ${yenFmt(agg.spent)}`, `people: ${Object.keys(agg.people).slice(0, 8).join(', ') || '—'}`];
    const msgs = A.chapterMessages({ name: name(), kind: p.kind, label: p.kind === 'month' ? D.monthName(p.from) : p.key, lines, facts });
    const res = await deps.llm.chat({ tier: 'big', messages: msgs, json: true, maxTokens: 900, temperature: 0.6 });
    const j = A.validateChapter(res?.json || safeParse(res?.content));
    if (!j) return null;
    const g = await checkAsync({ summary: j.summary, turning_points: j.turning_points }, { t: p.to * 24, day: p.to, purpose: 'chapter', window: [(p.from - 1) * 24 + 5, p.to * 24 + 5] });
    // chapter people/places must come from the period itself
    const periodPeople = new Set(Object.keys(agg.people).map(norm));
    const strays = j.people.filter((x) => !periodPeople.has(norm(x)) && ![...periodPeople].some((pp) => pp.startsWith(norm(x))));
    if (strays.length > 1) return null;
    // a title is a name for the period, not a claim: it is never scanned. The model's own words are kept beside the
    // grounded text (raw), so a later gate can re-check the original rather than an edited copy.
    return { title: j.title, text: g.rewritten.summary, llm: { turning_points: g.rewritten.turning_points, rejected: g.rejected.length, unverified: g.unverified.length, raw: { title: j.title, summary: j.summary, turning_points: j.turning_points } } };
  }
  function pumpChapters(t) {
    const pend = S.chapters.pending;
    if (!pend.length) return;
    // months before years; a year waits for its months
    pend.sort((a, b) => (a.kind === b.kind ? a.from - b.from : a.kind === 'month' ? -1 : 1));
    for (const p of pend.slice(0, 4)) {
      if (p.kind === 'year' && pend.some((x) => x.kind === 'month' && x.from >= p.from && x.to <= p.to)) continue;
      if (!dayRecs(p.from, p.to).length) { finishPending(p, {}); continue; }   // no day on record: nothing to write (nor to ask the model)
      if (t >= p.deadlineT || p.tries >= cfg.chapters.maxTries || !deps.llm || !deps.budget) { finishPending(p, { ...extractive(p), src: 'extract' }); return; }
    }
    if (inflight || t - S.chapters.lastRequestT < cfg.chapters.requestEveryH) return;
    const today = D.dayOf(t), used = S.chapters.llmDay?.day === today ? S.chapters.llmDay.n : 0;
    if (used >= cfg.chapters.maxLlmPerDay) return;
    const p = pend.find((x) => !(x.kind === 'year' && pend.some((y) => y.kind === 'month' && y.from >= x.from && y.to <= x.to)) && dayRecs(x.from, x.to).length);
    if (!p) return;
    S.chapters.lastRequestT = t;
    let grant;
    try { grant = deps.budget.request('memory.chapter', p.queuedT < (S.backfill.at ?? -1) + 1 ? 0.15 : 0.35, t); } catch { grant = false; } // past chapters are the lowest priority on the shared GPU
    const go = (g) => {
      if (!(g === true || g?.ok || g?.granted)) return;
      p.tries++; S.chapters.llmDay = { day: today, n: used + 1 };
      inflight = Promise.resolve().then(() => writeWithLlm(p)).then((r) => { if (r && S.chapters.pending.includes(p)) finishPending(p, { ...r, src: 'llm' }); })
        .catch(() => { /* refused or failed: the fallback writes it at the deadline */ }).finally(() => { inflight = null; try { g?.done?.(); } catch { /* optional */ } });
    };
    if (grant && typeof grant.then === 'function') grant.then(go, () => {}); else go(grant);
  }

  // life chapters: closed at turning points (events of importance ≥ 8), written once
  function closeLifeChapter(t, tp) {
    const lifeOpen = S.lifeOpen || { from: 1, startId: null };
    const toDay = tp ? D.lifeDayOf(tp.t) : D.lifeDayOf(t) - 1;
    if (toDay <= lifeOpen.from) return null;
    const recs = dayRecs(lifeOpen.from, toDay), agg = A.aggregate(recs);
    const { title, text } = A.lifeChapterText(lifeOpen.from, toDay, lifeOpen.startId ? eps.get(lifeOpen.startId) : null, tp, agg);
    const rec = writeChapter({ kind: 'life', key: `${D.dateOfDay(lifeOpen.from).ymd}..${D.dateOfDay(toDay).ymd}`, from: lifeOpen.from, to: toDay, t: +t.toFixed(3), title, text, src: 'extract', turningPoint: tp?.id || null });
    S.lifeOpen = { from: toDay, startId: tp?.id || null };
    return rec;
  }

  // ------------------------------------------------------------------ semantic memory (facts with sources)
  function setFact(key, fact, { about = [], confidence = 0.6, sources = [], t = S.now } = {}) {
    const old = S.semantic[key];
    fact = clip(fact, 200);
    if (old) {
      if (old.fact === fact && Math.abs(old.confidence - confidence) < 0.05) { old.sources = [...new Set([...old.sources, ...sources])].slice(-6); return old; }
      old.revisions = [...(old.revisions || []), { t: old.t ?? old.since, fact: old.fact, confidence: old.confidence }].slice(-5);
      Object.assign(old, { fact, confidence: +confidence.toFixed(2), sources: [...new Set([...old.sources, ...sources])].slice(-6), t: +t.toFixed(3) });
      return old;
    }
    const f = { id: `F${fnv(key)}`, key, fact, about, confidence: +confidence.toFixed(2), sources: sources.slice(-6), since: +t.toFixed(3), t: +t.toFixed(3), revisions: [] };
    S.semantic[key] = f;
    const keys = Object.keys(S.semantic);
    if (keys.length > cfg.semanticCap) {
      const worst = keys.map((k) => S.semantic[k]).filter((x) => !x.key.startsWith('finished:') && !x.key.startsWith('own:')).sort((a, b) => a.confidence - b.confidence || a.t - b.t)[0];
      if (worst) { append('memory-archive', { r: 'out', what: 'fact', id: worst.id, t: +t.toFixed(3), item: worst, why: 'semantic cap' }); archiveLines++; delete S.semantic[worst.key]; }
    }
    return f;
  }
  function finishedFact(title) {
    const k = `finished:${A.normTitle(title)}`, f = S.semantic[k];
    if (!f) return null;
    const day = D.lifeDayOf(f.since);
    return { t: f.since, day, ymd: D.dateOfDay(day).ymd, id: f.sources[0] };
  }
  function recordCompletion(title, t, srcId) {
    const k = `finished:${A.normTitle(title)}`;
    if (S.semantic[k]) { S.semantic[k].repeats = (S.semantic[k].repeats || 0) + 1; return; }
    setFact(k, `I finished ${title} (${D.longDate(D.lifeDayOf(t))})`, { about: [title], confidence: 0.6, sources: srcId ? [srcId] : [], t });
  }
  /** Derive facts from what memory holds (gist extraction). Deterministic; run at consolidation and after backfill. */
  function deriveFacts(t) {
    const mv = mindView(), nowDay = D.lifeDayOf(t);
    // people he knows
    for (const r of Object.values(mv.rels || {})) {
      if (!r?.name || !(r.talks >= 3)) continue;
      const src = byTime.slice(-3000).filter((id) => eps.get(id).kind === 'chat' && eps.get(id).people.includes(r.name)).slice(-3);
      if (!src.length) continue;
      setFact(`person:${norm(r.name)}`, `${r.name}: ${r.how || 'someone I know'}${r.occupation ? ` (${String(r.occupation).toLowerCase()})` : ''}. We've talked ${r.talks} times.`, { about: [r.name], confidence: Math.min(0.95, 0.5 + Math.log10(1 + r.talks) / 4), sources: src, t });
    }
    // what he owns
    for (const p of mv.possessions || []) {
      const since = Number.isFinite(+p.since) ? D.lifeDayOf(+p.since) : null;
      // the episodes of getting it (encoded within a day of `since`, naming the thing) are this fact's sources
      const item = norm(p.id || p.name).replace(/^(his|her|their|my) /, '');
      const src = Number.isFinite(+p.since) ? byTime.filter((id) => { const e = eps.get(id); return e.origin !== 'dreamed' && e.t >= +p.since - 12 && e.t <= +p.since + 24 && (e.cues.includes(`object:${item}`) || norm(e.text).includes(item)); }).slice(0, 4) : [];
      setFact(`own:${p.id || norm(p.name)}`, `I own ${String(p.name || p.id).replace(/^(his|her|their) /, 'my ')}${since ? ` (since ${D.longDate(since)})` : ''}.`, { about: [p.id || p.name], confidence: 0.95, sources: src, t });
    }
    // work: which weekdays he works (last 8 weeks of day records)
    const recs = dayRecs(Math.max(1, nowDay - 56), nowDay - 1);
    if (recs.length >= 14) {
      const per = Array(7).fill(0), tot = Array(7).fill(0);
      for (const r of recs) { tot[r.day % 7]++; if (r.facts?.earned > 0) per[r.day % 7]++; }
      const wd = [1, 2, 3, 4, 5, 6, 0].filter((i) => tot[i] && per[i] / tot[i] >= 0.7).map((i) => D.DOW[i]);
      if (wd.length && workPlace()) setFact('work:days', `I work at ${workPlace()} on ${wd.join(', ')}.`, { about: [workPlace()], confidence: 0.9, sources: [], t });
      const eat = {};
      for (const r of recs) for (const [, at] of r.facts?.pays || []) if (!/^tram/.test(at)) eat[at] = (eat[at] || 0) + 1;
      const fav = Object.entries(eat).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
      if (fav && fav[1] >= 10) setFact('habit:eat', `I eat most often at ${fav[0]} (${fav[1]} times in the last ${recs.length} days).`, { about: [fav[0]], confidence: 0.8, sources: [], t });
    }
    // recurring insights become beliefs (gist across episodes)
    const ins = byTime.filter((id) => eps.get(id).kind === 'insight').slice(-400);
    const sets = ins.map((id) => [id, new Set(tokens(eps.get(id).text))]);
    const used = new Set();
    for (let i = sets.length - 1; i >= 0; i--) {
      const [id, s] = sets[i]; if (used.has(id) || s.size < 3) continue;
      const cl = [id];
      for (let j = i - 1; j >= 0; j--) if (!used.has(sets[j][0]) && tokenSim(s, sets[j][1]) >= 0.45) cl.push(sets[j][0]);
      if (cl.length >= 3) { for (const x of cl) used.add(x); setFact(`belief:${fnv(eps.get(id).gist)}`, eps.get(id).gist, { about: ['self'], confidence: Math.min(0.95, 0.4 + 0.1 * cl.length), sources: cl.slice(0, 6), t }); }
    }
  }

  // ------------------------------------------------------------------ core self & lately
  function birthday() { return D.birthDate(name(), fnv); }
  function ageAt(t) { const c = deps.calendar; let a = c?.ageAt ? safe(() => c.ageAt(t, name())) : c?.age ? safe(() => c.age(t)) : null; return Number.isFinite(a) ? a : D.ageOn(D.dayOf(t), birthday()); } // the calendar module owns the birthday; ours is the contract's fallback
  function coreCandidates(t) {
    const mv = mindView(), id = mv.identity || {}, nowDay = D.lifeDayOf(t);
    const firstWork = S.work?.sinceDay || null;
    const wf = S.semantic['work:days'];
    const people = Object.values(mv.rels || {}).filter((r) => /^n\d+$/.test(r.key || '') && r.talks >= 10 && r.feeling >= 1).sort((a, b) => (b.talks + b.feeling * 20) - (a.talks + a.feeling * 20) || (a.name < b.name ? -1 : 1)).slice(0, 3).map((r) => r.name);
    const values = Object.values(S.semantic).filter((f) => f.key.startsWith('belief:')).sort((a, b) => b.confidence - a.confidence || a.since - b.since).slice(0, 3).map((f) => f.fact);
    return {
      origin: id.origin || null,
      past: id.background ? A.firstPerson(id.background.split(/(?<=\.)\s+/).slice(0, 2).join(' '), name()) : null,
      arrivedDay: 1,
      work: workPlace() ? { what: `the counter at ${workPlace()}`, days: wf ? wf.fact.replace(/^I work at .+? on /, '').replace(/\.$/, '') : null, sinceDay: firstWork } : null,
      home: mv.home || town.resident?.home?.district || null,
      temper: id.personality ? A.firstPerson(id.personality, name()) : null,
      values: values.length ? values : (mv.beliefs || []).slice(0, 3),
      people, _day: nowDay,
    };
  }
  /** Evidence-gated slow edits: a slot changes only when the new value has held for stableDays, with evidence. */
  function updateCore(t) {
    const cand = coreCandidates(t), core = S.core, nowDay = D.lifeDayOf(t);
    if (!core.slots) { core.slots = { ...cand }; delete core.slots._day; core.rev.push({ t: +t.toFixed(3), slot: '*', to: 'seeded', evidence: [] }); append('memory-autobio', { r: 'core', t: +t.toFixed(3), slot: '*', slots: core.slots }); return true; }
    let changed = false;
    for (const slot of ['work', 'home', 'values', 'people', 'temper', 'past', 'origin']) {
      const a = JSON.stringify(core.slots[slot] ?? null), b = JSON.stringify(cand[slot] ?? null);
      if (a === b) { delete core.cand[slot]; continue; }
      const c = core.cand[slot];
      if (!c || c.v !== b) { core.cand[slot] = { v: b, sinceDay: nowDay }; continue; }
      const held = nowDay - c.sinceDay, gap = nowDay - (core.lastEdit[slot] ?? -999);
      const evidence = slot === 'people' ? (cand.people || []).flatMap((p) => byTime.slice(-2000).filter((id) => eps.get(id).people.includes(p)).slice(-2))
        : slot === 'values' ? Object.values(S.semantic).filter((f) => f.key.startsWith('belief:')).flatMap((f) => f.sources).slice(0, 6) : ['facts'];
      if (held >= cfg.core.stableDays && gap >= cfg.core.minGapDays && evidence.length >= Math.min(cfg.core.minEvidence, slot === 'people' || slot === 'values' ? cfg.core.minEvidence : 1)) {
        const from = core.slots[slot];
        core.slots[slot] = cand[slot]; core.lastEdit[slot] = nowDay; delete core.cand[slot];
        const rev = { t: +t.toFixed(3), slot, from, to: cand[slot], evidence: evidence.slice(0, 6) };
        core.rev.push(rev); if (core.rev.length > 30) core.rev.shift();
        append('memory-autobio', { r: 'core', ...rev });
        changed = true;
      }
    }
    return changed;
  }
  function coreText(t = S.now, { full = true } = {}) { if (!S.core.slots) updateCore(t); return A.renderCore(S.core.slots, { day: D.lifeDayOf(t), age: ageAt(t), name: name(), full }); }
  function updateLately(t) {
    const nowDay = D.lifeDayOf(t);
    const recs = dayRecs(Math.max(1, nowDay - cfg.lately.days), nowDay - 1);
    const ins = byTime.slice(-200).map((id) => eps.get(id)).filter((e) => e.kind === 'insight' && e.t > t - 24 * 7).sort((a, b) => b.imp - a.imp || b.t - a.t);
    const text = A.latelyText(recs.map((r) => ({ ...r, journal: null })), { workPlace: workPlace(), insights: ins, goals: mindView().goals || [], nowDay });
    if (!text) return false;
    const g = guard('lately', text);
    if (!g.ok) return false;
    S.lately = { text, t: +t.toFixed(3), day: nowDay };
    append('memory-autobio', { r: 'lately', t: +t.toFixed(3), day: nowDay, text });
    return true;
  }

  /**
   * selfContext(purpose) → the identity block for prompts, replacing the nightly rewritten "story so far":
   * core self + the years (closed year chapters) + this year's closed months + this month so far + lately + key facts.
   */
  function selfContext(purpose = 'plan', ctx = lastCtx) {
    const t = ctx?.t ?? S.now, nowDay = D.lifeDayOf(t), today = D.dateOfDay(nowDay);
    const budget = { chat: 1000, decide: 900, plan: 1300, reflect: 2000, catchup: 1200 }[purpose] ?? 1200;
    const parts = [`## Who I am\n${coreText(t, { full: purpose === 'reflect' || purpose === 'chapter' })}`];
    // closed years, plus a preview (extractive, not stored) of past years whose chapter is still waiting for the budget
    const pendingYears = S.chapters.pending.filter((p) => p.kind === 'year').map((p) => previewOf(p));
    const years = [...chapters.values()].filter((c) => c.kind === 'year').concat(pendingYears).sort((a, b) => a.from - b.from);
    if (years.length && purpose !== 'chat' && purpose !== 'decide') parts.push(`## My years here\n${years.map((y) => `- ${clip(y.text, 170)}`).join('\n')}`);
    const months = [...chapters.values()].filter((c) => c.kind === 'month' && D.dateOfDay(c.from).y === today.y).sort((a, b) => a.from - b.from);
    const nMonths = purpose === 'reflect' ? 4 : purpose === 'plan' ? 2 : 1;
    if (months.length && purpose !== 'decide') parts.push(`## Earlier this year\n${months.slice(-nMonths).map((m) => `- ${clip(m.text, purpose === 'reflect' ? 260 : 160)}`).join('\n')}`);
    if (S.lately?.text) parts.push(`## ${S.lately.text.startsWith('Lately') ? 'Lately' : 'This week'}\n${S.lately.text}`);
    const facts = Object.values(S.semantic).filter((f) => !f.key.startsWith('person:') || (ctx?.present || []).some((p) => f.about.some((a) => norm(a) === norm(p.name || p))))
      .sort((a, b) => b.confidence - a.confidence || b.t - a.t || (a.key < b.key ? -1 : 1)).slice(0, purpose === 'reflect' ? 8 : 4);
    if (facts.length) parts.push(`## Things I know\n${facts.map((f) => `- ${f.fact}`).join('\n')}`);
    // fill the budget by priority (who I am, lately, this year, the years, facts), then show them in reading order
    const prio = (p) => (p.startsWith('## Who') ? 0 : /^## (Lately|This week)/.test(p) ? 1 : p.startsWith('## Earlier') ? 2 : p.startsWith('## My years') ? 3 : 4);
    const keep = new Set(); let used = 0;
    for (const p of [...parts].sort((a, b) => prio(a) - prio(b))) { if (used + p.length + 1 > budget && keep.size) continue; keep.add(p); used += p.length + 1; }
    return parts.filter((p) => keep.has(p)).join('\n');
  }

  // ------------------------------------------------------------------ repetition guard
  function guard(kind, text) {
    const g = S.guard, list = g[kind] || (g[kind] = []);
    const st = g.stats[kind] || (g.stats[kind] = { checked: 0, rejected: 0, maxSim: 0 });
    st.checked++;
    const sh = shingles(text);
    let best = 0, against = null;
    for (const old of list) { const s = jaccard(sh, shingles(old)); if (s > best) { best = s; against = old; } }
    st.maxSim = Math.max(st.maxSim, +best.toFixed(3));
    if (best >= cfg.guard.sim) { st.rejected++; st.last = { t: S.now, sim: +best.toFixed(3), text: clip(text, 160) }; return { ok: false, sim: +best.toFixed(3), against: clip(against, 160) }; }
    list.push(clip(text, 500)); if (list.length > cfg.guard.keep) list.shift();
    return { ok: true, sim: +best.toFixed(3) };
  }

  // ------------------------------------------------------------------ grounding (v2: certain rules + batched LLM adjudication)
  function groundingSources() {
    return {
      people: registryPeople,
      places: registryPlaces,
      relativeOf,
      isCommon: (w) => (lowerWords.get(w) || 0) >= 2,
      personById: (id) => registryPeople().find((x) => x.id === id) || null, // the registry only: his rels book holds invented names too
      ledger: ledgerSum,
      happened: ({ person, fromT, toT }) => {
        const n = norm(person), g = n.split(' ')[0];
        // a dream is never evidence that something happened (origin 'dreamed')
        for (let i = byTime.length - 1; i >= 0; i--) { const e = eps.get(byTime[i]); if (e.t < fromT) break; if (e.t > toT || e.origin === 'dreamed') continue; if (e.kind === 'chat' && e.people.some((p) => norm(p) === n || norm(p).split(' ')[0] === g)) return true; }
        const evs = safe(() => deps.events?.recent?.({ since: fromT, limit: 500 })) || [];
        if (evs.some((ev) => /chat|call|meet/.test(ev.type) && ev.t <= toT && (ev.actors || []).some((a) => norm(a) === n || norm(String(a)).split(' ')[0] === g))) return true;
        if (Object.keys(factsOf(D.lifeDayOf(toT))?.people || {}).some((p) => norm(p) === n)) return true;
        return false;
      },
      peopleMet: (fromT, toT) => { const out = new Set(); for (let i = byTime.length - 1; i >= 0; i--) { const e = eps.get(byTime[i]); if (e.t < fromT) break; if (e.t <= toT && e.kind === 'chat' && e.origin !== 'dreamed') for (const p of e.people) out.add(p); } return [...out]; },
      finished: finishedFact,
      met: (nm, sinceT = -Infinity) => (cueIdx.get(`person:${norm(nm)}`) || []).some((i) => { const e = eps.get(index.ids[i]); return e.kind === 'chat' && e.origin !== 'dreamed' && e.t >= sinceT; }),
      purchases: (fromT, toT) => {
        const eco = hub.get?.('economy'), r = eco && safe(() => eco.purchases?.(fromT, toT));
        if (Array.isArray(r)) return r;
        const mv = mindView();
        return (mv.possessions || []).filter((p) => +p.since >= fromT && +p.since <= toT).map((p) => ({ item: p.id || p.name, t: +p.since }));
      },
      owned: () => (mindView().possessions || []).map((p) => ({ item: `${p.id || ''} ${p.name || ''}`.trim(), sinceT: +p.since, since: Number.isFinite(+p.since) ? D.longDate(D.lifeDayOf(+p.since)) : null })),
      goalProgress: (text) => { for (const n of ['goals', 'economy', 'household']) { const m = hub.get?.(n); const v = m && safe(() => m.goalProgress?.(text)); if (Number.isFinite(v)) return v; } return null; },
      age: ageAt,
      // a possession's repairs (home: its history records every fix and who did it) — claims of a repair are checked here
      repairs: (item) => { const h = hub.get?.('home'); return h ? safe(() => h.repairRecord?.(item)) : null; },
      // deeds people (or he) did for each other: social's action registry judges a claimed one against the record
      deeds: (sentence, c) => { const so = hub.get?.('social'); return so?.judgeClaims ? safe(() => so.judgeClaims(sentence, c)) : null; },
      billPayments: (fromT, toT) => {
        const eco = hub.get?.('economy'); const rows = eco?.ledgerRows ? safe(() => eco.ledgerRows({ since: 0, limit: 100000 })) : null;
        if (!Array.isArray(rows) || !rows.length) return null;
        return { covered: rows[0].t <= fromT, list: rows.filter((r) => r.t >= fromT && r.t <= toT && r.kind === 'pay').map((r) => ({ t: r.t, what: r.what, isBill: !!r.bill || /bill|slip|insurance|utilities|phone|rent/i.test(`${r.cat} ${r.what}`) })) };
      },
      livedSince: () => 1,
      todayRange: (t) => { const d = D.lifeDayOf(t); return [(d - 1) * 24 + 5, Math.max(t, d * 24 + 5)]; },
      weekRange: (t) => { const [s, e] = D.weekRange(D.lifeDayOf(t)); return [(s - 1) * 24 + 5, e * 24 + 5]; },
      monthRange: (t) => { const [s, e] = D.monthRange(D.lifeDayOf(t)); return [(s - 1) * 24 + 5, e * 24 + 5]; },
    };
  }
  function gate() { if (!grounding) grounding = createGrounding(groundingSources(), { name: name() }); return grounding; }
  const gctx = (ctx) => { const t = ctx.t ?? S.now; const own = Object.fromEntries(Object.entries(ctx).filter(([, v]) => v !== undefined)); return { day: D.lifeDayOf(t), present: (lastCtx?.present || []).map((p) => p.name || p), ...own, t }; };
  /** Cached verdicts (by span + kind of context + registry version): the same span is not judged every night. */
  function cachedVerdict(rv) {
    return (c) => {
      if (c.nocache) return null;
      const v = S.groundCache[`${rv}|${c.key}`];
      if (!v) return null;
      S.grounding.cacheHits = (S.grounding.cacheHits || 0) + 1;
      return { ...v, cached: true };
    };
  }
  function cacheVerdicts(rv, verdicts, items, t) {
    for (const it of items) { const v = verdicts.get(it.key); if (v && !it.nocache) S.groundCache[`${rv}|${it.key}`] = { ...v, t: +t.toFixed(3) }; }
    const keys = Object.keys(S.groundCache);
    if (keys.length > cfg.ground.cacheCap) for (const k of keys.sort((a, b) => S.groundCache[a].t - S.groundCache[b].t).slice(0, keys.length - cfg.ground.cacheCap)) delete S.groundCache[k];
  }
  /** One output's verdicts into the observer stats. `recheck`: the same output again after adjudication (not counted twice). */
  function record(res, ctx, { recheck = false } = {}) {
    const t = ctx.t ?? S.now, G = S.grounding;
    const rej = recheck ? res.rejected.filter((r) => r.by === 'llm') : res.rejected;
    if (!recheck) { G.checked++; G.unverified += res.unverified.length; }
    else G.unverifiedByModel = (G.unverifiedByModel || 0) + res.unverified.filter((u) => u.by === 'llm').length;
    if (rej.length) {
      G.rejected += rej.length;
      if (!recheck || !res._hadRule) G.outputsInvented++;
      for (const r of rej) { const c = r.confidence >= 0.999 ? 'certain' : r.confidence >= 0.85 ? 'high' : 'medium'; G.byConfidence[c] = (G.byConfidence[c] || 0) + 1; G.byKind[r.kind] = (G.byKind[r.kind] || 0) + 1; }
    }
    if (res.changes && !recheck) G.rewritten++;
    for (const r of rej) G.recent.push({ t: +t.toFixed(3), purpose: ctx.purpose || 'text', ...pickKeys(r, ['kind', 'field', 'text', 'reason', 'evidence', 'action', 'to', 'verdict', 'by', 'confidence', 'cached']) });
    if (G.recent.length > 80) G.recent.splice(0, G.recent.length - 80);
    if (!recheck) for (const u of res.unverified) G.unverifiedRecent.push({ t: +t.toFixed(3), purpose: ctx.purpose || 'text', ...pickKeys(u, ['kind', 'field', 'text', 'cls', 'verdict', 'confidence', 'reason']) });
    if (G.unverifiedRecent.length > 40) G.unverifiedRecent.splice(0, G.unverifiedRecent.length - 40);
    for (const p of res.proposals) { const pn = p.proposeNewPerson; const old = G.proposals.find((x) => norm(x.name) === norm(pn.name)); if (old) { old.count++; old.lastT = t; } else G.proposals.push({ name: pn.name, count: 1, firstT: t, lastT: t, evidence: clip(pn.evidence || pn.notes || '', 140) }); }
    if (G.proposals.length > 60) G.proposals.splice(0, G.proposals.length - 60);
    if (rej.length || res.proposals.length) {
      emit({ type: 'memoryGrounding', t, perceived: false, causes: [{ cond: 'llmOutput', value: ctx.purpose || 'text' }],
        effects: { rejected: rej.length, by: [...new Set(rej.map((r) => r.by))], proposals: res.proposals.map((p) => p.proposeNewPerson.name) }, text: rej.map((r) => `${r.reason} [${r.by} ${r.confidence}]`).slice(0, 4).join('; ') });
      for (const p of res.proposals) emit({ type: 'memoryProposePerson', t, perceived: false, causes: [{ cond: 'mentioned', value: ctx.purpose || 'text' }], effects: p.proposeNewPerson, text: `proposed person: ${p.proposeNewPerson.name}` });
    }
  }
  /**
   * check(input, ctx): the gate, synchronously: certain rules + cached verdicts. Spans still ambiguous are queued for
   * one batched adjudication call later (ctx.ref: what to revise if the verdicts change the text). Text is never
   * changed on a guess.
   */
  function check(input, ctx = {}, { ref = null, quiet = false } = {}) {
    const c = gctx(ctx), g = gate();
    const rv = g.registryVersion();
    const res = g.check(input, c, cachedVerdict(rv));
    if (!quiet) record(res, c);
    // speech is adjudicated only when it asserts something about a person, money or an event
    // a passing thought in a conversation is checked by the certain rules and the cache only (no adjudication call)
    const worth = c.purpose === 'thought' ? false : c.purpose === 'speech' ? res.candidates.some((x) => ['person', 'money', 'event'].includes(x.kind)) : res.candidates.length > 0;
    if (worth && deps.llm && deps.budget && !quiet) {
      S.groundQueue.push({ t: +c.t.toFixed(3), ctx: pickKeys(c, ['t', 'day', 'purpose', 'window']), input, ref, hadRule: res.rejected.length > 0 });
      if (S.groundQueue.length > cfg.ground.queueCap) S.groundQueue.splice(0, S.groundQueue.length - cfg.ground.queueCap); // old work, not memories: the outputs themselves are stored
    }
    return res;
  }
  /** checkAsync(input, ctx): certain rules, then ONE budgeted LLM call for the ambiguous spans (validated), then apply. */
  async function checkAsync(input, ctx = {}, { recheck = false, hadRule = false } = {}) {
    const c = gctx(ctx), g = gate();
    const rv = g.registryVersion();
    const first = g.check(input, c, cachedVerdict(rv));
    if (!first.candidates.length || !deps.llm || !deps.budget) { if (!recheck) record(first, c); return first; }
    const today = D.dayOf(c.t), used = S.grounding.llmDay?.day === today ? S.grounding.llmDay.n : 0;
    let grant = false;
    if (used < cfg.ground.maxPerDay) { try { grant = await deps.budget.request('memory.ground', cfg.ground.priority, c.t); } catch { grant = false; } }
    if (!(grant === true || grant?.ok || grant?.granted)) { S.grounding.refused = (S.grounding.refused || 0) + 1; if (!recheck) record(first, c); return first; }
    S.grounding.llmDay = { day: today, n: used + 1 };
    const req = g.buildRequest(first.candidates, c, { max: cfg.ground.maxItems });
    let verdicts = new Map();
    try {
      const out = await deps.llm.chat({ tier: 'small', kind: 'memory.ground', messages: req.messages, json: true, maxTokens: cfg.ground.maxTokens, temperature: 0.1 });
      verdicts = g.parseVerdicts(out?.json || safeParse(out?.content), req.items);
      S.grounding.llmCalls = (S.grounding.llmCalls || 0) + 1; S.grounding.llmVerdicts = (S.grounding.llmVerdicts || 0) + verdicts.size;
      S.grounding.llmInvalid = (S.grounding.llmInvalid || 0) + (req.items.length - verdicts.size);
      S.grounding.overridden = (S.grounding.overridden || 0) + [...verdicts.values()].filter((v) => v.override).length; // model verdicts the rules turned into 'unverifiable'
    } catch { S.grounding.llmFailed = (S.grounding.llmFailed || 0) + 1; }
    cacheVerdicts(rv, verdicts, req.items, c.t);
    const cached = cachedVerdict(rv);
    const res = g.check(input, c, (x) => verdicts.get(x.key) || cached(x));
    res._hadRule = hadRule;
    record(res, c, { recheck });
    return res;
  }
  /** Background adjudication of queued outputs (one at a time, budgeted); revisions appended for stored texts. */
  function pumpGround(t) {
    if (groundInflight || !S.groundQueue.length || !deps.llm || !deps.budget) return;
    const item = S.groundQueue.shift();
    groundInflight = checkAsync(item.input, item.ctx, { recheck: true, hadRule: item.hadRule }).then((res) => { if (item.ref) applyGroundRevision(item.ref, res, t); })
      .catch(() => { /* recorded as unverified; the text stays as written */ }).finally(() => { groundInflight = null; });
  }
  function reviseEpisode(id, text, why, t) {
    if (!eps.has(id) || !text || text === latestText(id)) return null;
    const v = { id, v: (retold.get(id)?.length || 0) + 1, t: +t.toFixed(3), op: 'regrounded', text: clip(text, 480), emo: retold.get(id)?.at(-1)?.emo || eps.get(id).emo, why: clip(why, 200) };
    (retold.get(id) || retold.set(id, []).get(id)).push(v);
    append('memory-retold', v); index.extend(id, tokens(v.text));
    return v;
  }
  function applyGroundRevision(ref, res, t) {
    const why = res.rejected.filter((r) => r.by === 'llm').map((r) => r.reason).join('; ');
    if (!why) return;
    for (const r of ref.episodes || []) {
      const rw = res.rewritten;
      const text = r.field === 'journal' ? rw?.journal : r.field === 'insights' ? (typeof rw?.insights?.[r.index] === 'string' ? rw.insights[r.index] : rw?.insights?.[r.index]?.text) : typeof rw === 'string' ? rw : null;
      reviseEpisode(r.id, text, `gate v2: ${why}`, t);
    }
  }

  /**
   * addReflection(j, ctx): the nightly reflection JSON → grounded (certain rules + cached verdicts), then stored. The
   * Mind applies the returned `rewritten` beliefs/goals/people. Ambiguous spans are adjudicated later in one batched
   * call; if the verdicts change a stored journal or insight, a revision is appended (the original kept).
   */
  function addReflection(j, ctx = lastCtx) {
    const t = ctx?.t ?? S.now, lday = D.lifeDayOf(t);
    const ref = { episodes: [] };
    const g = check(j, { t, purpose: 'reflect', window: [(lday - 1) * 24 + 5, t + 0.01] }, { ref });
    const r = g.rewritten || {};
    const stored = { journal: null, insights: [], repetitive: [] };
    if (typeof r.journal === 'string' && r.journal.trim()) {
      const gr = guard('reflection', r.journal);
      if (gr.ok) { stored.journal = add({ id: `J${fnv(`${t}|${r.journal}`)}`, t, kind: 'journal', origin: 'reflected', imp: 5, text: r.journal, place: 'home', src: ['reflect'], flags: g.changes ? ['grounded'] : undefined })?.id || null; if (stored.journal) ref.episodes.push({ field: 'journal', id: stored.journal }); }
      else stored.repetitive.push({ field: 'journal', sim: gr.sim });
    }
    (r.insights || []).forEach((ins, i) => {
      const tx = typeof ins === 'string' ? ins : ins?.text; if (!tx) return;
      const gr = guard('insight', tx);
      if (!gr.ok) { // the same realisation again: it strengthens the old one instead of becoming a copy
        const twin = byTime.slice(-600).reverse().find((id) => eps.get(id).kind === 'insight' && similarity(eps.get(id).text, tx) >= cfg.guard.sim);
        if (twin) reinforce(twin, t, 'repeated insight');
        stored.repetitive.push({ field: 'insight', sim: gr.sim }); return;
      }
      const ep = add({ id: `I${fnv(`${t}|${tx}`)}`, t, kind: 'insight', origin: 'reflected', imp: Math.max(4, Math.min(10, Math.round(+ins?.importance || 6))), text: tx, src: ['reflect'] });
      if (ep) { stored.insights.push(ep.id); ref.episodes.push({ field: 'insights', index: i, id: ep.id }); }
    });
    if (typeof r.day_summary === 'string' && r.day_summary.trim()) setDayText(lday, r.day_summary, 'reflection');
    for (const c of g.completions || []) recordCompletion(c.title, t, stored.journal);
    if (typeof r.story === 'string' && r.story.trim()) { // kept only as an archived version, never as identity
      const gs = guard('story', r.story);
      if (gs.ok) { append('memory-autobio', { r: 'story', id: `S${fnv(`${t}|${r.story}`)}`, t: +t.toFixed(3), text: clip(r.story, 900), src: 'reflect' }); storyCount++; }
      else stored.repetitive.push({ field: 'story', sim: gs.sim });
    }
    return { rewritten: { ...r, story: undefined }, rejected: g.rejected, unverified: g.unverified, proposals: g.proposals, stored };
  }

  // ------------------------------------------------------------------ chapter revisions (append-only; the latest is used)
  function writeRevision(key, rev) {
    const orig = chapters.get(key); if (!orig) return null;
    const v = (orig.revisions || 0) + 1;
    const r = { r: 'revision', of: key, kind: orig.kind, key: orig.key, v, t: +S.now.toFixed(3), ...rev };
    append('memory-autobio', r);
    applyRevisionRecord(r);
    previews.delete(key);
    return r;
  }
  function applyRevisionRecord(r) {
    const orig = chapters.get(r.of); if (!orig) return;
    chapters.set(r.of, { ...orig, title: r.title ?? orig.title, text: r.text ?? orig.text, src: r.src || orig.src, llm: r.llm ?? orig.llm, revisions: r.v, revisedBy: r.method || null,
      original: orig.original ?? { title: orig.title, text: orig.text, src: orig.src } });
  }

  // ------------------------------------------------------------------ repair: gate v1 false positives (idempotent, append-only)
  /**
   * Gate v1 hedged common nouns ("I think May 2023: Ramen, Savings, and Quiet Moments"), turned "Hana Florist" into
   * "Hana" and merged "Omar Takahashi's mother" into Omar. Its own records (grounding.recent) say exactly what it
   * changed, so the edits are reverted where they can be reverted exactly (count-checked), re-checked with gate v2,
   * and appended as revisions; where they can't, an extractive interim revision is appended and the chapter is
   * re-queued for the normal budgeted writer. Nothing is deleted: v1's records and stats go to the archive.
   */
  function repairGateV1() {
    if (S.repairs.gateV1) return S.repairs.gateV1;
    const recs = (S.grounding.recent || []).filter((r) => !r.by); // v1 records carry no 'by'
    const rep = { t: +S.now.toFixed(3), chapters: { restored: [], requeued: [] }, episodes: [], rels: [], retracted: 0, v1: pickKeys(S.grounding, ['checked', 'rejected', 'rewritten']) };
    if (!recs.length) { S.repairs.gateV1 = { ...rep, note: 'no gate v1 records' }; return S.repairs.gateV1; }
    const unhedge = (text, span) => {
      let done = false;
      const out = sentences(text).map((sen) => { if (!done && /^I think /.test(sen) && sen.includes(span)) { done = true; const x = sen.slice(8); return x.charAt(0).toUpperCase() + x.slice(1); } return sen; }).join(' ');
      return done ? out : null;
    };
    const revert = (text, rs) => { // → restored text or null when an edit can't be undone exactly
      let out = text;
      const byFix = new Map();
      for (const r of rs.filter((x) => x.action === 'corrected' && x.to)) byFix.set(`${r.to}→${r.text}`, (byFix.get(`${r.to}→${r.text}`) || 0) + 1);
      for (const [k, n] of byFix) {
        const [to, from] = k.split('→');
        const rest = from.startsWith(to) ? from.slice(to.length) : null;
        const rx = new RegExp(`\\b${esc(to)}\\b${rest ? `(?!${esc(rest)})` : ''}`, 'g');
        const hits = (out.match(rx) || []).length;
        if (hits !== n) return null;
        out = out.replace(rx, from);
      }
      for (const r of rs.filter((x) => x.action === 'hedged')) { if (!/^I think /m.test(out) && !out.includes('I think ')) continue; const u = unhedge(out, r.text); if (u !== null) out = u; }
      return out;
    };
    // chapters (v1 checked them at t = to · 24)
    for (const ch of [...chapters.values()].filter((c) => ['month', 'year'].includes(c.kind) && c.src === 'llm')) {
      const rs = recs.filter((r) => r.purpose === 'chapter' && Math.abs(r.t - ch.to * 24) < 0.01);
      if (!rs.length) continue;
      const k = `${ch.kind}:${ch.key}`;
      let title = ch.title, ok = true;
      if (/^I think /.test(title)) { const x = title.slice(8); title = x.charAt(0).toUpperCase() + x.slice(1); }
      const text = revert(ch.text, rs.filter((r) => r.field === 'summary'));
      const tps = (ch.llm?.turning_points || []).map((tp) => { const r2 = rs.filter((r) => r.field === 'turning_points' && tp.includes(r.text)); if (!r2.length) return tp; const u = revert(tp, r2); if (u === null) ok = false; return u ?? tp; });
      if (text === null || !ok) {
        const ex = extractive({ kind: ch.kind, key: ch.key, from: ch.from, to: ch.to });
        writeRevision(k, { title: ex.title, text: ex.text, src: 'extract', method: 'gate v1 damage could not be reverted exactly: extractive until the chapter is rewritten' });
        S.chapters.pending.push({ k: `${k}#rev`, kind: ch.kind, key: ch.key, from: ch.from, to: ch.to, queuedT: +S.now.toFixed(3), deadlineT: +(S.now + cfg.chapters.backfillWaitH).toFixed(3), tries: 0, revisionOf: k });
        rep.chapters.requeued.push(k);
        continue;
      }
      const v2 = check({ summary: text, turning_points: tps }, { t: ch.to * 24, day: ch.to, purpose: 'chapter', window: [(ch.from - 1) * 24 + 5, ch.to * 24 + 5] }, { quiet: true });
      writeRevision(k, { title, text: v2.rewritten.summary, src: 'llm', llm: { ...(ch.llm || {}), turning_points: v2.rewritten.turning_points, rejected: v2.rejected.length }, method: `gate v1 edits reverted from its own records (${rs.length}); re-checked by gate v2: ${v2.rejected.length} certain issue(s)` });
      rep.chapters.restored.push(k);
    }
    // journals and insights
    for (const g of groupBy(recs.filter((r) => r.purpose === 'reflect' && ['journal', 'insights'].includes(r.field)), (r) => `${r.t}|${r.field}`)) {
      const r0 = g[0], kind = r0.field === 'journal' ? 'journal' : 'insight';
      const ep = [...eps.values()].find((e) => e.kind === kind && Math.abs(e.t - r0.t) < 0.05 && g.every((r) => !r.to || latestText(e.id).includes(r.to)));
      if (!ep) continue;
      const text = revert(latestText(ep.id), g);
      if (text && reviseEpisode(ep.id, text, `gate v1 false positive reverted (${g.map((r) => r.reason).join('; ')})`, S.now)) rep.episodes.push(ep.id);
    }
    // people[] merges (v1 renamed "X's mother" to X): memory doesn't own rels — report what the rel book shows now
    for (const r of recs.filter((x) => x.field === 'people' && x.action === 'corrected')) {
      const rels = mindView().rels || {};
      const rel = Object.values(rels).find((x) => norm(x.name) === norm(r.to || ''));
      const relWord = (new RegExp(`['’]s\\s+(${REL_RX})\\b`, 'i').exec(r.text) || [])[1];
      const trace = !!(rel && relWord && new RegExp(`\\b(${relWord}|${relWord === 'mother' ? 'mom|mum' : relWord})\\b`, 'i').test(`${rel.how || ''} ${rel.notes || ''}`));
      rep.rels.push({ t: r.t, from: r.text, mergedInto: r.to, key: rel?.key || null, traceNow: !!trace, how: rel?.how || null, notes: rel?.notes || null });
      emit({ type: 'memoryRepair', t: S.now, perceived: false, causes: [{ cond: 'gateV1', value: r.text }], effects: { mergedInto: r.to, key: rel?.key || null, traceNow: !!trace },
        text: `gate v1 merged "${r.text}" into ${r.to}`, line: `[memory] repair: the ${D.longDate(D.lifeDayOf(r.t))} reflection's people entry "${r.text}" was merged into ${r.to}'s record by gate v1; ${trace ? `${r.to}'s record still mentions it (how: "${rel.how}", notes: "${rel.notes}") — for the social module to review` : 'no trace of it remains in the record (later reflections rewrote it); nothing to change'}` });
    }
    // v1's verdicts: archived; the counters restart with only the ones v2 would also make
    append('memory-archive', { r: 'out', what: 'grounding-v1', t: +S.now.toFixed(3), item: { stats: rep.v1, recent: recs, proposals: S.grounding.proposals }, why: 'gate v1 false positives (common nouns, places as people, relatives merged)' });
    archiveLines++;
    const kept = recs.filter((r) => r.kind !== 'person' && r.kind !== 'place'); // v1 person/place verdicts are all superseded (v2 never rewrites those on a guess)
    rep.retracted = recs.length - kept.length;
    const fresh0 = freshGrounding();
    S.grounding = { ...fresh0, checked: S.grounding.checked || 0, rejected: kept.length, outputsInvented: new Set(kept.map((r) => `${r.t}|${r.purpose}`)).size, rewritten: new Set(kept.map((r) => `${r.t}|${r.purpose}`)).size,
      recent: kept.map((r) => ({ ...r, by: 'rule', confidence: 1, verdict: 'invented' })), v1: { ...rep.v1, retracted: rep.retracted, archivedAt: rep.t } };
    S.repairs.gateV1 = rep;
    emit({ type: 'memoryRepair', t: S.now, perceived: false, causes: [{ cond: 'gateV1' }], effects: { restored: rep.chapters.restored.length, requeued: rep.chapters.requeued.length, episodes: rep.episodes.length, retracted: rep.retracted },
      text: 'gate v1 repair', line: `[memory] repair: gate v1 false positives — ${rep.chapters.restored.length} chapters restored as revisions, ${rep.chapters.requeued.length} re-queued, ${rep.episodes.length} journals revised, ${rep.retracted} verdicts retracted (originals kept)` });
    return rep;
  }

  // ------------------------------------------------------------------ nightly consolidation
  function consolidate(ctx) {
    const t = ctx.t, night = D.lifeDayOf(t);
    if (S.consolidation.lastNight >= night) return null;
    const since = S.consolidation.lastT ?? t - 24;
    let strengthened = 0, faded = 0;
    for (const [id, d] of hot) {
      const ep = eps.get(id);
      if (ep.t >= since && ep.t <= t) {
        const important = ep.imp >= 5 || Math.abs(ep.emo.v) >= 0.4 || ep.emo.a >= 0.55;
        d.S = +(d.S * (important ? cfg.decay.sleepBump : cfg.decay.sleepMinor)).toFixed(2);
        if (important) strengthened++;
      } else if (t - ep.t > cfg.fadeAgeH && R(t - d.la, d.S) < cfg.fadeR) faded++;
    }
    // close every day that ended (including days without a night's sleep)
    const closed = [];
    for (let d = Math.max(1, S.chapters.lastDayClosed + 1); d <= night - 1 + (ctx.closeToday ? 1 : 0); d++) {
      closed.push(closeDay(d, { t })); closeWeekIfDone(d); closeMonthYearIfDone(d, t);
    }
    // the day that is ending tonight
    if (!days.has(night) && (ctx.activity?.kind === 'sleep' || ctx.closeToday !== false)) { closeDay(night, { t }); closeWeekIfDone(night); closeMonthYearIfDone(night, t); }
    deriveFacts(t);
    // turning points close a life chapter
    for (let i = byTime.length - 1; i >= 0; i--) { const e = eps.get(byTime[i]); if (e.t < since) break; if (e.kind === 'event' && e.imp >= 8 && e.t <= t) closeLifeChapter(t, e); }
    const coreChanged = updateCore(t);
    const latelyChanged = updateLately(t);
    // a dream he remembers (only on a night he sleeps through consolidation)
    const dr = ctx.activity?.kind === 'sleep' || ctx.activity?.state === 'sleeping' ? safe(() => dream(t, night, since)) : null;
    const archived = maybeEvict(true);
    const rec = { night, t: +t.toFixed(3), strengthened, faded, archived, facts: Object.keys(S.semantic).length, core: coreChanged, lately: latelyChanged, hot: hot.size, dream: dr?.id || null };
    S.consolidation.lastNight = night; S.consolidation.lastT = t; S.consolidation.count = (S.consolidation.count || 0) + 1;
    S.consolidation.nights.push(rec); if (S.consolidation.nights.length > 40) S.consolidation.nights.shift();
    emit({ type: 'memoryConsolidation', t, perceived: false, causes: [{ cond: 'sleep', value: night }], effects: rec, text: `consolidated night ${night}: +${strengthened} strengthened, ${archived} archived` });
    return rec;
  }

  // ------------------------------------------------------------------ dreams (inside consolidation; deterministic, no LLM)
  /**
   * dream(t, night, since): on some nights he remembers a dream. Chance rises with how emotional the day was (seeded per
   * night). It is composed of the day's two strongest episodes and one older episode that shares their strongest cue
   * (found by retrieval, read-only). Stored as an episode with origin 'dreamed' (kind 'dream'), which the grounding gate
   * never counts as something that happened. Only registry people and real places appear in it. → { id, … } | null
   */
  function dream(t, night, since) {
    const C = cfg.dream;
    const lastN = (S.dreams.nights || []).at(-1);
    if (lastN && lastN[0] === night) return null;
    const dayEps = [];
    for (let i = byTime.length - 1; i >= 0; i--) {
      const e = eps.get(byTime[i]);
      if (e.t < since) break;
      if (e.t > t || e.origin === 'dreamed' || ['plan', 'dream', 'day'].includes(e.kind)) continue;
      dayEps.push(e);
    }
    const strength = (e) => e.imp / 10 + Math.abs(e.emo?.v ?? 0) + 0.5 * (e.emo?.a ?? 0.3);
    // what a dream is made of: the day's most charged moments, those with someone in them or somewhere other than home first
    const pull = (e) => strength(e) + (e.people.some((p) => norm(p) !== norm(name())) ? 0.3 : 0) + (e.place && e.place !== 'home' ? 0.15 : 0);
    const ranked = dayEps.sort((a, b) => pull(b) - pull(a) || (a.id < b.id ? -1 : 1));
    const two = ranked.slice(0, 2);
    const emo = two.length ? two.reduce((x, e) => x + strength(e), 0) / two.length : 0;
    const p = Math.max(C.minP, Math.min(C.maxP, C.baseP + C.emoGain * (emo - C.emoRef)));
    const remembered = two.length >= 2 && draw(p, 'memory', 'dream', night);
    S.dreams.nights.push([night, remembered ? 1 : 0, +p.toFixed(3)]); if (S.dreams.nights.length > C.nights) S.dreams.nights.shift();
    if (!remembered) return null;
    // the strongest cue the two share with the rest of his life (people, places, things — never the weather or the hour)
    const strong = (e) => e.cues.filter((c) => !WEAK.has(cueCat(c)) && cueCat(c) !== 'first' && c !== 'place:home');
    const cand = [...new Set([...strong(two[0]), ...strong(two[1])])].sort((a, b) => cueWeight(b) - cueWeight(a) || (a < b ? -1 : 1));
    const shared = cand.filter((c) => two[0].cues.includes(c) && two[1].cues.includes(c));
    const cue = shared[0] || cand[0] || null;
    const dayIds = new Set(dayEps.map((e) => e.id));
    const older = cue ? retrieve({ cues: [cue, ...cand.filter((c) => c !== cue).slice(0, 2)], k: 4, purpose: 'dream', deep: true, reinforce: false, t, exclude: [...dayIds] })
      .map((v) => eps.get(v.id)).filter((e) => e && e.t < since - C.olderMinAgeH && e.origin !== 'dreamed' && !['plan', 'dream', 'day'].includes(e.kind))[0] || null : null;
    const parts = [two[0], two[1], older].filter(Boolean);
    // only people in the registry and places that stand in the town (or home) can appear
    const reg = registryPeople(), regBy = new Map(reg.map((x) => [norm(x.name), x.name]));
    const plc = new Map(registryPlaces().map((x) => [norm(x.name), x.name]));
    const personOf = (nm) => regBy.get(norm(nm)) || null;
    const placeOf = (nm) => (!nm ? null : norm(nm) === 'home' ? 'home' : plc.get(norm(nm)) || null);
    const people = [...new Set(parts.flatMap((e) => e.people.map(personOf)).filter((x) => x && norm(x) !== norm(name())))].slice(0, 3);
    const places = [...new Set(parts.map((e) => placeOf(e.place)).filter(Boolean))].sort((a, b) => (a === 'home') - (b === 'home')).slice(0, 3);
    const v = +(parts.reduce((x, e) => x + (e.emo?.v ?? 0), 0) / parts.length * 0.8).toFixed(2);
    const tone = v <= -0.2 ? 'uneasy' : v >= 0.2 ? 'warm' : 'strange';
    const at = (pl) => (pl === 'home' ? 'at home' : `at ${pl}`);
    const who = people.map((x) => (/^(Mr|Mrs|Ms|Dr)\./.test(x) ? x : String(x).split(' ')[0]));
    const andList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
    const variants = [
      () => `I dreamed I was ${places[0] ? at(places[0]) : 'somewhere I half knew'}${who[0] ? ` with ${who[0]}` : ''}${places[1] ? `, and then it was ${places[1] === 'home' ? 'home' : places[1]}` : ''}${who[1] ? `, and ${who[1]} was there too` : ''}. It felt ${tone}, the way dreams do.`,
      () => `A ${tone} dream: ${who.length ? andList(who) : 'nobody I could name'}${places.length ? `, ${andList(places.map(at))}` : ''}, all mixed up together. It made no sense, and I still half remember it.`,
      () => `Last night I dreamed of ${who[0] || (places[0] ? (places[0] === 'home' ? 'home' : places[0]) : 'something I couldn\'t hold on to')}${who[0] && places[0] ? ` ${at(places[0])}` : ''}. ${older ? 'Old days and this week, all in one.' : 'Bits of the day, out of order.'} A ${tone} one.`,
      () => `${who[0] ? `${who[0]} was in my dream` : 'I had a dream'}${places[0] && places[0] !== 'home' ? `, somewhere like ${places[0]}` : ''}${who[1] ? `, and ${who[1]} kept walking past` : ''}. I woke up before it made sense.`,
      () => `Dreamed I was late for something${places[0] && places[0] !== 'home' ? ` at ${places[0]}` : ''}${who[0] ? `, and ${who[0]} was waiting` : ''}. ${tone === 'warm' ? 'Not a bad feeling, oddly.' : 'It stayed with me a while.'}`,
    ];
    const text = pick(variants, 'memory', 'dreamText', night)();
    const id = `Dr${night}`;
    const ep = ingest({ id, t, kind: 'dream', origin: 'dreamed', imp: C.imp, people, place: null, text, src: parts.map((e) => `episode:${e.id}`), emo: { v, a: 0.4 } });
    if (!ep) return null;
    const until = +(Math.floor(t / 24) * 24 + C.residueUntilH + (((t % 24) + 24) % 24 >= C.residueUntilH ? 24 : 0)).toFixed(3);
    const rec = { night, t: +t.toFixed(3), id, text, people, places, parts: parts.map((e) => e.id), cue, p: +p.toFixed(3), emo: { v, a: 0.4 }, until };
    const evCauses = parts.flatMap((e) => (e.src || []).filter((x) => /^event:/.test(x)).map((x) => x.slice(6))).slice(0, 4);
    rec.eventId = emit({ type: 'memoryDream', t, actors: [name()], perceived: true, causes: [...evCauses, ...parts.map((e) => ({ cond: 'episode', value: e.id })), ...(cue ? [{ cond: 'cue', value: cue }] : []), { cond: 'dreamChance', value: rec.p }],
      effects: { memory: id, affect: rec.emo, people, places, parts: rec.parts, until }, text: `Dreamed: ${clip(text, 160)}`, line: `[memory] ${name()} dreams: ${clip(text, 160)}` });
    S.dreams.list.push(rec); if (S.dreams.list.length > C.keep) S.dreams.list.shift();
    return rec;
  }
  /** The dream still with him this morning (until midday), or null. */
  function dreamResidue(t = S.now) { const d = S.dreams?.list?.at(-1); return d && t >= d.t && t < d.until ? d : null; }

  // ------------------------------------------------------------------ backfill / migration
  /**
   * backfill({ log | logPath, state | statePath, archive | archivePath, t }) — import his whole past, idempotently.
   * Episodes get stable ids from their source (log line numbers; the server's memKey for saved memories).
   */
  function backfill(o = {}) {
    const t0 = performance.now();
    const state = o.state || (o.statePath && fs.existsSync(o.statePath) ? JSON.parse(fs.readFileSync(o.statePath, 'utf8')) : null);
    const mind = state?.mind || (state?.identity ? state : null) || mindView();
    const body = state?.body || null;
    const nm = mind?.identity?.name || name();
    const nowT = Number.isFinite(o.t) ? o.t : Number.isFinite(body?.gameTime) ? body.gameTime : Number.isFinite(mind?.lastT) ? mind.lastT : S.now;
    S.now = Math.max(S.now || 0, nowT);
    S.born = mind?.born ?? S.born ?? 0;
    const logText = o.log ?? (o.logPath && fs.existsSync(o.logPath) ? fs.readFileSync(o.logPath, 'utf8') : null);
    const before = eps.size;
    let parsed = null;
    if (logText) parsed = parseLog(logText, { name: nm, epoch: body?.hosted?.epoch || o.epoch || null, born: mind?.born ?? 0 });
    const fromLog = parsed?.episodes || [];
    // where he works (most frequent place of the shifts), first work day
    if (parsed) {
      const wp = {}; let first = null;
      for (const [d, r] of parsed.days) if (r.earned > 0) { const pl = Object.keys(r.places).find((p) => /^[A-Z]/.test(p) && !/^(A|An|The) /.test(p)); if (pl) wp[pl] = (wp[pl] || 0) + 1; if (first == null || d < first) first = d; }
      const place = Object.entries(wp).sort((a, b) => b[1] - a[1])[0]?.[0] || town.resident?.work?.name || null;
      S.work = { place: town.resident?.work?.name || place, sinceDay: first ?? 1 };
      S.places = [...new Set([...(S.places || []), ...parsed.places])].filter((p) => /^[A-Z]/.test(p) && !/^(A|An|The) /.test(p));
      extract = null; grounding = null;
    }
    const mems = importMems(mind?.mem || [], { rels: mind?.rels || {}, town, fromLog, source: 'state' });
    const arch = [];
    const archText = o.archive ?? (o.archivePath && fs.existsSync(o.archivePath) ? fs.readFileSync(o.archivePath, 'utf8') : null);
    if (archText) for (const l of String(archText).split('\n')) { const j = safeParse(l); if (j?.kind === 'memory' && j.item) arch.push(j.item); }
    const fromArch = importMems(arch, { rels: mind?.rels || {}, town, fromLog, source: 'archive' });
    // ingest in time order (deterministic)
    const all = [...fromLog, ...fromArch.filter((e) => e.kind !== 'day'), ...mems.filter((e) => e.kind !== 'day')].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1));
    const stateIds = new Set(mems.filter((e) => e.kind !== 'day').map((e) => e.id));
    for (const e of all) ingest(e, { toHot: false, bump: e.imp >= 6 ? cfg.decay.backfillBump : 1 });
    for (const e of [...fromArch, ...mems].filter((x) => x.kind === 'day')) { const d = D.lifeDayOf(e.t); if (!days.has(d)) setDayText(d, e.text, 'reflection'); }
    // day facts → day records for every finished day
    const nowDay = D.lifeDayOf(S.now);
    if (parsed) for (const [d, r] of parsed.days) if (d < nowDay && !days.has(d)) S.live[d] = { earned: r.earned, spent: r.spent, rent: r.rent, shifts: r.shifts, pays: r.pays, places: r.places, people: r.people, visits: r.visits, firsts: r.firsts };
    else if (parsed && d === nowDay && !S.live[d]) S.live[d] = { earned: r.earned, spent: r.spent, rent: r.rent, shifts: r.shifts, pays: r.pays, places: r.places, people: r.people, visits: r.visits, firsts: r.firsts };
    const lastDay = parsed ? Math.max(...parsed.days.keys()) : nowDay - 1;
    for (let d = Math.max(1, S.chapters.lastDayClosed + 1); d < Math.min(nowDay, lastDay + 1); d++) {
      if (!days.has(d) && (S.live[d] || S.dayText[d])) closeDay(d, { t: d * 24 + 5 });
      closeWeekIfDone(d);
      closeMonthYearIfDone(d, S.now, cfg.chapters.backfillWaitH);
    }
    // old "story so far" versions: archived (distinct texts), never used as identity again
    for (const s of parsed?.stories || []) if (!autobioIds.has(s.id)) { append('memory-autobio', { r: 'story', ...s }); autobioIds.add(s.id); storyCount++; }
    // completions he wrote about, in order: the first is a fact, the rest are contradictions the gate will catch
    const finRx = /(?<![-‑\w])(?:finished(?: reading)?|finally (?:finished|closed|turned the last page of)|turned the last page of|closed the last page of)\s+(?:the last page of\s+)?(?:(?:Murakami|Haruki Murakami)['’]s\s+)?["“]?([A-Z][\w'’]*(?:\s+[A-Z][\w'’]*){0,3})["”]?/;
    for (const id of byTime) { const e = eps.get(id); if (e.kind !== 'journal') continue; const m = finRx.exec(e.text); if (m && !/^(Murakami|Haruki Murakami|Haruki)$/i.test(m[1].trim())) recordCompletion(m[1], e.t, e.id); } // an author is not a title
    // life chapters at turning points
    for (const id of byTime) { const e = eps.get(id); if (e.kind === 'event' && e.imp >= 8 && !chapters.has(`life:${S.lifeOpen ? D.dateOfDay(S.lifeOpen.from).ymd : '2023-04-03'}..${D.dateOfDay(D.lifeDayOf(e.t)).ymd}`)) {
      // the scooter line is logged late (day 1337) but says it was bought on Day 238: honour the date it states
      closeLifeChapter(S.now, e.aboutDay ? { ...e, t: (e.aboutDay - 1) * 24 + 12 } : e);
    } }
    deriveFacts(S.now);
    // working set: his saved memories and the most accessible recent past, up to the cap
    if (!S.backfill.done) {
      const cand = byTime.map((id) => [priority(id, S.now) + (stateIds.has(id) ? 0.3 : 0), id]).sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
      for (const [, id] of cand.slice(0, cfg.hotCap)) if (!hot.has(id)) hot.set(id, cold.get(id) || initDyn(eps.get(id), eps.get(id).imp >= 6 ? cfg.decay.backfillBump : 1));
      for (const id of stateIds) if (!hot.has(id)) { hot.set(id, initDyn(eps.get(id))); archiveOut(id, S.now, 'migration: beyond the working set'); }
    }
    S.consolidation.lastNight = Math.max(S.consolidation.lastNight || 0, nowDay - 1);
    updateCore(S.now); updateLately(S.now);
    const added = eps.size - before;
    S.backfill = { done: true, lines: parsed?.lines ?? S.backfill.lines ?? 0, parsed: parsed?.parsed ?? 0, added, episodes: eps.size, days: days.size, stories: storyCount, ms: Math.round(performance.now() - t0), at: +S.now.toFixed(3) };
    return { ...S.backfill };
  }

  // ------------------------------------------------------------------ module interface
  function load(saved, ctx) {
    S = saved ? migrate(saved) : fresh();
    for (const e of readJsonl('memory-episodes')) if (e?.id && !eps.has(e.id)) indexEp(e);
    for (const v of readJsonl('memory-retold')) if (v?.id && eps.has(v.id)) { (retold.get(v.id) || retold.set(v.id, []).get(v.id)).push(v); index.extend(v.id, tokens(v.text)); }
    for (const a of readJsonl('memory-archive')) {
      archiveLines++;
      if (a.what !== 'episode' || !eps.has(a.id)) continue;
      if (a.r === 'out') cold.set(a.id, a.dyn || initDyn(eps.get(a.id))); else if (a.r === 'in') cold.delete(a.id);
    }
    for (const c of readJsonl('memory-autobio')) {
      if (c.r === 'chapter') { if (c.kind === 'day') days.set(c.day, c); else chapters.set(`${c.kind}:${c.key}`, c); autobioIds.add(`${c.kind}:${c.key}`); }
      else if (c.r === 'story') { autobioIds.add(c.id); storyCount++; }
      else if (c.r === 'revision') applyRevisionRecord(c);
    }
    for (const [id, d] of Object.entries(S.hot || {})) if (eps.has(id)) { hot.set(id, { S: d[0], la: d[1], n: d[2] }); cold.delete(id); }
    if (ctx?.t != null) S.now = Math.max(S.now || 0, ctx.t);
    if (!S.backfill.done) {
      const bf = deps.config?.backfill || ctx?.backfill;
      if (bf) backfill(bf);
      else { // seed from the saved mind alone (no log available)
        const mv = mindView(); S.born = mv.born ?? 0;
        for (const e of importMems(mv.mem || [], { rels: mv.rels || {}, town })) { if (e.kind === 'day') setDayText(D.lifeDayOf(e.t), e.text, 'reflection'); else ingest(e); }
        S.backfill = { done: true, lines: 0, added: eps.size, seededFrom: 'mind' };
        updateCore(S.now);
      }
    }
    // the gate v1 repair (idempotent: runs once, appends revisions, deletes nothing)
    try { repairGateV1(); } catch (e) { S.repairs.gateV1Error = String(e?.message || e).slice(0, 200); }
  }
  function serialize() {
    const h = {};
    for (const [id, d] of hot) h[id] = [d.S, +d.la.toFixed(3), d.n];
    S.hot = h;
    return S;
  }
  function tick(ctx) {
    lastCtx = ctx; S.now = ctx.t;
    if (ctx.t - S.recall.lastEval >= cfg.recall.evalEveryH) { S.recall.lastEval = ctx.t; cueRecall(ctx); }
    const night = D.lifeDayOf(ctx.t), h = ((ctx.t % 24) + 24) % 24;
    const asleep = ctx.activity?.kind === 'sleep' || ctx.activity?.state === 'sleeping';
    if (S.consolidation.lastNight < night && ((asleep && h >= 1 && h < 5) || (h >= 4.5 && h < 5))) consolidate(ctx); // deep sleep, after the bedtime reflection
    else if (night - S.consolidation.lastNight >= 2 && S.consolidation.lastNight > 0) consolidate({ ...ctx, closeToday: false }); // he never slept: still close the days
    if (Math.floor(ctx.t) !== Math.floor(ctx.t - (ctx.dt || 0.033))) { pumpChapters(ctx.t); pumpGround(ctx.t); }
  }
  function perception(ctx) {
    const s = S.recall.surfaced;
    const facts = [];
    if (s && ctx.t - s.t < cfg.recall.surfaceH) facts.push(`A memory came back to me just now${s.cues?.length ? ` (${s.cues.join(', ')})` : ''}: ${clip(s.text, 140)} — ${s.when}.`);
    const dr = ctx.activity?.kind === 'sleep' ? null : dreamResidue(ctx.t);
    const cues = [];
    if (dr) { const about = dr.people[0] || dr.places[0]; facts.push(about ? `A dream about ${about === 'home' ? 'home' : about} lingers from last night.` : 'Last night\'s dream still hangs about me.'); cues.push('dream'); }
    return { facts, cues };
  }
  function promptCard(ctx, purpose) {
    const s = S.recall.surfaced, out = [];
    if (s && ctx.t - s.t < cfg.recall.surfaceH * 1.5) out.push(`Just now ${s.cues?.length ? `${s.cues.slice(0, 2).join(' and ')} brought back` : 'I remembered'} ${s.when}: ${clip(s.text, 160)}`);
    if (purpose === 'plan') {
      const day = D.lifeDayOf(ctx.t), md = D.dateOfDay(day).md;
      const ann = (mdIdx.get(md) || []).map((id) => eps.get(id)).filter((e) => e.day < day - 300 && e.imp >= 7).sort((a, b) => b.imp - a.imp)[0];
      if (ann) out.push(`On this date in ${D.dateOfDay(ann.day).y}: ${clip(ann.gist, 120)}`);
      if (day - 1 > 300 && D.dateOfDay(day).md === D.dateOfDay(1).md) out.push(`Today it's ${D.duration(1, day)} since I came to Everland.`);
    }
    if (purpose === 'plan' || purpose === 'decide') { const dr = dreamResidue(ctx.t); if (dr) out.push(`(Only a dream, not something that happened:) ${clip(dr.text, 120)}`); }
    return clip(out.join(' '), 400);
  }
  function options(ctx) {
    const kind = ctx.activity?.kind, h = ((ctx.t % 24) + 24) % 24, day = D.lifeDayOf(ctx.t);
    const atHome = kind === 'home' || ctx.activity?.placeId === 'home';
    if (!atHome || h < 7 || h >= 23 || S.reminisceDay === day) return [];
    if (eps.size < 20 || !byTime.length || ctx.t - eps.get(byTime[0]).t < 24 * 30) return [];
    return [{ id: 'reminisce', kind: 'reminisce', label: 'Sit quietly at home and think back over the old days', minutes: 30, place: 'home' }];
  }
  function begin(option, ctx) { if (option?.id !== 'reminisce') return null; S.reminisceDay = D.lifeDayOf(ctx.t); return { minutes: 30 }; }
  function end(option, ctx) {
    if (option?.id !== 'reminisce') return;
    const scene = [...sceneCues(ctx)];
    const got = retrieve({ cues: scene, k: 3, purpose: 'reminisce', mood: moodOf(ctx), deep: true, t: ctx.t, since: 0 })
      .filter((m) => ctx.t - m.t > 24 * 14);
    if (got.length) emit({ type: 'memoryReminisce', t: ctx.t, actors: [name()], place: 'home', perceived: true, causes: [{ cond: 'option', value: 'reminisce' }], effects: { memories: got.map((m) => m.id) },
      text: `Thought back over the old days: ${got.map((m) => clip(m.text, 70)).join(' / ')}`, line: `[memory] ${name()} sits and thinks back: ${got.map((m) => m.when).join('; ')}` });
  }
  function observe() {
    const t = S.now, hotIds = [...hot.keys()];
    const strengths = hotIds.map((id) => R(t - hot.get(id).la, hot.get(id).S));
    const hist = [0, 0, 0, 0, 0]; for (const r of strengths) hist[Math.min(4, Math.floor(r * 5))]++;
    const fading = hotIds.map((id) => [id, R(t - hot.get(id).la, hot.get(id).S)]).filter(([, r]) => r < 0.35).sort((a, b) => a[1] - b[1]).slice(0, 15).map(([id, r]) => ({ ...view(id, t), strength: +r.toFixed(3) }));
    const curves = hotIds.slice(-5).map((id) => { const d = hot.get(id); return { id, S: d.S, R: [24, 24 * 7, 24 * 30, 24 * 365].map((h) => +R(t - d.la + h, d.S).toFixed(3)) }; });
    const diffs = [...retold.entries()].slice(-20).map(([id, v]) => ({ id, original: eps.get(id).text, retold: v.at(-1).text, versions: v.length, op: v.at(-1).op }));
    const ch = [...chapters.values()].filter((c) => c.kind !== 'week').map((c) => ({ kind: c.kind, key: c.key, title: c.title, src: c.src, text: clip(c.text, 300) }));
    return {
      config: cfg, now: t, date: D.dateOfDay(D.dayOf(t)).ymd,
      counts: { episodes: eps.size, hot: hot.size, archived: eps.size - hot.size, archiveRecords: archiveLines, semantic: Object.keys(S.semantic).length, days: days.size, weeks: [...chapters.values()].filter((c) => c.kind === 'week').length, months: [...chapters.values()].filter((c) => c.kind === 'month').length, years: [...chapters.values()].filter((c) => c.kind === 'year').length, life: [...chapters.values()].filter((c) => c.kind === 'life').length, retold: S.retold, deepRecalls: S.deep, stories: storyCount },
      byOrigin: countBy([...eps.values()], (e) => e.origin), byKind: countBy([...eps.values()], (e) => e.kind),
      strengthHistogram: hist, fading, decayCurves: curves,
      recalls: S.recall.log.slice(-30), recallsPerDay: S.recall.perDay,
      consolidation: S.consolidation.nights.slice(-20),
      reconsolidation: diffs,
      chapters: ch, pendingChapters: S.chapters.pending, chapterStats: { written: S.chapters.written, llm: S.chapters.llm, fallback: S.chapters.fallback },
      core: { text: coreText(t), revisions: S.core.rev, candidates: S.core.cand }, lately: S.lately,
      semantic: Object.values(S.semantic).sort((a, b) => b.confidence - a.confidence).slice(0, 60),
      grounding: { ...S.grounding, recent: S.grounding.recent.slice(-50), inventedShare: S.grounding.checked ? +(S.grounding.outputsInvented / S.grounding.checked).toFixed(4) : 0, queue: S.groundQueue.length, cacheSize: Object.keys(S.groundCache).length, repairs: S.repairs },
      repetition: S.guard.stats, backfill: S.backfill, stats: S.stats,
      dreams: { list: S.dreams.list.slice(-30), nights: S.dreams.nights.slice(-120), rate: S.dreams.nights.length ? +(S.dreams.nights.filter((n) => n[1]).length / S.dreams.nights.length).toFixed(3) : null, residue: dreamResidue(t) },
    };
  }

  const mod = {
    name: 'memory', load, serialize, tick, onEvent, perception, promptCard, options, begin, end, observe,
    // public API
    add, retrieve, recent, between, search, memoriesCard, cueRecall, consolidate, selfContext, closePeriod, check, checkAsync, addReflection, guard, backfill, repairGateV1,
    sceneCues: (ctx) => [...sceneCues(ctx)], dreamResidue, dreams: () => S.dreams.list.slice(),
    /** The memory of the moment (involuntary recall, within its surface window): { id, text, cues(episode cue keys), t } | null. */
    surfaced: (t = S.now) => { const s = S.recall.surfaced; return s && t - s.t < cfg.recall.surfaceH ? { id: s.id, t: s.t, text: s.text, cues: eps.get(s.id)?.cues || [] } : null; },
    /** What he knows from his own record (permanent): places arrived at, place/person cue keys. For the curiosity map. */
    known: () => ({ places: [...(S.places || [])], cues: [...cueIdx.keys()].filter((c) => c.startsWith('place:') || c.startsWith('person:')) }),
    facts: (about) => Object.values(S.semantic).filter((f) => !about || f.about.some((a) => norm(a) === norm(about))),
    coreSelf: () => coreText(S.now), lately: () => S.lately?.text || '', chapter: (kind, key) => (kind === 'day' ? days.get(D.dayOfYmd(key)) : chapters.get(`${kind}:${key}`)) || null,
    episode: (id) => (eps.has(id) ? { ...eps.get(id), retold: retold.get(id) || [], dyn: dynOf(id), archived: !hot.has(id) } : null),
    get size() { return { episodes: eps.size, hot: hot.size, archived: eps.size - hot.size, archiveRecords: archiveLines }; },
    _debug: { eps, hot, cold, days, chapters, state: () => S, cueIdx, groundingSources: () => groundingSources() },
  };
  S = fresh();
  return mod;
}

// ------------------------------------------------------------------ helpers
const WEAK = new Set(['weather', 'season', 'tod']);
const REL_RX = 'mother|mom|mum|father|dad|sister|brother|wife|husband|son|daughter|boss|friend|landlord|landlady|grandmother|grandfather|aunt|uncle|cousin|partner|niece|nephew|children|family|parents';
function freshGrounding() { return { checked: 0, outputsInvented: 0, rejected: 0, rewritten: 0, unverified: 0, byConfidence: {}, byKind: {}, recent: [], unverifiedRecent: [], proposals: [], cacheHits: 0, llmCalls: 0, llmVerdicts: 0, llmInvalid: 0, llmFailed: 0, refused: 0 }; }
function groupBy(xs, f) { const m = new Map(); for (const x of xs) { const k = f(x); (m.get(k) || m.set(k, []).get(k)).push(x); } return [...m.values()]; }
function esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const BODY_TYPES = new Set(['activityStart', 'activityEnd', 'arrived', 'paid', 'earned', 'rode', 'boarded', 'alighted', 'chatStart', 'chatEnd', 'read', 'rent', 'visit', 'say', 'moved', 'tick']);
const EVENT_IMP = { illness: 7, injury: 8, ambulance: 9, hospital: 9, accident: 8, festival: 6, news: 4, letter: 6, call: 5, purchase: 6, priceChange: 3, jobChange: 9, move: 9, birthday: 7, holiday: 5, typhoon: 7 };
function compactFacts(f) {
  const o = { earned: f.earned || 0, spent: f.spent || 0, rent: f.rent || 0, shifts: f.shifts || 0 };
  const pays = (f.pays || []).filter(([, at]) => !/^tram/.test(at)); if (pays.length) o.pays = pays;
  for (const k of ['people', 'places']) if (Object.keys(f[k] || {}).length) o[k] = f[k];
  for (const k of ['visits', 'firsts']) if ((f[k] || []).length) o[k] = f[k];
  return o;
}
function safe(f) { try { return f(); } catch { return null; } }
function safeParse(s) { try { return typeof s === 'string' && s.trim() ? JSON.parse(s) : null; } catch { return null; } }
function countBy(xs, f) { const o = {}; for (const x of xs) { const k = f(x); o[k] = (o[k] || 0) + 1; } return o; }
function pickKeys(o, ks) { const r = {}; for (const k of ks) if (o[k] != null) r[k] = o[k]; return r; }
function titleCase(s) { return String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase()); }
function mergeCfg(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) if (k in base) out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof base[k] === 'object' ? mergeCfg(base[k], v) : v;
  return out;
}
