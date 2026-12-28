// node server/life/test/core.test.mjs: tests for server/life/core (no frameworks, no deps).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRng, hashStr } from '../core/rng.mjs';
import { createEvents } from '../core/events.mjs';
import { lifeStore } from '../core/store.mjs';
import { createCalendar, holidaysOf } from '../core/calendar.mjs';
import { createClimate, NORMALS } from '../core/climate.mjs';
import { createLife, createBudget } from '../core/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.join(HERE, '..', 'core');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; } else { fail++; console.log('  FAIL', msg); } };
const section = (s) => console.log(`\n# ${s}`);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'life-core-'));
const NAME = 'Takeshi Moriyama';

// ------------------------------------------------------------------ rng
section('rng');
{
  const a = createRng('takeshi'), b = createRng('takeshi'), c = createRng('other');
  const seqA = [], seqB = [], seqC = [];
  for (let i = 0; i < 1000; i++) { seqA.push(a.u('x', i)); seqB.push(b.u('x', i)); seqC.push(c.u('x', i)); }
  ok(seqA.every((v, i) => v === seqB[i]), 'same seed → identical');
  ok(seqA.some((v, i) => v !== seqC[i]), 'different seed → different');
  ok(a.u('illness', 'cold', 3, 1) === createRng('takeshi').u('illness', 'cold', 3, 1), 'multi-part key stable');
  // uniformity and normal moments
  let s = 0, s2 = 0, n = 200000, bins = new Array(10).fill(0), ns = 0, ns2 = 0;
  for (let i = 0; i < n; i++) { const u = a.u('uni', i); s += u; s2 += u * u; bins[Math.floor(u * 10)]++; const z = a.normal(0, 1, 'nrm', i); ns += z; ns2 += z * z; }
  const mean = s / n, nmean = ns / n, nsd = Math.sqrt(ns2 / n - nmean * nmean);
  console.log(`  u mean ${mean.toFixed(4)}, bins min/max ${Math.min(...bins)}/${Math.max(...bins)}; normal mean ${nmean.toFixed(4)} sd ${nsd.toFixed(4)}`);
  ok(Math.abs(mean - 0.5) < 0.005 && Math.min(...bins) > n / 10 * 0.97, 'u is uniform');
  ok(Math.abs(nmean) < 0.01 && Math.abs(nsd - 1) < 0.01, 'normal moments');
  const ints = new Set(); for (let i = 0; i < 2000; i++) ints.add(a.int(3, 7, 'i', i));
  ok([...ints].sort().join() === '3,4,5,6,7', 'int inclusive range');
  ok(a.pick(['p', 'q', 'r'], 'k') === b.pick(['p', 'q', 'r'], 'k'), 'pick stable');
  ok(hashStr('abc') === 0x1a47e90b, 'FNV-1a reference value');
  const t0 = performance.now(); let x = 0; for (let i = 0; i < 1e6; i++) x += a.u('perf', 'k', i); const ms = performance.now() - t0;
  console.log(`  1e6 u() calls: ${ms.toFixed(0)} ms (${(ms * 1000 / 1e6).toFixed(3)} µs each)`);
  ok(ms < 1500, 'rng fast');
}

