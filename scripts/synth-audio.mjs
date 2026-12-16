// Generates original ambience and transport sounds for everland.
// Pure math synthesis -> WAV -> OGG (ffmpeg). No external samples are used.
import fs from 'fs';
import { execSync } from 'child_process';

const SR = 44100;
let seed = 1234567;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const TAU = Math.PI * 2;

function writeWav(file, data, channels = 1) {
  const n = data.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2 * channels, 28); buf.writeUInt16LE(2 * channels, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? 0.89 / peak : 1;
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, data[i] * g)) * 32767), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

// Make a loop seamless by crossfading the tail into the head.
function loopify(d, fade = SR) {
  const out = d.slice(0, d.length - fade);
  for (let i = 0; i < fade; i++) { const t = i / fade; out[i] = out[i] * t + d[d.length - fade + i] * (1 - t); }
  return out;
}

const onePole = (a) => { let y = 0; return (x) => (y += a * (x - y)); };
function biquadBP(f, q) {
  const w = TAU * f / SR, al = Math.sin(w) / (2 * q), c = Math.cos(w);
  const b0 = al, b2 = -al, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => { const y = (b0 * x + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}
const brown = () => { let b = 0; return () => (b = (b + (rnd() * 2 - 1) * 0.02) * 0.998); };
const pink = () => { let b0 = 0, b1 = 0, b2 = 0; return () => { const w = rnd() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527; return (b0 + b1 + b2 + w * 0.1848) * 0.2; }; };

function bell(out, start, freq, dur, amp = 1, ratio = 3.5) {
  const s0 = Math.floor(start * SR), n = Math.floor(dur * SR);
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / SR, env = Math.exp(-t * 3.2) * Math.min(1, t * 400);
    const mod = Math.sin(TAU * freq * ratio * t) * 2.2 * Math.exp(-t * 5);
    out[s0 + i] += amp * env * (Math.sin(TAU * freq * t + mod) + 0.3 * Math.sin(TAU * freq * 2.76 * t) * Math.exp(-t * 6));
  }
}
function chirp(out, start, f0, f1, dur, amp) {
  const s0 = Math.floor(start * SR), n = Math.floor(dur * SR); let ph = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / n, f = f0 + (f1 - f0) * Math.sin(t * Math.PI * 0.5);
    ph += TAU * f / SR; out[s0 + i] += amp * Math.sin(ph) * Math.sin(t * Math.PI) ** 2;
  }
}

