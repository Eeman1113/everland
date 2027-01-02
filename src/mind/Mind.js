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
//   life          (server only, attachLife()) the Persistent Life host (server/life/host): the economy keeps the books
//                 (payroll, monthly rent, prices), memory v2 retrieves and grounds, psyche runs System 1 (habits and
//                 valuation decide most free-time choices without the LLM) and nightly reflection items, the social
//                 world starts conversations, and the life's options (cook, shop, clinic, call…) join the options
//
// Pure JS: no three.js, no DOM — runs in node (scripts/mind-sim.mjs).
// =====================================================================================================
import { SHOPS } from '../data/layout.js'; // pure data: the shōtengai's shops (names the resident knows by heart)
import { MemoryStream, upsertRel, pruneRels, relKey, feelingWord } from './memory.js';
import * as P from './prompts.js';
import { DAY_NAMES, DAY_SHORT, clamp, num, hhmm, parseHour, stamp, yen, speech, text, parseJSON, dowOf, sleep, keywords,
  numLoose, importance, feelingNum, unit, percent, durationHours, oneOf, listOf, strList, obj, closestOption } from './util.js';

const KINDS = new Set(['work', 'home', 'sleep', 'eat', 'cafe', 'shop', 'yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river', 'beach', 'visit', 'stay']);
// the Persistent Life's option kinds (server/life/host: an option id's prefix), accepted only when a life is attached
const LIFE_KINDS = new Set(['cook', 'snack', 'coffee', 'tea', 'drink', 'smoke', 'look', 'dishes', 'laundry', 'clean', 'rubbish', 'futon', 'read', 'records', 'order', 'refuel', 'repair', 'collect', 'replace', 'paybill',
  'borrow', 'return', 'medicine', 'rest', 'pharmacy', 'clinic', 'callInSick', 'ambulance', 'rehab', 'stretch', 'atm', 'bankbook', 'shift', 'pension', 'answer', 'call', 'message', 'dropby', 'meet', 'reminisce', 'gym', 'library', 'konbini']);
const HOME_FOOD = new Set(['cook', 'konbini']);  // meals that aren't 'eat' (the lunch logic counts them)
const HARD_DAILY_CALLS = 14;   // every call that isn't a one-off boot call (plan, decide, chat, reflect, life), per game day
const MIND_SCHEMA = 2;         // st.schema (top-level v stays 1: the server's boot gate)
const OUTDOOR = new Set(['yatai', 'bench', 'square', 'park', 'shrine', 'garden', 'river', 'beach', 'visit']);
const FOOD = new Set(['eat', 'yatai']);
const PAID_KINDS = new Set(['eat', 'cafe', 'shop', 'yatai', 'kiosk']);
const STAY_CAP = { eat: 2, cafe: 2, shop: 1, yatai: 0.8, visit: 1 }; // the Body caps these durations
const RENT = 2000;
const START_WALLET = 30000;
const MAX_STATE_BYTES = 60000; // was 56000; +4 KB for the money ledger and possessions so no memory is shed for them
const LEDGER_DAYS = 60;        // daily money rows kept in state (for the life-log page)
// words that say nothing about a particular building (a plan intent naming only these is not about the place)
const GENERIC = new Set('look around visit visiting browse browsing stop drop dropping stopping walk wander stroll quick time bit little local quiet place places spot inspiration inspire curious curiosity unwind relax clear mind head see check new something nice good people maybe say hello break after work evening afternoon morning yo workshop workshops studio studios building buildings project projects shop shops thing things'.split(' '));

/**
 * Possessions verified from the life log (log.txt), for saves made before possessions existed. Each is applied once,
 * only to the matching resident, only when the saved state itself still mentions the thing. Nothing about the
 * price is known, so no money moves.
 *   scooter — log.txt 2026-12-19 09:09:57 (game Mon 00:02, the night of Day 238): reflection "Lena sent the final
 *   receipt, so the bike's officially mine"; story "Today I finally settled the scooter payment with Lena's help, so
 *   the bike is mine … The scooter goal is complete". The seller was Kazuo (rels: "Mechanic, potential scooter seller").
 */
const LOG_VERIFIED_POSSESSIONS = [
  { who: 'Takeshi Moriyama', born: 7.25, mention: /scooter/i,
    item: { id: 'scooter', name: 'his scooter', since: 5711.9, note: 'bought on Day 238 after weeks of saving for it (the deal with Kazuo settled, Lena passed on the receipt; the price was never written down)' } },
];

