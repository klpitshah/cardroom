// Passing hosting on, and dealing the next round by itself after a short pause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoom, join, handle, view, takeEvents, autoDeal, actingHost, HOLD_MS, AUTO_DEAL_MS } from '../src/room.js';

const T = (n) => `token-${String(n).padStart(12, '0')}`;
const user = (id, username) => ({ id, username, pic: null });

function room(names, game = 'declare') {
  const r = createRoom({ code: 'HOSTY', game, hostToken: T(1) });
  const ids = names.map((n, i) => join(r, T(i + 1), n, user(i + 1, n)));
  return { r, ids, online: new Set(ids) };
}

function declareRound({ r, online }, by = r.hostId) {
  handle(r, by, { t: 'start' }, online);
  handle(r, r.round.order[r.round.turn], { t: 'act', action: { type: 'declare' } }, online);
  assert.equal(r.phase, 'roundEnd');
}

test('the host sitting out makes the next player dealt in the host', () => {
  const { r, ids, online } = room(['asha', 'ravi', 'meera']);
  const [asha, ravi] = ids;
  assert.equal(r.hostId, asha);
  handle(r, asha, { t: 'sit', out: true }, online);
  assert.equal(r.hostId, ravi);
  assert.deepEqual(
    { kind: r.notice.kind, pid: r.notice.pid, by: r.notice.by, why: r.notice.why },
    { kind: 'host', pid: ravi, by: asha, why: 'sat-out' },
  );
  assert.ok(takeEvents(r).some((e) => e.kind === 'host' && e.name === 'ravi'));
  // Coming back in doesn't take hosting back.
  handle(r, asha, { t: 'sit', out: false }, online);
  assert.equal(r.hostId, ravi);
});

test('hosting skips players who are away or sitting out', () => {
  const { r, ids } = room(['asha', 'ravi', 'meera', 'tara']);
  const [asha, ravi, meera, tara] = ids;
  handle(r, meera, { t: 'sit', out: true }, new Set(ids));
  const online = new Set([asha, meera, tara]); // ravi is away
  handle(r, asha, { t: 'sit', out: true }, online);
  assert.equal(r.hostId, tara);
});

test('a player sitting out does not pass hosting on', () => {
  const { r, ids, online } = room(['asha', 'ravi', 'meera']);
  handle(r, ids[1], { t: 'sit', out: true }, online);
  assert.equal(r.hostId, ids[0]);
});

test('the host can make someone else the host; nobody else can', () => {
  const { r, ids, online } = room(['asha', 'ravi', 'meera']);
  const [asha, ravi, meera] = ids;
  assert.throws(() => handle(r, ravi, { t: 'make-host', pid: meera }, online), /Only the host/);
  handle(r, asha, { t: 'make-host', pid: meera }, online);
  assert.equal(r.hostId, meera);
  assert.equal(r.notice.why, 'given');
  assert.equal(view(r, asha, online).hostId, meera);
  assert.throws(() => handle(r, asha, { t: 'start' }, online), /Only the host/);
  assert.throws(() => handle(r, meera, { t: 'make-host', pid: 'p99' }, online), /left/);
});

test('the host leaving hands hosting to a player dealt in', () => {
  const { r, ids, online } = room(['asha', 'ravi', 'meera']);
  handle(r, ids[1], { t: 'sit', out: true }, online);
  handle(r, ids[0], { t: 'leave' }, online);
  assert.equal(r.hostId, ids[2]);
});

test('when the host is away, someone dealt in acts as host', () => {
  const { r, ids } = room(['asha', 'ravi', 'meera']);
  handle(r, ids[1], { t: 'sit', out: true }, new Set(ids));
  assert.equal(actingHost(r, new Set([ids[1], ids[2]])), ids[2]);
});

test('after a round, the last hand is kept and the next round is dealt by itself', () => {
  const g = room(['asha', 'ravi', 'meera']);
  const { r, ids, online } = g;
  declareRound(g);
  const ended = Date.now();
  const v = view(r, ids[0], online, ended);
  assert.ok(v.finalTable, 'the last hand, for the hold');
  assert.equal(v.holdMs, HOLD_MS);
  assert.ok(v.autoDealIn > HOLD_MS && v.autoDealIn <= HOLD_MS + AUTO_DEAL_MS);
  assert.equal(autoDeal(r, ended + 1000), false, 'not yet');
  assert.equal(r.phase, 'roundEnd');
  assert.equal(autoDeal(r, ended + HOLD_MS + AUTO_DEAL_MS + 10), true);
  assert.equal(r.phase, 'playing');
  assert.equal(r.roundNo, 2);
  assert.equal(view(r, ids[0], online).finalTable, null);
});

