// node server/life/test/plans-bills.test.mjs
// Two fixes, end to end on a copy of the saved mind (server/life/test/fixtures/takeshi-state-20261229.json):
//   1. phantom places: plan blocks only name places that stand in this town (Pan-ya Mugi, Sakana-ya Umi, a project
//      building as an eatery → the closest real equivalent or the generic kind); the plan catalogue never offers them;
//      the home module never offers a shop with no door
//   2. bill slips: a seen slip carries its urgency (due date, reminders read); System 1 pays it on the way past a
//      konbini or goes out for it when it presses; over 400 game days almost every slip is paid on time, late payment
//      stays possible but rare, and the outcome is deterministic
// Self-contained (fixture + town.json). No frameworks, no npm deps.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mind } from '../../../src/mind/Mind.js';
import { AbstractBody } from '../../abstract-body.mjs';
import { createHost } from '../host/index.mjs';
import { createLife } from '../core/index.mjs';
import { createEconomy } from '../economy/index.mjs';
import { createPsyche } from '../psyche/index.mjs';
import { createRng } from '../core/rng.mjs';
import { createEvents } from '../core/events.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const QUIET = process.argv.includes('--quiet');
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log(`  ✗ ${msg}`); } };
const say = (...a) => { if (!QUIET) console.log(...a); };
const FIX = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/takeshi-state-20261229.json'), 'utf8'));
const town = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/town.json'), 'utf8'));
const TMPS = [];
process.on('exit', () => { for (const d of TMPS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } } });
const PHANTOM = /Pan-ya Mugi|Sakana-ya Umi|eat:Constitution|shop:Everland General Hospital Café|eat:eat\b/;

