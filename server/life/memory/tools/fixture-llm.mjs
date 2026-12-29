// A fake adjudicator that replays hand-labelled verdicts (fixtures/ground-verdicts.json) for the gate's 'check these
// spans' prompt: it reads the numbered spans from the prompt, exactly as the real model would see them.
import fs from 'node:fs';
import { norm } from '../text.mjs';

export function loadFixture(file = new URL('./fixtures/ground-verdicts.json', import.meta.url)) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
/** Spans as the prompt lists them: `1. "Kazuo" (person) in: “…”` → [{ n, span, kind }]. */
export function promptSpans(u) { return [...String(u).matchAll(/^(\d+)\. "(.+?)" \((\w+)\) in: /gm)].map((m) => ({ n: +m[1], span: m[2], kind: m[3] })); }
export function fixtureVerdict(fx, span, kind) { return fx.verdicts[`${kind}|${norm(span)}`] || fx.byKind?.[kind] || fx.default; }
export function fixtureLlm(fx = loadFixture(), { log = null } = {}) {
  return {
    calls: 0,
    async chat({ messages }) {
      this.calls++;
      const u = messages.at(-1).content;
      if (!/## Task: check these spans/.test(u)) return { ok: false, error: 'fixture llm: not a grounding prompt' };
      const verdicts = promptSpans(u).map(({ n, span, kind }) => { const v = fixtureVerdict(fx, span, kind); return { n, span, kind: v.kind || kind, verdict: v.verdict, fix: v.fix ?? null, refersTo: v.refersTo ?? null, evidence: v.evidence ?? null, reason: v.reason, confidence: v.confidence }; });
      log?.push({ prompt: u, verdicts });
      return { ok: true, json: { verdicts }, content: JSON.stringify({ verdicts }) };
    },
  };
}

/** Replay recorded model answers (a real run's verdicts, keyed by span) for any grounding prompt; unknown spans → unverifiable. */
export function replayLlm(recorded) {
  const by = new Map(recorded.map((r) => [norm(r.span), r]));
  return {
    calls: 0, asked: [],
    async chat({ messages }) {
      this.calls++;
      const sp = promptSpans(messages.at(-1).content); this.asked.push(...sp.map((s) => s.span));
      const verdicts = sp.map(({ n, span, kind }) => ({ n, span, kind, ...(by.get(norm(span)) || { verdict: 'unverifiable', confidence: 0.5, reason: 'not recorded' }) }));
      return { ok: true, json: { verdicts }, content: JSON.stringify({ verdicts }) };
    },
  };
}
