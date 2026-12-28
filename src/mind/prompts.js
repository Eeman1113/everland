// Prompt builders for the Mind. Everything the model reads is written from inside the resident's life:
// no meta framing reaches their thoughts, and every spoken line is checked again by util.speech().
import { DAY_NAMES, hhmm, yen, stamp, clamp, text } from './util.js';
import { feelingWord } from './memory.js';

// ------------------------------------------------------------------ shared cards
const TOWN = 'Everland, a small seaside town on an island: tram lines and a station, a shōtengai market street of little shops and eateries, '
  + 'a central square, Sakura Linear Park, the Kawa river, a shrine on the hill with a koi garden, beaches, and quarters of workshops, studios and bookshops';

export function systemSelf(id) {
  return `You are ${id.name}. You live an ordinary life in ${TOWN}. This is simply your life — your job, your neighbours, your money, your small hopes and worries. `
    + 'Think and speak only as yourself: a real person in a real town, where nothing seems unusual to you. '
    + 'Private thoughts: first person, concrete and specific (people, places, sensations, money, plans), honest, sometimes funny or tired, never generic. '
    + `Spoken lines: short natural everyday English in your own voice (${id.speaking || 'plain and warm'}); an occasional Japanese word is fine. `
    + 'Stay inside your everyday life (no talk of stories, games, AI or being watched). Reply with one JSON object only.';
}

const pct = (p) => `${Math.round(clamp(+p || 0, 0, 1) * 100)}%`;

export function selfCard(st, self, life = null) {
  const id = st.identity, j = self.job || {};
  const off = (j.daysOff || []).map((d) => DAY_NAMES[d]).join(' & ');
  // his real age (derived from the calendar; identity.age is the age he was when he arrived)
  const age = Number.isFinite(life?.age) ? life.age : id.age;
  const lines = [
    `## Me`,
    `${id.name}, ${age}${id.pronouns ? ` (${id.pronouns})` : ''}${id.origin ? `, from ${id.origin}` : ''}. ${j.title || 'Café staff'} at ${j.place || 'Kissa Komorebi'} on ${j.where || 'the shōtengai'} — shift ${hhmm(j.shift?.[0] ?? 7)}–${hhmm(j.shift?.[1] ?? 16)}, days off ${off || 'Sunday & Wednesday'}, ${yen(j.wagePerHour || 1100)}/h. I live in ${self.home || 'a small house in Kita Residential'}.`,
    `Personality: ${id.personality}`,
    `Background: ${id.background}`,
  ];
  if (id.likes?.length) lines.push(`Likes: ${id.likes.join(', ')}. Dislikes: ${(id.dislikes || []).join(', ') || '—'}.`);
  if (id.quirks?.length) lines.push(`Habits: ${id.quirks.join('; ')}.`);
  if (st.possessions?.length) lines.push(`Things I own: ${st.possessions.map((p) => `${String(p.name || p.id).replace(/^(his|her|their) /i, 'my ')}${Number.isFinite(+p.since) ? ` (since day ${Math.floor(+p.since / 24) + 1})` : ''}`).join(', ')}.`);
  if (st.beliefs?.length) lines.push(`What I believe about myself and my life:\n${st.beliefs.map((b) => `- ${b}`).join('\n')}`);
  const goals = (st.goals || []).filter((g) => g.status === 'active');
  if (goals.length) lines.push(`What I'm working towards:\n${goals.map((g) => `- ${g.text} (${Math.round(g.progress || 0)}%${g.next ? `; next: ${g.next}` : ''})`).join('\n')}`);
  if (life) {
    // memory v2: the core self, the years and months, lately, key facts (replaces the nightly rewritten story)
    if (life.self) lines.push(life.self);
    if (life.cards) lines.push(`## How things are\n${life.cards}`);
  } else if (st.story) lines.push(`## My story so far\n${st.story}`);
  return lines.join('\n');
}

export function needWords(n = {}) {
  const h = n.hunger ?? 0.3, e = n.energy ?? 0.7, s = n.social ?? 0.3, f = n.fun ?? 0.3;
  return [
    h < 0.3 ? 'not hungry' : h < 0.55 ? 'a little peckish' : h < 0.8 ? 'hungry' : 'starving',
    e > 0.7 ? 'rested' : e > 0.42 ? 'okay energy' : e > 0.2 ? 'tired' : 'exhausted',
    s < 0.3 ? 'socially content' : s < 0.6 ? 'would enjoy some company' : 'lonely, craving company',
    f < 0.3 ? 'content' : f < 0.6 ? 'a bit restless' : 'bored, want something nice to do',
  ].join(', ');
}

