// home/scooter.mjs: his 50cc gentsuki as a machine: odometer, fuel, oil, tyres, brakes, battery, breakdowns.
//
// Numbers (CONFIG.SCOOTER in index.mjs):
//   fuel economy 40–60 km/L (this one: ~50 at a steady 30 km/h, worse cold and on very short trips); tank 4.5 L
//   engine oil every ~3,000 km or a year, whichever first (a 50cc 4-stroke; time matters because oil ages)
//   tyres ~10,000 km front / ~8,000 km rear; drum-brake shoes ~10,000 km; rain riding wears both ~1.6×
//   battery 2–3 years (each battery's own life drawn once when fitted); a weak battery still kick-starts
//   breakdowns: a per-km hazard that rises with overdue oil, worn tyres and age (causal: no wear, ~no breakdown)
//   costs: compulsory insurance (自賠責) ~¥7,500 a year on the purchase anniversary; light-vehicle tax (軽自動車税)
//   ¥2,000 a year, assessed to the owner on April 1 and billed in May.
//   One real fact: 50cc production ended in October 2025, so parts for older machines take longer (partsDelayDays).

export function newScooter(cfg, since, rng) {
  const S = cfg.SCOOTER;
  return {
    odoKm: 0, odoNote: 'km since the home module began; the odometer at purchase was not recorded',
    fuelL: Math.round(S.tankL * rng.range(0.35, 0.8, 'home', 'scooter', 'seed', 'fuel') * 100) / 100,
    fuelBelief: null,                                        // what he last read off the gauge (0..1, quarter steps)
    kmPerL: Math.round(rng.normal(S.kmPerL, 3, 'home', 'scooter', 'kmPerL') * 10) / 10,
    lastOilKm: 0, lastOilT: since,                           // assumed serviced when Kazuo sold it (the deal on day 238)
    tyreF: 0.9, tyreR: 0.85, brakes: 0.85,                   // condition 0..1 at migration (lightly used since purchase)
    batteryT: since, batteryLifeY: Math.round(rng.normal(S.batteryLifeY, 0.3, 'home', 'scooter', 'battery', 0) * 100) / 100,
    batteryNo: 0, kick: false,
    rainKm: 0, rides: 0,
    broken: null,                                            // { what, since, at, ev, parts?, readyDay? }
    at: 'home',                                              // where it is parked ('home' | a place name | 'workshop')
    insuranceDay: null, taxYearPaid: null,
    risk: 0,
  };
}

export const r2 = (x) => Math.round(x * 100) / 100;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/** Battery health 0..1 at t (age vs its own life; cold days take another 0.1). */
export function batteryHealth(sc, t, tempC) {
  const ageY = (t - sc.batteryT) / 24 / 365;
  return clamp(1 - ageY / sc.batteryLifeY - (tempC < 5 ? 0.1 : 0), -0.5, 1);
}

/** How far past the oil change it is: 0 = within interval; 1 = a whole interval overdue. */
export function oilOverdue(sc, cfg, t) {
  const S = cfg.SCOOTER;
  const byKm = (sc.odoKm - sc.lastOilKm) / S.oilKm;
  const byTime = (t - sc.lastOilT) / 24 / S.oilDays;
  return Math.max(0, Math.max(byKm, byTime) - 1);
}

/** Hazard per km of a breakdown, with its factors (the causes a breakdown will cite). */
export function hazard(sc, cfg, t, rain) {
  const S = cfg.SCOOTER;
  const oil = oilOverdue(sc, cfg, t);
  const tyreMin = Math.min(sc.tyreF, sc.tyreR);
  const ageY = sc.purchaseT != null ? (t - sc.purchaseT) / 24 / 365 : 3;
  const engine = S.baseHazardKm * (1 + S.oilHazardMul * oil) * (1 + 0.08 * ageY);
  const puncture = S.punctureKm * (1 + 4 * (1 - tyreMin)) * (rain ? 1.5 : 1);
  const brake = sc.brakes < 0.08 ? S.baseHazardKm * 10 : 0;
  return { perKm: engine + puncture + brake, engine, puncture, brake, oil: r2(oil), tyreMin: r2(tyreMin), ageY: r2(ageY) };
}

/**
 * One ride of `km` at t. Mutates sc; returns { fuelOut?, breakdown?: { what, causes }, notices: [string], usedL }.
 * The draw keys include the ride's minute so the same ride always has the same fate.
 */
