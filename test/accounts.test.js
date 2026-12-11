import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as accounts from '../src/accounts.js';
import { verifyIdToken } from '../src/google.js';
import { createRoom, join, handle, view, gameRecord, shouldSave } from '../src/room.js';

// The same calls a Durable Object's storage.sql takes, on an in-memory SQLite.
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

const DAY = 24 * 60 * 60 * 1000;

test('accounts: signing in makes one user per Google account, with sessions that end', () => {
  const sql = memorySql();
  const now = Date.UTC(2026, 11, 7);
  const first = accounts.signIn(sql, 'google-sub-1', 'hash-a', now);
  assert.deepEqual(first, { id: first.id, username: null, pic: null });
  const again = accounts.signIn(sql, 'google-sub-1', 'hash-b', now);
  assert.equal(again.id, first.id, 'same Google account, same user');
  assert.notEqual(accounts.signIn(sql, 'google-sub-2', 'hash-c', now).id, first.id);

  assert.equal(accounts.sessionUser(sql, 'hash-a', now + DAY).id, first.id);
  assert.equal(accounts.sessionUser(sql, 'nope', now), null);
  assert.equal(accounts.sessionUser(sql, 'hash-a', now + (accounts.SESSION_DAYS + 1) * DAY), null, 'sessions expire');
  accounts.signOut(sql, 'hash-a');
  assert.equal(accounts.sessionUser(sql, 'hash-a', now), null, 'signed out');
  assert.equal(accounts.sessionUser(sql, 'hash-b', now).id, first.id, 'other devices stay signed in');
});

test('accounts: a username is set once, is unique ignoring case, and follows the rules', () => {
  const sql = memorySql();
  const a = accounts.signIn(sql, 'g-a', 'h-a');
  const b = accounts.signIn(sql, 'g-b', 'h-b');
  assert.match(accounts.setUsername(sql, a.id, 'ab').error, /3 to 20/);
  assert.match(accounts.setUsername(sql, a.id, 'has space').error, /3 to 20/);
  assert.match(accounts.setUsername(sql, a.id, 'x'.repeat(21)).error, /3 to 20/);
  assert.match(accounts.setUsername(sql, a.id, 'Host').error, /taken/);
  assert.deepEqual(accounts.setUsername(sql, a.id, 'Asha_K'), { user: { id: a.id, username: 'Asha_K', pic: null } });
  assert.match(accounts.setUsername(sql, a.id, 'asha2').error, /can't be changed/);
  assert.match(accounts.setUsername(sql, b.id, 'asha_k').error, /taken/, 'case does not matter');
  assert.equal(accounts.setUsername(sql, b.id, 'ravi').user.username, 'ravi');
  assert.equal(accounts.sessionUser(sql, 'h-a').username, 'Asha_K');
  assert.match(accounts.setUsername(sql, 999, 'ghost').error, /sign in/);
});

test('accounts: finished games go on the profiles of the signed-in players in them', () => {
  const sql = memorySql();
  const a = accounts.signIn(sql, 'g-a', 'h-a');
  const b = accounts.signIn(sql, 'g-b', 'h-b');
  accounts.setUsername(sql, a.id, 'asha');
  accounts.setUsername(sql, b.id, 'ravi');
  const players = (sa, sb) => [
    { name: 'asha', user: a.id, score: sa, place: sa >= sb ? 1 : 2 },
    { name: 'ravi', user: b.id, score: sb, place: sb >= sa ? 1 : 2 },
    { name: 'Guest', user: null, score: 0, place: 3 },
  ];
  accounts.recordGame(sql, { game: 'kachuful', room: 'AAAAA', rounds: 13, lowWins: false, finished: true, players: players(90, 60) }, 1000);
  accounts.recordGame(sql, { game: 'kachuful', room: 'BBBBB', rounds: 4, lowWins: false, finished: false, players: players(50, 20) }, 2000);
  accounts.recordGame(sql, { game: 'declare', room: 'CCCCC', rounds: 5, lowWins: true, finished: true, players: players(10, 30) }, 3000);

  const p = accounts.profile(sql, a.id);
  assert.equal(p.user.username, 'asha');
  assert.deepEqual(p.stats, [
    // The unfinished game doesn't count as a win or for the best score.
    { game: 'kachuful', played: 2, finished: 1, won: 1, best: 90, average: 70 },
    { game: 'declare', played: 1, finished: 1, won: 0, best: 10, average: 10 },
  ]);
  assert.deepEqual(
    p.games.map((g) => [g.game, g.ended, g.score, g.place, g.finished]),
    [
      ['declare', 3000, 10, 2, true],
      ['kachuful', 2000, 50, 1, false],
      ['kachuful', 1000, 90, 1, true],
    ],
    'newest first',
  );
  assert.deepEqual(p.games[0].players, [
    { name: 'asha', score: 10, place: 2, you: true },
    { name: 'ravi', score: 30, place: 1, you: false },
    { name: 'Guest', score: 0, place: 3, you: false },
  ]);
  assert.ok(!JSON.stringify(p.games).includes('"user":'), "no one's account id goes out");
  assert.deepEqual(Object.keys(p.user), ['username', 'created', 'pic', 'friends']);
  assert.equal(p.more, false);
  assert.equal(accounts.profile(sql, b.id).games.length, 3);
  assert.equal(accounts.profile(sql, 12345), null);
});

test('accounts: the profile shows games a page at a time', () => {
  const sql = memorySql();
  const a = accounts.signIn(sql, 'g-a', 'h-a');
  for (let i = 0; i < accounts.PAGE + 5; i++) {
    accounts.recordGame(sql, { game: 'declare', room: 'AAAAA', rounds: 1, lowWins: true, finished: true, players: [{ name: 'a', user: a.id, score: i, place: 1 }] }, i);
  }
  const first = accounts.profile(sql, a.id);
  assert.equal(first.games.length, accounts.PAGE);
  assert.equal(first.more, true);
  const next = accounts.profile(sql, a.id, first.games.at(-1).id);
  assert.equal(next.games.length, 5);
  assert.equal(next.more, false);
  assert.equal(next.games[0].score, 4);
  assert.equal(first.stats[0].played, accounts.PAGE + 5);
});

// ----- Google ID tokens -----

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const text = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

async function googleLike() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };
  async function sign(claims, { kid = 'key-1', key = pair.privateKey } = {}) {
    const head = text({ alg: 'RS256', kid, typ: 'JWT' });
    const body = text(claims);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
  }
  return { jwk, sign };
}

