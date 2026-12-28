// social/history.mjs: what his life log says about people, condensed for seeding the social world.
//
// historyFromLog(text) parses log.txt (the same absolute-time reconstruction as research/takeshi-forensics/parse.py:
// each line carries only "Ddd HH:MM", so the game minute is the value congruent to that weekday-time closest to the
// previous line's time plus 2 game minutes per real second) and returns:
//   { endT, lines, persons: { [fullName]: { chats, lines, firstT, lastT, proposals, accepts, last: [exchange] } },
//     mentions: { [token]: { count, samples: [{ t, text }] } }, recent: [exchange] (last 7 game days), totals }
// exchange = { with: fullName, t, lines: [{ me, text, t }] }
// It never invents: every number is a count of log lines.

import { ACT_RX, PROPOSE_RX, ACCEPT_RX, REFUSE_RX } from './lexicon.mjs';

const ME = 'Takeshi Moriyama';
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const LINE_RX = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) \| (\w{3}) (\d\d):(\d\d) \| (.*)$/;
const MENTION_TOKENS = ['Kazuo', 'Hana', 'Jun', 'Kei', 'Tomo', 'Keiko', 'Mrs. Sato', 'Mr. Sato', 'Mr. Tanaka', 'Mr. Saito', 'Maria', 'Yuki', 'Haruki', 'Kenta', 'Ana', 'sister', 'mother'];
const SAMPLE_MAX = 16;

function realSeconds(m) {
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000; // parsing a recorded stamp, not reading the clock
}

/** Parse the log into [{ t (game h), text }] with reconstructed absolute game time. */
export function parseLogLines(text) {
  const out = [];
  let prevAbs = null, prevReal = null;
  for (const raw of String(text).split('\n')) {
    const m = LINE_RX.exec(raw);
    if (!m) { if (out.length && raw) out[out.length - 1].text += '\n' + raw; continue; }
    const real = realSeconds(m);
    const wmin = WD[m[7]] * 1440 + (+m[8]) * 60 + (+m[9]);
    let abs;
    if (prevAbs === null) abs = wmin;
    else {
      const est = prevAbs + (real - prevReal) * 2;
      const k = Math.round((est - wmin) / 10080);
      const c = [-1, 0, 1].map((d) => wmin + 10080 * (k + d));
      abs = c.reduce((a, b) => (Math.abs(b - est) < Math.abs(a - est) ? b : a));
      if (abs < prevAbs - 30 && +m[8] === 0 && +m[9] < 5) abs += 1440; // the weekday label lags at midnight
    }
    prevAbs = abs; prevReal = real;
    out.push({ t: abs / 60, text: m[10] });
  }
  return out;
}

const SPEECH_OPEN = /^Takeshi Moriyama → ([^:“]+?): “(.*?)”(?: \(thinking: .*\))?$/s;
const SPEECH = /^([^:“·\[]+?): “(.*?)”(?: \(thinking: .*\))?$/s;
const START = /^· Takeshi Moriyama starts talking with (.+)$/;
const PART = /^· Takeshi Moriyama and (.+?) part/;

export function historyFromLog(text, { recentDays = 7 } = {}) {
  const lines = parseLogLines(text);
  const persons = {};
  const mentions = Object.fromEntries(MENTION_TOKENS.map((k) => [k, { count: 0, samples: [] }]));
  const exchanges = [];
  let cur = null;
  const P = (name) => (persons[name] ||= { chats: 0, lines: 0, firstT: null, lastT: null, proposals: 0, accepts: 0, refusals: 0, last: [] });
  const close = () => {
    if (!cur) return;
    if (cur.lines.length) {
      exchanges.push(cur);
      const p = P(cur.with);
      p.chats++; p.firstT ??= cur.t; p.lastT = cur.t;
      // proposals: his line suggesting a shared activity; accepted when their next line agrees
      for (let i = 0; i < cur.lines.length; i++) {
        const l = cur.lines[i];
        if (!l.me || !ACT_RX.test(l.text) || !PROPOSE_RX.test(l.text)) continue;
        p.proposals++;
        const r = cur.lines[i + 1];
        if (r && !r.me) { if (REFUSE_RX.test(r.text)) p.refusals++; else if (ACCEPT_RX.test(r.text)) p.accepts++; }
      }
      p.last.push({ t: cur.t, lines: cur.lines.slice(0, 4) });
      if (p.last.length > 3) p.last.shift();
    }
    cur = null;
  };
  for (const { t, text: s } of lines) {
    for (const k of MENTION_TOKENS) {
      const rx = k === 'Hana' ? /\bHana\b(?! Florist)/ : new RegExp(`\\b${k.replace('.', '\\.')}\\b`);
      if (rx.test(s)) {
        const m = mentions[k]; m.count++;
        if (m.samples.length < SAMPLE_MAX && !s.startsWith('story so far')) m.samples.push({ t: Math.round(t * 100) / 100, text: s.slice(0, 260) });
      }
    }
    let m;
    if ((m = START.exec(s))) { close(); cur = { with: m[1].trim(), t, lines: [] }; continue; }
    if ((m = SPEECH_OPEN.exec(s))) {
      const who = m[1].trim();
      if (!cur || cur.with !== who || cur.lines.length) { close(); cur = { with: who, t, lines: [] }; }
      cur.lines.push({ me: true, text: m[2], t }); P(who).lines++; continue;
    }
    if (cur && (m = SPEECH.exec(s))) {
      const who = m[1].trim();
      if (who === ME) { cur.lines.push({ me: true, text: m[2], t }); continue; }
      if (who === cur.with) { cur.lines.push({ me: false, text: m[2], t }); P(who).lines++; continue; }
    }
    if (PART.test(s)) { close(); continue; }
    if (cur && cur.lines.length && !s.startsWith('·')) close();
  }
  close();
  const endT = lines.length ? lines[lines.length - 1].t : 0;
  for (const p of Object.values(persons)) { p.firstT = r2(p.firstT); p.lastT = r2(p.lastT); }
  const recent = exchanges.filter((e) => e.t >= endT - recentDays * 24).map((e) => ({ with: e.with, t: r2(e.t), lines: e.lines.map((l) => ({ me: l.me, text: l.text, t: r2(l.t) })) }));
  let proposals = 0, accepts = 0;
  for (const p of Object.values(persons)) { proposals += p.proposals; accepts += p.accepts; }
  return { schema: 1, endT: r2(endT), lineCount: lines.length, persons, mentions, recent, totals: { exchanges: exchanges.length, proposals, accepts } };
}

function r2(x) { return x == null ? x : Math.round(x * 100) / 100; }
