// node server/life/test/social.test.mjs
// 90-game-day simulation of the social world against a fake host (his real work pattern, real-looking transcripts
// from log.txt), seeded from the real saved state. Prints follow-through, NPC-initiated share, closeness trajectories,
// life-thread progressions and Keiko's call cadence; asserts determinism (byte-identical event streams) and invariants.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLife, createRng } from '../core/index.mjs';
import { createSocial } from '../social/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOWN = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'town.json'), 'utf8'));
const LIVE = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/state.json';
const STATE = fs.existsSync(LIVE) ? JSON.parse(fs.readFileSync(LIVE, 'utf8')) : null;
const MIND = STATE?.mind || { lastT: 32131.3, rels: {}, possessions: [], mem: [] };
const DAYS = +(process.env.SOCIAL_DAYS || 90);
const DT = 0.1;

// ---- transcripts (from his log, lightly varied)
const SMALL = {
  n35: [['Hey Omar, how\'s the broth coming along? Got any new tweaks for today, yo', 'New miso tweak, lighter with a hint of yuzu. Hope it brightens the day.'],
    ['Hey Omar, the soup smells better than usual today. How\'s your day going, yo?', 'It\'s warming up well, thanks. You eat?'],
    ['Love a lighter broth on a rainy day. This shop’s too quiet, isn’t it?', 'Yeah, light hits better with rain. And dead quiet, sure. Just us.']],
  n6: [['Hey Lena, how\'s the broth coming along? Got any new ideas for tonight, yo?', 'Adding miso twist, a yuzu splash for brightness.'],
    ['How\'s that miso twist holding up in this rain, Lena?', 'Miso twist is stubborn—stays hot even in this downpour. Good vibes!']],
  n67: [['Sky finally cleared, huh? Hope you survived the lunch rush, yo.', 'Barely. That second wave was brutal.'],
    ['You saw that new glass box on the street? Looks out of place, yo.', 'Yeah, weird, right? Like a fish tank for people.']],
};
const PROPOSE = {
  n35: [['Rain\'s still drumming, Omar—coffee after we close, yeah?', 'Sure, Takeshi. I\'ll meet you at the corner café after closing.'],
    ['Rain\'s easing, Omar. Coffee at the corner stall after we close, yo?', 'Sure, takeshi. Let\'s meet at the café after closing.']],
  n6: [['Hey Lena, still up for coffee after we close? I brought the blanket, yo', 'You\'re the best, Takeshi. See you after we close!']],
  n67: [['Rain\'s still falling, huh? Let\'s grab some takoyaki after closing, yo', 'Sure thing, Takeshi. I\'ll be ready after closing for that takoyaki!'],
    ['Hey Takumi, so tomorrow\'s takoyaki, right at 19:00?', 'Sure thing, Takeshi. I\'ll bring the takoyaki. See you at 19:00!', 'Perfect. I\'ll bring the sauce, yo. Let\'s make it a good night, yo.', 'Sounds great! See you tomorrow, yo.']],
};
const REFUSE = 'Can\'t today, sorry — maybe another time.';
const NPC_OPEN = {
  remind: (w) => [`Still on for ${w.topic}?`, 'Yeah, see you then, yo.'],
  cancel: (w) => [`Sorry, Takeshi — ${w.topic}.`, 'No worries, another time, yo.'],
  apologise: () => ['Sorry about the other day, I completely forgot.', 'It happens, yo.'],
  complain: () => ['You never showed up the other night, you know.', 'Ah. Sorry, I lost track of time, yo.'],
  help: (w) => [`Hey, could I ask you something? ${w.topic}.`, 'Sure, I can help out, yo.'],
  thread: (w) => [`Did I tell you? ${w.topic}.`, 'Really? Hang in there, yo.'],
  news: (w) => [`Did you hear? ${w.topic}.`, 'Huh. Didn\'t know that, yo.'],
  invite: (w) => [w.bonenkai ? `We're having ${w.topic}. You'll come, won't you?` : w.topic === 'takoyaki at my place' ? 'Want to come over for takoyaki at my place tomorrow at 19:00?' : `How about ${w.topic} tomorrow at 17:00?`, 'Sure, sounds good, yo.'],
  greet: () => ['Morning, Takeshi.', 'Morning, yo.'],
};

