// social/slots.mjs: a time two (or more) people can really keep.
//
// A plan made in conversation names a time ("coffee at 2", "after my shift", "later", or nothing at all). Before it
// becomes a commitment the time is checked against both lives: his shift (the economy's schedule: cut hours, extra
// shifts), his bedtime and wake hour, his other promises; their shift and break, sleep, a day away (a life thread), a
// cold, an evening already planned with someone else; the place's opening hours; and the travel both need to get there
// (his real trip minutes from the body's planner when the host provides them, with his current walking pace; theirs on
// foot from their workplace or home). A time that fits is kept. One that doesn't (or none was said) moves to the nearest
// quarter hour when everyone is free, and the reason is kept with it (the promise line states it; the person whose life
// clashed can say so in the same conversation). Deterministic: no chance, no clock.

import fs from 'node:fs';
import { isOpen } from '../economy/places.mjs';
import { whereabouts } from './lives.mjs';
import { clamp, r2, dist, dayOf, hourOf, tOfDay, hhmm, DOW } from './util.mjs';

const ME = 'takeshi';
export const SLOTS = {
  step: 0.25,                 // game h: the grid a fitted time lands on
  searchH: 192,               // how far ahead a free slot is looked for (a week and a day: everyone has a day off)
  maxLeadH: 3.5,              // where people set out from is looked for this far back
  leadCapH: 8,                // the meet option is offered at most this long before (he may be across the island)
  farH: 4,                    // a place further than this for him (on foot, at his pace) is too far to meet at
  commitGap: 0.5,             // game h kept free around another promise of his (plus the trip between the two places)
  workLeadH: 0.25,            // he is due at work a little before his shift
  // opening hours by kind (the body's own venue hours, abstract-body.mjs openK; outdoor places while it is light enough)
  open: { eat: [10.5, 22.5], cafe: [7, 20], shop: [9.5, 20.5], yatai: [11, 21], river: [6, 21.5], shrine: [6, 20], park: [6, 21.5], garden: [7, 19], beach: [6, 20], square: [6, 22.5], bench: [6, 22] },
  home: [8, 22.5],            // calling round at someone's home
  walkMs: 1.9, routeFactor: 1.2, doorMin: 4,   // on foot (abstract-body TRAVEL: 1.9 m/s, route ≈ 1.2 × straight, 2 game min per real s)
};

let EXTRA = null;
function extraPlaces() {
  if (EXTRA) return EXTRA;
  try { const j = JSON.parse(fs.readFileSync(new URL('../data/places-extra.json', import.meta.url), 'utf8')); EXTRA = Array.isArray(j) ? j : j.places || []; } catch { EXTRA = []; }
  return EXTRA;
}

// ------------------------------------------------------------------ his day
const mindOf = (S) => { try { return S.ctx?.()?.mind || null; } catch { return null; } };
export function bedOf(S) { const b = +(S.identity?.()?.bedtime ?? mindOf(S)?.identity?.bedtime); return Number.isFinite(b) && b > 18 ? b : 23; }
function wakeOf(S, day, workday) { const id = S.identity?.() || mindOf(S)?.identity || {}; const w = +(workday ? id.wakeWork : id.wakeOff); return Number.isFinite(w) && w > 3 && w < 12 ? w : workday ? 5.9 : 8; }
/** His shift on the day of t: [start, end] | null (the economy's schedule when there is one: cut hours, extra shifts). */
export function hisShift(S, t) {
  try { const s = S.hub?.get?.('economy')?.schedule?.(t); if (s && typeof s.workday === 'boolean') return s.workday ? [s.start, s.end] : null; } catch { /* fall back to the job */ }
  const j = S.self().job; return j.daysOff.includes(dayOf(t) % 7) ? null : j.shift;
}
const homePos = (S, pid) => {
  if (pid === ME) { const h = S.town?.resident?.home; return h ? { x: h.x, z: h.z } : null; }
  const h = S.reg.get(pid)?.home; return Number.isFinite(h?.x) ? { x: h.x, z: h.z } : null;
};
function workPosOf(S, pid) {
  if (pid === ME) return S.workPos();
  const sch = S.st.inner[pid]?.schedule || S.scheduleOf(pid), p = S.reg.get(pid);
  const pl = (sch?.place && S.placeById.get(sch.place)) || (p?.workplace?.placeId && S.placeById.get(p.workplace.placeId)) || null;
  if (pl) return { x: pl.x, z: pl.z };
  const w = p?.workplace; return Number.isFinite(w?.x) ? { x: w.x, z: w.z } : null;
}
const speedMul = (S) => { try { const m = +S.hub?.get?.('body')?.constraints?.(S.ctx?.() || { t: S.now() })?.speedMul; return Number.isFinite(m) ? clamp(m, 0.25, 1) : 1; } catch { return 1; } };

