// =====================================================================================================
// Mind.js — the inner life of everland's one LLM-driven resident (CONTRACT.md §3, money, conversations).
//
//   identity      invented once on first boot ('big' call): name, age, gender, personality, background,
//                 likes/dislikes, speaking style, goals, people elsewhere, wake/bed times
//   memory        a game-timestamped stream (memory.js) + relationships book; retrieval by recency +
//                 importance + keyword/person relevance; nightly reflection rewrites beliefs, goals,
//                 relationships and the story so far, then forgets the trivial
//   plan          one call at wake-up → ordered blocks; nextAction() follows the plan synchronously and
//                 only asks the model again when something deviates (unavailable, strong need, rain,
//                 finished early, free time), prefetching while the current activity runs
//   budget        ~11 calls per game day by default, scaled down by the proxy's remaining quota and by
//                 failures; one request in flight at a time (a promise chain); with no budget the
//                 resident lives on habit (plan → need rules) and never freezes
//   money         wallet; 'earned' / 'paid' / tram 'boarded' events; rent at midnight
//   conversations maybeTalk() picks someone; on the Body's 'chatStart' the Mind runs ≤ 2 round trips
//   catch-up      time that passed while the tab was closed: accounting in code, the narrative in one call
//
// Pure JS: no three.js, no DOM — runs in node (scripts/mind-sim.mjs).
// =====================================================================================================
import { SHOPS } from '../data/layout.js'; // pure data: the shōtengai's shops (names the resident knows by heart)
import { MemoryStream, upsertRel, pruneRels, relKey, feelingWord } from './memory.js';
import * as P from './prompts.js';
import { DAY_NAMES, DAY_SHORT, clamp, num, hhmm, parseHour, stamp, yen, speech, text, parseJSON, dowOf, sleep } from './util.js';

const KINDS = new Set(['work', 'home', 'sleep', 'eat', 'cafe', 'shop', 'yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river', 'beach', 'visit', 'stay']);
const OUTDOOR = new Set(['yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river', 'beach', 'visit']);
const FOOD = new Set(['eat', 'yatai']);
const PAID_KINDS = new Set(['eat', 'cafe', 'shop', 'yatai', 'kiosk']);
const STAY_CAP = { eat: 2, cafe: 2, shop: 1, yatai: 0.8, visit: 1 }; // the Body caps these durations
const RENT = 2000;
const START_WALLET = 30000;
const MAX_STATE_BYTES = 56000;

const kindOf = (o) => o?.kind || String(o?.id ?? '').split(':')[0];

const DEFAULT_IDENTITY = {
  name: 'Mio Arakawa', gender: 'female', age: 27, pronouns: 'she/her', origin: 'Onomichi',
  personality: 'Quietly observant and dry-humoured; slow to warm up, but she remembers everyone\'s usual order.',
  background: 'Grew up above her parents\' hardware shop in Onomichi, studied a little design in Osaka, then drifted. She came to Everland two years ago for a short summer job and stayed for the sea and the slow mornings at the kissa.',
  likes: ['the first pour-over of the morning', 'second-hand paperbacks', 'the sea at dusk', 'yakitori from a stall'],
  dislikes: ['crowded trams', 'being rushed', 'wasting money'],
  quirks: ['counts her change twice', 'hums when she wipes tables'],
  speaking: 'short sentences, gentle teasing',
  wakeWork: 5.9, wakeOff: 8, bedtime: 23, provisional: true,
};

export class Mind {
  /** @param {{ llm, body, opts? }} p  opts: { dailyCalls = 10, chatPace = 1, rnd = Math.random, sleepMs = (ms) => Promise, onLog } */
  constructor({ llm, body, opts = {} }) {
    this.llm = llm; this.body = body;
    this.opts = { dailyCalls: 10, rnd: Math.random, sleepMs: sleep, ...opts };
    this.rnd = this.opts.rnd;
    this._now = this.opts.now || (() => Date.now()); // real-time ms (injectable for the node harness)
    this.ready = false;
    this.st = null; this.mem = new MemoryStream();
    this._chain = Promise.resolve(); this._inflight = 0; this._queued = 0;
    this._pending = null;           // decision request { asked, forT, reason, fallback, done, result, immediate }
    this._chat = null;              // conversation { id, name, asked, running, aborted }
    this._acc = 0; this._perT = 0; this._budgetT = 0;
    this._backoffUntil = 0; this._failScale = 1; this._quotaScale = 1;
    this._planning = false; this._reflecting = false;
    this._lastWeather = null; this._lastSayAt = 0; this._lastSaySecs = 0;
    this.cur = null;                // the action under way { id, kind, t, endT, hours, note, intent, block, prefetched }
    this.stats = { calls: 0, byDay: {}, byPurpose: {}, failures: 0, invalid: 0, junk: 0, fallbacks: 0, exhausted: 0 };
  }

  // ================================================================== public API
  get name() { return this.st?.identity?.name || null; }

  /** { name, gender, age } or null before identity exists. */
  profile() {
    const id = this.st?.identity; if (!id) return null;
    return { name: id.name, gender: ['female', 'male', 'nonbinary'].includes(id.gender) ? id.gender : 'nonbinary', age: id.age };
  }

  /** Do they have a relationship entry for this townsperson? */
  knows(npcId) { return !!this.st?.rels?.[relKey(npcId)]; }

  async init(saved, { realGapMs = 0, gameGapHours = 0 } = {}) {
    const c = this._clock();
    try {
      if (saved && typeof saved === 'object' && saved.identity && saved.identity.name) {
        this._load(saved);
        if (this.st.identity.provisional && this._canCall('identity')) await this._birth(c, true);
        const gap = Number.isFinite(saved.lastT) ? c.gameTime - saved.lastT : num(gameGapHours);
        if (gap > 1.5) await this._catchUp(gap, c, realGapMs);
        else this._settleMoney(c);
      } else {
        this._fresh(c);
        await this._birth(c, false);
      }
    } catch (e) {
      this._warn('init', e);
      if (!this.st) this._fresh(c);
    }
    try { this._learn(this._options()); } catch { /* ignore */ }
    this.st.lastT = c.gameTime;
    this._lastWeather = c.weather;
    this.ready = true;
  }

  update(dt) {
    try {
      if (!this.ready) return;
      this._acc += dt; if (this._acc < 0.25) return;
      const real = this._acc; this._acc = 0;
      const c = this._clock();
      if (Number.isFinite(this.st.lastT) && c.gameTime - this.st.lastT > 6) this._log(c, `(the clock jumped ${(c.gameTime - this.st.lastT).toFixed(1)} h)`);
      this.st.lastT = c.gameTime;
      this._settleMoney(c);
      this._budgetDay(c);
      // a chosen partner who never turned into a conversation
      if (this._chat && !this._chat.running && this._now() - this._chat.asked > 4000) this._chat = null;
      // the proxy's remaining quota → how frugal to be (every ~3 real minutes)
      if ((this._budgetT -= real) <= 0) { this._budgetT = 180; this._refreshQuota(); }
      // perception: sights into memory, weather changes
      if ((this._perT -= real) <= 0) { this._perT = 4; this._perceiveTick(c); }
      // plan for the day (prefetched shortly before waking)
      if (this._needPlan(c)) {
        const asleep = this.cur?.kind === 'sleep' && c.gameTime < this.cur.endT - 0.05;
        const wake = this._wakeHour(c.dow);
        if (!asleep || c.hour >= wake - 0.75) this._requestPlan(c);
      }
      // reflection that couldn't happen at bedtime: retry while asleep
      if (this.cur?.kind === 'sleep' && this._reflectDue(c) && this._canCall('reflect')) this._reflect(c);
      // prefetch the next decision while the current activity runs
      this._prefetch(c);
    } catch (e) { this._warn('update', e); }
  }

  nextAction() {
    try {
      if (!this.ready) return null;
      const c = this._clock(), opts = this._options();
      this._learn(opts);
      this._ensurePlan(c);
      // 1. a decision the model already made (prefetched or asked a moment ago)
      const p = this._pending;
      if (p) {
        if (p.done) {
          this._pending = null;
          if (c.gameTime - p.forT < 1.0) {
            const a = this._accept(p.result, opts, c, p.fallback, p.reason);
            if (a) return this._commit(a, c, opts);
          }
        } else if (this._now() - p.asked < 6500 && c.gameTime - p.forT < 0.5) {
          return null; // still thinking (the Body shows a short pause)
        } else {
          p.stale = true; this._pending = null;
          if (p.fallback) { this.stats.fallbacks++; return this._commit(p.fallback, c, opts); }
        }
      }
      // 2. the plan / habit, asking the model only when something deviates
      const ev = this._evaluate(c, opts, this._perceive());
      if (ev.reason && this._canCall('decide')) {
        this._requestDecision(ev.reason, ev.action, c, opts);
        return null;
      }
      return this._commit(ev.action, c, opts);
    } catch (e) {
      this._warn('nextAction', e);
      return null;
    }
  }

