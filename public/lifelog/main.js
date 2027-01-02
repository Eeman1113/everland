// lifelog/main.js: boot, the tab router, live polling (presence 2 s, log 3 s, events 3 s, life 10 s, mind 15 s).
import { $ } from './util.js';
import { S, L, API, EV, getJSON, fetchLog, fetchLife, fetchEvents, getArchive, assignGameTimes, ALL_PARTS } from './store.js';
import * as C from './classic.js';
import { renderBody, renderHealth, wireBody } from './body.js';
import { renderMind, renderMemory, wireMemory } from './mind.js';
import { renderPeople, wirePeople } from './people.js';
import { renderHousehold, renderPossessions, renderMoney, wireHouse } from './house.js';
import { renderWorld, renderChain, renderHumanness, openChain, wireWorld } from './world.js';

// the view each tab shows, and the life parts it reads
const VIEWS = {
  now: { render: () => { C.renderNow(); C.renderNowCause(); if (S.agg) C.renderStats(S.agg); }, parts: ['body', 'psyche', 'economy'] },
  brain: { render: () => C.buildGraph(), parts: [] },
  numbers: { render: () => C.renderNumbers(), parts: [] },
  body: { render: renderBody, parts: ['body', 'psyche'], life: true },
  health: { render: renderHealth, parts: ['body'], life: true },
  mind: { render: renderMind, parts: ['psyche', 'wander'] },
  memory: { render: renderMemory, parts: ['memory'] },
  people: { render: renderPeople, parts: ['social'] },
  household: { render: renderHousehold, parts: ['home'], life: true },
  possessions: { render: renderPossessions, parts: ['home'], life: true },
  money: { render: renderMoney, parts: ['economy'], life: true },
  world: { render: renderWorld, parts: ['world'], life: true },
  chains: { render: renderChain, parts: [] },
  humanness: { render: renderHumanness, parts: ['social', 'memory', 'psyche', 'wander'] },
  log: { render: () => { C.buildChips(); C.filterLog(); }, parts: [] },
};
let active = 'now';
function route() {
  let h = (location.hash || '#now').slice(1);
  if (!VIEWS[h] || (VIEWS[h].life && S.lifeOk === false) || (h === 'chains' && EV.ok === false)) h = 'now';
  active = h;
  for (const s of document.querySelectorAll('section.view')) s.hidden = s.id !== h;
  for (const a of document.querySelectorAll('#tabs a')) a.classList.toggle('on', a.getAttribute('href') === '#' + h);
  document.querySelector(`#tabs a[href="#${h}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  draw(h);
}
function draw(h = active) { try { VIEWS[h].render(); } catch (e) { console.error(`[lifelog] ${h}:`, e); } }
addEventListener('hashchange', () => { route(); scrollTo({ top: 0 }); });

function applyCapabilities() {
  const noLife = S.lifeOk === false, noEv = EV.ok === false;
  for (const a of document.querySelectorAll('#tabs a[data-life]')) a.hidden = noLife;
  for (const a of document.querySelectorAll('#tabs a[data-ev]')) a.hidden = noEv;
  $('oldServer').hidden = !noLife;
  for (const b of document.querySelectorAll('.lifeblock')) b.hidden = noLife;
}

// ---------------------------------------------------------------- theme
const THEME_KEY = 'lifelog-theme';
try { const t = localStorage.getItem(THEME_KEY); if (t) document.documentElement.dataset.theme = t; } catch { /* private mode */ }
$('themeBtn').onclick = () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* */ }
  draw();
};

// ---------------------------------------------------------------- boot
function setLive(ok, text) { $('live').classList.toggle('on', ok); $('liveText').textContent = text; }
async function boot() {
  try {
    $('lt').textContent = 'the mind';
    const mm = await getJSON('/api/brain/mind'); S.mind = mm.mind; S.body = mm.body; S.presence = mm.presence; L.me = mm.presence?.resident?.name || L.me; await getArchive();
    $('lt').textContent = 'his life (body, home, money, people, mind, memory, world)';
    const lifeP = fetchLife(ALL_PARTS), evP = fetchEvents({ max: 60 });
    $('lt').textContent = 'the life log';
    await fetchLog((f) => { $('lp').style.width = (f * 100).toFixed(0) + '%'; $('lt').textContent = `the life log · ${(L.bytes / 1048576).toFixed(1)} of ${(L.size / 1048576).toFixed(1)} MB`; });
    L.entries.forEach((e) => (e.fresh = false));
    $('lt').textContent = 'the event store'; await Promise.all([lifeP, evP]);
    if (S.lifeOk == null) S.lifeOk = false;
    applyCapabilities();
    S.agg = C.aggregate(); C.renderStats(S.agg); C.renderNow(); updateExport();
    C.buildChips(); C.filterLog();
    S.lastOk = Date.now(); setLive(true, 'live');
    route();
    $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 500);
  } catch (e) { console.warn(e); $('lt').textContent = 'the resident server did not answer: ' + e.message + ' (retrying)'; setTimeout(boot, 4000); return; }
  setInterval(pollPresence, 2000); setInterval(pollLog, 3000); setInterval(pollEvents, 3000); setInterval(pollLife, 10000); setInterval(pollMind, 15000);
  setInterval(() => { if (active === 'now') C.renderNow(); }, 1000);
  setInterval(() => { if (chartsDue) { chartsDue = false; S.agg = C.aggregate(); if (['now', 'numbers', 'humanness'].includes(active)) draw(); } }, 20000);
}
let chartsDue = false;
async function pollPresence() { try { S.presence = await getJSON('/api/brain/presence'); S.lastOk = Date.now(); setLive(true, 'live · ' + (S.life?.clock?.date ? S.life.clock.date + ' ' : '') + (S.presence.clock?.timeStr || '')); C.markCurrent(); } catch { if (Date.now() - S.lastOk > 10000) setLive(false, 'reconnecting…'); } }
let logBusy = false;
async function pollLog() {
  if (logBusy) return; logBusy = true;
  try {
    const got = await fetchLog(null);
    if (got.length) {
      got.forEach(C.flash); chartsDue = true; updateExport();
      if (active === 'log') { C.buildChips(); const box = $('logbox'), keep = !C.V.tail && C.V.order === 'new' ? box.scrollTop + got.filter(C.match).length * C.V.H : null; C.filterLog(); if (keep != null) box.scrollTop = keep; }
      setTimeout(() => got.forEach((e) => (e.fresh = false)), 3000);
    }
  } catch { /* next time */ } finally { logBusy = false; }
}
let evBusy = false;
async function pollEvents() {
  if (evBusy || EV.ok === false) return; evBusy = true;
  try { const fresh = await fetchEvents({ max: 3 }); if (fresh.length && ['now', 'chains', 'world'].includes(active)) draw(); } finally { evBusy = false; }
}
let lifeBusy = false;
async function pollLife() {
  if (lifeBusy || S.lifeOk === false) return; lifeBusy = true;
  try {
    const want = [...new Set([...(VIEWS[active].parts || []), 'body', 'psyche'])];
    const before = want.map((p) => S.parts[p]?.t ?? S.parts[p]?.now ?? JSON.stringify(S.parts[p] || '').length).join('|');
    const r = await fetchLife(want);
    if (!r) return;
    const after = want.map((p) => S.parts[p]?.t ?? S.parts[p]?.now ?? JSON.stringify(S.parts[p] || '').length).join('|');
    if (after !== before && !['brain', 'log', 'chains'].includes(active)) draw();
  } finally { lifeBusy = false; }
}
async function pollMind() { try { const mm = await getJSON('/api/brain/mind'); S.mind = mm.mind; S.body = mm.body; S.presence = mm.presence; await getArchive(); assignGameTimes(); chartsDue = true; if (['mind', 'memory', 'people', 'brain'].includes(active)) draw(); } catch { /* */ } }

// export: the raw log.txt straight from the server (every line since genesis, up to the moment you click)
for (const id of ['expTop', 'expLog']) { const a = $(id); a.href = `${API}/api/brain/log.txt`; a.addEventListener('click', () => setTimeout(updateExport, 100)); }
function updateExport() { const mb = (L.size / 1048576).toFixed(1), n = L.entries.length.toLocaleString(); for (const id of ['expTop', 'expLog']) { const a = $(id); a.title = `Download the whole raw log.txt: ${n} lines, ${mb} MB, from ${L.entries[0]?.wall || 'genesis'} to now`; let s = a.querySelector('small'); if (!s) { s = document.createElement('small'); a.appendChild(s); } s.textContent = `${mb} MB`; } }

// ---------------------------------------------------------------- ui wiring
$('logbox').addEventListener('scroll', () => { const b = $('logbox'); const atEdge = C.V.order === 'new' ? b.scrollTop < 4 : b.scrollTop + b.clientHeight >= b.scrollHeight - 4; if (C.V.tail !== atEdge) { C.V.tail = atEdge; $('tailBtn').classList.toggle('on', C.V.tail); } requestAnimationFrame(C.drawLog); });
$('logbox').addEventListener('click', (e) => { const r = e.target.closest('.row'); if (r) C.openLine(+r.dataset.i); });
let qT; $('logQ').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => C.setQuery(e.target.value), 180); });
$('tailBtn').onclick = () => { C.V.tail = true; $('tailBtn').classList.add('on'); C.filterLog(); };
$('oldBtn').onclick = () => { C.V.tail = false; $('tailBtn').classList.remove('on'); const b = $('logbox'); b.scrollTop = C.V.order === 'new' ? b.scrollHeight : 0; };
$('logOrder').onchange = (e) => { C.V.order = e.target.value; C.V.tail = true; $('tailBtn').classList.add('on'); C.filterLog(); };
$('pplQ').oninput = C.renderPeopleTable; $('plQ').oninput = () => C.renderPlaces(); $('prQ').oninput = () => C.renderPlaces(); $('memQ').oninput = C.renderMem; $('memK').onchange = C.renderMem;
$('ginfo').addEventListener('click', (e) => { const a = e.target.closest('[data-find]'); if (a) { $('logQ').value = a.dataset.find; C.setQuery(a.dataset.find); } });
$('graph').addEventListener('click', (e) => { if (e.target.tagName === 'svg') $('ginfo').style.display = 'none'; });
// any cause / chain link anywhere opens the Cause chains view
document.addEventListener('click', (e) => { const a = e.target.closest('[data-chain]'); if (a) { e.preventDefault(); openChain(a.dataset.chain); } });
wireBody(); wireMemory(); wirePeople(); wireHouse(); wireWorld();
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => draw(), 250); });
boot();
