// Card helpers shared by the server and the browser.
// A card is { id, r, s }: r = rank (1 = Ace ... 13 = King, 0 = Joker), s = suit (S H D C, X for Joker).

export const SUITS = ['S', 'H', 'D', 'C'];
export const SUIT_SYMBOL = { S: '♠', H: '♥', D: '♦', C: '♣', X: '★' };
export const RED_SUITS = new Set(['H', 'D']);

export function buildDecks(count) {
  const cards = [];
  for (let d = 0; d < count; d++) {
    for (const s of SUITS) {
      for (let r = 1; r <= 13; r++) cards.push({ id: `${s}${r}.${d}`, r, s });
    }
    cards.push({ id: `X1.${d}`, r: 0, s: 'X' }, { id: `X2.${d}`, r: 0, s: 'X' });
  }
  return cards;
}

function randomInt(max) {
  // Unbiased integer in [0, max) from the platform CSPRNG.
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let x;
  do {
    crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= limit);
  return x % max;
}

export function shuffle(cards) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

export function rankLabel(r) {
  if (r === 0) return 'Joker';
  if (r === 1) return 'A';
  if (r === 11) return 'J';
  if (r === 12) return 'Q';
  if (r === 13) return 'K';
  return String(r);
}

export function cardLabel(c) {
  return c.r === 0 ? 'Joker' : `${rankLabel(c.r)}${SUIT_SYMBOL[c.s]}`;
}

export function sortCards(cards) {
  const suitOrder = { S: 0, H: 1, C: 2, D: 3, X: 4 };
  return [...cards].sort((a, b) => a.r - b.r || suitOrder[a.s] - suitOrder[b.s] || (a.id < b.id ? -1 : 1));
}
