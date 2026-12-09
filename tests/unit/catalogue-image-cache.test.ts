/**
 * The editor's cache of catalogue covers (#5143, renderer/src/lib/catalogue-image-cache.ts): a picture given once is
 * drawn again without asking main, within a size cap that lets go of the one used longest ago; asks go to main a few at
 * a time, and one nobody wants any more is dropped before it is sent.
 */
import { describe, expect, it } from 'vitest';
import type { CatalogueImage } from '@catalogue/theme-catalogue';
import { createCatalogueImageCache, type CachedCatalogueImage } from '../../src/renderer/src/lib/catalogue-image-cache';

const sha = (c: string) => c.repeat(64);
const picture = (size: number): CatalogueImage => ({ state: 'ready', type: 'image/png', bytes: new Uint8Array(size) });

/** A loader whose answers the test gives, each ask recorded in order. */
function loader() {
  const asked: string[] = [];
  const answers = new Map<string, Array<(image: CatalogueImage | Error) => void>>();
  const load = (sha256: string) => {
    asked.push(sha256);
    return new Promise<CatalogueImage>((resolve, reject) => {
      const list = answers.get(sha256) ?? [];
      list.push((a) => (a instanceof Error ? reject(a) : resolve(a)));
      answers.set(sha256, list);
    });
  };
  const answer = async (sha256: string, image: CatalogueImage | Error) => {
    const next = answers.get(sha256)?.shift();
    if (!next) throw new Error(`${sha256.slice(0, 1)} was never asked for`);
    next(image);
    // Lets the answer reach every waiter.
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return { load, asked, answer };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function collect() {
  const got: CachedCatalogueImage[] = [];
  return { got, done: (a: CachedCatalogueImage) => got.push(a) };
}

describe('the editor’s catalogue covers', () => {
  it('asks main once for a picture two pickers want, and draws it again later without asking', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load });
    const a = collect();
    const b = collect();
    cache.ask(sha('a'), a.done);
    cache.ask(sha('a'), b.done);
    await flush();
    expect(l.asked).toEqual([sha('a')]);
    await l.answer(sha('a'), picture(10));
    expect(a.got[0]).toMatchObject({ state: 'ready' });
    expect((a.got[0] as { blob: Blob }).blob.size).toBe(10);
    expect(b.got).toHaveLength(1);
    expect(cache.has(sha('a'))).toBe(true);
    expect(cache.take(sha('a'))?.type).toBe('image/png');
    expect(l.asked).toEqual([sha('a')]);
  });

  it('keeps no offline or failed answer, so the next ask reads it again', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load });
    const a = collect();
    cache.ask(sha('a'), a.done);
    await flush();
    await l.answer(sha('a'), { state: 'offline', reason: 'Offline.' });
    expect(a.got).toEqual([{ state: 'offline', reason: 'Offline.' }]);
    expect(cache.has(sha('a'))).toBe(false);
    cache.ask(sha('a'), a.done);
    await flush();
    await l.answer(sha('a'), new Error('The bridge broke.'));
    expect(a.got[1]).toEqual({ state: 'failed', reason: 'The bridge broke.' });
    cache.ask(sha('a'), a.done);
    await flush();
    await l.answer(sha('a'), picture(4));
    expect(a.got[2]).toMatchObject({ state: 'ready' });
    expect(l.asked).toEqual([sha('a'), sha('a'), sha('a')]);
  });

  it('lets go of the picture used longest ago past its cap, while one already given stays usable', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, maxBytes: 25 });
    const got = collect();
    for (const c of ['a', 'b']) {
      cache.ask(sha(c), got.done);
      await flush();
      await l.answer(sha(c), picture(10));
    }
    // Using A makes B the one used longest ago.
    expect(cache.take(sha('a'))).toBeDefined();
    cache.ask(sha('c'), got.done);
    await flush();
    await l.answer(sha('c'), picture(10));
    expect([cache.has(sha('a')), cache.has(sha('b')), cache.has(sha('c'))]).toEqual([true, false, true]);
    // B's blob, handed over before, still reads.
    expect((got.got[1] as { blob: Blob }).blob.size).toBe(10);
    // One larger than the whole cap is given but never kept.
    cache.ask(sha('d'), got.done);
    await flush();
    await l.answer(sha('d'), picture(30));
    expect(got.got[3]).toMatchObject({ state: 'ready' });
    expect(cache.has(sha('d'))).toBe(false);
    expect([cache.has(sha('a')), cache.has(sha('c'))]).toEqual([true, true]);
  });

  it('forgets a picture that couldn’t be drawn, so asking again reads it afresh', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load });
    const got = collect();
    cache.ask(sha('a'), got.done);
    await flush();
    await l.answer(sha('a'), picture(3));
    cache.forget(sha('a'));
    expect(cache.has(sha('a'))).toBe(false);
    cache.ask(sha('a'), got.done);
    await flush();
    expect(l.asked).toEqual([sha('a'), sha('a')]);
  });

  it('asks main a few at a time, in order, and never sends one nobody wants any more', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 2 });
    const got = collect();
    const cancel: Record<string, () => void> = {};
    for (const c of ['a', 'b', 'c', 'd', 'e']) cancel[c] = cache.ask(sha(c), got.done);
    await flush();
    expect(l.asked).toEqual([sha('a'), sha('b')]);
    // C's card scrolled away before its turn: it is never sent, and its picker hears nothing.
    cancel.c();
    // A's card scrolled away after it was sent: it finishes, and is kept, though nobody is told.
    cancel.a();
    await l.answer(sha('a'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('d')]);
    expect(cache.has(sha('a'))).toBe(true);
    expect(got.got).toEqual([]);
    await l.answer(sha('b'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('d'), sha('e')]);
    expect(got.got).toHaveLength(1);
  });

  it('keeps an ask another picker still wants when one of them lets go', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 1 });
    const first = collect();
    const second = collect();
    cache.ask(sha('a'), first.done);
    const stop = cache.ask(sha('b'), first.done);
    cache.ask(sha('b'), second.done);
    stop();
    await flush();
    await l.answer(sha('a'), picture(1));
    expect(l.asked).toEqual([sha('a'), sha('b')]);
    await l.answer(sha('b'), picture(1));
    expect(first.got).toHaveLength(1);
    expect(second.got).toHaveLength(1);
  });
});
