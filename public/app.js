// Cardroom browser app. Plain JavaScript, no build step.
import { GAMES, GAME_LIST, ALL_GAMES, DEFAULT_GAME, TIMING_SETTINGS } from './shared/games.js';
import { SUIT_SYMBOL, RED_SUITS, rankLabel, cardLabel, sortCards } from './shared/cards.js';
import { discardKind, handValue, DISCARD_RULE } from './shared/declare.js';
import { kachufulUI } from './kachuful-ui.js';
import { kaadiTiriUI } from './kaaditiri-ui.js';
import { penFightUI } from './penfight-ui.js';
import { createVoice } from './voice.js';
import { sound, ding, claps, fah, confetti, clip, preloadClips, stopClips } from './effects.js';

// ---------- identity (kept in this browser so a refresh puts you back in your seat) ----------

const params = new URLSearchParams(location.search);
// ?p=2 keeps a separate identity, so several players can be tested in one browser.
const ns = params.get('p') ? `.${params.get('p')}` : '';
const key = (k) => `cardroom.${k}${ns}`;

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const store = {
  get token() {
    let t = localStorage.getItem(key('token'));
    if (!t) localStorage.setItem(key('token'), (t = randomToken()));
    return t;
  },
  get name() {
    return localStorage.getItem(key('name')) || '';
  },
  set name(v) {
    localStorage.setItem(key('name'), v);
  },
  // Before profile pictures, a selfie was kept in the browser. It becomes your profile picture the
  // next time you're signed in here (see movePhoto), and is then removed.
  get oldPhoto() {
    return localStorage.getItem(key('photo')) || '';
  },
  forgetOldPhoto() {
    localStorage.removeItem(key('photo'));
    localStorage.removeItem(key('photoId'));
  },
};

// ---------- account (everyone signs in with Google) ----------
// The session is an HttpOnly cookie the page can't read; /api/me says who is signed in.

const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const account = {
  loaded: false,
  user: null, // { id, username, pic } once signed in; username is null until it's picked
  google: null, // the site's Google client id, or null if sign-in isn't set up
  dev: false, // test sign-in on your own computer (see .dev.vars)
  profile: null, // { of, user, stats, games, more } for the profile page; of: whose (null: yours)
  profileError: null, // why someone's profile can't be shown
  friends: null, // { friends, incoming, outgoing }
  admin: false, // can open the admin page
  busy: false,
};

// The admin page: everything on it (data), one person's details by id (people), whose are open.
// The admin page. tab: which part is showing (see ADMIN_TABS); the overview's data (data) also
// fills Users and Friends.
const ADMIN_TAB_IDS = ['overview', 'users', 'friends', 'activity', 'rooms', 'sounds'];
const adminTabOf = (p) => (ADMIN_TAB_IDS.includes(p.get('tab')) ? p.get('tab') : 'overview');
const admin = {
  tab: adminTabOf(params),
  data: null,
  error: null,
  busy: false,
  people: {}, // id -> one person's details (Users)
  open: null, // whose details are showing
  closing: null, // the room being closed
  renaming: null, // whose name is being changed
  activity: null, // { events, sessions, more }
  activityUser: null, // only this person's activity (null: everyone's)
  activityBusy: false,
  allSessions: false, // every sign-in, not just the newest
  rooms: null, // { rooms, more }
  roomsBusy: false,
  roomOpen: null, // whose history is showing
  roomDetail: {}, // id -> { room, events, games }
  uploading: false,
};

const signedIn = () => !!account.user?.username;

// ----- the soundboard -----
// Sounds the admin added on the admin page. Anyone in a room can play one: everyone there hears it
// on their own device, like the ding, whether or not they're in voice chat (and if their sounds
// are on). The room passes on only which sound; each page fetches the file itself.

const board = { sounds: null, loading: null, at: 0, max: null, maxBytes: null };
const soundUrl = (s) => `/api/sound/${s.id}/${s.ver}`;

// The list of sounds, fetched again when it's more than a minute old (or when asked).
function loadBoard(force = false) {
  if (!signedIn()) return Promise.resolve([]);
  if (board.loading) return board.loading;
  if (!force && board.sounds && Date.now() - board.at < 60_000) return Promise.resolve(board.sounds);
  board.loading = api('/api/sounds')
    .then((data) => {
      Object.assign(board, { sounds: data.sounds, at: Date.now(), max: data.max, maxBytes: data.maxBytes });
      return board.sounds;
    })
    .catch(() => board.sounds ?? [])
    .finally(() => {
      board.loading = null;
    });
  return board.loading;
}

// Someone in the room played a sound.
async function heardSound(msg) {
  let s = board.sounds?.find((x) => x.id === msg.id);
  if (!s) s = (await loadBoard(true)).find((x) => x.id === msg.id);
  if (!s || !ui.room) return;
  const who = playerName(ui.room, msg.by);
  clip(soundUrl(s));
  soundNote(`${s.emoji ? `${s.emoji} ` : '🔊 '}${who}: ${s.name}`);
}

// A small note in the top right corner: who played which sound. Several stack up for a moment.
function soundNote(text) {
  let box = document.getElementById('sound-notes');
  if (!box) {
    box = document.createElement('div');
    box.id = 'sound-notes';
    box.setAttribute('aria-live', 'polite');
    document.body.append(box);
  }
  const note = document.createElement('div');
  note.className = 'sound-note';
  note.textContent = text;
  box.append(note);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => note.classList.add('gone'), 2200);
  setTimeout(() => note.remove(), 2600);
}

function playBoardSound(id) {
  const s = board.sounds?.find((x) => x.id === id);
  if (!s) return;
  send({ t: 'sound', id });
  clip(soundUrl(s));
}

const PEOPLE_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm7.5-.5a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM2 19.2C2 15.9 5.1 13.5 9 13.5s7 2.4 7 5.7c0 .7-.5 1.3-1.2 1.3H3.2c-.7 0-1.2-.6-1.2-1.3Zm15.4 1.3h3.5c.6 0 1.1-.5 1.1-1.1 0-2.7-2.2-4.6-5.2-4.8 1 1.1 1.6 2.5 1.6 4.1 0 .7-.4 1.3-1 1.8Z"/></svg>`;
const SCORES_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 20a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4Zm6.5 0a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3ZM17 20a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-3Z"/></svg>`;
const RULES_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 15.5a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm1.2-5.1c-.5.3-.7.6-.7 1.1v.3h-1.9v-.4c0-1.2.5-1.9 1.4-2.5.8-.5 1.2-.8 1.2-1.5 0-.6-.5-1.1-1.3-1.1-.8 0-1.4.5-1.5 1.3H8.5c.1-1.9 1.5-3.1 3.5-3.1s3.3 1.1 3.3 2.8c0 1.2-.6 2-2.1 2.9Z"/></svg>`;
const LEAVE_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 3h8a2 2 0 0 1 2 2v3h-2V5H5v14h8v-3h2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm11.3 4.3L21 12l-4.7 4.7-1.4-1.4 2.3-2.3H9v-2h8.2l-2.3-2.3 1.4-1.4Z"/></svg>`;
const MORE_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><circle fill="currentColor" cx="5" cy="12" r="2"/><circle fill="currentColor" cx="12" cy="12" r="2"/><circle fill="currentColor" cx="19" cy="12" r="2"/></svg>`;
const LINK_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>`;
const NOTE_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 3.2a1 1 0 0 0-1.2-1l-9 2A1 1 0 0 0 8 5.2v9.36A3.5 3.5 0 1 0 10 17.7V9.9l7-1.56v4.22a3.5 3.5 0 1 0 2 3.14V3.2Z"/></svg>`;

function soundboardSheet() {
  const sounds = board.sounds;
  const list =
    sounds == null
      ? '<p class="muted">Loading the sounds…</p>'
      : sounds.length
        ? `<div class="board">${sounds
            .map(
              (s) => `<button class="board-btn" data-action="play-sound" data-id="${s.id}">
                <span class="board-emoji" aria-hidden="true">${esc(s.emoji ?? '🔊')}</span><span class="board-name">${esc(s.name)}</span></button>`,
            )
            .join('')}</div>`
        : `<p class="muted">No sounds yet.${account.admin ? ' Add some on the <button class="link inline" data-action="admin" data-tab="sounds">admin page</button>.' : ''}</p>`;
  const off = sound.on
    ? ''
    : `<p class="board-off small">Your sounds are off, so you won't hear them (everyone else will). <button class="link inline" data-action="sound">Turn sounds on</button></p>`;
  return `
    <h2>Soundboard</h2>
    <p class="muted small">Everyone in the room hears it on their own device, even if they're not in voice chat.</p>
    ${off}
    ${list}
    ${sounds?.length ? '<p class="center"><button class="btn sm" data-action="stop-sounds">Stop sounds</button></p>' : ''}`;
}

async function api(path, body) {
  const res = await fetch(
    path,
    body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

async function loadAccount() {
  try {
    const me = await api('/api/me');
    Object.assign(account, { user: me.user, google: me.google, dev: me.dev, admin: !!me.admin });
  } catch {
    // Offline or the server is busy: play as a guest for now.
  }
  account.loaded = true;
  if (ui.page === 'profile') loadProfile();
  if (ui.page === 'admin') loadAdmin();
  afterSignIn();
  connect();
  render();
}

// Once signed in with a username: your friends (for the requests badge), and an old selfie.
function afterSignIn() {
  if (!signedIn()) return;
  loadFriends();
  movePhoto();
}

// After signing in or out, a room you're in needs to know: join it again.
function rejoin() {
  if (!ui.code || ui.gone) return;
  disconnect();
  connect();
}

async function signIn(body) {
  try {
    const { user } = await api('/api/signin', body);
    Object.assign(account, { user, profile: null, friends: null, admin: !!user.admin });
    toast(user.username ? `Signed in as ${user.username}` : 'Signed in. Now pick your username.');
    if (ui.page === 'profile') loadProfile();
    afterSignIn();
    rejoin();
  } catch (err) {
    toast(err.message);
  }
  render();
}

async function signOut() {
  try {
    await api('/api/signout', {});
  } catch {}
  window.google?.accounts.id.disableAutoSelect();
  Object.assign(account, { user: null, profile: null, friends: null, admin: false });
  toast('Signed out');
  rejoin();
  render();
}

// Google's sign-in button. Its script loads only when a page shows the button.
let googleScript = null;
function loadGoogle() {
  googleScript ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => {
      window.google.accounts.id.initialize({ client_id: account.google, callback: (r) => signIn({ credential: r.credential }) });
      resolve();
    };
    s.onerror = () => {
      googleScript = null;
      reject(new Error('Google sign-in could not load.'));
    };
    document.head.append(s);
  });
  return googleScript;
}

function drawGoogleButton() {
  if (!account.google || !document.getElementById('gsi-btn')) return;
  loadGoogle()
    .then(() => {
      const el = document.getElementById('gsi-btn');
      if (!el || el.childElementCount) return;
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      window.google.accounts.id.renderButton(el, {
        theme: dark ? 'filled_black' : 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        width: 260,
      });
    })
    .catch((err) => {
      const el = document.getElementById('gsi-btn');
      if (el) el.textContent = err.message;
    });
}

// Your profile (ui.user null) or a friend's.
async function loadProfile(more = false) {
  if (!signedIn() || account.busy) return;
  const of = ui.user;
  account.busy = true;
  if (!more) {
    if (account.profile?.of !== of) account.profile = null;
    account.profileError = null;
  }
  render();
  try {
    const q = new URLSearchParams();
    if (of) q.set('user', of);
    const last = more ? account.profile?.games.at(-1)?.id : null;
    if (last) q.set('before', last);
    const page = await api(`/api/profile${q.toString() ? `?${q}` : ''}`);
    if (ui.user === of) {
      account.profile = more && account.profile ? { ...page, of, games: [...account.profile.games, ...page.games] } : { ...page, of };
    }
  } catch (err) {
    if (ui.user === of) account.profileError = err.message;
  }
  account.busy = false;
  render();
}

// ---------- profile pictures ----------
// Kept with your account. A picture's address has its version in it, so browsers keep it.

const picUrl = (name, pic) => (name && pic ? `/api/picture/${encodeURIComponent(name)}/${pic}` : '');

async function savePicture(dataUrl, { quiet = false } = {}) {
  const { pic } = await api('/api/picture', { data: dataUrl });
  account.user = { ...account.user, pic };
  if (account.profile && !account.profile.of) account.profile.user.pic = pic;
  // The room looks it up, so everyone at the table sees the new one.
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'pic' }));
  if (!quiet) toast(pic ? 'Photo saved' : 'Photo removed');
  render();
}

// A selfie kept in this browser from before becomes your profile picture, if you don't have one.
async function movePhoto() {
  const old = store.oldPhoto;
  if (!old || !signedIn()) return;
  if (account.user.pic) return store.forgetOldPhoto();
  try {
    await savePicture(old, { quiet: true });
    store.forgetOldPhoto();
  } catch {}
}

// ---------- admin ----------

async function loadAdmin() {
  if (!signedIn() || admin.busy) return;
  admin.busy = true;
  render();
  try {
    admin.data = await api('/api/admin');
    admin.error = null;
    admin.people = {}; // details are loaded again when opened
    if (admin.open != null) loadAdminPerson(admin.open);
    loadAdminTab();
  } catch (err) {
    admin.error = err.message === 'Not found' ? "This page is only for the site's admins." : err.message;
  }
  admin.busy = false;
  render();
}

// What the tab showing needs besides the overview.
function loadAdminTab() {
  if (admin.tab === 'activity') loadAdminActivity();
  if (admin.tab === 'rooms') loadAdminRooms();
  if (admin.tab === 'sounds') loadBoard(true).then(render);
}

function setAdminTab(tab) {
  if (!ADMIN_TAB_IDS.includes(tab)) return;
  admin.tab = tab;
  admin.renaming = null;
  const url = new URL(location.href);
  if (tab === 'overview') url.searchParams.delete('tab');
  else url.searchParams.set('tab', tab);
  history.replaceState({}, '', url);
  loadAdminTab();
  render();
}

// Sign-ins and events, newest first; more: the next (older) page.
async function loadAdminActivity(more = false) {
  if (admin.activityBusy) return;
  admin.activityBusy = true;
  if (!more) admin.activity = null;
  render();
  try {
    const before = more ? (admin.activity?.events.at(-1)?.id ?? '') : '';
    const got = await api(`/api/admin/activity?before=${before}&user=${admin.activityUser ?? ''}`);
    admin.activity = more ? { ...admin.activity, events: [...admin.activity.events, ...got.events], more: got.more } : got;
  } catch (err) {
    toast(err.message);
  }
  admin.activityBusy = false;
  render();
}

async function loadAdminRooms(more = false) {
  if (admin.roomsBusy) return;
  admin.roomsBusy = true;
  if (!more) Object.assign(admin, { rooms: null, roomDetail: {} });
  render();
  try {
    const before = more ? (admin.rooms?.rooms.at(-1)?.id ?? '') : '';
    const got = await api(`/api/admin/rooms?before=${before}`);
    admin.rooms = more ? { rooms: [...admin.rooms.rooms, ...got.rooms], more: got.more } : got;
    if (admin.roomOpen != null && !more) loadAdminRoom(admin.roomOpen);
  } catch (err) {
    toast(err.message);
  }
  admin.roomsBusy = false;
  render();
}

async function loadAdminRoom(id) {
  try {
    admin.roomDetail[id] = await api(`/api/admin/room?id=${id}`);
  } catch (err) {
    admin.roomDetail[id] = { error: err.message };
  }
  render();
}

async function renameAsAdmin(id, username) {
  try {
    const out = await api('/api/admin/rename', { id, username });
    const person = admin.data?.people.find((p) => p.id === id);
    if (person) person.username = out.username;
    admin.renaming = null;
    if (id === account.user?.id) account.user.username = out.username;
    toast(`Renamed to ${out.username}`);
    render();
    loadAdmin(); // friends, requests and rooms show the new name too
  } catch (err) {
    toast(err.message);
  }
}

// The admin adds a sound: an MP3 file from their device.
async function addSoundAsAdmin(form) {
  const file = form.elements.file.files[0];
  const name = form.elements.name.value.trim();
  if (!file || !name) return toast('Choose an MP3 file and give it a name.');
  const max = board.maxBytes ?? 400_000;
  if (file.size > max) return toast(`That file is too big: the most is ${Math.round(max / 1000)} KB.`);
  admin.uploading = true;
  render();
  try {
    const read = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.readAsDataURL(file);
    });
    // Some systems don't say a file is an MP3; the server checks what's in it.
    const data = `data:audio/mpeg;base64,${String(read).slice(String(read).indexOf(',') + 1)}`;
    const { sound: added } = await api('/api/admin/sounds', { action: 'add', name, emoji: form.elements.emoji.value, data });
    toast(`Added ${added.name}`);
    document.querySelector('form[data-form="admin-sound"]')?.reset(); // ready for the next one
    await loadBoard(true);
  } catch (err) {
    toast(err.message);
  }
  admin.uploading = false;
  render();
}

