// The friends of everland: one entry per friend, read off their photo.
//   body / head   base Kenney models (shared skeleton: any head fits any body)
//   parts         { body|head: { 'cell' | 'cell@bone': role } }   cells as `col,row` of the 16×4 palette grid,
//                 bones torso · arm · leg · head (see scripts/friends/cells.mjs for each model's table)
//   colors        role → #rrggbb
//   glasses       rim-only frames { t: rim thickness, d: depth, w/h: lens size } (see-through lenses; role "rim")
//   boxes         extra geometry: { mesh, joint, at:[x,y,z], size:[x,y,z], role, cell }  (bind-pose metres, +z = forward)
//   size          height factor (1 = the town's usual)

// a French cut: moustache joined around the mouth to a short chin beard, cheeks clean (same plate trick as BEARD)
const FRENCH_CUT = [
  { mesh: 'head', joint: 'head', at: [0, 0.437, 0.1592], size: [0.12, 0.014, 0.0006], role: 'beard', cell: '7,3' },     // moustache
  { mesh: 'head', joint: 'head', at: [0.066, 0.414, 0.1592], size: [0.014, 0.05, 0.0006], role: 'beard', cell: '7,3' },  // down the sides of the mouth
  { mesh: 'head', joint: 'head', at: [-0.066, 0.414, 0.1592], size: [0.014, 0.05, 0.0006], role: 'beard', cell: '7,3' },
  { mesh: 'head', joint: 'head', at: [0, 0.369, 0.1592], size: [0.146, 0.052, 0.0006], role: 'beard', cell: '7,3' },     // chin
  { mesh: 'head', joint: 'head', at: [0, 0.344, 0.13], size: [0.11, 0.022, 0.06], role: 'beard', cell: '7,3' },          // a little point under the chin
];
// a big curly mop: irregular curl blocks over the top, front and sides of a full head of hair (character-male-a)
const CURLS = [
  [0, 0.69, 0.02, 0.30, 0.05, 0.30], [-0.10, 0.705, 0.08, 0.09, 0.05, 0.09], [0.09, 0.71, -0.03, 0.10, 0.05, 0.10], [0.0, 0.715, -0.11, 0.11, 0.04, 0.08],
  [-0.06, 0.70, -0.06, 0.08, 0.06, 0.08], [0.11, 0.70, 0.10, 0.07, 0.04, 0.07],
  [0.0, 0.655, 0.178, 0.30, 0.05, 0.03], [-0.11, 0.625, 0.176, 0.07, 0.04, 0.025], [0.12, 0.63, 0.176, 0.06, 0.035, 0.025],   // fringe curls
  [0.184, 0.58, 0.0, 0.03, 0.17, 0.30], [-0.184, 0.58, 0.0, 0.03, 0.17, 0.30], [0.188, 0.50, -0.06, 0.03, 0.08, 0.16], [-0.188, 0.50, -0.06, 0.03, 0.08, 0.16], // sides
  [0.0, 0.58, -0.186, 0.30, 0.17, 0.03], [0.06, 0.48, -0.188, 0.12, 0.07, 0.03],                                             // back
].map(([x, y, z, sx, sy, sz]) => ({ mesh: 'head', joint: 'head', at: [x, y, z], size: [sx, sy, sz], role: 'hair', cell: '7,3' }));