test('google: only a token Google signed for this site, and still good, signs you in', async () => {
  const google = await googleLike();
  const other = await googleLike();
  const now = Date.UTC(2026, 11, 7);
  const sec = now / 1000;
  const clientId = 'cardroom.apps.googleusercontent.com';
  const good = { iss: 'https://accounts.google.com', aud: clientId, sub: '1234567890', iat: sec - 10, exp: sec + 3600 };
  let refreshed = 0;
  const keys = async (refresh) => {
    if (refresh) refreshed++;
    return [google.jwk];
  };
  const check = (token) => verifyIdToken(token, { clientId, keys, now });

  assert.equal((await check(await google.sign(good))).sub, '1234567890');
  assert.equal((await check(await google.sign({ ...good, iss: 'accounts.google.com' }))).sub, '1234567890');
  assert.equal(await check(await google.sign({ ...good, aud: 'someone-else' })), null, 'made for another site');
  assert.equal(await check(await google.sign({ ...good, iss: 'https://evil.example' })), null, 'not from Google');
  assert.equal(await check(await google.sign({ ...good, exp: sec - 120 })), null, 'expired');
  assert.equal(await check(await google.sign({ ...good, sub: '' })), null, 'no account id');
  assert.equal(await check(await other.sign(good)), null, 'signed with a key that is not Google’s');
  const token = await google.sign(good);
  const [h, , s] = token.split('.');
  assert.equal(await check(`${h}.${text({ ...good, sub: 'someone' })}.${s}`), null, 'changed after signing');
  assert.equal(await check(await google.sign(good, { kid: 'new-key' })), null, 'a key Google does not have');
  assert.equal(refreshed, 1, "an unknown key makes it ask Google for new keys, once");
  assert.equal(await check('not.a.token'), null);
  assert.equal(await check(undefined), null);
  assert.equal(await verifyIdToken(token, { clientId: '', keys, now }), null, 'no sign-in without a client id');
});

// ----- rooms with signed-in players -----

const A = 'host-token-aaaaaaaa';
const B = 'player-token-bbbbbbbb';
const C = 'player-token-cccccccc';
const D = 'player-token-dddddddd';

test('rooms: signed-in players play under their username and keep their seat on any device', () => {
  const room = createRoom({ code: 'ACCTS', game: 'kachuful', hostToken: A });
  const asha = { id: 7, username: 'asha_k' };
  const a = join(room, A, 'Asha', asha);
  assert.equal(room.players[0].name, 'asha_k', 'the typed name is not used');
  assert.equal(join(room, 'phone-token-zzzzzzzz', 'whatever', asha), a, 'same account on a phone: same seat');
  assert.equal(room.players.length, 1);

  const b = join(room, B, 'Ravi');
  assert.equal(join(room, B, 'Ravi', { id: 8, username: 'ravi' }), b, 'a guest who signs in keeps their seat');
  assert.equal(room.players[1].name, 'ravi');
  // Another account on the same browser is someone else.
  const c = join(room, B, 'x', { id: 9, username: 'meera' });
  assert.notEqual(c, b);
  // A guest can't take a signed-in player's seat with their browser's token.
  const d = join(room, A, 'Imposter');
  assert.notEqual(d, a);
  assert.deepEqual(
    view(room, a, new Set()).players.map((p) => p.name),
    ['asha_k', 'ravi', 'meera', 'Imposter'],
  );
  assert.ok(!JSON.stringify(view(room, a, new Set())).includes('"user"'), 'account ids stay on the server');
});

