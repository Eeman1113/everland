// core/rng.mjs: seeded, deterministic, stateless randomness for the life subsystems.
//
// There is no Math.random anywhere in server/life. Every draw is a pure function of (life seed, key):
//   u('illness', 'cold', 'exposure', day, shiftIdx)  → the same number on every restart and every replay.
// Keys are joined with '|'. The hash is FNV-1a (32-bit) over the UTF-16 code units of `seed|key`, finished with the
// murmur3 fmix32 avalanche so that nearby keys ('…|41', '…|42') give unrelated numbers.

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const TWO32 = 4294967296;

/** FNV-1a 32-bit over a string, continuing from hash state `h` (default: the FNV offset basis). Unsigned. */
export function fnv1a(str, h = FNV_OFFSET) {
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/** murmur3 fmix32 finaliser: full avalanche of a 32-bit value. Unsigned. */
export function mix32(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Plain FNV-1a 32-bit of a string (unseeded, unmixed). Used e.g. by the calendar for hash('birthday|' + name). */
export function hashStr(str) { return fnv1a(String(str)); }

/** Unseeded uniform in [0,1) of a string (mixed). */
export function hash01(str) { return mix32(fnv1a(String(str))) / TWO32; }

function joinKey(key) {
  // Fast path for the common short keys; Array.join is fine but avoids an allocation for 1 key.
  if (key.length === 1) return String(key[0]);
  return key.join('|');
}

/**
 * createRng(seed) → a stateless keyed generator.
 *   u(...key)               uniform [0,1)
 *   draw(p, ...key)         u(...key) < p
 *   pick(arr, ...key)       one element (undefined for an empty array)
 *   normal(mu, sd, ...key)  Box–Muller from two decorrelated lanes of the same key
 *   int(lo, hi, ...key)     integer in [lo, hi] inclusive
 *   hash(...key)            raw uint32
 *   range(lo, hi, ...key)   uniform in [lo, hi)
 *   weighted(pairs, ...key) pairs = [[value, weight], …] or { value: weight }
 *   shuffle(arr, ...key)    new array, deterministic Fisher–Yates
 *   fork(name)              a child rng whose seed is `${seed}/${name}`
 */
export function createRng(seed = 'everland') {
  const seedStr = String(seed);
  const base = fnv1a(seedStr + '|');
  const hash = (...key) => mix32(fnv1a(joinKey(key), base));
  const u = (...key) => hash(...key) / TWO32;
  const draw = (p, ...key) => u(...key) < p;
  const pick = (arr, ...key) => (arr && arr.length ? arr[Math.floor(u(...key) * arr.length)] : undefined);
  const int = (lo, hi, ...key) => {
    lo = Math.ceil(lo); hi = Math.floor(hi);
    if (hi <= lo) return lo;
    return lo + Math.floor(u(...key) * (hi - lo + 1));
  };
  const range = (lo, hi, ...key) => lo + u(...key) * (hi - lo);
  const normal = (mu = 0, sd = 1, ...key) => {
    const h = hash(...key);
    const u1 = (h + 1) / (TWO32 + 1);                 // (0,1]
    const u2 = mix32(h ^ 0x9e3779b9) / TWO32;          // second lane
    return mu + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const weighted = (pairs, ...key) => {
    const list = Array.isArray(pairs) ? pairs : Object.entries(pairs);
    let total = 0;
    for (const [, w] of list) total += Math.max(0, w);
    if (total <= 0) return undefined;
    let x = u(...key) * total;
    for (const [v, w] of list) { x -= Math.max(0, w); if (x < 0) return v; }
    return list[list.length - 1][0];
  };
  const shuffle = (arr, ...key) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(u(...key, 'shuffle', i) * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  };
  const fork = (name) => createRng(`${seedStr}/${name}`);
  return { seed: seedStr, u, draw, pick, normal, int, hash, range, weighted, shuffle, fork };
}
