// body/feel.mjs: what he can feel (perception, promptCard), what others can see (snapshot), and the full truth (observe).
// Hidden rules (§0.5): perception never carries numbers or diagnoses he couldn't know; a diagnosis appears only after a
// doctor gave it (st.diagnosed).
import { CONDS, MEDS, REGIONS, REGION_WORDS, PAIR_WORDS, ageEffects } from './config.mjs';
import { clamp, r2, r3, num, dateOf } from './util.mjs';

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const hoursWords = (h) => {
  const half = Math.round(h * 2) / 2, whole = Math.floor(half);
  if (half < 1) return 'barely an hour';
  return `about ${WORDS[Math.min(12, whole)]}${half - whole ? ' and a half' : ''} hour${half === 1 ? '' : 's'}`;
};
const daysWords = (d) => (d <= 1 ? 'a day or so' : d < 13 ? `about ${WORDS[Math.round(d)]} days` : d < 21 ? 'a couple of weeks' : 'weeks');
const level = (p) => (p >= 8 ? 'is agony' : p >= 6 ? 'really hurts' : p >= 4 ? 'hurts' : p >= 2.5 ? 'aches' : 'feels stiff');
const CONTEXT = { lowerBack: ' when I bend', upperBack: '', knee: ' on the stairs', ankle: ' when I put weight on it', foot: ' from standing', hand: '', shoulder: '', head: '', abdomen: '', chest: ' when I breathe in', neck: ' when I turn my head', hip: ' when I walk', arm: '' };

/** First-person symptoms for one condition, by stage, without naming it unless a doctor did. */
function felt(c, dx) {
  const s = c.sev, rec = c.phase === 'recovering';
  switch (c.id) {
    case 'cold': return rec ? ['There\'s a leftover cough and a stuffy nose.'] : s < 0.12 ? ['My throat feels scratchy.'] : ['My nose is running and my head feels stuffy.', 'I keep sneezing.'];
    case 'flu': return rec ? ['I\'m still weak and washed out after being so ill.'] : ['Every muscle aches and I\'m shivering.', 'I feel terrible, completely drained.'];
    case 'pneumonia': return rec ? ['My chest still feels tight and I tire quickly.'] : ['I can\'t stop coughing and it hurts to breathe in.', 'I\'m short of breath.'];
    case 'gastro': return rec ? ['My stomach is still delicate.'] : ['My stomach is churning and I keep running to the toilet.', 'I feel weak and can\'t keep anything down.'];
    case 'hangover': return ['My head is pounding from last night and I feel queasy.'];
    case 'heat': return s > 0.55 ? ['Everything is spinning; I feel like I might pass out.'] : ['I feel dizzy and sick in this heat.'];
    case 'backStrain': return [rec && s < 0.2 ? 'My back is still tender from when it went.' : 'My lower back seized up; it hurts to bend or lift.'];
    case 'kneeFlare': return [`${c.region === 'kneeL' ? 'My left' : 'My right'} knee is swollen and sore.`];
    case 'burn': return [s > 0.2 ? 'The burn on my hand throbs and has blistered.' : 'The burn on my hand stings.'];
    case 'cut': return [c.tx?.stitched ? 'The stitched cut on my hand pulls when I grip.' : 'The cut on my hand throbs.'];
    case 'abrasion': return ['The scrapes sting.'];
    case 'bruise': return ['I\'m bruised and sore where I landed.'];
    case 'sprain': return [/ankle/.test(c.region) ? 'My ankle is swollen and it hurts to walk on it.' : 'My wrist is swollen and weak.'];
    case 'fracture': return [c.tx?.immobilised ? `My ${c.what || 'arm'} is in a cast; it aches.` : `My ${c.what || 'arm'} is swollen and I can't use it; something is badly wrong.`];
    case 'concussion': return ['My head aches and I feel foggy; light hurts my eyes.'];
    case 'internal': return ['There\'s a deep pain in my belly and I feel faint.'];
    case 'woundInfection': return ['The wound has gone red, hot and throbbing.'];
    default: return [];
  }
}