async function loadAdminPerson(id) {
  try {
    admin.people[id] = await api(`/api/admin/person?id=${id}`);
  } catch (err) {
    admin.people[id] = { error: err.message };
  }
  render();
}

async function closeRoomAsAdmin(code) {
  admin.closing = code;
  render();
  try {
    const { closed } = await api('/api/admin/close', { code });
    toast(closed ? `Room ${code} closed` : `Room ${code} was already gone`);
  } catch (err) {
    toast(err.message);
  }
  admin.closing = null;
  await loadAdmin();
}

// ---------- friends ----------

async function loadFriends() {
  if (!signedIn()) return;
  try {
    account.friends = await api('/api/friends');
  } catch {}
  render();
}

// action: add, accept, decline, cancel or remove. Returns the new status, or null.
async function changeFriend(action, username) {
  try {
    const { status, username: name } = await api('/api/friends', { action, username });
    toast(
      {
        sent: `Friend request sent to ${name}`,
        friends: `You and ${name} are friends`,
        declined: 'Request declined',
        cancelled: 'Request cancelled',
        removed: `${name} is no longer your friend`,
      }[status] ?? 'Done',
    );
    await loadFriends();
    return status;
  } catch (err) {
    toast(err.message);
    return null;
  }
}

// How you and someone stand: 'you', 'friend', 'sent' (you asked), 'asked' (they asked) or null.
function friendship(name) {
  const f = account.friends;
  const n = String(name).toLowerCase();
  if (n === account.user?.username?.toLowerCase()) return 'you';
  if (!f) return null;
  const has = (list) => list.some((x) => x.username.toLowerCase() === n);
  return has(f.friends) ? 'friend' : has(f.outgoing) ? 'sent' : has(f.incoming) ? 'asked' : null;
}

// A small add-friend button beside someone you played with.
function friendButton(name) {
  if (!account.friends) return '';
  const state = friendship(name);
  const n = esc(name);
  if (state === 'you' || state === 'friend') return '';
  if (state === 'sent') return `<span class="muted small friend-state">Requested</span>`;
  if (state === 'asked') return `<button class="btn sm" data-action="friend" data-do="accept" data-name="${n}">Accept friend</button>`;
  return `<button class="btn sm friend-add" data-action="friend" data-do="add" data-name="${n}" title="Send ${n} a friend request">+ Friend</button>`;
}

// ---------- UI state ----------

const PAGES = ['profile', 'friends', 'admin'];
const pageOf = (p) => (PAGES.includes(p.get('page')) ? p.get('page') : null);
const userOf = (p) => (pageOf(p) === 'profile' && USERNAME.test(p.get('user') ?? '') ? p.get('user') : null);

const ui = {
  page: pageOf(params), // 'profile' | 'friends' | 'admin' | null
  user: userOf(params), // whose profile (null: yours)
  waiting: null, // asking to join a game that has started: { code, game, host, players, roundNo }
  code: cleanCode(params.get('room')),
  room: null, // latest state from the server
  conn: 'idle',
  gone: null,
  selected: [], // card ids, in the order tapped; the last one goes on top
  pending: false,
  confirmDeclare: false,
  sheet: null, // 'scores' | 'rules' | 'history' | 'players' | 'soundboard'
  animatedDrawn: null,
};

function cleanCode(code) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z]/g, '');
  return c.length === 5 ? c : null;
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

// ---------- connection ----------

let ws = null;
let retry = 0;
let pingTimer = null;
let retryTimer = null;

function connect() {
  clearTimeout(retryTimer);
  // Everyone plays signed in, under their username: join once that's set.
  if (!ui.code || ui.gone || !signedIn()) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  ui.conn = 'connecting';
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/${ui.code}`);
  ws = socket;

  socket.onopen = () => {
    retry = 0;
    ui.conn = 'open';
    socket.send(JSON.stringify({ t: 'join', token: store.token, name: account.user.username, voice: voice.current() }));
    voice.reconnected();
    clearInterval(pingTimer);
    pingTimer = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('ping'), 25000);
    render();
  };

  socket.onmessage = (e) => {
    if (e.data === 'pong') return;
    const msg = JSON.parse(e.data);
    if (msg.t === 'state') onState(msg.state);
    else if (msg.t === 'waiting') {
      ui.waiting = msg.room;
      render();
    } else if (msg.t === 'sound') heardSound(msg);
    else if (msg.t === 'rtc') voice.onSignal(msg);
    else if (msg.t === 'ice') voice.onIce(msg);
    else if (msg.t === 'voice-off') {
      voice.leave({ quiet: true });
      toast(msg.msg);
    } else if (msg.t === 'error') {
      ui.pending = false;
      // Couldn't get in at all (the room is full, say): say so instead of waiting forever.
      if (!ui.room && !ui.waiting) {
        ui.gone = msg.msg;
        disconnect();
      } else {
        toast(msg.msg);
      }
      render();
    } else if (msg.t === 'signin') {
      // The session ended (signed out in another tab, or it expired): sign in again.
      account.user = null;
      disconnect();
      render();
    } else if (msg.t === 'gone') {
      voice.leave({ quiet: true });
      if (ui.leaving) return goHome();
      ui.gone = msg.msg;
      render();
    }
  };

  socket.onclose = () => {
    clearInterval(pingTimer);
    if (ws !== socket) return;
    ws = null;
    if (ui.gone || !ui.code) return;
    ui.conn = 'closed';
    render();
    retryTimer = setTimeout(connect, Math.min(8000, 400 * 2 ** retry++));
  };
}

function send(msg) {
  if (ws?.readyState !== WebSocket.OPEN) {
    toast('Reconnecting… try again in a moment.');
    return false;
  }
  ws.send(JSON.stringify(msg));
  return true;
}

// Voice chat (see voice.js). Its messages are only worth sending while connected, so no warnings.
const voice = createVoice({
  send: (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg)),
  changed: () => ui.room && render(),
  toast,
});

function disconnect() {
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  const s = ws;
  ws = null;
  s?.close();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  voice.wake();
  if (!ws) connect();
});
// Phones pause audio in the background, and some only let it start again from a tap.
addEventListener('pointerdown', () => voice.wake(), { capture: true, passive: true });

function onState(state) {
  if (ui.waiting) {
    toast(`You're in. Have fun!`);
    ui.waiting = null;
  }
  // A round that just ended: its last hand stays on the table for a moment before the result.
  const ended = ui.room?.phase === 'playing' && state.phase === 'roundEnd' && ui.room.deal === state.deal;
  if (ended && state.finalTable && !state.result?.aborted) {
    const hold = state.holdMs ?? 3000;
    ui.holdUntil = Date.now() + hold;
    clearTimeout(ui.holdTimer);
    ui.holdTimer = setTimeout(() => ui.room && render(), hold + 30);
  } else if (state.phase !== 'roundEnd') {
    ui.holdUntil = 0;
  }
  cue(ui.room, state);
  // When the next round is dealt by itself, on this device's clock.
  ui.autoDealAt = state.autoDealIn != null ? Date.now() + state.autoDealIn : null;
  if (ui.room?.deal !== state.deal) ui.selected = []; // new cards were dealt
  ui.room = state;
  ui.pending = false;
  if (state.phase === 'playing' && state.table.hand) {
    const ids = new Set(state.table.hand.map((c) => c.id));
    ui.selected = ui.selected.filter((id) => ids.has(id));
    if (state.table.turn !== state.you) ui.confirmDeclare = false;
  } else {
    ui.selected = [];
    ui.confirmDeclare = false;
  }
  if (ui.sheet === 'history' && state.phase !== 'playing') ui.sheet = null;
  if ((ui.sheet === 'players' || ui.sheet === 'player') && state.actingHost !== state.you) ui.sheet = null;
  const myTurn = state.phase === 'playing' && state.table.turn === state.you;
  document.title = myTurn ? '● Your turn · Cardroom' : `${GAMES[state.game].name} · Cardroom`;
  gameUIs[state.game]?.onState?.(state);
  voice.onState(state);
  render();
}

// Sounds for what just happened (see effects.js): a ding when it becomes your turn, and when a
// round ends, claps with confetti if it went your way or a "fah" if it didn't. Each game decides
// which (its cheer()): in Declare, the declarer cheers a win and everyone else cheers a failed
// declare; in Kachuful, you cheer if you made your bid exactly; in Kaadi Tiri, the bidder's team
// cheers if they made the bid and everyone else cheers if they didn't. Nothing plays for the first update
// after opening a room, so a refresh doesn't ding.
function cue(prev, state) {
  if (!prev || prev.code !== state.code) return;
  const n = state.notice;
  if (n && n.n !== prev.notice?.n) {
    if (n.kind === 'host') {
      const you = n.pid === state.you;
      const by = n.by === state.you ? 'You' : playerName(state, n.by);
      toast(
        n.why === 'sat-out'
          ? `${n.by === state.you ? "You're" : `${by} is`} sitting out, so ${you ? "you're" : `${n.name} is`} the host now.`
          : you
            ? `${by} made you the host.`
            : `${by} made ${n.name} the host.`,
      );
    } else if (n.kind === 'admit') {
      const who = `${playerName(state, n.by)} let ${n.name} in`;
      toast(!n.reset ? `${who}.` : n.redealt ? `${who}. Everyone is back to 0, and a new game has started.` : `${who}. Everyone is back to 0.`);
    } else {
      const who = `${playerName(state, n.by)} removed ${n.name}`;
      toast(n.round == null ? `${who}.` : n.redealt ? `${who}, so round ${n.round} was dealt again.` : `${who}. Round ${n.round} was stopped.`);
    }
  }
  // Someone is asking to join: the host hears about it.
  const asking = (state.waiting ?? []).filter((w) => !(prev.waiting ?? []).some((x) => x.name === w.name));
  if (asking.length && state.actingHost === state.you) {
    toast(`${joinNames(asking.map((w) => w.name))} ${asking.length === 1 ? 'wants' : 'want'} to join`);
    ding();
  }
  const myTurn = (s) => s.phase === 'playing' && !!s.table && s.table.turn === s.you;
  if (myTurn(state) && !myTurn(prev)) ding();
  const res = state.result;
  if (prev.phase === 'playing' && state.phase === 'roundEnd' && res && !res.aborted) {
    const good = GAMES[state.game]?.cheer?.(res, state.you);
    const cheer = () => {
      if (good === true) {
        claps();
        confetti();
      } else if (good === false) {
        fah();
      }
    };
    // When the scores show, after the last hand's moment on the table (see onState), and only if
    // they are still showing.
    const { code, deal } = state;
    setTimeout(() => {
      if (ui.room?.code === code && ui.room.deal === deal && ui.room.phase === 'roundEnd') cheer();
    }, Math.max(0, (ui.holdUntil ?? 0) - Date.now()));
  }
}

// ---------- navigation ----------

function setUrl(code, page = null, user = null) {
  const url = new URL(location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  if (page) url.searchParams.set('page', page);
  else url.searchParams.delete('page');
  if (user) url.searchParams.set('user', user);
  else url.searchParams.delete('user');
  history.pushState({}, '', url);
}

function pageTitle() {
  if (ui.page === 'friends') return 'Friends · Cardroom';
  if (ui.page === 'admin') return 'Admin · Cardroom';
  if (ui.page === 'profile') return ui.user ? `${ui.user} · Cardroom` : 'Your profile · Cardroom';
  return 'Cardroom';
}

const fresh = () => ({ room: null, gone: null, waiting: null, selected: [], sheet: null, leaving: false });

function goToRoom(code) {
  Object.assign(ui, { ...fresh(), page: null, user: null, code });
  setUrl(code);
  connect();
  render();
}

function goHome(page = null, user = null) {
  voice.leave({ quiet: true });
  disconnect();
  Object.assign(ui, { ...fresh(), page, user, code: null });
  setUrl(null, page, user);
  document.title = pageTitle();
  if (!page) loadFriends(); // for the requests badge
  render();
}

// Your profile, or a friend's (by username).
function goProfile(user = null) {
  const mine = !user || user.toLowerCase() === account.user?.username?.toLowerCase();
  goHome('profile', mine ? null : user);
  loadProfile();
}

function goFriends() {
  goHome('friends');
  loadFriends();
}

function goAdmin(tab = null) {
  goHome('admin');
  setAdminTab(tab ?? admin.tab);
  loadAdmin();
}

window.addEventListener('popstate', () => {
  const p = new URLSearchParams(location.search);
  const code = cleanCode(p.get('room'));
  const page = pageOf(p);
  const user = userOf(p);
  if (code === ui.code && page === ui.page && user === ui.user) return;
  voice.leave({ quiet: true });
  disconnect();
  Object.assign(ui, { ...fresh(), page, user, code });
  document.title = pageTitle();
  if (page === 'profile') loadProfile();
  if (page === 'friends') loadFriends();
  if (page === 'admin') {
    admin.tab = adminTabOf(p);
    loadAdmin();
  }
  connect();
  render();
});

// ---------- small helpers ----------

let toastTimer;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  // In a room the bottom of the screen is your hand: show it at the top instead.
  el.classList.toggle('top', !!ui.room && !!ui.code);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function inviteLink() {
  return `${location.origin}/?room=${ui.code}`;
}

async function copyInvite() {
  const link = inviteLink();
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied');
  } catch {
    window.prompt('Copy this invite link:', link);
  }
}

const playerName = (r, id) => (id === r.you ? 'You' : r.players.find((p) => p.id === id)?.name ?? 'Someone');

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const initial = (name) => esc([...name.trim()][0]?.toUpperCase() || '?');

const CAMERA_ICON = `<svg class="cam-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9.2 4h5.6l1.5 2.2H19a2.5 2.5 0 0 1 2.5 2.5v8.8A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5V8.7A2.5 2.5 0 0 1 5 6.2h2.7L9.2 4Zm2.8 4.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8Zm0 1.8a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2Z"/></svg>`;

// Photos that failed to load (say the room has since closed), so they aren't asked for again.
const brokenPhotos = new Set();
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.closest('.avatar')) {
      brokenPhotos.add(img.getAttribute('src'));
      img.remove();
    }
  },
  true,
);

function photoSrc(r, p) {
  if (!p) return '';
  // Your own picture as this page knows it, so a new one shows at once.
  const src = picUrl(p.name, p.id === r.you ? account.user?.pic : p.pic);
  return brokenPhotos.has(src) ? '' : src;
}

// A square avatar: someone's profile picture, or the first letter of their name if they have none.
function personAvatar(name, pic, cls = '', attrs = '') {
  const src = picUrl(name, pic);
  const img = src && !brokenPhotos.has(src) ? `<img src="${esc(src)}" alt="" draggable="false">` : '';
  return `<span class="avatar ${cls}"${attrs}>${initial(name ?? '?')}${img}</span>`;
}

// A player's avatar at the table.
function avatarHTML(r, p, cls = '') {
  const src = photoSrc(r, p);
  const img = src ? `<img src="${esc(src)}" alt="" draggable="false">` : '';
  const pid = p?.id ? ` data-pid="${esc(p.id)}"` : '';
  return `<span class="avatar ${cls}"${pid}>${initial(p?.name ?? '?')}${img}</span>`;
}

const MIC_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.5a3.5 3.5 0 0 0-3.5 3.5v5.5a3.5 3.5 0 0 0 7 0V6A3.5 3.5 0 0 0 12 2.5ZM5.5 11a1 1 0 0 1 1 1 5.5 5.5 0 0 0 11 0 1 1 0 1 1 2 0 7.5 7.5 0 0 1-6.5 7.43V21.5a1 1 0 1 1-2 0v-2.07A7.5 7.5 0 0 1 4.5 12a1 1 0 0 1 1-1Z"/></svg>`;
const MIC_OFF_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.7 2.3a1 1 0 0 0-1.4 1.4l18 18a1 1 0 0 0 1.4-1.4l-4.2-4.2A7.46 7.46 0 0 0 19.5 12a1 1 0 1 0-2 0c0 1.1-.33 2.13-.9 3l-1.47-1.47c.23-.6.37-1.3.37-2.03V6a3.5 3.5 0 0 0-6.86-.96L3.7 2.3ZM8.5 10.33V11.5a3.5 3.5 0 0 0 4.6 3.33l1.54 1.54A5.5 5.5 0 0 1 6.5 12a1 1 0 1 0-2 0 7.5 7.5 0 0 0 6.5 7.43V21.5a1 1 0 1 0 2 0v-2.07c.8-.1 1.55-.33 2.25-.66L8.5 10.33Z"/></svg>`;
const HANGUP_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 8.5c-3.3 0-6.4.9-8.7 2.6-.9.7-1.3 1.8-1 2.9l.4 1.4c.3 1 1.3 1.6 2.3 1.4l2.8-.6c.9-.2 1.5-1 1.5-1.9v-1.5c1.7-.5 3.7-.5 5.4 0v1.5c0 .9.6 1.7 1.5 1.9l2.8.6c1 .2 2-.4 2.3-1.4l.4-1.4c.3-1.1-.1-2.2-1-2.9C18.4 9.4 15.3 8.5 12 8.5Z"/></svg>`;