const kindOf = (o) => o?.kind || String(o?.id ?? '').split(':')[0];
// life options that carry a duty's urgency (psyche.duty weighs them): a bill slip, the broken scooter (phone the
// workshop, push it round, collect it when it is ready)
const DUTY_KINDS = new Set(['paybill', 'repair', 'phone', 'collect', 'fetch']);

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
    this._bldg = new Map();         // building catalogue (not saved): name → { name, district, desc, topics, language }
    this.cur = null;                // the action under way { id, kind, t, endT, hours, note, intent, block, prefetched }
    this.life = opts.life || null;  // the Persistent Life host's mindApi (server/life/host), or null (browser, sims)
    this._restored = false;
    this.stats = { calls: 0, byDay: {}, byPurpose: {}, failures: 0, invalid: 0, junk: 0, fallbacks: 0, exhausted: 0 };
  }

  // ================================================================== public API
  get name() { return this.st?.identity?.name || null; }

  /** { name, gender, age } or null before identity exists. */
  profile() {
    const id = this.st?.identity; if (!id) return null;
    let age = id.age; if (this.life?.age) { try { const a = this.life.age(); if (Number.isFinite(a)) age = a; } catch { /* the identity's */ } } // derived from the calendar
    return { name: id.name, gender: ['female', 'male', 'nonbinary'].includes(id.gender) ? id.gender : 'nonbinary', age };
  }

  /** Things the resident owns: [{ id, name, since (game h), note, price? }] (copies). */
  possessions() { return (this.st?.possessions || []).map((p) => ({ ...p })); }
  owns(id) { return !!this.st?.possessions?.some((p) => p.id === id); }

  /** The money ledger: closed days [day, start, earned, spent, rent, other, end] (oldest first) + today so far. */
  ledger() { const st = this.st; if (!st) return null; return { days: (st.ledger || []).map((r) => [...r]), today: { ...st.money }, wallet: st.wallet }; }

  /** Do they have a relationship entry for this townsperson? */
  knows(npcId) { return !!this.st?.rels?.[relKey(npcId)]; }

  /** Load a saved mind synchronously (before init), so a life host can be built on it before the catch-up runs. */
  restore(saved) {
    if (saved && typeof saved === 'object' && saved.identity && saved.identity.name) { this._load(saved); this._restored = true; }
    return !!this._restored;
  }

  /** The Persistent Life host's mindApi (server/life/host): attached after restore(), before init(). */
  attachLife(api) {
    this.life = api || null;
    if (this.life?.onMoney && !this.opts.onMoney) this.opts.onMoney = (m) => this.life.onMoney(m);
    if (this.st && this.life) this._migrate(this._clock());
  }

  async init(saved, { realGapMs = 0, gameGapHours = 0 } = {}) {
    const c = this._clock();
    try {
      if (saved && typeof saved === 'object' && saved.identity && saved.identity.name) {
        if (!this._restored) this._load(saved);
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
      if (ev.reason && this.life) {
        // System 1 (psyche): a strong habit or a clear preference acts without the model; only a real choice is thought over
        const s1 = this._system1(ev, c, opts);
        if (s1.action) return this._commit(s1.action, c, opts);
        if (s1.think && this._canCall('decide')) { this._requestDecision(ev.reason, ev.action, c, s1.opts); return null; }
        return this._commit(ev.action, c, opts);
      }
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
          this._settleMoney(c); // a wage tick just after midnight belongs to the new day
          // with the economy's payroll the hours accrue there and the wages arrive monthly (mirrored back via mirrorMoney)
          if (amt && !this.life?.accrualOnly?.(ev, now)) this._money(amt, 'earned', ev.text, c); break;
        }
        case 'paid': {
          const amt = Math.max(0, Math.round(num(ev.amount ?? ev.cost)));
          this._settleMoney(c);
          if (amt) this._money(-amt, 'spent', ev.place, c);
          if (this.cur) this.cur.charged = true;
          break;
        }
        case 'boarded': {
          const fare = Math.max(0, Math.round(num(ev.cost, /hana/i.test(ev.line || '') ? 200 : 0)));
          this._settleMoney(c);
          if (fare) this._money(-fare, 'spent', `${ev.line || 'tram'} fare`, c);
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
          if (kind === 'eat' || kind === 'yatai' || kind === 'kiosk' || HOME_FOOD.has(kind)) { const h = c.hour; if (h >= 10.5 && h < 15) st.lunchDay = c.day; }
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
          this._noteBuilding(p.name, p);
          break;
        }
        case 'chatStart': {
          const id = ev.with;
          if (ev.initiator === 'npc' && !this._chat?.running) { this._chat = { id, name: ev.name, asked: this._now(), adopted: true, npcFirst: true, intent: ev.intent || null, topic: ev.topic || null }; this._converse(this._chat); break; }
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
      try { if (this.life?.constraints?.()?.confinedTo) return null; } catch { /* */ }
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
      wallet: START_WALLET, money: { day: c.day, start: START_WALLET, earned: 0, spent: 0, rent: 0, other: 0 }, ledger: [], possessions: [], journals: [],
      plan: null, places: {}, visited: [], budget: { day: c.day, calls: 0, chats: 0, decisions: 0 },
      lastT: c.gameTime, lastRentDay: c.day, lastReflectDay: null, lastReflectT: c.gameTime, lastChatT: -99, lastDecideT: -99, lunchDay: null,
    };
    this.mem = this._wrapMem(new MemoryStream());
  }

  /** Every memory the Mind encodes also reaches the life's memory (v2: dated, cued, never deleted), except the nightly
   *  reflection's own journal / insights / day summary, which memory.addReflection stores itself. */
  _wrapMem(ms) {
    const add = ms.add.bind(ms);
    ms.add = (m) => { const r = add(m); if (r && this.life && !this._noLifeMem) { try { this.life.memAdd(m); } catch { /* the life must never break the mind */ } } return r; };
    return ms;
  }

  /** Mind schema migrations (idempotent; fingerprinted to identity + born; each logged once). Top-level v stays 1. */
  _migrate(c) {
    const st = this.st; if (!st) return;
    const fp = `${st.identity?.name || '?'}|${st.born}`;
    if ((st.schema || 1) >= MIND_SCHEMA && st.migrated?.fp === fp) return;
    const from = st.schema || 1;
    // 1 → 2: the Persistent Life takes over the story (memory v2 chapters), the books (economy) and the prices; the
    // mind keeps everything it had (st.story stays as it was, frozen: no longer rewritten or shown in prompts)
    st.schema = MIND_SCHEMA;
    st.migrated = { fp, from, to: MIND_SCHEMA, t: +c.gameTime.toFixed(2) };
    this._log(c, `[mind] state migrated: schema ${from} → ${MIND_SCHEMA} (${fp}; the story moves to memory chapters, the books to the economy; nothing removed)`);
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
      // optional fields added later (older saves have none of them): safe defaults, nothing else is touched
      ledger: Array.isArray(s.ledger) ? s.ledger.filter((r) => Array.isArray(r) && r.length >= 7).slice(-LEDGER_DAYS) : [],
      journals: Array.isArray(s.journals) ? s.journals.filter((x) => typeof x === 'string').slice(-4) : [],
    });
    // the day in progress: older saves track only start/earned/spent
    if (this.st.money && typeof this.st.money === 'object') { this.st.money.rent = num(this.st.money.rent, 0); this.st.money.other = num(this.st.money.other, 0); }
    this.st.possessions = Array.isArray(s.possessions) ? s.possessions.filter((p) => p && p.id && p.name).map((p) => ({ ...p })) : this._seedPossessions(s, c);
    if (!this.st.identity.provisional) delete this.st.identity.provisional;
    if (s.schema) this.st.schema = s.schema;
    if (s.migrated) this.st.migrated = s.migrated;
    this.mem = this._wrapMem(new MemoryStream(s.mem));
    if (s.cur) this.cur = null; // the Body restarts whatever it was doing
  }

  /** Once, for a save that predates possessions: what the resident's own record says they own. Never moves money. */
  _seedPossessions(s, c) {
    const found = [];
    try {
      const id = s.identity || {};
      const blob = JSON.stringify([s.story, s.goals, s.beliefs, s.rels, s.mem]);
      // generic evidence in the state itself ("bought my scooter", "the bike is officially mine")
      const THINGS = 'scooter|bike|bicycle|motorbike|moped|guitar|camera|record player|turntable|surfboard|kayak|car';
      const re = new RegExp(`\\b(?:bought|purchased|paid off)\\s+(?:my|a|the|a new|my new)\\s+(${THINGS})\\b|\\b(${THINGS})\\b[^.\"]{0,40}\\b(?:is|'s) (?:officially |finally |now )?mine\\b`, 'i');
      const m = blob.match(re);
      if (m) {
        const thing = (m[1] || m[2]).toLowerCase(), pid = thing.replace(/\s+/g, '-');
        found.push({ id: pid === 'bike' || pid === 'moped' ? 'scooter' : pid, name: `${id.gender === 'female' ? 'her' : id.gender === 'male' ? 'his' : 'their'} ${thing}`, since: num(s.lastT, c.gameTime), note: 'the saved record says it is theirs' });
      }
      for (const v of LOG_VERIFIED_POSSESSIONS) {
        if (id.name !== v.who || Math.abs(num(s.born, -1) - v.born) > 0.01 || !v.mention.test(blob)) continue;
        const i = found.findIndex((p) => p.id === v.item.id);
        if (i >= 0) found[i] = { ...v.item }; else found.push({ ...v.item });
      }
      for (const p of found) this._log(c, `· ${id.name || 'The resident'} has ${p.name}: ${p.note}`);
    } catch (e) { this._warn('possessions', e); }
    return found;
  }

  /** Add a possession (a new thing they own). */
  _addPossession(p, c) {
    const st = this.st; st.possessions ||= [];
    if (st.possessions.some((x) => x.id === p.id)) return null;
    const item = { id: text(p.id, 30), name: text(p.name, 50), since: +num(p.since, c.gameTime).toFixed(2), note: text(p.note, 160) };
    if (p.price) item.price = Math.round(p.price);
    st.possessions.push(item); st.possessions = st.possessions.slice(-12);
    return item;
  }

  // ================================================================== buildings (each one is a real project: facts only from the data)
  _noteBuilding(name, info = null) {
    if (!name) return null;
    let b = this._bldg.get(name);
    if (b && !info) return b;
    let p = info; if (!p) { try { p = this.body.readBuilding?.(name); } catch { p = null; } }
    if (!p && b) return b;
    b = { name, district: text(p?.district, 40) || null, desc: text(p?.description, 120) || null, topics: Array.isArray(p?.topics) ? p.topics.slice(0, 5).map((t) => text(t, 24)) : [], language: text(p?.language, 20) || null, known: !!p };
    this._bldg.set(name, b);
    if (this._bldg.size > 500) this._bldg.delete(this._bldg.keys().next().value);
    return b;
  }
  _building(name) { return name ? this._bldg.get(name) || this._noteBuilding(name) : null; }
  _bldgWords(b) { const w = keywords(`${b.name.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')} ${b.desc || ''} ${(b.topics || []).join(' ')} ${b.language || ''}`); for (const g of GENERIC) w.delete(g); return w; }
  /** How well a free-text intent matches a building's real description/topics/name (0 = not at all). */
  _bldgScore(b, intent) {
    const q = keywords(intent); for (const g of GENERIC) q.delete(g);
    if (!q.size) return 0;
    const w = this._bldgWords(b); let hit = 0;
    for (const t of q) if (w.has(t) || [...w].some((x) => x.length >= 5 && t.length >= 5 && (x.startsWith(t) || t.startsWith(x)))) hit++;
    return hit;
  }
  /** Buildings worth naming in a prompt: those in the option list first, then known ones not visited lately. */
  _buildingCard(opts, n = 6) {
    const seen = new Set(this.st.visited || []), out = [], names = new Set();
    for (const o of opts) if (kindOf(o) === 'visit') { const nm = String(o.id).slice(6); if (!names.has(nm)) { names.add(nm); out.push({ b: this._building(nm), minutes: o.minutes }); } }
    const rest = [...this._bldg.values()].filter((b) => !names.has(b.name) && b.desc && !seen.has(b.name));
    for (let i = 0; i < rest.length && out.length < n; i++) { const b = rest[(Math.floor(this._clock().day * 7) + i * 13) % rest.length]; if (!names.has(b.name)) { names.add(b.name); out.push({ b }); } }
    return out.filter((x) => x.b).slice(0, n);
  }
  /** A visit's intent must be about the real building: keep the model's words only when they match it. */
  _visitIntent(name, intent) {
    const b = this._building(name);
    if (!b) return text(intent, 80) || 'a look around';
    if (intent && this._bldgScore(b, intent) > 0) return text(intent, 80);
    return b.desc ? 'curious what it is' : 'a look around';
  }

  // ================================================================== identity
  async _birth(c, retry) {
    const self = this._self();
    const seed = P.identitySeed(this.rnd);
    const j0 = await this._ask('identity', 'big', P.identityMessages(self, seed), { maxTokens: 1800, temperature: 1.0 });
    const j = j0 ? obj(j0, ['name', 'personality']) : null;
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
    j = obj(j, ['name', 'personality']);
    const name = text(j.name, 40);
    if (!name || name.length < 3 || /null|undefined|given|family/i.test(name)) return null;
    const list = (a, n, m = 60) => strList(a, n, m);
    const wakeW = parseHour(j.wake_workday), wakeO = parseHour(j.wake_dayoff), bed = parseHour(j.bedtime);
    const gender = ['female', 'male', 'nonbinary'].includes(String(j.gender).toLowerCase()) ? String(j.gender).toLowerCase() : seed.gender;
    return {
      name, gender, age: clamp(Math.round(numLoose(j.age, seed.age)), 18, 75),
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
    const bl = strList(j?.beliefs, 5, 140);
    st.beliefs = bl.length ? bl : ['I like a quiet, steady life.', 'Good coffee fixes most mornings.'];
    const gl = listOf(j?.goals, 3);
    st.goals = (gl.length ? gl : [{ text: 'Save ¥100,000 by the end of the season', why: 'a cushion' }])
      .map((g) => ({ text: text(typeof g === 'string' ? g : g?.text, 140), why: text(g?.why, 120), status: 'active', progress: 0, since: c.day })).filter((g) => g.text).slice(0, 3);
    for (const p of listOf(j?.people, 3)) {
      const nm = text(p?.name, 40); if (!nm) continue;
      upsertRel(st.rels, { name: nm, how: text(p.how, 80), feeling: feelingNum(p.feeling, 2), notes: text(p.notes, 160) }, now);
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
  /** Today's work as the economy schedules it (holidays, cut hours, extra shifts), or null without a life. */
  _today(c = this._clock()) {
    if (!this.life?.schedule) return null;
    if (this._todayC && this._todayC.day === c.day && Math.abs(this._todayC.t - c.gameTime) < 0.25) return this._todayC.v;
    let v = null; try { v = this.life.schedule(c.gameTime); } catch { v = null; }
    this._todayC = { day: c.day, t: c.gameTime, v };
    return v;
  }

  _options() { try { const o = this.body.options(); return Array.isArray(o) ? o.filter((x) => x && x.id) : []; } catch { return []; } }
  _perceive() {
    try { const p = this.body.perceive() || {}; return { where: p.where || 'town', doing: p.doing || 'idle', state: p.state, needs: { hunger: 0.3, energy: 0.7, social: 0.3, fun: 0.3, ...(p.needs || {}) }, nearby: Array.isArray(p.nearby) ? p.nearby : [], sights: Array.isArray(p.sights) ? p.sights : [] }; }
    catch { return { where: 'town', doing: 'idle', needs: { hunger: 0.3, energy: 0.7, social: 0.3, fun: 0.3 }, nearby: [], sights: [] }; }
  }

  _workday(dow) {
    const c = this._clock();
    if (this.life && dow === c.dow) {
      const s = this._today(c);
      if (s) { if (!s.workday) return false; return !this.life.constraints?.()?.cantWork; }
    }
    return !(this._self().job.daysOff || []).includes(dow);
  }
  /** [start, end] of today's shift (the economy's schedule when there is one). */
  _shift(c = this._clock()) { const s = this._today(c); const j = this._self().job.shift; return s?.workday ? [s.start ?? j[0], s.end ?? j[1]] : j; }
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
      if (o.life) continue; // the life's activities aren't places to remember
      const k = kindOf(o);
      if (k === 'visit') { this._noteBuilding(String(o.id).slice(6)); continue; }
      if (!KINDS.has(k) || k === 'stay') continue;
      if (!places[o.id]) places[o.id] = { id: o.id, kind: k, cost: num(o.cost), label: text(o.label, 60) };
      else if (o.cost) places[o.id].cost = num(o.cost);
    }
    const ids = Object.keys(places); if (ids.length > 50) for (const id of ids.slice(0, ids.length - 50)) delete places[id];
  }

  // ================================================================== money
  // Every change to the wallet goes through _money(): it moves st.wallet and the day's bucket together, so each
  // night the ledger closes with start + earned − spent − rent + other === wallet (a mismatch is logged, never fixed
  // up). Buckets: earned (wages), spent (meals, shops, fares, purchases), rent, other (signed: catch-up estimates).
  _money(delta, kind, what = '', c = this._clock(), { log = null } = {}) {
    const st = this.st, d = Math.round(num(delta));
    if (!d) return 0;
    const m = st.money;
    st.wallet = Math.round(num(st.wallet) + d);
    if (kind === 'earned') m.earned = num(m.earned) + d;
    else if (kind === 'spent' || kind === 'purchase') m.spent = num(m.spent) - d;
    else if (kind === 'rent') m.rent = num(m.rent) - d;
    else m.other = num(m.other) + d;
    if (log) this._log(c, log);
    try { this.opts.onMoney?.({ type: 'money', delta: d, kind, what: text(what, 80), wallet: st.wallet, day: m.day }); } catch { /* ignore */ }
    return d;
  }

  /** The economy's own moves (payroll, bills, groceries, medical): mirrored into this wallet and the day's bucket.
   *  Never echoed back (the economy sets its echo flag while it calls this). */
  mirrorMoney(delta, bucket, what) {
    if (!this.st) return 0;
    const c = this._clock();
    const kind = bucket === 'earned' ? 'earned' : bucket === 'rent' ? 'rent' : bucket === 'spent' ? 'spent' : 'other';
    return this._money(delta, kind, what, c);
  }

  /** Close the day's books: one ledger row and one log line, with the reconciliation check. */
  _closeDay(c, extra = '') {
    const st = this.st, m = st.money;
    if (!m || !Number.isFinite(+m.day)) return;
    const start = Math.round(num(m.start)), earned = Math.round(num(m.earned)), spent = Math.round(num(m.spent)), rent = Math.round(num(m.rent)), other = Math.round(num(m.other));
    const expect = start + earned - spent - rent + other, end = Math.round(st.wallet);
    st.ledger = [...(st.ledger || []), [m.day, start, earned, spent, rent, other, end]].slice(-LEDGER_DAYS);
    const sign = (x) => (x < 0 ? `−${yen(-x)}` : `+${yen(x)}`);
    this._log(c, `[ledger] Day ${m.day}: start ${yen(start)} · earned +${yen(earned)} · spent −${yen(spent)} · rent −${yen(rent)}${other ? ` · other ${sign(other)}` : ''} → ${yen(end)}${extra}${expect === end ? ' ✓' : ''}`);
    if (expect !== end) this._log(c, `[ledger] Day ${m.day}: DISCREPANCY ${sign(end - expect)} — the books say ${yen(expect)}, the wallet holds ${yen(end)} (left as it is)`);
  }

  _newDay(day) { const st = this.st; st.money = { day, start: Math.round(st.wallet), earned: 0, spent: 0, rent: 0, other: 0 }; }

  _settleMoney(c) {
    const st = this.st;
    if (c.day > st.lastRentDay) {
      // nightly rent until the economy's monthly lease takes over (economy.mindRentNights: none from the cutover day on)
      const due = this.life?.mindRentNights ? Math.max(0, this.life.mindRentNights(st.lastRentDay, c.day)) : c.day - st.lastRentDay;
      const nights = Math.min(60, due), from = st.lastRentDay;
      const who = this.name || 'The resident';
      if (nights > 0) this._money(-RENT * nights, 'rent', 'rent', c, { log: `· ${who} pays rent ${yen(RENT * nights)} (${nights === 1 ? `night of Day ${from}` : `${nights} nights, Days ${from}–${c.day - 1}`})` });
      st.lastRentDay = c.day;
      this._closeDay(c);
      if (st.wallet < 0 && nights > 0) this.mem.add({ t: c.gameTime, k: 'obs', text: `Rent went out and I'm in the red (${yen(st.wallet)}). I need to be careful.`, imp: 7 });
      this._newDay(c.day);
    }
    if (st.money?.day !== c.day) { if (st.money?.day < c.day) this._closeDay(c); this._newDay(c.day); }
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
  _cap() { return Math.min(HARD_DAILY_CALLS - 1, Math.max(2, Math.round(this.opts.dailyCalls * Math.min(this._failScale, 1) * this._quotaScale))); }

  /** The life's budget.request (npcLife, memory chapters, …): only from real slack in today's allowance; low priority
   *  waits for more slack (the plan, the reflection and the day's conversations always come first). */
  lifeGrant(kind, priority = 0.5) {
    if (this._now() < this._backoffUntil || !this.ready) return false;
    const c = this._clock(), b = this._budgetDay(c), cap = this._cap(), used = b.calls + this._queued;
    const reflectReserve = this.st.lastReflectDay === this._eveningDay(c) ? 0 : 1;
    const planReserve = this.st.plan?.day === c.day && this.st.plan.src === 'llm' ? 0 : c.hour >= 4 && c.hour < 14 ? 1 : 0;
    // conversations come before life jobs (chapters, npc diaries) all day: someone may still walk up to him and ask something
    const chatReserve = c.hour < 22 ? Math.max(4, Math.max(0, 2 - b.chats) * 2) : 0;
    const slack = cap - used - reflectReserve - planReserve - chatReserve;
    return slack >= 1 + (1 - Math.max(0, Math.min(1, +priority || 0))) * 2;
  }

  /** One LLM call for a life module (through the one queue and today's allowance); resolves to parsed JSON or null. */
  askLife(kind, tier, messages, { maxTokens = 700, temperature = 0.7 } = {}) {
    return this._ask(`life:${kind}`, tier || 'small', messages, { maxTokens: maxTokens || 700, temperature: temperature ?? 0.7 });
  }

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
    return b.calls < Math.min(HARD_DAILY_CALLS, cap + (purpose === 'reflect' ? 1 : 0));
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
    // in hospital / waiting for the ambulance: nothing to plan (no call spent on a day he can't shape)
    try { if (this.life?.constraints?.()?.confinedTo) return false; } catch { /* */ }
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
    const mems = this._memsFor(c, `${st.plan?.focus || ''} ${(st.goals || []).map((g) => g.text).join(' ')}`, [], 7, 3, 'plan');
    const opts = this._options();
    const ctx = { st, self, clock: c, per, rels: st.rels, workday, todayMoney: st.money, catalog: P.catalogCard(this._knownRealPlaces(), this._townShops()), buildings: P.buildingsCard(this._buildingCard(opts, 6)), mems, wakeNote, life: this._lifeCtx('plan', c, opts) };
    const prev = st.plan?.day === c.day ? st.plan : null;
    this._ask('plan', 'big', P.planMessages(ctx), { maxTokens: 1600, temperature: 0.9 }).then((j) => {
      this._planning = false;
      const c2 = this._clock();
      let plan = null;
      try { plan = this._validPlan(j, c2); } catch (e) { this._warn('validPlan', e); plan = null; }
      if (plan) {
        // the mood word is how he really feels (psyche), not what the model guessed
        if (this.life) { const m = this.life.mood?.(); if (m?.word) plan.mood = String(m.word).split(/[\s,;/]+/)[0]; }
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

  /** What the life adds to a prompt: who he is now (memory v2), how he is (the modules' cards), what not to repeat,
   *  the real date and his real age, the rent as it now is. null without a life. */
  _lifeCtx(purpose, c, opts = []) {
    if (!this.life) return null;
    const L = this.life, safe = (f, d) => { try { const v = f(); return v ?? d; } catch { return d; } };
    const cut = safe(() => L.rentCutover?.(), null);
    const rentText = cut && c.day < cut.day ? `Rent ${yen(RENT)} a night until ${cut.ym}-01, then ${yen(42000)} a month` : cut ? `Rent ${yen(42000)} a month (debited on the 27th)` : null;
    const per = safe(() => L.perception?.(), { facts: [], cues: [] });
    return {
      purpose, self: String(safe(() => L.selfContext(purpose), '')).slice(0, { plan: 1200, reflect: 1400, catchup: 900 }[purpose] || 700), cards: safe(() => L.cards(purpose), ''), hints: safe(() => L.noveltyHints(opts, purpose), []),
      age: safe(() => L.age(c.gameTime), null), rentText, facts: per.facts || [], cues: per.cues || [], mood: safe(() => L.mood()?.word, null),
      ids: purpose === 'plan' ? safe(() => L.planCatalog(), []) : [],
    };
  }

  /** The names of the eateries, cafés and shops that really stand in this town (town.json + the life's extra places),
   *  lower-cased 'kind:name' → canonical id, with a by-name index across kinds. null when the body can't say. */
  _realIndex() {
    let tp = null; try { tp = this.body.townPlaces?.(); } catch { tp = null; }
    if (!Array.isArray(tp) || !tp.length) return null;
    const key = tp.length;
    if (this._realIdx?.key === key) return this._realIdx;
    const byId = new Map(), byName = new Map();
    for (const id of tp) { const [k, ...r] = String(id).split(':'); const nm = r.join(':'); byId.set(`${k}:${nm}`.toLowerCase(), id); if (!byName.has(nm.toLowerCase())) byName.set(nm.toLowerCase(), id); }
    let extra = []; try { extra = this.body.life?.placesExtra?.() || []; } catch { extra = []; }
    const extraNames = new Set(extra.map((p) => String(p.name || '').toLowerCase()).filter(Boolean));
    this._realIdx = { key, byId, byName, extraNames };
    return this._realIdx;
  }
  /** A named eatery / café / shop in a plan: only one that stands in this town keeps its name (a remembered place
   *  like "Pan-ya Mugi" or "Sakana-ya Umi" doesn't). A real place under the wrong kind gets its real id; a real
   *  extra place (Machi Mart, Marukō) stays (the life's options serve it); anything else becomes the generic kind, so
   *  _resolve() picks a real place of that kind. Deterministic; other specs pass through. */
  _realSpec(spec) {
    if (!spec || !String(spec).includes(':')) return spec;
    const [kind, ...rest] = String(spec).split(':'), name = rest.join(':').trim(), lc = name.toLowerCase();
    if (!['eat', 'cafe', 'shop', 'yatai'].includes(kind)) return spec;
    if (this.life?.isLifeId?.(spec)) return spec;
    const R = this._realIndex();
    if (!R) return spec;
    if (!name || name.toLowerCase() === kind) return kind;
    const exact = R.byId.get(`${kind}:${lc}`); if (exact) return exact;
    if (R.extraNames.has(lc)) return spec;
    const other = R.byName.get(lc); if (other) return other;
    return kind;
  }
  /** His remembered places that really stand in this town (the plan catalogue never offers the others). */
  _knownRealPlaces() {
    const out = {};
    for (const [id, p] of Object.entries(this.st.places || {})) if (this._realSpec(id) === id) out[id] = p;
    return out;
  }

  /** Shōtengai places they know by name but haven't seen in an option list yet (resolve() falls back to the same kind). */
  _townShops() {
    const known = new Set(Object.keys(this.st.places));
    const real = this.body.townPlaces?.(); // the shops that actually stand in this town (some SHOPS slots hold project buildings)
    if (Array.isArray(real) && real.length) return real.filter((id) => !known.has(id)).slice(0, 16);
    return (SHOPS || []).map((s) => `${{ food: 'eat', cafe: 'cafe', shop: 'shop' }[s.kind] || 'shop'}:${s.name}`).filter((id) => !known.has(id)).slice(0, 16);
  }

  _normSpec(raw) {
    if (raw && typeof raw === 'object') raw = raw.id ?? raw.do ?? raw.choice ?? null;
    let s = String(raw ?? '').trim().replace(/^["“'`]+|["”'`]+$/g, '').split(/\s+[—–]\s+|\s+-\s+/)[0].trim();
    if (!s) return null;
    s = s.replace(/\s*:\s*/, ':');
    let [k0, ...rest] = s.split(':');
    const ALIAS = { eating: 'eat', restaurant: 'eat', lunch: 'eat', dinner: 'eat', breakfast: 'eat', coffee: 'cafe', café: 'cafe', kissa: 'cafe', shopping: 'shop', errand: 'shop', errands: 'shop', browse: 'shop', rest: 'home', relax: 'home', bed: 'sleep', nap: 'home', walk: 'park', stroll: 'park', stall: 'yatai', streetfood: 'yatai', look: 'visit', explore: 'visit', lookaround: 'visit', shift: 'work', job: 'work' };
    // a life option id, exactly ('cook:teishoku', 'call:p:keiko moriyama', 'meet:c12'): as it is
    if (this.life && this.life.isLifeId?.(s)) return s;
    const isKind = (x) => KINDS.has(x) || (!!this.life && LIFE_KINDS.has(x));
    let k = k0.toLowerCase().replace(/[^a-zé]/g, '');
    if (this.life && LIFE_KINDS.has(k0)) k = k0; // camelCase life kinds (callInSick)
    if (!rest.length && !isKind(ALIAS[k] || k)) {
      // "Eat at Ramen Hoshi" / "look around Dhvani" / a bare known place name
      const m = s.match(/^(\S+)(?:\s+(?:around|at|in|by))?\s+(.+)$/i);
      const k1 = m && m[1].toLowerCase().replace(/[^a-zé]/g, '');
      if (m && isKind(ALIAS[k1] || k1)) { k = k1; rest = [m[2]]; }
      else {
        const lc = s.toLowerCase();
        const place = Object.values(this.st.places).find((p) => p.id.split(':').slice(1).join(':').toLowerCase() === lc);
        if (place) return place.id;
        if (this._bldg.get(s)?.known) return `visit:${s}`;
        return null;
      }
    }
    const alias = ALIAS[k] || k;
    if (!isKind(alias)) return null;
    const name = rest.join(':').trim().replace(/^["“]|["”]$/g, '');
    if (!name) return alias;
    if (alias === 'visit') {
      // only a building that really exists keeps its name; anything else is a generic visit (picked by intent later)
      // (the catalogue also holds names looked up and not found — known: false — which are not buildings)
      if (this._bldg.get(name)?.known) return `visit:${name}`;
      const lc = name.toLowerCase();
      const hit = [...this._bldg.values()].find((b) => b.known && b.name.toLowerCase() === lc)?.name || (this._noteBuilding(name)?.known ? name : null);
      return hit ? `visit:${hit}` : 'visit';
    }
    // canonicalise the place name against what they know
    const known = Object.values(this.st.places).find((p) => p.kind === alias && p.id.toLowerCase() === `${alias}:${name}`.toLowerCase());
    return known ? known.id : `${alias}:${name}`;
  }

  _validPlan(j, c) {
    j = obj(j, ['blocks', 'plan', 'schedule']);
    const raw = listOf(j.blocks ?? j.plan ?? j.schedule, 20);
    if (!raw.length) return null;
    const h = c.hour, bed = this._bed(), self = this._self(), [s0, s1] = self.job.shift;
    let blocks = [];
    for (const b of raw.slice(0, 16)) {
      if (!b || typeof b !== 'object') continue;
      let from = parseHour(b.from ?? b.start ?? b.time), to = parseHour(b.to ?? b.end ?? b.until);
      let spec = this._normSpec(b.do ?? b.id ?? b.activity ?? b.action);
      if (!spec || !Number.isFinite(from) || from < 0 || from > 30) continue;
      { const real = this._realSpec(spec); if (real !== spec) { this.stats.phantomPlaces = (this.stats.phantomPlaces || 0) + 1; spec = real; } }
      if (!Number.isFinite(to) || to < 0 || to > 30) to = from + durationHours(b.hours ?? b.duration, { def: 1, min: 0.25, max: 10 });
      if (from < 4 && h > 6) from += 24;
      if (to <= from) to += 24;
      if (to - from > 12) continue;
      let intent = text(b.intent ?? b.why ?? b.note, 80);
      if (spec === 'visit') { // pick the real building the intent is about (if any is)
        const pick = this._pickBuilding(intent, this._options());
        if (pick) spec = `visit:${pick.name}`;
      }
      if (spec.startsWith('visit:')) intent = this._visitIntent(spec.slice(6), intent);
      blocks.push({ from, to, do: spec, intent, say: speech(b.say, 60) });
    }
    if (!blocks.length) return null; // nothing usable came: the habit plan stays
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
    return { day: c.day, src: 'llm', blocks, focus: text(j.focus, 120), mood: text(j.mood, 20).split(/[\s,;/]+/)[0] || '', thought: text(j.thought, 240) };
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
  _resolve(spec, opts, intent = '') {
    if (!spec) return null;
    // life: no work today (a holiday, a sick call, the doctor's orders): the plan's 'work' has nowhere to go
    if (this.life && String(spec).split(':')[0] === 'work') { const c = this._clock(); if (!this._workday(c.dow)) return null; }
    const w = this.st.wallet, afford = (o) => !o.cost || o.cost <= w;
    let o = opts.find((x) => x.id === spec);
    if (o) return afford(o) ? o : null;
    const [kind, name] = spec.split(':');
    const same = opts.filter((x) => kindOf(x) === kind && afford(x));
    if (!same.length) return null;
    if (name) {
      const lc = name.toLowerCase();
      o = kind === 'visit' ? same.find((x) => x.id.toLowerCase() === `visit:${lc}`) : same.find((x) => x.id.toLowerCase().includes(lc) || String(x.label || '').toLowerCase().includes(lc));
      if (o) return o;
      // a building elsewhere in town (each one stands somewhere: the body walks there)
      if (kind === 'visit') { const b = this._building(name); if (b?.known) return { id: `visit:${b.name}`, kind: 'visit', cost: 0, label: `Look around "${b.name}"`, minutes: 20 }; }
      // a known place a little further away (still open: other places of its kind are) — one that really stands in
      // this town (a name remembered from elsewhere would leave the body with nowhere to go)
      const known = this.st.places[`${kind}:${name}`];
      let real = true; try { const tp = this.body.townPlaces?.(); if (Array.isArray(tp) && tp.length) real = tp.includes(known?.id); } catch { real = true; }
      if (known && real && (!known.cost || known.cost <= w)) return { id: known.id, kind, cost: known.cost, label: known.label, minutes: 20 };
    }
    if (kind === 'visit') {
      // the building the intent is about, when one of them matches it; otherwise one not seen lately
      const pick = intent ? this._pickBuilding(intent, opts, false) : null;
      if (pick) return same.find((x) => x.id === `visit:${pick.name}`) || { id: `visit:${pick.name}`, kind: 'visit', cost: 0, label: `Look around "${pick.name}"`, minutes: 20 };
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

  /** The building whose real description/topics best match a free-text intent (options first, then the catalogue). */
  _pickBuilding(intent, opts, wide = true) {
    if (!intent) return null;
    const inOpts = (opts || []).filter((o) => kindOf(o) === 'visit').map((o) => this._building(String(o.id).slice(6))).filter(Boolean);
    const pool = wide ? [...new Set([...inOpts, ...this._bldg.values()])] : inOpts;
    const recent = new Set((this.st.visited || []).slice(-4));
    let best = null, bestS = 0;
    for (const b of pool) {
      if (!b.known) continue;
      const sc = this._bldgScore(b, intent) + (inOpts.includes(b) ? 0.3 : 0) - (recent.has(b.name) ? 0.2 : 0);
      if (this._bldgScore(b, intent) > 0 && sc > bestS) { bestS = sc; best = b; }
    }
    return best;
  }

  _action(o, hours, intent, extra = {}) {
    if (!o) return null;
    const k = kindOf(o);
    if (k === 'visit') intent = this._visitIntent(String(o.id).slice(6), intent);
    if (extra.block && k !== 'sleep' && k !== 'work') hours = Math.max(0.25, num(hours, 1) - num(o.minutes) / 60); // be done by the block's end, travel included
    if (o.life && o.dur) hours = o.dur; // a life activity takes the time it takes (the module says how long)
    const a = { id: o.id, kind: k, hours: +clamp(num(hours, 1), o.life ? 1 / 60 : 0.25, k === 'sleep' ? 12 : k === 'work' ? 10 : 4).toFixed(2), intent: text(intent, 80), minutes: num(o.minutes), cost: num(o.cost), ...extra };
    if (o.life) { a.life = true; a.label = text(o.label, 90); }
    return a;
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
    const [s0, s1] = this._shift(c), wd = this._workday(c.dow);
    if (this.life) { const b = this._bodyFirst(c, opts, s1, n); if (b) return b; }
    if (this._isSleepTime(h, c.dow)) return { action: this._sleepAction(opts, c) };
    // life: a duty he can see (a bill slip): System 1 picks it up on the way past a konbini, or goes out for it when it
    // presses (psyche weighs urgency × conscientiousness; seeded, so late payment stays possible but rare)
    if (this.life && !(wd && h >= s0 - 0.6 && h < s1 - 0.1)) {
      const bills = opts.filter((x) => DUTY_KINDS.has(kindOf(x)));
      if (bills.length) { let d = null; try { d = this.life.dutyNow?.(bills); } catch { d = null; } if (d?.option) return { action: this._action(d.option, d.option.dur || 0.15, d.why) }; }
    }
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
      if (!lunchDone && !meal && h >= Math.min(12, s1 - 2) && h < 13.6 && (n.hunger > 0.3 || h >= 12.5)) {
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
        const again = ['visit', 'park', 'river', 'shrine', 'garden', 'square', 'beach', 'bench'].includes(block.do.split(':')[0]) && !(rain && OUTDOOR.has(block.do.split(':')[0])) ? this._resolve(block.do, opts, block.intent) : null;
        action = again ? this._action(again, left, block.intent) : this._habit(c, opts, per, left);
        if (!again || this.rnd() < 0.4) reason = `I finished ${block.intent || block.do} earlier than I'd planned; next up at ${hhmm(block.to)}: ${next ? `${next.do} (${next.intent || ''})` : 'bed'}.`;
      } else if (block.started && left <= 0.6 && next) {
        const o = this._resolve(next.do, opts, next.intent);
        if (o) action = this._action(o, next.to - h, next.intent, { block: next });
      } else if (block.do === 'sleep') {
        action = this._sleepAction(opts, c);
      } else {
        const o = this._resolve(block.do, opts, block.intent);
        const kind = block.do.split(':')[0];
        if (!o && kind === 'work' && this.life) {
          action = this._habit(c, opts, per, left); // not working today: free time, no deliberation needed
        } else if (!o) {
          action = this._habit(c, opts, per, left);
          reason = `My plan said ${block.do} (${block.intent || ''}) now, but that isn't possible right now${PAID_KINDS.has(kind) && st.wallet < 1500 ? ' — I can\'t really afford it' : ''}.`;
        } else {
          action = this._action(o, left, block.intent, { block });
          if (rain && OUTDOOR.has(kindOf(o))) { reason = `It's raining, and I'd planned: ${block.do} (${block.intent || ''}).`; action = this._habit(c, opts, per, left); }
          else if (n.hunger > 0.82 && !FOOD.has(kindOf(o))) { reason = `I'm starving, and the plan says ${block.do}.`; action = this._habit(c, opts, per, left); }
          else if (n.energy < 0.12 && !['home', 'sleep', 'bench'].includes(kindOf(o))) { reason = `I'm completely worn out, and the plan says ${block.do}.`; action = this._habit(c, opts, per, left); }
          else if (o.cost && st.wallet - o.cost < 3000 && kindOf(o) !== 'yatai') { reason = `Money is very tight (${yen(st.wallet)}); the plan says ${block.do} (${yen(o.cost)}).`; }
          else if (this.life?.beliefVeto) {
            // what he believes argues against the block right now (a long walk on a bad ankle, the river in the rain)
            let v = null; try { v = this.life.beliefVeto(o); } catch { v = null; }
            if (v) { reason = `The plan says ${block.do}, but ${v.theme === 'wet' ? 'it is wet out' : 'my body is telling me something'} — "${text(v.text, 90)}"`; action = this._habit(c, opts, per, left); }
          }
        }
      }
    }
    if (!action && !block && next && next.from - h < 0.75) {
      // a few minutes before the next thing: start on it (travel takes time anyway)
      const o = this._resolve(next.do, opts, next.intent);
      if (o && !(rain && OUTDOOR.has(kindOf(o)))) { next.started = true; action = this._action(o, next.to - h, next.intent, { block: next }); }
    }
    if (!action) {
      const gap = (next?.from ?? this._bed()) - h;
      action = this._habit(c, opts, per, Math.max(0.4, gap));
      if (gap > 1.2 && !block) reason = `I've got free time until ${hhmm(next?.from ?? this._bed())}${next ? ` (then ${next.do})` : ''}.`;
    }
    return { action, reason };
  }

  /** Life: what his body won't let him skip (constraints from the body module), before the plan. */
  _bodyFirst(c, opts, s1, n = {}) {
    let lc = {}; try { lc = this.life.constraints?.() || {}; } catch { lc = {}; }
    const o = (id) => opts.find((x) => x.id === id);
    if (lc.confinedTo) return { action: this._action({ id: 'stay', kind: 'stay' }, 1, lc.confinedTo.kind === 'hospital' ? 'in hospital' : 'waiting for the ambulance') };
    // the phone is ringing: he picks up (System 1)
    const ring = opts.find((x) => kindOf(x) === 'answer');
    if (ring && !lc.onPhone) return { action: this._action(ring, ring.dur || 0.15, 'the phone') };
    // a promise is due now (social: meet options exist only inside the agreed window): he goes, unless his body says no
    const meet = opts.find((x) => kindOf(x) === 'meet');
    if (meet && !lc.mustRest && !(this._today(c)?.workday && c.hour >= this._shift(c)[0] - 0.5 && c.hour < this._shift(c)[1] - 0.25)) return { action: this._action(meet, meet.dur || 1, 'as we agreed') };
    if (o('ambulance') && (lc.mustRest || lc.conscious === false)) return { action: this._action(o('ambulance'), 0.7, 'I need a doctor, now') };
    const sched = this._today(c);
    if (lc.cantWork && sched?.workday && c.hour >= 5 && c.hour < s1 - 1 && o('callInSick')) return { action: this._action(o('callInSick'), 0.1, `I can't work like this (${(lc.cantWorkWhy || []).join(', ') || 'unwell'})`) };
    const med = opts.find((x) => kindOf(x) === 'medicine');
    if (med && !(c.gameTime - (this._medT ?? -99) < 4) && (lc.mustRest || lc.cantWork || per0(this))) { this._medT = c.gameTime; return { action: this._action(med, 0.1, 'something for it from the cupboard') }; }
    // rehab exercises once a day at home (the body offers them only then)
    const rehab = o('rehab'); if (rehab && c.hour >= 9 && c.hour < 21) return { action: this._action(rehab, rehab.dur || 0.5, 'the exercises the doctor gave me') };
    // a follow-up appointment at the clinic is due (body: clinic:followUp within ±2 days, clinic open)
    const fu = o('clinic:followUp'); if (fu && !lc.mustRest) return { action: this._action(fu, fu.dur || 0.75, 'my appointment') };
    if (lc.mustRest && !this._isSleepTime(c.hour, c.dow)) { const r = o('rest') || o('home'); if (r) return { action: this._action(r, 2, 'lie down, I feel awful') }; }
    // Mr. Sato's extra-shift question (the economy offers the answer only at work): yes or no, System 1 (psyche weighs
    // the wage and being needed against how he feels and what he believes about pushing through)
    const shifts = opts.filter((x) => kindOf(x) === 'shift');
    if (shifts.length && this.life.answerShift) { let pick = null; try { pick = this.life.answerShift(shifts); } catch { pick = null; } if (pick) return { action: this._action(pick, pick.dur || 0.05, 'Mr. Sato asked about the extra shift') }; }
    // what he has come to believe about pain: it hurts and he holds "pushing through is damage" → he stops earlier
    // (psyche draws it, seeded; before a shift that is a sick call, during one only a sick call sends him home)
    if (!lc.mustRest && this.life.beliefRest && !this._isSleepTime(c.hour, c.dow) && num(n.hunger) < 0.6) {
      const [b0, b1] = this._shift(c), wd = !!sched?.workday;
      const phase = wd && c.hour >= b0 - 0.6 && c.hour < b1 - 0.1 ? 'working' : wd && c.hour < b0 - 0.6 ? 'beforeShift' : 'free';
      let r = null; try { r = this.life.beliefRest(opts, phase); } catch { r = null; }
      if (r?.option) return { action: this._action(r.option, kindOf(r.option) === 'callInSick' ? 0.1 : r.option.dur || 1.5, r.why) };
    }
    return null;
    function per0(m) { try { return (m.life.perception?.().facts || []).some((f) => /fever|ache|hurts|pain|sick|cough/i.test(f)); } catch { return false; } }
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
    const [s0] = this._shift(c);
    if (this._workday(c.dow) && h < s0 - 0.6) return tryK('home', s0 - 0.6 - h, 'get ready for work') || this._action({ id: 'stay', kind: 'stay' }, 0.3, 'wait');
    // life: hungry at home with something in the kitchen → cook it (cheaper; in the rain or the evening, nearly always)
    if (this.life && n.hunger > 0.55 && h >= 6 && h < 22) {
      const cooks = opts.filter((o) => kindOf(o) === 'cook' || o.id === 'eat:leftover');
      if (cooks.length && (tight || rain || h >= 17.5 || h < 10.5 || this.rnd() < 0.55)) { const o = cooks.find((x) => x.id === 'eat:leftover') || cooks[Math.floor(this.rnd() * cooks.length)]; return this._action(o, o.dur || 0.5, 'something from my own kitchen'); }
    }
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
    // visit options carry the building's real one-line description, so the choice and the place agree
    const list = opts.slice(0, 24).map((o) => {
      if (kindOf(o) !== 'visit') return o;
      const b = this._building(String(o.id).slice(6));
      return b?.desc ? { ...o, label: `${o.label}: ${text(b.desc, 90)}` } : o;
    });
    const terms = `${reason} ${per.where} ${per.nearby.map((p) => p.name).join(' ')} ${fallback?.id || ''}`;
    const ctx = { st, self, clock: c, per, rels: st.rels, workday: this._workday(c.dow), todayMoney: st.money, plan: st.plan, opts: list, reason,
      mems: this._memsFor(c, terms, per.nearby.map((p) => p.id), 5, 4, 'decide'), life: this._lifeCtx('decide', c, list) };
    this._lastDecideOpts = list;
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
    j = obj(j, ['choice', 'id', 'option', 'action']);
    if (!Object.keys(j).length) { this.stats.fallbacks++; return fallback; }
    const id = j.choice ?? j.id ?? j.option ?? j.action;
    let o = closestOption(id, opts);
    if (!o && id != null && typeof id !== 'object') { const spec = this._normSpec(id); if (spec) o = this._resolve(spec, opts, text(j.thought, 120)); }
    if (!o) { this.stats.invalid++; this._log(c, `(invalid choice "${text(id, 40)}" → habit)`); return fallback; }
    if (o.cost && o.cost > this.st.wallet) { this.stats.invalid++; return fallback; }
    const thought = text(j.thought, 240);
    if (thought) this.mem.add({ t: c.gameTime, k: 'thought', text: thought, imp: 3 });
    const hours = durationHours(j.hours ?? j.duration, { now: c.hour, def: num(fallback?.hours, 1), min: 0.25, max: 4 });
    const a = kindOf(o) === 'sleep' ? (this._isSleepTime(c.hour + 0.75, c.dow) ? this._sleepAction(opts, c) : this._nap(opts, hours)) : this._action(o, hours, thought ? text(thought, 70) : 'my choice');
    if (!a) { this.stats.invalid++; return fallback; }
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
    if (!same) this._log(c, `${this.name} ${this._verb(a)}${a.thought ? ` — “${a.thought}”` : a.intent ? ` (${a.intent})` : ''}${line ? ` · says “${line}”` : ''}${a.llm ? '' : a.s1 ? ` [system 1: ${a.s1}]` : ' [plan]'}`);
    if (!same && a.llm && this.life) this._expect(a, c, opts);
    if (k === 'sleep' && this._reflectDue(c)) this._reflect(c);
    const out = { id: a.id, hours: a.hours, note: a.intent || '' };
    if (a.wakeAt != null) out.wakeAt = a.wakeAt;
    return out;
  }

  /** A deliberate (LLM) choice leaves a decision record and an expectation (psyche: surprise → reflection). */
  _expect(a, c, opts) {
    try {
      const o = opts.find((x) => x.id === a.id) || { id: a.id, label: a.id };
      const decisionId = `d${c.day}-${Math.round(c.gameTime * 60)}`;
      this.life.noteDecision?.({ decisionId, chosen: { id: o.id, label: o.label || o.id }, options: (this._lastDecideOpts || opts).slice(0, 8).map((x) => ({ id: x.id, label: x.label || x.id })), reason: a.reason || '' });
      const place = o.place || (String(a.id).includes(':') && !o.life ? String(a.id).split(':').slice(1).join(':') : null);
      if (num(a.minutes) > 0 && place) this.life.expect?.({ about: o.label || a.id, prediction: { type: 'arrived', place }, confidence: 0.8, due: c.gameTime + num(a.minutes) / 60 + 0.6, decisionId, stake: 0.3, valence: 0.3, text: `I'll be at ${place} soon` });
    } catch (e) { this._warn('expect', e); }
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
    if (ev.reason && this.life) { const s1 = this._system1(ev, future, opts, true); if (s1.think && this._canCall('decide')) this._requestDecision(ev.reason, ev.action, c, s1.opts); return; }
    if (ev.reason && this._canCall('decide')) this._requestDecision(ev.reason, ev.action, c, opts);
  }

  /**
   * System 1 (life): the legal, sensible options right now go to psyche. A strong habit → that; no reason to deliberate
   * (no close call, nothing new and tempting, no unusual mood, no promise involved) → psyche's choice; otherwise
   * think: the model chooses among psyche's top 8 (plus the plan's own fallback). peek = prefetch (no commitment).
   */
  _system1(ev, c, opts, peek = false) {
    const h = c.hour, bed = this._bed();
    const [s0, s1] = this._shift(c), wd = this._workday(c.dow);
    const fb = ev.action ? opts.find((o) => o.id === ev.action.id) : null;
    const cands = opts.filter((o) => {
      const k = kindOf(o);
      if (o.id === 'stay' || k === 'callInSick' || k === 'ambulance' || k === 'answer' || k === 'shift' || k === 'pension') return false;
      if (k === 'sleep') return h >= bed - 1;
      if (k === 'work') return wd && h >= s0 - 1 && h < s1;
      if (o.cost && o.cost > this.st.wallet) return false;
      if (c.weather === 'rain' && OUTDOOR.has(k)) return false;
      return true;
    });
    if (fb && !cands.includes(fb)) cands.push(fb);
    if (cands.length < 2) return { action: null, think: false, opts };
    let r = null; try { r = this.life.system1(cands); } catch (e) { this._warn('system1', e); r = null; }
    if (!r) return { action: null, think: true, opts };
    if (r.think) {
      const top = [...(r.ranked || [])]; if (fb && !top.includes(fb)) top.push(fb);
      return { action: null, think: true, opts: top.length >= 2 ? top : opts };
    }
    if (peek || !r.option) return { action: null, think: false, opts };
    const o = r.option, k = kindOf(o);
    const left = ev.action?.block ? ev.action.block.to - h : ev.action?.hours ?? 1;
    const hours = o.dur ? o.dur : k === 'sleep' ? this._hoursUntilWake(c) : Math.max(0.4, Math.min(left, 2));
    const a = k === 'sleep' ? this._sleepAction(opts, c) : this._action(o, hours, r.habit ? 'as I usually do' : ev.action?.id === o.id ? ev.action.intent : 'feels right', { block: ev.action?.block?.do && this._resolve(ev.action.block.do, [o]) ? ev.action.block : null });
    if (a) { a.s1 = r.habit ? 'habit' : 'instinct'; a.reason = ev.reason; }
    return { action: a, think: false, opts };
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
    // life: serious (the body offers 119 only then) → he calls, whatever he is doing; too ill to go on at work →
    // he tells Mr. Sato and goes home (the sick call is the employer's record of the missed hours)
    if (this.life && !this._pending) {
      try {
        const lc = this.life.constraints?.() || {};
        if (!lc.confinedTo && this.cur?.kind !== 'ambulance') {
          const os = this._options(), amb = os.find((o) => o.id === 'ambulance'), sick = os.find((o) => o.id === 'callInSick');
          const pick = amb && (lc.mustRest || lc.conscious === false) ? amb : lc.mustRest && this.cur?.kind === 'work' && sick ? sick : null;
          if (pick && (this._urgentTried || '') !== `${pick.id}|${c.day}|${Math.floor(c.hour)}`) {
            this._urgentTried = `${pick.id}|${c.day}|${Math.floor(c.hour)}`;
            if (this._chat) { try { this.body.endChat('left'); } catch { /* */ } }
            const a = this._action(pick, pick.dur || 0.2, pick.id === 'ambulance' ? 'I need a doctor, now' : 'I have to go home, I feel terrible');
            if (a && this.body.act({ id: a.id, hours: a.hours, note: a.intent })) this._commit(a, c, os);
          }
        }
      } catch (e) { this._warn('urgent', e); }
    }
    // life: a meeting he agreed to is due now (social offers meet:<id> only inside its window): he leaves what he is
    // doing for it, unless he is at work, asleep, in care or mid-conversation
    if (this.life && !this._pending && this.cur?.kind !== 'meet' && !this._isSleepTime(c.hour, c.dow)) {
      try {
        const meet = this._options().find((o) => kindOf(o) === 'meet');
        // mid-conversation when it is time to set out: he excuses himself (the meet option appears only then)
        if (meet && this._chat && this._excused !== meet.id && !(this._today(c)?.workday && c.hour >= this._shift(c)[0] - 0.5 && c.hour < this._shift(c)[1] - 0.25)) {
          const who = this._chat.npc?.name || this._chat.name || null;
          this._excused = meet.id;
          try { this.body.endChat('left'); } catch { /* ignore */ }
          if (this._chat) this._chat.ended = true;
          this._log(c, `${this.name} excuses himself${who ? ` from ${who}` : ''} — he has to go (${meet.label || meet.id})`);
        }
        const lc = this.life.constraints?.() || {}, sh = this._shift(c), atWork = this._today(c)?.workday && c.hour >= sh[0] - 0.5 && c.hour < sh[1] - 0.25;
        // once per promise, but again if something took him off it (a talk on the way, a System 1 detour): a quarter hour later
        const tried = this._meetTried && this._meetTried.id === meet?.id && c.gameTime - this._meetTried.t < 0.25;
        if (meet && !this._chat && !lc.confinedTo && !lc.mustRest && !atWork && !tried) {
          this._meetTried = { id: meet.id, t: c.gameTime };
          const a = this._action(meet, meet.dur || 1, 'as we agreed');
          if (a && this.body.act({ id: a.id, hours: a.hours, note: a.intent })) this._commit(a, c, this._options());
        }
      } catch (e) { this._warn('meet', e); }
    }
    // life: feelings about people that the social world changed (kept / broken promises, an apology…), by evidence
    if (this.life?.relDeltas) {
      try {
        for (const d of this.life.relDeltas() || []) {
          const r = this.st.rels[d.relKey]; if (!r || !Number.isFinite(+d.delta)) continue;
          r.feeling = +clamp(num(r.feeling) + +d.delta, -5, 5).toFixed(1);
        }
      } catch (e) { this._warn('relDeltas', e); }
    }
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
  /** k relevant + r recent memories (deduped), for a prompt. With a life: memory v2 (dated, cued, archive included). */
  _memsFor(c, terms, who = [], k = 6, r = 4, purpose = 'decide') {
    if (this.life?.retrieve) {
      try {
        const people = who.map((id) => this.st.rels[relKey(id)]?.name).filter(Boolean);
        const recent = this.life.recent(r) || [];
        const rel = this.life.retrieve({ query: String(terms || ''), people, k, purpose, t: c.gameTime, exclude: recent.map((m) => m.id) }) || [];
        const out = [...rel, ...recent].sort((a, b) => a.t - b.t).map((m) => ({ ...m, text: text(m.text, 170) })); // (the local model's context)
        if (out.length) return out;
      } catch (e) { this._warn('memsFor', e); }
    }
    const recent = this.mem.recent(r);
    const rel = this.mem.retrieve({ now: c.gameTime, terms, who, k, exclude: recent });
    return [...rel, ...recent].sort((a, b) => a.t - b.t);
  }

  // ================================================================== conversations
  async _converse(chat) {
    chat.running = true;
    const st = this.st, c = this._clock(), self = this._self();
    const id = chat.id, L = this.life;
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
      const why = chat.npcFirst ? `${npc.name.split(' ')[0]} came over to talk to me.` : coworker ? `We work together at ${self.job.place}.` : rel ? (rel.feeling >= 2 ? 'I like them and haven\'t talked in a while.' : 'I know them a little.')
        : 'I don\'t know them yet, but the moment seems right to say something.';
      const place = String(per.where || 'town');
      const company = coworker ? 'coworker' : rel ? (rel.feeling >= 2 ? 'friend' : 'acquaintance') : 'stranger';
      const ctx = { st, self, clock: c, per, rels: st.rels, workday: this._workday(c.dow), todayMoney: st.money, npc, rel, why,
        mems: this._memsFor(c, `${npc.name} ${npc.occupation} ${place}`, [id], 5, 3, 'chat'), life: this._lifeCtx('chat', c) };
      if (L) ctx.plansSchema = L.plansSchema?.() || null;
      const resident = { name: this.name, job: `${self.job.title.toLowerCase()} from ${self.job.place}`, knownFace: coworker };
      const transcript = [];
      const card = L ? (() => { try { return L.npcCard(id, { intent: chat.intent, topic: chat.topic }); } catch { return ''; } })() : '';
      const nctx = { npc, resident, rel, transcript, clock: this._clock(), place, last: false, card, intent: chat.intent || null, topic: chat.topic || null };
      // my lines: grounded (memory v2: speech) and his 'yo' as a habit that follows mood and company (psyche)
      let turn = 0;
      // what he thinks while talking is logged: the gate checks it too (certain rules only, no adjudication call)
      const thought = (th, n) => {
        let s0 = text(th, n); if (!s0 || !L) return s0;
        try { const g = L.check(s0, { purpose: 'thought', t: this._clock().gameTime, with: npc.name }); if (typeof g?.rewritten === 'string') s0 = g.rewritten.trim() ? text(g.rewritten, n) : ''; } catch { /* keep */ }
        return s0;
      };
      const mine = (s0) => {
        let s1 = s0; if (!s1) return s1;
        if (L) {
          try {
            const g = L.check(s1, { purpose: 'speech', t: this._clock().gameTime, with: npc.name });
            // a line that was nothing but an invented claim ("Omar brought me soup") is not said at all: a canned line instead
            if (typeof g?.rewritten === 'string') { if (g.rewritten.trim()) s1 = speech(g.rewritten) || s1; else if (g.changes) return null; }
          } catch { /* keep */ }
          try { if (/\byo\b/i.test(s1) && !L.sayYo(company, `${id}|${Math.round(c.gameTime * 60)}|${turn}`)) s1 = s1.replace(/[,\s]*\byo\b[.!]?/gi, (m) => (/[.!]$/.test(m) ? m.slice(-1) : '')).replace(/\s+([.!?])/g, '$1').trim() || s1; } catch { /* keep */ }
        }
        turn++;
        return s1;
      };
      const canLlm = this._canCall('chat2') || (!chat.npcFirst);
      let change = L ? 0 : 0.3, learned = null, plans = null;
      if (chat.npcFirst) {
        // 1. they speak first (their reason: social.wantsToTalk's intent and topic)
        const o = canLlm ? await this._ask('chat', 'small', P.npcMessages({ ...nctx, opener: true }), { maxTokens: 400, temperature: 0.9 }) : null;
        if (chat.ended) return;
        const opener = speech(o?.say) || this._cannedNpcOpener(chat, npc);
        await this._sayOther(id, opener); transcript.push({ me: false, text: opener });
        this._log(this._clock(), `${npc.name} → ${this.name}: “${opener}”`);
        // 2. my answer
        const f = canLlm ? await this._ask('chat', 'big', P.followMessages({ ...ctx, transcript, clock: this._clock() }), { maxTokens: 650, temperature: 0.9 }) : null;
        if (chat.ended) return;
        const line = mine(speech(f?.say)) || this._cannedReply(rel, chat);
        if (f) { change = clamp(numLoose(f.feeling_change, 0), -1, 1); learned = text(f.learned, 120); plans = f.plans; }
        await this._sayMe(line); transcript.push({ me: true, text: line });
        { const th = thought(f?.thought, 100); this._log(this._clock(), `${this.name}: “${line}”${th ? ` (thinking: ${th})` : ''}`); }
        // 3. their last word
        if (canLlm && this._canCall('chat2') && !chat.ended) {
          const r2 = await this._ask('chat', 'small', P.npcMessages({ ...nctx, transcript, clock: this._clock(), last: true }), { maxTokens: 400, temperature: 0.9 });
          if (chat.ended) return;
          const reply2 = speech(r2?.say) || this._cannedBye();
          await this._sayOther(id, reply2); transcript.push({ me: false, text: reply2 });
          this._log(this._clock(), `${npc.name}: “${reply2}”`);
        }
      } else {
        // 1. my opener
        const o = await this._ask('chat', 'big', P.openerMessages(ctx), { maxTokens: 600, temperature: 0.9 });
        if (chat.ended) return;
        const opener = mine(speech(o?.say)) || this._cannedOpener(c, rel, npc);
        await this._sayMe(opener); transcript.push({ me: true, text: opener });
        const th0 = thought(o?.thought, 120);
        if (th0) this._log(this._clock(), `${this.name} → ${npc.name}: “${opener}” (thinking: ${th0})`);
        else this._log(this._clock(), `${this.name} → ${npc.name}: “${opener}”`);
        // 2. their reply
        let r1 = await this._ask('chat', 'small', P.npcMessages(nctx), { maxTokens: 400, temperature: 0.9 });
        if (chat.ended) return;
        const reply1 = speech(r1?.say) || this._cannedReply(rel);
        await this._sayOther(id, reply1); transcript.push({ me: false, text: reply1 });
        this._log(this._clock(), `${npc.name}: “${reply1}”`);
        // 3. maybe one more exchange
        if (this._canCall('chat2') && this.rnd() < 0.7 && !chat.ended) {
          const f = await this._ask('chat', 'big', P.followMessages({ ...ctx, transcript }), { maxTokens: 650, temperature: 0.9 });
          if (chat.ended) return;
          const line2 = mine(speech(f?.say));
          if (line2) {
            change = clamp(numLoose(f.feeling_change, L ? 0 : 0.3), -1, 1);
            learned = text(f.learned, 120); plans = f.plans;
            await this._sayMe(line2); transcript.push({ me: true, text: line2 });
            { const th = thought(f.thought, 100); this._log(this._clock(), `${this.name}: “${line2}”${th ? ` (thinking: ${th})` : ''}`); }
            const r2 = await this._ask('chat', 'small', P.npcMessages({ ...nctx, transcript, clock: this._clock(), last: true }), { maxTokens: 400, temperature: 0.9 });
            if (chat.ended) return;
            const reply2 = speech(r2?.say) || this._cannedBye();
            await this._sayOther(id, reply2); transcript.push({ me: false, text: reply2 });
            this._log(this._clock(), `${npc.name}: “${reply2}”`);
          }
        }
      }
      if (!learned || /^(null|none|nothing|n\/a|no|-)\.?$/i.test(learned)) learned = null;
      // remember it
      const t = this._clock().gameTime;
      const firstMeet = !rel || (!(rel.talks > 0) && !rel.coworker);
      const summary = transcript.map((l) => `${l.me ? 'I' : npc.name.split(' ')[0]}: "${l.text}"`).join(' ');
      this.mem.add({ t, k: 'chat', text: `${firstMeet ? 'Met' : 'Talked with'} ${npc.name} (${npc.occupation}) at ${place.split(',')[0]}. ${summary}`, imp: firstMeet ? 5 : 4, who: [id], where: place });
      const r = upsertRel(st.rels, { id, name: npc.name, how: rel?.how || (coworker ? `works with me at ${self.job.place}` : `${String(npc.occupation || '').toLowerCase()}, met at ${place.split(',')[0]}`),
        feeling: (rel?.feeling ?? 0) + change, notes: learned ? `${rel?.notes ? `${rel.notes}; ` : ''}${learned}`.slice(-160) : rel?.notes, last: transcript[0]?.text ? `${text(transcript[0].text, 60)} / ${text(transcript[1]?.text, 60)}` : null }, t);
      r.talks = (r.talks || 0) + 1; r.lastTalk = t; r.occupation = npc.occupation;
      r.npcMemo = text(`${this.name} said "${transcript.find((l) => l.me)?.text || transcript[0]?.text}"`, 120);
      // the plans they agreed on (social: commitments) — from the same follow-up call, no extra one
      if (L && Array.isArray(plans) && plans.length) {
        let made = [];
        try { made = L.applyPlans(plans, { with: id, lines: transcript.map((l) => ({ me: l.me, text: l.text })), t, ev: null }) || []; } catch (e) { this._warn('plans', e); }
        // a time that was said but clashes with someone's day (their shift, his, a closed place): the one whose day it is
        // says so now, in the same conversation, with the time that works (social: commitments.fitWhen; no extra call)
        const fix = (Array.isArray(made) ? made : []).find((m) => m?.when?.fitted?.say);
        if (fix && !chat.ended) {
          const f = fix.when.fitted, mine2 = f.sayBy === 'takeshi', line = speech(f.say);
          if (line) {
            if (mine2) await this._sayMe(line); else await this._sayOther(id, line);
            transcript.push({ me: mine2, text: line });
            this._log(this._clock(), `${mine2 ? this.name : npc.name}: “${line}”`);
          }
        }
      }
      await this.opts.sleepMs(2500);
    } catch (e) { this._warn('converse', e); }
    finally { finish(); }
  }

  /** A canned first line from someone who came over to him (no budget for the model): their reason, plainly. */
  _cannedNpcOpener(chat, npc) {
    const tp = text(chat.topic, 110), own = /^(I|I'm|I've|My|Our)\b/.test(tp || ''); // social gives their own news in the first person
    const by = { remind: tp ? `Don't forget — ${tp}!` : 'Still on for later?', cancel: tp ? `Sorry — I ${tp.replace(/^can't/i, "can't")}.` : 'Sorry, I have to cancel.', apologise: 'Hey… sorry about last time.', invite: tp ? `Fancy ${tp}?` : 'Fancy doing something sometime?',
      news: tp ? (own ? `${tp}.` : `Did you hear? ${tp}.`) : 'Did you hear the news?', thread: tp ? `${tp.replace(/^./, (x) => x.toUpperCase())}.` : 'Long week, huh?', help: tp ? `Could I ask a favour — ${tp}?` : 'Could I ask a favour?', complain: 'You didn\'t show up last time, you know.' };
    return speech(by[chat.intent] || `Hey, ${String(this.name || '').split(' ')[0]}! Got a minute?`) || 'Hey — got a minute?';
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
  /** A canned answer (no budget for the model) that still answers what they came for. */
  _cannedReply(rel, chat = null) {
    const by = { help: ['Sure — happy to help.', 'Of course. Just tell me when.'], invite: ['Sounds good. Let\'s do it.', 'Maybe — let me see how the week goes.'],
      remind: ['Right, I haven\'t forgotten.', 'Still on, yeah.'], cancel: ['Ah, no worries. Another time.', 'That\'s fine. Take care of yourself.'],
      apologise: ['Don\'t worry about it.', 'It\'s fine, really.'], complain: ['Sorry about that. I\'ll make it up to you.', 'You\'re right. That was on me.'],
      news: ['Huh, really? I hadn\'t heard.', 'Is that so? Thanks for telling me.'], thread: ['That sounds like a lot. Hang in there.', 'I hope it gets easier soon.'] };
    const pool = (chat?.npcFirst && by[chat.intent]) || (rel ? ['Oh, hey! Not bad, you?', 'Ha, same old. You?'] : ['Hm? Oh — yes, it is!', 'Haha, sure is.']);
    return pool[Math.floor(this.rnd() * pool.length)];
  }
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
      let money = { start: st.money.start, earned: st.money.earned, spent: st.money.spent, end: st.wallet - RENT };
      const row = (st.ledger || []).at(-1);
      if (st.money.day > evDay && row && row[0] === evDay) money = { start: row[1], earned: row[2], spent: row[3], end: st.wallet, rentPaid: true }; // past midnight: the books are already closed
      const people = Object.values(st.rels).sort((a, b) => (b.lastTalk ?? b.met ?? 0) - (a.lastTalk ?? a.met ?? 0)).slice(0, 8)
        .map((r) => `${r.key} · ${r.name}${r.occupation ? ` (${r.occupation})` : ''} — ${r.how || '?'}; feeling ${r.feeling}; ${r.notes || ''}`).join('\n');
      const canAsk = this._canCall('reflect');
      if (!canAsk && this._now() < this._backoffUntil && this._backoffUntil - this._now() < 120000 && !(c.hour >= 3 && c.hour < 5)) return; // try again in a moment (update retries while asleep)
      const recentJournals = (st.journals?.length ? st.journals : this.mem.list.filter((m) => m.k === 'thought' && m.imp === 5).map((m) => text(m.text, 200))).slice(-3);
      const overused = this._overusedWords(recentJournals);
      // life: psyche's deepest item to think over rides in the same call (no extra one); the story is memory's now
      const think = this.life && canAsk ? (() => { try { return this.life.reflectionItem?.() || null; } catch { return null; } })() : null;
      let j = canAsk ? await this._ask('reflect', 'big', P.reflectMessages({ st, self, clock: c, today: today.map((m) => ({ ...m, text: text(m.text, 160) })), money, people, recentJournals, overused, life: this._lifeCtx('reflect', c), thinkOver: think }), { maxTokens: 2400, temperature: 0.8 }) : null;
      j = j ? obj(j, ['journal', 'day_summary', 'beliefs', 'goals', 'story']) : null;
      if (j && !['journal', 'day_summary', 'beliefs', 'goals', 'story', 'insights', 'people'].some((k) => k in j)) j = null; // nothing usable: like no call
      const t = this._clock().gameTime;
      let stored = null;
      if (j && this.life) {
        // the grounding gate first: beliefs, goals, people and texts as memory v2 rewrote them; journal and insights stored there
        const { think_over: th, ...rest } = j;
        try { const g = this.life.addReflection(rest, { t }); if (g?.rewritten) j = { ...j, ...g.rewritten, story: undefined }; stored = g?.stored || {}; } catch (e) { this._warn('addReflection', e); }
        try { if (think) { if (th && typeof th === 'object') this.life.applyReflection(think.itemId, th); else this.life.fallbackReflections([think.itemId]); if (think.rest?.length) this.life.fallbackReflections(think.rest); } } catch (e) { this._warn('psycheReflect', e); }
      } else if (this.life) { try { this.life.fallbackReflections(); } catch (e) { this._warn('psycheFallback', e); } }
      if (j) {
        const beliefs = strList(j.beliefs, 6, 140).filter((b) => b.length >= 6);
        if (beliefs.length) st.beliefs = beliefs;
        const rawGoals = listOf(j.goals, 5).filter((g) => g && (typeof g === 'object' || typeof g === 'string'));
        if (rawGoals.length) {
          const goals = [];
          for (const g0 of rawGoals) {
            const g = typeof g0 === 'string' ? { text: g0 } : g0;
            const gt = text(g.text ?? g.goal ?? g.name, 140); if (!gt || gt.length < 4) continue;
            const old = st.goals.find((x) => x.text === gt);
            let status = oneOf(g.status, ['active', 'done', 'abandoned'], 'active', { completed: 'done', complete: 'done', achieved: 'done', finished: 'done', reached: 'done', dropped: 'abandoned', 'given up': 'abandoned', 'gave up': 'abandoned', cancelled: 'abandoned', paused: 'active', 'in progress': 'active', ongoing: 'active' });
            const progress = percent(g.progress, old?.progress ?? 0);
            goals.push({ text: gt, why: old?.why || '', status, progress, next: text(g.next, 100), since: old?.since ?? evDay });
            if (status !== 'active' && old?.status === 'active') this.mem.add({ t, k: 'refl', text: `${status === 'done' ? 'Done' : 'Let go of'}: ${gt}.`, imp: 7 });
            if ((status === 'done' || progress >= 100) && !(old && (old.progress >= 100 || old.status === 'done'))) this._goalPurchase(gt, this._clock());
          }
          if (goals.some((g) => g.status === 'active')) st.goals = goals.filter((g) => g.status === 'active' || st.goals.some((o) => o.text === g.text && o.status === 'active')).slice(0, 5);
        }
        for (const p of listOf(j.people, 10)) {
          if (!p || typeof p !== 'object' || (!p.key && !p.name)) continue;
          const pk = text(p.key, 60), pn = text(p.name, 40);
          let key = pk && st.rels[pk] ? pk : null;
          if (!key && pn) key = Object.values(st.rels).find((r) => r.name.toLowerCase() === pn.toLowerCase())?.key || null;
          const r = st.rels[key];
          if (!r && !pn) continue;
          upsertRel(st.rels, { key: key || undefined, name: pn || r?.name, how: text(p.how, 80), feeling: Number.isFinite(numLoose(p.feeling, NaN)) ? feelingNum(p.feeling) : r?.feeling, notes: text(p.notes, 160) }, t);
        }
        this._noLifeMem = !!this.life; // memory v2 stored the journal, insights and day summary itself (addReflection)
        try {
          for (const ins of listOf(j.insights, 3)) { const tx = text(typeof ins === 'string' ? ins : ins?.text, 200); if (tx) this.mem.add({ t, k: 'refl', text: tx, imp: importance(ins?.importance, 6, 4, 10) }); }
          const journal0 = text(j.journal, 240);
          if (journal0) { this.mem.add({ t, k: 'thought', text: journal0, imp: 5 }); st.journals = [...(st.journals || []), text(journal0, 200)].slice(-4); }
          const summary0 = text(j.day_summary, 200);
          if (summary0) this.mem.add({ t, k: 'day', text: `${DAY_SHORT[c.hour < 5 ? (c.dow + 6) % 7 : c.dow]}: ${summary0}`, imp: 6 });
        } finally { this._noLifeMem = false; }
        const journal = text(j.journal, 240), summary = text(j.day_summary, 200);
        if (!this.life) { const story = text(j.story, 900); if (story.length > 40) st.story = story; }
        const tomorrow = text(j.tomorrow, 160);
        if (tomorrow) this.mem.add({ t, k: 'thought', text: `Tomorrow: ${tomorrow}`, imp: 3 });
        this._log(this._clock(), `${this.name} reflects: “${text(journal || summary || '', 300)}”`);
        if (st.story && !this.life) this._log(this._clock(), `story so far: ${st.story}`);
        if (this.life && stored?.repetitive?.length) this._log(this._clock(), `[memory] the journal repeated an earlier night's (${stored.repetitive.map((r) => r.field).join(', ')}); kept the old one`);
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

  /** Words leaned on night after night (in ≥ 2 of the last journals), for a light nudge towards something new. */
  _overusedWords(journals) {
    if (!journals || journals.length < 2) return [];
    const names = new Set(Object.values(this.st.rels || {}).flatMap((r) => keywords(r.name)));
    const cnt = new Map();
    for (const jn of journals) for (const w of keywords(jn)) if (!names.has(w)) cnt.set(w, (cnt.get(w) || 0) + 1);
    return [...cnt].filter(([w, n]) => n >= Math.max(2, journals.length - 1) && w.length >= 4).sort((a, b) => b[1] - a[1]).map(([w]) => w).slice(0, 8);
  }

  /**
   * A goal that is a purchase reached its end ("Buy a ¥45,000 bicycle", done): pay for it from the wallet and own it.
   * Only when the goal names the price itself (nothing invented), it is affordable, and they don't already own one.
   */
  _goalPurchase(goalText, c) {
    try {
      const g = String(goalText || '');
      const PRICE = /¥\s?(\d[\d,]*)|(\d[\d,]*)\s?yen/i;
      const pm = g.match(PRICE); if (!pm) return null;
      const g2 = g.replace(new RegExp(PRICE.source, 'gi'), ' ').replace(/\s+/g, ' ');
      const m = g2.match(/\b(?:buy|purchase|get myself)\s+(?:a |an |the |my |some )?(?:new |second-hand |used |little |small )?(.+?)(?:\s+(?:for|at|costing|by|before|this|next|with)\b|[,.(]|$)/i);
      if (!m) return null;
      const price = Math.round(numLoose(pm[1] || pm[2], 0));
      let item = text(m[1].replace(/^(?:a |an |the |my |new )+/i, '').trim(), 40);
      if (!item || item.length < 3 || /^(it|that|this|one|something)$/i.test(item) || price < 1000 || price > 2000000) return null;
      const id = item.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
      if (this.owns(id)) return null;
      if (this.st.wallet - price < RENT * 7) { this._log(c, `· ${this.name} can't pay for the ${item} yet (${yen(price)}; wallet ${yen(this.st.wallet)})`); return null; }
      const who = this.name || 'The resident', pr = this.st.identity?.gender === 'female' ? 'her' : this.st.identity?.gender === 'male' ? 'his' : 'their';
      this._money(-price, 'purchase', item, c, { log: `· ${who} buys ${pr} ${item} for ${yen(price)} (goal reached: “${text(g, 80)}”) → ${yen(this.st.wallet)}` });
      this._addPossession({ id, name: `${pr} ${item}`, since: c.gameTime, note: `bought on Day ${c.day} for ${yen(price)} (goal: ${text(g, 80)})`, price }, c);
      this.mem.add({ t: c.gameTime, k: 'act', text: `Bought my ${item} for ${yen(price)}. It's mine now.`, imp: 7 });
      return id;
    } catch (e) { this._warn('purchase', e); return null; }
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
    // nightly rent only for nights before the economy's monthly lease took over (its own debits cover the rest)
    const nights = Math.max(0, this.life?.mindRentNights ? this.life.mindRentNights(st.lastRentDay, c.day) : c.day - st.lastRentDay);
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

    if (st.plan && st.plan.day !== c.day) st.plan = null;

    let j = null;
    if (gapH >= 4 && this._canCall('catchup')) { // a quick reload isn't worth a story; a real absence is
      j = obj(await this._ask('catchup', 'big', P.catchupMessages({ st, self, clock: c, gap, facts, coarse, optIds, forced, life: this._lifeCtx('catchup', c) }), { maxTokens: 1700, temperature: 0.85 }), ['summary', 'moments', 'needs']);
      if (!Object.keys(j).length) j = null;
      // life: the grounding gate (nothing invented: people, money, completions) before any of it becomes a memory
      if (j && this.life?.check) {
        try {
          const g = this.life.check(j, { t: c.gameTime, purpose: 'catchup', window: [t0, t1] });
          if (g?.rewritten && typeof g.rewritten === 'object') j = { ...j, ...g.rewritten };
          for (const p of g?.proposals || []) if (p.proposeNewPerson?.field === 'people') this.life.social && this.life.createPerson?.(p.proposeNewPerson, `met while away (${stamp(t0, c.day, c.dow)} – ${c.dayName} ${c.timeStr}), named in his memory of it`);
        } catch (e) { this._warn('catchupGate', e); }
      }
    }
    const tNow = this._clock().gameTime;
    // ---- apply the accounting (estimates, all through the ledger: the day in progress closes with the gap in 'other')
    {
      const extra = j ? clamp(Math.round(numLoose(j.extra_spent, 0)), 0, Math.max(0, Math.min(15000, walletEst * 0.4))) : 0;
      const who = this.name || 'The resident';
      this._money(wages, 'earned', 'wages while away', c);
      if (rent) this._money(-rent, 'rent', 'rent while away', c);
      this._money(-(ordinary + extra), 'spent', 'meals and small things while away', c);
      this._log(c, `· ${who} catch-up while away (${Math.round(gapH)} h${nights ? `, ${nights} night${nights > 1 ? 's' : ''}` : ''}, estimated): wages +${yen(wages)}, rent −${yen(rent)}, meals and small things −${yen(ordinary + extra)}${extra ? ` (incl. ${yen(extra)} extra remembered)` : ''} → ${yen(st.wallet)}`);
      st.lastRentDay = c.day;
      if (st.money.day !== c.day) { this._closeDay(c, ` (incl. ${Math.round(gapH)} h away)`); this._newDay(c.day); }
    }
    if (j) {
      if (j.summary) this.mem.add({ t: t1 - 0.02, k: 'gap', text: `(${Math.round(gapH)} h) ${text(j.summary, 230)}`, imp: 6 });
      const moments = listOf(j.moments, 5);
      moments.forEach((m, i) => {
        const tm = this._momentTime(m?.when, t0, t1, c) ?? t0 + ((i + 1) / (moments.length + 1)) * (t1 - t0);
        const tx = text(typeof m === 'string' ? m : m?.text, 200); if (tx) this.mem.add({ t: tm, k: 'act', text: tx, imp: importance(m?.importance, 4, 1, 9) });
      });
      this.mem.list.sort((a, b) => a.t - b.t);
      for (const p of listOf(j.people, 4)) {
        const nm = text(p?.name, 40); if (!nm || typeof p !== 'object') continue;
        const ex = Object.values(st.rels).find((r) => r.name.toLowerCase() === nm.toLowerCase());
        upsertRel(st.rels, { key: ex?.key, name: nm, how: text(p.how, 80), feeling: feelingNum(p.feeling, ex?.feeling ?? 1), notes: text(p.notes, 160) }, tNow);
      }
      if (j.thought) this.mem.add({ t: tNow, k: 'thought', text: text(j.thought, 200), imp: 3 });
      this._log(c, `${this.name} — while away (${Math.round(gapH)} h): ${text(j.summary, 300)} [wallet ${yen(st.wallet)}]`);
    } else {
      this.mem.add({ t: t1 - 0.02, k: 'gap', text: `(${Math.round(gapH)} h) The usual: ${workDays ? `${workDays} shift${workDays > 1 ? 's' : ''} at ${job.place}` : 'no work'}${offDays ? `, ${offDays} day${offDays > 1 ? 's' : ''} off` : ''}.`, imp: 4 });
      this._log(c, `${this.name} — time passed (${Math.round(gapH)} h), routine summary [wallet ${yen(st.wallet)}]`);
    }
    // ---- where they are now
    let where = asleep ? 'sleep' : atWork ? 'work' : null;
    if (!where) {
      const w = text(j?.where_now, 60), cand = opts.filter((o) => optIds.includes(o.id));
      where = closestOption(w, cand)?.id || this._resolve(this._normSpec(w), opts)?.id || 'home';
      if (!optIds.includes(where) && where !== 'home') where = 'home';
    }
    const needs = obj(j?.needs);
    const n = {
      hunger: clamp(unit(needs.hunger, asleep ? 0.35 : 0.45), 0, 0.9), energy: clamp(unit(needs.energy, asleep ? 0.35 : 0.65), 0.1, 1),
      social: clamp(unit(needs.social, 0.4), 0, 0.9), fun: clamp(unit(needs.fun, 0.4), 0, 0.9),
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
    const life = { cook: 'Cooked at home', snack: 'Had a snack at home', coffee: 'Made coffee at home', tea: 'Made tea at home', drink: 'Had a drink at home', smoke: 'Smoked on the balcony', look: 'Checked the fridge and cupboards',
      dishes: 'Washed the dishes', laundry: 'Did the laundry', clean: 'Cleaned the flat', rubbish: 'Took the rubbish out', futon: 'Aired the futon', read: `Read at ${p}`, records: 'Played a jazz record at home', rest: 'Rested at home',
      medicine: 'Took some medicine', pharmacy: `Went to ${p}`, clinic: `Saw the doctor at ${p}`, hospital: `Was in ${p}`, callInSick: 'Phoned in sick', ambulance: 'Called an ambulance', rehab: 'Did my rehab exercises', stretch: 'Stretched my back',
      call: 'Made a phone call', message: 'Sent a message', answer: 'Answered the phone', dropby: `Dropped by ${p}`, meet: `Met up at ${p}`, reminisce: 'Sat and thought back over the old days', gym: `Worked out at ${p}`, library: `Sat in ${p}`,
      konbini: `Grabbed something at ${p}`, atm: `Got cash at ${p}`, paybill: `Paid a bill at ${p}`, bankbook: `Updated my bankbook at ${p}`, refuel: `Filled up the scooter at ${p}`, repair: 'Saw about the scooter', collect: 'Collected the scooter',
      borrow: `Borrowed a book at ${p}`, return: `Returned a book at ${p}`, replace: `Bought a replacement at ${p}`, order: 'Ordered something by phone', shift: 'Talked to Mr. Sato about a shift' }[kind];
    if (life) return `${life}${i}.`;
    const m = { work: `Worked at ${p}`, sleep: 'Went to bed', home: 'Spent time at home', eat: `Ate at ${p}`, yatai: `Got street food at ${p}`, cafe: `Had a coffee at ${p}`, shop: `Browsed ${p}`,
      bench: `Sat on ${p}`, square: `Hung out at ${p}`, park: `Walked in ${p}`, shrine: `Visited ${p}`, garden: `Watched the koi at ${p}`, river: `Sat by ${p}`, stroll: `Looked around ${p}`,
      sunbathe: 'Lay on the beach', swim: 'Swam in the sea', beachwalk: 'Walked along the waterline', beachchair: 'Relaxed under a beach umbrella', kiosk: 'Bought something at the beach kiosk', chat: `Chatted at ${p}` }[kind];
    return `${m || `${kind} at ${p}`}${i}.`;
  }

  _verb(a) {
    if (a.life) return `${Mind.thirdPerson.call({ _gender: this.st?.identity?.gender }, a.label || a.id)} for ${num(a.hours, 1).toFixed(1)} h`; // life activities: new phrases (the old ones unchanged)
    const [k, name] = String(a.id).split(':');
    const job = this._self().job;
    const v = { work: `heads to work at ${job.place}`, home: 'goes home', sleep: 'goes to bed', eat: `goes to eat at ${name}`, cafe: name === job.place ? `sits down as a customer at ${name}` : `gets a coffee at ${name}`,
      shop: `browses ${name}`, yatai: 'grabs street food at a yatai', bench: 'sits on a bench', square: 'heads to the central square', park: 'walks in Sakura Linear Park', shrine: 'climbs to the shrine',
      garden: 'goes to watch the koi', river: 'sits by the river', beach: 'goes to the beach', visit: `looks around "${name}"${this._bldgFacts(name)}`, stay: 'stays put' }[k];
    return v ? `${v} for ${num(a.hours, 1).toFixed(1)} h` : String(a.id);
  }

  /** 'Cook teishoku' → 'cooks teishoku'; 'Do my rehab exercises' → 'does his rehab exercises' (life log phrases). */
  static thirdPerson(label) {
    let s = String(label || '').trim(); if (!s) return 'does something';
    if (/^(My|A|An|The)\b/.test(s)) s = `Go to ${s.replace(/^My\b/, 'my')}`;   // 'My follow-up appointment…' → 'goes to his follow-up…'
    const m = s.match(/^([A-Z][a-z]+)(\b.*)$/);
    if (m) {
      const v = m[1].toLowerCase(), IRR = { have: 'has', do: 'does', go: 'goes', be: 'is' };
      const v3 = IRR[v] || (/(s|sh|ch|x|z|o)$/.test(v) ? `${v}es` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : `${v}s`);
      s = v3 + m[2];
      // a second verb joined by 'and' agrees too ('phones Ramen Hoshi and says…', 'goes home and rests…')
      s = s.replace(/\b(and|then) (say|rest|lie|tell|ask|sit|think|read|put|take|make|have|do|go)\b/g, (_, c, w) => `${c} ${IRR[w] || (/(s|sh|ch|x|z|o)$/.test(w) ? `${w}es` : `${w}s`)}`);
    }
    const pr = { male: ['his', 'he', 'him'], female: ['her', 'she', 'her'] }[this._gender] || ['his', 'he', 'him'];
    return s.replace(/\bmy\b/g, pr[0]).replace(/\bI can't\b/g, `${pr[1]} can't`).replace(/\bI feel\b/g, `${pr[1]} feels`).replace(/\bI\b/g, pr[1]).replace(/\bme\b/g, pr[2]).replace(/\bmyself\b/g, 'himself');
  }

  /** psyche: an evidence-driven change to his likes / dislikes / beliefs. The old value goes to the archive (never
   *  deleted); returns true when applied. */
  applyIdentityProposal(p, t = this._clock().gameTime) {
    const st = this.st, id = st?.identity; if (!id || !p) return false;
    const arch = (field, value, why) => { try { this.opts.archive?.({ kind: 'identity', field, value, why: text(why, 160), t: +t.toFixed(2), proposal: p.id }); } catch { /* */ } };
    const c = this._clock();
    if (p.kind === 'belief' || p.field === 'beliefs') {
      if (typeof p.statement !== 'string') return false;   // only a belief sentence (a fading pref item is not one)
      const stmt = text(p.statement, 140); if (!stmt || stmt.length < 6 || /^(undefined|null|none)$/i.test(stmt) || st.beliefs.includes(stmt)) return false;
      if (p.replaces) { const i = st.beliefs.findIndex((b) => b.toLowerCase() === String(p.replaces).toLowerCase()); if (i >= 0) { arch('beliefs', st.beliefs[i], `revised: ${stmt}`); st.beliefs[i] = stmt; } else st.beliefs.push(stmt); }
      else st.beliefs.push(stmt);
      while (st.beliefs.length > 6) arch('beliefs', st.beliefs.shift(), 'made room for a newer belief');
      this._log(c, `[mind] ${this.name} has come to believe: “${stmt}”`);
      return true;
    }
    if (p.field === 'likes' || p.field === 'dislikes' || p.field === 'quirks') {
      const list = id[p.field] ||= [], v = text(p.value, 60); if (!v) return false;
      if (p.op === 'add') { if (list.includes(v)) return false; list.push(v); while (list.length > 6) arch(p.field, list.shift(), 'made room'); this._log(c, `[mind] ${this.name} ${p.field === 'likes' ? 'has come to like' : p.field === 'dislikes' ? 'has come to dislike' : 'has a new habit:'} ${v}`); return true; }
      if (p.op === 'move') { const i = list.indexOf(v); if (i < 0) return false; list.splice(i, 1); arch(p.field, v, p.reason || `faded (${p.to || 'former'})`); this._log(c, `[mind] ${this.name} no longer cares much for ${v}`); return true; }
    }
    return false;
  }

  /** ' (Shōtengai: Pixel-art Naruto watch list…)' — only what the town data says about the building. */
  _bldgFacts(name) {
    const b = name ? this._building(name) : null;
    if (!b?.known) return '';
    return ` (${[b.district, b.desc ? text(b.desc, 90) : null].filter(Boolean).join(': ')})`.replace(' ()', '');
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
