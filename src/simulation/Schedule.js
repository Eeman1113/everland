// Decision making: given an agent's needs, personality, occupation and the hour, choose the next goal.
// A goal is { kind, poi, spot?, duration (game hours), indoors? }.
const inRange = (h, a, b) => (a <= b ? h >= a && h < b : h >= a || h < b);

export const ACTIVITY = {
  work: { anim: 'interact-right', visible: true },
  break: { anim: 'idle', visible: true },
  sleep: { indoors: true },
  home: { indoors: true },
  eat: { indoors: true, need: 'hunger' },
  cafe: { indoors: true, need: 'social' },
  shop: { indoors: true, need: 'fun' },
  yatai: { anim: 'holding-right', visible: true, need: 'hunger' },
  bench: { anim: 'sit', visible: true, need: 'energy' },
  square: { anim: 'idle', visible: true, need: 'social' },
  park: { anim: 'idle', visible: true, need: 'fun' },
  shrine: { anim: 'emote-yes', visible: true, need: 'fun' },
  garden: { anim: 'idle', visible: true, need: 'fun' },
  river: { anim: 'idle', visible: true, need: 'fun' },
  stroll: { anim: 'idle', visible: true, need: 'fun' },
  centre: { indoors: true },
  station: { anim: 'interact-left', visible: true },
  think: { anim: 'idle', visible: true }, // the resident pausing a beat while their mind decides (src/mind/Body.js)
  platform: { anim: 'idle', visible: true },
  // the beach (BeachLife.js picks the spot & poses the body)
  sunbathe: { anim: 'idle', visible: true, need: 'fun' },
  beachchair: { anim: 'sit', visible: true, need: 'energy' },
  swim: { anim: 'idle', visible: true, need: 'fun' },
  beachball: { anim: 'idle', visible: true, need: 'fun' },
  sandcastle: { anim: 'pick-up', visible: true, need: 'fun' },
  beachwalk: { anim: 'walk', visible: true, need: 'fun' },
  kiosk: { anim: 'holding-right', visible: true, need: 'hunger' },
};

/** Kinds that happen in the open air (rain thins these out). */
export const OUTDOOR = new Set(['yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river', 'stroll', 'sunbathe', 'beachchair', 'swim', 'beachball', 'sandcastle', 'beachwalk', 'kiosk']);

// Weekends: offices, studios and the school close (Sunday everyone, Saturday about half of them).
const WEEKEND_OFF = new Set(['factory', 'centre', 'commute']);
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** How tempting the beach is right now: daytime only, never in the rain, far busier on Saturday and above all Sunday. */
export function beachAppeal(hour, dow, weather) {
  if (weather === 'rain') return 0;
  const day = dow === 0 ? 4.2 : dow === 6 ? 2.4 : 1;
  return day * sm(7.8, 10.2, hour) * (1 - sm(16.8, 18.8, hour)) * (weather === 'cloudy' ? 0.45 : 1);
}

