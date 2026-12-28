// Cue tags: the features of a moment that can later bring a memory back (Berntsen: place, people, weather, food,
// music, season, objects, time of day). Extracted deterministically from text and from the scene.
import { norm } from './text.mjs';

const VOCAB = {
  weather: { rain: /\b(rain\w*|drizzl\w*|downpour|umbrella\w*|wet streets?)\b/, sun: /\b(sun|sunny|sunshine|sunlight|clear sk\w+)\b/, cloud: /\b(cloud\w*|overcast|grey sky|gray sky)\b/,
    storm: /\b(storm\w*|typhoon\w*|thunder\w*)\b/, snow: /\b(snow\w*)\b/, wind: /\b(wind\w*|breez\w*|gust\w*)\b/, cold: /\b(cold snap|chill\w*|freezing|frost\w*)\b/, heat: /\b(heat|humid\w*|sweltering|muggy)\b/ },
  food: { ramen: /\b(ramen|noodles?)\b/, broth: /\bbroth\b/, takoyaki: /\btakoyaki\b/, yakisoba: /\byakisoba\b/, coffee: /\b(coffee|latte|espresso)\b/, tea: /\btea\b/,
    fish: /\b(fish|mackerel|saba|sashimi|tuna)\b/, miso: /\bmiso\b/, yuzu: /\byuzu\b/, bread: /\b(bread|pan|bun|melon ?pan)\b/, onigiri: /\bonigiri\b/, sake: /\b(sake|beer|highball|whisk(e)?y)\b/,
    curry: /\bcurry\b/, gyoza: /\bgyoza\b/, tempura: /\btempura\b/, rice: /\b(rice|bento)\b/, pizza: /\bpizza\b/, sweets: /\b(cake|mochi|dango|sweets?|ice cream)\b/ },
  music: { jazz: /\bjazz\w*\b/, vinyl: /\b(vinyl\w*|records?|record player|turntable)\b/, song: /\b(song\w*|sing\w*|melod\w*|tune)\b/, radio: /\bradio\b/, music: /\bmusic\b/ },
  object: { scooter: /\b(scooter|bike|moped)\b/, book: /\b(book\w*|novel|page\w*|chapter\w*)\b/, murakami: /\bmurakami\b/, 'norwegian wood': /\bnorwegian wood\b/,
    napkin: /\bnapkin\w*\b/, receipt: /\breceipt\w*\b/, cigarette: /\b(cigarette\w*|hand-?rolled|tobacco|smok\w*)\b/, plant: /\b(plant\w*|jade|flower\w*|bouquet)\b/,
    letter: /\b(letter\w*|postcard\w*)\b/, phone: /\b(phone\w*|call\w*|text\w*)\b/, photo: /\b(photo\w*|picture\w*)\b/, sunset: /\b(sunset\w*|golden sky|dusk)\b/,
    tram: /\btrams?\b/, savings: /\b(savings|fund|yen|budget|money)\b/, kanji: /\bkanji\b/, sea: /\b(sea|waves?|tide\w*|ocean)\b/, cat: /\bcats?\b/, towel: /\btowel\w*\b/ },
};
const SEASON_WORDS = { spring: /\b(cherry blossom\w*|sakura season|hanami|spring)\b/, summer: /\b(cicada\w*|summer|fireworks|matsuri)\b/, autumn: /\b(autumn|fall leaves|maple\w*|momiji)\b/, winter: /\b(winter|new year\w*|kotatsu)\b/ };
const GENERIC_PLACES = { river: /\b(river|riverbank|kawa)\b/, beach: /\bbeach\w*\b/, shrine: /\bshrine\b/, park: /\b(park|sakura linear)\b/, square: /\b(square|plaza)\b/,
  home: /\b(home|my house|my room|my roof|kitchen|bed)\b/, station: /\b(station|ekimae)\b/, shotengai: /\bshotengai\b/, nagoya: /\bnagoya\b/, garden: /\b(garden|koi)\b/, yatai: /\b(yatai|street-?food stall|street food)\b/ };

/**
 * A cue extractor bound to a world: `places` = [{name, aliases?}] (town eateries/shops + extras), `people` = [{name}]
 * (registry). Place and person cues are canonical names in lower case.
 */
export function cueExtractor({ places = [], people = [] } = {}) {
  const placeRx = places.filter((p) => p?.name).map((p) => [norm(p.name), new RegExp(`\\b${esc(norm(p.name))}\\b`)]);
  const full = new Map(), given = new Map();
  for (const p of people) {
    if (!p?.name) continue;
    const n = norm(p.name); full.set(n, n);
    const g = n.split(/\s+/)[0];
    if (g && g.length > 2) given.set(g, given.has(g) && given.get(g) !== n ? null : n); // ambiguous given names → null
  }
  const personRx = [...full.keys()].map((n) => [n, new RegExp(`\\b${esc(n)}\\b`)]);
  return function extract(text, { people: present = [], place = null } = {}) {
    const t = norm(text), out = new Set();
    for (const [cat, map] of Object.entries(VOCAB)) for (const [k, rx] of Object.entries(map)) if (rx.test(t)) out.add(`${cat}:${k}`);
    for (const [k, rx] of Object.entries(SEASON_WORDS)) if (rx.test(t)) out.add(`season:${k}`);
    for (const [k, rx] of Object.entries(GENERIC_PLACES)) if (rx.test(t)) out.add(`place:${k}`);
    for (const [n, rx] of placeRx) if (rx.test(t)) out.add(`place:${n}`);
    for (const [n, rx] of personRx) if (rx.test(t)) out.add(`person:${n}`);
    for (const w of t.match(/\b[a-z]{3,}\b/g) || []) { const n = given.get(w); if (n) out.add(`person:${n}`); }
    for (const p of present) if (p) out.add(`person:${norm(p)}`);
    if (place) out.add(`place:${norm(place)}`);
    return [...out];
  };
}

/** Food cues a place implies (eating at a ramen shop smells of broth). Only from the place's own name and kind. */
export function placeImplies(name = '', kind = '') {
  const n = norm(name), out = [];
  if (/ramen/.test(n)) out.push('food:ramen', 'food:broth');
  if (/kissa|cafe|coffee|komorebi/.test(n) || kind === 'cafe') out.push('food:coffee');
  if (/pan-?ya|bakery|mugi/.test(n)) out.push('food:bread');
  if (/sakana|fish/.test(n)) out.push('food:fish');
  if (/izakaya/.test(n)) out.push('food:sake');
  if (kind === 'yatai' || /yatai|street/.test(n)) out.push('place:yatai');
  return out;
}

/** Category weights for cue matching (a voice or a song is a stronger cue than the weather). */
export const CUE_WEIGHT = { person: 1.0, music: 1.0, object: 0.8, place: 0.7, food: 0.6, anniversary: 1.2, weather: 0.35, season: 0.3, tod: 0.15, first: 0.4 };
export const cueCat = (c) => c.slice(0, c.indexOf(':'));

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
