import { test } from 'node:test';
import assert from 'node:assert/strict';
import kachuful, { roundPlan, trickWinner, playable } from '../public/shared/kachuful.js';
import { createRoom, join, handle, view } from '../src/room.js';

const c = (r, s) => ({ id: `${s}${r}.0`, r, s });
const settings = { maxCards: 7, bonus: 10 };
const ids = (cards) => cards.map((x) => x.id);

// A round with chosen hands, so tricks can be played out exactly.
function setup(hands, trump = 'S') {
  const order = Object.keys(hands);
  const round = kachuful.startRound(order, settings, 0);
  Object.assign(round, { hands, trump, cards: hands[order[0]].length });
  return round;
}
const bid = (round, pid, n) => kachuful.act(round, pid, { type: 'bid', n }, settings);
const play = (round, pid, card) => kachuful.act(round, pid, { type: 'play', card: card.id }, settings);

test('rounds go 1 card up to the most and back, with trumps in Ka-Chu-Fu-L order', () => {
  const plan = roundPlan(settings, 4);
  assert.deepEqual(
    plan.map((p) => p.cards),
    [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1],
  );
  assert.deepEqual(
    plan.slice(0, 6).map((p) => p.trump),
    ['S', 'D', 'C', 'H', 'S', 'D'],
  );
  assert.equal(kachuful.rounds(settings, 4), 13);
  // Not enough cards for 10 players to get 7 each: the most is 5.
  assert.equal(Math.max(...roundPlan(settings, 10).map((p) => p.cards)), 5);
  assert.equal(kachuful.rounds({ ...settings, maxCards: 13 }, 4), 25);
  assert.equal(kachuful.rounds({ ...settings, maxCards: 1 }, 4), 1);
});

test('dealing: the right number of cards from one 52-card deck, no jokers', () => {
  const round = kachuful.startRound(['a', 'b', 'c', 'd'], settings, 2);
  assert.equal(round.cards, 3);
  assert.equal(round.trump, 'C');
  const all = Object.values(round.hands).flat();
  assert.equal(all.length, 12);
  assert.equal(new Set(ids(all)).size, 12);
  assert.ok(all.every((x) => x.s !== 'X'));
  assert.equal(round.dealer, 'd', 'the last player in turn order deals and bids last');
  const top = kachuful.startRound(['a', 'b', 'c', 'd'], { ...settings, maxCards: 13 }, 12);
  assert.equal(new Set(ids(Object.values(top.hands).flat())).size, 52, 'all 52 cards when everyone gets 13');
});

test('bidding: in turn, 0 up to the cards, and the dealer cannot make the bids add up', () => {
  const round = kachuful.startRound(['a', 'b', 'c'], settings, 2); // 3 cards each
  assert.throws(() => bid(round, 'b', 1), /not your turn/);
  for (const bad of [4, -1, '1', 1.5, null]) assert.throws(() => bid(round, 'a', bad), /from 0 to 3/);
  assert.throws(() => kachuful.act(round, 'a', { type: 'play', card: round.hands.a[0].id }, settings), /Everyone bids/);
  bid(round, 'a', 1);
  bid(round, 'b', 1);
  assert.equal(kachuful.view(round, 'c').forbidden, 1);
  assert.throws(() => bid(round, 'c', 1), /can't bid 1: the bids can't add up to 3/);
  bid(round, 'c', 3);
  assert.equal(round.step, 'play');
  assert.equal(round.order[round.turn], 'a', 'the player after the dealer leads');
  assert.throws(() => bid(round, 'a', 1), /not your turn|Bidding is over/);

  // If the others already bid more than the cards, the dealer can bid anything.
  const over = kachuful.startRound(['a', 'b'], settings, 0); // 1 card each
  bid(over, 'a', 1);
  assert.equal(kachuful.view(over, 'b').forbidden, 0);
  const over2 = kachuful.startRound(['a', 'b', 'c'], settings, 0);
  bid(over2, 'a', 1);
  bid(over2, 'b', 1);
  assert.equal(kachuful.view(over2, 'c').forbidden, null);
});

test('who wins a trick: trumps beat everything, else the highest card of the suit led', () => {
  const t = (...plays) => plays.map(([by, card]) => ({ by, card }));
  assert.equal(trickWinner(t(['a', c(10, 'H')], ['b', c(13, 'H')], ['c', c(1, 'H')]), 'H', 'S'), 'c', 'Ace is high');
  assert.equal(trickWinner(t(['a', c(10, 'H')], ['b', c(2, 'S')], ['c', c(1, 'H')]), 'H', 'S'), 'b', 'a low trump wins');
  assert.equal(trickWinner(t(['a', c(10, 'H')], ['b', c(2, 'S')], ['c', c(3, 'S')]), 'H', 'S'), 'c', 'the higher trump');
  assert.equal(trickWinner(t(['a', c(5, 'H')], ['b', c(1, 'D')], ['c', c(13, 'C')]), 'H', 'S'), 'a', 'other suits never win');
});

