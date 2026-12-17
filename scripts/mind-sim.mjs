#!/usr/bin/env node
// Node harness for src/mind/Mind.js: a mock Body (fake clock, a tiny fake town, a few named townspeople) and
// either a canned fake LLM (--dry, default) or a direct Groq client (--real, reads GROQ_API_KEYS from .env).
//
//   node scripts/mind-sim.mjs                     dry run, ~1 game day, assertions
//   node scripts/mind-sim.mjs --dry --days 3      dry, three days (budget, compaction, reflection)
//   node scripts/mind-sim.mjs --real --days 1     real Groq calls (hard cap 40 calls for the whole run)
//   options: --seed N  --chaos (dry: junk / invalid / failures / exhaustion)  --quiet  --max-calls N
//
// Time: the mock town runs instantly while the Mind is idle, and in real time (1 game h = 30 s) while a
// request or a conversation is under way, so LLM latency costs game time just like in the browser.
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Mind } from '../src/mind/Mind.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const REAL = flag('real'), CHAOS = flag('chaos'), QUIET = flag('quiet');
const DAYS = +arg('days', 1), SEED = +arg('seed', 7), MAX_CALLS = +arg('max-calls', 40);

// ------------------------------------------------------------------ deterministic rng
let rs = SEED >>> 0 || 1;
const rnd = () => { rs ^= rs << 13; rs >>>= 0; rs ^= rs >>> 17; rs ^= rs << 5; rs >>>= 0; return rs / 4294967296; };

