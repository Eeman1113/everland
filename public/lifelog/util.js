// lifelog/util.js: small shared helpers (DOM, formatting, game dates, chart frames, tables, empty states).
/* global d3 */
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const yen = (n) => (n == null || !Number.isFinite(+n) ? '—' : (n < 0 ? '−' : '') + '¥' + Math.round(Math.abs(n)).toLocaleString('en-US'));
export const hhmm = (h) => { h = ((h % 24) + 24) % 24; const m = Math.round(h * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const trunc = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
export const pct = (v, d = 0) => (v == null || !Number.isFinite(+v) ? '—' : (v * 100).toFixed(d) + '%');
export const num = (v, d = 1) => (v == null || !Number.isFinite(+v) ? '—' : (+v).toFixed(d).replace(/\.0+$/, ''));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ---------------------------------------------------------------- game time (CONTRACT.md: game day 1 = 2023-04-03, a Monday)
const EPOCH = Date.UTC(2023, 3, 3);
export const dayOf = (t) => Math.floor(t / 24) + 1;
export const dateOfDay = (day) => new Date(EPOCH + (day - 1) * 86400e3).toISOString().slice(0, 10);
export const dateOfT = (t) => dateOfDay(dayOf(t));
export const ymOfT = (t) => dateOfT(t).slice(0, 7);
export const dayOfDate = (s) => Math.round((Date.parse(s + 'T00:00:00Z') - EPOCH) / 86400e3) + 1;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };
export const fmtYM = (s) => { const [y, m] = s.split('-'); return `${MON[+m - 1]} ${y}`; };
/** game hours → "Tue 3 Dec 2026 · 14:05" */
export const gtime = (t) => { if (t == null || !Number.isFinite(+t)) return ''; const d = dayOf(t); return `${DAYS[d % 7].slice(0, 3)} ${fmtDate(dateOfDay(d))} · ${hhmm(t - (d - 1) * 24)}`; };
export const gdate = (t) => (t == null || !Number.isFinite(+t) ? '' : fmtDate(dateOfT(t)));
export const realStamp = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------- tooltip
const tipEl = () => $('tip');
export function showTip(e, html) { const tip = tipEl(); tip.innerHTML = html; tip.style.display = 'block'; const w = tip.offsetWidth || 300; const x = Math.min(innerWidth - w - 8, e.clientX + 14); tip.style.left = Math.max(8, x) + 'px'; const y = e.clientY + 14 + tip.offsetHeight > innerHeight ? e.clientY - tip.offsetHeight - 10 : e.clientY + 14; tip.style.top = y + 'px'; }
export function hideTip() { tipEl().style.display = 'none'; }

// ---------------------------------------------------------------- charts
export function frame(el, m = { t: 10, r: 14, b: 28, l: 48 }) {
  const node = typeof el === 'string' ? document.getElementById(el) : el;
  const svg = d3.select(node); svg.selectAll('*').remove();
  const W = node.clientWidth || node.parentNode?.clientWidth || 600, H = node.clientHeight || 260;
  svg.attr('viewBox', `0 0 ${W} ${H}`);
  return { svg, W, H, m, g: svg.append('g').attr('transform', `translate(${m.l},${m.t})`), w: Math.max(10, W - m.l - m.r), h: Math.max(10, H - m.t - m.b) };
}
export function color(c, a) { const k = d3.color(c); if (!k) return c; k.opacity = a; return k + ''; }
export const feelColor = (f) => d3.interpolateRgbBasis(['#b8452f', '#c9b79c', '#3f8a5a'])((clamp(f, -5, 5) + 5) / 10);
export const valColor = (v) => d3.interpolateRgbBasis(['#b8452f', '#c9b79c', '#3f8a5a'])((clamp(v, -1, 1) + 1) / 2);
export const painColor = (p) => (p <= 0.05 ? null : d3.interpolateRgb('#f2d9a8', '#b8302a')(clamp(p / 10, 0, 1)));
/** Fixed categorical order (validated against both paper surfaces); never cycled — callers fold extras into "Other". */
export const CAT = ['#3a6ea5', '#c8432b', '#2f7d78', '#d9a521', '#7d4e8c', '#5d8a3a', '#b8732e', '#8a7b6a'];

function axisGrid(F, y, ticks = 5) { F.g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(ticks).tickSize(-F.w).tickFormat('')).call((g) => g.select('.domain').remove()); }

