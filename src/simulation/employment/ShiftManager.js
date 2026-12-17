// =====================================================================================================
// ShiftManager.js — the work-shift lifecycle of employed citizens.
//   worksOn()   weekday / Mon–Sat / daily / 24-7 rota / events-week rules + public holidays
//   instance()  the shift the citizen is in (or about to start: commute lead) — night shifts cross midnight
//   workGoal()  what to do right now on shift, by task type: desk · counter · serve · patrol · drive · standby ·
//               teach · care · maintain · clean · dock · stock · guard · coach · perform · garden · lifeguard ·
//               kiosk · commute — with a meal break mid-shift, clock-in / clock-out and emergency callouts
// Returns Schedule-style goals { kind, poi, spot?, duration, indoors?, anim?, perch?, run? }.
// =====================================================================================================
import * as THREE from 'three';
import { bus } from '../../core/EventBus.js';
import { isHoliday } from '../population/Demographics.js';

const LEAD = 0.55;           // game hours before a shift starts that the walk to work begins
const RECESS = [[10.3, 10.55], [12.35, 13.0]];
const inR = (h, [a, b]) => h >= a && h < b;

export class ShiftManager {
  constructor(mgr) { this.mgr = mgr; }

  /** Does this worker work a shift that *starts* on `day`? */
  worksOn(a, day) {
    const j = a.job; if (!j) return false;
    const dow = ((day % 7) + 7) % 7, hol = isHoliday(day);
    switch (j.occ.days) {
      case 'weekdays': return dow >= 1 && dow <= 5 && !hol;
      case 'six': return dow !== 0 && !hol;
      case 'events': return dow === 0 || dow >= 4;
      case 'all': case 'rota': default: return (((day + j.rota) % 7) + 7) % 7 >= 2; // two consecutive days off, staggered per worker
    }
  }

  /** The shift instance covering absolute game time t (incl. the commute lead), or null. */
  instance(a, t = this.mgr.gameTime) {
    const j = a.job; if (!j?.shift) return null;
    const [s, e] = j.shift, len = e > s ? e - s : e + 24 - s;
    const day = Math.floor(t / 24) + 1;
    for (const d of [day, day - 1]) {
      const start = (d - 1) * 24 + s, end = start + len;
      if (t >= start - LEAD && t < end && this.worksOn(a, d)) return { start, end, day: d, len };
    }
    return null;
  }

  /** Absolute time of the next shift start after t (searches a week ahead). */
  nextStart(a, t = this.mgr.gameTime) {
    const j = a.job; if (!j?.shift) return t + 24;
    const day = Math.floor(t / 24) + 1;
    for (let d = day; d < day + 9; d++) { const st = (d - 1) * 24 + j.shift[0]; if (st > t && this.worksOn(a, d)) return st; }
    return t + 24;
  }

  clockIn(a, inst) {
    if (a.onShift === inst.start) return;
    a.onShift = inst.start; a.shiftEnd = inst.end;
    if (a.vehicleRole) bus.emit('crew:onDuty', { agentId: a.id, uid: a.uid, role: a.vehicleRole, poiId: a.job.wp.id, pos: a.job.spot });
  }

  clockOut(a) {
    if (!a.onShift) return;
    if (a.vehicleRole) bus.emit('crew:offDuty', { agentId: a.id, uid: a.uid, role: a.vehicleRole, poiId: a.job.wp.id });
    if (a.linkedVehicle != null) this.mgr.jobs?.handOver(a);
    a.doneShift = a.onShift; a.onShift = 0; a.callout = null;
  }

