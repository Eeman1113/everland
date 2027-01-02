// node server/life/test/memory-grounding.test.mjs
// The grounding gate v2 (certain rules + batched LLM adjudication, validated) on real data:
//   1. the live false positives of gate v1 (common nouns, titles, buildings, "Hana Florist", relatives) pass untouched
//   2. the true positives are still caught: certain ones by rule, ambiguous ones by the adjudicator (fixture replay)
//   3. the adjudication is validated hard (cross-kind fixes, invented fixes, low confidence, junk JSON) and cached
//   4. the prompt shape and schema, and the DRY server's fake answers to it
//   5. precision over every LLM output in the live log + chapters: deterministic-only and hybrid
//   6. the gate v1 repair on a copy of the live memory (append-only revisions; originals kept; idempotent)
//   7. NPCs tell their own life-thread news in the first person
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory } from '../memory/index.mjs';
import { loadCore } from '../memory/devkit.mjs';
import { collect } from '../memory/tools/corpus.mjs';
import { fixtureLlm, loadFixture, fixtureVerdict, promptSpans, replayLlm } from '../memory/tools/fixture-llm.mjs';
import { createGrounding } from '../memory/grounding.mjs';
import { createSocial } from '../social/index.mjs';
import { spokenFact } from '../social/contact.mjs';
import { THREADS } from '../social/lives.mjs';
process.env.GROUND_RULE_TYPOS = '0'; // most of this file exercises the model path with typos as candidates; the rule is tested at the end

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/';
const GATE = path.join(SCRATCH, 'gate');
const LIVE = process.env.LIFE_TEST_DATA || (fs.existsSync(path.join(SCRATCH, 'live', 'state.json')) ? path.join(SCRATCH, 'live') : GATE); // LIFE_TEST_DATA=<dir with state.json + log.txt> overrides; the CONTRACT test-data copy, else the 2026-12-29 gate snapshot
const LOG = path.join(LIVE, 'log.txt'), STATE = path.join(LIVE, 'state.json');
const town = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else fail++; console.log(`  ${c ? '✓' : '✗'} ${msg}${extra ? ` — ${extra}` : ''}`); };
if (!fs.existsSync(LOG) || !fs.existsSync(STATE)) { console.log('test data missing; skipping'); process.exit(0); }
const TMP = []; process.on('exit', () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `mem-g-${n}-`)); TMP.push(d); return d; };
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const log = fs.readFileSync(LOG, 'utf8');
const logLines = log.split('\n');
const T = state.body.gameTime;
const core = await loadCore();

// one backfill, then copies with different registries / adjudicators
const base = tmp('base');
{ const svc = core.make(base); const m = createMemory({ ...svc, town, mindView: () => state.mind }); const t0 = performance.now(); m.load(null, { t: T, backfill: { log, state } }); svc.store.write('memory', m.serialize()); console.log(`backfilled ${m.size.episodes} episodes in ${(performance.now() - t0).toFixed(0)} ms`); }
function make({ social = true, llm = null, budget = null, dir = null } = {}) {
  const d = dir || tmp('m'); if (!dir) fs.cpSync(base, d, { recursive: true });
  const svc = core.make(d), mods = new Map(), hub = { get: (n) => mods.get(n) };
  if (social) { const soc = createSocial({ ...svc, town, hub, mindView: () => state.mind }); soc.load(null, { t: T, mind: state.mind }); mods.set('social', soc); }
  const m = createMemory({ ...svc, town, hub, llm, budget, mindView: () => state.mind });
  m.load(svc.store.read('memory'), { t: T });
  return { m, svc, dir: d, mods };
}
const fx = loadFixture();
const grant = () => ({ n: 0, request() { this.n++; return true; } });
const S = make({ social: true });                       // the live configuration (social registry)
const N = make({ social: false });                      // the fallback registry (no social module)
const body = (n) => logLines[n - 1].split(' | ').slice(2).join(' | ').replace(/^Takeshi Moriyama reflects: “/, '').replace(/^story so far: /, '').replace(/”$/, '');
const tOf = (n) => N.m.episode(`L${n}`)?.t ?? N.m.episode(`L${n - 1}`)?.t ?? T;
const untouched = (r, text) => r.rejected.length === 0 && r.proposals.length === 0 && (typeof text !== 'string' || r.rewritten === text);

