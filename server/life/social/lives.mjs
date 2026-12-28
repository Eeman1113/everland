// social/lives.mjs: other people's lives, run causally one game day at a time.
//
// Inner circle: light persistent minds — schedule, mood, health, money worry, household, life threads that move
// through stages for their own reasons (timers drawn once at stage entry, conditions on their own state, hazards with
// a cause), and how they feel. Middle ring: deterministic lives with caused changes (lease renewals, retirement at
// 65, contract ends, colds). Chance only modulates processes that already have a cause; every change is an event.

import { clamp, r2, dayOf, hourOf, tOfDay, inRange } from './util.mjs';

export const LIVES = {
  coldBase: 0.010,                 // colds per person-day at peak season (adults: 2–3 colds a year)
  seasonByMonth: [1, 1, 0.7, 0.45, 0.3, 0.25, 0.25, 0.25, 0.3, 0.45, 0.7, 1], // Jan..Dec
  customerFacing: 1.3,
  perContagiousCoworker: 0.03,
  household: 0.05,
  coldDays: [5, 9], contagiousDays: 3, stayHomeSeverity: 0.55, fluShareWinter: 0.25,
  leaseYears: 2, moveOnRenewal: 0.18, contractYears: 3, changeOnContract: 0.12, retireAge: 65,
  moodInertia: 0.85,               // daily: mood = inertia·mood + (1−inertia)·target
  cookBreak: [16, 17],             // Labour Standards Act art. 34: ≥ 60 min break on shifts over 8 h
};

const RESIDENTIAL = ['Kita Residential', 'Minami Residential', 'Library Lane', 'Writers Lane', 'Borrowed Books Quarter', 'Arcade Street', 'Makers Row'];
const MOOD_WORDS = [[0.45, 'cheerful'], [0.2, 'content'], [-0.05, 'steady'], [-0.25, 'tired'], [-0.45, 'worried'], [-1.1, 'low']];
export const moodWord = (v) => MOOD_WORDS.find(([k]) => v >= k)[1];

// ------------------------------------------------------------------ schedules
/** Inner-circle schedules at seeding: town.json shift hours are kept exactly; days off are fixed per person. */
export function seedSchedule(S, pid) {
  const p = S.reg.get(pid);
  if (['n6', 'n35', 'n67'].includes(pid)) {
    const days = S.rng.shuffle([1, 2, 3, 4], 'social', 'cooks', 'daysOff');
    const i = ['n6', 'n35', 'n67'].indexOf(pid);
    return { shift: p.shift || [10.5, 21], daysOff: [days[i]], break: LIVES.cookBreak, place: 'eat:Ramen Hoshi', note: 'town.json cook shift; one fixed day off a week' };
  }
  if (pid === 'p:mr. sato') return { shift: [9.5, 21.5], daysOff: [S.rng.pick([1, 2, 4], 'social', 'sato', 'dayOff')], break: [15, 16], place: 'eat:Ramen Hoshi', note: 'owner: prep from 09:30, closes the till after 21:00' };
  if (pid === 'p:keiko moriyama') return { shift: [9, 15], daysOff: [0, 2, 4, 6], break: null, place: null, offisland: true, note: 'part-time, Mon/Wed/Fri at a care home in Nagoya' };
  if (pid === 'p:kazuo tanaka') return { shift: [9, 18], daysOff: [0], break: [12, 13], place: "Kazuo's workshop", note: 'workshop hours' };
  if (pid === 'p:hana') return { shift: [9.5, 19], daysOff: [3], break: null, place: 'shop:Hana Florist', note: 'florist hours, closed Wednesdays' };
  if (p?.hours) return { shift: [p.hours.open, p.hours.close], daysOff: p.hours.closedDows || [], break: null, place: p.workplace?.placeId || p.workplace?.name || null };
  if (p?.shift) return { shift: p.shift.slice(), daysOff: weekendOff(p), break: null, place: p.workplace?.placeId || p.workplace?.name || null };
  return { shift: null, daysOff: [], break: null, place: null };
}
function weekendOff(p) { return ['factory', 'centre', 'commute'].includes(p.workKind) ? (p.npc % 2 === 0 ? [0, 6] : [0]) : []; }

