// social/contact.mjs: people reaching out — in person (wantsToTalk), by phone and by LINE — and his own calls.
//
// Every contact has a reason the observer can follow: a calendar fact (his birthday, shōgatsu, Obon), a life-thread
// stage, a commitment (confirm, cancel, "where are you?"), news the person carries, or plain sociability gated by how
// close they are. Keiko's ordinary calls get rarer each time he leaves one unanswered and never calls back.

import { clamp, r2, dayOf, hourOf, tOfDay, clip } from './util.mjs';
import { whereabouts, THREADS } from './lives.mjs';
import { addHours } from './ties.mjs';
import { firstPerson } from './cards.mjs';

/**
 * A fact about the speaker's own life, as the speaker says it: thread and news facts are written in the third person
 * for the record ("Omar's mother is managing her heart condition with check-ups"); Omar himself says "my mother …".
 * A sibling says "our mother" to Takeshi. Facts about other people are unchanged.
 */
export function spokenFact(S, pid, fact) {
  if (!fact) return fact;
  const p = S.reg.get?.(pid);
  let s = String(fact);
  if (p?.kind === 'family') s = s.replace(/\btheir mother\b/g, 'our mother').replace(/\btheir father\b/g, 'our father');
  const fp = firstPerson(S, pid, s);
  if (fp === s && !/\bour (mother|father)\b/.test(s)) return s;            // not about the speaker: keep it as it is
  s = fp;
  if (/^I\b/.test(s)) { // the speaker is the subject: later pronouns and possessives in the same fact are theirs too
    s = s.replace(/^I (want|need|think|say|go|plan|hope|like|work|feel|keep|make|take|look|seem)s\b/, 'I $1')
      .replace(/;\s+(?:he|she) is\b/g, "; I'm").replace(/;\s+(?:he|she)'s\b/g, "; I'm").replace(/;\s+(?:he|she)'ll\b/g, "; I'll")
      .replace(/\b(?:her|his) (exam results|exam|results|licence|shift|job|interview|shop)\b/g, 'my $1');
  }
  const given = String(p?.name || '').split(' ')[0];
  if (given && !/^(Mr|Mrs|Ms)\.$/.test(given)) s = s.replace(new RegExp(`\\b(with|to|for|from) ${given.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), '$1 me'); // "at home with Keiko" said by Keiko
  return s.replace(/^my\b/, 'My').replace(/^our\b/, 'Our');
}

export const CONTACT = {
  ringH: 0.12,                  // a call rings ~7 game minutes (≈ 3.6 s real); the host may answer in that window
  callbackDays: 7,              // a missed call not returned within this counts as unreturned
  unreturnedMul: 0.6,           // each unreturned call multiplies the urge for ordinary calls
  keikoBaseDays: 26,            // a sister's ordinary call, roughly monthly when he answers
  initiate: { personCooldownH: 6, globalCooldownH: 1.5, base: 0.3 },
  intents: { cancel: 2.2, apologise: 1.6, help: 1.2, remind: 1.1, thread: 1.0, complain: 0.9, news: 0.85, invite: 0.55, greet: 0.35 },
};

// ------------------------------------------------------------------ in person
/**
 * wantsToTalk(S, ctx) — ctx.nearby: [{ id (npc number or person id), dist, coworker, free }] from body.perceive().
 * → { person, npcId, intent, topic, causes, commitment? } | null.  The host starts an NPC-initiated chat with it.
 */
export function wantsToTalk(S, ctx) {
  const now = ctx.t, st = S.st;
  if (now - (st.lastInitiated.global ?? -99) < CONTACT.initiate.globalCooldownH) return null;
  if (now - (st.lastChatEnd ?? -99) < 0.4 || st.chat) return null;
  const atWork = ctx.activity?.kind === 'work';
  let best = null;
  for (const n of ctx.nearby || []) {
    const pid = S.reg.canonId(n.id); const p = S.reg.get(pid); if (!p || p.away) continue;
    if (n.free === false && !(atWork && n.coworker)) continue;
    if (now - (st.lastInitiated[pid] ?? -99) < CONTACT.initiate.personCooldownH) continue;
    const tie = st.ties[pid];
    const w = whereabouts(S, pid, now);
    if (w.state === 'sick' || w.state === 'sleep') continue;
    for (const r of reasonsFor(S, pid, tie, now, atWork, n.free !== false)) {
      const wt = r.weight * (0.6 + p.personality.E * 0.8);
      if (!best || wt > best.wt) best = { ...r, pid, npcId: p.npc ?? null, wt };
    }
  }
  if (!best) return null;
  const pFire = clamp(best.wt * CONTACT.initiate.base, 0, 0.92);
  if (!S.rng.draw(pFire, 'social', 'initiate', best.pid, Math.floor(now * 2))) return null;
  return { person: best.pid, npcId: best.npcId, name: S.reg.displayName(best.pid), intent: best.intent, topic: best.topic, causes: best.causes, commitment: best.commitment || null, bonenkai: best.bonenkai || null, virtual: best.npcId == null };
}

function reasonsFor(S, pid, tie, now, atWork, free = true) {
  const out = [], st = S.st, f = S.flags(pid), p = S.reg.get(pid);
  const close = tie?.closeness || 0, I = CONTACT.intents;
  for (const c of st.commitments.open) {
    if (!c.who.includes(pid)) continue;
    const d = c.npc[pid];
    if (d?.decision === 'break' && !d.told && d.reason !== 'forgot') out.push({ intent: 'cancel', weight: I.cancel, topic: `can't make ${c.label} (${d.reason})`, causes: [d.ev], commitment: c.id });
    else if (c.when.t - now < 30 && c.when.t > now && (c.lastReminded ?? -99) < now - 12) out.push({ intent: 'remind', weight: I.remind, topic: `${c.label} ${c.when.phrase || ''}`.trim(), causes: [c.origin], commitment: c.id });
  }
  if (f.apologise && now - f.apologise.t < 72) out.push({ intent: 'apologise', weight: I.apologise, topic: 'sorry for missing our plan', causes: [f.apologise.ev] });
  if (f.complaint && now - f.complaint.t < 72) out.push({ intent: 'complain', weight: I.complain * (1.2 - p.personality.A), topic: 'you did not come last time', causes: [f.complaint.ev] });
  const inner = st.inner[pid];
  if (inner) {
    for (const th of inner.threads) {
      const def = THREADS[th.id], sd = def.stages[th.stage];
      if (th.ev && th.told !== th.stage && close >= (def.privacy || 0) && now - th.since < 24 * 6) out.push({ intent: 'thread', weight: I.thread * (sd.urgent ? 1.4 : 1), topic: spokenFact(S, pid, sd.fact), fact: sd.fact, causes: [th.ev] });
      if (sd.help && close >= 5 && (inner.askedHelp?.[th.stage] ?? -99) < now - 24 * 5) out.push({ intent: 'help', weight: I.help, topic: sd.help === 'cover' ? 'could you cover for me this week' : 'could you quiz me on some exam questions', causes: [th.ev || { cond: 'thread', thread: th.id }], help: sd.help });
    }
  }
  const news = S.newsFor(pid, { t: now, limit: 1 });
  if (news.length) out.push({ intent: 'news', weight: I.news, topic: news[0].source === 'own life' ? spokenFact(S, pid, news[0].fact) : news[0].fact, fact: news[0].fact, causes: [news[0].eventId] });
  const d = S.cal.day(dayOf(now));
  if (pid === 'p:mr. sato' && d.periods.includes('bonenkai') && d.dom <= 20 && !f.bonenkai?.[d.year]) {
    const g = bonenkaiDay(S, d.year);
    if (g > dayOf(now)) out.push({ intent: 'invite', weight: 1.3, topic: `the shop's bōnenkai on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][g % 7]} the ${S.cal.day(g).dom}th at 19:00 at Izakaya Tsuki`, causes: [{ cond: 'calendar', period: 'bonenkai', year: d.year }], bonenkai: { day: g } });
  }
  if (close >= 8 && now - (f.lastInvite ?? -999) > 24 * 7 && !st.commitments.open.some((c) => c.who.includes(pid))) out.push({ intent: 'invite', weight: I.invite * Math.min(1.5, close / 12) * (atWork && !free ? 0.7 : 1), topic: inviteIdea(S, pid, now), causes: [{ cond: 'closeness', value: close }] });
  if (close >= 3 && now - (tie?.lastTalk ?? -99) > 20) out.push({ intent: 'greet', weight: I.greet, topic: 'say hello', causes: [{ cond: 'closeness', value: close }] });
  return out;
}

/** The shop's year-end party: the last Saturday on or before 28 December. */
export function bonenkaiDay(S, year) {
  for (let dom = 28; dom >= 20; dom--) { const g = S.cal.gameDayOf(`${year}-12-${dom}`); if (g % 7 === 6) return g; }
  return S.cal.gameDayOf(`${year}-12-26`);
}

function inviteIdea(S, pid, now) {
  const d = S.cal.day(dayOf(now));
  if (d.periods.includes('bonenkai') && ['p:mr. sato', 'n6', 'n35', 'n67'].includes(pid)) return 'a bōnenkai with the shop';
  if (d.periods.includes('shogatsu')) return 'hatsumōde at the shrine';
  if (pid === 'n67') return 'takoyaki at my place';
  if (pid === 'n35') return 'a walk by the river after work';
  if (pid === 'n6') return 'coffee at Kissa Komorebi';
  return 'tea some afternoon';
}

// ------------------------------------------------------------------ phone and LINE
export function sendMessage(S, from, to, text, intent, t, causes = []) {
  if (!causes.length) causes = from === 'takeshi' ? [{ cond: 'hisChoice', option: `message:${to}` }] : [{ cond: 'intent', value: intent }];
  const id = `m${dayOf(t)}-${++S.st.phone.seq}`;
  const ev = S.emit({ type: 'message', t, actors: [from, to], causes, perceived: to === 'takeshi' ? true : 'partial', effects: { id, from, to, intent, via: 'LINE' }, text: `${S.reg.displayName(from)} → ${S.reg.displayName(to)} (LINE): ${clip(text, 140)}`, line: to === 'takeshi' ? `[people] LINE from ${S.reg.displayName(from)}: “${clip(text, 140)}”` : undefined });
  const m = { id, from, to, t: r2(t), text: clip(text, 200), intent, read: from === 'takeshi', ev };
  S.st.phone.messages.push(m); if (S.st.phone.messages.length > 40) S.st.phone.messages.shift();
  if (from === 'takeshi') S.st.stats.msgsOut++; else if (to === 'takeshi') S.st.stats.msgsIn++;
  return m;
}

/** Queue an incoming call for time t. Calls ring at the caller's chosen time, with the reason recorded. */
export function scheduleCall(S, from, t, intent, topic, causes, { urgent = false } = {}) {
  if (S.st.phone.pending.some((c) => c.from === from && Math.abs(c.t - t) < 6)) return null;
  const c = { from, t: r2(t), intent, topic, causes, urgent };
  S.st.phone.pending.push(c); S.st.phone.pending.sort((a, b) => a.t - b.t);
  return c;
}

export function per(S, pid) { return (S.st.phone.per[pid] ||= { urge: 0, unreturned: 0, lastIn: null, lastOut: null, missed: [] }); }

/** Daily: who would call him today, and why. */
export function dailyContacts(S, day) {
  const d = S.cal.day(day), K = 'p:keiko moriyama';
  const kp = per(S, K), keiko = S.reg.get(K), tie = S.st.ties[K];
  // missed calls never returned → unreturned
  for (const [pid, pp] of Object.entries(S.st.phone.per)) {
    pp.missed = pp.missed.filter((m) => {
      if (m.returned) return false;
      if (tOfDay(day, 0) - m.t > CONTACT.callbackDays * 24) { pp.unreturned++; return false; }
      return true;
    });
  }
  if (keiko && !keiko.away) {
    const eveH = 19 + S.rng.u('social', 'call', 'keiko', 'hour', day) * 2;
    const warmth = clamp(((tie?.their.feeling ?? 1) + 3) / 5, 0.3, 1.2);
    const mul = Math.pow(CONTACT.unreturnedMul, kp.unreturned);
    let reason = null;
    if (S.cal.isBirthday?.(tOfDay(day, 12), 'Takeshi Moriyama')) reason = { intent: 'birthday', topic: 'his birthday', causes: [{ cond: 'birthday', date: d.date }] };
    else if (d.month === 1 && d.dom === 1) reason = { intent: 'new year', topic: 'shōgatsu greetings; our mother; are you coming to Nagoya', causes: [{ cond: 'calendar', period: 'shogatsu', date: d.date }] };
    else if (d.month === 8 && d.dom === 12) reason = { intent: 'obon', topic: 'Obon — the family grave in Nagoya; will you come', causes: [{ cond: 'calendar', period: 'obon', date: d.date }] };
    if (reason) { if (kp.unreturned < 4 || reason.intent !== 'birthday') scheduleCall(S, K, tOfDay(day, reason.intent === 'new year' ? 10 + S.rng.u('social', 'ny', day) : eveH), reason.intent, reason.topic, reason.causes); else sendMessage(S, K, 'takeshi', 'Happy birthday, Takeshi. Call when you can.', 'birthday', tOfDay(day, eveH), reason.causes); kp.urge = 0; }
    else {
      kp.urge = r2(kp.urge + (1 / CONTACT.keikoBaseDays) * warmth * mul);
      if (kp.urge >= 1) { kp.urge = 0; scheduleCall(S, K, tOfDay(day, eveH), 'catch up', 'how he is; their mother; her work', [{ cond: 'sinceLastContact', days: kp.lastIn ? r2((tOfDay(day, 0) - Math.max(kp.lastIn, kp.lastOut ?? 0)) / 24) : null }]); }
    }
  }
  // Kazuo: the scooter's yearly check (bought on day 238), if he remembers his own customers
  const kz = S.reg.get('p:kazuo tanaka'), scooter = S.scooterSince?.();
  if (kz && Number.isFinite(scooter)) {
    const boughtDay = dayOf(scooter), age = day - boughtDay;
    if (age > 0 && age % 365 >= 0 && age % 365 <= 6 && !S.st.flags['p:kazuo tanaka']?.serviceYear?.[Math.floor(age / 365)]) {
      const yr = Math.floor(age / 365);
      if (S.rng.draw(0.25 + 0.5 * kz.personality.C, 'social', 'kazuo', 'service', yr, day)) {
        sendMessage(S, 'p:kazuo tanaka', 'takeshi', "Your scooter's due its yearly check. Bring it by the workshop when you've got an hour.", 'service reminder', tOfDay(day, 10.5), [{ cond: 'scooterAge', days: age, boughtDay }]);
        (S.flags('p:kazuo tanaka').serviceYear ||= {})[yr] = day;
      } else if (age % 365 === 6) (S.flags('p:kazuo tanaka').serviceYear ||= {})[yr] = -day;
    }
  }
}

/** Called from tick: ring due calls; decide answer at the end of the ring (host may answer sooner via answer()). */
export function tickPhone(S, ctx) {
  const now = ctx.t, ph = S.st.phone;
  while (ph.pending.length && ph.pending[0].t <= now) {
    const c = ph.pending.shift();
    if (c.reply) { const m = sendMessage(S, c.from, 'takeshi', c.text, c.action ? 'check in' : 'reply', now, c.causes || []); if (c.action) S.contactHappened?.(c, m.ev, now); continue; }
    if (now - c.t > 2) { c.t = now; }
    const id = `call${dayOf(now)}-${++ph.seq}`;
    const ev = S.emit({ type: 'call', t: now, actors: [c.from, 'takeshi'], causes: c.causes, perceived: true, effects: { id, from: c.from, to: 'takeshi', intent: c.intent, status: 'ringing' }, text: `${S.reg.displayName(c.from)} is calling Takeshi (${c.intent})` });
    ph.ringing = { id, from: c.from, t: r2(now), intent: c.intent, topic: c.topic, urgent: c.urgent, ev };
    S.st.stats.callsIn++;
    if (c.action) S.contactHappened?.(c, ev, now);   // a call someone promised in a conversation (actions.mjs)
  }
  const r = ph.ringing;
  if (r && now >= r.t + CONTACT.ringH) resolveRing(S, ctx, null);
  if (ph.active && now >= ph.active.until) endActiveCall(S, now);
}

/** answer(true|false) from the host; null = System 1 decides from his state. */
export function resolveRing(S, ctx, yes) {
  const ph = S.st.phone, r = ph.ringing; if (!r) return null;
  ph.ringing = null;
  const now = ctx.t, a = ctx.activity || {};
  let ans = yes;
  if (ans == null) {
    const asleep = a.kind === 'sleep', busy = !!S.st.chat || a.kind === 'work' || a.state === 'riding';
    const feel = S.hisFeeling(r.from) ?? 0;
    const p = asleep ? 0.05 : busy ? 0.15 : clamp(0.75 + feel * 0.06 + (r.urgent ? 0.15 : 0), 0.2, 0.97);
    ans = S.rng.draw(p, 'social', 'answer', r.id);
  }
  const pp = per(S, r.from);
  if (!ans) {
    pp.missed.push({ t: r.t, id: r.id, ev: r.ev }); pp.lastIn = r.t;
    S.emit({ type: 'call', t: now, actors: [r.from, 'takeshi'], causes: [r.ev], perceived: true, effects: { id: r.id, status: 'missed', intent: r.intent }, text: `Missed call from ${S.reg.displayName(r.from)}`, line: `[people] missed call from ${S.reg.displayName(r.from)}` });
    if (r.urgent) sendMessage(S, r.from, 'takeshi', `Takeshi, please call me back. ${S.threadFact(r.from, true) || ''}`.trim(), 'call me back', now + 0.05, [r.ev]);
    return false;
  }
  const minutes = S.rng.int(r.from === 'p:keiko moriyama' ? 12 : 5, r.from === 'p:keiko moriyama' ? 30 : 15, 'social', 'callLen', r.id);
  ph.active = { id: r.id, with: r.from, from: r.from, t: r2(now), until: r2(now + minutes / 60), intent: r.intent, topic: r.topic, ev: r.ev, incoming: true };
  pp.lastIn = now; pp.unreturned = 0; pp.missed.forEach((m) => { m.returned = true; });
  S.emit({ type: 'call', t: now, actors: [r.from, 'takeshi'], causes: [r.ev], perceived: true, effects: { id: r.id, status: 'answered', minutes, intent: r.intent }, text: `Takeshi answered ${S.reg.displayName(r.from)}'s call (${r.topic})`, line: `· Takeshi Moriyama talks on the phone with ${S.reg.displayName(r.from)} (${minutes} min)` });
  return true;
}

export function endActiveCall(S, now) {
  const c = S.st.phone.active; if (!c) return;
  S.st.phone.active = null;
  const tie = S.tie(c.with);
  addHours(S, tie, 'call', (c.until - c.t), now, c.ev);
  const told = S.tellAll(c.with, now, 'phone');
  S.remember(c.with, { t: now, kind: 'call', what: `${c.incoming ? 'I called him' : 'he called me'} — ${c.topic || 'we caught up'}`, feel: 0.5, ev: c.ev });
  S.noticed(`On the phone ${S.reg.first(c.with)} talked about: ${told.length ? told.join('; ') : c.topic || 'how things are'}.`, now);
}

/** His call: option 'call:<pid>' begin. Returns minutes or null when nobody answers. */
export function placeCall(S, pid, ctx) {
  const now = ctx.t, p = S.reg.get(pid), w = whereabouts(S, pid, now);
  const pAns = w.state === 'work' ? 0.2 : w.state === 'sleep' ? 0.05 : w.state === 'sick' ? 0.6 : 0.85;
  const id = `call${dayOf(now)}-${++S.st.phone.seq}`;
  S.st.stats.callsOut++;
  const pp = per(S, pid); pp.lastOut = now;
  const returning = pp.missed.find((m) => !m.returned);
  const ok = S.rng.draw(pAns, 'social', 'theyAnswer', id);
  const causes = returning?.ev ? [returning.ev] : [{ cond: 'hisChoice', option: `call:${pid}` }];
  if (!ok) {
    S.emit({ type: 'call', t: now, actors: ['takeshi', pid], causes, perceived: true, effects: { id, from: 'takeshi', to: pid, status: 'noAnswer', theirState: w.state }, text: `Takeshi called ${S.reg.displayName(pid)}; no answer` });
    if (S.rng.draw(clamp(p.personality.C, 0.2, 0.9), 'social', 'callback', id)) scheduleCall(S, pid, now + 0.5 + S.rng.u('social', 'callbackT', id) * 2.5, 'returning his call', 'returning his call', [{ cond: 'missedHisCall', id }]);
    return null;
  }
  const minutes = S.rng.int(pid === 'p:keiko moriyama' ? 12 : 4, pid === 'p:keiko moriyama' ? 30 : 12, 'social', 'callLen', id);
  pp.unreturned = 0; pp.urge = 0; pp.missed.forEach((m) => { m.returned = true; });
  const ev = S.emit({ type: 'call', t: now, actors: ['takeshi', pid], causes, perceived: true, effects: { id, from: 'takeshi', to: pid, status: 'answered', minutes, returning: !!returning }, text: `Takeshi called ${S.reg.displayName(pid)}${returning ? ' back' : ''}`, line: `· Takeshi Moriyama calls ${S.reg.displayName(pid)}${returning ? ' back' : ''} (${minutes} min)` });
  S.st.phone.active = { id, with: pid, t: r2(now), until: r2(now + minutes / 60), intent: returning ? 'call back' : 'call', topic: null, ev, incoming: false };
  if (S.tie(pid)) S.tie(pid).their.feeling = r2(Math.min(5, S.tie(pid).their.feeling + (returning ? 0.4 : 0.2)));
  return minutes;
}
