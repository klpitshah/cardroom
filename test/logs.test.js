// The admin page's tabs: email addresses, the sign-in and activity logs, renaming someone, each
// room's history, and the soundboard's sounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as accounts from '../src/accounts.js';
import { parseSound, looksLikeMp3, cleanSoundName, cleanEmoji, MAX_SOUND_BYTES } from '../src/sound.js';

function memorySql() {
  const db = new DatabaseSync(':memory:');
  const sql = {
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
const T0 = Date.UTC(2026, 11, 1, 18);

function person(sql, name, at = T0, info = {}) {
  const u = accounts.signIn(sql, `g-${name}`, `h-${name}`, at, null, info);
  accounts.setUsername(sql, u.id, name);
  return u.id;
}

const kinds = (sql) =>
  accounts
    .adminActivity(sql, {}, T0 + DAY)
    .events.map((e) => e.kind)
    .reverse();

// ----- emails and sign-ins -----

test('sign-in keeps the email address Google checked, and the kind of device', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha', T0, { email: 'Asha.K@Example.com', device: 'Chrome on Android' });
  const people = accounts.adminOverview(sql, T0 + MIN).people;
  assert.equal(people.find((p) => p.id === asha).email, 'asha.k@example.com');
  // Signing in again without an address (say Google didn't vouch for it) keeps the one from before.
  accounts.signIn(sql, 'g-asha', 'h-asha-2', T0 + H, null, { device: 'Safari on iPhone' });
  assert.equal(accounts.adminOverview(sql, T0 + H).people[0].email, 'asha.k@example.com');
  const { sessions } = accounts.adminActivity(sql, {}, T0 + H);
  assert.deepEqual(
    sessions.map((s) => [s.username, s.device, s.created, s.active]),
    [
      ['asha', 'Safari on iPhone', T0 + H, true],
      ['asha', 'Chrome on Android', T0, true],
    ],
  );
});

test('signing out ends the session but keeps it in the log', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  assert.equal(accounts.sessionUser(sql, 'h-asha', T0 + MIN).id, asha);
  accounts.signOut(sql, 'h-asha', T0 + 5 * MIN);
  assert.equal(accounts.sessionUser(sql, 'h-asha', T0 + 6 * MIN), null, 'signed out');
  accounts.signOut(sql, 'h-asha', T0 + 7 * MIN); // twice: noted once
  const [s] = accounts.adminActivity(sql, {}, T0 + 10 * MIN).sessions;
  assert.equal(s.active, false);
  assert.equal(s.ended, T0 + 5 * MIN);
  assert.deepEqual(kinds(sql), ['signin', 'username', 'signout']);
  assert.equal(accounts.adminOverview(sql, T0 + 10 * MIN).people[0].signedIn, 0);
});

test('a session notes when it was last used, at most every 2 minutes', () => {
  const sql = memorySql();
  person(sql, 'asha');
  const lastUsed = () => accounts.adminActivity(sql, {}, T0 + H).sessions[0].seen;
  accounts.sessionUser(sql, 'h-asha', T0 + MIN);
  assert.equal(lastUsed(), T0);
  accounts.sessionUser(sql, 'h-asha', T0 + 3 * MIN);
  assert.equal(lastUsed(), T0 + 3 * MIN);
});

test('sessions from before the log was kept still show, with a sign-in time worked out', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha', T0, { device: 'Chrome on Mac' });
  sql.exec('INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)', 'old', asha, T0 + 100 * DAY);
  const old = accounts.adminActivity(sql, {}, T0).sessions.find((s) => s.device == null);
  assert.equal(old.created, T0 + 100 * DAY - accounts.SESSION_DAYS * DAY);
  assert.equal(accounts.sessionUser(sql, 'old', T0).id, asha, 'and still work');
});

