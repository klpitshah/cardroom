// Pen Fight's screens: the desk (a canvas you flick your pen on), the pen picker, the round result,
// the rules and the flicks so far. app.js passes in the helpers it shares with every game.
//
// The server works out each flick (see penphysics.js) and sends where the pens ended up, along with
// the flick itself. Each page plays the flick back with the same physics, step by step in real time,
// so everyone watches the same thing happen; at the end the pens sit exactly where the server says.
//
// The page is drawn again (innerHTML) whenever anything changes, so the canvas is made once here and
// moved into each new copy of the page (see mounted).

import penfight, { DESK, PENS, PEN_IDS, COLORS } from './shared/penfight.js';
import { ITEMS, HZ, createSim, flick, step, pensOf, nearPen } from './shared/penphysics.js';
import { knock, flickSound, dropSound } from './effects.js';

// Floor shown around the desk, in desk units: a little at the sides (phones are narrow), more at
// the ends.
const MX = 12;
const MY = 22;
const VIEW_W = DESK.w + 2 * MX;
const VIEW_H = DESK.h + 2 * MY;
const MAX_PULL = 150; // pulling back this far (desk units) is a full-power flick
const MIN_POWER = 0.06;
const FALL_MS = 700;
const DROP_MS = 420;
const halfLen = (m) => PENS[m].len / 2 - PENS[m].r;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------- colours ----------

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// amt from -1 (black) to 1 (white).
function tint(hex, amt, alpha = 1) {
  const [r, g, b] = rgb(hex);
  const to = amt < 0 ? 0 : 255;
  const k = Math.abs(amt);
  const m = (c) => Math.round(c + (to - c) * k);
  return `rgba(${m(r)},${m(g)},${m(b)},${alpha})`;
}

// A round rod seen from above: dark at the edges, a shine near the top.
function rod(c, r, base, { shine = 0.5, edge = 0.45, alpha = 1 } = {}) {
  const g = c.createLinearGradient(0, -r, 0, r);
  g.addColorStop(0, tint(base, -edge, alpha));
  g.addColorStop(0.2, tint(base, 0, alpha));
  g.addColorStop(0.34, tint(base, shine, alpha));
  g.addColorStop(0.48, tint(base, 0, alpha));
  g.addColorStop(1, tint(base, -edge - 0.12, alpha));
  return g;
}

