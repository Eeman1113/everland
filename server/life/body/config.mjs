// =====================================================================================================
// body/config.mjs: every number of the body model, in one place, each with where it came from.
// Rates are per GAME hour or per GAME day (CONTRACT.md "Time": the pace stays 1 game h = 30 real s).
// =====================================================================================================

export const SCHEMA = 1;

export const CONFIG = {
  // ---- ageing (one knob: at this pace he ages ~1 year per ~3 real days, so the owner can slow it down)
  agingScale: 1,              // effective age = 58 + (age − 58) × agingScale
  // ---- the vital floor (CONTRACT invariant 1)
  vitalCritical: 0.30,        // below this: the guaranteed rescue path starts (emergency → ambulance → hospital)
  vitalFloor: 0.15,           // never below this, enforced after every update (severities are clamped to keep it)
  vitalCallable: 0.55,        // below this (or a serious injury) he may call an ambulance himself (option)
  // ---- sleep (Borbély two-process; MHLW 2017: 44.9% of men in their 50s sleep < 6 h)
  sleepNeedH: 7.0,            // need per night before illness multipliers
  sleepTauWakeH: 18.2,        // homeostatic pressure rise time constant (Borbély/Daan 1984)
  sleepTauSleepH: 4.2,        // ... and decay while asleep
  sleepDebtMax: 25,
  caffeineHalfLifeH: 5.5,     // ~5 h adults, a little longer past 60
  coffeeMg: 90, matchaMg: 60,
  alcoholElimGph: 6.5,        // grams ethanol per hour (≈ 0.1 g/kg/h at 67 kg)
  hangoverFromG: 40,          // evening peak above this → hangover next morning
  // ---- illness exposure (CDC: adults 2–3 colds/yr; Japan flu peaks late Jan–Feb, WHO WPSAR)
  coldPrevalence: 0.034,      // mean share of people infectious with a cold (2.5/yr × 5 d / 365)
  coldBetaContact: 0.0017,    // P(infection) per brief contact with an infectious person, susceptibility 1
  coldBetaCloseH: 0.006,      // per hour of close contact: a coughing coworker over a 5-day, 45 h week → ~20–25% (household SAR for colds)
  fluPrevalencePeak: 0.022,   // share infectious at the season peak (sentinel ILI ~40/site in late Jan)
  fluBetaContact: 0.003,
  fluBetaCloseH: 0.01,        // → ~35% over a shared week (flu household SAR 10–40%)
  noroPerMealOut: 0.0008,     // per meal eaten out at the norovirus season peak (Nov–Feb)
  refractoryDays: 21,         // after a cold: short cross-immunity
  // ---- travel exposure. Physical travel (2026-12-29) makes a trip last as long as the 3D town needs to show it
  // (1 real s = 2 game min): a game minute on foot covers ~0.95 m, where a real walker covers ~78 m. Charging falls,
  // steps, foot load and crowd contact per game minute of travel made him ~80x more exposed than a real commute
  // (35 falls in a year from 2026-12-29). Travel exposure is counted per real-equivalent minute: lived distance ÷ real pace.
  walkShownMS: 1.9,           // the visible walking pace the trip is timed by (server/abstract-body TRAVEL.WALK_MS)
  walkRealMS: 1.3,            // a real 60-year-old's walking pace (4.5 km/h)
  tramShownMS: 6,             // the browser's trams (TRAVEL tram speed); a real tram is about as fast
  tramRealMS: 6,
  gameMinPerRealS: 2,         // 30 real s per game hour
  livedScale: 3,              // lived metres per town metre (abstract-body TRAVEL.LIVED_SCALE, the odometer's scale)
  // ---- injuries (hazards per real-equivalent minute of exposure, before multipliers)
  fallPerWalkMin: 6.0e-6,     // dry, daylight, rested → ~0.06/yr; wet × dark × fatigue × hurry multiply
  burnPerWorkMin: 0.65e-5,    // hot bowls and broth at the counter
  cutPerWorkMin: 3.5e-6,
  crashPerRideMin: 1.2e-5,    // moped, dry, daylight, rested (≈ 0.03/yr at ~8 riding min/day)
  bodyDrawsCrashes: true,     // when no 'travel' module is on the hub, the body decides crashes itself on 'rode'
  // ---- loads
  backCapacityH: 9.0,         // standing-equivalent hours a fit back carries per day without strain
  backStrainK: 0.05,          // hazard per day ∝ K × (backF − 1.25)²  (→ ~0.5–1 acute episodes a year on a standing job)
  kneeFlareK: 0.0007,         // per day at age 50, × (steps/10k) × weight × age
  // ---- heat (JMA heatstroke guidance; WBGT ≥ 28 'severe warning')
  heatThresholdC: 31,
  heatInK: 0.12, heatOutK: 0.8,   // + acclimatization: ~2 weeks of heat raise tolerance by up to 1.5 °C
  // ---- body
  heightCm: 168, startWeightKg: 67,  // MHLW National Health & Nutrition Survey 2019, men 55–59 means (no fact in his mind says otherwise)
  kcalPerKg: 7700,
  // ---- money (NHI 30% co-pay; 2024 fee schedule; high-cost cap category エ: ¥57,600/month)
  copay: 0.3, monthlyCap: 57600, hospitalMealYen: 490,
  // ---- housekeeping
  keepNights: 30, keepDays: 120, keepHistory: 80, keepCare: 80, keepSeen: 400,
  maxCatchUpH: 24 * 7,        // restart gap: integrate at most a week
  substepH: 0.25,
};

