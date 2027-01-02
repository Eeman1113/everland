// social/actions.mjs: what people say they will do becomes something that happens, like tool calls (no new LLM call).
//
// A closed, typed registry of actions. A line of a finished conversation ("I'll bring you some udon soup while your foot
// gets better" — "Thanks") or the follow-up's existing `plans` becomes a structured PROPOSAL
//     { id, type, actor, to, args, when, where, causes: [the chat event], quote, reply }
// that is checked deterministically against the world and, if feasible, scheduled and carried out as real events that
// change the state through the module that owns it (home: inventory and possessions; economy: money; body: the clinic;
// social: calls, messages, what people know). Each type has
//   schema                 its args: { name: 'string'|'number'|'boolean'|[allowed…] } (checked before anything else)
//   detect(text)           → args | null: the words that propose it on one line (an offer, a request, a promise)
//   actor(S, l, pid, args) → who does it, given which side spoke ("I'll …" the speaker; "can you …" the listener)
//   feasible(S, p)         → { ok, reason, as?, args?, note? }: skills/occupation, schedule, where they would be, money,
//                            what is in the flat, the body. `as` turns it into another type (a mechanic → arrangeRepair,
//                            "I'll tell Kazuo" about the scooter → arrangeRepair, a call with no phone → a visit)
//   plan(S, p)             → how it happens: 'now' (they are together: at once) · 'attach' (at the meeting this talk
//                            just planned) · 'visit' (a commitment: the actor comes round; the other side decides for its
//                            own reasons, commitments.mjs; food can be left at the door) · 'work' (when both are at the
//                            same workplace next) · 'remote' (phone / LINE, contact.mjs) · 'later' (the actor does it on
//                            their own time) · 'intent' (his own promise: his options say so; done when he does it) ·
//                            'direct' (the owning module acts at once: Kazuo's van)
//   execute(S, p, x)       → { done, ev, reason }: the effect, with the meeting / call and the talk as causes
//   claim                  the past-tense words that say it happened ("Omar brought me soup", "Lena lent me her
//                          umbrella"), judged by judgeClaims() against the deeds on record (memory's grounding gate)
// A proposal that fails validation is recorded and changes nothing; an accepted one that later fails (the actor sick,
// on shift, away; he never did it) is cancelled with its reason, the other side is told where they can be (LINE), and
// trust and feelings react (ties). Everything is seeded and replayable: no Math.random, no wall clock.
// Observer: social.observe().actions { recent, byType, pending, intents, deeds, saidDone }.

import fs from 'node:fs';
import { ACCEPT_RX, REFUSE_RX } from './lexicon.mjs';
import { r2, clip, clamp, dayOf, hourOf, tOfDay, hhmm, DOW, capArray, dist } from './util.mjs';
import { resolveWhen, makeCommitment, whenText } from './commitments.mjs';
import { travelH, SLOTS } from './slots.mjs';
import { whereabouts, worksDuring } from './lives.mjs';
import { shiftFeeling } from './ties.mjs';
import { sendMessage, scheduleCall } from './contact.mjs';

const ME = 'takeshi';
const KAZUO = 'p:kazuo tanaka';
export const ACTIONS_CFG = {
  schema: 2,
  keepRecent: 40, keepDeeds: 80, keepPending: 30,   // social.json stays compact (≤ ~200 KB): the rest goes to social-archive.jsonl
  claimDays: 30,               // a claim with no date is checked against the last 30 game days of deeds
  intentHours: 42,             // his own promise ("I'll call you tonight") lapses this long after its time (the next evening)
  workWindowH: 72,             // a hand-over at work waits for the next shared shift within this long
  laterWindowH: 36,
  treatYen: { coffee: 1000, tea: 900, takoyaki: 1200, yatai: 1000, meal: 1800, drink: 3200 },
  feelings: { done: 0.25, brokenByThem: -0.15, brokenByHim: -0.35, notice: -0.05 },
};
let EXTRA = null;
function extraPlaces() {
  if (EXTRA) return EXTRA;
  try { const j = JSON.parse(fs.readFileSync(new URL('../data/places-extra.json', import.meta.url), 'utf8')); EXTRA = Array.isArray(j) ? j : j.places || []; } catch { EXTRA = []; }
  return EXTRA;
}