  onEvent(ev) {
    try {
      if (!this.ready || !ev || typeof ev !== 'object') return;
      const c = this._clock(), now = c.gameTime, st = this.st;
      switch (ev.type) {
        case 'earned': {
          const amt = Math.max(0, Math.round(num(ev.amount ?? ev.yen)));
          st.wallet += amt; st.money.earned += amt; break;
        }
        case 'paid': {
          const amt = Math.max(0, Math.round(num(ev.amount ?? ev.cost)));
          st.wallet -= amt; st.money.spent += amt;
          if (this.cur) this.cur.charged = true;
          break;
        }
        case 'boarded': {
          const fare = Math.max(0, Math.round(num(ev.cost, /hana/i.test(ev.line || '') ? 200 : 0)));
          if (fare) { st.wallet -= fare; st.money.spent += fare; }
          this.mem.add({ t: now, k: 'act', text: `Took the ${ev.line || 'tram'} from ${ev.from || 'the stop'} to ${ev.to || 'town'}.`, imp: 1 });
          break;
        }
        case 'activityStart': {
          const kind = ev.kind || 'something';
          if (kind === 'think') break;
          const place = ev.place || 'somewhere';
          const last = this.mem.recent(1, ['act'])[0];
          if (last && last._kind === kind && last.where === place && now - last.t < 1.5) break; // a pause, not a new visit
          const intent = this.cur && (this.cur.kind === kind || this.cur.id === ev.id) ? this.cur.intent : null;
          const m = this.mem.add({ t: now, k: 'act', text: this._actText(kind, place, intent), imp: kind === 'work' || kind === 'sleep' ? 1 : 2, where: place });
          if (m) Object.defineProperty(m, '_kind', { value: kind, enumerable: false });
          if (kind === 'eat' || kind === 'yatai' || kind === 'kiosk') { const h = c.hour; if (h >= 10.5 && h < 15) st.lunchDay = c.day; }
          if (kind === 'sleep' && this._reflectDue(c)) this._reflect(c);
          break;
        }
        case 'activityEnd': {
          if (ev.kind === 'work' && c.hour >= (this._self().job?.shift?.[1] ?? 16) - 0.3) {
            this.mem.add({ t: now, k: 'act', text: `Finished my shift at ${this._self().job?.place || 'the kissa'} (earned ${yen(st.money.earned)} today).`, imp: 2 });
          }
          break;
        }
        case 'read': {
          const p = ev.project || {};
          if (!p.name) break;
          const desc = p.description ? ` — ${text(p.description, 130)}` : '';
          this.mem.add({ t: now, k: 'obs', text: `Looked around "${p.name}" in ${p.district || 'town'}${desc}.`, imp: 3, where: p.name });
          st.visited = [...(st.visited || []).filter((n) => n !== p.name), p.name].slice(-12);
          break;
        }
        case 'chatStart': {
          const id = ev.with;
          if (this._chat && this._chat.id === id && !this._chat.running) this._converse(this._chat);
          else if (!this._chat) { this._chat = { id, name: ev.name, asked: this._now(), adopted: true }; this._converse(this._chat); }
          break;
        }
        case 'chatEnd': {
          if (this._chat && this._chat.id === ev.with) { this._chat.aborted = ev.reason !== 'done'; this._chat.ended = true; }
          break;
        }
        case 'chatPartnerSaid': {
          if (ev.text) this.mem.add({ t: now, k: 'obs', text: `${ev.name || 'Someone'} said: "${text(ev.text, 90)}"`, imp: 2, who: ev.with != null ? [ev.with] : undefined });
          break;
        }
        case 'habit': {
          this.stats.fallbacks++;
          this.cur = { id: 'habit', kind: 'habit', t: now, endT: now + 0.5, hours: 0.5, prefetched: true };
          break;
        }
        default: break;
      }
    } catch (e) { this._warn('onEvent', e); }
  }

  /** Body: the resident is idle near people. Return an npc id to talk to (the Body then calls startChat) or null. */
  maybeTalk(nearby) {
    try {
      if (!this.ready || this._chat || this._pending || this._inflight || this._queued || !Array.isArray(nearby) || !nearby.length) return null;
      const c = this._clock(), st = this.st;
      if (this._isSleepTime(c.hour, c.dow)) return null;
      const b = this._budgetDay(c), cap = this._cap();
      const maxChats = cap >= 10 ? 2 : cap >= 6 ? 1 : 0;
      if (b.chats >= maxChats || c.gameTime - (st.lastChatT ?? -99) < 2.0 || !this._canCall('chat')) return null;
      const per = this._perceive(), social = num(per.needs?.social, 0.4);
      const job = this._self().job || {};
      const atWork = this.cur?.kind === 'work';
      let best = null, bestS = 0;
      for (const p of nearby) {
        if (p?.id == null) continue;
        const r = st.rels[relKey(p.id)];
        const coworker = p.coworker ?? (/caf[eé]/i.test(p.occupation || '') && (atWork || String(per.where || '').includes(job.place || 'Komorebi')));
        let s = 1 + (r ? 0.8 + r.feeling * 0.35 : 0.55) + (coworker ? 1.2 : 0) + (num(p.dist, 5) < 3 ? 0.3 : 0) + this.rnd() * 0.6;
        if (r && c.gameTime - (r.lastTalk ?? -99) < 8) continue; // just talked to them
        if (r && r.feeling <= -2.5) s -= 3;
        if (s > bestS) { bestS = s; best = p; }
      }
      if (!best || bestS < 1.4) return null;
      const known = !!st.rels[relKey(best.id)];
      let prob = 0.12 + social * 0.55 + (known && st.rels[relKey(best.id)].feeling >= 2 ? 0.15 : 0);
      if (atWork) prob *= 0.6;
      if (this.rnd() > prob) return null;
      this._chat = { id: best.id, name: best.name, asked: this._now() };
      return best.id;
    } catch (e) { this._warn('maybeTalk', e); return null; }
  }

  serialize() {
    try {
      const out = { ...this.st, mem: this.mem.list };
      let s = JSON.stringify(out);
      if (s.length > MAX_STATE_BYTES) { // shed memories until it fits
        this.mem.prune(this._clock().gameTime);
        while (JSON.stringify({ ...this.st, mem: this.mem.list }).length > MAX_STATE_BYTES && this.mem.list.length > 40) {
          let worst = 0; for (let i = 1; i < this.mem.list.length; i++) if (this.mem.list[i].imp < this.mem.list[worst].imp) worst = i;
          this.mem.list.splice(worst, 1);
        }
        s = JSON.stringify({ ...this.st, mem: this.mem.list });
      }
      return JSON.parse(s);
    } catch (e) { this._warn('serialize', e); return this.st ? { ...this.st, mem: [] } : null; }
  }

  // ================================================================== state
  _fresh(c) {
    this.st = {
      v: 1, born: c.gameTime, identity: null, beliefs: [], goals: [], story: '', rels: {},
      wallet: START_WALLET, money: { day: c.day, start: START_WALLET, earned: 0, spent: 0 },
      plan: null, places: {}, visited: [], budget: { day: c.day, calls: 0, chats: 0, decisions: 0 },
      lastT: c.gameTime, lastRentDay: c.day, lastReflectDay: null, lastReflectT: c.gameTime, lastChatT: -99, lastDecideT: -99, lunchDay: null,
    };
    this.mem = new MemoryStream();
  }

  _load(saved) {
    const c = this._clock();
    this._fresh(c);
    const s = saved;
    Object.assign(this.st, {
      born: num(s.born, c.gameTime), identity: { ...DEFAULT_IDENTITY, provisional: false, ...s.identity }, beliefs: Array.isArray(s.beliefs) ? s.beliefs : [],
      goals: Array.isArray(s.goals) ? s.goals : [], story: typeof s.story === 'string' ? s.story : '', rels: s.rels && typeof s.rels === 'object' ? s.rels : {},
      wallet: num(s.wallet, START_WALLET), money: s.money?.day ? s.money : { day: c.day, start: num(s.wallet, START_WALLET), earned: 0, spent: 0 },
      plan: s.plan?.blocks ? s.plan : null, places: s.places || {}, visited: s.visited || [],
      budget: s.budget?.day ? { chats: 0, decisions: 0, ...s.budget } : { day: c.day, calls: 0, chats: 0, decisions: 0 },
      lastT: s.lastT, lastRentDay: num(s.lastRentDay, c.day), lastReflectDay: s.lastReflectDay ?? null, lastReflectT: num(s.lastReflectT, c.gameTime),
      lastChatT: num(s.lastChatT, -99), lastDecideT: num(s.lastDecideT, -99), lunchDay: s.lunchDay ?? null,
    });
    if (!this.st.identity.provisional) delete this.st.identity.provisional;
    this.mem = new MemoryStream(s.mem);
    if (s.cur) this.cur = null; // the Body restarts whatever it was doing
  }

  // ================================================================== identity
  async _birth(c, retry) {
    const self = this._self();
    const seed = P.identitySeed(this.rnd);
    const j = await this._ask('identity', 'big', P.identityMessages(self, seed), { maxTokens: 1800, temperature: 1.0 });
    const id = this._validIdentity(j, seed);
    if (!id) {
      if (!this.st.identity) { this.st.identity = { ...DEFAULT_IDENTITY }; this._seedLife(c, DEFAULT_IDENTITY, null); }
      this._log(c, `${this.name} (habit identity — the first-morning call failed; will retry next boot)`);
      return;
    }
    if (retry && this.st.identity?.provisional) {
      // keep the life lived so far, swap in the real person
      this.st.identity = id; this.st.beliefs = []; this.st.goals = [];
    } else this.st.identity = id;
    this._seedLife(c, id, j);
    this._log(c, `${id.name} (${id.age}, ${id.gender}, from ${id.origin}) — ${id.personality}`);
    if (j?.first_thought) this._log(c, `${id.name} thinks: “${text(j.first_thought, 200)}”`);
  }

  _validIdentity(j, seed) {
    if (!j || typeof j !== 'object') return null;
    const name = text(j.name, 40);
    if (!name || name.length < 3 || /null|undefined|given|family/i.test(name)) return null;
    const list = (a, n, m = 60) => (Array.isArray(a) ? a.map((x) => text(x, m)).filter(Boolean).slice(0, n) : []);
    const wakeW = parseHour(j.wake_workday), wakeO = parseHour(j.wake_dayoff), bed = parseHour(j.bedtime);
    const gender = ['female', 'male', 'nonbinary'].includes(String(j.gender).toLowerCase()) ? String(j.gender).toLowerCase() : seed.gender;
    return {
      name, gender, age: clamp(Math.round(num(j.age, seed.age)), 18, 75),
      pronouns: text(j.pronouns, 20) || (gender === 'female' ? 'she/her' : gender === 'male' ? 'he/him' : 'they/them'),
      origin: text(j.origin, 60) || seed.origin,
      personality: text(j.personality, 280) || 'Kind, a little private.',
      background: text(j.background, 520) || '',
      likes: list(j.likes, 5), dislikes: list(j.dislikes, 4), quirks: list(j.quirks, 3, 80),
      speaking: text(j.speaking_style, 140) || 'plain and warm',
      wakeWork: Number.isFinite(wakeW) ? clamp(wakeW, 4.8, 6.4) : 5.9,
      wakeOff: Number.isFinite(wakeO) ? clamp(wakeO, 6, 10.5) : 8,
      bedtime: Number.isFinite(bed) ? (bed < 4 ? clamp(bed + 24, 24, 25) : clamp(bed, 21, 24)) : 23,
    };
  }

