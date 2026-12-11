import { test } from 'node:test';
import assert from 'node:assert/strict';
import kaaditiri, { cardPoints, dealFor, lowestBid, TOTAL_POINTS } from '../public/shared/kaaditiri.js';
import { buildDecks } from '../public/shared/cards.js';
import { GAME_LIST } from '../public/shared/games.js';
import { createRoom, join, handle, view } from '../src/room.js';

const c = (r, s) => ({ id: `${s}${r}.0`, r, s });
const settings = { minBid: 150, bidStep: 5 };
const ids = (cards) => cards.map((x) => x.id);
const sum = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);

const act = (round, pid, action) => kaaditiri.act(round, pid, action, settings);
const bid = (round, pid, n) => act(round, pid, { type: 'bid', n });
const pass = (round, pid) => act(round, pid, { type: 'pass' });
const call = (round, pid, trump, cards) => act(round, pid, { type: 'call', trump, cards: ids(cards) });
const play = (round, pid, card) => act(round, pid, { type: 'play', card: card.id });

// A round with chosen hands, so it can be played out exactly.
function setup(hands) {
  const order = Object.keys(hands);
  const round = kaaditiri.startRound(order, settings, 0);
  Object.assign(round, { hands, cards: hands[order[0]].length });
  return round;
}

test('points: 3 of spades 30, A K Q J 10 are 10, 5s are 5, and 250 in the deck', () => {
  assert.equal(cardPoints(c(3, 'S')), 30);
  assert.equal(cardPoints(c(3, 'H')), 0);
  for (const r of [1, 10, 11, 12, 13]) assert.equal(cardPoints(c(r, 'D')), 10);
  assert.equal(cardPoints(c(5, 'C')), 5);
  for (const r of [2, 4, 6, 7, 8, 9]) assert.equal(cardPoints(c(r, 'S')), 0);
  const deck = buildDecks(1).filter((x) => x.s !== 'X');
  assert.equal(deck.reduce((a, x) => a + cardPoints(x), 0), TOTAL_POINTS);
});

test('dealing: everyone gets the same number of cards, and only cards worth nothing are taken out', () => {
  const partners = { 4: 1, 5: 1, 6: 2, 7: 2, 8: 3 };
  for (let n = 4; n <= 8; n++) {
    const deal = dealFor(n);
    assert.equal(deal.cards * n + deal.removed.length, 52, `${n} players`);
    assert.equal(deal.partners, partners[n], `${n} players call ${partners[n]}`);
    const order = Array.from({ length: n }, (_, i) => `p${i}`);
    const round = kaaditiri.startRound(order, settings, 0);
    const all = Object.values(round.hands).flat();
    assert.equal(new Set(ids(all)).size, 52 - deal.removed.length);
    assert.ok(all.every((x) => x.s !== 'X' && !deal.removed.includes(x.id)));
    assert.equal(all.reduce((a, x) => a + cardPoints(x), 0), TOTAL_POINTS, 'all 250 points are always dealt');
    assert.equal(round.dealer, order.at(-1));
  }
  assert.deepEqual(dealFor(5).removed, ['C2.0', 'D2.0']);
  assert.deepEqual(dealFor(4).removed, []);
});

test('bidding: in turn, at least the lowest bid, up in steps, and passing is for the whole round', () => {
  const round = kaaditiri.startRound(['a', 'b', 'c', 'd'], settings, 0);
  assert.throws(() => bid(round, 'b', 150), /not your turn/);
  for (const bad of [145, 152, 255, '150', null]) assert.throws(() => bid(round, 'a', bad), /from 150 to 250, in fives/);
  assert.throws(() => act(round, 'a', { type: 'call', trump: 'S', cards: [] }), /bidding is not over/);
  bid(round, 'a', 150);
  assert.equal(kaaditiri.view(round, 'b').lowest, 155);
  assert.throws(() => bid(round, 'b', 150), /from 155/);
  bid(round, 'b', 170);
  pass(round, 'c');
  bid(round, 'd', 175);
  assert.equal(round.order[round.turn], 'a', 'back to a; c has passed');
  pass(round, 'a');
  assert.equal(round.order[round.turn], 'b', 'c is skipped');
  pass(round, 'b');
  assert.equal(round.step, 'call', 'everyone else passed: d wins the bid');
  assert.equal(round.bidder, 'd');
  assert.equal(round.bid, 175);
  assert.equal(round.order[round.turn], 'd');
  assert.deepEqual(round.bids, { a: 150, b: 170, d: 175 });

  // Bids always go up by the step, but can go straight to 250, and 250 ends the bidding at once.
  const big = kaaditiri.startRound(['a', 'b', 'c', 'd'], { minBid: 150, bidStep: 20 }, 0);
  act(big, 'a', { type: 'bid', n: 240 });
  assert.equal(lowestBid(big), 250);
  act(big, 'b', { type: 'bid', n: 250 });
  assert.equal(big.step, 'call');
  assert.equal(big.bidder, 'b');
});

