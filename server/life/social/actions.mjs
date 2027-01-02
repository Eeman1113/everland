// social/actions.mjs: what people say they will do becomes something that happens (no new LLM call).
//
// A small, closed registry of action types. Each type has
//   detect(line)        → the words that propose it (an offer, a request, a promise), on one line of the conversation;
//   who(S, l, pid)      → who does it (the helper), given which side proposed it;
//   validate(S, a, w)   → checked against the world (can that person do it, is the thing where they would be, is it
//                          even broken) → { ok, reason, as? } (as: the action it becomes instead, e.g. a cook can't fix an
//                          engine: "I'll ask Kazuo");
//   schedule(S, a, ctx) → a real, dated thing: a commitment (the visit happens only if both turn up; the other person
//                          decides for their own reasons, commitments.mjs) or a direct effect through the owning module
//                          (home: Kazuo's van, his own intention);
//   run(S, c, jev, now) → when a scheduled commitment is kept: the effect, with the conversation and the meeting as causes.
// The world is read and changed only through the owning module (deps.hub.get('home')): nothing here stores a possession.
// A proposal that fails validation is recorded (observer: social.observe().actions) and changes nothing.
// Growing it: add an entry to ACTIONS (detect / who / validate / schedule / run); the extraction loop stays the same.

import { ACCEPT_RX, REFUSE_RX } from './lexicon.mjs';
import { r2, clip } from './util.mjs';
import { resolveWhen, makeCommitment } from './commitments.mjs';

