// node server/life/test/scooter-repair.test.mjs
// The broken scooter as a caused, reachable errand (home) and conversations that turn into actions (social/actions.mjs):
//   1. a scooter broken for weeks presses: the phone option carries a growing urgency; phoning Kazuo books a dated van
//      pickup; he fetches it; parts; ready; collected on a dry day and paid; it rides again
//   2. "Want to look at the scooter?" — "Yeah" with Omar: a real commitment at his home; kept → Omar looks: an engine is
//      beyond him (advice, the errand presses harder); a puncture he patches (a real fix, in the possession's history)
//   3. a thank-you for something that never happened proposes nothing; Kazuo offering his van books the pickup
//   4. pushing it round is on foot only (never the tram), and only from where the scooter stands
// Deterministic (seeded rng only); no LLM.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createHome } from '../home/index.mjs';
import { createSocial } from '../social/index.mjs';
import { extractActions, runAction } from '../social/actions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOWN = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
const REAL = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'takeshi-state-20261229.json'), 'utf8'));
const MIND = REAL.mind;
let pass = 0, fail = 0;
const ok = (c, m) => { try { assert.ok(c, m); pass++; } catch (e) { fail++; console.log(`  ✗ ${m}`); } };

function world(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `scooter-${tag}-`));
  const lines = [];
  const life = createLife({ dir, seed: 'takeshi', town: TOWN, log: (l) => lines.push(l) });
  const mind = JSON.parse(JSON.stringify(MIND));
  const social = createSocial(life.deps({ mindView: () => mind }));
  const home = createHome(life.deps({ mindView: () => mind }));
  life.hub.register(social); life.hub.register(home);
  let t = MIND.lastT;
  const act = { state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true };
  const weather = { label: 'clear', state: 'clear', tempC: 15 };
  const ctx = () => ({ t, dt: 0.05, weather, activity: act, needs: { energy: 0.7 }, body: { energy: 0.7 }, wallet: 500000, mind });
  social.load(null, ctx()); home.load(null, ctx());
  const S = home._state();
  const events = [];
  life.events.on((ev) => { events.push(ev); for (const m of [social, home]) m.onEvent?.(ev, ctx()); });
  const advance = (h) => { const end = t + h; while (t < end - 1e-9) { t = Math.min(end, t + 0.05); social.tick(ctx()); home.tick(ctx()); } };
  const at = (hour) => { const d = Math.floor(t / 24); let nt = d * 24 + hour; if (nt <= t) nt += 24; advance(nt - t); };
  const run = (o) => { const b = home.begin(o, ctx()); if (!b) return false; advance(b.minutes / 60); home.end(o, ctx()); return true; };
  return { life, social, home, S, lines, events, ctx, advance, at, run, act, weather, get t() { return t; }, set t(v) { t = v; } };
}
const breakIt = (W, what, daysAgo) => { const sc = W.S.scooter; sc.broken = { what, since: W.t - 24 * daysAgo, at: 'home', ev: 'e-test-break' }; sc.at = 'home'; };

