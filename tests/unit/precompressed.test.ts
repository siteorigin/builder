import { describe, expect, it, vi } from 'vitest';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { limiter, precompress, PRECOMPRESSED, unpackWithin } from '../../src/main/precompressed';

/** The real zlib, with each asynchronous call recorded as it starts and, while `hold` is on, its answer kept back. */
const zlib = vi.hoisted(() => ({ hold: false, started: [] as string[], held: [] as Array<() => void> }));
vi.mock('node:zlib', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:zlib')>();
  const watched = (name: 'brotliCompress' | 'brotliDecompress' | 'gzip' | 'gunzip') => {
    const call = real[name] as (...args: unknown[]) => void;
    return (...args: unknown[]) => {
      const done = args.pop() as (...answer: unknown[]) => void;
      zlib.started.push(name);
      call(...args, (...answer: unknown[]) => (zlib.hold ? zlib.held.push(() => done(...answer)) : done(...answer)));
    };
  };
  return {
    ...real,
    brotliCompress: watched('brotliCompress'),
    brotliDecompress: watched('brotliDecompress'),
    gzip: watched('gzip'),
    gunzip: watched('gunzip')
  };
});

const packSync = { '.br': brotliCompressSync, '.gz': gzipSync };

describe('precompressed copies', () => {
  it('packs exactly what Brotli and gzip make at their defaults, so an export is the same bytes every time', async () => {
    const bundle = Buffer.from(Array.from({ length: 4000 }, (_, i) => `export const v${i} = ${i * 7};\n`).join(''));
    for (const ext of PRECOMPRESSED) {
      expect((await precompress(ext, bundle)).equals(packSync[ext](bundle)), ext).toBe(true);
      expect((await precompress(ext, Buffer.alloc(0))).equals(packSync[ext](Buffer.alloc(0))), ext).toBe(true);
    }
  });

  it('unpacks a copy no further than it is allowed to hold', async () => {
    const page = Buffer.from('<p>'.padEnd(1000, 'x'));
    for (const ext of PRECOMPRESSED) {
      const packed = packSync[ext](page);
      expect((await unpackWithin(ext, packed, page.length)).equals(page), ext).toBe(true);
      await expect(unpackWithin(ext, packed, page.length - 1), ext).rejects.toMatchObject({ code: 'ERR_BUFFER_TOO_LARGE' });
      // An empty file's copy: zlib takes no limit under one byte.
      expect((await unpackWithin(ext, packSync[ext](Buffer.alloc(0)), 0)).length, ext).toBe(0);
      await expect(unpackWithin(ext, packSync[ext](Buffer.from('x')), 0), ext).resolves.toEqual(Buffer.from('x'));
    }
    // A tiny copy that would unpack to 16 MB is stopped at the limit.
    const bomb = brotliCompressSync(Buffer.alloc(16 * 1024 * 1024), { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } });
    expect(bomb.length).toBeLessThan(16 * 1024);
    await expect(unpackWithin('.br', bomb, 10)).rejects.toMatchObject({ code: 'ERR_BUFFER_TOO_LARGE' });
    await expect(unpackWithin('.gz', Buffer.from('not gzip'), 10)).rejects.toThrow();
  });

  it('runs jobs at most so many at a time, in the order they were asked for, freeing a slot when one fails', async () => {
    const limit = limiter(2);
    const started: string[] = [];
    const finish = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
    const job = (name: string) =>
      limit(() => {
        started.push(name);
        return new Promise<string>((resolve, reject) => finish.set(name, { resolve: () => resolve(name), reject }));
      });
    const settle = () => new Promise((r) => setImmediate(r));
    const a = job('a');
    const b = job('b');
    const c = job('c');
    const d = job('d');
    await settle();
    expect(started).toEqual(['a', 'b']);
    finish.get('b')!.reject(new Error('broken copy'));
    await expect(b).rejects.toThrow('broken copy');
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);
    finish.get('a')!.resolve();
    await expect(a).resolves.toBe('a');
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    finish.get('c')!.resolve();
    finish.get('d')!.resolve();
    await expect(Promise.all([c, d])).resolves.toEqual(['c', 'd']);
    // Every slot is free again: two more start at once, and no more than two.
    const e = job('e');
    const f = job('f');
    const g = job('g');
    await settle();
    expect(started.slice(4)).toEqual(['e', 'f']);
    finish.get('e')!.resolve();
    await expect(e).resolves.toBe('e');
    await settle();
    expect(started.slice(4)).toEqual(['e', 'f', 'g']);
    finish.get('f')!.resolve();
    finish.get('g')!.resolve();
    await Promise.all([f, g]);
  });

  it('packs and unpacks two at a time across the whole main process, the rest waiting their turn', async () => {
    const page = Buffer.from('<p>Hello</p>');
    zlib.started.length = 0;
    zlib.hold = true;
    try {
      const packing = precompress('.br', page);
      const unpacking = unpackWithin('.gz', gzipSync(page), page.length);
      const next = precompress('.gz', page);
      // Both in hand have finished in zlib, and still hold their slots until they answer.
      await vi.waitFor(() => expect(zlib.held).toHaveLength(2));
      expect(zlib.started).toEqual(['brotliCompress', 'gunzip']);
      zlib.held.shift()!();
      await vi.waitFor(() => expect(zlib.started).toEqual(['brotliCompress', 'gunzip', 'gzip']));
      zlib.hold = false;
      for (const answer of zlib.held.splice(0)) answer();
      expect((await packing).equals(brotliCompressSync(page))).toBe(true);
      expect((await unpacking).equals(page)).toBe(true);
      expect((await next).equals(gzipSync(page))).toBe(true);
    } finally {
      zlib.hold = false;
      for (const answer of zlib.held.splice(0)) answer();
    }
  });
});
