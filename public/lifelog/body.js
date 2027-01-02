// lifelog/body.js: the Body view (anatomical figure front & back, replay scrubber, vitals) and the Health view.
// Source: /api/brain/life → parts.body = server/life/body observe(); events from /api/brain/events.
import { $, esc, num, pct, yen, gtime, gdate, fmtDate, dayOfDate, dateOfDay, painColor, lineChart, barChart, table, src, tag, showTip, hideTip, causesHtml, chainLink, meter, spark, CAT, css, cap, trunc, clamp } from './util.js';
import { S, EV, evOf } from './store.js';

const REGION_LABEL = { head: 'head', neck: 'neck', shoulderL: 'left shoulder', shoulderR: 'right shoulder', upperBack: 'upper back', lowerBack: 'lower back', armL: 'left arm', armR: 'right arm', handL: 'left hand & wrist', handR: 'right hand & wrist', hipL: 'left hip', hipR: 'right hip', kneeL: 'left knee', kneeR: 'right knee', ankleL: 'left ankle', ankleR: 'right ankle', footL: 'left foot', footR: 'right foot', chest: 'chest', abdomen: 'abdomen' };
export const regionLabel = (r) => REGION_LABEL[r] || r || 'whole body';
const sinceStr = (x) => (typeof x === 'number' ? gdate(x) : x);

// ---------------------------------------------------------------- the figure: shapes in (dx from the midline, y); +dx = his left
const P = {
  head: { e: [0, 36, 21, 26] }, neck: { p: [[-9, 60], [9, 60], [11, 81], [-11, 81]] },
  torsoTop: { p: [[-30, 81], [30, 81], [38, 96], [34, 150], [-34, 150], [-38, 96]] },
  torsoLow: { p: [[-34, 150], [34, 150], [32, 180], [31, 205], [-31, 205], [-32, 180]] },
  shoulder: { e: [43, 93, 13, 12] },
  arm: { p: [[45, 104], [56, 100], [63, 140], [68, 188], [74, 252], [62, 256], [55, 192], [48, 148]] },
  hand: { p: [[62, 258], [75, 256], [81, 272], [79, 290], [71, 297], [63, 289], [60, 273]] },
  hip: { p: [[1, 205], [31, 205], [36, 228], [35, 252], [17, 259], [2, 257]] },
  thigh: { p: [[3, 258], [35, 253], [32, 300], [28, 328], [11, 328], [6, 300]] },
  knee: { e: [19, 340, 10, 12] },
  shin: { p: [[10, 352], [28, 352], [27, 390], [25, 411], [15, 411], [12, 390]] },
  ankle: { e: [20, 417, 7, 6] },
  foot: { p: [[13, 422], [27, 422], [32, 435], [29, 443], [14, 443], [11, 434]] },
  heel: { p: [[13, 422], [27, 422], [29, 434], [25, 442], [15, 442], [11, 434]] },
};
// region → [shape, sided?] per view
const LAYOUT = {
  front: [['torsoTop', 'chest'], ['torsoLow', 'abdomen'], ['neck', 'neck'], ['head', 'head'], ['thigh', null, 1], ['shin', null, 1], ['hip', 'hip', 1], ['arm', 'arm', 1], ['shoulder', 'shoulder', 1], ['hand', 'hand', 1], ['knee', 'knee', 1], ['ankle', 'ankle', 1], ['foot', 'foot', 1]],
  back: [['torsoTop', 'upperBack'], ['torsoLow', 'lowerBack'], ['neck', 'neck'], ['head', 'head'], ['thigh', null, 1], ['shin', null, 1], ['hip', 'hip', 1], ['arm', 'arm', 1], ['shoulder', 'shoulder', 1], ['hand', 'hand', 1], ['knee', 'knee', 1], ['ankle', 'ankle', 1], ['heel', 'foot', 1]],
};
const curve = (pts) => { // a closed Catmull-Rom curve through the points (soft, hand-drawn line)
  const n = pts.length; let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n; i++) { const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n]; const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]; d += `C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`; }
  return d + 'Z';
};
function shapeD(def, sx, ox) { // sx = ±1 mirror, ox = figure x offset (midline)
  if (def.e) { const [dx, cy, rx, ry] = def.e, cx = ox + sx * dx; return { d: `M${cx - rx},${cy}a${rx},${ry} 0 1,0 ${2 * rx},0a${rx},${ry} 0 1,0 ${-2 * rx},0Z`, c: [cx, cy] }; }
  const pts = def.p.map(([dx, y]) => [ox + sx * dx, y]); const c = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
  return { d: curve(pts), c };
}