test('device names from browsers', () => {
  const cases = {
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36':
      'Chrome on Android',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1':
      'Safari on iPhone',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1':
      'Chrome on iPhone',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0':
      'Edge on Windows',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:132.0) Gecko/20100101 Firefox/132.0': 'Firefox on Mac',
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36':
      'Samsung Internet on Android',
    curl: 'a browser',
  };
  for (const [ua, name] of Object.entries(cases)) assert.equal(accounts.deviceName(ua), name, ua);
  assert.equal(accounts.deviceName(''), null);
});

// ----- events -----

test('friends, pictures and rooms go in the log, with who else was in it', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  const ravi = person(sql, 'ravi');
  accounts.changeFriend(sql, asha, 'add', 'ravi', T0 + MIN);
  accounts.changeFriend(sql, ravi, 'add', 'asha', T0 + 2 * MIN); // accepts
  accounts.changeFriend(sql, asha, 'add', 'nobody', T0 + 3 * MIN); // an error: not noted
  accounts.setPicture(sql, asha, { type: 'image/jpeg', data: 'AAAA' }, T0 + 4 * MIN);
  accounts.roomOpened(sql, 'ROOMA', 'declare', asha, T0 + 5 * MIN);
  accounts.roomClosed(sql, 'ROOMA', 'admin', T0 + 6 * MIN, ravi);
  accounts.roomClosed(sql, 'ROOMA', 'idle', T0 + 7 * MIN); // already closed: not noted
  const { events } = accounts.adminActivity(sql, {}, T0 + H);
  assert.deepEqual(
    events.slice(0, 5).map((e) => [e.kind, e.user, e.other, e.room, e.detail]),
    [
      ['room-close', 'ravi', null, 'ROOMA', { reason: 'admin' }],
      ['room-open', 'asha', null, 'ROOMA', { game: 'declare' }],
      ['picture', 'asha', null, null, null],
      ['friend', 'ravi', 'asha', null, { action: 'add', status: 'friends' }],
      ['friend', 'asha', 'ravi', null, { action: 'add', status: 'sent' }],
    ],
  );
});

test('what a room sends is checked before it goes in the log', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  const ravi = person(sql, 'ravi');
  const now = T0 + H;
  accounts.logRoomEvents(
    sql,
    'ROOMB',
    [
      { kind: 'join', at: now - MIN, user: asha, name: 'asha' },
      { kind: 'removed', at: now - 30 * 1000, user: ravi, name: 'ravi', by: asha },
      { kind: 'signin', at: now, user: ravi }, // not something a room does
      { kind: 'leave', at: now + DAY, user: ravi }, // in the future: now instead
      { kind: 'join', at: now, user: null, name: 'guest' },
    ],
    now,
  );
  accounts.logRoomEvents(sql, 'bad code', [{ kind: 'join', user: asha }], now);
  const { events } = accounts.adminActivity(sql, {}, now);
  assert.deepEqual(
    events.slice(0, 4).map((e) => [e.kind, e.user, e.other, e.at, e.detail]),
    [
      ['join', null, null, now, { name: 'guest' }],
      ['leave', 'ravi', null, now, null],
      ['removed', 'ravi', 'asha', now - 30 * 1000, null],
      ['join', 'asha', null, now - MIN, null],
    ],
  );
});

test('the activity log comes a page at a time, and can be just one person', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  const ravi = person(sql, 'ravi');
  for (let i = 0; i < 250; i++) accounts.logEvent(sql, { kind: 'join', user: i % 2 ? asha : ravi, room: 'ROOMC' }, T0 + i);
  const first = accounts.adminActivity(sql, {}, T0 + H);
  assert.equal(first.events.length, 200);
  assert.equal(first.more, true);
  const next = accounts.adminActivity(sql, { before: first.events.at(-1).id }, T0 + H);
  assert.equal(next.sessions, null, 'sign-ins only come with the first page');
  assert.equal(first.events.length + next.events.length, 254); // 2 sign-ins, 2 usernames, 250 joins
  assert.equal(next.more, false);
  const hers = accounts.adminActivity(sql, { userId: asha }, T0 + H);
  assert.ok(hers.events.every((e) => e.user === 'asha'));
  assert.equal(hers.events.length, 127);
  assert.deepEqual(
    hers.sessions.map((s) => s.username),
    ['asha'],
  );
});

