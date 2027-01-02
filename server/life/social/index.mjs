// social/index.mjs: createSocial(deps) — the people of his world (contract: server/life/CONTRACT.md).
//
//   registry   every person, canonical (town.json npcs, family and off-island people, the people canonised from his
//              memories); name collisions among strangers resolved; people.create({ …, cause }) for new ones
//   lives      inner circle (light persistent minds with life threads) and middle ring (caused life changes)
//   ties       closeness from shared hours, decay, feelings both ways (Hall 2018; Roberts & Dunbar 2015)
//   contact    NPC-initiated talk, phone and LINE; his calls, messages and home visits as options
//   commitments  promises extracted from conversations, honoured or broken by the other side for causes, kept → joint
//   news       real events carried by people;  cards: npcCard for NPC speech, promptCard/perception for him
// Everything is keyed seeded chance over real causes. No Math.random, no wall clock.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clamp, r2, dayOf, hourOf, tOfDay, clip, dist, capArray, relKey, normName, firstOf } from './util.mjs';
import { computeRenames, createRegistry } from './registry.mjs';
import { INNER, ENTITIES, REL_ALIASES } from './canon.mjs';
import { historyFromLog } from './history.mjs';
import { seedInner, seedMiddle, dailyLives, whereabouts, THREADS, seedSchedule, LIVES } from './lives.mjs';
import { seedTie, addHours, shiftFeeling, dailyTie, seedNN, dailyNN, trustOf, TIES } from './ties.mjs';
import { extractActions, meetRecord, runAction, actionFromPlan, ACTIONS, unattended, commitmentClosed, contactHappened, hisDeed, promisedCalls, tickActions, judgeClaims, observeActions, actionsState } from './actions.mjs';
import { extractCommitments, tickCommitments, dueList, heAt, applyLLMPlans, llmCommitmentMessages, PLANS_SCHEMA, COMMIT, finish, whenText, makeCommitment } from './commitments.mjs';
import { travelH, SLOTS } from './slots.mjs';
import { ACCEPT_RX, REFUSE_RX } from './lexicon.mjs';
import { wantsToTalk, dailyContacts, tickPhone, resolveRing, endActiveCall, placeCall, sendMessage, scheduleCall, per, CONTACT } from './contact.mjs';
import { noteEvent, spreadNews, newsFor, markTold, NEWS } from './news.mjs';
import { firstPerson, npcCard, promptCard, perceptionOf, npcLifeMessages, validateNpcLife, fallbackNote, dayFacts, NPC_LIFE_SCHEMA } from './cards.mjs';

export const CONFIG = {
  schema: 1,
  dailyHour: 6,               // the people's day is advanced at 06:00 game time (before the morning shifts)
  nightHour: 23.4,            // their-day notes
  llmPerNight: 2,
  promoteAt: 13,              // closeness at which someone joins the inner circle (≈ "friend")
  innerMax: 10,
  catchUpDays: 30,
  noticedKeepH: 2,
  overrideStepH: 0.05,
  lives: LIVES, ties: TIES, commitments: COMMIT, contact: CONTACT, news: NEWS,
};

const HISTORY_FILE = fileURLToPath(new URL('./data/history.json', import.meta.url));
const ME = 'takeshi';

