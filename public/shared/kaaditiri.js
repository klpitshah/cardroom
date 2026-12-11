// Kaadi Tiri (also Kaali Teeri, "3 of spades"): bid for points, pick trump, call secret partners by
// naming cards, then win the points with them.
//
// Same module shape as declare.js. Each round goes:
//   bid:  starting after the dealer, each player raises the bid or passes. Passing is for the rest of
//         the round. When everyone else has passed, the last player left wins the bid. Nobody can bid
//         more than 250, every point in the deck. If nobody bids, the dealer must take it at the
//         lowest bid.
//   call: the winner of the bid picks trump and names cards they don't hold. Whoever holds a named
//         card is their partner, and nobody knows who that is until the card is played.
//   play: the winner of the bid leads. Follow the suit that was led if you can. The highest trump
//         wins the trick, or else the highest card of the suit led. The winner leads next.
// Points in tricks: 3♠ 30, every A K Q J 10 is 10, every 5 is 5 (250 in all). If the bidder's team
// takes at least the bid, each of them scores the bid; if not, each of them loses it. The others
// score 0.

import { buildDecks, shuffle, SUITS, SUIT_SYMBOL, cardLabel } from './cards.js';
import { GameError } from './game-error.js';
import { trickWinner, playable } from './kachuful.js';

export const TOTAL_POINTS = 250;

// How many points a card is worth when you win it in a trick.
export function cardPoints(c) {
  if (c.s === 'S' && c.r === 3) return 30;
  if (c.r === 1 || c.r >= 10) return 10;
  if (c.r === 5) return 5;
  return 0;
}

// Cards taken out when 52 doesn't share evenly between the players, in this order. None are worth
// points, so there are always 250 points to win.
const SPARE = ['C2', 'D2', 'H2', 'S2', 'C3', 'D3', 'H3', 'C4', 'D4', 'H4', 'S4'].map((id) => `${id}.0`);

// The deal for a number of players: the cards taken out, the cards each player gets, and how many
// partners the bidder calls (so the bidder's team is about half the table).
export function dealFor(playerCount) {
  const n = Math.max(1, playerCount);
  const out = 52 % n;
  return { removed: SPARE.slice(0, out), cards: (52 - out) / n, partners: Math.max(1, Math.floor(n / 2) - 1) };
}

const sumPoints = (cards) => cards.reduce((a, c) => a + cardPoints(c), 0);

// The players still in the bidding.
const bidding = (round) => round.order.filter((p) => !round.passed.includes(p));

// The lowest bid allowed now (you can always go straight to 250), or null at 250.
export function lowestBid(round) {
  if (!round.high) return round.minBid;
  return round.high.n < TOTAL_POINTS ? Math.min(round.high.n + round.bidStep, TOTAL_POINTS) : null;
}

// Whether the player whose turn it is may pass: not if everyone else has passed and nobody has bid.
function mayPass(round) {
  return !!round.high || bidding(round).length > 1;
}

