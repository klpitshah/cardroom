// Room logic that is the same for every game: seats, host controls, rounds and running scores.
// Pure functions over a plain JSON object, so the Durable Object can store the room as it is.
//
// Phases: lobby -> playing -> roundEnd -> playing -> ... -> over -> (play again) lobby

import { GAMES, DEFAULT_GAME, defaultSettings, settingsOf } from '../public/shared/games.js';
import { GameError } from '../public/shared/game-error.js';

export const MAX_NAME = 20;

export function validToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(token);
}

export function createRoom({ code, game, hostToken }) {
  const g = GAMES[game] ?? GAMES[DEFAULT_GAME];
  return {
    code,
    game: g.id,
    hostToken,
    hostId: null,
    players: [], // { id, name, token, score, pic, user, out? }  pic: their profile picture's version, or null;
    //              out: sitting out (still in the room and voice chat, but not dealt in)
    waiting: [], // people asking to join a game that has started: { user, name, pic, token }
    settings: defaultSettings(g),
    phase: 'lobby',
    round: null,
    roundNo: 0,
    starterId: null,
    result: null,
    history: [], // [{ no, points: { pid: n } }]
    nextId: 1,
    created: Date.now(),
    startedAt: null, // when this game's first round was dealt
    active: Date.now(),
  };
}

const gameOf = (room) => GAMES[room.game];

// ----- closing idle rooms -----

// A room closes after this many minutes with nothing happening, even if someone's page is still
// open. Set ROOM_IDLE_MINUTES in wrangler.toml to change it.
export const IDLE_MINUTES = 30;

export function idleMinutes(setting) {
  const m = Number(setting);
  return m > 0 ? m : IDLE_MINUTES;
}

// Checked from the room's alarm. "Something happening" is anything that changes the room (moves,
// joins, settings, photos: room.active is updated whenever it's saved), or two or more people
// talking in voice chat, which the room can't otherwise see.
//   { close: true }                  nothing has happened for idleMs: close the room
//   { next: time, touch: true|false } check again at time; touch: count the voice chat as activity
export function idleCheck(room, now, idleMs, talking) {
  if (talking) return { next: now + idleMs, touch: true };
  const due = (room.active ?? 0) + idleMs;
  return due <= now ? { close: true } : { next: due, touch: false };
}

function cleanName(name) {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!n) throw new GameError('Please enter your name.');
  return n;
}

// Adds a player, or reconnects one who has been here before. Returns the player's id, or null if
// they are now waiting for the host to let them in.
// user: { id, username, pic } of the signed-in player. On the site everyone is signed in (the
// server checks before calling this): they play under their username and keep their seat from any
// device. Once a game has started, someone new asks to join, and the host lets them in or not (see
// admit below). user is null only in tests: a guest is known by the token their browser keeps, a
// guest who signs in keeps their seat, and guests sit down straight away.
export function join(room, token, name, user = null) {
  if (!validToken(token)) throw new GameError('Could not join. Reload the page and try again.');
  const known =
    (user && room.players.find((p) => p.user === user.id)) || room.players.find((p) => p.token === token && !p.user);
  if (known) {
    if (user) Object.assign(known, { user: user.id, name: user.username, pic: user.pic ?? null });
    else if (name) known.name = cleanName(name);
    return known.id;
  }
  const g = gameOf(room);
  if (room.players.length >= g.maxPlayers) throw new GameError(`This room is full (${g.maxPlayers} players).`);
  if (user && gameStarted(room)) {
    askToJoin(room, token, user);
    return null;
  }
  return addPlayer(room, token, user ? user.username : cleanName(name), user);
}

function addPlayer(room, token, name, user) {
  const player = { id: `p${room.nextId++}`, name, token, score: 0, pic: user?.pic ?? null, user: user?.id ?? null };
  room.players.push(player);
  logEvent(room, 'join', { user: player.user, name });
  if (!room.hostId && (token === room.hostToken || room.players.length === 1)) room.hostId = player.id;
  return player.id;
}

// ----- asking to join a game that has started -----

export const MAX_WAITING = 10;

