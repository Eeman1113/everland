// social/commitments.mjs: promises as structured, causal objects.
//
// { id, who[], what, label, when{t, window, phrase, vague}, where{placeId?, kind?, name, pos?, home?}, madeAt, origin,
//   by, status: 'open'|'kept'|'missed'|'cancelled', reason, confirmations, npc{decision, reason, at, ev}, he{present, at} }
// Made by extractCommitments() from a finished conversation (deterministic pattern pass; an optional LLM pass can add
// plans the patterns missed, validated against the transcript). Each NPC honours or breaks a commitment for its own
// causal reason (sick, a shift, forgot — low conscientiousness, a better offer, rain); when both keep it a joint
// activity happens at one place and both remember it.

import { ACTIVITIES, ACT_RX, PROPOSE_RX, ACCEPT_RX, REFUSE_RX, WHEN_PATTERNS, DAY_PATTERNS, PLACE_PATTERNS, BRING_RX, WEEKDAYS } from './lexicon.mjs';
import { clamp, r2, dist, dayOf, hourOf, tOfDay, hhmm, DOW, clip } from './util.mjs';
import { whereabouts, worksDuring } from './lives.mjs';
import { addHours, shiftFeeling } from './ties.mjs';
import { fitSlot, slotText, travelH, closedAt, baseOf, SLOTS } from './slots.mjs';

export const COMMIT = {
  decideAhead: 1.0,        // game h before the time the other person settles on keeping it or not
  arriveEarly: 0.25,
  windows: { clock: 0.75, clockH: 0.75, afterClose: 1.0, afterShift: 1.0, afterRush: 0.75, beforeRush: 0.5, afterLunch: 0.75, tonight: 2, later: 3, none: 4 },
  presenceRadius: 25,
  lateGrace: 1.25,
  maxLate: 2.5,            // game h past the window they will wait for him at most, when he said he was running late         // game h the other side keeps waiting while he is visibly on his way to them
  sorryLine: 0.75,         // chance scale (× their A·C) that someone who didn't come sends word afterwards
  maxOpen: 24,
  keepRecent: 40,
  feelings: { keptBoth: 0.45, keptHis: 0.35, stoodUpByHim: -0.6, stoodUpHim: -0.5, cancelledNotice: -0.1, lapsed: -0.05 },
};

const actOf = (text) => ACTIVITIES.find((a) => a.rx.test(text)) || null;

// ------------------------------------------------------------------ when / where
function partShiftEnd(S, who, day) {
  if (who === 'takeshi') {
    try { const s = S.hub?.get?.('economy')?.schedule?.(tOfDay(day, 12)); if (s && typeof s.workday === 'boolean') return s.workday ? s.end : null; } catch { /* the job */ }
    const job = S.self?.()?.job; const off = job?.daysOff || [0, 3];
    return off.includes(day % 7) ? null : (job?.shift?.[1] ?? 16);
  }
  const sch = S.st.inner[who]?.schedule || S.scheduleOf(who);
  if (!sch?.shift || sch.daysOff?.includes(day % 7)) return null;
  return sch.shift[1];
}

/** Resolve the time words of an exchange to { t, window, phrase, vague }. */
export function resolveWhen(S, text, now, partner) {
  const today = dayOf(now), h = hourOf(now);
  let dayOff = 0, dayPhrase = null;
  for (const dp of DAY_PATTERNS) {
    const m = dp.rx.exec(text); if (!m) continue;
    dayPhrase = m[0];
    if (dp.key === 'tomorrow') dayOff = 1;
    else if (dp.key === 'weekend') { dayOff = ((6 - (today % 7)) + 7) % 7 || 7; }
    else if (dp.key === 'weekday') { const wd = WEEKDAYS.indexOf(m[1].toLowerCase()); dayOff = ((wd - (today % 7)) + 7) % 7; }
    break;
  }
  let key = 'none', hour = null, phrase = null;
  for (const wp of WHEN_PATTERNS) {
    const m = wp.rx.exec(text); if (!m) continue;
    key = wp.key; phrase = m[0].trim();
    if (key === 'clock' || key === 'clockH') {
      hour = +m[1] + (key === 'clock' ? (+m[2]) / 60 : 0);
      const ampm = key === 'clockH' ? (m[2] || '').toLowerCase() : (/\b(am|pm)\b/i.exec(text)?.[1] || '').toLowerCase();
      if (ampm === 'pm' && hour < 12) hour += 12;
      else if (!ampm && hour < 12) {
        // no am/pm: the next sensible occurrence — a social plan before 09:00 means the evening; today, never the past
        if (hour < 9) hour += 12;
        else if (!dayOff && !/tomorrow|morning/i.test(text) && hour < h) hour += 12;
      }
    }
    break;
  }
  const day = today + dayOff;
  if (key === 'afterClose' || key === 'afterShift') {
    // "after my shift" / "after we close": after the later of the two shifts (the other person's too, not only his)
    const ends = ['takeshi', partner].filter(Boolean).map((w) => partShiftEnd(S, w, day)).filter((x) => x != null);
    hour = ends.length ? Math.max(...ends) : 17;
  }
  if (key === 'afterRush') hour = 14.5;
  if (key === 'beforeRush') hour = 11;
  if (key === 'afterLunch') hour = dayOff ? 13.5 : Math.max(13.5, h + 0.5);
  if (key === 'tonight') hour = 19.5;
  if (key === 'later') hour = dayOff ? 17 : Math.min(21, h + 3);
  if (key === 'none') hour = dayOff ? 18 : h < 17 ? Math.min(20, h + 4) : 18;
  let t = tOfDay(day, hour), d2 = day;
  if (t < now - 0.25 && dayOff === 0 && key !== 'later') { d2 = day + 1; t = tOfDay(d2, hour); }
  if (key === 'none' && dayOff === 0 && h >= 17) { d2 = day + 1; t = tOfDay(d2, 18); }
  return { t: r2(t), window: COMMIT.windows[key] ?? 2, phrase: [dayPhrase, phrase].filter(Boolean).join(' ') || null, key, vague: key === 'none' || key === 'later', ...(dayPhrase ? { dayPhrase } : {}) };
}