// ====================================================================== 1. phantom places, in the real Mind + host
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plans-')); TMPS.push(dir);
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(FIX));
  fs.writeFileSync(path.join(dir, 'log.txt'), '');
  fs.writeFileSync(path.join(dir, 'archive.jsonl'), '');
  let ms = FIX.body.savedAt + 1000;
  const now = () => ms;
  const logLines = [];
  const prompts = [];
  // a model that plans the remembered places the live log shows (and a building as an eatery)
  const phantomBlocks = (work) => (work
    ? [{ from: '05:50', to: '06:40', do: 'home', intent: 'coffee' }, { from: '06:40', to: '11:30', do: 'work', intent: 'shift' }, { from: '11:30', to: '12:20', do: 'eat:Pan-ya Mugi', intent: 'melon pan' },
      { from: '12:20', to: '16:00', do: 'work', intent: 'shift' }, { from: '16:10', to: '17:00', do: 'shop:Sakana-ya Umi', intent: 'fish for dinner' }, { from: '17:00', to: '18:00', do: 'eat:Constitution_of_India', intent: 'dinner' },
      { from: '18:00', to: '19:00', do: 'shop:Everland General Hospital Café', intent: 'a coffee' }, { from: '19:00', to: '22:00', do: 'eat:eat', intent: 'late bite' }, { from: '23:00', to: '05:45', do: 'sleep', intent: 'bed' }]
    : [{ from: '08:00', to: '09:00', do: 'shop:Machi Mart', intent: 'essentials' }, { from: '09:00', to: '10:00', do: 'eat:Ramen Hoshi', intent: 'breakfast' }, { from: '10:00', to: '11:00', do: 'visit:Sakana-ya Umi', intent: 'look around' },
      { from: '12:00', to: '13:00', do: 'eat:Pan-ya Mugi', intent: 'lunch' }, { from: '13:00', to: '18:00', do: 'home', intent: 'rest' }, { from: '18:00', to: '19:00', do: 'eat:Izakaya Tsuki', intent: 'dinner' }, { from: '23:00', to: '08:00', do: 'sleep', intent: 'bed' }]);
  const taskOf = (messages) => { const u = messages[messages.length - 1].content, sys = messages[0]?.content || ''; const m = u.match(/## Task: ([^\n(]+)/); if (m) return m[1].trim(); if (/diary line for/.test(sys)) return 'npcLife'; if (/memoir/.test(sys)) return 'chapter'; return /Say your first line/.test(u) ? 'npcOpener' : 'npc'; };
  const fake = {
    log: (s) => logLines.push(String(s)), async budget() { return { small: { remaining: 800 }, big: { remaining: 800 } }; },
    async chat({ messages }) {
      const t = taskOf(messages), u = messages[messages.length - 1].content;
      prompts.push({ t, u });
      let j;
      if (t.startsWith('plan')) j = { thought: 'Okay.', mood: 'steady', focus: 'the day', blocks: phantomBlocks(/It's a work day/.test(u)) };
      else if (t.startsWith('what next')) { const ids = [...u.matchAll(/^- (\S+(?::[^—\n]+?)?) — /gm)].map((m) => m[1].trim()); j = { thought: 'Right.', choice: ids[0] || 'home', hours: 1, say: null }; }
      else if (t.startsWith('lying in bed')) { j = { journal: `A quiet one (${prompts.length}).`, day_summary: 'Work and home.', insights: [], beliefs: FIX.mind.beliefs, goals: [], people: [], tomorrow: 'Same again.' }; if (/"think_over":/.test(u)) j.think_over = { explanation: 'I was tired.', alternatives: [], beliefs: [], theory: null, feeling: null, lesson: null, noChange: true }; }
      else if (t.startsWith('remember what I did')) j = { summary: 'Shifts and sleep.', moments: [], extra_spent: 0, people: [], needs: { hunger: 0.5, energy: 0.6, social: 0.5, fun: 0.4 }, thought: 'Hm.' };
      else if (t.startsWith('reply')) j = { thought: 'ok', say: 'Sure.', feeling_change: 0, learned: null, plans: [] };
      else if (t === 'npcLife') j = { note: 'A steady day.', mood: 'ok', mood_shift: 0, takeshi_feeling_shift: 0, tell: null };
      else if (t === 'chapter') j = { title: 'A quiet stretch', summary: 'I worked my shifts at the counter and kept to my small routines. Some days were long and some were short. I cooked at home, walked by the river when the weather allowed, and talked with the people I work with.', turning_points: [], people: [], places: [] };
      else j = { say: 'Oh, hi.' };
      return { ok: true, content: JSON.stringify(j), json: j };
    },
  };
  const body = new AbstractBody({ town, saved: FIX.body, now });
  let mindRnd = () => 0.5;
  const mind = new Mind({ llm: fake, body, opts: { dailyCalls: 12, now, sleepMs: async () => {}, rnd: () => mindRnd(), archive: () => {} } });
  ok(mind.restore(FIX.mind), 'restore() loads the saved mind');
  const host = createHost({ brainDir: dir, town, body, mind, log: (s) => logLines.push(String(s)), paths: { log: path.join(dir, 'log.txt'), state: path.join(dir, 'state.json'), archive: path.join(dir, 'archive.jsonl') } });
  body.attachLife(host); mind.attachLife(host.mindApi); mindRnd = host.rngFor('mind');
  await mind.init(FIX.mind, { realGapMs: 1000, gameGapHours: 0.01 });
  body.attachMind(mind);
  // the mapping itself
  const rs = (s) => mind._realSpec(s);
  ok(rs('eat:Pan-ya Mugi') === 'eat', `eat:Pan-ya Mugi → eat (${rs('eat:Pan-ya Mugi')})`);
  ok(rs('shop:Sakana-ya Umi') === 'shop' && rs('eat:Sakana-ya Umi') === 'eat', 'Sakana-ya Umi → the generic kind');
  ok(rs('shop:Everland General Hospital Café') === 'cafe:Everland General Hospital Café', 'a real café planned as a shop → its real id');
  ok(rs('eat:Constitution_of_India') === 'eat', 'a project building planned as an eatery → eat');
  ok(rs('eat:Ramen Hoshi') === 'eat:Ramen Hoshi' && rs('cafe:Kissa Komorebi') === 'cafe:Kissa Komorebi', 'real places keep their names');
  ok(rs('shop:Machi Mart') === 'shop:Machi Mart', 'a real extra place (the konbini) keeps its name');
  ok(rs('eat:eat') === 'eat' && rs('work') === 'work' && rs('cook:teishoku') === 'cook:teishoku', 'generic and life specs pass through');
  ok(!Object.keys(mind._knownRealPlaces()).some((id) => PHANTOM.test(id)) && Object.keys(FIX.mind.places).some((id) => /Pan-ya/.test(id)), 'the plan catalogue leaves out the remembered places that do not stand here');
  const shops = host.mods.home.options(host.ctxNow()).filter((o) => /Sakana|Pan-ya/.test(`${o.id} ${o.label}`));
  ok(shops.length === 0, 'the home module offers no shop with no door');
  // three game days of plans from a model that keeps naming them
  const step = async (hours) => { const n = Math.ceil(hours / 0.02); for (let i = 0; i < n; i++) { ms += 0.02 * 30000; body.tick(0.6); mind.update(0.6); host.tick(); if (i % 5 === 0) await new Promise((r) => setImmediate(r)); } };
  await step(72);
  const plans = logLines.filter((l) => / plans the day /.test(l));
  say(`plans over 3 days: ${plans.length}; e.g. ${(plans[0] || '').replace(/^.*plans the day/, 'plans the day').slice(0, 200)}`);
  ok(plans.length >= 2, `plans were made (${plans.length})`);
  ok(plans.every((l) => !PHANTOM.test(l)), 'no phantom place in any plan line');
  ok(!PHANTOM.test(JSON.stringify(mind.st.plan?.blocks || [])), 'no phantom place in the current plan blocks');
  ok((mind.stats.phantomPlaces || 0) > 0, `the mapping was exercised (${mind.stats.phantomPlaces} blocks)`);
  const planPrompts = prompts.filter((p) => p.t.startsWith('plan'));
  ok(planPrompts.length && planPrompts.every((p) => !/Pan-ya Mugi|Sakana-ya Umi/.test(p.u)), 'the plan prompt never offers them');
  ok(!logLines.some((l) => /goes to eat at Pan-ya|browses Sakana-ya/.test(l)), 'he never goes to them');
  ok(Object.keys(host.errors()).length === 0, `no life errors (${JSON.stringify(host.errors()).slice(0, 200)})`);
}

// ====================================================================== 2. bill slips are paid, caused and mostly on time
const T0 = FIX.mind.lastT;
function billSim(days = 400) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bills-')); TMPS.push(dir);
  const life = createLife({ dir, seed: 'takeshi', town, log: () => {} });
  const lines = [];
  const events = { ...life.events, emit: (e) => { if (e.line) lines.push(e.line); return life.events.emit(e); } };
  let wallet = FIX.mind.wallet;
  const view = () => ({ identity: FIX.mind.identity, wallet, possessions: FIX.mind.possessions });
  const eco = createEconomy({ ...life.deps({ mindView: view }), events, mindLedger: (d) => { wallet += Math.round(d); } });
  const pev = createEvents({ dir: path.join(dir, 'psyche') });
  const ps = createPsyche({ rng: createRng('bills'), events: pev, calendar: life.calendar, mindView: () => ({ ...FIX.mind, wallet }) });
  eco.load(null, { t: T0, mind: view() });
  ps.load(null, { t: T0, mind: FIX.mind });
  const job = town.resident.work, g0 = Math.floor(T0 / 24) + 1;
  let t = T0;
  const paidAt = [];
  for (let k = 0; k <= days; k++) {
    const g = g0 + k, d = life.calendar.day(g), workday = ![0, 3].includes(d.dow), dayStart = (g - 1) * 24;
    for (let h = k === 0 ? T0 - dayStart : 0; h < 24 - 1e-9; h += 0.25) {
      t = dayStart + h;
      const kind = workday ? (h < 6 || h >= 22.5 ? 'sleep' : h < 6.75 ? 'home' : h < 7 ? 'walk' : h < 16 ? 'work' : h < 17 ? 'walk' : h < 22.5 ? 'home' : 'sleep')
        : (h < 7.5 || h >= 22.5 ? 'sleep' : h < 10.5 ? 'home' : h < 15 ? 'out' : 'home');
      const activity = kind === 'work' ? { state: 'activity', kind: 'work', place: job.name, placeId: 'work', indoors: true } : kind === 'home' || kind === 'sleep' ? { state: 'activity', kind, place: 'home', placeId: 'home', indoors: true } : { state: 'walking', kind: 'stroll', place: 'town' };
      const ctx = { t, dt: 0.25, weather: life.climate.at(t).label, activity, pos: kind === 'work' ? job.spot : { x: -29, z: -63.3 }, mind: view(), clock: life.calendar.at(t) };
      eco.tick(ctx);
      if (kind === 'sleep' || kind === 'work') continue;
      if (Math.abs(h * 4 % 4) > 1e-9) continue;   // he considers an errand on the hour
      const bill = eco.options(ctx).find((o) => o.id.startsWith('paybill:'));
      if (!bill) continue;
      // on the walk to and from work he passes the konbini; at home or out on a day off it's a walk away
      const opt = { ...bill, minutes: kind === 'walk' ? 2 : 14 };
      const dd = ps.duty([opt], { ...ctx, body: {}, needs: { hunger: 0.3, energy: 0.8 } });
      if (dd) { const b = eco.begin(bill, ctx); if (b) { eco.end(bill, { ...ctx, t: t + 0.2 }); paidAt.push({ t, urgency: bill.urgency }); } }
    }
  }
  const o = eco.serialize();
  const slips = [...(o.bills?.history || []), ...(o.bills?.open || [])].filter((b) => b.method === 'slip');
  return { lines, o, slips, paidAt, psEv: fs.existsSync(path.join(dir, 'psyche', 'events.jsonl')) ? fs.readFileSync(path.join(dir, 'psyche', 'events.jsonl'), 'utf8') : '', endT: t, eco };
}
{
  const a = billSim();
  const due = a.slips.filter((b) => b.dueT < a.endT - 24 * 3);
  const paid = due.filter((b) => b.status === 'paid'), late = paid.filter((b) => b.paidT > b.dueT), unpaid = due.filter((b) => b.status !== 'paid');
  const reminders = a.lines.filter((l) => /^\[money\] Reminder \d/.test(l)).length;
  const lead = paid.map((b) => Math.round((b.dueT - b.paidT) / 24));
  say(`400 days: ${due.length} slips came due, ${paid.length} paid (${late.length} late, ${unpaid.length} unpaid), ${reminders} reminders; days before the due date: ${lead.join(', ')}`);
  ok(due.length >= 5, `slips came due (${due.length})`);
  ok(unpaid.length === 0, `every slip that came due was paid (${unpaid.map((b) => b.label).join('; ') || 'all'})`);
  ok(late.length <= Math.max(1, Math.round(0.15 * due.length)), `late payment is rare (${late.length}/${due.length})`);
  ok(reminders <= 2, `reminders are rare (${reminders}; the live log had 37)`);
  ok(lead.every((x) => x <= 15), 'nothing is paid weeks ahead of any reason to (urgency starts two weeks before)');
  ok(a.lines.some((l) => /^· Takeshi Moriyama pays the .+ at .+/.test(l)), 'a visible line when he pays a slip');
  const duties = a.psEv.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'psyche:duty');
  ok(duties.length >= paid.length && duties.every((e) => e.causes.some((c) => c?.cond === 'urgency') && e.causes.some((c) => c?.cond === 'conscientiousness')), 'each payment decision is an event with its causes (urgency, conscientiousness)');
  ok(duties.some((e) => e.causes.some((c) => c?.cond === 'nearby')), 'System 1 picks some up on the way past the konbini');
  const b = billSim();
  ok(JSON.stringify(b.paidAt) === JSON.stringify(a.paidAt) && b.psEv === a.psEv, 'deterministic: the same payments on a second run');
}
// urgency: from what he knows (due date, reminders read)
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urg-')); TMPS.push(dir);
  const life = createLife({ dir, seed: 'takeshi', town, log: () => {} });
  const eco = createEconomy({ ...life.deps({ mindView: () => ({ wallet: 1e6 }) }), mindLedger: () => {} });
  eco.load(null, { t: T0, mind: { wallet: 1e6 } });
  const day0 = Math.floor(T0 / 24) + 1, dueDate = life.calendar.day(day0 + 20).date;
  eco.bill({ t: T0, kind: 'test', label: 'test slip', amount: 3000, due: dueDate, payAt: ['konbini'] });
  const home = { state: 'walking', kind: 'stroll', place: 'town' };   // out: the NHI envelope at home stays unopened
  const at = (dd) => { const t = (day0 - 1 + dd) * 24 + 12; eco.tick({ t, dt: 0.25, activity: home, pos: { x: -29, z: -63.3 }, weather: 'cloudy' }); return eco.options({ t, pos: { x: -29, z: -63.3 }, activity: home }).find((o) => o.id.startsWith('paybill:'))?.urgency ?? null; };
  const u = [at(1), at(10), at(19), at(25), at(45)];
  say(`urgency of a slip due in 20 days: ${u.join(' → ')} (day 1, 10, 19, 25 late, 45 later still)`);
  ok(u[0] === 0 && u[1] > 0 && u[1] < u[2] && u[2] <= 1 && u[3] > 1 && u[4] > u[3], 'urgency rises toward the due date and past 1 when late');
  // home: he opens the mailbox, reads the reminder (督促状), and the slip knows it
  const tH = (day0 - 1 + 46) * 24 + 19;
  eco.tick({ t: tH, dt: 0.25, activity: { state: 'activity', kind: 'home', place: 'home', placeId: 'home', indoors: true }, pos: { x: -29, z: -63.3 }, weather: 'cloudy' });
  const tb = eco.serialize().bills.open.find((b) => b.label === 'test slip');
  ok(tb && tb.remind >= 1 && tb.remindSeen >= 1, `a reminder he has read counts toward the urgency (sent ${tb?.remind}, read ${tb?.remindSeen})`);
}

console.log(`plans-bills.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
