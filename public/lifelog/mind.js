// lifelog/mind.js: the Mind view (affect, drives, habits, Big Five, expectations, theories, reflection chains) and the
// Memory view (strength & decay, recalls, consolidation, chapters, reconsolidation, grounding gate, search).
// Source: parts.psyche = server/life/psyche observe(); parts.memory = server/life/memory observe(); /api/brain/memory/search.
/* global d3 */
import { $, esc, num, pct, gtime, gdate, fmtDate, dateOfDay, lineChart, barChart, hbar, table, src, tag, showTip, hideTip, causesHtml, chainLink, spark, meter, CAT, css, valColor, frame, trunc } from './util.js';
import { S, EV, searchMemory } from './store.js';
import { renderMindBasics, renderMem } from './classic.js';

const LABELS = ['calm', 'steady', 'content', 'cheerful', 'proud', 'tender', 'nostalgic', 'hopeful', 'bored', 'restless', 'irritated', 'anxious', 'sad', 'flat', 'lonely', 'weary', 'ashamed'];
const dx = (d) => fmtDate(dateOfDay(d)).replace(/ \d{4}$/, '');
const tipDay = (d) => fmtDate(dateOfDay(d));
const TM = { habits: {}, exp: {}, th: {} };

export function renderMind() {
  renderMindBasics();
  const p = S.parts.psyche;
  if (!p) { for (const el of document.querySelectorAll('#mind .needpsyche')) el.innerHTML = `<p class="empty">${S.lifeOk === false ? 'This server has no psyche module yet.' : 'Waiting for the psyche module.'}</p>`; return; }
  const a = p.affect || {}, now = a.now || {};
  $('affNow').innerHTML = `<div class="bigmood" style="border-color:${valColor(now.valence || 0)}"><b>${esc(now.label || '—')}</b><span>valence ${num(now.valence, 2)} · arousal ${num(now.arousal, 2)} · stress ${num(now.stress, 2)} · set point ${num(a.setPoint?.now, 3)}</span></div>
    <p class="muted">Set point = trait ${num(a.setPoint?.trait, 3)} + burnout ${num(a.setPoint?.burnout, 3)}${(a.setPoint?.shifts || []).length ? ` + ${a.setPoint.shifts.length} shifts` : ''}. Target now: valence ${num(a.target?.v, 3)}, arousal ${num(a.target?.a, 3)}.</p>
    ${(now.concerns || a.concerns || []).length ? `<p>Concerns: ${(a.concerns || []).map((c) => tag(c.about || c.label || c.kind || JSON.stringify(c))).join(' ')}</p>` : ''}`;
  // what pulls his mood right now (target parts, diverging around 0)
  const parts = Object.entries(a.target?.parts || {}).map(([k, v]) => ({ k, v })).sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  hbar('affParts', parts, (d) => (d.v >= 0 ? css('--pos') : css('--neg')), (v) => (v > 0 ? '+' : '') + v.toFixed(3), null, { l: 90, empty: 'No pulls.' });
  // daily affect: valence (band = day min..max), set point dashed; arousal and stress in their own chart (one axis each)
  const D = a.daily || [];
  lineChart('affDaily', [
    { name: 'valence (daily mean)', color: css('--blue'), points: D.map((r) => ({ x: r[0], y: r[1], note: r[4] })), band: D.map((r) => ({ x: r[0], y0: r[6], y1: r[7] })) },
    { name: 'set point', color: css('--ink-3'), dash: '5 4', width: 1.5, points: D.map((r) => ({ x: r[0], y: r[3] })) },
  ], { xFmt: dx, tipX: tipDay, yDomain: [-1, 1], yLabel: 'valence −1…+1 (band: the day’s range)', empty: 'No daily mood yet.' });
  lineChart('affAro', [{ name: 'arousal', color: css('--gold'), points: D.map((r) => ({ x: r[0], y: r[2] })) }, { name: 'stress', color: css('--red'), points: D.map((r) => ({ x: r[0], y: r[5] })) }], { xFmt: dx, tipX: tipDay, yDomain: [0, 1] });
  // the mood label of each day as a strip (colour = valence; label on hover)
  const strip = $('moodStrip');
  strip.innerHTML = D.map((r) => `<i style="background:${valColor(r[1] * 2)}" data-tip="${esc(`${tipDay(r[0])}: ${r[4]} (valence ${r[1]}, stress ${r[5]})`)}"></i>`).join('') || '<span class="muted">no days yet</span>';
  strip.querySelectorAll('i').forEach((i) => { i.onmousemove = (e) => showTip(e, esc(i.dataset.tip)); i.onmouseleave = hideTip; });
  const lc = {}; for (const r of D) lc[r[4]] = (lc[r[4]] || 0) + 1;
  hbar('moodLabels', Object.entries(lc).map(([k, v]) => ({ k, v })).sort((x, y) => y.v - x.v), css('--plum'), (v) => `${v} days`, null, { l: 80 });
  // the last 72 game hours
  const H = a.timeline || [];
  lineChart('affHours', [{ name: 'valence', color: css('--blue'), points: H.map((r) => ({ x: r[0], y: r[1], note: LABELS[r[4]] })) }, { name: 'set point', color: css('--ink-3'), dash: '5 4', width: 1.5, points: H.map((r) => ({ x: r[0], y: r[3] })) }, { name: 'stress', color: css('--red'), points: H.map((r) => ({ x: r[0], y: r[5] })) }],
    { xFmt: (t) => gtime(t).split(' · ')[1], tipX: (t) => gtime(t), yDomain: [-1, 1] });
  $('impulses').innerHTML = (a.impulses || []).slice().reverse().map((i) => `<li><span class="mono muted">${esc(gtime(i.t))}</span> ${tag(i.tag || i.type)} <span class="${i.dv >= 0 ? 'pos' : 'neg'}">${i.dv >= 0 ? '+' : ''}${num(i.dv, 3)}</span> ${esc(i.text || '')} ${chainLink(i.id, '↗')}</li>`).join('') || '<li class="muted">nothing has moved his mood lately</li>';
  // drives
  const dr = p.drives?.now || {};
  hbar('drives', Object.entries(dr).map(([k, v]) => ({ k, v })), (d) => (['boredom', 'repetition'].includes(d.k) ? css('--sand') : d.k === 'novelty' ? css('--gold') : css('--teal')), (v) => v.toFixed(2), null, { l: 92, domain: [0, 1] });
  lineChart('repSeries', [{ name: 'repetition', color: css('--sand'), points: (p.drives?.repetitionSeries || []).map((r) => ({ x: r[0], y: r[1] })) }], { xFmt: dx, tipX: tipDay, yDomain: [0, 1], yLabel: 'sameness of his days (0–1)' });
  $('novel').innerHTML = (p.drives?.novel || []).slice().reverse().map((n) => `<li><span class="mono muted">${esc(gdate(n.t))}</span> ${esc(n.tok)}</li>`).join('') || '<li class="muted">nothing new lately</li>';
  // habits
  const hb = p.habits || [];
  table('habitT', [
    { k: 'beh', label: 'Habit (cue → behaviour)', html: (h) => `<b>${esc(h.beh)}</b><br><span class="muted">${esc(h.cue)}</span>` },
    { k: 'A', label: 'Automaticity', sort: true, v: (h) => h.A, html: (h) => `${meter(h.A, 'var(--plum)', [{ v: 0.5, label: 'forming' }, { v: 0.95, label: 'automatic' }])} <span class="mono">${num(h.A, 2)}</span>` },
    { k: 'curve', label: 'Curve', html: (h) => spark((h.curve || []).map((c) => [c[0], c[1]]), { color: css('--plum'), yDomain: [0, 1] }) },
    { k: 'reps', label: 'Reps', num: true, html: (h) => num(h.reps, 0) },
    { k: 'misses', label: 'Missed · broken', num: true, html: (h) => `${h.misses} · ${h.broken}` },
    { k: 'first', label: 'Since', num: true, html: (h) => `<span class="mono">${esc(fmtDate(dateOfDay(h.first)))}</span>${h.seeded ? '<br>' + tag('seeded from the log') : ''}` },
  ], hb, TM.habits, renderMind, { emptyText: 'No habits yet — they form from repetition of the same thing after the same cue.' });
  const top = hb.slice(0, 6);
  lineChart('habitCurves', top.map((h, i) => ({ name: trunc(h.beh + ' ← ' + h.cue.replace(/^after:/, 'after '), 30), color: CAT[i], points: (h.curve || []).map((c) => ({ x: c[0], y: c[1] })) })), { xFmt: dx, tipX: tipDay, yDomain: [0, 1], yLabel: 'automaticity', empty: 'No habit curves yet.' });
  renderIdeas();
  renderBigFive(p);
  // expectations & surprises
  const X = p.expectations || {};
  table('expT', [
    { k: 't', label: 'When', sort: true, html: (x) => `<span class="mono">${esc(gtime(x.t))}</span>` },
    { k: 'text', label: 'He expected', html: (x) => `${esc(x.text)} <span class="muted">(${pct(x.confidence)} sure)</span>` },
    { k: 'actual', label: 'What happened', html: (x) => `${x.status === 'failed' ? tag('wrong', 'neg') : x.status === 'held' || x.status === 'met' ? tag('right', 'pos') : tag(x.status || 'pending')} ${esc(x.actual || '')} ${chainLink(x.eventId, '↗')}` },
    { k: 'surprise', label: 'Surprise', num: true, html: (x) => num(x.surprise, 2) },
  ], [...(X.pending || []), ...(X.resolved || [])], TM.exp, renderMind, { emptyText: 'No expectations recorded yet.' });
  lineChart('surprise', [{ name: 'surprise', color: css('--red'), markers: true, points: (X.resolved || []).map((x) => ({ x: x.outcomeT || x.t, y: x.surprise ?? 0, note: x.text })) }], { xFmt: (t) => gdate(t).replace(/ \d{4}$/, ''), tipX: gtime, yDomain: [0, 1] });
  // theories with their test record
  $('theories').innerHTML = (p.theories || []).map((th) => `<div class="theory"><div><b>${esc(th.statement)}</b> ${tag(th.status, th.status === 'active' ? 'pos' : th.status === 'doubted' || th.status === 'abandoned' ? 'neg' : '')} <span class="mono">confidence ${pct(th.confidence)}</span> ${chainLink(th.eventId, '↗')}</div>
    <div class="tests">${(th.tests || []).map((x) => `<i class="${x[2] ? 'held' : 'fail'}" title="${esc(`${gtime(x[0])}: ${x[2] ? 'held' : 'failed'} (value ${x[3]} vs base ${x[4]})`)}"></i>`).join('')}</div>
    <div class="muted">${th.s ?? 0} supporting · ${th.c ?? 0} against${th.stats ? ` · mean ${num(th.stats.muC, 1)} when ${esc(th.cond)} vs ${num(th.stats.muN, 1)} otherwise (t = ${num(th.stats.t, 1)})` : ''}</div>
    <ul class="hist">${(th.history || []).map((h) => `<li><span class="mono">${esc(gdate(h.t))}</span> ${esc(h.from || 'new')} → <b>${esc(h.to)}</b>: ${esc(h.why)}</li>`).join('')}</ul></div>`).join('') || '<p class="empty">No theories yet — he forms them only from patterns he has actually lived through.</p>';
  renderReflections(p);
  // proposals (beliefs, likes/dislikes): never applied silently
  $('proposals').innerHTML = [...(p.beliefProposals || []).map((b) => `<li>${tag('belief ' + b.op)} “${esc(b.statement)}” · ${pct(b.confidence)} · ${tag(b.status)} ${causesHtml(b.evidence, EV.byId)}</li>`), ...(p.prefs?.proposals || []).map((x) => `<li>${tag(`${x.field} ${x.op}`)} “${esc(x.value)}” · ${esc(x.reason)} · ${tag(x.status)} ${chainLink(x.eventId, '↗')}</li>`)].join('') || '<li class="muted">no proposals</li>';
  $('prefs').innerHTML = (p.prefs?.items || []).map((x) => `<li>${tag(x.field)} <b>${esc(x.value)}</b> · strength ${num(x.strength, 2)} · ${x.n} times · mean feel ${num(x.vSum / Math.max(1, x.n), 3)} ${x.status !== 'active' ? tag(x.status) : ''}</li>`).join('') || '<li class="muted">—</li>';
  const sp = p.speech || {};
  $('speech').innerHTML = `<p>Says “yo” in ${pct((sp.yo?.withYo || 0) / Math.max(1, sp.yo?.said || 0))} of ${sp.yo?.said || 0} lines · register ${esc(sp.style?.register || '')}</p><p>Overused: ${(sp.overused?.phrases || []).map((x) => tag(`“${x.p}” ×${x.n} (${pct(x.share)})`)).join(' ') || '—'}</p><p>Openers: ${(sp.overused?.openers || []).map((x) => tag(`${x.o} ×${x.n}`)).join(' ') || '—'}</p><p class="muted">Banned (cooling off): ${(sp.overused?.banned || []).map(esc).join(' · ') || '—'}</p>`;
}
function renderBigFive(p) {
  const P5 = p.personality || {}, v = P5.v || {}, s0 = P5.seed?.v || {}, sd = P5.sd || 0.15;
  const names = { O: 'Openness', C: 'Conscientiousness', E: 'Extraversion', A: 'Agreeableness', N: 'Neuroticism' };
  const F = frame('big5', { t: 10, r: 60, b: 24, l: 120 }), ks = Object.keys(names);
  const y = d3.scaleBand().domain(ks).range([0, F.h]).padding(0.35), x = d3.scaleLinear().domain([0, 1]).range([0, F.w]);
  F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${F.h})`).call(d3.axisBottom(x).ticks(5));
  for (const k of ks) {
    const g = F.g.append('g').attr('transform', `translate(0,${y(k)})`);
    g.append('rect').attr('x', x(Math.max(0, s0[k] - sd))).attr('width', x(Math.min(1, s0[k] + sd)) - x(Math.max(0, s0[k] - sd))).attr('height', y.bandwidth()).attr('fill', css('--paper-2')).attr('rx', 3);
    g.append('line').attr('x1', x(s0[k])).attr('x2', x(s0[k])).attr('y1', -3).attr('y2', y.bandwidth() + 3).attr('stroke', css('--ink-3')).attr('stroke-dasharray', '3 2');
    g.append('circle').attr('cx', x(v[k])).attr('cy', y.bandwidth() / 2).attr('r', 6).attr('fill', css('--plum')).attr('stroke', css('--card')).attr('stroke-width', 2)
      .on('mousemove', (e) => showTip(e, `<b>${names[k]}</b><br>now ${v[k]} · seed ${s0[k]} · drift ${num(P5.totalSD?.[k], 2)} SD`)).on('mouseleave', hideTip);
    g.append('text').attr('x', -8).attr('y', y.bandwidth() / 2).attr('dy', '.35em').attr('text-anchor', 'end').text(names[k]);
    g.append('text').attr('x', F.w + 8).attr('y', y.bandwidth() / 2).attr('dy', '.35em').text(`${num(v[k], 2)}`);
  }
  $('drift').innerHTML = (P5.drift || []).slice().reverse().map((d) => `<li><span class="mono">${esc(gdate(d.t))}</span> <b>${esc(names[d.trait])}</b> ${d.delta > 0 ? '+' : ''}${num(d.delta, 4)} (${num(d.deltaSD, 2)} SD) — ${esc(d.reason || '')}<div>${causesHtml(d.evidence, EV.byId)}</div></li>`).join('') || '<li class="empty">No drift yet: traits move only with sustained evidence (and never more than the yearly cap).</li>';
  $('seedHits').innerHTML = (P5.seed?.hits || []).map((h) => `<li>${esc(h.rule)} ${h.match ? `(“${esc(h.match)}”)` : ''}: ${Object.entries(h.d || {}).filter(([, x]) => x).map(([k, x]) => `${k}${x > 0 ? '+' : ''}${x}`).join(' ')}</li>`).join('');
}
/** event → reflection → changes (belief / goal / feeling) → later decision → outcome */
function renderReflections(p) {
  const R = p.reflection || {}, decs = new Map((p.expectations?.decisions || []).map((d) => [d.decisionId, d]));
  const node = (label, body, id) => `<div class="rnode">${label ? `<small>${esc(label)}</small>` : ''}${body}${id ? ' ' + chainLink(id, '↗') : ''}</div>`;
  const done = (R.done || []).slice().reverse();
  $('reflChains').innerHTML = done.map((r) => {
    const ev = EV.byId.get(r.eventId), dec = r.decisionId && decs.get(r.decisionId), out = r.outcomeEventId && EV.byId.get(r.outcomeEventId);
    return `<div class="rchain">${node(`event · ${gtime(r.t)}`, esc(ev?.text || r.register?.actual || r.about), r.eventId)}<span class="arr">→</span>
      ${node(`${r.depth} reflection (${r.source}) · salience ${num(r.salience, 2)}`, `“${esc(r.explanation || '')}”${r.lesson ? `<br><b>lesson:</b> ${esc(r.lesson)}` : ''}${r.register?.expected ? `<br><span class="muted">expected: ${esc(r.register.expected)}</span>` : ''}${r.packet?.hidden?.length ? `<br><span class="muted">hidden from him: ${esc(r.packet.hidden.map((h) => h.cond).join(', '))}</span>` : ''}`, r.reflectionId)}<span class="arr">→</span>
      ${node('changes', (r.changes || []).map((c) => tag(`${c.kind}: ${c.label || c.note || c.text || c.statement || c.value || ''}`)).join(' ') || '<span class="muted">none</span>')}${(r.rejected || []).length ? node('rejected by the gate', r.rejected.map((x) => `“${esc(x.statement || x.text || x.kind || JSON.stringify(x))}”${x.why ? ` <span class="muted">— ${esc(x.why)}</span>` : ''}`).join('<br>')) : ''}
      ${dec ? `<span class="arr">→</span>${node(`later decision · ${gtime(dec.t)}`, `chose <b>${esc(dec.chosen?.label)}</b> over ${(dec.options || []).filter((o) => o.id !== dec.chosen?.id).map((o) => esc(o.label)).join(', ') || '—'} · ${esc(dec.reason || '')}`)}` : ''}
      ${out ? `<span class="arr">→</span>${node(`outcome · ${gtime(out.t)}`, esc(out.text), out.id)}` : ''}</div>`;
  }).join('') || '<p class="empty">No reflections yet. Each consequence reflection will appear as a chain: what happened → what he made of it → what changed → the later decision it shaped.</p>';
  const pd = Object.entries(R.perDay || {}).map(([d, v]) => ({ x: +d, y: v.deep + v.brief, tip: `<b>${tipDay(+d)}</b><br>${v.candidates} candidates · ${v.queued} queued · ${v.deep} deep · ${v.brief} brief · max salience ${v.max}` }));
  barChart('reflPerDay', pd, { xFmt: dx, color: css('--sand'), yLabel: 'reflections per day', empty: 'No reflection days yet.' });
}

// ============================================================== Memory
const TMm = { fade: {}, rec: {}, gate: {}, sem: {} };
export function renderMemory() {
  renderMem();
  const m = S.parts.memory;
  if (!m) { for (const el of document.querySelectorAll('#memory .needmem')) el.innerHTML = `<p class="empty">${S.lifeOk === false ? 'This server has no memory module yet.' : 'Waiting for the memory module.'}</p>`; return; }
  const c = m.counts || {};
  $('memStats').innerHTML = [[c.episodes, 'episodes since genesis'], [c.hot, 'in working memory'], [c.archived, 'archived (kept, retrievable)'], [c.semantic, 'facts he knows'], [c.stories, 'story versions kept'], [c.retold, 'memories retold'], [c.deepRecalls, 'deep recalls'], [m.stats?.recalled, 'recalled in total']].map(([v, l]) => `<div class="card stat"><b>${(v ?? 0).toLocaleString()}</b><span>${esc(l)}</span></div>`).join('');
  hbar('memKinds', Object.entries(m.byKind || {}).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v), css('--plum'), (v) => v.toLocaleString(), null, { l: 80 });
  const hist = m.strengthHistogram || [];
  barChart('memHist', hist.map((v, i) => ({ x: `${(i / hist.length).toFixed(1)}–${((i + 1) / hist.length).toFixed(1)}`, y: v })), { color: css('--teal'), yLabel: 'memories in working memory' });
  // decay curves: retention R at the module's sample horizons
  const DC = m.decayCurves || [];
  lineChart('memDecay', DC.slice(0, 6).map((d, i) => ({ name: `${d.id} (S ${num(d.S, 0)} h)`, color: CAT[i], points: (d.R || []).map((r, j) => ({ x: j, y: r })) })), { xFmt: (j) => ['+1 day', '+1 week', '+1 month', '+1 year'][j] ?? `+${j}`, yDomain: [0, 1], yLabel: 'retention', empty: 'No decay curves yet.' });
  table('fadeT', [
    { k: 'strength', label: 'Strength', sort: true, dir: 1, html: (f) => `<span class="nowrap">${meter(f.strength, 'var(--sand)')} <span class="mono">${num(f.strength, 2)}</span></span>` },
    { k: 'date', label: 'From', html: (f) => `<span class="mono">${esc(f.when || f.date)}</span>` },
    { k: 'kind', label: 'Kind', html: (f) => tag(f.kind) + (f.faded ? ' ' + tag('faded') : '') },
    { k: 'text', label: 'Memory (fading)', html: (f) => `${esc(f.text)}${f.people?.length ? `<br><span class="muted">${esc(f.people.join(', '))}</span>` : ''}` },
  ], m.fading || [], TMm.fade, renderMemory, { emptyText: 'Nothing is fading yet.' });
  // involuntary recalls and their cues
  table('recT', [
    { k: 't', label: 'When', sort: true, html: (r) => `<span class="mono">${esc(gtime(r.t))}</span>` },
    { k: 'cues', label: 'Cues', html: (r) => (r.cues || []).map((x) => tag(x)).join(' ') },
    { k: 'gist', label: 'What came back', html: (r) => `${esc(r.gist)} ${r.deep ? tag('deep') : ''}${r.retold ? tag('retold') : ''}` },
    { k: 'retention', label: 'Retention', num: true, html: (r) => num(r.retention, 2) },
  ], m.recalls || [], TMm.rec, renderMemory, { emptyText: 'No involuntary recalls yet — a sound, a place or a face will bring old moments back.' });
  barChart('recDay', Object.entries(m.recallsPerDay || {}).map(([d, n]) => ({ x: +d, y: n })), { xFmt: dx, color: css('--plum'), yLabel: 'recalls per day' });
  // consolidation nights
  const cn = m.consolidation || [];
  lineChart('consol', [{ name: 'strengthened', color: CAT[0], points: cn.map((n) => ({ x: n.night, y: n.strengthened })) }, { name: 'faded', color: CAT[6], points: cn.map((n) => ({ x: n.night, y: n.faded })) }, { name: 'archived', color: CAT[7], points: cn.map((n) => ({ x: n.night, y: n.archived })) }], { xFmt: dx, tipX: tipDay, markers: true, yLabel: 'memories per night', empty: 'No consolidation nights yet.' });
  // chapters (core self, life, year, month, …)
  $('core').innerHTML = m.core ? `<p class="story">${esc(m.core.text)}</p><p class="muted">${(m.core.revisions || []).map((r) => `${esc(gdate(r.t))}: ${esc(r.slot)} → ${esc(r.to)}`).join(' · ')}</p>` : '';
  $('lately').innerHTML = m.lately ? `<p>${esc(m.lately.text)}</p><p class="muted mono">${esc(gtime(m.lately.t))}</p>` : '';
  const ch = m.chapters || [], kinds = [...new Set(ch.map((x) => x.kind))];
  $('chapters').innerHTML = kinds.map((k) => `<details ${k === 'life' || k === 'year' ? 'open' : ''}><summary><b>${esc(k)}</b> chapters (${ch.filter((x) => x.kind === k).length})</summary>${ch.filter((x) => x.kind === k).map((x) => `<div class="chap"><b>${esc(x.title)}</b> ${tag(x.src)}<p>${esc(x.text)}</p></div>`).join('')}</details>`).join('') + `<p class="muted">Chapters written ${m.chapterStats?.written ?? 0} · by the LLM ${m.chapterStats?.llm ?? 0} · extractive fallback ${m.chapterStats?.fallback ?? 0}${(m.pendingChapters || []).length ? ` · pending ${m.pendingChapters.length}` : ''}</p>`;
  // reconsolidation: original vs retold
  $('recon').innerHTML = (m.reconsolidation || []).map((r) => `<div class="diff"><div class="mono muted">${esc(r.id)} · ${esc(r.op)} · ${r.versions} version(s)</div>${diffHtml(r.original, r.retold)}</div>`).join('') || '<p class="empty">No memory has been retold differently yet.</p>';
  // the grounding gate: what he tried to say that wasn't true, and what happened to it
  const g = m.grounding || {};
  // only rejections the gate is sure of count (certain rules, or a model verdict with confidence ≥ 0.7); ambiguous spans are 'unverified' and left as written
  const inv = g.outputsInvented ?? null, bc = g.byConfidence || {};
  $('gateStats').innerHTML = `<b>${(g.checked || 0).toLocaleString()}</b> outputs checked · <b class="neg">${g.rejected || 0}</b> claims rejected (${bc.certain || 0} certain · ${bc.high || 0} high · ${bc.medium || 0} medium confidence) · <b>${g.rewritten || 0}</b> outputs rewritten · ${g.unverified || 0} spans unverified (left as written) · ${inv == null ? '—' : pct(inv / Math.max(1, g.checked || 0), 1)} of outputs had an invented fact${g.llmCalls ? ` · ${g.llmCalls} adjudication calls, ${g.cacheHits || 0} cached verdicts` : ''}${g.v1 ? ` · <span class="muted">gate v1: ${g.v1.rejected} rejections, ${g.v1.retracted} retracted as false positives</span>` : ''}`;
  table('gateT', [
    { k: 't', label: 'When', sort: true, html: (x) => `<span class="mono">${esc(gtime(x.t))}</span>` },
    { k: 'kind', label: 'Kind', html: (x) => `${tag(x.kind)} ${tag(x.purpose || x.field || '')}` },
    { k: 'text', label: 'What he tried to say', html: (x) => `<s class="neg">${esc(x.text)}</s>` },
    { k: 'reason', label: 'Why it was wrong (the record)', html: (x) => esc(x.reason) },
    { k: 'action', label: 'Correction', html: (x) => `${tag(x.action)}${x.to || x.replacement ? ` → “${esc(x.to || x.replacement)}”` : ''}` },
    { k: 'confidence', label: 'Verdict', num: true, sort: true, html: (x) => `${tag(x.by || 'rule')} ${x.confidence != null ? pct(x.confidence) : ''}${x.cached ? ' (cached)' : ''}` },
  ], g.recent || [], TMm.gate, renderMemory, { emptyText: 'Nothing invented yet — every reflection, plan and memory is checked against the record.' });
  $('gateProps').innerHTML = (g.proposals || []).map((p) => { const x = p.proposeNewPerson || p; return `<li><b>${esc(x.name)}</b> · named ${x.count ?? '?'}× since ${esc(gdate(x.firstT))}${x.evidence ? `<br><i class="muted">“${esc(trunc(x.evidence, 160))}”</i>` : ''}</li>`; }).join('') || '<li class="muted">no new people proposed</li>';
  const rep = m.repetition || {};
  $('repGuard').innerHTML = Object.entries(rep).map(([k, v]) => `<div class="kv1"><b>${esc(k)}</b>: ${v.checked} checked · ${v.rejected} rejected as repeats · max similarity ${num(v.maxSim, 2)}${v.last ? `<br><span class="muted">last rejected: “${esc(trunc(v.last.text, 120))}” (${num(v.last.sim, 2)})</span>` : ''}</div>`).join('') || '<p class="muted">—</p>';
  table('semT', [
    { k: 'key', label: 'About', html: (f) => esc((f.about || []).join(', ') || f.key) },
    { k: 'fact', label: 'Fact he knows', html: (f) => esc(f.fact) },
    { k: 'confidence', label: 'Confidence', num: true, sort: true, html: (f) => pct(f.confidence) },
    { k: 'sources', label: 'Sources', num: true, v: (f) => (f.sources || []).length, html: (f) => (f.sources || []).length },
  ], m.semantic || [], TMm.sem, renderMemory);
  $('backfill').innerHTML = m.backfill ? `Backfilled from the whole log: ${m.backfill.lines?.toLocaleString()} lines → ${m.backfill.episodes?.toLocaleString()} episodes over ${m.backfill.days} days, ${m.backfill.stories} story versions.` : '';
}
function diffHtml(a, b) {
  const A = String(a || '').split(/(\s+)/), Bw = String(b || '').split(/(\s+)/);
  const n = A.length, m = Bw.length; if (n * m > 250000) return `<p><b>original:</b> ${esc(a)}</p><p><b>retold:</b> ${esc(b)}</p>`;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === Bw[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, out = '';
  while (i < n && j < m) { if (A[i] === Bw[j]) { out += esc(A[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) { out += `<del>${esc(A[i])}</del>`; i++; } else { out += `<ins>${esc(Bw[j])}</ins>`; j++; } }
  while (i < n) out += `<del>${esc(A[i++])}</del>`; while (j < m) out += `<ins>${esc(Bw[j++])}</ins>`;
  return `<p class="difftext">${out}</p>`;
}
export function wireMemory() {
  let tm;
  const go = async () => {
    const q = $('msQ').value.trim(), out = $('msOut'); if (!q) { out.innerHTML = ''; return; }
    out.innerHTML = '<p class="muted">searching…</p>';
    try {
      const r = await searchMemory(q, 12);
      out.innerHTML = r.length ? r.map((x) => `<div class="hit"><div class="mono muted">${esc(x.when || x.date || gtime(x.t))} · ${tag(x.kind)} ${x.archived ? tag('archived') : ''} ${x.faded ? tag('faded') : ''} · strength ${num(x.strength, 2)}${x.score != null ? ` · score ${num(x.score, 2)}` : ''}</div><div>${esc(x.text)}</div>${x.original ? `<div class="muted">originally: ${esc(x.original)}</div>` : ''}</div>`).join('') : '<p class="empty">Nothing in his memory matches.</p>';
    } catch (e) { out.innerHTML = `<p class="empty">Memory search is not available on this server (${esc(e.message)}).</p>`; }
  };
  $('msQ').addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(go, 350); });
  $('msGo').onclick = go;
}

// ideas (wander) and dreams: newest first, each with its causes (cause chips link to the chain view)
function renderIdeas() {
  const el = $('ideas'); if (!el) return;
  const w = S.parts.wander;
  if (!w || !w.ideas) { el.innerHTML = `<li class="muted">${S.lifeOk === false ? 'This server has no wander module yet.' : 'Waiting for the wander module.'}</li>`; return; }
  const rows = [
    ...(w.ideas || []).map((i) => ({ t: i.t, html: `<span class="mono muted">${esc(gtime(i.t))}</span> ${tag(i.status === 'acted' ? 'acted on' : i.status === 'faded' ? 'let go' : 'idea')} ${esc(i.text)} <span class="mono muted">[${esc(i.option)}]</span> ${chainLink(i.eventId, '↗')}<br><small>${causesHtml(i.causes, EV.byId)}${i.actedEv ? ` → ${chainLink(i.actedEv, 'what he did')}` : ''}</small>` })),
    ...(w.dreams || []).map((d) => ({ t: d.t, html: `<span class="mono muted">${esc(gtime(d.t))}</span> ${tag('dream')} ${esc(d.text || '(a dream)')} ${d.eventId ? chainLink(d.eventId, '↗') : ''}<br><small class="muted">origin “dreamed” — never counted as something that happened · lingers until ${esc(gtime(d.until))}</small>` })),
  ].sort((a, b) => b.t - a.t);
  const c = w.coverage || {};
  el.innerHTML = (rows.map((r) => `<li>${r.html}</li>`).join('') || '<li class="muted">no ideas yet — they come in idle moments (the tram, a bench, an evening at home)</li>')
    + `<li class="muted small">what he knows of the town: ${Object.entries(c).map(([k, v]) => `${esc(k)} ${v.known}/${v.total}`).join(' · ')}${w.actedShare != null ? ` · ideas acted on ${pct(w.actedShare)}` : ''}</li>`;
}
