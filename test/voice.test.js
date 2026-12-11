import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validSid, cleanSignal, turnServers } from '../src/voice.js';

test('voice: session ids are short random-looking strings', () => {
  assert.ok(validSid('k3j9x0a1b2c3'));
  assert.ok(!validSid('short'));
  assert.ok(!validSid('ABCDEFGHIJKL'));
  assert.ok(!validSid('<script>alert(1)'));
  assert.ok(!validSid(null));
});

test('voice: only offers, answers and network addresses are passed between players', () => {
  const offer = { description: { type: 'offer', sdp: 'v=0\r\n...' } };
  assert.deepEqual(cleanSignal(offer), offer);
  assert.deepEqual(cleanSignal({ description: { type: 'answer', sdp: 'v=0', extra: 'dropped' } }), {
    description: { type: 'answer', sdp: 'v=0' },
  });
  const candidate = { candidate: 'candidate:1 1 udp 2122260223 abc.local 54400 typ host', sdpMid: '0', sdpMLineIndex: 0 };
  assert.deepEqual(cleanSignal({ candidate }), {
    candidate: { ...candidate, usernameFragment: null },
  });
  assert.deepEqual(cleanSignal({ restart: true, sneaky: 'dropped' }), { restart: true });

  for (const bad of [
    null,
    'hello',
    {},
    { description: { type: 'rollback', sdp: '' } },
    { description: { type: 'offer', sdp: 'x'.repeat(20001) } },
    { description: { type: 'offer', sdp: 42 } },
    { candidate: { candidate: 'x'.repeat(2000) } },
    { candidate: { candidate: 'ok', sdpMLineIndex: -1 } },
    { candidate: { candidate: 'ok', sdpMid: { evil: true } } },
    { candidate: 'not an object' },
    { restart: 'yes' },
  ]) {
    assert.equal(cleanSignal(bad), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test('voice: the TURN relay stays off unless a key is set', async () => {
  assert.equal(await turnServers({}), null);
  assert.equal(await turnServers({ TURN_KEY_ID: 'abc' }), null);
  assert.equal(await turnServers(undefined), null);
});
