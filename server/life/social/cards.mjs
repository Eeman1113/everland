// social/cards.mjs: what people say from — their own first-person memory card — and his view of his people.
// Also the nightly "their day" note: an optional LLM call with a strict JSON schema, validated against the registry
// and the day's facts, with a deterministic fallback when the budget refuses or the output fails validation.

import { clip, r1, r2, hhmm, hourOf, dayOf, DOW, tieLabel, feelingWord } from './util.mjs';
import { THREADS, whereabouts } from './lives.mjs';
import { trustOf } from './ties.mjs';
import { whenText } from './commitments.mjs';

/** 'Takumi is saving…' → "I'm saving…", "Omar's mother…" → 'my mother…', 'their mother' → 'my mother'. */
export function firstPerson(S, pid, fact) {
  const p = S.reg.get(pid); if (!p?.name) return fact;
  const names = [p.name, p.name.split(' ')[0]].filter((n) => n && !/^(Mr|Mrs|Ms)\.$/.test(n)).map((n) => n.replace(/[.]/g, '\\.'));
  let s = fact;
  for (const n of names) {
    s = s.replace(new RegExp(`^${n}'s `), 'my ').replace(new RegExp(`^${n} is `), "I'm ").replace(new RegExp(`^${n} has `), "I've ").replace(new RegExp(`^${n} says `), 'I think ').replace(new RegExp(`^${n} `), 'I ');
  }
  return s.replace(/\btheir mother\b/g, 'my mother').replace(/\bshe'll\b/g, "I'll").replace(/\bhe's\b/g, "I'm").replace(/\bhis mother\b/g, 'my mother');
}

function threadLines(S, pid) {
  const inner = S.st.inner[pid]; if (!inner) return [];
  return inner.threads.map((th) => { const sd = THREADS[th.id].stages[th.stage]; return sd?.fact || th.title; });
}

/** npcCard(pid, ctx) → concise first-person card for the NPC reply prompt (~≤ 700 chars). */
export function npcCard(S, pid, ctx = {}) {
  const p = S.reg.get(pid); if (!p) return '';
  const now = ctx.t ?? S.now(), date = S.cal.day(dayOf(now)), age = S.reg.ageAt(pid, date);
  const inner = S.st.inner[pid], tie = S.st.ties[pid];
  const job = p.occupation ? `${String(p.occupation).toLowerCase()}${p.workplace?.name && !String(p.occupation).includes(p.workplace.name) ? ` at ${p.workplace.name}` : ''}` : null;
  const parts = [`I'm ${p.name || p.displayName}${age ? `, ${age}` : ''}${job ? `, ${job}` : ''}.`];
  if (inner) {
    const sch = inner.schedule;
    if (sch?.shift) parts.push(`I work ${hhmm(sch.shift[0])}–${hhmm(sch.shift[1])}${sch.daysOff?.length ? `, off ${sch.daysOff.map((d) => DOW[d]).join('/')}` : ''}.`);
    parts.push(`Mood: ${inner.mood.word}${inner.health.status === 'sick' ? `, I have ${inner.health.illness === 'flu' ? 'the flu' : 'a cold'}` : ''}.`);
    const th = threadLines(S, pid).map((f) => firstPerson(S, pid, f));
    if (th.length) parts.push(`On my mind: ${th.join('; ')}.`);
    const note = inner.diary[inner.diary.length - 1];
    if (note && dayOf(now) - note.day <= 2) parts.push(`Lately: ${note.text}`);
  }
  if (tie) {
    const box = inner?.memory || S.st.middle[pid]?.memory || { episodes: [] };
    const ep = box.episodes.filter((e) => e.kind !== 'chat').slice(-2).map((e) => e.what);
    parts.push(`Takeshi (counter staff at Ramen Hoshi): to me he's a ${tieLabel(tie.closeness)}${p.kind === 'family' ? ' — and my brother' : ''}; how I feel about him: ${feelingWord(tie.their.feeling)}${trustOf(tie) < 0.35 ? '; his plans often come to nothing' : ''}.`);
    if (box.summary && !ep.length) parts.push(`(${box.summary}.)`);
    if (ep.length) parts.push(`I remember: ${ep.join('; ')}.`);
    if (box.lastHeSaid) parts.push(`Last time he said "${clip(box.lastHeSaid, 70)}"${box.lastISaid ? ` and I said "${clip(box.lastISaid, 60)}"` : ''}.`);
  } else parts.push("I don't really know Takeshi.");
  const open = S.st.commitments.open.filter((c) => c.who.includes(pid));
  for (const c of open.slice(0, 2)) {
    const d = c.npc[pid];
    parts.push(`We agreed: ${c.label}, ${whenText(c)} at ${c.where.name}${d?.decision === 'break' ? ` — but I can't (${d.reason})` : d?.extra ? ` (I ${d.extra})` : ''}.`);
  }
  if (ctx.intent) parts.push(`I want to ${ctx.intent === 'cancel' ? 'tell him I can\'t make it' : ctx.intent === 'remind' ? 'check our plan is still on' : ctx.intent === 'help' ? 'ask him a favour' : ctx.intent === 'complain' ? 'mention, gently, that he didn\'t show up' : ctx.intent === 'apologise' ? 'apologise for missing our plan' : ctx.intent === 'invite' ? 'invite him' : ctx.intent === 'news' || ctx.intent === 'thread' ? 'tell him something' : 'say hello'}${ctx.topic ? `: ${ctx.topic}` : ''}.`);
  const news = S.newsFor(pid, { t: now, limit: 2 });
  if (news.length) parts.push(`News I could mention (true): ${news.map((n) => n.fact).join('; ')}.`);
  return clip(parts.join(' '), 760);
}

/** promptCard(ctx, purpose) for his prompts: only what he knows (hidden rules). ≤ ~400 chars. */
export function promptCard(S, ctx, purpose) {
  const now = ctx.t, bits = [];
  const due = S.due(ctx, purpose === 'plan' ? 30 : 8);
  for (const d of due.slice(0, 2)) bits.push(`I promised ${d.what} with ${d.with.join(' & ')} ${d.startsIn > 0 ? `at ${hhmm(hourOf(d.t))}${dayOf(d.t) !== dayOf(now) ? ` ${DOW[dayOf(d.t) % 7]}` : ''}` : 'now'} (${d.at})`);
  const ph = S.st.phone;
  if (ph.ringing) bits.push(`my phone is ringing: ${S.reg.first(ph.ringing.from)}`);
  const missed = Object.entries(ph.per).filter(([, pp]) => pp.missed.some((m) => !m.returned));
  for (const [pid, pp] of missed.slice(0, 2)) bits.push(`${pp.missed.length} missed call${pp.missed.length > 1 ? 's' : ''} from ${S.reg.first(pid)}${pp.unreturned ? `; I haven't called back before either` : ''}`);
  const unread = ph.messages.filter((m) => m.to === 'takeshi' && !m.read).slice(-2);
  for (const m of unread) bits.push(`LINE from ${S.reg.first(m.from)}: "${clip(m.text, 70)}"`);
  const heard = Object.entries(S.st.news.told).filter(([, v]) => now - v.t < 48).slice(-2);
  for (const [eid] of heard) { const n = S.st.news.knows[eid]; if (n) bits.push(`heard: ${clip(n.fact, 80)}`); }
  if (purpose === 'reflect') {
    const recent = S.st.commitments.recent.filter((c) => now - (c.closedAt ?? 0) < 24).slice(-2);
    for (const c of recent) bits.push(`${c.label} with ${c.who.filter((w) => w !== 'takeshi').map((w) => S.reg.first(w)).join(' & ')}: ${c.status === 'kept' ? 'it happened' : c.reason?.includes('he did not come') ? "I didn't go" : `didn't happen (${S.hisView(c)})`}`);
  }
  return clip(bits.join('. '), 400);
}

/** perception(ctx): only what he could notice right now. */
export function perceptionOf(S, ctx) {
  const facts = [], cues = [], now = ctx.t, a = ctx.activity || {};
  const ph = S.st.phone;
  if (ph.ringing) { facts.push(`His phone is ringing — ${S.reg.displayName(ph.ringing.from)}.`); cues.push('phone'); }
  if (ph.active) facts.push(`On the phone with ${S.reg.displayName(ph.active.with)}.`);
  for (const m of ph.messages.filter((x) => x.to === 'takeshi' && !x.read && now - x.t < 24).slice(-2)) facts.push(`LINE from ${S.reg.first(m.from)}: "${clip(m.text, 90)}"`);
  if (a.kind === 'work') {
    for (const pid of ['n6', 'n35', 'n67']) {
      const w = whereabouts(S, pid, now), sch = S.st.inner[pid]?.schedule;
      const shouldBe = sch?.shift && !sch.daysOff.includes(dayOf(now) % 7) && hourOf(now) >= sch.shift[0] && hourOf(now) < sch.shift[1];
      if (shouldBe && (w.state === 'sick' || w.state === 'absent')) facts.push(`${S.reg.first(pid)} isn't in today.`);
      const h = S.healthOf(pid);
      if (w.state === 'work' && h?.status === 'sick') { facts.push(`${S.reg.first(pid)} is coughing and sniffling.`); cues.push('illness'); }
    }
  }
  for (const c of S.st.commitments.open) {
    if (now < c.when.t - 0.25 || now > c.when.t + c.when.window) continue;
    if (!S.heAt(ctx, c)) { if (now >= c.when.t - 0.25 && now < c.when.t + 0.1) cues.push(`promise: ${c.label} now`); continue; }
    for (const pid of Object.keys(c.npc)) facts.push(c.npc[pid].present ? `${S.reg.first(pid)} is here for ${c.label}.` : `No sign of ${S.reg.first(pid)} yet.`);
  }
  for (const n of S.st.noticed.filter((x) => now - x.t < 1)) facts.push(n.text);
  return { facts: facts.slice(0, 6), cues: cues.slice(0, 4) };
}

// ------------------------------------------------------------------ nightly "their day"
export const NPC_LIFE_SCHEMA = '{"note": string (≤ 200 chars, first person, about today only), "mood": one of ["cheerful","content","steady","tired","worried","low","irritable","hopeful"], "mood_shift": number between -0.3 and 0.3, "takeshi_feeling_shift": number between -0.3 and 0.3 (0 unless today involved him), "tell_takeshi": null or one fact id from the list}';
const MOODS = ['cheerful', 'content', 'steady', 'tired', 'worried', 'low', 'irritable', 'hopeful'];
const COMMON_CAPS = new Set(['Mum', 'Mom', 'Dad', 'Mother', 'Father', 'Grandma', 'Grandpa', 'Japan', 'Japanese', 'English', 'New', 'Year', 'Obon', 'Shogatsu', 'OK', 'Okay', 'God',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);

export function dayFacts(S, pid, day) {
  const t0 = (day - 1) * 24, t1 = day * 24, facts = [];
  for (const ev of S.events.recent?.({ since: t0, until: t1, limit: 300 }) || []) {
    if (!(ev.actors || []).includes(pid) && ev.effects?.person !== pid) continue;
    if (['npcIntent'].includes(ev.type) && ev.effects?.decision === 'honour') continue;
    facts.push({ id: ev.id, text: clip(ev.text || ev.type, 120) });
  }
  return facts.slice(-8);
}

export function npcLifeMessages(S, pid, day, facts) {
  const p = S.reg.get(pid), inner = S.st.inner[pid];
  const names = [...new Set([p.name, 'Takeshi', ...facts.flatMap((f) => (f.text.match(/[A-Z][a-z]+/g) || []))])];
  return [
    { role: 'system', content: `You write one private diary line for ${p.name}, ${String(p.occupation || '').toLowerCase()}, in a small seaside town in Japan. Use only the facts given; invent no people, places, events or numbers. Reply with one JSON object only.` },
    { role: 'user', content: `Today (${S.cal.day(day).date}). ${p.name}'s mood was ${inner.mood.word}; on their mind: ${threadLines(S, pid).join('; ') || 'nothing special'}.
Facts of the day (id: fact):
${facts.map((f) => `${f.id}: ${f.text}`).join('\n') || '(an ordinary day at work)'}
Names you may use: ${names.join(', ')}.
JSON: ${NPC_LIFE_SCHEMA}` },
  ];
}

/** Strict validation: JSON shape, enums, ranges, no unknown capitalised names, no numbers absent from the facts. */
export function validateNpcLife(S, raw, pid, facts) {
  let o = raw;
  if (typeof raw === 'string') { const m = raw.match(/\{[\s\S]*\}/); if (!m) return null; try { o = JSON.parse(m[0]); } catch { return null; } }
  if (!o || typeof o !== 'object') return null;
  const note = typeof o.note === 'string' ? o.note.trim() : '';
  if (note.length < 8 || note.length > 240) return null;
  if (!MOODS.includes(o.mood)) return null;
  const ms = Number(o.mood_shift), ts = Number(o.takeshi_feeling_shift ?? 0);
  if (!Number.isFinite(ms) || Math.abs(ms) > 0.3 || !Number.isFinite(ts) || Math.abs(ts) > 0.3) return null;
  const factText = facts.map((f) => f.text).join(' ');
  const allowed = new Set(['I', 'Takeshi', 'Ramen', 'Hoshi', 'Today', 'Tomorrow', 'Osaka', 'Nagoya', 'LINE', 'Mr', 'Mrs', ...(factText.match(/[A-Z][a-zA-Z]+/g) || []), ...String(S.reg.get(pid).name).split(' ')]);
  for (const w of note.match(/\b[A-Z][a-z]+\b/g) || []) {
    if (allowed.has(w)) continue;
    if (S.reg.find(w)) return null;                         // a real person who was not part of today: an invented meeting
    if (COMMON_CAPS.has(w)) continue;
    const sentenceStart = new RegExp(`(^|[.!?]\\s+)${w}\\b`).test(note);
    if (sentenceStart) continue;                            // an ordinary word starting a sentence
    return null;                                            // a capitalised name nobody knows: invented
  }
  for (const n of note.match(/\d[\d,]*/g) || []) if (!factText.includes(n)) return null;
  const tell = o.tell_takeshi && facts.some((f) => f.id === o.tell_takeshi) ? o.tell_takeshi : null;
  const involved = facts.some((f) => /Takeshi/.test(f.text));
  return { note, mood: o.mood, moodShift: r2(ms), takeshiShift: involved ? r2(ts) : 0, tell };
}

export function fallbackNote(S, pid, day, facts) {
  const inner = S.st.inner[pid], th = inner.threads[0];
  const f = facts.find((x) => !/means to keep|won't make/.test(x.text));
  let lead;
  const joint = f && /^Takeshi and .+? — (.+) at (.+)$/.exec(f.text);
  if (joint) lead = `Went for ${joint[1]} with Takeshi at ${joint[2]}.`;
  else if (f) { const s = firstPerson(S, pid, f.text); lead = `${s[0].toUpperCase()}${s.slice(1)}.`; }
  else lead = inner.health.status === 'sick' ? 'Still under the weather.' : 'An ordinary day.';
  const about = th ? firstPerson(S, pid, `${S.reg.get(pid).name.split(' ')[0]}'s ${th.title.replace(/^(his|her|their) /, '')}`) : null;
  return { note: clip(`${lead}${about && !lead.toLowerCase().includes(about.slice(3, 12).toLowerCase()) ? ` Thinking about ${about}.` : ''}`, 200), mood: inner.mood.word, moodShift: 0, takeshiShift: 0, tell: null };
}

export { r1 };
