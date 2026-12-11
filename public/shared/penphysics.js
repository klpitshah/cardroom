// Pen Fight's physics: pens sliding, spinning and knocking into each other on a desk, seen from above.
//
// The server works out every flick with this (that result counts), and each page plays the same
// flick back with it to animate it. It only uses + - * / and Math.sqrt, which give exactly the same
// answer in every browser and on the server, so a flick plays out the same on every screen.
// (Math.sin, Math.cos and friends may differ in the last digit between browsers, so they're not used.)
//
// Units: the desk is DESK.w x DESK.h, about one unit per millimetre of a real desk, and time is in
// seconds. A pen is a capsule (a line with rounded ends): its centre (x, y), its direction (ux, uy),
// which points from the back to the tip, and a radius.

export const DESK = { w: 360, h: 600 };
export const HZ = 240; // steps per second: small enough steps that thin pens never pass through each other
export const STEP = 1 / HZ;
export const MAX_STEPS = HZ * 12; // a flick never takes longer than this
const G = 1300; // how hard pens press on the desk, for friction
// The push of a full-power flick, for a pen of weight 1. Heavier pens are flicked a bit harder (by the
// square root of their weight), so every pen hits about as hard, but heavy ones don't go as far and
// are harder to knock off.
export const FLICK = 680;
const SPIN_GRIP = 3.6; // friction on a spinning pen, relative to a sliding one
const PEN_GRIP = 0.22; // friction between two pens rubbing past each other
const MAX_SPIN = 80; // radians per second

// The pens to pick from. len: tip to tip; r: half its thickness; mass: weight (1 = a ballpoint);
// grip: friction on the desk (more grip stops sooner); bounce: 0 (dead) to 1 (bouncy).
export const PENS = {
  pencil: { name: 'Pencil', len: 150, r: 5, mass: 0.75, grip: 0.28, bounce: 0.5, blurb: 'Light and long. Flies far, but is easy to knock off.' },
  ballpoint: { name: 'Ballpoint', len: 140, r: 5.5, mass: 1, grip: 0.32, bounce: 0.55, blurb: 'The all-rounder.' },
  gel: { name: 'Gel pen', len: 140, r: 6.5, mass: 1.1, grip: 0.46, bounce: 0.35, blurb: 'Rubber grip: stops fast and stays put.' },
  highlighter: { name: 'Highlighter', len: 116, r: 9, mass: 1.45, grip: 0.38, bounce: 0.4, blurb: 'Short and chunky. Hard to shift, but doesn’t go far.' },
  fountain: { name: 'Fountain pen', len: 136, r: 7, mass: 1.8, grip: 0.26, bounce: 0.3, blurb: 'The heaviest. Hard to shove, but slides once it moves.' },
  clicker: { name: '4-colour pen', len: 138, r: 8, mass: 1.25, grip: 0.34, bounce: 0.78, blurb: 'Fat and bouncy: its hits knock pens furthest.' },
};
export const PEN_IDS = Object.keys(PENS);

// Things on the desk that pens bounce off. They don't move. h: half the length of the straight part.
export const ITEMS = {
  eraser: { h: 13, r: 11, bounce: 0.55 },
  sharpener: { h: 3, r: 11, bounce: 0.45 },
};

const halfLen = (spec) => spec.len / 2 - spec.r;

function penBody(p) {
  const spec = PENS[p.model] ?? PENS.ballpoint;
  const h = halfLen(spec);
  const full = h + spec.r;
  // A rod spinning about its middle: I = m L^2 / 12.
  const inertia = (spec.mass * (2 * full) * (2 * full)) / 12;
  return {
    id: p.pid,
    x: p.x,
    y: p.y,
    ux: p.ux,
    uy: p.uy,
    vx: 0,
    vy: 0,
    w: 0,
    h,
    r: spec.r,
    m: spec.mass,
    im: 1 / spec.mass,
    ii: 1 / inertia,
    grip: spec.grip,
    spinGrip: (SPIN_GRIP * spec.grip * G) / spec.len,
    bounce: spec.bounce,
    out: !!p.out,
    fixed: false,
  };
}

