import { test } from 'node:test';
import assert from 'node:assert/strict';
import declare, { discardKind, handValue, declareWentWell } from '../public/shared/declare.js';
import { createRoom, join, handle, view } from '../src/room.js';

const c = (r, s = 'S', d = 0) => ({ id: `${s}${r}.${d}`, r, s });
const joker = (n = 1, d = 0) => ({ id: `X${n}.${d}`, r: 0, s: 'X' });
const settings = { decks: 1, handSize: 5, penalty: 50 };

function totalCards(round) {
  return (
    Object.values(round.hands).reduce((n, h) => n + h.length, 0) +
    round.deck.length +
    round.dead.length +
    round.pile.cards.length
  );
}

test('card values: A=1, J=11, Q=12, K=13, Joker=0', () => {
  assert.equal(handValue([c(1), c(11), c(12), c(13), joker()]), 37);
});

test('what can be put down together', () => {
  assert.equal(discardKind([c(7)]), 'single');
  assert.equal(discardKind([c(7, 'S'), c(7, 'H')]), 'set');
  assert.equal(discardKind([c(7, 'S'), c(7, 'H'), c(7, 'D', 1)]), 'set');
  assert.equal(discardKind([joker(1), joker(2)]), 'set');
  assert.equal(discardKind([c(5, 'H'), c(3, 'H'), c(4, 'H')]), 'run');
  assert.equal(discardKind([c(1, 'C'), c(2, 'C'), c(3, 'C')]), 'run');
  assert.equal(discardKind([c(9, 'D'), c(10, 'D'), c(11, 'D'), c(12, 'D')]), 'run');
  assert.equal(discardKind([c(4, 'H'), c(5, 'H')]), null, 'a run needs 3 cards');
  assert.equal(discardKind([c(4, 'H'), c(5, 'H'), c(6, 'S')]), null, 'a run needs one suit');
  assert.equal(discardKind([c(4, 'H'), c(5, 'H'), c(7, 'H')]), null, 'a run has no gaps');
  assert.equal(discardKind([c(12, 'H'), c(13, 'H'), c(1, 'H')]), null, 'Ace is low only');
  assert.equal(discardKind([c(4, 'H'), joker(), c(6, 'H')]), null, 'Jokers are not wild');
  assert.equal(discardKind([c(4, 'H'), c(9, 'H')]), null);
});