// Who is in voice, with your own state straight from this browser so it shows at once.
function voiceOf(r, pid) {
  if (pid === r.you) return voice.active ? { muted: voice.muted } : null;
  return r.voice?.[pid] ?? null;
}

const SOUND_ON_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9.5v5h4l5 4.5V5L7 9.5H3Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/></svg>`;
const SOUND_OFF_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9.5v5h4l5 4.5V5L7 9.5H3Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M16 9.5l5 5M21 9.5l-5 5"/></svg>`;

// Turns the sounds (your-turn ding, declare claps and fah) on or off. In the corner of your hand.
function soundButtonHTML() {
  const tip = sound.on ? 'Sounds on: tap to mute' : 'Sounds off: tap to turn on';
  return `<button class="sound-btn ${sound.on ? '' : 'off'}" data-action="sound" title="${tip}" aria-label="${tip}">${sound.on ? SOUND_ON_ICON : SOUND_OFF_ICON}</button>`;
}

// ----- sitting out -----
// A player can sit out: they stay in the room (watching, chatting, in voice chat) but aren't dealt
// in, from the next deal. In Declare each round they sit out adds that round's average points.

const meIn = (r) => r.players.find((p) => p.id === r.you);
const sitOutPays = (r) => !!GAMES[r.game].sitOutPoints;

// In your hand's footer: sit out from the next round, or undo that.
function sitOutLink(r) {
  const out = meIn(r)?.out;
  const tip = out ? 'Be dealt in again from the next round' : 'From the next round: stay in the room and chat, without playing';
  return ` · <button class="link inline" data-action="sit" title="${tip}">${out ? 'Sitting out next round · Undo' : 'Sit out'}</button>`;
}

// Your status when you aren't dealt in this round.
function notDealtStatus(r) {
  if (!meIn(r)?.out) return `<span class="muted">You'll be dealt in next round.</span>`;
  const points = sitOutPays(r) ? "Each round you sit out adds that round's average to your score." : 'Rounds you sit out score 0.';
  return `<span class="muted">You're sitting out: you can still watch, chat and talk. ${points}</span>
    <button class="btn sm primary sit-in" data-action="sit">Deal me in</button>`;
}

// Under the table: who isn't dealt in this round, and who sits out from the next one.
function notDealtLine(r, t) {
  const names = (list) => joinNames(list.map((p) => (p.id === r.you ? 'you' : p.name)));
  const left = r.players.filter((p) => !t.order.includes(p.id));
  const out = left.filter((p) => p.out);
  const joining = left.filter((p) => !p.out);
  const leaving = r.players.filter((p) => t.order.includes(p.id) && p.out);
  const lines = [];
  if (out.length) lines.push(`Sitting out: ${names(out)}`);
  if (joining.length) lines.push(`Joining next round: ${names(joining)}`);
  if (leaving.length) lines.push(`Sitting out from next round: ${names(leaving)}`);
  return lines.length ? `<p class="muted small center">${esc(lines.join(' · '))}</p>` : '';
}

// After a round: who sat it out, and what it added to their score.
function satOutLine(r) {
  const sat = r.result?.satOut;
  if (!sat || !Object.keys(sat).length) return '';
  const who = Object.entries(sat)
    .map(([id, pts]) => `${id === r.you ? 'you' : playerName(r, id)} +${pts}`)
    .join(', ');
  const why = sitOutPays(r) ? " (the average of this round's points)" : '';
  return `<p class="muted small center">Sat out: ${esc(who)}${why}</p>`;
}

const dealtInCount = (r) => r.players.filter((p) => !p.out).length;

// Why the game can't be dealt yet: too few players, or too few dealt in.
function needMoreText(r) {
  const min = GAMES[r.game].minPlayers;
  const out = r.players.filter((p) => p.out).map((p) => (p.id === r.you ? 'you' : p.name));
  if (!out.length) return `Waiting for at least ${min} players to join.`;
  return `It needs ${min} players dealt in: ${joinNames(out)} ${out.length === 1 && out[0] !== 'you' ? 'is' : 'are'} sitting out.`;
}

// A small microphone beside a player's avatar when they are in voice chat.
function voiceBadge(r, pid) {
  const m = voiceOf(r, pid);
  if (!m) return '';
  // Their sound isn't getting through to you right now (it reconnects by itself).
  if (pid !== r.you && voice.active && voice.trouble.has(pid)) {
    return `<span class="voice-badge trouble" title="Their voice isn't reaching you: reconnecting">${m.muted ? MIC_OFF_ICON : MIC_ICON}</span>`;
  }
  return `<span class="voice-badge ${m.muted ? 'muted' : ''}" title="${m.muted ? 'In voice chat, muted' : 'In voice chat'}">${m.muted ? MIC_OFF_ICON : MIC_ICON}</span>`;
}

// The voice chat controls in the top bar.
function voiceControls(r) {
  const others = Object.keys(r.voice ?? {}).filter((id) => id !== r.you).length;
  if (voice.joining) {
    return `<button class="ghost-btn voice-btn" disabled>${MIC_ICON}<span class="vb-text">Joining…</span></button>`;
  }
  if (!voice.active) {
    const who = others ? ` (${others} talking)` : '';
    return `<button class="ghost-btn voice-btn" data-action="voice-join" title="Join voice chat${who}">${MIC_ICON}<span class="vb-text">Voice</span>${others ? `<span class="vb-count">${others}</span>` : ''}</button>`;
  }
  const state = voice.noMic ? 'Listening' : voice.muted ? 'Muted' : 'Mic on';
  const tip = voice.noMic ? 'Listening only. Tap to try the microphone again' : voice.muted ? 'Unmute' : 'Mute';
  return `
    <span class="voice-on">
      <button class="ghost-btn voice-btn ${voice.muted ? 'is-muted' : 'is-live'}" data-action="voice-mute" title="${tip}" aria-label="${tip}">
        ${voice.muted ? MIC_OFF_ICON : MIC_ICON}<span class="vb-text">${state}</span>
      </button>
      <button class="ghost-btn voice-leave" data-action="voice-leave" title="Leave voice chat" aria-label="Leave voice chat">${HANGUP_ICON}</button>
    </span>`;
}

// The square button next to your name that opens the camera.
function photoPickerHTML() {
  const src = picUrl(account.user?.username, account.user?.pic);
  const label = src ? 'Change your profile picture' : 'Add a profile picture (optional)';
  return `
    <button type="button" class="avatar-pick ${src ? 'has-photo' : ''}" data-action="camera"
            aria-label="${label}" title="${label}">
      ${src ? `<img src="${esc(src)}" alt=""><span class="pick-badge">${CAMERA_ICON}</span>` : `${CAMERA_ICON}<span>Photo</span>`}
    </button>`;
}

// ---------- cards ----------

function cardHTML(card, { tag = 'div', cls = '', attrs = '', badge = '' } = {}) {
  const extra = badge ? `<span class="badge">${badge}</span>` : '';
  if (card.r === 0) {
    return `<${tag} class="card joker ${cls}" ${attrs} aria-label="Joker">
      <span class="ix"><b>★</b></span><span class="face"><span>Joker</span></span><span class="ix br"><b>★</b></span>${extra}
    </${tag}>`;
  }
  const rank = rankLabel(card.r);
  const suit = SUIT_SYMBOL[card.s];
  const court = card.r > 10;
  const face = court ? `<span class="court"><em>${rank}</em><i>${suit}</i></span>` : suit;
  return `<${tag} class="card ${RED_SUITS.has(card.s) ? 'red' : ''} ${cls}" ${attrs} aria-label="${cardLabel(card)}">
    <span class="ix"><b>${rank}</b><i>${suit}</i></span><span class="face">${face}</span><span class="ix br"><b>${rank}</b><i>${suit}</i></span>${extra}
  </${tag}>`;
}

const backHTML = (cls = '') => `<div class="card back ${cls}" aria-hidden="true"></div>`;

// ---------- screens ----------

// Each game's own screens. Everything else (home, lobby, scores, standings) is shared.
const declareUI = {
  table: tableScreen,
  history: historySheet,
  result: declareResult,
  rules: rulesSheet,
  fan: () => `${backHTML('mini')}${cardHTML({ r: 1, s: 'S' }, { cls: 'mini' })}${cardHTML({ r: 0, s: 'X' }, { cls: 'mini' })}`,
};
const kit = {
  esc,
  ui,
  send,
  render,
  cardHTML,
  avatarHTML,
  playerName,
  joinNames,
  seatingOrder,
  voiceBadge,
  soundButtonHTML,
  sitOutLink,
  notDealtStatus,
  notDealtLine,
};
const gameUIs = {
  declare: declareUI,
  kachuful: kachufulUI(kit),
  kaaditiri: kaadiTiriUI(kit),
  penfight: penFightUI(kit),
};
const gameUI = (r) => gameUIs[r.game] ?? declareUI;
const lowWins = (r) => GAMES[r.game].lowWins !== false;

function render() {
  const kept = keptFields();
  document.getElementById('app').innerHTML = screen();
  // A game that keeps something between redraws (Pen Fight's desk) puts it back in.
  if (ui.room) gameUIs[ui.room.game]?.mounted?.();
  restoreFields(kept);
  voice.markSpeaking();
  drawGoogleButton();
  const focus = document.querySelector('[data-autofocus]');
  if (focus && !focus.value) focus.focus();
}

// Forms marked data-keep (on the admin page) keep what was typed, the file chosen and the cursor
// when the page is drawn again, say while a sound uploads.
const fieldKey = (el) => `${el.form.dataset.form}|${el.form.dataset.id ?? ''}|${el.name}`;

function keptFields() {
  return [...document.querySelectorAll('form[data-keep] [name]')].map((el) => ({
    key: fieldKey(el),
    value: el.value,
    files: el.type === 'file' ? el.files : null,
    focused: el === document.activeElement,
    start: el.type === 'file' ? null : el.selectionStart,
    end: el.type === 'file' ? null : el.selectionEnd,
  }));
}

function restoreFields(kept) {
  if (!kept.length) return;
  const now = new Map([...document.querySelectorAll('form[data-keep] [name]')].map((el) => [fieldKey(el), el]));
  for (const k of kept) {
    const el = now.get(k.key);
    if (!el) continue;
    if (el.type === 'file') {
      if (k.files?.length) el.files = k.files;
    } else {
      el.value = k.value;
    }
    if (k.focused) {
      el.focus();
      if (k.start != null) el.setSelectionRange?.(k.start, k.end);
    }
  }
}

function screen() {
  // Everyone signs in with Google first, and picks a username the first time.
  if (!account.loaded) return `<main class="center-screen"><div class="dots" aria-hidden="true"><i></i><i></i><i></i></div></main>`;
  if (!account.user) return signInScreen();
  if (!account.user.username) return usernameScreen();
  if (ui.page === 'profile') return profileScreen();
  if (ui.page === 'friends') return friendsScreen();
  if (ui.page === 'admin') return adminScreen();
  if (!ui.code) return homeScreen();
  if (ui.gone) return goneScreen();
  const r = ui.room;
  if (!r) return ui.waiting ? waitingScreen(ui.waiting) : loadingScreen();
  if (holding(r)) {
    // The last hand of the round, as it ended, before the result.
    const table = gameUI(r).table({ ...r, phase: 'playing', table: { ...r.finalTable, turn: null, playable: [] } });
    return `${topBar(r)}${connBanner()}<main class="room phase-playing holding game-${r.game}">
      <p class="hold-banner" role="status">Round ${r.result.no} over</p>${table}</main>${sheet(r)}`;
  }
  const body = { lobby: lobbyScreen, playing: gameUI(r).table, roundEnd: roundEndScreen, over: overScreen }[r.phase](r);
  return `${topBar(r)}${connBanner()}${joinRequests(r)}<main class="room phase-${r.phase} game-${r.game}">${body}</main>${sheet(r)}`;
}

const holding = (r) => r.phase === 'roundEnd' && !!r.finalTable && Date.now() < (ui.holdUntil ?? 0);

// The seconds left before the next round is dealt by itself, shown on the result screen.
setInterval(() => {
  const el = document.querySelector('[data-countdown]');
  if (!el || ui.autoDealAt == null) return;
  const left = Math.max(0, Math.ceil((ui.autoDealAt - Date.now()) / 1000));
  el.textContent = left ? `Next round in ${left}` : 'Dealing…';
}, 200);

function homeScreen() {
  // ?games=all also shows the games still being tested (see games.js).
  const list = new URLSearchParams(location.search).get('games') === 'all' ? ALL_GAMES : GAME_LIST;
  const games = list.map(
    (g, i) => `
    <label class="game-tile">
      <input type="radio" name="game" value="${g.id}" ${g.id === DEFAULT_GAME || i === 0 ? 'checked' : ''}>
      <span class="game-tile-body">
        <span class="game-fan" aria-hidden="true">${(gameUIs[g.id] ?? declareUI).fan()}</span>
        <span><strong>${esc(g.name)}</strong><span class="muted">${esc(g.tagline)}</span></span>
      </span>
    </label>`,
  ).join('');

  // You play under your username. The button opens your profile.
  const who = `
      <div class="field">
        <span class="label">Playing as</span>
        <div class="id-row">
          ${photoPickerHTML()}
          <button class="me-chip" type="button" data-action="profile">
            <strong>${esc(account.user.username)}</strong><span class="muted small">Your profile and past games ›</span>
          </button>
          <button class="friends-chip" type="button" data-action="friends" title="Friends">
            ${FRIENDS_ICON}<span>Friends</span>${requestsBadge()}
          </button>
        </div>
      </div>`;

  return `
  <main class="home">
    <div class="home-inner">
      <header class="hero">
        <h1 class="logo">Cardroom</h1>
        <p class="muted">Card games and Pen Fight with friends. Make a room, share the link, play.</p>
      </header>

      ${who}

      <form data-form="create" class="stack">
        <span class="label">Choose a game</span>
        <div class="game-list">${games}</div>
        <button class="btn primary wide" type="submit">Create a room</button>
      </form>

      <div class="divider"><span>or join a friend</span></div>

      <form data-form="join" class="join-row">
        <input name="code" maxlength="5" placeholder="Room code" autocapitalize="characters" autocomplete="off" spellcheck="false" aria-label="Room code">
        <button class="btn" type="submit">Join</button>
      </form>
      ${account.admin ? `<button class="link admin-link" data-action="admin">Admin</button>` : ''}
    </div>
  </main>`;
}

// The first page: everyone signs in with Google to play. On your own computer there is also a
// test sign-in (DEV_LOGIN=1 in .dev.vars).
function signInScreen() {
  const dev = account.dev
    ? `<form data-form="dev-signin" class="dev-signin">
         <input name="dev" maxlength="20" placeholder="test account, e.g. asha" aria-label="Test account name" autocomplete="off">
         <button class="btn" type="submit">Test sign-in</button>
       </form>`
    : '';
  const google = account.google
    ? `<div id="gsi-btn" class="gsi-btn"></div>`
    : account.dev
      ? ''
      : `<p class="muted">Sign-in isn't set up on this site yet.</p>`;
  return `
  <main class="center-screen">
    <div class="card-panel narrow center signin-panel">
      <span class="game-fan" aria-hidden="true">${gameUIs.kaaditiri.fan()}</span>
      <h1 class="logo">Cardroom</h1>
      <p class="muted">Card games and Pen Fight with friends. Make a room, share the link, play.</p>
      ${ui.code ? `<p class="signin-room">Sign in to join room <strong>${esc(ui.code)}</strong></p>` : ''}
      ${google}
      ${dev}
      <p class="muted small">Sign in with Google to play. Your games and scores are saved to your profile.
        You'll pick a username next. Cardroom keeps your Google account id and email address (only the site's admin sees it), not your name or picture.</p>
    </div>
  </main>`;
}

function usernameScreen() {
  const suggestion = store.name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 20);
  return `
  <main class="center-screen">
    <form data-form="username" class="card-panel narrow">
      <p class="eyebrow">Welcome to Cardroom</p>
      <h2>Pick your username</h2>
      <p class="muted small">It's your name at every table and on your profile: 3 to 20 letters, numbers or _.
        <strong>You can't change it later.</strong></p>
      <input name="username" maxlength="20" autocomplete="username" autocapitalize="off" spellcheck="false"
             placeholder="e.g. asha_k" aria-label="Username" value="${esc(suggestion.length >= 3 ? suggestion : '')}" data-autofocus>
      <button class="btn primary wide" type="submit">Save username</button>
      <button class="link" type="button" data-action="signout">Sign out</button>
    </form>
  </main>`;
}

// ----- profile -----

const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

function when(ms) {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}

const FRIENDS_ICON = `<svg class="v-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 11.5a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5Zm7.5 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 19c0-3 2.9-5.5 6.5-5.5s6.5 2.5 6.5 5.5c0 .55-.45 1-1 1h-11c-.55 0-1-.45-1-1Zm14.5 1c.08-.3.12-.64.12-1 0-1.9-.8-3.6-2.1-4.85.5-.1 1-.15 1.48-.15 3.04 0 5.5 2.1 5.5 4.75 0 .7-.56 1.25-1.25 1.25H17Z"/></svg>`;

