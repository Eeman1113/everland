// lifelog/classic.js: the original Life Log views (Now hero, live brain graph, numbers, people/places/projects/memories tables,
// the full virtualized log) — kept as they were, extended for Persistent Life (date/season/age/weather, plan vs actual, cause chain).
/* global d3 */
import { $, esc, yen, hhmm, css, cap, trunc, showTip, hideTip, frame, color, feelColor, hbar, table, DAYS, gtime, fmtDate, dateOfDay, causesHtml, chainLink, realStamp } from './util.js';
import { S, L, KINDS, ACT_COLOR, ACT_LABEL, actOfPlan, serverGameTime, EV } from './store.js';

// ============================================================== Now
export function renderNow() {
  const p = S.presence, m = S.mind; if (!p) return;
  const r = p.resident, id = m?.identity || {};
  L.me = r.name || L.me;
  $('name').textContent = r.name; if (!$('av').querySelector('img')) $('av').textContent = (r.name || 'T')[0]; // his portrait (rendered from his 3D model) stays
  const age = S.life?.age ?? null;
  $('idline').textContent = [age != null ? `${age}` : id.age && `${id.age}`, id.pronouns, id.origin && `from ${id.origin}`, `counter staff at ${r.work?.name || 'his work'}`].filter(Boolean).join(' · ');
  const t = serverGameTime(p), day = Math.floor(t / 24) + 1, dow = p.clock.dow;
  const ck = S.life?.clock, w = S.life?.weather;
  const when = ck ? `${ck.dayName}, ${fmtDate(ck.date)} · ${hhmm(t - Math.floor(t / 24) * 24)}` : `Day ${day}, ${DAYS[dow] || ''} ${hhmm(t - Math.floor(t / 24) * 24)}`;
  $('doing').innerHTML = `<b>${esc(cap(r.doing || r.activity || ''))}</b> <span class="muted">· ${esc(when)} · ${esc(w ? `${w.label}, ${w.tempC}°C` : p.clock.weather || '')}</span>`;
  // the calendar and the sky (core: calendar.at, climate.state)
  if (ck) {
    const chips = [`game day ${ck.gameDay ?? day}`, cap(ck.season), ck.holiday && `🎌 ${ck.holiday}`, ...(ck.periods || []).map((x) => x.replace(/-/g, ' ')), ck.isOffDay ? 'day off (calendar)' : null, `sun ${hhmm(ck.sunrise)}–${hhmm(ck.sunset)}`, ck.moonName && `moon: ${ck.moonName}`].filter(Boolean);
    $('nowCal').innerHTML = chips.map((c) => `<span class="tag">${esc(c)}</span>`).join(' ');
  } else $('nowCal').innerHTML = '';
  if (w) $('nowWx').innerHTML = `<b>${esc(cap(w.label))}</b> ${w.tempC}°C <span class="muted">(feels ${w.feelsC}°C · today ${w.dayMinC}–${w.dayMaxC}°C)</span> · ${w.precip && w.precip !== 'none' ? `<b>${esc(w.precip)}</b> ${w.rainMm} mm/h` : 'no rain'} · wind ${w.windMs} m/s ${esc(w.windDir || '')} · humidity ${w.humidity}%${w.snow ? ' · snow' : ''}`;
  else $('nowWx').innerHTML = '';
  const bub = (p.bubbles || []).filter((b) => b.untilMs > Date.now()).slice(-2);
  const bb = $('bubble'); if (bub.length || p.chat) { bb.style.display = 'block'; bb.innerHTML = (p.chat ? `<span class="muted">Talking with</span> <b>${esc(p.chat.name)}</b>${p.chat.job ? ` <span class="muted">(${esc(p.chat.job)})</span>` : ''}<br>` : '') + bub.map((b) => `<span class="muted">${b.who === 'me' ? esc(r.name.split(' ')[0]) : esc(p.chat?.name?.split(' ')[0] || 'them')}:</span> “${esc(b.text)}”`).join('<br>'); } else bb.style.display = 'none';
  const n = S.body?.needs || {};
  $('needs').innerHTML = [['Fed', 1 - (n.hunger ?? 0)], ['Rested', n.energy ?? 0], ['Social', 1 - (n.social ?? 0)], ['Fun', 1 - (n.fun ?? 0)]].map(([k, v]) => `<span>${k}</span><div class="bar"><i style="width:${Math.round(Math.max(0, Math.min(1, v)) * 100)}%"></i></div><span class="mono">${Math.round(v * 100)}%</span>`).join('');
  renderNowBody();
  renderPlan(t);
}
function renderNowBody() {
  const b = S.parts.body, ps = S.parts.psyche, el = $('nowBody'); if (!el) return;
  if (!b && !ps) { el.innerHTML = S.lifeOk === false ? '' : '<span class="muted">waiting for the body and mood…</span>'; return; }
  const bits = [];
  if (ps?.affect?.now) { const a = ps.affect.now; bits.push(`mood <b>${esc(a.label)}</b> <span class="muted">(valence ${a.valence > 0 ? '+' : ''}${a.valence.toFixed(2)}, arousal ${a.arousal.toFixed(2)}, stress ${(a.stress ?? 0).toFixed(2)})</span>`); }
  if (b) {
    bits.push(`body: pain ${b.painMax ?? 0}/10${b.painWhere ? ` (${esc(b.painWhere)})` : ''} · ${b.temperature}°C · sleep debt ${b.sleep?.debtH ?? '—'} h · ${b.weightKg} kg`);
    const conds = (b.conditions || []).map((c) => c.dx?.label || c.label || c.id);
    if (conds.length) bits.push(`<b class="neg">unwell:</b> ${esc(conds.join(', '))}`);
    if (b.care?.inpatient) bits.push(`<b class="neg">in hospital</b> (${esc(b.care.inpatient.place || '')})`);
    if (b.vital != null && b.vitalFloor && b.vital <= b.vitalFloor.critical) bits.push(`<b class="neg">vital ${b.vital} — critical (rescue path armed)</b>`);
  }
  el.innerHTML = bits.join('<br>');
}
/** Today's plan (mind.plan) against what he actually did (today's decisions in the log, game-timed). */
function renderPlan(t) {
  const m = S.mind, pl = m?.plan, blocks = pl?.blocks || [], h = t - Math.floor(t / 24) * 24, today = Math.floor(t / 24) + 1;
  $('planSrc').textContent = pl ? `day ${pl.day}${pl.src ? ' · ' + pl.src : ''}${pl.mood ? ' · mood ' + pl.mood : ''}` : '';
  const pos = (x) => `${(Math.max(0, Math.min(24, x)) / 24) * 100}%`;
  const lane = (segs) => segs.map((s) => `<div class="seg${s.off ? ' off' : ''}" style="left:${pos(s.a)};width:calc(${pos(s.b)} - ${pos(s.a)});background:${s.c}" data-tip="${esc(s.tip)}">${esc(s.label)}</div>`).join('');
  const planSegs = blocks.map((b) => ({ a: b.from, b: b.to, c: ACT_COLOR[actOfPlan(b.do)] || '#a89a88', label: b.do.replace(/^(eat|cafe|shop):/, ''), tip: `plan ${hhmm(b.from)}–${hhmm(b.to)} ${b.do}: ${b.intent || ''}` }));
  // actual: decisions of today (each lasts until the next decision or its own hours)
  const dec = L.entries.filter((e) => e.kind === 'decide' && e.day === today && e.t != null);
  const act = dec.map((e, i) => { const a = e.t - (today - 1) * 24, nx = dec[i + 1] ? dec[i + 1].t - (today - 1) * 24 : Math.min(h, a + (e.hours || 1)); return { a, b: Math.max(a + 0.05, Math.min(nx, a + (e.hours || 24))), c: ACT_COLOR[e.act] || '#a89a88', label: ACT_LABEL[e.act] || e.act, off: !e.planned, tip: `${hhmm(a)} ${e.text.split('\n')[0]}${e.planned ? '' : ' — off plan'}` }; });
  const offN = act.filter((s) => s.off).length;
  $('planBar').innerHTML = blocks.length || act.length ? `<div class="lane"><span class="ln">plan</span><div class="track">${lane(planSegs)}<span class="now" style="left:${pos(h)}"></span></div></div><div class="lane"><span class="ln">did</span><div class="track">${lane(act)}<span class="now" style="left:${pos(h)}"></span></div></div><div class="ticks">${[0, 6, 12, 18, 24].map((x) => `<span style="left:${pos(x)}">${String(x).padStart(2, '0')}</span>`).join('')}</div>` : '';
  $('planBar').querySelectorAll('.seg').forEach((s) => { s.onmousemove = (e) => showTip(e, esc(s.dataset.tip)); s.onmouseleave = hideTip; });
  $('planDiff').innerHTML = act.length ? `${act.length} decisions today · <b>${offN}</b> off the plan${offN ? ' (outlined)' : ''} <span class="muted">· source: mind.plan + today's decision lines in the log</span>` : '<span class="muted">No decisions logged yet today.</span>';
  if (blocks.length) $('planList').innerHTML = blocks.map((b) => `<li class="${h >= b.from && h < b.to ? 'cur' : ''}"><span class="mono">${hhmm(b.from)}–${hhmm(b.to)}</span><span>${esc(b.do)} · <span class="muted">${esc(b.intent || '')}</span>${b.say ? ` <i class="muted">“${esc(b.say)}”</i>` : ''}</span></li>`).join('');
  else $('planList').innerHTML = '<li class="muted">No plan yet today.</li>';
}
/** Why he is doing what he is doing: the newest action event and its causes (event store). */
export function renderNowCause() {
  const el = $('nowCause'); if (!el) return;
  if (EV.ok === false) { el.innerHTML = '<span class="muted">The event store (/api/brain/events) is not on this server yet.</span>'; return; }
  const me = L.me.toLowerCase();
  let ev = null;
  for (let i = EV.list.length - 1; i >= 0 && !ev; i--) { const e = EV.list[i]; if (['activityStart', 'decision', 'decided', 'action'].includes(e.type) || (e.type.startsWith('activity') && (!e.actors || e.actors.some((a) => String(a).toLowerCase().includes('takeshi') || String(a).toLowerCase() === me)))) ev = e; }
  if (!ev) { el.innerHTML = '<span class="muted">No action events yet — the causes of what he is doing will show here.</span>'; return; }
  el.innerHTML = `<b>${esc(ev.text || ev.type)}</b> <span class="mono muted">${esc(gtime(ev.t))}</span><div style="margin-top:4px">because: ${causesHtml(ev.causes, EV.byId)}</div><div style="margin-top:4px">${chainLink(ev.id, 'open its cause chain →')}</div>`;
}

