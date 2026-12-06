/**
 * The bzip2 decoder a bzip2-compressed All-in-One WP Migration backup is read with (#3708): what the system's bzip2
 * writes (as PHP's `bzcompress` does, through the same library) decodes back to what it was given, at any block size,
 * and input that is damaged, cut short, followed by anything, or larger than it may be is refused, never hung on.
 */
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Bzip2Error, bunzip2 } from '../../src/main/bzip2';
import { bzcompress } from './fixtures/wpress';

const MAX = 1024 * 1024;
/** Deterministic text with long runs, repeats and every byte value: what a database dump and a picture between them hold. */
function mixed(length: number): Buffer {
  const out = Buffer.alloc(length);
  let seed = 7;
  for (let i = 0; i < length;) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const kind = seed % 4;
    const n = Math.min(length - i, 1 + ((seed >>> 8) % 300));
    if (kind === 0) out.fill(seed >>> 24, i, i + n);
    else if (kind === 1) out.write("INSERT INTO `SERVMASK_PREFIX_posts` VALUES (1,'Winter workshop');\n".repeat(5), i, n, 'latin1');
    else for (let k = 0; k < n; k++) out[i + k] = (seed >>> (k % 24)) & 0xff;
    i += n;
  }
  return out;
}

describe('bunzip2 (#3708)', () => {
  it('decodes what bzip2 writes, from one byte to a whole chunk of the plugin’s, at the smallest block size (a random chunk then takes six blocks) and the largest', () => {
    const inputs = [
      Buffer.from('a'),
      Buffer.from('aaaaa'),
      Buffer.from('aaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbc'),
      Buffer.alloc(512000, 7),
      randomBytes(512000),
      mixed(512000),
      Buffer.from(Array.from({ length: 256 }, (_, i) => i))
    ];
    for (const l of [1, 9])
      for (const input of inputs) {
        const out = bunzip2(bzcompress(input, l), MAX);
        expect(out.equals(input)).toBe(true);
      }
  });

  it('never gives more than it may', () => {
    expect(() => bunzip2(bzcompress(Buffer.alloc(2000, 1), 9), 1999)).toThrow(Bzip2Error);
    expect(bunzip2(bzcompress(Buffer.alloc(2000, 1), 9), 2000).length).toBe(2000);
  });

  it('refuses what isn’t whole: cut short, followed by anything, not bzip2, or with any byte changed', () => {
    const input = mixed(20000);
    const packed = bzcompress(input, 9);
    expect(() => bunzip2(packed.subarray(0, packed.length - 1), MAX)).toThrow(Bzip2Error);
    expect(() => bunzip2(packed.subarray(0, packed.length >> 1), MAX)).toThrow(Bzip2Error);
    expect(() => bunzip2(Buffer.concat([packed, Buffer.from([0])]), MAX)).toThrow(Bzip2Error);
    expect(() => bunzip2(Buffer.concat([packed, packed]), MAX)).toThrow(Bzip2Error);
    expect(() => bunzip2(Buffer.from('BZh0'), MAX)).toThrow(Bzip2Error);
    expect(() => bunzip2(Buffer.alloc(0), MAX)).toThrow(Bzip2Error);
    // Every byte after the header, changed: refused, or (where the change makes no difference to what it decodes to) the same bytes.
    for (let i = 4; i < packed.length; i++) {
      const bad = Buffer.from(packed);
      bad[i] ^= 1 << (i % 8);
      let out: Buffer | null = null;
      try {
        out = bunzip2(bad, MAX);
      } catch (e) {
        expect(e).toBeInstanceOf(Bzip2Error);
      }
      if (out) expect(out.equals(input)).toBe(true);
    }
  });

  it('checks each block’s CRC and the stream’s', () => {
    const input = mixed(20000);
    const packed = bzcompress(input, 9);
    // The block's CRC follows the header (4 bytes) and the block's magic number (6).
    const block = Buffer.from(packed);
    block[10] ^= 0x01;
    expect(() => bunzip2(block, MAX)).toThrow('a block’s CRC does not match');
    // The stream's ends it: the last byte's top bit is always its, whatever padding follows.
    const stream = Buffer.from(packed);
    stream[stream.length - 1] ^= 0x80;
    expect(() => bunzip2(stream, MAX)).toThrow('its CRC does not match');
  });

  it('ends on anything at all, never hanging', () => {
    let seed = 1;
    const random = (n: number) => {
      const b = Buffer.alloc(n);
      for (let i = 0; i < n; i++) b[i] = (seed = (seed * 1664525 + 1013904223) >>> 0) >>> 24;
      return b;
    };
    const header = bzcompress(mixed(5000), 9).subarray(0, 10);
    for (let i = 0; i < 300; i++) expect(() => bunzip2(Buffer.concat([header, random(1 + (i % 200))]), MAX)).toThrow(Bzip2Error);
  });
});
