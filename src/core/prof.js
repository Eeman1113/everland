// Boot profiler: wall time + JS heap per phase, kept on window.__prof (read by tooling / the console).
// With ?prof in the URL and a browser started with --js-flags=--expose-gc, each mark forces a GC first so the
// heap figure is what the phase actually retained.
const marks = [];
let last = performance.now();
const forceGC = typeof location !== 'undefined' && /[?&]prof\b/.test(location.search) && typeof globalThis.gc === 'function';
if (typeof window !== 'undefined') window.__prof = marks;

export function pmark(label) {
  const now = performance.now();
  const ms = Math.round(now - last);
  if (forceGC) globalThis.gc();
  const heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : 0;
  marks.push([label, ms, heap]);
  last = performance.now(); // forced-GC time is not charged to the next phase
}
