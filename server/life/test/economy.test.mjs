// node server/life/test/economy.test.mjs
// Two game years of his life against the economy, with a fake Mind wired the way the integration proposal says:
//   body 'earned' → economy accrues (the Mind no longer credits it); body 'paid'/'boarded' → Mind._money → onMoney →
//   economy.fromMind; economy moves → deps.mindLedger → Mind._money (echo-guarded); nightly rent only before the cutover.
// Asserts: reconciliation exact every day and month (and equal to the Mind's wallet), nothing retroactive, realistic
// monthly budget vs wage, CPI drift, menus only move by notice → change, determinism across runs and a mid-run restart,
// seeding from the real saved mind, compact state and cheap ticks, and the places file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createEconomy } from '../economy/index.mjs';
import { buildExtraPlaces, loadExtraPlaces, DATA_FILE } from '../economy/places.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const town = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/town.json'), 'utf8'));
const LIVE = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/state.json';
const realMind = fs.existsSync(LIVE) ? JSON.parse(fs.readFileSync(LIVE, 'utf8')).mind : null;

let failed = 0, passed = 0;
const ok = (cond, msg) => { if (cond) passed++; else { failed++; console.error('  ✗', msg); } };
const section = (s) => console.log(`— ${s}`);

const T0 = realMind?.lastT ?? 32131.3;
const WALLET0 = realMind?.wallet ?? 1384670;
const DAYS = 730;

/** A fake Mind: the money parts of src/mind/Mind.js, with the integration hooks. */
function fakeMind(identity = { name: 'Takeshi Moriyama' }) {
  const m = {
    st: { wallet: WALLET0, lastRentDay: Math.floor(T0 / 24) + 1, identity, possessions: realMind?.possessions || [{ id: 'scooter', name: 'his scooter', since: 5711.9 }] },
    economy: null, nightly: 0, nightsCharged: [], log: [],
    _money(delta, kind, what) { const d = Math.round(delta); if (!d) return; this.st.wallet += d; this.economy?.fromMind({ type: 'money', delta: d, kind, what, wallet: this.st.wallet }); },
    view() { return { identity: this.st.identity, wallet: this.st.wallet, possessions: this.st.possessions }; },
    settle(day) { // _settleMoney: ¥2,000 a night, only for nights before the cutover
      if (day <= this.st.lastRentDay) return;
      const nights = this.economy.mindRentNights(this.st.lastRentDay, day);
      for (let k = 0; k < nights; k++) this.nightsCharged.push(this.st.lastRentDay + k);
      if (nights) this._money(-2000 * nights, 'rent', 'rent');
      this.st.lastRentDay = day;
    },
    onEvent(ev, t) {
      if (ev.type === 'earned') { if (!this.economy.accrualOnly(ev, t)) this._money(ev.amount, 'earned', ev.text); }
      else if (ev.type === 'paid') this._money(-ev.amount, 'spent', ev.place);
      else if (ev.type === 'boarded') this._money(-ev.cost, 'spent', `${ev.line} fare`);
    },
  };
  return m;
}

function makeWorld(dir) {
  const life = createLife({ dir, seed: 'takeshi', town, log: () => {} });
  const mind = fakeMind();
  const lines = [];
  const events = { ...life.events, emit: (e) => { if (e.line) lines.push(e.line); return life.events.emit(e); } };
  const mk = () => createEconomy({ ...life.deps({ mindView: () => mind.view() }), events, mindLedger: (delta, bucket, what) => mind._money(delta, bucket, what) });
  const eco = mk();
  mind.economy = eco;
  return { life, mind, eco, lines, mk };
}

