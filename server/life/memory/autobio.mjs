// Autobiography layers: day → week → month → year → life chapters (append-only), the core self and "lately".
// Deterministic extractive builders; the LLM may write month/year chapters through the budget (strict JSON schema,
// grounded), and these builders are the fallback when it is refused or fails.
import { clip, firstSentence, yenFmt, norm } from './text.mjs';
import { dateOfDay, longDate, monthName, MONTHS, duration, DOW } from './dates.mjs';
import { affectOf } from './emotion.mjs';

/** Merge day facts over a set of day records. */
export function aggregate(dayRecs) {
  const a = { days: dayRecs.length, workDays: 0, earned: 0, spent: 0, people: {}, places: {}, visits: [], firsts: [], journals: [], from: Infinity, to: -Infinity };
  for (const d of dayRecs) {
    const f = d.facts || {};
    a.from = Math.min(a.from, d.day); a.to = Math.max(a.to, d.day);
    if (f.earned > 0 || f.shifts > 0) a.workDays++;
    a.earned += f.earned || 0; a.spent += (f.spent || 0) + (f.rent || 0);
    for (const [p, n] of Object.entries(f.people || {})) a.people[p] = (a.people[p] || 0) + n;
    for (const [p, n] of Object.entries(f.places || {})) if (/^[A-Z]/.test(p) && !/^(A|An|The) /.test(p) && p !== 'home') a.places[p] = (a.places[p] || 0) + n;
    for (const v of f.visits || []) if (!a.visits.includes(v)) a.visits.push(v);
    for (const x of f.firsts || []) a.firsts.push(x);
    if (d.journal) a.journals.push(d.journal);
  }
  return a;
}
const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map(([k]) => k);
const list = (xs) => xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

/** The most felt line among the period's journals (strongest affect; ties → earliest). */
function feltLine(journals) {
  let best = null, bs = -1;
  for (const j of journals) {
    const s = firstSentence(j.text, 150), a = affectOf(j.text), score = Math.abs(a.v) + a.a * 0.3;
    if (score > bs + 1e-9) { bs = score; best = s; }
  }
  return best;
}

export function weekText(dayRecs, { workPlace, notable = [] } = {}) {
  const a = aggregate(dayRecs), parts = [];
  const head = `Week of ${longDate(a.from)}`;
  if (a.workDays) parts.push(`worked ${a.workDays} day${a.workDays > 1 ? 's' : ''}${workPlace ? ` at ${workPlace}` : ''}${a.earned ? ` (earned ${yenFmt(a.earned)}, spent ${yenFmt(a.spent)})` : ''}`);
  const ppl = top(a.people, 3); if (ppl.length) parts.push(`mostly with ${list(ppl)}`);
  const pl = top(a.places, 3).filter((p) => p !== workPlace); if (pl.length) parts.push(`also at ${list(pl)}`);
  const firsts = a.firsts.slice(0, 3); if (firsts.length) parts.push(`new: ${firsts.join('; ')}`);
  let s = `${head}: ${parts.join('; ') || 'a quiet week'}.`;
  const big = notable.sort((x, y) => y.imp - x.imp || x.t - y.t)[0];
  if (big) s += ` ${firstSentence(big.text, 140)}`;
  const felt = feltLine(a.journals); if (felt) s += ` What stayed with me: “${felt}”`;
  return clip(s, 520);
}

export function monthText(dayRecs, { workPlace, notable = [], newPeople = [], firstMonth = false, from = null } = {}) {
  // the month is named from its own period (`from`), never from the day records: a month with none would be "undefined NaN"
  const a = aggregate(dayRecs), d0 = dateOfDay(Number.isFinite(from) ? from : Number.isFinite(a.from) ? a.from : 1);
  const name = `${MONTHS[d0.m - 1]} ${d0.y}`;
  const parts = [];
  if (a.workDays) parts.push(`${a.workDays} days at ${workPlace || 'work'}; earned ${yenFmt(a.earned)}, spent ${yenFmt(a.spent)}`);
  const ppl = top(a.people, 4); if (ppl.length) parts.push(`the people: ${list(ppl)}`);
  if (newPeople.length) parts.push(`met for the first time: ${list(newPeople.slice(0, 4))}`);
  const pl = top(a.places, 4).filter((p) => p !== workPlace); if (pl.length) parts.push(`places: ${list(pl)}`);
  if (a.visits.length) parts.push(`looked around ${a.visits.length} place${a.visits.length > 1 ? 's' : ''} (${a.visits.slice(0, 2).map((v) => `"${v}"`).join(', ')})`);
  let s = `${name}${firstMonth ? ' — my first month in Everland' : ''}: ${parts.join('; ') || 'a quiet month'}.`;
  const big = [...notable].sort((x, y) => y.imp - x.imp || x.t - y.t).slice(0, 2);
  for (const b of big) s += ` ${firstSentence(b.text, 140)}`;
  const felt = feltLine(a.journals); if (felt) s += ` In my own words: “${felt}”`;
  return { title: `${name}${firstMonth ? ': arriving' : ''}`, text: clip(s, 700) };
}

