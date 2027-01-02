// economy/index.mjs: money, prices, work and institutions for the Persistent Life (contract: ../CONTRACT.md, plan §6.3).
//
// Truth: three purses (cash in his wallet, his shinkin bank account, a prepaid IC card). Every move is one ledger row
// (economy.json keeps the recent ones; economy-ledger.jsonl keeps all of them, append-only), one 'money' event and one
// `[money]` log line. The Mind's st.wallet stays the total of the three purses: every move that changes the total is
// mirrored to the Mind's own ledger (deps.mindLedger), and every move the Mind makes on its own (meals, fares, goal
// purchases, catch-up estimates) reaches the economy through fromMind() — so the two books agree at every instant.
// Internal moves (ATM withdrawal, IC top-up) change no total and are not mirrored.
//
// Belief vs truth: he knows his cash and IC card exactly; his bank balance only as last seen on an ATM slip or bankbook,
// plus what he was told since (payslips, bill notices, his own card payments). Bills reach him in the mailbox at home.
//
// Never retroactive: nothing is charged for any period before the economy went live (st.since). Rent switches from the
// Mind's ¥2,000/night to ¥42,000/month at the first month boundary (the Mind charges nights before rent.cutoverDay,
// the economy every month from then on); wages switch from instant credit to monthly payroll at st.since.

import { CONFIG as DEFAULTS } from './config.mjs';
import { loadExtraPlaces, isOpen as placeOpen } from './places.mjs';
import { createIndex, bodyPriceOf, MENU_KINDS, MENU_CAT, GOODS, catOf, seasonalMul, shelfRound, ymOf, ymStr } from './prices.mjs';
import { createShopModel } from './shop.mjs';
import { withholdingMonthly, annualIncomeTax, residentTaxAnnual, nhiAnnual, instalments } from './tax.mjs';