// How many friend requests are waiting for you, as a small number.
function requestsBadge() {
  const n = account.friends?.incoming.length ?? 0;
  return n ? `<span class="count-badge" title="${n} friend request${n === 1 ? '' : 's'}">${n}</span>` : '';
}

const monthYear = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const shortDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// Totals, then each game: played, won, best and average final score.
function statsHTML(p) {
  const sum = (k) => p.stats.reduce((n, s) => n + s[k], 0);
  const played = sum('played');
  const won = sum('won');
  const finished = sum('finished');
  const games = p.stats
    .map((s) => {
      const bits = [`${s.played} played`, `${s.won} won`];
      if (s.best != null) bits.push(`best ${s.best}`);
      bits.push(`avg ${s.average}`);
      return `<div class="stat"><strong>${esc(GAMES[s.game]?.name ?? s.game)}</strong><span class="muted small">${bits.join(' · ')}</span></div>`;
    })
    .join('');
  return `
    <div class="stat-row">
      <div class="stat"><strong>${played}</strong><span class="muted small">game${played === 1 ? '' : 's'}</span></div>
      <div class="stat"><strong>${won}</strong><span class="muted small">win${won === 1 ? '' : 's'}</span></div>
      <div class="stat" title="Wins out of the games the host ended"><strong>${finished ? `${Math.round((100 * won) / finished)}%` : '–'}</strong><span class="muted small">win rate</span></div>
      ${games}
    </div>`;
}

