// Pen Fight: the physics, the rules, and how the game fits into a room.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESK, PENS, PEN_IDS, HZ, STEP, createSim, flick, step, resting, simulate, pensOf, nearPen, gap, shape } from '../public/shared/penphysics.js';
import penfight from '../public/shared/penfight.js';
import { createRoom, join, handle, view, AUTO_DEAL_MS } from '../src/room.js';

const pen = (pid, model, x, y, ux = 1, uy = 0) => ({ pid, model, x, y, ux, uy, out: false });
const SETTINGS = { rounds: 5, bonus: 3, clutter: 0 };

// A seeded random number generator, so placements are the same every run.
function seeded(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

// A round with pens exactly where a test wants them.
function roundWith(pens, items = []) {
  const order = pens.map((p) => p.pid);
  const r = penfight.startRound(order, SETTINGS, 0, {}, seeded(1));
  r.pens = pens;
  r.items = items;
  return r;
}

// ----- physics -----

test('pen fight physics: a flick through the middle goes straight, without spinning', () => {
  const sim = createSim([pen('a', 'ballpoint', 180, 400)]);
  flick(sim, { pid: 'a', s: 0, dx: 0, dy: -1, p: 0.5 });
  assert.equal(sim.pens[0].w, 0);
  while (!resting(sim)) step(sim);
  const b = sim.pens[0];
  assert.ok(b.y < 400 - 60, 'it slid up the desk');
  assert.ok(Math.abs(b.x - 180) < 1e-9, 'and not sideways');
  assert.deepEqual([b.ux, b.uy], [1, 0], 'still facing the same way');
});

test('pen fight physics: flicking near an end spins the pen, and harder flicks go further', () => {
  const spin = createSim([pen('a', 'ballpoint', 180, 300)]);
  flick(spin, { pid: 'a', s: 1, dx: 0, dy: -1, p: 0.5 });
  assert.ok(Math.abs(spin.pens[0].w) > 5, 'spinning');
  const far = (p) => {
    const sim = createSim([pen('a', 'gel', 180, 580)]);
    flick(sim, { pid: 'a', s: 0, dx: 0, dy: -1, p });
    while (!resting(sim)) step(sim);
    return 580 - sim.pens[0].y;
  };
  assert.ok(far(0.8) > far(0.4) * 2, 'distance grows faster than power');
});

test('pen fight physics: a pen falls off once its middle is past the edge, not before', () => {
  // Hanging over the right edge, with its middle still on the desk: it stays.
  const hang = simulate([pen('a', 'pencil', DESK.w - 10, 300)], [], { pid: 'a', s: 0, dx: 1, dy: 0, p: 0.05 });
  assert.equal(hang.pens[0].out, false);
  assert.ok(hang.pens[0].x < DESK.w);
  // A harder push takes its middle over.
  const off = simulate([pen('a', 'pencil', DESK.w - 10, 300)], [], { pid: 'a', s: 0, dx: 1, dy: 0, p: 0.3 });
  assert.equal(off.pens[0].out, true);
  assert.deepEqual(off.falls.map((f) => f.pid), ['a']);
});

test('pen fight physics: a pen knocks another along, and heavy pens are harder to shift', () => {
  const pushed = (target) => {
    const out = simulate([pen('a', 'ballpoint', 180, 450), pen('b', target, 180, 300)], [], { pid: 'a', s: 0, dx: 0, dy: -1, p: 0.8 });
    return 300 - out.pens[1].y;
  };
  assert.ok(pushed('ballpoint') > 20, 'the other pen moved up the desk');
  assert.ok(pushed('pencil') > 2 * pushed('fountain'), 'a pencil goes much further than a fountain pen');
  assert.ok(pushed('pencil') > 2 * pushed('highlighter'));
});

test('pen fight physics: erasers stay put and pens bounce off them', () => {
  const items = [{ kind: 'eraser', x: 180, y: 300, ux: 1, uy: 0 }];
  const out = simulate([pen('a', 'clicker', 180, 450)], items, { pid: 'a', s: 0, dx: 0, dy: -1, p: 0.9 });
  assert.ok(out.pens[0].y > 300 + 11, 'it never went through the eraser');
  assert.deepEqual(items[0], { kind: 'eraser', x: 180, y: 300, ux: 1, uy: 0 });
});

test('pen fight physics: playing a flick back step by step ends exactly where the server says', () => {
  const pens = [pen('a', 'highlighter', 120, 420, 0.6, 0.8), pen('b', 'pencil', 200, 250), pen('c', 'fountain', 260, 330, 0, 1)];
  const items = [{ kind: 'sharpener', x: 180, y: 330, ux: 0.8, uy: 0.6 }];
  const shot = { pid: 'a', s: 0.6, dx: 0.5, dy: -0.866, p: 1 };
  const server = simulate(pens, items, shot);
  // The same again (as a page does it), via JSON like the real message.
  const sent = JSON.parse(JSON.stringify({ pens, items, steps: server.steps }));
  const sim = createSim(sent.pens, sent.items);
  flick(sim, shot);
  while (sim.steps < sent.steps) step(sim);
  assert.deepEqual(pensOf(sim, sent.pens), server.pens);
  assert.ok(server.steps > HZ / 2 && server.steps * STEP < 12);
});

test('pen fight physics: where a touch lands along a pen', () => {
  const p = pen('a', 'ballpoint', 100, 100);
  const h = PENS.ballpoint.len / 2 - PENS.ballpoint.r;
  assert.deepEqual(nearPen(p, 100 + h, 103), { dist: 3, s: 1 });
  assert.equal(nearPen(p, 100, 120).s, 0);
  assert.equal(nearPen(p, 100 - 2 * h, 100).s, -1, 'past the end counts as the end');
});

// ----- the rules -----

test('pen fight: everyone gets a pen, spread out on the desk, with picks honoured', () => {
  for (let n = 2; n <= 6; n++) {
    const order = Array.from({ length: n }, (_, i) => `p${i + 1}`);
    for (let seed = 1; seed <= 20; seed++) {
      const r = penfight.startRound(order, { ...SETTINGS, clutter: 3 }, 0, { p1: 'fountain' }, seeded(seed));
      assert.equal(r.pens.length, n);
      assert.equal(r.pens[0].model, 'fountain');
      // Nobody else who didn't pick gets the same pen, while there are pens to go round.
      const others = r.pens.slice(1).map((p) => p.model);
      assert.equal(new Set(others).size, others.length);
      assert.ok(!others.includes('fountain'));
      const shapes = [...r.pens, ...r.items].map(shape);
      for (const s of shapes) assert.ok(s.x > 0 && s.x < DESK.w && s.y > 0 && s.y < DESK.h);
      for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) assert.ok(gap(shapes[i], shapes[j]) > 0, `n=${n} seed=${seed}: ${i} and ${j} overlap`);
      assert.equal(new Set(Object.values(r.colors)).size, n, 'everyone has their own colour');
    }
  }
});

