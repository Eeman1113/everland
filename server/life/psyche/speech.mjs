// psyche/speech.mjs: anti-monotony over his own words, respecting his voice (plan §8.4).
//
// - overused(textHistory): repeated 2–4-word phrases, leaned-on words, and openers (banned for 14 game days once used
//   three times in the window).
// - "yo" is his: never banned. It becomes a speech habit whose frequency follows mood and company.

import { CONFIG } from './config.mjs';
import { clamp, num, r3, words, isStop, ringPush, clip } from './util.mjs';

export function seedSpeech(t, texts = []) {
  const S = { hist: [], openers: {}, yo: { said: 0, withYo: 0, byCompany: {} }, lastT: t };
  for (const x of texts) if (x && x.text) ringPush(S.hist, { t: r3(x.t ?? t), text: clip(x.text, 240), kind: x.kind || 'said', with: x.with || null }, CONFIG.speech.histCap);
  return S;
}

export function noteText(S, { t, text, kind = 'said', with: w = null }) {
  if (!text) return;
  const C = CONFIG.speech;
  ringPush(S.hist, { t: r3(t), text: clip(text, 240), kind, with: w }, C.histCap);
  const op = opener(text);
  if (op && kind !== 'plan') {
    const arr = S.openers[op] || (S.openers[op] = []);
    arr.push(r3(t));
    const cut = t - C.openerBanDays * 24 * 2;
    S.openers[op] = arr.filter((x) => x >= cut).slice(-10);
  }
  const keys = Object.keys(S.openers);
  if (keys.length > 300) { keys.sort((a, b) => S.openers[a].at(-1) - S.openers[b].at(-1)); for (const k of keys.slice(0, keys.length - 300)) delete S.openers[k]; }
  if (kind === 'said') {
    S.yo.said++;
    const hasYo = /\byo\b[.!?…]*\s*$|\byo\b/i.test(text);
    if (hasYo) S.yo.withYo++;
    const c = w ? 'company' : 'alone';
    const b = S.yo.byCompany[c] || (S.yo.byCompany[c] = [0, 0]);
    b[0]++; if (hasYo) b[1]++;
  }
}

export function opener(text) {
  const w = words(text).filter((x) => x !== 'yo').slice(0, CONFIG.speech.openerWords);
  return w.length >= 2 ? w.join(' ') : null;
}

/**
 * overused(textHistory?) → { phrases: [{p, n, share}], words: [{w, share}], openers: [{o, n}], banned: [opener], protected: ['yo'] }
 * textHistory: array of strings or {text}. Defaults to his own recent words.
 */
export function overused(S, textHistory, { t = S.lastT, protect = [] } = {}) {
  const C = CONFIG.speech;
  const texts = (textHistory || S.hist).map((x) => (typeof x === 'string' ? x : x?.text)).filter(Boolean);
  const N = texts.length;
  const prot = new Set(['yo', ...protect.map((p) => String(p).toLowerCase())]);
  const grams = new Map(), wc = new Map();
  for (const tx of texts) {
    const w = words(tx).filter((x) => !prot.has(x));
    const seen = new Set(), seenW = new Set();
    for (let n = C.ngramMin; n <= C.ngramMax; n++) {
      for (let i = 0; i + n <= w.length; i++) {
        const g = w.slice(i, i + n);
        if (g.every(isStop) || isStop(g[0]) && isStop(g[g.length - 1])) continue;
        const k = g.join(' ');
        if (seen.has(k)) continue;
        seen.add(k);
        grams.set(k, (grams.get(k) || 0) + 1);
      }
    }
    for (const x of w) if (x.length >= 4 && !isStop(x) && !seenW.has(x)) { seenW.add(x); wc.set(x, (wc.get(x) || 0) + 1); }
  }
  const minN = Math.max(C.phraseMinCount, Math.ceil(C.phraseMinShare * N));
  let phrases = [...grams].filter(([, n]) => n >= minN).map(([p, n]) => ({ p, n, share: r3(n / Math.max(1, N)) }));
  // drop sub-phrases covered by a longer phrase with (nearly) the same count
  phrases.sort((a, b) => b.p.length - a.p.length);
  const kept = [];
  for (const ph of phrases) if (!kept.some((k) => k.p.includes(ph.p) && k.n >= ph.n * 0.8)) kept.push(ph);
  phrases = kept.sort((a, b) => b.n - a.n || (a.p < b.p ? -1 : 1)).slice(0, 12);
  const ws = N >= 5 ? [...wc].filter(([, n]) => n / N >= C.wordMinShare).map(([w, n]) => ({ w, share: r3(n / N) })).sort((a, b) => b.share - a.share || (a.w < b.w ? -1 : 1)).slice(0, 8) : [];
  const ops = new Map();
  for (const tx of texts) { const o = opener(tx); if (o) ops.set(o, (ops.get(o) || 0) + 1); }
  const openers = [...ops].filter(([, n]) => n >= C.openerBanAt).map(([o, n]) => ({ o, n })).sort((a, b) => b.n - a.n || (a.o < b.o ? -1 : 1)).slice(0, 8);
  const banned = [];
  for (const o in S.openers) {
    const ts = S.openers[o];
    const recent = ts.filter((x) => x >= t - C.openerBanDays * 24);
    if (recent.length >= C.openerBanAt) banned.push(o);
    else if (ts.length >= C.openerBanAt && t - ts[ts.length - 1] < C.openerBanDays * 24) banned.push(o);
  }
  return { phrases, words: ws, openers, banned: [...new Set([...banned, ...openers.map((x) => x.o)])].sort(), protected: [...prot] };
}

/**
 * How he talks right now. company: 'friend' | 'coworker' | 'customer' | 'elder' | 'stranger' | null (alone).
 * yoP follows mood and company; register: plain with friends, polite with customers and elders.
 */
export function speechStyle({ label, valence, habitA = 0.95 }, company) {
  const C = CONFIG.speech;
  const moodF = { cheerful: 1.35, content: 1.25, proud: 1.25, tender: 1.15, hopeful: 1.15, steady: 1, calm: 0.95, nostalgic: 0.85, bored: 0.9,
    restless: 1, irritated: 0.75, anxious: 0.6, sad: 0.5, flat: 0.65, lonely: 0.7, weary: 0.6, ashamed: 0.45 }[label] ?? 1;
  const compF = { friend: 1.4, coworker: 1.25, customer: 0.45, elder: 0.3, stranger: 0.6 }[company] ?? 0.85;
  const yoP = r3(clamp(C.yoBase * moodF * compF * (0.4 + 0.6 * habitA), 0.03, 0.7));
  const register = company === 'customer' || company === 'elder' || company === 'stranger' ? 'polite' : 'plain';
  return { yoP, register };
}
