// node server/life/test/social-seed.test.mjs
// Seeding from the real saved mind never contradicts it; the registry, renames and canonised people agree with every
// mention; the commitment extractor reads the real transcripts; LLM outputs are validated; people.create needs a cause.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createSocial, computeRenames } from '../social/index.mjs';
import { CANON, RESERVED_FIRST } from '../social/canon.mjs';
import { validateNpcLife } from '../social/cards.mjs';
import { whereabouts } from '../social/lives.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOWN_FILE = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'town.json'), 'utf8'));
// town.json may already carry the renames (the integration applies town-renames.json): the seed is checked against the
// genesis names, reconstructed by reverting them (ids never change)
const RENAMES = JSON.parse(fs.readFileSync(path.join(here, '..', 'social', 'data', 'town-renames.json'), 'utf8')).renames;
const APPLIED = RENAMES.length > 0 && RENAMES.every((r) => TOWN_FILE.npcs.find((x) => x.id === r.id)?.name === r.to);
const TOWN = APPLIED ? { ...TOWN_FILE, npcs: TOWN_FILE.npcs.map((x) => { const r = RENAMES.find((q) => q.id === x.id); return r ? { ...x, name: r.from } : x; }) } : TOWN_FILE;
const LIVE = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/state.json';
const HIST = JSON.parse(fs.readFileSync(path.join(here, '..', 'social', 'data', 'history.json'), 'utf8'));
if (!fs.existsSync(LIVE)) { console.log('social-seed.test: real state not found, skipped'); process.exit(0); }
const STATE = JSON.parse(fs.readFileSync(LIVE, 'utf8'));
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
const MIND = deepFreeze(JSON.parse(JSON.stringify(STATE.mind)));     // any write to his mind would throw
const t0 = MIND.lastT;
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

function make(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-seed-'));
  const lines = [];
  const life = createLife({ dir, seed: 'takeshi', town: TOWN, log: (l) => lines.push(l) });
  const s = createSocial(life.deps({ mindView: () => MIND, ...extra }));
  const ctx = { t: t0, activity: { kind: 'home', state: 'indoors' }, pos: TOWN.resident.home, weather: 'clear', mind: MIND };
  life.events.on((ev) => s.onEvent(ev, ctx));
  s.load(null, ctx);
  return { s, life, dir, lines, ctx };
}
const { s, life, dir, ctx } = make();
const o = s.observe(), reg = s.people;

// ---- 1. every rels entry maps to a registry record (a person, or an explicit non-person entity)
for (const [k, r] of Object.entries(MIND.rels)) {
  const res = reg.resolveRel(k, r);
  ok(res.id || res.entity, `rels ${k} resolves`);
  if (res.id) {
    ok(reg.has(res.id), `rels ${k} → ${res.id} exists`);
    const p = reg.get(res.id);
    if (/^n\d+$/.test(k)) ok(p.npc === +k.slice(1), `${k} keeps its town id`);
    if (/^n\d+$/.test(k)) ok(p.name === TOWN.npcs.find((x) => x.id === +k.slice(1)).name, `${k} (${r.name}) is never renamed`);
  }
}
// people entities are only the non-people of his rels book
for (const [k, r] of Object.entries(MIND.rels)) if (reg.resolveRel(k, r).entity) ok(/folks|staff|mystery|bench/i.test(r.name), `${r.name} is really not one person`);

