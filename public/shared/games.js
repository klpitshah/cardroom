// All the games the site offers. Add a new game module here and it shows up on the home page.
import declare from './declare.js';
import kachuful from './kachuful.js';
import kaaditiri from './kaaditiri.js';
import penfight from './penfight.js';

export const GAMES = { [declare.id]: declare, [kachuful.id]: kachuful, [kaaditiri.id]: kaaditiri, [penfight.id]: penfight };
export const DEFAULT_GAME = declare.id;

// Games that work but aren't on the home page yet, while they're being tested: add a game's id here
// to hide it. Open the home page with ?games=all to see them too. Rooms for them can still be made
// and joined. (Empty: every game is listed.)
export const UNLISTED = new Set();

export const ALL_GAMES = Object.values(GAMES);
export const GAME_LIST = ALL_GAMES.filter((g) => !UNLISTED.has(g.id));

// Settings every game has, after its own: the pauses after a round, in seconds (see holdFor and
// finishRound in src/room.js). values: the only values allowed, in order. off: what 0 shows as.
export const TIMING_SETTINGS = [
  { key: 'pause', label: 'Pause before the scores', min: 0, max: 15, step: 1, default: 3, hint: 'seconds the end of the round stays on screen' },
  {
    key: 'nextDeal',
    label: 'Next round deals after',
    min: 0,
    max: 60,
    default: 3,
    values: [0, 3, 5, 8, 10, 15, 20, 30, 45, 60],
    off: 'Off',
    hint: 'seconds on the scores. Off: the host deals',
  },
];

// All of a game's settings: its own, then the timing ones.
export const settingsOf = (game) => [...game.settings, ...TIMING_SETTINGS];

export function defaultSettings(game) {
  return Object.fromEntries(settingsOf(game).map((s) => [s.key, s.default]));
}