/**
 * Line chart (one y-axis). series = [{ name, color, points:[{x,y}], dash?, band?:[{x,y0,y1}], step? }]
 * opts: { x:'time'|'linear'|'day', yFmt, xFmt, yDomain, yLabel, markers, hline:[{y,label,color}], tipX(x) }
 */
export function lineChart(el, series, opts = {}) {
  const F = frame(el, opts.margin || { t: opts.yLabel ? 24 : 12, r: 16, b: 28, l: 50 });
  const all = series.flatMap((s) => s.points).filter((p) => p.y != null && Number.isFinite(p.y));
  if (!all.length) return empty(el, opts.empty || 'No data yet.');
  const xs = all.map((p) => p.x), x = (opts.x === 'time' ? d3.scaleTime() : d3.scaleLinear()).domain(opts.xDomain || d3.extent(xs)).range([0, F.w]);
  if (x.domain()[0] === x.domain()[1]) x.domain([+x.domain()[0] - 1, +x.domain()[1] + 1]);
  const bandYs = series.flatMap((s) => (s.band || []).flatMap((b) => [b.y0, b.y1]));
  const ext = d3.extent([...all.map((p) => p.y), ...bandYs, ...(opts.hline || []).map((h) => h.y)]);
  const y = d3.scaleLinear().domain(opts.yDomain || [Math.min(0, ext[0]), ext[1] === ext[0] ? ext[1] + 1 : ext[1]]).nice().range([F.h, 0]);
  axisGrid(F, y);
  for (const s of series) {
    if (s.band?.length) F.g.append('path').datum(s.band).attr('fill', color(s.color, 0.16)).attr('d', d3.area().x((d) => x(d.x)).y0((d) => y(d.y0)).y1((d) => y(d.y1)).curve(d3.curveMonotoneX));
    const pts = s.points.filter((p) => p.y != null && Number.isFinite(p.y));
    F.g.append('path').datum(pts).attr('fill', 'none').attr('stroke', s.color).attr('stroke-width', s.width || 2).attr('stroke-dasharray', s.dash || null)
      .attr('d', d3.line().x((d) => x(d.x)).y((d) => y(d.y)).curve(s.step ? d3.curveStepAfter : d3.curveMonotoneX));
    if (opts.markers || s.markers) F.g.append('g').selectAll('circle').data(pts).join('circle').attr('cx', (d) => x(d.x)).attr('cy', (d) => y(d.y)).attr('r', 3.5).attr('fill', s.color).attr('stroke', css('--card')).attr('stroke-width', 1.5);
  }
  for (const h of opts.hline || []) {
    F.g.append('line').attr('x1', 0).attr('x2', F.w).attr('y1', y(h.y)).attr('y2', y(h.y)).attr('stroke', h.color || css('--ink-3')).attr('stroke-dasharray', '4 3');
    if (h.label) F.g.append('text').attr('x', F.w - 4).attr('y', y(h.y) - 4).attr('text-anchor', 'end').text(h.label);
  }
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(F.w / 90))).tickFormat(opts.xFmt || null));
  F.g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(opts.yFmt || null));
  if (opts.yLabel) F.svg.append('text').attr('x', 6).attr('y', 9).attr('class', 'ylab').text(opts.yLabel);
  // crosshair + tooltip
  const cross = F.g.append('line').attr('y1', 0).attr('y2', F.h).attr('stroke', css('--ink-3')).attr('stroke-width', 1).style('display', 'none');
  F.g.append('rect').attr('width', F.w).attr('height', F.h).attr('fill', 'transparent')
    .on('mousemove', (e) => {
      const [mx] = d3.pointer(e); const xv = x.invert(mx);
      const rows = series.map((s) => { const p = nearest(s.points, +xv); return p ? { s, p } : null; }).filter(Boolean);
      if (!rows.length) return;
      cross.style('display', null).attr('x1', x(rows[0].p.x)).attr('x2', x(rows[0].p.x));
      showTip(e, `<b>${esc(opts.tipX ? opts.tipX(rows[0].p.x) : (opts.xFmt ? opts.xFmt(rows[0].p.x) : rows[0].p.x))}</b>` + rows.map(({ s, p }) => `<br><span class="sw" style="background:${s.color}"></span>${esc(s.name)}: <b>${esc(opts.yFmt ? opts.yFmt(p.y) : num(p.y, 2))}</b>${p.note ? ' · ' + esc(p.note) : ''}`).join(''));
    }).on('mouseleave', () => { cross.style('display', 'none'); hideTip(); });
  if (series.length > 1 && opts.legend !== false) legend(el, series);
  return F;
}
function nearest(pts, xv) { let best = null, bd = Infinity; for (const p of pts) { if (p.y == null) continue; const d = Math.abs(+p.x - xv); if (d < bd) { bd = d; best = p; } } return best; }
export function legend(el, series) {
  const node = typeof el === 'string' ? document.getElementById(el) : el; let lg = node.previousElementSibling;
  if (!lg || !lg.classList.contains('lg')) { lg = document.createElement('div'); lg.className = 'lg'; node.parentNode.insertBefore(lg, node); }
  lg.innerHTML = series.map((s) => `<span><i style="background:${s.color};${s.dash ? 'height:2px;border-top:2px dashed ' + s.color + ';background:none' : ''}"></i>${esc(s.name)}</span>`).join('');
}

