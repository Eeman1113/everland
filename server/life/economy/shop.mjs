// economy/shop.mjs: Ramen Hoshi as a business. Customer flow per hour is a deterministic function of the hour's
// causes: opening hours, weekday, holidays and seasonal periods (calendar facts), the season (ramen is winter food),
// the weather that hour, paydays, a recent price rise (elasticity), and a seeded day/hour noise lane.
//
//   customersAt(t, weather, opts) → { open, count, expected, factors }
// Nothing here creates an event; the economy module records the hours as they pass and summarises each day.

export function createShopModel(cfg, rng, calendar) {
  const S = cfg.shop;
  const closedDate = (d) => S.closedDates.includes(d.date.slice(5));
  function isOpenDay(d) { return !S.closedDow.includes(d.dow) && !closedDate(d); }
  function isOpenHour(h) { return (h >= S.lunch[0] && h < S.lunch[1]) || (h >= S.dinner[0] && h < S.dinner[1]); }

  /** Customers in the hour starting at floor(t). `weather` is that hour's state ('clear' | 'cloudy' | 'rain' | …). */
  function customersAt(t, weather = 'cloudy', { priceRiseT = null } = {}) {
    const H = Math.floor(t), g = Math.floor(H / 24) + 1, hour = H - (g - 1) * 24;
    const d = calendar.day(g);
    const factors = {};
    if (!isOpenDay(d)) return { open: false, count: 0, expected: 0, factors: { closed: S.closedDow.includes(d.dow) ? 'weekly closing day' : 'New Year closing' } };
    // fraction of this clock hour the shop is open (lunch ends 14:30, dinner starts 17:30)
    let frac = 0;
    for (const [a, b] of [S.lunch, S.dinner]) frac += Math.max(0, Math.min(hour + 1, b) - Math.max(hour, a));
    if (frac <= 0) return { open: false, count: 0, expected: 0, factors: { closed: 'between services' } };
    let base = S.profile[hour] ?? 0;
    factors.dow = S.dow[d.dow];
    if (hour >= S.dinner[0] && (d.dow === 5 || d.dow === 6)) factors.dinnerWeekend = S.dinnerFriSat;
    if (d.isHoliday) factors.holiday = S.holiday;
    for (const p of d.periods) if (S.periods[p]) factors[p] = S.periods[p];
    factors.season = S.season[d.month - 1];
    factors.weather = S.weather[weather] ?? 1;
    if (d.dom >= S.payday.from) factors.payday = S.payday.mul;
    else if (d.dom >= S.payday.early[0] && d.dom <= S.payday.early[1]) factors.payday = S.payday.earlyMul;
    if (priceRiseT != null && t - priceRiseT >= 0 && t - priceRiseT < cfg.repricing.ramen.elasticityMonths * 30 * 24) factors.priceRise = 1 - cfg.repricing.ramen.elasticity;
    let mul = 1; for (const v of Object.values(factors)) mul *= v;
    const expected = base * mul;
    const noise = Math.exp(rng.normal(0, S.noiseSd, 'economy', 'shop', 'customers', g, hour));
    const cap = Math.round(S.seats * S.turnoverPerHour * frac);
    const count = Math.max(0, Math.min(cap, Math.round(expected * noise)));
    return { open: true, count, expected: Math.round(expected * 10) / 10, cap, factors };
  }

  /** The shop's costs for a day with `revenue` (ingredients scale with the ingredient index). */
  function dayCosts(revenue, ingIndex, openDay, daysInMonth) {
    const C = S.costs;
    const ingredients = Math.round(revenue * C.ingredientShare * ingIndex);
    const fixed = Math.round((C.rentMonthly + C.utilitiesMonthly) / daysInMonth);
    const labour = openDay ? Math.round(C.cooks * C.cookHours * C.staffWage) : 0; // the cooks (his own pay is booked by payroll)
    return { ingredients, fixed, labour, total: ingredients + fixed + labour };
  }

  return { customersAt, isOpenDay, isOpenHour, dayCosts };
}
