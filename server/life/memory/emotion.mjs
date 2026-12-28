// A small affect lexicon: valence (−1..1) and arousal (0..1) of a remembered moment, from its own words.
// Deterministic and conservative: most of his days are mild, and the scores should say so.
import { norm } from './text.mjs';

const POS = { glad: 0.5, happy: 0.6, warm: 0.3, good: 0.3, great: 0.5, love: 0.6, loved: 0.6, lovely: 0.5, perfect: 0.4, proud: 0.5, relief: 0.4, relieved: 0.4,
  calm: 0.3, peace: 0.4, peaceful: 0.4, smile: 0.4, smiled: 0.4, laugh: 0.5, laughed: 0.5, grateful: 0.5, thankful: 0.5, satisfying: 0.4, satisfied: 0.4, enjoy: 0.4,
  enjoyed: 0.4, win: 0.4, victory: 0.4, comfort: 0.3, cozy: 0.3, cosier: 0.3, cozier: 0.3, beautiful: 0.5, kind: 0.3, kindness: 0.4, finally: 0.3, hope: 0.2, hopeful: 0.3,
  delicious: 0.4, tasty: 0.3, fresh: 0.2, fun: 0.4, friend: 0.3, friends: 0.3, together: 0.3, lullaby: 0.3, golden: 0.2, steady: 0.15, content: 0.3, excited: 0.5, thrilled: 0.6 };
const NEG = { tired: -0.35, exhausted: -0.5, drained: -0.45, worried: -0.45, worry: -0.4, anxious: -0.5, empty: -0.35, lonely: -0.55, alone: -0.3, sad: -0.55, cold: -0.2,
  hungry: -0.25, starving: -0.35, growling: -0.2, ache: -0.4, aches: -0.4, pain: -0.5, sick: -0.5, ill: -0.5, angry: -0.55, annoyed: -0.4, frustrated: -0.45, late: -0.2,
  broke: -0.5, tight: -0.25, heavy: -0.25, grind: -0.3, burnout: -0.5, lost: -0.35, missed: -0.3, miss: -0.25, monotony: -0.35, boring: -0.3, bored: -0.3, rush: -0.15,
  sore: -0.35, shiver: -0.2, shivered: -0.2, scared: -0.55, afraid: -0.5, regret: -0.45, guilty: -0.45, bare: -0.2, crash: -0.35, crashing: -0.35, hollow: -0.3 };
const HIGH = new Set(['excited', 'thrilled', 'angry', 'scared', 'afraid', 'rush', 'finally', 'surprised', 'shocked', 'laughed', 'starving', 'storm', 'typhoon', 'accident',
  'ambulance', 'hospital', 'argued', 'shouted', 'proud', 'first', 'bought', 'love', 'crash', 'pain']);
const LOW = new Set(['calm', 'quiet', 'steady', 'peace', 'peaceful', 'tired', 'lullaby', 'slow', 'sleepy', 'drowsy', 'content', 'routine', 'usual']);

export function affectOf(text) {
  const w = norm(text).split(/[^a-z]+/).filter(Boolean);
  let v = 0, nv = 0, a = 0.3, neg = false;
  for (let i = 0; i < w.length; i++) {
    const x = w[i];
    if (x === 'not' || x === 'never' || x === 'no') { neg = true; continue; }
    const s = POS[x] ?? NEG[x];
    if (s != null) { v += neg ? -s * 0.6 : s; nv++; }
    if (HIGH.has(x)) a += 0.12; else if (LOW.has(x)) a -= 0.06;
    neg = false;
  }
  const val = nv ? Math.max(-1, Math.min(1, v / Math.sqrt(nv + 1))) : 0;
  return { v: +val.toFixed(2), a: +Math.max(0, Math.min(1, a + Math.abs(val) * 0.2)).toFixed(2) };
}
