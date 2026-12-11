// Sign in with Google. The page shows Google's button; Google hands the page a signed ID token,
// which the page sends here. We check Google signed it, that it was made for this site (our
// client id), and that it hasn't expired. No client secret is needed for this.

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

// Google's public keys, kept for as long as Google says they're good.
let cached = { keys: null, until: 0 };

export async function googleKeys(refresh = false, now = Date.now()) {
  if (!refresh && cached.keys && cached.until > now) return cached.keys;
  const res = await fetch(CERTS_URL);
  if (!res.ok) throw new Error(`Google keys: ${res.status}`);
  const { keys } = await res.json();
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  cached = { keys, until: now + Math.min(maxAge, 24 * 3600) * 1000 };
  return keys;
}

function base64url(text) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

// Returns the token's claims ({ sub, aud, ... }) if it is good, or null.
// keys(refresh): Google's public keys (asked again with refresh = true when the token names a key
// we don't have yet, since Google changes keys every few days).
export async function verifyIdToken(token, { clientId, keys, now = Date.now() }) {
  if (!clientId || typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(base64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(base64url(parts[1])));
  } catch {
    return null;
  }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  const jwk = (await keys(false)).find((k) => k.kid === header.kid) ?? (await keys(true)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64url(parts[2]), signed))) return null;

  const seconds = now / 1000;
  if (!ISSUERS.includes(claims.iss) || claims.aud !== clientId) return null;
  if (typeof claims.sub !== 'string' || !claims.sub) return null;
  if (!(claims.exp > seconds - 60)) return null; // a minute's grace for clocks
  if (claims.iat && claims.iat > seconds + 300) return null;
  return claims;
}