// From the first deal until the host goes back to the lobby.
export const gameStarted = (room) => room.phase !== 'lobby';

function askToJoin(room, token, user) {
  room.waiting ??= [];
  const asked = room.waiting.find((w) => w.user === user.id);
  if (asked) {
    Object.assign(asked, { token, name: user.username, pic: user.pic ?? null });
    return;
  }
  if (room.waiting.length >= MAX_WAITING) throw new GameError('Lots of people are asking to join. Try again in a bit.');
  room.waiting.push({ user: user.id, name: user.username, pic: user.pic ?? null, token });
  logEvent(room, 'ask', { user: user.id, name: user.username });
}

// Things that happened, for the admin page's activity log: the server takes them out of the room
// (see takeEvents, and flushEvents in worker.js) and saves them. { kind, at, user, name, by?, detail? }
// user: the account the event is about; by: the account of whoever did it, if someone else.
const MAX_EVENTS = 200; // kept in the room until saved; the oldest go first if saving keeps failing
function logEvent(room, kind, fields) {
  const events = (room.events ??= []);
  events.push({ kind, at: Date.now(), ...fields });
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
}

// The events not yet saved, taken out of the room.
export function takeEvents(room) {
  const events = room.events ?? [];
  delete room.events;
  return events;
}

export const isWaiting = (room, userId) => !!room.waiting?.some((w) => w.user === userId);

// They gave up (closed the page), or the host answered.
export function stopWaiting(room, userId) {
  room.waiting = (room.waiting ?? []).filter((w) => w.user !== userId);
}

// Seats people who were waiting, as far as there's room: used back in the lobby, where nobody
// needs the host's OK.
function seatWaiting(room) {
  const max = gameOf(room).maxPlayers;
  for (const w of [...(room.waiting ?? [])]) {
    if (room.players.length >= max) break;
    stopWaiting(room, w.user);
    addPlayer(room, w.token, w.name, { id: w.user, pic: w.pic });
  }
}

// Scores back to 0 and back to the lobby, for a new game with the same people.
function newGame(room) {
  for (const p of room.players) p.score = 0;
  Object.assign(room, { phase: 'lobby', round: null, roundNo: 0, result: null, history: [], saved: false, startedAt: null });
  stopAutoDeal(room);
}

// ----- the host -----

// Who should host instead of `leaving` (who is sitting out, or going): the first player dealt in
// who is here, otherwise the first one dealt in, otherwise anyone. Null if nobody else is left.
function nextHost(room, leaving, online = new Set()) {
  const others = room.players.filter((p) => p.id !== leaving);
  return (
    others.find((p) => !p.out && online.has(p.id)) ?? others.find((p) => !p.out) ?? others.find((p) => online.has(p.id)) ?? others[0] ?? null
  );
}

// Makes `player` the host. why: 'given' (the host chose them) or 'sat-out' (the host sat out).
function passHost(room, player, by, why) {
  room.hostId = player.id;
  room.notice = { n: (room.notice?.n ?? 0) + 1, kind: 'host', name: player.name, pid: player.id, by, why };
  logEvent(room, 'host', { user: player.user, name: player.name, by: room.players.find((p) => p.id === by)?.user ?? null, detail: { why } });
}

// ----- dealing the next round by itself -----

// When a round ends, its last hand stays on the table for a pause (each page does this), then the
// result shows, and after a while the next round is dealt (the room's alarm does this: see
// autoDeal). The host sets both (the pause and nextDeal settings, in seconds; nextDeal 0: the host
// deals). Anyone can stop it for that round; then the host deals when ready.
export const HOLD_MS = 3000; // the defaults
export const AUTO_DEAL_MS = 3000;

const pauseMs = (room) => (room.settings.pause ?? HOLD_MS / 1000) * 1000;
const nextDealMs = (room) => (room.settings.nextDeal ?? AUTO_DEAL_MS / 1000) * 1000;

// How long the last hand stays on the table: the pause, after (in Pen Fight) the last flick plays out.
function holdFor(room) {
  const g = gameOf(room);
  return (room.final && g.holdMs ? g.holdMs(room.final) : 0) + pauseMs(room);
}

