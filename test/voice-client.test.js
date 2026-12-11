// Voice chat in the browser (public/voice.js), with stand-ins for the browser's connections,
// microphone and audio, and a fake clock. These cover keeping connections working: a connection
// that is up but brings no sound, a microphone the phone has silenced, and showing whose voice
// isn't getting through.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createVoice } from '../public/voice.js';

let pcs; // every connection made, in order
let mics; // every microphone opened, in order
let doc;
let silenced; // the phone silences every microphone opened (it stays that way)

class FakeTrack {
  constructor() {
    this.enabled = true;
    this.readyState = 'live';
    this.muted = false;
  }
  addEventListener() {}
  stop() {
    this.readyState = 'ended';
  }
}

class FakePC {
  constructor() {
    this.connectionState = 'new';
    this.transceivers = [];
    this.remoteDescription = null;
    this.localDescription = null;
    this.packets = 0; // audio packets received from the other side
    pcs.push(this);
  }
  addTransceiver(trackOrKind, init) {
    const t = {
      direction: init.direction,
      sender: {
        track: typeof trackOrKind === 'string' ? null : trackOrKind,
        replaceTrack: async (track) => {
          t.sender.track = track;
        },
      },
    };
    this.transceivers.push(t);
    return t;
  }
  getTransceivers() {
    return this.transceivers;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'offer' };
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer' };
  }
  async setLocalDescription(d) {
    this.localDescription = { ...d, toJSON: () => ({ type: d.type, sdp: d.sdp }) };
  }
  async setRemoteDescription(d) {
    this.remoteDescription = d;
    if (d.type === 'offer' && !this.transceivers.length) this.addTransceiver('audio', { direction: 'recvonly' });
  }
  async addIceCandidate() {}
  async getStats() {
    const stats = new Map();
    if (this.packets) stats.set('in', { type: 'inbound-rtp', kind: 'audio', packetsReceived: this.packets });
    return stats;
  }
  close() {
    this.connectionState = 'closed';
  }
}

class FakeAudioContext {
  constructor() {
    this.state = 'running';
  }
  resume() {
    return Promise.resolve();
  }
  createAnalyser() {
    return { fftSize: 512, getByteTimeDomainData: (d) => d.fill(128) };
  }
  createMediaStreamSource() {
    return { connect() {} };
  }
}

function openMicStream() {
  const track = new FakeTrack();
  track.muted = silenced;
  mics.push(track);
  return { getAudioTracks: () => [track], getTracks: () => [track] };
}

beforeEach(() => {
  pcs = [];
  mics = [];
  silenced = false;
  doc = {
    visibilityState: 'visible',
    body: { append() {} },
    createElement: () => ({ remove() {}, play: () => Promise.resolve(), paused: false }),
    querySelectorAll: () => [],
  };
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  globalThis.RTCPeerConnection = FakePC;
  globalThis.MediaStream = class {};
  globalThis.document = doc;
  globalThis.window = { isSecureContext: true, AudioContext: FakeAudioContext };
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia: async () => openMicStream() } },
    configurable: true,
  });
});

afterEach(() => {
  mock.timers.reset();
  for (const key of ['RTCPeerConnection', 'MediaStream', 'document', 'window']) delete globalThis[key];
});

// Lets promises (connection set-up, stats) finish.
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// Moves the clock on in small steps, letting promises finish along the way.
async function wait(ms) {
  for (let t = 0; t < ms; t += 120) {
    mock.timers.tick(120);
    await settle();
  }
}

