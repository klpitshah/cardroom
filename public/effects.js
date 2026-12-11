// Sound effects, and confetti when a round goes your way.
//
//   ding()      it's your turn
//   claps()     the round went your way (shown with confetti()): in Declare, your declare won or
//               someone else's failed; in Kachuful, you made your bid exactly
//   fah()       the round went against you
//   clip(url)   a soundboard sound (an MP3 the admin added), played by someone in the room
//
// app.js decides which one each player hears (see cue() there, and each game's cheer()).
//
// The ding and the claps are made on the spot with the Web Audio API, so there are no files to load.
// The "fah" is a short recording, about 1.2 seconds (sounds/fah.mp3, "Fah" Scream from
// BigSoundBank.com, free to use under their CC0-style licence).
//
// Browsers only let a page make sound after you've tapped or typed on it, so sound starts working
// from your first tap anywhere on the page (choosing a game, joining, playing a card all count).
//
// Phones pause a page's sound when it goes to the background, and sometimes for a call or when the
// microphone starts. Sound picks up again when the page comes back, or at the latest on the next
// tap: a sound that was stopped for good is replaced by a fresh one. Sounds that can't play right
// then are skipped, rather than all playing late at once.

const KEY = 'cardroom.sound';
let ctx = null;
let noise = null; // a second of white noise, for the claps
let fahBuffer = null;
let fahLoading = null;

// Whether sounds are on. Kept in this browser; on unless you turn them off.
export const sound = {
  get on() {
    return localStorage.getItem(KEY) !== 'off';
  },
  set on(value) {
    localStorage.setItem(KEY, value ? 'on' : 'off');
  },
};

function unlock() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  // Closed, or interrupted by the phone (Safari): start a new one, which a tap is allowed to do.
  if (ctx && (ctx.state === 'closed' || ctx.state === 'interrupted')) {
    ctx.close?.().catch(() => {});
    ctx = null;
    noise = null;
  }
  ctx ??= new Ctx();
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  loadFah();
}
for (const type of ['pointerdown', 'keydown', 'touchend']) {
  addEventListener(type, unlock, { capture: true, passive: true });
}
// Back from the background: most browsers let a page that was already playing sound carry on.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
    ctx.resume().catch(() => {});
  }
});

// The audio context, if sounds are on and the page is allowed to play them right now.
function audio() {
  if (!sound.on || !ctx) return null;
  if (ctx.state === 'running') return ctx;
  if (ctx.state === 'closed') return null;
  ctx.resume().catch(() => {});
  // During a tap it is starting up this moment, so the sound plays now, not late.
  return navigator.userActivation?.isActive ? ctx : null;
}

function output(ac, volume) {
  const gain = ac.createGain();
  gain.gain.value = volume;
  gain.connect(ac.destination);
  return gain;
}

// ----- ding -----

// A small bell: a main tone with two quieter overtones, all fading out.
export function ding() {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime + 0.01;
  const out = output(ac, 0.22);
  for (const [freq, level, length] of [
    [1318.5, 1, 1.2],
    [2637, 0.35, 0.7],
    [3639, 0.12, 0.4],
  ]) {
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(level, t + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }
}

// ----- Pen Fight -----

let noiseFor = null; // the noise buffer is made per audio context

function noiseBuffer(ac) {
  if (noiseFor !== ac || !noise) {
    noise = whiteNoise(ac);
    noiseFor = ac;
  }
  return noise;
}

// A short burst of filtered noise plus a quick tone: the building block of the pen sounds.
function tap(ac, out, when, { freq, q, tone, wave = 'triangle', decay, level = 1 }) {
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac);
  const band = ac.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = freq;
  band.Q.value = q;
  const env = ac.createGain();
  env.gain.setValueAtTime(level, when);
  env.gain.exponentialRampToValueAtTime(0.0005, when + decay);
  src.connect(band).connect(env).connect(out);
  src.start(when, Math.random() * 0.8, decay + 0.05);
  if (tone) {
    const osc = ac.createOscillator();
    osc.type = wave;
    osc.frequency.value = tone;
    const g = ac.createGain();
    g.gain.setValueAtTime(level * 0.45, when);
    g.gain.exponentialRampToValueAtTime(0.0005, when + decay * 1.2);
    osc.connect(g).connect(out);
    osc.start(when);
    osc.stop(when + decay * 1.2 + 0.02);
  }
}

