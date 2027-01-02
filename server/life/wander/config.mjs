// wander/config.mjs: every rate of mind-wandering and the curiosity map, in game time (t = game hours).
// Research anchors: people mind-wander in ~30–47 % of waking moments, most in idle, low-demand states (Killingsworth &
// Gilbert 2010; Smallwood & Schooler 2015), and a small share of those thoughts become intentions for the future
// ("prospective mind-wandering", Baird, Smallwood & Schooler 2011). We keep only the ones that name a real, reachable
// option: 1–3 a day, a few acted on. Weeks run ~80–90 % routine; the rest is what the ideas and the map add.

export const CONFIG = {
  schema: 1,
  evalEveryH: 0.25,                 // an idle moment is looked at every quarter game hour (seeded draw per slot)
  catchUpSlots: 3,                  // quarter hours a coarse tick may catch up on (same moment, one draw each)

  idea: {
    // P(a thought turns into an idea this slot) = baseP × (0.4 + boredom·b + social·l + idle) × (1 − fatigue·f) × (1 − stress·s)
    baseP: 0.3, boredom: 1.0, lonely: 0.6, fatigue: 0.7, stress: 0.6,
    idle: { tram: 0.25, wait: 0.25, bench: 0.3, park: 0.3, river: 0.35, garden: 0.3, shrine: 0.3, square: 0.2, beach: 0.3, cafe: 0.2, eat: 0.05, yatai: 0.1, home: 0.1, rest: 0.15, awake: 0.35, walk: 0.15, scooter: 0.05 },
    maxPerDay: 3, minGapH: 2,         // caps: at most 3 a day, at least 2 game hours apart
    threshold: 0.09,                  // cue overlap × drive fit × unfamiliarity must reach this for an idea to form
    fitBase: 0.2,                     // drive fit = fitBase + the option's value to him now (psyche valueOf)
    repeatDays: 6,                    // an option thought of in the last 6 days is not a new idea
    revisitBelow: 0.45,               // "I haven't been there in a long while" only when the place's familiarity has faded below this
    lifeH: [24, 48],                  // an idea stays live 1–2 game days, then fades (archived, never deleted)
    k: 6,                             // memories retrieved per wander (read-only: reinforce false)
    boost: 0.35,                      // the live idea's option gains this much of the need it answers (o.needs)
    liveMax: 4, keep: 40,             // live ideas at once · ideas kept in state (older → wander-ideas.jsonl)
    lyingAwakeH: 0.4,                 // the first minutes in bed count as lying awake
    homeEvening: 17, homeDayOff: 9, homeUntil: 23,   // at home (or resting there): evenings, and a day off from 09:00
  },

  explore: {
    perHour: 3,                       // explore options offered per game hour (seeded pick among the reachable unknowns)
    shortlist: 8,                     // candidates whose real trip time is asked of the travel planner each hour
    maxTripMin: 80,                   // a one-way trip longer than this is too far for a look around (his trips are long: the
                                      // scooter takes ~50 min to work)
    marginH: 0.75,                    // he must be back with this much to spare before the shift or a commitment
    bedH: 22.5,                       // …and before bed
    boost: 0.2,                       // o.needs.novelty of an explore option (× boredom inside valuation)
    minutes: { visit: 40, eat: 50, cafe: 40, shop: 20, gym: 60, library: 45, river: 40, garden: 40, park: 40, square: 30, bench: 25, shrine: 35 },
    cost: { eat: 900, cafe: 450, gym: 400 },
    hours: { eat: [10.5, 22.5], cafe: [7, 20], shop: [9.5, 20.5], gym: [7, 21], library: [9, 20], visit: [8, 20], river: [6, 20], garden: [7, 18], park: [6, 20], square: [8, 22], bench: [7, 21], shrine: [6, 18] },
    spotKinds: ['river', 'garden', 'park', 'square', 'bench', 'shrine'],
    stopNearM: 45,                    // a tram stop is explored through the nearest building this close to it
  },

  map: { maxKB: 200 },
  weeks: 52,
};