// You ('a') in voice with one other player. Who makes the offers goes by player id: you do to
// 'b', and '0' does to you.
async function setup({ them = 'b', theirSid = 'zzzzzzzzzzzz', theirMuted = false } = {}) {
  const sent = [];
  const toasts = [];
  let changes = 0;
  const voice = createVoice({ send: (m) => sent.push(m), changed: () => changes++, toast: (t) => toasts.push(t) });
  voice.onState({ you: 'a', voice: {}, players: [{ id: 'a', online: true }] });
  await voice.join();
  voice.onIce({ servers: [] });
  await settle();
  const members = { a: { sid: voice.sid, muted: false }, [them]: { sid: theirSid, muted: theirMuted } };
  const state = () => ({ you: 'a', voice: members, players: [{ id: 'a', online: true }, { id: them, online: true }] });
  voice.onState(state());
  await settle();
  return { voice, sent, toasts, members, state, changes: () => changes };
}

// Makes your connection to '0', as the side that answers: their offer arrives.
async function answerOffer(voice, theirSid) {
  voice.onSignal({ from: '0', sid: theirSid, data: { description: { type: 'offer', sdp: 'offer' } } });
  await settle();
  return pcs.at(-1);
}

test('voice in the browser: a connection that is up but brings no sound is started again', async () => {
  const { voice, sent } = await setup({ theirSid: 'zzzzzzzzzzzz' }); // you make the offers
  assert.equal(pcs.length, 1);
  const pc = pcs[0];
  pc.connectionState = 'connected';
  // Sound arriving: nothing happens.
  for (let i = 0; i < 10; i++) {
    pc.packets += 100;
    await wait(1000);
  }
  assert.equal(pcs.length, 1, 'kept while sound arrives');
  assert.ok(!voice.trouble.has('b'));
  // Sound stops arriving, though the connection says it is still up.
  await wait(6000);
  assert.equal(pcs.length, 1, 'not straight away');
  assert.ok(!voice.trouble.has('b'));
  await wait(11000);
  assert.ok(voice.trouble.has('b'), 'their badge shows their voice is not getting through');
  assert.equal(pcs.length, 2, 'a new connection is made');
  assert.equal(pc.connectionState, 'closed');
  assert.equal(sent.filter((m) => m.t === 'rtc' && m.data.description?.type === 'offer').length, 2);
  // The new connection works: the badge is back to normal.
  pcs[1].connectionState = 'connected';
  pcs[1].remoteDescription = { type: 'answer' };
  for (let i = 0; i < 4; i++) {
    pcs[1].packets += 100;
    await wait(1000);
  }
  assert.ok(!voice.trouble.has('b'));
  voice.leave();
});

test('voice in the browser: the side that answers asks the other side to start again', async () => {
  const theirSid = '000000000000';
  const { voice, sent } = await setup({ them: '0', theirSid }); // they make the offers
  assert.equal(pcs.length, 0);
  const pc = await answerOffer(voice, theirSid);
  assert.equal(pc.transceivers[0].direction, 'sendrecv');
  assert.equal(pc.transceivers[0].sender.track, mics[0], 'your microphone goes out on it');
  pc.connectionState = 'connected';
  pc.packets = 50;
  await wait(2000);
  // Nothing more arrives.
  await wait(6000);
  assert.ok(!sent.some((m) => m.data?.restart), 'not straight away');
  await wait(8000);
  assert.ok(sent.some((m) => m.t === 'rtc' && m.to === '0' && m.data.restart), 'asked them to start again');
  // Their new offer replaces the connection; if that one brings no sound either, the next ask waits longer.
  const asks = () => sent.filter((m) => m.data?.restart).length;
  const pc2 = await answerOffer(voice, theirSid);
  assert.equal(pc.connectionState, 'closed');
  pc2.connectionState = 'connected'; // up, but no sound at all comes through it
  await wait(2500);
  const before = asks();
  await wait(14000);
  assert.equal(asks(), before, 'waits longer the second time');
  await wait(10000);
  assert.equal(asks(), before + 1);
  voice.leave();
});

test('voice in the browser: someone who is muted is not mistaken for a broken connection', async () => {
  const { voice, sent } = await setup({ theirMuted: true });
  pcs[0].connectionState = 'connected';
  await wait(40000);
  assert.equal(pcs.length, 1);
  assert.ok(!voice.trouble.has('b'));
  assert.equal(sent.filter((m) => m.data?.restart).length, 0);
  voice.leave();
});

