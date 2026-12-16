// Minimal pub/sub used to decouple systems (UI ⇄ world ⇄ audio).
export class EventBus {
  constructor() { this.map = new Map(); }
  on(evt, fn) { if (!this.map.has(evt)) this.map.set(evt, new Set()); this.map.get(evt).add(fn); return () => this.off(evt, fn); }
  off(evt, fn) { this.map.get(evt)?.delete(fn); }
  emit(evt, data) { this.map.get(evt)?.forEach((fn) => fn(data)); }
}
export const bus = new EventBus();
