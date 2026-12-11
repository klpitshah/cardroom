import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePhoto, base64ToBytes, MAX_PHOTO_CHARS } from '../src/photo.js';

const dataUrl = (type, bytes) => `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50];

test('photos: accepts small JPEG, PNG and WEBP images', () => {
  assert.equal(parsePhoto(dataUrl('jpeg', JPEG)).type, 'image/jpeg');
  assert.equal(parsePhoto(dataUrl('png', PNG)).type, 'image/png');
  assert.equal(parsePhoto(dataUrl('webp', WEBP)).type, 'image/webp');
  assert.deepEqual([...base64ToBytes(parsePhoto(dataUrl('jpeg', JPEG)).data)], JPEG);
});

test('photos: refuses anything that is not a small image', () => {
  const bad = (v) => assert.throws(() => parsePhoto(v), { name: 'GameError' });
  bad(null);
  bad(42);
  bad('hello');
  bad(dataUrl('svg+xml', Buffer.from('<svg onload="alert(1)"/>')));
  bad(`data:text/html;base64,${Buffer.from('<script>').toString('base64')}`);
  bad(dataUrl('jpeg', Buffer.from('<html><script>alert(1)</script>'))); // says JPEG, isn't
  bad(dataUrl('png', JPEG)); // wrong kind of image for its label
  bad(`${dataUrl('jpeg', JPEG)}"><img src=x>`);
  bad(`data:image/jpeg;base64,${'A'.repeat(MAX_PHOTO_CHARS)}`);
});
