// Cloudflare Worker: serves the site (from /public) and runs one Durable Object per room, plus
// one (Accounts) for everyone's sign-ins and saved games.
//
//   POST /api/rooms                         create a room (signed in), returns { code }
//   GET  /ws/<CODE>                         WebSocket for playing in a room
//
//   GET  /api/me                            who is signed in: { user, google } (google: client id)
//   POST /api/signin      { credential }    sign in with a Google ID token; sets the session cookie
//   POST /api/signout                       ends the session
//   POST /api/username    { username }      sets your username (once)
//   POST /api/picture     { data }          sets your profile picture (a data URL), or removes it (null)
//   GET  /api/picture/<username>/<ver>      someone's profile picture (cached for good: ver changes)
//   GET  /api/profile?user=&before=         your (or a friend's) totals and saved games, newest first
//   GET  /api/friends                       your friends and friend requests
//   POST /api/friends     { action, username }  add, accept, decline, cancel or remove
//   GET  /api/sounds                        the soundboard's sounds: [{ id, name, emoji, ver, size }]
//   GET  /api/sound/<id>/<ver>              a sound's MP3 (cached for good: ver changes)
//
//   GET  /api/admin                         the admin page: totals, rooms, people, visits, friends
//   GET  /api/admin/person?id=              one person's visits, sign-ins, stats and games
//   POST /api/admin/close { code }          closes a room
//   POST /api/admin/rename { id, username } renames someone
//   GET  /api/admin/activity?before=&user=  sign-ins and events, newest first
//   GET  /api/admin/rooms?before=           every room made, newest first
//   GET  /api/admin/room?id=                one room's history: events and games
//   POST /api/admin/sounds { action: add, name, emoji, data } or { action: remove, id }
// The admin routes are only for the site's admins (see isAdmin); to everyone else they don't exist.
//
// Everyone signs in with Google to play: making a room and sitting down at one both need it.
//
// Voice chat goes directly between players' browsers; the room only passes along the messages they
// need to connect (see voice.js).
//
// Durable Objects with SQLite storage are included in Cloudflare's free Workers plan.
// The WebSocket Hibernation API lets a room sleep between moves: a sleeping room uses none of the
// free allowance, even with pages still open (their keep-alive pings are answered without waking
// it). A room with nothing happening for 30 minutes is closed and deleted (see idleCheck in room.js).

import { DurableObject } from 'cloudflare:workers';
import { GameError } from '../public/shared/game-error.js';
import {
  createRoom,
  join,
  handle,
  view,
  waitingView,
  validToken,
  adminView,
  setPic,
  isWaiting,
  stopWaiting,
  idleMinutes,
  idleCheck,
  shouldSave,
  gameRecord,
  takeEvents,
  autoDeal,
} from './room.js';
import { parsePhoto, base64ToBytes } from './photo.js';
import { parseSound, cleanSoundName, cleanEmoji, MAX_SOUNDS, MAX_SOUND_BYTES } from './sound.js';
import { DEFAULT_ICE, validSid, cleanSignal, turnServers } from './voice.js';
import * as accounts from './accounts.js';
import { googleKeys, verifyIdToken } from './google.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, they look like 1 and 0
const CODE_LENGTH = 5;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

// ----- sessions -----

const COOKIE = 'cardroom_session';
const USER_HEADER = 'x-cardroom-user'; // set only by this Worker, for the room: who is signed in

const accountsOf = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts'));