export function decide(a, hour, world, rnd, env = {}) {
  const P = world.pois;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  // nearby options win (people rarely cross town for a coffee): the closest of the list, with a little whimsy
  const near = (arr) => { let best = null, bd = 1e9; for (const p of arr) { const d = Math.hypot(p.pos.x - a.pos.x, p.pos.z - a.pos.z) * (0.75 + rnd() * 0.5); if (d < bd) { bd = d; best = p; } } return best; };
  const dist = (p) => Math.hypot(p.pos.x - a.pos.x, p.pos.z - a.pos.z);
  const occ = a.occupation, rain = !!env.rain, dow = env.dow ?? 1;
  const dayOff = WEEKEND_OFF.has(occ.work) && (dow === 0 || (dow === 6 && a.id % 2 === 0));
  // 1. sleep
  if (inRange(hour, a.sleepAt, a.wakeAt)) return { kind: 'sleep', poi: a.home, duration: 0.5 };
  // 2. work
  if (occ.shift && a.workPoi && !dayOff && inRange(hour, occ.shift[0] - 0.4, occ.shift[1]) && !a.doneWork) {
    if (occ.work === 'commute') return { kind: 'commute', poi: { pos: world.stationGate } };
    const wp = a.workPoi;
    // lunch break (the front-of-shop keeper minds the counter; everyone else heads out)
    const lunchAt = a.lunchAt ?? 12;
    const canLunch = !a.frontKeeper && occ.work !== 'food' && a.lunchDone !== a.day;
    if (canLunch && hour >= lunchAt && hour < lunchAt + 1) {
      a.lunchDone = a.day;
      if (a.needs.hunger > 0.25 || rnd() < 0.6) {
        const opts = (rain ? P.food : [...P.yatai, ...P.food]).filter((p) => dist(p) < 90);
        if (opts.length) { const p = near(opts); return { kind: P.food.includes(p) ? 'eat' : 'yatai', poi: p, duration: 0.55 + rnd() * 0.25 }; }
        // nothing within reach: a bento outside the office
        if (!rain && wp.spots) return { kind: 'break', poi: wp, spot: a.workSpot, duration: 0.45, anim: 'holding-right', lunch: true };
      }
    }
    let end = occ.shift[1];
    if (canLunch && hour < lunchAt) end = Math.min(end, lunchAt);
    const left = Math.max(0.2, (end < hour ? end + 24 : end) - hour);
    // office-style buildings: mostly at the desk inside, now and then out front (a call, a stretch, a chat)
    if (wp.project || wp.archive) {
      const r = rnd();
      if (wp.archive) {
        if (r < 0.82 || rain) return { kind: 'work', poi: wp, indoors: true, duration: Math.min(left, 0.8 + rnd() * 0.8) };
        return { kind: 'break', poi: wp, spot: a.workSpot, duration: Math.min(left, 0.25 + rnd() * 0.15) };
      }
      if (r < (rain ? 0.85 : 0.6)) return { kind: 'work', poi: wp, indoors: true, duration: Math.min(left, 0.6 + rnd() * 0.8) };
      if (r < 0.88) return { kind: 'work', poi: wp, spot: a.workSpot, duration: Math.min(left, 0.3 + rnd() * 0.4) };
      return { kind: 'break', poi: wp, spot: a.workSpot, duration: Math.min(left, 0.2 + rnd() * 0.15) };
    }
    return { kind: 'work', poi: wp, spot: a.workSpot, duration: left };
  }
  // 3. late evening → home (earlier when it pours)
  const homeBy = a.homeBy - (rain ? 1.2 : 0);
  if (hour > homeBy || hour < 4) return { kind: 'sleep', poi: a.home, duration: 0.5 };
  // 4. leisure from needs + personality
  const n = a.needs, pers = a.personality;
  // a day at the beach: once there, people stay a good while (BeachLife picks the towel, the swim, the ball game…)
  const appeal = P.beach?.length && env.now !== undefined ? beachAppeal(hour, dow, env.weather || (rain ? 'rain' : 'clear')) : 0;
  if (appeal > 0.05 && a.beachUntil > env.now && n.energy > 0.12) return { kind: 'beach', poi: a.beachPoi || near(P.beach), duration: 0.6 };
  const shopsOpen = hour >= 9.5 && hour < 20.5;
  const opts = [];
  if (n.hunger > 0.55) opts.push([n.hunger * 2, hour > 17.5 || rain ? 'eat' : rnd() < 0.5 ? 'yatai' : 'eat']);
  if (n.energy < 0.3) opts.push([(1 - n.energy) * 1.6, rain ? 'home' : 'bench']);
  if (n.social > 0.5) opts.push([n.social * pers.social, rain || rnd() < 0.5 ? 'cafe' : 'square']);
  if (n.fun > 0.4) for (const pref of pers.prefers) opts.push([n.fun * 0.9 + rnd() * 0.3, prefToKind(pref)]);
  opts.push([0.25, 'river'], [0.2, 'park'], [0.15, 'bench'], [0.2, 'home'], [occ.id === 'visitor' ? 0.9 : 0.45, 'stroll']);
  if (hour < 9 && occ.id === 'retiree') opts.push([0.6, 'park'], [0.4, 'shrine'], [0.4, 'garden']); // early-morning walkers
  if (hour > 18) opts.push([0.35, 'eat'], [0.3, 'home']);                                         // evening: izakaya or home
  if (appeal > 0) opts.push([appeal * (0.45 + (occ.id === 'visitor' ? 0.35 : 0) + (pers.id === 'active' ? 0.25 : 0) + (occ.id === 'student' ? 0.2 : 0)), 'beach']);
  if (rain) { for (const o of opts) if (OUTDOOR.has(o[1])) o[0] *= 0.3; opts.push([0.55, 'home'], [0.5, 'shop'], [0.5, 'cafe']); }
  let total = opts.reduce((s, o) => s + o[0], 0), r = rnd() * total, kind = 'square';
  for (const [w, k] of opts) { r -= w; if (r <= 0) { kind = k; break; } }
  if ((kind === 'shop' || kind === 'eat' || kind === 'cafe') && !shopsOpen) kind = hour > 17 && P.food.length ? 'eat' : rain ? 'home' : 'square';
  if (kind === 'home') return { kind: 'home', poi: a.home, duration: 0.6 + rnd() * 0.8 };
  if (kind === 'beach') { // the long south beach (ferry jetty, tram terminus) draws people from further away
    let bd = 1e9; for (const p of P.beach) { const d = dist(p) * (p.zone === 'south' ? 0.85 : 1) * (0.8 + rnd() * 0.4); if (d < bd) { bd = d; a.beachPoi = p; } }
    a.beachUntil = env.now + (1.6 + rnd() * 2.4) * (dow === 0 ? 1.35 : 1); return { kind: 'beach', poi: a.beachPoi, duration: 0.6 };
  }
  // far from the town centre's squares and parks? enjoy one's own streets instead
  const centralKinds = { square: P.square, park: P.park, bench: P.bench, river: P.river, garden: P.garden, shrine: P.shrine, yatai: P.yatai };
  if (centralKinds[kind]?.length && dist(near(centralKinds[kind])) > 95 && rnd() < 0.8) kind = 'stroll';
  if (kind === 'stroll') { // wander the neighbourhood: stop and admire a building on one's own streets
    const R2 = 70 * 70, local = [];
    for (const p of P.factory) if (p.project && (p.pos.x - a.pos.x) ** 2 + (p.pos.z - a.pos.z) ** 2 < R2) local.push(p);
    if (local.length) { const p = pick(local); return { kind: 'stroll', poi: p, spot: p.spots?.[Math.floor(rnd() * (p.spots?.length || 1))], duration: 0.25 + rnd() * 0.35 }; }
    kind = 'park';
  }
  let poiFor = {
    eat: P.food, cafe: P.cafe, shop: P.shop, yatai: P.yatai, bench: P.bench, square: P.square, park: P.park,
    shrine: P.shrine, garden: P.garden, river: P.river,
  }[kind];
  if (!poiFor?.length && kind === 'cafe' && P.food.length) { kind = 'eat'; poiFor = P.food; } // no café in town: grab a bite instead
  if (!poiFor?.length) return rain ? { kind: 'home', poi: a.home, duration: 0.8 } : { kind: 'square', poi: pick(P.square), duration: 0.5 };
  // prefer nearby options (people rarely cross town for a coffee)
  const best = near(poiFor);
  if (dist(best) > 110 && kind !== 'eat' && rnd() < 0.7) return { kind: 'home', poi: a.home, duration: 0.5 + rnd() * 0.5 };
  const dur = { eat: 0.8, cafe: 0.9, shop: 0.4, yatai: 0.4, bench: 0.7, square: 0.6, park: 0.8, shrine: 0.35, garden: 0.7, river: 0.7 }[kind];
  return { kind, poi: best, duration: dur * (0.7 + rnd() * 0.6) };
}

