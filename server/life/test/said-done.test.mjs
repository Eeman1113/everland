// node server/life/test/said-done.test.mjs
// Said → done (social/actions.mjs): what people say they will do becomes a typed proposal, checked against the world,
// scheduled and carried out as real events through the owning modules (home, economy, body, social), or cancelled with
// its reason. Lines are the real ones from his log (2026-12-29 … 2027-01-02) where there are any.
//   1. the registry: schemas, detection on real lines, feasibility (what he has, who can be reached, who is sick, whether
//      a call makes sense, money), downgrades (no car → walk; Kazuo + scooter → arrangeRepair; no phone → a visit)
//   2. execution: udon soup brought round (and left at the door when he is out), an umbrella lent in the moment and
//      given back, help with the chores, cooking together, a call to check on him, "I'll let Mom know", his treat
//      (a real payment), the clinic visit with a friend
//   3. broken promises: the actor falls sick → cancelled, he is told (LINE), his feeling drops; his own "I'll call you
//      tonight" never kept → their trust in him drops
//   4. claims: "Omar brought me soup", "thanks again for that melon", "Lena lent me her umbrella", "Omar dropped by"
//      are corrected with no deed on record and accepted with one; plans and negations are left alone
//   5. the chat's "thinking:" text goes through the gate (purpose 'thought': certain rules only, never queued for the LLM)
//   6. determinism: the same inputs give byte-identical event streams
// Deterministic (seeded rng only); no LLM.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createHome } from '../home/index.mjs';
import { createSocial } from '../social/index.mjs';
import { createMemory } from '../memory/index.mjs';
import { createGrounding } from '../memory/grounding.mjs';
import { extractActions, runAction, checkSchema, ACTIONS, judgeClaims } from '../social/actions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOWN = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'town.json'), 'utf8'));
const MIND = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'takeshi-state-20261229.json'), 'utf8')).mind;
let pass = 0, fail = 0;
const ok = (c, m) => { try { assert.ok(c, m); pass++; if (process.env.VERBOSE) console.log(`  ✓ ${m}`); } catch { fail++; console.log(`  ✗ ${m}`); } };
const TMP = [];
process.on('exit', () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });

function world(tag, { memory = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `said-${tag}-`)); TMP.push(dir);
  const lines = [];
  const life = createLife({ dir, seed: 'takeshi', town: TOWN, log: (l) => lines.push(l) });
  const mind = JSON.parse(JSON.stringify(MIND));
  const social = createSocial(life.deps({ mindView: () => mind }));
  const home = createHome(life.deps({ mindView: () => mind }));
  const paid = [];
  const economy = { name: 'economy', pay: (amount, meta = {}) => { paid.push({ amount, ...meta }); mind.wallet -= amount; return { ok: true, id: `pay${paid.length}` }; }, ledgerRows: () => [] };
  const clinic = [];
  let unwell = true;
  const body = { name: 'body', constraints: () => ({ speedMul: 0.8 }), options: () => (unwell ? [{ id: 'clinic', kind: 'clinic', label: 'See the doctor at the clinic' }] : []), begin: () => ({ minutes: 75 }), end: (o, c) => { clinic.push({ id: o.id, t: c.t }); life.events.emit({ type: 'clinicVisit', t: c.t, actors: ['takeshi'], causes: [], text: 'saw the doctor' }); } };
  life.hub.register(social); life.hub.register(home); life.hub.register(economy); life.hub.register(body);
  let mem = null;
  if (memory) { mem = createMemory(life.deps({ mindView: () => mind, llm: { chat: async () => ({ content: '{}' }) } })); life.hub.register(mem); }
  let t = MIND.lastT;
  const act = { state: 'indoors', kind: 'home', place: 'home', placeId: 'home', indoors: true };
  const weather = { label: 'clear', state: 'clear', tempC: 12 };
  const ctx = () => ({ t, dt: 0.05, weather, activity: act, pos: { x: TOWN.resident.home.x, z: TOWN.resident.home.z }, needs: { energy: 0.7 }, body: { energy: 0.7, conds: unwell ? [{ id: 'sprain', sev: 0.4, region: 'left ankle' }] : [], painMax: unwell ? 5 : 0 }, wallet: mind.wallet, mind });
  social.load(null, ctx()); home.load(null, ctx()); if (mem) mem.load(null, ctx());
  const events = [];
  life.events.on((ev) => { events.push(ev); for (const m of [social, home]) m.onEvent?.(ev, ctx()); });
  const advance = (h) => { const end = t + h; while (t < end - 1e-9) { t = Math.min(end, t + 0.05); social.tick(ctx()); home.tick(ctx()); } };
  const at = (hour) => { const d = Math.floor(t / 24); let nt = d * 24 + hour; if (nt <= t) nt += 24; advance(nt - t); };
  const chat = (who, lines2, ev = `e-chat-${who}-${Math.round(t * 100)}`, extra = {}) => extractActions(social._S, { with: who, t, ev, lines: lines2.map(([me, text]) => ({ me, text })), ...extra }, ctx());
  const goHome = () => { Object.assign(act, { state: 'indoors', kind: 'home', place: 'home', placeId: 'home' }); life.events.emit({ type: 'arrived', t, actors: ['takeshi'], place: 'home', causes: [], text: 'home' }); };
  const goWork = () => Object.assign(act, { state: 'indoors', kind: 'work', place: 'Ramen Hoshi', placeId: 'eat:Ramen Hoshi' });
  return { life, social, home, mem, S: social._S, H: home._state(), lines, events, ctx, advance, at, chat, act, weather, paid, clinic, mind, goHome, goWork, setWell: (w) => { unwell = !w; }, get t() { return t; } };
}
const chainHas = (W, evId, cause) => { const seen = new Set(); const walk = (id, d) => { if (!id || d > 6 || seen.has(id)) return false; seen.add(id); if (id === cause) return true; const e = W.events.find((x) => x.id === id); return !!e && (e.causes || []).some((c) => typeof c === 'string' && walk(c, d + 1)); }; return walk(evId, 0); };
const rec = (W, id) => W.S.st.actions.recent.find((r) => r.id === id);

