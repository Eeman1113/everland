// Backfill: rebuild his past from the life log (every line since genesis), the saved mind (state.json) and the
// server's archive.jsonl, so that 3.6 game years become recallable. Extractive and deterministic: no LLM.
//
// Game time of a log line: after the server took over, the clock is authoritative,
//   gameTime = epoch.game + (wallMs − epoch.ms) / 30 000      (state.body.hosted.epoch)
// The wall stamp's time zone is detected by agreement with the game stamps. Before the takeover (the first hours were
// lived in a browser tab) we walk forward from `born`, taking the first time that matches the line's weekday and
// HH:MM. Every episode records its source line number, and ids derive from it, so a second run gives the same ids.
import { fnv, clip, firstSentence, similarity, norm, gistOf } from './text.mjs';
import { lifeDayOf } from './dates.mjs';

const HEAD = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \| (\w{3}) (\d\d):(\d\d) \| (.*)$/;
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const yenNum = (s) => +String(s).replace(/[^\d]/g, '');

/** Memory key exactly as the server's archive diff computes it (resident-server.mjs `memKey`). */
export const memKey = (m) => `${m.t}|${m.k}|${m.text}`;
export const memId = (m) => `M${fnv(memKey(m))}`;

/** Map a line's wall clock to game time. Returns a function (wall, dow, hh, mm) → t. */
function makeClock(lines, epoch, born) {
  const wallMs = (w, off) => Date.parse(w.replace(' ', 'T') + 'Z') - off * 60000;
  let off = 0;
  if (epoch) {
    // detect the wall clock's UTC offset (minutes) from the stamps themselves
    const sample = [];
    for (let i = 0; i < lines.length && sample.length < 400; i += Math.max(1, Math.floor(lines.length / 400))) { const m = HEAD.exec(lines[i]); if (m) sample.push(m); }
    // weekday and clock must both agree; the best agreement ratio wins, ties go to the smallest offset
    let best = -1;
    for (const o of [0, ...Array.from({ length: 52 }, (_, k) => (k % 2 ? 1 : -1) * 30 * Math.ceil((k + 1) / 2))]) {
      let ok = 0, n = 0;
      for (const m of sample) {
        const ms = wallMs(m[1], o); if (ms < epoch.ms) continue;
        n++;
        const t = epoch.game + (ms - epoch.ms) / 30000, h = ((t % 24) + 24) % 24, st = +m[3] + +m[4] / 60;
        let d = (h - st) * 60; d = ((d % 1440) + 1440 + 720) % 1440 - 720;
        const dow = (Math.floor((t + d / 60) / 24) + 1) % 7;
        if (Math.abs(d) <= 3 && dow === WD[m[2]]) ok++;
      }
      const score = n >= sample.length * 0.3 ? ok / n : 0;
      if (score > best + 1e-9) { best = score; off = o; }
    }
  }
  let prev = Number.isFinite(born) ? born : null;
  return (wall, dow, hh, mm) => {
    const st = hh + mm / 60;
    if (epoch) {
      const ms = wallMs(wall, off);
      if (ms >= epoch.ms - 1000) { const t = epoch.game + (ms - epoch.ms) / 30000; prev = t; return t; }
    }
    // pre-takeover: the first time ≥ prev − 0.25 h whose weekday and clock match the stamp
    const weekPos = ((dow + 6) % 7) * 24 + st; // t ∈ [0, 24) is day 1, a Monday
    if (prev == null) { prev = weekPos; return prev; }
    const base = prev - 0.25, cur = ((base % 168) + 168) % 168;
    let t = base + ((weekPos - cur + 168) % 168);
    prev = t; return t;
  };
}

/**
 * Parse the log into episodes, per-day facts and story versions.
 * @param {string|string[]} log  the full log text (or its lines)
 * @param {object} opts { name, epoch:{ms,game}, born, fromLine=1 }
 */