/** Where a person is at time t, from their schedule and state (cheap; memoised per day by the caller). */
export function whereabouts(S, pid, t) {
  const p = S.reg.get(pid); if (!p) return { state: 'unknown' };
  if (p.kind === 'offisland' || p.away) return { state: 'away', offisland: true };
  const inner = S.st.inner[pid], day = dayOf(t), h = hourOf(t), dow = day % 7;
  const joint = S.jointFor?.(pid, t); if (joint) return { state: 'joint', ...joint };
  const absent = inner?.absent?.[day];
  const sick = (inner?.health || S.st.middle[pid]?.health);
  if (sick?.status === 'sick' && sick.homeUntil && t < sick.homeUntil) return { state: 'sick', place: 'home' };
  if (absent) return { state: 'absent', reason: absent.reason, place: absent.place || 'elsewhere' };
  const sch = inner?.schedule || S.scheduleOf(pid);
  if (h < 6.5 || h >= 23.5) return { state: 'sleep', place: 'home' };
  const shut = S.st.shopEvents?.[day];
  const closed = shut && sch?.place === shut.place && h >= shut.closesAt;
  if (sch?.shift && !closed && !sch.daysOff.includes(dow) && !(p.retired) && inRange(h, sch.shift[0], sch.shift[1])) {
    if (sch.break && inRange(h, sch.break[0], sch.break[1])) return { state: 'break', place: sch.place };
    return { state: 'work', place: sch.place };
  }
  return { state: h >= 21.5 ? 'home' : 'free', place: null };
}

/** Is the person working (not on break) at any point in [t0, t1]? */
export function worksDuring(S, pid, t0, t1) {
  for (let t = t0; t <= t1; t += 0.25) { const w = whereabouts(S, pid, t); if (w.state === 'work') return true; }
  return false;
}