export function yearText(monthChapters, aggr, { workPlace, notable = [], year, firstYear = false } = {}) {
  const months = aggr.months ?? monthChapters.length; // calendar months lived in the year (not how many chapters exist yet)
  let s = `${year}${firstYear && Number.isFinite(aggr.from) ? ` (from ${MONTHS[dateOfDay(aggr.from).m - 1]}, when I came to Everland)` : ''}: ${months} month${months > 1 ? 's' : ''}`;
  if (aggr.workDays) s += `, ${aggr.workDays} working days at ${workPlace || 'work'} (earned ${yenFmt(aggr.earned)})`;
  const ppl = top(aggr.people, 4); if (ppl.length) s += `; the people of the year: ${list(ppl)}`;
  s += '.';
  for (const b of [...notable].sort((x, y) => y.imp - x.imp || x.t - y.t).slice(0, 3)) s += ` ${firstSentence(b.text, 130)}`;
  return { title: `${year}`, text: clip(s, 800) };
}

/** A closed life chapter, from one turning point to the next. */
export function lifeChapterText(fromDay, toDay, startEp, endEp, aggr) {
  const span = duration(fromDay, toDay);
  const startWhat = startEp ? firstSentence(startEp.text, 100).replace(/[.!]$/, '') : `coming to Everland`;
  const endWhat = endEp ? firstSentence(endEp.text, 100).replace(/^My ([\w ]+?): bought\b.*$/i, 'I bought my $1').replace(/[.!]$/, '') : '';
  const ppl = top(aggr.people, 3);
  const title = `${monthName(fromDay)} – ${monthName(toDay)}`;
  const text = clip(`From ${longDate(fromDay)} to ${longDate(toDay)} (${span}): ${startWhat}${endWhat ? `, until ${endWhat.charAt(0).toLowerCase()}${endWhat.slice(1)}` : ''}. ${aggr.workDays} working days${ppl.length ? `; the people then: ${list(ppl)}` : ''}.`, 600);
  return { title, text };
}

// ------------------------------------------------------------------ LLM chapter (strict schema)
export function chapterMessages({ name, kind, label, lines, facts }) {
  return [
    { role: 'system', content: `You are ${name}. You are looking back over your own notes from a stretch of your life, writing a short chapter of your memoir in the first person. Use only what the notes say: no new people, places, purchases or amounts. Reply with one JSON object only.` },
    { role: 'user', content: `## My notes from ${label}\n${lines.join('\n')}\n\n## Facts\n${facts.join('\n')}\n\n## Task: the ${kind} chapter of my life\nJSON (types matter): {"title": string (≤ 8 words), "summary": string (60–120 words, first person, past tense, specific), "turning_points": [string] (0–3, things that changed), "people": [string] (names from the notes only), "places": [string] (from the notes only)}` },
  ];
}

export function validateChapter(j) {
  if (!j || typeof j !== 'object') return null;
  const title = typeof j.title === 'string' ? clip(j.title, 70) : '';
  const summary = typeof j.summary === 'string' ? j.summary.trim() : '';
  const wc = summary.split(/\s+/).filter(Boolean).length;
  if (!title || wc < 30 || wc > 180) return null;
  const arr = (x, n) => (Array.isArray(x) ? x : []).filter((s) => typeof s === 'string' && s.trim()).slice(0, n).map((s) => clip(s, 120));
  return { title, summary: clip(summary, 1100), turning_points: arr(j.turning_points, 3), people: arr(j.people, 8), places: arr(j.places, 8) };
}

