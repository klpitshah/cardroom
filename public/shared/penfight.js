// Pen Fight: take turns flicking your pen across a school desk, and knock everyone else's off it.
//
// Same module shape as declare.js. Each round, every player's pen is put on the desk. On your turn
// you flick your pen once: the server plays the flick out with the physics in penphysics.js, and
// any pen whose middle goes over the edge falls off. The last pen on the desk wins the round.
// Points: 1 for each other pen you knock off on your turn, and a bonus for the last pen standing.

import { GameError } from './game-error.js';
import { DESK, PENS, PEN_IDS, ITEMS, STEP, simulate, gap, shape } from './penphysics.js';

export { DESK, PENS, PEN_IDS };

// Each pen wears its player's colour, in seat order.
export const COLORS = ['#e5484d', '#2f7fd8', '#27a05f', '#ee9a1a', '#8b5cd6', '#e0559a'];

// Items on the desk, in the order the "Things on the desk" setting adds them.
const CLUTTER = ['eraser', 'sharpener', 'eraser'];

const MAX_SHOTS_KEPT = 60;

// Places everyone's pen around the middle of the desk, sideways on, facing the next pen along.
function placePens(order, models, rand) {
  const n = order.length;
  const f = n <= 2 ? 0.3 : n <= 4 ? 0.32 : 0.35;
  const rx = DESK.w * f;
  const ry = DESK.h * f;
  const spin = n <= 2 ? 0 : (rand() - 0.5) * 0.6;
  for (let tries = 0; ; tries++) {
    const wobble = tries < 20 ? 0.3 : 0;
    const pens = order.map((pid, i) => {
      const at = Math.PI / 2 + spin + (2 * Math.PI * i) / n; // the first player at the bottom
      const facing = at + Math.PI / 2 + (rand() - 0.5) * wobble;
      return { pid, model: models[pid], x: DESK.w / 2 + rx * Math.cos(at), y: DESK.h / 2 + ry * Math.sin(at), ux: Math.cos(facing), uy: Math.sin(facing), out: false };
    });
    if (wobble === 0 || allApart(pens.map(shape), 14)) return pens;
  }
}

function allApart(shapes, room) {
  for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) if (gap(shapes[i], shapes[j]) < room) return false;
  return true;
}

// Puts erasers and a sharpener near the middle, clear of the pens.
function placeItems(count, pens, rand) {
  const items = [];
  const taken = pens.map(shape);
  for (const kind of CLUTTER.slice(0, count)) {
    for (let tries = 0; tries < 60; tries++) {
      const a = rand() * 2 * Math.PI;
      const d = Math.sqrt(rand());
      const turn = rand() * Math.PI;
      const it = { kind, x: DESK.w / 2 + Math.cos(a) * d * DESK.w * 0.2, y: DESK.h / 2 + Math.sin(a) * d * DESK.h * 0.18, ux: Math.cos(turn), uy: Math.sin(turn) };
      const s = shape(it);
      if (taken.every((t) => gap(t, s) > 18)) {
        items.push(it);
        taken.push(s);
        break;
      }
    }
  }
  return items;
}

// Everyone gets the pen they picked; anyone who didn't pick gets one nobody else has, if there is one.
function choosePens(order, picks) {
  const used = new Set(order.map((pid) => picks[pid]).filter((m) => PENS[m]));
  const free = PEN_IDS.filter((m) => !used.has(m));
  let k = 0;
  return Object.fromEntries(order.map((pid, i) => [pid, PENS[picks[pid]] ? picks[pid] : (free[k++] ?? PEN_IDS[i % PEN_IDS.length])]));
}

const num = (v, lo, hi) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new GameError('That flick did not work. Try again.');
  return Math.min(hi, Math.max(lo, n));
};

const alive = (round) => round.pens.filter((p) => !p.out);

// The next player along whose pen is still on the desk.
function nextTurn(round, from) {
  const n = round.order.length;
  for (let step = 1; step <= n; step++) {
    const i = (from + step) % n;
    if (round.pens.some((p) => p.pid === round.order[i] && !p.out)) return i;
  }
  return from;
}

function score(round, settings, winner) {
  const points = {};
  for (const pid of round.order) points[pid] = (round.kos[pid] ?? 0) + (pid === winner ? settings.bonus : 0);
  return {
    order: round.order,
    winner,
    kos: round.kos,
    points,
    pens: Object.fromEntries(round.pens.map((p) => [p.pid, p.model])),
    colors: round.colors,
    shots: round.seq,
  };
}

