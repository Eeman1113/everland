// lifelog/house.js: Household (food, chores, rubbish, utilities), Possessions (every item, the scooter dashboard), Money.
// Sources: parts.home = server/life/home observe(); parts.economy = server/life/economy observe(); events.
import { $, esc, num, pct, yen, gtime, gdate, fmtDate, fmtYM, dateOfDay, dayOfDate, lineChart, barChart, stackChart, hbar, table, tag, causesHtml, chainLink, meter, spark, CAT, css, trunc, cap } from './util.js';
import { S, EV, evOf } from './store.js';

const dx = (d) => fmtDate(dateOfDay(d)).replace(/ \d{4}$/, '');
const AREAS = [['fridge', 'Fridge'], ['freezer', 'Freezer'], ['pantry', 'Pantry'], ['shelf', 'Shelf'], ['bathroom', 'Bathroom'], ['cleaning', 'Cleaning']];
const TH = { trips: {}, waste: {}, items: {}, ledger: {}, bills: {}, slips: {} };
const need = (sel, part, what) => { for (const el of document.querySelectorAll(sel)) el.innerHTML = `<p class="empty">${S.lifeOk === false ? `This server has no ${part} module yet.` : `Waiting for the ${part} module.`} ${what || ''}</p>`; };

// ============================================================== Household
export function renderHousehold() {
  const h = S.parts.home; if (!h) return need('#household .needhome', 'home');
  const inv = h.inventory || {}, bel = h.belief || {};
  $('invGrid').innerHTML = AREAS.filter(([k]) => inv[k]?.length).map(([k, label]) => `<div class="card inv"><h3>${label} <span class="mono muted">${inv[k].length}</span></h3>${inv[k].map((i) => {
    const life = Math.max(1, (i.spoilT ?? 0) - (i.boughtT ?? 0)), left = Math.max(0, i.hoursLeft ?? 0), frac = Math.min(1, left / life);
    const b = bel[i.sku], perish = life < 24 * 400;
    return `<div class="item${i.spoiled ? ' spoiled' : ''}"><div class="iname"><b>${esc(i.name)}</b> <span class="mono">${num(i.qty, 0)} ${esc(i.unit)}</span>${i.opened ? ' ' + tag('open') : ''}${i.frozen ? ' ' + tag('frozen') : ''}${i.spoiled ? ' ' + tag('spoiled', 'neg') : ''}${i.believed === false ? ' ' + tag('he doesn’t know', 'warn') : ''}</div>
      ${perish ? `<div class="useby" title="${esc(`true spoil ${gtime(i.spoilT)}; label ${i.label ? i.label.kind + ' ' + i.label.date : 'none'}`)}">${meter(frac, frac < 0.15 ? 'var(--neg)' : frac < 0.4 ? 'var(--gold)' : 'var(--pos)')}<small>${left < 48 ? `${num(left, 0)} h left` : `${num(left / 24, 0)} days left`}${i.label ? ` · label ${esc(i.label.kind === 'useBy' ? 'use by' : 'best before')} ${esc(fmtDate(i.label.date))}` : ''}</small></div>` : ''}
      ${b && Math.abs((b.qty ?? i.qty) - i.qty) > 0.01 ? `<small class="warn">he thinks: ${num(b.qty, 0)} ${esc(i.unit)} (seen ${esc(gdate(b.seenT))})</small>` : ''}</div>`;
  }).join('')}</div>`).join('') || '<p class="empty">The kitchen is empty.</p>';
  $('bvt').innerHTML = (h.beliefVsTruth || []).map((x) => `<li>${esc(x.name || x.sku)}: he believes ${esc(JSON.stringify(x.believed ?? x.belief))}, truth ${esc(JSON.stringify(x.truth ?? x.qty))}</li>`).join('') || '<li class="muted">his picture of the kitchen matches the truth</li>';
  $('lowList').innerHTML = `<p><b>Running low:</b> ${(h.runningLow || []).map((s) => tag(s, 'warn')).join(' ') || '—'}</p><p><b>Forgotten at the back:</b> ${(h.forgotten || []).map((s) => tag(s.name || s.sku || s)).join(' ') || '—'}</p><p><b>Shopping list:</b> ${(h.shoppingList || []).map((s) => tag(s.sku || s)).join(' ') || '—'}</p>${(h.bag || []).length ? `<p><b>In his bag:</b> ${h.bag.map((s) => tag(s.name || s.sku || s)).join(' ')}</p>` : ''}`;
  table('tripT', [
    { k: 't', label: 'When', sort: true, html: (t) => `<span class="mono">${esc(gtime(t.t))}</span>` },
    { k: 'place', label: 'Where', html: (t) => `${esc(t.place)} ${tag(t.kind)}` },
    { k: 'list', label: 'His list → what he bought', html: (t) => `${(t.list || []).map((s) => (t.bought || []).includes(s) ? tag(s, 'pos') : tag(s, 'neg')).join(' ')}${(t.bought || []).filter((s) => !(t.list || []).includes(s)).map((s) => ' ' + tag('+' + s, 'warn')).join('')}${(t.left || []).length ? `<br><span class="muted">left: ${esc(t.left.join(', '))}</span>` : ''}` },
    { k: 'total', label: 'Total', num: true, html: (t) => `${yen(t.total)} ${chainLink(t.ev, '↗')}` },
  ], h.trips || [], TH.trips, renderHousehold, { emptyText: 'No shopping trips yet.' });
  $('tripKey').innerHTML = `${tag('on list, bought', 'pos')} ${tag('on list, not bought', 'neg')} ${tag('+ bought, not on list', 'warn')}`;
  // waste
  const w = h.waste || {};
  $('wasteSum').innerHTML = `<b>${w.total?.count || 0}</b> items thrown away · ${(w.total?.kcal || 0).toLocaleString()} kcal · ${yen(w.total?.yen || 0)}${(h.ateSpoiled || []).length ? ` · <b class="neg">ate something spoiled ${h.ateSpoiled.length}×</b>` : ''}`;
  table('wasteT', [
    { k: 't', label: 'When', sort: true, html: (x) => `<span class="mono">${esc(gtime(x.t))}</span>` },
    { k: 'name', label: 'What', html: (x) => `${esc(x.name)} <span class="muted">${num(x.qty, 0)} ${esc(x.unit)}</span>` },
    { k: 'reason', label: 'Why', html: (x) => `${tag(x.reason)} <span class="muted">noticed by ${esc(x.how)}${x.daysPastSpoil != null ? ` · ${x.daysPastSpoil < 0 ? `${num(-x.daysPastSpoil, 1)} days before it would really spoil` : `${num(x.daysPastSpoil, 1)} days after it spoiled`}` : ''}</span>` },
    { k: 'kcal', label: 'kcal', num: true, html: (x) => x.kcal ?? '—' },
    { k: 'ev', label: '', html: (x) => chainLink(x.ev, '↗') },
  ], w.recent || [], TH.waste, renderHousehold, { emptyText: 'No food wasted yet.' });
  const byReason = {}; for (const x of w.recent || []) byReason[x.reason] = (byReason[x.reason] || 0) + 1;
  hbar('wasteWhy', Object.entries(byReason).map(([k, v]) => ({ k, v })), css('--sand'), (v) => v + '×', null, { l: 90 });
  // cooking
  const ck = h.cooking || {};
  $('cookSum').innerHTML = `Skill <b>${num(ck.skill, 2)}</b> · cooked ${pct(ck.cookRate14)} of meals at home in the last 14 days · his dishes: ${(ck.menu || []).map((m) => tag(m)).join(' ')}`;
  hbar('cookPractice', Object.entries(ck.practice || {}).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v), css('--red'), (v) => v + '×', null, { l: 96 });
  lineChart('cookQ', [{ name: 'dish quality', color: css('--gold'), markers: true, points: (ck.recent || []).map((r) => ({ x: r.t, y: r.q, note: r.recipe })) }], { xFmt: (t) => gdate(t).replace(/ \d{4}$/, ''), tipX: gtime, yDomain: [0, 1] });
  // laundry, chores, rubbish
  const la = h.laundry || {}, chs = h.chores || {}, rb = h.rubbish || {};
  $('laundry').innerHTML = `<p>${tag(la.state || 'idle')} · clothes clean <b>${la.clean}</b> / dirty <b>${la.dirty}</b> · towels clean ${la.towelsClean} / dirty ${la.towelsDirty}${la.rewore ? ` · re-wore ${la.rewore} times` : ''}${la.soaked ? ' · ' + tag('soaked', 'neg') : ''}</p><p class="muted">drying at ${esc(la.hangAt || '')} · last wash ${esc(gtime(la.lastWashT))}</p><ul class="plain">${(la.washes || []).slice().reverse().map((x) => `<li><span class="mono">${esc(gtime(x.t))}</span> ${x.o} clothes, ${x.tw} towels · dried ${esc(x.hangAt)} in ${num(x.dryH, 1)} h${x.soaked ? ' · got soaked' : ''}</li>`).join('')}</ul>`;
  $('chores').innerHTML = `<p>Dishes in the sink <b>${chs.dishes ?? 0}</b> · dirt ${meter(chs.dirt ?? 0, 'var(--sand)')} ${num(chs.dirt, 2)} · last cleaned ${esc(gtime(chs.lastCleanT))} · last dishes ${esc(gtime(chs.lastDishesT))}</p><p class="muted">${(chs.cleans || []).map((c) => `${gdate(c.t)} (dirt was ${num(c.from, 2)})`).join(' · ')}</p>`;
  const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  $('rubbish').innerHTML = `<div class="bins">${Object.entries(rb.bins || {}).map(([k, v]) => `<div><span>${esc(k)}</span>${meter(Math.min(1, v / 3), v >= 2 ? 'var(--neg)' : 'var(--moss)')}<small>${num(v, 1)} bags</small></div>`).join('')}</div>
    <div class="rcal">${(rb.calendar || []).map((d) => `<div class="${d.kinds?.length ? 'on' : ''}"><b>${DOWS[d.dow]}</b><small>${esc(fmtDate(d.date).replace(/ \d{4}$/, ''))}</small>${(d.kinds || []).map((k) => `<span class="tag">${esc(k)}</span>`).join('')}</div>`).join('')}</div>
    <p class="muted">Collection rules: ${Object.entries(rb.plan || {}).map(([k, v]) => `${esc(k)} ${Array.isArray(v) ? v.map((d) => DOWS[d]).join('/') : `${DOWS[v.dow]} (weeks ${v.nth?.join(', ')})`}`).join(' · ')}</p>
    <p>Missed collections: ${Object.entries(rb.missed || {}).map(([k, v]) => tag(`${k} ×${v}`, 'neg')).join(' ') || '<span class="muted">none</span>'} · recently out: ${(rb.recentOut || []).slice(-6).map((r) => `${esc(r.kind)} ${esc(gdate(r.t).replace(/ \d{4}$/, ''))}`).join(', ')}</p>`;
  // utilities
  const u = h.utilities || {};
  $('utilToday').innerHTML = u.today ? `Today: ${num(u.today.kWh, 2)} kWh · gas ${num(u.today.gas, 2)} m³ · water ${num(u.today.water, 2)} m³${u.today.kero ? ` · kerosene ${num(u.today.kero, 2)} L` : ''} · heating ${num(u.today.heatH, 1)} h · cooling ${num(u.today.coolH, 1)} h · home ${num(u.today.homeH, 1)} h` : '';
  const um = u.months || [], eb = new Map((u.estBills || []).map((b) => [b.month, b.yen]));
  $('utilT').innerHTML = `<thead><tr><th>Month</th><th class="num">kWh</th><th class="num">Gas m³</th><th class="num">Water m³</th><th class="num">Kerosene L</th><th class="num">Heating h</th><th class="num">Cooling h</th><th class="num">Est. bill</th></tr></thead><tbody>${um.map((m) => `<tr><td>${esc(fmtYM(m.month))}</td><td class="num">${num(m.kWh, 0)}</td><td class="num">${num(m.gasM3, 1)}</td><td class="num">${num(m.waterM3, 1)}</td><td class="num">${num(m.keroseneL, 1)}</td><td class="num">${num(m.heatH, 0)}</td><td class="num">${num(m.coolH, 0)}</td><td class="num">${yen(eb.get(m.month))}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No months yet.</td></tr>'}</tbody>`;
  const rd = h.reading || {};
  $('reading').innerHTML = `${rd.current ? `<p>Reading <b>${esc(rd.current.title || rd.current.id)}</b></p>` : '<p class="muted">Not reading anything right now.</p>'}<ul class="plain">${(rd.recent || []).slice().reverse().map((r) => `<li><span class="mono">${esc(gtime(r.t))}</span> ${r.pages} pages of ${esc(r.id)} (${esc(r.place)})</li>`).join('')}</ul>`;
  $('homeSpend').innerHTML = Object.entries(h.spend || {}).map(([k, v]) => `<span>${esc(k)}</span><b>${yen(v)}</b>`).join('');
}

