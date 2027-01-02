// psyche/beliefs.mjs: what he has come to believe weighs on what he does (the "learns but doesn't adapt" gap).
//
// Beliefs (the Mind's own list), theories (hidden-rule hunches, theories.mjs) and lasting fears (the body's trauma
// records) are classified by keyword / structure rules (no LLM) into a few decision-relevant themes:
//
//   body    physical cost and rest: pain is a signal, pushing through is damage, stop earlier, rest is an investment
//   wet     wet-weather caution: wet stone steps and pavement, slick roads in the rain
//   ride    scooter caution: one moment on the scooter and everything can go wrong
//   social  care for people: reaching out, shared burden, showing up
//   money   money prudence: steady money, saving, bills on time
//
// Each item has a strength that grows with supporting evidence lived AFTER it was formed (an injury after "ignoring
// small pains leads to big injuries", a fall on wet pavement after the fear of it) and decays slowly toward a floor
// while it stays in his working set (faster once it has left it). A theme's weight is the noisy-or of its items.
// The weights shift option values (drives.valueOf) and a few body-first rules probabilistically; they never override.
// Everything here is deterministic (no rng: draws are made by the caller with the seeded rng).

import { clamp, num, r3, r4, clip, h32, dayOf, ringPush } from './util.mjs';

export const THEMES = ['body', 'wet', 'ride', 'social', 'money'];
export const THEME_LABEL = { body: 'physical cost & rest', wet: 'wet-weather caution', ride: 'scooter caution', social: 'care for people', money: 'money prudence' };

export const BCONFIG = {
  cap: 40,                 // items kept in the working set (older / faded → psyche-archive.jsonl)
  s0: { belief: 0.45, theory: 0.5, fear: 0.7 },   // × (absolute-statement bonus) / × confidence / × fear strength
  absoluteBonus: 0.1,      // "is a signal, not a suggestion", "leads to", "never", "always": held firmly
  gain: 0.2,               // each supporting experience: s += gain × (1 − s)
  floorShare: 0.5,         // decays toward this share of its initial strength while held
  tauDays: 90,             // decay time constant while held
  goneTauDays: 30,         // after it left the working set (the Mind rewrote its beliefs)
  archiveBelow: 0.05,
  markStep: 0.1,           // a theme "strengthens" when its weight rises this much above its last mark
  daysKeep: 200,           // daily behaviour tallies kept (for the belief → behaviour metric)
  windowDays: 14,
  decisionsKeep: 40,
  lineEveryH: 4,           // one "[mind] … instead — belief" line per theme at most this often (events likewise)
};

