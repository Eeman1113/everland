// node server/life/test/memory-grounding.test.mjs
// The grounding gate on a table of real bad outputs from the life log (and the reflection JSON shape), plus a sweep
// over every journal he ever wrote. Nothing invented: unknown people are hedged and proposed (never created), wrong
// amounts are corrected to the ledger, misnamed people are corrected, repeated completions are dropped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory } from '../memory/index.mjs';
import { createGrounding } from '../memory/grounding.mjs';
import { loadCore } from '../memory/devkit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIVE = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/';
const LOG = path.join(LIVE, 'log.txt'), STATE = path.join(LIVE, 'state.json');
const town = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else fail++; console.log(`  ${c ? '✓' : '✗'} ${msg}${extra ? ` — ${extra}` : ''}`); };
if (!fs.existsSync(LOG) || !fs.existsSync(STATE)) { console.log('test data missing; skipping'); process.exit(0); }
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const logLines = fs.readFileSync(LOG, 'utf8').split('\n');
const core = await loadCore();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-g-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const svc = core.make(dir);
const m = createMemory({ ...svc, town, mindView: () => state.mind });
const t0 = performance.now();
m.load(null, { t: state.body.gameTime, backfill: { log: logLines.join('\n'), state } });
console.log(`backfilled in ${(performance.now() - t0).toFixed(0)} ms (${m.size.episodes} episodes)`);

const body = (n) => logLines[n - 1].split(' | ').slice(2).join(' | ').replace(/^Takeshi Moriyama reflects: “/, '').replace(/^story so far: /, '').replace(/”$/, '');
const tOf = (n) => m.episode(`L${n}`)?.t ?? m.episode(`L${n - 1}`)?.t;

// ---------------------------------------------------------------- the table
console.log('\n1. real bad outputs from the log');
const table = [
  { src: 5330, why: 'Kazuo (invented, ×98) + past tense about tomorrow', expect: (r) => r.proposals.some((p) => p.proposeNewPerson.name === 'Kazuo') && /I think/.test(r.rewritten) && /will talk with Kazuo tomorrow/.test(r.rewritten) },
  { src: 5230, why: "waiting on Kazuo's advice", expect: (r) => r.rejected.some((x) => x.text === 'Kazuo' && x.action === 'hedged') },
  { src: 1902, why: "'finished Norwegian Wood' again (first finished 2023-06-16, log 1868)", expect: (r) => r.rejected.some((x) => x.kind === 'completion' && x.action === 'dropped') && !/Norwegian Wood/.test(r.rewritten) },
  { src: 1964, why: "'finally closed Norwegian Wood' a third time", expect: (r) => r.rejected.some((x) => x.kind === 'completion') },
  { src: 1868, why: 'the first time he finished it: accepted', expect: (r) => !r.rejected.some((x) => x.kind === 'completion') },
  { src: 4517, why: "'Izakaza Tsuki' (a misspelt place)", expect: (r) => /Izakaya Tsuki/.test(r.rewritten) && !/Izakaza/.test(r.rewritten) },
  { src: 281, why: "'set aside another ¥1,000' on a day the ledger went down", expect: (r) => r.rejected.some((x) => x.kind === 'amount' && x.action === 'dropped') },
  { src: 17708, why: 'Takumi Ito, a stranger he really met that day: accepted', expect: (r) => !r.rejected.length },
  { src: 4758, why: "'I made ¥7,176 today': matches the ledger rebuilt from the log", expect: (r) => !r.rejected.some((x) => x.kind === 'amount') },
  { src: 20027, why: "'listened to Miles Davis': a record, not a person in his life", expect: (r) => !r.proposals.length },
];
for (const row of table) {
  const text = body(row.src), t = tOf(row.src);
  const r = m.check(text, { t, purpose: 'reflect' });
  ok(row.expect(r), `log ${row.src}: ${row.why}`, r.rejected.map((x) => `${x.reason} [${x.action}]`).join('; ') || 'clean');
  if (r.rewritten !== text) console.log(`      → ${r.rewritten.slice(0, 220)}`);
}