// ------------------------------------------------------------------ calendar
section('calendar');
const cal = createCalendar({ epoch: '2023-04-03', tz: 'Asia/Tokyo', lat: 33.22, lon: 132.56 });
{
  const g1 = cal.at(7.25);
  ok(g1.date === '2023-04-03' && g1.dayName === 'Monday' && g1.dow === 1 && g1.gameDay === 1, 'genesis is Monday 2023-04-03');
  const d1339 = cal.at(1338 * 24 + 12);
  ok(d1339.date === '2026-12-01' && d1339.dayName === 'Tuesday', 'game day 1339 = Tuesday 2026-12-01');
  let dowOk = true;
  for (let g = 1; g < 30000; g += 7) { const d = cal.day(g); if (d.dow !== g % 7 || new Date(d.date + 'T00:00:00Z').getUTCDay() !== d.dow) dowOk = false; }
  ok(dowOk, 'dow == day % 7 == real weekday across 80 years');
  ok(cal.at(1338 * 24).season === 'winter' && cal.at(cal.tOf('2026-08-14', 9)).periods.includes('obon'), 'season / obon');
  ok(cal.at(cal.tOf('2026-12-30', 9)).periods.includes('shogatsu') && cal.at(cal.tOf('2027-01-03', 9)).periods.includes('shogatsu') && !cal.at(cal.tOf('2027-01-04', 9)).periods.includes('shogatsu'), 'shogatsu wraps the year');
  // official holiday list (Cabinet Office) 2024–2027
  const OFFICIAL = {
    2024: '01-01 01-08 02-11 02-12 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-15 08-11 08-12 09-16 09-22 09-23 10-14 11-03 11-04 11-23',
    2025: '01-01 01-13 02-11 02-23 02-24 03-20 04-29 05-03 05-04 05-05 05-06 07-21 08-11 09-15 09-23 10-13 11-03 11-23 11-24',
    2026: '01-01 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23',
    2027: '01-01 01-11 02-11 02-23 03-21 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23',
  };
  for (const [y, list] of Object.entries(OFFICIAL)) {
    const got = [...holidaysOf(+y).keys()].map((d) => d.slice(5)).join(' ');
    ok(got === list, `holidays ${y}\n    got  ${got}\n    want ${list}`);
  }
  ok(cal.at(cal.tOf('2025-02-24', 10)).holiday === 'Substitute Holiday', '2025-02-24 substitute');
  ok(cal.at(cal.tOf('2026-09-22', 10)).holiday === "Citizens' Holiday", '2026-09-22 citizens');
  ok(cal.at(cal.tOf('2026-12-01', 10)).holiday === null, 'ordinary day has no holiday');
  // equinox spot checks for later years (NAOJ-published / formula): 2030 3/20 9/23, 2050 3/20 9/23, 2099 3/21 9/23
  ok(holidaysOf(2030).get('2030-03-20') && holidaysOf(2030).get('2030-09-23'), 'equinoxes 2030');
  let hcount = 0; for (let y = 2023; y <= 2100; y++) { const n = holidaysOf(y).size; if (n < 16 || n > 22) hcount++; }
  ok(hcount === 0, 'every year 2023–2100 has 16–22 holidays');
  // sun at Uwajima
  const sun = (date) => { const d = cal.at(cal.tOf(date, 12)); return [d.sunrise, d.sunset]; };
  const fmt = (h) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
  const [jr, js] = sun('2026-06-21'), [dr, ds] = sun('2026-12-21'), [er, es] = sun('2026-03-20');
  console.log(`  Uwajima sunrise/sunset: Jun 21 ${fmt(jr)}/${fmt(js)}, Dec 21 ${fmt(dr)}/${fmt(ds)}, Mar 20 ${fmt(er)}/${fmt(es)}`);
  ok(Math.abs(jr - 5.0) < 0.25 && Math.abs(js - 19.4) < 0.25, 'June sunrise ~5:00, sunset ~19:25');
  ok(Math.abs(dr - 7.1) < 0.25 && Math.abs(ds - 17.1) < 0.25, 'December sunrise ~7:05, sunset ~17:05');
  ok(Math.abs(es - er - 12.1) < 0.2, 'equinox day ~12 h');
  // moon: full moon 2026-12-24 (≈01:28 JST), new moon 2026-12-09
  const fm = cal.at(cal.tOf('2026-12-24', 1.5)).moonPhase, nm = cal.at(cal.tOf('2026-12-09', 9)).moonPhase;
  console.log(`  moon phase 2026-12-24 01:30 = ${fm.toFixed(3)}, 2026-12-09 09:00 = ${nm.toFixed(3)}`);
  ok(Math.abs(fm - 0.5) < 0.03 && (nm < 0.03 || nm > 0.97), 'moon phase near real full/new moons');
  // age
  const b = cal.birthDate(NAME);
  const a0 = cal.ageAt(7.25, NAME), a1339 = cal.ageAt(1338 * 24 + 12, NAME), nb = cal.nextBirthday(1338 * 24 + 12, NAME);
  console.log(`  ${NAME}: born ${b.date}; age ${a0} at genesis, ${a1339} on game day 1339; next birthday ${nb.date} (turning ${nb.age}, in ${nb.inDays} days)`);
  ok(b.year === 1964 && a0 === 58, 'age 58 at genesis');
  ok(a1339 === 61 || a1339 === 62, 'age ≈61–62 on game day 1339');
  ok(cal.ageAt(nb.t, NAME) === nb.age && cal.ageAt(nb.t - 0.01, NAME) === nb.age - 1, 'birthday flips age at midnight');
  let all58 = true; for (let i = 0; i < 500; i++) if (cal.ageAt(7.25, 'n' + i) !== 58) all58 = false;
  ok(all58, 'birthday window guarantees 58 at genesis for any name');
  ok(cal.gameDayOf('2026-12-01') === 1339 && cal.dateOf(1339) === '2026-12-01', 'date ↔ game day');
}