function stopAutoDeal(room) {
  room.autoDeal = null;
  delete room.autoStop;
  delete room.final;
}

// Called from the room's alarm: deals the next round if it's time. Returns whether it dealt.
export function autoDeal(room, now = Date.now()) {
  if (!room.autoDeal || room.phase !== 'roundEnd' || now < room.autoDeal) return false;
  room.autoDeal = null;
  return tryStartRound(room);
}

// A player's profile picture changed (ver: its new version, or null for none).
export function setPic(room, pid, ver) {
  const player = room.players.find((p) => p.id === pid);
  if (player) player.pic = Number.isInteger(ver) && ver > 0 ? ver : null;
}

// If the host is offline, the first online player (someone dealt in, if there is one) can act as
// host so the game never gets stuck.
export function actingHost(room, online) {
  if (online.has(room.hostId)) return room.hostId;
  const here = room.players.filter((p) => online.has(p.id));
  return (here.find((p) => !p.out) ?? here[0])?.id ?? room.hostId;
}

// Handles one message from a player. Returns ids of players who must be disconnected.
export function handle(room, pid, msg, online) {
  const isHost = actingHost(room, online) === pid;
  const actor = room.players.find((p) => p.id === pid);
  const by = actor?.user ?? null;
  const hostOnly = () => {
    if (!isHost) throw new GameError('Only the host can do that.');
  };

  switch (msg?.t) {
    case 'settings':
      hostOnly();
      if (room.phase === 'playing') throw new GameError('Settings can be changed between rounds.');
      room.settings = cleanSettings(gameOf(room), { ...room.settings, ...msg.settings });
      // Changing settings after a round: the host deals when ready.
      if (room.phase === 'roundEnd' && room.autoDeal) {
        room.autoDeal = null;
        room.autoStop = { by: pid };
      }
      return [];

    case 'start': {
      hostOnly();
      if (room.phase !== 'lobby' && room.phase !== 'roundEnd') throw new GameError('A round is already being played.');
      const fresh = !room.startedAt;
      startRound(room);
      if (fresh) logEvent(room, 'game-start', { user: by, name: actor.name, detail: { players: room.round.order.map((id) => nameOf(room, id)) } });
      return [];
    }

    // Sitting out (out: true) or back in (out: false), from the next deal. You stay in the room,
    // in voice chat, and keep your score. In Declare, each round you sit out adds the average of
    // that round's points (see finishRound); in other games, nothing.
    // The host sitting out hands hosting to someone dealt in.
    case 'sit': {
      const out = !!msg.out;
      if (!!actor.out === out) return [];
      if (out) actor.out = true;
      else delete actor.out;
      logEvent(room, out ? 'sit-out' : 'deal-in', { user: by, name: actor.name });
      if (out && room.hostId === pid) {
        const next = nextHost(room, pid, online);
        if (next && !next.out) passHost(room, next, pid, 'sat-out');
      }
      return [];
    }

    // The host makes someone else the host.
    case 'make-host': {
      hostOnly();
      const target = room.players.find((p) => p.id === msg.pid);
      if (!target) throw new GameError('That player has left.');
      if (target.id === room.hostId) return [];
      passHost(room, target, pid, 'given');
      return [];
    }

    // Choosing something for the game, in games that have a choice (the pen in Pen Fight). It counts
    // from the next round.
    case 'pick': {
      const g = gameOf(room);
      if (!g.cleanPick) throw new GameError('Unknown request.');
      actor.pick = g.cleanPick(msg.pick);
      return [];
    }

    // Anyone can stop the next round being dealt by itself; then the host deals it.
    case 'stop-deal':
      if (room.phase === 'roundEnd' && room.autoDeal) {
        room.autoDeal = null;
        room.autoStop = { by: pid };
      }
      return [];

    case 'end':
      hostOnly();
      if (room.phase !== 'roundEnd') throw new GameError('You can end the game between rounds.');
      room.phase = 'over';
      room.round = null;
      stopAutoDeal(room);
      logEvent(room, 'game-end', { user: by, name: actor.name, detail: { rounds: room.history.length } });
      return [];

    case 'again':
      hostOnly();
      if (room.phase !== 'over') throw new GameError('The game is not over yet.');
      newGame(room);
      room.starterId = null;
      seatWaiting(room); // anyone still asking to join sits down for the new game
      logEvent(room, 'new-game', { user: by, name: actor.name });
      return [];

    // The host lets in someone who asked to join after the game started. Everyone starts again
    // from 0 with them: the game so far is saved to profiles as not finished (room.unsaved, for
    // the server to save), and a new game is dealt straight away if one was being played.
    case 'admit': {
      hostOnly();
      const asked = room.waiting?.find((w) => w.name === msg.name);
      if (!asked) return [];
      const g = gameOf(room);
      if (room.players.length >= g.maxPlayers) throw new GameError(`The room is full (${g.maxPlayers} players).`);
      stopWaiting(room, asked.user);
      const midGame = room.phase === 'playing' || room.phase === 'roundEnd';
      const reset = room.history.length > 0 || room.phase === 'playing';
      if (shouldSave(room)) (room.unsaved ??= []).push(gameRecord(room, false));
      if (room.phase !== 'lobby') newGame(room);
      addPlayer(room, asked.token, asked.name, { id: asked.user, pic: asked.pic });
      const redealt = midGame && tryStartRound(room);
      room.notice = { n: (room.notice?.n ?? 0) + 1, kind: 'admit', name: asked.name, by: pid, reset, redealt };
      logEvent(room, 'admit', { user: asked.user, name: asked.name, by, detail: { reset } });
      if (redealt) logEvent(room, 'game-start', { user: by, name: actor.name, detail: { players: room.round.order.map((id) => nameOf(room, id)) } });
      return [];
    }

    case 'deny': {
      hostOnly();
      const asked = room.waiting?.find((w) => w.name === msg.name);
      if (asked) {
        stopWaiting(room, asked.user);
        logEvent(room, 'deny', { user: asked.user, name: asked.name, by });
      }
      return [];
    }

    case 'kick': {
      hostOnly();
      if (msg.pid === pid) throw new GameError('Use Leave to leave the room.');
      const target = room.players.find((p) => p.id === msg.pid);
      if (!target) return [];
      // Removing someone who has cards stops the round, and everyone left is dealt a new one.
      const inRound = room.phase === 'playing' && room.round.order.includes(msg.pid);
      const roundNo = room.roundNo;
      removePlayer(room, msg.pid, { stop: inRound });
      logEvent(room, 'removed', { user: target.user, name: target.name, by });
      const redealt = inRound && tryStartRound(room);
      room.notice = { n: (room.notice?.n ?? 0) + 1, name: target.name, by: pid, round: inRound ? roundNo : null, redealt };
      return [msg.pid];
    }

    case 'leave':
      logEvent(room, 'leave', { user: by, name: actor?.name });
      removePlayer(room, pid);
      return [pid];

    case 'act': {
      if (room.phase !== 'playing') throw new GameError('The round is not in play.');
      if (!room.round.order.includes(pid)) throw new GameError("You'll be dealt in next round.");
      const { result } = gameOf(room).act(room.round, pid, msg.action, room.settings);
      if (result) finishRound(room, result);
      return [];
    }

    default:
      throw new GameError('Unknown request.');
  }
}