test('pen fight: turns go round, and only the player whose turn it is can flick', () => {
  const r = roundWith([pen('a', 'pencil', 180, 500), pen('b', 'gel', 180, 100), pen('c', 'gel', 60, 300, 0, 1)]);
  assert.throws(() => penfight.act(r, 'b', { type: 'flick', s: 0, dx: 0, dy: 1, p: 0.3 }, SETTINGS, 0), /not your turn/);
  assert.deepEqual(penfight.act(r, 'a', { type: 'flick', s: 0, dx: 0, dy: -1, p: 0.5 }, SETTINGS, 0), {});
  assert.ok(r.busyUntil > 800, 'the pens take a while to stop');
  assert.equal(r.order[r.turn], 'b');
  assert.equal(r.seq, 1);
  assert.equal(r.last.by, 'a');
  assert.equal(r.last.start[0].x, 180, 'the flick starts from where the pens were');
  // Not before the pens have stopped (on the server's clock).
  assert.throws(() => penfight.act(r, 'b', { type: 'flick', s: 0, dx: 1, dy: 0, p: 0.2 }, SETTINGS, 0), /Wait for the pens/);
  penfight.act(r, 'b', { type: 'flick', s: 0, dx: 1, dy: 0, p: 0.2 }, SETTINGS, r.busyUntil);
  assert.equal(r.order[r.turn], 'c');
});

