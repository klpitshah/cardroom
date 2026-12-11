// Sitting out: a player stays in the room without being dealt in. In Declare each round they sit
// out adds that round's average points; in other games, nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoom, join, handle, view, takeEvents } from '../src/room.js';

const T = (n) => `token-${String(n).padStart(12, '0')}`;
const user = (id, username) => ({ id, username, pic: null });

function room(game, names) {
  const r = createRoom({ code: 'SITTY', game, hostToken: T(1) });
  const ids = names.map((n, i) => join(r, T(i + 1), n, user(i + 1, n)));
  return { r, ids, online: new Set(ids) };
}

// Declare: whoever's turn it is declares at once, which ends the round.
function declareRound({ r, online }) {
  handle(r, r.hostId, { t: 'start' }, online);
  const first = r.round.order[r.round.turn];
  handle(r, first, { t: 'act', action: { type: 'declare' } }, online);
  assert.equal(r.phase, 'roundEnd');
  return r.result;
}

// Kachuful: bids and plays whatever is allowed until the round ends.
function kachufulRound({ r, online }) {
  handle(r, r.hostId, { t: 'start' }, online);
  while (r.phase === 'playing') {
    const t = view(r, r.round.order[r.round.turn], online).table;
    const action =
      t.step === 'bid'
        ? { type: 'bid', n: Array.from({ length: t.cards + 1 }, (_, n) => n).find((n) => n !== t.forbidden) }
        : { type: 'play', card: t.playable[0] };
    handle(r, t.turn, { t: 'act', action }, online);
  }
  return r.result;
}

test('Declare: sitting out adds the average of the round, rounded, and stays in the scores', () => {
  const g = room('declare', ['asha', 'ravi', 'meera']);
  const [asha, ravi, meera] = g.ids;
  handle(g.r, meera, { t: 'sit', out: true }, g.online);
  assert.equal(view(g.r, meera, g.online).players.find((p) => p.id === meera).out, true);

  const result = declareRound(g);
  assert.deepEqual(g.r.round, null);
  assert.ok(!(meera in result.points), 'not dealt in');
  const avg = Math.round((result.points[asha] + result.points[ravi]) / 2);
  assert.deepEqual(result.satOut, { [meera]: avg });
  const last = g.r.history.at(-1);
  assert.equal(last.points[meera], avg);
  assert.deepEqual(last.out, [meera]);
  assert.equal(g.r.players.find((p) => p.id === meera).score, avg);
});

test('Declare: the average is of the players dealt in', () => {
  const g = room('declare', ['asha', 'ravi', 'meera', 'tara']);
  handle(g.r, g.ids[2], { t: 'sit', out: true }, g.online);
  handle(g.r, g.ids[3], { t: 'sit', out: true }, g.online);
  const result = declareRound(g);
  const dealt = Object.values(result.points);
  assert.equal(dealt.length, 2);
  const avg = Math.round((dealt[0] + dealt[1]) / 2);
  assert.deepEqual(result.satOut, { [g.ids[2]]: avg, [g.ids[3]]: avg });
});

test('Kachuful: a round sat out scores 0', () => {
  const g = room('kachuful', ['asha', 'ravi', 'meera']);
  const meera = g.ids[2];
  handle(g.r, meera, { t: 'sit', out: true }, g.online);
  const result = kachufulRound(g);
  assert.deepEqual(result.satOut, { [meera]: 0 });
  assert.equal(g.r.history.at(-1).points[meera], 0);
  assert.equal(g.r.players.find((p) => p.id === meera).score, 0);
});

