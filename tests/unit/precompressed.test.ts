import { describe, expect, it } from 'vitest';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { limiter, precompress, PRECOMPRESSED, unpackWithin } from '../../src/main/precompressed';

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
    // A tiny copy that would unpack to 64 MB is stopped at the limit.
    const bomb = brotliCompressSync(Buffer.alloc(64 * 1024 * 1024), { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } });
    expect(bomb.length).toBeLessThan(64 * 1024);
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
    // Every slot is free again: two more start at once.
    const e = job('e');
    const f = job('f');
    await settle();
    expect(started.slice(4)).toEqual(['e', 'f']);
    finish.get('e')!.resolve();
    finish.get('f')!.resolve();
    await Promise.all([e, f]);
  });
});