function placeOf(S, id) { return S.placeById.get(id) || null; }
function nearestOfKind(S, kind, pos) {
  let best = null, bd = Infinity;
  for (const p of S.places) if (p.kind === kind) { const d = dist(p, pos); if (d < bd) { bd = d; best = p; } }
  return best;
}
function homeWhere(S, pid) {
  if (pid === 'takeshi') { const h = S.town?.resident?.home; return { home: 'takeshi', name: 'his home', pos: h ? { x: h.x, z: h.z } : null, indoors: true }; }
  const p = S.reg.get(pid); const h = p?.home;
  return { home: pid, name: `${S.reg.first(pid)}'s place`, pos: Number.isFinite(h?.x) ? { x: h.x, z: h.z } : null, district: h?.district || null, indoors: true };
}

/** Where they will meet: named places in the talk first, then a home party when both bring food, then the default. */
export function resolveWhere(S, act, lines, partner, whenT) {
  const all = lines.map((l) => l.text).join(' \n ');
  for (const pp of PLACE_PATTERNS) {
    const line = lines.find((l) => pp.rx.test(l.text)); if (!line) continue;
    const w = pp.where;
    if (w.placeId) { const p = placeOf(S, w.placeId); if (p) return { placeId: p.id, name: p.name || p.id, kind: p.kind, pos: { x: p.x, z: p.z }, indoors: !!p.indoors, from: 'said' }; }
    if (w.kind) { const p = act?.key === 'takoyaki' && w.kind === 'yatai' ? tomoStall(S) : nearestOfKind(S, w.kind, S.workPos()); if (p) return { placeId: p.id, name: p.name || `the ${w.kind}`, kind: p.kind, pos: { x: p.x, z: p.z }, indoors: !!p.indoors, from: 'said' }; }
    if (w.home) { const host = (w.home === 'speaker') === line.me ? 'takeshi' : partner; return { ...homeWhere(S, host), from: 'said' }; }
  }
  const bring = lines.map((l) => ({ me: l.me, m: BRING_RX.exec(l.text) })).filter((x) => x.m);
  if (bring.some((b) => b.me) && bring.some((b) => !b.me)) {
    const main = bring.find((b) => act && act.rx.test(b.m[2])) || bring.find((b) => !b.me);
    const host = main.me ? 'takeshi' : partner;
    return { ...homeWhere(S, host), from: `both bring food; ${host === 'takeshi' ? 'he' : S.reg.first(host)} brings the ${main.m[2]}` };
  }
  return defaultWhere(S, act, whenT);
}
/** The usual place is a long way for him (a bad ankle makes the river a four-hour walk): the nearest place of the same
 *  sort to where he will set out from, if it is nearer for him. */
const NEARER = { walk: ['river', 'park', 'garden'], shrine: ['shrine'], hike: ['shrine', 'park'], coffee: ['cafe'], tea: ['cafe'], takoyaki: ['yatai'], yatai: ['yatai'], meal: ['eat'], drink: ['eat'] };
function nearerFor(S, act, w, base, t) {
  const kinds = NEARER[act?.key]; if (!kinds || !base || !w?.pos) return w;
  const far = travelH(S, 'takeshi', base, w.pos); if (far <= SLOTS.farH * 0.5) return w;
  let best = null, bd = Infinity;
  for (const p of S.places) if (kinds.includes(p.kind) && !closedAt(S, { kind: p.kind, placeId: p.id, name: p.name }, t)) { const d = dist(p, base); if (d < bd) { bd = d; best = p; } }
  if (!best) return w;
  const alt = { placeId: best.id, name: best.name || `the ${best.kind}`, kind: best.kind, pos: { x: best.x, z: best.z }, indoors: !!best.indoors, from: 'nearer for him' };
  return travelH(S, 'takeshi', base, alt.pos) < far - 0.25 ? alt : w;
}
/** The usual place for an activity at that hour (coffee before 20:00 at the kissa, after it at the izakaya, …). */
export function defaultWhere(S, act, whenT) {
  const h = hourOf(whenT);
  const k = act?.key;
  let p = null;
  if (k === 'coffee' || k === 'tea') p = h < 20 ? placeOf(S, 'cafe:Kissa Komorebi') : placeOf(S, 'eat:Izakaya Tsuki');
  else if (k === 'takoyaki' || k === 'yatai') p = h >= 11 && h < 21 ? tomoStall(S) || nearestOfKind(S, 'yatai', S.workPos()) : placeOf(S, 'eat:Izakaya Tsuki');
  else if (k === 'drink' || k === 'meal') p = placeOf(S, 'eat:Izakaya Tsuki');
  else if (k === 'walk') p = nearestOfKind(S, 'river', S.workPos());
  else if (k === 'shrine' || k === 'hike') p = nearestOfKind(S, 'shrine', S.workPos());
  p ||= placeOf(S, 'eat:Izakaya Tsuki');
  return p ? { placeId: p.id, name: p.name || (p.id.startsWith('yatai') && k === 'takoyaki' ? "Tomo's takoyaki stall" : `the ${p.kind}`), kind: p.kind, pos: { x: p.x, z: p.z }, indoors: !!p.indoors, from: 'default for the activity' } : { name: 'somewhere in town', from: 'unknown' };
}
function tomoStall(S) { return placeOf(S, S.reg.get('p:tomo ishida')?.workplace?.placeId || 'yatai#0'); }

// ------------------------------------------------------------------ extraction
/**
 * extractCommitments(S, chat, ctx) — chat = { with: personId, lines: [{ me, text }], t, initiator }
 * → { made: [c], confirmed: [c], proposals, refused }
 */
