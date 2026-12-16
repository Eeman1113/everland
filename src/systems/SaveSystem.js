// Persists settings, discoveries and clock in localStorage. Every access is guarded:
// private windows or blocked storage simply fall back to defaults.
const KEY = 'everland.save.v1';

export const DEFAULT_SAVE = {
  settings: { quality: null, master: 0.8, bgm: 0.5, music: 0.6, sfx: 0.8, timeScale: 1, tiltShift: true, showNames: true },
  discovered: [],
  clock: 7.25,
  day: 1,
};

export const SaveSystem = {
  load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return structuredClone(DEFAULT_SAVE);
      const d = JSON.parse(raw);
      return { ...structuredClone(DEFAULT_SAVE), ...d, settings: { ...DEFAULT_SAVE.settings, ...(d.settings || {}) } };
    } catch { return structuredClone(DEFAULT_SAVE); }
  },
  save(data) { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* storage unavailable */ } },
  reset() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } },
};
