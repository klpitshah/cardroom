// The admin page: visits, how long games last, the list of rooms, and what the page is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as accounts from '../src/accounts.js';
import { createRoom, join, handle, gameRecord, adminView } from '../src/room.js';

function memorySql(db = new DatabaseSync(':memory:')) {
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

const MIN = 60 * 1000;
const H = 60 * MIN;
const DAY = 24 * H;
const T0 = Date.UTC(2026, 11, 1, 18); // 1 Dec 2026, 18:00 UTC

function person(sql, name, at = T0) {
  const u = accounts.signIn(sql, `g-${name}`, `h-${name}`, at);
  accounts.setUsername(sql, u.id, name);
  return u.id;
}

const visitsOf = (sql, id) => sql.exec('SELECT start, last FROM visits WHERE user_id = ? ORDER BY start', id).toArray().map((v) => ({ ...v }));

// ----- visits -----

test('visits: one visit while someone keeps coming back, a new one after 30 minutes away', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha'); // signing in is the start of a visit
  assert.deepEqual(visitsOf(sql, asha), [{ start: T0, last: T0 }]);

  accounts.sessionUser(sql, 'h-asha', T0 + 1 * MIN);
  assert.deepEqual(visitsOf(sql, asha), [{ start: T0, last: T0 }], 'moved on at most every 2 minutes');
  accounts.sessionUser(sql, 'h-asha', T0 + 10 * MIN);
  accounts.sessionUser(sql, 'h-asha', T0 + 35 * MIN);
  assert.deepEqual(visitsOf(sql, asha), [{ start: T0, last: T0 + 35 * MIN }]);

  accounts.sessionUser(sql, 'h-asha', T0 + 2 * H);
  assert.deepEqual(visitsOf(sql, asha), [
    { start: T0, last: T0 + 35 * MIN },
    { start: T0 + 2 * H, last: T0 + 2 * H },
  ]);

  // An expired or signed-out session isn't anyone.
  assert.equal(accounts.sessionUser(sql, 'nope', T0 + 3 * H), null);
  assert.equal(visitsOf(sql, asha).length, 2);
});

test('visits: a game counts as being on the site from its first deal to its end', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  const ravi = person(sql, 'ravi', T0 - 3 * H);
  // A 90-minute game that started 5 minutes after Asha opened the site, with no page loads during it.
  const record = {
    game: 'kachuful',
    room: 'ABCDE',
    rounds: 13,
    lowWins: false,
    finished: true,
    ms: 90 * MIN,
    players: [
      { name: 'asha', user: asha, score: 80, place: 1 },
      { name: 'ravi', user: ravi, score: 40, place: 2 },
      { name: 'guest', user: null, score: 0, place: 3 },
    ],
  };
  accounts.recordGame(sql, record, T0 + 95 * MIN);
  assert.deepEqual(visitsOf(sql, asha), [{ start: T0, last: T0 + 95 * MIN }], 'one visit, kept going by the game');
  assert.deepEqual(visitsOf(sql, ravi), [
    { start: T0 - 3 * H, last: T0 - 3 * H },
    { start: T0 + 5 * MIN, last: T0 + 95 * MIN },
  ]);
  assert.equal(sql.exec('SELECT ms FROM games').toArray()[0].ms, 90 * MIN);

  // A length that makes no sense is not kept.
  accounts.recordGame(sql, { ...record, ms: -5 }, T0 + 4 * H);
  accounts.recordGame(sql, { ...record, ms: 3 * DAY }, T0 + 5 * H);
  accounts.recordGame(sql, { ...record, ms: undefined }, T0 + 6 * H);
  assert.deepEqual(sql.exec('SELECT ms FROM games ORDER BY id').toArray().map((g) => g.ms), [90 * MIN, null, null, null]);
});