function capsulePath(c, h, r) {
  c.beginPath();
  c.moveTo(-h, -r);
  c.lineTo(h, -r);
  c.arc(h, 0, r, -Math.PI / 2, Math.PI / 2);
  c.lineTo(-h, r);
  c.arc(-h, 0, r, Math.PI / 2, (3 * Math.PI) / 2);
  c.closePath();
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function cone(c, x0, x1, r0, r1, fill) {
  c.beginPath();
  c.moveTo(x0, -r0);
  c.lineTo(x1, -r1);
  c.lineTo(x1, r1);
  c.lineTo(x0, r0);
  c.closePath();
  c.fillStyle = fill;
  c.fill();
}

// A body section with a rounded back end.
function backEnd(c, x0, x1, r, fill, round = r) {
  c.beginPath();
  c.moveTo(x1, -r);
  c.lineTo(x0 + round, -r);
  c.quadraticCurveTo(x0, -r, x0, -r + round);
  c.lineTo(x0, r - round);
  c.quadraticCurveTo(x0, r, x0 + round, r);
  c.lineTo(x1, r);
  c.closePath();
  c.fillStyle = fill;
  c.fill();
}

function strip(c, x0, x1, w, fill, edge) {
  roundRect(c, x0, -w / 2, x1 - x0, w, w / 2);
  c.fillStyle = fill;
  c.fill();
  if (edge) {
    c.strokeStyle = edge;
    c.lineWidth = 0.5;
    c.stroke();
  }
}

const METAL = (c, r) => rod(c, r, '#b9bec6', { shine: 0.75, edge: 0.4 });
const GOLD = (c, r) => rod(c, r, '#d1a23a', { shine: 0.6, edge: 0.45 });

// ---------- the pens ----------
// Each is drawn along the x axis, back end at -len/2 and tip at +len/2, in desk units.

const DRAW = {
  pencil(c) {
    const b = -75;
    const r = 5;
    backEnd(c, b, b + 9, r, rod(c, r, '#ee8aa2', { shine: 0.3 }), 2.5); // eraser
    c.fillStyle = rod(c, r + 0.4, '#c9c3b1', { shine: 0.7 });
    c.fillRect(b + 8, -r - 0.4, 10, 2 * r + 0.8); // metal ferrule
    c.strokeStyle = 'rgba(90,80,60,.45)';
    c.lineWidth = 0.6;
    for (const x of [b + 11, b + 14.5]) {
      c.beginPath();
      c.moveTo(x, -r - 0.4);
      c.lineTo(x, r + 0.4);
      c.stroke();
    }
    cone(c, 46, 69, r, 1.5, rod(c, r, '#ecc58f', { shine: 0.3, edge: 0.25 })); // sharpened wood
    cone(c, 68.6, 75, 1.65, 0.2, '#3b3b40'); // lead
    // Six-sided yellow body: three flat faces show from above.
    const g = c.createLinearGradient(0, -r, 0, r);
    g.addColorStop(0, '#b78300');
    g.addColorStop(0.32, '#e3a900');
    g.addColorStop(0.33, '#ffda4f');
    g.addColorStop(0.64, '#f6c51e');
    g.addColorStop(0.65, '#d79f08');
    g.addColorStop(1, '#966800');
    c.fillStyle = g;
    c.fillRect(b + 18, -r, 46 - (b + 18), 2 * r);
    c.fillStyle = '#f2c11b';
    for (const y of [-3.3, 0, 3.3]) {
      c.beginPath();
      c.arc(46, y, 1.7, -Math.PI / 2, Math.PI / 2);
      c.fill();
    }
    c.fillStyle = 'rgba(40,30,0,.55)';
    c.font = 'bold 4.2px sans-serif';
    c.textBaseline = 'middle';
    c.fillText('HB', 24, 0.3);
  },

  ballpoint(c) {
    const b = -70;
    const r = 5.5;
    c.fillStyle = '#2557cf';
    c.fillRect(b + 30, -1.3, 78, 2.6); // the ink tube, seen through the barrel
    cone(c, b + 33, 42, r, r, rod(c, r, '#dfe8f0', { shine: 0.7, edge: 0.3, alpha: 0.72 })); // clear barrel
    c.strokeStyle = 'rgba(255,255,255,.7)';
    c.lineWidth = 0.6;
    c.beginPath();
    c.moveTo(b + 34, -2.1);
    c.lineTo(41, -2.1);
    c.stroke();
    cone(c, 42, 62, r, 2.1, rod(c, r, '#dfe8f0', { shine: 0.6, edge: 0.3, alpha: 0.8 }));
    cone(c, 61.5, 70, 2.1, 0.5, METAL(c, 2.1)); // metal tip
    backEnd(c, b, b + 34, r + 0.3, rod(c, r + 0.3, '#2356cc', { shine: 0.45 }), 3); // cap on the back
    strip(c, b + 4, b + 30, 2.6, rod(c, 1.3, '#4f7fe6', { shine: 0.5 }), 'rgba(10,30,90,.5)'); // its clip
  },

  gel(c) {
    const b = -70;
    const r = 6.5;
    backEnd(c, b, 24, r, rod(c, r, '#2a2e37', { shine: 0.42, edge: 0.5 }), 4);
    c.fillStyle = rod(c, r, '#18b0a0', { shine: 0.45 });
    c.fillRect(20, -r, 4, 2 * r); // a coloured ring
    c.fillStyle = rod(c, r, '#3c414b', { shine: 0.2, edge: 0.4 });
    c.fillRect(24, -r, 22, 2 * r); // rubber grip
    c.fillStyle = 'rgba(120,128,140,.55)';
    for (let x = 26; x < 45; x += 3) for (const y of [-3.6, 0, 3.6]) c.fillRect(x + (y === 0 ? 1.5 : 0), y - 0.6, 1.2, 1.2);
    cone(c, 46, 63, 5.4, 1.8, rod(c, 5.4, '#1f6d66', { shine: 0.4, alpha: 0.95 }));
    cone(c, 62.5, 70, 1.8, 0.5, METAL(c, 1.8));
    strip(c, b + 6, b + 36, 3, METAL(c, 1.5), 'rgba(40,40,50,.5)'); // clip
    c.beginPath();
    c.arc(b + 34.5, 0, 1.9, 0, Math.PI * 2);
    c.fillStyle = METAL(c, 1.9);
    c.fill();
  },

  highlighter(c) {
    const b = -58;
    const r = 9;
    backEnd(c, b, 22, r, rod(c, r, '#e7f43c', { shine: 0.55, edge: 0.3 }), 4);
    c.fillStyle = 'rgba(255,255,255,.85)';
    roundRect(c, -44, -4.5, 32, 9, 1.5); // label
    c.fill();
    c.fillStyle = 'rgba(60,60,60,.6)';
    c.fillRect(-41, -2.4, 22, 1.2);
    c.fillRect(-41, 0.6, 14, 1);
    c.fillStyle = 'rgba(0,0,0,.18)';
    c.fillRect(21.5, -r, 1.2, 2 * r);
    c.save();
    c.scale(-1, 1);
    backEnd(c, -58, -22.6, r, rod(c, r, '#cfe024', { shine: 0.5, edge: 0.35, alpha: 0.96 }), 5); // cap
    c.restore();
    strip(c, 26, 50, 3.2, rod(c, 1.6, '#f6fb9a', { shine: 0.3 }), 'rgba(120,130,0,.45)');
  },

  fountain(c) {
    const b = -68;
    const r = 7;
    // Gold nib, then the black section, then the lacquered barrel.
    const g = c.createLinearGradient(0, -5, 0, 5);
    g.addColorStop(0, '#9c7417');
    g.addColorStop(0.35, '#f3d27a');
    g.addColorStop(0.55, '#d4a53c');
    g.addColorStop(1, '#8a6510');
    c.beginPath();
    c.moveTo(39, -5);
    c.quadraticCurveTo(58, -4.6, 68, 0);
    c.quadraticCurveTo(58, 4.6, 39, 5);
    c.closePath();
    c.fillStyle = g;
    c.fill();
    c.strokeStyle = 'rgba(60,40,0,.8)';
    c.lineWidth = 0.6;
    c.beginPath();
    c.moveTo(52, 0);
    c.lineTo(68, 0);
    c.stroke();
    c.beginPath();
    c.arc(51, 0, 1.1, 0, Math.PI * 2);
    c.fillStyle = '#3a2a00';
    c.fill();
    cone(c, 20, 40, 6.4, 5.4, rod(c, 6.4, '#1b1b1d', { shine: 0.35 }));
    backEnd(c, b, 20, r, rod(c, r, '#7a1022', { shine: 0.55, edge: 0.5 }), 4);
    backEnd(c, b, b + 6, r, GOLD(c, r), 4); // end cap
    for (const [x, w] of [[b + 6, 1.4], [15, 4]]) {
      c.fillStyle = GOLD(c, r);
      c.fillRect(x, -r, w, 2 * r);
    }
    strip(c, b + 9, b + 38, 3, GOLD(c, 1.5), 'rgba(90,60,0,.5)'); // clip
    c.beginPath();
    c.arc(b + 36.5, 0, 2, 0, Math.PI * 2);
    c.fillStyle = GOLD(c, 2);
    c.fill();
  },

  clicker(c) {
    const b = -69;
    const r = 8;
    cone(c, 44, 63, r, 2.6, rod(c, r, '#f2f4f7', { shine: 0.7, edge: 0.3 }));
    cone(c, 62.5, 69, 2.6, 0.6, METAL(c, 2.6));
    cone(c, b + 15, 44, r, r, rod(c, r, '#f3f5f8', { shine: 0.75, edge: 0.28 }));
    backEnd(c, b, b + 16, r, rod(c, r, '#bcd3ef', { shine: 0.5, edge: 0.3, alpha: 0.95 }), 5);
    // The four colour sliders at the back.
    for (const [y, col] of [[-5.4, '#222'], [-1.8, '#e23b3b'], [1.8, '#2563eb'], [5.4, '#16a34a']]) {
      roundRect(c, b + 4, y - 1.4, 12, 2.8, 1.2);
      c.fillStyle = col;
      c.fill();
    }
    strip(c, b + 17, b + 42, 3.4, rod(c, 1.7, '#e3e8ee', { shine: 0.5 }), 'rgba(60,70,90,.5)'); // clip
  },
};

// Draws a pen (and its player's colour tape) with its middle at the origin, along the x axis.
function drawPenShape(c, model, color) {
  DRAW[model](c);
  if (!color) return;
  const r = PENS[model].r + 0.3;
  c.fillStyle = rod(c, r, color, { shine: 0.35, edge: 0.35 });
  c.fillRect(-4, -r, 12, 2 * r);
  c.fillStyle = 'rgba(255,255,255,.35)';
  c.fillRect(-4, -r, 0.8, 2 * r);
  c.fillRect(7.2, -r, 0.8, 2 * r);
}

// Small pictures of each pen for the picker and results (cached).
const thumbs = new Map();
function thumb(model, color = null) {
  const key = `${model}|${color}`;
  if (thumbs.has(key)) return thumbs.get(key);
  const scale = 2;
  const cv = document.createElement('canvas');
  cv.width = 160 * scale;
  cv.height = 26 * scale;
  const c = cv.getContext('2d');
  c.scale(scale, scale);
  c.translate(80, 13);
  c.save();
  c.translate(1.5, 2.5);
  capsulePath(c, PENS[model].len / 2 - PENS[model].r, PENS[model].r * 0.9);
  c.fillStyle = 'rgba(0,0,0,.18)';
  c.fill();
  c.restore();
  drawPenShape(c, model, color);
  const url = cv.toDataURL();
  thumbs.set(key, url);
  return url;
}

// ---------- the desk ----------

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HAND = '"Comic Sans MS", "Chalkboard SE", "Segoe Print", "Marker Felt", cursive';

// The floor, the desk and the doodles on it, in desk units (the context is already scaled).
function paintDesk(c, px) {
  const rand = rng(90210);
  const W = DESK.w;
  const H = DESK.h;
  // Floor: grey school vinyl tiles, out past the edges of the canvas.
  const F = 400;
  c.fillStyle = '#3a414c';
  c.fillRect(-F, -F, W + 2 * F, H + 2 * F);
  c.strokeStyle = 'rgba(0,0,0,.22)';
  c.lineWidth = 1;
  for (let x = -F; x < W + F; x += 64) {
    c.beginPath();
    c.moveTo(x, -F);
    c.lineTo(x, H + F);
    c.stroke();
  }
  for (let y = -F; y < H + F; y += 64) {
    c.beginPath();
    c.moveTo(-F, y);
    c.lineTo(W + F, y);
    c.stroke();
  }
  for (let i = 0; i < 2000; i++) {
    c.fillStyle = rand() < 0.5 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.14)';
    c.fillRect(-F / 2 + rand() * (W + F), -F / 2 + rand() * (H + F), 1.3, 1.3);
  }
  // The desk's shadow on the floor.
  c.save();
  c.shadowColor = 'rgba(0,0,0,.6)';
  c.shadowBlur = 16 * px;
  c.shadowOffsetY = 5 * px;
  roundRect(c, 0, 0, W, H, 9);
  c.fillStyle = '#b77f46';
  c.fill();
  c.restore();
  // Wood.
  c.save();
  roundRect(c, 0, 0, W, H, 9);
  c.clip();
  const g = c.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#c48b51');
  g.addColorStop(0.45, '#d4a065');
  g.addColorStop(1, '#c08548');
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);
  for (let i = 0; i < 120; i++) {
    const x0 = rand() * (W + 20) - 10;
    const a1 = 2 + rand() * 7;
    const f1 = 0.004 + rand() * 0.01;
    const p1 = rand() * 6.3;
    const a2 = rand() * 1.6;
    const f2 = 0.03 + rand() * 0.04;
    c.beginPath();
    for (let y = -6; y <= H + 6; y += 6) {
      const x = x0 + a1 * Math.sin(y * f1 + p1) + a2 * Math.sin(y * f2 + i);
      if (y === -6) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.strokeStyle = rand() < 0.72 ? `rgba(120,64,22,${0.05 + rand() * 0.13})` : `rgba(240,200,140,${0.06 + rand() * 0.12})`;
    c.lineWidth = 0.5 + rand() * 1.8;
    c.stroke();
  }
  for (const [kx, ky] of [[W * 0.74, H * 0.36], [W * 0.18, H * 0.63]]) {
    for (let k = 0; k < 5; k++) {
      c.beginPath();
      c.ellipse(kx, ky, 3 + k * 3, 8 + k * 7, 0, 0, Math.PI * 2);
      c.strokeStyle = `rgba(110,58,20,${0.3 - k * 0.05})`;
      c.lineWidth = 1.2;
      c.stroke();
    }
    c.beginPath();
    c.ellipse(kx, ky, 2.6, 6, 0, 0, Math.PI * 2);
    c.fillStyle = 'rgba(100,50,15,.45)';
    c.fill();
  }

  // What students left on it.
  const pencil = 'rgba(55,55,65,.42)';
  const ink = 'rgba(28,58,165,.42)';
  c.lineCap = 'round';
  c.lineJoin = 'round';
  // Noughts and crosses.
  c.save();
  c.translate(66, H - 72);
  c.rotate(-0.08);
  c.strokeStyle = pencil;
  c.lineWidth = 1.1;
  for (const v of [12, 24]) {
    c.beginPath();
    c.moveTo(v, 0);
    c.lineTo(v, 36);
    c.moveTo(0, v);
    c.lineTo(36, v);
    c.stroke();
  }
  for (const [x, y] of [[6, 6], [18, 18], [30, 30]]) {
    c.beginPath();
    c.moveTo(x - 3.5, y - 3.5);
    c.lineTo(x + 3.5, y + 3.5);
    c.moveTo(x + 3.5, y - 3.5);
    c.lineTo(x - 3.5, y + 3.5);
    c.stroke();
  }
  for (const [x, y] of [[30, 6], [6, 30]]) {
    c.beginPath();
    c.arc(x, y, 3.8, 0, Math.PI * 2);
    c.stroke();
  }
  c.strokeStyle = 'rgba(200,40,40,.45)';
  c.beginPath();
  c.moveTo(2, 2);
  c.lineTo(34, 34);
  c.stroke();
  c.restore();
  // A heart with initials.
  c.save();
  c.translate(W - 70, 78);
  c.rotate(0.12);
  c.strokeStyle = ink;
  c.lineWidth = 1.3;
  c.beginPath();
  c.moveTo(0, 12);
  c.bezierCurveTo(-26, -4, -12, -22, 0, -8);
  c.bezierCurveTo(12, -22, 26, -4, 0, 12);
  c.stroke();
  c.fillStyle = ink;
  c.font = `600 8.5px ${HAND}`;
  c.textAlign = 'center';
  c.fillText('A + R', 0, 1);
  c.restore();
  // A smiley.
  c.save();
  c.translate(W - 52, H - 128);
  c.strokeStyle = ink;
  c.lineWidth = 1.2;
  c.beginPath();
  c.arc(0, 0, 12, 0, Math.PI * 2);
  c.stroke();
  c.beginPath();
  c.arc(0, 1, 7, 0.25, Math.PI - 0.25);
  c.stroke();
  c.fillStyle = ink;
  c.fillRect(-5, -5, 2, 3);
  c.fillRect(3, -5, 2, 3);
  c.restore();
  // Things written in pencil.
  c.fillStyle = pencil;
  c.font = `500 11px ${HAND}`;
  c.save();
  c.translate(30, 64);
  c.rotate(-0.1);
  c.fillText('2B or not 2B?', 0, 0);
  c.restore();
  c.save();
  c.translate(W - 128, H / 2 + 92);
  c.rotate(0.07);
  c.font = `500 10px ${HAND}`;
  c.fillText('x² + y² = r²', 0, 0);
  c.restore();
  c.save();
  c.translate(W / 2 - 28, H - 22);
  c.font = `600 10px ${HAND}`;
  c.fillStyle = ink;
  c.fillText('maths = pain', 0, 0);
  c.restore();
  // A star.
  c.save();
  c.translate(34, H / 2 - 30);
  c.strokeStyle = ink;
  c.lineWidth = 1.1;
  c.beginPath();
  for (let i = 0; i <= 5; i++) {
    const a = -Math.PI / 2 + (i * 4 * Math.PI) / 5;
    if (i === 0) c.moveTo(Math.cos(a) * 10, Math.sin(a) * 10);
    else c.lineTo(Math.cos(a) * 10, Math.sin(a) * 10);
  }
  c.stroke();
  c.restore();
  // A coffee ring.
  c.strokeStyle = 'rgba(105,55,18,.22)';
  c.lineWidth = 3;
  c.beginPath();
  c.arc(W - 66, H - 44, 24, 0, Math.PI * 2);
  c.stroke();
  c.lineWidth = 1.4;
  c.beginPath();
  c.arc(W - 62, H - 46, 21, 0.6, 4.2);
  c.stroke();
  // Initials carved with a compass point: a dark groove with a light edge.
  c.save();
  c.translate(W / 2 - 18, 34);
  c.font = `700 15px Georgia, serif`;
  c.lineWidth = 1.2;
  c.strokeStyle = 'rgba(255,230,190,.35)';
  c.strokeText('S.K.', 0.8, 0.8);
  c.strokeStyle = 'rgba(80,40,12,.55)';
  c.strokeText('S.K.', 0, 0);
  c.restore();
  c.restore();

  // The desk's edge.
  roundRect(c, 1.5, 1.5, W - 3, H - 3, 8);
  c.strokeStyle = 'rgba(85,45,16,.55)';
  c.lineWidth = 3;
  c.stroke();
  roundRect(c, 4.5, 4.5, W - 9, H - 9, 6);
  c.strokeStyle = 'rgba(255,228,180,.32)';
  c.lineWidth = 1;
  c.stroke();
}

