/**
 * The previews files the editor holds (#5877, catalogue-previews-cache.ts): asked of main only once a surface wants one,
 * once however many do, each theme's on its own, with a way to ask again for one that couldn't be had.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CataloguePreviewsAnswer } from '@catalogue/theme-catalogue';
import { createCataloguePreviewsCache } from '../../src/renderer/src/lib/catalogue-previews-cache';

/** A cache whose files are answered by the test. */
function cache(kept?: number) {
  const asks: { sha256: string; answer: (a: CataloguePreviewsAnswer) => Promise<void>; fail: () => Promise<void> }[] = [];
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  const files = createCataloguePreviewsCache({
    kept,
    load: (sha256) =>
      new Promise((resolve, reject) =>
        asks.push({
          sha256,
          answer: (a) => (resolve(a), settle()),
          fail: () => (reject(new Error('ipc')), settle())
        })
      )
  });
  return { files, asks, asked: () => asks.map((a) => a.sha256) };
}
const READY: CataloguePreviewsAnswer = { state: 'ready', covers: [], renders: [] };

describe('the previews files the editor holds', () => {
  it('are asked for once, when the first surface wants one, and held for the next', async () => {
    const { files, asks, asked } = cache();
    const changed = vi.fn();
    const unsubscribe = files.subscribe(changed);
    expect(files.get('a')).toEqual({ state: 'idle' });
    const drop = files.want('a');
    const other = files.want('a');
    expect(asked()).toEqual(['a']);
    expect(files.get('a')).toEqual({ state: 'loading' });
    await asks[0].answer(READY);
    const held = files.get('a');
    expect(held).toEqual({ state: 'ready', pictures: { covers: [], renders: [] } });
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe();
    files.want('z');
    expect(changed).toHaveBeenCalledTimes(2);
    drop();
    drop();
    other();
    files.want('a');
    expect(files.get('a')).toBe(held);
    expect(asked()).toEqual(['a', 'z']);
  });

  it('say one couldn’t be had to its own surfaces alone, and ask again by retry or for the next surface', async () => {
    const { files, asks, asked } = cache();
    const drop = files.want('a');
    files.want('b');
    await asks[0].answer({ state: 'offline', reason: 'No connection.' });
    await asks[1].answer(READY);
    expect(files.get('a')).toEqual({ state: 'offline', reason: 'No connection.' });
    expect(files.get('b').state).toBe('ready');
    // Another surface on it while the first shows the failure doesn't ask over its head; Try again does, once.
    files.want('a')();
    expect(asked()).toEqual(['a', 'b']);
    files.retry('a');
    files.retry('a');
    files.retry('b');
    expect(asked()).toEqual(['a', 'b', 'a']);
    await asks[2].fail();
    expect(files.get('a').state).toBe('failed');
    drop();
    expect(files.get('a')).toEqual({ state: 'idle' });
    files.want('a');
    expect(asked()).toEqual(['a', 'b', 'a', 'a']);
  });

  it('keep the last few no surface wants, and every one a surface does', async () => {
    const { files, asks } = cache(2);
    files.want('shown');
    await asks[0].answer(READY);
    for (const [i, sha256] of ['a', 'b', 'c'].entries()) {
      const drop = files.want(sha256);
      // Left before its answer came: it is kept all the same.
      if (i === 1) drop();
      await asks[i + 1].answer(READY);
      drop();
    }
    expect(['shown', 'a', 'b', 'c'].map((s) => files.get(s).state)).toEqual(['ready', 'idle', 'ready', 'ready']);
    // Wanted again, the older of the two is the last used, so the next one takes the other's place. A surface that lets
    // go twice lets go of its own want alone.
    const again = files.want('b');
    const other = files.want('b');
    again();
    again();
    other();
    files.want('d')();
    await asks[4].answer(READY);
    expect(['shown', 'b', 'c', 'd'].map((s) => files.get(s).state)).toEqual(['ready', 'ready', 'idle', 'ready']);
  });
});