export const REGIONS = ['head', 'neck', 'shoulderL', 'shoulderR', 'upperBack', 'lowerBack', 'armL', 'armR', 'handL', 'handR',
  'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR', 'footL', 'footR', 'chest', 'abdomen'];

export const REGION_WORDS = {
  head: 'my head', neck: 'my neck', shoulderL: 'my left shoulder', shoulderR: 'my right shoulder', upperBack: 'between my shoulder blades',
  lowerBack: 'my lower back', armL: 'my left arm', armR: 'my right arm', handL: 'my left hand', handR: 'my right hand', hipL: 'my left hip',
  hipR: 'my right hip', kneeL: 'my left knee', kneeR: 'my right knee', ankleL: 'my left ankle', ankleR: 'my right ankle', footL: 'my left foot',
  footR: 'my right foot', chest: 'my chest', abdomen: 'my stomach',
};
export const PAIR_WORDS = { shoulder: 'my shoulders', arm: 'my arms', hand: 'my hands', hip: 'my hips', knee: 'my knees', ankle: 'my ankles', foot: 'my feet' };

// Condition table. sev is 0–1. Times in game hours/days. `pain`: region → pain per unit severity (capped at 10).
// lethal: how much severity eats into the vital score. fever: °C above 36.6 at sev 1.
export const CONDS = {
  cold:        { label: 'a cold', dx: 'a common cold (viral)', type: 'infection', incubH: [24, 72], riseH: 30, peak: [0.14, 0.32], plateauH: 30, recDays: [4, 7], lethal: 0.12, fever: 2.2,
                 contagious: [-12, 120], pain: { head: 8, neck: 3, chest: 4 }, inpatientDays: 0 },
  flu:         { label: 'the flu', dx: 'influenza', type: 'infection', incubH: [24, 72], riseH: 10, peak: [0.42, 0.72], plateauH: 48, recDays: [5, 9], lethal: 0.6, fever: 4.4,
                 contagious: [-24, 144], pain: { head: 9, neck: 5, upperBack: 6, lowerBack: 6, armL: 5, armR: 5, kneeL: 4, kneeR: 4, chest: 3 }, inpatientDays: 4 },
  pneumonia:   { label: 'a chest infection', dx: 'pneumonia (bacterial, after influenza)', type: 'infection', riseH: 60, peak: [0.95, 0.95], plateauH: 0, recDays: [10, 16], lethal: 0.95, fever: 3.8,
                 needs: 'antibiotics', pain: { chest: 9, head: 4, upperBack: 4 }, inpatientDays: 8 },
  gastro:      { label: 'a stomach bug', dx: 'acute gastroenteritis', type: 'infection', incubH: [12, 48], riseH: 6, peak: [0.3, 0.6], plateauH: 18, recDays: [1.5, 3], lethal: 0.35, fever: 2.6,
                 contagious: [0, 72], pain: { abdomen: 10, head: 3 }, inpatientDays: 2, dehydrates: 0.09 },
  hangover:    { label: 'a hangover', dx: 'a hangover', type: 'toxic', riseH: 0, peak: null, plateauH: 2, recDays: [0.45, 0.6], lethal: 0.08, fever: 0,
                 pain: { head: 12, abdomen: 5 }, inpatientDays: 0, dehydrates: 0.02 },
  heat:        { label: 'heat exhaustion', dx: 'heat exhaustion / heatstroke', type: 'heat', lethal: 1.0, fever: 4.0, pain: { head: 9, abdomen: 4 }, inpatientDays: 3, dehydrates: 0.05 },
  backStrain:  { label: 'a strained back', dx: 'acute lumbar strain', type: 'injury', riseH: 6, peak: [0.4, 0.7], plateauH: 36, recDays: [7, 21], lethal: 0, fever: 0, pain: { lowerBack: 11 }, inpatientDays: 0, chronicGain: 0.3 },
  kneeFlare:   { label: 'a sore knee', dx: 'knee osteoarthritis flare', type: 'injury', riseH: 24, peak: [0.2, 0.45], plateauH: 48, recDays: [7, 18], lethal: 0, fever: 0, pain: { knee: 10 }, inpatientDays: 0, chronicGain: 0.15 },
  burn:        { label: 'a burn', dx: 'a burn', type: 'injury', riseH: 0, plateauH: 6, recDays: [4, 16], lethal: 0.3, fever: 0, pain: { hand: 30 }, inpatientDays: 7, scarAt: 0.2 },
  cut:         { label: 'a cut', dx: 'a laceration', type: 'injury', riseH: 0, plateauH: 6, recDays: [5, 10], lethal: 0.2, fever: 0, pain: { hand: 25 }, inpatientDays: 0, scarAt: 0.18, infects: true },
  bruise:      { label: 'a bruise', dx: 'a contusion', type: 'injury', riseH: 0, plateauH: 24, recDays: [5, 12], lethal: 0, fever: 0, pain: { hip: 14 }, inpatientDays: 0 },
  abrasion:    { label: 'scrapes', dx: 'abrasions', type: 'injury', riseH: 0, plateauH: 12, recDays: [7, 14], lethal: 0.1, fever: 0, pain: { region: 15 }, inpatientDays: 0, scarAt: 0.25, infects: true },
  sprain:      { label: 'a twisted ankle', dx: 'an ankle sprain', type: 'injury', riseH: 3, plateauH: 48, recDays: [12, 35], lethal: 0, fever: 0, pain: { ankle: 12 }, inpatientDays: 0, chronicGain: 0.2 },
  fracture:    { label: 'a broken bone', dx: 'a fracture', type: 'injury', riseH: 0, plateauH: 72, recDays: [42, 70], lethal: 0.3, fever: 0, pain: { region: 12 }, inpatientDays: 6, needs: 'immobilise', chronicGain: 0.5, fitnessCost: 0.05 },
  concussion:  { label: 'a knock to the head', dx: 'a concussion', type: 'injury', riseH: 0, plateauH: 24, recDays: [7, 28], lethal: 0.9, fever: 0, pain: { head: 12, neck: 6 }, inpatientDays: 2 },
  internal:    { label: 'a hard blow to the stomach', dx: 'internal bleeding (splenic injury)', type: 'injury', riseH: 8, peak: [0.95, 0.95], plateauH: 0, recDays: [21, 35], lethal: 1.0, fever: 0,
                 needs: 'surgery', pain: { abdomen: 12, chest: 6 }, inpatientDays: 10, scarAt: 0, fitnessCost: 0.06 },
  woundInfection: { label: 'an infected wound', dx: 'a wound infection (cellulitis)', type: 'infection', riseH: 48, peak: [0.35, 0.55], plateauH: 24, recDays: [5, 9], lethal: 0.5, fever: 2.0,
                 needs: 'antibiotics', pain: { region: 16 }, inpatientDays: 4 },
};