/** Game hours on the way from a to b for pid (his: the body's planner when the host gave one; theirs: on foot). */
let MEMO = null;   // trip estimates within one fitSlot() call (the same few trips are asked for hundreds of times)
export function travelH(S, pid, a, b) {
  const d = dist(a, b); if (!Number.isFinite(d)) return 0.25;
  if (d < 3) return 0;
  const k = MEMO && `${pid === ME ? ME : 'o'}|${a.x},${a.z}|${b.x},${b.z}`;
  if (k && MEMO.has(k)) return MEMO.get(k);
  const v = tripH(S, pid, a, b, d);
  if (k) MEMO.set(k, v);
  return v;
}
function tripH(S, pid, a, b, d) {
  if (pid === ME && typeof S.travel === 'function') { try { const m = +S.travel(a, b); if (Number.isFinite(m) && m >= 0) return m / 60; } catch { /* the estimate below */ } }
  const mul = pid === ME ? speedMul(S) : 1;
  return ((d * SLOTS.routeFactor) / (SLOTS.walkMs * mul) * 2 + SLOTS.doorMin) / 60;
}

// ------------------------------------------------------------------ busy or free
const names = (S, c) => c.who.filter((w) => w !== ME).map((w) => S.reg.first(w)).join(' & ');
/** Why pid can't be somewhere at t (null = free). skip = the commitment being fitted. */
export function busyAt(S, pid, t, skip = null) {
  const h = hourOf(t), d = dayOf(t);
  if (pid === ME) {
    const sh = hisShift(S, t), bed = bedOf(S), wake = wakeOf(S, d, !!sh);
    if (h >= bed) return { kind: 'sleep', why: `it's past his bedtime (${hhmm(bed)})` };
    if (h < wake) return { kind: 'sleep', why: 'he is still asleep then' };
    if (sh && h >= sh[0] - SLOTS.workLeadH && h < sh[1]) return { kind: 'work', why: `he works until ${hhmm(sh[1])}`, until: sh[1] };
    for (const c of S.st.commitments?.open || []) {
      if (c === skip || c.status !== 'open' || !c.who.includes(ME)) continue;
      if (t >= c.when.t - SLOTS.commitGap && t < c.when.t + (c.minutes || 45) / 60 + SLOTS.commitGap) return { kind: 'commit', why: `he already has ${c.label} with ${names(S, c)} then`, other: c };
    }
    return null;
  }
  const p = S.reg.get(pid); if (!p) return { kind: 'away', why: 'nobody he knows' };
  const f = S.reg.first(pid), w = whereabouts(S, pid, t);
  if (w.state === 'away') return { kind: 'away', why: `${f} is away` };
  if (p.home?.offisland) return { kind: 'away', why: `${f} lives in ${p.home.city || 'another city'}` };
  if (w.state === 'sick') return { kind: 'sick', why: `${f} is off sick` };
  if (w.state === 'absent') return { kind: 'absent', why: `${f} ${w.reason || 'is away that day'}` };
  if (w.state === 'sleep') return { kind: 'sleep', why: h < 12 ? `${f} is still asleep then` : `it's too late for ${f}` };
  if (w.state === 'work' || w.state === 'break') {
    const sch = S.st.inner[pid]?.schedule || S.scheduleOf(pid);
    return { kind: 'work', why: `${f} works until ${hhmm(sch?.shift?.[1] ?? h + 1)}`, until: sch?.shift?.[1] ?? null };
  }
  const pl = (S.st.npcPlans || []).find((x) => x.who.includes(pid) && t >= x.t - 0.25 && t < x.t + 2);
  if (pl) return { kind: 'plans', why: `${f} is out with ${S.reg.first(pl.who.find((x) => x !== pid))} that evening` };
  return null;
}

/** Why the place can't host it at t (null = open). */
export function closedAt(S, where, t) {
  const h = hourOf(t);
  if (!where) return null;
  if (where.home) return h >= SLOTS.home[0] && h < SLOTS.home[1] ? null : { kind: 'closed', why: `too late to call round at ${where.name}` };
  const ex = where.placeId ? extraPlaces().find((x) => x.id === where.placeId) : null;
  if (ex && (ex.hours || ex.closedDays)) return isOpen(ex, t, S.cal) ? null : { kind: 'closed', why: `${where.name} is closed then` };
  const kind = where.kind || S.placeById.get(where.placeId)?.kind;
  const r = SLOTS.open[kind];
  return !r || (h >= r[0] && h < r[1]) ? null : { kind: 'closed', why: `${where.name} is closed then` };
}

/** Where pid sets out from to be at a meeting at t: work (when they work in the hours before), here (his position, soon), home. */
export function baseOf(S, pid, t, now, pos) {
  for (let s = t - SLOTS.maxLeadH; s < t; s += 0.5) { const b = busyAt(S, pid, s); if (b?.kind === 'work') return workPosOf(S, pid); }
  if (pid === ME && pos && t - now < SLOTS.maxLeadH) return pos;
  return homePos(S, pid);
}

