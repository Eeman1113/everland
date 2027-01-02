// wander/ideas.mjs: the words of an idea — deterministic, first person, templated (no LLM).
// Every name in an idea comes from the registry (people) or the town (places, buildings, stops, recipes): the caller
// passes only those. The template is picked with the seeded rng, keyed by the idea id.

const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());
const shortName = (n) => (/^(Mr|Mrs|Ms|Dr)\./.test(String(n)) ? String(n) : String(n || '').split(' ')[0]);
const quoted = (n) => `"${n}"`;   // a building's name is a project's name: always in quotes, like the body's "looks around" lines

/** When he might do it, from the clock and his days off: 'later today' | 'tomorrow, on my day off' | … */
export function whenPhrase(hour, workdayTomorrow, workdayToday) {
  if (hour < 15 && !workdayToday) return 'later today';
  if (hour < 12) return 'after my shift';
  if (!workdayTomorrow) return 'tomorrow, on my day off';
  return hour >= 18 ? 'one of these evenings' : 'this evening';
}

/** The opening that names what set the thought off (only things he perceived). */
export function causePhrase(c) {
  if (!c) return '';
  if (c.kind === 'dream') return c.about ? `That dream about ${c.about === 'home' ? 'home' : shortName(c.about)} is still with me` : 'Last night\'s dream is still with me';
  if (c.kind === 'recall') return 'Something from back then came back to me';
  if (c.kind === 'passing') return c.idle === 'walk' ? 'Walking past' : c.idle === 'scooter' ? 'Riding past on the scooter' : 'Going past on the tram';
  if (c.kind === 'here' && c.place) {
    const p = String(c.place), m = p.match(/^a (bench|street-food stall) \((.+)\)$/);
    if (p === 'home') return 'Sitting here at home';
    if (m) return m[1] === 'bench' ? `Sitting on a bench in ${m[2]}` : `At a street-food stall in ${m[2]}`;
    return /^the /i.test(p) ? `Sitting here by ${p}` : `Sitting here at ${p}`;
  }
  if (c.kind === 'lonely') return 'It has been quiet';
  if (c.kind === 'bored') return 'Same days, one after another';
  return '';
}

const T = {
  building: [
    (x) => `I must have passed ${quoted(x.name)} a hundred times and never once looked inside. ${cap(x.when)}, maybe.`,
    (x) => `${x.cause ? `${x.cause}, and` : 'And'} I wondered what ${quoted(x.name)} even is. I could go and have a look ${x.when}.`,
    (x) => `I've never been to ${quoted(x.name)}${x.district ? ` in ${x.district}` : ''}. I could take a look ${x.when}.`,
  ],
  revisit: [
    (x) => `I haven't been to ${quoted(x.name)} in a long while. I could go ${x.when}.`,
    (x) => `${x.cause ? `${x.cause}. ` : ''}I could go back to ${quoted(x.name)} ${x.when}; it's been ages.`,
  ],
  eat: [
    (x) => `I've never eaten at ${x.name}. I could try it ${x.when}.`,
    (x) => `${x.cause ? `${x.cause}. ` : ''}What's it like, ${x.name}? I could have a meal there ${x.when}.`,
  ],
  cafe: [
    (x) => `I could have a coffee at ${x.name} ${x.when} — I've never sat in there.`,
    (x) => `${x.cause ? `${x.cause}. ` : ''}${x.name}, ${x.when}: a coffee somewhere new.`,
  ],
  shop: [(x) => `I could look in at ${x.name} ${x.when}; I never have.`],
  spot: [
    (x) => `I could sit at ${x.name} for a while ${x.when}. I never stop there.`,
    (x) => `${x.cause ? `${x.cause}. ` : ''}${cap(x.name)} — I could walk that way ${x.when}.`,
  ],
  extra: [(x) => `I could go to ${x.name} ${x.when}. ${x.known ? 'It has been a while.' : 'I have never been in.'}`],
  stop: [
    (x) => `I've gone past ${x.name} on the tram so many times and never got off. ${cap(x.when)} I could, and look at ${quoted(x.near)}.`,
    (x) => `Next time the tram stops at ${x.name}, I could get off and see ${quoted(x.near)}.`,
  ],
  call: [
    (x) => `${x.cause ? `${x.cause}, and ` : ''}${shortName(x.person)} has been on my mind. I could give them a ring ${x.when}.`,
    (x) => `I could call ${shortName(x.person)} ${x.when}. It has been a while.`,
  ],
  message: [(x) => `I could send ${shortName(x.person)} a message ${x.when}, just to say hello.`],
  dropby: [(x) => `I could drop by ${shortName(x.person)}'s ${x.when}.`],
  workplace: [
    (x) => `I could look in at ${quoted(x.name)} ${x.when} — ${shortName(x.person)} works there; we've only talked once or twice.`,
    (x) => `${shortName(x.person)} works at ${quoted(x.name)}. I could drop in ${x.when} and say hello properly.`,
  ],
  cook: [
    (x) => `I've never made ${x.name} myself. I could try it ${x.when}.`,
    (x) => `${x.cause ? `${x.cause}. ` : ''}${cap(x.name)} — I could cook that ${x.when}, for a change.`,
  ],
};

/** The idea's words. shape: 'building' | 'revisit' | 'eat' | … (see T). rngPick(arr, ...key). */
export function ideaText(shape, x, rngPick, key) {
  const list = T[shape] || T.building;
  const fn = rngPick(list, 'wander', 'ideaText', key) || list[0];
  return String(fn(x)).replace(/\s+/g, ' ').replace(/^, /, '').trim();
}

/** The short label the option list shows for an idea's option. */
export function ideaLabel(shape, x) {
  switch (shape) {
    case 'eat': return `Try a meal at ${x.name} (an idea I had)`;
    case 'cafe': return `Coffee at ${x.name}, somewhere new (an idea I had)`;
    case 'spot': return `Sit at ${x.name} for a while (an idea I had)`;
    case 'stop': return `Look around "${x.near}" by ${x.name} stop (an idea I had)`;
    case 'workplace': return `Look in at "${x.name}", where ${shortName(x.person)} works (an idea I had)`;
    case 'revisit': return `Go back to "${x.name}" (an idea I had)`;
    default: return `Look around "${x.name}" (an idea I had)`;
  }
}
export { shortName };
