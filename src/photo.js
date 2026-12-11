// Profile pictures. The browser crops a photo to a small square JPEG (about 15 KB) and sends it as
// a data URL. It is checked here and kept with the account (see setPicture in accounts.js).

import { GameError } from '../public/shared/game-error.js';

export const MAX_PHOTO_CHARS = 120_000; // about 90 KB of image, several times what the browser sends

const PHOTO_URL = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const startsWith = (bytes, sig, at = 0) => sig.every((b, i) => bytes[at + i] === b);

function looksLike(type, bytes) {
  if (type === 'jpeg') return startsWith(bytes, [0xff, 0xd8, 0xff]);
  if (type === 'png') return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // RIFF....WEBP
  return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
}

export function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
}

// Checks a data URL from the browser. Returns { type, data } with data still in base64.
export function parsePhoto(dataUrl) {
  if (typeof dataUrl !== 'string') throw new GameError('Could not save your photo.');
  if (dataUrl.length > MAX_PHOTO_CHARS) throw new GameError('That photo is too large.');
  const m = dataUrl.match(PHOTO_URL);
  if (!m) throw new GameError('Could not save your photo.');
  const [, type, data] = m;
  if (!looksLike(type, base64ToBytes(data))) throw new GameError('That file is not a photo.');
  return { type: `image/${type}`, data };
}