test('anyone can stop the next deal; then the host deals', () => {
  const g = room(['asha', 'ravi', 'meera']);
  const { r, ids, online } = g;
  declareRound(g);
  handle(r, ids[2], { t: 'stop-deal' }, online);
  const v = view(r, ids[0], online);
  assert.equal(v.autoDealIn, null);
  assert.deepEqual(v.autoStop, { by: ids[2] });
  assert.equal(autoDeal(r, Date.now() + 60_000), false);
  handle(r, ids[0], { t: 'start' }, online);
  assert.equal(r.phase, 'playing');
  // The next round's end counts down again.
  handle(r, r.round.order[r.round.turn], { t: 'act', action: { type: 'declare' } }, online);
  assert.ok(view(r, ids[0], online).autoDealIn > 0);
  assert.equal(view(r, ids[0], online).autoStop, null);
});

test('changing settings after a round stops the next deal', () => {
  const g = room(['asha', 'ravi', 'meera']);
  declareRound(g);
  handle(g.r, g.ids[0], { t: 'settings', settings: { penalty: 60 } }, g.online);
  assert.equal(view(g.r, g.ids[0], g.online).autoDealIn, null);
});

test('no auto-deal after the last round, after ending the game, or with too few dealt in', () => {
  const g = room(['asha', 'ravi', 'meera']);
  const { r, ids, online } = g;
  declareRound(g);
  handle(r, ids[0], { t: 'end' }, online);
  assert.equal(r.autoDeal, null);
  assert.equal(view(r, ids[0], online).autoDealIn, null);

  const h = room(['asha', 'ravi', 'meera']);
  declareRound(h);
  handle(h.r, h.ids[1], { t: 'sit', out: true }, h.online);
  handle(h.r, h.ids[2], { t: 'sit', out: true }, h.online);
  assert.equal(autoDeal(h.r, Date.now() + 60_000), false, 'only one player dealt in');
  assert.equal(h.r.phase, 'roundEnd');

  // Kachuful with 1 card most: rounds 1 card, then done.
  const k = room(['asha', 'ravi'], 'kachuful');
  handle(k.r, k.ids[0], { t: 'settings', settings: { maxCards: 1 } }, k.online);
  handle(k.r, k.ids[0], { t: 'start' }, k.online);
  while (k.r.phase === 'playing') {
    const t = view(k.r, k.r.round.order[k.r.round.turn], k.online).table;
    const action = t.step === 'bid' ? { type: 'bid', n: t.forbidden === 0 ? 1 : 0 } : { type: 'play', card: t.playable[0] };
    handle(k.r, t.turn, { t: 'act', action }, k.online);
  }
  assert.equal(view(k.r, k.ids[0], k.online).lastRound, true);
  assert.equal(view(k.r, k.ids[0], k.online).autoDealIn, null);
});

test('the host sets the pause before the scores and when the next round deals', () => {
  const g = room(['asha', 'ravi', 'meera']);
  const { r, ids, online } = g;
  const [asha, ravi] = ids;
  // Every game has them, with the defaults.
  assert.equal(r.settings.pause, 3);
  assert.equal(r.settings.nextDeal, 3);
  for (const game of ['kachuful', 'kaaditiri', 'penfight']) {
    const other = room(['asha', 'ravi', 'meera', 'neha'], game).r;
    assert.equal(other.settings.pause, 3, game);
    assert.equal(other.settings.nextDeal, 3, game);
  }
  assert.throws(() => handle(r, ravi, { t: 'settings', settings: { pause: 5 } }, online), /Only the host/);
  // Kept within range, and the next deal only on the allowed steps (the nearest one).
  handle(r, asha, { t: 'settings', settings: { pause: 99, nextDeal: 7 } }, online);
  assert.equal(r.settings.pause, 15);
  assert.equal(r.settings.nextDeal, 8);
  handle(r, asha, { t: 'settings', settings: { pause: 6, nextDeal: 10 } }, online);
  assert.equal(r.settings.decks, 1, "the game's own settings are kept");
  declareRound(g);
  const ended = Date.now();
  const v = view(r, asha, online, ended);
  assert.equal(v.holdMs, 6000);
  assert.ok(v.autoDealIn > 15000 && v.autoDealIn <= 16000);
  assert.equal(autoDeal(r, ended + 15000), false, 'not yet');
  assert.equal(autoDeal(r, ended + 16010), true);
  assert.equal(r.roundNo, 2);
});

test('with the next deal off, the host deals, and a pause of 0 shows the scores at once', () => {
  const g = room(['asha', 'ravi']);
  const { r, ids, online } = g;
  handle(r, ids[0], { t: 'settings', settings: { pause: 0, nextDeal: 0 } }, online);
  declareRound(g);
  const v = view(r, ids[0], online);
  assert.equal(v.holdMs, 0);
  assert.equal(v.autoDealIn, null);
  assert.equal(v.autoStop, null, 'nobody stopped it');
  assert.equal(autoDeal(r, Date.now() + 120000), false);
  assert.equal(r.phase, 'roundEnd');
});

test('a room made before these settings uses the defaults', () => {
  const g = room(['asha', 'ravi']);
  const { r, ids, online } = g;
  delete r.settings.pause;
  delete r.settings.nextDeal;
  declareRound(g);
  const v = view(r, ids[0], online);
  assert.equal(v.holdMs, HOLD_MS);
  assert.ok(v.autoDealIn > HOLD_MS && v.autoDealIn <= HOLD_MS + AUTO_DEAL_MS);
});