function sessionToken(request) {
  const m = (request.headers.get('cookie') ?? '').match(/(?:^|;\s*)cardroom_session=([A-Za-z0-9_-]{43})(?:;|$)/);
  return m?.[1] ?? null;
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function newSessionToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sessionCookie(url, token, maxAge) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

// The user the Worker passed to a room, or null.
function signedInUser(header) {
  try {
    const u = JSON.parse(header ?? 'null');
    if (!Number.isInteger(u?.id) || typeof u.username !== 'string') return null;
    return { id: u.id, username: u.username, pic: Number.isInteger(u.pic) ? u.pic : null };
  } catch {
    return null;
  }
}

// The signed-in user ({ id, username, pic, admin? }), or null.
async function currentUser(request, env) {
  const token = sessionToken(request);
  if (!token) return null;
  return accountsOf(env).sessionUser(await sha256(token), await adminKeys(env));
}

// ----- admins -----

// The site's admins are the Google accounts whose email addresses are in ADMIN_EMAILS (a secret:
// see the README), comma separated. A fingerprint of an admin's address is kept from when they sign
// in, so they stay an admin while it's on the list. (Everyone's address is kept too, for the admin
// page's Users tab: see signIn in accounts.js.)
const adminKey = (email) => sha256(`cardroom-admin:${email.trim().toLowerCase()}`);
let adminCache = { list: null, keys: [] };
async function adminKeys(env) {
  const list = String(env.ADMIN_EMAILS ?? '');
  if (adminCache.list !== list) {
    const emails = list.split(',').map((e) => e.trim()).filter(Boolean);
    adminCache = { list, keys: await Promise.all(emails.map(adminKey)) };
  }
  return adminCache.keys;
}

// The fingerprint to keep for someone signing in: theirs if their (Google-checked) email address
// is on the list, otherwise null.
async function adminKeyFor(env, email) {
  if (typeof email !== 'string' || !email) return null;
  const key = await adminKey(email);
  return (await adminKeys(env)).includes(key) ? key : null;
}

// Sign-in for testing on your own computer, without Google: only when DEV_LOGIN=1 is set (in
// .dev.vars, which is never deployed) and the page is on localhost.
const devLogin = (env, url) => env.DEV_LOGIN === '1' && ['localhost', '127.0.0.1'].includes(url.hostname);

const ACCOUNT_PATHS = [
  '/api/me',
  '/api/signin',
  '/api/signout',
  '/api/username',
  '/api/picture',
  '/api/profile',
  '/api/friends',
  '/api/sounds',
  '/api/admin',
  '/api/admin/person',
  '/api/admin/close',
  '/api/admin/rename',
  '/api/admin/activity',
  '/api/admin/rooms',
  '/api/admin/room',
  '/api/admin/sounds',
];
const PICTURE_PATH = /^\/api\/picture\/([A-Za-z0-9_]{3,20})\/(\d{1,16})$/;
const SOUND_PATH = /^\/api\/sound\/(\d{1,9})\/(\d{1,16})$/;
const MAX_BODY = 200_000; // bytes; a profile picture is the biggest thing sent, apart from sounds
const MAX_SOUND_BODY = Math.ceil(MAX_SOUND_BYTES / 3) * 4 + 2_000; // a sound, in base64, from the admin page

// A profile picture or a sound, from the Accounts database.
function pictureResponse(found) {
  if (!found) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new Response(base64ToBytes(found.data), {
    headers: {
      'content-type': found.type,
      // The address changes whenever the picture does, so browsers can keep it.
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}

// The site's admins: by email address (ADMIN_EMAILS, above), or by username (ADMINS in
// wrangler.toml or .dev.vars; comma separated, upper/lower case doesn't matter).
function isAdmin(env, user) {
  if (!user?.username) return false;
  if (user.admin === true) return true;
  const admins = String(env.ADMINS ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(user.username.toLowerCase());
}

const roomOf = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));

const whole = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// An error a check threw for the admin (see sound.js), as a reply.
function checked(fn) {
  try {
    return { value: fn() };
  } catch (err) {
    if (err?.name !== 'GameError') throw err;
    return { error: json({ error: err.message }, 400) };
  }
}

async function adminApi(env, url, path, post, body, admin) {
  const acc = accountsOf(env);
  const q = (name) => url.searchParams.get(name);

  if (path === '/api/admin' && !post) {
    const data = await acc.adminOverview();
    // What each open room looks like right now. Asking doesn't count as something happening, so it
    // doesn't keep a room open. A room that isn't there any more is marked closed.
    const live = await Promise.all(data.openRooms.map((r) => roomOf(env, r.code).adminView().catch(() => undefined)));
    const open = [];
    for (const [i, r] of data.openRooms.entries()) {
      if (live[i] === null) {
        await acc.roomClosed(r.code, 'gone');
        continue;
      }
      open.push({ ...r, live: live[i] ?? null });
    }
    data.openRooms = open;
    return json(data);
  }

  if (path === '/api/admin/person' && !post) {
    const found = await acc.adminPerson(Number(url.searchParams.get('id')));
    return found ? json(found) : json({ error: 'No such person.' }, 404);
  }

  if (path === '/api/admin/close' && post) {
    const code = String(body?.code ?? '').toUpperCase();
    if (!/^[A-Z]{5}$/.test(code)) return json({ error: 'That is not a room code.' }, 400);
    const closed = await roomOf(env, code).adminClose(admin.id);
    if (!closed) await acc.roomClosed(code, 'gone');
    return json({ closed });
  }

  if (path === '/api/admin/rename' && post) {
    const out = await acc.adminRename(whole(body?.id), body?.username, admin.id);
    return json(out, out.error ? 400 : 200);
  }

  if (path === '/api/admin/activity' && !post) {
    return json(await acc.adminActivity({ before: whole(q('before')), userId: whole(q('user')) }));
  }

  if (path === '/api/admin/rooms' && !post) return json(await acc.adminRooms(whole(q('before'))));

  if (path === '/api/admin/room' && !post) {
    const found = await acc.adminRoom(whole(q('id')));
    return found ? json(found) : json({ error: 'No such room.' }, 404);
  }

  if (path === '/api/admin/sounds' && post) {
    if (body?.action === 'remove') return json({ removed: await acc.removeSound(whole(body.id), admin.id) });
    if (body?.action !== 'add') return json({ error: 'Unknown request.' }, 400);
    const { value, error } = checked(() => ({
      ...parseSound(body.data),
      name: cleanSoundName(body.name),
      emoji: cleanEmoji(body.emoji),
    }));
    if (error) return error;
    const out = await acc.addSound(value, admin.id);
    return json(out, out.error ? 400 : 200);
  }

  return json({ error: 'Not found' }, 404);
}

async function accountApi(request, env, url) {
  const path = url.pathname;
  const post = request.method === 'POST';
  // Changes must come from this site's own pages.
  let body = null;
  if (post) {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Bad request' }, 403);
    const limit = path === '/api/admin/sounds' ? MAX_SOUND_BODY : MAX_BODY;
    const tooLarge = () => json({ error: path === '/api/admin/sounds' ? 'That sound is too long.' : 'That is too large.' }, 413);
    if (Number(request.headers.get('content-length')) > limit) return tooLarge();
    const text = await request.text().catch(() => '');
    if (text.length > limit) return tooLarge();
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }
  }

  if (path === '/api/me' && !post) {
    const user = await currentUser(request, env);
    return json({ user, google: env.GOOGLE_CLIENT_ID || null, dev: devLogin(env, url), admin: isAdmin(env, user) });
  }

  if (path === '/api/signin' && post) {
    let google = null;
    let email = null; // kept for the admin page, and to see if they're an admin
    if (body?.dev && devLogin(env, url)) {
      google = typeof body.dev === 'string' && /^[a-z0-9]{1,20}$/i.test(body.dev) ? `dev:${body.dev.toLowerCase()}` : null;
      email = typeof body.email === 'string' ? body.email : null; // test sign-in: pretend Google checked it
    } else {
      const claims = await verifyIdToken(body?.credential, { clientId: env.GOOGLE_CLIENT_ID, keys: googleKeys }).catch((err) => {
        console.error('Google sign-in check failed', err);
        return null;
      });
      google = claims?.sub ?? null;
      if (claims?.email_verified === true) email = claims.email;
    }
    if (!google) return json({ error: 'Google sign-in did not work. Please try again.' }, 401);
    const token = newSessionToken();
    const device = accounts.deviceName(request.headers.get('user-agent'));
    const user = await accountsOf(env).signIn(google, await sha256(token), await adminKeyFor(env, email), { email, device });
    return json({ user }, 200, { 'set-cookie': sessionCookie(url, token, accounts.SESSION_DAYS * 24 * 3600) });
  }

  if (path === '/api/signout' && post) {
    const token = sessionToken(request);
    if (token) await accountsOf(env).signOut(await sha256(token));
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(url, '', 0) });
  }

  const user = await currentUser(request, env);
  if (!user) return json({ error: 'Please sign in.' }, 401);

  if (path === '/api/username' && post) {
    const out = await accountsOf(env).setUsername(user.id, body?.username);
    return json(out, out.error ? 400 : 200);
  }

  // Everything below goes by username, so it needs one.
  if (!user.username) return json({ error: 'Pick a username first.' }, 403);

  const picture = path.match(PICTURE_PATH);
  if (picture && !post) return pictureResponse(await accountsOf(env).picture(picture[1], Number(picture[2])));

  const soundFile = path.match(SOUND_PATH);
  if (soundFile && !post) return pictureResponse(await accountsOf(env).sound(Number(soundFile[1]), Number(soundFile[2])));
  if (path === '/api/sounds' && !post) return json({ sounds: await accountsOf(env).soundList(), max: MAX_SOUNDS, maxBytes: MAX_SOUND_BYTES });

  if (path === '/api/picture' && post) {
    let parsed = null;
    if (body?.data != null) {
      try {
        parsed = parsePhoto(body.data);
      } catch (err) {
        if (err?.name !== 'GameError') throw err;
        return json({ error: err.message }, 400);
      }
    }
    return json({ pic: await accountsOf(env).setPicture(user.id, parsed) });
  }

  if (path === '/api/profile' && !post) {
    const before = Number(url.searchParams.get('before'));
    const page = Number.isInteger(before) && before > 0 ? before : null;
    const of = url.searchParams.get('user');
    if (!of || of.toLowerCase() === user.username.toLowerCase()) return json(await accountsOf(env).profile(user.id, page));
    const out = await accountsOf(env).friendProfile(user.id, of, page);
    return out.error ? json({ error: out.error }, out.status ?? 400) : json(out);
  }

  if (path.startsWith('/api/admin')) {
    if (!isAdmin(env, user)) return json({ error: 'Not found' }, 404);
    return adminApi(env, url, path, post, body, user);
  }

  if (path === '/api/friends') {
    if (!post) return json(await accountsOf(env).friendList(user.id));
    const out = await accountsOf(env).changeFriend(user.id, String(body?.action ?? ''), body?.username);
    return json(out, out.error ? 400 : 200);
  }

  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (ACCOUNT_PATHS.includes(url.pathname) || PICTURE_PATH.test(url.pathname) || SOUND_PATH.test(url.pathname)) {
      return accountApi(request, env, url);
    }

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Bad request' }, 400);
      }
      if (!validToken(body?.token)) return json({ error: 'Bad request' }, 400);
      const user = await currentUser(request, env);
      if (!user?.username) return json({ error: 'Please sign in to make a room.' }, 401);
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeCode();
        const res = await roomOf(env, code).fetch('https://room/create', {
          method: 'POST',
          body: JSON.stringify({ code, game: body.game, token: body.token, host: user.id }),
        });
        if (res.status !== 409) return res;
      }
      return json({ error: 'Could not create a room. Please try again.' }, 503);
    }

    const match = url.pathname.match(/^\/ws\/([A-Za-z]{5})$/);
    if (match) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
      const code = match[1].toUpperCase();
      // Tell the room who is signed in (players with a username play under it). The header is
      // always replaced, so a page can't claim to be someone.
      const headers = new Headers(request.headers);
      headers.delete(USER_HEADER);
      const user = await currentUser(request, env).catch(() => null);
      if (user?.username) headers.set(USER_HEADER, JSON.stringify(user));
      return roomOf(env, code).fetch(new Request(request, { headers }));
    }

    return new Response('Not found', { status: 404 });
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.room = null;
    this.ice = null; // { servers, until }: TURN credentials, reused for a while
    this.soundAt = new Map(); // pid -> when they last played a sound (forgotten when the room sleeps)
    // Only a room that was created has tables, so a link to a made-up code stores nothing.
    const created = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").toArray().length > 0;
    if (created) {
      this.ensureTable(); // adds tables that newer versions need
      const row = this.sql.exec('SELECT v FROM kv WHERE k = ?', 'room').toArray()[0];
      this.room = row ? JSON.parse(row.v) : null;
    }
    // A room made before rooms closed themselves has no idle clock: start it now.
    if (this.room && this.room.active == null) {
      this.save();
      ctx.blockConcurrencyWhile(() => ctx.storage.setAlarm(Date.now() + this.idleMs()));
    }
    // Answer keep-alive pings without waking the room up.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  ensureTable() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  }

  save() {
    this.room.active = Date.now();
    this.sql.exec('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', 'room', JSON.stringify(this.room));
  }

  // Saves what happened in the room (see logEvent in room.js) for the admin page.
  async flushEvents() {
    if (!this.room?.events?.length) return;
    const events = takeEvents(this.room);
    try {
      await accountsOf(this.env).logRoomEvents(this.room.code, events);
    } catch (err) {
      console.error('Could not save the room events', err);
      if (this.room) this.room.events = [...events, ...(this.room.events ?? [])];
    }
  }

  // Adds the room to the list of rooms on the admin page: when it's made, or, for a room made
  // before rooms were listed, the next time something happens in it.
  async listRoom(hostId = null) {
    try {
      await accountsOf(this.env).roomOpened(this.room.code, this.room.game, hostId);
      this.room.listed = true;
    } catch (err) {
      console.error('Could not list the room', err);
    }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/create') {
      if (this.room) return json({ error: 'taken' }, 409);
      const { code, game, token, host } = await request.json();
      this.ensureTable();
      this.room = createRoom({ code, game, hostToken: token });
      await this.listRoom(host);
      this.save();
      await this.ctx.storage.setAlarm(Date.now() + this.idleMs());
      return json({ code });
    }

    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Not found', { status: 404 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    // Who is signed in on this connection (see the Worker above), until they join.
    server.serializeAttachment({ user: signedInUser(request.headers.get(USER_HEADER)) });
    if (!this.room) {
      server.send(JSON.stringify({ t: 'gone', msg: 'This room does not exist or has closed.' }));
      server.close(4004, 'No such room');
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    if (!this.room || typeof data !== 'string') return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }

    try {
      if (msg.t === 'join') {
        // Everyone plays signed in, under their username.
        const user = ws.deserializeAttachment()?.user;
        if (!user) {
          this.send(ws, { t: 'signin', msg: 'Please sign in to play.' });
          return;
        }
        const pid = join(this.room, msg.token, msg.name, user);
        if (pid) {
          ws.serializeAttachment({ pid });
          // Coming back after a dropped connection while in voice chat: still in it, same session.
          if (msg.voice && typeof msg.voice === 'object') this.setVoice(ws, pid, { on: true, sid: msg.voice.sid, muted: msg.voice.muted });
        } else {
          // The game has started: they wait for the host to let them in (see settleWaiting).
          ws.serializeAttachment({ user, waiting: true });
        }
      } else {
        const pid = ws.deserializeAttachment()?.pid;
        if (!pid || !this.room.players.some((p) => p.id === pid)) {
          this.send(ws, { t: 'gone', msg: 'You are no longer in this room.' });
          return;
        }
        // Their profile picture changed: ask the accounts database for it, rather than trusting the page.
        if (msg.t === 'pic') {
          const userId = this.room.players.find((p) => p.id === pid)?.user;
          if (userId == null) return;
          setPic(this.room, pid, await accountsOf(this.env).pictureVersion(userId));
          this.save();
          this.broadcast();
          return;
        }
        // Voice chat. None of it is saved: it lasts as long as the connection.
        if (msg.t === 'voice') {
          this.setVoice(ws, pid, msg);
          this.broadcast();
          return;
        }
        if (msg.t === 'rtc') {
          this.relay(ws, pid, msg);
          return;
        }
        if (msg.t === 'ice') {
          this.send(ws, { t: 'ice', servers: await this.iceServers() });
          return;
        }
        if (msg.t === 'sound') {
          this.playSound(ws, pid, msg.id);
          return;
        }
        const removed = handle(this.room, pid, msg, this.online());
        for (const other of this.ctx.getWebSockets()) {
          if (removed.includes(other.deserializeAttachment()?.pid)) {
            other.serializeAttachment({});
            this.send(other, { t: 'gone', msg: msg.t === 'leave' ? 'You left the room.' : 'The host removed you from the room.' });
            try {
              other.close(4000, 'Removed');
            } catch {}
          }
        }
      }
    } catch (err) {
      if (err?.name !== 'GameError') throw err;
      this.send(ws, { t: 'error', msg: err.message });
      return;
    }

    await this.saveUnsaved();
    if (this.room.phase === 'over') await this.saveGame();
    if (!this.room.listed) await this.listRoom(this.room.players.find((p) => p.id === this.room.hostId)?.user);
    await this.flushEvents();
    this.save();
    await this.alarmForDeal();
    this.settleWaiting();
    this.broadcast();
  }

  // A round just ended: wake up when the next one should be dealt by itself (see autoDeal).
  async alarmForDeal() {
    const at = this.room?.autoDeal;
    if (!at) return;
    const set = await this.ctx.storage.getAlarm();
    if (set == null || set > at) await this.ctx.storage.setAlarm(at);
  }

  // Games stopped part way (the host let someone in, so everyone started again from 0).
  async saveUnsaved() {
    const records = this.room.unsaved ?? [];
    delete this.room.unsaved;
    for (const record of records) {
      await accountsOf(this.env)
        .recordGame(record)
        .catch((err) => console.error('Could not save the game', err));
    }
  }

  // People waiting to be let in: tell each one where things stand. Let in: they get the room with
  // everyone else. Still waiting: who they are waiting for. Neither: the host said no.
  settleWaiting() {
    const online = this.online();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a?.waiting || !a.user) continue;
      const player = this.room.players.find((p) => p.user === a.user.id);
      if (player) {
        ws.serializeAttachment({ pid: player.id });
      } else if (isWaiting(this.room, a.user.id)) {
        this.send(ws, { t: 'waiting', room: waitingView(this.room, online) });
      } else {
        ws.serializeAttachment({ user: a.user });
        this.send(ws, { t: 'gone', msg: "The host didn't let you in this time." });
        try {
          ws.close(4003, 'Not let in');
        } catch {}
      }
    }
  }

  // Saves the game to the profiles of the signed-in players in it: when it's over, or when the
  // room closes with rounds played. Once per game.
  async saveGame() {
    if (!shouldSave(this.room)) return;
    const record = gameRecord(this.room, this.room.phase === 'over');
    this.room.saved = true;
    try {
      await accountsOf(this.env).recordGame(record);
    } catch (err) {
      console.error('Could not save the game', err);
      if (this.room) this.room.saved = false;
    }
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'Closing');
    } catch {}
    this.gone(ws);
  }

  async webSocketError(ws) {
    this.gone(ws);
  }

  // A connection closed. Someone waiting to be let in who has closed the page stops waiting.
  gone(ws) {
    if (!this.room) return;
    const a = ws.deserializeAttachment();
    if (a?.waiting && a.user && isWaiting(this.room, a.user.id)) {
      const stillHere = this.ctx
        .getWebSockets()
        .some((o) => o !== ws && o.readyState === WebSocket.OPEN && o.deserializeAttachment()?.waiting && o.deserializeAttachment().user?.id === a.user.id);
      if (!stillHere) {
        stopWaiting(this.room, a.user.id);
        this.save();
      }
    }
    this.broadcast(ws);
  }

  // ----- closing idle rooms -----

  idleMs() {
    return idleMinutes(this.env.ROOM_IDLE_MINUTES) * 60 * 1000;
  }

  // The room's alarm goes off when it might have been idle long enough. It closes the room, or
  // sets itself for the next time that could be true. (At most once every 30 minutes per room.)
  async alarm() {
    if (!this.room) {
      await this.ctx.storage.deleteAll();
      return;
    }
    // Time to deal the next round by itself.
    if (this.room.autoDeal && Date.now() >= this.room.autoDeal - 25) {
      autoDeal(this.room, Math.max(Date.now(), this.room.autoDeal));
      await this.flushEvents();
      this.save();
      this.broadcast();
    }
    const talking = Object.keys(this.voiceMembers()).length >= 2;
    const check = idleCheck(this.room, Date.now(), this.idleMs(), talking);
    if (check.close) {
      await this.saveGame(); // a game nobody ended still goes on players' profiles
      return this.closeRoom('idle');
    }
    if (check.touch) this.save();
    await this.ctx.storage.setAlarm(Math.min(check.next, this.room.autoDeal ?? Infinity));
  }

  // Tells anyone still connected, disconnects them, and deletes the room. reason: idle (nothing
  // happened for a while) or admin (closed from the admin page).
  async closeRoom(reason, byId = null) {
    await this.flushEvents();
    const minutes = idleMinutes(this.env.ROOM_IDLE_MINUTES);
    const msg =
      reason === 'admin'
        ? 'This room was closed by the site admin.'
        : `This room closed after ${minutes} minute${minutes === 1 ? '' : 's'} with nothing happening.`;
    const code = this.room?.code;
    for (const ws of this.ctx.getWebSockets()) {
      ws.serializeAttachment({});
      this.send(ws, { t: 'gone', msg });
      try {
        ws.close(4001, 'Room closed');
      } catch {}
    }
    this.room = null;
    this.ice = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    if (code) await accountsOf(this.env).roomClosed(code, reason, byId).catch((err) => console.error('Could not mark the room closed', err));
  }

  // ----- the admin page (the Worker only calls these for an admin) -----

  // Who is in the room and how far the game is, or null if there's no room.
  adminView() {
    if (!this.room) return null;
    return { ...adminView(this.room, this.online()), voice: Object.keys(this.voiceMembers()).length };
  }

  // Closes the room. Rounds already played go on players' profiles, as a game that wasn't
  // finished (or finished, if the final scores were showing). Returns whether there was a room.
  async adminClose(byId) {
    if (!this.room) return false;
    await this.saveGame();
    await this.closeRoom('admin', Number.isInteger(byId) ? byId : null);
    return true;
  }

  // ----- the soundboard -----

  // Someone played a sound: everyone else in the room hears it on their own device (whether or not
  // they are in voice chat). Only the sound's id goes out; each page fetches the file itself.
  // At most one sound per player every SOUND_GAP_MS.
  playSound(ws, pid, id) {
    if (!Number.isInteger(id) || id <= 0 || id > 1e9) return;
    const now = Date.now();
    if (now - (this.soundAt.get(pid) ?? 0) < SOUND_GAP_MS) {
      this.send(ws, { t: 'error', msg: 'One sound at a time: try again in a moment.' });
      return;
    }
    this.soundAt.set(pid, now);
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws || other.readyState !== WebSocket.OPEN) continue;
      const to = other.deserializeAttachment()?.pid;
      if (to && this.room.players.some((p) => p.id === to)) this.send(other, { t: 'sound', id, by: pid });
    }
  }

  // ----- voice chat -----

  // Joining, muting or leaving voice. Each player is in voice from one tab at most.
  setVoice(ws, pid, msg) {
    if (!msg.on) {
      ws.serializeAttachment({ pid });
      return;
    }
    if (!validSid(msg.sid)) return;
    for (const other of this.ctx.getWebSockets()) {
      const a = other.deserializeAttachment();
      if (other !== ws && a?.pid === pid && a.voice) {
        other.serializeAttachment({ pid });
        this.send(other, { t: 'voice-off', msg: 'Voice chat moved to your other tab.' });
      }
    }
    ws.serializeAttachment({ pid, voice: { sid: msg.sid, muted: !!msg.muted } });
  }

  // Who is in voice: { pid: { sid, muted } }
  voiceMembers(except) {
    const out = {};
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== WebSocket.OPEN) continue;
      const a = ws.deserializeAttachment();
      if (a?.pid && a.voice) out[a.pid] = a.voice;
    }
    return out;
  }

  // Passes a connection message to one other player in voice, if it is for their current session.
  relay(ws, pid, msg) {
    const from = ws.deserializeAttachment()?.voice;
    const data = cleanSignal(msg.data);
    if (!from || !data || typeof msg.to !== 'string' || msg.to === pid) return;
    for (const other of this.ctx.getWebSockets()) {
      const a = other.deserializeAttachment();
      if (a?.pid === msg.to && a.voice?.sid === msg.sid && other.readyState === WebSocket.OPEN) {
        this.send(other, { t: 'rtc', from: pid, sid: from.sid, data });
      }
    }
  }

  async iceServers() {
    if (this.ice && this.ice.until > Date.now()) return this.ice.servers;
    const turn = await turnServers(this.env);
    if (!turn) return DEFAULT_ICE;
    this.ice = { servers: turn, until: Date.now() + 12 * 60 * 60 * 1000 }; // credentials last 24 hours
    return turn;
  }

  online(except) {
    const ids = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== WebSocket.OPEN) continue;
      const pid = ws.deserializeAttachment()?.pid;
      if (pid) ids.add(pid);
    }
    return ids;
  }

  broadcast(except) {
    const online = this.online(except);
    const voice = this.voiceMembers(except);
    const closesAfter = idleMinutes(this.env.ROOM_IDLE_MINUTES);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const pid = ws.deserializeAttachment()?.pid;
      if (pid && this.room.players.some((p) => p.id === pid)) {
        this.send(ws, { t: 'state', state: { ...view(this.room, pid, online), voice, closesAfter } });
      }
    }
  }

  send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {}
  }
}