function cleanSettings(game, settings) {
  const out = {};
  for (const s of settingsOf(game)) {
    let v = Math.round(Number(settings[s.key]));
    if (!Number.isFinite(v)) v = s.default;
    v = Math.min(s.max, Math.max(s.min, v));
    // Only some values allowed: the nearest one.
    if (s.values) v = s.values.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best));
    out[s.key] = v;
  }
  return out;
}

const nameOf = (room, pid) => room.players.find((p) => p.id === pid)?.name ?? '?';

function startRound(room) {
  const g = gameOf(room);
  // Everyone except those sitting out is dealt in.
  const ids = room.players.filter((p) => !p.out).map((p) => p.id);
  if (ids.length < g.minPlayers) {
    const out = room.players.filter((p) => p.out).map((p) => p.name);
    const sitting = out.length ? ` ${out.join(', ')} ${out.length === 1 ? 'is' : 'are'} sitting out.` : '';
    throw new GameError(`You need at least ${g.minPlayers} players${out.length ? ' dealt in' : ''}.${sitting}`);
  }
  const problem = g.checkStart(room.settings, ids.length);
  if (problem) throw new GameError(problem);
  if (gameDone(room)) throw new GameError('That was the last round. End the game to see the final scores.');

  // The first player moves one seat along each round (skipping anyone sitting out).
  const seats = room.players.map((p) => p.id);
  const prev = seats.indexOf(room.starterId);
  let first = 0;
  if (prev >= 0) {
    for (let step = 1; step <= seats.length; step++) {
      const at = ids.indexOf(seats[(prev + step) % seats.length]);
      if (at >= 0) {
        first = at;
        break;
      }
    }
  }
  room.starterId = ids[first];
  const order = [...ids.slice(first), ...ids.slice(0, first)];

  // Rounds that were stopped don't count, so a game with set rounds plays that round again.
  const played = room.history.length;
  const picks = Object.fromEntries(room.players.filter((p) => p.pick != null).map((p) => [p.id, p.pick]));
  room.round = g.startRound(order, room.settings, played, picks);
  room.roundNo = played + 1;
  room.deal = (room.deal ?? 0) + 1; // counts every deal, so screens can tell a round dealt again
  room.startedAt ??= Date.now();
  room.phase = 'playing';
  room.result = null;
  stopAutoDeal(room);
}