export function extractCommitments(S, chat, ctx) {
  const pid = S.reg.canonId(chat.with);
  const out = { made: [], confirmed: [], proposals: 0, refused: 0 };
  if (!pid || !Array.isArray(chat.lines) || !chat.lines.length) return out;
  const now = chat.t ?? ctx.t;
  const lines = chat.lines.map((l) => ({ me: !!l.me, text: String(l.text || '') }));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!ACT_RX.test(l.text) || !PROPOSE_RX.test(l.text)) continue;
    const reply = lines.slice(i + 1).find((x) => x.me !== l.me);
    if (!reply) continue;
    out.proposals++;
    if (REFUSE_RX.test(reply.text) || !ACCEPT_RX.test(reply.text)) { if (REFUSE_RX.test(reply.text)) out.refused++; continue; }
    const act = actOf(l.text) || actOf(reply.text);
    const tail = lines.slice(i);
    const when = resolveWhen(S, tail.map((x) => x.text).join(' \n '), now, pid);
    const existing = S.st.commitments.open.find((c) => c.who.includes(pid) && sameAct(c.what, act?.key) && Math.abs(c.when.t - when.t) <= 30);
    if (existing) {
      existing.confirmations++;
      // a new time said for it is taken only if both can keep it (a time already fitted to both lives is not undone
      // by the clashing words that made it move)
      const retime = ((when.key === 'clock' || when.key === 'clockH') && Math.abs(existing.when.t - when.t) > 0.1) || (existing.when.vague && !when.vague);
      if (retime && !(existing.when.fitted?.moved && Math.abs((existing.when.fitted.from ?? -1) - when.t) < 0.1)) {
        const f = S.silent ? null : fitWhen(S, { who: existing.who, act: ACTIVITIES.find((a) => a.key === existing.what) || { key: existing.what, minutes: existing.minutes }, when, where: { ...existing.where, from: 'said' }, now, minutes: existing.minutes, by: existing.by, skip: existing });
        if (!f || !f.when.fitted?.moved) { existing.history.push({ t: r2(now), change: 'time', from: existing.when.t, to: f?.when.t ?? when.t }); existing.when = f ? f.when : when; }
      }
      const ev = S.emit({ type: 'commitment', t: now, actors: ['takeshi', pid], causes: [existing.origin, chat.ev].filter(Boolean), effects: { id: existing.id, status: 'open', change: 'confirmed', confirmations: existing.confirmations }, perceived: true, text: `Takeshi and ${S.reg.displayName(pid)} confirmed ${existing.label} (${whenText(existing)})` });
      existing.history.push({ t: r2(now), change: 'confirmed', ev });
      if (!out.confirmed.includes(existing)) out.confirmed.push(existing);
      i++; continue;
    }
    const where = resolveWhere(S, act, tail, pid, when.t);
    const c = makeCommitment(S, { who: ['takeshi', pid], act, when, where, now, by: l.me ? 'takeshi' : pid, quote: [l.text, reply.text], origin: chat.ev || null });
    out.made.push(c);
    i++;
  }
  return out;
}
const SYN = { meal: ['meal', 'takoyaki', 'yatai'], takoyaki: ['takoyaki', 'meal', 'yatai'], yatai: ['yatai', 'takoyaki', 'meal'], coffee: ['coffee', 'tea'], tea: ['tea', 'coffee'] };
const sameAct = (a, b) => a === b || (SYN[a] || []).includes(b);

export function whenText(c) { const d = dayOf(c.when.t); return `${DOW[d % 7]} ${hhmm(hourOf(c.when.t))}${c.when.vague ? ' (roughly)' : ''}`; }

export function makeCommitment(S, { who, act, when, where, now, by, quote = [], origin = null, label = null, fixed = false, pos = null }) {
  const st = S.st.commitments;
  const id = `c${dayOf(now)}-${++st.seq}`;
  const others = who.filter((w) => w !== 'takeshi');
  const minutes = act?.minutes || 45;
  // a time both can keep (slots.mjs): his shift, bedtime and other promises, their shift, sleep and evening, the place's
  // hours and the trip there for each; a vague or clashing time moves to the nearest free quarter hour, with the reason
  let fit = fixed || S.silent ? null : fitWhen(S, { who, act, when, where, now, minutes, by, pos });
  // an outdoor plan with no time both can keep (the river too far for him on a bad ankle, their evenings all taken):
  // tea indoors instead, if that fits
  if (fit?.when.fitted?.unfit && act?.outdoor && where?.from !== 'said') {
    const tea = ACTIVITIES.find((a) => a.key === 'tea');
    const f2 = fitWhen(S, { who, act: tea, when, where: { ...defaultWhere(S, tea, when.t), from: 'default for the activity' }, now, minutes: tea.minutes, by, pos });
    if (f2 && !f2.when.fitted?.unfit) { label = `tea instead of ${label || act.label}`; fit = f2; act = tea; }
  }
  if (fit) { when = fit.when; where = fit.where; }
  const c = {
    id, who, what: act?.key || 'meet', label: label || act?.label || 'meeting up', minutes, outdoor: !!act?.outdoor,
    when, where, madeAt: r2(now), by, origin, status: 'open', reason: null, confirmations: 0, quote: quote.map((q) => clip(q, 120)),
    npc: Object.fromEntries(others.map((o) => [o, { decision: null, reason: null, at: null, ev: null, present: false }])), he: { present: false, at: null }, history: [],
  };
  const ev = S.emit({
    type: 'commitment', t: now, actors: who, causes: [origin].filter(Boolean), place: where.placeId || where.name,
    effects: { id, status: 'open', change: 'made', what: c.what, when: c.when, where: { placeId: where.placeId, name: where.name, home: where.home }, by, ...(when.fitted ? { fitted: when.fitted } : {}) },
    perceived: true, text: `${S.reg.displayName(by === 'takeshi' ? 'takeshi' : by)} suggested ${c.label} with ${others.map((o) => S.reg.displayName(o)).join(', ')} — ${whenText(c)} at ${where.name}${fitNote(c) ? ` ${fitNote(c)}` : ''}`,
    line: `[people] promise: ${c.label} with ${others.map((o) => S.reg.first(o)).join(', ')}, ${whenText(c)} at ${where.name}${fitNote(c) ? ` ${fitNote(c)}` : ''}`,
  });
  c.origin = c.origin || ev; c.ev = ev;
  st.open.push(c);
  st.stats.made++;
  if (when.fitted) { const k = when.fitted.moved ? 'moved' : when.fitted.unfit ? 'unfit' : 'fixed'; st.stats.fitted = { ...(st.stats.fitted || {}), [k]: ((st.stats.fitted || {})[k] || 0) + 1 }; }
  // no time at all that both can keep: it is called off now, with the reason, not by a canned message hours later
  if (when.fitted?.unfit) { finish(S, c, 'cancelled', `no time both could keep${when.fitted.why ? ` (${when.fitted.why})` : ''}`, now, [ev]); return c; }
  if (st.open.length > COMMIT.maxOpen) { const old = st.open.shift(); finish(S, old, 'cancelled', 'too many open plans; the oldest lapsed', old.when.t); }
  return c;
}

