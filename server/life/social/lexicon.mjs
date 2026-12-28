// social/lexicon.mjs: the words that make a plan in his conversations (deterministic pattern pass).
// Patterns were written against the real transcripts in log.txt ("coffee after we close", "takoyaki at 19:00",
// "meet by the back door", "still on for the yatai later?").

export const ACTIVITIES = [
  // key, pattern, default minutes, outdoor?, default place kind, label
  { key: 'takoyaki', rx: /takoyaki/i, minutes: 90, outdoor: false, place: 'yatai', label: 'takoyaki' },
  { key: 'coffee', rx: /\b(coffee|a (quick )?black|latte|kissa|caf[eé])\b/i, minutes: 35, outdoor: false, place: 'cafe', label: 'coffee' },
  { key: 'tea', rx: /\btea\b/i, minutes: 40, outdoor: false, place: 'cafe', label: 'tea' },
  { key: 'shrine', rx: /\bshrine\b/i, minutes: 60, outdoor: true, place: 'shrine', label: 'a shrine visit' },
  { key: 'hike', rx: /\b(hike|trail)\b/i, minutes: 120, outdoor: true, place: 'shrine', label: 'a hike' },
  { key: 'walk', rx: /\b(walk|stroll)\b/i, minutes: 50, outdoor: true, place: 'river', label: 'a walk' },
  { key: 'drink', rx: /\b(beer|drinks?|sake|izakaya)\b/i, minutes: 90, outdoor: false, place: 'eat', label: 'a drink' },
  { key: 'yatai', rx: /\byatai\b|\bstall\b/i, minutes: 45, outdoor: true, place: 'yatai', label: 'street food' },
  { key: 'meal', rx: /\b(bite|bowl|lunch|dinner|ramen|yakisoba|pizza|eat(?! well)|food)\b/i, minutes: 50, outdoor: false, place: 'eat', label: 'a bite to eat' },
];
export const ACT_RX = new RegExp(ACTIVITIES.map((a) => a.rx.source).join('|'), 'i');

export const PROPOSE_RX = /\b(let'?s|wanna|want to|fancy|how about|up for|still on|shall we|could we|we (could|should|can)|grab|meet|join me|come by|you in|you grabbing|maybe we|put me down|on for)\b|\?\s*(yo)?\s*$/i;
export const ACCEPT_RX = /\b(sure|yeah|yes|yep|ok(ay)?|sounds (good|great|perfect|cool)|i'?m in|deal|see you|will do|let'?s (do|go|hit|grab|meet)|count me in|i'?ll be (there|ready)|absolutely|of course|perfect|bring the|i'?ll bring)\b/i;
export const REFUSE_RX = /\b(can'?t|cannot|not today|maybe (another|next)|i'?m busy|rain check|another time|sorry,? (i|no)|no thanks|pass on)\b/i;

/** Time phrases → a resolver key; order matters (most specific first). */
export const WHEN_PATTERNS = [
  { key: 'clock', rx: /\b(?:at|by|around|say)?\s*(\d{1,2}):(\d{2})\b/i },
  { key: 'clockH', rx: /\b(?:at|around|by)\s+(\d{1,2})\s*(am|pm|o'?clock)?\b/i },
  { key: 'afterClose', rx: /\bafter (we close|closing|close)\b/i },
  { key: 'afterShift', rx: /\bafter (the |my |your |our )?(shift|work)\b|\bwhen we'?re (done|off)\b/i },
  { key: 'afterRush', rx: /\bafter the (lunch )?rush\b/i },
  { key: 'beforeRush', rx: /\bbefore the (lunch )?rush\b/i },
  { key: 'afterLunch', rx: /\bafter lunch\b/i },
  { key: 'tonight', rx: /\b(tonight|this evening)\b/i },
  { key: 'later', rx: /\blater\b/i },
];
export const DAY_PATTERNS = [
  { key: 'tomorrow', rx: /\btomorrow\b/i },
  { key: 'today', rx: /\btoday\b/i },
  { key: 'weekend', rx: /\b(this |the )?weekend\b/i },
  { key: 'weekday', rx: /\b(?:on |this |next )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i },
];

/** Place phrases → where. 'home:them' / 'home:me' resolved against the people involved. */
export const PLACE_PATTERNS = [
  { rx: /\b(back door|the counter|the shop|hoshi)\b/i, where: { placeId: 'eat:Ramen Hoshi' } },
  { rx: /\b(komorebi|the kissa)\b/i, where: { placeId: 'cafe:Kissa Komorebi' } },
  { rx: /\b(izakaya|tsuki)\b/i, where: { placeId: 'eat:Izakaya Tsuki' } },
  { rx: /\b(takoyaki (stand|stall|cart)|the yatai|corner stall|the stall)\b/i, where: { kind: 'yatai' } },
  { rx: /\b(by the river|the river|riverside)\b/i, where: { kind: 'river' } },
  { rx: /\bshrine\b/i, where: { kind: 'shrine' } },
  { rx: /\b(the beach|the sea)\b/i, where: { kind: 'beach' } },
  { rx: /\b(my place|come over|at mine)\b/i, where: { home: 'speaker' } },
  { rx: /\b(your place|at yours)\b/i, where: { home: 'listener' } },
];
/** "I'll bring the X" on both sides means a home party at the host who brings the main dish. */
export const BRING_RX = /\bi'?ll bring (the |some )?([a-z]+)/i;

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