// ---------------------------------------------------------------- 1. the registry
{
  ok(Object.keys(ACTIONS).length >= 10, `a closed registry of ${Object.keys(ACTIONS).length} types: ${Object.keys(ACTIONS).join(', ')}`);
  ok(checkSchema('bring', { item: 'soup' }) === null && /not/.test(checkSchema('bring', { item: 'a piano' }) || ''), 'schema: bring.item is one of the known foods');
  ok(/unknown action type/.test(checkSchema('teleport', {})), 'schema: no action outside the registry');
  const det = (type, s) => ACTIONS[type].detect(s);
  ok(det('bring', "Ankle's bad? I'll bring you soup if you can limp out.")?.item === 'soup', 'detect: "I\'ll bring you soup" (Omar, 2026-12-31)');
  ok(det('bring', "Sounds good. I'll bring some easy udon soup while your foot gets better.")?.item === 'udon', 'detect: "I\'ll bring some easy udon soup" (Takumi)');
  ok(!det('bring', "Perfect. I'll bring your bowl over! See ya soon."), 'not: "I\'ll bring your bowl over" (serving at the counter)');
  ok(!det('bring', 'Hey Omar, thanks again for that melon and fixing the chain.'), 'not: a thank-you proposes nothing');
  ok(det('accompany', "Not yet, but grab a seat. I'll drive us to the clinic before closing.")?.mode === 'drive', 'detect: "I\'ll drive us to the clinic" (Omar)');
  ok(det('passOn', "No worries. Rest up, and I'll let Mom know you're okay.")?.targetWord?.toLowerCase() === 'mom', 'detect: "I\'ll let Mom know you\'re okay" (Omar, 2027-01-01)');
  ok(!!det('checkOn', "True that. I'll call you if the sky gets any dimmer, though!"), 'detect: "I\'ll call you" (Lena)');
  ok(!!det('treat', "Hey, you free later? I'll cook takoyaki. My treat."), 'detect: "My treat" (Takumi)');
  ok(det('lend', "Here, take my umbrella, it's pouring.")?.item === 'umbrella', 'detect: "take my umbrella"');
  ok(det('help', "I can help you carry the groceries after work.")?.what === 'groceries', 'detect: help carry the groceries');

  const W = world('reg'); W.at(12);
  // feasibility
  const a1 = W.chat('n35', [[true, "I'll bring you some pickles tomorrow, Omar."], [false, 'Oh nice, thanks!']]);
  const has = W.home.haveItem('tsukemono');
  ok(a1[0]?.type === 'bring' && (has ? a1[0].status === 'scheduled' : a1[0].status === 'infeasible' && /no pickles/.test(a1[0].reason)), `his own gift is checked against the fridge (pickles in stock: ${has}) → ${a1[0]?.status} (${a1[0]?.reason || ''})`);
  const a2 = W.chat('n35', [[false, "Rest up, and I'll let Bob know you're okay."], [true, 'Thanks.']]);
  ok(a2[0]?.status === 'infeasible' && /nobody in the registry/.test(a2[0].reason), `"I'll let Bob know": nobody in the registry → infeasible (${a2[0]?.reason})`);
  const a3 = W.chat('n6', [[false, 'My treat, okay?'], [true, 'Sure.']]);
  ok(a3[0]?.type === 'treat' && a3[0].status === 'infeasible' && /nothing planned/.test(a3[0].reason), '"My treat" with nothing planned: infeasible');
  W.goWork(); W.at(13);
  const a4 = W.chat('n6', [[false, "I'll call you when the last bowl clears the pass."], [true, 'Sure thing.']], undefined, { atWork: true });
  ok(a4[0]?.type === 'checkOn' && a4[0].status === 'infeasible' && /together at work/.test(a4[0].reason), `"I'll call you when the last bowl clears" at the counter: a word across the counter, not a phone call (${JSON.stringify(a4)})`);
  const a5 = W.chat('n35', [[false, "Not yet, but grab a seat. I'll drive us to the clinic before closing."], [true, 'That would be great, thanks.']]);
  ok(a5[0]?.type === 'accompany' && a5[0].status === 'scheduled' && /no car on record/.test(a5[0].reason || ''), `"I'll drive us to the clinic": no car on record → they walk (${a5[0]?.reason})`);
  W.setWell(true);
  const a6 = W.chat('n67', [[false, "Let me take you to the clinic tomorrow."], [true, 'Sure, thanks.']]);
  ok(a6[0]?.status === 'infeasible' && /not unwell/.test(a6[0].reason), `a clinic visit when he is well: infeasible ${JSON.stringify(a6)}`);
  const a7 = W.chat('n35', [[false, "Want me to help with the dishes later?"], [true, 'No thanks, not today.']]);
  ok(a7[0]?.status === 'not agreed', `refused: nothing scheduled ${JSON.stringify(a7)}`);
  const a8 = W.chat('n35', [[false, 'Let me know if you need a ride to the clinic, okay?'], [true, 'Will do.']]);
  ok(!a8.some((a) => a.status === 'scheduled'), '"Let me know if you need a ride": a standing offer, nothing scheduled');
  const ev = W.events.filter((e) => e.type === 'actionProposed');
  ok(ev.length >= 5 && ev.every((e) => typeof e.causes[0] === 'string' && e.causes[0].startsWith('e-chat')), `every agreed proposal is an event caused by its conversation (${ev.length})`);
}