export function moneyWords(w) {
  return w >= 40000 ? 'comfortable' : w >= 20000 ? 'okay, but careful' : w >= 8000 ? 'tight — counting every yen' : w >= 2000 ? 'nearly broke' : 'broke';
}

export function situationCard(ctx) {
  const { clock: c, per, st, rels, todayMoney } = ctx, L = ctx.life;
  const when = c.date
    ? `${c.dayName} ${c.dom} ${c.monthName} ${c.year}, ${c.timeStr} (${c.season}${c.holiday ? `, ${c.holiday}` : ''}), ${c.daylight}, weather: ${c.weather}${Number.isFinite(c.tempC) ? `, ${Math.round(c.tempC)}°C` : ''}.`
    : `${c.dayName} ${c.timeStr} (day ${c.day}), ${c.daylight}, weather: ${c.weather}.`;
  const lines = [`## Right now`,
    `${when} ${ctx.workday ? 'A work day.' : 'My day off.'}`,
    `Where: ${per.where} — ${per.doing}.`,
    `Body: ${needWords(per.needs)}.`,
    `Money: ${yen(st.wallet)} (${moneyWords(st.wallet)}). Today: earned ${yen(todayMoney.earned)}, spent ${yen(todayMoney.spent)}. ${L?.rentText || `Rent ${yen(2000)} a night`}.`];
  if (per.nearby?.length) {
    lines.push('People around: ' + per.nearby.slice(0, 5).map((p) => {
      const r = rels[`n${p.id}`];
      return r ? `${p.name} (${p.occupation}, ${p.doing}) — ${r.how || 'I know them'}, ${feelingWord(r.feeling)}` : `someone I don't know (${String(p.occupation || 'local').toLowerCase()}, ${p.doing})`;
    }).join('; ') + '.');
  }
  if (per.sights?.length) lines.push(`I notice: ${per.sights.slice(0, 3).join('; ')}.`);
  if (L?.facts?.length) lines.push(`I know: ${L.facts.slice(0, 5).join(' ')}`);
  if (L?.cues?.length) lines.push(`I notice: ${L.cues.slice(0, 3).join('; ')}.`);
  return lines.join('\n');
}

/** Phrases to avoid repeating (psyche: overused phrases, banned openers, the days running together). */
function hintsLine(L) { return L?.hints?.length ? `\n${L.hints.join(' ')}` : ''; }

export function planCard(plan, hour) {
  if (!plan?.blocks?.length) return '## Today\'s plan\n(none — taking the day as it comes)';
  const rows = plan.blocks.map((b) => `${hhmm(b.from)}–${hhmm(b.to)} ${b.do} — ${b.intent || ''}${hour >= b.from && hour < b.to ? '  ← now' : b.to <= hour ? ' (past)' : ''}`);
  return `## Today's plan${plan.focus ? ` (what matters today: ${plan.focus})` : ''}\n${rows.join('\n')}`;
}

export function memoriesCard(mems, c) {
  if (!mems.length) return '';
  // memory v2 dates every memory ('today 07:40', 'Tue 18:05', '3 March 2026 (9 months ago)'); the old stream: Ddd HH:MM
  return '## What I remember\n' + mems.map((m) => `${m.when || stamp(m.t, c.day, c.dow)} · ${m.text}`).join('\n');
}

export function optionsCard(opts) {
  return opts.map((o) => `- ${o.id} — ${o.label}${o.minutes ? ` (${o.minutes} min away)` : ''}${o.cost ? ` ${yen(o.cost)}` : ''}`).join('\n');
}

/** The place catalogue for planning: what the resident knows exists in town (learned from what they've seen). */
export function catalogCard(places, extra = []) {
  const ids = Object.values(places).filter((p) => p.kind !== 'visit' && p.kind !== 'stay').slice(0, 30).map((p) => `${p.id}${p.cost ? ` (${yen(p.cost)})` : ''}`);
  const lines = [ids.join(', ')];
  if (extra.length) lines.push(`also on the shōtengai: ${extra.join(', ')}`);
  lines.push('generic: eat (any eatery, ¥600–1,400), cafe (¥450–650), shop (¥500–3,000), yatai (street-food stall, ~¥450), beach (fine weather), visit:<building> (look around one of the buildings listed below, free)');
  return lines.join('\n');
}