// the story line that claimed ¥8,280 (log 9160): checked as a day claim and as the "this week" variant
const st9160 = body(9160), tS = m.episode('L9159').t;
const rDay = m.check(st9160, { t: tS, purpose: 'story' });
ok(!rDay.rejected.some((x) => x.kind === 'amount'), "log 9160 story 'earned ¥8,280' (that day): consistent with the ledger", rDay.rejected.map((x) => x.reason).join('; ') || 'clean');
const rWeek = m.check('After a rainy shift, I kept my napkin triangles perfect and earned ¥8,280 this week.', { t: tS, purpose: 'story' });
const fix = rWeek.rejected.find((x) => x.kind === 'amount');
ok(fix && fix.action === 'corrected' && rWeek.rewritten.includes(fix.to) && fix.to !== '¥8,280', "'¥8,280 this week' → corrected to the week's ledger total", fix ? `${fix.reason}` : 'not caught');
console.log(`      → ${rWeek.rewritten}`);

// misnamed: 'Omar Hayashi' (a townsperson he met once in 2023) for Omar Takahashi (657 conversations)
const rOm = m.check('Shared a quick coffee with Omar Hayashi before the rush.', { t: state.body.gameTime, purpose: 'reflect' });
ok(/Omar Takahashi/.test(rOm.rewritten) && rOm.rejected[0]?.action === 'corrected', "'Omar Hayashi' → Omar Takahashi (fuzzy: same given name, the person he knows)", rOm.rejected[0]?.reason);
const rType = m.check('Talked with Omar Takahasi about the broth.', { t: state.body.gameTime, purpose: 'reflect' });
ok(/Omar Takahashi/.test(rType.rewritten), "typo 'Omar Takahasi' → Omar Takahashi");

// stale identity claims from the old stories
const rAge = m.check("I'm Takeshi, 58, counter staff at Ramen Hoshi. After a year of recovery, I now serve customers at Ramen Hoshi.", { t: state.body.gameTime, purpose: 'story' });
ok(!/\b58\b/.test(rAge.rewritten) && /3 years and 7 months/.test(rAge.rewritten), 'age and duration computed from dates, not asserted', rAge.rewritten);
const rBuy = m.check('I bought my scooter for ¥150,000 today.', { t: state.body.gameTime, purpose: 'reflect' });
ok(rBuy.rejected.some((x) => x.kind === 'purchase'), 'a purchase that the ledger never saw (he has owned the scooter since 2023) is dropped', rBuy.rejected[0]?.reason);

// ---------------------------------------------------------------- the reflection JSON (what the Mind gets back)
console.log('\n2. reflection JSON through addReflection');
const t = state.body.gameTime;
const j = {
  journal: body(5330), day_summary: 'Breakfast, a shift, a walk.',
  insights: [{ text: 'Small rituals protect my peace', importance: 6 }],
  beliefs: ['Steady money steadies my mind, yo'],
  goals: [{ text: 'Finish Norwegian Wood', status: 'done', progress: 100 }, { text: 'Keep savings steady without overspending', status: 'active', progress: 96 }],
  people: [{ key: 'p:kazuo', name: 'Kazuo', how: 'Scooter contact', feeling: 3, notes: 'helpful' }, { key: 'n35', name: 'Omar Hayashi', how: 'Cook at Ramen Hoshi', feeling: 4, notes: 'friendly' }, { key: 'n6', name: 'Lena Watanabe', how: 'Cook colleague', feeling: 1, notes: 'busy' }],
  story: state.mind.story,
};
const res = m.addReflection(j, { t });
ok(!res.rewritten.people.some((p) => p.name === 'Kazuo'), 'people[]: Kazuo removed (no person created by a reflection)');
ok(res.proposals.some((p) => p.proposeNewPerson.name === 'Kazuo'), 'proposeNewPerson record for the social module', JSON.stringify(res.proposals[0]?.proposeNewPerson).slice(0, 160));
ok(res.rewritten.people.some((p) => p.name === 'Omar Takahashi') && res.rewritten.people.some((p) => p.name === 'Lena Watanabe'), 'people[]: Omar Hayashi corrected, Lena kept');
ok(!res.rewritten.goals.some((g) => /Norwegian/.test(g.text)), "goals: 'Finish Norwegian Wood: done' removed (finished in 2023)");
ok(res.rewritten.story === undefined, 'the story is not passed back as identity');
ok(svc.events.list.some((e) => e.type === 'memoryGrounding') && svc.events.list.some((e) => e.type === 'memoryProposePerson'), 'observer events emitted (memoryGrounding, memoryProposePerson)');

