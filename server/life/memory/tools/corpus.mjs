// The corpus of real LLM outputs in a life log (+ memory chapters) for grounding evaluation. Read-only.
//   collect({ log, autobio, epoch, born, name }) → [{ id, t, purpose, input }]
//     reflections ('… reflects: “…”'), old 'story so far' versions (distinct), catch-ups ('— while away (N h): …'),
//     and month/year chapters (their latest revision: summary + turning points; titles are names, never claims).
import { parseLog } from '../backfill.mjs';
import { norm, fnv } from '../text.mjs';

export function collect({ log, autobio = [], epoch = null, born = 7.25, name = 'Takeshi Moriyama' } = {}) {
  const out = [];
  const lines = String(log || '').split('\n');
  const parsed = parseLog(lines, { name, epoch, born });
  const tOf = new Map(parsed.episodes.map((e) => [e.id, e.t]));
  for (const e of parsed.episodes) {
    if (e.kind === 'journal') out.push({ id: e.id, t: e.t, purpose: 'reflect', input: { journal: e.text } });
    if (e.kind === 'gap') out.push({ id: e.id, t: e.t, purpose: 'catchup', input: { summary: e.text.replace(/^\(\d+ h I barely remember\) /, '') } });
  }
  for (const s of parsed.stories) out.push({ id: s.id, t: s.t, purpose: 'story', input: { story: s.text } });
  // chapters: the latest revision of each (revisions follow their chapter in the append-only file)
  const ch = new Map();
  for (const r of autobio) {
    if (r.r === 'chapter' && ['month', 'year'].includes(r.kind) && r.src === 'llm') ch.set(`${r.kind}:${r.key}`, r);
    else if (r.r === 'revision' && ch.has(r.of) && r.src === 'llm') ch.set(r.of, { ...ch.get(r.of), ...r });
  }
  for (const [k, r] of ch) out.push({ id: k, t: r.to * 24, day: r.to, purpose: 'chapter', input: { summary: r.text, turning_points: r.llm?.turning_points || [] }, window: [(r.from - 1) * 24 + 5, r.to * 24 + 5] });
  void tOf; void norm; void fnv;
  return out.sort((a, b) => a.t - b.t);
}
