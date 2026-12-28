// The grounding gate (PERSISTENT_LIFE_PLAN §9.4): nothing invented.
// Every LLM output (reflection JSON, catch-up summary, chapter, speech) is parsed into claims, and each claim is checked
// against the world: the people registry, the places, the money ledger, what actually happened, goal progress computed
// from world facts, and dates. Unknown → rewritten as uncertainty ("I think …"); wrong amounts → the ledger's value;
// misnamed people → the person he knows; contradictions (finishing the same book again) → dropped. The gate never
// creates people or places: it returns `proposeNewPerson` records for the social module's create().
//
//   const gate = createGrounding(sources, { name })
//   gate.check(input, ctx) → { ok, accepted[], rewritten, rejected[], proposals[], changes }
//
// sources (all optional; each missing source makes its claims "unverified", never rejected):
//   people()                → [{ name, aliases?: [], known?: bool }]   (known = someone he actually knows)
//   places()                → [{ name, aliases?: [] }]
//   ledger(fromT, toT)      → { earned, spent, rent?, net? } | null
//   happened({ person, fromT, toT }) → true | false | null           (an interaction with that person in the window)
//   finished(title)         → { t, day, id? } | null                  (a completion he already remembers)
//   purchases(fromT, toT)   → [{ item, amount?, t }] | null
//   owned()                 → [{ item, sinceT? }]
//   goalProgress(text)      → number 0..100 | null                    (computed from world facts)
//   met(name, sinceT?) → bool (he has talked with them, since sinceT),  age(t) → number | null,  livedSince() → game day he arrived (1)
//   dayOf(t) → { day, ymd }, todayRange(t) → [fromT, toT], weekRange(t), monthRange(t)
import { norm, nameSim, sentences, yenFmt } from './text.mjs';
import { duration } from './dates.mjs';

const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const DAYS = 'Monday Tuesday Wednesday Thursday Friday Saturday Sunday Mon Tue Wed Thu Fri Sat Sun'.split(' ');
const NOT_PEOPLE = new Set([...MONTHS, ...DAYS, 'I', 'Everland', 'Nagoya', 'Japan', 'Japanese', 'English', 'Murakami', 'Haruki', 'Norwegian', 'Wood', 'Tokyo', 'Osaka',
  'God', 'Kami', 'Kita', 'Residential', 'Market', 'District', 'Sakura', 'Linear', 'Park', 'Tram', 'Kawa', 'River', 'Shrine', 'Beach', 'Square', 'Station', 'Ekimae',
  'Shotengai', 'Shōtengai', 'Today', 'Tomorrow', 'Tonight', 'Yesterday', 'Lying', 'After', 'Before', 'Still', 'Maybe', 'Then', 'The', 'This', 'That', 'My', 'Our', 'It',
  'A', 'An', 'And', 'But', 'So', 'Yo', 'Ne', 'Oh', 'Hey', 'Yeah', 'Thanks', 'Sure', 'Okay', 'OK', 'Morning', 'Evening', 'Night', 'Good', 'New', 'Year', 'Obon', 'Golden',
  'Week', 'Christmas', 'Hanami', 'Rain', 'Sunday', 'Every', 'Each', 'When', 'While', 'Once', 'If', 'Even', 'Just', 'Now', 'Here', 'There', 'Not', 'No', 'Yes', 'What',
  'Who', 'How', 'Why', 'Where', 'Mr', 'Mrs', 'Ms', 'Dr', 'Jazz', 'Vinyl', 'Ramen', 'Hoshi', 'Izakaya', 'Tsuki', 'Kissa', 'Komorebi', 'Pan', 'Mugi', 'Sakana', 'Umi',
  'Kanji', 'Miso', 'Yuzu', 'Takoyaki', 'Yen', 'Tea', 'Coffee', 'Sato-san']);