/** Vertical bars over x (time or index). data=[{x, y, color?, tip?}] */
export function barChart(el, data, opts = {}) {
  const F = frame(el, opts.margin || { t: opts.yLabel ? 24 : 12, r: 12, b: 28, l: 50 });
  if (!data.length) return empty(el, opts.empty || 'No data yet.');
  const x = d3.scaleBand().domain(data.map((d) => d.x)).range([0, F.w]).padding(opts.pad ?? 0.2);
  const ys = data.flatMap((d) => [d.y, d.y0 ?? 0]);
  const y = d3.scaleLinear().domain(opts.yDomain || [Math.min(0, d3.min(ys)), Math.max(d3.max(ys), 1e-9)]).nice().range([F.h, 0]);
  axisGrid(F, y);
  F.g.append('g').selectAll('rect').data(data).join('rect').attr('x', (d) => x(d.x)).attr('width', Math.max(1, x.bandwidth()))
    .attr('y', (d) => y(Math.max(d.y, d.y0 ?? 0))).attr('height', (d) => Math.max(d.y === 0 ? 0 : 1, Math.abs(y(d.y) - y(d.y0 ?? 0)))).attr('rx', Math.min(3, x.bandwidth() / 3)).attr('fill', (d) => d.color || opts.color || css('--teal'))
    .on('mousemove', (e, d) => showTip(e, d.tip || `<b>${esc(opts.xFmt ? opts.xFmt(d.x) : d.x)}</b><br>${esc(opts.yFmt ? opts.yFmt(d.y) : d.y)}`)).on('mouseleave', hideTip);
  for (const h of opts.hline || []) { F.g.append('line').attr('x1', 0).attr('x2', F.w).attr('y1', y(h.y)).attr('y2', y(h.y)).attr('stroke', h.color || css('--ink-3')).attr('stroke-dasharray', '4 3'); if (h.label) F.g.append('text').attr('x', F.w - 4).attr('y', y(h.y) - 4).attr('text-anchor', 'end').text(h.label); }
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, F.w / 64)));
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).tickValues(x.domain().filter((_, i) => i % every === 0)).tickFormat(opts.xFmt || null));
  F.g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(opts.yFmt || null));
  if (opts.yLabel) F.svg.append('text').attr('x', 6).attr('y', 9).attr('class', 'ylab').text(opts.yLabel);
  return F;
}