const kaaditiri = {
  id: 'kaaditiri',
  name: 'Kaadi Tiri',
  tagline: 'Bid for points, call a secret partner, and chase the 3 of spades.',
  minPlayers: 4,
  maxPlayers: 8,
  lowWins: false,
  settings: [
    { key: 'minBid', label: 'Lowest bid', min: 50, max: 250, step: 5, default: 150, hint: 'out of 250 points' },
    { key: 'bidStep', label: 'Raise by at least', min: 5, max: 50, step: 5, default: 5, hint: 'points' },
  ],

  summary(settings, playerCount) {
    const n = Math.max(playerCount, 4);
    const { removed, cards, partners } = dealFor(n);
    const out = removed.length ? ` The ${removed.map((id) => cardLabel(cardOf(id))).join(' ')} are taken out so the cards deal evenly.` : '';
    return `With ${n} players: ${cards} cards each, and the bidder calls ${partners} partner${partners === 1 ? '' : 's'}.${out}`;
  },

  checkStart() {
    return null;
  },

  // For the sounds at the end of a round: the bidder's team cheers if they made the bid, everyone
  // else cheers if they didn't. null if you weren't dealt in.
  cheer(result, you) {
    if (!result.order?.includes(you)) return null;
    return result.team.includes(you) ? result.made : !result.made;
  },

  // order: player ids, first bidder first (the dealer is last). index: how many rounds have been played.
  startRound(order, settings, index = 0) {
    const { removed, cards, partners } = dealFor(order.length);
    const deck = shuffle(buildDecks(1).filter((c) => c.s !== 'X' && !removed.includes(c.id)));
    const hands = Object.fromEntries(order.map((pid) => [pid, []]));
    for (let i = 0; i < cards; i++) {
      for (const pid of order) hands[pid].push(deck.pop());
    }
    return {
      index,
      cards,
      removed,
      partnersNeeded: partners,
      minBid: settings.minBid,
      bidStep: settings.bidStep,
      order: [...order],
      dealer: order.at(-1),
      step: 'bid',
      turn: 0,
      hands,
      bids: {}, // each player's latest bid
      passed: [], // players out of the bidding
      high: null, // the bid to beat: { by, n }
      bidder: null, // who won the bid, and for how much
      bid: null,
      trump: null,
      called: [], // ids of the cards the bidder named
      holders: {}, // who holds each called card: secret until it's played
      partners: [], // the players in holders: with the bidder, they're the bidder's team
      revealed: [], // partners who have played a called card
      taken: Object.fromEntries(order.map((pid) => [pid, 0])), // points won in tricks
      trick: [], // the trick being played: [{ by, card }]
      lead: null, // the suit led in this trick
      tricks: [], // finished tricks this round: { cards: [{ by, card }], lead, winner, points }
    };
  },

  // Returns { result } when the round is over, otherwise {}.
  act(round, pid, action, settings) {
    if (round.order[round.turn] !== pid) throw new GameError("It's not your turn.");
    const type = action?.type;
    if (type === 'bid' || type === 'pass') {
      if (round.step !== 'bid') throw new GameError('Bidding is over for this round.');
      if (type === 'bid') bid(round, pid, action.n);
      else pass(round, pid);
      return {};
    }
    if (type === 'call') {
      if (round.step !== 'call') throw new GameError(round.step === 'bid' ? 'The bidding is not over yet.' : 'Trump and partners are already chosen.');
      call(round, action);
      return {};
    }
    if (type === 'play') {
      if (round.step !== 'play') throw new GameError('Cards are played once trump and partners are chosen.');
      return play(round, pid, action.card);
    }
    throw new GameError('Unknown action.');
  },

  // A player left or was removed mid-round. Every card counts in this game (points, and who the
  // partners are), so the round stops and nobody scores.
  removePlayer(round, pid) {
    return round.order.includes(pid) ? { abort: true } : {};
  },

  // What one player is allowed to see. Bids, tricks and points taken are public. Hands are not, and
  // nor is who the partners are until they play a called card (each partner knows it, of course).
  view(round, pid) {
    const hand = round.hands[pid] ?? null;
    const myTurn = round.order[round.turn] === pid;
    const bidTurn = round.step === 'bid' && myTurn && !!hand;
    return {
      order: round.order,
      turn: round.order[round.turn],
      step: round.step,
      no: round.index + 1,
      cards: round.cards,
      removed: round.removed,
      partnersNeeded: round.partnersNeeded,
      minBid: round.minBid,
      bidStep: round.bidStep,
      dealer: round.dealer,
      hand,
      counts: Object.fromEntries(round.order.map((p) => [p, round.hands[p].length])),
      bids: round.bids,
      passed: round.passed,
      high: round.high,
      lowest: bidTurn ? lowestBid(round) : null,
      canPass: bidTurn ? mayPass(round) : null,
      bidder: round.bidder,
      bid: round.bid,
      trump: round.trump,
      called: round.called,
      revealed: round.revealed,
      partner: round.partners.includes(pid), // you hold (or held) a called card
      taken: round.taken,
      trick: round.trick,
      lead: round.lead,
      tricks: round.tricks,
      playable: round.step === 'play' && myTurn && hand ? playable(hand, round.lead).map((c) => c.id) : null,
    };
  },
};

function cardOf(id) {
  const m = /^([SHDC])(\d{1,2})\.0$/.exec(id ?? '');
  return m && +m[2] >= 1 && +m[2] <= 13 ? { id, r: +m[2], s: m[1] } : null;
}