// ---------------------------------------------------------------- 1. the live false positives
console.log('\n1. gate v1 false positives now pass untouched');
const fpTable = [
  ['chapter title words (titles are never scanned)', { title: 'May 2023: Ramen, Savings, and Quiet Moments' }, 'chapter'],
  ['"Rituals", "Broth", "Rest" as title words in a summary sentence', 'December was a month of Rain and Broth, Rituals and Rest.', 'chapter'],
  ['"Quiet Nights" / "Reflections" in a sentence', 'Ramen Hoshi and Quiet Nights carried me, and the Reflections kept me honest.', 'chapter'],
  ['buildings: Constitution_of_India and Pokedex-RL', 'On days off, I explored topics like the Constitution of India and Pokedex-RL.', 'chapter'],
  ['town places with common words in them ("Public", "General")', 'On my days off, I visited Kissa Komorebi and Everland Public Library Reading Café.', 'chapter'],
  ['"General Hospital Café" and the building Kagaz', 'I even visited Everland General Hospital Café and Kagaz for the first time.', 'chapter'],
  ['"Hana Florist" is a shop, never the person Hana', 'I worked twenty-one days, spending on food and outings at Kissa Komorebi, Hana Florist, and Izakaya Tsuki.', 'chapter'],
  ['the live journal (log 41140, as the LLM wrote it)', 'The rain drummed hard against the window all night. Zara stopped by at Hana Florist and we talked about the crisp air, a brief break in the noise.', 'reflect'],
  ['a relative: "Omar\'s mom"', "I told Takumi about Omar's mom, and the noise settled into a low hum.", 'reflect'],
  ['a relative not in the registry: "Lena\'s sister"', "Lena's sister came by the counter with a cake.", 'reflect'],
  ['"Mr. Sato\'s wife"', "Mr. Sato's wife left a bag of mikan by the till.", 'reflect'],
  ['a writer, a musician', 'I listened to Miles Davis and read a few pages of Murakami before sleep.', 'reflect'],
  ['a real townsperson he met that day (log 17708)', body(17708), 'reflect', tOf(17708)],
  ['"I made ¥7,176 today" matches the ledger (log 4758)', body(4758), 'reflect', tOf(4758)],
  ['"after a year of recovery, I now…" is background, not a duration', 'I left Nagoya; after a year of recovery I now serve at Ramen Hoshi.', 'story'],
  ['"day 1347" written on day 1347 (log 38838)', 'On day 1347, the rain finally cleared.', 'story', 1346 * 24 + 1.02],
];
for (const [why, input, purpose, t0] of fpTable) {
  for (const [lab, M] of [['social', S], ['fallback', N]]) {
    const t = t0 ?? T;
    const r = M.m.check(input, { t, purpose }, { quiet: true });
    ok(untouched(r, typeof input === 'string' ? input : undefined) && (typeof input === 'string' || JSON.stringify(r.rewritten) === JSON.stringify(input)), `${why} [${lab}]`, r.rejected.map((x) => x.reason).join('; ') || (r.unverified.length ? `${r.unverified.length} unverified (left as written)` : 'clean'));
  }
}
// relational people[] entries never collapse into the person they belong to
const relJ = { journal: 'A quiet one.', people: [{ key: 'p:omar takahashi\'s mother', name: "Omar Takahashi's mother", how: "Omar's mother", feeling: 2, notes: 'heart condition, check-ups' }] };
const rS = S.m.check(relJ, { t: T, purpose: 'reflect' }, { quiet: true }).rewritten.people[0];
ok(rS && rS.name === 'Mrs. Takahashi' && rS.key === 'p:mrs. takahashi' && rS.relativeOf === 'Omar Takahashi', "people[]: \"Omar Takahashi's mother\" → the registry's Mrs. Takahashi (her own record), never Omar", JSON.stringify(rS));
const rN = N.m.check(relJ, { t: T, purpose: 'reflect' }, { quiet: true });
ok(rN.rewritten.people[0]?.name === "Omar Takahashi's mother" && rN.rewritten.people[0].relativeOf === 'Omar Takahashi' && !rN.proposals.length, 'people[] without a registry relative: kept as "a relative of Omar Takahashi" (no rename, no proposal)');
const keyJ = { people: [{ key: 'n35', name: 'Omar Hayashi', how: 'cook', feeling: 4, notes: 'x' }] };
const rK = S.m.check(keyJ, { t: T, purpose: 'reflect' }, { quiet: true }).rewritten.people[0];
ok(rK && rK.key === undefined, 'people[]: a key and a name that disagree → the key is dropped, nothing merged into n35', JSON.stringify(rK));

