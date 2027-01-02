// core/placekey.mjs: the one place-name normaliser every subsystem shares.
//
// The same place reaches the life under several spellings: an option id ('cafe:Kissa Komorebi', 'visit:naruto_watch'),
// the body's activityStart place ('Kissa Komorebi'), a memory cue ('place:kissa komorebi'), a curiosity-map key. Psyche
// familiarity, memory cues and the wander map must agree on what counts as "the same place", or a place he goes to every
// day keeps looking new (and a new one old). placeKey() is that agreement: case- and accent-folded, typographic quotes
// and dashes made plain, whitespace collapsed, and a leading option kind ('eat:', 'visit:', …) dropped. It matches the
// memory module's norm() (memory/text.mjs) on plain names, so 'place:' cue keys line up with it.
//
// actKey(kind, place) is the familiarity token of doing something somewhere: the body's goal kinds and the option kinds
// that mean the same act share one name (a building visit is 'stroll' to the body and 'visit' to the Mind).

const KIND_PREFIX = /^(eat|cafe|shop|visit|yatai|gym|library|konbini|park|river|garden|square|bench|shrine|beach|stroll|walk|explore):\s*/i;
const KIND_ALIAS = { stroll: 'visit', dropby: 'visit', explore: 'visit', makanai: 'eat', snack: 'eat', konbini: 'eat' };

/** A place name (or an option id naming one) → its shared key; '' for nothing. */
export function placeKey(s) {
  if (s == null) return '';
  let x = String(s).trim();
  if (!x) return '';
  x = x.replace(KIND_PREFIX, '');
  return x.normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’ʼ]/g, "'").replace(/[“”"]/g, '').replace(/[‐‑‒–—]/g, '-')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The act's kind as familiarity counts it (the body's 'stroll' and the Mind's 'visit' are one act). */
export function kindKey(k) { const s = String(k || '').split(':')[0]; return KIND_ALIAS[s] || s; }

/** 'act:<kind>@<place>' with both parts normalised ('-' when the act has no place). */
export function actKey(kind, place) { return `act:${kindKey(kind) || '-'}@${placeKey(place) || '-'}`; }

/** Re-key an old familiarity token ('act:stroll@Naruto_Watch', 'place:Kissa Komorebi') to the shared form. */
export function rekeyToken(tok) {
  const s = String(tok || '');
  if (s.startsWith('act:')) { const at = s.indexOf('@'); if (at < 0) return s; return actKey(s.slice(4, at), s.slice(at + 1) === '-' ? '' : s.slice(at + 1)); }
  if (s.startsWith('place:')) { const k = placeKey(s.slice(6)); return k ? `place:${k}` : s; }
  return s;
}