function itemBody(it, i) {
  const spec = ITEMS[it.kind] ?? ITEMS.eraser;
  return { id: `item${i}`, x: it.x, y: it.y, ux: it.ux, uy: it.uy, vx: 0, vy: 0, w: 0, h: spec.h, r: spec.r, im: 0, ii: 0, bounce: spec.bounce, out: false, fixed: true };
}

// A desk with pens on it, ready for a flick. pens: [{ pid, model, x, y, ux, uy, out }] (pens that are
// out are kept, but nothing touches them); items: [{ kind, x, y, ux, uy }].
export function createSim(pens, items = []) {
  return { pens: pens.map(penBody), items: items.map(itemBody), steps: 0 };
}

// Flicks one pen. s: where along the pen it's hit, from -1 (the back) to 1 (the tip); hitting an end
// spins it, hitting the middle sends it straight. (dx, dy): the direction, a unit vector. p: power, 0 to 1.
export function flick(sim, { pid, s, dx, dy, p }) {
  const b = sim.pens.find((x) => x.id === pid);
  if (!b || b.out) return;
  const push = p * FLICK * Math.sqrt(b.m);
  const jx = dx * push;
  const jy = dy * push;
  const ox = b.ux * s * b.h;
  const oy = b.uy * s * b.h;
  b.vx += jx * b.im;
  b.vy += jy * b.im;
  b.w = clamp(b.w + (ox * jy - oy * jx) * b.ii, -MAX_SPIN, MAX_SPIN);
}

// Turns a pen by a small angle a (radians), without Math.sin or Math.cos (see the top of the file).
function turn(b, a) {
  const a2 = a * a;
  const c = 1 - a2 / 2 + (a2 * a2) / 24;
  const s = a * (1 - a2 / 6 + (a2 * a2) / 120);
  const ux = b.ux * c - b.uy * s;
  const uy = b.ux * s + b.uy * c;
  const n = Math.sqrt(ux * ux + uy * uy);
  b.ux = ux / n;
  b.uy = uy / n;
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Moves everything on by one step. Returns what happened, for sounds and sparks:
//   { type: 'hit', a, b, j, x, y }   two things knocked together (j: how hard; a, b: ids)
//   { type: 'fall', id }             a pen's middle went over the edge, so it fell off
export function step(sim) {
  const events = [];
  for (const b of sim.pens) {
    if (b.out) continue;
    // Friction slows sliding and spinning by a steady amount each step, down to a stop.
    const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    const dv = b.grip * G * STEP;
    if (speed <= dv) {
      b.vx = 0;
      b.vy = 0;
    } else {
      const k = (speed - dv) / speed;
      b.vx *= k;
      b.vy *= k;
    }
    const dw = b.spinGrip * STEP;
    b.w = b.w > dw ? b.w - dw : b.w < -dw ? b.w + dw : 0;
    b.x += b.vx * STEP;
    b.y += b.vy * STEP;
    if (b.w !== 0) turn(b, b.w * STEP);
  }

  // Collisions, twice over so stacks of pens settle.
  const live = sim.pens.filter((b) => !b.out);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) collide(live[i], live[j], pass === 0 ? events : null);
      for (const it of sim.items) collide(live[i], it, pass === 0 ? events : null);
    }
  }

  // A pen falls once its middle is past an edge of the desk.
  for (const b of live) {
    if (b.x < 0 || b.x > DESK.w || b.y < 0 || b.y > DESK.h) {
      b.out = true;
      events.push({ type: 'fall', id: b.id });
    }
  }
  sim.steps += 1;
  return events;
}