// ---------------------------------------------------------------- 2. execution
{
  // udon soup from Takumi: a visit at his home after Takumi's shift; he is home → handed over → in the fridge
  const W = world('udon'); W.at(12);
  const [a] = W.chat('n67', [[false, "Sounds good. I'll bring some easy udon soup while your foot gets better."], [true, 'That would be great, thanks Takumi.']], 'e-chat-udon');
  ok(a?.type === 'bring' && a.status === 'scheduled' && a.delivery === 'visit', `udon soup: a drop-off visit (${a?.status}, ${a?.delivery}, ${a?.when?.phrase})`);
  const c = W.S.st.commitments.open.find((x) => x.action?.rec === a.id);
  ok(c && c.where.home === 'takeshi' && c.who.includes('n67'), 'a commitment at his home with Takumi');
  ok(c && (c.when.t % 24 >= 21 || c.when.t % 24 < 10.5 || c.when.fitted), `Takumi comes when he is off (${c?.when.phrase}, ${c && (c.when.t % 24).toFixed(2)} h)`);
  W.advance(c.when.t - W.t + 0.3);
  const gift = W.events.find((e) => e.type === 'giftReceived');
  ok(!!gift && gift.effects.stored, 'Takumi comes round: the udon is handed over and goes in the fridge');
  ok(W.H.inv.items.some((i) => i.sku === 'leftover:gift-udon' && i.qty === 2), 'two servings of udon soup in his fridge (home inventory)');
  ok(gift && chainHas(W, gift.id, 'e-chat-udon'), 'cause chain: gift ← meeting ← commitment ← the conversation');
  ok(rec(W, a.id)?.outcome?.status === 'done', 'the proposal is done');
  ok(W.lines.some((l) => /^\[home\] Takumi gave him udon soup/.test(l)), 'log: [home] Takumi gave him udon soup …');
  ok(W.S.st.actions.deeds.some((d) => d.type === 'bring' && d.actor === 'n67' && d.item === 'udon'), 'a deed on record (for the grounding gate)');

  // nobody home: left at the door
  const D = world('door'); D.at(12);
  const [b] = D.chat('n35', [[false, "I'll drop off some mikan tomorrow evening."], [true, 'Thanks, Omar!']]);
  const cb = D.S.st.commitments.open.find((x) => x.action?.rec === b?.id);
  ok(!!cb, `mikan: scheduled (${b?.status} ${b?.reason || ''})`);
  D.goWork(); D.act.kind = 'eat'; D.act.place = 'Izakaya Tsuki'; D.act.placeId = 'eat:Izakaya Tsuki';
  D.advance(cb.when.t - D.t + 0.7);
  const door = D.events.find((e) => e.type === 'giftReceived');
  const closed = D.S.st.commitments.recent.find((x) => x.id === cb.id);
  if (closed?.npc?.n35?.decision === 'honour') {
    ok(!!door && door.effects.door, 'he was out: Omar left the mikan at the door');
    ok(D.home.haveItem('mandarin') >= 8, 'the mikan are in the flat');
    ok(closed.status === 'kept' && /door/.test(closed.reason), 'the commitment: kept (left at his door)');
  } else ok(rec(D, b.id)?.outcome?.status === 'failed', `Omar broke it for his own reason (${closed?.npc?.n35?.reason}): the proposal failed`);

  // handed over in the talk itself: "here's some mikan for you"
  const N = world('hand'); N.goWork(); N.at(14);
  const [hn] = N.chat('n35', [[false, "Here's a bag of mikan for you, my aunt sent a box."], [true, 'Oh, thanks Omar!']], undefined, { atWork: true });
  ok(hn?.type === 'bring' && hn.delivery === 'now' && hn.status === 'done', `"here's a bag of mikan for you": handed over then and there (${hn?.delivery}, ${hn?.status})`);
  ok(N.H.giftBag.length === 1 && N.home.haveItem('mandarin') === 0, 'he is at work: the mikan are in his bag until he gets home');
  N.goHome();
  ok(N.H.giftBag.length === 0 && N.home.haveItem('mandarin') >= 8, 'home: put away (unpacked on arrival)');

  // umbrella in the moment, then back at work
  const U = world('umb'); U.goWork(); U.at(14);
  const [u] = U.chat('n6', [[false, "Here, take my umbrella, it's pouring out there."], [true, 'Thanks Lena, you are a lifesaver.']], undefined, { atWork: true });
  ok(u?.type === 'lend' && u.delivery === 'now' && u.status === 'done', `"take my umbrella": lent then and there (${u?.delivery}, ${u?.status})`);
  const bor = U.home.borrowedFrom('n6');
  ok(bor.length === 1 && bor[0].thing === 'umbrella', "Lena's umbrella is among his possessions (owned by Lena)");
  U.at(12);
  const [back] = U.chat('n6', [[true, "I'll bring your umbrella back tomorrow, Lena."], [false, 'Sure, no rush.']], undefined, { atWork: true });
  ok(back?.type === 'lend' && back.args.back && back.delivery === 'work', `giving it back: at work, when they are both there (${back?.delivery})`);
  U.advance(30);
  ok(U.home.borrowedFrom('n6').length === 0 && U.events.some((e) => e.type === 'possessionReturned'), `handed back at work: the loan is over (possessionReturned) ${JSON.stringify(back)} ${JSON.stringify(U.S.st.actions.pending)}`);

  // chores and cooking together at his home (attach to nothing: a visit)
  const C = world('chores'); C.at(10);
  C.H.chores.dishes = 7; C.H.chores.dirt = 0.6;
  const [h] = C.chat('n35', [[false, "I'll come over and help with the dishes on my day off."], [true, 'That would be a help, thanks.']]);
  const hc = C.S.st.commitments.open.find((x) => x.action?.rec === h?.id);
  ok(!!hc, `help with the dishes: a visit (${h?.status} ${h?.reason || ''})`);
  if (hc) { const r = runAction(C.S, hc, 'e-joint-h', hc.when.t); ok(r?.done && C.H.chores.dishes === 0 && C.H.chores.dirt < 0.6, `kept: the dishes done, the kitchen wiped (${C.H.chores.dishes}, ${C.H.chores.dirt})`); }
  const before = C.H.cook.log.length;
  const [k] = C.chat('n6', [[false, 'Want to cook together at yours tonight?'], [true, 'Sure, sounds good.']]);
  const kc = C.S.st.commitments.open.find((x) => x.action?.rec === k?.id);
  if (kc) { const r = runAction(C.S, kc, 'e-joint-k', kc.when.t); ok((r?.done && C.H.cook.log.length === before + 1) || /nothing in the flat/.test(r?.reason || ''), `cooking together: a real recipe from what is in the flat, or nothing to cook (${r?.recipe || r?.reason})`); }
  else ok(k?.status !== 'error', `cook together: ${k?.status} (${k?.reason})`);

  // a call to check on him
  const L = world('call'); L.at(12);
  const [cl] = L.chat('n6', [[false, "I'll call you tonight to see how the ankle is."], [true, 'Okay, thanks Lena.']]);
  ok(cl?.type === 'checkOn' && cl.delivery === 'remote', `Lena will call (${cl?.delivery}, ${cl?.when?.phrase})`);
  L.advance(cl.when.t - L.t + 0.2);
  const ring = L.events.find((e) => e.type === 'call' && e.effects?.status === 'ringing' && e.actors[0] === 'n6');
  ok(!!ring && ring.causes.some((x) => String(x).startsWith('e-chat')), 'the phone rings at the time: the call is caused by the conversation');
  ok(rec(L, cl.id)?.outcome?.status === 'done', 'the proposal is done when the call comes');

  // "I'll let Mom know you're okay": Mrs. Takahashi now knows
  const M = world('mom'); M.at(12);
  const [po] = M.chat('n35', [[false, "No worries. Rest up, and I'll let Mom know you're okay."], [true, 'Thanks, Omar.']]);
  ok(po?.type === 'passOn' && po.args.target === 'p:mrs. takahashi', `"Mom" is Omar's mother in the registry (${po?.args?.target})`);
  M.advance(30);
  const told = M.events.find((e) => e.type === 'newsPassed');
  ok(!!told && told.actors.includes('p:mrs. takahashi') && rec(M, po.id)?.outcome?.status === 'done', `Omar tells her when he is home (${told ? (told.t % 24).toFixed(1) + ' h' : 'never'})`);
  const mt = M.S.st.middle['p:mrs. takahashi'] || M.S.st.inner['p:mrs. takahashi'];
  ok(mt?.memory?.episodes?.some((e) => /Omar told me/.test(e.what)), 'she remembers it (her memory)');

  // his treat: a real payment at the meeting
  const T = world('treat'); T.at(12);
  const res = T.S.st.commitments;
  const planned = T.chat('n35', [[true, 'Want to grab coffee at Komorebi tomorrow at 17:00? My treat.'], [false, 'Sure, sounds good!']]);
  void planned;
  const { extractCommitments } = await import('../social/commitments.mjs');
  const T2 = world('treat2'); T2.at(12);
  const lines2 = [{ me: true, text: 'Want to grab coffee at Komorebi tomorrow at 17:00? My treat.' }, { me: false, text: 'Sure, sounds good!' }];
  const made = extractCommitments(T2.S, { with: 'n35', lines: lines2, t: T2.t, ev: 'e-chat-coffee' }, T2.ctx());
  const acts = extractActions(T2.S, { with: 'n35', lines: lines2, t: T2.t, ev: 'e-chat-coffee', made: made.made }, T2.ctx());
  const tr = acts.find((x) => x.type === 'treat'), meet = acts.find((x) => x.type === 'meet');
  ok(tr?.status === 'scheduled' && tr.delivery === 'attach' && !!meet, `"My treat" attaches to the coffee this talk planned (${tr?.status}, ${tr?.delivery}); the coffee is a 'meet' proposal ${JSON.stringify(acts)} ${JSON.stringify(made.made.map(x=>[x.id,x.what,x.status]))}`);
  const cc = T2.S.st.commitments.open.find((x) => x.id === made.made[0]?.id);
  const w0 = T2.mind.wallet;
  if (cc) runAction(T2.S, cc, 'e-joint-coffee', cc.when.t);
  ok(T2.paid.length === 1 && T2.paid[0].amount === 1000 && T2.mind.wallet === w0 - 1000, `kept: he pays ¥1,000 for both (economy.pay; wallet ${w0} → ${T2.mind.wallet})`);
  ok(T2.paid[0]?.causes?.includes('e-joint-coffee'), 'the payment is caused by the meeting');
  void res;

  // the clinic with Omar
  const K = world('clinic'); K.at(9);
  const [ac] = K.chat('n35', [[false, "Let me walk you to the clinic tomorrow morning."], [true, 'Thanks, Omar, that would help.']]);
  const kc2 = K.S.st.commitments.open.find((x) => x.action?.rec === ac?.id);
  ok(kc2 && /clinic/i.test(kc2.where.name), `a meeting at the clinic (${kc2?.where?.name})`);
  if (kc2) { const r = runAction(K.S, kc2, 'e-joint-clinic', kc2.when.t); ok(r?.done && K.clinic.length === 1, 'kept: the clinic visit happens (body), with Omar'); }
  ok(K.lines.some((l) => /^\[people\] Omar goes with him to see the doctor/.test(l)), 'log: [people] Omar goes with him to see the doctor …');
}