  _seedLife(c, id, j) {
    const st = this.st, now = c.gameTime;
    st.beliefs = Array.isArray(j?.beliefs) ? j.beliefs.map((b) => text(b, 140)).filter(Boolean).slice(0, 5) : ['I like a quiet, steady life.', 'Good coffee fixes most mornings.'];
    st.goals = (Array.isArray(j?.goals) ? j.goals : [{ text: 'Save ¥100,000 by the end of the season', why: 'a cushion' }])
      .map((g) => ({ text: text(g?.text ?? g, 140), why: text(g?.why, 120), status: 'active', progress: 0, since: c.day })).filter((g) => g.text).slice(0, 3);
    for (const p of (Array.isArray(j?.people) ? j.people : []).slice(0, 3)) {
      if (!p?.name) continue;
      upsertRel(st.rels, { name: p.name, how: p.how, feeling: num(p.feeling, 2), notes: p.notes }, now);
    }
    if (id.background) this.mem.add({ t: now, k: 'refl', text: `About me: ${id.background}`, imp: 7 });
    for (const g of st.goals) this.mem.add({ t: now, k: 'refl', text: `I want to: ${g.text}${g.why ? ` (${g.why})` : ''}.`, imp: 6 });
    if (j?.first_thought) this.mem.add({ t: now, k: 'thought', text: text(j.first_thought, 200), imp: 4 });
  }

  // ================================================================== clock / self helpers
  _clock() {
    try {
      const c = this.body.clock();
      const gameTime = num(c.gameTime, 0), day = num(c.day, Math.floor(gameTime / 24) + 1), hour = num(c.hour, gameTime - (day - 1) * 24);
      const dow = num(c.dow, day % 7);
      return { ...c, gameTime, day, hour, dow, dayName: c.dayName || DAY_NAMES[dow], timeStr: c.timeStr || hhmm(hour), weather: c.weather || 'clear', daylight: c.daylight || (hour < 5 || hour >= 21 ? 'night' : hour < 11 ? 'morning' : hour < 14 ? 'noon' : hour < 18 ? 'afternoon' : 'evening') };
    } catch { return { gameTime: 0, day: 1, hour: 0, dow: 1, dayName: 'Monday', timeStr: '00:00', weather: 'clear', daylight: 'night' }; }
  }

  _self() {
    if (this._selfCache && this._now() - this._selfT < 30000) return this._selfCache;
    let s = null; try { s = this.body.self(); } catch { /* ignore */ }
    s = s || {};
    s.job = { title: 'Café staff', place: 'Kissa Komorebi', where: 'the shōtengai market street', shift: [7, 16], daysOff: [0, 3], wagePerHour: 1100, ...(s.job || {}) };
    this._selfCache = s; this._selfT = this._now();
    return s;
  }

  _options() { try { const o = this.body.options(); return Array.isArray(o) ? o.filter((x) => x && x.id) : []; } catch { return []; } }
  _perceive() {
    try { const p = this.body.perceive() || {}; return { where: p.where || 'town', doing: p.doing || 'idle', state: p.state, needs: { hunger: 0.3, energy: 0.7, social: 0.3, fun: 0.3, ...(p.needs || {}) }, nearby: Array.isArray(p.nearby) ? p.nearby : [], sights: Array.isArray(p.sights) ? p.sights : [] }; }
    catch { return { where: 'town', doing: 'idle', needs: { hunger: 0.3, energy: 0.7, social: 0.3, fun: 0.3 }, nearby: [], sights: [] }; }
  }

  _workday(dow) { return !(this._self().job.daysOff || []).includes(dow); }
  _wakeHour(dow) { const id = this.st.identity || DEFAULT_IDENTITY; return this._workday(dow) ? id.wakeWork ?? 5.9 : id.wakeOff ?? 8; }
  _bed() { return this.st.identity?.bedtime ?? 23; }
  /** Sleep window: from bedtime (possibly after midnight) until the wake hour. */
  _isSleepTime(h, dow) {
    const bed = this._bed();
    if (h < 4.5) return h >= bed - 24 || h < this._wakeHour(dow);
    if (h < this._wakeHour(dow) - 0.1) return true;
    return h >= bed;
  }
  _hoursUntilWake(c) {
    const h = c.hour;
    if (h < 12) return Math.max(0.3, this._wakeHour(c.dow) - h);
    const tomorrow = (c.dow + 1) % 7;
    return 24 - h + this._wakeHour(tomorrow);
  }

  /** Remember the places the resident has seen in the option lists (planning catalogue). */
  _learn(opts) {
    const places = this.st.places;
    for (const o of opts) {
      const k = kindOf(o); if (!KINDS.has(k) || k === 'visit' || k === 'stay') continue;
      if (!places[o.id]) places[o.id] = { id: o.id, kind: k, cost: num(o.cost), label: text(o.label, 60) };
      else if (o.cost) places[o.id].cost = num(o.cost);
    }
    const ids = Object.keys(places); if (ids.length > 50) for (const id of ids.slice(0, ids.length - 50)) delete places[id];
  }

  // ================================================================== money
  _settleMoney(c) {
    const st = this.st;
    if (c.day > st.lastRentDay) {
      const nights = Math.min(60, c.day - st.lastRentDay);
      st.wallet -= RENT * nights; st.lastRentDay = c.day;
      if (st.wallet < 0) this.mem.add({ t: c.gameTime, k: 'obs', text: `Rent went out and I'm in the red (${yen(st.wallet)}). I need to be careful.`, imp: 7 });
      st.money = { day: c.day, start: st.wallet, earned: 0, spent: 0 };
    }
    if (st.money?.day !== c.day) st.money = { day: c.day, start: st.wallet, earned: 0, spent: 0 };
  }
  _tight() { return this.st.wallet < 8000; }

  // ================================================================== budget
  _budgetDay(c = this._clock()) {
    const b = this.st.budget;
    if (b.day !== c.day) {
      this.st.budget = { day: c.day, calls: 0, chats: 0, decisions: 0 };
      this._failScale = Math.min(1, this._failScale + 0.25);
    }
    return this.st.budget;
  }
  _cap() { return Math.max(2, Math.round(this.opts.dailyCalls * Math.min(this._failScale, 1) * this._quotaScale)); }

  _canCall(purpose) {
    if (this._now() < this._backoffUntil) return false;
    if (purpose === 'identity' || purpose === 'catchup') return true;
    const c = this._clock(), b = this._budgetDay(c), cap = this._cap(), used = b.calls + this._queued;
    const reflectReserve = this.st.lastReflectDay === this._eveningDay(c) ? 0 : 1;
    const planReserve = this.st.plan?.day === c.day && this.st.plan.src === 'llm' ? 0 : c.hour >= 4 && c.hour < 14 ? 1 : 0;
    switch (purpose) {
      case 'plan': return used < cap;
      case 'reflect': return used < cap + 1;
      case 'chat': return !this._pending && used + 2 <= cap - reflectReserve - planReserve;
      case 'chat2': return used + 2 <= cap - reflectReserve - planReserve;
      case 'decide': {
        if (this._chat?.running) return false;
        if (c.gameTime - (this.st.lastDecideT ?? -99) < 0.6) return false;
        const chatReserve = b.chats < 1 && c.hour < 20 ? 2 : 0;
        return used + 1 <= cap - reflectReserve - planReserve - chatReserve;
      }
      default: return used < cap;
    }
  }

  /** At send time: only the backoff and the hard daily cap (the fine-grained gating happened when the work was planned). */
  _canRun(purpose) {
    if (this._now() < this._backoffUntil) return false;
    if (purpose === 'identity' || purpose === 'catchup') return true;
    const b = this._budgetDay(), cap = this._cap();
    return b.calls < cap + (purpose === 'reflect' ? 1 : 0);
  }

  async _refreshQuota() {
    try {
      if (!this.llm.budget) return;
      const q = await this.llm.budget();
      if (!q) return;
      const rem = num(q.small?.remaining, 600) + num(q.big?.remaining, 600);
      this._quotaScale = rem > 900 ? 1.1 : rem > 500 ? 1 : rem > 250 ? 0.8 : rem > 120 ? 0.6 : rem > 50 ? 0.4 : 0.2;
    } catch { /* ignore */ }
  }

  /** One LLM request, serialized behind any other (one in flight across the Mind). Resolves to parsed JSON or null. */
  _ask(purpose, tier, messages, { maxTokens = 600, temperature = 0.85 } = {}) {
    this._queued++;
    const run = async () => {
      this._queued--;
      if (!this._canRun(purpose)) return null;
      const c = this._clock(), b = this._budgetDay(c);
      if (purpose !== 'identity' && purpose !== 'catchup') b.calls++; // one-off boot calls don't eat the day's allowance
      this.stats.calls++;
      this.stats.byDay[c.day] = (this.stats.byDay[c.day] || 0) + 1;
      this.stats.byPurpose[purpose] = (this.stats.byPurpose[purpose] || 0) + 1;
      this._inflight++;
      try {
        const r = await this.llm.chat({ tier, messages, json: true, maxTokens, temperature });
        if (!r || !r.ok) { this._onFail(r, purpose); return null; }
        const j = parseJSON(r);
        if (!j) this.stats.junk++;
        return j;
      } catch (e) { this._onFail({ error: String(e?.message || e) }, purpose); return null; }
      finally { this._inflight--; }
    };
    const p = this._chain.then(run, run);
    this._chain = p.catch(() => null);
    return p;
  }

  _onFail(r, purpose) {
    this.stats.failures++;
    const c = this._clock();
    if (r?.exhausted) {
      this.stats.exhausted++;
      this._backoffUntil = this._now() + Math.max(60000, num(r.retryAfterMs, 600000));
      this._failScale = Math.max(0.3, this._failScale * 0.6);
      this._log(c, `(no budget: living on habit for a while — ${purpose})`);
    } else if (Number.isFinite(+r?.retryAfterMs)) {
      this._backoffUntil = this._now() + clamp(+r.retryAfterMs, 3000, 600000);
    } else {
      this._backoffUntil = this._now() + 15000;
    }
  }

  // ================================================================== plan
  _needPlan(c) {
    const pl = this.st.plan;
    if (this._planning || c.hour < 4 || c.hour >= this._bed() - 1) return false;
    if (pl?.day === c.day && (pl.src === 'llm' || pl.tries >= 2)) return false;
    if (pl?.day === c.day && pl.retryAfter && c.gameTime < pl.retryAfter) return false;
    return this._canCall('plan');
  }