// ============================================================== aggregates (from the whole log)
export function aggregate() {
  const E = L.entries, A = { earned: 0, spent: 0, tram: 0, talks: 0, decisions: 0, words: 0, places: new Map(), projects: new Map(), acts: new Map(), heat: new Map(), spend: new Map(), talk: new Map(), hours: new Map(), wallet: [] };
  for (const e of E) {
    if (e.kind === 'earn') { A.earned += e.amount; bump(A.hours, hourKey(e.ts), 'earn', e.amount); }
    else if (e.kind === 'pay' || (e.kind === 'buy' && e.amount)) { A.spent += e.amount; addMap(A.spend, e.place, e.amount); bump(A.hours, hourKey(e.ts), 'spend', e.amount); const p = place(A, e.place); p.spent += e.amount; }
    else if (e.kind === 'rent') { A.spent += e.amount; addMap(A.spend, 'Rent', e.amount); bump(A.hours, hourKey(e.ts), 'spend', e.amount); }
    else if (e.kind === 'scooter') A.scooter = (A.scooter || 0) + 1;
    else if (e.kind === 'tram') { A.tram++; A.spent += e.amount; addMap(A.spend, 'Tram fares', e.amount); bump(A.hours, hourKey(e.ts), 'spend', e.amount); }
    else if (e.kind === 'arrive') { const p = place(A, e.place); p.n++; if (e.mins != null) { p.mins += e.mins; p.mn++; } p.last = e.ts; }
    else if (e.kind === 'talk' && e.start) { A.talks++; addMap(A.talk, e.person, 1); }
    else if (e.kind === 'call' && e.people) { A.talks++; for (const p of e.people) addMap(A.talk, p, 1); }
    else if (e.kind === 'call' && e.person) { A.talks++; addMap(A.talk, e.person, 1); }
    else if (e.kind === 'project') { const p = A.projects.get(e.project) || { name: e.project, n: 0, hours: 0, last: 0 }; p.n++; p.last = e.ts; A.projects.set(e.project, p); }
    else if (e.kind === 'decide') {
      A.decisions++; const a = e.act || 'other', c = A.acts.get(a) || { n: 0, h: 0 }; c.n++; c.h += e.hours || 0; A.acts.set(a, c);
      if (e.gh != null) { const k = a + '|' + Math.floor(e.gh); A.heat.set(k, (A.heat.get(k) || 0) + 1); }
      if (e.project) { const p = A.projects.get(e.project) || { name: e.project, n: 0, hours: 0, last: 0 }; p.hours += e.hours || 0; A.projects.set(e.project, p); }
    } else if (e.kind === 'speech') A.words++;
    if (e.wallet != null) A.wallet.push({ ts: e.ts, v: e.wallet });
    const w = e.kind === 'system' && e.text.match(/wallet ¥([\d,]+)/); if (w) A.wallet.push({ ts: e.ts, v: +w[1].replace(/,/g, '') });
    bump(A.hours, hourKey(e.ts), 'n', 1);
  }
  if (S.mind?.wallet != null) A.wallet.push({ ts: Date.now(), v: S.mind.wallet, now: true });
  return A;
}
const hourKey = (ts) => Math.floor(ts / 3600e3) * 3600e3;
function bump(map, k, f, v) { const o = map.get(k) || { ts: k, n: 0, earn: 0, spend: 0 }; o[f] += v; map.set(k, o); }
function addMap(m, k, v) { m.set(k, (m.get(k) || 0) + v); }
function place(A, name) { let p = A.places.get(name); if (!p) A.places.set(name, (p = { name, n: 0, mins: 0, mn: 0, spent: 0, last: 0 })); return p; }