// ---------------------------------------------------------------- 1. phone → van → parts → ready → collected
{
  const W = world('phone');
  breakIt(W, 'engine', 20);
  W.at(10.5);                                   // a morning (the workshop opens at 9)
  while (new Date(Date.UTC(2023, 3, 3) + (Math.floor(W.t / 24)) * 864e5).getUTCDay() === 0) W.advance(24);   // not a Sunday
  const o = W.home.options(W.ctx()).find((x) => x.id === 'phone:workshop');
  ok(!!o, 'a scooter broken for 20 days: "phone the workshop" is offered at home');
  ok(o && o.urgency >= 1, `…as a pressing duty (urgency ${o?.urgency})`);
  const fresh = world('fresh'); breakIt(fresh, 'engine', 1); fresh.at(10.5);
  const o1 = fresh.home.options(fresh.ctx()).find((x) => x.id === 'phone:workshop');
  ok(o1 && o1.urgency < o.urgency, `broken a day: less pressing (${o1?.urgency} < ${o?.urgency})`);
  ok(W.run(o), 'the call goes through');
  const arr = W.events.find((e) => e.type === 'scooterPickupArranged');
  ok(!!arr && arr.causes.includes('e-test-break'), 'a dated van pickup, caused by the breakdown');
  ok(!W.home.options(W.ctx()).some((x) => x.id === 'phone:workshop'), 'no second call once it is arranged');
  ok(W.lines.some((l) => /\[home\] Kazuo will come by with his van/.test(l)), 'log: [home] Kazuo will come by with his van …');
  W.advance(Math.max(0.1, W.S.scooter.errand.pickup?.t - W.t + 0.1 || 30));
  const fetched = W.events.find((e) => e.type === 'scooterFetched');
  ok(!!fetched && fetched.causes.includes(arr.id), 'Kazuo fetches it (caused by the arrangement)');
  ok(W.S.scooter.at === 'workshop' && W.S.scooter.broken?.jobs?.some((j) => j.job === 'engine repair'), 'at the workshop with an engine repair quoted');
  W.advance(24 * 5);
  ok(W.S.scooter.broken?.ready, 'ready after the parts came');
  // collection: at the workshop, dry
  W.act.kind = 'errand'; W.act.place = "Kazuo's workshop"; W.act.placeId = 'workshop:kazuo';
  W.at(11);
  const c = W.home.options(W.ctx()).find((x) => x.id === 'collect:scooter');
  ok(!!c && c.urgency >= 1, 'collect the scooter: a duty once it is ready');
  W.weather.state = 'rain'; W.weather.label = 'rain';
  ok(!W.home.options(W.ctx()).some((x) => x.id === 'collect:scooter'), 'not collected in the rain (it is to be ridden home)');
  W.weather.state = 'clear'; W.weather.label = 'clear';
  ok(W.run(c), 'collected');
  ok(!W.S.scooter.broken && W.home.scooterUsable(), 'repaired and usable');
  const svc = W.events.find((e) => e.type === 'scooterServiced');
  ok(!!svc && svc.effects.jobs.some((j) => j.job === 'pickup (van)'), 'the bill includes the van run');
  const rec = W.home.repairRecord('scooter');
  ok(rec.fixes.some((f) => /^serviced/.test(f.what) && f.by === 'p:kazuo tanaka'), 'the repair record says Kazuo did it');
  ok(!W.S.poss.find((p) => p.id === 'scooter').history.some((h) => /teleport/.test(h.what)), 'history is sane');
}

// ---------------------------------------------------------------- 2. a conversation with Omar becomes a visit
{
  const W = world('omar');
  breakIt(W, 'engine', 10);
  W.at(11.3);
  const S = W.social._S;
  const before = W.home.options(W.ctx()).find((x) => x.id === 'phone:workshop')?.urgency ?? 0;
  const acts = extractActions(S, { with: 'n35', t: W.t, ev: 'e-chat-1', lines: [
    { me: true, text: 'Rain finally stopped. Want to look at the scooter soon?' },
    { me: false, text: "Yeah, scooter ride sounds good. Let's check the rain." }] }, W.ctx());
  ok(acts.length === 1 && acts[0].type === 'scooterHelp' && acts[0].status === 'scheduled', `"want to look at the scooter?" — "yeah": scheduled (${JSON.stringify(acts.map((a) => a.status))})`);
  const cm = S.st.commitments.open.find((x) => x.action?.type === 'scooterHelp');
  ok(!!cm && cm.where.home === 'takeshi' && cm.who.includes('n35'), 'a commitment with Omar at his home, where the scooter is');
  ok(cm && cm.origin === 'e-chat-1', 'caused by the conversation');
  const r = runAction(S, cm, 'e-joint-1', W.t + 5);
  ok(r?.done && !r.fixed, 'kept: Omar looks, but an engine is beyond a cook');
  const look = W.events.find((e) => e.type === 'scooterLookedAt');
  ok(!!look && look.causes.includes('e-joint-1') && look.effects.advice === 'workshop', 'a real event: it needs the workshop');
  ok(W.S.scooter.broken?.what === 'engine', 'the scooter is still broken (nothing invented)');
  const after = W.home.options(W.ctx()).find((x) => x.id === 'phone:workshop')?.urgency ?? 0;
  ok(after > before, `his advice makes the errand press harder (${before} → ${after})`);
  // a puncture Omar can patch
  const P = world('puncture'); breakIt(P, 'puncture', 3); P.at(18);
  const PS = P.social._S;
  extractActions(PS, { with: 'n35', t: P.t, ev: 'e-chat-2', lines: [
    { me: false, text: "I can take a look at that flat tyre on your scooter tomorrow, if you want." },
    { me: true, text: 'Sure, thanks Omar.' }] }, P.ctx());
  const pc = PS.st.commitments.open.find((x) => x.action?.type === 'scooterHelp');
  ok(!!pc, 'Omar offers to look at the flat: a commitment');
  const pr = pc && runAction(PS, pc, 'e-joint-2', P.t + 20);
  ok(pr?.fixed && !P.S.scooter.broken, 'he patches the puncture: the scooter rides again');
  ok(P.home.repairRecord('scooter').fixes.some((f) => f.by === 'n35' && f.fixed), 'the repair record says Omar fixed it');
}

