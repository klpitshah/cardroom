// Voice chat support on the server. The audio itself goes straight between players' browsers
// (WebRTC). The room only passes along the short messages two browsers need to connect, checked
// here so nothing else can be smuggled through.

// STUN servers tell a browser its public address so two players can connect directly. Free to use.
export const DEFAULT_ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

// Each time a player joins voice their browser picks a random session id, so a stale message
// meant for an earlier connection is never delivered to a new one.
export function validSid(sid) {
  return typeof sid === 'string' && /^[a-z0-9]{8,16}$/.test(sid);
}

const str = (v, max) => typeof v === 'string' && v.length <= max;
const optStr = (v, max) => v == null || str(v, max);
const optInt = (v, max) => v == null || (Number.isInteger(v) && v >= 0 && v <= max);

// A connection message from one browser to another: an offer or answer describing the audio
// connection, a network address (ICE candidate), or a request to start the connection again
// (restart: the side that doesn't make offers asks the other to). Returns a clean copy, or null.
export function cleanSignal(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.restart === true) return { restart: true };
  const d = data.description;
  if (d) {
    if ((d.type !== 'offer' && d.type !== 'answer') || !str(d.sdp, 20000)) return null;
    return { description: { type: d.type, sdp: d.sdp } };
  }
  const c = data.candidate;
  if (c && typeof c === 'object') {
    if (!str(c.candidate, 1024) || !optStr(c.sdpMid, 64) || !optInt(c.sdpMLineIndex, 64) || !optStr(c.usernameFragment, 256)) {
      return null;
    }
    return {
      candidate: {
        candidate: c.candidate,
        sdpMid: c.sdpMid ?? null,
        sdpMLineIndex: c.sdpMLineIndex ?? null,
        usernameFragment: c.usernameFragment ?? null,
      },
    };
  }
  return null;
}

// Optional: a TURN relay for players whose network blocks direct connections (some mobile and
// office networks). Only used if the site owner adds a Cloudflare TURN key as two secrets,
// TURN_KEY_ID and TURN_KEY_API_TOKEN. Cloudflare charges for TURN traffic, so it is off by default.
export async function turnServers(env) {
  if (!env?.TURN_KEY_ID || !env?.TURN_KEY_API_TOKEN) return null;
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 }),
      },
    );
    if (!res.ok) return null;
    const { iceServers } = await res.json();
    return Array.isArray(iceServers) && iceServers.length ? iceServers : null;
  } catch {
    return null;
  }
}
