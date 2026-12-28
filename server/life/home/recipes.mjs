// home/recipes.mjs: what he can cook in a one-room flat with a two-burner gas stove, a pot and a pan.
//
// Each ingredient line: { any: [sku, …], qty, opt? } – the first sku in `any` he has (oldest first) is used; `opt`
// lines are used when there, skipped otherwise. qty is in the sku's unit (see catalogue.mjs).
// minutes: time at average skill (the cooking code scales it by skill). dishes: pots, pans, bowls to wash afterwards.
// servings: portions it makes; the extra ones go into the fridge as leftovers (curry, nabe).
// months: when it is something one makes (nabe is a cold-weather dish), or tempMax (°C) for the same idea.
// meal: which meals it suits ('breakfast' | 'lunch' | 'dinner' | 'snack').
// The rice amount is uncooked: 1 gō = 150 g ≈ one 330 g bowl of cooked rice.

const R = (o) => Object.freeze(o);

export const RECIPES = Object.freeze({
  teishoku: R({
    name: 'grilled fish, rice and miso soup', jp: '焼き魚定食', minutes: 35, dishes: 5, servings: 1, meal: ['dinner', 'lunch'],
    ing: [
      { any: ['rice'], qty: 150 }, { any: ['fish'], qty: 1 }, { any: ['miso'], qty: 18 },
      { any: ['tofu'], qty: 0.25, opt: true }, { any: ['negi'], qty: 0.1, opt: true }, { any: ['daikon'], qty: 0.5, opt: true },
      { any: ['tsukemono'], qty: 1, opt: true },
    ],
  }),
  asagohan: R({
    name: 'rice, miso soup and pickles', jp: 'ご飯と味噌汁', minutes: 20, dishes: 3, servings: 1, meal: ['breakfast', 'dinner'],
    ing: [
      { any: ['rice'], qty: 150 }, { any: ['miso'], qty: 18 },
      { any: ['tofu'], qty: 0.25, opt: true }, { any: ['negi'], qty: 0.1, opt: true },
      { any: ['spinach', 'hakusai', 'cabbage'], qty: 0.5, opt: true },
      { any: ['tsukemono', 'umeboshi'], qty: 1, opt: true }, { any: ['natto'], qty: 1, opt: true },
    ],
  }),
  tamagoyaki: R({
    name: 'tamagoyaki with rice', jp: '卵焼き', minutes: 15, dishes: 3, servings: 1, meal: ['breakfast', 'lunch', 'dinner'],
    ing: [{ any: ['eggs'], qty: 3 }, { any: ['soySauce'], qty: 5 }, { any: ['mirin'], qty: 5, opt: true }, { any: ['rice'], qty: 150, opt: true }],
  }),
  curry: R({
    name: 'curry rice', jp: 'カレーライス', minutes: 60, dishes: 4, servings: 3, meal: ['dinner', 'lunch'],
    ing: [
      { any: ['curryRoux'], qty: 3 }, { any: ['pork', 'chicken'], qty: 2 }, { any: ['onion'], qty: 1 },
      { any: ['carrot'], qty: 1, opt: true }, { any: ['potato'], qty: 2, opt: true }, { any: ['rice'], qty: 150 },
    ],
    // leftovers are curry without rice; eating one takes another 150 g of rice (or bread)
  }),
  nabe: R({
    name: 'nabe hot pot', jp: '鍋', minutes: 40, dishes: 3, servings: 2, meal: ['dinner'], months: [11, 12, 1, 2, 3], tempMax: 16,
    ing: [
      { any: ['hakusai', 'cabbage'], qty: 2 }, { any: ['tofu'], qty: 1 }, { any: ['chicken', 'fish', 'pork'], qty: 1 },
      { any: ['negi'], qty: 0.5, opt: true }, { any: ['shiitake'], qty: 3, opt: true }, { any: ['daikon'], qty: 1, opt: true },
      { any: ['miso', 'soySauce'], qty: 20 }, { any: ['rice'], qty: 150, opt: true },
    ],
  }),
  yakisoba: R({
    name: 'yakisoba', jp: '焼きそば', minutes: 20, dishes: 2, servings: 1, meal: ['lunch', 'dinner'],
    ing: [{ any: ['yakisobaNoodles'], qty: 1 }, { any: ['cabbage', 'hakusai'], qty: 1 }, { any: ['pork', 'chicken'], qty: 1, opt: true }, { any: ['onion'], qty: 0.5, opt: true }, { any: ['carrot'], qty: 0.3, opt: true }],
  }),
  onigiri: R({
    name: 'onigiri', jp: 'おにぎり', minutes: 12, dishes: 1, servings: 1, meal: ['breakfast', 'lunch', 'snack'],
    ing: [{ any: ['rice'], qty: 150 }, { any: ['nori'], qty: 1 }, { any: ['umeboshi'], qty: 1, opt: true }],
  }),
  ochazuke: R({
    name: 'ochazuke', jp: 'お茶漬け', minutes: 8, dishes: 1, servings: 1, meal: ['breakfast', 'dinner', 'snack'],
    ing: [{ any: ['rice'], qty: 150 }, { any: ['greenTea'], qty: 3 }, { any: ['ochazukeMix', 'umeboshi'], qty: 1 }, { any: ['nori'], qty: 0.5, opt: true }],
  }),
  instantRamen: R({
    name: 'instant ramen', jp: 'インスタントラーメン', minutes: 6, dishes: 1, servings: 1, meal: ['lunch', 'dinner', 'snack'],
    ing: [{ any: ['instantRamen'], qty: 1 }, { any: ['eggs'], qty: 1, opt: true }, { any: ['negi'], qty: 0.2, opt: true }, { any: ['cabbage', 'spinach'], qty: 0.5, opt: true }],
  }),
  gyoza: R({
    name: 'pan-fried gyoza with rice', jp: '焼き餃子', minutes: 15, dishes: 2, servings: 1, meal: ['dinner', 'lunch'],
    ing: [{ any: ['gyoza'], qty: 6 }, { any: ['soySauce'], qty: 5 }, { any: ['rice'], qty: 150, opt: true }],
  }),
  salad: R({
    name: 'a simple salad', jp: 'サラダ', minutes: 10, dishes: 1, servings: 1, meal: ['lunch', 'dinner', 'snack'],
    ing: [{ any: ['lettuce', 'cabbage', 'cucumber', 'tomato', 'daikon'], qty: 1 }, { any: ['tomato', 'cucumber', 'carrot'], qty: 1, opt: true }, { any: ['soySauce'], qty: 5, opt: true }, { any: ['eggs'], qty: 1, opt: true }],
  }),
  toast: R({
    name: 'toast', jp: 'トースト', minutes: 5, dishes: 1, servings: 1, meal: ['breakfast', 'snack'],
    ing: [{ any: ['bread'], qty: 2 }, { any: ['eggs'], qty: 1, opt: true }],
  }),
});