test('visits: the games table gets its length column when an older database starts', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE games (id INTEGER PRIMARY KEY, game TEXT NOT NULL, room TEXT NOT NULL, ended INTEGER NOT NULL,
    rounds INTEGER NOT NULL, low_wins INTEGER NOT NULL, finished INTEGER NOT NULL, players TEXT NOT NULL)`);
  db.exec(`INSERT INTO games (game, room, ended, rounds, low_wins, finished, players) VALUES ('declare', 'OLDER', 1, 3, 1, 1, '[]')`);
  const sql = memorySql(db);
  memorySql(db); // and starting again changes nothing
  assert.deepEqual({ ...sql.exec('SELECT room, ms FROM games').toArray()[0] }, { room: 'OLDER', ms: null });
});

// ----- how long games last -----

const TOK = (n) => `token-${String(n).padStart(12, '0')}`;
const user = (id, username) => ({ id, username, pic: null });

test('rooms: a game is timed from its first deal; one nobody ended, until the last thing that happened', () => {
  const room = createRoom({ code: 'TIMED', game: 'kachuful', hostToken: TOK(1) });
  assert.ok(room.created > 0);
  const ids = ['asha', 'ravi'].map((n, i) => join(room, TOK(i + 1), n, user(i + 1, n)));
  const online = new Set(ids);
  assert.equal(room.startedAt, null);
  handle(room, ids[0], { t: 'start' }, online);
  const started = room.startedAt;
  assert.ok(started > 0);

  room.startedAt = 1_000_000; // pretend it started a while ago
  room.active = 1_000_000 + 20 * MIN;
  assert.equal(gameRecord(room, true, 1_000_000 + 45 * MIN).ms, 45 * MIN, 'ended by the host: until now');
  assert.equal(gameRecord(room, false, 1_000_000 + 50 * MIN).ms, 20 * MIN, 'not ended: until the last move');

  // The next deal keeps the start; a new game starts the clock again.
  Object.assign(room, { phase: 'roundEnd', round: null, history: [{ no: 1, points: {} }] });
  handle(room, ids[0], { t: 'start' }, online);
  assert.equal(room.startedAt, 1_000_000);
  Object.assign(room, { phase: 'roundEnd', round: null });
  handle(room, ids[0], { t: 'end' }, online);
  handle(room, ids[0], { t: 'again' }, online);
  assert.equal(room.startedAt, null);
  assert.equal(gameRecord(room, false).ms, null, 'no deal yet, no length');
});

test('rooms: the admin sees who is in a room and how far the game is, but no tokens or account ids', () => {
  const room = createRoom({ code: 'SEEME', game: 'kachuful', hostToken: TOK(1) });
  const ids = ['asha', 'ravi'].map((n, i) => join(room, TOK(i + 1), n, user(i + 1, n)));
  handle(room, ids[0], { t: 'start' }, new Set(ids));
  join(room, TOK(3), 'x', user(3, 'tara'));
  const v = adminView(room, new Set([ids[0]]));
  assert.equal(v.phase, 'playing');
  assert.equal(v.roundNo, 1);
  assert.equal(v.rounds, 13);
  assert.deepEqual(v.players, [
    { name: 'asha', pic: null, score: 0, online: true, host: true, out: false },
    { name: 'ravi', pic: null, score: 0, online: false, host: false, out: false },
  ]);
  assert.deepEqual(v.waiting, ['tara']);
  const text = JSON.stringify(v);
  assert.ok(!text.includes('token-'), 'no tokens');
  assert.ok(!text.includes('"user"'), 'no account ids');
});

// ----- the list of rooms -----

test('rooms list: open until closed, with why it closed', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  accounts.roomOpened(sql, 'AAAAA', 'kachuful', asha, T0);
  accounts.roomOpened(sql, 'BBBBB', 'declare', asha, T0 + MIN);
  accounts.roomClosed(sql, 'AAAAA', 'idle', T0 + H);
  accounts.roomClosed(sql, 'AAAAA', 'admin', T0 + 2 * H); // already closed: stays as it was

  // A code is only made again once its room is gone: the old one is marked gone.
  accounts.roomOpened(sql, 'BBBBB', 'kachuful', null, T0 + 3 * H);
  const all = sql.exec('SELECT code, game, created, closed, reason FROM rooms ORDER BY id').toArray().map((r) => ({ ...r }));
  assert.deepEqual(all, [
    { code: 'AAAAA', game: 'kachuful', created: T0, closed: T0 + H, reason: 'idle' },
    { code: 'BBBBB', game: 'declare', created: T0 + MIN, closed: T0 + 3 * H, reason: 'gone' },
    { code: 'BBBBB', game: 'kachuful', created: T0 + 3 * H, closed: null, reason: null },
  ]);
});

// ----- what the admin page is given -----

test('admin overview: totals, rooms, people, visits and friends', () => {
  const sql = memorySql();
  const now = T0 + 10 * DAY;
  const asha = person(sql, 'asha', T0);
  const ravi = person(sql, 'ravi', now - DAY);
  const meera = person(sql, 'meera', now - 2 * H);
  accounts.signIn(sql, 'g-nameless', 'h-nameless', now - H); // signed in, no username yet
  accounts.setPicture(sql, ravi, { type: 'image/jpeg', data: 'AAAA' }, now - DAY);
  accounts.changeFriend(sql, asha, 'add', 'ravi', now - DAY);
  accounts.changeFriend(sql, ravi, 'accept', 'asha', now - DAY);
  accounts.changeFriend(sql, meera, 'add', 'asha', now - H);

  accounts.roomOpened(sql, 'OPENS', 'kachuful', asha, now - 3 * H);
  accounts.roomOpened(sql, 'SHUTS', 'declare', ravi, now - 6 * H);
  const record = (room, finished, ms, at) =>
    accounts.recordGame(
      sql,
      {
        game: room === 'SHUTS' ? 'declare' : 'kachuful',
        room,
        rounds: 3,
        lowWins: room === 'SHUTS',
        finished,
        ms,
        players: [
          { name: 'asha', user: asha, score: 30, place: 1 },
          { name: 'ravi', user: ravi, score: 20, place: 2 },
        ],
      },
      at,
    );
  record('SHUTS', true, 40 * MIN, now - 5 * H);
  record('SHUTS', false, 20 * MIN, now - 4 * H);
  accounts.roomClosed(sql, 'SHUTS', 'idle', now - 4 * H + MIN);
  record('OPENS', true, 60 * MIN, now - 2 * H);

  const d = accounts.adminOverview(sql, now);
  assert.equal(d.now, now);
  assert.deepEqual(d.totals, {
    profiles: 3,
    profilesWeek: 2,
    noUsername: 1,
    seenDay: 4,
    seenWeek: 4,
    rooms: 2,
    roomsWeek: 2,
    games: 3,
    gamesFinished: 2,
    gamesWeek: 3,
    friendships: 1,
    requests: 1,
    pictures: 1,
    signedIn: 4,
    sounds: 0,
  });
  assert.deepEqual(d.byGame, [
    { game: 'declare', rooms: 1, games: 2, finished: 1, ms: 60 * MIN },
    { game: 'kachuful', rooms: 1, games: 1, finished: 1, ms: 60 * MIN },
  ]);
  assert.deepEqual(
    d.openRooms.map((r) => ({ ...r })),
    [{ code: 'OPENS', game: 'kachuful', created: now - 3 * H, host: 'asha' }],
  );
  assert.deepEqual(
    d.closedRooms.map((r) => ({ ...r })),
    [{ code: 'SHUTS', game: 'declare', created: now - 6 * H, closed: now - 4 * H + MIN, reason: 'idle', host: 'ravi', games: 2 }],
  );

  const a = d.people.find((p) => p.username === 'asha');
  assert.deepEqual(
    { games: a.games, won: a.won, ms: a.ms, friends: a.friends, pic: a.pic },
    { games: 3, won: 2, ms: 120 * MIN, friends: 1, pic: null },
  );
  assert.equal(d.people.find((p) => p.username === 'ravi').pic > 0, true);
  assert.equal(d.people.length, 4);
  assert.ok(d.people.some((p) => p.username === null), 'people without a username are listed too');
  assert.equal(d.people[0].seen >= d.people[1].seen, true, 'most recently seen first');
  assert.ok(!JSON.stringify(d).includes('g-asha'), 'Google account ids stay in the database');

  assert.ok(d.visits.length >= 4);
  assert.ok(d.visits.every((v, i) => i === 0 || d.visits[i - 1].last >= v.last), 'newest first');
  assert.deepEqual(d.friends.map((f) => ({ ...f })), [{ a: 'asha', b: 'ravi', since: now - DAY }], 'each friendship once');
  assert.deepEqual(d.requests.map((r) => ({ ...r })), [{ from: 'meera', to: 'asha', sent: now - H }]);
});

test('admin person: visits, when each device signed in, and their profile', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha', T0);
  accounts.signIn(sql, 'g-asha', 'h-phone', T0 + 2 * H); // a second device
  accounts.signOut(sql, 'h-asha');
  const p = accounts.adminPerson(sql, asha, T0 + 3 * H);
  assert.equal(p.username, 'asha');
  assert.deepEqual(p.signIns, [T0 + 2 * H]);
  assert.deepEqual(p.visits.map((v) => ({ ...v })), [
    { start: T0 + 2 * H, last: T0 + 2 * H },
    { start: T0, last: T0 },
  ]);
  assert.equal(p.profile.user.username, 'asha');
  assert.equal(accounts.adminPerson(sql, 999), null);
  assert.equal(accounts.adminPerson(sql, 'asha'), null);
});

// ----- who is an admin -----

test('admins: kept as a fingerprint from sign-in, and only while it is still on the list', () => {
  const sql = memorySql();
  const KEY = 'f'.repeat(64); // what the Worker makes from an admin's email address
  const boss = accounts.signIn(sql, 'g-boss', 'h-boss', T0, KEY);
  assert.equal(boss.admin, true);
  accounts.setUsername(sql, boss.id, 'boss');
  assert.equal(accounts.sessionUser(sql, 'h-boss', T0, [KEY]).admin, true);
  assert.equal(accounts.sessionUser(sql, 'h-boss', T0, ['0'.repeat(64)]).admin, undefined, 'taken off the list: not an admin');
  assert.equal(accounts.sessionUser(sql, 'h-boss', T0).admin, undefined);

  // Everyone else: no admin field at all.
  const asha = accounts.signIn(sql, 'g-asha', 'h-asha', T0);
  assert.deepEqual(asha, { id: asha.id, username: null, pic: null });
  assert.deepEqual(accounts.sessionUser(sql, 'h-asha', T0, [KEY]), { id: asha.id, username: null, pic: null });

  // Signing in again without being on the list clears it, on every device.
  accounts.signIn(sql, 'g-boss', 'h-boss-2', T0 + H, null);
  assert.equal(accounts.sessionUser(sql, 'h-boss', T0 + H, [KEY]).admin, undefined);

  // The fingerprint never goes out with the admin page's data.
  accounts.signIn(sql, 'g-boss', 'h-boss-3', T0 + 2 * H, KEY);
  assert.ok(!JSON.stringify(accounts.adminOverview(sql, T0 + 3 * H)).includes(KEY));
  assert.ok(!JSON.stringify(accounts.adminPerson(sql, boss.id, T0 + 3 * H)).includes(KEY));
});

test('admins: an older database gets the fingerprint column when it starts', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, google TEXT NOT NULL UNIQUE, username TEXT UNIQUE COLLATE NOCASE, created INTEGER NOT NULL)');
  db.exec("INSERT INTO users (google, username, created) VALUES ('g-old', 'old', 1)");
  const sql = memorySql(db);
  assert.deepEqual({ ...sql.exec('SELECT username, admin_key FROM users').toArray()[0] }, { username: 'old', admin_key: null });
});
