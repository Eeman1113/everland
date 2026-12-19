// =====================================================================================================
// DailyLife.js — the non-work day of each demographic group (brief §5), layered before the leisure
// planner in Schedule.decide():
//   toddlers   nursery on weekdays (if one exists), otherwise tag along with their caregiver
//   pupils     primary / secondary school on school days (recess in the yard); weekends with the family
//   students   university (or the library / community centre) on weekdays
//   caregivers school run in the morning & afternoon pick-up, groceries, the park
//   patients   anyone may book a clinic / hospital appointment (retirees far more often) → pharmacy after
//   jobseekers the job centre at city hall on some weekday mornings
//   tourists   sightseeing from their hotel (museum, shrine, garden, square, harbour…)
//   everyone   supermarket, library, museum, gym, sports ground and evening events when those exist
// Returns a goal, or null to fall through to the leisure planner.
// =====================================================================================================
import { SCHOOL_HOURS, schoolDay, isWeekend, dowOf } from './Demographics.js';

const RECESS = [[10.3, 10.55], [12.35, 13.0]];
const inR = (h, a, b) => h >= a && h < b;

export class DailyLife {
  constructor(mgr) { this.mgr = mgr; }

  nearest(a, list) { let best = null, bd = 1e18; for (const p of list || []) { const d = (p.pos.x - a.pos.x) ** 2 + (p.pos.z - a.pos.z) ** 2; if (d < bd) { bd = d; best = p; } } return best; }

  goal(a, hour, env) {
    const M = this.mgr, P = M.world.pois, r = M.rnd, day = M.day, rain = !!env.rain, st = a.status;
    // --- learners (school-bus pupils: around the bus runs first — AgentManager.schoolBusGoal)
    if (a.school && SCHOOL_HOURS[st] && schoolDay(day) && st !== 'student') { const sbg = M.schoolBusGoal?.(a, hour); if (sbg) return sbg; }
    if (a.school && SCHOOL_HOURS[st] && schoolDay(day)) {
      const [s, e] = SCHOOL_HOURS[st];
      if (inR(hour, s - 0.5, e)) {
        const sc = a.school;
        if (st !== 'student' && !rain && RECESS.some(([x, y]) => inR(hour, x, y)) && sc.kind !== 'centre') {
          const vs = sc.visitorSpots?.length ? sc.visitorSpots[a.id % sc.visitorSpots.length] : sc.pos;
          return { kind: 'recess', poi: sc, spot: vs, duration: 0.2 };
        }
        const nb = Math.min(e, ...RECESS.map(([x]) => (x > hour ? x : 99)));
        return { kind: st === 'student' ? 'university' : st === 'toddler' ? 'nursery' : 'school', poi: sc, indoors: true, duration: Math.max(0.15, Math.min(nb, e) - hour) };
      }
    }
    // --- toddlers (no nursery / after hours) and young kids at weekends stay with their caregiver
    if ((st === 'toddler' || (st === 'primary' && isWeekend(day) && r() < 0.7)) && a.guardian) {
      const g = a.guardian, gg = g.goal;
      if (gg && g.state !== 'away' && !g.onShift && gg.kind !== 'sleep' && gg.poi && !gg.beach) {
        const p = gg.spot || gg.poi.pos;
        return { kind: gg.kind === 'home' ? 'home' : gg.indoors || M.isIndoors(g, gg) ? gg.kind : 'family', poi: gg.poi, spot: p, indoors: gg.indoors || M.isIndoors(g, gg), duration: 0.35 };
      }
      if (st === 'toddler') return { kind: 'home', poi: a.home, duration: 0.5 };
    }
    // --- school run (caregivers, grandparents, parents with a day off)
    if (a.kids?.length && !a.onShift && schoolDay(day)) {
      const kid = a.kids.find((k) => k.school && k.school.kind !== 'centre' && SCHOOL_HOURS[k.status]);
      if (kid) {
        const [s, e] = SCHOOL_HOURS[kid.status];
        if (inR(hour, s - 0.45, s + 0.1) && a.runAM !== day) { a.runAM = day; return { kind: 'schoolrun', poi: kid.school, spot: kid.school.pos, duration: 0.15 }; }
        if (inR(hour, e - 0.2, e + 0.15) && a.runPM !== day && (a.status === 'caregiver' || a.status === 'retiree')) { a.runPM = day; return { kind: 'schoolrun', poi: kid.school, spot: kid.school.pos, duration: 0.25 }; }
      }
    }
    // --- healthcare appointments
    if (a.apptDay !== day) {
      a.apptDay = day; a.appt = null;
      const p = st === 'retiree' ? 0.1 : st === 'tourist' ? 0.01 : a.age < 18 ? 0 : 0.025;
      if (r() < p) {
        const kinds = r() < 0.7 ? ['clinic', 'hospital'] : ['hospital', 'clinic'];
        const k = kinds.find((x) => P[x]?.length);
        if (k) a.appt = { kind: k, at: 8.5 + r() * 7, done: false };
      }
    }
    if (a.appt && !a.appt.done && inR(hour, a.appt.at, a.appt.at + 2.5)) {
      const ap = a.appt, poi = this.nearest(a, P[ap.kind]);
      if (poi) {
        ap.done = true;
        if (ap.kind !== 'pharmacy' && P.pharmacy?.length && r() < 0.55) a.appt = { kind: 'pharmacy', at: hour + 0.9, done: false };
        return { kind: ap.kind, poi, indoors: true, duration: ap.kind === 'pharmacy' ? 0.2 + r() * 0.15 : ap.kind === 'hospital' ? 1 + r() * 1.2 : 0.6 + r() * 0.5 };
      }
      ap.done = true;
    }
    // --- jobseekers: the job centre counter at city hall
    if (st === 'jobseeker' && !isWeekend(day) && inR(hour, 9.5, 11.5) && a.jcDay !== day && (day + a.id) % 3 === 0) {
      a.jcDay = day; const poi = this.nearest(a, P.cityHall?.length ? P.cityHall : P.centre);
      if (poi) return { kind: 'jobcentre', poi, indoors: true, duration: 0.5 + r() * 0.4 };
    }
    // --- tourists: sightseeing
    if (st === 'tourist' && inR(hour, 9, 18.5) && r() < 0.45) {
      const sights = [...(P.museum || []), ...P.shrine, ...P.garden.slice(0, 2), ...P.square.slice(0, 1), ...(P.port || []), ...P.river.slice(0, 2)];
      const s = sights[Math.floor(r() * sights.length)];
      if (s) {
        const indoor = P.museum?.includes(s) && true;
        return { kind: indoor ? 'museum' : 'sightsee', poi: s, spot: indoor ? undefined : (s.visitorSpots?.[0] || s.pos), indoors: indoor, duration: 0.4 + r() * 0.5 };
      }
    }
    return this.extras(a, hour, env);
  }