function prefToKind(p) {
  return { square: 'square', izakaya: 'eat', cafe: 'cafe', shrine: 'shrine', garden: 'garden', park: 'park', food: 'eat', yatai: 'yatai', river: 'river', hill: 'shrine', shop: 'shop', market: 'shop' }[p] || 'square';
}

export const ACTIVITY_LABEL = {
  sleep: 'At home', home: 'At home', work: 'Working', break: 'On a break', commute: 'Commuting', eat: 'Eating out', cafe: 'At a café', shop: 'Shopping', yatai: 'Grabbing street food',
  bench: 'Resting on a bench', think: 'Lost in thought', square: 'Hanging out in the square', park: 'Strolling in the park', shrine: 'Visiting the shrine',
  garden: 'Admiring the koi', stroll: 'Strolling around the neighbourhood', river: 'By the river', platform: 'Waiting for the train', tram: 'Waiting for the tram', riding: 'On the tram',
  away: 'Out of town (commuting)', sunbathe: 'Sunbathing on the beach', beachchair: 'Relaxing under a beach umbrella', swim: 'Swimming in the sea',
  beachball: 'Playing beach ball', sandcastle: 'Building a sand castle', beachwalk: 'Walking along the waterline', kiosk: 'Buying an ice cream at the beach kiosk', beach: 'Off to the beach', chat: 'Chatting', walking: 'Walking', boarding: 'Boarding',
};