  _ensurePlan(c) {
    if (c.hour < 4 || this.st.plan?.day === c.day) return;
    this.st.plan = this._defaultPlan(c);
  }

  _requestPlan(c) {
    this._planning = true;
    const st = this.st, self = this._self();
    const per = this._perceive(), workday = this._workday(c.dow);
    const wake = this._wakeHour(c.dow);
    const wakeNote = c.hour <= wake + 0.6 ? `I'm waking up at ${hhmm(Math.max(c.hour, wake))} on ${c.dayName}.` : `It's already ${c.timeStr} on ${c.dayName}.`;
    const mems = this._memsFor(c, `${st.plan?.focus || ''} ${(st.goals || []).map((g) => g.text).join(' ')}`, [], 7, 3);
    const ctx = { st, self, clock: c, per, rels: st.rels, workday, todayMoney: st.money, catalog: P.catalogCard(st.places, this._townShops()), mems, wakeNote };
    const prev = st.plan?.day === c.day ? st.plan : null;
    this._ask('plan', 'big', P.planMessages(ctx), { maxTokens: 1600, temperature: 0.9 }).then((j) => {
      this._planning = false;
      const c2 = this._clock();
      const plan = this._validPlan(j, c2);
      if (plan) {
        // keep 'started' marks on blocks already under way
        st.plan = plan;
        this._log(c2, `${this.name} plans the day (${plan.mood || 'calm'}): ${plan.blocks.map((b) => `${hhmm(b.from)} ${b.do}`).join(', ')} — focus: ${plan.focus || '—'}${plan.thought ? ` · “${plan.thought}”` : ''}`);
        if (plan.thought) this.mem.add({ t: c2.gameTime, k: 'thought', text: plan.thought, imp: 3 });
        if (plan.focus) this.mem.add({ t: c2.gameTime, k: 'thought', text: `Today I want to: ${plan.focus}`, imp: 4 });
      } else {
        const d = prev || this._defaultPlan(c2);
        d.tries = (d.tries || 0) + 1; d.retryAfter = c2.gameTime + 1.5;
        st.plan = d;
        this._log(c2, `${this.name} goes with the usual routine today (no plan came)`);
      }
    }).catch(() => { this._planning = false; });
  }

  /** Shōtengai places they know by name but haven't seen in an option list yet (resolve() falls back to the same kind). */
  _townShops() {
    const known = new Set(Object.keys(this.st.places));
    const real = this.body.townPlaces?.(); // the shops that actually stand in this town (some SHOPS slots hold project buildings)
    if (Array.isArray(real) && real.length) return real.filter((id) => !known.has(id)).slice(0, 16);
    return (SHOPS || []).map((s) => `${{ food: 'eat', cafe: 'cafe', shop: 'shop' }[s.kind] || 'shop'}:${s.name}`).filter((id) => !known.has(id)).slice(0, 16);
  }

  _normSpec(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return null;
    s = s.replace(/\s*:\s*/, ':');
    const [k0, ...rest] = s.split(':');
    const k = k0.toLowerCase().replace(/[^a-z]/g, '');
    const alias = { eating: 'eat', restaurant: 'eat', lunch: 'eat', dinner: 'eat', coffee: 'cafe', café: 'cafe', kissa: 'cafe', shopping: 'shop', errand: 'shop', errands: 'shop', rest: 'home', relax: 'home', bed: 'sleep', walk: 'park', stroll: 'park', stall: 'yatai', streetfood: 'yatai', look: 'visit', explore: 'visit' }[k] || k;
    if (!KINDS.has(alias)) return null;
    const name = rest.join(':').trim();
    if (!name || alias === 'visit') return alias;
    // canonicalise the place name against what they know
    const known = Object.values(this.st.places).find((p) => p.kind === alias && p.id.toLowerCase() === `${alias}:${name}`.toLowerCase());
    return known ? known.id : `${alias}:${name}`;
  }

  _validPlan(j, c) {
    if (!j || !Array.isArray(j.blocks)) return null;
    const h = c.hour, bed = this._bed(), self = this._self(), [s0, s1] = self.job.shift;
    let blocks = [];
    for (const b of j.blocks.slice(0, 16)) {
      let from = parseHour(b?.from), to = parseHour(b?.to);
      const spec = this._normSpec(b?.do ?? b?.id ?? b?.activity);
      if (!spec || !Number.isFinite(from)) continue;
      if (!Number.isFinite(to)) to = from + 1;
      if (from < 4 && h > 6) from += 24;
      if (to <= from) to += 24;
      if (to - from > 12) continue;
      blocks.push({ from, to, do: spec, intent: text(b.intent, 80), say: speech(b.say, 60) });
    }
    blocks.sort((a, b) => a.from - b.from);
    // resolve overlaps; drop what's already over
    const out = [];
    for (const b of blocks) {
      const prev = out[out.length - 1];
      if (prev && b.from < prev.to) { if (b.to <= prev.to + 0.1) continue; b.from = prev.to; }
      if (b.to <= h + 0.1 && b.do !== 'sleep') continue;
      out.push(b);
    }
    blocks = out;
    blocks = blocks.filter((b) => b.do !== 'work' || (this._workday(c.dow) && b.from < s1 + 0.1 && b.to > s0 - 1));
    const merged = [];
    for (const b of blocks) { const p = merged[merged.length - 1]; if (p && p.do === b.do && b.from - p.to < 0.3) { p.to = Math.max(p.to, b.to); p.say ||= b.say; } else merged.push(b); }
    blocks = merged;
    // a work day keeps its shift
    if (this._workday(c.dow) && h < s1 - 0.25 && !blocks.some((b) => b.do === 'work')) {
      blocks = blocks.filter((b) => b.to <= Math.max(h, s0 - 0.5) || b.from >= s1);
      blocks.push(...this._shiftBlocks(c));
      blocks.sort((a, b) => a.from - b.from);
    }
    if (!blocks.some((b) => b.do === 'sleep')) blocks.push({ from: Math.max(bed, (blocks[blocks.length - 1]?.to ?? bed)), to: 24 + this._wakeHour((c.dow + 1) % 7), do: 'sleep', intent: 'bed' });
    if (blocks.length < 2) return null;
    return { day: c.day, src: 'llm', blocks, focus: text(j.focus, 120), mood: text(j.mood, 20), thought: text(j.thought, 240) };
  }

  _shiftBlocks(c) {
    const [s0, s1] = this._self().job.shift, h = c.hour;
    const lunch = this._tight() ? 'yatai' : 'eat';
    const out = [];
    if (h < 12) out.push({ from: Math.max(s0 - 0.5, h), to: 12, do: 'work', intent: 'my shift' });
    if (h < 12.6) out.push({ from: Math.max(12, h), to: 12.6, do: lunch, intent: 'lunch break' });
    out.push({ from: Math.max(12.6, h), to: s1, do: 'work', intent: 'the afternoon shift' });
    return out;
  }

  _defaultPlan(c) {
    const h = c.hour, bed = this._bed(), wd = this._workday(c.dow), [, s1] = this._self().job.shift, tight = this._tight();
    const fun = this._favouriteKinds();
    const blocks = [];
    const add = (from, to, d, intent) => { if (to > h + 0.1) blocks.push({ from: Math.max(from, h), to, do: d, intent }); };
    if (wd) {
      add(this._wakeHour(c.dow), 6.5, 'home', 'get ready, breakfast');
      blocks.push(...this._shiftBlocks(c).filter((b) => b.to > h + 0.1));
      add(s1, s1 + 1.5, fun[0] || 'park', 'unwind after work');
      add(s1 + 1.5, 18.5, 'home', 'rest');
      add(18.5, 19.5, tight ? 'yatai' : 'eat', 'dinner');
      add(19.5, 21, tight ? 'square' : fun[1] || 'river', 'evening');
      add(21, bed, 'home', 'wind down');
    } else {
      add(this._wakeHour(c.dow), 9.5, 'home', 'slow morning');
      add(9.5, 10.5, tight ? 'park' : 'cafe', 'coffee somewhere else for once');
      add(10.5, 12.5, fun[0] || 'visit', 'something I enjoy');
      add(12.5, 13.3, tight ? 'yatai' : 'eat', 'lunch');
      add(13.3, 15.5, fun[1] || 'river', 'the afternoon');
      add(15.5, 18, 'home', 'chores, rest');
      add(18, 19, tight ? 'yatai' : 'eat', 'dinner');
      add(19, bed, 'home', 'evening in');
    }
    blocks.push({ from: Math.max(bed, h), to: 24 + this._wakeHour((c.dow + 1) % 7), do: 'sleep', intent: 'bed' });
    return { day: c.day, src: 'habit', blocks, focus: '', mood: '' };
  }

  _favouriteKinds() {
    const id = this.st.identity || DEFAULT_IDENTITY, t = `${(id.likes || []).join(' ')} ${id.personality || ''}`.toLowerCase();
    const out = [];
    const rules = [[/sea|beach|ocean|swim|wave|surf/, 'beach'], [/book|read|novel|paperback|manga|poetry/, 'shop'], [/river|water|fish/, 'river'], [/shrine|temple|quiet|incense/, 'shrine'],
      [/garden|koi|flower|plant|moss/, 'garden'], [/walk|park|sakura|tree|run|jog/, 'park'], [/craft|design|art|music|tech|workshop|build|radio|camera|photo/, 'visit'], [/people|chat|talk|crowd|festival/, 'square'], [/coffee|tea|cake|sweet/, 'cafe']];
    for (const [re, k] of rules) if (re.test(t) && !out.includes(k)) out.push(k);
    for (const k of ['park', 'river', 'visit']) if (!out.includes(k)) out.push(k);
    return out;
  }

  _block(h) {
    const pl = this.st.plan; if (!pl?.blocks) return null;
    return pl.blocks.find((b) => h >= b.from - 0.05 && h < b.to) || null;
  }
  _nextBlock(h) { return this.st.plan?.blocks?.find((b) => b.from > h + 0.05) || null; }