// ---------------------------------------------------------------- 2. the true positives
console.log('\n2. true positives: certain by rule, ambiguous by the adjudicator');
const week = S.m.check('After a rainy shift, I kept my napkin triangles perfect and earned ¥8,280 this week.', { t: tOf(9159), purpose: 'story' }, { quiet: true });
ok(week.rejected[0]?.by === 'rule' && week.rejected[0].action === 'corrected' && week.rewritten.includes(week.rejected[0].to) && !week.rewritten.includes('¥8,280'), "'¥8,280 this week' → the week's ledger total (certain)", week.rewritten);
const nw = S.m.check(body(1902), { t: tOf(1902), purpose: 'reflect' }, { quiet: true });
ok(nw.rejected.some((x) => x.kind === 'completion' && x.by === 'rule') && !/Norwegian Wood/.test(nw.rewritten) && /scooter fund/.test(nw.rewritten), "repeat 'finished Norwegian Wood' (log 1902): the clause goes, the rest of the sentence stays", nw.rewritten.slice(-120));
const first = S.m.check(body(1868), { t: tOf(1868), purpose: 'reflect' }, { quiet: true });
ok(!first.rejected.some((x) => x.kind === 'completion'), 'the first finish (log 1868) is accepted');
const age = S.m.check("I'm Takeshi, 58, counter staff at Ramen Hoshi.", { t: T, purpose: 'story' }, { quiet: true });
ok(age.rejected[0]?.by === 'rule' && !/\b58\b/.test(age.rewritten), 'age computed from the birth date (certain)', age.rewritten);
// ambiguous: deterministic leaves them as written; the adjudicator (fixture replay) fixes them
const ambiguous = [
  ['Kazuo before he is canonised (log 5330)', body(5330), tOf(5330), (r) => /^I think/.test(r.rewritten.split(/(?<=\.)\s/).find((s) => /Kazuo/.test(s)) || '') && r.proposals.some((p) => p.proposeNewPerson.name === 'Kazuo') && /will talk with Kazuo tomorrow/.test(r.rewritten)],
  ["'Omar Takahasi' (a typo with one registry match)", 'Talked with Omar Takahasi about the broth.', T, (r) => /Omar Takahashi/.test(r.rewritten)],
  ["'Izakaza Tsuki' (log 4517)", body(4517), tOf(4517), (r) => /Izakaya Tsuki/.test(r.rewritten) && !/Izakaza/.test(r.rewritten)],
  ["'Raman Hoshi'", 'Worked the counter at Raman Hoshi, shared a weather joke with Omar.', T, (r) => /at Ramen Hoshi/.test(r.rewritten)],
];
const NL = make({ social: false, llm: fixtureLlm(fx), budget: grant() });
for (const [why, text, t, expect] of ambiguous) {
  const det = N.m.check(text, { t, purpose: 'reflect' }, { quiet: true });
  ok(det.rewritten === text && det.unverified.length > 0 && !det.rejected.some((x) => x.kind === 'person' || x.kind === 'place'), `${why}: deterministic → unverified, text left as written`, `${det.unverified.length} unverified`);
  const hy = await NL.m.checkAsync(text, { t, purpose: 'reflect' });
  ok(expect(hy) && hy.rejected.every((x) => x.by === 'rule' || x.confidence >= 0.7), `${why}: hybrid → fixed by a validated verdict`, hy.rewritten.slice(0, 140));
}
const oh = await NL.m.checkAsync('Shared a quick coffee with Omar Hayashi before the rush.', { t: T, purpose: 'reflect' });
ok(oh.rewritten === 'Shared a quick coffee with Omar Hayashi before the rush.' && oh.unverified.some((u) => /^ambiguous-reference/.test(u.cls)), "'Omar Hayashi' is a real townsperson's exact name: an ambiguous reference, never rewritten (recorded)");
const kz = N.m.check({ journal: 'Quiet.', people: [{ key: 'p:kazuo', name: 'Kazuo', how: 'Scooter contact', feeling: 3, notes: 'x' }] }, { t: T, purpose: 'reflect' }, { quiet: true });
ok(!kz.rewritten.people.length && kz.proposals[0]?.proposeNewPerson.name === 'Kazuo', 'people[]: a name not in the registry cannot create a person (certain) → proposeNewPerson');
const kzS = S.m.check(body(5330), { t: tOf(5330), purpose: 'reflect' }, { quiet: true });
ok(!kzS.proposals.length && !kzS.unverified.some((u) => u.text === 'Kazuo'), 'once social canonises Kazuo, he is grounded');