test('rooms: a game is saved once it is over, with places, if anyone in it is signed in', () => {
  const room = createRoom({ code: 'SAVED', game: 'declare', hostToken: A });
  const a = join(room, A, 'Asha', { id: 1, username: 'asha' });
  const b = join(room, B, 'Ravi');
  const c = join(room, C, 'Meera');
  assert.equal(shouldSave(room), false, 'no rounds played');
  Object.assign(room, { phase: 'roundEnd', history: [{ no: 1, points: {} }] });
  room.players.find((p) => p.id === a).score = 20;
  room.players.find((p) => p.id === b).score = 5;
  room.players.find((p) => p.id === c).score = 20;
  assert.equal(shouldSave(room), true);
  handle(room, a, { t: 'end' }, new Set([a]));
  assert.deepEqual(gameRecord(room), {
    game: 'declare',
    room: 'SAVED',
    rounds: 1,
    lowWins: true,
    finished: true,
    players: [
      { name: 'Ravi', user: null, score: 5, place: 1 },
      { name: 'asha', user: 1, score: 20, place: 2 },
      { name: 'Meera', user: null, score: 20, place: 2 },
    ],
    ms: null, // how long it lasted: unknown here, since no round was dealt
  });
  room.saved = true;
  assert.equal(shouldSave(room), false, 'saved once');
  handle(room, a, { t: 'again' }, new Set([a]));
  assert.equal(room.saved, false, 'a new game is saved again');

  const guests = createRoom({ code: 'GUEST', game: 'declare', hostToken: A });
  join(guests, A, 'Asha');
  guests.history.push({ no: 1, points: {} });
  assert.equal(shouldSave(guests), false, 'nobody signed in: nothing to save');
});

// ----- the host removing a player -----

function fourPlayerRoom(game) {
  const room = createRoom({ code: 'KICKS', game, hostToken: A });
  const ids = [A, B, C, D].map((t, i) => join(room, t, ['Asha', 'Ravi', 'Meera', 'Dev'][i]));
  return { room, ids, online: new Set(ids) };
}

test('rooms: the host removing a player mid-round deals everyone left a new round', () => {
  for (const game of ['declare', 'kachuful']) {
    const { room, ids, online } = fourPlayerRoom(game);
    const [a, b, , d] = ids;
    handle(room, a, { t: 'start' }, online);
    const deal = room.deal;
    handle(room, a, { t: 'kick', pid: d }, online);
    assert.equal(room.phase, 'playing', `${game}: still playing`);
    assert.equal(room.deal, deal + 1, `${game}: new cards`);
    assert.equal(room.roundNo, 1, `${game}: the stopped round doesn't count`);
    assert.deepEqual([...room.round.order].sort(), ids.slice(0, 3).sort(), `${game}: dealt to the three left`);
    assert.equal(room.history.length, 0, `${game}: no points`);
    assert.deepEqual(room.notice, { n: 1, name: 'Dev', by: a, round: 1, redealt: true });
    assert.deepEqual(view(room, b, online).notice, room.notice);
  }
});

test('rooms: with too few left for a new round, the round stops and says who was removed', () => {
  const { room, ids, online } = fourPlayerRoom('kaaditiri');
  const [a, , c] = ids;
  handle(room, a, { t: 'start' }, online);
  handle(room, a, { t: 'kick', pid: c }, online);
  assert.equal(room.phase, 'roundEnd');
  assert.deepEqual(room.result, { no: 1, aborted: true, left: 'Meera', removed: true });
  assert.deepEqual(room.notice, { n: 1, name: 'Meera', by: a, round: 1, redealt: false });
  assert.throws(() => handle(room, a, { t: 'start' }, online), /at least 4/);
});

test('rooms: removing someone between rounds, or who has no cards yet, leaves the game as it is', () => {
  const { room, ids, online } = fourPlayerRoom('kachuful');
  const [a, b] = ids;
  handle(room, a, { t: 'start' }, online);
  const late = join(room, 'late-token-eeeeeeee', 'Tara'); // dealt in next round
  const deal = room.deal;
  handle(room, a, { t: 'kick', pid: late }, online);
  assert.equal(room.deal, deal, 'same cards');
  assert.equal(room.notice.round, null);
  assert.throws(() => handle(room, b, { t: 'kick', pid: a }, online), /Only the host/);
  assert.throws(() => handle(room, a, { t: 'kick', pid: a }, online), /Leave/);
});