const TITLE = /^(Mr|Mrs|Ms|Dr)\.?$/;
const PERSON_CTX = /\b(with|told|asked|from|thanked|helped|met|saw|called|texted|visited|and|for|to)\s+$/i;
const SPEECH_AFTER = /^(?:\s+(?:said|says|sent|passed|gave|told|asked|smiled|laughed|nodded|handed|brought|called|texted|waved|replied|grinned)\b)/;
const CULTURE = /\b(record|album|vinyl|jazz|song|track|tune|melody|hum\w*|novel|book|author|writer|trumpet|sax\w*|piano|playing on|listen\w* to)\b/i;
const PERSON_AFTER = /^(?:['’]s\b|\s+(?:said|says|sent|passed|gave|told|asked|came|smiled|laughed|nodded|shivered|handed|brought|called|texted|wanted|was|is|has|had|seemed|looked)\b)/;

export function createGrounding(sources = {}, { name = 'Takeshi Moriyama' } = {}) {
  const S = sources;
  const self = norm(name), selfGiven = self.split(' ')[0];

  // ------------------------------------------------------------ registry views (recomputed per check: cheap)
  function registry() {
    const list = (safe(() => S.people?.()) || []).filter((p) => p?.name);
    const byFull = new Map(), byGiven = new Map(), byFamily = new Map(), alias = new Map();
    for (const p of list) {
      const n = norm(p.name); byFull.set(n, p);
      const parts = n.split(/\s+/);
      if (parts[0]) (byGiven.get(parts[0]) || byGiven.set(parts[0], []).get(parts[0])).push(p);
      if (parts.length > 1) (byFamily.get(parts.at(-1)) || byFamily.set(parts.at(-1), []).get(parts.at(-1))).push(p);
      for (const a of p.aliases || []) alias.set(norm(a), p);
    }
    return { list, byFull, byGiven, byFamily, alias };
  }
  function placeSet() {
    const s = new Set();
    for (const p of safe(() => S.places?.()) || []) { if (p?.name) s.add(norm(p.name)); for (const a of p?.aliases || []) s.add(norm(a)); }
    return s;
  }

  /** Resolve a mentioned name → { status: 'ok'|'misnamed'|'stranger'|'unknown', person?, fix? } */
  function resolvePerson(raw, reg, ctx) {
    const n = norm(raw).replace(/^(mr|mrs|ms|dr)\.?\s+/, '').replace(/-(san|chan|kun|sama|sensei)$/, '').replace(/['’]s$/, '');
    const titled = /^(mr|mrs|ms|dr)\.?\s/i.test(raw);
    if (!n || n === self || n === selfGiven) return { status: 'self' };
    const parts = n.split(/\s+/);
    const known = (p) => p.known !== false;
    const present = new Set((ctx.present || []).map(norm));
    const salience = (p) => (p.talks || 0) + (present.has(norm(p.name)) ? 1000 : 0) + (p.known ? 50 : 0);
    if (reg.alias.has(n)) return { status: 'ok', person: reg.alias.get(n) };
    if (parts.length >= 2) {
      const exact = reg.byFull.get(n);
      // someone he knows, someone here, or someone he met this past month (a stranger he met long ago, sharing a
      // given name with a person he sees every day, is a mix-up: "Omar Hayashi" for Omar Takahashi)
      if (exact && (known(exact) || present.has(n) || safe(() => S.met?.(exact.name, (ctx.t ?? 0) - 24 * 30)))) return { status: 'ok', person: exact };
      // a full name: a typo or a mix-up with someone he knows (same given name, or a close spelling)
      const g = parts[0];
      const sameGiven = (reg.byGiven.get(g) || []).filter((p) => p.known && norm(p.name) !== n).sort((a, b) => salience(b) - salience(a));
      if (sameGiven.length) return { status: 'misnamed', person: sameGiven[0], fix: sameGiven[0].name };
      let best = null, bs = 0;
      for (const p of reg.list) { if (!p.known) continue; const s = nameSim(n, p.name); if (s > bs) { bs = s; best = p; } }
      if (best && bs >= 0.8) return { status: 'misnamed', person: best, fix: best.name };
      if (exact) return { status: 'stranger', person: exact };        // a real townsperson he hasn't met: not invented
      return { status: 'unknown' };
    }
    // a single name: a given name (Omar), or a family name with a title (Mrs. Sato)
    const cands = titled ? (reg.byFamily.get(n) || []) : [...(reg.byGiven.get(n) || []), ...(reg.byFamily.get(n) || [])];
    if (cands.length) {
      const k = cands.filter(known).sort((a, b) => salience(b) - salience(a));
      return { status: 'ok', person: k[0] || cands[0], ambiguous: cands.length > 1 };
    }
    return { status: 'unknown' };
  }

  /** Candidate person mentions in a text: capitalised words in person-like positions. */
  function mentions(text, reg) {
    const out = [];
    const rx = /\b((?:Mr|Mrs|Ms|Dr)\.?\s+)?([A-Z][a-zōū]+(?:-[a-z]+)?)(?:\s+([A-Z][a-zōū]+))?\b/g;
    let m;
    while ((m = rx.exec(text))) {
      const [all, title, a, b] = m;
      const startIdx = m.index, before = text.slice(Math.max(0, startIdx - 24), startIdx), after = text.slice(startIdx + all.length, startIdx + all.length + 12);
      const sentenceStart = /(^|[.!?…]\s+|["“]\s*)$/.test(text.slice(0, startIdx));
      const words = [a, b].filter(Boolean);
      // strip non-person words at either end ("Today Omar" → "Omar"; "Omar Saturday" → "Omar")
      while (words.length && NOT_PEOPLE.has(words[0])) words.shift();
      while (words.length && NOT_PEOPLE.has(words.at(-1))) words.pop();
      if (!words.length) continue;
      const nm = words.join(' ');
      if (!title && words.length === 1 && NOT_PEOPLE.has(nm)) continue;
      const inReg = reg.byFull.has(norm(nm)) || reg.byGiven.has(norm(words[0])) || reg.alias.has(norm(nm)) || (words.length === 1 && reg.byFamily.has(norm(nm)) && title);
      const ctxual = PERSON_CTX.test(before) || PERSON_AFTER.test(after) || !!title;
      const isPlace = placeWords.has(norm(nm)) || placeWords.has(norm(words[0])) || placeFirst.has(norm(words[0])) || fuzzyPlace(nm);
      if (isPlace && !inReg) continue;
      if (!inReg && !ctxual) continue;
      if (!inReg && sentenceStart && !SPEECH_AFTER.test(after)) continue;
      if (!inReg && /ing$/.test(words[0])) continue;
      if (!inReg && CULTURE.test(text)) continue; // a musician or an author on a record or a book: the real world, not his circle
      out.push({ raw: (title || '') + nm, index: startIdx + (title ? 0 : all.indexOf(words[0])), len: ((title || '') + nm).length, title: !!title });
    }
    return out;
  }
  let placeWords = new Set(), placeFirst = new Set();
  function fuzzyPlace(p) { const n = norm(p); if (n.length < 5) return null; let best = null, bs = 0; for (const x of [...placeWords, ...placeFirst]) { if (Math.abs(x.length - n.length) > 3) continue; const v = nameSim(n, x); if (v > bs) { bs = v; best = x; } } return bs >= 0.82 ? best : null; }

  // ------------------------------------------------------------ text checks
  function checkText(text, field, ctx, acc) {
    if (typeof text !== 'string' || !text.trim()) return text;
    const reg = acc.reg, places = acc.places;
    const t = ctx.t ?? 0;
    const out = [];
    for (let sen of sentences(text)) {
      let drop = false, hedge = false;
      // people
      for (const mn of mentions(sen, reg).sort((a, b) => b.index - a.index)) {
        const r = resolvePerson(mn.raw, reg, ctx);
        const claim = { kind: 'person', field, text: mn.raw };
        if (r.status === 'ok' || r.status === 'self') acc.accepted.push({ ...claim, person: r.person?.name });
        else if (r.status === 'stranger') acc.accepted.push({ ...claim, person: r.person.name, note: 'a townsperson he has not met' });
        else if (r.status === 'misnamed') {
          sen = sen.slice(0, mn.index) + r.fix + sen.slice(mn.index + mn.len);
          acc.rejected.push({ ...claim, reason: `misnamed: no "${mn.raw}" he knows; he means ${r.fix}`, action: 'corrected', to: r.fix });
        } else {
          acc.rejected.push({ ...claim, reason: `unknown person "${mn.raw}" (not in the registry)`, action: ctx.purpose === 'speech' ? 'kept' : 'hedged' });
          acc.proposals.push({ proposeNewPerson: { name: mn.raw, field, evidence: sen.slice(0, 200), t, purpose: ctx.purpose || 'reflect', cause: `mentioned in ${ctx.purpose || 'reflection'}` } });
          if (ctx.purpose !== 'speech') hedge = true;
        }
      }
      // money: earned / spent / saved amounts against the ledger
      const moneyRx = /\b(earned|made|spent|paid out|saved|added|put aside|set aside)\b([^.¥]{0,40}?)¥\s?([\d,]+)/gi;
      let mm; const fixes = [];
      while ((mm = moneyRx.exec(sen))) {
        const verb = mm[1].toLowerCase(), claimed = +mm[3].replace(/,/g, '');
        const period = /\bthis week\b/i.test(sen) ? 'week' : /\bthis month\b/i.test(sen) ? 'month' : /\b(so far|in total|altogether)\b/i.test(sen) ? null : 'day';
        if (!period) { acc.accepted.push({ kind: 'amount', field, text: mm[0], note: 'unverified (no period)' }); continue; }
        const range = period === 'week' ? safe(() => S.weekRange?.(t)) : period === 'month' ? safe(() => S.monthRange?.(t)) : (ctx.window || safe(() => S.todayRange?.(t)));
        const led = range ? safe(() => S.ledger?.(range[0], range[1])) : null;
        if (!led) { acc.accepted.push({ kind: 'amount', field, text: mm[0], note: 'unverified (no ledger)' }); continue; }
        const kind = /earn|made/.test(verb) ? 'earned' : /spent|paid/.test(verb) ? 'spent' : 'saved';
        const actual = kind === 'saved' ? (led.net ?? (led.earned - led.spent - (led.rent || 0))) : led[kind];
        if (!Number.isFinite(actual)) continue;
        const claim = { kind: 'amount', field, text: mm[0], claimed, actual, period };
        if (kind === 'saved') {
          if (actual >= claimed * 0.9) acc.accepted.push(claim);
          else { acc.rejected.push({ ...claim, reason: `saved ${yenFmt(claimed)} but the ledger nets ${yenFmt(actual)} for the ${period}`, action: 'dropped' }); drop = true; }
        } else if (Math.abs(actual - claimed) > Math.max(100, actual * 0.05)) {
          fixes.push([mm.index + mm[0].lastIndexOf('¥'), mm[0].length - mm[0].lastIndexOf('¥'), yenFmt(actual)]);
          acc.rejected.push({ ...claim, reason: `${kind} ${yenFmt(claimed)} ${period === 'day' ? 'today' : `this ${period}`}, the ledger says ${yenFmt(actual)}`, action: 'corrected', to: yenFmt(actual) });
        } else acc.accepted.push(claim);
      }
      for (const [i, len, v] of fixes.sort((a, b) => b[0] - a[0])) sen = sen.slice(0, i) + v + sen.slice(i + len);
      // completions: finishing a book (or anything titled) he already finished
      const fin = /\b(?:finished(?: reading)?|finally (?:finished|closed|turned the last page of)|turned the last page of|closed the last page of|got to the end of)\s+(?:the last page of\s+)?(?:(?:Murakami|Haruki Murakami)['’]s\s+)?["“]?([A-Z][\w'’]*(?:\s+[A-Z][\w'’]*){0,4})["”]?/.exec(sen);
      if (fin) {
        const title = fin[1].trim(), prev = safe(() => S.finished?.(title));
        const claim = { kind: 'completion', field, text: fin[0], title };
        if (prev && (prev.day ?? -1) < (ctx.day ?? Infinity)) { acc.rejected.push({ ...claim, reason: `already finished "${title}" on ${prev.ymd || `day ${prev.day}`}`, action: 'dropped' }); drop = true; }
        else { acc.accepted.push(claim); acc.completions.push({ title, field }); }
      }
      // purchases of durable things
      const buy = /\b(?:bought|purchased|paid for)\s+(?:my|a|an|the|our)\s+(?:new\s+)?([a-z][a-z-]{2,20}(?:\s(?!for\b|at\b|from\b|today\b|with\b|and\b|this\b|last\b)[a-z-]{3,20})?)(?:\s+for\s+¥\s?([\d,]+))?/i.exec(sen);
      if (buy && DURABLE.test(buy[1])) {
        const item = buy[1].toLowerCase(), range = ctx.window || safe(() => S.todayRange?.(t));
        const bought = range ? safe(() => S.purchases?.(range[0], range[1])) : null;
        const owned = safe(() => S.owned?.()) || [];
        const claim = { kind: 'purchase', field, text: buy[0], item };
        const hit = (bought || []).find((p) => norm(p.item).includes(norm(item)) || norm(item).includes(norm(p.item)));
        const own = owned.find((o) => norm(o.item).includes(item) || item.includes(norm(o.item)));
        if (hit || (own && range && own.sinceT >= range[0] - 0.5)) acc.accepted.push(claim);
        else if (bought == null && !own) acc.accepted.push({ ...claim, note: 'unverified (no purchase record)' });
        else { acc.rejected.push({ ...claim, reason: own ? `already owned ${item} since ${own.since || 'before'}; not bought now` : `no purchase of ${item} in the ledger`, action: 'dropped' }); drop = true; }
      }
      // interactions: "talked with X", "X sent the receipt"
      const iA = /\b(talked|spoke|chatted|caught up|had (?:a )?(?:quick )?(?:coffee|lunch|dinner|tea|a drink|a chat)|shared (?:a )?(?:quick )?(?:coffee|lunch|meal|latte|tea))\s+with\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)/.exec(sen);
      const iB = iA ? null : /\b([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\s+(?:sent|passed|gave|handed|brought)\s+(?:me\s+)?(?:the|a|my)\b/.exec(sen);
      const inter = iA || iB, who = iA ? iA[2] : iB ? iB[1] : null;
      const PAST = { talked: 'talk', spoke: 'speak', chatted: 'chat', caught: 'catch' };
      if (iA && /\btomorrow\b/i.test(sen) && PAST[iA[1].split(' ')[0]]) {
        sen = sen.replace(iA[1], (v) => `will ${PAST[v.split(' ')[0]]}${v.includes(' ') ? ' up' : ''}`);
        acc.rejected.push({ kind: 'event', field, text: iA[0], reason: 'past tense about tomorrow: a plan, not an event', action: 'corrected' });
      } else if (inter && !drop && !NOT_PEOPLE.has(who)) {
        const r = resolvePerson(who, reg, ctx);
        if (r.person) {
          const win = ctx.window || safe(() => S.todayRange?.(t));
          const did = win ? safe(() => S.happened?.({ person: r.person.name, fromT: win[0], toT: win[1] })) : null;
          const claim = { kind: 'event', field, text: inter[0], person: r.person.name };
          if (did === false) { acc.rejected.push({ ...claim, reason: `no interaction with ${r.person.name} in that time`, action: 'hedged' }); hedge = true; }
          else acc.accepted.push(did ? claim : { ...claim, note: 'unverified' });
        }
      }
      // durations and age: computed from dates, never asserted
      const ageM = /\b(I am|I'm|at)\s+(\d{2})\b(?!\s*(?:min|h|yen|%|years? ago|:))/.exec(sen) || /\b((?:I am|I'm) [A-Z][a-z]+,)\s*(\d{2})\b/.exec(sen) || /\b(a)\s+(\d{2})-year-old\b/.exec(sen);
      const age = safe(() => S.age?.(t));
      if (ageM && Number.isFinite(age) && +ageM[2] >= 40 && +ageM[2] <= 99 && +ageM[2] !== age) {
        sen = sen.replace(ageM[0], ageM[0].replace(ageM[2], String(age)));
        acc.rejected.push({ kind: 'age', field, text: ageM[0], reason: `age is ${age}, not ${ageM[2]}`, action: 'corrected', to: String(age) });
      }
      const durM = /\b(?:after|for|in|of)\s+(a|one|two|three|four|five|\d+)\s+(year|month|week)s?\s+(?:(?:here|in Everland|of (?:living )?(?:here|in Everland)|at (?:Ramen Hoshi|the counter))|(?:of recovery,?\s+I now))/i.exec(sen);
      const since = safe(() => S.livedSince?.());
      if (durM && Number.isFinite(since) && Number.isFinite(ctx.day)) {
        const real = duration(since, ctx.day);
        const n = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5 }[durM[1].toLowerCase()] ?? +durM[1];
        const unitDays = { year: 365, month: 30, week: 7 }[durM[2].toLowerCase()];
        const lived = ctx.day - since;
        if (/recovery/i.test(durM[0])) {
          sen = sen.replace(durM[0], durM[0].replace(/,?\s+I now$/i, `, I came here ${real} ago, and now I`));
          acc.rejected.push({ kind: 'duration', field, text: durM[0], reason: `stale duration: he has lived in Everland ${real}`, action: 'corrected' });
        } else if (Math.abs(n * unitDays - lived) > Math.max(unitDays, lived * 0.25)) {
          sen = sen.replace(durM[0], durM[0].replace(new RegExp(`${durM[1]}\\s+${durM[2]}s?`, 'i'), real));
          acc.rejected.push({ kind: 'duration', field, text: durM[0], reason: `lived in Everland ${real}, not ${durM[1]} ${durM[2]}(s)`, action: 'corrected', to: real });
        } else acc.accepted.push({ kind: 'duration', field, text: durM[0] });
      }
      const dayM = /\bday\s+(\d{2,5})\b/i.exec(sen);
      if (dayM && Number.isFinite(ctx.day) && +dayM[1] > ctx.day) { acc.rejected.push({ kind: 'date', field, text: dayM[0], reason: `day ${dayM[1]} has not happened yet`, action: 'dropped' }); drop = true; }
      // places he names with "at/to X" must exist
      const pl = /\b(?:at|to|from|inside|near)\s+(?:the\s+)?([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+){0,3})/g;
      let pm;
      while (!CULTURE.test(sen) && (pm = pl.exec(sen))) {
        const p = pm[1], np = norm(p);
        if (!p.includes(' ') && !fuzzyPlace(p) && !places.has(np)) continue; // a bare given name is a person, checked above
        if (places.has(np) || [...places].some((x) => x.includes(np) || (np.includes(x) && x.length > 3))) { acc.accepted.push({ kind: 'place', field, text: p }); continue; }
        if (resolvePerson(p.replace(/['’]s$/, ''), reg, ctx).person || NOT_PEOPLE.has(p.split(' ')[0])) continue;
        const fz = fuzzyPlace(p);
        if (fz) { const canon = (safe(() => S.places?.()) || []).find((x) => norm(x.name) === fz)?.name || fz; sen = sen.replace(p, canon); acc.rejected.push({ kind: 'place', field, text: p, reason: `misspelt place "${p}" → ${canon}`, action: 'corrected', to: canon }); continue; }
        acc.rejected.push({ kind: 'place', field, text: p, reason: `unknown place "${p}"`, action: 'hedged' }); hedge = true;
      }
      if (drop) continue;
      if (hedge && !/^(I think|Maybe|Perhaps|I guess)\b/i.test(sen)) {
        const w0 = (sen.match(/^[A-Za-z'’-]+/) || [''])[0];
        const proper = /^I\b/.test(sen) || reg.byGiven.has(norm(w0)) || reg.byFamily.has(norm(w0)) || places.has(norm(w0)) || (NOT_PEOPLE.has(w0) && !COMMON_START.has(w0)) || mentions(sen, reg).some((m) => m.index === 0);
        sen = `I think ${proper ? sen : sen.charAt(0).toLowerCase() + sen.slice(1)}`;
      }
      out.push(sen);
    }
    const res = out.join(' ');
    if (res !== text) acc.changes++;
    return res;
  }

  /**
   * check(input, ctx): input = a string, or an LLM JSON object (reflection / catch-up / chapter / speech).
   * ctx = { t, day, purpose: 'reflect'|'catchup'|'story'|'chapter'|'speech'|..., present?: [names], window?: [fromT, toT] }
   */
  function check(input, ctx = {}) {
    placeWords = placeSet(); placeFirst = new Set([...placeWords].filter((x) => x.includes(' ')).map((x) => x.split(' ')[0]).filter((w) => w.length > 3));
    const acc = { reg: registry(), places: placeWords, accepted: [], rejected: [], proposals: [], completions: [], changes: 0 };
    let rewritten;
    if (typeof input === 'string') rewritten = checkText(input, ctx.purpose || 'text', ctx, acc);
    else if (input && typeof input === 'object') {
      rewritten = Array.isArray(input) ? [] : {};
      for (const [k, v] of Object.entries(input)) {
        if (typeof v === 'string' && TEXT_FIELDS.has(k)) rewritten[k] = checkText(v, k, ctx, acc);
        else if (k === 'insights' || k === 'moments' || k === 'turning_points') rewritten[k] = (Array.isArray(v) ? v : []).map((x) => typeof x === 'string' ? checkText(x, k, ctx, acc) : x && typeof x === 'object' ? { ...x, text: checkText(String(x.text ?? ''), k, ctx, acc) } : x).filter((x) => (typeof x === 'string' ? x : x?.text)?.trim?.());
        else if (k === 'beliefs') rewritten[k] = (Array.isArray(v) ? v : []).map((b) => typeof b === 'string' ? checkText(b, k, ctx, acc) : b).filter((b) => typeof b !== 'string' || b.trim());
        else if (k === 'people') rewritten[k] = checkPeople(v, ctx, acc);
        else if (k === 'goals') rewritten[k] = checkGoals(v, ctx, acc);
        else rewritten[k] = v;
      }
    } else rewritten = input;
    return { ok: acc.rejected.length === 0, accepted: acc.accepted, rewritten, rejected: acc.rejected, proposals: dedupeProposals(acc.proposals), completions: acc.completions, changes: acc.changes };
  }

  function checkPeople(list, ctx, acc) {
    const out = [];
    for (const p of Array.isArray(list) ? list : []) {
      if (!p || typeof p !== 'object') continue;
      const nm = String(p.name || p.key || '').replace(/^p:/, '').trim();
      if (!nm) continue;
      const r = resolvePerson(nm, acc.reg, ctx);
      const claim = { kind: 'person', field: 'people', text: nm };
      if (r.status === 'ok' || r.status === 'stranger') { acc.accepted.push({ ...claim, person: r.person.name }); out.push({ ...p, name: r.person.name, notes: typeof p.notes === 'string' ? checkText(p.notes, 'people.notes', ctx, acc) : p.notes }); }
      else if (r.status === 'misnamed') { acc.rejected.push({ ...claim, reason: `misnamed: ${nm} → ${r.fix}`, action: 'corrected', to: r.fix }); out.push({ ...p, name: r.fix, key: undefined }); acc.changes++; }
      else if (r.status === 'self') continue;
      else {
        acc.rejected.push({ ...claim, reason: `unknown person "${nm}": not created by a reflection`, action: 'removed' });
        acc.proposals.push({ proposeNewPerson: { name: nm, how: p.how || null, notes: p.notes || null, field: 'people', t: ctx.t, purpose: ctx.purpose || 'reflect', cause: `named in ${ctx.purpose || 'reflection'} people[]` } });
        acc.changes++;
      }
    }
    return out;
  }

  function checkGoals(list, ctx, acc) {
    const out = [];
    for (const g0 of Array.isArray(list) ? list : []) {
      const g = typeof g0 === 'string' ? { text: g0 } : g0 && typeof g0 === 'object' ? { ...g0 } : null;
      if (!g) continue;
      const text = String(g.text ?? g.goal ?? '');
      const computed = safe(() => S.goalProgress?.(text));
      if (Number.isFinite(computed)) {
        if (Number.isFinite(+g.progress) && Math.abs(+g.progress - computed) >= 5) { acc.rejected.push({ kind: 'goal', field: 'goals', text, claimed: +g.progress, actual: computed, reason: `progress is ${Math.round(computed)}% from world facts`, action: 'corrected' }); acc.changes++; }
        g.progress = Math.round(computed);
        if (computed < 100 && /^(done|completed?|achieved|finished|reached)$/i.test(String(g.status || ''))) { acc.rejected.push({ kind: 'goal', field: 'goals', text, reason: `marked done at ${Math.round(computed)}%`, action: 'corrected' }); g.status = 'active'; acc.changes++; }
      }
      // "finish <title>" marked done again
      const fin = /\b(?:[Ff]inish|[Rr]ead)\s+(?:reading\s+)?(?:(?:Murakami)['’]s\s+)?["“]?([A-Z][\w'’]*(?:\s+[A-Z][\w'’]*){0,4})/.exec(text);
      if (fin && /^(done|completed?|finished)$/i.test(String(g.status || ''))) {
        const prev = safe(() => S.finished?.(fin[1]));
        if (prev && (prev.day ?? -1) < (ctx.day ?? Infinity)) { acc.rejected.push({ kind: 'goal', field: 'goals', text, reason: `"${fin[1]}" was already finished on ${prev.ymd || `day ${prev.day}`}`, action: 'removed' }); acc.changes++; continue; }
        acc.completions.push({ title: fin[1], field: 'goals' });
      }
      // a purchase goal marked done needs a purchase
      const buy = /\b(?:buy|save (?:up )?for|get)\s+(?:a\s+|an\s+|the\s+|my\s+)?([a-z][a-z-]{2,20})/i.exec(text);
      if (buy && DURABLE.test(buy[1]) && /^(done|completed?|achieved|finished|reached)$/i.test(String(g.status || ''))) {
        const owned = (safe(() => S.owned?.()) || []).some((o) => norm(o.item).includes(buy[1].toLowerCase()));
        if (!owned) { acc.rejected.push({ kind: 'goal', field: 'goals', text, reason: `no ${buy[1]} was bought`, action: 'corrected' }); g.status = 'active'; acc.changes++; }
      }
      if (typeof g.next === 'string') g.next = checkText(g.next, 'goals.next', ctx, acc);
      out.push(g);
    }
    return out;
  }

  return { check, resolvePerson: (n, ctx = {}) => resolvePerson(n, registry(), ctx) };
}

const COMMON_START = new Set(['Today', 'Tomorrow', 'Tonight', 'Yesterday', 'Lying', 'After', 'Before', 'Still', 'Maybe', 'Then', 'The', 'This', 'That', 'My', 'Our', 'It', 'A', 'An', 'And', 'But', 'So', 'When', 'While', 'Once', 'If', 'Even', 'Just', 'Now', 'Here', 'There', 'Every', 'Each', 'Not', 'No', 'Yes']);
const TEXT_FIELDS = new Set(['journal', 'day_summary', 'story', 'tomorrow', 'summary', 'thought', 'say', 'focus', 'title', 'lately', 'text']);
const DURABLE = /^(scooter|bike|bicycle|moped|phone|radio|record player|turntable|records?|vinyl|guitar|camera|tv|television|fridge|kotatsu|futon|watch|laptop|car|umbrella|jacket|coat|shoes|helmet)$/i;

function dedupeProposals(list) {
  const seen = new Set(), out = [];
  for (const p of list) { const k = norm(p.proposeNewPerson.name); if (seen.has(k)) continue; seen.add(k); out.push(p); }
  return out;
}
function safe(f) { try { return f(); } catch { return null; } }
