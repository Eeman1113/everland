// lifelog/people.js: the People view — registry, ties over time, their own lives, what they remember of him,
// the commitments ledger, who reaches out to whom, calls & messages, news, and the evolving social network.
// Source: parts.social = server/life/social observe(); the mind's rels and archive for the original table.
/* global d3 */
import { $, esc, num, pct, gtime, gdate, fmtDate, dateOfDay, lineChart, hbar, table, tag, showTip, hideTip, causesHtml, chainLink, feelColor, css, CAT, trunc } from './util.js';
import { S, EV } from './store.js';
import { renderPeopleTable } from './classic.js';

const TP = { reg: {}, com: {} };
const P = { sel: null, netIdx: null };
const dx = (d) => fmtDate(dateOfDay(d)).replace(/ \d{4}$/, '');
const shortName = (n) => { const w = String(n || '').split(' '); return /\.$/.test(w[0]) && w[1] ? w[0] + ' ' + w[1] : w[0]; };
export const personName = (id) => { if (id === 'takeshi' || id === 'me') return 'Takeshi'; const p = S.parts.social?.people?.find((x) => x.id === id); return p?.name || id; };

export function renderPeople() {
  renderPeopleTable();
  const so = S.parts.social;
  if (!so) { for (const el of document.querySelectorAll('#people .needsocial')) el.innerHTML = `<p class="empty">${S.lifeOk === false ? 'This server has no social module yet.' : 'Waiting for the social module.'}</p>`; return; }
  const ties = so.ties || {}, inner = so.inner || {};
  const rows = (so.people || []).map((p) => ({ ...p, tie: ties[p.id], inner: inner[p.id] }));
  const q = ($('regQ').value || '').toLowerCase(), ring = $('regRing').value;
  const vis = rows.filter((r) => (!ring || r.ring === ring) && (!q || `${r.name} ${r.occupation} ${r.kind} ${r.tie?.label || ''}`.toLowerCase().includes(q)));
  $('regCount').textContent = `${rows.length} people · ${rows.filter((r) => r.ring === 'inner').length} inner · ${rows.filter((r) => r.ring === 'middle').length} middle · ${rows.filter((r) => r.tie).length} with a tie`;
  table('regT', [
    { k: 'name', label: 'Person', html: (r) => `<a href="#people" class="plink" data-p="${esc(r.id)}"><b>${esc(r.name)}</b></a> ${tag(r.kind)} ${tag(r.ring)}${r.away ? ' ' + tag('away') : ''}<br><span class="muted">${esc([r.occupation, r.age && `${r.age}`, r.home].filter(Boolean).join(' · '))}</span>` },
    { k: 'closeness', label: 'Closeness (0–30)', sort: true, v: (r) => r.tie?.closeness ?? -1, html: (r) => (r.tie ? `<span class="meter"><i style="width:${(r.tie.closeness / 30) * 100}%;background:var(--plum)"></i></span> <span class="mono">${num(r.tie.closeness, 1)}</span><br><span class="muted">${esc(r.tie.label)}</span>` : '<span class="muted">—</span>') },
    { k: 'feel', label: 'Their feeling', v: (r) => r.tie?.theirFeeling ?? -99, html: (r) => (r.tie ? `<span class="mono" style="color:${feelColor(r.tie.theirFeeling)}">${r.tie.theirFeeling > 0 ? '+' : ''}${num(r.tie.theirFeeling, 1)}</span> · trust ${num(r.tie.trust, 2)}` : '—') },
    { k: 'trend', label: 'Over time', html: (r) => (r.tie?.timeline?.length > 1 ? sparkTie(r.tie.timeline) : '') },
    { k: 'last', label: 'Last contact', v: (r) => r.tie?.lastContact ?? 0, html: (r) => `<span class="mono">${esc(gdate(r.tie?.lastContact))}</span>` },
    { k: 'life', label: 'Their life now', html: (r) => (r.inner ? `${esc(r.inner.mood?.word || '')}${r.inner.health?.status !== 'well' ? ' · ' + tag(r.inner.health?.illness || r.inner.health?.status, 'neg') : ''}${(r.inner.threads || []).map((t) => `<br>${esc(t.title)}: <b>${esc(t.stage)}</b>`).join('')}` : `<span class="muted">${esc(r.personality?.label || '')}</span>`) },
  ], vis, TP.reg, renderPeople, { cap: 200 });
  if (!P.sel) P.sel = Object.keys(inner)[0] || null;
  renderPerson(so);
  renderCommitments(so);
  renderContact(so);
  renderNetwork(so);
}
function sparkTie(tl) {
  const w = 110, h = 26, xs = tl.map((s) => s[0]), x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  const X = (d) => (x1 === x0 ? w / 2 : ((d - x0) / (x1 - x0)) * (w - 4) + 2), Y = (v) => h - 2 - (v / 30) * (h - 4);
  return `<svg class="spark" width="${w}" height="${h}"><path d="${tl.map((s, i) => `${i ? 'L' : 'M'}${X(s[0]).toFixed(1)},${Y(s[1]).toFixed(1)}`).join('')}" fill="none" stroke="${css('--plum')}" stroke-width="1.6"/></svg>`;
}
function renderPerson(so) {
  const id = P.sel, el = $('personDetail');
  if (!id) { el.innerHTML = '<p class="muted">Choose a person.</p>'; return; }
  const p = (so.people || []).find((x) => x.id === id) || { id, name: personName(id) }, tie = so.ties?.[id], inn = so.inner?.[id];
  const coms = [...(so.commitments?.open || []), ...(so.commitments?.recent || [])].filter((c) => (c.who || []).includes(id));
  const msgs = (so.phone?.messages || []).filter((m) => m.from === id || m.to === id), calls = (so.phone?.calls || []).filter((c) => c.from === id || c.to === id);
  el.innerHTML = `<h3>${esc(p.name)} <span class="muted mono">${esc(id)}</span></h3>
    <p>${[p.kind, p.ring, p.occupation, p.workplace, p.age && `age ${p.age}`, p.personality?.label].filter(Boolean).map((x) => tag(x)).join(' ')}</p>
    ${p.created?.cause ? `<p class="muted">In the registry because: ${esc(p.created.cause)}</p>` : ''}
    ${tie ? `<p><b>${esc(tie.label)}</b> · closeness ${num(tie.closeness, 1)}/30 · their feeling ${num(tie.theirFeeling, 1)} · trust ${num(tie.trust, 2)} · hours together: ${Object.entries(tie.hours || {}).map(([k, v]) => `${esc(k)} ${num(v, 1)} h`).join(', ') || '—'}</p><svg class="chart short" id="tieChart"></svg>` : '<p class="muted">No tie with him.</p>'}
    ${inn ? `<div class="grid g2"><div><h4>Their own life</h4>${(inn.threads || []).map((t) => `<div class="thread"><b>${esc(t.title)}</b> — ${tag(t.stage)} ${chainLink(t.ev, '↗')}<ul class="hist">${(t.history || []).map((h) => `<li><span class="mono">${esc(gdate(h.t))}</span> ${esc(h.stage)}${h.seeded ? ' (seeded)' : ''}</li>`).join('')}</ul><span class="muted">he has been told: ${esc(t.told || 'nothing')} · privacy ${t.privacy}</span></div>`).join('') || '<p class="muted">no threads</p>'}
      <p>Mood ${esc(inn.mood?.word || '')} (${num(inn.mood?.v, 2)}) · money worry ${num(inn.money?.worry, 2)} · health ${esc(inn.health?.status || '')}${inn.health?.illness ? ` (${esc(inn.health.illness)} until ${esc(gdate(inn.health.until))})` : ''}</p>
      ${inn.schedule ? `<p class="muted">${esc(inn.schedule.note || '')}: shift ${inn.schedule.shift?.join('–')} h, off ${esc((inn.schedule.daysOff || []).map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', '))}</p>` : ''}
      <h4>Their diary</h4><ul class="plain">${(inn.diary || []).slice().reverse().map((d) => `<li><span class="mono">${esc(fmtDate(dateOfDay(d.day)))}</span> ${esc(d.text)} ${tag(d.src)}</li>`).join('')}</ul></div>
      <div><h4>What they remember of him</h4>${inn.memory?.summary ? `<p class="story">${esc(inn.memory.summary)}</p>` : ''}<ul class="plain">${(inn.memory?.episodes || []).slice().reverse().map((e) => `<li><span class="mono">${esc(gdate(e.t))}</span> ${tag(e.kind)} <span style="color:${feelColor(e.feel * 5)}">●</span> ${esc(e.what)}</li>`).join('')}</ul>${inn.memory?.lastHeSaid ? `<p class="muted">he last said: “${esc(inn.memory.lastHeSaid)}”<br>they last said: “${esc(inn.memory.lastISaid)}”</p>` : ''}</div></div>` : ''}
    <h4>Promises with ${esc(shortName(p.name))} (${coms.length})</h4><ul class="plain">${coms.map((c) => `<li>${statusTag(c.status)} ${esc(c.label)} · ${esc(c.when?.phrase || '')} at ${esc(c.where?.name || '')} — <span class="muted">${esc(c.reason || '')}</span></li>`).join('') || '<li class="muted">none</li>'}</ul>
    ${msgs.length || calls.length ? `<h4>Calls &amp; messages</h4><ul class="plain">${[...calls.map((c) => ({ t: c.t, h: `📞 ${esc(personName(c.from))} → ${esc(personName(c.to))} · ${esc(c.intent || '')} · ${esc(c.status || '')}` })), ...msgs.map((m) => ({ t: m.t, h: `💬 ${esc(personName(m.from))}: “${esc(m.text)}” ${m.read ? '' : tag('unread')}` }))].sort((a, b) => b.t - a.t).map((x) => `<li><span class="mono">${esc(gtime(x.t))}</span> ${x.h}</li>`).join('')}</ul>` : ''}`;
  if (tie?.timeline?.length) lineChart('tieChart', [{ name: 'closeness (0–30)', color: css('--plum'), points: tie.timeline.map((s) => ({ x: s[0], y: s[1] })), markers: true }, { name: 'their feeling (−5…+5)', color: css('--pos'), points: tie.timeline.map((s) => ({ x: s[0], y: s[2] })), markers: true }], { xFmt: dx, tipX: (d) => fmtDate(dateOfDay(d)), yDomain: [-5, 30] });
}
const statusTag = (s) => tag(s, s === 'kept' ? 'pos' : s === 'missed' ? 'neg' : s === 'cancelled' ? 'warn' : '');
function renderCommitments(so) {
  const cm = so.commitments || {}, st = cm.stats || {};
  $('comStats').innerHTML = `<b>${st.made || 0}</b> made · <b class="pos">${st.kept || 0}</b> kept · <b class="neg">${st.missed || 0}</b> missed · <b>${st.cancelled || 0}</b> cancelled · follow-through <b>${pct(cm.followThrough)}</b> (target &gt; 60%) · ${cm.open?.length || 0} open${cm.seededPast ? ` · ${cm.seededPast} seeded from the old log` : ''}`;
  hbar('comReasons', Object.entries(st.byReason || {}).map(([k, v]) => ({ k, v, color: k.startsWith('kept') ? css('--pos') : k.startsWith('missed') ? css('--neg') : css('--gold') })).sort((a, b) => b.v - a.v), css('--ink-3'), (v) => v + '×', null, { l: 180, cut: 30 });
  table('comT', [
    { k: 'madeAt', label: 'Made', sort: true, html: (c) => `<span class="mono">${esc(gtime(c.madeAt))}</span><br>${tag('by ' + personName(c.by))}` },
    { k: 'label', label: 'Promise', html: (c) => `<b>${esc(c.label)}</b> with ${esc((c.who || []).filter((w) => w !== 'takeshi').map(personName).join(', '))}<br><span class="muted">${esc(c.when?.phrase || '')}${c.when?.vague ? ' (vague)' : ''} · ${esc(c.where?.name || '')}</span>${c.quote ? `<br><i class="muted">“${esc(trunc(c.quote, 140))}”</i>` : ''}` },
    { k: 'status', label: 'Outcome', html: (c) => `${statusTag(c.status || 'open')}${c.confirmations ? ` <span class="muted">confirmed ×${c.confirmations}</span>` : ''}` },
    { k: 'reason', label: 'Reason (recorded)', html: (c) => `${esc(c.reason || '')}${c.npc ? Object.entries(c.npc).map(([k, v]) => `<br><span class="muted">${esc(personName(k))}: ${esc(v.decision)} — ${esc(v.reason || '')}</span>`).join('') : ''}${c.he ? `<br><span class="muted">he: ${c.he.present ? 'there' : 'not there'}${c.he.at != null ? ' (' + esc(typeof c.he.at === 'number' ? gtime(c.he.at) : c.he.at) + ')' : ''}</span>` : ''}` },
  ], [...(cm.open || []), ...(cm.recent || [])], TP.com, renderPeople, { emptyText: 'No promises yet.' });
}
function renderContact(so) {
  const c = so.contact || {};
  $('contactStats').innerHTML = `Of ${c.chats || 0} conversations, <b>${c.npcInitiated || 0}</b> were started by them and <b>${c.hisInitiated || 0}</b> by him (${pct(c.npcShare)} theirs) · calls in ${c.callsIn || 0} / out ${c.callsOut || 0} · messages in ${c.msgsIn || 0} / out ${c.msgsOut || 0}`;
  hbar('contactIntent', Object.entries(c.byIntent || {}).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v), css('--plum'), (v) => v + '×', null, { l: 90 });
  const ph = so.phone || {};
  $('phone').innerHTML = `${ph.ringing ? `<p class="neg"><b>Ringing now:</b> ${esc(personName(ph.ringing.from))}</p>` : ''}${Object.entries(ph.per || {}).map(([id, x]) => `<p><b>${esc(personName(id))}</b>: urge to call ${num(x.urge, 2)} · unreturned ${x.unreturned} · last in ${esc(gtime(x.lastIn))} · last out ${esc(gtime(x.lastOut))}${x.missed?.length ? ` · missed ${x.missed.length}` : ''}</p>`).join('')}
    <ul class="plain">${(ph.messages || []).slice().reverse().map((m) => `<li><span class="mono">${esc(gtime(m.t))}</span> 💬 <b>${esc(personName(m.from))}</b>: “${esc(m.text)}” <span class="muted">(${esc(m.intent || '')})</span> ${m.read ? '' : tag('unread')} ${chainLink(m.ev, '↗')}</li>`).join('') || '<li class="muted">no messages</li>'}</ul>`;
  const calls = EV.list.filter((e) => e.type === 'call');
  $('callLog').innerHTML = calls.slice(-30).reverse().map((e) => `<li><span class="mono">${esc(gtime(e.t))}</span> 📞 ${esc(e.text || '')} ${tag(e.effects?.status || '')} ${chainLink(e.id, '↗')}</li>`).join('') || '<li class="muted">no calls in the event store yet</li>';
  const kn = Object.entries(so.news?.knows || {}), told = so.news?.told || {};
  $('news').innerHTML = kn.slice().reverse().map(([id, n]) => `<li><span class="mono">${esc(gdate(n.t))}</span> ${tag(n.type)} ${esc(n.fact)} ${told[id] ? `<span class="pos">he heard it from ${esc(personName(told[id].by))}</span>` : '<span class="muted">he has not heard</span>'}<br><span class="muted">${Object.entries(n.who || {}).map(([w, how]) => `${esc(personName(w))} (${esc(String(how).replace(/p:[\w. ]+|n\d+/g, (x) => personName(x)))})`).join(' · ')}</span> ${chainLink(id, '↗')}</li>`).join('') || '<li class="muted">no news has travelled yet</li>';
}