const SOUND_GAP_MS = 1500;

// Everyone's accounts, sessions and saved games, in one place (see accounts.js). Rooms and the
// Worker call these methods directly.
export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    accounts.setup(this.sql);
  }

  signIn(google, hash, adminKey, info) {
    return accounts.signIn(this.sql, google, hash, Date.now(), adminKey ?? null, info ?? {});
  }

  sessionUser(hash, adminKeys) {
    return accounts.sessionUser(this.sql, hash, Date.now(), Array.isArray(adminKeys) ? adminKeys : []);
  }

  signOut(hash) {
    accounts.signOut(this.sql, hash);
  }

  setUsername(userId, username) {
    return accounts.setUsername(this.sql, userId, username);
  }

  recordGame(record) {
    return accounts.recordGame(this.sql, record);
  }

  profile(userId, before) {
    return accounts.profile(this.sql, userId, before);
  }

  friendProfile(viewerId, username, before) {
    return accounts.friendProfile(this.sql, viewerId, username, before);
  }

  setPicture(userId, picture) {
    return accounts.setPicture(this.sql, userId, picture);
  }

  pictureVersion(userId) {
    return accounts.pictureVersion(this.sql, userId);
  }

  picture(username, ver) {
    return accounts.picture(this.sql, username, ver);
  }

  friendList(userId) {
    return accounts.friendList(this.sql, userId);
  }

  changeFriend(userId, action, username) {
    return accounts.changeFriend(this.sql, userId, action, username);
  }

  roomOpened(code, game, hostId) {
    accounts.roomOpened(this.sql, code, game, hostId);
  }

  roomClosed(code, reason, byId) {
    accounts.roomClosed(this.sql, code, reason, Date.now(), byId ?? null);
  }

  logRoomEvents(code, events) {
    accounts.logRoomEvents(this.sql, code, events);
  }

  soundList() {
    return accounts.soundList(this.sql);
  }

  sound(id, ver) {
    return accounts.sound(this.sql, id, ver);
  }

  addSound(sound, byId) {
    return accounts.addSound(this.sql, sound, byId, MAX_SOUNDS);
  }

  removeSound(id, byId) {
    return accounts.removeSound(this.sql, id, byId);
  }

  adminRename(userId, username, adminId) {
    return accounts.adminRename(this.sql, userId, username, adminId);
  }

  adminActivity(options) {
    return accounts.adminActivity(this.sql, options);
  }

  adminRooms(before) {
    return accounts.adminRooms(this.sql, before);
  }

  adminRoom(id) {
    return accounts.adminRoom(this.sql, id);
  }

  adminOverview() {
    return accounts.adminOverview(this.sql);
  }

  adminPerson(userId) {
    return accounts.adminPerson(this.sql, userId);
  }
}
