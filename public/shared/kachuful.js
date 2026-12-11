// Kachuful: say how many tricks you will win, then win exactly that many.
//
// Same module shape as declare.js. Each round goes:
//   bid:  in turn order, everyone says how many tricks they will win. The last player to bid (the
//         dealer) can't pick the number that makes all the bids add up to the cards in each hand.
//   play: the player after the dealer leads. Follow the suit that was led if you can. The highest
//         trump wins the trick, or else the highest card of the suit led. The winner leads next.
// Making your bid exactly scores a bonus plus the bid; anything else scores 0. Highest total wins.

import { buildDecks, shuffle, SUIT_SYMBOL } from './cards.js';
import { GameError } from './game-error.js';

// The trump suit changes every round, in the order of the game's name:
// KAali (spades), CHUkat (diamonds), FUli (clubs), Laal (hearts).
export const TRUMPS = ['S', 'D', 'C', 'H'];
export const TRUMP_NAME = { S: 'Kaali', D: 'Chukat', C: 'Fuli', H: 'Laal' };
const DECK_SIZE = 52;

// Ace is high.
export const power = (c) => (c.r === 1 ? 14 : c.r);

// The most cards each player gets: the host's setting, unless there aren't enough cards for everyone.
export function topCards(settings, playerCount) {
  return Math.max(1, Math.min(settings.maxCards, Math.floor(DECK_SIZE / Math.max(1, playerCount))));
}

// Every round of a game: 1 card each, then 2, up to the most, then back down to 1.
export function roundPlan(settings, playerCount) {
  const top = topCards(settings, playerCount);
  return Array.from({ length: 2 * top - 1 }, (_, i) => ({
    cards: i < top ? i + 1 : 2 * top - 1 - i,
    trump: TRUMPS[i % TRUMPS.length],
  }));
}

// Does card a beat card b, which is winning the trick so far?
function beats(a, b, lead, trump) {
  if (a.s === b.s) return power(a) > power(b);
  if (a.s === trump) return true;
  if (b.s === trump) return false;
  return a.s === lead;
}

export function trickWinner(trick, lead, trump) {
  let best = trick[0];
  for (const play of trick.slice(1)) if (beats(play.card, best.card, lead, trump)) best = play;
  return best.by;
}

// The cards a player may play now: the suit that was led, if they have any.
export function playable(hand, lead) {
  const follow = lead ? hand.filter((c) => c.s === lead) : [];
  return follow.length ? follow : hand;
}

// The one bid the last bidder can't make (it would make the bids add up to the cards), or null.
export function forbiddenBid(round) {
  if (round.step !== 'bid') return null;
  const left = round.order.filter((p) => !(p in round.bids));
  if (left.length !== 1) return null;
  const n = round.cards - Object.values(round.bids).reduce((a, b) => a + b, 0);
  return n >= 0 ? n : null;
}