/** values = { region: { pain, chronic, conds:[…], cast, scars } } → SVG string of both figures. */
function figureSVG(values, sel) {
  let out = '<defs><pattern id="castHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" stroke-width="1.6" opacity=".55"/></pattern></defs>';
  const badges = [];
  for (const [vi, view] of ['front', 'back'].entries()) {
    const ox = 110 + vi * 230;
    out += `<text x="${ox}" y="470" text-anchor="middle" class="figlab">${view === 'front' ? 'front' : 'back'}</text><text x="${ox - 70}" y="16" class="figside">${view === 'front' ? 'R' : 'L'}</text><text x="${ox + 70}" y="16" class="figside" text-anchor="end">${view === 'front' ? 'L' : 'R'}</text>`;
    for (const [shape, region, sided] of LAYOUT[view]) {
      for (const side of sided ? ['L', 'R'] : ['']) {
        const s = side === 'R' ? -1 : 1, sx = (view === 'front' ? 1 : -1) * s;
        const { d, c } = shapeD(P[shape], sx, ox), key = region ? region + side : null, v = key ? values[key] : null;
        const fill = v ? painColor(v.pain) : null;
        out += `<path d="${d}" class="part${key ? ' reg' : ' neutral'}${v?.chronic ? ' chronic' : ''}${sel === key ? ' sel' : ''}" ${key ? `data-r="${key}"` : ''} style="${fill ? `fill:${fill}` : ''}"/>`;
        if (v?.cast) out += `<path d="${d}" class="cast" pointer-events="none"/>`;
        if (v && (v.conds.length || v.scars.length)) badges.push({ c, v, key });
      }
    }
  }
  for (const b of badges) {
    const [x, y] = b.c;
    if (b.v.conds.length) out += `<g class="badge" data-r="${b.key}"><circle cx="${x + 9}" cy="${y - 9}" r="7"/><text x="${x + 9}" y="${y - 6}" text-anchor="middle">${b.v.conds.length}</text></g>`;
    for (const [i] of b.v.scars.entries()) out += `<path class="scar" d="M${x - 6 + i * 5},${y + 4}l4,4m0,-4l-4,4" pointer-events="none"/>`;
  }
  return out;
}

// ---------------------------------------------------------------- body state → per-region values (now, or a replayed day)
const allConds = (b) => [...(b.conditions || []), ...((b.history?.conds) || [])];
function nowValues(b) {
  const V = {};
  for (const [r, x] of Object.entries(b.regions || {})) {
    const conds = (x.conditions || []).map((u) => (b.conditions || []).find((c) => c.uid === u)).filter(Boolean);
    V[r] = { pain: x.pain || 0, chronic: x.chronic, conds, cast: conds.some((c) => c.tx?.immobilised), scars: x.scars || [], src: 'pain now (0–10)' };
  }
  return V;
}
function dayValues(b, i) {
  const day = b.timeline[i], V = {};
  for (const [r, x] of Object.entries(b.regions || {})) V[r] = { pain: day.regions?.[r] ?? 0, chronic: x.chronic, conds: [], cast: false, scars: (x.scars || []).filter((s) => s.t <= (day.day) * 24), src: day.regions ? 'pain that day (0–10)' : 'condition severity that day ×10 (per-region pain is not in the day sample)' };
  const t0 = (day.day - 1) * 24, t1 = t0 + 24;
  for (const cs of day.conds || []) {
    const [id, sev] = String(cs).split(':'), c = allConds(b).find((c) => c.id === id && (c.startT ?? c.onsetT) <= t1 && (c.endT == null || c.endT >= t0));
    if (!c) continue;
    const r = c.region; if (!r || !V[r]) continue;
    V[r].conds.push({ ...c, sev: +sev });
    if (!day.regions) V[r].pain = Math.max(V[r].pain, +sev * 10);
    if (c.tx?.immobilised) V[r].cast = true;
  }
  return V;
}

