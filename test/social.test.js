// Profile pictures, saved stats, friends, and the host letting people into a game that has started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as accounts from '../src/accounts.js';
import { createRoom, join, handle, view, waitingView, isWaiting, stopWaiting, setPic, MAX_WAITING } from '../src/room.js';

function memorySql() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    db,
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  };
  accounts.setup(sql);
  return sql;
}

function people(sql, ...names) {
  return names.map((name, i) => {
    const u = accounts.signIn(sql, `g-${name}`, `h-${name}`, Date.now() + i);
    accounts.setUsername(sql, u.id, name);
    return u.id;
  });
}

const JPEG = { type: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64') };

// ----- pictures -----

test('pictures: kept with the account, found by username and version, and removable', () => {
  const sql = memorySql();
  const [asha] = people(sql, 'Asha');
  assert.equal(accounts.pictureVersion(sql, asha), null);
  const v1 = accounts.setPicture(sql, asha, JPEG, 5000);
  assert.equal(v1, 5000);
  assert.deepEqual(accounts.picture(sql, 'asha', v1), JPEG, 'usernames ignore case');
  assert.equal(accounts.sessionUser(sql, 'h-Asha').pic, v1, 'the session says which picture');

  // A new picture gets a new version even within the same millisecond, and the old one is gone.
  const v2 = accounts.setPicture(sql, asha, { ...JPEG, data: 'AAAA' }, 5000);
  assert.equal(v2, 5001);
  assert.equal(accounts.picture(sql, 'Asha', v1), null);
  assert.equal(accounts.picture(sql, 'Asha', v2).data, 'AAAA');
  assert.equal(accounts.picture(sql, 'nobody', v2), null);

  assert.equal(accounts.setPicture(sql, asha, null), null);
  assert.equal(accounts.picture(sql, 'Asha', v2), null);
  assert.equal(accounts.sessionUser(sql, 'h-Asha').pic, null);
});

// ----- stats -----

test('stats: kept up to date as games are saved, and the same as working them out again', () => {
  const sql = memorySql();
  const [a, b] = people(sql, 'asha', 'ravi');
  const game = (name, finished, low, sa, sb, at) =>
    accounts.recordGame(
      sql,
      {
        game: name,
        room: 'ROOMS',
        rounds: 3,
        lowWins: low,
        finished,
        players: [
          { name: 'asha', user: a, score: sa, place: (low ? sa <= sb : sa >= sb) ? 1 : 2 },
          { name: 'ravi', user: b, score: sb, place: (low ? sb <= sa : sb >= sa) ? 1 : 2 },
        ],
      },
      at,
    );
  game('declare', true, true, 12, 30, 1);
  game('declare', true, true, 40, 20, 2);
  game('declare', false, true, 2, 50, 3); // not finished: not a win, and not her best
  game('kachuful', true, false, 80, 60, 4);
  game('kachuful', true, false, 95, 99, 5);

  const mine = () => accounts.profile(sql, a).stats;
  assert.deepEqual(mine(), [
    { game: 'declare', played: 3, finished: 2, won: 1, best: 12, average: 18 },
    { game: 'kachuful', played: 2, finished: 2, won: 1, best: 95, average: 88 },
  ]);
  const table = () => sql.exec('SELECT * FROM stats ORDER BY user_id, game').toArray();
  const kept = table();
  accounts.rebuildStats(sql);
  assert.deepEqual(table(), kept, 'the same as adding up every saved game');
});

test('stats: games saved before the stats table existed are counted when the database starts', () => {
  const sql = memorySql();
  const [a] = people(sql, 'asha');
  accounts.recordGame(sql, { game: 'declare', room: 'R', rounds: 1, lowWins: true, finished: true, players: [{ name: 'asha', user: a, score: 7, place: 1 }] });
  sql.exec('DELETE FROM stats'); // as it was before this version
  accounts.setup(sql);
  assert.deepEqual(accounts.profile(sql, a).stats, [{ game: 'declare', played: 1, finished: 1, won: 1, best: 7, average: 7 }]);
});

// ----- friends -----

test('friends: a request until accepted, then friends both ways', () => {
  const sql = memorySql();
  const [asha, ravi, meera] = people(sql, 'asha', 'ravi', 'meera');
  const list = (id) => {
    const l = accounts.friendList(sql, id);
    return { friends: l.friends.map((f) => f.username), incoming: l.incoming.map((f) => f.username), outgoing: l.outgoing.map((f) => f.username) };
  };

  assert.deepEqual(accounts.changeFriend(sql, asha, 'add', 'RAVI', 10), { status: 'sent', username: 'ravi' });
  assert.deepEqual(accounts.changeFriend(sql, asha, 'add', 'ravi', 11), { status: 'sent', username: 'ravi' }, 'asking twice is fine');
  assert.deepEqual(list(asha), { friends: [], incoming: [], outgoing: ['ravi'] });
  assert.deepEqual(list(ravi), { friends: [], incoming: ['asha'], outgoing: [] });

  assert.deepEqual(accounts.changeFriend(sql, ravi, 'accept', 'asha', 20), { status: 'friends', username: 'asha' });
  assert.deepEqual(list(asha), { friends: ['ravi'], incoming: [], outgoing: [] });
  assert.deepEqual(list(ravi), { friends: ['asha'], incoming: [], outgoing: [] });
  assert.equal(accounts.friendList(sql, asha).friends[0].at, 20);

  // Asking someone who already asked you makes you friends.
  accounts.changeFriend(sql, meera, 'add', 'asha');
  assert.deepEqual(accounts.changeFriend(sql, asha, 'add', 'meera'), { status: 'friends', username: 'meera' });
  assert.deepEqual(list(asha).friends, ['meera', 'ravi']);

  assert.deepEqual(accounts.changeFriend(sql, asha, 'remove', 'meera'), { status: 'removed', username: 'meera' });
  assert.deepEqual(list(meera).friends, [], 'removed both ways');

  // Declining and cancelling.
  accounts.changeFriend(sql, meera, 'add', 'ravi');
  assert.equal(accounts.changeFriend(sql, ravi, 'decline', 'meera').status, 'declined');
  assert.deepEqual(list(meera).outgoing, []);
  accounts.changeFriend(sql, meera, 'add', 'ravi');
  assert.equal(accounts.changeFriend(sql, meera, 'cancel', 'ravi').status, 'cancelled');
  assert.deepEqual(list(ravi).incoming, []);
  assert.match(accounts.changeFriend(sql, ravi, 'accept', 'meera').error, /no longer there/);

  assert.match(accounts.changeFriend(sql, asha, 'add', 'asha').error, /That's you/);
  assert.match(accounts.changeFriend(sql, asha, 'add', 'nobody').error, /No one/);
  assert.match(accounts.changeFriend(sql, asha, 'add', 'bad name!').error, /No one/);
  assert.match(accounts.changeFriend(sql, asha, 'hug', 'ravi').error, /Unknown/);
});

test('friends: there is a limit on requests waiting', () => {
  const sql = memorySql();
  const [asha] = people(sql, 'asha');
  for (let i = 0; i < accounts.MAX_REQUESTS; i++) {
    const [id] = people(sql, `player${i}`);
    assert.equal(accounts.changeFriend(sql, asha, 'add', `player${i}`).status, 'sent', `request ${i}`);
    assert.ok(id);
  }
  people(sql, 'onemore');
  assert.match(accounts.changeFriend(sql, asha, 'add', 'onemore').error, /waiting/);
});

test("friends: only friends see each other's games and stats", () => {
  const sql = memorySql();
  const [asha, ravi, meera] = people(sql, 'asha', 'ravi', 'meera');
  accounts.recordGame(sql, {
    game: 'kachuful',
    room: 'ROOMS',
    rounds: 5,
    lowWins: false,
    finished: true,
    players: [
      { name: 'ravi', user: ravi, score: 70, place: 1 },
      { name: 'asha', user: asha, score: 50, place: 2 },
      { name: 'meera', user: meera, score: 40, place: 3 },
    ],
  });
  assert.equal(accounts.friendProfile(sql, asha, 'ravi').status, 403);
  accounts.changeFriend(sql, asha, 'add', 'ravi');
  assert.equal(accounts.friendProfile(sql, asha, 'ravi').status, 403, 'not until they accept');
  accounts.changeFriend(sql, ravi, 'accept', 'asha');

  const p = accounts.friendProfile(sql, asha, 'Ravi');
  assert.equal(p.user.username, 'ravi');
  assert.equal(p.user.friends, 1);
  assert.deepEqual(p.stats, [{ game: 'kachuful', played: 1, finished: 1, won: 1, best: 70, average: 70 }]);
  assert.deepEqual(p.games[0].players, [
    { name: 'ravi', score: 70, place: 1, you: true, viewer: false },
    { name: 'asha', score: 50, place: 2, you: false, viewer: true },
    { name: 'meera', score: 40, place: 3, you: false, viewer: false },
  ]);
  assert.ok(!JSON.stringify(p.games).includes('"user":'), 'no account ids');
  assert.deepEqual(Object.keys(p.user), ['username', 'created', 'pic', 'friends']);
  assert.equal(accounts.friendProfile(sql, asha, 'nobody').status, 404);
  assert.equal(accounts.friendProfile(sql, asha, 'asha').user.username, 'asha', 'your own is fine');
});

// ----- the host letting people into a game that has started -----

const T = (n) => `token-${String(n).padStart(12, '0')}`;
const user = (id, username, pic = null) => ({ id, username, pic });

function startedRoom(game = 'kachuful') {
  const room = createRoom({ code: 'LATER', game, hostToken: T(1) });
  const ids = ['asha', 'ravi', 'meera'].map((n, i) => join(room, T(i + 1), n, user(i + 1, n)));
  const online = new Set(ids);
  handle(room, ids[0], { t: 'start' }, online);
  return { room, ids, online };
}

test('rooms: someone new waits for the host once the game has started', () => {
  const { room, ids, online } = startedRoom();
  const [a, b] = ids;
  // Players coming back (a new tab, a dropped connection) sit straight back down.
  assert.equal(join(room, T(9), 'x', user(2, 'ravi')), b);

  assert.equal(join(room, T(4), 'x', user(4, 'tara', 77)), null, 'waiting');
  assert.equal(join(room, T(5), 'x', user(4, 'tara', 78)), null, 'asking again is the same request');
  assert.ok(isWaiting(room, 4));
  assert.deepEqual(view(room, b, online).waiting, [{ name: 'tara', pic: 78 }]);
  assert.equal(room.players.length, 3);
  assert.deepEqual(waitingView(room, online), { code: 'LATER', game: 'kachuful', host: 'asha', players: ['asha', 'ravi', 'meera'], roundNo: 1 });
  assert.ok(!JSON.stringify(view(room, b, online)).includes(T(5)), 'tokens stay on the server');

  assert.throws(() => handle(room, b, { t: 'admit', name: 'tara' }, online), /Only the host/);
  handle(room, a, { t: 'deny', name: 'tara' }, online);
  assert.ok(!isWaiting(room, 4));
  assert.equal(room.phase, 'playing', 'saying no changes nothing else');

  // Closing the page stops waiting.
  join(room, T(6), 'x', user(6, 'dev'));
  stopWaiting(room, 6);
  assert.deepEqual(room.waiting, []);
});

test('rooms: letting someone in starts everyone again from 0, and saves the game so far', () => {
  const { room, ids, online } = startedRoom();
  const [a, b, c] = ids;
  // Play a round, so there are points.
  Object.assign(room, { phase: 'roundEnd', round: null, history: [{ no: 1, points: { [a]: 10, [b]: 4, [c]: 0 } }] });
  room.players[0].score = 10;
  room.players[1].score = 4;
  handle(room, a, { t: 'start' }, online);
  const deal = room.deal;

  join(room, T(4), 'x', user(4, 'tara', 77));
  handle(room, a, { t: 'admit', name: 'tara' }, online);
  assert.deepEqual(room.waiting, []);
  const tara = room.players.find((p) => p.name === 'tara');
  assert.deepEqual({ ...tara, id: 'x' }, { id: 'x', name: 'tara', token: T(4), score: 0, pic: 77, user: 4 });
  assert.deepEqual(room.players.map((p) => p.score), [0, 0, 0, 0], 'everyone back to 0');
  assert.equal(room.history.length, 0);
  assert.equal(room.phase, 'playing', 'a new game is dealt straight away');
  assert.equal(room.roundNo, 1);
  assert.equal(room.deal, deal + 1);
  assert.equal(room.round.order.length, 4, 'with the new player');
  assert.deepEqual(room.notice, { n: 1, kind: 'admit', name: 'tara', by: a, reset: true, redealt: true });

  // The game so far goes on the profiles, as not finished.
  assert.equal(room.unsaved.length, 1);
  assert.equal(room.unsaved[0].finished, false);
  assert.deepEqual(room.unsaved[0].players.map((p) => [p.name, p.score]), [['asha', 10], ['ravi', 4], ['meera', 0]]);
});

test('rooms: after the game is over, letting someone in goes back to the lobby', () => {
  const { room, ids, online } = startedRoom('declare');
  const [a] = ids;
  Object.assign(room, { phase: 'over', round: null, saved: true, history: [{ no: 1, points: {} }] });
  room.players[1].score = 30;
  join(room, T(4), 'x', user(4, 'tara'));
  handle(room, a, { t: 'admit', name: 'tara' }, online);
  assert.equal(room.phase, 'lobby');
  assert.equal(room.players.length, 4);
  assert.deepEqual(room.players.map((p) => p.score), [0, 0, 0, 0]);
  assert.equal(room.unsaved, undefined, 'already saved when it ended');
  assert.equal(room.notice.redealt, false);
});

test('rooms: playing again seats whoever was still waiting', () => {
  const { room, ids, online } = startedRoom('declare');
  const [a] = ids;
  join(room, T(4), 'x', user(4, 'tara', 5));
  Object.assign(room, { phase: 'over', round: null });
  handle(room, a, { t: 'again' }, online);
  assert.equal(room.phase, 'lobby');
  assert.deepEqual(room.players.map((p) => p.name), ['asha', 'ravi', 'meera', 'tara']);
  assert.equal(room.players[3].pic, 5);
  assert.deepEqual(room.waiting, []);
  // In the lobby nobody waits.
  assert.ok(join(room, T(7), 'x', user(7, 'dev')));
});

test('rooms: a full room says so, and the waiting list has a limit', () => {
  const { room, ids, online } = startedRoom('kachuful'); // up to 10
  for (let i = 4; i <= 10; i++) {
    room.players.push({ id: `p${100 + i}`, name: `x${i}`, token: T(100 + i), score: 0, pic: null, user: 100 + i });
  }
  assert.throws(() => join(room, T(50), 'x', user(50, 'late')), /full/);
  room.players.splice(3);
  for (let i = 0; i < MAX_WAITING; i++) join(room, T(200 + i), 'x', user(200 + i, `w${i}`));
  assert.throws(() => join(room, T(300), 'x', user(300, 'toomany')), /asking to join/);
  assert.equal(handle(room, ids[0], { t: 'admit', name: 'nobody' }, online).length, 0);
});

test('rooms: profile pictures show beside players and update when changed', () => {
  const room = createRoom({ code: 'PICSS', game: 'declare', hostToken: T(1) });
  const a = join(room, T(1), 'x', user(1, 'asha', 42));
  const b = join(room, T(2), 'x', user(2, 'ravi'));
  assert.deepEqual(view(room, b, new Set()).players.map((p) => [p.name, p.pic]), [['asha', 42], ['ravi', null]]);
  setPic(room, b, 99);
  assert.equal(room.players[1].pic, 99);
  setPic(room, b, 'nonsense');
  assert.equal(room.players[1].pic, null);
  join(room, T(1), 'x', user(1, 'asha', 43)); // back with a new picture
  assert.equal(room.players[0].pic, 43);
  assert.equal(a, room.players[0].id);
});