// Medication table. Effects apply while active. otc: can be bought at a pharmacy / taken from his home stock.
export const MEDS = {
  painkiller:   { name: 'a painkiller (loxoprofen)', otc: true, hours: 6, maxPerDay: 3, painMul: 0.5, chronicMul: 0.65, feverDrop: 0.6, priceYen: 750, unitsPerPack: 12 },
  coldRemedy:   { name: 'cold medicine', otc: true, hours: 8, maxPerDay: 3, symptomMul: 0.7, feverDrop: 0.5, drowsy: true, priceYen: 1480, unitsPerPack: 12 },
  antipyretic:  { name: 'a fever reducer (acetaminophen)', otc: true, hours: 6, maxPerDay: 4, painMul: 0.7, feverDrop: 1.0, priceYen: 900, unitsPerPack: 10 },
  shippu:       { name: 'a cooling pain patch', otc: true, hours: 8, maxPerDay: 2, localMul: 0.7, priceYen: 800, unitsPerPack: 7 },
  rehydration:  { name: 'oral rehydration drink', otc: true, hours: 1, maxPerDay: 6, hydrate: 0.25, priceYen: 200, unitsPerPack: 1 },
  antiviral:    { name: 'oseltamivir (Tamiflu)', otc: false, course: { perDay: 2, days: 5 }, priceYen: 2600 },
  antibiotics:  { name: 'antibiotics', otc: false, course: { perDay: 3, days: 7 }, priceYen: 1500 },
  rxPainkiller: { name: 'prescription painkillers', otc: false, hours: 6, course: { perDay: 3, days: 7 }, painMul: 0.45, chronicMul: 0.6, feverDrop: 0.6, priceYen: 900 },
};