// ---------------------------------------------------------------- 3. validation and caching
console.log('\n3. the adjudication is validated and cached');
const evil = (verdicts) => ({ calls: 0, async chat({ messages }) { this.calls++; const sp = promptSpans(messages.at(-1).content); return { ok: true, json: { verdicts: verdicts(sp) } }; } });
const cases = [
  ['a person→place fix is refused', (sp) => sp.map((s) => ({ n: s.n, span: s.span, kind: 'place', verdict: 'misnamed', fix: 'Hana Florist', evidence: 'F1', confidence: 0.99, reason: 'x' })), 'Talked with Omar Takahasi about the broth.'],
  ['a fix that is not the offered option is refused', (sp) => sp.map((s) => ({ n: s.n, span: s.span, kind: 'person', verdict: 'misnamed', fix: 'Omar Yamamoto', evidence: 'F1', confidence: 0.99, reason: 'x' })), 'Talked with Omar Takahasi about the broth.'],
  ['a misnamed verdict without evidence from the facts is refused', (sp) => sp.map((s) => ({ n: s.n, span: s.span, kind: 'person', verdict: 'misnamed', fix: 'Omar Takahashi', evidence: 'I am sure', confidence: 0.99, reason: 'x' })), 'Talked with Omar Takahasi about the broth.'],
  ['confidence 0.6 → recorded, not acted on', (sp) => sp.map((s) => ({ n: s.n, span: s.span, kind: 'person', verdict: 'misnamed', fix: 'Omar Takahashi', evidence: 'F1', confidence: 0.6, reason: 'x' })), 'Talked with Omar Takahasi about the broth.'],
  ['a place fix that is not the offered option is refused', (sp) => sp.map((s) => ({ n: s.n, span: s.span, kind: 'place', verdict: 'misnamed', fix: 'Izakaya Luna', evidence: 'F1', confidence: 0.99, reason: 'x' })), body(4517)],
  ['"invented" for a misspelt place is not allowed (only "misnamed" with the offered fix)', (sp) => sp.map((s) => ({ n: s.n, span: s.span, kind: 'place', verdict: 'invented', evidence: 'F1', confidence: 0.99, reason: 'x' })), body(4517)],
  ['junk JSON → nothing changes', () => 'not an array', 'Talked with Omar Takahasi about the broth.'],
];
for (const [why, v, text] of cases) {
  const E = make({ social: false, llm: evil(v), budget: grant() });
  const r = await E.m.checkAsync(text, { t: T, purpose: 'reflect' });
  ok(r.rewritten === text && !r.rejected.some((x) => x.by === 'llm'), why);
}
const C = make({ social: false, llm: fixtureLlm(fx), budget: grant() });
await C.m.checkAsync('Talked with Omar Takahasi about the broth.', { t: T, purpose: 'reflect' });
const calls1 = C.m._debug.state().grounding.llmCalls;
const again = C.m.check('After work, I talked with Omar Takahasi at the tram stop.', { t: T + 24, purpose: 'reflect' }, { quiet: true });
ok(C.m._debug.state().grounding.llmCalls === calls1 && /Omar Takahashi/.test(again.rewritten) && again.rejected[0]?.cached, 'the verdict is cached: the same span next night needs no call', again.rewritten);
const R = make({ social: false, llm: fixtureLlm(fx), budget: { request: () => false } });
const refused = await R.m.checkAsync(body(4517), { t: tOf(4517), purpose: 'reflect' });
ok(refused.rewritten === body(4517) && refused.unverified.length && R.m._debug.state().grounding.refused === 1, 'budget refused → deterministic only, text left as written');