  // ================================================================== deciding
  /** Resolve a plan spec ('eat', 'eat:Ramen Hoshi', 'visit', 'park') to an option available now. */
  _resolve(spec, opts) {
    if (!spec) return null;
    const w = this.st.wallet, afford = (o) => !o.cost || o.cost <= w;
    let o = opts.find((x) => x.id === spec);
    if (o) return afford(o) ? o : null;
    const [kind, name] = spec.split(':');
    const same = opts.filter((x) => kindOf(x) === kind && afford(x));
    if (!same.length) return null;
    if (name) {
      const lc = name.toLowerCase();
      o = same.find((x) => x.id.toLowerCase().includes(lc) || String(x.label || '').toLowerCase().includes(lc));
      if (o) return o;
      // a known place a little further away (still open: other places of its kind are)
      const known = this.st.places[`${kind}:${name}`];
      if (known && (!known.cost || known.cost <= w)) return { id: known.id, kind, cost: known.cost, label: known.label, minutes: 20 };
    }
    if (kind === 'visit') {
      const seen = new Set(this.st.visited || []);
      const fresh = same.filter((x) => !seen.has(x.id.slice(6)));
      return (fresh.length ? fresh : same)[Math.floor(this.rnd() * Math.min(2, (fresh.length ? fresh : same).length))];
    }
    if (kind === 'work' && same[0]) return same[0];
    if (this._tight()) return [...same].sort((a, b) => num(a.cost) - num(b.cost))[0];
    // a liked place if one is around, otherwise the nearest
    const likes = (this.st.identity?.likes || []).join(' ').toLowerCase();
    return same.find((x) => likes && x.id.includes(':') && likes.includes(x.id.split(':')[1].toLowerCase().split(' ')[0])) || [...same].sort((a, b) => num(a.minutes) - num(b.minutes))[0];
  }

  _action(o, hours, intent, extra = {}) {
    if (!o) return null;
    const k = kindOf(o);
    if (extra.block && k !== 'sleep' && k !== 'work') hours = Math.max(0.25, num(hours, 1) - num(o.minutes) / 60); // be done by the block's end, travel included
    return { id: o.id, kind: k, hours: +clamp(num(hours, 1), 0.25, k === 'sleep' ? 12 : k === 'work' ? 10 : 4).toFixed(2), intent: text(intent, 80), minutes: num(o.minutes), cost: num(o.cost), ...extra };
  }

  _sleepAction(opts, c) {
    const o = opts.find((x) => x.id === 'sleep') || { id: 'sleep', kind: 'sleep' };
    const wakeAt = c.hour < 12 ? this._wakeHour(c.dow) : this._wakeHour((c.dow + 1) % 7);
    return this._action(o, this._hoursUntilWake(c), 'sleep', { wakeAt });
  }

  /** The plan / habit choice for now, and a reason to ask the model if something deviates. */
  _evaluate(c, opts, per) {
    const ev = this._evaluate0(c, opts, per);
    if (ev.action?.kind === 'sleep') ev.action = this._isSleepTime(c.hour + 0.5, c.dow) ? this._sleepAction(opts, c) : this._nap(opts, ev.action.hours);
    return ev;
  }

  /** A daytime 'sleep' is a nap at home (the Body's sleep runs until the morning). */
  _nap(opts, hours) {
    return this._action(opts.find((x) => x.id === 'home') || { id: 'home', kind: 'home' }, clamp(num(hours, 1), 0.5, 2), 'a nap at home');
  }

  _evaluate0(c, opts, per) {
    const h = c.hour, n = per.needs, st = this.st, rain = c.weather === 'rain';
    const [s0, s1] = this._self().job.shift, wd = this._workday(c.dow);
    if (this._isSleepTime(h, c.dow)) return { action: this._sleepAction(opts, c) };
    const block = this._block(h), next = this._nextBlock(h);

    // ---- work hours: the shift, a lunch break, nothing fancy
    if (wd && h >= s0 - 0.6 && h < s1 - 0.1) {
      const lunchDone = st.lunchDay === c.day;
      if (!lunchDone && block && !block.started && ['eat', 'yatai', 'cafe'].includes(block.do.split(':')[0]) && block.from >= 11 && block.from < 14) {
        const o = this._resolve(block.do, opts);
        if (o) return { action: this._action(o, Math.min(0.8, block.to - h), block.intent || 'lunch break', { block }) };
      }
      const meal = next && FOOD.has(next.do.split(':')[0]) && next.from - h < 0.75 && next.from < 14 ? next : null;
      if (!lunchDone && meal && h >= 11.4) {
        const o = this._resolve(meal.do, opts);
        if (o) { meal.started = true; return { action: this._action(o, Math.min(0.8, meal.to - h), meal.intent || 'lunch break') }; }
      }
      if (!lunchDone && !meal && h >= 12 && h < 13.6 && (n.hunger > 0.3 || h >= 12.5)) {
        const o = this._quickFood(opts) || this._resolve(this._tight() ? 'yatai' : 'eat', opts) || this._resolve('yatai', opts);
        if (o) return { action: this._action(o, 0.5, 'lunch break') };
      }
      if (n.hunger > 0.92) { const o = this._quickFood(opts) || this._resolve('yatai', opts); if (o) return { action: this._action(o, 0.3, 'a quick bite, I\'m starving') }; }
      const o = opts.find((x) => x.id === 'work') || { id: 'work', kind: 'work' };
      const nextMeal = (this.st.plan?.blocks || []).find((b) => b.from > h && b.from < 14 && FOOD.has(b.do.split(':')[0]) && !b.started);
      const until = !lunchDone && h < 12 ? Math.min(12, nextMeal?.from ?? 12) : s1;
      return { action: this._action(o, Math.max(0.3, until - Math.max(h, s0)), block?.do === 'work' ? block.intent || 'my shift' : 'my shift', { block: block?.do === 'work' ? block : null }) };
    }

    // ---- free time: follow the plan
    let reason = null, action = null;
    if (block) {
      const left = block.to - h;
      if (block.started && left > 0.6 && block.do !== 'home' && block.do !== 'sleep') {
        const again = ['visit', 'park', 'river', 'shrine', 'garden', 'square', 'beach', 'bench'].includes(block.do.split(':')[0]) && !(rain && OUTDOOR.has(block.do.split(':')[0])) ? this._resolve(block.do, opts) : null;
        action = again ? this._action(again, left, block.intent) : this._habit(c, opts, per, left);
        if (!again || this.rnd() < 0.4) reason = `I finished ${block.intent || block.do} earlier than I'd planned; next up at ${hhmm(block.to)}: ${next ? `${next.do} (${next.intent || ''})` : 'bed'}.`;
      } else if (block.started && left <= 0.6 && next) {
        const o = this._resolve(next.do, opts);
        if (o) action = this._action(o, next.to - h, next.intent, { block: next });
      } else if (block.do === 'sleep') {
        action = this._sleepAction(opts, c);
      } else {
        const o = this._resolve(block.do, opts);
        const kind = block.do.split(':')[0];
        if (!o) {
          action = this._habit(c, opts, per, left);
          reason = `My plan said ${block.do} (${block.intent || ''}) now, but that isn't possible right now${PAID_KINDS.has(kind) && st.wallet < 1500 ? ' — I can\'t really afford it' : ''}.`;
        } else {
          action = this._action(o, left, block.intent, { block });
          if (rain && OUTDOOR.has(kindOf(o))) { reason = `It's raining, and I'd planned: ${block.do} (${block.intent || ''}).`; action = this._habit(c, opts, per, left); }
          else if (n.hunger > 0.82 && !FOOD.has(kindOf(o))) { reason = `I'm starving, and the plan says ${block.do}.`; action = this._habit(c, opts, per, left); }
          else if (n.energy < 0.12 && !['home', 'sleep', 'bench'].includes(kindOf(o))) { reason = `I'm completely worn out, and the plan says ${block.do}.`; action = this._habit(c, opts, per, left); }
          else if (o.cost && st.wallet - o.cost < 3000 && kindOf(o) !== 'yatai') { reason = `Money is very tight (${yen(st.wallet)}); the plan says ${block.do} (${yen(o.cost)}).`; }
        }
      }
    }
    if (!action && !block && next && next.from - h < 0.75) {
      // a few minutes before the next thing: start on it (travel takes time anyway)
      const o = this._resolve(next.do, opts);
      if (o && !(rain && OUTDOOR.has(kindOf(o)))) { next.started = true; action = this._action(o, next.to - h, next.intent, { block: next }); }
    }
    if (!action) {
      const gap = (next?.from ?? this._bed()) - h;
      action = this._habit(c, opts, per, Math.max(0.4, gap));
      if (gap > 1.2 && !block) reason = `I've got free time until ${hhmm(next?.from ?? this._bed())}${next ? ` (then ${next.do})` : ''}.`;
    }
    return { action, reason };
  }

  /** Rule-based choice: needs, money, weather, interests. Never null (falls back to home / stay). */
  /** On a short break: the closest place to eat (walking across town takes the whole break), cheapest of the close ones when money's tight. */
  _quickFood(opts) {
    const food = (opts || []).filter((o) => FOOD.has(kindOf(o)) && kindOf(o) !== 'cafe');
    if (!food.length) return null;
    const best = Math.min(...food.map((o) => num(o.minutes, 99)));
    const close = food.filter((o) => num(o.minutes, 99) <= best * 1.5 + 5);
    return this._tight() ? close.sort((p, q) => num(p.cost) - num(q.cost))[0] : close.sort((p, q) => num(p.minutes, 99) - num(q.minutes, 99))[0];
  }

  _habit(c, opts, per, maxHours = 1.5) {
    const h = c.hour, n = per.needs, rain = c.weather === 'rain', tight = this._tight();
    const cap = (x) => clamp(Math.min(x, maxHours), 0.3, 2.5);
    const tryK = (spec, hours, intent) => { const o = this._resolve(spec, opts); return o ? this._action(o, cap(hours), intent) : null; };
    if (h >= this._bed() - 1.2) return tryK('home', this._bed() - h, 'home for the evening') || this._sleepAction(opts, c);
    const [s0] = this._self().job.shift;
    if (this._workday(c.dow) && h < s0 - 0.6) return tryK('home', s0 - 0.6 - h, 'get ready for work') || this._action({ id: 'stay', kind: 'stay' }, 0.3, 'wait');
    if (n.hunger > 0.6 && h >= 10.5 && h < 22) {
      const a = tight ? tryK('yatai', 0.5, 'something cheap to eat') || tryK('eat', 0.7, 'food') : (h > 17.5 || rain ? tryK('eat', 0.9, 'a proper meal') : tryK(this.rnd() < 0.5 ? 'yatai' : 'eat', 0.7, 'food'));
      if (a) return a;
    }
    if (n.energy < 0.25) return (rain ? null : tryK('bench', 0.6, 'sit down for a bit')) || tryK('home', 1.2, 'rest at home');
    if (n.social > 0.6) {
      const a = (!tight && h < 19.5 ? tryK('cafe', 0.8, 'be around people') : null) || (!rain ? tryK('square', 0.8, 'people-watching') : null);
      if (a) return a;
    }
    if (h < 19.5 && (n.fun > 0.45 || this.rnd() < 0.35)) {
      for (const k of this._favouriteKinds()) {
        if (rain && OUTDOOR.has(k)) continue;
        if (tight && (k === 'shop' || k === 'cafe')) continue;
        const a = tryK(k, 1, 'something I enjoy'); if (a) return a;
      }
    }
    if (rain) return tryK('home', 1, 'stay dry') || tryK('stay', 0.5, 'wait out the rain');
    if (h < 18.5) return tryK(['park', 'river', 'square', 'visit'][Math.floor(this.rnd() * 4)], 0.8, 'a wander') || tryK('home', 1, 'home');
    return tryK('home', 1.2, 'quiet evening') || this._action({ id: 'stay', kind: 'stay' }, 0.5, 'stay');
  }