export function createSocial(deps = {}) {
  const { rng, events, store, calendar: cal, town = {}, hub, budget, llm, mindView, climate } = deps;
  const cfg = { ...CONFIG, ...(deps.config?.social || {}) };
  let st = null, reg = null, ctxNow = null, seq = 0;
  const processed = new Set(); const processedQ = [];
  const overrides = new Map(); let overridesAt = -1;

  const S = {
    rng, cal, town, events, hub,
    places: town.places || [],
    placeById: new Map((town.places || []).map((p) => [p.id, p])),
    get st() { return st; }, get reg() { return reg; },
    runAction: (c, jev, now) => runAction(S, c, jev, now),
    planAction: (p, chat, ctx) => { try { return actionFromPlan(S, p, chat, ctx); } catch { return null; } },
    meetRecord: (c, pid, now) => { try { return meetRecord(S, c, pid, now); } catch { return null; } },
    unattended: (c, now) => { try { return unattended(S, c, now); } catch { return false; } },
    onCommitmentClosed: (c, status, reason, now, causes) => { try { commitmentClosed(S, c, status, reason, now, causes); } catch { /* the record must never break a commitment */ } },
    contactHappened: (pc, ev, now) => { try { contactHappened(S, pc, ev, now); } catch { /* idem */ } },
    ctx: () => ctxNow,
    identity: () => mind()?.identity || null,
    // his real trip minutes between two points (the body's planner, his walking pace now) when the host provides them
    travel: typeof deps.travel === 'function' ? (a, b) => deps.travel(a, b) : null,
    wallet: () => { const w = mind()?.wallet; return Number.isFinite(w) ? w : Infinity; },
    now: () => ctxNow?.t ?? st?.lastT ?? 0,
    emit(ev) {
      if (S.silent) return null;
      const e = { ...ev }; if (e.line === undefined) delete e.line;
      const id = events?.emit ? events.emit(e) : `s${dayOf(e.t)}-${++seq}`;
      if (st && id) noteEvent(S, { ...e, id });
      return id;
    },
    archive(kind, obj) { try { store?.append?.('social-archive', { kind, ...obj }); } catch { /* the archive must never break the life */ } },
    self: () => ({ job: { shift: town.resident?.work?.shift || [7, 16], daysOff: town.resident?.work?.daysOff || [0, 3], place: town.resident?.work?.name || 'Ramen Hoshi' } }),
    workPos: () => { const w = town.resident?.work; return w ? { x: w.x, z: w.z } : { x: -66.7, z: 3.9 }; },
    scheduleOf(pid) { return (S._sch ||= new Map()).get(pid) || (S._sch.set(pid, seedSchedule(S, pid)), S._sch.get(pid)); },
    jointFor(pid, t) { const j = st.joint.find((x) => x.who.includes(pid) && t >= x.from && t < x.until); return j ? { place: j.where.placeId || j.where.name, pos: j.where.pos, label: j.label, home: j.where.home } : null; },
    healthOf: (pid) => st.inner[pid]?.health || st.middle[pid]?.health || null,
    nn: (a, b) => st.nn[[a, b].sort().join('|')] || null,
    tie(pid) { return st.ties[pid] ||= seedTie(S, pid, { kin: reg.get(pid)?.kind === 'family' }); },
    flags: (pid) => (st.flags[pid] ||= {}),
    takeshiWorked: (day) => st.takeshi.workedDays.includes(day),
    sharesShifts(pid, day) {
      const sch = st.inner[pid]?.schedule; if (!sch?.place || sch.place !== 'eat:Ramen Hoshi') return false;
      return !sch.daysOff.includes(day % 7) && !S.self().job.daysOff.includes(day % 7);
    },
    economy() {
      try { const e = hub?.get?.('economy'); const s = e?.shopStats?.('Ramen Hoshi') || e?.observe?.()?.shops?.['Ramen Hoshi']; return s && Number.isFinite(s.revenueTrend) ? s : null; } catch { return null; }
    },
    factorySites: () => [...new Set((town.npcs || []).filter((n) => n.occupation?.work === 'factory' && n.work?.name).map((n) => n.work.name))],
    weatherAt(t) { try { const s = climate?.at?.(t); return s?.typhoon && s.typhoon.warning !== 'none' ? 'storm' : s?.label || (Math.abs(t - S.now()) < 1 ? ctxNow?.weather : null); } catch { return null; } },
    scooterSince() { const m = mind(); const s = (m?.possessions || []).find((p) => p.id === 'scooter'); return s?.since ?? null; },
    hisFeeling(pid) { const r = relFor(pid); return r ? r.feeling : null; },
    relDelta(pid, delta, why, ev) { st.relDeltas.push({ person: pid, relKey: relKeyFor(pid), delta: r2(delta), why, ev, t: r2(S.now()) }); capArray(st.relDeltas, 40); },
    remember(pid, ep) {
      const box = st.inner[pid]?.memory || (st.middle[pid] ||= seedMiddle(S, pid)).memory || (st.middle[pid].memory = { episodes: [] });
      box.episodes.push({ t: r2(ep.t), kind: ep.kind, what: clip(ep.what, 110), feel: ep.feel, ev: ep.ev || null });
      capArray(box.episodes, 12);
      if (st.inner[pid]) st.inner[pid].salience = (st.inner[pid].salience || 0) + (ep.kind === 'chat' ? 0.3 : 1);
    },
    noticed(text, t) { st.noticed.push({ t: r2(t), text }); capArray(st.noticed, 8); },
    sendMessage: (from, to, text, intent, t, causes) => sendMessage(S, from, to, text, intent, t, causes),
    notifyCancel(c, pid, reason, ev, now) {
      const p = reg.get(pid);
      const text = reason.startsWith('sick') ? `Sorry Takeshi, I'm sick — can't do ${c.label} ${c.when.phrase || ''}. Another time?` : reason === 'on shift then' ? `Ah, I'm on shift then — can't make ${c.label}. Sorry!` : reason === 'rain' ? `It's going to rain — tomorrow instead?` : `Sorry, can't make ${c.label} after all.`;
      if (p.contact?.line || p.contact?.phone) sendMessage(S, pid, ME, text.replace(/\s+/g, ' '), 'cancel', now, [ev]);
      c.npc[pid].told = true;
    },
    betterOffer(pid, t0, tie) {
      const pl = (st.npcPlans || []).find((x) => x.who.includes(pid) && Math.abs(x.t - t0) < 1.5);
      if (!pl) return null;
      const other = pl.who.find((w) => w !== pid);
      return (S.nn(pid, other)?.c || 0) > (tie?.closeness || 0) ? { with: other, ev: pl.ev } : null;
    },
    threadFact(pid, mine = false) { const th = st.inner[pid]?.threads?.find((x) => THREADS[x.id].stages[x.stage]?.urgent) || st.inner[pid]?.threads?.[0]; if (!th) return null; const f = THREADS[th.id].stages[th.stage].fact; return mine ? capFirst(firstPerson(S, pid, f)) + '.' : f; },
    threadPrivacy(eid) { const n = st.news.knows[eid]; const th = n && Object.values(THREADS).find((d) => n.fact && Object.values(d.stages).some((s) => s.fact === n.fact)); return th?.privacy ?? 0; },
    tellAll(pid, now, via) {
      const told = [];
      for (const th of st.inner[pid]?.threads || []) {
        const def = THREADS[th.id];
        if (th.told === th.stage) continue;
        if ((S.tie(pid).closeness || 0) < (def.privacy || 0) && !reg.get(pid).kind.match(/family/)) continue;
        th.told = th.stage; told.push(def.stages[th.stage].fact); if (th.ev) markTold(S, th.ev, pid, now);
      }
      for (const n of newsFor(S, pid, { t: now, limit: 2 })) { markTold(S, n.eventId, pid, now); told.push(n.fact); }
      return told;
    },
    newsFor: (pid, ctx) => newsFor(S, pid, ctx),
    due: (ctx, h) => dueList(S, ctx, h),
    heAt: (ctx, c) => heAt(S, ctx, c.where, c.id),
    hisView(c) { const p = Object.keys(c.npc).find((q) => c.npc[q].told || c.npc[q].present === false); return p && c.npc[p].told ? `${reg.first(p)}: ${c.npc[p].reason}` : 'nobody came'; },
    personLeaves(pid, t, ev) {
      const p = reg.get(pid); if (!p) return;
      reg.patch(pid, { kind: 'offisland', away: true, leftAt: r2(t), formerWorkplace: p.workplace, workplace: { name: 'a ramen shop in Osaka', offisland: true }, home: { city: 'Osaka', offisland: true, formerHome: p.home } });
      for (const c of st.commitments.open.filter((x) => x.who.includes(pid))) finish(S, c, 'cancelled', `${reg.first(pid)} moved away`, t, [ev]);
      S.emit({ type: 'personLeft', t, actors: [pid], causes: [ev], perceived: 'partial', effects: { person: pid, to: 'Osaka', newsworthy: true }, text: `${p.name} left town for Osaka`, line: `[people] ${p.name} has left town for Osaka` });
    },
    onThreadStage(pid, th, sd, ev, t) {
      th.told = th.told === th.stage ? th.told : null;
      if (pid === 'p:keiko moriyama' && sd.urgent) scheduleCall(S, pid, t + 0.3 + rng.u('social', 'urgentCall', ev) * 1.5, 'family news', sd.fact, [ev], { urgent: true });
      if (pid === 'p:keiko moriyama' && !sd.urgent && th.history.length > 1) { const pp = per(S, pid); pp.urge = r2(pp.urge + 0.5); }
    },
    onSick() {},
  };

  // ------------------------------------------------------------------ mind helpers (read-only)
  function mind() { try { return mindView?.() || ctxNow?.mind || null; } catch { return null; } }
  function relKeysFor(pid) {
    const rels = mind()?.rels || {};
    return Object.keys(rels).filter((k) => (REL_ALIASES[k] || k) === pid || reg.resolveRel(k, rels[k]).id === pid);
  }
  function relKeyFor(pid) { return relKeysFor(pid)[0] || (reg.get(pid)?.npc != null ? `n${reg.get(pid).npc}` : relKey(reg.get(pid)?.name || pid)); }
  function relFor(pid) { const rels = mind()?.rels || {}; const k = relKeysFor(pid); return k.length ? rels[k[0]] : null; }

  // ------------------------------------------------------------------ seeding
  function loadHistory() {
    if (deps.config?.history) return deps.config.history;
    try { if (deps.config?.logPath && fs.existsSync(deps.config.logPath)) return historyFromLog(fs.readFileSync(deps.config.logPath, 'utf8')); } catch { /* fall through */ }
    try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { return { persons: {}, recent: [], mentions: {}, endT: 0 }; }
  }

  function seed(ctx) {
    const m = mind() || {}, rels = m.rels || {};
    const t0 = r2(Number.isFinite(m.lastT) ? m.lastT : ctx?.t ?? 0);
    S.t0 = t0;
    const hist = loadHistory();
    const protectedIds = new Set(Object.keys(rels).filter((k) => /^n\d+$/.test(k)).map((k) => +k.slice(1)));
    const renames = computeRenames(town, { protectedIds, metNames: new Set(Object.keys(hist.persons || {})) });
    st = {
      schema: cfg.schema, seededAt: t0, lastT: t0, lastDay: dayOf(t0) - (hourOf(t0) >= cfg.dailyHour ? 0 : 1), lastNight: dayOf(t0) - (hourOf(t0) >= cfg.nightHour ? 0 : 1),
      renames, registry: { created: [], patches: {}, rings: {} },
      inner: {}, middle: {}, ties: {}, nn: {}, flags: {}, joint: [], npcPlans: [],
      commitments: { open: [], recent: [], seq: 0, seededPast: 0, stats: { made: 0, kept: 0, missed: 0, cancelled: 0, byReason: {} } },
      phone: { seq: 0, pending: [], ringing: null, active: null, calls: [], messages: [], per: {} },
      news: { knows: {}, told: {} }, chat: null, lastChatEnd: null, lastInitiated: { global: null },
      stats: { npcInitiated: 0, hisInitiated: 0, callsIn: 0, callsOut: 0, msgsIn: 0, msgsOut: 0, chats: 0, byIntent: {} },
      network: [], relDeltas: [], noticed: [], takeshi: { workedDays: [], contagiousUntil: null }, lastChat: null, llm: { asked: 0, ok: 0, fallback: 0 },
      evidence: { relMap: {}, historyEndT: hist.endT ?? null, mentions: Object.fromEntries(Object.entries(hist.mentions || {}).map(([k, v]) => [k, v.count])) },
    };
    buildRegistry();
    // inner circle
    for (const pid of INNER) if (reg.has(pid)) st.inner[pid] = seedInner(S, pid, t0);
    // middle ring: everyone in his rels book or named in his log, and the canonised minor people
    const middleIds = new Set();
    for (const [k, r] of Object.entries(rels)) {
      const res = reg.resolveRel(k, r);
      st.evidence.relMap[k] = res.id ? { id: res.id, name: reg.displayName(res.id), confidence: res.confidence } : { entity: res.entity?.kind, name: res.entity?.name };
      if (res.id && !st.inner[res.id]) middleIds.add(res.id);
    }
    for (const name of Object.keys(hist.persons || {})) { const id = personOfLoggedName(name); if (id && !st.inner[id]) middleIds.add(id); }
    for (const p of reg.all()) if (p.kind !== 'townsperson' && !st.inner[p.id]) middleIds.add(p.id);
    for (const id of middleIds) st.middle[id] = seedMiddle(S, id);
    // ties: from his rels (several keys may be one person: the warmest recent entry wins) and his log
    const byPerson = {};
    for (const [k, r] of Object.entries(rels)) { const id = reg.resolveRel(k, r).id; if (!id) continue; const b = byPerson[id]; if (!b || (r.lastTalk ?? r.met ?? 0) > (b.lastTalk ?? b.met ?? 0)) byPerson[id] = r; }
    const histBy = {};
    for (const [name, h] of Object.entries(hist.persons || {})) { const id = personOfLoggedName(name); if (id) histBy[id] = h; }
    for (const id of new Set([...Object.keys(byPerson), ...Object.keys(histBy), ...Object.keys(st.inner)])) {
      const tok = reg.get(id)?.kind === 'canonised' && reg.get(id)?.name ? firstOf(reg.get(id).name) : null;
      st.ties[id] = seedTie(S, id, { rel: byPerson[id] || null, hist: histBy[id] || null, kin: reg.get(id)?.kind === 'family', coworker: ['n6', 'n35', 'n67', 'p:mr. sato'].includes(id), mentions: tok ? hist.mentions?.[tok]?.count || 0 : 0 });
    }
    if (st.ties['p:mr. sato']) { st.ties['p:mr. sato'].closeness = 6; st.ties['p:mr. sato'].lastContact = t0; }
    st.nn = seedNN(S);
    // what they remember of him (from the log)
    for (const [id, h] of Object.entries(histBy)) {
      const box = st.inner[id]?.memory || (st.middle[id] ||= seedMiddle(S, id)).memory || (st.middle[id].memory = { episodes: [] });
      if (st.inner[id]) for (const ex of (h.last || []).slice(-2)) box.episodes.push({ t: ex.t, kind: 'chat', what: `he said "${clip(ex.lines.find((l) => l.me)?.text, 60)}"`, feel: 0.2, ev: null, seeded: true });
      const lastEx = h.last?.[h.last.length - 1];
      if (st.inner[id] && lastEx) { box.lastHeSaid = lastEx.lines.find((l) => l.me)?.text || null; box.lastISaid = lastEx.lines.find((l) => !l.me)?.text || null; }
      box.summary = `we've talked ${h.chats} time${h.chats > 1 ? 's' : ''}${h.proposals ? `; he suggested doing something together ${h.proposals} times and I said yes ${h.accepts} times, though most of it never happened` : ''}`;
    }
    const kp = per(S, 'p:keiko moriyama'); kp.urge = 0.35;
    // commitments still open at migration: re-read his last week of conversations with the same extractor
    S.silent = true;
    for (const ex of hist.recent || []) {
      const pid = personOfLoggedName(ex.with); if (!pid) continue;
      for (const c of st.commitments.open.slice()) if (c.when.t + c.when.window < ex.t) { st.commitments.open = st.commitments.open.filter((x) => x !== c); st.commitments.seededPast++; }
      extractCommitments(S, { with: pid, lines: ex.lines, t: ex.t, ev: null }, { t: ex.t });
    }
    for (const c of st.commitments.open.slice()) if (c.when.t + c.when.window < t0) { st.commitments.open = st.commitments.open.filter((x) => x !== c); st.commitments.seededPast++; }
    for (const c of st.commitments.open) { c.origin = null; c.seeded = { from: 'log.txt', quote: c.quote }; }
    st.commitments.stats.made = 0;
    S.silent = false;
    for (const c of st.commitments.open) {
      c.origin = S.emit({ type: 'commitment', t: t0, actors: c.who, causes: [{ cond: 'seededFromLog', madeAt: c.madeAt, quote: c.quote[0] }], effects: { id: c.id, status: 'open', change: 'seeded', what: c.what, when: c.when, where: { name: c.where.name, home: c.where.home } }, perceived: false, text: `open plan carried over: ${c.label} with ${c.who.filter((w) => w !== ME).map((w) => reg.displayName(w)).join(', ')} (${whenText(c)}, ${c.where.name})` });
    }
    S.emit({
      type: 'socialSeeded', t: t0, actors: [], causes: [{ cond: 'migration' }], perceived: false,
      effects: { people: reg.all().length, inner: Object.keys(st.inner), middle: Object.keys(st.middle).length, canonised: reg.all().filter((p) => p.kind === 'canonised').map((p) => p.id), renames: renames.length, openCommitments: st.commitments.open.map((c) => c.id) },
      text: `the people of Everland: ${reg.all().length} persons (${Object.keys(st.inner).length} inner circle), ${renames.length} strangers renamed to end name collisions`,
      line: `[people] the town's people are canonical now: ${reg.all().length} persons, ${Object.keys(st.inner).length} in his inner circle, ${st.commitments.open.length} open plan(s) carried over`,
    });
  }

  function personOfLoggedName(name) {
    if (!name) return null;
    const ren = st.renames.find((r) => r.to === name); if (ren) return null;
    const exact = reg.all().filter((p) => p.name === name || p.origName === name);
    const kept = exact.filter((p) => !p.origName);
    if (kept.length >= 1) return kept[0].id;
    return reg.find(name, { prefer: INNER });
  }

  function buildRegistry() {
    reg = createRegistry({ town, rng, renames: st.renames, created: st.registry.created, patches: st.registry.patches, rings: st.registry.rings,
      onCreate: (p) => { S.emit({ type: 'personCreated', t: S.now(), actors: [p.id], causes: [{ cond: 'created', cause: p.created.cause }], perceived: false, effects: { person: p.id, name: p.name }, text: `${p.name || p.displayName} enters the registry: ${p.created.cause}` }); st.middle[p.id] ||= seedMiddle(S, p.id); } });
  }

  function migrate(saved) {
    const s = JSON.parse(JSON.stringify(saved));
    if (!s.schema) s.schema = 1;
    s.stats ||= {}; for (const k of ['npcInitiated', 'hisInitiated', 'callsIn', 'callsOut', 'msgsIn', 'msgsOut', 'chats']) s.stats[k] ||= 0; s.stats.byIntent ||= {};
    s.npcPlans ||= []; s.flags ||= {}; s.noticed ||= []; s.relDeltas ||= []; s.joint ||= []; s.network ||= [];
    s.takeshi ||= { workedDays: [], contagiousUntil: null }; s.llm ||= { asked: 0, ok: 0, fallback: 0 };
    // schema 1 → 2 of the action record (actions.mjs): proposals, pending work, his intents, deeds; old records kept
    return s;
  }

  // ------------------------------------------------------------------ daily and nightly
  function runDay(day) {
    const catchUp = day < dayOf(S.now());
    const keepNow = ctxNow;
    if (catchUp) ctxNow = { ...(ctxNow || {}), t: tOfDay(day, cfg.dailyHour) };
    dailyLives(S, day);
    for (const tie of Object.values(st.ties)) dailyTie(S, tie, day);
    dailyNN(S, day);
    npcPlansFor(day);
    dailyContacts(S, day);
    spreadNews(S, day);
    typhoonNews(day);
    promote(day);
    st.takeshi.workedDays = st.takeshi.workedDays.filter((d) => d > day - 10);
    if (day % 7 === 0) snapshotNetwork(day);
    ctxNow = keepNow;
  }

  function npcPlansFor(day) {
    st.npcPlans = st.npcPlans.filter((p) => p.t > tOfDay(day, 0) - 24);
    for (const [pair, r] of Object.entries(st.nn)) {
      if (r.c < 9) continue;
      const [a, b] = pair.split('|'); const pa = reg.get(a), pb = reg.get(b);
      if (!pa || !pb || pa.away || pb.away || !st.inner[a] || !st.inner[b]) continue;
      const E = (pa.personality.E + pb.personality.E) / 2;
      if (!rng.draw(0.05 * E * (r.c / 12), 'social', 'npcPlan', pair, day)) continue;
      const t = tOfDay(day, 19 + rng.u('social', 'npcPlanH', pair, day) * 2);
      const ev = S.emit({ type: 'npcPlan', t: S.now(), actors: [a, b], causes: [{ cond: 'closeness', value: r.c }], perceived: false, effects: { at: r2(t) }, text: `${pa.name} and ${pb.name} plan to go out tonight` });
      st.npcPlans.push({ who: [a, b], t: r2(t), ev });
      r.c = r2(Math.min(30, r.c + 0.3));
    }
  }

  function typhoonNews(day) {
    try {
      const s = climate?.at?.(S.now()); const ty = s?.typhoon;
      if (!ty || !['forecast', 'approaching'].includes(ty.phase)) return;
      if (Object.values(st.news.knows).some((n) => n.type === 'typhoonForecast' && n.fact.includes(String(ty.name || ty.id)))) return;
      if ((events?.recent?.({ type: 'typhoonForecast', limit: 20 }) || []).some((e) => e.effects?.typhoon === ty.id)) return;
      const ev = S.emit({ type: 'typhoonForecast', t: S.now(), actors: [], causes: [{ cond: 'jmaForecast', typhoon: ty.id, etaH: ty.etaH }], perceived: true, effects: { typhoon: ty.id, etaH: ty.etaH, newsworthy: true }, text: `Typhoon ${ty.name || `No. ${ty.no}`} is forecast to come near in about ${Math.max(1, Math.round(ty.etaH / 24))} day(s)` });
      noteEvent(S, events?.get?.(ev) || { id: ev, type: 'typhoonForecast', t: S.now(), text: `Typhoon ${ty.name || ty.no} forecast`, effects: { newsworthy: true } });
    } catch { /* climate optional */ }
  }

  function promote(day) {
    const inner = Object.keys(st.inner);
    if (inner.length >= cfg.innerMax) return;
    for (const [pid, tie] of Object.entries(st.ties)) {
      if (st.inner[pid] || tie.closeness < cfg.promoteAt) continue;
      const p = reg.get(pid); if (!p || p.away || p.kind === 'family') continue;
      st.inner[pid] = seedInner(S, pid, S.now());
      st.inner[pid].memory = st.middle[pid]?.memory || st.inner[pid].memory;
      reg.setRing(pid, 'inner');
      S.emit({ type: 'circleChange', t: S.now(), actors: [pid], causes: [{ cond: 'closeness', value: tie.closeness }], perceived: false, effects: { person: pid, ring: 'inner' }, text: `${p.name} is now one of Takeshi's people`, line: `[people] ${p.name} has become a friend (closeness ${tie.closeness})` });
      if (Object.keys(st.inner).length >= cfg.innerMax) break;
    }
  }

  function snapshotNetwork(day) {
    const ids = [ME, ...Object.keys(st.inner)];
    const edges = [];
    for (const pid of Object.keys(st.inner)) { const t = st.ties[pid]; if (t && t.closeness >= 1) edges.push([ME, pid, t.closeness]); }
    for (const [pair, r] of Object.entries(st.nn)) { const [a, b] = pair.split('|'); if (ids.includes(a) && ids.includes(b)) edges.push([a, b, r.c]); }
    st.network.push({ day, edges }); const gone = capArray(st.network, 30); if (gone.length) S.archive('network', { snapshots: gone });
  }

  function nightly(day) {
    const cands = Object.entries(st.inner).filter(([pid]) => !reg.get(pid)?.away).sort((a, b) => (b[1].salience || 0) - (a[1].salience || 0) || a[0].localeCompare(b[0])).slice(0, cfg.llmPerNight);
    for (const [pid, inner] of cands) {
      if (!(inner.salience > 0)) continue;
      const facts = dayFacts(S, pid, day);
      const apply = (res, src) => {
        inner.diary.push({ day, text: res.note, src }); capArray(inner.diary, 6);
        inner.mood.v = r2(clamp(inner.mood.v + res.moodShift, -1, 1));
        if (res.takeshiShift && st.ties[pid]) shiftFeeling(S, st.ties[pid], res.takeshiShift, 'thinking over the day', S.now());
        if (res.tell) st.flags[pid] = { ...(st.flags[pid] || {}), tell: res.tell };
        S.emit({ type: 'npcDay', t: S.now(), actors: [pid], causes: facts.map((f) => f.id).slice(0, 6), perceived: false, effects: { person: pid, source: src, mood: res.mood }, text: `${reg.displayName(pid)}'s day: ${res.note}` });
      };
      let asked = false;
      try { asked = !!(budget?.request && llm?.chat && budget.request('npcLife', 0.25, S.now())); } catch { asked = false; }
      if (!asked) { st.llm.fallback++; apply(fallbackNote(S, pid, day, facts), 'fallback'); continue; }
      st.llm.asked++;
      const msgs = npcLifeMessages(S, pid, day, facts);
      Promise.resolve().then(() => llm.chat(msgs, { json: true, maxTokens: 260, temperature: 0.6, kind: 'npcLife' })).then((out) => {
        const res = validateNpcLife(S, out?.content ?? out?.text ?? out, pid, facts);
        if (res) { st.llm.ok++; apply(res, 'llm'); } else { st.llm.fallback++; apply(fallbackNote(S, pid, day, facts), 'fallback'); }
      }).catch(() => { st.llm.fallback++; apply(fallbackNote(S, pid, day, facts), 'fallback'); });
    }
  }

  // ------------------------------------------------------------------ overrides for the body's crowd schedule
  function refreshOverrides(t) {
    if (Math.abs(t - overridesAt) < cfg.overrideStepH) return;
    overridesAt = t; overrides.clear();
    const ids = new Set([...Object.keys(st.inner), ...Object.keys(st.middle)]);
    for (const pid of ids) {
      const p = reg.get(pid); if (p?.npc == null) continue;
      const w = whereabouts(S, pid, t);
      if (w.state === 'away' || w.state === 'absent') overrides.set(p.npc, { hidden: true, reason: w.reason || 'away' });
      else if (w.state === 'sick') overrides.set(p.npc, { slot: { key: `home:${p.npc}`, kind: 'home', name: null, pos: { x: p.home?.x ?? 0, z: p.home?.z ?? 0 }, indoors: true }, reason: 'sick at home' });
      else if (w.state === 'joint') overrides.set(p.npc, { slot: { key: w.home ? `home:${p.npc}` : (w.place?.startsWith?.('eat:') || w.place?.startsWith?.('cafe:') || w.place?.startsWith?.('shop:') ? `name:${S.placeById.get(w.place)?.name}` : w.place), kind: 'chat', name: w.label, pos: w.pos, indoors: true }, reason: 'with Takeshi' });
      else if (w.state === 'free' || w.state === 'home') { const sch = st.inner[pid]?.schedule; if (sch?.daysOff?.includes(dayOf(t) % 7) || p.retired) overrides.set(p.npc, { skipWork: true, reason: p.retired ? 'retired' : 'day off' }); }
      else if (w.state === 'break') overrides.set(p.npc, { onBreak: true, reason: 'break' });
    }
  }

  // ------------------------------------------------------------------ chats (from the body's events)
  function chatEnded(ctx, ev) {
    const c = st.chat; st.chat = null; if (!c) return;
    const now = ctx?.t ?? ev?.t ?? S.now(), pid = c.with;
    st.lastChatEnd = now;
    if (!reg.get(pid)) return;
    const tie = S.tie(pid);
    const h = Math.max(0.05, now - c.t);
    addHours(S, tie, c.atWork ? 'chatWork' : 'chat', h, now, c.ev);
    const lines = c.lines;
    const box = st.inner[pid]?.memory || (st.middle[pid] ||= seedMiddle(S, pid)).memory || (st.middle[pid].memory = { episodes: [] });
    const heSaid = lines.find((l) => l.me)?.text, theySaid = lines.find((l) => !l.me)?.text;
    if (heSaid) box.lastHeSaid = heSaid; if (theySaid) box.lastISaid = theySaid;
    S.remember(pid, { t: now, kind: 'chat', what: c.initiator === 'npc' ? `I went up to him (${c.intent || 'chat'}); ${heSaid ? `he said "${clip(heSaid, 50)}"` : ''}` : `he said "${clip(heSaid || '…', 60)}"`, feel: 0.2, ev: c.ev });
    const small = lines.length >= 3 ? 0.06 : 0.03;
    shiftFeeling(S, tie, small * (tie.closeness < 13 ? 1 : 0.5), 'a pleasant word', now);
    // what was said that carried news or their life
    const text = lines.map((l) => l.text).join(' ').toLowerCase();
    if (c.intent === 'thread' || c.intent === 'news' || c.intent === 'help') { for (const f of S.tellAll(pid, now, 'chat')) void f; }
    else for (const n of newsFor(S, pid, { t: now, limit: 3 })) if (overlap(text, n.fact)) markTold(S, n.eventId, pid, now);
    const f = S.flags(pid);
    if (c.intent === 'complain') delete f.complaint;
    if (c.intent === 'apologise') { delete f.apologise; shiftFeeling(S, tie, 0.1, 'apologised', now); S.relDelta(pid, 0.2, `${reg.first(pid)} apologised`, c.ev); }
    if (c.intent === 'help' && st.inner[pid]) { st.inner[pid].askedHelp = { ...(st.inner[pid].askedHelp || {}), [st.inner[pid].threads.find((x) => THREADS[x.id].stages[x.stage]?.help)?.stage || 'x']: now }; }
    if (c.intent === 'cancel' && c.commitment) { const cm = st.commitments.open.find((x) => x.id === c.commitment); if (cm) { cm.npc[pid].told = true; finish(S, cm, 'cancelled', `${reg.first(pid)}: ${cm.npc[pid].reason} (told him in person)`, now, [cm.npc[pid].ev].filter(Boolean)); } }
    if (c.intent === 'invite') f.lastInvite = now;
    if (c.intent === 'remind' && c.commitment) { const cm = st.commitments.open.find((x) => x.id === c.commitment); if (cm) cm.lastReminded = now; }
    if (c.bonenkai && pid === 'p:mr. sato') {
      const reply = lines.find((l) => l.me);
      const yes = reply && ACCEPT_RX.test(reply.text) && !REFUSE_RX.test(reply.text);
      const yr = cal.day(dayOf(now)).year;
      (S.flags(pid).bonenkai ||= {})[yr] = yes ? 'yes' : 'no';
      if (yes) {
        const staff = ['n6', 'n35', 'n67'].filter((q) => reg.get(q) && !reg.get(q).away);
        const izakaya = S.placeById.get('eat:Izakaya Tsuki');
        const cm = makeCommitment(S, { who: [ME, 'p:mr. sato', ...staff], act: { key: 'bonenkai', label: "the shop's bōnenkai", minutes: 150, outdoor: false }, when: { t: tOfDay(c.bonenkai.day, 19), window: 1, phrase: c.topic, key: 'clock', vague: false }, where: { placeId: izakaya?.id, name: izakaya?.name || 'Izakaya Tsuki', kind: 'eat', pos: izakaya ? { x: izakaya.x, z: izakaya.z } : null, indoors: true, from: 'said' }, now, by: 'p:mr. sato', quote: lines.map((l) => l.text).slice(0, 2), origin: c.ev });
        const sev = S.emit({ type: 'shopChange', t: now, actors: ['p:mr. sato'], causes: [cm.origin || cm.ev].filter(Boolean), place: 'eat:Ramen Hoshi', effects: { place: 'eat:Ramen Hoshi', day: c.bonenkai.day, closesAt: 18.5, reason: 'bōnenkai', newsworthy: true }, perceived: true, text: `Ramen Hoshi will close at 18:30 on the night of the staff bōnenkai` });
        (st.shopEvents ||= {})[c.bonenkai.day] = { place: 'eat:Ramen Hoshi', closesAt: 18.5, reason: 'bōnenkai', ev: sev };
        st.lastChat = { with: pid, t: r2(now), initiator: c.initiator, intent: 'invite', made: [cm.id], confirmed: [], proposals: 1 };
        return;
      }
    }
    const res = extractCommitments(S, { with: pid, lines, t: now, ev: c.ev, initiator: c.initiator }, ctx || { t: now });
    // what was said becomes something that happens (actions.mjs: soup brought round, an umbrella lent, a call to check on
    // him, a friend's look at the scooter, Kazuo's van, "my treat", "I'll let Mom know"); the outings above count too
    let acts = []; try { acts = extractActions(S, { with: pid, lines, t: now, ev: c.ev, atWork: c.atWork, made: res.made, confirmed: res.confirmed }, ctx || { t: now }); } catch (e) { acts = []; actionError(e, 'extract'); }
    st.lastChat = { with: pid, t: r2(now), initiator: c.initiator, intent: c.intent || null, made: res.made.map((x) => x.id), confirmed: res.confirmed.map((x) => x.id), proposals: res.proposals, actions: acts.map((a) => `${a.type}: ${a.status}`) };
  }
  /** An error in the action registry never breaks a conversation; it is counted for the observer (actions.errors). */
  function actionError(e, where) { const A = actionsState(S); A.errors = (A.errors || 0) + 1; A.lastError = { where, t: r2(S.now()), msg: String(e?.stack || e?.message || e).slice(0, 300) }; }
  const overlap = (a, b) => { const w = String(b).toLowerCase().match(/[a-z]{5,}/g) || []; return w.filter((x) => a.includes(x)).length >= 2; };

  // ------------------------------------------------------------------ the module
  const module = {
    name: 'social',
    CONFIG: cfg,

    load(saved, ctx) {
      ctxNow = ctx || null;
      if (saved && saved.schema) { st = migrate(saved); S.t0 = st.seededAt; buildRegistry(); }
      else seed(ctx);
      actionsState(S);
      for (const pid of Object.keys(st.inner)) st.inner[pid].memory ||= { episodes: [] };
    },
    serialize() { st.registry = reg.persisted(); return st; },

    tick(ctx) {
      if (!st) return;
      ctxNow = ctx; const t = ctx.t;
      const day = dayOf(t), h = hourOf(t);
      const target = h >= cfg.dailyHour ? day : day - 1;
      if (target > st.lastDay) {
        const from = Math.max(st.lastDay + 1, target - cfg.catchUpDays + 1);
        for (let d = from; d <= target; d++) runDay(d);
        st.lastDay = target;
      }
      const nTarget = h >= cfg.nightHour ? day : day - 1;
      if (nTarget > st.lastNight) { nightly(nTarget); st.lastNight = nTarget; }
      tickPhone(S, ctx);
      tickCommitments(S, ctx);
      try { tickActions(S, ctx); } catch (e) { actionError(e, 'tick'); }   // the action record must never stop the people's day
      if (st.joint.length && st.joint[0].until < t - 1) st.joint = st.joint.filter((j) => j.until >= t - 1);
      st.noticed = st.noticed.filter((n) => t - n.t < cfg.noticedKeepH);
      refreshOverrides(t);
      st.lastT = r2(t);
    },

    onEvent(ev, ctx) {
      if (!st || !ev || typeof ev !== 'object') return;
      if (ev.id) { if (processed.has(ev.id)) return; processed.add(ev.id); processedQ.push(ev.id); if (processedQ.length > 600) processed.delete(processedQ.shift()); }
      if (ctx) ctxNow = ctx;
      const now = ctx?.t ?? ev.t ?? S.now();
      switch (ev.type) {
        case 'chatStart': {
          const pid = reg.canonId(ev.with);
          const pend = st.pendingInit && st.pendingInit.person === pid && now - st.pendingInit.t < 0.5 ? st.pendingInit : null;
          const initiator = ev.initiator || (pend ? 'npc' : ME);
          st.chat = { with: pid, t: r2(now), lines: [], initiator, intent: ev.intent || pend?.intent || null, topic: pend?.topic || null, commitment: pend?.commitment || null, bonenkai: pend?.bonenkai || null, atWork: ctx?.activity?.kind === 'work', ev: ev.id || null };
          st.pendingInit = null;
          st.stats.chats++;
          try { hisDeed(S, 'chat', pid, now, ev.id || null); } catch { /* a promise to tell them is kept in person */ }
          if (initiator === 'npc') { st.stats.npcInitiated++; st.lastInitiated[pid] = now; st.lastInitiated.global = now; st.stats.byIntent[st.chat.intent || 'chat'] = (st.stats.byIntent[st.chat.intent || 'chat'] || 0) + 1; }
          else st.stats.hisInitiated++;
          break;
        }
        case 'said': if (st.chat && ev.text) { st.chat.lines.push({ me: ev.who === 'me', text: String(ev.text) }); capArray(st.chat.lines, 12); } break;
        case 'chatEnd': chatEnded(ctx, ev); break;
        case 'earned': {
          const hrs = Number(ev.hours); if (!(hrs > 0)) break;
          const day = dayOf(now);
          if (!st.takeshi.workedDays.includes(day)) st.takeshi.workedDays.push(day);
          for (const pid of ['n6', 'n35', 'n67', 'p:mr. sato']) {
            const w = whereabouts(S, pid, now); if (!['work', 'break'].includes(w.state) || !st.ties[pid]) continue;
            addHours(S, st.ties[pid], 'work', hrs, now, ev.id);
          }
          break;
        }
        case 'callInSick': case 'hospitalAdmit': case 'discharge': {
          // the people who learn of it (Ramen Hoshi hears of his sick call or that he is in hospital; the closest
          // coworker passes it on) get in touch: a LINE message or a call, with the event as its cause
          if (ev.effects?.src !== 'body') { noteEvent(S, ev); break; }
          const day = dayOf(now), flags = st.takeshi; flags.careNews ||= {};
          // one word per episode: not again within 5 days (a same-day ER visit gets one message, not two)
          if (Object.values(flags.careNews).some((x) => now - x < 24 * 5)) break;
          flags.careNews[`${ev.type}${day}`] = r2(now);
          for (const k of Object.keys(flags.careNews)) if (now - flags.careNews[k] > 24 * 30) delete flags.careNews[k];
          const cand = ['n6', 'n35', 'n67', 'p:mr. sato', ...Object.keys(st.inner)].filter((pid, i, a) => a.indexOf(pid) === i)
            .filter((pid) => reg.get(pid) && !reg.get(pid).away && (st.ties[pid]?.closeness || 0) >= 3)
            .sort((x, y) => (st.ties[y]?.closeness || 0) - (st.ties[x]?.closeness || 0) || (x < y ? -1 : 1));
          const pid = cand[0]; if (!pid) break;
          const p = reg.get(pid);
          const text = ev.type === 'discharge' ? `Heard you're home from the hospital. Take it easy — need anything?` : ev.type === 'hospitalAdmit' ? 'Takeshi, I heard you were taken to hospital. Are you alright?' : `Heard you're off sick. Rest up — we've got the counter covered.`;
          const delay = 1 + rng.u('social', 'careNews', pid, Math.floor(now * 4)) * 4;
          if (p.contact?.line) st.phone.pending.push({ reply: true, from: pid, t: r2(now + delay), text, causes: [ev.id].filter(Boolean) });
          else if (p.contact?.phone) st.phone.pending.push({ from: pid, t: r2(now + delay), intent: 'check on him', topic: text, causes: [ev.id].filter(Boolean) });
          else break;
          st.phone.pending.sort((x, y) => x.t - y.t);
          const tie = S.tie(pid); shiftFeeling(S, tie, 0.05, 'worried about him', now);
          break;
        }
        default: {
          const who = ev.effects?.person ?? (ev.actors || [])[0];
          if ((ev.type === 'sick' || ev.type === 'illness' || ev.type === 'symptoms') && (who === ME || who === 'me' || who === 'Takeshi Moriyama')) {
            st.takeshi.contagiousUntil = r2(ev.effects?.contagiousUntil ?? now + 72);
          }
          noteEvent(S, ev);
        }
      }
    },

    perception(ctx) {
      if (!st) return { facts: [], cues: [] };
      const out = perceptionOf(S, ctx || ctxNow || { t: S.now() });
      for (const m of st.phone.messages) if (m.to === ME && !m.read) m.read = true;
      return out;
    },
    promptCard(ctx, purpose) { return st ? promptCard(S, ctx || { t: S.now() }, purpose) : ''; },

    options(ctx) {
      if (!st) return [];
      const now = ctx.t, out = [], a = ctx.activity || {};
      const awake = a.kind !== 'sleep', h = hourOf(now);
      if (st.phone.ringing) out.push({ id: `answer:${st.phone.ringing.from}`, kind: 'phone', label: `Answer the phone (${reg.first(st.phone.ringing.from)})`, minutes: 10 });
      if (awake && !st.phone.active && h >= 7 && h < 22.5) {
        const promised = new Set(promisedCalls(S, now));   // "I'll call you tonight": his own word (actions.mjs)
        for (const [pid, tie] of Object.entries(st.ties)) {
          const p = reg.get(pid); if (!p || p.kind === 'offisland' && !p.contact?.line) continue;
          const missed = per(S, pid).missed.filter((m) => !m.returned).length;
          if (p.contact?.phone && (tie.closeness >= 3 || tie.kin || missed || promised.has(pid))) out.push({ id: `call:${pid}`, kind: 'call', label: `Call ${reg.displayName(pid)}${missed ? ` (${missed} missed call${missed > 1 ? 's' : ''})` : ''}${promised.has(pid) ? ' (I said I would)' : ''}`, minutes: pid === 'p:keiko moriyama' ? 20 : 8, ...(promised.has(pid) ? { urgency: 1, promised: true } : {}) });
          if (p.contact?.line && (tie.closeness >= 3 || tie.kin)) out.push({ id: `message:${pid}`, kind: 'message', label: `Send ${reg.first(pid)} a LINE message`, minutes: 3 });
        }
      }
      if (awake && h >= 10 && h < 21) {
        for (const [pid, tie] of Object.entries(st.ties)) {
          const p = reg.get(pid); if (!p || p.away || p.kind !== 'townsperson' || !Number.isFinite(p.home?.x)) continue;
          const invited = st.commitments.open.some((c) => c.who.includes(pid) && c.where.home === pid);
          if (tie.closeness < 8 && !invited) continue;
          const w = whereabouts(S, pid, now); if (!['free', 'home'].includes(w.state)) continue;
          out.push({ id: `visit:${pid}`, kind: 'visit', label: `Drop by ${reg.first(pid)}'s place`, minutes: 75, pos: { x: p.home.x, z: p.home.z }, place: `${reg.first(pid)}'s place` });
        }
      }
      // a promise is offered from the moment he has to set out for it (his trip from where he is, at his pace now, plus a
      // quarter hour), and while it lasts (longer if he is already on his way): the Mind goes when it appears
      for (const c of st.commitments.open) {
        let lead = 1.5; try { lead = Math.min(SLOTS.leadCapH, Math.max(1.5, travelH(S, ME, ctx.pos, c.where.pos) + 0.25)); } catch { lead = 1.5; }
        const onWay = a.optionId === `meet:${c.id}`;
        if (now < c.when.t - lead || now > c.when.t + c.when.window + (onWay ? COMMIT.lateGrace : 0)) continue;
        if (c.he.offeredAt == null) c.he.offeredAt = r2(now);
        out.push({ id: `meet:${c.id}`, kind: 'meet', label: `Meet ${c.who.filter((w) => w !== ME).map((w) => reg.first(w)).join(' & ')} for ${c.label} at ${c.where.name} (${whenText(c)})`, minutes: c.minutes, place: c.where.placeId || c.where.name, pos: c.where.pos || undefined, urgency: 1, promised: true, due: c.when.t });
      }
      return out;
    },

    begin(option, ctx) {
      if (!st || !option?.id) return null;
      ctxNow = ctx;
      const [kind, arg] = [option.id.split(':')[0], option.id.slice(option.id.indexOf(':') + 1)];
      if (kind === 'answer') { const ok = resolveRing(S, ctx, true); return ok ? { minutes: Math.round((st.phone.active.until - st.phone.active.t) * 60) } : null; }
      if (kind === 'call') { const m = placeCall(S, reg.canonId(arg), ctx); try { hisDeed(S, 'call', reg.canonId(arg), ctx.t); } catch { /* idem */ } return { minutes: m ?? 1 }; }
      if (kind === 'message') return { minutes: 3 };
      if (kind === 'visit') { st.activeOption = { kind: 'visit', person: reg.canonId(arg), t: r2(ctx.t) }; return { minutes: option.minutes || 75 }; }
      if (kind === 'meet') { const c = st.commitments.open.find((x) => x.id === arg); if (!c) return null; st.activeOption = { kind: 'meet', commitment: c.id, t: r2(ctx.t) }; return { minutes: c.minutes }; }
      return null;
    },

    end(option, ctx) {
      if (!st || !option?.id) return;
      ctxNow = ctx;
      const now = ctx.t, kind = option.id.split(':')[0], arg = option.id.slice(option.id.indexOf(':') + 1), pid = reg.canonId(arg);
      if (kind === 'call' || kind === 'answer') endActiveCall(S, now);
      if (kind === 'message') {
        const text = option.text || 'Hey — how are things?';
        const sent = sendMessage(S, ME, pid, text, option.intent || 'check in', now);
        try { hisDeed(S, 'message', pid, now, sent?.ev || null); } catch { /* idem */ }
        addHours(S, S.tie(pid), 'message', 1, now, null);
        const p = reg.get(pid), w = whereabouts(S, pid, now + 0.5);
        const delay = w.state === 'work' ? 3 + rng.u('social', 'reply', pid, Math.floor(now)) * 4 : 0.3 + rng.u('social', 'reply', pid, Math.floor(now)) * 1.5;
        const fact = S.threadFact(pid);
        if (rng.draw(clamp(0.5 + p.personality.A * 0.4, 0, 0.95), 'social', 'replies', pid, Math.floor(now)))
          st.phone.pending.push({ reply: true, from: pid, t: r2(now + delay), text: fact && (S.tie(pid).closeness >= 5 || p.kind === 'family') ? `All good here, mostly. ${S.threadFact(pid, true)}` : 'All good! Thanks for asking.', causes: [{ cond: 'replyTo', from: ME }] });
        st.phone.pending.sort((x, y) => x.t - y.t);
      }
      if (kind === 'visit' && st.activeOption?.kind === 'visit') {
        const tie = S.tie(pid), hrs = Math.max(0.25, now - st.activeOption.t);
        const invited = st.commitments.open.find((c) => c.who.includes(pid) && c.where.home === pid);
        const ev = S.emit({ type: 'jointActivity', t: now, actors: [ME, pid], causes: [invited?.origin || { cond: 'homeVisit', closeness: tie.closeness }].filter(Boolean), place: `home:${pid}`, effects: { what: 'visit', label: 'a visit', from: st.activeOption.t, until: r2(now), minutes: Math.round(hrs * 60), where: { home: pid } }, perceived: true, text: `Takeshi visited ${reg.displayName(pid)} at home`, line: `· Takeshi Moriyama visits ${reg.displayName(pid)} at home` });
        addHours(S, tie, 'visit', hrs, now, ev);
        shiftFeeling(S, tie, tie.closeness < 8 && !invited ? -0.2 : 0.35, tie.closeness < 8 && !invited ? 'an unannounced visit' : 'he came round', now);
        S.remember(pid, { t: now, kind: 'visit', what: 'he came round to my place', feel: 1, ev });
        st.activeOption = null;
      }
      if (kind === 'meet') st.activeOption = null;
    },

    observe() {
      if (!st) return {};
      const people = reg.all().map((p) => ({ id: p.id, name: p.name || p.displayName, kind: p.kind, ring: st.inner[p.id] ? 'inner' : st.middle[p.id] ? 'middle' : 'crowd', occupation: p.occupation, workplace: p.workplace?.name || null, home: p.home?.district || p.home?.city || null, age: reg.ageAt(p.id, cal.day(dayOf(S.now()))), personality: p.personality, contact: p.contact, created: p.created, away: !!p.away, origName: p.origName, evidence: p.evidence }));
      const ties = Object.fromEntries(Object.entries(st.ties).map(([pid, t]) => [pid, { name: reg.displayName(pid), closeness: t.closeness, label: tieLabelOf(t.closeness), theirFeeling: t.their.feeling, trust: trustOf(t), hours: t.hours, lastContact: t.lastContact, timeline: t.timeline }]));
      const cs = st.commitments, s = cs.stats, resolved = (s.kept || 0) + (s.missed || 0) + (s.cancelled || 0);
      return {
        t: st.lastT, seededAt: st.seededAt, people, inner: st.inner, middle: st.middle, ties, nn: st.nn,
        commitments: { open: cs.open, recent: cs.recent, stats: s, followThrough: resolved ? r2((s.kept || 0) / resolved) : null, seededPast: cs.seededPast },
        phone: st.phone, news: st.news, network: st.network, actions: observeActions(S), actionTypes: Object.keys(ACTIONS),
        contact: { ...st.stats, npcShare: st.stats.chats ? r2(st.stats.npcInitiated / st.stats.chats) : null },
        renames: st.renames, entities: ENTITIES, relMap: st.evidence.relMap, mentions: st.evidence.mentions, llm: st.llm,
      };
    },

    constraints() { return st?.phone?.active ? { onPhone: true, busyUntil: st.phone.active.until } : {}; },
    /** His ties, compact (for the curiosity map: people met only once or twice, how long since he was in touch). */
    tieList() { if (!st) return []; return Object.entries(st.ties).map(([pid, t]) => ({ pid, closeness: r2(t.closeness || 0), lastContact: Number.isFinite(t.lastContact) ? t.lastContact : null, hours: r2(t.hours || 0), kin: !!t.kin })); },

    // ---- public API for the host and other modules (deps.hub.get('social'))
    get people() { return reg; },
    wantsToTalk(ctx) { if (!st) return null; const w = wantsToTalk(S, ctx); if (w) st.pendingInit = { ...w, t: r2(ctx.t) }; return w; },
    extractCommitments: (chat, ctx) => extractCommitments(S, { ...chat, with: reg.canonId(chat.with) }, ctx || { t: S.now() }),
    applyLLMPlans: (plans, chat, ctx) => applyLLMPlans(S, plans, { ...chat, with: reg.canonId(chat.with) }, ctx || { t: S.now() }),
    llmCommitmentMessages: (chat) => llmCommitmentMessages(chat, { them: reg.first(reg.canonId(chat.with)) }),
    PLANS_SCHEMA,
    due: (ctx, horizon) => dueList(S, ctx, horizon),
    newsFor: (pid, ctx) => newsFor(S, reg.canonId(pid), ctx || { t: S.now() }),
    npcCard: (pid, ctx) => npcCard(S, reg.canonId(pid), ctx || { t: S.now() }),
    whereabouts: (pid, t) => whereabouts(S, reg.canonId(pid), t ?? S.now()),
    /** For abstract-body _slot(n, t): null, { hidden }, { skipWork }, { onBreak } or { slot }. O(1). */
    npcOverride(npcId, t) { if (!st) return null; if (Math.abs(t - overridesAt) > 0.5) refreshOverrides(t); return overrides.get(+npcId) || null; },
    /** People of the registry who are at his place now but are not body npcs (Mr. Sato, Hana, Tomo, Kei, …). */
    presentAt(ctx) {
      if (!st || !ctx?.activity) return [];
      const a = ctx.activity, out = [];
      for (const p of reg.all()) {
        if (p.npc != null || p.away || !p.workplace) continue;
        const w = whereabouts(S, p.id, ctx.t); if (!['work', 'break'].includes(w.state)) continue;
        const wp = p.workplace.placeId || null;
        const here = (wp && (a.placeId === wp || (a.place && S.placeById.get(wp)?.name === a.place))) || (p.workplace.name && a.place === p.workplace.name);
        if (here) out.push({ id: p.id, name: p.name || p.displayName, occupation: p.occupation, dist: 2, coworker: p.workplace.placeId === 'eat:Ramen Hoshi' && a.kind === 'work', free: w.state === 'break' || p.id !== 'p:mr. sato', known: !!st.ties[p.id], virtual: true });
      }
      return out;
    },
    answerCall: (yes, ctx) => resolveRing(S, ctx || ctxNow, yes),
    drainRelDeltas() { const d = st?.relDeltas || []; if (st) st.relDeltas = []; return d; },
    lastChat: () => st?.lastChat || null,
    /** The grounding gate asks: did the deeds this sentence claims happen? (actions.judgeClaims) */
    judgeClaims: (sentence, ctx) => (st ? judgeClaims(S, sentence, ctx || {}) : []),
    contagiousAround(ctx) { return ['n6', 'n35', 'n67', 'p:mr. sato'].filter((pid) => { const h = S.healthOf(pid); return h?.status === 'sick' && h.contagiousUntil > ctx.t && ['work', 'break'].includes(whereabouts(S, pid, ctx.t).state); }).map((pid) => ({ person: pid, illness: S.healthOf(pid).illness, ev: S.healthOf(pid).ev })); },
    renameMap: () => ({ schema: 1, note: 'apply to server/town.json npcs[].name (ids unchanged); generated by social.computeRenames', renames: st?.renames || [] }),
    npcLifeSchema: NPC_LIFE_SCHEMA,
    _S: S,
  };
  return module;
}

const capFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
function tieLabelOf(c) { return c >= 22 ? 'close friend' : c >= 13 ? 'friend' : c >= 8 ? 'casual friend' : c >= 3 ? 'friendly acquaintance' : c > 0.5 ? 'acquaintance' : 'stranger'; }

export { computeRenames } from './registry.mjs';
export { historyFromLog } from './history.mjs';