// ---------------------------------------------------------------- 3. broken promises
{
  const W = world('sick'); W.at(12);
  const [p] = W.chat('n6', [[false, "I'll tell Mr. Sato you need tomorrow off."], [true, 'Thanks, Lena.']]);
  ok(p?.type === 'passOn' && p.status === 'scheduled', `Lena will tell Mr. Sato (${JSON.stringify(p)})`);
  // she falls ill before she gets to it
  const inner = W.S.st.inner.n6 || (W.S.st.middle.n6 ||= {});
  inner.health = { status: 'sick', illness: 'flu', severity: 0.7, homeUntil: W.t + 72, ev: 'e-flu' };
  const feel0 = W.S.st.relDeltas.length;
  W.advance(6);
  const cx = W.events.find((e) => e.type === 'actionCancelled');
  ok(!!cx && /sick \(flu\)/.test(cx.effects.reason) && cx.causes.includes('e-flu'), `cancelled with its reason, caused by the illness (${cx?.effects?.reason})`);
  ok(W.S.st.phone.messages.some((m) => m.from === 'n6' && m.intent === 'cancel'), 'she tells him (LINE)');
  ok(W.S.st.relDeltas.length > feel0 && W.S.st.relDeltas.some((d) => d.person === 'n6' && d.delta < 0), 'his feeling about Lena dips a little');
  ok(rec(W, p.id)?.outcome?.status === 'failed', 'the proposal failed');
  // his own promise, never kept
  const H = world('his'); H.at(12);
  const [mine] = H.chat('n35', [[true, "I'll call you tonight, Omar."], [false, 'Okay!']]);
  ok(mine?.type === 'checkOn' && mine.delivery === 'intent', 'his own "I\'ll call you tonight": an intent');
  H.at(19.6);
  const co = H.social.options(H.ctx()).find((o) => o.id === 'call:n35');
  ok(co?.promised && /I said I would/.test(co.label), `his options say so: "${co?.label}"`);
  const trust0 = H.S.st.ties.n35.trust.b, feel = H.S.st.ties.n35.their.feeling;
  H.advance(50);
  ok(H.S.st.ties.n35.trust.b > trust0 && H.S.st.ties.n35.their.feeling < feel, `never called: Omar's trust in his word drops (b ${trust0} → ${H.S.st.ties.n35.trust.b}), so does his feeling`);
  ok(H.lines.some((l) => /^\[people\] He never got round to calling Omar/.test(l)), 'log: [people] He never got round to calling Omar …');
  // kept: the call made
  const K = world('kept'); K.at(12);
  const [m2] = K.chat('n35', [[true, "I'll call you tonight, Omar."], [false, 'Okay!']]);
  K.at(19.7);
  const o = K.social.options(K.ctx()).find((x) => x.id === 'call:n35');
  K.social.begin(o, K.ctx()); K.advance(0.2); K.social.end(o, K.ctx());
  ok(rec(K, m2.id)?.outcome?.status === 'done', 'he calls: his promise is kept');
}