  _requestDecision(reason, fallback, c, opts, immediate = false) {
    const st = this.st, per = this._perceive(), self = this._self();
    const list = opts.slice(0, 24);
    const terms = `${reason} ${per.where} ${per.nearby.map((p) => p.name).join(' ')} ${fallback?.id || ''}`;
    const ctx = { st, self, clock: c, per, rels: st.rels, workday: this._workday(c.dow), todayMoney: st.money, plan: st.plan, opts: list, reason,
      mems: this._memsFor(c, terms, per.nearby.map((p) => p.id), 5, 4) };
    const req = { asked: this._now(), forT: c.gameTime, reason, fallback, done: false, result: null, immediate };
    this._pending = req;
    st.lastDecideT = c.gameTime;
    this._budgetDay(c).decisions++;
    this._ask('decide', 'small', P.decideMessages(ctx), { maxTokens: 700, temperature: 0.8 }).then((j) => {
      req.done = true; req.result = j;
      if (req.stale || this._pending !== req) return;
      if (req.immediate) {
        this._pending = null;
        const c2 = this._clock(), o2 = this._options();
        const a = this._accept(j, o2, c2, fallback, reason);
        if (a && !this._chat?.running) { try { if (this.body.act({ id: a.id, hours: a.hours, note: a.intent, wakeAt: a.wakeAt })) this._commit(a, c2, o2); } catch (e) { this._warn('act', e); } }
      }
    });
    return req;
  }

  _accept(j, opts, c, fallback, reason) {
    if (!j || typeof j !== 'object') { this.stats.fallbacks++; return fallback; }
    let id = j.choice ?? j.id ?? j.option ?? j.action;
    let o = null;
    if (typeof id === 'number' || /^\d+$/.test(String(id ?? ''))) o = opts[+id - 1];
    if (!o && id != null) {
      const s = String(id).trim(), lc = s.toLowerCase();
      o = opts.find((x) => x.id === s) || opts.find((x) => x.id.toLowerCase() === lc) || opts.find((x) => x.id.toLowerCase() === lc.replace(/\s*:\s*/, ':'))
        || opts.find((x) => String(x.label || '').toLowerCase() === lc);
      if (!o) { const spec = this._normSpec(s); if (spec) o = this._resolve(spec, opts); }
    }
    if (!o) { this.stats.invalid++; this._log(c, `(invalid choice "${text(id, 40)}" → habit)`); return fallback; }
    if (o.cost && o.cost > this.st.wallet) { this.stats.invalid++; return fallback; }
    const thought = text(j.thought, 240);
    if (thought) this.mem.add({ t: c.gameTime, k: 'thought', text: thought, imp: 3 });
    const a = kindOf(o) === 'sleep' ? (this._isSleepTime(c.hour + 0.75, c.dow) ? this._sleepAction(opts, c) : this._nap(opts, j.hours)) : this._action(o, num(j.hours, 1), thought ? text(thought, 70) : 'my choice');
    a.thought = thought; a.say = speech(j.say, 70); a.llm = true; a.reason = reason;
    // the plan now has a detour: mark the current block as handled
    const b = this._block(c.hour); if (b && b.do !== a.id) b.started = true;
    return a;
  }

  /** Turn an action into what the Body runs; bookkeeping, bubble, life log. */
  _commit(a, c, opts) {
    if (!a) return null;
    if (a.id === 'stay' && !opts.find((o) => o.id === 'stay')) a = this._action(opts.find((o) => o.id === 'home') || { id: 'home', kind: 'home' }, a.hours, a.intent);
    const now = c.gameTime, k = a.kind || kindOf(a);
    const travel = num(a.minutes) / 60;
    const eff = Math.min(a.hours, STAY_CAP[k] ?? 99);
    const same = this.cur && this.cur.id === a.id && now - this.cur.t < 0.3;
    this.cur = { id: a.id, kind: k, t: now, hours: a.hours, endT: now + travel + eff, intent: a.intent, block: a.block || null, prefetched: false };
    if (a.block) a.block.started = true;
    if (FOOD.has(k) && c.hour >= 10.5 && c.hour < 15) this.st.lunchDay = c.day;
    // a bubble now and then: the plan's own line, or the decision's
    const line = a.say || (a.block?.say && !a.block.said && this.rnd() < 0.7 ? a.block.say : null);
    if (line && !same) { if (a.block) a.block.said = true; this._sayMe(line, 3.5); }
    if (!same) this._log(c, `${this.name} ${this._verb(a)}${a.thought ? ` — “${a.thought}”` : a.intent ? ` (${a.intent})` : ''}${line ? ` · says “${line}”` : ''}${a.llm ? '' : ' [plan]'}`);
    if (k === 'sleep' && this._reflectDue(c)) this._reflect(c);
    const out = { id: a.id, hours: a.hours, note: a.intent || '' };
    if (a.wakeAt != null) out.wakeAt = a.wakeAt;
    return out;
  }

  /** While something runs: if what comes next will need the model, ask now so the answer is ready. */
  _prefetch(c) {
    const cur = this.cur;
    if (!cur || cur.prefetched || this._pending || this._inflight || this._chat) return;
    const left = cur.endT - c.gameTime;
    if (left > 0.3 || left < 0.02) return;
    cur.prefetched = true;
    if (cur.kind === 'sleep' || cur.kind === 'work' && c.hour < this._self().job.shift[1] - 0.5) return;
    const opts = this._options(), per = this._perceive();
    const future = { ...c, hour: c.hour + left, gameTime: c.gameTime + left };
    const ev = this._evaluate(future, opts, per);
    if (ev.reason && this._canCall('decide')) this._requestDecision(ev.reason, ev.action, c, opts);
  }

  // ================================================================== perception
  _perceiveTick(c) {
    const per = this._perceive(), now = c.gameTime;
    // weather change
    if (this._lastWeather && c.weather !== this._lastWeather) {
      const was = this._lastWeather; this._lastWeather = c.weather;
      this.mem.add({ t: now, k: 'obs', text: c.weather === 'rain' ? 'It started raining.' : was === 'rain' ? 'The rain stopped.' : `The sky turned ${c.weather}.`, imp: 2 });
      const cur = this.cur;
      if (c.weather === 'rain' && cur && OUTDOOR.has(cur.kind) && cur.endT - now > 0.3 && !this._chat && !this._pending) {
        const opts = this._options(), fb = this._habit(c, opts, per, cur.endT - now);
        if (this._canCall('decide')) this._requestDecision(`It just started raining and I'm out: ${per.doing}.`, fb, c, opts, true);
        else if (fb && fb.id !== cur.id) { try { if (this.body.act({ id: fb.id, hours: fb.hours, note: fb.intent })) this._commit(fb, c, opts); } catch { /* ignore */ } }
      }
    } else this._lastWeather = c.weather;
    // notable sights (not the everyday tram)
    for (const s of per.sights) {
      if (/^rain|tram waiting/i.test(s)) continue;
      const key = `I noticed ${s}.`;
      if (this.mem.recent(12).some((m) => m.text === key)) continue;
      this.mem.add({ t: now, k: 'obs', text: key, imp: /gold|train/.test(s) ? 2 : 1, where: per.where });
      break;
    }
  }

  // ================================================================== memory retrieval
  /** k relevant + r recent memories (deduped), for a prompt. */
  _memsFor(c, terms, who = [], k = 6, r = 4) {
    const recent = this.mem.recent(r);
    const rel = this.mem.retrieve({ now: c.gameTime, terms, who, k, exclude: recent });
    return [...rel, ...recent].sort((a, b) => a.t - b.t);
  }

