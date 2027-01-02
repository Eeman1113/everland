// body/care.mjs: the care pathway (PERSISTENT_LIFE_PLAN §5.3) and the guaranteed rescue.
//   rest → OTC medicine from home stock → pharmacy → clinic (NHI 30%) → call in sick → ambulance → hospital stay →
//   discharge → follow-ups → rehab. Legality of every option is decided here, never by the LLM.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONDS, MEDS } from './config.mjs';
import { clamp, r2, r3, num, safe, dateOf, readEnv } from './util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let EXTRA = null;
function extraPlaces() {
  if (EXTRA) return EXTRA;
  try { const j = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'data', 'places-extra.json'), 'utf8')); EXTRA = Array.isArray(j) ? j : j.places || []; } catch { EXTRA = []; }
  return EXTRA;
}
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SERIOUS = (c) => (c.id === 'fracture' && c.sev >= 0.6) || (c.id === 'concussion' && c.sev >= 0.35) || c.id === 'internal' || (c.id === 'heat' && c.sev >= 0.4) || (c.id === 'burn' && c.sev >= 0.4) || (c.id === 'pneumonia' && c.sev >= 0.6);
const yen10 = (v) => Math.round(v / 10) * 10;

export const careMethods = {
  // ---------------------------------------------------------------- places and hours
  _place(kind) {
    const viaHub = safe(() => this._hub('economy')?.placeOf?.(kind)) || safe(() => this._hub('world')?.placeOf?.(kind));
    if (viaHub) return viaHub;
    const all = [...(this.deps.town?.places || []), ...(this.deps.places || []), ...extraPlaces()];
    return all.find((p) => p && (p.kind === kind || p.type === kind)) || null;
  },
  _isOpen(kind, t) {
    const c = dateOf(t), h = c.hour, dow = c.dow, p = this._place(kind);
    const viaHub = safe(() => this._hub('economy')?.isOpen?.(p?.id ?? kind, t));
    if (typeof viaHub === 'boolean') return viaHub;
    if (kind === 'hospital') return true;                       // the emergency department never closes
    if (p && p.hours && typeof p.hours === 'object') {          // places-extra.json: { default, sat?, sun?, holiday? }, closedDays, closedDates
      const cal = safe(() => this.deps.calendar?.at?.(t)) || {}, mmdd = c.iso.slice(5);
      if ((p.closedDates || []).includes(mmdd)) return false;
      if ((p.closedDays || []).includes(dow)) return false;
      if (p.closedOnHolidays && cal.isHoliday) return false;
      const ranges = (cal.isHoliday && p.hours.holiday) || (dow === 0 && p.hours.sun) || (dow === 6 && p.hours.sat) || p.hours.default || [];
      return ranges.some(([a, b]) => h >= a && h < b);
    }
    if (kind === 'pharmacy') return h >= 9 && h < 21;
    if (kind === 'clinic') {                    // a typical town clinic: closed Sun, Thu & Sat afternoons
      if (dow === 0) return false;
      const am = h >= 9 && h < 12.5, pm = h >= 15 && h < 18.5;
      return dow === 4 || dow === 6 ? am : am || pm;
    }
    return false;
  },
  _opt(id, kind, label, o = {}) {
    const p = o.placeKind ? this._place(o.placeKind) : null;
    const opt = { id, kind, label, minutes: o.minutes, cost: o.cost };
    if (p) { opt.place = p.name || p.id; opt.placeId = p.id ?? null; if (Number.isFinite(p.x) && Number.isFinite(p.z)) opt.pos = { x: p.x, z: p.z }; }
    if (o.hours) opt.hours = o.hours;
    return opt;
  },
  _feltUnwell() {
    const T = this.temperature(), pain = this._pain?._max || 0;
    return T >= 37.4 || pain >= 3 || this.st.conds.some((c) => c.phase !== 'incubating' && (c.sev >= 0.12 || CONDS[c.id].type === 'injury'));
  },

  // ---------------------------------------------------------------- options
  options(ctx = {}) {
    if (!this.st) this.load(null, ctx);
    const st = this.st, t = num(ctx.t, st.lastT), env = readEnv({ ...ctx, t }, this.deps, st), out = [];
    if (st.care.inpatient || st.care.rescue) return out;   // in hospital / ambulance on its way: nothing to choose here
    const unwell = this._feltUnwell(), T = this.temperature(), home = this._hub('home'), atHome = env.atHome;
    const fatigue = this.fatigue();
    if (unwell || fatigue > 0.65) out.push(this._opt('rest', 'home', unwell ? 'Go home and rest until I feel better' : 'Go home and lie down for a while', { minutes: 120, hours: 2 }));
    // OTC medicine from his own stock (the home module owns the stock; no module → no known stock)
    if (atHome && home) {
      const want = [];
      if ((this._pain._max || 0) >= 3) want.push('painkiller');
      if (this.st.conds.some((c) => (c.id === 'cold' || c.id === 'flu') && c.phase !== 'incubating')) want.push('coldRemedy');
      if (T >= 37.5) want.push('antipyretic');
      const loc = this._pain._where; if (loc && /Back|shoulder|knee|neck|ankle/.test(loc) && this._pain[loc] >= 3) want.push('shippu');
      if (this._has('gastro') || st.intake.hydration < 0.45) want.push('rehydration');
      for (const id of [...new Set(want)]) {
        const has = safe(() => home.has?.(id)) ?? safe(() => (home.stock?.(id) || 0) > 0);
        if (has && !((st.medDay.day === dateOf(t).day) && (st.medDay.counts[id] || 0) >= (MEDS[id].maxPerDay || 9)))
          out.push(this._opt(`medicine:${id}`, 'home', `Take ${MEDS[id].name} from the cupboard`, { minutes: 3 }));
      }
    }
    if (unwell && this._place('pharmacy') && this._isOpen('pharmacy', t)) out.push(this._opt('pharmacy', 'pharmacy', 'Go to the pharmacy and ask what to take', { placeKind: 'pharmacy', minutes: 15, cost: 1500 }));
    if (this._place('clinic') && this._isOpen('clinic', t)) {
      if (unwell) out.push(this._opt('clinic', 'clinic', 'See the doctor at the clinic', { placeKind: 'clinic', minutes: 75, cost: 2000 }));
      const fu = st.care.followUps.find((f) => !f.done && !f.missed && Math.abs(t - f.t) < 48);
      if (fu) out.push(this._opt('clinic:followUp', 'clinic', `My follow-up appointment at the clinic (${fu.what})`, { placeKind: 'clinic', minutes: 45, cost: 1200 }));
      const c = dateOf(t), season = this._fluSeason(t);
      if ((c.m >= 9 || c.m === 0) && st.immunity.fluShot?.season !== season && !unwell) out.push(this._opt('clinic:fluShot', 'clinic', 'Get this winter\'s flu shot at the clinic', { placeKind: 'clinic', minutes: 40, cost: 3500 }));
    }
    // calling in sick: a workday, before the shift ends, once a day
    const { shift, daysOff } = this._shift(), c = dateOf(t);
    if (!daysOff.includes(c.dow) && c.hour < shift[1] - 1 && !st.care.sickCalls[c.day] && (unwell || this.constraints(ctx).cantWork))
      out.push(this._opt('callInSick', 'stay', `Phone ${this._workName()} and say I can't come in today`, { minutes: 5 }));
    // the ambulance: he can call it himself when it's serious and he's conscious
    // …but not again for what the emergency department just saw and sent home, unless it got worse since
    const er = st.care.lastEr, vNow = this._vitalRaw();
    const untreated = st.conds.filter((c) => SERIOUS(c) && !(c.id === 'fracture' && c.tx.immobilised));
    const worse = !er || vNow < er.vital - 0.1 || untreated.some((c) => c.sev > (er.sev?.[c.uid] ?? -1) + 0.1);
    if (this.isConscious() && (vNow < this.cfg.vitalCallable || untreated.length) && worse && !(er && t - er.t < 2 && vNow >= this.cfg.vitalCallable - 0.05))
      out.push(this._opt('ambulance', 'stay', 'Call an ambulance (119)', { minutes: 40 }));
    if (atHome && st.care.rehab && st.care.rehab.untilT > t && st.care.rehab.lastDay !== c.day) out.push(this._opt('rehab', 'home', `Do my rehab exercises (${st.care.rehab.what})`, { minutes: 30 }));
    if (atHome && (st.chronic.lowerBack?.level || 0) > 0.5 && this._pain.lowerBack < 7 && (st.today.stretchMin || 0) < 30) out.push(this._opt('stretch', 'home', 'Stretch out my back for a few minutes', { minutes: 15 }));
    return out;
  },

  begin(o, ctx = {}) {
    if (!o || !this.st) return null;
    const t = num(ctx.t, this.st.lastT), legal = this.options({ ...ctx, t }).some((x) => x.id === o.id);
    if (!legal) return null;
    this.st.care.pending[o.id] = { beginT: r3(t) };
    const p = (k) => { const pl = this._place(k); return pl ? { kind: k, placeId: pl.id ?? k, name: pl.name || k, pos: Number.isFinite(pl.x) ? { x: pl.x, z: pl.z } : undefined, indoors: true } : { kind: k, placeId: k, indoors: true }; };
    switch (o.id.split(':')[0]) {
      case 'rest': this.st.care.restUntil = t + 2; return { minutes: 120, goalPatch: { kind: 'home', placeId: 'home', indoors: true, note: 'resting, unwell' } };
      case 'medicine': return { minutes: 3 };
      case 'pharmacy': return { minutes: 15, cost: 1500, goalPatch: p('pharmacy') };
      case 'clinic': return { minutes: o.id === 'clinic' ? 75 : 45, cost: o.id === 'clinic:fluShot' ? 3500 : 1500, goalPatch: p('clinic') };
      case 'callInSick': return { minutes: 5 };
      case 'ambulance': {
        const env = this._env || readEnv({ ...ctx, t }, this.deps, this.st);
        this._rescue({ ...ctx, t }, env, this._vitalRaw(), { witness: { role: 'self', how: 'he called 119 himself' }, reason: 'called' });
        return { minutes: 40, goalPatch: { kind: 'stay', note: 'waiting for the ambulance' } };
      }
      case 'rehab': return { minutes: 30, goalPatch: { kind: 'home', placeId: 'home', indoors: true, note: 'rehab exercises' } };
      case 'stretch': return { minutes: 15, goalPatch: { kind: 'home', placeId: 'home', indoors: true, note: 'stretching' } };
      default: return null;
    }
  },

  end(o, ctx = {}) {
    if (!o || !this.st) return;
    const t = num(ctx.t, this.st.lastT), C = { ...ctx, t }, pend = this.st.care.pending[o.id]; delete this.st.care.pending[o.id];
    if (!pend) return;
    const [k, arg] = o.id.split(':');
    switch (k) {
      case 'rest': this._emit('selfCare', { perceived: true, effects: { kind: 'rest', hours: r2(t - pend.beginT) }, text: 'rested at home' }); break;
      case 'medicine': {
        const ok = safe(() => this._hub('home')?.take?.(arg));
        if (ok) this._takeMed(arg, C, [], arg === 'shippu' ? this._pain._where : null, 'home');
        break;
      }
      case 'pharmacy': this._pharmacyVisit(C); break;
      case 'clinic': if (arg === 'fluShot') this._fluShot(C); else this._clinicVisit(C, { followUp: arg === 'followUp' }); break;
      case 'callInSick': this._callInSick(C, 'phoned'); break;
      case 'rehab': {
        const r = this.st.care.rehab; if (!r) break;
        r.sessions++; r.lastDay = dateOf(t).day; this.st.fitness = clamp(this.st.fitness + 0.002, 0.05, 1);
        for (const c of this.st.conds) if (r.uids.includes(c.uid)) c.tx.rehab = true;
        this._emit('rehab', { perceived: true, causes: [r.ev].filter(Boolean), effects: { sessions: r.sessions, what: r.what }, text: `did his rehab exercises (${r.what})` });
        break;
      }
      case 'stretch': this.st.today.stretchMin += 15; break;
      default: break;
    }
  },

  // ---------------------------------------------------------------- self-care, pharmacy, clinic
  _pharmacyVisit(ctx) {
    const st = this.st, t = ctx.t, T = this.temperature(), place = this._place('pharmacy'), bought = [], advice = [];
    const visit = this._emit('pharmacyVisit', { perceived: true, place: place?.name || 'the pharmacy', actors: [this.who, 'the pharmacist'], text: 'asked the pharmacist for advice' });
    const want = [];
    if (this.st.conds.some((c) => (c.id === 'cold' || c.id === 'flu') && c.phase !== 'incubating')) want.push('coldRemedy');
    else if (T >= 37.5) want.push('antipyretic');
    if ((this._pain._max || 0) >= 3 && !want.includes('coldRemedy')) want.push('painkiller');
    const loc = this._pain._where; if (loc && /Back|shoulder|knee|neck|ankle/.test(loc) && this._pain[loc] >= 3) want.push('shippu');
    if (this._has('gastro') || st.intake.hydration < 0.45) want.push('rehydration');
    for (const id of want.slice(0, 2)) {
      const md = MEDS[id]; bought.push({ what: md.name, totalYen: md.priceYen, insured: false });
      this._takeMed(id, ctx, [visit], id === 'shippu' ? loc : null, 'pharmacy');
      safe(() => this._hub('home')?.add?.(id, (md.unitsPerPack || 1) - 1, { cause: visit }));
    }
    const wounds = st.conds.filter((c) => CONDS[c.id].infects && !c.tx.cleaned);
    if (wounds.length) { bought.push({ what: 'antiseptic and dressings', totalYen: 600, insured: false }); for (const c of wounds) c.tx.cleaned = true; }
    if (T >= 38.5) advice.push('The pharmacist said a fever that high needs a doctor.');
    if (st.conds.some((c) => c.id === 'fracture' || c.id === 'concussion' || c.id === 'woundInfection' || (c.id === 'sprain' && c.sev > 0.45))) advice.push('The pharmacist told me to get it looked at by a doctor.');
    if (this._has('flu')) advice.push('The pharmacist said it might be the flu and to see a doctor for a test.');
    st.care.advice = [...(st.care.advice || []), ...advice.map((a) => ({ t: r3(t), text: a, by: 'pharmacist' }))].slice(-6);
    this._bill(bought, place?.name || 'the pharmacy', [visit], { insured: false });
    this._episode('pharmacy', t, { place: place?.name || null, bought: bought.map((b) => b.what), advice });
  },

  _clinicVisit(ctx, { followUp = false, referral = false } = {}) {
    const st = this.st, t = ctx.t, place = this._place('clinic'), name = place?.name || 'the clinic';
    const first = t - st.care.lastClinicT > 30 * 24;
    const items = [{ what: first ? 'first consultation' : 'consultation', totalYen: first ? 2910 + 1000 : 750 + 500, insured: true }];
    const visit = this._emit('clinicVisit', { perceived: true, place: name, actors: [this.who, `the doctor at ${name}`], effects: { followUp }, text: `saw the doctor at ${name}`, line: `clinic visit (${name})${followUp ? ' — follow-up' : ''}` });
    st.care.lastClinicT = t;
    const advice = [], rx = []; let refer = null;
    for (const c of st.conds) {
      if (c.phase === 'incubating') continue;
      const r = this._treat(c, 'clinic', ctx, visit);
      items.push(...r.items); advice.push(...r.advice); rx.push(...r.rx);
      if (r.refer && !refer) refer = r.refer;
    }
    if (followUp) for (const f of st.care.followUps) if (!f.done && Math.abs(t - f.t) < 48) f.done = true;
    if (rx.length) items.push({ what: 'pharmacy dispensing', totalYen: 1000, insured: true });
    this._bill(items, name, [visit], { insured: true });
    this._episode('clinic', t, { place: name, followUp, diagnoses: st.conds.filter((c) => st.diagnosed[c.uid]).map((c) => st.diagnosed[c.uid].label), rx, advice, referral: refer });
    if (refer) {
      const env = this._env || readEnv(ctx, this.deps, st);
      this._rescue(ctx, env, this._vitalRaw(), { witness: { role: 'doctor', how: `the doctor at ${name} called an ambulance for a transfer` }, cause: visit, reason: refer });
    }
  },

  /** One condition, one setting: tests, treatment, diagnosis, advice. Returns the billable items. */
  _treat(c, setting, ctx, visitId) {
    const st = this.st, t = ctx.t, def = CONDS[c.id], items = [], advice = [], rx = [];
    let refer = null, label = def.dx;
    const region = c.region ? ` (${c.region})` : '';
    const prescribe = (id) => { if (st.meds.some((m) => m.id === id && (m.dosesLeft > 0 || m.untilT > t))) return; this._takeMed(id, ctx, [visitId], null, setting); rx.push(id); items.push({ what: MEDS[id].name, totalYen: MEDS[id].priceYen, insured: true }); };
    const sinceOnset = t - c.onsetT;
    switch (c.id) {
      case 'cold': advice.push('Rest, drink plenty, it should pass in about a week.'); break;
      case 'flu': {
        items.push({ what: 'influenza rapid test', totalYen: 1500, insured: true });
        if (sinceOnset < 12 && setting === 'clinic') { label = 'probably a cold (the flu test was negative, too early to tell)'; advice.push('Come back if the fever stays up.'); break; }
        if (sinceOnset < 48) { prescribe('antiviral'); c.tx.antiviral = true; }
        else prescribe('rxPainkiller');
        st.care.stayHomeUntil = Math.max(st.care.stayHomeUntil || 0, c.onsetT + 5 * 24);
        advice.push('Stay home from work for five days from when it started, and two days after the fever is gone.');
        break;
      }
      case 'pneumonia': {
        items.push({ what: 'chest X-ray', totalYen: 2100, insured: true });
        if (setting === 'clinic' && c.sev > 0.6) { refer = 'pneumonia'; advice.push('The doctor wants me in hospital.'); break; }
        prescribe('antibiotics'); c.tx.antibiotics = true; if (c.phase === 'plateau' || c.phase === 'rising') c.phase = 'recovering';
        advice.push('Finish all the antibiotics and rest.');
        break;
      }
      case 'gastro': {
        if (st.intake.hydration < 0.35 || setting === 'hospital') { items.push({ what: 'IV drip', totalYen: 3000, insured: true }); st.intake.hydration = Math.max(st.intake.hydration, 0.75); }
        advice.push('Small sips of rehydration drink; no work in the kitchen until it has stopped for two days.');
        st.care.stayHomeUntil = Math.max(st.care.stayHomeUntil || 0, t + 48);
        break;
      }
      case 'heat': {
        items.push({ what: 'cooling and IV fluids', totalYen: 3000, insured: true });
        st.intake.hydration = Math.max(st.intake.hydration, 0.75); st.loads.heat = Math.min(st.loads.heat, 0.5);
        if (setting === 'clinic' && c.sev > 0.55) refer = 'heatstroke';
        st.care.offWorkUntil = Math.max(st.care.offWorkUntil || 0, t + 24);   // the doctor: no hot kitchen today
        advice.push('Stay out of the heat, drink with salt, rest — no work for the rest of the day.');
        break;
      }
      case 'backStrain': prescribe('rxPainkiller'); items.push({ what: 'pain patches', totalYen: 800, insured: true }); this._takeMed('shippu', ctx, [visitId], 'lowerBack', setting); advice.push('Keep moving gently; no heavy lifting for two weeks.'); this._rehabPlan(c, 'back exercises', 21, visitId); break;
      case 'kneeFlare': items.push({ what: 'knee X-ray', totalYen: 2100, insured: true }); prescribe('rxPainkiller'); label = 'wear in the knee joint (osteoarthritis)'; advice.push('Strengthen the thigh muscles, keep the weight down.'); this._rehabPlan(c, 'knee exercises', 42, visitId); break;
      case 'burn': items.push({ what: 'burn dressing', totalYen: 1500, insured: true }); c.tx.dressed = true; c.tx.cleaned = true; advice.push('Keep it covered and dry.'); break;
      case 'cut': if (c.peak >= 0.15) { items.push({ what: 'stitches', totalYen: 5000, insured: true }); c.tx.stitched = true; this._followUp(c, t + 8 * 24, 'stitches out', visitId); } else items.push({ what: 'wound dressing', totalYen: 1000, insured: true }); c.tx.cleaned = true; advice.push('Keep it clean.'); break;
      case 'abrasion': items.push({ what: 'wound cleaning', totalYen: 1000, insured: true }); c.tx.cleaned = true; c.tx.dressed = true; break;
      case 'bruise': advice.push('Just a bruise; ice it.'); break;
      case 'sprain': items.push({ what: 'X-ray', totalYen: 2100, insured: true }, { what: 'support bandage', totalYen: 1500, insured: true }); c.tx.supported = true; advice.push('Keep weight off it for a few days, then gentle exercises.'); this._rehabPlan(c, 'ankle and wrist exercises', 28, visitId); break;
      case 'fracture': {
        items.push({ what: 'X-ray', totalYen: 2100, insured: true });
        label = `a broken ${c.what || 'bone'}`;
        if (c.sev > 0.75 && setting === 'clinic') { refer = 'fracture'; advice.push('The doctor says it needs an operation.'); break; }
        if (!c.tx.immobilised) { items.push({ what: 'cast', totalYen: 6000, insured: true }); c.tx.immobilised = true; }
        if (setting === 'hospital' && c.sev > 0.75 && !c.tx.surgery) { c.tx.surgery = true; items.push({ what: 'surgery (internal fixation)', totalYen: 250000, insured: true }); }
        st.care.noRideUntil = Math.max(st.care.noRideUntil || 0, t + 42 * 24);
        advice.push('No riding the scooter for six weeks; keep the cast dry.');
        this._followUp(c, t + 7 * 24, 'check the cast', visitId); this._followUp(c, t + 28 * 24, 'X-ray the bone', visitId); this._followUp(c, t + 45 * 24, 'cast off', visitId);
        this._rehabPlan(c, `exercises for the ${c.what || 'injury'}`, 60, visitId);
        break;
      }
      case 'concussion': {
        if (setting === 'clinic' && c.sev > 0.35) { refer = 'concussion'; break; }
        if (setting === 'hospital') items.push({ what: 'CT scan', totalYen: 15000, insured: true });
        st.care.noRideUntil = Math.max(st.care.noRideUntil || 0, t + 14 * 24);
        advice.push('Rest my brain: no scooter for two weeks, come back if the headache gets worse.');
        break;
      }
      case 'internal': {
        if (setting === 'clinic') { refer = 'internal'; break; }
        if (!c.tx.surgery) { c.tx.surgery = true; items.push({ what: 'emergency surgery', totalYen: 600000, insured: true }); c.phase = 'recovering'; }
        break;
      }
      case 'woundInfection': prescribe('antibiotics'); c.tx.antibiotics = true; if (c.phase !== 'recovering') c.phase = 'recovering'; advice.push('Take all the antibiotics.'); break;
      case 'hangover': advice.push('The doctor said to go easy on the drink.'); break;
      default: break;
    }
    if (!refer || setting === 'hospital') st.diagnosed[c.uid] = { label: label + (c.id === 'fracture' ? '' : region ? '' : ''), cond: c.id, region: c.region, t: r3(t), by: setting === 'hospital' ? 'the hospital' : 'the clinic', advice: advice.slice() };
    return { items, advice, rx, refer };
  },

  _followUp(c, due, what, cause) {
    const f = this.st.care.followUps;
    // one appointment per condition and purpose: a later visit for the same fracture doesn't book the series again
    if (f.some((x) => x.uid === c.uid && x.what === what && !x.done && !x.missed)) return;
    f.push({ t: r3(due), uid: c.uid, what, done: false, missed: false, cause }); this._trim(f, 40, 'followups'); },
  /** Daily: an appointment more than three days past is missed; a missed fracture check heals worse (chronic gain ×1.5). */
  _checkFollowUps(t) {
    for (const f of this.st.care.followUps) {
      if (f.done || f.missed || t < f.t + 72) continue;
      f.missed = true;
      const c = this.st.conds.find((x) => x.uid === f.uid); if (c) c.missedFollowUp = true;
      this._emit('missedFollowUp', { perceived: true, causes: [f.cause].filter(Boolean), effects: { what: f.what, uid: f.uid }, text: `missed a clinic follow-up (${f.what})` });
    }
  },
  _rehabPlan(c, what, days, cause) {
    const r = this.st.care.rehab, t = this.st.lastT;
    if (r && r.untilT > t) { r.untilT = Math.max(r.untilT, t + days * 24); if (!r.uids.includes(c.uid)) r.uids.push(c.uid); return; }
    this.st.care.rehab = { what, startT: r3(t), untilT: r3(t + days * 24), uids: [c.uid], sessions: 0, lastDay: null, ev: cause };
  },
  _fluShot(ctx) {
    const t = ctx.t, place = this._place('clinic'), season = this._fluSeason(t);
    const id = this._emit('vaccinated', { perceived: true, place: place?.name || 'the clinic', effects: { vaccine: 'influenza', season }, text: 'had a flu shot', line: `flu shot for the ${season}/${season + 1} season` });
    this.st.immunity.fluShot = { season, t: r3(t), ev: id };
    this._bill([{ what: 'influenza vaccination (self-pay under 65)', totalYen: 3500, insured: false }], place?.name || 'the clinic', [id], { insured: false });
    this._episode('fluShot', t, { place: place?.name || null });
  },
  _callInSick(ctx, how) {
    const t = ctx.t, c = dateOf(t), st = this.st;
    if (st.care.sickCalls[c.day]) return null;
    const felt = this.perception(ctx).facts.slice(0, 2).join(' ');
    const causes = st.conds.filter((x) => x.phase !== 'incubating').map((x) => x.ev).filter(Boolean);
    const id = this._emit('callInSick', { perceived: true, causes, actors: [this.who], place: this._workName(), effects: { day: c.day, shift: this._shift().shift, how, reason: felt, employer: this._workName() },
      text: `called ${this._workName()} to say he can't work today`, line: how === 'hospital' ? `${this._workName()} told he is in hospital (missed shift)` : `· ${this.who} phones ${this._workName()}: he can't come in today` });
    st.care.sickCalls[c.day] = id;
    const keys = Object.keys(st.care.sickCalls).map(Number).sort((a, b) => a - b); while (keys.length > 60) delete st.care.sickCalls[keys.shift()];
    return id;
  },
  _episode(kind, t, extra) { const e = { kind, t: r3(t), ...extra }; this.st.care.episodes.push(e); this._trim(this.st.care.episodes, this.cfg.keepCare, 'care'); return e; },

  /** A bill for the economy module: NHI 30% on insured items, self-pay otherwise. */
  _bill(items, payee, causes, { insured = true, capped = false } = {}) {
    if (!items.length) return null;
    const total = items.reduce((a, i) => a + i.totalYen, 0), insuredTotal = items.filter((i) => i.insured).reduce((a, i) => a + i.totalYen, 0);
    let amount = yen10(insuredTotal * this.cfg.copay + (total - insuredTotal));
    if (capped) amount = Math.min(amount, capped);
    return this._emit('bill', { perceived: true, causes, actors: [this.who, payee], place: payee,
      effects: { amount, payee, category: 'medical', items, insurance: { scheme: 'NHI', copay: this.cfg.copay, totalYen: total, monthlyCap: capped || null } },
      text: `medical bill at ${payee}: ¥${amount}` });
  },

  // ---------------------------------------------------------------- the rescue path (vital floor)
  _witness(ctx, env) {
    const near = env.nearby || [], pick = near.find((n) => n.coworker) || near[0];
    if (env.inpatient) return { role: 'nurse', how: 'a nurse on the ward noticed' };
    if (pick) return { role: pick.coworker ? 'coworker' : 'bystander', id: pick.id ?? null, name: pick.name || null, how: `${pick.name || 'someone nearby'} saw and called 119` };
    if (env.atWork) return { role: 'coworker', how: `a coworker at ${this._workName()} saw him go down and called 119` };
    if (this.isConscious()) return { role: 'self', how: 'he managed to call 119 himself' };
    if (env.atHome) return { role: 'neighbour', how: 'a neighbour heard him fall and called 119' };
    return { role: 'passer-by', how: 'a passer-by found him and called 119' };
  },

  _rescue(ctx, env, v, opt = {}) {
    const st = this.st, t = ctx.t;
    const worst = [...st.conds].sort((a, b) => b.sev * (CONDS[b.id].lethal || 0.2) - a.sev * (CONDS[a.id].lethal || 0.2));
    const causes = [opt.cause, ...worst.slice(0, 3).map((c) => c.ev), { cond: 'vital', value: r3(v) }].filter(Boolean);
    if (st.care.inpatient) {
      // already in hospital: the doctors catch it in time (rate-limited)
      if (st.care.inpatient.icuT && t - st.care.inpatient.icuT < 6) return;
      st.care.inpatient.icuT = r3(t);
      const id = this._emit('treatment', { perceived: 'partial', causes, place: st.care.inpatient.place, actors: [this.who, 'the hospital doctors'], effects: { intensive: true, vitalFloor: v < this.cfg.vitalFloor + 0.05 },
        text: 'the doctors caught it in time', line: 'the doctors catch the turn in time (intensive treatment)' });
      for (const c of st.conds) { this._treat(c, 'hospital', ctx, id); if (c.sev * (CONDS[c.id].lethal || 0) > 0.4) { c.sev = r3(c.sev * 0.7); c.phase = 'recovering'; } }
      st.care.inpatient.until = Math.max(st.care.inpatient.until, t + 3 * 24);
      return;
    }
    if (st.care.rescue) return;
    const w = opt.witness || this._witness(ctx, env);
    const em = this._emit('emergency', { perceived: this.isConscious() ? true : 'partial', causes, place: env.place, actors: [this.who, w.name || w.role], effects: { witness: w, reason: opt.reason || 'critical' },
      text: `emergency: ${w.how}`, line: `emergency (${opt.reason || 'critical'}): ${w.how}` });
    const amb = this._emit('ambulance', { perceived: true, causes: [em], place: env.place, actors: ['ambulance crew', this.who], effects: { calledBy: w.role, arriveInMin: 10 },
      text: 'an ambulance was called', line: `· an ambulance comes for ${this.who}` });
    st.care.rescue = { startT: r3(t), arriveT: r3(t + 10 / 60), admitT: r3(t + 40 / 60), stage: 'called', em, amb, witness: w, reason: opt.reason || 'critical', vAtCall: r3(v), from: env.place };
    this._episode('ambulance', t, { witness: w, reason: opt.reason || 'critical', vital: r3(v) });
  },

  _rescueStep(ctx, env) {
    const r = this.st.care.rescue; if (!r) return;
    const t = ctx.t;
    if (r.stage === 'called' && t >= r.arriveT) {
      r.stage = 'transport';
      // paramedics stabilise: oxygen, fluids, cooling
      this.st.intake.hydration = Math.max(this.st.intake.hydration, 0.55);
      this.st.loads.heat = Math.min(this.st.loads.heat, 1.2);
      this._emit('ambulanceArrived', { perceived: this.isConscious(), causes: [r.amb], actors: ['ambulance crew'], text: 'the paramedics arrived and stabilised him', line: 'paramedics arrive and stabilise him' });
    }
    if (r.stage === 'transport' && t >= r.admitT) { this.st.care.rescue = null; this._admit(ctx, { causes: [r.amb], via: 'ambulance', reason: r.reason }); }
  },

  _admit(ctx, { causes = [], via = 'ambulance', reason = 'critical' } = {}) {
    const st = this.st, t = ctx.t, p = this._place('hospital'), place = p?.name || 'the hospital';
    const adm = this._emit('hospitalAdmit', { perceived: true, causes, place, actors: [this.who, 'the emergency department'], effects: { via, reason, placeId: p?.id ?? 'hospital' },
      text: `taken to ${place}`, line: `admitted to ${place} (${reason})` });
    const items = [{ what: 'emergency department', totalYen: 12000, insured: true }];
    let days = 0;
    for (const c of st.conds) {
      if (c.phase === 'incubating') continue;
      const r = this._treat(c, 'hospital', ctx, adm); items.push(...r.items);
      if (c.phase !== 'recovering' && (CONDS[c.id].type !== 'injury' || c.id === 'internal')) c.phase = 'recovering';
      if (c.id === 'heat') { st.loads.heat = 0.3; c.sev = r3(Math.min(c.sev, 0.45)); }
      const need = c.id === 'fracture' && !c.tx.surgery ? 0 : (CONDS[c.id].inpatientDays || 0) * clamp(c.sev / 0.6, 0.3, 1.5);
      if (need >= 1 && (SERIOUS(c) || c.sev * (CONDS[c.id].lethal || 0) > 0.25 || c.tx.surgery)) days = Math.max(days, need);
    }
    const tx = this._emit('treatment', { perceived: 'partial', causes: [adm], place, actors: [this.who, 'the hospital doctors'], effects: { items: items.map((i) => i.what), vitalFloor: this.st.history.vitalFloor.some((f) => t - f.lastT < 3) },
      text: `treated at ${place}: ${items.map((i) => i.what).join(', ')}`, line: `treated: ${items.map((i) => i.what).join(', ')}` });
    if (days < 1) {
      // emergency room, patched up, home the same day
      this._bill(items, place, [adm, tx], { insured: true });
      this._episode('er', t, { place, reason, items: items.map((i) => i.what) });
      this._emit('discharge', { perceived: true, causes: [tx], place, effects: { sameDay: true, placeId: p?.id ?? 'hospital' }, text: `sent home from ${place} the same day`, line: `sent home from ${place} the same day` });
      this._noteEr(t);
      return;
    }
    days = Math.ceil(days / this.ageFx(t).recoveryMul);
    st.care.inpatient = { since: r3(t), until: r3(t + days * 24), place, placeId: p?.id ?? 'hospital', adm, reason, days: 0, plannedDays: days, items: items.slice(), dayTotals: [], meals: 0, icuT: null };
    this._episode('hospital', t, { place, reason, plannedDays: days });
  },

  _inpatientStep(ctx, env, dh) {
    const ip = this.st.care.inpatient; if (!ip) return;
    const t = ctx.t, c = dateOf(t), day = c.day;
    if (ip.lastDay !== day) {
      if (ip.lastDay != null) {
        ip.days++; ip.meals += 3; ip.dayTotals.push({ m: `${dateOf(t - 1).y}-${dateOf(t - 1).m}`, yen: 38000 });
        this._emit('hospitalDay', { perceived: true, causes: [ip.adm], place: ip.place, effects: { day: ip.days, conds: this.st.conds.map((x) => `${x.id}:${r2(x.sev)}`) }, text: `day ${ip.days} in ${ip.place}`, line: `hospital day ${ip.days} (${this.st.conds.map((x) => `${x.id} ${r2(x.sev)}`).join(', ') || 'recovering'})` });
      }
      ip.lastDay = day;
      // a workday in hospital is a missed shift; Ramen Hoshi is told
      const { daysOff } = this._shift();
      if (!daysOff.includes(c.dow) && !this.st.care.sickCalls[day]) this._callInSick(ctx, 'hospital');
    }
    if (t >= ip.until && c.hour >= 10 && c.hour < 16) {
      const still = this.st.conds.filter((x) => SERIOUS(x) || x.sev * (CONDS[x.id].lethal || 0) > 0.25);
      if (still.length) {
        ip.until = r3(t + 24);
        this._emit('stayExtended', { perceived: true, causes: still.map((x) => x.ev).filter(Boolean), place: ip.place, text: 'the doctors kept him another day', line: `kept in another day (${still.map((x) => x.id).join(', ')})` });
      } else this._discharge(ctx);
    }
  },

  _discharge(ctx) {
    const st = this.st, ip = st.care.inpatient, t = ctx.t; if (!ip) return;
    st.care.inpatient = null;
    // bills: one per calendar month, the high-cost cap applied to the insured part; meals are separate
    const byMonth = {};
    for (const d of ip.dayTotals) byMonth[d.m] = (byMonth[d.m] || 0) + d.yen;
    const first = Object.keys(byMonth)[0] || `${dateOf(t).y}-${dateOf(t).m}`; byMonth[first] = (byMonth[first] || 0) + ip.items.reduce((a, i) => a + i.totalYen, 0);
    this._noteEr(t);
    const dis = this._emit('discharge', { perceived: true, causes: [ip.adm], place: ip.place, effects: { days: ip.days, placeId: ip.placeId }, text: `discharged from ${ip.place} after ${ip.days} days`, line: `discharged from ${ip.place} after ${ip.days} days` });
    for (const [m, total] of Object.entries(byMonth)) this._bill([{ what: `inpatient care (${m})`, totalYen: total, insured: true }], ip.place, [ip.adm, dis], { insured: true, capped: this.cfg.monthlyCap });
    if (ip.meals) this._bill([{ what: `hospital meals ×${ip.meals}`, totalYen: ip.meals * this.cfg.hospitalMealYen, insured: false }], ip.place, [dis], { insured: false });
    // follow-ups and rehab after a stay; the lesson he keeps
    for (const c of st.conds) if (!st.care.followUps.some((f) => f.uid === c.uid && !f.done)) this._followUp(c, t + 7 * 24, 'check after the hospital', dis);
    if (ip.days >= 4) { st.care.rehab ||= null; this._rehabPlan(st.conds[0] || { uid: 'stay' }, 'getting my strength back', 30, dis); }
    if (ip.days >= 3) this._trauma('my health', clamp(ip.days / 10, 0.3, 1), [ip.adm, dis], 'I\'m not as young as I think.');
    this._episode('discharge', t, { place: ip.place, days: ip.days });
  },

  /** What the emergency department last saw: the ambulance option comes back only if things get worse than this. */
  _noteEr(t) { this.st.care.lastEr = { t: r3(t), vital: r3(this._vitalRaw()), sev: Object.fromEntries(this.st.conds.map((c) => [c.uid, r3(c.sev)])) }; },

  // ---------------------------------------------------------------- constraints other modules respect
  constraints(ctx = {}) {
    if (!this.st) this.load(null, ctx);
    const st = this.st, t = num(ctx.t, st.lastT), p = this._pain || {}, T = this.temperature(), fx = this.ageFx(t);
    const has = (id, s = 0) => st.conds.some((c) => c.id === id && c.phase !== 'incubating' && c.sev > s);
    const frac = (re) => st.conds.some((c) => c.id === 'fracture' && re.test(c.region || ''));
    const why = { work: [], ride: [] };
    if (st.care.inpatient) why.work.push('in hospital');
    if (T >= 38) why.work.push('fever');
    if (has('gastro', 0.1)) why.work.push('stomach bug (food handling)');
    if (frac(/hand|arm|shoulder/)) why.work.push('broken arm');
    if (frac(/ankle|knee|foot|hip/) && st.conds.some((c) => c.id === 'fracture' && /ankle|knee|foot|hip/.test(c.region || '') && c.sev > 0.25)) why.work.push('broken leg (a standing job)');
    if (has('concussion', 0.3)) why.work.push('concussion');
    if ((p.lowerBack || 0) >= 7) why.work.push('back');
    if (has('heat', 0.3)) why.work.push('heat exhaustion');
    if (st.care.stayHomeUntil > t && st.conds.some((c) => (c.id === 'flu' || c.id === 'gastro') && st.diagnosed[c.uid])) why.work.push('doctor: stay home');
    if (st.care.offWorkUntil > t) why.work.push('doctor: no work today');
    if (st.conds.some((c) => (c.id === 'burn' || c.id === 'cut') && c.sev > 0.35)) why.work.push('hand injury');
    if (this._vitalRaw() < 0.5) why.work.push('too ill');
    if (st.care.inpatient || st.care.rescue) why.ride.push('in hospital');
    if (frac(/hand|arm|shoulder|ankle|knee|foot|hip/)) why.ride.push('broken bone');
    if (has('concussion', 0.05)) why.ride.push('head injury');
    if (st.intake.alcoholG >= 2) why.ride.push('been drinking');
    if (this._medActive('coldRemedy')) why.ride.push('drowsy cold medicine');
    if (st.conds.some((c) => c.id === 'sprain' && c.sev > 0.3)) why.ride.push('sprain');
    if (T >= 38.5) why.ride.push('fever');
    if (has('heat', 0.2)) why.ride.push('dizzy from heat');
    let sys = 0; for (const c of st.conds) if (CONDS[c.id].type !== 'injury' && c.phase !== 'incubating') sys = Math.max(sys, c.sev);
    const leg = this._legPain(), legFrac = frac(/ankle|knee|foot|hip/);
    // walking pace: a sore ankle or knee (a sprain, a bruise) slows a person to ~60–80 % of their pace, never to a crawl;
    // only a broken leg (crutches) halves it and can bring it down to a quarter with fever and exhaustion on top
    // (gait studies: antalgic gait 0.6–0.8 × comfortable speed; crutch gait ≈ 0.4–0.5 ×). Tiredness and illness shave a
    // little more; the floor without a fracture is half his pace.
    const legMul = legFrac ? 0.5 : Math.max(0.6, 1 - 0.04 * leg);
    const speedMul = r2(clamp(legMul * (1 - 0.1 * this.fatigue()) * (1 - 0.3 * sys) * (1 - 0.003 * Math.max(0, fx.effectiveAge - 50)), legFrac ? 0.25 : 0.5, 1));
    const appetiteMul = r2(clamp(1 - 0.6 * sys - (has('gastro') ? 0.5 : 0) - 0.4 * this._sevOf('hangover'), 0.1, 1.2));
    const sleepNeedMul = r2(this._sleepNeed() / this.cfg.sleepNeedH);
    const conscious = this.isConscious();
    const mustRest = !!st.care.inpatient || this._vitalRaw() < 0.55 || T >= 38.5 || has('concussion', 0.4) || has('heat', 0.2) || has('gastro', 0.4) || !conscious;
    return {
      cantWork: why.work.length > 0, cantWorkWhy: why.work, mustRest, speedMul, appetiteMul, sleepNeedMul,
      canRideScooter: why.ride.length === 0, cantRideWhy: why.ride,
      canLift: !(has('backStrain', 0.2) || frac(/hand|arm|shoulder/) || (p.lowerBack || 0) >= 6),
      confinedTo: st.care.inpatient ? { kind: 'hospital', place: st.care.inpatient.place, placeId: st.care.inpatient.placeId, until: st.care.inpatient.until } : st.care.rescue ? { kind: 'ambulance', until: st.care.rescue.admitT } : null,
      conscious, energyDecayMul: r2(1 + 0.6 * sys + 0.04 * Math.min(10, st.sleep.debtH)),
      naturalWakeHour: r2(5.6 + fx.wakeShiftH), sleepiness: r2(st.sleep.S),
      advised: { noRideUntil: st.care.noRideUntil || null, stayHomeUntil: st.care.stayHomeUntil || null },
    };
  },
};

export const DOW_NAMES = DOW;
