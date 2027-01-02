// psyche/appraisal.mjs: what an event means to him (appraisal theory: Lazarus 1991; Scherer 2001).
//
// Each event is appraised on a few dimensions:
//   r      goal relevance 0..1        g   congruence −1..1 (obstructs … furthers what he wants)
//   c      control / coping 0..1      agency 'self' | 'other' | 'circ'
//   social bond change −1..1         irrev irreversibility 0..1
//   tag    the discrete feeling it tends to colour (proud, tender, ashamed, irritated, anxious, sad, lonely, hopeful …)
//   drive  satisfactions to drives {social, competence, meaning, autonomy, safety}
// A source module may attach `effects.appraisal` with any of these to refine it (for example a warm chat: tone +0.8);
// psyche stays the place where meaning is computed. Unknown types appraise as nothing (no affect from nowhere).

import { F, num, clamp, words } from './util.mjs';

const T = (r, g, c, extra = {}) => ({ r, g, c, agency: 'circ', social: 0, irrev: 0, tag: null, drive: {}, ...extra });

// [pattern, (f, ctx, psy) → appraisal | null]
const RULES = [
  [/^(illness|illnessStart|illnessOnset|onset|sick|fell_?ill|symptoms?|caughtCold|fever)$/i, (f) => T(0.75, -0.55 * sev(f, 0.6), 0.3, { tag: 'weary', irrev: 0.15, drive: { safety: -0.3 } })],
  [/^(injury|injured|accident|fall|fell)$/i, (f) => T(0.85, -0.7 * sev(f, 0.6), 0.25, { tag: 'anxious', irrev: 0.35, drive: { safety: -0.4 } })],
  [/^(ambulance|hospital|hospitalised|hospitalized|surgery|emergency)$/i, () => T(1, -0.8, 0.1, { tag: 'anxious', irrev: 0.5, drive: { safety: -0.6 } })],
  [/^(recovered|healed|recovery|discharged|feverBroke)$/i, () => T(0.6, 0.45, 0.7, { tag: 'hopeful', drive: { safety: 0.3, competence: 0.05 } })],
  [/^(treated|clinicVisit|medicine|prescribed)$/i, () => T(0.4, 0.15, 0.6, { tag: null, drive: { safety: 0.2 } })],

  [/^(commitment|promise)(Kept|Met|Honoured|Honored|Fulfilled)$/i, (f) => {
    const self = byWhom(f) === 'self';
    return T(0.7, 0.5, 0.7, { agency: self ? 'self' : 'other', social: 0.55, tag: self ? 'proud' : 'tender', drive: { social: 0.3, meaning: 0.25 } });
  }],
  [/^(commitment|promise)(Missed|Broken|Failed|NoShow|StoodUp)$/i, (f) => {
    const self = byWhom(f) === 'self';
    return self
      ? T(0.7, -0.45, 0.6, { agency: 'self', social: -0.35, tag: 'ashamed', drive: { meaning: -0.2 } })
      : T(0.7, -0.5, 0.35, { agency: 'other', social: -0.55, tag: 'sad', drive: { social: -0.1 } });
  }],
  [/^(commitment|promise)(Cancelled|Canceled|Postponed)$/i, (f) => T(0.45, -0.2, 0.5, { agency: byWhom(f) === 'self' ? 'self' : 'other', social: -0.15, tag: null })],
  [/^(commitment|promise)(Made|Accepted|Agreed)$/i, () => T(0.4, 0.2, 0.7, { social: 0.25, tag: 'hopeful', drive: { social: 0.08, meaning: 0.1 } })],

  [/^(bookFinished|finishedBook|readFinished)$/i, () => T(0.6, 0.45, 0.8, { agency: 'self', tag: 'proud', drive: { competence: 0.35, meaning: 0.2 } })],
  [/^(skillUp|skill|skillProgress|learned)$/i, (f) => T(0.45, 0.3 * clamp(num(f.gain, 1), 0.3, 1.5), 0.8, { agency: 'self', tag: 'proud', drive: { competence: 0.25 } })],
  [/^(goalDone|goalCompleted|goalAchieved)$/i, () => T(0.8, 0.6, 0.8, { agency: 'self', tag: 'proud', irrev: 0.2, drive: { meaning: 0.4, competence: 0.3 } })],
  [/^(goalProgress)$/i, (f) => T(0.4, 0.15 + 0.2 * clamp(num(f.delta, 10) / 25), 0.8, { agency: 'self', drive: { meaning: 0.12, competence: 0.08 } })],
  [/^(goalAbandoned|goalDropped|goalFailed)$/i, () => T(0.6, -0.35, 0.5, { agency: 'self', tag: 'sad', drive: { meaning: -0.25 } })],
  [/^(mistake|blunder|scolded|complaint)$/i, () => T(0.5, -0.3, 0.6, { agency: 'self', tag: 'ashamed', drive: { competence: -0.15 } })],
  [/^(praised|thanked|compliment|tip)$/i, () => T(0.45, 0.35, 0.7, { agency: 'other', social: 0.3, tag: 'proud', drive: { competence: 0.12, meaning: 0.1 } })],

  [/^(jointActivity|metUp|visit(ed)?Together)$/i, () => T(0.6, 0.45, 0.7, { agency: 'other', social: 0.55, tag: 'tender', drive: { social: 0.35, meaning: 0.2 } })],
  [/^commitmentConfirmed$/i, () => T(0.3, 0.15, 0.7, { social: 0.2, tag: 'hopeful', drive: { social: 0.05 } })],
  [/^(gift|kindness|helped|visitedBy|invited)$/i, () => T(0.5, 0.4, 0.6, { agency: 'other', social: 0.5, tag: 'tender', drive: { social: 0.25, meaning: 0.1 } })],
  [/^(helpedSomeone|gaveHelp)$/i, () => T(0.45, 0.35, 0.8, { agency: 'self', social: 0.35, tag: 'tender', drive: { meaning: 0.25, social: 0.1 } })],
  [/^(conflict|argument|quarrel|insulted|rude)$/i, () => T(0.6, -0.5, 0.45, { agency: 'other', social: -0.6, tag: 'irritated' })],
  [/^(bereavement|death|died|passedAway|funeral)$/i, () => T(1, -0.9, 0.1, { agency: 'circ', social: -0.8, irrev: 1, tag: 'sad', drive: { meaning: -0.3 } })],
  [/^(jobLoss|fired|laidOff|shopClosed)$/i, () => T(0.95, -0.7, 0.3, { irrev: 0.7, tag: 'anxious', drive: { safety: -0.5, competence: -0.3 } })],
  [/^(newJob|promotion|raise|wageRise)$/i, () => T(0.7, 0.45, 0.6, { irrev: 0.4, tag: 'hopeful', drive: { safety: 0.3, competence: 0.2 } })],
  [/^(newFriend|friendship)$/i, () => T(0.7, 0.5, 0.6, { social: 0.7, irrev: 0.3, tag: 'tender', drive: { social: 0.35 } })],
  [/^(moved|movedHouse)$/i, () => T(0.7, 0.1, 0.5, { irrev: 0.6, tag: 'restless' })],
  [/^(letter|news|callReceived)$/i, (f) => T(0.4, 0.25 * clamp(num(f.tone, 0.5), -1, 1), 0.6, { agency: 'other', social: 0.3 * clamp(num(f.tone, 0.5), -1, 1), tag: num(f.tone, 0.5) > 0.3 ? 'tender' : null, drive: { social: 0.15 } })],

  [/^(typhoon|typhoonWarning|storm|stormWarning|earthquake)$/i, (f) => T(0.7, -0.3 * sev(f, 0.7), 0.3, { tag: 'anxious', drive: { safety: -0.35 } })],
  [/^(heatwave|coldSnap)$/i, () => T(0.35, -0.15, 0.5, { tag: 'weary', drive: { safety: -0.05 } })],
  [/^(tramLate|tramDelay|delay|missedTram)$/i, (f) => T(0.3, -0.12 - 0.15 * clamp(num(f.delayMin, num(f.lateMin, 10)) / 30), 0.25, { tag: 'irritated' })],
  [/^(priceUp|rentUp|billUp)$/i, (f) => T(0.35, -0.15, 0.3, { tag: 'irritated', drive: { safety: -0.08 } })],
  [/^(lostItem|lost|broke|brokeDown|theft|scooterBreakdown)$/i, () => T(0.5, -0.35, 0.4, { tag: 'irritated', irrev: 0.2, drive: { safety: -0.1 } })],
  [/^(ranOut|scooterBatteryWeak|cookFailed|shopFailed)$/i, () => T(0.2, -0.12, 0.7, { tag: 'irritated' })],
  [/^callInSick$/i, () => T(0.35, -0.12, 0.6, { agency: 'self', tag: 'weary', drive: { competence: -0.03 } })],
  [/^(selfCare|smoked|bath|sento)$/i, () => T(0.12, 0.08, 0.9, { agency: 'self' })],
  [/^ate$/i, (f) => (num(f.quality, 0.5) >= 0.7 ? T(0.15, 0.1, 0.9, { agency: 'self', drive: { competence: 0.02 } }) : null)],
  [/^cooked$/i, (f) => T(0.2, 0.05 + 0.15 * clamp(num(f.quality, 0.5)), 0.9, { agency: 'self', drive: { competence: 0.04 } })],
  [/^(memoryRecall|reminisce)$/i, (f) => (f.affect && typeof f.affect === 'object' ? T(0.25, 0.4 * clamp(num(f.affect.v), -1, 1), 0.7, { tag: 'nostalgic' }) : null)],
  // a dream he remembers: a small impulse in its own colour (memory/index.mjs dream(); origin 'dreamed', never a fact)
  [/^memoryDream$/i, (f) => (f.affect && typeof f.affect === 'object' ? T(0.2, 0.3 * clamp(num(f.affect.v), -1, 1), 0.6, { tag: num(f.affect.v) <= -0.2 ? 'anxious' : num(f.affect.v) >= 0.2 ? 'tender' : null }) : null)],
  // an idea of his own (wander/): a flicker of something to look forward to
  [/^idea$/i, () => T(0.15, 0.12, 0.8, { agency: 'self', tag: 'hopeful', drive: { autonomy: 0.01 } })],
  [/^(found|foundItem|discovery|discovered)$/i, () => T(0.4, 0.3, 0.6, { tag: 'cheerful', drive: { competence: 0.05 } })],
  [/^(recall|recalled|involuntaryMemory)$/i, (f) => T(0.3, 0.08 * clamp(num(f.tone, 0.3), -1, 1), 0.7, { tag: 'nostalgic' })],

  // existing body events (fields at top level)
  [/^earned$/i, (f) => num(f.amount) >= 2000 ? T(0.15, 0.04, 0.9, { agency: 'self', drive: { competence: 0.02, safety: 0.02 } }) : null],
  [/^(wage|payday|salary|payslipHanded)$/i, () => T(0.35, 0.15, 0.9, { tag: null, drive: { safety: 0.12 } })],
  [/^chatEnd$/i, (f) => {
    const lines = num(f.lines, num(f.turns, 2));
    const tone = clamp(num(f.tone, num(f.warmth, 0.15)), -1, 1);
    return T(0.25 + 0.05 * Math.min(lines, 6), 0.08 + 0.25 * tone, 0.7, { agency: 'other', social: 0.15 + 0.35 * tone, tag: tone > 0.55 ? 'tender' : tone < -0.3 ? 'irritated' : null, drive: { social: 0 } });
  }],
];