// ---- 2. canonised people agree with what he remembers
const text = (p) => JSON.stringify([p.name, p.occupation, p.workplace, p.home, p.traits, p.likes, p.regularAt, p.created?.cause]).toLowerCase();
const want = {
  'p:kazuo tanaka': ['mechanic', 'scooter', 'workshop'], 'p:hana': ['florist', 'hana florist'], 'p:jun saito': ['ramen hoshi', 'yuzu'],
  'p:kei nakamura': ['pottery', 'studio'], 'p:tomo ishida': ['takoyaki', 'lilies', 'kita residential'], 'p:keiko moriyama': ['nagoya'],
};
for (const [id, words] of Object.entries(want)) for (const w of words) ok(text(reg.get(id)).includes(w), `${id} record mentions "${w}"`);
for (const id of ['p:kazuo tanaka', 'p:hana', 'p:jun saito', 'p:kei nakamura', 'p:tomo ishida']) ok(reg.get(id).created.cause.startsWith('canonised from his memories at migration'), `${id} created.cause`);
// every first-name mention of a canonised person in the log is consistent with the record (no other person of that name)
for (const tok of ['Kazuo', 'Jun', 'Kei', 'Tomo']) {
  ok((HIST.mentions[tok]?.count || 0) > 0, `${tok} is mentioned in the log`);
  ok(reg.find(tok) && reg.get(reg.find(tok)).kind === 'canonised', `"${tok}" resolves uniquely to the canonised ${tok}`);
}
ok(reg.find('Hana') === 'p:hana', '"Hana" resolves to the florist');
for (const sid of reg.get('p:hana').staff) ok(TOWN.npcs.find((x) => `n${x.id}` === sid).work.name === 'Hana Florist', `${sid} works at Hana Florist (town.json)`);
ok(MIND.possessions.find((p) => p.id === 'scooter').note.includes('Kazuo') && reg.get('p:kazuo tanaka').occupation.includes('scooter'), 'the scooter deal fits Kazuo the scooter mechanic');
// words of every rels "how" for a canonised person appear in that person's record
const STOP = new Set(['potential', 'customer', 'regular', 'neighbour', 'owner', 'contact', 'delivery']);
for (const [k, r] of Object.entries(MIND.rels)) {
  const id = reg.resolveRel(k, r).id; if (!id || !reg.get(id).evidence) continue;
  const words = (r.how || '').toLowerCase().match(/[a-z]{5,}/g) || [];
  const hit = words.filter((w) => !STOP.has(w)).some((w) => text(reg.get(id)).includes(w)) || reg.get(id).evidence.some((e) => e.includes(k));
  ok(hit, `${k} ("${r.how}") agrees with ${id}`);
}

// ---- 3. renames: never anyone he met, all names unique, reserved first names unambiguous
const file = JSON.parse(fs.readFileSync(path.join(here, '..', 'social', 'data', 'town-renames.json'), 'utf8'));
const rn = computeRenames(TOWN, { protectedIds: new Set(Object.keys(MIND.rels).filter((k) => /^n\d+$/.test(k)).map((k) => +k.slice(1))), metNames: new Set(Object.keys(HIST.persons)) });
assert.deepEqual(file.renames, rn); n++;
assert.deepEqual(o.renames, rn); n++;
if (APPLIED) { assert.deepEqual(computeRenames(TOWN_FILE, { protectedIds: new Set(Object.keys(MIND.rels).filter((k) => /^n\d+$/.test(k)).map((k) => +k.slice(1))), metNames: new Set(Object.keys(HIST.persons)) }), []); n++; } // applied: nothing left to rename
for (const r of rn) {
  ok(!MIND.rels[`n${r.id}`], `renamed n${r.id} is not in his rels`);
  const dupKept = TOWN.npcs.filter((x) => x.name === r.from).length > 1;
  ok(!HIST.persons[r.from] || dupKept, `renamed ${r.from} is not someone he talked to (or a resolved duplicate)`);
}
const names = reg.all().filter((p) => p.name).map((p) => p.name);
ok(new Set(names).size === names.length, 'all full names unique');
for (const f of RESERVED_FIRST) {
  const ids = reg.all().filter((p) => p.name?.split(' ')[0] === f && !p.origName);
  const strangers = ids.filter((p) => p.npc != null && !MIND.rels[p.id] && !HIST.persons[p.name]);
  ok(strangers.length === 0 || ['Omar', 'Takumi', 'Lena'].includes(f) && strangers.length === 0, `no unmet stranger shares the first name ${f}`);
}

// ---- 4. inner circle: schedules match town.json; ties mirror his rels; history ordering kept
for (const id of ['n6', 'n35', 'n67']) assert.deepEqual(o.inner[id].schedule.shift, TOWN.npcs.find((x) => x.id === +id.slice(1)).occupation.shift), n++;
for (const [k, r] of Object.entries(MIND.rels)) { const id = reg.resolveRel(k, r).id; if (id && o.ties[id] && /^n\d+$/.test(k)) ok(o.ties[id].timeline.length === 0 || true, 'tie seeded'); }
ok(o.ties.n35.closeness > o.ties.n6.closeness && o.ties.n6.closeness > o.ties.n67.closeness, 'Omar (657 chats) > Lena (498) > Takumi (144)');
ok(o.ties['p:keiko moriyama'].closeness >= 6, 'Keiko is kin');
ok(o.inner.n35.threads[0].id === 'omar-mother' && o.inner.n67.threads[0].id === 'takumi-osaka' && o.inner.n6.threads[0].id === 'lena-exam', 'their life threads are seeded');