export const feelMethods = {
  perception(ctx = {}) {
    if (!this.st) this.load(null, ctx);
    const st = this.st, t = num(ctx.t, st.lastT), facts = [], cues = [], p = this._pain || {}, T = this.temperature();
    const ip = st.care.inpatient;
    if (ip) { facts.push(`I'm in a bed at ${ip.place}.`); const left = (ip.until - t) / 24; if (left > 0) facts.push(`The doctors say I can go home in ${daysWords(left)}.`); cues.push('in hospital'); }
    if (st.care.rescue) { facts.push('An ambulance is coming for me.'); cues.push('ambulance'); }
    if (!this.isConscious()) { facts.push('Everything is dim and far away.'); cues.push('barely conscious'); return { facts, cues }; }
    // last night
    const n = st.sleep.nights[st.sleep.nights.length - 1], h = dateOf(t).hour;
    if (n && !n.missed && t - n.endT < 10 && h < 14) {
      facts.push(`I slept ${hoursWords(n.sleptH)}${n.quality < 0.62 ? ', badly' : ''}${n.wakings >= 3 ? ', waking again and again' : n.wakings === 2 ? ', waking a couple of times' : ''}.`);
      if (n.endT && dateOf(n.endT).hour < 5.3) facts.push('I woke before dawn and couldn\'t get back to sleep.');
    }
    if (st.sleep.debtH > 5) { facts.push('I\'ve been short of sleep for days.'); cues.push('short of sleep'); }
    else if (st.sleep.S > 0.75 && !st.sleep.night) { facts.push('I\'m drowsy.'); cues.push('drowsy'); }
    // fever
    if (T >= 38.5) { facts.push('I\'m burning up and shivery.'); cues.push('fever'); }
    else if (T >= 37.8) { facts.push('I feel feverish.'); cues.push('fever'); }
    else if (T >= 37.3) facts.push('I feel a bit warm and off.');
    // conditions (felt, or as the doctor named them)
    for (const c of st.conds) {
      if (c.phase === 'incubating' || c.sev < 0.03) continue;
      const dx = st.diagnosed[c.uid];
      for (const f of felt(c, dx).slice(0, 1)) facts.push(f);
      if (dx) { facts.push(`The doctor said it's ${dx.label}.`); if (dx.advice?.[0]) facts.push(`The doctor told me: ${dx.advice[0]}`); }
      cues.push(c.id === 'cold' || c.id === 'flu' || c.id === 'pneumonia' ? 'cough' : c.id === 'hangover' ? 'hungover' : CONDS[c.id].type === 'injury' ? 'hurt' : 'unwell');
    }
    // pain map (pairs merged), only what's noticeable
    const seen = new Set(), list = [];
    for (const r of REGIONS) {
      if (seen.has(r) || (p[r] || 0) < 1.5) continue;
      const base = r.replace(/[LR]$/, ''), pair = base !== r ? [base + 'L', base + 'R'] : [r];
      const both = pair.length === 2 && (p[pair[0]] || 0) >= 1.5 && (p[pair[1]] || 0) >= 1.5;
      for (const x of pair) seen.add(x);
      const v = both ? Math.max(p[pair[0]], p[pair[1]]) : p[r];
      const words = both ? PAIR_WORDS[base] : REGION_WORDS[r];
      list.push({ v, text: `${words[0].toUpperCase()}${words.slice(1)} ${both ? level(v).replace(/^is /, 'are ').replace(/^(hurts|aches|feels)/, (m) => ({ hurts: 'hurt', aches: 'ache', feels: 'feel' })[m]) : level(v)}${CONTEXT[base] ?? ''}.`, region: r });
    }
    list.sort((a, b) => b.v - a.v);
    for (const x of list.slice(0, 3)) { facts.push(x.text); if (x.v >= 4) cues.push(`${x.region.replace(/[LR]$/, '')} pain`); }
    for (const [r, ch] of Object.entries(st.chronic)) if (ch.kind === 'old injury' && ch.level >= 0.8 && (p[r] || 0) >= 1) { facts.push(`${REGION_WORDS[r][0].toUpperCase()}${REGION_WORDS[r].slice(1)} hasn't been right since I hurt it.`); break; }
    // fluids, drink, heat, tiredness
    const ix = st.intake;
    if (ix.hydration < 0.3) { facts.push('My mouth is dry and I feel weak.'); cues.push('thirsty'); }
    else if (ix.hydration < 0.45) { facts.push('I\'m thirsty.'); cues.push('thirsty'); }
    if (ix.alcoholG > 40) facts.push('I\'m quite drunk.'); else if (ix.alcoholG > 12) facts.push('I\'ve had a few drinks.');
    if (ix.caffeineMg > 220) facts.push('I\'m jittery from all the coffee.');
    if (st.loads.heat > 0.6 && !this._has('heat')) facts.push('The heat is getting to me.');
    const f = this.fatigue(); if (f > 0.72 && !st.sleep.night) { facts.push('I\'m worn out.'); cues.push('worn out'); }
    if (st.loads.feet > 2.5 && (p.footL || 0) < 1.5) facts.push('My legs are heavy from standing.');
    // what he took, what he was told
    for (const m of st.meds) if (m.untilT > t && (MEDS[m.id].painMul || MEDS[m.id].symptomMul)) { facts.push(`I took ${MEDS[m.id].name} a while ago.`); break; }
    for (const a of st.care.advice || []) if (t - a.t < 48) { facts.push(a.text); break; }
    const fu = st.care.followUps.find((x) => !x.done && !x.missed && x.t - t > -24 && x.t - t < 48);
    if (fu) facts.push(`I have a follow-up at the clinic soon (${fu.what}).`);
    // weight he'd notice in his clothes
    const old = st.days.length > 50 ? st.days[st.days.length - 50].weightKg : null;
    if (old != null && st.weightKg - old > 2) facts.push('My trousers feel tighter lately.');
    if (old != null && old - st.weightKg > 2) facts.push('My belt feels looser lately.');
    return { facts: [...new Set(facts)].slice(0, 10), cues: [...new Set(cues)].slice(0, 6) };
  },

  promptCard(ctx = {}, purpose = 'plan') {
    const { facts } = this.perception(ctx);
    const pick = purpose === 'chat' ? facts.slice(0, 2) : facts.slice(0, 6);
    let s = pick.length ? pick.join(' ') : 'I feel alright, just the usual stiffness in my lower back.';
    if (s.length > 390) s = s.slice(0, 387).replace(/\s+\S*$/, '') + '…';
    return `Body: ${s}`;
  },

  /** For ctx.body and other modules: the truth they need, plus what anyone near him could SEE. */
  snapshot(ctx = {}) {
    if (!this.st) this.load(null, ctx);
    const st = this.st, p = this._pain || {}, T = this.temperature(), signs = [];
    const active = st.conds.filter((c) => c.phase !== 'incubating');
    if (active.some((c) => ['cold', 'flu', 'pneumonia'].includes(c.id) && c.sev > 0.1)) signs.push('coughing');
    if (active.some((c) => c.id === 'cold' && c.phase !== 'recovering')) signs.push('sniffling');
    if (this._legPain() >= 4 || active.some((c) => (c.id === 'sprain' || c.id === 'fracture') && /ankle|knee|foot|hip/.test(c.region || ''))) signs.push('limping');
    if (active.some((c) => c.id === 'fracture' && c.tx.immobilised)) signs.push(`a cast on his ${active.find((c) => c.id === 'fracture' && c.tx.immobilised).what || 'arm'}`);
    if (active.some((c) => (c.id === 'burn' || c.id === 'cut' || c.id === 'abrasion') && (c.tx.dressed || c.tx.stitched))) signs.push('a bandaged hand');
    if (T >= 38) signs.push('flushed and feverish-looking'); else if (this._has('gastro')) signs.push('pale');
    if ((p.lowerBack || 0) >= 5) signs.push('wincing when he bends');
    if (this._has('hangover')) signs.push('bleary-eyed');
    if (this._has('heat')) signs.push('sweating and unsteady');
    if (this.fatigue() > 0.75) signs.push('looking exhausted');
    if (st.lasting.scars.some((s) => /hand|arm/.test(s.region))) signs.push('an old scar on his hand');
    let ill = 0; for (const c of active) if (CONDS[c.id].type !== 'injury') ill = Math.max(ill, c.sev);
    const fat = this.fatigue();
    return {
      // the fields psyche/home read (0..1 unless named otherwise)
      pain: r2((p._max || 0) / 10), illness: r2(ill), sleepDebt: r2(st.sleep.debtH), energy: r2(1 - fat), hunger: r2(clamp(1 - st.intake.satiety, 0, 1)),
      vital: this.vital, conscious: this.isConscious(), fever: T, fatigue: r2(this.fatigue()), sleepDebtH: r2(st.sleep.debtH), sleepiness: r2(st.sleep.S),
      painMax: p._max || 0, painWhere: p._where || null, hydration: r2(st.intake.hydration), weightKg: r2(st.weightKg), fitness: st.fitness,
      conds: active.map((c) => ({ id: c.id, uid: c.uid, sev: r2(c.sev), phase: c.phase, region: c.region })), contagious: this.contagious(st.lastT),
      visibleSigns: signs, inpatient: !!st.care.inpatient, age: r2(this.age(st.lastT)), constraints: this.constraints({ t: st.lastT }),
    };
  },

  observe() {
    const st = this.st; if (!st) return null;
    const p = this._pain || {}, t = st.lastT, regions = {};
    for (const r of REGIONS) regions[r] = {
      pain: p[r] || 0, conditions: st.conds.filter((c) => c.phase !== 'incubating' && this._condRegions(c).includes(r)).map((c) => c.uid),
      chronic: st.chronic[r] || null, scars: st.lasting.scars.filter((s) => s.region === r),
    };
    return {
      schema: st.schema, t: r3(t), date: dateOf(t).iso, age: r2(this.age(t)), ageEffects: ageEffects(this.age(t), this.cfg.agingScale), agingScale: this.cfg.agingScale,
      vital: this.vital, vitalRaw: r3(this._vitalRaw()), conscious: this.isConscious(), temperature: this.temperature(), fatigue: r2(this.fatigue()),
      regions, painMax: p._max || 0, painWhere: p._where || null,
      conditions: st.conds.map((c) => ({ ...c, label: CONDS[c.id].label, dx: st.diagnosed[c.uid] || null })),
      medications: st.meds.map((m) => ({ ...m, name: MEDS[m.id].name })),
      sleep: { S: r3(st.sleep.S), debtH: r2(st.sleep.debtH), lastQuality: st.sleep.lastQuality, inBed: !!st.sleep.night, nights: st.sleep.nights },
      nutrition: { q: st.intake.q, today: st.intake.today, satiety: r2(st.intake.satiety), hydration: r2(st.intake.hydration), caffeineMg: Math.round(st.intake.caffeineMg), alcoholG: r2(st.intake.alcoholG) },
      weightKg: r2(st.weightKg), fitness: st.fitness, loads: st.loads, today: st.today, traits: st.traits, seeded: st.seeded,
      timeline: st.days, history: st.history, care: st.care, diagnosed: st.diagnosed, lasting: st.lasting, immunity: st.immunity,
      vitalFloor: { floor: this.cfg.vitalFloor, critical: this.cfg.vitalCritical, activations: st.history.vitalFloor },
      constraints: this.constraints({ t }), contagious: this.contagious(t), perception: this.perception({ t }),
    };
  },
};
