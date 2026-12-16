// Original calm "zen lo-fi" background track for everland, synthesised from scratch.
// 72 BPM, D major / yo-pentatonic melody, Rhodes-style chords, Karplus-Strong koto plucks,
// swung low-passed drums, tape wobble, vinyl crackle, occasional furin wind-chime. Output: MP3 loop.
import fs from 'fs';
import { execSync } from 'child_process';

const SR = 44100, BPM = 72, BEAT = 60 / BPM, BAR = BEAT * 4, BARS = 32;
const LEN = Math.ceil(BAR * BARS * SR);
const L = new Float32Array(LEN), R = new Float32Array(LEN);
let seed = 20261217; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const TAU = Math.PI * 2;
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const add = (i, v, pan = 0) => { if (i >= 0 && i < LEN) { L[i] += v * (1 - pan) * 0.5 * 2 ** 0.5; R[i] += v * (1 + pan) * 0.5 * 2 ** 0.5; } };

// tape wobble: slow pitch modulation applied to tonal instruments
const wob = (t) => 1 + 0.0025 * Math.sin(TAU * 0.33 * t) + 0.0012 * Math.sin(TAU * 1.7 * t);

function rhodes(t0, midi, dur, vel = 0.12, pan = 0) {
  const f = mtof(midi), n = Math.floor((dur + 1.5) * SR), s0 = Math.floor(t0 * SR);
  let ph = 0, ph2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, abs = t0 + t;
    const env = Math.min(1, t * 60) * Math.exp(-t * 0.9) * (t < dur ? 1 : Math.exp(-(t - dur) * 4));
    ph += TAU * f * wob(abs) / SR; ph2 += TAU * f * 2 * wob(abs) / SR;
    const mod = Math.sin(ph2) * 0.9 * Math.exp(-t * 3);
    const trem = 1 + 0.12 * Math.sin(TAU * 4.5 * abs);
    add(s0 + i, Math.sin(ph + mod) * env * vel * trem, pan);
  }
}

function koto(t0, midi, vel = 0.22, pan = 0) { // Karplus-Strong plucked string
  const f = mtof(midi) * wob(t0), N = Math.max(2, Math.round(SR / f));
  const buf = new Float32Array(N); for (let i = 0; i < N; i++) buf[i] = rnd() * 2 - 1;
  const s0 = Math.floor(t0 * SR), n = Math.floor(3.2 * SR); let idx = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const v = buf[idx]; const nv = 0.5 * (v + last) * 0.996; last = v; buf[idx] = nv; idx = (idx + 1) % N;
    add(s0 + i, v * vel * Math.min(1, i / 40), pan);
  }
}

function bass(t0, midi, dur, vel = 0.32) {
  const f = mtof(midi), s0 = Math.floor(t0 * SR), n = Math.floor(dur * SR); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; ph += TAU * f / SR; const env = Math.min(1, t * 30) * Math.min(1, (dur - t) * 8) * (0.85 + 0.15 * Math.exp(-t * 3)); add(s0 + i, (Math.sin(ph) + 0.15 * Math.sin(2 * ph)) * env * vel); }
}

function kick(t0, vel = 0.55) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(0.5 * SR); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; ph += TAU * (48 + 90 * Math.exp(-t * 28)) / SR; add(s0 + i, Math.sin(ph) * Math.exp(-t * 7) * vel); }
}
function snare(t0, vel = 0.16) { // soft brushed snare: band-passed noise + body
  const s0 = Math.floor(t0 * SR), n = Math.floor(0.35 * SR); let y1 = 0, y2 = 0, x1 = 0, x2 = 0;
  const w = TAU * 1800 / SR, al = Math.sin(w) / 1.4, c = Math.cos(w);
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = rnd() * 2 - 1;
    const y = (al * x - al * x2 + 2 * c * y1 - (1 - al) * y2) / (1 + al); x2 = x1; x1 = x; y2 = y1; y1 = y;
    add(s0 + i, (y * 1.6 + Math.sin(TAU * 190 * t) * 0.4) * Math.exp(-t * 14) * vel, -0.1);
  }
}
function hat(t0, vel = 0.045, open = false) {
  const s0 = Math.floor(t0 * SR), n = Math.floor((open ? 0.3 : 0.07) * SR); let prev = 0;
  for (let i = 0; i < n; i++) { const t = i / SR, x = rnd() * 2 - 1; const hp = x - prev; prev = x; add(s0 + i, hp * Math.exp(-t * (open ? 10 : 55)) * vel, 0.25); }
}
function furin(t0) { // glassy wind-chime
  const s0 = Math.floor(t0 * SR), n = Math.floor(4 * SR), f = mtof(93 + Math.floor(rnd() * 3) * 2);
  for (let i = 0; i < n; i++) { const t = i / SR; const v = (Math.sin(TAU * f * t) + 0.4 * Math.sin(TAU * f * 2.76 * t) * Math.exp(-t * 3)) * Math.exp(-t * 1.1) * Math.min(1, t * 200); add(s0 + i, v * 0.035, 0.5); }
}