/** The reason a promise is at the time it is, for the promise line: "(Fri 14:30 didn't work: Lena works until 21:00)". */
export function fitNote(c) {
  const f = c.when?.fitted; if (!f) return '';
  if (f.unfit) return `(no time found when both are free${f.why ? `: ${f.why}` : ''})`;
  if (!f.moved) return f.asked ? '(no time was said)' : '';
  const both = c.who.length > 2 ? 'everyone is' : 'both are';
  if (f.asked) return `(no time was said: the first time ${both} free${f.why ? ` — ${f.why}` : ''})`;
  return `(${slotText(f.from, c.when.t)} didn't work: ${f.why || 'a clash'})`;
}

/** Fit a plan's time to both lives (slots.mjs) → { when, where } with when.fitted = { from, why, pid, kind, moved, asked?, say?, sayBy? }. */
export function fitWhen(S, { who, act, when, where, now, minutes, by, pos = null, skip = null }) {
  const placeFixed = !where || where.from === 'said' || !!where.home || /both bring food|the recipient|their home|where the scooter|nearest|open/.test(String(where.from || '')) || !act;
  // the place that was said, while it is open; a café or an eatery that has closed by then gives way to the usual place
  // for the activity at that hour (coffee after the kissa closes: the izakaya), not to another day
  const swappable = where?.placeId && ['cafe', 'eat', 'yatai'].includes(where.kind || S.placeById.get(where.placeId)?.kind) && act;
  const here0 = pos || S.ctx?.()?.pos || null;
  const placeAt = !placeFixed ? (t) => nearerFor(S, act, { ...defaultWhere(S, act, t), from: where.from }, baseOf(S, 'takeshi', t, now, here0), t)
    : swappable ? (t) => (closedAt(S, where, t) ? { ...defaultWhere(S, act, t), from: `${where.name} closed then` } : where) : null;
  const here = pos || S.ctx?.()?.pos || null;
  let r;
  // a place chosen for the company (a café, the river) can be too far for him; a place chosen for what is there (the
  // clinic, the supermarket, someone's home) is where it has to be, however long the way
  const far = !placeFixed || !!swappable;
  try { r = fitSlot(S, { who, durH: minutes / 60, when, where, now, placeAt, skip, pos: here, far }); } catch { return null; }
  const asked = !!when.vague;
  if (r.t == null) return { when: { ...when, fitted: { from: when.t, unfit: true, why: r.clash?.why || null, pid: r.clash?.pid || null, kind: r.clash?.kind || null } }, where };
  const w2 = r.where || where;
  if (!r.moved) return { when: asked ? { ...when, t: r.t, vague: false, fitted: { from: when.t, moved: false, asked: true, phrase: when.phrase || null } } : when, where: w2 };
  const fitted = { from: when.t, moved: true, why: r.moved.why, pid: r.moved.pid, kind: r.moved.kind, ...(asked ? { asked: true, phrase: when.phrase || null } : {}) };
  // the person whose life clashed says so in the same conversation (a time that was said; a vague one was never a clash)
  if (!asked) { const say = clashLine(S, { ...r.moved, t: r.t, where: w2, when, who }); if (say) Object.assign(fitted, say); }
  return { when: { ...when, t: r.t, vague: false, window: Math.max(0.75, when.window ?? 0.75), fitted }, where: w2 };
}

/** What the person whose life is in the way says: "Ah — I'm working until 21:00. 21:15 at Izakaya Tsuki instead?" */
function clashLine(S, { pid, kind, why, t, where, when, who }) {
  const slot = `${slotText(t, when.t)}${where?.name ? ` at ${where.name}` : ''}`;
  const until = /until (\d\d:\d\d)/.exec(why || '')?.[1];
  const other = who.find((w) => w !== 'takeshi');
  if (pid === 'takeshi') {
    const text = kind === 'work' ? `Ah — I'm at work till ${until || 'late'}. ${slot}?` : kind === 'commit' ? `I've already got something on then. ${slot}?` : kind === 'travel' ? `I can't get there that fast. ${slot}?` : kind === 'sleep' ? `That's past my bedtime. ${slot}?` : `${slot} would suit me better.`;
    return { say: text, sayBy: 'takeshi' };
  }
  const by = pid || other; if (!by) return null;
  const text = kind === 'work' ? `Ah, wait — I'm working until ${until || 'late'}. ${slot} instead?` : kind === 'sleep' ? `That's a bit late for me. How about ${slot}?` : kind === 'closed' ? `${where?.name || 'It'} is closed by then. ${slot}?` : kind === 'sick' ? `I'm not well, so not then. ${slot}, if I'm better?` : `I can't then, sorry. ${slot} instead?`;
  return { say: text, sayBy: by };
}

// ------------------------------------------------------------------ the LLM-assisted pass (designed for the chat follow-up)
export const PLANS_SCHEMA = '"plans": [{"quote": exact words from the conversation, "what": short activity, "when": time words as said, "where": place words as said or null, "agreed": true|false}]';
/** Messages for a stand-alone pass (the integration can instead add PLANS_SCHEMA to the existing follow-up JSON). */
export function llmCommitmentMessages(chat, names) {
  const tr = chat.lines.map((l) => `${l.me ? 'Takeshi' : names.them}: ${l.text}`).join('\n');
  return [
    { role: 'system', content: 'You extract plans two people agreed on in a short conversation. Only report plans that are in the text. Reply with one JSON object only.' },
    { role: 'user', content: `${tr}\n\nJSON: {${PLANS_SCHEMA}} — "agreed" only when the other person said yes.` },
  ];
}
/** Validate and merge LLM plans: every quote must be verbatim in the transcript; time words parse deterministically. */
export function applyLLMPlans(S, plans, chat, ctx) {
  const pid = S.reg.canonId(chat.with), made = [];
  if (!Array.isArray(plans) || !pid) return made;
  const all = chat.lines.map((l) => l.text).join('\n');
  for (const p of plans.slice(0, 3)) {
    if (!p || p.agreed !== true || typeof p.quote !== 'string' || p.quote.length < 6 || !all.includes(p.quote)) continue;
    const act = actOf(`${p.what || ''} ${p.quote}`);
    if (!act) { S.planAction?.(p, chat, ctx); continue; }   // not an outing: maybe an action (actions.mjs), else nothing
    const when = resolveWhen(S, `${p.when || ''} ${p.quote}`, chat.t ?? ctx.t, pid);
    if (S.st.commitments.open.some((c) => c.who.includes(pid) && sameAct(c.what, act.key) && Math.abs(c.when.t - when.t) <= 30)) continue;
    const lines = [{ me: true, text: `${p.where || ''}` }, ...chat.lines];
    const c = makeCommitment(S, { who: ['takeshi', pid], act, when, where: resolveWhere(S, act, lines, pid, when.t), now: chat.t ?? ctx.t, by: 'takeshi', quote: [p.quote], origin: chat.ev || null });
    S.meetRecord?.(c, pid, chat.t ?? ctx.t);   // counted with the other outings ('meet', actions.mjs)
    made.push(c);
  }
  return made;
}