const jobs = {
  'ambient/town': () => { // distant city murmur
    const d = new Float32Array(SR * 21), br = brown(), bp = biquadBP(380, 0.7), bp2 = biquadBP(900, 1.5); const pn = pink();
    for (let i = 0; i < d.length; i++) { const t = i / SR; d[i] = br() * 1.4 + bp(pn()) * 0.5 * (0.6 + 0.4 * Math.sin(t * 0.7)) + bp2(pn()) * 0.12 * (0.5 + 0.5 * Math.sin(t * 1.9 + 1)); }
    return loopify(d);
  },
  'ambient/market': () => { // busier mid-band chatter with occasional clinks
    const d = new Float32Array(SR * 19), pn = pink(), f1 = biquadBP(650, 1.1), f2 = biquadBP(1400, 2.2), br = brown();
    for (let i = 0; i < d.length; i++) { const t = i / SR; const syll = 0.5 + 0.5 * Math.sin(t * 9.1) * Math.sin(t * 3.3 + 2); d[i] = f1(pn()) * (0.5 + syll * 0.6) + f2(pn()) * 0.25 * syll + br() * 0.8; }
    for (let k = 0; k < 14; k++) bell(d, rnd() * 17, 1800 + rnd() * 1600, 0.4, 0.04, 2.1);
    return loopify(d);
  },
  'ambient/birds': () => {
    const d = new Float32Array(SR * 17);
    for (let k = 0; k < 22; k++) { const t = rnd() * 15.5, f = 2600 + rnd() * 2400; const reps = 1 + Math.floor(rnd() * 4); for (let r = 0; r < reps; r++) chirp(d, t + r * 0.13, f, f * (rnd() > 0.5 ? 1.35 : 0.72), 0.09 + rnd() * 0.06, 0.3 + rnd() * 0.4); }
    return loopify(d, SR / 2);
  },
  'ambient/rain': () => {
    const d = new Float32Array(SR * 13), pn = pink(), lp = onePole(0.35), hp = onePole(0.02);
    for (let i = 0; i < d.length; i++) { const x = lp(pn()); d[i] = x - hp(x); if (rnd() < 0.0009) d[i] += (rnd() - 0.5) * 1.2; }
    return loopify(d);
  },
  'ambient/wind': () => {
    const d = new Float32Array(SR * 17), pn = pink(); let f = biquadBP(400, 0.9);
    for (let i = 0; i < d.length; i++) { const t = i / SR; if (i % 512 === 0) f = biquadBP(300 + 260 * Math.sin(t * 0.45) + 120 * Math.sin(t * 1.3), 1.2); d[i] = f(pn()) * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 0.37 + Math.sin(t * 0.11) * 2))); }
    return loopify(d, SR * 2);
  },
  'ambient/water': () => {
    const d = new Float32Array(SR * 11), pn = pink(); const bp = biquadBP(1100, 0.8);
    for (let i = 0; i < d.length; i++) d[i] = bp(pn()) * 0.5;
    for (let k = 0; k < 90; k++) chirp(d, rnd() * 10.6, 500 + rnd() * 900, 900 + rnd() * 1500, 0.03 + rnd() * 0.05, 0.12);
    return loopify(d, SR / 2);
  },
  'ambient/factory': () => { // rhythmic press + hum
    const d = new Float32Array(SR * 8), br = brown();
    for (let i = 0; i < d.length; i++) {
      const t = i / SR; const beat = t % 1; const thump = Math.exp(-beat * 18) * Math.sin(TAU * 62 * beat);
      const hiss = (t % 2 > 1.4 && t % 2 < 1.7) ? (rnd() - 0.5) * 0.15 : 0;
      d[i] = 0.35 * Math.sin(TAU * 50 * t) * 0.3 + 0.15 * Math.sin(TAU * 100 * t) + thump * 0.9 + br() * 1.5 + hiss;
    }
    return d;
  },
  'transport/train_run': () => { // wheel clatter over rail joints
    const d = new Float32Array(SR * 8), br = brown(), bp = biquadBP(180, 0.6); const pn = pink();
    const hits = []; for (let t = 0; t < 8; t += 1.0) hits.push(t, t + 0.16);
    for (let i = 0; i < d.length; i++) { const t = i / SR; let c = 0; for (const h of hits) { const dt = t - h; if (dt >= 0 && dt < 0.15) c += Math.exp(-dt * 40) * Math.sin(TAU * 140 * dt) ; } d[i] = c * 0.8 + bp(pn()) * 0.6 + br() * 1.2; }
    return d;
  },
  'transport/station_chime': () => { // original 6-note departure melody
    const notes = [659.25, 783.99, 987.77, 880, 783.99, 1046.5], d = new Float32Array(SR * 4);
    notes.forEach((f, k) => bell(d, k * 0.42, f, 1.8, 0.6, 2.0));
    return d;
  },
  'transport/tram_bell': () => { const d = new Float32Array(SR * 2); bell(d, 0, 1318, 1.4, 1, 3.5); bell(d, 0.28, 1318, 1.4, 0.9, 3.5); return d; },
  'transport/train_horn': () => { // soft two-tone electric horn
    const d = new Float32Array(SR * 2.2);
    for (let i = 0; i < d.length; i++) { const t = i / SR, env = Math.min(1, t * 20) * Math.min(1, (2.2 - t) * 6); const f = t < 0.9 ? 440 : 370; let v = 0; for (let h = 1; h < 6; h++) v += Math.sin(TAU * f * h * t) / h; d[i] = v * env * 0.4; }
    return d;
  },
  'environment/steam': () => { const d = new Float32Array(SR * 1.5), pn = pink(), hp = onePole(0.05); for (let i = 0; i < d.length; i++) { const t = i / SR, x = pn(); d[i] = (x - hp(x)) * Math.min(1, t * 10) * Math.exp(-t * 1.6); } return d; },
};

for (const [name, fn] of Object.entries(jobs)) {
  const dir = `public/assets/audio/${name.split('/')[0]}`; fs.mkdirSync(dir, { recursive: true });
  const wav = `/tmp/${name.replace('/', '_')}.wav`, ogg = `public/assets/audio/${name}.mp3`;
  writeWav(wav, fn());
  execSync(`ffmpeg -y -loglevel error -i ${wav} -c:a libmp3lame -q:a 4 ${ogg}`);
  console.log(ogg, (fs.statSync(ogg).size / 1024).toFixed(0) + 'KB');
}
