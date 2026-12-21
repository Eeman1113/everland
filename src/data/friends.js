// =====================================================================================================
// friends.js — the maker and his friends, living in everland as townspeople.
// Each one has a custom character (public/assets/models/characters/friends/<slug>.glb, built from a photo by
// scripts/friends/build.mjs on the shared Kenney rig, so every animation works), a flat by Minami tram stop (line 3),
// a desk job at one of the project studios, and one fixed habit: they ride the tram to the shrine plaza every morning
// and meet at dawn to exercise together, then go about their day like everyone else.
// =====================================================================================================

// age: shown on the citizen card ("job · age") and used for adult routines (confirmed by Eeman).
export const FRIENDS = [
  { slug: 'eeman-majumder', name: 'Eeman Majumder', job: 'Lead AI/ML Engineer', age: 24, size: 1.0 },
  { slug: 'aditya-vijayraj', name: 'Aditya Vijayraj', job: 'Architect', age: 24, size: 1.0, architect: true },
  { slug: 'anshika-bharadwaj', name: 'Anshika Bharadwaj', job: 'Software Engineer', age: 23, size: 0.97 },
  { slug: 'divija-joshi', name: 'Divija Joshi', job: 'Software Engineer', age: 23, size: 0.97 },
  { slug: 'nitin-singh', name: 'Nitin Singh', job: 'Product Manager', age: 24, size: 1.05 },
  { slug: 'rishit-chug', name: 'Rishit Chug', job: 'Founding Engineer', age: 23, size: 1.0 },
  { slug: 'sakshi-sawarkar', name: 'Sakshi Sawarkar', job: 'Project Manager', age: 24, size: 0.97 },
  { slug: 'sourav-dutta', name: 'Sourav Dutta', job: 'Software Engineer', age: 24, size: 1.02 },
];

/** Character model keys (loaded from models/characters/<key>.glb). Never in the random citizens' pool. */
export const FRIEND_MODELS = FRIENDS.map((f) => `friends/${f.slug}`);

/** The morning exercise on the shrine plaza (game hours): they set off at dawn and work out until EXERCISE_END. */
export const EXERCISE_START = 4.1, EXERCISE_END = 6.75;
/** They share flats (two to a home) by Minami stop on tram line 3, ride the tram north to Kawabe and walk up the shrine
 *  hill — so they set off this many game hours before the exercise starts (the clock runs fast: 80 m on foot is ~2 hours). */
export const COMMUTE_LEAD = 3.7;
export const HOME_NEAR = { x: 0, z: 206.5 }; // Minami tram stop (line 3)
/** The routine, in sync: jumping, squats, a stretch, again. */
export const EXERCISE_ANIMS = ['jump', 'crouch', 'interact-right', 'jump', 'crouch', 'emote-yes'];

/** Now and then (rarely, each pair on its own days) two of them take an evening stroll together. [leader, partner] */
export const WALK_PAIRS = [['sakshi-sawarkar', 'rishit-chug'], ['divija-joshi', 'eeman-majumder']];
export const WALK_CHANCE = 7;                                  // 1 in N days
export const WALK_HOURS = { weekday: [17.8, 20.4], weekend: [16.0, 18.4] };