// Your profile, or a friend's (ui.user): stats and past games.
function profileScreen() {
  const mine = !ui.user;
  const p = account.profile?.of === ui.user ? account.profile : null;
  const name = mine ? account.user.username : (p?.user.username ?? ui.user);
  const bar = `
  <header class="bar">
    <div class="bar-left"><button class="brand" data-action="home" title="Home">Cardroom</button></div>
    <nav class="bar-right">${
      mine
        ? `${account.admin ? '<button class="ghost-btn" data-action="admin">Admin</button>' : ''}
           <button class="ghost-btn" data-action="friends">Friends${requestsBadge()}</button>
           <button class="ghost-btn" data-action="signout">Sign out</button>`
        : `<button class="ghost-btn" data-action="friends">‹ Friends</button>`
    }</nav>
  </header>`;

  if (!mine && account.profileError) {
    return `${bar}
    <main class="profile">
      <div class="card-panel center">
        <h2>${esc(account.profileError)}</h2>
        <p class="muted small">Once you and ${esc(ui.user)} are friends, you can see each other's games and stats.</p>
        ${friendButton(ui.user)}
        <button class="link" data-action="friends">Back to friends</button>
      </div>
    </main>`;
  }

  const pic = mine ? account.user.pic : p?.user.pic;
  const avatar = mine
    ? `<button class="avatar-btn" data-action="camera" aria-label="Change your profile picture" title="Change your profile picture">
         ${personAvatar(name, pic, 'xl')}<span class="pick-badge">${CAMERA_ICON}</span>
       </button>`
    : personAvatar(name, pic, 'xl');
  const about = [
    mine ? 'Signed in with Google' : 'Your friend',
    p?.user.created && `playing since ${monthYear(p.user.created)}`,
    p && `${p.user.friends} friend${p.user.friends === 1 ? '' : 's'}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const games = (p?.games ?? [])
    .map((g) => {
      const others = g.players
        .map((pl) => `<span class="${pl.you ? 'you' : ''}">${esc(pl.name)}${pl.viewer ? ' (you)' : ''} <b>${pl.score}</b></span>`)
        .join('');
      const first = g.place === 1 && g.finished;
      return `
      <li class="past ${first ? 'won' : ''}">
        <div class="past-top">
          <strong>${esc(GAMES[g.game]?.name ?? g.game)}</strong>
          <span class="muted small">${when(g.ended)} · ${g.rounds} round${g.rounds === 1 ? '' : 's'}</span>
        </div>
        <div class="past-me">
          <span class="place-badge ${first ? 'first' : ''}">${ordinal(g.place)}</span>
          <span>of ${g.players.length} · <strong>${g.score}</strong> points</span>
          ${g.finished ? '' : `<span class="tag bad" title="The game stopped before the host ended it">not finished</span>`}
        </div>
        <div class="past-players">${others}</div>
      </li>`;
    })
    .join('');

  const list = !p
    ? `<div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>`
    : games
      ? `<ol class="past-games">${games}</ol>
         ${p.more ? `<button class="btn" data-action="more-games" ${account.busy ? 'disabled' : ''}>${account.busy ? 'Loading…' : 'Show more'}</button>` : ''}`
      : `<p class="muted">${mine ? 'No games yet. Your games show up here when the host ends them.' : 'No games yet.'}</p>`;

  return `${bar}
  <main class="profile">
    <section class="profile-head">
      ${avatar}
      <div>
        <h1>${esc(name)}</h1>
        <p class="muted small">${about}</p>
      </div>
    </section>
    ${p ? statsHTML(p) : ''}
    <h2>Past games</h2>
    ${list}
    ${!mine && p ? `<button class="link danger-link" data-action="friend" data-do="remove" data-name="${esc(name)}">Remove ${esc(name)} as a friend</button>` : ''}
  </main>`;
}

// ----- friends -----

function friendsScreen() {
  const f = account.friends;
  const bar = `
  <header class="bar">
    <div class="bar-left"><button class="brand" data-action="home" title="Home">Cardroom</button></div>
    <nav class="bar-right"><button class="ghost-btn" data-action="profile">Your profile</button></nav>
  </header>`;
  const btn = (what, label, name, cls = '') =>
    `<button class="btn sm ${cls}" data-action="friend" data-do="${what}" data-name="${esc(name)}">${label}</button>`;
  // One person: their picture and name (for friends, a button to their profile), then buttons.
  const row = (x, note, buttons = '', open = false) => {
    const who = `${personAvatar(x.username, x.pic)}<span class="grow person-name"><strong>${esc(x.username)}</strong><span class="muted small">${note}</span></span>`;
    const main = open
      ? `<button class="person-main" data-action="open-profile" data-name="${esc(x.username)}">${who}<span class="muted" aria-hidden="true">›</span></button>`
      : `<div class="person-main">${who}</div>`;
    return `<li class="person">${main}${buttons}</li>`;
  };

  const incoming = f?.incoming.length
    ? `<h2>Friend requests</h2>
       <ul class="people">${f.incoming
         .map((x) => row(x, `asked ${shortDate(x.at)}`, btn('decline', 'Decline', x.username) + btn('accept', 'Accept', x.username, 'primary')))
         .join('')}</ul>`
    : '';
  const friends = !f
    ? `<div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>`
    : f.friends.length
      ? `<ul class="people">${f.friends.map((x) => row(x, `friends since ${shortDate(x.at)}`, '', true)).join('')}</ul>`
      : `<p class="muted">No friends yet. Add someone by their username, or tap <strong>+ Friend</strong> beside a player at your table.</p>`;
  const outgoing = f?.outgoing.length
    ? `<h2>Waiting for an answer</h2>
       <ul class="people">${f.outgoing.map((x) => row(x, `sent ${shortDate(x.at)}`, btn('cancel', 'Cancel', x.username))).join('')}</ul>`
    : '';

  return `${bar}
  <main class="profile friends-page">
    <h1>Friends</h1>
    <form data-form="add-friend" class="join-row">
      <input name="username" maxlength="20" placeholder="Their username" autocapitalize="off" autocomplete="off" spellcheck="false" aria-label="Your friend's username">
      <button class="btn primary" type="submit">Add friend</button>
    </form>
    <p class="muted small">Friends can see each other's stats and past games. They'll see your request next time they open Cardroom.</p>
    ${incoming}
    <h2>Your friends${f ? ` <span class="muted">${f.friends.length}</span>` : ''}</h2>
    ${friends}
    ${outgoing}
  </main>`;
}

// ----- the admin page (only for the usernames in ADMINS; see wrangler.toml) -----

// How long something took: "under a minute", "25 min", "2 h 5 min".
function duration(ms) {
  const min = Math.round((ms ?? 0) / 60000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return `${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

// "just now", "12 min ago", "3 h ago", or the date and time.
function ago(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return when(ms);
}

// From when to when: "9 Dec, 7:42 PM – 9:15 PM".
function span(from, to) {
  const sameDay = new Date(from).toDateString() === new Date(to).toDateString();
  return `${when(from)} – ${sameDay ? clock(to) : when(to)}`;
}

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const gameName = (id) => GAMES[id]?.name ?? id;

// How far a game in an open room has got.
function roomPhase(live) {
  if (!live) return 'Could not reach this room';
  const round = live.rounds ? `Round ${live.roundNo} of ${live.rounds}` : `Round ${live.roundNo}`;
  return { lobby: 'In the lobby', playing: round, roundEnd: `${round} done`, over: 'Final scores' }[live.phase] ?? live.phase;
}

const CLOSED_WHY = {
  idle: 'closed itself (nothing happening)',
  admin: 'closed from this page',
  gone: 'no longer there',
};

const ADMIN_TABS = [
  ['overview', 'Overview'],
  ['users', 'Users'],
  ['friends', 'Friends'],
  ['activity', 'Activity'],
  ['rooms', 'Rooms'],
  ['sounds', 'Sounds'],
];

function adminScreen() {
  const bar = `
  <header class="bar">
    <div class="bar-left"><button class="brand" data-action="home" title="Home">Cardroom</button><span class="bar-game">Admin</span></div>
    <nav class="bar-right">
      <button class="ghost-btn" data-action="admin-refresh" ${admin.busy ? 'disabled' : ''}>${admin.busy ? 'Loading…' : 'Refresh'}</button>
      <button class="ghost-btn" data-action="profile">Your profile</button>
    </nav>
  </header>`;
  const d = admin.data;
  if (!d) {
    return `${bar}<main class="profile admin">${
      admin.error ? `<div class="card-panel center"><h2>${esc(admin.error)}</h2></div>` : `<div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>`
    }</main>`;
  }
  const tabs = `
    <nav class="admin-tabs" role="tablist" aria-label="Admin sections">${ADMIN_TABS.map(
      ([id, label]) =>
        `<button role="tab" class="admin-tab ${admin.tab === id ? 'on' : ''}" aria-selected="${admin.tab === id}" data-action="admin-tab" data-tab="${id}">${label}</button>`,
    ).join('')}</nav>`;
  const body = {
    overview: adminOverviewTab,
    users: adminUsersTab,
    friends: adminFriendsTab,
    activity: adminActivityTab,
    rooms: adminRoomsTab,
    sounds: adminSoundsTab,
  }[admin.tab](d);
  return `${bar}
  <main class="profile admin admin-${admin.tab}">
    <div class="admin-head">
      <h1>Admin</h1>
      <span class="muted small">Updated ${clock(d.now)}</span>
    </div>
    ${tabs}
    ${body}
  </main>`;
}

const loadingDots = `<div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>`;

// ----- Overview: totals, rooms open now, recent visits, games -----

function adminOverviewTab(d) {
  const t = d.totals;
  const online = d.openRooms.reduce((n, r) => n + (r.live?.players.filter((p) => p.online).length ?? 0), 0);
  const tile = (value, label, note = '') =>
    `<div class="stat"><strong>${value}</strong><span class="muted small">${label}</span>${note ? `<span class="muted small">${note}</span>` : ''}</div>`;
  const tiles = `
    <div class="stat-row admin-tiles">
      ${tile(t.profiles, 'profiles', [t.profilesWeek && `+${t.profilesWeek} this week`, t.noUsername && `${t.noUsername} without a username`].filter(Boolean).join(' · '))}
      ${tile(d.openRooms.length, 'rooms open now', `${plural(online, 'person', 'people')} online in them`)}
      ${tile(t.rooms, 'rooms made', t.roomsWeek ? `+${t.roomsWeek} this week` : '')}
      ${tile(t.games, 'games played', `${t.gamesFinished} finished${t.gamesWeek ? ` · +${t.gamesWeek} this week` : ''}`)}
      ${tile(t.seenDay, 'on the site today', `${t.seenWeek} this week`)}
      ${tile(t.friendships, plural(t.friendships, 'friendship').replace(/^\d+ /, ''), t.requests ? `${plural(t.requests, 'request')} waiting` : '')}
    </div>`;

  // Rooms open now: who is in each, how far the game is, and a button to close it.
  const openRooms = d.openRooms.length
    ? `<ul class="admin-list">${d.openRooms
        .map((r) => {
          const live = r.live;
          const players = (live?.players ?? [])
            .map(
              (p) => `<span class="admin-player${p.online ? '' : ' away'}" title="${p.online ? 'Online' : 'Not connected'}">
                ${personAvatar(p.name, p.pic, 'sm')}
                <span>${esc(p.name)}${p.host ? ' <span class="muted small">host</span>' : ''}${p.out ? ' <span class="muted small">sitting out</span>' : ''}</span>
                ${live.phase === 'lobby' ? '' : `<b>${p.score}</b>`}
              </span>`,
            )
            .join('');
          const facts = [
            `made by ${esc(r.host ?? 'someone')}`,
            `open since ${clock(r.created)}`,
            live?.active && `last move ${ago(live.active)}`,
            live?.voice && `${live.voice} in voice`,
          ].filter(Boolean);
          return `
          <li class="admin-room">
            <div class="admin-room-top">
              <strong class="room-code">${esc(r.code)}</strong>
              <span>${esc(gameName(r.game))} · ${roomPhase(live)}</span>
              ${closeRoomButton(r.code)}
            </div>
            <p class="muted small">${facts.join(' · ')}</p>
            ${players ? `<div class="admin-players">${players}</div>` : `<p class="muted small">Nobody is in it.</p>`}
            ${live?.waiting.length ? `<p class="muted small">Asking to join: ${live.waiting.map(esc).join(', ')}</p>` : ''}
          </li>`;
        })
        .join('')}</ul>`
    : `<p class="muted">No rooms are open.</p>`;

  // Who came, when, and for how long.
  const visits = d.visits.length
    ? `<ul class="people">${d.visits
        .map(
          (v) => `<li class="person"><div class="person-main">${personAvatar(v.username ?? '?', v.pic)}
            <span class="grow person-name"><strong>${esc(v.username ?? 'No username yet')}</strong>
            <span class="muted small">${span(v.start, v.last)} · ${duration(v.last - v.start)}</span></span></div></li>`,
        )
        .join('')}</ul>`
    : `<p class="muted">Nobody yet.</p>`;

  const games = d.byGame.length
    ? `<ul class="people">${d.byGame
        .map(
          (g) => `<li class="person"><span class="grow person-name"><strong>${esc(gameName(g.game))}</strong>
            <span class="muted small">${plural(g.rooms, 'room')} made · ${plural(g.games, 'game')} played (${g.finished} finished)${g.ms > 0 ? ` · ${duration(g.ms)} of play` : ''}</span></span></li>`,
        )
        .join('')}</ul>`
    : `<p class="muted">No games yet.</p>`;

  return `
    ${tiles}
    <h2>Rooms open now</h2>
    ${openRooms}
    <h2>Recent visits</h2>
    <p class="muted small admin-note">A visit runs from opening the site until last seen there (playing counts), with gaps under 30 minutes.</p>
    ${visits}
    <h2>Games</h2>
    ${games}`;
}

function closeRoomButton(code) {
  const closing = admin.closing === code;
  return `<button class="btn sm danger" data-action="admin-close" data-code="${esc(code)}" ${closing ? 'disabled' : ''}>${closing ? 'Closing…' : 'Close room'}</button>`;
}

// ----- Users: everyone, with their email address; rename someone -----

function adminUsersTab(d) {
  if (!d.people.length) return `<p class="muted">Nobody has signed in yet.</p>`;
  const rows = d.people
    .map((p) => {
      const editing = admin.renaming === p.id;
      const open = admin.open === p.id;
      const name = editing
        ? `<form data-form="admin-rename" data-id="${p.id}" class="admin-rename" data-keep>
             <input name="username" value="${esc(p.username ?? '')}" maxlength="20" autocapitalize="off" autocomplete="off" spellcheck="false" aria-label="New username for ${esc(p.username ?? 'this person')}">
             <button class="btn sm primary" type="submit">Save</button>
             <button class="btn sm" type="button" data-action="admin-rename-cancel">Cancel</button>
           </form>`
        : `<span class="admin-user">${personAvatar(p.username ?? '?', p.pic, 'sm')}<strong>${p.username ? esc(p.username) : '<span class="muted">no username yet</span>'}</strong></span>`;
      return `
      <tr class="${open ? 'open' : ''}">
        <td>${name}</td>
        <td class="admin-email">${p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : '<span class="muted">not known yet</span>'}</td>
        <td>${shortDate(p.created)}</td>
        <td>${p.seen ? ago(p.seen) : '<span class="muted">–</span>'}</td>
        <td class="num">${p.signedIn ?? 0}</td>
        <td class="num">${p.games}</td>
        <td class="num">${p.friends}</td>
        <td class="admin-row-actions">
          ${editing ? '' : `<button class="btn sm" data-action="admin-rename" data-id="${p.id}">Rename</button>`}
          <button class="btn sm" data-action="admin-activity-of" data-id="${p.id}">Activity</button>
          <button class="btn sm" data-action="admin-person" data-id="${p.id}" aria-expanded="${open}">${open ? 'Hide' : 'Details'}</button>
        </td>
      </tr>
      ${open ? `<tr class="admin-detail-row"><td colspan="8">${adminPersonDetail(admin.people[p.id])}</td></tr>` : ''}`;
    })
    .join('');
  return `
    <p class="muted small">${plural(d.people.length, 'person', 'people')}, most recently seen first. Email addresses are the Google account's, kept from each person's next sign-in. Signed in: on how many devices now.</p>
    <div class="table-wrap">
      <table class="admin-table">
        <thead><tr><th>Username</th><th>Email</th><th>Joined</th><th>Last seen</th><th class="num">Signed in</th><th class="num">Games</th><th class="num">Friends</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function adminPersonDetail(x) {
  if (!x) return `<div class="admin-detail">${loadingDots}</div>`;
  if (x.error) return `<div class="admin-detail"><p class="muted">${esc(x.error)}</p></div>`;
  const signIns = x.signIns.length
    ? x.signIns.map((at) => `<li>${when(at)}</li>`).join('')
    : `<li class="muted">Not signed in anywhere right now.</li>`;
  const visits = x.visits.length
    ? x.visits.map((v) => `<li>${span(v.start, v.last)} <span class="muted">· ${duration(v.last - v.start)}</span></li>`).join('')
    : `<li class="muted">No visits since visits were recorded.</li>`;
  const p = x.profile;
  const games = (p?.games ?? [])
    .slice(0, 10)
    .map(
      (g) => `<li>${esc(gameName(g.game))} · ${when(g.ended)} · ${ordinal(g.place)} of ${g.players.length}, ${g.score} points${g.finished ? '' : ' <span class="muted">(not finished)</span>'}</li>`,
    )
    .join('');
  return `
  <div class="admin-detail">
    ${p?.stats.length ? statsHTML(p) : ''}
    <div class="admin-cols">
      <div><h3>Signed in on ${plural(x.signIns.length, 'device')}</h3><ul class="admin-lines">${signIns}</ul></div>
      <div><h3>Visits</h3><ul class="admin-lines">${visits}</ul></div>
    </div>
    ${games ? `<h3>Latest games</h3><ul class="admin-lines">${games}</ul>` : ''}
  </div>`;
}

// ----- Friends: everyone against everyone. 0 not friends, 1 friends, 2 a request is waiting -----

const MATRIX_MAX = 200;

function friendMatrix(d) {
  const users = d.people
    .filter((p) => p.username)
    .map((p) => p.username)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .slice(0, MATRIX_MAX);
  const pair = (a, b) => `${a}\n${b}`;
  const value = new Map();
  const sentBy = new Map();
  for (const f of d.friends) {
    value.set(pair(f.a, f.b), 1);
    value.set(pair(f.b, f.a), 1);
  }
  for (const r of d.requests) {
    value.set(pair(r.from, r.to), 2);
    value.set(pair(r.to, r.from), 2);
    sentBy.set(pair(r.from, r.to), r.from);
    sentBy.set(pair(r.to, r.from), r.from);
  }
  return {
    users,
    at: (a, b) => (a === b ? null : value.get(pair(a, b)) ?? 0),
    sender: (a, b) => sentBy.get(pair(a, b)),
    cut: d.people.filter((p) => p.username).length > users.length,
  };
}

function adminFriendsTab(d) {
  const m = friendMatrix(d);
  if (m.users.length < 2) return `<p class="muted">The table needs at least two people with usernames.</p>`;
  const head = m.users.map((u) => `<th class="vert" scope="col"><span>${esc(u)}</span></th>`).join('');
  const rows = m.users
    .map((a) => {
      const cells = m.users
        .map((b) => {
          const v = m.at(a, b);
          if (v == null) return `<td class="self" title="${esc(a)}">–</td>`;
          const title =
            v === 1 ? `${a} and ${b} are friends` : v === 2 ? `${m.sender(a, b)} sent ${m.sender(a, b) === a ? b : a} a friend request` : `${a} and ${b} are not friends`;
          return `<td class="m${v}" title="${esc(title)}">${v}</td>`;
        })
        .join('');
      return `<tr><th scope="row">${esc(a)}</th>${cells}</tr>`;
    })
    .join('');
  return `
    <p class="muted small"><b>0</b> not friends · <b>1</b> friends · <b>2</b> a friend request is waiting (point at a 2 to see who sent it).
      ${plural(d.totals.friendships, 'friendship')}, ${plural(d.totals.requests, 'request')} waiting.${m.cut ? ` Showing the first ${MATRIX_MAX} people.` : ''}</p>
    <p><button class="btn sm" data-action="admin-friends-csv">Copy as CSV</button></p>
    <div class="table-wrap matrix-wrap">
      <table class="matrix">
        <thead><tr><th class="corner"></th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function friendsCsv(d) {
  const m = friendMatrix(d);
  const cell = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [['', ...m.users].map(cell).join(',')];
  for (const a of m.users) lines.push([cell(a), ...m.users.map((b) => m.at(a, b) ?? '')].join(','));
  return lines.join('\n');
}

// ----- Activity: sign-ins and everything that happened -----

// One event, in words.
function eventText(e) {
  const x = e.detail ?? {};
  const room = e.room ? `room ${e.room}` : 'a room';
  const other = e.other ?? 'someone';
  switch (e.kind) {
    case 'signin':
      return `signed in${x.device ? ` on ${x.device}` : ''}${x.new ? ' for the first time' : ''}`;
    case 'signout':
      return 'signed out';
    case 'username':
      return `picked the username ${x.name}`;
    case 'picture':
      return x.removed ? 'removed their picture' : 'changed their picture';
    case 'friend':
      if (x.status === 'friends') return `became friends with ${other}`;
      if (x.status === 'sent') return `sent ${other} a friend request`;
      if (x.status === 'declined') return `said no to ${other}'s friend request`;
      if (x.status === 'cancelled') return `took back their friend request to ${other}`;
      if (x.status === 'removed') return `removed ${other} as a friend`;
      return `${x.action} ${other}`;
    case 'rename':
      return `was renamed from ${x.from ?? '(none)'} to ${x.to} by ${other}`;
    case 'room-open':
      return `made ${room} (${gameName(x.game)})`;
    case 'room-close':
      return x.reason === 'admin' ? `closed ${room}` : `${room} ${CLOSED_WHY[x.reason] ?? 'closed'}`;
    case 'join':
      return `joined ${room}`;
    case 'ask':
      return `asked to join ${room} (game already started)`;
    case 'admit':
      return `was let into ${room} by ${other}${x.reset ? ', scores back to 0' : ''}`;
    case 'deny':
      return `wasn't let into ${room} (${other} said not now)`;
    case 'removed':
      return `was removed from ${room} by ${other}`;
    case 'leave':
      return `left ${room}`;
    case 'sit-out':
      return `sat out in ${room}`;
    case 'deal-in':
      return `asked to be dealt back in, ${room}`;
    case 'host':
      return x.why === 'sat-out' ? `became the host of ${room} (${other} sat out)` : `was made the host of ${room} by ${other}`;
    case 'game-start':
      return `started a game in ${room}${x.players ? ` with ${joinNames(x.players)}` : ''}`;
    case 'game-end':
      return `ended the game in ${room} after ${plural(x.rounds ?? 0, 'round')}`;
    case 'new-game':
      return `started a new game in ${room}`;
    case 'game-saved':
      return `${gameName(x.game)} game saved from ${room}: ${plural(x.rounds ?? 0, 'round')}${x.ms ? `, ${duration(x.ms)}` : ''}${x.finished ? '' : ', not finished'}`;
    case 'sound-add':
      return `added the sound ${x.name}`;
    case 'sound-remove':
      return `removed the sound ${x.name}`;
    default:
      return e.kind;
  }
}

// Who an event is about (blank for things nobody did, like a room closing itself).
const eventWho = (e) => e.user ?? e.detail?.name ?? '';

function adminActivityTab(d) {
  const a = admin.activity;
  const people = d.people.filter((p) => p.username);
  const filter = `
    <div class="admin-filter">
      <label class="muted small" for="activity-user">Show</label>
      <select id="activity-user" data-change="admin-activity-user">
        <option value="">Everyone</option>
        ${people.map((p) => `<option value="${p.id}" ${p.id === admin.activityUser ? 'selected' : ''}>${esc(p.username)}</option>`).join('')}
      </select>
    </div>`;
  if (!a) return `${filter}${loadingDots}`;
  const SHOWN = 20;
  const sessionRows = admin.allSessions ? a.sessions ?? [] : (a.sessions ?? []).slice(0, SHOWN);
  const sessions = a.sessions?.length
    ? `<div class="table-wrap"><table class="admin-table">
        <thead><tr><th>Who</th><th>Device</th><th>Signed in</th><th>Last used</th><th>Now</th></tr></thead>
        <tbody>${sessionRows
          .map(
            (s) => `<tr>
              <td><strong>${esc(s.username ?? '–')}</strong></td>
              <td>${esc(s.device ?? 'not known')}</td>
              <td>${when(s.created)}</td>
              <td>${s.seen ? ago(s.seen) : '<span class="muted">–</span>'}</td>
              <td>${s.active ? '<span class="tag">signed in</span>' : `<span class="muted">signed out ${ago(s.ended)}</span>`}</td>
            </tr>`,
          )
          .join('')}</tbody></table></div>
        ${a.sessions.length > SHOWN && !admin.allSessions ? `<p class="center"><button class="btn sm" data-action="admin-all-sessions">All ${a.sessions.length}${a.sessions.length >= 200 ? '+' : ''} sign-ins</button></p>` : ''}`
    : `<p class="muted">No sign-ins yet.</p>`;
  const events = a.events.length
    ? `<div class="table-wrap"><table class="admin-table admin-events">
        <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
        <tbody>${a.events
          .map(
            (e) => `<tr>
              <td title="${esc(new Date(e.at).toLocaleString())}">${when(e.at)}</td>
              <td><strong>${esc(eventWho(e))}</strong></td>
              <td class="wrap">${esc(eventText(e))}</td>
            </tr>`,
          )
          .join('')}</tbody></table></div>
        ${a.more ? `<p class="center"><button class="btn sm" data-action="admin-activity-more" ${admin.activityBusy ? 'disabled' : ''}>${admin.activityBusy ? 'Loading…' : 'Older'}</button></p>` : ''}`
    : `<p class="muted">Nothing yet.</p>`;
  return `
    ${filter}
    <h2>Sign-ins</h2>
    <p class="muted small admin-note">Each device someone signed in on (kept until the sign-in would have run out, 180 days), newest first. The device is the browser and system the browser reports; no IP addresses or locations are kept.</p>
    ${a.sessions ? sessions : ''}
    <h2>What happened</h2>
    <p class="muted small admin-note">Newest first. Kept for 180 days. Things before this log was added aren't in it.</p>
    ${events}`;
}

// ----- Rooms: every room made, and what happened in each -----

function adminRoomsTab() {
  const list = admin.rooms;
  if (!list) return loadingDots;
  if (!list.rooms.length) return `<p class="muted">No rooms yet.</p>`;
  const rows = list.rooms
    .map((r) => {
      const open = admin.roomOpen === r.id;
      return `
      <tr class="clickable ${open ? 'open' : ''}" data-action="admin-room" data-id="${r.id}" aria-expanded="${open}">
        <td><strong class="room-code">${esc(r.code)}</strong></td>
        <td>${esc(gameName(r.game))}</td>
        <td>${esc(r.host ?? '–')}</td>
        <td>${when(r.created)}</td>
        <td>${r.closed ? `${when(r.closed)} <span class="muted small">· ${esc(CLOSED_WHY[r.reason] ?? r.reason ?? '')}</span>` : '<span class="tag">open</span>'}</td>
        <td class="num">${r.people}</td>
        <td class="num">${r.games}</td>
        <td class="muted" aria-hidden="true">${open ? '▾' : '›'}</td>
      </tr>
      ${open ? `<tr class="admin-detail-row"><td colspan="8">${adminRoomDetail(admin.roomDetail[r.id], r)}</td></tr>` : ''}`;
    })
    .join('');
  return `
    <p class="muted small">Every room made, newest first. Tap one for its history. People: everyone who sat down in it since this log was added.</p>
    <div class="table-wrap">
      <table class="admin-table admin-rooms">
        <thead><tr><th>Room</th><th>Game</th><th>Made by</th><th>Opened</th><th>Closed</th><th class="num">People</th><th class="num">Games</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${list.more ? `<p class="center"><button class="btn sm" data-action="admin-rooms-more" ${admin.roomsBusy ? 'disabled' : ''}>${admin.roomsBusy ? 'Loading…' : 'Older'}</button></p>` : ''}`;
}

function adminRoomDetail(x, r) {
  if (!x) return `<div class="admin-detail">${loadingDots}</div>`;
  if (x.error) return `<div class="admin-detail"><p class="muted">${esc(x.error)}</p></div>`;
  const timeline = x.events.length
    ? `<ol class="timeline">${x.events
        .map((e) => `<li><span class="muted">${clock(e.at)}</span> ${e.user || e.detail?.name ? `<strong>${esc(eventWho(e))}</strong> ` : ''}${esc(eventText(e))}</li>`)
        .join('')}</ol>`
    : `<p class="muted small">Nothing was logged for this room (it may be from before the log was added).</p>`;
  const games = x.games.length
    ? x.games
        .map(
          (g) => `<li><strong>${esc(gameName(g.game))}</strong> · ${clock(g.ended)} · ${plural(g.rounds, 'round')}${g.ms ? ` · ${duration(g.ms)}` : ''}${g.finished ? '' : ' <span class="muted">(not finished)</span>'}<br>
            <span class="muted small">${g.players.map((p) => `${ordinal(p.place)} ${esc(p.name)} ${p.score}`).join(' · ')}</span></li>`,
        )
        .join('')
    : '<li class="muted">No games saved.</li>';
  return `
  <div class="admin-detail">
    ${r.closed ? '' : `<p>${closeRoomButton(r.code)}</p>`}
    <div class="admin-cols">
      <div><h3>What happened</h3>${timeline}</div>
      <div><h3>Games</h3><ul class="admin-lines">${games}</ul></div>
    </div>
  </div>`;
}

// ----- Sounds: the soundboard -----

function adminSoundsTab() {
  const sounds = board.sounds;
  if (!sounds) return loadingDots;
  const kb = (bytes) => `${Math.max(1, Math.round(bytes / 1000))} KB`;
  const list = sounds.length
    ? `<ul class="admin-sounds">${sounds
        .map(
          (s) => `<li>
            <span class="board-emoji" aria-hidden="true">${esc(s.emoji ?? '🔊')}</span>
            <span class="grow"><strong>${esc(s.name)}</strong> <span class="muted small">${kb(s.size)} · added ${shortDate(s.ver)}</span></span>
            <button class="btn sm" data-action="admin-sound-play" data-id="${s.id}">Play</button>
            <button class="btn sm danger" data-action="admin-sound-remove" data-id="${s.id}">Remove</button>
          </li>`,
        )
        .join('')}</ul>`
    : `<p class="muted">No sounds yet.</p>`;
  return `
    <p class="muted small">Sounds anyone in a room can play from the soundboard (the ♪ button at the top of a room). Everyone in the room hears it on their own device, even if they're not in voice chat.</p>
    <form data-form="admin-sound" class="admin-sound-form" data-keep>
      <input name="emoji" maxlength="8" placeholder="🎺" aria-label="Emoji for the button (optional)" class="emoji-input" autocomplete="off">
      <input name="name" maxlength="24" placeholder="Name, like Airhorn" aria-label="Sound name" required autocomplete="off">
      <input type="file" name="file" accept=".mp3,audio/mpeg" aria-label="MP3 file" required>
      <button class="btn primary" type="submit" ${admin.uploading ? 'disabled' : ''}>${admin.uploading ? 'Adding…' : 'Add sound'}</button>
    </form>
    <p class="muted small">MP3 files up to ${kb(board.maxBytes ?? 400000)} (about 25 seconds). ${sounds.length} of ${board.max ?? '?'} sounds.</p>
    ${list}`;
}

// ----- asking to join a game that has started -----

function waitingScreen(w) {
  const game = GAMES[w.game];
  return `
  <main class="center-screen">
    <div class="card-panel narrow center">
      <p class="eyebrow">${esc(game?.name ?? 'Cardroom')} · room ${esc(w.code)}</p>
      <h2>Asking to join</h2>
      <div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>
      <p>This game has started, so ${w.host ? `the host, <strong>${esc(w.host)}</strong>,` : 'the host'} decides if you can join.</p>
      <p class="muted small">If they let you in, everyone's score goes back to 0 and a new game starts with you in it.</p>
      ${w.players.length ? `<p class="muted small">At the table: ${esc(joinNames(w.players))}</p>` : ''}
      <button class="btn wide" data-action="home">Cancel</button>
    </div>
  </main>`;
}

// For the host: people asking to join, with buttons to let them in or not.
function joinRequests(r) {
  const waiting = r.waiting ?? [];
  if (!waiting.length || r.actingHost !== r.you) return '';
  const rows = waiting
    .map(
      (w) => `
      <li class="join-request">
        ${personAvatar(w.name, w.pic)}
        <span class="grow"><strong>${esc(w.name)}</strong> wants to join</span>
        <button class="btn sm" data-action="deny" data-name="${esc(w.name)}">Not now</button>
        <button class="btn sm primary" data-action="admit" data-name="${esc(w.name)}">Let in</button>
      </li>`,
    )
    .join('');
  const note =
    r.phase === 'over'
      ? 'Letting someone in takes everyone back to the lobby for a new game.'
      : r.phase === 'lobby'
        ? ''
        : "Letting someone in starts the game again: everyone's score goes back to 0.";
  return `<aside class="join-requests" aria-live="polite"><ul>${rows}</ul>${note ? `<p class="muted small">${note}</p>` : ''}</aside>`;
}

function loadingScreen() {
  const closed = ui.conn === 'closed';
  return `
  <main class="center-screen">
    <div class="card-panel narrow center">
      <div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>
      <p>${closed ? 'Waking up the table…' : `Joining room ${esc(ui.code)}…`}</p>
      <button class="link" data-action="home">Back to home</button>
    </div>
  </main>`;
}

function goneScreen() {
  return `
  <main class="center-screen">
    <div class="card-panel narrow center">
      <h2>${esc(ui.gone)}</h2>
      <button class="btn primary wide" data-action="home">Back to home</button>
    </div>
  </main>`;
}

function connBanner() {
  return ui.conn === 'closed' ? `<div class="conn">Reconnecting…</div>` : '';
}

// The room's top bar. On phones it keeps what you use during a game (voice, the soundboard,
// players or scores) as icons, and the rest (invite, rules, leave) goes in the ⋯ menu.
function topBar(r) {
  const game = GAMES[r.game];
  const round = r.roundNo ? `<span class="muted">Round ${r.roundNo}${r.rounds ? ` of ${r.rounds}` : ''}</span>` : '';
  const table = tableSheet(r);
  const barBtn = (attrs, icon, label, cls = '') =>
    `<button class="ghost-btn bar-btn ${cls}" ${attrs} title="${label}" aria-label="${label}">${icon}<span class="bar-label">${label}</span></button>`;
  return `
  <header class="bar">
    <div class="bar-left">
      <button class="brand" data-action="home" title="Home" aria-label="Home"><img class="brand-mark" src="/favicon.svg" alt=""><span class="brand-text">Cardroom</span></button>
      <span class="bar-game">${esc(game.name)} ${round}</span>
    </div>
    <nav class="bar-right">
      ${voiceControls(r)}
      <button class="pill" data-action="copy" title="Copy invite link">${esc(r.code)} <span class="copy-icon" aria-hidden="true">⧉</span></button>
      ${table ? barBtn(`data-action="sheet" data-sheet="${table}"`, table === 'players' ? PEOPLE_ICON : SCORES_ICON, table === 'players' ? 'Players' : 'Scores') : ''}
      ${barBtn('data-action="sheet" data-sheet="soundboard"', NOTE_ICON, 'Sounds', 'icon-only')}
      ${barBtn('data-action="sheet" data-sheet="rules"', RULES_ICON, 'Rules', 'wide-only')}
      ${barBtn('data-action="leave"', LEAVE_ICON, 'Leave', 'wide-only')}
      ${barBtn('data-action="sheet" data-sheet="menu"', MORE_ICON, 'More', 'phone-only')}
    </nav>
  </header>`;
}

// Which sheet the bar's players button opens: the host's Players sheet (it has the scores too),
// or everyone else's Scores once a round has been played. Null for neither.
function tableSheet(r) {
  if (r.actingHost === r.you && r.phase !== 'lobby') return 'players';
  return r.history.length ? 'scores' : null;
}

// The ⋯ menu on phones.
function menuSheet(r) {
  const item = (attrs, icon, label, hint = '', cls = '') =>
    `<button class="menu-item with-icon ${cls}" ${attrs}>${icon}<span><b>${label}</b>${hint ? `<span class="muted small">${hint}</span>` : ''}</span></button>`;
  return `
    <h2>${esc(GAMES[r.game].name)} · ${esc(r.code)}</h2>
    <div class="menu-list">
      ${item('data-action="menu-copy"', LINK_ICON, 'Invite friends', 'Copy the link to this room')}
      ${r.history.length && tableSheet(r) !== 'scores' ? item('data-action="sheet" data-sheet="scores"', SCORES_ICON, 'Scores', 'Points by round') : ''}
      ${item('data-action="sheet" data-sheet="rules"', RULES_ICON, 'Rules', `How to play ${esc(GAMES[r.game].name)}`)}
      ${item('data-action="menu-leave"', LEAVE_ICON, 'Leave room', '', 'bad')}
    </div>`;
}

// ----- lobby -----


function settingsHTML(r, editable) {
  const game = GAMES[r.game];
  const row = (s) => {
    const v = r.settings[s.key] ?? s.default;
    const shown = s.off && v === 0 ? s.off : v;
    // The next value down and up: a step, or the next allowed value.
    const down = s.values ? [...s.values].reverse().find((x) => x < v) : v - s.step;
    const up = s.values ? s.values.find((x) => x > v) : v + s.step;
    const hint = s.hint ? `<span class="muted small">${esc(s.hint)}</span>` : '';
    const control = editable
      ? `<div class="stepper">
           <button data-action="setting" data-key="${s.key}" data-value="${down}" ${down == null || down < s.min ? 'disabled' : ''} aria-label="Less">−</button>
           <output>${shown}</output>
           <button data-action="setting" data-key="${s.key}" data-value="${up}" ${up == null || up > s.max ? 'disabled' : ''} aria-label="More">+</button>
         </div>`
      : `<strong class="setting-value">${shown}</strong>`;
    return `<div class="setting"><div><span>${esc(s.label)}</span>${hint}</div>${control}</div>`;
  };
  return `
  <div class="settings">
    ${game.settings.map(row).join('')}
    ${game.summary ? `<p class="muted small setting-note">${esc(game.summary(r.settings, r.players.length))}</p>` : ''}
    <div class="settings settings-timing">
      <span class="settings-sub">Between rounds</span>
      ${TIMING_SETTINGS.map(row).join('')}
    </div>
  </div>`;
}

function lobbyScreen(r) {
  const game = GAMES[r.game];
  const isHost = r.actingHost === r.you;
  const enough = dealtInCount(r) >= game.minPlayers;
  const hostName = playerName(r, r.actingHost);
  const players = r.players
    .map((p) => {
      // Your own avatar opens the camera, so you can add or change your picture before the game.
      const hasPic = !!account.user?.pic;
      const avatar =
        p.id === r.you
          ? `<button class="avatar-btn" data-action="camera" aria-label="${hasPic ? 'Change your photo' : 'Add a photo'}" title="${hasPic ? 'Change your photo' : 'Add a photo'}">
               ${avatarHTML(r, p)}<span class="pick-badge">${CAMERA_ICON}</span>
             </button>`
          : avatarHTML(r, p, p.online ? '' : 'away');
      const you =
        p.id === r.you
          ? ` <span class="muted">(you)</span>${hasPic ? '' : ` <button class="link inline" data-action="camera">Add a photo</button>`}`
          : '';
      return `
      <li class="player-row">
        ${avatar}
        <span class="grow">${esc(p.name)}${you}</span>
        ${gameUI(r).playerTag?.(r, p) ?? ''}
        ${voiceBadge(r, p.id)}
        ${p.id === r.hostId ? '<span class="tag">host</span>' : ''}
        ${p.out ? '<span class="tag out">sitting out</span>' : ''}
        ${!p.online ? '<span class="muted small">away</span>' : ''}
        ${p.id !== r.you ? friendButton(p.name) : `<button class="btn sm" data-action="sit" title="${p.out ? 'Play in this game' : 'Stay in the room and chat, without playing'}">${p.out ? 'Deal me in' : 'Sit out'}</button>`}
        ${isHost && p.id !== r.you ? `<button class="more-btn" data-action="sheet" data-sheet="player" data-pid="${p.id}" aria-label="More for ${esc(p.name)}" title="Make host, remove">⋯</button>` : ''}
      </li>`;
    })
    .join('');

  return `
  <section class="lobby">
    <div class="lobby-head">
      <p class="eyebrow">Room code</p>
      <div class="code-row">
        <div class="code">${esc(r.code)}</div>
        <button class="btn" data-action="copy">${LINK_ICON}<span>Invite</span><span class="wide-text"> friends</span></button>
      </div>
      <p class="muted small">Friends can open the link, or enter the code on the home page.${
        r.closesAfter ? ` The room closes after ${r.closesAfter} minute${r.closesAfter === 1 ? '' : 's'} with nothing happening.` : ''
      }</p>
    </div>

    ${gameUI(r).lobby?.(r) ?? ''}

    <div class="lobby-grid">
      <div class="panel">
        <h3>Players <span class="muted">${r.players.length}/${game.maxPlayers}</span></h3>
        <ul class="players">${players}</ul>
      </div>
      <div class="panel">
        <h3>${esc(game.name)} settings</h3>
        ${settingsHTML(r, isHost)}
      </div>
    </div>

    <div class="lobby-foot dock">
      ${
        isHost
          ? `<button class="btn primary wide" data-action="start" ${enough ? '' : 'disabled'}>Start game</button>
             ${enough ? '' : `<p class="muted small">${esc(needMoreText(r))}</p>`}`
          : `<p class="waiting"><span class="pulse"></span>Waiting for ${esc(hostName)} to start the game</p>`
      }
    </div>
  </section>`;
}

// ----- table -----

function tableScreen(r) {
  const t = r.table;
  const me = r.you;
  const myTurn = t.turn === me;
  const hand = t.hand ? sortCards(t.hand) : null;
  const selectedCards = ui.selected.map((id) => hand?.find((c) => c.id === id)).filter(Boolean);
  const kind = selectedCards.length ? discardKind(selectedCards) : null;
  const canTake = myTurn && !!kind && !ui.pending;
  const top = t.pile.cards.at(-1);
  const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));

  // Seats around the table in turn order: you at the bottom, play goes clockwise, so the next
  // player sits on your left and the player before you (whose cards you pick up) on your right.
  const seatOrder = seatingOrder(t, me);
  const n = seatOrder.length;
  const prevId = t.order.includes(me) && n > 1 ? seatOrder[n - 1] : null;
  const history = roundHistory(t);
  // How many of each player's turns fit beside their seat; "+N" opens the rest.
  const narrow = window.matchMedia('(max-width: 640px)').matches;
  const maxGroups = narrow ? 1 : n <= 4 ? 3 : n <= 6 ? 2 : 1;

  const seats = seatOrder
    .map((id, i) => {
      const p = byId[id];
      if (!p) return '';
      const angle = Math.PI / 2 + (i * 2 * Math.PI) / n;
      const cx = Math.cos(angle);
      const cy = Math.sin(angle);
      // Cards go on the side of the avatar that faces the middle of the table.
      const side = cx < -0.2 ? 'side-left' : cx > 0.2 ? 'side-right' : 'side-mid';
      const groups = history[id]?.all ?? [];
      const count = t.counts[id];
      const isPrev = id === prevId;

      const shown = groups.slice(-maxGroups);
      const more = groups.length - shown.length;
      const cards = shown.length
        ? `<div class="seat-cards">
             ${more ? `<button class="spot-more" data-action="sheet" data-sheet="history" title="See everything put down this round">+${more}</button>` : ''}
             ${shown.map((g, j) => groupHTML(g, j === shown.length - 1 ? 'newest' : 'old')).join('')}
           </div>`
        : '';

      return `
      <div class="seat-at ${side} ${t.turn === id ? 'turn' : ''} ${p.online ? '' : 'away'} ${isPrev ? 'prev' : ''}"
           style="--cx:${cx.toFixed(3)};--cy:${cy.toFixed(3)}">
        <div class="seat-core">
          <span class="seat-avatar">
            ${avatarHTML(r, p)}
            <span class="seat-count" title="${count} card${count === 1 ? '' : 's'} in hand">${count}</span>
            ${voiceBadge(r, id)}
          </span>
          <span class="seat-tag"><b>${id === me ? 'You' : esc(p.name)}</b><span>${p.score}</span></span>
          ${isPrev ? `<span class="seat-prev" title="You pick up from what this player puts down">passes to you</span>` : ''}
        </div>
        ${cards}
      </div>`;
    })
    .join('');

  // The middle of the table always shows what the player before you last put down: on your turn
  // that is the pile you pick up from. (Someone watching, not in the round, sees the live pile.)
  let pile;
  if (!prevId || myTurn) {
    const label = !t.pile.by ? 'Face-up card' : t.pile.by === me ? 'You put down' : `From ${playerName(r, t.pile.by)}`;
    pile = { cards: t.pile.cards, label, live: true, takenId: null };
  } else {
    const last = history[prevId]?.all.at(-1);
    const name = playerName(r, prevId);
    pile = last
      ? { cards: last.put, label: t.pile.by === prevId ? `From ${name}` : `${name} · last turn`, live: t.pile.by === prevId, takenId: last.takenId }
      : { cards: [], label: `From ${name}`, live: false, takenId: null };
  }
  const pileCards = pile.cards
    .map((c, i, all) =>
      cardHTML(c, { cls: `${i === all.length - 1 ? 'top' : 'under'} ${c.id === pile.takenId ? 'taken' : ''}` }),
    )
    .join('');

  let status;
  if (!hand) status = notDealtStatus(r);
  else if (!myTurn) status = `<span class="pulse"></span>${esc(playerName(r, t.turn))}'s turn`;
  else if (!selectedCards.length) status = `<strong>Your turn.</strong> Choose card(s) to put down, or declare.`;
  else if (!kind) status = `<span class="warn">${DISCARD_RULE}</span>`;
  else {
    const what = kind === 'single' ? '' : kind === 'set' ? ' (set)' : ' (run)';
    status = `Putting down ${selectedCards.map(cardLabel).join(' ')}${what}. <strong>Now pick one up.</strong>`;
  }

  const sum = hand ? handValue(hand) : 0;
  const myScore = byId[me]?.score ?? 0;
  const handHTML = hand
    ? hand
        .map((c) => {
          const i = ui.selected.indexOf(c.id);
          const isTop = i >= 0 && ui.selected.length > 1 && i === ui.selected.length - 1;
          const fresh = c.id === t.drawn;
          const cls = [i >= 0 ? 'sel' : '', fresh ? 'new' : '', fresh && ui.animatedDrawn !== c.id ? 'arrive' : ''].join(' ');
          return cardHTML(c, {
            tag: 'button',
            cls,
            attrs: `data-action="select" data-id="${c.id}" aria-pressed="${i >= 0}"`,
            badge: isTop ? 'top' : '',
          });
        })
        .join('')
    : '';
  if (t.drawn) ui.animatedDrawn = t.drawn;

  const declareBtn = myTurn
    ? `<button class="btn ${ui.confirmDeclare ? 'danger' : canTake ? '' : 'primary'}" data-action="declare" ${ui.pending ? 'disabled' : ''}>
         ${ui.confirmDeclare ? `Tap again to declare ${sum}` : `Declare · ${sum}`}
       </button>`
    : '';
  const takeBtns = canTake
    ? `<button class="btn primary" data-action="take" data-from="deck" ${t.canDraw ? '' : 'disabled'}>Draw from deck</button>
       <button class="btn primary" data-action="take" data-from="pile" ${top ? '' : 'disabled'}>Pick up ${top ? cardLabel(top) : ''}</button>`
    : '';
  const deckTakeable = canTake && t.canDraw;
  const pileTakeable = canTake && !!top;

  return `
  <section class="table">
    <div class="arena">
      <div class="felt-oval" aria-hidden="true"></div>
      ${t.log?.length ? `<button class="pill plain arena-corner" data-action="sheet" data-sheet="history">Round history</button>` : ''}
      <div class="table-center">
        <div class="center-row">
          <div class="zone ${deckTakeable ? 'can' : ''}" ${deckTakeable ? 'data-action="take" data-from="deck" role="button" tabindex="0"' : ''}>
            <div class="deck">${t.deck ? backHTML() : '<div class="card empty"></div>'}</div>
            <span class="zone-label">${t.deck} left</span>
          </div>
          <div class="zone ${pileTakeable ? 'can' : ''} ${pile.live ? '' : 'stale'}" ${pileTakeable ? 'data-action="take" data-from="pile" role="button" tabindex="0"' : ''}>
            <div class="pile">${pileCards || '<div class="card empty"></div>'}</div>
            <span class="zone-label">${esc(pile.label)}</span>
          </div>
        </div>
        <p class="center-note">${lastMoveText(r, t)}</p>
      </div>
      ${seats}
    </div>
    ${notDealtLine(r, t)}

    <div class="me ${myTurn ? 'my-turn' : ''}">
      ${soundButtonHTML()}
      <p class="status">${status}</p>
      <div class="hand" style="--n:${hand?.length || 0}">${handHTML}</div>
      <div class="me-foot">
        <span class="muted small">${hand ? `In hand <strong class="ink">${sum}</strong> · Total ${myScore}${sitOutLink(r)}` : ''}</span>
        <div class="actions">${takeBtns}${declareBtn}</div>
      </div>
    </div>
  </section>`;
}

function seatingOrder(t, me) {
  const i = t.order.indexOf(me);
  return i < 0 ? t.order : [...t.order.slice(i), ...t.order.slice(0, i)];
}

// Everything each player has put down this round.
//   all: every group of cards they put down, oldest first
// A card the next player picked up is marked with takenId.
function roundHistory(t) {
  const log = t.log || [];
  const out = {};
  log.forEach((m, k) => {
    const h = (out[m.by] ??= { all: [] });
    const next = log[k + 1]?.took;
    const group = { put: m.put, takenId: next && m.put.some((c) => c.id === next.id) ? next.id : null, latest: k === log.length - 1 };
    h.all.push(group);
  });
  return out;
}

function groupHTML(g, cls = '') {
  const cards = g.put
    .map((c) =>
      cardHTML(c, {
        cls: `mini ${c.id === g.takenId ? 'taken' : ''}`,
        attrs: c.id === g.takenId ? 'title="Picked up by the next player"' : '',
      }),
    )
    .join('');
  return `<span class="spot-group ${cls}">${cards}</span>`;
}

function historySheet(r) {
  const t = r.table;
  const history = roundHistory(t);
  const rows = seatingOrder(t, r.you)
    .map((id) => {
      const h = history[id] ?? { all: [] };
      const groups = h.all.length
        ? h.all.map((g) => groupHTML(g, g.latest ? 'latest' : '')).join('')
        : `<span class="muted small">Nothing yet</span>`;
      const n = t.counts[id] ?? 0;
      return `
      <li class="log-row ${t.turn === id ? 'turn' : ''}">
        <div class="log-who">
          ${avatarHTML(r, r.players.find((p) => p.id === id), 'sm')}
          <span>${esc(playerName(r, id))}</span>
          <span class="muted small">${n} card${n === 1 ? '' : 's'}</span>
        </div>
        <div class="log-body">
          <div class="log-cards">${groups}</div>
        </div>
      </li>`;
    })
    .join('');
  return `
    <h2>This round so far</h2>
    <p class="muted small">Everything each player has put down, oldest first. Faded cards were picked up by the next player.</p>
    <ul class="log-list">${rows}</ul>`;
}

function lastMoveText(r, t) {
  const m = t.lastMove;
  if (!m) return 'One card is face up to start the round.';
  const who = esc(playerName(r, m.by));
  const took = m.took ? `picked up ${cardLabel(m.took)}` : 'drew from the deck';
  return `${who} put down ${m.put.map(cardLabel).join(' ')} and ${took}.`;
}

// ----- round end -----

function roundEndScreen(r) {
  const res = r.result;
  const isHost = r.actingHost === r.you;
  const { head, body } = !res.aborted
    ? gameUI(r).result(r)
    : res.removed
      ? {
          head: `<h2>Round ${res.no} stopped</h2><p class="muted">The host removed ${esc(res.left ?? 'a player')}. No points were given for this round.</p>`,
          body: '',
        }
      : (gameUI(r).stopped?.(r) ?? {
          head: `<h2>Round ${res.no} stopped</h2><p class="muted">Not enough players were left to finish it. No points were given.</p>`,
          body: '',
        });

  const enough = dealtInCount(r) >= GAMES[r.game].minPlayers;
  const waitingFor = esc(playerName(r, r.actingHost));
  // more: settings and notes, in the page. dock: what to do next, kept at the bottom of the screen on phones.
  let more = '';
  let dock;
  if (r.lastRound) {
    if (isHost) {
      more = `<details class="panel between"><summary>Change settings to play more rounds</summary>${settingsHTML(r, true)}</details>`;
      dock = `<div class="row-actions"><button class="btn primary" data-action="final">See final scores</button></div>`;
    } else {
      dock = `<p class="waiting center"><span class="pulse"></span>That was the last round. Waiting for ${waitingFor} to show the final scores</p>`;
    }
  } else if (r.autoDealIn != null && enough) {
    // The next round deals by itself in a moment, unless someone stops it.
    const left = Math.max(0, Math.ceil(((ui.autoDealAt ?? Date.now()) - Date.now()) / 1000));
    dock = `
      <div class="auto-deal">
        <span class="auto-deal-text"><span class="pulse"></span><span data-countdown>${left ? `Next round in ${left}` : 'Dealing…'}</span></span>
        <button class="btn" data-action="stop-deal">Stop</button>
      </div>`;
  } else {
    more = r.autoStop ? `<p class="muted small center">${esc(r.autoStop.by === r.you ? 'You' : playerName(r, r.autoStop.by))} stopped the next deal.</p>` : '';
    if (isHost) {
      more += `<details class="panel between"><summary>Change settings for the next round</summary>${settingsHTML(r, true)}</details>`;
      dock = `
         <div class="row-actions">
           <button class="btn" data-action="end">End game</button>
           <button class="btn primary" data-action="start" ${enough ? '' : 'disabled'}>Deal next round</button>
         </div>
         ${enough ? '' : `<p class="muted small center">${esc(needMoreText(r))}</p>`}`;
    } else {
      dock = `<p class="waiting center"><span class="pulse"></span>Waiting for ${waitingFor} to deal the next round</p>`;
    }
  }
  more += gameUI(r).between?.(r) ?? ''; // e.g. changing your pen in Pen Fight
  const out = meIn(r)?.out;
  const sit = r.lastRound
    ? ''
    : `<p class="center sit-line"><button class="btn sm" data-action="sit">${out ? 'Deal me in next round' : 'Sit out next round'}</button></p>`;
  return `
  <section class="results">
    <div class="results-head">${head}</div>
    ${body}
    ${satOutLine(r)}
    ${more}
    ${sit}
    <div class="dock">${dock}</div>
  </section>`;
}

function declareResult(r) {
  const res = r.result;
  const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));
  const dn = esc(playerName(r, res.declarer));
  const head = res.won
    ? `<p class="eyebrow">Round ${res.no}</p><h2>${dn} declared ${res.declared} and won</h2>`
    : `<p class="eyebrow">Round ${res.no}</p><h2>${dn} declared ${res.declared}, but ${esc(
        joinNames(res.beatenBy.map((id) => (id === r.you ? 'you' : playerName(r, id)))),
      )} had ${res.declared} or less</h2>`;
  const ids = Object.keys(res.sums).sort((a, b) => res.points[a] - res.points[b] || res.sums[a] - res.sums[b]);
  const rows = ids
    .map((id) => {
      const p = byId[id];
      const cards = sortCards(res.hands[id])
        .map((c) => cardHTML(c, { cls: 'mini' }))
        .join('');
      const tag =
        id === res.declarer ? `<span class="tag ${res.won ? 'good' : 'bad'}">${res.won ? 'declared' : 'failed declare'}</span>` : '';
      return `
      <li class="result-row ${id === r.you ? 'is-you' : ''}">
        <div class="result-who">${avatarHTML(r, p)}<span>${esc(playerName(r, id))}</span>${tag}</div>
        <div class="result-cards">${cards}</div>
        <div class="result-num"><span class="muted small">hand</span>${res.sums[id]}</div>
        <div class="result-num"><span class="muted small">points</span>+${res.points[id]}</div>
        <div class="result-num"><span class="muted small">total</span><strong>${p ? p.score : '—'}</strong></div>
      </li>`;
    })
    .join('');
  return { head, body: `<ul class="result-list">${rows}</ul>` };
}

