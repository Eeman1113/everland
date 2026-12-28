// home/catalogue.mjs: the household items a man living alone in a small Shikoku-style seaside town buys.
//
// One entry per SKU. Units are the units he uses them in (g, ml, piece, portion, sheet, roll…); `pack` is how many
// units one bought pack holds. Shelf lives are in days:
//   label      what the printed date says from purchase (useBy = 消費期限 "eat by", bestBefore = 賞味期限 "best before",
//              none = loose produce with no date)
//   spoil      when it is really bad, at the reference temperature of its storage (fridge 4 °C, pantry 20 °C)
//   opened     once opened it keeps only this many days (min with spoil)
//   sign       how spoilage shows: 'look' (mould, slime, wilting: seen when he opens the fridge or cupboard),
//              'open' (sour smell when the pack is opened or used), 'taste' (noticed only on eating)
//   risk       how bad eating it spoiled is for the body: 'low' | 'med' | 'high'
// Nutrition is per unit: kcal, protein g, salt g, veg g (vegetable mass towards the 350 g/day target), alcohol g.
// Prices are fallback yen per pack (2025–26 levels, small-town supermarket); the economy module's price() wins.
// `kg` is the weight of one pack (carrying capacity). `sold` lists the shop kinds that stock it.
// `season` (months, 1–12) limits seasonal produce to its months; outside them shops do not have it.
// Sources for shelf lives: MAFF / consumer-agency guidance on 消費期限・賞味期限, typical Japanese supermarket labels.

const S = (o) => Object.freeze(o);
const SUPER = ['supermarket'];
const SUPER_KONBINI = ['supermarket', 'konbini'];
const DRUG = ['supermarket', 'drugstore', 'konbini'];

