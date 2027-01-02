// node server/life/test/grounding-repair.test.mjs
// The grounding gate and claims of a repair (memory/grounding.mjs, source repairs(item) from home's possession history):
// the real 2027-01-01/02 lines ("thanks again for fixing my scooter", "Omar fixed my broken scooter chain") are corrected
// while the scooter is broken and nobody fixed it; plans, offers, questions and negations are left alone; a repair that
// is on record (Kazuo's service, Omar's patch) is accepted. Deterministic, no LLM.

import assert from 'node:assert/strict';
import { createGrounding } from '../memory/grounding.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { try { assert.ok(c, m); pass++; } catch { fail++; console.log(`  ✗ ${m}`); } };
const people = [
  { id: 'n35', name: 'Omar Takahashi', known: true, talks: 50 }, { id: 'n6', name: 'Lena Watanabe', known: true, talks: 40 },
  { id: 'p:kazuo tanaka', name: 'Kazuo Tanaka', aliases: ['Kazuo'], known: true, talks: 5 },
];
function gate(rec) {
  return createGrounding({ people: () => people, places: () => [{ name: 'Ramen Hoshi' }, { name: "Kazuo's workshop" }], personById: (id) => people.find((p) => p.id === id) || null, repairs: () => rec });
}
const broken = { id: 'scooter', name: 'his scooter', broken: { what: 'engine', since: 37026.03 }, lastBreakT: 37026.03, fixes: [{ t: 32485.69, what: 'refuelled 2.78 L', by: null, fixed: true }] };
const G = gate(broken);
const T = 45400;

// the real lines
const say = (s, w = 'Omar Takahashi') => G.check(s, { purpose: 'speech', t: T, with: w });
const r1 = say('Hey Omar, thanks for fixing the scooter. Just wanted to say that.');
ok(!/thanks for fixing/i.test(r1.rewritten) && /still broken/.test(r1.rewritten), `speech: "thanks for fixing the scooter" corrected → "${r1.rewritten}"`);
ok(r1.rejected.some((x) => x.cls === 'repair-claim' && x.by === 'rule'), '…as a certain rule verdict (no LLM)');
const r2 = say(', Omar. Thanks again for that melon and fixing the chain.');
ok(/melon/.test(r2.rewritten) && !/fixing the chain/.test(r2.rewritten), `the rest of the line survives: "${r2.rewritten}"`);
const j = G.check({ journal: 'Finally, the rain has stopped, but my left ankle is still on strike. Omar fixed my broken scooter chain and shared that sweet melon.' }, { purpose: 'reflect', t: T, day: 1892 });
ok(!/Omar fixed my broken scooter chain/.test(j.rewritten.journal) && /ankle/.test(j.rewritten.journal), `reflection corrected: "${j.rewritten.journal}"`);
const r3 = G.check("Omar's been fixing my scooter and helping with the swelling.", { purpose: 'reflect', t: T });
ok(r3.rejected.some((x) => x.cls === 'repair-claim'), '"Omar\'s been fixing my scooter" caught');
const r4 = G.check('I managed to tighten the scooter chain before the pain got the last word.', { purpose: 'reflect', t: T });
ok(r4.rejected.length === 0 || r4.rejected.every((x) => x.cls !== 'repair-claim'), '"managed to tighten" (no past claim form) is not rewritten');
const r5 = say('With the scooter back on the road, the river walk sounds good.');
ok(r5.rejected.some((x) => x.cls === 'repair-claim'), '"with the scooter back on the road" while it is broken: corrected');

// left alone: plans, offers, questions, negations, the truth
for (const s of ['Want to look at the scooter soon?', 'Kazuo will fix the scooter tomorrow.', 'The scooter still is not fixed.', "Omar hasn't fixed the scooter yet.", 'My scooter is broken, so I walked.', 'Maybe Omar could fix the scooter chain.', 'I need to get the scooter fixed.']) {
  const r = say(s);
  ok(r.rewritten === s && !r.rejected.length, `unchanged: "${s}"`);
}
// a repair on record
const fixedByKazuo = { ...broken, broken: null, lastBreakT: 37026.03, fixes: [...broken.fixes, { t: 45500, what: 'serviced: engine repair, oil change', by: 'p:kazuo tanaka', fixed: true }] };
const K = gate(fixedByKazuo);
const k1 = K.check('Kazuo fixed my scooter, finally.', { purpose: 'reflect', t: 45600 });
ok(!k1.rejected.length && k1.rewritten === 'Kazuo fixed my scooter, finally.', 'Kazuo fixed it (on record): accepted');
const k2 = K.check('Omar fixed my scooter.', { purpose: 'reflect', t: 45600 });
ok(k2.rewritten === 'Omar fixed my scooter.', 'working now, a claim about another helper: not certain, left as written');
const patched = { ...broken, broken: { what: 'engine', since: 46000 }, lastBreakT: 46000, fixes: [{ t: 45000, what: 'puncture patched (Omar)', by: 'n35', fixed: true }] };
const p1 = gate(patched).check('Omar fixed my scooter.', { purpose: 'reflect', t: 46100 });
ok(p1.rejected.some((x) => x.cls === 'repair-claim'), 'broken again after the old patch: "Omar fixed my scooter" (since) corrected');
const omarNow = { ...broken, fixes: [...broken.fixes, { t: 45390, what: 'puncture patched (Omar)', by: 'n35', fixed: true }] };
const o1 = gate({ ...omarNow, broken: null }).check('Omar fixed the scooter.', { purpose: 'reflect', t: T });
ok(!o1.rejected.length, 'Omar really patched it: accepted');
// no scooter record at all: nothing to check
const none = gate(null).check('Omar fixed my scooter.', { purpose: 'reflect', t: T });
ok(none.rewritten === 'Omar fixed my scooter.' && !none.rejected.length, 'no possession record: nothing is changed');

console.log(`\ngrounding-repair.test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