// [regex, weight] per theme; a theme applies when its hits sum to ≥ 1
const RULES = {
  body: [
    [/\bpains?\b|painful|\baches?\b|\bhurts?\b/i, 0.7], [/\binjur/i, 0.5], [/\brest\b|resting|\bheal|recover/i, 0.6],
    [/push(ing)? through|rusty hinge|\bdamage\b|overdo|wear (me|myself) out/i, 1], [/ignor(e|ed|ing)\b.{0,30}(pain|signal|body|ache)/i, 0.6],
    [/\bbody\b|\bjoints?\b|\bankle|\bknee|\bback\b|\bhip\b|\blegs?\b|\bmobility|two feet/i, 0.5], [/fatigue|tired|worn out|exhaust/i, 0.5],
    [/signal|warning|listen(ing)? to my body|stop(ping)? (before|earlier)|slow down|not as young|screams/i, 0.6], [/\bhealth\b|\bsick\b|\bill\b/i, 0.4],
  ],
  wet: [[/\bwet\b|slick|slipp|puddle/i, 0.6], [/\brain\b|rainy/i, 0.6], [/stone steps|pavement|hazard/i, 0.5], [/storm|typhoon/i, 0.6]],
  ride: [[/scooter|riding|\bride\b/i, 1], [/\broad\b/i, 0.6], [/crash|nearly didn't get up/i, 0.5]],
  social: [[/friend|people|company|lonely|connection|together|neighbou?r/i, 0.6], [/\bcare\b|caring|shared burden|check on|showing up/i, 0.6], [/invit|\bhost/i, 0.6], [/\bcall\b|talk|family|omar|keiko|kazuo/i, 0.4]],
  money: [[/money|\byen\b|¥|saving|savings|\bsave\b|budget|\bbills?\b|spend|wallet|afford|debt|\brent\b|price/i, 0.8], [/steady|careful|on time|pay\b|paying/i, 0.3]],
};
// structure rules: statements that use a theme's words to DENY it (no prudence weight from "savings are useless …")
const AGAINST = {
  money: /useless|beats worrying|not worth|less important|doesn't matter|more important than money/i,
  social: /don't need to force|no need to force|not a commitment|can't enforce|doesn't define/i,
  body: /weakness|soft|lazy/i,
};
const ABSOLUTE = /leads to|is a signal|not a suggestion|not bravery|is damage|\bnever\b|\balways\b|\bmust\b|complete sentence|is an investment|\bbreaks\b/i;

/** Themes a statement is about → [{ theme, m }] (m = match strength, capped at 1.5). */
export function classify(text) {
  const s = String(text || '');
  if (s.length < 6) return [];
  const out = [];
  for (const th of THEMES) {
    let m = 0;
    for (const [rx, w] of RULES[th]) if (rx.test(s)) m += w;
    if (m >= 1 && !(AGAINST[th] && AGAINST[th].test(s))) out.push({ theme: th, m: Math.min(1.5, r3(m)) });
  }
  return out;
}

export function seedBeliefWeights() {
  return { items: [], W: Object.fromEntries(THEMES.map((t) => [t, 0])), marks: [], markAt: Object.fromEntries(THEMES.map((t) => [t, 0])), days: [], decisions: [], lastLine: {}, lastRefreshT: -1, seq: 0 };
}
export function migrateBeliefWeights(B) {
  const d = seedBeliefWeights();
  for (const k in d) if (!(k in B)) B[k] = d[k];
  for (const t of THEMES) { if (!(t in B.W)) B.W[t] = 0; if (!(t in B.markAt)) B.markAt[t] = 0; }
  return B;
}

// the lessons the body attaches to its lasting fears (body/index.mjs _trauma call sites), for fears seeded from the
// body's saved state without the original 'trauma' event at hand
export const LESSONS = {
  'wet pavement in the rain': 'Wet stone steps and pavement can take my legs out from under me.',
  'riding in rain': "The road gets slick in the rain; I nearly didn't get up.",
  'riding at night': 'One moment on the scooter and everything can go wrong.',
  'riding the scooter': 'One moment on the scooter and everything can go wrong.',
  'my health': "I'm not as young as I think.",
};

const itemId = (src, text) => `${src}:${h32(String(text).toLowerCase())}`;

/** Bring the working set in line with what he holds now. sources = [{ src, text, ref?, conf? }]. Returns archived items. */
export function sync(B, sources, t) {
  const C = BCONFIG, now = new Set(), gone = [];
  for (const so of sources) {
    if (!so || typeof so.text !== 'string' || so.text.trim().length < 6) continue;
    const themes = classify(so.text);
    if (!themes.length) continue;
    const id = itemId(so.src, so.text);
    now.add(id);
    let it = B.items.find((x) => x.id === id);
    if (!it) {
      let s0 = C.s0[so.src] ?? 0.4;
      if (so.src === 'belief' && ABSOLUTE.test(so.text)) s0 += C.absoluteBonus;
      if (so.src === 'theory') s0 *= clamp(num(so.conf, 0.5));
      if (so.src === 'fear') s0 *= clamp(num(so.conf, 0.5), 0.2, 1);
      it = { id, src: so.src, ref: so.ref || null, text: clip(so.text, 140), themes, s: r3(clamp(s0)), s0: r3(clamp(s0)), n: 0, ev: [], since: r3(so.since ?? t), lastT: r3(t), held: true };
      B.items.push(it);
    } else {
      if (so.src === 'fear' && Number.isFinite(so.conf)) { const s0 = C.s0.fear * clamp(so.conf, 0.2, 1); if (s0 > it.s0) { it.s = r3(clamp(it.s + (s0 - it.s0))); it.s0 = r3(s0); } }
      if (so.src === 'theory' && Number.isFinite(so.conf)) it.conf = r3(so.conf);
      it.held = true;
    }
  }
  for (const it of B.items) if (!now.has(it.id)) it.held = false;
  // overflow / faded → archive (nothing deleted)
  const keep = [];
  for (const it of B.items) { if (!it.held && it.s < C.archiveBelow) gone.push(it); else keep.push(it); }
  keep.sort((a, b) => (b.held - a.held) || (b.s - a.s));
  while (keep.length > C.cap) gone.push(keep.pop());
  B.items = keep;
  return gone;
}

/** Slow decay (dt game hours). */
export function decay(B, dt) {
  const C = BCONFIG;
  if (!(dt > 0)) return;
  for (const it of B.items) {
    const floor = it.held ? C.floorShare * it.s0 : 0, tau = (it.held ? C.tauDays : C.goneTauDays) * 24;
    if (it.s > floor) it.s = r4(floor + (it.s - floor) * Math.exp(-dt / tau));
  }
}

/** A lived experience that supports a theme: items of that theme formed BEFORE it grow stronger. Returns touched items. */
export function support(B, theme, t, evId) {
  const touched = [];
  for (const it of B.items) {
    if (!it.themes.some((x) => x.theme === theme) || it.since >= t) continue;
    if (evId && it.ev.includes(evId)) continue;
    it.s = r4(clamp(it.s + BCONFIG.gain * (1 - it.s)));
    it.n++; it.lastT = r3(t);
    if (evId) ringPush(it.ev, evId, 8);
    touched.push(it);
  }
  return touched;
}

/** Recompute theme weights (noisy-or of held items, weighted by their match); new strengthening marks are returned. */
export function weigh(B, t, { silent = false } = {}) {
  const marks = [];
  for (const th of THEMES) {
    let p = 1;
    for (const it of B.items) { const m = it.themes.find((x) => x.theme === th); if (m) p *= 1 - clamp(it.s * Math.min(1, m.m)) * (it.held ? 1 : 0.6); }
    const W = r3(clamp(1 - p, 0, 0.95));
    B.W[th] = W;
    if (silent) { B.markAt[th] = W; continue; }   // the first weighing after a load is where he already stands
    if (W >= B.markAt[th] + BCONFIG.markStep) {
      const top = topItems(B, th, 2);
      const mk = { theme: th, t: r3(t), day: dayOf(t), W, from: B.markAt[th], items: top.map((x) => x.id), text: top[0]?.text || null };
      B.marks.push(mk); if (B.marks.length > 60) B.marks.shift();
      B.markAt[th] = W; marks.push(mk);
    } else if (W < B.markAt[th] - BCONFIG.markStep) B.markAt[th] = W;
  }
  return marks;
}

export function topItems(B, theme, n = 1) {
  return B.items.filter((it) => it.themes.some((x) => x.theme === theme)).sort((a, b) => (b.held - a.held) || (b.s - a.s)).slice(0, n);
}

// ------------------------------------------------------------------ behaviour tallies (belief → behaviour metric)
/** Count an opportunity for a theme's behaviour (n) and whether the behaviour happened (m). */
export function tally(B, theme, day, matched) {
  let row = B.days[B.days.length - 1];
  if (!row || row[0] !== day) { row = [day, {}]; B.days.push(row); if (B.days.length > BCONFIG.daysKeep) B.days.shift(); }
  const c = row[1][theme] || (row[1][theme] = [0, 0]);
  c[1]++; if (matched) c[0]++;
}

/** For each strengthening mark: the matching-behaviour rate in the 14 game days after vs the 14 before. */
export function metric(B) {
  const W = BCONFIG.windowDays, out = [];
  const rate = (th, d0, d1) => { let m = 0, n = 0; for (const [d, c] of B.days) if (d >= d0 && d < d1 && c[th]) { m += c[th][0]; n += c[th][1]; } return { m, n, r: n ? r3(m / n) : null }; };
  for (const mk of B.marks) {
    const before = rate(mk.theme, mk.day - W, mk.day), after = rate(mk.theme, mk.day + 1, mk.day + 1 + W);
    out.push({ theme: mk.theme, day: mk.day, W: mk.W, text: mk.text, before, after, delta: before.r != null && after.r != null ? r3(after.r - before.r) : null });
  }
  const scored = out.filter((x) => x.delta != null && x.before.n >= 3 && x.after.n >= 3);
  const totals = {};
  for (const th of THEMES) { let m = 0, n = 0; for (const [, c] of B.days) if (c[th]) { m += c[th][0]; n += c[th][1]; } totals[th] = { m, n, r: n ? r3(m / n) : null }; }
  return { marks: out.slice(-20), scored: scored.length, meanDelta: scored.length ? r3(scored.reduce((s, x) => s + x.delta, 0) / scored.length) : null, positive: scored.filter((x) => x.delta > 0).length, totals };
}

// ------------------------------------------------------------------ what a decision looks like through a theme
export const REST_KINDS = new Set(['home', 'rest', 'sleep', 'bench', 'rehab', 'stretch', 'clinic', 'pharmacy', 'medicine', 'stay', 'reminisce', 'read', 'callInSick', 'bath']);
export const EFFORT_KINDS = new Set(['park', 'river', 'garden', 'beach', 'shrine', 'square', 'walk', 'visit', 'gym', 'dropby', 'yatai', 'shop', 'work']);
export const OUTDOOR_KINDS = new Set(['park', 'river', 'garden', 'beach', 'shrine', 'square', 'bench', 'walk', 'yatai']);
export const SOCIAL_KINDS = new Set(['call', 'chat', 'meet', 'dropby', 'message', 'cafe']);

/**
 * The belief part of an option's value (added to drives.valueOf parts): { x, theme, cond } or null.
 * k: option kind; cond = { pain (felt 0..1), leg (0..1), fatigue, rain, heavy, social (need) }.
 */
export function beliefPart(B, o, k, cond) {
  const W = B.W, id = String(o.id || ''), mins = num(o.minutes);
  const parts = [];
  // physical cost: rest when it hurts, no extra shift, no long walks on a bad leg
  const strain = Math.max(num(cond.pain), 0.8 * num(cond.fatigue) - 0.2);
  if (W.body > 0.05 && strain > 0.2) {
    const s = W.body * clamp((strain - 0.2) / 0.5);
    if (id.startsWith('shift:accept')) parts.push({ x: -0.3 * s, theme: 'body' });
    else if (id.startsWith('shift:decline')) parts.push({ x: 0.12 * s, theme: 'body' });
    else if (REST_KINDS.has(k)) parts.push({ x: 0.3 * s, theme: 'body' });
    else if (EFFORT_KINDS.has(k) && k !== 'work') parts.push({ x: -0.25 * s * clamp(0.4 + mins / 20 + num(cond.leg), 0.4, 1.5), theme: 'body' });
  }
  // wet-weather caution: out in the rain on foot
  if (W.wet > 0.05 && cond.rain) {
    const s = W.wet * (cond.heavy ? 1.3 : 1);
    if (OUTDOOR_KINDS.has(k)) parts.push({ x: -0.3 * s, theme: 'wet' });
    else if (mins >= 8 && k !== 'work') parts.push({ x: -0.12 * s * clamp(mins / 20, 0.4, 1.5), theme: 'wet' });
    else if (REST_KINDS.has(k) && k !== 'clinic') parts.push({ x: 0.08 * s, theme: 'wet' });
  }
  // money prudence: duties first, a wage is welcome, spending hurts a bit more
  if (W.money > 0.05) {
    if (id.startsWith('paybill:')) parts.push({ x: 0.2 * W.money, theme: 'money' });
    else if (id.startsWith('shift:accept')) parts.push({ x: 0.15 * W.money, theme: 'money' });
    else if (num(o.cost) > 1500) parts.push({ x: -0.06 * W.money * clamp(num(o.cost) / 3000, 0.5, 2), theme: 'money' });
  }
  // care for people: reaching out when he has been on his own
  if (W.social > 0.05 && SOCIAL_KINDS.has(k) && k !== 'cafe') parts.push({ x: 0.2 * W.social * clamp(num(cond.social) + 0.2), theme: 'social' });
  if (!parts.length) return null;
  const x = parts.reduce((a, p) => a + p.x, 0);
  const main = parts.slice().sort((a, b) => Math.abs(b.x) - Math.abs(a.x))[0];
  return { x: r4(x), theme: main.theme };
}

/** The behaviour a theme predicts, for the metric: does choosing option kind k match the theme under cond? */
export function matches(theme, k, id = '') {
  if (theme === 'body') return REST_KINDS.has(k) || String(id).startsWith('shift:decline');
  if (theme === 'wet') return !OUTDOOR_KINDS.has(k);
  if (theme === 'money') return String(id).startsWith('paybill:') || String(id).startsWith('shift:accept');
  if (theme === 'social') return SOCIAL_KINDS.has(k);
  if (theme === 'ride') return k !== 'scooter';
  return false;
}
/** Which themes a choice among these options is an opportunity for. */
export function opportunities(cond, options, kindOf) {
  const out = [];
  if (Math.max(num(cond.pain), 0.8 * num(cond.fatigue) - 0.2) >= 0.3 && options.some((o) => REST_KINDS.has(kindOf(o)))) out.push('body');
  if (cond.rain && options.some((o) => OUTDOOR_KINDS.has(kindOf(o)))) out.push('wet');
  if (options.some((o) => String(o.id).startsWith('paybill:'))) out.push('money');
  if (num(cond.social) > 0.5 && options.some((o) => SOCIAL_KINDS.has(kindOf(o)) && kindOf(o) !== 'cafe')) out.push('social');
  return out;
}

/** "rests instead", "takes the tram instead", "turns down the extra shift" … (for the [mind] line). */
export function insteadVerb(o, k) {
  const id = String(o?.id || '');
  if (id.startsWith('shift:decline')) return 'turns down the extra shift';
  if (id.startsWith('shift:accept')) return 'takes the extra shift after all';
  if (id.startsWith('paybill:')) return 'pays the bill now';
  if (k === 'callInSick') return 'calls in sick instead';
  if (k === 'tram') return 'takes the tram instead';
  if (k === 'scooter') return 'takes the scooter instead';
  if (k === 'walk') return 'walks instead';
  if (k === 'rehab' || k === 'stretch') return 'does his exercises instead';
  if (REST_KINDS.has(k)) return 'rests instead';
  if (SOCIAL_KINDS.has(k)) return `${k === 'call' ? 'calls' : 'reaches out'} instead`;
  if (!OUTDOOR_KINDS.has(k)) return 'stays in instead';
  return `goes for ${o?.label ? clip(String(o.label).toLowerCase(), 40) : k} instead`;
}
