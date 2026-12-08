/**
 * The simulator's seeded randomness (#4574): a small, fully specified 32-bit generator (SplitMix32 to spread the seed,
 * then SFC32), so the same integer seed gives the same numbers on every machine, operating system and Node release.
 * Only integer arithmetic (Math.imul, >>> 0) is used: no floating point enters a choice.
 */

/** One stream of numbers from a seed. Separate streams (`fork`) keep one consumer's draws from shifting another's. */
export class Random {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw new Error(`A simulator seed is a whole number from 0 to 4294967295, not ${seed}.`);
    let s = seed >>> 0;
    const next = () => {
      s = (s + 0x9e3779b9) >>> 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = next();
    this.b = next();
    this.c = next();
    this.d = next();
    // The first draws of SFC32 still carry the seed's pattern: they are dropped.
    for (let i = 0; i < 12; i++) this.uint32();
  }

  /** The next number, from 0 to 2^32 - 1. */
  uint32(): number {
    const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;
    this.d = (this.d + 1) >>> 0;
    this.a = (this.b ^ (this.b >>> 9)) >>> 0;
    this.b = (this.c + (this.c << 3)) >>> 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
    this.c = (this.c + t) >>> 0;
    return t;
  }

  /** A whole number from 0 to `n - 1`, without the bias of a plain remainder. */
  below(n: number): number {
    if (!Number.isInteger(n) || n < 1 || n > 0x100000000) throw new Error(`Cannot choose below ${n}.`);
    const limit = 0x100000000 - (0x100000000 % n);
    for (;;) {
      const x = this.uint32();
      if (x < limit) return x % n;
    }
  }

  /** True `percent` times in a hundred. */
  chance(percent: number): boolean {
    return this.below(100) < percent;
  }

  /** One of `items`, which must not be empty. */
  pick<T>(items: readonly T[]): T {
    if (!items.length) throw new Error('Cannot pick from nothing.');
    return items[this.below(items.length)];
  }

  /** One of `choices` by weight: each weight a whole number, at least one above zero. */
  weighted<T>(choices: ReadonlyArray<readonly [T, number]>): T {
    const total = choices.reduce((n, [, w]) => n + w, 0);
    let at = this.below(total);
    for (const [value, w] of choices) {
      if (at < w) return value;
      at -= w;
    }
    throw new Error('Unreachable: weights changed while choosing.');
  }

  /** Fill `bytes` with the stream's next bytes. */
  fill(bytes: Uint8Array): Uint8Array {
    for (let i = 0; i < bytes.length; i += 4) {
      const x = this.uint32();
      for (let j = 0; j < 4 && i + j < bytes.length; j++) bytes[i + j] = (x >>> (8 * j)) & 0xff;
    }
    return bytes;
  }

  /** A new stream, seeded from this one's next number and `label`, so streams for different uses never share draws. */
  fork(label: string): Random {
    let h = this.uint32();
    for (let i = 0; i < label.length; i++) h = Math.imul(h ^ label.charCodeAt(i), 0x01000193) >>> 0;
    return new Random(h >>> 0);
  }
}