const kachuful = {
  id: 'kachuful',
  name: 'Kachuful',
  tagline: 'Call how many tricks you will win, then win exactly that many.',
  minPlayers: 2,
  maxPlayers: 10,
  lowWins: false,
  settings: [
    { key: 'maxCards', label: 'Most cards per player', min: 1, max: 13, step: 1, default: 7, hint: '1 card, up to this, back to 1' },
    { key: 'bonus', label: 'Points for making your bid', min: 0, max: 100, step: 5, default: 10, hint: 'plus the number you bid' },
  ],

  // How many rounds a game has.
  rounds(settings, playerCount) {
    return roundPlan(settings, playerCount).length;
  },

  summary(settings, playerCount) {
    const n = Math.max(playerCount, 2);
    const top = topCards(settings, n);
    const capped = top < settings.maxCards ? ` (with ${n} players there are only enough cards for ${top} each)` : '';
    return top === 1
      ? 'One round with 1 card each.'
      : `${2 * top - 1} rounds: 1 card each, up to ${top}, then back down to 1${capped}.`;
  },

  checkStart() {
    return null;
  },

  // For the sounds at the end of a round: true if you made your bid exactly (claps), false if you
  // missed it (fah), null if you weren't dealt in.
  cheer(result, you) {
    return result.order?.includes(you) ? result.made.includes(you) : null;
  },

  // order: player ids, first bidder first (the dealer is last). index: how many rounds have been played.
  startRound(order, settings, index = 0) {
    const plan = roundPlan(settings, order.length);
    const { cards, trump } = plan[Math.min(index, plan.length - 1)];
    const deck = shuffle(buildDecks(1).filter((c) => c.s !== 'X'));
    const hands = Object.fromEntries(order.map((pid) => [pid, []]));
    for (let i = 0; i < cards; i++) {
      for (const pid of order) hands[pid].push(deck.pop());
    }
    return {
      index,
      cards,
      trump,
      order: [...order],
      dealer: order.at(-1),
      step: 'bid',
      turn: 0,
      hands,
      bids: {},
      won: Object.fromEntries(order.map((pid) => [pid, 0])),
      trick: [], // the trick being played: [{ by, card }]
      lead: null, // the suit led in this trick
      tricks: [], // finished tricks this round: { cards: [{ by, card }], lead, winner }
    };
  },

  // Returns { result } when the round is over, otherwise {}.
  act(round, pid, action, settings) {
    if (round.order[round.turn] !== pid) throw new GameError("It's not your turn.");
    if (action?.type === 'bid') {
      if (round.step !== 'bid') throw new GameError('Bidding is over for this round.');
      bid(round, pid, action.n);
      return {};
    }
    if (action?.type === 'play') {
      if (round.step !== 'play') throw new GameError('Everyone bids before the first card is played.');
      return play(round, pid, action.card, settings);
    }
    throw new GameError('Unknown action.');
  },

  // A player left or was removed mid-round: their cards and bid go, and the round carries on.
  // Returns { abort: true } if too few are left, or { result } if that finished the round.
  removePlayer(round, pid, settings) {
    const idx = round.order.indexOf(pid);
    if (idx < 0) return {};
    round.order.splice(idx, 1);
    delete round.hands[pid];
    delete round.bids[pid];
    delete round.won[pid];
    round.trick = round.trick.filter((t) => t.by !== pid);
    if (!round.trick.length) round.lead = null;
    if (round.order.length < 2) return { abort: true };

    if (round.step === 'bid') {
      nextBidder(round);
      return {};
    }
    if (idx < round.turn) round.turn -= 1;
    else if (round.turn >= round.order.length) round.turn = 0;
    // They may have been the only one still to play in this trick.
    if (round.trick.length === round.order.length) return finishTrick(round, settings);
    return {};
  },

  // What one player is allowed to see. Bids, tricks won and played cards are public; hands are not.
  view(round, pid) {
    const hand = round.hands[pid] ?? null;
    const myTurn = round.order[round.turn] === pid;
    return {
      order: round.order,
      turn: round.order[round.turn],
      step: round.step,
      no: round.index + 1,
      cards: round.cards,
      trump: round.trump,
      dealer: round.dealer,
      hand,
      counts: Object.fromEntries(round.order.map((p) => [p, round.hands[p].length])),
      bids: round.bids,
      won: round.won,
      trick: round.trick,
      lead: round.lead,
      tricks: round.tricks,
      forbidden: forbiddenBid(round),
      playable: round.step === 'play' && myTurn && hand ? playable(hand, round.lead).map((c) => c.id) : null,
    };
  },
};

function nextBidder(round) {
  const next = round.order.findIndex((p) => !(p in round.bids));
  if (next >= 0) {
    round.turn = next;
  } else {
    round.step = 'play';
    round.turn = 0; // the player after the dealer leads the first trick
  }
}

function bid(round, pid, n) {
  if (!Number.isInteger(n) || n < 0 || n > round.cards) throw new GameError(`Bid a number from 0 to ${round.cards}.`);
  if (n === forbiddenBid(round)) {
    throw new GameError(`You bid last, so you can't bid ${n}: the bids can't add up to ${round.cards}.`);
  }
  round.bids[pid] = n;
  nextBidder(round);
}

function play(round, pid, cardId, settings) {
  const hand = round.hands[pid];
  const card = hand.find((c) => c.id === cardId);
  if (!card) throw new GameError('That card is not in your hand.');
  if (!playable(hand, round.lead).includes(card)) {
    throw new GameError(`You have ${SUIT_SYMBOL[round.lead]}, so you must play one.`);
  }
  round.hands[pid] = hand.filter((c) => c !== card);
  if (!round.trick.length) round.lead = card.s;
  round.trick.push({ by: pid, card });
  if (round.trick.length < round.order.length) {
    round.turn = (round.turn + 1) % round.order.length;
    return {};
  }
  return finishTrick(round, settings);
}

function finishTrick(round, settings) {
  const winner = trickWinner(round.trick, round.lead, round.trump);
  round.won[winner] += 1;
  round.tricks.push({ cards: round.trick, lead: round.lead, winner });
  round.trick = [];
  round.lead = null;
  if (round.order.every((p) => round.hands[p].length === 0)) return { result: score(round, settings) };
  round.turn = round.order.indexOf(winner);
  return {};
}

function score(round, settings) {
  const points = {};
  for (const p of round.order) points[p] = round.won[p] === round.bids[p] ? settings.bonus + round.bids[p] : 0;
  return {
    order: round.order,
    cards: round.cards,
    trump: round.trump,
    bids: round.bids,
    won: round.won,
    points,
    made: round.order.filter((p) => round.won[p] === round.bids[p]),
    lastTrick: round.tricks.at(-1),
  };
}

export default kachuful;
