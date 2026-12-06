/**
 * A bzip2 decoder for one compressed chunk held whole in memory: what PHP's `bzcompress()` writes, as All-in-One WP
 * Migration stores a compressed backup's members (#3708). Node has none of its own.
 *
 * The input is untrusted, so every count it gives is checked before it is used, the output can never grow past the
 * caller's `maxBytes`, every loop is bounded by the input or the block it decodes, and the block and stream CRCs must
 * match. One stream, read to its end: anything after it (but its last byte's padding) is refused.
 *
 * The format is Julian Seward's (bzip2 1.0): a `BZh1`–`BZh9` header, then blocks (a run-length pass, the
 * Burrows–Wheeler transform, move-to-front with run-length coded zeros, then up to six Huffman tables chosen every 50
 * symbols), then an end-of-stream marker with the CRC of the whole stream.
 */

export class Bzip2Error extends Error {}

const fail = (why: string): never => {
  throw new Bzip2Error(why);
};

/** Bit `i` of the 48-bit magic numbers, as two halves. */
const BLOCK_MAGIC = [0x314159, 0x265359];
const END_MAGIC = [0x177245, 0x385090];
const MAX_GROUPS = 6;
const MIN_GROUPS = 2;
/** bzip2 1.0.8's own bound on selectors: a 900k block needs at most 18002. */
const MAX_SELECTORS = 18002;
const GROUP_SIZE = 50;
const MAX_CODE_BITS = 20;

/** bzip2's CRC-32: the polynomial 0x04c11db7, most significant bit first. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[i] = c >>> 0;
  }
  return t;
})();

/** Bits read most significant first, never past the input's end. */
class Bits {
  private pos = 0;
  private buf = 0;
  private count = 0;
  constructor(private readonly input: Uint8Array) {}

  /** The next `n` (at most 24) bits. */
  read(n: number): number {
    while (this.count < n) {
      if (this.pos >= this.input.length) fail('it ends early');
      this.buf = ((this.buf << 8) | this.input[this.pos++]) >>> 0;
      this.count += 8;
    }
    this.count -= n;
    const v = (this.buf >>> this.count) & ((1 << n) - 1);
    this.buf &= (1 << this.count) - 1;
    return v;
  }

  bit(): number {
    return this.read(1);
  }

  /** Whether everything left is the last byte's padding. */
  atEnd(): boolean {
    return this.pos === this.input.length;
  }
}

/** A Huffman table, canonical: codes of each length in order of their symbols. */
interface Table {
  minLen: number;
  maxLen: number;
  /** The first code of each length, and how many codes have it. */
  first: Int32Array;
  count: Int32Array;
  /** Where each length's symbols start in `symbols`. */
  start: Int32Array;
  symbols: Uint16Array;
}

function table(lengths: Uint8Array, alphaSize: number): Table {
  let minLen = MAX_CODE_BITS;
  let maxLen = 0;
  const count = new Int32Array(MAX_CODE_BITS + 2);
  for (let i = 0; i < alphaSize; i++) {
    count[lengths[i]]++;
    if (lengths[i] < minLen) minLen = lengths[i];
    if (lengths[i] > maxLen) maxLen = lengths[i];
  }
  const first = new Int32Array(MAX_CODE_BITS + 2);
  const start = new Int32Array(MAX_CODE_BITS + 2);
  let code = 0;
  let at = 0;
  for (let len = 1; len <= MAX_CODE_BITS; len++) {
    code <<= 1;
    first[len] = code;
    start[len] = at;
    // More codes of this length than are left: no prefix code can be read from these lengths.
    if (count[len] > (1 << len) - code) fail('a Huffman table is not a code');
    code += count[len];
    at += count[len];
  }
  const symbols = new Uint16Array(alphaSize);
  const next = start.slice();
  for (let s = 0; s < alphaSize; s++) symbols[next[lengths[s]]++] = s;
  return { minLen, maxLen, first, count, start, symbols };
}

function decodeSymbol(bits: Bits, t: Table): number {
  let code = bits.read(t.minLen);
  for (let len = t.minLen; len <= t.maxLen; len++) {
    const k = code - t.first[len];
    if (k < t.count[len]) return t.symbols[t.start[len] + k];
    if (len < t.maxLen) code = (code << 1) | bits.bit();
  }
  return fail('a symbol has no code');
}

/** What a block's bytes go into: never past `max`, with bzip2's CRC of each block. */
class Output {
  readonly bytes: Buffer;
  length = 0;
  crc = 0;
  constructor(readonly max: number) {
    this.bytes = Buffer.allocUnsafe(max);
  }

  put(byte: number, times: number): void {
    if (this.length + times > this.max) fail('it holds more than it may');
    for (let i = 0; i < times; i++) {
      this.bytes[this.length++] = byte;
      this.crc = ((this.crc << 8) ^ CRC_TABLE[((this.crc >>> 24) ^ byte) & 0xff]) >>> 0;
    }
  }
}