// ------------------------------------------------------------------ life threads (stage machines)
const W = (pairs) => ({ weighted: pairs });
export const THREADS = {
  'omar-mother': {
    person: 'n35', subject: 'p:mrs. takahashi', title: "his mother's health", privacy: 6,
    seed: () => ({ stage: 'unwell', ago: 9 }),
    stages: {
      unwell: { dur: [5, 9], to: 'tests', valence: -0.2, worry: 0.2, fact: "Omar's mother has had a cough that won't clear" },
      tests: { dur: [3, 6], to: W([['pneumonia', 0.5], ['heart', 0.35], ['care', 0.15]]), valence: -0.35, worry: 0.3, absent: [0, 'took his mother to the hospital for tests'], fact: 'Omar took his mother to the hospital for tests' },
      pneumonia: { dur: [10, 18], to: 'recovering', valence: -0.4, worry: 0.45, absent: [0, 'with his mother in hospital'], help: 'cover', fact: "Omar's mother is in hospital with pneumonia" },
      recovering: { dur: [10, 20], to: 'stable', valence: -0.05, worry: 0.25, fact: "Omar's mother is home from hospital and getting better" },
      heart: { dur: [20, 40], to: 'managing', valence: -0.35, worry: 0.45, absent: [0, 'at the hospital with his mother'], fact: "Omar's mother has a heart condition; she's on new medicine" },
      managing: { dur: [25, 40], to: 'managing', valence: -0.1, worry: 0.35, absent: [0, "his mother's check-up"], fact: "Omar's mother is managing her heart condition with check-ups" },
      care: { dur: [15, 30], to: 'dayservice', valence: -0.45, worry: 0.65, help: 'cover', fact: "Omar's mother needs care during the day now; he's arranging it" },
      dayservice: { dur: [60, 90], to: 'dayservice', valence: -0.1, worry: 0.45, fact: "Omar's mother goes to a day-care service now" },
      stable: { terminal: true, valence: 0.1, worry: 0.05, fact: "Omar's mother is well again" },
    },
  },
  'lena-exam': {
    person: 'n6', title: "studying for the cook's licence exam (調理師試験)", privacy: 0,
    seed: () => ({ stage: 'studying', ago: 40, data: { study: 30 } }),
    stages: {
      studying: { cond: 'examDay', to: 'exam', valence: -0.05, worry: 0.1, help: 'quiz', fact: "Lena is studying for the cook's licence exam" },
      exam: { dur: [1, 1], to: 'waiting', valence: -0.1, absent: [0, "sitting the cook's licence exam"], fact: "Lena sat the cook's licence exam" },
      waiting: { dur: [25, 35], to: 'result', valence: 0, fact: "Lena is waiting for her exam results" },
      passed: { dur: [7, 10], to: 'licensed', valence: 0.5, fact: "Lena passed the cook's licence exam" },
      failed: { dur: [10, 14], to: 'studying', valence: -0.45, fact: "Lena didn't pass the cook's licence exam; she'll try again next year" },
      licensed: { terminal: true, valence: 0.25, fact: 'Lena is a licensed cook now' },
    },
  },
  'takumi-osaka': {
    person: 'n67', title: 'saving to move to Osaka', privacy: 10,
    seed: (S) => ({ stage: 'saving', ago: 200, data: { target: 900000, savings: Math.round(900000 * (0.55 + 0.2 * S.rng.u('social', 'takumi', 'savings')) / 1000) * 1000, tries: 0 } }),
    stages: {
      saving: { cond: 'savedEnough', to: 'looking', valence: 0.05, fact: 'Takumi is saving up to move to Osaka' },
      looking: { dur: [10, 30], to: 'interviewed', valence: 0.1, worry: 0.1, fact: 'Takumi is looking at cook jobs in Osaka' },
      interviewed: { dur: [3, 8], to: 'outcome', valence: 0, absent: [0, 'an interview in Osaka'], fact: 'Takumi went to Osaka for an interview' },
      offer: { dur: [3, 7], to: 'decide', valence: 0.3, fact: 'Takumi got a job offer in Osaka' },
      notice: { dur: [28, 35], to: 'left', valence: 0.2, fact: 'Takumi gave notice at Ramen Hoshi; he is moving to Osaka' },
      left: { terminal: true, valence: 0.2, leaves: true, fact: 'Takumi moved to Osaka' },
      staying: { dur: [120, 200], to: 'saving', valence: 0, fact: 'Takumi decided to stay in town for now' },
    },
  },
  'keiko-mother': {
    person: 'p:keiko moriyama', subject: 'p:setsuko moriyama', title: "their mother's health", privacy: 0,
    seed: () => ({ stage: 'frail', ago: 120 }),
    stages: {
      frail: { cond: 'fall', to: 'hospital', valence: -0.1, worry: 0.3, fact: 'their mother is frail but at home with Keiko' },
      hospital: { dur: [6, 14], to: 'rehab', valence: -0.55, worry: 0.6, urgent: true, absent: [0, 'at the hospital with their mother'], fact: 'their mother fell and is in hospital in Nagoya' },
      rehab: { dur: [14, 35], to: W([['frail', 0.6], ['carehome', 0.4]]), valence: -0.3, worry: 0.5, fact: 'their mother is in rehabilitation after her fall' },
      carehome: { dur: [60, 120], to: 'carehome', valence: -0.1, worry: 0.35, fact: 'their mother moved into a care home in Nagoya' },
    },
  },
  'sato-shop': {
    person: 'p:mr. sato', title: "Ramen Hoshi's finances", privacy: 4,
    seed: () => ({ stage: 'steady', ago: 30 }),
    stages: {
      steady: { cond: 'reviewDay', to: 'reviewing', valence: 0.05, worry: 0.15, fact: 'Mr. Sato says the shop is doing all right' },
      reviewing: { dur: [5, 10], to: 'review', valence: -0.05, worry: 0.3, fact: 'Mr. Sato is going over the shop’s costs' },
      worried: { dur: [20, 40], to: W([['prices', 0.5], ['hours', 0.2], ['steady', 0.3]]), valence: -0.25, worry: 0.55, fact: 'Mr. Sato is worried about rising costs at the shop' },
      prices: { dur: [7, 7], to: 'steady', valence: -0.05, worry: 0.3, proposal: { place: 'Ramen Hoshi', bowlDelta: 50 }, fact: 'Mr. Sato wants to raise the bowl price by ¥50' },
      hours: { dur: [30, 45], to: 'steady', valence: -0.15, worry: 0.4, proposal: { place: 'Ramen Hoshi', closeEarlier: 0.5 }, fact: 'Mr. Sato is thinking of closing half an hour earlier' },
    },
  },
  'kazuo-workshop': {
    person: 'p:kazuo tanaka', title: 'the workshop', privacy: 3,
    seed: () => ({ stage: 'repairs', ago: 20 }),
    stages: {
      repairs: { dur: [25, 45], to: W([['slow', 0.5], ['repairs', 0.5]]), valence: 0, worry: 0.2, fact: 'Kazuo is busy with repairs at the workshop' },
      slow: { dur: [15, 30], to: 'repairs', valence: -0.15, worry: 0.4, fact: 'Kazuo says 50cc parts are getting hard to find since they stopped making them' },
    },
  },
  'hana-shop': {
    person: 'p:hana', title: 'the flower seasons', privacy: 0,
    seed: () => ({ stage: 'steady', ago: 10 }),
    stages: {
      steady: { cond: 'season', to: 'season', valence: 0.1, fact: 'Hana says the shop is steady' },
      newyear: { cond: 'season', to: 'season', valence: 0.05, worry: 0.15, fact: 'Hana is busy with New Year arrangements' },
      spring: { cond: 'season', to: 'season', valence: 0.25, fact: 'Hana is busy with graduation and spring flowers' },
      mothersday: { cond: 'season', to: 'season', valence: 0.15, worry: 0.15, fact: "Hana is swamped with Mother's Day carnations" },
      obon: { cond: 'season', to: 'season', valence: 0.05, fact: 'Hana is busy with Obon flowers for the graves' },
      higan: { cond: 'season', to: 'season', valence: 0.05, fact: 'Hana is busy with higan flowers' },
    },
  },
};