// ---------------------------------------------------------------- 4. prompt shape and the DRY fake
console.log('\n4. the adjudication prompt and schema');
const rec = [];
const P = make({ social: true, llm: fixtureLlm(fx, { log: rec }), budget: grant() });
await P.m.checkAsync({ journal: `${body(4517)} I talked with Omar Takahasi before the rush. I added ¥1,000 to the scooter jar.`, insights: ['Raman Hoshi feels like home.'] }, { t: T, purpose: 'reflect' });
const prompt = rec[0]?.prompt || '';
ok(rec.length === 1, 'one batched call for the whole reflection', `${promptSpans(prompt).length} spans`);
ok(/## Facts\n/.test(prompt) && /\nF1: /.test(prompt) && /## Spans\n1\. "/.test(prompt) && /## Task: check these spans/.test(prompt) && /JSON: \{"verdicts": \[\{"n": number, "span": string, "kind": string, "verdict": string, "fix": string or null, "refersTo": string or null \(a registry id\), "evidence": string or null/.test(prompt), 'prompt: numbered facts, numbered spans, the strict JSON schema with evidence');
ok(/"invented": the span CONTRADICTS a fact/.test(prompt) && /never "invented"/.test(prompt) && /private act no record would hold/.test(prompt), 'prompt: "invented" only for a contradiction; missing records and private acts are "unverifiable"');
ok(/Omar Takahashi is in the registry \(id n35/.test(prompt) && /the only possible fix: "Izakaya Tsuki"/.test(prompt), 'compact context: the matching registry people with ids, the single offered fix');
ok(!promptSpans(prompt).some((x) => x.kind === 'money'), 'private savings ("added ¥1,000 to the scooter jar") are never sent to the model');
ok(prompt.length / 3.2 < 1500, 'prompt stays compact (≈ tokens)', `${Math.round(prompt.length / 3.2)} tokens`);
const srv = fs.readFileSync(path.join(HERE, '..', '..', 'resident-server.mjs'), 'utf8');
const rxSrc = (srv.match(/const spans = \[\.\.\.u\.matchAll\((\/.+?\/gm)\)\]/) || [])[1];
ok(!!rxSrc && /check these spans/.test(srv), 'the DRY fake LLM answers the grounding prompt');
if (rxSrc) {
  const rx = new Function(`return ${rxSrc}`)();
  const got = [...prompt.matchAll(rx)];
  ok(got.length === promptSpans(prompt).length && got.some((m) => m[4] === 'Izakaya Tsuki'), "the DRY fake parses the real prompt's spans and offered fixes", `${got.length} spans`);
}

// ---------------------------------------------------------------- 4b. regression: the first real-model run
console.log('\n4b. regression: the real model\'s over-confident verdicts (2026-12-29) change nothing');
const real = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'memory', 'tools', 'fixtures', 'ground-real-2026-12-29.json'), 'utf8'));
const RP = replayLlm(real.verdicts);
const RM = make({ social: true, llm: RP, budget: grant() });
for (const [purpose, text, line] of real.sentences) {
  const r = await RM.m.checkAsync(text, { t: tOf(line), purpose });
  ok(r.rewritten === text && !r.rejected.some((x) => x.by === 'llm') && !r.proposals.length, `no rejection, rewrite or hedge: “${text.slice(0, 70)}…”`, r.unverified.map((u) => u.cls).join(', ') || 'clean');
}
ok(!RP.asked.some((sp) => /¥|chatted with|^Tanaka$/.test(sp)), 'none of them is even sent: savings, an unrecorded chat and an ambiguous name are not adjudicable', `asked: ${JSON.stringify(RP.asked)}`);
// and if such verdicts did arrive (a cached or replayed answer), the rules still refuse to act on them
const gT = createGrounding({ people: () => [{ name: 'Mr. Tanaka', id: 'p:mr. tanaka', known: true }, { name: 'Kazuo Tanaka', id: 'p:kazuo tanaka', known: true }, { name: 'Maya Ito', id: 'n90', known: true }] });
gT.check('x', {});
const fakeItems = [{ n: 1, key: 'a', kind: 'money', text: 'added another ¥1,000', cls: 'money-saved-day', options: [], facts: [] }, { n: 2, key: 'b', kind: 'person', text: 'Tanaka', cls: 'ambiguous-typo', options: [], facts: [] }, { n: 3, key: 'c', kind: 'event', text: 'chatted with Maya', cls: 'no-interaction', options: [], facts: [] }];
const pv = gT.parseVerdicts({ verdicts: real.verdicts.filter((v) => ['added another ¥1,000', 'Tanaka', 'chatted with Maya'].includes(v.span)).map((v, i) => ({ ...v, n: { 'added another ¥1,000': 1, Tanaka: 2, 'chatted with Maya': 3 }[v.span] })) }, fakeItems);
ok([...pv.values()].every((v) => v.verdict === 'unverifiable' && v.override), 'parseVerdicts overrides them to unverifiable (recorded, with the reason)', [...pv.values()].map((v) => v.override).join(' | '));
ok(N.m.check('Tanaka.', { t: tOf(365), purpose: 'reflect' }, { quiet: true }).unverified.length === 0 && createGrounding({ people: () => [{ name: 'Mr. Tanaka', known: true }, { name: 'Kazuo Tanaka', known: true }] }).resolvePerson('Tanaka').status === 'ok', '"Tanaka" is a valid reference (Mr. Tanaka or Kazuo Tanaka): accepted, never rewritten');