// ---------------------------------------------------------------- the social network over time (d3 force, time slider)
const N = { sim: null, svg: null };
function renderNetwork(so) {
  const snaps = so.network || [], sl = $('netSlider');
  if (!snaps.length) { $('netBox').innerHTML = '<p class="empty">No network snapshots yet.</p>'; return; }
  sl.max = snaps.length - 1; if (P.netIdx == null || P.netIdx > snaps.length - 1) P.netIdx = snaps.length - 1; sl.value = P.netIdx;
  const snap = snaps[P.netIdx];
  $('netLabel').textContent = `${fmtDate(dateOfDay(snap.day))} (game day ${snap.day}) · ${snap.edges.length} ties to him`;
  const nodes = new Map([['takeshi', { id: 'takeshi', name: 'Takeshi', me: true }]]), links = [];
  for (const [a, b, c] of snap.edges) { for (const x of [a, b]) if (!nodes.has(x)) nodes.set(x, { id: x, name: personName(x) }); links.push({ source: a, target: b, c, me: true }); }
  for (const [k, v] of Object.entries(so.nn || {})) { const [a, b] = k.split('|'); if (nodes.has(a) && nodes.has(b)) links.push({ source: a, target: b, c: v.c, why: v.why }); }
  const box = $('netSvg'), W = box.clientWidth || 600, H = box.clientHeight || 420;
  const svg = d3.select(box); svg.attr('viewBox', `0 0 ${W} ${H}`);
  if (!N.g) { N.g = svg.append('g'); N.lg = N.g.append('g'); N.ng = N.g.append('g'); svg.call(d3.zoom().scaleExtent([0.3, 3]).on('zoom', (e) => N.g.attr('transform', e.transform))); }
  const old = N.nodes || new Map(); const arr = [...nodes.values()].map((n) => Object.assign(n, old.get(n.id) ? { x: old.get(n.id).x, y: old.get(n.id).y } : {}));
  N.nodes = new Map(arr.map((n) => [n.id, n]));
  const ls = N.lg.selectAll('line').data(links, (l) => `${l.source.id || l.source}|${l.target.id || l.target}`).join('line').attr('stroke', (l) => (l.me ? css('--plum') : css('--ink-3'))).attr('stroke-opacity', (l) => (l.me ? 0.7 : 0.35)).attr('stroke-width', (l) => 0.6 + (l.c / 30) * 4).attr('stroke-dasharray', (l) => (l.me ? null : '3 3'))
    .on('mousemove', (e, l) => showTip(e, `${esc(personName(l.source.id || l.source))} — ${esc(personName(l.target.id || l.target))}<br>closeness ${num(l.c, 1)}${l.why ? '<br>' + esc(l.why) : ''}`)).on('mouseleave', hideTip);
  const ns = N.ng.selectAll('g').data(arr, (n) => n.id).join((en) => { const g = en.append('g').style('cursor', 'pointer'); g.append('circle'); g.append('text'); return g; });
  ns.select('circle').attr('r', (n) => (n.me ? 12 : 6 + Math.min(8, (snap.edges.find((e) => e[1] === n.id || e[0] === n.id)?.[2] || 0) / 3))).attr('fill', (n) => (n.me ? '#ffcf4a' : feelColor(so.ties?.[n.id]?.theirFeeling ?? 0))).attr('stroke', css('--card')).attr('stroke-width', 1.5);
  ns.select('text').text((n) => shortName(n.name)).attr('x', 10).attr('y', 4).attr('class', 'netlab');
  ns.on('click', (e, n) => { if (!n.me) { P.sel = n.id; renderPerson(so); $('personDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } });
  ns.call(d3.drag().on('start', (e, n) => { if (!e.active) N.sim.alphaTarget(0.2).restart(); n.fx = n.x; n.fy = n.y; }).on('drag', (e, n) => { n.fx = e.x; n.fy = e.y; }).on('end', (e, n) => { if (!e.active) N.sim.alphaTarget(0); n.fx = null; n.fy = null; }));
  N.sim?.stop();
  N.sim = d3.forceSimulation(arr).force('link', d3.forceLink(links).id((n) => n.id).distance((l) => 140 - l.c * 3).strength(0.4)).force('charge', d3.forceManyBody().strength(-160)).force('center', d3.forceCenter(W / 2, H / 2)).force('collide', d3.forceCollide(16))
    .on('tick', () => { ls.attr('x1', (l) => l.source.x).attr('y1', (l) => l.source.y).attr('x2', (l) => l.target.x).attr('y2', (l) => l.target.y); ns.attr('transform', (n) => `translate(${n.x},${n.y})`); });
  N.sim.alpha(old.size ? 0.4 : 1);
}
export function wirePeople() {
  $('regQ').oninput = () => renderPeople(); $('regRing').onchange = () => renderPeople();
  $('netSlider').oninput = (e) => { P.netIdx = +e.target.value; if (S.parts.social) renderNetwork(S.parts.social); };
  document.addEventListener('click', (e) => { const a = e.target.closest('.plink'); if (a) { e.preventDefault(); P.sel = a.dataset.p; if (S.parts.social) renderPerson(S.parts.social); $('personDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } });
}
export const _cat = CAT;