/** Real buildings to look around, each with what it really is (from the town's data; nothing made up). */
export function buildingsCard(list = []) {
  if (!list.length) return '';
  return list.map(({ b, minutes }) => `- visit:${b.name} — ${b.district || 'in town'}${minutes ? `, ${minutes} min away` : ''}: ${b.desc ? text(b.desc, 100) : `a ${b.language ? `${b.language} ` : ''}place I don't know much about`}${b.topics?.length ? ` (${b.topics.slice(0, 3).join(', ')})` : ''}`).join('\n');
}

// ------------------------------------------------------------------ identity (first boot)
const ORIGINS_INTL = ['Lisbon, Portugal', 'Pune, India', 'Cebu, the Philippines', 'Busan, South Korea', 'Porto Alegre, Brazil', 'Hội An, Vietnam', 'Montréal, Canada', 'Accra, Ghana', 'Leipzig, Germany', 'Valparaíso, Chile', 'Chiang Mai, Thailand', 'Cork, Ireland'];
const ORIGINS_JP = ['a fishing town in Kōchi', 'Sendai', 'a mountain village in Nagano', 'Osaka (Tennōji)', 'a suburb of Nagoya', 'Kanazawa', 'Hakodate', 'Fukuoka', 'a farming town in Niigata', 'Tokyo (Nerima)', 'Onomichi', 'Kagoshima'];
const TEMPERS = ['dry-humoured', 'earnest', 'shy but stubborn', 'chatty', 'restless', 'gentle', 'nosy in a kind way', 'anxious', 'easy-going', 'proud', 'dreamy', 'practical', 'competitive', 'tender-hearted', 'blunt', 'romantic', 'thrifty', 'forgetful'];
const CHAPTERS = ['left a stable job that made them miserable', 'came here after a breakup', 'is saving to open a small place of their own', 'moved to look after an ageing relative nearby', 'dropped out of art school', 'is quietly recovering from burnout', 'is new in town and knows almost no one', 'grew up in Everland, left, and came back', 'sends money home every month', 'is learning a craft in the evenings', 'has a long-distance partner', 'loves the sea and never wants to leave'];

export function identitySeed(rnd = Math.random) {
  const r = (a) => a[Math.floor(rnd() * a.length)];
  const intl = rnd() < 0.27;
  const g = rnd(); const gender = g < 0.47 ? 'female' : g < 0.94 ? 'male' : 'nonbinary';
  const age = [21, 23, 24, 26, 27, 29, 31, 33, 36, 39, 44, 48, 52, 58][Math.floor(rnd() * 14)];
  let t2 = r(TEMPERS), t1 = r(TEMPERS); while (t2 === t1) t2 = r(TEMPERS);
  return { gender, age, origin: intl ? r(ORIGINS_INTL) : r(ORIGINS_JP), temper: `${t1}, ${t2}`, chapter: r(CHAPTERS) };
}

export function identityMessages(self, seed) {
  return [
    { role: 'system', content: 'You create believable, specific, ordinary people for a quiet slice-of-life novel set in a seaside town. Reply with one JSON object only.' },
    { role: 'user', content: `Create the person who works as ${self.job?.title || 'café staff'} at ${self.job?.place || 'Kissa Komorebi'}, ${self.job?.placeKind || 'a small old-fashioned kissa (coffee house)'} on the shōtengai market street of ${TOWN}.
Facts: shift ${hhmm(self.job?.shift?.[0] ?? 7)}–${hhmm(self.job?.shift?.[1] ?? 16)}, two days off a week (${(self.job?.daysOff || [0, 3]).map((d) => DAY_NAMES[d]).join(' & ')}), ${yen(self.job?.wagePerHour || 1100)}/h; rent ${yen(2000)} a day for ${self.home || 'a small house in Kita Residential'}; savings about ${yen(30000)}; takes the tram. Most townspeople have Japanese names, some are from abroad.
Starting point (make it your own): ${seed.gender}, about ${seed.age}, from ${seed.origin}; temperament: ${seed.temper}; someone who ${seed.chapter}.
Avoid clichés and the most common names (no Hana, Yuki, Sakura, Aiko, Haruto). Give them texture: a small contradiction, a specific taste, a worry, a private joy.
JSON:
{"name":"Given Family (or the natural order for their culture)","gender":"female|male|nonbinary","age":0,"pronouns":"she/her","origin":"where they grew up",
"personality":"2 sentences","background":"3-4 sentences: life so far, how they ended up in Everland and in this job",
"likes":["4 specific things"],"dislikes":["3 specific things"],"quirks":["2 small habits"],
"speaking_style":"how they talk, e.g. 'short sentences, teasing, says \\'ne\\' a lot'",
"beliefs":["3 first-person beliefs about themselves or life"],
"goals":[{"text":"a concrete personal goal reachable in weeks or months","why":"…"},{"text":"another, different in kind","why":"…"}],
"people":[{"name":"someone who matters to them but lives elsewhere (family/old friend)","how":"relation","feeling":3,"notes":"…"}],
"wake_workday":"05:50","wake_dayoff":"08:00","bedtime":"23:00",
"first_thought":"what they think this morning, first person"}` },
  ];
}

// ------------------------------------------------------------------ daily plan
export function planMessages(ctx) {
  const { st, self, clock: c, workday, catalog, mems, wakeNote } = ctx;
  return [
    { role: 'system', content: systemSelf(st.identity) },
    { role: 'user', content: `${selfCard(st, self, ctx.life)}

${situationCard(ctx)}

${memoriesCard(mems, c)}

## Task: plan the rest of today
${wakeNote} ${workday ? `It's a work day: shift ${hhmm(self.job.shift[0])}–${hhmm(self.job.shift[1])} at ${self.job.place} (you're expected on time; a 30–45 min lunch break around noon, cheap food nearby). ` : 'It\'s my day off. '}I usually go to bed around ${hhmm(st.identity.bedtime ?? 23)}.
Places I know (ids):
${catalog}${ctx.life?.ids?.length ? `
Things I could also do today (ids): ${ctx.life.ids.join(', ')}` : ''}${ctx.buildings ? `
Buildings I could look around (what each one really is):
${ctx.buildings}` : ''}
Plan from now until bedtime in 5–10 blocks, like a real person would: errands, meals, rest, people, the things I love, my goals, my money. Not every hour needs to be filled with something new; staying home is fine. Use the ids above ("work", "eat:<place>", "visit:<building>", "home", "sleep"...). A visit names one building from the list and its intent is about what that building really is. End with "sleep".${hintsLine(ctx.life)}
JSON (types matter): {"thought": string (1-2 sentences, waking-up thoughts), "mood": string (one word), "focus": string (the one thing that matters today), "blocks": [{"from": "HH:MM" (24-hour clock), "to": "HH:MM" (24-hour clock), "do": string (an id from above), "intent": string (why, ≤ 10 words), "say": null or string (something I might mutter when starting it, English, ≤ 50 chars)}]}` },
  ];
}

