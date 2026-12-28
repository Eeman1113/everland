// core/events.mjs: the causal record. Append-only <dir>/events.jsonl, never rewritten or truncated.
//
// ids: `e<gameDay>-<seq>`; seq is one global counter, strictly increasing in file order and recovered from the file
// tail on boot, so ids continue across restarts. gameDay = floor(t / 24) + 1 of the event's own t.
// A record holds no wall-clock data: the same inputs give a byte-identical stream (hard invariant 3).
// A partially written last line (crash mid-append) is tolerated: it is left in place (never rewritten), a newline is
// appended after it so the next record starts clean, and readers skip lines that do not parse.

import fs from 'node:fs';
import path from 'node:path';

export const CONFIG = {
  ringSize: 5000,            // events kept in memory
  bootTailBytes: 1 << 20,    // read the file tail in chunks of this size on boot
  lookupCache: 256,          // older events fetched from disk by get()
};

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const SEQ_RE = /"id":"e-?\d+-(\d+)"/;

export function parseId(id) {
  const m = /^e(-?\d+)-(\d+)$/.exec(String(id));
  return m ? { day: Number(m[1]), seq: Number(m[2]) } : null;
}

export function createEvents({ dir, log = null, file = 'events.jsonl', ringSize = CONFIG.ringSize } = {}) {
  if (!dir) throw new Error('createEvents: dir required');
  fs.mkdirSync(dir, { recursive: true });
  const fpath = path.join(dir, file);

  let ring = [];                     // chronological (file order)
  const byId = new Map();
  const byType = new Map();          // type → events (chronological)
  const rev = new Map();             // cause id → [effect ids] (in-memory only)
  const subs = [];
  const diskCache = new Map();
  let seq = 0;
  let broken = 0;                    // unparsable lines seen on boot

  function indexEvent(ev) {
    ring.push(ev);
    byId.set(ev.id, ev);
    let arr = byType.get(ev.type);
    if (!arr) byType.set(ev.type, (arr = []));
    arr.push(ev);
    for (const c of ev.causes || []) {
      if (typeof c !== 'string') continue;
      let e = rev.get(c);
      if (!e) rev.set(c, (e = []));
      e.push(ev.id);
    }
  }

  function evict() {
    const cap = ringSize;
    if (ring.length <= cap + Math.ceil(cap / 5)) return;
    const n = ring.length - cap;
    const gone = ring.slice(0, n);
    ring = ring.slice(n);
    const typeCount = new Map();
    for (const ev of gone) {
      byId.delete(ev.id);
      typeCount.set(ev.type, (typeCount.get(ev.type) || 0) + 1);
      for (const c of ev.causes || []) {
        if (typeof c !== 'string') continue;
        const e = rev.get(c);
        if (!e) continue;
        const i = e.indexOf(ev.id);
        if (i >= 0) e.splice(i, 1);
        if (!e.length) rev.delete(c);
      }
    }
    for (const [type, k] of typeCount) {
      const arr = byType.get(type);
      arr.splice(0, k);
      if (!arr.length) byType.delete(type);
    }
  }

  // ---- boot: recover seq and the recent ring from the file tail ----
  (function boot() {
    if (!fs.existsSync(fpath)) return;
    const fd = fs.openSync(fpath, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      if (!size) return;
      // Does the file end with a newline? If not, the last line is partial: terminate it (append only).
      const last = Buffer.alloc(1);
      fs.readSync(fd, last, 0, 1, size - 1);
      const partialTail = last[0] !== 0x0a;
      // Read backwards until we have ringSize complete lines (or reach the start).
      let pos = size, carry = Buffer.alloc(0);
      const lines = [];
      while (pos > 0 && lines.length < ringSize + 1) {
        const len = Math.min(CONFIG.bootTailBytes, pos);
        pos -= len;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, pos);
        let chunk = Buffer.concat([buf, carry]);
        let end = chunk.length;
        for (let i = chunk.length - 1; i >= 0; i--) {
          if (chunk[i] === 0x0a) {
            if (end > i + 1) lines.push(chunk.toString('utf8', i + 1, end));
            end = i;
          }
        }
        carry = chunk.subarray(0, end);
      }
      if (pos === 0 && carry.length) lines.push(carry.toString('utf8'));
      // lines are newest-first
      const parsed = [];
      for (let i = 0; i < lines.length; i++) {
        const s = lines[i];
        let ev = null;
        try { ev = JSON.parse(s); } catch { ev = null; }
        if (ev && typeof ev.id === 'string') {
          const p = parseId(ev.id);
          if (p && p.seq > seq) seq = p.seq;
          if (parsed.length < ringSize) parsed.push(ev);
        } else if (s.trim()) {
          broken++;
          const m = SEQ_RE.exec(s);                  // a torn line may still carry an id: never reuse it
          if (m && Number(m[1]) > seq) seq = Number(m[1]);
        }
      }
      for (let i = parsed.length - 1; i >= 0; i--) indexEvent(parsed[i]);
      if (partialTail) fs.appendFileSync(fpath, '\n');
      if (broken && log) { try { log(`[world] events: skipped ${broken} torn line(s) on boot`); } catch { /* ignore */ } }
    } finally { fs.closeSync(fd); }
  })();

  // ---- disk lookup for events no longer in memory: binary search on seq over byte offsets ----
  function lineAt(fd, size, off) {
    // the first complete line starting at or after off (off 0 = file start)
    const buf = Buffer.alloc(64 * 1024);
    let start = off;
    if (off > 0) {
      let found = -1, p = off - 1;
      while (p < size && found < 0) {
        const n = fs.readSync(fd, buf, 0, buf.length, p);
        if (!n) break;
        for (let i = 0; i < n; i++) if (buf[i] === 0x0a) { found = p + i + 1; break; }
        p += n;
      }
      if (found < 0) return null;
      start = found;
    }
    let parts = [], p = start;
    while (p < size) {
      const n = fs.readSync(fd, buf, 0, buf.length, p);
      if (!n) break;
      const nl = buf.subarray(0, n).indexOf(0x0a);
      if (nl >= 0) { parts.push(Buffer.from(buf.subarray(0, nl))); p += nl + 1; break; }
      parts.push(Buffer.from(buf.subarray(0, n))); p += n;
    }
    return { start, next: p, text: Buffer.concat(parts).toString('utf8') };
  }
  function seqOfLine(text) {
    const m = SEQ_RE.exec(text);
    return m ? Number(m[1]) : null;
  }
  function getFromDisk(id) {
    if (diskCache.has(id)) return diskCache.get(id);
    const want = parseId(id);
    if (!want || !fs.existsSync(fpath)) return null;
    const fd = fs.openSync(fpath, 'r');
    let found = null;
    try {
      const size = fs.fstatSync(fd).size;
      let lo = 0, hi = size;
      // narrow to a small window, then scan linearly
      while (hi - lo > 256 * 1024) {
        const mid = Math.floor((lo + hi) / 2);
        let ln = lineAt(fd, size, mid), s = null;
        while (ln && (s = seqOfLine(ln.text)) === null) ln = ln.next < size ? lineAt(fd, size, ln.next) : null;
        if (!ln || s === null || s >= want.seq) hi = mid; else lo = mid;
      }
      let ln = lineAt(fd, size, lo);
      while (ln) {
        const s = seqOfLine(ln.text);
        if (s === want.seq) {
          try { const ev = JSON.parse(ln.text); if (ev.id === id) found = ev; } catch { /* torn */ }
          break;
        }
        if (s !== null && s > want.seq) break;
        if (ln.next >= size) break;
        ln = lineAt(fd, size, ln.next);
      }
    } finally { fs.closeSync(fd); }
    if (diskCache.size >= CONFIG.lookupCache) diskCache.delete(diskCache.keys().next().value);
    diskCache.set(id, found);
    return found;
  }

  // ---- public API ----
  function emit({ type, t, actors, place, causes = [], effects = {}, perceived = true, text, line } = {}) {
    if (!type || typeof type !== 'string') throw new Error('events.emit: type required');
    if (!Number.isFinite(t)) throw new Error(`events.emit(${type}): finite t required`);
    seq += 1;
    const day = Math.floor(t / 24) + 1;
    const ev = { id: `e${day}-${seq}`, t: r4(t), type };
    if (actors !== undefined && actors !== null) ev.actors = Array.isArray(actors) ? actors : [actors];
    if (place !== undefined && place !== null) ev.place = place;
    ev.causes = Array.isArray(causes) ? causes.filter((c) => c !== undefined && c !== null) : [causes];
    ev.effects = effects ?? {};
    ev.perceived = perceived;
    if (text !== undefined) ev.text = text;
    fs.appendFileSync(fpath, JSON.stringify(ev) + '\n');
    indexEvent(ev);
    evict();
    if (line && log) { try { log(line); } catch { /* the log writer must not break the record */ } }
    for (const fn of subs) { try { fn(ev); } catch (e) { if (log) { try { log(`[world] event subscriber error: ${e?.message || e}`); } catch { /* */ } } } }
    return ev.id;
  }

  function get(id) {
    if (!id) return null;
    return byId.get(id) || getFromDisk(id);
  }

  /** recent({ type?, since?, until?, actor?, limit? }) → chronological list of the last `limit` matches (in memory). */
  function recent({ type, since, until, actor, limit = 50 } = {}) {
    const src = type ? (byType.get(type) || []) : ring;
    const out = [];
    for (let i = src.length - 1; i >= 0 && out.length < limit; i--) {
      const ev = src[i];
      if (since !== undefined && ev.t < since) continue;
      if (until !== undefined && ev.t > until) continue;
      if (actor && !(ev.actors || []).includes(actor)) continue;
      out.push(ev);
    }
    return out.reverse();
  }

  /** Effects of an event: ids of later in-memory events that list it as a cause. */
  function effectsOf(id) { return (rev.get(id) || []).slice(); }

  /**
   * chain(id, depth = 3) → { event, causes: [node|cond], effects: [node] }
   * node = { id, type, t, text, causes|effects: [...] } walked up (causes) and down (effects) separately, depth-limited,
   * cycle-safe. Condition causes ({ cond, value }) are returned as-is; unknown ids as { id, missing: true }.
   */
  function chain(id, depth = 3) {
    const root = get(id);
    if (!root) return null;
    const brief = (ev) => ({ id: ev.id, type: ev.type, t: ev.t, text: ev.text, place: ev.place, actors: ev.actors });
    const up = (ev, d, seen) => (ev.causes || []).map((c) => {
      if (typeof c !== 'string') return c;
      if (seen.has(c)) return { id: c, cycle: true };
      const ce = get(c);
      if (!ce) return { id: c, missing: true };
      const node = brief(ce);
      if (d > 1) { const s2 = new Set(seen); s2.add(c); node.causes = up(ce, d - 1, s2); }
      return node;
    });
    const down = (ev, d, seen) => effectsOf(ev.id).map((eid) => {
      if (seen.has(eid)) return { id: eid, cycle: true };
      const ee = get(eid);
      if (!ee) return { id: eid, missing: true };
      const node = brief(ee);
      if (d > 1) { const s2 = new Set(seen); s2.add(eid); node.effects = down(ee, d - 1, s2); }
      return node;
    });
    const seen = new Set([root.id]);
    return { event: root, causes: up(root, depth, seen), effects: down(root, depth, seen) };
  }

  /** Subscribe to every emitted event (the host forwards them to modules' onEvent). Returns an unsubscribe fn. */
  function on(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; }

  function stats() {
    return { file: fpath, seq, inMemory: ring.length, types: byType.size, tornLinesOnBoot: broken };
  }

  return {
    emit, get, recent, chain, effectsOf, on, stats,
    get lastSeq() { return seq; },
    get file() { return fpath; },
  };
}