// Deals the next round if it can (enough players, rounds left). Returns whether it did.
function tryStartRound(room) {
  try {
    startRound(room);
    return true;
  } catch (err) {
    if (err?.name !== 'GameError') throw err;
    return false;
  }
}

// How many rounds this game has, for games with a set number (null when the host decides).
function plannedRounds(room) {
  const g = gameOf(room);
  return g.rounds ? g.rounds(room.settings, Math.max(room.players.length, g.minPlayers)) : null;
}

function gameDone(room) {
  const total = plannedRounds(room);
  return total != null && room.history.length >= total;
}

// Everyone who wasn't dealt in (sitting out) gets the game's sit-out points: in Declare the
// average of the round's points (rounded), otherwise 0.
function finishRound(room, result) {
  const fill = gameOf(room).sitOutPoints?.(result.points) ?? 0;
  const satOut = {};
  for (const p of room.players) if (!(p.id in result.points)) satOut[p.id] = fill;
  const points = { ...result.points, ...satOut };
  const out = Object.keys(satOut);
  for (const p of room.players) p.score += points[p.id] ?? 0;
  room.history.push({ no: room.roundNo, points, ...(out.length && { out }) });
  room.result = { ...result, no: room.roundNo, ...(out.length && { satOut }) };
  room.phase = 'roundEnd';
  // The last hand, so pages can show it for a moment before the result.
  room.final = room.round;
  room.round = null;
  delete room.autoStop;
  room.autoDeal = gameDone(room) || !nextDealMs(room) ? null : Date.now() + holdFor(room) + nextDealMs(room);
}

// stop: end the round with no points, even if the game could carry on without this player (the
// host removed them, and a new round is dealt).
function removePlayer(room, pid, { stop = false } = {}) {
  if (room.phase === 'playing' && room.round) {
    const { abort, result } = stop ? { abort: true } : gameOf(room).removePlayer(room.round, pid, room.settings);
    if (abort) {
      const left = room.players.find((p) => p.id === pid)?.name ?? null;
      room.result = { no: room.roundNo, aborted: true, left, ...(stop && { removed: true }) };
      room.phase = 'roundEnd';
      room.round = null;
      stopAutoDeal(room);
    } else if (result) {
      finishRound(room, result);
    }
  }
  // The player who started the last round deals the next one (the dealer moves one seat along). If
  // that's who is leaving, the next seat along deals instead, so nobody deals twice in a row.
  const seat = room.players.findIndex((p) => p.id === pid);
  if (room.starterId === pid && room.players.length > 1) {
    room.starterId = room.players[(seat + 1) % room.players.length].id;
  }
  if (room.hostId === pid) room.hostId = nextHost(room, pid)?.id ?? null;
  room.players = room.players.filter((p) => p.id !== pid);
  if (room.players.length === 0) Object.assign(room, { phase: 'lobby', round: null, result: null });
}