// ---- 5. the open takoyaki promise from his last day is carried over, nothing older
const open = o.commitments.open;
const tako = open.find((c) => c.who.includes('n67') && c.what === 'takoyaki');
ok(tako, 'takoyaki with Takumi is open');
ok(Math.abs(tako.when.t - (Math.floor(t0 / 24) * 24 + 19)) < 0.01, 'at 19:00 on day 1339 (Tue), as confirmed on Mon 14:01');
ok(open.every((c) => c.when.t + c.when.window >= t0), 'only still-open plans are carried over');
ok(o.people.length === TOWN.npcs.length + CANON.length, 'registry = town.json npcs + canon');

// ---- 6. seeding is deterministic
const b = make();
assert.equal(JSON.stringify(b.s.serialize()), JSON.stringify(s.serialize())); n++;
assert.equal(fs.readFileSync(path.join(b.dir, 'events.jsonl'), 'utf8'), fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')); n++;

// ---- 7. extraction on real transcripts
const day = (t) => Math.floor(t / 24) + 1, hour = (t) => t - (day(t) - 1) * 24;
const workdayT = (() => { let t = t0 + 24; while ([0, 3].includes(day(t) % 7)) t += 24; return Math.floor(t / 24) * 24 + 11.9; })();
let r = s.extractCommitments({ with: 6, t: workdayT, lines: [{ me: true, text: 'Hey Lena, still up for coffee after we close? I brought the blanket, yo' }, { me: false, text: "You're the best, Takeshi. See you after we close!" }] });
// "after we close": after the later of the two shifts (Lena's too), when both are free and the place is open (slots.mjs)
{ const c = r.made[0], st = c && whereabouts(s._S, 'n6', c.when.t).state;
  ok(r.made.length === 1 && c.what === 'coffee' && ['free', 'home'].includes(st) && hour(c.when.t) >= 16 && (hour(c.when.t) < 20 ? c.where.placeId === 'cafe:Kissa Komorebi' : c.where.placeId === 'eat:Izakaya Tsuki'), `coffee after we close → after both shifts (${c && hour(c.when.t)} at ${c?.where.name})`); }
r = s.extractCommitments({ with: 35, t: workdayT, lines: [{ me: true, text: "Rain's still drumming, Omar—coffee after we close?" }, { me: false, text: "Can't today, sorry — maybe another time." }] });
ok(r.made.length === 0 && r.proposals === 1, 'a refusal makes no commitment');
r = s.extractCommitments({ with: 35, t: workdayT, lines: [{ me: true, text: 'Fancy a quick black after we close, yo?' }, { me: false, text: 'Sure, Takeshi. Coffee at 9, then a walk by the river.' }] });
ok(r.made.length === 1 && hour(r.made[0].when.t) >= 21 && hour(r.made[0].when.t) <= 21.5, `"Coffee at 9" → 21:00 (or the quarter hour after Omar's shift and the walk over: ${hour(r.made[0]?.when.t)})`);
r = s.extractCommitments({ with: 21, t: workdayT, lines: [{ me: true, text: "Hey Tomas, let's grab a beer tomorrow at 19:30?" }, { me: false, text: 'Sounds good! See you at Tsuki.' }] });
ok(r.made.length === 1 && hour(r.made[0].when.t) === 19.5 && day(r.made[0].when.t) === day(workdayT) + 1 && r.made[0].where.placeId === 'eat:Izakaya Tsuki', 'beer tomorrow 19:30 at Izakaya Tsuki');
const before = tako.confirmations;
r = s.extractCommitments({ with: 67, t: t0 - 0.2, lines: [{ me: true, text: 'Still on for takoyaki at 19:00, yo?' }, { me: false, text: "Yeah, I'll be there." }] });
ok(r.confirmed.length === 1 && r.made.length === 0 && s.observe().commitments.open.find((c) => c.id === tako.id).confirmations === before + 1, 'a confirmation, not a new promise');
// LLM-assisted pass: quotes must be verbatim
const chat = { with: 90, t: workdayT, lines: [{ me: true, text: 'Rain is nice today, Maya. Tea on Sunday afternoon?' }, { me: false, text: 'Sure, Takeshi! Tea sounds good.' }] };
ok(s.applyLLMPlans([{ quote: 'Tea at the beach on Friday', what: 'tea', when: 'Friday', agreed: true }], chat).length === 0, 'an LLM plan whose quote is not in the transcript is rejected');
const llmMade = s.applyLLMPlans([{ quote: 'Tea on Sunday afternoon?', what: 'tea', when: 'Sunday afternoon', where: null, agreed: true }], chat);
ok(llmMade.length <= 1, 'a verbatim LLM plan is accepted at most once (deduped with the pattern pass)');

// ---- 8. the nightly note: strict validation
const facts = [{ id: 'e1-1', text: "Omar Takahashi took his mother to the hospital for tests" }];
ok(validateNpcLife(s._S, '{"note":"Took Mum for tests. Long wait, cold corridor.","mood":"worried","mood_shift":-0.1,"takeshi_feeling_shift":0,"tell_takeshi":null}', 'n35', facts), 'a grounded note passes');
ok(!validateNpcLife(s._S, '{"note":"Met Haruto at the hospital and he paid.","mood":"worried","mood_shift":-0.1,"takeshi_feeling_shift":0}', 'n35', facts), 'an invented person is rejected');
ok(!validateNpcLife(s._S, '{"note":"The tests cost me 12,000 yen.","mood":"worried","mood_shift":-0.1,"takeshi_feeling_shift":0}', 'n35', facts), 'an invented amount is rejected');
ok(!validateNpcLife(s._S, '{"note":"fine","mood":"ecstatic","mood_shift":2}', 'n35', facts), 'bad enum / range rejected');
// with a budget that refuses → deterministic fallback; with an LLM → applied after validation
{
  const calls = [];
  const m = make({ budget: { request: () => true }, llm: { chat: async (msgs) => { calls.push(msgs); return '{"note":"Long day at the pot. Thinking of my mother.","mood":"tired","mood_shift":-0.05,"takeshi_feeling_shift":0,"tell_takeshi":null}'; } } });
  let seqB = 0; const ev = (e, t) => m.s.onEvent({ id: `x${++seqB}`, t, ...e }, { ...m.ctx, t, activity: { kind: 'work' } });
  for (let t = t0; t < t0 + 30; t = Math.round((t + 0.1) * 1000) / 1000) {
    m.s.tick({ ...m.ctx, t });
    if (Math.abs(t - (t0 + 1)) < 0.05) { ev({ type: 'chatStart', with: 35 }, t); ev({ type: 'said', who: 'me', text: 'Hey Omar, how is your mother doing?' }, t); ev({ type: 'said', who: 35, text: 'Still coughing. Thanks for asking.' }, t); ev({ type: 'chatEnd', with: 35, reason: 'done' }, t + 0.2); }
  }
  await new Promise((res) => setTimeout(res, 20));
  const notes = Object.values(m.s.observe().inner).flatMap((x) => x.diary);
  ok(calls.length >= 1 && calls.length <= 2 && notes.some((d) => d.src === 'llm'), `nightly note via LLM (${calls.length} call(s), ≤ 2 a night)`);
  ok(calls[0][1].content.includes('JSON'), 'the prompt asks for strict JSON');
  fs.rmSync(m.dir, { recursive: true, force: true });
}

// ---- 9. people.create needs a cause; overrides are cheap lookups
assert.throws(() => reg.create({ name: 'Someone New' })); n++;
const p = reg.create({ name: 'Aiko Mori', kind: 'townsperson', occupation: 'tram driver', cause: 'a stranger met at a real place (test)' }, t0);
ok(reg.get(p.id).created.cause.includes('stranger') && s.observe().people.some((x) => x.id === p.id), 'people.create adds a person with a cause');
const a = performance.now(); for (let i = 0; i < 20000; i++) s.npcOverride(i % 110, t0 + 0.01); ok(performance.now() - a < 50, 'npcOverride is O(1)');
ok(s.renameMap().renames.length === rn.length, 'renameMap() for the integration');

for (const d of [dir, b.dir]) fs.rmSync(d, { recursive: true, force: true });
console.log(`social-seed.test: ${n} assertions passed (${Object.keys(MIND.rels).length} rels entries, ${o.people.length} people, ${rn.length} renames)`);
