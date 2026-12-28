// social/news.mjs: real events travel through people.
//
// A person knows an event when they were part of it, it happened where they live or work, it is public (festivals,
// typhoon forecasts, warnings), or someone close told them (one hop a day, only along ties of closeness ≥ 8 or a
// shared workplace). newsFor() returns only facts grounded in event ids that Takeshi has not been told yet.

import { clip, r2, dayOf } from './util.mjs';

export const NEWS = {
  types: ['accident', 'ambulance', 'arrest', 'pursuit', 'fire', 'crash', 'shopClosed', 'shopOpened', 'shopChange', 'priceChange', 'festival', 'typhoon', 'typhoonForecast', 'weatherWarning', 'storm', 'lifeThread', 'sick', 'lifeChange', 'personLeft'],
  public: ['festival', 'typhoon', 'typhoonForecast', 'weatherWarning', 'storm', 'priceChange', 'shopClosed', 'shopOpened'],
  freshDays: 5,
  maxTracked: 40,
  spreadClose: 8,
};

const newsworthy = (ev) => ev && (NEWS.types.includes(ev.type) || ev.effects?.newsworthy === true) && ev.type !== 'npcIntent';

/** Track events as they happen (called from onEvent for life events and other modules' events). */
export function noteEvent(S, ev) {
  if (!newsworthy(ev)) return;
  if (ev.type === 'sick' && !S.st.inner[ev.effects?.person]) return;
  const k = S.st.news.knows;
  if (k[ev.id]) return;
  const who = {};
  for (const a of ev.actors || []) { const id = S.reg.canonId(a); if (S.reg.has(id)) who[id] = 'self'; }
  if (ev.type === 'lifeThread' && ev.effects?.person) {
    for (const m of S.reg.get(ev.effects.person)?.household?.members || []) who[m] = 'household';
  }
  k[ev.id] = { t: r2(ev.t), type: ev.type, fact: clip(ev.text || ev.type, 110), place: ev.place || null, who, public: NEWS.public.includes(ev.type) };
  const ids = Object.keys(k);
  if (ids.length > NEWS.maxTracked) for (const id of ids.slice(0, ids.length - NEWS.maxTracked)) delete k[id];
}

function localTo(S, pid, place) {
  if (!place) return false;
  const p = S.reg.get(pid); if (!p) return false;
  const s = String(place);
  return (p.workplace?.placeId && s === p.workplace.placeId) || (p.workplace?.name && s.includes(p.workplace.name)) || (p.home?.district && s.includes(p.home.district));
}

export function knows(S, pid, eid) {
  const n = S.st.news.knows[eid]; if (!n) return false;
  return !!n.who[pid] || n.public || localTo(S, pid, n.place);
}

/** Daily one-hop gossip among people who are close or work together. */
export function spreadNews(S, day) {
  const k = S.st.news.knows, t0 = (day - 1) * 24;
  for (const [eid, n] of Object.entries(k)) {
    if (t0 - n.t > NEWS.freshDays * 24 || n.public) continue;
    const knowers = Object.keys(n.who);
    for (const [pair, r] of Object.entries(S.st.nn)) {
      if (r.c < NEWS.spreadClose) continue;
      const [a, b] = pair.split('|');
      const from = n.who[a] && !n.who[b] ? a : n.who[b] && !n.who[a] ? b : null;
      if (!from || !knowers.includes(from)) continue;
      const to = from === a ? b : a;
      const private_ = n.type === 'lifeThread' && S.threadPrivacy(eid) > r.c;
      if (private_) continue;
      if (S.rng.draw(0.5, 'social', 'gossip', eid, to, day)) n.who[to] = `heard from ${from}`;
    }
  }
}

/** newsFor(pid, ctx) → [{ eventId, fact, source, t }] — what they'd bring up that Takeshi hasn't heard from anyone. */
export function newsFor(S, pid, ctx = {}) {
  const now = ctx.t ?? S.now(), out = [];
  const tie = S.st.ties[pid], close = tie?.closeness || 0;
  for (const [eid, n] of Object.entries(S.st.news.knows)) {
    if (now - n.t > NEWS.freshDays * 24 || n.t > now) continue;
    if (S.st.news.told[eid]) continue;
    if (n.who.takeshi === 'self') continue;
    if (!knows(S, pid, eid)) continue;
    if (n.type === 'lifeThread') {
      const own = S.st.knowsThreadOwner?.[eid] === pid || n.who[pid] === 'self';
      if (S.threadPrivacy(eid) > close && !(own && close >= S.threadPrivacy(eid))) continue;
      if (!own && close < 8) continue;                 // other people's private lives only between friends
    }
    if (n.type === 'sick' && n.who[pid] !== 'self' && close < 3) continue;
    const src = n.who[pid] === 'self' ? 'own life' : n.who[pid] ? String(n.who[pid]).replace(/heard from (\S+)/, (_, q) => `heard from ${S.reg.first(q)}`) : n.public ? 'public' : 'local';
    out.push({ eventId: eid, fact: n.fact, source: src, t: n.t, type: n.type });
  }
  out.sort((a, b) => (b.source === 'own life') - (a.source === 'own life') || b.t - a.t);
  return out.slice(0, ctx.limit ?? 3);
}

export function markTold(S, eid, by, t) {
  if (!S.st.news.told[eid]) S.st.news.told[eid] = { by, t: r2(t) };
  const told = Object.keys(S.st.news.told);
  if (told.length > NEWS.maxTracked * 2) for (const id of told.slice(0, told.length - NEWS.maxTracked * 2)) delete S.st.news.told[id];
}

export { dayOf };
