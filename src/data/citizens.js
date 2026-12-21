// Citizen generation tables. Citizens are fictional residents of the town.
export const GIVEN = ['Aoi', 'Haru', 'Ren', 'Yui', 'Sora', 'Mei', 'Kaito', 'Hina', 'Riku', 'Sakura', 'Yuto', 'Mio', 'Sota', 'Rin',
  'Takumi', 'Akari', 'Kenji', 'Emi', 'Daichi', 'Nanami', 'Hiro', 'Koharu', 'Shun', 'Ayaka', 'Taro', 'Yuna', 'Kota', 'Saki',
  'Asha', 'Dev', 'Lena', 'Omar', 'Noor', 'Iris', 'Tomas', 'Ana', 'Leo', 'Maya', 'Ishaan', 'Zara'];
export const FAMILY = ['Sato', 'Suzuki', 'Takahashi', 'Tanaka', 'Watanabe', 'Ito', 'Yamamoto', 'Nakamura', 'Kobayashi', 'Kato',
  'Yoshida', 'Yamada', 'Sasaki', 'Matsumoto', 'Inoue', 'Kimura', 'Hayashi', 'Shimizu', 'Mori', 'Ikeda', 'Hashimoto', 'Ishikawa'];

// LEGACY archetypes (pre-expansion). Jobs now live in src/data/occupations.js and demographics in
// src/simulation/population/Demographics.js; this table is kept only for reference / old saves.
export const OCCUPATIONS = [
  { id: 'factory', label: 'Factory engineer', work: 'factory', shift: [8, 17], weight: 30, model: 'character-worker' },
  { id: 'shop', label: 'Shopkeeper', work: 'shop', shift: [9.5, 19], weight: 18 },
  { id: 'cook', label: 'Cook', work: 'food', shift: [10.5, 21], weight: 10 },
  { id: 'barista', label: 'Café staff', work: 'cafe', shift: [7, 16], weight: 8 },
  { id: 'station', label: 'Station staff', work: 'station', shift: [6, 15], weight: 5 },
  { id: 'commuter', label: 'Commuter', work: 'commute', shift: [7.5, 18], weight: 16 },
  { id: 'centre', label: 'Community centre staff', work: 'centre', shift: [9, 17], weight: 5 },
  { id: 'student', label: 'Student', work: 'centre', shift: [8.5, 15], weight: 10 },
  { id: 'retiree', label: 'Retiree', work: null, shift: null, weight: 12 },
  { id: 'visitor', label: 'Visitor', work: null, shift: null, weight: 10 },
  { id: 'homemaker', label: 'Homemaker', work: null, shift: null, weight: 6 },
  { id: 'gardener', label: 'Gardener', work: 'garden', shift: [7, 14], weight: 4 },
];

// Personality archetypes shape need decay & leisure preferences
export const PERSONALITIES = [
  { id: 'social', label: 'Sociable', social: 1.6, hunger: 1, energy: 1, prefers: ['square', 'izakaya', 'cafe'] },
  { id: 'quiet', label: 'Quiet', social: 0.6, hunger: 1, energy: 1.1, prefers: ['shrine', 'garden', 'park'] },
  { id: 'foodie', label: 'Foodie', social: 1, hunger: 1.5, energy: 1, prefers: ['food', 'yatai', 'cafe'] },
  { id: 'active', label: 'Active', social: 1, hunger: 1.2, energy: 0.8, prefers: ['park', 'river', 'hill'] },
  { id: 'shopper', label: 'Curious shopper', social: 1.1, hunger: 1, energy: 1, prefers: ['shop', 'market', 'square'] },
];

export const CHARACTER_MODELS = [
  'character-female-a', 'character-female-b', 'character-female-c', 'character-female-d', 'character-female-e', 'character-female-f',
  'character-male-a', 'character-male-b', 'character-male-c', 'character-male-d', 'character-male-e', 'character-male-f', 'character-worker',
];

export const CHATTER = ['hello!', 'nice weather', '😊', 'coffee?', 'good work today', '🍜!', 'haha', 'right?', '🌸', 'read anything good?', 'see you!', '🚃 late again', '…really?', 'thanks!',
  'no way!', 'makes sense', '🐟 look, koi!', 'catch you later', '🎶', 'amazing!', '👀', 'wait, what?', 'how have you been?', 'love this town'];
// context-flavoured small talk (picked by time of day / weather)
export const CHATTER_BY = {
  morning: ['good morning!', '☀ lovely morning', '☕ first one', 'so sleepy…', '🥐?', 'early train?'],
  noon: ['🍱 lunch?', "I'm starving", '🍙!', 'what a nice day'],
  evening: ['long day, huh?', '🍻 later?', 'finally done', '🌇 pretty sunset', 'izakaya tonight?'],
  night: ['good night', '🌙', 'see you tomorrow', 'so late!'],
  rain: ['☔ ugh, rain', 'raining again…', '🌧 again', 'got an umbrella?', "I'm soaked"],
  kids: ['tag, you\'re it!', '⚽ pass!', 'race you!', 'recess!!', '🍙 snack?', 'my turn!', 'look, a bug!', 'homework…', '🎒', 'hehe'],
  teen: ['so much homework', 'beach later?', '📱 did you see?', 'ugh, maths', 'club after school?', '🎧'],
  shift: ['busy day', 'break time', '☕ need one', 'nearly done', 'quiet shift', 'see you tomorrow'],
  work: ['📈 ship it', 'meeting?', '🔧 almost there', 'deadline…', '✅ done!', 'PR review?'],
};