/** Stacked vertical bars. rows=[{x, parts:{k:v}}], keys in fixed order, colors aligned to keys. */
export function stackChart(el, rows, keys, colors, opts = {}) {
  const F = frame(el, opts.margin || { t: 12, r: 12, b: 28, l: 56 });
  if (!rows.length) return empty(el, opts.empty || 'No data yet.');
  const st = d3.stack().keys(keys).value((d, k) => Math.max(0, d.parts[k] || 0))(rows);
  const x = d3.scaleBand().domain(rows.map((r) => r.x)).range([0, F.w]).padding(0.22);
  const y = d3.scaleLinear().domain([0, d3.max(st.at(-1), (d) => d[1]) || 1]).nice().range([F.h, 0]);
  axisGrid(F, y);
  st.forEach((layer, i) => F.g.append('g').selectAll('rect').data(layer).join('rect').attr('x', (d) => x(d.data.x)).attr('width', x.bandwidth())
    .attr('y', (d) => y(d[1])).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1]) - (d[1] > d[0] ? 1 : 0))).attr('fill', colors[i])
    .on('mousemove', (e, d) => showTip(e, `<b>${esc(opts.xFmt ? opts.xFmt(d.data.x) : d.data.x)}</b>` + keys.map((k, j) => `<br><span class="sw" style="background:${colors[j]}"></span>${esc(k)}: <b>${esc(opts.yFmt ? opts.yFmt(d.data.parts[k] || 0) : d.data.parts[k] || 0)}</b>`).join(''))).on('mouseleave', hideTip));
  const every = Math.max(1, Math.ceil(rows.length / Math.max(2, F.w / 64)));
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).tickValues(x.domain().filter((_, i) => i % every === 0)).tickFormat(opts.xFmt || null));
  F.g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(opts.yFmt || null));
  legend(el, keys.map((k, i) => ({ name: k, color: colors[i] })));
  return F;
}

/** Horizontal bars with labels (the existing page's hbar). data=[{k,label?,v,color?}] */
export function hbar(el, data, color, fmt = (v) => v.toLocaleString(), extra, opts = {}) {
  const F = frame(el, { t: 4, r: 64, b: 6, l: opts.l || 128 }); if (!data.length) return empty(el, opts.empty || 'No data yet.');
  const y = d3.scaleBand().domain(data.map((d) => d.k)).range([0, F.h]).padding(0.22);
  const lo = Math.min(0, d3.min(data, (d) => d.v)), hi = Math.max(0, d3.max(data, (d) => d.v));
  const x = d3.scaleLinear().domain(opts.domain || [lo, hi || 1]).range([0, F.w]);
  const g = F.g.selectAll('g').data(data).join('g').attr('transform', (d) => `translate(0,${y(d.k)})`);
  g.append('rect').attr('height', y.bandwidth()).attr('x', (d) => x(Math.min(0, d.v))).attr('width', (d) => Math.max(1, Math.abs(x(d.v) - x(0)))).attr('rx', 3).attr('fill', (d) => d.color || (typeof color === 'function' ? color(d) : color))
    .on('mousemove', (e, d) => showTip(e, `<b>${esc(d.label || d.k)}</b><br>${esc(fmt(d.v))}${extra ? ' · ' + esc(extra(d)) : ''}`)).on('mouseleave', hideTip);
  g.append('text').attr('x', -8).attr('y', y.bandwidth() / 2).attr('dy', '.35em').attr('text-anchor', 'end').text((d) => trunc(d.label || d.k, opts.cut || 20));
  g.append('text').attr('x', (d) => Math.max(x(d.v), x(0)) + 6).attr('y', y.bandwidth() / 2).attr('dy', '.35em').text((d) => fmt(d.v));
  if (lo < 0) F.g.append('line').attr('x1', x(0)).attr('x2', x(0)).attr('y1', 0).attr('y2', F.h).attr('stroke', css('--ink-3'));
  return F;
}

/** A tiny inline sparkline as an SVG string (no axes). pts=[[x,y]] */
export function spark(pts, { w = 120, h = 26, color: c = '#2f7d78', yDomain = null, dots = false } = {}) {
  pts = (pts || []).filter((p) => p && Number.isFinite(p[1])); if (pts.length < 1) return '<span class="muted">—</span>';
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), [y0, y1] = yDomain || [Math.min(...ys), Math.max(...ys)];
  const X = (v) => (x1 === x0 ? w / 2 : ((v - x0) / (x1 - x0)) * (w - 4) + 2), Y = (v) => (y1 === y0 ? h / 2 : h - 3 - ((v - y0) / (y1 - y0)) * (h - 6));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}" fill="none" stroke="${c}" stroke-width="1.6"/>${dots || pts.length === 1 ? pts.map((p) => `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="2" fill="${c}"/>`).join('') : ''}</svg>`;
}
/** A horizontal meter (0..1) as HTML. */
export const meter = (v, c = 'var(--teal)', marks = []) => `<span class="meter"><i style="width:${(clamp(+v || 0, 0, 1) * 100).toFixed(1)}%;background:${c}"></i>${marks.map((m) => `<b style="left:${(clamp(m.v, 0, 1) * 100).toFixed(1)}%" title="${esc(m.label)}"></b>`).join('')}</span>`;