test('if nobody bids, the dealer has to take it at the lowest bid', () => {
  const round = kaaditiri.startRound(['a', 'b', 'c', 'd'], settings, 0);
  pass(round, 'a');
  pass(round, 'b');
  pass(round, 'c');
  assert.equal(kaaditiri.view(round, 'd').canPass, false);
  assert.equal(kaaditiri.view(round, 'd').lowest, 150);
  assert.throws(() => pass(round, 'd'), /Everyone else passed, so you have to bid at least 150/);
  bid(round, 'd', 150);
  assert.equal(round.bidder, 'd');
  assert.equal(round.step, 'call');
});

test('calling: trump and the right number of cards the bidder does not hold, then the bidder leads', () => {
  const hands = {
    a: [c(1, 'S'), c(3, 'S'), c(10, 'H')],
    b: [c(1, 'H'), c(2, 'C'), c(4, 'D')],
    c: [c(13, 'C'), c(5, 'D'), c(9, 'S')],
    d: [c(1, 'D'), c(12, 'H'), c(6, 'C')],
  };
  const round = setup(hands);
  pass(round, 'a');
  bid(round, 'b', 150);
  pass(round, 'c');
  pass(round, 'd');
  assert.equal(round.bidder, 'b');
  assert.throws(() => call(round, 'a', 'S', [c(1, 'S')]), /not your turn/);
  assert.throws(() => call(round, 'b', 'X', [c(1, 'S')]), /Pick a trump suit/);
  assert.throws(() => call(round, 'b', 'S', []), /Call 1 partner card/);
  assert.throws(() => call(round, 'b', 'S', [c(1, 'S'), c(3, 'S')]), /Call 1 partner card/);
  assert.throws(() => call(round, 'b', 'S', [c(1, 'H')]), /You hold that card/);
  assert.throws(() => act(round, 'b', { type: 'call', trump: 'S', cards: ['Z9.0'] }), /Call 1 partner card/);
  assert.throws(() => play(round, 'b', c(1, 'H')), /once trump and partners are chosen/);
  call(round, 'b', 'H', [c(3, 'S')]);
  assert.equal(round.step, 'play');
  assert.equal(round.trump, 'H');
  assert.deepEqual(round.partners, ['a']);
  assert.equal(round.order[round.turn], 'b', 'the bidder leads');

  // With 5 players the 2♣ and 2♦ are out, and nobody can be called with them.
  const five = kaaditiri.startRound(['a', 'b', 'c', 'd', 'e'], settings, 0);
  for (const p of ['a', 'b', 'c', 'd']) pass(five, p);
  bid(five, 'e', 150);
  assert.throws(() => call(five, 'e', 'S', [c(2, 'C')]), /taken out of the deck/);

  // 6 players call 2 cards, and can't name the same one twice.
  const six = kaaditiri.startRound(['a', 'b', 'c', 'd', 'e', 'f'], settings, 0);
  for (const p of ['a', 'b', 'c', 'd', 'e']) pass(six, p);
  bid(six, 'f', 150);
  const notMine = buildDecks(1).filter((x) => x.s !== 'X' && cardPoints(x) && !six.hands.f.some((h) => h.id === x.id));
  assert.throws(() => call(six, 'f', 'S', [notMine[0], notMine[0]]), /same card twice/);
  call(six, 'f', 'S', notMine.slice(0, 2));
  assert.ok(six.partners.length >= 1 && six.partners.length <= 2);
});

test('partners stay secret until they play a called card, except to themselves', () => {
  const hands = {
    a: [c(1, 'S'), c(3, 'S')],
    b: [c(1, 'H'), c(2, 'C')],
    c: [c(13, 'C'), c(5, 'D')],
    d: [c(1, 'D'), c(12, 'H')],
  };
  const round = setup(hands);
  pass(round, 'a');
  bid(round, 'b', 150);
  pass(round, 'c');
  pass(round, 'd');
  call(round, 'b', 'H', [c(3, 'S')]); // a holds 3♠
  for (const p of ['b', 'c', 'd']) {
    const v = kaaditiri.view(round, p);
    assert.equal(v.partner, false, `${p} is not a partner`);
    assert.deepEqual(v.revealed, []);
    assert.ok(!JSON.stringify(v).includes('"holders"') && !JSON.stringify(v).includes('"partners"'), 'no secret lists in the view');
  }
  assert.equal(kaaditiri.view(round, 'a').partner, true);

  play(round, 'b', c(1, 'H'));
  play(round, 'c', c(5, 'D'));
  play(round, 'd', c(12, 'H'));
  assert.deepEqual(round.revealed, []);
  play(round, 'a', c(3, 'S')); // no hearts, so a plays the 3♠ and shows who they are
  assert.deepEqual(kaaditiri.view(round, 'c').revealed, ['a']);
});