test('old events go after 180 days', () => {
  const sql = memorySql();
  for (let i = 1; i < 500; i++) accounts.logEvent(sql, { kind: 'join', room: 'OLDER' }, T0);
  accounts.logEvent(sql, { kind: 'join', room: 'NEWER' }, T0 + 181 * DAY); // the 500th: a clear-out
  const left = accounts.adminActivity(sql, {}, T0 + 181 * DAY).events;
  assert.deepEqual(
    left.map((e) => e.room),
    ['NEWER'],
  );
});

// ----- renaming -----

test('the admin can rename someone: checked, unique, and their saved games follow', () => {
  const sql = memorySql();
  const boss = person(sql, 'boss');
  const asha = person(sql, 'asha');
  person(sql, 'ravi');
  accounts.recordGame(
    sql,
    {
      game: 'declare',
      room: 'ROOMD',
      rounds: 3,
      lowWins: true,
      finished: true,
      players: [
        { name: 'asha', user: asha, score: 10, place: 1 },
        { name: 'ravi', user: 3, score: 40, place: 2 },
      ],
    },
    T0 + H,
  );
  assert.match(accounts.adminRename(sql, asha, 'no way!', boss).error, /letters, numbers/);
  assert.equal(accounts.adminRename(sql, asha, 'RAVI', boss).error, 'That username is taken.');
  assert.equal(accounts.adminRename(sql, asha, 'admin', boss).error, 'That username is taken.');
  assert.equal(accounts.adminRename(sql, 999, 'nobody', boss).error, 'No such person.');
  assert.deepEqual(accounts.adminRename(sql, asha, 'Asha_K', boss), { username: 'Asha_K' });
  assert.equal(accounts.sessionUser(sql, 'h-asha', T0 + 2 * H).username, 'Asha_K');
  const [game] = accounts.profile(sql, 3).games;
  assert.deepEqual(
    game.players.map((p) => p.name),
    ['Asha_K', 'ravi'],
  );
  assert.deepEqual(accounts.adminRename(sql, asha, 'asha_k', boss), { username: 'asha_k' }, 'changing only upper/lower case');
  const [e] = accounts.adminActivity(sql, {}, T0 + 3 * H).events;
  assert.deepEqual([e.kind, e.user, e.other, e.detail], ['rename', 'asha_k', 'boss', { from: 'Asha_K', to: 'asha_k' }]);
});

// ----- rooms -----

test('every room, newest first, with its history', () => {
  const sql = memorySql();
  const asha = person(sql, 'asha');
  const ravi = person(sql, 'ravi');
  accounts.roomOpened(sql, 'FIRST', 'declare', asha, T0);
  accounts.logRoomEvents(sql, 'FIRST', [{ kind: 'join', at: T0 + MIN, user: asha }, { kind: 'join', at: T0 + 2 * MIN, user: ravi }], T0 + 2 * MIN);
  accounts.recordGame(
    sql,
    { game: 'declare', room: 'FIRST', rounds: 2, lowWins: true, finished: false, ms: 20 * MIN, players: [{ name: 'asha', user: asha, score: 5, place: 1 }] },
    T0 + H,
  );
  accounts.roomClosed(sql, 'FIRST', 'idle', T0 + 2 * H);
  // The same code again later: a different room, with its own history.
  accounts.roomOpened(sql, 'FIRST', 'kachuful', ravi, T0 + DAY);
  accounts.logRoomEvents(sql, 'FIRST', [{ kind: 'join', at: T0 + DAY, user: ravi }], T0 + DAY);

  const { rooms, more } = accounts.adminRooms(sql);
  assert.equal(more, false);
  assert.deepEqual(
    rooms.map((r) => [r.code, r.game, r.host, r.closed, r.games, r.people]),
    [
      ['FIRST', 'kachuful', 'ravi', null, 0, 1],
      ['FIRST', 'declare', 'asha', T0 + 2 * H, 1, 2],
    ],
  );
  const old = accounts.adminRoom(sql, rooms[1].id);
  assert.deepEqual(
    old.events.map((e) => [e.kind, e.user]),
    [
      ['room-open', 'asha'],
      ['join', 'asha'],
      ['join', 'ravi'],
      ['game-saved', null],
      ['room-close', null],
    ],
  );
  assert.deepEqual(old.games.map((g) => [g.rounds, g.finished, g.ms, g.players]), [[2, false, 20 * MIN, [{ name: 'asha', score: 5, place: 1 }]]]);
  assert.equal(accounts.adminRoom(sql, 12345), null);
});