// shared part tables of the base models used here
// a short beard, stubble-length: a plate just behind the mouth (the face's features sit at z 0.160) + sideburns
const BEARD = [
  { mesh: 'head', joint: 'head', at: [0, 0.371, 0.1592], size: [0.33, 0.056, 0.0006], role: 'beard', cell: '7,3' },     // jaw & chin
  { mesh: 'head', joint: 'head', at: [0, 0.437, 0.1592], size: [0.10, 0.012, 0.0006], role: 'beard', cell: '7,3' },     // moustache
  { mesh: 'head', joint: 'head', at: [0.153, 0.425, 0.1592], size: [0.024, 0.07, 0.0006], role: 'beard', cell: '7,3' }, // sideburns
  { mesh: 'head', joint: 'head', at: [-0.153, 0.425, 0.1592], size: [0.024, 0.07, 0.0006], role: 'beard', cell: '7,3' },
];
const MALE_A_BODY = { '1,1@leg': 'pants', '3,2@leg': 'pants', '1,3@leg': 'shoes', '15,3@leg': 'soles', '2,2@torso': 'skin', '1,2@torso': 'shirt', '9,2@torso': 'shirt', '9,2@arm': 'sleeves', '3,2@arm': 'skin' };
const MALE_D_BODY = { '7,3@leg': 'pants', '7,3@torso': 'shirt', '7,3@arm': 'sleeves', '5,2@arm': 'skin', '15,3@arm': 'cuffs', '15,3@torso': 'collar', '15,2@torso': 'placket' };
const FEMALE_B_BODY = { '5,1@leg': 'pants', '5,1@torso': 'waist', '7,3@leg': 'shoes', '15,3@leg': 'soles', '5,2@torso': 'midriff', '5,2@arm': 'skin', '4,2@torso': 'skin', '1,3@arm': 'sleeves', '1,3@torso': 'top' };
const FEMALE_E_BODY = { '7,3@leg': 'pants', '15,3@leg': 'soles', '15,3@torso': 'top', '15,3@arm': 'sleeves', '5,3@leg': 'shoes', '5,3@torso': 'inner', '1,2@torso': 'necklace', '1,1@arm': 'skin' };