// Whether everything on the desk has stopped.
export function resting(sim) {
  return sim.pens.every((b) => b.out || (b.vx === 0 && b.vy === 0 && b.w === 0));
}

// The closest points of two line segments, as positions along each (0 to 1). From Christer
// Ericson's "Real-Time Collision Detection", with side-by-side segments meeting in the middle of
// where they overlap, rather than at one end.
function closest(p1x, p1y, d1x, d1y, p2x, p2y, d2x, d2y) {
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const a = d1x * d1x + d1y * d1y;
  const e = d2x * d2x + d2y * d2y;
  const f = d2x * rx + d2y * ry;
  const EPS = 1e-9;
  let s;
  let t;
  if (a <= EPS && e <= EPS) return [0, 0];
  if (a <= EPS) return [0, clamp(f / e, 0, 1)];
  const c = d1x * rx + d1y * ry;
  if (e <= EPS) return [clamp(-c / a, 0, 1), 0];
  const b = d1x * d2x + d1y * d2y;
  const denom = a * e - b * b;
  if (denom > 1e-6 * a * e) {
    s = clamp((b * f - c * e) / denom, 0, 1);
  } else {
    // Parallel: the middle of the overlap, as seen along the first segment.
    const s0 = clamp(-c / a, 0, 1);
    const s1 = clamp((b - c) / a, 0, 1);
    s = (s0 + s1) / 2;
  }
  t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = clamp(-c / a, 0, 1);
  } else if (t > 1) {
    t = 1;
    s = clamp((b - c) / a, 0, 1);
  }
  return [s, t];
}

function collide(a, b, events) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const reach = a.h + a.r + b.h + b.r;
  if (dx * dx + dy * dy > reach * reach) return;

  const [s, t] = closest(a.x - a.ux * a.h, a.y - a.uy * a.h, 2 * a.ux * a.h, 2 * a.uy * a.h, b.x - b.ux * b.h, b.y - b.uy * b.h, 2 * b.ux * b.h, 2 * b.uy * b.h);
  const c1x = a.x + a.ux * a.h * (2 * s - 1);
  const c1y = a.y + a.uy * a.h * (2 * s - 1);
  const c2x = b.x + b.ux * b.h * (2 * t - 1);
  const c2y = b.y + b.uy * b.h * (2 * t - 1);
  let nx = c2x - c1x;
  let ny = c2y - c1y;
  const R = a.r + b.r;
  const d2 = nx * nx + ny * ny;
  if (d2 >= R * R) return;
  const d = Math.sqrt(d2);
  if (d > 1e-9) {
    nx /= d;
    ny /= d;
  } else {
    // Lying exactly on top of each other: push apart sideways to a.
    nx = -a.uy;
    ny = a.ux;
    if (nx * dx + ny * dy < 0) {
      nx = -nx;
      ny = -ny;
    }
  }
  const depth = R - d;
  const px = c1x + nx * (a.r - depth / 2);
  const py = c1y + ny * (a.r - depth / 2);

  const rax = px - a.x;
  const ray = py - a.y;
  const rbx = px - b.x;
  const rby = py - b.y;
  const vrx = b.vx - b.w * rby - (a.vx - a.w * ray);
  const vry = b.vy + b.w * rbx - (a.vy + a.w * rax);
  const vn = vrx * nx + vry * ny;

  if (vn < 0) {
    const ran = rax * ny - ray * nx;
    const rbn = rbx * ny - rby * nx;
    const k = a.im + b.im + ran * ran * a.ii + rbn * rbn * b.ii;
    // Gentle touches don't bounce, so pens resting against each other stay still.
    const e = -vn < 25 ? 0 : (a.bounce + b.bounce) / 2;
    const j = (-(1 + e) * vn) / k;
    apply(a, b, nx * j, ny * j, rax, ray, rbx, rby);

    // Friction between the two, along the surface where they touch.
    let tx = vrx - vn * nx;
    let ty = vry - vn * ny;
    const tl = Math.sqrt(tx * tx + ty * ty);
    if (tl > 1e-6) {
      tx /= tl;
      ty /= tl;
      const rat = rax * ty - ray * tx;
      const rbt = rbx * ty - rby * tx;
      const kt = a.im + b.im + rat * rat * a.ii + rbt * rbt * b.ii;
      const jt = -Math.min(tl / kt, PEN_GRIP * j);
      apply(a, b, tx * jt, ty * jt, rax, ray, rbx, rby);
    }
    if (events && j > 8) events.push({ type: 'hit', a: a.id, b: b.id, j, x: px, y: py });
  }

  // Push them apart so they don't sink into each other.
  const fix = depth - 0.3;
  if (fix > 0) {
    const move = (fix * 0.6) / (a.im + b.im);
    a.x -= nx * move * a.im;
    a.y -= ny * move * a.im;
    b.x += nx * move * b.im;
    b.y += ny * move * b.im;
  }
}