// ------------------------------------------------------------------ re-decision
export function decideMessages(ctx) {
  const { st, self, clock: c, plan, mems, opts, reason } = ctx;
  return [
    { role: 'system', content: systemSelf(st.identity) },
    { role: 'user', content: `${selfCard(st, self, ctx.life)}

${situationCard(ctx)}

${planCard(plan, c.hour)}

${memoriesCard(mems, c)}

## Task: what next?
${reason}
What I could do now:
${optionsCard(opts)}
Choose as myself. Keep to the plan unless there's a real reason; mind my body and my money.${hintsLine(ctx.life)}
JSON (types matter): {"thought": string (1-2 private sentences), "choice": string (one id from the list, copied exactly, e.g. "home"), "hours": number (how long to stay, 0.25 to 4 — a duration like 1.5, NOT a clock time), "say": null or string (a short line I'd say out loud in English, ≤ 60 chars, only if natural)}` },
  ];
}

// ------------------------------------------------------------------ reflection (going to bed)
export function reflectMessages(ctx) {
  const { st, self, clock: c, today, money, people, recentJournals = [], overused = [], thinkOver = null } = ctx, L = ctx.life;
  const goals = (st.goals || []).filter((g) => g.status === 'active').map((g, i) => `g${i + 1}. ${g.text} (${Math.round(g.progress || 0)}%)`).join('\n') || '(none)';
  return [
    { role: 'system', content: systemSelf(st.identity) },
    { role: 'user', content: `${selfCard(st, self, L)}

## Today, ${c.date ? `${c.dayName} ${c.dom} ${c.monthName} ${c.year}` : `${c.dayName} (day ${c.day})`}
${today.map((m) => `${hhmm(m.t % 24)} · ${m.text}`).join('\n') || '(a quiet day, nothing much)'}
Money: ${yen(money.start)} this morning, earned ${yen(money.earned)}, spent ${yen(money.spent)}${L ? '' : `, rent ${yen(2000)} ${money.rentPaid ? 'paid at midnight' : 'tonight'}`} → about ${yen(money.end)}.
My goals:
${goals}
People I know:
${people || '(nobody in particular yet)'}

${recentJournals.length ? `What I wrote in bed the last few nights:\n${recentJournals.map((x) => `- ${x}`).join('\n')}\n` : ''}${thinkOver ? `\n## Something I keep turning over\n${thinkOver.prompt}\n` : ''}
## Task: lying in bed, thinking back over the day
Write a few honest journal lines, then update what I know about myself, my goals and the people in my life. Keep what's still true, change what today changed, be specific.
Write about what was particular to today (a person, a word someone said, a small change, a number) rather than repeating the last nights' entries; an ordinary day is fine, just say what made this one this one.${overused.length ? ` Words I've leaned on a lot lately (use them only if they really matter today): ${overused.join(', ')}.` : ''}${hintsLine(L)}
JSON (types matter): {"journal": string (3-5 sentences, first person), "day_summary": string (one line: the day in a nutshell), "insights": [{"text": string (a realisation about myself, someone, or my life), "importance": integer 1-10}],
"beliefs": [string] (≤ 6 short first-person beliefs; revise old ones),
"goals": [{"text": string, "status": "active" | "done" | "abandoned", "progress": integer 0-100, "next": string (next small step)}],
"people": [{"key": string (key from the list, or a new name), "name": string, "how": string (how I know them), "feeling": number -5 to 5, "notes": string (what I know/feel, ≤ 20 words)}],
"${L ? '' : 'story": string (my story so far, one paragraph ≤ 120 words, first person, updated with today),\n"'}tomorrow": string (one line about tomorrow)${thinkOver ? `,\n"think_over": ${thinkOver.schema} (about the thing I keep turning over)` : ''}}` },
  ];
}