// ---------------------------------------------------------------- 3. thanks for nothing; Kazuo's van from a chat
{
  const W = world('thanks');
  breakIt(W, 'engine', 30); W.at(12);
  const S = W.social._S;
  const a = extractActions(S, { with: 'n35', t: W.t, lines: [
    { me: true, text: 'Hey Omar, thanks again for fixing my scooter. My ankle is giving me trouble.' },
    { me: false, text: 'Sure thing, take it easy.' }] }, W.ctx());
  ok(a.length === 0 && !S.st.commitments.open.some((x) => x.action), 'a thank-you for a repair that never happened proposes nothing');
  const k = extractActions(S, { with: 'p:kazuo tanaka', t: W.t, ev: 'e-chat-k', lines: [
    { me: false, text: "I can come by with the van and pick it up tomorrow morning." },
    { me: true, text: 'That would be great, thanks Kazuo.' }] }, W.ctx());
  ok(k.length === 1 && k[0].type === 'arrangeRepair' && ['scheduled', 'done'].includes(k[0].status), `Kazuo offers his van: scheduled (${JSON.stringify(k)})`);
  const e = W.events.find((x) => x.type === 'scooterPickupArranged');
  ok(!!e && e.causes.includes('e-chat-k') && e.effects.via === 'chat', 'the pickup is a real event caused by the chat');
  const none = world('fine'); none.at(12);
  const n = extractActions(none.social._S, { with: 'n35', t: none.t, lines: [
    { me: true, text: 'Want to look at my scooter after work?' }, { me: false, text: 'Sure!' }] }, none.ctx());
  ok(n.length === 1 && n[0].status === 'infeasible', 'validated against the world: a scooter that works needs no look');
}

// ---------------------------------------------------------------- 4. pushing it: on foot, from where it stands
{
  const W = world('push');
  breakIt(W, 'brakes', 9); W.at(10);
  const bodyMod = { name: 'body', constraints: () => ({ speedMul: 0.95, canLift: true }) };
  W.life.hub.register(bodyMod);
  const opts = W.home.options(W.ctx());
  const push = opts.find((x) => x.id === 'repair:scooter');
  ok(!!push && push.walkOnly === true && /^Push the scooter/.test(push.label), 'at home with good legs: push it round (walk only)');
  W.act.kind = 'work'; W.act.place = 'Ramen Hoshi'; W.act.placeId = 'eat:Ramen Hoshi';
  ok(!W.home.options(W.ctx()).some((x) => x.id === 'repair:scooter'), 'not from work: the scooter is at home');
  const sore = world('sore'); breakIt(sore, 'brakes', 9); sore.at(10);
  sore.life.hub.register({ name: 'body', constraints: () => ({ speedMul: 0.6, canLift: true }) });
  ok(!sore.home.options(sore.ctx()).some((x) => x.id === 'repair:scooter') && sore.home.options(sore.ctx()).some((x) => x.id === 'phone:workshop'), 'a sore ankle: no pushing; he phones instead');
}

// ---------------------------------------------------------------- determinism
{
  const runOnce = () => { const W = world('det'); breakIt(W, 'engine', 12); W.at(10.2); const o = W.home.options(W.ctx()).find((x) => x.id === 'phone:workshop'); if (o) W.run(o); W.advance(24 * 6); return W.events.map((e) => `${e.type}|${e.t}`).join('\n'); };
  ok(runOnce() === runOnce(), 'same inputs → the same event stream');
}

console.log(`\nscooter-repair.test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
