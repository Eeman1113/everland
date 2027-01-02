// node server/life/test/meetings.test.mjs
// Meetings that happen (social/slots.mjs + commitments.mjs + actions.mjs): a plan agreed in conversation gets a time both
// can keep, and whether each side comes is causal and on record. From the live log 2027-01-02 (8 of 11 'meet' failed):
//   1. a vague plan ("a bite to eat later") is not "talk time + 4 h (roughly)": the nearest quarter hour when both are
//      free (after the later shift, before both bedtimes, the place open, the walk there for both), stated in the line
//   2. a time that was said but clashes ("coffee at 14:30" with Lena on shift) moves to the next free time, with the
//      reason in the promise line and a line for the one whose day it is to say in the same conversation; a time that
//      fits is kept as said; his own shift and his other promises count too (no double booking)
//   3. no canned "on shift then" cancellation for a time the system chose
//   4. attendance: the meet option is offered as soon as he has to set out (his trip at his pace); while he is on his
//      way the other side waits (late, not stood up); when he doesn't go, why (at home instead, at work, his body…) is
//      recorded on the commitment, in a [people] line and in the 'meet' action's failure reason and stats
//   5. when they don't come without a word, the cause is their own (forgot, a shift, …) and they may send word after
//   6. "you" / "him" in "I'll let you know" / "I'll tell him" resolve to the person talked to / the person named, not to
//      a registry lookup of the pronoun; "I'll let you handle it" passes nothing on
//   7. a simulated month of plans with the cooks and Mr. Sato: ≥ 70 % kept with him going when it is due
//   8. determinism: the same inputs give byte-identical event streams
// Deterministic (seeded rng only); no LLM.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createSocial } from '../social/index.mjs';
import { extractCommitments, applyLLMPlans } from '../social/commitments.mjs';
import { extractActions, ACTIONS } from '../social/actions.mjs';
import { whereabouts } from '../social/lives.mjs';
import { busyAt, fitSlot } from '../social/slots.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOWN = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
const MIND = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'takeshi-state-20261229.json'), 'utf8')).mind;
let pass = 0, fail = 0;
const ok = (c, m) => { try { assert.ok(c, m); pass++; if (process.env.VERBOSE) console.log(`  ✓ ${m}`); } catch { fail++; console.log(`  ✗ ${m}`); } };
const TMP = [];
process.on('exit', () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });
const hourOf = (t) => t - Math.floor(t / 24) * 24, dayOf = (t) => Math.floor(t / 24) + 1;
const SHIFT = TOWN.resident.work.shift, OFF = TOWN.resident.work.daysOff;

