// Accounts: people who sign in with Google, their sessions, profile pictures, friends, and the
// games they have played. Everything is kept by one Durable Object (Accounts in worker.js) in its
// SQLite database, which is part of Cloudflare's free plan. These functions take its sql handle, so
// they can be tested with any SQLite.
//
// From Google the account's id ("sub") and its email address are kept (only the site's admins see
// the address, on the admin page): no name or picture. For the site's admins (see ADMIN_EMAILS in
// worker.js) a fingerprint of their email address is kept too (admin_key, a SHA-256 hash), so they
// stay admins while it's on the list.
// Sessions are stored as a SHA-256 hash of the cookie, so the table alone can't be used to sign in.
//
// For the admin page it also keeps when each person was on the site (visits), each sign-in (with
// the kind of device: browser and system, from the browser's user agent), what happened (events:
// sign-ins, rooms, games, friends...), how long each game lasted, and every room that was made and
// when it closed. No IP addresses or locations.
//
// It also keeps the soundboard's sounds (see sound.js).

export const USERNAME_RULE = '3 to 20 letters, numbers or _';
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const RESERVED = new Set(['you', 'host', 'admin', 'someone', 'cardroom', 'guest']);
export const SESSION_DAYS = 180;
const DAY = 24 * 60 * 60 * 1000;
export const PAGE = 20; // games per page on a profile
export const MAX_FRIENDS = 300;
export const MAX_REQUESTS = 50; // friend requests you have sent that are still waiting
export const VISIT_GAP = 30 * 60 * 1000; // back after this long away: a new visit
const VISIT_STEP = 2 * 60 * 1000; // a visit's end time is moved on at most this often
const EVENT_DAYS = 180; // events are kept this long
const MAX_EVENTS = 100_000; // and at most this many

const rows = (sql, query, ...params) => sql.exec(query, ...params).toArray();

export function setup(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    google TEXT NOT NULL UNIQUE,
    username TEXT UNIQUE COLLATE NOCASE,
    created INTEGER NOT NULL)`);
  addColumn(sql, 'users', 'admin_key', 'TEXT');
  addColumn(sql, 'users', 'email', 'TEXT'); // from Google, when they last signed in (null before this was kept)
  sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires INTEGER NOT NULL)`);
  sql.exec('CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)');
  // A session's sign-in time, when it was last used, the device, and when it was signed out (a
  // signed-out session is kept until it would have expired, for the admin page's log). Null for
  // sessions from before these were kept.
  addColumn(sql, 'sessions', 'created', 'INTEGER');
  addColumn(sql, 'sessions', 'seen', 'INTEGER');
  addColumn(sql, 'sessions', 'device', 'TEXT');
  addColumn(sql, 'sessions', 'ended', 'INTEGER');
  // What happened, for the admin page. user_id: who it's about; other_id: the other person in it
  // (the friend, the host who let them in, the admin who renamed them); room: the room's code;
  // detail: JSON, depending on the kind (see logEvent's callers).
  sql.exec(`CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    user_id INTEGER,
    other_id INTEGER,
    room TEXT,
    detail TEXT)`);
  sql.exec('CREATE INDEX IF NOT EXISTS events_user ON events (user_id, id)');
  sql.exec('CREATE INDEX IF NOT EXISTS events_room ON events (room, at)');
  // The soundboard: MP3s, base64. ver changes if a sound is replaced, so its address can be cached.
  sql.exec(`CREATE TABLE IF NOT EXISTS sounds (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    emoji TEXT,
    ver INTEGER NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    data TEXT NOT NULL,
    added INTEGER NOT NULL,
    added_by INTEGER)`);
  // One row per game. players: the final scores of everyone at the table, signed in or not:
  // [{ name, user (id or null), score, place }]
  sql.exec(`CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    room TEXT NOT NULL,
    ended INTEGER NOT NULL,
    rounds INTEGER NOT NULL,
    low_wins INTEGER NOT NULL,
    finished INTEGER NOT NULL,
    players TEXT NOT NULL)`);
  // How long the game lasted, from the first deal (null for games saved before this was kept).
  addColumn(sql, 'games', 'ms', 'INTEGER');
  // Which signed-in players were in which game, for their profiles.
  sql.exec(`CREATE TABLE IF NOT EXISTS plays (
    user_id INTEGER NOT NULL,
    game_id INTEGER NOT NULL,
    score INTEGER NOT NULL,
    place INTEGER NOT NULL,
    PRIMARY KEY (user_id, game_id))`);
  // Each player's totals for each game, kept up to date as games are saved (see recordGame).
  // finished: games the host ended (only those can be won). best: the best final score in a
  // finished game (lowest in games where low scores win). last: when they last played it.
  sql.exec(`CREATE TABLE IF NOT EXISTS stats (
    user_id INTEGER NOT NULL,
    game TEXT NOT NULL,
    played INTEGER NOT NULL,
    finished INTEGER NOT NULL,
    won INTEGER NOT NULL,
    points INTEGER NOT NULL,
    best INTEGER,
    last INTEGER NOT NULL,
    PRIMARY KEY (user_id, game))`);
  // Profile pictures: a small square image (about 15 KB), base64. ver changes with every new
  // picture, so the picture's address can be cached for good.
  sql.exec(`CREATE TABLE IF NOT EXISTS pictures (
    user_id INTEGER PRIMARY KEY,
    ver INTEGER NOT NULL,
    type TEXT NOT NULL,
    data TEXT NOT NULL)`);
  // Friends: a request until the other person accepts, then one row each way.
  sql.exec(`CREATE TABLE IF NOT EXISTS friend_requests (
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    sent INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id))`);
  sql.exec('CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests (to_id)');
  sql.exec(`CREATE TABLE IF NOT EXISTS friends (
    user_id INTEGER NOT NULL,
    friend_id INTEGER NOT NULL,
    since INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id))`);
  // When people were on the site: a visit runs from when they arrived until they were last seen
  // (a page load, joining a room, or the end of a game they played), with gaps under VISIT_GAP.
  sql.exec(`CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    start INTEGER NOT NULL,
    last INTEGER NOT NULL)`);
  sql.exec('CREATE INDEX IF NOT EXISTS visits_user ON visits (user_id, last)');
  sql.exec('CREATE INDEX IF NOT EXISTS visits_last ON visits (last)');
  // Every room made: closed is null while it's open. reason: idle (closed itself after nothing
  // happened), admin (closed from the admin page) or gone (it wasn't there when asked).
  sql.exec(`CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL,
    game TEXT NOT NULL,
    host_id INTEGER,
    created INTEGER NOT NULL,
    closed INTEGER,
    reason TEXT)`);
  sql.exec('CREATE INDEX IF NOT EXISTS rooms_code ON rooms (code, closed)');
  sql.exec('CREATE INDEX IF NOT EXISTS rooms_closed ON rooms (closed)');
  // Games saved before the stats table existed are counted once, the first time this runs.
  if (!rows(sql, 'SELECT 1 FROM stats LIMIT 1').length && rows(sql, 'SELECT 1 FROM plays LIMIT 1').length) {
    rebuildStats(sql);
  }
}