// ------------------------------------------------------------------ words
// an offer, a request or a promise (never a thank-you for something past: "thanks for fixing it" proposes nothing)
const OFFER_RX = /\b(i'?ll|i will|i can|i could|let me|let'?s|want (?:me )?to|wanna|can you|could you|would you|will you|mind (?:taking|having|giving)|shall i|shall we|how about|happy to|i'?m gonna|i am going to|i need to|i should|i gotta|i'?d better|you should|you ought to|why don'?t you|better (?:call|ring|take)|take my|here'?s my|you can (?:have|borrow|take)|borrow my)\b|\?\s*(?:yo)?\s*$/i;
const PAST_RX = /\b(thanks?|thank you|cheers)\b[^.?!]{0,25}\b(for|again)\b|\b(fixed|repaired|sorted|looked at|checked)\b/i;
const ASK_RX = /\b(can you|could you|would you|will you|mind|please|you should|you ought to|why don'?t you)\b/i;
const SELF_RX = /\b(i'?ll|i will|i can|i could|let me|want me to|shall i|i'?m gonna|i am going to|happy to|take my|here'?s my|borrow my|you can (?:have|borrow|take))\b/i;
const PROMISE_RX = /\b(i'?ll|i will|i'?m gonna|i am going to|i need to|i should|i gotta|i'?d better|let me)\b/i;
const THANKS_RX = /\b(thanks|thank you|that'?d be (great|good|a help|nice)|that would be (great|good|a help|nice)|appreciate it|please do|would you\?|lifesaver|you'?re a star|so kind)\b/i;
const NOW_RX = /\b(right now|here,? take|take (?:it|my \w+) now|here you go|here'?s my|now,? before)\b/i;
const IF_RX = /\bif (?:you|i) (?:can|could|want|need|like)\b|\bin case\b|\blet me know if\b/i;
const THING = '(scooter|bike|moped|chain|tyre|tire|engine|brakes?)';
const HELP_RX = new RegExp(`\\b(look at|have a look at|take a look at|check(?: out)?|fix|sort out|patch|tighten|help (?:you |me )?(?:with|fix)|tinker with|work on)\\b[^.?!]{0,30}\\b${THING}\\b|\\b${THING}\\b[^.?!]{0,20}\\b(look at|a look|check|fix(?:ed)?)\\b`, 'i');
const WORKSHOP_RX = /\b(call|ring|phone|ask|tell|text|line)\s+(kazuo|the workshop|the mechanic|a mechanic|kazuo'?s)\b|\b(take|bring|drop|push|wheel)\s+(it|the scooter|your scooter|my scooter)\s+(to|by|round to|over to|down to)\s+(kazuo|the workshop|the mechanic)\b/i;
const PICKUP_RX = /\b(pick (it|the scooter) up|fetch (it|the scooter)|come (by|round|over) (for|to get) (it|the scooter)|tow (it|the scooter)|bring the van|with (my|the) van)\b/i;
const MECHANIC_RX = /mechanic|repair|garage|workshop/i;

/** The things people actually offer each other in his log (soup, udon, pickles, melon, mikan, an umbrella, a book). */
export const ITEMS = {
  udon: { rx: /\budon\b/i, dish: true, name: 'udon soup', servings: 2, nut: { kcal: 330, protein: 11, salt: 3.8, veg: 40 } },
  soup: { rx: /\b(soup|stew|okayu|congee|porridge|miso soup)\b/i, dish: true, name: 'soup', servings: 2, nut: { kcal: 220, protein: 9, salt: 2.6, veg: 70 } },
  curry: { rx: /\bcurry\b/i, dish: true, name: 'curry', servings: 2, nut: { kcal: 620, protein: 15, salt: 3.2, veg: 80 } },
  onigiri: { rx: /\b(onigiri|rice balls?)\b/i, dish: true, name: 'onigiri', servings: 2, nut: { kcal: 180, protein: 4, salt: 1.1, veg: 0 } },
  melon: { rx: /\bmelons?\b(?! ?pan)/i, dish: true, name: 'melon', servings: 3, nut: { kcal: 60, protein: 1.5, salt: 0, veg: 120 } },
  pickles: { rx: /\b(pickles?|tsukemono|pickled (?:ginger|radish|daikon|cucumbers?))\b/i, sku: 'tsukemono', name: 'pickles', qty: 4 },
  umeboshi: { rx: /\bumeboshi\b|\bpickled plums?\b/i, sku: 'umeboshi', name: 'umeboshi', qty: 10 },
  mikan: { rx: /\b(mikan|mandarins?|satsumas?)\b/i, sku: 'mandarin', name: 'mikan', qty: 8 },
  bread: { rx: /\b(melon ?pan|buns?|a loaf|bread)\b/i, sku: 'bread', name: 'bread', qty: 6 },
  umbrella: { rx: /\bumbrellas?\b/i, thing: 'umbrella', name: 'an umbrella' },
  book: { rx: /\b(book|novel|manga|paperback)\b/i, thing: 'book', name: 'a book' },
};
const FOOD = Object.keys(ITEMS).filter((k) => !ITEMS[k].thing);
const itemIn = (text, { things = null } = {}) => {
  for (const [k, it] of Object.entries(ITEMS)) { if (things === true && !it.thing) continue; if (things === false && it.thing) continue; if (it.rx.test(text)) return k; }
  return null;
};
const BRING_VERB = /\b(bring|drop (?:off|by with|round with|some)|pop (?:by|round|over) with|come (?:by|round|over) with|give you|get you|make you|cook you|fix you|save you|leave you|pass you|pick (?:you )?up)\b/i;
const LEND_RX = /\b(lend (?:you|me)|borrow (?:my|your|mine)|take my|here'?s my|you can (?:have|borrow|take) my|loan (?:you|me)|give (?:it|the \w+|your \w+|my \w+) back|bring (?:it|the \w+|your \w+|my \w+) back|return (?:it|the \w+|your \w+))\b/i;
const BACK_RX = /\b(back|return)\b/i;
const HAND_RX = /\b(here'?s (?:some|a|an|your|the|a bag of|a few)|i brought you|i'?ve brought you|i got you (?:some|a)|take (?:some|these|this|a few))\b/i;
const HELPW_RX = /\b(help (?:you |me )?(?:carry|with|out with|clean|tidy|cook|do)|carry (?:your|the|my) (?:groceries|shopping|bags)|do the dishes|cook (?:together|with you|for you|something for you|dinner for you)|give you a hand|lend (?:you )?a hand)\b/i;
const HELP_WHAT = (t) => (/\b(groceries|shopping|bags|carry)\b/i.test(t) ? 'groceries' : /\b(cook|dinner|lunch|meal|kitchen)\b/i.test(t) ? 'cook' : /\b(dishes|clean|tidy|chores|laundry|housework|the flat|your place)\b/i.test(t) ? 'chores' : null);
const CALL_RX = /\b(call you|ring you|phone you|text you|message you|line you|give you a (?:call|ring|bell)|check (?:in )?on you|check in with you|call me|ring me|text me|message me|check (?:in )?on me)\b/i;
const CLINIC_RX = /\b(walk|take|drive|run|go(?:ing)?|come|give you a (?:ride|lift)|ride)\b[^.?!]{0,25}\b(clinic|doctor'?s?|hospital|pharmacy)\b/i;
const TELL_RX = /\b(?:i'?ll|i will|let me|i can|i'?m gonna|could you|can you|will you)\s+(?:go\s+)?(tell|let|ask|mention it to|pass (?:it|that) on to|remind)\s+(?:(?:my|your|our|his|her)\s+)?((?:mr\.?|mrs\.?|ms\.?)\s+[a-z]+|[a-z]+)(?:\s+know)?\b/i;
const REL_WORDS = { mom: 'mother', mum: 'mother', mother: 'mother', ma: 'mother', dad: 'father', father: 'father', pops: 'father', sister: 'sister', brother: 'brother', boss: 'boss', wife: 'wife', husband: 'husband' };
const TREAT_RX = /\b(my treat|it'?s on me|on me(?: this time| tonight)?|i'?ll (?:pay|get (?:this|the next|it|the bill|the tab))|i'?m paying|i'?ll buy you|let me (?:pay|get (?:this|it)))\b/i;
const PAYBACK_RX = /\b(pay you back|pay (?:it|that) back|i owe you|get the next one)\b/i;

const isMechanic = (S, pid) => pid === KAZUO || MECHANIC_RX.test(String(S.reg.get(pid)?.occupation || ''));
const mod = (S, name) => { try { return S.hub?.get?.(name) || null; } catch { return null; } };
const homeMod = (S) => mod(S, 'home');
const scooterOf = (S) => { try { return homeMod(S)?.scooterState?.() || null; } catch { return null; } };
const first = (S, pid) => (pid === ME ? 'Takeshi' : S.reg.first(pid));
const speakerOf = (l, pid) => (l?.me ? ME : pid);
const listenerOf = (l, pid) => (l?.me ? pid : ME);
/** "I'll …" → the speaker does it; "can you …" → the listener. */
const doer = (l, pid) => (ASK_RX.test(l?.text || '') && !SELF_RX.test(l?.text || '') ? listenerOf(l, pid) : speakerOf(l, pid));
const ctxOf = (S) => (S.ctx?.() || { t: S.now() });
function homeWhere(S, pid) {
  if (pid === ME) { const h = S.town?.resident?.home; return { home: ME, name: 'his home', pos: h ? { x: h.x, z: h.z } : null, indoors: true, from: 'the recipient\'s home' }; }
  const p = S.reg.get(pid), h = p?.home;
  return { home: pid, name: `${S.reg.first(pid)}'s place`, pos: Number.isFinite(h?.x) ? { x: h.x, z: h.z } : null, district: h?.district || null, indoors: true, from: 'their home' };
}
function placeOfKind(S, kind, near) {
  let best = null, bd = Infinity;
  for (const p of [...(S.places || []), ...extraPlaces()]) if (p.kind === kind) { const d = near ? dist(p, near) : 0; if (d < bd) { bd = d; best = p; } }
  return best ? { placeId: best.id, name: best.name || `the ${kind}`, kind, pos: { x: best.x, z: best.z }, indoors: true, from: `the nearest ${kind}` } : null;
}
function scooterWhere(S, sc) {
  if (!sc || sc.at === 'home') { const h = S.town?.resident?.home; return { home: ME, name: 'his home', pos: h ? { x: h.x, z: h.z } : null, indoors: false, from: 'where the scooter is' }; }
  const p = S.places.find((x) => x.name === sc.at || x.id === sc.at);
  return p ? { placeId: p.id, name: p.name, kind: p.kind, pos: { x: p.x, z: p.z }, indoors: false, from: 'where the scooter is' } : null;
}
/** Is the person free to do a thing at t (not away, not sick in bed)? → null | reason */
function unavailable(S, pid, t) {
  if (pid === ME) return null;
  const p = S.reg.get(pid); if (!p) return 'not in the registry';
  if (p.away || p.kind === 'offisland') return 'away';
  const h = S.healthOf(pid);
  if (h?.status === 'sick' && (h.homeUntil > t || h.severity > 0.45)) return `sick (${h.illness})`;
  return null;
}
const sameWork = (S, a, b) => {
  const wa = a === ME ? 'eat:Ramen Hoshi' : (S.st.inner[a]?.schedule || S.scheduleOf(a))?.place;
  const wb = b === ME ? 'eat:Ramen Hoshi' : (S.st.inner[b]?.schedule || S.scheduleOf(b))?.place;
  return !!wa && wa === wb;
};
const heWorks = (S, t) => { const j = S.self().job, d = dayOf(t); return !j.daysOff.includes(d % 7) && hourOf(t) >= j.shift[0] && hourOf(t) < j.shift[1]; };
/** Who "you", "him", "her", "them" or "me" is in a conversation between the speaker and pid: the person talked to, the
 *  speaker, or the person last named in what was said (never a registry lookup of the pronoun itself). */
const PRONOUNS = new Set(['you', 'ya', 'u', 'me', 'him', 'her', 'them']);
function resolvePronoun(S, w, speaker, ctx = {}) {
  const partner = ctx.with || null, listener = speaker === ME ? partner : ME;
  if (w === 'you' || w === 'ya' || w === 'u') return listener;
  if (w === 'me') return speaker;
  // him / her / them: the last person named before it (not the two talking), e.g. "Mr. Sato? I'll tell him"
  const said = (ctx.before || []).join(' \n ');
  const names = [...said.matchAll(/\b((?:Mr|Mrs|Ms)\.?\s+[A-Z][a-z]+|[A-Z][a-z]{2,})\b/g)].map((m) => m[1]).reverse();
  for (const n of names) { const id = S.reg.find(n, { prefer: Object.keys(S.st.inner) }); if (id && S.reg.has(id) && id !== speaker && id !== listener) return id; }
  for (const word of said.toLowerCase().match(/\b(mom|mum|mother|dad|father|sister|brother|boss)\b/g)?.reverse() || []) { const id = resolveTarget(S, word, speaker, ctx); if (id && id !== speaker && id !== listener) return id; }
  return null;
}
function resolveTarget(S, word, speaker, ctx = {}) {
  const w = String(word || '').toLowerCase().replace(/[.]/g, '').trim();
  if (PRONOUNS.has(w)) return resolvePronoun(S, w, speaker, ctx);
  if (!w || ['it', 'everyone', 'people', 'know', 'the', 'a'].includes(w)) return null;
  const rel = REL_WORDS[w];
  if (rel) {
    // a relative of the speaker: someone in the registry whose household or relation names the speaker
    const sp = S.reg.get(speaker), spName = sp?.name || '';
    const hit = S.reg.all().find((p) => (p.household?.members || []).includes(speaker) && new RegExp(rel, 'i').test(String(p.relation || ''))) || S.reg.all().find((p) => spName && String(p.relation || '').toLowerCase().includes(`${spName.toLowerCase()}'s ${rel}`));
    if (hit) return hit.id;
    if (rel === 'boss') { const wp = (S.st.inner[speaker]?.schedule || S.scheduleOf(speaker))?.place; if (wp === 'eat:Ramen Hoshi' && speaker !== 'p:mr. sato') return 'p:mr. sato'; }
    if (speaker === ME && rel === 'sister') return S.reg.has('p:keiko moriyama') ? 'p:keiko moriyama' : null;
    if (speaker === ME && rel === 'mother') return S.reg.has('p:setsuko moriyama') ? 'p:setsuko moriyama' : null;
    return null;
  }
  const id = S.reg.find(word, { prefer: Object.keys(S.st.inner) });
  return id && S.reg.has(id) ? id : null;
}

// ------------------------------------------------------------------ the registry
export const ACTIONS = {
  /** A friend looks at (or fixes) the scooter: a visit where the scooter is; what a non-mechanic can sort out gets
   *  sorted (petrol, a puncture); anything else he says needs Kazuo. A mechanic turns it into arrangeRepair. */
  scooterHelp: {
    label: () => 'a look at the scooter',
    schema: {},
    detect: (text) => (HELP_RX.test(text) && OFFER_RX.test(text) && !PAST_RX.test(text.replace(OFFER_RX, '')) ? {} : null),
    actor: (S, l, pid) => pid,                     // whoever proposed it, the other person is the one with the tools
    to: () => ME,
    feasible(S, p) {
      const sc = scooterOf(S);
      if (!sc?.owned) return { ok: false, reason: 'no scooter' };
      if (!sc.broken) return { ok: false, reason: 'the scooter is not broken' };
      if (sc.at === 'workshop') return { ok: false, reason: 'the scooter is already at the workshop' };
      if (isMechanic(S, p.actor)) return { ok: true, as: 'arrangeRepair', reason: 'a mechanic: he takes it to the workshop' };
      if (S.reg.get(p.actor)?.away) return { ok: false, reason: 'away' };
      const where = scooterWhere(S, sc);
      if (!where) return { ok: false, reason: `the scooter is at ${sc.at}, not somewhere they can meet` };
      return { ok: true, where, args: { fault: sc.broken, canFix: ['fuel', 'puncture'].includes(sc.broken) } };
    },
    plan: () => 'visit', minutes: 40, outdoor: true,
    execute(S, p, x) {
      const h = homeMod(S); if (!h?.scooterHelp) return { done: false, reason: 'no home module' };
      return h.scooterHelp({ t: x.now, by: p.actor, name: S.reg.first(p.actor), causes: x.causes });
    },
    claim: null,                                   // repairs are judged by the gate's own repair rule (the possession's history)
  },
  /** The workshop: Kazuo offers to fetch it (or is asked to), or Takeshi says he'll ring / take it to Kazuo, or a friend
   *  tells him to. Kazuo → a dated van pickup (home.arrangePickup); anyone else → his intention (home.noteRepairIntent). */
  arrangeRepair: {
    label: () => 'getting the scooter to the workshop',
    schema: {},
    detect: (text) => ((WORKSHOP_RX.test(text) || PICKUP_RX.test(text)) && OFFER_RX.test(text) ? {} : null),
    actor: (S, l, pid) => (isMechanic(S, pid) ? pid : ME),
    to: () => ME,
    selfBinding: true,                             // "I'll ring Kazuo" needs no answer
    feasible(S) {
      const sc = scooterOf(S);
      if (!sc?.owned) return { ok: false, reason: 'no scooter' };
      if (!sc.broken) return { ok: false, reason: 'the scooter is not broken' };
      if (sc.at === 'workshop') return { ok: false, reason: 'the scooter is already at the workshop' };
      if (sc.pickup) return { ok: false, reason: 'a pickup is already arranged' };
      return { ok: true };
    },
    plan: () => 'direct',
    execute(S, p, x) {
      const h = homeMod(S); if (!h) return { done: false, reason: 'no home module' };
      if (isMechanic(S, p.actor)) { const ev = h.arrangePickup?.({ t: x.now, causes: x.causes, via: 'chat', by: p.actor }) || null; return { done: !!ev, ev, reason: ev ? null : 'no pickup' }; }
      const ev = h.noteRepairIntent?.({ t: x.now, by: p.by, causes: x.causes }) || null;
      return { done: !!ev, ev, intent: true };
    },
    claim: null,
  },
  /** Food from one to the other (soup, udon, pickles, melon, mikan, bread): at the meeting this talk planned, else a
   *  drop-off at the recipient's home (left at the door if nobody answers). From him: only what is in his flat. */
  bring: {
    label: (S, p) => `${ITEMS[p.args.item]?.name || 'something'} ${p.to === ME ? `from ${first(S, p.actor)}` : `for ${first(S, p.to)}`}`,
    schema: { item: FOOD, now: 'boolean' },
    detect(text) {
      // handed over in the conversation itself ("here's some mikan for you", "I brought you pickles"): then and there
      const hand = HAND_RX.exec(text);
      if (hand) { const item = itemIn(text.slice(hand.index, hand.index + 50), { things: false }); if (item) return { item, now: true }; }
      if (!BRING_VERB.test(text) || !OFFER_RX.test(text) || /\b(thanks?|thank you)\b[^.?!]{0,20}\bfor\b/i.test(text)) return null;
      const m = BRING_VERB.exec(text), after = text.slice(m.index, m.index + 60);
      const item = itemIn(after, { things: false });
      return item ? { item } : null;
    },
    actor: (S, l, pid) => doer(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    feasible(S, p) {
      const it = ITEMS[p.args.item], why = unavailable(S, p.actor, p.now);
      if (why && why !== 'not in the registry' && /away/.test(why)) return { ok: false, reason: why };
      if (p.actor === ME) {
        const have = it.sku ? homeMod(S)?.haveItem?.(it.sku) || 0 : 0;
        if (!it.sku) return { ok: false, reason: `he has no ${it.name} to give (nothing like it in his flat)` };
        if (have < 1) return { ok: false, reason: `no ${it.name} in his flat` };
        return { ok: true, args: { qty: Math.min(have, Math.max(1, Math.round((it.qty || 2) / 2))) } };
      }
      const occ = String(S.reg.get(p.actor)?.occupation || '');
      return { ok: true, note: it.dish ? (/cook|chef|ramen|food|bak|stall|yatai/i.test(occ) ? `${first(S, p.actor)} cooks for a living` : 'made at home') : 'from a shop or their own kitchen' };
    },
    plan: (S, p) => (p.args.now ? 'now' : p.attachTo ? 'attach' : 'visit'), minutes: 20, unattended: (S, p) => p.to === ME,
    execute(S, p, x) {
      const h = homeMod(S), it = ITEMS[p.args.item]; if (!h) return { done: false, reason: 'no home module' };
      if (p.actor === ME) return h.giveAway({ t: x.now, sku: it.sku, qty: p.args.qty || 1, to: p.to, toName: first(S, p.to), causes: x.causes, ctx: x.ctx });
      return h.receiveGift({ t: x.now, key: p.args.item, name: it.dish ? `${it.name} (${it.servings} servings)` : it.name, sku: it.sku || null, qty: it.dish ? it.servings : it.qty, nut: it.nut || null, by: p.actor, byName: first(S, p.actor), causes: x.causes, door: !!x.door, ctx: x.ctx });
    },
    claim: { verbs: 'brought|dropped off|left|gave|handed|sent|made me|cooked me|made us|cooked for me|made for me', items: FOOD, thanks: true },
  },
  /** An umbrella or a book lent (or given back): a possession of theirs he now has, with its loan; giving it back ends
   *  the loan. In the moment ("here, take my umbrella"), at work, at the meeting, or at the recipient's door. */
  lend: {
    label: (S, p) => (p.args.back ? `${first(S, p.to)}'s ${p.args.item} back` : `${first(S, p.actor)}'s ${p.args.item}`),
    schema: { item: ['umbrella', 'book'], back: 'boolean' },
    detect(text) {
      if (!LEND_RX.test(text) || !OFFER_RX.test(text)) return null;
      const item = itemIn(text, { things: true });
      return item ? { item, back: BACK_RX.test(LEND_RX.exec(text)[0]) } : null;
    },
    actor: (S, l, pid) => doer(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    feasible(S, p) {
      const h = homeMod(S);
      if (p.args.back) {
        if (p.actor !== ME) return { ok: false, reason: 'nothing of his is out on loan' };
        const b = (h?.borrowedFrom?.(p.to) || []).find((x) => x.thing === p.args.item);
        return b ? { ok: true, args: { possId: b.id } } : { ok: false, reason: `he has no ${p.args.item} of ${first(S, p.to)}'s` };
      }
      if (p.actor === ME) {
        const own = (h?.possessions?.() || []).find((x) => (p.args.item === 'umbrella' ? x.id === 'umbrella' : x.kind === 'book' && !/library/i.test(x.name)) && !x.broken);
        return own ? { ok: true, args: { possId: own.id, lendOut: true } } : { ok: false, reason: `he has no ${p.args.item} to lend` };
      }
      const why = unavailable(S, p.actor, p.now); if (why === 'away') return { ok: false, reason: why };
      if ((h?.borrowedFrom?.(p.actor) || []).some((x) => x.thing === p.args.item)) return { ok: false, reason: `he already has ${first(S, p.actor)}'s ${p.args.item}` };
      return { ok: true, note: p.args.item === 'umbrella' ? 'everyone here owns an umbrella' : 'a book of their own' };
    },
    plan: (S, p) => (p.now && NOW_RX.test(p.quote?.[0] || '') ? 'now' : p.attachTo ? 'attach' : sameWork(S, p.actor, p.to) ? 'work' : 'visit'), minutes: 15,
    execute(S, p, x) {
      const h = homeMod(S); if (!h) return { done: false, reason: 'no home module' };
      if (p.actor === ME) {
        if (p.args.lendOut) { const r = h.giveAway({ t: x.now, possId: p.args.possId, to: p.to, toName: first(S, p.to), causes: x.causes, ctx: x.ctx }); return r; }
        return h.giveAway({ t: x.now, possId: p.args.possId, to: p.to, toName: first(S, p.to), causes: x.causes, ctx: x.ctx });
      }
      return h.lendIn({ t: x.now, thing: p.args.item, by: p.actor, byName: first(S, p.actor), causes: x.causes, ctx: x.ctx });
    },
    claim: { verbs: 'lent|loaned|gave', items: ['umbrella', 'book'], thanks: true, borrowed: true },
  },
  /** Help at home: the dishes and the cleaning, carrying the groceries, cooking together. From him to them: a visit. */
  help: {
    label: (S, p) => ({ groceries: 'help with the groceries', cook: 'cooking together', chores: 'help with the chores' }[p.args.what] || 'a hand'),
    schema: { what: ['groceries', 'cook', 'chores'] },
    detect(text) {
      if (!HELPW_RX.test(text) || !OFFER_RX.test(text) || HELP_RX.test(text)) return null;
      const what = HELP_WHAT(text); return what ? { what } : null;
    },
    actor: (S, l, pid) => doer(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    feasible(S, p) {
      const why = unavailable(S, p.actor, p.now); if (why === 'away') return { ok: false, reason: why };
      if (p.to !== ME) return { ok: true, where: homeWhere(S, p.to), note: 'at their place' };
      if (p.args.what === 'groceries') {
        const w = placeOfKind(S, 'supermarket', S.town?.resident?.home); if (!w) return { ok: false, reason: 'no supermarket in town' };
        // shopping together only where he can get to (his trip from home at his pace now; slots.mjs)
        const h = S.town?.resident?.home, trip = h ? travelH(S, ME, { x: h.x, z: h.z }, w.pos) : 0;
        if (trip > SLOTS.farH) return { ok: false, reason: `${w.name} is ~${Math.round(trip)} h away for him` };
        return { ok: true, where: w };
      }
      if (p.args.what === 'chores') { const c = homeMod(S)?.choresState?.(); if (c && c.dishes < 1 && c.dirt < 0.15) return { ok: false, reason: 'the flat is clean: nothing to help with' }; }
      return { ok: true, where: homeWhere(S, ME) };
    },
    plan: (S, p) => (p.attachTo && p.args.what !== 'groceries' ? 'attach' : 'visit'), minutes: 60,
    execute(S, p, x) {
      if (p.to !== ME) return { done: true, ev: x.jev, note: 'they did it together' };
      const h = homeMod(S); if (!h) return { done: false, reason: 'no home module' };
      return h.helpWith({ t: x.now, what: p.args.what, by: p.actor, byName: first(S, p.actor), causes: x.causes, ctx: x.ctx });
    },
    claim: { verbs: 'helped me with|helped me carry|helped with|helped me', items: ['groceries', 'shopping', 'bags', 'dishes', 'cleaning', 'cooking'], helpWords: true },
  },
  /** A call or a LINE message to see how he is (or his own "I'll call you tonight"). No phone or LINE: a visit instead. */
  checkOn: {
    label: (S, p) => (p.actor === ME ? `calling ${first(S, p.to)}` : `${first(S, p.actor)} checking on him`),
    schema: {},
    detect: (text) => (CALL_RX.test(text) && OFFER_RX.test(text) && !/\bcall you (?:over|out|up front)\b/i.test(text) ? {} : null),
    actor: (S, l, pid) => (/\b(call me|ring me|text me|message me|check (?:in )?on me)\b/i.test(l?.text || '') ? listenerOf(l, pid) : speakerOf(l, pid)),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    selfBinding: true,
    feasible(S, p) {
      const other = p.actor === ME ? p.to : p.actor, c = S.reg.get(other)?.contact || {};
      if (S.reg.get(other)?.away && !c.line && !c.phone) return { ok: false, reason: 'away, no way to reach' };
      const when = resolveWhen(S, p.tail, p.now, other);
      // "I'll call you when the last bowl clears" at the counter: they are side by side at work then, not on the phone
      if (sameWork(S, ME, other) && ((heWorks(S, when.t) && worksDuring(S, other, when.t, when.t + 0.1)) || (p.atWork && when.vague && !/\b(tonight|later|tomorrow|this evening|after (?:work|my shift|your shift|the shift|we close)|when you'?re home)\b/i.test(p.quote?.[0] || '')))) return { ok: false, reason: 'together at work then: a word across the counter, not a call' };
      if (!c.phone && !c.line) return p.actor === ME ? { ok: false, reason: `no number for ${first(S, other)}` } : { ok: true, as: 'visit', reason: 'no phone or LINE: drops by instead' };
      return { ok: true, when, args: { via: c.phone ? 'phone' : 'LINE' } };
    },
    plan: (S, p) => (p.actor === ME ? 'intent' : 'remote'),
    execute(S, p, x) { return { done: true, ev: x.ev || null }; },
    claim: { verbs: 'called|rang|phoned|texted|messaged|checked on|checked in on', items: null, contact: true },
  },
  /** Drop by (check on him at home), when a call can't: a plain visit commitment at his place. */
  visit: {
    label: (S, p) => `${first(S, p.actor)} dropping by`,
    schema: {},
    detect: () => null,                            // only ever reached from another type (checkOn with no phone)
    actor: (S, l, pid) => pid, to: () => ME,
    feasible(S, p) { const why = unavailable(S, p.actor, p.now); return why === 'away' ? { ok: false, reason: why } : { ok: true, where: homeWhere(S, p.to) }; },
    plan: () => 'visit', minutes: 45,
    execute(S, p, x) { return { done: true, ev: x.jev }; },
    claim: { verbs: 'dropped by|came over|came round|came by|stopped by|popped in|visited', items: null, visit: true },
  },
  /** Going with him to the clinic (or he with them): a meeting at the clinic; kept → the clinic visit, together. */
  accompany: {
    label: (S, p) => `${p.actor === ME ? `going with ${first(S, p.to)}` : `${first(S, p.actor)} going with him`} to the ${p.args.to}`,
    schema: { to: ['clinic', 'hospital', 'pharmacy'], mode: ['walk', 'drive'] },
    detect(text) {
      const m = CLINIC_RX.exec(text); if (!m || !OFFER_RX.test(text)) return null;
      const to = /hospital/i.test(m[2]) ? 'hospital' : /pharmacy/i.test(m[2]) ? 'pharmacy' : 'clinic';
      return { to, mode: /\b(drive|ride|lift)\b/i.test(m[0]) ? 'drive' : 'walk' };
    },
    actor: (S, l, pid) => doer(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    feasible(S, p) {
      const why = unavailable(S, p.actor, p.now); if (why === 'away') return { ok: false, reason: why };
      const kind = p.args.to === 'hospital' ? 'clinic' : p.args.to;   // a lift "to the hospital" for a sore ankle is the clinic
      const where = placeOfKind(S, kind, S.town?.resident?.home);
      if (!where) return { ok: false, reason: `no ${kind} in town` };
      const body = (p.ctx?.body ? p.ctx : ctxOf(S)).body;
      if (p.to === ME && body && !(body.conds || []).some((c) => c.sev > 0.05) && !(body.painMax >= 3)) return { ok: false, reason: 'he is not unwell: nothing to see the doctor about' };
      const note = p.args.mode === 'drive' ? `no car on record for ${first(S, p.actor)}: they walk` : null;
      return { ok: true, where, args: { to: kind, mode: 'walk' }, note };
    },
    plan: () => 'visit', minutes: 75,
    execute(S, p, x) {
      if (p.to !== ME) return { done: true, ev: x.jev, note: 'went with them' };
      const b = mod(S, 'body'); const ctx = x.ctx;
      const o = (() => { try { return (b?.options?.(ctx) || []).find((q) => q.id === 'clinic' || q.id === 'clinic:followUp'); } catch { return null; } })();
      if (!o) return { done: false, reason: 'the clinic had nothing for him (closed, or he was well)' };
      try { b.begin?.(o, ctx); b.end?.(o, ctx); } catch (e) { return { done: false, reason: String(e?.message || e).slice(0, 80) }; }
      const ev = S.emit({ type: 'accompanied', t: x.now, actors: [ME, p.actor], causes: x.causes, place: p.where?.placeId || p.where?.name, perceived: true, effects: { to: p.args.to, by: p.actor, clinic: o.id }, text: `${S.reg.displayName(p.actor)} went with Takeshi to ${p.where?.name || 'the clinic'}`, line: `[people] ${first(S, p.actor)} goes with him to see the doctor at ${p.where?.name || 'the clinic'}` });
      return { done: true, ev };
    },
    claim: { verbs: 'walked me to|took me to|drove me to|went with me to|came with me to', items: ['clinic', 'doctor', 'hospital', 'pharmacy'], place: true },
  },
  /** Passing something on ("I'll let Mom know you're okay", "I'll tell Mr. Sato"): the person told now knows it (their
   *  memory), which can come back to him (a word from them). About the scooter and Kazuo: that is arrangeRepair. */
  passOn: {
    label: (S, p) => `${first(S, p.actor)} telling ${S.reg.displayName(p.args.target)}`,
    schema: { target: 'string', about: 'string' },
    detect(text) {
      const m = TELL_RX.exec(text); if (!m) return null;
      if (/^let$/i.test(m[1]) && !/\bknow$/i.test(m[0])) return null;   // "I'll let you handle it" passes nothing on (only "let X know")
      if (/kazuo|workshop|mechanic/i.test(m[2]) && /scooter|bike|engine|chain|van|it\b/i.test(text)) return null;   // arrangeRepair
      const about = clip(text.slice(m.index + m[0].length).replace(/^[\s,:-]*(?:that\s+)?/i, '') || text, 90);
      return { targetWord: m[2], about };
    },
    actor: (S, l, pid) => doer(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    selfBinding: true,
    feasible(S, p) {
      const pron = PRONOUNS.has(String(p.args.targetWord || '').toLowerCase());
      const target = resolveTarget(S, p.args.targetWord, p.actor, { with: p.with, before: p.before || [] });
      if (!target) return { ok: false, reason: pron ? `"${p.args.targetWord}": nobody named in the conversation` : `"${p.args.targetWord}" is nobody in the registry` };
      if (target === p.to && p.actor === ME && target === p.with) return { ok: true, args: { target, about: p.args.about } };   // "I'll let you know": his word to them, later
      if (target === p.actor || target === ME && p.actor === ME) return { ok: false, reason: 'telling themselves' };
      if (target === KAZUO && scooterOf(S)?.broken) return { ok: true, as: 'arrangeRepair', reason: 'telling Kazuo about the scooter: the workshop' };
      if (target === ME) return { ok: false, reason: pron ? 'a word to him later, not news for someone else' : 'he already heard it' };
      const why = unavailable(S, p.actor, p.now); if (why === 'away' && !S.reg.get(p.actor)?.contact?.line) return { ok: false, reason: why };
      return { ok: true, args: { target, about: p.args.about } };
    },
    plan: (S, p) => (p.actor === ME ? 'intent' : 'later'),
    execute(S, p, x) {
      const target = p.args.target, tname = S.reg.displayName(target), by = first(S, p.actor);
      const ev = S.emit({ type: 'newsPassed', t: x.now, actors: [p.actor, target], causes: x.causes, perceived: p.actor === ME ? true : 'partial', effects: { from: p.actor, to: target, about: p.args.about, proposal: p.id },
        text: `${S.reg.displayName(p.actor)} told ${tname}: ${p.args.about}`, line: p.actor === ME ? undefined : `[people] ${by} tells ${tname}: “${clip(p.args.about, 80)}”` });
      if (target !== ME) S.remember(target, { t: x.now, kind: 'heard', what: `${by} told me: ${clip(p.args.about, 70)}`, feel: 0.3, ev });
      // a word back to him from the person told, if they are close enough to care and can reach him
      const tp = S.reg.get(target), tie = S.st.ties[target];
      if (p.actor !== ME && tp?.contact?.line && (tie?.closeness || 0) >= 3 && S.rng.draw(clamp(tp.personality?.A ?? 0.5, 0.2, 0.85), 'social', 'actions', 'passOnReply', p.id)) {
        S.st.phone.pending.push({ reply: true, from: target, t: r2(x.now + 0.5 + S.rng.u('social', 'actions', 'passOnT', p.id) * 2), text: `${by} told me how you are. Take care of yourself, Takeshi.`, causes: [ev] });
        S.st.phone.pending.sort((a, b) => a.t - b.t);
      }
      return { done: true, ev };
    },
    claim: null,
  },
  /** "My treat": the payer covers the outing this talk planned. From him: a real payment (economy). From them: recorded. */
  treat: {
    label: (S, p) => `${p.actor === ME ? 'his' : `${first(S, p.actor)}'s`} treat`,
    schema: {},
    detect: (text) => (TREAT_RX.test(text) ? {} : null),
    actor: (S, l, pid) => speakerOf(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    selfBinding: true,
    feasible(S, p) {
      const c = p.attachTo ? S.st.commitments.open.find((x) => x.id === p.attachTo) : S.st.commitments.open.find((x) => x.who.includes(p.with) && x.when.t - p.now < 48 && x.when.t > p.now - 1);
      if (!c) return { ok: false, reason: 'nothing planned to pay for' };
      const yen = ACTIONS_CFG.treatYen[c.what];
      if (!yen) return { ok: false, reason: `${c.label} costs nothing` };
      if (p.actor === ME) { const w = S.wallet?.() ?? Infinity; if (w < yen) return { ok: false, reason: `he has ¥${w}, not ¥${yen}` }; }
      return { ok: true, attachTo: c.id, args: { yen, what: c.what } };
    },
    plan: () => 'attach',
    execute(S, p, x) {
      const yen = p.args.yen;
      if (p.actor === ME) {
        const e = mod(S, 'economy'); if (!e?.pay) return { done: false, reason: 'no economy' };
        const w = S.wallet?.() ?? Infinity; if (w < yen) return { done: false, reason: `short of money (¥${w})` };
        let r; try { r = e.pay(yen, { what: `${p.args.what} for two (his treat, ${first(S, p.to)})`, place: p.where?.placeId || p.where?.name || null, cat: 'eating out', causes: x.causes, t: x.now }); } catch (err) { r = { ok: false, reason: String(err?.message || err) }; }
        if (r && r.ok === false) return { done: false, reason: r.reason || 'payment failed' };
        const ev = S.emit({ type: 'treated', t: x.now, actors: [ME, p.to], causes: x.causes, perceived: true, effects: { by: ME, for: p.to, yen }, text: `Takeshi paid for ${p.args.what} with ${S.reg.displayName(p.to)} (¥${yen})`, line: `[money] He pays for the ${p.args.what} for both of them (¥${yen.toLocaleString('en-US')}, his treat).` });
        return { done: true, ev };
      }
      const ev = S.emit({ type: 'treated', t: x.now, actors: [p.actor, ME], causes: x.causes, perceived: true, effects: { by: p.actor, for: ME, yen }, text: `${S.reg.displayName(p.actor)} paid for ${p.args.what} (their treat)`, line: `[people] ${first(S, p.actor)} pays for the ${p.args.what} (their treat).` });
      return { done: true, ev, owed: yen };
    },
    claim: { verbs: 'treated me|paid for|picked up the (?:bill|tab)|bought me', items: null, treat: true },
  },
  /** "I'll pay you back": only a debt on record (their treat) is paid back, in person, then and there. */
  payBack: {
    label: (S, p) => `paying ${first(S, p.to)} back`,
    schema: { yen: 'number' },
    detect: (text) => (PAYBACK_RX.test(text) && PROMISE_RX.test(text) ? {} : null),
    actor: (S, l, pid) => speakerOf(l, pid),
    to: (S, l, pid, actor) => (actor === ME ? pid : ME),
    selfBinding: true,
    feasible(S, p) {
      if (p.actor !== ME) return { ok: false, reason: 'he owes them nothing on record' };
      const d = (S.st.actions.deeds || []).filter((x) => x.type === 'treat' && x.actor === p.to && x.to === ME && !x.repaid && p.now - x.t < 24 * 60);
      if (!d.length) return { ok: false, reason: `no debt to ${first(S, p.to)} on record` };
      const yen = Math.round(d.reduce((a, x) => a + (x.yen || 0), 0) / 2);
      const w = S.wallet?.() ?? Infinity; if (w < yen) return { ok: false, reason: `he has ¥${w}, not ¥${yen}` };
      return { ok: true, args: { yen, deeds: d.map((x) => x.rec) } };
    },
    plan: () => 'now',
    execute(S, p, x) {
      const e = mod(S, 'economy'); if (!e?.pay) return { done: false, reason: 'no economy' };
      let r; try { r = e.pay(p.args.yen, { what: `paid ${first(S, p.to)} back (their treat)`, cat: 'other', causes: x.causes, t: x.now }); } catch (err) { r = { ok: false, reason: String(err?.message || err) }; }
      if (r && r.ok === false) return { done: false, reason: r.reason || 'payment failed' };
      for (const d of S.st.actions.deeds) if (p.args.deeds.includes(d.rec)) d.repaid = r2(x.now);
      const ev = S.emit({ type: 'paidBack', t: x.now, actors: [ME, p.to], causes: x.causes, perceived: true, effects: { to: p.to, yen: p.args.yen }, text: `Takeshi paid ${S.reg.displayName(p.to)} back ¥${p.args.yen}`, line: `[money] He pays ${first(S, p.to)} back his half (¥${p.args.yen.toLocaleString('en-US')}).` });
      return { done: true, ev };
    },
    claim: null,
  },
};
export const ACTION_TYPES = Object.keys(ACTIONS);

/** The schema check: every declared arg present and of its type (an array = the allowed values). */
export function checkSchema(type, args = {}) {
  const A = ACTIONS[type]; if (!A) return `unknown action type ${type}`;
  for (const [k, spec] of Object.entries(A.schema || {})) {
    const v = args[k];
    if (v === undefined) continue;   // optional until feasibility fills it
    if (Array.isArray(spec) ? !spec.includes(v) : typeof v !== spec) return `${type}.${k}: ${JSON.stringify(v)} is not ${Array.isArray(spec) ? spec.join('|') : spec}`;
  }
  return null;
}

// ------------------------------------------------------------------ state
export function actionsState(S) {
  const A = (S.st.actions ||= {});
  if (A.schema !== ACTIONS_CFG.schema) {
    A.recent ||= []; A.stats ||= {};
    A.schema = ACTIONS_CFG.schema; A.seq ||= 0; A.since ??= r2(S.now());
    A.byType ||= {}; A.pending ||= []; A.intents ||= []; A.deeds ||= [];
  }
  return A;
}
const bt = (A, type) => (A.byType[type] ||= { proposed: 0, agreed: 0, infeasible: 0, scheduled: 0, done: 0, failed: 0, downgraded: 0 });
function record(S, rec) {
  const A = actionsState(S);
  A.recent.push(rec);
  const gone = capArray(A.recent, ACTIONS_CFG.keepRecent); for (const g of gone) S.archive('action', g);
  const k = `${rec.type}: ${String(rec.status).split(':')[0]}`; A.stats[k] = (A.stats[k] || 0) + 1;
  const b = bt(A, rec.type); b.proposed++;
  if (rec.status === 'confirmed') b.confirmed = (b.confirmed || 0) + 1;
  else if (rec.status !== 'not agreed') b.agreed++;
  if (rec.status === 'infeasible') b.infeasible++;
  if (rec.status === 'scheduled') b.scheduled++;
  if (rec.became) b.downgraded++;
  return rec;
}
const recOf = (S, id) => actionsState(S).recent.find((r) => r.id === id) || null;
/** The outcome of a scheduled proposal: done / failed (with its reason) / no effect. Counted once. */
function settle(S, rec, status, { reason = null, ev = null, t } = {}) {
  if (!rec || rec.outcome) return rec;
  const A = actionsState(S);
  rec.outcome = { status, t: r2(t ?? S.now()), reason, ev };
  rec.status = status === 'done' ? 'done' : status === 'failed' ? 'failed' : 'no effect';
  if (status !== 'done' && reason) rec.reason = reason;   // why it failed, on the record itself (not only in .outcome)
  const b = bt(A, rec.type);
  if (status === 'done') b.done++; else if (status === 'failed') b.failed++; else b.noEffect = (b.noEffect || 0) + 1;
  if (status === 'failed') { const k = clip(String(reason || 'no reason recorded'), 80); b.why = b.why || {}; b.why[k] = (b.why[k] || 0) + 1; const ks = Object.keys(b.why); if (ks.length > 24) delete b.why[ks[0]]; }
  const k = `${rec.type}: ${rec.status}`; A.stats[k] = (A.stats[k] || 0) + 1;
  return rec;
}
function deed(S, rec, res, t) {
  const A = actionsState(S);
  A.deeds.push({ t: r2(t), type: rec.type, actor: rec.actor, to: rec.to, item: rec.args?.item || rec.args?.what || rec.args?.to || null, ev: res?.ev || null, rec: rec.id, ...(res?.owed ? { yen: res.owed } : {}) });
  const gone = capArray(A.deeds, ACTIONS_CFG.keepDeeds); for (const g of gone) S.archive('deed', g);
}

// ------------------------------------------------------------------ from a conversation
/**
 * extractActions(S, chat, ctx) — chat = { with, lines: [{ me, text }], t, ev, made?: [commitment], confirmed? } →
 * [record]. A line proposes an action; the other side's next line must accept it (an offer he thanks for, a request
 * they agree to). A promise that binds only the speaker ("I'll ring Kazuo", "I'll call you tonight") needs no answer
 * unless the answer refuses. Deterministic; every outcome is recorded.
 */
export function extractActions(S, chat, ctx = {}) {
  const pid = S.reg.canonId(chat.with), out = [];
  if (!pid || !Array.isArray(chat.lines) || !chat.lines.length) return out;
  actionsState(S);
  const now = chat.t ?? ctx.t, lines = chat.lines.map((l) => ({ me: !!l.me, text: String(l.text || '') }));
  const done = new Set();
  const planned = [...(chat.made || []), ...(chat.confirmed || [])].filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    for (const [type, A] of Object.entries(ACTIONS)) {
      if (done.has(type)) continue;
      let args = null; try { args = A.detect(l.text); } catch { args = null; }
      if (!args) continue;
      if (type === 'passOn' && (ACTIONS.arrangeRepair.detect(l.text))) continue;
      const reply = lines.slice(i + 1).find((x) => x.me !== l.me);
      const refused = !!reply && REFUSE_RX.test(reply.text) && !ACCEPT_RX.test(reply.text.replace(REFUSE_RX, ''));
      const yes = !!reply && (ACCEPT_RX.test(reply.text) || THANKS_RX.test(reply.text)) && !REFUSE_RX.test(reply.text);
      const own = A.selfBinding && PROMISE_RX.test(l.text) && doer(l, pid) === speakerOf(l, pid);
      const accepted = !refused && (yes || own || (type === 'arrangeRepair' && l.me && PROMISE_RX.test(l.text)));
      const actor = A.actor(S, l, pid, args);
      const rec = { type, t: r2(now), with: pid, by: l.me ? ME : pid, actor, quote: clip(l.text, 120), reply: reply ? clip(reply.text, 80) : null };
      if (!accepted) { out.push(record(S, { id: nextId(S, now), ...rec, status: 'not agreed', reason: refused ? 'refused' : reply ? 'no yes' : 'no answer' })); continue; }
      done.add(type);
      if ((IF_RX.test(l.text) && !yes) || /\blet me know if\b|\bin case\b/i.test(l.text)) { out.push(record(S, { id: nextId(S, now), ...rec, status: 'not agreed', reason: 'an offer for if he asks' })); continue; }
      const to = A.to(S, l, pid, actor);
      const attach = planned.find((c) => c.status === 'open');
      const p = { type, actor, to, args, ctx: ctx?.activity ? ctx : null, by: rec.by, with: pid, now, tail: lines.slice(i).map((x) => x.text).join(' \n '), before: lines.slice(0, i + 1).map((x) => x.text), quote: [l.text, reply?.text].filter(Boolean), chatEv: chat.ev || null, attachTo: attach?.id || null, atWork: !!chat.atWork };
      out.push(apply(S, p, rec, ctx));
    }
  }
  // the outings the commitment pass made from this talk are proposals too ('meet'): said → done is counted for all
  for (const c of chat.made || []) { const r = meetRecord(S, c, pid, now); if (r) out.push(r); }
  return out;
}
/** An outing a conversation planned (either pass: the patterns or the follow-up's plans) is a 'meet' proposal. */
export function meetRecord(S, c, pid, now) {
  if (!c || c.actionRec || c.action) return null;
  actionsState(S);
  if (c.status !== 'open') { const r = record(S, { id: nextId(S, now), type: 'meet', t: r2(now), with: pid, by: c.by, actor: c.by, to: c.by === ME ? pid : ME, args: { what: c.what }, quote: clip(c.quote?.[0] || '', 120), status: 'infeasible', reason: c.reason, commitment: c.id }); c.actionRec = r.id; return r; }
  const r = record(S, { id: nextId(S, now), type: 'meet', t: r2(now), with: pid, by: c.by, actor: c.by, to: c.by === ME ? pid : ME, args: { what: c.what }, quote: clip(c.quote?.[0] || '', 120), reply: c.quote?.[1] ? clip(c.quote[1], 80) : null, status: 'scheduled', delivery: 'visit', commitment: c.id, when: { t: c.when.t, phrase: whenText(c) }, where: c.where?.name || null, ev: c.ev, ...(c.when.fitted?.moved ? { fitted: c.when.fitted.why } : {}) });
  c.actionRec = r.id; bt(actionsState(S), 'meet');
  return r;
}
function nextId(S, now) { const A = actionsState(S); return `a${dayOf(now)}-${++A.seq}`; }

/** Validate (schema → feasibility → maybe another type) → plan → schedule; recorded and emitted either way. */
function apply(S, p, rec, ctx, depth = 0) {
  const A = ACTIONS[p.type];
  rec.id ||= nextId(S, p.now);
  p.id = rec.id;
  const bad = checkSchema(p.type, p.args);
  if (bad) return record(S, { ...rec, status: 'infeasible', reason: `schema: ${bad}` });
  let v;
  try { v = A.feasible(S, p) || { ok: false, reason: 'no verdict' }; } catch (e) { return record(S, { ...rec, status: 'error', reason: String(e?.message || e).slice(0, 120) }); }
  if (v.ok && v.as && v.as !== p.type && depth < 2) {
    const B = ACTIONS[v.as];
    const np = { ...p, type: v.as, actor: B.actor(S, null, p.actor === ME ? p.with : p.actor, p.args), args: v.as === 'visit' ? {} : v.as === 'arrangeRepair' ? {} : p.args };
    if (v.as === 'arrangeRepair') np.actor = isMechanic(S, p.actor) ? p.actor : ME;
    if (v.as === 'visit') np.actor = p.actor;
    np.to = B.to(S, null, p.with, np.actor);
    return apply(S, np, { ...rec, type: v.as, actor: np.actor, became: `${p.type} → ${v.as} (${v.reason})` }, ctx, depth + 1);
  }
  const base = { ...rec, actor: p.actor, to: p.to, args: { ...p.args, ...(v.args || {}) } };
  p.args = base.args;
  const evP = S.emit({ type: 'actionProposed', t: p.now, actors: [p.actor, p.to].filter((x, i, a) => x && a.indexOf(x) === i), causes: [p.chatEv].filter(Boolean), perceived: true,
    effects: { id: rec.id, type: p.type, actor: p.actor, to: p.to, args: slimArgs(base.args), feasible: !!v.ok, reason: v.ok ? v.note || null : v.reason, became: rec.became || null },
    text: `${S.reg.displayName(p.by)} ${p.by === p.actor ? 'offered' : 'asked for'}: ${A.label(S, p)} — ${v.ok ? 'feasible' : `not feasible: ${v.reason}`}` });
  base.ev = evP;
  if (!v.ok) return record(S, { ...base, status: 'infeasible', reason: v.reason });
  if (v.attachTo) p.attachTo = v.attachTo;
  // said again (the same offer in a later talk, or twice in one): it confirms the one already waiting, nothing new
  const key = (q) => `${q.type}|${q.actor}|${q.to}|${q.args?.item || q.args?.what || q.args?.target || q.args?.to || ''}|${q.args?.back ? 'back' : ''}`;
  const same = actionsState(S).pending.find((q) => key(q) === key({ ...p, args: base.args })) || actionsState(S).intents.find((I) => p.actor === ME && I.type === p.type && I.to === (p.type === 'passOn' ? base.args.target : p.to));
  if (same) { const r0 = recOf(S, same.id); if (r0) r0.confirmations = (r0.confirmations || 0) + 1; return record(S, { ...base, status: 'confirmed', reason: `said again: ${same.id} is already waiting` }); }
  p.where = v.where || null; p.note = v.note || null;
  let delivery = A.plan(S, p);
  if (delivery === 'attach' && !p.attachTo) delivery = 'visit';
  p.causes = [p.chatEv, evP].filter(Boolean);
  let res = null;
  try { res = schedule(S, p, delivery, v, ctx); } catch (e) { return record(S, { ...base, status: 'error', reason: String(e?.message || e).slice(0, 120) }); }
  const out = record(S, { ...base, status: res?.status || 'scheduled', reason: res?.reason || v.note || null, delivery, commitment: res?.commitment || null, when: res?.when || null, where: res?.where || p.where?.name || null, effectEv: res?.ev || null });
  if (res?.done) { settle(S, out, res.done.done ? 'done' : 'failed', { reason: res.done.reason || null, ev: res.done.ev || null, t: p.now }); if (res.done.done) deed(S, out, res.done, p.now); }
  return out;
}
const slimArgs = (a) => Object.fromEntries(Object.entries(a || {}).filter(([k]) => !['deeds'].includes(k)));

/** How the accepted proposal will happen (see the header): → { status, commitment?, when?, where?, ev?, done? } */
function schedule(S, p, delivery, v, ctx) {
  const A = ACTIONS[p.type], now = p.now, xctx = ctx?.activity ? ctx : ctxOf(S);
  const act = { key: p.type, label: A.label(S, p), minutes: A.minutes || 30, outdoor: !!A.outdoor };
  if (delivery === 'direct' || delivery === 'now') {
    const r = A.execute(S, p, { now, causes: p.causes, ctx: xctx });
    return { status: r?.done ? 'scheduled' : 'no effect', reason: r?.reason || null, ev: r?.ev || null, done: r || { done: false, reason: 'nothing happened' } };
  }
  if (delivery === 'attach') {
    const c = S.st.commitments.open.find((x) => x.id === p.attachTo);
    if (!c) return { status: 'no effect', reason: 'the meeting it belonged to is gone' };
    (c.attached ||= []).push(p.id);
    storeP(S, p);
    return { status: 'scheduled', commitment: c.id, when: { t: c.when.t, phrase: whenText(c) }, where: c.where?.name };
  }
  if (delivery === 'visit') {
    const other = p.actor === ME ? p.to : p.actor;
    let w0 = resolveWhen(S, p.tail, now, other);
    if (w0.key === 'afterShift' && p.by === other) w0 = { ...w0, vague: true };   // "after my shift", said by them: theirs, not his
    let when = fitTime(S, other, w0, (A.minutes || 30) / 60, now);
    // a shop has hours: the groceries are carried while it is open (else the actor's next afternoon off)
    const hrs = p.where?.placeId ? extraPlaces().find((x) => x.id === p.where.placeId)?.hours : null;
    const shopHours = Array.isArray(hrs) ? hrs : Array.isArray(hrs?.default?.[0]) ? hrs.default[0] : null;
    if (Array.isArray(shopHours) && (hourOf(when.t) < shopHours[0] || hourOf(when.t) + (A.minutes || 30) / 60 > shopHours[1])) {
      const sch = S.st.inner[other]?.schedule || S.scheduleOf(other), d = dayOf(when.t);
      let t2 = null; for (let k = 1; k <= 7 && t2 == null; k++) if (!sch?.shift || sch.daysOff?.includes((d + k) % 7)) t2 = tOfDay(d + k, 14);
      when = { ...when, t: r2(t2 ?? tOfDay(d + 1, 14)), phrase: [when.phrase, `while ${p.where.name} is open`].filter(Boolean).join(', '), vague: false };
    }
    const where = p.where || homeWhere(S, p.to);
    const c = makeCommitment(S, { who: [ME, other], act, when, where, now, by: p.by, quote: p.quote, origin: p.chatEv || null });
    if (c.status !== 'open') return { status: 'infeasible', reason: c.reason, commitment: c.id };   // no time both could keep
    c.action = { type: p.type, actor: p.actor, rec: p.id, fault: p.args.fault };
    c.actionRec = p.id;
    storeP(S, p);
    return { status: 'scheduled', commitment: c.id, when: { t: c.when.t, phrase: whenText(c) }, where: where.name, ev: c.ev };
  }
  if (delivery === 'remote') {
    const when = v.when || resolveWhen(S, p.tail, now, p.actor);
    const t = Math.max(now + 0.3, when.t);
    const topic = 'how he is; checking in as promised';
    let call = null;
    if (p.args.via === 'phone') call = scheduleCall(S, p.actor, t, 'check on him', topic, p.causes);
    if (call) call.action = p.id;
    else S.st.phone.pending.push({ reply: true, from: p.actor, t: r2(t), text: 'Checking in like I said — how are you doing?', causes: p.causes, action: p.id }), S.st.phone.pending.sort((a, b) => a.t - b.t);
    storeP(S, p, { at: r2(t), kind: 'remote', until: r2(t + 2) });
    const ev = S.emit({ type: 'actionScheduled', t: now, actors: [p.actor, ME], causes: p.causes, perceived: true, effects: { id: p.id, type: p.type, at: r2(t), via: p.args.via }, text: `${S.reg.displayName(p.actor)} will ${p.args.via === 'phone' ? 'call' : 'message'} Takeshi to check on him (${DOW[dayOf(t) % 7]} ${hhmm(hourOf(t))})`, line: `[people] ${first(S, p.actor)} will ${p.args.via === 'phone' ? 'call' : 'message'} to see how he is (${DOW[dayOf(t) % 7]} ${hhmm(hourOf(t))})` });
    return { status: 'scheduled', when: { t: r2(t), phrase: when.phrase }, ev };
  }
  if (delivery === 'intent') {
    const when = p.type === 'checkOn' ? (v.when || resolveWhen(S, p.tail, now, p.to)) : resolveWhen(S, p.tail, now, p.to);
    const target = p.type === 'passOn' ? p.args.target : p.to;
    const I = { id: p.id, type: p.type, to: target, asked: p.with, due: r2(Math.max(now + 0.2, when.t)), until: r2(Math.max(now + 0.2, when.t) + ACTIONS_CFG.intentHours), causes: p.causes };
    actionsState(S).intents.push(I); capArray(actionsState(S).intents, 20);
    storeP(S, p);
    return { status: 'scheduled', when: { t: I.due, phrase: when.phrase } };
  }
  if (delivery === 'work' || delivery === 'later') {
    const when = resolveWhen(S, p.tail, now, p.actor);
    // passing word on happens at the next chance (the day words are about the news, not the telling)
    // at work: from the day that was said (or now) until they are next on the same shift (within 3 days)
    const at = r2(p.type === 'passOn' ? now + 0.5 : delivery === 'work' ? Math.max(now + 0.5, when.phrase && /tomorrow|day|weekend/i.test(when.phrase) ? tOfDay(dayOf(when.t), 0) : now + 0.5) : Math.max(now + 0.5, when.t));
    storeP(S, p, { at, kind: delivery, until: r2(at + (delivery === 'work' ? ACTIONS_CFG.workWindowH : ACTIONS_CFG.laterWindowH)) });
    return { status: 'scheduled', when: { t: at, phrase: when.phrase } };
  }
  return { status: 'no effect', reason: `no way to carry out ${delivery}` };
}
/** No time was said ("I'll bring you soup"): the person doing it picks a time they can — after their shift, or on their
 *  next day off in the afternoon. A time that was said is kept (they may still have to cancel, commitments.decide). */
function fitTime(S, pid, when, durH, now) {
  if (!when.vague || pid === ME) return when;
  const busy = (t0) => { for (let t = t0; t <= t0 + durH; t += 0.25) if (['work', 'break'].includes(whereabouts(S, pid, t).state)) return true; return false; };
  if (!busy(when.t)) return when;
  const sch = S.st.inner[pid]?.schedule || S.scheduleOf(pid), d = dayOf(when.t);
  const end = sch?.shift?.[1];
  let t = end != null && end + 0.3 <= 21.75 ? tOfDay(d, end + 0.3) : null, phrase = `after ${S.reg.first(pid)}'s shift`;
  if (t == null || t < now + 0.3) {
    t = null;
    for (let k = 1; k <= 7 && t == null; k++) if (sch?.daysOff?.includes((d + k) % 7)) t = tOfDay(d + k, 14);
    t ??= tOfDay(d + 1, 21.3); phrase = `${S.reg.first(pid)}'s day off`;
  }
  return { ...when, t: r2(t), phrase: [when.phrase, phrase].filter(Boolean).join(', '), fitted: true, vague: false };
}

/** The full proposal is kept with the pending list (execution needs args, where, causes); the record is the summary. */
function storeP(S, p, extra = {}) {
  const A = actionsState(S);
  A.pending.push({ id: p.id, type: p.type, actor: p.actor, to: p.to, with: p.with, by: p.by, args: p.args, where: p.where ? { placeId: p.where.placeId, name: p.where.name, home: p.where.home, pos: p.where.pos } : null, causes: p.causes, quote: p.quote, ...extra });
  const gone = capArray(A.pending, ACTIONS_CFG.keepPending);
  for (const g of gone) settle(S, recOf(S, g.id), 'failed', { reason: 'too many pending; lapsed' });
}
const pendingOf = (S, id) => actionsState(S).pending.find((x) => x.id === id) || null;
const dropPending = (S, id) => { const A = actionsState(S); A.pending = A.pending.filter((x) => x.id !== id); };

/** Carry out a stored proposal now: effect, settle, deed, tie. */
function run(S, q, x) {
  const A = ACTIONS[q.type], rec = recOf(S, q.id);
  let r = null;
  try { r = A.execute(S, q, x); } catch (e) { r = { done: false, reason: String(e?.message || e).slice(0, 120) }; }
  dropPending(S, q.id);
  if (r?.done) {
    settle(S, rec, 'done', { ev: r.ev || null, t: x.now, reason: x.door ? 'left at his door' : r.note || null });
    if (rec) deed(S, rec, r, x.now);
    const other = q.actor === ME ? q.to : q.actor, tie = S.st.ties[other];
    if (tie && q.actor !== ME) S.relDelta(other, ACTIONS_CFG.feelings.done, `${first(S, other)}: ${A.label(S, q)}`, r.ev || x.jev || null);
    if (tie && q.actor === ME) { tie.trust.a += 0.5; shiftFeeling(S, tie, ACTIONS_CFG.feelings.done * 0.6, 'he did what he said', x.now); }
    if (q.actor !== ME && other) S.remember(other, { t: x.now, kind: 'did', what: `kept my word to him: ${A.label(S, q)}`, feel: 0.6, ev: r.ev || null });
  } else settle(S, rec, r?.intent ? 'done' : 'no effect', { reason: r?.reason || 'nothing to do', ev: r?.ev || null, t: x.now });
  return r;
}

/** A broken promise outside a meeting (the actor sick, away, never crossed paths; he never did it): cancelled with the
 *  reason, the other side told (LINE, the commitment-cancel wording), and trust / feelings move. */
function breakIt(S, q, reason, now, causes = []) {
  const A = ACTIONS[q.type], rec = recOf(S, q.id), label = A.label(S, q);
  dropPending(S, q.id);
  const other = q.actor === ME ? (q.type === 'passOn' ? q.with : q.to) : q.actor;
  const ev = S.emit({ type: 'actionCancelled', t: now, actors: [q.actor, other].filter(Boolean), causes: [...(q.causes || []), ...causes].filter(Boolean), perceived: q.actor === ME ? 'partial' : true, effects: { id: q.id, type: q.type, reason, by: q.actor },
    text: `${S.reg.displayName(q.actor)} did not do it: ${label} (${reason})`, line: q.actor === ME ? `[people] He never got round to ${label.replace(/^calling/, 'calling')} (${reason})` : `[people] ${first(S, q.actor)} couldn't manage ${label.replace(new RegExp(`^${first(S, q.actor)} `), '')} after all (${reason})` });
  settle(S, rec, 'failed', { reason, ev, t: now });
  const tie = other ? S.tie(other) : null;
  if (q.actor === ME) {
    if (tie) { tie.trust.b += 1; shiftFeeling(S, tie, ACTIONS_CFG.feelings.brokenByHim, `he said he would (${label}) and didn't`, now); S.remember(other, { t: now, kind: 'broke', what: `he said he'd be ${label} and never did`, feel: -0.6, ev }); }
  } else {
    const p = S.reg.get(q.actor);
    if (p?.contact?.line || p?.contact?.phone) { sendMessage(S, q.actor, ME, `Sorry Takeshi — I couldn't ${label.replace(new RegExp(`^${first(S, q.actor)} `), '')} after all. ${/sick/.test(reason) ? "I'm sick." : ''}`.replace(/\s+/g, ' ').trim(), 'cancel', now, [ev]); }
    S.relDelta(q.actor, ACTIONS_CFG.feelings.brokenByThem, `${first(S, q.actor)} didn't manage ${label} (${reason})`, ev);
  }
  return ev;
}

// ------------------------------------------------------------------ hooks from commitments / contact / the tick
/** A commitment with an action (or attached ones) was kept (commitments.keep): the effects now, caused by the meeting. */
export function runAction(S, c, jev, now) {
  actionsState(S);
  const ids = [c.action?.rec, ...(c.attached || [])].filter(Boolean);
  let last = null;
  const ctx = ctxOf(S);
  if (c.action && !c.action.rec && ACTIONS[c.action.type]) {   // a commitment made before this registry (schema 1)
    const q = { id: null, type: c.action.type, actor: c.action.actor, to: ME, args: { fault: c.action.fault }, where: c.where, causes: [jev, c.origin].filter(Boolean) };
    try { last = ACTIONS[q.type].execute(S, q, { now, jev, causes: q.causes, ctx }); } catch (e) { last = { done: false, reason: String(e?.message || e).slice(0, 120) }; }
  }
  for (const id of ids) {
    const q = pendingOf(S, id); if (!q) continue;
    last = run(S, q, { now, jev, causes: [jev, ...(q.causes || [])].filter(Boolean), ctx, where: c.where });
  }
  if (c.actionRec && !c.action) { const r = recOf(S, c.actionRec); if (r?.type === 'meet') settle(S, r, 'done', { ev: jev, t: now }); }
  return last;
}
/** Food promised to his door and nobody answered: left at the door (the commitment is kept: they came). */
export function unattended(S, c, now) {
  const q = c.action?.rec && pendingOf(S, c.action.rec);
  if (!q || !ACTIONS[q.type]?.unattended?.(S, q)) return false;
  const honoured = Object.keys(c.npc).filter((pid) => c.npc[pid].decision === 'honour' && c.npc[pid].present);
  if (!honoured.length) return false;
  const jev = S.emit({ type: 'jointActivity', t: now, actors: honoured, place: c.where.placeId || c.where.name, causes: [c.origin, ...honoured.map((p) => c.npc[p].ev)].filter(Boolean), perceived: 'partial',
    effects: { what: c.what, label: c.label, commitment: c.id, from: r2(now), until: r2(now + 0.2), minutes: 10, where: { name: c.where.name, pos: c.where.pos, home: c.where.home }, alone: true },
    text: `${honoured.map((p) => S.reg.displayName(p)).join(', ')} came by ${c.where.name}; nobody was in`, line: `[people] ${honoured.map((p) => S.reg.first(p)).join(' and ')} came by with ${c.label.replace(/ from .*$/, '')}; nobody was in, so it was left at the door` });
  S.st.joint.push({ id: c.id, who: honoured, from: r2(now), until: r2(now + 0.2), where: c.where, label: c.label, ev: jev });
  run(S, q, { now, jev, causes: [jev, ...(q.causes || [])], ctx: ctxOf(S), door: true });
  return jev;
}
/** Any commitment closed (commitments.finish): a proposal behind it that did not happen failed, with its reason. */
export function commitmentClosed(S, c, status, reason, now, causes = []) {
  const ids = [c.action?.rec, c.actionRec, ...(c.attached || [])].filter((x, i, a) => x && a.indexOf(x) === i);
  for (const id of ids) {
    const rec = recOf(S, id); if (!rec || rec.outcome) continue;
    if (status === 'kept') { if (rec.type === 'meet' && !rec.outcome) { settle(S, rec, 'done', { t: now, ev: causes[0] || null }); if (c.where?.home === ME) actionsState(S).deeds.push({ t: r2(now), type: 'visit', actor: c.who.find((w) => w !== ME), to: ME, item: null, ev: causes[0] || null, rec: rec.id }); } continue; }
    dropPending(S, id);
    settle(S, rec, 'failed', { reason: `${status}: ${reason}`, ev: causes[0] || null, t: now });
  }
}
/** An incoming call or LINE that was a promise (contact.tickPhone): it happened. */
export function contactHappened(S, pendingCall, ev, now) {
  const q = pendingOf(S, pendingCall.action); if (!q) return;
  const h = S.healthOf(q.actor);
  run(S, q, { now, ev, causes: [ev, ...(q.causes || [])], ctx: ctxOf(S), note: h?.status === 'sick' ? 'called though sick' : null });
}
/** He did what he said (a call or a message to that person, a talk with the person he'd tell): the intent is done. */
export function hisDeed(S, kind, pid, now, ev = null) {
  const A = actionsState(S);
  for (const I of A.intents.slice()) {
    if (I.to !== pid || now < I.due - 12) continue;
    if (I.type === 'checkOn' && !['call', 'message'].includes(kind)) continue;
    if (I.type === 'passOn' && !['call', 'chat', 'message'].includes(kind)) continue;
    A.intents = A.intents.filter((x) => x !== I);
    const q = pendingOf(S, I.id) || { id: I.id, type: I.type, actor: ME, to: I.to, with: I.asked, args: {}, causes: I.causes };
    if (I.type === 'passOn') run(S, q, { now, ev, causes: [ev, ...(I.causes || [])].filter(Boolean), ctx: ctxOf(S) });
    else run(S, q, { now, ev, causes: [ev, ...(I.causes || [])].filter(Boolean), ctx: ctxOf(S) });
  }
}
/** The options bit: a call he promised is flagged (and presses), so he can keep his word. */
export function promisedCalls(S, now) { return (actionsState(S).intents || []).filter((I) => I.type === 'checkOn' && now >= I.due - 1 && now <= I.until).map((I) => I.to); }

/** Per tick: hand-overs at work, things the actor does on their own time, lapsed promises. Cheap: a short list. */
export function tickActions(S, ctx) {
  const A = actionsState(S), now = ctx.t;
  if (!A.pending.length && !A.intents.length) return;
  for (const q of A.pending.slice()) {
    if (!q.kind || q.at > now) continue;
    if (q.kind === 'remote') { if (now > q.until + 6 && !recOf(S, q.id)?.outcome) breakIt(S, q, 'the call never came', now); continue; }
    const why = unavailable(S, q.actor, now);
    if (why && why !== 'not in the registry') { breakIt(S, q, why, now, S.healthOf(q.actor)?.ev ? [S.healthOf(q.actor).ev] : []); continue; }
    if (q.kind === 'work') {
      const a = ctx.activity || {};
      const here = a.kind === 'work' || /ramen hoshi/i.test(String(a.place || ''));
      const other = q.actor === ME ? q.to : q.actor;
      const w = whereabouts(S, other, now);
      if (here && ['work', 'break'].includes(w.state)) { run(S, q, { now, causes: q.causes, ctx }); continue; }
      if (now > q.until) breakIt(S, q, 'they never crossed paths at work', now);
      continue;
    }
    if (q.kind === 'later') {
      const w = whereabouts(S, q.actor, now);
      // telling a coworker happens at work; telling family or a friend, when they are off (home, free, a break)
      const tgt = S.reg.get(q.args?.target), household = (tgt?.household?.members || []).includes(q.actor);
      const okState = sameWork(S, q.actor, q.args?.target) ? ['work', 'break', 'free', 'home'] : household ? ['home', 'free'] : ['free', 'home', 'break'];
      if (okState.includes(w.state)) { run(S, q, { now, causes: q.causes, ctx }); continue; }
      if (now > q.until) breakIt(S, q, 'never found the moment', now);
    }
  }
  for (const I of A.intents.slice()) {
    if (now <= I.until) continue;
    A.intents = A.intents.filter((x) => x !== I);
    const q = pendingOf(S, I.id) || { id: I.id, type: I.type, actor: ME, to: I.to, with: I.asked, args: {}, causes: I.causes };
    breakIt(S, q, I.type === 'checkOn' ? 'he never called' : `he never told ${S.reg.first(I.to)}`, now);
  }
}

// ------------------------------------------------------------------ the follow-up's plans (no extra LLM call)
/** A plan from the chat follow-up (PLANS_SCHEMA, the existing LLM pass) that is not an outing: an action, if its words
 *  name one. The quote was already checked verbatim against the transcript (applyLLMPlans); "agreed" stands in for the
 *  reply. Deduplicated against what the deterministic pass already made of the same conversation. */
export function actionFromPlan(S, p, chat, ctx = {}) {
  const pid = S.reg.canonId(chat.with), now = chat.t ?? ctx.t;
  if (!pid || !p || p.agreed !== true) return null;
  actionsState(S);
  const text = `${p.what || ''} ${p.quote || ''}`;
  let type = null, args = null;
  for (const [k, A] of Object.entries(ACTIONS)) {
    if (k === 'scooterHelp') { if (HELP_RX.test(text)) { type = k; args = {}; break; } continue; }
    if (k === 'arrangeRepair') { if (WORKSHOP_RX.test(text) || PICKUP_RX.test(text)) { type = k; args = {}; break; } continue; }
    let a = null; try { a = A.detect(p.quote || '') || A.detect(`I'll ${p.what || ''}`); } catch { a = null; }
    if (a) { type = k; args = a; break; }
  }
  if (!type) return null;
  const seen = actionsState(S).recent.some((r) => r.with === pid && Math.abs(r.t - now) < 0.5 && (r.type === type || r.became?.startsWith(type)) && r.status !== 'not agreed');
  if (seen) return null;
  const line = (chat.lines || []).find((l) => String(l.text || '').includes(p.quote));
  const l = line ? { me: !!line.me, text: String(line.text) } : { me: true, text: p.quote };
  const A = ACTIONS[type], actor = A.actor(S, l, pid, args);
  const rec = { id: nextId(S, now), type, t: r2(now), with: pid, by: l.me ? ME : pid, actor, quote: clip(p.quote, 120), reply: null, via: 'plans' };
  const q = { type, actor, to: A.to(S, l, pid, actor), args, by: rec.by, with: pid, now, tail: `${p.when || ''} ${p.quote}`, quote: [p.quote], chatEv: chat.ev || null, attachTo: null };
  return apply(S, q, rec, ctx);
}

// ------------------------------------------------------------------ claims: did it happen? (the grounding gate asks)
const NAME = "((?:Mr|Mrs|Ms)\\.?\\s[A-Z][a-z]+|[A-Z][a-zōūāēī]+(?:\\s[A-Z][a-zōūāēī]+)?|I|he|she|they|you)";
const ITEM_WORDS = '(soup|stew|udon|curry|okayu|porridge|onigiri|rice balls?|pickles?|tsukemono|umeboshi|melons?|mikan|mandarins?|melon ?pan|buns?|bread|umbrella|book|novel|manga)';
const itemKey = (w) => itemIn(String(w || '')) || null;
const CLAIM_RX = {
  bring: [
    new RegExp(`\\b${NAME}(?:\\s+(?:has|had|have)|['’]s|['’]ve)?\\s+(?:been\\s+)?(?:finally\\s+|just\\s+|already\\s+|also\\s+|kindly\\s+)?(brought|dropped off|left|gave|handed|sent|made|cooked)\\s+(?:me|us|him)?\\s*(?:(?:some|a|an|that|the|this|those|his|her|their|my|a bowl of|a pot of|a bag of)\\s+)*(?:[a-z-]+\\s+){0,2}?${ITEM_WORDS}\\b`),
    new RegExp(`\\b${NAME}\\b[^.!?]{0,60}?\\b(?:and|then|who)\\s+(?:also\\s+)?(brought|left|gave|handed|dropped off)\\s+(?:me\\s+)?(?:(?:some|a|an|that|the|this|those|his|her)\\s+)*(?:[a-z-]+\\s+){0,2}?${ITEM_WORDS}\\b`),
  ],
  lend: [
    new RegExp(`\\b${NAME}\\s+(?:finally\\s+|kindly\\s+)?(lent|loaned)\\s+me\\s+(?:(?:his|her|their|a|an|the)\\s+)?(?:[a-z-]+\\s+){0,1}?(umbrella|book|novel|manga)\\b`),
    new RegExp(`\\b(?:I\\s+)?(borrowed)\\s+${NAME}['’]s\\s+(?:[a-z-]+\\s+){0,1}?(umbrella|book|novel|manga)\\b`),
  ],
  help: [new RegExp(`\\b${NAME}\\s+(?:finally\\s+|kindly\\s+)?(helped)\\s+(?:me\\s+)?(?:(?:to\\s+)?(?:carry|with|do)\\s+)?(?:the\\s+|my\\s+)?(groceries|shopping|bags|dishes|cleaning|cooking|chores)\\b`)],
  accompany: [new RegExp(`\\b${NAME}\\s+(walked|took|drove|went with|came with)\\s+me\\s+(?:all the way\\s+)?to\\s+the\\s+(clinic|doctor|hospital|pharmacy)\\b`)],
  checkOn: [new RegExp(`\\b${NAME}\\s+(?:finally\\s+|just\\s+)?(called|rang|phoned|texted|messaged|checked (?:in )?on)\\s+me\\b`)],
  visit: [new RegExp(`\\b${NAME}\\s+(?:finally\\s+|just\\s+)?(dropped by|came over|came round|came by|stopped by|popped in)\\b(?!\\s+(?:the|to)\\b)`)],
  treat: [new RegExp(`\\b${NAME}\\s+(treated me|paid for (?:my|the|our)|picked up the (?:bill|tab))\\b`)],
};
const THANKS_CLAIM_RX = new RegExp(`\\b(?:thanks?|thank you|grateful)(?:\\s+again)?\\s+for\\s+(?:the|that|your|those|this|all the|lending me (?:the|your)|letting me borrow (?:the|your))\\s+(?:[a-z-]+\\s+){0,2}?(melons?|pickles?|tsukemono|umeboshi|mikan|mandarins?|umbrella|book|onigiri|udon)\\b`, 'i');
// Coverage: only what is written after the registry began (actions.since) is judged. Before it, nothing said could become
// a deed, so an old text's "Lena handed me a melon" (a slice shared at the counter) is left alone; once it runs, a gift,
// a loan, help, a visit, a call or a treat can only happen through it, so a claim with no deed (last 30 days) is invented
const AND_RX = new RegExp(`\\b(?:and|then|who)\\s+(?:also\\s+)?(brought|left|gave|handed|dropped off)\\s+(?:me\\s+)?(?:(?:some|a|an|that|the|this|those|his|her)\\s+)*(?:[a-z-]+\\s+){0,2}?${ITEM_WORDS}\\b`);

/**
 * judgeClaims(S, sentence, ctx) → [{ type, span, index, kind, who, item, ok | invented, reason, fix }]
 * A past-tense claim that one of the registry's deeds happened ("Omar brought me soup", "thanks again for that melon",
 * "Lena lent me her umbrella") is looked up among the deeds (and, for visits and calls, the commitments and the phone);
 * with none in the window it is invented: these things can only happen through the registry, so no record means it did
 * not happen (calls and visits are judged only for the time since the registry started recording them).
 */
export function judgeClaims(S, sen, ctx = {}) {
  if (!S?.st || typeof sen !== 'string' || sen.length < 8) return [];
  const A = actionsState(S), t = ctx.t ?? S.now(), out = [];
  const win = ctx.window || [t - ACTIONS_CFG.claimDays * 24, t + 0.01];
  const who = (raw) => {
    if (!raw) return null;
    if (/^I$/.test(raw)) return ME;
    if (/^(he|she|they|you)$/i.test(raw)) return ctx.with ? S.reg.canonId(S.reg.find(String(ctx.with)) || ctx.with) : null;
    const id = S.reg.find(raw, { prefer: Object.keys(S.st.inner) });
    return id && S.reg.has(id) ? id : undefined;   // undefined: a name nobody has (the gate's person rule handles it)
  };
  const hits = [];
  for (const [type, rxs] of Object.entries(CLAIM_RX)) for (const rx of rxs) {
    if (rx === CLAIM_RX.bring[1]) continue;   // the and-form: below (its subject is the nearest name before "and")
    const m = rx.exec(sen); if (!m) continue;
    if (type === 'lend' && m[1] === 'borrowed') hits.push({ type, m, whoRaw: m[2], item: m[3], kind: 'by' });
    else hits.push({ type, m, whoRaw: m[1], verb: m[2], item: m[3] || null, kind: 'by' });
  }
  const am = AND_RX.exec(sen);
  if (am && !hits.some((h) => h.type === 'bring' && h.m.index <= am.index && h.m.index + h.m[0].length >= am.index)) {
    const head = sen.slice(Math.max(0, am.index - 80), am.index), base = Math.max(0, am.index - 80);
    const names = [...head.matchAll(/\b((?:Mr|Mrs|Ms)\.?\s[A-Z][a-z]+|[A-Z][a-zōūāēī]+(?:\s[A-Z][a-zōūāēī]+)?)\b/g)].filter((x) => who(x[1]));
    const nm = names.at(-1);
    if (nm) { const start = base + nm.index; const span = sen.slice(start, am.index + am[0].length); hits.push({ type: 'bring', m: Object.assign([span], { index: start }), whoRaw: nm[1], verb: am[1], item: am[2], kind: 'and' }); }
  }
  const th = THANKS_CLAIM_RX.exec(sen);
  if (th) { const k = itemKey(th[1]); hits.push({ type: ITEMS[k]?.thing ? 'lend' : 'bring', m: th, whoRaw: ctx.with || null, item: th[1], kind: 'thanks' }); }
  // a claim inside a longer one ("Omar dropped by" in "Omar dropped by … and left that melon") is judged as the longer
  const inside = (a, b) => a !== b && a.m.index >= b.m.index && a.m.index + a.m[0].length <= b.m.index + b.m[0].length;
  for (const h of hits.filter((x) => !hits.some((y) => inside(x, y)))) {
    if (h.type === 'bring' && /^(made|cooked)$/i.test(h.verb || '') && !/\b(me|us|for me)\b/i.test(h.m[0])) continue;   // "Mr. Sato made the soup" (the shop's)
    const pid = h.kind === 'thanks' ? (ctx.with ? S.reg.canonId(S.reg.find(String(ctx.with)) || ctx.with) : null) : who(h.whoRaw);
    if (pid === undefined) continue;
    if (pid === ME && !['bring', 'lend'].includes(h.type)) continue;   // "I called" etc.: his own doings are other rules'
    const since = win[0];
    if ((A.since ?? Infinity) > t) continue;   // written before the registry began: not judged
    const key = h.item ? itemKey(h.item) || String(h.item).toLowerCase() : null;
    const match = (d) => d.t >= since - 0.01 && d.t <= win[1] && (!pid || (pid === ME ? d.actor === ME : d.actor === pid)) && (h.type === 'visit' ? ['visit', 'bring', 'help', 'scooterHelp', 'meet', 'lend', 'checkOn'].includes(d.type) && d.atHome !== false : d.type === h.type || (h.type === 'bring' && d.type === 'lend')) && (!key || !d.item || d.item === key || (h.type === 'help' && HELP_WHAT(String(h.item)) === d.item) || (h.type === 'accompany'));
    let found = A.deeds.some(match);
    if (!found && h.type === 'checkOn' && pid) found = (S.st.phone?.messages || []).some((m) => m.from === pid && m.to === ME && m.t >= since && m.t <= win[1]) || (S.events?.recent?.({ type: 'call', since, limit: 200 }) || []).some((e) => e.actors?.[0] === pid && e.effects?.status === 'ringing');
    if (!found && h.type === 'visit' && pid) found = (S.st.commitments?.recent || []).some((c) => c.status === 'kept' && c.where?.home === ME && c.who.includes(pid) && c.closedAt >= since && c.closedAt <= win[1] + 1);
    const name = pid && pid !== ME ? S.reg.displayName(pid) : pid === ME ? 'he' : 'anyone';
    const what = key && ITEMS[key] ? ITEMS[key].name.replace(/^an? /, '') : h.item || h.type;
    if (found) out.push({ type: h.type, span: h.m[0], index: h.m.index, kind: h.kind, ok: true, reason: 'a deed on record' });
    else out.push({ type: h.type, span: h.m[0], index: h.m.index, kind: h.kind, invented: true, who: pid, item: key,
      reason: `no ${h.type === 'bring' ? `${what} from ${name}` : h.type === 'lend' ? `${what} lent by ${name}` : `${h.type} by ${name}`} on record (in the last ${Math.round((win[1] - since) / 24)} days)` });
  }
  return out;
}

// ------------------------------------------------------------------ the observer
export function observeActions(S) {
  const A = actionsState(S);
  const agg = { agreed: 0, feasible: 0, done: 0, failed: 0, open: 0 };
  for (const b of Object.values(A.byType)) { agg.agreed += b.agreed; agg.done += b.done; agg.failed += b.failed; }
  const settled = agg.done + agg.failed;
  return {
    recent: A.recent, stats: A.stats, byType: A.byType, pending: A.pending, intents: A.intents, deeds: A.deeds.slice(-40), since: A.since, errors: A.errors || 0, lastError: A.lastError || null,
    saidDone: { done: agg.done, failed: agg.failed, agreed: agg.agreed, share: settled ? r2(agg.done / settled) : null },
    types: Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [k, { schema: a.schema, claim: !!a.claim || !!CLAIM_RX[k] }])),
  };
}
