// lifelog/store.js: everything read from the resident server, and the log-line parser.
//   /api/brain/logfile (tail), /mind, /presence, /archive (existing) and /life, /events, /chain, /memory/search (Persistent Life).
import { dayOf, dateOfDay } from './util.js';

export const API = (() => { try { const q = new URLSearchParams(location.search).get('server'); if (q) return q.replace(/\/+$/, ''); } catch { /* */ } return location.origin; })();
export const S = { mind: null, presence: null, body: null, archive: [], lastOk: 0, life: null, lifeOk: null, lifeAt: 0, parts: {}, agg: null };
export async function getJSON(p) { const r = await fetch(API + p, { cache: 'no-store' }); if (!r.ok) { const e = new Error(p + ' ' + r.status); e.status = r.status; throw e; } return r.json(); }
export function serverGameTime(p = S.presence) { if (!p) return S.life?.t ?? null; const c = p.clock; return c.gameTime + Math.max(0, Date.now() - c.serverNow) / 1000 / (c.secondsPerHour || 30); }

// ============================================================== the log: fetched whole, then tailed
export const KINDS = {
  decide: { label: 'Decisions', color: '#3a6ea5' }, arrive: { label: 'Arrivals', color: '#5d8a3a' }, tram: { label: 'Tram', color: '#2f7d78' },
  pay: { label: 'Spending', color: '#c8432b' }, earn: { label: 'Wages', color: '#d9a521' }, talk: { label: 'Conversations', color: '#7d4e8c' },
  speech: { label: 'Spoken words', color: '#9a5fb0' }, reflect: { label: 'Reflections', color: '#b88a4a' }, thought: { label: 'Thoughts', color: '#a0743a' },
  plan: { label: 'Day plans', color: '#4b7fb8' }, story: { label: 'Story so far', color: '#8c6d3f' }, project: { label: 'Projects', color: '#3f8a7a' },
  away: { label: 'While away', color: '#6b6b8a' }, scooter: { label: 'Scooter rides', color: '#e07a2e' }, rent: { label: 'Rent', color: '#a8452f' }, ledger: { label: 'Ledger', color: '#5a7a4a' },
  // Persistent Life (CONTRACT.md log prefixes and the new "· Takeshi Moriyama …" phrasings)
  cook: { label: 'Cooking', color: '#c06a2b' }, buy: { label: 'Shopping', color: '#b0432e' }, chore: { label: 'Chores', color: '#6f7f4a' }, call: { label: 'Calls & meet-ups', color: '#8a4f9a' },
  read: { label: 'Books', color: '#4f6f8f' }, body: { label: 'Body', color: '#b85a4a' }, health: { label: 'Health', color: '#c2302a' }, home: { label: 'Home', color: '#8c6d3f' },
  money: { label: 'Money', color: '#5a7a4a' }, people: { label: 'People', color: '#7d4e8c' }, mind: { label: 'Mind', color: '#6a5aa0' }, memory: { label: 'Memory', color: '#9a7fd0' },
  world: { label: 'World', color: '#3f7fa0' }, llm: { label: 'LLM', color: '#7a7066' },
  system: { label: 'Server', color: '#7a7066' }, error: { label: 'Errors / quota', color: '#9a3a2a' }, other: { label: 'Other', color: '#8a7b6a' },
};
export const L = { entries: [], bytes: 0, size: 0, me: 'Takeshi Moriyama', dec: new TextDecoder('utf-8'), rest: '' };
const n0 = (s) => +String(s).replace(/[^\d]/g, '');