export function ride(sc, cfg, rng, t, km, { rain = false, tempC = 15 } = {}) {
  const S = cfg.SCOOTER;
  const out = { notices: [], usedL: 0 };
  const mul = rain ? S.rainWearMul : 1;
  const coldMul = tempC < 8 ? 0.9 : 1;
  const shortMul = km < 2 ? 0.85 : 1;                     // cold engine: short trips use more fuel per km
  const used = km / (sc.kmPerL * coldMul * shortMul);
  out.usedL = r2(used);
  const h = hazard(sc, cfg, t, rain);
  sc.odoKm = Math.round((sc.odoKm + km) * 1000) / 1000;
  sc.rides += 1;
  if (rain) sc.rainKm = r2(sc.rainKm + km);
  sc.tyreF = clamp(sc.tyreF - (km / S.tyreFKm) * mul, 0, 1);
  sc.tyreR = clamp(sc.tyreR - (km / S.tyreRKm) * mul, 0, 1);
  sc.brakes = clamp(sc.brakes - (km / S.brakeKm) * mul, 0, 1);
  sc.fuelL = r2(Math.max(0, sc.fuelL - used));
  sc.fuelBelief = Math.round((sc.fuelL / S.tankL) * 4) / 4;   // he sees the gauge while riding
  const key = Math.round(t * 60);
  if (sc.fuelL <= 0) { out.fuelOut = true; return out; }
  const bh = batteryHealth(sc, t, tempC);
  if (bh < S.batteryWeakAt && !sc.kick) { sc.kick = true; out.batteryWeak = { health: r2(bh) }; }
  const p = 1 - Math.exp(-h.perKm * km);
  sc.risk = r2(h.perKm);
  if (rng.draw(p, 'home', 'scooter', 'breakdown', key)) {
    // which part gives: weighted by each part's share of the hazard
    const what = rng.weighted([['engine', h.engine], ['puncture', h.puncture], ['brakes', h.brake]], 'home', 'scooter', 'part', key);
    const causes = [{ cond: 'oilOverdue', value: h.oil }, { cond: 'tyreWear', value: r2(1 - h.tyreMin) }, { cond: 'scooterAgeY', value: h.ageY }];
    if (rain) causes.push({ cond: 'rainRiding', value: true });
    if (what === 'brakes') causes.push({ cond: 'brakeShoes', value: r2(sc.brakes) });
    out.breakdown = { what, causes, p: Math.round(p * 1e5) / 1e5 };
  }
  if (h.oil > 0.3) out.notices.push('the engine sounds rougher than it used to');
  if (sc.brakes < 0.25) out.notices.push('the brakes squeal when I stop');
  if (sc.fuelL / S.tankL < 0.2) out.notices.push('the fuel needle is near E');
  return out;
}

/** Work the workshop does for a list of jobs → { jobs: [{job, yen, minutes}], partsDelayDays }. */
export function quoteService(sc, cfg, t) {
  const S = cfg.SCOOTER, P = S.prices;
  const jobs = [];
  if (sc.broken?.what === 'engine') jobs.push({ job: 'engine repair', yen: P.engine, minutes: 90, parts: true });
  if (sc.broken?.what === 'puncture') jobs.push({ job: 'puncture / tyre', yen: P.tyre, minutes: 40 });
  if (sc.broken?.what === 'brakes' || sc.brakes < 0.3) jobs.push({ job: 'brake shoes', yen: P.brakes, minutes: 40 });
  if (oilOverdue(sc, cfg, t) > 0 || (sc.odoKm - sc.lastOilKm) > S.oilKm * 0.8 || (t - sc.lastOilT) / 24 > S.oilDays * 0.8) jobs.push({ job: 'oil change', yen: P.oil, minutes: 20 });
  if (Math.min(sc.tyreF, sc.tyreR) < 0.2 && sc.broken?.what !== 'puncture') jobs.push({ job: 'tyre', yen: P.tyre, minutes: 40 });
  if (batteryHealth(sc, t, 15) < S.batteryWeakAt + 0.1) jobs.push({ job: 'battery', yen: P.battery, minutes: 15 });
  return { jobs, partsDelayDays: jobs.some((j) => j.parts) ? S.partsDelayDays : 0 };
}

export function applyService(sc, cfg, t, jobs) {
  for (const j of jobs) {
    if (j.job === 'oil change') { sc.lastOilKm = sc.odoKm; sc.lastOilT = t; }
    if (j.job === 'brake shoes') sc.brakes = 1;
    if (j.job === 'tyre' || j.job === 'puncture / tyre') { if (sc.tyreF < sc.tyreR) sc.tyreF = 1; else sc.tyreR = 1; if (j.job === 'tyre' && Math.min(sc.tyreF, sc.tyreR) < 0.2) { sc.tyreF = 1; sc.tyreR = 1; } }
    if (j.job === 'battery') { sc.batteryT = t; sc.batteryNo += 1; sc.kick = false; }
    if (j.job === 'engine repair') { sc.lastOilKm = sc.odoKm; sc.lastOilT = t; }
  }
  sc.broken = null;
}