  // ================================================================== conversations
  async _converse(chat) {
    chat.running = true;
    const st = this.st, c = this._clock(), self = this._self();
    const id = chat.id;
    let npc = null; try { npc = this.body.npc(id); } catch { /* ignore */ }
    const finish = () => { try { if (!chat.ended) this.body.endChat(); } catch { /* ignore */ } if (this._chat === chat) this._chat = null; };
    if (!npc) { finish(); return; }
    const b = this._budgetDay(c); b.chats++; st.lastChatT = c.gameTime;
    try {
      const per = this._perceive();
      const key = relKey(id);
      const coworker = npc.coworker ?? (/caf[eé]/i.test(npc.occupation || '') && String(per.where || '').includes(self.job.place));
      if (coworker && !st.rels[key]) Object.assign(upsertRel(st.rels, { id, name: npc.name, how: `works with me at ${self.job.place}`, feeling: 1 }, c.gameTime), { coworker: true });
      const rel = st.rels[key];
      const why = coworker ? `We work together at ${self.job.place}.` : rel ? (rel.feeling >= 2 ? 'I like them and haven\'t talked in a while.' : 'I know them a little.')
        : 'I don\'t know them yet, but the moment seems right to say something.';
      const place = String(per.where || 'town');
      const ctx = { st, self, clock: c, per, rels: st.rels, workday: this._workday(c.dow), todayMoney: st.money, npc, rel, why,
        mems: this._memsFor(c, `${npc.name} ${npc.occupation} ${place}`, [id], 5, 3) };
      const resident = { name: this.name, job: `${self.job.title.toLowerCase()} from ${self.job.place}`, knownFace: coworker };
      const transcript = [];
      // 1. my opener
      const o = await this._ask('chat', 'big', P.openerMessages(ctx), { maxTokens: 600, temperature: 0.9 });
      if (chat.ended) return;
      const opener = speech(o?.say) || this._cannedOpener(c, rel, npc);
      await this._sayMe(opener); transcript.push({ me: true, text: opener });
      if (o?.thought) this._log(this._clock(), `${this.name} → ${npc.name}: “${opener}” (thinking: ${text(o.thought, 120)})`);
      else this._log(this._clock(), `${this.name} → ${npc.name}: “${opener}”`);
      // 2. their reply
      const nctx = { npc, resident, rel, transcript, clock: this._clock(), place, last: false };
      let r1 = await this._ask('chat', 'small', P.npcMessages(nctx), { maxTokens: 400, temperature: 0.9 });
      if (chat.ended) return;
      const reply1 = speech(r1?.say) || this._cannedReply(rel);
      await this._sayOther(id, reply1); transcript.push({ me: false, text: reply1 });
      this._log(this._clock(), `${npc.name}: “${reply1}”`);
      // 3. maybe one more exchange
      let change = 0.3, learned = null;
      if (this._canCall('chat2') && this.rnd() < 0.7 && !chat.ended) {
        const f = await this._ask('chat', 'big', P.followMessages({ ...ctx, transcript }), { maxTokens: 600, temperature: 0.9 });
        if (chat.ended) return;
        const line2 = speech(f?.say);
        if (line2) {
          change = clamp(num(f.feeling_change, 0.3), -1, 1); learned = f.learned && String(f.learned) !== 'null' ? text(f.learned, 120) : null;
          await this._sayMe(line2); transcript.push({ me: true, text: line2 });
          this._log(this._clock(), `${this.name}: “${line2}”${f.thought ? ` (thinking: ${text(f.thought, 100)})` : ''}`);
          const r2 = await this._ask('chat', 'small', P.npcMessages({ ...nctx, transcript, clock: this._clock(), last: true }), { maxTokens: 400, temperature: 0.9 });
          if (chat.ended) return;
          const reply2 = speech(r2?.say) || this._cannedBye();
          await this._sayOther(id, reply2); transcript.push({ me: false, text: reply2 });
          this._log(this._clock(), `${npc.name}: “${reply2}”`);
        }
      }
      // remember it
      const t = this._clock().gameTime;
      const firstMeet = !rel || (!(rel.talks > 0) && !rel.coworker);
      const summary = transcript.map((l) => `${l.me ? 'I' : npc.name.split(' ')[0]}: "${l.text}"`).join(' ');
      this.mem.add({ t, k: 'chat', text: `${firstMeet ? 'Met' : 'Talked with'} ${npc.name} (${npc.occupation}) at ${place.split(',')[0]}. ${summary}`, imp: firstMeet ? 5 : 4, who: [id], where: place });
      const r = upsertRel(st.rels, { id, name: npc.name, how: rel?.how || (coworker ? `works with me at ${self.job.place}` : `${String(npc.occupation || '').toLowerCase()}, met at ${place.split(',')[0]}`),
        feeling: (rel?.feeling ?? 0) + change, notes: learned ? `${rel?.notes ? `${rel.notes}; ` : ''}${learned}`.slice(-160) : rel?.notes, last: transcript[0]?.text ? `${text(transcript[0].text, 60)} / ${text(transcript[1]?.text, 60)}` : null }, t);
      r.talks = (r.talks || 0) + 1; r.lastTalk = t; r.occupation = npc.occupation;
      r.npcMemo = text(`${this.name} said "${transcript[0]?.text}"`, 120);
      await this.opts.sleepMs(2500);
    } catch (e) { this._warn('converse', e); }
    finally { finish(); }
  }

  async _sayMe(line, secs) { return this._sayAs('me', line, secs); }
  async _sayOther(id, line) { return this._sayAs(id, line); }
  async _sayAs(who, line, secs) {
    const s = secs ?? clamp(2.5 + line.length / 16, 3.5, 7);
    const wait = this._lastSayAt + this._lastSaySecs * 850 - this._now();
    const chat = this._chat?.running ? this._chat : null;
    if (wait > 0 && chat) await this.opts.sleepMs(Math.min(wait, 6000));
    if (chat && (chat.ended || this._chat !== chat)) return; // the conversation ended while we waited: don't say it into the air
    try { this.body.say(who, line, s); } catch { /* ignore */ }
    this._lastSayAt = this._now(); this._lastSaySecs = s;
  }

  _cannedOpener(c, rel) {
    const h = c.hour, pool = rel ? ['Hey, how have you been?', 'Oh, hi! Fancy seeing you here.', 'Busy day for you too?']
      : [h < 11 ? 'Morning! Lovely out, isn\'t it?' : h < 17 ? 'Nice day for it, huh?' : 'Evening! Long day?', 'Sorry — is this seat taken?'];
    if (c.weather === 'rain') pool.push('Some rain, huh?');
    return pool[Math.floor(this.rnd() * pool.length)];
  }
  _cannedReply(rel) { const pool = rel ? ['Oh, hey! Not bad, you?', 'Ha, same old. You?'] : ['Hm? Oh — yes, it is!', 'Haha, sure is.']; return pool[Math.floor(this.rnd() * pool.length)]; }
  _cannedBye() { return ['Anyway — see you around!', 'Take care, ne.', 'Catch you later!'][Math.floor(this.rnd() * 3)]; }

  // ================================================================== reflection
  _eveningDay(c) { return c.hour < 5 ? c.day - 1 : c.day; }
  _reflectDue(c) { return !this._reflecting && this.st.lastReflectDay !== this._eveningDay(c) && (c.hour >= this._bed() - 2.5 || c.hour < 5) && c.gameTime - (this.st.lastReflectT ?? -99) > 10; }

  async _reflect(c) {
    if (this._reflecting) return;
    this._reflecting = true;
    const st = this.st, self = this._self(), now = c.gameTime, evDay = this._eveningDay(c);
    try {
      const since = Math.max(st.lastReflectT ?? now - 24, now - 26);
      let today = this.mem.between(since, now + 0.01).filter((m) => m.k !== 'day');
      if (today.length > 28) { const keep = new Set([...today].sort((a, b) => b.imp - a.imp).slice(0, 28)); today = today.filter((m) => keep.has(m)); }
      const money = { start: st.money.start, earned: st.money.earned, spent: st.money.spent, end: st.wallet - RENT };
      const people = Object.values(st.rels).sort((a, b) => (b.lastTalk ?? b.met ?? 0) - (a.lastTalk ?? a.met ?? 0)).slice(0, 8)
        .map((r) => `${r.key} · ${r.name}${r.occupation ? ` (${r.occupation})` : ''} — ${r.how || '?'}; feeling ${r.feeling}; ${r.notes || ''}`).join('\n');
      const canAsk = this._canCall('reflect');
      if (!canAsk && this._now() < this._backoffUntil && this._backoffUntil - this._now() < 120000 && !(c.hour >= 3 && c.hour < 5)) return; // try again in a moment (update retries while asleep)
      const j = canAsk ? await this._ask('reflect', 'big', P.reflectMessages({ st, self, clock: c, today: today.map((m) => ({ ...m, text: text(m.text, 160) })), money, people }), { maxTokens: 2200, temperature: 0.8 }) : null;
      const t = this._clock().gameTime;
      if (j && typeof j === 'object') {
        if (Array.isArray(j.beliefs) && j.beliefs.length) st.beliefs = j.beliefs.map((b) => text(b, 140)).filter(Boolean).slice(0, 6);
        if (Array.isArray(j.goals) && j.goals.length) {
          const goals = [];
          for (const g of j.goals.slice(0, 5)) {
            const gt = text(g?.text, 140); if (!gt) continue;
            const status = ['active', 'done', 'abandoned'].includes(g.status) ? g.status : 'active';
            const old = st.goals.find((x) => x.text === gt);
            goals.push({ text: gt, why: old?.why || '', status, progress: clamp(Math.round(num(g.progress, old?.progress ?? 0)), 0, 100), next: text(g.next, 100), since: old?.since ?? evDay });
            if (status !== 'active' && old?.status === 'active') this.mem.add({ t, k: 'refl', text: `${status === 'done' ? 'Done' : 'Let go of'}: ${gt}.`, imp: 7 });
          }
          if (goals.some((g) => g.status === 'active')) st.goals = goals.filter((g) => g.status === 'active' || st.goals.some((o) => o.text === g.text && o.status === 'active')).slice(0, 5);
        }
        for (const p of (Array.isArray(j.people) ? j.people : []).slice(0, 10)) {
          if (!p || (!p.key && !p.name)) continue;
          let key = p.key && st.rels[p.key] ? p.key : null;
          if (!key && p.name) key = Object.values(st.rels).find((r) => r.name.toLowerCase() === String(p.name).toLowerCase())?.key || null;
          const r = st.rels[key];
          upsertRel(st.rels, { key: key || undefined, name: p.name || r?.name, how: p.how, feeling: Number.isFinite(+p.feeling) ? p.feeling : r?.feeling, notes: p.notes }, t);
        }
        for (const ins of (Array.isArray(j.insights) ? j.insights : []).slice(0, 3)) { const tx = text(ins?.text ?? ins, 200); if (tx) this.mem.add({ t, k: 'refl', text: tx, imp: clamp(num(ins?.importance, 6), 4, 10) }); }
        if (j.journal) this.mem.add({ t, k: 'thought', text: text(j.journal, 240), imp: 5 });
        if (j.day_summary) this.mem.add({ t, k: 'day', text: `${DAY_SHORT[c.hour < 5 ? (c.dow + 6) % 7 : c.dow]}: ${text(j.day_summary, 200)}`, imp: 6 });
        if (typeof j.story === 'string' && j.story.length > 40) st.story = text(j.story, 900);
        if (j.tomorrow) this.mem.add({ t, k: 'thought', text: `Tomorrow: ${text(j.tomorrow, 160)}`, imp: 3 });
        this._log(this._clock(), `${this.name} reflects: “${text(j.journal || j.day_summary || '', 300)}”`);
        if (st.story) this._log(this._clock(), `story so far: ${st.story}`);
      } else {
        // no budget: a plain day summary from what mattered most
        const top = [...today].sort((a, b) => b.imp - a.imp).slice(0, 3).map((m) => text(m.text, 70));
        this.mem.add({ t, k: 'day', text: `${DAY_SHORT[c.hour < 5 ? (c.dow + 6) % 7 : c.dow]}: ${top.join(' / ') || 'a quiet day'}`, imp: 4 });
        this._log(this._clock(), `${this.name} falls asleep without much thought (no reflection call)`);
      }
      if (j || !canAsk) { st.lastReflectDay = evDay; st.lastReflectT = t; }
      this.mem.prune(t);
      pruneRels(st.rels, t);
    } catch (e) { this._warn('reflect', e); }
    finally { this._reflecting = false; }
  }