// Erasers and the sharpener.
function drawItem(c, it, i) {
  const spec = ITEMS[it.kind];
  const L = spec.h + spec.r;
  const r = spec.r;
  if (it.kind === 'sharpener') {
    roundRect(c, -L, -r, 2 * L, 2 * r, 3);
    const g = c.createLinearGradient(0, -r, 0, r);
    g.addColorStop(0, '#8d949e');
    g.addColorStop(0.3, '#e6e9ee');
    g.addColorStop(0.6, '#b5bbc4');
    g.addColorStop(1, '#6f7782');
    c.fillStyle = g;
    c.fill();
    c.fillStyle = 'rgba(70,76,86,.9)';
    c.fillRect(-L + 2, -r + 2, 9, 2 * r - 4); // blade
    c.beginPath();
    c.arc(-L + 6.5, 0, 1.4, 0, Math.PI * 2);
    c.fillStyle = '#c9ced6';
    c.fill();
    const h = c.createRadialGradient(4, 0, 1, 4, 0, 7);
    h.addColorStop(0, '#111');
    h.addColorStop(1, '#4a4f58');
    c.beginPath();
    c.arc(4, 0, 6.5, 0, Math.PI * 2);
    c.fillStyle = h;
    c.fill();
    return;
  }
  if (i % 2 === 0) {
    // A white eraser in a paper sleeve.
    roundRect(c, -L, -r, 2 * L, 2 * r, 5);
    c.fillStyle = rod(c, r, '#f3efe6', { shine: 0.4, edge: 0.18 });
    c.fill();
    c.fillStyle = rod(c, r + 0.3, '#2d66cc', { shine: 0.3, edge: 0.3 });
    c.fillRect(-8, -r - 0.3, 26, 2 * r + 0.6);
    c.fillStyle = 'rgba(255,255,255,.85)';
    c.fillRect(-4, -3, 18, 2);
    c.fillRect(-4, 1.5, 11, 1.4);
  } else {
    // A pink one with slanted ends.
    c.beginPath();
    c.moveTo(-L, r);
    c.lineTo(-L + 8, -r);
    c.lineTo(L, -r);
    c.lineTo(L - 8, r);
    c.closePath();
    c.fillStyle = rod(c, r, '#ee9db0', { shine: 0.3, edge: 0.25 });
    c.fill();
  }
}

