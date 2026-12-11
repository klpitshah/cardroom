// The soundboard's sounds: MP3 files the admin adds on the admin page. Anyone in a room can play one
// for everyone there (see playSound in worker.js); each person's browser plays it, like the ding.
// They are kept in the Accounts database (see addSound in accounts.js).

import { GameError } from '../public/shared/game-error.js';
import { base64ToBytes } from './photo.js';

export const MAX_SOUND_BYTES = 400_000; // about 25 seconds of a typical MP3
export const MAX_SOUNDS = 48;
const MAX_NAME = 24;

const SOUND_URL = /^data:audio\/(?:mpeg|mp3|mpeg3|x-mpeg-3);base64,([A-Za-z0-9+/]+={0,2})$/;

// An MP3 starts with an ID3 tag ("ID3") or straight away with an MPEG audio frame (11 bits set).
export function looksLikeMp3(bytes) {
  if (bytes.length < 4) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

// A sound's name: a few words, without anything that isn't text.
export function cleanSoundName(name) {
  const text = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) throw new GameError('Give the sound a name.');
  return [...text].slice(0, MAX_NAME).join('');
}

// One emoji (or a couple of characters) shown on the sound's button. Optional.
export function cleanEmoji(emoji) {
  const text = String(emoji ?? '').replace(/[\s<>\u0000-\u001f]/g, '');
  return [...text].slice(0, 4).join('') || null;
}

// Checks a data URL from the admin page. Returns { type, data, size } with data still in base64.
export function parseSound(dataUrl) {
  if (typeof dataUrl !== 'string') throw new GameError('Choose an MP3 file.');
  if (dataUrl.length > Math.ceil(MAX_SOUND_BYTES / 3) * 4 + 40) {
    throw new GameError(`That sound is too long: the most is ${Math.round(MAX_SOUND_BYTES / 1000)} KB.`);
  }
  const m = dataUrl.match(SOUND_URL);
  if (!m) throw new GameError('Only MP3 files can be added.');
  const bytes = base64ToBytes(m[1]);
  if (bytes.length > MAX_SOUND_BYTES) throw new GameError(`That sound is too long: the most is ${Math.round(MAX_SOUND_BYTES / 1000)} KB.`);
  if (!looksLikeMp3(bytes)) throw new GameError('That file is not an MP3.');
  return { type: 'audio/mpeg', data: m[1], size: bytes.length };
}
