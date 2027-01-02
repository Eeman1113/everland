// psyche/config.mjs: every rate of the inner life, in game time (t = game hours; 1 game hour = 30 real s).
// Where a number comes from research it says so; the rest are tuning values chosen so the 120-day sim behaves (see
// server/life/test/psyche.test.mjs for the numbers they produce).

export const CONFIG = {
  schema: 2,

  // ------------------------------------------------------------------ affect (valence −1..1, arousal 0..1)
  affect: {
    // Emotional inertia (Kuppens et al.; Frontiers in Psychology 2015 review): negative affect is stickier than positive.
    // Relaxation time constants (game hours) toward the momentary target, split by the sign of the deviation.
    tauPosAwake: 4, tauNegAwake: 9,
    // Over a night of sleep positive deviation mostly washes out, negative carries into the morning
    // (e^(−8/16) ≈ 0.61 of a negative deviation survives an 8 h night; e^(−8/2.5) ≈ 0.04 of a positive one).
    tauPosSleep: 2.5, tauNegSleep: 16,
    tauArousal: 1.5,
    moodTau: 36,                  // slow mood layer: EMA of valence over ~1.5 game days
    impulseGainV: 0.5,            // appraisal → valence jump scale
    impulseGainA: 0.35,           // appraisal → arousal jump scale
    labelHoldH: 0.5,              // a discrete label holds at least this long unless a strong impulse arrives
    tagMemoryH: 8,                // a tagged impulse (proud, tender, ashamed …) colours the label for this long
    concernTau: 60,               // an unreflected negative consequence keeps pulling the target down (rumination)
    concernPull: 0.35,            // target_v −= pull × weight
    reflectedConcernKeep: 0.35,   // reflection (making sense of it) leaves this share of the pull
    sampleEveryH: 1,              // observer timeline resolution
    timelineHours: 24 * 14,       // hourly samples kept in state (older → daily summaries)
    dailyKeep: 400,               // daily summaries kept in state (older → psyche-archive.jsonl)
  },

  // Set point (Lucas 2003/2004; Diener, Lucas & Scollon 2006): people adapt, but incompletely, and big events can move
  // the set point for years. trait = base + E/N terms; burnout is an old negative shift that is still healing.
  setPoint: {
    base: 0.12, eWeight: 0.20, nWeight: -0.30,
    burnoutInitial: -0.14,        // at genesis (he arrived "after a year of recovery")
    burnoutLasting: 0.25,         // share that never heals (incomplete adaptation)
    burnoutTauDays: 900,          // still slowly healing over game months/years
    bigEventMin: 0.45,            // |g|·r·irreversibility at least this to shift the set point
    shiftScale: 0.14,
    lastingNeg: 0.3, tauNegDays: 365,   // e.g. bereavement, disability: partial adaptation over a year+
    lastingPos: 0.1, tauPosDays: 120,   // positive events adapt faster and more completely (marriage, Lucas 2003)
  },

  // Couplings into the momentary valence/arousal target.
  couplings: {
    weather: { sunny: 0.03, clear: 0.03, cloudy: 0, overcast: -0.005, rain: -0.02, heavyRain: -0.04, storm: -0.05, typhoon: -0.06, snow: 0.01, fog: -0.01 },
    rainLoverIndoorBonus: 0.035,  // his belief "Rain on the roof is my favorite lullaby" (seeded from beliefs text)
    typhoonArousal: 0.22,
    daylightPerHour: 0.01,        // (day length − 12 h) × this; seasonal light
    painV: -0.35, painA: 0.1,
    sleepDebtV: -0.02, sleepDebtA: -0.03, sleepDebtCap: 6,   // felt (habituated) debt, see habituation
    // the body's hunger is 1 − satiety and sits above 0.7 for much of an ordinary day between meals: only real
    // deprivation (an empty stomach) colours mood
    hungerFrom: 0.92, hungerV: -0.06, hungerA: 0.06,
    lowEnergyFrom: 0.15, lowEnergyV: -0.05,   // ordinary end-of-day tiredness is not a mood
    illnessV: -0.25,
    boredomV: -0.06, lonelinessV: -0.07, meaningV: -0.04,
  },

  // Adaptation to his own chronic baselines (seeded from the first body snapshot; then slow EMAs).
  habituation: {
    painAdapt: 0.8, painTauDays: 45,          // 80 % of a long-standing ache stops colouring mood; new pain on top is felt
    // his normal short work nights: in the body model ~6 h nights hold the running debt around 4–8 h (integrated runs),
    // so that is his baseline; the baseline starts at his usual level, not at whatever the first snapshot shows
    sleepTauDays: 10, sleepDebtSeed: 5, sleepDebtFloor: 4, sleepDebtCap: 8,
    hungerFeltFrom: 0.9, emptyOkH: 2, emptyFullH: 6,        // felt hunger climbs only after 2 h on an empty stomach
  },

  stress: { bodyRest: 0.25, tau: 10, negV: 0.5, highA: 0.4, aFrom: 0.45, pain: 0.3, sleepDebt: 0.2, concerns: 0.3, safety: 0.3 },

  // ------------------------------------------------------------------ drives (need 0..1: 1 = strongly wanting)
  drives: {
    // a reserved man (E ≈ 0.25) needs company slowly: ≈ 0.15–0.2 a day alone-ish, met by two ordinary chats;
    // surface company (customers, coworkers at the counter) slows the rise further
    socialRisePerH: 0.02,         // × (0.4 + 1.2·E)
    socialSurfaceMul: 0.4,
    socialChatBase: 0.15, socialPerLine: 0.03, socialMaxChat: 0.45,
    // boredom relaxes (awake) toward an equilibrium set by how repetitive life is:
    //   eq = clamp(0.15 + 1.1·(rep − 0.3)) × (0.7 + 0.6·O); rep 0.58 (his forensic plan overlap) → eq ≈ 0.48
    boredomTauDays: 5, boredomEqBase: 0.15, boredomEqSlope: 1.1, boredomEqFrom: 0.3,
    noveltyRelief: 0.25,          // × (1 − familiarity) per novel experience
    familiarityHalfDays: 45,      // exposure counts fade with this half-life
    repWindowDays: 7,             // repetition index = mean Jaccard of today's signature with the last 7 days
    competenceTauDays: 10, competenceRest: 0.4,
    meaningTauDays: 7, meaningRest: 0.35,
    autonomyTauDays: 6, autonomyRest: 0.55,
    sigCap: 40,                   // tokens per day signature
    famCap: 600,                  // familiarity entries kept
    // the daily novelty share (closeDay): the fraction of the day's distinct experience tokens (acts, places, people)
    // that were first-ever or unfamiliar. Real weeks run ~80–90 % routine, so the /lifelog target band is 10–20 %.
    novelBelow: 0.35, shareCap: 120, shareDays: 364,
  },

  // Option valuation weights (System 1 ranking before the LLM, or choosing without it).
  value: {
    w: { food: 0.9, rest: 0.7, social: 0.55, novelty: 0.6, comfort: 0.35, competence: 0.35, meaning: 0.35, safety: 0.5 },
    habitPull: 0.35, like: 0.18, dislike: -0.3, goalMatch: 0.2, commitment: 0.6,
    duty: 0.3,                    // × urgency (0 two weeks before the due date → 1 on it → up to 2 with reminders) × (0.5 + C)
    extraShift: 0.2,             // an extra shift: a wage and being needed (× conscientiousness), against tiredness
    costScale: 0.25,              // −cost / max(3000, wallet·1%) × this × frugality(C)
    outdoorRain: -0.25, outdoorTyphoon: -1.2,
    temperature: 0.07,            // softmax temperature for System-1 choice (the base of the exploration bias below)
    // exploration bias: T = base × (1 + boredom·b + max(0, valence)·v − fatigue·f − stress·s), clamped to [min, max]:
    // bored or in a good mood he strays from the obvious choice; tired or wound up he keeps to it
    temp: { boredom: 1.2, valence: 0.6, fatigue: 0.8, stress: 0.8, min: 0.04, max: 0.16 },
    thinkMargin: 0.05,            // top-2 closer than this with real stakes → worth an LLM decision
  },

  // ------------------------------------------------------------------ habits (Lally et al. 2010)
  // A(n) = 1 − e^(−k·n) on repetitions; time to 95 % of the plateau: median 66 days, range 18–254 (≈ ±2 σ lognormal).
  habits: {
    plateauMedianDays: 66, plateauSigma: 0.66, plateauMin: 18, plateauMax: 254,
    sameDayExtra: 0.25,           // a second performance the same day adds a little
    missCost: 0.3,                // a missed opportunity costs 0.3 repetitions (Lally: one miss did not matter)
    disuseAfterDays: 14, disuseRate: 0.015, // long disuse fades the habit slowly
    autoThreshold: 0.8,           // strong habits run without the LLM
    formedMarks: [0.5, 0.8, 0.95],
    breakEffort: 0.3,             // value cost of acting against a habit = A × this
    cap: 120,
    curvePoints: 30, curveEveryDays: 4, curveDeltaA: 0.08,
  },

  // ------------------------------------------------------------------ personality (Big Five, 0..1, population SD 0.15)
  personality: {
    sd: 0.15,
    // Rank-order stability ~0.74 at 50–70 (Roberts & DelVecchio 2000); mean-level change late in life is small:
    // C and A rise slowly, N falls slowly (Roberts, Walton & Viechtbauer 2006). Owner's cap: ≤ 0.01 SD per game year.
    capSDPerYear: 0.01,
    windowDays: 30, minMeanZ: 0.3, minSameSign: 0.65,
    perWindowSD: 0.0025,          // drift per qualifying window = this × SD × min(1, |mean z| / 0.5)
    baselineTauDays: 120,         // the "his own normal" baseline evidence is compared with
    warmupDays: 45,               // no drift before the baseline has this many days
    ageSDPerYear: { C: 0.003, A: 0.002, N: -0.003 },
  },

  prefs: {
    // no contact for ~6 game months → the like has faded enough to propose moving it (plan §8.3: the jazz example);
    // the fade itself starts at 4 months and is linear: strength 1 → 0.45 between fadeStartDays and likeFadeDays
    fadeStartDays: 120, likeFadeDays: 180, proposeBelow: 0.5,
    fadeStep: 0.1,                // a declined move is proposed again only after the like fades another step
    quirkFadeStartDays: 80,
    newLikeMinN: 10, newLikeMinDays: 20, newLikeMargin: 0.08,
    newDislikeMinN: 6, newDislikeMargin: -0.1,
    quirkFadeDays: 120,
    candCap: 80,
  },

  // ------------------------------------------------------------------ expectations, surprise, reflection (§8.2)
  expect: {
    graceH: 0.5, maxPending: 60, surpriseFloorP: 0.03,
  },
  reflection: {
    // salience = surprise^0.7 × (0.2 + 0.8 × noisyOr(novelty, irreversibility, emotion, relationship, goal conflict))
    w: { novelty: 0.5, irrev: 0.9, emotion: 0.7, relation: 0.6, goal: 0.7 },
    deepAt: 0.42, briefAt: 0.18,
    maxDeepPerDay: 3,             // plan §8.1: consequence reflection 0–4 a day
    expireDays: 3,
    queueCap: 40, keep: 80,       // resolved expectations / finished reflections kept in state (older → psyche-archive.jsonl)
  },

  // ------------------------------------------------------------------ theories (hidden rules, §11)
  theories: {
    // a pattern is noticed when the condition was seen ≥ minCell times, the effect is large (d ≥ minD), and the
    // evidence is strong: nC·d² ≥ minEvidence (a striking difference is noticed after a few times, a subtle one later)
    minN: 10, minCell: 3, minOther: 5, minD: 0.8, minT: 2.5, minEvidence: 12,
    minCellDow: 6, minDDow: 1.1, minEvidenceDow: 24,  // weekday/season hypotheses are many: stricter
    doubtAfterFails: 4, doubtWindow: 5, doubtConf: 0.3, abandonConf: 0.15, abandonTests: 8,
    hunchMaxConf: 0.35,
    idsKeep: 12, testsKeep: 30, cap: 60,
  },

  speech: {
    histCap: 240, ngramMin: 2, ngramMax: 4,
    phraseMinCount: 3, phraseMinShare: 0.12, wordMinShare: 0.3,
    openerWords: 3, openerBanAt: 3, openerBanDays: 14,
    yoBase: 0.35,
  },

  // what he believes → what he does (beliefs.mjs; the rates live in BCONFIG there)
  beliefs: {
    restMinStrain: 0.4,           // felt pain (or fatigue) before a firmly held "rest" belief can send him home
    restP: 0.7,                   // × W_body × (strain − 0.35) / 0.4, drawn once per 2 game hours
    vetoAt: -0.08,                // a plan block whose belief part is below this may be reconsidered
    shiftTemp: 0.12,             // softmax temperature between yes and no to an extra shift
    dutyNearMin: 4,               // a slip payable within this many minutes' walk: picked up on the way
    dutyFarMin: 180,              // beyond this many minutes away a duty's pull per moment scales down (×180/min, ≥ 0.15)
  },

  eventIdsKeep: 600,
};