export function parseLog(log, { name = 'Takeshi Moriyama', epoch = null, born = 7.25, fromLine = 1 } = {}) {
  const lines = Array.isArray(log) ? log : String(log).split('\n');
  const clock = makeClock(lines, epoch, born);
  const N = esc(name);
  const rx = {
    reflect: new RegExp(`^${N} reflects: “([\\s\\S]*?)”?$`),
    think: new RegExp(`^${N} thinks: “([\\s\\S]*?)”`),
    away: new RegExp(`^${N} — while away \\((\\d+) h\\): ([\\s\\S]*?) \\[wallet ¥([\\d,]+)\\]`),
    plan: new RegExp(`^${N} plans the day \\((.+?)\\): (.*?) — focus: (.*?)(?: · “(.*)”)?$`),
    toSay: new RegExp(`^${N} → ([^:“]+?): “(.*?)”(?: \\(thinking: (.*)\\))?$`),
    meSay: new RegExp(`^${N}: “(.*?)”(?: \\(thinking: (.*)\\))?$`),
    otherSay: /^([A-Z][^:“]{1,40}?): “(.*?)”(?: \(thinking: (.*)\))?$/,
    arrive: new RegExp(`^· ${N} arrives at (.+?)(?: \\((\\d+) min on the way\\))?$`),
    pay: new RegExp(`^· ${N} pays ¥([\\d,]+) at (.+)$`),
    rent: new RegExp(`^· ${N} pays rent ¥([\\d,]+)`),
    tram: new RegExp(`^· ${N} takes the (.+?) from (.+?) to (.+?) \\(¥(\\d+)\\)`),
    earn: new RegExp(`^· ${N} ends the shift \\(earned ¥([\\d,]+)\\)`),
    tstart: new RegExp(`^· ${N} starts talking with (.+)$`),
    tpart: new RegExp(`^· ${N} and (.+?) part(?: \\((.+)\\))?$`),
    look: new RegExp(`^· ${N} looks around "(.+?)"(?: \\((.+?)\\))?`),
    has: new RegExp(`^· ${N} has (?:his|her|their) ([^:]+): (.*)$`),
    story: /^story so far: ([\s\S]*)$/,
    act: new RegExp(`^${N} (.+?) for ([\\d.]+) h(?: \\((.*?)\\))?(?: — “(.*?)”)?(?: · says “(.*?)”)?(?: \\[plan\\])?$`),
    actAt: / (?:at|to) ([A-Z][^(·"—]+?) for [\d.]+ h/,
    ledger: /^\[ledger\] Day (\d+): start ¥([\d,]+) · earned \+¥([\d,]+) · spent −¥([\d,]+) · rent −¥([\d,]+)(?: · other [−+]?¥[\d,]+)? → ¥([\d,]+)/,
  };
  const episodes = [], stories = [], days = new Map(), seenStory = new Map();
  const knownPeople = new Map(), knownPlaces = new Set(), knownVisits = new Set();
  const recentThoughts = [];
  let place = 'home', group = null, lastT = born, parsed = 0;
  const dayRec = (d) => { let r = days.get(d); if (!r) days.set(d, (r = { day: d, earned: 0, spent: 0, shifts: 0, rent: 0, pays: [], places: {}, people: {}, visits: [], firsts: [], journal: null, mood: null, focus: null, ledger: null, src: [] })); return r; };
  const push = (e) => { episodes.push(e); return e; };
  const closeGroup = () => {
    if (!group) return;
    const g = group; group = null;
    const who = [...g.people];
    if (!who.length || !g.lines.length) return;
    const first = who.some((p) => !knownPeople.has(p));
    for (const p of who) knownPeople.set(p, (knownPeople.get(p) || 0) + 1);
    const transcript = g.lines.map((l) => `${l.me ? 'Me' : l.who.split(' ')[0]}: "${l.text}"`).join(' ');
    const think = g.think ? ` (I was thinking: ${clip(g.think, 110)})` : '';
    const text = clip(`${first ? 'Met' : 'Talked with'} ${who.join(' and ')}${g.place && g.place !== 'home' ? ` at ${g.place}` : ''}. ${transcript}${think}`, 420);
    push({ id: `L${g.line}`, t: g.t, kind: 'chat', origin: 'perceived', imp: first ? 5 : 4, people: who, place: g.place, text, src: [`log:${g.line}`], first });
    const d = dayRec(lifeDayOf(g.t)); for (const p of who) d.people[p] = (d.people[p] || 0) + 1;
    if (first) d.firsts.push(`met ${who.join(' & ')}`);
  };

  for (let i = 0; i < lines.length; i++) {
    const m = HEAD.exec(lines[i]); if (!m) continue;
    const lineNo = i + 1;
    const t = clock(m[1], WD[m[2]] ?? 1, +m[3], +m[4]);
    if (lineNo < fromLine) continue;
    parsed++; lastT = t;
    const body = m[5];
    let x;
    // conversations: a run of speech lines
    if ((x = rx.toSay.exec(body))) {
      closeGroup();
      group = { line: lineNo, t, place, people: new Set([x[1].trim()]), lines: [{ me: true, who: name, text: x[2] }], think: x[3] || null };
      continue;
    }
    if (group && (x = rx.meSay.exec(body))) { group.lines.push({ me: true, who: name, text: x[1] }); if (!group.think && x[2]) group.think = x[2]; continue; }
    if (group && !body.startsWith('[') && !body.startsWith('·') && !body.startsWith(name) && !body.startsWith('story so far') && (x = rx.otherSay.exec(body))) {
      group.people.add(x[1].trim()); group.lines.push({ me: false, who: x[1].trim(), text: x[2] }); continue;
    }
    if ((x = rx.tstart.exec(body))) { closeGroup(); continue; }
    if ((x = rx.tpart.exec(body))) { closeGroup(); continue; }
    closeGroup();
    const d = dayRec(lifeDayOf(t));
    if (body.startsWith('[')) { // subsystem lines: only the ledger is part of his life (as money he could count)
      if ((x = rx.ledger.exec(body))) dayRec(+x[1]).ledger = { start: yenNum(x[2]), earned: yenNum(x[3]), spent: yenNum(x[4]), rent: yenNum(x[5]), end: yenNum(x[6]) };
      continue;
    }
    if ((x = rx.story.exec(body))) {
      const s = x[1].trim(), k = fnv(norm(s));
      if (!seenStory.has(k)) { seenStory.set(k, lineNo); stories.push({ id: `S${lineNo}`, t, text: s, src: [`log:${lineNo}`] }); }
      else { const st = stories.find((q) => q.id === `S${seenStory.get(k)}`); if (st) st.repeats = (st.repeats || 0) + 1; }
      continue;
    }
    if ((x = rx.reflect.exec(body))) {
      const e = push({ id: `L${lineNo}`, t, kind: 'journal', origin: 'reflected', imp: 5, place: 'home', text: clip(x[1], 480), src: [`log:${lineNo}`] });
      if (!d.journal) d.journal = e.id;
      continue;
    }
    if ((x = rx.think.exec(body))) { push({ id: `L${lineNo}`, t, kind: 'thought', origin: 'reflected', imp: 4, place, text: clip(x[1], 300), src: [`log:${lineNo}`] }); continue; }
    if ((x = rx.away.exec(body))) {
      push({ id: `L${lineNo}`, t, kind: 'gap', origin: 'reflected', imp: 4, place, text: clip(`(${x[1]} h I barely remember) ${x[2]}`, 360), src: [`log:${lineNo}`], flags: ['catch-up', 'unverified'] });
      continue;
    }
    if ((x = rx.plan.exec(body))) {
      d.mood = d.mood || x[1]; d.focus = d.focus || x[3];
      const q = x[4] ? `Woke up thinking: “${clip(x[4], 160)}”. ` : '';
      push({ id: `L${lineNo}`, t, kind: 'plan', origin: 'reflected', imp: 2, place: 'home', text: clip(`${q}What mattered that day: ${x[3]}.`, 300), src: [`log:${lineNo}`], mood: x[1] });
      continue;
    }
    if ((x = rx.arrive.exec(body))) {
      place = x[1].trim();
      const proper = /^[A-Z]/.test(place) && !/^(A|An|The) /.test(place);
      d.places[place] = (d.places[place] || 0) + 1;
      if (proper && place !== 'home' && !knownPlaces.has(place)) {
        knownPlaces.add(place); d.firsts.push(`first time at ${place}`);
        push({ id: `L${lineNo}`, t, kind: 'act', origin: 'perceived', imp: 4, place, text: `First time at ${place}.`, src: [`log:${lineNo}`], first: true });
      } else knownPlaces.add(place);
      continue;
    }
    if ((x = rx.rent.exec(body))) { d.rent += yenNum(x[1]); continue; }
    if ((x = rx.pay.exec(body))) {
      const amt = yenNum(x[1]), at = x[2].trim(); d.spent += amt; d.pays.push([amt, at]);
      if (amt >= 3000) push({ id: `L${lineNo}`, t, kind: 'act', origin: 'perceived', imp: 4, place: at, text: `Paid ¥${amt.toLocaleString('en-US')} at ${at}.`, src: [`log:${lineNo}`] });
      continue;
    }
    if ((x = rx.tram.exec(body))) { d.spent += +x[4]; d.pays.push([+x[4], `tram ${x[1]}`]); continue; }
    if ((x = rx.earn.exec(body))) { d.earned += yenNum(x[1]); d.shifts++; continue; }
    if ((x = rx.look.exec(body))) {
      const p = x[1], q = x[2] ? ` in ${x[2]}` : '';
      const first = !knownVisits.has(p); knownVisits.add(p); d.visits.push(p);
      push({ id: `L${lineNo}`, t, kind: 'obs', origin: 'perceived', imp: first ? 4 : 3, place: p, text: `${first ? 'First time looking around' : 'Looked around'} "${p}"${q}.`, src: [`log:${lineNo}`], first });
      continue;
    }
    if ((x = rx.has.exec(body))) {
      const about = /\bon Day (\d+)/.exec(x[2]); // a standing fact logged later about an earlier day: remember it at that day
      push({ id: `L${lineNo}`, t, kind: 'event', origin: 'perceived', imp: 8, place, text: clip(`My ${x[1]}: ${x[2]}`, 300), src: [`log:${lineNo}`], objects: [x[1]], ...(about ? { aboutDay: +about[1] } : {}) });
      continue;
    }
    if (body.startsWith('·')) continue; // other visible actions are in the day facts
    if (body.startsWith(name + ' ') && (x = rx.act.exec(body))) {
      const at = rx.actAt.exec(body); if (at) place = /goes home|goes to bed|stays put/.test(x[1]) ? place : at[1].trim();
      if (/^goes home|^goes to bed/.test(x[1])) place = 'home';
      const reason = x[4];
      if (reason && reason.length > 30) { // an improvised decision: his own words for why
        let dup = false;
        for (const r of recentThoughts) if (similarity(r, reason) >= 0.3) { dup = true; break; }
        recentThoughts.push(reason); if (recentThoughts.length > 40) recentThoughts.shift();
        if (!dup) push({ id: `L${lineNo}`, t, kind: 'thought', origin: 'reflected', imp: 2, place, text: clip(reason, 260), src: [`log:${lineNo}`] });
      }
      continue;
    }
  }
  closeGroup();
  return { episodes, stories, days, lines: lines.length, parsed, lastT, people: knownPeople, places: knownPlaces };
}

/** Saved mind memories (state.json `mind.mem`) and archive.jsonl items → episodes with the server's own key. */
export function importMems(mems, { rels = {}, town = null, fromLog = [], source = 'state' } = {}) {
  const npcName = new Map((town?.npcs || []).map((n) => [n.id, n.name]));
  const nameOf = (w) => rels[`n${w}`]?.name || rels[w]?.name || npcName.get(+w) || null;
  // journal lines already came from the log: a state 'thought' with the journal's words is the same memory
  const journals = fromLog.filter((e) => e.kind === 'journal' || e.kind === 'chat');
  const out = [];
  for (const m of mems || []) {
    if (!m || typeof m.text !== 'string' || !Number.isFinite(+m.t)) continue;
    const id = memId(m);
    const kind = { refl: 'insight', day: 'day', act: 'act', obs: 'obs', chat: 'chat', thought: m.imp === 5 ? 'journal' : 'thought', gap: 'gap' }[m.k] || 'obs';
    if (kind === 'journal' || kind === 'chat') {
      const head = norm(m.text).slice(0, 50);
      const twin = journals.find((e) => e.kind === kind && Math.abs(e.t - m.t) < 1.5 && (kind === 'chat' ? (m.who || []).some((w) => e.people?.includes(nameOf(w))) : norm(e.text).slice(0, 50) === head));
      if (twin) { if (!twin.src.includes(source)) twin.src.push(source); continue; }
    }
    out.push({ id, t: +m.t, kind, origin: ['refl', 'thought', 'day', 'gap'].includes(m.k) ? 'reflected' : 'perceived', imp: Math.max(1, Math.min(10, Math.round(+m.imp || 3))),
      people: (m.who || []).map(nameOf).filter(Boolean), place: m.where || null, text: clip(m.k === 'day' ? m.text.replace(/^\w{3}: /, '') : m.text, 420), src: [source],
      flags: m.k === 'gap' ? ['catch-up', 'unverified'] : undefined });
  }
  return out;
}

/** Deterministic extractive day summary from the day's facts and episodes (no LLM). */
export function daySummaryText(rec, eps, { workPlace = null } = {}) {
  const parts = [];
  if (rec.shifts || rec.earned) parts.push(`worked${workPlace ? ` at ${workPlace}` : ''}${rec.earned ? ` (earned ¥${rec.earned.toLocaleString('en-US')})` : ''}`);
  else if (rec.mood || Object.keys(rec.places).length) parts.push('a day off');
  const eat = rec.pays.filter(([, at]) => !/^tram/.test(at)).map(([, at]) => at.replace(/ \(.+\)$/, ''));
  const uniq = [...new Set(eat)];
  if (uniq.length) parts.push(`ate or bought at ${uniq.slice(0, 3).join(', ')}`);
  if (rec.spent) parts.push(`spent ¥${rec.spent.toLocaleString('en-US')}`);
  const ppl = Object.entries(rec.people).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([p]) => p);
  if (ppl.length) parts.push(`talked with ${ppl.slice(0, 3).join(', ')}${ppl.length > 3 ? ` and ${ppl.length - 3} more` : ''}`);
  if (rec.visits.length) parts.push(`looked around ${[...new Set(rec.visits)].slice(0, 2).map((v) => `"${v}"`).join(' and ')}`);
  for (const f of rec.firsts.slice(0, 2)) if (!/^met /.test(f)) parts.push(f);
  let s = parts.join('; ');
  const big = eps.filter((e) => e.kind === 'event' || (e.imp >= 7 && !['insight', 'journal', 'thought', 'plan', 'gap'].includes(e.kind))).sort((a, b) => b.imp - a.imp || a.t - b.t)[0];
  if (big) s += `${s ? '. ' : ''}${firstSentence(big.text, 120)}`;
  const j = eps.find((e) => e.id === rec.journal);
  if (j) s += `${s ? '. ' : ''}In bed: “${gistOf(j.text, 150)}”`;
  return clip(s.charAt(0).toUpperCase() + s.slice(1), 420) || 'A quiet day.';
}