// ------------------------------------------------------------------ climate
section('climate');
{
  const cl = createClimate({ seed: 'takeshi', calendar: cal });
  const cl2 = createClimate({ seed: 'takeshi', calendar: createCalendar() });
  const clX = createClimate({ seed: 'someone-else', calendar: cal });
  let same = true, diff = 0;
  for (let t = 1000; t < 40000; t += 7.3) {
    if (JSON.stringify(cl.state(t)) !== JSON.stringify(cl2.state(t))) same = false;
    if (cl.state(t).precip !== clX.state(t).precip) diff++;
  }
  ok(same, 'climate deterministic across instances (restart)');
  // query order independence: a fresh instance asked far ahead first, then back
  const cl3 = createClimate({ seed: 'takeshi', calendar: cal });
  const late = JSON.stringify(cl3.state(60000.5)); const early = JSON.stringify(cl3.state(1000.5));
  ok(late === JSON.stringify(cl.state(60000.5)) && early === JSON.stringify(cl.state(1000.5)), 'order independent');
  ok(diff > 0, 'different seed → different weather');
  // 30-year statistics
  const g0 = cal.gameDayOf('2024-01-01'), g1 = cal.gameDayOf('2054-01-01'), Y = 30;
  const rd = new Array(12).fill(0), mm = new Array(12).fill(0), T = new Array(12).fill(0), hrs = new Array(12).fill(0), hi = new Array(12).fill(0), nd = new Array(12).fill(0), ph = new Array(12).fill(0);
  let jump = 0, prevT = null;
  for (let g = g0; g < g1; g++) {
    const m = cal.day(g).month - 1; let dm = 0, mx = -99; nd[m]++;
    for (let h = 0; h < 24; h++) {
      const s = cl.state((g - 1) * 24 + h + 0.5);
      dm += s.rainMm; T[m] += s.tempC; hrs[m]++; mx = Math.max(mx, s.tempC); if (s.precip !== 'none') ph[m]++;
      if (prevT !== null) jump = Math.max(jump, Math.abs(s.tempC - prevT)); prevT = s.tempC;
    }
    hi[m] += mx; if (dm >= 1) rd[m]++; mm[m] += dm;
  }
  console.log('  month  rain days (normal)   rain mm (normal)    mean °C (normal)   mean max °C   precip hours %');
  let rdBad = 0, tBad = 0;
  for (let m = 0; m < 12; m++) {
    const r = rd[m] / Y, tm = T[m] / hrs[m];
    if (Math.abs(r - NORMALS.rainDays[m]) / NORMALS.rainDays[m] > 0.12) rdBad++;
    if (Math.abs(tm - NORMALS.tempC[m]) > 0.6) tBad++;
    console.log(`  ${String(m + 1).padStart(5)}  ${r.toFixed(1).padStart(9)} (${NORMALS.rainDays[m].toFixed(1).padStart(4)})   ${(mm[m] / Y).toFixed(0).padStart(8)} (${NORMALS.rainMm[m].toFixed(0).padStart(4)})   ${tm.toFixed(1).padStart(9)} (${NORMALS.tempC[m].toFixed(1).padStart(4)})   ${(hi[m] / nd[m]).toFixed(1).padStart(10)}   ${(100 * ph[m] / hrs[m]).toFixed(1).padStart(10)}`);
  }
  const annRd = rd.reduce((a, b) => a + b) / Y, annMm = mm.reduce((a, b) => a + b) / Y;
  let tyN = 0; for (let y = 2024; y < 2054; y++) tyN += cl.typhoons(y).length;
  console.log(`  annual: ${annRd.toFixed(1)} rain days (113), ${annMm.toFixed(0)} mm (1728); typhoon near passes ${(tyN / Y).toFixed(2)}/yr; max hourly temp step ${jump.toFixed(2)} °C`);
  ok(rdBad === 0, 'monthly rain days within 12% of normals');
  ok(tBad === 0, 'monthly mean temps within 0.6 °C of normals');
  ok(Math.abs(annRd - 113) / 113 < 0.05 && Math.abs(annMm - 1728) / 1728 < 0.08, 'annual rain days and total');
  ok(Math.abs(hi[7] / nd[7] - 32.2) < 1.2, 'August mean max near 32.2 °C');
  ok(tyN / Y > 0.6 && tyN / Y < 2, 'typhoon passes 1–2 a year');
  ok(jump < 2.5, 'temperature continuous hour to hour');
  // typhoon visible in forecast ahead, and in state while passing
  const ty = cl.typhoons(2026)[0] || cl.typhoons(2027)[0];
  const fc = cl.forecast(ty.peakT - 96, 7);
  ok(fc.typhoon && fc.typhoon.id === ty.id, 'typhoon announced ~4 days ahead in forecast');
  const sp = cl.state(ty.peakT);
  ok(sp.typhoon && sp.typhoon.phase === 'passing' && sp.windMs >= 10, 'typhoon in state at closest approach');
  console.log(`  ${ty.name} ${ty.date}: forecast says "${fc.typhoon?.text}"; at peak ${sp.windMs} m/s, ${sp.rainMm} mm/h, ${sp.precip}`);
  // forecast determinism and skill
  ok(JSON.stringify(cl.forecast(32117.5, 7)) === JSON.stringify(cl2.forecast(32117.5, 7)), 'forecast deterministic');
  let hit0 = 0, hit5 = 0, n0 = 0;
  for (let g = g0; g < g0 + 3000; g += 3) {
    const f = cl.forecast((g - 1) * 24 + 8, 6);
    const w0 = cl.day((g - 1) * 24).wet, w5 = cl.day((g + 4) * 24).wet;
    n0++; if ((f.days[0].pop >= 50) === w0) hit0++; if ((f.days[5].pop >= 50) === w5) hit5++;
  }
  console.log(`  forecast rain/no-rain accuracy: today ${(100 * hit0 / n0).toFixed(0)}%, +5 days ${(100 * hit5 / n0).toFixed(0)}%`);
  ok(hit0 / n0 > 0.9 && hit5 / n0 < hit0 / n0, 'forecast skill decays with lead');
  const s0 = cl.state(32117.5);
  ok(['clear', 'cloudy', 'rain'].includes(s0.label) && ['none', 'drizzle', 'rain', 'heavy'].includes(s0.precip) && typeof s0.snow === 'boolean', 'state shape');
  console.log('  sample state 2026-12-01 05:30:', JSON.stringify(s0));
  const ts = cl.tsuyu(2026); console.log(`  tsuyu 2026: ${ts.onset} → ${ts.end}`);
}

