// economy/prices.mjs: the price index (CPI by category, monthly, seeded) and shelf / menu prices.
//
// Index: for every category the month-on-month log change is ln(1 + annual)/12 + normal(0, sd) keyed
// ('economy', 'cpi', category, ym). Month ym = year*12 + (month-1). The base month (= the month the economy went live)
// has index 1.0, so every price that exists today (the body's eatery/café prices, the home catalogue's fallback prices)
// is exactly today's price: nothing jumps at the switch-over. Months before the base are not modelled (index 1).
//
// Menus (eateries, cafés, the florist, yatai) are sticky posted prices that change only by a notice → change pair.
// Shelf goods (the home catalogue, petrol, kerosene) move continuously with the index × season × place level.

/** The abstract body's price formula (server/abstract-body.mjs PRICE + priceOf), so seeded menus equal today's costs. */
const BODY_PRICE = { eat: [600, 1400], cafe: [450, 650], shop: [500, 3000], yatai: [350, 600], kiosk: [300, 300] };
const bodyHash = (t) => { let h = 2166136261; for (const c of String(t)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
export function bodyPriceOf(kind, name) {
  const p = BODY_PRICE[kind]; if (!p) return 0;
  if (kind === 'yatai') return 450;                      // options() uses a flat ¥450 for yatai
  const k = (bodyHash(name || kind) % 1000) / 1000;
  return Math.round((p[0] + (p[1] - p[0]) * k) / 10) * 10;
}
export const MENU_KINDS = new Set(['eat', 'cafe', 'shop', 'yatai', 'kiosk']);
export const MENU_CAT = { eat: 'food', cafe: 'food', yatai: 'food', kiosk: 'food', shop: 'general' };

/** Small catalogue of what the economy itself prices (the home module owns groceries and passes its own base). */
export const GOODS = {
  petrol_l: { name: 'regular petrol (1 L)', base: 163, cat: 'energy', round: 1 },   // after the provisional tax ended 2025-12-31 (est)
  kerosene_18l: { name: 'kerosene (18 L can)', base: 2250, cat: 'energy', round: 10 }, // est winter level
  stamp_postcard: { name: 'postcard stamp', base: 85, cat: 'fixed', round: 1 },
  stamp_letter: { name: 'letter stamp', base: 110, cat: 'fixed', round: 1 },
  gym_visit: { name: 'gym visit', base: 400, cat: 'fixed', round: 10 },
};

const TAG_CAT = { grain: 'food', noodle: 'food', bread: 'food', seasoning: 'food', egg: 'food', protein: 'food', dairy: 'food',
  fish: 'food', meat: 'food', soy: 'food', frozen: 'food', pickle: 'food', seaweed: 'food', veg: 'food', root: 'food', leaf: 'food',
  aromatic: 'food', salad: 'food', mushroom: 'food', fruit: 'food', drink: 'food', snack: 'food', alcohol: 'food', fuel: 'energy' };
const SEASON_TAG = ['leaf', 'root', 'salad', 'fruit', 'fish'];

export const ymOf = (year, month) => year * 12 + (month - 1);
export const ymStr = (ym) => `${Math.floor(ym / 12)}-${String((ym % 12) + 1).padStart(2, '0')}`;
export const ymParse = (s) => { const [y, m] = String(s).split('-').map(Number); return ymOf(y, m); };

export function createIndex(cfg, rng, baseYm) {
  const memo = new Map();                                 // `${cat}|${ym}` → index
  const step = (cat, ym) => {
    const c = cfg.cpi[cat]; if (!c) return 0;
    return Math.log(1 + c.annual) / 12 + rng.normal(0, c.sd, 'economy', 'cpi', cat, ym);
  };
  function index(cat, ym) {
    if (cat === 'fixed' || !cfg.cpi[cat] || ym <= baseYm) return 1;
    const key = `${cat}|${ym}`;
    let v = memo.get(key);
    if (v !== undefined) return v;
    // walk forward from the nearest memoised month (cheap: one step per month)
    let m = ym - 1, prev;
    while (m > baseYm && (prev = memo.get(`${cat}|${m}`)) === undefined) m--;
    let acc = m > baseYm ? prev : 1;
    for (let k = m + 1; k <= ym; k++) { acc *= Math.exp(step(cat, k)); if (memo.size < 20000) memo.set(`${cat}|${k}`, acc); }
    return acc;
  }
  return { index, baseYm };
}

/** Category of a catalogue item from its tags (home catalogue) or an explicit `cat`. */
export function catOf(item) {
  if (item?.cat) return item.cat;
  for (const t of item?.tags || []) if (TAG_CAT[t]) return TAG_CAT[t];
  return 'general';
}
export function seasonalMul(cfg, item, month) {
  for (const t of item?.tags || []) if (SEASON_TAG.includes(t)) return cfg.seasonal[t][month - 1];
  return 1;
}
/** Shelf rounding: supermarket prices end in 8 (¥198), others round to ¥10; per-litre fuel to ¥1. */
export function shelfRound(v, placeKind, round) {
  if (round === 1) return Math.max(1, Math.round(v));
  if (placeKind === 'supermarket' && v < 2000) return Math.max(8, Math.ceil(v / 10) * 10 - 2);
  return Math.max(10, Math.round(v / 10) * 10);
}