// Harmony: Dmaj9 – Bm9 – Gmaj7 – A7sus4 (8 bars × 4), with a softer B section
const CHORDS = [
  [50, [62, 66, 69, 73, 76]], [47, [62, 66, 69, 71, 74]], [43, [62, 66, 67, 71, 74]], [45, [64, 67, 69, 71, 74]],
  [50, [62, 66, 69, 73, 76]], [47, [62, 66, 69, 71, 74]], [40, [59, 62, 67, 71, 74]], [45, [61, 64, 67, 69, 73]],
];
const YO = [62, 64, 67, 69, 71, 74, 76, 79, 81]; // D E G A B (yo scale)

for (let bar = 0; bar < BARS; bar++) {
  const t = bar * BAR, [root, notes] = CHORDS[bar % 8], section = Math.floor(bar / 8);
  // chords: gentle arpeggiated spread
  notes.forEach((m, k) => rhodes(t + k * 0.035, m, BAR * 0.95, 0.075, (k / notes.length - 0.5) * 0.6));
  bass(t, root, BEAT * 2.6); bass(t + BEAT * 2.5, root + (bar % 2 ? 7 : 12), BEAT * 1.3, 0.22);
  // drums from section 1 onward (intro & outro are drumless for a calm loop point)
  if (section >= 1 && section <= 2 || (section === 3 && bar % 8 < 6)) {
    const sw = BEAT * 0.09; // swing
    kick(t); kick(t + BEAT * 2.5, 0.42); if (bar % 2) kick(t + BEAT * 3.5, 0.3);
    snare(t + BEAT); snare(t + BEAT * 3);
    for (let e = 0; e < 8; e++) hat(t + e * BEAT / 2 + (e % 2 ? sw : 0), e % 2 ? 0.03 : 0.045, e === 7 && bar % 4 === 3);
  }
  // koto melody: sparse phrases on the yo scale, call & response
  const density = section === 0 ? 0.35 : section === 3 ? 0.3 : 0.6;
  for (let s = 0; s < 8; s++) {
    if (rnd() > density) continue;
    const step = Math.floor(rnd() * YO.length * (s < 4 ? 0.7 : 1));
    koto(t + s * BEAT / 2 + (s % 2 ? BEAT * 0.09 : 0), YO[step] + (section === 2 && rnd() < 0.3 ? 12 : 0), 0.2, (rnd() - 0.5) * 0.7);
  }
  if (rnd() < 0.35) furin(t + rnd() * BAR);
}

// master: warm low-pass, vinyl crackle & hiss, gentle saturation, fade loop seam
let lpL = 0, lpR = 0; const a = 1 - Math.exp(-TAU * 3800 / SR);
for (let i = 0; i < LEN; i++) {
  const crackle = rnd() < 0.0006 ? (rnd() - 0.5) * 0.25 : 0, hiss = (rnd() - 0.5) * 0.006;
  lpL += a * (L[i] - lpL); lpR += a * (R[i] - lpR);
  L[i] = Math.tanh((lpL + crackle + hiss) * 1.3) * 0.8; R[i] = Math.tanh((lpR + crackle + hiss) * 1.3) * 0.8;
  const fade = Math.min(1, i / (SR * 2), (LEN - i) / (SR * 2));
  L[i] *= fade; R[i] *= fade;
}
const buf = Buffer.alloc(44 + LEN * 4);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + LEN * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
buf.write('data', 36); buf.writeUInt32LE(LEN * 4, 40);
let peak = 0; for (let i = 0; i < LEN; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = 0.9 / peak;
for (let i = 0; i < LEN; i++) { buf.writeInt16LE(Math.round(L[i] * g * 32767), 44 + i * 4); buf.writeInt16LE(Math.round(R[i] * g * 32767), 46 + i * 4); }
fs.mkdirSync('public/assets/audio/music', { recursive: true });
fs.writeFileSync('/tmp/everland_lofi.wav', buf);
execSync('ffmpeg -y -loglevel error -i /tmp/everland_lofi.wav -c:a libmp3lame -b:a 128k public/assets/audio/music/everland_lofi.mp3');
console.log('wrote public/assets/audio/music/everland_lofi.mp3', (fs.statSync('public/assets/audio/music/everland_lofi.mp3').size / 1e6).toFixed(2), 'MB,', (LEN / SR).toFixed(1), 's');