// Two things knocking together. strength: 0 to 1. kind: 'pen' (a plastic clack), 'soft' (an
// eraser) or 'metal' (the sharpener).
export function knock(strength = 0.5, kind = 'pen') {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime + 0.005;
  const out = output(ac, 0.06 + 0.42 * strength);
  if (kind === 'soft') tap(ac, out, t, { freq: 600, q: 1.2, tone: 180, wave: 'sine', decay: 0.07 });
  else if (kind === 'metal') tap(ac, out, t, { freq: 4200, q: 6, tone: 2900 + Math.random() * 300, wave: 'sine', decay: 0.12 });
  else tap(ac, out, t, { freq: 2400 + Math.random() * 1200, q: 3, tone: 1500 + Math.random() * 600, decay: 0.035 });
}

// A finger flicking a pen.
export function flickSound(power = 0.5) {
  const ac = audio();
  if (!ac) return;
  const out = output(ac, 0.15 + 0.3 * power);
  tap(ac, out, ac.currentTime + 0.005, { freq: 1800, q: 0.9, tone: 240, wave: 'sine', decay: 0.045 });
}

// A pen going over the edge and clattering on the floor a moment later.
export function dropSound() {
  const ac = audio();
  if (!ac) return;
  const out = output(ac, 0.35);
  const t = ac.currentTime + 0.32;
  tap(ac, out, t, { freq: 900, q: 1, tone: 110, wave: 'sine', decay: 0.12 });
  for (const [dt, level] of [[0.09, 0.6], [0.16, 0.35], [0.21, 0.18]]) {
    tap(ac, out, t + dt, { freq: 2600 + Math.random() * 900, q: 3, tone: 1300 + Math.random() * 500, decay: 0.03, level });
  }
}

// ----- claps -----

// A small crowd clapping: each person claps at their own pace, a little unevenly, and stops at
// their own moment near the end.
export function claps(seconds = 2.8) {
  const ac = audio();
  if (!ac) return;
  noise ??= whiteNoise(ac);
  const start = ac.currentTime + 0.03;
  const out = output(ac, 0.55);
  for (let person = 0; person < 14; person++) {
    const perSecond = 3.2 + Math.random() * 2.6;
    const tone = 800 + Math.random() * 1500; // bigger hands clap lower
    const pan = Math.random() * 1.6 - 0.8;
    const stop = seconds * (0.65 + Math.random() * 0.35);
    for (let t = Math.random() / perSecond; t < stop; t += (0.85 + Math.random() * 0.3) / perSecond) {
      const fade = 1 - (t / stop) ** 3;
      clap(ac, out, start + t, tone, (0.3 + Math.random() * 0.7) * fade, pan);
    }
  }
}

function clap(ac, out, when, tone, level, pan) {
  if (level <= 0.01) return;
  const src = ac.createBufferSource();
  src.buffer = noise;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = tone;
  filter.Q.value = 0.9;
  const env = ac.createGain();
  env.gain.setValueAtTime(0.0001, when);
  env.gain.exponentialRampToValueAtTime(level, when + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, when + 0.06 + Math.random() * 0.05);
  let node = src.connect(filter).connect(env);
  if (ac.createStereoPanner) {
    const panner = ac.createStereoPanner();
    panner.pan.value = pan;
    node = node.connect(panner);
  }
  node.connect(out);
  src.start(when, Math.random() * 0.8, 0.15);
}

function whiteNoise(ac) {
  const buffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

// ----- fah -----

function loadFah() {
  if (fahBuffer || fahLoading || !ctx) return fahLoading;
  fahLoading = fetch('/sounds/fah.mp3')
    .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('no sound'))))
    .then((bytes) => new Promise((resolve, reject) => ctx.decodeAudioData(bytes, resolve, reject)))
    .then((buffer) => (fahBuffer = buffer))
    .catch(() => {
      fahLoading = null;
    });
  return fahLoading;
}

