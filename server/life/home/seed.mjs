// home/seed.mjs: what his flat holds on the day the home module is switched on ("seeded at migration").
//
// Rule: nothing invented that his saved mind or his log contradicts, and nothing added that his memories or identity
// give no reason for. Every seeded thing carries its reason: the mind field or the log line it rests on. Where the record
// is silent on a detail (a record's title, a price, a purchase date) the field says so instead of making one up.
// The flat itself (1K in Kita Residential, gas water heater, a wall air-conditioner) is a landlord's fixture, as it is in
// almost every Japanese rental; it is marked owner 'landlord' and costs him nothing to repair.

import { CATALOGUE } from './catalogue.mjs';

// [id, name, kind, wearKind, reason, extra]
const FLAT = [
  ['futon', 'his futon (a narrow one)', 'furniture', 'futon', 'log: "I lay in the narrow futon, listening to the rain"'],
  ['kettle', 'a kettle', 'appliance', 'kettle', 'log: "The kettle\'s whistling, stomach\'s growling" (coffee every morning)'],
  ['rice-cooker', 'a rice cooker', 'appliance', 'riceCooker', 'log: "the rice cooker is ready, so breakfast will be enough"'],
  ['fridge', 'a small fridge', 'appliance', 'fridge', 'log: "the faint hum of the fridge" (at home, in bed)'],
  ['gas-stove', 'a two-burner gas stove', 'appliance', 'stove', 'log: "make a quick ramen on the stove", "Fish on the stove"'],
  ['cookware', 'a pot and a frying pan', 'kitchenware', 'cookware', 'log: "Home has the fridge and a pot"'],
  ['washing-machine', 'a small washing machine', 'appliance', 'washer', 'log: "goes home for 4.0 h (Rest, laundry, quiet)", "light chores, laundry"'],
  ['heater', 'an electric heater', 'appliance', 'heater', 'log: "the warm hum of the heater", "cheaper electric bill for the heater"'],
  ['record-player', 'a record player', 'appliance', 'turntable', 'log: "the slow jazz spinning on the record player"; identity likes "classic jazz vinyls"'],
  ['radio', 'a radio', 'appliance', 'radio', 'log: "louder than the news on the radio" (at home, 05:55)'],
  ['phone', 'his mobile phone', 'appliance', 'phone', 'log: "after that stubborn phone call" (calls with Kazuo about the scooter)'],
  ['umbrella', 'an umbrella', 'gear', 'umbrella', 'log: "I\'m grabbing an umbrella, then heading to the shop"'],
  ['lighter', 'a spare lighter', 'gear', 'lighter', 'log: "Omar handed me a spare lighter" (which Omar is not written down)', { from: 'a gift from Omar (log)' }],
  ['clothes', 'everyday clothes (about a week of outfits)', 'clothes', 'clothes', 'a man who works a counter job five days a week; the log has him "shower, change" daily'],
];

const LANDLORD = [
  ['aircon', 'the wall air-conditioner (the flat\'s)', 'fixture', 'aircon', 'a fixture of the rented 1K flat, the landlord\'s; not mentioned in the log'],
  ['water-heater', 'the gas water heater (the flat\'s)', 'fixture', 'waterHeater', 'a fixture of the rented flat; he showers at home (log: "shower, change")'],
];

const RECORDS = [
  ['record:miles-davis', 'a Miles Davis record', 'Miles Davis', 'log: "Miles Davis. Low volume.", "I listened to that Miles Davis album"'],
  ['record:coltrane', 'a John Coltrane record', 'John Coltrane', 'log: "put on that Coltrane record, and let the rain do the work"'],
  ['record:bill-evans', 'a Bill Evans record', 'Bill Evans', 'log: "Bill Evans. Time to recharge." (listening to jazz vinyls at home)'],
];

/**
 * seedHome(mind, t, rng, cfg) → { poss: [...], inv: [...], beliefs, notes: [...] }
 * mind: mindView() snapshot (identity, possessions, born, …). t: game time of migration.
 */