// types that describe a person's own state: about someone else they move him only through sympathy
export const SELF_STATE = /^(illness|illnessStart|illnessOnset|onset|sick|fell_?ill|symptoms?|caughtCold|fever|injury|injured|accident|fall|fell|ambulance|hospital|hospitalised|hospitalized|surgery|emergency|recovered|healed|recovery|discharged|feverBroke|treated|clinicVisit|medicine|prescribed)$/i;

/** Is the event about Takeshi himself (his body, his acts), as opposed to someone else's life? */
export function aboutHim(ev) {
  const f = F(ev);
  if (f.src === 'body' || f.src === 'abstract-body') return true;
  const a = Array.isArray(ev.actors) ? ev.actors : [];
  if (a.some((x) => /^takeshi/i.test(String(x)))) return true;
  return !a.length && !f.person;
}

/** Someone else's illness/recovery: sympathy scaled by closeness, no lasting weight unless he is close. */
export function sympathize(a, closeness) {
  return { ...a, r: a.r * 0.35 * closeness, g: a.g * 0.5, c: 0.6, social: 0, irrev: 0, tag: closeness >= 0.7 && a.g < 0 ? 'anxious' : null, drive: {}, other: true };
}

function sev(f, d) { return clamp(num(f.severity, num(f.intensity, d)), 0, 1.5); }
function byWhom(f) {
  const b = String(f.by ?? f.who ?? f.broker ?? '').toLowerCase();
  if (b === 'self' || b === 'me' || b === 'takeshi' || b.startsWith('takeshi')) return 'self';
  return 'other';
}