  // ================================================================== catch-up
  async _catchUp(gapH, c, realGapMs) {
    const st = this.st, self = this._self(), job = self.job;
    const t1 = c.gameTime, t0 = t1 - gapH;
    // ---- the accounting (code, not the model)
    let workH = 0, workDays = 0, offDays = 0;
    const dayLines = [];
    const d0 = Math.floor(t0 / 24) + 1;
    for (let d = d0; d <= c.day; d++) {
      const ds = (d - 1) * 24, dow = dowOf(d, c.day, c.dow), wd = !(job.daysOff || []).includes(dow);
      const a = Math.max(t0, ds), b = Math.min(t1, ds + 24); if (b - a < 0.5) continue;
      if (wd) {
        let h = Math.max(0, Math.min(b, ds + job.shift[1]) - Math.max(a, ds + job.shift[0]));
        if (h >= 6) h -= 0.5;
        if (h > 0.2) { workH += h; workDays++; }
        dayLines.push(`${DAY_NAMES[dow]} (day ${d}): work day${h > 0.2 ? `, ${h.toFixed(1)} h at ${job.place}` : ''}`);
      } else { offDays++; dayLines.push(`${DAY_NAMES[dow]} (day ${d}): day off`); }
    }
    const wages = Math.round(workH * job.wagePerHour);
    const nights = Math.max(0, c.day - st.lastRentDay);
    const rent = nights * RENT;
    const ordinary = Math.round((gapH / 24) * 1600 / 10) * 10 + workDays * 360;
    const walletEst = st.wallet + wages - rent - ordinary;
    const coarse = gapH > 72;
    const facts = coarse
      ? [`${Math.round(gapH / 24)} days: ${workDays} work days and ${offDays} days off; about ${Math.round(workH)} hours at ${job.place}.`]
      : dayLines.slice(-4);
    facts.push(`Money: wages ${yen(wages)}, rent ${yen(rent)}, ordinary meals, fares and small things ≈ ${yen(ordinary)} → about ${yen(walletEst)} now.`);
    const h = c.hour;
    const asleep = this._isSleepTime(h, c.dow), atWork = this._workday(c.dow) && h >= job.shift[0] && h < job.shift[1] - 0.2;
    const forced = asleep ? 'asleep at home' : atWork ? `at work at ${job.place}` : null;
    const opts = this._options(); this._learn(opts);
    const optIds = opts.map((o) => o.id).filter((id) => id !== 'stay' && id !== 'sleep').slice(0, 16);
    const last = this.mem.recent(1)[0];
    const gap = { hours: gapH, fromStamp: stamp(t0, c.day, c.dow), lastDoing: last ? text(last.text, 90) : '' };

    // ---- apply the accounting
    st.wallet = walletEst; st.lastRentDay = c.day;
    st.money = { day: c.day, start: walletEst, earned: 0, spent: 0 };
    if (st.plan && st.plan.day !== c.day) st.plan = null;

    let j = null;
    if (gapH >= 4 && this._canCall('catchup')) { // a quick reload isn't worth a story; a real absence is
      j = await this._ask('catchup', 'big', P.catchupMessages({ st, self, clock: c, gap, facts, coarse, optIds, forced }), { maxTokens: 1700, temperature: 0.85 });
    }
    const tNow = this._clock().gameTime;
    if (j && typeof j === 'object') {
      const extra = clamp(Math.round(num(j.extra_spent, 0)), 0, Math.max(0, Math.min(15000, walletEst * 0.4)));
      st.wallet -= extra;
      if (j.summary) this.mem.add({ t: t1 - 0.02, k: 'gap', text: `(${Math.round(gapH)} h) ${text(j.summary, 230)}`, imp: 6 });
      const moments = Array.isArray(j.moments) ? j.moments.slice(0, 5) : [];
      moments.forEach((m, i) => {
        const tm = this._momentTime(m?.when, t0, t1, c) ?? t0 + ((i + 1) / (moments.length + 1)) * (t1 - t0);
        const tx = text(m?.text, 200); if (tx) this.mem.add({ t: tm, k: 'act', text: tx, imp: clamp(num(m.importance, 4), 1, 9) });
      });
      this.mem.list.sort((a, b) => a.t - b.t);
      for (const p of (Array.isArray(j.people) ? j.people : []).slice(0, 4)) {
        if (!p?.name) continue;
        const ex = Object.values(st.rels).find((r) => r.name.toLowerCase() === String(p.name).toLowerCase());
        upsertRel(st.rels, { key: ex?.key, name: p.name, how: p.how, feeling: num(p.feeling, ex?.feeling ?? 1), notes: p.notes }, tNow);
      }
      if (j.thought) this.mem.add({ t: tNow, k: 'thought', text: text(j.thought, 200), imp: 3 });
      this._log(c, `${this.name} — while away (${Math.round(gapH)} h): ${text(j.summary, 300)} [wallet ${yen(st.wallet)}]`);
    } else {
      this.mem.add({ t: t1 - 0.02, k: 'gap', text: `(${Math.round(gapH)} h) The usual: ${workDays ? `${workDays} shift${workDays > 1 ? 's' : ''} at ${job.place}` : 'no work'}${offDays ? `, ${offDays} day${offDays > 1 ? 's' : ''} off` : ''}.`, imp: 4 });
      this._log(c, `${this.name} — time passed (${Math.round(gapH)} h), routine summary [wallet ${yen(st.wallet)}]`);
    }
    // ---- where they are now
    let where = asleep ? 'sleep' : atWork ? 'work' : null;
    if (!where) { const w = String(j?.where_now || '').trim(); where = optIds.includes(w) ? w : (this._resolve(this._normSpec(w), opts)?.id || 'home'); }
    const needs = j?.needs && typeof j.needs === 'object' ? j.needs : {};
    const n = {
      hunger: clamp(num(needs.hunger, asleep ? 0.35 : 0.45), 0, 0.9), energy: clamp(num(needs.energy, asleep ? 0.35 : 0.65), 0.1, 1),
      social: clamp(num(needs.social, 0.4), 0, 0.9), fun: clamp(num(needs.fun, 0.4), 0, 0.9),
    };
    try { this.body.teleport(where); } catch (e) { this._warn('teleport', e); }
    try { this.body.setNeeds(n); } catch (e) { this._warn('setNeeds', e); }
    this.cur = { id: where, kind: kindOf({ id: where }), t: tNow, endT: tNow + 1, hours: 1, prefetched: true };
    if (where === 'sleep') this.cur.endT = tNow + this._hoursUntilWake(c);
    // nightly bookkeeping that the gap skipped
    st.lastReflectDay = c.day - 1; // tonight's reflection still to come (before 05:00 the gap night counts as reflected)
    st.lastReflectT = tNow - 12;
    this.mem.prune(tNow); pruneRels(st.rels, tNow);
  }

  _momentTime(when, t0, t1, c) {
    const s = String(when || '');
    const dm = s.match(/(Sun|Mon|Tue|Wed|Thu|Fri|Sat)/i), hm = parseHour((s.match(/\d{1,2}[:.]\d{2}/) || [''])[0]);
    if (!dm || !Number.isFinite(hm)) return null;
    const dow = DAY_SHORT.findIndex((d) => d.toLowerCase() === dm[1].toLowerCase());
    for (let d = c.day; d >= Math.floor(t0 / 24) + 1; d--) if (dowOf(d, c.day, c.dow) === dow) { const t = (d - 1) * 24 + hm; if (t >= t0 && t <= t1) return t; }
    return null;
  }

  // ================================================================== words
  _actText(kind, place, intent) {
    const p = place, i = intent ? ` — ${intent}` : '';
    const m = { work: `Worked at ${p}`, sleep: 'Went to bed', home: 'Spent time at home', eat: `Ate at ${p}`, yatai: `Got street food at ${p}`, cafe: `Had a coffee at ${p}`, shop: `Browsed ${p}`,
      bench: `Sat on ${p}`, square: `Hung out at ${p}`, park: `Walked in ${p}`, shrine: `Visited ${p}`, garden: `Watched the koi at ${p}`, river: `Sat by ${p}`, stroll: `Looked around ${p}`,
      sunbathe: 'Lay on the beach', swim: 'Swam in the sea', beachwalk: 'Walked along the waterline', beachchair: 'Relaxed under a beach umbrella', kiosk: 'Bought something at the beach kiosk', chat: `Chatted at ${p}` }[kind];
    return `${m || `${kind} at ${p}`}${i}.`;
  }

  _verb(a) {
    const [k, name] = String(a.id).split(':');
    const job = this._self().job;
    const v = { work: `heads to work at ${job.place}`, home: 'goes home', sleep: 'goes to bed', eat: `goes to eat at ${name}`, cafe: name === job.place ? `sits down as a customer at ${name}` : `gets a coffee at ${name}`,
      shop: `browses ${name}`, yatai: 'grabs street food at a yatai', bench: 'sits on a bench', square: 'heads to the central square', park: 'walks in Sakura Linear Park', shrine: 'climbs to the shrine',
      garden: 'goes to watch the koi', river: 'sits by the river', beach: 'goes to the beach', visit: `looks around "${name}"`, stay: 'stays put' }[k];
    return v ? `${v} for ${num(a.hours, 1).toFixed(1)} h` : String(a.id);
  }

  _log(c, line) {
    const s = `${DAY_SHORT[c.dow] ?? ''} ${c.timeStr ?? hhmm(c.hour)} — ${line}`;
    try { this.llm.log?.(s); } catch { /* ignore */ }
    try { this.opts.onLog?.(s); } catch { /* ignore */ }
  }

  _warn(where, e) {
    try { (globalThis.console?.warn || (() => {}))(`[mind] ${where}:`, e?.message || e); } catch { /* ignore */ }
  }
}
