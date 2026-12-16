// Builds src/data/repos.json from the owner's public GitHub repositories (research/github_repos_raw.jsonl,
// fetched with `gh api users/Eeman1113/repos`) + the owner's "69 webapps shipped in 2026" list.
// Every repository becomes one building. Nothing is invented: fields come from GitHub or the list.
import fs from 'fs';

// From the owner's 2026 list: repo/app name → [date created, live URL]
const SHIPPED_2026 = {
  'storm-passage': ['2026-12-15', 'https://eeman1113.github.io/storm-passage'], naruto_watch: ['2026-11-30', 'https://eeman1113.github.io/naruto_watch'],
  'roomwalk-cad-review': ['2026-11-27', 'https://eeman1113.github.io/roomwalk-cad-review'], 'techdweeb-games': ['2026-11-25', 'https://eeman1113.github.io/techdweeb-games'],
  how_to_make_life: ['2026-11-19', 'https://eeman1113.github.io/how_to_make_life'], Dhvani: ['2026-11-18', 'https://eeman1113.github.io/Dhvani'],
  Unexplained: ['2026-11-17', 'https://eeman1113.github.io/Unexplained'], 'pokemon-hns-autoworker': ['2026-11-16', 'https://eeman1113.github.io/pokemon-hns-autoworker'],
  retrogames: ['2026-11-12', 'https://eeman1113.github.io/retrogames'], 'FakeR36S-OS': ['2026-11-10', 'https://eeman1113.github.io/FakeR36S-OS'],
  open_edit: ['2026-11-09', 'https://eeman1113.github.io/open_edit'], dnthey: ['2026-11-02', 'https://eeman1113.github.io/dnthey'],
  flydome: ['2026-10-31', 'https://eeman1113.github.io/flydome'], hollowmere: ['2026-10-29', 'https://eeman1113.github.io/hollowmere'],
  image_to_json: ['2026-10-29', 'https://eeman1113.github.io/image_to_json'], podstart: ['2026-10-27', 'https://eeman1113.github.io/podstart'],
  xero: ['2026-10-25', 'https://xeropodcast.online'], handwriter: ['2026-10-23', 'https://eeman1113.github.io/handwriter'],
  dumbgeon: ['2026-10-22', 'https://eeman1113.github.io/dumbgeon'], scholar: ['2026-10-21', 'https://scholar-liard.vercel.app'],
  Tetris_Gym_Web: ['2026-10-12', 'https://eeman1113.github.io/Tetris_Gym_Web'], rouged: ['2026-10-02', 'https://eeman1113.github.io/rouged'],
  holy: ['2026-09-30', 'https://eeman1113.github.io/holy'], roughhouse: ['2026-09-24', 'https://eeman1113.github.io/roughhouse'],
  abber: ['2026-09-22', 'https://abber.vercel.app'], chronica: ['2026-09-11', 'https://eeman1113.github.io/chronica'],
  pub: ['2026-09-08', 'https://eeman1113.github.io/pub'], dcc_cards: ['2026-09-06', 'https://eeman1113.github.io/dcc_cards'],
  'creative-mantra': ['2026-08-31', 'https://creative-mantra-dun.vercel.app'], dress: ['2026-08-31', 'https://dress-eosin.vercel.app'],
  aliens: ['2026-08-30', 'https://eeman1113.github.io/aliens'], scanpro: ['2026-08-26', 'https://nvox3d.ca'],
  speed: ['2026-08-21', 'https://eeman1113.github.io/speed'], transpro: ['2026-08-20', 'https://transpro-ebon.vercel.app'],
  Bharat_Varta: ['2026-08-08', 'https://bharatvarta.vercel.app'], bharatvarta: ['2026-08-08', 'https://bharatvarta.vercel.app'],
  mazeology: ['2026-08-07', 'https://eeman1113.github.io/mazeology'], therestory: ['2026-07-20', 'https://eeman1113.github.io/therestory'],
  dentalauto: ['2026-07-15', 'https://dentalauto.vercel.app'], ghar: ['2026-07-08', 'https://eeman1113.github.io/ghar'],
  race_in_progress: ['2026-06-20', 'https://eeman1113.github.io/race_in_progress'], all_the_books_i_have_ever_read: ['2026-06-15', 'https://eeman1113.github.io/all_the_books_i_have_ever_read'],
  DuoStats: ['2026-06-13', 'https://eeman1113.github.io/DuoStats'], fifare: ['2026-06-13', 'https://eeman1113.github.io/fifare'],
  saakhi: ['2026-06-04', 'https://saakhi-tau.vercel.app'], 'track-my-invest': ['2026-06-04', 'https://track-my-invest.vercel.app'],
  site: ['2026-05-28', 'https://sreewhatididthere.com'], dynamix: ['2026-05-27', 'https://eeman1113.github.io/dynamix'],
  hubb: ['2026-05-22', 'https://hubb-three.vercel.app'], crimeradar: ['2026-05-15', 'https://eeman1113.github.io/crimeradar'],
  'appointment-agent-demo': ['2026-05-13', 'https://appointment-agent-demo-phi.vercel.app'], ecosystem: ['2026-05-06', 'https://eeman1113.github.io/ecosystem'],
  fimsh: ['2026-04-28', 'https://eeman1113.github.io/fimsh'], have_I_watched_this: ['2026-04-22', 'https://eeman1113.github.io/have_I_watched_this'],
  ai_live: ['2026-04-20', 'https://eeman1113.github.io/ai_live'], Cuboid: ['2026-04-08', 'https://eeman1113.github.io/Cuboid'],
  modeling: ['2026-04-07', 'https://eeman1113.github.io/modeling'], Artemis2: ['2026-04-01', 'https://eeman1113.github.io/Artemis2'],
  homeingest: ['2026-03-24', 'https://eeman1113.github.io/homeingest'], rubb: ['2026-03-20', 'https://eeman1113.github.io/rubb'],
  ModelRadar: ['2026-03-16', 'https://eeman1113.github.io/ModelRadar'], mailer: ['2026-03-09', 'https://mailer-five-lemon.vercel.app'],
  readever: ['2026-03-06', 'https://eeman1113.github.io/readever'], Index: ['2026-03-02', 'https://eeman1113.github.io/Index'],
  Stethoscope: ['2026-02-19', 'https://eeman1113.github.io/Stethoscope'], Cube_King: ['2026-02-12', 'https://eeman1113.github.io/Cube_King'],
  bday: ['2026-01-27', 'https://bday-gamma-sage.vercel.app'], Bday: ['2026-01-27', 'https://bday-gamma-sage.vercel.app'],
  valentine: ['2026-01-26', 'https://valentine-nine-opal.vercel.app'], ADAS_Mobile: ['2026-01-14', 'https://eeman1113.github.io/ADAS_Mobile'],
  _rvsp_: ['2026-01-02', 'https://eeman1113.github.io/_rvsp_'],
};