const KAZUO = 'p:kazuo tanaka';
// an offer, a request or a promise (never a thank-you for something past: "thanks for fixing it" proposes nothing)
const OFFER_RX = /\b(i'?ll|i will|i can|i could|let me|let'?s|want (?:me )?to|wanna|can you|could you|would you|will you|mind (?:taking|having|giving)|shall i|shall we|how about|happy to|i'?m gonna|i am going to|i need to|i should|i gotta|i'?d better|you should|you ought to|why don'?t you|better (?:call|ring|take))\b|\?\s*(?:yo)?\s*$/i;
const PAST_RX = /\b(thanks?|thank you|cheers)\b[^.?!]{0,25}\b(for|again)\b|\b(fixed|repaired|sorted|looked at|checked)\b/i;
const THING = '(scooter|bike|moped|chain|tyre|tire|engine|brakes?)';
const HELP_RX = new RegExp(`\\b(look at|have a look at|take a look at|check(?: out)?|fix|sort out|patch|tighten|help (?:you |me )?(?:with|fix)|tinker with|work on)\\b[^.?!]{0,30}\\b${THING}\\b|\\b${THING}\\b[^.?!]{0,20}\\b(look at|a look|check|fix(?:ed)?)\\b`, 'i');
const WORKSHOP_RX = /\b(call|ring|phone|ask|tell|text|line)\s+(kazuo|the workshop|the mechanic|a mechanic|kazuo'?s)\b|\b(take|bring|drop|push|wheel)\s+(it|the scooter|your scooter|my scooter)\s+(to|by|round to|over to|down to)\s+(kazuo|the workshop|the mechanic)\b/i;
const PICKUP_RX = /\b(pick (it|the scooter) up|fetch (it|the scooter)|come (by|round|over) (for|to get) (it|the scooter)|tow (it|the scooter)|bring the van|with (my|the) van)\b/i;
const MECHANIC_RX = /mechanic|repair|garage|workshop/i;
// taking up an offer of help: thanks is a yes ("that'd be great, thanks")
const THANKS_RX = /\b(thanks|thank you|that'?d be (great|good|a help)|that would be (great|good|a help)|appreciate it|please do|would you\?|lifesaver)\b/i;

const isMechanic = (S, pid) => pid === KAZUO || MECHANIC_RX.test(String(S.reg.get(pid)?.occupation || ''));
const homeMod = (S) => { try { return S.hub?.get?.('home') || null; } catch { return null; } };
const scooterOf = (S) => { try { return homeMod(S)?.scooterState?.() || null; } catch { return null; } };
/** Where the scooter stands, as a commitment's where (his home, or the named place it was left at). */
function scooterWhere(S, sc) {
  if (!sc || sc.at === 'home') { const h = S.town?.resident?.home; return { home: 'takeshi', name: 'his home', pos: h ? { x: h.x, z: h.z } : null, indoors: false, from: 'where the scooter is' }; }
  const p = S.places.find((x) => x.name === sc.at || x.id === sc.at);
  return p ? { placeId: p.id, name: p.name, kind: p.kind, pos: { x: p.x, z: p.z }, indoors: false, from: 'where the scooter is' } : null;
}

export const ACTIONS = {
  /** A friend looks at (or fixes) the scooter: a visit where the scooter is; what a non-mechanic can sort out gets
   *  sorted (petrol, a puncture); anything else he says needs Kazuo. A mechanic turns it into arrangeRepair. */
  scooterHelp: {
    detect: (text) => HELP_RX.test(text) && OFFER_RX.test(text) && !PAST_RX.test(text.replace(OFFER_RX, '')),
    who: (S, l, pid) => pid,                       // whoever proposed it, the other person is the one with the tools
    validate(S, a) {
      const sc = scooterOf(S);
      if (!sc?.owned) return { ok: false, reason: 'no scooter' };
      if (!sc.broken) return { ok: false, reason: 'the scooter is not broken' };
      if (sc.at === 'workshop') return { ok: false, reason: 'the scooter is already at the workshop' };
      if (isMechanic(S, a.actor)) return { ok: true, as: 'arrangeRepair', reason: 'a mechanic: he takes it to the workshop' };
      if (S.reg.get(a.actor)?.away) return { ok: false, reason: 'away' };
      const where = scooterWhere(S, sc);
      if (!where) return { ok: false, reason: `the scooter is at ${sc.at}, not somewhere they can meet` };
      return { ok: true, where, fault: sc.broken, canFix: ['fuel', 'puncture'].includes(sc.broken) };
    },
    schedule(S, a, ctx) {
      const when = resolveWhen(S, a.tail, a.now, a.actor);
      const c = makeCommitment(S, { who: ['takeshi', a.actor], act: { key: 'scooterHelp', label: 'a look at the scooter', minutes: 40, outdoor: true }, when, where: a.v.where, now: a.now, by: a.by, quote: a.quote, origin: a.chatEv || null });
      c.action = { type: 'scooterHelp', actor: a.actor, fault: a.v.fault };
      return { commitment: c.id, ev: c.ev };
    },
    run(S, c, jev, now) {
      const h = homeMod(S); if (!h?.scooterHelp) return null;
      const r = h.scooterHelp({ t: now, by: c.action.actor, name: S.reg.first(c.action.actor), causes: [jev, c.origin].filter(Boolean) });
      // beyond a friend: what he says next is "ring Kazuo" — the errand presses harder (home: advice)
      return r;
    },
  },
  /** The workshop: Kazuo offers to fetch it (or is asked to), or Takeshi says he'll ring / take it to Kazuo, or a friend
   *  tells him to. Kazuo → a dated van pickup (home.arrangePickup); anyone else → his intention (home.noteRepairIntent). */
  arrangeRepair: {
    detect: (text) => (WORKSHOP_RX.test(text) || PICKUP_RX.test(text)) && OFFER_RX.test(text),
    who: (S, l, pid) => (isMechanic(S, pid) ? pid : 'takeshi'),
    validate(S, a) {
      const sc = scooterOf(S);
      if (!sc?.owned) return { ok: false, reason: 'no scooter' };
      if (!sc.broken) return { ok: false, reason: 'the scooter is not broken' };
      if (sc.at === 'workshop') return { ok: false, reason: 'the scooter is already at the workshop' };
      if (sc.pickup) return { ok: false, reason: 'a pickup is already arranged' };
      return { ok: true };
    },
    schedule(S, a) {
      const h = homeMod(S); if (!h) return null;
      const causes = [a.chatEv, a.from].filter(Boolean);
      if (isMechanic(S, a.actor)) return { ev: h.arrangePickup?.({ t: a.now, causes, via: 'chat', by: a.actor }) || null };
      return { ev: h.noteRepairIntent?.({ t: a.now, by: a.by, causes }) || null };
    },
  },
};

/**
 * extractActions(S, chat, ctx) — chat = { with, lines: [{ me, text }], t, ev } → [{ type, actor, status, reason, … }]
 * A line proposes an action; the other side's next line must accept it (an offer he thanks for, a request they agree
 * to). His own promise ("I'll ring Kazuo tomorrow") needs no answer. Deterministic; every outcome is recorded.
 */
export function extractActions(S, chat, ctx = {}) {
  const pid = S.reg.canonId(chat.with), out = [];
  if (!pid || !Array.isArray(chat.lines) || !chat.lines.length) return out;
  const now = chat.t ?? ctx.t, lines = chat.lines.map((l) => ({ me: !!l.me, text: String(l.text || '') }));
  const done = new Set();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    for (const [type, A] of Object.entries(ACTIONS)) {
      if (done.has(type) || !A.detect(l.text)) continue;
      const reply = lines.slice(i + 1).find((x) => x.me !== l.me);
      const ownPromise = l.me && /\bi'?ll|i will|i'?m gonna|i need to|i should|i gotta|i'?d better\b/i.test(l.text) && type === 'arrangeRepair';
      const accepted = ownPromise || (!!reply && (ACCEPT_RX.test(reply.text) || THANKS_RX.test(reply.text)) && !REFUSE_RX.test(reply.text));
      const rec = { type, t: r2(now), with: pid, by: l.me ? 'takeshi' : pid, quote: clip(l.text, 120), reply: reply ? clip(reply.text, 80) : null };
      if (!accepted) { record(S, { ...rec, status: 'not agreed' }); continue; }
      done.add(type);
      const a = { type, actor: A.who(S, l, pid), by: rec.by, now, tail: lines.slice(i).map((x) => x.text).join(' \n '), quote: [l.text, reply?.text].filter(Boolean), chatEv: chat.ev || null };
      out.push(apply(S, a, rec, ctx));
    }
  }
  return out;
}

/** Validate → (maybe turn into another action) → schedule; recorded either way. */
function apply(S, a, rec, ctx, depth = 0) {
  const A = ACTIONS[a.type];
  const v = A.validate(S, a);
  if (!v.ok) return record(S, { ...rec, actor: a.actor, status: 'infeasible', reason: v.reason });
  if (v.as && v.as !== a.type && depth < 2) return apply(S, { ...a, type: v.as, actor: ACTIONS[v.as].who(S, null, a.actor), from: null }, { ...rec, type: v.as, became: `${a.type} → ${v.as} (${v.reason})` }, ctx, depth + 1);
  a.v = v;
  let res = null;
  try { res = A.schedule(S, a, ctx); } catch (e) { return record(S, { ...rec, actor: a.actor, status: 'error', reason: String(e?.message || e).slice(0, 120) }); }
  return record(S, { ...rec, actor: a.actor, status: res ? 'scheduled' : 'no effect', commitment: res?.commitment || null, ev: res?.ev || null });
}

/** A commitment with an action was kept (commitments.keep): the action's effect now. */
export function runAction(S, c, jev, now) {
  const A = c?.action && ACTIONS[c.action.type];
  if (!A?.run) return null;
  let r = null;
  try { r = A.run(S, c, jev, now); } catch (e) { r = { done: false, reason: String(e?.message || e).slice(0, 120) }; }
  record(S, { type: c.action.type, t: r2(now), with: c.action.actor, actor: c.action.actor, status: r?.done ? (r.fixed ? 'done: fixed' : 'done: looked at') : `kept, no effect (${r?.reason || 'nothing to do'})`, commitment: c.id, ev: r?.ev || null });
  return r;
}

function record(S, rec) {
  const A = (S.st.actions ||= { recent: [], stats: {} });
  A.recent.push(rec); if (A.recent.length > 40) A.recent.shift();
  const k = `${rec.type}: ${String(rec.status).split(':')[0]}`; A.stats[k] = (A.stats[k] || 0) + 1;
  return rec;
}

/** A plan from the chat follow-up (PLANS_SCHEMA, the existing LLM pass) that is not an outing: an action, if its words
 *  name one. The quote was already checked verbatim against the transcript (applyLLMPlans); "agreed" stands in for the
 *  reply. Deduplicated against what the deterministic pass already made of the same conversation. */
export function actionFromPlan(S, p, chat, ctx = {}) {
  const pid = S.reg.canonId(chat.with), now = chat.t ?? ctx.t;
  if (!pid || !p || p.agreed !== true) return null;
  const text = `${p.what || ''} ${p.quote || ''}`;
  const type = Object.keys(ACTIONS).find((k) => (k === 'scooterHelp' ? HELP_RX : null)?.test(text) || (k === 'arrangeRepair' && (WORKSHOP_RX.test(text) || PICKUP_RX.test(text))));
  if (!type) return null;
  const seen = (S.st.actions?.recent || []).some((r) => r.with === pid && Math.abs(r.t - now) < 0.5 && (r.type === type || r.became?.startsWith(type)) && r.status !== 'not agreed');
  if (seen) return null;
  const line = (chat.lines || []).find((l) => String(l.text || '').includes(p.quote));
  const rec = { type, t: r2(now), with: pid, by: line?.me ? 'takeshi' : pid, quote: clip(p.quote, 120), reply: null, via: 'plans' };
  const a = { type, actor: ACTIONS[type].who(S, line, pid), by: rec.by, now, tail: `${p.when || ''} ${p.quote}`, quote: [p.quote], chatEv: chat.ev || null };
  return apply(S, a, rec, ctx);
}