// ----- game over -----

function overScreen(r) {
  const isHost = r.actingHost === r.you;
  const low = lowWins(r);
  const ranked = [...r.players].sort((a, b) => (low ? a.score - b.score : b.score - a.score));
  const best = ranked[0]?.score;
  const winners = ranked.filter((p) => p.score === best);
  let place = 0;
  const rows = ranked
    .map((p, i) => {
      if (i === 0 || p.score !== ranked[i - 1].score) place = i + 1;
      return `<li class="standing ${p.score === best ? 'win' : ''}"><span class="place">${place}</span>${avatarHTML(r, p)}<span class="grow">${esc(p.name)}${p.id === r.you ? ' <span class="muted">(you)</span>' : ''}</span>${p.id === r.you ? '' : friendButton(p.name)}<strong>${p.score}</strong></li>`;
    })
    .join('');
  const title =
    winners.length === 1 ? `${esc(playerName(r, winners[0].id))} ${winners[0].id === r.you ? 'win' : 'wins'}` : `${esc(joinNames(winners.map((p) => playerName(r, p.id))))} tie`;
  return `
  <section class="over">
    <p class="eyebrow">Game over · ${r.history.length} round${r.history.length === 1 ? '' : 's'}</p>
    <h2 class="big">${title}</h2>
    <p class="muted">${low ? 'Lowest' : 'Highest'} total wins.</p>
    <ol class="standings">${rows}</ol>
    ${
      r.saved
        ? `<p class="muted small saved-note">Saved to <button class="link inline" data-action="profile">your profile</button>.</p>`
        : ''
    }
    <div class="dock">${
      isHost
        ? `<button class="btn primary wide" data-action="again">Play again</button>`
        : `<p class="waiting center"><span class="pulse"></span>Waiting for ${esc(playerName(r, r.actingHost))} to start a new game</p>`
    }</div>
  </section>`;
}

