// economy/config.mjs: every number the economy runs on, with where it came from.
//
// Rates are per game day / game month / game year (the contract's pace: 1 game hour = 30 real s, so a game month is
// about 6 real hours and a game year about 3 real days). Anything marked `est` is an estimate still to be checked
// against a primary source; it is a CONFIG value so the owner can correct it without touching code.

export const CONFIG = {
  schema: 1,

  // ---------------------------------------------------------------- accounts (seed split of the Mind's st.wallet)
  seed: {
    cashMin: 20000, cashMax: 40000, cashStep: 1000,       // he keeps ¥20–40k in his wallet (cash-heavy older Japanese habit)
    icMin: 1000, icMax: 3000, icStep: 100,                // a prepaid IC card for the tram
  },
  atm: {
    lowCash: 10000,            // below this he notices "cash is running low" and the ATM option appears
    target: 30000,             // he withdraws enough to get back to ~this, in ¥10,000 notes
    step: 10000,
    minutes: 5,
    // fees (regional shinkin card): own-bank ATM free weekdays 8:45–18:00, ¥110 otherwise; partner ATMs
    // (konbini / post office / supermarket corner) ¥110 weekdays 8:45–18:00, ¥220 otherwise. Typical shinkin tariff (est).
    fee: { own: [0, 110], partner: [110, 220] },
    freeHours: [8.75, 18],
  },
  ic: { topUp: 1000, minutesTopUp: 1 },                   // a ¥1,000 charge from cash at the tram ticket machine
  card: { prefersCashBelow: 10000 },                      // he pays cash under ¥10k where cash is taken

  // ---------------------------------------------------------------- wages (Ramen Hoshi)
  payroll: {
    closingDom: 20,            // 20日締め
    payDom: 25,                // 当月25日払い, moved to the previous business day if the 25th is a weekend/holiday
    payslipHour: 9,            // transfer lands at 09:00; the paper payslip is handed over at work that day or next shift
    employmentInsurance: 0.0055, // 雇用保険 worker share FY2025, general business 5.5/1000 (MHLW); FY2026+ est
    // income-tax withholding: NTA 電子計算機等の特例 (月額, 甲欄, no dependents); basic ¥580k/12 after the 2025 reform (est)
    withholding: { basicMonthly: 48334, rate1: 0.05105, cap1: 162500, rate2: 0.1021, sub2: 8296, cap2: 275000, rate3: 0.2042, sub3: 36374 },
    yearEnd: { basicDeduction: 580000, rate: 0.05105 },   // 年末調整 (2025 reform raised the basic deduction; est)
  },
  wage: {
    reviewMonth: 4,            // yearly review at the start of the fiscal year
    raiseIfGrowth: [[1.04, 50], [1.015, 30], [1.0, 20]],  // revenue growth (12 mo vs prior 12) → raise ¥/h; else none
    // Ehime prefectural minimum wage: FY2025 ¥1,033 (JIL), effective 2025-12-01. Later years est +¥60/yr.
    minWage: { base: 1033, baseYear: 2025, perYear: 60, effMonth: 12 },
    floorMargin: 0,            // a forced raise lands exactly on the new minimum
  },

  // ---------------------------------------------------------------- rent, lease, utilities, phone
  rent: {
    monthly: 42000,            // 1K in a small coastal town: athome Onomichi ¥41–44k (Appendix C)
    debitDom: 27,              // 前月27日 bank debit for the next month (口座振替)
    leaseStart: '2023-04-03',  // gap fill: he took the flat when he arrived (game day 1); nothing in his mind contradicts it
    leaseYears: 2,
    renewalFeeP: 0.13,         // renewal fees exist on ~13% of Ehime properties (MLIT survey, Appendix C)
    renewalFeeMonths: 1,
    fireInsurance: 16000,      // 家財保険 renewed with the lease, ¥15–20k / 2 yr (est)
    noticeDaysBefore: 60,
  },
  utilities: {
    // Shikoku Electric 従量電灯A-like tiers incl. fuel adjustment + renewables levy (est, 2025–26 level)
    electricity: { basic: 400, tiers: [[120, 28.5], [300, 35.0], [Infinity, 39.0]], noticeDom: 3, debitDom: 22 },
    // LP gas (propane is the norm in small Shikoku towns): basic + per m³ (est, Ehime LP ~¥700/m³ all-in at 5 m³)
    gas: { basic: 1800, perM3: 600, noticeDom: 6, debitDom: 26 },
    // municipal water + sewer, billed every two months (even months) (est)
    water: { basic2m: 2200, perM3: 150, noticeDom: 8, debitDom: 26, months: [2, 4, 6, 8, 10, 12] },
    // fallback usage model when the home module reports none (per day / per hour at home)
    fallback: {
      kWhBase: 4.0, kWhAwakeH: 0.12, kWhHeatH: 0.4, kWhCoolH: 0.3, heatMonths: [12, 1, 2, 3], coolMonths: [7, 8, 9],
      gasBase: 0.17, gasWinterMul: 1.4, gasMealAtHome: 0.03,
      waterBase: 0.22,
    },
  },
  phone: { monthly: 2970, debitDom: 26 },                 // a 20 GB carrier sub-brand plan (ahamo-class ¥2,970, 2025 price)

  // ---------------------------------------------------------------- public insurance and taxes
  pension: { national: 17510, untilAge: 60 },             // FY2025 ¥17,510/month (Hiroshima city page, Appendix C)
  oldAgePension: {
    // he is born 1964 → no special early pension; claim at 65. Amounts are est from his saved background
    // (three decades in a Nagoya corporation): full basic pension FY2025 ¥69,308/mo + earnings-related part (est).
    basicMonthly: 69308, earningsMonthly: 65000, claimAge: 65, letterMonthsBefore: 3,
    payMonths: [2, 4, 6, 8, 10, 12], payDom: 15,
  },
  nhi: {
    // National Health Insurance (国保税), 旧ただし書き方式: income-based % of (給与所得 − ¥430k) + per person + per household.
    // Town-level rates vary; these are est for a small Ehime town. Paid in 10 instalments June–March by slip.
    medical: { rate: 0.070, perCapita: 27000, perHousehold: 20000, cap: 660000 },
    support: { rate: 0.024, perCapita: 9000, perHousehold: 6500, cap: 260000 },
    care: { rate: 0.020, perCapita: 10000, perHousehold: 6000, cap: 170000, ages: [40, 64] },
    kodomo: { rate: 0.0025, perCapita: 1500, from: '2026-04-01' }, // 子ども・子育て支援金 from FY2026 (rates est)
    noticeMonth: 6, noticeDom: 15, instalmentMonths: [6, 7, 8, 9, 10, 11, 12, 1, 2, 3],
    copay: 0.30,               // under 70
    highCostCap: 57600,        // 高額療養費 category エ (base ≤ ¥2.1M), per month
  },
  careOver65: { monthly: 6400 }, // 介護保険 1号 premium at 65+ (Ehime town level, est)
  residentTax: {
    rate: 0.10, perCapita: 5700, // 6% city + 4% prefecture; 均等割 ¥3,000+¥1,000+forest ¥1,000 + Ehime forest ¥700
    basic: 430000, adjust: 2500, exemptIncome: 450000,
    months: [6, 7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5], // special collection (特別徴収) from June pay to May pay
  },
  scooter: {
    insurance1y: 6910,         // 自賠責 原付 12 months (2023-04 rate table); the plan's "~¥7,500" was rounded
    lightVehicleTax: 2000,     // 軽自動車税 種別割, 50cc
    taxNoticeDom: 8, taxDue: '05-31',
    insuranceNoticeDays: 30,
  },
  socialInsurance: {
    employer: { form: 'individual', industry: 'restaurant', established: 'before-genesis' },
    // Dated rules (MHLW, Appendix C). He works ~45 h/week, i.e. full-time-equivalent: the part-time size test matters
    // only once Ramen Hoshi is a covered workplace (適用事業所). An individual restaurant is not one today.
    rules: [
      { id: 'si-size-501', date: '2016-10-01', size: 501, text: 'short-time workers at firms with 501+ insured staff are enrolled' },
      { id: 'si-size-101', date: '2022-10-01', size: 101, text: 'the firm-size threshold for short-time workers drops to 101+' },
      { id: 'si-size-51', date: '2024-10-01', size: 51, text: 'the firm-size threshold drops to 51+' },
      { id: 'si-wage-test', date: '2026-10-01', wageTest: false, text: 'the ¥88,000 monthly wage test for short-time workers is abolished (planned)' },
      { id: 'si-size-36', date: '2027-10-01', size: 36, text: 'the firm-size threshold drops to 36+' },
      { id: 'si-individual-5', date: '2029-10-01', individual5: true, text: 'individual businesses with 5+ staff in every industry are covered (newly established ones)' },
      { id: 'si-size-21', date: '2029-10-01', size: 21, text: 'the firm-size threshold drops to 21+' },
      { id: 'si-size-11', date: '2032-10-01', size: 11, text: 'the firm-size threshold drops to 11+' },
      { id: 'si-size-all', date: '2035-10-01', size: 1, text: 'the firm-size threshold is removed' },
    ],
    // employee shares if he is ever enrolled (協会けんぽ Ehime + 介護 + 厚生年金), est
    health: 0.050, care: 0.008, pension: 0.0915,
  },

  // ---------------------------------------------------------------- prices
  cpi: {
    // monthly log-drift so the year is ~+2.5% (BoJ target band, recent Japan CPI 2–3%); sd per month
    general: { annual: 0.025, sd: 0.0018 },
    food: { annual: 0.035, sd: 0.0035 },
    energy: { annual: 0.02, sd: 0.006 },
    ingredients: { annual: 0.045, sd: 0.004 },            // ramen inputs: +41% since 2020 vs shelf +15% (Appendix C)
    publishDom: 20,                                       // the index for month M is published around the 20th of M+1
  },
  placeLevel: { supermarket: 1.0, konbini: 1.12, pharmacy: 1.0, drugstore: 1.0, petrol: 1.0, workshop: 1.0, shop: 1.05 },
  repricing: {
    stickiness: 0.065,          // a menu is reprinted only once the cost-driven target is ≥6.5% above the posted price
    noticeDays: 14,             // a notice goes up at the counter two weeks before
    ramen: { costShare: 0.31, trigger: 0.345, round: 50, elasticity: 0.03, elasticityMonths: 2 },
  },
  // seasonal multipliers by tag, Jan..Dec (MAFF wholesale seasonality, rounded; est)
  seasonal: {
    leaf: [1.25, 1.2, 1.1, 0.95, 0.85, 0.85, 0.95, 1.0, 1.05, 1.0, 0.95, 1.1],
    root: [0.85, 0.85, 0.9, 1.0, 1.1, 1.15, 1.2, 1.2, 1.1, 1.0, 0.9, 0.85],
    salad: [1.3, 1.3, 1.2, 1.05, 0.95, 0.85, 0.8, 0.8, 0.9, 1.0, 1.1, 1.2],
    fruit: [0.95, 1.0, 1.05, 1.1, 1.1, 1.05, 1.0, 1.0, 0.95, 0.9, 0.9, 0.92],
    fish: [1.05, 1.05, 1.0, 1.0, 1.0, 1.0, 1.05, 1.05, 0.95, 0.9, 0.95, 1.05],
  },

  // ---------------------------------------------------------------- Ramen Hoshi as a business
  shop: {
    place: 'Ramen Hoshi', placeId: 'eat:Ramen Hoshi',
    ownerId: 'sato', ownerName: 'Mr. Sato',              // the owner (plan §4.4); canonised by the social module
    lunch: [11, 14.5], dinner: [17.5, 21],
    closedDow: [3],                                       // closed Wednesdays (his own day off too)
    closedDates: ['12-31', '01-01', '01-02', '01-03'],    // New Year
    seats: 14, turnoverPerHour: 2.3,
    // expected bowls per open hour on an ordinary day (lunch peak, dinner peak) → ~100 a day
    profile: { 11: 11, 12: 24, 13: 16, 14: 5, 17: 4, 18: 13, 19: 17, 20: 11 },
    dow: [1.2, 0.9, 0.95, 1.0, 1.0, 1.15, 1.25],          // Sun..Sat
    dinnerFriSat: 1.1,
    holiday: 1.25,
    periods: { 'golden-week': 1.35, obon: 1.4, 'summer-holidays': 1.1, 'summer-festivals': 1.05, bonenkai: 1.1, hanami: 1.1 },
    season: [1.15, 1.15, 1.05, 1.0, 0.95, 0.9, 0.85, 0.88, 0.95, 1.0, 1.05, 1.12], // Jan..Dec: ramen is winter food
    weather: { clear: 1.0, cloudy: 0.97, rain: 0.8, storm: 0.45, typhoon: 0.25, snow: 0.7 },
    payday: { from: 25, mul: 1.08, early: [1, 3], earlyMul: 1.04 },
    noiseSd: 0.12,
    spendMul: 1.18,            // sides, gyoza, beer on top of the bowl
    costs: { ingredientShare: 0.31, rentMonthly: 240000, utilitiesMonthly: 180000, staffWage: 1150, cookHours: 10.5, cooks: 3 },
    staffMeal: { window: [14.5, 17.75], minHoursWorked: 3, offDayDiscount: 0.5 },
    slow: { ratio: 0.86, months: [2, 6], cutTo: 15 },     // a slow Feb / tsuyu June: weekday shift ends at 15:00 next month
    busy: { periods: ['golden-week', 'obon'], extra: [10, 15], answerDays: 3 },
  },

  log: { daily: false },       // a [money] line per day is noise next to the Mind's [ledger]; on only for discrepancies
  keep: { rows: 150, days: 90, months: 36, payslips: 24, bills: 40, hours: 24 * 7, priceHistory: 12, seen: 400 },
};

export const SOURCES = {
  rent: 'https://www.athome.co.jp/chintai/souba/hiroshima/onomichi-city/',
  renewal: 'https://tokyu-housing-lease.co.jp/info/news/pdf/2018091001-details.pdf',
  pension: 'https://www.city.hiroshima.lg.jp/living/hoken-nenkin/1021145/1006017/1025571/1038157.html',
  socialInsurance: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000147284_00021.html',
  minimumWage: 'https://www.jil.go.jp/kokunai/blt/backnumber/2025/10/special_01.html',
  ramenPrices: ['https://prtimes.jp/main/html/rd/p/000001375.000043465.html', 'https://news.nissyoku.co.jp/?p=1288930'],
  scooter: ['https://allabout.co.jp/gm/gc/425735/', 'https://motor-fan.jp/article/1304240/'],
  withholding: 'NTA: 電子計算機等による源泉徴収税額の計算の特例 (月額表 甲欄)',
  nhi: 'est: municipal 国民健康保険税 tables (旧ただし書き方式) — still to verify for an Ehime town',
};