/** Decode one block into `out`, given its use of `tt` (one entry per byte the block may hold). */
function block(bits: Bits, tt: Uint32Array, out: Output): number {
  const expectedCrc = ((bits.read(16) << 16) | bits.read(16)) >>> 0;
  if (bits.bit()) fail('it uses an obsolete randomised block');
  const origPtr = bits.read(24);

  // The bytes the block uses: sixteen ranges of sixteen.
  const used = bits.read(16);
  const seqToByte = new Uint8Array(256);
  let inUse = 0;
  for (let i = 0; i < 16; i++) {
    if (!(used & (0x8000 >> i))) continue;
    const range = bits.read(16);
    for (let j = 0; j < 16; j++) if (range & (0x8000 >> j)) seqToByte[inUse++] = i * 16 + j;
  }
  if (!inUse) fail('a block uses no bytes');
  // RUNA, RUNB, a move-to-front index for every byte but the first, and the end of the block.
  const alphaSize = inUse + 2;

  const groups = bits.read(3);
  if (groups < MIN_GROUPS || groups > MAX_GROUPS) fail('a block has a wrong number of tables');
  const selectorCount = bits.read(15);
  if (selectorCount < 1 || selectorCount > MAX_SELECTORS) fail('a block has a wrong number of selectors');
  const mtfGroups = [0, 1, 2, 3, 4, 5].slice(0, groups);
  const selectors = new Uint8Array(selectorCount);
  for (let i = 0; i < selectorCount; i++) {
    let j = 0;
    while (bits.bit()) if (++j >= groups) fail('a selector names no table');
    const g = mtfGroups[j];
    mtfGroups.splice(j, 1);
    mtfGroups.unshift(g);
    selectors[i] = g;
  }

  const tables: Table[] = [];
  const lengths = new Uint8Array(alphaSize);
  for (let g = 0; g < groups; g++) {
    let len = bits.read(5);
    for (let s = 0; s < alphaSize; s++) {
      for (;;) {
        if (len < 1 || len > MAX_CODE_BITS) fail('a code length is out of range');
        if (!bits.bit()) break;
        len += bits.bit() ? -1 : 1;
      }
      lengths[s] = len;
    }
    tables.push(table(lengths, alphaSize));
  }

  // The move-to-front and run-length coded symbols, back into the transformed block.
  const max = tt.length;
  const mtf = new Uint8Array(256);
  for (let i = 0; i < 256; i++) mtf[i] = i;
  const byteCount = new Int32Array(256);
  let count = 0;
  let selector = 0;
  let left = 0;
  let t = tables[0];
  let run = 0;
  let runBit = 0;
  for (;;) {
    if (!left) {
      if (selector >= selectorCount) fail('a block runs past its selectors');
      t = tables[selectors[selector++]];
      left = GROUP_SIZE;
    }
    left--;
    const sym = decodeSymbol(bits, t);
    if (sym <= 1) {
      // RUNA (1) or RUNB (2) times this place's value: the run counted in bijective base 2.
      if (!runBit) runBit = 1;
      run += runBit << sym;
      runBit <<= 1;
      if (run > max) fail('a run is longer than its block');
      continue;
    }
    if (runBit) {
      if (count + run > max) fail('a block holds more than it may');
      const byte = seqToByte[mtf[0]];
      byteCount[byte] += run;
      tt.fill(byte, count, count + run);
      count += run;
      run = 0;
      runBit = 0;
    }
    if (sym === alphaSize - 1) break;
    if (count >= max) fail('a block holds more than it may');
    const i = sym - 1;
    const v = mtf[i];
    mtf.copyWithin(1, 0, i);
    mtf[0] = v;
    const byte = seqToByte[v];
    byteCount[byte]++;
    tt[count++] = byte;
  }
  if (origPtr >= count) fail('a block starts outside itself');

  // The inverse transform: each entry's place in the sorted block above its byte.
  let sum = 0;
  for (let i = 0; i < 256; i++) {
    const n = byteCount[i];
    byteCount[i] = sum;
    sum += n;
  }
  for (let i = 0; i < count; i++) {
    const byte = tt[i] & 0xff;
    tt[byteCount[byte]++] |= i << 8;
  }

  // The bytes, undoing the first run-length pass: four of a byte, then a count of more.
  out.crc = 0xffffffff;
  let pos = tt[origPtr] >>> 8;
  let last = -1;
  let same = 0;
  for (let n = 0; n < count; n++) {
    const entry = tt[pos];
    const byte = entry & 0xff;
    pos = entry >>> 8;
    if (same === 4) {
      out.put(last, byte);
      last = -1;
      same = 0;
      continue;
    }
    out.put(byte, 1);
    if (byte === last) same++;
    else {
      last = byte;
      same = 1;
    }
  }
  // Four of a byte are always followed by their count, as bzip2 itself insists.
  if (same === 4) fail('a block ends inside a run');
  const crc = ~out.crc >>> 0;
  if (crc !== expectedCrc) fail('a block’s CRC does not match');
  return crc;
}

/** The bytes `input` (one bzip2 stream) holds; a Bzip2Error when it isn't whole, or holds more than `maxBytes`. */
export function bunzip2(input: Uint8Array, maxBytes: number): Buffer {
  const bits = new Bits(input);
  if (bits.read(8) !== 0x42 || bits.read(8) !== 0x5a || bits.read(8) !== 0x68) fail('it is not bzip2');
  const level = bits.read(8) - 0x30;
  if (level < 1 || level > 9) fail('it is not bzip2');
  const tt = new Uint32Array(level * 100000);
  const out = new Output(maxBytes);
  let streamCrc = 0;
  for (;;) {
    const hi = bits.read(24);
    const lo = bits.read(24);
    if (hi === END_MAGIC[0] && lo === END_MAGIC[1]) break;
    if (hi !== BLOCK_MAGIC[0] || lo !== BLOCK_MAGIC[1]) fail('a block is damaged');
    const crc = block(bits, tt, out);
    streamCrc = (((streamCrc << 1) | (streamCrc >>> 31)) ^ crc) >>> 0;
  }
  const expected = ((bits.read(16) << 16) | bits.read(16)) >>> 0;
  if (expected !== streamCrc) fail('its CRC does not match');
  if (!bits.atEnd()) fail('more follows it');
  return out.bytes.subarray(0, out.length);
}