const B = { sel: null, idx: null, play: null };
export function renderBody() {
  const b = S.parts.body; const host = $('bodyView');
  if (!b) { host.querySelector('#figWrap').innerHTML = '<p class="empty">The body module has not reported yet. Its figure, pain and conditions will appear here.</p>'; return; }
  const tl = b.timeline || [];
  const sl = $('bodyScrub'); sl.max = tl.length; if (B.idx == null || B.idx > tl.length) B.idx = tl.length; sl.value = B.idx;
  const live = B.idx >= tl.length;
  const V = live ? nowValues(b) : dayValues(b, B.idx);
  $('figWrap').innerHTML = `<svg viewBox="0 0 450 480" class="figure" role="img" aria-label="his body, front and back, coloured by pain">${figureSVG(V, B.sel)}</svg>`;
  $('scrubLabel').innerHTML = live ? `<b>now</b> · ${esc(gtime(b.t))}` : `<b>${esc(fmtDate(tl[B.idx].date))}</b> (game day ${tl[B.idx].day})`;
  // legend for the pain scale
  $('painKey').innerHTML = `<span>pain</span>${[0, 2, 4, 6, 8, 10].map((p) => `<i style="background:${painColor(p) || 'var(--paper-2)'}"></i><small>${p}</small>`).join('')}<span class="chronickey">chronic</span><span class="castkey">cast / immobilised</span><span class="scarkey">× scar</span>`;
  const svg = $('figWrap').querySelector('svg');
  svg.querySelectorAll('[data-r]').forEach((el) => {
    const r = el.dataset.r;
    el.onmousemove = (e) => showTip(e, regionTip(r, V[r], b));
    el.onmouseleave = hideTip;
    el.onclick = () => { B.sel = B.sel === r ? null : r; renderBody(); };
  });
  // systemic conditions (no region)
  const sys = live ? (b.conditions || []).filter((c) => !c.region) : (tl[B.idx].conds || []).map((s) => s.split(':')).filter(([id]) => allConds(b).some((c) => c.id === id && !c.region)).map(([id, sev]) => ({ id, sev: +sev, label: allConds(b).find((c) => c.id === id)?.label }));
  $('bodySys').innerHTML = sys.length ? sys.map((c) => `<span class="tag neg">${esc(c.dx?.label || c.label || c.id)} · severity ${num(c.sev, 2)}${c.phase ? ' · ' + esc(c.phase) : ''}</span>`).join(' ') : '<span class="muted">none</span>';
  renderRegionDetail(b);
  renderVitals(b, live ? null : tl[B.idx]);
  renderBodyCharts(b);
}
function regionTip(r, v, b) {
  if (!v) return esc(regionLabel(r));
  let h = `<b>${esc(cap(regionLabel(r)))}</b><br>${esc(v.src)}: <b>${num(v.pain, 1)}</b>`;
  for (const c of v.conds) h += `<br>● ${esc(c.dx?.label || c.label || c.id)}${c.what ? ` (${esc(c.what)})` : ''} · severity ${num(c.sev, 2)}${c.phase ? ' · ' + esc(c.phase) : ''}${c.onsetT != null ? ` · since ${esc(gdate(c.onsetT))}` : ''}`;
  if (v.chronic) h += `<br>chronic ${esc(v.chronic.kind)} (level ${v.chronic.level}) · ${esc(v.chronic.cause || '')} · since ${esc(sinceStr(v.chronic.since))}`;
  for (const s of v.scars) h += `<br>scar: ${esc(s.what || s.from)} (${esc(gdate(s.t))})`;
  return h + '<br><span style="opacity:.7">click for details and healing curves</span>';
}
function condSeries(b, id) { return (b.timeline || []).map((d) => { const m = (d.conds || []).find((s) => s.startsWith(id + ':')); return m ? { x: d.day, y: +m.split(':')[1] } : { x: d.day, y: null }; }); }
function renderRegionDetail(b) {
  const el = $('regionDetail'), r = B.sel;
  if (!r) { el.innerHTML = '<p class="muted">Click a part of the body for its conditions, causes and healing curves.</p>'; return; }
  const x = b.regions?.[r] || {}; const conds = allConds(b).filter((c) => c.region === r);
  let h = `<h3>${esc(cap(regionLabel(r)))} <span class="mono muted">${esc(r)}</span></h3><p>Pain now <b>${num(x.pain, 1)}</b>/10</p>`;
  if (x.chronic) h += `<p><b>Chronic ${esc(x.chronic.kind)}</b> (level ${x.chronic.level}) since ${esc(sinceStr(x.chronic.since))} — ${esc(x.chronic.cause || '')}</p><ul class="evid">${(x.chronic.evidence || []).map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
  // pain in this part, day by day (body.timeline keeps the last ~120 days)
  const pain = (b.timeline || []).filter((d) => d.regions).map((d) => [d.day, +(d.regions[r] ?? 0)]);
  if (pain.length > 1) {
    const mx = Math.max(...pain.map((p) => p[1]));
    h += `<div class="healing"><h4>Pain here, last ${pain.length} days</h4>${spark(pain, { w: 300, h: 56, color: css('--red'), yDomain: [0, Math.max(3, Math.ceil(mx))], dots: false })}<div class="srcnote">daily pain in this part (0–10), body.timeline · peak ${num(mx, 1)}</div></div>`;
  }
  if (!conds.length) h += '<p class="muted">No injuries or illnesses recorded here' + (x.chronic ? ' (only the chronic condition above)' : '') + '.</p>';
  const sorted = [...conds].sort((a, c) => (c.onsetT ?? c.startT ?? 0) - (a.onsetT ?? a.startT ?? 0));
  if (sorted.length) h += `<h4>Conditions here (${sorted.length}, newest first)</h4>`;
  for (const c of sorted.slice(0, 8)) {
    let ser = condSeries(b, c.id).filter((p) => p.y != null && (c.onsetT == null || p.x >= Math.floor((c.onsetT ?? c.startT) / 24) + 1) && (c.endT == null || p.x <= Math.floor(c.endT / 24) + 1) && p.y <= (c.peak ?? 1) + 0.02); // the day samples name the kind, not the case: keep its own days, never above its own peak
    let modelled = false;
    if (ser.length < 2 && Number.isFinite(c.onsetT ?? c.startT) && Number.isFinite(c.peak)) { // older than the daily samples: its shape from onset, peak and healing
      const d0 = (c.onsetT ?? c.startT) / 24 + 1, d1 = Number.isFinite(c.endT) ? c.endT / 24 + 1 : b.t / 24 + 1;
      ser = [{ x: d0, y: 0 }, { x: d0 + Math.min(1, (d1 - d0) * 0.1), y: c.peak }, { x: d0 + (d1 - d0) * 0.5, y: c.peak * 0.45 }, { x: d1, y: Number.isFinite(c.endT) ? 0 : c.sev ?? c.peak * 0.2 }];
      modelled = true;
    }
    h += `<div class="cond"><b>${esc(c.dx?.label || c.label || c.id)}</b>${c.what ? ` <span class="muted">(${esc(c.what)})</span>` : ''} ${c.endT != null ? tag('healed ' + gdate(c.endT)) : tag(c.phase || 'active', 'neg')}
      <div class="mono muted">onset ${esc(gtime(c.onsetT ?? c.startT))} · peak ${num(c.peak, 2)}${c.recDays ? ` · expected recovery ${c.recDays} days` : ''}${c.dx ? ` · diagnosed by ${esc(c.dx.by)}` : c.diagnosed === false ? ' · never diagnosed' : ''}</div>
      <div>causes: ${causesHtml(c.causes, EV.byId)}</div>
      ${c.tx && Object.keys(c.tx).length ? `<div>treatment: ${Object.keys(c.tx).map((k) => tag(k)).join(' ')}</div>` : ''}
      ${c.dx?.advice?.length ? `<div>advice: ${c.dx.advice.map(esc).join(' · ')}</div>` : ''}
      ${c.lasting?.length ? `<div>left: ${c.lasting.map((l) => tag(l.kind + (l.id ? ': ' + l.id : l.what ? ': ' + l.what : ''))).join(' ')}</div>` : ''}
      <div class="healing">${ser.length ? spark(ser.map((p) => [p.x, p.y]), { w: 300, h: 48, color: css('--red'), yDomain: [0, 1], dots: ser.length < 3 }) + `<div class="srcnote">healing curve: severity (0–1) ${modelled ? 'drawn from its onset, peak and healing date (older than the daily samples)' : 'per day, body.timeline'}${c.endT != null ? ` · ${num((c.endT - (c.onsetT ?? c.startT)) / 24, 1)} days` : ''}</div>` : '<span class="muted">no daily samples while it lasted</span>'}</div></div>`;
  }
  if (sorted.length > 8) h += `<p class="muted">and ${sorted.length - 8} earlier (Health tab)</p>`;
  el.innerHTML = h;
}
const vrow = (label, val, bar, note = '') => `<div class="vital"><span>${label}</span>${bar}<b>${val}</b>${note ? `<small>${note}</small>` : ''}</div>`;
function renderVitals(b, day) {
  const el = $('vitals'), ps = S.parts.psyche, n = S.body?.needs || {};
  if (day) {
    el.innerHTML = `<p class="muted">Replaying ${esc(fmtDate(day.date))} — the day's sample from body.timeline.</p>` +
      vrow('Vital (min)', num(day.vitalMin, 2), meter(day.vitalMin, day.vitalMin <= (b.vitalFloor?.critical ?? 0.3) ? 'var(--neg)' : 'var(--pos)', [{ v: b.vitalFloor?.floor ?? 0.15, label: 'floor' }, { v: b.vitalFloor?.critical ?? 0.3, label: 'critical' }])) +
      vrow('Fever (max)', `${num(day.feverMax, 1)} °C`, meter((day.feverMax - 35.5) / 5, day.feverMax >= 37.5 ? 'var(--neg)' : 'var(--teal)')) +
      vrow('Pain (max)', `${num(day.painMax, 1)}/10`, meter(day.painMax / 10, painColor(day.painMax) || 'var(--mid)')) +
      vrow('Slept', day.sleptH != null ? `${num(day.sleptH, 1)} h` : '—', meter((day.sleptH || 0) / 10), day.sleepQ != null ? `quality ${pct(day.sleepQ)}` : '') +
      vrow('Sleep debt', `${num(day.debtH, 1)} h`, meter(day.debtH / 16, 'var(--plum)')) +
      vrow('Food', `${day.kcal} kcal`, meter(day.kcal / 3000, 'var(--gold)'), `salt ${day.salt} g · veg ${day.veg} g · protein ${day.protein} g${day.alcohol ? ` · alcohol ${day.alcohol} g` : ''}`) +
      vrow('Nutrition', pct(day.nutritionQ), meter(day.nutritionQ)) + vrow('Weight', `${num(day.weightKg, 2)} kg`, '') + vrow('Fitness', num(day.fitness, 3), meter(day.fitness)) +
      vrow('Steps', Math.round(day.steps).toLocaleString(), meter(day.steps / 15000)) + (day.inpatient ? '<p class="neg"><b>in hospital that day</b></p>' : '');
    return;
  }
  const vf = b.vitalFloor || {}, nu = b.nutrition || {}, sl = b.sleep || {};
  el.innerHTML = vrow('Vital', num(b.vital, 2), meter(b.vital, b.vital <= (vf.critical ?? 0.3) ? 'var(--neg)' : 'var(--pos)', [{ v: vf.floor ?? 0.15, label: 'vital floor (never below)' }, { v: vf.critical ?? 0.3, label: 'critical: the rescue path fires' }]), `floor ${vf.floor} · critical ${vf.critical}${b.conscious === false ? ' · unconscious' : ''}`) +
    vrow('Energy', pct(n.energy), meter(n.energy ?? 0, 'var(--teal)'), 'mind needs.energy') +
    vrow('Fatigue', num(b.fatigue, 2), meter(b.fatigue ?? 0, 'var(--sand)')) +
    vrow('Sleep debt', `${num(sl.debtH, 1)} h`, meter((sl.debtH || 0) / 16, 'var(--plum)'), `sleep pressure ${num(sl.S, 2)}${sl.inBed ? ' · in bed' : ''}`) +
    vrow('Hunger', pct(1 - (nu.satiety ?? 1)), meter(1 - (nu.satiety ?? 1), 'var(--gold)'), `satiety ${pct(nu.satiety)}`) +
    vrow('Hydration', pct(nu.hydration), meter(nu.hydration ?? 0, 'var(--blue)'), `caffeine ${nu.caffeineMg ?? 0} mg · alcohol ${nu.alcoholG ?? 0} g in the body`) +
    vrow('Nutrition', pct(nu.q), meter(nu.q ?? 0), nu.today ? `today ${nu.today.kcal} kcal · ${nu.today.meals} meals · salt ${nu.today.salt} g` : '') +
    vrow('Weight', `${num(b.weightKg, 2)} kg`, '', `height ${b.traits?.heightCm ?? '—'} cm`) +
    vrow('Fitness', num(b.fitness, 3), meter(b.fitness ?? 0), `ceiling ${num(b.ageEffects?.fitnessCeiling, 2)} at his age`) +
    vrow('Stress', ps?.affect?.now ? num(ps.affect.now.stress, 2) : '—', meter(ps?.affect?.now?.stress ?? 0, 'var(--red)'), 'psyche') +
    vrow('Temperature', `${num(b.temperature, 1)} °C`, meter((b.temperature - 35.5) / 5, b.temperature >= 37.5 ? 'var(--neg)' : 'var(--teal)'), b.temperature >= 37.5 ? '<b class="neg">fever</b>' : 'normal') +
    vrow('Today', `${Math.round(b.today?.steps || 0).toLocaleString()} steps`, '', `walked ${Math.round(b.today?.walkMin || 0)} min · worked ${num(b.today?.workH, 1)} h · rested ${num(b.today?.restH, 1)} h`);
  // the vital floor's activations (every one an event with causes)
  const acts = [...(vf.activations || []), ...((b.history?.vitalFloor) || [])];
  $('floorActs').innerHTML = acts.length ? `<table><thead><tr><th>When</th><th>Vital</th><th>What happened</th><th>Causes</th></tr></thead><tbody>${acts.map((a) => `<tr><td class="mono">${esc(gtime(a.t))}</td><td class="num">${num(a.vital ?? a.value, 2)}</td><td>${esc(a.text || a.what || a.kind || 'floor held')}</td><td>${causesHtml(a.causes, EV.byId)} ${chainLink(a.ev || a.id)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="empty">The vital floor has never had to act. If he is ever critically ill or hurt, the guaranteed rescue (someone calls an ambulance, treatment, survival) is listed here step by step.</p>';
  const cs = b.constraints || {};
  $('bodyLimits').innerHTML = [cs.cantWork && `<span class="tag neg">can't work: ${esc((cs.cantWorkWhy || []).join(', '))}</span>`, cs.mustRest && '<span class="tag neg">must rest</span>', cs.canRideScooter === false && `<span class="tag neg">no scooter: ${esc((cs.cantRideWhy || []).join(', '))}</span>`, cs.canLift === false && '<span class="tag neg">can\'t lift</span>', cs.confinedTo && `<span class="tag neg">confined: ${esc(cs.confinedTo.kind)} ${esc(cs.confinedTo.place || '')}</span>`, `<span class="tag">walking speed ×${num(cs.speedMul, 2)}</span>`, `<span class="tag">wakes naturally ${num(cs.naturalWakeHour, 1)} h</span>`, cs.advised?.noRideUntil && `<span class="tag">advised: no riding until ${esc(gdate(cs.advised.noRideUntil))}</span>`].filter(Boolean).join(' ');
  $('bodyFeel').innerHTML = (b.perception?.facts || []).map((f) => `<li>${esc(f)}</li>`).join('') || '<li class="muted">nothing he notices right now</li>';
}
function renderBodyCharts(b) {
  const tl = b.timeline || [], dx = (d) => fmtDate(dateOfDay(d)).replace(/ \d{4}$/, '');
  const L = (id, key, name, c, opts = {}) => lineChart(id, [{ name, color: c, points: tl.map((d) => ({ x: d.day, y: d[key] })) }], { xFmt: dx, tipX: (x) => fmtDate(dateOfDay(x)), empty: 'No daily samples yet.', ...opts });
  L('bPain', 'painMax', 'max pain', css('--red'), { yDomain: [0, 10], yLabel: '0–10' });
  L('bWeight', 'weightKg', 'weight', css('--sand'), { yDomain: null, yLabel: 'kg', yFmt: (v) => v.toFixed(1) });
  L('bFit', 'fitness', 'fitness', css('--teal'), { yDomain: [0, 1] });
  lineChart('bVital', [{ name: 'lowest vital', color: css('--pos'), points: tl.map((d) => ({ x: d.day, y: d.vitalMin })) }], { yDomain: [0, 1], xFmt: dx, tipX: (x) => fmtDate(dateOfDay(x)), hline: [{ y: b.vitalFloor?.critical ?? 0.3, label: 'critical', color: css('--red') }, { y: b.vitalFloor?.floor ?? 0.15, label: 'floor', color: css('--ink-3') }] });
  barChart('bSteps', tl.map((d) => ({ x: d.day, y: Math.round(d.steps), tip: `<b>${esc(fmtDate(d.date))}</b><br>${Math.round(d.steps).toLocaleString()} steps · stood ${d.standH} h · worked ${d.workH} h` })), { xFmt: dx, color: css('--blue'), yLabel: 'steps' });
  L('bFever', 'feverMax', 'max temperature', css('--red'), { yDomain: [35.5, 40.5], yLabel: '°C', hline: [{ y: 37.5, label: 'fever' }] });
}