// ----- saving games to players' profiles -----

// A game is saved for the signed-in players in it once it's over, or when the room closes after
// at least one round was played (finished: false).
export function shouldSave(room) {
  return !room.saved && room.history.length > 0 && room.players.some((p) => p.user);
}

// What is saved: the final scores, best first, with places (tied scores share a place), and how
// long the game lasted (ms): from the first deal until it ended, or for a game nobody ended, until
// the last thing that happened in the room.
export function gameRecord(room, finished = true, now = Date.now()) {
  const g = gameOf(room);
  const low = g.lowWins !== false;
  const ranked = [...room.players].sort((a, b) => (low ? a.score - b.score : b.score - a.score));
  let place = 0;
  const players = ranked.map((p, i) => {
    if (i === 0 || p.score !== ranked[i - 1].score) place = i + 1;
    return { name: p.name, user: p.user ?? null, score: p.score, place };
  });
  const end = finished ? now : Math.min(now, room.active ?? now);
  const ms = room.startedAt ? Math.max(0, end - room.startedAt) : null;
  return { game: g.id, room: room.code, rounds: room.history.length, lowWins: low, finished, players, ms };
}

// The state one player is allowed to see. Tokens and account ids never leave the server.
export function view(room, pid, online, now = Date.now()) {
  const g = gameOf(room);
  return {
    code: room.code,
    game: g.id,
    phase: room.phase,
    roundNo: room.roundNo,
    deal: room.deal ?? 0,
    notice: room.notice ?? null,
    saved: !!room.saved, // the game is on the signed-in players' profiles
    you: pid,
    hostId: room.hostId,
    actingHost: actingHost(room, online),
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      online: online.has(p.id),
      pic: p.pic ?? null,
      out: !!p.out,
      pick: p.pick ?? null,
    })),
    // Names only: who is asking to join (the host lets them in or not).
    waiting: (room.waiting ?? []).map((w) => ({ name: w.name, pic: w.pic ?? null })),
    settings: room.settings,
    rounds: plannedRounds(room),
    lastRound: gameDone(room),
    table: room.phase === 'playing' ? g.view(room.round, pid) : null,
    result: room.phase === 'roundEnd' ? room.result : null,
    // After a round: the last hand as it ended (shown for holdMs), and when the next round is dealt
    // by itself (ms from now, or null if it won't be; autoStop: who stopped it).
    finalTable: room.phase === 'roundEnd' && room.final ? g.view(room.final, pid) : null,
    holdMs: holdFor(room),
    autoDealIn: room.phase === 'roundEnd' && room.autoDeal ? Math.max(0, room.autoDeal - now) : null,
    autoStop: room.phase === 'roundEnd' ? (room.autoStop ?? null) : null,
    history: room.history,
  };
}

// What the site's admin sees of a room (the admin page): who is in it and how far the game is.
export function adminView(room, online) {
  return {
    code: room.code,
    game: room.game,
    phase: room.phase,
    roundNo: room.roundNo,
    rounds: plannedRounds(room),
    created: room.created ?? null,
    startedAt: room.startedAt ?? null,
    active: room.active ?? null,
    players: room.players.map((p) => ({
      name: p.name,
      pic: p.pic ?? null,
      score: p.score,
      online: online.has(p.id),
      host: p.id === room.hostId,
      out: !!p.out,
    })),
    waiting: (room.waiting ?? []).map((w) => w.name),
  };
}

// What someone waiting for the host to let them in sees.
export function waitingView(room, online) {
  const host = room.players.find((p) => p.id === actingHost(room, online));
  return {
    code: room.code,
    game: room.game,
    host: host?.name ?? null,
    players: room.players.map((p) => p.name),
    roundNo: room.roundNo,
  };
}