test('pen fight: bad flicks are turned down', () => {
  const r = roundWith([pen('a', 'gel', 180, 500), pen('b', 'gel', 180, 100)]);
  for (const action of [{ type: 'flick', s: 0, dx: 0, dy: 0, p: 1 }, { type: 'flick', s: 0, dx: 'x', dy: 1, p: 1 }, { type: 'jump' }]) {
    assert.throws(() => penfight.act(r, 'a', action, SETTINGS, 0), (e) => e.name === 'GameError');
  }
  assert.equal(r.seq, 0);
  // Out-of-range numbers are brought into range.
  penfight.act(r, 'a', { type: 'flick', s: 9, dx: 0, dy: -3, p: 50 }, SETTINGS, 0);
  assert.deepEqual([r.last.s, r.last.dx, r.last.dy, r.last.p], [1, 0, -1, 1]);
});

test('pen fight: knocking pens off scores, your own falling off does not, and the last pen wins', () => {
  // a, b and c in a row near the right edge: a knocks b off, and c is out of the way.
  const r = roundWith([pen('a', 'fountain', 200, 300, 0, 1), pen('b', 'pencil', 300, 300, 0, 1), pen('c', 'gel', 100, 120)]);
  assert.deepEqual(penfight.act(r, 'a', { type: 'flick', s: 0, dx: 1, dy: 0, p: 0.7 }, SETTINGS, 0), {});
  assert.equal(r.pens[1].out, true, 'b fell off');
  assert.equal(r.kos.a, 1);
  assert.deepEqual(r.shots.at(-1), { by: 'a', knocked: ['b'], self: false });
  assert.equal(r.order[r.turn], 'c', "b is off, so it's c's turn");
  // c flicks itself off the left edge: no point, and a's pen is the last one.
  const { result } = penfight.act(r, 'c', { type: 'flick', s: 0, dx: -1, dy: 0, p: 1 }, SETTINGS, r.busyUntil);
  assert.equal(r.kos.c, 0);
  assert.equal(result.winner, 'a');
  assert.deepEqual(result.points, { a: 1 + SETTINGS.bonus, b: 0, c: 0 });
  assert.equal(result.pens.b, 'pencil');
  assert.equal(penfight.cheer(result, 'a'), true);
  assert.equal(penfight.cheer(result, 'b'), false);
  assert.equal(penfight.cheer(result, 'zed'), null);
});

test('pen fight: if the last pens all fall off together, nobody gets the bonus', () => {
  const r = roundWith([pen('a', 'fountain', 250, 300, 0, 1), pen('b', 'pencil', 330, 300, 0, 1)]);
  const { result } = penfight.act(r, 'a', { type: 'flick', s: 0, dx: 1, dy: 0, p: 1 }, SETTINGS, 0);
  assert.equal(result.winner, null);
  assert.deepEqual(result.points, { a: 1, b: 0 });
  assert.equal(penfight.cheer(result, 'a'), null);
});

test('pen fight: a player leaving mid-round', () => {
  const r = roundWith([pen('a', 'gel', 180, 500), pen('b', 'gel', 180, 100), pen('c', 'gel', 60, 300, 0, 1)]);
  r.turn = 1; // b's turn, and b leaves: c is next
  assert.deepEqual(penfight.removePlayer(r, 'b', SETTINGS), {});
  assert.equal(r.order[r.turn], 'c');
  // With one pen left on the desk, that player wins.
  const three = roundWith([pen('a', 'gel', 180, 500), pen('b', 'gel', 180, 100), { ...pen('c', 'gel', 60, 300), out: true }]);
  const { result } = penfight.removePlayer(three, 'b', SETTINGS);
  assert.equal(result.winner, 'a');
  assert.deepEqual(result.order, ['a', 'c']);
  // With fewer than two players, the round stops.
  const two = roundWith([pen('a', 'gel', 180, 500), pen('b', 'gel', 180, 100)]);
  assert.deepEqual(penfight.removePlayer(two, 'b', SETTINGS), { abort: true });
});