// ---------- the page side ----------

export function penFightUI(kit) {
  const { esc, ui, send, render, avatarHTML, playerName, soundButtonHTML, sitOutLink, notDealtStatus, notDealtLine } = kit;

  const stage = document.createElement('div');
  stage.className = 'pf-stage';
  const canvas = document.createElement('canvas');
  canvas.className = 'pf-canvas';
  canvas.setAttribute('aria-label', 'The desk. On your turn, touch your pen, pull back and let go to flick it.');
  canvas.setAttribute('role', 'img');
  stage.append(canvas);
  const ctx = canvas.getContext('2d');
  const size = { w: 0, h: 0, dpr: 1, k: 1, ox: 0, oy: 0 };
  let deskArt = null;
  let deskKey = '';

  // What the desk shows right now.
  const show = {
    key: null, // `${code}:${deal}`: the round on the desk
    seq: 0, // the last flick played back (or skipped)
    table: null, // the latest table from the server: where everything ends up
    pens: [],
    items: [],
    colors: {},
    names: {},
    flip: false, // turned round so your pen starts near you
    replay: null, // { sim, t0, steps, by, last, fell: Set }
    falling: [],
    sparks: [],
    popups: [],
    shake: null,
    dropT0: 0,
    landed: new Set(),
  };
  let aim = null; // { id, s, cx, cy, fx, fy }: contact point on the pen, and the finger, in desk units
  let raf = 0;
  let lastKnock = 0;

  const room = () => (ui.room?.game === 'penfight' ? ui.room : null);
  const myPen = () => show.pens.find((p) => p.pid === room()?.you);

  function canAim() {
    const r = room();
    const pen = myPen();
    return !!(r && r.phase === 'playing' && r.table?.turn === r.you && pen && !pen.out && !show.replay && !ui.pending && !dropping(performance.now()));
  }
  const dropping = (now) => now - show.dropT0 < DROP_MS + 90 * show.pens.length;

  // ----- following the game -----

  function onState(state) {
    if (state.game !== 'penfight') return;
    if (state.phase !== 'roundEnd') pickerOpen = false;
    const t = state.phase === 'playing' ? state.table : state.phase === 'roundEnd' ? state.finalTable : null;
    show.names = Object.fromEntries(state.players.map((p) => [p.id, p.id === state.you ? 'You' : p.name]));
    if (!t) {
      show.key = null;
      show.replay = null;
      aim = null;
      return;
    }
    const key = `${state.code}:${state.deal}`;
    if (key !== show.key) {
      // A new round (or the page just opened): put the pens down.
      show.key = key;
      show.items = t.items;
      show.colors = t.colors;
      show.pens = t.pens.map((p) => ({ ...p }));
      show.seq = t.seq;
      show.replay = null;
      show.falling = [];
      show.popups = [];
      show.sparks = [];
      aim = null;
      const mine = t.pens.find((p) => p.pid === state.you);
      show.flip = !!mine && mine.y < DESK.h / 2;
      show.landed = new Set();
      show.dropT0 = t.seq === 0 ? performance.now() : 0;
    } else if (t.seq > show.seq && t.last?.seq === t.seq) {
      startReplay(t.last);
      show.seq = t.seq;
    }
    show.table = t;
    if (!show.replay) show.pens = t.pens.map((p) => ({ ...p }));
    kick();
  }

  function startReplay(last) {
    aim = null;
    const sim = createSim(last.start, show.items);
    flick(sim, { pid: last.by, s: last.s, dx: last.dx, dy: last.dy, p: last.p });
    show.replay = { sim, t0: performance.now(), steps: last.steps, by: last.by, last, fell: new Set() };
    show.pens = last.start.map((p) => ({ ...p }));
    flickSound(last.p);
  }

  function advance(now) {
    const rp = show.replay;
    if (!rp) return;
    const target = Math.min(rp.steps, Math.floor(((now - rp.t0) / 1000) * HZ));
    const quiet = target - rp.sim.steps > HZ / 2; // catching up after the page was hidden: no sounds
    let fell = false;
    while (rp.sim.steps < target) {
      for (const ev of step(rp.sim)) {
        if (ev.type === 'fall') {
          fell = true;
          rp.fell.add(ev.id);
          const b = rp.sim.pens.find((x) => x.id === ev.id);
          const pen = rp.last.start.find((p) => p.pid === ev.id);
          if (!quiet) {
            show.falling.push({ model: pen.model, pid: ev.id, x: b.x, y: b.y, ux: b.ux, uy: b.uy, vx: b.vx, vy: b.vy, w: b.w, t0: now });
            popup(b.x, b.y, ev.id === rp.by ? 'Oops!' : 'Off!', show.colors[ev.id], now);
            dropSound();
          }
        } else if (!quiet) {
          hit(ev, now);
        }
      }
    }
    show.pens = pensOf(rp.sim, rp.last.start);
    if (rp.sim.steps >= rp.steps) {
      show.replay = null;
      const end = show.table?.pens ?? show.pens;
      const off = end.find((p) => {
        const b = rp.sim.pens.find((x) => x.id === p.pid);
        return b && Math.abs(b.x - p.x) + Math.abs(b.y - p.y) > 0.01;
      });
      if (off) console.warn('Pen Fight: the replay ended somewhere else; using the server’s positions.');
      show.pens = end.map((p) => ({ ...p }));
      render(); // whose turn it is, who's off
    } else if (fell) {
      render();
    }
  }

  function hit(ev, now) {
    const item = ev.a.startsWith('item') ? ev.a : ev.b.startsWith('item') ? ev.b : null;
    const kind = item ? show.items[Number(item.slice(4))]?.kind : null;
    const strength = clamp(ev.j / 420, 0.05, 1);
    if (now - lastKnock > 28) {
      lastKnock = now;
      knock(strength, kind === 'eraser' ? 'soft' : kind === 'sharpener' ? 'metal' : 'pen');
    }
    if (ev.j > 110) {
      const n = 4 + Math.round(strength * 5);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        show.sparks.push({ x: ev.x, y: ev.y, dx: Math.cos(a), dy: Math.sin(a), len: 5 + strength * 12 * Math.random(), t0: now });
      }
    }
    if (ev.j > 420) show.shake = { t0: now, amp: Math.min(5, ev.j / 160) };
  }

  function popup(x, y, text, color, now) {
    show.popups.push({ x: clamp(x, 10, DESK.w - 10), y: clamp(y, 10, DESK.h - 10), text, color: color ?? '#333', t0: now });
  }

  // ----- drawing -----

  function resize() {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    if (w === size.w && h === size.h && dpr === size.dpr) return;
    const k = Math.min(w / VIEW_W, h / VIEW_H);
    Object.assign(size, { w, h, dpr, k, ox: (w - VIEW_W * k) / 2, oy: (h - VIEW_H * k) / 2 });
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    deskKey = '';
    draw(performance.now());
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  observer?.observe(stage);

  // Desk units to the canvas, turned round if this player's pen started at the top.
  function worldTransform(c) {
    const { dpr, k, ox, oy } = size;
    c.setTransform(dpr * k, 0, 0, dpr * k, dpr * (ox + MX * k), dpr * (oy + MY * k));
    if (show.flip) {
      c.translate(DESK.w, DESK.h);
      c.rotate(Math.PI);
    }
  }
  function toScreen(x, y) {
    const [wx, wy] = show.flip ? [DESK.w - x, DESK.h - y] : [x, y];
    return [size.ox + (MX + wx) * size.k, size.oy + (MY + wy) * size.k];
  }
  function toWorld(e) {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left - size.ox) / size.k - MX;
    const y = (e.clientY - rect.top - size.oy) / size.k - MY;
    return show.flip ? [DESK.w - x, DESK.h - y] : [x, y];
  }

  function ensureDesk() {
    const key = `${canvas.width}x${canvas.height}:${show.flip}`;
    if (key === deskKey && deskArt) return;
    deskKey = key;
    deskArt ??= document.createElement('canvas');
    deskArt.width = canvas.width;
    deskArt.height = canvas.height;
    const c = deskArt.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, deskArt.width, deskArt.height);
    worldTransform(c);
    paintDesk(c, size.dpr * size.k);
  }

  // Shadows fall down and to the right on screen, whichever way the desk is turned.
  function shadowOffset(dist) {
    const d = dist / size.k;
    return show.flip ? [-0.6 * d, -d] : [0.6 * d, d];
  }

  function placePen(c, p, scale = 1) {
    c.translate(p.x, p.y);
    c.transform(p.ux * scale, p.uy * scale, -p.uy * scale, p.ux * scale, 0, 0);
    // Keep the shine on the side nearer the top of the screen.
    const up = show.flip ? -p.ux : p.ux;
    if (up < 0) c.scale(1, -1);
  }

  function drawPen(c, p, { scale = 1, alpha = 1, lift = 3 } = {}) {
    const spec = PENS[p.model];
    const h = halfLen(p.model);
    c.save();
    c.globalAlpha = alpha;
    const [sx, sy] = shadowOffset(lift);
    c.save();
    c.translate(sx, sy);
    placePen(c, p, scale);
    capsulePath(c, h, spec.r * 0.92);
    c.fillStyle = 'rgba(30,15,0,.28)';
    c.fill();
    c.restore();
    placePen(c, p, scale);
    drawPenShape(c, p.model, show.colors[p.pid]);
    c.restore();
  }

  function draw(now) {
    if (!size.w) return;
    ensureDesk();
    const c = ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    let shx = 0;
    let shy = 0;
    if (show.shake) {
      const age = (now - show.shake.t0) / 220;
      if (age >= 1) show.shake = null;
      else {
        const a = show.shake.amp * (1 - age) * size.dpr;
        shx = (Math.random() - 0.5) * 2 * a;
        shy = (Math.random() - 0.5) * 2 * a;
      }
    }
    c.drawImage(deskArt, shx, shy);
    worldTransform(c);
    if (shx || shy) {
      c.setTransform(1, 0, 0, 1, shx, shy);
      c.transform(...worldMatrix());
    }

    // Erasers and the sharpener.
    show.items.forEach((it, i) => {
      const [sx, sy] = shadowOffset(2.5);
      c.save();
      c.translate(it.x + sx, it.y + sy);
      c.transform(it.ux, it.uy, -it.uy, it.ux, 0, 0);
      const spec = ITEMS[it.kind];
      capsulePath(c, spec.h, spec.r);
      c.fillStyle = 'rgba(30,15,0,.3)';
      c.fill();
      c.restore();
      c.save();
      c.translate(it.x, it.y);
      c.transform(it.ux, it.uy, -it.uy, it.ux, 0, 0);
      drawItem(c, it, i);
      c.restore();
    });

    const r = room();
    const turn = show.replay || !r || r.phase !== 'playing' ? null : r.table?.turn;
    const live = show.pens.filter((p) => !p.out);

    // Whose turn: a glow round their pen (pulsing on your own turn).
    const tp = live.find((p) => p.pid === turn);
    if (tp && !dropping(now)) {
      const mine = tp.pid === r.you;
      c.save();
      placePen(c, tp);
      capsulePath(c, halfLen(tp.model), PENS[tp.model].r + 3.5 / size.k);
      c.strokeStyle = show.colors[tp.pid];
      c.globalAlpha = mine ? 0.45 + 0.4 * Math.sin(now / 160) : 0.55;
      c.lineWidth = 3 / size.k;
      c.stroke();
      c.restore();
    }

    // The pens, dropping onto the desk at the start of a round.
    live.forEach((p, i) => {
      const t = clamp((now - show.dropT0 - i * 90) / DROP_MS, 0, 1);
      if (t >= 1 && show.dropT0 && !show.landed.has(p.pid)) {
        show.landed.add(p.pid);
        knock(0.3, 'pen');
      }
      if (t <= 0) return;
      const e = 1 - (1 - t) * (1 - t);
      drawPen(c, p, { scale: 1 + 0.5 * (1 - e), alpha: Math.min(1, t * 2.5), lift: 3 + 16 * (1 - e) });
    });

    // Pens falling off the edge, shrinking as they drop to the floor.
    show.falling = show.falling.filter((f) => now - f.t0 < FALL_MS);
    for (const f of show.falling) {
      const age = (now - f.t0) / FALL_MS;
      const dt = (age * FALL_MS) / 1000;
      const turnBy = f.w * dt;
      const p = { pid: f.pid, model: f.model, x: f.x + f.vx * dt * (1 - age / 2), y: f.y + f.vy * dt * (1 - age / 2), ux: f.ux * Math.cos(turnBy) - f.uy * Math.sin(turnBy), uy: f.ux * Math.sin(turnBy) + f.uy * Math.cos(turnBy) };
      drawPen(c, p, { scale: 1 - 0.42 * age * age, alpha: 1 - age * age, lift: 3 + 10 * age });
    }

    // Sparks where things hit.
    show.sparks = show.sparks.filter((s) => now - s.t0 < 260);
    for (const s of show.sparks) {
      const age = (now - s.t0) / 260;
      c.strokeStyle = `rgba(255,${230 - age * 60},${150 - age * 100},${1 - age})`;
      c.lineWidth = 1.6 / size.k;
      c.beginPath();
      c.moveTo(s.x + s.dx * s.len * age * 0.6, s.y + s.dy * s.len * age * 0.6);
      c.lineTo(s.x + s.dx * s.len * (0.3 + age), s.y + s.dy * s.len * (0.3 + age));
      c.stroke();
    }

    if (aim) drawAim(c);

    // Screen-space things: names and pop-ups stay upright.
    c.setTransform(size.dpr, 0, 0, size.dpr, shx, shy);
    if (!dropping(now)) {
      for (const p of live) {
        const [x, y] = toScreen(p.x, p.y);
        label(c, show.names[p.pid] ?? '?', show.colors[p.pid], x, y - PENS[p.model].r * size.k - 13, p.pid === turn);
      }
    }
    show.popups = show.popups.filter((p) => now - p.t0 < 1100);
    for (const p of show.popups) {
      const age = (now - p.t0) / 1100;
      const [sx, y] = toScreen(p.x, p.y);
      const x = clamp(sx, 46, size.w - 46); // keep the words on screen
      c.save();
      c.globalAlpha = 1 - age * age;
      c.font = `800 ${18 + 6 * Math.min(1, age * 4)}px ${HAND}`;
      c.textAlign = 'center';
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(255,255,255,.9)';
      c.strokeText(p.text, x, y - 28 * age);
      c.fillStyle = p.color;
      c.fillText(p.text, x, y - 28 * age);
      c.restore();
    }
    if (aim) drawPower(c);
  }

  // The world transform as a matrix, for the screen shake.
  function worldMatrix() {
    const { dpr, k, ox, oy } = size;
    const s = dpr * k;
    const tx = dpr * (ox + MX * k);
    const ty = dpr * (oy + MY * k);
    return show.flip ? [-s, 0, 0, -s, tx + s * DESK.w, ty + s * DESK.h] : [s, 0, 0, s, tx, ty];
  }

  function label(c, text, color, x, y, bold) {
    c.font = `${bold ? 700 : 600} 11px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`;
    const w = c.measureText(text).width + 12;
    const left = clamp(x - w / 2, 2, size.w - w - 2);
    const top = clamp(y - 9, 2, size.h - 20);
    roundRect(c, left, top, w, 17, 8.5);
    c.fillStyle = color ?? '#444';
    c.globalAlpha = bold ? 0.95 : 0.8;
    c.fill();
    c.globalAlpha = 1;
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, left + w / 2, top + 9);
  }

  function aimVector() {
    const dx = aim.cx - aim.fx;
    const dy = aim.cy - aim.fy;
    const len = Math.sqrt(dx * dx + dy * dy);
    return { dx: len ? dx / len : 0, dy: len ? dy / len : 0, p: Math.min(1, len / MAX_PULL) };
  }

  const powerColor = (p) => (p < 0.4 ? '#36c46b' : p < 0.75 ? '#f0b429' : '#ef4b4b');

  function drawAim(c) {
    const { dx, dy, p } = aimVector();
    const color = powerColor(p);
    // The rubber band, back to your finger.
    c.save();
    c.setLineDash([4 / size.k, 4 / size.k]);
    c.strokeStyle = 'rgba(255,255,255,.75)';
    c.lineWidth = 2 / size.k;
    c.beginPath();
    c.moveTo(aim.cx, aim.cy);
    c.lineTo(aim.fx, aim.fy);
    c.stroke();
    c.restore();
    if (p >= MIN_POWER) {
      const len = 24 + p * 120;
      const ex = aim.cx + dx * len;
      const ey = aim.cy + dy * len;
      const head = 11;
      const arrow = () => {
        c.beginPath();
        c.moveTo(aim.cx, aim.cy);
        c.lineTo(ex - dx * head * 0.6, ey - dy * head * 0.6);
        c.stroke();
        c.beginPath();
        c.moveTo(ex, ey);
        c.lineTo(ex - dx * head - dy * head * 0.6, ey - dy * head + dx * head * 0.6);
        c.lineTo(ex - dx * head + dy * head * 0.6, ey - dy * head - dx * head * 0.6);
        c.closePath();
        c.fill();
      };
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(255,255,255,.95)';
      c.fillStyle = 'rgba(255,255,255,.95)';
      c.lineWidth = 8 / size.k;
      arrow();
      c.stroke();
      c.strokeStyle = color;
      c.fillStyle = color;
      c.lineWidth = 4.5 / size.k;
      arrow();
      // Hitting near an end spins the pen: show which way.
      const pen = myPen();
      if (pen && Math.abs(aim.s) > 0.25) {
        const spin = Math.sign(pen.ux * aim.s * dy - pen.uy * aim.s * dx);
        const rad = halfLen(pen.model) * 0.62;
        const base = Math.atan2(pen.uy * aim.s, pen.ux * aim.s);
        const a0 = base + spin * 0.35;
        const a1 = base + spin * (0.35 + 0.9 + 0.6 * Math.abs(aim.s));
        c.strokeStyle = 'rgba(255,255,255,.9)';
        c.lineWidth = 2.2 / size.k;
        c.beginPath();
        c.arc(pen.x, pen.y, rad, a0, a1, spin < 0);
        c.stroke();
        const tx = pen.x + Math.cos(a1) * rad;
        const ty = pen.y + Math.sin(a1) * rad;
        const ta = a1 + (spin * Math.PI) / 2;
        c.fillStyle = 'rgba(255,255,255,.9)';
        c.beginPath();
        c.moveTo(tx + Math.cos(ta) * 6, ty + Math.sin(ta) * 6);
        c.lineTo(tx + Math.cos(ta + 2.5) * 5, ty + Math.sin(ta + 2.5) * 5);
        c.lineTo(tx + Math.cos(ta - 2.5) * 5, ty + Math.sin(ta - 2.5) * 5);
        c.closePath();
        c.fill();
      }
    }
    // Where you touched the pen.
    c.beginPath();
    c.arc(aim.cx, aim.cy, 3.2, 0, Math.PI * 2);
    c.fillStyle = '#fff';
    c.fill();
    c.lineWidth = 1.5 / size.k;
    c.strokeStyle = show.colors[room()?.you] ?? '#333';
    c.stroke();
  }

  function drawPower(c) {
    const { dx, dy, p } = aimVector();
    if (p < MIN_POWER) return;
    const len = 24 + p * 120 + 16;
    const [x, y] = toScreen(aim.cx + dx * len, aim.cy + dy * len);
    const text = `${Math.round(p * 100)}%`;
    c.font = `800 13px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineWidth = 3.5;
    c.strokeStyle = 'rgba(0,0,0,.55)';
    const px = clamp(x, 18, size.w - 18);
    const py = clamp(y, 12, size.h - 12);
    c.strokeText(text, px, py);
    c.fillStyle = '#fff';
    c.fillText(text, px, py);
  }

  // ----- the animation loop: runs while something moves -----

  function busy(now) {
    return !!(show.replay || show.falling.length || show.sparks.length || show.popups.length || show.shake || aim || dropping(now) || canAim());
  }
  function frame(now) {
    raf = 0;
    if (!stage.isConnected) return;
    advance(now);
    draw(now);
    // (Drawing the page again from advance() may already have asked for the next frame.)
    if (busy(now) && !raf) raf = requestAnimationFrame(frame);
  }
  function kick() {
    if (!raf && stage.isConnected) raf = requestAnimationFrame(frame);
  }

  // ----- flicking -----

  let hintAt = 0;
  function hint(text) {
    const now = performance.now();
    const pen = myPen();
    if (!pen || now - hintAt < 1500) return;
    hintAt = now;
    popup(pen.x, pen.y, text, '#2b2b2b', now);
    kick();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (aim) return;
    if (!canAim()) {
      const r = room();
      if (r?.phase === 'playing' && r.table?.turn === r.you && show.replay) hint('Wait…');
      return;
    }
    const pen = myPen();
    const [x, y] = toWorld(e);
    const near = nearPen(pen, x, y);
    if (near.dist > PENS[pen.model].r + 36 / size.k) {
      hint('Drag from your pen');
      return;
    }
    e.preventDefault();
    const h = halfLen(pen.model);
    aim = { id: e.pointerId, s: near.s, cx: pen.x + pen.ux * near.s * h, cy: pen.y + pen.uy * near.s * h, fx: x, fy: y };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    kick();
  });
  // On the window, so the drag carries on when the page is drawn again mid-drag.
  addEventListener('pointermove', (e) => {
    if (!aim || e.pointerId !== aim.id) return;
    [aim.fx, aim.fy] = toWorld(e);
    kick();
  });
  addEventListener('pointerup', (e) => {
    if (!aim || e.pointerId !== aim.id) return;
    const { dx, dy, p } = aimVector();
    const s = aim.s;
    aim = null;
    kick();
    if (p < MIN_POWER) return hint('Pull back further');
    if (!canAim()) return;
    if (send({ t: 'act', action: { type: 'flick', s, dx, dy, p } })) {
      ui.pending = true;
      render();
    }
  });
  addEventListener('pointercancel', (e) => {
    if (aim && e.pointerId === aim.id) {
      aim = null;
      kick();
    }
  });

  // Puts the canvas into the page that was just drawn.
  function mounted() {
    const slot = document.querySelector('[data-pf-stage]');
    if (!slot) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      return;
    }
    const bar = document.querySelector('.bar');
    if (bar) document.documentElement.style.setProperty('--bar-h', `${bar.offsetHeight}px`);
    slot.append(stage);
    resize();
    kick();
  }

  // ----- the page around the desk -----

  // What the chips and status line show: as things stand on the desk (mid-flick, not the end result).
  function shownKos(t) {
    const kos = { ...t.kos };
    const rp = show.replay;
    if (rp) {
      const coming = rp.last.falls.filter((f) => f.pid !== rp.by && !rp.fell.has(f.pid)).length;
      kos[rp.by] = Math.max(0, (kos[rp.by] ?? 0) - coming);
    }
    return kos;
  }

  function chips(r, t, turn) {
    const kos = shownKos(t);
    return t.order
      .map((pid) => {
        const pen = show.pens.find((p) => p.pid === pid) ?? t.pens.find((p) => p.pid === pid);
        const off = !pen || pen.out;
        const n = kos[pid] ?? 0;
        const away = r.players.find((p) => p.id === pid)?.online === false;
        return `
        <li class="pf-chip ${pid === turn ? 'turn' : ''} ${off ? 'off' : ''} ${pid === r.you ? 'pf-mine' : ''}" style="--pc:${t.colors[pid]}">
          <span class="pf-dot" aria-hidden="true"></span>
          <span class="pf-chip-name">${esc(pid === r.you ? 'You' : playerName(r, pid))}</span>
          ${n ? `<span class="pf-ko" title="Pens knocked off this round">${n} KO</span>` : ''}
          ${off ? '<span class="pf-off">off</span>' : away ? '<span class="pf-away">away</span>' : ''}
        </li>`;
      })
      .join('');
  }

  function table(r) {
    const t = r.table;
    const me = r.you;
    const over = t.turn == null; // the last flick of a round, before the result
    const replaying = !!show.replay;
    const turn = over || replaying ? null : t.turn;
    const dealt = t.order.includes(me);
    const pen = show.pens.find((p) => p.pid === me);
    const name = (id) => esc(id === me ? 'You' : playerName(r, id));
    let status;
    if (!dealt) status = notDealtStatus(r);
    else if (replaying) status = `${name(show.replay.by)} flicked…`;
    else if (over) status = 'Round over';
    else if (pen?.out) status = `Your pen is off the desk. ${turn ? `${name(turn)}’s turn.` : ''}`;
    else if (turn === me) status = `<strong>Your turn.</strong> Touch your pen, pull back, let go.`;
    else status = `<span class="pulse"></span>${name(turn)}’s turn`;
    const score = r.players.find((p) => p.id === me)?.score ?? 0;
    return `
    <section class="pf ${turn === me ? 'my-turn' : ''}">
      <ol class="pf-chips" aria-label="Players, in turn order">${chips(r, t, turn)}</ol>
      <div class="pf-slot" data-pf-stage></div>
      <div class="pf-foot">
        ${soundButtonHTML()}
        <p class="status">${status}</p>
        ${dealt ? `<span class="muted small pf-total">Total ${score}${sitOutLink(r)}</span>` : ''}
      </div>
      ${notDealtLine(r, t)}
    </section>`;
  }

  // ----- choosing a pen -----

  const statBar = (label, v) => `<span class="pf-stat"><span>${label}</span><i style="--v:${clamp(v, 0.08, 1).toFixed(2)}"></i></span>`;

  function pickerHTML(r) {
    const mine = r.players.find((p) => p.id === r.you)?.pick ?? null;
    const cards = PEN_IDS.map((id) => {
      const s = PENS[id];
      const sel = id === mine;
      return `
        <button class="pf-pen ${sel ? 'sel' : ''}" data-action="pf-pick" data-pen="${id}" role="radio" aria-checked="${sel}">
          <span class="pf-pen-pic"><img src="${thumb(id)}" alt="" width="160" height="26"></span>
          <b>${esc(s.name)}</b>
          <span class="pf-stats">
            ${statBar('Weight', (s.mass - 0.5) / 1.4)}${statBar('Grip', (s.grip - 0.18) / 0.3)}${statBar('Bounce', s.bounce)}
          </span>
          <span class="muted small">${esc(s.blurb)}</span>
        </button>`;
    }).join('');
    return `<div class="pf-pens" role="radiogroup" aria-label="Your pen">${cards}</div>`;
  }

  function lobby(r) {
    if (meOut(r)) return '';
    const mine = r.players.find((p) => p.id === r.you)?.pick;
    return `
    <div class="panel pf-picker">
      <h3>Your pen <span class="muted">${mine ? esc(PENS[mine].name) : 'not picked yet'}</span></h3>
      ${pickerHTML(r)}
      <p class="muted small">${mine ? 'Heavier pens are harder to knock off, but don’t go as far.' : 'Pick one, or you’ll get a pen nobody else has.'}</p>
    </div>`;
  }
  const meOut = (r) => !r.players.some((p) => p.id === r.you);

  // After a round: change pens for the next one. Stays open after picking (the page is drawn again).
  let pickerOpen = false;
  function between(r) {
    if (r.lastRound) return '';
    const mine = r.players.find((p) => p.id === r.you)?.pick;
    const used = r.result?.pens?.[r.you];
    const now = mine ?? used;
    return `<details class="panel between pf-change" ${pickerOpen ? 'open' : ''}><summary>Change your pen${now ? ` (${esc(PENS[now].name)})` : ''}</summary>${pickerHTML(r)}</details>`;
  }

  // A small picture of the pen someone picked, beside their name in the lobby.
  function playerTag(r, p) {
    return p.pick ? `<img class="pf-tag" src="${thumb(p.pick)}" alt="${esc(PENS[p.pick].name)}" title="${esc(PENS[p.pick].name)}">` : '';
  }

  // ----- the end of a round -----

  function result(r) {
    const res = r.result;
    const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));
    const name = (id) => (id === r.you ? 'You' : playerName(r, id));
    const roundLabel = `Round ${res.no}${r.rounds ? ` of ${r.rounds}` : ''}`;
    const title = !res.winner
      ? 'Every pen fell off'
      : res.winner === r.you
        ? `Your ${PENS[res.pens[res.winner]].name.toLowerCase()} is the last pen on the desk`
        : `${name(res.winner)}’s ${PENS[res.pens[res.winner]].name.toLowerCase()} is the last pen on the desk`;
    const head = `<p class="eyebrow">${esc(roundLabel)} · ${res.shots} flick${res.shots === 1 ? '' : 's'}</p><h2>${esc(title)}</h2>`;
    const ids = [...res.order].sort((a, b) => res.points[b] - res.points[a] || (byId[b]?.score ?? 0) - (byId[a]?.score ?? 0));
    const rows = ids
      .map((id) => {
        const model = res.pens[id];
        return `
        <li class="result-row pf-row ${id === r.you ? 'is-you' : ''}">
          <div class="result-who">${avatarHTML(r, byId[id])}<span>${esc(name(id))}</span>${id === res.winner ? '<span class="tag good">last pen</span>' : ''}</div>
          <div class="pf-result-pen">${model ? `<img src="${thumb(model, res.colors?.[id])}" alt=""><span class="muted small">${esc(PENS[model].name)}</span>` : ''}</div>
          <div class="result-num"><span class="muted small">KOs</span>${res.kos[id] ?? 0}</div>
          <div class="result-num"><span class="muted small">points</span>+${res.points[id]}</div>
          <div class="result-num"><span class="muted small">total</span><strong>${byId[id] ? byId[id].score : '—'}</strong></div>
        </li>`;
      })
      .join('');
    return { head, body: `<ul class="result-list">${rows}</ul>` };
  }

  // ----- the flicks so far (the sheet) -----

  function history(r) {
    const t = r.table;
    const name = (id) => esc(id === r.you ? 'You' : playerName(r, id));
    const rows = [...t.shots]
      .reverse()
      .map((s) => {
        const what = [s.knocked.length ? `knocked off ${s.knocked.map(name).join(', ')}` : '', s.self ? 'fell off' : ''].filter(Boolean).join(' and ');
        return `<li><span class="pf-dot" style="--pc:${t.colors[s.by]}"></span>${name(s.by)} ${what || 'flicked'}</li>`;
      })
      .join('');
    return `<h2>This round so far</h2>${rows ? `<ul class="pf-shots">${rows}</ul>` : '<p class="muted small">No flicks yet.</p>'}`;
  }

  // ----- rules -----

  function rules(r) {
    const s = r.settings;
    const pens = PEN_IDS.map((id) => `<li><strong>${esc(PENS[id].name)}:</strong> ${esc(PENS[id].blurb)}</li>`).join('');
    return `
      <h2>How to play Pen Fight</h2>
      <p class="muted">Everyone’s pen is on a school desk. Take turns flicking yours, and knock the others off the edge.</p>
      <h3>Flicking</h3>
      <ul>
        <li>On your turn, touch your pen, pull back, and let go: it shoots the opposite way, like a catapult. The further you pull, the harder the flick.</li>
        <li>Where you touch it matters. Flick it in the middle and it goes straight; flick it near an end and it spins.</li>
        <li>A pen falls off when its middle goes past the edge of the desk, yours too.</li>
        <li>${s.clutter ? 'Erasers and the sharpener don’t move: bounce off them.' : 'With “Things on the desk” above 0, there are erasers and a sharpener to bounce off.'}</li>
      </ul>
      <h3>Scoring</h3>
      <ul>
        <li>Each other pen that falls off on your flick: 1 point. Your own doesn’t count.</li>
        <li>The last pen on the desk: ${s.bonus} point${s.bonus === 1 ? '' : 's'}. If the last pens all fall off together, nobody gets it.</li>
      </ul>
      <p>${esc(penfight.summary(s))} The first player moves one seat along each round. Highest total wins.</p>
      <h3>The pens</h3>
      <ul>${pens}</ul>`;
  }

  const actions = {
    'pf-pick'(el) {
      pickerOpen = !!el.closest('.pf-change');
      send({ t: 'pick', pick: el.dataset.pen });
    },
  };

  const fan = () =>
    `<span class="pf-fan">${['pencil', 'fountain', 'highlighter'].map((m, i) => `<img src="${thumb(m, COLORS[i])}" alt="">`).join('')}</span>`;

  return { table, history, result, rules, actions, onState, mounted, lobby, between, playerTag, fan };
}