test('you must follow the suit led if you can', () => {
  const hand = [c(3, 'H'), c(9, 'H'), c(1, 'S'), c(4, 'D')];
  assert.deepEqual(ids(playable(hand, 'H')), ['H3.0', 'H9.0']);
  assert.deepEqual(ids(playable(hand, 'C')), ids(hand), 'no clubs: anything goes');
  assert.deepEqual(ids(playable(hand, null)), ids(hand), 'leading: anything goes');

  const round = setup({ a: [c(5, 'H'), c(2, 'C')], b: [c(9, 'H'), c(1, 'S')] });
  bid(round, 'a', 0);
  bid(round, 'b', 1);
  play(round, 'a', c(5, 'H'));
  assert.deepEqual(kachuful.view(round, 'b').playable, ['H9.0']);
  assert.throws(() => play(round, 'b', c(1, 'S')), /must play one/);
  assert.throws(() => play(round, 'b', c(7, 'D')), /not in your hand/);
});

test('a whole round: the trick winner leads next, and exact bids score bonus + bid', () => {
  // Trump is spades.
  const round = setup({
    a: [c(1, 'H'), c(2, 'D')],
    b: [c(5, 'H'), c(3, 'S')],
    c: [c(9, 'H'), c(13, 'D')],
  });
  bid(round, 'a', 1);
  bid(round, 'b', 0);
  assert.throws(() => bid(round, 'c', 1), /can't bid 1/);
  bid(round, 'c', 0);

  play(round, 'a', c(1, 'H'));
  play(round, 'b', c(5, 'H'));
  play(round, 'c', c(9, 'H'));
  assert.equal(round.tricks[0].winner, 'a');
  assert.equal(round.order[round.turn], 'a', 'the winner leads the next trick');
  assert.deepEqual(round.trick, []);

  play(round, 'a', c(2, 'D'));
  play(round, 'b', c(3, 'S')); // no diamonds: trumps it
  const { result } = play(round, 'c', c(13, 'D'));
  assert.equal(round.tricks[1].winner, 'b');
  assert.deepEqual(result.won, { a: 1, b: 1, c: 0 });
  assert.deepEqual(result.points, { a: 11, b: 0, c: 10 }, 'a made 1 (10+1), b missed, c made 0 (10)');
  assert.deepEqual(result.made, ['a', 'c']);
  assert.equal(result.lastTrick.winner, 'b');
});

test('players see their own hand, everyone else only card counts', () => {
  const round = kachuful.startRound(['a', 'b', 'c'], settings, 3);
  const v = kachuful.view(round, 'b');
  assert.equal(v.hand.length, 4);
  assert.deepEqual(v.counts, { a: 4, b: 4, c: 4 });
  const others = JSON.stringify(v).replace(JSON.stringify(v.hand), '');
  for (const card of [...round.hands.a, ...round.hands.c]) assert.ok(!others.includes(`"${card.id}"`));
  assert.equal(kachuful.view(round, 'x').hand, null, 'someone waiting for the next round sees no hand');
});

test('someone leaving mid-round: their cards and bid go, and the round carries on', () => {
  // While bidding: the next player still to bid is up.
  const bidding = kachuful.startRound(['a', 'b', 'c', 'd'], settings, 1);
  bid(bidding, 'a', 0);
  kachuful.removePlayer(bidding, 'b', settings);
  assert.equal(bidding.order[bidding.turn], 'c');
  bid(bidding, 'c', 1);
  kachuful.removePlayer(bidding, 'd', settings);
  assert.equal(bidding.step, 'play', 'the last bidder left, so play starts');
  assert.equal(bidding.order[bidding.turn], 'a');

  // While playing: if they were the only one still to play, the trick is finished without them.
  const round = setup({ a: [c(4, 'H'), c(2, 'C')], b: [c(9, 'H'), c(3, 'C')], c: [c(1, 'H'), c(5, 'C')] });
  bid(round, 'a', 0);
  bid(round, 'b', 1);
  bid(round, 'c', 0);
  play(round, 'a', c(4, 'H'));
  play(round, 'b', c(9, 'H'));
  assert.deepEqual(kachuful.removePlayer(round, 'c', settings), {});
  assert.equal(round.tricks[0].winner, 'b');
  assert.equal(round.order[round.turn], 'b');
  play(round, 'b', c(3, 'C'));
  const { result } = play(round, 'a', c(2, 'C'));
  assert.deepEqual(result.points, { a: 10, b: 0 });

  // The leader leaves after others followed: the suit led still counts.
  const led = setup({ a: [c(4, 'H')], b: [c(9, 'D')], c: [c(1, 'H')] });
  bid(led, 'a', 0);
  bid(led, 'b', 0);
  bid(led, 'c', 0);
  play(led, 'a', c(4, 'H'));
  play(led, 'b', c(9, 'D'));
  kachuful.removePlayer(led, 'a', settings);
  assert.equal(led.lead, 'H');
  const end = play(led, 'c', c(1, 'H'));
  assert.equal(end.result.won.c, 1);

  // The leader leaves before anyone followed: the next player leads afresh.
  const alone = setup({ a: [c(4, 'H')], b: [c(9, 'D')], c: [c(1, 'C')] });
  bid(alone, 'a', 0);
  bid(alone, 'b', 0);
  bid(alone, 'c', 0);
  play(alone, 'a', c(4, 'H'));
  kachuful.removePlayer(alone, 'a', settings);
  assert.equal(alone.lead, null);
  assert.equal(alone.order[alone.turn], 'b');

  // Leaving can also end the round, or stop it if one player is left.
  const last = setup({ a: [c(4, 'H')], b: [c(9, 'H')], c: [c(1, 'H')] });
  bid(last, 'a', 0);
  bid(last, 'b', 0);
  bid(last, 'c', 0);
  play(last, 'a', c(4, 'H'));
  play(last, 'b', c(9, 'H'));
  assert.ok(kachuful.removePlayer(last, 'c', settings).result);
  const two = kachuful.startRound(['a', 'b'], settings, 0);
  assert.deepEqual(kachuful.removePlayer(two, 'a', settings), { abort: true });
});

test('room: Kachuful plays its set rounds, then ends; highest total wins', () => {
  const room = createRoom({ code: 'ABCDE', game: 'kachuful', hostToken: 'host-token-123456' });
  const a = join(room, 'host-token-123456', 'Asha');
  const b = join(room, 'guest-token-1234567', 'Ravi');
  const online = new Set([a, b]);
  handle(room, a, { t: 'settings', settings: { maxCards: 2 } }, online);
  assert.equal(view(room, a, online).rounds, 3, '1, 2, 1 cards');

  const playRound = () => {
    while (room.phase === 'playing') {
      const t = view(room, room.round.order[room.round.turn], online).table;
      const action =
        t.step === 'bid'
          ? { type: 'bid', n: [0, 1, 2, 3].find((n) => n !== t.forbidden) }
          : { type: 'play', card: t.playable[0] };
      handle(room, t.turn, { t: 'act', action }, online);
    }
  };

  const cards = [];
  for (let i = 0; i < 3; i++) {
    handle(room, a, { t: 'start' }, online);
    const t = view(room, a, online).table;
    cards.push(t.cards);
    assert.equal(t.no, i + 1);
    assert.equal(room.roundNo, i + 1);
    playRound();
    assert.equal(room.phase, 'roundEnd');
  }
  assert.deepEqual(cards, [1, 2, 1]);
  assert.equal(view(room, a, online).lastRound, true);
  assert.throws(() => handle(room, a, { t: 'start' }, online), /last round/);
  const total = room.history.reduce((n, h) => n + h.points[a] + h.points[b], 0);
  assert.equal(total, room.players[0].score + room.players[1].score);
  handle(room, a, { t: 'end' }, online);
  assert.equal(room.phase, 'over');
});

test('room: a round stopped because players left is played again', () => {
  const room = createRoom({ code: 'ABCDE', game: 'kachuful', hostToken: 'host-token-123456' });
  const a = join(room, 'host-token-123456', 'Asha');
  const b = join(room, 'guest-token-1234567', 'Ravi');
  const d = join(room, 'guest-token-7654321', 'Dev');
  const online = new Set([a, b, d]);
  handle(room, a, { t: 'start' }, online);
  handle(room, a, { t: 'kick', pid: d }, online);
  assert.equal(room.phase, 'playing', 'two players left: the round carries on');
  handle(room, b, { t: 'leave' }, online);
  assert.equal(room.result.aborted, true);
  join(room, 'guest-token-1234567', 'Ravi');
  handle(room, a, { t: 'start' }, online);
  assert.equal(room.roundNo, 1);
  assert.equal(room.round.cards, 1, 'still the first round');
});

test('kachuful: listed on the home page, with the other games', async () => {
  const { GAME_LIST } = await import('../public/shared/games.js');
  assert.deepEqual(GAME_LIST.map((g) => g.id).sort(), ['declare', 'kaaditiri', 'kachuful', 'penfight']);
});

// Plays one round of a room's game with legal moves. Bids are random, but never the forbidden one.
// Returns the finished round.
function playRound(room, online) {
  handle(room, room.hostId, { t: 'start' }, online);
  const round = room.round;
  while (room.phase === 'playing') {
    const t = view(room, round.order[round.turn], online).table;
    let action;
    if (t.step === 'bid') {
      const options = Array.from({ length: t.cards + 1 }, (_, n) => n).filter((n) => n !== t.forbidden);
      action = { type: 'bid', n: options[Math.floor(Math.random() * options.length)] };
    } else {
      action = { type: 'play', card: t.playable[Math.floor(Math.random() * t.playable.length)] };
    }
    handle(room, t.turn, { t: 'act', action }, online);
  }
  return round;
}

// Plays every round of the game, calling onRound with each finished round and its result.
function playWholeGame(room, online, onRound) {
  do onRound(playRound(room, online), room.result);
  while (!view(room, room.hostId, online).lastRound);
}

function fourPlayerRoom() {
  const room = createRoom({ code: 'ABCDE', game: 'kachuful', hostToken: 'host-token-123456' });
  const tokens = ['host-token-123456', 'guest-token-111111', 'guest-token-222222', 'guest-token-333333'];
  const ids = tokens.map((tok, i) => join(room, tok, ['Asha', 'Ravi', 'Meera', 'Dev'][i]));
  return { room, ids, online: new Set(ids) };
}

const sum = (bids) => Object.values(bids).reduce((a, b) => a + b, 0);

test('bids never add up to the cards dealt, so someone misses every round (30 whole games)', () => {
  for (let game = 0; game < 30; game++) {
    const { room, online } = fourPlayerRoom();
    let rounds = 0;
    playWholeGame(room, online, (round, result) => {
      rounds++;
      assert.notEqual(sum(round.bids), round.cards, `round ${rounds}: bids ${JSON.stringify(round.bids)}`);
      assert.ok(result.made.length < result.order.length, 'at least one player missed their bid');
    });
    assert.equal(rounds, 13);
  }
  // The last bidder's forbidden number is exactly the one that would make the total equal the cards.
  for (let cards = 1; cards <= 7; cards++) {
    const round = kachuful.startRound(['a', 'b', 'c', 'd'], settings, cards - 1);
    bid(round, 'a', 0);
    bid(round, 'b', 1);
    bid(round, 'c', 0);
    const f = kachuful.view(round, 'd').forbidden;
    assert.equal(f, cards - 1);
    assert.throws(() => bid(round, 'd', f), /can't bid/);
  }
});

test('the dealer (who bids last) moves one seat clockwise every hand, and bidding starts after them', () => {
  const { room, ids, online } = fourPlayerRoom();
  const dealers = [];
  playWholeGame(room, online, (round) => {
    dealers.push(round.dealer);
    const seat = ids.indexOf(round.dealer);
    assert.equal(round.order[0], ids[(seat + 1) % 4], 'the player after the dealer bids first');
    assert.equal(round.order.at(-1), round.dealer, 'the dealer bids last');
  });
  assert.equal(dealers.length, 13);
  // Seats are in turn order (clockwise on screen), so the dealer is the next seat along each hand.
  for (let i = 1; i < dealers.length; i++) {
    assert.equal(ids.indexOf(dealers[i]), (ids.indexOf(dealers[i - 1]) + 1) % 4, `hand ${i + 1}`);
  }
});

test('the dealer keeps moving round when players leave', () => {
  const { room, ids, online } = fourPlayerRoom();
  const [a, b, c, d] = ids;
  assert.equal(playRound(room, online).dealer, d);
  assert.equal(playRound(room, online).dealer, a);
  // b started that hand, so b would deal next. b leaves: the next seat along, c, deals instead.
  handle(room, b, { t: 'leave' }, online);
  online.delete(b);
  const third = playRound(room, online);
  assert.equal(third.dealer, c);
  assert.deepEqual(third.order, [d, a, c]);
  // Someone who isn't next to deal leaving changes nothing: d (who started that hand) deals next.
  handle(room, a, { t: 'kick', pid: c }, online);
  online.delete(c);
  assert.equal(playRound(room, online).dealer, d);
});

test('kachuful sounds: claps if you made your bid exactly, fah if you missed, nothing if you sat out', () => {
  const result = { order: ['a', 'b', 'c'], made: ['a', 'c'] };
  assert.equal(kachuful.cheer(result, 'a'), true);
  assert.equal(kachuful.cheer(result, 'b'), false);
  assert.equal(kachuful.cheer(result, 'late'), null);
});