test('pen fight: the page sees the whole desk and the last flick', () => {
  const r = roundWith([pen('a', 'gel', 180, 500), pen('b', 'gel', 180, 100)]);
  penfight.act(r, 'a', { type: 'flick', s: 0.2, dx: 0, dy: -1, p: 0.3 }, SETTINGS, 0);
  const v = penfight.view(r, 'b');
  assert.equal(v.turn, 'b');
  assert.equal(v.no, 1);
  assert.deepEqual(v.pens, r.pens);
  assert.equal(v.last.seq, 1);
  assert.ok(v.last.steps > 0);
  assert.equal(penfight.holdMs(r), Math.round(r.last.steps * STEP * 1000) + 300);
});

// ----- in a room -----

const T = (n) => `token-${String(n).padStart(12, '0')}`;
const user = (id, username) => ({ id, username, pic: null });

function room(names) {
  const r = createRoom({ code: 'PENS1', game: 'penfight', hostToken: T(1) });
  const ids = names.map((n, i) => join(r, T(i + 1), n, user(i + 1, n)));
  return { r, ids, online: new Set(ids) };
}

test('pen fight room: players pick a pen, and get it from the next round', () => {
  const { r, ids, online } = room(['asha', 'ravi']);
  const [asha, ravi] = ids;
  handle(r, ravi, { t: 'pick', pick: 'highlighter' }, online);
  assert.throws(() => handle(r, asha, { t: 'pick', pick: 'crayon' }, online), /Pick one of the pens/);
  assert.equal(view(r, asha, online).players.find((p) => p.id === ravi).pick, 'highlighter');
  handle(r, asha, { t: 'start' }, online);
  const pens = Object.fromEntries(r.round.pens.map((p) => [p.pid, p.model]));
  assert.equal(pens[ravi], 'highlighter');
  assert.ok(PEN_IDS.includes(pens[asha]) && pens[asha] !== 'highlighter');
  // Picking mid-round doesn't change this round's pen.
  handle(r, ravi, { t: 'pick', pick: 'pencil' }, online);
  assert.equal(r.round.pens.find((p) => p.pid === ravi).model, 'highlighter');
});

test('pick is only for games with something to pick', () => {
  const r = createRoom({ code: 'DECK1', game: 'declare', hostToken: T(1) });
  const a = join(r, T(1), 'asha', user(1, 'asha'));
  assert.throws(() => handle(r, a, { t: 'pick', pick: 'pencil' }, new Set([a])), /Unknown request/);
});

test('pen fight room: the last flick plays out before the result, then the next round deals itself', () => {
  const { r, ids, online } = room(['asha', 'ravi']);
  const [asha] = ids;
  handle(r, asha, { t: 'start' }, online);
  // Line the pens up so the first flick knocks the other off.
  const [first, second] = r.round.order;
  r.round.pens = [pen(first, 'fountain', 250, 300, 0, 1), pen(second, 'pencil', 330, 300, 0, 1)];
  const before = Date.now();
  handle(r, first, { t: 'act', action: { type: 'flick', s: 0, dx: 1, dy: 0, p: 0.6 } }, online);
  assert.equal(r.phase, 'roundEnd');
  assert.equal(r.result.winner, first);
  // The last flick plays out, then the host's pause before the scores (3 seconds unless changed).
  const hold = Math.round(r.final.last.steps * STEP * 1000) + 300 + 3000;
  const v = view(r, asha, online);
  assert.equal(v.holdMs, hold);
  assert.ok(hold > 3300);
  assert.ok(r.autoDeal >= before + hold + AUTO_DEAL_MS && r.autoDeal <= Date.now() + hold + AUTO_DEAL_MS);
  assert.equal(v.finalTable.last.by, first);
  assert.equal(r.players.find((p) => p.id === first).score, 1 + r.settings.bonus);
});
