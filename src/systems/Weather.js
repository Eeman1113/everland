import { G } from '../renderer/shaderPatch.js';
import { waterUniforms } from '../world/Water.js';
import { bus } from '../core/EventBus.js';

// Weather state machine: clear → cloudy → rain, with smooth transitions and occasional changes.
export const WEATHER = {
  clear: { overcast: 0, rain: 0, cloud: 0.25, wind: 0.35, label: 'Clear', icon: '☀' },
  cloudy: { overcast: 0.55, rain: 0, cloud: 0.7, wind: 0.6, label: 'Cloudy', icon: '☁' },
  rain: { overcast: 0.85, rain: 1, cloud: 0.9, wind: 0.9, label: 'Rain', icon: '☂' },
};

export class Weather {
  constructor() {
    this.state = 'clear'; this.locked = false;
    this.cur = { ...WEATHER.clear }; this.wet = 0; this.nextChange = 3 + Math.random() * 4; // game hours
  }

  set(name, lock = true) { if (WEATHER[name]) { this.state = name; this.locked = lock; bus.emit('weather', name); } }

  update(dt, gameHoursPassed) {
    if (!this.locked) {
      this.nextChange -= gameHoursPassed;
      if (this.nextChange <= 0) {
        const r = Math.random();
        const next = this.state === 'clear' ? (r < 0.65 ? 'cloudy' : 'clear') : this.state === 'cloudy' ? (r < 0.45 ? 'rain' : r < 0.8 ? 'clear' : 'cloudy') : (r < 0.7 ? 'cloudy' : 'rain');
        this.set(next, false); this.nextChange = 2.5 + Math.random() * 5;
      }
    }
    const tgt = WEATHER[this.state], k = Math.min(1, dt * 0.25);
    for (const key of ['overcast', 'rain', 'cloud', 'wind']) this.cur[key] += (tgt[key] - this.cur[key]) * k;
    this.wet += ((this.cur.rain > 0.3 ? 1 : 0) - this.wet) * Math.min(1, dt * (this.cur.rain > 0.3 ? 0.08 : 0.02));
    G.uWet.value = this.wet; G.uCloud.value = this.cur.cloud; G.uWind.value = this.cur.wind;
    waterUniforms.uRain.value = this.cur.rain;
    return this.cur;
  }
}