export function classify(e) {
  const t = e.text, me = L.me;
  let m;
  if (t.startsWith('[server]')) return (e.kind = 'system');
  if (t.startsWith('[groq]') || t.startsWith('[error]')) return (e.kind = 'error');
  if (t.startsWith('[llm]')) return (e.kind = 'llm');
  if (t.startsWith('[ledger]')) { const w = t.match(/→ ¥([\d,]+)/); if (w) e.wallet = n0(w[1]); return (e.kind = 'ledger'); }
  if (t.startsWith('[money]')) {
    if ((m = t.match(/^\[money\] (cash|bank|ic) [−-]¥([\d,]+) · (.+?) → \1 ¥([\d,]+)/))) { e.acct = m[1]; e.delta = -n0(m[2]); e.what = m[3]; e.bal = n0(m[4]); }
    else if ((m = t.match(/^\[money\] (cash|bank|ic) \+¥([\d,]+) · (.+?) → \1 ¥([\d,]+)/))) { e.acct = m[1]; e.delta = n0(m[2]); e.what = m[3]; e.bal = n0(m[4]); }
    return (e.kind = 'money');
  }
  if ((m = t.match(/^\[(body|health|home|people|mind|memory|world)\]/))) return (e.kind = m[1]);
  if ((m = t.match(/^· .+? pays rent ¥([\d,]+)/))) { e.amount = n0(m[1]); return (e.kind = 'rent'); }
  if ((m = t.match(/^· .+? rides the scooter from (.+?) to (.+?) \((\d+) min\)/))) { e.from = m[1]; e.to = m[2]; e.mins = +m[3]; return (e.kind = 'scooter'); }
  if (t.startsWith('[genesis]')) return (e.kind = 'system');
  if (t.startsWith('story so far:')) return (e.kind = 'story');
  if ((m = t.match(/^· .+? arrives at (.+?)(?: \((\d+) min on the way\))?$/))) { e.place = m[1]; e.mins = m[2] ? +m[2] : null; return (e.kind = 'arrive'); }
  if ((m = t.match(/^· .+? takes the (.+?) from (.+?) to (.+?) \(¥(\d+)\)/))) { e.line = m[1]; e.from = m[2]; e.to = m[3]; e.amount = +m[4]; return (e.kind = 'tram'); }
  if ((m = t.match(/^· .+? pays ¥([\d,]+) at (.+)$/))) { e.amount = n0(m[1]); e.place = m[2]; return (e.kind = 'pay'); }
  if ((m = t.match(/^· .+? ends the shift \(earned ¥([\d,]+)\)/))) { e.amount = n0(m[1]); return (e.kind = 'earn'); }
  if ((m = t.match(/^· .+? starts talking with (.+)$/))) { e.person = m[1]; e.start = true; return (e.kind = 'talk'); }
  if ((m = t.match(/^· .+? and (.+?) part(?: \((.+)\))?$/))) { e.person = m[1]; return (e.kind = 'talk'); }
  if ((m = t.match(/^· .+? looks around "(.+?)"/))) { e.project = m[1]; return (e.kind = 'project'); }
  // the new visible actions (home, economy, social modules)
  if ((m = t.match(/^· .+? cooks (.+?) at home(?: \((\d+) min\))?/))) { e.dish = m[1]; e.mins = m[2] ? +m[2] : null; return (e.kind = 'cook'); }
  if ((m = t.match(/^· .+? buys (.+) at (.+?) \(¥([\d,]+)\)/))) { e.items = m[1]; e.place = m[2]; e.amount = n0(m[3]); return (e.kind = 'buy'); }
  if ((m = t.match(/^· .+? fills the scooter with ([\d.]+) L of petrol \(¥([\d,]+)\)/))) { e.place = 'Petrol'; e.litres = +m[1]; e.amount = n0(m[2]); return (e.kind = 'buy'); }
  if (/^· .+? (takes the .+? rubbish out|puts a load of washing|hangs the washing|brings the washing|cleans|washes the dishes|does the dishes)/.test(t)) return (e.kind = 'chore');
  if ((m = t.match(/^· .+? talks on the phone with (.+?)(?: \((\d+) min\))?$/))) { e.person = m[1]; e.call = true; return (e.kind = 'call'); }
  if ((m = t.match(/^· .+? calls ([A-Z][^:(]+?)(?:[:(]|$)/))) { e.person = m[1].trim(); e.call = true; return (e.kind = 'call'); }
  if ((m = t.match(/^· .+? meets (.+?) for (.+?) at (.+)$/))) { e.people = m[1].split(/ and |, /).map((s) => s.trim()).filter(Boolean); e.person = e.people[0]; e.what = m[2]; e.place = m[3]; return (e.kind = 'call'); }
  if (/^· .+? phones /.test(t)) return (e.kind = 'call');
  if (/^· .+? (borrows|finishes|returns) /.test(t)) return (e.kind = 'read');
  if (/^· an ambulance /.test(t)) return (e.kind = 'health');
  if (/^· .+? (checks the mailbox|gets his payslip)/.test(t)) return (e.kind = 'money');
  if (t.startsWith('· ')) return (e.kind = 'other');
  if ((m = t.match(/^(.+?) reflects: “/))) return (e.kind = 'reflect');
  if ((m = t.match(/^(.+?) thinks: “/))) return (e.kind = 'thought');
  if (t.includes(' — while away (')) { const w = t.match(/\[wallet ¥([\d,]+)\]/); if (w) e.wallet = n0(w[1]); return (e.kind = 'away'); }
  if ((m = t.match(/^(.+?) plans the day(?: \(([^)]+)\))?/))) { e.mood = m[2] || null; return (e.kind = 'plan'); }
  if ((m = t.match(/^([^:“]+?)(?: → ([^:“]+?))?: “/))) { e.speaker = m[1]; e.to = m[2] || null; return (e.kind = 'speech'); }
  if ((m = t.match(/^(.+?) looks around "(.+?)" for ([\d.]+) h/))) { e.project = m[2]; e.hours = +m[3]; e.act = 'project'; e.planned = /\[plan\]$/.test(t); return (e.kind = 'decide'); }
  if (t.startsWith(me + ' ') || /^[A-Z][^ ]+ [A-Z][^ ]+ (goes|heads|sits|browses|grabs|walks|climbs|stays|falls|gets)/.test(t)) {
    const h = t.match(/ for ([\d.]+) h\b/); e.hours = h ? +h[1] : null;
    e.act = actOf(t); const p = t.match(/ at ([A-Z][^(·]+?) for [\d.]+ h/); if (p) e.place = p[1].trim();
    e.planned = /\[plan\]$/.test(t);
    return (e.kind = 'decide');
  }
  return (e.kind = 'other');
}
export const ACTS = [
  ['work', /heads to work|goes to work|back to work/], ['sleep', /goes to bed|falls asleep|goes to sleep/], ['home', /goes home/], ['eat', /goes to eat|grabs street food|eat at|gets a bite/],
  ['cafe', /gets a coffee|coffee at|café/], ['bench', /sits on a bench/], ['river', /sits by the river|riverside/], ['shrine', /climbs to the shrine|shrine/], ['park', /walks in the park|park/],
  ['shop', /browses/], ['square', /square/], ['beach', /beach|sea/], ['garden', /garden|koi/], ['stay', /stays put/], ['project', /looks around/],
];
export function actOf(t) { for (const [k, re] of ACTS) if (re.test(t)) return k; return 'other'; }
export const ACT_COLOR = { work: '#3a6ea5', home: '#8c6d3f', sleep: '#4a4e6e', eat: '#c8432b', cafe: '#a0743a', bench: '#5d8a3a', river: '#2f7d78', shrine: '#b8452f', park: '#6c9a3f', shop: '#d9a521', square: '#9a5fb0', beach: '#3f8fb0', garden: '#4f9a6a', stay: '#8a7b6a', project: '#3f8a7a', other: '#a89a88' };
export const ACT_LABEL = { work: 'Work', home: 'Home', sleep: 'Sleep', eat: 'Eating out', cafe: 'Café', bench: 'Bench', river: 'River', shrine: 'Shrine', park: 'Park', shop: 'Shopping', square: 'Square', beach: 'Beach', garden: 'Garden', stay: 'Stays put', project: 'Projects', other: 'Other' };
export function actOfPlan(d) { d = String(d || ''); if (d.startsWith('eat')) return 'eat'; if (d.startsWith('cafe')) return 'cafe'; if (d.startsWith('shop')) return 'shop'; return ACT_COLOR[d] ? d : d === 'visit' ? 'project' : 'other'; }

const HEAD = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \| ([A-Za-z-]{3}) ([\d-]{2}):([\d-]{2}) \| (.*)$/;
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export function parseChunk(text, fresh) {
  const lines = text.split('\n'), out = [];
  for (const line of lines) {
    if (!line) continue;
    const m = line.match(HEAD);
    if (!m) { const last = out[out.length - 1] || L.entries[L.entries.length - 1]; if (last) { last.text += '\n' + line.trim(); last.lc = last.text.toLowerCase(); } continue; }
    const e = { i: L.entries.length + out.length, wall: m[1], ts: Date.parse(m[1].replace(' ', 'T') + 'Z'), game: `${m[2]} ${m[3]}:${m[4]}`, dow: WD[m[2]], gh: /\d/.test(m[3]) ? +m[3] + +m[4] / 60 : null, text: m[5], fresh };
    classify(e); e.lc = e.text.toLowerCase(); out.push(e);
  }
  return out;
}

/**
 * Game time for every log line (the same rule as server/life/memory/backfill.mjs): after the server took over, game time is
 * linear in wall time (anchored on the live presence clock, wall-stamp time zone detected by agreement with the stamps);
 * before that (browser-tab days) walk forward taking the first time that matches the stamp's weekday and HH:MM.
 */
const CLK = { off: null, prev: null, done: 0 };
function linearT(e) { const p = S.presence; if (!p) return null; const c = p.clock; return c.gameTime - (c.serverNow - (e.ts - CLK.off * 60000)) / 1000 / (c.secondsPerHour || 30); }
function agrees(e, t) { if (t == null || e.gh == null) return false; const h = ((t % 24) + 24) % 24; let d = (h - e.gh) * 60; d = ((d % 1440) + 1440 + 720) % 1440 - 720; return Math.abs(d) <= 3 && (Math.floor((t + d / 60) / 24) + 1) % 7 === e.dow; }
export function assignGameTimes() {
  const E = L.entries; if (!S.presence || !E.length) return;
  if (CLK.off == null) {
    const sample = []; for (let i = Math.floor(E.length / 2); i < E.length; i += Math.max(1, Math.floor(E.length / 800))) sample.push(E[i]);
    let best = -1, bo = 0;
    for (const o of [0, ...Array.from({ length: 56 }, (_, k) => (k % 2 ? 1 : -1) * 30 * Math.ceil((k + 1) / 2))]) {
      CLK.off = o; let ok = 0; for (const e of sample) if (agrees(e, linearT(e))) ok++;
      if (ok > best) { best = ok; bo = o; }
    }
    CLK.off = bo; CLK.prev = Number.isFinite(S.mind?.born) ? S.mind.born : null;
  }
  for (let i = CLK.done; i < E.length; i++) {
    const e = E[i], lt = linearT(e);
    let t;
    if (agrees(e, lt)) t = lt;
    else if (e.gh == null) t = CLK.prev ?? lt;
    else {
      const weekPos = ((e.dow + 6) % 7) * 24 + e.gh;
      if (CLK.prev == null) t = weekPos;
      else { const base = CLK.prev - 0.25, cur = ((base % 168) + 168) % 168; t = base + ((weekPos - cur + 168) % 168); }
    }
    e.t = t; e.day = dayOf(t); CLK.prev = t;
  }
  CLK.done = E.length;
}
export const entryDate = (e) => (e.day ? dateOfDay(e.day) : null);

export async function fetchLog(progress) {
  for (;;) {
    const r = await fetch(`${API}/api/brain/logfile?from=${L.bytes}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('log ' + r.status);
    L.size = +r.headers.get('x-log-size') || 0; const end = +r.headers.get('x-log-end') || L.size;
    const buf = await r.arrayBuffer();
    if (end < L.bytes) { L.bytes = 0; L.entries = []; L.rest = ''; CLK.done = 0; CLK.off = null; continue; } // the file was replaced: read again
    L.bytes = end;
    const text = L.rest + L.dec.decode(buf, { stream: true });
    const cut = text.lastIndexOf('\n'); L.rest = cut < 0 ? text : text.slice(cut + 1);
    const got = cut < 0 ? [] : parseChunk(text.slice(0, cut), !progress);
    if (got.length) L.entries.push(...got);
    if (progress) progress(L.bytes / Math.max(1, L.size));
    if (L.bytes >= L.size) { assignGameTimes(); return got; }
  }
}

// ============================================================== Persistent Life: /api/brain/life (observe() of every module)
export const ALL_PARTS = ['body', 'home', 'economy', 'social', 'psyche', 'memory', 'wander', 'world'];
export async function fetchLife(parts = ALL_PARTS) {
  try {
    const r = await getJSON(`/api/brain/life?parts=${parts.join(',')}`);
    S.life = r; S.lifeOk = true; S.lifeAt = Date.now();
    for (const [k, v] of Object.entries(r.parts || {})) if (v) S.parts[k] = v;
    return r;
  } catch (e) { if (e.status === 404 || e.status === 501) S.lifeOk = false; else if (S.lifeOk == null) S.lifeOk = false; return null; }
}

// ============================================================== the event store (/api/brain/events), kept in memory
export const EV = { list: [], byId: new Map(), rev: new Map(), lastSeq: 0, ok: null, types: new Map(), cap: 120000 };
const seqOf = (e) => e.seq ?? (+String(e.id || '').split('-').pop() || 0);
function indexEv(e) {
  if (EV.byId.has(e.id)) return false;
  EV.list.push(e); EV.byId.set(e.id, e); EV.types.set(e.type, (EV.types.get(e.type) || 0) + 1);
  for (const c of e.causes || []) if (typeof c === 'string') { let a = EV.rev.get(c); if (!a) EV.rev.set(c, (a = [])); a.push(e.id); }
  return true;
}
export async function fetchEvents({ max = 20 } = {}) {
  const fresh = [];
  try {
    for (let i = 0; i < max; i++) {
      const r = await getJSON(`/api/brain/events?since=${EV.lastSeq}&limit=2000`);
      EV.ok = true;
      const got = r.events || [];
      for (const e of got) if (indexEv(e)) fresh.push(e);
      const ls = Number.isFinite(+r.lastSeq) ? +r.lastSeq : got.length ? seqOf(got.at(-1)) : EV.lastSeq;
      if (ls <= EV.lastSeq || got.length < 2000) { EV.lastSeq = Math.max(EV.lastSeq, ls); break; }
      EV.lastSeq = ls;
    }
    if (EV.list.length > EV.cap) { const drop = EV.list.splice(0, EV.list.length - EV.cap); for (const e of drop) EV.byId.delete(e.id); }
  } catch (e) { if (EV.ok == null) EV.ok = false; }
  return fresh;
}
export const evOf = (type) => EV.list.filter((e) => (Array.isArray(type) ? type.includes(e.type) : e.type === type));
export async function fetchChain(id, depth = 3) {
  try { return await getJSON(`/api/brain/chain?id=${encodeURIComponent(id)}&depth=${depth}`); } catch { return localChain(id, depth); }
}
/** Same walk as core/events.chain(), over the events loaded here (used when /api/brain/chain is unavailable). */
export function localChain(id, depth = 3) {
  const root = EV.byId.get(id); if (!root) return null;
  const brief = (ev) => ({ id: ev.id, type: ev.type, t: ev.t, text: ev.text, place: ev.place, actors: ev.actors });
  const up = (ev, d, seen) => (ev.causes || []).map((c) => { if (typeof c !== 'string') return c; if (seen.has(c)) return { id: c, cycle: true }; const ce = EV.byId.get(c); if (!ce) return { id: c, missing: true }; const n = brief(ce); if (d > 1) n.causes = up(ce, d - 1, new Set([...seen, c])); return n; });
  const down = (ev, d, seen) => (EV.rev.get(ev.id) || []).map((x) => { if (seen.has(x)) return { id: x, cycle: true }; const ee = EV.byId.get(x); if (!ee) return { id: x, missing: true }; const n = brief(ee); if (d > 1) n.effects = down(ee, d - 1, new Set([...seen, x])); return n; });
  return { event: root, causes: up(root, depth, new Set([root.id])), effects: down(root, depth, new Set([root.id])), local: true };
}
export async function searchMemory(q, k = 12) { const r = await getJSON(`/api/brain/memory/search?q=${encodeURIComponent(q)}&k=${k}`); return Array.isArray(r) ? r : r.results || r.items || []; }

export async function getArchive() { try { S.archive = (await getJSON('/api/brain/archive')).items || []; } catch { S.archive ||= []; } }