function world(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `meet-${tag}-`)); TMP.push(dir);
  const lines = [];
  const life = createLife({ dir, seed: 'takeshi', town: TOWN, log: (l) => lines.push(l) });
  const mind = JSON.parse(JSON.stringify(MIND));
  const social = createSocial(life.deps({ mindView: () => mind }));
  const economy = { name: 'economy', schedule: (t) => (OFF.includes(dayOf(t) % 7) ? { workday: false } : { workday: true, start: SHIFT[0], end: SHIFT[1] }), pay: () => ({ ok: true }), ledgerRows: () => [] };
  const body = { name: 'body', constraints: () => ({ speedMul: 0.8 }), options: () => [] };
  life.hub.register(social); life.hub.register(economy); life.hub.register(body);
  let t = MIND.lastT;
  const home = { x: TOWN.resident.home.x, z: TOWN.resident.home.z };
  const act = { state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true, optionId: null };
  let pos = { ...home };
  const ctx = () => ({ t, dt: 0.05, weather: { label: 'clear', state: 'clear', tempC: 14 }, activity: act, pos, needs: { energy: 0.7 }, body: { energy: 0.7, conds: [], painMax: 0 }, wallet: mind.wallet, mind });
  social.load(null, ctx());
  const events = [];
  life.events.on((ev) => { events.push(ev); social.onEvent?.(ev, ctx()); });
  const advance = (h, each) => { const end = t + h; while (t < end - 1e-9) { t = Math.min(end, t + 0.05); each?.(t); social.tick(ctx()); } };
  const at = (day, hour) => { const nt = (day - 1) * 24 + hour; if (nt > t) advance(nt - t); };
  const S = social._S;
  const talk = (who, pairs, ev = `e-chat-${who}-${Math.round(t * 100)}`) => {
    const lines2 = pairs.map(([me, text]) => ({ me, text }));
    const res = extractCommitments(S, { with: who, lines: lines2, t, ev }, ctx());
    const acts = extractActions(S, { with: who, lines: lines2, t, ev, made: res.made, confirmed: res.confirmed }, ctx());
    return { ...res, acts };
  };
  const set = (o) => { for (const k of Object.keys(act)) delete act[k]; Object.assign(act, o); };
  const goHome = () => { set({ state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true, optionId: null }); pos = { ...home }; };
  const goWork = () => { set({ state: 'indoors', kind: 'work', place: 'Ramen Hoshi', placeId: 'eat:Ramen Hoshi', indoors: true, optionId: null }); pos = S.workPos(); };
  const setOff = (c) => { set({ state: 'walking', kind: 'meet', place: c.where.name, placeId: c.where.placeId || null, optionId: `meet:${c.id}` }); };
  const arrive = (c) => { set({ state: 'activity', kind: 'meet', place: c.where.name, placeId: c.where.placeId || null, optionId: `meet:${c.id}` }); pos = c.where.pos || pos; social.begin({ id: `meet:${c.id}` }, ctx()); };
  return { life, social, S, lines, events, ctx, advance, at, talk, act, goHome, goWork, setOff, arrive, mind, setPos: (p) => { pos = p; }, get t() { return t; }, set t(v) { t = v; } };
}
// the next day (≥ from) on which he works and pid works too (not their day off)
function bothWork(W, pid, from = dayOf(W.t) + 1) {
  const sch = W.S.st.inner[pid]?.schedule || W.S.scheduleOf(pid);
  for (let d = from; d < from + 14; d++) if (!OFF.includes(d % 7) && !sch.daysOff.includes(d % 7)) return d;
  return null;
}
const lastLine = (W, rx) => [...W.lines].reverse().find((l) => rx.test(l));
const free = (W, pid, t) => ['free', 'home'].includes(whereabouts(W.S, pid, t).state);
const heFree = (W, t, c = null) => !busyAt(W.S, 'takeshi', t, c || W.S.st.commitments.open.find((x) => Math.abs(x.when.t - t) < 0.01) || null);

// ---------------------------------------------------------------- 1. a vague plan gets a real, shared time
{
  const W = world('vague');
  const d = bothWork(W, 'n67'); W.at(d, 12.3); W.goWork();
  const r = W.talk('n67', [[true, "Let's grab a bite later?"], [false, 'Sure, see you then!']]);
  const c = r.made[0];
  ok(c && !c.when.vague, `"a bite later" with Takumi on a shared workday → a fixed time, not "(roughly)" (${c && hourOf(c.when.t)})`);
  ok(c && free(W, 'n67', c.when.t) && free(W, 'n67', c.when.t + c.minutes / 60 - 0.01) && heFree(W, c.when.t), 'Takumi and he are both free for the whole meal');
  ok(c && hourOf(c.when.t) >= 21 && hourOf(c.when.t) + c.minutes / 60 <= 22.5, `after Takumi's shift (to 21:00) and the walk over, before the izakaya closes and his bedtime (${c && hourOf(c.when.t)})`);
  const l = lastLine(W, /^\[people\] promise: a bite to eat with Takumi/);
  ok(l && !/roughly/.test(l) && /no time was said: the first time both are free — Takumi works until 21:00/.test(l), `the promise line says why: ${l}`);
  ok(c?.when.fitted?.asked && c.when.fitted.moved && !c.when.fitted.say, 'fitted (a vague time is nobody\'s clash: nothing to say in the talk)');
}

