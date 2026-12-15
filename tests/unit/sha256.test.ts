import { expect, it } from 'vitest';
import { sha256Hex as portable } from '../../src/shared/sha256';
import { sha256Hex as native } from '../../src/main/sha256';

it('keeps the same SHA-256 in the editor, task threads and browser', () => {
  const utf8 = 'Crème brûlée — 東京\n🚆\0\ud800';
  const backing = Uint8Array.from({ length: 65539 }, (_, i) => i % 251);
  expect(native('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  for (const data of [
    '',
    utf8,
    new TextEncoder().encode(utf8),
    new Uint8Array(),
    backing.subarray(1, 56),
    backing.subarray(2, 58),
    backing.subarray(3, 67),
    backing.subarray(1, 65538),
    Buffer.from(backing.buffer, 7, 1024)
  ]) {
    expect(native(data)).toBe(portable(data));
  }
});