export function empty(el, text) {
  const node = typeof el === 'string' ? document.getElementById(el) : el;
  if (node.tagName?.toLowerCase() === 'svg') {
    const svg = d3.select(node); svg.selectAll('*').remove(); const W = node.clientWidth || 300, H = node.clientHeight || 120;
    svg.attr('viewBox', `0 0 ${W} ${H}`).append('text').attr('x', W / 2).attr('y', H / 2).attr('text-anchor', 'middle').attr('class', 'emptytxt').text(text);
    const lg = node.previousElementSibling; if (lg?.classList.contains('lg')) lg.innerHTML = '';
  } else node.innerHTML = `<p class="empty">${esc(text)}</p>`;
  return null;
}

// ---------------------------------------------------------------- tables (sortable; rendered rows capped for speed)
export function table(el, cols, rows, state, rerender, { cap = 400, emptyText = 'Nothing here yet.' } = {}) {
  const t = typeof el === 'string' ? $(el) : el; if (!t) return;
  state.k ??= cols.find((c) => c.sort)?.k; state.dir ??= cols.find((c) => c.sort)?.dir ?? -1;
  const c0 = cols.find((c) => c.k === state.k);
  const val = (c, r) => (c.v ? c.v(r) : r[c.k]);
  const sorted = c0 ? [...rows].sort((a, b) => { const va = val(c0, a), vb = val(c0, b); return (va > vb ? 1 : va < vb ? -1 : 0) * state.dir; }) : rows;
  const shown = sorted.slice(0, cap);
  t.innerHTML = `<thead><tr>${cols.map((c) => `<th data-k="${c.k}" class="${c.k === state.k ? 'sorted' + (state.dir > 0 ? ' asc' : '') : ''}${c.num ? ' num' : ''}">${c.label}</th>`).join('')}</tr></thead><tbody>${shown.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${c.html ? c.html(r) : esc(r[c.k])}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="muted">${esc(emptyText)}</td></tr>`}${sorted.length > cap ? `<tr><td colspan="${cols.length}" class="muted">… ${(sorted.length - cap).toLocaleString()} more (narrow the search to see them)</td></tr>` : ''}</tbody>`;
  t.querySelectorAll('th').forEach((th) => th.onclick = () => { const k = th.dataset.k; if (state.k === k) state.dir *= -1; else { state.k = k; state.dir = -1; } rerender(); });
}

/** "source: … · units" caption under a chart. */
export const src = (s) => `<div class="srcnote">${s}</div>`;
export const tag = (s, cls = '') => `<span class="tag ${cls}">${esc(s)}</span>`;
export const chainLink = (id, label = '⟶ causes') => (id && typeof id === 'string' ? `<a href="#chains" class="chainlink" data-chain="${esc(id)}" title="open the cause chain of ${esc(id)}">${esc(label)}</a>` : '');
/** Render a cause list: event ids become chain links, condition records become pills. */
export function causesHtml(causes, evById) {
  return (causes || []).map((c) => {
    if (typeof c === 'string') { const e = evById?.get(c); return `<a href="#chains" class="cause ev" data-chain="${esc(c)}" title="${esc(c)}">${esc(e ? trunc(e.text || e.type, 60) : c)}</a>`; }
    if (c && typeof c === 'object') return `<span class="cause cond">${esc(c.cond || 'condition')}${c.value != null ? ': ' + esc(typeof c.value === 'object' ? JSON.stringify(c.value) : c.value) : ''}</span>`;
    return '';
  }).join(' ') || '<span class="muted">—</span>';
}