// ---------------------------------------------------------------- Kazuo becomes valid once social canonises him
console.log('\n3. once the social module canonises Kazuo');
const social = { name: 'social', list: () => [{ name: 'Kazuo Tanaka', aliases: ['Kazuo'], known: true }, ...Object.values(state.mind.rels).filter((r) => /^n\d+$/.test(r.key)).map((r) => ({ name: r.name, known: true, talks: r.talks }))] };
const hub = { get: (n) => (n === 'social' ? social : null) };
const m2 = createMemory({ ...core.make(dir), town, hub, mindView: () => state.mind });
m2.load(svc.store.read('memory') || m.serialize(), { t });
const rK = m2.check(body(5330), { t: tOf(5330), purpose: 'reflect' });
ok(!rK.proposals.length && !rK.rejected.some((x) => x.text === 'Kazuo'), 'Kazuo is accepted (resolved to Kazuo Tanaka)', rK.rejected.map((x) => x.reason).join('; ') || 'clean');

// ---------------------------------------------------------------- the gate alone (pure sources)
console.log('\n4. the gate with injected sources');
const g = createGrounding({ people: () => [{ name: 'Lena Watanabe', known: true, talks: 9 }], places: () => [{ name: 'Ramen Hoshi' }], ledger: () => ({ earned: 9900, spent: 2350, rent: 2000 }), todayRange: (x) => [x - 18, x + 1], happened: () => false });
const r1 = g.check('I earned ¥12,000 today and had coffee with Lena at Ramen Hoshi.', { t: 100, day: 5, purpose: 'reflect' });
ok(/¥9,900/.test(r1.rewritten) && /^I think/.test(r1.rewritten), 'amount corrected to the ledger; an interaction that did not happen becomes "I think…"', r1.rewritten);
const r2 = g.check('Lena said the miso was perfect.', { t: 100, purpose: 'speech' });
ok(r2.ok, 'speech with a known person passes untouched');

// ---------------------------------------------------------------- sweep: every journal he wrote
console.log('\n5. sweep over every journal since genesis');
const counts = {}, props = {};
let changed = 0, n = 0;
const t1 = performance.now();
for (const e of m._debug.eps.values()) {
  if (e.kind !== 'journal') continue;
  n++;
  const r = m.check(e.text, { t: e.t, purpose: 'reflect' });
  if (r.changes) changed++;
  for (const x of r.rejected) counts[`${x.kind}/${x.action}`] = (counts[`${x.kind}/${x.action}`] || 0) + 1;
  for (const p of r.proposals) props[p.proposeNewPerson.name] = (props[p.proposeNewPerson.name] || 0) + 1;
}
const ms = performance.now() - t1;
console.log(`  ${n} journals in ${ms.toFixed(0)} ms (${(ms / n).toFixed(2)} ms each): ${changed} rewritten · ${JSON.stringify(counts)}`);
console.log(`  proposed people: ${JSON.stringify(props)}`);
ok(props.Kazuo >= 10 && (props.Jun || 0) >= 1, 'the invented people are caught (Kazuo, Jun, Tomo …)');
ok(changed / n < 0.1, 'false-positive rate stays low (most journals pass untouched)', `${((changed / n) * 100).toFixed(1)}% changed`);
ok(ms / n < 5, 'gate cost per output', `${(ms / n).toFixed(2)} ms`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
