// lifelog/world.js: the World view (calendar, climate vs normals, forecast, typhoons, town news, event-store explorer),
// Cause chains (any event → its causes upstream and effects downstream), and Humanness (§13 metrics, computed here).
// Sources: /api/brain/life (clock, weather, parts.world, parts.social/psyche/memory), /api/brain/events, /api/brain/chain, the log.
/* global d3 */
import { $, esc, num, pct, gtime, gdate, fmtDate, fmtYM, dateOfDay, dayOfDate, dayOf, lineChart, barChart, table, tag, showTip, hideTip, causesHtml, chainLink, spark, css, CAT, trunc, cap, src } from './util.js';
import { S, EV, L, fetchChain, KINDS } from './store.js';

const dx = (d) => fmtDate(dateOfDay(d)).replace(/ \d{4}$/, '');
const W = { month: null, ex: {}, exQ: { type: '', actor: '', place: '', q: '' } };
const NEWS_TYPES = new Set(['shopChange', 'typhoon', 'lifeThread', 'lifeChange', 'personLeft', 'circleChange', 'priceChange', 'wageReview', 'news', 'festival', 'holiday', 'worldEvent', 'closure', 'sick', 'recovered', 'npcPlan', 'menuPrice']);

// ============================================================== World
export function renderWorld() {
  const ck = S.life?.clock, wx = S.life?.weather, w = S.parts.world;
  if (!S.life) { for (const el of document.querySelectorAll('#world .needlife')) el.innerHTML = '<p class="empty">This server has no Persistent Life world yet (no /api/brain/life).</p>'; renderExplorer(); return; }
  $('wNow').innerHTML = `<div class="bigdate"><b>${esc(ck.dayName)} ${esc(fmtDate(ck.date))}</b><span>${esc(ck.timeStr)} JST · game day ${ck.gameDay} · ${esc(cap(ck.season))}${ck.holiday ? ' · 🎌 ' + esc(ck.holiday) : ''}</span></div>
    <p>${(ck.periods || []).map((p) => tag(p.replace(/-/g, ' '))).join(' ') || '<span class="muted">no season period</span>'} · ${ck.isOffDay ? 'a day off on the calendar' : 'a working day'} · sunrise ${hhmm2(ck.sunrise)}, sunset ${hhmm2(ck.sunset)} (${num(ck.dayLength, 1)} h of light) · ${esc(ck.light)} · moon: ${esc(ck.moonName)}</p>
    ${wx ? `<p><b>${esc(cap(wx.label))}</b> ${wx.tempC}°C (feels ${wx.feelsC}°C, today ${wx.dayMinC}–${wx.dayMaxC}°C) · ${wx.precip !== 'none' ? `${esc(wx.precip)} ${wx.rainMm} mm/h` : 'dry'} · cloud ${pct(wx.cloud)} · wind ${wx.windMs} m/s ${esc(wx.windDir)} (gusts ${wx.gustMs}) · humidity ${wx.humidity}% · regime ${esc(wx.regime)}</p>` : ''}
    <p class="muted">He is ${S.life.age ?? '—'}${w?.birthday?.next ? ` · next birthday ${esc(fmtDate(w.birthday.next.date))} (in ${w.birthday.next.inDays} days, turning ${w.birthday.next.age})` : ''}.</p>`;
  if (!w) { for (const el of document.querySelectorAll('#world .needworld')) el.innerHTML = '<p class="empty">The server does not send parts.world yet (forecast, past days, normals, typhoons, holidays) — see the note at the foot of this page.</p>'; }
  renderCalendar();
  if (w) {
    $('forecast').innerHTML = `<p class="muted">issued ${esc(w.forecast?.issuedAt || '')}</p><div class="fc">${(w.forecast?.days || []).map((d) => `<div><b>${esc(d.dayName.slice(0, 3))}</b><small>${esc(fmtDate(d.date).replace(/ \d{4}$/, ''))}</small><span class="fcl">${d.label === 'rain' ? '☂' : d.label === 'snow' ? '❄' : d.label === 'cloudy' ? '☁' : '☀'}</span><span>${esc(d.text)}</span><span class="mono">${d.hiC}° / ${d.loC}°</span><span class="mono">rain ${d.pop}%</span></div>`).join('')}</div>`;
    const days = (w.days || []).map((d) => ({ ...d, day: dayOfDate(d.date), m: +d.date.slice(5, 7) }));
    const N = w.normals || {};
    lineChart('wTemp', [
      { name: 'daily max', color: CAT[1], points: days.map((d) => ({ x: d.day, y: d.tmaxC })) }, { name: 'daily min', color: CAT[0], points: days.map((d) => ({ x: d.day, y: d.tminC })) },
      { name: 'monthly normal (mean)', color: css('--ink-3'), dash: '5 4', width: 1.5, step: true, points: days.map((d) => ({ x: d.day, y: N.tempC?.[d.m - 1] })) },
    ], { xFmt: dx, tipX: (d) => fmtDate(dateOfDay(d)), yLabel: '°C', yDomain: null, empty: 'No past days yet.' });
    barChart('wRain', days.map((d) => ({ x: d.day, y: d.rainMm, color: d.tsuyu ? css('--plum') : d.wet ? css('--blue') : css('--mid'), tip: `<b>${esc(fmtDate(d.date))}</b><br>${d.rainMm} mm · ${esc(d.regime)}${d.tsuyu ? ' · tsuyu' : ''}${d.typhoon ? ' · typhoon ' + esc(d.typhoon.name || '') : ''}<br>${d.tminC}–${d.tmaxC} °C` })), { xFmt: dx, yLabel: 'rain mm per day (purple: rainy season)' });
    const byM = new Map(); for (const d of days) { const k = d.date.slice(0, 7); const o = byM.get(k) || { k, m: d.m, n: 0, wet: 0, mm: 0, tmax: 0, tmin: 0 }; o.n++; o.wet += d.wet ? 1 : 0; o.mm += d.rainMm; o.tmax += d.tmaxC; o.tmin += d.tminC; byM.set(k, o); }
    $('wNormals').innerHTML = `<thead><tr><th>Month</th><th class="num">Days</th><th class="num">Rain days</th><th class="num">Normal</th><th class="num">Rain mm</th><th class="num">Normal</th><th class="num">Mean °C</th><th class="num">Normal</th></tr></thead><tbody>${[...byM.values()].map((o) => { const f = o.n / new Date(Date.UTC(+o.k.slice(0, 4), o.m, 0)).getUTCDate(); return `<tr><td>${esc(fmtYM(o.k))}</td><td class="num">${o.n}</td><td class="num">${o.wet}</td><td class="num muted">${num((N.rainDays?.[o.m - 1] ?? 0) * f, 1)}</td><td class="num">${num(o.mm, 0)}</td><td class="num muted">${num((N.rainMm?.[o.m - 1] ?? 0) * f, 0)}</td><td class="num">${num((o.tmax + o.tmin) / 2 / o.n, 1)}</td><td class="num muted">${num(N.tempC?.[o.m - 1], 1)}</td></tr>`; }).join('')}</tbody>`;
    $('typhoons').innerHTML = `${(w.typhoons || []).map((t) => `<li><b>${esc(t.name)}</b> ${esc(fmtDate(t.date))} · closest ${t.closestKm} km · ${t.rainMm} mm · wind ${t.windMs} m/s · ${t.pressureHPa} hPa</li>`).join('') || '<li class="muted">no typhoons this season</li>'}${Object.entries(w.tsuyu || {}).map(([y, x]) => `<li>Rainy season ${y}: ${esc(fmtDate(x.onset))} → ${esc(fmtDate(x.end))}</li>`).join('')}`;
  }
  // town news: what happened in the town (event store) and [world] log lines
  const news = EV.list.filter((e) => NEWS_TYPES.has(e.type) || e.type.startsWith('world')).slice(-60).reverse();
  const wl = L.entries.filter((e) => e.kind === 'world').slice(-20).reverse();
  $('townNews').innerHTML = [...news.map((e) => `<li><span class="mono">${esc(gtime(e.t))}</span> ${tag(e.type)} ${esc(e.text || '')} ${chainLink(e.id, '↗')}</li>`), ...wl.map((e) => `<li><span class="mono">${esc(e.wall)}</span> ${tag('log')} ${esc(e.text)}</li>`)].join('') || '<li class="empty">No town news yet.</li>';
  renderExplorer();
}
const hhmm2 = (h) => (h == null ? '—' : `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`);
function renderCalendar() {
  const ck = S.life?.clock, w = S.parts.world; if (!ck) return;
  if (!W.month) W.month = ck.date.slice(0, 7);
  const [Y, M] = W.month.split('-').map(Number), first = new Date(Date.UTC(Y, M - 1, 1)), nDays = new Date(Date.UTC(Y, M, 0)).getUTCDate(), lead = (first.getUTCDay() + 6) % 7;
  const per = new Map((w?.calendarDays || []).map((d) => [d.date, d])), hol = w?.holidays || {}, wxd = new Map((w?.days || []).map((d) => [d.date, d]));
  const evDay = new Map(); for (const e of EV.list) { const k = dateOfDay(dayOf(e.t)); if (k.startsWith(W.month)) { const a = evDay.get(k) || []; a.push(e); evDay.set(k, a); } }
  const bd = w?.birthday?.date?.slice(5);
  let h = `<div class="calhead"><button class="btn" data-m="-1">‹</button><b>${esc(fmtYM(W.month))}</b><button class="btn" data-m="1">›</button><button class="btn" data-m="0">today</button></div><div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="dh">${d}</div>`).join('')}${'<div></div>'.repeat(lead)}`;
  for (let d = 1; d <= nDays; d++) {
    const ds = `${W.month}-${String(d).padStart(2, '0')}`, p = per.get(ds), hd = hol[ds] || p?.holiday || (ds === ck.date ? ck.holiday : null), x = wxd.get(ds), evs = evDay.get(ds) || [];
    const dow = (lead + d - 1) % 7, notable = evs.filter((e) => ['illness', 'injury', 'scooterCrash', 'emergency', 'commitment', 'jointActivity', 'typhoon', 'payslip', 'bill', 'call', 'psyche:reflection'].includes(e.type));
    h += `<div class="cd${ds === ck.date ? ' today' : ''}${hd || dow >= 5 ? ' off' : ''}" data-tip="${esc([ds, hd, ...(p?.periods || []), bd && ds.slice(5) === bd ? 'his birthday' : null, x ? `${x.tminC}–${x.tmaxC} °C, ${x.rainMm} mm` : null, evs.length ? `${evs.length} events` : null, ...notable.slice(0, 6).map((e) => `${e.type}: ${trunc(e.text || '', 60)}`)].filter(Boolean).join('\n'))}"><b>${d}</b>${hd ? `<span class="hol">${esc(hd)}</span>` : ''}${bd && ds.slice(5) === bd ? '<span class="hol">🎂 birthday</span>' : ''}${(p?.periods || []).slice(0, 2).map((x) => `<span class="per">${esc(x.replace(/-/g, ' '))}</span>`).join('')}${x ? `<span class="wx">${x.wet ? '☂ ' + num(x.rainMm, 0) + 'mm' : '☀'} ${num(x.tmaxC, 0)}°</span>` : ''}${notable.length ? `<span class="evd">${notable.slice(0, 5).map((e) => `<i style="background:${evColor(e.type)}"></i>`).join('')}</span>` : ''}</div>`;
  }
  $('wCal').innerHTML = h + '</div>';
  $('wCal').querySelectorAll('[data-m]').forEach((b) => b.onclick = () => { const k = +b.dataset.m; if (!k) W.month = ck.date.slice(0, 7); else { const dt = new Date(Date.UTC(Y, M - 1 + k, 1)); W.month = dt.toISOString().slice(0, 7); } renderCalendar(); });
  $('wCal').querySelectorAll('.cd').forEach((c) => { c.onmousemove = (e) => showTip(e, esc(c.dataset.tip).replace(/\n/g, '<br>')); c.onmouseleave = hideTip; });
}
const evColor = (t) => (/illness|injury|crash|emergency/.test(t) ? '#c2302a' : /commit|joint|call/.test(t) ? '#7d4e8c' : /typhoon/.test(t) ? '#3f7fa0' : /pay|bill/.test(t) ? '#d9a521' : '#5d8a3a');
function renderExplorer() {
  const el = $('evExplorer'); if (!el) return;
  if (EV.ok === false) { el.innerHTML = '<p class="empty">This server has no event store yet (/api/brain/events).</p>'; return; }
  const sel = $('exType'), types = [...EV.types.entries()].sort((a, b) => b[1] - a[1]);
  const cur = W.exQ.type; sel.innerHTML = `<option value="">All types (${EV.list.length.toLocaleString()})</option>` + types.map(([t, n]) => `<option value="${esc(t)}"${t === cur ? ' selected' : ''}>${esc(t)} (${n})</option>`).join('');
  const q = W.exQ, ql = q.q.toLowerCase(), qa = q.actor.toLowerCase(), qp = q.place.toLowerCase();
  const rows = []; for (let i = EV.list.length - 1; i >= 0 && rows.length < 3000; i--) { const e = EV.list[i]; if (q.type && e.type !== q.type) continue; if (qa && !(e.actors || []).some((a) => String(a).toLowerCase().includes(qa))) continue; if (qp && !String(e.place || '').toLowerCase().includes(qp)) continue; if (ql && !`${e.text} ${e.id} ${JSON.stringify(e.effects)}`.toLowerCase().includes(ql)) continue; rows.push(e); }
  table('exT', [
    { k: 't', label: 'When', sort: true, html: (e) => `<span class="mono">${esc(gtime(e.t))}</span>` },
    { k: 'type', label: 'Type', html: (e) => `${tag(e.type)}${e.perceived === false ? ' ' + tag('unseen by him') : e.perceived === 'partial' ? ' ' + tag('partly felt') : ''}` },
    { k: 'text', label: 'What', html: (e) => `${esc(e.text || '')}<br><span class="muted">${esc([(e.actors || []).join(', '), e.place].filter(Boolean).join(' · '))}</span>` },
    { k: 'causes', label: 'Causes', html: (e) => causesHtml(e.causes, EV.byId) },
    { k: 'id', label: '', html: (e) => chainLink(e.id, 'chain →') },
  ], rows, W.ex, renderExplorer, { cap: 300 });
  $('exCount').textContent = `${rows.length.toLocaleString()}${rows.length >= 3000 ? '+' : ''} matching`;
}

// ============================================================== Cause chains
const C = { id: null, data: null };
export async function openChain(id) {
  C.id = id; $('chainId').value = id; location.hash = '#chains';
  $('chainGraph').innerHTML = '<p class="muted">loading…</p>';
  C.data = await fetchChain(id, +$('chainDepth').value || 3);
  renderChain();
}
export function renderChain() {
  const host = $('chainGraph');
  renderChainPicks();
  if (!C.id) { host.innerHTML = '<p class="empty">Pick an event (any “↗” or “chain →” link on this page, a line in the full log, or one of the recent events here) to see what caused it and what it led to.</p>'; return; }
  const d = C.data;
  if (!d) { host.innerHTML = `<p class="empty">No event ${esc(C.id)} in the store.</p>`; return; }
  // lay out: causes to the left (depth −1…), the event in the middle, effects to the right (depth +1…)
  const cols = new Map(), edges = [];
  const add = (n, depth, parent) => { const key = n.id || `cond:${n.cond}:${JSON.stringify(n.value)}:${parent}`; const arr = cols.get(depth) || []; const node = { ...n, key, depth }; arr.push(node); cols.set(depth, arr); if (parent) edges.push([parent, key, depth < 0]); return node; };
  const root = add({ ...d.event }, 0, null);
  const CAP = 6; // keep wide fans readable: show the first few, summarise the rest by type
  const walk = (list, depth, parent, dir) => {
    list = list || [];
    const shown = list.length > CAP ? list.slice(0, CAP - 1) : list, rest = list.slice(shown.length);
    for (const n of shown) { const k = add(n, depth, parent).key; walk(dir < 0 ? n.causes : n.effects, depth + dir, k, dir); }
    if (rest.length) { const by = {}; for (const r of rest) { const t = r.type || r.cond || 'event'; by[t] = (by[t] || 0) + 1; } add({ id: null, more: true, cond: `+${rest.length} more ${dir < 0 ? 'causes' : 'effects'}`, value: Object.entries(by).map(([t, n]) => `${t} ×${n}`).join(', ') }, depth, parent); }
  };
  walk(d.causes, -1, root.key, -1); walk(d.effects, 1, root.key, 1);
  const depths = [...cols.keys()].sort((a, b) => a - b), NW = 210, NH = 58, GX = 46, GY = 12;
  const maxN = Math.max(...[...cols.values()].map((a) => a.length));
  const Wd = depths.length * (NW + GX) + 20, Hd = Math.max(140, maxN * (NH + GY) + 30), pos = new Map();
  depths.forEach((dp, ci) => { const arr = cols.get(dp), off = (Hd - arr.length * (NH + GY)) / 2; arr.forEach((n, i) => pos.set(n.key, { x: 10 + ci * (NW + GX), y: off + i * (NH + GY), n })); });
  let svg = `<svg width="${Wd}" height="${Hd}" class="chainsvg"><defs><marker id="arw" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="${css('--ink-3')}"/></marker></defs>`;
  for (const [a, b, up] of edges) { const p = pos.get(a), q = pos.get(b); if (!p || !q) continue; const [s, t] = up ? [q, p] : [p, q]; const x1 = s.x + NW, y1 = s.y + NH / 2, x2 = t.x, y2 = t.y + NH / 2; svg += `<path d="M${x1},${y1}C${x1 + GX / 2},${y1} ${x2 - GX / 2},${y2} ${x2 - 2},${y2}" fill="none" stroke="${css('--ink-3')}" stroke-width="1.4" marker-end="url(#arw)"/>`; }
  for (const { x, y, n } of pos.values()) {
    const isCond = !n.id, cls = n.depth === 0 ? 'root' : n.more ? 'cond more' : isCond ? 'cond' : n.missing ? 'missing' : '';
    const title = isCond ? `${n.cond}${n.value != null ? ': ' + (typeof n.value === 'object' ? JSON.stringify(n.value) : n.value) : ''}` : n.missing ? `${n.id} (not in the store)` : n.cycle ? `${n.id} (cycle)` : n.text || n.type;
    const sub = n.more ? 'open the explorer for all of them' : isCond ? 'condition' : n.missing || n.cycle ? '' : `${n.type} · ${gtime(n.t)}`;
    svg += `<g class="cn ${cls}" data-id="${esc(n.id || '')}" data-tip="${esc(`${title}\n${sub}${n.place ? '\n' + n.place : ''}${n.actors ? '\n' + n.actors.join(', ') : ''}`)}" transform="translate(${x},${y})"><rect width="${NW}" height="${NH}" rx="10"/><text x="10" y="21" class="cnt">${esc(trunc(title, 34))}</text><text x="10" y="38" class="cnt2">${esc(trunc(title.length > 34 ? title.slice(33) : '', 34))}</text><text x="10" y="52" class="cns">${esc(trunc(sub, 31))}</text></g>`;
  }
  host.innerHTML = `<div class="chainhead"><span>causes ←</span><b>${esc(d.event.type)}</b> · ${esc(gtime(d.event.t))}${d.local ? ' <span class="muted">(walked locally: /api/brain/chain unavailable)</span>' : ''}<span>→ effects</span></div><div class="chainscroll">${svg}</svg></div>
    <div class="card" style="margin-top:12px"><h3>The event</h3><p><b>${esc(d.event.text || '')}</b></p><p class="mono muted">${esc(d.event.id)} · ${esc(d.event.type)} · ${esc(gtime(d.event.t))}${d.event.place ? ' · ' + esc(d.event.place) : ''}${d.event.actors ? ' · ' + esc(d.event.actors.join(', ')) : ''} · perceived: ${esc(String(d.event.perceived))}</p><pre class="effects">${esc(JSON.stringify(d.event.effects || {}, null, 1))}</pre></div>`;
  { const sc = host.querySelector('.chainscroll'), r = pos.get(root.key); if (sc && r) { sc.scrollTop = Math.max(0, r.y - sc.clientHeight / 2 + NH / 2); sc.scrollLeft = Math.max(0, r.x - sc.clientWidth / 2 + NW / 2); } }
  host.querySelectorAll('.cn').forEach((g) => { g.onmousemove = (e) => showTip(e, esc(g.dataset.tip).replace(/\n/g, '<br>')); g.onmouseleave = hideTip; if (g.dataset.id && !g.classList.contains('root') && !g.classList.contains('missing')) g.onclick = () => { hideTip(); openChain(g.dataset.id); }; });
}
function renderChainPicks() {
  const el = $('chainPicks'); if (!el) return;
  if (EV.ok === false) { el.innerHTML = '<p class="empty">No event store on this server yet.</p>'; return; }
  const rich = []; for (let i = EV.list.length - 1; i >= 0 && rich.length < 24; i--) { const e = EV.list[i]; if ((e.causes || []).some((c) => typeof c === 'string') && (EV.rev.get(e.id) || []).length) rich.push(e); }
  el.innerHTML = rich.map((e) => `<li>${chainLink(e.id, e.type)} <span class="mono muted">${esc(gtime(e.t))}</span> ${esc(trunc(e.text || '', 90))}</li>`).join('') || '<li class="muted">no linked events yet</li>';
}
export function wireWorld() {
  for (const [id, k] of [['exType', 'type'], ['exActor', 'actor'], ['exPlace', 'place'], ['exQ', 'q']]) $(id).addEventListener('input', (e) => { W.exQ[k] = e.target.value; renderExplorer(); });
  $('chainGo').onclick = () => { const v = $('chainId').value.trim(); if (v) openChain(v); };
  $('chainId').onkeydown = (e) => { if (e.key === 'Enter') $('chainGo').click(); };
  $('chainDepth').onchange = () => { if (C.id) openChain(C.id); };
}

// ============================================================== Humanness (§13), computed from the log, events and observe()
const SEASON_RX = /\b(winter|summer|spring|autumn|fall|cold|chilly|freezing|snow|heat|humid|rain|rainy|typhoon|tsuyu|new year|shōgatsu|shogatsu|obon|golden week|holiday|festival|matsuri|hanami|cherry|blossom|december|january|february|march|april|may|june|july|august|september|october|november|christmas|bōnenkai|bonenkai|season)\b/i;
export function renderHumanness() {
  const E = L.entries; if (!E.length) return;
  const ymOf = (e) => (e.day ? dateOfDay(e.day).slice(0, 7) : null);
  const M = new Map(); const mo = (k) => { let o = M.get(k); if (!o) M.set(k, (o = { k, refl: 0, grams: 0, rgrams: 0, story: 0, same: 0, people: new Set(), moods: {}, plans: 0, dec: 0, off: 0, days: new Map(), aware: 0, texts: 0, err: 0 })); return o; };
  const seen = new Set(); let prevStory = null;
  for (const e of E) {
    const k = ymOf(e); if (!k) continue; const o = mo(k);
    if (e.kind === 'reflect') {
      // the forensics definition (a2_rep.py): the share of 5-gram tokens that belong to a repeated 5-gram (here: seen before)
      const w = e.text.replace(/^.+? reflects: “/, '').toLowerCase().replace(/’/g, "'").match(/[a-z']+/g) || [];
      for (let i = 0; i + 5 <= w.length; i++) { const g = w.slice(i, i + 5).join(' '); o.grams++; if (seen.has(g)) o.rgrams++; else seen.add(g); }
      o.refl++;
    } else if (e.kind === 'story') { const s = e.text.slice(14).trim(); o.story++; if (s === prevStory) o.same++; prevStory = s; }
    else if (e.kind === 'talk' && e.start && e.person) o.people.add(e.person);
    else if (e.kind === 'call') for (const p of e.people || (e.person ? [e.person] : [])) o.people.add(p);
    else if (e.kind === 'plan' && e.mood) { o.moods[e.mood] = (o.moods[e.mood] || 0) + 1; o.plans++; }
    else if (e.kind === 'decide') { o.dec++; if (!e.planned) o.off++; }
    else if (e.kind === 'error' || (e.kind === 'llm' && /fallback|timeout|timed out/i.test(e.text))) o.err++;
    if (['plan', 'reflect', 'thought'].includes(e.kind)) { o.texts++; if (SEASON_RX.test(e.text)) o.aware++; }
    if (e.day) { let d = o.days.get(e.day); if (!d) o.days.set(e.day, (d = { work: false, social: false, any: 0 })); d.any++; if (e.kind === 'earn') d.work = true; if ((e.kind === 'talk' && e.start) || e.kind === 'call') d.social = true; }
  }
  const months = [...M.values()].sort((a, b) => (a.k < b.k ? -1 : 1));
  const last = months.filter((m) => m.dec > 20 || m.refl > 3).at(-1) || months.at(-1);
  const trend = (f) => months.map((m, i) => [i, f(m)]).filter((p) => p[1] != null && Number.isFinite(p[1]));
  const soc = S.parts.social, mem = S.parts.memory, ps = S.parts.psyche;
  const cards = [];
  const card = (o) => cards.push(o);
  const all = (f) => months.reduce((a, m) => a + f(m), 0);
  // 1. reflection 5-gram reuse
  card({ name: 'Reflections reusing 5-word phrases', v: last.grams ? last.rgrams / last.grams : null, fmt: pct, target: '< 10%', ok: (v) => v < 0.1, base: '32% at the forensics baseline', tr: trend((m) => (m.grams ? m.rgrams / m.grams : null)), src: `log reflection lines, ${fmtYM(last.k)}: share of 5-word sequences already used in an earlier reflection (${last.refl} reflections) · all time ${pct(all((m) => m.rgrams) / Math.max(1, all((m) => m.grams)))}` });
  // 2. identical stories
  const sameAll = all((m) => m.same);
  card({ name: 'Story identical to the previous one', v: last.same, fmt: (v) => `${v}×`, target: '0 (chapters are append-only)', ok: (v) => v === 0, base: '302 times', tr: trend((m) => m.same), src: `log "story so far" lines in ${fmtYM(last.k)} · ${sameAll} times since genesis${mem ? ` · memory chapters written ${mem.chapterStats?.written ?? 0}, story versions kept ${mem.counts?.stories ?? 0}` : ''}` });
  // 3. promises
  if (soc) { const st = soc.commitments?.stats || {}, res = (soc.commitments?.recent || []), withR = res.filter((c) => c.reason).length; card({ name: 'Promise follow-through', v: soc.commitments?.followThrough ?? null, fmt: pct, target: '> 60% kept, the rest with recorded reasons', ok: (v) => v > 0.6, base: '3/133 kept', tr: commitTrend(res), src: `social.commitments: ${st.kept || 0} kept, ${st.missed || 0} missed, ${st.cancelled || 0} cancelled of ${st.made || 0}; ${withR}/${res.length} resolved with a recorded reason` }); }
  else card({ name: 'Promise follow-through', v: null, target: '> 60%', src: 'needs the social module (parts.social.commitments)' });
  // 3b. said → done: of the accepted proposals that were feasible and settled, the share that really happened
  if (soc?.actions?.saidDone) { const sd = soc.actions.saidDone, bt = soc.actions.byType || {}, inf = Object.values(bt).reduce((a, b) => a + (b.infeasible || 0), 0); card({ name: 'Said → done', v: sd.share, fmt: pct, target: '> 60% of what was agreed happens; the rest fails with a recorded reason', ok: (v) => v > 0.6, base: 'never (nothing said could become an action)', tr: [], src: `social.actions: ${sd.done} done, ${sd.failed} fell through of ${sd.agreed} agreed; ${inf} not feasible (checked against the world)` }); }
  else card({ name: 'Said → done', v: null, target: '> 60%', src: 'needs the social module (parts.social.actions)' });
  // 4. who starts conversations
  if (soc?.contact) { const c = soc.contact, his = c.hisInitiated / Math.max(1, c.hisInitiated + c.npcInitiated); card({ name: 'Conversations he starts', v: his, fmt: pct, target: '~50–60%', ok: (v) => v >= 0.45 && v <= 0.65, base: '100%', tr: [], src: `social.contact: ${c.hisInitiated} by him, ${c.npcInitiated} by others (of ${c.chats} chats)` }); }
  else card({ name: 'Conversations he starts', v: 1, fmt: pct, target: '~50–60%', ok: () => false, base: '100%', tr: [], src: 'the log only records conversations he starts ("starts talking with"); the social module reports who started each' });
  // 5. distinct people per game month
  const turnover = months.map((m, i) => (i ? [...m.people].filter((p) => !months[i - 1].people.has(p)).length : null));
  card({ name: 'Distinct people per game month', v: last.people.size, fmt: (v) => `${v}`, target: 'grows and changes with his life', ok: (v) => v > 6, base: '~6', tr: trend((m) => m.people.size), src: `conversations, calls and meet-ups in the log, ${fmtYM(last.k)} · ${turnover.at(-1) ?? 0} new vs the month before` });
  // 6. invented facts
  if (mem?.grounding) { const g = mem.grounding; card({ name: 'Invented facts caught by the grounding gate', v: g.rejected, fmt: (v) => `${v} caught`, target: '0 pass the gate', ok: () => true, base: 'many passed', tr: [], src: `memory.grounding: ${g.checked} outputs checked, ${g.rejected} claims rejected with confidence ≥ 0.7, ${g.rewritten} rewritten (${pct((g.outputsInvented ?? g.rejected) / Math.max(1, g.checked), 1)} of outputs), ${g.unverified || 0} spans unverified — what passes undetected can't be counted here` }); }
  else card({ name: 'Invented facts that pass the gate', v: null, target: '0', src: 'needs the memory module (parts.memory.grounding)' });
  // 7. mood labels
  const lm = last.moods, ln = Object.values(lm).reduce((a, b) => a + b, 0), outside = Object.entries(lm).filter(([k]) => !['steady', 'calm'].includes(k)).reduce((a, [, v]) => a + v, 0);
  const pd = ps?.affect?.daily || [], pOut = pd.filter((r) => !['steady', 'calm'].includes(r[4])).length;
  card({ name: 'Mood labels outside steady/calm', v: ln ? outside / ln : pd.length ? pOut / pd.length : null, fmt: pct, target: 'follows events and season', ok: (v) => v > 0.19, base: '19%', tr: trend((m) => { const n = Object.values(m.moods).reduce((a, b) => a + b, 0); return n ? Object.entries(m.moods).filter(([k]) => !['steady', 'calm'].includes(k)).reduce((a, [, v]) => a + v, 0) / n : null; }), src: `day-plan moods in the log, ${fmtYM(last.k)}: ${Object.entries(lm).map(([k, v]) => `${k} ${v}`).join(', ') || '—'} · ${Object.keys(lm).length} distinct labels${pd.length ? ` · psyche daily labels: ${pct(pOut / pd.length)} outside, ${new Set(pd.map((r) => r[4])).size} distinct over ${pd.length} days` : ''}` });
  // 8. plan vs actual
  card({ name: 'Decisions off the day plan', v: last.dec ? last.off / last.dec : null, fmt: pct, target: '0 without a reason', ok: (v) => v < 0.15, base: 'daily mismatches', tr: trend((m) => (m.dec ? m.off / m.dec : null)), src: `decision lines without the [plan] tag, ${fmtYM(last.k)}: ${last.off} of ${last.dec}. The log does not carry the reason; with the event store each deviation’s causes are in Cause chains` });
  // 9. days off with social contact
  const offDays = [...last.days.values()].filter((d) => !d.work && d.any > 10), offSoc = offDays.filter((d) => d.social).length;
  card({ name: 'Days off with ≥ 1 social contact', v: offDays.length ? offSoc / offDays.length : null, fmt: pct, target: 'follows his traits and network', ok: (v) => v >= 0.4, base: '~40%', tr: trend((m) => { const od = [...m.days.values()].filter((d) => !d.work && d.any > 10); return od.length ? od.filter((d) => d.social).length / od.length : null; }), src: `game days in ${fmtYM(last.k)} with no shift ended (${offDays.length}) and at least one conversation, call or meet-up (${offSoc})` });
  // 10. seasonal awareness
  card({ name: 'Seasonal & calendar awareness', v: last.texts ? last.aware / last.texts : null, fmt: pct, target: 'every plan and reflection', ok: (v) => v > 0.5, base: '0', tr: trend((m) => (m.texts ? m.aware / m.texts : null)), src: `plans, reflections and thoughts in ${fmtYM(last.k)} mentioning the season, weather or calendar (${last.aware} of ${last.texts})` });
  // 11. LLM fallbacks
  card({ name: 'LLM errors & fallbacks in the log', v: last.err, fmt: (v) => `${v}`, target: '~0', ok: (v) => v < 5, base: '107 habit fallbacks', tr: trend((m) => m.err), src: `[groq]/[error] lines and [llm] fallback/timeouts, ${fmtYM(last.k)} · ${all((m) => m.err)} since genesis` });
  // 12. beliefs → behaviour (psyche.beliefs): the matching behaviour in the 14 game days after a theme strengthens vs before
  const bw = ps?.beliefs;
  if (bw?.metric) {
    const m = bw.metric, tot = m.totals || {}, lab = bw.labels || {};
    const themes = Object.entries(bw.weights || {}).filter(([, w]) => w > 0.05).sort((a, b) => b[1] - a[1]).map(([k, w]) => `${lab[k] || k} ${w.toFixed(2)}`);
    const rates = Object.entries(tot).filter(([, x]) => x.n).map(([k, x]) => `${lab[k] || k} ${x.m}/${x.n}`);
    const pp = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v * 100))} pts`;
    card({ name: 'Belief → behaviour', v: m.scored ? m.meanDelta : null, fmt: pp, target: 'matching choices rise after a belief strengthens', ok: (v) => v > 0, base: 'beliefs never reached his choices',
      tr: (m.marks || []).filter((x) => x.delta != null).map((x, i) => [i, x.delta]),
      src: `psyche.beliefs: ${m.scored} of ${(m.marks || []).length} strengthening marks scored (${m.positive} with more matching behaviour after) · weights now: ${themes.join(', ') || '—'} · matching choices overall: ${rates.join(', ') || '—'} · ${(bw.decisions || []).length} recent decisions changed by a belief${bw.decisions?.length ? ` (latest: ${bw.decisions.at(-1).verb} — “${bw.decisions.at(-1).text}”)` : ''}` });
  } else card({ name: 'Belief → behaviour', v: null, target: 'matching choices rise after a belief strengthens', src: 'needs the psyche module (parts.psyche.beliefs)' });
  // 13–16. novelty (the wander module + psyche's daily novelty share + memory's dreams): real weeks are ~80–90 % routine
  const nw = (ps?.drives?.noveltyWeekly || []).filter((r) => r[4] >= 7), nwLast = nw.at(-1) || (ps?.drives?.noveltyWeekly || []).at(-1);
  const wtr = (xs) => ({ tr: xs, trLabel: 'per game week' });
  if (nwLast) card({ name: 'Weekly novelty share', v: nwLast[1], fmt: pct, target: '10–20% new (the rest routine)', ok: (v) => v >= 0.1 && v <= 0.2, base: 'not measured (same places, people, acts)', ...wtr(nw.map((r, i) => [i, r[1]])),
    src: `psyche.drives.noveltyWeekly: of the distinct things he did, where and with whom in the 7 days from ${fmtDate(dateOfDay(nwLast[0]))}, ${nwLast[2]} of ${nwLast[3]} were first-ever or unfamiliar (familiarity < 0.35) · ${nw.length} full weeks on record${ps?.drives?.noveltyToday ? ` · today so far ${ps.drives.noveltyToday.novel}/${ps.drives.noveltyToday.seen}` : ''}` });
  else card({ name: 'Weekly novelty share', v: null, target: '10–20%', src: 'needs the psyche module (parts.psyche.drives.noveltyWeekly)' });
  const wa = S.parts.wander, wk = (wa?.weeks || []).filter((w, i, a) => i < a.length - 1 || a.length === 1), wkLast = wk.at(-1);
  if (wa && wkLast) {
    card({ name: 'Ideas per week', v: wkLast.ideas, fmt: (v) => `${v}`, target: '7–21 (1–3 a day, from idle moments)', ok: (v) => v >= 5 && v <= 21, base: 'none (nothing generated new possibilities)', ...wtr(wk.map((w, i) => [i, w.ideas])),
      src: `wander.weeks: ${wkLast.ideas} ideas in the week from ${fmtDate(dateOfDay(wkLast.from))} · ${wa.stats.ideas} since the module began (${wa.stats.fired} idle moments turned into a thought, ${wa.stats.below} of them too weak to become an idea) · every idea carries its causes (Mind tab, Ideas & dreams)` });
    const act = wk.reduce((a, w) => a + w.acted, 0), dec = wk.reduce((a, w) => a + w.acted + w.faded, 0);
    card({ name: 'Ideas acted on', v: dec ? act / dec : null, fmt: pct, target: 'some, not all (~15–50%)', ok: (v) => v >= 0.1 && v <= 0.6, base: '—', ...wtr(wk.map((w, i) => [i, w.acted + w.faded ? w.acted / (w.acted + w.faded) : null]).filter((p) => p[1] != null)),
      src: `wander: ${act} acted, ${dec - act} let go of the ${dec} ideas that have run their course in the last ${wk.length} weeks · ${wa.live?.length || 0} live now · new places known ${wa.stats.learned} (map: ${Object.entries(wa.coverage || {}).map(([k, c]) => `${k} ${c.known}/${c.total}`).join(', ')})` });
  } else { card({ name: 'Ideas per week', v: null, target: '7–21', src: 'needs the wander module (parts.wander)' }); card({ name: 'Ideas acted on', v: null, target: '~15–50%', src: 'needs the wander module (parts.wander)' }); }
  const dn = mem?.dreams?.nights || [];
  if (dn.length) {
    const lastW = dn.slice(-7), perW = lastW.filter((n) => n[1]).length * (7 / lastW.length);
    const byW = []; for (let i = 0; i + 7 <= dn.length; i += 7) byW.push([byW.length, dn.slice(i, i + 7).filter((n) => n[1]).length]);
    card({ name: 'Dreams remembered per week', v: perW, fmt: (v) => v.toFixed(1), target: '~2–3 (about 1 night in 3)', ok: (v) => v >= 1 && v <= 4, base: 'none', ...wtr(byW),
      src: `memory.dreams: ${dn.filter((n) => n[1]).length} of the last ${dn.length} nights (rate ${pct(mem.dreams.rate)}) · stored as episodes with origin "dreamed" — never counted as something that happened${mem.dreams.residue ? ` · this morning: “${trunc(mem.dreams.residue.text, 80)}”` : ''}` });
  } else card({ name: 'Dreams remembered per week', v: null, target: '~2–3', src: 'needs the memory module (parts.memory.dreams)' });
  $('humCards').innerHTML = cards.map((c) => { const has = c.v != null && Number.isFinite(+c.v); const ok = has && c.ok ? c.ok(c.v) : null; return `<div class="card hum"><h3>${esc(c.name)}</h3><div class="hv"><b>${has ? esc((c.fmt || String)(c.v)) : '—'}</b>${ok == null ? '' : ok ? '<span class="st ok">✓ on target</span>' : '<span class="st no">✗ off target</span>'}</div><div class="ht">target <b>${esc(c.target)}</b>${c.base ? ` · baseline ${esc(c.base)}` : ''}</div>${c.tr?.length > 1 ? `<div class="htr">${spark(c.tr, { w: 260, h: 34, color: css('--blue') })}<small>${c.trLabel ? esc(c.trLabel) : `per game month, ${esc(fmtYM(months[0].k))} → ${esc(fmtYM(months.at(-1).k))}`}</small></div>` : ''}${src(esc(c.src))}</div>`; }).join('');
  // the detailed monthly table
  $('humT').innerHTML = `<thead><tr><th>Game month</th><th class="num">Reflections</th><th class="num">5-gram reuse</th><th class="num">Same story</th><th class="num">People</th><th class="num">Moods</th><th class="num">Off-plan</th><th class="num">Season-aware</th><th class="num">LLM errors</th></tr></thead><tbody>${months.slice().reverse().map((m) => `<tr><td>${esc(fmtYM(m.k))}</td><td class="num">${m.refl}</td><td class="num">${m.grams ? pct(m.rgrams / m.grams) : '—'}</td><td class="num">${m.same}/${m.story}</td><td class="num">${m.people.size}</td><td class="num" title="${esc(Object.entries(m.moods).map(([k, v]) => `${k} ${v}`).join(', '))}">${Object.keys(m.moods).length}</td><td class="num">${m.dec ? pct(m.off / m.dec) : '—'}</td><td class="num">${m.texts ? pct(m.aware / m.texts) : '—'}</td><td class="num">${m.err}</td></tr>`).join('')}</tbody>`;
}
function commitTrend(res) {
  const by = new Map(); for (const c of res) { if (!c.closedAt) continue; const k = dateOfDay(dayOf(c.closedAt)).slice(0, 7); const o = by.get(k) || { k, kept: 0, n: 0 }; o.n++; if (c.status === 'kept') o.kept++; by.set(k, o); }
  return [...by.values()].sort((a, b) => (a.k < b.k ? -1 : 1)).map((o, i) => [i, o.kept / o.n]);
}
export const _k = KINDS;
