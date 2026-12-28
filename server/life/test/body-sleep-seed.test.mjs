// body-sleep-seed.test.mjs — the body seeds his sleep at his steady baseline (seven routine nights behind him; a night
// already under way if he is asleep at the seed): no inflated sleep debt in the first week.
//   node server/life/test/body-sleep-seed.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLife } from '../core/index.mjs';
import { createBody } from '../body/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIVE = '/private/tmp/claude-501/-Users-eemanmajumder-code-shit-everland/13650f66-433e-4e56-9dbe-40b8213bbb62/scratchpad/live/state.json';
const town = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'town.json'), 'utf8'));
const mind = fs.existsSync(LIVE) ? JSON.parse(fs.readFileSync(LIVE, 'utf8')).mind : { identity: { name: 'Takeshi Moriyama', bedtime: 23, wakeWork: 5.83, wakeOff: 8 }, lastT: 1339 * 24 };
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log(`  ✗ ${m}`); } };

function run(startHour) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'body-sleep-'));
  const life = createLife({ dir, seed: 'takeshi', town });
  const b = createBody(life.deps({ mindView: () => mind }));
  const day0 = Math.floor(mind.lastT / 24) + 1;
  let t = (day0 - 1) * 24 + startHour;
  const act = (h, dow) => { const off = [0, 3].includes(dow), wake = off ? 8 : 5.83; const asleep = h >= 23 || h < wake; return asleep ? { kind: 'sleep', state: 'indoors', indoors: true } : h >= 7 && h < 16 && !off ? { kind: 'work', state: 'activity' } : { kind: 'home', state: 'indoors', indoors: true }; };
  const ctx = (tt) => ({ t: tt, activity: act(((tt % 24) + 24) % 24, (Math.floor(tt / 24) + 1) % 7), needs: { energy: 0.6 }, weather: 'clear', nearby: [] });
  b.load(null, ctx(t));
  const seedDebt = b.snapshot(ctx(t)).sleepDebtH;
  const series = [];
  for (let i = 0; i < 7 * 24 * 10; i++) { t += 0.1; b.tick(ctx(t)); if (i % 240 === 0) series.push(b.snapshot(ctx(t)).sleepDebtH); }
  fs.rmSync(dir, { recursive: true, force: true });
  return { seedDebt, series, nights: b._internal.st.sleep.nights.filter((n) => !n.seeded).map((n) => n.sleptH) };
}
for (const h of [3, 9, 14, 22.5]) {
  const r = run(h);
  ok(r.seedDebt >= 0 && r.seedDebt <= 5, `seeded at ${h}:00 — debt at his normal level (${r.seedDebt} h)`);
  ok(r.series.every((d) => d <= 6), `first week never inflated (seed ${h}:00: ${r.series.join(', ')})`);
  ok(r.nights[0] === undefined || r.nights[0] >= 4, `first real night is a whole night (${r.nights[0]} h)`);
}
console.log(`body-sleep-seed.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