function hanaSeason(d) {
  const md = d.month * 100 + d.dom;
  if (md >= 1220 || md <= 103) return 'newyear';
  if (md >= 301 && md <= 410) return 'spring';
  if (d.month === 5 && d.dom <= 14) return 'mothersday';
  if (md >= 808 && md <= 816) return 'obon';
  if (md >= 917 && md <= 926) return 'higan';
  return 'steady';
}
function nthSunday(cal, year, month, n) {
  for (let dom = 1; dom <= 28; dom++) {
    const g = cal.gameDayOf(`${year}-${String(month).padStart(2, '0')}-${String(dom).padStart(2, '0')}`);
    if (g % 7 === 0 && --n === 0) return g;
  }
  return null;
}
export function lenaExamDay(S, fromDay) {
  const d = S.cal.day(fromDay);
  for (const y of [d.year, d.year + 1, d.year + 2]) { const g = nthSunday(S.cal, y, 2, 2); if (g && g > fromDay) return g; }
  return fromDay + 365;
}

function enterStage(S, th, stage, t, causes) {
  const def = THREADS[th.id], sd = def.stages[stage];
  th.stage = stage; th.since = r2(t);
  const day = dayOf(t);
  th.next = sd.terminal ? null : sd.dur ? { day: day + S.rng.int(sd.dur[0], sd.dur[1], 'social', 'thread', th.id, stage, day) } : { cond: sd.cond };
  if (sd.absent) {
    const ab = day + sd.absent[0], inner = S.st.inner[def.person];
    if (inner) inner.absent[ab] = { reason: sd.absent[1], thread: th.id };
  }
  const ev = S.emit({
    type: 'lifeThread', t, actors: [def.person, def.subject].filter(Boolean), causes,
    effects: { person: def.person, thread: th.id, stage, title: def.title, proposal: sd.proposal, newsworthy: true }, perceived: false,
    text: sd.fact, line: `[people] ${S.reg.displayName(def.person)}: ${def.title} — ${stage}`,
  });
  th.history.push({ t: r2(t), stage, ev });
  if (th.history.length > 16) th.history.splice(0, th.history.length - 16);
  th.ev = ev;
  const inner = S.st.inner[def.person];
  if (inner) inner.salience = (inner.salience || 0) + 1 + (sd.urgent ? 2 : 0);
  if (sd.leaves) S.personLeaves(def.person, t, ev);
  S.onThreadStage?.(def.person, th, sd, ev, t);
  return ev;
}