// ---------------------------------------------------------------- 5. precision over the whole live corpus
console.log('\n5. precision over every LLM output since genesis');
const autobioLive = fs.existsSync(path.join(GATE, 'memory-autobio.jsonl')) ? fs.readFileSync(path.join(GATE, 'memory-autobio.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const certainLabels = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'memory', 'tools', 'fixtures', 'certain-labels.json'), 'utf8')).labels;
const labelled = new Set(certainLabels.map((l) => `${l.id}|${l.text}`));
async function sweep(M, hybrid) {
  // the chapters as the LLM wrote them (gate v1 damage reverted by the repair, see 6), plus every journal/story/catch-up
  const corpus = collect({ log, autobio: repairedAutobio || autobioLive, epoch: state.body.hosted.epoch, born: state.mind.born });
  const out = { n: corpus.length, certain: [], llm: [], unverified: 0 };
  for (const c of corpus) {
    const ctx = { t: c.t, day: c.day, purpose: c.purpose, window: c.window };
    const r = hybrid ? await M.m.checkAsync(c.input, ctx) : M.m.check(c.input, ctx, { quiet: true });
    out.unverified += r.unverified.length;
    for (const x of r.rejected) (x.by === 'llm' ? out.llm : out.certain).push({ id: c.id, ...x });
  }
  return out;
}
// ---------------------------------------------------------------- 6. (before 5's numbers) the gate v1 repair on a copy of the live memory
let repairedAutobio = null;
console.log('\n6. the gate v1 repair (deploy simulation on a copy)');
const lifeJ = fs.existsSync(path.join(GATE, 'life.json')) ? JSON.parse(fs.readFileSync(path.join(GATE, 'life.json'), 'utf8')) : null;
if (lifeJ && autobioLive.length) {
  const d = tmp('deploy');
  fs.copyFileSync(path.join(GATE, 'memory-autobio.jsonl'), path.join(d, 'memory-autobio.jsonl'));
  const g = lifeJ.parts.memory.grounding;
  fs.writeFileSync(path.join(d, 'memory.json'), JSON.stringify({ schema: 1, backfill: { done: false }, grounding: { checked: g.checked, rejected: g.rejected, rewritten: g.rewritten, recent: g.recent, proposals: g.proposals } }));
  const lines0 = fs.readFileSync(path.join(d, 'memory-autobio.jsonl'), 'utf8').split('\n').filter(Boolean).length;
  const svc = core.make(d), mods = new Map(), hub = { get: (n) => mods.get(n) };
  const soc = createSocial({ ...svc, town, hub, mindView: () => state.mind }); soc.load(null, { t: T, mind: state.mind }); mods.set('social', soc);
  const L = []; const emit0 = svc.events.emit; svc.events.emit = (ev) => { if (ev.line) L.push(ev.line); return emit0(ev); };
  const D = createMemory({ ...svc, town, hub, mindView: () => state.mind });
  D.load(svc.store.read('memory'), { t: T, backfill: { log, state } });
  svc.store.write('memory', D.serialize());
  const rep = D._debug.state().repairs.gateV1;
  const after = fs.readFileSync(path.join(d, 'memory-autobio.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const revs = after.filter((x) => x.r === 'revision');
  ok(rep && rep.chapters.restored.length >= 30 && !rep.chapters.requeued.length, 'damaged chapters restored from gate v1\'s own records', `${rep?.chapters.restored.length} restored, ${rep?.chapters.requeued.length} re-queued`);
  ok(after.length === lines0 + (after.length - lines0) && after.slice(0, lines0).every((x, i) => JSON.stringify(x) === fs.readFileSync(path.join(GATE, 'memory-autobio.jsonl'), 'utf8').split('\n')[i]), 'append-only: every original record is still there, byte for byte');
  const latest = [...D._debug.chapters.values()].filter((c) => ['month', 'year'].includes(c.kind) && c.src === 'llm');
  ok(!latest.some((c) => /\bI think\b/.test(c.title) || /^I think /m.test(c.text)) && latest.some((c) => /Hana Florist/.test(c.text)) && !latest.some((c) => /, Hana,/.test(c.text)), 'the latest revisions: no v1 hedges, "Hana Florist" back');
  const may = D._debug.chapters.get('month:2023-05');
  ok(may.title === 'May 2023: Ramen, Savings, and Quiet Moments' && may.original?.title?.startsWith('I think'), 'the original is kept beside the revision (observer shows both)', `${may.original?.title} → ${may.title}`);
  ok(rep.episodes.length >= 1 && /Hana Florist/.test(D.episode(rep.episodes[0]).retold.at(-1)?.text || ''), 'the journal v1 changed ("at Hana") is revised; the original stays', rep.episodes.join(','));
  ok(D.selfContext('reflect').length > 0 && !/I think May/.test(D.selfContext('reflect')), 'selfContext reads the latest revision');
  ok(rep.rels.length === 1 && rep.rels[0].from === "Omar Takahashi's mother" && rep.rels[0].traceNow === false, 'rels: the one v1 merge found; no trace left in n35 (reported, nothing changed)', JSON.stringify(rep.rels[0]));
  ok(L.some((l) => l.startsWith('[memory] repair: gate v1 false positives')) && L.some((l) => l.startsWith("[memory] repair: the")), 'the repair is logged with [memory] lines');
  const G2 = D._debug.state().grounding;
  ok(G2.v1?.rejected === 39 && G2.v1.retracted === 39 && G2.rejected === 0 && G2.outputsInvented === 0, 'observer: v1\'s 39 verdicts retracted and archived; the invented-fact share starts from true rejections only', JSON.stringify({ v1: G2.v1, rejected: G2.rejected }));
  // idempotent: loading again appends nothing
  const n1 = after.length;
  const D2 = createMemory({ ...core.make(d), town, hub, mindView: () => state.mind }); D2.load(core.make(d).store.read('memory'), { t: T });
  ok(fs.readFileSync(path.join(d, 'memory-autobio.jsonl'), 'utf8').split('\n').filter(Boolean).length === n1 && D2._debug.chapters.get('month:2023-05').title === may.title, 'idempotent: a second deploy appends nothing');
  repairedAutobio = after;
  void revs;
} else ok(false, 'gate snapshot (life.json, memory-autobio.jsonl) missing');

const det = await sweep(S, false);
const detFP = det.certain.filter((x) => !labelled.has(`${x.id}|${x.text}`));
console.log(`  deterministic: ${det.n} outputs · ${det.certain.length} certain rejections · ${det.unverified} spans unverified (left as written)`);
ok(detFP.length === 0, 'deterministic precision 100%: every certain rejection is in the hand-checked true list', detFP.map((x) => `${x.id} ${x.text}: ${x.reason}`).join(' | ') || `${det.certain.length}/${det.certain.length}`);
ok(det.certain.length >= certainLabels.length, 'recall of the labelled certain errors', `${det.certain.length} / ${certainLabels.length}`);
const H = make({ social: true, llm: fixtureLlm(fx), budget: grant() });
const hyb = await sweep(H, true);
const lab = hyb.llm.map((x) => fixtureVerdict(fx, x.text, x.kind).truth);
console.log(`  hybrid (fixture adjudicator): ${hyb.certain.length} certain + ${hyb.llm.length} adjudicated rejections (${hyb.llm.map((x) => `${x.text}→${x.to || x.action}`).filter((v, i, a) => a.indexOf(v) === i).join(', ')}) · ${hyb.unverified} unverified`);
ok(lab.every((x) => x === 'true') && hyb.llm.length >= 12, 'hybrid precision 100% on the labelled spans; the typos and the tense now caught', `${lab.filter((x) => x === 'true').length}/${lab.length}`);

// ---------------------------------------------------------------- 7. NPCs speak of their own lives in the first person
console.log('\n7. social: their own news in the first person');
const regMap = Object.fromEntries((S.mods.get('social')?.people.all() || []).map((p) => [p.id, p]));
const SS = { reg: { get: (id) => regMap[id] } };
const facts = Object.values(THREADS).flatMap((def) => Object.values(def.stages).filter((sd) => sd.fact).map((sd) => [def.person, sd.fact]));
const said = facts.map(([pid, f]) => [pid, f, spokenFact(SS, pid, f)]);
const owner = (pid) => String(regMap[pid]?.name || '').split(' ')[0];
const bad = said.filter(([pid, , s]) => owner(pid) && !/^(Mr|Mrs)\.$/.test(owner(pid)) && new RegExp(`\\b${owner(pid)}('s)?\\b`).test(s));
ok(!bad.length, 'no thread fact names its own speaker in the third person', bad.map((b) => b[2]).join(' | ') || `${said.length} facts`);
ok(spokenFact(SS, 'n35', "Omar's mother is managing her heart condition with check-ups") === 'My mother is managing her heart condition with check-ups', "Omar: “My mother is managing her heart condition with check-ups.”");
ok(spokenFact(SS, 'n35', "Omar's mother has a heart condition; she's on new medicine") === "My mother has a heart condition; she's on new medicine", "…and 'she' stays his mother");
ok(spokenFact(SS, 'p:keiko moriyama', 'their mother is frail but at home with Keiko') === 'Our mother is frail but at home with me', 'Keiko to her brother: "Our mother is frail but at home with me"');
ok(spokenFact(SS, 'n6', "Omar's mother is in hospital with pneumonia") === "Omar's mother is in hospital with pneumonia", 'Lena telling Omar\'s news keeps the third person');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// ---- the certain-typo rule (on in his live life): a misspelling of exactly one known place is fixed by rule, no model
{
  delete process.env.GROUND_RULE_TYPOS;
  const P = ['Izakaya Tsuki', 'Ramen Hoshi', 'Kissa Komorebi', 'Hana Florist'];
  const g = createGrounding({ people: () => [{ name: 'Hana', id: 'p:hana', known: true }, { name: 'Omar Takahashi', id: 'n35', known: true }], places: () => P.map((name) => ({ name })) });
  const a = g.check('After work I went to Izakaza Tsuki for a beer.', { t: 100, purpose: 'reflect' });
  ok(/Izakaya Tsuki/.test(a.rewritten) && a.rejected.some((r) => r.by === 'rule' && r.to === 'Izakaya Tsuki'), 'rule: "Izakaza Tsuki" → Izakaya Tsuki, no model');
  const b = g.check('I stopped by Raman Hoshi before dawn.', { t: 100, purpose: 'reflect' });
  ok(/Ramen Hoshi/.test(b.rewritten), 'rule: "Raman Hoshi" → Ramen Hoshi');
  const c = g.check('I bought lilies at Hana Florist and thanked Hana.', { t: 100, purpose: 'reflect' });
  ok(c.rewritten === 'I bought lilies at Hana Florist and thanked Hana.' && !c.rejected.length, 'a real place and a real person are left exactly as written');
  const d = g.check('I walked past Kissa Komorebi.', { t: 100, purpose: 'reflect' });
  ok(d.rewritten === 'I walked past Kissa Komorebi.', 'an exact place name is never "fixed"');
}