test('sitting out starts at the next deal, and dealing back in too', () => {
  const g = room('declare', ['asha', 'ravi', 'meera']);
  const meera = g.ids[2];
  handle(g.r, g.r.hostId, { t: 'start' }, g.online);
  assert.ok(g.r.round.order.includes(meera));
  handle(g.r, meera, { t: 'sit', out: true }, g.online);
  assert.ok(g.r.round.order.includes(meera), 'still playing this round');
  handle(g.r, g.r.round.order[g.r.round.turn], { t: 'act', action: { type: 'declare' } }, g.online);
  assert.equal(g.r.result.satOut, undefined, 'played that round');

  handle(g.r, g.r.hostId, { t: 'start' }, g.online);
  assert.ok(!g.r.round.order.includes(meera), 'sat out the next one');
  assert.equal(view(g.r, meera, g.online).table.hand, null);
  handle(g.r, meera, { t: 'sit', out: false }, g.online);
  handle(g.r, g.r.round.order[g.r.round.turn], { t: 'act', action: { type: 'declare' } }, g.online);
  handle(g.r, g.r.hostId, { t: 'start' }, g.online);
  assert.ok(g.r.round.order.includes(meera), 'dealt in again');
});

test('a round needs enough players dealt in', () => {
  const g = room('declare', ['asha', 'ravi']);
  handle(g.r, g.ids[1], { t: 'sit', out: true }, g.online);
  assert.throws(() => handle(g.r, g.ids[0], { t: 'start' }, g.online), /at least 2 players dealt in\. ravi is sitting out/);
  handle(g.r, g.ids[1], { t: 'sit', out: false }, g.online);
  handle(g.r, g.ids[0], { t: 'start' }, g.online);
  assert.equal(g.r.phase, 'playing');
});

test('the first player moves along, skipping anyone sitting out', () => {
  const g = room('declare', ['asha', 'ravi', 'meera', 'tara']);
  const [asha, ravi, meera, tara] = g.ids;
  declareRound(g);
  assert.equal(g.r.starterId, asha);
  handle(g.r, ravi, { t: 'sit', out: true }, g.online);
  handle(g.r, g.r.hostId, { t: 'start' }, g.online);
  assert.equal(g.r.round.order[0], meera, 'ravi was next, but is sitting out');
  assert.deepEqual(g.r.round.order, [meera, tara, asha]);
});

test('the scores table and the sheet see who is sitting out; nobody else sees account ids', () => {
  const g = room('declare', ['asha', 'ravi', 'meera']);
  handle(g.r, g.ids[2], { t: 'sit', out: true }, g.online);
  const v = view(g.r, g.ids[0], g.online);
  assert.deepEqual(
    v.players.map((p) => [p.name, p.out]),
    [
      ['asha', false],
      ['ravi', false],
      ['meera', true],
    ],
  );
  assert.equal('events' in v, false);
});

test('the room notes what happened, for the admin page, until the server takes it', () => {
  const g = room('declare', ['asha', 'ravi']);
  handle(g.r, g.ids[1], { t: 'sit', out: true }, g.online);
  handle(g.r, g.ids[1], { t: 'sit', out: false }, g.online);
  handle(g.r, g.ids[1], { t: 'sit', out: false }, g.online); // no change: nothing noted
  handle(g.r, g.ids[0], { t: 'start' }, g.online);
  handle(g.r, g.r.round.order[g.r.round.turn], { t: 'act', action: { type: 'declare' } }, g.online);
  handle(g.r, g.ids[0], { t: 'start' }, g.online); // the next round of the same game: not a new game
  const events = takeEvents(g.r);
  assert.deepEqual(
    events.map((e) => [e.kind, e.user]),
    [
      ['join', 1],
      ['join', 2],
      ['sit-out', 2],
      ['deal-in', 2],
      ['game-start', 1],
    ],
  );
  assert.deepEqual(events.at(-1).detail.players.sort(), ['asha', 'ravi']);
  assert.deepEqual(takeEvents(g.r), [], 'taken once');
  handle(g.r, g.ids[0], { t: 'kick', pid: g.ids[1] }, g.online);
  const [removed] = takeEvents(g.r);
  assert.equal(removed.kind, 'removed');
  assert.equal(removed.user, 2);
  assert.equal(removed.by, 1);
});