// ============================================================== Possessions
export function renderPossessions() {
  const h = S.parts.home; if (!h) return need('#possessions .needhome', 'home');
  const its = h.possessions || [], q = ($('possQ').value || '').toLowerCase();
  $('possGrid').innerHTML = its.filter((p) => !q || JSON.stringify(p).toLowerCase().includes(q)).map((p) => `<div class="card poss"><h3>${esc(p.name)} <span class="mono muted">${esc(p.kind)}</span></h3>
    <div>${meter(p.condition ?? 1, (p.condition ?? 1) < 0.4 ? 'var(--neg)' : 'var(--teal)')} <span class="mono">condition ${pct(p.condition)}</span>${p.broken ? ' ' + tag('broken: ' + (p.broken.what || p.broken), 'neg') : ''}</div>
    <p class="muted">${esc([p.acquired && `got ${p.acquired}`, p.from && `from ${p.from}`, p.price != null ? yen(p.price) : null, p.uses ? `${p.uses} uses` : null, p.artist, p.author && `${p.author}${p.title ? ': ' + p.title : ''}`, p.pages && `${p.page ?? 0}/${p.pages} pages`, p.status, p.outfits && `${p.outfits} outfits`].filter(Boolean).join(' · '))}</p>
    ${p.note ? `<p class="muted">${esc(p.note)}</p>` : ''}${p.loan ? `<p>${tag(`library loan, due ${fmtDate(dateOfDay(p.loan.dueDay))}${p.loan.returned ? ', returned' : ''}`)}</p>` : ''}
    <ul class="hist">${(p.history || []).slice().reverse().map((x) => `<li><span class="mono">${esc(gdate(x.t))}</span> ${esc(x.what)}${x.yen ? ` · ${yen(x.yen)}` : ''}${x.reason ? `<br><span class="muted">${esc(trunc(x.reason, 160))}</span>` : ''} ${chainLink(x.ev, '↗')}</li>`).join('')}</ul></div>`).join('') || '<p class="empty">Nothing matches.</p>';
  const sc = h.scooter;
  if (!sc) { $('scooter').innerHTML = '<p class="empty">He has no scooter.</p>'; return; }
  const g = (label, v, txt, c) => `<div class="gauge"><span>${label}</span>${meter(v, c || (v < 0.3 ? 'var(--neg)' : v < 0.6 ? 'var(--gold)' : 'var(--pos)'))}<b>${txt}</b></div>`;
  $('scooter').innerHTML = `<div class="dash"><div class="odo"><img src="lifelog/img/scooter.png" alt="his scooter" width="150" height="150"><b>${num(sc.odoKm, 1)}</b><span>km</span><small>${esc(sc.odoNote || '')}</small></div>
    <div class="gauges">${g('Fuel', sc.fuelL / sc.tankL, `${num(sc.fuelL, 2)} / ${sc.tankL} L · range ${sc.rangeKm} km`)}${g('Oil', Math.max(0, 1 - (sc.oil?.kmSince || 0) / 3000), `${num(sc.oil?.kmSince, 0)} km / ${num(sc.oil?.daysSince, 0)} days since change${sc.oil?.overdue ? ' · OVERDUE' : ''}`)}${g('Front tyre', sc.tyres?.front, pct(sc.tyres?.front))}${g('Rear tyre', sc.tyres?.rear, pct(sc.tyres?.rear))}${g('Brakes', sc.brakes, pct(sc.brakes))}${g('Battery', sc.battery?.health, `${pct(sc.battery?.health)} · ${num(sc.battery?.ageY, 1)} of ${num(sc.battery?.lifeY, 1)} years${sc.battery?.kickStart ? ' · kick-start only' : ''}`)}</div></div>
    <p>${sc.usable ? tag('usable', 'pos') : tag('not usable', 'neg')} ${sc.broken ? tag('broken: ' + (sc.broken.what || 'yes') + (Number.isFinite(sc.broken.since) ? ' · since day ' + (Math.floor(sc.broken.since / 24) + 1) : '') + (sc.broken.at ? ' · at ' + sc.broken.at : ''), 'neg') : ''} · ${sc.rides} rides · ${num(sc.kmPerL, 1)} km/L · ${num(sc.rainKm, 1)} km in the rain · parked at ${esc(sc.at || '')}</p>
    <p>Crash risk per km: <b>${sc.risk?.perKm}</b> (${esc(sc.risk?.level || '')}) — ${Object.entries(sc.risk?.factors || {}).map(([k, v]) => `${esc(k)} ${esc(String(v))}`).join(' · ')}</p>
    <p>Insurance ${esc(sc.fees?.insurance?.date ? fmtDate(sc.fees.insurance.date) : '')} ${yen(sc.fees?.insurance?.yen)} · light-vehicle tax ${esc(sc.fees?.tax?.date ? fmtDate(sc.fees.tax.date) : '')} ${yen(sc.fees?.tax?.yen)}</p>
    <h4>Services</h4><ul class="plain">${(sc.services || []).map((s) => `<li><span class="mono">${esc(gtime(s.t))}</span> ${esc((s.jobs || []).join(', '))} · ${yen(s.yen)} at ${num(s.odoKm, 1)} km</li>`).join('') || '<li class="muted">none yet</li>'}</ul>
    <h4>Breakdowns &amp; scooter events</h4><ul class="plain">${EV.list.filter((e) => /scooter|refuel/i.test(e.type)).slice(-20).reverse().map((e) => `<li><span class="mono">${esc(gtime(e.t))}</span> ${tag(e.type)} ${esc(e.text || '')} ${chainLink(e.id, '↗')}</li>`).join('') || '<li class="muted">none</li>'}</ul>`;
}