// ------------------------------------------------------------------ performance
section('performance');
{
  const cl = createClimate({ seed: 'takeshi', calendar: cal });
  // warm-up then a realistic tick stream (dt ≈ 0.033 game h) over 200 game days
  let t = 1338 * 24, n = 0, sink = 0;
  for (let i = 0; i < 2000; i++) { sink += cal.at(t).hour + cl.state(t).tempC; t += 0.0333; }
  const t0 = performance.now();
  for (let i = 0; i < 150000; i++) { const c = cal.at(t); const s = cl.state(t); sink += c.hour + s.tempC; t += 0.0333; n++; }
  const per = (performance.now() - t0) / n;
  // cold: random far-apart times (forces new year tables)
  const t1 = performance.now(); let m = 0;
  for (let i = 0; i < 20000; i++) { const tt = 20000 + ((i * 7919) % 700000) + 0.37; sink += cal.at(tt).hour + cl.state(tt).tempC; m++; }
  const perCold = (performance.now() - t1) / m;
  console.log(`  calendar.at + climate.state: ${(per * 1000).toFixed(2)} µs amortised (tick stream), ${(perCold * 1000).toFixed(2)} µs random access over 80 years`);
  ok(per < 0.05, 'amortised < 0.05 ms');
  void sink;
}

