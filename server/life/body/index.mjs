// =====================================================================================================
// server/life/body: Takeshi's body. Deterministic physiology with the can't-die guarantee (PERSISTENT_LIFE_PLAN §5).
//
//   sleep      two-process (homeostatic pressure S + an age-advanced circadian phase), nights, debt, quality, naps
//   intake     satiety, hydration, caffeine (t½ 5.5 h), alcohol (6.5 g/h), a rolling nutrition-quality score
//   body       weight (kcal in − out, 7,700 kcal/kg), fitness (steps, standing, walks), age (derived, never stored)
//   pain map   20 regions, each = chronic level + transient load + the conditions that sit there
//   conditions infections (exposure × susceptibility, seeded draw on a cause), injuries (mechanics), heat, hangover
//   care       rest, OTC medicine, pharmacy, clinic (NHI 30%), calling in sick, ambulance, hospital, follow-ups, rehab
//   floor      vital score never below CONFIG.vitalFloor; below vitalCritical the rescue path always fires
//
// Nothing here calls Math.random: chance comes only from deps.rng, keyed by entity + process + time bucket, and only
// modulates processes that already have a cause. Every rate is per game hour or game day (1 game h = 30 real s).
// =====================================================================================================
import { CONFIG as BASE, SCHEMA, REGIONS, CONDS, MEDS, MEALS, COLD_SEASON, NORO_SEASON, ageEffects } from './config.mjs';
import { clamp, r2, r3, num, safe, dateOf, ageAt, readEnv } from './util.mjs';
import { careMethods } from './care.mjs';
import { feelMethods } from './feel.mjs';

export { CONFIG, SCHEMA, REGIONS, CONDS, MEDS, ageEffects } from './config.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LEISURE_WALK = new Set(['park', 'river', 'shrine', 'garden', 'stroll', 'beach', 'beachwalk', 'square', 'sightsee', 'visit']);
const STANDING = new Set(['work', 'yatai', 'square', 'kiosk', 'station', 'platform']);
const SITTING = new Set(['home', 'sleep', 'bench', 'cafe', 'eat', 'beachchair', 'sunbathe', 'clinic', 'hospital']);
const SIDES = (base) => [base + 'L', base + 'R'];

/** A tiny deterministic stand-in only for when no rng is injected (the host always injects core/rng). */
function fallbackRng(seed = 'body') {
  const h = (s) => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; };
  const u = (...k) => h(seed + '|' + k.join('|')) / 4294967296;
  return { u, draw: (p, ...k) => u(...k) < p, pick: (a, ...k) => a[Math.floor(u(...k) * a.length)],
    normal: (mu, sd, ...k) => { const a = Math.max(1e-12, u(...k, 'a')), b = u(...k, 'b'); return mu + sd * Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); } };
}

export function createBody(deps = {}) {
  const b = new Body(deps);
  const mod = {
    name: 'body',
    CONFIG: b.cfg,
    load: (saved, ctx) => b.load(saved, ctx),
    serialize: () => b.serialize(),
    tick: (ctx) => b.tick(ctx),
    onEvent: (ev, ctx) => b.onEvent(ev, ctx),
    perception: (ctx) => b.perception(ctx),
    promptCard: (ctx, purpose) => b.promptCard(ctx, purpose),
    options: (ctx) => b.options(ctx),
    begin: (o, ctx) => b.begin(o, ctx),
    end: (o, ctx) => b.end(o, ctx),
    observe: () => b.observe(),
    constraints: (ctx) => b.constraints(ctx),
    // public, for other modules through deps.hub.get('body')
    snapshot: (ctx) => b.snapshot(ctx),
    riskOfAccident: (ctx, trip) => b.riskOfAccident(ctx, trip),
    contagious: (t) => b.contagious(t),
    ageEffects: (age) => ageEffects(age ?? b.age(b.st?.lastT ?? 0), b.cfg.agingScale),
    vital: () => b.vital,
    isConscious: () => b.isConscious(),
    migrate: (old) => b.migrate(old),
    _internal: b,
  };
  return mod;
}

class Body {
  constructor(deps) {
    this.deps = deps;
    const over = deps.config?.body || (deps.config && Object.keys(deps.config).some((k) => k in BASE) ? deps.config : {});
    this.cfg = { ...BASE, ...over };
    this.rng = deps.rng || fallbackRng();
    this.st = null; this.vital = 1; this._seen = new Set(); this._pain = {}; this._env = null;
    this.who = 'Takeshi Moriyama'; this.actorId = 'takeshi'; this._emitting = 0;
  }