// ------------------------------------------------------------------ the fake town
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hhmm = (h) => { const m = Math.round((((h % 24) + 24) % 24) * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const PLACES = { // id → { label, kind, zone, cost?, open?: [from, to], where }
  home: { label: 'Go home and potter about', kind: 'home', zone: 'kita', where: 'home, Kita Residential' },
  sleep: { label: 'Go home and sleep', kind: 'sleep', zone: 'kita', where: 'home, Kita Residential' },
  work: { label: 'Go to work at Kissa Komorebi (shift 07:00–16:00)', kind: 'work', zone: 'shotengai', where: 'Kissa Komorebi, Shōtengai (Market District)' },
  'eat:Ramen Hoshi': { label: 'Eat at Ramen Hoshi', kind: 'eat', zone: 'shotengai', cost: 950, open: [10.5, 22.5], where: 'Ramen Hoshi, Shōtengai (Market District)' },
  'eat:Pan-ya Mugi': { label: 'Eat at Pan-ya Mugi', kind: 'eat', zone: 'shotengai', cost: 620, open: [10.5, 22.5], where: 'Pan-ya Mugi, Shōtengai (Market District)' },
  'eat:Izakaya Tsuki': { label: 'Eat at Izakaya Tsuki', kind: 'eat', zone: 'shotengai', cost: 1380, open: [10.5, 22.5], where: 'Izakaya Tsuki, Shōtengai (Market District)' },
  'cafe:Kissa Komorebi': { label: 'Sit down as a customer at Kissa Komorebi', kind: 'cafe', zone: 'shotengai', cost: 470, open: [7, 20], where: 'Kissa Komorebi, Shōtengai (Market District)' },
  'cafe:Tea Shop Hōji': { label: 'Coffee at Tea Shop Hōji', kind: 'cafe', zone: 'shotengai', cost: 560, open: [7, 20], where: 'Tea Shop Hōji, Shōtengai (Market District)' },
  'shop:Hon-ya Shiori': { label: 'Browse Hon-ya Shiori', kind: 'shop', zone: 'shotengai', cost: 1200, open: [9.5, 20.5], where: 'Hon-ya Shiori, Shōtengai (Market District)' },
  'shop:Hana Florist': { label: 'Browse Hana Florist', kind: 'shop', zone: 'shotengai', cost: 800, open: [9.5, 20.5], where: 'Hana Florist, Shōtengai (Market District)' },
  yatai: { label: 'Street food at a yatai stall', kind: 'yatai', zone: 'square', cost: 450, open: [10, 23], where: 'a street-food stall, Central Square' },
  bench: { label: 'Sit on a bench nearby', kind: 'bench', zone: 'here', where: 'a bench' },
  square: { label: 'Hang out in the central square', kind: 'square', zone: 'square', where: 'the central square, Central Square' },
  park: { label: 'Walk in Sakura Linear Park', kind: 'park', zone: 'park', where: 'Sakura Linear Park' },
  river: { label: 'Sit by the river', kind: 'river', zone: 'park', where: 'the riverside, Kawa River' },
  shrine: { label: 'Visit the shrine on the hill', kind: 'shrine', zone: 'shrine', where: 'the shrine on the hill, Shrine Hill & Garden' },
  beach: { label: 'Go to the beach', kind: 'beach', zone: 'beach', open: [9, 17.5], where: 'the beach' },
};
const BUILDINGS = [
  { name: 'tidepool-radio', district: 'Makers Row', description: 'A little workshop that builds shortwave radios from salvaged parts.' },
  { name: 'kumo-letters', district: 'Writers Lane', description: 'A tiny letterpress studio printing postcards of the island.' },
  { name: 'nightjar', district: 'Arcade Street', description: 'An arcade with old cabinet machines and a claw machine full of plush octopuses.' },
  { name: 'saltmarsh', district: 'Writers Lane', description: 'A bookbinder who repairs old diaries.' },
];
const ZONE_DIST = { kita: { kita: 1, shotengai: 9, square: 12, park: 14, shrine: 22, beach: 35 }, shotengai: { kita: 9, shotengai: 2, square: 5, park: 8, shrine: 15, beach: 28 },
  square: { kita: 12, shotengai: 5, square: 1, park: 4, shrine: 14, beach: 25 }, park: { kita: 14, shotengai: 8, square: 4, park: 2, shrine: 10, beach: 20 },
  shrine: { kita: 22, shotengai: 15, square: 14, park: 10, shrine: 1, beach: 26 }, beach: { kita: 35, shotengai: 28, square: 25, park: 20, shrine: 26, beach: 2 }, building: { kita: 14, shotengai: 10, square: 10, park: 12, shrine: 18, beach: 25 } };
const NPCS = [
  { id: 11, name: 'Kenji Sato', occupation: 'Café staff', personality: 'Sociable', home: 'Kita Residential', at: (h, dow) => (dow !== 0 && h >= 7 && h < 16 ? 'work' : h >= 18 && h < 20 ? 'eat:Izakaya Tsuki' : null), doing: 'working' },
  { id: 12, name: 'Mei Takahashi', occupation: 'Cook', personality: 'Foodie', home: 'Minami Residential', at: (h) => (h >= 10.5 && h < 21 ? 'eat:Ramen Hoshi' : null), doing: 'cooking' },
  { id: 13, name: 'Omar Haddad', occupation: 'Visitor', personality: 'Curious shopper', home: 'Ekimae', at: (h) => (h >= 9 && h < 12 ? 'square' : h >= 12 && h < 15 ? 'park' : h >= 15 && h < 19 ? 'river' : null), doing: 'wandering' },
  { id: 14, name: 'Fumiko Inoue', occupation: 'Retiree', personality: 'Quiet', home: 'Kita Residential', at: (h) => (h >= 6 && h < 9 ? 'shrine' : h >= 9 && h < 11 ? 'cafe:Kissa Komorebi' : h >= 14 && h < 17 ? 'park' : null), doing: 'taking it slow' },
  { id: 15, name: 'Riku Mori', occupation: 'Student', personality: 'Active', home: 'Minami Residential', at: (h, dow) => (h >= 16 && h < 19 ? 'square' : h >= 19 && h < 21 ? 'yatai' : null), doing: 'hanging out' },
  { id: 16, name: 'Lena Vogel', occupation: 'Shopkeeper', personality: 'Sociable', home: 'Shōtengai', at: (h) => (h >= 9.5 && h < 19 ? 'shop:Hon-ya Shiori' : null), doing: 'minding the shop' },
];
const PAID = new Set(['eat', 'cafe', 'shop', 'yatai']);
const OUTDOOR_STAY = new Set(['yatai', 'bench', 'square', 'park', 'river', 'shrine', 'beach', 'stroll', 'work']);

class MockBody {
  constructor(t0, log) {
    this.t = t0; this.log = log;
    this.place = 'sleep'; this.zone = 'kita'; this.state = 'activity'; this.kind = 'sleep'; this.until = t0 + 0.5; this.arriveAt = 0; this.goal = { id: 'sleep', kind: 'sleep' };
    this.needs = { hunger: 0.3, energy: 0.5, social: 0.35, fun: 0.3 };
    this.mind = null; this.chat = null; this.pauses = 0; this.forced = null; this.workAcc = 0; this.talkT = 0.15;
    this.bubbles = []; this.events = []; this.acts = []; this.invalid = []; this.teleports = [];
    this.weather = 'clear'; this.name = 'New resident';
  }
  get day() { return Math.floor(this.t / 24) + 1; }
  get hour() { return this.t - (this.day - 1) * 24; }
  clock() {
    const h = this.hour, dow = this.day % 7;
    return { gameTime: this.t, day: this.day, dow, dayName: DAY_NAMES[dow], hour: h, timeStr: hhmm(h), weather: this.weather, daylight: h < 5 || h >= 21 ? 'night' : h < 11 ? 'morning' : h < 14 ? 'noon' : h < 18 ? 'afternoon' : 'evening' };
  }
  self() { return { name: this.name, home: 'a small house in Kita Residential (north-west of the station)', job: { title: 'Café staff', place: 'Kissa Komorebi', where: 'the shōtengai market street', shift: [7, 16], daysOff: [0, 3], wagePerHour: 1100 }, look: 'character-female-c' }; }
  whereText() { const p = PLACES[this.place] || (this.place?.startsWith('visit:') ? { where: `${this.place.slice(6)}, Writers Lane` } : null); return p?.where || 'Kita Residential'; }
  npcsHere() {
    const h = this.hour, dow = this.day % 7;
    return NPCS.filter((n) => { const at = n.at(h, dow); return at && (at === this.place || (at === 'work' && this.place === 'cafe:Kissa Komorebi') || (at === 'cafe:Kissa Komorebi' && this.place === 'work')); });
  }
  perceive() {
    const nearby = this.state === 'activity' && this.kind !== 'sleep' && this.kind !== 'home' ? this.npcsHere().map((n, i) => ({ id: n.id, name: n.name, occupation: n.occupation, doing: n.doing, dist: 2 + i, known: !!this.mind?.knows(n.id) })) : [];
    const sights = []; if (this.weather === 'rain') sights.push('rain, umbrellas everywhere');
    if (this.hour > 17.6 && this.hour < 18.8 && this.weather !== 'rain') sights.push('the sky turning gold');
    if (this.place === 'square') sights.push('a tram waiting at Kōen');
    const doing = this.chat ? `talking with ${this.chat.npc.name}` : this.state === 'walking' ? `walking to ${this.goal?.id}` : `${this.kind} — ${this.whereText()}`;
    return { where: this.whereText(), doing, state: this.state, busy: this.busy(), needs: { ...this.needs }, nearby, sights };
  }
  options() {
    const h = this.hour, out = [];
    for (const [id, p] of Object.entries(PLACES)) {
      if (p.open && !(h >= p.open[0] && h < p.open[1])) continue;
      const label = id === 'work' && [0, 3].includes(this.day % 7) ? "Go to Kissa Komorebi (it's your day off)" : p.label;
      out.push({ id, label, minutes: id === 'bench' ? 1 : ZONE_DIST[this.zone]?.[p.zone] ?? 10, cost: p.cost || 0, kind: p.kind });
    }
    out.push({ id: 'stay', label: 'Carry on with what you are doing', minutes: 0, cost: 0, kind: 'stay' });
    const s = Math.floor(this.t);
    for (let k = 0; k < 2; k++) { const b = BUILDINGS[(s + k) % BUILDINGS.length]; out.push({ id: `visit:${b.name}`, label: `Look around "${b.name}" (${b.district})`, minutes: ZONE_DIST.building[this.zone] ?? 10, cost: 0, kind: 'visit' }); }
    return out;
  }
  validId(id) {
    if (this.options().some((o) => o.id === id)) return true;
    const [k, name] = String(id).split(':');
    return (k === 'eat' || k === 'cafe' || k === 'shop') && !!PLACES[id] && !!name; // a known place a bit further away (open hours are checked by the caller's options)
  }
  act(a) { if (!this.validId(a.id)) return false; this.forced = a; if (this.chat) this.endChat('left'); this.state = 'idle'; return true; }
  busy() { return this.state === 'walking' || !!this.chat || this.t < this.until; }
  readBuilding(name) { return BUILDINGS.find((b) => b.name === name) || null; }
  npc(id) { const n = NPCS.find((x) => x.id === id); return n ? { id: n.id, name: n.name, occupation: n.occupation, personality: n.personality, doing: n.doing, home: n.home } : null; }
  startChat(id) {
    const n = NPCS.find((x) => x.id === id); if (!n || this.chat) return false;
    this.chat = { npc: n, until: this.t + 1.2 }; this.emit({ type: 'chatStart', with: id, name: n.name, text: `started talking with ${n.name}` }); return true;
  }
  say(who, text) { const name = who === 'me' ? this.mind?.name || 'me' : this.npc(who)?.name; this.bubbles.push({ t: this.t, who: name, text }); if (!QUIET) console.log(`      💬 ${name}: ${text}`); if (String(text).length > 92) this.invalid.push(`long bubble: ${text}`); return true; }
  endChat(reason = 'done') { const c = this.chat; if (!c) return; this.chat = null; this.emit({ type: 'chatEnd', with: c.npc.id, name: c.npc.name, reason, text: 'stopped talking' }); }
  teleport(place) { this.teleports.push(place); const id = PLACES[place] ? place : 'home'; this.place = id; this.zone = PLACES[id].zone; this.kind = PLACES[id].kind; this.state = 'activity'; this.until = this.t + (id === 'sleep' ? 3 : 1); this.goal = { id, kind: this.kind }; return true; }
  setNeeds(n) { for (const k of Object.keys(this.needs)) if (Number.isFinite(n?.[k])) this.needs[k] = Math.max(0, Math.min(1, n[k])); }
  emit(ev) { this.events.push({ t: this.t, ...ev }); try { this.mind?.onEvent(ev); } catch (e) { this.invalid.push(`onEvent threw ${e}`); } }

  // ---- the sim side
  next() {
    let a = this.forced; this.forced = null;
    if (!a) { try { a = this.mind.nextAction(); } catch (e) { this.invalid.push(`nextAction threw ${e}`); a = null; } }
    if (a) {
      if (!this.validId(a.id)) { this.invalid.push(`invalid id ${a.id} at ${hhmm(this.hour)}`); a = null; }
      else if (!(a.hours > 0 && a.hours <= 12)) { this.invalid.push(`bad hours ${a.hours} for ${a.id}`); a = null; }
    }
    if (!a) {
      if (++this.pauses > 3) { this.pauses = 0; this.emit({ type: 'habit', text: 'fell back on routine' }); a = { id: this.hour > 21 || this.hour < 6 ? 'sleep' : 'home', hours: 0.5 }; this.acts.push({ t: this.t, ...a, habit: true }); }
      else { this.kind = 'think'; this.state = 'activity'; this.until = this.t + 0.08; return; }
    } else { this.pauses = 0; this.acts.push({ t: this.t, ...a }); }
    let id = a.id; if (id === 'stay') id = this.place;
    const p = PLACES[id] || { kind: id.split(':')[0], zone: 'building' };
    const minutes = id === this.place ? 0 : id === 'bench' ? 1 : ZONE_DIST[this.zone]?.[p.zone] ?? 12;
    let hours = a.hours;
    if (p.kind === 'sleep') { const wake = a.wakeAt ?? 6.2; const h = this.hour; hours = hours > 1 ? hours : h < wake ? wake - h : 24 - h + wake; }
    if (p.kind === 'work') { const left = this.hour < 16 ? 16 - Math.max(this.hour, 7) : hours; hours = Math.max(0.3, Math.min(hours, left || hours)); }
    hours = Math.min(hours, { eat: 2, cafe: 2, shop: 1, yatai: 0.8, visit: 1 }[p.kind] ?? 12);
    this.goal = { id, kind: p.kind, hours, cost: p.cost || 0 };
    if (minutes > 0) { this.state = 'walking'; this.arriveAt = this.t + minutes / 60; if (minutes > 10) this.emit({ type: 'boarded', line: 'tram 1', from: 'Shōtengai', to: 'somewhere', cost: 180, text: 'took the tram (¥180)' }); }
    else this.begin();
  }
  begin() {
    const g = this.goal; this.place = g.id; this.zone = PLACES[g.id]?.zone || 'building'; this.kind = g.kind === 'visit' ? 'stroll' : g.kind; this.state = 'activity'; this.until = this.t + g.hours;
    if (PAID.has(g.kind) && g.cost) this.emit({ type: 'paid', amount: g.cost, kind: g.kind, place: this.whereText(), text: `paid ¥${g.cost}` });
    this.emit({ type: 'activityStart', kind: this.kind, id: g.id, place: this.whereText().split(',')[0], cost: g.cost || 0, text: `${this.kind} — ${this.whereText()}` });
    if (g.kind === 'visit') { const info = this.readBuilding(g.id.slice(6)); if (info) this.emit({ type: 'read', project: info, text: `looked around ${info.name}` }); }
  }
  tick(dh) {
    this.t += dh;
    const n = this.needs;
    n.hunger = Math.min(1, n.hunger + dh * 0.09); n.energy = Math.max(0, n.energy - dh * 0.045); n.social = Math.min(1, n.social + dh * 0.07 * 1.3); n.fun = Math.min(1, n.fun + dh * 0.06);
    const k = this.chat ? 'chat' : this.state === 'activity' ? this.kind : null;
    if (k === 'eat' || k === 'yatai') n.hunger = Math.max(0, n.hunger - dh * 1.6);
    if (k === 'sleep') n.energy = Math.min(1, n.energy + dh * 0.14);
    if (k === 'bench' || k === 'home') n.energy = Math.min(1, n.energy + dh * (k === 'bench' ? 0.3 : 0.08));
    if (k === 'cafe' || k === 'square' || k === 'chat' || k === 'work') n.social = Math.max(0, n.social - dh * (k === 'work' ? 0.25 : 1.2));
    if (['park', 'shrine', 'river', 'shop', 'beach', 'stroll'].includes(k)) n.fun = Math.max(0, n.fun - dh * 1.1);
    // weather: a rain shower in the early afternoon of the first full day
    const h = this.hour, d = this.day;
    this.weather = d === 2 && h >= 16.4 && h < 18 ? 'rain' : d === 3 && h >= 9 && h < 11 ? 'rain' : h >= 18 && h < 20 ? 'cloudy' : 'clear';
    if (this.chat) { if (this.t > this.chat.until) this.endChat('timeout'); return; }
    if (this.state === 'walking' && this.t >= this.arriveAt) { this.emit({ type: 'arrived', place: this.goal.id, text: `arrived at ${this.goal.id}` }); this.begin(); }
    if (this.kind === 'work' && this.state === 'activity') { this.workAcc += dh; if (this.workAcc >= 0.5) { const hh = this.workAcc; this.workAcc = 0; this.emit({ type: 'earned', amount: Math.round(hh * 1100), hours: hh, text: 'earned' }); } }
    if (this.state === 'activity' && this.t >= this.until) { if (this.kind !== 'think') this.emit({ type: 'activityEnd', kind: this.kind, place: this.whereText(), text: 'finished' }); this.state = 'idle'; }
    if (this.state === 'idle') this.next();
    // conversations (the Body asks every ~25 real s ≈ 0.2 game h while the resident stands somewhere)
    if ((this.talkT -= dh) <= 0) {
      this.talkT = 0.2 * (0.7 + rnd() * 0.6);
      if (this.state === 'activity' && this.kind !== 'think') {
        const near = this.perceive().nearby.filter((x) => x.dist < 4);
        if (near.length) { const id = this.mind.maybeTalk(near); if (id != null && !this.chat) this.startChat(id); }
      }
    }
  }
}

// ------------------------------------------------------------------ LLM clients
function loadKeys() {
  const f = path.join(ROOT, '.env'); if (!existsSync(f)) return [];
  const m = readFileSync(f, 'utf8').match(/^\s*GROQ_API_KEYS\s*=\s*(.+)$/m);
  return m ? m[1].trim().replace(/^["']|["']$/g, '').split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function makeGroq(stats) {
  const keys = loadKeys();
  if (!keys.length) throw new Error('no GROQ_API_KEYS in .env');
  console.log(`[groq] ${keys.length} keys loaded`);
  const MODELS = { small: 'openai/gpt-oss-20b', big: 'openai/gpt-oss-120b' };
  const cool = new Map(); let rr = 0;
  return {
    log: (line) => stats.lifeLog.push(line),
    async budget() { return { small: { remaining: 900, limit: 1200 }, big: { remaining: 900, limit: 1200 } }; },
    async chat({ tier = 'small', messages, maxTokens = 700, temperature = 0.8 }) {
      if (stats.calls >= MAX_CALLS) { stats.refused++; return { ok: false, error: 'harness call cap', exhausted: true, retryAfterMs: 3600000 }; }
      stats.calls++;
      const chars = messages.reduce((s, m) => s + m.content.length, 0);
      stats.promptChars.push(chars);
      { const t = (messages[messages.length - 1].content.match(/## Task: ([^\n(]+)/) || [])[1]?.trim() || (/Create the person/.test(messages[1]?.content) ? 'identity' : 'npc'); stats.samples[t] ||= messages; }
      const model = MODELS[tier] || MODELS.small;
      for (let attempt = 0; attempt < keys.length; attempt++) {
        const ki = (rr++) % keys.length; if ((cool.get(ki) || 0) > Date.now()) continue;
        const t0 = Date.now();
        try {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[ki]}` },
            body: JSON.stringify({ model, messages, max_completion_tokens: maxTokens, temperature, reasoning_effort: 'low', response_format: { type: 'json_object' } }),
            signal: AbortSignal.timeout(30000),
          });
          const data = await res.json().catch(() => null);
          if (res.status === 429) { const ra = +(res.headers.get('retry-after') || 30); cool.set(ki, Date.now() + ra * 1000); continue; }
          if (!res.ok) { stats.errors.push(`${res.status} ${data?.error?.message?.slice(0, 120) || ''}`); return { ok: false, error: `HTTP ${res.status}`, retryAfterMs: 5000 }; }
          const content = String(data?.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
          let json = null; try { json = JSON.parse(content); } catch { const a = content.indexOf('{'), b = content.lastIndexOf('}'); if (a >= 0 && b > a) try { json = JSON.parse(content.slice(a, b + 1)); } catch { /* junk */ } }
          stats.usage.push({ tier, ms: Date.now() - t0, prompt: data?.usage?.prompt_tokens, completion: data?.usage?.completion_tokens, chars });
          return { ok: true, content, json, model, key: `k${ki + 1}`, usage: data?.usage };
        } catch (e) { stats.errors.push(String(e?.message || e)); return { ok: false, error: String(e?.message || e) }; }
      }
      return { ok: false, error: 'all keys cooling', retryAfterMs: 30000 };
    },
  };
}

function makeFake(stats) {
  const task = (messages) => (messages[messages.length - 1].content.match(/## Task: ([^\n(]+)/) || [])[1]?.trim() || (/Create the person/.test(messages[1]?.content) ? 'identity' : 'npc');
  return {
    log: (line) => stats.lifeLog.push(line),
    async budget() { return { small: { remaining: 800, limit: 1200 }, big: { remaining: 800, limit: 1200 } }; },
    async chat({ tier, messages }) {
      await new Promise((r) => setTimeout(r, 5));
      stats.calls++;
      const chars = messages.reduce((s, m) => s + m.content.length, 0); stats.promptChars.push(chars);
      const t = task(messages); stats.tasks[t] = (stats.tasks[t] || 0) + 1;
      stats.samples[t] ||= messages;
      if (CHAOS) {
        const r = rnd();
        if (r < 0.06) return { ok: false, error: 'HTTP 502' };
        if (r < 0.1) return { ok: true, content: 'Sure! Here is my answer: I think I will go eat', json: null };
        if (stats.calls === 9) return { ok: false, error: 'rate limited', retryAfterMs: 4000 };
        if (stats.calls === 23) return { ok: false, error: 'exhausted', exhausted: true, retryAfterMs: 90000 };
      }
      const opt = (re) => (messages[1].content.match(re) || [])[1];
      let json;
      if (t === 'identity') json = { name: 'Tomoe Kurosawa', gender: 'female', age: 29, pronouns: 'she/her', origin: 'Hakodate', personality: 'Dry wit, soft heart. Quietly competitive about latte art.', background: 'Grew up near the Hakodate morning market. Worked in a Sapporo office for five years, then quit and came to Everland on a whim.', likes: ['the smell of roasting beans', 'old jazz records', 'the sea at dusk', 'tamagoyaki'], dislikes: ['crowded trams', 'cold coffee', 'being rushed'], quirks: ['names the café plants', 'counts change twice'], speaking_style: 'short sentences, teasing', beliefs: ['I do better with routine.', 'Kindness is mostly attention.'], goals: [{ text: 'Save ¥80,000 for a hand grinder and a trip home', why: 'Mum' }, { text: 'Learn to draw a decent tulip in latte art', why: 'pride' }], people: [{ name: 'Mum (Kazuko)', how: 'my mother in Hakodate', feeling: 4, notes: 'calls on Sundays' }], wake_workday: '05:45', wake_dayoff: '08:15', bedtime: '23:00', first_thought: 'Another early one. At least the beans came in yesterday.' };
      else if (t.startsWith('plan')) json = { thought: 'Tram, beans, people. Okay.', mood: 'sleepy', focus: 'practise tulips', blocks: CHAOS && rnd() < 0.3 ? [{ from: 'whenever', do: 'fly to the moon' }] : [
        { from: '06:00', to: '06:35', do: 'home', intent: 'coffee and toast', say: null }, { from: '06:35', to: '12:00', do: 'work', intent: 'morning rush' },
        { from: '12:00', to: '12:40', do: 'eat:Pan-ya Mugi', intent: 'cheap lunch', say: 'Melon pan, my old friend.' }, { from: '12:40', to: '16:00', do: 'work', intent: 'afternoon' },
        { from: '16:10', to: '17:30', do: 'park', intent: 'clear my head' }, { from: '17:30', to: '18:30', do: 'visit', intent: 'curious about the workshops' },
        { from: '18:30', to: '19:30', do: 'eat:Ramen Hoshi', intent: 'treat' }, { from: '19:30', to: '22:45', do: 'home', intent: 'records' }, { from: '23:00', to: '05:45', do: 'sleep', intent: 'bed' }] };
      else if (t.startsWith('what next')) {
        const ids = [...messages[1].content.matchAll(/^- (\S+(?::[^—\n]+?)?) — /gm)].map((m) => m[1].trim());
        const choice = CHAOS && rnd() < 0.2 ? 'eat:The Moon Diner' : ids.includes('home') && rnd() < 0.3 ? 'home' : ids[Math.floor(rnd() * ids.length)];
        json = { thought: 'Hm. That seems right.', choice, hours: 1, say: rnd() < 0.3 ? 'Right, let\'s go.' : null };
      } else if (t.startsWith('lying in bed')) json = { journal: 'Long shift but the tulip almost worked. Kenji laughed at me, kindly.', day_summary: 'A shift, a park walk, ramen.', insights: [{ text: 'I like the café more when I talk to people.', importance: 6 }], beliefs: ['I do better with routine.', 'Talking helps.'], goals: [{ text: 'Save ¥80,000 for a hand grinder and a trip home', status: 'active', progress: 12, next: 'skip the izakaya this week' }], people: [{ key: 'n11', name: 'Kenji Sato', how: 'coworker', feeling: 2, notes: 'teases me about foam' }], story: 'I came to Everland on a whim and found a job at Kissa Komorebi. I am learning the rhythm of the town.', tomorrow: 'Practise the tulip again.' };
      else if (t.startsWith('remember what I did')) json = { summary: 'Worked my shifts, went home, slept a lot.', moments: [{ when: 'Wed 14:00', text: 'Spent my day off at the river.', importance: 4 }], extra_spent: 1200, people: [], where_now: 'home', needs: { hunger: 0.5, energy: 0.6, social: 0.5, fun: 0.4 }, thought: 'Where did the days go?' };
      else if (t.startsWith('say something')) json = { thought: 'say hi', say: 'Morning! Busy one today, huh?' };
      else if (t.startsWith('reply')) json = { thought: 'nice', say: 'Ha, true. I should get back to it though.', feeling_change: 0.5, learned: 'They like old records too.' };
      else json = { say: CHAOS && rnd() < 0.2 ? 'As an AI language model I cannot' : 'Oh, hi! Yeah, it never stops today.' };
      return { ok: true, content: JSON.stringify(json), json, model: tier, key: 'fake' };
    },
  };
}

// ------------------------------------------------------------------ run
async function main() {
  const stats = { samples: {}, calls: 0, refused: 0, promptChars: [], usage: [], errors: [], tasks: {}, lifeLog: [] };
  const llm = REAL ? makeGroq(stats) : makeFake(stats);
  const START = 24 * 1 + 5.3; // day 2 (Tuesday, a work day) 05:18
  const body = new MockBody(START, stats.lifeLog);
  const virtualNow = () => Math.round(body.t * 30000) + 1e12; // real ms ≡ 30 s per game hour
  const mkMind = () => new Mind({ llm, body, opts: { rnd, now: virtualNow, sleepMs: (ms) => (REAL ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()), onLog: (l) => { if (!QUIET) console.log('  ' + l); } } });
  let mind = mkMind(); body.mind = mind;
  const t0 = Date.now();
  await mind.init(null, { realGapMs: 0, gameGapHours: 0 });
  console.log(`[sim] born: ${JSON.stringify(mind.profile())}`);
  assert(mind.profile()?.name, 'profile has a name');
  body.name = mind.name;

  const STEP = 0.1 / 30; // 0.1 real s
  const end = START + DAYS * 24;
  let lastDay = body.day;
  const busyMind = () => mind._inflight > 0 || mind._queued > 0 || mind._chat?.running;
  while (body.t < end) {
    const thinking = busyMind();
    body.tick(STEP);
    mind.update(0.1);
    if (thinking) await new Promise((r) => setTimeout(r, REAL ? 100 : 0)); // real time passes while the Mind waits on the model
    if (body.day !== lastDay) { lastDay = body.day; if (!QUIET) console.log(`[sim] ---- day ${body.day} (${DAY_NAMES[body.day % 7]}) wallet ${mind.st.wallet} calls so far ${stats.calls}`); }
  }
  while (busyMind()) { body.tick(STEP); mind.update(0.1); await new Promise((r) => setTimeout(r, REAL ? 100 : 0)); }

  // ---- checks
  console.log('\n[sim] ===== results =====');
  console.log(`[sim] real time ${((Date.now() - t0) / 1000).toFixed(0)} s · LLM calls ${stats.calls} (refused by cap ${stats.refused}) · mind stats ${JSON.stringify(mind.stats)}`);
  console.log(`[sim] calls per game day (mind): ${JSON.stringify(mind.stats.byDay)} · by purpose ${JSON.stringify(mind.stats.byPurpose)}`);
  const pc = stats.promptChars; if (pc.length) console.log(`[sim] prompt chars: max ${Math.max(...pc)} avg ${Math.round(pc.reduce((a, b) => a + b, 0) / pc.length)} (~${Math.round(Math.max(...pc) / 3.6)} tokens max)`);
  if (stats.usage.length) console.log(`[sim] usage: ${stats.usage.map((u) => `${u.tier}:${u.prompt}+${u.completion}t/${u.ms}ms`).join(' ')}`);
  if (stats.errors.length) console.log(`[sim] errors: ${stats.errors.join(' | ')}`);
  if (flag("acts")) for (const a of body.acts) console.log("   act", hhmm(a.t), a.id, a.hours, a.habit ? "HABIT" : "", a.note);
  console.log(`[sim] actions: ${body.acts.length} (habit fallbacks ${body.acts.filter((a) => a.habit).length}) · bubbles ${body.bubbles.length} · chats ${body.events.filter((e) => e.type === 'chatStart').length}`);
  console.log(`[sim] wallet ${mind.st.wallet} · memories ${mind.mem.list.length} · relationships ${Object.keys(mind.st.rels).length} · beliefs ${mind.st.beliefs.length} · story ${mind.st.story ? 'yes' : 'no'}`);
  assert(!body.invalid.length, `no invalid actions/bubbles (${body.invalid.slice(0, 5).join('; ')})`);
  for (const [d, n] of Object.entries(mind.stats.byDay)) assert(n <= mind.opts.dailyCalls + 3, `day ${d}: ${n} calls within budget`);
  if (REAL) assert(stats.calls <= MAX_CALLS, `total calls ${stats.calls} ≤ ${MAX_CALLS}`);
  assert(body.acts.some((a) => a.id === 'work'), 'went to work');
  assert(body.acts.some((a) => a.id === 'sleep'), 'went to bed');
  assert(mind.st.lastReflectDay != null, 'reflected at night');
  assert(body.bubbles.every((b) => !/\b(AI|simulation|NPC|player|prompt)\b/.test(b.text) || /AI Quarter/.test(b.text)), 'no meta words in bubbles');

  // ---- serialize / init round trip
  const saved = mind.serialize();
  const bytes = JSON.stringify(saved).length;
  console.log(`[sim] serialized ${bytes} bytes`);
  assert(bytes < 60000, 'state < 60 KB');
  const json = JSON.parse(JSON.stringify({ v: 1, mind: saved, body: {} }));
  const before = stats.calls;
  const m2 = mkMind(); body.mind = m2;
  await m2.init(json.mind, { realGapMs: 0, gameGapHours: 0 });
  assert(m2.name === mind.name && m2.mem.list.length === mind.mem.list.length && m2.st.wallet === mind.st.wallet, 'round trip keeps identity, memories, wallet');
  assert(stats.calls === before, 'no LLM call for a zero gap');
  assert(m2.knows(11) === mind.knows(11), 'knows() survives the round trip');

  // ---- catch-up: the tab was closed for 30 game hours
  const w0 = m2.st.wallet;
  body.t += 30; body.place = 'home'; body.state = 'activity'; body.until = body.t + 0.2;
  const m3 = mkMind(); body.mind = m3;
  const tp = body.teleports.length;
  await m3.init(m2.serialize(), { realGapMs: 30 * 30000, gameGapHours: 30 });
  console.log(`[sim] catch-up: wallet ${w0} → ${m3.st.wallet}, teleport ${body.teleports.slice(tp).join(',')}, gap memory: ${m3.mem.list.find((m) => m.k === 'gap')?.text}`);
  assert(body.teleports.length > tp, 'catch-up placed the resident');
  assert(m3.mem.list.some((m) => m.k === 'gap'), 'catch-up memory written');
  assert(m3.st.wallet !== w0, 'catch-up adjusted the wallet');
  // a few hours more after the catch-up: the life goes on
  mind = m3; let n = 0;
  while (n++ < 3 * 300) { const th = busyMind(); body.tick(STEP); m3.update(0.1); if (th) await new Promise((r) => setTimeout(r, REAL ? 100 : 0)); }
  while (busyMind()) { body.tick(STEP); m3.update(0.1); await new Promise((r) => setTimeout(r, REAL ? 100 : 0)); }
  assert(!body.invalid.length, 'still no invalid actions after catch-up');
  console.log(`[sim] total LLM calls ${stats.calls}`);

  // ---- artefacts
  const out = path.join(ROOT, '.everland-brain'); mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, REAL ? 'sim-real.log' : 'sim-dry.log'), stats.lifeLog.join('\n') + '\n');
  writeFileSync(path.join(out, REAL ? 'sim-real-prompts.txt' : 'sim-dry-prompts.txt'), Object.entries(stats.samples).map(([t, m]) => `######## ${t}\n` + m.map((x) => `--- ${x.role}\n${x.content}`).join('\n')).join('\n\n'));
  writeFileSync(path.join(out, REAL ? 'sim-real-state.json' : 'sim-dry-state.json'), JSON.stringify(m3.serialize(), null, 1));
  console.log(failures ? `\n[sim] ${failures} CHECK(S) FAILED` : '\n[sim] all checks passed');
  process.exit(failures ? 1 : 0);
}

let failures = 0;
function assert(ok, msg) { if (!ok) { failures++; console.log(`  ✗ ${msg}`); } else if (!QUIET) console.log(`  ✓ ${msg}`); }

main().catch((e) => { console.error(e); process.exit(2); });