// ----- sheets -----

function sheet(r) {
  if (!ui.sheet) return '';
  const body =
    ui.sheet === 'scores'
      ? scoresSheet(r)
      : ui.sheet === 'players'
        ? playersSheet(r)
        : ui.sheet === 'history' && r.table
          ? gameUI(r).history(r)
          : ui.sheet === 'soundboard'
            ? soundboardSheet()
            : ui.sheet === 'player'
              ? playerSheet(r)
              : ui.sheet === 'menu'
                ? menuSheet(r)
                : gameUI(r).rules(r);
  return `
  <div class="sheet-backdrop" data-action="close-sheet">
    <div class="sheet" role="dialog" aria-modal="true" data-stop>
      <button class="x-btn sheet-close" data-action="close-sheet" aria-label="Close">×</button>
      ${body}
    </div>
  </div>`;
}

// For the host: one player, with what they can do about them (make them host, remove them).
function playerSheet(r) {
  const p = r.players.find((x) => x.id === ui.sheetPid);
  if (!p) return '<h2>That player has left</h2>';
  const isHost = r.actingHost === r.you;
  const inRound = r.phase === 'playing' && r.table?.order.includes(p.id);
  const tags = [
    p.id === r.hostId ? '<span class="tag">host</span>' : '',
    p.out ? '<span class="tag out">sitting out</span>' : '',
    !p.online ? '<span class="muted small">away</span>' : '',
  ].join(' ');
  return `
    <div class="player-card">
      ${avatarHTML(r, p)}
      <div><h2>${esc(p.name)}</h2><p class="muted small">${p.score} points ${tags}</p></div>
    </div>
    <div class="menu-list">
      ${friendButton(p.name) ? `<div class="menu-friend">${friendButton(p.name)}</div>` : ''}
      ${
        isHost && p.id !== r.hostId
          ? `<button class="menu-item" data-action="make-host" data-pid="${p.id}"><b>Make host</b><span class="muted small">They deal, change settings and let people in. You become a player.</span></button>`
          : ''
      }
      ${
        isHost && p.id !== r.you
          ? `<button class="menu-item bad" data-action="kick" data-pid="${p.id}"><b>Remove from room</b><span class="muted small">${
              inRound ? 'This round stops with no points, and everyone left gets new cards.' : 'They can join again with the room code.'
            }</span></button>`
          : ''
      }
    </div>`;
}

// For the host during a game: everyone at the table with their totals, a button to remove someone
// (for example a player who has gone and is holding up the round), and the scores by round.
function playersSheet(r) {
  const playing = r.phase === 'playing';
  const rows = r.players
    .map(
      (p) => `
      <li class="player-row ${p.online ? '' : 'away'}">
        ${avatarHTML(r, p)}
        <span class="grow">${esc(p.name)}${p.id === r.you ? ' <span class="muted">(you)</span>' : ''}</span>
        ${p.id === r.hostId ? '<span class="tag">host</span>' : ''}
        ${p.out ? '<span class="tag out">sitting out</span>' : ''}
        ${!p.online ? '<span class="muted small">away</span>' : ''}
        <strong class="p-score" title="Total">${p.score}</strong>
        ${p.id !== r.you ? `<button class="more-btn" data-action="sheet" data-sheet="player" data-pid="${p.id}" aria-label="More for ${esc(p.name)}" title="Make host, remove">⋯</button>` : ''}
      </li>`,
    )
    .join('');
  return `
    <h2>Players</h2>
    <p class="muted small">${
      playing
        ? 'Removing someone stops this round: no points are given for it, and everyone left is dealt new cards.'
        : 'Removing someone takes them out of the game, with their score.'
    } They can join again with the room code.</p>
    <ul class="players">${rows}</ul>
    ${r.history.length ? `<h3>Scores by round</h3>${scoresTable(r)}` : ''}`;
}

function scoresSheet(r) {
  return `<h2>Scores</h2>${scoresTable(r)}`;
}

function scoresTable(r) {
  const players = r.players;
  const head = players.map((p) => `<th>${esc(p.name)}</th>`).join('');
  const cell = (h, p) =>
    h.out?.includes(p.id) ? `<td class="sat" title="Sat out">${h.points[p.id]}*</td>` : `<td>${h.points[p.id] ?? '·'}</td>`;
  const rows = r.history
    .map((h) => `<tr><td class="muted">${h.no}</td>${players.map((p) => cell(h, p)).join('')}</tr>`)
    .join('');
  const totals = players.map((p) => `<td><strong>${p.score}</strong></td>`).join('');
  const satOut = r.history.some((h) => h.out?.length)
    ? ` * sat out${sitOutPays(r) ? " (the average of that round's points)" : ''}.`
    : '';
  return `
    <p class="muted small">${lowWins(r) ? 'Lowest' : 'Highest'} total wins.${satOut}</p>
    <div class="table-scroll">
      <table class="scores"><thead><tr><th>Round</th>${head}</tr></thead>
      <tbody>${rows}</tbody><tfoot><tr><td>Total</td>${totals}</tr></tfoot></table>
    </div>`;
}

function rulesSheet(r) {
  const s = r.settings;
  return `
    <h2>How to play Declare</h2>
    <p class="muted">Keep your hand as low as you can, and declare when you think yours is the lowest.</p>
    <h3>Card values</h3>
    <p>A = 1 · 2–10 as shown · J = 11 · Q = 12 · K = 13 · Joker = 0</p>
    <h3>Each round</h3>
    <p>Everyone gets ${s.handSize} cards from ${s.decks} deck${s.decks > 1 ? 's' : ''} (2 jokers each). One card is turned face up.</p>
    <h3>On your turn, do one of these</h3>
    <ul>
      <li><strong>Put down and pick up.</strong> Put down one card, several cards of the same number, or 3+ cards in a row of one suit (Ace is low, Jokers are not wild). Then pick up one card: from the deck, or the top card the previous player put down. The last card you tap goes on top.</li>
      <li><strong>Declare.</strong> Everyone shows their hand.</li>
    </ul>
    <p class="muted small">You can't pass. Play goes clockwise: the player on your left goes after you. Beside each player are the cards they have put down this round (Round history shows all of it). The player before you is marked "passes to you", and the middle of the table always shows their latest cards.</p>
    <h3>Scoring a declare</h3>
    <ul>
      <li>If every other hand is higher, you score 0 and everyone else scores their hand.</li>
      <li>If anyone's hand is equal or lower, you score ${s.penalty}. They score 0, and everyone else scores their hand.</li>
    </ul>
    <p>Scores add up across rounds. When the host ends the game, the lowest total wins.</p>`;
}

// ---------- selfie camera ----------
// Opens over the page, outside #app, so game updates don't redraw it. It uses the front camera
// where the browser allows it. Otherwise (no camera, access blocked, or a plain http link, where
// browsers turn the camera off) the player can pick a photo; on phones that can open the camera too.
// Every photo is cropped to a small square JPEG.

const PHOTO_SIZE = 240; // pixels; sharp at the largest avatar size (the profile page) on high-density screens
const cam = { el: null, stream: null, shot: null, session: 0, opener: null };

