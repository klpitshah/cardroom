// Declare: keep your hand low, and call it at the right moment.
//
// Every game module has the same shape (see games.js), so more games can sit beside this one:
//   settings, checkStart, startRound, act, removePlayer, view
// and may add rounds (how many rounds a game has) and summary (a line for the lobby).
// Rounds are plain JSON so the server can store them as they are.

import { buildDecks, shuffle } from './cards.js';
import { GameError } from './game-error.js';

// A = 1, 2-10 face value, J = 11, Q = 12, K = 13, Joker = 0.
export const cardValue = (c) => c.r;
export const handValue = (cards) => cards.reduce((sum, c) => sum + cardValue(c), 0);

// What a group of cards put down together counts as, or null if it is not allowed:
//   single: one card
//   set:    two or more cards of the same number
//   run:    three or more cards in a row, all of one suit (Ace is low only, Jokers are not wild)
export function discardKind(cards) {
  if (!cards.length) return null;
  if (cards.length === 1) return 'single';
  if (cards.every((c) => c.r === cards[0].r)) return 'set';
  if (cards.length >= 3 && cards.every((c) => c.r !== 0 && c.s === cards[0].s)) {
    const ranks = cards.map((c) => c.r).sort((a, b) => a - b);
    if (ranks.every((r, i) => r === ranks[0] + i)) return 'run';
  }
  return null;
}

// Whether a finished declare (a round result) is good news for player `you`, for the sounds:
//   you declared:          good if you won
//   someone else declared: good if they failed
//   you sat the round out: you hear what the declarer hears
export function declareWentWell(result, you) {
  const against = result.declarer !== you && you in (result.sums ?? {});
  return against ? !result.won : !!result.won;
}

export const DISCARD_RULE ='Put down one card, cards of the same number, or 3+ in a row of one suit.';

const declare = {
  id: 'declare',
  name: 'Declare',
  tagline: 'Keep your hand low. Call it at the right moment.',
  minPlayers: 2,
  maxPlayers: 12,
  lowWins: true,
  settings: [
    { key: 'decks', label: 'Decks', min: 1, max: 4, step: 1, default: 1, hint: '52 cards + 2 jokers each' },
    { key: 'handSize', label: 'Cards per player', min: 2, max: 10, step: 1, default: 5 },
    { key: 'penalty', label: 'Failed declare penalty', min: 0, max: 500, step: 5, default: 50, hint: 'points' },
  ],

  // Someone sitting out a round adds the average of the points the others scored in it (rounded).
  sitOutPoints(points) {
    const all = Object.values(points);
    return all.length ? Math.round(all.reduce((a, b) => a + b, 0) / all.length) : 0;
  },

  // For the sounds at the end of a round: true for claps, false for fah (see declareWentWell).
  cheer(result, you) {
    return result.declarer ? declareWentWell(result, you) : null;
  },

  checkStart(settings, playerCount) {
    const left = settings.decks * 54 - playerCount * settings.handSize - 1;
    if (left < Math.max(5, playerCount)) {
      return `Not enough cards for ${playerCount} players. Add a deck or deal fewer cards.`;
    }
    return null;
  },

  // order: player ids, first player first.
  startRound(order, settings) {
    const deck = shuffle(buildDecks(settings.decks));
    const hands = Object.fromEntries(order.map((pid) => [pid, []]));
    for (let i = 0; i < settings.handSize; i++) {
      for (const pid of order) hands[pid].push(deck.pop());
    }
    return {
      order: [...order],
      turn: 0,
      hands,
      deck, // draw pile, top card last
      dead: [], // cards nobody can take any more; shuffled back in when the deck runs out
      pile: { by: null, cards: [deck.pop()] }, // what the previous player put down, top card last
      lastMove: null,
      lastDraw: null,
      log: [], // every move this round: { by, put, kind, took } (took is null for a hidden deck draw)
      moves: 0,
    };
  },

  // Returns { result } when the round is over, otherwise {}.
  act(round, pid, action, settings) {
    if (round.order[round.turn] !== pid) throw new GameError("It's not your turn.");
    if (action?.type === 'move') return move(round, pid, action);
    if (action?.type === 'declare') return { result: score(round, pid, settings) };
    throw new GameError('Unknown action.');
  },

  // A player left or was removed mid-round. Returns { abort: true } if the round can't go on.
  removePlayer(round, pid) {
    const idx = round.order.indexOf(pid);
    if (idx < 0) return {};
    round.dead.push(...round.hands[pid]);
    delete round.hands[pid];
    round.order.splice(idx, 1);
    if (idx < round.turn) round.turn -= 1;
    else if (round.turn >= round.order.length) round.turn = 0;
    return round.order.length < 2 ? { abort: true } : {};
  },

  // What one player is allowed to see.
  view(round, pid) {
    return {
      order: round.order,
      turn: round.order[round.turn],
      hand: round.hands[pid] ?? null,
      counts: Object.fromEntries(round.order.map((p) => [p, round.hands[p].length])),
      deck: round.deck.length,
      canDraw: round.deck.length + round.dead.length > 0,
      pile: round.pile,
      lastMove: round.lastMove,
      log: round.log ?? [],
      drawn: round.lastDraw?.by === pid ? round.lastDraw.id : null,
      moves: round.moves,
    };
  },
};

function refill(round) {
  if (round.deck.length || !round.dead.length) return;
  round.deck = shuffle(round.dead);
  round.dead = [];
}

function move(round, pid, { put, take }) {
  const hand = round.hands[pid];
  if (!Array.isArray(put) || put.length === 0) throw new GameError('Choose at least one card to put down.');
  if (new Set(put).size !== put.length) throw new GameError('You chose the same card twice.');
  const cards = put.map((id) => hand.find((c) => c.id === id));
  if (cards.some((c) => !c)) throw new GameError('That card is not in your hand.');
  const kind = discardKind(cards);
  if (!kind) throw new GameError(DISCARD_RULE);

  let taken;
  if (take === 'pile') {
    if (!round.pile.cards.length) throw new GameError('There is nothing to pick up.');
    taken = round.pile.cards.pop(); // only the top card can be taken
  } else if (take === 'deck') {
    refill(round);
    if (!round.deck.length) throw new GameError('The deck is empty. Pick up from the pile instead.');
    taken = round.deck.pop();
  } else {
    throw new GameError('Pick a card from the deck or the pile.');
  }

  round.dead.push(...round.pile.cards);
  round.hands[pid] = hand.filter((c) => !put.includes(c.id)).concat(taken);
  round.pile = { by: pid, cards: [...cards] }; // in the order chosen; the last one is on top
  round.lastMove = { by: pid, put: cards, kind, took: take === 'pile' ? taken : null };
  (round.log ??= []).push(round.lastMove);
  round.lastDraw = { by: pid, id: taken.id };
  round.moves += 1;
  round.turn = (round.turn + 1) % round.order.length;
  refill(round);
  return {};
}

// The declarer wins only if every other hand is strictly higher.
function score(round, declarer, settings) {
  const sums = Object.fromEntries(round.order.map((p) => [p, handValue(round.hands[p])]));
  const declared = sums[declarer];
  const beatenBy = round.order.filter((p) => p !== declarer && sums[p] <= declared);
  const won = beatenBy.length === 0;
  const points = {};
  for (const p of round.order) {
    if (p === declarer) points[p] = won ? 0 : settings.penalty;
    else if (!won && sums[p] <= declared) points[p] = 0;
    else points[p] = sums[p];
  }
  return { declarer, declared, won, beatenBy, sums, points, hands: round.hands };
}

export default declare;