// ------------------------------------------------------------------ core self
/** Third-person identity text → first person ("He carries" → "I carry"). */
export function firstPerson(s, name) {
  const given = name.split(' ')[0];
  let t = String(s || '').replace(new RegExp(`\\b${given}(?:\\s+${name.split(' ').slice(1).join(' ')})?['’]s\\b`, 'g'), 'my').replace(new RegExp(`\\b${given}(?:\\s+${name.split(' ').slice(1).join(' ')})?\\b`, 'g'), 'I');
  t = t.replace(/\bhimself\b/g, 'myself').replace(/\bherself\b/g, 'myself').replace(/\bHis\b/g, 'My').replace(/\bhis\b/g, 'my').replace(/\bhim\b/g, 'me').replace(/\bHe\b/g, 'I').replace(/\bhe\b/g, 'I');
  return t.replace(/\bI (is|has|does|was|goes|[a-z]+?(?:ies|ches|shes|sses|xes|s))\b/g, (all, v) => `I ${conj(v)}`);
}
function conj(v) {
  const irr = { is: 'am', has: 'have', does: 'do', was: 'was', goes: 'go' };
  if (irr[v]) return irr[v];
  if (/ies$/.test(v)) return v.slice(0, -3) + 'y';
  if (/(ches|shes|sses|xes)$/.test(v)) return v.slice(0, -2);
  if (/ss$/.test(v) || /us$/.test(v)) return v;
  return v.endsWith('s') ? v.slice(0, -1) : v;
}

/** Render the core self from its slots; durations and age are computed at render time, never stored. */
export function renderCore(slots, { day, age, name, full = true }) {
  const out = [];
  const origin = slots.origin && /^(nagoya |tokyo |osaka )?(suburb|village|town|city|fishing|farming|mountain)/i.test(slots.origin) && !/^(a|an|the) /i.test(slots.origin) ? `a ${slots.origin.replace(/^(\w+) suburb$/i, 'suburb of $1')}` : slots.origin;
  out.push(`I'm ${name}${Number.isFinite(age) ? `, ${age}` : ''}${origin ? `, from ${origin}` : ''}.`);
  if (slots.past && full) out.push(slots.past);
  if (slots.arrivedDay) out.push(`I came to Everland in ${monthName(slots.arrivedDay)}, ${duration(slots.arrivedDay, day)} ago.`);
  if (slots.work) out.push(`I work ${slots.work.what}${slots.work.days ? ` (${slots.work.days})` : ''}${slots.work.sinceDay ? `, and have since ${monthName(slots.work.sinceDay)}` : ''}.`);
  if (slots.home) out.push(`I live in ${slots.home}.`);
  if (slots.temper && full) out.push(slots.temper);
  if (slots.values?.length) out.push(`What I hold to: ${slots.values.slice(0, 2).map((v) => clip(v.replace(/[.,]?\s*yo\.?$/i, '').replace(/^I reali[sz]e (that )?/i, '').replace(/\.$/, ''), 90)).join('; ')}.`);
  if (slots.people?.length) out.push(`The people closest to me here: ${list(slots.people)}.`);
  const words = out.join(' ').split(/\s+/);
  return words.length > 160 ? words.slice(0, 160).join(' ').replace(/[,;:]$/, '') + '…' : words.join(' ');
}

/** "Lately": the past week, extractive (≈ 60–90 words). */
export function latelyText(dayRecs, { workPlace, insights = [], goals = [], nowDay } = {}) {
  if (!dayRecs.length) return '';
  const a = aggregate(dayRecs);
  const parts = [];
  if (a.workDays) parts.push(`${a.workDays} shift${a.workDays > 1 ? 's' : ''} at ${workPlace || 'work'}`);
  const off = a.days - a.workDays; if (off > 0) parts.push(`${off} day${off > 1 ? 's' : ''} off`);
  const ppl = top(a.people, 3); if (ppl.length) parts.push(`most time with ${list(ppl)}`);
  const pl = top(a.places, 3).filter((p) => p !== workPlace); if (pl.length) parts.push(`meals and stops at ${list(pl)}`);
  if (a.firsts.length) parts.push(`new: ${a.firsts.slice(0, 2).join('; ')}`);
  let s = `Lately (since ${DOW[a.from % 7]} ${dateOfDay(a.from).d} ${MONTHS[dateOfDay(a.from).m - 1].slice(0, 3)}): ${parts.join('; ')}.`;
  const g = goals.filter((x) => x.status === 'active').map((x) => x.text)[0];
  const ins = insights[0];
  if (ins) s += ` On my mind: ${firstSentence(ins.text, 110)}`;
  else if (g) s += ` What I'm working at: ${clip(g, 90)}.`;
  void nowDay;
  return clip(s, 520);
}

export const normTitle = (s) => norm(s).replace(/^(murakami's|haruki murakami's)\s+/, '').replace(/["“”]/g, '').trim();