export async function fah() {
  const ac = audio();
  if (!ac) return;
  await loadFah();
  if (!fahBuffer) return;
  const src = ac.createBufferSource();
  src.buffer = fahBuffer;
  src.connect(output(ac, 0.9));
  src.start();
}

// ----- soundboard -----

// Each sound is fetched and decoded once, the first time it's played (or the soundboard is opened).
const clips = new Map(); // url -> Promise of an AudioBuffer, or null if it couldn't be loaded
const playing = new Set();
const MAX_PLAYING = 3; // more at once than this and the oldest stops

function loadClip(url) {
  if (!ctx) return Promise.resolve(null);
  if (!clips.has(url)) {
    const loading = fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('no sound'))))
      .then((bytes) => new Promise((resolve, reject) => ctx.decodeAudioData(bytes, resolve, reject)))
      .catch(() => {
        clips.delete(url);
        return null;
      });
    clips.set(url, loading);
  }
  return clips.get(url);
}

// Gets sounds ready to play at once (when the soundboard opens).
export function preloadClips(urls) {
  for (const url of urls) loadClip(url);
}

// Plays a soundboard sound, if sounds are on. Returns whether it played.
export async function clip(url) {
  if (!audio()) return false;
  const buffer = await loadClip(url);
  const ac = audio(); // it may have stopped while the sound loaded
  if (!buffer || !ac) return false;
  const src = ac.createBufferSource();
  src.buffer = buffer;
  src.connect(output(ac, 0.8));
  playing.add(src);
  src.onended = () => playing.delete(src);
  if (playing.size > MAX_PLAYING) {
    const oldest = playing.values().next().value;
    playing.delete(oldest);
    try {
      oldest.stop();
    } catch {}
  }
  src.start();
  return true;
}

// Stops every soundboard sound playing now.
export function stopClips() {
  for (const src of playing) {
    try {
      src.stop();
    } catch {}
  }
  playing.clear();
}

// ----- confetti -----

const COLORS = ['#d4a53c', '#f2c94c', '#2f6e54', '#4fb286', '#b0322e', '#e86aa6', '#3d7bd9', '#ffffff'];

// Two bursts of paper from the bottom corners that flutter down over a few seconds.
export function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const W = innerWidth;
  const H = innerHeight;
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);

  const GRAVITY = 1500; // px per second per second
  const pieces = Array.from({ length: Math.round(Math.min(220, 90 + W / 6)) }, (_, i) => {
    const left = i % 2 === 0;
    const rise = H * (0.45 + Math.random() * 0.5);
    return {
      x: left ? -8 : W + 8,
      y: H * (0.85 + Math.random() * 0.15),
      vx: (left ? 1 : -1) * W * (0.25 + Math.random() * 0.55),
      vy: -Math.sqrt(2 * GRAVITY * rise),
      w: 6 + Math.random() * 6,
      h: 9 + Math.random() * 9,
      angle: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 12,
      flip: Math.random() * Math.PI,
      flipSpeed: 6 + Math.random() * 8,
      sway: 20 + Math.random() * 40,
      color: COLORS[i % COLORS.length],
    };
  });

  const LIFE = 4.8; // seconds
  let last = performance.now();
  let age = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    age += dt;
    g.clearRect(0, 0, W, H);
    g.globalAlpha = age > LIFE - 1 ? Math.max(0, LIFE - age) : 1;
    for (const p of pieces) {
      p.vx *= Math.exp(-1.6 * dt);
      p.vy = Math.min(p.vy + GRAVITY * dt, 170); // paper falls slowly once it's up
      p.x += p.vx * dt + (p.vy > 0 ? Math.sin(age * 3 + p.flip) * p.sway * dt : 0);
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      p.flip += p.flipSpeed * dt;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.angle);
      g.scale(1, Math.cos(p.flip));
      g.fillStyle = p.color;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      g.restore();
    }
    if (age < LIFE) requestAnimationFrame(frame);
    else canvas.remove();
  }
  requestAnimationFrame(frame);
}
