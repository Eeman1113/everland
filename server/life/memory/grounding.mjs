// The grounding gate v2 (PERSISTENT_LIFE_PLAN §9.4): nothing invented, and never make correct text wrong.
//
// A hybrid:
//  1. A deterministic pass. It extracts candidate claims with high recall but gives only CERTAIN verdicts, which are
//     the only ones it may act on by itself:
//       · exact matches: registry people (names, aliases, registry relations such as "Omar Takahashi's mother"),
//         places, buildings, shops, stops and districts. Places are matched first, so "Hana Florist" is never a person;
//       · ledger arithmetic for an amount with an explicit period ("¥8,280 this week");
//       · dated contradictions: a book finished again (the first finish is a dated fact);
//       · computed facts: his age, how long he has lived in Everland, a day number in the future;
//       · structural: a people[] entry not in the registry cannot create a person (→ proposeNewPerson), and a
//         people[] entry whose key names someone else keeps that person's name.
//     Everything else (an unknown capitalised name, a stranger who shares a given name with a friend, a misspelt
//     place, an implicit amount, "talked with X" with no record, a past tense about tomorrow) becomes a CANDIDATE.
//  2. LLM adjudication of the candidates: one batched call per checked output (buildRequest / parseVerdicts). The
//     verdicts are validated hard: a fix must be an option the gate offered or a registry name of the same kind;
//     confidence < 0.7 → recorded, not acted on.
//  3. With no verdict (budget refused, model failed, not asked yet) a candidate is recorded as 'unverified' and the
//     text is left exactly as written. No hedge, no rename.
//
//   const gate = createGrounding(sources, { name })
//   gate.check(input, ctx, verdictOf?) → { ok, accepted[], rewritten, rejected[], unverified[], candidates[], proposals[], completions[], changes }
//   gate.buildRequest(candidates, ctx) → { messages, items } | null      gate.parseVerdicts(json, items) → Map(ckey → verdict)
//
// sources (all optional):
//   people() → [{ id?, name, aliases?, known?, talks?, info?, relation?, relativeOf? }]   places() → [{ name, aliases? }]
//   relativeOf(ownerName, relation) → person | null        isCommon(word) → bool (a word he writes in lower case)
//   ledger(fromT, toT) → { earned, spent, rent? }           happened({ person, fromT, toT }) → bool | null
//   peopleMet(fromT, toT) → [names]                         finished(title) → { day, ymd } | null
//   purchases(fromT, toT), owned(), goalProgress(text), met(name, sinceT), age(t), livedSince(),
//   todayRange(t), weekRange(t), monthRange(t), personById(id) → { name } | null
//   repairs(item) → { id, name, broken: { what, since } | null, lastBreakT, fixes: [{ t, what, by (person id), fixed }] } | null
//                   (the possession's own history: every repair or help it has had goes through it)
//   deeds(sentence, ctx) → [{ type, span, index, kind: 'by'|'and'|'thanks', ok | invented, reason }]   (social's action
//                   registry: something brought, lent, helped with, a visit, a call, a treat — judged against the deeds
//                   on record; these things only ever happen through the registry, so no record means it did not happen)
//   billPayments(fromT, toT) → { covered, list: [{ t, what }] } | null   (the economy's ledger: every bill paid)
import { norm, nameSim, sentences, yenFmt, clip, fnv } from './text.mjs';
import { duration } from './dates.mjs';

export const KINDS = ['person', 'relative', 'place', 'building', 'thing', 'concept', 'title', 'money', 'event', 'completion'];
export const VERDICTS = ['grounded', 'misnamed', 'invented', 'unverifiable'];
export const MIN_CONFIDENCE = 0.7;
/**
 * What the adjudicator may decide, per kind of candidate. 'invented' means the claim CONTRADICTS a provided fact; a
 * missing record is never a contradiction. Classes not listed here are never sent: they are recorded 'unverified'
 * at once (private or unrecordable acts, absence of a record, ambiguous references).
 *   act: 'fix' (replace the span with the single offered option) · 'hedge' (person not in the registry at all) · 'record'
 */
export const POLICY = {
  'unknown-person': { invented: 'hedge' },
  'typo': { misnamed: 'fix' },
  'place-typo': { misnamed: 'fix' },
  'unknown-place': { invented: 'record' },
  'tense-tomorrow': { misnamed: 'fix' },
  'purchase-unrecorded': { invented: 'record' },
};
const policyOf = (cls) => POLICY[String(cls || '').split(':')[0]] || null;

const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const DAYS = 'Monday Tuesday Wednesday Thursday Friday Saturday Sunday Mon Tue Wed Thu Fri Sat Sun'.split(' ');
// function words and calendar words that start or end a capitalised run but are never a name
const NOT_NAME = new Set([...MONTHS, ...DAYS, 'I', 'Today', 'Tomorrow', 'Tonight', 'Yesterday', 'The', 'This', 'That', 'These', 'Those', 'My', 'Our', 'His', 'Her', 'Their', 'It',
  'A', 'An', 'And', 'But', 'So', 'Or', 'Yo', 'Ne', 'Oh', 'Hey', 'Yeah', 'Thanks', 'Sure', 'Okay', 'OK', 'When', 'While', 'Once', 'If', 'Even', 'Just', 'Now', 'Here',
  'There', 'Not', 'No', 'Yes', 'What', 'Who', 'How', 'Why', 'Where', 'After', 'Before', 'Still', 'Maybe', 'Then', 'Every', 'Each', 'Lying', 'Between', 'From', 'On', 'In',
  'At', 'As', 'By', 'For', 'With', 'Without', 'During', 'Despite', 'Although', 'Though', 'Because', 'Since', 'Until', 'Some', 'Most', 'Many', 'All', 'Both', 'Another',
  'One', 'Two', 'Three', 'Japanese', 'English', 'Everland', 'Nagoya', 'Japan', 'Tokyo', 'Osaka', 'God', 'New', 'Year', 'Obon', 'Golden', 'Week', 'Christmas', 'Hanami']);
// the real world: authors and musicians on records and books are not people in his life
const CULTURE = /\b(record|album|vinyl|jazz|song|track|tune|melody|hum\w*|novel|book|pages?|prose|kanji|author|writer|trumpet|sax\w*|piano|playing on|listen\w* to|read(?:ing)?)\b/i;
const REAL_WORLD = new Set(['Murakami', 'Haruki', 'Miles', 'Davis', 'Coltrane', 'Monk', 'Basie', 'Ellington', 'Natsume', 'Soseki', 'Kawabata', 'Mishima', 'Ozu', 'Kurosawa']);
// compact fallback list of common nouns (his own corpus supplies the rest through isCommon)
const COMMON = new Set(('rituals ritual broth savings saving reflections reflection budget rest steam public general quiet nights night moments moment rain ramen routine '
  + 'rhythm rhythms kitchen counter shift shifts work labor labour days day week weeks month months year life chapter memories memory comfort calm peace pride hope '
  + 'napkins napkin triangles tea coffee noodles bowls bowl soup miso yuzu fish market river park beach shrine tram station home bed sleep dreams dream gold light '
  + 'sunset sunrise sky clouds cloud wind storm snow heat cold winter spring summer autumn fall morning evening afternoon money yen fund scooter bike book pages '
  + 'grind pause pauses anchors anchor steps habits habit patience balance focus fatigue hunger health recovery change changes friends friend family town street '
  + 'streets shop shops cafe café library hospital museum university campus tea lounge reading notes note stretch season seasons hours hour time small things '
  + 'simple pleasures laughter warmth kindness silence solitude stillness motion cycle cycles routines labors rains storms').split(' '));