/** Drive one game day of a plausible life (deterministic, from the life rng). */
function simulate({ dir, days = DAYS, restartAt = null, shiftHours = null, choices = true }) {
  let { life, mind, eco, lines, mk } = makeWorld(dir);
  const rng = life.rng;
  const g0 = Math.floor(T0 / 24) + 1;
  eco.load(null, { t: T0, mind: mind.view() });
  const job = town.resident.work;
  let ticks = 0, tickMs = 0, maxTick = 0, earnedHours = 0;
  const STEP = 0.25;
  const deliver = (ev, t) => { eco.onEvent(ev, { t }); mind.onEvent(ev, t); };
  const exec = (opt, t, ctx) => { const b = eco.begin(opt, ctx); if (b) eco.end(opt, { ...ctx, t: t + (b.minutes || 5) / 60 }); return b; };
  let t = T0;
  for (let k = 0; k <= days; k++) {
    const g = g0 + k, d = life.calendar.day(g);
    if (restartAt !== null && k === restartAt) {            // a deploy: serialize, new module instance, load
      const saved = JSON.parse(JSON.stringify(eco.serialize()));
      eco = mk(); mind.economy = eco; eco.load(saved, { t, mind: mind.view() });
    }
    const workday = ![0, 3].includes(d.dow);
    const sh = shiftHours ? [7, 7 + shiftHours] : job.shift;
    const dayStart = (g - 1) * 24;
    const plan = []; // [startH, endH, activity]
    if (workday) plan.push([0, 6, 'sleep'], [6, 6.75, 'home'], [6.75, sh[0], 'walk'], [sh[0], sh[1], 'work'], [sh[1], sh[1] + 0.5, 'work'], [sh[1] + 0.5, 18, 'out'], [18, 22.5, 'home'], [22.5, 24, 'sleep']);
    else plan.push([0, 7.5, 'sleep'], [7.5, 10.5, 'home'], [10.5, 15, 'out'], [15, 22.5, 'home'], [22.5, 24, 'sleep']);
    let lunchDone = false, dinnerDone = false, cafeDone = false, groceryDone = false, errandDone = false;
    for (let h = k === 0 ? T0 - dayStart : 0; h < 24 - 1e-9; h += STEP) {
      t = dayStart + h;
      const blk = plan.find(([a, b]) => h >= a && h < b) || [0, 24, 'home'];
      const kind = blk[2];
      const activity = kind === 'work' ? { state: 'activity', kind: 'work', place: job.name, placeId: 'work', indoors: true }
        : kind === 'home' || kind === 'sleep' ? { state: 'activity', kind, place: 'home', placeId: 'home', indoors: true }
          : { state: 'walking', kind: 'stroll', place: 'town' };
      const ctx = { t, dt: STEP, weather: life.climate.at(t).label, activity, pos: kind === 'work' ? job.spot : { x: -29, z: -63.3 }, mind: mind.view() };
      mind.settle(g);
      const t1 = performance.now(); eco.tick(ctx); const dtMs = performance.now() - t1; ticks++; tickMs += dtMs; if (dtMs > maxTick) maxTick = dtMs;
      // the body: wages every 0.5 h on shift
      if (kind === 'work' && h < sh[1] && Math.abs((h * 2) % 1) < 1e-9 && h >= sh[0]) { deliver({ type: 'earned', amount: 550, hours: 0.5, text: `earned ¥550 for 0.5 h at ${job.name}` }, t); earnedHours += 0.5; }
      if (!choices) continue;
      // errands first: ATM when cash is low, slips on a day off
      if (!errandDone && kind === 'out') {
        const opts = eco.options(ctx);
        const atm = opts.find((o) => o.id.startsWith('atm:'));
        const bill = opts.find((o) => o.id.startsWith('paybill:'));
        const book = opts.find((o) => o.id.startsWith('bankbook:'));
        if (atm) { exec(atm, t, ctx); errandDone = true; }
        else if (bill && !workday) { exec(bill, t, ctx); errandDone = true; }
        else if (book && !workday && rng.draw(0.3, 'test', 'book', g)) { exec(book, t, ctx); errandDone = true; }
      }
      // lunch: the staff meal when offered, else a bowl elsewhere
      if (!lunchDone && kind === 'work' && h >= 14.5) {
        const opt = eco.options(ctx).find((o) => o.id === 'makanai');
        if (opt && rng.draw(0.85, 'test', 'makanai', g)) { exec(opt, t, ctx); lunchDone = true; }
      }
      if (!lunchDone && kind === 'out' && h >= 11.5) { lunchDone = true; const p = rng.pick(['Izakaya Tsuki', 'Ramen Hoshi'], 'test', 'lunch', g); deliver({ type: 'paid', amount: eco.price('eat', p, t, { staff: true }), kind: 'eat', place: p }, t); }
      // coffee, dinner out some days, the tram twice a week
      if (!cafeDone && kind === 'out' && rng.draw(0.4, 'test', 'cafe', g)) { cafeDone = true; deliver({ type: 'paid', amount: eco.price('cafe', 'Kissa Komorebi', t), kind: 'cafe', place: 'Kissa Komorebi' }, t); }
      if (!dinnerDone && kind === 'home' && h >= 18 && h < 19) { dinnerDone = true; if (rng.draw(0.25, 'test', 'dinner', g)) deliver({ type: 'paid', amount: eco.price('eat', 'Izakaya Tsuki', t), kind: 'eat', place: 'Izakaya Tsuki' }, t); else deliver({ type: 'cooked' }, t); }
      if (kind === 'out' && h === (workday ? 16.75 : 12) && (d.dow === 2 || d.dow === 6)) deliver({ type: 'boarded', line: 'tram 3', from: 'Kōen', to: 'Shimin-dōri', cost: 180 }, t);
      // groceries on Sundays (the home module would call economy.pay with its catalogue's base prices)
      if (!groceryDone && d.dow === 0 && kind === 'out' && h >= 11) {
        groceryDone = true;
        const items = [{ id: 'eggs', price: 278, tags: ['egg'] }, { id: 'tofu', price: 88, tags: ['soy'] }, { id: 'cabbage', price: 248, tags: ['veg', 'leaf'] }, { id: 'daikon', price: 198, tags: ['veg', 'root'] }, { id: 'fish', price: 398, tags: ['fish'] }, { id: 'pork', price: 348, tags: ['meat'] }, { id: 'milk', price: 248, tags: ['dairy'] }, { id: 'natto', price: 98, tags: ['soy'] }, { id: 'bread', price: 178, tags: ['bread'] }, { id: 'coffee', price: 898, tags: ['drink'] }];
        let sum = 0; for (const it of items) sum += eco.price(it, 'supermarket', t);
        if (d.dom <= 7) sum += eco.price({ id: 'rice', price: 3980, tags: ['grain'] }, 'supermarket', t);
        eco.pay(sum, { what: 'groceries at Marukō', place: 'supermarket', cat: 'groceries', t });
      }
      // extra-shift question at work: yes if it is Obon, no otherwise
      if (kind === 'work') for (const o of eco.options(ctx).filter((x) => x.id.startsWith('shift:'))) { if ((o.id.includes('accept')) === /Obon|obon/.test(JSON.stringify(eco.observe().shop.offers.find((q) => o.id.endsWith(q.id))))) exec(o, t, ctx); }
      if (k === 100 && h === 10) eco.onEvent({ type: 'medicalFee', id: 'test-clinic-1', place: 'clinic', effects: { totalFee: 4500 } }, { t });
    }
  }
  return { life, mind, eco, lines, ticks, tickMs, maxTick, endT: t, earnedHours };
}

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `eco-${n}-`));