// ============================================================== Health
const TH = { ill: {}, care: {}, bills: {}, meds: {} };
export function renderHealth() {
  const b = S.parts.body;
  if (!b) { $('healthView').querySelectorAll('.needbody').forEach((x) => (x.innerHTML = '<p class="empty">Waiting for the body module.</p>')); return; }
  const nights = b.sleep?.nights || [], tl = b.timeline || [], dx = (d) => fmtDate(dateOfDay(d)).replace(/ \d{4}$/, '');
  // sleep: duration vs need (bars + line), debt, quality, awakenings
  barChart('hSleep', nights.map((n) => ({ x: n.day, y: n.sleptH, color: n.sleptH < n.need - 1 ? css('--plum') : css('--blue'), tip: `<b>${esc(fmtDate(dateOfDay(n.day)))}</b><br>slept ${n.sleptH} h of ${n.inBedH} h in bed · needed ${n.need} h<br>quality ${pct(n.quality)} · woke ${n.wakings}× · debt ${n.debtH} h${n.causes?.length ? '<br>because: ' + n.causes.map((c) => esc(c.cond + (c.value != null ? ' ' + c.value : ''))).join(', ') : ''}` })), { xFmt: dx, yLabel: 'hours slept (purple: > 1 h short of need)', empty: 'No nights recorded yet.' });
  lineChart('hDebt', [{ name: 'sleep debt', color: css('--plum'), points: tl.map((d) => ({ x: d.day, y: d.debtH })) }], { xFmt: dx, tipX: (x) => fmtDate(dateOfDay(x)), yLabel: 'hours' });
  lineChart('hQual', [{ name: 'quality', color: css('--teal'), points: nights.map((n) => ({ x: n.day, y: n.quality })), markers: true }], { xFmt: dx, yDomain: [0, 1], yFmt: (v) => pct(v), tipX: (x) => fmtDate(dateOfDay(x)) });
  barChart('hWake', nights.map((n) => ({ x: n.day, y: n.wakings })), { xFmt: dx, color: css('--sand'), yLabel: 'awakenings' });
  // illness and injury history
  const ill = allConds(b).map((c) => ({ ...c, active: c.endT == null }));
  table('hIll', [
    { k: 'onsetT', label: 'Onset', sort: true, v: (c) => c.onsetT ?? c.startT, html: (c) => `<span class="mono">${esc(gtime(c.onsetT ?? c.startT))}</span>` },
    { k: 'id', label: 'What', html: (c) => `<b>${esc(c.dx?.label || c.label || c.id)}</b>${c.what ? ` <span class="muted">(${esc(c.what)})</span>` : ''}<br><span class="mono muted">${esc(c.id)}${c.region ? ' · ' + esc(regionLabel(c.region)) : ''}</span>` },
    { k: 'peak', label: 'Peak', num: true, html: (c) => num(c.peak, 2) },
    { k: 'endT', label: 'Healed', v: (c) => c.endT ?? 1e12, html: (c) => (c.active ? tag(c.phase || 'active', 'neg') : `<span class="mono">${esc(gdate(c.endT))}</span><br><span class="muted">${num((c.endT - (c.onsetT ?? c.startT)) / 24, 0)} days</span>`) },
    { k: 'causes', label: 'Causes', html: (c) => causesHtml(c.causes, EV.byId) },
    { k: 'tx', label: 'Treatment · diagnosis', html: (c) => `${Object.keys(c.tx || {}).map((k) => tag(k)).join(' ')}${c.dx ? `<br>${esc(c.dx.label)} (${esc(c.dx.by)})` : c.diagnosed === false ? '<br><span class="muted">never diagnosed</span>' : ''}` },
    { k: 'lasting', label: 'Lasting', html: (c) => (c.lasting || []).map((l) => tag(l.kind + (l.id ? ': ' + l.id : ''))).join(' ') || '—' },
  ], ill, TH.ill, renderHealth, { emptyText: 'No illnesses or injuries yet — illness happens only from real exposure, injury only from a real cause.' });
  // recovery curves (severity per day, one line per condition)
  const ids = [...new Set(tl.flatMap((d) => (d.conds || []).map((s) => s.split(':')[0])))].slice(0, 7);
  lineChart('hRecov', ids.map((id, i) => ({ name: allConds(b).find((c) => c.id === id)?.label || id, color: CAT[i], points: condSeries(b, id) })), { xFmt: dx, yDomain: [0, 1], tipX: (x) => fmtDate(dateOfDay(x)), empty: 'No conditions have run their course yet — recovery curves appear when he is ill or hurt.' });
  // care episodes and their bills (bills are body events with category "medical")
  const eps = (b.care?.episodes || []).map((e) => ({ ...e }));
  const bills = evOf('bill').filter((e) => e.effects?.category === 'medical' || e.effects?.src === 'body');
  for (const e of eps) { const bl = bills.filter((x) => Math.abs(x.t - e.t) < 0.6 && (!e.place || x.place === e.place)); e.bill = bl.reduce((a, x) => a + (x.effects?.amount || 0), 0) || null; e.billEv = bl[0]?.id; }
  table('hCare', [
    { k: 't', label: 'When', sort: true, html: (e) => `<span class="mono">${esc(gtime(e.t))}</span>` },
    { k: 'kind', label: 'Kind', html: (e) => tag(e.kind, ['ambulance', 'er', 'hospital'].includes(e.kind) ? 'neg' : '') },
    { k: 'place', label: 'Where · who', html: (e) => esc(e.place || (e.witness ? `${e.witness.role}: ${e.witness.how}` : '')) },
    { k: 'reason', label: 'Why · what was done', html: (e) => `${esc(e.reason || '')}${e.items ? `<br><span class="muted">${esc(e.items.join(', '))}</span>` : ''}${e.diagnoses?.length ? `<br>dx: ${esc([...new Set(e.diagnoses)].join(', '))}` : ''}${e.rx?.length ? `<br>rx: ${esc(e.rx.map((r) => r.med || r).join(', '))}` : ''}${e.referral ? `<br>referred: ${esc(JSON.stringify(e.referral))}` : ''}` },
    { k: 'bill', label: 'Bill', num: true, html: (e) => (e.bill ? `${yen(e.bill)} ${chainLink(e.billEv, '↗')}` : '—') },
  ], eps, TH.care, renderHealth, { emptyText: 'No care yet: pharmacy, clinic, ambulance and hospital visits will be listed here with their bills.' });
  const totalBills = bills.reduce((a, x) => a + (x.effects?.amount || 0), 0);
  const adm = evOf('hospitalAdmit'), dis = evOf('discharge'), days = evOf('hospitalDay');
  $('hCareSum').innerHTML = `${eps.length} episodes · ${eps.filter((e) => e.kind === 'clinic').length} clinic · ${eps.filter((e) => e.kind === 'pharmacy').length} pharmacy · ${eps.filter((e) => e.kind === 'ambulance').length} ambulance · ${adm.length} hospital admissions (${days.length} inpatient days, ${dis.filter((d) => d.effects?.sameDay).length} same-day discharges) · medical bills ${yen(totalBills)}${b.care?.inpatient ? ` · <b class="neg">in hospital now: ${esc(b.care.inpatient.place || '')}</b>` : ''}`;
  // medications (current + taken)
  const meds = evOf('tookMedicine');
  $('hMeds').innerHTML = `${(b.medications || []).length ? `<p><b>Taking now:</b> ${(b.medications || []).map((m) => tag(`${m.name || m.med || m.id}${m.until ? ' until ' + gdate(m.until) : ''}`)).join(' ')}</p>` : '<p class="muted">No medication right now.</p>'}${meds.length ? `<table><thead><tr><th>When</th><th>What</th><th>From</th><th>Cause</th></tr></thead><tbody>${meds.slice(-40).reverse().map((e) => `<tr><td class="mono">${esc(gtime(e.t))}</td><td>${esc(e.text)}</td><td>${esc(e.effects?.source || '')}</td><td>${causesHtml(e.causes, EV.byId)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No medicine taken yet.</p>'}`;
  // follow-ups, rehab, sick calls
  const fu = b.care?.followUps || [];
  $('hFollow').innerHTML = `${b.care?.rehab ? `<p><b>Rehab:</b> ${esc(b.care.rehab.what)} · ${b.care.rehab.sessions} sessions · until ${esc(gdate(b.care.rehab.untilT))}</p>` : ''}${fu.length ? `<table><thead><tr><th>Due</th><th>What</th><th>Status</th></tr></thead><tbody>${fu.slice().sort((a, c) => a.t - c.t).map((f) => `<tr><td class="mono">${esc(gtime(f.t))}</td><td>${esc(f.what)}</td><td>${f.done ? tag('done', 'pos') : f.missed ? tag('missed', 'neg') : tag('due')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No follow-ups booked.</p>'}<p>Shifts called in sick: <b>${Object.keys(b.care?.sickCalls || {}).length}</b> ${evOf('callInSick').slice(-3).map((e) => `<br><span class="muted">${esc(gdate(e.t))}: “${esc(trunc(e.effects?.reason || e.text, 120))}”</span>`).join('')}</p>`;
  // lasting effects and age
  const ls = b.lasting || {};
  const chronic = Object.entries(b.regions || {}).filter(([, r]) => r.chronic);
  $('hLasting').innerHTML = `<ul class="plain">${chronic.map(([k, r]) => `<li><b>${esc(cap(regionLabel(k)))}</b>: chronic ${esc(r.chronic.kind)} (level ${r.chronic.level}), ${esc(r.chronic.cause || '')}</li>`).join('')}${(ls.scars || []).map((s) => `<li>scar on the ${esc(regionLabel(s.region))}: ${esc(s.what || s.from)} (${esc(gdate(s.t))})</li>`).join('')}${(ls.flags || []).map((f) => `<li>${esc(f.id)} after ${esc(f.from)}${f.until ? ` until ${esc(gdate(f.until))}` : ''}</li>`).join('')}${(ls.fears || []).map((f) => `<li>fear of ${esc(f.about)} (strength ${num(f.strength, 2)}) ${causesHtml(f.causes, EV.byId)}</li>`).join('')}${ls.fitnessPenalty ? `<li>fitness penalty ${ls.fitnessPenalty}</li>` : ''}${(b.history?.notes || []).map((n) => `<li class="muted">${esc(n.text)} <span class="mono">(${esc(n.source)})</span></li>`).join('')}</ul>${!chronic.length && !(ls.scars || []).length && !(ls.flags || []).length && !(ls.fears || []).length ? '<p class="empty">Nothing lasting yet.</p>' : ''}`;
  const ae = b.ageEffects || {};
  $('hAge').innerHTML = `<p>Age <b>${num(b.age, 2)}</b> (effective ${num(ae.effectiveAge, 2)}) · smoker: ${b.traits?.smoker ? 'yes' : 'no'} · burnout history: ${b.traits?.burnout ? 'yes' : 'no'}</p><div class="kv">${Object.entries(ae).filter(([k]) => k !== 'effectiveAge').map(([k, v]) => `<span>${esc(k)}</span><b>${num(v, 3)}</b>`).join('')}</div>${src('body.ageEffects · multipliers vs a 40-year-old (1 = no effect)')}`;
  // nutrition
  lineChart('hFood', [{ name: 'kcal', color: css('--gold'), points: tl.map((d) => ({ x: d.day, y: d.kcal })) }], { xFmt: dx, tipX: (x) => fmtDate(dateOfDay(x)), yLabel: 'kcal / day' });
  lineChart('hNutri', [{ name: 'salt g', color: CAT[1], points: tl.map((d) => ({ x: d.day, y: d.salt })) }, { name: 'alcohol g', color: CAT[4], points: tl.map((d) => ({ x: d.day, y: d.alcohol })) }, { name: 'cigarettes', color: CAT[7], points: tl.map((d) => ({ x: d.day, y: d.cigs })) }], { xFmt: dx, tipX: (x) => fmtDate(dateOfDay(x)), yLabel: 'per day' });
}

export function wireBody() {
  $('bodyScrub').oninput = (e) => { B.idx = +e.target.value; renderBody(); };
  $('bodyNow').onclick = () => { B.idx = Infinity; stop(); renderBody(); };
  const stop = () => { clearInterval(B.play); B.play = null; $('bodyPlay').textContent = '▶ Replay'; };
  $('bodyPlay').onclick = () => {
    if (B.play) return stop();
    const n = S.parts.body?.timeline?.length || 0; if (!n) return;
    if (B.idx >= n) B.idx = 0;
    $('bodyPlay').textContent = '❚❚ Pause';
    B.play = setInterval(() => { B.idx++; if (B.idx >= n) { stop(); B.idx = n; } renderBody(); }, 450);
  };
}
export const _test = { nowValues, dayValues, clamp, dayOfDate };