  /** The goal for an employed citizen right now, or null when off shift. */
  workGoal(a, hour, env) {
    const j = a.job; if (!j) return null;
    const M = this.mgr, now = M.gameTime, inst = this.instance(a, now);
    if (!inst || a.doneShift === inst.start) { if (a.onShift) this.clockOut(a); return null; }
    if (now >= inst.end - 0.03) { this.clockOut(a); return null; }
    const r = M.rnd, rain = !!env.rain, wp = j.wp, poi = wp.poi, spot = j.spot, occ = j.occ;
    if (now >= inst.start - 0.05) this.clockIn(a, inst);
    // emergency callout: drop everything and go
    if (a.callout) {
      if (now < a.callout.until) return { kind: 'respond', poi: { pos: a.callout.pos, name: `${a.callout.type} call` }, spot: a.callout.pos, duration: 0.25, run: true, anim: 'interact-right' };
      a.callout = null;
    }
    if (occ.task === 'commute') return { kind: 'commute', poi: { pos: M.world.stationGate } };
    // riding with the vehicles agent: stays "in the cab" until released
    if (a.inCab) return { kind: 'work', poi, indoors: true, duration: 0.3 };
    let end = inst.end;
    // meal break mid-shift (the front-of-shop keeper minds the counter; lifeguards stay on the tower)
    const mid = inst.start + inst.len * (0.45 + (a.id % 7) * 0.02);
    if (inst.len >= 6.5 && !a.frontKeeper && occ.task !== 'lifeguard' && a.breakDone !== inst.start) {
      if (now >= mid && now < mid + 1) { a.breakDone = inst.start; const m = this.mealGoal(a, wp, rain, hour); if (m) return m; }
      else if (now < mid) end = Math.min(end, mid);
    }
    const left = Math.max(0.1, end - now);
    const D = (lo, hi) => Math.min(left, lo + r() * (hi - lo));
    const out = !rain;
    const night = hour >= 21.5 || hour < 6;
    const near = (dx = 2.2) => (spot ? spot.clone().add(new THREE.Vector3((r() - 0.5) * dx, 0, (r() - 0.5) * dx)) : poi.pos);
    switch (occ.task) {
      case 'desk': {
        const q = r();
        if (q < (rain || night ? 0.9 : 0.68)) return { kind: 'work', poi, indoors: true, duration: D(0.6, 1.4) };
        if (q < 0.9) return { kind: 'work', poi, spot, duration: D(0.25, 0.5), anim: 'interact-left' };
        return { kind: 'break', poi, spot, duration: D(0.15, 0.3) };
      }
      case 'counter':
        if (a.frontKeeper && spot) return { kind: 'work', poi, spot, duration: left };
        return { kind: 'work', poi, indoors: true, duration: D(0.8, 1.6) };
      case 'care': {
        const q = r();
        if (q < (out && !night ? 0.86 : 0.97)) return { kind: 'work', poi, indoors: true, duration: D(0.7, 1.5) };
        return { kind: 'break', poi, spot, duration: D(0.15, 0.3) };
      }
      case 'teach': {
        if (out && RECESS.some((w) => inR(hour, w))) return { kind: 'work', poi, spot: near(3), duration: D(0.15, 0.3), anim: 'idle' };
        return { kind: 'work', poi, indoors: true, duration: Math.min(left, nextBoundary(hour, RECESS) - hour + 0.01) };
      }
      case 'patrol': {
        const beat = j.beat || [];
        if (!beat.length || (a.beatIdx || 0) % 7 === 6 && r() < 0.7) { a.beatIdx = (a.beatIdx || 0) + 1; return { kind: 'work', poi, indoors: true, duration: D(0.3, 0.6) }; }
        const p = beat[(a.beatIdx = (a.beatIdx || 0) + 1) % beat.length];
        return { kind: 'patrol', poi: { pos: p, name: poi.name }, spot: p, duration: D(0.06, 0.18), anim: 'idle' };
      }
      case 'drive':
        if (night || rain || r() < 0.35) return { kind: 'work', poi, indoors: true, duration: D(0.5, 1) };
        return { kind: 'work', poi, spot, duration: D(0.4, 0.8), anim: r() < 0.5 ? 'interact-right' : 'idle' };
      case 'standby':
        if (night || rain || r() < 0.4) return { kind: 'work', poi, indoors: true, duration: D(0.6, 1.2) };
        return { kind: 'work', poi, spot: near(1.5), duration: D(0.3, 0.7), anim: r() < 0.4 ? 'interact-left' : 'idle' };
      case 'maintain': case 'clean': {
        const sites = j.sites || [], q = r();
        if (sites.length && q < (occ.task === 'clean' ? 0.85 : 0.6)) {
          const p = sites[Math.floor(r() * sites.length)];
          return { kind: 'work', poi: { pos: p, name: poi.name }, spot: p, duration: D(occ.task === 'clean' ? 0.2 : 0.5, occ.task === 'clean' ? 0.45 : 1.1), anim: occ.task === 'clean' ? 'pick-up' : 'interact-right', away: true };
        }
        if (q < 0.85 && out) return { kind: 'work', poi, spot, duration: D(0.2, 0.4) };
        return { kind: 'work', poi, indoors: true, duration: D(0.4, 0.8) };
      }
      case 'dock':
        if (r() < (rain ? 0.4 : 0.14)) return { kind: 'work', poi, indoors: true, duration: D(0.4, 0.8) };
        return { kind: 'work', poi, spot: r() < 0.6 ? spot : near(3), duration: D(0.4, 0.9) };
      case 'stock':
        if (r() < (rain ? 0.85 : 0.62)) return { kind: 'work', poi, indoors: true, duration: D(0.5, 1.1) };
        return { kind: 'work', poi, spot, duration: D(0.2, 0.45), anim: 'holding-both' };
      case 'guard':
        return { kind: 'work', poi, spot, duration: D(0.6, 1.2), anim: 'idle', faceOut: true };
      case 'serve':
        if (rain || night) return { kind: 'work', poi, indoors: true, duration: D(0.5, 1) };
        return { kind: 'work', poi, spot: wp.visitorSpots.length && r() < 0.5 ? wp.visitorSpots[Math.floor(r() * wp.visitorSpots.length)] : spot, duration: D(0.2, 0.4), anim: 'holding-right' };
      case 'coach':
        if (rain) return { kind: 'work', poi, indoors: true, duration: D(0.5, 1) };
        return { kind: 'work', poi, spot: near(4), duration: D(0.3, 0.7), anim: r() < 0.5 ? 'emote-yes' : 'interact-right' };
      case 'perform':
        if (rain) return null;
        return { kind: 'work', poi, spot, duration: D(0.4, 0.8), anim: r() < 0.6 ? 'emote-yes' : 'interact-right' };
      case 'garden': {
        const sites = j.sites?.length ? j.sites : [spot];
        if (rain && r() < 0.6) return { kind: 'work', poi, indoors: poi.kind !== 'garden', duration: D(0.4, 0.8) };
        const p = sites[Math.floor(r() * sites.length)] || spot;
        return { kind: 'work', poi: { pos: p, name: poi.name }, spot: p, duration: D(0.3, 0.7), anim: r() < 0.55 ? 'pick-up' : 'interact-right' };
      }
      case 'lifeguard': case 'kiosk': {
        // one person on the tower / behind the counter; a colleague on the same day patrols the sand or restocks
        const P0 = j.perch, by = P0?.by, busy = by && by !== a && by.onShift && by.goal?.perch === P0;
        if (occ.task === 'kiosk') return busy ? { kind: 'work', poi, spot: near(3), duration: D(0.3, 0.6), anim: 'holding-both' } : { kind: 'work', poi, spot, duration: left, perch: P0, anim: 'interact-right' };
        if (busy || rain) return { kind: 'work', poi, spot: wp.staffSpots[1 + Math.floor(r() * Math.max(1, wp.staffSpots.length - 1))] || spot, duration: D(0.3, 0.6), anim: 'idle' };
        return { kind: 'work', poi, spot, duration: D(0.8, 1.5), perch: P0, anim: 'idle' };
      }
      default:
        return { kind: 'work', poi, spot, duration: D(0.5, 1) };
    }
  }