// ------------------------------------------------------------------ events
section('events');
{
  const dir = tmp();
  const lines = [];
  const ev = createEvents({ dir, log: (l) => lines.push(l) });
  const a = ev.emit({ type: 'illness', t: 30.5, actors: ['takeshi'], causes: [{ cond: 'sleepDebt', value: 3.2 }], effects: { cold: 1 }, text: 'caught a cold', line: '[health] Takeshi Moriyama has a cold' });
  const b = ev.emit({ type: 'clinic', t: 40, causes: [a], text: 'went to the clinic' });
  const c = ev.emit({ type: 'recovered', t: 100, causes: [b, a], perceived: 'partial' });
  ok(a === 'e2-1' && b === 'e2-2' && c === 'e5-3', `ids e<day>-<seq> (${a}, ${b}, ${c})`);
  ok(lines.length === 1 && lines[0].startsWith('[health]'), 'line goes to log');
  const ch = ev.chain(c, 3);
  ok(ch.causes.length === 2 && ch.causes[0].id === b && ch.causes[0].causes[0].id === a && ch.causes[0].causes[0].causes[0].cond === 'sleepDebt', 'chain walks causes');
  const cha = ev.chain(a, 3);
  ok(cha.effects.map((x) => x.id).join() === `${b},${c}` && cha.effects[0].effects[0].id === c, 'chain walks effects');
  ok(ev.recent({ type: 'clinic' }).length === 1 && ev.recent({ since: 35 }).length === 2 && ev.recent({ limit: 1 })[0].id === c, 'recent filters');
  // restart: ids continue, ring restored
  const before = fs.readFileSync(path.join(dir, 'events.jsonl'));
  const ev2 = createEvents({ dir });
  ok(ev2.get(a)?.text === 'caught a cold' && ev2.chain(a, 2).effects.length === 2, 'ring and reverse index restored');
  const d = ev2.emit({ type: 'walk', t: 120 });
  ok(d === 'e6-4', `ids continue after restart (${d})`);
  ok(fs.readFileSync(path.join(dir, 'events.jsonl')).subarray(0, before.length).equals(before), 'file only appended');
  // torn last line (crash mid-write): keep it, never reuse its seq, start clean on a new line
  fs.appendFileSync(path.join(dir, 'events.jsonl'), '{"id":"e6-5","t":121,"type":"tor');
  const sizeTorn = fs.statSync(path.join(dir, 'events.jsonl')).size;
  const ev3 = createEvents({ dir });
  const e = ev3.emit({ type: 'after-crash', t: 122 });
  ok(e === 'e6-6', `torn line's seq not reused (${e})`);
  const raw = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  ok(raw.split('\n').filter(Boolean).slice(-1)[0].includes('after-crash') && fs.statSync(path.join(dir, 'events.jsonl')).size > sizeTorn, 'record after torn line is intact');
  ok(createEvents({ dir }).stats().tornLinesOnBoot === 1 && createEvents({ dir }).emit({ type: 'x', t: 130 }) === 'e6-7', 'reboot after torn line ok');

  // real kill -9 mid-stream: a child appends as fast as it can and is killed
  const dir2 = tmp();
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createEvents } from ${JSON.stringify(path.join(CORE, 'events.mjs'))};
    const ev = createEvents({ dir: ${JSON.stringify(dir2)} });
    let t = 0; const pad = 'x'.repeat(2000);
    process.stdout.write('go\\n');
    for (;;) { ev.emit({ type: 'tick', t: (t += 0.01), text: pad }); }
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res) => child.stdout.once('data', res));
  await new Promise((res) => setTimeout(res, 300));
  child.kill('SIGKILL');
  await new Promise((res) => child.once('exit', res));
  const evK = createEvents({ dir: dir2 });
  const lastSeq = evK.lastSeq;
  const next = evK.emit({ type: 'resumed', t: 1e4 });
  const all = fs.readFileSync(path.join(dir2, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
  let parsed = 0, seqs = [];
  for (const l of all) { try { const o = JSON.parse(l); parsed++; seqs.push(+o.id.split('-')[1]); } catch { /* torn */ } }
  const mono = seqs.every((s, i) => !i || s > seqs[i - 1]);
  console.log(`  kill -9 after ~300 ms: ${parsed} intact records, ${all.length - parsed} torn, resumed with ${next} (last seq ${lastSeq})`);
  ok(parsed > 10 && all.length - parsed <= 1 && mono && next === `e417-${lastSeq + 1}`, 'kill -9: intact, monotonic, continues');
  // disk lookup beyond the ring
  const dir3 = tmp();
  const ev4 = createEvents({ dir: dir3, ringSize: 100 });
  const first = ev4.emit({ type: 'first', t: 1, text: 'the very first' });
  let prev = first, mid = null;
  for (let i = 0; i < 3000; i++) { prev = ev4.emit({ type: 'n', t: 1 + i * 0.1, causes: [prev], text: 'y'.repeat(200) }); if (i === 1500) mid = prev; }
  ok(ev4.recent({ limit: 1e6 }).length <= 120, 'ring bounded');
  ok(ev4.get(first)?.text === 'the very first', 'old event fetched from disk');
  const ev5 = createEvents({ dir: dir3, ringSize: 100 });
  ok(ev5.get(mid)?.id === mid && ev5.get('e7-999999') === null && ev5.chain(mid, 3).causes[0].causes[0].causes[0].type === 'n', `disk binary search by seq (${mid})`);
  // determinism: same inputs → byte-identical streams
  const run = () => { const dd = tmp(); const L = createLife({ dir: dd, seed: 's1' }); let p = null; for (let i = 0; i < 200; i++) { const tt = i * 0.7; if (L.rng.draw(0.3, 'ev', i)) p = L.events.emit({ type: L.rng.pick(['a', 'b', 'c'], 'ty', i), t: tt, causes: p ? [p, { cond: 'rain', value: L.climate.state(tt).rainMm }] : [], effects: { v: L.rng.normal(0, 1, 'v', i) } }); } return fs.readFileSync(path.join(dd, 'events.jsonl')); };
  ok(run().equals(run()), 'byte-identical event streams');
}

// ------------------------------------------------------------------ store
section('store');
{
  const root = tmp(), dir = path.join(root, 'life');
  const st = lifeStore(dir);
  ok(st.read('body') === null, 'missing → null');
  st.write('body', { schema: 1, v: 1 });
  st.write('body', { schema: 1, v: 2 });
  ok(st.read('body').v === 2 && JSON.parse(fs.readFileSync(path.join(dir, 'body.json.prev'), 'utf8')).v === 1, 'atomic write keeps .prev');
  fs.writeFileSync(path.join(dir, 'body.json'), '{"schema":1,"v":');           // torn main file
  ok(st.read('body').v === 1, 'torn main file falls back to .prev');
  st.append('archive', { a: 1 }); st.append('archive', { a: 2 }); st.append('archive', { a: 3 });
  ok(st.tail('archive', 2).map((x) => x.a).join() === '2,3', 'append + tail');
  let threw = false; try { st.write('../evil', {}); } catch { threw = true; }
  ok(threw, 'names cannot escape the dir');
  const snap = st.snapshot('deploy v2');
  ok(snap.startsWith(path.join(root, 'life-backups')) && fs.existsSync(path.join(snap, 'archive.jsonl')) && fs.existsSync(path.join(snap, 'body.json.prev')), `snapshot → ${path.relative(root, snap)}`);
}

// ------------------------------------------------------------------ index / hub / budget
section('index');
{
  const L = createLife({ dir: tmp(), seed: 'takeshi', town: { places: [] }, log: () => {} });
  L.hub.register({ name: 'body', tick() {} });
  ok(L.hub.get('body') && L.hub.all().length === 1, 'hub register/get/all');
  let dup = false; try { L.hub.register({ name: 'body' }); } catch { dup = true; }
  ok(dup, 'duplicate module rejected');
  const deps = L.deps({ mindView: () => ({}) });
  ok(deps.rng && deps.events && deps.store && deps.calendar && deps.climate && deps.hub && deps.budget && deps.mindView, 'deps object');
  const B = createBudget({ perDay: 10 });
  let low = 0, high = 0;
  for (let i = 0; i < 20; i++) if (B.request('chapter', 0.2, 5)) low++;
  for (let i = 0; i < 20; i++) if (B.request('rescue', 1, 6)) high++;
  ok(low === 5 && high === 5 && B.stats().used === 10, `budget: low-priority capped (${low}), high gets the rest (${high})`);
  ok(B.request('chapter', 0.2, 30) && B.stats().day === 2 && B.stats().used === 1, 'budget resets each game day');
  B.connect(() => false); ok(!B.request('x', 1, 31), 'budget delegates when connected');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