// What a meal is, when nothing more specific is reported (MHLW reference values: veg 350 g/day, salt < 7.5 g, protein 65 g).
export const MEALS = {
  ramen:   { kcal: 620, salt: 6.5, veg: 50, protein: 24 },
  izakaya: { kcal: 780, salt: 5.0, veg: 120, protein: 38, alcohol: 30 },
  bakery:  { kcal: 520, salt: 1.5, veg: 10, protein: 10 },
  fish:    { kcal: 600, salt: 4.0, veg: 90, protein: 35 },
  eat:     { kcal: 700, salt: 4.5, veg: 110, protein: 30 },
  yatai:   { kcal: 500, salt: 3.0, veg: 30, protein: 16 },
  kiosk:   { kcal: 300, salt: 1.5, veg: 0, protein: 6 },
  cafe:    { kcal: 30, salt: 0, veg: 0, protein: 1, caffeine: 90 },
  home:    { kcal: 560, salt: 4.0, veg: 120, protein: 24 },     // rice, miso soup, a side: used only when no home module reports meals
  hospital:{ kcal: 600, salt: 2.0, veg: 120, protein: 22 },
};

// Uwajima (Ehime) JMA normals 1991–2020: monthly mean °C and rain days (fallback when no climate module).
export const CLIMATE = {
  meanC: [6.3, 6.9, 9.9, 14.5, 18.9, 22.3, 26.3, 27.7, 24.6, 19.5, 14.1, 8.7],
  rangeC: [8, 8, 8.5, 9, 8.5, 7, 6.5, 7, 7, 8, 8.5, 8],
  humidity: [64, 64, 66, 69, 74, 82, 83, 80, 78, 72, 69, 65],
  latDeg: 33.2,
};

// Cold prevalence by month (Sep–May high), flu by Japanese season (peak ~week 5).
export const COLD_SEASON = [1.3, 1.3, 1.15, 0.95, 0.8, 0.5, 0.4, 0.4, 0.9, 1.1, 1.25, 1.35];
export const NORO_SEASON = [1.0, 0.9, 0.6, 0.35, 0.2, 0.15, 0.1, 0.1, 0.15, 0.3, 0.7, 1.0];

/** Gentle ageing: everything a function of effective age (CONFIG.agingScale). */
export function ageEffects(age, scale = CONFIG.agingScale) {
  const a = 58 + ((Number.isFinite(age) ? age : 58) - 58) * scale, x = Math.max(0, a - 50);
  return {
    effectiveAge: +a.toFixed(2),
    recoveryMul: +(1 / (1 + 0.012 * x)).toFixed(4),      // 61 → 0.88
    enduranceMul: +(1 - 0.006 * x).toFixed(4),           // 61 → 0.93
    wakeShiftH: +(-0.04 * x).toFixed(3),                 // earlier waking (circadian advance)
    sleepEfficiency: +(0.95 - 0.003 * x).toFixed(4),
    wakingsBase: +(0.8 + 0.08 * x).toFixed(3),           // 1–2 awakenings in the late 50s/60s
    fallRiskMul: +(1 + 0.03 * x).toFixed(4),
    backLoadMul: +(1 + 0.015 * x).toFixed(4),
    kneeRiskMul: +(1 + 0.05 * x).toFixed(4),
    immuneMul: +(1 + 0.01 * x).toFixed(4),
    heatTolC: +(-0.05 * x).toFixed(3),
    fitnessCeiling: +(1 - 0.008 * x).toFixed(4),
    complicationMul: +(1 + 0.04 * x).toFixed(4),
  };
}