test('tricks: follow suit, trumps win, the winner takes the points and leads', () => {
  const hands = {
    a: [c(10, 'C'), c(2, 'H')],
    b: [c(5, 'C'), c(1, 'D')],
    c: [c(3, 'C'), c(13, 'D')],
    d: [c(1, 'C'), c(4, 'H')],
  };
  const round = setup(hands);
  bid(round, 'a', 150);
  for (const p of ['b', 'c', 'd']) pass(round, p);
  call(round, 'a', 'H', [c(1, 'C')]);
  play(round, 'a', c(10, 'C'));
  assert.throws(() => play(round, 'b', c(1, 'D')), /You have ♣, so you must play one/);
  play(round, 'b', c(5, 'C'));
  play(round, 'c', c(3, 'C'));
  play(round, 'd', c(1, 'C'));
  assert.equal(round.taken.d, 25, 'A♣ wins: 10 + 5 + 0 + 10');
  assert.equal(round.order[round.turn], 'd', 'the winner leads');
  assert.deepEqual(round.revealed, ['d']);
  play(round, 'd', c(4, 'H'));
  play(round, 'a', c(2, 'H'));
  play(round, 'b', c(1, 'D'));
  const { result } = play(round, 'c', c(13, 'D'));
  assert.equal(round.tricks.at(-1).winner, 'd', 'the 4 of trumps beats the 2');
  assert.equal(result.teamPoints, 45);
  assert.equal(result.made, false, '45 is short of 150');
  assert.deepEqual(result.team, ['a', 'd']);
  assert.deepEqual(result.points, { a: -150, b: 0, c: 0, d: -150 });
});

test('scoring: the whole team scores the bid if they take it, and one player can hold two called cards', () => {
  // 6 players, 2 partner cards, both with b. The team is a (bidder) and b.
  const hands = {
    a: [c(1, 'S')],
    b: [c(1, 'H')],
    c: [c(10, 'S')],
    d: [c(3, 'S')],
    e: [c(5, 'S')],
    f: [c(2, 'S')],
  };
  const round = setup(hands);
  bid(round, 'a', 150);
  for (const p of ['b', 'c', 'd', 'e', 'f']) pass(round, p);
  round.hands.b.push(c(13, 'H'));
  call(round, 'a', 'S', [c(1, 'H'), c(13, 'H')]);
  assert.deepEqual(round.partners, ['b']);
  round.taken = { a: 100, b: 60, c: 0, d: 0, e: 0, f: 0 }; // as if earlier tricks went their way
  round.hands.b = [c(1, 'H')];
  play(round, 'a', c(1, 'S'));
  play(round, 'b', c(1, 'H'));
  play(round, 'c', c(10, 'S'));
  play(round, 'd', c(3, 'S'));
  play(round, 'e', c(5, 'S'));
  const { result } = play(round, 'f', c(2, 'S'));
  assert.equal(result.teamPoints, 100 + 60 + 65, 'the A♠ wins A♠ A♥ 10♠ 3♠ 5♠ 2♠: 65');
  assert.equal(result.made, true);
  assert.deepEqual(result.points, { a: 150, b: 150, c: 0, d: 0, e: 0, f: 0 });
  assert.deepEqual(result.holders, { 'H1.0': 'b', 'H13.0': 'b' });
});

test('sounds: the bidder\'s team cheers a made bid, everyone else cheers a missed one', () => {
  const made = { order: ['a', 'b', 'c', 'd'], team: ['a', 'c'], made: true };
  assert.equal(kaaditiri.cheer(made, 'a'), true);
  assert.equal(kaaditiri.cheer(made, 'c'), true);
  assert.equal(kaaditiri.cheer(made, 'b'), false);
  const missed = { ...made, made: false };
  assert.equal(kaaditiri.cheer(missed, 'a'), false);
  assert.equal(kaaditiri.cheer(missed, 'd'), true);
  assert.equal(kaaditiri.cheer(made, 'late'), null, 'not dealt in: nothing');
});