// ---------------------------------------------------------------- 4. claims
{
  const W = world('claims'); W.at(12);
  const since0 = W.S.st.actions.since;
  ok(judgeClaims(W.S, 'Omar brought me some soup.', { t: W.S.st.actions.since - 5 }).length === 0, 'a text written before the registry began is not judged');
  W.S.st.actions.since = W.t - 40 * 24;   // as if the registry had been recording for 40 game days
  void since0;
  const people = [{ id: 'n35', name: 'Omar Takahashi', known: true, talks: 50 }, { id: 'n6', name: 'Lena Watanabe', known: true, talks: 40 }, { id: 'n67', name: 'Takumi Hayashi', known: true, talks: 30 }];
  const G = createGrounding({ people: () => people, places: () => [{ name: 'Ramen Hoshi' }], personById: (id) => people.find((p) => p.id === id) || null, deeds: (s, c) => judgeClaims(W.S, s, c) });
  const T = W.t;
  const say = (s) => G.check(s, { purpose: 'speech', t: T, with: 'Omar Takahashi' });
  const r1 = say('Hey Omar, thanks again for that melon. It really helped, yo.');
  ok(r1.rewritten.startsWith('Hey Omar, thanks again.') && r1.rejected.some((x) => x.cls === 'deed-claim:bring'), `"thanks again for that melon" (no melon on record) → "${r1.rewritten}"`);
  const j = G.check({ journal: 'The rain finally stopped, but my left ankle is still on strike. Omar dropped by before his shift and left that sweet melon. I slept early.' }, { purpose: 'reflect', t: T, day: Math.floor(T / 24) + 1 });
  ok(!/melon/.test(j.rewritten.journal) && /ankle/.test(j.rewritten.journal) && /slept early/.test(j.rewritten.journal), `reflection (the real line, 2027-01-01): the invented visit goes → "${j.rewritten.journal}"`);
  const r3 = G.check('Lena lent me her umbrella, so I stayed dry.', { purpose: 'reflect', t: T });
  ok(r3.rejected.some((x) => x.cls === 'deed-claim:lend'), '"Lena lent me her umbrella" with no loan: corrected');
  const r4 = G.check('Omar brought me some soup.', { purpose: 'reflect', t: T });
  ok(r4.rewritten === '' || !/soup/.test(r4.rewritten), `"Omar brought me some soup" (nothing on record): dropped ("${r4.rewritten}")`);
  for (const s of ["I'll bring Omar some pickles tomorrow.", 'Omar will bring soup later.', "Omar didn't bring the melon.", 'Maybe Lena lent me her umbrella.']) { const r = G.check(s, { purpose: 'reflect', t: T }); ok(r.rewritten === s && !r.rejected.length, `unchanged: "${s}"`); }
  // the deed on record: accepted
  const [a] = W.chat('n67', [[false, "I'll bring some easy udon soup while your foot gets better."], [true, 'Thanks, Takumi.']]);
  const c = W.S.st.commitments.open.find((x) => x.action?.rec === a.id);
  runAction(W.S, c, 'e-joint', W.t + 1);
  const ok1 = G.check('Takumi brought me some udon soup.', { purpose: 'reflect', t: W.t + 2 });
  ok(ok1.rewritten === 'Takumi brought me some udon soup.' && ok1.accepted.some((x) => x.note === 'a deed on record'), 'a deed on record: "Takumi brought me some udon soup" accepted');
  const no2 = G.check('Omar brought me some udon soup.', { purpose: 'reflect', t: W.t + 2 });
  ok(no2.rejected.some((x) => x.cls === 'deed-claim:bring'), '…but not from Omar');
  // the repair rule and the deed rule together (the real 2027-01-01 line)
  const GR = createGrounding({ people: () => people, places: () => [], personById: (id) => people.find((p) => p.id === id) || null, deeds: (s, cx) => judgeClaims(W.S, s, cx), repairs: () => ({ id: 'scooter', name: 'his scooter', broken: { what: 'engine', since: 37026 }, lastBreakT: 37026, fixes: [] }) });
  const rr = GR.check('Hey Omar, thanks again for that melon and fixing the chain. It really helped, yo.', { purpose: 'speech', t: T, with: 'Omar Takahashi' });
  ok(!/melon|fixing/.test(rr.rewritten) && /still broken/.test(rr.rewritten), `both claims corrected: "${rr.rewritten}"`);
}