// ============================================================== Money
export function renderMoney() {
  const m = S.parts.economy; if (!m) return need('#money .needeco', 'economy', 'Until then the log-derived money chart is under Numbers.');
  const a = m.accounts || {}, bl = m.belief || {};
  $('acc').innerHTML = [['Total', a.total], ['Cash', a.cash], ['Bank', a.bank], ['IC card', a.ic]].map(([k, v]) => `<div class="card stat"><b>${yen(v)}</b><span>${k}</span></div>`).join('') + `<div class="card stat"><b>${yen(bl.bank)}</b><span>what he thinks is in the bank (${esc(bl.lastSeen?.source || '')}, ${esc(gdate(bl.lastSeen?.t))})${bl.truthGap ? ` · gap ${yen(bl.truthGap)}` : ''}</span></div>`;
  const tl = (m.timeline || []).map((r) => ({ d: dayOfDate(r[0]), date: r[0], cash: r[1], bank: r[2], ic: r[3], total: r[4] }));
  for (const [id, k, c] of [['mCash', 'cash', CAT[3]], ['mBank', 'bank', CAT[0]], ['mIc', 'ic', CAT[2]]]) lineChart(id, [{ name: k, color: c, points: tl.map((r) => ({ x: r.d, y: r[k] })) }], { xFmt: dx, tipX: (d) => fmtDate(dateOfDay(d)), yFmt: (v) => yen(v), margin: { t: 12, r: 12, b: 28, l: 76 } });
  // reconciliation ticks (daily, monthly)
  const rd = m.reconciliation?.days || [];
  $('mRecon').innerHTML = `<div class="ticks2">${rd.map((d) => `<i class="${d.ok && d.mindOk !== false ? 'ok' : 'bad'}" title="${esc(`${d.date}: ${d.ok ? 'books balance' : 'MISMATCH'}${d.mindOk === false ? ' · mind disagrees' : ''} · total ${yen(d.total)}`)}"></i>`).join('')}</div><p class="muted">${rd.filter((d) => d.ok).length}/${rd.length} days reconciled · months: ${(m.reconciliation?.months || []).map((x) => (x.close == null ? `… ${fmtYM(x.ym)} (open ${yen(x.open)}, in progress)` : `${x.ok ? '✓' : '✗'} ${fmtYM(x.ym)} (${yen(x.open)} → ${yen(x.close)})`)).join(' · ')}${(m.reconciliation?.anomalies || []).length ? ` · <b class="neg">${m.reconciliation.anomalies.length} anomalies</b>` : ''}</p>`;
  // the ledger
  const q = ($('ledQ').value || '').toLowerCase();
  const rows = (m.ledger?.rows || []).filter((r) => !q || `${r.what} ${r.cat} ${r.kind} ${r.acct} ${r.method}`.toLowerCase().includes(q));
  table('ledT', [
    { k: 't', label: 'When', sort: true, html: (r) => `<span class="mono">${esc(gtime(r.t))}</span>` },
    { k: 'what', label: 'What', html: (r) => `${esc(r.what)}<br><span class="muted">${esc(r.cat || '')} · ${esc(r.kind)} · ${esc(r.method || '')}</span>` },
    { k: 'acct', label: 'Account', html: (r) => tag(r.acct) },
    { k: 'delta', label: 'Amount', num: true, html: (r) => `<span class="${r.delta < 0 ? 'neg' : 'pos'}">${r.delta > 0 ? '+' : ''}${yen(r.delta)}</span>` },
    { k: 'bal', label: 'Balance', num: true, html: (r) => yen(r.bal) },
    { k: 'ev', label: '', html: (r) => chainLink(r.ev, '↗') },
  ], rows, TH.ledger, renderMoney, { emptyText: 'No ledger rows yet.' });
  $('ledNote').textContent = `${(m.ledger?.rows || []).length} most recent of ${m.ledger?.seq ?? '?'} rows (the full ledger is ${m.ledger?.file || 'economy-ledger.jsonl'} on the server)`;
  // budget by category per month (top 7 categories + other)
  const bud = m.budget || [], tot = {};
  for (const b of bud) for (const [k, v] of Object.entries(b.spend || {})) tot[k] = (tot[k] || 0) + v;
  const keys = Object.entries(tot).sort((x, y) => y[1] - x[1]).map(([k]) => k), top = keys.slice(0, 7), rest = keys.slice(7);
  stackChart('mBudget', bud.map((b) => { const parts = {}; for (const k of top) parts[k] = b.spend?.[k] || 0; if (rest.length) parts.other = rest.reduce((a, k) => a + (b.spend?.[k] || 0), 0); return { x: b.ym, parts }; }), rest.length ? [...top, 'other'] : top, CAT, { xFmt: fmtYM, yFmt: yen });
  $('budIncome').innerHTML = bud.map((b) => `<span>${esc(fmtYM(b.ym))}</span><b>${yen(Object.values(b.income || {}).reduce((x, y) => x + y, 0))}</b><small>${esc(Object.entries(b.income || {}).map(([k, v]) => `${k} ${yen(v)}`).join(', '))}</small>`).join('');
  // bills
  const bills = [...(m.bills?.open || []).map((b) => ({ ...b, open: true })), ...(m.bills?.history || [])];
  table('billT', [
    { k: 'due', label: 'Due', sort: true, html: (b) => `<span class="mono">${esc(fmtDate(b.due))}</span>` },
    { k: 'label', label: 'Bill', html: (b) => `${esc(b.label)} ${tag(b.kind)}` },
    { k: 'amount', label: 'Amount', num: true, html: (b) => yen(b.amount) },
    { k: 'status', label: 'Status', html: (b) => `${tag(b.status, b.status === 'paid' ? 'pos' : b.status === 'overdue' ? 'neg' : 'warn')} ${esc(b.method || '')}${b.paidT ? ` · paid ${esc(gdate(b.paidT))}` : ''}${b.seen === false ? ' · ' + tag('he hasn’t seen it') : ''}` },
  ], bills, TH.bills, renderMoney, { emptyText: 'No bills yet.' });
  $('billSched').innerHTML = (m.bills?.schedule || []).map((s) => `<li><span class="mono">${esc(fmtDate(s.date))}</span> ${esc(s.what)}${s.amount != null ? ' · ' + yen(s.amount) : ''} ${tag(s.method)}</li>`).join('');
  // wages and payslips
  const w = m.wages || {};
  $('wageNow').innerHTML = `Rate <b>${yen(w.rate)}/h</b> · ${(w.history || []).map((x) => `${esc(gdate(x.t))}: ${yen(x.from)} → ${yen(x.to)} (${esc(x.why)}) ${chainLink(x.ev, '↗')}`).join(' · ') || 'no raises yet'}${w.rateGap ? ` · <span class="muted">vs the regional minimum: ${yen(w.rateGap)}/yr gap</span>` : ''}`;
  table('slipT', [
    { k: 'payday', label: 'Payday', sort: true, html: (s) => `<span class="mono">${esc(fmtDate(s.payday))}</span><br><span class="muted">${esc(s.period?.join(' → '))}</span>` },
    { k: 'hours', label: 'Hours', num: true, html: (s) => `${s.hours} h` },
    { k: 'rate', label: 'Rate', num: true, html: (s) => yen(s.rate) },
    { k: 'gross', label: 'Gross', num: true, html: (s) => yen(s.gross) },
    { k: 'ded', label: 'Deductions', num: true, html: (s) => `${yen(Object.values(s.deductions || {}).reduce((a, b) => a + b, 0))}<br><span class="muted">${esc(Object.entries(s.deductions || {}).map(([k, v]) => `${k} ${yen(v)}`).join(', '))}</span>` },
    { k: 'net', label: 'Net', num: true, html: (s) => `<b>${yen(s.net)}</b> ${chainLink(s.ev, '↗')}` },
  ], w.payslips || [], TH.slips, renderMoney, { emptyText: 'No payslips yet (paid on the 25th).' });
  // prices: the index and every place's price history
  const pub = m.prices?.published || [];
  const ix = (k) => pub.map((r) => ({ x: dayOfDate(r[0] + '-01'), y: r[1][k] }));
  lineChart('mCpi', ['general', 'food', 'energy', 'ingredients'].map((k, i) => ({ name: k, color: CAT[i], points: ix(k) })), { xFmt: (d) => fmtYM(dateOfDay(d).slice(0, 7)), tipX: (d) => fmtYM(dateOfDay(d).slice(0, 7)), yFmt: (v) => v.toFixed(3), empty: 'No price index published yet (monthly).' });
  $('menuT').innerHTML = `<thead><tr><th>Place</th><th class="num">Base</th><th class="num">Now</th><th>History</th></tr></thead><tbody>${Object.entries(m.prices?.menus || {}).map(([k, x]) => `<tr><td>${esc(x.name)} <span class="mono muted">${esc(k)}</span></td><td class="num">${yen(x.base)}</td><td class="num">${yen(x.price)}${x.pending ? `<br><span class="muted">pending ${yen(x.pending.to || x.pending)}</span>` : ''}</td><td>${(x.history || []).map((hh) => `${esc(gdate(hh[0]))}: ${yen(hh[1])} → ${yen(hh[2])} ${chainLink(hh[3], '↗')}`).join('<br>') || '<span class="muted">unchanged</span>'}</td></tr>`).join('')}</tbody>`;
  // Ramen Hoshi customers
  const sd = m.shop?.days || [];
  barChart('shopCust', sd.map((d) => ({ x: d.day, y: d.customers, color: d.open ? css('--blue') : css('--mid'), tip: `<b>${esc(fmtDate(d.date))}</b><br>${d.open ? `${d.customers} customers · revenue ${yen(d.revenue)} · costs ${yen(d.costs)} · profit ${yen(d.profit)}` : 'closed'}` })), { xFmt: dx, yLabel: 'customers per day (grey: closed)', empty: 'No shop days yet.' });
  barChart('shopProfit', sd.map((d) => ({ x: d.day, y: d.profit, color: d.profit < 0 ? css('--neg') : css('--pos'), tip: `<b>${esc(fmtDate(d.date))}</b><br>profit ${yen(d.profit)}` })), { xFmt: dx, yFmt: (v) => '¥' + Math.round(v / 1000) + 'k', yLabel: 'profit per day' });
  const hr = m.shop?.hourly || [];
  $('shopHourly').innerHTML = hr.length ? spark(hr.map((r) => [r[0], r[1]]), { w: 600, h: 60, color: css('--blue') }) + `<span class="mono muted"> customers per open hour, last ${hr.length} h (${hr.filter((r) => /rain/.test(r[2])).length} rainy)</span>` : '';
  $('shopMonths').innerHTML = `<thead><tr><th>Month</th><th class="num">Customers</th><th class="num">Revenue</th><th class="num">Costs</th><th class="num">Open days</th></tr></thead><tbody>${Object.entries(m.shop?.months || {}).map(([k, x]) => `<tr><td>${esc(fmtYM(k))}</td><td class="num">${x.customers.toLocaleString()}</td><td class="num">${yen(x.revenue)}</td><td class="num">${yen(x.costs)}</td><td class="num">${x.openDays}</td></tr>`).join('')}</tbody>`;
  $('offers').innerHTML = (m.shop?.offers || []).map((o) => `<li>${esc(fmtDate(o.date))} ${o.start}–${o.end} h (${esc(o.why)}) · ${tag(o.answer || 'unanswered')} ${chainLink(o.ev, '↗')}</li>`).join('') || '<li class="muted">no extra-shift offers</li>';
  // the rest: rent, taxes, insurance, pension, scooter
  const nhiY = Object.entries(m.nhi || {});
  $('mMisc').innerHTML = `<p><b>Rent</b> ${yen(m.rent?.monthly)}/month (nightly ${yen(m.rent?.nightlyBefore)} until ${esc(m.rent?.cutoverYm || '')}) · paid through ${esc(m.rent?.paidThrough || '—')} · lease ${esc(m.lease?.start || '')} → next renewal ${esc(m.lease?.next || '')}</p>
    <p><b>National Health Insurance</b> ${nhiY.map(([y, x]) => `FY${y}: ${yen(x.charged)} of ${yen(x.annual)} (${x.months} mo)`).join(' · ')}</p>
    <p><b>Resident tax</b> ${m.residentTax?.fy ? `FY${m.residentTax.fy}: ${yen(m.residentTax.annual)} (income ${yen(m.residentTax.parts?.income)}, taxable ${yen(m.residentTax.parts?.taxable)})` : '<span class="muted">not assessed yet (first assessment in June)</span>'}</p>
    <p><b>Social insurance</b> ${m.socialInsurance?.enrolled ? 'enrolled' : 'not enrolled'} · <b>Pension</b> ${m.pension?.claimedT ? 'claimed ' + gdate(m.pension.claimedT) : 'not claimed yet'}${m.pension?.letterT ? ' · letter ' + gdate(m.pension.letterT) : ''}</p>
    <p><b>Scooter</b> ${m.scooter?.owned ? `owned since ${gdate(m.scooter.since)} · insured until ${esc(m.scooter.insuredUntil)}` : 'none'}</p>
    <h4>Things he has learned about his money</h4><ul class="plain">${(m.known || []).slice().reverse().map((k) => `<li><span class="mono">${esc(gdate(k.t))}</span> ${esc(k.text)} ${chainLink(k.ev, '↗')}</li>`).join('')}</ul>
    ${(m.mailbox || []).length ? `<p><b>Unopened mail:</b> ${m.mailbox.map((x) => esc(x.text || x.what || JSON.stringify(x))).join(' · ')}</p>` : ''}`;
}
export function wireHouse() { $('possQ').oninput = renderPossessions; $('ledQ').oninput = renderMoney; }
export const _x = { cap, causesHtml, evOf };