export const FRIENDS = [
  {
    name: 'Eeman Majumder', slug: 'eeman-majumder', gender: 'male', size: 1.0, occupation: 'Lead AI/ML Engineer',
    // the maker: a big curly black mop, thin silver-wire glasses, a French cut, black tee
    body: 'character-male-a', head: 'character-male-a',
    glasses: { t: 0.006, d: 0.005, w: 0.104, h: 0.09 },
    parts: { body: MALE_A_BODY, head: { '7,3': 'hair', '3,2': 'skin' } },
    colors: { skin: '#a96f4b', hair: '#18130f', beard: '#1f1813', rim: '#b8bcc4', shirt: '#1d1d21', sleeves: '#1d1d21', pants: '#2c3243', shoes: '#ecebe6', soles: '#c9c4ba' },
    boxes: [...CURLS, ...FRENCH_CUT],
  },
  {
    name: 'Aditya Vijayraj', slug: 'aditya-vijayraj', gender: 'male', size: 1.0, occupation: 'Architect',
    // voluminous black quiff, thin gold-wire glasses, short beard, charcoal tee
    body: 'character-male-a', head: 'character-male-a',
    parts: { body: MALE_A_BODY, head: { '7,3': 'hair', '3,2': 'skin' } },
    colors: { skin: '#b5774f', hair: '#1f1916', beard: '#3b2a21', rim: '#c9a85e', shirt: '#55555c', sleeves: '#55555c', pants: '#2f3a52', shoes: '#ecebe6', soles: '#c9c4ba' },
    boxes: [
      ...BEARD,
    ],
    glasses: { t: 0.0065, d: 0.005 },  // thin gold wire
  },
  {
    name: 'Anshika Bharadwaj', slug: 'anshika-bharadwaj', gender: 'female', size: 0.97, occupation: 'Software Engineer',
    // shoulder-length wavy black hair, white crop tee, charcoal wide joggers, pink tote on the shoulder
    body: 'character-female-b', head: 'character-female-f',
    parts: { body: FEMALE_B_BODY, head: { '5,2': 'skin', '3,2': 'hair', '1,2': 'hair', '5,1': 'skin' } },
    colors: { skin: '#c08860', hair: '#1c1614', top: '#f2efe8', sleeves: '#f2efe8', midriff: '#c08860', waist: '#3b3e47', pants: '#3b3e47', shoes: '#ecebe6', soles: '#cfcac0', tote: '#e5407f', strap: '#c9306a' },
    boxes: [
      { mesh: 'body', joint: 'torso', at: [-0.215, 0.215, 0.01], size: [0.05, 0.13, 0.14], role: 'tote', cell: '6,1' },
      { mesh: 'body', joint: 'torso', at: [-0.175, 0.315, 0.01], size: [0.03, 0.08, 0.025], role: 'strap', cell: '6,1' },
    ],
  },
  {
    name: 'Divija Joshi', slug: 'divija-joshi', gender: 'female', size: 0.97, occupation: 'Software Engineer',
    // long straight black hair, burgundy off-shoulder top, a fine gold necklace
    body: 'character-female-e', head: 'character-female-e',
    parts: { body: FEMALE_E_BODY, head: { '7,3': 'hair', '5,2': 'skin' } },
    colors: { skin: '#e0b090', hair: '#17120f', top: '#7d1e30', sleeves: '#7d1e30', inner: '#6f1a2b', necklace: '#7d1e30', pants: '#25222a', shoes: '#25222a', soles: '#3b3740' },
  },
  {
    name: 'Nitin Singh', slug: 'nitin-singh', gender: 'male', size: 1.05, occupation: 'Product Manager',
    // tall and lean, tousled black hair, thin dark-wire glasses, black tee, brown chinos
    body: 'character-male-a', head: 'character-male-e', glasses: { t: 0.0065, d: 0.005 }, // thin dark wire
    parts: { body: MALE_A_BODY, head: { '7,3': 'eyes', '5,2': 'skin', '3,2': 'hair' } },
    colors: { skin: '#c18960', hair: '#1c1714', eyes: '#2a2420', rim: '#34302e', shirt: '#1e1e22', sleeves: '#1e1e22', pants: '#6d5543', shoes: '#3a342f', soles: '#d6d0c6' },
  },
  {
    name: 'Rishit Chug', slug: 'rishit-chug', gender: 'male', size: 1.0, occupation: 'Founding Engineer',
    // curly black hair, thick black rectangular glasses, cream sleeveless tee
    body: 'character-male-a', head: 'character-male-d', glasses: { t: 0.015, d: 0.01, w: 0.104, h: 0.086 }, // thick black acetate
    parts: { body: { ...MALE_A_BODY, '9,2@arm': 'skin' }, head: { '5,2': 'skin', '1,2': 'hair' } },
    colors: { skin: '#d2a07a', hair: '#1b1613', rim: '#141416', shirt: '#ece3cf', pants: '#44464c', shoes: '#ecebe6', soles: '#c9c4ba' },
  },
  {
    name: 'Sakshi Sawarkar', slug: 'sakshi-sawarkar', gender: 'female', size: 0.97, occupation: 'Project Manager',
    // very long dark-brown hair, fitted blue tee, light-wash jeans
    body: 'character-female-b', head: 'character-female-e',
    parts: { body: FEMALE_B_BODY, head: { '7,3': 'hair', '5,2': 'skin' } },
    colors: { skin: '#c58c64', hair: '#2a1e18', top: '#5c8fd0', sleeves: '#5c8fd0', midriff: '#5c8fd0', waist: '#9fb7d6', pants: '#9fb7d6', shoes: '#ecebe6', soles: '#cfcac0' },
  },
  {
    name: 'Sourav Dutta', slug: 'sourav-dutta', gender: 'male', size: 1.02, occupation: 'Software Engineer',
    // shaggy black hair with a fringe, grey-and-white checked shirt, dark trousers
    body: 'character-male-d', head: 'character-male-f',
    parts: { body: MALE_D_BODY, head: { '7,3': 'hair', '1,2': 'skin' } },
    colors: { skin: '#c48c66', hair: '#1a1513', shirt: 'check:#e4e7eb:#8f98a6:6', sleeves: 'check:#e4e7eb:#8f98a6:6', cuffs: '#d9dde3', collar: '#e9ebee', placket: '#e9ebee', pants: '#2e3240' },
  },
];