// ---------------------------------------------------------------- 5. the thinking text is gated (no LLM queue)
{
  const W = world('think', { memory: true }); W.at(13);
  W.S.st.actions.since = W.t - 40 * 24;
  const q0 = W.mem.observe?.()?.grounding?.queue ?? null;
  const th = W.mem.check('Omar fixed my chain and brought that sweet melon; I owe him.', { purpose: 'thought', t: W.t, with: 'Omar Takahashi' });
  ok(!/melon/.test(th.rewritten), `a thought in a conversation is checked: "${th.rewritten}"`);
  const q1 = W.mem.observe?.()?.grounding?.queue ?? null;
  ok(q0 === q1, `…by the certain rules only: nothing queued for adjudication (${q0} → ${q1})`);
  W.mem.check('Later I had tea with Zorro-san by the river.', { purpose: 'thought', t: W.t, with: 'Omar Takahashi' });
  const q2 = W.mem.observe().grounding.queue;
  W.mem.check('Later I had tea with Zorro-san by the river.', { purpose: 'reflect', t: W.t });
  const q3 = W.mem.observe().grounding.queue;
  ok(q2 === q1 && q3 === q2 + 1, `an unknown name: a reflection is queued for the model (${q2} → ${q3}), a passing thought never is`);
  const mind = fs.readFileSync(path.join(HERE, '..', '..', '..', 'src', 'mind', 'Mind.js'), 'utf8');
  ok(/purpose: 'thought'/.test(mind) && !/\(thinking: \$\{text\(f/.test(mind), 'the Mind logs "(thinking: …)" only through the gate');
}

// ---------------------------------------------------------------- 6. determinism
{
  const once = () => {
    const W = world('det'); W.at(12);
    W.chat('n67', [[false, "I'll bring some easy udon soup while your foot gets better."], [true, 'Thanks, Takumi.']], 'e-c1');
    W.chat('n6', [[false, "I'll call you tonight to see how the ankle is."], [true, 'Okay, thanks Lena.']], 'e-c2');
    W.chat('n35', [[false, "Rest up, and I'll let Mom know you're okay."], [true, 'Thanks.']], 'e-c3');
    W.advance(48);
    return W.events.map((e) => JSON.stringify([e.type, e.t, e.actors, e.causes, e.effects])).join('\n');
  };
  const a = once(), b = once();
  ok(a === b && a.length > 100, `same inputs → a byte-identical event stream (${a.split('\n').length} events)`);
  const src = ['actions.mjs', 'index.mjs', 'commitments.mjs', 'contact.mjs'].map((f) => fs.readFileSync(path.join(HERE, '..', 'social', f), 'utf8')).join('\n') + fs.readFileSync(path.join(HERE, '..', 'home', 'index.mjs'), 'utf8');
  ok(!/Math\.random\(|Date\.now\(|new Date\(\)/.test(src), 'no Math.random(), Date.now() or new Date() in the modules touched');
}

console.log(`\nsaid-done.test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