  /** Visits to the new public buildings (only those that exist). */
  extras(a, hour, env) {
    const M = this.mgr, P = M.world.pois, r = M.rnd, rain = !!env.rain, st = a.status, dow = dowOf(M.day);
    if (r() > (rain ? 0.5 : 0.32)) return null;
    const opts = [];
    const adult = a.age >= 18;
    if (adult && P.supermarket?.length && inR(hour, 8, 22)) opts.push([a.status === 'caregiver' || a.status === 'retiree' ? 1.2 : 0.7, 'grocery', P.supermarket]);
    if (P.library?.length && inR(hour, 9.5, 20)) opts.push([st === 'student' || st === 'secondary' ? 1.2 : st === 'retiree' || a.personality.id === 'quiet' ? 0.9 : 0.25, 'library', P.library]);
    if (P.museum?.length && inR(hour, 9.5, 17.5)) opts.push([a.personality.id === 'shopper' ? 0.6 : 0.25, 'museum', P.museum]);
    const gyms = [...(P.gym || []), ...(P.sportsHall || [])];
    if (gyms.length && adult && (inR(hour, 6, 9) || inR(hour, 17, 21.5))) opts.push([a.personality.id === 'active' ? 1.3 : 0.35, 'gym', gyms]);
    if (P.sportsGround?.length && !rain && inR(hour, 15.5, 19) && (st === 'secondary' || st === 'primary' || st === 'student')) opts.push([1.4, 'sports', P.sportsGround]);
    if (P.eventHall?.length && inR(hour, 18, 22) && (dow === 0 || dow >= 5)) opts.push([0.8, 'event', P.eventHall]);
    if (!opts.length) return null;
    let tot = 0; for (const o of opts) tot += o[0];
    let k = r() * tot, pick = opts[0]; for (const o of opts) { k -= o[0]; if (k <= 0) { pick = o; break; } }
    const poi = this.nearest(a, pick[2]); if (!poi) return null;
    if (Math.hypot(poi.pos.x - a.pos.x, poi.pos.z - a.pos.z) > 220 && r() < 0.6) return null;
    const outdoor = pick[1] === 'sports';
    return { kind: pick[1], poi, indoors: !outdoor, spot: outdoor ? (poi.visitorSpots?.[a.id % Math.max(1, poi.visitorSpots?.length || 0)] || poi.pos) : undefined, duration: { grocery: 0.35, library: 0.9, museum: 0.8, gym: 0.9, sports: 1, event: 1.4 }[pick[1]] * (0.7 + r() * 0.6) };
  }
}