export const CATALOGUE = Object.freeze({
  // ---- staples (pantry)
  rice:        S({ name: 'rice', jp: '米', unit: 'g', pack: 5000, packLabel: '5 kg bag', storage: 'pantry', label: [60, 'bestBefore'], spoil: 150, sign: 'look', risk: 'low', kcal: 3.58, protein: 0.061, salt: 0, price: 3980, kg: 5, sold: SUPER, staple: true, lowAt: 900, tags: ['grain'] }),
  instantRamen:S({ name: 'instant ramen', jp: 'インスタントラーメン', unit: 'pack', pack: 5, packLabel: '5-pack', storage: 'pantry', label: [180, 'bestBefore'], spoil: 365, sign: 'taste', risk: 'low', kcal: 440, protein: 10, salt: 5.6, price: 498, kg: 0.5, sold: SUPER_KONBINI, lowAt: 1, tags: ['noodle'] }),
  yakisobaNoodles: S({ name: 'yakisoba noodles', jp: '焼きそば麺', unit: 'pack', pack: 3, packLabel: '3 packs with sauce', storage: 'fridge', label: [5, 'useBy'], spoil: 8, freezeDays: 30, sign: 'look', risk: 'med', kcal: 330, protein: 8, salt: 2.6, price: 198, kg: 0.5, sold: SUPER, tags: ['noodle'] }),
  bread:       S({ name: 'sliced bread', jp: '食パン', unit: 'slice', pack: 6, packLabel: '6-slice loaf', storage: 'pantry', label: [4, 'bestBefore'], spoil: 7, sign: 'look', risk: 'low', kcal: 158, protein: 5.3, salt: 0.7, price: 178, kg: 0.4, sold: ['supermarket', 'konbini', 'bakery'], lowAt: 1, tags: ['bread'] }),
  curryRoux:   S({ name: 'curry roux', jp: 'カレールー', unit: 'serving', pack: 8, packLabel: 'box', storage: 'pantry', label: [365, 'bestBefore'], spoil: 540, sign: 'look', risk: 'low', kcal: 95, protein: 1, salt: 2.1, price: 248, kg: 0.2, sold: SUPER, tags: ['seasoning'] }),
  ochazukeMix: S({ name: 'ochazuke packets', jp: 'お茶漬けの素', unit: 'packet', pack: 8, packLabel: '8 packets', storage: 'pantry', label: [365, 'bestBefore'], spoil: 540, sign: 'look', risk: 'low', kcal: 12, protein: 0.6, salt: 1.6, price: 248, kg: 0.05, sold: SUPER, tags: ['seasoning'] }),
  // ---- seasonings
  miso:        S({ name: 'miso', jp: '味噌', unit: 'g', pack: 750, packLabel: '750 g tub', storage: 'fridge', label: [180, 'bestBefore'], spoil: 365, opened: 150, sign: 'look', risk: 'low', kcal: 1.92, protein: 0.125, salt: 0.124, price: 398, kg: 0.8, sold: SUPER, staple: true, lowAt: 120, tags: ['seasoning'] }),
  soySauce:    S({ name: 'soy sauce', jp: '醤油', unit: 'ml', pack: 500, packLabel: '500 ml bottle', storage: 'pantry', label: [540, 'bestBefore'], spoil: 720, opened: 90, sign: 'look', risk: 'low', kcal: 0.71, protein: 0.077, salt: 0.145, price: 228, kg: 0.6, sold: SUPER_KONBINI, staple: true, lowAt: 80, tags: ['seasoning'] }),
  mirin:       S({ name: 'mirin', jp: 'みりん', unit: 'ml', pack: 500, packLabel: '500 ml bottle', storage: 'pantry', label: [540, 'bestBefore'], spoil: 720, opened: 180, sign: 'look', risk: 'low', kcal: 2.4, protein: 0, salt: 0, price: 298, kg: 0.6, sold: SUPER, lowAt: 60, tags: ['seasoning'] }),
  // ---- fridge: protein
  eggs:        S({ name: 'eggs', jp: '卵', unit: 'egg', pack: 10, packLabel: '10-pack', storage: 'fridge', label: [14, 'bestBefore'], spoil: 35, sign: 'open', risk: 'med', kcal: 76, protein: 6.2, salt: 0.2, price: 278, kg: 0.65, sold: SUPER_KONBINI, staple: true, lowAt: 2, tags: ['egg', 'protein'] }),
  milk:        S({ name: 'milk', jp: '牛乳', unit: 'ml', pack: 1000, packLabel: '1 L carton', storage: 'fridge', label: [8, 'bestBefore'], spoil: 12, opened: 4, sign: 'open', risk: 'med', kcal: 0.67, protein: 0.033, salt: 0.001, price: 248, kg: 1.05, sold: SUPER_KONBINI, lowAt: 150, tags: ['dairy'] }),
  tofu:        S({ name: 'tofu', jp: '豆腐', unit: 'block', pack: 1, packLabel: '300 g block', storage: 'fridge', label: [4, 'useBy'], spoil: 6, opened: 2, sign: 'open', risk: 'med', kcal: 168, protein: 14.7, salt: 0, price: 88, kg: 0.35, sold: SUPER_KONBINI, lowAt: 0, tags: ['protein', 'soy'] }),
  natto:       S({ name: 'natto', jp: '納豆', unit: 'tub', pack: 3, packLabel: '3-pack', storage: 'fridge', label: [8, 'bestBefore'], spoil: 20, sign: 'open', risk: 'low', kcal: 90, protein: 7.4, salt: 0.3, price: 98, kg: 0.15, sold: SUPER_KONBINI, lowAt: 0, tags: ['protein', 'soy'] }),
  fish:        S({ name: 'fish fillets', jp: '切り身', unit: 'fillet', pack: 2, packLabel: '2 fillets (mackerel/salmon)', storage: 'fridge', label: [2, 'useBy'], spoil: 3, freezeDays: 30, sign: 'open', risk: 'high', kcal: 200, protein: 20, salt: 0.3, price: 398, kg: 0.25, sold: ['supermarket', 'fish'], tags: ['fish', 'protein'] }),
  chicken:     S({ name: 'chicken thigh', jp: '鶏もも肉', unit: 'portion', pack: 2, packLabel: '300 g pack', storage: 'fridge', label: [2, 'useBy'], spoil: 3, freezeDays: 30, sign: 'open', risk: 'high', kcal: 285, protein: 25, salt: 0.3, price: 398, kg: 0.32, sold: SUPER, tags: ['meat', 'protein'] }),
  pork:        S({ name: 'sliced pork', jp: '豚こま', unit: 'portion', pack: 2, packLabel: '200 g pack', storage: 'fridge', label: [3, 'useBy'], spoil: 4, freezeDays: 30, sign: 'open', risk: 'high', kcal: 240, protein: 18, salt: 0.1, price: 348, kg: 0.22, sold: SUPER, tags: ['meat', 'protein'] }),
  gyoza:       S({ name: 'frozen gyoza', jp: '冷凍餃子', unit: 'piece', pack: 12, packLabel: '12 pieces', storage: 'freezer', label: [180, 'bestBefore'], spoil: 270, sign: 'look', risk: 'low', kcal: 40, protein: 1.6, salt: 0.25, veg: 6, price: 248, kg: 0.3, sold: SUPER_KONBINI, tags: ['frozen'] }),
  tsukemono:   S({ name: 'pickles', jp: '漬物', unit: 'serving', pack: 4, packLabel: 'pack', storage: 'fridge', label: [10, 'bestBefore'], spoil: 20, opened: 7, sign: 'look', risk: 'low', kcal: 10, protein: 0.3, salt: 0.8, veg: 15, price: 198, kg: 0.15, sold: SUPER, lowAt: 0, tags: ['pickle'] }),
  umeboshi:    S({ name: 'umeboshi', jp: '梅干し', unit: 'piece', pack: 10, packLabel: 'tub of 10', storage: 'fridge', label: [365, 'bestBefore'], spoil: 720, sign: 'look', risk: 'low', kcal: 4, protein: 0, salt: 1.3, price: 498, kg: 0.15, sold: SUPER, lowAt: 1, tags: ['pickle'] }),
  nori:        S({ name: 'nori', jp: '海苔', unit: 'sheet', pack: 10, packLabel: '10 sheets', storage: 'pantry', label: [180, 'bestBefore'], spoil: 365, opened: 60, sign: 'look', risk: 'low', kcal: 6, protein: 1.2, salt: 0.04, price: 398, kg: 0.05, sold: SUPER_KONBINI, lowAt: 1, tags: ['seaweed'] }),
  // ---- vegetables and fruit (no printed date)
  daikon:      S({ name: 'daikon', jp: '大根', unit: 'portion', pack: 8, packLabel: 'whole radish', storage: 'fridge', label: [null, 'none'], spoil: 12, opened: 6, sign: 'look', risk: 'low', kcal: 18, protein: 0.5, salt: 0, veg: 100, price: 198, kg: 1.1, sold: SUPER, season: [11, 12, 1, 2, 3], tags: ['veg', 'root'] }),
  onion:       S({ name: 'onions', jp: '玉ねぎ', unit: 'onion', pack: 3, packLabel: '3 in a net', storage: 'pantry', label: [null, 'none'], spoil: 35, sign: 'look', risk: 'low', kcal: 66, protein: 1.8, salt: 0, veg: 180, price: 198, kg: 0.6, sold: SUPER, staple: true, lowAt: 0, tags: ['veg'] }),
  cabbage:     S({ name: 'cabbage', jp: 'キャベツ', unit: 'portion', pack: 4, packLabel: 'half head (cut)', storage: 'fridge', label: [null, 'none'], spoil: 12, sign: 'look', risk: 'low', kcal: 21, protein: 1.3, salt: 0, veg: 100, price: 158, kg: 0.6, sold: SUPER, tags: ['veg', 'leaf'] }),
  hakusai:     S({ name: 'napa cabbage', jp: '白菜', unit: 'portion', pack: 4, packLabel: 'quarter head', storage: 'fridge', label: [null, 'none'], spoil: 12, sign: 'look', risk: 'low', kcal: 14, protein: 0.8, salt: 0, veg: 100, price: 158, kg: 0.6, sold: SUPER, season: [11, 12, 1, 2], tags: ['veg', 'leaf'] }),
  negi:        S({ name: 'negi', jp: 'ねぎ', unit: 'stalk', pack: 2, packLabel: '2 stalks', storage: 'fridge', label: [null, 'none'], spoil: 12, sign: 'look', risk: 'low', kcal: 34, protein: 1.4, salt: 0, veg: 100, price: 158, kg: 0.25, sold: SUPER, tags: ['veg', 'aromatic'] }),
  carrot:      S({ name: 'carrots', jp: '人参', unit: 'carrot', pack: 3, packLabel: '3-pack', storage: 'fridge', label: [null, 'none'], spoil: 25, sign: 'look', risk: 'low', kcal: 35, protein: 0.7, salt: 0, veg: 150, price: 178, kg: 0.5, sold: SUPER, tags: ['veg', 'root'] }),
  potato:      S({ name: 'potatoes', jp: 'じゃがいも', unit: 'potato', pack: 4, packLabel: '4 in a bag', storage: 'pantry', label: [null, 'none'], spoil: 50, sign: 'look', risk: 'low', kcal: 90, protein: 2, salt: 0, veg: 120, price: 248, kg: 0.6, sold: SUPER, tags: ['veg', 'root'] }),
  spinach:     S({ name: 'komatsuna', jp: '小松菜', unit: 'portion', pack: 3, packLabel: 'bunch', storage: 'fridge', label: [null, 'none'], spoil: 5, sign: 'look', risk: 'low', kcal: 10, protein: 1.1, salt: 0, veg: 80, price: 138, kg: 0.25, sold: SUPER, tags: ['veg', 'leaf'] }),
  shiitake:    S({ name: 'shiitake', jp: 'しいたけ', unit: 'piece', pack: 6, packLabel: 'tray', storage: 'fridge', label: [null, 'none'], spoil: 8, sign: 'look', risk: 'low', kcal: 4, protein: 0.4, salt: 0, veg: 15, price: 198, kg: 0.12, sold: SUPER, tags: ['veg', 'mushroom'] }),
  eggplant:    S({ name: 'eggplant', jp: 'なす', unit: 'eggplant', pack: 3, packLabel: '3-pack', storage: 'fridge', label: [null, 'none'], spoil: 7, sign: 'look', risk: 'low', kcal: 18, protein: 0.9, salt: 0, veg: 80, price: 198, kg: 0.3, sold: SUPER, season: [6, 7, 8, 9], tags: ['veg'] }),
  cucumber:    S({ name: 'cucumbers', jp: 'きゅうり', unit: 'cucumber', pack: 3, packLabel: '3-pack', storage: 'fridge', label: [null, 'none'], spoil: 7, sign: 'look', risk: 'low', kcal: 14, protein: 1, salt: 0, veg: 100, price: 178, kg: 0.33, sold: SUPER, season: [5, 6, 7, 8, 9], tags: ['veg', 'salad'] }),
  tomato:      S({ name: 'tomatoes', jp: 'トマト', unit: 'tomato', pack: 3, packLabel: '3-pack', storage: 'fridge', label: [null, 'none'], spoil: 9, sign: 'look', risk: 'low', kcal: 30, protein: 1.1, salt: 0, veg: 150, price: 298, kg: 0.5, sold: SUPER, season: [6, 7, 8, 9], tags: ['veg', 'salad'] }),
  lettuce:     S({ name: 'lettuce', jp: 'レタス', unit: 'portion', pack: 4, packLabel: 'head', storage: 'fridge', label: [null, 'none'], spoil: 7, sign: 'look', risk: 'low', kcal: 8, protein: 0.4, salt: 0, veg: 70, price: 198, kg: 0.35, sold: SUPER, season: [3, 4, 5, 6, 9, 10, 11], tags: ['veg', 'salad', 'leaf'] }),
  ginger:      S({ name: 'ginger', jp: '生姜', unit: 'knob', pack: 3, packLabel: 'pack', storage: 'fridge', label: [null, 'none'], spoil: 25, sign: 'look', risk: 'low', kcal: 3, protein: 0, salt: 0, veg: 5, price: 148, kg: 0.1, sold: SUPER, tags: ['aromatic'] }),
  banana:      S({ name: 'bananas', jp: 'バナナ', unit: 'banana', pack: 4, packLabel: 'bunch', storage: 'pantry', label: [null, 'none'], spoil: 7, sign: 'look', risk: 'low', kcal: 93, protein: 1.1, salt: 0, price: 198, kg: 0.6, sold: SUPER_KONBINI, tags: ['fruit'] }),
  mandarin:    S({ name: 'mikan', jp: 'みかん', unit: 'mikan', pack: 8, packLabel: '1 kg bag', storage: 'pantry', label: [null, 'none'], spoil: 20, sign: 'look', risk: 'low', kcal: 40, protein: 0.6, salt: 0, price: 498, kg: 1, sold: SUPER, season: [10, 11, 12, 1, 2], tags: ['fruit'] }),
  // ---- drinks
  coffeeBeans: S({ name: 'coffee beans', jp: 'コーヒー豆', unit: 'g', pack: 200, packLabel: '200 g bag', storage: 'pantry', label: [90, 'bestBefore'], spoil: 365, opened: 45, sign: 'taste', risk: 'low', kcal: 0.2, protein: 0, salt: 0, price: 898, kg: 0.2, sold: SUPER, staple: true, lowAt: 40, tags: ['drink'] }),
  greenTea:    S({ name: 'green tea leaves', jp: '緑茶', unit: 'g', pack: 100, packLabel: '100 g bag', storage: 'pantry', label: [180, 'bestBefore'], spoil: 540, opened: 90, sign: 'taste', risk: 'low', kcal: 0, protein: 0, salt: 0, price: 598, kg: 0.1, sold: SUPER, staple: true, lowAt: 15, tags: ['drink'] }),
  barleyTea:   S({ name: 'barley tea bags', jp: '麦茶', unit: 'bag', pack: 54, packLabel: '54 bags', storage: 'pantry', label: [365, 'bestBefore'], spoil: 720, sign: 'taste', risk: 'low', kcal: 2, protein: 0, salt: 0, price: 248, kg: 0.45, sold: SUPER_KONBINI, lowAt: 5, tags: ['drink'] }),
  beer:        S({ name: 'beer', jp: 'ビール', unit: 'can', pack: 6, packLabel: '6 × 350 ml', storage: 'fridge', label: [270, 'bestBefore'], spoil: 540, sign: 'taste', risk: 'low', kcal: 140, protein: 1, salt: 0, alcohol: 14, price: 1380, kg: 2.2, sold: SUPER_KONBINI, lowAt: 0, tags: ['alcohol'] }),
  sake:        S({ name: 'sake', jp: '日本酒', unit: 'go', pack: 4, packLabel: '720 ml bottle (4 gō)', storage: 'pantry', label: [365, 'bestBefore'], spoil: 720, opened: 30, sign: 'taste', risk: 'low', kcal: 196, protein: 0.7, salt: 0, alcohol: 22, price: 1180, kg: 1.3, sold: SUPER_KONBINI, lowAt: 0, tags: ['alcohol'] }),
  // ---- tobacco (he rolls his own: identity "hand-rolled cigarettes")
  tobacco:     S({ name: 'rolling tobacco', jp: '手巻きたばこ', unit: 'cigarette', pack: 50, packLabel: '25 g pouch', storage: 'shelf', label: [null, 'none'], spoil: 365, sign: 'taste', risk: 'low', kcal: 0, protein: 0, salt: 0, price: 780, kg: 0.05, sold: ['konbini', 'tobacco'], lowAt: 8, tags: ['tobacco'] }),
  rollingPapers: S({ name: 'rolling papers', jp: '巻紙', unit: 'paper', pack: 50, packLabel: 'booklet', storage: 'shelf', label: [null, 'none'], spoil: 3650, sign: 'look', risk: 'low', kcal: 0, protein: 0, salt: 0, price: 120, kg: 0.01, sold: ['konbini', 'tobacco'], lowAt: 8, tags: ['tobacco'] }),
  // ---- bathroom and cleaning
  toiletPaper: S({ name: 'toilet paper', jp: 'トイレットペーパー', unit: 'roll', pack: 12, packLabel: '12 rolls', storage: 'bathroom', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 498, kg: 1.8, sold: DRUG, staple: true, lowAt: 2, nonFood: true }),
  shampoo:     S({ name: 'shampoo', jp: 'シャンプー', unit: 'ml', pack: 400, packLabel: '400 ml refill', storage: 'bathroom', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 448, kg: 0.42, sold: DRUG, staple: true, lowAt: 40, nonFood: true }),
  soap:        S({ name: 'body soap', jp: '石鹸', unit: 'g', pack: 300, packLabel: '3 bars', storage: 'bathroom', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 298, kg: 0.32, sold: DRUG, staple: true, lowAt: 25, nonFood: true }),
  toothpaste:  S({ name: 'toothpaste', jp: '歯磨き粉', unit: 'g', pack: 120, packLabel: '120 g tube', storage: 'bathroom', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 198, kg: 0.14, sold: DRUG, staple: true, lowAt: 15, nonFood: true }),
  detergent:   S({ name: 'laundry detergent', jp: '洗濯洗剤', unit: 'load', pack: 40, packLabel: '1 kg liquid', storage: 'cleaning', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 398, kg: 1.1, sold: DRUG, staple: true, lowAt: 4, nonFood: true }),
  dishSoap:    S({ name: 'dish soap', jp: '食器用洗剤', unit: 'wash', pack: 60, packLabel: '240 ml', storage: 'cleaning', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 158, kg: 0.27, sold: DRUG, staple: true, lowAt: 6, nonFood: true }),
  cleaner:     S({ name: 'cleaning spray', jp: '住居用洗剤', unit: 'clean', pack: 20, packLabel: '400 ml spray', storage: 'cleaning', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 248, kg: 0.45, sold: DRUG, lowAt: 2, nonFood: true }),
  binBagBurnable: S({ name: 'burnable-rubbish bags (designated)', jp: '可燃ごみ指定袋', unit: 'bag', pack: 10, packLabel: '10 × 30 L', storage: 'cleaning', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 400, kg: 0.2, sold: SUPER_KONBINI, staple: true, lowAt: 2, nonFood: true }),
  binBagPlastic:  S({ name: 'plastic-rubbish bags (designated)', jp: 'プラごみ指定袋', unit: 'bag', pack: 10, packLabel: '10 × 30 L', storage: 'cleaning', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 300, kg: 0.2, sold: SUPER_KONBINI, staple: true, lowAt: 2, nonFood: true }),
  kerosene:    S({ name: 'kerosene', jp: '灯油', unit: 'L', pack: 18, packLabel: '18 L can', storage: 'balcony', label: [null, 'none'], spoil: 99999, sign: 'look', risk: 'low', price: 2250, kg: 15, sold: ['petrol'], lowAt: 4, nonFood: true, needs: 'kerosene-heater' }),
  // ---- over-the-counter medicine (the body module's MEDS; bought at the pharmacy, kept in the bathroom cabinet).
  //      Never seeded: he only has what a pharmacy visit put there. `med` names the body's medicine id.
  painkiller:  S({ name: 'painkillers (loxoprofen)', jp: 'ロキソニン', unit: 'dose', pack: 12, packLabel: '12 tablets', storage: 'bathroom', label: [1095, 'bestBefore'], spoil: 99999, sign: 'look', risk: 'low', price: 750, kg: 0.05, sold: ['drugstore'], nonFood: true, med: 'painkiller' }),
  coldRemedy:  S({ name: 'cold medicine', jp: '風邪薬', unit: 'dose', pack: 12, packLabel: '12 doses', storage: 'bathroom', label: [1095, 'bestBefore'], spoil: 99999, sign: 'look', risk: 'low', price: 1480, kg: 0.05, sold: ['drugstore'], nonFood: true, med: 'coldRemedy' }),
  antipyretic: S({ name: 'fever reducer (acetaminophen)', jp: '解熱剤', unit: 'dose', pack: 10, packLabel: '10 tablets', storage: 'bathroom', label: [1095, 'bestBefore'], spoil: 99999, sign: 'look', risk: 'low', price: 900, kg: 0.05, sold: ['drugstore'], nonFood: true, med: 'antipyretic' }),
  shippu:      S({ name: 'cooling pain patches', jp: '湿布', unit: 'patch', pack: 7, packLabel: '7 patches', storage: 'bathroom', label: [730, 'bestBefore'], spoil: 99999, sign: 'look', risk: 'low', price: 800, kg: 0.1, sold: ['drugstore'], nonFood: true, med: 'shippu' }),
  rehydration: S({ name: 'oral rehydration drink', jp: '経口補水液', unit: 'bottle', pack: 1, packLabel: '500 ml bottle', storage: 'bathroom', label: [365, 'bestBefore'], spoil: 99999, sign: 'look', risk: 'low', price: 200, kg: 0.55, sold: ['drugstore', 'konbini'], nonFood: true, med: 'rehydration' }),
  // ---- the florist (he buys flowers: log "the flowers are on the list"; some go to the shrine)
  flowers:     S({ name: 'cut flowers', jp: '花', unit: 'bunch', pack: 1, packLabel: 'bunch', storage: 'vase', label: [null, 'none'], spoil: 7, sign: 'look', risk: 'low', price: 880, kg: 0.3, sold: ['florist'], nonFood: true }),
});

/** A cooked dish kept for later (made by the cooking code, never bought). */
export function leftoverSku(recipeId) { return `leftover:${recipeId}`; }
export const LEFTOVER = Object.freeze({ unit: 'serving', storage: 'fridge', label: [null, 'none'], spoil: 3.5, sign: 'open', risk: 'med' });

/** Stock lists per shop kind. A shop sells an item when its kind is in the item's `sold` list. */
export const SHOP_KIND_MARKUP = Object.freeze({ supermarket: 1, konbini: 1.22, drugstore: 0.92, fish: 0.95, bakery: 1.6, florist: 1, petrol: 1, tobacco: 1 });

export function sells(kind, sku) {
  const c = CATALOGUE[sku];
  return !!c && c.sold.includes(kind);
}

export function inSeason(sku, month) {
  const c = CATALOGUE[sku];
  return !c || !c.season || c.season.includes(month);
}

/** Uwajima (Ehime) JMA 1991–2020 monthly mean temperatures, °C: fallback when no climate module is present. */
export const MONTH_MEAN_C = Object.freeze([6.3, 7.0, 10.1, 14.8, 19.1, 22.4, 26.5, 27.7, 24.6, 19.4, 13.9, 8.6]);