// Applies an impulse (jx, jy) to b at the contact point, and the opposite to a.
function apply(a, b, jx, jy, rax, ray, rbx, rby) {
  a.vx -= jx * a.im;
  a.vy -= jy * a.im;
  a.w = clamp(a.w - (rax * jy - ray * jx) * a.ii, -MAX_SPIN, MAX_SPIN);
  b.vx += jx * b.im;
  b.vy += jy * b.im;
  b.w = clamp(b.w + (rbx * jy - rby * jx) * b.ii, -MAX_SPIN, MAX_SPIN);
}

// The pens as they are now, in the same shape createSim takes.
export function pensOf(sim, before) {
  return before.map((p) => {
    const b = sim.pens.find((x) => x.id === p.pid);
    return { ...p, x: b.x, y: b.y, ux: b.ux, uy: b.uy, out: b.out };
  });
}

// Plays a whole flick out, until everything stops. Returns the pens where they ended up, how many
// steps it took, and which pens fell off (at which step).
export function simulate(pens, items, shot) {
  const sim = createSim(pens, items);
  flick(sim, shot);
  const falls = [];
  while (sim.steps < MAX_STEPS) {
    for (const ev of step(sim)) if (ev.type === 'fall') falls.push({ pid: ev.id, step: sim.steps });
    if (resting(sim)) break;
  }
  return { pens: pensOf(sim, pens), steps: sim.steps, falls };
}

// How far a point (x, y) is from a pen's centre line, and where along it (-1 to 1) it is closest.
export function nearPen(pen, x, y) {
  const spec = PENS[pen.model] ?? PENS.ballpoint;
  const h = halfLen(spec);
  const along = clamp((x - pen.x) * pen.ux + (y - pen.y) * pen.uy, -h, h);
  const cx = pen.x + pen.ux * along;
  const cy = pen.y + pen.uy * along;
  return { dist: Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)), s: h > 0 ? along / h : 0 };
}

// How far apart two capsules are (negative if they overlap), for placing pens at the start.
export function gap(a, b) {
  const [s, t] = closest(a.x - a.ux * a.h, a.y - a.uy * a.h, 2 * a.ux * a.h, 2 * a.uy * a.h, b.x - b.ux * b.h, b.y - b.uy * b.h, 2 * b.ux * b.h, 2 * b.uy * b.h);
  const x = a.x + a.ux * a.h * (2 * s - 1) - (b.x + b.ux * b.h * (2 * t - 1));
  const y = a.y + a.uy * a.h * (2 * s - 1) - (b.y + b.uy * b.h * (2 * t - 1));
  return Math.sqrt(x * x + y * y) - a.r - b.r;
}

export const shape = (p) => (p.model ? { ...p, h: halfLen(PENS[p.model] ?? PENS.ballpoint), r: (PENS[p.model] ?? PENS.ballpoint).r } : { ...p, ...ITEMS[p.kind] });