// ---------------------------------------------------------------- 2. a time that was said
{
  // clashes with Lena's shift: moved, with the reason, and her line for the same conversation
  const W = world('clash');
  const d = bothWork(W, 'n6'); W.at(d, 11.2); W.goWork();
  const made = applyLLMPlans(W.S, [{ quote: 'Coffee at Komorebi at 14:30?', what: 'coffee', when: 'at 14:30', where: 'Kissa Komorebi', agreed: true }], { with: 'n6', lines: [{ me: true, text: 'Coffee at Komorebi at 14:30?' }, { me: false, text: 'Sounds good!' }], t: W.t, ev: 'e-llm' }, W.ctx());
  const c = made[0];
  ok(c && c.when.fitted?.moved && Math.abs(hourOf(c.when.fitted.from) - 14.5) < 0.01, `"coffee at 14:30" with Lena on shift: moved (from ${c && hourOf(c.when.fitted?.from)} to ${c && hourOf(c.when.t)})`);
  ok(c && free(W, 'n6', c.when.t) && heFree(W, c.when.t), 'to a time both are free');
  ok(/working until 21:00/.test(c?.when.fitted?.say || '') && c.when.fitted.sayBy === 'n6', `Lena says so in the same conversation: “${c?.when.fitted?.say}”`);
  const l = lastLine(W, /^\[people\] promise: coffee with Lena/);
  ok(l && /14:30 didn't work: Lena works until 21:00\)/.test(l), `promise line: ${l}`);
  ok(c && dayOf(c.when.t) === d && c.where.placeId === 'eat:Izakaya Tsuki', `the same evening, at a place open then (${c?.where.name}: Kissa Komorebi closes at 20:00)`);

  // a time that fits is kept as said, no note
  const K = world('keep');
  const sch = K.S.st.inner.n35.schedule;
  let dk = dayOf(K.t) + 1; while (!sch.daysOff.includes(dk % 7)) dk++;
  const hk = OFF.includes(dk % 7) ? 14 : 18;
  K.at(dk, 10.5);
  const rk = K.talk('n35', [[false, `Walk by the river at ${hk}:00?`], [true, 'Sure, see you there.']]);
  const ck = rk.made[0];
  ok(ck && Math.abs(hourOf(ck.when.t) - hk) < 0.01 && !ck.when.fitted, `on Omar's day off, "a walk at 14:00" is kept as said (${ck && `${dayOf(ck.when.t) - dk}d ${hourOf(ck.when.t)}`}: ${ck?.when.fitted?.why})`);
  ok(new RegExp(`promise: a walk with Omar, \\w+ ${hk}:00 at the river$`).test(lastLine(K, /promise: a walk with Omar/) || ''), 'its promise line is the usual one');

  // his own shift: moved, and he is the one who says so
  const H = world('his');
  const o35 = H.S.st.inner.n35.schedule;
  let dh = dayOf(H.t) + 2; while ((OFF.includes(dh % 7) || !o35.daysOff.includes(dh % 7)) && dh < dayOf(H.t) + 60) dh++;
  H.at(dh - 1, 18);
  const rh = H.talk('n35', [[false, 'Coffee tomorrow at 10:00?'], [true, 'Sure.']]);
  const ch = rh.made[0];
  ch.when.fitted && void 0;
  ok(ch && ch.when.fitted?.moved && heFree(H, ch.when.t) && hourOf(ch.when.t) >= SHIFT[1], `"tomorrow at 10:00" on his workday → after his shift (${ch && hourOf(ch.when.t)}; ${ch?.when.fitted?.why})`);
  ok(ch && /he works until 16:00/.test(ch.when.fitted?.why || '') && ch.when.fitted.sayBy === 'takeshi' && /at work till 16:00/.test(ch.when.fitted.say), `he says it: “${ch?.when.fitted?.say}”`);

  // no double booking: a second plan at the same time moves off the first
  const B = world('double');
  let db = dayOf(B.t) + 1; const s6 = B.S.st.inner.n6.schedule, s35 = B.S.st.inner.n35.schedule;
  while (!(s6.daysOff.includes(db % 7) && s35.daysOff.includes(db % 7)) && db < dayOf(B.t) + 30) db++;
  const both = s6.daysOff.includes(db % 7) && s35.daysOff.includes(db % 7);
  if (!both) { db = dayOf(B.t) + 1; while (OFF.includes(db % 7)) db++; }
  B.at(db, 9);
  const hr = both ? 16 : 22;
  const c1 = B.talk('n6', [[false, `Coffee at ${hr}:00?`], [true, 'Sure!']]).made[0];
  const c2 = B.talk('n35', [[false, `Walk by the river at ${hr}:00?`], [true, 'Yeah, sounds good.']]).made[0];
  ok(c1 && c2 && Math.abs(c1.when.t - c2.when.t) >= 1, `coffee with Lena and a walk with Omar at the same hour: the second moves (${c1 && hourOf(c1.when.t)} / ${c2 && hourOf(c2.when.t)}: ${c2?.when.fitted?.why || 'kept'})`);
  ok(!c2?.when.fitted?.moved || /already has coffee with Lena|it's too late|past his bedtime|closed|works until/.test(c2.when.fitted.why || ''), `the reason names the clash (${c2?.when.fitted?.why})`);
}

// ---------------------------------------------------------------- no time at all: called off now, with the reason
{
  const W = world('unfit'); W.at(dayOf(W.t) + 1, 12);
  const r = W.talk('p:keiko moriyama', [[true, "Let's grab a coffee tomorrow?"], [false, 'Sure!']]);
  const c = r.made[0], rec = c && W.S.st.commitments.recent.find((x) => x.id === c.id);
  ok(!c || (rec?.status === 'cancelled' && /^no time both could keep \(Keiko lives in Nagoya\)$/.test(rec.reason)), `a plan nobody can keep (Keiko is in Nagoya) is called off at once: ${rec?.reason || 'not made'}`);
  ok(!W.S.st.commitments.open.some((x) => x.who.includes('p:keiko moriyama')), 'nothing left open to fail hours later');
}

// ---------------------------------------------------------------- 3 + 4. attendance, late arrival, a no-show's cause
{
  // he sets out when the option appears and arrives late: they wait; kept
  const W = world('late');
  const d = bothWork(W, 'n35'); W.at(d, 12); W.goWork();
  const c = W.talk('n35', [[true, 'Walk by the river after work?'], [false, 'Sure, after my shift.']]).made[0];
  ok(c && free(W, 'n35', c.when.t - 0.5) && free(W, 'n35', c.when.t + 0.8) && heFree(W, c.when.t) && (dayOf(c.when.t) > d || hourOf(c.when.t) >= 21), `"after work" / "after my shift" with Omar → after his shift too, and the walk to the river for both (${c && `${dayOf(c.when.t) - d}d ${hourOf(c.when.t)}`}: ${c?.when.fitted?.why})`);
  c.npc.n35 = { decision: 'honour', reason: null, at: W.t, ev: null, present: false };   // he means to come (decide() is tested elsewhere)
  W.at(dayOf(c.when.t), Math.min(hourOf(c.when.t) - 4, SHIFT[1])); W.goHome();
  let offeredAt = null;
  W.advance(c.when.t - W.t - 1.5, (t) => { if (offeredAt == null && W.social.options(W.ctx()).some((o) => o.id === `meet:${c.id}`)) offeredAt = t; });
  ok(offeredAt != null && c.when.t - offeredAt >= 1.5 - 1e-6, `the meet option is offered from when he must set out (${offeredAt != null ? (c.when.t - offeredAt).toFixed(2) : '—'} h ahead; the river is a long walk from home)`);
  const opt = W.social.options(W.ctx()).find((o) => o.id === `meet:${c.id}`);
  ok(opt?.urgency === 1 && opt.promised, 'and it presses (urgency 1, a promise)');
  W.setOff(c);   // late: an hour and a half before, with a long walk ahead
  W.advance(c.when.t + c.when.window + 0.5 - W.t);
  ok(c.status === 'open', 'still on his way after the window: Omar keeps waiting');
  const late = W.S.st.phone.messages.find((m) => m.from === 'takeshi' && m.to === 'n35' && /^Running late, sorry — I'll be there around \d\d:\d\d\.$/.test(m.text));
  ok(!!late && c.he.eta > c.when.t, `he sends word when he sets out late: “${late?.text}”`);
  W.arrive(c); W.advance(0.1);
  const kept = W.S.st.commitments.recent.find((x) => x.id === c.id);
  ok(kept?.status === 'kept' && /a little late/.test(kept.reason), `kept, late (${kept?.status}: ${kept?.reason})`);
  ok(!W.lines.some((l) => /Omar waited at the river/.test(l)), 'no "waited; Takeshi never came"');

  // he never goes: why is on record (commitment, line, action stats)
  const N = world('noshow');
  const dn = bothWork(N, 'n67'); N.at(dn, 12); N.goWork();
  const r = N.talk('n67', [[false, 'Takoyaki later, yo?'], [true, 'Sure, sounds good.']]);
  const cn = r.made[0], meet = r.acts.find((a) => a.type === 'meet');
  N.at(dn, SHIFT[1]); N.goHome();
  N.advance(cn.when.t + cn.when.window + 0.2 - N.t, () => N.social.options(N.ctx()));
  const rec = N.S.st.commitments.recent.find((x) => x.id === cn.id);
  ok(rec?.status === 'missed' && /he did not come \(he was at home instead\)/.test(rec.reason), `his no-show has a cause: ${rec?.reason}`);
  ok(N.lines.some((l) => /^\[people\] Takeshi missed takoyaki with Takumi: he was at home instead$/.test(l)), '[people] Takeshi missed takoyaki with Takumi: he was at home instead');
  const ar = N.S.st.actions.recent.find((x) => x.id === meet?.id);
  ok(ar?.status === 'failed' && /he did not come/.test(ar.reason || ''), `the 'meet' action's failure carries the reason (${ar?.reason})`);
  ok(Object.keys(N.S.st.actions.byType.meet?.why || {}).some((k) => /he was at home instead/.test(k)), `and its stats do: ${JSON.stringify(N.S.st.actions.byType.meet?.why)}`);
  ok(Object.keys(N.S.st.commitments.stats.byCause || {}).some((k) => /at home instead/.test(k)), 'commitment stats keep the cause');

  // at work when it was due (an extra shift he took): that is the cause
  const X = world('work');
  const dx = bothWork(X, 'n6'); X.at(dx, 12); X.goWork();
  const cx = X.talk('n6', [[false, 'Coffee after we close?'], [true, 'Sure.']]).made[0];
  cx.npc.n6 = { decision: 'honour', reason: null, at: X.t, ev: null, present: false };
  X.at(dx, 17); X.act.kind = 'library'; X.act.place = 'City Library'; X.act.placeId = 'library'; X.act.state = 'indoors'; X.setPos({ x: 20, z: -120 });
  X.advance(cx.when.t + cx.when.window + 0.2 - X.t, () => X.social.options(X.ctx()));
  const rx = X.S.st.commitments.recent.find((x) => x.id === cx.id);
  ok(/he was at the library \(City Library\) instead/.test(rx?.reason || ''), `reading at the library when it was due → that is the cause (${rx?.reason})`);
}

// ---------------------------------------------------------------- at his own home; a place too far to walk to
{
  const W = world('home'); const d = bothWork(W, 'n67'); W.at(d, 12); W.goWork();
  const r = W.talk('n67', [[false, "I'll bring some easy udon soup after my shift."], [true, 'That would be great, thanks Takumi.']]);
  const c = W.S.st.commitments.open.find((x) => x.action?.rec === r.acts.find((a) => a.type === 'bring')?.id);
  ok(c && c.where.home === 'takeshi' && free(W, 'n67', c.when.t), `udon from Takumi: at his home when Takumi is off (${c && hourOf(c.when.t)})`);
  if (c) {
    c.npc.n67 = { decision: 'honour', reason: null, at: W.t, ev: null, present: false };
    W.at(dayOf(c.when.t), hourOf(c.when.t) - 0.2); W.arrive(c); W.set && void 0;
    W.advance(0.4);
    const rec = W.S.st.commitments.recent.find((x) => x.id === c.id);
    ok(rec?.status === 'kept' && !/left at his door/.test(rec.reason), `he is home for it (the 'meet' activity at home counts): ${rec?.status} — ${rec?.reason}`);
  }
  const g = W.talk('n35', [[false, 'I can help you carry the groceries after work.'], [true, "Thanks, that'd be great."]]).acts.find((a) => a.type === 'help');
  ok(g?.status === 'infeasible' && /Marukō Supermarket is ~\d+ h away for him/.test(g.reason), `groceries at a supermarket hours away on foot: not arranged (${g?.reason})`);
}

// ---------------------------------------------------------------- 5. they don't come: their own cause, word afterwards
{
  const W = world('they');
  const reasons = [];
  let sorry = 0, day = dayOf(W.t) + 1;
  for (const pid of ['n6', 'n35', 'n67', 'p:mr. sato']) {
    W.at(day, 12); W.goWork();
    const c = W.talk(pid, [[true, 'A bite to eat later?'], [false, 'Sure!']]).made[0];
    if (!c) continue;
    c.npc[pid] = { decision: 'break', reason: 'forgot', at: W.t, ev: null, present: false, notice: false };
    W.advance(c.when.t - W.t - 0.05); W.arrive(c); W.advance(c.when.window + 0.2);
    const r = W.S.st.commitments.recent.find((x) => x.id === c.id);
    reasons.push(r?.reason);
    W.advance(2.5);
    sorry += W.S.st.phone.messages.filter((m) => m.from === pid && /forgot about a bite to eat/.test(m.text)).length;
    W.goHome(); day++;
  }
  ok(reasons.length === 4 && reasons.every((x) => /: forgot$/.test(x || '')), `their no-show has their cause (${reasons.join(' | ')})`);
  ok(W.lines.filter((l) => /^\[people\] Takeshi waited at .+; \w+\.? ?\w* never came$/.test(l)).length >= 4, 'the existing "Takeshi waited …; X never came" line is unchanged');
  ok(sorry >= 1, `someone who forgot sends word afterwards (${sorry} of 4: "I'm so sorry — I completely forgot about …")`);
}

// ---------------------------------------------------------------- rain: a walk goes indoors rather than off
{
  let moved = 0, off = 0, n = 0;
  for (let k = 0; k < 6; k++) {
    const W = world(`rain${k}`); const d = bothWork(W, 'n35', dayOf(W.t) + 1 + k); W.at(d, 12); W.goWork();
    const c = W.talk('n35', [[true, "Let's take a walk by the river later?"], [false, 'Sure!']]).made[0];
    if (!c) continue; n++;
    W.S.weatherAt = () => 'rain';
    W.advance(c.when.t - W.t - 0.5);
    if (c.what === 'tea' && /instead of a walk/.test(c.label) && !c.outdoor) moved++;
    else if (W.S.st.commitments.recent.some((x) => x.id === c.id && /rain/.test(x.reason || ''))) off++;
  }
  ok(n >= 4 && moved >= 1 && moved + off <= n, `in the rain a walk becomes tea indoors (${moved} of ${n}; ${off} called off, the rest kept the walk)`);
}

// ---------------------------------------------------------------- 6. pronouns in "I'll let you know" / "I'll tell him"
{
  const W = world('pron'); W.at(dayOf(W.t) + 1, 12);
  const det = (s) => ACTIONS.passOn.detect(s);
  ok(!det("The scooter's still broken, though. My feet are dead today, so I'll let you handle it."), '"I\'ll let you handle it" passes nothing on (the live a1906-2)');
  ok(det("I'll let you know tomorrow.")?.targetWord === 'you', '"I\'ll let you know" is a passOn to "you"');
  const a = W.talk('n35', [[true, "I'll let you know how the ankle is tomorrow."], [false, 'Thanks, Takeshi.']]).acts.find((x) => x.type === 'passOn');
  ok(a && a.status !== 'infeasible' && a.args?.target === 'n35', `"you" from him is Omar, the person he's talking to (${a?.status}: ${a?.reason || a?.args?.target})`);
  const b = W.talk('n6', [[false, 'Mr. Sato was asking how you are.'], [true, "Ah. I'll tell him I'm fine."], [false, 'Good.']]).acts.find((x) => x.type === 'passOn');
  ok(b && b.status !== 'infeasible' && b.args?.target === 'p:mr. sato', `"him" is the person named just before: Mr. Sato (${b?.status}: ${b?.reason || b?.args?.target})`);
  const e = W.talk('n67', [[false, "I'll let you know if the shop needs you Sunday."], [true, 'Okay.']]).acts.find((x) => x.type === 'passOn');
  ok(!e || !/nobody in the registry/.test(e.reason || ''), `"you" from them is never "nobody in the registry" (${e?.status}: ${e?.reason})`);
  const f = W.talk('n35', [[false, "Rest up, and I'll let Bob know you're okay."], [true, 'Thanks.']]).acts.find((x) => x.type === 'passOn');
  ok(f?.status === 'infeasible' && /"Bob" is nobody in the registry/.test(f.reason), 'a name that is nobody is still nobody');
}

// ---------------------------------------------------------------- 7. a month of plans: they happen
function month(tag) {
  const W = world(tag);
  const people = ['n6', 'n35', 'n67', 'p:mr. sato'];
  const says = [
    [[true, "Let's grab a bite later?"], [false, 'Sure, see you then!']],
    [[false, 'Coffee after we close?'], [true, 'Sure.']],
    [[true, 'Walk by the river after work?'], [false, 'Yeah, sounds good.']],
    [[false, 'Takoyaki tomorrow at 14:00?'], [true, 'Sounds good.']],
    [[true, 'Tea at 15:30?'], [false, 'Okay, see you.']],
    [[false, 'A drink tonight?'], [true, 'Sure thing.']],
  ];
  let made = 0, moved = 0, n = 0;
  const d0 = dayOf(W.t) + 1;
  // he goes when the option comes up (as the Mind does), unless at work
  const live = (until) => {
    while (W.t < until) {
      W.advance(0.05);
      const h = hourOf(W.t), atWork = !OFF.includes(dayOf(W.t) % 7) && h >= SHIFT[0] && h < SHIFT[1];
      if (W.act.kind === 'work' && !atWork) W.goHome();
      if (W.act.kind === 'home' && atWork && !W.act.optionId) W.goWork();
      for (const c of W.S.st.commitments.open) {
        if (W.act.optionId === `meet:${c.id}`) { if (W.act.state === 'walking' && W.t >= c.when.t - 0.1) W.arrive(c); continue; }
        if (atWork || W.act.optionId) continue;
        if (W.social.options(W.ctx()).some((o) => o.id === `meet:${c.id}`)) W.setOff(c);
      }
      if (W.act.kind === 'meet' && !W.S.st.commitments.open.some((c) => W.act.optionId === `meet:${c.id}`)) W.goHome();
      n++;
    }
  };
  for (let k = 0; k < 24; k++) {
    const day = d0 + k;
    live((day - 1) * 24 + 11 + (k % 3));
    const pid = people[k % people.length];
    const r = W.talk(pid, says[k % says.length]);
    for (const c of r.made) { made++; if (c.when.fitted?.moved) moved++; }
  }
  live(W.t + 30);
  const cs = W.S.st.commitments, s = cs.stats;
  return { W, made, moved, kept: s.kept || 0, missed: s.missed || 0, cancelled: s.cancelled || 0, recent: cs.recent, lines: W.lines, events: W.events };
}
{
  const M = month('month');
  const closed = M.kept + M.missed + M.cancelled;
  const shiftCancels = M.lines.filter((l) => /on shift then/.test(l)).length;
  if (process.env.VERBOSE) for (const r of M.recent.filter((x) => x.status !== "kept")) console.log("    not kept:", r.label, r.who.join(","), r.status, r.reason);
  console.log(`  month: ${M.made} plans (${M.moved} moved to a shared free time) → kept ${M.kept}, missed ${M.missed}, cancelled ${M.cancelled}`);
  ok(closed >= 18 && M.kept / closed >= 0.7, `≥ 70 % of the plans happen (${M.kept}/${closed})`);
  ok(shiftCancels === 0, `no "on shift then" cancellation of a time the system chose (${shiftCancels})`);
  const bad = M.recent.filter((r) => r.status !== 'kept' && !/forgot|sick|better offer|rain|away|took|hospital|absent|he did not come \(.+\)|moved away|lapsed|: .+/.test(r.reason || ''));
  ok(bad.length === 0, `every plan that didn't happen has a cause on record (${bad.map((r) => r.reason).join(' | ') || 'all'})`);
  ok(!M.lines.some((l) => /promise: .*\(roughly\)/.test(l) && !/no time found/.test(l)), 'no "(roughly)" promise where a shared time exists');
  // 8. determinism
  const M2 = month('month2');
  ok(JSON.stringify(M.events.map((e) => [e.type, e.t, e.text])) === JSON.stringify(M2.events.map((e) => [e.type, e.t, e.text])), 'the same inputs give the same events');
}

// ---------------------------------------------------------------- the search itself
{
  const W = world('search'); const d = bothWork(W, 'n6'); W.at(d, 9);
  const where = { placeId: 'cafe:Kissa Komorebi', name: 'Kissa Komorebi', kind: 'cafe', pos: { x: -80.7, z: -3.9 } };
  const r = fitSlot(W.S, { who: ['takeshi', 'n6'], durH: 0.6, when: { t: (d - 1) * 24 + 14.5, key: 'clock', vague: false }, where, now: W.t });
  ok(r.t == null || hourOf(r.t) < 20 || dayOf(r.t) > d, `a café that closes at 20:00 and Lena off at 21:00: not that evening at the café (${r.t && `${dayOf(r.t) - d}d ${hourOf(r.t)}`})`);
  ok(r.moved && /Lena works until 21:00|Kissa Komorebi is closed|he works until 16:00/.test(r.moved.why), `the clash named (${r.moved?.why})`);
}

console.log(`meetings.test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