export function seedHome(mind, t, rng, cfg) {
  const notes = [];
  const born = Number.isFinite(mind?.born) ? mind.born : 0;
  const likes = (mind?.identity?.likes || []).join(' | ').toLowerCase();
  const poss = [];
  const ageDays = Math.max(0, (t - born) / 24);
  const mk = (id, name, kind, wearKind, reason, extra = {}) => {
    const w = cfg.WEAR[wearKind] || {};
    // condition from the time since he moved in (the purchase date is not recorded): wear by age only
    const ageY = ageDays / 365;
    const base = w.lifeYears ? 1 - 0.75 * Math.min(1, ageY / w.lifeYears) : 0.9;
    const cond = clamp(base + rng.normal(0, 0.04, 'home', 'seed', 'cond', id), 0.35, 1);
    const p = {
      id, name, kind, wearKind, owner: extra.owner || 'him',
      acquiredT: extra.acquiredT ?? null, acquired: extra.acquired || 'before migration (date not recorded)',
      from: extra.from ?? null, price: extra.price ?? null,
      condition: r3(cond), broken: null, uses: 0,
      failAt: r3(clamp(rng.normal(w.failAt ?? 0.12, 0.04, 'home', 'seed', 'failAt', id), 0.03, 0.3)),
      history: [{ t: r2(t), what: 'seeded at migration', reason }],
    };
    for (const k of ['artist', 'title', 'author', 'lang', 'pages', 'page', 'status', 'note', 'outfits']) if (extra[k] !== undefined) p[k] = extra[k];
    poss.push(p);
    return p;
  };

  // ---- the scooter: the one possession the mind itself records
  const mp = Array.isArray(mind?.possessions) ? mind.possessions : [];
  const sc = mp.find((x) => x && x.id === 'scooter');
  if (sc) {
    mk('scooter', sc.name || 'his scooter', 'vehicle', 'scooter', `mind.possessions: "${sc.note || 'his scooter'}"`, {
      acquiredT: sc.since, acquired: `game day ${Math.floor(sc.since / 24) + 1}`, from: 'kazuo', price: null,
      note: 'a 50cc gentsuki; the price was never written down',
    });
    notes.push('scooter: odometer at purchase not recorded; km here count from the home module\'s first ride');
  }

  for (const row of FLAT) {
    const [id, name, kind, wk, reason, extra] = row;
    if (id === 'record-player' && !/jazz|vinyl/.test(likes) && !/record player/.test(reason)) continue;
    if (id === 'lighter' && !/cigarette/.test(likes)) continue;
    mk(id, name, kind, wk, reason, { ...(extra || {}), ...(id === 'clothes' ? { outfits: cfg.LAUNDRY.outfits } : {}) });
  }
  for (const [id, name, kind, wk, reason] of LANDLORD) mk(id, name, kind, wk, reason, { owner: 'landlord', acquired: 'came with the flat' });
  if (/jazz|vinyl/.test(likes)) {
    for (const [id, name, artist, reason] of RECORDS) {
      mk(id, name, 'record', 'record', reason, { artist, title: null, note: 'title not recorded' });
    }
  }
  // ---- books: Norwegian Wood in Japanese, finished (log); then "back to turning pages of Murakami" (log), title unwritten
  mk('book:norwegian-wood', 'Norwegian Wood (ノルウェイの森), in Japanese', 'book', 'book',
    'log: "I finally finished the last page of Murakami\'s Norwegian Wood in Japanese"',
    { title: 'Norwegian Wood', author: 'Haruki Murakami', lang: 'ja', pages: 595, page: 595, status: 'finished', note: 'bunko, two volumes' });
  const cur = mk('book:murakami-2', 'a Murakami novel in Japanese (title never written down)', 'book', 'book',
    'log: "The scooter goal is complete, and I\'m back to turning pages of Murakami"; mind story "reading Murakami in Japanese"',
    { title: null, author: 'Haruki Murakami', lang: 'ja', pages: 400, status: 'reading', note: 'page count assumed (a typical bunko); title not recorded' });
  cur.page = Math.round(rng.range(60, 220, 'home', 'seed', 'bookpage'));
  cur.history[0].reason += `; page ${cur.page} is an estimate (10 pages a sitting since the scooter)`;
  mk('magazines', 'a few jazz magazines', 'magazine', 'book', 'log: "read jazz magazines, wind down"', { note: 'how many not recorded' });

  // ---- what is in the kitchen: modest, from the log's own last week (rice and miso, rice and pickles, bread in the
  //      pantry, an instant noodle pack, coffee from the kettle each morning) plus the bathroom basics everyone has.
  const inv = [];
  const add = (sku, frac, reason, daysAgo = 2) => {
    const c = CATALOGUE[sku];
    const bought = t - daysAgo * 24;
    inv.push({ sku, qty: r3(Math.max(c.pack * frac, 0)), boughtT: r2(bought), reason });
  };
  add('rice', 0.5, 'log: "Just rice and miso", "making rice and pickles"', 10);
  add('miso', 0.6, 'log: "prepare simple dinner … Just rice and miso"', 20);
  add('soySauce', 0.6, 'basic seasoning of any Japanese kitchen that cooks rice and fish', 30);
  add('tsukemono', 0.5, 'log: "I\'m making rice and pickles"', 3);
  add('bread', 0.5, 'log: "I\'ve got enough bread in the pantry and a kettle"', 2);
  add('instantRamen', 0.2, 'log: "the fridge has that instant noodle pack I bought"', 6);
  add('coffeeBeans', 0.4, 'log: "Finish coffee", "The kettle\'s whistling … Coffee first"', 8);
  add('greenTea', 0.5, 'log: "tea break", "tea with Maya"', 30);
  add('tobacco', 0.4, 'identity likes "hand-rolled cigarettes"; log: "roll cigarettes"', 5);
  add('rollingPapers', 0.6, 'identity likes "hand-rolled cigarettes"', 20);
  add('toiletPaper', 0.4, 'household basic', 10);
  add('shampoo', 0.5, 'household basic (log: "shower, change")', 20);
  add('soap', 0.5, 'household basic', 20);
  add('toothpaste', 0.5, 'household basic', 20);
  add('detergent', 0.5, 'he does laundry at home (log)', 25);
  add('dishSoap', 0.5, 'household basic', 15);
  add('binBagBurnable', 0.5, 'municipal designated bags: required for rubbish collection', 30);
  add('binBagPlastic', 0.5, 'municipal designated bags', 30);
  if (!/cigarette/.test(likes)) for (let i = inv.length - 1; i >= 0; i--) if (CATALOGUE[inv[i].sku].tags?.includes('tobacco')) inv.splice(i, 1);
  notes.push('kitchen seeded small: the log says "fridge bare"/"fridge is empty" more than once and he eats out most days');
  notes.push('heating is electric (log: "cheaper electric bill for the heater"); kerosene is bought only if he ever owns a kerosene heater');
  return { poss, inv, notes };
}

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function r2(x) { return Math.round(x * 100) / 100; }
function r3(x) { return Math.round(x * 1000) / 1000; }