/** Snacks eaten as they are: no cooking, no dishes. */
export const SNACKS = Object.freeze([
  { sku: 'banana', qty: 1 }, { sku: 'mandarin', qty: 2 }, { sku: 'bread', qty: 1 }, { sku: 'umeboshi', qty: 1 },
  { sku: 'tsukemono', qty: 1 }, { sku: 'natto', qty: 1 },
]);

/** Drinks made at home. caffeine mg per cup (drip coffee ≈ 90 mg/150 ml; sencha ≈ 30 mg). */
export const DRINKS = Object.freeze({
  coffee: { name: 'coffee', sku: 'coffeeBeans', qty: 12, minutes: 8, caffeine: 90, kettle: true, ml: 180 },
  tea: { name: 'green tea', sku: 'greenTea', qty: 3, minutes: 5, caffeine: 30, kettle: true, ml: 200 },
  barleyTea: { name: 'barley tea', sku: 'barleyTea', qty: 1, minutes: 3, caffeine: 0, kettle: true, ml: 1000 },
  beer: { name: 'a can of beer', sku: 'beer', qty: 1, minutes: 20, caffeine: 0, ml: 350 },
  sake: { name: 'a cup of sake', sku: 'sake', qty: 1, minutes: 25, caffeine: 0, ml: 180 },
});