const penfight = {
  id: 'penfight',
  name: 'Pen Fight',
  tagline: 'Flick your pen. Knock everyone else’s off the desk.',
  minPlayers: 2,
  maxPlayers: 6,
  lowWins: false,
  settings: [
    { key: 'rounds', label: 'Rounds', min: 1, max: 15, step: 1, default: 5 },
    { key: 'bonus', label: 'Points for the last pen on the desk', min: 0, max: 10, step: 1, default: 3, hint: 'plus 1 for each pen you knock off' },
    { key: 'clutter', label: 'Things on the desk', min: 0, max: 3, step: 1, default: 1, hint: 'erasers and a sharpener to bounce off' },
  ],

  rounds(settings) {
    return settings.rounds;
  },

  summary(settings) {
    const rounds = settings.rounds === 1 ? 'One round.' : `${settings.rounds} rounds.`;
    return `${rounds} Knocking a pen off scores 1, and the last pen on the desk scores ${settings.bonus}.`;
  },

  checkStart() {
    return null;
  },

  // Players pick a pen (see the 'pick' message in room.js).
  cleanPick(pick) {
    if (!PENS[pick]) throw new GameError('Pick one of the pens.');
    return pick;
  },

  // For the sounds at the end of a round: claps for the last pen standing, fah for everyone else in it.
  cheer(result, you) {
    if (!result.order?.includes(you) || !result.winner) return null;
    return result.winner === you;
  },

  // How long the last flick of a round takes to play out (the host's pause before the scores comes after).
  holdMs(round) {
    const steps = round.last?.steps ?? 0;
    return Math.round(steps * STEP * 1000) + 300;
  },

  // order: player ids, first player first. picks: { pid: pen id } for players who picked a pen.
  startRound(order, settings, index = 0, picks = {}, rand = Math.random) {
    const models = choosePens(order, picks);
    const pens = placePens(order, models, rand);
    return {
      index,
      order: [...order],
      turn: 0,
      pens,
      items: placeItems(settings.clutter ?? 0, pens, rand),
      colors: Object.fromEntries(order.map((pid, i) => [pid, COLORS[i % COLORS.length]])),
      kos: Object.fromEntries(order.map((pid) => [pid, 0])),
      shots: [], // { by, knocked: [pid], self } for each flick, oldest first
      seq: 0, // flicks so far
      last: null, // the latest flick, for pages to play back (see act)
      busyUntil: 0,
    };
  },

  // action: { type: 'flick', s, dx, dy, p } (see flick in penphysics.js). Returns { result } when the round is over.
  act(round, pid, action, settings, now = Date.now()) {
    if (action?.type !== 'flick') throw new GameError('Unknown action.');
    if (round.order[round.turn] !== pid) throw new GameError("It's not your turn.");
    if (now < (round.busyUntil ?? 0) - 800) throw new GameError('Wait for the pens to stop.');
    const pen = round.pens.find((p) => p.pid === pid);
    if (!pen || pen.out) throw new GameError('Your pen is off the desk.');
    const dx = num(action.dx, -1e6, 1e6);
    const dy = num(action.dy, -1e6, 1e6);
    const len = Math.sqrt(dx * dx + dy * dy);
    if (!(len > 1e-9)) throw new GameError('Pull back from your pen to flick it.');
    const shot = { pid, s: num(action.s, -1, 1), dx: dx / len, dy: dy / len, p: num(action.p, 0.05, 1) };

    const start = round.pens;
    const { pens, steps, falls } = simulate(start, round.items, shot);
    round.pens = pens;
    round.seq = (round.seq ?? 0) + 1;
    round.last = { seq: round.seq, by: pid, s: shot.s, dx: shot.dx, dy: shot.dy, p: shot.p, start, steps, falls };
    round.busyUntil = now + Math.round(steps * STEP * 1000);
    const knocked = falls.map((f) => f.pid).filter((id) => id !== pid);
    round.kos[pid] = (round.kos[pid] ?? 0) + knocked.length;
    round.shots.push({ by: pid, knocked, self: falls.some((f) => f.pid === pid) });
    if (round.shots.length > MAX_SHOTS_KEPT) round.shots.splice(0, round.shots.length - MAX_SHOTS_KEPT);

    const left = alive(round);
    if (left.length <= 1) return { result: score(round, settings, left[0]?.pid ?? null) };
    round.turn = nextTurn(round, round.turn);
    return {};
  },

  // A player left or was removed mid-round: their pen goes, and the round carries on.
  // Returns { abort: true } if too few are left, or { result } if one pen is left on the desk.
  removePlayer(round, pid, settings) {
    const idx = round.order.indexOf(pid);
    if (idx < 0) return {};
    round.order.splice(idx, 1);
    round.pens = round.pens.filter((p) => p.pid !== pid);
    delete round.kos[pid];
    if (round.order.length < 2) return { abort: true };
    if (idx < round.turn) round.turn -= 1;
    if (round.turn >= round.order.length) round.turn = 0;
    const left = alive(round);
    if (left.length <= 1) return { result: score(round, settings, left[0]?.pid ?? null) };
    if (!left.some((p) => p.pid === round.order[round.turn])) round.turn = nextTurn(round, round.turn);
    return {};
  },

  // Everything on the desk is public.
  view(round) {
    return {
      order: round.order,
      turn: round.order[round.turn],
      no: round.index + 1,
      pens: round.pens,
      items: round.items,
      colors: round.colors,
      kos: round.kos,
      shots: round.shots.slice(-20),
      seq: round.seq,
      last: round.last,
    };
  },
};

export { ITEMS };
export default penfight;