// ------------------------------------------------------------------ the other side decides
function decide(S, c, pid, now) {
  const p = S.reg.get(pid), tie = S.tie(pid), C = p.personality.C, A = p.personality.A;
  const t0 = c.when.t, t1 = c.when.t + c.minutes / 60;
  const w = whereabouts(S, pid, t0);
  const key = (k) => ['social', 'commit', k, c.id, pid];
  const causes = [c.origin].filter(Boolean);
  let decision = 'honour', reason = null, notice = false, extra = null;
  const health = S.healthOf(pid);
  if (p.away || p.kind === 'offisland' && !c.where?.offisland) { decision = 'break'; reason = 'away'; notice = !!p.contact?.line; }
  else if (health?.status === 'sick' && (health.homeUntil > t0 || health.severity > 0.45)) { decision = 'break'; reason = `sick (${health.illness})`; notice = true; if (health.ev) causes.push(health.ev); }
  else if (w.state === 'absent') { decision = 'break'; reason = w.reason; notice = true; }
  else if (worksDuring(S, pid, t0, Math.min(t1, t0 + 0.75))) {
    const pSwap = clamp(0.12 + 0.5 * C * Math.min(1, (tie?.closeness || 0) / 12) + 0.1 * c.confirmations, 0, 0.85);
    if (S.rng.draw(pSwap, ...key('swap'))) { extra = 'asked to leave early'; causes.push({ cond: 'shiftConflict', shift: (S.st.inner[pid]?.schedule || {}).shift }); }
    else { decision = 'break'; reason = 'on shift then'; notice = S.rng.draw(clamp(C, 0.1, 0.95), ...key('notice')); causes.push({ cond: 'shiftConflict' }); }
  }
  if (decision === 'honour') {
    const better = S.betterOffer?.(pid, t0, tie);
    if (better && S.rng.draw(0.5, ...key('better'))) { decision = 'break'; reason = `a better offer (${S.reg.first(better.with)})`; notice = S.rng.draw(A * C, ...key('notice2')); causes.push(better.ev || { cond: 'betterOffer', with: better.with }); }
  }
  if (decision === 'honour' && c.outdoor && (S.weatherAt?.(t0) === 'rain' || S.weatherAt?.(t0) === 'storm')) {
    if (S.rng.draw(0.6, ...key('rain'))) {
      // rain: a walk becomes tea indoors at the same hour when a place is open (and the one who decides says so), else off
      const alt = defaultWhere(S, ACTIVITIES.find((a) => a.key === 'tea'), t0);
      if (alt?.placeId && !closedAt(S, alt, t0) && !closedAt(S, alt, t1 - 0.01)) {
        const from = c.where.name;
        Object.assign(c, { what: 'tea', label: `tea instead of ${c.label}`, outdoor: false, where: { ...alt, from: 'rain' } });
        c.history.push({ t: r2(now), change: 'indoors', from, to: alt.name, why: 'rain' });
        extra = `rain: ${alt.name} instead of ${from}`; causes.push({ cond: 'weather', value: 'rain' });
        if (p.contact?.line || p.contact?.phone) sendMessage(S, pid, c, `It's raining — tea at ${alt.name} instead, same time?`, now, causes);
      } else { decision = 'break'; reason = 'rain'; notice = true; causes.push({ cond: 'weather', value: 'rain' }); }
    }
  }
  if (decision === 'honour') {
    // a plan is easy to forget when it was vague, less when it was said twice, and hard to forget when they spent the
    // day at the counter with him (Ramen Hoshi: a shared shift is a reminder)
    const sawHim = S.sharesShifts?.(pid, dayOf(t0)) && hourOf(t0) >= 12;
    const pForget = clamp((1 - C) * 0.35 * Math.pow(0.5, c.confirmations) * (c.when.vague ? 1.6 : 1) * (sawHim ? 0.4 : 1), 0, 0.6);
    if (S.rng.draw(pForget, ...key('forget'))) { decision = 'break'; reason = 'forgot'; notice = false; causes.push({ cond: 'conscientiousness', value: C, confirmations: c.confirmations, sharedShift: !!sawHim }); }
  }
  if (notice && !(p.contact?.line || p.contact?.phone)) notice = false;   // no way to reach him: he finds out on the day
  const ev = S.emit({ type: 'npcIntent', t: now, actors: [pid], causes, perceived: false, effects: { commitment: c.id, decision, reason, notice, extra }, text: `${S.reg.displayName(pid)} ${decision === 'honour' ? `means to keep ${c.label}${extra ? ` (${extra})` : ''}` : `won't make ${c.label}: ${reason}`}` });
  Object.assign(c.npc[pid], { decision, reason, at: r2(now), ev, notice, extra });
  const group = Object.keys(c.npc).length > 1;
  if (decision === 'break' && notice && group) {
    S.notifyCancel?.(c, pid, reason, ev, now);
    if (Object.keys(c.npc).every((q) => c.npc[q].decision === 'break')) finish(S, c, 'cancelled', `everyone dropped out (${reason})`, now, [ev]);
    return;
  }
  if (decision === 'break' && notice) {
    if (reason === 'rain') reschedule(S, c, pid, now, ev);
    S.notifyCancel?.(c, pid, reason, ev, now);
    finish(S, c, 'cancelled', `${S.reg.first(pid)}: ${reason}`, now, [ev]);
    const t = S.tie(pid); if (t) shiftFeeling(S, t, COMMIT.feelings.cancelledNotice * 0.5, 'had to cancel', now);
    S.relDelta(pid, COMMIT.feelings.cancelledNotice, `${S.reg.first(pid)} cancelled ${c.label} (${reason})`, ev);
  }
}
function sendMessage(S, pid, c, text, now, causes) { try { S.sendMessage(pid, 'takeshi', text, 'plan change', now, causes.filter((x) => typeof x === 'string')); } catch { /* the plan stands either way */ } }
function reschedule(S, c, pid, now, ev) {
  const when = { ...c.when, t: r2(c.when.t + 24), phrase: 'the next day, same time' };
  makeCommitment(S, { who: c.who, act: ACTIVITIES.find((a) => a.key === c.what), when, where: c.where, now, by: pid, quote: [`${S.reg.first(pid)}: let's do it tomorrow instead, it's raining`], origin: ev });
}

// ------------------------------------------------------------------ presence and outcome
export function heAt(S, ctx, where, cid = null) {
  if (!where || !ctx) return false;
  const a = ctx.activity || {};
  if (a.state === 'walking' || a.state === 'riding') return false;
  // he is there for this very promise (it began when he arrived: social.begin) — at his own home too, where the
  // activity's kind is 'meet', not 'home'
  if (cid && (S.st.activeOption?.commitment === cid || a.optionId === `meet:${cid}`)) return true;
  if (where.home === 'takeshi') return a.kind === 'home' || a.kind === 'sleep' ? a.kind !== 'sleep' : false;
  if (where.home && where.home !== 'takeshi' && S.st.activeOption?.kind === 'visit' && S.st.activeOption.person === where.home) return true;
  if (where.placeId && (a.placeId === where.placeId || (where.name && a.place && String(a.place).includes(where.name)))) return true;
  if (where.kind && a.kind === where.kind && dist(ctx.pos, where.pos) < COMMIT.presenceRadius * 3) return true;
  if (where.pos && ctx.pos && dist(ctx.pos, where.pos) < COMMIT.presenceRadius && !['home', 'sleep'].includes(a.kind)) return true;
  return false;
}

export function tickCommitments(S, ctx) {
  const now = ctx.t, list = S.st.commitments.open.slice(), a = ctx.activity || {};
  for (const c of list) {
    if (c.status !== 'open') continue;
    for (const pid of Object.keys(c.npc)) if (!c.npc[pid].decision && now >= c.when.t - COMMIT.decideAhead) decide(S, c, pid, now);
    if (c.status !== 'open') continue;
    // his side, as it happens: when he set out for it, and what he was doing while it was due (for the record if he
    // never comes); while he is on his way the other side keeps waiting a while longer
    const enRoute = a.optionId === `meet:${c.id}` && (a.state === 'walking' || a.state === 'riding');
    if (a.optionId === `meet:${c.id}` && c.he.setOut == null) { c.he.setOut = r2(now); if (c.he.seen?.place) c.he.setOutFrom = c.he.seen.place; runningLate(S, c, ctx); }
    if (now >= c.when.t - SLOTS.leadCapH && now <= c.when.t + c.when.window) noteHim(S, c, ctx);
    // while he is on his way they wait: a while, or until the time he said he'd be there (his LINE: running late)
    const grace = enRoute || (c.he.setOut != null && !c.he.present && a.optionId === `meet:${c.id}`) ? Math.max(COMMIT.lateGrace, c.he.eta ? Math.min(COMMIT.maxLate, c.he.eta + 0.25 - c.when.t - c.when.window) : 0) : 0;
    const inWin = now >= c.when.t - COMMIT.arriveEarly && now <= c.when.t + c.when.window + grace;
    if (inWin && !c.he.present && heAt(S, ctx, c.where, c.id)) { c.he.present = true; c.he.at = r2(now); }
    if (inWin && now >= c.when.t - 0.1) for (const pid of Object.keys(c.npc)) if (c.npc[pid].decision === 'honour') c.npc[pid].present = true;
    const others = Object.keys(c.npc), here = others.filter((pid) => c.npc[pid].decision === 'honour' && c.npc[pid].present);
    const ready = others.length > 1 ? here.length >= 1 && others.every((pid) => c.npc[pid].decision) : here.length === others.length;
    if (inWin && c.he.present && ready) { keep(S, c, now); continue; }
    // something brought to his door (actions.mjs) and nobody answers: after half an hour it is left there, at the time
    if (c.action && inWin && !c.he.present && ready && now >= c.when.t + 0.5 && S.unattended?.(c, now)) { finish(S, c, 'kept', 'left at his door (he was out)', now, []); continue; }
    if (now > c.when.t + c.when.window + grace) {
      const honoured = Object.keys(c.npc).filter((pid) => c.npc[pid].decision === 'honour');
      const broke = Object.keys(c.npc).filter((pid) => c.npc[pid].decision === 'break');
      if (c.he.present && broke.length) standsHimUp(S, c, broke, now);
      else if (!c.he.present && honoured.length) heStoodUp(S, c, honoured, now, ctx);
      else if (c.when.vague && !c.he.present) finish(S, c, 'missed', 'never pinned down', now);
      else finish(S, c, 'missed', c.he.present ? 'nobody else came' : `neither came (${broke.map((p) => `${S.reg.first(p)}: ${c.npc[p].reason}`).join('; ') || `he did not go: ${hisWhy(S, c, ctx)}`})`, now);
    }
  }
}

/** He sets out and won't make it on time (his pace, where he was): he sends word with when he'll be there. */
function runningLate(S, c, ctx) {
  let trip = 0; try { trip = travelH(S, 'takeshi', ctx.pos, c.where.pos); } catch { trip = 0; }
  const eta = ctx.t + trip;
  if (eta <= c.when.t + 0.25) return;
  c.he.eta = r2(eta);
  if (eta > c.when.t + c.when.window + COMMIT.maxLate) return;   // hopeless: no promise of a time he can't keep
  for (const pid of Object.keys(c.npc)) if (S.reg.get(pid)?.contact?.line) { try { S.sendMessage('takeshi', pid, `Running late, sorry — I'll be there around ${hhmm(hourOf(eta))}.`, 'running late', ctx.t, [c.origin].filter(Boolean)); } catch { /* the wait below stands */ } }
}

/** What he was doing while a promise was due (kept small: the latest state, and the body's say if it said no). */
function noteHim(S, c, ctx) {
  const a = ctx.activity || {};
  const seen = { t: r2(ctx.t), state: a.state || null, kind: a.kind || null, place: a.place ? String(a.place).slice(0, 40) : null, opt: a.optionId ? String(a.optionId).slice(0, 40) : null };
  const last = c.he.seen;
  if (!last || last.kind !== seen.kind || last.opt !== seen.opt || last.state !== seen.state) c.he.seen = seen;
  let lc = null; try { lc = S.hub?.get?.('body')?.constraints?.(ctx) || null; } catch { lc = null; }
  if (lc?.confinedTo) c.he.body = lc.confinedTo.kind === 'hospital' ? 'in hospital' : 'waiting for the ambulance';
  else if (lc?.mustRest) c.he.body = `his body made him rest${(lc.cantWorkWhy || []).length ? ` (${lc.cantWorkWhy.slice(0, 2).join(', ')})` : ''}`;
  if (S.st.chat && S.st.chat.with) c.he.chat = S.reg.first(S.st.chat.with);
}

/** Why he didn't come, from what was recorded while it was due (his own life: work, sleep, his body, a talk, the trip). */
export function hisWhy(S, c, ctx) {
  const h = c.he || {}, s = h.seen || {}, a = ctx?.activity || {};
  if (h.body) return h.body;
  if (h.setOut != null) return a.optionId === `meet:${c.id}` ? `he set out at ${hhmm(hourOf(h.setOut))}${h.setOutFrom && h.setOutFrom !== 'home' ? ` from ${h.setOutFrom}` : ''} but was still on the way` : `he set out at ${hhmm(hourOf(h.setOut))} but ended up ${s.kind ? `${kindWord(s.kind)}${s.place ? ` (${s.place})` : ''}` : 'elsewhere'}`;
  if (s.kind === 'work') return 'he was still at work';
  if (s.kind === 'sleep') return 'he was asleep';
  if (h.chat) return `he was talking with ${h.chat}`;
  if (h.offeredAt == null) return 'it never came up in his day: no reminder reached him';
  return `he was ${s.kind ? kindWord(s.kind) : 'busy'}${s.place && !['home', 'sleep', 'think'].includes(s.kind) && s.place !== 'home' ? ` (${s.place})` : ''} instead`;
}
const kindWord = (k) => ({ home: 'at home', eat: 'eating out', cafe: 'at a café', shop: 'shopping', work: 'at work', sleep: 'asleep', walk: 'out walking', chat: 'talking with someone', think: 'lost in thought', visit: 'visiting', meet: 'meeting someone else' }[k] || `at the ${String(k).replace(/[^a-z ]/gi, ' ').trim()}`);

function keep(S, c, now) {
  const others = Object.keys(c.npc).filter((pid) => c.npc[pid].decision === 'honour'), until = r2(now + c.minutes / 60);
  const jev = S.emit({
    type: 'jointActivity', t: now, actors: ['takeshi', ...others], place: c.where.placeId || c.where.name, causes: [c.origin, ...others.map((p) => c.npc[p].ev)].filter(Boolean),
    effects: { what: c.what, label: c.label, commitment: c.id, from: r2(now), until, minutes: c.minutes, where: { placeId: c.where.placeId, name: c.where.name, pos: c.where.pos, home: c.where.home } },
    perceived: true, text: `Takeshi and ${others.map((p) => S.reg.displayName(p)).join(', ')} — ${c.label} at ${c.where.name}`,
    line: `· Takeshi Moriyama meets ${others.map((p) => S.reg.displayName(p)).join(' and ')} for ${c.label} at ${c.where.name}`,
  });
  S.st.joint.push({ id: c.id, who: others, from: r2(now), until, where: c.where, label: c.label, ev: jev });
  for (const pid of others) {
    const tie = S.tie(pid);
    addHours(S, tie, c.where.home ? 'visit' : 'joint', c.minutes / 60, now, jev);
    tie.trust.a += 1;
    shiftFeeling(S, tie, COMMIT.feelings.keptBoth * (c.when.t - now > -0.3 ? 1 : 0.6), 'kept a plan with him', now);
    S.relDelta(pid, COMMIT.feelings.keptHis, `${c.label} with ${S.reg.first(pid)} happened`, jev);
    S.remember(pid, { t: now, kind: 'joint', what: `${c.label} together at ${c.where.name}`, feel: 1, ev: jev });
  }
  if (c.action || c.attached?.length) S.runAction?.(c, jev, now);   // a plan that was an action (actions.mjs): its effect, caused by the meeting
  const absent = Object.keys(c.npc).filter((pid) => !others.includes(pid));
  finish(S, c, 'kept', `${others.length > 1 || absent.length ? `${others.length + 1} came${absent.length ? `; ${absent.map((p) => `${S.reg.first(p)} couldn't (${c.npc[p].reason})`).join(', ')}` : ''}` : 'both came'}${late(c, now) ? ' (he was a little late)' : ''}`, now, [jev]);
}
const late = (c, now) => c.he.at != null && c.he.at > c.when.t + 0.25;

function heStoodUp(S, c, honoured, now, ctx = null) {
  const evs = [], why = hisWhy(S, c, ctx || S.ctx?.());
  c.he.why = why;
  for (const pid of honoured) {
    const tie = S.tie(pid), p = S.reg.get(pid);
    tie.trust.b += 1;
    const d = shiftFeeling(S, tie, COMMIT.feelings.stoodUpByHim * (0.6 + 0.4 * p.personality.N + (tie.closeness > 13 ? 0.2 : 0)), 'he did not come', now);
    const ev = S.emit({ type: 'commitment', t: now, actors: ['takeshi', pid], causes: [c.origin, c.npc[pid].ev].filter(Boolean), place: c.where.placeId || c.where.name, effects: { id: c.id, status: 'missed', by: 'takeshi', feeling: d }, perceived: 'partial', text: `${S.reg.displayName(pid)} waited for Takeshi at ${c.where.name}; he did not come`, line: `[people] ${S.reg.first(pid)} waited at ${c.where.name} for ${c.label}; Takeshi never came` });
    evs.push(ev);
    S.remember(pid, { t: now, kind: 'missed', what: `he didn't turn up for ${c.label} at ${c.where.name}; I waited`, feel: -1, ev });
    S.st.inner[pid] && (S.st.inner[pid].salience = (S.st.inner[pid].salience || 0) + 1);
    S.flags(pid).complaint = { t: now, commitment: c.id, ev };
    if ((p.contact?.line || p.contact?.phone) && S.rng.draw(clamp((p.personality.C + p.personality.A) / 2, 0.2, 0.9), 'social', 'commit', 'wheres', c.id, pid)) {
      S.sendMessage(pid, 'takeshi', `${c.where.home === pid ? "I'm home" : `I'm at ${c.where.name}`} — are you coming? ${c.what === 'takoyaki' ? 'The takoyaki is getting cold.' : ''}`.trim(), 'where are you', now, [ev]);
    }
  }
  const wev = S.emit({ type: 'commitment', t: now, actors: ['takeshi', ...honoured], causes: [c.origin, ...evs].filter(Boolean), place: c.where.placeId || c.where.name, effects: { id: c.id, status: 'missed', by: 'takeshi', why, setOut: c.he.setOut ?? null, seen: c.he.seen || null, offeredAt: c.he.offeredAt ?? null }, perceived: true, text: `Takeshi missed ${c.label} with ${honoured.map((p) => S.reg.displayName(p)).join(', ')}: ${why}`, line: `[people] Takeshi missed ${c.label} with ${honoured.map((p) => S.reg.first(p)).join(' & ')}: ${why}` });
  finish(S, c, 'missed', `he did not come (${why})`, now, [...evs, wev]);
}

function standsHimUp(S, c, broke, now) {
  const evs = [];
  for (const pid of broke) {
    const r = c.npc[pid].reason;
    const ev = S.emit({ type: 'commitment', t: now, actors: ['takeshi', pid], causes: [c.origin, c.npc[pid].ev].filter(Boolean), place: c.where.placeId || c.where.name, effects: { id: c.id, status: 'missed', by: pid, reason: r }, perceived: true, text: `${S.reg.displayName(pid)} never came to ${c.where.name}`, line: `[people] Takeshi waited at ${c.where.name}; ${S.reg.first(pid)} never came` });
    evs.push(ev);
    S.relDelta(pid, COMMIT.feelings.stoodUpHim, `${S.reg.first(pid)} never came to ${c.label}`, ev);
    S.noticed(`${S.reg.first(pid)} never came for ${c.label}.`, now);
    if (r === 'forgot') S.flags(pid).apologise = { t: now, commitment: c.id, ev };
    S.remember(pid, { t: now, kind: 'broke', what: `I missed ${c.label} with him (${r})`, feel: -0.5, ev });
    sorry(S, c, pid, r, now, ev);
  }
  finish(S, c, 'missed', `${broke.map((p) => `${S.reg.first(p)}: ${c.npc[p].reason}`).join('; ')}`, now, evs);
}

/** Someone who didn't come and didn't say so sends word afterwards (their own reason, in their words), if they can
 *  reach him and are the kind to (agreeableness × conscientiousness). */
function sorry(S, c, pid, r, now, ev) {
  const p = S.reg.get(pid); if (!p?.contact?.line || c.npc[pid]?.told) return;
  if (!S.rng.draw(clamp(COMMIT.sorryLine * (0.4 + p.personality.A * p.personality.C), 0.15, 0.9), 'social', 'commit', 'sorry', c.id, pid)) return;
  const mine = (x) => String(x).replace(/\b(his|her)\b/g, 'my').replace(/\b(he|she)\b/g, 'I');
  const text = r === 'forgot' ? `I'm so sorry — I completely forgot about ${c.label}. Can we try again?`
    : r === 'on shift then' ? `Sorry about ${c.label} — I got stuck on shift.`
    : /^sick/.test(r) ? `Sorry I didn't make it — I felt awful and stayed in.`
    : /^a better offer/.test(r) ? `Sorry I didn't make it — something came up.`
    : r === 'rain' ? `Sorry — the rain put me off. Another day?`
    : `Sorry I didn't make it — I ${mine(r)}.`;
  S.st.phone.pending.push({ reply: true, from: pid, t: r2(now + 0.4 + S.rng.u('social', 'commit', 'sorryT', c.id, pid) * 1.6), text, causes: [ev, c.npc[pid]?.ev].filter(Boolean), intent: 'sorry' });
  S.st.phone.pending.sort((x, y) => x.t - y.t);
}

export function finish(S, c, status, reason, now, causes = []) {
  if (c.status !== 'open') return;
  c.status = status; c.reason = reason; c.closedAt = r2(now);
  const st = S.st.commitments;
  st.stats[status] = (st.stats[status] || 0) + 1;
  const rk = `${status}: ${reason.replace(/\(.*?\)/g, '').replace(/^[A-Z][a-z]+: /, '').trim()}`;
  st.stats.byReason[rk] = (st.stats.byReason[rk] || 0) + 1;
  if (status !== 'kept') { const ck = clip(`${status}: ${reason}`, 90); st.stats.byCause = st.stats.byCause || {}; st.stats.byCause[ck] = (st.stats.byCause[ck] || 0) + 1; const ks = Object.keys(st.stats.byCause); if (ks.length > 40) delete st.stats.byCause[ks[0]]; }
  if (status !== 'kept' && !causes.length) S.emit({ type: 'commitment', t: now, actors: c.who, causes: [c.origin].filter(Boolean), effects: { id: c.id, status, reason }, perceived: 'partial', text: `${c.label} (${whenText(c)}) — ${status}: ${reason}` });
  st.open = st.open.filter((x) => x !== c);
  S.onCommitmentClosed?.(c, status, reason, now, causes);   // a proposal behind it (actions.mjs) that did not happen failed
  S.archive('commitment', c);
  st.recent.push({ id: c.id, who: c.who, what: c.what, label: c.label, when: { t: c.when.t, phrase: c.when.phrase, vague: c.when.vague }, where: { name: c.where.name, placeId: c.where.placeId, home: c.where.home }, by: c.by, madeAt: c.madeAt, status, reason, closedAt: c.closedAt, confirmations: c.confirmations, seeded: !!c.seeded, quote: c.quote?.[0], npc: Object.fromEntries(Object.entries(c.npc).map(([k, v]) => [k, { decision: v.decision, reason: v.reason, extra: v.extra || undefined, present: v.present }])), he: c.he, ...(c.when.fitted ? { fitted: c.when.fitted } : {}) });
  if (st.recent.length > COMMIT.keepRecent) st.recent.shift();
}

export function dueList(S, ctx, horizon = 6) {
  return S.st.commitments.open.filter((c) => c.when.t - ctx.t <= horizon && ctx.t <= c.when.t + c.when.window).sort((a, b) => a.when.t - b.when.t)
    .map((c) => ({ id: c.id, with: c.who.filter((w) => w !== 'takeshi').map((w) => S.reg.displayName(w)), withIds: c.who.filter((w) => w !== 'takeshi'), what: c.label, at: c.where.name, placeId: c.where.placeId || null, pos: c.where.pos || null, home: c.where.home || null, t: c.when.t, startsIn: r2(c.when.t - ctx.t), window: c.when.window, vague: c.when.vague, minutes: c.minutes }));
}