  /** Lunch / dinner break: a nearby restaurant or stall, else a bento outside the workplace. */
  mealGoal(a, wp, rain, hour) {
    const M = this.mgr, P = M.world.pois, r = M.rnd;
    if (a.needs.hunger < 0.2 && r() < 0.5) return { kind: 'break', poi: wp.poi, spot: a.job.spot, duration: 0.3 };
    const dist = (p) => Math.hypot(p.pos.x - a.pos.x, p.pos.z - a.pos.z);
    const open = hour >= 10.5 && hour < 21.5;
    const opts = open ? (rain ? P.food : [...P.yatai, ...P.food]).filter((p) => dist(p) < 80) : [];
    if (opts.length) { let best = opts[0]; for (const p of opts) if (dist(p) < dist(best)) best = p; return { kind: P.food.includes(best) ? 'eat' : 'yatai', poi: best, duration: 0.5 + r() * 0.2 }; }
    if (!rain && a.job.spot) return { kind: 'break', poi: wp.poi, spot: a.job.spot, duration: 0.45, anim: 'holding-right', lunch: true };
    return { kind: 'work', poi: wp.poi, indoors: true, duration: 0.45, lunch: true };
  }
}

function nextBoundary(h, wins) { let b = 24; for (const [s] of wins) if (s > h && s < b) b = s; return b; }