export function seedThreads(S, pid, t0) {
  const out = [];
  for (const [id, def] of Object.entries(THREADS)) {
    if (def.person !== pid) continue;
    const s = def.seed(S);
    const th = { id, title: def.title, stage: null, since: null, next: null, data: s.data || {}, history: [], privacy: def.privacy, told: null };
    const since = t0 - (s.ago || 0) * 24;
    th.stage = s.stage; th.since = r2(since);
    const sd = def.stages[s.stage];
    th.next = sd.dur ? { day: dayOf(t0) + S.rng.int(1, sd.dur[1], 'social', 'thread', id, 'seed') } : { cond: sd.cond };
    if (id === 'lena-exam') th.data.examDay = lenaExamDay(S, dayOf(t0));
    th.history.push({ t: r2(since), stage: s.stage, ev: null, seeded: true });
    out.push(th);
  }
  return out;
}

/** One day of a thread: timers, conditions and hazards, each with its cause. */
function stepThread(S, th, day) {
  const def = THREADS[th.id], sd = def.stages[th.stage];
  if (!sd || !th.next) return;
  const t = S.now();
  const person = def.person, inner = S.st.inner[person];
  const prevEv = th.ev || null;
  const causes = prevEv ? [prevEv] : [{ cond: 'threadSeeded', thread: th.id }];
  // data processes
  if (th.id === 'takumi-osaka' && inner && th.stage === 'saving') {
    const w = whereabouts(S, person, tOfDay(day, 13));
    if (w.state === 'work' || w.state === 'break') th.data.savings += 3000;               // ~26 % of a ¥11.5k cook's day
    if (inner.health?.status === 'sick') th.data.savings -= 1500;                           // pharmacy, a lost day
  }
  if (th.id === 'lena-exam' && inner && th.stage === 'studying') {
    const off = whereabouts(S, person, tOfDay(day, 13)).state === 'free';
    th.data.study = r2((th.data.study || 0) + (inner.health?.status === 'sick' ? 0 : off ? 3 : 1) * (0.6 + 0.8 * S.reg.get(person).personality.C));
  }
  let to = null; const why = [];
  if (th.next.day != null && day >= th.next.day) { to = sd.to; why.push({ cond: 'stageDuration', stage: th.stage, days: day - dayOf(th.since) }); }
  else if (th.next.cond) {
    const c = th.next.cond, d = S.cal.day(day);
    if (c === 'examDay' && day >= th.data.examDay) { to = sd.to; why.push({ cond: 'examDate', day: th.data.examDay }); }
    if (c === 'savedEnough' && th.data.savings >= th.data.target) { to = sd.to; why.push({ cond: 'savings', value: th.data.savings, target: th.data.target }); }
    if (c === 'reviewDay' && (d.month === 4 || d.month === 10) && d.dom === 1) { to = sd.to; why.push({ cond: 'halfYearReview', month: d.month }); }
    if (c === 'season') { const s = hanaSeason(d); if (s !== th.stage) { to = s; why.push({ cond: 'calendar', date: d.date }); } }
    if (c === 'fall') {
      const winter = [12, 1, 2].includes(d.month) ? 2 : 1, age = S.reg.ageAt(def.subject, d) || 89;
      const p = 0.0018 * winter * (1 + Math.max(0, age - 85) * 0.1);
      if (S.rng.draw(p, 'social', 'hazard', 'fall', def.subject, day)) { to = sd.to; why.push({ cond: 'frailty', age, winter: winter > 1 }); }
    }
  }
  if (!to) return;
  // resolve outcome stages
  if (to === 'result') {
    const C = S.reg.get(person).personality.C, p = clamp(0.3 + (th.data.study / 150) * 0.5 + (C - 0.5) * 0.3, 0.1, 0.92);
    to = S.rng.draw(p, 'social', 'exam', th.id, day) ? 'passed' : 'failed'; why.push({ cond: 'studyHours', value: th.data.study, p: r2(p) });
    if (to === 'failed') th.data.examDay = lenaExamDay(S, day + 30);
  }
  if (to === 'outcome') {
    th.data.tries = (th.data.tries || 0) + 1;
    const ok = S.rng.draw(0.6, 'social', 'offer', th.id, day);
    to = ok ? 'offer' : th.data.tries >= 3 ? 'staying' : 'looking'; why.push({ cond: 'interview', tries: th.data.tries, offer: ok });
  }
  if (to === 'decide') {
    const ct = S.st.ties[person]?.closeness || 0;
    const anchors = ['n6', 'n35'].reduce((a, q) => a + (S.nn(person, q)?.c || 0), 0);
    const p = clamp(0.82 - 0.015 * ct - 0.008 * anchors, 0.2, 0.9);
    to = S.rng.draw(p, 'social', 'decide', th.id, day) ? 'notice' : 'staying';
    why.push({ cond: 'ties', takeshi: r2(ct), coworkers: r2(anchors), pGo: r2(p) });
  }
  if (to === 'review') {
    const eco = S.economy?.();
    const falling = eco && Number.isFinite(eco.revenueTrend) ? eco.revenueTrend < -0.03 : null;
    to = falling === null ? S.rng.weighted([['worried', 0.4], ['steady', 0.6]], 'social', 'review', day) : falling ? 'worried' : 'steady';
    why.push(falling === null ? { cond: 'costIndex', note: 'no economy data; ingredient and power costs keep rising (2024–26)' } : { cond: 'revenueTrend', value: eco.revenueTrend });
  }
  if (to && typeof to === 'object' && to.weighted) to = S.rng.weighted(to.weighted, 'social', 'branch', th.id, th.stage, day);
  if (th.id === 'takumi-osaka' && to === 'saving') th.data.target += 100000;
  enterStage(S, th, to, t, [...causes, ...why]);
}