function addColumn(sql, table, column, type) {
  if (!rows(sql, `PRAGMA table_info(${table})`).some((c) => c.name === column)) {
    sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

// Works out every player's totals again from their saved games.
export function rebuildStats(sql) {
  sql.exec('DELETE FROM stats');
  sql.exec(`INSERT INTO stats (user_id, game, played, finished, won, points, best, last)
    SELECT p.user_id, g.game, COUNT(*), SUM(g.finished), SUM(g.finished = 1 AND p.place = 1), SUM(p.score),
           CASE WHEN MAX(g.low_wins) = 1 THEN MIN(CASE WHEN g.finished = 1 THEN p.score END)
                ELSE MAX(CASE WHEN g.finished = 1 THEN p.score END) END,
           MAX(g.ended)
      FROM plays p JOIN games g ON g.id = p.game_id
     GROUP BY p.user_id, g.game`);
}

// What the Worker and rooms know about a signed-in user. pic: their picture's version, or null.
// admin: true only for an admin whose key is still one of adminKeys.
function publicUser(u, adminKeys = []) {
  if (!u) return null;
  const admin = !!u.admin_key && adminKeys.includes(u.admin_key);
  return { id: u.id, username: u.username ?? null, pic: u.pic ?? null, ...(admin && { admin: true }) };
}

const USER_COLUMNS = 'u.id, u.username, u.admin_key, pic.ver AS pic';
const WITH_PICTURE = 'LEFT JOIN pictures pic ON pic.user_id = u.id';

// After Google has vouched for the account: finds or creates the user and starts a session.
// adminKey: the fingerprint of their email address if it's on the admin list, otherwise null
// (which also clears one kept from before). email: their address, as Google checked it (kept for
// the admin page); device: the kind of device, e.g. "Chrome on Android" (see deviceName).
export function signIn(sql, google, hash, now = Date.now(), adminKey = null, { email = null, device = null } = {}) {
  if (typeof google !== 'string' || !google || google.length > 255) throw new Error('Bad account id');
  const isNew = !rows(sql, 'SELECT 1 FROM users WHERE google = ?', google).length;
  sql.exec('INSERT INTO users (google, created) VALUES (?, ?) ON CONFLICT (google) DO NOTHING', google, now);
  const address = typeof email === 'string' && email.length <= 254 ? email.trim().toLowerCase() : null;
  sql.exec('UPDATE users SET admin_key = ?, email = COALESCE(?, email) WHERE google = ?', adminKey, address, google);
  const user = rows(sql, `SELECT ${USER_COLUMNS} FROM users u ${WITH_PICTURE} WHERE u.google = ?`, google)[0];
  sql.exec('DELETE FROM sessions WHERE expires < ?', now);
  const kind = typeof device === 'string' ? device.slice(0, 60) : null;
  sql.exec(
    'INSERT INTO sessions (hash, user_id, expires, created, seen, device) VALUES (?, ?, ?, ?, ?, ?)',
    hash,
    user.id,
    now + SESSION_DAYS * DAY,
    now,
    now,
    kind,
  );
  seen(sql, user.id, now);
  logEvent(sql, { kind: 'signin', user: user.id, detail: { device: kind, ...(isNew && { new: true }) } }, now);
  return publicUser(user, adminKey ? [adminKey] : []);
}

// The signed-in user for a session, or null if it has expired or was signed out. adminKeys: the
// fingerprints of the admins' email addresses now (an admin taken off the list stops being one).
export function sessionUser(sql, hash, now = Date.now(), adminKeys = []) {
  const user = rows(
    sql,
    `SELECT ${USER_COLUMNS}, s.seen AS session_seen FROM sessions s JOIN users u ON u.id = s.user_id ${WITH_PICTURE}
      WHERE s.hash = ? AND s.expires > ? AND s.ended IS NULL`,
    hash,
    now,
  )[0];
  if (user) {
    seen(sql, user.id, now);
    if (!(user.session_seen >= now - VISIT_STEP)) sql.exec('UPDATE sessions SET seen = ? WHERE hash = ?', now, hash);
  }
  return publicUser(user, adminKeys);
}

// Signs a session out. It's kept (marked ended) for the admin page's log until it would have expired.
export function signOut(sql, hash, now = Date.now()) {
  const ended = rows(sql, 'UPDATE sessions SET ended = ? WHERE hash = ? AND ended IS NULL RETURNING user_id', now, hash)[0];
  if (ended) logEvent(sql, { kind: 'signout', user: ended.user_id }, now);
}

// "Chrome on Android", "Safari on iPhone"...: the kind of device, from a browser's user agent.
export function deviceName(userAgent) {
  const ua = String(userAgent ?? '');
  if (!ua) return null;
  const browser = /EdgA?\/|EdgiOS/.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /SamsungBrowser/.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS/.test(ua)
          ? 'Firefox'
          : /CriOS|Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'a browser';
  const system = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Macintosh|Mac OS X/.test(ua)
              ? 'Mac'
              : /Linux/.test(ua)
                ? 'Linux'
                : null;
  return system ? `${browser} on ${system}` : browser;
}

// Usernames are set once and their owner can't change them (the admin can: see adminRename). They
// are unique, ignoring upper/lower case.
// Returns { user } or { error }.
export function setUsername(sql, userId, wanted) {
  const name = String(wanted ?? '').trim();
  if (!USERNAME.test(name)) return { error: `Usernames are ${USERNAME_RULE}.` };
  const user = rows(sql, 'SELECT id, username FROM users WHERE id = ?', userId)[0];
  if (!user) return { error: 'Please sign in again.' };
  if (user.username) return { error: "Your username is already set. It can't be changed." };
  if (RESERVED.has(name.toLowerCase()) || rows(sql, 'SELECT 1 FROM users WHERE username = ?', name).length) {
    return { error: 'That username is taken. Try another.' };
  }
  sql.exec('UPDATE users SET username = ? WHERE id = ? AND username IS NULL', name, userId);
  logEvent(sql, { kind: 'username', user: userId, detail: { name } });
  return { user: publicUser({ id: userId, username: name, pic: pictureVersion(sql, userId) }) };
}

// ----- profile pictures -----

// picture: { type, data } (data in base64, checked by parsePhoto in photo.js), or null to remove
// it. Returns the new version, or null.
export function setPicture(sql, userId, picture, now = Date.now()) {
  if (!picture) {
    sql.exec('DELETE FROM pictures WHERE user_id = ?', userId);
    logEvent(sql, { kind: 'picture', user: userId, detail: { removed: true } }, now);
    return null;
  }
  const ver = Math.max(now, (pictureVersion(sql, userId) ?? 0) + 1);
  sql.exec('INSERT OR REPLACE INTO pictures (user_id, ver, type, data) VALUES (?, ?, ?, ?)', userId, ver, picture.type, picture.data);
  logEvent(sql, { kind: 'picture', user: userId }, now);
  return ver;
}

export function pictureVersion(sql, userId) {
  return rows(sql, 'SELECT ver FROM pictures WHERE user_id = ?', userId)[0]?.ver ?? null;
}

// A picture by username and version: { type, data } or null. An old version is not found.
export function picture(sql, username, ver) {
  const row = rows(
    sql,
    'SELECT p.type, p.data FROM pictures p JOIN users u ON u.id = p.user_id WHERE u.username = ? AND p.ver = ?',
    String(username ?? ''),
    ver,
  )[0];
  return row ? { type: row.type, data: row.data } : null;
}

// ----- games and stats -----

// Saves a game (see gameRecord in room.js) for every signed-in player in it, and adds it to their
// totals.
export function recordGame(sql, record, now = Date.now()) {
  const { id } = rows(
    sql,
    'INSERT INTO games (game, room, ended, rounds, low_wins, finished, players, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
    record.game,
    record.room,
    now,
    record.rounds,
    record.lowWins ? 1 : 0,
    record.finished ? 1 : 0,
    JSON.stringify(record.players),
    gameMs(record),
  )[0];
  logEvent(
    sql,
    {
      kind: 'game-saved',
      room: record.room,
      detail: { id, game: record.game, finished: !!record.finished, rounds: record.rounds, ms: gameMs(record) },
    },
    now,
  );
  const finished = record.finished ? 1 : 0;
  for (const p of record.players) {
    if (p.user == null) continue;
    seen(sql, p.user, now - (gameMs(record) ?? 0), now);
    sql.exec('INSERT OR IGNORE INTO plays (user_id, game_id, score, place) VALUES (?, ?, ?, ?)', p.user, id, p.score, p.place);
    sql.exec(
      `INSERT INTO stats (user_id, game, played, finished, won, points, best, last) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, game) DO UPDATE SET
         played = played + 1,
         finished = finished + excluded.finished,
         won = won + excluded.won,
         points = points + excluded.points,
         best = CASE WHEN excluded.best IS NULL THEN best
                     WHEN best IS NULL THEN excluded.best
                     WHEN ? THEN MIN(best, excluded.best)
                     ELSE MAX(best, excluded.best) END,
         last = MAX(last, excluded.last)`,
      p.user,
      record.game,
      finished,
      finished && p.place === 1 ? 1 : 0,
      p.score,
      finished ? p.score : null,
      now,
      record.lowWins ? 1 : 0,
    );
  }
  return id;
}

// How long a game lasted, in ms: from the record, if it makes sense (at most a day).
const gameMs = (record) => (Number.isInteger(record.ms) && record.ms >= 0 && record.ms <= DAY ? record.ms : null);

// A user's profile: their totals for each game, and their games, newest first, PAGE at a time.
// before: the id of the last game already shown, for the next page. viewer: who is looking (the
// user themself, or a friend); each player line says whether it is the profile's owner (you) and,
// for a friend looking, whether it is them (viewer).
export function profile(sql, userId, before = null, viewer = userId) {
  const user = rows(sql, `SELECT u.username, u.created, pic.ver AS pic FROM users u ${WITH_PICTURE} WHERE u.id = ?`, userId)[0];
  if (!user) return null;
  const stats = rows(
    sql,
    'SELECT game, played, finished, won, points, best FROM stats WHERE user_id = ? ORDER BY played DESC, last DESC',
    userId,
  ).map((s) => ({
    game: s.game,
    played: s.played,
    finished: s.finished,
    won: s.won,
    best: s.best ?? null,
    average: Math.round(s.points / s.played),
  }));
  const found = rows(
    sql,
    `SELECT g.id, g.game, g.ended, g.rounds, g.low_wins, g.finished, g.players, p.score, p.place
       FROM plays p JOIN games g ON g.id = p.game_id
      WHERE p.user_id = ? AND p.game_id < ? ORDER BY p.game_id DESC LIMIT ?`,
    userId,
    Number.isInteger(before) ? before : Number.MAX_SAFE_INTEGER,
    PAGE + 1,
  );
  const games = found.slice(0, PAGE).map((g) => ({
    id: g.id,
    game: g.game,
    ended: g.ended,
    rounds: g.rounds,
    lowWins: !!g.low_wins,
    finished: !!g.finished,
    score: g.score,
    place: g.place,
    // Account ids stay here: only whether each line is the owner (or the friend looking) goes out.
    players: JSON.parse(g.players).map((p) => ({
      name: p.name,
      score: p.score,
      place: p.place,
      you: p.user === userId,
      ...(viewer !== userId && { viewer: p.user === viewer }),
    })),
  }));
  const friends = rows(sql, 'SELECT COUNT(*) AS n FROM friends WHERE user_id = ?', userId)[0].n;
  return {
    user: { username: user.username, created: user.created, pic: user.pic ?? null, friends },
    stats,
    games,
    more: found.length > PAGE,
  };
}

// ----- friends -----

function userByName(sql, username) {
  if (typeof username !== 'string' || !USERNAME.test(username)) return null;
  return rows(sql, 'SELECT id, username FROM users WHERE username = ?', username)[0] ?? null;
}

const areFriends = (sql, a, b) => rows(sql, 'SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?', a, b).length > 0;
const asked = (sql, from, to) => rows(sql, 'SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?', from, to).length > 0;
const count = (sql, query, ...params) => rows(sql, query, ...params)[0].n;

function makeFriends(sql, a, b, now) {
  sql.exec('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', a, b, b, a);
  sql.exec('INSERT OR IGNORE INTO friends (user_id, friend_id, since) VALUES (?, ?, ?), (?, ?, ?)', a, b, now, b, a, now);
}

// Your friends, requests waiting for your answer (incoming) and requests you sent (outgoing):
// each { username, pic, at } (at: when you became friends, or when the request was sent).
export function friendList(sql, userId) {
  const list = (query) => rows(sql, query, userId).map((r) => ({ username: r.username, pic: r.pic ?? null, at: r.at }));
  return {
    friends: list(`SELECT u.username, pic.ver AS pic, f.since AS at
                     FROM friends f JOIN users u ON u.id = f.friend_id ${WITH_PICTURE}
                    WHERE f.user_id = ? ORDER BY u.username COLLATE NOCASE`),
    incoming: list(`SELECT u.username, pic.ver AS pic, r.sent AS at
                      FROM friend_requests r JOIN users u ON u.id = r.from_id ${WITH_PICTURE}
                     WHERE r.to_id = ? ORDER BY r.sent DESC`),
    outgoing: list(`SELECT u.username, pic.ver AS pic, r.sent AS at
                      FROM friend_requests r JOIN users u ON u.id = r.to_id ${WITH_PICTURE}
                     WHERE r.from_id = ? ORDER BY r.sent DESC`),
  };
}

// One change to your friends. action: add (send a request, or accept theirs if they asked
// first), accept, decline, cancel (a request you sent) or remove (a friend).
// Returns { status, username } or { error }.
export function changeFriend(sql, userId, action, username, now = Date.now()) {
  const out = friendChange(sql, userId, action, username, now);
  if (!out.error) {
    const other = userByName(sql, out.username);
    logEvent(sql, { kind: 'friend', user: userId, other: other?.id, detail: { action, status: out.status } }, now);
  }
  return out;
}

function friendChange(sql, userId, action, username, now) {
  const other = userByName(sql, username);
  if (!other) return { error: 'No one has that username.' };
  if (other.id === userId) return { error: "That's you." };
  const done = (status) => ({ status, username: other.username });
  const full = () => count(sql, 'SELECT COUNT(*) AS n FROM friends WHERE user_id = ?', userId) >= MAX_FRIENDS;

  switch (action) {
    case 'add':
      if (areFriends(sql, userId, other.id)) return done('friends');
      if (asked(sql, other.id, userId)) return friendChange(sql, userId, 'accept', username, now);
      if (asked(sql, userId, other.id)) return done('sent');
      if (full()) return { error: `You have ${MAX_FRIENDS} friends, the most Cardroom allows.` };
      if (count(sql, 'SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?', userId) >= MAX_REQUESTS) {
        return { error: `You have ${MAX_REQUESTS} friend requests waiting. Cancel some first.` };
      }
      sql.exec('INSERT INTO friend_requests (from_id, to_id, sent) VALUES (?, ?, ?)', userId, other.id, now);
      return done('sent');
    case 'accept':
      if (areFriends(sql, userId, other.id)) return done('friends');
      if (!asked(sql, other.id, userId)) return { error: 'That friend request is no longer there.' };
      if (full()) return { error: `You have ${MAX_FRIENDS} friends, the most Cardroom allows.` };
      makeFriends(sql, userId, other.id, now);
      return done('friends');
    case 'decline':
      sql.exec('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?', other.id, userId);
      return done('declined');
    case 'cancel':
      sql.exec('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?', userId, other.id);
      return done('cancelled');
    case 'remove':
      sql.exec('DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)', userId, other.id, other.id, userId);
      return done('removed');
    default:
      return { error: 'Unknown request.' };
  }
}

// Someone's profile, for a friend of theirs (or themself). Returns the profile, or { error, status }.
export function friendProfile(sql, viewerId, username, before = null) {
  const other = userByName(sql, username);
  if (!other) return { error: 'No one has that username.', status: 404 };
  if (other.id !== viewerId && !areFriends(sql, viewerId, other.id)) {
    return { error: "Only friends can see each other's games.", status: 403 };
  }
  return profile(sql, other.id, before, viewerId);
}

// ----- visits -----

// Someone was on the site from `from` until `to`: their latest visit runs on to `to`, or, after
// more than VISIT_GAP away, a new visit starts. A visit's end moves on at most every VISIT_STEP,
// so page loads don't each write a row.
export function seen(sql, userId, from, to = from) {
  const last = rows(sql, 'SELECT id, start, last FROM visits WHERE user_id = ? ORDER BY last DESC LIMIT 1', userId)[0];
  if (last && from <= last.last + VISIT_GAP) {
    if (to >= last.last + VISIT_STEP || from < last.start) {
      sql.exec('UPDATE visits SET start = MIN(start, ?), last = MAX(last, ?) WHERE id = ?', from, to, last.id);
    }
    return;
  }
  sql.exec('INSERT INTO visits (user_id, start, last) VALUES (?, ?, ?)', userId, from, to);
}

// ----- rooms -----

// A room was made (or, for one made before rooms were listed, first seen). An open room with the
// same code is no longer there, since codes are only reused once a room is gone.
export function roomOpened(sql, code, game, hostId, now = Date.now()) {
  roomClosed(sql, code, 'gone', now);
  sql.exec('INSERT INTO rooms (code, game, host_id, created) VALUES (?, ?, ?, ?)', code, game, hostId ?? null, now);
  logEvent(sql, { kind: 'room-open', user: hostId ?? null, room: code, detail: { game } }, now);
}

// byId: the admin who closed it, if one did.
export function roomClosed(sql, code, reason, now = Date.now(), byId = null) {
  const closed = rows(sql, 'UPDATE rooms SET closed = ?, reason = ? WHERE code = ? AND closed IS NULL RETURNING id', now, reason, code);
  if (closed.length) logEvent(sql, { kind: 'room-close', user: byId, room: code, detail: { reason } }, now);
}

// ----- events -----

const ROOM_EVENTS = new Set(['join', 'ask', 'admit', 'deny', 'removed', 'leave', 'sit-out', 'deal-in', 'host', 'game-start', 'game-end', 'new-game']);
const id = (v) => (Number.isInteger(v) && v > 0 ? v : null);

// Notes something that happened: { kind, user, other, room, detail }.
export function logEvent(sql, { kind, user = null, other = null, room = null, detail = null }, now = Date.now()) {
  const text = detail && Object.keys(detail).length ? JSON.stringify(detail) : null;
  const { id: added } = rows(
    sql,
    'INSERT INTO events (at, kind, user_id, other_id, room, detail) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    now,
    kind,
    id(user),
    id(other),
    room,
    text,
  )[0];
  // Now and then, old events go.
  if (added % 500 === 0) {
    sql.exec('DELETE FROM events WHERE at < ? OR id <= ?', now - EVENT_DAYS * DAY, added - MAX_EVENTS);
  }
}

// What happened in a room (see logEvent in room.js), as the room sends it: checked, then saved.
export function logRoomEvents(sql, code, events, now = Date.now()) {
  if (typeof code !== 'string' || !/^[A-Z]{5}$/.test(code) || !Array.isArray(events)) return;
  for (const e of events.slice(-200)) {
    if (!ROOM_EVENTS.has(e?.kind)) continue;
    const at = Number.isInteger(e.at) && e.at <= now && e.at > now - DAY ? e.at : now;
    const detail = { ...(e.detail && typeof e.detail === 'object' ? e.detail : {}) };
    if (id(e.user) == null && typeof e.name === 'string') detail.name = e.name.slice(0, 40);
    logEvent(sql, { kind: e.kind, user: e.user, other: e.by !== e.user ? e.by : null, room: code, detail }, at);
  }
}

// ----- the soundboard -----

const SOUND_COLUMNS = 'id, name, emoji, ver, size';

// Everyone's list of sounds: [{ id, name, emoji, ver, size }], oldest first.
export function soundList(sql) {
  return rows(sql, `SELECT ${SOUND_COLUMNS} FROM sounds ORDER BY id`).map((s) => ({ ...s, emoji: s.emoji ?? null }));
}

// sound: { name, emoji, type, data, size } (checked by parseSound and cleanSoundName in sound.js).
// Returns { sound } or { error }.
export function addSound(sql, sound, byId, max, now = Date.now()) {
  if (count(sql, 'SELECT COUNT(*) AS n FROM sounds') >= max) return { error: `The soundboard is full (${max} sounds). Remove one first.` };
  const added = rows(
    sql,
    `INSERT INTO sounds (name, emoji, ver, type, size, data, added, added_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${SOUND_COLUMNS}`,
    sound.name,
    sound.emoji ?? null,
    now,
    sound.type,
    sound.size,
    sound.data,
    now,
    byId ?? null,
  )[0];
  logEvent(sql, { kind: 'sound-add', user: byId, detail: { name: sound.name } }, now);
  return { sound: { ...added, emoji: added.emoji ?? null } };
}

export function removeSound(sql, soundId, byId, now = Date.now()) {
  const gone = rows(sql, 'DELETE FROM sounds WHERE id = ? RETURNING name', soundId)[0];
  if (gone) logEvent(sql, { kind: 'sound-remove', user: byId, detail: { name: gone.name } }, now);
  return !!gone;
}

// A sound's file, by id and version: { type, data } or null.
export function sound(sql, soundId, ver) {
  const row = rows(sql, 'SELECT type, data FROM sounds WHERE id = ? AND ver = ?', soundId, ver)[0];
  return row ? { type: row.type, data: row.data } : null;
}

// ----- the admin page -----

const ADMIN_PEOPLE = 1000;
const ADMIN_ROOMS = 50;
const ADMIN_VISITS = 40;
const ADMIN_FRIENDS = 2000;

// Everything on the admin page, except what the open rooms look like right now (the Worker asks
// each room for that). Times are ms since 1970; the page shows them in the admin's time zone.
export function adminOverview(sql, now = Date.now()) {
  const n = (query, ...params) => count(sql, query, ...params);
  const day = now - DAY;
  const week = now - 7 * DAY;
  const totals = {
    profiles: n('SELECT COUNT(*) AS n FROM users WHERE username IS NOT NULL'),
    profilesWeek: n('SELECT COUNT(*) AS n FROM users WHERE username IS NOT NULL AND created >= ?', week),
    noUsername: n('SELECT COUNT(*) AS n FROM users WHERE username IS NULL'),
    seenDay: n('SELECT COUNT(DISTINCT user_id) AS n FROM visits WHERE last >= ?', day),
    seenWeek: n('SELECT COUNT(DISTINCT user_id) AS n FROM visits WHERE last >= ?', week),
    rooms: n('SELECT COUNT(*) AS n FROM rooms'),
    roomsWeek: n('SELECT COUNT(*) AS n FROM rooms WHERE created >= ?', week),
    games: n('SELECT COUNT(*) AS n FROM games'),
    gamesFinished: n('SELECT COUNT(*) AS n FROM games WHERE finished = 1'),
    gamesWeek: n('SELECT COUNT(*) AS n FROM games WHERE ended >= ?', week),
    friendships: n('SELECT COUNT(*) AS n FROM friends WHERE user_id < friend_id'),
    requests: n('SELECT COUNT(*) AS n FROM friend_requests'),
    pictures: n('SELECT COUNT(*) AS n FROM pictures'),
  };
  // Each game: rooms made for it, games played (and finished), and hours played.
  const byGame = {};
  for (const r of rows(sql, 'SELECT game, COUNT(*) AS n FROM rooms GROUP BY game')) {
    byGame[r.game] = { game: r.game, rooms: r.n, games: 0, finished: 0, ms: 0 };
  }
  for (const g of rows(sql, 'SELECT game, COUNT(*) AS n, SUM(finished) AS finished, SUM(ms) AS ms FROM games GROUP BY game')) {
    byGame[g.game] = { game: g.game, rooms: byGame[g.game]?.rooms ?? 0, games: g.n, finished: g.finished, ms: g.ms ?? 0 };
  }
  const openRooms = rows(
    sql,
    `SELECT r.code, r.game, r.created, u.username AS host
       FROM rooms r LEFT JOIN users u ON u.id = r.host_id
      WHERE r.closed IS NULL ORDER BY r.created DESC LIMIT ?`,
    ADMIN_ROOMS * 2,
  );
  const closedRooms = rows(
    sql,
    `SELECT r.code, r.game, r.created, r.closed, r.reason, u.username AS host,
            (SELECT COUNT(*) FROM games g WHERE g.room = r.code AND g.ended BETWEEN r.created AND r.closed) AS games
       FROM rooms r LEFT JOIN users u ON u.id = r.host_id
      WHERE r.closed IS NOT NULL ORDER BY r.closed DESC LIMIT ?`,
    ADMIN_ROOMS,
  );
  // Everyone, most recently seen first. ms: time spent in the games they played.
  const people = rows(
    sql,
    `SELECT u.id, u.username, u.email, u.created, pic.ver AS pic,
            (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.ended IS NULL AND s.expires > ?) AS signedIn,
            (SELECT MAX(v.last) FROM visits v WHERE v.user_id = u.id) AS seen,
            (SELECT COUNT(*) FROM visits v WHERE v.user_id = u.id) AS visits,
            (SELECT COUNT(*) FROM plays p WHERE p.user_id = u.id) AS games,
            (SELECT COALESCE(SUM(won), 0) FROM stats s WHERE s.user_id = u.id) AS won,
            (SELECT COALESCE(SUM(g.ms), 0) FROM plays p JOIN games g ON g.id = p.game_id WHERE p.user_id = u.id) AS ms,
            (SELECT COUNT(*) FROM friends f WHERE f.user_id = u.id) AS friends
       FROM users u ${WITH_PICTURE}
      ORDER BY seen IS NULL, seen DESC, u.created DESC LIMIT ?`,
    now,
    ADMIN_PEOPLE,
  ).map((p) => ({ ...p, email: p.email ?? null, pic: p.pic ?? null, seen: p.seen ?? null }));
  const visits = rows(
    sql,
    `SELECT u.id, u.username, pic.ver AS pic, v.start, v.last
       FROM visits v JOIN users u ON u.id = v.user_id ${WITH_PICTURE}
      ORDER BY v.last DESC LIMIT ?`,
    ADMIN_VISITS,
  ).map((v) => ({ ...v, pic: v.pic ?? null }));
  // Each friendship once: a and b.
  const friends = rows(
    sql,
    `SELECT a.username AS a, b.username AS b, f.since
       FROM friends f JOIN users a ON a.id = f.user_id JOIN users b ON b.id = f.friend_id
      WHERE f.user_id < f.friend_id ORDER BY f.since DESC LIMIT ?`,
    ADMIN_FRIENDS,
  );
  const requests = rows(
    sql,
    `SELECT a.username AS "from", b.username AS "to", r.sent
       FROM friend_requests r JOIN users a ON a.id = r.from_id JOIN users b ON b.id = r.to_id
      ORDER BY r.sent DESC LIMIT ?`,
    ADMIN_FRIENDS,
  );
  totals.signedIn = n('SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE ended IS NULL AND expires > ?', now);
  totals.sounds = n('SELECT COUNT(*) AS n FROM sounds');
  return {
    now,
    totals,
    byGame: Object.values(byGame).sort((a, b) => b.games - a.games || b.rooms - a.rooms),
    openRooms,
    closedRooms,
    people,
    visits,
    friends,
    requests,
  };
}

// One person, for the admin page: their profile, their visits, and when they signed in on each
// device that is still signed in.
export function adminPerson(sql, userId, now = Date.now()) {
  if (!Number.isInteger(userId)) return null;
  const user = rows(sql, 'SELECT id, username, created FROM users WHERE id = ?', userId)[0];
  if (!user) return null;
  const visits = rows(sql, 'SELECT start, last FROM visits WHERE user_id = ? ORDER BY last DESC LIMIT 100', userId);
  const signIns = rows(
    sql,
    'SELECT expires FROM sessions WHERE user_id = ? AND expires > ? AND ended IS NULL ORDER BY expires DESC',
    userId,
    now,
  ).map((r) => r.expires - SESSION_DAYS * DAY);
  return { id: user.id, username: user.username, created: user.created, visits, signIns, profile: profile(sql, userId) };
}

// The admin renames someone. Their saved games show the new name too; a room they are sitting in
// keeps the old one until they join a room again. Returns { username } or { error }.
export function adminRename(sql, userId, wanted, adminId, now = Date.now()) {
  const name = String(wanted ?? '').trim();
  if (!USERNAME.test(name)) return { error: `Usernames are ${USERNAME_RULE}.` };
  const user = rows(sql, 'SELECT id, username FROM users WHERE id = ?', userId)[0];
  if (!user) return { error: 'No such person.' };
  if (user.username === name) return { username: name };
  const taken = rows(sql, 'SELECT id FROM users WHERE username = ?', name)[0];
  if (RESERVED.has(name.toLowerCase()) || (taken && taken.id !== userId)) return { error: 'That username is taken.' };
  sql.exec('UPDATE users SET username = ? WHERE id = ?', name, userId);
  for (const g of rows(sql, 'SELECT g.id, g.players FROM plays p JOIN games g ON g.id = p.game_id WHERE p.user_id = ?', userId)) {
    const players = JSON.parse(g.players).map((p) => (p.user === userId ? { ...p, name } : p));
    sql.exec('UPDATE games SET players = ? WHERE id = ?', JSON.stringify(players), g.id);
  }
  logEvent(sql, { kind: 'rename', user: userId, other: adminId, detail: { from: user.username, to: name } }, now);
  return { username: name };
}

const ACTIVITY_PAGE = 200;

// Events with the names of the people in them, newest first.
function eventRows(sql, where, params, limit) {
  return rows(
    sql,
    `SELECT e.id, e.at, e.kind, e.room, e.detail, a.username AS user, b.username AS other, e.user_id AS userId
       FROM events e LEFT JOIN users a ON a.id = e.user_id LEFT JOIN users b ON b.id = e.other_id
      WHERE ${where} ORDER BY e.id DESC LIMIT ?`,
    ...params,
    limit,
  ).map((e) => ({ ...e, detail: e.detail ? JSON.parse(e.detail) : null }));
}

// The Activity tab: sign-ins (sessions) and everything that happened (events), newest first.
// before: the id of the last event already shown, for the next page. userId: only this person's.
export function adminActivity(sql, { before = null, userId = null } = {}, now = Date.now()) {
  const where = ['e.id < ?'];
  const params = [Number.isInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER];
  if (Number.isInteger(userId)) {
    where.push('(e.user_id = ? OR e.other_id = ?)');
    params.push(userId, userId);
  }
  const events = eventRows(sql, where.join(' AND '), params, ACTIVITY_PAGE + 1);
  // Sessions only with the first page.
  const sessions =
    before == null
      ? rows(
          sql,
          `SELECT u.username, s.user_id AS userId, COALESCE(s.created, s.expires - ?) AS created, s.seen, s.device, s.ended,
                  s.expires
             FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.expires > ? ${Number.isInteger(userId) ? 'AND s.user_id = ?' : ''}
            ORDER BY COALESCE(s.seen, s.created, s.expires - ?) DESC LIMIT ?`,
          SESSION_DAYS * DAY,
          now,
          ...(Number.isInteger(userId) ? [userId] : []),
          SESSION_DAYS * DAY,
          ACTIVITY_PAGE,
        ).map((s) => ({ ...s, active: s.ended == null }))
      : null;
  return { events: events.slice(0, ACTIVITY_PAGE), more: events.length > ACTIVITY_PAGE, sessions };
}

const ROOMS_PAGE = 100;

// The Rooms tab: every room made, newest first, with how many games, people and events each had.
export function adminRooms(sql, before = null) {
  const found = rows(
    sql,
    `SELECT r.id, r.code, r.game, r.created, r.closed, r.reason, u.username AS host,
            (SELECT COUNT(*) FROM games g WHERE g.room = r.code AND g.ended >= r.created AND g.ended <= COALESCE(r.closed, 9e15)) AS games,
            (SELECT COUNT(DISTINCT e.user_id) FROM events e WHERE e.room = r.code AND e.kind = 'join'
                AND e.at >= r.created AND e.at <= COALESCE(r.closed, 9e15)) AS people
       FROM rooms r LEFT JOIN users u ON u.id = r.host_id
      WHERE r.id < ? ORDER BY r.id DESC LIMIT ?`,
    Number.isInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER,
    ROOMS_PAGE + 1,
  );
  return { rooms: found.slice(0, ROOMS_PAGE), more: found.length > ROOMS_PAGE };
}

// One room's history: what happened in it, oldest first, and the games played in it.
export function adminRoom(sql, roomId) {
  if (!Number.isInteger(roomId)) return null;
  const room = rows(
    sql,
    `SELECT r.id, r.code, r.game, r.created, r.closed, r.reason, u.username AS host
       FROM rooms r LEFT JOIN users u ON u.id = r.host_id WHERE r.id = ?`,
    roomId,
  )[0];
  if (!room) return null;
  const until = room.closed ?? Number.MAX_SAFE_INTEGER;
  const events = eventRows(sql, 'e.room = ? AND e.at >= ? AND e.at <= ?', [room.code, room.created, until], 2000).reverse();
  const games = rows(
    sql,
    'SELECT id, game, ended, rounds, finished, ms, players FROM games WHERE room = ? AND ended >= ? AND ended <= ? ORDER BY id',
    room.code,
    room.created,
    until,
  ).map((g) => ({
    ...g,
    finished: !!g.finished,
    players: JSON.parse(g.players).map((p) => ({ name: p.name, score: p.score, place: p.place })),
  }));
  return { room, events, games };
}