// ------------------------------------------------------------------ catch-up (time I skipped over)
export function catchupMessages(ctx) {
  const { st, self, clock: c, gap, facts, coarse, optIds, forced } = ctx;
  return [
    { role: 'system', content: systemSelf(st.identity) },
    { role: 'user', content: `${selfCard(st, self, ctx.life)}

## Time that has passed
The last moment I remember clearly: ${gap.fromStamp}${gap.lastDoing ? ` (${gap.lastDoing})` : ''}. It's now ${c.dayName} ${c.timeStr} (day ${c.day}), ${c.weather}. About ${Math.round(gap.hours)} hours have gone by.
These things happened (keep consistent):
${facts.join('\n')}

## Task: remember what I did in between${coarse ? ' (it was a while — summarise broadly, a few highlights only)' : ''}
Plausible, ordinary, consistent with my job, days off, money and goals. Small moments are best.
${forced ? `Right now I'm ${forced}.` : `Where am I now? one of: ${optIds.join(', ')}`}
JSON (types matter): {"summary": string (2-4 sentences, first person), "moments": [{"when": string ("Mon 14:30"), "text": string (first person, one sentence), "importance": integer 1-10}], "extra_spent": integer (yen spent beyond the ordinary, 0 if none), "people": [{"name": string, "how": string, "feeling": number -5 to 5, "notes": string}], ${forced ? '' : '"where_now": string (one id from the list), '}"needs": {"hunger": number 0-1, "energy": number 0-1, "social": number 0-1, "fun": number 0-1}, "thought": string (what's on my mind right now)}` },
  ];
}

// ------------------------------------------------------------------ conversations
export function openerMessages(ctx) {
  const { st, self, clock: c, npc, rel, mems, why } = ctx;
  const who = rel ? `${npc.name} (${npc.occupation}) — ${rel.how || 'someone I know'}; ${feelingWord(rel.feeling)}. ${rel.notes || ''}${rel.last ? ` Last time we talked: ${rel.last}` : ''}`
    : `someone I haven't met (${String(npc.occupation || 'local').toLowerCase()}, ${npc.doing})`;
  return [
    { role: 'system', content: systemSelf(st.identity) },
    { role: 'user', content: `${selfCard(st, self, ctx.life)}

${situationCard(ctx)}

${memoriesCard(mems, c)}

## Task: say something
I'm about to talk to ${who}. ${why}
Say the first thing — natural small talk for the moment and place, or something I actually want to say to them. One or two short sentences.${hintsLine(ctx.life)}
JSON (types matter): {"thought": string (why I'm talking to them, private), "say": string (my line, ≤ 90 characters)}` },
  ];
}

export function followMessages(ctx) {
  const { st, self, npc, rel, transcript } = ctx;
  return [
    { role: 'system', content: systemSelf(st.identity) },
    { role: 'user', content: `${selfCard(st, self, ctx.life)}

${situationCard(ctx)}

## Talking with ${npc.name} (${npc.occupation})${rel ? ` — ${rel.how || 'someone I know'}, ${feelingWord(rel.feeling)}` : ' — we just met'}
${transcript.map((l) => `${l.me ? 'Me' : npc.name}: ${l.text}`).join('\n')}

## Task: reply
Reply naturally (one or two short sentences, ≤ 90 characters). Wrap up if it's a natural end.${hintsLine(ctx.life)}
JSON (types matter): {"thought": string (private), "say": string (my reply), "feeling_change": number -1 to 1, "learned": null or string (anything new I learned about ${npc.name})${ctx.plansSchema ? `, ${ctx.plansSchema} (only plans we really agreed on in this conversation; [] if none)` : ''}}` },
  ];
}

export function npcMessages(ctx) {
  const { npc, resident, rel, transcript, clock: c, place, last } = ctx;
  const knows = rel && ((rel.talks || 0) > 0 || rel.coworker);
  if (ctx.card) {
    // the person's own card (social: their life, what they remember of him, why they came over): no invented history
    return [
      { role: 'system', content: `You are ${npc.name}, ${String(npc.occupation || 'a resident').toLowerCase()} in ${TOWN}. You are an ordinary townsperson going about your day; nothing about your world seems unusual. Speak in short, natural everyday English (an occasional Japanese word is fine). Reply with one JSON object only.` },
      { role: 'user', content: `It's ${c.dayName} ${c.timeStr}, ${c.weather}. You're ${npc.doing || 'out and about'} — ${place}.
${ctx.card}
${ctx.opener ? `You go up to ${resident.name} (${resident.job})${ctx.intent ? ` — what you want: ${ctx.intent}${ctx.topic ? ` (${ctx.topic})` : ''}` : ''}. Say your first line, in one or two short English sentences (≤ 90 characters).` : `${transcript.map((l) => `${l.me ? resident.name : 'You'}: ${l.text}`).join('\n')}
Reply as yourself to what was just said, in one or two short English sentences (≤ 90 characters); don't greet again${last ? ', and let the conversation end naturally' : ''}.`}
JSON: {"say": string (your line)}` },
    ];
  }
  return [
    { role: 'system', content: `You are ${npc.name}, ${String(npc.occupation || 'a resident').toLowerCase()} in ${TOWN}. You live in ${npc.home || 'town'}. Personality: ${npc.personality || 'ordinary'}. `
      + 'You are an ordinary townsperson going about your day; nothing about your world seems unusual. Speak in short, natural everyday English (an occasional Japanese word is fine). Reply with one JSON object only.' },
    { role: 'user', content: `It's ${c.dayName} ${c.timeStr}, ${c.weather}. You're ${npc.doing || 'out and about'} — ${place}.
${knows ? `${resident.name} (${resident.job}) is someone you know${rel.coworker ? ' — you work together' : ''}${rel.npcMemo ? `. Last time: ${rel.npcMemo}` : ''}.` : `Someone you don't really know (${resident.job}) starts talking to you. If it fits, mention your name.`}
${transcript.map((l) => `${l.me ? resident.name : 'You'}: ${l.text}`).join('\n')}
Reply as yourself to what was just said, in one or two short English sentences (≤ 90 characters); don't greet again${last ? ', and let the conversation end naturally' : ''}.
JSON: {"say": string (your reply)}` },
  ];
}
