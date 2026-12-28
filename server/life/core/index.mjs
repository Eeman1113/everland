// core/index.mjs: wires the life core (rng, events, store, calendar, climate) plus a module hub and an LLM budget.
//
//   const life = createLife({ dir: `${BRAIN_DIR}/life`, seed: 'takeshi', town, log });
//   life.hub.register(createBody(life.deps({ mindView })));
//   life.events.on((ev) => life.hub.all().forEach((m) => m.onEvent?.(ev, ctx)));

import { createRng, hashStr } from './rng.mjs';
import { createEvents } from './events.mjs';
import { lifeStore } from './store.mjs';
import { createCalendar } from './calendar.mjs';
import { createClimate } from './climate.mjs';

export { createRng, hashStr } from './rng.mjs';
export { createEvents } from './events.mjs';
export { lifeStore } from './store.mjs';
export { createCalendar } from './calendar.mjs';
export { createClimate } from './climate.mjs';

export const CONFIG = {
  budgetPerDay: 11,          // LLM calls per game day for life modules (contract: ≤ ~14 after integration)
};

/** Registry of life modules, by module.name. Modules reach each other only through hub.get(name). */
export function createHub() {
  const mods = new Map();
  return {
    register(module) {
      if (!module || typeof module.name !== 'string' || !module.name) throw new Error('hub.register: module.name required');
      if (mods.has(module.name)) throw new Error(`hub.register: duplicate module ${module.name}`);
      mods.set(module.name, module);
      return module;
    },
    get: (name) => mods.get(name),
    has: (name) => mods.has(name),
    all: () => [...mods.values()],
    names: () => [...mods.keys()],
  };
}

/**
 * createBudget({ perDay, clock? }) → stub LLM budget, per game day.
 *   request(kind, priority = 0.5, t?) → boolean. Day rolls over from `t` (or clock()) via floor(t/24)+1, or setDay().
 *   A request of priority p may use the budget only up to perDay × (0.4 + 0.6 p): low-priority work cannot starve
 *   high-priority work. connect(fn) delegates every decision to the Mind's budget: fn(kind, priority, t) → boolean.
 */
export function createBudget({ perDay = CONFIG.budgetPerDay, clock = null } = {}) {
  let day = null, used = 0, byKind = {}, refused = 0, delegate = null;
  const roll = (t) => {
    const tt = t ?? (clock ? clock() : undefined);
    if (tt === undefined || !Number.isFinite(tt)) return;
    const d = Math.floor(tt / 24) + 1;
    if (d !== day) { day = d; used = 0; byKind = {}; refused = 0; }
  };
  return {
    request(kind, priority = 0.5, t) {
      roll(t);
      const p = Math.max(0, Math.min(1, Number(priority) || 0));
      let ok;
      if (delegate) ok = !!delegate(kind, p, t);
      else ok = used + 1 <= perDay * (0.4 + 0.6 * p) + 1e-9;
      if (ok) { used++; byKind[kind] = (byKind[kind] || 0) + 1; } else refused++;
      return ok;
    },
    setDay(d) { if (d !== day) { day = d; used = 0; byKind = {}; refused = 0; } },
    tick(t) { roll(t); },
    connect(fn) { delegate = typeof fn === 'function' ? fn : null; },
    remaining: () => Math.max(0, perDay - used),
    stats: () => ({ day, perDay, used, refused, byKind: { ...byKind }, delegated: !!delegate }),
    get day() { return day; },
    get perDay() { return perDay; },
  };
}

/**
 * createLife({ dir, seed, town, log, calendar?, budget? }) → the shared core.
 *   dir: <BRAIN_DIR>/life (events.jsonl and every module's <name>.json live here)
 *   log: (line) => void, writes to log.txt (used by events.emit({ line }))
 */
export function createLife({ dir, seed = 'everland', town = null, log = null, calendar: calOpts = {}, budget: budOpts = {} } = {}) {
  if (!dir) throw new Error('createLife: dir required');
  const rng = createRng(seed);
  const store = lifeStore(dir);
  const events = createEvents({ dir, log });
  const calendar = createCalendar(calOpts);
  const climate = createClimate({ seed, calendar });
  const hub = createHub();
  const budget = createBudget(budOpts);
  const life = {
    seed: String(seed), dir, town, log, rng, events, store, calendar, climate, hub, budget,
    /** The deps object for create<Name>(deps); extra fields (llm, people, mindView, config) are merged in. */
    deps(extra = {}) {
      return { rng, events, store, calendar, climate, hub, budget, town, log, ...extra };
    },
  };
  return life;
}