// After a bid or a pass: the next player still bidding, or the end of the bidding.
function nextBidder(round) {
  const left = bidding(round);
  const high = round.high;
  if (high && (high.n >= TOTAL_POINTS || (left.length === 1 && left[0] === high.by))) {
    round.bidder = high.by;
    round.bid = high.n;
    round.step = 'call';
    round.turn = round.order.indexOf(high.by);
    return;
  }
  const n = round.order.length;
  for (let k = 1; k <= n; k++) {
    const i = (round.turn + k) % n;
    if (!round.passed.includes(round.order[i])) {
      round.turn = i;
      return;
    }
  }
}

function bid(round, pid, n) {
  const low = lowestBid(round);
  if (low == null) throw new GameError(`The bid is already ${TOTAL_POINTS}, so you can only pass.`);
  if (!Number.isInteger(n) || n % 5 !== 0 || n < low || n > TOTAL_POINTS) {
    throw new GameError(`Bid ${low === TOTAL_POINTS ? TOTAL_POINTS : `from ${low} to ${TOTAL_POINTS}`}, in fives.`);
  }
  round.bids[pid] = n;
  round.high = { by: pid, n };
  nextBidder(round);
}

function pass(round, pid) {
  if (!mayPass(round)) throw new GameError(`Everyone else passed, so you have to bid at least ${round.minBid}.`);
  round.passed.push(pid);
  nextBidder(round);
}

function call(round, { trump, cards }) {
  if (!SUITS.includes(trump)) throw new GameError('Pick a trump suit.');
  const need = round.partnersNeeded;
  const pick = Array.isArray(cards) ? cards.map(cardOf) : [];
  if (pick.length !== need || pick.some((c) => !c)) {
    throw new GameError(`Call ${need} partner card${need === 1 ? '' : 's'}.`);
  }
  if (new Set(cards).size !== cards.length) throw new GameError('You named the same card twice.');
  if (pick.some((c) => round.removed.includes(c.id))) throw new GameError("That card was taken out of the deck, so nobody has it.");
  const mine = round.hands[round.bidder];
  if (pick.some((c) => mine.some((h) => h.id === c.id))) throw new GameError("You hold that card. Call one you don't have.");
  round.trump = trump;
  round.called = [...cards];
  round.holders = Object.fromEntries(cards.map((id) => [id, round.order.find((p) => round.hands[p].some((c) => c.id === id))]));
  round.partners = round.order.filter((p) => Object.values(round.holders).includes(p));
  round.step = 'play';
  round.turn = round.order.indexOf(round.bidder); // the bidder leads the first trick
}

function play(round, pid, cardId) {
  const hand = round.hands[pid];
  const card = hand.find((c) => c.id === cardId);
  if (!card) throw new GameError('That card is not in your hand.');
  if (!playable(hand, round.lead).includes(card)) {
    throw new GameError(`You have ${SUIT_SYMBOL[round.lead]}, so you must play one.`);
  }
  round.hands[pid] = hand.filter((c) => c !== card);
  if (!round.trick.length) round.lead = card.s;
  round.trick.push({ by: pid, card });
  if (round.called.includes(card.id) && !round.revealed.includes(pid)) round.revealed.push(pid);
  if (round.trick.length < round.order.length) {
    round.turn = (round.turn + 1) % round.order.length;
    return {};
  }
  return finishTrick(round);
}

function finishTrick(round) {
  const winner = trickWinner(round.trick, round.lead, round.trump);
  const points = sumPoints(round.trick.map((t) => t.card));
  round.taken[winner] += points;
  round.tricks.push({ cards: round.trick, lead: round.lead, winner, points });
  round.trick = [];
  round.lead = null;
  if (round.order.every((p) => round.hands[p].length === 0)) return { result: score(round) };
  round.turn = round.order.indexOf(winner);
  return {};
}

function score(round) {
  const team = [round.bidder, ...round.partners];
  const teamPoints = team.reduce((a, p) => a + round.taken[p], 0);
  const made = teamPoints >= round.bid;
  const points = Object.fromEntries(round.order.map((p) => [p, team.includes(p) ? (made ? round.bid : -round.bid) : 0]));
  return {
    order: round.order,
    bidder: round.bidder,
    bid: round.bid,
    trump: round.trump,
    called: round.called,
    holders: round.holders,
    partners: round.partners,
    team,
    teamPoints,
    made,
    taken: round.taken,
    points,
    lastTrick: round.tricks.at(-1),
  };
}

export default kaaditiri;