  // ---------------------------------------------------------------- infrastructure
  _u(...k) { return this.rng.u('body', ...k); }
  _n(mu, sd, ...k) { return this.rng.normal ? this.rng.normal(mu, sd, 'body', ...k) : mu; }
  _hub(name) { return safe(() => this.deps.hub?.get?.(name)); }
  _mind() { return safe(() => this.deps.mindView?.()) || {}; }
  age(t) { return ageAt(t, this.who, this.deps.calendar); }
  ageFx(t) { return ageEffects(this.age(t), this.cfg.agingScale); }
  _emit(type, f = {}) {
    const ev = { type, t: r3(this.st.lastT), actors: [this.actorId], causes: [], perceived: true, ...f };
    ev.effects = { ...(ev.effects || {}), src: 'body' };   // core/events keeps only its own keys: the marker lives in effects
    if (ev.line && !/^(\[|· )/.test(ev.line)) ev.line = `[health] ${ev.line}`;
    let id = null;
    this._emitting = (this._emitting || 0) + 1;   // core/events calls subscribers synchronously, before returning the id
    try { id = this.deps.events?.emit?.(ev); } catch { /* the event store must never break the body */ } finally { this._emitting--; }
    if (id == null) id = `body-${++this.st.seq}`;
    this._markSeen(id);
    return id;
  }
  _markSeen(id) { if (id == null) return; this._seen.add(id); this.st.seen.push(id); if (this.st.seen.length > this.cfg.keepSeen) this._seen.delete(this.st.seen.shift()); }
  _archive(kind, obj) { try { this.deps.store?.append?.('body-' + kind, obj); } catch { /* ignore */ } }
  _trim(arr, n, kind) { while (arr.length > n) this._archive(kind, arr.shift()); }

  // ---------------------------------------------------------------- persistence
  migrate(old) {
    const s = old && typeof old === 'object' ? JSON.parse(JSON.stringify(old)) : null;
    if (!s) return null;
    if (!s.schema) s.schema = 1;
    // schema 1 is current; future migrations go here, idempotently
    s.seen ||= []; s.days ||= []; s.conds ||= []; s.meds ||= []; s.history ||= { conds: [], vitalFloor: [], counts: {} };
    s.history.counts ||= {}; s.lasting ||= { scars: [], flags: [], fitnessPenalty: 0, fears: [] };
    s.care ||= {}; s.care.episodes ||= []; s.care.followUps ||= []; s.care.sickCalls ||= {}; s.diagnosed ||= {};
    return s;
  }
  load(saved, ctx = {}) {
    const m = this._mind();
    this.who = m.identity?.name || ctx.mind?.identity?.name || this.who;
    const s = this.migrate(saved);
    if (s) this.st = s; else this.st = this._seed(ctx, m);
    this._seen = new Set(this.st.seen);
    this._pain = this.st.painCache ? { ...this.st.painCache } : this._computePain(null);  // restart resumes the exact pain state
    this.vital = this._vitalRaw();
  }
  serialize() { return this.st; }

  /** Seed from the real saved mind: consistent with it (identity, background, likes, his log), never contradicting it. */
  /**
   * His sleep as he has been living it (identity: bedtime, wake on workdays / days off; the log's nights ≈ 6.8 h before
   * a shift, ≈ 9 h on a day off): seven baseline nights behind him, so the debt starts at his normal level instead of
   * from an empty week; and if he is asleep right now, tonight's night already began at his bedtime.
   */
  _seedSleep(t, id, ctx, energy) {
    const bed = num(id.bedtime, 23), wakeW = num(id.wakeWork, 5.9), wakeO = num(id.wakeOff, 8);
    const { daysOff } = this._shift(), eff = 0.92, nights = [];
    const day0 = Math.floor(t / 24) + 1;
    for (let k = 7; k >= 1; k--) {
      const d = day0 - k, next = d + 1, wake = daysOff.includes(next % 7) ? wakeO : wakeW;   // the night before day `next`
      const startT = (d - 1) * 24 + bed, endT = (next - 1) * 24 + wake;
      if (endT > t) continue;
      const inBed = endT - startT;
      nights.push({ day: d, startT: r3(startT), endT: r3(endT), inBedH: r2(inBed), sleptH: r2(inBed * eff), need: this.cfg.sleepNeedH, quality: 0.8, wakings: 2, debtH: 0, causes: [{ cond: 'seededFromRoutine' }], seeded: true });
    }
    const sl = { S: clamp(0.35 + (1 - energy) * 0.4, 0, 1), night: null, lastWakeT: nights.length ? nights[nights.length - 1].endT : t - 8, debtH: 0, nights, lastQuality: 0.8, napToday: 0 };
    let d = 0; for (const n of nights) d += n.sleptH < n.need ? n.need - n.sleptH : -0.8 * (n.sleptH - n.need);
    sl.debtH = r2(clamp(d, 0, this.cfg.sleepDebtMax));
    const a = ctx.activity || {}, h = ((t % 24) + 24) % 24;
    if (a.kind === 'sleep' && (a.state === 'indoors' || a.state === 'activity')) {
      const startT = h >= bed ? t - (h - bed) : t - (h + 24 - bed);
      const inBed = clamp(t - startT, 0, 12);
      sl.night = { startT: r3(t - inBed), latEndT: t - inBed + 0.25, nap: false, inBedH: r2(inBed), sleptH: r2(Math.max(0, inBed - 0.25) * eff), effSum: eff * 10, effN: 10, painMax: 0, heatMax: 18, factors: { seededFromRoutine: true } };
    }
    return sl;
  }

  _seed(ctx, m) {
    const t = num(ctx.t, num(m.lastT, 0)), id = m.identity || {}, likes = (id.likes || []).join(' ').toLowerCase();
    const smoker = /cigarette|smok|tobacco/.test(likes);
    const burnout = /burn(ed|t)? ?out|relentless pace/i.test(id.background || '');
    const energy = num(ctx.needs?.energy ?? m.needs?.energy, 0.6);
    const st = {
      schema: SCHEMA, seq: 0, lastT: t, lastHour: Math.floor(t), lastDay: Math.floor(t / 24) + 1,
      seeded: { t, from: 'mind', smoker, burnout, notes: [] },
      traits: { smoker, burnout, heightCm: this.cfg.heightCm },
      sleep: this._seedSleep(t, id, ctx, energy),
      intake: { caffeineMg: 0, caff15Mg: 0, alcoholG: 0, drinkPeakG: 0, drinkCauses: [], satiety: 0.5, hydration: 0.75, pending: null, explicitT: -1,
        today: this._blankDay(), q: 0.62 },
      weightKg: this.cfg.startWeightKg, fitness: 0.5,
      today: { steps: 0, standH: 0, walkMin: 0, workH: 0, liftU: 0, stretchMin: 0, homeSlots: [0, 0, 0], meals: [0, 0, 0], vitalMin: 1, painMax: 0, feverMax: 36.6, restH: 0 },
      loads: { backF: 0.9, wet: 0, heat: 0, feet: 0, shoulders: 0, acclim: 0 },
      chronic: {},
      conds: [], meds: [], medDay: { day: 0, counts: {} },
      haz: { cold: 0, flu: 0, fall: 0, burn: 0, cut: 0, customers: 0, community: 0, close: {} , walkCauses: null },
      sick: {}, chat: null, walking: false,
      immunity: { coldUntil: -1, fluSeasonHad: null, fluShot: null },
      care: { inpatient: null, rescue: null, episodes: [], followUps: [], rehab: null, sickCalls: {}, lastClinicT: -1e9, restUntil: -1, pending: {} },
      diagnosed: {},
      lasting: { scars: [], flags: [], fitnessPenalty: 0, fears: [] },
      history: { conds: [], vitalFloor: [], counts: {}, notes: [] },
      days: [], seen: [],
    };
    // chronic seeds — each one supported by his own log (scratchpad/live/log.txt, 2026-12-28 copy):
    //   lower back: "My back is stiff from standing eight hours" (Tue 16:00), "My back aches a bit, but the routine kept me steady"
    //   shoulders:  "feeling the ache in my shoulders from the long shift", "my shoulders ached" (33 mentions)
    //   legs / feet (310 / 76 mentions) are post-shift tiredness, not chronic: they come from the standing-load mechanics
    st.chronic.lowerBack = { level: 1.5, kind: 'stiffness', since: 'before genesis', cause: 'years of standing shifts at the counter',
      evidence: ['log: "My back is stiff from standing eight hours"', 'log: "My back aches a bit, but the routine kept me steady"'] };
    for (const r of SIDES('shoulder')) st.chronic[r] = { level: 0.8, kind: 'tension', since: 'before genesis', cause: 'long shifts carrying bowls',
      evidence: ['log: "feeling the ache in my shoulders from the long shift"'] };
    if (burnout) st.history.notes.push({ kind: 'burnout', when: 'before he came to the town', source: 'identity.background', text: 'three decades of corporate pace, burned out, a year of recovery' });
    if (smoker) st.history.notes.push({ kind: 'smoker', source: 'identity.likes', text: 'hand-rolled cigarettes' });
    this.st = st;
    return st;
  }
  _blankDay() { return { kcal: 0, salt: 0, veg: 0, protein: 0, alcohol: 0, caffeine: 0, meals: 0, items: [] }; }

  // ---------------------------------------------------------------- tick
  tick(ctx) {
    if (!this.st) this.load(null, ctx);
    const t = num(ctx.t, this.st.lastT);
    let gap = t - this.st.lastT;
    if (!(gap > 0)) { this._afterUpdate(ctx); return; }
    if (gap > this.cfg.maxCatchUpH) { this.st.lastT = t - this.cfg.maxCatchUpH; gap = this.cfg.maxCatchUpH; }
    const steps = Math.max(1, Math.ceil(gap / this.cfg.substepH));
    const dh = gap / steps;
    for (let i = 0; i < steps; i++) {
      const tt = this.st.lastT + dh;
      const sub = steps === 1 ? ctx : { ...ctx, t: tt };
      this._step(sub, dh);
    }
    this._afterUpdate(ctx);
  }

  _step(ctx, dh) {
    const st = this.st, t = ctx.t;
    st.lastT = t;
    const env = (this._env = readEnv(ctx, this.deps, st));
    if (st.care.inpatient) { env.inpatient = true; env.atWork = false; env.walking = false; env.riding = false; env.atHome = false; env.indoors = true; env.feltC = 24; env.kind = 'hospital'; }
    // hour and day boundaries first (the processes of the hour/day that just ended)
    const hourIdx = Math.floor(t), day = Math.floor(t / 24) + 1;
    while (st.lastHour < hourIdx) { this._hourly(st.lastHour, ctx, env); st.lastHour++; }
    while (st.lastDay < day) { this._daily(st.lastDay, ctx, env); st.lastDay++; }
    const fx = this.ageFx(t);
    this._sleepStep(ctx, env, dh, fx);
    this._intakeStep(env, dh);
    this._activityStep(env, dh, fx);
    this._exposureStep(env, dh, fx);
    this._heatStep(ctx, env, dh, fx);
    this._condStep(ctx, env, dh, fx);
    this._medStep(t);
    this._rescueStep(ctx, env);
    this._inpatientStep(ctx, env, dh);
    this._pain = this._computePain(env);
    st.painCache = this._pain;
    this._enforceFloor(ctx, env);
    const T = this.temperature();
    st.today.vitalMin = Math.min(st.today.vitalMin, this.vital);
    st.today.feverMax = Math.max(st.today.feverMax, T);
    st.today.painMax = Math.max(st.today.painMax, this._pain._max || 0);
  }

  _afterUpdate(ctx) {
    // the invariant holds after EVERY update, including event-driven ones
    this._enforceFloor(ctx, this._env || readEnv({ ...ctx, t: this.st.lastT }, this.deps, this.st));
  }

  // ---------------------------------------------------------------- sleep
  _sleepStep(ctx, env, dh, fx) {
    const sl = this.st.sleep, t = ctx.t;
    const napping = !env.asleep && env.atHome && /nap/i.test(String(ctx.activity?.note || ctx.activity?.intent || '')) && env.hour > 9 && env.hour < 20;
    const asleepNow = env.asleep || napping || (env.inpatient && (env.hour >= 21.5 || env.hour < 6));
    if (asleepNow && !sl.night) this._sleepStart(ctx, env, napping);
    if (!asleepNow && sl.night) this._sleepEnd(ctx, env);
    if (sl.night) {
      const n = sl.night; n.inBedH += dh;
      if (t >= n.latEndT) {
        const pain = this._pain._max || 0, alc = this.st.intake.alcoholG, caff = this.st.intake.caffeineMg;
        let eff = fx.sleepEfficiency * (1 - 0.035 * Math.max(0, pain - 1)) * (alc > 10 ? 0.85 : 1) * (caff > 60 ? 0.9 : 1)
          * (env.feltC > 26 ? 1 - 0.045 * (env.feltC - 26) : 1) * (1 - 0.3 * env.noise) * (1 - 0.18 * Math.max(0, env.stress - 0.3))
          * (env.rain && !env.storm ? 1.03 : 1) * (env.inpatient ? 0.85 : 1) * (this.temperature() > 38 ? 0.8 : 1);
        eff = clamp(eff, 0.35, 0.98);
        n.sleptH += dh * eff; n.effSum += eff * dh; n.effN += dh;
        sl.S *= Math.exp(-(dh * eff) / this.cfg.sleepTauSleepH);
        if (pain > n.painMax) n.painMax = pain;
        if (env.feltC > n.heatMax) n.heatMax = env.feltC;
      }
    } else {
      sl.S += (1 - sl.S) * (1 - Math.exp(-dh / this.cfg.sleepTauWakeH));
      // a night with no sleep at all still costs a night
      if (t - sl.lastWakeT > 30) { sl.lastWakeT += 24; sl.nights.push({ day: dateOf(t).day, endT: r3(t), missed: true, sleptH: 0, need: r2(this._sleepNeed()) }); this._trim(sl.nights, this.cfg.keepNights, 'nights'); this._recomputeDebt(t); }
    }
  }
  /** Sleep debt = the last seven days' shortfall against need (surplus repays 80%), never below zero. */
  _recomputeDebt(t) {
    let d = 0;
    for (const n of this.st.sleep.nights) {
      if (!(n.endT > t - 7 * 24)) continue;
      if (n.nap) d -= 0.8 * n.sleptH;
      else { const need = num(n.need, this.cfg.sleepNeedH); d += n.sleptH < need ? need - n.sleptH : -0.8 * (n.sleptH - need); }
    }
    this.st.sleep.debtH = r2(clamp(d, 0, this.cfg.sleepDebtMax));
    return this.st.sleep.debtH;
  }
  _sleepNeed() {
    const sev = this.st.conds.reduce((a, c) => a + (CONDS[c.id]?.type === 'infection' ? c.sev : 0), 0);
    return this.cfg.sleepNeedH * (1 + 0.5 * clamp(sev, 0, 1) + (this.st.care.inpatient ? 0.1 : 0));
  }
  _sleepStart(ctx, env, nap) {
    const ix = this.st.intake, pain = this._pain._max || 0;
    const latency = clamp(0.2 + ix.caff15Mg * 0.004 + Math.max(0, pain - 2) * 0.06 + Math.max(0, env.stress - 0.3) * 0.5 - this.st.sleep.S * 0.25, 0.05, 1.5);
    this.st.sleep.night = { startT: r3(ctx.t), latEndT: ctx.t + latency, nap: !!nap, inBedH: 0, sleptH: 0, effSum: 0, effN: 0, painMax: pain, heatMax: env.feltC,
      factors: { caffeineAfter15Mg: Math.round(ix.caff15Mg), alcoholG: Math.round(ix.alcoholG), feltC: r2(env.feltC), noise: r2(env.noise), stress: r2(env.stress), rain: env.rain, painAtBed: r2(pain), hospital: !!env.inpatient } };
  }
  _sleepEnd(ctx, env) {
    const sl = this.st.sleep, n = sl.night, fx = this.ageFx(ctx.t); sl.night = null;
    if (n.inBedH < 0.25) return;
    const quality = n.effN > 0 ? n.effSum / n.effN : 0.5;
    const isNap = n.nap || (n.inBedH < 3 && dateOf(n.startT).hour > 9 && dateOf(n.startT).hour < 20);
    if (isNap) {
      sl.napToday += n.sleptH;
      sl.nights.push({ day: dateOf(n.startT).day, startT: n.startT, endT: r3(ctx.t), nap: true, sleptH: r2(n.sleptH) }); this._trim(sl.nights, this.cfg.keepNights, 'nights');
      this._recomputeDebt(ctx.t); return;
    }
    const f = n.factors;
    const extra = (f.alcoholG > 20 ? 1 : 0) + (n.painMax > 3 ? 1 : 0) + (n.heatMax > 27 ? 1 : 0) + f.noise * 2 + (f.caffeineAfter15Mg > 60 ? 0.5 : 0);
    const wakings = Math.max(0, Math.round(fx.wakingsBase + extra + this._n(0, 0.5, 'wakings', Math.floor(n.startT))));
    const need = this._sleepNeed(), slept = n.sleptH;
    sl.lastWakeT = ctx.t; sl.lastQuality = quality;
    const causes = [];
    if (f.caffeineAfter15Mg > 50) causes.push({ cond: 'caffeineAfter15', value: f.caffeineAfter15Mg });
    if (f.alcoholG > 10) causes.push({ cond: 'alcoholAtBed', value: f.alcoholG });
    if (n.heatMax > 26) causes.push({ cond: 'heat', value: r2(n.heatMax) });
    if (f.noise > 0.2) causes.push({ cond: 'noise', value: f.noise });
    if (n.painMax > 2) causes.push({ cond: 'pain', value: r2(n.painMax) });
    if (f.stress > 0.5) causes.push({ cond: 'stress', value: f.stress });
    if (f.hospital) causes.push({ cond: 'hospitalWard' });
    const night = { day: dateOf(n.startT).day, startT: n.startT, endT: r3(ctx.t), inBedH: r2(n.inBedH), sleptH: r2(slept), need: r2(need), quality: r2(quality), wakings, debtH: 0, causes };
    sl.nights.push(night); this._trim(sl.nights, this.cfg.keepNights, 'nights');
    night.debtH = this._recomputeDebt(ctx.t);
    this._emit('slept', { perceived: 'partial', causes, effects: { sleptH: night.sleptH, quality: night.quality, wakings, debtH: night.debtH }, text: `slept ${night.sleptH} h (quality ${night.quality}, woke ${wakings}×)` });
    // a hangover is caused by last night's drinking
    const ix = this.st.intake;
    if (ix.drinkPeakG >= this.cfg.hangoverFromG && !this._has('hangover')) {
      const sev = clamp((ix.drinkPeakG - 30) / 110, 0.08, 0.6);
      this._addCond('hangover', { sev, phase: 'recovering', causes: [...ix.drinkCauses.slice(-4), { cond: 'alcoholPeakG', value: Math.round(ix.drinkPeakG) }], line: `hangover after ~${Math.round(ix.drinkPeakG)} g of alcohol last night` });
    }
    ix.drinkPeakG = 0; ix.drinkCauses = [];
  }

  // ---------------------------------------------------------------- intake
  _intakeStep(env, dh) {
    const ix = this.st.intake, c = this.cfg;
    ix.caffeineMg *= Math.pow(0.5, dh / c.caffeineHalfLifeH);
    ix.caff15Mg *= Math.pow(0.5, dh / c.caffeineHalfLifeH);
    ix.alcoholG = Math.max(0, ix.alcoholG - c.alcoholElimGph * dh);
    ix.satiety = clamp(ix.satiety - 0.17 * dh, 0, 1.3);
    // hydration: baseline loss, sweat in heat, alcohol diuresis, illness; he drinks at home, at work, in cafés
    let loss = 0.035 + Math.max(0, env.feltC - 25) * 0.008 * (env.walking || env.atWork ? 1.4 : 1) + ix.alcoholG * 0.0015;
    for (const k of this.st.conds) loss += (CONDS[k.id]?.dehydrates || 0) * k.sev;
    // he drinks to thirst where there is something to drink: access × how thirsty (work: less so in the lunch rush)
    const rush = env.atWork && env.hour >= 11.4 && env.hour < 13.6;
    const access = env.inpatient ? 1 : env.asleep ? 0 : env.atHome ? (this._has('gastro') ? 0.6 : 1) : env.atWork ? (rush ? 0.3 : 0.7)
      : env.kind === 'cafe' || env.kind === 'eat' ? 1 : env.indoors ? 0.5 : 0.2;   // outdoors: a vending machine, now and then
    const gain = access * (0.03 + 1.1 * clamp(0.78 - ix.hydration, 0, 0.78));
    ix.hydration = clamp(ix.hydration + (gain - loss) * dh, 0, 1);
    if (env.inpatient) ix.hydration = Math.max(ix.hydration, 0.7);  // IV fluids
    if (env.hour >= 15 && env.hour < 15 + dh && ix.caff15Mg > 0) ix.caff15Mg = 0; // the after-15:00 counter restarts each afternoon
  }

  _ingest(n, ctx, causeId, inferred) {
    const ix = this.st.intake, d = ix.today, t = ctx.t, h = dateOf(t).hour;
    d.kcal += num(n.kcal); d.salt += num(n.salt); d.veg += num(n.veg); d.protein += num(n.protein); d.alcohol += num(n.alcohol); d.caffeine += num(n.caffeine);
    if (num(n.kcal) > 150) { d.meals++; const slot = h < 10.5 ? 0 : h < 16 ? 1 : 2; this.st.today.meals[slot] = 1; }
    if (d.items.length < 12) d.items.push({ t: r2(t), what: n.what || null, kcal: Math.round(num(n.kcal)), inferred: !!inferred });
    ix.satiety = clamp(ix.satiety + num(n.kcal) / 900, 0, 1.3);
    ix.hydration = clamp(ix.hydration + (num(n.kcal) > 150 ? 0.12 : 0) + num(n.ml) / 1500, 0, 1);
    if (n.caffeine) { ix.caffeineMg += n.caffeine; if (h >= 15) ix.caff15Mg += n.caffeine; }
    if (n.alcohol) {
      ix.alcoholG += n.alcohol;
      ix.drinkPeakG += n.alcohol;                 // the session's total since he last woke
      if (causeId) ix.drinkCauses.push(causeId);
    }
    // nutrition quality affects everything slowly (computed daily); a meal out in norovirus season carries a little risk
    if (n.out && num(n.kcal) > 150) {
      const m = dateOf(t).m, s = this._susc('gastro', ctx);
      const p = 1 - Math.exp(-this.cfg.noroPerMealOut * NORO_SEASON[m] * s.mul);
      if (!this._has('gastro') && this._u('noro', causeId || Math.floor(t * 60)) < p)
        this._infect('gastro', ctx, [causeId, { cond: 'mealOut', value: n.place || n.what }, { cond: 'season', value: MONTHS[m] }, ...s.causes].filter(Boolean), { incubH: [24, 48] });
    }
  }

  _mealProfile(kind, place, hour) {
    const p = String(place || '');
    if (kind === 'cafe') return { ...MEALS.cafe, caffeine: /matcha/i.test(p) ? this.cfg.matchaMg : this.cfg.coffeeMg, what: 'coffee' };
    if (/ramen/i.test(p)) return { ...MEALS.ramen, what: 'ramen' };
    if (/izakaya/i.test(p)) return hour >= 17 ? { ...MEALS.izakaya, what: 'izakaya dinner with drinks' } : { ...MEALS.eat, what: 'izakaya lunch' };
    if (/pan|bakery|mugi/i.test(p)) return { ...MEALS.bakery, what: 'bread' };
    if (/sakana|sushi|fish/i.test(p)) return { ...MEALS.fish, what: 'fish' };
    if (kind === 'yatai') return { ...MEALS.yatai, what: 'street food' };
    if (kind === 'kiosk') return { ...MEALS.kiosk, what: 'a snack' };
    return { ...MEALS.eat, what: 'a meal out' };
  }

  // ---------------------------------------------------------------- activity: steps, standing, loads
  /** Game hours of travel → real-equivalent hours of exposure (see config: travel exposure). */
  _travelX(mode) {
    const c = this.cfg, shown = mode === 'tram' ? c.tramShownMS : c.walkShownMS, real = mode === 'tram' ? c.tramRealMS : c.walkRealMS;
    return shown / c.gameMinPerRealS * c.livedScale / (real * 60); // ≈ 0.037 on foot, 0.025 on the tram
  }

  _activityStep(env, dh, fx) {
    const td = this.st.today, L = this.st.loads;
    const wdh = env.walking ? dh * this._travelX('walk') : 0; // real-equivalent hours on foot this step
    if (env.walking) { td.steps += wdh * 60 * 100; td.walkMin += wdh * 60; }
    else if (env.atWork) { td.steps += dh * 600; td.standH += dh; td.workH += dh; td.liftU += env.hour < 11 ? dh : dh * 0.3; }
    else if (LEISURE_WALK.has(env.kind)) td.steps += dh * 1500;
    else if (env.atHome && !env.asleep) { td.steps += dh * 250; td.homeSlots[env.hour < 10.5 ? 0 : env.hour < 16 ? 1 : 2] += dh; }
    else if (!env.riding && !env.asleep) td.steps += dh * 200;
    if (env.atHome || env.inpatient || env.asleep) td.restH += dh;
    const standing = env.atWork || STANDING.has(env.kind) || env.walking;
    if (standing) { L.feet += (env.walking && !env.atWork && !STANDING.has(env.kind) ? wdh : dh) * 0.38 / fx.enduranceMul; }
    else if (SITTING.has(env.kind) || env.asleep || env.inpatient) L.feet = Math.max(0, L.feet - dh * 0.55);
    else L.feet = Math.max(0, L.feet - dh * 0.15);
    L.feet = Math.min(L.feet, 5);
    if (env.atWork) L.shoulders = Math.min(3, L.shoulders + dh * 0.12); else L.shoulders = Math.max(0, L.shoulders - dh * 0.25);
    L.wet = env.rain ? 1 : L.wet * Math.exp(-dh / 2);
    // falls: hazard accumulates while walking; decided where the walk ends
    if (env.walking) {
      const f = this.fatigue(), legPain = this._legPain();
      const mul = (1 + 3 * L.wet) * (env.dark ? 1.8 : 1) * (1 + 2 * f) * (env.hurry ? 2 : 1) * fx.fallRiskMul * (1 + 0.03 * this.st.intake.alcoholG)
        * (1 + 0.08 * legPain) * (this._flag('ankleInstability') ? 1.5 : 1) * (this._medActive('coldRemedy') ? 1.2 : 1);
      this.st.haz.fall += this.cfg.fallPerWalkMin * 60 * wdh * mul;
      const w = this.st.haz.walkCauses ||= { wet: 0, dark: false, fatigue: 0, hurry: false, alcoholG: 0 };
      w.wet = Math.max(w.wet, L.wet); w.dark ||= env.dark; w.fatigue = Math.max(w.fatigue, f); w.hurry ||= env.hurry; w.alcoholG = Math.max(w.alcoholG, this.st.intake.alcoholG);
      this.st.walking = true;
    } else if (this.st.walking) {
      this.st.walking = false; this._decideFall({ t: env.t }, env);
    }
    // burns and cuts at the counter: fatigue × rush
    if (env.atWork) {
      const h = env.hour, rush = h >= 11.4 && h < 13.6 ? 1 : h >= 11 && h < 14.5 ? 0.5 : 0.15, f = this.fatigue();
      const hang = this._sevOf('hangover');
      const mul = (1 + 2 * rush) * (1 + 2 * f) * (1 + 1.5 * hang) * (this._medActive('coldRemedy') ? 1.3 : 1);
      this.st.haz.burn += this.cfg.burnPerWorkMin * 60 * dh * mul;
      this.st.haz.cut += this.cfg.cutPerWorkMin * 60 * dh * mul;
      this.st.haz.rushMax = Math.max(this.st.haz.rushMax || 0, rush); this.st.haz.fatMax = Math.max(this.st.haz.fatMax || 0, f);
    }
  }

  _decideFall(ctx, env) {
    const hz = this.st.haz, w = hz.walkCauses || {}; const p = 1 - Math.exp(-hz.fall);
    hz.fall = 0; hz.walkCauses = null;
    if (!(p > 0)) return;
    const key = Math.floor(ctx.t * 60);
    if (this._u('fall', key) >= p) return;
    const causes = [{ cond: 'walking' }];
    if (w.wet > 0.3) causes.push({ cond: 'wetPavement', value: r2(w.wet) });
    if (w.dark) causes.push({ cond: 'dark' });
    if (w.fatigue > 0.4) causes.push({ cond: 'fatigue', value: r2(w.fatigue) });
    if (w.hurry) causes.push({ cond: 'hurrying' });
    if (w.alcoholG > 10) causes.push({ cond: 'alcohol', value: Math.round(w.alcoholG) });
    const fx = this.ageFx(ctx.t);
    const sev = clamp(Math.abs(this._n(0.18, 0.14, 'fallSev', key)) * (0.85 + 0.15 * fx.fallRiskMul) + 0.08 * w.wet + (w.hurry ? 0.08 : 0), 0.03, 0.9);
    const fid = this._emit('fall', { place: env.place, causes, perceived: true, effects: { severity: r2(sev) }, text: `slipped and fell (${causes.map((c) => c.cond).join(', ')})`, line: `· ${this.who} slips and falls${w.wet > 0.3 ? ' on the wet pavement' : ''}` });
    const side = this._u('fallSide', key) < 0.5 ? 'L' : 'R';
    this._addCond('bruise', { region: 'hip' + side, sev: clamp(sev * 0.8, 0.05, 0.5), causes: [fid] });
    this._addCond('abrasion', { region: 'hand' + side, sev: clamp(sev * 0.6, 0.05, 0.4), causes: [fid] });
    if (sev > 0.3) {
      if (this._u('fallKind', key) < 0.6) this._addCond('sprain', { region: 'ankle' + (side === 'L' ? 'R' : 'L'), sev: clamp(0.25 + sev * 0.5, 0.2, 0.7), causes: [fid], line: 'twisted an ankle in the fall' });
      else if (sev < 0.55) this._addCond('sprain', { region: 'hand' + side, sev: clamp(0.2 + sev * 0.4, 0.2, 0.6), causes: [fid], line: 'sprained a wrist breaking the fall' });
    }
    if (sev > 0.55) this._addCond('fracture', { region: 'hand' + side, sev: clamp(0.45 + (sev - 0.55), 0.45, 0.85), causes: [fid], what: 'wrist', line: 'broke a wrist breaking the fall' });
    if (sev > 0.8) this._addCond('concussion', { sev: clamp((sev - 0.8) * 3, 0.15, 0.6), causes: [fid], line: 'hit his head in the fall' });
    if (w.wet > 0.3 && sev > 0.25) this._trauma('wet pavement in the rain', sev, [fid], 'Wet stone steps and pavement can take my legs out from under me.');
    this._countUp('falls');
  }

  // ---------------------------------------------------------------- exposure → infection
  _customersPerHour(h, t) {
    const viaWork = safe(() => this._hub('work')?.customersPerHour?.(t)) ?? safe(() => this._hub('economy')?.customersPerHour?.(t));
    if (Number.isFinite(viaWork)) return viaWork;
    return h < 11 ? 3 : h < 14.5 ? 22 : h < 17 ? 6 : 14;
  }
  _prevalence(kind, t) {
    const viaWorld = safe(() => this._hub('world')?.prevalence?.(kind, t)) ?? safe(() => this._hub('climate')?.prevalence?.(kind, t));
    if (Number.isFinite(viaWorld)) return viaWorld;
    const c = dateOf(t);
    if (kind === 'cold') return this.cfg.coldPrevalence * COLD_SEASON[c.m];
    if (kind === 'flu') { let d = c.doy - 32; if (d > 182) d -= 365; if (d < -182) d += 365; return 0.0002 + this.cfg.fluPrevalencePeak * Math.exp(-0.5 * (d / 18) ** 2); }
    return 0;
  }
  _exposureStep(env, dh, fx) {
    if (env.inpatient) return;
    const hz = this.st.haz, t = env.t;
    let contacts = 0, community = 0;
    if (env.atWork) contacts = this._customersPerHour(env.hour, t) * dh;
    else if (env.stateA === 'riding' && !env.riding) community = 14 * dh * this._travelX('tram'); // the tram (real-equivalent ride)
    else if (['eat', 'cafe', 'shop', 'yatai', 'kiosk', 'square'].includes(env.kind)) community = 7 * dh;
    else if (env.walking) community = 3 * dh * this._travelX('walk');
    const all = contacts + community;
    if (all > 0) {
      hz.cold += all * this._prevalence('cold', t) * this.cfg.coldBetaContact;
      hz.flu += all * this._prevalence('flu', t) * this.cfg.fluBetaContact;
      hz.customers += contacts; hz.community += community;
    }
    // close contact: a sick coworker on the same shift, or a conversation with someone who is ill
    for (const [pid, s] of Object.entries(this.st.sick)) {
      if (s.until < t) { delete this.st.sick[pid]; continue; }
      const close = (env.atWork && s.coworker) || (this.st.chat && String(this.st.chat.id) === pid);
      if (!close) continue;
      const kind = s.cond === 'flu' ? 'flu' : s.cond === 'gastro' ? 'gastro' : 'cold';
      if (kind === 'gastro') { hz.gastroClose = (hz.gastroClose || 0) + dh * 0.01; }
      else hz[kind] += dh * (kind === 'flu' ? this.cfg.fluBetaCloseH : this.cfg.coldBetaCloseH);
      hz.close[pid] = { ev: s.ev, name: s.name, kind, h: r2((hz.close[pid]?.h || 0) + dh) };
    }
  }

  /** Susceptibility for a disease right now: the multiplier and its causes (sleep, stress, cold weather, nutrition, age…). */
  _susc(kind, ctx) {
    const st = this.st, t = ctx.t, fx = this.ageFx(t), env = this._env || readEnv(ctx, this.deps, st), causes = [];
    let mul = fx.immuneMul;
    const debt = st.sleep.debtH, short = st.sleep.nights.slice(-4).filter((n) => !n.nap && (n.missed || n.sleptH < 5)).length;
    const sleepMul = 1 + 0.06 * Math.max(0, Math.min(debt, 15) - 3) + 0.3 * short;
    if (sleepMul > 1.2) causes.push({ cond: 'sleepDebt', value: r2(debt), shortNights: short });
    const stressMul = 1 + 0.9 * Math.max(0, env.stress - 0.3);
    if (stressMul > 1.15) causes.push({ cond: 'stress', value: r2(env.stress) });
    const q = st.intake.q, nutMul = clamp(1 + (0.65 - q) * 0.9, 0.85, 1.4);
    if (nutMul > 1.1) causes.push({ cond: 'poorNutrition', value: r2(q) });
    let coldMul = 1;
    if (kind !== 'gastro') { coldMul = env.tempC < 3 ? 1.3 : env.tempC < 8 ? 1.15 : 1; if (coldMul > 1) causes.push({ cond: 'coldWeather', value: r2(env.tempC) }); }
    mul *= sleepMul * stressMul * nutMul * coldMul;
    const cigs = st.days.slice(-7).reduce((a, d) => a + (d.cigs || 0), 0) / 7;
    if ((st.traits.smoker || cigs > 0.5) && kind !== 'gastro') { const k = cigs > 0.5 ? clamp(1 + 0.03 * cigs, 1.1, 1.6) : kind === 'flu' ? 1.25 : 1.3; mul *= k; causes.push({ cond: 'smoker', value: r2(cigs) }); }
    if (this._flag('lungWeak') && kind !== 'gastro') { mul *= 1.3; causes.push({ cond: 'afterPneumonia' }); }
    if (kind === 'cold' && st.immunity.coldUntil > t) mul *= 0.15;
    if (kind === 'flu') {
      const season = this._fluSeason(t);
      if (st.immunity.fluSeasonHad === season) mul *= 0.05;
      if (st.immunity.fluShot && st.immunity.fluShot.season === season && t > st.immunity.fluShot.t + 14 * 24) { mul *= 0.5; causes.push({ cond: 'fluShot', value: 'protects' }); }
    }
    if (this._has(kind)) mul = 0;
    return { mul, causes };
  }
  _fluSeason(t) { const c = dateOf(t); return c.m >= 7 ? c.y : c.y - 1; }

  _hourly(hourIdx, ctx, env) {
    const hz = this.st.haz, t = hourIdx + 1;
    for (const kind of ['cold', 'flu']) {
      const lam = hz[kind]; hz[kind] = 0;
      if (!(lam > 0)) continue;
      const s = this._susc(kind, { ...ctx, t });
      const p = 1 - Math.exp(-lam * s.mul);
      if (p > 0 && this._u(kind, 'exposure', hourIdx) < p) {
        const causes = [];
        if (hz.customers > 0) causes.push({ cond: 'customersServed', value: Math.round(hz.customers) });
        if (hz.community > 0) causes.push({ cond: 'crowdContacts', value: Math.round(hz.community) });
        for (const c of Object.values(hz.close)) if (c.kind === kind) { if (c.ev) causes.push(c.ev); causes.push({ cond: 'closeContact', value: c.name, hours: c.h }); }
        causes.push({ cond: 'season', value: MONTHS[dateOf(t).m], prevalence: r3(this._prevalence(kind, t)) });
        this._infect(kind, { ...ctx, t }, [...causes, ...s.causes]);
      }
    }
    if (hz.gastroClose > 0) {
      const p = 1 - Math.exp(-hz.gastroClose * this._susc('gastro', ctx).mul); const cl = Object.values(hz.close).find((c) => c.kind === 'gastro');
      if (this._u('gastro', 'close', hourIdx) < p) this._infect('gastro', ctx, [cl?.ev, { cond: 'closeContact', value: cl?.name }].filter(Boolean));
      hz.gastroClose = 0;
    }
    hz.customers = 0; hz.community = 0; hz.close = {};
    // burns / cuts decided per hour on shift
    for (const kind of ['burn', 'cut']) {
      const lam = hz[kind]; hz[kind] = 0;
      if (!(lam > 0)) continue;
      if (this._u(kind, 'work', hourIdx) < 1 - Math.exp(-lam)) {
        const f = hz.fatMax || 0, rush = hz.rushMax || 0;
        const sev = clamp(0.03 + Math.abs(this._n(0, kind === 'burn' ? 0.08 : 0.07, kind, 'sev', hourIdx)) * (1 + f), 0.02, 0.6);
        const causes = [{ cond: 'atWork', value: this._workName() }];
        if (rush > 0.4) causes.push({ cond: 'lunchRush' });
        if (f > 0.4) causes.push({ cond: 'fatigue', value: r2(f) });
        if (this._has('hangover')) causes.push({ cond: 'hungover' });
        const region = this._u(kind, 'side', hourIdx) < 0.62 ? 'handL' : 'handR';
        const what = kind === 'burn' ? (sev > 0.2 ? 'scalded by broth' : 'a hot bowl') : (sev > 0.15 ? 'a deep cut from a knife' : 'a nick on a broken dish');
        this._addCond(kind, { region, sev, causes, what, line: `${kind} at work: ${what}`, visible: `· ${this.who} ${kind === 'burn' ? 'jerks his hand back from the hot broth' : 'cuts his hand at the counter'}` });
      }
    }
    hz.rushMax = 0; hz.fatMax = 0;
  }

  _infect(kind, ctx, causes, opt = {}) {
    if (this._has(kind)) return null;
    const t = ctx.t, def = CONDS[kind];
    const inc = opt.incubH || def.incubH || [24, 48];
    const incub = inc[0] + (inc[1] - inc[0]) * this._u(kind, 'incub', Math.floor(t * 60));
    const infId = this._emit('infected', { perceived: false, causes, effects: { cond: kind, onsetInH: r2(incub) }, text: `infected: ${def.label}` });
    const c = this._addCond(kind, { phase: 'incubating', onsetT: t + incub, causes: [infId], silent: true });
    if (kind === 'cold') this.st.immunity.coldUntil = t + incub + this.cfg.refractoryDays * 24;
    if (kind === 'flu') this.st.immunity.fluSeasonHad = this._fluSeason(t);
    return c;
  }

  // ---------------------------------------------------------------- conditions
  _addCond(id, o = {}) {
    const def = CONDS[id], st = this.st, t = st.lastT, key = `${id}|${Math.floor(t * 60)}|${o.region || ''}|${st.seq + 1}`;
    const lo = def.peak?.[0] ?? 0.3, hi = def.peak?.[1] ?? lo;
    // the peak is modulated by susceptibility for infections (more run down → worse illness)
    let peak = o.sev ?? lo + (hi - lo) * this._u(id, 'peak', key);
    if (def.type === 'infection' && o.sev == null) { const s = this._susc(id === 'pneumonia' || id === 'woundInfection' ? 'cold' : id, { t }); peak = clamp(peak * (0.85 + 0.15 * Math.min(2, s.mul || 1)), 0.05, 0.98); if (def.peak[0] === def.peak[1]) peak = def.peak[0]; }
    const recDays = def.recDays ? def.recDays[0] + (def.recDays[1] - def.recDays[0]) * this._u(id, 'rec', key) : 1;
    const region = o.region || null;
    const phase = o.phase || (def.riseH > 0 ? 'rising' : 'plateau');
    const c = {
      uid: `${id}-${dateOf(t).day}-${++st.seq}`, id, region, what: o.what || null,
      phase, sev: phase === 'incubating' ? 0 : phase === 'rising' ? 0.02 : r3(peak),
      peak: r3(peak), onsetT: r3(o.onsetT ?? t), startT: r3(t), plateauUntil: null, recDays: r2(recDays), causes: o.causes || [],
      tx: {}, workedH: 0, restH: 0, ev: null,
    };
    if (c.phase === 'plateau') c.plateauUntil = t + (def.plateauH || 0);
    if (def.contagious) { c.contagiousFrom = r3(c.onsetT + def.contagious[0]); c.contagiousUntil = r3(c.onsetT + def.contagious[1]); }
    st.conds.push(c);
    if (!o.silent && c.phase !== 'incubating') this._onsetEvent(c, o);
    return c;
  }
  _onsetEvent(c, o = {}) {
    const def = CONDS[c.id], inj = def.type === 'injury';
    c.ev = this._emit(inj ? 'injury' : 'illness', {
      perceived: 'partial', causes: c.causes, place: this._env?.place || null,
      effects: { cond: c.id, uid: c.uid, region: c.region, severity: r2(c.peak || c.sev) },
      text: `${def.label}${c.region ? ` (${c.region})` : ''}`,
      line: o.line ? `${o.line} · sev ${r2(c.peak || c.sev)}` : `${def.label}${c.region ? ` (${c.region})` : ''} begins · sev ${r2(c.peak || c.sev)}`,
    });
    if (o.visible) this._emit('seen', { perceived: true, causes: [c.ev], text: o.visible, line: o.visible });
    this._countUp(c.id);
    return c.ev;
  }
  _has(id) { return this.st.conds.some((c) => c.id === id); }
  _sevOf(id) { let s = 0; for (const c of this.st.conds) if (c.id === id && c.sev > s) s = c.sev; return s; }
  _countUp(k) { const h = this.st.history.counts; h[k] = (h[k] || 0) + 1; }
  _flag(id) { const t = this.st.lastT; return this.st.lasting.flags.some((f) => f.id === id && (f.until == null || f.until > t)); }

  _recMul(c, env, fx) {
    const st = this.st, def = CONDS[c.id];
    let m = fx.recoveryMul * (1 - 0.03 * Math.min(st.sleep.debtH, 10)) * (0.8 + 0.4 * st.intake.q) * (1 - 0.2 * Math.max(0, env.stress - 0.3));
    const resting = env.inpatient || env.atHome || st.care.restUntil > env.t;
    if (resting) m *= 1.3; else if (env.atWork) m *= def.type === 'injury' ? 0.6 : 0.8;
    if (c.tx.antiviral) m *= 1.3;
    if (c.tx.dressed || c.tx.stitched) m *= 1.25;
    if (c.tx.rehab) m *= 1.15;
    if (def.needs === 'immobilise' && !c.tx.immobilised) m *= 0.35;
    if (env.inpatient && def.type === 'injury') m *= 1.1;
    return m;
  }

  _condStep(ctx, env, dh, fx) {
    const st = this.st, t = ctx.t;
    for (let i = 0; i < st.conds.length; i++) {
      const c = st.conds[i], def = CONDS[c.id];
      if (c.id === 'heat') continue;
      if (env.atWork) c.workedH += dh; if (env.atHome || env.inpatient) c.restH += dh;
      if (c.phase === 'incubating') { if (t >= c.onsetT) { c.phase = 'rising'; c.sev = 0.02; this._onsetEvent(c); } continue; }
      if (c.phase === 'rising') {
        const untreatedNeed = def.needs && !c.tx[def.needs === 'antibiotics' ? 'antibiotics' : def.needs === 'surgery' ? 'surgery' : 'immobilised'];
        const rate = c.peak / Math.max(0.5, def.riseH || 1) * (env.atWork && def.type === 'infection' ? 1.2 : 1);
        c.sev = Math.min(c.peak, c.sev + rate * dh);
        if (c.sev >= c.peak - 1e-6) { c.phase = 'plateau'; c.plateauUntil = t + (def.plateauH || 0); }
        if (!untreatedNeed && def.needs && def.needs !== 'immobilise') c.phase = 'recovering';
        continue;
      }
      if (c.phase === 'plateau') {
        const blocked = def.needs === 'antibiotics' ? !c.tx.antibiotics : def.needs === 'surgery' ? !c.tx.surgery : false;
        if (t >= c.plateauUntil && !blocked) { c.phase = 'recovering'; this._escalate(c, ctx, env, fx); }
        continue;
      }
      if (c.phase === 'recovering') {
        const base = Math.max(c.peak, c.sev, 0.05) / (c.recDays * 24);
        c.sev = Math.max(0, c.sev - base * this._recMul(c, env, fx) * dh);
        // re-aggravation: working on a strained back / walking on a sprained ankle slows healing (in _recMul) and keeps pain up
        if (c.sev <= 0.01) { this._resolve(c, ctx, env); st.conds.splice(i, 1); i--; continue; }
      }
      // wound infection: an uncleaned wound, 48 h on, may turn — caused by the wound, modulated by chance
      if (def.infects && !c.tx.cleaned && !c.infChecked && t - c.startT > 48 && c.peak >= 0.12) {
        c.infChecked = true;
        const p = clamp(0.1 * (c.peak / 0.2) * (1 + (0.65 - st.intake.q)), 0, 0.5);
        if (this._u('woundInf', c.uid) < p) this._addCond('woundInfection', { region: c.region, causes: [c.ev, { cond: 'woundNotCleaned' }], line: `the ${CONDS[c.id].label} on ${c.region} became infected` });
      }
    }
  }

  _escalate(c, ctx, env, fx) {
    if (c.id !== 'flu') return;
    const st = this.st;
    let p = 0.03 * fx.complicationMul * (st.traits.smoker ? 1.6 : 1) * (c.workedH > 4 ? 1.8 : 1) * (c.restH < 24 ? 1.5 : 1) * (c.tx.antiviral ? 0.5 : 1) * (this._flag('lungWeak') ? 1.5 : 1) * (1 + 0.05 * Math.min(10, st.sleep.debtH));
    p = clamp(p, 0, 0.6);
    if (this._u('pneumonia', c.uid) < p) {
      const causes = [c.ev, { cond: 'age', value: fx.effectiveAge }];
      if (st.traits.smoker) causes.push({ cond: 'smoker' });
      if (c.workedH > 4) causes.push({ cond: 'workedWhileIll', value: r2(c.workedH) });
      if (c.restH < 24) causes.push({ cond: 'littleRest', value: r2(c.restH) });
      this._addCond('pneumonia', { causes, phase: 'rising', line: 'the flu turned into a chest infection' });
    }
  }

  _resolve(c, ctx, env) {
    const def = CONDS[c.id], st = this.st, lasting = [];
    if (def.scarAt && c.peak >= def.scarAt && c.region) {
      const s = { region: c.region, from: c.id, uid: c.uid, t: r3(ctx.t), what: c.what || def.label }; st.lasting.scars.push(s); lasting.push({ kind: 'scar', ...s });
    }
    if (c.tx.surgery) { const s = { region: c.region || 'abdomen', from: 'surgery', uid: c.uid, t: r3(ctx.t), what: 'a surgical scar' }; st.lasting.scars.push(s); lasting.push({ kind: 'scar', ...s }); }
    if (def.chronicGain && c.region !== null) {
      const regs = this._condRegions(c);
      const rehabbed = (c.tx.rehab ? 0.5 : 1) * (c.missedFollowUp ? 1.5 : 1), unimmob = def.needs === 'immobilise' && !c.tx.immobilised ? 2 : 1;
      for (const r of regs) {
        const gain = def.chronicGain * c.peak * rehabbed * unimmob;
        if (gain < 0.04) continue;
        const ch = st.chronic[r] ||= { level: 0, kind: c.id === 'backStrain' ? 'stiffness' : 'old injury', since: r3(ctx.t), cause: def.label, evidence: [] };
        ch.level = r2(Math.min(5, ch.level + gain)); ch.evidence.push(c.uid);
        lasting.push({ kind: 'chronic', region: r, level: ch.level });
      }
    }
    if (c.id === 'sprain' && /ankle/.test(c.region || '')) { st.lasting.flags.push({ id: 'ankleInstability', region: c.region, from: c.uid, until: ctx.t + 365 * 24 }); lasting.push({ kind: 'flag', id: 'ankleInstability' }); }
    if (c.id === 'concussion' && c.peak > 0.25) { st.lasting.flags.push({ id: 'headaches', from: c.uid, until: ctx.t + 90 * 24 }); lasting.push({ kind: 'flag', id: 'headaches' }); }
    if (c.id === 'pneumonia') { st.lasting.flags.push({ id: 'lungWeak', from: c.uid, until: ctx.t + 180 * 24 }); lasting.push({ kind: 'flag', id: 'lungWeak' }); }
    if (c.id === 'heat' && c.peak > 0.5) { st.lasting.flags.push({ id: 'heatIntolerance', from: c.uid, until: ctx.t + 365 * 24 }); lasting.push({ kind: 'flag', id: 'heatIntolerance' }); }
    if (def.fitnessCost) { const d = def.fitnessCost * c.peak; st.fitness = clamp(st.fitness - d, 0.05, 1); st.lasting.fitnessPenalty = r3(st.lasting.fitnessPenalty + d * 0.3); lasting.push({ kind: 'fitness', delta: -r3(d) }); }
    const rec = { uid: c.uid, id: c.id, region: c.region, what: c.what, startT: c.startT, onsetT: c.onsetT, endT: r3(ctx.t), peak: c.peak, causes: c.causes.slice(0, 8), tx: c.tx, diagnosed: !!st.diagnosed[c.uid], lasting };
    st.history.conds.push(rec); this._trim(st.history.conds, this.cfg.keepHistory, 'history');
    this._emit('recovered', { perceived: 'partial', causes: [c.ev].filter(Boolean), effects: { cond: c.id, uid: c.uid, lasting }, text: `recovered from ${def.label}`,
      line: `recovered from ${def.label}${c.region ? ` (${c.region})` : ''} after ${r2((ctx.t - c.onsetT) / 24)} d${lasting.length ? ` · lasting: ${lasting.map((l) => l.kind === 'scar' ? `scar on ${l.region}` : l.kind === 'chronic' ? `${l.region} chronic ${l.level}` : l.kind === 'flag' ? l.id : `fitness ${l.delta}`).join(', ')}` : ''}` });
    if (lasting.some((l) => l.kind === 'scar')) this._emit('lastingEffect', { perceived: true, causes: [c.ev].filter(Boolean), effects: { lasting }, text: 'left a scar' });
    delete st.diagnosed[c.uid];
  }

  _condRegions(c) {
    const def = CONDS[c.id], out = [];
    for (const k of Object.keys(def.pain || {})) {
      if (k === 'region') { if (c.region) out.push(c.region); }
      else if (REGIONS.includes(k)) out.push(k);
      else if (c.region && c.region.startsWith(k)) out.push(c.region);
      else if (!c.region) out.push(...SIDES(k));
    }
    return out;
  }

  // ---------------------------------------------------------------- heat
  _heatStep(ctx, env, dh, fx) {
    const L = this.st.loads, ix = this.st.intake;
    if (env.feltC > 29) L.acclim = Math.min(1, num(L.acclim) + dh / (14 * 5)); else L.acclim = Math.max(0, num(L.acclim) - dh / (21 * 24));
    const thr = this.cfg.heatThresholdC + fx.heatTolC + 1.5 * num(L.acclim) - (this._flag('heatIntolerance') ? 1 : 0) + (ix.hydration - 0.6) * 3;
    const ex = env.walking ? 1.3 : env.atWork ? 1.15 : 1;
    if (env.feltC > thr) L.heat += this.cfg.heatInK * ((env.feltC - thr) / 4) * ex * (1.5 - ix.hydration) * (1 + 0.01 * ix.alcoholG) * dh;
    else L.heat = Math.max(0, L.heat - this.cfg.heatOutK * L.heat * dh * (env.feltC < thr - 4 ? 1.3 : 1));
    if (env.inpatient) L.heat = Math.min(L.heat, 0.3);
    let c = this.st.conds.find((x) => x.id === 'heat');
    if (L.heat >= 1 && !c) {
      c = this._addCond('heat', { sev: 0.15, phase: 'plateau', causes: [{ cond: 'heat', value: r2(env.feltC) }, { cond: 'hydration', value: r2(ix.hydration) }, { cond: env.atWork ? 'hotKitchen' : env.walking ? 'walkingInHeat' : 'outdoors' }], line: `heat exhaustion (felt ${r2(env.feltC)} °C)` });
    }
    if (c) {
      if (L.heat >= 1) { c.sev = clamp(0.15 + 0.4 * (L.heat - 1), 0, 1); c.peak = Math.max(c.peak, r3(c.sev)); if (c.sev > 0.55 && !c.stroke) { c.stroke = true; this._emit('illness', { perceived: 'partial', causes: [c.ev], effects: { cond: 'heatstroke', uid: c.uid, severity: r2(c.sev) }, text: 'heatstroke', line: `heatstroke · sev ${r2(c.sev)}` }); if (!this.st.care.inpatient && !this.st.care.rescue) this._rescue(ctx, env, this._vitalRaw(), { cause: c.ev, reason: 'heatstroke' }); } }
      else { c.sev = Math.max(0, c.sev - 0.25 * dh * fx.recoveryMul * (env.indoors ? 1.5 : 1)); if (c.sev <= 0.01) { this._resolve(c, ctx, env); this.st.conds.splice(this.st.conds.indexOf(c), 1); } }
    }
  }

  // ---------------------------------------------------------------- medications
  _medActive(id, region) { const t = this.st.lastT; return this.st.meds.some((m) => m.id === id && m.untilT > t && (!region || !m.region || m.region === region)); }
  _medStep(t) {
    const meds = this.st.meds;
    for (let i = 0; i < meds.length; i++) {
      const m = meds[i];
      if (m.course) {
        // a course is taken with meals while awake: the dose clock advances, effects on the condition are in tx
        if (t >= m.nextT && m.dosesLeft > 0 && !this.st.sleep.night) { m.dosesLeft--; m.nextT = t + 24 / m.course.perDay; m.untilT = t + 24 / m.course.perDay + 0.5; }
        if (m.dosesLeft <= 0 && t > m.untilT) { meds.splice(i, 1); i--; }
      } else if (t > m.untilT) { meds.splice(i, 1); i--; }
    }
  }
  _takeMed(id, ctx, causes = [], region = null, source = 'home') {
    const md = MEDS[id], t = ctx.t, st = this.st, day = dateOf(t).day;
    if (st.medDay.day !== day) st.medDay = { day, counts: {} };
    if (md.maxPerDay && (st.medDay.counts[id] || 0) >= md.maxPerDay) return null;
    st.medDay.counts[id] = (st.medDay.counts[id] || 0) + 1;
    if (md.course) st.meds.push({ id, startT: r3(t), nextT: t + 24 / md.course.perDay, dosesLeft: md.course.perDay * md.course.days - 1, untilT: t + 24 / md.course.perDay + 0.5, course: md.course, source });
    else st.meds.push({ id, startT: r3(t), untilT: t + md.hours, region, source });
    if (md.hydrate) st.intake.hydration = clamp(st.intake.hydration + md.hydrate, 0, 1);
    return this._emit('tookMedicine', { perceived: true, causes, effects: { med: id, region, source }, text: `took ${md.name}` });
  }

  // ---------------------------------------------------------------- derived state
  temperature() {
    let T = 36.6, drop = 0;
    for (const c of this.st.conds) {
      const def = CONDS[c.id]; if (!def.fever || c.phase === 'incubating') continue;
      const k = c.phase === 'recovering' ? 0.6 : 1;
      T = Math.max(T, 36.6 + def.fever * c.sev * k);
    }
    for (const m of this.st.meds) if (m.untilT > this.st.lastT) drop = Math.max(drop, MEDS[m.id].feverDrop || 0);
    return r2(clamp(T > 37.2 ? T - drop * Math.min(1, (T - 37) / 1.5) : T, 35.5, 41.5));
  }
  fatigue() {
    const st = this.st;
    let sys = 0; for (const c of st.conds) if (CONDS[c.id].type !== 'injury') sys = Math.max(sys, c.sev);
    return clamp(0.45 * st.sleep.S + 0.06 * Math.min(st.sleep.debtH, 10) + 0.6 * sys + 0.03 * st.today.workH + 0.1 * (st.loads.feet / 5), 0, 1);
  }
  _legPain() { const p = this._pain || {}; return Math.max(p.kneeL || 0, p.kneeR || 0, p.ankleL || 0, p.ankleR || 0, p.footL || 0, p.footR || 0, p.hipL || 0, p.hipR || 0); }

  _computePain(env) {
    const st = this.st, out = { _max: 0, _where: null }, t = st.lastT;
    for (const r of REGIONS) out[r] = 0;
    let painMul = 1, chronicMul = 1;
    for (const m of st.meds) if (m.untilT > t) { const d = MEDS[m.id]; if (d.painMul) painMul = Math.min(painMul, d.painMul); if (d.chronicMul) chronicMul = Math.min(chronicMul, d.chronicMul); }
    const fit = st.fitness, stress = env?.stress ?? 0.3, L = st.loads;
    for (const [r, ch] of Object.entries(st.chronic)) {
      let v = ch.level;
      if (r === 'lowerBack') v *= (1 + 0.25 * Math.min(2, L.backF)) * (1.2 - 0.4 * fit);
      else if (/shoulder/.test(r)) v *= 1 + 0.5 * stress;
      else if (/knee/.test(r)) v *= Math.pow(st.weightKg / 67, 2);
      out[r] += v * chronicMul;
    }
    // transient loads: feet after standing, shoulders after a shift, the lower back on long days
    for (const r of SIDES('foot')) out[r] += Math.min(4, L.feet * 0.8) * chronicMul;
    for (const r of SIDES('shoulder')) out[r] += L.shoulders * 0.6 * chronicMul;
    out.lowerBack += Math.max(0, st.today.standH - 5) * 0.15 * (1.2 - 0.4 * fit) * chronicMul;
    for (const c of st.conds) {
      if (c.phase === 'incubating') continue;
      const def = CONDS[c.id];
      let k = c.sev;
      for (const m of st.meds) if (m.untilT > t && MEDS[m.id].symptomMul && def.type === 'infection') k *= MEDS[m.id].symptomMul;
      for (const [key, per] of Object.entries(def.pain || {})) {
        const regs = key === 'region' ? (c.region ? [c.region] : []) : REGIONS.includes(key) ? [key] : c.region && c.region.startsWith(key) ? [c.region] : SIDES(key);
        for (const r of regs) {
          let use = 1;
          if (env && /ankle|knee|foot|hip/.test(r) && env.walking) use = 1.4;
          if (env && /hand|arm|shoulder/.test(r) && env.atWork) use = 1.3;
          if (env && r === 'lowerBack' && env.atWork) use = 1.25;
          const local = this._medActive('shippu', r) ? MEDS.shippu.localMul : 1;
          out[r] += Math.min(10, per * k * use) * painMul * local;
        }
      }
    }
    if (this._flag('headaches')) out.head += 0.6;
    for (const r of REGIONS) { out[r] = r2(clamp(out[r], 0, 10)); if (out[r] > out._max) { out._max = out[r]; out._where = r; } }
    return out;
  }

  _vitalRaw(except = null) {
    let v = 1;
    for (const c of this.st.conds) if (c !== except) v *= 1 - clamp(c.sev, 0, 1) * (CONDS[c.id].lethal || 0);
    const h = this.st.intake.hydration; if (h < 0.4) v *= 0.55 + 0.45 * (h / 0.4);
    return v;
  }

  /** THE VITAL FLOOR: enforced after every update. Below critical → rescue; below the floor → the treatment works, now. */
  _enforceFloor(ctx, env) {
    let v = this._vitalRaw();
    if (v < this.cfg.vitalCritical) this._rescue(ctx, env, v);
    if (v < this.cfg.vitalFloor) {
      const before = v, worst = [];
      for (let guard = 0, G = this.st.conds.length + 3; guard < G && v < this.cfg.vitalFloor; guard++) {
        if (this.st.intake.hydration < 0.4) { this.st.intake.hydration = 0.45; v = this._vitalRaw(); continue; }
        let j = null, jf = 1;
        for (const c of this.st.conds) { const f = 1 - c.sev * (CONDS[c.id].lethal || 0); if (f < jf) { jf = f; j = c; } }
        if (!j) { this.st.intake.hydration = Math.max(this.st.intake.hydration, 0.4); v = this._vitalRaw(); break; }
        const others = this._vitalRaw(j), need = Math.min(1, (this.cfg.vitalFloor + 1e-4) / Math.max(others, 1e-9));
        j.sev = r3(Math.max(0, Math.min(j.sev, (1 - need) / CONDS[j.id].lethal - 0.001)));
        if (j.phase === 'rising' || j.phase === 'plateau') j.peak = Math.min(j.peak, Math.max(j.sev, 0.01));
        worst.push(j.uid);
        v = this._vitalRaw();
      }
      this._floorRecord(ctx, before, v, worst);
    }
    this.vital = r3(v);
  }
  _floorRecord(ctx, before, after, uids) {
    const hist = this.st.history.vitalFloor, last = hist[hist.length - 1], t = ctx.t;
    if (last && t - last.lastT < 2) { last.lastT = r3(t); last.n++; last.minRaw = r3(Math.min(last.minRaw, before)); return; }
    const causes = uids.map((u) => this.st.conds.find((c) => c.uid === u)?.ev).filter(Boolean);
    const rec = { t: r3(t), lastT: r3(t), n: 1, minRaw: r3(before), heldAt: r3(after), conds: uids, where: this.st.care.inpatient ? 'hospital' : this.st.care.rescue ? 'on the way to hospital' : 'scene', vitalFloor: true };
    hist.push(rec); this._trim(hist, 60, 'vitalfloor');
    rec.ev = this._emit('vitalFloor', { perceived: false, causes: [...causes, { cond: 'vital', value: r3(before) }], effects: { vitalFloor: true, heldAt: r3(after) },
      text: 'vital floor held: treatment works in time', line: `vital floor held (raw ${r3(before)} → ${r3(after)}): ${this.st.care.inpatient ? 'the doctors catch it in time' : 'help reaches him in time'}` });
  }

  // ---------------------------------------------------------------- daily
  _daily(day, ctx, env) {
    const st = this.st, td = st.today, ix = st.intake, d = ix.today, t = day * 24, fx = this.ageFx(t);
    // meals nobody reported: with no home module, time at home in a meal slot means he ate there (rice, miso, a side)
    if (!this._hub('home') && !st.care.inpatient) for (let s = 0; s < 3; s++) if (!td.meals[s] && td.homeSlots[s] >= 0.5) this._ingest({ ...MEALS.home, what: 'a simple meal at home' }, { t: t - 1 }, null, true);
    if (st.care.inpatient) { for (let s = 0; s < 3; s++) if (!td.meals[s]) this._ingest({ ...MEALS.hospital, what: 'hospital meal' }, { t: t - 1 }, null, true); }
    // energy balance → weight (Mifflin–St Jeor BMR, light activity, steps)
    const age = fx.effectiveAge, w = st.weightKg;
    const bmr = 10 * w + 6.25 * st.traits.heightCm - 5 * age + 5;
    const tdee0 = bmr * 1.2 + td.steps * 0.045 * (w / 70) + td.standH * 25 + (this.temperature() > 37.5 ? bmr * 0.1 : 0);
    const kcal = d.kcal || 0;
    // adaptive thermogenesis: a sustained deficit or surplus moves expenditure ~15% of the gap (Rosenbaum & Leibel 2010)
    st.loads.kcalEma = r2(num(st.loads.kcalEma, tdee0) + (kcal - num(st.loads.kcalEma, tdee0)) / 14);
    const tdee = tdee0 + 0.15 * (st.loads.kcalEma - tdee0);
    st.weightKg = r3(clamp(w + (kcal - tdee) / this.cfg.kcalPerKg, 40, 120));
    // nutrition quality (MHLW references): veg 350 g, protein 65 g, salt < 7.5 g, alcohol ≤ 20 g, energy adequacy
    const qd = 0.3 * Math.min(1, d.veg / 350) + 0.25 * Math.min(1, d.protein / 65) + 0.2 * (d.salt <= 7.5 ? 1 : Math.max(0, 1 - (d.salt - 7.5) / 10))
      + 0.1 * (d.alcohol <= 20 ? 1 : Math.max(0, 1 - (d.alcohol - 20) / 60)) + 0.15 * (1 - Math.min(1, Math.abs(kcal - tdee) / tdee));
    ix.q = r3(ix.q + (qd - ix.q) / 14);
    // fitness: ~2-month time constant toward what his days ask of him; bed rest and illness cost it
    const recent = st.days.slice(-6).map((x) => x.steps).concat([td.steps]), avgSteps = recent.reduce((a, b) => a + b, 0) / recent.length;
    const target = clamp(0.2 + 0.55 * (avgSteps / 9000) + 0.05 * Math.min(1, td.stretchMin / 15), 0.05, fx.fitnessCeiling - st.lasting.fitnessPenalty);
    st.fitness = clamp(st.fitness + (target - st.fitness) / 60, 0.05, 1);
    if (st.care.inpatient) st.fitness = clamp(st.fitness - 0.008, 0.05, 1);
    else if (st.conds.some((c) => CONDS[c.id].type === 'infection' && c.sev > 0.3)) st.fitness = clamp(st.fitness - 0.002, 0.05, 1);
    st.fitness = r3(st.fitness);
    // the lower back: standing + lifting against a capacity set by fitness, age, chronic stiffness and last night
    const cap = this.cfg.backCapacityH * (0.75 + 0.5 * st.fitness) * fx.enduranceMul / fx.backLoadMul * (1 - 0.05 * (st.chronic.lowerBack?.level || 0)) * (0.85 + 0.15 * st.sleep.lastQuality);
    const load = td.standH + td.liftU * 0.6 + td.walkMin / 60 * 0.3 - td.stretchMin / 15 * 0.5;
    st.loads.backF = r3(0.6 * st.loads.backF + 0.4 * Math.max(0, load / cap));
    if (!st.care.inpatient && !this._has('backStrain')) {
      const p = 1 - Math.exp(-this.cfg.backStrainK * Math.max(0, st.loads.backF - 1.25) ** 2);
      if (p > 0 && this._u('backStrain', day) < p)
        this._addCond('backStrain', { region: 'lowerBack', causes: [{ cond: 'standingHours', value: r2(td.standH) }, { cond: 'lifting', value: r2(td.liftU) }, { cond: 'backLoad', value: st.loads.backF }, { cond: 'fitness', value: st.fitness }, { cond: 'age', value: age }], line: `lower back strain (load ${st.loads.backF} of capacity)` });
    }
    // knees: steps × weight² × age; an old sprain or chronic knee makes flares likelier
    for (const side of ['L', 'R']) {
      const r = 'knee' + side; if (st.conds.some((c) => c.id === 'kneeFlare' && c.region === r)) continue;
      const p = this.cfg.kneeFlareK * (avgSteps / 10000) * Math.pow(st.weightKg / 67, 2) * fx.kneeRiskMul * (1 + (st.chronic[r]?.level || 0));
      if (this._u('knee', side, day) < p) this._addCond('kneeFlare', { region: r, causes: [{ cond: 'steps', value: Math.round(avgSteps) }, { cond: 'weightKg', value: r2(st.weightKg) }, { cond: 'age', value: age }], line: `${r} flare` });
    }
    this._checkFollowUps(t);
    // chronic levels ease a little with fitness; flags expire
    for (const ch of Object.values(st.chronic)) ch.level = r2(Math.max(0, ch.level - 0.002 * st.fitness));
    st.lasting.flags = st.lasting.flags.filter((f) => f.until == null || f.until > t);
    // the day's sample for the observer's vitals timeline
    const lastNight = st.sleep.nights[st.sleep.nights.length - 1];
    const regions = {}; for (const [k, v] of Object.entries(this._pain || {})) if (!k.startsWith('_') && Number.isFinite(v) && v > 0) regions[k] = r2(v);
    st.days.push({ day, date: dateOf(t - 1).iso, regions, vitalMin: r3(td.vitalMin), feverMax: r2(td.feverMax), painMax: r2(td.painMax), sleptH: lastNight && lastNight.day >= day - 1 ? lastNight.sleptH : null,
      sleepQ: lastNight && lastNight.day >= day - 1 ? lastNight.quality : null, debtH: r2(st.sleep.debtH), kcal: Math.round(kcal), salt: r2(d.salt), veg: Math.round(d.veg), protein: Math.round(d.protein),
      alcohol: Math.round(d.alcohol), caffeine: Math.round(d.caffeine), nutritionQ: ix.q, weightKg: r2(st.weightKg), steps: Math.round(td.steps), standH: r2(td.standH), workH: r2(td.workH), fitness: st.fitness,
      backF: st.loads.backF, cigs: td.cigs || 0, conds: st.conds.filter((c) => c.phase !== 'incubating').map((c) => `${c.id}:${r2(c.sev)}`), inpatient: !!st.care.inpatient });
    this._trim(st.days, this.cfg.keepDays, 'days');
    st.today = { steps: 0, standH: 0, walkMin: 0, workH: 0, liftU: 0, stretchMin: 0, homeSlots: [0, 0, 0], meals: [0, 0, 0], vitalMin: this.vital, painMax: 0, feverMax: 36.6, restH: 0 };
    ix.today = this._blankDay(); st.sleep.napToday = 0;
  }

  // ---------------------------------------------------------------- scooter risk (for the travel layer)
  riskOfAccident(ctx = {}, trip = {}) {
    if (!this.st) this.load(null, ctx);
    const env = readEnv({ ...ctx, t: num(ctx.t, this.st.lastT) }, this.deps, this.st), fx = this.ageFx(env.t), f = this.fatigue();
    const wear = clamp(num(trip.wear ?? safe(() => this._hub('possessions')?.condition?.('scooter')?.wear) ?? ctx.scooter?.wear, 0.2), 0, 1);
    const wet = Math.max(env.rain ? 1 : 0, this.st.loads.wet), alc = this.st.intake.alcoholG;
    const cautious = this.st.lasting.fears.some((x) => /rain/.test(x.about)) && wet > 0.3 ? 0.8 : 1;
    const factors = {
      wet: r2(1 + 2 * wet), dark: env.dark ? 1.8 : 1, fatigue: r2(1 + 2 * f), alcohol: r2(1 + 0.15 * alc), wear: r2(1 + 1.5 * wear), age: r2(1 + 0.02 * Math.max(0, fx.effectiveAge - 50)),
      hurry: env.hurry || trip.hurry ? 1.5 : 1, drowsyMeds: this._medActive('coldRemedy') ? 1.4 : 1, pain: r2(1 + 0.04 * (this._pain._max || 0)), caution: cautious,
      speed: r2(clamp(num(trip.speedKmh, 30) / 30, 0.5, 2) ** 2),
    };
    let mul = 1; for (const v of Object.values(factors)) mul *= v;
    // real-equivalent riding minutes: the distance at the real speed (a trip's game minutes are the shown ride, ~100x longer)
    const km = num(trip.km, NaN), kmh = Math.max(5, num(trip.speedKmh, 25));
    const perMin = this.cfg.crashPerRideMin * mul, minutes = Number.isFinite(km) && km > 0 ? km / kmh * 60 : num(trip.minutes, 5) * this.cfg.livedScale / (this.cfg.gameMinPerRealS * 60); // shown at the real speed: game min × 3 ÷ 120
    const causes = Object.entries(factors).filter(([, v]) => v > 1.15).map(([k, v]) => ({ cond: k, value: v }));
    return { perMin, p: 1 - Math.exp(-perMin * minutes), minutes, factors, causes, legal: alc < 2 /* Japan: no drink-riding */, mul: r3(mul) };
  }

  _crash(sev, causes, ctx, crashId, viaTraffic) {
    const env = this._env || readEnv(ctx, this.deps, this.st), key = crashId || Math.floor(ctx.t * 60);
    const pick = (arr, k) => arr[Math.floor(this._u('crash', k, key) * arr.length)];
    const s = clamp(num(sev, 0.3), 0, 1);
    for (const [i, r] of [pick(['handL', 'handR'], 'ab1'), pick(['kneeL', 'kneeR', 'armL', 'armR', 'hipL', 'hipR'], 'ab2')].entries())
      this._addCond('abrasion', { region: r, sev: clamp(0.1 + 0.3 * s, 0.08, 0.45), causes: [crashId], what: 'road rash', line: i === 0 ? 'scrapes from the scooter crash' : undefined, silent: i > 0 });
    if (s > 0.25) this._addCond('bruise', { region: pick(['hipL', 'hipR'], 'br'), sev: clamp(0.2 + 0.4 * s, 0.2, 0.6), causes: [crashId], silent: true });
    if (s > 0.35 && s <= 0.45) this._addCond('sprain', { region: pick(['ankleL', 'ankleR', 'handL', 'handR'], 'sp'), sev: clamp(0.3 + s * 0.4, 0.3, 0.7), causes: [crashId], line: 'a sprain from the crash' });
    if (s > 0.45) { const r = pick(['handL', 'handR', 'shoulderL', 'shoulderR', 'ankleL', 'ankleR'], 'fr'); this._addCond('fracture', { region: r, sev: clamp(0.5 + (s - 0.45) * 0.8, 0.5, 0.95), causes: [crashId], what: /hand/.test(r) ? 'wrist' : /shoulder/.test(r) ? 'collarbone' : 'lower leg', line: `fracture (${r}) from the crash` }); }
    if (s > 0.55) this._addCond('concussion', { sev: clamp(0.25 + (s - 0.55) * 1.0, 0.2, 0.75) * 0.8 /* helmet (compulsory for mopeds in Japan) */, causes: [crashId], line: 'concussion from the crash' });
    if (s > 0.8) this._addCond('internal', { region: 'abdomen', phase: 'rising', causes: [crashId], line: 'internal injury from the crash' });
    const wet = this.st.loads.wet > 0.3 || causes?.some?.((c) => c?.cond === 'wet' || c?.cond === 'rain');
    this._trauma(wet ? 'riding in rain' : env.dark ? 'riding at night' : 'riding the scooter', s, [crashId], wet ? 'The road gets slick in the rain; I nearly didn\'t get up.' : 'One moment on the scooter and everything can go wrong.');
    this._countUp('scooterCrash');
    // a crash in the street is seen: if he's badly hurt, the people there (or the police at the scene) call the ambulance
    if (s >= 0.45) this._rescue(ctx, env, this._vitalRaw(), { cause: crashId, witness: viaTraffic ? { role: 'police', how: 'at the scene' } : null, reason: 'crash' });
  }

  _trauma(about, strength, causes, lesson) {
    const fears = this.st.lasting.fears, ex = fears.find((f) => f.about === about);
    if (ex) { ex.strength = r2(Math.min(1, ex.strength + strength * 0.5)); ex.lastT = r3(this.st.lastT); ex.causes.push(...causes.filter(Boolean)); }
    else fears.push({ about, strength: r2(strength), t: r3(this.st.lastT), lastT: r3(this.st.lastT), causes: causes.filter(Boolean) });
    return this._emit('trauma', { perceived: true, causes: causes.filter(Boolean), effects: { about, strength: r2(strength), lesson }, text: `shaken: ${about}` });
  }

  // ---------------------------------------------------------------- events
  onEvent(ev, ctx = {}) {
    if (!ev || ev.module === 'body' || ev.effects?.src === 'body') return;
    if (!this.st) this.load(null, ctx);
    const E = { ...(ev.effects && typeof ev.effects === 'object' ? ev.effects : {}), ...ev };  // life events carry their data in effects
    if (ev.effects && typeof ev.effects === 'object') for (const k of ['kcal', 'salt', 'veg', 'protein', 'alcohol', 'caffeineMg', 'ml', 'daysPast', 'severity', 'risk', 'sku', 'name', 'what', 'count', 'kg', 'minutes', 'person', 'condition', 'coworker', 'until', 'drink', 'recipe']) if (ev.effects[k] !== undefined) E[k] = ev.effects[k];
    const t = num(ev.t, num(ctx.t, this.st.lastT));
    const key = ev.id ?? `${ev.type}|${r3(t)}|${ev.kind || ''}|${ev.place || ''}|${ev.seq ?? ''}|${ev.person ?? ev.with ?? ''}`;
    if (this._seen.has(key)) return;
    this._markSeen(key);
    const C = { ...ctx, t };
    const me = (x) => x === true || x === this.who || x === this.actorId || x === 'resident' || x === 'self';
    switch (ev.type) {
      case 'activityStart': {
        const ix = this.st.intake;
        this._flushMeal(C);
        if (['eat', 'cafe', 'yatai', 'kiosk'].includes(ev.kind)) ix.pending = { kind: ev.kind, place: ev.place || null, startT: t, key };
        if (ev.kind === 'stretch') this.st.today.stretchMin += 15;
        break;
      }
      case 'activityEnd': this._flushMeal(C); break;
      case 'ate': {
        // home: effects { where, recipe, name, items:[{sku,qty,unit}], kcal, salt, veg, protein, alcohol }; others may list nutrition per item
        const n = { kcal: 0, salt: 0, veg: 0, protein: 0, alcohol: 0, caffeine: 0, ml: 0 };
        const per = (o) => { for (const k of Object.keys(n)) n[k] += num(o[k] ?? o[k + 'G'] ?? o[k + 'Mg']); };
        if (Number.isFinite(E.kcal)) per(E); else for (const it of (Array.isArray(E.items) ? E.items : [])) per(it);
        n.what = E.name || E.what || E.recipe || E.kind || 'a meal';
        const where = E.where || ev.place; n.out = !!E.out || (!!where && where !== 'home'); n.place = where;
        this.st.intake.explicitT = t; this.st.intake.pending = null;
        this._ingest(n, C, key, false); break;
      }
      case 'drank': {
        const what = String(E.drink || E.what || E.name || '').toLowerCase();
        const drinks = { coffee: { caffeine: this.cfg.coffeeMg }, tea: { caffeine: 30 }, greentea: { caffeine: 30 }, matcha: { caffeine: this.cfg.matchaMg }, beer: { alcohol: 20, kcal: 200 }, sake: { alcohol: 22, kcal: 190 }, shochu: { alcohol: 20, kcal: 140 }, water: {} }[what.replace(/[^a-z]/g, '')] || {};
        const cnt = num(E.count, 1);
        this._ingest({ kcal: num(E.kcal, drinks.kcal || 0), alcohol: num(E.alcohol ?? E.alcoholG, (drinks.alcohol || 0) * cnt), caffeine: num(E.caffeineMg, (drinks.caffeine || 0) * cnt), ml: num(E.ml, 250), what }, C, key, false);
        break;
      }
      case 'ateSpoiled': {
        // home: effects { sku, name, qty, daysPast, severity, risk: 'low'|'medium'|'high', noticed }
        const riskMul = typeof E.risk === 'string' ? ({ low: 0.5, medium: 1, high: 1.6 }[E.risk] ?? 1) : ({ fish: 1.6, meat: 1.4, dairy: 1.2, rice: 1.1, tofu: 1.3, egg: 1.3, veg: 0.6 }[E.kind] ?? 1);
        const base = Number.isFinite(E.risk) ? E.risk : (1 - Math.exp(-0.12 * Math.max(0.2, num(E.daysPast, 1)) * riskMul)) * (0.6 + 0.8 * clamp(num(E.severity, 0.5), 0, 1)) * clamp(num(E.qty, 1) > 0 ? 1 : 0.5, 0.5, 1);
        const s = this._susc('gastro', C), p = clamp(base * Math.min(1.6, s.mul || 1), 0, 0.9);
        if (!this._has('gastro') && this._u('spoiled', key) < p) this._infect('gastro', C, [key, { cond: 'spoiledFood', value: E.name || E.sku || E.item || 'food', daysPast: num(E.daysPast, null) }, ...s.causes], { incubH: [6, 30] });
        break;
      }
      case 'sick': {
        const pid = String(E.person ?? (Array.isArray(ev.actors) ? ev.actors[0] : null) ?? E.name ?? ''); if (!pid || pid === this.actorId) break;
        const coworker = E.coworker === true || (!!ev.place && ev.place === this._workName()) || !!safe(() => this.deps.people?.isCoworker?.(E.person) ?? this._hub('social')?.isCoworker?.(E.person) ?? this._hub('people')?.isCoworker?.(E.person));
        this.st.sick[pid] = { cond: E.condition || E.cond || 'cold', until: num(E.until, t + 5 * 24), coworker, ev: ev.id || key, name: E.name || pid };
        break;
      }
      case 'wellAgain': case 'recoveredPerson': { delete this.st.sick[String(E.person ?? (Array.isArray(ev.actors) ? ev.actors[0] : ''))]; break; }
      case 'smoked': this.st.today.cigs = (this.st.today.cigs || 0) + num(E.count, 1); break;
      case 'chatStart': this.st.chat = { id: ev.with ?? ev.person ?? null, name: ev.name || null, startT: t }; break;
      case 'chatEnd': this.st.chat = null; break;
      case 'lifted': {
        const kg = num(E.kg, 5); this.st.today.liftU += kg / 10 * num(E.count, 1);
        if (kg >= 10 && !this._has('backStrain')) {
          const p = clamp(0.004 * (kg / 10) * num(E.count, 1) * Math.max(0.5, this.st.loads.backF) * this.ageFx(t).backLoadMul * (1.3 - this.st.fitness * 0.6), 0, 0.3);
          if (this._u('lift', key) < p) this._addCond('backStrain', { region: 'lowerBack', causes: [key, { cond: 'lifted', value: kg }, { cond: 'backLoad', value: this.st.loads.backF }], line: `back went while lifting ${kg} kg` });
        }
        break;
      }
      case 'stretched': this.st.today.stretchMin += num(E.minutes, 10); break;
      case 'nap': break;
      case 'rode': {
        if (ev.vehicle !== 'scooter' || this._hub('travel') || !this.cfg.bodyDrawsCrashes) break;
        const risk = this.riskOfAccident(C, { minutes: num(ev.minutes, 5) });
        if (this._u('crash', key) < risk.p) {
          const s = clamp(this._n(0.28, 0.16, 'crashSev', key) + 0.12 * Math.min(1, this.st.loads.wet) + 0.004 * this.st.intake.alcoholG + 0.1 * this.fatigue(), 0.05, 1);
          const id = this._emit('scooterCrash', { perceived: true, causes: [key, ...risk.causes], place: ev.to || null, effects: { severity: r2(s), scooterDamage: r2(s), selfDrawn: true },
            text: `came off the scooter on the way to ${ev.to || 'somewhere'}`, line: `· ${this.who} comes off his scooter${this.st.loads.wet > 0.3 ? ' on the wet road' : ''}` });
          this._crash(s, risk.causes, C, id, false);
        }
        break;
      }
      case 'scooterCrash': this._crash(E.severity, ev.causes || [], C, ev.id || key, true); break;
      case 'traffic': {
        const involved = me(E.resident) || me(E.victim) || (Array.isArray(E.involves) && E.involves.some(me)) || (Array.isArray(ev.actors) && ev.actors.some(me));
        if (involved && (E.kind === 'collision' || E.kind === 'crash' || E.severity != null)) this._crash(num(E.severity, 0.35), ev.causes || [], C, ev.id || key, true);
        break;
      }
      default: break;
    }
    this._enforceFloor(C, this._env || readEnv(C, this.deps, this.st));
  }

  _flushMeal(ctx) {
    const ix = this.st.intake, p = ix.pending; if (!p) return;
    ix.pending = null;
    if (ix.explicitT >= p.startT) return;          // the home/economy module reported what he actually ate
    const dur = Math.max(0, ctx.t - p.startT), h = dateOf(p.startT).hour, prof = this._mealProfile(p.kind, p.place, h);
    const scale = p.kind === 'cafe' ? 1 : clamp(dur / 0.4, 0.3, 1);
    const n = {}; for (const k of ['kcal', 'salt', 'veg', 'protein', 'alcohol', 'caffeine']) n[k] = num(prof[k]) * scale;
    n.what = prof.what; n.out = true; n.place = p.place;
    this._ingest(n, ctx, p.key, true);
  }

  _workName() { return this.deps.town?.resident?.work?.name || safe(() => this._mind().identity?.job?.place) || 'Ramen Hoshi'; }
  _shift() { const W = this.deps.town?.resident?.work || {}; return { shift: Array.isArray(W.shift) ? W.shift : [7, 16], daysOff: Array.isArray(W.daysOff) ? W.daysOff : [0, 3] }; }

  isConscious() {
    return !(this._sevOf('heat') >= 0.7 || this._sevOf('concussion') >= 0.6 || this._sevOf('internal') >= 0.85 || this._vitalRaw() < 0.2);
  }
  contagious(t = this.st?.lastT ?? 0) {
    return (this.st?.conds || []).filter((c) => c.contagiousFrom != null && t >= c.contagiousFrom && t <= c.contagiousUntil)
      .map((c) => ({ cond: c.id, uid: c.uid, until: c.contagiousUntil, strength: r2(Math.max(0.2, c.sev)), ev: c.ev }));
  }
}

Object.assign(Body.prototype, careMethods, feelMethods);