// ====================================================================== places
section('places');
{
  const built = await buildExtraPlaces();
  const file = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  ok(JSON.stringify(built.places) === JSON.stringify(file.places), 'places-extra.json is exactly what the generator derives from the 3D town data');
  const kinds = new Set(loadExtraPlaces().map((p) => p.kind));
  for (const k of ['hospital', 'clinic', 'pharmacy', 'supermarket', 'konbini', 'bank', 'post', 'petrol', 'library', 'gym', 'workshop', 'cityHall']) ok(kinds.has(k), `canonical place kind ${k}`);
  const kazuo = loadExtraPlaces().find((p) => p.id === 'workshop:kazuo');
  ok(kazuo && kazuo.owner === 'kazuo' && kazuo.district === 'Market District', "Kazuo's workshop is workshop:kazuo, owner 'kazuo', by the shōtengai");
  ok(loadExtraPlaces().every((p) => p.derivedFrom.roadClearanceM >= 7), 'no place on a road or pavement');
  const ids = new Set([...town.places.map((p) => p.id), ...loadExtraPlaces().map((p) => p.id)]);
  ok(ids.size === town.places.length + loadExtraPlaces().length, 'extra place ids do not collide with town.json');
}

// ====================================================================== seeding from the real saved mind
section('seed');
{
  const dir = tmp('seed');
  const { eco, mind } = makeWorld(dir);
  eco.load(null, { t: T0, mind: mind.view() });
  const b = eco.balance();
  ok(b.total === WALLET0, `seeded total equals the Mind's wallet (${b.total} vs ${WALLET0})`);
  ok(b.cash >= 20000 && b.cash <= 40000 && b.cash % 1000 === 0, `cash in his wallet ¥20–40k (${b.cash})`);
  ok(b.ic >= 1000 && b.ic <= 3000, `IC card ¥1–3k (${b.ic})`);
  ok(mind.st.wallet === WALLET0, 'seeding never moves the Mind\'s wallet');
  ok(eco.price('eat', 'Ramen Hoshi', T0) === 1280, 'Ramen Hoshi bowl stays ¥1,280 at the switch-over');
  ok(eco.price('eat', 'Izakaya Tsuki', T0) === 1070 && eco.price('cafe', 'Kissa Komorebi', T0) === 450, 'the other menus keep today\'s prices');
  const rc = eco.rentCutover();
  ok(rc.ym === '2027-01' && eco.mindRentNights(1339, 1345) === 6 && eco.mindRentNights(rc.day - 1, rc.day + 3) === 1, 'the Mind charges nightly rent only for nights before the cutover');
  const o = eco.observe();
  ok(o.nhi['2026']?.months === 4 && o.bills.open.filter((x) => x.kind === 'nhi').length === 4, 'NHI for the rest of FY2026 only (Dec–Mar), no earlier month');
  ok(o.lease.next === '2027-04-03', 'next lease renewal 2027-04-03 (the 2025 one is history)');
  ok(o.scooter.owned && o.scooter.insuredUntil === '2027-11-26', 'scooter insurance anniversary from the day-238 purchase');
}