export function renderStats(A) {
  const E = L.entries, first = E[0], m = S.mind;
  const days = first ? (Date.now() - first.ts) / 86400e3 : 0;
  const gdays = S.presence ? Math.floor(serverGameTime(S.presence) / 24) + 1 - Math.floor((m?.born || 0) / 24) : 0;
  const acc = S.parts.economy?.accounts;
  const st = [
    [acc ? yen(acc.total) : m?.wallet != null ? yen(m.wallet) : '—', acc ? `cash ${yen(acc.cash)} · bank ${yen(acc.bank)} · IC ${yen(acc.ic)}` : 'in his wallet now'],
    [gdays.toLocaleString(), `game days lived (${days.toFixed(1)} real days)`],
    [E.length.toLocaleString(), 'moments in the log'],
    [A.decisions.toLocaleString(), 'decisions made'],
    [yen(A.earned), 'earned at work (logged)'],
    [yen(A.spent), `spent (logged: shops, trams${A.spend.has('Rent') ? ', rent' : ''}) · rent is ¥2,000 a night (≈ ${yen(2000 * Math.max(0, gdays))} over his life; logged since 28 Dec)`],
    [Object.keys(m?.rels || {}).length.toString(), `people he knows · ${A.talks.toLocaleString()} conversations`],
    [(m?.mem?.length ?? 0).toString(), `memories kept · ${A.projects.size} projects explored`],
  ];
  $('stats').innerHTML = st.map(([b, s]) => `<div class="card stat"><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join('');
  if (first) $('numRange').textContent = `${realStamp(first.ts)} → now`;
}

// ============================================================== the numbers (existing charts)
export function chartMoney(A) {
  const F = frame('cMoney', { t: 12, r: 64, b: 28, l: 56 }); const rows = [...A.hours.values()].sort((a, b) => a.ts - b.ts);
  if (!rows.length) return;
  const x = d3.scaleTime().domain([rows[0].ts, Math.max(Date.now(), rows[rows.length - 1].ts + 3600e3)]).range([0, F.w]);
  const y = d3.scaleLinear().domain([-(d3.max(rows, (d) => d.spend) || 1), d3.max(rows, (d) => d.earn) || 1]).nice().range([F.h, 0]);
  const bw = Math.max(1, x(rows[0].ts + 3600e3) - x(rows[0].ts) - 1);
  F.g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(6).tickSize(-F.w).tickFormat('')).call((g) => g.select('.domain').remove());
  const tipf = (e, d) => showTip(e, `${realStamp(d.ts)}<br>earned <b>${yen(d.earn)}</b> · spent <b>${yen(d.spend)}</b>`);
  F.g.append('g').selectAll('rect.e').data(rows).join('rect').attr('x', (d) => x(d.ts)).attr('width', bw).attr('y', (d) => y(d.earn)).attr('height', (d) => y(0) - y(d.earn)).attr('fill', css('--gold')).on('mousemove', tipf).on('mouseleave', hideTip);
  F.g.append('g').selectAll('rect.s').data(rows).join('rect').attr('x', (d) => x(d.ts)).attr('width', bw).attr('y', y(0)).attr('height', (d) => y(-d.spend) - y(0)).attr('fill', css('--red')).on('mousemove', tipf).on('mouseleave', hideTip);
  F.g.append('line').attr('x1', 0).attr('x2', F.w).attr('y1', y(0)).attr('y2', y(0)).attr('stroke', css('--ink-3'));
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).ticks(Math.max(3, F.w / 120)));
  F.g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(6).tickFormat((v) => yen(Math.abs(v))));
  if (A.wallet.length) {
    const wy = d3.scaleLinear().domain([0, d3.max(A.wallet, (d) => d.v) * 1.08]).range([F.h, 0]);
    F.g.append('g').attr('class', 'axis').attr('transform', `translate(${F.w},0)`).call(d3.axisRight(wy).ticks(5).tickFormat((v) => '¥' + d3.format('~s')(v)));
    F.g.append('path').datum(A.wallet).attr('fill', 'none').attr('stroke', css('--teal')).attr('stroke-width', 1.5).attr('stroke-dasharray', '3 3').attr('d', d3.line().x((d) => x(d.ts)).y((d) => wy(d.v)));
    F.g.append('g').selectAll('circle').data(A.wallet).join('circle').attr('cx', (d) => x(d.ts)).attr('cy', (d) => wy(d.v)).attr('r', (d) => (d.now ? 5 : 3.5)).attr('fill', css('--teal')).attr('stroke', css('--card'))
      .on('mousemove', (e, d) => showTip(e, `${d.now ? 'now' : realStamp(d.ts)}<br>wallet <b>${yen(d.v)}</b>`)).on('mouseleave', hideTip);
  }
}
export function chartActs(A) { hbar('cActs', [...A.acts].map(([k, c]) => ({ k, label: ACT_LABEL[k] || k, v: c.n, h: c.h })).sort((a, b) => b.v - a.v), (x) => ACT_COLOR[x.k] || '#a89a88', (v) => v.toLocaleString() + '×', (x) => `${x.h.toFixed(0)} game h planned`); }
export function chartSpend(A) { hbar('cSpend', [...A.spend].map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v).slice(0, 12), css('--red'), yen); }
export function chartTalk(A) {
  const rels = Object.values(S.mind?.rels || {}); const fe = new Map(rels.map((r) => [r.name, r.feeling]));
  hbar('cTalk', [...A.talk].map(([k, v]) => ({ k, v, f: fe.get(k) })).sort((a, b) => b.v - a.v).slice(0, 12), (d) => feelColor(d.f ?? 0), (v) => v + '×', (d) => (d.f != null ? `feels ${d.f > 0 ? '+' : ''}${d.f}` : ''));
}
export function chartHeat(A) {
  const acts = [...A.acts].sort((a, b) => b[1].n - a[1].n).map(([k]) => k).slice(0, 11);
  const F = frame('cHeat', { t: 6, r: 8, b: 26, l: 82 });
  const x = d3.scaleBand().domain(d3.range(24)).range([0, F.w]).padding(0.06), y = d3.scaleBand().domain(acts).range([0, F.h]).padding(0.08);
  const max = d3.max([...A.heat.values()]) || 1;
  for (const a of acts) for (let hh = 0; hh < 24; hh++) {
    const v = A.heat.get(a + '|' + hh) || 0;
    F.g.append('rect').attr('x', x(hh)).attr('y', y(a)).attr('width', x.bandwidth()).attr('height', y.bandwidth()).attr('rx', 2)
      .attr('fill', v ? ACT_COLOR[a] || '#a89a88' : css('--paper-2')).attr('fill-opacity', v ? 0.18 + 0.82 * Math.sqrt(v / max) : 1)
      .on('mousemove', (e) => showTip(e, `<b>${ACT_LABEL[a] || a}</b> at ${String(hh).padStart(2, '0')}:00<br>${v} decisions`)).on('mouseleave', hideTip);
  }
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).tickValues([0, 3, 6, 9, 12, 15, 18, 21]).tickFormat((d) => String(d).padStart(2, '0'))).call((g) => g.select('.domain').remove());
  F.g.append('g').attr('class', 'axis').call(d3.axisLeft(y).tickFormat((d) => ACT_LABEL[d] || d).tickSize(0)).call((g) => g.select('.domain').remove());
}
export function chartPulse(A) {
  const F = frame('cPulse', { t: 8, r: 14, b: 26, l: 40 }); const rows = [...A.hours.values()].sort((a, b) => a.ts - b.ts); if (!rows.length) return;
  const x = d3.scaleTime().domain([rows[0].ts, Math.max(Date.now(), rows[rows.length - 1].ts + 3600e3)]).range([0, F.w]), y = d3.scaleLinear().domain([0, d3.max(rows, (d) => d.n)]).nice().range([F.h, 0]);
  F.g.append('path').datum(rows).attr('fill', color(css('--blue'), 0.18)).attr('d', d3.area().x((d) => x(d.ts)).y0(F.h).y1((d) => y(d.n)).curve(d3.curveStepAfter));
  F.g.append('path').datum(rows).attr('fill', 'none').attr('stroke', css('--blue')).attr('stroke-width', 1.4).attr('d', d3.line().x((d) => x(d.ts)).y((d) => y(d.n)).curve(d3.curveStepAfter));
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).ticks(Math.max(3, F.w / 120)));
  F.g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(4));
  F.svg.on('mousemove', (e) => { const [mx] = d3.pointer(e, F.g.node()); const t = x.invert(mx), d = rows[d3.bisector((r) => r.ts).left(rows, +t) - 1]; if (d) showTip(e, `${realStamp(d.ts)}<br><b>${d.n}</b> moments`); }).on('mouseleave', hideTip);
}
export function renderNumbers() { const A = S.agg; if (!A) return; chartMoney(A); chartActs(A); chartSpend(A); chartTalk(A); chartHeat(A); chartPulse(A); renderPlaces(A); }

// ============================================================== tables
const T = { ppl: {}, pl: {}, pr: {}, mem: {} };
export function feelBar(f) { f = Math.max(-5, Math.min(5, f || 0)); const w = Math.abs(f) * 5, l = f >= 0 ? 50 : 50 - w; return `<span class="feel"><i style="left:${l}%;width:${w}%;background:${feelColor(f)}"></i></span><span class="mono">${f > 0 ? '+' : ''}${f}</span>`; }
export const gstamp = (t) => (t == null ? '' : gtime(t));
export function renderPeopleTable() {
  const live = Object.values(S.mind?.rels || {}), arch = (S.archive || []).filter((a) => a.kind === 'person' && !live.some((r) => r.key === a.item.key)).map((a) => ({ ...a.item, archived: a.wall }));
  const q = $('pplQ').value.toLowerCase(), rels = [...live, ...arch];
  $('pplCount').textContent = live.length + ' people' + (arch.length ? ` · ${arch.length} archived` : '');
  const rows = rels.filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q));
  table('pplT', [
    { k: 'name', label: 'Name', sort: true, html: (r) => `<b>${esc(r.name)}</b>${r.coworker ? ' <span class="tag">coworker</span>' : ''}${r.archived ? ' <span class="tag">archived</span>' : ''}${r.occupation ? `<br><span class="muted">${esc(r.occupation)}</span>` : ''}` },
    { k: 'how', label: 'How he knows them', html: (r) => esc(r.how || '') },
    { k: 'feeling', label: 'Feeling', html: (r) => feelBar(r.feeling) },
    { k: 'talks', label: 'Talks', num: true, html: (r) => (r.talks || 0).toLocaleString() },
    { k: 'lastTalk', label: 'Last talk', v: (r) => r.lastTalk || 0, html: (r) => `<span class="mono">${gstamp(r.lastTalk)}</span>` },
    { k: 'notes', label: 'His notes · last words', html: (r) => `${esc(r.notes || '')}${r.last ? `<br><i class="muted">“${esc(r.last)}”</i>` : ''}` },
  ], rows, T.ppl, renderPeopleTable);
}
export function renderPlaces(A) {
  A ||= S.agg; if (!A) return;
  const q = $('plQ').value.toLowerCase(), rows = [...A.places.values()].filter((p) => !q || String(p.name).toLowerCase().includes(q));
  table('plT', [
    { k: 'name', label: 'Place', html: (p) => esc(p.name) },
    { k: 'n', label: 'Visits', num: true, sort: true, html: (p) => p.n.toLocaleString() },
    { k: 'avg', label: 'Avg trip', num: true, v: (p) => (p.mn ? p.mins / p.mn : 0), html: (p) => (p.mn ? Math.round(p.mins / p.mn) + ' min' : '—') },
    { k: 'spent', label: 'Spent', num: true, html: (p) => (p.spent ? yen(p.spent) : '—') },
    { k: 'last', label: 'Last visit', num: true, html: (p) => `<span class="mono">${p.last ? realStamp(p.last) : ''}</span>` },
  ], rows, T.pl, () => renderPlaces());
  const q2 = $('prQ').value.toLowerCase(), pr = [...A.projects.values()].filter((p) => !q2 || p.name.toLowerCase().includes(q2));
  table('prT', [
    { k: 'name', label: 'Project', html: (p) => esc(p.name) },
    { k: 'n', label: 'Visits', num: true, sort: true, html: (p) => p.n.toLocaleString() },
    { k: 'hours', label: 'Game hours', num: true, html: (p) => p.hours.toFixed(1) },
    { k: 'last', label: 'Last visit', num: true, html: (p) => `<span class="mono">${p.last ? realStamp(p.last) : ''}</span>` },
  ], pr, T.pr, () => renderPlaces());
}
export function renderMindBasics() {
  const m = S.mind; if (!m) return; const id = m.identity || {};
  const f = (k, l) => (id[k] ? `<dt>${l}</dt><dd>${esc(Array.isArray(id[k]) ? id[k].join(', ') : id[k])}</dd>` : '');
  $('ident').innerHTML = f('personality', 'Personality') + f('background', 'Background') + f('likes', 'Likes') + f('dislikes', 'Dislikes') + f('quirks', 'Quirks') + f('speaking', 'Speaks') + f('origin', 'From') + (id.wakeWork != null ? `<dt>Sleep</dt><dd>up ${hhmm(id.wakeWork)} on workdays, ${hhmm(id.wakeOff ?? id.wakeWork)} off, bed ${hhmm(id.bedtime ?? 23)}</dd>` : '');
  $('beliefs').innerHTML = (m.beliefs || []).map((b) => `<li>${esc(b)}</li>`).join('');
  $('goals').innerHTML = (m.goals || []).map((g) => `<div class="goal"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(g.text)}</b><span class="mono">${g.progress ?? 0}%</span></div><div class="bar"><i style="width:${g.progress ?? 0}%"></i></div><div class="muted" style="font-size:12.5px">next: ${esc(g.next || '—')} · <span class="tag">${esc(g.status || '')}</span></div></div>`).join('') || '<p class="muted">No goals right now.</p>';
  $('story').textContent = m.story || '';
}
export function renderMem() {
  const arch = (S.archive || []).filter((a) => a.kind === 'memory').map((a) => ({ ...a.item, archived: a.wall }));
  const mem = [...(S.mind?.mem || []), ...arch], q = $('memQ').value.toLowerCase(), k = $('memK').value;
  $('memCount').textContent = `· ${(S.mind?.mem || []).length} in mind${arch.length ? ` · ${arch.length} archived (let go of, kept here)` : ''}`;
  const KL = { refl: 'reflection', day: 'day', thought: 'thought' };
  table('memT', [
    { k: 't', label: 'When (game)', sort: true, html: (r) => `<span class="mono">${gstamp(r.t)}</span>` },
    { k: 'k', label: 'Kind', html: (r) => `<span class="tag">${esc(KL[r.k] || r.k)}</span>${r.archived ? ' <span class="tag" title="no longer in his working memory; archived ' + esc(r.archived) + '">archived</span>' : ''}` },
    { k: 'imp', label: 'Weight', num: true, html: (r) => '●'.repeat(Math.round((r.imp || 0) / 2)) + `<span class="muted"> ${r.imp ?? ''}</span>` },
    { k: 'text', label: 'Memory', html: (r) => esc(r.text) },
  ], mem.filter((r) => (!k || r.k === k) && (!q || String(r.text).toLowerCase().includes(q))), T.mem, renderMem);
}

// ============================================================== the log viewer (virtual list)
export const V = { rows: [], tail: true, order: 'new', kinds: new Set(), q: '', re: null, H: 26, open: null };
export function buildChips() {
  const c = {}; for (const e of L.entries) c[e.kind] = (c[e.kind] || 0) + 1;
  $('chips').innerHTML = Object.keys(KINDS).filter((k) => c[k]).map((k) => `<button class="chip" data-k="${k}" aria-pressed="${V.kinds.has(k)}"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${KINDS[k].color};margin-right:5px"></span>${KINDS[k].label}<b>${c[k].toLocaleString()}</b></button>`).join('');
  $('chips').querySelectorAll('.chip').forEach((b) => b.onclick = () => { const k = b.dataset.k; V.kinds.has(k) ? V.kinds.delete(k) : V.kinds.add(k); buildChips(); filterLog(); });
}
export function setQuery(s) {
  V.q = s.trim(); V.re = null;
  const m = V.q.match(/^\/(.+)\/([a-z]*)$/); if (m) { try { V.re = new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i'); } catch { V.re = null; } }
  filterLog();
}
export function match(e) {
  if (V.kinds.size && !V.kinds.has(e.kind)) return false;
  if (!V.q) return true;
  if (V.re) return V.re.test(e.text) || V.re.test(e.game);
  return V.q.toLowerCase().split(/\s+/).every((w) => e.lc.includes(w) || e.wall.includes(w) || e.game.toLowerCase().includes(w));
}
export function filterLog() {
  V.rows = L.entries.filter(match); if (V.order === 'new') V.rows.reverse();
  $('logCount').textContent = `${V.rows.length.toLocaleString()} of ${L.entries.length.toLocaleString()} lines`;
  $('spacer').style.height = V.rows.length * V.H + 'px';
  if (V.tail) $('logbox').scrollTop = V.order === 'new' ? 0 : V.rows.length * V.H;
  drawLog();
}
function hl(s) {
  let h = esc(s);
  if (V.re) { try { const g = new RegExp(V.re.source, 'gi'); h = esc(s).replace(g, (m) => `<mark>${m}</mark>`); } catch { /* */ } }
  else if (V.q) for (const w of V.q.split(/\s+/).filter((w) => w.length > 1)) h = h.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`);
  return h;
}
export function drawLog() {
  const box = $('logbox'), sp = $('spacer'), top = box.scrollTop, n0 = Math.max(0, Math.floor(top / V.H) - 10), n1 = Math.min(V.rows.length, Math.ceil((top + box.clientHeight) / V.H) + 10);
  let html = '';
  for (let i = n0; i < n1; i++) {
    const e = V.rows[i], k = KINDS[e.kind] || KINDS.other;
    html += `<div class="row${e.fresh ? ' new' : ''}" data-i="${e.i}" style="top:${i * V.H}px"><span class="t">${esc(new Date(e.ts).toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</span><span class="g" title="${esc(e.day ? fmtDate(dateOfDay(e.day)) + ' (game day ' + e.day + ')' : '')}">${esc(e.game)}</span><span class="k" style="background:${k.color}">${esc(k.label.toLowerCase())}</span><span class="x">${hl(e.text.split('\n')[0])}</span></div>`;
  }
  sp.innerHTML = html;
}
export function openLine(i) {
  const e = L.entries[i]; if (!e) return; const d = $('detail');
  d.classList.add('open'); const k = KINDS[e.kind] || KINDS.other;
  const ctx = L.entries.slice(Math.max(0, i - 3), i + 4).map((x) => `<div class="mono" style="${x === e ? 'color:var(--red)' : 'opacity:.7'}">${esc(x.game)} · ${esc(trunc(x.text.split('\n')[0], 140))}</div>`).join('');
  // nearby events in the store (same game minute ±10) → cause chains
  const near = e.t != null ? EV.list.filter((x) => Math.abs(x.t - e.t) < 0.17).slice(0, 8) : [];
  d.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span><span class="k" style="background:${k.color}">${esc(k.label)}</span> <span class="mono">${esc(new Date(e.ts).toLocaleString())} · game ${esc(e.game)}${e.day ? ` · ${esc(fmtDate(dateOfDay(e.day)))} (day ${e.day})` : ''} · line ${(e.i + 1).toLocaleString()}</span></span><button class="btn" data-close="1">Close</button></div><pre>${hl(e.text)}</pre>${near.length ? `<h3 class="mini">Events at that moment (open a cause chain)</h3>${near.map((x) => `<div class="mono">${chainLink(x.id, x.type)} · ${esc(trunc(x.text || '', 120))}</div>`).join('')}` : ''}<h3 class="mini">Around it</h3>${ctx}`;
  d.querySelector('[data-close]').onclick = () => d.classList.remove('open');
  d.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ============================================================== the brain graph
const G = { nodes: new Map(), links: [], sim: null, svg: null, root: null, zoom: null, paused: false, byName: new Map() };
const TYPES = { me: { c: '#ffcf4a', l: 'Him' }, person: { c: '#c9b79c', l: 'People (colour = feeling)' }, place: { c: '#6f9bd8', l: 'Places' }, project: { c: '#4aa3a0', l: 'Projects' }, belief: { c: '#d98a5a', l: 'Beliefs' }, goal: { c: '#e0b13a', l: 'Goals' }, memory: { c: '#9a7fd0', l: 'Newest reflections' } };
function graphData() {
  const m = S.mind, A = S.agg; if (!m || !A) return null;
  const N = [], E = [], me = { id: 'me', type: 'me', label: S.presence?.resident?.name || L.me, r: 24 };
  N.push(me);
  for (const r of Object.values(m.rels || {})) { const id = 'p:' + r.name; N.push({ id, type: 'person', label: r.name, r: 6 + Math.sqrt(r.talks || 0) * 1.1, feeling: r.feeling, data: r }); E.push({ s: 'me', t: id, w: 1 + Math.log1p(r.talks || 0) }); }
  const places = [...A.places.values()].sort((a, b) => b.n - a.n).slice(0, 16);
  for (const p of places) { const id = 'pl:' + p.name; N.push({ id, type: 'place', label: p.name, r: 5 + Math.sqrt(p.n) * 0.9, data: p }); E.push({ s: 'me', t: id, w: 1 + Math.log1p(p.n) * 0.6 }); }
  const projects = [...A.projects.values()].sort((a, b) => b.n - a.n).slice(0, 12);
  for (const p of projects) { const id = 'pr:' + p.name; N.push({ id, type: 'project', label: p.name, r: 5 + Math.sqrt(p.n) * 1.4, data: p }); E.push({ s: 'me', t: id, w: 1 }); }
  (m.beliefs || []).forEach((b, i) => { const id = 'b:' + i; N.push({ id, type: 'belief', label: trunc(b.replace(/, yo$/, ''), 34), full: b, r: 8 }); E.push({ s: 'me', t: id, w: 1.4 }); });
  (m.goals || []).forEach((g, i) => { const id = 'g:' + i; N.push({ id, type: 'goal', label: trunc(g.text, 34), full: `${g.text} (${g.progress ?? 0}%) · next: ${g.next || '—'}`, r: 9 + (g.progress || 0) / 20 }); E.push({ s: 'me', t: id, w: 2 }); });
  (m.mem || []).filter((x) => x.k === 'refl' || x.k === 'thought').slice(-7).forEach((x, i) => { const id = 'm:' + x.t + ':' + i; N.push({ id, type: 'memory', label: trunc(x.text, 30), full: x.text, r: 4 + (x.imp || 5) * 0.7, data: x }); E.push({ s: 'me', t: id, w: 1 }); });
  for (const r of Object.values(m.rels || {})) {
    const w = (r.how || '').match(/ at (.+)$/)?.[1]; const pl = w && places.find((p) => p.name === w);
    if (pl) E.push({ s: 'p:' + r.name, t: 'pl:' + pl.name, w: 0.6, soft: true });
  }
  return { N, E };
}
const SECTOR = { person: 0, place: 1, project: 2, belief: 3, goal: 3.5, memory: 4.4 };
// deterministic jitter for new nodes (no Math.random on the observer either)
const jit = (id, k) => { let h = 2166136261; const s = id + '|' + k; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) / 4294967296 - 0.5) * 40; };
export function buildGraph() {
  const d = graphData(); if (!d) return;
  const box = $('brainBox'), W = box.clientWidth, H = box.clientHeight; if (!W) return;
  if (!G.svg) {
    G.svg = d3.select('#graph'); G.root = G.svg.append('g');
    G.lg = G.root.append('g'); G.ng = G.root.append('g');
    G.zoom = d3.zoom().scaleExtent([0.25, 4]).on('zoom', (e) => G.root.attr('transform', e.transform));
    G.svg.call(G.zoom).on('dblclick.zoom', null);
    G.svg.call(G.zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(Math.min(1, W / 1150)));
    G.sim = d3.forceSimulation().force('charge', d3.forceManyBody().strength((n) => (n.type === 'me' ? -900 : -120)))
      .force('collide', d3.forceCollide().radius((n) => n.r + 3)).force('link', d3.forceLink().id((n) => n.id).distance((l) => (l.soft ? 60 : 150 + (l.target.type === 'person' ? 40 : 0))).strength((l) => (l.soft ? 0.05 : 0.25)))
      .force('x', d3.forceX((n) => sectorXY(n)[0]).strength(0.06)).force('y', d3.forceY((n) => sectorXY(n)[1]).strength(0.06)).on('tick', tickGraph);
    $('legend').innerHTML = Object.values(TYPES).map((t) => `<span><i style="background:${t.c}"></i>${t.l}</span>`).join('');
    $('gFit').onclick = () => G.svg.transition().duration(600).call(G.zoom.transform, d3.zoomIdentity.translate(box.clientWidth / 2, box.clientHeight / 2).scale(Math.min(1, box.clientWidth / 1150)));
    $('gPause').onclick = (e) => { G.paused = !G.paused; e.target.textContent = G.paused ? 'Resume motion' : 'Pause motion'; G.paused ? G.sim.stop() : G.sim.alpha(0.3).restart(); };
  }
  const old = G.nodes; G.nodes = new Map();
  for (const n of d.N) { const o = old.get(n.id); if (o) { n.x = o.x; n.y = o.y; n.vx = o.vx; n.vy = o.vy; } else { const [sx, sy] = sectorXY(n); n.x = sx * 0.4 + jit(n.id, 'x'); n.y = sy * 0.4 + jit(n.id, 'y'); } if (n.type === 'me') { n.fx = 0; n.fy = 0; } G.nodes.set(n.id, n); }
  G.links = d.E.filter((l) => G.nodes.has(l.s) && G.nodes.has(l.t)).map((l) => ({ ...l, source: l.s, target: l.t, key: l.s + '>' + l.t }));
  G.byName = new Map(); for (const n of d.N) if (n.type !== 'me' && n.type !== 'belief' && n.type !== 'goal' && n.type !== 'memory') G.byName.set(n.label, n);
  const nodes = [...G.nodes.values()];
  G.linkSel = G.lg.selectAll('line').data(G.links, (l) => l.key).join('line').attr('class', 'link').attr('stroke-width', (l) => (l.soft ? 0.6 : Math.min(3, l.w * 0.6))).attr('stroke-dasharray', (l) => (l.soft ? '2 3' : null));
  G.nodeSel = G.ng.selectAll('g.node').data(nodes, (n) => n.id).join((en) => {
    const g = en.append('g').attr('class', (n) => 'node ' + n.type);
    g.append('circle'); g.append('text');
    g.call(d3.drag().on('start', (e, n) => { if (!e.active && !G.paused) G.sim.alphaTarget(0.2).restart(); n.fx = n.x; n.fy = n.y; }).on('drag', (e, n) => { n.fx = e.x; n.fy = e.y; if (G.paused) tickGraph(); }).on('end', (e, n) => { if (!e.active) G.sim.alphaTarget(0); if (n.type !== 'me') { n.fx = null; n.fy = null; } }));
    g.on('click', (e, n) => nodeInfo(n)).on('mouseenter', (e, n) => showTip(e, `<b>${esc(n.full || n.label)}</b>`)).on('mouseleave', hideTip);
    return g;
  });
  G.nodeSel.select('circle').attr('r', (n) => n.r).attr('fill', (n) => (n.type === 'person' ? feelColor(n.feeling ?? 0) : TYPES[n.type].c));
  G.nodeSel.select('text').text((n) => n.label).attr('x', (n) => (n.type === 'me' ? 0 : n.r + 4)).attr('y', (n) => (n.type === 'me' ? n.r + 15 : 4)).attr('text-anchor', (n) => (n.type === 'me' ? 'middle' : 'start')).style('font-size', (n) => (n.type === 'me' ? '14px' : n.r > 11 ? '12px' : '10.5px'));
  G.sim.nodes(nodes); G.sim.force('link').links(G.links);
  if (!G.paused) G.sim.alpha(old.size ? 0.25 : 1).restart();
  markCurrent();
}
function sectorXY(n) { if (n.type === 'me') return [0, 0]; const a = (SECTOR[n.type] ?? 0) / 5.2 * Math.PI * 2 - Math.PI / 2, R = n.type === 'person' ? 330 : 280; return [Math.cos(a) * R, Math.sin(a) * R]; }
function tickGraph() {
  G.linkSel?.attr('x1', (l) => l.source.x).attr('y1', (l) => l.source.y).attr('x2', (l) => l.target.x).attr('y2', (l) => l.target.y);
  G.nodeSel?.attr('transform', (n) => `translate(${n.x},${n.y})`);
  if (G.ring && G.ringNode) G.ring.attr('cx', G.ringNode.x).attr('cy', G.ringNode.y);
}
function nodeInfo(n) {
  const el = $('ginfo'); el.style.display = 'block'; let h = `<b>${esc(n.full || n.label)}</b><br>`;
  if (n.type === 'person') { const r = n.data; h += `<span style="opacity:.75">${esc(r.how || '')}${r.occupation ? ' · ' + esc(r.occupation) : ''}</span><br>feeling ${r.feeling > 0 ? '+' : ''}${r.feeling} · ${r.talks || 0} talks${r.lastTalk ? ' · last ' + gstamp(r.lastTalk) : ''}<br>${esc(r.notes || '')}${r.last ? `<br><i style="opacity:.8">“${esc(r.last)}”</i>` : ''}`; }
  else if (n.type === 'place') h += `${n.data.n} visits${n.data.spent ? ' · ' + yen(n.data.spent) + ' spent' : ''}${n.data.mn ? ' · avg trip ' + Math.round(n.data.mins / n.data.mn) + ' min' : ''}`;
  else if (n.type === 'project') h += `${n.data.n} visits · ${n.data.hours.toFixed(1)} game h looking around`;
  else if (n.type === 'memory') h += `${n.data.k === 'refl' ? 'reflection' : n.data.k} · ${gstamp(n.data.t)} · weight ${n.data.imp}`;
  else if (n.type === 'me') h += esc(S.presence?.resident?.doing || '');
  el.innerHTML = h + `<div style="margin-top:6px;opacity:.6;font-size:11.5px">click the background to close · <a href="#log" style="color:#ffcf4a" data-find="${esc(n.type === 'me' ? '' : n.type === 'memory' || n.type === 'belief' || n.type === 'goal' ? (n.full || '').split(/\s+/).slice(0, 4).join(' ') : n.label)}">find in the log</a></div>`;
}
export function markCurrent() {
  if (!G.root) return; const p = S.presence?.resident; let n = null;
  if (p) { n = G.byName.get(p.place) || (S.presence.chat && G.nodes.get('p:' + S.presence.chat.name)) || null; }
  G.ringNode = n;
  if (!G.ring) G.ring = G.root.insert('circle', ':first-child').attr('class', 'ring');
  G.ring.style('display', n ? null : 'none').attr('r', n ? n.r + 8 : 0);
  tickGraph();
}
export function flash(e) {
  const k = KINDS[e.kind] || KINDS.other, f = $('feed'), div = document.createElement('div');
  div.innerHTML = `<time>${esc(e.game)}</time><span style="color:${k.color};font-weight:700">●</span> ${esc(trunc(e.text.split('\n')[0], 150))}`;
  f.prepend(div); while (f.children.length > 6) f.lastChild.remove();
  if (!G.nodeSel) return;
  const hits = [];
  for (const [name, n] of G.byName) if (e.text.includes(name)) hits.push(n);
  hits.push(G.nodes.get('me'));
  G.nodeSel.filter((n) => hits.includes(n)).classed('flash', false).each(function () { void this.getBBox(); }).classed('flash', true);
  G.linkSel.filter((l) => hits.includes(l.target) && l.source.id === 'me').classed('flash', false).each(function () { void this.getBBox(); }).classed('flash', true);
}
