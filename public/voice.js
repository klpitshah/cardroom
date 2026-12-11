// Live voice chat for the players at a table.
//
// Audio goes straight between players' browsers (WebRTC), so it costs nothing to run. The room
// server only passes along the short messages two browsers need to find each other. Every pair of
// players in voice has its own connection, which is fine for audio at table sizes (up to 12).
//
// For each pair, one side (decided by comparing ids, so both agree) makes the offer and the other
// answers. Each connection carries one two-way audio track. Muting just silences your track, and
// turning the microphone on later swaps it in, so a connection never has to be set up twice.
//
// Keeping it working without a refresh (phones especially):
// - A connection that hasn't connected after a few seconds, or has dropped, is started again. The
//   side that makes offers does it; the other side asks it to. Messages sent while someone's link
//   to the room was down are lost, and this is what recovers from that.
// - When the page comes back from the background, or on any tap, paused audio is played again,
//   and a microphone the phone took away (a call, another app) is opened again.
// - A connection can also stay up while sound stops coming through it in one direction (you hear
//   them, they don't hear you). Every couple of seconds each connection is checked: if nothing has
//   arrived from someone who isn't muted for a while, that connection is started again. Audio the
//   browser paused is played again, every connection is given the microphone as it is now, and a
//   microphone the phone has silenced (after a call, say) is opened again.

const DEFAULT_ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
const GRACE_MS = 10000; // if someone's link to the room drops, keep their audio this long
const SPEAK_LEVEL = 0.03; // how loud counts as speaking (0 to 1)
const SPEAK_HOLD_MS = 450; // keep the speaking ring on through short pauses
const RESTART_MS = 10000; // a connection not working for this long is started again (longer after
const MAX_WAIT_MS = 60000; //   each try that fails, up to this)
const ASK_MS = 16000; // ...or, on the answering side, the other side is asked to
const CHECK_MS = 2000; // how often each connection's sound, paused audio and the microphone are checked
const SILENT_MS = 5000; // nothing heard from someone unmuted for this long: their connection isn't working
//   (sound keeps arriving even when they say nothing: silence is sent too)
const MIC_DEAD_MS = 4000; // a microphone giving no sound for this long (page in front, not muted) is opened again
const MIC_RETRY_MS = 30000; // ...but not more often than this
const TAP_HINT_MS = 30000;
const TROUBLE_MS = 4000; // sound not getting through for this long: their microphone badge says so

const randomSid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