export const CONFIG = DEFAULTS;
const ACCTS = ['cash', 'bank', 'ic'];
const yen = (n) => `${n < 0 ? '−' : ''}¥${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const sgn = (n) => (n < 0 ? `−¥${Math.abs(Math.round(n)).toLocaleString('en-US')}` : `+¥${Math.round(n).toLocaleString('en-US')}`);
const r2 = (x) => Math.round(x * 100) / 100;
const pad2 = (n) => String(n).padStart(2, '0');
const clone = (o) => JSON.parse(JSON.stringify(o));
const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = v && typeof v === 'object' && !Array.isArray(v) && a?.[k] && typeof a[k] === 'object' ? merge(a[k], v) : v; return o; };
const WORK_KINDS = new Set(['work']);
const HOME_KINDS = new Set(['home', 'sleep']);
const HANDLED = new Set(['earned', 'paid', 'activityStart', 'cooked', 'mealAtHome']);
const MEDICAL_TYPES = new Set(['medicalFee', 'treated', 'treatment', 'clinicVisit', 'hospitalDischarge', 'prescription']);

export function createEconomy(deps = {}) {
  const cfg = merge(DEFAULTS, deps.config || {});
  const { rng, events, store, calendar } = deps;
  if (!rng || !events || !calendar) throw new Error('createEconomy: rng, events and calendar are required');
  const climate = deps.climate || null;
  const town = deps.town || { places: [], npcs: [], resident: {} };
  const extra = deps.places || loadExtraPlaces();
  const byId = new Map(extra.map((p) => [p.id, p]));
  const shopModel = createShopModel(cfg, rng, calendar);
  const job = (() => { const W = town.resident?.work || {}; return { place: W.name || cfg.shop.place, shift: Array.isArray(W.shift) ? [...W.shift] : [7, 16], daysOff: Array.isArray(W.daysOff) ? [...W.daysOff] : [0, 3], wage: W.wagePerHour || 1100, pos: W.spot || { x: W.x ?? 0, z: W.z ?? 0 } }; })();
  const homePos = town.resident?.home ? { x: town.resident.home.x, z: town.resident.home.z } : null;

  let st = null, idx = null, echo = false, lastPaid = null;
  const seen = new Set();

  // ---------------------------------------------------------------- calendar helpers
  const gOf = (t) => Math.floor(t / 24) + 1;
  const dayOf = (t) => calendar.day(gOf(t));
  const hourOf = (t) => t - Math.floor(t / 24) * 24;
  const tOfDate = (date, hour = 0) => calendar.tOf(date, hour);
  const iso = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  const dim = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  const addMonths = (y, m, k) => { const z = y * 12 + (m - 1) + k; return [Math.floor(z / 12), (z % 12) + 1]; };
  const businessDay = (date) => calendar.day(calendar.gameDayOf(date));
  /** The date itself or, if a weekend/holiday, the previous business day (payday rule). */
  function prevBusiness(date) { let g = calendar.gameDayOf(date); for (let k = 0; k < 7; k++) { const d = calendar.day(g); if (!d.isOffDay) return d.date; g--; } return date; }
  /** …or the next business day (debit and due dates). */
  function nextBusiness(date) { let g = calendar.gameDayOf(date); for (let k = 0; k < 7; k++) { const d = calendar.day(g); if (!d.isOffDay) return d.date; g++; } return date; }
  const shortDate = (date) => { const [, m, d] = date.split('-').map(Number); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}`; };
  const name = () => mind()?.identity?.name || 'Takeshi Moriyama';
  const mind = () => { try { return deps.mindView?.() || null; } catch { return null; } };
  const ageAt = (t) => { try { return calendar.ageAt(t, name()); } catch { return 62; } };

  function weatherAt(t, fallback) {
    if (climate?.at) {
      try {
        const s = climate.at(t);
        if (s?.typhoon && (s.typhoon.phase === 'passing' || s.typhoon.phase === 'approaching') && s.typhoon.warning !== 'none') return 'typhoon';
        if (s?.snow) return 'snow';
        if (s?.precip === 'heavy') return 'storm';
        if (s?.label) return s.label;
      } catch { /* fall through */ }
    }
    const w = typeof fallback === 'string' ? fallback : fallback?.state || fallback?.label || st?.weatherNow || 'cloudy';
    return /storm|thunder/.test(w) ? 'storm' : /rain|drizzle|shower/.test(w) ? 'rain' : /snow/.test(w) ? 'snow' : /clear|sun/.test(w) ? 'clear' : 'cloudy';
  }
  const tempAt = (t) => { try { const s = climate?.at?.(t); return Number.isFinite(s?.tempC) ? s.tempC : null; } catch { return null; } };

  // ---------------------------------------------------------------- places
  const townPlace = (key) => {
    if (!key) return null;
    const k = String(key);
    return town.places?.find((p) => p.id === k || p.name === k) || null;
  };
  function placeOf(key) {
    if (!key) return null;
    if (typeof key === 'object') return key;
    const k = String(key);
    if (byId.has(k)) return byId.get(k);
    for (const p of extra) if (p.name === k || p.kind === k) return p;
    return townPlace(k);
  }
  const accepts = (place, method) => {
    if (!place) return method === 'cash';
    const s = place.services || {};
    if (method === 'cash') return s.cash !== false;
    if (method === 'card') return !!(s.card || s.qr);
    return false;
  };
  const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.z - b.z) : 0);

  // ---------------------------------------------------------------- the ledger
  function bump(map, k, v) { map[k] = (map[k] || 0) + v; }
  function monthRec(ym) {
    let m = st.months[ym];
    if (!m) { m = st.months[ym] = { ym, open: total(), income: {}, spend: {}, internal: 0, rows: 0 }; trimMonths(); }
    return m;
  }
  function trimMonths() { const ks = Object.keys(st.months).sort(); while (ks.length > cfg.keep.months) delete st.months[ks.shift()]; }
  const total = () => st.accounts.cash + st.accounts.bank + st.accounts.ic;

  /**
   * One move of money. legs = [{ acct, delta }] (one leg for pay/receive, two for an internal transfer).
   * meta: { t, kind:'pay'|'receive'|'transfer'|'fee', cat, what, place?, method?, bucket?, causes?, bill?, known?, fromMind? }
   */
  function move(legs, meta) {
    const t = meta.t;
    if (Math.floor(t) > st.lastHour) advance(t);         // a move from the Mind just after midnight: close the books first
    const n0 = st.rowSeq;
    const d = dayOf(t), ym = d.date.slice(0, 7);
    const m = monthRec(ym);                               // opened with the total before this move
    const rows = [];
    for (const { acct, delta } of legs) {
      const dd = Math.round(delta);
      if (!dd) continue;
      st.accounts[acct] += dd;
      const row = { n: ++st.rowSeq, t: r2(t), day: d.gameDay, acct, delta: dd, bal: st.accounts[acct], kind: meta.kind, cat: meta.cat || 'other', what: String(meta.what || '').slice(0, 80) };
      if (meta.place) row.place = meta.place;
      if (meta.method) row.method = meta.method;
      if (legs.length > 1) row.x = n0 + 1;
      if (meta.fromMind) row.src = 'mind';
      if (meta.bill) row.bill = meta.bill;
      rows.push(row);
      const day = st.day;
      if (dd > 0) bump(day.in, acct, dd); else bump(day.out, acct, -dd);
      day.rows++;
    }
    if (!rows.length) return null;
    const net = rows.reduce((s, r) => s + r.delta, 0);
    m.rows += rows.length;
    if (meta.kind === 'transfer') m.internal += Math.abs(rows[0].delta);
    else if (net > 0) bump(m.income, meta.cat || 'other', net); else bump(m.spend, meta.cat || 'other', -net);
    // belief: card/bank moves he knows about adjust his reckoning
    if (rows.some((r) => r.acct === 'bank') && meta.known) st.belief.adj += rows.filter((r) => r.acct === 'bank').reduce((s, r) => s + r.delta, 0);
    // event + log line
    const pname = meta.place ? placeOf(meta.place)?.name || meta.place : null;
    const where = pname && !String(meta.what || '').includes(pname) ? ` · ${pname}` : '';
    const legTxt = rows.map((r) => `${r.acct} ${sgn(r.delta)}`).join(', ');
    const after = rows.map((r) => `${r.acct} ${yen(r.bal)}`).join(', ');
    const line = meta.kind === 'transfer'
      ? `[money] ${meta.what}: ${legTxt} → ${after}`
      : `[money] ${legTxt} · ${meta.what}${where}${meta.method && meta.method !== rows[0].acct ? ` (${meta.method})` : ''} → ${after}`;
    const bucket = meta.kind === 'transfer' ? null : meta.bucket || (net > 0 ? 'earned' : meta.cat === 'rent' ? 'rent' : 'spent');
    const mirror = meta.kind !== 'transfer' && !meta.fromMind && net !== 0;
    const id = events.emit({
      type: 'money', t, place: meta.place, causes: meta.causes || [], perceived: meta.perceived ?? (meta.kind === 'transfer' || rows.some((r) => r.acct !== 'bank') ? true : 'partial'),
      effects: { rows: rows.map((r) => r.n), legs: rows.map((r) => [r.acct, r.delta, r.bal]), kind: meta.kind, cat: meta.cat, method: meta.method, net, total: total(), bucket, mirror: mirror ? 'mind' : meta.fromMind ? 'from-mind' : 'internal', ...(meta.bill ? { bill: meta.bill } : {}) },
      text: `${meta.what} ${sgn(net || rows[0].delta)}`, line,
    });
    for (const r of rows) { r.ev = id; st.rows.push(r); try { store?.append?.('economy-ledger', r); } catch { /* the jsonl is a copy */ } }
    if (st.rows.length > cfg.keep.rows) st.rows.splice(0, st.rows.length - cfg.keep.rows);
    if (mirror && deps.mindLedger) {
      echo = true;
      try { deps.mindLedger(net, bucket, meta.what, { t, ev: id, cat: meta.cat }); } catch { /* the Mind's book is checked at midnight */ }
      finally { echo = false; }
    }
    return { id, rows, net };
  }

  // ---------------------------------------------------------------- paying and receiving
  /** Choose the purse for a payment of `amount` at `place`: cash first under ¥10k where cash is taken, else card. */
  function chooseMethod(amount, place, prefer) {
    const cash = st.accounts.cash;
    if (prefer === 'ic') return st.accounts.ic >= amount ? 'ic' : cash >= amount ? 'cash' : 'card';
    if (prefer === 'bank' || prefer === 'debit') return 'bank';
    const cardOk = accepts(place, 'card');
    if (prefer === 'card' && cardOk) return 'card';
    if (cash >= amount && (amount < cfg.card.prefersCashBelow || !cardOk)) return 'cash';
    if (cardOk) return 'card';
    return cash >= amount ? 'cash' : 'short';
  }
  function payNow(amount, meta) {
    amount = Math.round(amount);
    if (amount <= 0) return null;
    const place = placeOf(meta.place);
    let method = meta.method && meta.method !== 'auto' ? meta.method : chooseMethod(amount, place, meta.prefer);
    if (method === 'ic' && st.accounts.ic < amount) { topUpIC(meta.t, amount); }
    if (method === 'short') {
      // the body already settled it (a cash-only place, not enough cash): record it from the bank, flagged
      method = 'card';
      events.emit({ type: 'cashShort', t: meta.t, place: meta.place, causes: meta.causes || [], perceived: true, effects: { amount, cash: st.accounts.cash }, text: `not enough cash for ${yen(amount)} at ${place?.name || meta.place}` });
      st.anomalies.push({ t: r2(meta.t), kind: 'cashShort', amount, place: meta.place }); if (st.anomalies.length > 50) st.anomalies.shift();
    }
    const acct = method === 'card' || method === 'bank' || method === 'debit' ? 'bank' : method === 'ic' ? 'ic' : 'cash';
    return move([{ acct, delta: -amount }], { ...meta, kind: meta.kind || 'pay', method, known: meta.known ?? (method === 'card') });
  }
  function topUpIC(t, need = 0) {
    const amt = Math.max(cfg.ic.topUp, Math.ceil(Math.max(0, need - st.accounts.ic) / 1000) * 1000);
    if (st.accounts.cash >= amt) return move([{ acct: 'cash', delta: -amt }, { acct: 'ic', delta: amt }], { t, kind: 'transfer', cat: 'internal', what: 'IC card top-up at the ticket machine', perceived: true });
    return null;
  }

  // ---------------------------------------------------------------- belief
  function sawBalance(t, source, placeId, causes = []) {
    st.belief = { bank: st.accounts.bank, t: r2(t), source, adj: 0 };
    return events.emit({ type: 'balanceSeen', t, place: placeId, causes, perceived: true, effects: { bank: st.accounts.bank, source }, text: `saw his bank balance (${source}): ${yen(st.accounts.bank)}` });
  }
  const believedBank = () => st.belief.bank + st.belief.adj;

  // ---------------------------------------------------------------- the price index and prices
  const ymNow = (t) => { const d = dayOf(t); return ymOf(d.year, d.month); };
  const index = (cat, t) => idx.index(cat, ymNow(t));
  function menuKey(kind, place) { const p = placeOf(place); return p?.id || (kind === 'yatai' ? 'yatai' : `${kind}:${place}`); }
  function menuOf(kind, place) {
    const key = menuKey(kind, place);
    let m = st.menus[key];
    if (!m) {
      const p = placeOf(place);
      const base = p?.cost ?? bodyPriceOf(kind, p?.name || place);
      m = st.menus[key] = { kind, name: p?.name || String(place || kind), base, price: base, since: r2(st.since), history: [] };
    }
    return m;
  }
  /**
   * price(itemOrKind, place, t, opts) → yen.
   *   itemOrKind: a menu kind ('eat' | 'cafe' | 'shop' | 'yatai' | 'kiosk') → the posted menu price at `place`;
   *               a GOODS id ('petrol_l', 'kerosene_18l', …);
   *               a catalogue item object { id, price|base, tags?, cat? } (the home module's CATALOGUE entries).
   *   opts.staff: true → his own staff price at Ramen Hoshi (makanai 0 on a shift day once, else 50% off).
   */
  function price(item, place, t = st.lastT, opts = {}) {
    if (typeof item === 'string' && MENU_KINDS.has(item)) {
      const m = menuOf(item, place);
      if (opts.staff && (placeOf(place)?.name === cfg.shop.place || place === cfg.shop.placeId)) {
        const meal = staffMeal(t);
        return meal.available ? 0 : Math.round(m.price * (1 - cfg.shop.staffMeal.offDayDiscount) / 10) * 10;
      }
      return m.price;
    }
    const it = typeof item === 'string' ? GOODS[item] : item;
    if (!it) return 0;
    const base = it.base ?? it.price ?? 0;
    const p = placeOf(place);
    const pk = p?.kind || (typeof place === 'string' ? place : 'supermarket');
    const level = cfg.placeLevel[pk] ?? 1;
    const d = dayOf(t);
    const v = base * index(catOf(it), t) * seasonalMul(cfg, it, d.month) * level;
    return shelfRound(v, pk, it.round);
  }

  // ---------------------------------------------------------------- work: schedule, payroll, staff meal
  function wageAt(t) { let w = st.payroll.wage0; for (const c of st.wages) if (c.t <= t) w = c.to; return w; }
  /** His shift on the day of t: { workday, start, end, reason } (the current pattern is the truth; cuts/extra shifts on top). */
  function schedule(t) {
    const d = dayOf(t);
    const offer = st.shop.offers.find((o) => o.date === d.date && o.answer === 'accepted');
    if (offer) return { workday: true, start: offer.start, end: offer.end, reason: `extra shift (${offer.why})`, offer: offer.id };
    const off = job.daysOff.includes(d.dow);
    if (off) return { workday: false, reason: 'day off' };
    if (cfg.enforceSchedule && !shopModel.isOpenDay(d)) return { workday: false, reason: 'the shop is closed' };
    const cut = st.shop.cut && d.date >= st.shop.cut.from && d.date <= st.shop.cut.to ? st.shop.cut : null;
    return { workday: true, start: job.shift[0], end: cut ? cut.end : job.shift[1], reason: cut ? `hours cut (${cut.why})` : 'usual shift' };
  }
  function staffMeal(t) {
    const d = dayOf(t), h = hourOf(t), S = cfg.shop.staffMeal;
    const worked = (st.payroll.todayHours?.day === d.gameDay ? st.payroll.todayHours.h : 0);
    const available = st.mealDay !== d.gameDay && worked >= S.minHoursWorked && h >= S.window[0] && h < S.window[1];
    return { available, price: 0, worked: r2(worked) };
  }
  /** Closing date (the 20th) of the pay period containing t. */
  function periodOf(t) {
    const d = dayOf(t);
    const [y, m] = d.dom <= cfg.payroll.closingDom ? [d.year, d.month] : addMonths(d.year, d.month, 1);
    return iso(y, m, cfg.payroll.closingDom);
  }
  const paydayOf = (closing) => { const [y, m] = closing.split('-').map(Number); return prevBusiness(iso(y, m, cfg.payroll.payDom)); };

  function accrue(ev, t, causes) {
    const hours = Number(ev.hours) || (Number(ev.amount) ? Number(ev.amount) / (job.wage || 1100) : 0);
    if (!(hours > 0)) return;
    const rate = wageAt(t), amount = Math.round(hours * rate);
    const key = periodOf(t);
    const a = st.payroll.accrual[key] || (st.payroll.accrual[key] = { hours: 0, gross: 0, n: 0, firstT: r2(t), lastT: r2(t) });
    a.hours = r2(a.hours + hours); a.gross += amount; a.n++; a.lastT = r2(t);
    const d = dayOf(t);
    if (st.payroll.todayHours?.day !== d.gameDay) st.payroll.todayHours = { day: d.gameDay, h: 0 };
    st.payroll.todayHours.h = r2(st.payroll.todayHours.h + hours);
    if (ev.amount && Math.round(ev.amount) !== amount) st.payroll.rateGap = (st.payroll.rateGap || 0) + amount - Math.round(ev.amount);
  }

  function runPayroll(t, closing) {
    const a = st.payroll.accrual[closing];
    delete st.payroll.accrual[closing];
    if (!a || a.gross <= 0) return;
    const [py, pm] = closing.split('-').map(Number);
    const [sy, sm] = addMonths(py, pm, -1);
    const periodFrom = iso(sy, sm, cfg.payroll.closingDom + 1), gross = a.gross;
    const ded = {};
    ded.employmentInsurance = Math.round(gross * cfg.payroll.employmentInsurance);
    if (st.si.enrolled) {
      ded.health = Math.round(gross * cfg.socialInsurance.health);
      if (ageAt(t) >= 40 && ageAt(t) < 65) ded.care = Math.round(gross * cfg.socialInsurance.care);
      ded.pension = ageAt(t) < 70 ? Math.round(gross * cfg.socialInsurance.pension) : 0;
    }
    const social = Object.values(ded).reduce((s, v) => s + v, 0);
    ded.incomeTax = withholdingMonthly(gross - social, cfg.payroll.withholding);
    const pd = dayOf(t);
    // resident tax by special collection (June pay … May pay), only for fiscal years that began after go-live
    const rt = st.residentTax;
    if (rt && rt.monthly && rt.monthly[`${pd.year}-${pad2(pd.month)}`]) ded.residentTax = rt.monthly[`${pd.year}-${pad2(pd.month)}`];
    // 年末調整 on the December payslip for a calendar year the payroll covered from January
    const y = st.payroll.ytd.year === pd.year ? st.payroll.ytd : (st.payroll.ytd = { year: pd.year, gross: 0, withheld: 0, social: 0, full: st.since <= tOfDate(`${pd.year}-01-01`) });
    let yearEnd = 0;
    if (pd.month === 12 && y.full) {
      const annual = annualIncomeTax(y.gross + gross, y.social + social + (st.nhiPaidByYear[pd.year] || 0), cfg.payroll.yearEnd);
      yearEnd = (y.withheld + ded.incomeTax) - annual;   // > 0 refund, < 0 extra
      ded.yearEndAdjustment = -yearEnd;
    }
    const deductions = Object.values(ded).reduce((s, v) => s + v, 0);
    const net = gross - deductions;
    y.gross += gross; y.withheld += ded.incomeTax - (pd.month === 12 && y.full ? yearEnd : 0); y.social += social;
    const slip = { period: [periodFrom, closing], payday: pd.date, hours: a.hours, shifts: a.n, rate: wageAt(a.lastT), gross, deductions: ded, net, t: r2(t) };
    const pid = events.emit({ type: 'payslip', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [{ cond: 'hoursWorked', value: a.hours }, { cond: 'payPeriod', value: `${periodFrom}..${closing}` }], perceived: false,
      effects: slip, text: `payslip ${shortDate(periodFrom)}–${shortDate(closing)}: gross ${yen(gross)}, deductions ${yen(deductions)}, net ${yen(net)}`,
      line: `[money] Payslip (Ramen Hoshi, ${shortDate(periodFrom)}–${shortDate(closing)}): ${a.hours.toFixed(1)} h × ${yen(slip.rate)} = gross ${yen(gross)} · deductions ${yen(deductions)} (${Object.entries(ded).filter(([, v]) => v).map(([k, v]) => `${k} ${yen(v)}`).join(', ')}) · net ${yen(net)} by transfer` });
    const m = move([{ acct: 'bank', delta: net }], { t, kind: 'receive', cat: 'wages', what: `wages ${shortDate(periodFrom)}–${shortDate(closing)} (transfer from Ramen Hoshi)`, causes: [pid], bucket: 'earned', known: false, perceived: false });
    slip.ev = pid; slip.moveEv = m?.id; slip.handed = false;
    st.payroll.payslips.push(slip); if (st.payroll.payslips.length > cfg.keep.payslips) st.payroll.payslips.shift();
    bump(st.incomeByYear, pd.year, gross);
    bump(st.socialByYear, pd.year, social);
  }
  function handPayslips(t) {
    for (const s of st.payroll.payslips) {
      if (s.handed) continue;
      s.handed = true;
      st.belief.adj += s.net;
      events.emit({ type: 'payslipHanded', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [s.ev], perceived: true, effects: { net: s.net, gross: s.gross },
        text: `${cfg.shop.ownerName} hands him his payslip: net ${yen(s.net)}`, line: `· ${name()} gets his payslip from ${cfg.shop.ownerName}: ${yen(s.gross)} gross, ${yen(s.net)} into his account` });
      st.known.push({ t: r2(t), text: `Payslip for ${shortDate(s.period[0])}–${shortDate(s.period[1])}: ${s.hours.toFixed(0)} h, gross ${yen(s.gross)}, deductions ${yen(s.gross - s.net)}, ${yen(s.net)} paid into my account on ${shortDate(s.payday)}.` });
    }
    trimKnown();
  }
  const trimKnown = () => { if (st.known.length > 12) st.known.splice(0, st.known.length - 12); };

  // ---------------------------------------------------------------- bills
  function issueBill(t, b) {
    if (!b.periodStart || b.periodStart < st.sinceDate) {
      st.anomalies.push({ t: r2(t), kind: 'retroactiveBillRefused', bill: b.kind, periodStart: b.periodStart || null }); if (st.anomalies.length > 50) st.anomalies.shift();
      return null;
    }
    // a slip that comes in the same envelope as another (seenWith) is seen when that envelope is opened, not before
    const bill = { id: `b${++st.bills.seq}`, status: 'open', issuedT: r2(t), seen: !b.mail && !b.seenWith, remind: 0, ...b };
    bill.dueT = tOfDate(bill.due, bill.method === 'debit' ? 9 : 24);
    bill.ev = events.emit({ type: 'bill', t, place: b.from, causes: b.causes || [], perceived: !b.mail && !b.seenWith,
      effects: { id: bill.id, kind: bill.kind, amount: bill.amount, due: bill.due, method: bill.method, period: [bill.periodStart, bill.periodEnd], payAt: bill.payAt },
      text: `${bill.label}: ${yen(bill.amount)} (${bill.method === 'debit' ? 'bank debit' : 'pay by'} ${shortDate(bill.due)})`,
      line: `[money] Bill: ${bill.label} ${yen(bill.amount)} — ${bill.method === 'debit' ? `debit on ${shortDate(bill.due)}` : `slip, due ${shortDate(bill.due)}`}` });
    if (b.mail) st.mailbox.push({ t: r2(t), kind: 'bill', bill: bill.id, text: `${bill.label}: ${yen(bill.amount)}${bill.method === 'debit' ? ` (debited ${shortDate(bill.due)})` : ` — pay by ${shortDate(bill.due)}`}` });
    st.bills.open.push(bill);
    return bill;
  }
  function settleBill(bill, t, method, placeId, causes = []) {
    const meta = { t, cat: bill.cat, what: bill.label, place: placeId, bill: bill.id, causes: [bill.ev, ...causes], known: bill.seen || bill.kind === 'rent' || bill.kind === 'phone', bucket: bill.kind === 'rent' ? 'rent' : 'spent' };
    const r = method === 'debit' ? move([{ acct: 'bank', delta: -bill.amount }], { ...meta, kind: 'pay', method: 'debit', perceived: false }) : payNow(bill.amount, { ...meta, method: 'cash' });
    bill.status = 'paid'; bill.paidT = r2(t); bill.paidBy = method; bill.payEv = r?.id;
    st.bills.open = st.bills.open.filter((x) => x !== bill);
    st.bills.history.push(bill); if (st.bills.history.length > cfg.keep.bills) st.bills.history.shift();
    if (bill.kind === 'scooterInsurance') st.scooter.insuredUntil = bill.coverTo;
    if (bill.kind === 'nhi') bump(st.nhiPaidByYear, dayOf(t).year, bill.amount);
    return r;
  }
  function runDebits(t) {
    const today = dayOf(t).date;
    for (const b of [...st.bills.open]) {
      if (b.method !== 'debit' || b.due > today) continue;
      if (st.accounts.bank >= b.amount) settleBill(b, t, 'debit');
      else {
        b.method = 'slip'; b.payAt = ['konbini', 'bank', 'post'];
        b.due = nextBusiness(calendar.dateOf(gOf(t) + 14)); b.dueT = tOfDate(b.due, 24);
        events.emit({ type: 'debitFailed', t, causes: [b.ev], perceived: false, effects: { bill: b.id, amount: b.amount, bank: st.accounts.bank }, text: `the bank could not debit ${b.label}` });
        st.mailbox.push({ t: r2(t), kind: 'notice', bill: b.id, text: `Payment notice: the debit for ${b.label} (${yen(b.amount)}) failed; pay by ${shortDate(b.due)}` });
      }
    }
    for (const b of st.bills.open) {
      if (b.method !== 'slip' || b.status !== 'open') continue;
      const late = (t - b.dueT) / 24;
      if (late >= 20 * (b.remind + 1) && b.remind < 3) {
        b.remind++;
        events.emit({ type: 'billReminder', t, causes: [b.ev], perceived: false, effects: { bill: b.id, n: b.remind, daysLate: Math.round(late) }, text: `reminder ${b.remind} for ${b.label}`,
          line: `[money] Reminder ${b.remind}: ${b.label} ${yen(b.amount)} unpaid since ${shortDate(b.due)} (no late fee: under ¥1,000 of interest)` });
        st.mailbox.push({ t: r2(t), kind: 'reminder', bill: b.id, text: `Reminder (督促状): ${b.label} ${yen(b.amount)} was due ${shortDate(b.due)}` });
      }
    }
  }

  // ---- recurring obligations (all from st.since forward)
  function utilityMonth(ym) {
    let u = st.usage[ym];
    if (!u) { u = st.usage[ym] = { homeH: 0, awakeH: 0, heatH: 0, coolH: 0, meals: 0, rep: {} }; const ks = Object.keys(st.usage).sort(); while (ks.length > 4) delete st.usage[ks.shift()]; }
    return u;
  }
  function usageOf(ym, days) {
    const u = st.usage[ym] || { homeH: 0, awakeH: 0, heatH: 0, coolH: 0, meals: 0, rep: {} }, F = cfg.utilities.fallback;
    const kWh = u.rep.kWh ?? (F.kWhBase * days + F.kWhAwakeH * u.awakeH + F.kWhHeatH * u.heatH + F.kWhCoolH * u.coolH);
    const month = Number(String(ym).slice(5));
    const gas = u.rep.gasM3 ?? ((F.gasBase * days) * (cfg.utilities.fallback.heatMonths.includes(month) ? F.gasWinterMul : 1) + F.gasMealAtHome * u.meals);
    const water = u.rep.waterM3 ?? F.waterBase * days;
    return { kWh: Math.round(kWh), gasM3: r2(gas), waterM3: r2(water), reported: Object.keys(u.rep) };
  }
  function elecCharge(kWh, t) {
    const E = cfg.utilities.electricity; let left = kWh, prev = 0, sum = E.basic;
    for (const [upTo, rate] of E.tiers) { const take = Math.max(0, Math.min(left, upTo - prev)); sum += take * rate; left -= take; prev = upTo; if (left <= 0) break; }
    return Math.round(sum * index('energy', t));
  }
  /** Days of month ym that were covered by the economy (go-live mid-month → only the days from go-live). */
  function coveredDays(y, m) {
    const first = iso(y, m, 1), last = iso(y, m, dim(y, m));
    if (last < st.sinceDate) return 0;
    if (first >= st.sinceDate) return dim(y, m);
    return dim(y, m) - Number(st.sinceDate.slice(8)) + 1;
  }
  function monthlyBills(t, d) {
    const U = cfg.utilities;
    const [py, pm] = addMonths(d.year, d.month, -1);
    const pym = `${py}-${pad2(pm)}`;
    const startOf = (y, m) => (iso(y, m, 1) < st.sinceDate ? st.sinceDate : iso(y, m, 1));
    // electricity and gas for last month, on their notice days
    if (d.dom === U.electricity.noticeDom) {
      const days = coveredDays(py, pm);
      if (days > 0) { const u = usageOf(pym, days); issueBill(t, { kind: 'electricity', cat: 'utilities', label: `electricity ${pym} (${u.kWh} kWh)`, amount: elecCharge(u.kWh, t), due: nextBusiness(iso(d.year, d.month, U.electricity.debitDom)), method: 'debit', mail: true, from: 'Shikoku-area power company', periodStart: startOf(py, pm), periodEnd: iso(py, pm, dim(py, pm)), usage: u, causes: [{ cond: 'kWh', value: u.kWh }] }); }
    }
    if (d.dom === U.gas.noticeDom) {
      const days = coveredDays(py, pm);
      if (days > 0) { const u = usageOf(pym, days); const amt = Math.round((U.gas.basic * days / dim(py, pm) + U.gas.perM3 * u.gasM3) * index('energy', t)); issueBill(t, { kind: 'gas', cat: 'utilities', label: `LP gas ${pym} (${u.gasM3} m³)`, amount: amt, due: nextBusiness(iso(d.year, d.month, U.gas.debitDom)), method: 'debit', mail: true, from: 'LP gas dealer', periodStart: startOf(py, pm), periodEnd: iso(py, pm, dim(py, pm)), usage: u, causes: [{ cond: 'gasM3', value: u.gasM3 }] }); }
    }
    if (d.dom === U.water.noticeDom && U.water.months.includes(d.month)) {
      const [qy, qm] = addMonths(d.year, d.month, -2);
      const d1 = coveredDays(qy, qm), d2 = coveredDays(py, pm);
      if (d1 + d2 > 0) {
        const m3 = r2((d1 ? usageOf(`${qy}-${pad2(qm)}`, d1).waterM3 : 0) + (d2 ? usageOf(pym, d2).waterM3 : 0));
        const amt = Math.round((U.water.basic2m * (d1 + d2) / (dim(qy, qm) + dim(py, pm)) + U.water.perM3 * m3) * index('general', t));
        issueBill(t, { kind: 'water', cat: 'utilities', label: `water & sewer ${qy}-${pad2(qm)}/${pad2(pm)} (${m3} m³)`, amount: amt, due: nextBusiness(iso(d.year, d.month, U.water.debitDom)), method: 'debit', mail: true, from: 'town waterworks', periodStart: d1 ? startOf(qy, qm) : startOf(py, pm), periodEnd: iso(py, pm, dim(py, pm)), causes: [{ cond: 'waterM3', value: m3 }] });
      }
    }
    // phone: last month's plan, by debit (no paper bill)
    if (d.dom === 10) {
      const days = coveredDays(py, pm);
      if (days > 0) issueBill(t, { kind: 'phone', cat: 'phone', label: `mobile phone ${pym}`, amount: Math.round(cfg.phone.monthly * days / dim(py, pm)), due: nextBusiness(iso(d.year, d.month, cfg.phone.debitDom)), method: 'debit', mail: false, from: 'mobile carrier', periodStart: startOf(py, pm), periodEnd: iso(py, pm, dim(py, pm)) });
    }
    // rent: next month's rent on the 27th (or at once if the cutover month's 27th has already passed)
    if (d.dom === 1 || d.dom === cfg.rent.debitDom) rentDue(t, d);
    // scooter: light vehicle tax (owner on April 1 → slip in May), compulsory insurance renewal reminder
    if (st.scooter.owned) {
      if (d.month === 5 && d.dom === cfg.scooter.taxNoticeDom && st.scooter.taxYear !== d.year && tOfDate(`${d.year}-04-01`) >= st.since) {
        st.scooter.taxYear = d.year;
        issueBill(t, { kind: 'scooterTax', cat: 'scooter', label: `light vehicle tax ${d.year} (50cc)`, amount: cfg.scooter.lightVehicleTax, due: nextBusiness(`${d.year}-${cfg.scooter.taxDue}`), method: 'slip', payAt: ['konbini', 'post', 'bank', 'cityHall'], mail: true, from: 'town tax office', periodStart: `${d.year}-04-01`, periodEnd: `${d.year + 1}-03-31`, causes: [{ cond: 'ownerOnApril1', value: true }] });
      }
      const ins = st.scooter.insuredUntil;
      if (ins && !st.bills.open.some((b) => b.kind === 'scooterInsurance') && calendar.gameDayOf(ins) - d.gameDay === cfg.scooter.insuranceNoticeDays) {
        const [iy, im, idd] = ins.split('-').map(Number);
        issueBill(t, { kind: 'scooterInsurance', cat: 'scooter', label: `scooter compulsory insurance (自賠責) to ${iy + 1}-${pad2(im)}-${pad2(idd)}`, amount: cfg.scooter.insurance1y, due: ins, method: 'slip', payAt: ['konbini', 'workshop'], mail: true, from: 'insurer (renewal postcard)', periodStart: ins, periodEnd: iso(iy + 1, im, idd), coverTo: iso(iy + 1, im, idd) });
      }
    }
    // lease renewal notice, 60 days before
    if (st.lease.next && calendar.gameDayOf(st.lease.next) - d.gameDay === cfg.rent.noticeDaysBefore) {
      const fee = rng.draw(cfg.rent.renewalFeeP, 'economy', 'lease', 'renewalFee', st.lease.next) ? cfg.rent.monthly * cfg.rent.renewalFeeMonths : 0;
      const amt = fee + cfg.rent.fireInsurance;
      const [ly, lm, ld] = st.lease.next.split('-').map(Number);
      issueBill(t, { kind: 'lease', cat: 'housing', label: `lease renewal (fire insurance${fee ? ' + renewal fee' : ''})`, amount: amt, due: prevBusiness(iso(...addMonths(ly, lm, 0), Math.max(1, ld - 1))), method: 'slip', payAt: ['bank', 'konbini'], mail: true, from: 'the letting agent',
        periodStart: st.lease.next, periodEnd: iso(ly + cfg.rent.leaseYears, lm, ld), renewalFee: fee, causes: [{ cond: 'leaseEnds', value: st.lease.next }, { cond: 'renewalFeeCustom', value: fee > 0 }] });
    }
  }
  function rentDue(t, d) {
    const [ny, nm] = addMonths(d.year, d.month, 1);
    const targets = [];
    if (d.dom === cfg.rent.debitDom) targets.push([ny, nm]);
    if (d.dom === 1) targets.push([d.year, d.month]);     // a month whose 27th debit fell before go-live
    for (const [y, m] of targets) {
      const ym = `${y}-${pad2(m)}`;
      if (ym < st.rent.cutoverYm || (st.rent.paidThrough && ym <= st.rent.paidThrough)) continue;
      st.rent.paidThrough = ym;
      const bill = issueBill(t, { kind: 'rent', cat: 'rent', label: `rent ${ym}`, amount: cfg.rent.monthly, due: d.date, method: 'debit', mail: false, from: 'the letting agent', periodStart: `${ym}-01`, periodEnd: iso(y, m, dim(y, m)) });
      if (bill) settleBill(bill, t, 'debit');
    }
  }
  function yearlyNotices(t, d) {
    // NHI: assessment notice on June 15 with 10 slips (June–March) for this fiscal year (prorated in the go-live year)
    if (d.month === cfg.nhi.noticeMonth && d.dom === cfg.nhi.noticeDom && !st.si.enrolled) nhiAssess(t, d.year);
    // resident tax: the employer receives the special-collection notice in May; it starts with June's pay
    if (d.month === 5 && d.dom === 15) residentTaxAssess(t, d.year);
    // pension letter three months before his 65th birthday
    const nb = calendar.nextBirthday(t, name());
    if (!st.pension.letterT && nb.age === cfg.oldAgePension.claimAge) {
      const [by, bm, bd] = nb.date.split('-').map(Number);
      const [ly, lm] = addMonths(by, bm, -cfg.oldAgePension.letterMonthsBefore);
      if (d.date === iso(ly, lm, Math.min(bd, dim(ly, lm)))) {
        st.pension.letterT = r2(t); st.pension.birthday65 = nb.date;
        const id = events.emit({ type: 'pensionLetter', t, causes: [{ cond: 'age65On', value: nb.date }], perceived: false, effects: { birthday: nb.date }, text: 'the pension claim form (年金請求書) is mailed',
          line: `[money] The Japan Pension Service mails his pension claim form (he turns 65 on ${nb.date})` });
        st.mailbox.push({ t: r2(t), kind: 'letter', ev: id, text: `Pension claim form (年金請求書): I can claim my old-age pension from ${nb.date}. It has to be mailed back or taken to the counter.` });
      }
    }
  }
  function fyOf(d) { return d.month >= 4 ? d.year : d.year - 1; }
  /** Salary of calendar year y: payroll gross paid + an estimate for the part of the year before go-live. */
  function salaryOfYear(y) { return (st.incomeByYear[y] || 0) + (st.preIncome[y] || 0); }
  function nhiAssess(t, fyYear, transitional = false) {
    if (st.nhi[fyYear]) return;
    const fyStart = `${fyYear}-04-01`;
    const age = ageAt(tOfDate(fyStart));
    const a = nhiAnnual(salaryOfYear(fyYear - 1), age, fyStart, cfg.nhi);
    // months of cover in this FY that lie after go-live (never a month before it)
    let months = 0;
    for (let k = 0; k < 12; k++) { const [y, m] = addMonths(fyYear, 4, k); if (iso(y, m, 1) > st.sinceDate || (iso(y, m, 1) === st.sinceDate)) months++; }
    const annual = Math.round(a.annual * months / 12 / 100) * 100;
    st.nhi[fyYear] = { annual: a.annual, charged: annual, months, parts: a.parts, prevSalary: salaryOfYear(fyYear - 1) };
    const keys = Object.keys(st.nhi).sort(); while (keys.length > 4) delete st.nhi[keys.shift()];
    if (annual <= 0) return;
    const today = dayOf(t).date;
    const dues = cfg.nhi.instalmentMonths.map((m) => { const y = m >= 4 ? fyYear : fyYear + 1; return iso(y, m, dim(y, m)); }).filter((due) => due > today);
    const parts = instalments(annual, dues.length);
    const ev = events.emit({ type: 'nhiAssessment', t, causes: [{ cond: 'prevYearSalary', value: salaryOfYear(fyYear - 1) }, { cond: 'age', value: age }], perceived: false,
      effects: { fy: fyYear, annual: a.annual, charged: annual, months, instalments: parts }, text: `National Health Insurance FY${fyYear}: ${yen(annual)}`,
      line: `[money] National Health Insurance FY${fyYear}${transitional ? ' (the rest of the year)' : ''}: ${yen(annual)} for ${months} month${months === 1 ? '' : 's'} (est rates; income ${yen(salaryOfYear(fyYear - 1))}) in ${parts.length} slip${parts.length === 1 ? '' : 's'}` });
    dues.forEach((due, i) => {
      const [y, m] = due.split('-').map(Number);
      issueBill(t, { kind: 'nhi', cat: 'insurance', label: `National Health Insurance ${y}-${pad2(m)} (slip ${i + 1}/${dues.length})`, amount: parts[i], due: nextBusiness(due), method: 'slip', payAt: ['konbini', 'post', 'bank', 'cityHall'], mail: i === 0, seenWith: i === 0 ? null : 'first', from: 'town hall', periodStart: iso(y, m, 1) < st.sinceDate ? st.sinceDate : iso(y, m, 1), periodEnd: due, causes: [ev] });
    });
    // the later slips come in the same envelope as the first
    const batch = st.bills.open.filter((b) => b.kind === 'nhi' && b.causes?.[0] === ev);
    for (const b of batch) b.batch = batch[0].id;
  }
  function residentTaxAssess(t, year) {
    if (st.residentTax?.fy === year) return;
    if (tOfDate(`${year}-06-01`) < st.since) return;                  // the go-live fiscal year is not collected
    const prev = salaryOfYear(year - 1);
    const r = residentTaxAnnual(prev, (st.socialByYear[year - 1] || 0) + (st.nhiPaidByYear[year - 1] || 0), cfg.residentTax);
    const parts = instalments(r.annual, 12);
    const monthly = {};
    cfg.residentTax.months.forEach((m, i) => { const y = m >= 6 ? year : year + 1; if (parts[i]) monthly[`${y}-${pad2(m)}`] = parts[i]; });
    st.residentTax = { fy: year, annual: r.annual, parts: r.parts, monthly, prevSalary: prev };
    events.emit({ type: 'residentTax', t, actors: [cfg.shop.ownerId], causes: [{ cond: 'prevYearSalary', value: prev }], perceived: false, effects: st.residentTax,
      text: `resident tax FY${year}: ${yen(r.annual)} from June pay`, line: `[money] Resident tax FY${year}: ${yen(r.annual)} (income ${yen(prev)}), deducted from pay June–May` });
    st.known.push({ t: r2(t), text: `${cfg.shop.ownerName} has the resident-tax notice: about ${yen(parts[1] || parts[0] || 0)} a month comes off my pay from June.` }); trimKnown();
  }

  // ---------------------------------------------------------------- pension (65+)
  function pensionPay(t, d) {
    const P = st.pension;
    if (!P.claimedT || !P.startYm) return;
    if (!cfg.oldAgePension.payMonths.includes(d.month) || d.dom !== cfg.oldAgePension.payDom) return;
    // pays the two months before this one, plus any months owed since entitlement began
    const cur = `${d.year}-${pad2(d.month)}`;
    const months = [];
    let [y, m] = P.paidThrough ? addMonths(...P.paidThrough.split('-').map(Number), 1) : P.startYm.split('-').map(Number);
    while (`${y}-${pad2(m)}` < cur) { months.push(`${y}-${pad2(m)}`); [y, m] = addMonths(y, m, 1); }
    if (!months.length || tOfDate(`${d.year}-${pad2(d.month)}-01`) < P.claimedT + 40 * 24) return;
    const per = cfg.oldAgePension.basicMonthly + cfg.oldAgePension.earningsMonthly;
    const amt = per * months.length;
    P.paidThrough = months[months.length - 1];
    const ev = events.emit({ type: 'pensionPayment', t, causes: [P.claimEv], perceived: false, effects: { months, amount: amt }, text: `old-age pension ${months[0]}–${P.paidThrough}` });
    move([{ acct: 'bank', delta: amt }], { t: tOfDate(d.date, 9), kind: 'receive', cat: 'pension', what: `old-age pension (${months.length} months, ${months[0]}–${P.paidThrough})`, causes: [ev], bucket: 'earned', known: true });
  }

  // ---------------------------------------------------------------- Ramen Hoshi: hours, days, months, decisions
  function shopHour(t) {
    const w = weatherAt(t, st.weatherNow);
    const c = shopModel.customersAt(t, w, { priceRiseT: st.shop.lastRaiseT });
    const d = dayOf(t);
    const today = st.shop.today && st.shop.today.day === d.gameDay ? st.shop.today : (st.shop.today = { day: d.gameDay, date: d.date, customers: 0, hours: {}, weather: {} });
    if (c.open) { today.customers += c.count; today.hours[Math.floor(hourOf(t))] = c.count; today.weather[Math.floor(hourOf(t))] = w; }
    st.shop.hourly.push([Math.floor(t), c.count, w]); if (st.shop.hourly.length > cfg.keep.hours) st.shop.hourly.splice(0, st.shop.hourly.length - cfg.keep.hours);
  }
  function shopDayClose(t) {
    const d = dayOf(t), today = st.shop.today;
    if (!today || today.day !== d.gameDay) return;
    const bowl = menuOf('eat', cfg.shop.placeId).price;
    const revenue = Math.round(today.customers * bowl * cfg.shop.spendMul);
    const open = shopModel.isOpenDay(d);
    const costs = shopModel.dayCosts(revenue, index('ingredients', t), open, d.daysInMonth);
    const rec = { day: d.gameDay, date: d.date, open, customers: today.customers, revenue, costs: costs.total, profit: revenue - costs.total, hours: today.hours };
    st.shop.days.push(rec); if (st.shop.days.length > cfg.keep.days) st.shop.days.shift();
    if (st.shop.days.length > 14) delete st.shop.days[st.shop.days.length - 15].hours;
    const ym = d.date.slice(0, 7);
    const mm = st.shop.months[ym] || (st.shop.months[ym] = { customers: 0, revenue: 0, costs: 0, openDays: 0 });
    mm.customers += rec.customers; mm.revenue += revenue; mm.costs += costs.total; mm.openDays += open ? 1 : 0;
    const ks = Object.keys(st.shop.months).sort(); while (ks.length > cfg.keep.months) delete st.shop.months[ks.shift()];
    if (open) events.emit({ type: 'shopDay', t, place: cfg.shop.placeId, actors: [cfg.shop.ownerId], causes: [{ cond: 'weather', value: Object.values(today.weather)[0] || st.weatherNow }, ...(d.holiday ? [{ cond: 'holiday', value: d.holiday }] : []), ...d.periods.map((p) => ({ cond: 'period', value: p }))],
      perceived: 'partial', effects: { customers: rec.customers, revenue, costs: costs.total, hours: today.hours }, text: `Ramen Hoshi served ${rec.customers} customers` });
  }
  function shopMonthly(t, d) {
    const [py, pm] = addMonths(d.year, d.month, -1);
    const last = st.shop.months[`${py}-${pad2(pm)}`];
    // slow season: hours cut for the rest of this month (from the 8th), told a week ahead
    const perDay = (m) => (m && m.openDays ? m.customers / m.openDays : null);
    const ref = Object.entries(st.shop.months).filter(([k]) => k < `${py}-${pad2(pm)}`).map(([, m]) => perDay(m)).filter((x) => x);
    const baseline = ref.length ? ref.reduce((a, b) => a + b, 0) / ref.length : st.shop.baselinePerDay;
    const ratio = perDay(last) && baseline ? perDay(last) / baseline : 1;
    if (cfg.shop.slow.months.includes(d.month) && ratio < cfg.shop.slow.ratio) {
      const from = iso(d.year, d.month, 8), to = iso(d.year, d.month, d.daysInMonth);
      st.shop.cut = { from, to, end: cfg.shop.slow.cutTo, why: `slow trade: ${Math.round(perDay(last))} customers a day against ${Math.round(baseline)}`, told: false };
      st.shop.cut.ev = events.emit({ type: 'hoursCut', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [{ cond: 'customersPerDay', value: Math.round(perDay(last)) }, { cond: 'baseline', value: Math.round(baseline) }], perceived: false,
        effects: { from, to, end: cfg.shop.slow.cutTo }, text: `${cfg.shop.ownerName} cuts weekday shifts to end at ${cfg.shop.slow.cutTo}:00 from ${shortDate(from)}`, line: `[money] ${cfg.shop.ownerName} cuts his shifts to 07:00–${cfg.shop.slow.cutTo}:00 from ${shortDate(from)} to ${shortDate(to)} (slow trade, ${Math.round(ratio * 100)}% of normal)` });
    }
    // busy periods ahead: offer an extra shift on one of his days off inside them
    const offerFor = (g0, g1) => {
      for (let g = g0; g <= g1; g++) {
        const dd = calendar.day(g);
        if (!cfg.shop.busy.periods.some((p) => dd.periods.includes(p))) continue;
        if (!job.daysOff.includes(dd.dow) || !shopModel.isOpenDay(dd)) continue;
        if (st.shop.offers.some((o) => o.date === dd.date)) continue;
        const why = dd.periods.find((p) => cfg.shop.busy.periods.includes(p));
        const o = { id: `o${++st.shop.offerSeq}`, date: dd.date, start: cfg.shop.busy.extra[0], end: cfg.shop.busy.extra[1], why, madeT: r2(t), told: false, answer: null, expires: r2(t + cfg.shop.busy.answerDays * 24 + 24 * 7) };
        o.ev = events.emit({ type: 'shiftOffer', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [{ cond: 'period', value: why }], perceived: false, effects: { ...o }, text: `${cfg.shop.ownerName} wants an extra pair of hands on ${dd.date} (${why})`, line: `[money] ${cfg.shop.ownerName} plans to ask him for an extra shift on ${dd.dayName} ${shortDate(dd.date)} (${why})` });
        st.shop.offers.push(o); if (st.shop.offers.length > 20) st.shop.offers.shift();
        return;
      }
    };
    offerFor(d.gameDay + 7, d.gameDay + 40);
  }
  function wageReview(t, d) {
    // revenue of the last 12 months against the same calendar months a year earlier (only months that have both);
    // no comparable month yet → a steady year (growth 1)
    const M = st.shop.months, pairs = [];
    for (let k = 1; k <= 12; k++) {
      const [y, m] = addMonths(d.year, d.month, -k), [y0, m0] = addMonths(y, m, -12);
      const a = M[`${y}-${pad2(m)}`], b = M[`${y0}-${pad2(m0)}`];
      if (a?.openDays && b?.openDays) pairs.push([a.revenue / a.openDays, b.revenue / b.openDays]);
    }
    const growth = pairs.length ? pairs.reduce((s, p) => s + p[0], 0) / pairs.reduce((s, p) => s + p[1], 0) : 1;
    const from = wageAt(t);
    let raise = 0; for (const [g, r] of cfg.wage.raiseIfGrowth) if (growth >= g) { raise = r; break; }
    const ev = events.emit({ type: 'wageReview', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [{ cond: 'revenueGrowth', value: r2(growth) }, { cond: 'comparableMonths', value: pairs.length }], perceived: false, effects: { from, raise, growth: r2(growth), months: pairs.length },
      text: raise ? `wage review: +¥${raise}/h` : 'wage review: no raise', line: `[money] Wage review at Ramen Hoshi: revenue ${growth >= 1 ? '+' : ''}${Math.round((growth - 1) * 100)}% on the year → ${raise ? `+¥${raise}/h (${yen(from)} → ${yen(from + raise)})` : 'no raise this year'}` });
    if (raise) setWage(t, from + raise, 'wage review', ev);
    st.shop.pendingTalk = { t: r2(t), text: raise ? `${cfg.shop.ownerName} says business held up this year: my wage goes from ${yen(from)} to ${yen(from + raise)} an hour.` : `${cfg.shop.ownerName} says it's been a thin year: no raise this time.`, ev };
  }
  function minWageFloor(t, d) {
    const M = cfg.wage.minWage;
    const fy = d.month >= M.effMonth ? d.year : d.year - 1;
    const floor = M.base + Math.max(0, fy - M.baseYear) * M.perYear;
    const w = wageAt(t);
    if (w < floor) {
      const ev = events.emit({ type: 'minimumWage', t, causes: [{ cond: 'prefecturalMinimum', value: floor }], perceived: false, effects: { from: w, to: floor }, text: `Ehime's minimum wage rises to ¥${floor}`, line: `[money] Ehime's minimum wage rises to ${yen(floor)}/h (est) — Ramen Hoshi must lift his ${yen(w)}` });
      setWage(t, floor + cfg.wage.floorMargin, 'minimum wage', ev);
      st.shop.pendingTalk = { t: r2(t), text: `${cfg.shop.ownerName} says the minimum wage went up: I'm on ${yen(floor)} an hour now.`, ev };
    }
  }
  function setWage(t, to, why, cause) { st.wages.push({ t: r2(t), from: wageAt(t), to, why, ev: cause }); }
  function socialRules(t, d) {
    for (const r of cfg.socialInsurance.rules) {
      if (r.date !== d.date || st.si.applied[r.id]) continue;
      st.si.applied[r.id] = r2(t);
      const E = cfg.socialInsurance.employer;
      const staff = (town.npcs || []).filter((n) => n.work?.name === cfg.shop.place).length + 1;
      const covered = E.form === 'corporation' || !!(r.individual5 && staff >= 5 && E.established !== 'before-genesis');
      const ev = events.emit({ type: 'ruleChange', t, causes: [{ cond: 'law', value: r.id }], perceived: false, effects: { rule: r.id, covered, staff, form: E.form },
        text: r.text, line: `[world] Social insurance rule (${r.date}): ${r.text} — Ramen Hoshi (${E.form} ${E.industry}, ${staff} staff) ${covered ? 'is now covered' : 'stays outside compulsory cover'}` });
      if (covered && !st.si.enrolled) enrol(t, ev);
    }
  }
  function enrol(t, cause) {
    const d = dayOf(t), [y, m] = addMonths(d.year, d.month, 1);
    st.si.enrolled = { from: iso(y, m, 1), ev: cause };
    for (const b of [...st.bills.open]) if (b.kind === 'nhi' && b.periodStart >= st.si.enrolled.from) { b.status = 'cancelled'; st.bills.open = st.bills.open.filter((x) => x !== b); st.bills.history.push(b); }
    events.emit({ type: 'socialInsuranceEnrolled', t, actors: [cfg.shop.ownerId], causes: [cause], perceived: true, effects: { from: st.si.enrolled.from }, text: 'enrolled in employees\' health insurance and pension', line: `· ${name()} is enrolled in the employees' health insurance and pension from ${st.si.enrolled.from}` });
  }

  // ---------------------------------------------------------------- the menus: notices and changes
  function repricing(t, d) {
    const R = cfg.repricing;
    for (const [key, m] of Object.entries(st.menus)) {
      if (m.pending) continue;
      let target, why, causes;
      if (key === cfg.shop.placeId) {
        const share = R.ramen.costShare * index('ingredients', t) * m.base / m.price;
        if (share <= R.ramen.trigger) continue;
        target = Math.ceil((m.price * share / (R.ramen.costShare + 0.02)) / R.ramen.round) * R.ramen.round;
        why = `ingredient costs: the bowl's cost share reached ${Math.round(share * 100)}%`;
        causes = [{ cond: 'ingredientIndex', value: r2(index('ingredients', t)) }, { cond: 'costShare', value: r2(share) }];
      } else {
        const idxv = index(MENU_CAT[m.kind] || 'general', t);
        const want = m.base * idxv;
        if (want / m.price < 1 + R.stickiness) continue;
        target = Math.round(want / 10) * 10;
        why = `costs up ${Math.round((idxv - 1) * 100)}% since ${ymStr(idx.baseYm)}`;
        causes = [{ cond: `${MENU_CAT[m.kind] || 'general'}Index`, value: r2(idxv) }];
      }
      if (target <= m.price) continue;
      const eff = tOfDate(calendar.dateOf(d.gameDay + R.noticeDays + 1), 0);   // at least 14 full days after the notice
      const ev = events.emit({ type: 'priceNotice', t, place: key, causes, perceived: false, effects: { from: m.price, to: target, effectiveT: r2(eff) },
        text: `notice at ${m.name}: ${yen(m.price)} → ${yen(target)} from ${shortDate(dayOf(eff).date)}`, line: `[money] Notice at ${m.name}: prices go from ${yen(m.price)} to ${yen(target)} on ${shortDate(dayOf(eff).date)} (${why})` });
      m.pending = { to: target, effT: r2(eff), ev, why };
    }
  }
  function applyPrices(t) {
    for (const [key, m] of Object.entries(st.menus)) {
      if (!m.pending || m.pending.effT > t) continue;
      const p = m.pending; m.pending = null;
      const ev = events.emit({ type: 'priceChange', t, place: key, causes: [p.ev], perceived: false, effects: { from: m.price, to: p.to }, text: `${m.name}: ${yen(m.price)} → ${yen(p.to)}` });
      m.history.push([r2(t), m.price, p.to, ev]); if (m.history.length > cfg.keep.priceHistory) m.history.shift();
      m.price = p.to;
      if (key === cfg.shop.placeId) st.shop.lastRaiseT = r2(t);
    }
  }
  function publishIndex(t, d) {
    const [py, pm] = addMonths(d.year, d.month, -1);
    const ym = ymOf(py, pm);
    if (ym < idx.baseYm || st.cpiPublished.some(([k]) => k === ymStr(ym))) return;   // the base month itself is published too (= 1.0)
    const vals = {}; for (const c of ['general', 'food', 'energy', 'ingredients']) vals[c] = Math.round(idx.index(c, ym) * 10000) / 10000;
    const yoyBase = Math.max(idx.baseYm, ym - 12);
    const yoy = Math.round((idx.index('general', ym) / idx.index('general', yoyBase) - 1) * 1000) / 10;
    st.cpiPublished.push([ymStr(ym), vals]); if (st.cpiPublished.length > cfg.keep.months) st.cpiPublished.shift();
    events.emit({ type: 'priceIndex', t, causes: [], perceived: false, effects: { ym: ymStr(ym), ...vals, yoyPct: yoy }, text: `consumer prices ${ymStr(ym)}: ${yoy >= 0 ? '+' : ''}${yoy}% on a year earlier` });
  }

  // ---------------------------------------------------------------- the books: day and month closes
  function closeDay(t) {
    const day = st.day, d = calendar.day(day.day);
    const close = { ...st.accounts };
    const ok = ACCTS.every((a) => day.open[a] + (day.in[a] || 0) - (day.out[a] || 0) === close[a]);
    const mv = mind();
    const mindOk = mv && Number.isFinite(mv.wallet) && (deps.mindLedger || cfg.compareMind) ? mv.wallet === total() : null;
    const rec = { day: day.day, date: d.date, open: day.open, close, in: day.in, out: day.out, rows: day.rows, ok, total: total(), ...(mindOk !== null ? { mind: mv.wallet, mindOk } : {}) };
    st.days.push(rec); if (st.days.length > cfg.keep.days) st.days.shift();
    const bad = !ok || mindOk === false;
    events.emit({ type: 'dayBooks', t, causes: [], perceived: false, effects: rec, text: `books for ${d.date}: ${bad ? 'DISCREPANCY' : 'balanced'}`,
      line: bad || cfg.log.daily ? `[money] Books ${d.date}: cash ${yen(close.cash)}, bank ${yen(close.bank)}, IC ${yen(close.ic)} = ${yen(total())}${mindOk === false ? ` · the Mind's wallet says ${yen(mv.wallet)} (${sgn(mv.wallet - total())}, left as it is)` : ''}${ok ? '' : ' · ROWS DO NOT ADD UP'}${bad ? '' : ' ✓'}` : null });
    if (bad) { st.anomalies.push({ t: r2(t), kind: 'books', date: d.date, ok, mindOk }); if (st.anomalies.length > 50) st.anomalies.shift(); }
  }
  function dailyChecks(t, d) {
    if (st.lease.next && d.date >= st.lease.next) {
      const was = st.lease.next, [y, m, dd] = was.split('-').map(Number);
      st.lease.next = iso(y + cfg.rent.leaseYears, m, dd);
      events.emit({ type: 'leaseRenewed', t, causes: st.bills.history.filter((b) => b.kind === 'lease').slice(-1).map((b) => b.ev), perceived: false, effects: { from: was, next: st.lease.next }, text: `the lease renews (${was} → ${st.lease.next})` });
    }
    const mv = mind();
    if (mv && Array.isArray(mv.possessions)) {
      const owned = mv.possessions.some((p) => p.id === 'scooter' || /scooter/i.test(p.name || ''));
      if (owned !== st.scooter.owned) { st.scooter.owned = owned; if (owned && !st.scooter.insuredUntil) st.scooter.insuredUntil = calendar.dateOf(d.gameDay + 365); }
    }
    if (st.scooter.owned && st.scooter.insuredUntil && d.date > st.scooter.insuredUntil && st.scooter.lapsed !== st.scooter.insuredUntil) {
      st.scooter.lapsed = st.scooter.insuredUntil;
      events.emit({ type: 'scooterUninsured', t, causes: st.bills.open.filter((b) => b.kind === 'scooterInsurance').map((b) => b.ev), perceived: false, effects: { since: st.scooter.insuredUntil }, text: 'the scooter\'s compulsory insurance has run out',
        line: `[money] The scooter's compulsory insurance ran out on ${st.scooter.insuredUntil} (renewal not paid)` });
    }
  }
  function newDay(g) { st.day = { day: g, open: { ...st.accounts }, in: {}, out: {}, rows: 0 }; }
  function closeMonth(t, ym) {
    const m = st.months[ym]; if (!m || m.closed) return;
    m.close = total(); m.closed = true;
    const inc = Object.values(m.income).reduce((a, b) => a + b, 0), out = Object.values(m.spend).reduce((a, b) => a + b, 0);
    m.ok = m.open + inc - out === m.close;
    const top = Object.entries(m.spend).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${yen(v)}`).join(', ');
    events.emit({ type: 'monthBooks', t, causes: [], perceived: false, effects: { ...m }, text: `month ${ym}: income ${yen(inc)}, spending ${yen(out)}`,
      line: `[money] ${ym}: income ${yen(inc)} · spending ${yen(out)}${top ? ` (${top})` : ''} · ${sgn(inc - out)} → ${yen(m.close)}${m.ok ? ' ✓' : ' · DISCREPANCY'}` });
  }

  // ---------------------------------------------------------------- the hourly clock
  function runHour(h) {
    const t = h, d = dayOf(t), hour = h - (d.gameDay - 1) * 24;
    if (hour === 0) {
      closeDay(t);
      if (d.dom === 1) { const [py, pm] = addMonths(d.year, d.month, -1); closeMonth(t, `${py}-${pad2(pm)}`); }
      newDay(d.gameDay);
      socialRules(t, d);
      monthRec(d.date.slice(0, 7));
      applyPrices(t);
      dailyChecks(t, d);
    }
    if (hour === 8) {
      if (d.dom === 1) { repricing(t, d); shopMonthly(t, d); }
      if (d.dom === 1 && d.month === cfg.wage.reviewMonth) wageReview(t, d);
      if (d.dom === 1 && d.month === cfg.wage.minWage.effMonth) minWageFloor(t, d);
    }
    if (hour === 9) {
      for (const closing of Object.keys(st.payroll.accrual)) if (paydayOf(closing) <= d.date) runPayroll(t, closing);
      runDebits(t);
      pensionPay(t, d);
      if (d.dom === 1 && ageAt(t) >= 65 && !st.care65[d.date.slice(0, 7)]) {
        st.care65[d.date.slice(0, 7)] = true;
        const ks = Object.keys(st.care65).sort(); while (ks.length > 3) delete st.care65[ks.shift()];
        const b = issueBill(t, { kind: 'care', cat: 'insurance', label: `long-term care insurance ${d.date.slice(0, 7)} (65+)`, amount: cfg.careOver65.monthly, due: d.date, method: 'debit', mail: false, from: 'town hall', periodStart: d.date, periodEnd: iso(d.year, d.month, d.daysInMonth) });
        if (b) settleBill(b, t, 'debit');
      }
    }
    if (hour === 10) { monthlyBills(t, d); yearlyNotices(t, d); if (d.dom === cfg.cpi.publishDom) publishIndex(t, d); }
    if (shopModel.isOpenHour(hour) || (hour === 14 || hour === 17)) shopHour(t);
    if (hour === 22) shopDayClose(t);
  }

  /** Run every whole hour up to t (bounded catch-up after a long gap: ~800 game days). */
  function advance(t) {
    const H = Math.floor(t);
    let guard = 0;
    while (st.lastHour < H && guard++ < 24 * 800) runHour(++st.lastHour);
  }

  // ---------------------------------------------------------------- seeding (consistent with the saved mind)
  function seed(ctx) {
    const t = ctx?.t ?? 0;
    const mv = ctx?.mind || mind() || {};
    const wallet = Math.round(Number(mv.wallet ?? ctx?.wallet ?? 0));
    const S = cfg.seed;
    const steps = (a, b, s, ...k) => a + s * Math.floor(rng.u('economy', 'seed', ...k) * ((b - a) / s + 1));
    let cash = Math.min(wallet, steps(S.cashMin, S.cashMax, S.cashStep, 'cash'));
    let ic = Math.min(wallet - cash, steps(S.icMin, S.icMax, S.icStep, 'ic'));
    if (wallet < 0) { cash = 0; ic = 0; }
    const bank = wallet - cash - ic;
    const d = dayOf(t);
    const [ny, nm] = addMonths(d.year, d.month, 1);
    const scooter = (mv.possessions || []).find((p) => p.id === 'scooter' || /scooter/i.test(p.name || ''));
    st = {
      schema: cfg.schema, since: r2(t), sinceDate: d.date, lastT: r2(t), lastHour: Math.floor(t),
      accounts: { cash, bank, ic }, rowSeq: 0, rows: [], day: null, days: [], months: {}, anomalies: [],
      belief: { bank, t: r2(t), source: 'what he knew when the books began', adj: 0 },
      known: [], mailbox: [], mailSeen: [],
      payroll: { since: r2(t), wage0: job.wage, accrual: {}, payslips: [], ytd: { year: d.year, gross: 0, withheld: 0, social: 0, full: false }, todayHours: null },
      wages: [],
      rent: { cutoverDay: calendar.gameDayOf(iso(ny, nm, 1)), cutoverYm: `${ny}-${pad2(nm)}`, paidThrough: null, monthly: cfg.rent.monthly, nightlyBefore: 2000 },
      lease: { start: cfg.rent.leaseStart, next: null },
      bills: { seq: 0, open: [], history: [] },
      usage: {}, menus: {}, cpiPublished: [],
      shop: { hourly: [], days: [], months: {}, today: null, offers: [], offerSeq: 0, cut: null, lastRaiseT: null, baselinePerDay: null, pendingTalk: null },
      si: { applied: {}, enrolled: false }, nhi: {}, residentTax: null, pension: { letterT: null, claimedT: null, startYm: null, paidThrough: null }, care65: {},
      scooter: { owned: !!scooter, since: scooter?.since ?? null, insuredUntil: null, taxYear: null },
      incomeByYear: {}, socialByYear: {}, nhiPaidByYear: {}, preIncome: {},
      mealDay: null, weatherNow: 'cloudy', seen: [],
    };
    // rules already in force are history, not news
    for (const r of cfg.socialInsurance.rules) if (r.date <= d.date) st.si.applied[r.id] = 'before';
    // lease: next renewal after go-live
    let [ly, lm, ldd] = cfg.rent.leaseStart.split('-').map(Number);
    while (iso(ly, lm, ldd) <= d.date) ly += cfg.rent.leaseYears;
    st.lease.next = iso(ly, lm, ldd);
    // scooter compulsory insurance: renewed yearly on the purchase anniversary (bought on game day of `since`)
    if (scooter && Number.isFinite(scooter.since)) {
      const bd = dayOf(scooter.since); let y = bd.year;
      while (iso(y, bd.month, bd.dom) <= d.date) y++;
      st.scooter.insuredUntil = iso(y, bd.month, bd.dom);
    }
    // salary before go-live, estimated from his job (shift hours × wage on workdays; nothing before genesis)
    for (let y = d.year - 2; y <= d.year; y++) {
      let sum = 0;
      for (let g = Math.max(1, calendar.gameDayOf(`${y}-01-01`)); g < Math.min(d.gameDay, calendar.gameDayOf(`${y + 1}-01-01`)); g++) if (!job.daysOff.includes(calendar.day(g).dow)) sum += (job.shift[1] - job.shift[0]) * job.wage;
      if (sum) st.preIncome[y] = sum;
    }
    // menus: every eatery / café / shop / yatai in the town at today's price
    for (const p of town.places || []) if (MENU_KINDS.has(p.kind)) menuOf(p.kind, p.kind === 'yatai' ? 'yatai' : p.id);
    st.shop.baselinePerDay = Math.round(Object.values(cfg.shop.profile).reduce((a, b) => a + b, 0));
    newDay(d.gameDay);
    monthRec(d.date.slice(0, 7));
    idx = createIndex(cfg, rng, ymOf(d.year, d.month));
    st.baseYm = idx.baseYm;
    events.emit({ type: 'economySeed', t, causes: [{ cond: 'mindWallet', value: wallet }], perceived: false, effects: { wallet, cash, bank, ic, rentCutover: st.rent.cutoverYm, payrollSince: st.since, lease: st.lease.next, scooterInsuredUntil: st.scooter.insuredUntil },
      text: 'the economy takes over the books', line: `[money] The books open: ${yen(wallet)} = cash ${yen(cash)} + bank ${yen(bank)} + IC card ${yen(ic)} · wages paid monthly from now (25th) · rent ¥42,000 a month from ${st.rent.cutoverYm} (nightly ¥2,000 until then)` });
    // the go-live fiscal year's remaining National Health Insurance, prorated from next month
    const fy = fyOf(d);
    if (d.date > `${fy}-06-${pad2(cfg.nhi.noticeDom)}` || d.month < 4) nhiAssess(t, fy, true);
  }

  function migrate(s) {
    if (!s || typeof s !== 'object') return null;
    const o = clone(s);
    o.schema = cfg.schema;
    o.anomalies ||= []; o.known ||= []; o.mailbox ||= []; o.mailSeen ||= []; o.care65 ||= {}; o.cpiPublished ||= [];
    o.shop ||= {}; o.shop.offers ||= []; o.shop.hourly ||= []; o.shop.days ||= []; o.shop.months ||= {};
    o.incomeByYear ||= {}; o.socialByYear ||= {}; o.nhiPaidByYear ||= {}; o.preIncome ||= {};
    return o;
  }

  // ---------------------------------------------------------------- perception helpers
  const atPlace = (ctx, p) => {
    const a = ctx?.activity || {};
    if (!p) return false;
    if (a.placeId && (a.placeId === p.id || a.placeId === `${p.kind}:${p.name}`)) return true;
    if (a.place && a.place === p.name) return true;
    return ctx?.pos && p.x !== undefined && dist(ctx.pos, p) < 6 && a.state !== 'walking' && a.state !== 'riding';
  };
  const atWork = (ctx) => WORK_KINDS.has(ctx?.activity?.kind) || ctx?.activity?.place === job.place;
  const atHome = (ctx) => ctx?.activity?.kind === 'home' || ctx?.activity?.placeId === 'home';

  function checkMailbox(t) {
    if (!st.mailbox.length) return;
    const items = st.mailbox.splice(0);
    for (const it of items) { const b = it.bill && (st.bills.open.find((x) => x.id === it.bill) || st.bills.history.find((x) => x.id === it.bill)); if (b) { b.seen = true; if (it.kind === 'reminder') b.remindSeen = (b.remindSeen || 0) + 1; for (const x of st.bills.open) if (x.batch === b.id) x.seen = true; } }
    const ev = events.emit({ type: 'mail', t, place: 'home', causes: items.map((i) => i.ev || st.bills.open.find((b) => b.id === i.bill)?.ev).filter(Boolean), perceived: true, effects: { items: items.map((i) => i.text) },
      text: `mail: ${items.map((i) => i.text).join(' | ')}`.slice(0, 300), line: `· ${name()} checks the mailbox: ${items.map((i) => i.text).join('; ')}`.slice(0, 400) });
    for (const it of items) st.known.push({ t: r2(t), text: it.text, ev });
    st.mailSeen.push(...items.map((i) => ({ t: i.t, text: i.text }))); if (st.mailSeen.length > 30) st.mailSeen.splice(0, st.mailSeen.length - 30);
    if (items.some((i) => i.kind === 'letter')) st.pension.letterSeen = true;
    trimKnown();
  }
  function atWorkNews(ctx) {
    const t = ctx.t;
    handPayslips(t);
    const talk = st.shop.pendingTalk;
    if (talk && !talk.told) { talk.told = true; events.emit({ type: 'ownerSays', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [talk.ev], perceived: true, effects: {}, text: talk.text }); st.known.push({ t: r2(t), text: talk.text }); }
    const cut = st.shop.cut;
    if (cut && !cut.told && dayOf(t).date >= iso(...cut.from.split('-').slice(0, 2).map(Number), 1)) {
      cut.told = true;
      const text = `${cfg.shop.ownerName}: business is slow — from ${shortDate(cut.from)} to ${shortDate(cut.to)} my weekday shift ends at ${cut.end}:00.`;
      events.emit({ type: 'ownerSays', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [cut.ev], perceived: true, effects: { cut }, text, line: `· ${cfg.shop.ownerName} tells ${name()} his shifts will be shorter from ${shortDate(cut.from)} (slow trade)` });
      st.known.push({ t: r2(t), text });
    }
    for (const o of st.shop.offers) {
      if (o.told || o.answer || t > o.expires) continue;
      o.told = true; o.toldT = r2(t);
      const text = `${cfg.shop.ownerName} asked if I can do an extra shift on ${shortDate(o.date)} (${o.start}:00–${o.end}:00, ${o.why} rush). I haven't answered yet.`;
      events.emit({ type: 'ownerSays', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [o.ev], perceived: true, effects: { offer: o.id }, text, line: `· ${cfg.shop.ownerName} asks ${name()} to work an extra shift on ${shortDate(o.date)} (${o.why})` });
      st.known.push({ t: r2(t), text });
    }
    trimKnown();
  }

  // ---------------------------------------------------------------- options
  function nearestWith(pos, t, pred, n = 2) {
    return extra.filter(pred).filter((p) => placeOpen(p, t, calendar, pred.service || null)).sort((a, b) => dist(pos, a) - dist(pos, b)).slice(0, n);
  }
  const knownOpenSlips = () => st.bills.open.filter((b) => b.method === 'slip' && b.seen);
  /** How pressing a slip feels to him: 0 two weeks or more before the due date, 1 on it, more when it is overdue and
   *  with every reminder (督促状) he has read; capped at 2. Only what he knows: the slip's date and the mail he opened. */
  function slipUrgency(b, t) {
    const days = (b.dueT - t) / 24, W = cfg.bills?.urgencyDays ?? 14;
    if (days > 0) return r2(Math.max(0, Math.min(1, 1 - days / W)));
    return r2(Math.min(2, 1 + 0.03 * -days + 0.25 * (b.remindSeen || 0)));
  }
  function atmFee(p, t) {
    const f = cfg.atm.fee[p.services?.atm?.fee || 'partner'], d = dayOf(t), h = hourOf(t);
    const day = !d.isOffDay && h >= cfg.atm.freeHours[0] && h < cfg.atm.freeHours[1];
    return day ? f[0] : f[1];
  }

  // ---------------------------------------------------------------- the module
  const mod = {
    name: 'economy',
    CONFIG: cfg,

    load(saved, ctx) {
      seen.clear();
      if (saved && saved.schema) {
        st = migrate(saved);
        idx = createIndex(cfg, rng, st.baseYm);
        for (const id of st.seen || []) seen.add(id);
      } else seed(ctx || {});
    },
    serialize() { st.seen = [...seen].slice(-cfg.keep.seen); return clone(st); },

    tick(ctx) {
      if (!st) return;
      const t = ctx.t;
      if (ctx.weather) st.weatherNow = typeof ctx.weather === 'string' ? ctx.weather : ctx.weather.label || ctx.weather.state || st.weatherNow;
      advance(t);
      // utility usage: hours at home (awake / asleep), heating and cooling by the temperature outside
      const dt = Math.max(0, Math.min(1, t - st.lastT));
      if (dt > 0 && HOME_KINDS.has(ctx.activity?.kind)) {
        const d = dayOf(t), u = utilityMonth(d.date.slice(0, 7)), awake = ctx.activity.kind === 'home';
        u.homeH += dt; if (awake) u.awakeH += dt;
        const T = tempAt(t), F = cfg.utilities.fallback;
        const cold = T !== null ? T < 13 : F.heatMonths.includes(d.month), hot = T !== null ? T > 26 : F.coolMonths.includes(d.month);
        if (cold && awake) u.heatH += dt;
        if (hot) u.coolH += dt * (awake ? 1 : 0.6);
      }
      st.lastT = r2(t);
      if (atHome(ctx) && st.mailbox.length) checkMailbox(t);
      if (atWork(ctx)) atWorkNews(ctx);
      // price notices are seen by being there
      const a = ctx.activity;
      if (a?.place && a.state !== 'walking') {
        const m = Object.entries(st.menus).find(([k, v]) => v.name === a.place || k === a.placeId);
        if (m && m[1].pending && !m[1].pending.seen) { m[1].pending.seen = true; st.known.push({ t: r2(t), text: `Notice at ${m[1].name}: ${yen(m[1].price)} → ${yen(m[1].pending.to)} from ${shortDate(dayOf(m[1].pending.effT).date)} (${m[1].pending.why}).` }); trimKnown(); }
        if (m) st.seenPrices = { ...(st.seenPrices || {}), [m[0]]: m[1].price };
      }
    },

    onEvent(ev, ctx = {}) {
      if (!st || !ev || typeof ev !== 'object') return;
      if (!HANDLED.has(ev.type) && !MEDICAL_TYPES.has(ev.type)) return;
      const t = Number.isFinite(ev.t) ? ev.t : ctx.t ?? st.lastT;
      const key = ev.id || `${ev.type}|${r2(t)}|${ev.amount ?? ev.cost ?? ''}|${ev.hours ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key); if (seen.size > cfg.keep.seen * 1.5) { const keep = [...seen].slice(-cfg.keep.seen); seen.clear(); keep.forEach((k) => seen.add(k)); }
      switch (ev.type) {
        case 'earned': if (t >= st.payroll.since) accrue(ev, t, ev.id ? [ev.id] : []); break;
        case 'paid': lastPaid = { t, amount: Math.round(ev.amount ?? ev.cost ?? 0), kind: ev.kind, place: ev.place }; break;
        case 'activityStart': if (ev.kind === 'home' || ev.place === 'home') { if (st.mailbox.length) checkMailbox(t); } break;
        case 'cooked': case 'mealAtHome': { const u = utilityMonth(dayOf(t).date.slice(0, 7)); u.meals++; break; }
        default:
          if (MEDICAL_TYPES.has(ev.type)) { const fee = ev.effects?.totalFee ?? ev.effects?.fee ?? ev.totalFee ?? ev.fee; if (fee > 0) mod.medicalBill({ total: fee, place: ev.place, causes: ev.id ? [ev.id] : [], t }); }
      }
    },

    perception(ctx = {}) {
      if (!st) return { facts: [], cues: [] };
      const facts = [], cues = [], t = ctx.t ?? st.lastT;
      facts.push(`Cash in my wallet: ${yen(st.accounts.cash)}; IC card ${yen(st.accounts.ic)}.`);
      const bb = believedBank(), age = Math.round((t - st.belief.t) / 24);
      facts.push(age <= 1 && st.belief.adj === 0 ? `Bank: ${yen(st.belief.bank)} (${st.belief.source}).` : `Bank: about ${yen(Math.round(bb / 1000) * 1000)} by my reckoning (last saw ${yen(st.belief.bank)}, ${age} day${age === 1 ? '' : 's'} ago).`);
      for (const b of knownOpenSlips().slice(0, 3)) facts.push(`To pay: ${b.label} ${yen(b.amount)}, due ${shortDate(b.due)} (${b.payAt.join(' / ')}).`);
      const s = schedule(t);
      if (s.reason !== 'usual shift' && s.reason !== 'day off') facts.push(`Work today: ${s.workday ? `${s.start}:00–${s.end}:00, ${s.reason}` : s.reason}.`);
      for (const k of st.known.slice(-3)) if (t - k.t < 72) facts.push(k.text);
      if (atWork(ctx)) { const today = st.shop.today; if (today?.day === dayOf(t).gameDay && today.customers) facts.push(`About ${Math.round(today.customers / 5) * 5} customers through the door so far today.`); }
      const meal = staffMeal(t); if (meal.available && atWork(ctx)) cues.push('the staff meal (makanai) is free after the lunch rush');
      if (st.accounts.cash < cfg.atm.lowCash) cues.push(`cash is running low (${yen(st.accounts.cash)} in my wallet)`);
      const soon = knownOpenSlips().find((b) => b.dueT - t < 72 && b.dueT > t); if (soon) cues.push(`the ${b2s(soon)} is due ${shortDate(soon.due)}`);
      if (knownOpenSlips().some((b) => t > b.dueT)) cues.push('a bill is overdue');
      if (st.mailbox.length && !atHome(ctx)) {/* he does not know until he is home */}
      return { facts: facts.slice(0, 7), cues: cues.slice(0, 3) };
    },

    promptCard(ctx = {}, purpose = 'plan') {
      if (!st) return '';
      const t = ctx.t ?? st.lastT, bits = [];
      bits.push(`Money: ${yen(st.accounts.cash)} cash, bank ≈${yen(Math.round(believedBank() / 10000) * 10000)}.`);
      const pd = paydayOf(periodOf(t));
      bits.push(`Payday ${shortDate(pd)} (monthly transfer).`);
      bits.push(`Rent ${yen(st.rent.monthly)} goes out on the 27th.`);
      const slips = knownOpenSlips(); if (slips.length) bits.push(`Unpaid: ${slips.slice(0, 2).map((b) => `${b2s(b)} ${yen(b.amount)} by ${shortDate(b.due)}`).join('; ')}.`);
      if (purpose !== 'chat') bits.push('Staff meal at work is free.');
      if (st.accounts.cash < cfg.atm.lowCash) bits.push('I need an ATM.');
      return bits.join(' ').slice(0, 400);
    },

    options(ctx = {}) {
      if (!st) return [];
      const t = ctx.t ?? st.lastT, out = [], pos = ctx.pos || homePos;
      const add = (o) => out.push({ minutes: 5, cost: 0, ...o });
      // ATM: when cash is low or a cash slip is bigger than the cash in hand
      const needCash = knownOpenSlips().reduce((s, b) => s + b.amount, 0);
      if (st.accounts.cash < cfg.atm.lowCash || needCash > st.accounts.cash) {
        const pred = (p) => !!p.services?.atm; pred.service = 'atm';
        for (const p of nearestWith(pos, t, pred, 2)) add({ id: `atm:${p.id}`, kind: 'errand', label: `Withdraw cash at the ATM (${p.name})${atmFee(p, t) ? ` — fee ¥${atmFee(p, t)}` : ''}`, minutes: cfg.atm.minutes, place: p.name, pos: { x: p.x, z: p.z } });
      }
      // pay a slip he has seen: the most pressing one, at the nearest open place that takes it; how pressing it is comes
      // from what he knows (the due date on the slip, the reminders he has read), and is always legal to pay early
      const slip = knownOpenSlips().sort((a, b) => slipUrgency(b, t) - slipUrgency(a, t) || a.dueT - b.dueT)[0];
      if (slip) {
        const kinds = new Set(slip.payAt);
        const pred = (p) => kinds.has(p.kind) && (p.services?.billPay || p.kind === 'workshop');
        const urgency = slipUrgency(slip, t);
        // the two nearest open places that take it (the host drops one he would reach only after it shuts)
        for (const p of nearestWith(pos, t, pred, 2)) add({ id: `paybill:${p.id}:${slip.id}`, kind: 'errand', label: `Pay the ${b2s(slip)} (${yen(slip.amount)}, ${t > slip.dueT ? `overdue since ${shortDate(slip.due)}` : `due ${shortDate(slip.due)}`}) at ${p.name}`, minutes: 8, place: p.name, pos: { x: p.x, z: p.z }, urgency, billEv: slip.ev || null, due: slip.due, reminders: slip.remindSeen || 0 });
      }
      // update the bankbook (counter or ATM) when his picture of the account is old
      if ((t - st.belief.t) / 24 > 30 || st.payroll.payslips.some((s) => s.handed && s.t > st.belief.t)) {
        const p = byId.get('bank');
        if (p && placeOpen(p, t, calendar, 'atm')) add({ id: 'bankbook:bank', kind: 'errand', label: `Update my bankbook at ${p.name}`, minutes: 6, place: p.name, pos: { x: p.x, z: p.z } });
      }
      // the staff meal
      if (staffMeal(t).available && atWork(ctx)) add({ id: 'makanai', kind: 'eat', label: `Eat the staff meal (makanai) at ${job.place} — free`, minutes: 20, place: job.place, pos: job.pos, needs: { hunger: -0.6 } });
      // Mr. Sato's extra-shift question, answered at work
      if (atWork(ctx)) for (const o of st.shop.offers) if (o.told && !o.answer && t <= o.expires) {
        add({ id: `shift:accept:${o.id}`, kind: 'talk', label: `Tell ${cfg.shop.ownerName} yes to the extra shift on ${shortDate(o.date)}`, minutes: 2, place: job.place });
        add({ id: `shift:decline:${o.id}`, kind: 'talk', label: `Tell ${cfg.shop.ownerName} I can't do ${shortDate(o.date)}`, minutes: 2, place: job.place });
      }
      // the pension claim (from the day before his 65th birthday)
      if (st.pension.letterSeen && !st.pension.claimedT && st.pension.birthday65 && dayOf(t).gameDay >= calendar.gameDayOf(st.pension.birthday65) - 1) {
        const pred = (p) => p.kind === 'post' || p.kind === 'cityHall';
        for (const p of nearestWith(pos, t, pred, 1)) add({ id: `pension:claim:${p.id}`, kind: 'errand', label: `Hand in my pension claim form at ${p.name}`, minutes: 15, place: p.name, pos: { x: p.x, z: p.z } });
      }
      return out;
    },

    begin(option, ctx = {}) {
      if (!st || !option?.id) return null;
      const id = option.id;
      if (id.startsWith('atm:') || id.startsWith('paybill:') || id.startsWith('bankbook:') || id.startsWith('pension:claim')) return { minutes: option.minutes ?? 5, cost: 0 };
      if (id === 'makanai') return staffMeal(ctx.t ?? st.lastT).available ? { minutes: 20, cost: 0 } : null;
      if (id.startsWith('shift:')) return { minutes: 2, cost: 0 };
      return null;
    },

    end(option, ctx = {}) {
      if (!st || !option?.id) return;
      const t = ctx.t ?? st.lastT, id = option.id;
      if (id.startsWith('atm:')) { const p = byId.get(id.slice(4)); if (p) mod.withdraw(null, { placeId: p.id, t }); return; }
      if (id.startsWith('paybill:')) {
        const [, pid, bid] = id.split(':').length > 3 ? [null, id.split(':').slice(1, -1).join(':'), id.split(':').at(-1)] : id.split(':');
        const p = byId.get(pid), bill = st.bills.open.find((b) => b.id === bid);
        if (!p || !bill || !placeOpen(p, t, calendar)) return;
        const short = bill.amount + cfg.atm.target / 2 - st.accounts.cash;
        if (short > 0 && p.services?.atm && placeOpen(p, t, calendar, 'atm')) mod.withdraw(Math.ceil(short / cfg.atm.step) * cfg.atm.step, { placeId: p.id, t });
        const late = t > bill.dueT;
        const paid = () => events.emit({ type: 'billPaid', t, place: p.id, causes: [bill.ev, bill.payEv].filter(Boolean), perceived: true, effects: { bill: bill.id, amount: bill.amount, due: bill.due, late, reminders: bill.remindSeen || 0 },
          text: `paid the ${b2s(bill)} at ${p.name}${late ? ' (late)' : ''}`, line: `· ${name()} pays the ${b2s(bill)} (${yen(bill.amount)}) at ${p.name}${late ? `, ${Math.ceil((t - bill.dueT) / 24)} day${Math.ceil((t - bill.dueT) / 24) === 1 ? '' : 's'} late` : ''}` });
        if (p.kind === 'bank' && st.accounts.cash < bill.amount) { settleBill(bill, t, 'debit', p.id); paid(); return; } // paid at the counter from the account
        if (st.accounts.cash >= bill.amount) { settleBill(bill, t, 'cash', p.id); paid(); }
        return;
      }
      if (id.startsWith('bankbook:')) { sawBalance(t, 'bankbook updated at the bank', 'bank'); return; }
      if (id === 'makanai') {
        const d = dayOf(t); st.mealDay = d.gameDay;
        events.emit({ type: 'staffMeal', t, place: cfg.shop.placeId, actors: [cfg.shop.ownerId], causes: [{ cond: 'hoursWorkedToday', value: staffMeal(t).worked }], perceived: true, effects: { price: 0, menuPrice: menuOf('eat', cfg.shop.placeId).price }, text: 'staff meal (makanai) at Ramen Hoshi' });
        return;
      }
      if (id.startsWith('shift:')) {
        const [, ans, oid] = id.split(':'); const o = st.shop.offers.find((x) => x.id === oid);
        if (!o || o.answer) return;
        o.answer = ans === 'accept' ? 'accepted' : 'declined'; o.answeredT = r2(t);
        events.emit({ type: 'shiftAnswer', t, actors: [cfg.shop.ownerId], place: cfg.shop.placeId, causes: [o.ev], perceived: true, effects: { offer: o.id, answer: o.answer, date: o.date }, text: `${o.answer} the extra shift on ${o.date}`,
          line: `· ${name()} ${o.answer === 'accepted' ? 'agrees to' : 'turns down'} the extra shift on ${shortDate(o.date)}` });
        return;
      }
      if (id.startsWith('pension:claim')) {
        const P = st.pension; if (P.claimedT) return;
        P.claimedT = r2(t);
        const [by, bm] = P.birthday65.split('-').map(Number); const [sy, sm] = addMonths(by, bm, 1);
        P.startYm = `${sy}-${pad2(sm)}`;
        P.claimEv = events.emit({ type: 'pensionClaim', t, place: id.split(':')[2], causes: [], perceived: true, effects: { startYm: P.startYm }, text: 'handed in his pension claim', line: `· ${name()} hands in his pension claim form (paid from ${P.startYm}, every even month)` });
      }
    },

    observe() {
      if (!st) return null;
      return {
        since: st.since, sinceDate: st.sinceDate, accounts: { ...st.accounts, total: total() },
        belief: { bank: believedBank(), lastSeen: st.belief, truthGap: st.accounts.bank - believedBank() },
        timeline: st.days.map((d) => [d.date, d.close.cash, d.close.bank, d.close.ic, d.total]),
        ledger: { rows: st.rows.slice(-200), file: 'economy-ledger.jsonl', seq: st.rowSeq },
        reconciliation: { days: st.days.slice(-60).map((d) => ({ date: d.date, ok: d.ok, mindOk: d.mindOk, total: d.total })), months: Object.values(st.months).map((m) => ({ ym: m.ym, ok: m.ok, open: m.open, close: m.close })), anomalies: st.anomalies },
        budget: Object.values(st.months).map((m) => ({ ym: m.ym, income: m.income, spend: m.spend })),
        bills: { open: st.bills.open.map(billBrief), history: st.bills.history.slice(-40).map(billBrief), schedule: mod.upcoming(st.lastT, 90) },
        prices: { baseMonth: ymStr(st.baseYm), published: st.cpiPublished, now: Object.fromEntries(['general', 'food', 'energy', 'ingredients'].map((c) => [c, r2(index(c, st.lastT))])), menus: Object.fromEntries(Object.entries(st.menus).map(([k, m]) => [k, { name: m.name, price: m.price, base: m.base, pending: m.pending, history: m.history }])) },
        wages: { rate: wageAt(st.lastT), history: st.wages, payslips: st.payroll.payslips, accrual: st.payroll.accrual, rateGap: st.payroll.rateGap || 0 },
        shop: { hourly: st.shop.hourly.slice(-24 * 7), days: st.shop.days.slice(-90), months: st.shop.months, offers: st.shop.offers, cut: st.shop.cut },
        rent: st.rent, lease: st.lease, nhi: st.nhi, residentTax: st.residentTax, socialInsurance: st.si, pension: st.pension, scooter: st.scooter,
        usage: st.usage, known: st.known, mailbox: st.mailbox,
      };
    },

    constraints(ctx = {}) {
      if (!st) return {};
      const t = ctx.t ?? st.lastT, s = schedule(t);
      return { cashOnHand: st.accounts.cash, icBalance: st.accounts.ic, workday: s.workday, shiftStart: s.start, shiftEnd: s.end, shiftReason: s.reason, staffMealFree: staffMeal(t).available, ...(cfg.enforceSchedule && !s.workday ? { cantWork: s.reason } : {}) };
    },

    // ================================================================ public API (deps.hub.get('economy'))
    balance() { return { ...st.accounts, total: total() }; },
    believed() { return { cash: st.accounts.cash, ic: st.accounts.ic, bank: believedBank(), lastSeen: { ...st.belief } }; },
    /** A payment the economy makes (home groceries, Kazuo's repair, gym…). Mirrored to the Mind. meta: { what, place, cat, method?, causes, t } */
    pay(amount, meta = {}) {
      if (amount && typeof amount === 'object') { meta = amount; amount = meta.amount; }   // also pay({ amount, … })
      return payNow(amount, { kind: 'pay', cat: meta.cat || meta.kind || 'other', ...meta, kind: 'pay', t: meta.t ?? st.lastT });
    },
    /** Money in (refunds, gifts): to cash unless meta.to = 'bank'. Mirrored to the Mind. */
    receive(amount, meta = {}) { const acct = meta.to === 'bank' ? 'bank' : 'cash'; return move([{ acct, delta: Math.round(amount) }], { kind: 'receive', cat: meta.cat || 'other', what: meta.what || `from ${meta.from || 'someone'}`, causes: meta.causes, bucket: meta.bucket || 'other', known: true, t: meta.t ?? st.lastT }); },
    /** ATM withdrawal (bank → cash) at an open ATM; amount null = top up to CONFIG.atm.target. → { ok, fee, id } */
    withdraw(amount, { placeId = 'bank', t = st.lastT, causes = [] } = {}) {
      const p = byId.get(placeId);
      if (!p?.services?.atm || !placeOpen(p, t, calendar, 'atm')) return { ok: false, reason: 'no open ATM here' };
      const want = amount ?? Math.max(cfg.atm.step, Math.ceil((cfg.atm.target - st.accounts.cash) / cfg.atm.step) * cfg.atm.step);
      const fee = atmFee(p, t);
      if (st.accounts.bank < want + fee) return { ok: false, reason: 'not enough in the account' };
      const m = move([{ acct: 'bank', delta: -want }, { acct: 'cash', delta: want }], { t, kind: 'transfer', cat: 'internal', what: `ATM withdrawal at ${p.name}`, place: p.id, causes, perceived: true });
      if (fee) move([{ acct: 'bank', delta: -fee }], { t, kind: 'fee', cat: 'fees', what: `ATM fee (${p.name})`, place: p.id, causes: [m.id], known: true, method: 'bank' });
      sawBalance(t, `ATM slip at ${p.name}`, p.id, [m.id]);
      return { ok: true, amount: want, fee, id: m.id };
    },
    /** The Mind's own money moves (Mind opts.onMoney): recorded in the economy's purses, never echoed back. */
    fromMind(m) {
      if (!st || echo || !m) return null;
      const delta = Math.round(Number(m.delta) || 0); if (!delta) return null;
      const t = st.lastT;
      const what = String(m.what || m.kind || '');
      if (delta < 0) {
        const amount = -delta;
        const paid = lastPaid && lastPaid.amount === amount && Math.abs(lastPaid.t - t) < 0.6 ? lastPaid : null;
        const tp = paid ? townPlace(`${paid.kind}:${paid.place}`) || townPlace(paid.place) : townPlace(what);
        let cat = 'other', prefer = null, place = tp?.id || paid?.place || null;
        if (m.kind === 'rent') { cat = 'rent'; prefer = 'bank'; }
        else if (/fare|tram|bus/i.test(what)) { cat = 'transport'; prefer = 'ic'; }
        else if (m.kind === 'purchase') { cat = 'purchases'; }
        else if (tp || paid) cat = { eat: 'eating out', cafe: 'cafés', yatai: 'eating out', kiosk: 'eating out', shop: 'shopping' }[(tp?.kind || paid?.kind)] || 'shopping';
        else if (/meals|small things|while away/i.test(what)) cat = 'estimated (while away)';
        if (paid) lastPaid = null;
        return payNow(amount, { t, kind: 'pay', cat, what, place, prefer, fromMind: true, bucket: m.kind, known: true });
      }
      const wages = m.kind === 'earned';
      return move([{ acct: wages ? 'bank' : 'cash', delta }], { t, kind: 'receive', cat: wages ? 'wages (credited by the Mind)' : 'other', what, fromMind: true, known: true });
    },
    /** Medical fee (total points × ¥10) → 30% copay, capped per month (高額療養費). Paid at the counter. */
    medicalBill({ total: fee, place = 'clinic', causes = [], t = st.lastT } = {}) {
      const d = dayOf(t), ym = d.date.slice(0, 7);
      st.medical ||= {}; const used = st.medical[ym] || 0;
      let copay = Math.round(fee * cfg.nhi.copay / 10) * 10;
      copay = Math.max(0, Math.min(copay, cfg.nhi.highCostCap - used));
      st.medical[ym] = used + copay; const ks = Object.keys(st.medical).sort(); while (ks.length > 6) delete st.medical[ks.shift()];
      if (!copay) return { copay: 0 };
      const r = payNow(copay, { t, kind: 'pay', cat: 'medical', what: `medical bill (30% of ${yen(fee)})`, place, causes, known: true });
      return { copay, id: r?.id };
    },
    /** The home module's metered usage for the month containing t (any subset): { kWh, gasM3, waterM3 } — replaces the estimate. */
    recordUsage(u = {}) { return mod.reportUsage({ ...u, t: u.t ?? (Number.isFinite(u.day) ? (u.day - 1) * 24 + 12 : st.lastT) }); },   // the home module's daily meter readings
    reportUsage({ kWh, gasM3, waterM3, t = st.lastT } = {}) {
      const u = utilityMonth(dayOf(t).date.slice(0, 7));
      if (Number.isFinite(kWh)) u.rep.kWh = (u.rep.kWh || 0) + kWh;
      if (Number.isFinite(gasM3)) u.rep.gasM3 = (u.rep.gasM3 || 0) + gasM3;
      if (Number.isFinite(waterM3)) u.rep.waterM3 = (u.rep.waterM3 || 0) + waterM3;
    },
    /** Raise a bill for another module (e.g. a repair invoice to pay later): { kind, label, amount, due, method, payAt, cat, causes } */
    bill(spec) { return issueBill(spec.t ?? st.lastT, { mail: false, method: 'slip', payAt: ['konbini', 'bank'], cat: 'other', periodStart: dayOf(spec.t ?? st.lastT).date, ...spec }); },
    price, customers: (t, weather) => shopModel.customersAt(t ?? st.lastT, weatherAt(t ?? st.lastT, weather), { priceRiseT: st.shop.lastRaiseT }),
    schedule, staffMeal, wage: (t) => wageAt(t ?? st.lastT), accrued() { return clone(st.payroll.accrual); },
    /** Integration helpers for the Mind. */
    payrollSince: () => st.payroll.since,
    accrualOnly: (ev, t) => (Number.isFinite(t ?? ev?.t) ? (t ?? ev.t) : st.lastT) >= st.payroll.since,
    rentCutover: () => ({ day: st.rent.cutoverDay, ym: st.rent.cutoverYm, t: (st.rent.cutoverDay - 1) * 24 }),
    /** Nights the Mind should still charge at ¥2,000 when it settles from lastRentDay to today (none from the cutover on). */
    mindRentNights: (lastRentDay, today) => Math.max(0, Math.min(today, st.rent.cutoverDay) - lastRentDay),
    upcoming(t = st.lastT, days = 60) {
      const out = st.bills.open.map((b) => ({ date: b.due, what: b.label, amount: b.amount, method: b.method }));
      const d = dayOf(t);
      for (let k = 0; k < Math.ceil(days / 28) + 1; k++) {
        const [y, m] = addMonths(d.year, d.month, k);
        const pd = prevBusiness(iso(y, m, cfg.payroll.payDom)); if (pd >= d.date) out.push({ date: pd, what: 'payday (transfer)', amount: null, method: 'in' });
        const rd = iso(y, m, cfg.rent.debitDom); const [ny, nm] = addMonths(y, m, 1);
        if (rd >= d.date && `${ny}-${pad2(nm)}` >= st.rent.cutoverYm && !(st.rent.paidThrough && `${ny}-${pad2(nm)}` <= st.rent.paidThrough)) out.push({ date: rd, what: `rent ${ny}-${pad2(nm)}`, amount: cfg.rent.monthly, method: 'debit' });
      }
      return out.filter((x) => x.date <= calendar.dateOf(d.gameDay + days)).sort((a, b) => (a.date < b.date ? -1 : 1));
    },
    dailyReport: (date) => st.days.find((d) => d.date === date || d.day === date) || null,
    monthlyReport: (ym) => st.months[ym] || null,
    ledgerRows: ({ since = 0, limit = 100 } = {}) => st.rows.filter((r) => r.t >= since).slice(-limit),
    _state: () => st,
  };
  const b2s = (b) => b.label.replace(/ \(slip [^)]*\)$/, '');
  const billBrief = (b) => ({ id: b.id, kind: b.kind, label: b.label, amount: b.amount, due: b.due, method: b.method, status: b.status, seen: b.seen, paidT: b.paidT, period: [b.periodStart, b.periodEnd] });
  return mod;
}
