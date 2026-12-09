/**
 * The editor's cache of catalogue covers (#5143, renderer/src/lib/catalogue-image-cache.ts): a picture given once is
 * drawn again without asking main, within a size cap that lets go of the one used longest ago; asks go to main a few at
 * a time, and one nobody wants any more is dropped before it is sent. The open design's asks go at once, at its
 * priority (#5144).
 */
import { describe, expect, it, vi } from 'vitest';
import type { CatalogueImage } from '@catalogue/theme-catalogue';
import { createCatalogueImageCache, type CachedCatalogueImage } from '../../src/renderer/src/lib/catalogue-image-cache';

const sha = (c: string) => c.repeat(64);
const picture = (size: number): CatalogueImage => ({ state: 'ready', type: 'image/png', bytes: new Uint8Array(size) });

/** A loader whose answers the test gives, each ask recorded in order. */
function loader() {
  const asked: string[] = [];
  /** Each ask's priority, in the same order. */
  const priorities: string[] = [];
  const answers = new Map<string, Array<(image: CatalogueImage | Error) => void>>();
  const load = (sha256: string, priority: string) => {
    asked.push(sha256);
    priorities.push(priority);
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
  return { load, asked, priorities, answer };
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

  it('gives the open design’s ask the next turn, ahead of the gallery’s still waiting, at its priority (#5144)', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 2 });
    const got = collect();
    for (const c of ['a', 'b', 'c']) cache.ask(sha(c), got.done);
    await flush();
    expect(l.asked).toEqual([sha('a'), sha('b')]);
    cache.ask(sha('o'), got.done, 'open');
    cache.ask(sha('p'), got.done, 'open');
    await flush();
    // No more out at once than before: it waits for a turn, then goes ahead of C.
    expect(l.asked).toEqual([sha('a'), sha('b')]);
    await l.answer(sha('a'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('o')]);
    await l.answer(sha('b'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('o'), sha('p')]);
    expect(l.priorities).toEqual(['gallery', 'gallery', 'open', 'open']);
    await l.answer(sha('o'), picture(5));
    expect(l.asked.at(-1)).toBe(sha('c'));
  });

  it('moves a gallery card’s ask still waiting for a turn ahead when the open design asks for it too (#5144)', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 2 });
    const card = collect();
    const opened = collect();
    for (const c of ['a', 'b', 'c', 'd']) cache.ask(sha(c), card.done);
    await flush();
    cache.ask(sha('d'), opened.done, 'open');
    await l.answer(sha('a'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('d')]);
    expect(l.priorities).toEqual(['gallery', 'gallery', 'open']);
    // One answer for both, and D never goes again.
    await l.answer(sha('d'), picture(5));
    expect(card.got).toHaveLength(2);
    expect(opened.got).toHaveLength(1);
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('d'), sha('c')]);
    await l.answer(sha('b'), picture(5));
    await l.answer(sha('c'), picture(5));
    expect(l.asked).toHaveLength(4);
  });

  it('never sends the open design’s ask for a page left before its turn (#5144)', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 1 });
    const got = collect();
    cache.ask(sha('a'), got.done);
    await flush();
    // Pages flicked through: each left before its turn, only the last still wanted.
    for (const c of ['p', 'q', 'r']) cache.ask(sha(c), got.done, 'open')();
    cache.ask(sha('s'), got.done, 'open');
    await l.answer(sha('a'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('s')]);
  });

  it('puts a page left before its turn back behind the page on show, when a warm-up still wants it (#5147)', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 1 });
    const warm = collect();
    const shown = collect();
    cache.ask(sha('a'), shown.done, 'open');
    await flush();
    // A design's stage warms B, C and D.
    for (const c of ['b', 'c', 'd']) cache.ask(sha(c), warm.done);
    // B is on show twice (side by side, say), and one of them lets go, twice: it is still the open design's.
    const leftB = cache.ask(sha('b'), shown.done, 'open');
    cache.ask(sha('b'), shown.done, 'open');
    leftB();
    leftB();
    // C is looked at and left before its turn; then D is looked at.
    cache.ask(sha('c'), shown.done, 'open')();
    cache.ask(sha('d'), shown.done, 'open');
    await l.answer(sha('a'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b')]);
    await l.answer(sha('b'), picture(5));
    // D, on show, goes ahead of C, which only the warm-up still wants, and C goes as the gallery's.
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('d')]);
    await l.answer(sha('d'), picture(5));
    expect(l.asked).toEqual([sha('a'), sha('b'), sha('d'), sha('c')]);
    expect(l.priorities).toEqual(['open', 'open', 'open', 'gallery']);
    await l.answer(sha('c'), picture(5));
    expect(warm.got).toHaveLength(3);
  });

  it('asks main once for an ask already sent that the open design asks for too (#5144)', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, asks: 2 });
    const card = collect();
    const opened = collect();
    cache.ask(sha('a'), card.done);
    await flush();
    cache.ask(sha('a'), opened.done, 'open');
    await flush();
    expect(l.asked).toEqual([sha('a')]);
    await l.answer(sha('a'), picture(5));
    expect(card.got).toHaveLength(1);
    expect(opened.got).toHaveLength(1);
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

  it('never sends an ask whose picker let go before it went out, even with a turn free', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load });
    const got = collect();
    cache.ask(sha('a'), got.done)();
    await flush();
    expect(l.asked).toEqual([]);
    // Asked for again, it goes.
    cache.ask(sha('a'), got.done);
    await flush();
    expect(l.asked).toEqual([sha('a')]);
  });

  it('tells each picker once, even one asking twice with the same callback and letting one go', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load });
    const got = collect();
    const stop = cache.ask(sha('a'), got.done);
    cache.ask(sha('a'), got.done);
    stop();
    await flush();
    await l.answer(sha('a'), picture(2));
    expect(got.got).toHaveLength(1);
  });

  it('goes on to the next ask when a picker throws or main answers with nothing', async () => {
    const asked: string[] = [];
    const cache = createCatalogueImageCache({
      asks: 1,
      load: async (sha256) => {
        asked.push(sha256);
        return (sha256 === sha('a') ? null : picture(1)) as CatalogueImage;
      }
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const got = collect();
      cache.ask(sha('a'), () => {
        throw new Error('A picker broke.');
      });
      cache.ask(sha('a'), got.done);
      cache.ask(sha('b'), got.done);
      for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
      expect(asked).toEqual([sha('a'), sha('b')]);
      expect(got.got[0]).toMatchObject({ state: 'failed' });
      expect(got.got[1]).toMatchObject({ state: 'ready' });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });

  it('counts the bytes it lets go of, so the cap holds exactly', async () => {
    const l = loader();
    const cache = createCatalogueImageCache({ load: l.load, maxBytes: 20 });
    const got = collect();
    const give = async (c: string, size: number) => {
      cache.ask(sha(c), got.done);
      await flush();
      await l.answer(sha(c), picture(size));
    };
    await give('a', 10);
    await give('b', 6);
    cache.forget(sha('a'));
    // 6 + 14 is exactly the cap: both are kept.
    await give('c', 14);
    expect([cache.has(sha('b')), cache.has(sha('c'))]).toEqual([true, true]);
    // 15 more needs both let go of.
    await give('d', 15);
    expect([cache.has(sha('b')), cache.has(sha('c')), cache.has(sha('d'))]).toEqual([false, false, true]);
  });
});