// ------------------------------------------------------------------ mood, worry
function moodTarget(S, pid) {
  const inner = S.st.inner[pid], p = S.reg.get(pid);
  let v = (0.5 - p.personality.N) * 0.4;
  let worry = 0.05;
  for (const th of inner.threads) { const sd = THREADS[th.id].stages[th.stage]; v += sd?.valence || 0; worry = Math.max(worry, sd?.worry || 0); }
  if (inner.health.status === 'sick') v -= 0.3;
  const tie = S.st.ties[pid];
  if (tie?.recentHurt && tie.recentHurt.t > (inner.lastDay - 3) * 24) v -= 0.1;
  return { v: clamp(v, -1, 1), worry: clamp(worry, 0, 1) };
}

// ------------------------------------------------------------------ illness
function seasonFactor(S, day) { return LIVES.seasonByMonth[S.cal.day(day).month - 1]; }

function stepIllness(S, pid, day, health, opts = {}) {
  const t = S.now();
  if (health.status === 'sick') {
    if (t >= health.until) {
      const ev = S.emit({ type: 'recovered', t, actors: [pid], causes: [health.ev].filter(Boolean), effects: { person: pid, illness: health.illness }, perceived: false, text: `${S.reg.displayName(pid)} got over the ${health.illness}` });
      for (const k of Object.keys(health)) delete health[k];
      Object.assign(health, { status: 'well', since: r2(t), ev });
    }
    return;
  }
  const p = S.reg.get(pid); if (!p || p.kind === 'offisland' || p.away) return;
  const sf = seasonFactor(S, day);
  let rate = LIVES.coldBase * sf * (opts.customerFacing ? LIVES.customerFacing : 1);
  const from = [];
  for (const q of opts.contacts || []) {
    const h = S.healthOf(q);
    if (h?.status === 'sick' && h.contagiousUntil > tOfDay(day, 0)) { rate += LIVES.perContagiousCoworker; from.push(q); }
  }
  if (opts.takeshiContagious) { rate += LIVES.perContagiousCoworker; from.push('takeshi'); }
  const age = S.reg.ageAt(pid, S.cal.day(day)) || 40;
  if (age >= 65) rate *= 1.2;
  if ((S.st.inner[pid]?.money?.worry || 0) > 0.5) rate *= 1.15;
  if (!S.rng.draw(rate, 'social', 'illness', 'cold', 'exposure', pid, day)) return;
  const winter = sf >= 1;
  const flu = winter && S.rng.draw(LIVES.fluShareWinter, 'social', 'illness', 'flu', pid, day);
  const severity = r2(clamp(S.rng.normal(flu ? 0.7 : 0.4, 0.15, 'social', 'illness', 'sev', pid, day), 0.1, 0.95));
  const days = flu ? S.rng.int(6, 10, 'social', 'illness', 'dur', pid, day) : S.rng.int(LIVES.coldDays[0], LIVES.coldDays[1], 'social', 'illness', 'dur', pid, day);
  const homeDays = severity > LIVES.stayHomeSeverity ? (flu ? 4 : S.rng.int(1, 2, 'social', 'illness', 'home', pid, day)) : 0;
  const illness = flu ? 'flu' : 'cold';
  const causes = [{ cond: 'season', value: sf }, ...(from.length ? [{ cond: 'exposure', from }] : []), ...from.map((q) => S.healthOf(q)?.ev).filter((x) => typeof x === 'string')];
  const ev = S.emit({
    type: 'sick', t, actors: [pid], causes, perceived: 'partial',
    effects: { person: pid, illness, severity, contagiousUntil: r2(t + LIVES.contagiousDays * 24), staysHome: homeDays > 0, until: r2(t + days * 24), newsworthy: S.st.inner[pid] ? true : undefined },
    text: `${S.reg.displayName(pid)} came down with ${illness === 'flu' ? 'the flu' : 'a cold'}`, line: S.st.inner[pid] ? `[people] ${S.reg.displayName(pid)} has ${illness === 'flu' ? 'the flu' : 'a cold'}${homeDays ? ' and stays home' : ''}` : undefined,
  });
  Object.assign(health, { status: 'sick', illness, since: r2(t), until: r2(t + days * 24), contagiousUntil: r2(t + LIVES.contagiousDays * 24), homeUntil: homeDays ? r2(tOfDay(day + homeDays, 0)) : null, severity, ev });
  if (S.st.inner[pid]) S.st.inner[pid].salience = (S.st.inner[pid].salience || 0) + 1;
  S.onSick?.(pid, health, ev, t);
}