// District classifier: first matching rule wins (checked against name + description + topics + language)
const RULES = [
  ['forks', (r) => r.fork],
  ['games', /\b(game|games|gaming|tetris|maze|puzzle|rpg|doom|fps|roguelike|platformer|godot|unity|pokemon|othello|reversi|sudoku|rubik|cube|emulat|arcade|racing|chess|dungeon|retro|flappy|mario|dino|snake|card|trick|magic)/i],
  ['sim', /\b(simulat|artificial-life|artificial life|ecosystem|cellular|automat|lenia|game of life|conway|swarm|procedural|evolution|evolv|agent-based|civiliz|physics|ant colony|traffic|terrain|particle|webgl|webgpu|three\.?js|3d|globe|earth|space|nasa|flight)/i],
  ['ai', /\b(llm|agent|agents|multi-agent|gpt|gemini|ollama|rag|langchain|openai|claude|chatbot|chat bot|machine learning|machine-learning|deep learning|deep-learning|neural|transformer|nlp|detect|yolo|vision|tensorflow|pytorch|diffusion|model|ai\b|ai-|ml\b|bert|whisper|speech|classif|reinforcement|dqn|ocr|recognition|sentiment)/i],
  ['writing', /\b(writ|book|read|epub|novel|story|text|grammar|handwrit|note|journal|news|rss|editor|poem|poetry|article|blog|letter|typing|language|prose|lint)/i],
  ['tools', /\b(tool|cli|automat|scrap|bot|utility|macos|rust|api|dashboard|data|dataset|csv|calculator|timer|tracker|converter|homebrew|extension|dev|git|code|prompt|script|pdf|image|video|audio|map|navigation|gps|weather|finance|trading|invest|stock)/i],
  ['personal', /\b(personal|gift|birthday|bday|love|diary|profile|valentine|portfolio|resume|placeholder|empty|scratch|test|her|girlfriend|wedding)/i],
  ['web', () => true],
];

const raw = fs.readFileSync('research/github_repos_raw.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const out = raw.map((r) => {
  const hay = `${r.name} ${r.description || ''} ${(r.topics || []).join(' ')} ${r.language || ''}`;
  const district = RULES.find(([, t]) => (typeof t === 'function' ? t(r) : t.test(hay)))[0];
  const shipped = SHIPPED_2026[r.name] || SHIPPED_2026[Object.keys(SHIPPED_2026).find((k) => k.toLowerCase() === r.name.toLowerCase())];
  const pages = r.has_pages ? `https://eeman1113.github.io/${r.name}/` : null;
  return {
    name: r.name, description: r.description || null, topics: r.topics || [], language: r.language || null,
    created: shipped ? shipped[0] : r.created_at?.slice(0, 10), shipped2026: !!shipped,
    website: shipped ? shipped[1] : (r.homepage || pages || null), fork: r.fork, stars: r.stargazers_count, district,
  };
});
// Live apps from the 2026 list with no public repository of the same name still get a building.
for (const [name, [date, url]] of Object.entries(SHIPPED_2026)) {
  if (out.find((r) => r.name.toLowerCase() === name.toLowerCase() || (r.website && r.website.replace(/\/$/, '') === url))) continue;
  const district = RULES.find(([n, t]) => n !== 'forks' && (typeof t === 'function' ? t({}) : t.test(name)))[0];
  out.push({ name, description: null, topics: [], language: null, created: date, shipped2026: true, website: url, fork: false, stars: 0, district, noRepo: true });
}
out.sort((a, b) => (a.created < b.created ? 1 : -1));

const counts = {}; for (const r of out) counts[r.district] = (counts[r.district] || 0) + 1;
fs.writeFileSync('src/data/repos.json', JSON.stringify(out));
console.log(out.length, 'repos', counts, 'shipped2026 matched:', out.filter((r) => r.shipped2026).length, 'no desc:', out.filter((r) => !r.description).length);
const missing = out.filter((r) => r.noRepo).map((r) => r.name);
console.log('2026 apps without a public repo (added from list):', missing.join(', '));