function openCamera() {
  if (cam.el) return;
  cam.opener = document.activeElement;
  const el = document.createElement('div');
  el.className = 'sheet-backdrop';
  el.innerHTML = `
    <div class="sheet cam" role="dialog" aria-modal="true" aria-labelledby="cam-title">
      <button class="x-btn sheet-close" data-cam="close" aria-label="Close">×</button>
      <h2 id="cam-title">Your profile picture</h2>
      <p class="muted small">Your friends and everyone at your table see it beside your name.</p>
      <div class="cam-frame" data-state="starting">
        <span class="cam-empty">${CAMERA_ICON}</span>
        <video playsinline muted></video>
        <img class="cam-shot" alt="" hidden>
      </div>
      <p class="cam-msg" role="status"></p>
      <div class="cam-actions"></div>
      <input class="pick-file" type="file" accept="image/*" hidden>
      <input class="pick-selfie" type="file" accept="image/*" capture="user" hidden>
    </div>`;
  el.addEventListener('click', onCameraClick);
  for (const input of el.querySelectorAll('input[type=file]')) {
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) photoFromFile(file);
    });
  }
  document.body.append(el);
  cam.el = el;
  startCamera();
}

function closeCamera() {
  if (!cam.el) return;
  cam.session++;
  stopStream();
  cam.el.remove();
  Object.assign(cam, { el: null, shot: null });
  if (cam.opener?.isConnected) cam.opener.focus();
}

function stopStream() {
  for (const track of cam.stream?.getTracks() ?? []) track.stop();
  cam.stream = null;
}

function showShot(src) {
  const img = cam.el.querySelector('.cam-shot');
  if (src) img.src = src;
  else img.removeAttribute('src');
  img.hidden = !src;
}

// starting: asking for the camera · live: camera on · review: check the photo · nocam: no camera
function cameraState(state, message = '') {
  const el = cam.el;
  if (!el) return;
  el.querySelector('.cam-frame').dataset.state = state;
  el.querySelector('.cam-msg').textContent = message;
  const phone = window.matchMedia('(pointer: coarse)').matches;
  const pick = (primary) =>
    `<button class="btn ${primary ? 'primary' : ''}" data-cam="file">${phone ? 'Choose from photos' : 'Choose a photo'}</button>`;
  const buttons = {
    starting: pick(false),
    live: `<button class="btn primary" data-cam="snap">Take photo</button>${pick(false)}`,
    review: `<button class="btn" data-cam="retake">Retake</button><button class="btn primary" data-cam="use">Use this photo</button>`,
    nocam: phone ? `<button class="btn primary" data-cam="selfie">Take a selfie</button>${pick(false)}` : pick(true),
  }[state];
  const remove = account.user?.pic && state !== 'review' ? `<button class="link" data-cam="remove">Remove my photo</button>` : '';
  el.querySelector('.cam-actions').innerHTML = buttons + remove;
  el.querySelector('.cam-actions .primary')?.focus();
}

async function startCamera() {
  const session = ++cam.session;
  stopStream();
  cam.shot = null;
  showShot(myPicture() || null);
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraState(
      'nocam',
      window.isSecureContext
        ? "This browser can't use the camera here."
        : 'Browsers only allow the camera on secure (https) links.',
    );
    return;
  }
  cameraState('starting', 'Starting the camera…');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } },
      audio: false,
    });
    if (session !== cam.session) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    cam.stream = stream;
    const video = cam.el.querySelector('video');
    video.srcObject = stream;
    await video.play();
    if (session !== cam.session) return;
    showShot(null);
    cameraState('live');
  } catch (err) {
    if (session !== cam.session) return;
    stopStream();
    const blocked = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    const none = err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError';
    cameraState(
      'nocam',
      blocked
        ? "Camera access is blocked. You can allow it in the browser's site settings, or use a photo instead."
        : none
          ? 'No camera was found. You can use a photo instead.'
          : "The camera couldn't start. You can use a photo instead.",
    );
  }
}

// Crops the middle of an image or video frame to a square. Tall photos are cropped a little
// above the middle, where faces usually are.
function squarePhoto(source, width, height, mirror) {
  const side = Math.min(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PHOTO_SIZE;
  const g = canvas.getContext('2d');
  if (mirror) {
    // Keep the photo the same way round as the mirror-like preview.
    g.translate(PHOTO_SIZE, 0);
    g.scale(-1, 1);
  }
  g.drawImage(source, (width - side) / 2, (height - side) * 0.4, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  return canvas.toDataURL('image/jpeg', 0.82);
}

function snap() {
  const video = cam.el.querySelector('video');
  if (!video.videoWidth) return;
  cam.shot = squarePhoto(video, video.videoWidth, video.videoHeight, true);
  cam.session++;
  stopStream();
  showShot(cam.shot);
  cameraState('review');
}

async function photoFromFile(file) {
  const session = ++cam.session;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (session !== cam.session) return;
    cam.shot = squarePhoto(img, img.naturalWidth, img.naturalHeight, false);
    stopStream();
    showShot(cam.shot);
    cameraState('review');
  } catch {
    if (session !== cam.session) return;
    stopStream();
    showShot(myPicture() || null);
    cameraState('nocam', "That file couldn't be opened as a photo.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function onCameraClick(e) {
  if (e.target === cam.el) return closeCamera(); // the dimmed area around the sheet
  const what = e.target.closest('[data-cam]')?.dataset.cam;
  const steps = {
    close: closeCamera,
    snap,
    retake: startCamera,
    file: () => cam.el.querySelector('.pick-file').click(),
    selfie: () => cam.el.querySelector('.pick-selfie').click(),
    use() {
      const shot = cam.shot;
      closeCamera();
      if (shot) savePicture(shot).catch((err) => toast(err.message));
    },
    remove() {
      closeCamera();
      savePicture(null).catch((err) => toast(err.message));
    },
  };
  steps[what]?.();
}

const myPicture = () => picUrl(account.user?.username, account.user?.pic);

// ---------- events ----------

const actions = {
  home: () => goHome(),
  profile: () => goProfile(),
  friends: goFriends,
  admin: (el) => goAdmin(el.dataset.tab),
  'admin-refresh': () => loadAdmin(),
  'admin-tab': (el) => setAdminTab(el.dataset.tab),
  'admin-rename'(el) {
    admin.renaming = Number(el.dataset.id);
    render();
    document.querySelector('.admin-rename input')?.select();
  },
  'admin-rename-cancel'() {
    admin.renaming = null;
    render();
  },
  'admin-activity-of'(el) {
    admin.activityUser = Number(el.dataset.id);
    setAdminTab('activity');
  },
  'admin-activity-more': () => loadAdminActivity(true),
  'admin-all-sessions'() {
    admin.allSessions = true;
    render();
  },
  'admin-rooms-more': () => loadAdminRooms(true),
  'admin-room'(el) {
    const id = Number(el.dataset.id);
    admin.roomOpen = admin.roomOpen === id ? null : id;
    if (admin.roomOpen != null && !admin.roomDetail[id]) loadAdminRoom(id);
    render();
  },
  async 'admin-friends-csv'() {
    try {
      await navigator.clipboard.writeText(friendsCsv(admin.data));
      toast('Copied the friends table as CSV');
    } catch {
      toast("Couldn't copy here.");
    }
  },
  'admin-sound-play'(el) {
    const s = board.sounds?.find((x) => x.id === Number(el.dataset.id));
    if (!s) return;
    if (!sound.on) return toast('Your sounds are off: turn them on in a room to hear this.');
    clip(soundUrl(s));
  },
  async 'admin-sound-remove'(el) {
    const s = board.sounds?.find((x) => x.id === Number(el.dataset.id));
    if (!s || !confirm(`Remove the sound "${s.name}" from the soundboard? This can't be undone.`)) return;
    try {
      await api('/api/admin/sounds', { action: 'remove', id: s.id });
      toast(`Removed ${s.name}`);
      await loadBoard(true);
    } catch (err) {
      toast(err.message);
    }
    render();
  },
  'admin-close'(el) {
    const code = el.dataset.code;
    const live = admin.data?.openRooms.find((r) => r.code === code)?.live;
    const inGame = live?.phase === 'playing' || live?.phase === 'roundEnd';
    const question = `Close room ${code}? Everyone in it is told the room was closed.${
      inGame ? ' Any rounds already played are saved to their profiles as a game that was not finished.' : ''
    }`;
    if (confirm(question)) closeRoomAsAdmin(code);
  },
  'admin-person'(el) {
    const id = Number(el.dataset.id);
    admin.open = admin.open === id ? null : id;
    if (admin.open != null && !admin.people[id]) loadAdminPerson(id);
    render();
  },
  'open-profile': (el) => goProfile(el.dataset.name),
  async friend(el) {
    const { do: what, name } = el.dataset;
    if (what === 'remove' && !confirm(`Remove ${name} as a friend? You'll stop seeing each other's games.`)) return;
    el.disabled = true;
    const status = await changeFriend(what, name);
    if (status === 'removed' && ui.page === 'profile') goFriends();
    else if (status === 'friends' && ui.page === 'profile' && ui.user) loadProfile();
  },
  admit(el) {
    const r = ui.room;
    const name = el.dataset.name;
    const question =
      r.phase === 'over'
        ? `Let ${name} in? Everyone goes back to the lobby to start a new game with them.`
        : r.phase === 'lobby'
          ? `Let ${name} in?`
          : `Let ${name} in? The game starts again with them: everyone's score goes back to 0 and new cards are dealt. The game so far is saved to profiles as not finished.`;
    if (confirm(question)) send({ t: 'admit', name });
  },
  deny: (el) => send({ t: 'deny', name: el.dataset.name }),
  signout: signOut,
  'more-games': () => loadProfile(true),
  copy: copyInvite,
  'menu-copy'() {
    ui.sheet = null;
    render();
    copyInvite();
  },
  'menu-leave'(el, e) {
    ui.sheet = null;
    render();
    actions.leave(el, e);
  },
  camera: openCamera,
  select(el) {
    const id = el.dataset.id;
    const i = ui.selected.indexOf(id);
    if (i >= 0) ui.selected.splice(i, 1);
    else ui.selected.push(id);
    ui.confirmDeclare = false;
    render();
  },
  take(el) {
    if (ui.pending) return;
    if (send({ t: 'act', action: { type: 'move', put: ui.selected, take: el.dataset.from } })) {
      ui.pending = true;
      render();
    }
  },
  declare() {
    if (ui.pending) return;
    if (!ui.confirmDeclare) {
      ui.confirmDeclare = true;
      render();
      setTimeout(() => {
        if (ui.confirmDeclare) {
          ui.confirmDeclare = false;
          render();
        }
      }, 3500);
      return;
    }
    ui.confirmDeclare = false;
    if (send({ t: 'act', action: { type: 'declare' } })) ui.pending = true;
    render();
  },
  setting(el) {
    send({ t: 'settings', settings: { [el.dataset.key]: Number(el.dataset.value) } });
  },
  start: () => send({ t: 'start' }),
  'stop-deal': () => send({ t: 'stop-deal' }),
  sit() {
    const r = ui.room;
    const me = r && meIn(r);
    if (!me) return;
    const out = !me.out;
    send({ t: 'sit', out });
    const dealt = r.phase === 'playing' && r.table?.order.includes(r.you);
    if (r.phase === 'lobby') toast(out ? "You're sitting out. The game starts without you." : "You're in.");
    else if (out) toast(dealt || r.phase === 'roundEnd' ? "You'll sit out from the next round." : "You're sitting out.");
    else toast("You'll be dealt in next round.");
  },
  end() {
    if (confirm('End the game and show final scores?')) send({ t: 'end' });
  },
  final: () => send({ t: 'end' }),
  sound() {
    sound.on = !sound.on;
    if (sound.on) ding(); // so you hear what's on
    render();
  },
  'voice-join': () => voice.join(),
  'voice-mute': () => voice.toggleMute(),
  'voice-leave': () => voice.leave(),
  again: () => send({ t: 'again' }),
  'make-host'(el) {
    const p = ui.room?.players.find((x) => x.id === el.dataset.pid);
    if (!p || !confirm(`Make ${p.name} the host? They'll deal and run the game.`)) return;
    send({ t: 'make-host', pid: p.id });
    ui.sheet = null;
    render();
  },
  kick(el) {
    const r = ui.room;
    const p = r.players.find((x) => x.id === el.dataset.pid);
    if (!p) return;
    const inRound = r.phase === 'playing' && r.table?.order.includes(p.id);
    const question = inRound
      ? `Remove ${p.name}? This round stops with no points, and everyone left gets new cards.`
      : `Remove ${p.name} from the room?`;
    if (!confirm(question)) return;
    send({ t: 'kick', pid: p.id });
    if (ui.sheet === 'player') {
      ui.sheet = null;
      render();
    }
  },
  leave() {
    const playing = ui.room?.phase === 'playing';
    if (!confirm(playing ? 'Leave the room? Your cards are dropped from this round.' : 'Leave the room?')) return;
    ui.leaving = true;
    if (!send({ t: 'leave' })) goHome();
  },
  sheet(el) {
    ui.sheet = el.dataset.sheet;
    ui.sheetPid = el.dataset.pid ?? null;
    render();
    if (ui.sheet === 'soundboard') {
      loadBoard().then((sounds) => {
        preloadClips(sounds.map(soundUrl));
        if (ui.sheet === 'soundboard') render();
      });
    }
  },
  'play-sound'(el) {
    playBoardSound(Number(el.dataset.id));
  },
  'stop-sounds': () => stopClips(),
  'close-sheet'(el, e) {
    if (e.target.closest('[data-stop]') && !e.target.closest('.sheet-close')) return;
    ui.sheet = null;
    render();
  },
};

for (const g of Object.values(gameUIs)) Object.assign(actions, g.actions);

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  // Clicks inside an open sheet shouldn't close it.
  if (el.classList.contains('sheet-backdrop') && e.target.closest('[data-stop]')) return;
  actions[el.dataset.action]?.(el, e);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && cam.el) {
    closeCamera();
    return;
  }
  if (e.key === 'Escape' && ui.sheet) {
    ui.sheet = null;
    render();
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.zone[role="button"]')) {
    e.preventDefault();
    e.target.click();
  }
});

const forms = {
  async create(form) {
    const game = new FormData(form).get('game') || DEFAULT_GAME;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Creating…';
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: store.token, game }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.code) throw new Error(data.error || 'Could not create a room.');
      goToRoom(data.code);
    } catch (err) {
      toast(err.message || 'Could not create a room.');
      btn.disabled = false;
      btn.textContent = 'Create a room';
    }
  },
  join(form) {
    const code = cleanCode(new FormData(form).get('code'));
    if (!code) return toast('Room codes are 5 letters.');
    goToRoom(code);
  },
  async username(form) {
    const input = form.elements.username;
    const name = input.value.trim();
    if (!USERNAME.test(name)) {
      toast('Usernames are 3 to 20 letters, numbers or _.');
      input.focus();
      return;
    }
    if (!confirm(`Use "${name}" as your username? You can't change it later.`)) return;
    try {
      const { user } = await api('/api/username', { username: name });
      account.user = user;
      toast(`You're ${user.username}`);
      if (ui.page === 'profile') loadProfile();
      afterSignIn();
      rejoin();
      render();
    } catch (err) {
      toast(err.message);
      input.focus();
    }
  },
  async 'add-friend'(form) {
    const input = form.elements.username;
    const name = input.value.trim();
    if (!USERNAME.test(name)) {
      toast('Usernames are 3 to 20 letters, numbers or _.');
      input.focus();
      return;
    }
    form.querySelector('button').disabled = true;
    const status = await changeFriend('add', name);
    const again = document.querySelector('[data-form="add-friend"]');
    if (again) {
      again.querySelector('button').disabled = false;
      if (status) again.elements.username.value = '';
    }
  },
  'admin-rename'(form) {
    renameAsAdmin(Number(form.dataset.id), form.elements.username.value.trim());
  },
  'admin-sound': (form) => addSoundAsAdmin(form),
  'dev-signin'(form) {
    const name = form.elements.dev.value.trim();
    if (!/^[a-z0-9]{1,20}$/i.test(name)) return toast('Test accounts are letters and numbers.');
    signIn({ dev: name });
  },
};

document.addEventListener('submit', (e) => {
  e.preventDefault();
  forms[e.target.dataset.form]?.(e.target);
});

// Choosing from a list (data-change).
const changes = {
  'admin-activity-user'(el) {
    admin.activityUser = el.value ? Number(el.value) : null;
    loadAdminActivity();
  },
};
document.addEventListener('change', (e) => {
  const el = e.target.closest?.('[data-change]');
  if (el) changes[el.dataset.change]?.(el);
});

// ---------- start ----------

// The table shows fewer past turns per seat on narrow screens, so redraw when that changes.
window.matchMedia('(max-width: 640px)').addEventListener('change', () => ui.room && render());

document.title = pageTitle();
connect();
render();
loadAccount();