test('voice in the browser: each connection is given the microphone as it is now', async () => {
  const theirSid = '000000000000';
  const { voice } = await setup({ them: '0', theirSid });
  const pc = await answerOffer(voice, theirSid);
  pc.connectionState = 'connected';
  // The connection lost its microphone somehow.
  pc.transceivers[0].sender.track = null;
  pc.packets = 10;
  await wait(2500);
  assert.equal(pc.transceivers[0].sender.track, mics[0]);
  voice.leave();
});

test('voice in the browser: a microphone the phone silenced is opened again, at most twice', async () => {
  const { voice } = await setup();
  pcs[0].connectionState = 'connected';
  pcs[0].remoteDescription = { type: 'answer' };
  assert.equal(mics.length, 1);
  // After a phone call, say, the phone silences the microphone, and every one opened after it.
  silenced = true;
  mics[0].muted = true;
  await wait(3000);
  assert.equal(mics.length, 1, 'not straight away');
  await wait(4000);
  assert.equal(mics.length, 2, 'opened again');
  assert.equal(mics[0].readyState, 'ended', 'the old one is stopped');
  assert.equal(pcs[0].transceivers[0].sender.track, mics[1], 'the new one goes out on the connection');
  // Still silenced: one more try, 30 seconds after the first, then it stops trying.
  await wait(20000);
  assert.equal(mics.length, 2);
  await wait(15000);
  assert.equal(mics.length, 3);
  await wait(70000);
  assert.equal(mics.length, 3, 'stops after two tries');
  // Once a microphone works again, a later silencing gets its tries again.
  mics[2].muted = false;
  await wait(2500);
  mics[2].muted = true;
  await wait(6000);
  assert.equal(mics.length, 4);
  voice.leave();
});

test('voice in the browser: a silenced microphone is left alone while muted or in the background', async () => {
  const { voice } = await setup();
  mics[0].muted = true;
  doc.visibilityState = 'hidden';
  await wait(10000);
  assert.equal(mics.length, 1);
  doc.visibilityState = 'visible';
  await voice.toggleMute(); // muted
  await wait(10000);
  assert.equal(mics.length, 1);
  voice.leave();
});

test('voice in the browser: when someone asks to start again because they cannot hear you, a silenced microphone is opened at once', async () => {
  const { voice, members } = await setup();
  pcs[0].connectionState = 'connected';
  mics[0].muted = true;
  voice.onSignal({ from: 'b', sid: members.b.sid, data: { restart: true } });
  await settle();
  assert.equal(mics.length, 2);
  voice.leave();
});

test('voice in the browser: someone in voice you never connect to shows as not getting through', async () => {
  const theirSid = '000000000000';
  const { voice, changes } = await setup({ them: '0', theirSid }); // they make the offers, but none arrives
  const before = changes();
  await wait(3000);
  assert.ok(!voice.trouble.has('0'), 'not straight away');
  await wait(4000);
  assert.ok(voice.trouble.has('0'));
  assert.ok(changes() > before, 'the page is redrawn to show it');
  voice.leave();
  assert.equal(voice.trouble.size, 0);
});

test('voice in the browser: audio the browser will not play without a tap says so, once in a while', async () => {
  let plays = 0;
  doc.createElement = (tag) =>
    tag === 'div'
      ? { appendChild: (child) => child }
      : {
          remove() {},
          paused: true,
          play: () => {
            plays++;
            return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
          },
        };
  const { voice, toasts } = await setup();
  pcs[0].connectionState = 'connected';
  pcs[0].ontrack({ streams: [{ id: 'their-sound' }], track: {} });
  await wait(2500);
  assert.ok(plays >= 2, 'tried again');
  assert.deepEqual(toasts, ['Tap anywhere to hear voice chat.']);
  await wait(10000);
  assert.equal(toasts.length, 1, 'not every time');
  voice.leave();
});