// send(msg): sends to the room, returning whether it could. changed(): something the controls show
// has changed.
export function createVoice({ send, changed, toast }) {
  const v = {
    active: false, // you are in voice
    joining: false,
    muted: false,
    noMic: false, // listening only: no microphone, or it is blocked
    sid: null,
    speaking: new Set(), // player ids speaking right now
    trouble: new Set(), // player ids whose sound isn't getting through to you right now
  };
  let me = null;
  let members = {}; // the room's latest list of who is in voice
  const peers = new Map(); // pid -> { pid, sid, initiator, pc, chain, pending, audio, missingSince, born, okAt, askedAt, fails }
  let mic = null; // your microphone stream
  let reopening = false;
  let iceServers = DEFAULT_ICE;
  let iceReady = Promise.resolve();
  let iceDone = null;
  let audioCtx = null;
  const meters = new Map(); // pid -> { analyser, data, loudAt }
  let poll = null;
  let audioBox = null;
  let checkedAt = 0;
  let micDeadSince = null;
  let micTriedAt = 0;
  let micTries = 0;
  let tapHintAt = 0;
  const badSince = new Map(); // pid -> since when their sound hasn't been getting through

  const micTrack = () => mic?.getAudioTracks()[0] ?? null;

  function micError(err) {
    if (!navigator.mediaDevices?.getUserMedia) {
      return window.isSecureContext
        ? "This browser can't use a microphone here. You can still listen."
        : 'Browsers only allow the microphone on secure (https) links. You can still listen.';
    }
    if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
      return "Microphone access is blocked, so you're listening only. You can allow it in the browser's site settings.";
    }
    if (err?.name === 'NotFoundError') return "No microphone was found, so you're listening only.";
    return "The microphone couldn't start, so you're listening only.";
  }

  async function openMic() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no getUserMedia');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    // The phone can take the microphone away (a call, another app, headphones unplugged).
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => track === micTrack() && reopenMic());
    return stream;
  }

  // Puts a new microphone track on every connection, keeping mute as it was.
  function useMic(stream) {
    for (const track of mic?.getTracks() ?? []) if (!stream?.getTracks().includes(track)) track.stop();
    mic = stream;
    const track = micTrack();
    if (track) track.enabled = !v.muted;
    for (const peer of peers.values()) {
      peer.pc?.getTransceivers()[0]?.sender.replaceTrack(track).catch(() => {});
    }
    if (mic && me) meter(me, mic);
  }

  async function reopenMic() {
    if (!v.active || v.noMic || reopening) return;
    reopening = true;
    try {
      useMic(await openMic());
    } catch (err) {
      useMic(null);
      v.noMic = true;
      v.muted = true;
      toast(micError(err));
      announce();
      changed();
    }
    reopening = false;
  }

  function announce() {
    if (v.active) send({ t: 'voice', on: true, muted: v.muted, sid: v.sid });
  }

  function startAudio() {
    if (!audioCtx || audioCtx.state === 'closed') audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') audioCtx.resume?.().catch(() => {});
  }

  // ----- joining and leaving -----

  async function join() {
    if (v.active || v.joining) return;
    v.joining = true;
    changed();
    // Started from the tap, so the browser lets it play sound.
    startAudio();
    try {
      mic = await openMic();
      v.noMic = false;
    } catch (err) {
      mic = null;
      v.noMic = true;
      toast(micError(err));
    }
    v.joining = false;
    v.active = true;
    v.muted = v.noMic;
    v.sid = randomSid();
    if (mic && me) meter(me, mic);
    iceReady = new Promise((resolve) => {
      iceDone = resolve;
      setTimeout(resolve, 2500); // no answer: use the free STUN servers
    });
    send({ t: 'ice' });
    announce();
    poll ??= setInterval(tick, 120);
    changed();
  }

  function leave({ quiet = false } = {}) {
    if (!v.active && !v.joining) return;
    if (!quiet) send({ t: 'voice', on: false });
    for (const pid of [...peers.keys()]) closePeer(pid);
    for (const track of mic?.getTracks() ?? []) track.stop();
    mic = null;
    meters.clear();
    clearInterval(poll);
    poll = null;
    Object.assign(v, { active: false, joining: false, muted: false, noMic: false, sid: null, trouble: new Set() });
    badSince.clear();
    micDeadSince = null;
    micTries = 0;
    v.speaking.clear();
    markSpeaking();
    changed();
  }

  async function toggleMute() {
    if (!v.active) return;
    if (v.noMic) {
      // Listening only: try the microphone again (they may have allowed it since).
      let stream;
      try {
        stream = await openMic();
      } catch (err) {
        toast(micError(err));
        return;
      }
      v.noMic = false;
      v.muted = false;
      useMic(stream);
    } else {
      v.muted = !v.muted;
      const track = micTrack();
      if (track) track.enabled = !v.muted;
    }
    announce();
    changed();
  }

  // ----- keeping it going -----

  // The page is back in front, or was tapped: play anything the browser paused, and get the
  // microphone back if the phone took it.
  function wake() {
    if (!v.active) return;
    startAudio();
    for (const peer of peers.values()) {
      if (peer.audio?.paused) peer.audio.play().catch(() => {});
    }
    if (mic && micTrack()?.readyState === 'ended') reopenMic();
  }

  // Our link to the room came back: anything sent while it was down was lost, so connections that
  // aren't working start again now rather than after a wait.
  function reconnected() {
    if (!v.active) return;
    for (const peer of [...peers.values()]) {
      if (!working(peer)) fix(peer, Date.now());
    }
  }

  const working = (peer) => {
    const state = peer.pc?.connectionState ?? peer.pc?.iceConnectionState;
    return state === 'connected' || state === 'completed';
  };
  // Connected, and sound is getting through (see checkSound).
  const healthy = (peer) => working(peer) && !peer.silent;

  // Starts a connection again (the side that makes offers), or asks the other side to.
  function fix(peer, now) {
    if (peer.initiator) {
      if (members[peer.pid]?.sid !== peer.sid) return;
      closePeer(peer.pid);
      createPeer(peer.pid, peer.sid, true).fails = peer.fails + 1;
    } else if (now - (peer.askedAt ?? 0) > RESTART_MS) {
      peer.askedAt = now;
      signal(peer, { restart: true });
    }
  }

  // ----- messages from the room -----

  function onIce(msg) {
    if (Array.isArray(msg.servers) && msg.servers.length) iceServers = msg.servers;
    iceDone?.();
  }

  // Sent along when (re)joining the room, so after a dropped connection the room knows at once
  // that we are still in voice, with the same session, and the audio (which doesn't go through
  // the room) carries on.
  function current() {
    return v.active ? { sid: v.sid, muted: v.muted } : null;
  }

  function onState(state) {
    me = state.you;
    members = state.voice ?? {};
    if (!v.active) return;
    const now = Date.now();
    for (const [pid, m] of Object.entries(members)) {
      if (pid === me) continue;
      const peer = peers.get(pid);
      if (peer && peer.sid !== m.sid) closePeer(pid);
      if (!peers.has(pid) && isInitiator(pid, m.sid)) createPeer(pid, m.sid, true);
      if (peers.has(pid)) peers.get(pid).missingSince = null;
    }
    for (const peer of [...peers.values()]) {
      if (members[peer.pid]) continue;
      // Still at the table but not in voice: they left it, so hang up now. Otherwise their link
      // to the room has dropped, and the audio may well still be working, so give it a moment.
      const online = state.players.find((p) => p.id === peer.pid)?.online;
      if (online) closePeer(peer.pid);
      else peer.missingSince ??= now;
    }
  }

  function onSignal(msg) {
    if (!v.active || !msg?.data) return;
    let peer = peers.get(msg.from);
    if (msg.data.restart) {
      // They can't hear us: maybe our microphone has stopped.
      checkMic(Date.now(), true);
      // The other side's connection to us isn't working: start it again.
      if (peer?.initiator && peer.sid === msg.sid && Date.now() - peer.born > 3000) fix(peer, Date.now());
      else if (!peer && members[msg.from]?.sid === msg.sid && isInitiator(msg.from, msg.sid)) createPeer(msg.from, msg.sid, true);
      return;
    }
    if (msg.data.description?.type === 'offer') {
      // A new offer always means a new connection. If the old one wasn't working, count the try.
      const fails = peer && !healthy(peer) ? peer.fails + 1 : 0;
      if (peer) closePeer(msg.from);
      peer = createPeer(msg.from, msg.sid, false);
      peer.fails = fails;
    }
    if (!peer || peer.sid !== msg.sid) return;
    peer.chain = peer.chain.then(() => handleSignal(peer, msg.data)).catch(() => {});
  }

  // ----- connections -----

  const isInitiator = (pid, sid) => `${me}:${v.sid}` < `${pid}:${sid}`;

  function signal(peer, data) {
    send({ t: 'rtc', to: peer.pid, sid: peer.sid, data });
  }

  function createPeer(pid, sid, initiator) {
    const now = Date.now();
    const peer = {
      pid,
      sid,
      initiator,
      pc: null,
      chain: null,
      pending: [],
      audio: null,
      missingSince: null,
      born: now,
      okAt: now,
      askedAt: 0,
      fails: 0,
      packets: 0, // audio packets received so far
      heardAt: null, // when the last new packet was seen (null: not counting right now)
      silent: false, // connected, but nothing has arrived for SILENT_MS
      checking: false,
    };
    peers.set(pid, peer);
    peer.chain = iceReady.then(async () => {
      if (peers.get(pid) !== peer) return;
      const pc = new RTCPeerConnection({ iceServers });
      peer.pc = pc;
      pc.onicecandidate = (e) => e.candidate && signal(peer, { candidate: e.candidate.toJSON() });
      pc.ontrack = (e) => play(peer, e.streams[0] ?? new MediaStream([e.track]));
      if (initiator) {
        pc.addTransceiver(micTrack() ?? 'audio', { direction: 'sendrecv' });
        await pc.setLocalDescription(await pc.createOffer());
        signal(peer, { description: pc.localDescription.toJSON() });
      }
    });
    peer.chain.catch(() => {});
    return peer;
  }

  async function handleSignal(peer, data) {
    const pc = peer.pc;
    if (!pc || peers.get(peer.pid) !== peer) return;
    if (data.description) {
      await pc.setRemoteDescription(data.description);
      if (data.description.type === 'offer') {
        const transceiver = pc.getTransceivers()[0];
        if (transceiver) {
          transceiver.direction = 'sendrecv';
          await transceiver.sender.replaceTrack(micTrack());
        }
        await pc.setLocalDescription(await pc.createAnswer());
        signal(peer, { description: pc.localDescription.toJSON() });
      }
      for (const c of peer.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    } else if (data.candidate) {
      if (!pc.remoteDescription) peer.pending.push(data.candidate);
      else await pc.addIceCandidate(data.candidate).catch(() => {});
    }
  }

  function closePeer(pid) {
    const peer = peers.get(pid);
    if (!peer) return;
    peers.delete(pid);
    try {
      peer.pc?.close();
    } catch {}
    peer.audio?.remove();
    meters.delete(pid);
    v.speaking.delete(pid);
  }

  function play(peer, stream) {
    if (peers.get(peer.pid) !== peer) return;
    if (!audioBox) {
      audioBox = document.createElement('div');
      audioBox.hidden = true;
      document.body.append(audioBox);
    }
    peer.audio ??= audioBox.appendChild(document.createElement('audio'));
    peer.audio.autoplay = true;
    peer.audio.srcObject = stream;
    // If the browser won't play it yet, the next tap does (see wake).
    peer.audio.play().catch(() => {});
    meter(peer.pid, stream);
  }

  // ----- who is speaking -----

  function meter(pid, stream) {
    if (!audioCtx) return;
    try {
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
      meters.set(pid, { analyser, data: new Uint8Array(analyser.fftSize), loudAt: 0 });
    } catch {}
  }

  function tick() {
    const now = Date.now();
    const before = [...v.speaking].join();
    v.speaking.clear();
    for (const [pid, m] of meters) {
      if (pid === me && v.muted) continue;
      m.analyser.getByteTimeDomainData(m.data);
      let sum = 0;
      for (const x of m.data) sum += ((x - 128) / 128) ** 2;
      if (Math.sqrt(sum / m.data.length) > SPEAK_LEVEL) m.loudAt = now;
      if (now - m.loudAt < SPEAK_HOLD_MS) v.speaking.add(pid);
    }
    if ([...v.speaking].join() !== before) markSpeaking();
    if (now - checkedAt >= CHECK_MS) {
      checkedAt = now;
      checkUp(now);
    }
    for (const peer of [...peers.values()]) {
      // Someone left voice (or their room link has been down too long).
      if (peer.missingSince) {
        if (now - peer.missingSince > GRACE_MS) closePeer(peer.pid);
        continue;
      }
      // A connection that never connected, dropped and didn't come back by itself, or is up with
      // no sound coming through it (counted from the last sound). With no sound, either side may be
      // the only one to notice, so both act after the same wait, longer after each try.
      const backoff = Math.min(MAX_WAIT_MS, RESTART_MS * (1 + peer.fails));
      if (healthy(peer)) {
        peer.okAt = now;
        // Start the waits over only once sound has really come through (or they're muted).
        if (peer.packets > 0 || members[peer.pid]?.muted) peer.fails = 0;
      } else if (peer.silent ? now - peer.heardAt > backoff : now - peer.okAt > (peer.initiator ? backoff : ASK_MS)) {
        fix(peer, now);
      }
    }
  }

  // Every CHECK_MS: the sound on each connection, paused audio, and the microphone.
  function checkUp(now) {
    const track = micTrack();
    for (const peer of peers.values()) {
      // Every connection sends the microphone as it is now.
      const sender = peer.pc?.remoteDescription ? peer.pc.getTransceivers()[0]?.sender : null;
      if (sender && sender.track !== track) sender.replaceTrack(track).catch(() => {});
      // Audio the browser paused, or wouldn't start without a tap.
      if (peer.audio?.paused && peer.audio.srcObject) {
        peer.audio.play().catch((err) => {
          if (err?.name === 'NotAllowedError' && now - tapHintAt > TAP_HINT_MS) {
            tapHintAt = now;
            toast('Tap anywhere to hear voice chat.');
          }
        });
      }
      checkSound(peer, now);
    }
    checkMic(now);
    // Whose sound isn't getting through (their badge shows it once it has lasted a few seconds).
    const trouble = new Set();
    for (const pid of Object.keys(members)) {
      if (pid === me) continue;
      const peer = peers.get(pid);
      if (peer && healthy(peer)) {
        badSince.delete(pid);
        continue;
      }
      if (!badSince.has(pid)) badSince.set(pid, now);
      if (now - badSince.get(pid) >= TROUBLE_MS) trouble.add(pid);
    }
    for (const pid of [...badSince.keys()]) if (!members[pid]) badSince.delete(pid);
    if ([...trouble].sort().join() !== [...v.trouble].sort().join()) {
      v.trouble = trouble;
      changed();
    }
  }

  // A microphone that ended, or that the phone has silenced (it can stay that way after a call or
  // Siri), is opened again while the page is in front and you aren't muted: after a few seconds,
  // or at once when someone can't hear you. At most twice in a row, 30 seconds apart.
  function checkMic(now, urgent = false) {
    const track = micTrack();
    const broken = track && !v.muted && document.visibilityState === 'visible' && (track.readyState === 'ended' || track.muted);
    if (!broken) {
      micDeadSince = null;
      if (track && track.readyState === 'live' && !track.muted) micTries = 0;
      return;
    }
    micDeadSince ??= now;
    if (reopening || micTries >= 2 || now - micTriedAt < MIC_RETRY_MS) return;
    if (urgent || now - micDeadSince >= MIC_DEAD_MS) {
      micTriedAt = now;
      micTries += 1;
      micDeadSince = null;
      reopenMic();
    }
  }

  // Whether sound is arriving on a connection: the number of audio packets received should keep
  // going up while the other person is in voice and not muted (a muted microphone still sends
  // silence, but don't count on it).
  function checkSound(peer, now) {
    const m = members[peer.pid];
    if (!working(peer) || !m || m.muted) {
      peer.heardAt = null;
      peer.silent = false;
      return;
    }
    peer.heardAt ??= now;
    if (peer.checking || !peer.pc.getStats) return;
    peer.checking = true;
    peer.pc
      .getStats()
      .then((stats) => {
        let packets = 0;
        stats.forEach((s) => {
          if (s.type === 'inbound-rtp' && (s.kind ?? s.mediaType) === 'audio') packets += s.packetsReceived ?? 0;
        });
        if (peer.heardAt == null) return; // they muted meanwhile
        if (packets > peer.packets) {
          peer.packets = packets;
          peer.heardAt = Date.now();
        }
        peer.silent = Date.now() - peer.heardAt > SILENT_MS;
      })
      .catch(() => {})
      .finally(() => {
        peer.checking = false;
      });
  }

  // Rings the avatars of people speaking. Called after every redraw too.
  function markSpeaking() {
    for (const el of document.querySelectorAll('.avatar[data-pid]')) {
      el.classList.toggle('speaking', v.speaking.has(el.dataset.pid));
    }
  }

  return Object.assign(v, { join, leave, toggleMute, onIce, current, onState, onSignal, markSpeaking, wake, reconnected });
}
