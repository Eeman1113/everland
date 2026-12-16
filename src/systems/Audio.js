import { Howl, Howler } from 'howler';
import { bus } from '../core/EventBus.js';
import { SHOTENGAI, riverZ, POND, SQUARE } from '../data/layout.js';

const A = (p) => import.meta.env.BASE_URL + 'assets/audio/' + p;

// Ambience beds crossfade by where the camera is and what time it is; one-shots are attenuated by
// distance to the listener (camera target). Audio only starts after a user gesture (autoplay policy).
export class Audio {
  constructor(settings) {
    this.settings = settings; this.started = false;
    const loop = (f, v = 0) => new Howl({ src: [A(f)], loop: true, volume: v, preload: true, html5: false });
    this.beds = {
      town: loop('ambient/town.mp3'), market: loop('ambient/market.mp3'), birds: loop('ambient/birds.mp3'), rain: loop('ambient/rain.mp3'),
      wind: loop('ambient/wind.mp3'), water: loop('ambient/water.mp3'), factory: loop('ambient/factory.mp3'), train: loop('transport/train_run.mp3'),
    };
    this.bgm = new Howl({ src: [A('music/everland_lofi.mp3')], loop: true, volume: 0, html5: true });
    this.level = Object.fromEntries(Object.keys(this.beds).map((k) => [k, 0]));
    const one = (f, v = 1) => new Howl({ src: [A(f)], volume: v });
    this.sfx = {
      chime: one('transport/station_chime.mp3', 0.6), tram: one('transport/tram_bell.mp3', 0.8), horn: one('transport/train_horn.mp3', 0.5),
      steps: { concrete: [0, 1, 2, 3, 4].map((i) => one(`environment/footstep_concrete_00${i}.mp3`, 0.35)), grass: [0, 1, 2, 3, 4].map((i) => one(`environment/footstep_grass_00${i}.mp3`, 0.35)), wood: [0, 1, 2, 3, 4].map((i) => one(`environment/footstep_wood_00${i}.mp3`, 0.35)) },
      open: one('interactions/bookOpen.mp3', 0.6), close: one('interactions/bookClose.mp3', 0.6), flip: one('interactions/bookFlip1.mp3', 0.5),
      click: one('interactions/click_002.mp3', 0.5), select: one('interactions/select_002.mp3', 0.5), confirm: one('interactions/confirmation_001.mp3', 0.5),
      bell: one('environment/impactBell_heavy_000.mp3', 0.35), clank: one('environment/impactMetal_light_001.mp3', 0.3),
    };
    this.listener = { x: 0, z: 0 };
    bus.on('footstep', ({ surface }) => this.play(this.pick(this.sfx.steps[surface] || this.sfx.steps.concrete), 1, 0.92 + Math.random() * 0.16));
    bus.on('ui', (k) => this.play(this.sfx[k] || this.sfx.click));
    bus.on('train:arrive', (t) => this.at(this.sfx.chime, t.pos, 90));
    bus.on('train:depart', (t) => this.at(this.sfx.horn, t.pos, 110));
    bus.on('tram:depart', (t) => this.at(this.sfx.tram, t.pos, 60));
    bus.on('tram:arrive', (t) => this.at(this.sfx.tram, t.pos, 45, 0.6));
    this.applyVolumes();
  }

  pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  start() {
    if (this.started) return; this.started = true;
    for (const h of Object.values(this.beds)) { h.volume(0); h.play(); }
    this.bgm.volume(0); this.bgm.play(); this.bgm.fade(0, (this.settings.bgm ?? 0.5) * 0.7, 4000);
  }

  applyVolumes() { Howler.volume(this.settings.master); if (this.started && this.bgm.playing()) this.bgm.volume((this.settings.bgm ?? 0.5) * 0.7); }

  play(h, vol = 1, rate = 1) { if (!this.started || !h) return; const id = h.play(); h.volume(Math.min(1, h._volume * vol) * this.settings.sfx, id); h.rate(rate, id); }

  at(h, pos, range, vol = 1) {
    if (!pos) return;
    const d = Math.hypot(pos.x - this.listener.x, pos.z - this.listener.z);
    const g = Math.max(0, 1 - d / range); if (g > 0.02) this.play(h, g * vol);
  }

  update(dt, { listener, hour, night, weather, trainPos, crossings, factories }) {
    if (!this.started) return;
    this.listener = listener;
    const x = listener.x, z = listener.z;
    const day = 1 - night;
    const dMarket = Math.max(0, Math.abs(z - SHOTENGAI.z) - 8) + Math.max(0, SHOTENGAI.minX - x, x - SHOTENGAI.maxX);
    const dRiver = Math.abs(z - riverZ(x)), dPond = Math.hypot(x - POND.x, z - POND.z);
    const dFactory = Math.min(...factories.map((f) => Math.hypot(f.center.x - x, f.center.z - z)));
    const nearSquare = Math.hypot(x - SQUARE.x, z - SQUARE.z);
    const want = {
      town: 0.35 * (0.6 + 0.4 * day),
      market: Math.max(0, 1 - dMarket / 30) * (hour > 9 && hour < 21 ? 0.55 : 0.15) + Math.max(0, 1 - nearSquare / 30) * 0.2 * day,
      birds: day * (1 - weather.rain) * (hour > 5 && hour < 18 ? 0.45 : 0) * (dMarket > 25 ? 1 : 0.4),
      rain: weather.rain * 0.7,
      wind: 0.1 + weather.wind * 0.25,
      water: Math.max(Math.max(0, 1 - dRiver / 22), Math.max(0, 1 - dPond / 18)) * 0.6,
      factory: Math.max(0, 1 - dFactory / 34) * (hour > 7.5 && hour < 18 ? 0.5 : 0.12),
      train: trainPos ? Math.max(0, 1 - Math.hypot(trainPos.x - x, trainPos.z - z) / 70) * 0.7 : 0,
    };
    const m = this.settings.music;
    for (const k in this.beds) {
      this.level[k] += (want[k] - this.level[k]) * Math.min(1, dt * 1.5);
      this.beds[k].volume(this.level[k] * m);
    }
    // level crossing bells ring while the barrier is down
    for (const c of crossings) {
      if (!c.active) continue;
      c.bellT = (c.bellT || 0) - dt;
      if (c.bellT <= 0) { c.bellT = 0.55; this.at(this.sfx.bell, c, 55, 0.7); }
    }
  }
}