const STRONG_BEFORE = /\b(with|told|asked|thanked|helped|met|called|texted|visited|invited|joined|hugged|messaged|phoned|greeted|waved at|saw)\s+$/i;
const SPEECH_AFTER = /^\s+(?:said|says|sent|passed|gave|told|asked|smiled|laughed|nodded|handed|brought|called|texted|waved|replied|grinned|came by|stopped by|dropped by|offered|promised|invited|joked|whispered|sighed|shrugged|winked|frowned|cried)\b/;
const REL_WORDS = 'mother|mom|mum|father|dad|sister|brother|wife|husband|son|daughter|boss|friend|landlord|landlady|grandmother|grandma|grandfather|grandpa|aunt|uncle|cousin|partner|girlfriend|boyfriend|niece|nephew|kids|kid|children|family|parents|neighbour|neighbor|colleague|coworker|co-worker';
const REL_NORM = { mom: 'mother', mum: 'mother', dad: 'father', grandma: 'grandmother', grandpa: 'grandfather', kid: 'child', kids: 'children', neighbor: 'neighbour', coworker: 'colleague', 'co-worker': 'colleague' };
const DURABLE = /^(scooter|bike|bicycle|moped|phone|radio|record player|turntable|guitar|camera|tv|television|fridge|kotatsu|futon|watch|laptop|car|helmet)$/i;
const TEXT_FIELDS = new Set(['journal', 'day_summary', 'story', 'tomorrow', 'summary', 'thought', 'say', 'focus', 'lately', 'text', 'notes']);
const NO_SCAN = new Set(['title']);
// claims that a possession was repaired: "Omar fixed my scooter (chain)", "thanks again for fixing the scooter", "I
// tightened the scooter chain", "the scooter's fixed / back on the road" (checked against the possession's history)
const FIXABLE = '(?:(?:my|the|his|your|that)\\s+)?(?:(?:old|broken|busted|poor|beat-up|rusty)\\s+)?(scooter(?:\'s)?(?:\\s+(?:chain|engine|tyre|tire|brakes?))?|chain|moped|bike)';
const FIX_VERB = '(?:fixed|repaired|mended|patched(?: up)?|sorted(?: out)?|tightened|adjusted|got (?:it|\\w+) (?:working|running)|brought (?:back )?(?:to life)?)';
const FIX_BY_RX = new RegExp(`\\b([A-Z][a-zōūāēī]+(?:\\s[A-Z][a-zōūāēī]+)?|I|he|she|they|we|you)(?:\\s+(?:has|had|have)|['’]s|['’]ve)?\\s+(?:been\\s+)?(?:finally\\s+|already\\s+|just\\s+)?(${FIX_VERB}|fixing|repairing|walked)\\s+${FIXABLE}(?:\\s+chain)?\\b`);
const FIX_AND_RX = new RegExp(`\\b([A-Z][a-zōūāēī]+)\\b[^.!?]{0,60}?\\b(?:and|then|who)\\s+(?:finally\\s+|also\\s+)?(${FIX_VERB})\\s+${FIXABLE}\\b`);
const FIX_THANKS_RX = new RegExp(`\\b(?:thanks?|thank you|grateful)(?:\\s+again)?\\s+for\\s+(?:[^.!?]{0,40}?\\s+and\\s+)?(?:fixing|repairing|mending|patching|sorting(?: out)?|tightening|having my back with|helping (?:me )?with|(?:the|that) help with)\\s+${FIXABLE}\\b`, 'i');
const FIX_STATE_RX = new RegExp(`\\b${FIXABLE}(?:\\s+(?:is|was|got|has been)|['’]s)?\\s*(?:finally\\s+|now\\s+)?(fixed|repaired|working again|running again|back on the road|sorted|good as new)\\b|\\bwith\\s+the\\s+scooter\\s+back on the road\\b|\\bthe\\s+scooter\\s+(?:that\\s+)?([A-Z][a-z]+)\\s+fixed\\b`, 'i');
const NOT_BEFORE_RX = /\b(will|going to|gonna|'ll|plan(?:s|ning)? to|want(?:s|ed)? to|offer(?:ed|s)? to|promised to|hope|hopefully|maybe|if|needs? to|should|could|would|can|might|not|never|didn't|hasn't|haven't|wasn't|isn't)\s+(?:\w+\s+){0,3}$/i;
const NOT_AFTER_RX = /^[^.!?]{0,20}\b(tomorrow|soon|later|next week|yet|someday|one day)\b/i;
const BILL_RX = /\bI\s+(?:finally\s+|just\s+|already\s+)?paid\s+(?:off\s+)?(?:the|my|that|this month['’]s)\s+(?:(electric(?:ity)?|gas|water|phone|nhi|health insurance|insurance|power|utility|utilities)\s+)?(bill|bills|slip)\b/i;
const BUY_RX = /\b(?:bought|purchased|paid for)\s+(?:my|a|an|the|our)\s+(?:new\s+)?([a-z][a-z-]{2,20}(?:\s(?!for\b|at\b|from\b|today\b|with\b|and\b|this\b|last\b)[a-z-]{3,20})?)(?:\s+for\s+¥\s?([\d,]+))?/i; // a title names a period: never scanned for claims

export function createGrounding(sources = {}, { name = 'Takeshi Moriyama' } = {}) {
  const S = sources;
  const self = norm(name), selfGiven = self.split(' ')[0];

  // ------------------------------------------------------------ world views (rebuilt per check: cheap)
  function registry() {
    const list = (safe(() => S.people?.()) || []).filter((p) => p?.name);
    const byFull = new Map(), byGiven = new Map(), byFamily = new Map(), alias = new Map(), byId = new Map();
    for (const p of list) {
      const n = norm(p.name); if (!byFull.has(n)) byFull.set(n, p);
      if (p.id) byId.set(p.id, p);
      const parts = n.replace(/^(mr|mrs|ms|dr)\.?\s+/, '').split(/\s+/);
      if (!/^(mr|mrs|ms|dr)\.?\s/.test(n) && parts[0]) (byGiven.get(parts[0]) || byGiven.set(parts[0], []).get(parts[0])).push(p);
      if (parts.length > 1 || /^(mr|mrs|ms|dr)\.?\s/.test(n)) (byFamily.get(parts.at(-1)) || byFamily.set(parts.at(-1), []).get(parts.at(-1))).push(p);
      for (const a of p.aliases || []) if (a) alias.set(norm(a), p);
    }
    const version = fnv(list.map((p) => `${p.id || ''}:${norm(p.name)}:${(p.aliases || []).map(norm).join('/')}:${p.known ? 1 : 0}`).sort().join('|'));
    return { list, byFull, byGiven, byFamily, alias, byId, version };
  }
  function placeIndex() {
    const names = new Map(); // norm name → display name
    for (const p of safe(() => S.places?.()) || []) {
      if (!p?.name) continue;
      const vs = [p.name, ...(p.aliases || [])];
      for (const v of vs) {
        names.set(norm(v), p.name);
        if (/[_-]/.test(v)) names.set(norm(v.replace(/[_-]+/g, ' ')), p.name); // Constitution_of_India → "Constitution of India"
      }
    }
    // longest first, as regexes over normalised text
    const list = [...names.keys()].filter((n) => n.length >= 3).sort((a, b) => b.length - a.length);
    const firsts = new Set([...names.keys()].filter((x) => x.includes(' ')).map((x) => x.split(' ')[0]).filter((w) => w.length > 3));
    return { names, list, firsts };
  }
  const isCommon = (w) => { const n = norm(w); return COMMON.has(n) || COMMON.has(n.replace(/s$/, '')) || !!safe(() => S.isCommon?.(n)); };

  /** Resolve a name → { status: 'ok'|'stranger-samegiven'|'typo'|'stranger'|'unknown'|'self', person?, options? } (never a guess). */
  function resolvePerson(raw, reg, ctx = {}) {
    const titled = /^(mr|mrs|ms|dr)\.?\s/i.test(raw), honor = /-(san|chan|kun|sama|sensei)$/i.test(raw);
    const n = norm(raw).replace(/-(san|chan|kun|sama|sensei)$/, '').replace(/['’]s$/, '');
    const bare = n.replace(/^(mr|mrs|ms|dr)\.?\s+/, '');
    if (!bare || bare === self || bare === selfGiven) return { status: 'self' };
    const present = new Set((ctx.present || []).map(norm));
    const sal = (p) => (p.talks || 0) + (present.has(norm(p.name)) ? 1000 : 0) + (p.known ? 50 : 0);
    if (reg.alias.has(n)) return { status: 'ok', person: reg.alias.get(n) };
    const exact = reg.byFull.get(n) || (titled ? null : reg.byFull.get(bare));
    const parts = bare.split(/\s+/);
    if (exact) {
      if (exact.known !== false || present.has(norm(exact.name)) || safe(() => S.met?.(exact.name, (ctx.t ?? 0) - 24 * 30))) return { status: 'ok', person: exact };
      // a real townsperson he hasn't met lately, sharing a given name with someone he sees every day: ask
      const same = parts.length > 1 ? (reg.byGiven.get(parts[0]) || []).filter((p) => p.known && norm(p.name) !== norm(exact.name)).sort((a, b) => sal(b) - sal(a)) : [];
      if (same.length) return { status: 'stranger-samegiven', person: exact, options: same.slice(0, 2).map((p) => p.name) };
      return { status: 'stranger', person: exact };
    }
    if (parts.length === 1) {
      const cands = [...(reg.byGiven.get(bare) || []), ...(reg.byFamily.get(bare) || [])]; // "Tanaka" may be Mr. Tanaka or Kazuo Tanaka: a valid (ambiguous) reference
      if (cands.length) { const k = cands.filter((p) => p.known).sort((a, b) => sal(b) - sal(a)); return { status: 'ok', person: k[0] || cands[0], ambiguous: cands.length > 1 }; }
    }
    const near = reg.list.filter((p) => nameSim(bare, norm(p.name).replace(/^(mr|mrs|ms|dr)\.?\s+/, '')) >= 0.8).sort((a, b) => sal(b) - sal(a));
    if (near.length === 1) return { status: 'typo', options: [near[0].name], person: near[0] };
    if (near.length > 1) return { status: 'ambiguous', options: near.slice(0, 3).map((p) => p.name) }; // several people it could be: never a rewrite
    return { status: 'unknown' };
  }
  function relativeOf(owner, rel) {
    const r = REL_NORM[rel.toLowerCase()] || rel.toLowerCase();
    return safe(() => S.relativeOf?.(owner, r)) || null;
  }

  // ------------------------------------------------------------ per sentence
  /** Spans of known places in a sentence (normalised offsets equal raw offsets: norm keeps length for ASCII, and we search case-insensitively on the raw). */
  function placeSpans(sen, P) {
    const out = [], low = sameLen(sen);
    if (low.length !== sen.length) return placeSpansSlow(sen, P);
    for (const n of P.list) {
      let i = -1;
      while ((i = low.indexOf(n, i + 1)) !== -1) {
        const a = i, b = i + n.length;
        if ((a > 0 && /[a-z0-9]/.test(low[a - 1])) || (b < low.length && /[a-z0-9]/.test(low[b]))) continue;
        if (out.some(([x, y]) => a < y && b > x)) continue;
        if (!/[A-Z]/.test(sen.slice(a, b)) && !n.includes(' ')) continue; // a one-word place name must be written as a name
        out.push([a, b, P.names.get(n)]);
      }
    }
    return out;
  }
  function placeSpansSlow(sen, P) { // non-ASCII widths: fall back to regex on the raw text
    const out = [];
    for (const n of P.list) {
      const rx = new RegExp(`(?<![\\p{L}\\p{N}])${P.names.get(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu');
      let m; while ((m = rx.exec(sen))) { const a = m.index, b = a + m[0].length; if (!out.some(([x, y]) => a < y && b > x)) out.push([a, b, P.names.get(n)]); }
    }
    return out;
  }
  /** A misspelling of exactly one known place (very close to it, nothing else close, same word count): certain enough
   *  for a rule fix ("Izakaza Tsuki" → Izakaya Tsuki, "Raman Hoshi" → Ramen Hoshi). Anything less clear goes to the model. */
  function certainPlaceTypo(span, P) {
    if (globalThis.process?.env?.GROUND_RULE_TYPOS === '0') return null; // tests that exercise the model path with typos
    const n = norm(span); if (n.length < 6) return null;
    const w = n.split(/\s+/).length;
    const sims = P.list.filter((x) => Math.abs(x.length - n.length) <= 3 && x.split(/\s+/).length === w).map((x) => [x, nameSim(n, x)]).sort((a, b) => b[1] - a[1]);
    if (!sims.length || sims[0][1] < 0.85 || sims[0][0] === n) return null;
    if (sims[1] && sims[1][1] >= 0.75) return null;
    return P.names.get(sims[0][0]) || null;
  }
  function fuzzyPlace(span, P) {
    const n = norm(span); if (n.length < 5) return null;
    let best = null, bs = 0;
    for (const x of P.list) { if (Math.abs(x.length - n.length) > 3) continue; const v = nameSim(n, x); if (v > bs) { bs = v; best = x; } }
    return bs >= 0.82 ? P.names.get(best) : null;
  }

  /** A claim in the sentence that a possession was repaired, judged against its history. → null (no claim) |
   *  { ok, span, note } | { invented, span, index, reason, fix, facts }. Certain only while the thing is broken now and
   *  no fix is recorded since it broke (a missing record of an older repair is never a contradiction). */
  function repairClaim(sen, ctx, reg) {
    let m = FIX_THANKS_RX.exec(sen), fixer = null, kind = 'thanks';
    if (m) fixer = ctx.with ? String(ctx.with) : null;
    else if ((m = FIX_BY_RX.exec(sen))) { kind = 'by'; fixer = m[1]; if (/^(he|she|they|you)$/i.test(fixer)) fixer = ctx.with ? String(ctx.with) : null; if (/^(I|we)$/.test(fixer)) fixer = 'I'; if (m[2] === 'walked' && !/chain|scooter/i.test(m[0])) return null; }
    else if ((m = FIX_AND_RX.exec(sen)) && resolvePerson(m[1], reg, ctx).person) { kind = 'and'; fixer = m[1]; const k = m[0].search(/\b(?:and|then|who)\s+(?:finally\s+|also\s+)?(?:fixed|repaired|mended|patched|sorted|tightened|adjusted|got|brought)\b/); m = Object.assign([m[0].slice(k)], { index: m.index + k }); }
    else if ((m = FIX_STATE_RX.exec(sen))) kind = 'state';
    if (!m) return null;
    // plans, offers, hopes, negations and conditionals are not claims that it happened
    if (NOT_BEFORE_RX.test(sen.slice(Math.max(0, m.index - 40), m.index)) || NOT_AFTER_RX.test(sen.slice(m.index + m[0].length))) return null;
    const rec = safe(() => S.repairs?.('scooter'));
    if (!rec) return null;
    const span = m[0];
    const facts = [];
    if (rec.broken) facts.push(`${rec.name} has been broken (${rec.broken.what}) since game day ${Math.floor(rec.broken.since / 24) + 1}`);
    const fixedSince = (rec.fixes || []).filter((f) => f.fixed && (!rec.lastBreakT || f.t >= rec.lastBreakT));
    let person = null;
    if (fixer && fixer !== 'I') { const r = resolvePerson(fixer, reg, ctx); person = r.person || null; if (r.status === 'self') fixer = 'I'; }
    const byName = (f) => { if (fixer === 'I') return f.by === 'takeshi'; if (!person) return true; const p = safe(() => S.personById?.(f.by)); return !!p && norm(p.name) === norm(person.name); };
    if (!rec.broken) {
      const anyBy = (rec.fixes || []).some((f) => f.fixed && byName(f));
      return { ok: true, span, note: anyBy || !person ? 'a repair on record' : 'not broken now; an older repair may be unrecorded' };
    }
    if (fixedSince.some(byName)) return { ok: true, span, note: 'a repair on record' };
    const who = fixer === 'I' ? 'he' : person?.name || (fixer && !/^(he|she|they|you)$/i.test(fixer) ? fixer : 'anyone');
    return { invented: true, span, index: m.index, kind, subject: kind === 'by' && fixer !== 'I' ? m[1] : null, facts, reason: `${rec.name} is still broken (${rec.broken.what}, since game day ${Math.floor(rec.broken.since / 24) + 1}); no repair by ${who} is recorded`,
      fix: ctx.purpose === 'speech' ? `The scooter's still broken, though.` : 'The scooter is still broken.' };
  }

  function checkText(text, field, ctx, acc) {
    if (typeof text !== 'string' || !text.trim() || NO_SCAN.has(field)) return text;
    const reg = acc.reg, P = acc.places, t = ctx.t ?? 0, speech = ctx.purpose === 'speech';
    const out = [];
    let si = 0;
    for (let sen of sentences(text)) {
      const sIdx = si++;
      let drop = false, hedge = false, cutFin = false, cutBuy = false, replaceSen = null;
      const edits = []; // [start, end, replacement] on the sentence as scanned
      const masks = placeSpans(sen, P);
      for (const [, , pn] of masks) acc.accepted.push({ kind: 'place', field, text: pn, by: 'rule' });
      const masked = (a, b) => masks.some(([x, y]) => a < y && b > x);
      const cand = (c) => {
        const key = `${c.kind}|${norm(c.span)}|${c.cls}`;
        const rec = { kind: c.kind, field, text: c.span, cls: c.cls, key, sentence: clip(sen, 240), options: c.options || [], hint: c.hint || '', facts: c.facts || [], ...(c.nocache ? { nocache: true } : {}) };
        const pol = policyOf(c.cls);
        if (!pol) { acc.unverified.push({ ...rec, reason: c.why || 'not adjudicable from the record' }); return null; } // never asked, never changed
        const v = acc.verdictOf ? acc.verdictOf({ ...rec, span: c.span }) : null;
        const ok = v && validVerdict(v, rec);
        if (!ok || v.verdict === 'unverifiable' || v.verdict === 'grounded' || v.confidence < MIN_CONFIDENCE || !pol[v.verdict]) {
          if (v?.verdict === 'grounded' && ok) acc.accepted.push({ ...rec, by: 'llm', confidence: v.confidence, refersTo: v.refersTo || null });
          else acc.unverified.push({ ...rec, ...(v ? { verdict: v.verdict, confidence: v.confidence, reason: v.reason, by: 'llm' } : {}) });
          if (!v) acc.candidates.push({ ...rec, n: acc.candidates.length + 1, fixable: !!c.options?.length });
          return null;
        }
        const act = pol[v.verdict];
        acc.rejected.push({ ...rec, verdict: v.verdict, reason: v.reason || `${v.verdict} (${c.cls})`, evidence: v.evidence, action: act === 'fix' ? 'corrected' : act === 'hedge' && !speech ? 'hedged' : 'kept', to: v.fix || undefined, by: 'llm', confidence: v.confidence, cached: !!v.cached });
        return { ...v, act };
      };

      // relational references: "Omar Takahashi's mother", "Lena's sister"
      const relRx = new RegExp(`\\b((?:Mr|Mrs|Ms|Dr)\\.?\\s+)?([A-Z][\\p{L}'’-]+(?:\\s+[A-Z][\\p{L}'’-]+)?)['’]s\\s+(${REL_WORDS})\\b`, 'gu');
      let rm;
      const relOwners = [];
      while ((rm = relRx.exec(sen))) {
        const ownerRaw = (rm[1] || '') + rm[2], start = rm.index, end = start + rm[0].length;
        if (masked(start, end)) continue;
        relOwners.push([start, start + ownerRaw.length]);
        const owner = resolvePerson(ownerRaw, reg, ctx);
        const who = owner.person?.name || ownerRaw;
        const rel = relativeOf(who, rm[3]);
        if (rel) acc.accepted.push({ kind: 'relative', field, text: rm[0], person: rel.name, refersTo: rel.id || null, relativeOf: who, by: 'rule' });
        else if (owner.status === 'ok' || owner.status === 'self') acc.accepted.push({ kind: 'relative', field, text: rm[0], relativeOf: who, note: `a relative of ${who} (not in the registry)`, by: 'rule' });
        // an unknown owner is judged as a person below
      }

      // people: capitalised runs outside places, in person-like positions
      const rx = /\b((?:Mr|Mrs|Ms|Dr)\.?\s+)?([A-Z][a-zōūāēī]+(?:-(?:san|chan|kun|sama|sensei))?)(?:\s+([A-Z][a-zōūāēī]+(?:-(?:san|chan|kun|sama|sensei))?))?(?:\s+([A-Z][a-zōūāēī]+))?\b/g;
      let m;
      while ((m = rx.exec(sen))) {
        const [all, title] = m;
        let words = [m[2], m[3], m[4]].filter(Boolean);
        const start = m.index;
        if (masked(start, start + all.length)) continue;
        while (words.length && NOT_NAME.has(words[0])) words.shift();
        while (words.length && NOT_NAME.has(words.at(-1))) words.pop();
        if (!words.length) continue;
        const nm = (title || '') + words.join(' ');
        const off = title ? start : start + all.indexOf(words[0]);
        const end = off + nm.length;
        if (masked(off, end)) continue;
        const r = resolvePerson(nm, reg, ctx);
        if (r.status === 'self') continue;
        if (r.status === 'ok') { acc.accepted.push({ kind: 'person', field, text: nm, person: r.person.name, by: 'rule' }); continue; }
        if (r.status === 'stranger') { acc.accepted.push({ kind: 'person', field, text: nm, person: r.person.name, note: 'a townsperson he has not met', by: 'rule' }); continue; }
        // not certain: only spans with person evidence become candidates
        const before = sen.slice(Math.max(0, off - 24), off), after = sen.slice(end, end + 18);
        const sentenceStart = /(^|[.!?…:;]\s*|["“(]\s*)$/.test(sen.slice(0, off));
        const evidence = !!title || /-(san|chan|kun|sama|sensei)$/.test(nm) || STRONG_BEFORE.test(before) || SPEECH_AFTER.test(after)
          || (/^['’]s\s+[a-z]/.test(after) && !relOwners.some(([a]) => a === off)) || relOwners.some(([a]) => a === off);
        if (r.status === 'unknown') {
          if (!evidence) continue;
          if (words.some((w) => REAL_WORLD.has(w)) && !title) continue;     // a writer or a musician: the real world
          if (words.every(isCommon)) continue;                                // "Quiet Moments", "Broth"
          if (sentenceStart && !SPEECH_AFTER.test(after) && !title) continue;
          if (CULTURE.test(sen) && words.length > 1) continue;                 // "listened to Miles Davis"
          if (P.firsts.has(norm(words[0])) && !title) continue;                // the first word of a known place ("Kissa …")
        }
        if (r.status === 'unknown' && fuzzyPlace(nm, P) && !title) { // a misspelt place, not a person
          const fz = fuzzyPlace(nm, P), sure = certainPlaceTypo(nm, P);
          if (sure) { edits.push([off, end, sure]); acc.rejected.push({ kind: 'place', field, text: nm, cls: `place-typo:${norm(sure)}`, verdict: 'misnamed', reason: `misspelt place "${nm}" → ${sure} (the only place that close)`, action: 'corrected', to: sure, by: 'rule', confidence: 1 }); continue; }
          const v = cand({ kind: 'place', span: nm, cls: `place-typo:${norm(fz)}`, options: [fz], hint: 'see the facts', facts: [`${fz} is a place in town; no place is called "${nm}"`] });
          if (v?.act === 'fix' && v.fix) edits.push([off, end, v.fix]);
          continue;
        }
        const c = r.status === 'stranger-samegiven' ? { kind: 'person', span: nm, cls: `ambiguous-reference:${norm(r.options[0])}`, why: `a real townsperson (also the given name of ${r.options.join(', ')}): an ambiguous reference, left as written` }
          : r.status === 'ambiguous' ? { kind: 'person', span: nm, cls: 'ambiguous-typo', why: `could be ${r.options.join(' or ')}: never rewritten` }
            : r.status === 'typo' ? { kind: 'person', span: nm, cls: `typo:${norm(r.options[0])}`, options: r.options, hint: 'see the facts', facts: [`${r.options[0]} is in the registry${r.person?.id ? ` (id ${r.person.id})` : ''}; nobody is called "${nm}"`, `${r.options[0]} is the only registry name close to "${nm}"`] }
              : { kind: 'person', span: nm, cls: 'unknown-person', options: [], hint: 'see the facts', facts: [`no one named "${nm}" among the ${reg.list.length} people in the registry`] };
        const v = cand(c);
        if (!v) continue;
        if (v.act === 'fix' && v.fix) edits.push([off, end, v.fix]);
        else if (v.act === 'hedge' && !speech) {
          hedge = true;
          acc.proposals.push({ proposeNewPerson: { name: nm, field, evidence: clip(sen, 200), t, purpose: ctx.purpose || 'reflect', cause: `named in ${ctx.purpose || 'reflection'}; judged not a known person (confidence ${v.confidence})` } });
        }
      }

      // places named after at/to/from that are not known (and not people)
      const pl = /\b(?:at|to|from|inside|near|visited)\s+(?:the\s+)?([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+){1,3})/g;
      let pm;
      while (!CULTURE.test(sen) && (pm = pl.exec(sen))) {
        const p = pm[1], a = pm.index + pm[0].length - p.length, b = a + p.length;
        if (masked(a, b) || edits.some(([x, y]) => a < y && b > x)) continue;
        if (resolvePerson(p.replace(/['’]s$/, ''), reg, ctx).status !== 'unknown' || p.split(/\s+/).every(isCommon)) continue;
        if (NOT_NAME.has(p.split(' ')[0])) continue;
        const fz = fuzzyPlace(p, P), sure = certainPlaceTypo(p, P);
        if (sure) { edits.push([a, b, sure]); acc.rejected.push({ kind: 'place', field, text: p, cls: `place-typo:${norm(sure)}`, verdict: 'misnamed', reason: `misspelt place "${p}" → ${sure} (the only place that close)`, action: 'corrected', to: sure, by: 'rule', confidence: 1 }); continue; }
        const v = cand(fz ? { kind: 'place', span: p, cls: `place-typo:${norm(fz)}`, options: [fz], hint: 'see the facts', facts: [`${fz} is a place in town; no place is called "${p}"`] }
          : { kind: 'place', span: p, cls: 'unknown-place', options: [], hint: 'see the facts', facts: [`no place called "${p}" among the ${P.names.size} known places in town`] });
        if (v?.act === 'fix' && v.fix) edits.push([a, b, v.fix]); // an unknown place is recorded, never hedged
      }

      // money
      // the verb must govern the amount: only qualifiers may stand between them ("earned a modest ¥8,279", not "made the shift feel shared, I added ¥1,000")
      const moneyRx = /\b(earned|made|spent|paid out|saved|added|put aside|set aside|took home)((?:\s+(?:a|an|about|around|only|just|another|nearly|almost|over|under|roughly|exactly|the|modest|meagre|meager|total|of|extra|full|whole|good|solid|mere|cool|tidy|decent|little|bit|more|less|than))*)\s*¥\s?([\d,]+)/gi;
      let mm;
      while ((mm = moneyRx.exec(sen))) {
        const verb = mm[1].toLowerCase(), claimed = +mm[3].replace(/,/g, ''), kind = /earn|made|took home/.test(verb) ? 'earned' : /spent|paid/.test(verb) ? 'spent' : 'saved';
        const explicit = periodOf(sen, mm.index, mm.index + mm[0].length);
        const period = explicit || (/\b(so far|in total|altogether|over the years)\b/i.test(sen) ? null : ['reflect', 'catchup', 'story'].includes(ctx.purpose) ? 'day' : null);
        if (!period) { acc.accepted.push({ kind: 'money', field, text: mm[0], note: 'no period: not checkable', by: 'rule' }); continue; }
        const range = period === 'week' ? safe(() => S.weekRange?.(t)) : period === 'month' ? safe(() => S.monthRange?.(t)) : (ctx.window || safe(() => S.todayRange?.(t)));
        const led = range ? safe(() => S.ledger?.(range[0], range[1])) : null;
        if (!led) { acc.accepted.push({ kind: 'money', field, text: mm[0], note: 'no ledger', by: 'rule' }); continue; }
        const actual = kind === 'saved' ? led.earned - led.spent - (led.rent || 0) : led[kind];
        if (!Number.isFinite(actual)) continue;
        const iY = mm.index + mm[0].lastIndexOf('¥'), eY = mm.index + mm[0].length;
        const off = Math.abs(actual - claimed) > Math.max(100, Math.abs(actual) * 0.05);
        if (kind !== 'saved' && !off) { acc.accepted.push({ kind: 'money', field, text: mm[0], claimed, actual, period, by: 'rule' }); continue; }
        if (kind !== 'saved' && explicit) { // ledger arithmetic on an explicit period: certain
          edits.push([iY, eY, yenFmt(actual)]);
          acc.rejected.push({ kind: 'money', field, text: mm[0], claimed, actual, period, verdict: 'invented', reason: `${kind} ${yenFmt(claimed)} ${period === 'day' ? 'today' : `this ${period}`}, the ledger says ${yenFmt(actual)}`, action: 'corrected', to: yenFmt(actual), by: 'rule', confidence: 1 });
          continue;
        }
        if (kind === 'saved' && actual >= claimed * 0.9) { acc.accepted.push({ kind: 'money', field, text: mm[0], claimed, actual, period, by: 'rule' }); continue; }
        // implicit periods and private savings ("added ¥1,000 to the scooter jar") cannot contradict the ledger: recorded only
        cand({ kind: 'money', span: mm[0], cls: `money-${kind}-${period}`, why: kind === 'saved' ? 'a private transfer to his savings is not in the ledger at all' : `no explicit period (the ledger that ${period}: ${yenFmt(actual)})`, nocache: true });
      }

      // a book finished again: the first finish is a dated fact (certain)
      const finRx = /(?<![-‑\w])(?:finished(?: reading)?|finally (?:finished|closed|turned the last page of)|turned the last page of|closed the last page of|got to the end of)\s+(?:the last page of\s+)?(?:(?:Murakami|Haruki Murakami)['’]s\s+)?["“]?([A-Z][\w'’]*(?:\s+[A-Z][\w'’]*){0,4})["”]?/;
      const fin = finRx.exec(sen);
      if (fin) {
        const title = fin[1].trim(), prev = safe(() => S.finished?.(title));
        if (title.split(/\s+/).every((w) => REAL_WORLD.has(w))) { // "finished Murakami": an author, not a title — which book is unknown
          if (prev) cand({ kind: 'completion', span: fin[0], cls: 'completion-author', why: `a book by ${title} was finished before (${prev.ymd || `day ${prev.day}`}); this may be another`, nocache: true });
        } else if (prev && (prev.day ?? -1) < (ctx.day ?? Infinity)) {
          acc.rejected.push({ kind: 'completion', field, text: fin[0], title, verdict: 'invented', reason: `already finished "${title}" on ${prev.ymd || `day ${prev.day}`}`, action: 'dropped', by: 'rule', confidence: 1 });
          cutFin = true; // the clause goes after the other edits; the rest of the sentence stays
        } else { acc.accepted.push({ kind: 'completion', field, text: fin[0], title, by: 'rule' }); acc.completions.push({ title, field }); }
      }

      // purchases of durable things
      const buy = BUY_RX.exec(sen);
      if (buy && DURABLE.test(buy[1]) && !drop) {
        const item = buy[1].toLowerCase(), range = ctx.window || safe(() => S.todayRange?.(t));
        const bought = range ? safe(() => S.purchases?.(range[0], range[1])) : null;
        const own = (safe(() => S.owned?.()) || []).find((o) => norm(o.item).includes(item) || item.includes(norm(o.item)));
        const hit = (bought || []).find((p) => norm(p.item).includes(item) || item.includes(norm(p.item)));
        if (hit || (own && range && own.sinceT >= range[0] - 0.5)) acc.accepted.push({ kind: 'event', field, text: buy[0], by: 'rule' });
        else if (own && /\b(today|this morning|this afternoon|tonight|just now)\b/i.test(sen)) {
          acc.rejected.push({ kind: 'event', field, text: buy[0], verdict: 'invented', reason: `owned ${item} since ${own.since || 'before'}; not bought today`, action: 'dropped', by: 'rule', confidence: 1 });
          cutBuy = true;
        } else if (own) cand({ kind: 'event', span: buy[0], cls: 'purchase-unrecorded', options: [], hint: 'see the facts', facts: [`he has owned the ${item} since ${own.since || 'before'}`], nocache: true });
        else if (bought) cand({ kind: 'event', span: buy[0], cls: 'purchase-absent', why: 'no purchase recorded; absence of a record is not a contradiction', nocache: true });
      }

      // a repair that never happened: checked against the possession's history (home keeps every fix and who did it)
      const rep = !drop && !/\?\s*$/.test(sen) ? repairClaim(sen, ctx, reg) : null;
      if (rep?.invented) {
        acc.rejected.push({ kind: 'event', field, text: rep.span, cls: 'repair-claim', verdict: 'invented', reason: rep.reason, action: 'corrected', to: rep.fix, by: 'rule', confidence: 1, facts: rep.facts });
        // keep the rest of the sentence only where that is safe: "thanks for the melon [and fixing the chain]" and
        // "Omar [fixed the chain and] shared the melon"; anything else: the sentence gives way to the fact
        const and = rep.kind === 'thanks' ? rep.span.search(/\s+and\s+(?:fixing|repairing|mending|patching|sorting|tightening|having|helping|the|that)\b/i) : -1;
        const after = sen.slice(rep.index + rep.span.length);
        const andVerb = rep.kind === 'by' && rep.subject ? /^\s+and\s+((?:\w+ed|shared|brought|gave|made|took|said|sat|ate|drank|came)\b[^]*)$/i.exec(after) : null;
        const kept = and > 0 ? (sen.slice(0, rep.index + and) + after).replace(/\s+([,.!?;])/g, '$1').trim()
          : andVerb ? `${sen.slice(0, rep.index)}${rep.subject} ${andVerb[1]}`.trim()
            : rep.kind === 'thanks' && rep.index > 0 && /^[\s,.!…]*$/.test(after) ? sen.slice(0, rep.index).replace(/[\s,]+$/, '').replace(/\s+(again)$/i, '') || null
              : null;
        replaceSen = kept && /[A-Za-z]{3}/.test(kept) && !FIX_THANKS_RX.test(kept) && !FIX_BY_RX.test(kept) && !FIX_AND_RX.test(kept) ? `${kept.replace(/[.!…,]*$/, '.')} ${rep.fix}` : rep.fix;
      } else if (rep?.ok) acc.accepted.push({ kind: 'event', field, text: rep.span, by: 'rule', note: rep.note });

      // deeds claimed (social's action registry): "Omar brought me soup", "thanks again for that melon", "Lena lent me
      // her umbrella", "Omar dropped by". No deed on record → the clause goes (a thank-you loses its object); the rest stays
      if (!drop && !/\?\s*$/.test(sen) && S.deeds) {
        let cur = replaceSen || sen, changed = false, gone = false;
        for (let pass = 0; pass < 4 && cur; pass++) {
          const claims = (safe(() => S.deeds(cur, { t, with: ctx.with, purpose: ctx.purpose, window: ctx.window })) || [])
            .filter((c) => c && typeof c.span === 'string' && Number.isFinite(c.index) && !NOT_BEFORE_RX.test(cur.slice(Math.max(0, c.index - 40), c.index)) && !NOT_AFTER_RX.test(cur.slice(c.index + c.span.length)));
          if (!pass) for (const c of claims.filter((x) => x.ok)) acc.accepted.push({ kind: 'event', field, text: c.span, by: 'rule', note: c.reason });
          const c = claims.find((x) => x.invented); if (!c) break;
          let next;
          if (c.kind === 'thanks') { const k = c.span.search(/\s+for\s+/i); next = k > 0 ? (cur.slice(0, c.index + k) + cur.slice(c.index + c.span.length)).replace(/\s+and\s+([,.!?;]|$)/, '$1').replace(/\s+([,.!?;])/g, '$1').trim() : null; }
          else next = cutClause(cur, c.index, c.index + c.span.length);
          if (next && !/[A-Za-z]{3}/.test(next.replace(/\b(thanks|again|yo|hey)\b/gi, ''))) next = next.trim();
          acc.rejected.push({ kind: 'event', field, text: c.span, cls: `deed-claim:${c.type}`, verdict: 'invented', reason: c.reason, action: next ? 'corrected' : 'dropped', to: next || undefined, by: 'rule', confidence: 1 });
          changed = true;
          if (!next) { gone = true; break; }
          cur = next;
        }
        if (changed) {
          if (gone) { if (replaceSen && rep?.fix) replaceSen = rep.fix; else drop = true; }
          else replaceSen = /[.!?…]$/.test(cur) ? cur : `${cur}.`;
        }
      }
      // a bill he says he paid: the ledger holds every payment (the window: the day the text is about)
      const bill = !drop ? BILL_RX.exec(replaceSen || sen) : null;
      if (bill && !NOT_BEFORE_RX.test((replaceSen || sen).slice(Math.max(0, bill.index - 40), bill.index))) {
        const range = ctx.window || safe(() => S.todayRange?.(t));
        const bp = range ? safe(() => S.billPayments?.(range[0], range[1])) : null;
        const typed = !!bill[1] || /slip/i.test(bill[2]);
        if (bp) bp.list = bp.list.filter((x) => !typed || x.isBill !== false);   // "the electric bill": a bill; "the bill": any payment that day
        if (bp?.covered && !bp.list.length) {
          const cur = replaceSen || sen, next = cutClause(cur, bill.index, bill.index + bill[0].length);
          acc.rejected.push({ kind: 'event', field, text: bill[0], cls: 'bill-claim', verdict: 'invented', reason: 'no bill paid that day in the ledger', action: next ? 'corrected' : 'dropped', to: next || undefined, by: 'rule', confidence: 1 });
          if (next) replaceSen = next; else drop = true;
        } else if (bp?.list?.length) acc.accepted.push({ kind: 'event', field, text: bill[0], by: 'rule', note: `paid: ${bp.list[0].what}` });
      }

      // interactions with no record; a past tense about tomorrow
      const iA = /\b(talked|spoke|chatted|caught up|had (?:a )?(?:quick )?(?:coffee|lunch|dinner|tea|a drink|a chat)|shared (?:a )?(?:quick )?(?:coffee|lunch|meal|latte|tea))\s+with\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)/.exec(sen);
      const PAST = { talked: 'talk', spoke: 'speak', chatted: 'chat', caught: 'catch' };
      if (iA && !drop && /\btomorrow\b/i.test(sen) && PAST[iA[1].split(' ')[0]]) {
        const fix = `will ${PAST[iA[1].split(' ')[0]]}${iA[1].includes(' ') ? ' up' : ''}`;
        const v = cand({ kind: 'event', span: iA[1], cls: 'tense-tomorrow', options: [fix], hint: 'see the facts', facts: [`the same sentence says "tomorrow": "${iA[1]}" may be a plan ("${fix}")`] });
        if (v?.act === 'fix' && v.fix) edits.push([iA.index, iA.index + iA[1].length, v.fix]);
      } else if (iA && !drop) {
        const r = resolvePerson(iA[2], reg, ctx);
        if (r.person) {
          const win = ctx.window || safe(() => S.todayRange?.(t));
          const did = win ? safe(() => S.happened?.({ person: r.person.name, fromT: win[0], toT: win[1] })) : null;
          if (did === false) {
            // no record of it is not a contradiction (small chats at work go unrecorded; old periods are incomplete)
            cand({ kind: 'event', span: iA[0], cls: 'no-interaction', why: `no conversation with ${r.person.name} recorded that day (absence, not a contradiction)`, nocache: true });
          } else acc.accepted.push({ kind: 'event', field, text: iA[0], by: 'rule', note: did ? undefined : 'unverified' });
        }
      }

      // computed facts: age, how long in Everland, future day numbers
      const age = safe(() => S.age?.(t));
      const ageM = /\b(I am|I'm|at)\s+(\d{2})\b(?!\s*(?:min|h|yen|%|years? ago|:))/.exec(sen) || /\b((?:I am|I'm) [A-Z][a-z]+,)\s*(\d{2})\b/.exec(sen) || /\b(a)\s+(\d{2})-year-old\b/.exec(sen);
      if (ageM && Number.isFinite(age) && +ageM[2] >= 40 && +ageM[2] <= 99 && +ageM[2] !== age) {
        const i = ageM.index + ageM[0].lastIndexOf(ageM[2]); edits.push([i, i + ageM[2].length, String(age)]);
        acc.rejected.push({ kind: 'concept', field, text: ageM[0], verdict: 'invented', reason: `age is ${age}, not ${ageM[2]} (from his birth date)`, action: 'corrected', to: String(age), by: 'rule', confidence: 1 });
      }
      const durM = /\b(?:after|for|in|of)\s+(a|one|two|three|four|five|\d+)\s+(year|month|week)s?\s+(?:(?:here|in Everland|of (?:living )?(?:here|in Everland)|at (?:Ramen Hoshi|the counter))|(?:of recovery,?\s+I now))/i.exec(sen);
      const since = safe(() => S.livedSince?.());
      if (durM && Number.isFinite(since) && Number.isFinite(ctx.day)) {
        const real = duration(since, ctx.day), lived = ctx.day - since;
        const n = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5 }[durM[1].toLowerCase()] ?? +durM[1], unitDays = { year: 365, month: 30, week: 7 }[durM[2].toLowerCase()];
        // "after a year of recovery, I now …" is his background (the year before Everland), true at any date: no claim
        if (/recovery/i.test(durM[0])) { acc.accepted.push({ kind: 'concept', field, text: durM[0], by: 'rule', note: 'background, not a duration in Everland' }); } else if (Math.abs(n * unitDays - lived) > Math.max(unitDays, lived * 0.25)) {
          const i = durM.index + durM[0].search(new RegExp(`${durM[1]}\\s+${durM[2]}`, 'i')), len = durM[0].match(new RegExp(`${durM[1]}\\s+${durM[2]}s?`, 'i'))[0].length;
          edits.push([i, i + len, real]);
          acc.rejected.push({ kind: 'concept', field, text: durM[0], verdict: 'invented', reason: `lived in Everland ${real}, not ${durM[1]} ${durM[2]}(s)`, action: 'corrected', to: real, by: 'rule', confidence: 1 });
        }
      }
      const dayM = /\bday\s+(\d{2,5})\b/i.exec(sen);
      const gameDay = Math.floor(t / 24) + 1; // day numbers are game days (00:00), not evening days
      if (dayM && Number.isFinite(t) && t > 0 && +dayM[1] > gameDay) { acc.rejected.push({ kind: 'concept', field, text: dayM[0], verdict: 'invented', reason: `day ${dayM[1]} has not happened yet`, action: 'dropped', by: 'rule', confidence: 1 }); drop = true; }

      if (drop) { acc.changes++; continue; }
      if (replaceSen) { acc.changes++; out.push(replaceSen); continue; }
      // apply the edits right to left (they never overlap: later ones that overlap are skipped)
      const applied = [];
      for (const e of edits.sort((a, b) => b[0] - a[0])) { if (applied.some(([x, y]) => e[0] < y && e[1] > x)) continue; applied.push(e); sen = sen.slice(0, e[0]) + e[2] + sen.slice(e[1]); }
      for (const [flag, re] of [[cutFin, finRx], [cutBuy, BUY_RX]]) {
        if (!flag) continue;
        const mx = re.exec(sen); if (!mx) continue;
        const cut = cutClause(sen, mx.index, mx.index + mx[0].length);
        if (cut === null) { drop = true; break; } sen = cut;
      }
      if (drop) { acc.changes++; continue; }
      if (hedge && !/^(I think|Maybe|Perhaps|I guess)\b/i.test(sen)) {
        const w0 = (sen.match(/^[A-Za-z'’-]+/) || [''])[0];
        const keepCase = /^I\b/.test(sen) || resolvePerson(w0, reg, ctx).status === 'ok' || P.names.has(norm(w0)) || P.firsts.has(norm(w0)) || (/^[A-Z]/.test(w0) && !isCommon(w0) && !NOT_NAME.has(w0));
        sen = `I think ${keepCase ? sen : sen.charAt(0).toLowerCase() + sen.slice(1)}`;
      }
      void sIdx;
      out.push(sen);
    }
    const res = out.join(' ');
    if (res !== text.replace(/\s+/g, ' ').trim() && res !== text) acc.changes++;
    return res === text.replace(/\s+/g, ' ').trim() ? text : res;
  }

  /** A verdict the gate may act on: an allowed verdict for the class, the single offered fix, and evidence from the facts. */
  function validVerdict(v, c) {
    if (!v || !VERDICTS.includes(v.verdict) || !Number.isFinite(v.confidence)) return false;
    if (v.verdict === 'grounded' || v.verdict === 'unverifiable') return true;
    const pol = policyOf(c.cls);
    if (!pol || !pol[v.verdict]) return false;
    if (v.verdict === 'misnamed' && !(v.fix && (c.options || []).length === 1 && v.fix === c.options[0])) return false;
    return v.validated === true || hasEvidence(v.evidence, c); // checked against the numbered facts when the verdict arrived
  }
  /** Evidence must cite the candidate's own facts: a fact id (F3) or a quote from those facts or the sentence. */
  function hasEvidence(ev, c) {
    const e = String(ev || '').trim(); if (e.length < 3) return false;
    if (c.factIds?.some((id) => new RegExp(`\\b${id}\\b`).test(e))) return true;
    const hay = norm([...(c.facts || []), c.sentence || ''].join(' | ')), q = norm(e).replace(/^["“'‘]|["”'’]$/g, '');
    return q.length >= 4 && (hay.includes(q) || q.split(/["“”]/).some((part) => part.trim().length >= 4 && hay.includes(part.trim())));
  }
  let lastReg = null, lastPlaces = null;

  /**
   * check(input, ctx, verdictOf?): input = a string or an LLM JSON object. ctx = { t, day, purpose, present?, window? }.
   * verdictOf(candidate) → verdict | null (from the cache, or the adjudication call); none → deterministic only.
   */
  function check(input, ctx = {}, verdictOf = null) {
    const reg = registry(), places = placeIndex();
    lastReg = reg; lastPlaces = places;
    const acc = { reg, places, verdictOf, accepted: [], rejected: [], unverified: [], candidates: [], proposals: [], completions: [], changes: 0 };
    let rewritten;
    if (typeof input === 'string') rewritten = checkText(input, ctx.purpose === 'speech' ? 'say' : ctx.purpose || 'text', ctx, acc);
    else if (input && typeof input === 'object') {
      rewritten = Array.isArray(input) ? [] : {};
      for (const [k, v] of Object.entries(input)) {
        if (typeof v === 'string' && TEXT_FIELDS.has(k)) rewritten[k] = checkText(v, k, ctx, acc);
        else if (k === 'insights' || k === 'moments' || k === 'turning_points') rewritten[k] = (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? checkText(x, k, ctx, acc) : x && typeof x === 'object' ? { ...x, text: checkText(String(x.text ?? ''), k, ctx, acc) } : x)).filter((x) => (typeof x === 'string' ? x : x?.text)?.trim?.());
        else if (k === 'beliefs') rewritten[k] = (Array.isArray(v) ? v : []).map((b) => (typeof b === 'string' ? checkText(b, k, ctx, acc) : b)).filter((b) => typeof b !== 'string' || b.trim());
        else if (k === 'people') rewritten[k] = checkPeople(v, ctx, acc);
        else if (k === 'goals') rewritten[k] = checkGoals(v, ctx, acc);
        else rewritten[k] = v;
      }
    } else rewritten = input;
    return { ok: acc.rejected.length === 0, accepted: acc.accepted, rewritten, rejected: acc.rejected, unverified: acc.unverified, candidates: acc.candidates, proposals: dedupeProposals(acc.proposals), completions: acc.completions, changes: acc.changes, registryVersion: reg.version };
  }

  function checkPeople(list, ctx, acc) {
    const out = [];
    for (const p of Array.isArray(list) ? list : []) {
      if (!p || typeof p !== 'object') continue;
      const nm = String(p.name || '').trim() || String(p.key || '').replace(/^p:/, '').trim();
      if (!nm) continue;
      const claim = { kind: 'person', field: 'people', text: nm };
      // relational entries: "Omar Takahashi's mother" — the registry relative, or kept as a relative (never merged into Omar)
      const rel = new RegExp(`^(.+?)['’]s\\s+(${REL_WORDS})$`, 'i').exec(nm);
      if (rel) {
        const owner = resolvePerson(rel[1], acc.reg, ctx), who = owner.person?.name || rel[1];
        const r = relativeOf(who, rel[2]);
        if (r) { acc.accepted.push({ ...claim, kind: 'relative', person: r.name, refersTo: r.id || null, relativeOf: who, by: 'rule' }); out.push({ ...p, name: r.name, key: r.id && /^(n\d+|p:)/.test(r.id) ? r.id : undefined, relativeOf: who }); if (r.name !== nm) acc.changes++; }
        else { acc.accepted.push({ ...claim, kind: 'relative', relativeOf: who, note: `a relative of ${who} (not in the registry)`, by: 'rule' }); out.push({ ...p, key: p.key && acc.reg.byId.get(p.key)?.name && norm(acc.reg.byId.get(p.key).name) !== norm(nm) ? undefined : p.key, relativeOf: who }); }
        continue;
      }
      // a key that names someone in the registry: the key is the identity (keep that person's name)
      const byKey = p.key ? (acc.reg.byId.get(p.key) || safe(() => S.personById?.(p.key))) : null;
      const r = resolvePerson(nm, acc.reg, ctx);
      if (r.status === 'self') continue;
      if (byKey && r.person && norm(r.person.name) !== norm(byKey.name)) {
        // key and name disagree: neither wins on a guess; drop the key so nothing is merged into the wrong person
        acc.unverified.push({ ...claim, cls: 'key-name-mismatch', note: `key ${p.key} is ${byKey.name}` });
        out.push({ ...p, key: undefined, name: r.person.name }); continue;
      }
      if (byKey && r.status !== 'ok' && r.status !== 'stranger' && norm(byKey.name) !== norm(nm)) {
        acc.rejected.push({ ...claim, verdict: 'misnamed', reason: `the key ${p.key} is ${byKey.name}`, action: 'corrected', to: byKey.name, by: 'rule', confidence: 1 });
        out.push({ ...p, name: byKey.name }); acc.changes++; continue;
      }
      if (r.status === 'ok' || r.status === 'stranger' || r.status === 'stranger-samegiven') {
        acc.accepted.push({ ...claim, person: r.person.name, by: 'rule' });
        out.push({ ...p, name: r.person.name, notes: typeof p.notes === 'string' ? checkText(p.notes, 'notes', ctx, acc) : p.notes });
        continue;
      }
      // not in the registry: a reflection cannot create a person (structural, certain)
      const tItem = r.status === 'typo' ? { kind: 'person', text: nm, span: nm, cls: `typo:${norm(r.options[0])}`, key: `person|${norm(nm)}|typo:${norm(r.options[0])}`, options: r.options, sentence: `${nm}: ${p.how || ''}`, facts: [`${r.options[0]} is in the registry; nobody is called "${nm}"`] } : null;
      const v = tItem && acc.verdictOf ? acc.verdictOf(tItem) : null;
      if (v && validVerdict(v, tItem) && v.verdict === 'misnamed' && v.confidence >= MIN_CONFIDENCE) {
        acc.rejected.push({ ...claim, verdict: 'misnamed', reason: `misspelt: ${nm} → ${v.fix}`, action: 'corrected', to: v.fix, by: 'llm', confidence: v.confidence });
        out.push({ ...p, name: v.fix, key: undefined }); acc.changes++; continue;
      }
      if (tItem && !v) acc.candidates.push({ ...tItem, field: 'people', hint: 'see the facts', n: acc.candidates.length + 1 });
      acc.rejected.push({ ...claim, verdict: 'invented', reason: `"${nm}" is not in the registry: a reflection cannot create a person`, action: 'removed', by: 'rule', confidence: 1 });
      acc.proposals.push({ proposeNewPerson: { name: nm, how: p.how || null, notes: p.notes || null, field: 'people', t: ctx.t, purpose: ctx.purpose || 'reflect', cause: `named in ${ctx.purpose || 'reflection'} people[]` } });
      acc.changes++;
    }
    return out;
  }

  function checkGoals(list, ctx, acc) {
    const out = [];
    for (const g0 of Array.isArray(list) ? list : []) {
      const g = typeof g0 === 'string' ? { text: g0 } : g0 && typeof g0 === 'object' ? { ...g0 } : null;
      if (!g) continue;
      const text = String(g.text ?? g.goal ?? '');
      const computed = safe(() => S.goalProgress?.(text));
      if (Number.isFinite(computed)) {
        if (Number.isFinite(+g.progress) && Math.abs(+g.progress - computed) >= 5) { acc.rejected.push({ kind: 'money', field: 'goals', text, claimed: +g.progress, actual: computed, verdict: 'invented', reason: `progress is ${Math.round(computed)}% from world facts`, action: 'corrected', by: 'rule', confidence: 1 }); acc.changes++; }
        g.progress = Math.round(computed);
        if (computed < 100 && /^(done|completed?|achieved|finished|reached)$/i.test(String(g.status || ''))) { acc.rejected.push({ kind: 'event', field: 'goals', text, verdict: 'invented', reason: `marked done at ${Math.round(computed)}%`, action: 'corrected', by: 'rule', confidence: 1 }); g.status = 'active'; acc.changes++; }
      }
      const fin = /\b(?:[Ff]inish|[Rr]ead)\s+(?:reading\s+)?(?:(?:Murakami)['’]s\s+)?["“]?([A-Z][\w'’]*(?:\s+[A-Z][\w'’]*){0,4})/.exec(text);
      if (fin && /^(done|completed?|finished)$/i.test(String(g.status || ''))) {
        const prev = safe(() => S.finished?.(fin[1]));
        if (prev && (prev.day ?? -1) < (ctx.day ?? Infinity)) { acc.rejected.push({ kind: 'completion', field: 'goals', text, verdict: 'invented', reason: `"${fin[1]}" was already finished on ${prev.ymd || `day ${prev.day}`}`, action: 'removed', by: 'rule', confidence: 1 }); acc.changes++; continue; }
        acc.completions.push({ title: fin[1], field: 'goals' });
      }
      const buy = /\b(?:buy|save (?:up )?for|get)\s+(?:a\s+|an\s+|the\s+|my\s+)?([a-z][a-z-]{2,20})/i.exec(text);
      if (buy && DURABLE.test(buy[1]) && /^(done|completed?|achieved|finished|reached)$/i.test(String(g.status || ''))) {
        const owned = (safe(() => S.owned?.()) || []).some((o) => norm(o.item).includes(buy[1].toLowerCase()));
        if (!owned) { acc.rejected.push({ kind: 'event', field: 'goals', text, verdict: 'invented', reason: `no ${buy[1]} was bought`, action: 'corrected', by: 'rule', confidence: 1 }); g.status = 'active'; acc.changes++; }
      }
      if (typeof g.next === 'string') g.next = checkText(g.next, 'goals.next', ctx, acc);
      out.push(g);
    }
    return out;
  }

  // ------------------------------------------------------------ LLM adjudication: one batched call per output
  /** → { messages, items: [{ n, key, kind, span, cls, options, facts, factIds }] } for at most `max` candidates, or null. */
  function buildRequest(candidates, ctx = {}, { max = 10 } = {}) {
    const items = [], seen = new Set();
    for (const c of candidates) { if (!policyOf(c.cls) || seen.has(c.key) || items.length >= max) continue; seen.add(c.key); items.push({ ...c, n: items.length + 1 }); }
    if (!items.length) return null;
    const reg = lastReg || registry();
    // numbered facts: each candidate's own facts, plus the registry people its words touch
    const facts = [], idOf = new Map();
    const fact = (f) => { if (!idOf.has(f)) { idOf.set(f, `F${facts.length + 1}`); facts.push(f); } return idOf.get(f); };
    for (const it of items) {
      const toks = new Set(norm(it.text).split(/[^a-z0-9]+/).filter((w) => w.length > 2));
      const ppl = it.kind === 'person' ? reg.list.filter((p) => norm(p.name).replace(/^(mr|mrs|ms|dr)\.?\s+/, '').split(/\s+/).some((w) => toks.has(w))).slice(0, 4)
        .map((p) => `${p.name} is in the registry${p.id ? ` (id ${p.id}${p.info ? `, ${clip(p.info, 40)}` : ''})` : p.info ? ` (${clip(p.info, 40)})` : ''}${p.known === false ? ', a townsperson he does not know' : ''}`) : [];
      it.factIds = [...(it.facts || []), ...ppl].map(fact);
      it.facts = [...(it.facts || []), ...ppl];
    }
    const lines = items.map((c) => `${c.n}. "${c.text}" (${c.kind}) in: “${clip(c.sentence, 200)}” — facts: ${c.factIds.join(', ') || 'none'}${c.options?.length ? ` — the only possible fix: "${c.options[0]}"` : ''}`);
    return {
      items,
      messages: [
        { role: 'system', content: 'You check a short text written by one person against the facts of his world. Judge each numbered span using ONLY the numbered facts. A missing record is never proof: when nothing contradicts a span, it is "unverifiable". Reply with one JSON object only.' },
        { role: 'user', content: `## Facts\nWho he is: ${name}, counter staff at Ramen Hoshi in the town of Everland.\n${facts.map((f, i) => `F${i + 1}: ${f}`).join('\n')}\n\n## Spans\n${lines.join('\n')}\n\n## Task: check these spans\nVerdicts:\n- "grounded": the span is real, or not a claim at all (an ordinary word, a concept, a title).\n- "misnamed": a real person or place written wrongly; only with the possible fix given, and only when a fact shows it.\n- "invented": the span CONTRADICTS a fact (e.g. nobody by that name exists in the registry, he already owned the thing). Not knowing, or a private act no record would hold (saving money into a jar, a thought, a small chat), is never "invented".\n- "unverifiable": nothing in the facts settles it.\nFor "misnamed" and "invented", "evidence" must quote or name the fact (e.g. "F2").\nJSON: {"verdicts": [{"n": number, "span": string, "kind": string, "verdict": string, "fix": string or null, "refersTo": string or null (a registry id), "evidence": string or null (the fact id or quote), "reason": string (≤ 12 words), "confidence": number 0-1}]}` },
      ],
    };
  }
  /** Validate the model's JSON hard. → Map(candidate key → verdict). Anything not allowed for its class becomes unverifiable. */
  function parseVerdicts(json, items) {
    const out = new Map();
    const arr = Array.isArray(json?.verdicts) ? json.verdicts : Array.isArray(json) ? json : [];
    for (const v of arr) {
      if (!v || typeof v !== 'object') continue;
      const it = items.find((x) => x.n === +v.n) || items.find((x) => norm(x.text) === norm(String(v.span || '')));
      if (!it || out.has(it.key)) continue;
      let verdict = String(v.verdict || '').toLowerCase();
      const conf = Math.max(0, Math.min(1, +v.confidence));
      if (!VERDICTS.includes(verdict) || !Number.isFinite(conf)) continue;
      const kind = KINDS.includes(String(v.kind || '').toLowerCase()) ? String(v.kind).toLowerCase() : it.kind;
      const crossKind = (it.kind === 'person' && ['place', 'building'].includes(kind)) || (it.kind === 'place' && ['person', 'relative'].includes(kind));
      const fix = typeof v.fix === 'string' && v.fix.trim() ? v.fix.trim() : null;
      const rec = { verdict, kind, fix: verdict === 'misnamed' ? fix : null, refersTo: typeof v.refersTo === 'string' ? v.refersTo.slice(0, 60) : null, evidence: typeof v.evidence === 'string' ? clip(v.evidence, 160) : null, reason: clip(String(v.reason || ''), 120), confidence: +conf.toFixed(2) };
      // the overrides: a verdict the class does not allow, a cross-kind fix, or no cited fact → 'unverifiable' (recorded, nothing changes)
      if ((verdict === 'misnamed' || verdict === 'invented') && (crossKind || !validVerdict(rec, it))) { rec.override = `${verdict} → unverifiable (${crossKind ? 'cross-kind' : !policyOf(it.cls)?.[verdict] ? `not allowed for ${String(it.cls).split(':')[0]}` : rec.fix && rec.fix !== it.options?.[0] ? 'fix not offered' : 'no evidence from the facts'})`; rec.verdict = verdict = 'unverifiable'; rec.fix = null; }
      rec.validated = true;
      out.set(it.key, rec);
    }
    return out;
  }

  return { check, buildRequest, parseVerdicts, resolvePerson: (n, ctx = {}) => resolvePerson(n, registry(), ctx), registryVersion: () => registry().version };
}

/** The period an amount belongs to: a period word right after it ("earned ¥7,728 today"), else the nearest one before it. */
function periodOf(sen, a, b) {
  const words = [...sen.matchAll(/\b(this week|this month|today|tonight)\b/gi)].map((m) => ({ i: m.index, p: /week/i.test(m[1]) ? 'week' : /month/i.test(m[1]) ? 'month' : 'day' }));
  const after = words.find((w) => w.i >= b && w.i - b <= 15);
  if (after) return after.p;
  const before = words.filter((w) => w.i < a).at(-1);
  return before ? before.p : null;
}
/** Remove the clause that holds [a, b) ("… and finally closed Norwegian Wood") → the rest, or null when nothing would remain. */
function cutClause(sen, a, b) {
  const head = sen.slice(0, a), tail = sen.slice(b);
  const conj = /(,?\s+(?:and|but|then|so)\s+|,\s+|;\s+)(?:\w+\s+){0,3}$/.exec(head);
  const tailStop = /^[^,;.!?]*/.exec(tail)[0];
  if (conj && head.slice(0, conj.index).trim().length > 15) return (head.slice(0, conj.index) + tail.slice(tailStop.length)).replace(/\s+([,.!?;])/g, '$1').trim().replace(/[,;]$/, '.') || null;
  const nextConj = /^([^,;.!?]*?)(,?\s+(?:and|but|then|so)\s+|;\s+)/.exec(tail);
  if (nextConj && tail.slice(nextConj[0].length).trim().length > 15) {
    const rest = tail.slice(nextConj[0].length);
    return (head.replace(/\b(I|I've|I'd)\s+(?:\w+\s+){0,2}$/i, '$1 ').trim() + ' ' + rest).replace(/\s+/g, ' ').trim();
  }
  return null;
}
/** Lower case, diacritics off, dashes and quotes unified — one character for one character (offsets stay valid). */
function sameLen(s) { return [...s].map((ch) => { const c = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); const x = c.length === 1 ? c : ch; return x.replace(/[‐‑‒–—]/g, '-').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').toLowerCase(); }).join(''); }
function dedupeProposals(list) {
  const seen = new Set(), out = [];
  for (const p of list) { const k = norm(p.proposeNewPerson.name); if (seen.has(k)) continue; seen.add(k); out.push(p); }
  return out;
}
function safe(f) { try { return f(); } catch { return null; } }