/** The first reason the meeting can't happen at t (null = everyone can, and the place is open). */
export function clashAt(S, who, t, durH, where, now, { skip = null, pos = null, far = true } = {}) {
  for (let s = t; s < t + durH - 1e-6; s += SLOTS.step) { const c = closedAt(S, where, s); if (c) return { ...c, pid: null }; }
  for (const pid of who) {
    const from = baseOf(S, pid, t, now, pid === ME ? pos : null);
    const trip = travelH(S, pid, from, where?.pos);
    if (far && pid === ME && trip > SLOTS.farH) return { kind: 'far', pid, why: `${where?.name || 'it'} is ~${Math.round(trip)} h away for him from ${from === pos ? 'where he is' : 'home or work'}`, lead: trip };
    const lead = Math.min(SLOTS.maxLeadH, trip);
    if (pid === ME && t - lead < now - 1e-6) return { kind: 'travel', pid, why: `he can't get to ${where?.name || 'there'} before ${hhmm(hourOf(now + lead))}`, lead };
    const end = t + durH;
    // on the way there an early start is fine (he gets up earlier for a morning appointment); at it, nobody is asleep
    for (let s = t - lead; s < end - 1e-6; s += SLOTS.step) { const b = busyAt(S, pid, s, skip); if (b && !(b.kind === 'sleep' && s < t && hourOf(s) < 12 && hourOf(s) >= 4)) return { ...b, pid, at: r2(s), lead }; }
    const b = busyAt(S, pid, end - 0.01, skip); if (b) return { ...b, pid, at: r2(end), lead };
  }
  return null;
}

const q = (t) => Math.ceil(t / SLOTS.step - 1e-9) * SLOTS.step;
/**
 * fitSlot(S, { who, durH, when, where, now, placeAt, skip, pos }) → { t, where, clash, moved }
 *   when = resolveWhen's { t, key, vague, dayOff? }; placeAt(t) → where for a time (the default place for the activity
 *   when none was said, e.g. coffee after 20:00 is at the izakaya). A time that was said is kept when it fits, else the
 *   next free quarter hour after it; no time said → the nearest free quarter hour to the default, never sooner than he
 *   can get there. → moved: null (kept) | { fromT, why, pid, kind } ; t: null when nothing fits within SLOTS.searchH.
 */
export function fitSlot(S, args) {
  MEMO = new Map();
  try { return fit(S, args); } finally { MEMO = null; }
}
function fit(S, { who, durH, when, where, now, placeAt = null, skip = null, pos = null, far = true }) {
  if (where?.offisland) return { t: when.t, where, clash: null, moved: null };   // a trip to see family elsewhere: theirs to arrange
  const at = (t) => (placeAt ? placeAt(t) || where : where);
  const c0 = clashAt(S, who, when.t, durH, at(when.t), now, { skip, pos, far });
  if (!c0 && !when.vague) return { t: when.t, where: at(when.t), clash: null, moved: null };
  const ok = (t) => !clashAt(S, who, t, durH, at(t), now, { skip, pos, far });
  const lo = q(now + (when.key === 'later' ? 1 : 0.25));
  let found = null;
  if (when.vague) {
    // the nearest free quarter hour to the default, on the day that was said (if a day was), else forward from there
    const base = Math.max(lo, Math.round(when.t / SLOTS.step) * SLOTS.step);
    const dayLo = when.dayPhrase ? Math.max(lo, tOfDay(dayOf(when.t), 0)) : lo;
    for (let k = 0; k <= SLOTS.searchH / SLOTS.step && found == null; k++) {
      const up = base + k * SLOTS.step, dn = base - k * SLOTS.step;
      if (ok(up)) found = up;
      else if (k && dn >= dayLo && ok(dn)) found = dn;
    }
  } else {
    for (let t = q(Math.max(when.t, lo)), k = 0; k <= SLOTS.searchH / SLOTS.step && found == null; k++, t += SLOTS.step) if (ok(t)) found = t;
  }
  if (found == null) return { t: null, where: at(when.t), clash: c0, moved: null };
  found = r2(found);
  if (!c0 && Math.abs(found - when.t) < 0.13) return { t: found, where: at(found), clash: null, moved: null, settled: true };
  // the reason is what kept it from the quarter hour before the one found (the constraint that decided it: "Lena works
  // until 21:00", not the first of several clashes at the time that was said)
  const prev = found - SLOTS.step >= lo ? clashAt(S, who, found - SLOTS.step, durH, at(found - SLOTS.step), now, { skip, pos, far }) : null;
  // (on the same day; a move to another day is explained by what was wrong with the time that was said)
  const why = found > when.t && dayOf(found) === dayOf(when.t) ? prev || c0 : c0 || prev;
  return { t: found, where: at(found), clash: c0, moved: { fromT: when.t, why: why?.why || null, pid: why?.pid || null, kind: why?.kind || null, first: c0?.why || null } };
}

/** "Thu 21:15" (the weekday only when the day differs from the reference). */
export function slotText(t, ref = null) { const d = dayOf(t); return `${ref == null || dayOf(ref) !== d ? `${DOW[d % 7]} ` : ''}${hhmm(hourOf(t))}`; }
export { tOfDay };