// ------------------------------------------------------------------ the daily step
export function seedInner(S, pid, t0) {
  return {
    id: pid, schedule: seedSchedule(S, pid), mood: { v: 0, word: 'steady' }, money: { worry: 0.1 },
    health: { status: 'well', illness: null, since: r2(t0), until: null, contagiousUntil: null, homeUntil: null, severity: 0, ev: null },
    threads: seedThreads(S, pid, t0), absent: {}, diary: [], salience: 0, lastDay: dayOf(t0), memory: { episodes: [], summary: null },
  };
}

export function seedMiddle(S, pid) {
  return {
    leaseStart: 1 + S.rng.int(0, 729, 'social', 'lease', pid),
    contractStart: 1 + S.rng.int(0, LIVES.contractYears * 365 - 1, 'social', 'contract', pid),
    health: { status: 'well' },
    changes: [],
  };
}

export function dailyLives(S, day) {
  const coworkersOf = (pid) => {
    const sch = S.st.inner[pid]?.schedule; if (!sch?.place) return [];
    return Object.keys(S.st.inner).filter((q) => q !== pid && S.st.inner[q].schedule?.place === sch.place);
  };
  const takeshiContagious = S.st.takeshi?.contagiousUntil > tOfDay(day, 0) && S.takeshiWorked?.(day);
  for (const pid of Object.keys(S.st.inner)) {
    const inner = S.st.inner[pid];
    inner.salience = 0;
    for (const k of Object.keys(inner.absent)) if (+k < day - 2) delete inner.absent[k];
    const p = S.reg.get(pid); if (!p || p.away || p.kind === 'offisland' && pid !== 'p:keiko moriyama') { inner.lastDay = day; continue; }
    const works = ['work', 'break'].includes(whereabouts(S, pid, tOfDay(day, 13)).state);
    stepIllness(S, pid, day, inner.health, { customerFacing: works && /Ramen|Florist|yatai/.test(String(inner.schedule.place)), contacts: works ? coworkersOf(pid) : [], takeshiContagious: works && inner.schedule.place === 'eat:Ramen Hoshi' && takeshiContagious });
    for (const th of inner.threads) stepThread(S, th, day);
    const tg = moodTarget(S, pid);
    inner.mood.v = r2(LIVES.moodInertia * inner.mood.v + (1 - LIVES.moodInertia) * tg.v);
    inner.mood.word = moodWord(inner.mood.v);
    inner.money.worry = r2(0.8 * inner.money.worry + 0.2 * tg.worry);
    inner.lastDay = day;
  }
  // middle ring: colds and caused life changes
  const d = S.cal.day(day);
  for (const pid of Object.keys(S.st.middle)) {
    const m = S.st.middle[pid], p = S.reg.get(pid); if (!p || p.away) continue;
    stepIllness(S, pid, day, m.health, { customerFacing: /shop|food|station/.test(p.workKind || '') });
    if (p.home?.district && !p.home?.offisland && p.kind === 'townsperson' && (day - m.leaseStart) > 0 && (day - m.leaseStart) % (LIVES.leaseYears * 365) === 0) {
      if (S.rng.draw(LIVES.moveOnRenewal, 'social', 'move', pid, day)) {
        const to = S.rng.pick(RESIDENTIAL.filter((x) => x !== p.home.district), 'social', 'move', 'to', pid, day);
        const ev = S.emit({ type: 'lifeChange', t: S.now(), actors: [pid], causes: [{ cond: 'leaseRenewal', years: LIVES.leaseYears }], effects: { person: pid, change: 'moved', from: p.home.district, to, newsworthy: true }, perceived: false, text: `${S.reg.displayName(pid)} moved from ${p.home.district} to ${to} when the lease came up` });
        S.reg.patch(pid, { home: { district: to, x: null, z: null, movedFrom: p.home } }); m.changes.push({ t: S.now(), change: 'moved', ev });
      }
    }
    const age = S.reg.ageAt(pid, d);
    if (age === LIVES.retireAge && !p.retired && ['factory', 'commute', 'station', 'centre', 'garden'].includes(p.workKind) && p.born && d.month === p.born.m && d.dom === p.born.d) {
      const ev = S.emit({ type: 'lifeChange', t: S.now(), actors: [pid], causes: [{ cond: 'age', value: age }], effects: { person: pid, change: 'retired', from: p.occupation, newsworthy: true }, perceived: false, text: `${S.reg.displayName(pid)} retired at ${age}` });
      S.reg.patch(pid, { retired: true, occupation: 'Retiree', formerOccupation: p.occupation }); m.changes.push({ t: S.now(), change: 'retired', ev });
    }
    if (p.workKind === 'factory' && !p.retired && (day - m.contractStart) > 0 && (day - m.contractStart) % (LIVES.contractYears * 365) === 0 && S.rng.draw(LIVES.changeOnContract, 'social', 'job', pid, day)) {
      const sites = S.factorySites().filter((x) => x !== p.workplace?.name);
      const to = S.rng.pick(sites, 'social', 'job', 'to', pid, day);
      if (to) {
        const ev = S.emit({ type: 'lifeChange', t: S.now(), actors: [pid], causes: [{ cond: 'contractEnd', years: LIVES.contractYears }], effects: { person: pid, change: 'jobChange', from: p.workplace?.name, to, newsworthy: true }, perceived: false, text: `${S.reg.displayName(pid)} took a new job at ${to} when the contract ended` });
        S.reg.patch(pid, { workplace: { ...(p.workplace || {}), name: to, x: null, z: null } }); m.changes.push({ t: S.now(), change: 'jobChange', ev });
      }
    }
    if (m.changes.length > 6) m.changes.splice(0, m.changes.length - 6);
  }
}