test('dealing uses every card exactly once', () => {
  for (const decks of [1, 2, 3]) {
    const round = declare.startRound(['a', 'b', 'c'], { ...settings, decks });
    assert.equal(totalCards(round), decks * 54);
    for (const p of ['a', 'b', 'c']) assert.equal(round.hands[p].length, 5);
    assert.equal(round.pile.cards.length, 1, 'one card starts face up');
    const ids = [...Object.values(round.hands).flat(), ...round.deck, ...round.pile.cards].map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('a turn: put down, then take the top of the pile or a card from the deck', () => {
  const round = declare.startRound(['a', 'b', 'c'], settings);
  round.hands.a = [c(7, 'S'), c(7, 'H'), c(2, 'D'), c(9, 'C'), c(13, 'C')];
  const faceUp = round.pile.cards[0];

  assert.throws(() => declare.act(round, 'b', { type: 'move', put: [], take: 'deck' }, settings), /not your turn/);
  assert.throws(() => declare.act(round, 'a', { type: 'move', put: ['S7.0', 'D2.0'], take: 'deck' }, settings), /one card/);
  assert.throws(() => declare.act(round, 'a', { type: 'move', put: [], take: 'deck' }, settings), /at least one/);

  declare.act(round, 'a', { type: 'move', put: ['S7.0', 'H7.0'], take: 'pile' }, settings);
  assert.equal(round.hands.a.length, 4);
  assert.ok(round.hands.a.some((x) => x.id === faceUp.id), 'took the face-up card');
  assert.deepEqual(round.pile, { by: 'a', cards: [c(7, 'S'), c(7, 'H')] });
  assert.equal(round.order[round.turn], 'b');

  // b may only take the top card (the 7 of hearts, put down last).
  round.hands.b = [c(3, 'D'), c(4, 'D'), c(5, 'C'), c(6, 'C'), c(8, 'H')];
  declare.act(round, 'b', { type: 'move', put: ['D3.0'], take: 'pile' }, settings);
  assert.ok(round.hands.b.some((x) => x.id === 'H7.0'));
  assert.ok(!round.hands.b.some((x) => x.id === 'S7.0'));
  assert.ok(round.dead.some((x) => x.id === 'S7.0'), 'the card underneath is gone for good');

  const deckBefore = round.deck.length;
  declare.act(round, 'c', { type: 'move', put: [round.hands.c[0].id], take: 'deck' }, settings);
  assert.equal(round.deck.length, deckBefore - 1);
  assert.equal(round.lastMove.took, null, 'a card drawn from the deck stays hidden');
  assert.equal(round.order[round.turn], 'a');
  assert.equal(totalCards(round), 54);

  // Everyone can see every move made this round.
  const { log } = declare.view(round, 'b');
  assert.deepEqual(log.map((m) => m.by), ['a', 'b', 'c']);
  assert.deepEqual(log[0].put.map((x) => x.id), ['S7.0', 'H7.0']);
  assert.equal(log[1].took.id, 'H7.0', 'a card picked up from the pile is public');
  assert.equal(log[2].took, null, 'a deck draw is not');
});

test('when the deck runs out, the old discards are shuffled back in', () => {
  const round = declare.startRound(['a', 'b'], settings);
  round.dead.push(...round.deck.splice(0, round.deck.length - 1));
  for (let i = 0; i < 6; i++) {
    const p = round.order[round.turn];
    declare.act(round, p, { type: 'move', put: [round.hands[p][0].id], take: 'deck' }, settings);
    assert.equal(totalCards(round), 54);
  }
});

test('declaring and winning: declarer 0, everyone else scores their hand', () => {
  const round = declare.startRound(['a', 'b', 'c'], settings);
  round.hands = { a: [c(1), c(2)], b: [c(5), c(1, 'H')], c: [c(13), c(12)] };
  const { result } = declare.act(round, 'a', { type: 'declare' }, settings);
  assert.equal(result.won, true);
  assert.deepEqual(result.points, { a: 0, b: 6, c: 25 });
});

test('declaring and losing: penalty for declarer, 0 for anyone equal or lower', () => {
  const round = declare.startRound(['a', 'b', 'c', 'd'], settings);
  round.hands = { a: [c(3), c(4)], b: [c(7)], c: [c(5), joker()], d: [c(10)] };
  const { result } = declare.act(round, 'a', { type: 'declare' }, settings);
  assert.equal(result.won, false);
  assert.deepEqual(result.beatenBy.sort(), ['b', 'c']);
  assert.deepEqual(result.points, { a: 50, b: 0, c: 0, d: 10 });
});

test('a removed player hands the turn on correctly', () => {
  const round = declare.startRound(['a', 'b', 'c', 'd'], settings);
  round.turn = 2; // c
  declare.removePlayer(round, 'a');
  assert.equal(round.order[round.turn], 'c', 'someone earlier leaving keeps the turn');
  declare.removePlayer(round, 'c');
  assert.equal(round.order[round.turn], 'd', 'the player whose turn it was leaves: next player is up');
  declare.removePlayer(round, 'd');
  assert.equal(round.order[round.turn], 'b', 'the last seat leaves: wraps around');
  assert.equal(totalCards(round), 54);
  assert.deepEqual(declare.removePlayer(round, 'b'), { abort: true });
});

test('room: host starts, rounds rotate, scores add up', () => {
  const room = createRoom({ code: 'ABCDE', game: 'declare', hostToken: 'host-token-123456' });
  const a = join(room, 'host-token-123456', 'Asha');
  const b = join(room, 'guest-token-1234567', 'Ravi');
  const online = new Set([a, b]);
  assert.equal(room.hostId, a);
  assert.equal(join(room, 'guest-token-1234567', 'Ravi K'), b, 'rejoining keeps the seat');

  assert.throws(() => handle(room, b, { t: 'start' }, online), /Only the host/);
  handle(room, a, { t: 'settings', settings: { handSize: 99, decks: 2 } }, online);
  assert.equal(room.settings.handSize, 10, 'settings are kept in range');
  handle(room, a, { t: 'settings', settings: { handSize: 5 } }, online);

  handle(room, a, { t: 'start' }, online);
  assert.equal(room.round.order[0], a);
  assert.equal(view(room, b, online).table.hand.length, 5);
  assert.equal(view(room, b, online).table.counts[a], 5);
  assert.ok(!JSON.stringify(view(room, b, online)).includes('token'), 'tokens are never sent');

  room.round.hands[a] = [c(1)];
  room.round.hands[b] = [c(9)];
  handle(room, a, { t: 'act', action: { type: 'declare' } }, online);
  assert.equal(room.phase, 'roundEnd');
  assert.deepEqual(room.players.map((p) => p.score), [0, 9]);

  handle(room, a, { t: 'start' }, online);
  assert.equal(room.round.order[0], b, 'the next player starts the next round');

  room.round.hands[a] = [c(2)];
  room.round.hands[b] = [c(3)];
  handle(room, b, { t: 'act', action: { type: 'declare' } }, online);
  assert.deepEqual(room.players.map((p) => p.score), [0, 59]);

  handle(room, a, { t: 'end' }, online);
  assert.equal(room.phase, 'over');
  handle(room, a, { t: 'again' }, online);
  assert.equal(room.phase, 'lobby');
  assert.deepEqual(room.players.map((p) => p.score), [0, 0]);
});

test('room: if the host is offline, another player can run the game', () => {
  const room = createRoom({ code: 'ABCDE', game: 'declare', hostToken: 'host-token-123456' });
  const a = join(room, 'host-token-123456', 'Asha');
  const b = join(room, 'guest-token-1234567', 'Ravi');
  handle(room, b, { t: 'start' }, new Set([b]));
  assert.equal(room.phase, 'playing');
});

test('room: leaving mid-round keeps the round going, or stops it if too few remain', () => {
  const room = createRoom({ code: 'ABCDE', game: 'declare', hostToken: 'host-token-123456' });
  const a = join(room, 'host-token-123456', 'Asha');
  const b = join(room, 'guest-token-1234567', 'Ravi');
  const d = join(room, 'guest-token-7654321', 'Dev');
  const online = new Set([a, b, d]);
  handle(room, a, { t: 'start' }, online);
  handle(room, a, { t: 'kick', pid: d }, online);
  assert.equal(room.phase, 'playing');
  handle(room, b, { t: 'leave' }, online);
  assert.equal(room.phase, 'roundEnd');
  assert.equal(room.result.aborted, true);
});

test('rooms: close after 30 minutes with nothing happening, open pages or not', async () => {
  const { idleCheck, idleMinutes } = await import('../src/room.js');
  const min = 60 * 1000;
  const idle = 30 * min;
  const room = { active: 1_000_000 };

  // Something happened 10 minutes ago: check again 20 minutes from now.
  assert.deepEqual(idleCheck(room, room.active + 10 * min, idle, false), { next: room.active + idle, touch: false });
  // 30 minutes without anything: close.
  assert.deepEqual(idleCheck(room, room.active + idle, idle, false), { close: true });
  assert.deepEqual(idleCheck(room, room.active + 5 * idle, idle, false), { close: true });
  // Two people talking in voice chat count as something happening.
  const now = room.active + 2 * idle;
  assert.deepEqual(idleCheck(room, now, idle, true), { next: now + idle, touch: true });

  // The setting from wrangler.toml, with 30 when it's missing or not a number.
  assert.equal(idleMinutes('30'), 30);
  assert.equal(idleMinutes('5'), 5);
  assert.equal(idleMinutes('0.5'), 0.5);
  assert.equal(idleMinutes(undefined), 30);
  assert.equal(idleMinutes('soon'), 30);
  assert.equal(idleMinutes('-1'), 30);
});

test('declare sounds: the declarer cheers a win, the other players cheer a failed declare', () => {
  const won = { declarer: 'a', won: true, sums: { a: 4, b: 20, c: 31 } };
  const failed = { declarer: 'a', won: false, sums: { a: 25, b: 20, c: 31 } };
  // the declarer
  assert.equal(declareWentWell(won, 'a'), true);
  assert.equal(declareWentWell(failed, 'a'), false);
  // the other players in the round
  assert.equal(declareWentWell(won, 'b'), false);
  assert.equal(declareWentWell(failed, 'b'), true);
  assert.equal(declareWentWell(failed, 'c'), true); // even one who scores points this round
  // someone who joined mid-round and sat it out hears what the declarer hears
  assert.equal(declareWentWell(won, 'late'), true);
  assert.equal(declareWentWell(failed, 'late'), false);
});

test('declare sounds: a real failed declare is good news for the player who beat it', () => {
  const round = {
    order: ['a', 'b'],
    turn: 0,
    hands: { a: [c(9), c(8)], b: [c(2), c(3)] },
    deck: [],
    dead: [],
    pile: { by: null, cards: [c(5, 'H')] },
  };
  const { result } = declare.act(round, 'a', { type: 'declare' }, settings);
  assert.equal(result.won, false);
  assert.equal(declareWentWell(result, 'a'), false);
  assert.equal(declareWentWell(result, 'b'), true);
});