// A random legal move for the player whose turn it is, from what they can see.
function randomAction(v) {
  if (v.step === 'bid') {
    const raise = v.lowest != null && Math.random() < 0.4;
    return raise || !v.canPass ? { type: 'bid', n: v.lowest } : { type: 'pass' };
  }
  if (v.step === 'call') {
    const free = buildDecks(1).filter((x) => x.s !== 'X' && !v.removed.includes(x.id) && !v.hand.some((h) => h.id === x.id));
    const cards = ids(free.sort(() => Math.random() - 0.5).slice(0, v.partnersNeeded));
    return { type: 'call', trump: 'SHDC'[Math.floor(Math.random() * 4)], cards };
  }
  return { type: 'play', card: v.playable[Math.floor(Math.random() * v.playable.length)] };
}

// Plays one round with random legal moves. Returns the result.
function randomRound(round) {
  for (let guard = 0; guard < 1000; guard++) {
    const pid = round.order[round.turn];
    const { result } = kaaditiri.act(round, pid, randomAction(kaaditiri.view(round, pid)), settings);
    if (result) return result;
  }
  throw new Error('the round never ended');
}

test('random whole rounds, 4 to 8 players: every point is taken, and the scores follow the bid', () => {
  for (let i = 0; i < 100; i++) {
    const n = 4 + (i % 5);
    const order = Array.from({ length: n }, (_, k) => `p${k}`);
    const res = randomRound(kaaditiri.startRound(order, settings, 0));
    assert.equal(sum(res.taken), TOTAL_POINTS);
    assert.ok(res.bid >= 150 && res.bid <= 250);
    assert.ok(res.team.length >= 2 && res.team.length <= 1 + dealFor(n).partners);
    assert.equal(res.made, res.teamPoints >= res.bid);
    for (const p of order) assert.equal(res.points[p], res.team.includes(p) ? (res.made ? res.bid : -res.bid) : 0);
  }
});

test('in a room: listed on the home page, needs 4 players, and a player leaving stops the round', () => {
  assert.ok(GAME_LIST.some((g) => g.id === 'kaaditiri'));
  const room = createRoom({ code: 'KTKTK', game: 'kaaditiri', hostToken: 'host-token-aaaaaaaa' });
  const a = join(room, 'host-token-aaaaaaaa', 'Asha');
  const b = join(room, 'player-token-bbbbbbbb', 'Ravi');
  const cc = join(room, 'player-token-cccccccc', 'Meera');
  const online = new Set([a, b, cc]);
  assert.throws(() => handle(room, a, { t: 'start' }, online), /at least 4 players/);
  const d = join(room, 'player-token-dddddddd', 'Dev');
  online.add(d);
  handle(room, a, { t: 'start' }, online);
  assert.equal(room.phase, 'playing');
  assert.equal(view(room, b, online).table.step, 'bid');
  assert.equal(view(room, b, online).table.hand.length, 13);

  handle(room, cc, { t: 'leave' }, online);
  assert.equal(room.phase, 'roundEnd');
  assert.deepEqual(room.result, { no: 1, aborted: true, left: 'Meera' });
  assert.equal(room.history.length, 0, 'no points were given');
});

test('in a room: a whole round scores into the totals, and the dealer moves along', () => {
  const room = createRoom({ code: 'KTKTL', game: 'kaaditiri', hostToken: 'host-token-aaaaaaaa' });
  const players = ['host-token-aaaaaaaa', 'player-token-bbbbbbbb', 'player-token-cccccccc', 'player-token-dddddddd'].map((tok, i) =>
    join(room, tok, `P${i}`),
  );
  const online = new Set(players);
  const dealers = [];
  for (let k = 0; k < 3; k++) {
    handle(room, players[0], { t: 'start' }, online);
    dealers.push(room.round.dealer);
    for (let guard = 0; room.phase === 'playing' && guard < 1000; guard++) {
      const t = view(room, players[0], online).table;
      handle(room, t.turn, { t: 'act', action: randomAction(view(room, t.turn, online).table) }, online);
    }
    assert.equal(room.phase, 'roundEnd');
    assert.equal(sum(room.result.taken), TOTAL_POINTS);
  }
  assert.deepEqual(dealers, [players[3], players[0], players[1]], 'the dealer moves one seat along');
  assert.equal(room.history.length, 3);
  const totals = Object.fromEntries(room.players.map((p) => [p.id, p.score]));
  for (const p of players) assert.equal(totals[p], room.history.reduce((a, h) => a + h.points[p], 0));
  assert.equal(view(room, players[0], online).rounds, null, 'no set number of rounds: the host ends the game');
});