// ====================================================================== the two-year run
section(`two game years (${DAYS} days)`);
const A = simulate({ dir: tmp('a') });
{
  const o = A.eco.observe(), st = A.eco._state();
  // reconciliation
  ok(st.days.length > 0 && st.days.every((d) => d.ok), 'every day: open + in − out = close for every purse');
  ok(st.days.every((d) => d.mindOk === true), 'every day: the economy total equals the Mind\'s wallet');
  ok(A.eco.balance().total === A.mind.st.wallet, `at the end: books ${A.eco.balance().total} = Mind ${A.mind.st.wallet}`);
  const closed = Object.values(st.months).filter((m) => m.closed);
  ok(closed.length >= 22 && closed.every((m) => m.ok), `every closed month reconciles (${closed.length})`);
  ok(!st.anomalies.length, `no anomalies (${JSON.stringify(st.anomalies.slice(0, 3))})`);
  // the ledger file holds every row, in order, and re-adds to the balances
  const rows = fs.readFileSync(path.join(A.life.dir, 'economy-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const bal = {};
  for (const a of ['cash', 'bank', 'ic']) { const f = rows.find((r) => r.acct === a); bal[a] = f.bal - f.delta; }
  let chain = true; for (const r of rows) { bal[r.acct] += r.delta; if (bal[r.acct] !== r.bal) chain = false; }
  ok(chain && rows.length === st.rowSeq, `ledger jsonl: ${rows.length} rows, each balance = previous + delta`);
  ok(rows.every((r, i) => r.n === i + 1), 'ledger rows are numbered without gaps');
  // never retroactive
  const bills = A.life.events.recent({ type: 'bill', limit: 100000 }).map((e) => ({ ...e.effects, periodStart: e.effects.period[0], status: [...st.bills.history, ...st.bills.open].find((b) => b.id === e.effects.id)?.status ?? 'paid' }));
  ok(bills.every((b) => b.periodStart >= st.sinceDate), 'no bill covers a period before the go-live date');
  ok(rows.every((r) => r.t >= st.since - 1e-6), 'no ledger row before go-live');
  const rents = bills.filter((b) => b.kind === 'rent');
  const rentMonths = rents.map((b) => b.periodStart.slice(0, 7));
  ok(new Set(rentMonths).size === rentMonths.length && rentMonths[0] === '2027-01', `monthly rent from 2027-01, each month once (${rentMonths.length} months)`);
  const cutDay = A.eco.rentCutover().day;
  ok(A.mind.nightsCharged.every((n) => n < cutDay) && A.mind.nightsCharged.length === cutDay - (Math.floor(T0 / 24) + 1), `nightly rent covers exactly the nights before the cutover (${A.mind.nightsCharged.length})`);
  // every night from go-live to the end is covered exactly once
  const lastMonth = rentMonths.at(-1);
  let covered = true;
  for (let g = Math.floor(T0 / 24) + 1; g < Math.floor(A.endT / 24) + 1; g++) {
    const ym = A.life.calendar.dateOf(g).slice(0, 7);
    const n = (A.mind.nightsCharged.includes(g) ? 1 : 0) + (rentMonths.includes(ym) ? 1 : 0);
    if (n !== 1 && ym <= lastMonth) covered = false;
  }
  ok(covered, 'every night is paid once: nightly before the cutover, monthly after — no double charge');
  // wages
  const slips = o.wages.payslips.filter((s) => s.period[0] >= st.sinceDate);
  ok(slips.length >= 22, `a payslip every month (${o.wages.payslips.length})`);
  const full = slips.slice(1);
  const grossOk = full.every((s) => s.gross >= 170000 && s.gross <= 240000);
  ok(grossOk, `gross per month for his 9-h shifts ¥170–240k (${full.map((s) => s.gross).join(', ')})`);
  ok(slips.every((s) => { const d = A.life.calendar.day(A.life.calendar.gameDayOf(s.payday)); return !d.isOffDay && Number(s.payday.slice(8)) <= 25 && Number(s.payday.slice(8)) >= 22; }), 'paydays fall on the 25th or the business day before');
  const slipHours = A.life.events.recent({ type: 'payslip', limit: 1000 }).reduce((s, e) => s + e.effects.hours, 0) + Object.values(st.payroll.accrual).reduce((s, a) => s + a.hours, 0);
  ok(Math.abs(slipHours - A.earnedHours) < 1e-6, `payslip hours + open accrual = every hour worked (${slipHours} h)`);
  ok(slips.every((s) => s.net === s.gross - Object.values(s.deductions).reduce((a, b) => a + b, 0)), 'net = gross − deductions on every payslip');
  ok(slips.some((s) => s.deductions.residentTax > 0) && !slips.some((s) => s.deductions.residentTax && s.payday < '2027-06-01'), 'resident tax from June 2027 pay only (not the go-live fiscal year)');
  ok(o.wages.payslips.some((s) => s.handed), 'payslips are handed over at work');
  // monthly budget realism (whole months)
  const months = Object.values(st.months).filter((m) => m.closed && m.ym >= '2027-01');
  const avg = (f) => months.reduce((s, m) => s + f(m), 0) / months.length;
  const util = avg((m) => m.spend.utilities || 0), rent = avg((m) => m.spend.rent || 0), food = avg((m) => (m.spend['eating out'] || 0) + (m.spend['cafés'] || 0)), groc = avg((m) => m.spend.groceries || 0), wages = avg((m) => m.income.wages || 0);
  console.log(`    avg month: wages in ¥${Math.round(wages)} · rent ¥${Math.round(rent)} · utilities ¥${Math.round(util)} · eating out ¥${Math.round(food)} · groceries ¥${Math.round(groc)} · insurance ¥${Math.round(avg((m) => m.spend.insurance || 0))} · phone ¥${Math.round(avg((m) => m.spend.phone || 0))}`);
  ok(Math.abs(rent - 42000) < 3000, 'rent averages ¥42,000 a month');
  ok(util > 10500 && util < 17000, `utilities average ≈ ¥13.5k a month (${Math.round(util)})`);
  const pair = (re) => { const v = months.filter((m) => re.test(m.ym)).map((m) => m.spend.utilities || 0); return v.reduce((a, b) => a + b, 0) / v.length; };
  ok(pair(/-(01|02)$/) > pair(/-(05|06)$/) * 1.15, `winter utility bills are higher than late-spring ones (${Math.round(pair(/-(01|02)$/))} vs ${Math.round(pair(/-(05|06)$/))})`);
  ok(groc > 15000 && groc < 45000, `groceries ¥15–45k a month (${Math.round(groc)})`);
  ok(wages > 160000 && wages < 240000, 'net wages in ¥160–240k a month');
  ok(A.eco.balance().total > WALLET0, 'he saves on these habits (income > outgoings)');
  // staff meal
  const makanai = A.life.events.recent({ type: 'staffMeal', limit: 2000 }).length;
  ok(makanai > 300, `staff meals taken (${makanai}) instead of paying at his own workplace`);
  // CPI drift
  const gi = o.prices.now.general, fi = o.prices.now.food;
  ok(gi > 1.02 && gi < 1.09, `general CPI after two years ${gi} (≈ +2.5%/yr)`);
  ok(fi > 1.01 && fi < 1.14, `food index after two years ${fi} (≈ +3.5%/yr, noisier)`);
  // menus change only by notice → change, ≥14 days apart, never downwards
  const notices = A.life.events.recent({ type: 'priceNotice', limit: 500 }), changes = A.life.events.recent({ type: 'priceChange', limit: 500 });
  ok(changes.every((c) => { const n = A.life.events.get(c.causes[0]); return n && n.type === 'priceNotice' && c.t - n.t >= 14 * 24 - 1 && c.effects.to > c.effects.from; }), `every price change follows its notice by ≥14 days (${notices.length} notices, ${changes.length} changes)`);
  ok(Object.values(o.prices.menus).every((m) => m.price >= m.base), 'no menu price ever falls below today\'s');
  // the shop
  const sd = o.shop.days.filter((d) => d.open);
  const perDay = sd.reduce((s, d) => s + d.customers, 0) / sd.length;
  ok(perDay > 60 && perDay < 160, `Ramen Hoshi serves ~100 a day (${Math.round(perDay)})`);
  const c = A.eco.customers(A.life.calendar.tOf('2027-08-14', 12.2));
  ok(c.open && c.factors.obon > 1, 'Obon lunch is busier (factor present)');
  ok(!A.eco.customers(A.life.calendar.tOf('2027-01-01', 12)).open && !A.eco.customers(A.life.calendar.tOf('2027-06-02', 12)).open, 'closed New Year\'s Day and Wednesdays');
  // institutions
  ok(bills.some((b) => b.kind === 'lease') && A.life.events.recent({ type: 'leaseRenewed' }).length === 1 && o.lease.next === '2029-04-03', 'the lease renewal notice and renewal happen (2027-04), next in 2029');
  ok(bills.some((b) => b.kind === 'scooterTax' && b.periodStart === '2027-04-01'), 'light vehicle tax billed in May 2027 (not 2026, which predates go-live)');
  ok(bills.some((b) => b.kind === 'scooterInsurance' && b.status === 'paid'), 'scooter insurance renewal paid');
  ok(bills.filter((b) => b.kind === 'nhi' && b.status === 'paid').length >= 12, 'NHI slips paid at the konbini/post office/bank');
  ok(A.life.events.recent({ type: 'ruleChange', limit: 20 }).some((e) => e.effects.rule === 'si-size-36' && e.effects.covered === false), 'Oct 2027 size rule recorded; Ramen Hoshi (individual restaurant) stays outside cover');
  ok(A.life.events.recent({ type: 'wageReview', limit: 5 }).length >= 2, 'a wage review every April');
  ok(A.life.events.recent({ type: 'minimumWage', limit: 5 }).length >= 1 && A.eco.wage() >= 1153, `the Dec 2027 minimum-wage rise lifts his rate (${A.eco.wage()})`);
  ok(A.life.events.recent({ type: 'money', limit: 5000 }).some((e) => e.effects.cat === 'medical' && e.effects.net === -1350), 'clinic visit: 30% copay of ¥4,500 = ¥1,350');
  // belief vs truth
  ok(o.belief.lastSeen.source.length > 0 && typeof o.belief.truthGap === 'number', 'belief of the bank balance is tracked against the truth');
  // a [money] line for every move
  const moneyEvents = A.life.events.recent({ type: 'money', limit: 100000 });
  ok(A.lines.filter((l) => l.startsWith('[money] ')).length >= moneyEvents.length, 'a [money] log line for every move');
  // cost and size
  const size = JSON.stringify(A.eco.serialize()).length;
  ok(size < 200 * 1024, `economy.json stays compact (${Math.round(size / 1024)} KB)`);
  ok(A.tickMs / A.ticks < 2, `average tick ${(A.tickMs / A.ticks).toFixed(3)} ms (max ${A.maxTick.toFixed(1)} ms incl. hour/day boundaries)`);
}

// ====================================================================== determinism and restart
section('determinism');
{
  const B = simulate({ dir: tmp('b') });
  const ea = fs.readFileSync(path.join(A.life.dir, 'events.jsonl')), eb = fs.readFileSync(path.join(B.life.dir, 'events.jsonl'));
  ok(Buffer.compare(ea, eb) === 0, 'two runs give byte-identical events.jsonl');
  const C = simulate({ dir: tmp('c'), restartAt: 333 });
  const ec = fs.readFileSync(path.join(C.life.dir, 'events.jsonl'));
  ok(Buffer.compare(ea, ec) === 0, 'a mid-run restart (serialize → load) gives the same event stream');
  ok(JSON.stringify(A.eco.balance()) === JSON.stringify(C.eco.balance()), 'and the same balances');
}

// ====================================================================== shorter shifts (6.5 h × ~20 days)
section('6.5-hour shifts');
{
  const D = simulate({ dir: tmp('d'), days: 120, shiftHours: 6.5, choices: false });
  const s = D.eco.observe().wages.payslips.slice(1, -1);
  ok(s.length >= 2 && s.every((p) => p.gross >= 125000 && p.gross <= 165000), `gross ¥130–160k a month for ~6.5 h × ~21 days (${s.map((p) => p.gross).join(', ')})`);
}

// ====================================================================== a slow month cuts hours (forced by config)
section('hours cut');
{
  const dir = tmp('cut');
  const life = createLife({ dir, seed: 'takeshi', town, log: () => {} });
  const mind = fakeMind();
  const eco = createEconomy({ ...life.deps({ mindView: () => mind.view() }), mindLedger: (d, b, w) => mind._money(d, b, w), config: { shop: { slow: { ratio: 5, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], cutTo: 15 } } } });
  mind.economy = eco;
  eco.load(null, { t: T0, mind: mind.view() });
  for (let t = T0; t < T0 + 24 * 45; t += 0.25) {
    const h = t % 24, work = h >= 7 && h < 16 && ![0, 3].includes((Math.floor(t / 24) + 1) % 7);
    eco.tick({ t, activity: work ? { state: 'activity', kind: 'work', place: town.resident.work.name } : { state: 'activity', kind: 'home', placeId: 'home' }, weather: 'cloudy' });
  }
  const cut = life.events.recent({ type: 'hoursCut' })[0];
  ok(!!cut && cut.causes.some((c) => c.cond === 'customersPerDay'), 'a slow month → Mr. Sato cuts hours, with the customer count as the cause');
  const inside = life.calendar.tOf(cut.effects.from, 9) + 24 * ((8 - life.calendar.day(life.calendar.gameDayOf(cut.effects.from)).dow) % 7 || 1);
  const s = eco.schedule(inside);
  ok(!s.workday || s.end === 15, `schedule() inside the cut ends at 15:00 (${JSON.stringify(s)})`);
  ok(life.events.recent({ type: 'ownerSays', limit: 50 }).some((e) => e.causes[0] === cut.id), 'he is told at work');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
