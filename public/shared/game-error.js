// An error caused by a player's action (shown to that player), as opposed to a bug.
export class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}