// ----- sounds -----

const mp3 = (bytes) => `data:audio/mpeg;base64,${Buffer.from(bytes).toString('base64')}`;

test('only MP3 files are taken as sounds, and not too long', () => {
  const id3 = [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0];
  const frame = [0xff, 0xfb, 0x90, 0x64, 0, 0];
  assert.ok(looksLikeMp3(new Uint8Array(id3)));
  assert.ok(looksLikeMp3(new Uint8Array(frame)));
  assert.ok(!looksLikeMp3(new Uint8Array([0x52, 0x49, 0x46, 0x46]))); // a WAV file
  assert.deepEqual(parseSound(mp3(frame)), { type: 'audio/mpeg', data: Buffer.from(frame).toString('base64'), size: 6 });
  assert.equal(parseSound(mp3(id3).replace('audio/mpeg', 'audio/mp3')).size, 10);
  assert.throws(() => parseSound(mp3([1, 2, 3, 4, 5])), /not an MP3/);
  assert.throws(() => parseSound(`data:audio/wav;base64,${Buffer.from(frame).toString('base64')}`), /Only MP3/);
  assert.throws(() => parseSound(mp3([...frame, ...new Array(MAX_SOUND_BYTES).fill(0)])), /too long/);
  assert.throws(() => parseSound(null), /Choose an MP3/);
  assert.equal(cleanSoundName('  Air   horn <b> '), 'Air horn b');
  assert.throws(() => cleanSoundName('  '), /name/);
  assert.equal(cleanEmoji(' 🎺 '), '🎺');
  assert.equal(cleanEmoji(''), null);
});

test('the soundboard: added by the admin, listed for everyone, fetched by version, removed', () => {
  const sql = memorySql();
  const boss = person(sql, 'boss');
  const horn = { name: 'Airhorn', emoji: '📯', type: 'audio/mpeg', data: 'SUQz', size: 3 };
  const { sound: added } = accounts.addSound(sql, horn, boss, 2, T0 + MIN);
  assert.deepEqual(added, { id: 1, name: 'Airhorn', emoji: '📯', ver: T0 + MIN, size: 3 });
  accounts.addSound(sql, { ...horn, name: 'Drum', emoji: null }, boss, 2, T0 + 2 * MIN);
  assert.match(accounts.addSound(sql, horn, boss, 2, T0).error, /full \(2 sounds\)/);
  assert.deepEqual(
    accounts.soundList(sql).map((s) => [s.name, s.emoji]),
    [
      ['Airhorn', '📯'],
      ['Drum', null],
    ],
  );
  assert.deepEqual(accounts.sound(sql, 1, T0 + MIN), { type: 'audio/mpeg', data: 'SUQz' });
  assert.equal(accounts.sound(sql, 1, T0), null, 'an old version is not found');
  assert.equal(accounts.removeSound(sql, 1, boss, T0 + H), true);
  assert.equal(accounts.removeSound(sql, 1, boss, T0 + H), false);
  assert.deepEqual(
    accounts.soundList(sql).map((s) => s.name),
    ['Drum'],
  );
  assert.equal(accounts.adminOverview(sql, T0 + H).totals.sounds, 1);
  assert.deepEqual(kinds(sql).slice(-3), ['sound-add', 'sound-add', 'sound-remove']);
});