/** The social module's commitments arrive as type 'commitment' with effects.status; read them as commitmentMissed etc. */
const STATUS = { open: 'Made', made: 'Made', confirmed: 'Made', accepted: 'Made', missed: 'Missed', broken: 'Broken', kept: 'Kept', met: 'Kept', cancelled: 'Cancelled', canceled: 'Cancelled', postponed: 'Postponed' };
export function normType(ev) {
  const ty = String(ev?.type || '');
  if (/^(commitment|promise)$/i.test(ty)) {
    const f = F(ev), st = String(f.status || '').toLowerCase();
    if (st === 'open' && f.change === 'confirmed') return 'commitmentConfirmed';
    return STATUS[st] ? `commitment${STATUS[st]}` : 'commitmentNote';
  }
  return ty;
}

/** Appraise one event. Returns null when it means nothing in particular. */
export function appraise(ev, ctx = {}) {
  if (!ev || !ev.type) return null;
  const f = F(ev);
  const type = normType(ev);
  let a = null;
  for (const [re, fn] of RULES) if (re.test(type)) { a = fn(f, ctx); break; }
  // weather objects announced as events: { type: 'weather', state: 'typhoon' }
  if (!a && /^weather/i.test(ev.type)) {
    const s = String(f.state ?? f.kind ?? '').toLowerCase();
    if (/typhoon|storm/.test(s)) a = T(0.7, -0.3, 0.3, { tag: 'anxious', drive: { safety: -0.35 } });
  }
  const o = f.appraisal && typeof f.appraisal === 'object' ? f.appraisal : null;
  if (o) a = { ...(a || T(0.3, 0, 0.5)), ...pickNum(o, ['r', 'g', 'c', 'social', 'irrev']), ...(o.tag ? { tag: String(o.tag) } : {}), ...(o.agency ? { agency: String(o.agency) } : {}) };
  if (!a) return null;
  a.r = clamp(num(a.r), 0, 1); a.g = clamp(num(a.g), -1, 1); a.c = clamp(num(a.c, 0.5), 0, 1);
  a.social = clamp(num(a.social), -1, 1); a.irrev = clamp(num(a.irrev), 0, 1);
  a.type = type;
  return a;
}
function pickNum(o, keys) { const out = {}; for (const k of keys) if (typeof o[k] === 'number') out[k] = o[k]; return out; }

/** Is a person name mentioned in the event (actors, with, name)? */
export function actorsOf(ev) {
  const f = F(ev), out = [];
  for (const x of [].concat(f.actors || [], f.with ? [f.with] : [], f.name ? [f.name] : [], f.who && f.who !== 'self' ? [f.who] : [])) {
    if (x && typeof x === 'string' && !/^takeshi/i.test(x)) out.push(x);
  }
  return [...new Set(out)];
}
export const tone = (s) => {
  const w = words(s);
  let p = 0, n = 0;
  for (const x of w) { if (POS.has(x)) p++; else if (NEG.has(x)) n++; }
  return p + n ? (p - n) / (p + n) : 0;
};
const POS = new Set('thanks thank glad good great nice lovely warm happy fun enjoy enjoyed love kind welcome cheers wonderful delicious sure yes'.split(' '));
const NEG = new Set('sorry sad bad tired awful angry annoyed rude late cancel cancelled no never hate busy sick worried'.split(' '));