function runSim({ seed = 'takeshi', days = DAYS, quiet = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-sim-'));
  const logLines = [];
  const life = createLife({ dir, seed, town: TOWN, log: (l) => logLines.push(l) });
  const social = createSocial(life.deps({ mindView: () => MIND }));
  const R = createRng(`${seed}/host`);
  const t0 = MIND.lastT;
  const home = TOWN.resident.home, work = TOWN.resident.work;
  const P = (id) => life.town.places.find((p) => p.id === id);
  let ctx = { t: t0, dt: DT, activity: { state: 'indoors', kind: 'home', place: 'home' }, pos: { x: home.x, z: home.z }, weather: 'clear', mind: MIND };
  life.events.on((ev) => social.onEvent(ev, ctx));
  social.load(null, ctx);
  let bodySeq = 0;
  const body = (ev) => social.onEvent({ id: `b${++bodySeq}`, t: ctx.t, ...ev }, ctx);
  const chat = (pid, lines, initiator) => {
    body({ type: 'chatStart', with: pid, initiator });
    lines.forEach((l, i) => body({ type: 'said', who: i % 2 === 0 ? (initiator === 'npc' ? pid : 'me') : (initiator === 'npc' ? 'me' : pid), text: l }));
    ctx = { ...ctx, t: ctx.t + 0.25 };
    body({ type: 'chatEnd', with: pid, reason: 'done' });
  };
  const plan = (t) => {
    const d = Math.floor(t / 24) + 1, h = t - (d - 1) * 24, off = [0, 3].includes(d % 7);
    if (h < (off ? 8 : 5.8) || h >= 22.8) return { state: 'indoors', kind: 'sleep', place: 'home', pos: home };
    if (!off) {
      if (h >= 7 && h < 16) return { state: 'activity', kind: 'work', place: 'Ramen Hoshi', placeId: 'eat:Ramen Hoshi', pos: work };
      if (h >= 16 && h < 16.6) return { state: 'indoors', kind: 'eat', place: 'Izakaya Tsuki', placeId: 'eat:Izakaya Tsuki', pos: P('eat:Izakaya Tsuki') };
      return { state: 'indoors', kind: 'home', place: 'home', pos: home };
    }
    if (h >= 9 && h < 11) return { state: 'activity', kind: 'river', place: 'the riverside', placeId: 'river#0', pos: P('river#0') || home };
    if (h >= 11.5 && h < 12.5) return { state: 'activity', kind: 'yatai', place: 'a street-food stall', placeId: 'yatai#0', pos: P('yatai#0') };
    if (h >= 18 && h < 19) return { state: 'indoors', kind: 'cafe', place: 'Kissa Komorebi', placeId: 'cafe:Kissa Komorebi', pos: P('cafe:Kissa Komorebi') };
    return { state: 'indoors', kind: 'home', place: 'home', pos: home };
  };
  let meeting = null, calling = null, nextChatT = t0 + 0.5, nextInitT = t0, sickDone = false, ticks = 0, tickMs = 0;
  const decided = new Set();
  const tEnd = t0 + days * 24;
  for (let t = t0; t < tEnd; t = Math.round((t + DT) * 1000) / 1000) {
    const d = Math.floor(t / 24) + 1, h = t - (d - 1) * 24;
    let act = plan(t);
    // the planner sees due() and goes (or not) — his own choice, made by the fake host
    for (const c of social.due({ t }, 1)) {
      if (decided.has(c.id) || c.startsIn > 0.3) continue;
      decided.add(c.id);
      const busy = act.kind === 'work' || act.kind === 'sleep';
      if (R.draw(busy ? 0.15 : 0.72, 'keep', c.id)) {
        meeting = { id: c.id, until: c.t + c.minutes / 60, where: c };
        social.begin({ id: `meet:${c.id}` }, { ...ctx, t });
      }
    }
    if (meeting) {
      const c = meeting.where;
      act = { state: 'activity', kind: c.home ? 'visit' : 'meet', place: c.at, placeId: c.placeId, pos: c.pos || act.pos };
      if (t >= meeting.until) { social.end({ id: `meet:${meeting.id}` }, { ...ctx, t }); meeting = null; }
    }
    if (calling) { act = { ...act, kind: act.kind === 'sleep' ? 'home' : act.kind }; if (t >= calling.until) { social.end({ id: calling.id }, { ...ctx, t }); calling = null; } }
    ctx = { t, dt: DT, activity: act, pos: act.pos ? { x: act.pos.x, z: act.pos.z } : ctx.pos, weather: life.climate.at(t).label, mind: MIND };
    // his cold in winter: the body module would emit this; coworkers are exposed
    if (!sickDone && t >= t0 + 40 * 24 + 7) { sickDone = true; life.events.emit({ type: 'sick', t, actors: ['takeshi'], causes: [{ cond: 'test' }], effects: { person: 'takeshi', illness: 'cold', contagiousUntil: t + 72 }, text: 'Takeshi caught a cold' }); }
    const a = performance.now();
    social.tick(ctx);
    tickMs += performance.now() - a; ticks++;
    // chats he starts (at work, with whoever is on shift)
    if (act.kind === 'work' && t >= nextChatT) {
      nextChatT = t + 1.2 + R.u('gap', Math.floor(t * 10)) * 1.6;
      const on = ['n35', 'n6', 'n67'].filter((p) => ['work', 'break'].includes(social.whereabouts(p, t).state));
      if (on.length && R.draw(0.75, 'talk', Math.floor(t * 10))) {
        const pid = R.weighted(on.map((p) => [p, p === 'n35' ? 3 : p === 'n6' ? 2.3 : 1]), 'who', Math.floor(t * 10));
        const pr = R.draw(0.16, 'propose', Math.floor(t * 10));
        let lines = (pr ? PROPOSE : SMALL)[pid];
        lines = lines[Math.floor(R.u('line', Math.floor(t * 10)) * lines.length)].slice();
        if (pr && R.draw(0.15, 'refuse', Math.floor(t * 10))) lines = [lines[0], REFUSE];
        chat(pid, lines, 'me');
      }
    }
    // people who come up to him (wantsToTalk) when he is somewhere they are
    if (t >= nextInitT && !meeting && act.kind !== 'sleep' && act.kind !== 'home') {
      nextInitT = t + 0.5;
      const nearby = [];
      if (act.kind === 'work') for (const p of ['n35', 'n6', 'n67']) { const w = social.whereabouts(p, t); if (['work', 'break'].includes(w.state)) nearby.push({ id: social.people.npcIdOf(p), dist: 2, coworker: true, free: w.state === 'break' }); }
      nearby.push(...social.presentAt(ctx));   // Mr. Sato at the shop, Tomo at his stall: people the body does not render
      const w = social.wantsToTalk({ ...ctx, nearby });
      if (w) chat(w.person, (NPC_OPEN[w.intent] || NPC_OPEN.greet)(w), 'npc');
    }
    // he returns Keiko's missed calls sometimes; and rarely calls her himself
    if (!calling && h >= 20 && h < 20 + DT && act.kind === 'home') {
      const missed = social.observe().phone.per['p:keiko moriyama']?.missed?.filter((m) => !m.returned).length || 0;
      if ((missed && R.draw(0.3, 'callback', d)) || R.draw(0.02, 'callKeiko', d)) {
        const r = social.begin({ id: 'call:p:keiko moriyama' }, ctx);
        calling = { id: 'call:p:keiko moriyama', until: t + (r?.minutes || 1) / 60 };
      }
    }
  }
  const out = { social, life, dir, logLines, ticks, tickMs, events: fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8'), state: JSON.stringify(social.serialize()) };
  return out;
}

// ------------------------------------------------------------------ run
const A = runSim();
const o = A.social.observe();
const t0 = MIND.lastT;
const evs = A.events.trim().split('\n').map((l) => JSON.parse(l));
const cs = o.commitments;
const resolved = cs.recent;
const byStatus = (s) => resolved.filter((c) => c.status === s).length;
console.log(`\n== social: ${DAYS} game days from t=${t0} (${A.ticks} ticks, ${(A.tickMs / A.ticks).toFixed(3)} ms/tick avg)`);
console.log(`events: ${evs.length}  ·  log lines: ${A.logLines.length}  ·  state ${(A.state.length / 1024).toFixed(1)} KB (${Object.entries(JSON.parse(A.state)).filter(([, v]) => JSON.stringify(v).length > 2000).map(([k, v]) => `${k} ${(JSON.stringify(v).length / 1024).toFixed(1)}`).join(', ')})`);
console.log(`\n-- commitments: made ${cs.stats.made + (cs.open.length && resolved.length ? 0 : 0)}, kept ${cs.stats.kept || 0}, missed ${cs.stats.missed || 0}, cancelled ${cs.stats.cancelled || 0}, open ${cs.open.length}`);
console.log(`   follow-through (kept / resolved): ${cs.followThrough}   (baseline: 3 of 133 coffees, 0 of 17 takoyaki)`);
console.log('   by reason:', JSON.stringify(cs.stats.byReason));
const firstTako = [...resolved, ...cs.open].find((c) => c.seeded);
if (firstTako) console.log(`   the seeded takoyaki promise (“${[].concat(firstTako.quote)[0]}”) → ${firstTako.status}: ${firstTako.reason}; Takumi: ${firstTako.npc.n67.decision} (${firstTako.npc.n67.reason || firstTako.npc.n67.extra || 'free'})`);
console.log(`\n-- contact: chats ${o.contact.chats}, NPC-initiated ${o.contact.npcInitiated} (${(o.contact.npcShare * 100).toFixed(0)}%; baseline 0%) by intent ${JSON.stringify(o.contact.byIntent)}`);
console.log(`   calls in ${o.contact.callsIn}, out ${o.contact.callsOut}; LINE in ${o.contact.msgsIn}, out ${o.contact.msgsOut}`);
console.log('\n-- closeness (0–30) / their feeling / trust, weekly:');
const inner = Object.keys(o.inner);
console.log('   week ' + inner.map((p) => o.ties[p]?.name.split(' ')[0].padEnd(9)).join(' '));
for (let w = 0; w <= Math.floor(DAYS / 7); w++) {
  const day = Math.floor(t0 / 24) + 1 + w * 7;
  console.log(`   ${String(w).padStart(4)} ` + inner.map((p) => { const tl = o.ties[p]?.timeline || []; const s = [...tl].reverse().find((x) => x[0] <= day) || tl[0]; return s ? `${s[1].toFixed(1)}/${s[2].toFixed(1)}`.padEnd(9) : '-'.padEnd(9); }).join(' '));
}
console.log('\n-- life threads:');
for (const p of inner) for (const th of o.inner[p].threads) console.log(`   ${o.ties[p]?.name || p}: ${th.title}: ${th.history.map((h) => `${h.seeded ? '(seed)' : `d${Math.floor(h.t / 24) + 1}`} ${h.stage}`).join(' → ')}`);
const kcalls = evs.filter((e) => e.type === 'call' && e.effects?.from === 'p:keiko moriyama' && e.effects?.status === 'ringing');
const kstat = evs.filter((e) => e.type === 'call' && (e.actors || []).includes('p:keiko moriyama') && e.effects?.status !== 'ringing');
const gaps = kcalls.slice(1).map((e, i) => r1((e.t - kcalls[i].t) / 24));
console.log(`\n-- Keiko: ${kcalls.length} calls to him (intents ${JSON.stringify(kcalls.map((e) => e.effects.intent))}); gaps (days) ${JSON.stringify(gaps)}`);
console.log(`   outcomes ${JSON.stringify(kstat.map((e) => `${e.effects.from === 'takeshi' ? 'he→' : ''}${e.effects.status}`))}; unreturned now ${o.phone.per['p:keiko moriyama']?.unreturned}`);
const sick = evs.filter((e) => e.type === 'sick');
console.log(`\n-- illness: ${sick.length} colds/flu (${sick.filter((e) => o.inner[e.effects?.person]).map((e) => `${o.ties[e.effects.person]?.name.split(' ')[0]} d${Math.floor(e.t / 24) + 1}${e.causes.some((c) => c?.cond === 'exposure') ? ' (exposed)' : ''}`).join(', ')})`);
const lc = evs.filter((e) => e.type === 'lifeChange' || e.type === 'personLeft' || e.type === 'circleChange');
console.log(`-- middle-ring changes: ${lc.map((e) => e.text).join(' | ') || 'none'}`);
console.log(`-- network snapshots: ${o.network.length}; last: ${JSON.stringify(o.network[o.network.length - 1]?.edges.map((e) => `${e[0].slice(0, 6)}–${e[1].slice(0, 6)}:${e[2]}`))}`);
console.log('-- sample npcCard (Omar):', A.social.npcCard('n35', { t: t0 + DAYS * 24 }));
console.log('-- sample promptCard:', A.social.promptCard({ t: t0 + DAYS * 24, activity: { kind: 'home' } }, 'reflect') || '(nothing pending)');
console.log('-- sample log lines:', A.logLines.slice(0, 6), '…');
function r1(x) { return Math.round(x * 10) / 10; }

// ------------------------------------------------------------------ assertions
assert.ok(cs.stats.made >= 10, 'promises get made');
assert.ok((cs.stats.kept || 0) >= 3, 'some promises are kept');
assert.ok((cs.stats.missed || 0) + (cs.stats.cancelled || 0) >= 2, 'some promises fail, for reasons');
for (const c of resolved) assert.ok(c.reason, `every resolved commitment has a reason (${c.id})`);
assert.ok(o.contact.npcInitiated > 0 && o.contact.npcShare > 0.1 && o.contact.npcShare < 0.7, `NPCs start some conversations (${o.contact.npcShare})`);
assert.ok(kcalls.length >= 2, 'Keiko calls');
assert.ok(evs.every((e) => Array.isArray(e.causes)), 'every event lists its causes');
{ const bad = evs.filter((e) => ['sick', 'lifeThread', 'commitment', 'jointActivity', 'call', 'message', 'npcIntent'].includes(e.type) && !(e.causes.length > 0)); assert.ok(!bad.length, `life events have causes: ${JSON.stringify(bad.slice(0, 3))}`); }
for (const e of evs) for (const a of e.actors || []) if (a !== 'takeshi') assert.ok(A.social.people.has(a), `actor ${a} is in the registry`);
const anyFeelDown = Object.values(o.ties).some((t) => t.timeline.some((s, i) => i && s[2] < t.timeline[i - 1][2] - 0.05));
assert.ok(anyFeelDown, 'feelings also go down (no ratchet)');
assert.ok(A.state.length < 200 * 1024, 'state stays compact');
assert.ok(A.tickMs / A.ticks < 2, 'tick stays cheap');
assert.ok(!/Math\.random\s*\(|Date\.now\s*\(/.test(fs.readdirSync(path.join(here, '..', 'social')).filter((f) => f.endsWith('.mjs')).map((f) => fs.readFileSync(path.join(here, '..', 'social', f), 'utf8')).join('\n')), 'no Math.random in social');

// determinism: same inputs → byte-identical event stream and state
const B = runSim();
assert.equal(crypto.createHash('sha256').update(A.events).digest('hex'), crypto.createHash('sha256').update(B.events).digest('hex'), 'event streams are byte-identical');
assert.equal(A.state, B.state, 'serialized state is identical');
// restart mid-way: serialize → load into a fresh module → the same future (state round-trips)
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-rt-'));
  const life = createLife({ dir, seed: 'takeshi', town: TOWN });
  const s2 = createSocial(life.deps({ mindView: () => MIND }));
  s2.load(JSON.parse(A.state), { t: t0 + DAYS * 24 });
  assert.equal(JSON.stringify(s2.serialize()), A.state, 'serialize → load round-trips');
  fs.rmSync(dir, { recursive: true, force: true });
}
for (const r of [A, B]) fs.rmSync(r.dir, { recursive: true, force: true });

// Keiko when he never answers and never calls back: ordinary calls thin out (urgent and calendar calls still come)
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-keiko-'));
  const life = createLife({ dir, seed: 'takeshi', town: TOWN });
  const s = createSocial(life.deps({ mindView: () => MIND }));
  const home = TOWN.resident.home; let ctx = { t: t0, activity: { kind: 'home', state: 'indoors' }, pos: home, weather: 'clear' };
  s.load(null, ctx);
  const rings = [];
  for (let t = t0; t < t0 + 360 * 24; t = Math.round((t + 0.1) * 1000) / 1000) {
    ctx = { t, activity: { kind: 'home', state: 'indoors' }, pos: home, weather: 'clear' };
    s.tick(ctx);
    const r = s.observe().phone.ringing;
    if (r && r.from === 'p:keiko moriyama' && r.t === Math.round(t * 100) / 100) { rings.push({ t, intent: r.intent }); s.answerCall(false, ctx); }
  }
  const q = [0, 1, 2, 3].map((k) => rings.filter((r) => r.t >= t0 + k * 90 * 24 && r.t < t0 + (k + 1) * 90 * 24));
  const ordinary = q.map((x) => x.filter((r) => r.intent === 'catch up').length);
  console.log(`\n-- Keiko, if he never picks up or calls back (360 days): calls per 90 days ${JSON.stringify(q.map((x) => x.length))}, ordinary 'catch up' calls ${JSON.stringify(ordinary)}; intents ${JSON.stringify(rings.map((r) => r.intent))}; unreturned ${s.observe().phone.per['p:keiko moriyama'].unreturned}`);
  assert.ok(ordinary[0] > ordinary[3] || (ordinary[2] + ordinary[3] < ordinary[0] + ordinary[1]), 'her ordinary calls get rarer when he never calls back');
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('\nsocial.test: all assertions passed');
